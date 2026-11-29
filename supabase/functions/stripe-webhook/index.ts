// supabase/functions/stripe-webhook/index.ts
import Stripe from "npm:stripe@23.2.0";
import { createClient } from "npm:@supabase/supabase-js@2";
import { handleEvent } from "./handlers.ts";

const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY")!);
const cryptoProvider = Stripe.createSubtleCryptoProvider();
const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
);

Deno.serve(async (req) => {
  const signature = req.headers.get("stripe-signature");
  if (!signature) return new Response("Missing signature", { status: 400 });

  const body = await req.text(); // raw text, not req.json()

  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(
      body,
      signature,
      Deno.env.get("STRIPE_WEBHOOK_SECRET")!,
      undefined,
      cryptoProvider,
    );
  } catch (_err) {
    return new Response("Invalid signature", { status: 400 });
  }

  // Protection 2: claim the event ID before doing any work.
  const { error: claimError } = await admin
    .from("processed_webhook_events")
    .insert({ event_id: event.id });

  if (claimError) {
    // 23505 = unique violation: we already handled this event.
    if (claimError.code === "23505") {
      return new Response("Already processed", { status: 200 });
    }
    return new Response("Database error", { status: 500 });
  }

  try {
    await handleEvent(event, admin);
  } catch (err) {
    console.error("Webhook handler failed", event.id, err);
    // Release the claim so Stripe's retry can run the work again.
    await admin.from("processed_webhook_events").delete().eq("event_id", event.id);
    return new Response("Handler error", { status: 500 });
  }

  return new Response("ok", { status: 200 });
});
