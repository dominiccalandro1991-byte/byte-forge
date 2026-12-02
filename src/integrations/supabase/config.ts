export function getPublicSupabaseEnv(): { url: string; key: string } | null {
  const url =
    (typeof import.meta !== "undefined" && import.meta.env?.["VITE_SUPABASE_URL"]) ||
    (typeof process !== "undefined" ? process.env?.["SUPABASE_URL"] : undefined);
  const key =
    (typeof import.meta !== "undefined" && import.meta.env?.["VITE_SUPABASE_PUBLISHABLE_KEY"]) ||
    (typeof process !== "undefined" ? process.env?.["SUPABASE_PUBLISHABLE_KEY"] : undefined);

  if (!url || !key) return null;
  return { url, key };
}

export function isSupabaseConfigured(): boolean {
  return getPublicSupabaseEnv() !== null;
}

export function isServerSupabaseAdminConfigured(): boolean {
  if (typeof process === "undefined") return false;
  return Boolean(process.env?.["SUPABASE_URL"] && process.env?.["SUPABASE_SERVICE_ROLE_KEY"]);
}
