import type { StorageAdapter } from "./adapter";
import type {
  SubscriptionPlan,
  Subscription,
  CreateSubscriptionPlanInput,
  SubscriptionFilters,
} from "./subscription";

export interface SubscriptionPlanStorage {
  createSubscriptionPlan(plan: SubscriptionPlan): Promise<SubscriptionPlan>;
  getSubscriptionPlan(planId: string): Promise<SubscriptionPlan | null>;
  updateSubscriptionPlan(
    planId: string,
    updates: Partial<SubscriptionPlan>
  ): Promise<SubscriptionPlan>;
  upsertSubscriptionPlan(
    plan: CreateSubscriptionPlanInput
  ): Promise<SubscriptionPlan>;
  listSubscriptionPlans(activeOnly?: boolean): Promise<SubscriptionPlan[]>;
}

export interface SubscriptionRecordStorage {
  createSubscription(
    subscription: Omit<Subscription, "id" | "createdAt" | "updatedAt">
  ): Promise<Subscription>;
  getSubscription(subscriptionId: string): Promise<Subscription | null>;
  updateSubscription(
    subscriptionId: string,
    updates: Partial<Subscription>
  ): Promise<Subscription>;
  listSubscriptions(filters: SubscriptionFilters): Promise<Subscription[]>;
}

export interface SubscriptionAutomationStorage {
  getSubscriptionsNeedingRenewal(beforeDate: Date): Promise<Subscription[]>;
  getExpiredSubscriptions(beforeDate: Date): Promise<Subscription[]>;
  getOverdueSubscriptions(gracePeriodDays: number): Promise<Subscription[]>;
  getPastDueCandidates(beforeDate: Date): Promise<Subscription[]>;
}

export type SubscriptionStorageAdapter = StorageAdapter &
  SubscriptionPlanStorage &
  SubscriptionRecordStorage &
  SubscriptionAutomationStorage;
