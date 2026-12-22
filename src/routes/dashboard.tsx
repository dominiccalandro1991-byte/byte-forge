import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Sparkles,
  Filter,
  Code2,
  PenLine,
  BarChart3,
  Globe,
  Cpu,
  Zap,
  LogOut,
  Coins,
  History,
  ArrowRight,
  Clock,
  DollarSign,
  CalendarClock,
  Play,
  Pause,
  Trash2,
  Loader2,
  Search,
} from "lucide-react";
import { toast } from "sonner";
import { ENGINES } from "@/lib/engines";
import {
  createScheduledRun,
  deleteScheduledRun,
  getAccountOverview,
  toggleScheduledRun,
  triggerScheduledRunNow,
} from "@/lib/engines.functions";
import { useAuth } from "@/hooks/use-auth";
import { getSupabaseClientOrNull } from "@/integrations/supabase/client";
import { setPreviewSession } from "@/lib/preview-auth-memory";

export const Route = createFileRoute("/dashboard")({
  head: () => ({
    meta: [
      { title: "Console — EngineCore" },
      {
        name: "description",
        content:
          "Your EngineCore console: token balance, engines, scheduled runs, and lifetime savings.",
      },
      { property: "og:title", content: "Console — EngineCore" },
      {
        property: "og:description",
        content:
          "Your EngineCore console: token balance, engines, scheduled runs, and lifetime savings.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Dashboard,
});

const ICONS = {
  sparkles: Sparkles,
  filter: Filter,
  code: Code2,
  pen: PenLine,
  chart: BarChart3,
  globe: Globe,
} as const;

const ACCENT_TEXT = {
  neon: "text-neon",
  volt: "text-volt",
  ember: "text-ember",
} as const;

const BATCHES = ["All", "Research", "Inventor", "Coder", "Deploy", "Reliability"] as const;

function Dashboard() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { session, loading, isPreviewMode } = useAuth();
  const fetchOverview = useServerFn(getAccountOverview);
  const createScheduleFn = useServerFn(createScheduledRun);
  const toggleScheduleFn = useServerFn(toggleScheduledRun);
  const deleteScheduleFn = useServerFn(deleteScheduledRun);
  const triggerScheduleFn = useServerFn(triggerScheduledRunNow);

  const [search, setSearch] = useState("");
  const [batch, setBatch] = useState<string>("All");

  // Scheduler form state
  const [schedEngineId, setSchedEngineId] = useState<string>(ENGINES[0]?.id ?? "ingestion-core");
  const [schedFreq, setSchedFreq] = useState<"daily" | "weekly">("daily");
  const [schedPrompt, setSchedPrompt] = useState<string>("name,value\na,10\nb,20");
  const [schedBusy, setSchedBusy] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);

  const { data } = useQuery({
    queryKey: ["overview", session?.user.id],
    queryFn: () => fetchOverview(),
    enabled: !!session,
  });

  useEffect(() => {
    if (!loading && !session) navigate({ to: "/auth" });
  }, [loading, session, navigate]);

  const selectedSchedEngine = useMemo(
    () => ENGINES.find((e) => e.id === schedEngineId) ?? ENGINES[0],
    [schedEngineId],
  );

  const filteredEngines = useMemo(() => {
    const q = search.trim().toLowerCase();
    return ENGINES.filter((e) => {
      if (batch !== "All" && e.batch !== batch) return false;
      if (!q) return true;
      return (
        e.name.toLowerCase().includes(q) ||
        e.tagline.toLowerCase().includes(q) ||
        e.id.toLowerCase().includes(q)
      );
    });
  }, [search, batch]);

  async function handleCreateSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedSchedEngine) return;
    setSchedBusy(true);
    try {
      const defaultParams = Object.fromEntries(
        (selectedSchedEngine.params ?? []).map((p) => [p.key, String(p.default)]),
      );
      await createScheduleFn({
        data: {
          engineId: selectedSchedEngine.id,
          frequency: schedFreq,
          prompt: selectedSchedEngine.textInput ? schedPrompt : "",
          params: defaultParams,
        },
      });
      toast.success(`Scheduled ${selectedSchedEngine.name} (${schedFreq}).`);
      await queryClient.invalidateQueries({ queryKey: ["overview"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not schedule run");
    } finally {
      setSchedBusy(false);
    }
  }

  async function handleTriggerNow(id: string) {
    setActionBusyId(id);
    try {
      const res = await triggerScheduleFn({ data: { id } });
      if (res.ok) {
        toast.success("Scheduled diagnostic executed cleanly.");
      } else {
        toast.error(res.error ?? "Scheduled run failed");
      }
      await queryClient.invalidateQueries({ queryKey: ["overview"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to run schedule");
    } finally {
      setActionBusyId(null);
    }
  }

  async function handleToggle(id: string, enabled: boolean) {
    setActionBusyId(id);
    try {
      await toggleScheduleFn({ data: { id, enabled } });
      toast.success(enabled ? "Schedule resumed." : "Schedule paused.");
      await queryClient.invalidateQueries({ queryKey: ["overview"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update schedule");
    } finally {
      setActionBusyId(null);
    }
  }

  async function handleDelete(id: string) {
    setActionBusyId(id);
    try {
      await deleteScheduleFn({ data: { id } });
      toast.success("Scheduled run removed.");
      await queryClient.invalidateQueries({ queryKey: ["overview"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete schedule");
    } finally {
      setActionBusyId(null);
    }
  }

  async function handleSignOut() {
    if (isPreviewMode) {
      setPreviewSession(null);
      navigate({ to: "/" });
      return;
    }
    const client = getSupabaseClientOrNull();
    if (client) await client.auth.signOut();
    navigate({ to: "/" });
  }

  if (loading || !session) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-background">
        <Cpu className="h-8 w-8 animate-pulse text-neon" />
      </div>
    );
  }

  const balance = data?.balance ?? 0;
  const savings = data?.savings ?? {
    totalManualHoursSaved: 0,
    totalApiDollarsSaved: 0,
    totalRuns: 0,
  };

  return (
    <div className="min-h-[100dvh] overflow-x-hidden bg-background bg-grid pb-[env(safe-area-inset-bottom)]">
      <header className="sticky top-0 z-50 border-b border-border/60 bg-background/70 pt-[env(safe-area-inset-top)] backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 py-3 sm:px-6 sm:py-4">
          <div className="flex min-w-0 items-center gap-2">
            <Link to="/" className="flex min-h-[44px] items-center gap-2">
              <Cpu className="h-6 w-6 shrink-0 text-neon" />
              <span className="font-display text-lg font-bold">EngineCore</span>
            </Link>
            {data?.isSyntheticDemo && (
              <span className="hidden rounded-full border border-ember/40 bg-ember/10 px-2.5 py-0.5 text-[11px] font-semibold text-ember sm:inline-block">
                Preview Sandbox
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 sm:gap-3">
            <Link
              to="/tokens"
              className="flex min-h-[44px] items-center gap-2 rounded-lg border border-neon/40 bg-neon/10 px-3.5 py-2 text-sm font-bold text-neon transition-transform hover:scale-105"
            >
              <Coins className="h-4 w-4 shrink-0" />
              <span>{balance.toLocaleString()} tokens</span>
            </Link>
            <button
              type="button"
              onClick={handleSignOut}
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-border p-2 text-muted-foreground transition-colors hover:text-foreground"
              aria-label="Sign out"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
        {/* Balance & Cumulative Operational Savings */}
        <div className="mb-10 grid gap-5 lg:grid-cols-2">
          <div className="panel-glass flex flex-wrap items-center justify-between gap-6 rounded-2xl p-6 sm:p-8">
            <div>
              <p className="text-xs uppercase tracking-widest text-muted-foreground">
                Token balance
              </p>
              <p
                data-testid="dashboard-balance"
                className="font-display mt-1 text-4xl font-bold text-neon text-glow sm:text-5xl"
              >
                {balance.toLocaleString()}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {data?.starterGrantClaimed
                  ? "40 Free Spark starter grant claimed"
                  : "Pay-per-run credits · never expire"}
              </p>
            </div>
            <Link
              to="/tokens"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-primary px-6 py-3 text-sm font-bold text-primary-foreground transition-transform hover:scale-105 glow-primary"
            >
              <Zap className="h-4 w-4" /> Buy tokens
            </Link>
          </div>

          <div
            data-testid="lifetime-savings-card"
            className="panel-glass rounded-2xl border-volt/30 p-6 sm:p-8"
          >
            <p className="text-xs uppercase tracking-widest text-volt">
              Cumulative Lifetime Savings
            </p>
            <div className="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-3">
              <div>
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Clock className="h-3.5 w-3.5 shrink-0 text-volt" /> Manual Hours
                </p>
                <p className="font-display mt-1 text-2xl font-bold text-foreground sm:text-3xl">
                  {savings.totalManualHoursSaved.toFixed(1)}h
                </p>
              </div>
              <div>
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <DollarSign className="h-3.5 w-3.5 shrink-0 text-neon" /> API $ Saved
                </p>
                <p className="font-display mt-1 text-2xl font-bold text-neon sm:text-3xl">
                  ${savings.totalApiDollarsSaved.toFixed(2)}
                </p>
              </div>
              <div className="col-span-2 sm:col-span-1">
                <p className="text-xs text-muted-foreground">Runs Logged</p>
                <p className="font-display mt-1 text-2xl font-bold text-foreground sm:text-3xl">
                  {savings.totalRuns}
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Scheduled Recurring Engine Runs */}
        <section id="scheduler" className="panel-glass mb-12 rounded-2xl p-6">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display flex items-center gap-2 text-xl font-bold">
                <CalendarClock className="h-5 w-5 text-neon" />
                Scheduled Recurring Engine Runs
              </h2>
              <p className="mt-1 text-xs text-muted-foreground">
                Automate daily or weekly diagnostics across any engine. Fails closed if token
                balance is insufficient.
              </p>
            </div>
          </div>

          <form
            onSubmit={handleCreateSchedule}
            className="grid gap-4 lg:grid-cols-[1.2fr_0.8fr_1.5fr_auto]"
          >
            <div>
              <label htmlFor="sched-engine" className="mb-1 block text-xs text-muted-foreground">
                Engine (all 25)
              </label>
              <select
                id="sched-engine"
                value={schedEngineId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setSchedEngineId(nextId);
                  const eng = ENGINES.find((item) => item.id === nextId);
                  if (eng?.placeholder) {
                    setSchedPrompt(eng.placeholder.replace(/…$/, ""));
                  } else {
                    setSchedPrompt("");
                  }
                }}
                className="min-h-[44px] w-full rounded-lg border border-input bg-background px-3 py-2 text-base text-foreground outline-none focus:ring-2 focus:ring-ring sm:text-sm"
              >
                {ENGINES.map((eng) => (
                  <option key={eng.id} value={eng.id}>
                    {eng.name} ({eng.tokenCost} tok
                    {eng.mode === "connection" ? " · connection req." : ""})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="sched-frequency" className="mb-1 block text-xs text-muted-foreground">
                Cadence
              </label>
              <select
                id="sched-frequency"
                value={schedFreq}
                onChange={(e) => setSchedFreq(e.target.value === "weekly" ? "weekly" : "daily")}
                className="min-h-[44px] w-full rounded-lg border border-input bg-background px-3 py-2 text-base text-foreground outline-none focus:ring-2 focus:ring-ring sm:text-sm"
              >
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
              </select>
            </div>

            <div>
              <label htmlFor="sched-prompt" className="mb-1 block text-xs text-muted-foreground">
                {selectedSchedEngine?.textInput
                  ? "Diagnostic Input Payload"
                  : selectedSchedEngine?.mode === "connection"
                    ? "Integration Status"
                    : "Parameter-only Engine"}
              </label>
              <input
                id="sched-prompt"
                type="text"
                value={schedPrompt}
                onChange={(e) => setSchedPrompt(e.target.value)}
                disabled={!selectedSchedEngine?.textInput}
                required={Boolean(selectedSchedEngine?.textInput)}
                placeholder={
                  selectedSchedEngine?.textInput
                    ? selectedSchedEngine.placeholder
                    : selectedSchedEngine?.mode === "connection"
                      ? "Requires external connection"
                      : "Uses default engine parameters"
                }
                className="min-h-[44px] w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-base text-foreground outline-none focus:ring-2 focus:ring-ring disabled:opacity-50 sm:text-xs"
              />
            </div>

            <div className="flex items-end">
              <button
                type="submit"
                disabled={schedBusy || selectedSchedEngine?.mode === "connection"}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-bold text-primary-foreground transition-transform hover:scale-[1.02] disabled:opacity-50"
              >
                {schedBusy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CalendarClock className="h-4 w-4" />
                )}
                Schedule Run
              </button>
            </div>
          </form>

          {data?.scheduledRuns?.length ? (
            <ul className="mt-6 space-y-3" data-testid="scheduled-runs-list">
              {data.scheduledRuns.map((item) => {
                const eng = ENGINES.find((e) => e.id === item.engine_id);
                const busyItem = actionBusyId === item.id;
                return (
                  <li
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-display font-semibold text-foreground">
                          {eng?.name ?? item.engine_id}
                        </span>
                        <span className="rounded-full border border-neon/30 bg-neon/10 px-2.5 py-0.5 font-mono text-[11px] uppercase text-neon">
                          {item.frequency}
                        </span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] ${
                            item.last_status === "success"
                              ? "bg-volt/15 text-volt"
                              : item.last_status?.startsWith("failed")
                                ? "bg-destructive/15 text-destructive"
                                : "bg-secondary text-muted-foreground"
                          }`}
                        >
                          {item.last_status ?? "pending"}
                        </span>
                        {!item.enabled && (
                          <span className="rounded-full bg-muted px-2.5 py-0.5 text-[11px] text-muted-foreground">
                            Paused
                          </span>
                        )}
                      </div>
                      <p className="mt-1 truncate text-xs text-muted-foreground">
                        Next: {new Date(item.next_run_at).toLocaleString()}
                        {item.last_error ? ` · ${item.last_error}` : ""}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busyItem}
                        onClick={() => handleTriggerNow(item.id)}
                        aria-label={`Run '${eng?.name ?? item.engine_id}' now`}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-neon/40 bg-neon/10 px-3 text-xs font-semibold text-neon hover:bg-neon/20 disabled:opacity-50"
                      >
                        {busyItem ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Play className="h-3.5 w-3.5" />
                        )}
                        Run now
                      </button>
                      <button
                        type="button"
                        disabled={busyItem}
                        onClick={() => handleToggle(item.id, !item.enabled)}
                        aria-label={`${item.enabled ? "Pause" : "Resume"} '${eng?.name ?? item.engine_id}' schedule`}
                        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-border bg-secondary px-3 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
                      >
                        {item.enabled ? (
                          <Pause className="h-3.5 w-3.5" />
                        ) : (
                          <Play className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={busyItem}
                        onClick={() => handleDelete(item.id)}
                        aria-label={`Delete '${eng?.name ?? item.engine_id}' schedule`}
                        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-border bg-secondary px-3 text-xs text-destructive hover:bg-destructive/10 disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="mt-4 text-xs text-muted-foreground">
              No recurring schedules configured yet. Pick an engine above to automate daily or
              weekly runs.
            </p>
          )}
        </section>

        {/* Engines */}
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <h2 className="font-display text-2xl font-bold tracking-tight">
            Engine Room ({filteredEngines.length})
          </h2>
          <div className="flex w-full flex-wrap items-center gap-3 sm:w-auto">
            <div className="relative flex-1 sm:w-64 sm:flex-initial">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                aria-label="Filter engines"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search 25 engines…"
                className="min-h-[44px] w-full rounded-lg border border-input bg-card pl-9 pr-3 text-base outline-none focus:ring-2 focus:ring-ring sm:text-sm"
              />
            </div>
          </div>
        </div>

        <div className="mb-6 flex flex-wrap gap-2">
          {BATCHES.map((b) => (
            <button
              key={b}
              type="button"
              onClick={() => setBatch(b)}
              className={`min-h-[44px] min-w-[44px] rounded-lg border px-4 text-xs font-semibold transition-colors ${
                batch === b
                  ? "border-neon/60 bg-neon/15 text-neon"
                  : "border-border bg-card text-muted-foreground hover:text-foreground"
              }`}
            >
              {b}
            </button>
          ))}
        </div>

        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {filteredEngines.map((engine) => {
            const Icon = ICONS[engine.icon as keyof typeof ICONS] ?? Sparkles;
            const affordable = balance >= engine.tokenCost;
            return (
              <Link
                key={engine.id}
                to="/engines/$engineId"
                params={{ engineId: engine.id }}
                className="group rounded-2xl border border-border bg-card p-6 transition-all hover:-translate-y-1 hover:border-neon/40"
              >
                <div className="mb-4 flex items-center justify-between gap-2">
                  <Icon className={`h-8 w-8 shrink-0 ${ACCENT_TEXT[engine.accent]}`} />
                  <span
                    className={`rounded-full px-3 py-1 text-xs font-semibold ${
                      affordable ? "bg-neon/10 text-neon" : "bg-destructive/10 text-destructive"
                    }`}
                  >
                    {engine.tokenCost} {engine.tokenCost === 1 ? "token" : "tokens"}/run
                  </span>
                </div>
                <h3 className="font-display text-xl font-bold">{engine.name}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{engine.tagline}</p>
                <div className="mt-4 flex items-center gap-1 text-sm font-semibold text-neon opacity-100 sm:opacity-0 sm:transition-opacity sm:group-hover:opacity-100">
                  Fire engine <ArrowRight className="h-4 w-4" />
                </div>
              </Link>
            );
          })}
        </div>

        {/* History */}
        <div className="mt-12 grid gap-6 lg:grid-cols-2">
          <section className="panel-glass rounded-2xl p-6">
            <h3 className="font-display mb-4 flex items-center gap-2 text-lg font-bold">
              <History className="h-5 w-5 text-volt" /> Recent runs
            </h3>
            {data?.runs.length ? (
              <ul className="space-y-3">
                {data.runs.map((run) => (
                  <li key={run.id} className="rounded-lg border border-border bg-card p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="font-semibold text-foreground">
                        {ENGINES.find((e) => e.id === run.engine_id)?.name ?? run.engine_id}
                      </span>
                      <span>
                        {run.tokens_spent} tokens · {Number(run.manual_hours_saved ?? 0).toFixed(2)}
                        h / ${Number(run.api_dollars_saved ?? 0).toFixed(2)} saved ·{" "}
                        {new Date(run.created_at).toLocaleString()}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{run.prompt}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">
                No runs yet. Fire your first engine above.
              </p>
            )}
          </section>

          <section className="panel-glass rounded-2xl p-6">
            <h3 className="font-display mb-4 flex items-center gap-2 text-lg font-bold">
              <Coins className="h-5 w-5 text-ember" /> Token ledger
            </h3>
            {data?.transactions.length ? (
              <ul className="space-y-2">
                {data.transactions.map((tx) => (
                  <li
                    key={tx.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm"
                  >
                    <span className="min-w-0 truncate text-muted-foreground">
                      {tx.kind}
                      {tx.engine_id
                        ? ` · ${ENGINES.find((e) => e.id === tx.engine_id)?.name ?? tx.engine_id}`
                        : tx.note
                          ? ` · ${tx.note}`
                          : ""}
                    </span>
                    <span
                      className={`shrink-0 font-bold ${tx.amount > 0 ? "text-neon" : "text-destructive"}`}
                    >
                      {tx.amount > 0 ? "+" : ""}
                      {tx.amount}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">No token activity yet.</p>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
