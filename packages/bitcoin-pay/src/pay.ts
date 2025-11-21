import type { BitcoinPayOptions } from "./types";
import type { StorageAdapter } from "./types/adapter";
import type { PaymentIntent, DepositAddress } from "./types/models";
import type {
  BitcoinPayPlugin,
  PluginApis,
  PluginContext,
  PluginEventData,
  PluginHelpers,
  CreatePaymentIntentInput,
} from "./types/plugins";
import {
  parseDescriptor,
  deriveAddress,
  createBIP21URI,
} from "./crypto/descriptor";
import {
  createMagicLinkToken,
  verifyMagicLinkToken,
} from "./crypto/magic-link";
import type { Network } from "./types/network";
import { nanoid } from "nanoid";

type AdvancedOptionsResolved = {
  gapLimit: number;
  magicLinkTTL: number;
  intentExpiryMinutes: number;
};

type PluginList<TStorage extends StorageAdapter> = readonly BitcoinPayPlugin<
  Record<string, unknown>,
  TStorage
>[];

type ResolvedBitcoinPayOptions<
  TStorage extends StorageAdapter,
  TPlugins extends PluginList<TStorage>
> = {
  network: Network;
  baseURL: string;
  secret: string;
  descriptor: string;
  storage: TStorage;
  confirmations: number;
  basePath: string;
  events: NonNullable<BitcoinPayOptions<TStorage, TPlugins>["events"]>;
  plugins: TPlugins;
  advanced: AdvancedOptionsResolved;
};

export interface BitcoinPayContext<
  TStorage extends StorageAdapter,
  TPlugins extends PluginList<TStorage>
> {
  options: ResolvedBitcoinPayOptions<TStorage, TPlugins>;
  parsedDescriptor: ReturnType<typeof parseDescriptor>;
}

type BitcoinPayCore<
  TStorage extends StorageAdapter,
  TPlugins extends PluginList<TStorage>
> = {
  handler: (request: Request) => Promise<Response>;
  createPaymentIntent: (
    data: CreatePaymentIntentInput
  ) => Promise<PaymentIntent>;
  createMagicLink: (data: {
    intentId: string;
    ttlHours?: number;
  }) => Promise<{ url: string; token: string }>;
  verifyMagicLink: (data: { token: string }) => Promise<{ intentId: string }>;
  ensureAssigned: (intentId: string) => Promise<{
    intentId: string;
    address: string;
    bip21: string;
    amountSats: number;
    expiresAt: Date;
    status: string;
  }>;
  getIntent: (intentId: string) => Promise<PaymentIntent | null>;
  expireStaleIntents: () => Promise<void>;
  migrate: () => Promise<void>;
  $context: BitcoinPayContext<TStorage, TPlugins>;
};

const createPluginHookMap = () => ({
  onIntentCreated: [] as Array<(data: PluginEventData) => Promise<void>>,
  onProcessing: [] as Array<(data: PluginEventData) => Promise<void>>,
  onConfirmed: [] as Array<(data: PluginEventData) => Promise<void>>,
  onExpired: [] as Array<(data: PluginEventData) => Promise<void>>,
});

export const createBitcoinPay = <
  TStorage extends StorageAdapter = StorageAdapter,
  TPlugins extends PluginList<TStorage> = PluginList<TStorage>
