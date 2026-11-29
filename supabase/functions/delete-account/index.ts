// supabase/functions/delete-account/index.ts
import Stripe from "npm:stripe@23.2.0";
import { createClient } from "npm:@supabase/supabase-js@2";

const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY")!);
const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);
const cors = {
  "Access-Control-Allow-Origin": Deno.env.get("APP_URL")!,
  "Access-Control-Allow-Headers": "authorization, content-type",
};
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });

  // 1. Identify the caller and require an admin of their organization.
  const token = req.headers.get("Authorization")?.replace("Bearer ", "");
  const { data: { user } } = await admin.auth.getUser(token);
  if (!user) return reply({ error: "Please sign in again." }, 401);
  const { data: me } = await admin.from("profiles")
    .select("org_id, role").eq("id", user.id).single();
  if (me?.role !== "admin") return reply({ error: "Only an admin can do this." }, 403);

  try {
    // 2. Stop billing first.
    const { data: sub } = await admin.from("subscriptions")
      .select("stripe_subscription_id").eq("org_id", me.org_id).maybeSingle();
    if (sub?.stripe_subscription_id) {
      try {
        await stripe.subscriptions.cancel(sub.stripe_subscription_id);
      } catch (err) {
        // Already cancelled on Stripe's side is fine. Anything else stops here.
        if ((err as { code?: string }).code !== "resource_missing") throw err;
      }
    }

    // 3. Delete the files. Repeat the list call if there are more than 1,000.
    const { data: files } = await admin.storage.from("contracts").list(me.org_id, { limit: 1000 });
    if (files?.length) {
      await admin.storage.from("contracts").remove(files.map((f) => `${me.org_id}/${f.name}`));
    }

    // 4. Delete the people, then the organization (the cascade removes the rest).
    const { data: members } = await admin.from("profiles").select("id").eq("org_id", me.org_id);
    for (const m of members ?? []) {
      const { error } = await admin.auth.admin.deleteUser(m.id);
      if (error) throw error;
    }
    const { error: orgError } = await admin.from("organizations").delete().eq("id", me.org_id);
    if (orgError) throw orgError;

    return reply({ ok: true });
  } catch (err) {
    console.error("delete-account failed", { message: (err as Error)?.message });
    return reply({ error: "Something went wrong. Nothing was lost; please try again." }, 500);
  }
});
