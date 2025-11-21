/**
 * Inngest functions for monitoring Bitcoin payments
 */

import type { Inngest } from "inngest";
import type {
  StorageAdapter,
  PaymentEvents,
  PendingPayment,
  PendingSubscription,
  SubscriptionPlan,
} from "./types.js";
import type { BitcoinPaymentProvider } from "./provider.js";

export interface WatcherConfig {
  inngest: Inngest;
  storage: StorageAdapter;
  provider: BitcoinPaymentProvider;
  pollInterval: string;
  confirmations: number;
  subscriptions?: {
    renewalCron?: string;
    gracePeriodDays?: number;
  };
}

/**
 * Inngest step utilities type
 */
interface InngestStep {
  run<T>(id: string, fn: () => Promise<T>): Promise<T>;
  sendEvent(id: string, events: PaymentEvent | PaymentEvent[]): Promise<void>;
}

/**
 * Inngest event handler context for cron-triggered functions
 */
interface CronContext {
  step: InngestStep;
}

/**
 * Inngest event handler context for event-triggered functions
 */
interface EventContext<T extends keyof PaymentEvents> {
  event: {
    name: T;
    data: PaymentEvents[T]["data"];
  };
  step: InngestStep;
}

/**
 * Type for payment events that can be sent
 */
type PaymentEvent = {
  [K in keyof PaymentEvents]: {
    name: K;
    data: PaymentEvents[K]["data"];
  };
}[keyof PaymentEvents];

/**
 * Create all payment watcher functions
 */
