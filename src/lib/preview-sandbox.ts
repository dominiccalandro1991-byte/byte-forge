// Preview-mode in-memory synthetic store (only active when SUPABASE_URL is unconfigured).
// Always tags responses/state with isSyntheticDemo: true.
import { ENGINE_MAP, TOKEN_PACKS } from "./engines";

export const STARTER_GRANT_TOKENS = 40;

export interface SandboxProfile {
  user_id: string;
  email: string;
  starter_grant_claimed: boolean;
  starter_grant_tokens: number;
  created_at: string;
}

export interface SandboxLedgerRow {
  id: string;
  user_id: string;
  amount: number;
  kind: string;
  engine_id: string | null;
  note: string | null;
  created_at: string;
}

export interface SandboxRunRow {
  id: string;
  user_id: string;
  engine_id: string;
  prompt: string;
  result: string | null;
  tokens_spent: number;
  manual_hours_saved: number;
  api_dollars_saved: number;
  scheduled_run_id: string | null;
  created_at: string;
}

export interface SandboxOrderRow {
  id: string;
  user_id: string;
  pack_id: string;
  tokens: number;
  amount_cents: number;
  status: string;
  provider_ref: string | null;
  created_at: string;
}

export interface SandboxScheduledRun {
  id: string;
  user_id: string;
  engine_id: string;
  frequency: "daily" | "weekly";
  prompt: string;
  params: Record<string, string>;
  enabled: boolean;
  last_run_at: string | null;
  last_status: string | null;
  last_error: string | null;
  next_run_at: string;
  created_at: string;
  updated_at: string;
}

