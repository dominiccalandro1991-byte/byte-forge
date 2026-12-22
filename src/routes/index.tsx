import { createFileRoute, Link } from "@tanstack/react-router";
import {
  Sparkles,
  Filter,
  Code2,
  PenLine,
  BarChart3,
  Globe,
  Zap,
  ArrowRight,
  Cpu,
  Gift,
} from "lucide-react";
import { ENGINES, TOKEN_PACKS } from "@/lib/engines";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "EngineCore — The AI Engine Marketplace" },
      {
        name: "description",
        content:
          "25 independent diagnostic engines for research, engineering, code, deployment and reliability.",
      },
      { property: "og:title", content: "EngineCore — The AI Engine Marketplace" },
      {
        property: "og:description",
        content:
          "25 independent diagnostic engines for research, engineering, code, deployment and reliability.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Landing,
});

const ICONS = {
  sparkles: Sparkles,
  filter: Filter,
  code: Code2,
  pen: PenLine,
  chart: BarChart3,
  globe: Globe,
} as const;

const ACCENT_CLASSES = {
  neon: "text-neon border-neon/30 hover:glow-primary",
  volt: "text-volt border-volt/30 hover:glow-volt",
  ember: "text-ember border-ember/30",
} as const;

function Landing() {
  return (
    <div className="min-h-[100dvh] overflow-x-hidden bg-background bg-grid pb-[env(safe-area-inset-bottom)]">
      {/* Nav */}
      <header className="sticky top-0 z-50 border-b border-border/60 bg-background/70 pt-[env(safe-area-inset-top)] backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6 sm:py-4">
          <Link to="/" className="flex min-h-[44px] items-center gap-2">
            <Cpu className="h-6 w-6 shrink-0 text-neon" />
            <span className="font-display text-lg font-bold tracking-tight">EngineCore</span>
          </Link>
          <div className="flex items-center gap-2 sm:gap-3">
            <Link
              to="/auth"
              className="inline-flex min-h-[44px] items-center px-3 text-sm text-muted-foreground transition-colors hover:text-foreground"
            >
              Sign in
            </Link>
            <Link
              to="/auth"
              className="inline-flex min-h-[44px] items-center rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-transform hover:scale-105 glow-primary"
            >
              Launch Console
            </Link>
          </div>
        </div>
      </header>

      {/* Hero */}
      <section className="relative mx-auto max-w-6xl px-4 pb-20 pt-16 text-center sm:px-6 sm:pb-24 sm:pt-24">
        <div
          className="pointer-events-none absolute inset-0 -z-10"
          style={{
            background:
              "radial-gradient(ellipse 60% 50% at 50% 0%, oklch(0.85 0.18 195 / 12%), transparent), radial-gradient(ellipse 40% 40% at 80% 60%, oklch(0.62 0.22 295 / 10%), transparent)",
          }}
        />
        <div className="mx-auto mb-6 inline-flex items-center gap-2 rounded-full border border-neon/30 bg-neon/5 px-4 py-1.5 text-xs font-medium text-neon">
          <Zap className="h-3.5 w-3.5" />
          25 engines. Independent workflows.
        </div>
        <h1 className="font-display mx-auto max-w-3xl text-4xl font-bold leading-[1.05] tracking-tight sm:text-5xl md:text-7xl">
          Fire any engine. <span className="text-neon text-glow">Pay per spark.</span>
        </h1>
        <p className="mx-auto mt-6 max-w-xl text-base text-muted-foreground sm:text-lg">
          A marketplace of specialized diagnostic engines — each one tuned to do a single thing
          brilliantly. New operators start with{" "}
          <span className="font-semibold text-foreground">40 Free Spark Tokens</span>.
        </p>
        <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
          <Link
            to="/auth"
            className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-primary px-7 py-3.5 text-base font-bold text-primary-foreground transition-transform hover:scale-105 glow-primary"
          >
            <Gift className="h-4 w-4" />
            Claim 40 Free Tokens <ArrowRight className="h-4 w-4" />
          </Link>
          <a
            href="#engines"
            className="inline-flex min-h-[48px] items-center rounded-xl border border-border px-7 py-3.5 text-base font-medium text-foreground transition-colors hover:bg-secondary"
          >
            Meet the engines
          </a>
        </div>
      </section>

      {/* Engine grid */}
      <section id="engines" className="mx-auto max-w-6xl px-4 pb-20 sm:px-6 sm:pb-24">
        <h2 className="font-display mb-2 text-center text-3xl font-bold tracking-tight">
          The Engine Room
        </h2>
        <p className="mb-10 text-center text-muted-foreground">
          Inspect any engine publicly. Sign in when you are ready to run and persist results.
        </p>
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {ENGINES.map((engine) => {
            const Icon = ICONS[engine.icon as keyof typeof ICONS] ?? Sparkles;
            return (
              <Link
                key={engine.id}
                to="/engines/$engineId"
                params={{ engineId: engine.id }}
                className={`group block rounded-2xl border bg-card p-6 transition-all hover:-translate-y-1 ${ACCENT_CLASSES[engine.accent]}`}
              >
                <div className="mb-4 flex items-center justify-between gap-2">
                  <Icon className="h-8 w-8 shrink-0" />
                  <span className="rounded-full border border-border px-3 py-1 text-xs font-semibold text-muted-foreground">
                    {engine.tokenCost} {engine.tokenCost === 1 ? "token" : "tokens"}/run
                  </span>
                </div>
                <h3 className="font-display text-xl font-bold text-foreground">{engine.name}</h3>
                <p className="mt-1 text-sm font-medium">{engine.tagline}</p>
                <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                  {engine.description}
                </p>
              </Link>
            );
          })}
        </div>
      </section>

      {/* Token packs */}
      <section className="mx-auto max-w-6xl px-4 pb-20 sm:px-6 sm:pb-24">
        <h2 className="font-display mb-2 text-center text-3xl font-bold tracking-tight">Fuel Up</h2>
        <p className="mb-10 text-center text-muted-foreground">
          Tokens never expire. Spend them on any engine, any time.
        </p>
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {TOKEN_PACKS.map((pack) => (
            <Link
              key={pack.id}
              to="/tokens"
              className={`block rounded-2xl border p-6 text-center transition-transform hover:-translate-y-1 ${
                pack.featured ? "border-neon/50 bg-neon/5 glow-primary" : "border-border bg-card"
              }`}
            >
              {pack.featured && (
                <span className="mb-3 inline-block rounded-full bg-primary px-3 py-0.5 text-xs font-bold text-primary-foreground">
                  MOST POPULAR
                </span>
              )}
              <h3 className="font-display text-2xl font-bold">{pack.name}</h3>
              <p className="font-display mt-2 text-4xl font-bold text-neon">
                {pack.tokens.toLocaleString()}
              </p>
              <p className="text-xs uppercase tracking-widest text-muted-foreground">tokens</p>
              <p className="mt-4 text-2xl font-semibold">${(pack.priceCents / 100).toFixed(0)}</p>
              <p className="mt-1 text-sm text-muted-foreground">{pack.tagline}</p>
            </Link>
          ))}
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-border/60 py-10 pb-[calc(2.5rem+env(safe-area-inset-bottom))] text-center text-sm text-muted-foreground">
        <div className="flex items-center justify-center gap-2">
          <Cpu className="h-4 w-4 text-neon" />
          <span className="font-display font-semibold">EngineCore</span>
        </div>
        <p className="mt-2">The AI engine marketplace. Fire responsibly.</p>
      </footer>
    </div>
  );
}
