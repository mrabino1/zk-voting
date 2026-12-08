// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {IBatchVerifier} from "../../interfaces/IBatchVerifier.sol";
import {Goldilocks as G} from "./Goldilocks.sol";
import {Plonky2Gates} from "./Plonky2Gates.sol";
import {FriBatchVerifierConstants as K} from "./FriBatchVerifierConstants.sol";

/// @title FriVerifier
/// @notice Verifies a last Plonky2 layer (voting_node/prover/src/keccak_wrap.rs) directly on L1:
///         Keccak-256 Merkle trees and transcript, FRI over Goldilocks. Hashes only, no trusted
///         setup, no pairing curve. See docs/proposals/L1-PROOF-VERIFICATION.md (option A) and
///         docs/audit/2026-12-06-bn254-advisory.md. `FriBatchVerifier` (batches) and
///         `FriForcedBallotVerifier` (forced ballots) are this code with their own verifying key:
///         the prover gives both last layers the same shape.
/// @dev A port of Plonky2 1.1's `verify` for one fixed circuit shape: 2^13 rows, 135 wires
///      (80 routed), 2 challenges, quotient degree 8, no lookups, no zero knowledge, and the FRI
///      setting `johnson128-r8` (rate 1/256, 28 queries, 16 bits of grinding, arity 16, two
///      reduction rounds, cap height 4). The circuit's verifying key and constants are in the
///      generated `FriBatchVerifierConstants`; the
///      verifying key comes from the concrete contract (`_circuitDigest`, `_sigmasCap`).
///
///      Public inputs: one 253-bit value's eight 32-bit words, big-endian word order, as
///      `commitment::CommitmentCircuit` (the batch commitment) and `forced::ForcedBallotCircuit`
///      (the forced-ballot claim) register them.
///
///      Proof layout (`KeccakWrapCircuit::encode`): little-endian uint64 field elements, an
///      extension element as two of them, a Keccak digest as its 32 bytes. Offsets below.
///
///      A check that fails ends the whole call with `false` at once (`_fail` returns from the
///      call frame), so the internal helpers are only meant to run inside `verifyProof` (and in
///      the test harness that exposes them).
abstract contract FriVerifier is IBatchVerifier {
    uint256 internal constant P = 0xFFFFFFFF00000001;
    uint256 internal constant M = 0xFFFFFFFFFFFFFFFF;

    uint256 internal constant DEGREE_BITS = 13;
    uint256 internal constant LDE_BITS = 21; // DEGREE_BITS + rate bits 8
    uint256 internal constant NUM_QUERIES = 28;
    uint256 internal constant POW_BITS = 16;
    uint256 internal constant NUM_OPENINGS = 258;
    uint256 internal constant NUM_ROUTED = 80;

    /// @dev Goldilocks generators: the multiplicative group's, and the 2^21-th and 2^13-th roots of unity.
    uint256 internal constant MUL_GEN = 14293326489335486720;
    uint256 internal constant OMEGA_LDE = 6553637399136210105;
    uint256 internal constant OMEGA_TRACE = 4308460244895131701;
    uint256 internal constant OMEGA_16 = 4096;

    // Proof layout, in bytes.
    uint256 internal constant OFF_WIRES_CAP = 0;
    uint256 internal constant OFF_ZS_CAP = 512;
    uint256 internal constant OFF_QUOTIENT_CAP = 1024;
    uint256 internal constant OFF_OPENINGS = 1536;
    uint256 internal constant OFF_COMMIT_CAPS = 5664;
    uint256 internal constant OFF_QUERIES = 6688;
    uint256 internal constant QUERY_SIZE = 5440;
    uint256 internal constant OFF_FINAL_POLY = 159008;
    uint256 internal constant OFF_POW = 159520;
    uint256 internal constant PROOF_LENGTH = 159528;

    // Openings, in extension elements.
    uint256 internal constant O_SIGMAS = 5;
    uint256 internal constant O_WIRES = 85;
    uint256 internal constant O_ZS = 220;
    uint256 internal constant O_PARTIAL_PRODUCTS = 222;
    uint256 internal constant O_QUOTIENT = 240;
    uint256 internal constant O_ZS_NEXT = 256;

    /// @notice keccak256 of the verifying key (circuit digest, constants/sigmas cap), for auditors.
    bytes32 public immutable verifyingKeyHash;

    constructor() {
        verifyingKeyHash = keccak256(abi.encodePacked(_circuitDigest(), _sigmasCap()));
    }

    /// @dev The last layer's circuit digest.
    function _circuitDigest() internal pure virtual returns (bytes32);

    /// @dev The last layer's constants/sigmas Merkle cap: 16 digests of 32 bytes.
    function _sigmasCap() internal pure virtual returns (bytes memory);

    /// @dev Challenges, in order: betas (2), gammas (2), alphas (2), zeta, FRI alpha, FRI betas
    ///      (2), then the 28 query indices.
    uint256 internal constant CH_BETAS = 0;
    uint256 internal constant CH_GAMMAS = 2;
    uint256 internal constant CH_ALPHAS = 4;
    uint256 internal constant CH_ZETA = 6;
    uint256 internal constant CH_FRI_ALPHA = 7;
    uint256 internal constant CH_FRI_BETAS = 8;
    uint256 internal constant CH_QUERIES = 10;
    uint256 internal constant NUM_CHALLENGES = 38;

    function isMock() external pure override returns (bool) {
        return false;
    }

    /// @param proof The last layer's proof, as `KeccakWrapCircuit::encode` writes it.
    /// @param commitment The public value: the batch commitment (`ZkVotingRollup.commitBatch`)
    ///        or the forced-ballot claim (`ForcedBallotClaim.claim`). Below 2^253.
    function verifyProof(bytes calldata proof, uint256 commitment) external view override returns (bool) {
        if (proof.length != PROOF_LENGTH || commitment >> 256 - 3 != 0) return false;
        uint256 p;
        assembly ("memory-safe") {
            p := proof.offset
        }
        uint256[4] memory piHash = _publicInputsHash(commitment);
        uint256[] memory o = new uint256[](NUM_OPENINGS);
        uint256[] memory finalPoly = new uint256[](32);
        uint256[] memory ch = _challenges(p, piHash, o, finalPoly);
        _checkVanishing(o, ch, piHash);
        _checkFri(p, o, ch, finalPoly);
        return true;
    }

    // ------------------------------------------------------------------ reading the proof

    function _fail() internal pure {
        assembly ("memory-safe") {
            mstore(0, 0)
            return(0, 32)
        }
    }

    /// @dev A canonical base element at calldata offset `off`.
    function _f(uint256 off) internal pure returns (uint256 v) {
        assembly ("memory-safe") {
            v := shr(192, calldataload(off))
        }
        v = G.rev64(v);
        if (v >= P) _fail();
    }

    function _e(uint256 off) internal pure returns (uint256) {
        return _f(off) | (_f(off + 8) << 64);
    }

    // ------------------------------------------------------------------ public inputs

    function _publicInputsHash(uint256 commitment) internal pure returns (uint256[4] memory h) {
        uint256[12] memory s;
        for (uint256 i; i < 8; ++i) {
            s[i] = (commitment >> (32 * (7 - i))) & 0xFFFFFFFF;
        }
        _poseidonPermute(s);
        (h[0], h[1], h[2], h[3]) = (s[0], s[1], s[2], s[3]);
    }

    /// @dev Goldilocks Poseidon (width 12, 8 full and 22 partial rounds, x^7), as Plonky2's
    ///      `PoseidonHash::hash_no_pad` uses it on one block.
    function _poseidonPermute(uint256[12] memory s) internal pure {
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

    // ------------------------------------------------------------------ transcript

    /// @dev Plonky2's `Challenger` over `KeccakPermutation`: an overwrite-mode duplex sponge,
    ///      rate 8, width 12. The permutation hashes the 12 elements as little-endian words with
    ///      Keccak-256 and reads 12 elements back from H(x) || H(H(x)) || ..., skipping words
    ///      >= P. A 32-byte digest is observed as five elements: four little-endian 7-byte
    ///      chunks, then 4 bytes. Challenges come off the end of the squeezed rate.
    ///      Reads the openings and the final polynomial into `o` and `finalPoly` on the way.
    function _challenges(uint256 p, uint256[4] memory piHash, uint256[] memory o, uint256[] memory finalPoly)
        internal
        pure
        returns (uint256[] memory ch)
    {
        ch = new uint256[](NUM_CHALLENGES);
        uint256 digest = uint256(_circuitDigest());
        assembly ("memory-safe") {
            function fail() {
                mstore(0, 0)
                return(0, 32)
            }
            function rev64(x) -> r {
                x := or(shr(8, and(x, 0xFF00FF00FF00FF00)), shl(8, and(x, 0x00FF00FF00FF00FF)))
                x := or(shr(16, and(x, 0xFFFF0000FFFF0000)), shl(16, and(x, 0x0000FFFF0000FFFF)))
                r := or(shr(32, x), shl(32, and(x, 0xFFFFFFFF)))
            }
            function readF(off) -> v {
                v := rev64(shr(192, calldataload(off)))
                if iszero(lt(v, P)) { fail() }
            }
            function readE(off) -> v {
                v := or(readF(off), shl(64, readF(add(off, 8))))
            }
            // c: 12 state words, nIn, nOut, then 128 bytes of scratch
            function duplex(c) {
                let m := add(c, 448)
                for { let i := 0 } lt(i, 12) { i := add(i, 1) } {
                    mstore(add(m, shl(3, i)), shl(192, rev64(mload(add(c, shl(5, i))))))
                }
                let h := keccak256(m, 96)
                let n := 0
                for {} 1 {} {
                    for { let j := 0 } lt(j, 4) { j := add(j, 1) } {
                        let word := rev64(and(shr(sub(192, shl(6, j)), h), 0xFFFFFFFFFFFFFFFF))
                        if and(lt(word, P), lt(n, 12)) {
                            mstore(add(c, shl(5, n)), word)
                            n := add(n, 1)
                        }
                    }
                    if eq(n, 12) { break }
                    mstore(m, h)
                    h := keccak256(m, 32)
                }
                mstore(add(c, 384), 0)
                mstore(add(c, 416), 8)
            }
            function observe(c, x) {
                mstore(add(c, 416), 0)
                let n := mload(add(c, 384))
                mstore(add(c, shl(5, n)), x)
                n := add(n, 1)
                mstore(add(c, 384), n)
                if eq(n, 8) { duplex(c) }
            }
            function observeExt(c, x) {
                observe(c, and(x, 0xFFFFFFFFFFFFFFFF))
                observe(c, shr(64, x))
            }
            function challenge(c) -> v {
                let nOut := mload(add(c, 416))
                if or(mload(add(c, 384)), iszero(nOut)) {
                    duplex(c)
                    nOut := 8
                }
                nOut := sub(nOut, 1)
                mstore(add(c, 416), nOut)
                v := mload(add(c, shl(5, nOut)))
            }
            function extChallenge(c) -> v {
                let a0 := challenge(c)
                v := or(a0, shl(64, challenge(c)))
            }
            function observeDigest(c, d) {
                for { let k := 0 } lt(k, 5) { k := add(k, 1) } {
                    let len := 7
                    if eq(k, 4) { len := 4 }
                    let be := and(shr(shl(3, sub(sub(32, mul(7, k)), len)), d), sub(shl(shl(3, len), 1), 1))
                    observe(c, rev64(shl(shl(3, sub(8, len)), be)))
                }
            }
            function observeCap(c, off) {
                for { let i := 0 } lt(i, 16) { i := add(i, 1) } {
                    observeDigest(c, calldataload(add(off, shl(5, i))))
                }
            }

            let c := mload(0x40)
            mstore(0x40, add(c, 576))
            for { let i := 0 } lt(i, 14) { i := add(i, 1) } {
                mstore(add(c, shl(5, i)), 0)
            }
            let cp := add(ch, 32)
            // FriParams::observe: rate_bits 8, cap_height 4, pow_bits 16, ConstantArityBits(4, 5)
            // as [1, 4, 5], num_query_rounds 28, hiding 0, degree_bits 13, reduction_arity_bits [4, 4].
            let friParams := 0x0804100104051c000d0404
            for { let i := 0 } lt(i, 11) { i := add(i, 1) } {
                observe(c, byte(add(21, i), friParams))
            }
            observeDigest(c, digest)
            for { let i := 0 } lt(i, 4) { i := add(i, 1) } {
                observe(c, mload(add(piHash, shl(5, i))))
            }
            observeCap(c, add(p, OFF_WIRES_CAP))
            for { let i := 0 } lt(i, 4) { i := add(i, 1) } {
                mstore(add(cp, shl(5, i)), challenge(c)) // betas, gammas
            }
            observeCap(c, add(p, OFF_ZS_CAP))
            mstore(add(cp, 128), challenge(c)) // alphas
            mstore(add(cp, 160), challenge(c))
            observeCap(c, add(p, OFF_QUOTIENT_CAP))
            mstore(add(cp, 192), extChallenge(c)) // zeta
            let op := add(o, 32)
            for { let i := 0 } lt(i, NUM_OPENINGS) { i := add(i, 1) } {
                let v := readE(add(p, add(OFF_OPENINGS, shl(4, i))))
                mstore(add(op, shl(5, i)), v)
                observeExt(c, v)
            }
            mstore(add(cp, 224), extChallenge(c)) // FRI alpha
            for { let i := 0 } lt(i, 2) { i := add(i, 1) } {
                observeCap(c, add(p, add(OFF_COMMIT_CAPS, shl(9, i))))
                mstore(add(cp, shl(5, add(8, i))), extChallenge(c)) // FRI betas
            }
            let fp := add(finalPoly, 32)
            for { let i := 0 } lt(i, 32) { i := add(i, 1) } {
                let v := readE(add(p, add(OFF_FINAL_POLY, shl(4, i))))
                mstore(add(fp, shl(5, i)), v)
                observeExt(c, v)
            }
            observe(c, readF(add(p, OFF_POW)))
            // Proof of work: the response has POW_BITS leading zeros as a 64-bit word.
            if shr(sub(64, POW_BITS), challenge(c)) { fail() }
            for { let i := 0 } lt(i, NUM_QUERIES) { i := add(i, 1) } {
                mstore(add(cp, shl(5, add(10, i))), mod(challenge(c), shl(LDE_BITS, 1)))
            }
        }
    }

    // ------------------------------------------------------------------ vanishing polynomial

    function _checkVanishing(uint256[] memory o, uint256[] memory ch, uint256[4] memory piHash) internal view {
        uint256[] memory terms = new uint256[](2 + 20 + Plonky2Gates.NUM_CONSTRAINTS);
        {
            uint256[] memory consts = new uint256[](5);
            uint256[] memory wires = new uint256[](135);
            assembly ("memory-safe") {
                mcopy(add(consts, 32), add(o, 32), 160)
                mcopy(add(wires, 32), add(o, add(32, shl(5, O_WIRES))), 4320)
            }
            uint256[] memory gates = Plonky2Gates.evaluate(consts, wires, piHash);
            assembly ("memory-safe") {
                mcopy(add(terms, 736), add(gates, 32), 3936) // terms[22..145)
            }
        }
        uint256 zeta = ch[CH_ZETA];
        uint256 zetaN = G.eExpPow2(zeta, DEGREE_BITS);
        uint256 zH = G.eSub(zetaN, 1);
        // L_0(zeta) = (zeta^n - 1) / (n (zeta - 1))
        uint256 l0 = zeta == 1 ? 1 : G.eDiv(zH, G.eScale(G.eSub(zeta, 1), 1 << DEGREE_BITS));
        unchecked {
            for (uint256 i; i < 2; ++i) {
                terms[i] = G.eMul(l0, G.eSub(o[O_ZS + i], 1));
                _partialProducts(o, terms, i, [ch[CH_BETAS + i], ch[CH_GAMMAS + i], zeta]);
            }
            for (uint256 i; i < 2; ++i) {
                uint256 alpha = ch[CH_ALPHAS + i];
                uint256 v;
                for (uint256 k = terms.length; k > 0; --k) {
                    v = G.eAdd(G.eScale(v, alpha), terms[k - 1]);
                }
                uint256 t;
                for (uint256 k = 8; k > 0; --k) {
                    t = G.eAdd(G.eMul(t, zetaN), o[O_QUOTIENT + 8 * i + k - 1]);
                }
                if (v != G.eMul(zH, t)) _fail();
            }
        }
    }

    /// @dev Plonky2's permutation argument for challenge i: the 80 routed wires in chunks of 8,
    ///      prev · Π(wire + β k_j ζ + γ) - next · Π(wire + β σ_j + γ) for the accumulators
    ///      z(ζ), the nine partial products, z(gζ). `bgz` is (β, γ, ζ).
    function _partialProducts(uint256[] memory o, uint256[] memory terms, uint256 i, uint256[3] memory bgz)
        internal
        pure
    {
        bytes memory kIs = K.K_IS;
        uint256 beta = bgz[0];
        uint256 gamma = bgz[1];
        uint256 zeta = bgz[2];
        assembly ("memory-safe") {
            function eadd(x, y) -> r {
                r := or(addmod(and(x, M), and(y, M), P), shl(64, addmod(shr(64, x), shr(64, y), P)))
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
            let op := add(o, 32)
            let prev := mload(add(op, shl(5, add(O_ZS, i))))
            for { let chunk := 0 } lt(chunk, 10) { chunk := add(chunk, 1) } {
                let num := 1
                let den := 1
                for { let j := shl(3, chunk) } lt(j, shl(3, add(chunk, 1))) { j := add(j, 1) } {
                    let k := shr(192, mload(add(add(kIs, 32), shl(3, j))))
                    let wire := mload(add(op, shl(5, add(O_WIRES, j))))
                    let sigma := mload(add(op, shl(5, add(O_SIGMAS, j))))
                    num := emul(num, eadd(eadd(wire, escale(zeta, mulmod(beta, k, P))), gamma))
                    den := emul(den, eadd(eadd(wire, escale(sigma, beta)), gamma))
                }
                let next := mload(add(op, shl(5, add(O_PARTIAL_PRODUCTS, add(mul(9, i), chunk)))))
                if eq(chunk, 9) { next := mload(add(op, shl(5, add(O_ZS_NEXT, i)))) }
                let a := prev
                let b := emul(next, den)
                a := emul(a, num)
                // terms[2 + 10 i + chunk] = prev · num - next · den
                mstore(
                    add(terms, shl(5, add(3, add(mul(10, i), chunk)))),
                    or(addmod(and(a, M), sub(P, and(b, M)), P), shl(64, addmod(shr(64, a), sub(P, shr(64, b)), P)))
                )
                prev := next
            }
        }
    }

    // ------------------------------------------------------------------ FRI

    /// @dev Checks the 28 FRI queries: each opens the four initial trees at x, combines the
    ///      openings into one value (`fri_combine_initial`), folds it twice by 16 against the
    ///      commit-phase trees (`compute_evaluation`), and compares with the final polynomial.
    function _checkFri(uint256 p, uint256[] memory o, uint256[] memory ch, uint256[] memory finalPoly) internal view {
        // prm: alpha, alpha^2, Σ α^i (openings at ζ), Σ α^i (openings at gζ), ζ, gζ, FRI betas (2)
        uint256[8] memory prm;
        prm[0] = ch[CH_FRI_ALPHA];
        prm[1] = G.eMul(prm[0], prm[0]);
        unchecked {
            uint256 r0;
            for (uint256 i = O_ZS_NEXT; i > 0; --i) {
                r0 = G.eAdd(G.eMul(r0, prm[0]), o[i - 1]);
            }
            prm[2] = r0;
        }
        prm[3] = G.eAdd(o[O_ZS_NEXT], G.eMul(o[O_ZS_NEXT + 1], prm[0]));
        // α^0 .. α^255, for the 256 polynomials opened at ζ
        uint256[] memory powers = new uint256[](O_ZS_NEXT);
        powers[0] = 1;
        unchecked {
            for (uint256 i = 1; i < O_ZS_NEXT; ++i) {
                powers[i] = G.eMul(powers[i - 1], prm[0]);
            }
        }
        prm[4] = ch[CH_ZETA];
        prm[5] = G.eScale(ch[CH_ZETA], OMEGA_TRACE);
        prm[6] = ch[CH_FRI_BETAS];
        prm[7] = ch[CH_FRI_BETAS + 1];
        // caps: constants/sigmas, wires, zs and partial products, quotient, then the two
        // commit-phase caps.
        bytes memory caps = new bytes(3072);
        bytes memory sigmas = _sigmasCap();
        assembly ("memory-safe") {
            mcopy(add(caps, 32), add(sigmas, 32), 512)
            calldatacopy(add(caps, 544), add(p, OFF_WIRES_CAP), 1536)
            calldatacopy(add(caps, 2080), add(p, OFF_COMMIT_CAPS), 1024)
        }
        assembly ("memory-safe") {
            function fail() {
                mstore(0, 0)
                return(0, 32)
            }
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
            function rev64(x) -> r {
                x := or(shr(8, and(x, 0xFF00FF00FF00FF00)), shl(8, and(x, 0x00FF00FF00FF00FF)))
                x := or(shr(16, and(x, 0xFFFF0000FFFF0000)), shl(16, and(x, 0x0000FFFF0000FFFF)))
                r := or(shr(32, x), shl(32, and(x, 0xFFFFFFFF)))
            }
            function readF(off) -> v {
                v := rev64(shr(192, calldataload(off)))
                if iszero(lt(v, P)) { fail() }
            }
            function readE(off) -> v {
                v := or(readF(off), shl(64, readF(add(off, 8))))
            }
            function pow(a, e) -> r {
                r := 1
                for {} e {} {
                    if and(e, 1) { r := mulmod(r, a, P) }
                    a := mulmod(a, a, P)
                    e := shr(1, e)
                }
            }
            // a^(P-2) by the modexp precompile, at the free-memory scratch
            function inv(a) -> r {
                let m := mload(0x40)
                mstore(m, 32)
                mstore(add(m, 0x20), 32)
                mstore(add(m, 0x40), 32)
                mstore(add(m, 0x60), a)
                mstore(add(m, 0x80), 0xFFFFFFFEFFFFFFFF)
                mstore(add(m, 0xa0), P)
                if iszero(staticcall(gas(), 0x05, m, 0xc0, m, 0x20)) { revert(0, 0) }
                r := mload(m)
            }
            function einv(x) -> r {
                let a0 := and(x, M)
                let a1 := shr(64, x)
                let di := inv(addmod(mulmod(a0, a0, P), sub(P, mulmod(7, mulmod(a1, a1, P), P)), P))
                r := or(mulmod(a0, di, P), shl(64, mulmod(sub(P, a1), di, P)))
            }
            function rev4(i) -> r {
                r := byte(add(16, i), 0x0008040c020a060e0109050d030b070f)
            }
            function revBits(x, bits) -> r {
                for { let i := 0 } lt(i, bits) { i := add(i, 1) } {
                    r := or(shl(1, r), and(shr(i, x), 1))
                }
            }
            // A Keccak Merkle path from a leaf (the little-endian bytes of its elements, hashed
            // whole: every leaf here is longer than a digest) to the cap entry it lands on.
            function merkle(leafOff, leafLen, index, pathOff, pathLen, capp) {
                let m := add(mload(0x40), 0x100)
                calldatacopy(m, leafOff, leafLen)
                let h := keccak256(m, leafLen)
                for { let k := 0 } lt(k, pathLen) { k := add(k, 1) } {
                    let sib := calldataload(add(pathOff, shl(5, k)))
                    switch and(index, 1)
                    case 0 {
                        mstore(m, h)
                        mstore(add(m, 32), sib)
                    }
                    default {
                        mstore(m, sib)
                        mstore(add(m, 32), h)
                    }
                    h := keccak256(m, 64)
                    index := shr(1, index)
                }
                if iszero(eq(h, mload(add(capp, shl(5, index))))) { fail() }
            }
            // Lane-wise byte reversal of four little-endian 64-bit words packed in one word.
            function revLanes(x) -> r {
                x := or(
                    shr(8, and(x, 0xFF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00)),
                    shl(8, and(x, 0x00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF))
                )
                x := or(
                    shr(16, and(x, 0xFFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000)),
                    shl(16, and(x, 0x0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF))
                )
                r := or(
                    shr(32, and(x, 0xFFFFFFFF00000000FFFFFFFF00000000FFFFFFFF00000000FFFFFFFF00000000)),
                    shl(32, and(x, 0x00000000FFFFFFFF00000000FFFFFFFF00000000FFFFFFFF00000000FFFFFFFF))
                )
            }
            // Σ leaf_i · α^(start + i) over a leaf of len base elements, with α's powers at ap
            // (already offset to start), accumulated without reduction: each product is below
            // 2^128 and there are at most 256 of them. Leaf values need not be canonical here:
            // the Merkle path binds their bytes, and the sum is reduced mod P.
            function leafSum(off, len, ap, lo, hi) -> lo_, hi_ {
                lo_ := lo
                hi_ := hi
                let groups := shr(2, len)
                for { let g := 0 } lt(g, groups) { g := add(g, 1) } {
                    let x := revLanes(calldataload(add(off, shl(5, g))))
                    let a := add(ap, shl(7, g))
                    let v := shr(192, x)
                    let e := mload(a)
                    lo_ := add(lo_, mul(v, and(e, M)))
                    hi_ := add(hi_, mul(v, shr(64, e)))
                    v := and(shr(128, x), M)
                    e := mload(add(a, 32))
                    lo_ := add(lo_, mul(v, and(e, M)))
                    hi_ := add(hi_, mul(v, shr(64, e)))
                    v := and(shr(64, x), M)
                    e := mload(add(a, 64))
                    lo_ := add(lo_, mul(v, and(e, M)))
                    hi_ := add(hi_, mul(v, shr(64, e)))
                    v := and(x, M)
                    e := mload(add(a, 96))
                    lo_ := add(lo_, mul(v, and(e, M)))
                    hi_ := add(hi_, mul(v, shr(64, e)))
                }
                let x := revLanes(calldataload(add(off, shl(5, groups))))
                let a := add(ap, shl(7, groups))
                for { let j := 0 } lt(j, and(len, 3)) { j := add(j, 1) } {
                    let v := and(shr(sub(192, shl(6, j)), x), M)
                    let e := mload(add(a, shl(5, j)))
                    lo_ := add(lo_, mul(v, and(e, M)))
                    hi_ := add(hi_, mul(v, shr(64, e)))
                }
            }
            // fri_combine_initial: Σ α^i (f_i(x) - f_i(ζ)) / (x - ζ) · α^2
            //                      + Σ α^i (z_i(x) - z_i(gζ)) / (x - gζ)
            // Leaves in order: preprocessed (85), wires (135), zs and partial products (20),
            // quotient (16).
            function combine(prm_, at, sx, ap) -> r {
                let lo, hi := leafSum(at, 85, ap, 0, 0)
                lo, hi := leafSum(add(at, 1224), 135, add(ap, 2720), lo, hi)
                lo, hi := leafSum(add(at, 2848), 20, add(ap, 7040), lo, hi)
                lo, hi := leafSum(add(at, 3552), 16, add(ap, 7680), lo, hi)
                let v := or(mod(lo, P), shl(64, mod(hi, P)))
                let v1 := eadd(mod(readF(add(at, 2848)), P), escale(mload(prm_), readF(add(at, 2856))))
                let n0 := esub(v, mload(add(prm_, 64)))
                let n1 := esub(v1, mload(add(prm_, 96)))
                let d0 := esub(sx, mload(add(prm_, 128)))
                let d1 := esub(sx, mload(add(prm_, 160)))
                // (n0 α^2 d1 + n1 d0) / (d0 d1)
                let num := eadd(emul(emul(n0, mload(add(prm_, 32))), d1), emul(n1, d0))
                r := emul(num, einv(emul(d0, d1)))
            }
            // compute_evaluation: the coset's 16 values interpolated at beta. The coset is
            // s g^k with s = x g^(16 - rev(i)), g the 16th root of unity 4096, and value k is
            // the committed value at position rev(k). With Z(X) = X^16 - s^16,
            // p(beta) = Z(beta) / (16 s^16) · Σ_k s g^k y_k / (beta - s g^k).
            function fold(at, x, i, beta) -> r {
                let pts := add(mload(0x40), 0x600)
                let den := add(pts, 0x200)
                let s := mulmod(x, pow(4096, sub(16, rev4(i))), P)
                let prod := 1
                let pt := s
                for { let k := 0 } lt(k, 16) { k := add(k, 1) } {
                    mstore(add(pts, shl(5, k)), pt)
                    let d := esub(beta, pt)
                    if iszero(d) {
                        r := readE(add(at, shl(4, rev4(k))))
                        leave
                    }
                    mstore(add(den, shl(5, k)), prod)
                    prod := emul(prod, d)
                    pt := mulmod(pt, 4096, P)
                }
                let invAll := einv(prod)
                let sum := 0
                for { let k := 16 } gt(k, 0) { k := sub(k, 1) } {
                    let kk := sub(k, 1)
                    let ptk := mload(add(pts, shl(5, kk)))
                    let invD := emul(invAll, mload(add(den, shl(5, kk))))
                    invAll := emul(invAll, esub(beta, ptk))
                    sum := eadd(sum, emul(escale(readE(add(at, shl(4, rev4(kk)))), ptk), invD))
                }
                let sN := pow(s, 16)
                let b16 := emul(beta, beta)
                b16 := emul(b16, b16)
                b16 := emul(b16, b16)
                b16 := emul(b16, b16)
                r := emul(escale(esub(b16, sN), inv(mulmod(16, sN, P))), sum)
            }

            let alphaPowers := add(powers, 32)
            let capsp := add(caps, 32)
            let chp := add(ch, 32)
            let fp := add(finalPoly, 32)
            for { let q := 0 } lt(q, NUM_QUERIES) { q := add(q, 1) } {
                let at := add(add(p, OFF_QUERIES), mul(q, QUERY_SIZE))
                let x := mload(add(chp, shl(5, add(CH_QUERIES, q))))
                // Initial trees: leaves of 85, 135, 20 and 16 elements, 17-sibling paths.
                merkle(at, 680, x, add(at, 680), 17, capsp)
                merkle(add(at, 1224), 1080, x, add(at, 2304), 17, add(capsp, 512))
                merkle(add(at, 2848), 160, x, add(at, 3008), 17, add(capsp, 1024))
                merkle(add(at, 3552), 128, x, add(at, 3680), 17, add(capsp, 1536))
                let sx := mulmod(MUL_GEN, pow(OMEGA_LDE, revBits(x, LDE_BITS)), P)
                let ev := combine(prm, at, sx, alphaPowers)
                // Two folding rounds of arity 16, against trees with 13- and 9-sibling paths.
                for { let r := 0 } lt(r, 2) { r := add(r, 1) } {
                    let st := add(at, add(4224, mul(672, r)))
                    if iszero(eq(readE(add(st, shl(4, and(x, 15)))), ev)) { fail() }
                    ev := fold(st, sx, and(x, 15), mload(add(prm, shl(5, add(6, r)))))
                    let pathLen := 13
                    if r { pathLen := 9 }
                    merkle(st, 256, shr(4, x), add(st, 256), pathLen, add(capsp, add(2048, shl(9, r))))
                    sx := pow(sx, 16)
                    x := shr(4, x)
                }
                let y := 0
                for { let i := 32 } gt(i, 0) { i := sub(i, 1) } {
                    y := eadd(escale(y, sx), mload(add(fp, shl(5, sub(i, 1)))))
                }
                if iszero(eq(y, ev)) { fail() }
            }
        }
    }
}
