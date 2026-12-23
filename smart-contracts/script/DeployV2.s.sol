// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {Script, console2} from "forge-std/Script.sol";

import {IProofLedger} from "../src/interfaces/IProofLedger.sol";
import {ZkVotingRollupV2} from "../src/v2/ZkVotingRollupV2.sol";
import {MockProofLedger} from "../src/verifiers/MockProofLedger.sol";
import {FriVerifier} from "../src/verifiers/fri/FriVerifier.sol";
import {FriBatchVerifier} from "../src/verifiers/fri/FriBatchVerifier.sol";
import {FriForcedBallotVerifier} from "../src/verifiers/fri/FriForcedBallotVerifier.sol";
import {FriResultVerifier} from "../src/verifiers/fri/FriResultVerifier.sol";

/// @notice Deploys the v2 rollup (docs/proposals/ROLLUP-V2.md) with its three verifiers, and
///         registers one L2 for the deployer. One rollup serves every L2 on a chain: who only
///         wants an L2 calls `registerL2` on the one that is there, and deploys nothing.
///
///         Local chain (31337), with Anvil account 0 unless PRIVATE_KEY is set:
///           forge script script/DeployV2.s.sol --rpc-url http://127.0.0.1:8545 --broadcast
///
///         Sepolia (11155111) or Hoodi (560048):
///           GOVERNOR=0x… forge script script/DeployV2.s.sol --rpc-url $RPC --private-key $KEY \
///             --broadcast --slow
///
///         Settings (environment):
///           GOVERNOR         may list new verifiers, 30 days ahead, and nothing else (default on
///                            31337: the deployer; required elsewhere)
///           OPERATOR         an operator of the L2 besides the deployer
///           CLERK            a clerk of the L2 besides the deployer
///           VERIFIER         "fri" (default) or "mock". "mock" believes everybody
///                            (`MockProofLedger`); never for a binding election.
///           DEPLOYMENT_OUT   where to write the record (default `deployments/local.json` on
///                            31337, `deployments/<chainId>.json` elsewhere)
///
///         Test chains only: the v2 contracts have not been audited by anybody else.
contract DeployV2 is Script {
    error TestChainsOnly(uint256 chainId);
    error UnknownVerifier(string verifier);

    uint256 internal constant ANVIL_KEY_0 = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;

    struct Config {
        /// Broadcasting key on 31337; 0 elsewhere (forge's --private-key or --account).
        uint256 key;
        address governor;
        address operator;
        address clerk;
        string verifier;
        string out;
    }

    /// @notice Where this script deploys: the local chain and the two public testnets.
    function deployable(uint256 chainId) public pure returns (bool) {
        return chainId == 31337 || chainId == 11155111 || chainId == 560048;
    }

    function run() external returns (ZkVotingRollupV2) {
        bool local = block.chainid == 31337;
        uint256 key = local ? vm.envOr("PRIVATE_KEY", ANVIL_KEY_0) : 0;
        string memory name = local ? "local" : vm.toString(block.chainid);
        return deploy(
            Config({
                key: key,
                governor: local ? vm.envOr("GOVERNOR", vm.addr(key)) : vm.envAddress("GOVERNOR"),
                operator: vm.envOr("OPERATOR", address(0)),
                clerk: vm.envOr("CLERK", address(0)),
                verifier: vm.envOr("VERIFIER", string("fri")),
                out: vm.envOr("DEPLOYMENT_OUT", string.concat("deployments/", name, ".json"))
            })
        );
    }

    function deploy(Config memory c) public returns (ZkVotingRollupV2 rollup) {
        if (!deployable(block.chainid)) revert TestChainsOnly(block.chainid);
        bool mock = _eq(c.verifier, "mock");
        if (!mock && !_eq(c.verifier, "fri")) revert UnknownVerifier(c.verifier);

        uint256 deployBlock = block.number;
        if (c.key != 0) vm.startBroadcast(c.key);
        else vm.startBroadcast();
        IProofLedger[3] memory v = mock
            ? [IProofLedger(new MockProofLedger()), new MockProofLedger(), new MockProofLedger()]
            : [IProofLedger(new FriBatchVerifier()), new FriForcedBallotVerifier(), new FriResultVerifier()];
        rollup = new ZkVotingRollupV2(c.governor, v[0], v[1], v[2]);
        uint32 l2Id = rollup.registerL2();
        if (c.operator != address(0)) rollup.setOperator(l2Id, c.operator, true);
        if (c.clerk != address(0)) rollup.setClerk(l2Id, c.clerk, true);
        vm.stopBroadcast();

        string memory json = "v2";
        vm.serializeUint(json, "chainId", block.chainid);
        vm.serializeUint(json, "rollupVersion", 2);
        vm.serializeUint(json, "l2Id", l2Id);
        vm.serializeUint(json, "deployBlock", deployBlock);
        vm.serializeAddress(json, "governor", c.governor);
        vm.serializeAddress(json, "admin", rollup.getL2(l2Id).admin);
        vm.serializeAddress(json, "batchVerifier", address(v[0]));
        vm.serializeAddress(json, "forcedBallotVerifier", address(v[1]));
        vm.serializeAddress(json, "resultVerifier", address(v[2]));
        if (!mock) {
            bytes32[] memory keys = new bytes32[](3);
            for (uint256 i; i < 3; ++i) {
                keys[i] = FriVerifier(address(v[i])).verifyingKeyHash();
            }
            vm.serializeBytes32(json, "verifyingKeyHashes", keys);
        }
        vm.serializeBool(json, "trustedSettlement", mock);
        vm.writeJson(vm.serializeAddress(json, "rollup", address(rollup)), c.out);
        console2.log(mock ? "ZkVotingRollupV2 (believes every proof)" : "ZkVotingRollupV2", address(rollup), l2Id);
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }
}
