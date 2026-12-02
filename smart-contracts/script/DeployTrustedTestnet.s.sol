// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {Script, console2} from "forge-std/Script.sol";

import {ZkVotingRollup} from "../src/ZkVotingRollup.sol";
import {DesertVerifier} from "../src/verifiers/DesertVerifier.sol";
import {MockBatchVerifier} from "../src/verifiers/MockBatchVerifier.sol";

/// @notice TRUSTED testnet deploy (Sepolia or Hoodi only). Batches settle against
///         MockBatchVerifier, so there is no validity proof: the operator is trusted for every
///         state root. This is for running the full L2 → L1 flow on a public testnet until the
///         batch circuit exists. It is not a ZK rollup and must never hold a binding election.
///
///         GOVERNOR=0x… OPERATOR=0x… [CLERK=0x…] [JURISDICTION_ID=0x…] [JURISDICTION_NAME=…] \
///         forge script script/DeployTrustedTestnet.s.sol --rpc-url $RPC --private-key $KEY --broadcast
///
///         The governor, operator and clerk must be real accounts (an Anvil dev key is refused
///         off chain 31337 by the node and operator). Writes `deployments/<chainId>.json`.
///         When GOVERNOR is the broadcasting account, it also adds the operator, one jurisdiction
///         and its clerk; otherwise the governor does that afterwards.
contract DeployTrustedTestnet is Script {
    error TrustedTestnetOnly();

    function run() external returns (ZkVotingRollup rollup) {
        if (block.chainid != 11155111 && block.chainid != 560048) revert TrustedTestnetOnly();
        address governor = vm.envAddress("GOVERNOR");
        address operator = vm.envAddress("OPERATOR");
        address clerk = vm.envOr("CLERK", address(0));
        bytes32 jurisdictionId = vm.envOr("JURISDICTION_ID", keccak256("testnet"));
        string memory jurisdictionName = vm.envOr("JURISDICTION_NAME", string("Testnet"));

        vm.startBroadcast();
        DesertVerifier desert = new DesertVerifier();
        MockBatchVerifier mock = new MockBatchVerifier();
        rollup = new ZkVotingRollup(governor, mock, desert);
        bool setUp = governor == msg.sender;
        if (setUp) {
            rollup.setOperator(operator, true);
            rollup.createJurisdiction(jurisdictionId, governor, jurisdictionName);
            if (clerk != address(0)) rollup.setClerk(jurisdictionId, clerk, true);
        }
        vm.stopBroadcast();

        string memory json = "deployment";
        vm.serializeUint(json, "chainId", block.chainid);
        vm.serializeBool(json, "trustedSettlement", true);
        vm.serializeAddress(json, "batchVerifier", address(mock));
        vm.serializeAddress(json, "desertVerifier", address(desert));
        vm.serializeAddress(json, "governor", governor);
        vm.serializeAddress(json, "operator", operator);
        if (setUp) {
            vm.serializeBytes32(json, "jurisdictionId", jurisdictionId);
            if (clerk != address(0)) vm.serializeAddress(json, "clerk", clerk);
        }
        string memory out = vm.serializeAddress(json, "rollup", address(rollup));
        vm.writeJson(out, string.concat("deployments/", vm.toString(block.chainid), ".json"));
        console2.log("ZkVotingRollup (TRUSTED testnet settlement)", address(rollup));
    }
}
