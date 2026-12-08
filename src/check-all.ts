/**
 * Quiet, manifest-driven gate runner (the `check:all` engine).
 *
 * Resolves its gate manifest from the consumer's {@link RepoGatesConfig}
 * filtered against the repo's package.json: required gates in the selected
 * manifest are mandatory (a missing one fails the run); conditional gates run
 * only when defined. A consumer may deliberately replace the default manifest
 * — for example, with a coverage-backed test gate instead of a plain test run.
 *
 * Parallelism & CI fan-out:
 *   - `--group <name>`, `--only <gates>`, and `--exclude <gates>` narrow the
 *     manifest so CI workflows can fan out across parallel jobs while keeping
 *     `repo-gates.config.json` as the single source of truth.
 *   - `--concurrency <n>` / `-j <n>` (default `1`) runs up to `n` independent
 *     gates concurrently via `runCheckAllAsync`, respecting `dependsOn` edges.
 *
 * Output contract ("quiet"):
 *   - one aligned `<status> <gate> (N.Ns)` line per gate
 *   - a one-line tally on success
 *   - on failure: the failing gate names plus parsed failure signatures
 *     from the captured output — never the full log — and how the gate
 *     ended (exit code, signal, timeout or spawn error)
 *   - output is streamed to a private temp file and digested with bounded
 *     memory, so a gate may print any amount without being killed. The
 *     temp file (not memory) grows with the gate's output until the gate
 *     exits; it is removed when the gate finishes, but not if check:all
 *     itself is killed mid-gate
 *   - opts.verbose streams every gate's full output instead (forces concurrency 1)
 *   - opts.bail stops scheduling new gates at the first failing gate
 */

import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ctx, GateSpec } from "./config.ts";
import { type DigestResult, digestFile, digestText } from "./lib/output-digest.ts";
import { loadScripts } from "./lib/pkg.ts";

/**
 * Resolve the active gate specs: every required gate (whether or not the repo
 * defines it — a missing required gate must fail loudly, not silently narrow
 * the manifest) plus each conditional gate the repo's package.json defines.
 */
export function resolveGateSpecs(
  scripts: Record<string, string>,
  gates: readonly GateSpec[],
): GateSpec[] {
  return gates.filter((g) => !g.conditional || scripts[g.name] !== undefined);
}

/**
 * Resolve the manifest names: every required gate plus each conditional gate
 * the repo's package.json defines.
 */
export function resolveGates(
  scripts: Record<string, string>,
  gates: readonly GateSpec[],
): string[] {
  return resolveGateSpecs(scripts, gates).map((g) => g.name);
}

/** The resolved manifest for a repo — the single source of truth that the
 *  CI-parity gate consumes. */
export function gatesForRepo(ctx: Ctx): string[] {
  return resolveGates(loadScripts(ctx.repoRoot), ctx.config.gates);
}

export type GateFilter = {
  /** Select only gates whose `group` matches one of these names. */
  groups?: string[];
  /** Select only gates whose `name` matches one of these names. */
  only?: string[];
  /** Exclude gates whose `name` matches one of these names. */
  exclude?: string[];
};

