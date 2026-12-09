// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {FriBatchVerifierConstants as K} from "../verifiers/fri/FriBatchVerifierConstants.sol";

/// @title GoldilocksPoseidon
/// @notice Plonky2's Poseidon over Goldilocks (width 12, rate 8, 8 full and 22 partial rounds,
///         x^7) and its `hash_no_pad` sponge: the hash of the v2 L2 state (election leaves and
///         tree nodes, ballot commitments, election keys). `FriVerifier` uses the permutation
///         for its public-inputs hash; `ZkVotingRollupV2` uses the sponge for forced ballots
///         and desert exits. Inputs and outputs are canonical field elements (below P).
library GoldilocksPoseidon {
    uint256 internal constant P = 0xFFFFFFFF00000001;

    /// @notice `PoseidonHash::hash_no_pad`: overwrite the first elements of the state with each
    ///         8-element chunk, permute, and read the first four elements. No padding: callers
    ///         hash fixed-length inputs.
    function hashNoPad(uint256[] memory inputs) internal pure returns (uint256[4] memory h) {
        uint256[12] memory s;
        uint256 n = inputs.length;
        for (uint256 i; i < n; i += 8) {
            uint256 end = i + 8 < n ? i + 8 : n;
            for (uint256 j = i; j < end; ++j) {
                s[j - i] = inputs[j];
            }
            permute(s);
        }
        (h[0], h[1], h[2], h[3]) = (s[0], s[1], s[2], s[3]);
    }

    /// @notice A digest as 32 bytes: four canonical elements, big-endian (`state::digest_bytes`).
    function toBytes32(uint256[4] memory h) internal pure returns (bytes32) {
        return bytes32((h[0] << 192) | (h[1] << 128) | (h[2] << 64) | h[3]);
    }

    /// @notice The four elements of a 32-byte digest, in order.
    function elements(bytes32 d) internal pure returns (uint256[4] memory e) {
        uint256 v = uint256(d);
        (e[0], e[1], e[2], e[3]) =
        (v >> 192, (v >> 128) & 0xFFFFFFFFFFFFFFFF, (v >> 64) & 0xFFFFFFFFFFFFFFFF, v & 0xFFFFFFFFFFFFFFFF);
    }

    /// @notice Plonky2's tree node hash: hash_no_pad(left || right).
    function node(bytes32 left, bytes32 right) internal pure returns (bytes32) {
        uint256[4] memory l = elements(left);
        uint256[4] memory r = elements(right);
        uint256[12] memory s;
        (s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]) = (l[0], l[1], l[2], l[3], r[0], r[1], r[2], r[3]);
        permute(s);
        return bytes32((s[0] << 192) | (s[1] << 128) | (s[2] << 64) | s[3]);
    }

    /// @dev The permutation, in place.
    function permute(uint256[12] memory s) internal pure {
        bytes memory rc = K.POSEIDON_RC;
        assembly ("memory-safe") {
            // state := MDS · state over the base field: the circulant row
            // [17, 15, 41, 16, 2, 28, 13, 13, 39, 18, 34, 20] plus 8 at (0, 0), written out, with one
            // reduction per row (each sum is below 2^74). tp is 12 words of scratch.
            function mdsBase(sp, tp) {
                mstore(
                    add(tp, 0),
                    mod(
                        add(
                            add(
                                add(
                                    add(
                                        add(
                                            add(
                                                add(
                                                    add(
                                                        add(
                                                            add(
                                                                add(
                                                                    mul(mload(add(sp, 0)), 25),
                                                                    mul(mload(add(sp, 32)), 15)
                                                                ),
                                                                mul(mload(add(sp, 64)), 41)
                                                            ),
                                                            mul(mload(add(sp, 96)), 16)
                                                        ),
                                                        mul(mload(add(sp, 128)), 2)
                                                    ),
                                                    mul(mload(add(sp, 160)), 28)
                                                ),
                                                mul(mload(add(sp, 192)), 13)
                                            ),
                                            mul(mload(add(sp, 224)), 13)
                                        ),
                                        mul(mload(add(sp, 256)), 39)
                                    ),
                                    mul(mload(add(sp, 288)), 18)
                                ),
                                mul(mload(add(sp, 320)), 34)
                            ),
                            mul(mload(add(sp, 352)), 20)
                        ),
                        P
                    )
                )
                mstore(
                    add(tp, 32),
                    mod(
                        add(
                            add(
                                add(
                                    add(
                                        add(
                                            add(
                                                add(
                                                    add(
                                                        add(
                                                            add(
                                                                add(
                                                                    mul(mload(add(sp, 32)), 17),
                                                                    mul(mload(add(sp, 64)), 15)
                                                                ),
                                                                mul(mload(add(sp, 96)), 41)
                                                            ),
                                                            mul(mload(add(sp, 128)), 16)
                                                        ),
                                                        mul(mload(add(sp, 160)), 2)
                                                    ),
                                                    mul(mload(add(sp, 192)), 28)
                                                ),
                                                mul(mload(add(sp, 224)), 13)
                                            ),
                                            mul(mload(add(sp, 256)), 13)
                                        ),
                                        mul(mload(add(sp, 288)), 39)
                                    ),
                                    mul(mload(add(sp, 320)), 18)
                                ),
                                mul(mload(add(sp, 352)), 34)
                            ),
                            mul(mload(add(sp, 0)), 20)
                        ),
                        P
                    )
                )
                mstore(
                    add(tp, 64),
                    mod(
                        add(
                            add(
                                add(
                                    add(
                                        add(
                                            add(
                                                add(
                                                    add(
                                                        add(
                                                            add(
                                                                add(
                                                                    mul(mload(add(sp, 64)), 17),
                                                                    mul(mload(add(sp, 96)), 15)
                                                                ),
                                                                mul(mload(add(sp, 128)), 41)
                                                            ),
                                                            mul(mload(add(sp, 160)), 16)
                                                        ),
                                                        mul(mload(add(sp, 192)), 2)
                                                    ),
                                                    mul(mload(add(sp, 224)), 28)
                                                ),
                                                mul(mload(add(sp, 256)), 13)
                                            ),
                                            mul(mload(add(sp, 288)), 13)
                                        ),
                                        mul(mload(add(sp, 320)), 39)
                                    ),
                                    mul(mload(add(sp, 352)), 18)
                                ),
                                mul(mload(add(sp, 0)), 34)
                            ),
                            mul(mload(add(sp, 32)), 20)
                        ),
                        P
                    )
                )
                mstore(
                    add(tp, 96),
                    mod(
                        add(
                            add(
                                add(
                                    add(
                                        add(
                                            add(
                                                add(
                                                    add(
                                                        add(
                                                            add(
                                                                add(
                                                                    mul(mload(add(sp, 96)), 17),
                                                                    mul(mload(add(sp, 128)), 15)
                                                                ),
                                                                mul(mload(add(sp, 160)), 41)
                                                            ),
                                                            mul(mload(add(sp, 192)), 16)
                                                        ),
                                                        mul(mload(add(sp, 224)), 2)
                                                    ),
                                                    mul(mload(add(sp, 256)), 28)
                                                ),
                                                mul(mload(add(sp, 288)), 13)
                                            ),
                                            mul(mload(add(sp, 320)), 13)
                                        ),
                                        mul(mload(add(sp, 352)), 39)
                                    ),
                                    mul(mload(add(sp, 0)), 18)
                                ),
                                mul(mload(add(sp, 32)), 34)
                            ),
                            mul(mload(add(sp, 64)), 20)
                        ),
                        P
                    )
                )
                mstore(
                    add(tp, 128),
                    mod(
                        add(
                            add(
                                add(
                                    add(
                                        add(
                                            add(
                                                add(
                                                    add(
                                                        add(
                                                            add(
                                                                add(
                                                                    mul(mload(add(sp, 128)), 17),
                                                                    mul(mload(add(sp, 160)), 15)
                                                                ),
                                                                mul(mload(add(sp, 192)), 41)
                                                            ),
                                                            mul(mload(add(sp, 224)), 16)
                                                        ),
                                                        mul(mload(add(sp, 256)), 2)
                                                    ),
                                                    mul(mload(add(sp, 288)), 28)
                                                ),
                                                mul(mload(add(sp, 320)), 13)
                                            ),
                                            mul(mload(add(sp, 352)), 13)
                                        ),
                                        mul(mload(add(sp, 0)), 39)
                                    ),
                                    mul(mload(add(sp, 32)), 18)
                                ),
                                mul(mload(add(sp, 64)), 34)
                            ),
                            mul(mload(add(sp, 96)), 20)
                        ),
                        P
                    )
                )
                mstore(
                    add(tp, 160),
                    mod(
                        add(
                            add(
                                add(
                                    add(
                                        add(
                                            add(
                                                add(
                                                    add(
                                                        add(
                                                            add(
                                                                add(
                                                                    mul(mload(add(sp, 160)), 17),
                                                                    mul(mload(add(sp, 192)), 15)
                                                                ),
                                                                mul(mload(add(sp, 224)), 41)
                                                            ),
                                                            mul(mload(add(sp, 256)), 16)
                                                        ),
                                                        mul(mload(add(sp, 288)), 2)
                                                    ),
                                                    mul(mload(add(sp, 320)), 28)
                                                ),
                                                mul(mload(add(sp, 352)), 13)
                                            ),
                                            mul(mload(add(sp, 0)), 13)
                                        ),
                                        mul(mload(add(sp, 32)), 39)
                                    ),
                                    mul(mload(add(sp, 64)), 18)
                                ),
                                mul(mload(add(sp, 96)), 34)
                            ),
                            mul(mload(add(sp, 128)), 20)
                        ),
                        P
                    )
                )
                mstore(
                    add(tp, 192),
                    mod(
                        add(
                            add(
                                add(
                                    add(
                                        add(
                                            add(
                                                add(
                                                    add(
                                                        add(
                                                            add(
                                                                add(
                                                                    mul(mload(add(sp, 192)), 17),
                                                                    mul(mload(add(sp, 224)), 15)
                                                                ),
                                                                mul(mload(add(sp, 256)), 41)
                                                            ),
                                                            mul(mload(add(sp, 288)), 16)
                                                        ),
                                                        mul(mload(add(sp, 320)), 2)
                                                    ),
                                                    mul(mload(add(sp, 352)), 28)
                                                ),
                                                mul(mload(add(sp, 0)), 13)
                                            ),
                                            mul(mload(add(sp, 32)), 13)
                                        ),
                                        mul(mload(add(sp, 64)), 39)
                                    ),
                                    mul(mload(add(sp, 96)), 18)
                                ),
                                mul(mload(add(sp, 128)), 34)
                            ),
                            mul(mload(add(sp, 160)), 20)
                        ),
                        P
                    )
                )
                mstore(
                    add(tp, 224),
                    mod(
                        add(
                            add(
                                add(
                                    add(
                                        add(
                                            add(
                                                add(
                                                    add(
                                                        add(
                                                            add(
                                                                add(
                                                                    mul(mload(add(sp, 224)), 17),
                                                                    mul(mload(add(sp, 256)), 15)
                                                                ),
                                                                mul(mload(add(sp, 288)), 41)
                                                            ),
                                                            mul(mload(add(sp, 320)), 16)
                                                        ),
                                                        mul(mload(add(sp, 352)), 2)
                                                    ),
                                                    mul(mload(add(sp, 0)), 28)
                                                ),
                                                mul(mload(add(sp, 32)), 13)
                                            ),
                                            mul(mload(add(sp, 64)), 13)
                                        ),
                                        mul(mload(add(sp, 96)), 39)
                                    ),
                                    mul(mload(add(sp, 128)), 18)
                                ),
                                mul(mload(add(sp, 160)), 34)
                            ),
                            mul(mload(add(sp, 192)), 20)
                        ),
                        P
                    )
                )
                mstore(
                    add(tp, 256),
                    mod(
                        add(
                            add(
                                add(
                                    add(
                                        add(
                                            add(
                                                add(
                                                    add(
                                                        add(
                                                            add(
                                                                add(
                                                                    mul(mload(add(sp, 256)), 17),
                                                                    mul(mload(add(sp, 288)), 15)
                                                                ),
                                                                mul(mload(add(sp, 320)), 41)
                                                            ),
                                                            mul(mload(add(sp, 352)), 16)
                                                        ),
                                                        mul(mload(add(sp, 0)), 2)
                                                    ),
                                                    mul(mload(add(sp, 32)), 28)
                                                ),
                                                mul(mload(add(sp, 64)), 13)
                                            ),
                                            mul(mload(add(sp, 96)), 13)
                                        ),
                                        mul(mload(add(sp, 128)), 39)
                                    ),
                                    mul(mload(add(sp, 160)), 18)
                                ),
                                mul(mload(add(sp, 192)), 34)
                            ),
                            mul(mload(add(sp, 224)), 20)
                        ),
                        P
                    )
                )
                mstore(
                    add(tp, 288),
                    mod(
                        add(
                            add(
                                add(
                                    add(
                                        add(
                                            add(
                                                add(
                                                    add(
                                                        add(
                                                            add(
                                                                add(
                                                                    mul(mload(add(sp, 288)), 17),
                                                                    mul(mload(add(sp, 320)), 15)
                                                                ),
                                                                mul(mload(add(sp, 352)), 41)
                                                            ),
                                                            mul(mload(add(sp, 0)), 16)
                                                        ),
                                                        mul(mload(add(sp, 32)), 2)
                                                    ),
                                                    mul(mload(add(sp, 64)), 28)
                                                ),
                                                mul(mload(add(sp, 96)), 13)
                                            ),
                                            mul(mload(add(sp, 128)), 13)
                                        ),
                                        mul(mload(add(sp, 160)), 39)
                                    ),
                                    mul(mload(add(sp, 192)), 18)
                                ),
                                mul(mload(add(sp, 224)), 34)
                            ),
                            mul(mload(add(sp, 256)), 20)
                        ),
                        P
                    )
                )
                mstore(
                    add(tp, 320),
                    mod(
                        add(
                            add(
                                add(
                                    add(
                                        add(
                                            add(
                                                add(
                                                    add(
                                                        add(
                                                            add(
                                                                add(
                                                                    mul(mload(add(sp, 320)), 17),
                                                                    mul(mload(add(sp, 352)), 15)
                                                                ),
                                                                mul(mload(add(sp, 0)), 41)
                                                            ),
                                                            mul(mload(add(sp, 32)), 16)
                                                        ),
                                                        mul(mload(add(sp, 64)), 2)
                                                    ),
                                                    mul(mload(add(sp, 96)), 28)
                                                ),
                                                mul(mload(add(sp, 128)), 13)
                                            ),
                                            mul(mload(add(sp, 160)), 13)
                                        ),
                                        mul(mload(add(sp, 192)), 39)
                                    ),
                                    mul(mload(add(sp, 224)), 18)
                                ),
                                mul(mload(add(sp, 256)), 34)
                            ),
                            mul(mload(add(sp, 288)), 20)
                        ),
                        P
                    )
                )
                mstore(
                    add(tp, 352),
                    mod(
                        add(
                            add(
                                add(
                                    add(
                                        add(
                                            add(
                                                add(
                                                    add(
                                                        add(
                                                            add(
                                                                add(
                                                                    mul(mload(add(sp, 352)), 17),
                                                                    mul(mload(add(sp, 0)), 15)
                                                                ),
                                                                mul(mload(add(sp, 32)), 41)
                                                            ),
                                                            mul(mload(add(sp, 64)), 16)
                                                        ),
                                                        mul(mload(add(sp, 96)), 2)
                                                    ),
                                                    mul(mload(add(sp, 128)), 28)
                                                ),
                                                mul(mload(add(sp, 160)), 13)
                                            ),
                                            mul(mload(add(sp, 192)), 13)
                                        ),
                                        mul(mload(add(sp, 224)), 39)
                                    ),
                                    mul(mload(add(sp, 256)), 18)
                                ),
                                mul(mload(add(sp, 288)), 34)
                            ),
                            mul(mload(add(sp, 320)), 20)
                        ),
                        P
                    )
                )
                mcopy(sp, tp, 384)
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
                mdsBase(s, t)
            }
        }
    }
}
