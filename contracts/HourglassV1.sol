// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/*
    Hourglass — prepaid GPU hours on Robinhood Chain, paid in USDG.

    One core contract (Hourglass) does five jobs from the spec:
      - price feed      (keeper posts the daily median GPU price, 15% jump guard, staleness check)
      - minter          (sells hour tokens per series at a locked price)
      - reserve vault   (holds the USDG that backs unredeemed hours)
      - escrow + settle (locks hours for a GPU session, burns what was used, returns the rest)
      - expiry swap     (after expiry, unused hours swap back to USDG, capped at the average price paid)

    Each series has its own HourToken (ERC-20, 18 decimals, 1e18 = one GPU-hour).
    $HRGL staking is a separate contract added at token launch.

    UNAUDITED. Compile, test and review before putting real money in.
*/

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address who) external view returns (uint256);
}

contract HourToken {
    string public name;
    string public symbol;
    uint8 public constant decimals = 18;
    uint256 public totalSupply;
    address public immutable market;
    uint8 public immutable gpu;
    uint64 public immutable expiry;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    modifier onlyMarket() {
        require(msg.sender == market, "HourToken: only market");
        _;
    }

    constructor(string memory _name, string memory _symbol, uint8 _gpu, uint64 _expiry) {
        name = _name;
        symbol = _symbol;
        gpu = _gpu;
        expiry = _expiry;
        market = msg.sender;
    }

    function transfer(address to, uint256 value) external returns (bool) {
        _move(msg.sender, to, value);
        return true;
    }

    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            require(allowed >= value, "HourToken: allowance");
            allowance[from][msg.sender] = allowed - value;
        }
        _move(from, to, value);
        return true;
    }

    function mint(address to, uint256 value) external onlyMarket {
        totalSupply += value;
        balanceOf[to] += value;
        emit Transfer(address(0), to, value);
    }

    function burn(address from, uint256 value) external onlyMarket {
        require(balanceOf[from] >= value, "HourToken: balance");
        balanceOf[from] -= value;
        totalSupply -= value;
        emit Transfer(from, address(0), value);
    }

    /// Market moves hours into or out of escrow without an approval step.
    function marketMove(address from, address to, uint256 value) external onlyMarket {
        _move(from, to, value);
    }

    function _move(address from, address to, uint256 value) internal {
        require(to != address(0), "HourToken: zero address");
        require(balanceOf[from] >= value, "HourToken: balance");
        balanceOf[from] -= value;
        balanceOf[to] += value;
        emit Transfer(from, to, value);
    }
}

