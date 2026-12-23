// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

/// @title EcGFp5
/// @notice Tells whether ten limbs are an element of ecGFp5 (Thomas Pornin, ePrint 2022/274), the
///         group in which v2 ballots are encrypted. An election with a key outside the group
///         could never be counted, or its ballots would be readable.
/// @dev The group: points of y^2 = x (x^2 + 2x + 263 z) over GF(p)[z] / (z^5 - 3), p the
///      Goldilocks prime, for which x is not a square. A point is (x, u) with u = x / y, five
///      limbs each. voting_node/prover/src/ecgfp5.rs has the same.
library EcGFp5 {
    uint256 private constant P = 0xFFFFFFFF00000001;
    /// @dev 3^((p - 1) / 5): the p-th power of z is OMEGA z.
    uint256 private constant OMEGA = 1041288259238279555;

    /// @notice Whether `point` is an element of the group, other than the neutral one.
    function isElement(uint64[10] calldata point) internal view returns (bool) {
        uint256[5] memory x;
        uint256[5] memory u;
        for (uint256 i; i < 5; ++i) {
            (x[i], u[i]) = (point[i], point[i + 5]);
            if (x[i] >= P || u[i] >= P) return false;
        }
        // y = x / u in the curve's equation: x = u^2 (x^2 + 2x + 263 z).
        uint256[5] memory r = _mul(x, x);
        for (uint256 i; i < 5; ++i) {
            r[i] += 2 * x[i];
        }
        r[1] += 263;
        r = _mul(_mul(u, u), r);
        for (uint256 i; i < 5; ++i) {
            if (r[i] != x[i]) return false;
        }
        // x is a square exactly if its norm x · x^p · x^(p^2) · x^(p^3) · x^(p^4) is one in GF(p).
        // Zero, the neutral element's x, is neither.
        uint256[5] memory b = _mul(_frobenius(x, 1), _frobenius(x, 2));
        uint256 norm = _mul(x, _mul(b, _frobenius(b, 2)))[0];
        return _pow(norm, (P - 1) / 2) == P - 1;
    }

    /// @dev a b, for limbs below 2^70; the result is reduced.
    function _mul(uint256[5] memory a, uint256[5] memory b) private pure returns (uint256[5] memory c) {
        unchecked {
            for (uint256 k; k < 5; ++k) {
                uint256 sum;
                for (uint256 i; i < 5; ++i) {
                    // z^5 = 3
                    sum += i <= k ? a[i] * b[k - i] : 3 * a[i] * b[k + 5 - i];
                }
                c[k] = sum % P;
            }
        }
    }

    /// @dev a^(p^n)
    function _frobenius(uint256[5] memory a, uint256 n) private pure returns (uint256[5] memory c) {
        uint256 w = n == 1 ? OMEGA : mulmod(OMEGA, OMEGA, P);
        uint256 power = 1;
        for (uint256 i; i < 5; ++i) {
            c[i] = mulmod(a[i], power, P);
            power = mulmod(power, w, P);
        }
    }

    function _pow(uint256 a, uint256 e) private view returns (uint256 r) {
        (bool ok, bytes memory out) = address(5).staticcall(abi.encode(32, 32, 32, a, e, P));
        require(ok);
        r = abi.decode(out, (uint256));
    }
}
