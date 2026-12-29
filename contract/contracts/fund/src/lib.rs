#![no_std]
//! StellarFund — on-chain crowdfunding campaign.
use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype, token,
    Address, Env, Vec,
};

const TTL_THRESHOLD: u32 = 100_000;
const TTL_EXTEND_TO: u32 = 518_400;

#[contractclient(name = "BadgeClient")]
pub trait Badge {
    fn award(env: Env, donor: Address, total: i128) -> u32;
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Owner,
    Token,
    Goal,
    Raised,
    Donors,
    Closed,
    Badge,
    Contribution(Address),
    Deadline,
    Milestones,
    AmountWithdrawn,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    ZeroAmount = 1,
    CampaignClosed = 2,
    NothingRaised = 3,
    CampaignExpired = 4,
    CampaignNotExpired = 5,
    NoContribution = 6,
    MilestoneNotReached = 7,
    InsufficientContractBalance = 8,
    GoalNotReached = 9,
}

#[contractevent]
#[derive(Clone)]
pub struct Donated {
    #[topic]
    pub from: Address,
    pub amount: i128,
    pub total: i128,
}

#[contractevent]
#[derive(Clone)]
pub struct Withdrawn {
    #[topic]
    pub owner: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone)]
pub struct Refunded {
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contract]
pub struct FundContract;

#[contractimpl]
impl FundContract {
    pub fn __constructor(
        env: Env,
        owner: Address,
        token: Address,
        goal: i128,
        deadline: u64,
        milestones: Vec<i128>,
    ) {
        let s = env.storage().instance();
        s.set(&DataKey::Owner, &owner);
        s.set(&DataKey::Token, &token);
        s.set(&DataKey::Goal, &goal);
        s.set(&DataKey::Raised, &0i128);
        s.set(&DataKey::Donors, &0u32);
        s.set(&DataKey::Closed, &false);
        s.set(&DataKey::Deadline, &deadline);
        s.set(&DataKey::Milestones, &milestones);
        s.set(&DataKey::AmountWithdrawn, &0i128);
        s.extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    pub fn donate(env: Env, from: Address, amount: i128) -> Result<i128, Error> {
        from.require_auth();

        if amount <= 0 {
            return Err(Error::ZeroAmount);
        }

        let s = env.storage().instance();

        let deadline: u64 = s.get(&DataKey::Deadline).unwrap();
        if env.ledger().timestamp() > deadline {
            return Err(Error::CampaignExpired);
        }

        let closed: bool = s.get(&DataKey::Closed).unwrap();
        if closed {
            return Err(Error::CampaignClosed);
        }

        let token: Address = s.get(&DataKey::Token).unwrap();
        token::Client::new(&env, &token).transfer(&from, env.current_contract_address(), &amount);

        let mut raised: i128 = s.get(&DataKey::Raised).unwrap();
        raised += amount;
        s.set(&DataKey::Raised, &raised);

        let key = DataKey::Contribution(from.clone());
        let prev: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        if prev == 0 {
            let donors: u32 = s.get(&DataKey::Donors).unwrap();
            s.set(&DataKey::Donors, &(donors + 1));
        }
        let donor_total = prev + amount;
        env.storage().persistent().set(&key, &donor_total);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);

        if let Some(badge) = s.get::<DataKey, Address>(&DataKey::Badge) {
            BadgeClient::new(&env, &badge).award(&from, &donor_total);
        }

        let goal: i128 = s.get(&DataKey::Goal).unwrap();
        if raised >= goal {
            s.set(&DataKey::Closed, &true);
        }

        s.extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);