contract Hourglass {
    // ─── Config ───
    IERC20 public immutable usdg;          // USDG on Robinhood Chain
    address public owner;                  // multisig
    address public keeper;                 // posts prices
    address public operator;               // backend: runs sessions, settles, pays providers

    uint16 public markupBps = 1500;        // 15% markup on mints
    uint16 public expiryFeeBps = 500;      // 5% fee on expiry swap-back
    uint16 public constant MAX_JUMP_BPS = 1500;
    uint64 public constant MAX_PRICE_AGE = 26 hours;
    uint64 public constant SESSION_TIMEOUT = 7 days;
    bool public paused;

    // ─── Price feed: USDG base units per GPU-hour, per GPU type ───
    // gpu ids: 0 = RTX 4090, 1 = A100 80GB, 2 = H100
    mapping(uint8 => uint256) public marketPrice;
    mapping(uint8 => uint64) public priceUpdatedAt;

    // ─── Series ───
    struct Series {
        HourToken token;
        uint8 gpu;
        uint16 premiumBps;     // forward premium for this expiry length
        uint64 expiry;
        uint256 capHours;      // max whole hours this series can sell
        uint256 soldHours;     // whole hours sold
        uint256 paidUsdg;      // total USDG taken in (for the average price)
        bool active;
    }
    Series[] public series;

    // ─── Sessions (escrow) ───
    struct Session {
        address user;
        uint256 seriesId;
        uint256 locked;        // hour tokens locked, 18 decimals
        uint64 startedAt;
        bool open;
    }
    Session[] public sessions;

    uint256 private _lock = 1;

    event PricePosted(uint8 indexed gpu, uint256 price);
    event SeriesCreated(uint256 indexed seriesId, address token, uint8 gpu, uint64 expiry, uint256 capHours);
    event Minted(address indexed buyer, uint256 indexed seriesId, uint256 hoursBought, uint256 cost);
    event SessionStarted(uint256 indexed sessionId, address indexed user, uint256 indexed seriesId, uint256 locked);
    event SessionSettled(uint256 indexed sessionId, uint256 used, uint256 returned, uint256 paidToOperator);
    event ExpiredSwapped(address indexed user, uint256 indexed seriesId, uint256 amount, uint256 refund);

    modifier onlyOwner() { require(msg.sender == owner, "Hourglass: only owner"); _; }
    modifier onlyKeeper() { require(msg.sender == keeper || msg.sender == owner, "Hourglass: only keeper"); _; }
    modifier onlyOperator() { require(msg.sender == operator, "Hourglass: only operator"); _; }
    modifier whenLive() { require(!paused, "Hourglass: paused"); _; }
    modifier nonReentrant() { require(_lock == 1, "Hourglass: reentrant"); _lock = 2; _; _lock = 1; }

    constructor(address _usdg, address _keeper, address _operator) {
        usdg = IERC20(_usdg);
        owner = msg.sender;
        keeper = _keeper;
        operator = _operator;
    }

    // ─── Admin ───
    function setRoles(address _owner, address _keeper, address _operator) external onlyOwner {
        owner = _owner;
        keeper = _keeper;
        operator = _operator;
    }

    function setFees(uint16 _markupBps, uint16 _expiryFeeBps) external onlyOwner {
        require(_markupBps <= 5000 && _expiryFeeBps <= 2000, "Hourglass: fee too high");
        markupBps = _markupBps;
        expiryFeeBps = _expiryFeeBps;
    }

    function setPaused(bool _paused) external onlyOwner { paused = _paused; }

    function createSeries(
        uint8 gpu,
        uint16 premiumBps,
        uint64 expiry,
        uint256 capHours,
        string calldata name,
        string calldata symbol
    ) external onlyOwner returns (uint256 id) {
        require(expiry > block.timestamp, "Hourglass: expiry in past");
        HourToken token = new HourToken(name, symbol, gpu, expiry);
        series.push(Series(token, gpu, premiumBps, expiry, capHours, 0, 0, true));
        id = series.length - 1;
        emit SeriesCreated(id, address(token), gpu, expiry, capHours);
    }

    function setSeriesActive(uint256 id, bool active) external onlyOwner { series[id].active = active; }

    // ─── Price feed ───
    function postPrice(uint8 gpu, uint256 price) external onlyKeeper {
        require(price > 0, "Hourglass: zero price");
        uint256 prev = marketPrice[gpu];
        if (prev != 0 && msg.sender != owner) {
            uint256 diff = price > prev ? price - prev : prev - price;
            require(diff * 10000 <= prev * MAX_JUMP_BPS, "Hourglass: jump over 15%, owner must post");
        }
        marketPrice[gpu] = price;
        priceUpdatedAt[gpu] = uint64(block.timestamp);
        emit PricePosted(gpu, price);
    }

    function priceFresh(uint8 gpu) public view returns (bool) {
        return marketPrice[gpu] > 0 && block.timestamp - priceUpdatedAt[gpu] <= MAX_PRICE_AGE;
    }

    // ─── Views ───
    function seriesCount() external view returns (uint256) { return series.length; }
    function sessionCount() external view returns (uint256) { return sessions.length; }

    /// USDG base units for one GPU-hour in this series, today.
    function quote(uint256 id) public view returns (uint256) {
        Series storage s = series[id];
        return marketPrice[s.gpu] * (10000 + markupBps + s.premiumBps) / 10000;
    }

    function averagePaid(uint256 id) public view returns (uint256) {
        Series storage s = series[id];
        return s.soldHours == 0 ? 0 : s.paidUsdg / s.soldHours;
    }

    // ─── Buy hours ───
    function mint(uint256 id, uint256 hoursAmount) external whenLive nonReentrant {
        Series storage s = series[id];
        require(s.active && block.timestamp < s.expiry, "Hourglass: series closed");
        require(hoursAmount > 0, "Hourglass: zero hours");
        require(s.soldHours + hoursAmount <= s.capHours, "Hourglass: series cap reached");
        require(priceFresh(s.gpu), "Hourglass: price stale");

        uint256 cost = quote(id) * hoursAmount;
        s.soldHours += hoursAmount;
        s.paidUsdg += cost;

        require(usdg.transferFrom(msg.sender, address(this), cost), "Hourglass: USDG transfer failed");
        s.token.mint(msg.sender, hoursAmount * 1e18);
        emit Minted(msg.sender, id, hoursAmount, cost);
    }

    // ─── Redeem: escrow, then settle ───
    function startSession(uint256 id, uint256 amount) external whenLive nonReentrant returns (uint256 sessionId) {
        Series storage s = series[id];
        require(block.timestamp < s.expiry, "Hourglass: series expired");
        require(amount >= 25e16, "Hourglass: min 0.25 hours");
        s.token.marketMove(msg.sender, address(this), amount);
        sessions.push(Session(msg.sender, id, amount, uint64(block.timestamp), true));
        sessionId = sessions.length - 1;
        emit SessionStarted(sessionId, msg.sender, id, amount);
    }

    /// Operator reports metered use. Used hours are burned, the rest goes back.
    /// The operator is paid the series' average price for used hours only.
    function settle(uint256 sessionId, uint256 used) external onlyOperator nonReentrant {
        Session storage x = sessions[sessionId];
        require(x.open, "Hourglass: session closed");
        require(used <= x.locked, "Hourglass: used over locked");
        x.open = false;

        Series storage s = series[x.seriesId];
        uint256 returned = x.locked - used;
        if (used > 0) s.token.burn(address(this), used);
        if (returned > 0) s.token.marketMove(address(this), x.user, returned);

        uint256 pay = averagePaid(x.seriesId) * used / 1e18;
        if (pay > 0) require(usdg.transfer(operator, pay), "Hourglass: USDG transfer failed");
        emit SessionSettled(sessionId, used, returned, pay);
    }

    /// If no GPU launched, or the operator never settles, the user gets everything back.
    function cancelSession(uint256 sessionId) external nonReentrant {
        Session storage x = sessions[sessionId];
        require(x.open, "Hourglass: session closed");
        require(
            msg.sender == operator || (msg.sender == x.user && block.timestamp > x.startedAt + SESSION_TIMEOUT),
            "Hourglass: not allowed"
        );
        x.open = false;
        series[x.seriesId].token.marketMove(address(this), x.user, x.locked);
        emit SessionSettled(sessionId, 0, x.locked, 0);
    }

    // ─── After expiry: swap unused hours back to USDG ───
    function swapExpired(uint256 id, uint256 amount) external nonReentrant {
        Series storage s = series[id];
        require(block.timestamp >= s.expiry, "Hourglass: not expired");
        require(priceFresh(s.gpu), "Hourglass: price stale");
        uint256 perHour = marketPrice[s.gpu];
        uint256 avg = averagePaid(id);
        if (avg < perHour) perHour = avg;
        uint256 refund = perHour * amount / 1e18 * (10000 - expiryFeeBps) / 10000;

        s.token.burn(msg.sender, amount);
        if (refund > 0) require(usdg.transfer(msg.sender, refund), "Hourglass: USDG transfer failed");
        emit ExpiredSwapped(msg.sender, id, amount, refund);
    }

    /// Owner moves out markup income and expiry fees. NOT enforced on-chain:
    /// the owner (multisig) is trusted not to touch USDG that backs unredeemed hours.
    function withdraw(address to, uint256 amount) external onlyOwner {
        require(usdg.transfer(to, amount), "Hourglass: USDG transfer failed");
    }
}
