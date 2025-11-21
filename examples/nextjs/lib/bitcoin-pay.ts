import { createBitcoinPay, subscriptionPlugin } from "@bitcoin-pay/core";
import type { Network } from "@bitcoin-pay/core";
import { prismaAdapter } from "@bitcoin-pay/core/adapters/prisma";
import { prisma } from "./db";

const SUBSCRIPTION_PLANS = [
  {
    id: "premium-monthly",
    name: "Premium Monthly",
    description: "Monthly premium subscription with Bitcoin",
    amountSats: 1000,
    interval: "monthly",
  },
  {
    id: "premium-yearly",
    name: "Premium Yearly",
    description: "Yearly premium subscription - Save 17%",
    amountSats: 10000,
    interval: "yearly",
  },
  {
    id: "beast-monthly",
    name: "Beast Monthly",
    description: "Beast tier with advanced features",
    amountSats: 2500,
    interval: "monthly",
  },
] as const;

function validateEnv() {
  const baseURL = process.env.NEXT_PUBLIC_BASE_URL;
  const secret = process.env.BITCOIN_PAY_SECRET;
  const descriptor = process.env.BITCOIN_DESCRIPTOR;
  const network = process.env.BITCOIN_NETWORK || "mainnet";

  if (!baseURL) {
    throw new Error(
      "Missing required environment variable: NEXT_PUBLIC_BASE_URL"
    );
  }
  if (!secret) {
    throw new Error(
      "Missing required environment variable: BITCOIN_PAY_SECRET"
    );
  }
  if (!descriptor) {
    throw new Error(
      "Missing required environment variable: BITCOIN_DESCRIPTOR"
    );
  }

  const validNetworks = ["mainnet", "testnet", "regtest", "signet"] as const;
  if (!validNetworks.includes(network as Network)) {
    throw new Error(
      `Invalid BITCOIN_NETWORK: ${network}. Must be one of: ${validNetworks.join(
        ", "
      )}`
    );
  }

  return { baseURL, secret, descriptor, network: network as Network };
}

function createInstance() {
  const { baseURL, secret, descriptor, network } = validateEnv();

  return createBitcoinPay({
    baseURL,
    secret,
    descriptor,
    storage: prismaAdapter(prisma),
    basePath: "/api/pay",
    network,
    plugins: [
      subscriptionPlugin({
        plans: [...SUBSCRIPTION_PLANS],
        autoSync: true,
        gracePeriodDays: 3,
      }),
    ],
  });
}

type BitcoinPayInstance = ReturnType<typeof createInstance>;

let payInstance: BitcoinPayInstance | null = null;

export function getBitcoinPay(): BitcoinPayInstance {
  if (payInstance) {
    return payInstance;
  }

  payInstance = createInstance();
  return payInstance;
}
