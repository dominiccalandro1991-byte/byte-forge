import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { getSupabaseClientOrNull } from "@/integrations/supabase/client";
import { isSupabaseConfigured } from "@/integrations/supabase/config";
import {
  getPreviewSession,
  subscribePreviewSession,
  type PreviewSession,
} from "@/lib/preview-auth-memory";

export type AuthSession = Session | PreviewSession;

export function useAuth() {
  const configured = isSupabaseConfigured();
  const [session, setSession] = useState<AuthSession | null>(() =>
    configured ? null : getPreviewSession(),
  );
  const [loading, setLoading] = useState<boolean>(() => configured);

  useEffect(() => {
    if (configured) {
      const client = getSupabaseClientOrNull();
      if (!client) {
        setLoading(false);
        return;
      }
      client.auth.getSession().then(({ data }) => {
        setSession(data.session);
        setLoading(false);
      });
      const {
        data: { subscription },
      } = client.auth.onAuthStateChange((_event, next) => {
        setSession(next);
        setLoading(false);
      });
      return () => subscription.unsubscribe();
    }

    setSession(getPreviewSession());
    setLoading(false);
    return subscribePreviewSession((next) => {
      setSession(next);
      setLoading(false);
    });
  }, [configured]);

  return {
    session,
    user: session?.user ?? null,
    loading,
    isPreviewMode: !configured,
  };
}
