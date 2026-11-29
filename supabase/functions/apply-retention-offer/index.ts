// supabase/functions/apply-retention-offer/index.ts (after the same auth and admin checks)
// Claim the offer first, atomically, so a double click cannot apply it twice.
const { data: claimed } = await admin
  .from("subscriptions")
  .update({ retention_offer_used: true })
  .eq("org_id", profile.org_id)
  .eq("retention_offer_used", false)
  .select("stripe_subscription_id")
  .maybeSingle();
if (!claimed?.stripe_subscription_id) return new Response("Not eligible", { status: 409 });

try {
  await stripe.subscriptions.update(claimed.stripe_subscription_id, {
    discounts: [{ coupon: Deno.env.get("RETENTION_COUPON_ID")! }],
    cancel_at_period_end: false,   // the customer stays
  });
} catch (err) {
  await admin.from("subscriptions").update({ retention_offer_used: false }).eq("org_id", profile.org_id);
  throw err;
}
return Response.json({ ok: true });
