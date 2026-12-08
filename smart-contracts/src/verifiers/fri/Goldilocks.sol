// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

/// @title Goldilocks
/// @notice Arithmetic in the Goldilocks field p = 2^64 - 2^32 + 1 and in Plonky2's quadratic
///         extension F[X]/(X^2 - 7), for `FriBatchVerifier`.
/// @dev Base elements are canonical (< P) uint256 values. An extension element a0 + a1·X is
///      packed into one word as `a0 | a1 << 64`, both halves canonical, so a function takes and
///      returns single words. Every function expects canonical inputs and returns canonical
///      outputs; the verifier checks canonicity where values enter from the proof.
library Goldilocks {
    uint256 internal constant P = 0xFFFFFFFF00000001;
    uint256 internal constant MASK = 0xFFFFFFFFFFFFFFFF;
    /// @dev The extension's non-residue: X^2 = W.
    uint256 internal constant W = 7;

    function add(uint256 a, uint256 b) internal pure returns (uint256 r) {
        assembly {
            r := addmod(a, b, P)
        }
    }

    function sub(uint256 a, uint256 b) internal pure returns (uint256 r) {
        assembly {
            r := addmod(a, sub(P, b), P)
        }
    }

    function mul(uint256 a, uint256 b) internal pure returns (uint256 r) {
        assembly {
            r := mulmod(a, b, P)
        }
    }

    /// @dev a^(P-2) by the modexp precompile; inv(0) = 0, which callers never rely on.
    function inv(uint256 a) internal view returns (uint256 r) {
        assembly ("memory-safe") {
            let m := mload(0x40)
            mstore(m, 32)
            mstore(add(m, 0x20), 32)
            mstore(add(m, 0x40), 32)
            mstore(add(m, 0x60), a)
            mstore(add(m, 0x80), 0xFFFFFFFEFFFFFFFF)
            mstore(add(m, 0xa0), 0xFFFFFFFF00000001)
            if iszero(staticcall(gas(), 0x05, m, 0xc0, m, 0x20)) { revert(0, 0) }
            r := mload(m)
        }
    }

    function pow(uint256 a, uint256 e) internal pure returns (uint256 r) {
        assembly {
            r := 1
            for {} e {} {
                if and(e, 1) { r := mulmod(r, a, P) }
                a := mulmod(a, a, P)
                e := shr(1, e)
            }
        }
    }

    // ------------------------------------------------------------------ extension

    function ext(uint256 a0, uint256 a1) internal pure returns (uint256 r) {
        assembly {
            r := or(a0, shl(64, a1))
        }
    }

    function eAdd(uint256 x, uint256 y) internal pure returns (uint256 r) {
        assembly {
            r := or(addmod(and(x, MASK), and(y, MASK), P), shl(64, addmod(shr(64, x), shr(64, y), P)))
        }
    }

    function eSub(uint256 x, uint256 y) internal pure returns (uint256 r) {
        assembly {
            r := or(addmod(and(x, MASK), sub(P, and(y, MASK)), P), shl(64, addmod(shr(64, x), sub(P, shr(64, y)), P)))
        }
    }

    function eMul(uint256 x, uint256 y) internal pure returns (uint256 r) {
        assembly {
            let a0 := and(x, MASK)
            let a1 := shr(64, x)
            let b0 := and(y, MASK)
            let b1 := shr(64, y)
            r := or(
                addmod(mulmod(a0, b0, P), mulmod(W, mulmod(a1, b1, P), P), P),
                shl(64, addmod(mulmod(a0, b1, P), mulmod(a1, b0, P), P))
            )
        }
    }

    /// @dev x · s for a base-field s.
    function eScale(uint256 x, uint256 s) internal pure returns (uint256 r) {
        assembly {
            r := or(mulmod(and(x, MASK), s, P), shl(64, mulmod(shr(64, x), s, P)))
        }
    }

    function eSquare(uint256 x) internal pure returns (uint256) {
        return eMul(x, x);
    }

    function eInv(uint256 x) internal view returns (uint256) {
        uint256 a0 = x & MASK;
        uint256 a1 = x >> 64;
        uint256 d = addmod(mulmod(a0, a0, P), P - mulmod(W, mulmod(a1, a1, P), P), P);
        uint256 di = inv(d);
        return mulmod(a0, di, P) | (mulmod(P - a1, di, P) << 64);
    }

    function eDiv(uint256 x, uint256 y) internal view returns (uint256) {
        return eMul(x, eInv(y));
    }

    /// @dev x^(2^k).
    function eExpPow2(uint256 x, uint256 k) internal pure returns (uint256) {
        unchecked {
            for (uint256 i; i < k; ++i) {
                x = eMul(x, x);
            }
        }
        return x;
    }

    /// @dev Reverses the byte order of a 64-bit word (Plonky2 serializes little-endian).
    function rev64(uint256 x) internal pure returns (uint256 r) {
        assembly {
            x := or(shr(8, and(x, 0xFF00FF00FF00FF00)), shl(8, and(x, 0x00FF00FF00FF00FF)))
            x := or(shr(16, and(x, 0xFFFF0000FFFF0000)), shl(16, and(x, 0x0000FFFF0000FFFF)))
            r := or(shr(32, x), shl(32, and(x, 0xFFFFFFFF)))
        }
    }
}
