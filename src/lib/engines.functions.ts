import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { ENGINE_MAP, TOKEN_PACKS } from "./engines";
import { estimateValueSaved, type EngineOutputValue, type EngineResult } from "./engine-compute";
import { parseSavingsSummary } from "./savings-summary";

const MAX_SCHEDULES_PER_USER = 10;
const MAX_RESULT_JSON_BYTES = 180_000;
const MAX_RESULT_DEPTH = 10;
const MAX_RESULT_NODES = 5_000;

function isBoundedJsonValue(value: unknown): boolean {
  let nodes = 0;
  const walk = (v: unknown, depth: number): boolean => {
    if (depth > MAX_RESULT_DEPTH) return false;
    nodes++;
    if (nodes > MAX_RESULT_NODES) return false;
    if (v === null || typeof v === "boolean" || typeof v === "string") return true;
    if (typeof v === "number") return Number.isFinite(v);
    if (Array.isArray(v)) {
      return v.every((item) => walk(item, depth + 1));
    }
    if (typeof v === "object") {
      const entries = Object.entries(v as Record<string, unknown>);
      return entries.every(([k, val]) => k.length <= 200 && walk(val, depth + 1));
    }
    return false;
  };
  if (!walk(value, 0)) return false;
  try {
    return JSON.stringify(value).length <= MAX_RESULT_JSON_BYTES;
  } catch {
    return false;
  }
}

const ValueSavedSchema = z
  .object({
    manualHoursSaved: z.number().finite().min(0).max(10_000),
    apiDollarsSaved: z.number().finite().min(0).max(100_000),
    methodology: z.string().max(500),
  })
  .strict();

const ClientEngineResultSchema = z
  .object({
    status: z.enum(["pass", "fail", "info"]),
    summary: z.string().max(1_000),
    output: z.custom<EngineOutputValue>(isBoundedJsonValue, {
      message: "Result output exceeds structural or size bounds",
    }),
    valueSaved: ValueSavedSchema.optional(),
  })
  .strict();

