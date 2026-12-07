/**
 * Quiet, manifest-driven gate runner (the `check:all` engine).
 *
 * Resolves its gate manifest from the consumer's {@link RepoGatesConfig}
 * filtered against the repo's package.json: required gates in the selected
 * manifest are mandatory (a missing one fails the run); conditional gates run
 * only when defined. A consumer may deliberately replace the default manifest
 * — for example, with a coverage-backed test gate instead of a plain test run.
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
 *   - opts.verbose streams every gate's full output instead
 *   - opts.bail stops at the first failing gate
 */

import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ctx, GateSpec } from "./config.ts";
import { type DigestResult, digestFile, digestText } from "./lib/output-digest.ts";
import { loadScripts } from "./lib/pkg.ts";

/**
 * Resolve the manifest: every required gate (whether or not the repo defines
 * it — a missing required gate must fail loudly, not silently narrow the
 * manifest) plus each conditional gate the repo's package.json defines.
 */
export function resolveGates(
  scripts: Record<string, string>,
  gates: readonly GateSpec[],
): string[] {
  return gates.filter((g) => !g.conditional || scripts[g.name] !== undefined).map((g) => g.name);
}

/** The resolved manifest for a repo — the single source of truth that the
 *  CI-parity gate consumes. */
export function gatesForRepo(ctx: Ctx): string[] {
  return resolveGates(loadScripts(ctx.repoRoot), ctx.config.gates);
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

  const dir = mkdtempSync(join(tmpdir(), "repo-gates-check-all-"));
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
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function result(
  gate: string,
  seconds: number,
  exit: string | null,
  parts: Pick<GateResult, "failureLines" | "omittedSignatures" | "scores" | "omittedScores" | "readError"
  >,
): GateResult {
  const output = [
    ...parts.failureLines,
    ...parts.scores.map((s) => `SCORE: ${s}`),
    ...(exit ? [exit] : []),
  ].join("\n");
  return { gate, ok: exit === null && parts.readError === null, seconds, output, exit, ...parts };
}

export type CheckAllOptions = { verbose?: boolean; bail?: boolean };

/** Run every gate in the manifest. Returns the process exit code. */
export function runCheckAll(ctx: Ctx, opts: CheckAllOptions = {}): number {
  const verbose = opts.verbose ?? false;
  const gates = gatesForRepo(ctx);
  if (gates.length === 0) {
    console.error("check:all — no gates resolved; check repo-gates.config.json");
    return 1;
  }
  const width = Math.max(...gates.map((g) => g.length));
  const results: GateResult[] = [];
  const overallStart = performance.now();

  for (const gate of gates) {
    if (verbose) console.log(`\n── ${gate} ──`);
    const result = runGate(gate, ctx, verbose);
    results.push(result);
    console.log(formatGateLine(result.ok ? "ok" : "fail", gate, result.seconds, width));
    if (!result.ok && opts.bail) break;
  }

  const failures = results.filter((r) => !r.ok);
  const totalSeconds = (performance.now() - overallStart) / 1000;

  if (failures.length === 0) {
    console.log(`\n${results.length}/${gates.length} gates passed (${totalSeconds.toFixed(1)}s)`);
    const scores = results.flatMap((r) => r.scores);
    for (const line of formatScoresBlock(scores)) console.log(line);
    for (const r of results.filter((x) => x.omittedScores > 0)) {
      console.log(`  … ${r.omittedScores} more score line(s) from ${r.gate} omitted`);
    }
    return 0;
  }

  const runner = ctx.config.runner;
  console.error(`\n${failures.length} gate(s) failed: ${failures.map((f) => f.gate).join(", ")}\n`);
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
