// supabase/functions/create-checkout-session/index.ts
import Stripe from "npm:stripe@23.2.0";
import { createClient } from "npm:@supabase/supabase-js@2";

const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY")!);
const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
);

// The server owns the catalog. The browser never sends a Price ID.
const PRICES: Record<string, string> = {
  "starter:month": Deno.env.get("PRICE_STARTER_MONTH")!,
  "starter:year": Deno.env.get("PRICE_STARTER_YEAR")!,
  "pro:month": Deno.env.get("PRICE_PRO_MONTH")!,
  "pro:year": Deno.env.get("PRICE_PRO_YEAR")!,
};

Deno.serve(async (req) => {
  // 1. Who is calling? Read it from the verified token.
  const token = req.headers.get("Authorization")?.replace("Bearer ", "");
  const { data: { user } } = await admin.auth.getUser(token);
  if (!user) return new Response("Unauthorized", { status: 401 });

  // 2. Which organization, and are they allowed to buy for it?
  const { data: profile } = await admin
    .from("profiles")
    .select("org_id, role")
    .eq("id", user.id)
    .single();
  if (!profile || profile.role !== "admin") {
    return new Response("Forbidden", { status: 403 });
  }

  // 3. Which Price? Translate the request into a server-held ID.
  const { tier, interval } = await req.json();
  const priceId = PRICES[`${tier}:${interval}`];
  if (!priceId) return new Response("Unknown plan", { status: 400 });

  // Reuse the Stripe customer if this organization already has one.
  const { data: existing } = await admin
    .from("subscriptions")
    .select("stripe_customer_id")
    .eq("org_id", profile.org_id)
    .maybeSingle();

  const appUrl = Deno.env.get("APP_URL")!;
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price: priceId, quantity: 1 }],
    client_reference_id: profile.org_id,
    ...(existing?.stripe_customer_id
      ? { customer: existing.stripe_customer_id }
      : { customer_email: user.email }),
    // Metadata copied onto the subscription itself, so every later
    // subscription event carries the organization and the tier.
    subscription_data: {
      metadata: { org_id: profile.org_id, tier_key: tier },
    },
    success_url: `${appUrl}/billing?checkout=success`,
    cancel_url: `${appUrl}/billing?checkout=canceled`,
  });

  return Response.json({ url: session.url });
});
