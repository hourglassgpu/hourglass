// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/*
    Hourglass v3 — prepaid GPU hours on Robinhood Chain, paid in USDG.

    One core contract (Hourglass) does five jobs:
      - price feed      (keeper posts GPU prices; at most 15% move per hour)
      - minter          (sells hour tokens per series at a locked price)
      - reserve vault   (each series keeps its own USDG reserve that backs its hours)
      - escrow + settle (locks hours for a GPU session, burns what was used, returns the rest)
      - expiry swap     (after expiry, unused hours swap back to USDG)

    Each series has its own HourToken (ERC-20, 18 decimals, 1e18 = one GPU-hour).

    What v3 changes from v2: the GPU list is no longer fixed at three. It starts with five
    (0 RTX 4090, 1 A100 80GB, 2 H100, 3 H200, 4 B200) and the owner can add more with addGpu.
    A GPU can never be removed or renamed, so existing series keep their meaning.
    Everything else is the same as v2.

    What v2 changed from v1 (see the internal review):
      H1  Each series tracks its own reserve. Payouts are a pro-rata share of that reserve,
          so a series can never pay out more than it took in.
      H2  The owner can only withdraw surplus (markup, fees, stray USDG), never reserves.
      H3  A session can't be billed for more time than has passed since it started.
      H4  If prices go stale for 3 days, swap-back still works, paying the reserve share.
      M1  Prices can move at most 15% per hour, however many times they are posted.
      M2  Each series keeps the fees it was created with. Fees can only go up on unsold series.
      M3  mint(id, hours, maxCost) reverts if the price moved above what the buyer accepted.
      L1  Ownership moves in two steps: propose, then accept.
      L2  Every admin action emits an event.
      L3  createSeries checks the GPU id, premium and cap.

    Reviewed by an automated pass only. Get an independent audit before holding real volume.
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
        require(to != address(0), "HourToken: zero address");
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
    uint256 public constant VERSION = 3;

    // ─── Config ───
    IERC20 public immutable usdg;          // USDG on Robinhood Chain
    address public owner;                  // should be a multisig
    address public pendingOwner;           // set by setRoles, takes over with acceptOwnership
    address public keeper;                 // posts prices
    address public operator;               // backend: runs sessions, settles

    uint16 public markupBps = 500;         // default markup for new series (5%)
    uint16 public expiryFeeBps = 500;      // default swap-back fee for new series (5%)
    uint16 public constant MAX_MARKUP_BPS = 5000;
    uint16 public constant MAX_EXPIRY_FEE_BPS = 2000;
    uint16 public constant MAX_PREMIUM_BPS = 5000;
    uint16 public constant MAX_JUMP_BPS = 1500;          // largest move per PRICE_WINDOW
    uint64 public constant PRICE_WINDOW = 1 hours;
    uint64 public constant MAX_PRICE_AGE = 26 hours;     // older than this = stale
    uint64 public constant STALE_FALLBACK = 3 days;      // stale this long = swap-back pays the reserve share
    uint64 public constant SESSION_TIMEOUT = 7 days;
    uint8 public constant MAX_GPUS = 64;
    uint8 public gpuCount;                               // GPU ids are 0 .. gpuCount-1
    mapping(uint8 => string) public gpuName;             // 0 RTX 4090, 1 A100 80GB, 2 H100, 3 H200, 4 B200
    bool public paused;

    // ─── Price feed: USDG base units per GPU-hour, per GPU type ───
    mapping(uint8 => uint256) public marketPrice;
    mapping(uint8 => uint64) public priceUpdatedAt;
    mapping(uint8 => uint256) public anchorPrice;        // price at the start of the current window
    mapping(uint8 => uint64) public anchorAt;

    // ─── Series ───
    // The first eight fields keep v1's order so existing readers still decode them.
    struct Series {
        HourToken token;
        uint8 gpu;
        uint16 premiumBps;     // forward premium for this expiry length
        uint64 expiry;
        uint256 capHours;      // max whole hours this series can sell
        uint256 soldHours;     // whole hours sold
        uint256 paidUsdg;      // total USDG taken in, markup included (for the average price)
        bool active;
        uint256 reserve;       // USDG that backs this series' outstanding hours
        uint16 markupBps;      // fixed when the series is created
        uint16 expiryFeeBps;   // fixed when the series is created
    }
    Series[] internal _series;
    uint256 public totalReserve;           // sum of every series' reserve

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

    event GpuAdded(uint8 indexed gpu, string name);
    event PricePosted(uint8 indexed gpu, uint256 price);
    event SeriesCreated(uint256 indexed seriesId, address token, uint8 gpu, uint64 expiry, uint256 capHours);
    event Minted(address indexed buyer, uint256 indexed seriesId, uint256 hoursBought, uint256 cost);
    event SessionStarted(uint256 indexed sessionId, address indexed user, uint256 indexed seriesId, uint256 locked);
    event SessionSettled(uint256 indexed sessionId, uint256 used, uint256 returned, uint256 paidToOperator);
    event ExpiredSwapped(address indexed user, uint256 indexed seriesId, uint256 amount, uint256 refund);
    event RolesSet(address keeper, address operator);
    event OwnershipProposed(address indexed current, address indexed proposed);
    event OwnershipAccepted(address indexed previous, address indexed current);
    event FeesSet(uint16 markupBps, uint16 expiryFeeBps);
    event SeriesFeesSet(uint256 indexed seriesId, uint16 markupBps, uint16 expiryFeeBps);
    event PausedSet(bool paused);
    event SeriesActiveSet(uint256 indexed seriesId, bool active);
    event Withdrawn(address indexed to, uint256 amount);
    event SeriesSwept(uint256 indexed seriesId, uint256 amount);

    modifier onlyOwner() { require(msg.sender == owner, "Hourglass: only owner"); _; }
    modifier onlyKeeper() { require(msg.sender == keeper || msg.sender == owner, "Hourglass: only keeper"); _; }
    modifier onlyOperator() { require(msg.sender == operator, "Hourglass: only operator"); _; }
    modifier whenLive() { require(!paused, "Hourglass: paused"); _; }
    modifier nonReentrant() { require(_lock == 1, "Hourglass: reentrant"); _lock = 2; _; _lock = 1; }

    constructor(address _usdg, address _keeper, address _operator) {
        require(_usdg != address(0) && _keeper != address(0) && _operator != address(0), "Hourglass: zero address");
        usdg = IERC20(_usdg);
        owner = msg.sender;
        keeper = _keeper;
        operator = _operator;
        emit RolesSet(_keeper, _operator);
        _addGpu("RTX 4090");
        _addGpu("A100 80GB");
        _addGpu("H100");
        _addGpu("H200");
        _addGpu("B200");
    }

    // ─── Admin ───

    /// Adds a GPU type. Ids only grow; a GPU can't be removed or renamed.
    function addGpu(string calldata name) external onlyOwner returns (uint8 id) {
        id = _addGpu(name);
    }

    function _addGpu(string memory name) internal returns (uint8 id) {
        require(gpuCount < MAX_GPUS, "Hourglass: too many gpus");
        require(bytes(name).length > 0 && bytes(name).length <= 32, "Hourglass: bad gpu name");
        id = gpuCount;
        gpuName[id] = name;
        gpuCount = id + 1;
        emit GpuAdded(id, name);
    }

    /// Sets keeper and operator at once. A different _owner is only proposed: it takes over
    /// when that address calls acceptOwnership, so a typo can't lock everyone out.
    function setRoles(address _owner, address _keeper, address _operator) external onlyOwner {
        require(_keeper != address(0) && _operator != address(0), "Hourglass: zero address");
        keeper = _keeper;
        operator = _operator;
        emit RolesSet(_keeper, _operator);
        if (_owner != owner) {
            require(_owner != address(0), "Hourglass: zero address");
            pendingOwner = _owner;
            emit OwnershipProposed(owner, _owner);
        }
    }

    function acceptOwnership() external {
        require(msg.sender == pendingOwner, "Hourglass: not proposed owner");
        emit OwnershipAccepted(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }

    /// Sets the defaults for new series and applies them to series that haven't sold anything yet.
    /// Series with buyers keep their fees, so nobody's terms change after they buy.
    function setFees(uint16 _markupBps, uint16 _expiryFeeBps) external onlyOwner {
        require(_markupBps <= MAX_MARKUP_BPS && _expiryFeeBps <= MAX_EXPIRY_FEE_BPS, "Hourglass: fee too high");
        markupBps = _markupBps;
        expiryFeeBps = _expiryFeeBps;
        emit FeesSet(_markupBps, _expiryFeeBps);
        for (uint256 i = 0; i < _series.length; i++) {
            if (_series[i].soldHours == 0) _setSeriesFees(i, _markupBps, _expiryFeeBps);
        }
    }

    /// Fees on a series with buyers can only go down.
    function lowerSeriesFees(uint256 id, uint16 _markupBps, uint16 _expiryFeeBps) external onlyOwner {
        Series storage s = _series[id];
        require(_markupBps <= s.markupBps && _expiryFeeBps <= s.expiryFeeBps, "Hourglass: can only lower");
        _setSeriesFees(id, _markupBps, _expiryFeeBps);
    }

    function _setSeriesFees(uint256 id, uint16 _markupBps, uint16 _expiryFeeBps) internal {
        _series[id].markupBps = _markupBps;
        _series[id].expiryFeeBps = _expiryFeeBps;
        emit SeriesFeesSet(id, _markupBps, _expiryFeeBps);
    }

    function setPaused(bool _paused) external onlyOwner {
        paused = _paused;
        emit PausedSet(_paused);
    }

    function createSeries(
        uint8 gpu,
        uint16 premiumBps,
        uint64 expiry,
        uint256 capHours,
        string calldata name,
        string calldata symbol
    ) external onlyOwner returns (uint256 id) {
        require(gpu < gpuCount, "Hourglass: unknown gpu");
        require(premiumBps <= MAX_PREMIUM_BPS, "Hourglass: premium too high");
        require(capHours > 0, "Hourglass: zero cap");
        require(bytes(name).length > 0 && bytes(symbol).length > 0, "Hourglass: empty name");
        require(expiry > block.timestamp, "Hourglass: expiry in past");
        HourToken token = new HourToken(name, symbol, gpu, expiry);
        Series storage s = _series.push();
        s.token = token;
        s.gpu = gpu;
        s.premiumBps = premiumBps;
        s.expiry = expiry;
        s.capHours = capHours;
        s.active = true;
        s.markupBps = markupBps;
        s.expiryFeeBps = expiryFeeBps;
        id = _series.length - 1;
        emit SeriesCreated(id, address(token), gpu, expiry, capHours);
        emit SeriesFeesSet(id, markupBps, expiryFeeBps);
    }

    function setSeriesActive(uint256 id, bool active) external onlyOwner {
        _series[id].active = active;
        emit SeriesActiveSet(id, active);
    }

    // ─── Price feed ───

    /// Within any one-hour window the price can move at most 15% from where the window started.
    /// The only exception: the owner may set any price when there is no fresh price (first post,
    /// or after the feed was down for over 26 hours).
    function postPrice(uint8 gpu, uint256 price) external onlyKeeper {
        require(gpu < gpuCount, "Hourglass: unknown gpu");
        require(price > 0, "Hourglass: zero price");
        if (msg.sender == owner && !priceFresh(gpu)) {
            anchorPrice[gpu] = price;
            anchorAt[gpu] = uint64(block.timestamp);
        } else {
            uint256 prev = marketPrice[gpu];
            require(prev != 0, "Hourglass: owner must post the first price");
            if (block.timestamp >= uint256(anchorAt[gpu]) + PRICE_WINDOW) {
                anchorPrice[gpu] = prev;
                anchorAt[gpu] = uint64(block.timestamp);
            }
            uint256 a = anchorPrice[gpu];
            uint256 diff = price > a ? price - a : a - price;
            require(diff * 10000 <= a * MAX_JUMP_BPS, "Hourglass: over 15% in an hour");
        }
        marketPrice[gpu] = price;
        priceUpdatedAt[gpu] = uint64(block.timestamp);
        emit PricePosted(gpu, price);
    }

    function priceFresh(uint8 gpu) public view returns (bool) {
        return marketPrice[gpu] > 0 && block.timestamp - priceUpdatedAt[gpu] <= MAX_PRICE_AGE;
    }

    // ─── Views ───
    function seriesCount() external view returns (uint256) { return _series.length; }

    /// One series. Encodes as 11 words; the first eight are in v1's order.
    function series(uint256 id) external view returns (Series memory) { return _series[id]; }
    function sessionCount() external view returns (uint256) { return sessions.length; }

    /// USDG base units for one GPU-hour in this series, today (markup and premium included).
    function quote(uint256 id) public view returns (uint256) {
        Series storage s = _series[id];
        return marketPrice[s.gpu] * (10000 + s.markupBps + s.premiumBps) / 10000;
    }

    /// The part of the quote that goes into the series reserve (premium included, markup not).
    function reserveQuote(uint256 id) public view returns (uint256) {
        Series storage s = _series[id];
        return marketPrice[s.gpu] * (10000 + s.premiumBps) / 10000;
    }

    function averagePaid(uint256 id) public view returns (uint256) {
        Series storage s = _series[id];
        return s.soldHours == 0 ? 0 : s.paidUsdg / s.soldHours;
    }

    /// USDG base units backing one hour of this series right now.
    function reserveRate(uint256 id) public view returns (uint256) {
        Series storage s = _series[id];
        uint256 supply = s.token.totalSupply();
        return supply == 0 ? 0 : s.reserve * 1e18 / supply;
    }

    /// USDG the owner may withdraw: everything not backing hours.
    function surplus() public view returns (uint256) {
        uint256 bal = usdg.balanceOf(address(this));
        return bal > totalReserve ? bal - totalReserve : 0;
    }

    /// Most hours (18 decimals) a session may be billed for right now: minutes since it
    /// started, rounded up, plus one minute of clock slack, never more than was locked.
    function billableHours(uint256 sessionId) public view returns (uint256) {
        Session storage x = sessions[sessionId];
        uint256 minutes_ = (block.timestamp - x.startedAt + 59) / 60 + 1;
        uint256 cap = (minutes_ * 1e18 + 59) / 60;
        return cap < x.locked ? cap : x.locked;
    }

    // ─── Buy hours ───
    function mint(uint256 id, uint256 hoursAmount) external {
        _mint(id, hoursAmount, type(uint256).max);
    }

    /// Same as mint, but reverts if the total cost is above maxCost.
    function mint(uint256 id, uint256 hoursAmount, uint256 maxCost) external {
        _mint(id, hoursAmount, maxCost);
    }

    function _mint(uint256 id, uint256 hoursAmount, uint256 maxCost) internal whenLive nonReentrant {
        Series storage s = _series[id];
        require(s.active && block.timestamp < s.expiry, "Hourglass: series closed");
        require(hoursAmount > 0, "Hourglass: zero hours");
        require(s.soldHours + hoursAmount <= s.capHours, "Hourglass: series cap reached");
        require(priceFresh(s.gpu), "Hourglass: price stale");

        uint256 cost = quote(id) * hoursAmount;
        require(cost <= maxCost, "Hourglass: price moved above max cost");
        uint256 toReserve = reserveQuote(id) * hoursAmount;
        s.soldHours += hoursAmount;
        s.paidUsdg += cost;
        s.reserve += toReserve;
        totalReserve += toReserve;

        require(usdg.transferFrom(msg.sender, address(this), cost), "Hourglass: USDG transfer failed");
        s.token.mint(msg.sender, hoursAmount * 1e18);
        emit Minted(msg.sender, id, hoursAmount, cost);
    }

    // ─── Redeem: escrow, then settle ───
    function startSession(uint256 id, uint256 amount) external whenLive nonReentrant returns (uint256 sessionId) {
        Series storage s = _series[id];
        require(block.timestamp < s.expiry, "Hourglass: series expired");
        require(amount >= 25e16, "Hourglass: min 0.25 hours");
        s.token.marketMove(msg.sender, address(this), amount);
        sessions.push(Session(msg.sender, id, amount, uint64(block.timestamp), true));
        sessionId = sessions.length - 1;
        emit SessionStarted(sessionId, msg.sender, id, amount);
    }

    /// Operator reports metered use. Used hours are burned, the rest goes back.
    /// The operator is paid the series' reserve share for the used hours.
    function settle(uint256 sessionId, uint256 used) external onlyOperator nonReentrant {
        Session storage x = sessions[sessionId];
        require(x.open, "Hourglass: session closed");
        require(used <= billableHours(sessionId), "Hourglass: used over time elapsed");
        x.open = false;

        Series storage s = _series[x.seriesId];
        uint256 pay = 0;
        if (used > 0) {
            pay = s.reserve * used / s.token.totalSupply();
            s.reserve -= pay;
            totalReserve -= pay;
            s.token.burn(address(this), used);
        }
        uint256 returned = x.locked - used;
        if (returned > 0) s.token.marketMove(address(this), x.user, returned);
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
        _series[x.seriesId].token.marketMove(address(this), x.user, x.locked);
        emit SessionSettled(sessionId, 0, x.locked, 0);
    }

    // ─── After expiry: swap unused hours back to USDG ───

    /// Pays the holder's share of the series reserve, capped at the market value of the hours
    /// when a fresh price exists, minus the series' swap-back fee. If no price has been posted
    /// for 3 days, the share is paid without the market cap so holders are never stuck.
    function swapExpired(uint256 id, uint256 amount) external nonReentrant {
        Series storage s = _series[id];
        require(block.timestamp >= s.expiry, "Hourglass: not expired");
        require(amount > 0, "Hourglass: zero amount");
        uint256 gross = s.reserve * amount / s.token.totalSupply();
        if (priceFresh(s.gpu)) {
            uint256 marketValue = marketPrice[s.gpu] * amount / 1e18;
            if (marketValue < gross) gross = marketValue;
        } else {
            require(block.timestamp - priceUpdatedAt[s.gpu] > STALE_FALLBACK, "Hourglass: price stale, try again later");
        }
        uint256 refund = gross * (10000 - s.expiryFeeBps) / 10000;

        s.reserve -= gross;
        totalReserve -= gross;
        s.token.burn(msg.sender, amount);
        if (refund > 0) require(usdg.transfer(msg.sender, refund), "Hourglass: USDG transfer failed");
        emit ExpiredSwapped(msg.sender, id, amount, refund);
    }

    /// After every hour of an expired series is gone, what's left of its reserve becomes surplus.
    function sweepSeries(uint256 id) external onlyOwner {
        Series storage s = _series[id];
        require(block.timestamp >= s.expiry && s.token.totalSupply() == 0, "Hourglass: hours still outstanding");
        uint256 amount = s.reserve;
        s.reserve = 0;
        totalReserve -= amount;
        emit SeriesSwept(id, amount);
    }

    /// Owner withdraws markup, fees and anything else not backing hours. Reserves can't be touched.
    function withdraw(address to, uint256 amount) external onlyOwner nonReentrant {
        require(to != address(0), "Hourglass: zero address");
        require(amount <= surplus(), "Hourglass: amount over surplus");
        require(usdg.transfer(to, amount), "Hourglass: USDG transfer failed");
        emit Withdrawn(to, amount);
    }
}
