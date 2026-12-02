import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import Stripe from "stripe";
import { z } from "zod";
import type { Database } from "@/integrations/supabase/types";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";
import { authenticateRequest, type AuthContext } from "@/integrations/supabase/auth-middleware";
import { isServerSupabaseAdminConfigured } from "@/integrations/supabase/config";
import { ENGINE_MAP, TOKEN_PACKS } from "./engines";
import { computeClient, estimateValueSaved, type EngineResult } from "./engine-compute";
import { computeNextRunAt, previewSandbox, signPreviewToken } from "./preview-sandbox";
import { isSafePublicHttpUrl } from "./url-safety";

const AI_PROMPTS: Record<string, string> = {
  "codegen-orchestrator":
    "You are CodeGen Orchestrator. Return production-grade, commented code for the request. One short explanation line, then a single fenced code block.",
  "refactoring-engine":
    "You are an autonomous refactoring engine. Refactor the user's code for clarity, safety and performance without changing behavior. Return ONLY the refactored code, no fences, no commentary.",
};

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function getSafeOrigin(request: Request): string {
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
  const proto =
    request.headers.get("x-forwarded-proto") ||
    (request.url.startsWith("https:") ? "https" : "http");
  if (host) return `${proto}://${host}`;
  return new URL(request.url).origin;
}

function assertSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  if (!origin) return;
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
  if (!host) return;
  try {
    const parsed = new URL(origin);
    if (parsed.host !== host) {
      throw new Error("Cross-origin request blocked");
    }
  } catch (err) {
    if (err instanceof Error && err.message === "Cross-origin request blocked") throw err;
    throw new Error("Invalid Origin header");
  }
}

export async function spendUserTokens(
  ctx: { supabase: SupabaseClient<Database> | null; userId: string; isSyntheticDemo: boolean },
  engineId: string,
  cost: number,
): Promise<number> {
  if (ctx.isSyntheticDemo || !ctx.supabase) {
    return previewSandbox.spendTokens(ctx.userId, cost, engineId);
  }
  const { data, error } = await ctx.supabase.rpc("spend_tokens", {
    _user_id: ctx.userId,
    _amount: cost,
    _engine_id: engineId,
  });
  if (error) {
    if (error.message.includes("insufficient_tokens")) throw new Error("INSUFFICIENT_TOKENS");
    throw new Error(error.message);
  }
  return data as number;
}

export async function refundUserTokens(
  ctx: { supabase: SupabaseClient<Database> | null; userId: string; isSyntheticDemo: boolean },
  engineName: string,
  cost: number,
): Promise<void> {
  if (ctx.isSyntheticDemo || !ctx.supabase) {
    previewSandbox.grantTokens(ctx.userId, cost, "refund", `Refund: ${engineName} run failed`);
    return;
  }
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  await supabaseAdmin.rpc("grant_tokens", {
    _user_id: ctx.userId,
    _amount: cost,
    _kind: "refund",
    _note: `Refund: ${engineName} run failed`,
  });
}

export async function recordEngineRunRow(
  ctx: { supabase: SupabaseClient<Database> | null; userId: string; isSyntheticDemo: boolean },
  args: {
    engineId: string;
    input: string;
    result: EngineResult;
    cost: number;
    scheduledRunId?: string | null;
  },
): Promise<void> {
  const valueSaved =
    args.result.valueSaved ?? estimateValueSaved(args.engineId, args.input, args.result);
  const enriched: EngineResult = { ...args.result, valueSaved };
  const encoded = JSON.stringify(enriched);
  if (encoded.length > 200000) {
    throw new Error("Result exceeds the storage limit. Reduce the input and try again.");
  }

  if (ctx.isSyntheticDemo || !ctx.supabase) {
    previewSandbox.recordRun({
      user_id: ctx.userId,
      engine_id: args.engineId,
      prompt: args.input,
      result: encoded,
      tokens_spent: args.cost,
      manual_hours_saved: valueSaved.manualHoursSaved,
      api_dollars_saved: valueSaved.apiDollarsSaved,
      scheduled_run_id: args.scheduledRunId ?? null,
    });
    return;
  }

  const { error } = await ctx.supabase.from("engine_runs").insert({
    user_id: ctx.userId,
    engine_id: args.engineId,
    prompt: args.input,
    result: encoded,
    tokens_spent: args.cost,
    manual_hours_saved: valueSaved.manualHoursSaved,
    api_dollars_saved: valueSaved.apiDollarsSaved,
    scheduled_run_id: args.scheduledRunId ?? null,
  });
  if (error) throw new Error("The result could not be saved.");
}

