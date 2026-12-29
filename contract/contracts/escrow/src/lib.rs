#![no_std]
//! LynxX Escrow — multi-escrow registry.
//!
//! One deployed contract holds many independent escrows, each identified by a
//! `u64` id. Terms (sender, receiver, token, amount, time lock) are supplied at
//! creation time instead of at deploy time, so a single deployment serves every
//! user of the app.
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Env,
};

/// Bump storage entries when they are within this many ledgers of expiry.
const TTL_THRESHOLD: u32 = 100_000;
/// Extend storage entries to this many ledgers (~30 days at 5s/ledger).
const TTL_EXTEND_TO: u32 = 518_400;

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    Created,
    Locked,
    Released,
    Refunded,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Escrow {
    pub id: u64,
    pub sender: Address,
    pub receiver: Address,
    pub token: Address,
    pub amount: i128,
    pub time_lock: u64,
    pub status: Status,
    pub created_at: u64,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    NextId,
    Escrow(u64),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    ZeroAmount = 1,
    SameParty = 2,
    NotFound = 3,
    AlreadyDeposited = 4,
    NotLocked = 5,
}

#[contractevent]
#[derive(Clone)]
pub struct EscrowCreated {
    #[topic]
    pub id: u64,
    pub sender: Address,
    pub receiver: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone)]
pub struct Deposited {
    #[topic]
    pub id: u64,
    pub from: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone)]
pub struct ReleasedEvent {
    #[topic]
    pub id: u64,
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone)]
pub struct RefundedEvent {
    #[topic]
    pub id: u64,
    pub to: Address,
    pub amount: i128,
}

#[contract]
pub struct EscrowContract;

#[contractimpl]
impl EscrowContract {
    pub fn __constructor(env: Env) {
        env.storage().instance().set(&DataKey::NextId, &0u64);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    /// Create a new escrow. Terms are fixed here; funds move on `deposit`.
    pub fn create_escrow(
        env: Env,
        sender: Address,
        receiver: Address,
        token: Address,
        amount: i128,
        time_lock: u64,
    ) -> Result<u64, Error> {
        sender.require_auth();

        if amount <= 0 {
            return Err(Error::ZeroAmount);
        }
        if sender == receiver {
            return Err(Error::SameParty);
        }

        let mut next_id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap_or(0);
        let id = next_id;
        next_id += 1;
        env.storage().instance().set(&DataKey::NextId, &next_id);

        let escrow = Escrow {
            id,
            sender: sender.clone(),
            receiver: receiver.clone(),
            token,
            amount,
            time_lock,
            status: Status::Created,
            created_at: env.ledger().timestamp(),
        };

        let key = DataKey::Escrow(id);
        env.storage().persistent().set(&key, &escrow);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);

        EscrowCreated {
            id,
            sender,
            receiver,
            amount,
        }
        .publish(&env);

        Ok(id)
    }

    /// Create and fund an escrow atomically in one Soroban invocation.
    pub fn create_and_deposit(
        env: Env,
        sender: Address,
        receiver: Address,
        token: Address,
        amount: i128,
        time_lock: u64,
    ) -> Result<u64, Error> {
        let id = Self::create_escrow(env.clone(), sender, receiver, token, amount, time_lock)?;
        Self::deposit(env, id)?;
        Ok(id)
    }

    /// Transfer the escrowed amount from the sender into the contract.
    pub fn deposit(env: Env, id: u64) -> Result<Status, Error> {
        let key = DataKey::Escrow(id);
        let mut escrow: Escrow = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::NotFound)?;

        if escrow.status != Status::Created {
            return Err(Error::AlreadyDeposited);
        }

        escrow.sender.require_auth();

        token::Client::new(&env, &escrow.token).transfer(
            &escrow.sender,
            env.current_contract_address(),
            &escrow.amount,
        );

        escrow.status = Status::Locked;
        env.storage().persistent().set(&key, &escrow);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);

        Deposited {
            id,
            from: escrow.sender.clone(),
            amount: escrow.amount,
        }
        .publish(&env);

        Ok(Status::Locked)
    }

    /// Release escrowed funds to the receiver. Before the time lock expires the
    /// sender must authorize; after it expires anyone may trigger the release.
    pub fn release(env: Env, id: u64) -> Result<Status, Error> {
        let key = DataKey::Escrow(id);
        let mut escrow: Escrow = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::NotFound)?;

        if escrow.status != Status::Locked {
            return Err(Error::NotLocked);
        }

        let now = env.ledger().timestamp();
        let needs_sender_auth = escrow.time_lock == 0 || now < escrow.time_lock;
        if needs_sender_auth {
            escrow.sender.require_auth();
        }

        token::Client::new(&env, &escrow.token).transfer(
            &env.current_contract_address(),
            &escrow.receiver,
            &escrow.amount,
        );

        escrow.status = Status::Released;
        env.storage().persistent().set(&key, &escrow);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);

        ReleasedEvent {
            id,
            to: escrow.receiver.clone(),
            amount: escrow.amount,
        }
        .publish(&env);

        Ok(Status::Released)
    }

    /// Reclaim escrowed funds back to the sender before release.
    pub fn refund(env: Env, id: u64) -> Result<Status, Error> {
        let key = DataKey::Escrow(id);
        let mut escrow: Escrow = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::NotFound)?;

        if escrow.status != Status::Locked {
            return Err(Error::NotLocked);
        }

        escrow.sender.require_auth();

        token::Client::new(&env, &escrow.token).transfer(
            &env.current_contract_address(),
            &escrow.sender,
            &escrow.amount,
        );

        escrow.status = Status::Refunded;
        env.storage().persistent().set(&key, &escrow);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);

        RefundedEvent {
            id,
            to: escrow.sender.clone(),
            amount: escrow.amount,
        }
        .publish(&env);

        Ok(Status::Refunded)
    }

    // ── read-only views ──
    pub fn get_escrow(env: Env, id: u64) -> Option<Escrow> {
        env.storage().persistent().get(&DataKey::Escrow(id))
    }
    pub fn escrow_count(env: Env) -> u64 {
        env.storage().instance().get(&DataKey::NextId).unwrap_or(0)
    }
    pub fn status(env: Env, id: u64) -> Status {
        let escrow: Escrow = env
            .storage()
            .persistent()
            .get(&DataKey::Escrow(id))
            .unwrap();
        escrow.status
    }
}

mod test;