>(
  options: BitcoinPayOptions<TStorage, TPlugins>
) => {
  const plugins = (options.plugins ?? []) as TPlugins;

  const fullOptions: ResolvedBitcoinPayOptions<TStorage, TPlugins> = {
    network: options.network ?? "mainnet",
    baseURL: options.baseURL,
    secret: options.secret,
    descriptor: options.descriptor,
    storage: options.storage,
    confirmations: options.confirmations ?? 1,
    basePath: options.basePath ?? "/api/pay",
    events: options.events ?? {},
    plugins,
    advanced: {
      gapLimit: options.advanced?.gapLimit ?? 20,
      magicLinkTTL: options.advanced?.magicLinkTTL ?? 86400,
      intentExpiryMinutes: options.advanced?.intentExpiryMinutes ?? 60,
    },
  };

  const parsedDescriptor = parseDescriptor(
    fullOptions.descriptor,
    fullOptions.network
  );

  const context: BitcoinPayContext<TStorage, TPlugins> = {
    options: fullOptions,
    parsedDescriptor,
  };

  const pluginHooks = createPluginHookMap();

  const runPluginHooks = async (
    hook: keyof typeof pluginHooks,
    payload: PluginEventData
  ) => {
    const handlers = pluginHooks[hook];
    for (const handler of handlers) {
      await handler(payload);
    }
  };

  async function createPaymentIntent(
    data: CreatePaymentIntentInput
  ): Promise<PaymentIntent> {
    const expiryMins: number = (data.expiresInMinutes ??
      fullOptions.advanced.intentExpiryMinutes) as number;
    const expiresAt = new Date(Date.now() + expiryMins * 60 * 1000);

    const intent = await fullOptions.storage.createPaymentIntent({
      customerId: data.customerId ?? null,
      email: data.email ?? null,
      amountSats: data.amountSats,
      status: "pending",
      addressId: null,
      memo: data.memo ?? null,
      requiredConfs: data.requiredConfs || fullOptions.confirmations,
      expiresAt,
      confirmedAt: null,
      subscriptionId: data.subscriptionId ?? null,
      billingCycleNumber: data.billingCycleNumber ?? null,
    });

    await runPluginHooks("onIntentCreated", { intentId: intent.id });

    if (fullOptions.events.onIntentCreated) {
      await fullOptions.events.onIntentCreated({ intentId: intent.id });
    }

    return intent;
  }

  async function createMagicLink(data: {
    intentId: string;
    ttlHours?: number;
  }): Promise<{ url: string; token: string }> {
    const ttlSeconds = (data.ttlHours || 24) * 3600;
    const nonce = nanoid();

    const token = createMagicLinkToken(
      { intentId: data.intentId, nonce },
      fullOptions.secret,
      ttlSeconds
    );

    await fullOptions.storage.createMagicLinkToken({
      token,
      intentId: data.intentId,
      consumed: false,
      consumedAt: null,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000),
    });

    const url = `${fullOptions.baseURL}${fullOptions.basePath}/pay/${token}`;
    return { url, token };
  }

  async function verifyMagicLink(data: {
    token: string;
  }): Promise<{ intentId: string }> {
    const payload = verifyMagicLinkToken(data.token, fullOptions.secret);

    if (!payload) {
      throw new Error("Invalid or expired token");
    }

    const tokenRecord = await fullOptions.storage.getMagicLinkToken(data.token);
    if (!tokenRecord) {
      throw new Error("Token not found");
    }
    if (tokenRecord.expiresAt < new Date()) {
      throw new Error("Token expired");
    }

    // Idempotent: mark consumed on first use; allow subsequent uses until expiry
    if (!tokenRecord.consumed) {
      await fullOptions.storage.consumeMagicLinkToken(tokenRecord.id);
    }

    return { intentId: payload.intentId };
  }

  async function ensureAssigned(intentId: string): Promise<{
    intentId: string;
    address: string;
    bip21: string;
    amountSats: number;
    expiresAt: Date;
    status: string;
  }> {
    const intent = await fullOptions.storage.getPaymentIntent(intentId);

    if (!intent) {
      throw new Error("Payment intent not found");
    }

    let depositAddress: DepositAddress | null = null;

    if (intent.addressId) {
      depositAddress = await fullOptions.storage.getDepositAddress(
        intent.addressId
      );
    }

    if (!depositAddress) {
      depositAddress = await fullOptions.storage.getUnassignedAddress();

      if (!depositAddress) {
        const nextIndex = await fullOptions.storage.getNextDerivationIndex();
        const derived = deriveAddress(parsedDescriptor, nextIndex);

        depositAddress = await fullOptions.storage.createDepositAddress({
          address: derived.address,
          derivationIndex: nextIndex,
          scriptPubKeyHex: derived.scriptPubKey.toString("hex"),
          intentId: null,
          assignedAt: null,
        });
      }

      depositAddress = await fullOptions.storage.assignAddressToIntent(
        depositAddress.id,
        intentId
      );
      await fullOptions.storage.updatePaymentIntent(intentId, {
        addressId: depositAddress.id,
      });
    }

    const bip21 = createBIP21URI(
      depositAddress.address,
      intent.amountSats,
      intent.memo || undefined
    );

    return {
      intentId: intent.id,
      address: depositAddress.address,
      bip21,
      amountSats: intent.amountSats,
      expiresAt: intent.expiresAt,
      status: intent.status,
    };
  }

  async function getIntent(intentId: string): Promise<PaymentIntent | null> {
    return fullOptions.storage.getPaymentIntent(intentId);
  }

  async function expireStaleIntents(): Promise<void> {
    const pending = await fullOptions.storage.listPaymentIntentsByStatus(
      "pending"
    );
    const now = new Date();

    for (const intent of pending) {
      if (intent.expiresAt < now) {
        await fullOptions.storage.updatePaymentIntent(intent.id, {
          status: "expired",
        });

        if (intent.addressId) {
          try {
            await fullOptions.storage.unassignAddress(intent.addressId);
          } catch (e) {
            console.error(
              `Failed to unassign address for expired intent ${intent.id}`,
              e
            );
          }
        }

        await runPluginHooks("onExpired", { intentId: intent.id });

        if (fullOptions.events.onExpired) {
          await fullOptions.events.onExpired({ intentId: intent.id });
        }
      }
    }
  }

  async function migrate(): Promise<void> {
    console.log(
      "Migration stub - please add schema tables to your database manually"
    );
  }

  async function handler(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(fullOptions.basePath, "");

    try {
      if (path.startsWith("/pay/") && request.method === "GET") {
        const token = path.replace("/pay/", "");
        const { intentId } = await verifyMagicLink({ token });
        const data = await ensureAssigned(intentId);

        return Response.json(data);
      }

      if (path === "/status" && request.method === "GET") {
        const intentId = url.searchParams.get("intentId");
        if (!intentId) {
          return Response.json({ error: "Missing intentId" }, { status: 400 });
        }

        const intent = await getIntent(intentId);
        if (!intent) {
          return Response.json({ error: "Intent not found" }, { status: 404 });
        }

        const txs = await fullOptions.storage.getTxObservationsByIntent(
          intentId
        );

        return Response.json({
          status: intent.status,
          amountSats: intent.amountSats,
          expiresAt: intent.expiresAt,
          confirmedAt: intent.confirmedAt,
          confs: txs[0]?.confirmations || 0,
          txid: txs[0]?.txid || null,
          valueSats: txs[0]?.valueSats || null,
        });
      }

      if (path === "/intents" && request.method === "POST") {
        const body: unknown = await request.json();
        const data = body as {
          email?: string;
          customerId?: string;
          amountSats: number;
          memo?: string;
          expiresInMinutes?: number;
          requiredConfs?: number;
        };
        const intent = await createPaymentIntent(data);

        if (fullOptions.events.onIntentCreated) {
          await fullOptions.events.onIntentCreated({ intentId: intent.id });
        }

        return Response.json(intent, { status: 201 });
      }

      if (
        path.match(/^\/intents\/[^/]+\/magic-link$/) &&
        request.method === "POST"
      ) {
        const intentId = path.split("/")[2];
        if (!intentId) {
          return Response.json({ error: "Invalid intent ID" }, { status: 400 });
        }

        const body = (await request.json()) as { ttlHours?: number };
        const { url, token } = await createMagicLink({
          intentId,
          ttlHours: body.ttlHours,
        });

        return Response.json({ url, token });
      }

      if (path.match(/^\/intents\/[^/]+$/) && request.method === "GET") {
        const intentId = path.split("/")[2];
        if (!intentId) {
          return Response.json({ error: "Invalid intent ID" }, { status: 400 });
        }

        const intent = await getIntent(intentId);

        if (!intent) {
          return Response.json({ error: "Intent not found" }, { status: 404 });
        }

        return Response.json(intent);
      }

      if (path.startsWith("/scan/") && request.method === "POST") {
        const intentId = path.replace("/scan/", "");

        // Manual scan endpoint - check payment status via storage
        const intent = await fullOptions.storage.getPaymentIntent(intentId);
        if (!intent) {
          return Response.json({ error: "Intent not found" }, { status: 404 });
        }

        // Return current status - actual scanning should be done via Inngest integration
        return Response.json({
          success: true,
          message: "Use Inngest integration for payment monitoring",
          status: intent.status,
        });
      }

      return Response.json({ error: "Not found" }, { status: 404 });
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "Internal server error";
      const errorStatus = (error as { status?: number }).status || 500;

      console.error("Handler error:", error);
      return Response.json({ error: errorMessage }, { status: errorStatus });
    }
  }

  const coreApi = {
    handler,
    createPaymentIntent,
    createMagicLink,
    verifyMagicLink,
    ensureAssigned,
    getIntent,
    expireStaleIntents,
    migrate,
    $context: context,
  } satisfies BitcoinPayCore<TStorage, TPlugins>;

  const helpers: PluginHelpers = {
    createPaymentIntent: (data) => createPaymentIntent(data),
  };

  const pluginRuntimeContext = {
    storage: fullOptions.storage,
    helpers,
    config: {
      network: fullOptions.network,
      baseURL: fullOptions.baseURL,
      basePath: fullOptions.basePath,
      secret: fullOptions.secret,
      confirmations: fullOptions.confirmations,
      advanced: fullOptions.advanced,
    },
    logger: console,
  } satisfies PluginContext<TStorage>;

  const pluginApiAccumulator: Record<string, unknown> = {};

  for (const plugin of fullOptions.plugins) {
    if (plugin.hooks?.onIntentCreated) {
      pluginHooks.onIntentCreated.push((data) =>
        Promise.resolve(
          plugin.hooks?.onIntentCreated?.(data, pluginRuntimeContext)
        )
      );
    }

    if (plugin.hooks?.onProcessing) {
      pluginHooks.onProcessing.push((data) =>
        Promise.resolve(
          plugin.hooks?.onProcessing?.(data, pluginRuntimeContext)
        )
      );
    }

    if (plugin.hooks?.onConfirmed) {
      pluginHooks.onConfirmed.push((data) =>
        Promise.resolve(plugin.hooks?.onConfirmed?.(data, pluginRuntimeContext))
      );
    }

    if (plugin.hooks?.onExpired) {
      pluginHooks.onExpired.push((data) =>
        Promise.resolve(plugin.hooks?.onExpired?.(data, pluginRuntimeContext))
      );
    }

    if (plugin.init) {
      Promise.resolve(plugin.init(pluginRuntimeContext)).catch((error) => {
        console.error(
          `[BitcoinPay] Plugin "${plugin.id}" init() failed:`,
          error
        );
      });
    }

    if (plugin.register) {
      const api = plugin.register(pluginRuntimeContext);
      if (api) {
        Object.assign(pluginApiAccumulator, api);
      }
    }
  }

  return Object.assign(coreApi, pluginApiAccumulator) as BitcoinPayCore<
    TStorage,
    TPlugins
  > &
    PluginApis<TPlugins>;
};

export type BitcoinPay<
  TStorage extends StorageAdapter = StorageAdapter,
  TPlugins extends PluginList<TStorage> = PluginList<TStorage>
> = BitcoinPayCore<TStorage, TPlugins> & PluginApis<TPlugins>;