        Donated {
            from,
            amount,
            total: raised,
        }
        .publish(&env);
        Ok(raised)
    }

    pub fn set_badge(env: Env, badge: Address) {
        let s = env.storage().instance();
        let owner: Address = s.get(&DataKey::Owner).unwrap();
        owner.require_auth();
        s.set(&DataKey::Badge, &badge);
        s.extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    /// Withdraw the amount unlocked by the highest milestone reached so far.
    /// If no milestones were configured, the whole goal is treated as one.
    pub fn withdraw_milestone(env: Env) -> Result<i128, Error> {
        let s = env.storage().instance();
        let owner: Address = s.get(&DataKey::Owner).unwrap();
        owner.require_auth();
        // Funds remain refundable until the campaign reaches its goal.
        if !s.get::<_, bool>(&DataKey::Closed).unwrap_or(false) {
            return Err(Error::GoalNotReached);
        }

        let raised: i128 = s.get(&DataKey::Raised).unwrap();
        let milestones: Vec<i128> = s.get(&DataKey::Milestones).unwrap();
        let amount_withdrawn: i128 = s.get(&DataKey::AmountWithdrawn).unwrap_or(0);

        let mut unlocked_amount: i128 = 0;
        if milestones.is_empty() {
            unlocked_amount = s.get(&DataKey::Goal).unwrap();
        } else {
            for m in milestones.iter() {
                if raised >= m && m > unlocked_amount {
                    unlocked_amount = m;
                }
            }
        }

        let withdrawable = unlocked_amount - amount_withdrawn;
        if withdrawable <= 0 {
            return Err(Error::MilestoneNotReached);
        }

        let token: Address = s.get(&DataKey::Token).unwrap();
        let client = token::Client::new(&env, &token);
        let balance = client.balance(&env.current_contract_address());
        if balance < withdrawable {
            return Err(Error::InsufficientContractBalance);
        }

        client.transfer(&env.current_contract_address(), &owner, &withdrawable);

        s.set(
            &DataKey::AmountWithdrawn,
            &(amount_withdrawn + withdrawable),
        );
        s.extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);

        Withdrawn {
            owner,
            amount: withdrawable,
        }
        .publish(&env);
        Ok(withdrawable)
    }

    /// Withdraw the entire remaining contract balance to the owner.
    pub fn withdraw(env: Env) -> Result<i128, Error> {
        let s = env.storage().instance();
        let owner: Address = s.get(&DataKey::Owner).unwrap();
        owner.require_auth();
        // Funds remain refundable until the campaign reaches its goal.
        if !s.get::<_, bool>(&DataKey::Closed).unwrap_or(false) {
            return Err(Error::GoalNotReached);
        }

        let token: Address = s.get(&DataKey::Token).unwrap();
        let client = token::Client::new(&env, &token);
        let balance = client.balance(&env.current_contract_address());
        if balance <= 0 {
            return Err(Error::NothingRaised);
        }

        client.transfer(&env.current_contract_address(), &owner, &balance);

        let amount_withdrawn: i128 = s.get(&DataKey::AmountWithdrawn).unwrap_or(0);
        s.set(&DataKey::AmountWithdrawn, &(amount_withdrawn + balance));
        s.extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);

        Withdrawn {
            owner,
            amount: balance,
        }
        .publish(&env);
        Ok(balance)
    }

    pub fn refund(env: Env, donor: Address) -> Result<i128, Error> {
        donor.require_auth();

        let s = env.storage().instance();

        let deadline: u64 = s.get(&DataKey::Deadline).unwrap();
        if env.ledger().timestamp() <= deadline {
            return Err(Error::CampaignNotExpired);
        }

        let closed: bool = s.get(&DataKey::Closed).unwrap();
        if closed {
            return Err(Error::CampaignClosed);
        }

        let key = DataKey::Contribution(donor.clone());
        let prev: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        if prev <= 0 {
            return Err(Error::NoContribution);
        }

        let token: Address = s.get(&DataKey::Token).unwrap();
        let client = token::Client::new(&env, &token);
        let balance = client.balance(&env.current_contract_address());
        if balance < prev {
            return Err(Error::InsufficientContractBalance);
        }

        env.storage().persistent().set(&key, &0i128);

        let mut raised: i128 = s.get(&DataKey::Raised).unwrap();
        raised -= prev;
        s.set(&DataKey::Raised, &raised);

        let donors: u32 = s.get(&DataKey::Donors).unwrap();
        if donors > 0 {
            s.set(&DataKey::Donors, &(donors - 1));
        }

        client.transfer(&env.current_contract_address(), &donor, &prev);
        s.extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);

        Refunded {
            to: donor,
            amount: prev,
        }
        .publish(&env);
        Ok(prev)
    }

    // ── read-only views ──
    pub fn goal(env: Env) -> i128 {
        env.storage().instance().get(&DataKey::Goal).unwrap()
    }
    pub fn raised(env: Env) -> i128 {
        env.storage().instance().get(&DataKey::Raised).unwrap()
    }
    pub fn donors(env: Env) -> u32 {
        env.storage().instance().get(&DataKey::Donors).unwrap()
    }
    pub fn owner(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Owner).unwrap()
    }
    pub fn token(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Token).unwrap()
    }
    pub fn is_closed(env: Env) -> bool {
        env.storage().instance().get(&DataKey::Closed).unwrap()
    }
    pub fn badge(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::Badge)
    }
    pub fn contribution(env: Env, who: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::Contribution(who))
            .unwrap_or(0)
    }
    pub fn deadline(env: Env) -> u64 {
        env.storage().instance().get(&DataKey::Deadline).unwrap()
    }
    pub fn amount_withdrawn(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::AmountWithdrawn)
            .unwrap_or(0)
    }
}

mod test;
