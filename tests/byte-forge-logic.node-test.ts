import test from "node:test";
import assert from "node:assert/strict";
import { computeClient, estimateValueSaved } from "../src/lib/engine-compute";
import { isSafePublicHttpUrl } from "../src/lib/url-safety";
import {
  PreviewSandboxStore,
  STARTER_GRANT_TOKENS,
  computeNextRunAt,
  signPreviewToken,
  verifyPreviewToken,
} from "../src/lib/preview-sandbox";
import { authenticateCronRequest } from "../src/integrations/supabase/cron-auth";
import {
  authenticateRequest,
  ServiceUnavailableError,
} from "../src/integrations/supabase/auth-middleware";
import { handleApiRoute } from "../src/lib/byte-forge.server";
import Stripe from "stripe";

test("estimateValueSaved computes deterministic non-NaN hours and API dollars", () => {
  const saved = estimateValueSaved("ingestion-core", "a,b\n1,2\n3,4", {
    status: "pass",
    summary: "2 records",
    output: { records: [{ a: "1" }, { a: "3" }] },
  });
  assert.ok(Number.isFinite(saved.manualHoursSaved) && saved.manualHoursSaved > 0);
  assert.ok(Number.isFinite(saved.apiDollarsSaved) && saved.apiDollarsSaved > 0);
  assert.ok(saved.methodology.length > 10);
});

test("computeClient attaches valueSaved to engine results", async () => {
  const res = await computeClient("kinematic-load", "", {
    loadA: "400",
    loadB: "350",
    span: "48",
    sectionModulus: "1.2",
    wheelRadius: "8",
    yield: "36000",
  });
  assert.equal(res.status, "pass");
  assert.ok(res.valueSaved);
  assert.ok(res.valueSaved.manualHoursSaved >= 0.25);
  assert.ok(res.valueSaved.apiDollarsSaved >= 0.08);
});

test("isSafePublicHttpUrl blocks private, loopback, metadata, and non-http URLs", () => {
  assert.equal(isSafePublicHttpUrl("https://example.com/health").ok, true);
  assert.equal(isSafePublicHttpUrl("http://localhost:3000").ok, false);
  assert.equal(isSafePublicHttpUrl("http://127.0.0.1:8080").ok, false);
  assert.equal(isSafePublicHttpUrl("http://169.254.169.254/latest/meta-data").ok, false);
  assert.equal(isSafePublicHttpUrl("http://10.0.0.5").ok, false);
  assert.equal(isSafePublicHttpUrl("http://192.168.1.10").ok, false);
  assert.equal(isSafePublicHttpUrl("file:///etc/passwd").ok, false);
  assert.equal(isSafePublicHttpUrl("javascript:alert(1)").ok, false);
});

test("PreviewSandboxStore enforces idempotent starter grant, atomic spend, and Stripe event deduplication", async () => {
  const store = new PreviewSandboxStore();
  const signup = await store.signUp("alice@example.com", "secret-pass");
  assert.equal(signup.granted, STARTER_GRANT_TOKENS);
  assert.equal(signup.balance, STARTER_GRANT_TOKENS);

  // Second claim attempt must not grant extra tokens
  const secondClaim = store.claimStarterGrant(signup.userId, "alice@example.com");
  assert.equal(secondClaim.claimed, false);
  assert.equal(secondClaim.granted, 0);
  assert.equal(secondClaim.balance, STARTER_GRANT_TOKENS);

  // Spend within balance succeeds
  const afterSpend = store.spendTokens(signup.userId, 5, "ingestion-core");
  assert.equal(afterSpend, STARTER_GRANT_TOKENS - 5);

  // Spend exceeding balance fails closed
  assert.throws(
    () => store.spendTokens(signup.userId, 1000, "ingestion-core"),
    /INSUFFICIENT_TOKENS/,
  );
  assert.equal(store.balances.get(signup.userId), STARTER_GRANT_TOKENS - 5);

  // Stripe event deduplication prevents double credit
  const firstFulfill = store.fulfillStripeCheckout({
    eventId: "evt_test_123",
    userId: signup.userId,
    packId: "spark",
    sessionId: "cs_test_123",
  });
  assert.equal(firstFulfill.duplicate, false);
  assert.equal(firstFulfill.balance, STARTER_GRANT_TOKENS - 5 + 100);

  const replayFulfill = store.fulfillStripeCheckout({
    eventId: "evt_test_123",
    userId: signup.userId,
    packId: "spark",
    sessionId: "cs_test_123",
  });
  assert.equal(replayFulfill.duplicate, true);
  assert.equal(replayFulfill.balance, STARTER_GRANT_TOKENS - 5 + 100);
});