export function selectGateSpecs(
  allGates: readonly GateSpec[],
  resolved: readonly GateSpec[],
  filter: GateFilter = {},
): { specs: GateSpec[]; error?: string } {
  const groups = filter.groups?.filter((g) => g.length > 0) ?? [];
  const only = filter.only?.filter((g) => g.length > 0) ?? [];
  const exclude = filter.exclude?.filter((g) => g.length > 0) ?? [];

  const allNames = new Set(allGates.map((g) => g.name));
  const resolvedNames = new Set(resolved.map((g) => g.name));

  if (groups.length > 0) {
    const knownGroups = new Set(
      allGates.map((g) => g.group).filter((g): g is string => typeof g === "string" && g.length > 0),
    );
    const unknown = groups.filter((g) => !knownGroups.has(g));
    if (unknown.length > 0) {
      const knownList = knownGroups.size > 0 ? [...knownGroups].sort().join(", ") : "none configured";
      return {
        specs: [],
        error: `check:all — unknown gate group(s): ${unknown.join(", ")} (known: ${knownList})`,
      };
    }
  }

  if (only.length > 0) {
    const unknown = only.filter((name) => !allNames.has(name));
    if (unknown.length > 0) {
      return { specs: [], error: `check:all — unknown gate(s) in --only: ${unknown.join(", ")}` };
    }
    const skipped = only.filter((name) => !resolvedNames.has(name));
    if (skipped.length > 0) {
      return {
        specs: [],
        error: `check:all — gate(s) in --only are conditional and not defined in package.json: ${skipped.join(", ")}`,
      };
    }
  }

  if (exclude.length > 0) {
    const unknown = exclude.filter((name) => !allNames.has(name));
    if (unknown.length > 0) {
      return {
        specs: [],
        error: `check:all — unknown gate(s) in --exclude: ${unknown.join(", ")}`,
      };
    }
  }

  const groupSet = groups.length > 0 ? new Set(groups) : null;
  const onlySet = only.length > 0 ? new Set(only) : null;
  const excludeSet = exclude.length > 0 ? new Set(exclude) : null;

  const specs = resolved.filter((g) => {
    if (groupSet && (!g.group || !groupSet.has(g.group))) return false;
    if (onlySet && !onlySet.has(g.name)) return false;
    if (excludeSet && excludeSet.has(g.name)) return false;
    return true;
  });

  if (specs.length === 0) {
    const reason =
      groups.length > 0 && only.length === 0 && exclude.length === 0
        ? `no gates resolved for group(s): ${groups.join(", ")}`
        : "no gates selected after filtering";
    return { specs: [], error: `check:all — ${reason}` };
  }

  return { specs };
}

/**
 * Validate `dependsOn` references across the manifest and detect cycles within
 * the selected gate subset. Dependencies on valid gates outside the selected
 * subset (e.g. filtered out by `--group`/`--only`/`--exclude` or skipped
 * conditional gates) are ignored so CI groups can run independently.
 */
export function buildDependencyPlan(
  allGates: readonly GateSpec[],
  selected: readonly GateSpec[],
): { deps: Map<string, string[]>; error?: string } {
  const allNames = new Set(allGates.map((g) => g.name));
  const selectedNames = new Set(selected.map((g) => g.name));
  const deps = new Map<string, string[]>();

  for (const gate of selected) {
    const rawDeps = gate.dependsOn ?? [];
    for (const dep of rawDeps) {
      if (!allNames.has(dep)) {
        return {
          deps: new Map(),
          error: `check:all — gate "${gate.name}" depends on unknown gate "${dep}"`,
        };
      }
    }
    deps.set(
      gate.name,
      rawDeps.filter((dep) => selectedNames.has(dep)),
    );
  }

  // DFS cycle detection: 0 = unvisited, 1 = visiting, 2 = visited.
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];

  const visit = (name: string): string | null => {
    state.set(name, 1);
    stack.push(name);
    for (const dep of deps.get(name) ?? []) {
      const s = state.get(dep) ?? 0;
      if (s === 1) {
        const start = stack.indexOf(dep);
        return [...stack.slice(start), dep].join(" -> ");
      }
      if (s === 0) {
        const cycle = visit(dep);
        if (cycle) return cycle;
      }
    }
    stack.pop();
    state.set(name, 2);
    return null;
  };

  for (const gate of selected) {
    if ((state.get(gate.name) ?? 0) === 0) {
      const cycle = visit(gate.name);
      if (cycle) {
        return { deps: new Map(), error: `check:all — cyclic gate dependency: ${cycle}` };
      }
    }
  }

  return { deps };
}

export function formatGateLine(
  status: "ok" | "fail",
  gate: string,
  seconds: number,
  width: number,
): string {
  const mark = status === "ok" ? "✓" : "✗";
  return `${mark} ${gate.padEnd(width)} (${seconds.toFixed(1)}s)`;
}

export function formatSkippedLine(
  gate: string,
  failedDeps: readonly string[],
  width: number,
): string {
  return `⊘ ${gate.padEnd(width)} (skipped: ${failedDeps.join(", ")} failed)`;
}

