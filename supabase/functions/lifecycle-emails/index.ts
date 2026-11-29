// supabase/functions/lifecycle-emails/index.ts
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);
const APP_URL = Deno.env.get("APP_URL")!;
const FOUNDER = Deno.env.get("FOUNDER_NAME") ?? "";

type Candidate = { org_id: string; email: string; first_name: string; kind: string; ref: string };
type Mail = { subject: string; text: string };

const hi = (c: Candidate) => `Hi ${c.first_name || "there"},`;
const optOut = "If you would rather not get emails like this, just reply and tell me.";

const TEMPLATES: Record<string, (c: Candidate) => Mail> = {
  activation_nudge: (c) => ({
    subject: "Quick question about your first contract",
    text: `${hi(c)}\n\nI saw you signed up for ContractClarity but haven't analyzed a contract yet. Usually that means the upload tripped on something, or it wasn't clear where to start.\n\nIf you're stuck, just reply to this email. I read every message.\n\n${optOut}\n\n${FOUNDER}`,
  }),
  dunning_1: (c) => ({
    subject: "A quick heads-up about your ContractClarity payment",
    text: `${hi(c)}\n\nYour latest payment didn't go through. Nothing is interrupted, and we'll keep trying. You can update your card here: ${APP_URL}/billing\n\n${FOUNDER}`,
  }),
  dunning_2: (c) => ({
    subject: "Your ContractClarity payment still hasn't gone through",
    text: `${hi(c)}\n\nWe tried your card again and it was declined. If it isn't updated, new analyses will pause in a few days. Your contracts and reports stay safe either way.\n\nUpdate your card: ${APP_URL}/billing\n\n${FOUNDER}`,
  }),
  dunning_3: (c) => ({
    subject: "Last reminder: your ContractClarity account will pause soon",
    text: `${hi(c)}\n\nYour payment is still outstanding, and your account will pause in about two days. Your data stays safe, and you can restart at any time by updating your card: ${APP_URL}/billing\n\nIf something is wrong on our side, reply to this email.\n\n${FOUNDER}`,
  }),
  quiet_21d: (c) => ({
    subject: "Anything I can help with?",
    text: `${hi(c)}\n\nI noticed your team hasn't run an analysis in a few weeks. If something isn't working, or ContractClarity isn't as useful as you hoped, I'd genuinely like to know. Just reply with a line or two.\n\n${optOut}\n\n${FOUNDER}`,
  }),
};

Deno.serve(async (req) => {
  if (req.headers.get("x-cron-secret") !== Deno.env.get("CRON_SECRET")) {
    return new Response("Forbidden", { status: 403 });
  }

  const { data, error } = await admin.rpc("lifecycle_candidates");
  if (error) return new Response("Query failed", { status: 500 });

  let sent = 0, skipped = 0, failed = 0;
  for (const c of (data ?? []) as Candidate[]) {
    // Claim first. The unique key means a second claim fails, so no duplicate email.
    const { error: claimError } = await admin
      .from("email_log").insert({ org_id: c.org_id, kind: c.kind, ref: c.ref });
    if (claimError) { skipped++; continue; }

    const { subject, text } = TEMPLATES[c.kind](c);
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: Deno.env.get("EMAIL_FROM"),
        reply_to: Deno.env.get("FOUNDER_EMAIL"),   // replies land in your own inbox
        to: c.email,
        subject,
        text,
      }),
    });

    if (!res.ok) {
      // Release the claim so the next daily run tries again.
      await admin.from("email_log").delete()
        .eq("org_id", c.org_id).eq("kind", c.kind).eq("ref", c.ref);
      failed++;
      continue;
    }
    sent++;
  }
  return Response.json({ sent, skipped, failed });
});