test("computeNextRunAt advances daily by 1 day and weekly by 7 days", () => {
  const base = new Date("2026-12-01T00:00:00.000Z");
  assert.equal(computeNextRunAt("daily", base), "2026-12-02T00:00:00.000Z");
  assert.equal(computeNextRunAt("weekly", base), "2026-12-08T00:00:00.000Z");
});

test("authenticateCronRequest validates current secret, previous rotation secret, and rejects invalid tokens", async () => {
  const prevCur = process.env["LOVABLE_CRON_SECRET"];
  const prevOld = process.env["LOVABLE_CRON_SECRET_PREVIOUS"];

  try {
    delete process.env["LOVABLE_CRON_SECRET"];
    delete process.env["LOVABLE_CRON_SECRET_PREVIOUS"];
    const unconfigured = await authenticateCronRequest(
      new Request("http://localhost/api/cron/run-scheduled", { method: "POST" }),
    );
    assert.equal(unconfigured?.status, 500);

    process.env["LOVABLE_CRON_SECRET"] = "new-cron-secret-value";
    process.env["LOVABLE_CRON_SECRET_PREVIOUS"] = "old-cron-secret-value";

    const okNew = await authenticateCronRequest(
      new Request("http://localhost/api/cron/run-scheduled", {
        method: "POST",
        headers: { Authorization: "Bearer new-cron-secret-value" },
      }),
    );
    assert.equal(okNew, null);

    const okOld = await authenticateCronRequest(
      new Request("http://localhost/api/cron/run-scheduled", {
        method: "POST",
        headers: { Authorization: "Bearer old-cron-secret-value" },
      }),
    );
    assert.equal(okOld, null);

    const bad = await authenticateCronRequest(
      new Request("http://localhost/api/cron/run-scheduled", {
        method: "POST",
        headers: { Authorization: "Bearer wrong-token" },
      }),
    );
    assert.equal(bad?.status, 401);
  } finally {
    if (prevCur === undefined) delete process.env["LOVABLE_CRON_SECRET"];
    else process.env["LOVABLE_CRON_SECRET"] = prevCur;
    if (prevOld === undefined) delete process.env["LOVABLE_CRON_SECRET_PREVIOUS"];
    else process.env["LOVABLE_CRON_SECRET_PREVIOUS"] = prevOld;
  }
});

test("PreviewSandboxStore signIn rejects unknown emails and wrong passwords, accepts valid PBKDF2 password", async () => {
  const store = new PreviewSandboxStore();
  await assert.rejects(
    () => store.signIn("unknown@example.com", "some-password"),
    /Invalid email or password/,
  );
  assert.equal(store.usersByEmail.size, 0);
  assert.equal(store.balances.size, 0);

  const created = await store.signUp("bob@example.com", "correct-horse-battery");
  await assert.rejects(
    () => store.signIn("bob@example.com", "wrong-password"),
    /Invalid email or password/,
  );
  const signedIn = await store.signIn("bob@example.com", "correct-horse-battery");
  assert.equal(signedIn.userId, created.userId);
  assert.equal(signedIn.granted, 0);
  assert.equal(signedIn.balance, STARTER_GRANT_TOKENS);
});

