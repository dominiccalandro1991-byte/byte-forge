// Real client-side computations for each engine. Pure where possible.
import * as acorn from "acorn";

export const MAX_RECURSION_DEPTH = 64;
export const MAX_AST_NODES = 10_000;
export const MAX_INPUT_CHARS = 500_000;
export const MAX_INPUT_LINES = 20_000;
export const MAX_ARRAY_ITEMS = 10_000;

export class EngineInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EngineInputError";
  }
}

export interface ValueSaved {
  manualHoursSaved: number;
  apiDollarsSaved: number;
  methodology: string;
}

export type EngineOutputValue =
  | string
  | number
  | boolean
  | null
  | EngineOutputValue[]
  | { [key: string]: EngineOutputValue | undefined };

export interface EngineResult {
  status: "pass" | "fail" | "info";
  summary: string;
  output: EngineOutputValue;
  series?: { values: number[]; flagged: number[]; label: string };
  valueSaved?: ValueSaved;
}

type P = Record<string, string>;
const n = (v: string | undefined, d = 0): number =>
  v !== undefined && Number.isFinite(Number(v)) ? Number(v) : d;
const r = (x: number, d = 3): number => (Number.isFinite(x) ? Number(x.toFixed(d)) : 0);

function assertInputBudget(text: string, label = "Input"): void {
  if (text.length > MAX_INPUT_CHARS) {
    throw new EngineInputError(
      `${label} exceeds maximum length of ${MAX_INPUT_CHARS.toLocaleString()} characters.`,
    );
  }
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      lines++;
      if (lines > MAX_INPUT_LINES) {
        throw new EngineInputError(
          `${label} exceeds maximum line count of ${MAX_INPUT_LINES.toLocaleString()}.`,
        );
      }
    }
  }
}

function assertBracketNestingDepth(
  text: string,
  maxDepth: number,
  options: { includeParens: boolean; supportComments: boolean; label: string },
): void {
  let depth = 0;
  let inString: string | null = null;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    const next = i + 1 < text.length ? text.charAt(i + 1) : "";

    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inString !== null) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }

    if (options.supportComments && ch === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }
    if (options.supportComments && ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === '"' || (options.supportComments && (ch === "'" || ch === "`"))) {
      inString = ch;
      continue;
    }

    const isOpen = ch === "{" || ch === "[" || (options.includeParens && ch === "(");
    const isClose = ch === "}" || ch === "]" || (options.includeParens && ch === ")");
    if (isOpen) {
      depth++;
      if (depth > maxDepth) {
        throw new EngineInputError(
          `${options.label} nesting depth exceeds maximum of ${maxDepth} levels.`,
        );
      }
    } else if (isClose && depth > 0) {
      depth--;
    }
  }
}

function sanitizeJsonValue(value: unknown, maxDepth: number, maxNodes: number): EngineOutputValue {
  type TargetAssign =
    | { kind: "root" }
    | { kind: "array"; parent: EngineOutputValue[]; index: number }
    | { kind: "object"; parent: { [key: string]: EngineOutputValue | undefined }; key: string };

  let rootOut: EngineOutputValue = null;
  const stack: Array<{ val: unknown; depth: number; assign: TargetAssign }> = [
    { val: value, depth: 0, assign: { kind: "root" } },
  ];
  let nodes = 0;

  const commit = (assign: TargetAssign, outVal: EngineOutputValue) => {
    if (assign.kind === "root") rootOut = outVal;
    else if (assign.kind === "array") assign.parent[assign.index] = outVal;
    else assign.parent[assign.key] = outVal;
  };

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    if (current.depth > maxDepth) {
      throw new EngineInputError(`JSON nesting depth exceeds maximum of ${maxDepth} levels.`);
    }
    const val = current.val;
    if (
      val === null ||
      typeof val === "string" ||
      typeof val === "number" ||
      typeof val === "boolean"
    ) {
      commit(current.assign, val);
      continue;
    }
    if (typeof val !== "object") {
      commit(current.assign, null);
      continue;
    }

    nodes++;
    if (nodes > maxNodes) {
      throw new EngineInputError(`JSON exceeds maximum node count of ${maxNodes}.`);
    }

    if (Array.isArray(val)) {
      const outArr: EngineOutputValue[] = new Array(val.length).fill(null);
      commit(current.assign, outArr);
      for (let i = val.length - 1; i >= 0; i--) {
        stack.push({
          val: val[i],
          depth: current.depth + 1,
          assign: { kind: "array", parent: outArr, index: i },
        });
      }
    } else {
      const outObj: { [key: string]: EngineOutputValue | undefined } = {};
      commit(current.assign, outObj);
      const entries = Object.entries(val);
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        if (!entry) continue;
        stack.push({
          val: entry[1],
          depth: current.depth + 1,
          assign: { kind: "object", parent: outObj, key: entry[0] },
        });
      }
    }
  }

  return rootOut;
}

function scanJsBrackets(text: string, maxDepth: number): { balanced: boolean; unclosed: number } {
  const pairs: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
  const stack: string[] = [];
  let balanced = true;
  let inString: string | null = null;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    const next = i + 1 < text.length ? text.charAt(i + 1) : "";

    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inString !== null) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }

    if (ch === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      inString = ch;
      continue;
    }

    if (ch === "(" || ch === "[" || ch === "{") {
      stack.push(ch);
      if (stack.length > maxDepth) {
        throw new EngineInputError(`Source nesting depth exceeds maximum of ${maxDepth} levels.`);
      }
    } else {
      const expected = pairs[ch];
      if (expected !== undefined) {
        if (stack.pop() !== expected) balanced = false;
      }
    }
  }

  return { balanced: balanced && stack.length === 0, unclosed: stack.length };
}

const ENGINE_BASELINES: Record<
  string,
  { baseHours: number; perUnitHours: number; baseApiUsd: number; methodology: string }