export const getAccountOverview = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const server = await import("./byte-forge.server");
    const { previewSandbox } = await import("./preview-sandbox");

    // Ensure starter Spark grant is idempotently claimed on first console visit
    await server.claimUserStarterGrant(context);

    if (context.isSyntheticDemo || !context.supabase) {
      const uid = context.userId;
      const userRuns = previewSandbox.runs.filter((r) => r.user_id === uid);
      const totalManualHoursSaved = Number(
        userRuns.reduce((sum, r) => sum + Number(r.manual_hours_saved || 0), 0).toFixed(2),
      );
      const totalApiDollarsSaved = Number(
        userRuns.reduce((sum, r) => sum + Number(r.api_dollars_saved || 0), 0).toFixed(2),
      );
      const profile = previewSandbox.profiles.get(uid);
      const scheduledRuns = [...previewSandbox.scheduledRuns.values()]
        .filter((s) => s.user_id === uid)
        .sort((a, b) => b.created_at.localeCompare(a.created_at));

      return {
        isSyntheticDemo: true,
        balance: previewSandbox.balances.get(uid) ?? 0,
        starterGrantClaimed: Boolean(profile?.starter_grant_claimed),
        starterGrantTokens: profile?.starter_grant_tokens ?? 0,
        transactions: previewSandbox.ledger.filter((t) => t.user_id === uid).slice(0, 20),
        runs: userRuns.slice(0, 15).map((r) => ({
          id: r.id,
          engine_id: r.engine_id,
          prompt: r.prompt,
          tokens_spent: r.tokens_spent,
          manual_hours_saved: r.manual_hours_saved,
          api_dollars_saved: r.api_dollars_saved,
          created_at: r.created_at,
        })),
        orders: previewSandbox.orders.filter((o) => o.user_id === uid).slice(0, 10),
        scheduledRuns,
        savings: {
          totalManualHoursSaved,
          totalApiDollarsSaved,
          totalRuns: userRuns.length,
        },
      };
    }

    const { supabase, userId } = context;
    const [profileRes, balanceRes, txRes, runsRes, savingsRpcRes, ordersRes, scheduledRes] =
      await Promise.all([
        supabase
          .from("profiles")
          .select("starter_grant_claimed, starter_grant_tokens")
          .eq("user_id", userId)
          .maybeSingle(),
        supabase.from("token_balances").select("balance").eq("user_id", userId).maybeSingle(),
        supabase
          .from("token_ledger")
          .select("id, amount, kind, engine_id, note, created_at")
          .eq("user_id", userId)
          .order("created_at", { ascending: false })
          .limit(20),
        supabase
          .from("engine_runs")
          .select(
            "id, engine_id, prompt, tokens_spent, manual_hours_saved, api_dollars_saved, created_at",
          )
          .eq("user_id", userId)
          .order("created_at", { ascending: false })
          .limit(15),
        supabase.rpc("get_user_savings_summary"),
        supabase
          .from("orders")
          .select("id, pack_id, tokens, amount_cents, status, created_at")
          .eq("user_id", userId)
          .order("created_at", { ascending: false })
          .limit(10),
        supabase
          .from("scheduled_runs")
          .select(
            "id, engine_id, frequency, prompt, params, enabled, last_run_at, last_status, last_error, next_run_at, created_at",
          )
          .eq("user_id", userId)
          .order("created_at", { ascending: false }),
      ]);

    if (savingsRpcRes.error) {
      console.error("[byte-forge] get_user_savings_summary RPC failed", {
        code: savingsRpcRes.error.code,
        message: savingsRpcRes.error.message,
      });
      throw new Error("Unable to load account savings summary.");
    }

    const savings = parseSavingsSummary(savingsRpcRes.data);

    return {
      isSyntheticDemo: false,
      balance: balanceRes.data?.balance ?? 0,
      starterGrantClaimed: Boolean(profileRes.data?.starter_grant_claimed),
      starterGrantTokens: profileRes.data?.starter_grant_tokens ?? 0,
      transactions: txRes.data ?? [],
      runs: runsRes.data ?? [],
      orders: ordersRes.data ?? [],
      scheduledRuns: (scheduledRes.data ?? []).map((s) => ({
        ...s,
        frequency: (s.frequency === "weekly" ? "weekly" : "daily") as "daily" | "weekly",
        params:
          s.params && typeof s.params === "object" && !Array.isArray(s.params)
            ? (s.params as Record<string, string>)
            : {},
      })),
      savings,
    };
  });

export const getEngineHistory = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({ engineId: z.string().max(100) })
      .strict()
      .parse(d),
  )
  .handler(async ({ context, data }) => {
    const server = await import("./byte-forge.server");
    const { previewSandbox } = await import("./preview-sandbox");
    await server.claimUserStarterGrant(context);

    if (context.isSyntheticDemo || !context.supabase) {
      return {
        isSyntheticDemo: true,
        runs: previewSandbox.runs
          .filter((r) => r.user_id === context.userId && r.engine_id === data.engineId)
          .slice(0, 10)
          .map((r) => ({
            id: r.id,
            prompt: r.prompt,
            result: r.result,
            manual_hours_saved: r.manual_hours_saved,
            api_dollars_saved: r.api_dollars_saved,
            created_at: r.created_at,
          })),
        balance: previewSandbox.balances.get(context.userId) ?? 0,
      };
    }

    const [runs, bal] = await Promise.all([
      context.supabase
        .from("engine_runs")
        .select("id, prompt, result, manual_hours_saved, api_dollars_saved, created_at")
        .eq("user_id", context.userId)
        .eq("engine_id", data.engineId)
        .order("created_at", { ascending: false })
        .limit(10),
      context.supabase
        .from("token_balances")
        .select("balance")
        .eq("user_id", context.userId)
        .maybeSingle(),
    ]);
    return {
      isSyntheticDemo: false,
      runs: runs.data ?? [],
      balance: bal.data?.balance ?? 0,
    };
  });