test("signPreviewToken and verifyPreviewToken use HMAC-SHA256 and reject tampered tokens", async () => {
  const token = await signPreviewToken("user-1", "alice@example.com");
  const verified = await verifyPreviewToken(token);
  assert.deepEqual(verified, { userId: "user-1", email: "alice@example.com" });

  const parts = token.split(".");
  assert.equal(parts.length, 3);
  const tamperedSig = `${parts[0]}.${parts[1]}.${parts[2]?.startsWith("a") ? "b" : "a"}${parts[2]?.slice(1)}`;
  assert.equal(await verifyPreviewToken(tamperedSig), null);

  const fakePayload = Buffer.from(
    JSON.stringify({ sub: "admin", email: "admin@example.com", exp: Date.now() + 60_000 }),
  ).toString("base64url");
  assert.equal(await verifyPreviewToken(`${parts[0]}.${fakePayload}.${parts[2]}`), null);
});

test("production fails closed with 503 when Supabase auth or webhook DB is unconfigured", async () => {
  const savedNodeEnv = process.env["NODE_ENV"];
  const savedUrl = process.env["SUPABASE_URL"];
  const savedPub = process.env["SUPABASE_PUBLISHABLE_KEY"];
  const savedSvc = process.env["SUPABASE_SERVICE_ROLE_KEY"];
  const savedStripe = process.env["STRIPE_SECRET_KEY"];
  const savedWh = process.env["STRIPE_WEBHOOK_SECRET"];

  try {
    process.env["NODE_ENV"] = "production";
    delete process.env["SUPABASE_URL"];
    delete process.env["SUPABASE_PUBLISHABLE_KEY"];
    delete process.env["SUPABASE_SERVICE_ROLE_KEY"];

    const previewToken = await signPreviewToken("u-1", "a@example.com");
    await assert.rejects(
      () =>
        authenticateRequest(
          new Request("http://localhost/api/stripe/checkout", {
            headers: { Authorization: `Bearer ${previewToken}` },
          }),
        ),
      (err: unknown) => err instanceof ServiceUnavailableError && err.status === 503,
    );

    const previewAuthRes = await handleApiRoute(
      new Request("http://localhost/api/preview/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "signup",
          email: "prod@example.com",
          password: "password-123",
        }),
      }),
    );
    assert.equal(previewAuthRes?.status, 503);

    // Real signed Stripe webhook must return 503 (never previewSandbox) when admin DB is unset
    const testSecretKey = "sk_test_unit_placeholder";
    const testWhSecret = "whsec_unit_placeholder";
    process.env["STRIPE_SECRET_KEY"] = testSecretKey;
    process.env["STRIPE_WEBHOOK_SECRET"] = testWhSecret;
    const stripe = new Stripe(testSecretKey);
    const payload = JSON.stringify({
      id: "evt_unit_503",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_unit_503",
          payment_status: "paid",
          amount_total: 500,
          metadata: {
            user_id: "00000000-0000-0000-0000-000000000001",
            pack_id: "spark",
          },
        },
      },
    });
    const sig = stripe.webhooks.generateTestHeaderString({ payload, secret: testWhSecret });
    const whRes = await handleApiRoute(
      new Request("http://localhost/api/stripe/webhook", {
        method: "POST",
        headers: { "stripe-signature": sig, "Content-Type": "application/json" },
        body: payload,
      }),
    );
    assert.equal(whRes?.status, 503);
  } finally {
    if (savedNodeEnv === undefined) delete process.env["NODE_ENV"];
    else process.env["NODE_ENV"] = savedNodeEnv;
    if (savedUrl === undefined) delete process.env["SUPABASE_URL"];
    else process.env["SUPABASE_URL"] = savedUrl;
    if (savedPub === undefined) delete process.env["SUPABASE_PUBLISHABLE_KEY"];
    else process.env["SUPABASE_PUBLISHABLE_KEY"] = savedPub;
    if (savedSvc === undefined) delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
    else process.env["SUPABASE_SERVICE_ROLE_KEY"] = savedSvc;
    if (savedStripe === undefined) delete process.env["STRIPE_SECRET_KEY"];
    else process.env["STRIPE_SECRET_KEY"] = savedStripe;
    if (savedWh === undefined) delete process.env["STRIPE_WEBHOOK_SECRET"];
    else process.env["STRIPE_WEBHOOK_SECRET"] = savedWh;
  }
});

