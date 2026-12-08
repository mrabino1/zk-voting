// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {Test} from "forge-std/Test.sol";

import {FriBatchVerifier} from "../src/verifiers/fri/FriBatchVerifier.sol";
import {Plonky2Gates} from "../src/verifiers/fri/Plonky2Gates.sol";

/// @dev Exposes the verifier's steps so each can be checked against the prover's trace.
contract FriBatchVerifierHarness is FriBatchVerifier {
    function publicInputsHash(uint256 commitment) external pure returns (uint256[4] memory) {
        return _publicInputsHash(commitment);
    }

    function challenges(bytes calldata proof, uint256 commitment) external pure returns (uint256[] memory ch) {
        uint256 p;
        assembly {
            p := proof.offset
        }
        ch = _challenges(p, _publicInputsHash(commitment), new uint256[](NUM_OPENINGS), new uint256[](32));
    }

    function profile(bytes calldata proof, uint256 commitment) external view returns (uint256[5] memory g) {
        uint256 p;
        assembly {
            p := proof.offset
        }
        uint256 t = gasleft();
        uint256[4] memory piHash = _publicInputsHash(commitment);
        g[0] = t - gasleft();
        t = gasleft();
        uint256[] memory o = new uint256[](NUM_OPENINGS);
        uint256[] memory finalPoly = new uint256[](32);
        uint256[] memory ch = _challenges(p, piHash, o, finalPoly);
        g[1] = t - gasleft();
        t = gasleft();
        _checkVanishing(o, ch, piHash);
        g[2] = t - gasleft();
        t = gasleft();
        _checkFri(p, o, ch, finalPoly);
        g[3] = t - gasleft();
        uint256 m;
        assembly {
            m := mload(0x40)
        }
        g[4] = m;
    }

    /// @dev True if the 8 bytes are a canonical little-endian field element (`_f` returns
    ///      false from the call frame otherwise).
    function isCanonical(bytes calldata b) external pure returns (bool) {
        uint256 p;
        assembly {
            p := b.offset
        }
        _f(p);
        return true;
    }

    function gateConstraints(bytes calldata proof, uint256 commitment) external pure returns (uint256[] memory) {
        uint256 p;
        assembly {
            p := proof.offset
        }
        uint256[] memory c = new uint256[](5);
        uint256[] memory w = new uint256[](135);
        for (uint256 i; i < 5; ++i) {
            c[i] = _e(p + OFF_OPENINGS + 16 * i);
        }
        for (uint256 i; i < 135; ++i) {
            w[i] = _e(p + OFF_OPENINGS + 16 * (O_WIRES + i));
        }
        return Plonky2Gates.evaluate(c, w, _publicInputsHash(commitment));
    }
}

