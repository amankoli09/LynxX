#![no_std]
//! Factory Contract for LynxX campaigns — deploys new fund instances.
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, Address, BytesN, Env, IntoVal, Val, Vec,
};

const TTL_THRESHOLD: u32 = 100_000;
const TTL_EXTEND_TO: u32 = 518_400;

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    WasmHash,
    Count,
    Campaign(u32),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    ZeroGoal = 1,
    DeadlineInPast = 2,
    EmptyMilestones = 3,
}

#[contract]
pub struct FactoryContract;

#[contractimpl]
impl FactoryContract {
    pub fn __constructor(env: Env, wasm_hash: BytesN<32>) {
        let s = env.storage().instance();
        s.set(&DataKey::WasmHash, &wasm_hash);
        s.set(&DataKey::Count, &0u32);
        s.extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    pub fn create_campaign(
        env: Env,
        owner: Address,
        token: Address,
        goal: i128,
        deadline: u64,
        milestones: Vec<i128>,
    ) -> Result<Address, Error> {
        owner.require_auth();
        if goal <= 0 {
            return Err(Error::ZeroGoal);
        }
        if deadline <= env.ledger().timestamp() {
            return Err(Error::DeadlineInPast);
        }
        if milestones.is_empty() {
            return Err(Error::EmptyMilestones);
        }
        let s = env.storage().instance();
        let wasm_hash: BytesN<32> = s.get(&DataKey::WasmHash).unwrap();
        let index: u32 = s.get(&DataKey::Count).unwrap();
        let count = index + 1;
        s.set(&DataKey::Count, &count);
        let mut salt_bytes = [0u8; 32];
        salt_bytes[28..32].copy_from_slice(&count.to_be_bytes());
        let salt = BytesN::from_array(&env, &salt_bytes);
        let init_args: Vec<Val> = (owner, token, goal, deadline, milestones).into_val(&env);
        let deployed = env
            .deployer()
            .with_current_contract(salt)
            .deploy_v2(wasm_hash, init_args);
        let key = DataKey::Campaign(index);
        env.storage().persistent().set(&key, &deployed);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        s.extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(deployed)
    }

    pub fn campaign_count(env: Env) -> u32 {
        env.storage().instance().get(&DataKey::Count).unwrap_or(0)
    }
    pub fn get_campaign(env: Env, index: u32) -> Option<Address> {
        env.storage().persistent().get(&DataKey::Campaign(index))
    }
    pub fn get_campaigns(env: Env, start: u32, limit: u32) -> Vec<Address> {
        let count: u32 = env.storage().instance().get(&DataKey::Count).unwrap_or(0);
        let end = core::cmp::min(start.saturating_add(limit), count);
        let mut out = Vec::new(&env);
        let mut i = start;
        while i < end {
            if let Some(addr) = env.storage().persistent().get(&DataKey::Campaign(i)) {
                out.push_back(addr);
            }
            i += 1;
        }
        out
    }
    pub fn all_campaigns(env: Env) -> Vec<Address> {
        let count: u32 = env.storage().instance().get(&DataKey::Count).unwrap_or(0);
        Self::get_campaigns(env, 0, count)
    }
}
mod test;
