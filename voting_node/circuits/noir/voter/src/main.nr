// NOT FOR PROFIT - civic public good, not a commercial product.
//
// Voter proof for a civic ballot on the ZK-Voting rollup (step 1 of
// docs/proposals/batch-validity-circuit.md). The voter makes it in the browser; the batch
// circuit verifies it recursively, so the operator never learns which roll entry cast which
// nullifier.
//
// Public:  chain_id, rollup, election_id, eligible_root, nullifier, ballot_commitment,
//          joint_key (x, y), option_count.
// Private: trapdoor, nullifier_secret, the roll path, the choice, per-option randomness.
//
// Proves:
//   1. leaf = Poseidon(trapdoor, nullifier_secret) is in the depth-20 roll under eligible_root
//      (RollTree in l2/rollup/trees.mjs; a disqualified leaf is 0, so it has no path).
//   2. nullifier = Poseidon(nullifier_secret, election_id)        (ballot-crypto.js nullifierOf)
//   3. for each option i < option_count: c1 = r_i*G, c2 = m_i*G + r_i*PK on Baby Jubjub,
//      with m one-hot (exactly one 1, at `choice`).
//   4. ballot_commitment = fold(c1x0, c1y0, c2x0, c2y0, ...) over those options
//      (ballot-crypto.js ballotCommitment, StateTree.fold).
// chain_id and rollup are public only to bind the proof to one deployment.

mod babyjub;
mod vectors;

use babyjub::{Point, add, mul, on_curve, generator};
use poseidon::poseidon::bn254::hash_2;

pub global ROLL_DEPTH: u32 = 20;
pub global MAX_OPTIONS: u32 = 8;

fn main(
    chain_id: pub Field,
    rollup: pub Field,
    election_id: pub Field,
    eligible_root: pub Field,
    nullifier: pub Field,
    ballot_commitment: pub Field,
    joint_key_x: pub Field,
    joint_key_y: pub Field,
    option_count: pub u32,
    trapdoor: Field,
    nullifier_secret: Field,
    roll_index: Field,
    roll_siblings: [Field; ROLL_DEPTH],
    choice: u32,
    randomness: [Field; MAX_OPTIONS],
) {
    let _ = (chain_id, rollup);
    let commitments = ballot(
        election_id,
        eligible_root,
        nullifier,
        Point { x: joint_key_x, y: joint_key_y },
        option_count,
        trapdoor,
        nullifier_secret,
        roll_index,
        roll_siblings,
        choice,
        randomness,
    );
    assert(commitments == ballot_commitment, "ballot commitment mismatch");
}

/// Checks 1-3 and returns the ballot commitment (check 4 is the caller's equality).
pub fn ballot(
    election_id: Field,
    eligible_root: Field,
    nullifier: Field,
    joint_key: Point,
    option_count: u32,
    trapdoor: Field,
    nullifier_secret: Field,
    roll_index: Field,
    roll_siblings: [Field; ROLL_DEPTH],
    choice: u32,
    randomness: [Field; MAX_OPTIONS],
) -> Field {
    // 1. Roll membership.
    let leaf = hash_2([trapdoor, nullifier_secret]);
    assert(leaf != 0, "empty leaf");
    assert(roll_root(leaf, roll_index, roll_siblings) == eligible_root, "not in the roll");

    // 2. Nullifier.
    assert(hash_2([nullifier_secret, election_id]) == nullifier, "nullifier mismatch");

    // 3. One-hot exponential ElGamal, and 4. the commitment fold.
    assert((option_count >= 2) & (option_count <= MAX_OPTIONS), "option count out of range");
    assert(choice < option_count, "choice out of range");
    assert(on_curve(joint_key), "joint key not on curve");
    let g = generator();
    let mut acc: Field = 0;
    for i in 0..MAX_OPTIONS {
        if i < option_count {
            let r = randomness[i];
            let c1 = mul(g, r);
            let shared = mul(joint_key, r);
            let c2 = if i == choice { add(shared, g) } else { shared };
            if i == 0 {
                acc = c1.x;
            } else {
                acc = hash_2([acc, c1.x]);
            }
            acc = hash_2([acc, c1.y]);
            acc = hash_2([acc, c2.x]);
            acc = hash_2([acc, c2.y]);
        }
    }
    acc
}

/// Root of the sparse roll tree: bit i of the index picks the side at level i, from the leaves.
pub fn roll_root(leaf: Field, index: Field, siblings: [Field; ROLL_DEPTH]) -> Field {
    let bits: [u1; ROLL_DEPTH] = index.to_le_bits();
    let mut h = leaf;
    for i in 0..ROLL_DEPTH {
        h = if bits[i] == 1 {
            hash_2([siblings[i], h])
        } else {
            hash_2([h, siblings[i]])
        };
    }
    h
}