test("isSafePublicHttpUrl blocks CGNAT, 0/8, multicast, reserved, and IPv6/mapped-IPv4 hex SSRF targets", () => {
  const blocked = [
    "http://0.1.2.3/",
    "http://100.64.0.1/",
    "http://100.127.255.254/",
    "http://192.0.0.1/",
    "http://198.18.0.1/",
    "http://224.0.0.1/",
    "http://240.0.0.1/",
    "http://[::]/",
    "http://[::1]/",
    "http://[::ffff:7f00:1]/",
    "http://[::ffff:169.254.169.254]/",
    "http://[::ffff:10.0.0.1]/",
    "http://[::127.0.0.1]/",
    "http://[64:ff9b::127.0.0.1]/",
    "http://[fc00::1]/",
    "http://[fd12:3456::1]/",
    "http://[fe80::1]/",
    "http://[ff02::1]/",
    "http://2130706433/",
  ];
  for (const url of blocked) {
    assert.equal(isSafePublicHttpUrl(url).ok, false, `expected blocked: ${url}`);
  }
  assert.equal(isSafePublicHttpUrl("https://1.1.1.1/").ok, true);
  assert.equal(isSafePublicHttpUrl("https://example.com/path").ok, true);
});

test("CSRF returns 403 on missing Origin, cross-origin, and ignores spoofed x-forwarded-host", async () => {
  const savedNodeEnv = process.env["NODE_ENV"];
  const savedUrl = process.env["SUPABASE_URL"];
  const savedPub = process.env["SUPABASE_PUBLISHABLE_KEY"];
  try {
    process.env["NODE_ENV"] = "development";
    delete process.env["SUPABASE_URL"];
    delete process.env["SUPABASE_PUBLISHABLE_KEY"];

    const missingOrigin = await handleApiRoute(
      new Request("http://localhost:3000/api/preview/auth", {
        method: "POST",
        headers: { Host: "localhost:3000", "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "signin",
          email: "test@example.com",
          password: "password-123",
        }),
      }),
    );
    assert.equal(missingOrigin?.status, 403);

    const spoofedXfh = await handleApiRoute(
      new Request("http://localhost:3000/api/preview/auth", {
        method: "POST",
        headers: {
          Host: "localhost:3000",
          "X-Forwarded-Host": "evil.example",
          Origin: "https://evil.example",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "signin",
          email: "test@example.com",
          password: "password-123",
        }),
      }),
    );
    assert.equal(spoofedXfh?.status, 403);
  } finally {
    if (savedNodeEnv === undefined) delete process.env["NODE_ENV"];
    else process.env["NODE_ENV"] = savedNodeEnv;
    if (savedUrl === undefined) delete process.env["SUPABASE_URL"];
    else process.env["SUPABASE_URL"] = savedUrl;
    if (savedPub === undefined) delete process.env["SUPABASE_PUBLISHABLE_KEY"];
    else process.env["SUPABASE_PUBLISHABLE_KEY"] = savedPub;
  }
});

