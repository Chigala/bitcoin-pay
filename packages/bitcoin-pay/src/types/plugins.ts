import type { LiteralString, UnionToIntersection } from "./helper";
import type { StorageAdapter } from "./adapter";
import type { PaymentIntent } from "./models";
import type { Network } from "./network";

export type PluginSchema = {
  [table: string]: {
    fields: {
      [field: string]: {
        type: "string" | "number" | "boolean" | "date" | "json";
        required?: boolean;
        defaultValue?: unknown;
        unique?: boolean;
      };
    };
    disableMigration?: boolean;
    modelName?: string;
  };
};

export interface CreatePaymentIntentInput {
  email?: string;
  customerId?: string;
  amountSats: number;
  memo?: string;
  subscriptionId?: string;
  billingCycleNumber?: number;
  expiresInMinutes?: number;
  requiredConfs?: number;
}

export interface PluginHelpers {
  createPaymentIntent: (
    data: CreatePaymentIntentInput
  ) => Promise<PaymentIntent>;
}

export interface PluginConfigSnapshot {
  network: Network;
  baseURL: string;
  basePath: string;
  secret: string;
  confirmations: number;
  advanced: {
    gapLimit: number;
    magicLinkTTL: number;
    intentExpiryMinutes: number;
  };
}

export interface PluginContext<TStorage> {
  storage: TStorage;
  helpers: PluginHelpers;
  config: PluginConfigSnapshot;
  logger: Console;
}

export interface PluginEventData {
  intentId: string;
  txid?: string;
  valueSats?: number;
  confirmations?: number;
  [key: string]: unknown;
}

export interface PluginHooks<TStorage extends StorageAdapter = StorageAdapter> {
  onIntentCreated?: (
    data: PluginEventData,
    context: PluginContext<TStorage>
  ) => Promise<void> | void;
  onProcessing?: (
    data: PluginEventData,
    context: PluginContext<TStorage>
  ) => Promise<void> | void;
  onConfirmed?: (
    data: PluginEventData,
    context: PluginContext<TStorage>
  ) => Promise<void> | void;
  onExpired?: (
    data: PluginEventData,
    context: PluginContext<TStorage>
  ) => Promise<void> | void;
}

export interface BitcoinPayPlugin<
  TApi extends Record<string, unknown> = Record<string, never>,
  TStorage extends StorageAdapter = StorageAdapter
> {
  id: LiteralString;
  schema?: PluginSchema;
  init?: (context: PluginContext<TStorage>) => void | Promise<void>;
  register?: (context: PluginContext<TStorage>) => TApi;
  endpoints?: Record<
    string,
    (req: unknown, context: PluginContext<TStorage>) => Promise<unknown>
  >;
  hooks?: PluginHooks<TStorage>;
}

export type PluginApi<TPlugin> = TPlugin extends BitcoinPayPlugin<
  infer Api,
  infer _Storage
>
  ? Api
  : Record<string, never>;

export type PluginApis<
  TPlugins extends readonly unknown[] = readonly unknown[]
> = UnionToIntersection<PluginApi<TPlugins[number]>>;
