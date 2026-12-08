// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {Test} from "forge-std/Test.sol";

import {ForcedBallotClaim} from "../src/libraries/ForcedBallotClaim.sol";
import {FriBatchVerifier} from "../src/verifiers/fri/FriBatchVerifier.sol";
import {FriForcedBallotVerifier} from "../src/verifiers/fri/FriForcedBallotVerifier.sol";

contract FriForcedBallotVerifierHarness is FriForcedBallotVerifier {
    function challenges(bytes calldata proof, uint256 value) external pure returns (uint256[] memory) {
        uint256 p;
        assembly {
            p := proof.offset
        }
        return _challenges(p, _publicInputsHash(value), new uint256[](NUM_OPENINGS), new uint256[](32));
    }
}

/// @notice A real forced-ballot proof from the prover service (`force_prove`, written by
///         `cargo run --release --bin l1_fixture` in voting_node/prover): the claim L1 rebuilds
///         from the ballot's public fields, and the same verifier code under the forced-ballot key.
contract FriForcedBallotVerifierTest is Test {
    FriForcedBallotVerifierHarness internal forced;
    FriBatchVerifier internal batch;
    bytes internal proof;
    string internal fixture;
    uint256 internal chainId;
    address internal rollup;
    ForcedBallotClaim.Claim internal c;

    function setUp() public {
        forced = new FriForcedBallotVerifierHarness();
        batch = new FriBatchVerifier();
        proof = vm.readFileBinary("test/fixtures/l1/forced1.bin");
        fixture = vm.readFile("test/fixtures/l1/forced1.json");
        chainId = vm.parseJsonUint(fixture, ".chain_id");
        rollup = vm.parseJsonAddress(fixture, ".rollup");
        c = ForcedBallotClaim.Claim({
            electionId: uint32(vm.parseJsonUint(fixture, ".election_id")),
            eligibleRoot: vm.parseJsonBytes32(fixture, ".eligible_root"),
            nullifier: vm.parseJsonBytes32(fixture, ".nullifier"),
            commitment: vm.parseJsonBytes32(fixture, ".commitment"),
            electionKey: vm.parseJsonBytes32(fixture, ".election_key")
        });
    }

    function _claim() internal view returns (uint256) {
        return ForcedBallotClaim.claim(chainId, rollup, c);
    }

    function test_ClaimMatchesTheProver() public view {
        assertEq(_claim(), vm.parseJsonUint(fixture, ".claim_decimal"));
        assertEq(bytes32(_claim()), vm.parseJsonBytes32(fixture, ".claim"));
    }

    function test_ChallengesMatchThePlonky2Prover() public view {
        string memory trace = vm.readFile("test/fixtures/l1/forced_trace1.json");
        uint256[] memory ch = forced.challenges(proof, _claim());
        uint256[] memory q = vm.parseJsonUintArray(trace, ".fri_query_indices");
        for (uint256 i; i < 28; ++i) {
            assertEq(ch[10 + i], q[i], "query index");
        }
    }

    function test_AcceptsTheForcedBallot() public {
        bytes memory pr = proof;
        uint256 g = gasleft();
        assertTrue(forced.verifyProof(pr, _claim()));
        emit log_named_uint("verifyProof gas (execution only)", g - gasleft());
    }

    function test_RejectsAnotherDeploymentOrAlteredFields() public {
        uint256 good = _claim();
        assertFalse(forced.verifyProof(proof, ForcedBallotClaim.claim(chainId + 1, rollup, c)), "chain");
        assertFalse(forced.verifyProof(proof, ForcedBallotClaim.claim(chainId, address(1), c)), "rollup");
        c.electionId += 1;
        assertFalse(forced.verifyProof(proof, _claim()), "election");
        c.electionId -= 1;
        c.nullifier ^= bytes32(uint256(1));
        assertFalse(forced.verifyProof(proof, _claim()), "nullifier");
        c.nullifier ^= bytes32(uint256(1));
        c.commitment ^= bytes32(uint256(1));
        assertFalse(forced.verifyProof(proof, _claim()), "commitment");
        c.commitment ^= bytes32(uint256(1));
        c.electionKey ^= bytes32(uint256(1));
        assertFalse(forced.verifyProof(proof, _claim()), "election key");
        c.electionKey ^= bytes32(uint256(1));
        c.eligibleRoot ^= bytes32(uint256(1));
        assertFalse(forced.verifyProof(proof, _claim()), "eligible root");
        c.eligibleRoot ^= bytes32(uint256(1));
        assertEq(_claim(), good);
    }

    /// @dev Same code, different keys: neither verifier accepts the other's proofs.
    function test_KeysAreNotInterchangeable() public view {
        assertTrue(forced.verifyingKeyHash() != batch.verifyingKeyHash());
        assertFalse(batch.verifyProof(proof, _claim()), "batch verifier, forced proof");
        bytes memory batchProof = vm.readFileBinary("test/fixtures/l1/proof1.bin");
        uint256 commitment = vm.parseUint(vm.replace(vm.readFile("test/fixtures/l1/commitment1.txt"), "\n", ""));
        assertTrue(batch.verifyProof(batchProof, commitment));
        assertFalse(forced.verifyProof(batchProof, commitment), "forced verifier, batch proof");
    }

    function test_IsNotAMock() public view {
        assertFalse(forced.isMock());
    }
}
