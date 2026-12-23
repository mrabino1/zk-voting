// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {EcGFp5} from "../../src/libraries/EcGFp5.sol";
import {Fixture} from "./Fixture.sol";

/// @dev Which keys an election may have. The points come from the curve's reference
///      implementation and from the prover.
contract EcGFp5Test is Fixture {
    uint64 internal constant P = 0xFFFFFFFF00000001;

    function isElement(uint64[10] calldata p) external view returns (bool) {
        return EcGFp5.isElement(p);
    }

    /// The conventional generator: y = 4x.
    function _generator() internal pure returns (uint64[10] memory) {
        return [
            uint64(12883135586176881569),
            4356519642755055268,
            5248930565894896907,
            2165973894480315022,
            2448410071095648785,
            13835058052060938241,
            0,
            0,
            0,
            0
        ];
    }

    function _key(string memory path) internal view returns (uint64[10] memory p) {
        bytes memory b = vm.parseJsonBytes(json, path);
        assertEq(b.length, 80);
        for (uint256 i; i < 10; ++i) {
            for (uint256 k; k < 8; ++k) {
                p[i] = (p[i] << 8) | uint8(b[8 * i + k]);
            }
        }
    }

    function test_elements() public {
        _load();
        uint256 g = gasleft();
        assertTrue(this.isElement(_generator()));
        emit log_named_uint("gas", g - gasleft());
        assertTrue(this.isElement(_key(".election.keys.jointKey")));
        for (uint256 i; i < 3; ++i) {
            uint64[10] memory p = _key(string.concat(".election.keys.shares[", vm.toString(i), "]"));
            assertTrue(this.isElement(p));
            // The opposite element: -u.
            for (uint256 k = 5; k < 10; ++k) {
                p[k] = p[k] == 0 ? 0 : P - p[k];
            }
            assertTrue(this.isElement(p));
        }
    }

    function test_strangers() public view {
        uint64[10] memory p;
        assertFalse(this.isElement(p), "the neutral element");
        p[5] = 1;
        assertFalse(this.isElement(p), "x = 0");
        p = _generator();
        for (uint256 i; i < 10; ++i) {
            uint64 was = p[i];
            p[i] = was == P - 1 ? 0 : was + 1;
            assertFalse(this.isElement(p), "off the curve");
            // The same number written another way.
            unchecked {
                p[i] = was + P;
            }
            if (p[i] >= P) assertFalse(this.isElement(p), "not reduced");
            p[i] = was;
        }
        assertTrue(this.isElement(p));
    }

    /// The other point with the generator's slope: on the curve, but its x is a square, so it is
    /// outside the group. Ballots under such a key could not be counted.
    function test_theWrongHalfOfTheCurve() public view {
        uint64[10] memory p = _generator();
        // x' = b / x with b = 263 z, worked out by the reference.
        uint64[5] memory x = _otherRoot();
        for (uint256 i; i < 5; ++i) {
            p[i] = x[i];
        }
        assertFalse(this.isElement(p));
    }

    function _otherRoot() internal pure returns (uint64[5] memory) {
        return [
            uint64(5563608483237702766),
            14090224426659529053,
            13197813503519687414,
            16280770174934269299,
            15998333998318935536
        ];
    }
}
