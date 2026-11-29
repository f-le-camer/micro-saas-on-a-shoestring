// supabase/functions/analyze-contract/index.ts
import { createClient } from "npm:@supabase/supabase-js@2";
import { extractContractText, UserFacingError } from "./extract.ts";
import { SYSTEM_PROMPT, parseAnalysis } from "./analysis.ts";

const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);
const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY")!;
const MODEL_NAME = Deno.env.get("MODEL_NAME")!; // never hardcode a model ID
const MODEL_TIMEOUT_MS = Number(Deno.env.get("MODEL_TIMEOUT_MS") ?? 90_000);

const cors = {
  "Access-Control-Allow-Origin": Deno.env.get("APP_URL")!,
  "Access-Control-Allow-Headers": "authorization, content-type",
};
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });

  // 1. Who is calling, and for which organization?
  const token = req.headers.get("Authorization")?.replace("Bearer ", "");
  const { data: { user } } = await admin.auth.getUser(token);
  if (!user) return reply({ error: "Please sign in again." }, 401);

  const { data: profile } = await admin
    .from("profiles").select("org_id").eq("id", user.id).single();
  if (!profile) return reply({ error: "No organization found." }, 403);
  const orgId = profile.org_id;

  const { documentId } = await req.json().catch(() => ({}));
  if (typeof documentId !== "string") return reply({ error: "Missing document." }, 400);

  // 2. Take the document, only if it is ours and idle. This is one atomic
  //    statement, so two quick clicks cannot both start an analysis.
  const { data: doc } = await admin
    .from("documents")
    .update({ status: "processing", error_message: null, processing_started_at: new Date().toISOString() })
    .eq("id", documentId)
    .eq("org_id", orgId)
    .in("status", ["pending", "failed"])
    .select("id, file_path")
    .maybeSingle();
  if (!doc) {
    return reply({ error: "This document is unavailable or already being analyzed." }, 409);
  }

  let scanClaimed = false;
  try {
    // 3. Read and validate the file. It costs nothing, so it goes first.
    const { data: file, error: downloadError } = await admin.storage
      .from("contracts").download(doc.file_path);
    if (downloadError || !file) throw new Error("Could not download the file");
    const text = await extractContractText(new Uint8Array(await file.arrayBuffer()));

    // 4. Claim one scan: plan check and quota in a single atomic step (next step).
    const { data: claim, error: claimError } = await admin.rpc("claim_scan", { p_org_id: orgId });
    if (claimError) throw claimError;
    if (!claim.allowed) {
      // Not a failure: put the document back so it can run after an upgrade.
      await admin.from("documents").update({ status: "pending" }).eq("id", doc.id);
      return reply({ error: claim.reason, code: claim.code ?? "upgrade_required" }, 403);
    }
    scanClaimed = true;

    // 5. Ask the model, with a hard deadline.
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
      body: JSON.stringify({
        model: MODEL_NAME,
        max_tokens: 8000,
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: `<contract>
${text}
</contract>` }],
      }),
    });
    if (!response.ok) throw new Error(`Model API error ${response.status}`);
    const aiData = await response.json();
    // A reply cut off by the token limit is incomplete JSON. Say so plainly.
    if (aiData.stop_reason === "max_tokens") throw new Error("Model output was cut off (max_tokens)");
    // The reply is a list of blocks. A model may start with a thinking block, so
    // gather every text block instead of reading only the first one.
    const output = (aiData.content ?? [])
      .filter((b: { type: string }) => b.type === "text")
      .map((b: { text: string }) => b.text)
      .join("");
    const analysis = parseAnalysis(output, text);

    // 6. Save the report and close the document.
    const { data: saved, error: saveError } = await admin
      .from("analyses")
      .insert({
        document_id: doc.id,
        org_id: orgId,
        risk_score: analysis.riskScore,
        executive_summary: analysis.executiveSummary,
        flagged_clauses: analysis.flaggedClauses,
        model: MODEL_NAME,
      })
      .select()
      .single();
    if (saveError) throw saveError;
    await admin.from("documents").update({ status: "completed" }).eq("id", doc.id);
    await admin.from("activity_events").insert({
      org_id: orgId,
      user_id: user.id,
      kind: "analysis_completed",
    });

    return reply(saved);
  } catch (err) {
    // Whatever went wrong: refund the scan, record the failure, speak plainly.
    if (scanClaimed) await admin.rpc("release_scan", { p_org_id: orgId });

    const timedOut = err instanceof DOMException && err.name === "TimeoutError";
    const message = err instanceof UserFacingError
      ? err.message
      : timedOut
      ? "The analysis took too long. You were not charged. Please try again."
      : "Something went wrong on our side. You were not charged. Please try again.";

    console.error("analyze-contract failed", { documentId, name: (err as Error)?.name, message: (err as Error)?.message });
    await admin.from("documents").update({ status: "failed", error_message: message }).eq("id", doc.id);
    return reply({ error: message }, err instanceof UserFacingError ? err.status : timedOut ? 504 : 500);
  }
});
