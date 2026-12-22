import { describe, it, expect } from "vitest";
import { estimateValueSaved, computeClient } from "./engine-compute";
import { isSafePublicHttpUrl } from "./url-safety";
import { PreviewSandboxStore, STARTER_GRANT_TOKENS } from "./preview-sandbox";
import { authenticateCronRequest } from "../integrations/supabase/cron-auth";

describe("Byte-Forge platform & monetization guards", () => {
  it("computes non-NaN valueSaved on engine runs", async () => {
    const res = await computeClient("ingestion-core", "a,b\n1,2", {});
    expect(res.valueSaved).toBeDefined();
    expect(res.valueSaved?.manualHoursSaved).toBeGreaterThan(0);
    expect(res.valueSaved?.apiDollarsSaved).toBeGreaterThan(0);

    const direct = estimateValueSaved("unknown-engine", "", {
      status: "info",
      summary: "",
      output: {},
    });
    expect(Number.isFinite(direct.manualHoursSaved)).toBe(true);
    expect(Number.isFinite(direct.apiDollarsSaved)).toBe(true);
  });

  it("blocks private/loopback/metadata SSRF URLs and allows public HTTPS", () => {
    expect(isSafePublicHttpUrl("https://example.com").ok).toBe(true);
    expect(isSafePublicHttpUrl("http://127.0.0.1:3000").ok).toBe(false);
    expect(isSafePublicHttpUrl("http://169.254.169.254/latest").ok).toBe(false);
    expect(isSafePublicHttpUrl("http://localhost").ok).toBe(false);
  });

  it("enforces idempotent starter grant and Stripe event deduplication", async () => {
    const store = new PreviewSandboxStore();
    await expect(store.signIn("ghost@example.com", "pass-123")).rejects.toThrow(
      /Invalid email or password/,
    );
    const user = await store.signUp("dev@example.com", "pass-123");
    expect(user.granted).toBe(STARTER_GRANT_TOKENS);
    const second = store.claimStarterGrant(user.userId, "dev@example.com");
    expect(second.claimed).toBe(false);
    expect(second.granted).toBe(0);

    const first = store.fulfillStripeCheckout({
      eventId: "evt_1",
      userId: user.userId,
      packId: "spark",
      sessionId: "cs_1",
    });
    expect(first.duplicate).toBe(false);
    const dup = store.fulfillStripeCheckout({
      eventId: "evt_1",
      userId: user.userId,
      packId: "spark",
      sessionId: "cs_1",
    });
    expect(dup.duplicate).toBe(true);
    expect(dup.balance).toBe(first.balance);
  });

  it("supports current and previous cron secrets for zero-downtime rotation", async () => {
    const oldCur = process.env["LOVABLE_CRON_SECRET"];
    const oldPrev = process.env["LOVABLE_CRON_SECRET_PREVIOUS"];
    try {
      process.env["LOVABLE_CRON_SECRET"] = "secret-cur";
      process.env["LOVABLE_CRON_SECRET_PREVIOUS"] = "secret-prev";
      expect(
        await authenticateCronRequest(
          new Request("http://localhost/api/cron/run-scheduled", {
            method: "POST",
            headers: { Authorization: "Bearer secret-prev" },
          }),
        ),
      ).toBeNull();
      const bad = await authenticateCronRequest(
        new Request("http://localhost/api/cron/run-scheduled", {
          method: "POST",
          headers: { Authorization: "Bearer nope" },
        }),
      );
      expect(bad?.status).toBe(401);
    } finally {
      if (oldCur === undefined) delete process.env["LOVABLE_CRON_SECRET"];
      else process.env["LOVABLE_CRON_SECRET"] = oldCur;
      if (oldPrev === undefined) delete process.env["LOVABLE_CRON_SECRET_PREVIOUS"];
      else process.env["LOVABLE_CRON_SECRET_PREVIOUS"] = oldPrev;
    }
  });
});