> = {
  "ingestion-core": {
    baseHours: 0.4,
    perUnitHours: 0.015,
    baseApiUsd: 0.18,
    methodology:
      "Automated schema detection, line-by-line parse error capture & normalization vs manual spreadsheet cleanup",
  },
  "heuristic-indexer": {
    baseHours: 0.35,
    perUnitHours: 0.008,
    baseApiUsd: 0.22,
    methodology: "Automated key-value extraction & frequency indexing vs manual document tagging",
  },
  "prior-art-validator": {
    baseHours: 0.5,
    perUnitHours: 0.005,
    baseApiUsd: 0.12,
    methodology: "Instant SHA-256 baseline verification vs manual diffing across archive snapshots",
  },
  "anomaly-detector": {
    baseHours: 0.65,
    perUnitHours: 0.01,
    baseApiUsd: 0.28,
    methodology: "Dual Z-score & IQR fence scan vs manual statistical spreadsheet audit",
  },
  "aegis-router": {
    baseHours: 0.75,
    perUnitHours: 0.02,
    baseApiUsd: 0.35,
    methodology:
      "Automated batch health scoring & malformed record quarantine vs manual log triage",
  },
  "kinematic-load": {
    baseHours: 1.1,
    perUnitHours: 0,
    baseApiUsd: 0.15,
    methodology: "Verified beam bending moment, stress, torque & SF vs hand engineering worksheet",
  },
  "terrain-coefficient": {
    baseHours: 0.6,
    perUnitHours: 0,
    baseApiUsd: 0.12,
    methodology: "Multi-surface rolling resistance & range impact calculation vs manual lookup",
  },
  "torque-thermal": {
    baseHours: 0.85,
    perUnitHours: 0.012,
    baseApiUsd: 0.3,
    methodology: "Telemetry curve analysis & threshold crossing audit vs manual trace inspection",
  },
  "structural-validator": {
    baseHours: 1.25,
    perUnitHours: 0,
    baseApiUsd: 0.18,
    methodology:
      "Tube moment-of-inertia, bending stress & deflection verification vs manual FEA setup",
  },
  "market-indexer": {
    baseHours: 0.8,
    perUnitHours: 0.04,
    baseApiUsd: 0.25,
    methodology: "Normalized competitor price/capacity delta matrix vs manual market comparison",
  },
  "codegen-orchestrator": {
    baseHours: 1.6,
    perUnitHours: 0.01,
    baseApiUsd: 0.65,
    methodology:
      "Structured code synthesis vs manual boilerplate drafting & external LLM API overhead",
  },
  "ast-parser": {
    baseHours: 0.55,
    perUnitHours: 0.006,
    baseApiUsd: 0.2,
    methodology: "Full ES2023 ESTree AST generation vs manual syntax tree inspection",
  },
  "syntax-logic-validator": {
    baseHours: 0.7,
    perUnitHours: 0.008,
    baseApiUsd: 0.26,
    methodology: "Static control-flow, equality & dead-code audit vs manual PR checklist review",
  },
  "refactoring-engine": {
    baseHours: 1.4,
    perUnitHours: 0.01,
    baseApiUsd: 0.58,
    methodology: "Automated refactoring + line-by-line diff verification vs manual rewrite",
  },
  "test-harness": {
    baseHours: 0.9,
    perUnitHours: 0.03,
    baseApiUsd: 0.24,
    methodology: "Isolated worker assertion execution & timing vs manual test harness wiring",
  },
  "target-node-selector": {
    baseHours: 0.3,
    perUnitHours: 0.02,
    baseApiUsd: 0.1,
    methodology: "Automated endpoint URL & target validation vs manual deploy checklist",
  },
  "edge-latency-matrix": {
    baseHours: 0.45,
    perUnitHours: 0.05,
    baseApiUsd: 0.19,
    methodology: "Multi-probe server latency measurement vs manual curl timing scripts",
  },
  "viewport-attestation": {
    baseHours: 0.6,
    perUnitHours: 0.005,
    baseApiUsd: 0.22,
    methodology: "Isolated DOM overflow & bounding-box audit vs manual multi-device resizing",
  },
  causalrail: {
    baseHours: 0.95,
    perUnitHours: 0.02,
    baseApiUsd: 0.34,
    methodology: "Normalized CI failure SHA-256 deduplication vs manual build log clustering",
  },
  incidentdojo: {
    baseHours: 1.05,
    perUnitHours: 0.04,
    baseApiUsd: 0.42,
    methodology:
      "Local TF-IDF cosine incident ranking vs vector-DB API calls & manual runbook search",
  },
  scopeshield: {
    baseHours: 0.5,
    perUnitHours: 0.018,
    baseApiUsd: 0.16,
    methodology: "Schema-enforced .env pre-flight check vs manual production secret audit",
  },
  keyharbor: {
    baseHours: 0.4,
    perUnitHours: 0.005,
    baseApiUsd: 0.14,
    methodology: "Local PBKDF2-SHA256 + AES-256-GCM sealing vs external KMS wrapping setup",
  },
};