test("Stripe webhook enforces 128KB payload cap with HTTP 413", async () => {
  const savedStripe = process.env["STRIPE_SECRET_KEY"];
  const savedWh = process.env["STRIPE_WEBHOOK_SECRET"];
  try {
    process.env["STRIPE_SECRET_KEY"] = "sk_test_cap";
    process.env["STRIPE_WEBHOOK_SECRET"] = "whsec_cap";
    const oversized = "x".repeat(128 * 1024 + 10);
    const res = await handleApiRoute(
      new Request("http://localhost:3000/api/stripe/webhook", {
        method: "POST",
        headers: {
          "stripe-signature": "t=1,v1=abc",
          "Content-Type": "application/json",
        },
        body: oversized,
      }),
    );
    assert.equal(res?.status, 413);
  } finally {
    if (savedStripe === undefined) delete process.env["STRIPE_SECRET_KEY"];
    else process.env["STRIPE_SECRET_KEY"] = savedStripe;
    if (savedWh === undefined) delete process.env["STRIPE_WEBHOOK_SECRET"];
    else process.env["STRIPE_WEBHOOK_SECRET"] = savedWh;
  }
});

test("rate limiter returns 429 with Retry-After and security headers apply cleanly", async () => {
  const { checkRateLimit, rateLimitResponse } = await import("../src/lib/rate-limit");
  const { applySecurityHeaders } = await import("../src/lib/security-headers");
  const key = `unit_rl_${Date.now()}`;
  assert.equal(checkRateLimit(key, 2, 60_000).ok, true);
  assert.equal(checkRateLimit(key, 2, 60_000).ok, true);
  const blocked = checkRateLimit(key, 2, 60_000);
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    const resp = rateLimitResponse(blocked.retryAfterSec);
    assert.equal(resp.status, 429);
    assert.ok(Number(resp.headers.get("Retry-After")) >= 1);
  }

  const secured = applySecurityHeaders(new Response("ok", { status: 200 }));
  assert.ok(secured.headers.get("Content-Security-Policy"));
  assert.equal(secured.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(secured.headers.get("Referrer-Policy"), "strict-origin-when-cross-origin");
  assert.ok(secured.headers.get("Permissions-Policy"));
  assert.ok(secured.headers.get("Strict-Transport-Security"));
});

test("engine-compute rejects deep nesting, AST node caps, and oversized inputs without RangeError", async () => {
  const { ast, validate, ingest, EngineInputError, MAX_RECURSION_DEPTH, MAX_INPUT_CHARS } =
    await import("../src/lib/engine-compute");

  const deepJs = `${"(".repeat(MAX_RECURSION_DEPTH + 10)}1${")".repeat(MAX_RECURSION_DEPTH + 10)}`;
  assert.throws(
    () => ast(deepJs),
    (err: unknown) => err instanceof EngineInputError && !(err instanceof RangeError),
  );
  assert.throws(
    () => validate(deepJs),
    (err: unknown) => err instanceof EngineInputError && !(err instanceof RangeError),
  );

  // Left-leaning binary expression chain has depth > MAX_RECURSION_DEPTH with 0 parens
  const deepBinaryChain = `1${" + 1".repeat(MAX_RECURSION_DEPTH + 20)};`;
  assert.throws(
    () => ast(deepBinaryChain),
    (err: unknown) => err instanceof EngineInputError && !(err instanceof RangeError),
  );

  // Over MAX_AST_NODES (10_000) flat statements
  const manyStatements = Array.from({ length: 2800 }, (_, i) => `const v${i} = ${i};`).join("\n");
  assert.throws(
    () => ast(manyStatements),
    (err: unknown) =>
      err instanceof EngineInputError &&
      /node count/i.test(err.message) &&
      !(err instanceof RangeError),
  );

  // Deeply nested JSON rejected cleanly before JSON.parse stack exhaustion
  const deepJson = `${'{"a":'.repeat(MAX_RECURSION_DEPTH + 10)}1${"}".repeat(MAX_RECURSION_DEPTH + 10)}`;
  assert.throws(
    () => ingest(deepJson),
    (err: unknown) => err instanceof EngineInputError && !(err instanceof RangeError),
  );

  // Oversized text rejected cleanly
  await assert.rejects(
    () => computeClient("heuristic-indexer", "a".repeat(MAX_INPUT_CHARS + 1), {}),
    (err: unknown) => err instanceof EngineInputError && /maximum length/i.test(err.message),
  );
});

