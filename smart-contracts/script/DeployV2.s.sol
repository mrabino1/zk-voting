// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {Script, console2} from "forge-std/Script.sol";

import {IBatchVerifier} from "../src/interfaces/IBatchVerifier.sol";
import {ZkVotingRollupV2} from "../src/v2/ZkVotingRollupV2.sol";
import {MockBatchVerifier} from "../src/verifiers/MockBatchVerifier.sol";
import {FriBatchVerifier} from "../src/verifiers/fri/FriBatchVerifier.sol";
import {FriForcedBallotVerifier} from "../src/verifiers/fri/FriForcedBallotVerifier.sol";

/// @notice Deploy the v2 rollup (docs/proposals/ROLLUP-V2.md, step 4): `ZkVotingRollupV2` with
///         `FriBatchVerifier` for batches and `FriForcedBallotVerifier` for forced ballots. Both
///         check the prover's Keccak last layer directly with FRI (no ceremony, no BN254); their
///         verifying keys are compiled in from voting_node/prover (`l1_fixture`).
///         `GoldilocksPoseidon` and `ForcedBallotClaim` are internal libraries, inlined.
///
///         Local chain (31337), uses Anvil account 0 unless PRIVATE_KEY is set:
///           forge script script/DeployV2.s.sol --rpc-url http://127.0.0.1:8545 --broadcast
///
///         Sepolia (11155111) or Hoodi (560048):
///           GOVERNOR=0x… OPERATOR=0x… [CLERK=0x…] \
///           forge script script/DeployV2.s.sol --rpc-url $RPC --private-key $KEY --broadcast --slow
///
///         Settings (environment):
///           GOVERNOR         governor (default on 31337: the deployer; required elsewhere)
///           OPERATOR         L2 operator (default on 31337: the deployer)
///           CLERK            optional clerk (creates elections and keeps rolls)
///           VERIFIER         "fri" (default) or "mock". "mock" settles without a validity
///                            proof (`MockBatchVerifier`); the contract accepts it only on
///                            31337, Sepolia and Hoodi. Trusted settlement, never binding.
///           DEPLOYMENT_OUT   where to write the record (default `deployments/local.json` on
///                            31337, `deployments/<chainId>.json` elsewhere)
///
///         When GOVERNOR is the broadcasting account it also registers OPERATOR and CLERK;
///         otherwise the governor does that afterwards (`setOperator`, `setClerk`).
///
///         Not on mainnet: the v2 contracts are not audited and the guardian ceremony and the
///         TALLY proof (ROLLUP-V2 §4) are not built, so no v2 election can publish a result yet.
contract DeployV2 is Script {
    error TestChainsOnly(uint256 chainId);
    error UnknownVerifier(string verifier);

    uint256 internal constant ANVIL_KEY_0 = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;

    struct Deployed {
        ZkVotingRollupV2 rollup;
        IBatchVerifier batchVerifier;
        IBatchVerifier forcedBallotVerifier;
        address governor;
        address operator;
        address clerk;
        bool mock;
        bool setUp;
        uint256 deployBlock;
    }

    /// @notice Chains this script deploys to: the local chain and the two public testnets.
    function deployable(uint256 chainId) public pure returns (bool) {
        return chainId == 31337 || chainId == 11155111 || chainId == 560048;
    }

    /// @notice What `run` reads from the environment.
    struct Config {
        /// Broadcasting key on 31337; 0 elsewhere (forge's --private-key or --account).
        uint256 key;
        address governor;
        address operator;
        address clerk;
        string verifier;
        string out;
    }

    function run() external returns (ZkVotingRollupV2) {
        Config memory c;
        c.verifier = vm.envOr("VERIFIER", string("fri"));
        c.out = vm.envOr(
            "DEPLOYMENT_OUT",
            block.chainid == 31337
                ? string("deployments/local.json")
                : string.concat("deployments/", vm.toString(block.chainid), ".json")
        );
        if (block.chainid == 31337) {
            c.key = vm.envOr("PRIVATE_KEY", ANVIL_KEY_0);
            address deployer = vm.addr(c.key);
            c.governor = vm.envOr("GOVERNOR", deployer);
            c.operator = vm.envOr("OPERATOR", deployer);
            c.clerk = vm.envOr("CLERK", deployer);
        } else {
            c.governor = vm.envAddress("GOVERNOR");
            c.operator = vm.envAddress("OPERATOR");
            c.clerk = vm.envOr("CLERK", address(0));
        }
        return deploy(c);
    }

    function deploy(Config memory c) public returns (ZkVotingRollupV2) {
        if (!deployable(block.chainid)) revert TestChainsOnly(block.chainid);
        bool mock = _eq(c.verifier, "mock");
        if (!mock && !_eq(c.verifier, "fri")) revert UnknownVerifier(c.verifier);

        Deployed memory d;
        d.mock = mock;
        d.deployBlock = block.number;
        d.governor = c.governor;
        d.operator = c.operator;
        d.clerk = c.clerk;
        if (c.key != 0) {
            vm.startBroadcast(c.key);
            d.setUp = d.governor == vm.addr(c.key);
        } else {
            vm.startBroadcast();
            d.setUp = d.governor == msg.sender;
        }
        _deploy(d);
        vm.stopBroadcast();

        _record(d, c.out);
        console2.log(
            d.mock ? "ZkVotingRollupV2 (TRUSTED settlement, mock verifiers)" : "ZkVotingRollupV2", address(d.rollup)
        );
        return d.rollup;
    }

    function _deploy(Deployed memory d) internal {
        if (d.mock) {
            MockBatchVerifier m = new MockBatchVerifier();
            d.batchVerifier = m;
            d.forcedBallotVerifier = m;
        } else {
            d.batchVerifier = new FriBatchVerifier();
            d.forcedBallotVerifier = new FriForcedBallotVerifier();
        }
        d.rollup = new ZkVotingRollupV2(d.governor, d.batchVerifier, d.forcedBallotVerifier);
        if (d.setUp) {
            d.rollup.setOperator(d.operator, true);
            if (d.clerk != address(0)) d.rollup.setClerk(d.clerk, true);
        }
    }

    /// @dev The record the node and the L2 operator read (`ROLLUP_DEPLOYMENT_FILE`,
    ///      packages/chain-client `readDeployment`). `rollupVersion` 2 routes them to v2.
    function _record(Deployed memory d, string memory file) internal {
        string memory json = "deployment";
        vm.serializeUint(json, "chainId", block.chainid);
        vm.serializeUint(json, "rollupVersion", 2);
        vm.serializeUint(json, "deployBlock", d.deployBlock);
        vm.serializeBool(json, "trustedSettlement", d.mock);
        vm.serializeAddress(json, "batchVerifier", address(d.batchVerifier));
        vm.serializeAddress(json, "forcedBallotVerifier", address(d.forcedBallotVerifier));
        if (!d.mock) {
            vm.serializeBytes32(json, "verifyingKeyHash", FriBatchVerifier(address(d.batchVerifier)).verifyingKeyHash());
            vm.serializeBytes32(
                json,
                "forcedVerifyingKeyHash",
                FriForcedBallotVerifier(address(d.forcedBallotVerifier)).verifyingKeyHash()
            );
        }
        vm.serializeBytes32(json, "emptyStateRoot", d.rollup.EMPTY_STATE_ROOT());
        vm.serializeAddress(json, "governor", d.governor);
        vm.serializeAddress(json, "operator", d.operator);
        if (d.clerk != address(0)) vm.serializeAddress(json, "clerk", d.clerk);
        string memory out = vm.serializeAddress(json, "rollup", address(d.rollup));
        vm.writeJson(out, file);
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }
}
