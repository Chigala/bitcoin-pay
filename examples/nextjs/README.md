# Bitcoin Pay Next.js Example

This example demonstrates how to integrate Bitcoin Pay into a Next.js application with Inngest for background job processing.

## Features

- Payment intent creation API
- Magic link payment pages
- Real-time payment status updates (via Inngest)
- QR code generation
- Responsive UI
- Subscription management

## Prerequisites

- Node.js 18+
- Docker (for PostgreSQL) or a running PostgreSQL instance

## Setup

1. Install dependencies:

   ```bash
   pnpm install
   ```

2. Set up environment variables (`.env.local`):

   ```env
   # Base URL
   NEXT_PUBLIC_BASE_URL=http://localhost:3000

   # Bitcoin Pay Secret (generate with: openssl rand -hex 32)
   BITCOIN_PAY_SECRET=your-secret-here

   # Bitcoin Descriptor (watch-only xpub)
   # Example: wpkh([fingerprint/84'/0'/0']xpub...)
   BITCOIN_DESCRIPTOR=your-descriptor-here

   # Network (mainnet, testnet, regtest, signet)
   BITCOIN_NETWORK=mainnet

   # Database
   DATABASE_URL=postgresql://user:pass@localhost:5432/bitcoin_pay

   # Inngest (Optional for local dev)
   # INNGEST_EVENT_KEY=
   # INNGEST_SIGNING_KEY=
   ```

3. Run migrations:

   ```bash
   pnpm db:migrate
   ```

4. Start the development server:

   ```bash
   pnpm dev
   ```

5. Start the Inngest dev server (in a separate terminal):
   ```bash
   pnpm inngest
   ```
   This will start the Inngest dashboard at http://localhost:8288.

## Usage

### Payment Flow

1. **Create Intent**: The user selects a subscription plan or product. The app calls `POST /api/pay/intents`.
2. **Display Payment**: The app redirects to the payment page (or shows a modal) with the Bitcoin address/QR code.
3. **Monitoring**: Inngest functions automatically monitor the address for incoming transactions using the Mempool.space API.
4. **Updates**: When a payment is detected or confirmed, Inngest triggers webhooks/functions to update the database and notify the user.

### Subscription Flow

- Subscriptions are managed via the `subscriptionPlugin`.
- Inngest cron jobs run daily to check for renewals and overdue payments.

## API Routes

- `POST /api/pay/intents` - Create payment intent
- `POST /api/pay/intents/:id/magic-link` - Create magic link
- `GET /api/pay/pay/:token` - Initialize payment from magic link
- `GET /api/pay/status?intentId=xxx` - Get payment status
- `/api/inngest` - Inngest webhook handler

## Learn More

- [Bitcoin Pay Documentation](../../packages/bitcoin-pay/README.md)
- [Inngest Documentation](https://www.inngest.com/docs)
- [Next.js Documentation](https://nextjs.org/docs)
