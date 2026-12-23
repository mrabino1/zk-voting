// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {Script, console2} from "forge-std/Script.sol";

import {ZkVotingRollup} from "../src/ZkVotingRollup.sol";
import {DesertVerifier} from "../src/verifiers/DesertVerifier.sol";
import {LedgerBatchVerifier} from "../src/verifiers/LedgerBatchVerifier.sol";
import {FriBatchVerifier} from "../src/verifiers/fri/FriBatchVerifier.sol";

/// @notice Deploy with the real batch verifier: `FriBatchVerifier` (behind
///         `LedgerBatchVerifier`), which checks the prover's last layer directly with FRI (hashes only, no ceremony, no BN254; see
///         docs/proposals/L1-PROOF-VERIFICATION.md). Its verifying key is compiled in, from
///         `voting_node/prover` (`cargo run --release --bin l1_fixture`).
///
///         GOVERNOR=0x… forge script script/Deploy.s.sol --rpc-url $RPC --private-key $KEY --broadcast
///
///         Local chain (31337) only for now. This rollup still computes the v1 batch commitment,
///         and the prover proves the v2 one (docs/proposals/ROLLUP-V2.md §2): on a public chain
///         no batch could verify and the rollup would end in desert mode. Public chains wait
///         for the v2 contracts: `DeployV2.s.sol` deploys `ZkVotingRollupV2`, which computes the
///         commitment the prover proves. Trusted testnets use `DeployTrustedTestnet.s.sol`.
contract Deploy is Script {
    error V2ContractsNeeded();

    function run() external returns (ZkVotingRollup rollup) {
        if (block.chainid != 31337) revert V2ContractsNeeded();
        address governor = vm.envAddress("GOVERNOR");

        vm.startBroadcast();
        DesertVerifier desert = new DesertVerifier();
        FriBatchVerifier verifier = new FriBatchVerifier();
        LedgerBatchVerifier adapter = new LedgerBatchVerifier(verifier);
        rollup = new ZkVotingRollup(governor, adapter, desert);
        vm.stopBroadcast();

        string memory json = "deployment";
        vm.serializeUint(json, "chainId", block.chainid);
        vm.serializeAddress(json, "batchVerifier", address(verifier));
        vm.serializeBytes32(json, "verifyingKeyHash", verifier.verifyingKeyHash());
        vm.serializeAddress(json, "desertVerifier", address(desert));
        vm.serializeAddress(json, "governor", governor);
        string memory out = vm.serializeAddress(json, "rollup", address(rollup));
        vm.writeJson(out, string.concat("deployments/", vm.toString(block.chainid), ".json"));
        console2.log("ZkVotingRollup", address(rollup));
    }
}
