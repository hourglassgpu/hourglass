// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Test harness for Remix VM only. Not for deployment.
import "https://hourglass-green.vercel.app/contracts/HourglassV1.sol";
import "https://hourglass-green.vercel.app/contracts/MockUSDG.sol";

// ---- TEST HARNESS (Remix VM only) ----

contract Poster {
    function post(Hourglass h, uint8 g, uint256 p) external { h.postPrice(g, p); }
}

/// Deploy this first (no arguments). It creates Hourglass and hands all roles to the caller.
contract HourglassDeployer {
    function make(address usdg) external returns (Hourglass h) {
        h = new Hourglass(usdg, msg.sender, msg.sender);
        h.setRoles(msg.sender, msg.sender, msg.sender);
    }
}

/// Deploy HourglassDeployer, then deploy this with its address,
/// call step1(), wait ~5 seconds, then call step2().
/// Each step reverts with "FAIL: ..." if any check fails.
contract HourglassE2E {
    MockUSDG public usdg;
    Hourglass public hg;
    Poster public poster;
    HourglassDeployer public immutable deployer;

    constructor(HourglassDeployer d) { deployer = d; }

    function _eq(uint256 a, uint256 b, string memory what) internal pure {
        require(a == b, string.concat("FAIL: ", what));
    }

    function _reverts(address target, bytes memory data, string memory reason) internal {
        (bool ok, bytes memory ret) = target.call(data);
        require(!ok, string.concat("FAIL no revert: ", reason));
        require(keccak256(ret) == keccak256(abi.encodeWithSignature("Error(string)", reason)),
            string.concat("FAIL wrong revert, wanted: ", reason));
    }

    function _tok(uint256 id) internal view returns (HourToken t) {
        (t,,,,,,,) = hg.series(id);
    }

    function step1() external returns (string memory) {
        usdg = new MockUSDG();
        hg = deployer.make(address(usdg));
        poster = new Poster();
        require(hg.owner() == address(this), "FAIL: owner");

        // Prices (USDG 6 decimals)
        hg.postPrice(0, 526000);
        hg.postPrice(1, 1790000);
        hg.postPrice(2, 3960000);
        require(hg.priceFresh(2), "FAIL: price fresh");

        // Nine series: 3 GPUs x 30/90/180 days
        uint16[3] memory prem = [uint16(200), 600, 1200];
        uint64[3] memory dur = [uint64(30 days), 90 days, 180 days];
        for (uint8 g = 0; g < 3; g++) {
            for (uint256 t = 0; t < 3; t++) {
                hg.createSeries(g, prem[t], uint64(block.timestamp) + dur[t], 500, "Hourglass test", "hTEST");
            }
        }
        _eq(hg.seriesCount(), 9, "seriesCount 9");
        _eq(hg.quote(7), 4791600, "quote(7) = 4.7916 USDG");
        _eq(hg.quote(0), 526000 * 11700 / 10000, "quote(0)");

        // Buy 100 H100 90-day hours
        usdg.mint(address(this), 10000e6);
        usdg.approve(address(hg), type(uint256).max);
        hg.mint(7, 100);
        HourToken h7 = _tok(7);
        _eq(usdg.balanceOf(address(hg)), 479160000, "reserve after mint");
        _eq(h7.balanceOf(address(this)), 100e18, "100 hours minted");
        (,,,,, uint256 sold, uint256 paid,) = hg.series(7);
        _eq(sold, 100, "soldHours");
        _eq(paid, 479160000, "paidUsdg");
        _eq(hg.averagePaid(7), 4791600, "averagePaid");

        // Session: lock 2h, use 1.25h
        uint256 before = usdg.balanceOf(address(this));
        uint256 sid = hg.startSession(7, 2e18);
        _eq(sid, 0, "session id 0");
        _eq(h7.balanceOf(address(this)), 98e18, "2h in escrow");
        _eq(h7.balanceOf(address(hg)), 2e18, "escrow holds 2h");
        hg.settle(0, 1.25e18);
        _eq(h7.balanceOf(address(this)), 98.75e18, "0.75h returned");
        _eq(h7.totalSupply(), 98.75e18, "1.25h burned");
        _eq(usdg.balanceOf(address(this)) - before, 5989500, "operator paid 5.9895");
        _reverts(address(hg), abi.encodeCall(Hourglass.settle, (0, 1)), "Hourglass: session closed");

        // Cancel path
        hg.startSession(7, 1e18);
        hg.cancelSession(1);
        _eq(h7.balanceOf(address(this)), 98.75e18, "cancel returns all");
        _reverts(address(hg), abi.encodeCall(Hourglass.startSession, (7, 1e17)), "Hourglass: min 0.25 hours");
        _reverts(address(hg), abi.encodeCall(Hourglass.settle, (0, 5e18)), "Hourglass: session closed");

        // Keeper jump guard (keeper that isn't the owner)
        hg.setRoles(address(this), address(poster), address(this));
        _reverts(address(poster), abi.encodeCall(Poster.post, (hg, 2, 5000000)), "Hourglass: jump over 15%, owner must post");
        poster.post(hg, 2, 4100000);
        poster.post(hg, 2, 3960000);
        _reverts(address(poster), abi.encodeCall(Poster.post, (hg, 2, 0)), "Hourglass: zero price");
        hg.setRoles(address(this), address(this), address(this));

        // Fees, pause
        _reverts(address(hg), abi.encodeCall(Hourglass.setFees, (6000, 500)), "Hourglass: fee too high");
        hg.setPaused(true);
        _reverts(address(hg), abi.encodeCall(Hourglass.mint, (7, 1)), "Hourglass: paused");
        hg.setPaused(false);

        // Short series for swap-back (expires in 3 seconds), cap 50
        hg.createSeries(2, 200, uint64(block.timestamp) + 3, 50, "Test H100", "hH100-T");
        hg.mint(9, 5);
        _reverts(address(hg), abi.encodeCall(Hourglass.mint, (9, 46)), "Hourglass: series cap reached");
        _reverts(address(hg), abi.encodeCall(Hourglass.swapExpired, (9, 5e18)), "Hourglass: not expired");
        _reverts(address(hg), abi.encodeCall(Hourglass.mint, (9, 0)), "Hourglass: zero hours");
        _reverts(address(hg), abi.encodeWithSignature("createSeries(uint8,uint16,uint64,uint256,string,string)", 2, 200, uint64(1), 50, "x", "x"), "Hourglass: expiry in past");
        return "step1 ok: all checks passed";
    }

    function step2() external returns (string memory) {
        HourToken t9 = _tok(9);
        _eq(t9.balanceOf(address(this)), 5e18, "5 test hours held");
        uint256 before = usdg.balanceOf(address(this));
        hg.swapExpired(9, 5e18);
        // min(market 3.96, avg 4.6332) x 5h x 95%
        _eq(usdg.balanceOf(address(this)) - before, 18810000, "swap-back refund 18.81");
        _eq(t9.balanceOf(address(this)), 0, "expired hours burned");
        _reverts(address(hg), abi.encodeCall(Hourglass.mint, (9, 1)), "Hourglass: series closed");
        _reverts(address(hg), abi.encodeCall(Hourglass.startSession, (9, 1e18)), "Hourglass: series expired");
        // 479.16 + 23.166 - 5.9895 - 18.81 = 477.5265 USDG left in reserve
        _eq(usdg.balanceOf(address(hg)), 477526500, "reserve balance");
        hg.withdraw(address(this), 1);
        return "step2 ok: all checks passed";
    }
}
