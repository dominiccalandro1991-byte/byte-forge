import { createMiddleware } from "@tanstack/react-start";
import { getSupabaseClientOrNull } from "./client";
import { getPreviewSession } from "@/lib/preview-auth-memory";

export const attachSupabaseAuth = createMiddleware({ type: "function" }).client(
  async ({ next }) => {
    const client = getSupabaseClientOrNull();
    if (client) {
      const { data } = await client.auth.getSession();
      const token = data.session?.access_token;
      return next({
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
    }

    const preview = getPreviewSession();
    return next({
      headers: preview?.access_token ? { Authorization: `Bearer ${preview.access_token}` } : {},
    });
  },
);
