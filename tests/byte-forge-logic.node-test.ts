import test from "node:test";
import assert from "node:assert/strict";
import { computeClient, estimateValueSaved } from "../src/lib/engine-compute";
import { isSafePublicHttpUrl } from "../src/lib/url-safety";
import {
  PreviewSandboxStore,
  STARTER_GRANT_TOKENS,
  computeNextRunAt,
} from "../src/lib/preview-sandbox";
import { authenticateCronRequest } from "../src/integrations/supabase/cron-auth";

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

test("PreviewSandboxStore enforces idempotent starter grant, atomic spend, and Stripe event deduplication", () => {
  const store = new PreviewSandboxStore();
  const signup = store.signUp("alice@example.com", "secret-pass");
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