test("runEdgeLatencyMatrix bounds concurrency and respects total wall-clock budget", async () => {
  const { runEdgeLatencyMatrix } = await import("../src/lib/byte-forge.server");
  const urls = Array.from({ length: 8 }, (_, i) => `https://node-${i}.example.com/health`).join(
    "\n",
  );

  let active = 0;
  let peak = 0;
  const mockFetch = (async () => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 15));
    active--;
    return new Response("ok", { status: 200 });
  }) as typeof fetch;

  const rows = await runEdgeLatencyMatrix(urls, mockFetch, {
    concurrency: 3,
    probeTimeoutMs: 500,
    totalBudgetMs: 5000,
  });
  assert.equal(rows.length, 8);
  assert.ok(peak <= 3 && peak >= 2, `expected peak concurrency <= 3 and >= 2, got ${peak}`);
  for (const row of rows) {
    assert.ok("status" in row && row.status === 200);
  }

  // Tight wall-clock budget cuts remaining slow probes cleanly
  const slowFetch = ((_input: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    })) as typeof fetch;
  const started = Date.now();
  const timedRows = await runEdgeLatencyMatrix(
    "https://slow-a.example.com https://slow-b.example.com",
    slowFetch,
    { concurrency: 2, probeTimeoutMs: 30, totalBudgetMs: 50 },
  );
  const elapsed = Date.now() - started;
  assert.equal(timedRows.length, 2);
  assert.ok(elapsed < 400, `expected bounded budget abort < 400ms, got ${elapsed}ms`);
  for (const row of timedRows) {
    assert.ok("status" in row && row.status === -1);
  }
});

test("POST /api/stripe/webhook returns HTTP 503 when webhook secrets are missing", async () => {
  const savedStripe = process.env["STRIPE_SECRET_KEY"];
  const savedWh = process.env["STRIPE_WEBHOOK_SECRET"];
  try {
    delete process.env["STRIPE_SECRET_KEY"];
    delete process.env["STRIPE_WEBHOOK_SECRET"];

    const res = await handleApiRoute(
      new Request("http://localhost:3000/api/stripe/webhook", {
        method: "POST",
        headers: {
          "stripe-signature": "t=1,v1=abc",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ id: "evt_missing_secret" }),
      }),
    );
    assert.equal(res?.status, 503);
  } finally {
    if (savedStripe === undefined) delete process.env["STRIPE_SECRET_KEY"];
    else process.env["STRIPE_SECRET_KEY"] = savedStripe;
    if (savedWh === undefined) delete process.env["STRIPE_WEBHOOK_SECRET"];
    else process.env["STRIPE_WEBHOOK_SECRET"] = savedWh;
  }
});

test("parseSavingsSummary validates shapes, coerces strings, and zeros invalid/negative values", async () => {
  const { parseSavingsSummary } = await import("../src/lib/savings-summary");

  assert.deepEqual(
    parseSavingsSummary({
      totalManualHoursSaved: 12.345,
      totalApiDollarsSaved: "45.678",
      totalRuns: "19",
    }),
    { totalManualHoursSaved: 12.35, totalApiDollarsSaved: 45.68, totalRuns: 19 },
  );

  assert.deepEqual(
    parseSavingsSummary({
      totalManualHoursSaved: -5,
      totalApiDollarsSaved: Number.NaN,
      totalRuns: "not-a-number",
    }),
    { totalManualHoursSaved: 0, totalApiDollarsSaved: 0, totalRuns: 0 },
  );

  assert.deepEqual(parseSavingsSummary(null), {
    totalManualHoursSaved: 0,
    totalApiDollarsSaved: 0,
    totalRuns: 0,
  });
  assert.deepEqual(parseSavingsSummary([1, 2, 3]), {
    totalManualHoursSaved: 0,
    totalApiDollarsSaved: 0,
    totalRuns: 0,
  });
});
