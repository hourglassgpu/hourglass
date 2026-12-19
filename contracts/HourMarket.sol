// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/*
    HourMarket: a fixed-price market for Hourglass hour tokens, paid in USDG.

    - A seller lists hours from any Hourglass series at a price per GPU-hour. The hours move into
      this contract (escrow) until they are bought or the seller cancels.
    - A buyer takes all or part of a listing. USDG goes straight from the buyer to the seller
      (minus the market fee, if any), and the hours go straight to the buyer.
    - Only tokens created by the Hourglass contract can be listed, and only before their series expires.
    - Cancel always works, even when the market is paused, so escrowed hours can never get stuck.
    - The owner can pause new listings and buys and set a fee of at most 3%. The owner can never move
      escrowed hours or anyone's USDG.

    Units: amounts are hour-token base units (1e18 = one GPU-hour). Prices are USDG base units
    (6 decimals) per whole GPU-hour. The buyer pays amount * price / 1e18, rounded up.

    Unaudited. Reviewed by an automated test suite only (/markettest).
*/

interface IERC20Like {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address who) external view returns (uint256);
}

interface IHourglass {
    // series(id) returns a struct whose first four fields are the same in Hourglass v1 and v2:
    // token, gpu, premiumBps, expiry. The market reads only token and expiry, so it works with both.
    function series(uint256 id) external view;
    function seriesCount() external view returns (uint256);
    function usdg() external view returns (address);
}