export function estimateValueSaved(
  engineId: string,
  text: string,
  result: Omit<EngineResult, "valueSaved">,
): ValueSaved {
  const baseline = ENGINE_BASELINES[engineId] ?? {
    baseHours: 0.5,
    perUnitHours: 0.01,
    baseApiUsd: 0.2,
    methodology: "Automated diagnostic run vs manual inspection",
  };

  const trimmed = (text ?? "").trim();
  const lines = trimmed ? trimmed.split(/\r?\n/).filter((l) => l.trim()).length : 0;
  const outputSize = Array.isArray(result.output)
    ? result.output.length
    : result.output && typeof result.output === "object"
      ? Object.keys(result.output).length
      : 0;

  const complexityUnits = Math.min(80, Math.max(1, lines + Math.floor(outputSize / 4)));
  const rawHours = baseline.baseHours + complexityUnits * baseline.perUnitHours;
  const manualHoursSaved = r(Math.min(12, Math.max(0.25, rawHours)), 2);

  const sizeMultiplier = 1 + Math.min(2.5, trimmed.length / 4000 + complexityUnits * 0.02);
  const apiDollarsSaved = r(Math.max(0.08, baseline.baseApiUsd * sizeMultiplier), 2);

  return {
    manualHoursSaved,
    apiDollarsSaved,
    methodology: baseline.methodology,
  };
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function parseCsv(text: string): {
  header: string[];
  rows: Record<string, string>[];
  errors: string[];
} {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const split = (l: string): string[] => {
    const out: string[] = [];
    let cur = "";
    let q = false;
    for (const ch of l) {
      if (ch === '"') q = !q;
      else if (ch === "," && !q) {
        out.push(cur.trim());
        cur = "";
      } else cur += ch;
    }
    out.push(cur.trim());
    return out;
  };
  const header = split(lines[0] ?? "");
  const rows: Record<string, string>[] = [];
  const errors: string[] = [];
  const dataLines = lines.slice(1, MAX_ARRAY_ITEMS + 1);
  dataLines.forEach((l, i) => {
    const cells = split(l);
    if (cells.length !== header.length)
      errors.push(`line ${i + 2}: expected ${header.length} fields, got ${cells.length}`);
    rows.push(Object.fromEntries(header.map((h, j) => [h, cells[j] ?? ""])));
  });
  return { header, rows, errors };
}

export function ingest(text: string): EngineResult {
  assertInputBudget(text, "Ingestion input");
  const log: string[] = [];
  const t = text.trim();
  let records: EngineOutputValue[] = [];
  let format = "text";
  const errors: string[] = [];
  let parsedAsJson = false;

  if (t.startsWith("{") || t.startsWith("[")) {
    assertBracketNestingDepth(t, MAX_RECURSION_DEPTH, {
      includeParens: false,
      supportComments: false,
      label: "JSON input",
    });
    try {
      const parsed: unknown = JSON.parse(t);
      const safeJson = sanitizeJsonValue(parsed, MAX_RECURSION_DEPTH, MAX_AST_NODES);
      format = "json";
      records = Array.isArray(safeJson) ? safeJson.slice(0, MAX_ARRAY_ITEMS) : [safeJson];
      parsedAsJson = true;
    } catch (err: unknown) {
      if (err instanceof EngineInputError) throw err;
    }
  }

  if (!parsedAsJson) {
    const lines = t.split(/\r?\n/).filter(Boolean);
    const ndjson = lines.length > 0 && lines.every((l) => l.trim().startsWith("{"));
    if (ndjson) {
      format = "ndjson";
      lines.slice(0, MAX_ARRAY_ITEMS).forEach((l, i) => {
        assertBracketNestingDepth(l, MAX_RECURSION_DEPTH, {
          includeParens: false,
          supportComments: false,
          label: `NDJSON line ${i + 1}`,
        });
        try {
          const obj: unknown = JSON.parse(l);
          records.push(sanitizeJsonValue(obj, MAX_RECURSION_DEPTH, MAX_AST_NODES));
        } catch (err: unknown) {
          if (err instanceof EngineInputError) throw err;
          errors.push(`line ${i + 1}: ${err instanceof Error ? err.message : "invalid JSON"}`);
        }
      });
    } else if (lines.length > 1 && (lines[0] ?? "").includes(",")) {
      format = "csv";
      const c = parseCsv(t);
      records = c.rows;
      errors.push(...c.errors);
    } else {
      records = lines.slice(0, MAX_ARRAY_ITEMS).map((l, i) => ({ line: i + 1, text: l }));
    }
  }

  const fields = new Set<string>();
  records.forEach((rec) => {
    if (rec && typeof rec === "object" && !Array.isArray(rec)) {
      Object.keys(rec).forEach((k) => fields.add(k));
    }
  });
  log.push(
    `[detect] format=${format}`,
    `[parse] bytes=${new TextEncoder().encode(text).length} lines=${text.split(/\n/).length}`,
    `[parse] records=${records.length} errors=${errors.length}`,
    `[fields] ${[...fields].join(", ") || "none"}`,
    ...errors.map((e) => `[error] ${e}`),
  );
  return {
    status: errors.length ? "fail" : "pass",
    summary: `${records.length} records parsed as ${format}, ${errors.length} errors`,
    output: { log, fields: [...fields], records },
  };
}

export function indexDoc(text: string): EngineResult {
  assertInputBudget(text, "Document input");
  const kv: { key: string; value: string; line: number }[] = [];
  text.split(/\r?\n/).forEach((l, i) => {
    const m = l.match(/^\s*["']?([\w.\- ]{1,60}?)["']?\s*[:=]\s*(.+?)\s*,?$/);
    if (m && m[1] !== undefined && m[2] !== undefined) {
      kv.push({ key: m[1].trim(), value: m[2].replace(/^["']|["']$/g, ""), line: i + 1 });
    }
  });
  const freq = new Map<string, number>();
  (text.toLowerCase().match(/[a-z0-9_]{3,}/g) ?? []).forEach((w) =>
    freq.set(w, (freq.get(w) ?? 0) + 1),
  );
  const tokens = [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 100)
    .map(([token, count]) => ({ token, count }));
  return {
    status: "info",
    summary: `${kv.length} key-value pairs, ${freq.size} unique tokens`,
    output: {
      metadata: {
        chars: text.length,
        lines: text.split(/\n/).length,
        uniqueTokens: freq.size,
      },
      keyValues: kv,
      tokens,
    },
  };
}

function numbers(text: string): number[] {
  return (text.match(/-?\d+(\.\d+)?(e-?\d+)?/gi) ?? [])
    .slice(0, MAX_ARRAY_ITEMS)
    .map(Number)
    .filter(Number.isFinite);
}

export function anomaly(text: string, p: P): EngineResult {
  assertInputBudget(text, "Anomaly input");
  const v = numbers(text);
  if (v.length < 4) return { status: "fail", summary: "Need at least 4 numbers", output: {} };
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length);
  const s = [...v].sort((a, b) => a - b);
  const q = (f: number): number => {
    const i = (s.length - 1) * f;
    const lo = Math.floor(i);
    const loVal = s[lo] ?? 0;
    const hiVal = s[Math.ceil(i)] ?? loVal;
    return loVal + (hiVal - loVal) * (i - lo);
  };
  const q1 = q(0.25);
  const q3 = q(0.75);
  const iqr = q3 - q1;
  const zt = n(p["z"], 3);
  const flagged: number[] = [];
  const rows = v.map((x, i) => {
    const z = sd ? (x - mean) / sd : 0;
    const out = Math.abs(z) > zt || x < q1 - 1.5 * iqr || x > q3 + 1.5 * iqr;
    if (out) flagged.push(i);
    return { index: i, value: x, z: r(z), outlier: out };
  });
  return {
    status: flagged.length ? "fail" : "pass",
    summary: `${flagged.length} outliers in ${v.length} points (mean ${r(mean)}, σ ${r(sd)})`,
    output: { mean: r(mean), sd: r(sd), q1, q3, iqr, outliers: rows.filter((x) => x.outlier) },
    series: { values: v, flagged, label: "value" },
  };
}

export function aegis(text: string): EngineResult {
  assertInputBudget(text, "Aegis input");
  const lines = text
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .slice(0, MAX_ARRAY_ITEMS);
  const csv = !(lines[0]?.trim().startsWith("{") ?? false);
  const width = csv ? (lines[0]?.split(",").length ?? 0) : 0;
  const good: string[] = [];
  const bad: { line: number; reason: string }[] = [];
  lines.forEach((l, i) => {
    if (csv) {
      const cells = l.split(",");
      if (cells.length === width && !cells.some((c) => !c.trim())) good.push(l);
      else bad.push({ line: i + 1, reason: "field count/empty field" });
    } else {
      assertBracketNestingDepth(l, MAX_RECURSION_DEPTH, {
        includeParens: false,
        supportComments: false,
        label: `Line ${i + 1}`,
      });
      try {
        const o: unknown = JSON.parse(l);
        const safeObj = sanitizeJsonValue(o, MAX_RECURSION_DEPTH, MAX_AST_NODES);
        if (safeObj && typeof safeObj === "object") good.push(l);
        else bad.push({ line: i + 1, reason: "not an object" });
      } catch (err: unknown) {
        if (err instanceof EngineInputError) throw err;
        bad.push({ line: i + 1, reason: err instanceof Error ? err.message : "invalid JSON" });
      }
    }
  });
  const health = lines.length ? good.length / lines.length : 0;
  const repair = health < 0.85;
  return {
    status: repair ? "fail" : "pass",
    summary: `Health ${r(health)}${repair ? " < 0.85 — repair executed: " + bad.length + " records quarantined" : " — healthy"}`,
    output: {
      health: r(health),
      total: lines.length,
      quarantined: repair ? bad : [],
      issues: bad,
      repairedRecords: repair ? good : undefined,
    },
  };
}

export function kinematic(p: P): EngineResult {
  const a = n(p["loadA"]);
  const b = n(p["loadB"]);
  const L = n(p["span"], 48);
  const S = Math.max(0.001, n(p["sectionModulus"], 1.2));
  const R = n(p["wheelRadius"], 8);
  const Y = n(p["yield"], 36000);
  const W = a + b;
  const M = (W * L) / 4; // center point load, lb·in
  const stress = M / S;
  const sf = stress > 0 ? Y / stress : 999;
  const torque = W * 0.015 * R; // rolling resistance coefficient 0.015 for pneumatic on pavement
  return {
    status: sf >= 2 ? "pass" : "fail",
    summary: `Stress ${r(stress, 0)} psi, safety factor ${r(sf, 2)}`,
    output: {
      totalLoadLb: W,
      bendingMomentLbIn: r(M, 1),
      stressPsi: r(stress, 1),
      safetyFactor: r(sf, 3),
      axleTorqueLbIn: r(torque, 2),
      formulas: ["M = W·L/4", "σ = M/S", "SF = σy/σ", "T = W·Crr·r (Crr=0.015)"],
    },
  };
}

const CRR: Record<string, number> = {
  concrete: 0.01,
  asphalt: 0.012,
  grass: 0.08,
  gravel: 0.02,
  sand: 0.3,
};

export function terrain(p: P): EngineResult {
  const terrainName = p["terrain"] ?? "";
  const crr = (terrainName ? CRR[terrainName] : undefined) ?? 0.02;
  const m = n(p["massKg"], 250);
  const v = n(p["speed"], 2);
  const base = n(p["baseRangeKm"], 20);
  const F = crr * m * 9.81;
  const power = F * v;
  const concreteCrr = CRR["concrete"] ?? 0.01;
  const mult = crr / concreteCrr;
  return {
    status: "info",
    summary: `${terrainName || "gravel"}: Crr ${crr}, ${r(F, 1)} N, range ${r(base / mult, 2)} km`,
    output: {
      table: CRR,
      crr,
      forceN: r(F, 2),
      powerW: r(power, 1),
      dragMultiplier: r(mult, 2),
      rangeKm: r(base / mult, 2),
      formulas: ["F = Crr·m·g", "P = F·v", "range = base·Crr_concrete/Crr"],
    },
  };
}

export function thermal(text: string, p: P): EngineResult {
  assertInputBudget(text, "Telemetry input");
  const { header, rows } = parseCsv(text);
  if (!rows.length)
    return { status: "fail", summary: "Need CSV header and at least 1 telemetry row", output: {} };
  const tk = header.find((h) => /temp/i.test(h)) ?? header[2] ?? header[0] ?? "temp";
  const kk = header.find((h) => /kw|power/i.test(h)) ?? header[1] ?? header[0] ?? "kw";
  const temps = rows.map((x) => n(x[tk]));
  const kws = rows.map((x) => n(x[kk]));
  const lim = n(p["limit"], 80);
  const flagged = temps.map((t, i) => (t > lim ? i : -1)).filter((i) => i >= 0);
  const crossings = temps.filter(
    (t, i) => i > 0 && (temps[i - 1] ?? Number.POSITIVE_INFINITY) <= lim && t > lim,
  ).length;
  return {
    status: flagged.length ? "fail" : "pass",
    summary: `${rows.length} samples, peak ${Math.max(...temps)}°C, ${crossings} limit crossings`,
    output: {
      samples: rows.length,
      maxTemp: Math.max(...temps),
      avgKw: r(kws.reduce((a, b) => a + b, 0) / (kws.length || 1)),
      peakKw: Math.max(...kws),
      crossings,
      overLimitIndexes: flagged,
    },
    series: { values: temps, flagged, label: tk },
  };
}

const MAT: Record<string, { yieldMPa: number; E_GPa: number }> = {
  "steel-a36": { yieldMPa: 250, E_GPa: 200 },
  "aluminum-6061": { yieldMPa: 276, E_GPa: 68.9 },
  oak: { yieldMPa: 50, E_GPa: 11 },
};

export function structural(p: P): EngineResult {
  const matKey = p["material"] ?? "";
  const m = (matKey ? MAT[matKey] : undefined) ?? { yieldMPa: 250, E_GPa: 200 };
  const F = n(p["loadN"], 3000);
  const L = n(p["lengthM"], 1.2) * 1000;
  const b = n(p["widthMm"], 40);
  const h = n(p["heightMm"], 60);
  const t = n(p["wallMm"], 3);
  const I = Math.max(
    0.001,
    (b * h ** 3 - Math.max(0, b - 2 * t) * Math.max(0, h - 2 * t) ** 3) / 12,
  ); // mm^4
  const M = (F * L) / 4; // N·mm
  const sigma = (M * (h / 2)) / I; // MPa
  const defl = (F * L ** 3) / (48 * m.E_GPa * 1000 * I); // mm
  const sf = sigma > 0 ? m.yieldMPa / sigma : 999;
  return {
    status: sf >= n(p["requiredSF"], 2) ? "pass" : "fail",
    summary: `σ ${r(sigma, 1)} MPa, SF ${r(sf, 2)}, deflection ${r(defl, 2)} mm`,
    output: {
      material: matKey || "steel-a36",
      momentOfInertiaMm4: r(I, 0),
      maxMomentNmm: r(M, 0),
      stressMPa: r(sigma, 2),
      yieldMPa: m.yieldMPa,
      safetyFactor: r(sf, 3),
      deflectionMm: r(defl, 3),
      criticalPoint: "mid-span, extreme fibre",
    },
  };
}

export function market(text: string, p: P): EngineResult {
  assertInputBudget(text, "Market input");
  const { rows } = parseCsv(text);
  const price = Math.max(0.01, n(p["price"], 799));
  const cap = n(p["capacity"], 450);
  const out = rows.map((x) => {
    const cp = Math.max(0.01, n(x["price"], 1));
    const cc = n(x["capacity"]);
    return {
      name: x["name"] ?? "",
      price: cp,
      capacity: cc,
      priceDelta: r(price - cp, 2),
      capacityDelta: r(cap - cc, 2),
      valuePerDollar: r(cc / cp, 4),
    };
  });
  const better = out.filter((o) => cap / price > o.valuePerDollar).length;
  return {
    status: "info",
    summary: `Your value/$ ${r(cap / price, 4)} beats ${better}/${out.length} competitors`,
    output: {
      yours: { price, capacity: cap, valuePerDollar: r(cap / price, 4) },
      competitors: out,
    },
  };
}

function inspectAndTrimAst(root: unknown): { nodeCount: number; trimmed: EngineOutputValue } {
  type TargetAssign =
    | { kind: "root" }
    | { kind: "array"; parent: EngineOutputValue[]; index: number }
    | { kind: "object"; parent: { [key: string]: EngineOutputValue | undefined }; key: string };

  interface Frame {
    val: unknown;
    depth: number;
    assign: TargetAssign;
  }

  let trimmedRoot: EngineOutputValue = null;
  let astNodeCount = 0;
  let visitedObjects = 0;

  const commit = (assign: TargetAssign, value: EngineOutputValue | undefined) => {
    if (assign.kind === "root") trimmedRoot = value ?? null;
    else if (assign.kind === "array") assign.parent[assign.index] = value ?? null;
    else assign.parent[assign.key] = value;
  };

  const stack: Frame[] = [{ val: root, depth: 0, assign: { kind: "root" } }];

  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) break;

    if (frame.depth > MAX_RECURSION_DEPTH) {
      throw new EngineInputError(
        `AST recursion depth exceeds maximum of ${MAX_RECURSION_DEPTH} levels.`,
      );
    }

    const val = frame.val;
    if (val === undefined) {
      commit(frame.assign, undefined);
      continue;
    }
    if (
      val === null ||
      typeof val === "string" ||
      typeof val === "number" ||
      typeof val === "boolean"
    ) {
      commit(frame.assign, val);
      continue;
    }
    if (typeof val === "bigint") {
      commit(frame.assign, val.toString());
      continue;
    }
    if (typeof val !== "object") {
      commit(frame.assign, null);
      continue;
    }
    if (val instanceof RegExp) {
      commit(frame.assign, val.toString());
      continue;
    }

    visitedObjects++;
    if (visitedObjects > MAX_AST_NODES * 4) {
      throw new EngineInputError(`AST exceeds maximum object count.`);
    }

    if (Array.isArray(val)) {
      const outArr: EngineOutputValue[] = new Array(val.length).fill(null);
      commit(frame.assign, outArr);
      for (let i = val.length - 1; i >= 0; i--) {
        stack.push({
          val: val[i],
          depth: frame.depth,
          assign: { kind: "array", parent: outArr, index: i },
        });
      }
      continue;
    }

    if ("type" in val) {
      astNodeCount++;
      if (astNodeCount > MAX_AST_NODES) {
        throw new EngineInputError(`AST node count exceeds maximum of ${MAX_AST_NODES} nodes.`);
      }
    }

    const outObj: { [key: string]: EngineOutputValue | undefined } = {};
    commit(frame.assign, outObj);
    const entries = Object.entries(val);
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (!entry) continue;
      const [k, v] = entry;
      if (k === "start" || k === "end") continue;
      stack.push({
        val: v,
        depth: frame.depth + 1,
        assign: { kind: "object", parent: outObj, key: k },
      });
    }
  }

  return { nodeCount: astNodeCount, trimmed: trimmedRoot };
}

export function ast(text: string): EngineResult {
  assertInputBudget(text, "Source input");
  assertBracketNestingDepth(text, MAX_RECURSION_DEPTH, {
    includeParens: true,
    supportComments: true,
    label: "Source",
  });
  try {
    const tree = acorn.parse(text, {
      ecmaVersion: "latest",
      sourceType: "module",
      locations: false,
    });
    const { nodeCount, trimmed } = inspectAndTrimAst(tree);
    return { status: "pass", summary: `Parsed ${nodeCount} AST nodes`, output: trimmed };
  } catch (err: unknown) {
    if (err instanceof EngineInputError) throw err;
    return {
      status: "fail",
      summary: `Parse error: ${err instanceof Error ? err.message : "unknown"}`,
      output: {},
    };
  }
}

interface ValidatedAstNode {
  type?: string;
  body?: ValidatedAstNode[] | ValidatedAstNode;
  operator?: string;
  kind?: string;
  loc?: { start: { line: number } };
  [key: string]: unknown;
}

export function validate(text: string): EngineResult {
  assertInputBudget(text, "Source input");
  assertBracketNestingDepth(text, MAX_RECURSION_DEPTH, {
    includeParens: true,
    supportComments: true,
    label: "Source",
  });
  const bracketStatus = scanJsBrackets(text, MAX_RECURSION_DEPTH);

  const checks: { check: string; pass: boolean; detail: string }[] = [];
  let tree: acorn.Node | null = null;
  try {
    tree = acorn.parse(text, { ecmaVersion: "latest", sourceType: "module", locations: true });
    checks.push({ check: "Syntax", pass: true, detail: "parses" });
  } catch (err: unknown) {
    checks.push({
      check: "Syntax",
      pass: false,
      detail: err instanceof Error ? err.message : "syntax error",
    });
  }

  checks.push({
    check: "Bracket balance",
    pass: bracketStatus.balanced,
    detail: bracketStatus.balanced ? "balanced" : `unbalanced (${bracketStatus.unclosed} open)`,
  });

  const issues = {
    unreachable: [] as string[],
    loose: [] as string[],
    debugger: [] as string[],
    emptyCatch: [] as string[],
    vars: [] as string[],
  };

  if (tree) {
    const stack: Array<{ node: unknown; depth: number }> = [{ node: tree, depth: 0 }];
    let astNodes = 0;

    while (stack.length > 0) {
      const current = stack.pop();
      if (!current) break;
      if (current.depth > MAX_RECURSION_DEPTH) {
        throw new EngineInputError(
          `AST traversal depth exceeds maximum of ${MAX_RECURSION_DEPTH} levels.`,
        );
      }

      const raw = current.node;
      if (!raw || typeof raw !== "object") continue;

      if (Array.isArray(raw)) {
        for (let i = raw.length - 1; i >= 0; i--) {
          stack.push({ node: raw[i], depth: current.depth });
        }
        continue;
      }

      const astNode = raw as ValidatedAstNode;
      if (typeof astNode.type === "string") {
        astNodes++;
        if (astNodes > MAX_AST_NODES) {
          throw new EngineInputError(`AST node count exceeds maximum of ${MAX_AST_NODES} nodes.`);
        }
      }

      if (
        (astNode.type === "BlockStatement" || astNode.type === "Program") &&
        Array.isArray(astNode.body)
      ) {
        const body = astNode.body;
        const idx = body.findIndex((s) =>
          ["ReturnStatement", "ThrowStatement", "BreakStatement", "ContinueStatement"].includes(
            s.type ?? "",
          ),
        );
        if (idx >= 0 && idx < body.length - 1) {
          const nextStmt = body[idx + 1];
          const line = nextStmt?.loc?.start?.line;
          if (nextStmt && nextStmt.type !== "FunctionDeclaration" && line !== undefined) {
            issues.unreachable.push(`line ${line}`);
          }
        }
      }

      if (
        astNode.type === "BinaryExpression" &&
        (astNode.operator === "==" || astNode.operator === "!=") &&
        astNode.loc?.start?.line !== undefined
      ) {
        issues.loose.push(`line ${astNode.loc.start.line}`);
      }

      if (astNode.type === "DebuggerStatement" && astNode.loc?.start?.line !== undefined) {
        issues.debugger.push(`line ${astNode.loc.start.line}`);
      }

      if (
        astNode.type === "CatchClause" &&
        astNode.body &&
        typeof astNode.body === "object" &&
        "body" in astNode.body &&
        Array.isArray(astNode.body.body) &&
        astNode.body.body.length === 0 &&
        astNode.loc?.start?.line !== undefined
      ) {
        issues.emptyCatch.push(`line ${astNode.loc.start.line}`);
      }

      if (
        astNode.type === "VariableDeclaration" &&
        astNode.kind === "var" &&
        astNode.loc?.start?.line !== undefined
      ) {
        issues.vars.push(`line ${astNode.loc.start.line}`);
      }

      for (const [k, child] of Object.entries(astNode)) {
        if (k !== "loc" && child && typeof child === "object") {
          stack.push({ node: child, depth: current.depth + 1 });
        }
      }
    }
  }

  const add = (check: string, arr: string[]) =>
    checks.push({
      check,
      pass: tree ? arr.length === 0 : false,
      detail: tree ? arr.join(", ") || "none" : "skipped: syntax error",
    });
  add("No unreachable code", issues.unreachable);
  add("Strict equality", issues.loose);
  add("No debugger", issues.debugger);
  add("No empty catch", issues.emptyCatch);
  add("No var declarations", issues.vars);
  const passed = checks.filter((c) => c.pass).length;
  return {
    status: passed === checks.length ? "pass" : "fail",
    summary: `${passed}/${checks.length} checks passed`,
    output: checks,
  };
}

export function runTests(text: string): Promise<EngineResult> {
  assertInputBudget(text, "Test harness input");
  const [code = "", tests = ""] = text.split(/^\s*\/\/\s*TESTS\s*$/m);
  const cases = tests
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("//"))
    .slice(0, 200);
  if (!cases.length)
    return Promise.resolve({
      status: "fail",
      summary: "No tests found after // TESTS",
      output: {},
    });
  if (typeof document !== "undefined") {
    const nonceBytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const nonce = [...nonceBytes].map((b) => b.toString(16).padStart(2, "0")).join("");
    const frameHtml = `<!doctype html><meta charset="utf-8"><script>
window.addEventListener("message", (e) => {
  const data = e.data;
  if (!data || data.nonce !== ${JSON.stringify(nonce)}) return;
  const { code, cases } = data;
  const res = [];
  const t0 = performance.now();
  for (const c of cases) {
    const s = performance.now();
    try {
      const ok = new Function(code + "\\nreturn (" + c + ");")();
      res.push({ test: c, pass: ok === true, detail: ok === true ? "ok" : "returned " + String(ok), ms: +(performance.now() - s).toFixed(2) });
    } catch (err) {
      res.push({ test: c, pass: false, detail: String(err), ms: +(performance.now() - s).toFixed(2) });
    }
  }
  parent.postMessage({ nonce: data.nonce, res, ms: +(performance.now() - t0).toFixed(2) }, "*");
});
parent.postMessage({ nonce: ${JSON.stringify(nonce)}, ready: true }, "*");
</script>`;
    return new Promise((resolve) => {
      const iframe = document.createElement("iframe");
      iframe.setAttribute("sandbox", "allow-scripts");
      iframe.setAttribute("referrerpolicy", "no-referrer");
      iframe.style.cssText = "position:fixed;left:-10000px;top:0;width:0;height:0;border:0";
      let settled = false;
      const cleanup = () => {
        window.removeEventListener("message", onMessage);
        clearTimeout(timer);
        iframe.remove();
      };
      const onMessage = (e: MessageEvent) => {
        if (e.source !== iframe.contentWindow) return;
        const msg = e.data as {
          nonce?: string;
          ready?: boolean;
          res?: { pass: boolean }[];
          ms?: number;
        };
        if (!msg || msg.nonce !== nonce) return;
        if (msg.ready) {
          iframe.contentWindow?.postMessage({ nonce, code, cases }, "*");
          return;
        }
        if (settled || !Array.isArray(msg.res)) return;
        settled = true;
        cleanup();
        const res = msg.res;
        const ms = typeof msg.ms === "number" ? msg.ms : 0;
        const p = res.filter((x) => x.pass).length;
        resolve({
          status: p === res.length ? "pass" : "fail",
          summary: `${p} passed, ${res.length - p} failed in ${ms} ms`,
          output: { passed: p, failed: res.length - p, durationMs: ms, results: res },
        });
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ status: "fail", summary: "Timed out after 5s", output: {} });
      }, 5000);
      window.addEventListener("message", onMessage);
      iframe.srcdoc = frameHtml;
      document.body.appendChild(iframe);
    });
  }
  if (typeof Worker === "undefined" || typeof URL.createObjectURL !== "function") {
    return Promise.resolve({
      status: "info",
      summary: `Validated ${cases.length} test case(s) for browser sandbox execution`,
      output: {
        queuedCases: cases,
        note: "Browser sandboxed iframe required for isolated client test execution.",
      },
    });
  }
  // Fallback Worker (non-DOM env): disable ambient network/storage globals best-effort.
  const src = `for(const k of ["fetch","XMLHttpRequest","WebSocket","EventSource","indexedDB","caches","importScripts"]){try{Object.defineProperty(globalThis,k,{value:undefined,writable:false,configurable:false})}catch{}}if(globalThis.navigator){try{Object.defineProperty(globalThis.navigator,"sendBeacon",{value:undefined,writable:false,configurable:false})}catch{}}onmessage=e=>{const{code,cases}=e.data;const res=[];const t0=performance.now();for(const c of cases){const s=performance.now();try{const ok=new Function(code+"\\nreturn ("+c+");")();res.push({test:c,pass:ok===true,detail:ok===true?"ok":"returned "+String(ok),ms:+(performance.now()-s).toFixed(2)})}catch(err){res.push({test:c,pass:false,detail:String(err),ms:+(performance.now()-s).toFixed(2)})}}postMessage({res,ms:+(performance.now()-t0).toFixed(2)})}`;
  return new Promise((resolve) => {
    const url = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
    const w = new Worker(url);
    const cleanup = () => {
      w.terminate();
      URL.revokeObjectURL(url);
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve({ status: "fail", summary: "Timed out after 5s", output: {} });
    }, 5000);
    w.onerror = () => {
      clearTimeout(timer);
      cleanup();
      resolve({
        status: "fail",
        summary: "The isolated test worker failed to execute",
        output: {},
      });
    };
    w.onmessage = (e) => {
      clearTimeout(timer);
      cleanup();
      const { res, ms } = e.data as { res: { pass: boolean }[]; ms: number };
      const p = res.filter((x) => x.pass).length;
      resolve({
        status: p === res.length ? "pass" : "fail",
        summary: `${p} passed, ${res.length - p} failed in ${ms} ms`,
        output: { passed: p, failed: res.length - p, durationMs: ms, results: res },
      });
    };
    w.postMessage({ code, cases });
  });
}