/** Charge and save a run whose computation happened in the user's browser. */
export const recordClientRun = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        engineId: z.string().max(100),
        input: z.string().max(200_000),
        result: ClientEngineResultSchema,
      })
      .strict()
      .parse(d),
  )
  .handler(async ({ context, data }) => {
    const engine = ENGINE_MAP.get(data.engineId);
    if (!engine || engine.mode !== "client") throw new Error("Unknown engine");

    const server = await import("./byte-forge.server");
    const balance = await server.spendUserTokens(context, engine.id, engine.tokenCost);

    const base: Omit<EngineResult, "valueSaved"> = {
      status: data.result.status,
      summary: data.result.summary,
      output: data.result.output,
    };
    // Always compute savings server-side so client payloads cannot forge metrics.
    const valueSaved = estimateValueSaved(engine.id, data.input, base);
    const enriched: EngineResult = { ...base, valueSaved };

    try {
      await server.recordEngineRunRow(context, {
        engineId: engine.id,
        input: data.input,
        result: enriched,
        cost: engine.tokenCost,
      });
    } catch (error) {
      await server.refundUserTokens(context, engine.name, engine.tokenCost);
      throw error;
    }
    return { balance, valueSaved };
  });

/** Server / AI engines: computation runs on the server. */
export const runEngine = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({ engineId: z.string().max(100), prompt: z.string().min(1).max(100_000) })
      .strict()
      .parse(d),
  )
  .handler(async ({ context, data }) => {
    const { checkRateLimit } = await import("./rate-limit");
    const rl = checkRateLimit(`run_engine:${context.userId}`, 20, 60_000);
    if (!rl.ok) {
      throw new Error(
        `Too many engine runs. Please wait ${rl.retryAfterSec}s before trying again.`,
      );
    }
    const server = await import("./byte-forge.server");
    return server.executeServerOrAiEngine(context, data.engineId, data.prompt);
  });

/** Create a recurring scheduled diagnostic run on /dashboard */
export const createScheduledRun = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        engineId: z.string().max(100),
        frequency: z.enum(["daily", "weekly"]),
        prompt: z.string().max(50_000).default(""),
        params: z.record(z.string().max(64), z.string().max(500)).default({}),
      })
      .strict()
      .parse(d),
  )
  .handler(async ({ context, data }) => {
    const engine = ENGINE_MAP.get(data.engineId);
    if (!engine) throw new Error("Unknown engine");
    if (engine.mode === "connection") {
      throw new Error(
        engine.connectionNote ?? "This engine requires an external integration before scheduling.",
      );
    }
    if (engine.textInput && !data.prompt.trim()) {
      throw new Error("Provide diagnostic input for scheduled runs of this engine.");
    }

    const sanitizedPrompt =
      engine.id === "keyharbor" || engine.id === "scopeshield"
        ? "[Sensitive input omitted]"
        : data.prompt;

    if (context.isSyntheticDemo || !context.supabase) {
      const { previewSandbox } = await import("./preview-sandbox");
      const activeCount = [...previewSandbox.scheduledRuns.values()].filter(
        (s) => s.user_id === context.userId && s.enabled,
      ).length;
      if (activeCount >= MAX_SCHEDULES_PER_USER) {
        throw new Error(
          `Schedule limit reached (max ${MAX_SCHEDULES_PER_USER} active schedules per account).`,
        );
      }
      const row = previewSandbox.createScheduledRun(
        context.userId,
        engine.id,
        data.frequency,
        sanitizedPrompt,
        data.params,
      );
      return { schedule: row };
    }

    const { count: activeCount, error: countError } = await context.supabase
      .from("scheduled_runs")
      .select("id", { count: "exact", head: true })
      .eq("user_id", context.userId)
      .eq("enabled", true);
    if (countError) {
      console.error("[byte-forge] scheduled_runs count failed", {
        code: countError.code,
        message: countError.message,
      });
      throw new Error("Unable to verify schedule limit right now.");
    }
    if ((activeCount ?? 0) >= MAX_SCHEDULES_PER_USER) {
      throw new Error(
        `Schedule limit reached (max ${MAX_SCHEDULES_PER_USER} active schedules per account).`,
      );
    }

    const { computeNextRunAt } = await import("./preview-sandbox");
    const nextRunAt = computeNextRunAt(data.frequency);
    const { data: inserted, error } = await context.supabase
      .from("scheduled_runs")
      .insert({
        user_id: context.userId,
        engine_id: engine.id,
        frequency: data.frequency,
        prompt: sanitizedPrompt,
        params: data.params,
        enabled: true,
        last_status: "pending",
        next_run_at: nextRunAt,
      })
      .select(
        "id, engine_id, frequency, prompt, params, enabled, last_run_at, last_status, last_error, next_run_at, created_at",
      )
      .single();

    if (error) {
      console.error("[byte-forge] scheduled_runs insert failed", {
        code: error.code,
        message: error.message,
      });
      throw new Error("Unable to create scheduled run.");
    }
    return { schedule: inserted };
  });