export async function executeServerOrAiEngine(
  ctx: { supabase: SupabaseClient<Database> | null; userId: string; isSyntheticDemo: boolean },
  engineId: string,
  prompt: string,
  scheduledRunId?: string | null,
): Promise<{ result: EngineResult; balance: number }> {
  const engine = ENGINE_MAP.get(engineId);
  if (!engine || (engine.mode !== "server" && engine.mode !== "ai")) {
    throw new Error("Unknown engine");
  }

  const balance = await spendUserTokens(ctx, engine.id, engine.tokenCost);
  let result: EngineResult;

  try {
    if (engine.id === "prior-art-validator") {
      const hash = await sha256(prompt);
      let prevRows: { result: string | null; created_at: string }[] = [];

      if (ctx.isSyntheticDemo || !ctx.supabase) {
        prevRows = previewSandbox.runs
          .filter((r) => r.user_id === ctx.userId && r.engine_id === engine.id)
          .map((r) => ({ result: r.result, created_at: r.created_at }));
      } else {
        const { data: prev } = await ctx.supabase
          .from("engine_runs")
          .select("result, created_at")
          .eq("user_id", ctx.userId)
          .eq("engine_id", engine.id);
        prevRows = prev ?? [];
      }

      const matches = prevRows.filter((r) => {
        try {
          if (!r.result) return false;
          return JSON.parse(r.result)?.output?.sha256 === hash;
        } catch {
          return false;
        }
      });

      const base: Omit<EngineResult, "valueSaved"> = {
        status: matches.length ? "fail" : "pass",
        summary: matches.length
          ? `Match: identical to ${matches.length} stored baseline(s).`
          : `No match among ${prevRows.length} stored baselines. Stored as new baseline.`,
        output: {
          sha256: hash,
          bytes: new TextEncoder().encode(prompt).length,
          matchedAt: matches.map((m) => m.created_at),
        },
      };
      result = { ...base, valueSaved: estimateValueSaved(engine.id, prompt, base) };
    } else if (engine.id === "edge-latency-matrix") {
      const urls = prompt.split(/\s+/).filter(Boolean).slice(0, 10);
      const rows = [];
      for (const u of urls) {
        const safeCheck = isSafePublicHttpUrl(u);
        if (!safeCheck.ok) {
          rows.push({ url: u, error: safeCheck.reason });
          continue;
        }
        const times: number[] = [];
        let status = 0;
        for (let i = 0; i < 3; i++) {
          const t = Date.now();
          try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 5000);
            const res = await fetch(safeCheck.url.toString(), {
              method: "GET",
              redirect: "manual",
              signal: controller.signal,
            });
            clearTimeout(timer);
            status = res.status;
            await res.body?.cancel();
          } catch {
            status = -1;
          }
          times.push(Date.now() - t);
        }
        rows.push({
          url: safeCheck.url.toString(),
          status,
          minMs: Math.min(...times),
          avgMs: Math.round(times.reduce((a, b) => a + b, 0) / 3),
          maxMs: Math.max(...times),
        });
      }
      const base: Omit<EngineResult, "valueSaved"> = {
        status: "info",
        summary: `Probed ${rows.length} URL(s), 3 requests each.`,
        output: rows,
      };
      result = { ...base, valueSaved: estimateValueSaved(engine.id, prompt, base) };
    } else {
      // AI engine: codegen-orchestrator or refactoring-engine
      if (!process.env["LOVABLE_API_KEY"]) {
        if (ctx.isSyntheticDemo) {
          const previewText =
            engine.id === "refactoring-engine"
              ? prompt
                  .split(/\r?\n/)
                  .map((line) => line.replace(/\bvar\b/g, "const"))
                  .join("\n")
              : `// Preview Mode output (configure LOVABLE_API_KEY for live LLM generation)\nexport function generatedTask(input: string): string {\n  return input.trim();\n}\n`;
          const base: Omit<EngineResult, "valueSaved"> = {
            status: "info",
            summary: "Preview Mode synthesis (configure LOVABLE_API_KEY for live AI Gateway).",
            output: { text: previewText, isSyntheticDemo: true },
          };
          result = { ...base, valueSaved: estimateValueSaved(engine.id, prompt, base) };
        } else {
          throw new Error("LOVABLE_API_KEY is not configured for AI engine execution.");
        }
      } else {
        const { generateResponse } = await import("@lovable.dev/ai-gateway");
        const res = await generateResponse({
          model: "openai/gpt-6-astra",
          instructions: AI_PROMPTS[engine.id] ?? null,
          input: prompt,
        });
        const text = (
          (
            res as {
              output?: Array<{ type: string; content?: Array<{ type: string; text?: string }> }>;
            }
          ).output ?? []
        )
          .flatMap((o) => (o.type === "message" ? (o.content ?? []) : []))
          .filter((c) => c.type === "output_text")
          .map((c) => c.text ?? "")
          .join("");
        const base: Omit<EngineResult, "valueSaved"> = {
          status: "info",
          summary: "Generated by AI.",
          output: { text },
        };
        result = { ...base, valueSaved: estimateValueSaved(engine.id, prompt, base) };
      }
    }

    await recordEngineRunRow(ctx, {
      engineId: engine.id,
      input: prompt,
      result,
      cost: engine.tokenCost,
      scheduledRunId: scheduledRunId ?? null,
    });
  } catch (err) {
    await refundUserTokens(ctx, engine.name, engine.tokenCost);
    throw err;
  }

  return { result: JSON.parse(JSON.stringify(result)) as EngineResult, balance };
}