function makeId(): string {
  if (typeof globalThis !== "undefined" && globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  return "id-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function quickHash(text: string): string {
  let h1 = 0xdeadbeef,
    h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

function toBase64Url(str: string): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(str, "utf8").toString("base64url");
  }
  return btoa(unescape(encodeURIComponent(str)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function fromBase64Url(b64: string): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(b64, "base64url").toString("utf8");
  }
  const padded =
    b64.replace(/-/g, "+").replace(/_/g, "/") + "==".slice(0, (4 - (b64.length % 4)) % 4);
  return decodeURIComponent(escape(atob(padded)));
}

const PREVIEW_SECRET = quickHash(Math.random().toString(36) + ":" + Date.now());

export function signPreviewToken(userId: string, email: string): string {
  const payload = toBase64Url(JSON.stringify({ sub: userId, email }));
  const sig = quickHash(`${PREVIEW_SECRET}:${payload}`);
  return `preview.${payload}.${sig}`;
}

export function verifyPreviewToken(token: string): { userId: string; email: string } | null {
  if (!token.startsWith("preview.")) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [, payload, sig] = parts;
  if (!payload || !sig) return null;

  const expectedSig = quickHash(`${PREVIEW_SECRET}:${payload}`);
  if (sig !== expectedSig) return null;

  try {
    const parsed = JSON.parse(fromBase64Url(payload)) as {
      sub?: string;
      email?: string;
    };
    if (!parsed.sub || !parsed.email) return null;
    return { userId: parsed.sub, email: parsed.email };
  } catch {
    return null;
  }
}

export function computeNextRunAt(frequency: "daily" | "weekly", from = new Date()): string {
  const next = new Date(from.getTime());
  if (frequency === "weekly") {
    next.setUTCDate(next.getUTCDate() + 7);
  } else {
    next.setUTCDate(next.getUTCDate() + 1);
  }
  return next.toISOString();
}

export class PreviewSandboxStore {
  profiles = new Map<string, SandboxProfile>();
  usersByEmail = new Map<string, { userId: string; email: string; passwordHash: string }>();
  balances = new Map<string, number>();
  ledger: SandboxLedgerRow[] = [];
  runs: SandboxRunRow[] = [];
  orders: SandboxOrderRow[] = [];
  stripeEvents = new Set<string>();
  scheduledRuns = new Map<string, SandboxScheduledRun>();

  private hashPassword(password: string): string {
    return quickHash("byte-forge-pw:" + password);
  }

  signUp(
    email: string,
    password: string,
  ): { userId: string; email: string; granted: number; balance: number } {
    const normalized = email.trim().toLowerCase();
    const existing = this.usersByEmail.get(normalized);
    if (existing) {
      throw new Error(
        "An account with this email already exists in preview mode. Sign in instead.",
      );
    }
    const userId = makeId();
    this.usersByEmail.set(normalized, {
      userId,
      email: normalized,
      passwordHash: this.hashPassword(password),
    });
    const claim = this.claimStarterGrant(userId, normalized);
    return { userId, email: normalized, granted: claim.granted, balance: claim.balance };
  }

  signIn(
    email: string,
    password: string,
  ): { userId: string; email: string; granted: number; balance: number } {
    const normalized = email.trim().toLowerCase();
    const existing = this.usersByEmail.get(normalized);
    if (!existing) {
      const userId = makeId();
      this.usersByEmail.set(normalized, {
        userId,
        email: normalized,
        passwordHash: this.hashPassword(password),
      });
      const claim = this.claimStarterGrant(userId, normalized);
      return { userId, email: normalized, granted: claim.granted, balance: claim.balance };
    }
    if (existing.passwordHash !== this.hashPassword(password)) {
      throw new Error("Invalid email or password.");
    }
    const claim = this.claimStarterGrant(existing.userId, existing.email);
    return {
      userId: existing.userId,
      email: existing.email,
      granted: claim.granted,
      balance: claim.balance,
    };
  }

  claimStarterGrant(
    userId: string,
    email: string,
  ): { claimed: boolean; granted: number; balance: number } {
    let profile = this.profiles.get(userId);
    if (!profile) {
      profile = {
        user_id: userId,
        email,
        starter_grant_claimed: false,
        starter_grant_tokens: 0,
        created_at: new Date().toISOString(),
      };
      this.profiles.set(userId, profile);
    }

    if (profile.starter_grant_claimed) {
      return { claimed: false, granted: 0, balance: this.balances.get(userId) ?? 0 };
    }

    profile.starter_grant_claimed = true;
    profile.starter_grant_tokens = STARTER_GRANT_TOKENS;
    const nextBalance = (this.balances.get(userId) ?? 0) + STARTER_GRANT_TOKENS;
    this.balances.set(userId, nextBalance);
    this.ledger.unshift({
      id: makeId(),
      user_id: userId,
      amount: STARTER_GRANT_TOKENS,
      kind: "starter_grant",
      engine_id: null,
      note: `Welcome Spark starter grant (${STARTER_GRANT_TOKENS} tokens)`,
      created_at: new Date().toISOString(),
    });
    return { claimed: true, granted: STARTER_GRANT_TOKENS, balance: nextBalance };
  }

  spendTokens(userId: string, amount: number, engineId: string): number {
    if (!Number.isInteger(amount) || amount <= 0) throw new Error("Invalid token cost");
    const cur = this.balances.get(userId) ?? 0;
    if (cur < amount) throw new Error("INSUFFICIENT_TOKENS");
    const next = cur - amount;
    this.balances.set(userId, next);
    this.ledger.unshift({
      id: makeId(),
      user_id: userId,
      amount: -amount,
      kind: "spend",
      engine_id: engineId,
      note: null,
      created_at: new Date().toISOString(),
    });
    return next;
  }

  grantTokens(userId: string, amount: number, kind: string, note: string): number {
    if (!Number.isInteger(amount) || amount <= 0) throw new Error("Invalid token grant");
    const next = (this.balances.get(userId) ?? 0) + amount;
    this.balances.set(userId, next);
    this.ledger.unshift({
      id: makeId(),
      user_id: userId,
      amount,
      kind,
      engine_id: null,
      note,
      created_at: new Date().toISOString(),
    });
    return next;
  }

  fulfillStripeCheckout(args: {
    eventId: string;
    userId: string;
    packId: string;
    orderId?: string | null;
    sessionId: string;
  }): { duplicate: boolean; balance: number; tokens: number } {
    const pack = TOKEN_PACKS.find((p) => p.id === args.packId);
    if (!pack) throw new Error("Unknown token pack");
    if (this.stripeEvents.has(args.eventId)) {
      return { duplicate: true, balance: this.balances.get(args.userId) ?? 0, tokens: 0 };
    }
    this.stripeEvents.add(args.eventId);

    const existingOrder = args.orderId
      ? this.orders.find((o) => o.id === args.orderId && o.user_id === args.userId)
      : undefined;
    if (existingOrder) {
      existingOrder.status = "completed";
      existingOrder.provider_ref = args.sessionId;
    } else {
      this.orders.unshift({
        id: args.orderId ?? makeId(),
        user_id: args.userId,
        pack_id: pack.id,
        tokens: pack.tokens,
        amount_cents: pack.priceCents,
        status: "completed",
        provider_ref: args.sessionId,
        created_at: new Date().toISOString(),
      });
    }

    const balance = this.grantTokens(
      args.userId,
      pack.tokens,
      "purchase",
      `${pack.name} pack (${pack.tokens} tokens) · ${args.sessionId}`,
    );
    return { duplicate: false, balance, tokens: pack.tokens };
  }

  recordRun(row: Omit<SandboxRunRow, "id" | "created_at">): SandboxRunRow {
    const saved: SandboxRunRow = {
      ...row,
      id: makeId(),
      created_at: new Date().toISOString(),
    };
    this.runs.unshift(saved);
    return saved;
  }

  createScheduledRun(
    userId: string,
    engineId: string,
    frequency: "daily" | "weekly",
    prompt: string,
    params: Record<string, string>,
  ): SandboxScheduledRun {
    if (!ENGINE_MAP.has(engineId)) throw new Error("Unknown engine");
    const now = new Date().toISOString();
    const row: SandboxScheduledRun = {
      id: makeId(),
      user_id: userId,
      engine_id: engineId,
      frequency,
      prompt,
      params,
      enabled: true,
      last_run_at: null,
      last_status: "pending",
      last_error: null,
      next_run_at: computeNextRunAt(frequency),
      created_at: now,
      updated_at: now,
    };
    this.scheduledRuns.set(row.id, row);
    return row;
  }
}

const globalForSandbox = globalThis as unknown as {
  __byteForgePreviewSandbox?: PreviewSandboxStore;
};
export const previewSandbox =
  globalForSandbox.__byteForgePreviewSandbox ??
  (globalForSandbox.__byteForgePreviewSandbox = new PreviewSandboxStore());
