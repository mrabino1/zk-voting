// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {Test} from "forge-std/Test.sol";

import {DeployV2} from "../../script/DeployV2.s.sol";
import {ZkVotingRollupV2} from "../../src/v2/ZkVotingRollupV2.sol";

/// @dev script/DeployV2.s.sol: what it deploys, the record it writes, and where it refuses.
contract DeployV2Test is Test {
    address internal constant ANVIL_0 = 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266;

    DeployV2 internal script;

    function setUp() public {
        script = new DeployV2();
        vm.chainId(31337);
    }

    function _config(string memory verifier, string memory out) internal returns (DeployV2.Config memory c) {
        c.key = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;
        c.governor = ANVIL_0;
        c.operator = makeAddr("operator");
        c.clerk = makeAddr("clerk");
        c.verifier = verifier;
        c.out = out;
    }

    function test_localDeployWithTheFriVerifiers() public {
        string memory out = "deployments/test-deploy-v2-fri.json";
        ZkVotingRollupV2 rollup = script.deploy(_config("fri", out));
        assertEq(rollup.governor(), ANVIL_0);
        assertTrue(rollup.isOperator(makeAddr("operator")));
        assertTrue(rollup.isClerk(makeAddr("clerk")));
        assertFalse(rollup.batchVerifier().isMock());
        assertFalse(rollup.forcedBallotVerifier().isMock());
        assertTrue(address(rollup.batchVerifier()) != address(rollup.forcedBallotVerifier()));

        string memory json = vm.readFile(out);
        assertEq(vm.parseJsonUint(json, ".rollupVersion"), 2);
        assertEq(vm.parseJsonUint(json, ".chainId"), 31337);
        assertEq(vm.parseJsonAddress(json, ".rollup"), address(rollup));
        assertEq(vm.parseJsonAddress(json, ".batchVerifier"), address(rollup.batchVerifier()));
        assertEq(vm.parseJsonAddress(json, ".forcedBallotVerifier"), address(rollup.forcedBallotVerifier()));
        assertEq(vm.parseJsonBytes32(json, ".emptyStateRoot"), rollup.EMPTY_STATE_ROOT());
        assertFalse(vm.parseJsonBool(json, ".trustedSettlement"));
        assertTrue(vm.parseJsonBytes32(json, ".verifyingKeyHash") != bytes32(0));
        assertEq(vm.parseJsonAddress(json, ".operator"), makeAddr("operator"));
        assertEq(vm.parseJsonAddress(json, ".clerk"), makeAddr("clerk"));
        vm.removeFile(out);
    }

    function test_mockVerifierIsTrustedSettlement() public {
        string memory out = "deployments/test-deploy-v2-mock.json";
        ZkVotingRollupV2 rollup = script.deploy(_config("mock", out));
        assertTrue(rollup.batchVerifier().isMock());
        string memory json = vm.readFile(out);
        assertTrue(vm.parseJsonBool(json, ".trustedSettlement"));
        assertFalse(vm.keyExistsJson(json, ".verifyingKeyHash"));
        vm.removeFile(out);
    }

    function test_anotherGovernorSetsRolesLater() public {
        string memory out = "deployments/test-deploy-v2-gov.json";
        DeployV2.Config memory c = _config("mock", out);
        c.governor = makeAddr("governor");
        ZkVotingRollupV2 rollup = script.deploy(c);
        assertEq(rollup.governor(), makeAddr("governor"));
        assertFalse(rollup.isOperator(makeAddr("operator")));
        vm.removeFile(out);
    }

    function test_refusesUnknownVerifier() public {
        vm.expectRevert(abi.encodeWithSelector(DeployV2.UnknownVerifier.selector, "groth16"));
        script.deploy(_config("groth16", "deployments/unused.json"));
    }

    function test_refusesMainnet() public {
        vm.chainId(1);
        vm.expectRevert(abi.encodeWithSelector(DeployV2.TestChainsOnly.selector, 1));
        script.deploy(_config("fri", "deployments/unused.json"));
    }

    function test_deployableChains() public view {
        assertTrue(script.deployable(31337));
        assertTrue(script.deployable(11155111));
        assertTrue(script.deployable(560048));
        assertFalse(script.deployable(1));
    }
}