/**
 * Pull the failure-relevant lines out of a gate's captured output: known
 * failure signatures (tsc/eslint/vitest errors, prettier style
 * complaints, budget-ratchet violations) when present, otherwise the tail
 * of the output. Lines are ANSI-stripped and matched with or without a
 * turbo `<package>:<task>: ` prefix.
 */
export function extractFailureSignatures(output: string): string[] {
  return failureLines(digestText(output));
}

function failureLines(digest: DigestResult): string[] {
  return digest.signatures.length > 0 ? digest.signatures : digest.tail;
}

/**
 * Ratchet gates announce a one-line headline metric by printing a
 * `SCORE: <text>` line; this pulls those out of a gate's captured output so
 * the success summary can show them (binary gates emit nothing). Quiet mode
 * only — verbose streams the gate output directly.
 */
export function extractScores(output: string): string[] {
  // The whole output is already in memory here, so keep every score.
  return digestText(output, { scores: Number.POSITIVE_INFINITY }).scores;
}

/** Render the success `Scores:` block from collected score strings of the
 *  form `<label> — <value>`, aligned by label. Empty input → no block. */
export function formatScoresBlock(scores: string[]): string[] {
  if (scores.length === 0) return [];
  const width = Math.max(...scores.map((s) => s.split("—")[0]?.trim().length ?? 0));
  const out = ["", "Scores:"];
  for (const s of scores) {
    const [label, ...rest] = s.split("—");
    out.push(
      rest.length > 0 && label
        ? `  ${label.trim().padEnd(width)}  ${rest.join("—").trim()}`
        : `  ${s}`,
    );
  }
  return out;
}

export type GateResult = {
  gate: string;
  ok: boolean;
  seconds: number;
  /** Bounded, normalized excerpt of the gate's output — never the full log. */
  output: string;
  /** Failure signatures (or the output tail when none matched). */
  failureLines: string[];
  /** Matching signature lines beyond those kept in `failureLines`. */
  omittedSignatures: number;
  /** `SCORE:` payloads the gate printed (the first 100). */
  scores: string[];
  /** `SCORE:` lines beyond those kept in `scores`. */
  omittedScores: number;
  /** Set when the captured output could not be read back; the gate then fails. */
  readError: string | null;
  /** How a failed gate ended (exit code, signal, timeout, spawn error) — the
   *  real status, which is `exited with code 0` when only the output was
   *  unreadable; null on success. */
  exit: string | null;
};

type ProcOutcome = { status: number | null; signal: NodeJS.Signals | null; error?: Error };

/** Describe how a gate process ended, or null when it succeeded. */
export function describeExit(proc: ProcOutcome): string | null {
  if (proc.error) {
    const code = (proc.error as NodeJS.ErrnoException).code;
    if (code === "ETIMEDOUT") return `timed out${proc.signal ? ` (killed with ${proc.signal})` : ""}`;
    return `spawn error: ${proc.error.message}`;
  }
  if (proc.signal) return `terminated by signal ${proc.signal}`;
  if (proc.status !== 0) return `exited with code ${proc.status ?? "unknown"}`;
  return null;
}

const CAPTURE_DIR_PREFIX = "repo-gates-check-all-";

/**
 * Run one gate. Quiet mode sends stdout and stderr straight to a file in a
 * private temp directory (no pipe buffer, so arbitrarily large output can
 * neither overflow nor deadlock), digests it incrementally with bounded
 * memory, and always removes the directory. Verbose mode inherits stdio.
 */
