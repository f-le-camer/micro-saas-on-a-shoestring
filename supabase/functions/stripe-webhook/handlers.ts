// supabase/functions/stripe-webhook/handlers.ts
import type Stripe from "npm:stripe@23.2.0";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

const now = () => new Date().toISOString();

// Supabase calls return errors instead of throwing them.
// Throw them ourselves, or a failed write looks like a success.
function ok(result: { error: unknown }) {
  if (result.error) throw result.error;
}

export async function handleEvent(event: Stripe.Event, admin: SupabaseClient) {
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object as Stripe.Checkout.Session;
      const orgId = session.client_reference_id;
      if (!orgId || !session.customer) return;
      ok(await admin.from("subscriptions").upsert(
        { org_id: orgId, stripe_customer_id: session.customer as string, updated_at: now() },
        { onConflict: "org_id" },
      ));
      return;
    }

    case "customer.subscription.created":
    case "customer.subscription.updated": {
      const sub = event.data.object as Stripe.Subscription;
      const orgId = sub.metadata?.org_id;
      if (!orgId) return; // not created by our own checkout

      const item = sub.items.data[0];
      // Depending on your Stripe API version, the period end lives on the
      // subscription or on its first item. Check the version you pinned.
      const periodEnd =
        (item as any)?.current_period_end ?? (sub as any).current_period_end;

      // Recent Stripe API versions schedule a cancellation with a cancel_at date
      // (the portal does), not with cancel_at_period_end. Treat both the same way.
      const cancelScheduled = sub.cancel_at_period_end || sub.cancel_at != null;

      ok(await admin.from("subscriptions").upsert(
        {
          org_id: orgId,
          stripe_customer_id: sub.customer as string,
          stripe_subscription_id: sub.id,
          plan_tier: item?.price?.metadata?.tier_key ?? sub.metadata.tier_key ?? "unknown",
          status: sub.status,
          current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
          cancel_at_period_end: cancelScheduled,
          updated_at: now(),
        },
        { onConflict: "org_id" },
      ));

      // Tell the founder when a customer schedules a cancellation (used in Chapter 11).
      const previous = (event.data as { previous_attributes?: Record<string, unknown> }).previous_attributes;
      const newlyScheduled = previous?.cancel_at_period_end === false || previous?.cancel_at === null;
      if (cancelScheduled && newlyScheduled) {
        const { data: org } = await admin.from("organizations").select("name").eq("id", orgId).single();
        const d = sub.cancellation_details;
        await notifyFounder(
          `Cancellation scheduled: ${org?.name ?? orgId}, plan ${sub.metadata?.tier_key ?? "?"}. ` +
          `Reason: ${d?.feedback ?? "not given"}. ${d?.comment ?? ""}`,
        );
      }
      return;
    }

    case "customer.subscription.deleted": {
      const sub = event.data.object as Stripe.Subscription;
      // Keep the row. A returning customer can resubscribe with the same Stripe customer ID.
      ok(await admin.from("subscriptions")
        .update({ status: "canceled", plan_tier: "free", cancel_at_period_end: false, updated_at: now() })
        .eq("stripe_subscription_id", sub.id));
      return;
    }

    case "invoice.payment_failed": {
      const invoice = event.data.object as Stripe.Invoice;
      ok(await admin.from("subscriptions")
        .update({ status: "past_due", updated_at: now() })
        .eq("stripe_customer_id", invoice.customer as string));
      return;
    }
  }
}

// Alert helper, same file. Slack accepts { text }; Discord expects { content }.
async function notifyFounder(text: string) {
  const url = Deno.env.get("FOUNDER_ALERT_WEBHOOK");
  if (!url) return;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
    });
  } catch (err) {
    // A failed notification must never fail the webhook and trigger a Stripe retry.
    console.error("Founder alert failed", (err as Error).message);
  }
}
