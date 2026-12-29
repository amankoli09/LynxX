#![no_std]

use soroban_sdk::{contract, contracterror, contractimpl, contracttype, token, Address, Env};

const TTL_THRESHOLD: u32 = 100_000;
const TTL_EXTEND_TO: u32 = 518_400;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Allowance {
    pub merchant: Address,
    pub amount: i128,
    pub interval: u64,
    pub last_pull_timestamp: u64,
    pub is_active: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Allowance(Address, Address),
    Token,
    MinAmount,
    MaxInterval,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum ContractError {
    AllowanceNotFound = 1,
    AllowanceInactive = 2,
    TimeIntervalNotElapsed = 3,
    AmountTooLow = 4,
    IntervalTooLong = 5,
    NotAuthorized = 6,
    TransferFailed = 7,
}

#[contract]
pub struct SubscriptionAllowanceContract;

#[contractimpl]
impl SubscriptionAllowanceContract {
    pub fn __constructor(env: Env, token: Address, min_amount: i128, max_interval: u64) {
        let s = env.storage().instance();
        s.set(&DataKey::Token, &token);
        s.set(&DataKey::MinAmount, &min_amount);
        s.set(&DataKey::MaxInterval, &max_interval);
        s.extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    /// Approve this contract as a spender for `amount` of the subscription
    /// token. `execute_pull` moves funds with `transfer_from`, so the user must
    /// grant this allowance (SEP-41) before a merchant can pull.
    pub fn approve(env: Env, user: Address, amount: i128, expiration_ledger: u32) {
        user.require_auth();
        let token_address: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        token::Client::new(&env, &token_address).approve(
            &user,
            &env.current_contract_address(),
            &amount,
            &expiration_ledger,
        );
    }

    pub fn set_allowance(
        env: Env,
        user: Address,
        merchant: Address,
        amount: i128,
        interval: u64,
    ) -> Result<Allowance, ContractError> {
        user.require_auth();

        let min_amount: i128 = env
            .storage()
            .instance()
            .get(&DataKey::MinAmount)
            .unwrap_or(0);
        let max_interval: u64 = env
            .storage()
            .instance()
            .get(&DataKey::MaxInterval)
            .unwrap_or(2_592_000);

        if amount < min_amount {
            return Err(ContractError::AmountTooLow);
        }
        if interval > max_interval {
            return Err(ContractError::IntervalTooLong);
        }

        let allowance = Allowance {
            merchant: merchant.clone(),
            amount,
            interval,
            last_pull_timestamp: env.ledger().timestamp(),
            is_active: true,
        };

        let key = DataKey::Allowance(user, merchant);
        env.storage().persistent().set(&key, &allowance);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);

        Ok(allowance)
    }

    pub fn execute_pull(env: Env, merchant: Address, user: Address) -> Result<i128, ContractError> {
        merchant.require_auth();

        let key = DataKey::Allowance(user.clone(), merchant.clone());
        let mut allowance: Allowance = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ContractError::AllowanceNotFound)?;

        if !allowance.is_active {
            return Err(ContractError::AllowanceInactive);
        }
        if allowance.merchant != merchant {
            return Err(ContractError::NotAuthorized);
        }

        let current_time = env.ledger().timestamp();
        if current_time < allowance.last_pull_timestamp + allowance.interval {
            return Err(ContractError::TimeIntervalNotElapsed);
        }

        let token_address: Address = env
            .storage()
            .instance()
            .get(&DataKey::Token)
            .ok_or(ContractError::TransferFailed)?;

        let amount = allowance.amount;

        // Pull through the user's SEP-41 allowance. The user approved this
        // contract as spender via `approve`; the contract is the `from`.
        token::Client::new(&env, &token_address).transfer_from(
            &env.current_contract_address(),
            &user,
            &merchant,
            &amount,
        );

        allowance.last_pull_timestamp = current_time;
        env.storage().persistent().set(&key, &allowance);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);

        Ok(amount)
    }

    pub fn get_allowance(
        env: Env,
        user: Address,
        merchant: Address,
    ) -> Result<Allowance, ContractError> {
        let key = DataKey::Allowance(user, merchant);
        env.storage()
            .persistent()
            .get(&key)
            .ok_or(ContractError::AllowanceNotFound)
    }

    pub fn toggle_allowance(
        env: Env,
        user: Address,
        merchant: Address,
    ) -> Result<bool, ContractError> {
        user.require_auth();

        let key = DataKey::Allowance(user, merchant);
        let mut allowance: Allowance = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ContractError::AllowanceNotFound)?;

        allowance.is_active = !allowance.is_active;
        env.storage().persistent().set(&key, &allowance);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);

        Ok(allowance.is_active)
    }

    pub fn get_time_remaining(
        env: Env,
        user: Address,
        merchant: Address,
    ) -> Result<u64, ContractError> {
        let key = DataKey::Allowance(user, merchant);
        let allowance: Allowance = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ContractError::AllowanceNotFound)?;

        let current_time = env.ledger().timestamp();
        let next_pull_time = allowance.last_pull_timestamp + allowance.interval;

        if current_time >= next_pull_time {
            Ok(0)
        } else {
            Ok(next_pull_time - current_time)
        }
    }

    pub fn cancel_allowance(
        env: Env,
        user: Address,
        merchant: Address,
    ) -> Result<bool, ContractError> {
        user.require_auth();

        let key = DataKey::Allowance(user, merchant);
        let _allowance: Allowance = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ContractError::AllowanceNotFound)?;

        env.storage().persistent().remove(&key);

        Ok(true)
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::Ledger as _;
    use soroban_sdk::{testutils::Address as _, token, Address, Env};

    fn setup<'a>() -> (
        Env,
        Address,
        Address,
        Address,
        SubscriptionAllowanceContractClient<'a>,
    ) {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(admin);
        let token = sac.address();

        let user = Address::generate(&env);
        let merchant = Address::generate(&env);
        token::StellarAssetClient::new(&env, &token).mint(&user, &100_000);

        let contract_id = env.register(
            SubscriptionAllowanceContract,
            (token.clone(), 100i128, 2_592_000u64),
        );
        let client = SubscriptionAllowanceContractClient::new(&env, &contract_id);

        (env, token, user, merchant, client)
    }

    #[test]
    fn test_set_allowance() {
        let (_env, _token, user, merchant, client) = setup();
        let allowance = client.set_allowance(&user, &merchant, &500, &86_400);
        assert_eq!(allowance.merchant, merchant);
        assert_eq!(allowance.amount, 500);
        assert_eq!(allowance.interval, 86_400);
        assert!(allowance.is_active);
    }

    #[test]
    fn test_set_allowance_invalid_amount() {
        let (_env, _token, user, merchant, client) = setup();
        let result = client.try_set_allowance(&user, &merchant, &50, &86_400);
        assert_eq!(result, Err(Ok(ContractError::AmountTooLow)));
    }

    #[test]
    fn test_set_allowance_invalid_interval() {
        let (_env, _token, user, merchant, client) = setup();
        let result = client.try_set_allowance(&user, &merchant, &500, &5_184_000);
        assert_eq!(result, Err(Ok(ContractError::IntervalTooLong)));
    }

    #[test]
    fn test_toggle_allowance() {
        let (_env, _token, user, merchant, client) = setup();
        client.set_allowance(&user, &merchant, &500, &86_400);
        assert!(!client.toggle_allowance(&user, &merchant));
    }

    #[test]
    fn test_get_time_remaining() {
        let (_env, _token, user, merchant, client) = setup();
        client.set_allowance(&user, &merchant, &500, &2_592_000);
        assert_eq!(client.get_time_remaining(&user, &merchant), 2_592_000);
    }

    #[test]
    fn test_cancel_allowance() {
        let (_env, _token, user, merchant, client) = setup();
        client.set_allowance(&user, &merchant, &500, &86_400);
        assert!(client.cancel_allowance(&user, &merchant));
    }

    #[test]
    fn test_merchant_cannot_pull_without_allowance() {
        let (_env, _token, user, merchant, client) = setup();
        let result = client.try_execute_pull(&merchant, &user);
        assert_eq!(result, Err(Ok(ContractError::AllowanceNotFound)));
    }

    /// The path the old code could never reach: an approved user actually gets
    /// pulled. This is the regression test for the `require_auth` bug.
    #[test]
    fn test_execute_pull_transfers_after_approval() {
        let (env, token, user, merchant, client) = setup();

        // User approves the contract as spender, then sets the allowance.
        client.approve(&user, &10_000, &(env.ledger().sequence() + 1000));
        client.set_allowance(&user, &merchant, &500, &86_400);

        // Advance past the interval.
        env.ledger()
            .set_timestamp(env.ledger().timestamp() + 86_401);

        let pulled = client.execute_pull(&merchant, &user);
        assert_eq!(pulled, 500);

        let tc = token::Client::new(&env, &token);
        assert_eq!(tc.balance(&merchant), 500);
        assert_eq!(tc.balance(&user), 99_500);

        // Pulling again immediately must fail — interval has not elapsed.
        let again = client.try_execute_pull(&merchant, &user);
        assert_eq!(again, Err(Ok(ContractError::TimeIntervalNotElapsed)));
    }
}
