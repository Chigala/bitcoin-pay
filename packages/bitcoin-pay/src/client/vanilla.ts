import type {
  BitcoinPayClientOptions,
  CreateSubscriptionRequest,
  CreateSubscriptionResult,
  PaymentInitData,
  PaymentStatusData,
  SubscriptionData,
  SubscriptionPlanData,
} from "./types";

/**
 * Vanilla JavaScript client (no framework dependencies)
 */
export class BitcoinPayClient {
  private baseURL: string;
  private basePath: string;
  private subscriptionsPath: string;

  constructor(options: BitcoinPayClientOptions = {}) {
    this.baseURL = options.baseURL || "";
    this.basePath = options.basePath || "/api/pay";
    this.subscriptionsPath = options.subscriptionsPath || "/api/subscriptions";
  }

  private getURL(path: string): string {
    return `${this.baseURL}${this.basePath}${path}`;
  }

  private getSubscriptionsURL(path = ""): string {
    return `${this.baseURL}${this.subscriptionsPath}${path}`;
  }

  /**
   * Initialize a payment from magic link token
   */
  async initPayment(token: string): Promise<PaymentInitData> {
    const response = await fetch(this.getURL(`/pay/${token}`), {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      const message = body || response.statusText;
      throw new Error(`Payment init failed: ${message}`);
    }
    const payload = toRecord(await response.json(), "payment initialization");
    return {
      intentId: getString(payload, "intentId"),
      address: getString(payload, "address"),
      bip21: getString(payload, "bip21"),
      amountSats: getNumber(payload, "amountSats"),
      expiresAt: getDate(payload, "expiresAt"),
      status: getString(payload, "status"),
    };
  }

  /**
   * Get payment status
   */
  async getStatus(intentId: string): Promise<PaymentStatusData> {
    const response = await fetch(this.getURL(`/status?intentId=${intentId}`), {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(`Get status failed: ${response.statusText}`);
    }
    const payload = toRecord(await response.json(), "payment status");
    const statusValue = getString(payload, "status");
    const status = statusValue as PaymentStatusData["status"];
    return {
      id: getString(payload, "id", intentId),
      customerId: getOptionalString(payload, "customerId"),
      email: getOptionalString(payload, "email"),
      amountSats: getNumber(payload, "amountSats"),
      status,
      addressId: getOptionalString(payload, "addressId"),
      memo: getOptionalString(payload, "memo"),
      requiredConfs: getNumber(payload, "requiredConfs", 1),
      expiresAt: getDate(payload, "expiresAt"),
      confirmedAt: getOptionalDate(payload, "confirmedAt"),
      createdAt: getDate(payload, "createdAt", new Date()),
      updatedAt: getDate(payload, "updatedAt", new Date()),
      txid: getOptionalString(payload, "txid") ?? undefined,
      confs: getOptionalNumber(payload, "confs"),
      valueSats: getOptionalNumber(payload, "valueSats"),
    };
  }

  /**
   * Poll payment status (returns a cleanup function)
   */
  pollStatus(
    intentId: string,
    callback: (data: PaymentStatusData) => void,
    intervalMs = 3000
  ): () => void {
    const poll = async () => {
      try {
        const data = await this.getStatus(intentId);
        callback(data);

        // Stop polling if terminal state
        if (
          data.status === "confirmed" ||
          data.status === "expired" ||
          data.status === "failed"
        ) {
          clearInterval(intervalId);
        }
      } catch (error) {
        console.error("Poll error:", error);
      }
    };

    const intervalId = setInterval(poll, intervalMs);
    poll(); // Initial poll

    return () => clearInterval(intervalId);
  }

  /**
   * List subscription plans
   */
  async listSubscriptionPlans(
    activeOnly = true
  ): Promise<SubscriptionPlanData[]> {
    const query = activeOnly ? "?activeOnly=true" : "";
    const response = await fetch(this.getSubscriptionsURL(query), {
      headers: { Accept: "application/json" },
    });

    if (!response.ok) {
      throw new Error(`Failed to load subscription plans: ${response.status}`);
    }

    const payload = toRecord(
      await response.json(),
      "list subscription plans response"
    );

    if ("success" in payload && payload.success === false) {
      throw new Error(
        typeof payload.error === "string"
          ? payload.error
          : "Failed to load subscription plans"
      );
    }

    const plansRaw = Array.isArray(payload.plans) ? payload.plans : [];

    return plansRaw.map((plan, index) =>
      parseSubscriptionPlan(toRecord(plan, `subscription plan #${index + 1}`))
    );
  }

  /**
   * Create subscription (optionally generating a payment magic link)
   */
  async createSubscription(
    data: CreateSubscriptionRequest
  ): Promise<CreateSubscriptionResult> {
    const response = await fetch(this.getSubscriptionsURL(""), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        planId: data.planId,
        customerId: data.customerId,
        customerEmail: data.customerEmail,
        trialDays: data.trialDays,
        metadata: data.metadata,
      }),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(body || "Failed to create subscription");
    }

    const payload = toRecord(
      await response.json(),
      "create subscription response"
    );

    if (payload.success === false) {
      throw new Error(
        typeof payload.error === "string"
          ? payload.error
          : "Failed to create subscription"
      );
    }

    const subscription = parseSubscription(
      toRecord(payload.subscription, "subscription payload")
    );

    let magicLink: CreateSubscriptionResult["magicLink"] = null;
    if (
      data.createMagicLink !== false &&
      subscription.lastPaymentIntentId !== null
    ) {
      magicLink = await this.createMagicLink(
        subscription.lastPaymentIntentId,
        data.magicLinkTTLHours
      );
    }

    return {
      subscription,
      magicLink,
    };
  }