export const toggleScheduledRun = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({ id: z.string().max(128), enabled: z.boolean() })
      .strict()
      .parse(d),
  )
  .handler(async ({ context, data }) => {
    if (context.isSyntheticDemo || !context.supabase) {
      const { previewSandbox } = await import("./preview-sandbox");
      const item = previewSandbox.scheduledRuns.get(data.id);
      if (!item || item.user_id !== context.userId) throw new Error("Schedule not found");
      item.enabled = data.enabled;
      item.updated_at = new Date().toISOString();
      return { ok: true };
    }

    const { error } = await context.supabase
      .from("scheduled_runs")
      .update({ enabled: data.enabled, updated_at: new Date().toISOString() })
      .eq("id", data.id)
      .eq("user_id", context.userId);
    if (error) {
      console.error("[byte-forge] scheduled_runs toggle failed", {
        code: error.code,
        message: error.message,
      });
      throw new Error("Unable to update scheduled run.");
    }
    return { ok: true };
  });

export const deleteScheduledRun = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({ id: z.string().max(128) })
      .strict()
      .parse(d),
  )
  .handler(async ({ context, data }) => {
    if (context.isSyntheticDemo || !context.supabase) {
      const { previewSandbox } = await import("./preview-sandbox");
      const item = previewSandbox.scheduledRuns.get(data.id);
      if (!item || item.user_id !== context.userId) throw new Error("Schedule not found");
      previewSandbox.scheduledRuns.delete(data.id);
      return { ok: true };
    }

    const { error } = await context.supabase
      .from("scheduled_runs")
      .delete()
      .eq("id", data.id)
      .eq("user_id", context.userId);
    if (error) {
      console.error("[byte-forge] scheduled_runs delete failed", {
        code: error.code,
        message: error.message,
      });
      throw new Error("Unable to delete scheduled run.");
    }
    return { ok: true };
  });

export const triggerScheduledRunNow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({ id: z.string().max(128) })
      .strict()
      .parse(d),
  )
  .handler(async ({ context, data }) => {
    const server = await import("./byte-forge.server");
    if (context.isSyntheticDemo || !context.supabase) {
      const { previewSandbox } = await import("./preview-sandbox");
      const item = previewSandbox.scheduledRuns.get(data.id);
      if (!item || item.user_id !== context.userId) throw new Error("Schedule not found");
      return server.executeScheduledRunRecord(context, item);
    }

    const { data: row, error } = await context.supabase
      .from("scheduled_runs")
      .select("id, user_id, engine_id, frequency, prompt, params")
      .eq("id", data.id)
      .eq("user_id", context.userId)
      .single();
    if (error || !row) throw new Error("Schedule not found");

    const freq = row.frequency === "weekly" ? "weekly" : "daily";
    const params =
      row.params && typeof row.params === "object" && !Array.isArray(row.params)
        ? (row.params as Record<string, string>)
        : {};
    return server.executeScheduledRunRecord(context, {
      id: row.id,
      user_id: row.user_id,
      engine_id: row.engine_id,
      frequency: freq,
      prompt: row.prompt,
      params,
    });
  });

/** Preview/server token pack verification helper (Stripe checkout is triggered via /api/stripe/checkout) */
export const getTokenPacksInfo = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async () => {
    return {
      packs: TOKEN_PACKS,
      stripeConfigured: Boolean(
        process.env["STRIPE_SECRET_KEY"] && process.env["STRIPE_WEBHOOK_SECRET"],
      ),
    };
  });
