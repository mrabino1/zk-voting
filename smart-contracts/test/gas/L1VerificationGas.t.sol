// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {Test, console2} from "forge-std/Test.sol";

/// @notice Gas probes for choosing the L1 batch verifier after the BN254 advisory
///         (docs/audit/2026-12-06-bn254-advisory.md, docs/proposals/L1-PROOF-VERIFICATION.md).
///         They measure the building blocks, not a full verifier:
///         - a direct FRI verifier: Keccak Merkle compressions, Keccak over leaf bytes, and
///           Goldilocks quadratic-extension multiply-adds;
///         - a BLS12-381 Groth16 verifier: EIP-2537 pairing checks and a G1 MSM.
///         Each figure includes its loop's overhead, so it is a slight overestimate.
///
///         The BLS12-381 probes need the Prague precompiles; the project builds for Cancun, so
///         they skip there. Run them with:
///         forge test --match-path "test/gas/*" --evm-version prague -vv
contract L1VerificationGasTest is Test {
    uint256 internal constant GOLDILOCKS = 0xffffffff00000001;

    // EIP-2537 encodings: each Fp element is 64 bytes (16 zero bytes, then 48).
    bytes internal constant G1 =
        hex"0000000000000000000000000000000017f1d3a73197d7942695638c4fa9ac0fc3688c4f9774b905a14e3a3f171bac586c55e83ff97a1aeffb3af00adb22c6bb0000000000000000000000000000000008b3f481e3aaa0f1a09e30ed741d8ae4fcf5e095d5d00af600db18cb2c04b3edd03cc744a2888ae40caa232946c5e7e1";
    bytes internal constant NEG_G1 =
        hex"0000000000000000000000000000000017f1d3a73197d7942695638c4fa9ac0fc3688c4f9774b905a14e3a3f171bac586c55e83ff97a1aeffb3af00adb22c6bb00000000000000000000000000000000114d1d6855d545a8aa7d76c8cf2e21f267816aef1db507c96655b9d5caac42364e6f38ba0ecb751bad54dcd6b939c2ca";
    bytes internal constant G2 =
        hex"00000000000000000000000000000000024aa2b2f08f0a91260805272dc51051c6e47ad4fa403b02b4510b647ae3d1770bac0326a805bbefd48056c8c121bdb80000000000000000000000000000000013e02b6052719f607dacd3a088274f65596bd0d09920b61ab5da61bbdc7f5049334cf11213945d57e5ac7d055d042b7e000000000000000000000000000000000ce5d527727d6e118cc9cdc6da2e351aadfd9baa8cbdd3a76d429a695160d12c923ac9cc3baca289e193548608b82801000000000000000000000000000000000606c4a02ea734cc32acd2b02bc28b99cb3e287e85a763af267492ab572e99ab3f370d275cec1da1aaa9075ff05f79be";

    address internal constant BLS12_G1MSM = address(0x0c);
    address internal constant BLS12_PAIRING_CHECK = address(0x0f);

    // ── Direct FRI verifier building blocks ──────────────────────────────────────────────

    /// One Merkle compression: keccak256(left ‖ right), order chosen by the index bit.
    function test_gas_keccakMerkleCompression() public view {
        uint256 n = 4096;
        bytes32[] memory siblings = new bytes32[](n);
        for (uint256 i; i < n; ++i) {
            siblings[i] = keccak256(abi.encode(i));
        }
        bytes32 node = keccak256("leaf");
        uint256 index = 0x5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a;
        uint256 g = gasleft();
        assembly ("memory-safe") {
            let p := add(siblings, 0x20)
            for { let i := 0 } lt(i, n) { i := add(i, 1) } {
                let s := mload(add(p, shl(5, i)))
                switch and(shr(and(i, 0xff), index), 1)
                case 0 {
                    mstore(0x00, node)
                    mstore(0x20, s)
                }
                default {
                    mstore(0x00, s)
                    mstore(0x20, node)
                }
                node := keccak256(0x00, 0x40)
            }
        }
        g -= gasleft();
        assertTrue(node != bytes32(0));
        console2.log("keccak Merkle compression, gas each:", g / n);
    }

    /// Hashing an opened leaf: Keccak over its bytes (a wires leaf is 135 elements, 1080 bytes).
    function test_gas_keccakLeafBytes() public view {
        uint256 reps = 64;
        bytes memory leaf = new bytes(1080);
        for (uint256 i; i < leaf.length; ++i) {
            leaf[i] = bytes1(uint8(i * 7 + 1));
        }
        bytes32 acc;
        uint256 g = gasleft();
        for (uint256 r; r < reps; ++r) {
            assembly ("memory-safe") {
                mstore(add(leaf, 0x20), r)
                acc := xor(acc, keccak256(add(leaf, 0x20), mload(leaf)))
            }
        }
        g -= gasleft();
        assertTrue(acc != bytes32(0));
        console2.log("keccak leaf hash, gas per 1080-byte leaf:", g / reps);
        console2.log("keccak leaf hash, milligas per byte:", (g * 1000) / (reps * 1080));
    }

    /// Goldilocks quadratic extension (x^2 = 7): c += a * b. The FRI verifier does one per opened
    /// value (combining openings) and per interpolation step.
    function test_gas_goldilocksExtMulAdd() public view {
        uint256 n = 20_000;
        uint256 p = GOLDILOCKS;
        uint256 c0;
        uint256 c1;
        uint256 g = gasleft();
        assembly ("memory-safe") {
            let a0 := 0x1234567
            let a1 := 0x7654321
            for { let i := 0 } lt(i, n) { i := add(i, 1) } {
                let b0 := addmod(i, 3, p)
                let b1 := addmod(i, 5, p)
                // (a0 + a1 x)(b0 + b1 x) = a0 b0 + 7 a1 b1 + (a0 b1 + a1 b0) x
                c0 := addmod(c0, addmod(mulmod(a0, b0, p), mulmod(7, mulmod(a1, b1, p), p), p), p)
                c1 := addmod(c1, addmod(mulmod(a0, b1, p), mulmod(a1, b0, p), p), p)
                a0 := c1
                a1 := c0
            }
        }
        g -= gasleft();
        assertTrue(c0 != 0 || c1 != 0);
        console2.log("Goldilocks ext mul-add, gas each:", g / n);
    }

    // ── BLS12-381 Groth16 (EIP-2537) ────────────────────────────────────────────────────

    function _hasBls() internal view returns (bool ok) {
        (bool success, bytes memory out) = BLS12_PAIRING_CHECK.staticcall(bytes.concat(G1, G2));
        ok = success && out.length == 32;
    }

    /// k pairs alternating e(G1, G2) and e(-G1, G2); the product is 1, so the check passes.
    function _pairingInput(uint256 k) internal pure returns (bytes memory input) {
        for (uint256 i; i < k; ++i) {
            input = bytes.concat(input, i % 2 == 0 ? G1 : NEG_G1, G2);
        }
    }

    function _pairing(uint256 k) internal view returns (uint256 gasUsed) {
        bytes memory input = _pairingInput(k);
        uint256 g = gasleft();
        (bool ok, bytes memory out) = BLS12_PAIRING_CHECK.staticcall(input);
        gasUsed = g - gasleft();
        assertTrue(ok);
        assertEq(abi.decode(out, (uint256)), 1, "pairing product should be 1");
    }

    function _g1msm(uint256 k) internal view returns (uint256 gasUsed) {
        bytes memory input;
        for (uint256 i; i < k; ++i) {
            input = bytes.concat(input, G1, bytes32(uint256(0xdeadbeef + i)));
        }
        uint256 g = gasleft();
        (bool ok, bytes memory out) = BLS12_G1MSM.staticcall(input);
        gasUsed = g - gasleft();
        assertTrue(ok);
        assertEq(out.length, 128);
    }

    /// The precompile work of a one-public-input Groth16 check: vk_x = IC0 + x·IC1 (an MSM of
    /// size 1, then an add folded into it here as size 2) and a 4-pair pairing check. gnark's
    /// BSB22 commitment adds a second MSM term and a 2-pair proof-of-knowledge check.
    function test_gas_bls12381Groth16Precompiles() public {
        if (!_hasBls()) {
            console2.log("BLS12-381 precompiles absent (run with --evm-version prague); skipped");
            vm.skip(true);
            return;
        }
        uint256 pair4 = _pairing(4);
        uint256 pair2 = _pairing(2);
        uint256 msm2 = _g1msm(2);
        uint256 msm3 = _g1msm(3);
        console2.log("BLS12-381 pairing check, 4 pairs:", pair4);
        console2.log("BLS12-381 pairing check, 2 pairs:", pair2);
        console2.log("BLS12-381 G1 MSM, 2 terms:", msm2);
        console2.log("BLS12-381 G1 MSM, 3 terms:", msm3);
        console2.log("Groth16, plain (MSM 2 + 4 pairs):", msm2 + pair4);
        console2.log("Groth16 + BSB22 (MSM 3 + 4 pairs + 2 pairs):", msm3 + pair4 + pair2);
    }
}