function runGate(gate: string, ctx: Ctx, verbose: boolean): GateResult {
  const [cmd, ...runnerArgs] = ctx.config.runner.split(/\s+/);
  const args = [...runnerArgs, gate];
  const start = performance.now();

  if (verbose) {
    const proc = spawnSync(cmd ?? "pnpm", args, {
      cwd: ctx.repoRoot,
      stdio: "inherit",
      env: process.env,
    });
    const exit = describeExit(proc);
    const seconds = (performance.now() - start) / 1000;
    return result(gate, seconds, exit, {
      failureLines: [],
      omittedSignatures: 0,
      scores: [],
      omittedScores: 0,
      readError: null,
    });
  }

  const dir = mkdtempSync(join(tmpdir(), CAPTURE_DIR_PREFIX));
  try {
    const logPath = join(dir, "output.log");
    const fd = openSync(logPath, "w", 0o600);
    let proc: ProcOutcome;
    try {
      proc = spawnSync(cmd ?? "pnpm", args, {
        cwd: ctx.repoRoot,
        stdio: ["ignore", fd, fd],
        env: process.env,
      });
    } finally {
      closeSync(fd);
    }
    const seconds = (performance.now() - start) / 1000;
    return finalizeCapturedGate(gate, seconds, proc, logPath);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function result(
  gate: string,
  seconds: number,
  exit: string | null,
  parts: Pick<
    GateResult,
    "failureLines" | "omittedSignatures" | "scores" | "omittedScores" | "readError"
  >,
): GateResult {
  const output = [
    ...parts.failureLines,
    ...parts.scores.map((s) => `SCORE: ${s}`),
    ...(exit ? [exit] : []),
  ].join("\n");
  return { gate, ok: exit === null && parts.readError === null, seconds, output, exit, ...parts };
}

function finalizeCapturedGate(
  gate: string,
  seconds: number,
  proc: ProcOutcome,
  logPath: string,
): GateResult {
  let exit = describeExit(proc);
  let digest: DigestResult;
  let readError: string | null = null;
  try {
    digest = digestFile(logPath);
  } catch (err) {
    // The gate's own outcome still stands; say why its output is missing.
    readError = `could not read gate output: ${err instanceof Error ? err.message : String(err)}`;
    digest = digestText(readError);
    // Lost output fails the gate even when the process exited 0: its
    // result cannot be checked. Keep the real status visible.
    exit ??= "exited with code 0";
  }
  return result(gate, seconds, exit, {
    failureLines: failureLines(digest),
    omittedSignatures: Math.max(0, digest.signatureCount - digest.signatures.length),
    scores: digest.scores,
    omittedScores: Math.max(0, digest.scoreCount - digest.scores.length),
    readError,
  });
}

function spawnAsync(
  cmd: string,
  args: string[],
  cwd: string,
  stdio: "inherit" | ["ignore", number, number],
): Promise<ProcOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: ProcOutcome) => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(cmd, args, { cwd, stdio, env: process.env });
    } catch (err) {
      finish({
        status: null,
        signal: null,
        error: err instanceof Error ? err : new Error(String(err)),
      });
      return;
    }
    child.on("error", (error) => finish({ status: null, signal: null, error }));
    child.on("close", (status, signal) => finish({ status, signal }));
  });
}

async function runGateAsync(gate: string, ctx: Ctx, verbose: boolean): Promise<GateResult> {
  const [cmd, ...runnerArgs] = ctx.config.runner.split(/\s+/);
  const args = [...runnerArgs, gate];
  const start = performance.now();

  if (verbose) {
    const proc = await spawnAsync(cmd ?? "pnpm", args, ctx.repoRoot, "inherit");
    const exit = describeExit(proc);
    const seconds = (performance.now() - start) / 1000;
    return result(gate, seconds, exit, {
      failureLines: [],
      omittedSignatures: 0,
      scores: [],
      omittedScores: 0,
      readError: null,
    });
  }

  const dir = mkdtempSync(join(tmpdir(), CAPTURE_DIR_PREFIX));
  try {
    const logPath = join(dir, "output.log");
    const fd = openSync(logPath, "w", 0o600);
    let proc: ProcOutcome;
    try {
      proc = await spawnAsync(cmd ?? "pnpm", args, ctx.repoRoot, ["ignore", fd, fd]);
    } finally {
      closeSync(fd);
    }
    const seconds = (performance.now() - start) / 1000;
    return finalizeCapturedGate(gate, seconds, proc, logPath);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export type CheckAllOptions = GateFilter & {
  verbose?: boolean;
  bail?: boolean;
  /** Maximum number of gates to run concurrently (default 1). Values > 1
   *  require `runCheckAllAsync`. */
  concurrency?: number;
};

function parsePositiveInt(raw: string, label: string): { value?: number; error?: string } {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return { error: `check:all — ${label} must be a positive integer, got "${raw}"` };
  }
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n < 1) {
    return { error: `check:all — ${label} must be >= 1, got "${raw}"` };
  }
  return { value: n };
}