/// @notice `FriBatchVerifier` against a real last-layer proof from the prover
///         (`cargo run --release --bin l1_fixture` in voting_node/prover).
contract FriBatchVerifierTest is Test {
    FriBatchVerifierHarness internal v;
    bytes internal proof;
    uint256 internal commitment;
    string internal trace;

    function setUp() public {
        v = new FriBatchVerifierHarness();
        proof = vm.readFileBinary("test/fixtures/l1/proof1.bin");
        commitment = _commitment(1);
        trace = vm.readFile("test/fixtures/l1/trace1.json");
    }

    function _commitment(uint256 n) internal view returns (uint256) {
        string memory path = string.concat("test/fixtures/l1/commitment", vm.toString(n), ".txt");
        return vm.parseUint(vm.replace(vm.readFile(path), "\n", ""));
    }

    function _ext(string memory key) internal view returns (uint256) {
        uint256[] memory a = vm.parseJsonUintArray(trace, key);
        return a[0] | (a[1] << 64);
    }

    function test_PublicInputsHashMatchesThePlonky2Prover() public view {
        uint256[4] memory h = v.publicInputsHash(commitment);
        uint256[] memory want = vm.parseJsonUintArray(trace, ".public_inputs_hash");
        for (uint256 i; i < 4; ++i) {
            assertEq(h[i], want[i]);
        }
    }

    function test_ChallengesMatchThePlonky2Prover() public view {
        uint256[] memory ch = v.challenges(proof, commitment);
        uint256[] memory betas = vm.parseJsonUintArray(trace, ".betas");
        uint256[] memory gammas = vm.parseJsonUintArray(trace, ".gammas");
        uint256[] memory alphas = vm.parseJsonUintArray(trace, ".alphas");
        for (uint256 i; i < 2; ++i) {
            assertEq(ch[i], betas[i], "beta");
            assertEq(ch[2 + i], gammas[i], "gamma");
            assertEq(ch[4 + i], alphas[i], "alpha");
        }
        assertEq(ch[6], _ext(".zeta"), "zeta");
        assertEq(ch[7], _ext(".fri_alpha"), "fri alpha");
        assertEq(ch[8], _ext(".fri_betas[0]"), "fri beta 0");
        assertEq(ch[9], _ext(".fri_betas[1]"), "fri beta 1");
        uint256[] memory q = vm.parseJsonUintArray(trace, ".fri_query_indices");
        for (uint256 i; i < 28; ++i) {
            assertEq(ch[10 + i], q[i], "query index");
        }
    }

    function test_GateConstraintsMatchThePlonky2Prover() public view {
        uint256[] memory got = v.gateConstraints(proof, commitment);
        for (uint256 i; i < Plonky2Gates.NUM_CONSTRAINTS; ++i) {
            assertEq(got[i], _ext(string.concat(".gate_constraints[", vm.toString(i), "]")), vm.toString(i));
        }
    }

    function test_Profile() public {
        bytes memory pr = proof;
        uint256[5] memory g = v.profile(pr, commitment);
        emit log_named_uint("public inputs hash", g[0]);
        emit log_named_uint("challenges", g[1]);
        emit log_named_uint("vanishing", g[2]);
        emit log_named_uint("fri", g[3]);
        emit log_named_uint("memory end", g[4]);
    }

    function test_AcceptsTheProof() public {
        bytes memory pr = proof;
        uint256 g = gasleft();
        bool ok = v.verifyProof(pr, commitment);
        emit log_named_uint("verifyProof gas (call, execution only; calldata is extra)", g - gasleft());
        assertTrue(ok);
    }

    function test_AcceptsASecondProof() public view {
        bytes memory proof2 = vm.readFileBinary("test/fixtures/l1/proof2.bin");
        uint256 commitment2 = _commitment(2);
        assertTrue(v.verifyProof(proof2, commitment2));
        // Each proof only for its own commitment.
        assertFalse(v.verifyProof(proof2, commitment));
        assertFalse(v.verifyProof(proof, commitment2));
    }

    function _rejects(uint256 offset, string memory what) internal view {
        bytes memory pr = proof;
        pr[offset] = bytes1(uint8(pr[offset]) ^ 0x01);
        assertFalse(v.verifyProof(pr, commitment), what);
    }

    function test_RejectsATamperedProof() public view {
        _rejects(0, "wires cap");
        _rejects(600, "zs cap");
        _rejects(1100, "quotient cap");
        _rejects(1536, "opening (constants)");
        _rejects(1536 + 16 * 100, "opening (wires)");
        _rejects(1536 + 16 * 245, "opening (quotient)");
        _rejects(1536 + 16 * 257, "opening (zs next)");
        _rejects(5664 + 3, "commit-phase cap");
        _rejects(6688, "query 0, preprocessed leaf");
        _rejects(6688 + 1224 + 7, "query 0, wires leaf");
        _rejects(6688 + 680 + 32 * 5, "query 0, Merkle sibling");
        _rejects(6688 + 4224 + 16 * 3, "query 0, first fold step");
        _rejects(6688 + 4896 + 1, "query 0, second fold step");
        _rejects(6688 + 5440 * 27 + 3552, "query 27, quotient leaf");
        _rejects(159008 + 16 * 31, "final polynomial");
        _rejects(159520, "proof-of-work witness");
    }

    function test_RejectsAnotherCommitment() public view {
        assertFalse(v.verifyProof(proof, commitment ^ 1));
        assertFalse(v.verifyProof(proof, commitment | (1 << 255)));
    }

    function test_RejectsAWrongLength() public view {
        bytes memory pr = proof;
        assembly {
            mstore(pr, sub(mload(pr), 8))
        }
        assertFalse(v.verifyProof(pr, commitment));
        assertFalse(v.verifyProof("", commitment));
    }

    function test_RejectsNonCanonicalFieldElements() public view {
        // little-endian P, P + 1 and 2^64 - 1
        assertFalse(v.isCanonical(hex"01000000ffffffff"));
        assertFalse(v.isCanonical(hex"02000000ffffffff"));
        assertFalse(v.isCanonical(hex"ffffffffffffffff"));
        assertTrue(v.isCanonical(hex"00000000ffffffff"));
        assertTrue(v.isCanonical(hex"0000000000000000"));
    }

    /// forge-config: default.fuzz.runs = 48
    function testFuzz_RejectsAnyFlippedBit(uint256 offset, uint8 bit) public view {
        offset = bound(offset, 0, proof.length - 1);
        bytes memory pr = proof;
        pr[offset] = bytes1(uint8(pr[offset]) ^ uint8(1 << (bit % 8)));
        assertFalse(v.verifyProof(pr, commitment));
    }

    function test_IsNotAMock() public view {
        assertFalse(v.isMock());
    }
}