contract HourMarket {
    uint256 public constant VERSION = 1;
    uint16 public constant MAX_FEE_BPS = 300;           // 3%
    uint256 public constant MIN_AMOUNT = 1e16;          // 0.01 hour

    IHourglass public immutable hourglass;
    IERC20Like public immutable usdg;

    address public owner;
    address public pendingOwner;
    address public feeTo;
    uint16 public feeBps;
    bool public paused;

    struct Listing {
        address seller;
        uint256 seriesId;
        address token;
        uint64 expiry;
        uint256 amount;        // hours left in escrow, 18 decimals
        uint256 price;         // USDG base units per whole GPU-hour
        bool open;
    }
    Listing[] public listings;

    uint256 private _lock = 1;

    event Listed(uint256 indexed listingId, address indexed seller, uint256 indexed seriesId, uint256 amount, uint256 price);
    event Bought(uint256 indexed listingId, address indexed buyer, uint256 amount, uint256 cost, uint256 fee);
    event Cancelled(uint256 indexed listingId, uint256 returned);
    event Repriced(uint256 indexed listingId, uint256 price);
    event FeeSet(uint16 feeBps, address feeTo);
    event PausedSet(bool paused);
    event OwnershipProposed(address indexed current, address indexed proposed);
    event OwnershipAccepted(address indexed previous, address indexed current);

    modifier onlyOwner() { require(msg.sender == owner, "HourMarket: only owner"); _; }
    modifier whenLive() { require(!paused, "HourMarket: paused"); _; }
    modifier nonReentrant() { require(_lock == 1, "HourMarket: reentrant"); _lock = 2; _; _lock = 1; }

    constructor(address _hourglass, address _feeTo) {
        require(_hourglass != address(0) && _feeTo != address(0), "HourMarket: zero address");
        hourglass = IHourglass(_hourglass);
        usdg = IERC20Like(IHourglass(_hourglass).usdg());
        owner = msg.sender;
        feeTo = _feeTo;
    }

    // ─── Trading ───

    /// List `amount` hours of series `seriesId` at `price` USDG base units per hour.
    /// Approve this contract on the hour token first.
    function list(uint256 seriesId, uint256 amount, uint256 price) external whenLive nonReentrant returns (uint256 listingId) {
        require(seriesId < hourglass.seriesCount(), "HourMarket: unknown series");
        (address token, uint64 expiry) = _seriesInfo(seriesId);
        require(token != address(0), "HourMarket: unknown series");
        require(block.timestamp < expiry, "HourMarket: series expired");
        require(amount >= MIN_AMOUNT, "HourMarket: amount too small");
        require(price > 0, "HourMarket: zero price");
        require(price <= 1e12, "HourMarket: price too high");   // $1,000,000 per hour: catches unit mistakes

        uint256 before = IERC20Like(token).balanceOf(address(this));
        _pull(token, msg.sender, amount);
        require(IERC20Like(token).balanceOf(address(this)) - before == amount, "HourMarket: transfer short");

        listingId = listings.length;
        listings.push(Listing(msg.sender, seriesId, token, expiry, amount, price, true));
        emit Listed(listingId, msg.sender, seriesId, amount, price);
    }

    /// Buy `amount` hours from a listing. Reverts if the cost would be above `maxCost`.
    /// Approve this contract on USDG first.
    function buy(uint256 listingId, uint256 amount, uint256 maxCost) external whenLive nonReentrant returns (uint256 cost) {
        require(listingId < listings.length, "HourMarket: unknown listing");
        Listing storage l = listings[listingId];
        require(l.open, "HourMarket: listing closed");
        require(block.timestamp < l.expiry, "HourMarket: series expired");
        require(amount > 0 && amount <= l.amount, "HourMarket: bad amount");
        uint256 left = l.amount - amount;
        require(left == 0 || left >= MIN_AMOUNT, "HourMarket: leaves dust");

        cost = costOf(amount, l.price);
        require(cost <= maxCost, "HourMarket: price above max cost");
        uint256 fee = cost * feeBps / 10000;

        l.amount = left;
        if (left == 0) l.open = false;

        _pull(address(usdg), msg.sender, cost);
        if (fee > 0) _push(address(usdg), feeTo, fee);
        _push(address(usdg), l.seller, cost - fee);
        _push(l.token, msg.sender, amount);
        emit Bought(listingId, msg.sender, amount, cost, fee);
    }

    /// Take a listing off the market and get the remaining hours back. Works while paused.
    function cancel(uint256 listingId) external nonReentrant {
        require(listingId < listings.length, "HourMarket: unknown listing");
        Listing storage l = listings[listingId];
        require(msg.sender == l.seller, "HourMarket: not seller");
        require(l.open, "HourMarket: listing closed");
        uint256 back = l.amount;
        l.amount = 0;
        l.open = false;
        _push(l.token, l.seller, back);
        emit Cancelled(listingId, back);
    }

    /// Change the price of an open listing.
    function reprice(uint256 listingId, uint256 price) external whenLive {
        require(listingId < listings.length, "HourMarket: unknown listing");
        Listing storage l = listings[listingId];
        require(msg.sender == l.seller, "HourMarket: not seller");
        require(l.open, "HourMarket: listing closed");
        require(price > 0 && price <= 1e12, "HourMarket: bad price");
        l.price = price;
        emit Repriced(listingId, price);
    }

    // ─── Views ───

    function listingCount() external view returns (uint256) { return listings.length; }

    /// USDG cost of `amount` hours at `price` per hour, rounded up.
    function costOf(uint256 amount, uint256 price) public pure returns (uint256) {
        return (amount * price + 1e18 - 1) / 1e18;
    }

    /// Up to `count` listings starting at `start`, for the website.
    function getListings(uint256 start, uint256 count) external view returns (Listing[] memory out) {
        uint256 n = listings.length;
        if (start >= n) return new Listing[](0);
        uint256 end = start + count > n ? n : start + count;
        out = new Listing[](end - start);
        for (uint256 i = start; i < end; i++) out[i - start] = listings[i];
    }

    // ─── Admin ───

    function setFee(uint16 _feeBps, address _feeTo) external onlyOwner {
        require(_feeBps <= MAX_FEE_BPS, "HourMarket: fee too high");
        require(_feeTo != address(0), "HourMarket: zero address");
        feeBps = _feeBps;
        feeTo = _feeTo;
        emit FeeSet(_feeBps, _feeTo);
    }

    function setPaused(bool _paused) external onlyOwner {
        paused = _paused;
        emit PausedSet(_paused);
    }

    function proposeOwner(address next) external onlyOwner {
        pendingOwner = next;
        emit OwnershipProposed(owner, next);
    }

    function acceptOwnership() external {
        require(msg.sender == pendingOwner && msg.sender != address(0), "HourMarket: not pending owner");
        emit OwnershipAccepted(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }

    // ─── Series lookup (Hourglass v1 and v2) ───

    function _seriesInfo(uint256 id) internal view returns (address token, uint64 expiry) {
        (bool ok, bytes memory ret) = address(hourglass).staticcall(abi.encodeWithSelector(IHourglass.series.selector, id));
        require(ok && ret.length >= 128, "HourMarket: unknown series");
        uint256 t;
        uint256 e;
        assembly {
            t := mload(add(ret, 32))     // word 0: token
            e := mload(add(ret, 128))    // word 3: expiry
        }
        require(t >> 160 == 0 && e >> 64 == 0, "HourMarket: bad series data");
        token = address(uint160(t));
        expiry = uint64(e);
    }

    // ─── Token moves that also accept tokens returning nothing ───

    function _pull(address token, address from, uint256 amount) internal {
        (bool ok, bytes memory ret) = token.call(abi.encodeWithSelector(IERC20Like.transferFrom.selector, from, address(this), amount));
        require(ok && (ret.length == 0 || abi.decode(ret, (bool))), "HourMarket: transfer in failed");
    }

    function _push(address token, address to, uint256 amount) internal {
        (bool ok, bytes memory ret) = token.call(abi.encodeWithSelector(IERC20Like.transfer.selector, to, amount));
        require(ok && (ret.length == 0 || abi.decode(ret, (bool))), "HourMarket: transfer out failed");
    }
}
