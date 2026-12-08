// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {Goldilocks as G} from "./Goldilocks.sol";
import {FriBatchVerifierConstants as K} from "./FriBatchVerifierConstants.sol";

/// @title Plonky2Gates
/// @notice The gate constraints of the Keccak last layer (voting_node/prover/src/keccak_wrap.rs),
///         evaluated at zeta, as Plonky2 1.1's `evaluate_gate_constraints` does. Each gate is a
///         port of that gate's `eval_unfiltered` in plonky2/src/gates/, with its wire layout.
/// @dev The circuit uses 13 gates in three selector groups:
///        0: Noop, Constant(2), PoseidonMds, PublicInput, BaseSum(63, B=2), ReducingExtension(32), Reducing(43)
///        1: ArithmeticExtension(10), Arithmetic(20), MulExtension(13), RandomAccess(bits 4, 4 copies, 2 constants)
///        2: CosetInterpolation(subgroup 2^4, degree 6), Poseidon
///      `FriBatchVerifierConstants` is generated with a check that the gate set is unchanged.
///      Values are packed extension elements (see `Goldilocks`). An "algebra" element of
///      F_ext[Y]/(Y^2 - 7) is a pair of them, read from two consecutive wires.
///      The gates are written in Yul for gas; each Yul gate mirrors the Rust code line by line.
library Plonky2Gates {
    uint256 internal constant NUM_CONSTRAINTS = 123;
    uint256 internal constant UNUSED_SELECTOR = 0xFFFFFFFF;
    uint256 private constant P = 0xFFFFFFFF00000001;
    uint256 private constant M = 0xFFFFFFFFFFFFFFFF;
    /// @dev Poseidon's circulant MDS row [17, 15, 41, 16, 2, 28, 13, 13, 39, 18, 34, 20], one
    ///      byte each from the top; its diagonal adds 8 at (0, 0).
    uint256 private constant CIRC = 0x110f2910021c0d0d271222140000000000000000000000000000000000000000;
    /// @dev The CosetInterpolation gate's barycentric weights for the 2^4 subgroup.
    bytes private constant WEIGHTS =
        hex"efffffff10000001000000000000010000000000001000000000000100000000000010000000000001000000000000000000000ffffffff00000ffffffff00000ffffffff0000000fffffffeffffff01fffffffefff00001fffffffe00000001ffffefff00000001feffffff00000001ffffffef00000011fffeffff00010001";

    /// @param c the opened constants: 3 selectors, then 2 gate constants.
    /// @param w the 135 opened wires.
    /// @param piHash the public-input hash (4 base elements).
    function evaluate(uint256[] memory c, uint256[] memory w, uint256[4] memory piHash)
        internal
        pure
        returns (uint256[] memory out)
    {
        out = new uint256[](NUM_CONSTRAINTS);
        uint256[13] memory f;
        for (uint256 g = 1; g < 7; ++g) {
            f[g] = _filter(g, 0, 7, c[0]);
        }
        for (uint256 g = 7; g < 11; ++g) {
            f[g] = _filter(g, 7, 11, c[1]);
        }
        f[11] = _filter(11, 11, 13, c[2]);
        f[12] = _filter(12, 11, 13, c[2]);
        bytes memory rc = K.POSEIDON_RC;
        bytes memory weights = WEIGHTS;
        uint256 c0 = c[3];
        uint256 c1 = c[4];
        assembly ("memory-safe") {
            function eadd(x, y) -> r {
                r := or(addmod(and(x, M), and(y, M), P), shl(64, addmod(shr(64, x), shr(64, y), P)))
            }
            function esub(x, y) -> r {
                r := or(addmod(and(x, M), sub(P, and(y, M)), P), shl(64, addmod(shr(64, x), sub(P, shr(64, y)), P)))
            }
            function emul(x, y) -> r {
                let a0 := and(x, M)
                let a1 := shr(64, x)
                let b0 := and(y, M)
                let b1 := shr(64, y)
                r := or(
                    addmod(mulmod(a0, b0, P), mulmod(7, mulmod(a1, b1, P), P), P),
                    shl(64, addmod(mulmod(a0, b1, P), mulmod(a1, b0, P), P))
                )
            }
            function escale(x, s) -> r {
                r := or(mulmod(and(x, M), s, P), shl(64, mulmod(shr(64, x), s, P)))
            }
            // (a0 + a1 Y)(b0 + b1 Y), Y^2 = 7
            function amul(a0, a1, b0, b1) -> c0_, c1_ {
                c0_ := eadd(emul(a0, b0), escale(emul(a1, b1), 7))
                c1_ := eadd(emul(a0, b1), emul(a1, b0))
            }
            function wire(wp, i) -> v {
                v := mload(add(wp, shl(5, i)))
            }
            function acc(op, k, f_, v) {
                let a := add(op, shl(5, k))
                mstore(a, eadd(mload(a), emul(f_, v)))
            }
            function acc2(op, k, f_, v0, v1) {
                acc(op, k, f_, v0)
                acc(op, add(k, 1), f_, v1)
            }
            function sbox(x) -> r {
                let x2 := emul(x, x)
                r := emul(emul(x2, x2), emul(x2, x))
            }
            // state[i] += round constant (round, i), for 12 lanes at sp
            function addRc(sp, rcp, round) {
                for { let i := 0 } lt(i, 12) { i := add(i, 1) } {
                    let a := add(sp, shl(5, i))
                    let k := shr(192, mload(add(rcp, shl(3, add(i, mul(12, round))))))
                    mstore(a, or(addmod(and(mload(a), M), k, P), and(mload(a), not(M))))
                }
            }
            // state := MDS · state on extension elements: the same matrix on both halves of
            // each element, split into tp (low halves, 12 words) and tp + 384 (high halves).
            function mdsExt(sp, tp) {
                for { let i := 0 } lt(i, 12) { i := add(i, 1) } {
                    let x := mload(add(sp, shl(5, i)))
                    mstore(add(tp, shl(5, i)), and(x, M))
                    mstore(add(tp, add(384, shl(5, i))), shr(64, x))
                }
                mstore(
                    add(sp, 0),
                    or(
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
                                                                        mul(mload(add(tp, 0)), 25),
                                                                        mul(mload(add(tp, 32)), 15)
                                                                    ),
                                                                    mul(mload(add(tp, 64)), 41)
                                                                ),
                                                                mul(mload(add(tp, 96)), 16)
                                                            ),
                                                            mul(mload(add(tp, 128)), 2)
                                                        ),
                                                        mul(mload(add(tp, 160)), 28)
                                                    ),
                                                    mul(mload(add(tp, 192)), 13)
                                                ),
                                                mul(mload(add(tp, 224)), 13)
                                            ),
                                            mul(mload(add(tp, 256)), 39)
                                        ),
                                        mul(mload(add(tp, 288)), 18)
                                    ),
                                    mul(mload(add(tp, 320)), 34)
                                ),
                                mul(mload(add(tp, 352)), 20)
                            ),
                            P
                        ),
                        shl(
                            64,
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
                                                                            mul(mload(add(tp, 384)), 25),
                                                                            mul(mload(add(tp, 416)), 15)
                                                                        ),
                                                                        mul(mload(add(tp, 448)), 41)
                                                                    ),
                                                                    mul(mload(add(tp, 480)), 16)
                                                                ),
                                                                mul(mload(add(tp, 512)), 2)
                                                            ),
                                                            mul(mload(add(tp, 544)), 28)
                                                        ),
                                                        mul(mload(add(tp, 576)), 13)
                                                    ),
                                                    mul(mload(add(tp, 608)), 13)
                                                ),
                                                mul(mload(add(tp, 640)), 39)
                                            ),
                                            mul(mload(add(tp, 672)), 18)
                                        ),
                                        mul(mload(add(tp, 704)), 34)
                                    ),
                                    mul(mload(add(tp, 736)), 20)
                                ),
                                P
                            )
                        )
                    )
                )
                mstore(
                    add(sp, 32),
                    or(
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
                                                                        mul(mload(add(tp, 32)), 17),
                                                                        mul(mload(add(tp, 64)), 15)
                                                                    ),
                                                                    mul(mload(add(tp, 96)), 41)
                                                                ),
                                                                mul(mload(add(tp, 128)), 16)
                                                            ),
                                                            mul(mload(add(tp, 160)), 2)
                                                        ),
                                                        mul(mload(add(tp, 192)), 28)
                                                    ),
                                                    mul(mload(add(tp, 224)), 13)
                                                ),
                                                mul(mload(add(tp, 256)), 13)
                                            ),
                                            mul(mload(add(tp, 288)), 39)
                                        ),
                                        mul(mload(add(tp, 320)), 18)
                                    ),
                                    mul(mload(add(tp, 352)), 34)
                                ),
                                mul(mload(add(tp, 0)), 20)
                            ),
                            P
                        ),
                        shl(
                            64,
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
                                                                            mul(mload(add(tp, 416)), 17),
                                                                            mul(mload(add(tp, 448)), 15)
                                                                        ),
                                                                        mul(mload(add(tp, 480)), 41)
                                                                    ),
                                                                    mul(mload(add(tp, 512)), 16)
                                                                ),
                                                                mul(mload(add(tp, 544)), 2)
                                                            ),
                                                            mul(mload(add(tp, 576)), 28)
                                                        ),
                                                        mul(mload(add(tp, 608)), 13)
                                                    ),
                                                    mul(mload(add(tp, 640)), 13)
                                                ),
                                                mul(mload(add(tp, 672)), 39)
                                            ),
                                            mul(mload(add(tp, 704)), 18)
                                        ),
                                        mul(mload(add(tp, 736)), 34)
                                    ),
                                    mul(mload(add(tp, 384)), 20)
                                ),
                                P
                            )
                        )
                    )
                )
                mstore(
                    add(sp, 64),
                    or(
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
                                                                        mul(mload(add(tp, 64)), 17),
                                                                        mul(mload(add(tp, 96)), 15)
                                                                    ),
                                                                    mul(mload(add(tp, 128)), 41)
                                                                ),
                                                                mul(mload(add(tp, 160)), 16)
                                                            ),
                                                            mul(mload(add(tp, 192)), 2)
                                                        ),
                                                        mul(mload(add(tp, 224)), 28)
                                                    ),
                                                    mul(mload(add(tp, 256)), 13)
                                                ),
                                                mul(mload(add(tp, 288)), 13)
                                            ),
                                            mul(mload(add(tp, 320)), 39)
                                        ),
                                        mul(mload(add(tp, 352)), 18)
                                    ),
                                    mul(mload(add(tp, 0)), 34)
                                ),
                                mul(mload(add(tp, 32)), 20)
                            ),
                            P
                        ),
                        shl(
                            64,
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
                                                                            mul(mload(add(tp, 448)), 17),
                                                                            mul(mload(add(tp, 480)), 15)
                                                                        ),
                                                                        mul(mload(add(tp, 512)), 41)
                                                                    ),
                                                                    mul(mload(add(tp, 544)), 16)
                                                                ),
                                                                mul(mload(add(tp, 576)), 2)
                                                            ),
                                                            mul(mload(add(tp, 608)), 28)
                                                        ),
                                                        mul(mload(add(tp, 640)), 13)
                                                    ),
                                                    mul(mload(add(tp, 672)), 13)
                                                ),
                                                mul(mload(add(tp, 704)), 39)
                                            ),
                                            mul(mload(add(tp, 736)), 18)
                                        ),
                                        mul(mload(add(tp, 384)), 34)
                                    ),
                                    mul(mload(add(tp, 416)), 20)
                                ),
                                P
                            )
                        )
                    )
                )
                mstore(
                    add(sp, 96),
                    or(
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
                                                                        mul(mload(add(tp, 96)), 17),
                                                                        mul(mload(add(tp, 128)), 15)
                                                                    ),
                                                                    mul(mload(add(tp, 160)), 41)
                                                                ),
                                                                mul(mload(add(tp, 192)), 16)
                                                            ),
                                                            mul(mload(add(tp, 224)), 2)
                                                        ),
                                                        mul(mload(add(tp, 256)), 28)
                                                    ),
                                                    mul(mload(add(tp, 288)), 13)
                                                ),
                                                mul(mload(add(tp, 320)), 13)
                                            ),
                                            mul(mload(add(tp, 352)), 39)
                                        ),
                                        mul(mload(add(tp, 0)), 18)
                                    ),
                                    mul(mload(add(tp, 32)), 34)
                                ),
                                mul(mload(add(tp, 64)), 20)
                            ),
                            P
                        ),
                        shl(
                            64,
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
                                                                            mul(mload(add(tp, 480)), 17),
                                                                            mul(mload(add(tp, 512)), 15)
                                                                        ),
                                                                        mul(mload(add(tp, 544)), 41)
                                                                    ),
                                                                    mul(mload(add(tp, 576)), 16)
                                                                ),
                                                                mul(mload(add(tp, 608)), 2)
                                                            ),
                                                            mul(mload(add(tp, 640)), 28)
                                                        ),
                                                        mul(mload(add(tp, 672)), 13)
                                                    ),
                                                    mul(mload(add(tp, 704)), 13)
                                                ),
                                                mul(mload(add(tp, 736)), 39)
                                            ),
                                            mul(mload(add(tp, 384)), 18)
                                        ),
                                        mul(mload(add(tp, 416)), 34)
                                    ),
                                    mul(mload(add(tp, 448)), 20)
                                ),
                                P
                            )
                        )
                    )
                )
                mstore(
                    add(sp, 128),
                    or(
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
                                                                        mul(mload(add(tp, 128)), 17),
                                                                        mul(mload(add(tp, 160)), 15)
                                                                    ),
                                                                    mul(mload(add(tp, 192)), 41)
                                                                ),
                                                                mul(mload(add(tp, 224)), 16)
                                                            ),
                                                            mul(mload(add(tp, 256)), 2)
                                                        ),
                                                        mul(mload(add(tp, 288)), 28)
                                                    ),
                                                    mul(mload(add(tp, 320)), 13)
                                                ),
                                                mul(mload(add(tp, 352)), 13)
                                            ),
                                            mul(mload(add(tp, 0)), 39)
                                        ),
                                        mul(mload(add(tp, 32)), 18)
                                    ),
                                    mul(mload(add(tp, 64)), 34)
                                ),
                                mul(mload(add(tp, 96)), 20)
                            ),
                            P
                        ),
                        shl(
                            64,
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
                                                                            mul(mload(add(tp, 512)), 17),
                                                                            mul(mload(add(tp, 544)), 15)
                                                                        ),
                                                                        mul(mload(add(tp, 576)), 41)
                                                                    ),
                                                                    mul(mload(add(tp, 608)), 16)
                                                                ),
                                                                mul(mload(add(tp, 640)), 2)
                                                            ),
                                                            mul(mload(add(tp, 672)), 28)
                                                        ),
                                                        mul(mload(add(tp, 704)), 13)
                                                    ),
                                                    mul(mload(add(tp, 736)), 13)
                                                ),
                                                mul(mload(add(tp, 384)), 39)
                                            ),
                                            mul(mload(add(tp, 416)), 18)
                                        ),
                                        mul(mload(add(tp, 448)), 34)
                                    ),
                                    mul(mload(add(tp, 480)), 20)
                                ),
                                P
                            )
                        )
                    )
                )
                mstore(
                    add(sp, 160),
                    or(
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
                                                                        mul(mload(add(tp, 160)), 17),
                                                                        mul(mload(add(tp, 192)), 15)
                                                                    ),
                                                                    mul(mload(add(tp, 224)), 41)
                                                                ),
                                                                mul(mload(add(tp, 256)), 16)
                                                            ),
                                                            mul(mload(add(tp, 288)), 2)
                                                        ),
                                                        mul(mload(add(tp, 320)), 28)
                                                    ),
                                                    mul(mload(add(tp, 352)), 13)
                                                ),
                                                mul(mload(add(tp, 0)), 13)
                                            ),
                                            mul(mload(add(tp, 32)), 39)
                                        ),
                                        mul(mload(add(tp, 64)), 18)
                                    ),
                                    mul(mload(add(tp, 96)), 34)
                                ),
                                mul(mload(add(tp, 128)), 20)
                            ),
                            P
                        ),
                        shl(
                            64,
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
                                                                            mul(mload(add(tp, 544)), 17),
                                                                            mul(mload(add(tp, 576)), 15)
                                                                        ),
                                                                        mul(mload(add(tp, 608)), 41)
                                                                    ),
                                                                    mul(mload(add(tp, 640)), 16)
                                                                ),
                                                                mul(mload(add(tp, 672)), 2)
                                                            ),
                                                            mul(mload(add(tp, 704)), 28)
                                                        ),
                                                        mul(mload(add(tp, 736)), 13)
                                                    ),
                                                    mul(mload(add(tp, 384)), 13)
                                                ),
                                                mul(mload(add(tp, 416)), 39)
                                            ),
                                            mul(mload(add(tp, 448)), 18)
                                        ),
                                        mul(mload(add(tp, 480)), 34)
                                    ),
                                    mul(mload(add(tp, 512)), 20)
                                ),
                                P
                            )
                        )
                    )
                )
                mstore(
                    add(sp, 192),
                    or(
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
                                                                        mul(mload(add(tp, 192)), 17),
                                                                        mul(mload(add(tp, 224)), 15)
                                                                    ),
                                                                    mul(mload(add(tp, 256)), 41)
                                                                ),
                                                                mul(mload(add(tp, 288)), 16)
                                                            ),
                                                            mul(mload(add(tp, 320)), 2)
                                                        ),
                                                        mul(mload(add(tp, 352)), 28)
                                                    ),
                                                    mul(mload(add(tp, 0)), 13)
                                                ),
                                                mul(mload(add(tp, 32)), 13)
                                            ),
                                            mul(mload(add(tp, 64)), 39)
                                        ),
                                        mul(mload(add(tp, 96)), 18)
                                    ),
                                    mul(mload(add(tp, 128)), 34)
                                ),
                                mul(mload(add(tp, 160)), 20)
                            ),
                            P
                        ),
                        shl(
                            64,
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
                                                                            mul(mload(add(tp, 576)), 17),
                                                                            mul(mload(add(tp, 608)), 15)
                                                                        ),
                                                                        mul(mload(add(tp, 640)), 41)
                                                                    ),
                                                                    mul(mload(add(tp, 672)), 16)
                                                                ),
                                                                mul(mload(add(tp, 704)), 2)
                                                            ),
                                                            mul(mload(add(tp, 736)), 28)
                                                        ),
                                                        mul(mload(add(tp, 384)), 13)
                                                    ),
                                                    mul(mload(add(tp, 416)), 13)
                                                ),
                                                mul(mload(add(tp, 448)), 39)
                                            ),
                                            mul(mload(add(tp, 480)), 18)
                                        ),
                                        mul(mload(add(tp, 512)), 34)
                                    ),
                                    mul(mload(add(tp, 544)), 20)
                                ),
                                P
                            )
                        )
                    )
                )
                mstore(
                    add(sp, 224),
                    or(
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
                                                                        mul(mload(add(tp, 224)), 17),
                                                                        mul(mload(add(tp, 256)), 15)
                                                                    ),
                                                                    mul(mload(add(tp, 288)), 41)
                                                                ),
                                                                mul(mload(add(tp, 320)), 16)
                                                            ),
                                                            mul(mload(add(tp, 352)), 2)
                                                        ),
                                                        mul(mload(add(tp, 0)), 28)
                                                    ),
                                                    mul(mload(add(tp, 32)), 13)
                                                ),
                                                mul(mload(add(tp, 64)), 13)
                                            ),
                                            mul(mload(add(tp, 96)), 39)
                                        ),
                                        mul(mload(add(tp, 128)), 18)
                                    ),
                                    mul(mload(add(tp, 160)), 34)
                                ),
                                mul(mload(add(tp, 192)), 20)
                            ),
                            P
                        ),
                        shl(
                            64,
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
                                                                            mul(mload(add(tp, 608)), 17),
                                                                            mul(mload(add(tp, 640)), 15)
                                                                        ),
                                                                        mul(mload(add(tp, 672)), 41)
                                                                    ),
                                                                    mul(mload(add(tp, 704)), 16)
                                                                ),
                                                                mul(mload(add(tp, 736)), 2)
                                                            ),
                                                            mul(mload(add(tp, 384)), 28)
                                                        ),
                                                        mul(mload(add(tp, 416)), 13)
                                                    ),
                                                    mul(mload(add(tp, 448)), 13)
                                                ),
                                                mul(mload(add(tp, 480)), 39)
                                            ),
                                            mul(mload(add(tp, 512)), 18)
                                        ),
                                        mul(mload(add(tp, 544)), 34)
                                    ),
                                    mul(mload(add(tp, 576)), 20)
                                ),
                                P
                            )
                        )
                    )
                )
                mstore(
                    add(sp, 256),
                    or(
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
                                                                        mul(mload(add(tp, 256)), 17),
                                                                        mul(mload(add(tp, 288)), 15)
                                                                    ),
                                                                    mul(mload(add(tp, 320)), 41)
                                                                ),
                                                                mul(mload(add(tp, 352)), 16)
                                                            ),
                                                            mul(mload(add(tp, 0)), 2)
                                                        ),
                                                        mul(mload(add(tp, 32)), 28)
                                                    ),
                                                    mul(mload(add(tp, 64)), 13)
                                                ),
                                                mul(mload(add(tp, 96)), 13)
                                            ),
                                            mul(mload(add(tp, 128)), 39)
                                        ),
                                        mul(mload(add(tp, 160)), 18)
                                    ),
                                    mul(mload(add(tp, 192)), 34)
                                ),
                                mul(mload(add(tp, 224)), 20)
                            ),
                            P
                        ),
                        shl(
                            64,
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
                                                                            mul(mload(add(tp, 640)), 17),
                                                                            mul(mload(add(tp, 672)), 15)
                                                                        ),
                                                                        mul(mload(add(tp, 704)), 41)
                                                                    ),
                                                                    mul(mload(add(tp, 736)), 16)
                                                                ),
                                                                mul(mload(add(tp, 384)), 2)
                                                            ),
                                                            mul(mload(add(tp, 416)), 28)
                                                        ),
                                                        mul(mload(add(tp, 448)), 13)
                                                    ),
                                                    mul(mload(add(tp, 480)), 13)
                                                ),
                                                mul(mload(add(tp, 512)), 39)
                                            ),
                                            mul(mload(add(tp, 544)), 18)
                                        ),
                                        mul(mload(add(tp, 576)), 34)
                                    ),
                                    mul(mload(add(tp, 608)), 20)
                                ),
                                P
                            )
                        )
                    )
                )
                mstore(
                    add(sp, 288),
                    or(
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
                                                                        mul(mload(add(tp, 288)), 17),
                                                                        mul(mload(add(tp, 320)), 15)
                                                                    ),
                                                                    mul(mload(add(tp, 352)), 41)
                                                                ),
                                                                mul(mload(add(tp, 0)), 16)
                                                            ),
                                                            mul(mload(add(tp, 32)), 2)
                                                        ),
                                                        mul(mload(add(tp, 64)), 28)
                                                    ),
                                                    mul(mload(add(tp, 96)), 13)
                                                ),
                                                mul(mload(add(tp, 128)), 13)
                                            ),
                                            mul(mload(add(tp, 160)), 39)
                                        ),
                                        mul(mload(add(tp, 192)), 18)
                                    ),
                                    mul(mload(add(tp, 224)), 34)
                                ),
                                mul(mload(add(tp, 256)), 20)
                            ),
                            P
                        ),
                        shl(
                            64,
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
                                                                            mul(mload(add(tp, 672)), 17),
                                                                            mul(mload(add(tp, 704)), 15)
                                                                        ),
                                                                        mul(mload(add(tp, 736)), 41)
                                                                    ),
                                                                    mul(mload(add(tp, 384)), 16)
                                                                ),
                                                                mul(mload(add(tp, 416)), 2)
                                                            ),
                                                            mul(mload(add(tp, 448)), 28)
                                                        ),
                                                        mul(mload(add(tp, 480)), 13)
                                                    ),
                                                    mul(mload(add(tp, 512)), 13)
                                                ),
                                                mul(mload(add(tp, 544)), 39)
                                            ),
                                            mul(mload(add(tp, 576)), 18)
                                        ),
                                        mul(mload(add(tp, 608)), 34)
                                    ),
                                    mul(mload(add(tp, 640)), 20)
                                ),
                                P
                            )
                        )
                    )
                )
                mstore(
                    add(sp, 320),
                    or(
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
                                                                        mul(mload(add(tp, 320)), 17),
                                                                        mul(mload(add(tp, 352)), 15)
                                                                    ),
                                                                    mul(mload(add(tp, 0)), 41)
                                                                ),
                                                                mul(mload(add(tp, 32)), 16)
                                                            ),
                                                            mul(mload(add(tp, 64)), 2)
                                                        ),
                                                        mul(mload(add(tp, 96)), 28)
                                                    ),
                                                    mul(mload(add(tp, 128)), 13)
                                                ),
                                                mul(mload(add(tp, 160)), 13)
                                            ),
                                            mul(mload(add(tp, 192)), 39)
                                        ),
                                        mul(mload(add(tp, 224)), 18)
                                    ),
                                    mul(mload(add(tp, 256)), 34)
                                ),
                                mul(mload(add(tp, 288)), 20)
                            ),
                            P
                        ),
                        shl(
                            64,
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
                                                                            mul(mload(add(tp, 704)), 17),
                                                                            mul(mload(add(tp, 736)), 15)
                                                                        ),
                                                                        mul(mload(add(tp, 384)), 41)
                                                                    ),
                                                                    mul(mload(add(tp, 416)), 16)
                                                                ),
                                                                mul(mload(add(tp, 448)), 2)
                                                            ),
                                                            mul(mload(add(tp, 480)), 28)
                                                        ),
                                                        mul(mload(add(tp, 512)), 13)
                                                    ),
                                                    mul(mload(add(tp, 544)), 13)
                                                ),
                                                mul(mload(add(tp, 576)), 39)
                                            ),
                                            mul(mload(add(tp, 608)), 18)
                                        ),
                                        mul(mload(add(tp, 640)), 34)
                                    ),
                                    mul(mload(add(tp, 672)), 20)
                                ),
                                P
                            )
                        )
                    )
                )
                mstore(
                    add(sp, 352),
                    or(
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
                                                                        mul(mload(add(tp, 352)), 17),
                                                                        mul(mload(add(tp, 0)), 15)
                                                                    ),
                                                                    mul(mload(add(tp, 32)), 41)
                                                                ),
                                                                mul(mload(add(tp, 64)), 16)
                                                            ),
                                                            mul(mload(add(tp, 96)), 2)
                                                        ),
                                                        mul(mload(add(tp, 128)), 28)
                                                    ),
                                                    mul(mload(add(tp, 160)), 13)
                                                ),
                                                mul(mload(add(tp, 192)), 13)
                                            ),
                                            mul(mload(add(tp, 224)), 39)
                                        ),
                                        mul(mload(add(tp, 256)), 18)
                                    ),
                                    mul(mload(add(tp, 288)), 34)
                                ),
                                mul(mload(add(tp, 320)), 20)
                            ),
                            P
                        ),
                        shl(
                            64,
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
                                                                            mul(mload(add(tp, 736)), 17),
                                                                            mul(mload(add(tp, 384)), 15)
                                                                        ),
                                                                        mul(mload(add(tp, 416)), 41)
                                                                    ),
                                                                    mul(mload(add(tp, 448)), 16)
                                                                ),
                                                                mul(mload(add(tp, 480)), 2)
                                                            ),
                                                            mul(mload(add(tp, 512)), 28)
                                                        ),
                                                        mul(mload(add(tp, 544)), 13)
                                                    ),
                                                    mul(mload(add(tp, 576)), 13)
                                                ),
                                                mul(mload(add(tp, 608)), 39)
                                            ),
                                            mul(mload(add(tp, 640)), 18)
                                        ),
                                        mul(mload(add(tp, 672)), 34)
                                    ),
                                    mul(mload(add(tp, 704)), 20)
                                ),
                                P
                            )
                        )
                    )
                )
            }
            // partial_interpolate_ext_algebra over points [from, to) of the 2^4 subgroup, at the
            // shifted evaluation point (wires 45, 46); st holds eval (2 words) and prod (2 words).
            function interpolate(st, wp, wtp, from, to) {
                let xi := 1
                for { let i := 0 } lt(i, from) { i := add(i, 1) } { xi := mulmod(xi, 4096, P) }
                for { let i := from } lt(i, to) { i := add(i, 1) } {
                    let t0 := esub(wire(wp, 45), xi)
                    let t1 := wire(wp, 46)
                    let wt := shr(192, mload(add(wtp, shl(3, i))))
                    let v0 := escale(wire(wp, add(1, shl(1, i))), wt)
                    let v1 := escale(wire(wp, add(2, shl(1, i))), wt)
                    let e0, e1 := amul(mload(st), mload(add(st, 32)), t0, t1)
                    let p0, p1 := amul(v0, v1, mload(add(st, 64)), mload(add(st, 96)))
                    mstore(st, eadd(e0, p0))
                    mstore(add(st, 32), eadd(e1, p1))
                    let q0, q1 := amul(mload(add(st, 64)), mload(add(st, 96)), t0, t1)
                    mstore(add(st, 64), q0)
                    mstore(add(st, 96), q1)
                    xi := mulmod(xi, 4096, P) // 4096 generates the 2^4 subgroup
                }
            }

            let wp := add(w, 32)
            let op := add(out, 32)
            let scratch := mload(0x40)

            // ---- Constant(2)
            {
                let f_ := mload(add(f, 32))
                acc(op, 0, f_, esub(c0, wire(wp, 0)))
                acc(op, 1, f_, esub(c1, wire(wp, 1)))
            }
            // ---- PoseidonMds: out_r - (MDS · in)_r on algebra elements, one component at a time
            {
                let f_ := mload(add(f, 64))
                let sp := scratch
                let tp := add(scratch, 384)
                for { let comp := 0 } lt(comp, 2) { comp := add(comp, 1) } {
                    for { let i := 0 } lt(i, 12) { i := add(i, 1) } {
                        mstore(add(sp, shl(5, i)), wire(wp, add(shl(1, i), comp)))
                    }
                    mdsExt(sp, tp)
                    for { let r := 0 } lt(r, 12) { r := add(r, 1) } {
                        let k := add(shl(1, r), comp)
                        acc(op, k, f_, esub(wire(wp, add(24, k)), mload(add(sp, shl(5, r)))))
                    }
                }
            }
            // ---- PublicInput: wire_i - hash_i
            {
                let f_ := mload(add(f, 96))
                for { let i := 0 } lt(i, 4) { i := add(i, 1) } {
                    acc(op, i, f_, esub(wire(wp, i), mload(add(piHash, shl(5, i)))))
                }
            }
            // ---- BaseSum(63, B = 2): Σ limb_i 2^i - sum, then limb (limb - 1)
            {
                let f_ := mload(add(f, 128))
                let computed := 0
                for { let i := 63 } gt(i, 0) { i := sub(i, 1) } {
                    computed := eadd(escale(computed, 2), wire(wp, i))
                }
                acc(op, 0, f_, esub(computed, wire(wp, 0)))
                for { let i := 1 } lt(i, 64) { i := add(i, 1) } {
                    let l := wire(wp, i)
                    acc(op, i, f_, emul(l, esub(l, 1)))
                }
            }
            // ---- ReducingExtension(32): acc · alpha + coeff_i - acc_i; acc_31 is the output
            {
                let f_ := mload(add(f, 160))
                let a0 := wire(wp, 4)
                let a1 := wire(wp, 5)
                for { let i := 0 } lt(i, 32) { i := add(i, 1) } {
                    let o := add(70, shl(1, i))
                    if eq(i, 31) { o := 0 }
                    let t0, t1 := amul(a0, a1, wire(wp, 2), wire(wp, 3))
                    t0 := esub(eadd(t0, wire(wp, add(6, shl(1, i)))), wire(wp, o))
                    t1 := esub(eadd(t1, wire(wp, add(7, shl(1, i)))), wire(wp, add(o, 1)))
                    acc2(op, shl(1, i), f_, t0, t1)
                    a0 := wire(wp, o)
                    a1 := wire(wp, add(o, 1))
                }
            }
            // ---- Reducing(43): as above with base-field coefficients; acc_42 is the output
            {
                let f_ := mload(add(f, 192))
                let a0 := wire(wp, 4)
                let a1 := wire(wp, 5)
                for { let i := 0 } lt(i, 43) { i := add(i, 1) } {
                    let o := add(49, shl(1, i))
                    if eq(i, 42) { o := 0 }
                    let t0, t1 := amul(a0, a1, wire(wp, 2), wire(wp, 3))
                    t0 := esub(eadd(t0, wire(wp, add(6, i))), wire(wp, o))
                    t1 := esub(t1, wire(wp, add(o, 1)))
                    acc2(op, shl(1, i), f_, t0, t1)
                    a0 := wire(wp, o)
                    a1 := wire(wp, add(o, 1))
                }
            }
            // ---- ArithmeticExtension(10): out - (m0 · m1 · c0 + addend · c1), on algebra elements
            {
                let f_ := mload(add(f, 224))
                for { let i := 0 } lt(i, 10) { i := add(i, 1) } {
                    let b := shl(3, i)
                    let m0, m1 := amul(wire(wp, b), wire(wp, add(b, 1)), wire(wp, add(b, 2)), wire(wp, add(b, 3)))
                    let t0 := eadd(emul(m0, c0), emul(wire(wp, add(b, 4)), c1))
                    let t1 := eadd(emul(m1, c0), emul(wire(wp, add(b, 5)), c1))
                    acc2(op, shl(1, i), f_, esub(wire(wp, add(b, 6)), t0), esub(wire(wp, add(b, 7)), t1))
                }
            }
            // ---- Arithmetic(20): out - (m0 · m1 · c0 + addend · c1)
            {
                let f_ := mload(add(f, 256))
                for { let i := 0 } lt(i, 20) { i := add(i, 1) } {
                    let b := shl(2, i)
                    let t := eadd(emul(emul(wire(wp, b), wire(wp, add(b, 1))), c0), emul(wire(wp, add(b, 2)), c1))
                    acc(op, i, f_, esub(wire(wp, add(b, 3)), t))
                }
            }
            // ---- MulExtension(13): out - m0 · m1 · c0, on algebra elements
            {
                let f_ := mload(add(f, 288))
                for { let i := 0 } lt(i, 13) { i := add(i, 1) } {
                    let b := mul(6, i)
                    let m0, m1 := amul(wire(wp, b), wire(wp, add(b, 1)), wire(wp, add(b, 2)), wire(wp, add(b, 3)))
                    acc2(
                        op,
                        shl(1, i),
                        f_,
                        esub(wire(wp, add(b, 4)), emul(m0, c0)),
                        esub(wire(wp, add(b, 5)), emul(m1, c0))
                    )
                }
            }
            // ---- RandomAccess(bits 4, 4 copies, 2 extra constants)
            {
                let f_ := mload(add(f, 320))
                let k := 0
                let items := scratch // 16 words
                for { let copy := 0 } lt(copy, 4) { copy := add(copy, 1) } {
                    let b := mul(18, copy)
                    let bits := add(74, shl(2, copy))
                    for { let i := 0 } lt(i, 16) { i := add(i, 1) } {
                        mstore(add(items, shl(5, i)), wire(wp, add(b, add(2, i))))
                    }
                    for { let i := 0 } lt(i, 4) { i := add(i, 1) } {
                        let bit := wire(wp, add(bits, i))
                        acc(op, k, f_, emul(bit, esub(bit, 1)))
                        k := add(k, 1)
                    }
                    let rec := 0
                    for { let i := 4 } gt(i, 0) { i := sub(i, 1) } {
                        rec := eadd(eadd(rec, rec), wire(wp, add(bits, sub(i, 1))))
                    }
                    acc(op, k, f_, esub(rec, wire(wp, b)))
                    k := add(k, 1)
                    let n := 16
                    for { let i := 0 } lt(i, 4) { i := add(i, 1) } {
                        let bit := wire(wp, add(bits, i))
                        n := shr(1, n)
                        for { let j := 0 } lt(j, n) { j := add(j, 1) } {
                            let x := mload(add(items, shl(6, j)))
                            let y := mload(add(items, add(shl(6, j), 32)))
                            mstore(add(items, shl(5, j)), eadd(x, emul(bit, esub(y, x))))
                        }
                    }
                    acc(op, k, f_, esub(mload(items), wire(wp, add(b, 1))))
                    k := add(k, 1)
                }
                acc(op, k, f_, esub(c0, wire(wp, 72)))
                acc(op, add(k, 1), f_, esub(c1, wire(wp, 73)))
            }
            // ---- CosetInterpolation(subgroup 2^4, degree 6): chunks [0, 6), [6, 11), [11, 16)
            {
                let f_ := mload(add(f, 352))
                let wtp := add(weights, 32)
                let st := scratch
                acc2(
                    op,
                    0,
                    f_,
                    esub(wire(wp, 33), emul(wire(wp, 45), wire(wp, 0))),
                    esub(wire(wp, 34), emul(wire(wp, 46), wire(wp, 0)))
                )
                mstore(st, 0)
                mstore(add(st, 32), 0)
                mstore(add(st, 64), 1)
                mstore(add(st, 96), 0)
                interpolate(st, wp, wtp, 0, 6)
                acc2(op, 2, f_, esub(wire(wp, 37), mload(st)), esub(wire(wp, 38), mload(add(st, 32))))
                acc2(op, 4, f_, esub(wire(wp, 41), mload(add(st, 64))), esub(wire(wp, 42), mload(add(st, 96))))
                mstore(st, wire(wp, 37))
                mstore(add(st, 32), wire(wp, 38))
                mstore(add(st, 64), wire(wp, 41))
                mstore(add(st, 96), wire(wp, 42))
                interpolate(st, wp, wtp, 6, 11)
                acc2(op, 6, f_, esub(wire(wp, 39), mload(st)), esub(wire(wp, 40), mload(add(st, 32))))
                acc2(op, 8, f_, esub(wire(wp, 43), mload(add(st, 64))), esub(wire(wp, 44), mload(add(st, 96))))
                mstore(st, wire(wp, 39))
                mstore(add(st, 32), wire(wp, 40))
                mstore(add(st, 64), wire(wp, 43))
                mstore(add(st, 96), wire(wp, 44))
                interpolate(st, wp, wtp, 11, 16)
                acc2(op, 10, f_, esub(wire(wp, 35), mload(st)), esub(wire(wp, 36), mload(add(st, 32))))
            }
            // ---- Poseidon. Its partial rounds are written the plain way (every round constant,
            // S-box on lane 0, full MDS). Plonky2 evaluates them with its fast partial-round
            // matrices; both are the same affine function of the wires, so the constraint
            // values are equal.
            {
                let f_ := mload(add(f, 384))
                let rcp := add(rc, 32)
                let sp := scratch
                let tp := add(scratch, 384)
                let swap := wire(wp, 24)
                acc(op, 0, f_, emul(swap, esub(swap, 1)))
                for { let i := 0 } lt(i, 4) { i := add(i, 1) } {
                    let lhs := wire(wp, i)
                    let rhs := wire(wp, add(i, 4))
                    let delta := wire(wp, add(25, i))
                    acc(op, add(1, i), f_, esub(emul(swap, esub(rhs, lhs)), delta))
                    mstore(add(sp, shl(5, i)), eadd(lhs, delta))
                    mstore(add(sp, shl(5, add(i, 4))), esub(rhs, delta))
                }
                for { let i := 8 } lt(i, 12) { i := add(i, 1) } {
                    mstore(add(sp, shl(5, i)), wire(wp, i))
                }
                let k := 5
                for { let r := 0 } lt(r, 4) { r := add(r, 1) } {
                    addRc(sp, rcp, r)
                    for { let i := 0 } lt(i, 12) { i := add(i, 1) } {
                        let a := add(sp, shl(5, i))
                        if r {
                            let sboxIn := wire(wp, add(add(29, mul(12, sub(r, 1))), i))
                            acc(op, k, f_, esub(mload(a), sboxIn))
                            k := add(k, 1)
                            mstore(a, sboxIn)
                        }
                        mstore(a, sbox(mload(a)))
                    }
                    mdsExt(sp, tp)
                }
                for { let r := 0 } lt(r, 22) { r := add(r, 1) } {
                    addRc(sp, rcp, add(4, r))
                    let sboxIn := wire(wp, add(65, r))
                    acc(op, k, f_, esub(mload(sp), sboxIn))
                    k := add(k, 1)
                    mstore(sp, sbox(sboxIn))
                    mdsExt(sp, tp)
                }
                for { let r := 0 } lt(r, 4) { r := add(r, 1) } {
                    addRc(sp, rcp, add(26, r))
                    for { let i := 0 } lt(i, 12) { i := add(i, 1) } {
                        let a := add(sp, shl(5, i))
                        let sboxIn := wire(wp, add(add(87, mul(12, r)), i))
                        acc(op, k, f_, esub(mload(a), sboxIn))
                        k := add(k, 1)
                        mstore(a, sbox(sboxIn))
                    }
                    mdsExt(sp, tp)
                }
                for { let i := 0 } lt(i, 12) { i := add(i, 1) } {
                    acc(op, k, f_, esub(mload(add(sp, shl(5, i))), wire(wp, add(12, i))))
                    k := add(k, 1)
                }
            }
        }
    }

    /// @dev Plonky2's `compute_filter`: the product of (j - s) over the group's other rows, and
    ///      (UNUSED_SELECTOR - s) since there is more than one selector.
    function _filter(uint256 row, uint256 start, uint256 end, uint256 s) private pure returns (uint256 f) {
        f = G.eSub(UNUSED_SELECTOR, s);
        for (uint256 j = start; j < end; ++j) {
            if (j != row) f = G.eMul(f, G.eSub(j, s));
        }
    }
}
