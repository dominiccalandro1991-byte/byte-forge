import { createMiddleware } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./types";
import { verifyPreviewToken } from "@/lib/preview-sandbox";

function isNewSupabaseApiKey(value: string): boolean {
  return value.startsWith("sb_publishable_") || value.startsWith("sb_secret_");
}

function createSupabaseFetch(supabaseKey: string): typeof fetch {
  return (input, init) => {
    const headers = new Headers(
      typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined,
    );

    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    }

    if (
      isNewSupabaseApiKey(supabaseKey) &&
      headers.get("Authorization") === `Bearer ${supabaseKey}`
    ) {
      headers.delete("Authorization");
    }

    headers.set("apikey", supabaseKey);
    return fetch(input, { ...init, headers });
  };
}

export class ServiceUnavailableError extends Error {
  readonly status = 503;
  constructor(message: string) {
    super(message);
    this.name = "ServiceUnavailableError";
  }
}

export interface AuthContext {
  supabase: SupabaseClient<Database> | null;
  userId: string;
  userEmail: string | null;
  isSyntheticDemo: boolean;
}

export async function authenticateRequest(request: Request | undefined): Promise<AuthContext> {
  if (!request?.headers) {
    throw new Error("Unauthorized: No request headers available");
  }

  const authHeader = request.headers.get("authorization");
  if (!authHeader) {
    throw new Error("Unauthorized: No authorization header provided");
  }

  if (!authHeader.startsWith("Bearer ")) {
    throw new Error("Unauthorized: Only Bearer tokens are supported");
  }

  const token = authHeader.slice("Bearer ".length).trim();
  if (!token) {
    throw new Error("Unauthorized: No token provided");
  }

  const SUPABASE_URL = process.env["SUPABASE_URL"];
  const SUPABASE_PUBLISHABLE_KEY = process.env["SUPABASE_PUBLISHABLE_KEY"];

  // Connected Supabase mode: fail closed on non-Supabase tokens
  if (SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY) {
    if (token.split(".").length !== 3 || token.startsWith("preview.")) {
      throw new Error("Unauthorized: Invalid token");
    }

    const supabase = createClient<Database>(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      global: {
        fetch: createSupabaseFetch(SUPABASE_PUBLISHABLE_KEY),
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
      auth: {
        storage: undefined,
        persistSession: false,
        autoRefreshToken: false,
      },
    });

    const { data, error } = await supabase.auth.getClaims(token);
    if (error || !data?.claims || !data.claims.sub) {
      throw new Error("Unauthorized: Invalid token");
    }

    const email = typeof data.claims.email === "string" ? data.claims.email : null;
    return {
      supabase,
      userId: data.claims.sub,
      userEmail: email,
      isSyntheticDemo: false,
    };
  }

  if (process.env["NODE_ENV"] === "production") {
    throw new ServiceUnavailableError("Authentication service is not configured");
  }

  // Non-production preview fallback: only accepts HMAC-SHA256 signed server preview tokens
  const preview = await verifyPreviewToken(token);
  if (!preview) {
    throw new Error("Unauthorized: Invalid preview session token");
  }

  return {
    supabase: null,
    userId: preview.userId,
    userEmail: preview.email,
    isSyntheticDemo: true,
  };
}

export const requireSupabaseAuth = createMiddleware({ type: "function" }).server(
  async ({ next }) => {
    const request = getRequest();
    const auth = await authenticateRequest(request);
    return next({ context: auth });
  },
);