function splitListArg(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Parse CLI arguments and environment variables for `check-all`. */
export function parseCheckAllArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): { options: CheckAllOptions; error?: string } {
  const options: CheckAllOptions = {
    verbose: env.CHECK_ALL_VERBOSE === "1",
    bail: false,
  };
  const groups: string[] = [];
  const only: string[] = [];
  const exclude: string[] = [];
  let cliConcurrency = false;

  const takeValue = (flag: string, idx: number, inline?: string): { value?: string; next: number; error?: string } => {
    if (inline !== undefined) {
      if (inline.length === 0) return { next: idx, error: `check:all — ${flag} requires a value` };
      return { value: inline, next: idx };
    }
    const nextVal = argv[idx + 1];
    if (nextVal === undefined || nextVal.startsWith("-")) {
      return { next: idx, error: `check:all — ${flag} requires a value` };
    }
    return { value: nextVal, next: idx + 1 };
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") continue;
    if (arg === "--bail") {
      options.bail = true;
      continue;
    }

    const eqIdx = arg.indexOf("=");
    const flag = eqIdx >= 0 ? arg.slice(0, eqIdx) : arg;
    const inline = eqIdx >= 0 ? arg.slice(eqIdx + 1) : undefined;

    if (flag === "--group") {
      const taken = takeValue(flag, i, inline);
      if (taken.error) return { options, error: taken.error };
      const items = splitListArg(taken.value!);
      if (items.length === 0) return { options, error: "check:all — --group requires a non-empty value" };
      groups.push(...items);
      i = taken.next;
    } else if (flag === "--only") {
      const taken = takeValue(flag, i, inline);
      if (taken.error) return { options, error: taken.error };
      const items = splitListArg(taken.value!);
      if (items.length === 0) return { options, error: "check:all — --only requires a non-empty value" };
      only.push(...items);
      i = taken.next;
    } else if (flag === "--exclude") {
      const taken = takeValue(flag, i, inline);
      if (taken.error) return { options, error: taken.error };
      const items = splitListArg(taken.value!);
      if (items.length === 0) return { options, error: "check:all — --exclude requires a non-empty value" };
      exclude.push(...items);
      i = taken.next;
    } else if (flag === "--concurrency" || flag === "-j") {
      const taken = takeValue(flag, i, inline);
      if (taken.error) return { options, error: taken.error };
      const parsed = parsePositiveInt(taken.value!, flag);
      if (parsed.error) return { options, error: parsed.error };
      options.concurrency = parsed.value;
      cliConcurrency = true;
      i = taken.next;
    } else {
      return { options, error: `check:all — unknown option "${arg}"` };
    }
  }

  if (!cliConcurrency && env.CHECK_ALL_CONCURRENCY !== undefined && env.CHECK_ALL_CONCURRENCY !== "") {
    const parsed = parsePositiveInt(env.CHECK_ALL_CONCURRENCY, "CHECK_ALL_CONCURRENCY");
    if (parsed.error) return { options, error: parsed.error };
    options.concurrency = parsed.value;
  }

  if (groups.length > 0) options.groups = groups;
  if (only.length > 0) options.only = only;
  if (exclude.length > 0) options.exclude = exclude;

  return { options };
}

type PreparedRun = {
  selected: GateSpec[];
  deps: Map<string, string[]>;
  width: number;
  concurrency: number;
};

