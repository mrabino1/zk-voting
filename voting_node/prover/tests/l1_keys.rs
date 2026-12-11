//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! The verifying keys L1 holds (`FriBatchVerifierConstants.sol`) must be the ones the current
//! circuits produce. A circuit change without `cargo run --release --bin l1_fixture` leaves
//! L1 verifying an old circuit; this test (or `l1_fixture --check`) catches it. Slow (it builds
//! every circuit of the default shape, about 75 s), so it runs with `--include-ignored`.

use zk_voting_prover::keccak_wrap::solidity_constants;
use zk_voting_prover::pipeline::{Pipeline, Shape};

const CONSTANTS: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../smart-contracts/src/verifiers/fri/FriBatchVerifierConstants.sol"
);

#[test]
#[ignore = "slow (builds the default pipeline): cargo test --release -- --include-ignored"]
fn the_committed_verifying_keys_match_the_circuits() {
    let p = Pipeline::build(Shape::DEFAULT, &|_| {});
    let expected = solidity_constants(&p.wrap, &p.forced.wrap).unwrap();
    let committed = std::fs::read_to_string(CONSTANTS).unwrap();
    assert!(
        committed == expected,
        "FriBatchVerifierConstants.sol is stale: run `cargo run --release --bin l1_fixture` and commit the new fixtures"
    );
}
