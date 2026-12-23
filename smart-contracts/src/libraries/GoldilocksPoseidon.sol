// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {FriVerifyingKeys as K} from "../verifiers/fri/FriVerifyingKeys.sol";

/// @title GoldilocksPoseidon
/// @notice Plonky2's Poseidon permutation over Goldilocks (width 12, 8 full and 22 partial rounds,
///         x^7), for `FriVerifier`'s hash of its public inputs. Inputs and outputs are canonical
///         field elements.
library GoldilocksPoseidon {
    uint256 internal constant P = 0xFFFFFFFF00000001;

    /// @dev The permutation, in place.
    function permute(uint256[12] memory s) internal pure {
        bytes memory rc = K.POSEIDON_RC;
        assembly ("memory-safe") {
            // state := MDS · state. Row i of the matrix has row 0's numbers moved on by i places,
            // and 8 more in the first corner; so the state is laid out twice at tp (24 words).
            // One reduction a row: each sum is below 2^74.
            function mds(sp, tp) {
                mcopy(tp, sp, 384)
                mcopy(add(tp, 384), sp, 384)
                for { let i := 0 } lt(i, 384) { i := add(i, 32) } {
                    let a := add(tp, i)
                    let r := mul(mload(a), 17)
                    r := add(r, mul(mload(add(a, 32)), 15))
                    r := add(r, mul(mload(add(a, 64)), 41))
                    r := add(r, mul(mload(add(a, 96)), 16))
                    r := add(r, mul(mload(add(a, 128)), 2))
                    r := add(r, mul(mload(add(a, 160)), 28))
                    r := add(r, mul(mload(add(a, 192)), 13))
                    r := add(r, mul(mload(add(a, 224)), 13))
                    r := add(r, mul(mload(add(a, 256)), 39))
                    r := add(r, mul(mload(add(a, 288)), 18))
                    r := add(r, mul(mload(add(a, 320)), 34))
                    r := add(r, mul(mload(add(a, 352)), 20))
                    if iszero(i) { r := add(r, shl(3, mload(a))) }
                    mstore(add(sp, i), mod(r, P))
                }
            }
            let c := add(rc, 32)
            let t := mload(0x40)
            for { let round := 0 } lt(round, 30) { round := add(round, 1) } {
                for { let i := 0 } lt(i, 12) { i := add(i, 1) } {
                    let at := add(s, shl(5, i))
                    mstore(at, addmod(mload(at), shr(192, mload(add(c, shl(3, add(i, mul(12, round)))))), P))
                }
                let lanes := 1
                if or(lt(round, 4), gt(round, 25)) { lanes := 12 }
                for { let i := 0 } lt(i, lanes) { i := add(i, 1) } {
                    let at := add(s, shl(5, i))
                    let x := mload(at)
                    let x2 := mulmod(x, x, P)
                    mstore(at, mulmod(mulmod(x2, x2, P), mulmod(x2, x, P), P))
                }
                mds(s, t)
            }
        }
    }
}
