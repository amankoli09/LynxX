# Contract patch deployment

The multi-escrow contract has a new interface and must be deployed before
using the updated frontend. Its `create_and_deposit` entry point returns the
actual escrow ID in the confirmed transaction result. Existing singleton
escrows remain on their original contract.

1. Build and deploy the updated fund contract, then deploy the badge with
   the fund address as admin. Authorize the badge with the fund's
   `set_badge` method using the owner wallet.
2. Deploy the updated escrow contract with no constructor arguments.
3. Set `NEXT_PUBLIC_FUND_CONTRACT_ID`, `NEXT_PUBLIC_BADGE_ID` and
   `NEXT_PUBLIC_ESCROW_CONTRACT_ID` to the corresponding deployed IDs.
4. Configure `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` on the server.
   Ensure the cashtags table has a unique handle constraint. Remove public
   write permissions and rotate any previously exposed privileged key.
5. Rebuild the frontend and verify a testnet escrow creation, release and
   signed cashtag registration before production use.

The frontend targets Stellar Testnet. Contract IDs and credentials must be
supplied by the deployment operator. No contracts were deployed by this patch.

Optional `NEXT_PUBLIC_USDC_SAC_ID` and `NEXT_PUBLIC_EURC_SAC_ID` enable
the corresponding escrow token choices. Configure only verified testnet
Stellar Asset Contract IDs.
