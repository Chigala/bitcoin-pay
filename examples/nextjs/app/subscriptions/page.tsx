"use client";

import { useState } from "react";
import {
  useSubscriptionPlans,
  useCreateSubscription,
  createPaymentClient,
} from "@bitcoin-pay/core/react";

export default function SubscriptionsPage() {
  const [email, setEmail] = useState("");
  const [selectedPlanId, setSelectedPlanId] = useState<string>("");
  const plansQuery = useSubscriptionPlans();
  const createSubscriptionMutation = useCreateSubscription();

  const isCreating = createSubscriptionMutation.isPending;
  const creationError =
    createSubscriptionMutation.error instanceof Error
      ? createSubscriptionMutation.error.message
      : "";

  const handleSubscribe = async () => {
    if (!selectedPlanId) return;

    try {
      const result = await createSubscriptionMutation.createSubscription({
        planId: selectedPlanId,
        customerEmail: email || undefined,
        createMagicLink: true,
        magicLinkTTLHours: 24,
      });

      if (result.magicLink) {
        window.location.href = result.magicLink.url;
      } else if (result.subscription.lastPaymentIntentId) {
        const client = createPaymentClient();
        const magicLink = await client.createMagicLink(
          result.subscription.lastPaymentIntentId,
          24
        );
        window.location.href = magicLink.url;
      } else {
        alert("Subscription created without payment required.");
      }
    } catch (error) {
      console.error("Subscription creation failed", error);
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 py-12 px-4">
      <div className="max-w-4xl mx-auto">
        <h1 className="text-3xl font-bold text-gray-900 mb-8">
          Subscription Test
        </h1>

        <div className="bg-white rounded-lg shadow-lg p-8 mb-8">
          <h2 className="text-xl font-semibold text-gray-900 mb-4">
            Select a Plan
          </h2>

          {plansQuery.isPending && <p>Loading plans...</p>}
          {plansQuery.error && (
            <p className="text-red-600">
              Error loading plans: {plansQuery.error.message}
            </p>
          )}

          <div className="grid gap-4 md:grid-cols-3 mb-6">
            {plansQuery.plans.map((plan) => (
              <div
                key={plan.id}
                role="button"
                tabIndex={0}
                onClick={() => setSelectedPlanId(plan.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    setSelectedPlanId(plan.id);
                  }
                }}
                className={`border rounded-lg p-4 cursor-pointer transition ${
                  selectedPlanId === plan.id
                    ? "border-orange-500 bg-orange-50 ring-2 ring-orange-200"
                    : "border-gray-200 hover:border-orange-300"
                }`}
              >
                <h3 className="font-bold text-lg">{plan.name}</h3>
                <p className="text-gray-600 text-sm mb-2">
                  {plan.description || "No description"}
                </p>
                <p className="font-mono font-semibold">
                  {plan.amountSats.toLocaleString()} sats / {plan.interval}
                </p>
              </div>
            ))}
          </div>

          <div className="space-y-4 max-w-md">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                Customer Email
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-orange-500 focus:border-transparent"
                placeholder="subscriber@example.com"
              />
            </div>

            <button
              type="button"
              onClick={handleSubscribe}
              disabled={!selectedPlanId || isCreating}
              className="w-full bg-orange-600 text-white py-3 px-6 rounded-lg font-semibold hover:bg-orange-700 disabled:bg-gray-400 disabled:cursor-not-allowed transition"
            >
              {isCreating ? "Creating..." : "Subscribe & Pay"}
            </button>

            {creationError && (
              <p className="text-red-600 text-sm mt-2">{creationError}</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