// ------------------------------------------------------------------------------- tests
// Vectors come from scripts/voter-vectors.mjs (ballot-crypto.js and the operator's RollTree).

#[test]
fn accepts_a_valid_ballot_three_options() {
    let v = vectors::three_options();
    main(v.chain_id, v.rollup, v.election_id, v.eligible_root, v.nullifier, v.ballot_commitment,
        v.joint_key_x, v.joint_key_y, v.option_count, v.trapdoor, v.nullifier_secret, v.roll_index,
        v.roll_siblings, v.choice, v.randomness);
}

#[test]
fn accepts_a_valid_ballot_eight_options_last_choice() {
    let v = vectors::eight_options();
    main(v.chain_id, v.rollup, v.election_id, v.eligible_root, v.nullifier, v.ballot_commitment,
        v.joint_key_x, v.joint_key_y, v.option_count, v.trapdoor, v.nullifier_secret, v.roll_index,
        v.roll_siblings, v.choice, v.randomness);
}

#[test(should_fail_with = "not in the roll")]
fn refuses_a_voter_outside_the_roll() {
    let v = vectors::three_options();
    main(v.chain_id, v.rollup, v.election_id, v.eligible_root, v.nullifier, v.ballot_commitment,
        v.joint_key_x, v.joint_key_y, v.option_count, v.trapdoor + 1, v.nullifier_secret,
        v.roll_index, v.roll_siblings, v.choice, v.randomness);
}

#[test(should_fail_with = "not in the roll")]
fn refuses_a_wrong_roll_index() {
    let v = vectors::three_options();
    main(v.chain_id, v.rollup, v.election_id, v.eligible_root, v.nullifier, v.ballot_commitment,
        v.joint_key_x, v.joint_key_y, v.option_count, v.trapdoor, v.nullifier_secret,
        v.roll_index + 1, v.roll_siblings, v.choice, v.randomness);
}

#[test(should_fail_with = "nullifier mismatch")]
fn refuses_a_nullifier_for_another_election() {
    let v = vectors::three_options();
    main(v.chain_id, v.rollup, v.election_id + 1, v.eligible_root, v.nullifier,
        v.ballot_commitment, v.joint_key_x, v.joint_key_y, v.option_count, v.trapdoor,
        v.nullifier_secret, v.roll_index, v.roll_siblings, v.choice, v.randomness);
}

#[test(should_fail_with = "ballot commitment mismatch")]
fn refuses_a_different_choice_under_the_same_commitment() {
    let v = vectors::three_options();
    main(v.chain_id, v.rollup, v.election_id, v.eligible_root, v.nullifier, v.ballot_commitment,
        v.joint_key_x, v.joint_key_y, v.option_count, v.trapdoor, v.nullifier_secret, v.roll_index,
        v.roll_siblings, (v.choice + 1) % v.option_count, v.randomness);
}

#[test(should_fail_with = "ballot commitment mismatch")]
fn refuses_other_randomness_under_the_same_commitment() {
    let v = vectors::three_options();
    let mut r = v.randomness;
    r[0] = r[0] + 1;
    main(v.chain_id, v.rollup, v.election_id, v.eligible_root, v.nullifier, v.ballot_commitment,
        v.joint_key_x, v.joint_key_y, v.option_count, v.trapdoor, v.nullifier_secret, v.roll_index,
        v.roll_siblings, v.choice, r);
}

#[test(should_fail_with = "choice out of range")]
fn refuses_a_choice_past_the_options() {
    let v = vectors::three_options();
    main(v.chain_id, v.rollup, v.election_id, v.eligible_root, v.nullifier, v.ballot_commitment,
        v.joint_key_x, v.joint_key_y, v.option_count, v.trapdoor, v.nullifier_secret, v.roll_index,
        v.roll_siblings, v.option_count, v.randomness);
}

#[test(should_fail_with = "option count out of range")]
fn refuses_a_single_option_election() {
    let v = vectors::three_options();
    main(v.chain_id, v.rollup, v.election_id, v.eligible_root, v.nullifier, v.ballot_commitment,
        v.joint_key_x, v.joint_key_y, 1, v.trapdoor, v.nullifier_secret, v.roll_index,
        v.roll_siblings, 0, v.randomness);
}

#[test(should_fail_with = "joint key not on curve")]
fn refuses_a_joint_key_off_the_curve() {
    let v = vectors::three_options();
    main(v.chain_id, v.rollup, v.election_id, v.eligible_root, v.nullifier, v.ballot_commitment,
        v.joint_key_x, v.joint_key_y + 1, v.option_count, v.trapdoor, v.nullifier_secret,
        v.roll_index, v.roll_siblings, v.choice, v.randomness);
}
