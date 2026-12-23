// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {IProofLedger} from "../../interfaces/IProofLedger.sol";
import {Goldilocks as G} from "./Goldilocks.sol";
import {Plonky2Gates} from "./Plonky2Gates.sol";
import {GoldilocksPoseidon} from "../../libraries/GoldilocksPoseidon.sol";
import {FriVerifyingKeys as K} from "./FriVerifyingKeys.sol";

/// @title FriVerifier
/// @notice Checks a last Plonky2 layer (voting_node/prover/src/last.rs) on L1: Keccak-256 Merkle
///         trees and transcript, FRI over Goldilocks. Hashes only, no trusted setup, no pairing
///         curve. See docs/proposals/L1-PROOF-VERIFICATION.md (option A) and
///         docs/audit/2026-12-06-bn254-advisory.md. `FriBatchVerifier`,
///         `FriForcedBallotVerifier` and `FriResultVerifier` are this code with their own
///         verifying keys: the prover gives all last layers the same shape.
///
///         A proof has 158,232 bytes; a public transaction may have 128 KB. So it comes in parts:
///         each brings the proof's head again and some of its 28 queries. When every query of
///         one head was checked, the claim is `proven`, for good. Anybody can bring a part.
/// @dev A port of Plonky2 1.1's `verify` for one fixed circuit shape: 2^12 rows, 135 wires
///      (80 routed), 3 challenges, quotient degree 8, no lookups, no zero knowledge, and FRI at
///      rate 1/256 with 28 queries, 16 bits of grinding, arity 16, two reduction rounds, cap
///      height 4. The verifying keys and constants are in the generated `FriVerifyingKeys`.
///
///      Public inputs: the claim's eight 32-bit words, high word first.
///
///      Layout (`LastLayer::encode`): little-endian uint64 field elements, an extension element
///      as two of them, a Keccak digest as its 32 bytes. Offsets below. A part that fails
///      reverts, wherever the check is.
abstract contract FriVerifier is IProofLedger {
    uint256 internal constant P = 0xFFFFFFFF00000001;
    uint256 internal constant M = 0xFFFFFFFFFFFFFFFF;

    uint256 internal constant DEGREE_BITS = 12;
    uint256 internal constant LDE_BITS = 20; // DEGREE_BITS + rate bits 8
    uint256 internal constant NUM_QUERIES = 28;
    uint256 internal constant POW_BITS = 16;
    uint256 internal constant ROUNDS = 3; // challenges of the permutation argument
    uint256 internal constant NUM_OPENINGS = 277;
    uint256 internal constant NUM_ROUTED = 80;
    uint256 internal constant FINAL_POLY = 16;

    /// @dev Goldilocks generators: the multiplicative group's, and the 2^20-th and 2^12-th roots of unity.
    uint256 internal constant MUL_GEN = 14293326489335486720;
    uint256 internal constant OMEGA_LDE = 1971462654193939361;
    uint256 internal constant OMEGA_TRACE = 4355325209153869931;

    // The head, in bytes.
    uint256 internal constant OFF_WIRES_CAP = 0;
    uint256 internal constant OFF_ZS_CAP = 512;
    uint256 internal constant OFF_QUOTIENT_CAP = 1024;
    uint256 internal constant OFF_OPENINGS = 1536;
    uint256 internal constant OFF_COMMIT_CAPS = 5968;
    uint256 internal constant OFF_FINAL_POLY = 6992;
    uint256 internal constant OFF_POW = 7248;
    uint256 public constant HEAD_SIZE = 7256;
    /// @notice The bytes of one query. A proof is the head, then the queries in order.
    uint256 public constant QUERY_SIZE = 5392;

    // Openings, in extension elements.
    uint256 internal constant O_SIGMAS = 5;
    uint256 internal constant O_WIRES = 85;
    uint256 internal constant O_ZS = 220;
    uint256 internal constant O_PARTIAL_PRODUCTS = 223;
    uint256 internal constant O_QUOTIENT = 250;
    uint256 internal constant O_ZS_NEXT = 274;

    /// @notice keccak256 of the verifying key (circuit digest, constants/sigmas cap), for auditors.
    bytes32 public immutable verifyingKeyHash;

    mapping(uint256 claim => bool) public override proven;
    /// @dev keccak256(claim, head) => the queries of that proof that were checked.
    mapping(bytes32 => uint256) private _checked;

    event Proven(uint256 indexed claim);

    error NotAProof();

    constructor() {
        verifyingKeyHash = keccak256(abi.encodePacked(_circuitDigest(), _sigmasCap()));
    }

    /// @dev The last layer's circuit digest.
    function _circuitDigest() internal pure virtual returns (bytes32);

    /// @dev The last layer's constants/sigmas Merkle cap: 16 digests of 32 bytes.
    function _sigmasCap() internal pure virtual returns (bytes memory);

    /// @dev Challenges, in order: betas (3), gammas (3), alphas (3), zeta, FRI alpha, FRI betas
    ///      (2), then the 28 query indices.
    uint256 internal constant CH_BETAS = 0;
    uint256 internal constant CH_GAMMAS = 3;
    uint256 internal constant CH_ALPHAS = 6;
    uint256 internal constant CH_ZETA = 9;
    uint256 internal constant CH_FRI_ALPHA = 10;
    uint256 internal constant CH_FRI_BETAS = 11;
    uint256 internal constant CH_QUERIES = 13;
    uint256 internal constant NUM_CHALLENGES = 41;

    function isMock() external pure override returns (bool) {
        return false;
    }

    /// @notice Checks a part of a proof about `claim`: its head, and the queries from `first`.
    ///         Reverts if anything is wrong with them.
    /// @param head The first `HEAD_SIZE` bytes of the proof, the same for every part.
    /// @param queries Whole queries, `QUERY_SIZE` bytes each, in the proof's order.
    /// @return done Whether the claim is proven now.
    function check(uint256 claim, bytes calldata head, uint256 first, bytes calldata queries)
        external
        returns (bool done)
    {
        if (proven[claim]) return true;
        uint256 count = queries.length / QUERY_SIZE;
        if (
            claim >> 253 != 0 || head.length != HEAD_SIZE || count == 0 || queries.length != count * QUERY_SIZE
                || first >= NUM_QUERIES || count > NUM_QUERIES - first
        ) revert NotAProof();
        _check(claim, head, first, count, queries);
        bytes32 key = keccak256(abi.encode(claim, keccak256(head)));
        uint256 checked = _checked[key] | (((1 << count) - 1) << first);
        if (checked != (1 << NUM_QUERIES) - 1) {
            _checked[key] = checked;
            return false;
        }
        delete _checked[key];
        proven[claim] = true;
        emit Proven(claim);
        return true;
    }

    function _check(uint256 claim, bytes calldata head, uint256 first, uint256 count, bytes calldata queries)
        internal
        view
    {
        uint256 p;
        uint256 q;
        assembly ("memory-safe") {
            p := head.offset
            q := queries.offset
        }
        uint256[4] memory piHash = _publicInputsHash(claim);
        uint256[] memory o = new uint256[](NUM_OPENINGS);
        uint256[] memory finalPoly = new uint256[](FINAL_POLY);
        uint256[] memory ch = _challenges(p, piHash, o, finalPoly);
        // Once a proof is enough, and query 0 comes once.
        if (first == 0) _checkVanishing(o, ch, piHash);
        _checkFri([p, q, first, count], o, ch, finalPoly);
    }

    // ------------------------------------------------------------------ reading the proof

    function _fail() internal pure {
        revert NotAProof();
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

    /// @dev Goldilocks Poseidon (`GoldilocksPoseidon.permute`).
    function _poseidonPermute(uint256[12] memory s) internal pure {
        GoldilocksPoseidon.permute(s);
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
                mstore(0, 0x7c01d2d9) // NotAProof()
                revert(28, 4)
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
            // as [1, 4, 5], num_query_rounds 28, hiding 0, degree_bits 12, reduction_arity_bits [4, 4].
            let friParams := 0x0804100104051c000c0404
            for { let i := 0 } lt(i, 11) { i := add(i, 1) } {
                observe(c, byte(add(21, i), friParams))
            }
            observeDigest(c, digest)
            for { let i := 0 } lt(i, 4) { i := add(i, 1) } {
                observe(c, mload(add(piHash, shl(5, i))))
            }
            observeCap(c, add(p, OFF_WIRES_CAP))
            for { let i := 0 } lt(i, CH_ALPHAS) { i := add(i, 1) } {
                mstore(add(cp, shl(5, i)), challenge(c)) // betas, gammas
            }
            observeCap(c, add(p, OFF_ZS_CAP))
            for { let i := CH_ALPHAS } lt(i, CH_ZETA) { i := add(i, 1) } {
                mstore(add(cp, shl(5, i)), challenge(c))
            }
            observeCap(c, add(p, OFF_QUOTIENT_CAP))
            mstore(add(cp, shl(5, CH_ZETA)), extChallenge(c))
            let op := add(o, 32)
            for { let i := 0 } lt(i, NUM_OPENINGS) { i := add(i, 1) } {
                let v := readE(add(p, add(OFF_OPENINGS, shl(4, i))))
                mstore(add(op, shl(5, i)), v)
                observeExt(c, v)
            }
            mstore(add(cp, shl(5, CH_FRI_ALPHA)), extChallenge(c))
            for { let i := 0 } lt(i, 2) { i := add(i, 1) } {
                observeCap(c, add(p, add(OFF_COMMIT_CAPS, shl(9, i))))
                mstore(add(cp, shl(5, add(CH_FRI_BETAS, i))), extChallenge(c))
            }
            let fp := add(finalPoly, 32)
            for { let i := 0 } lt(i, FINAL_POLY) { i := add(i, 1) } {
                let v := readE(add(p, add(OFF_FINAL_POLY, shl(4, i))))
                mstore(add(fp, shl(5, i)), v)
                observeExt(c, v)
            }
            observe(c, readF(add(p, OFF_POW)))
            // Proof of work: the response has POW_BITS leading zeros as a 64-bit word.
            if shr(sub(64, POW_BITS), challenge(c)) { fail() }
            for { let i := 0 } lt(i, NUM_QUERIES) { i := add(i, 1) } {
                mstore(add(cp, shl(5, add(CH_QUERIES, i))), mod(challenge(c), shl(LDE_BITS, 1)))
            }
        }
    }

    // ------------------------------------------------------------------ vanishing polynomial

    function _checkVanishing(uint256[] memory o, uint256[] memory ch, uint256[4] memory piHash) internal view {
        uint256[] memory terms = new uint256[](11 * ROUNDS + Plonky2Gates.NUM_CONSTRAINTS);
        {
            uint256[] memory consts = new uint256[](5);
            uint256[] memory wires = new uint256[](135);
            assembly ("memory-safe") {
                mcopy(add(consts, 32), add(o, 32), 160)
                mcopy(add(wires, 32), add(o, add(32, shl(5, O_WIRES))), 4320)
            }
            uint256[] memory gates = Plonky2Gates.evaluate(consts, wires, piHash);
            assembly ("memory-safe") {
                mcopy(add(terms, 1088), add(gates, 32), 3936) // terms[33..156)
            }
        }
        uint256 zeta = ch[CH_ZETA];
        uint256 zetaN = G.eExpPow2(zeta, DEGREE_BITS);
        uint256 zH = G.eSub(zetaN, 1);
        // L_0(zeta) = (zeta^n - 1) / (n (zeta - 1))
        uint256 l0 = zeta == 1 ? 1 : G.eDiv(zH, G.eScale(G.eSub(zeta, 1), 1 << DEGREE_BITS));
        unchecked {
            for (uint256 i; i < ROUNDS; ++i) {
                terms[i] = G.eMul(l0, G.eSub(o[O_ZS + i], 1));
                _partialProducts(o, terms, i, [ch[CH_BETAS + i], ch[CH_GAMMAS + i], zeta]);
            }
            for (uint256 i; i < ROUNDS; ++i) {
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
                // terms[3 + 10 i + chunk] = prev · num - next · den
                mstore(
                    add(terms, shl(5, add(4, add(mul(10, i), chunk)))),
                    or(addmod(and(a, M), sub(P, and(b, M)), P), shl(64, addmod(shr(64, a), sub(P, shr(64, b)), P)))
                )
                prev := next
            }
        }
    }

    // ------------------------------------------------------------------ FRI

    /// @dev Checks some FRI queries: each opens the four initial trees at x, combines the
    ///      openings into one value (`fri_combine_initial`), folds it twice by 16 against the
    ///      commit-phase trees (`compute_evaluation`), and compares with the final polynomial.
    ///      `at`: offsets of the head and the queries in calldata, the first query, their number.
    function _checkFri(uint256[4] memory at_, uint256[] memory o, uint256[] memory ch, uint256[] memory finalPoly)
        internal
        view
    {
        // prm: alpha, alpha^3, Σ α^i (openings at ζ), Σ α^i (openings at gζ), ζ, gζ, FRI betas (2)
        uint256[8] memory prm;
        prm[0] = ch[CH_FRI_ALPHA];
        prm[1] = G.eMul(G.eMul(prm[0], prm[0]), prm[0]);
        unchecked {
            uint256 r0;
            for (uint256 i = O_ZS_NEXT; i > 0; --i) {
                r0 = G.eAdd(G.eMul(r0, prm[0]), o[i - 1]);
            }
            prm[2] = r0;
        }
        prm[3] = G.eAdd(o[O_ZS_NEXT], G.eMul(G.eAdd(o[O_ZS_NEXT + 1], G.eMul(o[O_ZS_NEXT + 2], prm[0])), prm[0]));
        // α^0 .. α^273, for the 274 polynomials opened at ζ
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
            let p := mload(at_)
            mcopy(add(caps, 32), add(sigmas, 32), 512)
            calldatacopy(add(caps, 544), add(p, OFF_WIRES_CAP), 1536)
            calldatacopy(add(caps, 2080), add(p, OFF_COMMIT_CAPS), 1024)
        }
        assembly ("memory-safe") {
            function fail() {
                mstore(0, 0x7c01d2d9) // NotAProof()
                revert(28, 4)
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
            // 2^128 and there are fewer than 512 of them. Leaf values need not be canonical here:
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
            // fri_combine_initial: Σ α^i (f_i(x) - f_i(ζ)) / (x - ζ) · α^3
            //                      + Σ α^i (z_i(x) - z_i(gζ)) / (x - gζ)
            // Leaves in order: preprocessed (85), wires (135), zs and partial products (30),
            // quotient (24).
            function combine(prm_, at, sx, ap) -> r {
                let lo, hi := leafSum(at, 85, ap, 0, 0)
                lo, hi := leafSum(add(at, 1192), 135, add(ap, 2720), lo, hi)
                lo, hi := leafSum(add(at, 2784), 30, add(ap, 7040), lo, hi)
                lo, hi := leafSum(add(at, 3536), 24, add(ap, 8000), lo, hi)
                let v := or(mod(lo, P), shl(64, mod(hi, P)))
                let v1 := escale(mload(prm_), readF(add(at, 2800)))
                v1 := eadd(readF(add(at, 2784)), emul(mload(prm_), eadd(readF(add(at, 2792)), v1)))
                let n0 := esub(v, mload(add(prm_, 64)))
                let n1 := esub(v1, mload(add(prm_, 96)))
                let d0 := esub(sx, mload(add(prm_, 128)))
                let d1 := esub(sx, mload(add(prm_, 160)))
                // (n0 α^3 d1 + n1 d0) / (d0 d1)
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
            let count := mload(add(at_, 96))
            for { let q := 0 } lt(q, count) { q := add(q, 1) } {
                let at := add(mload(add(at_, 32)), mul(q, QUERY_SIZE))
                let x := mload(add(chp, shl(5, add(CH_QUERIES, add(mload(add(at_, 64)), q)))))
                // Initial trees: leaves of 85, 135, 30 and 24 elements, 16-sibling paths.
                merkle(at, 680, x, add(at, 680), 16, capsp)
                merkle(add(at, 1192), 1080, x, add(at, 2272), 16, add(capsp, 512))
                merkle(add(at, 2784), 240, x, add(at, 3024), 16, add(capsp, 1024))
                merkle(add(at, 3536), 192, x, add(at, 3728), 16, add(capsp, 1536))
                let sx := mulmod(MUL_GEN, pow(OMEGA_LDE, revBits(x, LDE_BITS)), P)
                let ev := combine(prm, at, sx, alphaPowers)
                // Two folding rounds of arity 16, against trees with 12- and 8-sibling paths.
                for { let r := 0 } lt(r, 2) { r := add(r, 1) } {
                    let st := add(at, add(4240, mul(640, r)))
                    if iszero(eq(readE(add(st, shl(4, and(x, 15)))), ev)) { fail() }
                    ev := fold(st, sx, and(x, 15), mload(add(prm, shl(5, add(6, r)))))
                    let pathLen := 12
                    if r { pathLen := 8 }
                    merkle(st, 256, shr(4, x), add(st, 256), pathLen, add(capsp, add(2048, shl(9, r))))
                    sx := pow(sx, 16)
                    x := shr(4, x)
                }
                let y := 0
                for { let i := FINAL_POLY } gt(i, 0) { i := sub(i, 1) } {
                    y := eadd(escale(y, sx), mload(add(fp, shl(5, sub(i, 1)))))
                }
                if iszero(eq(y, ev)) { fail() }
            }
        }
    }
}