export async function executeScheduledRunRecord(
  ctx: { supabase: SupabaseClient<Database> | null; userId: string; isSyntheticDemo: boolean },
  schedule: {
    id: string;
    user_id: string;
    engine_id: string;
    frequency: "daily" | "weekly";
    prompt: string;
    params: Record<string, string>;
  },
): Promise<{ ok: boolean; status: string; error?: string; balance?: number }> {
  const engine = ENGINE_MAP.get(schedule.engine_id);
  const nowIso = new Date().toISOString();
  const nextRunAt = computeNextRunAt(schedule.frequency);

  const updateSchedule = async (status: string, errorMsg: string | null) => {
    if (ctx.isSyntheticDemo || !ctx.supabase) {
      const existing = previewSandbox.scheduledRuns.get(schedule.id);
      if (existing) {
        existing.last_run_at = nowIso;
        existing.last_status = status;
        existing.last_error = errorMsg;
        existing.next_run_at = nextRunAt;
        existing.updated_at = nowIso;
      }
      return;
    }
    await ctx.supabase
      .from("scheduled_runs")
      .update({
        last_run_at: nowIso,
        last_status: status,
        last_error: errorMsg,
        next_run_at: nextRunAt,
        updated_at: nowIso,
      })
      .eq("id", schedule.id)
      .eq("user_id", schedule.user_id);
  };

  if (!engine) {
    await updateSchedule("failed_error", "Unknown engine");
    return { ok: false, status: "failed_error", error: "Unknown engine" };
  }

  if (engine.mode === "connection") {
    const msg = engine.connectionNote ?? "External integration not connected";
    await updateSchedule("failed_error", msg);
    return { ok: false, status: "failed_error", error: msg };
  }

  // Fail closed if insufficient balance BEFORE running engine
  let currentBalance = 0;
  if (ctx.isSyntheticDemo || !ctx.supabase) {
    currentBalance = previewSandbox.balances.get(schedule.user_id) ?? 0;
  } else {
    const { data: balRow } = await ctx.supabase
      .from("token_balances")
      .select("balance")
      .eq("user_id", schedule.user_id)
      .maybeSingle();
    currentBalance = balRow?.balance ?? 0;
  }

  if (currentBalance < engine.tokenCost) {
    const msg = `Insufficient balance (${currentBalance} < ${engine.tokenCost} tokens)`;
    await updateSchedule("failed_insufficient_tokens", msg);
    return { ok: false, status: "failed_insufficient_tokens", error: msg, balance: currentBalance };
  }

  try {
    if (engine.mode === "client") {
      const result = await computeClient(engine.id, schedule.prompt, schedule.params);
      const newBalance = await spendUserTokens(ctx, engine.id, engine.tokenCost);
      try {
        const storedInput =
          engine.id === "keyharbor" || engine.id === "scopeshield"
            ? "[Sensitive scheduled input omitted]"
            : JSON.stringify({ text: schedule.prompt, params: schedule.params, scheduled: true });
        await recordEngineRunRow(ctx, {
          engineId: engine.id,
          input: storedInput,
          result,
          cost: engine.tokenCost,
          scheduledRunId: schedule.id,
        });
      } catch (err) {
        await refundUserTokens(ctx, engine.name, engine.tokenCost);
        throw err;
      }
      await updateSchedule("success", null);
      return { ok: true, status: "success", balance: newBalance };
    }

    const res = await executeServerOrAiEngine(ctx, engine.id, schedule.prompt, schedule.id);
    await updateSchedule("success", null);
    return { ok: true, status: "success", balance: res.balance };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Scheduled execution failed";
    const status = msg === "INSUFFICIENT_TOKENS" ? "failed_insufficient_tokens" : "failed_error";
    await updateSchedule(status, msg);
    return { ok: false, status, error: msg };
  }
}

