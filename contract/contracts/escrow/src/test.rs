#![cfg(test)]
use super::*;
use soroban_sdk::{testutils::Address as _, token, Address, Env};

fn setup<'a>() -> (Env, Address, Address, Address, EscrowContractClient<'a>) {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(EscrowContract, ());
    let client = EscrowContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin);
    let token = sac.address();
    let sender = Address::generate(&env);
    let receiver = Address::generate(&env);
    token::StellarAssetClient::new(&env, &token).mint(&sender, &10_000);
    (env, sender, receiver, token, client)
}

#[test]
fn create_deposit_release() {
    let (env, sender, receiver, token, client) = setup();
    let now = env.ledger().timestamp();
    let id = client.create_escrow(&sender, &receiver, &token, &1_000, &(now + 100));
    assert_eq!(id, 0);
    assert_eq!(client.status(&id), Status::Created);
    client.deposit(&id);
    assert_eq!(client.status(&id), Status::Locked);
    let tc = token::Client::new(&env, &token);
    assert_eq!(tc.balance(&client.address), 1_000);
    client.release(&id);
    assert_eq!(client.status(&id), Status::Released);
    assert_eq!(tc.balance(&receiver), 1_000);
    assert_eq!(tc.balance(&client.address), 0);
}

#[test]
fn deposit_then_refund() {
    let (env, sender, receiver, token, client) = setup();
    let id = client.create_escrow(
        &sender,
        &receiver,
        &token,
        &1_000,
        &(env.ledger().timestamp() + 100),
    );
    client.deposit(&id);
    client.refund(&id);
    let tc = token::Client::new(&env, &token);
    assert_eq!(client.status(&id), Status::Refunded);
    assert_eq!(tc.balance(&sender), 10_000);
    assert_eq!(tc.balance(&client.address), 0);
}

#[test]
fn cannot_deposit_twice() {
    let (env, sender, receiver, token, client) = setup();
    let id = client.create_escrow(
        &sender,
        &receiver,
        &token,
        &1_000,
        &(env.ledger().timestamp() + 100),
    );
    client.deposit(&id);
    assert_eq!(client.try_deposit(&id), Err(Ok(Error::AlreadyDeposited)));
}

#[test]
fn cannot_release_before_deposit() {
    let (env, sender, receiver, token, client) = setup();
    let id = client.create_escrow(
        &sender,
        &receiver,
        &token,
        &1_000,
        &(env.ledger().timestamp() + 100),
    );
    assert_eq!(client.try_release(&id), Err(Ok(Error::NotLocked)));
}

#[test]
fn rejects_zero_amount_and_self_escrow() {
    let (env, sender, receiver, token, client) = setup();
    let deadline = env.ledger().timestamp() + 100;
    assert_eq!(
        client.try_create_escrow(&sender, &receiver, &token, &0, &deadline),
        Err(Ok(Error::ZeroAmount))
    );
    assert_eq!(
        client.try_create_escrow(&sender, &sender, &token, &100, &deadline),
        Err(Ok(Error::SameParty))
    );
}

#[test]
fn escrows_are_independent() {
    let (env, sender, receiver, token, client) = setup();
    let deadline = env.ledger().timestamp() + 100;
    let a = client.create_escrow(&sender, &receiver, &token, &100, &deadline);
    let b = client.create_escrow(&sender, &receiver, &token, &200, &deadline);
    assert_ne!(a, b);
    client.deposit(&a);
    assert_eq!(client.status(&a), Status::Locked);
    assert_eq!(client.status(&b), Status::Created);
    assert_eq!(client.escrow_count(), 2);
}

#[test]
fn atomic_create_and_deposit_returns_actual_id() {
    let (env, sender, receiver, token, client) = setup();
    let id = client.create_and_deposit(
        &sender,
        &receiver,
        &token,
        &500,
        &(env.ledger().timestamp() + 100),
    );
    assert_eq!(client.status(&id), Status::Locked);
    assert_eq!(
        token::Client::new(&env, &token).balance(&client.address),
        500
    );
}