function prepareRun(
  ctx: Ctx,
  opts: CheckAllOptions,
  allowAsyncConcurrency: boolean,
): { plan?: PreparedRun; error?: string } {
  const concurrency = opts.concurrency ?? 1;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    return { error: `check:all — concurrency must be a positive integer, got ${String(opts.concurrency)}` };
  }
  if (!allowAsyncConcurrency && concurrency > 1) {
    return {
      error: "check:all — concurrency > 1 requires runCheckAllAsync()",
    };
  }

  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const gate of ctx.config.gates) {
    if (seen.has(gate.name)) duplicates.add(gate.name);
    else seen.add(gate.name);
  }
  if (duplicates.size > 0) {
    return {
      error: `check:all — duplicate gate name(s) in manifest: ${[...duplicates].join(", ")}`,
    };
  }

  const resolved = resolveGateSpecs(loadScripts(ctx.repoRoot), ctx.config.gates);
  if (resolved.length === 0) {
    return { error: "check:all — no gates resolved; check repo-gates.config.json" };
  }

  const selection = selectGateSpecs(ctx.config.gates, resolved, opts);
  if (selection.error) return { error: selection.error };

  const depPlan = buildDependencyPlan(ctx.config.gates, selection.specs);
  if (depPlan.error) return { error: depPlan.error };

  const width = Math.max(...selection.specs.map((g) => g.name.length));
  return {
    plan: {
      selected: selection.specs,
      deps: depPlan.deps,
      width,
      concurrency,
    },
  };
}

function renderSummary(
  selected: readonly GateSpec[],
  results: readonly GateResult[],
  skipped: readonly { gate: string; failedDeps: string[] }[],
  totalSeconds: number,
  runner: string,
): number {
  const order = new Map(selected.map((g, i) => [g.name, i]));
  const orderedResults = [...results].sort(
    (a, b) => (order.get(a.gate) ?? 0) - (order.get(b.gate) ?? 0),
  );
  const failures = orderedResults.filter((r) => !r.ok);

  if (failures.length === 0 && skipped.length === 0 && orderedResults.length === selected.length) {
    console.log(`\n${orderedResults.length}/${selected.length} gates passed (${totalSeconds.toFixed(1)}s)`);
    const scores = orderedResults.flatMap((r) => r.scores);
    for (const line of formatScoresBlock(scores)) console.log(line);
    for (const r of orderedResults.filter((x) => x.omittedScores > 0)) {
      console.log(`  … ${r.omittedScores} more score line(s) from ${r.gate} omitted`);
    }
    return 0;
  }

  if (failures.length === 0 && skipped.length === 0) {
    console.error(
      `\ncheck:all — incomplete run (${orderedResults.length}/${selected.length} gates completed)`,
    );
    return 1;
  }

  const skippedSuffix =
    skipped.length > 0
      ? ` (${skipped.length} skipped: ${skipped.map((s) => s.gate).join(", ")})`
      : "";
  console.error(
    `\n${failures.length} gate(s) failed: ${failures.map((f) => f.gate).join(", ")}${skippedSuffix}\n`,
  );
  for (const f of failures) {
    console.error(`── ${f.gate} ──`);
    for (const line of f.failureLines) console.error(`  ${line}`);
    if (f.omittedSignatures > 0) {
      console.error(`  … ${f.omittedSignatures} more matching line(s) omitted`);
    }
    if (f.exit) console.error(`  ↳ ${f.exit}`);
    console.error(`  ↳ re-run: ${runner} ${f.gate}  (or CHECK_ALL_VERBOSE=1 ${runner} check:all)`);
  }
  return 1;
}

