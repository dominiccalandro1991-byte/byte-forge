import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Cpu, Gift, Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { getSupabaseClientOrNull } from "@/integrations/supabase/client";
import { lovable } from "@/integrations/lovable/index";
import { useAuth } from "@/hooks/use-auth";
import { setPreviewSession, type PreviewSession } from "@/lib/preview-auth-memory";

export const Route = createFileRoute("/auth")({
  head: () => ({
    meta: [
      { title: "Sign in — EngineCore" },
      {
        name: "description",
        content: "Sign in to your EngineCore console and claim 40 Free Spark Tokens.",
      },
      { property: "og:title", content: "Sign in — EngineCore" },
      {
        property: "og:description",
        content: "Sign in to your EngineCore console and claim 40 Free Spark Tokens.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AuthPage,
});

function AuthPage() {
  const navigate = useNavigate();
  const { session, loading, isPreviewMode } = useAuth();
  const [mode, setMode] = useState<"signin" | "signup">("signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!loading && session) navigate({ to: "/dashboard" });
  }, [loading, session, navigate]);

  async function submitPreviewAuth(
    action: "signup" | "signin",
    targetEmail: string,
    targetPassword: string,
  ) {
    const res = await fetch("/api/preview/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, email: targetEmail, password: targetPassword }),
    });
    const payload = (await res.json()) as {
      error?: string;
      session?: PreviewSession;
      granted?: number;
      balance?: number;
    };
    if (!res.ok || !payload.session) {
      throw new Error(payload.error ?? "Preview authentication failed");
    }
    setPreviewSession(payload.session);
    if (payload.granted && payload.granted > 0) {
      toast.success(`Welcome! ${payload.granted} Free Spark Tokens credited.`);
    } else {
      toast.success("Signed in to Preview Sandbox.");
    }
    navigate({ to: "/dashboard" });
  }

  async function handleEmail(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      if (isPreviewMode) {
        await submitPreviewAuth(mode, email, password);
        return;
      }

      const supabase = getSupabaseClientOrNull();
      if (!supabase) throw new Error("Supabase client is unavailable.");

      if (mode === "signup") {
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: { emailRedirectTo: `${window.location.origin}/dashboard` },
        });
        if (error) throw error;
        if (data.session) {
          toast.success("Account created — 40 Free Spark Tokens ready!");
          navigate({ to: "/dashboard" });
        } else {
          toast.success(
            "Check your email to confirm your account and claim your 40 Free Spark Tokens.",
          );
        }
      } else {
        const { error } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        if (error) throw error;
        navigate({ to: "/dashboard" });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  function handleQuickPreview() {
    setMode("signup");
    setEmail(`operator-${Date.now().toString(36)}@preview.local`);
    setPassword("");
    toast.info(
      "Preview email prefilled — enter a password (6+ characters) to create your account.",
    );
    document.getElementById("auth-password")?.focus();
  }

  async function handleOAuth(provider: "google" | "lovable") {
    if (isPreviewMode) {
      toast.error(
        "OAuth requires Supabase environment variables. Use Email or Preview Sandbox below.",
      );
      return;
    }
    const result = await lovable.auth.signInWithOAuth(provider, {
      redirect_uri: `${window.location.origin}/dashboard`,
    });
    if (result.error) {
      toast.error(result.error.message ?? "Sign-in failed");
      return;
    }
    if (result.redirected) return;
    navigate({ to: "/dashboard" });
  }

  return (
    <div className="flex min-h-[100dvh] items-center justify-center overflow-x-hidden bg-background bg-grid px-4 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))]">
      <div className="w-full max-w-md">
        <Link
          to="/"
          className="mb-6 flex min-h-[44px] items-center justify-center gap-2 text-foreground"
        >
          <Cpu className="h-7 w-7 text-neon" />
          <span className="font-display text-xl font-bold">EngineCore</span>
        </Link>

        <div className="panel-glass rounded-2xl p-6 sm:p-8">
          <div className="mb-5 flex items-start gap-3 rounded-xl border border-neon/30 bg-neon/5 p-3.5 text-xs">
            <Gift className="mt-0.5 h-4 w-4 shrink-0 text-neon" />
            <div>
              <p className="font-semibold text-foreground">40 Free Spark Tokens on signup</p>
              <p className="mt-0.5 text-muted-foreground">
                One-time starter grant credited automatically to test any of the 25 engines.
              </p>
            </div>
          </div>

          {isPreviewMode && (
            <div className="mb-5 rounded-xl border border-ember/40 bg-ember/10 p-3.5 text-xs text-foreground">
              <p className="font-semibold text-ember">Preview Sandbox Mode</p>
              <p className="mt-1 text-muted-foreground">
                Supabase env vars are not set yet. Sign up with email or launch an instant preview
                operator below.
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={handleQuickPreview}
                className="mt-3 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-ember/50 bg-background/80 px-4 py-2 text-xs font-semibold text-foreground transition-colors hover:bg-secondary disabled:opacity-60"
              >
                <Sparkles className="h-4 w-4 text-ember" />
                Prefill Preview Operator Email
              </button>
            </div>
          )}

          <h1 className="font-display text-2xl font-bold">
            {mode === "signin" ? "Welcome back, operator" : "Create your console"}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {mode === "signin"
              ? "Sign in to fire your engines."
              : "Sign up and start firing engines."}
          </p>

          {!isPreviewMode && (
            <>
              <div className="mt-6 grid gap-3">
                <button
                  type="button"
                  onClick={() => handleOAuth("google")}
                  className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-border bg-secondary px-4 py-2.5 text-sm font-medium transition-colors hover:bg-muted"
                >
                  Continue with Google
                </button>
                <button
                  type="button"
                  onClick={() => handleOAuth("lovable")}
                  className="lovable-auth-button flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-border bg-secondary px-4 py-2.5 text-sm font-medium transition-colors hover:bg-muted"
                >
                  Continue with Lovable
                </button>
              </div>

              <div className="my-6 flex items-center gap-3 text-xs text-muted-foreground">
                <div className="h-px flex-1 bg-border" />
                or with email
                <div className="h-px flex-1 bg-border" />
              </div>
            </>
          )}

          <form onSubmit={handleEmail} className="mt-5 grid gap-3">
            <div>
              <label htmlFor="auth-email" className="mb-1 block text-xs text-muted-foreground">
                Email address
              </label>
              <input
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="min-h-[44px] w-full rounded-lg border border-input bg-background px-4 py-2.5 text-base outline-none focus:ring-2 focus:ring-ring sm:text-sm"
              />
            </div>
            <div>
              <label htmlFor="auth-password" className="mb-1 block text-xs text-muted-foreground">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Choose a password (6+ characters)"
                className="min-h-[44px] w-full rounded-lg border border-input bg-background px-4 py-2.5 text-base outline-none focus:ring-2 focus:ring-ring sm:text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="mt-1 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-bold text-primary-foreground transition-transform hover:scale-[1.02] disabled:opacity-60 glow-primary"
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {mode === "signin" ? "Sign in" : "Create account"}
            </button>
          </form>

          <p className="mt-6 text-center text-sm text-muted-foreground">
            {mode === "signin" ? "New here? " : "Already have an account? "}
            <button
              type="button"
              onClick={() => setMode(mode === "signin" ? "signup" : "signin")}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center px-2 font-semibold text-neon hover:underline"
            >
              {mode === "signin" ? "Create an account" : "Sign in"}
            </button>
          </p>
        </div>
      </div>
    </div>
  );
}