export function createPaymentWatcher(config: WatcherConfig) {
  const { inngest, storage, provider, pollInterval, confirmations } = config;

  /**
   * Scheduled function that runs periodically to check all pending payments
   * This is the "fan-out" scheduler
   */
  const checkPendingPayments = inngest.createFunction(
    { id: "bitcoin-check-pending-payments" },
    { cron: pollInterval },
    async ({ step }: CronContext) => {
      // Load all pending payments from storage
      const pending = await step.run("load-pending-payments", async () => {
        return await storage.getPendingPayments();
      });

      if (pending.length === 0) {
        return { message: "No pending payments to check", count: 0 };
      }

      // Fan-out: send individual check event for each payment
      const events = pending.map((payment: PendingPayment) => ({
        name: "bitcoin/payment.check" as const,
        data: {
          paymentId: payment.id,
          address: payment.address,
          expectedAmount: payment.amount,
          expiresAt: payment.expiresAt,
          network: payment.network,
        },
      }));

      await step.sendEvent("fan-out-payment-checks", events);

      return {
        message: "Sent check events for all pending payments",
        count: pending.length,
      };
    }
  );

  /**
   * Check an individual payment's status
   * Triggered by the scheduler or manually
   */
  const checkPayment = inngest.createFunction(
    { id: "bitcoin-check-payment" },
    { event: "bitcoin/payment.check" },
    async ({ event, step }: EventContext<"bitcoin/payment.check">) => {
      const { paymentId, address, expectedAmount, expiresAt } = event.data;

      // Check if payment has expired
      const now = Date.now();
      if (now > expiresAt) {
        await step.sendEvent("payment-expired", {
          name: "bitcoin/payment.expired",
          data: {
            paymentId,
            address,
          },
        });
        return { status: "expired", paymentId };
      }

      // Check payment status via provider
      const status = await step.run("check-payment-status", async () => {
        return await provider.checkPaymentStatus(address, expectedAmount);
      });

      // Get current payment state from storage
      const currentPayment = await step.run("get-current-state", async () => {
        return await storage.getPayment(paymentId);
      });

      if (!currentPayment) {
        return { status: "not-found", paymentId };
      }

      // If payment is in mempool and we haven't notified yet
      if (
        status.inMempool &&
        !status.confirmed &&
        currentPayment.status === "pending"
      ) {
        await step.sendEvent("payment-in-mempool", {
          name: "bitcoin/payment.mempool",
          data: {
            paymentId,
            txid: status?.txid || "",
            amount: status.received,
            address,
          },
        });
      }

      // If payment is confirmed with enough confirmations
      if (
        status.confirmed &&
        status.confirmations >= confirmations &&
        currentPayment.status !== "confirmed"
      ) {
        await step.sendEvent("payment-confirmed-event", {
          name: "bitcoin/payment.confirmed",
          data: {
            paymentId,
            txid: status?.txid || "",
            confirmations: status.confirmations,
            amount: status.received,
            address,
          },
        });
      }

      return {
        status: status.confirmed
          ? "confirmed"
          : status.inMempool
          ? "mempool"
          : "pending",
        paymentId,
        received: status.received,
        confirmations: status.confirmations,
      };
    }
  );

  /**
   * Handle payment entering mempool
   */
  const handleMempool = inngest.createFunction(
    { id: "bitcoin-handle-mempool" },
    { event: "bitcoin/payment.mempool" },
    async ({ event, step }: EventContext<"bitcoin/payment.mempool">) => {
      const { paymentId, txid } = event.data;

      // Update storage to mark payment as in mempool
      await step.run("update-payment-mempool", async () => {
        await storage.updatePaymentStatus(paymentId, {
          status: "mempool",
          txid,
        });
      });

      return {
        message: "Payment marked as in mempool",
        paymentId,
        txid,
      };
    }
  );

  /**
   * Handle payment confirmation
   */
  const handleConfirmed = inngest.createFunction(
    { id: "bitcoin-handle-confirmed" },
    { event: "bitcoin/payment.confirmed" },
    async ({ event, step }: EventContext<"bitcoin/payment.confirmed">) => {
      const { paymentId, txid, confirmations } = event.data;

      // Update storage to mark payment as confirmed
      await step.run("update-payment-confirmed", async () => {
        await storage.updatePaymentStatus(paymentId, {
          status: "confirmed",
          txid,
          confirmations,
        });
      });

      return {
        message: "Payment marked as confirmed",
        paymentId,
        txid,
        confirmations,
      };
    }
  );

  /**
   * Handle payment expiration
   */
  const handleExpired = inngest.createFunction(
    { id: "bitcoin-handle-expired" },
    { event: "bitcoin/payment.expired" },
    async ({ event, step }: EventContext<"bitcoin/payment.expired">) => {
      const { paymentId } = event.data;

      // Update storage to mark payment as expired
      await step.run("update-payment-expired", async () => {
        await storage.updatePaymentStatus(paymentId, {
          status: "expired",
        });
      });

      return {
        message: "Payment marked as expired",
        paymentId,
      };
    }
  );

  /**
   * Helper function to calculate next period end based on interval
   */
  function calculateNextPeriodEnd(
    currentEnd: Date,
    interval: string,
    intervalCount: number
  ): Date {
    const nextEnd = new Date(currentEnd);

    switch (interval) {
      case "daily":
        nextEnd.setDate(nextEnd.getDate() + intervalCount);
        break;
      case "weekly":
        nextEnd.setDate(nextEnd.getDate() + 7 * intervalCount);
        break;
      case "monthly":
        nextEnd.setMonth(nextEnd.getMonth() + intervalCount);
        break;
      case "yearly":
        nextEnd.setFullYear(nextEnd.getFullYear() + intervalCount);
        break;
    }

    return nextEnd;
  }

  // Subscription renewal functions (only if storage supports subscriptions)
  const subscriptionFunctions =
    storage.getSubscriptionsNeedingRenewal &&
    storage.getOverdueSubscriptions &&
    storage.getPastDueCandidates &&
    storage.getSubscription &&
    storage.getSubscriptionPlan &&
    storage.updateSubscription &&
    storage.createPaymentIntent
      ? {
          /**
           * Check for subscriptions that need renewal
           * Runs daily (or custom cron) to create renewal payment intents
           * Does NOT optimisticly update the subscription status or dates
           */
          checkSubscriptionRenewals: inngest.createFunction(
            { id: "bitcoin-check-subscription-renewals" },
            { cron: config.subscriptions?.renewalCron || "0 0 * * *" },
            async ({ step }: CronContext) => {
              // Check for subscriptions ending in next 24 hours
              const tomorrow = new Date();
              tomorrow.setDate(tomorrow.getDate() + 1);

              const needingRenewal = await step.run(
                "load-subscriptions-needing-renewal",
                async () => {
                  if (!storage.getSubscriptionsNeedingRenewal) {
                    throw new Error(
                      "getSubscriptionsNeedingRenewal not supported"
                    );
                  }
                  return await storage.getSubscriptionsNeedingRenewal(tomorrow);
                }
              );

              if (needingRenewal.length === 0) {
                return {
                  message: "No subscriptions need renewal",
                  count: 0,
                };
              }

              // Process each subscription renewal
              for (const subscription of needingRenewal) {
                await step.run(
                  `renew-subscription-${subscription.id}`,
                  async () => {
                    if (!storage.getSubscriptionPlan) {
                      throw new Error("getSubscriptionPlan not supported");
                    }

                    const plan = await storage.getSubscriptionPlan(
                      subscription.planId
                    );

                    if (!plan) {
                      console.error(
                        `Plan not found for subscription ${subscription.id}`
                      );
                      return;
                    }

                    // Check if subscription has reached max cycles
                    if (
                      plan.maxCycles &&
                      subscription.cyclesCompleted >= plan.maxCycles
                    ) {
                      if (!storage.updateSubscription) {
                        throw new Error("updateSubscription not supported");
                      }
                      await storage.updateSubscription(subscription.id, {
                        status: "expired",
                      });

                      await step.sendEvent("subscription-max-cycles", {
                        name: "bitcoin/subscription.expired",
                        data: {
                          subscriptionId: subscription.id,
                          planId: subscription.planId,
                          customerId: subscription.customerId,
                          reason: "max_cycles_reached",
                        },
                      });
                      return;
                    }

                    // If last payment intent exists and is still pending, check it
                    if (subscription.lastPaymentIntentId) {
                      const lastIntent = await storage.getPayment(
                        subscription.lastPaymentIntentId
                      );

                      if (lastIntent) {
                        // If the last intent corresponds to the UPCOMING cycle (cycle + 1),
                        // then we have already created a renewal for this cycle.
                        // If it is pending/mempool, we wait.
                        // If it is confirmed, we wait for the webhook to process it.
                        if (
                          lastIntent.billingCycleNumber ===
                          subscription.cyclesCompleted + 1
                        ) {
                          return;
                        }

                        // If it's for the PREVIOUS cycle (or older), or null/expired,
                        // we should proceed to create a NEW renewal.
                        if (
                          lastIntent.status === "pending" ||
                          lastIntent.status === "mempool"
                        ) {
                          // If it's pending but old (wrong cycle?), maybe expire it?
                          // But usually if it's pending it should be for the current target cycle.
                          // If billingCycleNumber is missing (legacy), we might be conservative and wait.
                          if (!lastIntent.billingCycleNumber) {
                            return;
                          }
                        }
                      }
                    }

                    // Create renewal payment intent
                    if (!storage.createPaymentIntent) {
                      throw new Error("createPaymentIntent not supported");
                    }
                    const paymentIntent = await storage.createPaymentIntent({
                      subscriptionId: subscription.id,
                      billingCycleNumber: subscription.cyclesCompleted + 1,
                      customerId: subscription.customerId || undefined,
                      email: subscription.customerEmail || undefined,
                      amountSats: plan.amountSats,
                      memo: `Subscription renewal - ${plan.name} (Cycle ${
                        subscription.cyclesCompleted + 1
                      })`,
                      requiredConfs: confirmations,
                    });

                    // Update lastPaymentIntentId on subscription but NOT status or dates yet
                    if (!storage.updateSubscription) {
                      throw new Error("updateSubscription not supported");
                    }
                    await storage.updateSubscription(subscription.id, {
                      lastPaymentIntentId: paymentIntent.id,
                    });

                    // Send renewal created event (triggers email)
                    await step.sendEvent("subscription-renewal-created", {
                      name: "bitcoin/subscription.renewal_created",
                      data: {
                        subscriptionId: subscription.id,
                        planId: subscription.planId,
                        customerId: subscription.customerId,
                        paymentIntentId: paymentIntent.id,
                        amount: plan.amountSats,
                        cycleNumber: subscription.cyclesCompleted + 1,
                        currentPeriodEnd:
                          subscription.currentPeriodEnd.toISOString(),
                      },
                    });
                  }
                );
              }

              return {
                message: "Processed subscription renewals",
                count: needingRenewal.length,
              };
            }
          ),

          /**
           * Check for subscriptions that are past due
           * Runs periodically to mark active subscriptions as past_due if period ended
           */
          checkPastDueSubscriptions: inngest.createFunction(
            { id: "bitcoin-check-past-due-subscriptions" },
            { cron: "0 0 * * *" }, // Daily check
            async ({ step }: CronContext) => {
              const now = new Date();

              const candidates = await step.run(
                "load-potential-past-due",
                async () => {
                  if (!storage.getPastDueCandidates) {
                    return [];
                  }
                  return await storage.getPastDueCandidates(now);
                }
              );

              if (candidates.length === 0) {
                return {
                  message: "No potential past due subscriptions",
                  count: 0,
                };
              }

              for (const sub of candidates) {
                await step.run(`mark-past-due-${sub.id}`, async () => {
                  if (!storage.updateSubscription) return;

                  // Ideally fetch plan to get amount
                  let amount = 0;
                  if (storage.getSubscriptionPlan) {
                    const plan = await storage.getSubscriptionPlan(sub.planId);
                    if (plan) amount = plan.amountSats;
                  }

                  await storage.updateSubscription(sub.id, {
                    status: "past_due",
                  });

                  // Calculate days past due
                  const daysPastDue = Math.floor(
                    (now.getTime() - sub.currentPeriodEnd.getTime()) /
                      (1000 * 60 * 60 * 24)
                  );

                  await step.sendEvent("subscription-past-due", {
                    name: "bitcoin/subscription.past_due",
                    data: {
                      subscriptionId: sub.id,
                      planId: sub.planId,
                      customerId: sub.customerId,
                      paymentIntentId: sub.lastPaymentIntentId || "",
                      amount,
                      cycleNumber: sub.cyclesCompleted + 1,
                      daysPastDue,
                    },
                  });
                });
              }

              return {
                message: "Processed past due checks",
                count: candidates.length,
              };
            }
          ),

          /**
           * Check for overdue subscriptions (past grace period)
           * Runs every 6 hours to mark subscriptions as expired
           */
          checkOverdueSubscriptions: inngest.createFunction(
            { id: "bitcoin-check-overdue-subscriptions" },
            { cron: "0 */6 * * *" },
            async ({ step }: CronContext) => {
              const gracePeriodDays =
                config.subscriptions?.gracePeriodDays || 3;

              const overdue = await step.run(
                "load-overdue-subscriptions",
                async () => {
                  if (!storage.getOverdueSubscriptions) {
                    throw new Error("getOverdueSubscriptions not supported");
                  }
                  return await storage.getOverdueSubscriptions(gracePeriodDays);
                }
              );

              if (overdue.length === 0) {
                return { message: "No overdue subscriptions", count: 0 };
              }

              // Process each overdue subscription
              for (const subscription of overdue) {
                await step.run(
                  `expire-subscription-${subscription.id}`,
                  async () => {
                    // Mark as expired
                    if (!storage.updateSubscription) {
                      throw new Error("updateSubscription not supported");
                    }
                    await storage.updateSubscription(subscription.id, {
                      status: "expired",
                    });

                    await step.sendEvent("subscription-past-due-expired", {
                      name: "bitcoin/subscription.expired",
                      data: {
                        subscriptionId: subscription.id,
                        planId: subscription.planId,
                        customerId: subscription.customerId,
                        reason: "past_due_expired",
                      },
                    });
                  }
                );
              }

              return {
                message: "Expired overdue subscriptions",
                count: overdue.length,
              };
            }
          ),

          /**
           * Monitor subscription payment confirmations
           * Triggered when a payment is confirmed
           */
          handleSubscriptionPayment: inngest.createFunction(
            { id: "bitcoin-handle-subscription-payment" },
            { event: "bitcoin/payment.confirmed" },
            async ({
              event,
              step,
            }: EventContext<"bitcoin/payment.confirmed">) => {
              const payment = await step.run(
                "get-payment-details",
                async () => {
                  return await storage.getPayment(event.data.paymentId);
                }
              );

              const subscriptionId =
                payment?.subscriptionId ||
                (payment as unknown as { metadata: { subscriptionId: string } })
                  ?.metadata?.subscriptionId;

              if (!subscriptionId) {
                return { message: "Not a subscription payment", skipped: true };
              }

              const result = await step.run(
                "update-subscription-payment",
                async () => {
                  if (
                    !storage.getSubscription ||
                    !storage.getSubscriptionPlan ||
                    !storage.updateSubscription
                  ) {
                    throw new Error(
                      "Subscription storage methods not supported"
                    );
                  }

                  const subscription = await storage.getSubscription(
                    subscriptionId
                  );
                  if (!subscription) throw new Error("Subscription not found");

                  const plan = await storage.getSubscriptionPlan(
                    subscription.planId
                  );
                  if (!plan) throw new Error("Plan not found");

                  const isPendingActivation =
                    subscription.status === "pending_activation";

                  const nextPeriodStart = isPendingActivation
                    ? new Date(subscription.currentPeriodStart)
                    : new Date(subscription.currentPeriodEnd);

                  const nextPeriodEnd = isPendingActivation
                    ? new Date(subscription.currentPeriodEnd)
                    : calculateNextPeriodEnd(
                        subscription.currentPeriodEnd,
                        plan.interval,
                        plan.intervalCount
                      );

                  await storage.updateSubscription(subscriptionId, {
                    status: "active",
                    currentPeriodStart: nextPeriodStart,
                    currentPeriodEnd: nextPeriodEnd,
                    cyclesCompleted: subscription.cyclesCompleted + 1,
                    // Keep lastPaymentIntentId as is (it was the one just paid)
                  });

                  return {
                    subscriptionId,
                    newPeriodEnd: nextPeriodEnd,
                    planId: subscription.planId,
                    customerId: subscription.customerId,
                    cycleNumber: subscription.cyclesCompleted + 1,
                  };
                }
              );

              await step.sendEvent("subscription-renewal-paid", {
                name: "bitcoin/subscription.renewal_paid",
                data: {
                  subscriptionId: result.subscriptionId,
                  planId: result.planId,
                  customerId: result.customerId,
                  paymentIntentId: event.data.paymentId,
                  txid: event.data.txid,
                  amount: event.data.amount,
                  cycleNumber: result.cycleNumber,
                },
              });

              return {
                message: "Subscription payment processed",
                subscriptionId: result.subscriptionId,
              };
            }
          ),
        }
      : {};

  return {
    checkPendingPayments,
    checkPayment,
    handleMempool,
    handleConfirmed,
    handleExpired,
    ...subscriptionFunctions,
  };
}
