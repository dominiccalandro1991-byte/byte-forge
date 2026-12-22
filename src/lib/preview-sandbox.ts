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

function getWebCrypto(): Crypto {
  if (typeof globalThis !== "undefined" && globalThis.crypto) {
    return globalThis.crypto;
  }
  throw new Error("Web Crypto API is unavailable in this runtime");
}

function makeId(): string {
  const webCrypto = getWebCrypto();
  if (typeof webCrypto.randomUUID === "function") {
    return webCrypto.randomUUID();
  }
  const bytes = webCrypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytesToHex(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const buf = new ArrayBuffer(hex.length / 2);
  const out = new Uint8Array(buf);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(b64: string): Uint8Array<ArrayBuffer> | null {
  if (!b64 || !/^[A-Za-z0-9_-]+$/.test(b64)) return null;
  try {
    const padded =
      b64.replace(/-/g, "+").replace(/_/g, "/") + "==".slice(0, (4 - (b64.length % 4)) % 4);
    const binary = atob(padded);
    const buf = new ArrayBuffer(binary.length);
    const out = new Uint8Array(buf);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

const PBKDF2_ITERATIONS = 100_000;
const PREVIEW_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

async function derivePasswordBytes(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const webCrypto = getWebCrypto();
  const enc = new TextEncoder();
  const keyMaterial = await webCrypto.subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await webCrypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt,
      iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    256,
  );
  return new Uint8Array(bits);
}

async function hashPassword(password: string): Promise<string> {
  const salt = getWebCrypto().getRandomValues(new Uint8Array(16));
  const derived = await derivePasswordBytes(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(derived)}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") return false;
  const iterations = Number.parseInt(parts[1] ?? "", 10);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 500_000) return false;
  const salt = hexToBytes(parts[2] ?? "");
  const expected = hexToBytes(parts[3] ?? "");
  if (!salt || !expected || salt.length < 16 || expected.length !== 32) return false;
  const actual = await derivePasswordBytes(password, salt, iterations);
  return constantTimeEqual(actual, expected);
}

function getPreviewSecretBytes(): Uint8Array<ArrayBuffer> {
  const g = globalThis as typeof globalThis & {
    __byteForgePreviewSecret?: Uint8Array<ArrayBuffer>;
  };
  if (!g.__byteForgePreviewSecret) {
    const buf = new ArrayBuffer(32);
    const bytes = new Uint8Array(buf);
    getWebCrypto().getRandomValues(bytes);
    g.__byteForgePreviewSecret = bytes;
  }
  return g.__byteForgePreviewSecret;
}

async function getPreviewSigningKey(): Promise<CryptoKey> {
  return getWebCrypto().subtle.importKey(
    "raw",
    getPreviewSecretBytes(),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signPreviewToken(userId: string, email: string): Promise<string> {
  const enc = new TextEncoder();
  const payloadBytes = enc.encode(
    JSON.stringify({ sub: userId, email, exp: Date.now() + PREVIEW_TOKEN_TTL_MS }),
  );
  const payload = bytesToBase64Url(payloadBytes);
  const key = await getPreviewSigningKey();
  const sigBuf = await getWebCrypto().subtle.sign("HMAC", key, enc.encode(payload));
  const sig = bytesToBase64Url(new Uint8Array(sigBuf));
  return `preview.${payload}.${sig}`;
}

export async function verifyPreviewToken(
  token: string,
): Promise<{ userId: string; email: string } | null> {
  if (!token.startsWith("preview.")) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [, payload, sig] = parts;
  if (!payload || !sig) return null;

  const sigBytes = base64UrlToBytes(sig);
  if (!sigBytes) return null;

  try {
    const key = await getPreviewSigningKey();
    const enc = new TextEncoder();
    const valid = await getWebCrypto().subtle.verify("HMAC", key, sigBytes, enc.encode(payload));
    if (!valid) return null;

    const payloadBytes = base64UrlToBytes(payload);
    if (!payloadBytes) return null;
    const parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as {
      sub?: unknown;
      email?: unknown;
      exp?: unknown;
    };
    if (typeof parsed.sub !== "string" || typeof parsed.email !== "string") return null;
    if (
      typeof parsed.exp !== "number" ||
      !Number.isFinite(parsed.exp) ||
      parsed.exp <= Date.now()
    ) {
      return null;
    }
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

  async signUp(
    email: string,
    password: string,
  ): Promise<{ userId: string; email: string; granted: number; balance: number }> {
    const normalized = email.trim().toLowerCase();
    const existing = this.usersByEmail.get(normalized);
    if (existing) {
      throw new Error(
        "An account with this email already exists in preview mode. Sign in instead.",
      );
    }
    const userId = makeId();
    const passwordHash = await hashPassword(password);
    this.usersByEmail.set(normalized, {
      userId,
      email: normalized,
      passwordHash,
    });
    const claim = this.claimStarterGrant(userId, normalized);
    return { userId, email: normalized, granted: claim.granted, balance: claim.balance };
  }

  async signIn(
    email: string,
    password: string,
  ): Promise<{ userId: string; email: string; granted: number; balance: number }> {
    const normalized = email.trim().toLowerCase();
    const existing = this.usersByEmail.get(normalized);
    if (!existing) {
      throw new Error("Invalid email or password.");
    }
    const matches = await verifyPassword(password, existing.passwordHash);
    if (!matches) {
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
