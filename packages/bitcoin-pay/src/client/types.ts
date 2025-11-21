import type { PaymentIntent } from "../types/models";
import type {
  CreateSubscriptionInput,
  Subscription,
  SubscriptionPlan,
} from "../types/subscription";

/**
 * Client options
 */
export interface BitcoinPayClientOptions {
  /**
   * Base URL of the Bitcoin Pay API
   * If not provided, uses same origin
   */
  baseURL?: string;

  /**
   * Base path for payment API routes
   * @default "/api/pay"
   */
  basePath?: string;

  /**
   * Base path for subscription API routes
   * @default "/api/subscriptions"
   */
  subscriptionsPath?: string;
}

/**
 * Payment initialization data
 */
export interface PaymentInitData {
  intentId: string;
  address: string;
  bip21: string;
  amountSats: number;
  expiresAt: Date;
  status: string;
}

/**
 * Payment status response
 */
export interface PaymentStatusData extends PaymentIntent {
  txid?: string;
  confs?: number;
  valueSats?: number;
}

export type SubscriptionPlanData = SubscriptionPlan;
export type SubscriptionData = Subscription;

export interface CreateSubscriptionRequest
  extends Omit<CreateSubscriptionInput, "startDate"> {
  createMagicLink?: boolean;
  magicLinkTTLHours?: number;
}

export interface CreateSubscriptionResult {
  subscription: SubscriptionData;
  magicLink?: {
    url: string;
    token: string;
  } | null;
}