export async function claimUserStarterGrant(ctx: AuthContext): Promise<{
  claimed: boolean;
  granted: number;
  balance: number;
}> {
  if (ctx.isSyntheticDemo || !ctx.supabase) {
    return previewSandbox.claimStarterGrant(ctx.userId, ctx.userEmail ?? "operator@preview.local");
  }
  const { data, error } = await ctx.supabase.rpc(
    "claim_starter_grant",
    ctx.userEmail ? { _email: ctx.userEmail } : {},
  );
  if (error) {
    // Fallback read if RPC hasn't been applied yet
    const { data: bal } = await ctx.supabase
      .from("token_balances")
      .select("balance")
      .eq("user_id", ctx.userId)
      .maybeSingle();
    return { claimed: false, granted: 0, balance: bal?.balance ?? 0 };
  }
  const parsed = (data ?? {}) as { claimed?: boolean; granted?: number; balance?: number };
  return {
    claimed: Boolean(parsed.claimed),
    granted: Number(parsed.granted ?? 0),
    balance: Number(parsed.balance ?? 0),
  };
}

export async function handleApiRoute(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/api/health" && request.method === "GET") {
    return Response.json({
      ok: true,
      supabaseConfigured: isServerSupabaseAdminConfigured() || Boolean(process.env["SUPABASE_URL"]),
      stripeConfigured: Boolean(
        process.env["STRIPE_SECRET_KEY"] && process.env["STRIPE_WEBHOOK_SECRET"],
      ),
    });
  }

  if (path === "/api/preview/auth" && request.method === "POST") {
    if (process.env["SUPABASE_URL"] && process.env["SUPABASE_PUBLISHABLE_KEY"]) {
      return Response.json(
        { error: "Preview auth disabled when Supabase is configured" },
        { status: 404 },
      );
    }
    try {
      assertSameOrigin(request);
      const body = z
        .object({
          action: z.enum(["signup", "signin"]),
          email: z.string().email(),
          password: z.string().min(6).max(200),
        })
        .parse(await request.json());

      const res =
        body.action === "signup"
          ? previewSandbox.signUp(body.email, body.password)
          : previewSandbox.signIn(body.email, body.password);

      const token = signPreviewToken(res.userId, res.email);
      return Response.json({
        session: {
          access_token: token,
          user: { id: res.userId, email: res.email },
          isSyntheticDemo: true,
        },
        granted: res.granted,
        balance: res.balance,
      });
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : "Authentication failed" },
        { status: 400 },
      );
    }
  }

  if (path === "/api/stripe/checkout" && request.method === "POST") {
    try {
      assertSameOrigin(request);
      const auth = await authenticateRequest(request);
      const { packId } = z.object({ packId: z.string() }).parse(await request.json());
      const pack = TOKEN_PACKS.find((p) => p.id === packId);
      if (!pack) {
        return Response.json({ error: "Unknown token pack" }, { status: 400 });
      }

      const stripeSecretKey = process.env["STRIPE_SECRET_KEY"];
      if (!stripeSecretKey) {
        if (auth.isSyntheticDemo) {
          const fulfilled = previewSandbox.fulfillStripeCheckout({
            eventId: `evt_preview_${randomUUID()}`,
            userId: auth.userId,
            packId: pack.id,
            sessionId: `cs_preview_${randomUUID()}`,
          });
          return Response.json({
            mode: "preview_demo",
            isSyntheticDemo: true,
            tokens: fulfilled.tokens,
            balance: fulfilled.balance,
          });
        }
        return Response.json(
          {
            error:
              "Stripe Checkout is not configured. Set STRIPE_SECRET_KEY in environment secrets.",
          },
          { status: 503 },
        );
      }

      const stripe = new Stripe(stripeSecretKey);
      const origin = getSafeOrigin(request);

      let orderId: string | null = null;
      if (!auth.isSyntheticDemo) {
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { data: orderRow, error: orderErr } = await supabaseAdmin
          .from("orders")
          .insert({
            user_id: auth.userId,
            pack_id: pack.id,
            tokens: pack.tokens,
            amount_cents: pack.priceCents,
            status: "pending",
          })
          .select("id")
          .single();
        if (orderErr) throw new Error(orderErr.message);
        orderId = orderRow.id;
      }

      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        line_items: [
          {
            price_data: {
              currency: "usd",
              unit_amount: pack.priceCents,
              product_data: {
                name: `EngineCore ${pack.name} Pack (${pack.tokens.toLocaleString()} Tokens)`,
                description: pack.tagline,
              },
            },
            quantity: 1,
          },
        ],
        ...(auth.userEmail ? { customer_email: auth.userEmail } : {}),
        metadata: {
          user_id: auth.userId,
          pack_id: pack.id,
          order_id: orderId ?? "",
          tokens: String(pack.tokens),
        },
        success_url: `${origin}/tokens?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}/tokens?checkout=canceled`,
      });

      if (!auth.isSyntheticDemo && orderId) {
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        await supabaseAdmin
          .from("orders")
          .update({ provider_ref: session.id })
          .eq("id", orderId)
          .eq("user_id", auth.userId);
      }

      return Response.json({
        mode: "stripe",
        url: session.url,
        sessionId: session.id,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Checkout initialization failed";
      const status = message.startsWith("Unauthorized")
        ? 401
        : message.includes("Cross-origin")
          ? 403
          : 400;
      return Response.json({ error: message }, { status });
    }
  }

  if (path === "/api/stripe/webhook" && request.method === "POST") {
    const webhookSecret = process.env["STRIPE_WEBHOOK_SECRET"];
    const stripeSecretKey = process.env["STRIPE_SECRET_KEY"];
    if (!webhookSecret || !stripeSecretKey) {
      return Response.json({ error: "Stripe webhook secrets are not configured" }, { status: 500 });
    }

    const signature = request.headers.get("stripe-signature");
    if (!signature) {
      return Response.json({ error: "Missing stripe-signature header" }, { status: 400 });
    }

    const rawBody = await request.text();
    const stripe = new Stripe(stripeSecretKey);
    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
    } catch (err) {
      return Response.json(
        {
          error: `Webhook signature verification failed: ${err instanceof Error ? err.message : "invalid"}`,
        },
        { status: 400 },
      );
    }

    if (event.type === "checkout.session.completed") {
      const session = event.data.object as Stripe.Checkout.Session;
      if (session.payment_status !== "paid") {
        return Response.json({ received: true, ignored: "unpaid_session" });
      }

      const userId = session.metadata?.["user_id"];
      const packId = session.metadata?.["pack_id"];
      const orderId = session.metadata?.["order_id"] || null;
      const pack = TOKEN_PACKS.find((p) => p.id === packId);

      if (!userId || !pack) {
        return Response.json({ error: "Invalid checkout metadata" }, { status: 400 });
      }
      if (session.amount_total !== pack.priceCents) {
        return Response.json({ error: "Payment amount mismatch" }, { status: 400 });
      }

      if (!isServerSupabaseAdminConfigured()) {
        const res = previewSandbox.fulfillStripeCheckout({
          eventId: event.id,
          userId,
          packId: pack.id,
          orderId,
          sessionId: session.id,
        });
        return Response.json({ received: true, duplicate: res.duplicate, isSyntheticDemo: true });
      }

      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data, error } = await supabaseAdmin.rpc("fulfill_stripe_checkout", {
        _event_id: event.id,
        _event_type: event.type,
        _user_id: userId,
        _pack_id: pack.id,
        _tokens: pack.tokens,
        _amount_cents: pack.priceCents,
        _order_id: orderId ?? "",
        _session_id: session.id,
      });

      if (error) {
        return Response.json({ error: error.message }, { status: 500 });
      }

      return Response.json({ received: true, ...(typeof data === "object" && data ? data : {}) });
    }

    return Response.json({ received: true, ignored: event.type });
  }

  if (path === "/api/cron/run-scheduled" && request.method === "POST") {
    const authFailure = await authenticateCronRequest(request);
    if (authFailure) return authFailure;

    const nowIso = new Date().toISOString();
    let processed = 0;
    let succeeded = 0;
    let failed = 0;

    if (!isServerSupabaseAdminConfigured()) {
      const due = [...previewSandbox.scheduledRuns.values()].filter(
        (s) => s.enabled && s.next_run_at <= nowIso,
      );
      for (const s of due) {
        processed++;
        const out = await executeScheduledRunRecord(
          { supabase: null, userId: s.user_id, isSyntheticDemo: true },
          s,
        );
        if (out.ok) succeeded++;
        else failed++;
      }
      return Response.json({ ok: true, processed, succeeded, failed, isSyntheticDemo: true });
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: dueRows, error } = await supabaseAdmin
      .from("scheduled_runs")
      .select("id, user_id, engine_id, frequency, prompt, params")
      .eq("enabled", true)
      .lte("next_run_at", nowIso)
      .limit(50);

    if (error) {
      return Response.json({ error: error.message }, { status: 500 });
    }

    for (const row of dueRows ?? []) {
      processed++;
      const freq = row.frequency === "weekly" ? "weekly" : "daily";
      const params =
        row.params && typeof row.params === "object" && !Array.isArray(row.params)
          ? (row.params as Record<string, string>)
          : {};
      const out = await executeScheduledRunRecord(
        { supabase: supabaseAdmin, userId: row.user_id, isSyntheticDemo: false },
        {
          id: row.id,
          user_id: row.user_id,
          engine_id: row.engine_id,
          frequency: freq,
          prompt: row.prompt,
          params,
        },
      );
      if (out.ok) succeeded++;
      else failed++;
    }

    return Response.json({ ok: true, processed, succeeded, failed });
  }

  return null;
}