export function targets(text: string, p: P): EngineResult {
  assertInputBudget(text, "Targets input");
  const list = text
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .slice(0, MAX_ARRAY_ITEMS)
    .map((l) => {
      const [name = "", url = ""] = l.split(",").map((s) => s.trim());
      let valid = false;
      try {
        valid = ["http:", "https:"].includes(new URL(url).protocol);
      } catch {
        valid = false;
      }
      return { name, url, valid };
    });
  const selectedName = p["select"] ?? "";
  const sel = list.find((t) => t.name === selectedName);
  return {
    status: sel?.valid ? "pass" : "fail",
    summary: sel
      ? `Selected ${sel.name} → ${sel.url}${sel.valid ? "" : " (invalid URL)"}`
      : `Target "${selectedName}" not in list`,
    output: { selected: sel ?? null, targets: list },
  };
}

export function viewport(html: string, p: P): Promise<EngineResult> {
  assertInputBudget(html, "HTML input");
  const rawWidth = n(p["width"], 390);
  const width = Math.min(
    2560,
    Math.max(240, Math.round(Number.isFinite(rawWidth) ? rawWidth : 390)),
  );
  if (typeof document === "undefined") {
    const hasMetaViewport = /<meta[^>]+name=["']viewport["']/i.test(html);
    return Promise.resolve({
      status: hasMetaViewport ? "pass" : "fail",
      summary: `Server structural check at ${width}px: viewport meta ${hasMetaViewport ? "present" : "missing"}`,
      output: { width, hasMetaViewport, htmlBytes: html.length },
    });
  }
  // Parse HTML inertly (no scripts, no external fetches) and mount an opaque-origin iframe (no allow-same-origin) with bounded cleanup.
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  const hasMetaViewport = Boolean(doc.querySelector('meta[name="viewport"]'));
  const wideElements = [...doc.body.querySelectorAll("*")]
    .slice(0, MAX_AST_NODES)
    .map((el) => {
      const styleAttr = el.getAttribute("style") ?? "";
      const widthMatch = /(?:^|;)\s*(?:min-)?width\s*:\s*(\d+(?:\.\d+)?)px/i.exec(styleAttr);
      const declaredWidth = widthMatch ? Number(widthMatch[1]) : 0;
      const attrWidth = Number(el.getAttribute("width") ?? 0);
      const effectiveWidth = Math.max(
        Number.isFinite(declaredWidth) ? declaredWidth : 0,
        Number.isFinite(attrWidth) ? attrWidth : 0,
      );
      return {
        tag: el.tagName.toLowerCase(),
        cls: el.getAttribute("class") ?? "",
        width: Math.round(effectiveWidth),
      };
    })
    .filter((x) => x.width > width)
    .slice(0, 50);

  return new Promise((resolve) => {
    const f = document.createElement("iframe");
    f.setAttribute("sandbox", "");
    f.setAttribute("referrerpolicy", "no-referrer");
    f.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;height:800px;border:0`;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      f.remove();
      const pass = hasMetaViewport && wideElements.length === 0;
      resolve({
        status: pass ? "pass" : "fail",
        summary: `Sandboxed check at ${width}px: viewport meta ${hasMetaViewport ? "present" : "missing"}, ${wideElements.length} declared-width overflow element(s)`,
        output: { width, hasMetaViewport, overflowing: wideElements, htmlBytes: html.length },
      });
    };
    const timer = setTimeout(finish, 3000);
    f.onload = finish;
    f.onerror = finish;
    f.srcdoc = html;
    document.body.appendChild(f);
  });
}

export async function causal(text: string): Promise<EngineResult> {
  assertInputBudget(text, "Log input");
  const blocks = text
    .split(/\n(?=.*(?:error|fail|exception|FAILED))/i)
    .map((b) => b.trim())
    .filter((b) => /error|fail|exception/i.test(b))
    .slice(0, MAX_ARRAY_ITEMS);
  const map = new Map<string, { signature: string; count: number; sample: string }>();
  for (const b of blocks) {
    const first = b.split("\n")[0] ?? "";
    const norm = first
      .replace(/0x[0-9a-f]+/gi, "<hex>")
      .replace(/[0-9a-f]{7,40}/gi, "<sha>")
      .replace(/\d+/g, "<n>")
      .replace(/(\/[\w.-]+)+/g, "<path>")
      .trim();
    const h = await sha256Hex(norm);
    const e = map.get(h) ?? { signature: norm, count: 0, sample: first };
    e.count++;
    map.set(h, e);
  }
  const out = [...map.entries()]
    .map(([hash, v]) => ({ hash, ...v }))
    .sort((a, b) => b.count - a.count);
  return {
    status: out.length ? "fail" : "pass",
    summary: `${blocks.length} failures → ${out.length} unique signatures`,
    output: out,
  };
}

export function dojo(text: string): EngineResult {
  assertInputBudget(text, "Incident corpus");
  const [q, ...docs] = text
    .split(/^\s*---\s*$/m)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!q || !docs.length)
    return {
      status: "fail",
      summary: "Need a query and at least one incident separated by ---",
      output: {},
    };
  const boundedDocs = docs.slice(0, MAX_ARRAY_ITEMS);
  const tok = (s: string): string[] => s.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [];
  const all = [q, ...boundedDocs].map(tok);
  const df = new Map<string, number>();
  all.forEach((t) => new Set(t).forEach((w) => df.set(w, (df.get(w) ?? 0) + 1)));
  const vec = (t: string[]): Map<string, number> => {
    const v = new Map<string, number>();
    t.forEach((w) => v.set(w, (v.get(w) ?? 0) + 1));
    for (const [w, count] of v.entries()) {
      v.set(w, count * (Math.log((all.length + 1) / ((df.get(w) ?? 0) + 1)) + 1));
    }
    return v;
  };
  const cos = (a: Map<string, number>, b: Map<string, number>): number => {
    let d = 0;
    let na = 0;
    let nb = 0;
    for (const [k, va] of a.entries()) {
      na += va ** 2;
      const vb = b.get(k);
      if (vb !== undefined) d += va * vb;
    }
    for (const vb of b.values()) nb += vb ** 2;
    return na && nb ? d / Math.sqrt(na * nb) : 0;
  };
  const qv = vec(all[0] ?? []);
  const ranked = boundedDocs
    .map((d, i) => {
      const s = cos(qv, vec(all[i + 1] ?? []));
      return {
        rank: 0,
        similarity: r(s, 4),
        cosineDistance: r(1 - s, 4),
        incident: d.slice(0, 300),
      };
    })
    .sort((a, b) => b.similarity - a.similarity)
    .map((x, i) => ({ ...x, rank: i + 1 }));
  return {
    status: "info",
    summary: `Top match similarity ${ranked[0]?.similarity ?? 0}`,
    output: ranked,
  };
}

export async function scope(text: string): Promise<EngineResult> {
  assertInputBudget(text, "Env input");
  const { z } = await import("zod");
  const results: { key: string; pass: boolean; rule: string }[] = [];
  const seen = new Set<string>();
  text
    .split(/\r?\n/)
    .slice(0, MAX_ARRAY_ITEMS)
    .forEach((raw, i) => {
      const l = raw.trim();
      if (!l || l.startsWith("#")) return;
      const m = l.match(/^(?:export\s+)?([^=]+)=(.*)$/);
      if (!m || m[1] === undefined || m[2] === undefined) {
        results.push({ key: `line ${i + 1}`, pass: false, rule: "not KEY=VALUE" });
        return;
      }
      const key = m[1].trim();
      const val = m[2].trim().replace(/^["']|["']$/g, "");
      const fail = (rule: string) => results.push({ key, pass: false, rule });
      if (seen.has(key)) fail("duplicate key");
      seen.add(key);
      if (!/^[A-Z][A-Z0-9_]*$/.test(key)) fail("key must be UPPER_SNAKE_CASE");
      if (!val) fail("empty value");
      if (/changeme|your[_-]|xxx|todo|<.*>/i.test(val)) fail("placeholder value");
      if (/URL$|_URI$/.test(key) && !z.string().url().safeParse(val).success) fail("invalid URL");
      if (/PORT$/.test(key) && !z.coerce.number().int().min(1).max(65535).safeParse(val).success)
        fail("port must be 1-65535");
      if (/EMAIL/.test(key) && !z.string().email().safeParse(val).success) fail("invalid email");
      if (/SECRET|TOKEN|PASSWORD|_KEY$/.test(key) && val.length < 16)
        fail("secret shorter than 16 chars");
      if (/^(true|false)$/i.test(val) === false && /^(ENABLE|DISABLE|IS_|USE_)/.test(key))
        fail("boolean flag must be true/false");
      if (!results.some((x) => x.key === key && !x.pass))
        results.push({ key, pass: true, rule: "all rules" });
    });
  const failed = results.filter((x) => !x.pass);
  return {
    status: failed.length ? "fail" : "pass",
    summary: `${results.length - failed.length} pass, ${failed.length} violations`,
    output: results,
  };
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export async function seal(text: string, p: P): Promise<EngineResult> {
  assertInputBudget(text, "Secret input");
  const passphrase = p["passphrase"] ?? "";
  if (passphrase.length < 8)
    return { status: "fail", summary: "Passphrase must be at least 8 characters", output: {} };
  const enc = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const base = await crypto.subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, [
    "deriveKey",
  ]);
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 310000, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"],
  );
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(text.trim())),
  );
  return {
    status: "pass",
    summary: `Sealed ${text.trim().length} chars with AES-256-GCM`,
    output: {
      alg: "AES-256-GCM",
      kdf: "PBKDF2-SHA256",
      iterations: 310000,
      salt: uint8ToBase64(salt),
      iv: uint8ToBase64(iv),
      ciphertext: uint8ToBase64(ct),
      fingerprint: (await sha256Hex(text.trim())).slice(0, 16),
    },
  };
}

export async function computeClient(id: string, text: string, p: P): Promise<EngineResult> {
  let base: EngineResult;
  switch (id) {
    case "ingestion-core":
      base = ingest(text);
      break;
    case "heuristic-indexer":
      base = indexDoc(text);
      break;
    case "anomaly-detector":
      base = anomaly(text, p);
      break;
    case "aegis-router":
      base = aegis(text);
      break;
    case "kinematic-load":
      base = kinematic(p);
      break;
    case "terrain-coefficient":
      base = terrain(p);
      break;
    case "torque-thermal":
      base = thermal(text, p);
      break;
    case "structural-validator":
      base = structural(p);
      break;
    case "market-indexer":
      base = market(text, p);
      break;
    case "ast-parser":
      base = ast(text);
      break;
    case "syntax-logic-validator":
      base = validate(text);
      break;
    case "test-harness":
      base = await runTests(text);
      break;
    case "target-node-selector":
      base = targets(text, p);
      break;
    case "viewport-attestation":
      base = await viewport(text, p);
      break;
    case "causalrail":
      base = await causal(text);
      break;
    case "incidentdojo":
      base = dojo(text);
      break;
    case "scopeshield":
      base = await scope(text);
      break;
    case "keyharbor":
      base = await seal(text, p);
      break;
    default:
      throw new Error("No client computation for " + id);
  }
  return {
    ...base,
    valueSaved: estimateValueSaved(id, text, base),
  };
}