/** Run every selected gate synchronously (concurrency = 1). Returns the process exit code. */
export function runCheckAll(ctx: Ctx, opts: CheckAllOptions = {}): number {
  const prepared = prepareRun(ctx, opts, false);
  if (prepared.error || !prepared.plan) {
    console.error(prepared.error ?? "check:all — invalid configuration");
    return 1;
  }
  const { selected, deps, width } = prepared.plan;
  const verbose = opts.verbose ?? false;
  const results: GateResult[] = [];
  const skipped: { gate: string; failedDeps: string[] }[] = [];
  const status = new Map<string, "ok" | "fail" | "skipped">();
  const overallStart = performance.now();

  while (status.size < selected.length) {
    // Cascade-skip any gate whose prerequisite failed or was skipped.
    let progressed = false;
    for (const spec of selected) {
      if (status.has(spec.name)) continue;
      const failedDeps = (deps.get(spec.name) ?? []).filter((d) => {
        const s = status.get(d);
        return s === "fail" || s === "skipped";
      });
      if (failedDeps.length > 0) {
        status.set(spec.name, "skipped");
        skipped.push({ gate: spec.name, failedDeps });
        console.log(formatSkippedLine(spec.name, failedDeps, width));
        progressed = true;
      }
    }

    const next = selected.find(
      (spec) =>
        !status.has(spec.name) &&
        (deps.get(spec.name) ?? []).every((d) => status.get(d) === "ok"),
    );
    if (!next) {
      if (!progressed) break;
      continue;
    }

    if (verbose) console.log(`\n── ${next.name} ──`);
    const res = runGate(next.name, ctx, verbose);
    results.push(res);
    status.set(next.name, res.ok ? "ok" : "fail");
    console.log(formatGateLine(res.ok ? "ok" : "fail", next.name, res.seconds, width));
    if (!res.ok && opts.bail) break;
  }

  const totalSeconds = (performance.now() - overallStart) / 1000;
  return renderSummary(selected, results, skipped, totalSeconds, ctx.config.runner);
}

/** Run every selected gate asynchronously, with opt-in bounded concurrency
 *  and `dependsOn` ordering. Returns the process exit code. */
export async function runCheckAllAsync(ctx: Ctx, opts: CheckAllOptions = {}): Promise<number> {
  const prepared = prepareRun(ctx, opts, true);
  if (prepared.error || !prepared.plan) {
    console.error(prepared.error ?? "check:all — invalid configuration");
    return 1;
  }
  const { selected, deps, width } = prepared.plan;
  const verbose = opts.verbose ?? false;
  let effectiveConcurrency = prepared.plan.concurrency;
  if (verbose && effectiveConcurrency > 1) {
    console.log("check:all — verbose mode forces concurrency=1");
    effectiveConcurrency = 1;
  }

  if (effectiveConcurrency === 1) {
    return runCheckAll(ctx, { ...opts, concurrency: 1 });
  }

  const results: GateResult[] = [];
  const skipped: { gate: string; failedDeps: string[] }[] = [];
  const status = new Map<string, "running" | "ok" | "fail" | "skipped">();
  const overallStart = performance.now();

  let inFlight = 0;
  let bailed = false;

  await new Promise<void>((resolveDone) => {
    const pump = () => {
      // Cascade-skip any unstarted gate with a failed/skipped prerequisite
      // (unless we already bailed, in which case remaining gates are left unrun).
      if (!bailed) {
        let skippedAny = true;
        while (skippedAny) {
          skippedAny = false;
          for (const spec of selected) {
            if (status.has(spec.name)) continue;
            const failedDeps = (deps.get(spec.name) ?? []).filter((d) => {
              const s = status.get(d);
              return s === "fail" || s === "skipped";
            });
            if (failedDeps.length > 0) {
              status.set(spec.name, "skipped");
              skipped.push({ gate: spec.name, failedDeps });
              console.log(formatSkippedLine(spec.name, failedDeps, width));
              skippedAny = true;
            }
          }
        }
      }

      while (!bailed && inFlight < effectiveConcurrency) {
        const next = selected.find(
          (spec) =>
            !status.has(spec.name) &&
            (deps.get(spec.name) ?? []).every((d) => status.get(d) === "ok"),
        );
        if (!next) break;

        status.set(next.name, "running");
        inFlight++;
        if (verbose) console.log(`\n── ${next.name} ──`);

        void runGateAsync(next.name, ctx, verbose).then((res) => {
          inFlight--;
          results.push(res);
          status.set(next.name, res.ok ? "ok" : "fail");
          console.log(formatGateLine(res.ok ? "ok" : "fail", next.name, res.seconds, width));
          if (!res.ok && opts.bail) bailed = true;
          pump();
        });
      }

      if (inFlight === 0) {
        resolveDone();
      }
    };

    pump();
  });

  const totalSeconds = (performance.now() - overallStart) / 1000;
  return renderSummary(selected, results, skipped, totalSeconds, ctx.config.runner);
}
