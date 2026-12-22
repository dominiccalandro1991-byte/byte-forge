import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Cpu, Coins, Loader2, ArrowLeft, Zap, Check, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { TOKEN_PACKS } from "@/lib/engines";
import { getAccountOverview } from "@/lib/engines.functions";
import { useAuth } from "@/hooks/use-auth";
import { getSupabaseClientOrNull } from "@/integrations/supabase/client";
import { getPreviewSession } from "@/lib/preview-auth-memory";

export const Route = createFileRoute("/tokens")({
  head: () => ({
    meta: [
      { title: "Buy Tokens — EngineCore" },
      {
        name: "description",
        content: "Fuel up: buy Spark, Surge, Storm, or Supernova token packs via Stripe Checkout.",
      },
      { property: "og:title", content: "Buy Tokens — EngineCore" },
      {
        property: "og:description",
        content: "Fuel up: buy Spark, Surge, Storm, or Supernova token packs via Stripe Checkout.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: TokensPage,
});

function TokensPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { session, loading, isPreviewMode } = useAuth();
  const fetchOverview = useServerFn(getAccountOverview);
  const [busyPack, setBusyPack] = useState<string | null>(null);
  const [checkoutBanner, setCheckoutBanner] = useState<"success" | "canceled" | null>(null);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);

  const { data } = useQuery({
    queryKey: ["overview", session?.user.id],
    queryFn: () => fetchOverview(),
    enabled: !!session,
  });

  useEffect(() => {
    if (!loading && !session) navigate({ to: "/auth" });
  }, [loading, session, navigate]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const status = new URLSearchParams(window.location.search).get("checkout");
    if (status === "success" || status === "canceled") {
      setCheckoutBanner(status);
      if (status === "success") {
        void queryClient.invalidateQueries({ queryKey: ["overview"] });
      }
    }
  }, [queryClient]);

  async function getAccessToken(): Promise<string | null> {
    if (isPreviewMode) {
      return getPreviewSession()?.access_token ?? null;
    }
    const client = getSupabaseClientOrNull();
    if (!client) return null;
    const { data: sessionData } = await client.auth.getSession();
    return sessionData.session?.access_token ?? null;
  }

  async function handleBuy(packId: string) {
    setBusyPack(packId);
    setCheckoutUrl(null);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("Sign in required to purchase tokens.");

      const res = await fetch("/api/stripe/checkout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ packId }),
      });
      const payload = (await res.json()) as {
        mode?: string;
        url?: string;
        tokens?: number;
        error?: string;
        isSyntheticDemo?: boolean;
      };

      if (!res.ok) {
        throw new Error(payload.error ?? "Checkout initialization failed");
      }

      if (payload.mode === "stripe" && payload.url) {
        let parsedCheckout: URL;
        try {
          parsedCheckout = new URL(payload.url);
        } catch {
          throw new Error("Invalid checkout URL returned by server.");
        }
        if (parsedCheckout.protocol !== "https:") {
          throw new Error("Checkout URL must use HTTPS.");
        }
        setCheckoutUrl(parsedCheckout.toString());
        window.location.assign(parsedCheckout.toString());
        return;
      }

      if (payload.mode === "preview_demo" && payload.tokens) {
        toast.success(
          `Preview Mode: ${payload.tokens.toLocaleString()} tokens added (no real charge).`,
        );
        await queryClient.invalidateQueries({ queryKey: ["overview"] });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Purchase failed");
    } finally {
      setBusyPack(null);
    }
  }

  if (loading || !session) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-background">
        <Cpu className="h-8 w-8 animate-pulse text-neon" />
      </div>
    );
  }

  return (
    <div className="min-h-[100dvh] overflow-x-hidden bg-background bg-grid pb-[env(safe-area-inset-bottom)]">
      <header className="sticky top-0 z-50 border-b border-border/60 bg-background/70 pt-[env(safe-area-inset-top)] backdrop-blur-xl">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-2 px-4 py-3 sm:px-6 sm:py-4">
          <Link
            to="/dashboard"
            className="flex min-h-[44px] items-center gap-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" /> Console
          </Link>
          <div className="flex items-center gap-2">
            <Cpu className="h-5 w-5 text-neon" />
            <span className="font-display font-bold">Fuel Depot</span>
          </div>
          <div className="flex min-h-[44px] items-center gap-2 rounded-lg border border-neon/40 bg-neon/10 px-3 py-1.5 text-sm font-bold text-neon">
            <Coins className="h-4 w-4" />
            {(data?.balance ?? 0).toLocaleString()}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-10">
        <h1 className="font-display text-center text-3xl font-bold tracking-tight sm:text-4xl">
          Fuel up
        </h1>
        <p className="mx-auto mt-3 max-w-md text-center text-muted-foreground">
          Tokens never expire and work across every engine. Choose your charge.
        </p>

        {checkoutBanner === "success" && (
          <div className="mx-auto mt-6 max-w-xl rounded-xl border border-neon/40 bg-neon/10 p-4 text-center text-sm text-neon">
            Stripe Checkout completed. Your token balance updates automatically as soon as the
            webhook settles.
          </div>
        )}
        {checkoutBanner === "canceled" && (
          <div className="mx-auto mt-6 max-w-xl rounded-xl border border-border bg-card p-4 text-center text-sm text-muted-foreground">
            Checkout canceled — no charges were made.
          </div>
        )}
        {checkoutUrl && checkoutUrl.startsWith("https://") && (
          <div className="mx-auto mt-6 max-w-xl rounded-xl border border-neon/40 bg-card p-4 text-center text-sm">
            <a
              href={checkoutUrl}
              rel="noopener noreferrer"
              className="inline-flex min-h-[44px] items-center gap-2 font-semibold text-neon underline"
            >
              Continue to Stripe Checkout <ExternalLink className="h-4 w-4" />
            </a>
          </div>
        )}
        {isPreviewMode && (
          <p className="mx-auto mt-4 max-w-xl text-center text-xs text-ember">
            Preview Sandbox Mode: Pack purchases simulate Stripe fulfillment locally (no real
            payment). Connect Supabase & Stripe keys for live billing.
          </p>
        )}

        <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {TOKEN_PACKS.map((pack) => (
            <div
              key={pack.id}
              className={`flex flex-col rounded-2xl border p-6 text-center ${
                pack.featured ? "border-neon/50 bg-neon/5 glow-primary" : "border-border bg-card"
              }`}
            >
              {pack.featured && (
                <span className="mx-auto mb-3 inline-block rounded-full bg-primary px-3 py-0.5 text-xs font-bold text-primary-foreground">
                  MOST POPULAR
                </span>
              )}
              <h3 className="font-display text-2xl font-bold">{pack.name}</h3>
              <p className="font-display mt-2 text-4xl font-bold text-neon">
                {pack.tokens.toLocaleString()}
              </p>
              <p className="text-xs uppercase tracking-widest text-muted-foreground">tokens</p>
              <p className="mt-4 text-2xl font-semibold">${(pack.priceCents / 100).toFixed(0)}</p>
              <p className="mt-1 flex-1 text-sm text-muted-foreground">{pack.tagline}</p>
              <button
                type="button"
                onClick={() => handleBuy(pack.id)}
                disabled={busyPack !== null}
                className="mt-6 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 text-sm font-bold text-primary-foreground transition-transform hover:scale-[1.03] disabled:opacity-50 glow-primary"
              >
                {busyPack === pack.id ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Zap className="h-4 w-4" />
                )}
                Buy {pack.name}
              </button>
            </div>
          ))}
        </div>

        {data?.orders.length ? (
          <section className="panel-glass mt-12 rounded-2xl p-6">
            <h3 className="font-display mb-4 flex items-center gap-2 text-lg font-bold">
              <Check className="h-5 w-5 text-neon" /> Order history
            </h3>
            <ul className="space-y-2">
              {data.orders.map((order) => (
                <li
                  key={order.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm"
                >
                  <span>
                    {order.pack_id} · {order.tokens.toLocaleString()} tokens
                  </span>
                  <span className="text-muted-foreground">
                    ${(order.amount_cents / 100).toFixed(2)} · {order.status} ·{" "}
                    {new Date(order.created_at).toLocaleDateString()}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </main>
    </div>
  );
}
