// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {Test} from "forge-std/Test.sol";

import {DeployV2} from "../../script/DeployV2.s.sol";
import {ZkVotingRollupV2} from "../../src/v2/ZkVotingRollupV2.sol";
import {FriVerifier} from "../../src/verifiers/fri/FriVerifier.sol";

contract DeployV2Test is Test {
    DeployV2 internal script;

    function setUp() public {
        vm.warp(1_800_000_000);
        script = new DeployV2();
    }

    function _config(string memory verifier, string memory out) internal returns (DeployV2.Config memory) {
        return DeployV2.Config({
            key: 0xa11ce,
            governor: makeAddr("governor"),
            operator: makeAddr("operator"),
            clerk: address(0),
            verifier: verifier,
            out: out
        });
    }

    function test_realVerifiers() public {
        string memory out = "deployments/test-v2-fri.json";
        ZkVotingRollupV2 rollup = script.deploy(_config("fri", out));
        string memory json = vm.readFile(out);
        vm.removeFile(out);
        assertEq(vm.parseJsonAddress(json, ".rollup"), address(rollup));
        assertEq(vm.parseJsonUint(json, ".rollupVersion"), 2);
        assertEq(vm.parseJsonUint(json, ".l2Id"), 1);
        assertFalse(vm.parseJsonBool(json, ".trustedSettlement"));
        address batches = address(rollup.getVersion(1).batches);
        assertEq(vm.parseJsonAddress(json, ".batchVerifier"), batches);
        assertEq(vm.parseJsonBytes32Array(json, ".verifyingKeyHashes")[0], FriVerifier(batches).verifyingKeyHash());
        assertFalse(rollup.getVersion(1).batches.isMock());
        assertEq(rollup.governor(), makeAddr("governor"));
        assertEq(rollup.getL2(1).admin, vm.addr(0xa11ce));
        assertTrue(rollup.isOperator(1, vm.addr(0xa11ce)));
        assertTrue(rollup.isOperator(1, makeAddr("operator")));
        assertTrue(rollup.isClerk(1, vm.addr(0xa11ce)));
    }

    function test_mockVerifiers() public {
        string memory out = "deployments/test-v2-mock.json";
        ZkVotingRollupV2 rollup = script.deploy(_config("mock", out));
        string memory json = vm.readFile(out);
        vm.removeFile(out);
        assertTrue(vm.parseJsonBool(json, ".trustedSettlement"));
        assertTrue(rollup.getVersion(1).results.isMock());
    }

    function test_refusals() public {
        DeployV2.Config memory c = _config("groth16", "deployments/unused.json");
        vm.expectRevert(abi.encodeWithSelector(DeployV2.UnknownVerifier.selector, "groth16"));
        script.deploy(c);
        c.verifier = "fri";
        vm.chainId(1);
        vm.expectRevert(abi.encodeWithSelector(DeployV2.TestChainsOnly.selector, 1));
        script.deploy(c);
        assertTrue(script.deployable(31337) && script.deployable(11155111) && script.deployable(560048));
        assertFalse(script.deployable(1));
    }
}
