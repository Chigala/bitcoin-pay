import { createHash } from "node:crypto";
import type { BitcoinPayPlugin } from "../types/plugins";
import type { SubscriptionStorageAdapter } from "../types/subscription-adapter";
import type {
  CreateSubscriptionInput,
  CreateSubscriptionPlanInput,
  Subscription,
  SubscriptionFilters,
  SubscriptionPlan,
} from "../types/subscription";

export interface SubscriptionPluginOptions {
  plans: CreateSubscriptionPlanInput[];
  autoSync?: boolean;
  gracePeriodDays?: number;
}

export type SubscriptionPluginApi = {
  createSubscription(data: CreateSubscriptionInput): Promise<Subscription>;
  getSubscription(subscriptionId: string): Promise<Subscription | null>;
  listSubscriptions(filters?: SubscriptionFilters): Promise<Subscription[]>;
  cancelSubscription(
    subscriptionId: string,
    options?: { immediately?: boolean; reason?: string }
  ): Promise<Subscription>;
  listSubscriptionPlans(activeOnly?: boolean): Promise<SubscriptionPlan[]>;
  getSubscriptionPlan(planId: string): Promise<SubscriptionPlan | null>;
};

export function subscriptionPlugin(
  options: SubscriptionPluginOptions
): BitcoinPayPlugin<SubscriptionPluginApi, SubscriptionStorageAdapter> {
  const config = {
    plans: options.plans ?? [],
    autoSync: options.autoSync !== false,
    gracePeriodDays: options.gracePeriodDays ?? 3,
  };

  return {
    id: "subscriptions",
    async init(ctx) {
      if (!config.autoSync || config.plans.length === 0) {
        return;
      }

      if (
        !ctx.storage.upsertSubscriptionPlan ||
        !ctx.storage.getMetadata ||
        !ctx.storage.setMetadata
      ) {
        ctx.logger.warn(
          "[BitcoinPay][subscriptionPlugin] Storage adapter missing metadata helpers; skipping plan sync."
        );
        return;
      }

      const plansHash = createHash("sha256")
        .update(JSON.stringify(config.plans))
        .digest("hex");

      try {
        const lastHash = await ctx.storage.getMetadata(
          "subscription_plans_hash"
        );

        if (plansHash === lastHash) {
          return;
        }

        for (const plan of config.plans) {
          await ctx.storage.upsertSubscriptionPlan(plan);
        }

        await ctx.storage.setMetadata("subscription_plans_hash", plansHash);
      } catch (error) {
        ctx.logger.error(
          "[BitcoinPay][subscriptionPlugin] Failed to sync subscription plans",
          error
        );
      }
    },
    register(ctx) {
      async function createSubscription(
        data: CreateSubscriptionInput
      ): Promise<Subscription> {
        const plan = await ctx.storage.getSubscriptionPlan(data.planId);
        if (!plan) {
          throw new Error(`Subscription plan not found: ${data.planId}`);
        }
        if (!plan.active) {
          throw new Error(`Subscription plan is inactive: ${data.planId}`);
        }

        const now = data.startDate || new Date();
        const trialDays = data.trialDays ?? plan.trialDays ?? 0;

        const currentPeriodStart = now;
        let currentPeriodEnd = new Date(now);
        let trialStart: Date | null = null;
        let trialEnd: Date | null = null;
        let status: "trialing" | "pending_activation" = "pending_activation";

        if (trialDays > 0) {
          status = "trialing";
          trialStart = now;
          trialEnd = new Date(now);
          trialEnd.setDate(trialEnd.getDate() + trialDays);
          currentPeriodEnd = trialEnd;
        } else {
          switch (plan.interval) {
            case "daily":
              currentPeriodEnd.setDate(
                currentPeriodEnd.getDate() + plan.intervalCount
              );
              break;
            case "weekly":
              currentPeriodEnd.setDate(
                currentPeriodEnd.getDate() + 7 * plan.intervalCount
              );
              break;
            case "monthly":
              currentPeriodEnd.setMonth(
                currentPeriodEnd.getMonth() + plan.intervalCount
              );
              break;
            case "yearly":
              currentPeriodEnd.setFullYear(
                currentPeriodEnd.getFullYear() + plan.intervalCount
              );
              break;
          }
        }

        let subscription = await ctx.storage.createSubscription({
          planId: data.planId,
          customerId: data.customerId ?? null,
          customerEmail: data.customerEmail ?? null,
          status,
          currentPeriodStart,
          currentPeriodEnd,
          trialStart,
          trialEnd,
          cyclesCompleted: 0,
          lastPaymentIntentId: null,
          cancelAtPeriodEnd: false,
          canceledAt: null,
          cancelReason: null,
          metadata: data.metadata ?? null,
        });

        if (status !== "trialing") {
          const paymentIntent = await ctx.helpers.createPaymentIntent({
            customerId: subscription.customerId ?? undefined,
            email: subscription.customerEmail ?? undefined,
            amountSats: plan.amountSats,
            memo: `Subscription payment - ${plan.name}`,
            requiredConfs: ctx.config.confirmations,
            subscriptionId: subscription.id,
            billingCycleNumber: subscription.cyclesCompleted + 1,
          });

          subscription = await ctx.storage.updateSubscription(subscription.id, {
            lastPaymentIntentId: paymentIntent.id,
          });
        }

        return subscription;
      }

      const api: SubscriptionPluginApi = {
        createSubscription,
        getSubscription: (subscriptionId) =>
          ctx.storage.getSubscription(subscriptionId),
        listSubscriptions: (filters = {}) =>
          ctx.storage.listSubscriptions(filters),
        cancelSubscription: async (subscriptionId, options = {}) => {
          const subscription = await ctx.storage.getSubscription(
            subscriptionId
          );
          if (!subscription) {
            throw new Error(`Subscription not found: ${subscriptionId}`);
          }

          if (
            subscription.status === "canceled" ||
            subscription.status === "expired"
          ) {
            throw new Error(`Subscription is already ${subscription.status}`);
          }

          if (options.immediately) {
            return ctx.storage.updateSubscription(subscriptionId, {
              status: "canceled",
              canceledAt: new Date(),
              cancelReason: options.reason ?? null,
              cancelAtPeriodEnd: false,
            });
          }

          return ctx.storage.updateSubscription(subscriptionId, {
            cancelAtPeriodEnd: true,
            cancelReason: options.reason ?? null,
          });
        },
        listSubscriptionPlans: (activeOnly?: boolean) =>
          ctx.storage.listSubscriptionPlans(activeOnly),
        getSubscriptionPlan: (planId: string) =>
          ctx.storage.getSubscriptionPlan(planId),
      };

      return api;
    },
  };
}