  /**
   * Create a payment magic link for an intent
   */
  async createMagicLink(intentId: string, ttlHours = 24) {
    const response = await fetch(
      this.getURL(`/intents/${intentId}/magic-link`),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ ttlHours }),
      }
    );

    if (!response.ok) {
      throw new Error(`Failed to create magic link: ${response.statusText}`);
    }

    const payload = toRecord(await response.json(), "magic link response");
    return {
      token: getString(payload, "token"),
      url: getString(payload, "url"),
    };
  }
}

function toRecord(value: unknown, context: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    throw new Error(`Invalid ${context} payload`);
  }
  return value as Record<string, unknown>;
}

function getString(
  record: Record<string, unknown>,
  key: string,
  fallback?: string
): string {
  const value = key in record ? record[key] : fallback;
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  throw new Error(`Missing or invalid "${key}" field`);
}

function getOptionalString(
  record: Record<string, unknown>,
  key: string
): string | null {
  if (!(key in record) || record[key] === undefined || record[key] === null) {
    return null;
  }
  return getString(record, key);
}

function getNumber(
  record: Record<string, unknown>,
  key: string,
  fallback?: number
): number {
  const value = key in record ? record[key] : fallback;
  const numeric =
    typeof value === "number"
      ? value
      : value !== undefined
      ? Number(value)
      : Number.NaN;
  if (Number.isFinite(numeric)) {
    return numeric;
  }
  throw new Error(`Missing or invalid "${key}" field`);
}

function getBoolean(
  record: Record<string, unknown>,
  key: string,
  fallback = false
): boolean {
  if (!(key in record)) {
    return fallback;
  }
  const value = record[key];
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    return value === "true" || value === "1";
  }
  if (typeof value === "number") {
    return value !== 0;
  }
  return fallback;
}

function getOptionalNumber(
  record: Record<string, unknown>,
  key: string
): number | undefined {
  if (!(key in record) || record[key] === undefined || record[key] === null) {
    return undefined;
  }
  return getNumber(record, key);
}

function getDate(
  record: Record<string, unknown>,
  key: string,
  fallback?: Date
): Date {
  if (!(key in record)) {
    if (fallback) {
      return fallback;
    }
    throw new Error(`Missing "${key}" field`);
  }
  const raw = record[key];
  if (raw === undefined || raw === null) {
    if (fallback) {
      return fallback;
    }
    throw new Error(`Missing "${key}" field`);
  }
  const date =
    raw instanceof Date
      ? raw
      : typeof raw === "string" || typeof raw === "number"
      ? new Date(raw)
      : null;
  if (date && !Number.isNaN(date.getTime())) {
    return date;
  }
  throw new Error(`Invalid "${key}" field`);
}

function getOptionalDate(
  record: Record<string, unknown>,
  key: string
): Date | null {
  if (!(key in record) || record[key] === undefined || record[key] === null) {
    return null;
  }
  return getDate(record, key);
}

/**
 * Create a client instance
 */
export function createPaymentClient(
  options?: BitcoinPayClientOptions
): BitcoinPayClient {
  return new BitcoinPayClient(options);
}

function parseSubscriptionPlan(
  record: Record<string, unknown>
): SubscriptionPlanData {
  return {
    id: getString(record, "id"),
    name: getString(record, "name"),
    description: (record.description as string | null | undefined) ?? null,
    amountSats: getNumber(record, "amountSats"),
    currency: getString(record, "currency", "BTC"),
    interval: getString(record, "interval") as SubscriptionPlanData["interval"],
    intervalCount: getNumber(record, "intervalCount", 1),
    maxCycles: getOptionalNumber(record, "maxCycles") ?? null,
    trialDays: getOptionalNumber(record, "trialDays") ?? null,
    metadata:
      (record.metadata as Record<string, unknown> | null | undefined) ?? null,
    active: getBoolean(record, "active", true),
    createdAt: getDate(record, "createdAt", new Date()),
    updatedAt: getDate(record, "updatedAt", new Date()),
  };
}

function parseSubscription(record: Record<string, unknown>): SubscriptionData {
  return {
    id: getString(record, "id"),
    planId: getString(record, "planId"),
    customerId: getOptionalString(record, "customerId"),
    customerEmail: getOptionalString(record, "customerEmail"),
    status: getString(record, "status") as SubscriptionData["status"],
    currentPeriodStart: getDate(record, "currentPeriodStart", new Date()),
    currentPeriodEnd: getDate(record, "currentPeriodEnd", new Date()),
    trialStart: getOptionalDate(record, "trialStart"),
    trialEnd: getOptionalDate(record, "trialEnd"),
    cyclesCompleted: getNumber(record, "cyclesCompleted", 0),
    lastPaymentIntentId: getOptionalString(record, "lastPaymentIntentId"),
    cancelAtPeriodEnd: getBoolean(record, "cancelAtPeriodEnd", false),
    canceledAt: getOptionalDate(record, "canceledAt"),
    cancelReason: getOptionalString(record, "cancelReason"),
    metadata:
      (record.metadata as Record<string, unknown> | null | undefined) ?? null,
    createdAt: getDate(record, "createdAt", new Date()),
    updatedAt: getDate(record, "updatedAt", new Date()),
  };
}
