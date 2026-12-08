import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG, type GateSpec } from "./config.ts";
import {
  buildDependencyPlan,
  describeExit,
  extractFailureSignatures,
  extractScores,
  formatGateLine,
  formatScoresBlock,
  formatSkippedLine,
  parseCheckAllArgs,
  resolveGates,
  runCheckAll,
  runCheckAllAsync,
  selectGateSpecs,
} from "./check-all.ts";

const GATES: GateSpec[] = [
  { name: "lint", conditional: false },
  { name: "typecheck", conditional: false },
  { name: "check:deps", conditional: true },
  { name: "check:ci-parity", conditional: false },
];

describe("resolveGates", () => {
  it("skips design-system checks when the consumer has no script", () => {
    expect(resolveGates({}, DEFAULT_CONFIG.gates)).not.toContain("check:design-system");
  });

  it.each([0, 1])("runs the consumer design-system gate and propagates exit %i", (code) => {
    const dir = mkdtempSync(join(tmpdir(), "repo-gates-design-"));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const scripts = Object.fromEntries(
        DEFAULT_CONFIG.gates
          .filter((gate) => !gate.conditional)
          .map((gate) => [gate.name, 'node -e "process.exit(0)"']),
      );
      scripts["check:design-system"] = `node -e "process.exit(${code})"`;
      writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts }));
      expect(runCheckAll({ repoRoot: dir, config: { ...DEFAULT_CONFIG, runner: "npm run" } })).toBe(
        code,
      );
      expect(log.mock.calls.some(([line]) => String(line).includes("check:design-system"))).toBe(
        true,
      );
    } finally {
      log.mockRestore();
      error.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps every core gate even when the repo does not define it", () => {
    expect(resolveGates({}, GATES)).toEqual(["lint", "typecheck", "check:ci-parity"]);
  });

  it("includes a conditional gate only when the repo defines it", () => {
    const scripts = { "check:deps": "knip" };
    expect(resolveGates(scripts, GATES)).toEqual([
      "lint",
      "typecheck",
      "check:deps",
      "check:ci-parity",
    ]);
  });

  it("preserves manifest order", () => {
    const scripts = { lint: "x", typecheck: "y", "check:deps": "z", "check:ci-parity": "w" };
    expect(resolveGates(scripts, GATES)).toEqual([
      "lint",
      "typecheck",
      "check:deps",
      "check:ci-parity",
    ]);
  });
});

describe("formatGateLine", () => {
  it("marks pass and pads to width", () => {
    expect(formatGateLine("ok", "lint", 1.23, 9)).toBe("✓ lint      (1.2s)");
  });
  it("marks failure", () => {
    expect(formatGateLine("fail", "typecheck", 0.4, 9)).toBe("✗ typecheck (0.4s)");
  });
});

describe("extractScores", () => {
  it("pulls SCORE: lines and strips the prefix", () => {
    const out = [
      "noise",
      "SCORE: coverage — lowest x 63.1% lines",
      "more",
      "SCORE: debt — 4 ok",
    ].join("\n");
    expect(extractScores(out)).toEqual(["coverage — lowest x 63.1% lines", "debt — 4 ok"]);
  });

  it("returns every score from in-memory output", () => {
    const out = Array.from({ length: 101 }, (_, i) => `SCORE: s${i} — ${i}`).join("\n");
    expect(extractScores(out)).toHaveLength(101);
  });

  it("returns nothing when a gate emits no score (binary gates)", () => {
    expect(extractScores("File-size guard ok.\n")).toEqual([]);
  });
});

describe("formatScoresBlock", () => {
  it("is empty when there are no scores", () => {
    expect(formatScoresBlock([])).toEqual([]);
  });

  it("aligns labels and keeps the value (em-dashes in the value survive)", () => {
    const out = formatScoresBlock(["coverage — lowest x 63.1%", "debt — 4 ok — really"]);
    expect(out[0]).toBe("");
    expect(out[1]).toBe("Scores:");
    expect(out[2]).toBe("  coverage  lowest x 63.1%");
    expect(out[3]).toBe("  debt      4 ok — really");
  });
});

describe("extractFailureSignatures", () => {
  it("pulls tsc error lines", () => {
    const out = extractFailureSignatures("noise\nsrc/x.ts(1,1): error TS2322: bad\nmore noise");
    expect(out).toEqual(["src/x.ts(1,1): error TS2322: bad"]);
  });

  it("pulls prettier and budget signatures", () => {
    const out = extractFailureSignatures(
      ["[warn] Code style issues found in 3 files", "x below floor 90%", "ok line"].join("\n"),
    );
    expect(out).toContain("[warn] Code style issues found in 3 files");
    expect(out).toContain("x below floor 90%");
  });

  it("falls back to the non-empty tail when nothing matches", () => {
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`);
    const out = extractFailureSignatures(lines.join("\n"));
    expect(out).toHaveLength(25);
    expect(out.at(-1)).toBe("line 39");
  });
});

describe("describeExit", () => {
  it("describes a real timed-out process", () => {
    const proc = spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], {
      stdio: "ignore",
      timeout: 200,
    });
    expect(describeExit(proc)).toBe("timed out (killed with SIGTERM)");
  });

  it("is null only for a clean exit", () => {
    expect(describeExit({ status: 0, signal: null })).toBeNull();
    expect(describeExit({ status: 2, signal: null })).toBe("exited with code 2");
  });
});

describe("extractFailureSignatures normalization", () => {
  it("matches ANSI-coloured and turbo-prefixed failures and strips escapes", () => {
    const out = extractFailureSignatures(
      [
        "\u001b[2mweb:test: \u001b[22m \u001b[31mFAIL\u001b[39m src/a.test.ts > adds",
        "@acme/ui:lint: \u001b[31m✖\u001b[39m 3 problems",
        "api:build: compiled",
      ].join("\r\n"),
    );
    expect(out).toEqual(["web:test:  FAIL src/a.test.ts > adds", "@acme/ui:lint: ✖ 3 problems"]);
  });
});

describe("runCheckAll with large and abnormal gate output", () => {
  // A synthetic gate CLI: `node gate.mjs <gate>` behaves per gate name.
  const GATE_SCRIPT = `
const gate = process.argv[2];
const line = "x".repeat(1023) + "\\n";
function flood(stream, mib) {
  return new Promise((resolve) => {
    let left = mib * 1024;
    const pump = () => {
      while (left > 0) {
        left--;
        if (!stream.write(line)) return stream.once("drain", pump);
      }
      resolve();
    };
    pump();
  });
}
const both = (mib) => Promise.all([flood(process.stdout, mib), flood(process.stderr, mib)]);
if (gate === "big-pass") {
  await both(3);
  process.stdout.write("SCORE: big — 6 MiB ok\\n");
} else if (gate === "big-fail") {
  await both(3);
  process.stderr.write("\\u001b[31mweb:test: \\u001b[0m FAIL  src/huge.test.ts > breaks\\n");
  process.stdout.write("@acme/ui:typecheck: src/a.ts(1,1): error TS2322: bad\\n");
  process.exitCode = 3;
} else if (gate === "signal") {
  await both(1.5);
  process.kill(process.pid, "SIGTERM");
  await new Promise((r) => setTimeout(r, 5000));
} else if (gate === "quiet-fail") {
  process.exitCode = 1;
} else if (gate === "long-progress") {
  for (let i = 0; i < 70; i++) process.stdout.write("x".repeat(1000));
  await new Promise((r) => setTimeout(r, 20));
  process.stdout.write("\\rFAIL actual failure\\n");
  process.exitCode = 1;
} else if (gate === "many-scores") {
  for (let i = 0; i < 101; i++) process.stdout.write("SCORE: s" + i + " — " + i + "\\n");
} else if (gate.startsWith("read-error-")) {
  const { readdirSync, unlinkSync } = await import("node:fs");
  const { join } = await import("node:path");
  const tmp = process.env.TMPDIR;
  const own = readdirSync(tmp).find((d) => d.startsWith("repo-gates-check-all-"));
  unlinkSync(join(tmp, own, "output.log"));
  process.exitCode = Number(gate.slice("read-error-".length));
}
`;

  function withRepo(
    gates: string[],
    run: (ctx: { repoRoot: string; config: typeof DEFAULT_CONFIG }, tmp: string) => void,
    runner?: string,
  ): void {
    const dir = mkdtempSync(join(tmpdir(), "repo-gates-big-"));
    const tmp = join(dir, "tmp");
    const prevTmp = process.env.TMPDIR;
    try {
      mkdirSync(tmp);
      writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: {} }));
      writeFileSync(join(dir, "gate.mjs"), GATE_SCRIPT);
      process.env.TMPDIR = tmp;
      run(
        {
          repoRoot: dir,
          config: {
            ...DEFAULT_CONFIG,
            runner: runner ?? `${process.execPath} ${join(dir, "gate.mjs")}`,
            gates: gates.map((name) => ({ name, conditional: false })),
          },
        },
        tmp,
      );
    } finally {
      if (prevTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = prevTmp;
      rmSync(dir, { recursive: true, force: true });
    }
  }

  function capture() {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    return {
      out: () => log.mock.calls.map((c) => String(c[0])).join("\n"),
      err: () => error.mock.calls.map((c) => String(c[0])).join("\n"),
      restore: () => {
        log.mockRestore();
        error.mockRestore();
      },
    };
  }

  it("passes a gate that prints >1 MiB on both streams and keeps its score", () => {
    withRepo(["big-pass"], (ctx, tmp) => {
      const io = capture();
      try {
        expect(runCheckAll(ctx)).toBe(0);
        expect(io.out()).toMatch(/✓ big-pass/);
        expect(io.out()).toContain("big  6 MiB ok");
        expect(readdirSync(tmp)).toEqual([]);
      } finally {
        io.restore();
      }
    });
  }, 60_000);

  it("fails a >1 MiB gate with normalized signatures, its exit code and bounded output", () => {
    withRepo(["big-fail"], (ctx, tmp) => {
      const io = capture();
      try {
        expect(runCheckAll(ctx)).toBe(1);
        const err = io.err();
        expect(err).toContain("web:test:  FAIL  src/huge.test.ts > breaks");
        expect(err).toContain("@acme/ui:typecheck: src/a.ts(1,1): error TS2322: bad");
        expect(err).toContain("↳ exited with code 3");
        expect(err).not.toContain("\u001b");
        expect(err).not.toMatch(/ENOBUFS/);
        expect(err.length).toBeLessThan(10_000);
        expect(readdirSync(tmp)).toEqual([]);
      } finally {
        io.restore();
      }
    });
  }, 60_000);

  it("shows a failure printed after a carriage return following an overlong line", () => {
    withRepo(["long-progress"], (ctx) => {
      const io = capture();
      try {
        expect(runCheckAll(ctx)).toBe(1);
        expect(io.err()).toContain("  FAIL actual failure");
        expect(io.err()).not.toContain("xxxxxxxxxx");
      } finally {
        io.restore();
      }
    });
  });

  it("says how many scores were omitted rather than dropping them silently", () => {
    withRepo(["many-scores"], (ctx) => {
      const io = capture();
      try {
        expect(runCheckAll(ctx)).toBe(0);
        expect(io.out()).toContain("s99  99");
        expect(io.out()).toContain("… 1 more score line(s) from many-scores omitted");
      } finally {
        io.restore();
      }
    });
  });

  it.each([0, 1])(
    "fails a gate whose capture file is unreadable and keeps its real exit %i",
    (code) => {
      withRepo([`read-error-${code}`], (ctx, tmp) => {
        const io = capture();
        try {
          expect(runCheckAll(ctx)).toBe(1);
          expect(io.out()).toMatch(new RegExp(`✗ read-error-${code}`));
          expect(io.out()).not.toMatch(/gates passed/);
          expect(io.err()).toMatch(/could not read gate output: .*ENOENT/);
          expect(io.err()).toContain(`↳ exited with code ${code}`);
          expect(readdirSync(tmp)).toEqual([]);
        } finally {
          io.restore();
        }
      });
    },
  );

  it("reports a gate killed by a signal", () => {
    withRepo(["signal"], (ctx) => {
      const io = capture();
      try {
        expect(runCheckAll(ctx)).toBe(1);
        expect(io.err()).toContain("↳ terminated by signal SIGTERM");
      } finally {
        io.restore();
      }
    });
  }, 60_000);

  it("reports a spawn failure and still removes its temp directory", () => {
    withRepo(
      ["quiet-fail"],
      (ctx, tmp) => {
        const io = capture();
        try {
          expect(runCheckAll(ctx)).toBe(1);
          expect(io.err()).toMatch(/↳ spawn error: .*ENOENT/);
          expect(readdirSync(tmp)).toEqual([]);
        } finally {
          io.restore();
        }
      },
      "repo-gates-no-such-runner-binary run",
    );
  });

  it("still stops at the first failure with bail", () => {
    withRepo(["quiet-fail", "big-pass"], (ctx) => {
      const io = capture();
      try {
        expect(runCheckAll(ctx, { bail: true })).toBe(1);
        expect(io.out()).toMatch(/✗ quiet-fail/);
        expect(io.out()).not.toMatch(/big-pass/);
        expect(io.err()).toContain("↳ exited with code 1");
      } finally {
        io.restore();
      }
    });
  });

  it("reports the exit status in verbose mode without capturing output", () => {
    withRepo(["quiet-fail"], (ctx, tmp) => {
      const io = capture();
      try {
        expect(runCheckAll(ctx, { verbose: true })).toBe(1);
        expect(io.err()).toContain("↳ exited with code 1");
        expect(readdirSync(tmp)).toEqual([]);
      } finally {
        io.restore();
      }
    });
  });

  it("handles >1 MiB on both streams through runCheckAllAsync with concurrency > 1", async () => {
    const dir = mkdtempSync(join(tmpdir(), "repo-gates-big-async-"));
    const tmp = join(dir, "tmp");
    const prevTmp = process.env.TMPDIR;
    const io = capture();
    try {
      mkdirSync(tmp);
      writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: {} }));
      writeFileSync(join(dir, "gate.mjs"), GATE_SCRIPT);
      process.env.TMPDIR = tmp;
      const ctx = {
        repoRoot: dir,
        config: {
          ...DEFAULT_CONFIG,
          runner: `${process.execPath} ${join(dir, "gate.mjs")}`,
          gates: [
            { name: "big-pass", conditional: false },
            { name: "big-fail", conditional: false },
          ],
        },
      };
      expect(await runCheckAllAsync(ctx, { concurrency: 2 })).toBe(1);
      expect(io.out()).toMatch(/✓ big-pass/);
      expect(io.out()).toMatch(/✗ big-fail/);
      const err = io.err();
      expect(err).toContain("web:test:  FAIL  src/huge.test.ts > breaks");
      expect(err).toContain("@acme/ui:typecheck: src/a.ts(1,1): error TS2322: bad");
      expect(err).toContain("↳ exited with code 3");
      expect(err).not.toMatch(/ENOBUFS/);
      expect(readdirSync(tmp)).toEqual([]);
    } finally {
      io.restore();
      if (prevTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = prevTmp;
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("parseCheckAllArgs", () => {
  it("parses defaults with empty argv and env", () => {
    expect(parseCheckAllArgs([], {})).toEqual({
      options: { verbose: false, bail: false },
    });
  });

  it("parses --bail, --group, --only, --exclude, --concurrency / -j, and --", () => {
    const parsed = parseCheckAllArgs(
      [
        "--",
        "--bail",
        "--group",
        "policy,lint",
        "--group=test",
        "--only=lint,typecheck",
        "--exclude",
        "check:debt",
        "-j",
        "4",
      ],
      { CHECK_ALL_VERBOSE: "1", CHECK_ALL_CONCURRENCY: "2" },
    );
    expect(parsed.error).toBeUndefined();
    expect(parsed.options).toEqual({
      verbose: true,
      bail: true,
      groups: ["policy", "lint", "test"],
      only: ["lint", "typecheck"],
      exclude: ["check:debt"],
      concurrency: 4,
    });
  });

  it("reads CHECK_ALL_CONCURRENCY when CLI does not pass -j/--concurrency", () => {
    const parsed = parseCheckAllArgs([], { CHECK_ALL_CONCURRENCY: "3" });
    expect(parsed.error).toBeUndefined();
    expect(parsed.options.concurrency).toBe(3);
  });

  it.each([
    [["--unknown"], /unknown option/],
    [["--group"], /requires a value/],
    [["--group="], /requires a value/],
    [["--only", "--bail"], /requires a value/],
    [["--concurrency", "0"], />= 1/],
    [["--concurrency=1.5"], /positive integer/],
    [["-j", "abc"], /positive integer/],
  ])("rejects invalid argv %j", (argv, pattern) => {
    expect(parseCheckAllArgs(argv, {}).error).toMatch(pattern);
  });

  it("rejects invalid CHECK_ALL_CONCURRENCY", () => {
    expect(parseCheckAllArgs([], { CHECK_ALL_CONCURRENCY: "0" }).error).toMatch(/>= 1/);
  });
});

describe("selectGateSpecs", () => {
  const manifest: GateSpec[] = [
    { name: "check:size", conditional: false, group: "policy" },
    { name: "lint", conditional: false, group: "lint" },
    { name: "typecheck", conditional: false, group: "lint" },
    { name: "check:deps", conditional: true, group: "optional" },
    { name: "test", conditional: false, group: "test" },
  ];
  const resolved = manifest.filter((g) => !g.conditional);

  it("filters by group, only, and exclude while preserving manifest order", () => {
    const byGroup = selectGateSpecs(manifest, resolved, { groups: ["test", "policy"] });
    expect(byGroup.error).toBeUndefined();
    expect(byGroup.specs.map((g) => g.name)).toEqual(["check:size", "test"]);

    const excluded = selectGateSpecs(manifest, resolved, {
      groups: ["lint"],
      exclude: ["lint"],
    });
    expect(excluded.error).toBeUndefined();
    expect(excluded.specs.map((g) => g.name)).toEqual(["typecheck"]);

    // Excluding a conditional gate that wasn't resolved is allowed.
    const excludeCond = selectGateSpecs(manifest, resolved, { exclude: ["check:deps"] });
    expect(excludeCond.error).toBeUndefined();
    expect(excludeCond.specs.map((g) => g.name)).toEqual(["check:size", "lint", "typecheck", "test"]);
  });

  it("fails clearly on unknown group, unknown gate, skipped conditional --only, or empty result", () => {
    expect(selectGateSpecs(manifest, resolved, { groups: ["bogus"] }).error).toMatch(
      /unknown gate group\(s\): bogus/,
    );
    expect(selectGateSpecs(manifest, resolved, { groups: ["optional"] }).error).toMatch(
      /no gates resolved for group\(s\): optional/,
    );
    expect(selectGateSpecs(manifest, resolved, { only: ["nope"] }).error).toMatch(
      /unknown gate\(s\) in --only: nope/,
    );
    expect(selectGateSpecs(manifest, resolved, { only: ["check:deps"] }).error).toMatch(
      /conditional and not defined/,
    );
    expect(selectGateSpecs(manifest, resolved, { exclude: ["nope"] }).error).toMatch(
      /unknown gate\(s\) in --exclude: nope/,
    );
    expect(
      selectGateSpecs(manifest, resolved, { groups: ["policy"], exclude: ["check:size"] }).error,
    ).toMatch(/no gates selected/);
  });
});

describe("buildDependencyPlan", () => {
  it("keeps in-subset deps and ignores valid out-of-subset deps", () => {
    const all: GateSpec[] = [
      { name: "test", conditional: false, group: "test" },
      { name: "check:coverage", conditional: false, group: "coverage", dependsOn: ["test"] },
    ];
    const plan = buildDependencyPlan(all, [all[1]!]);
    expect(plan.error).toBeUndefined();
    expect(plan.deps.get("check:coverage")).toEqual([]);
  });

  it("rejects unknown dependencies", () => {
    const all: GateSpec[] = [
      { name: "a", conditional: false, dependsOn: ["missing"] },
    ];
    expect(buildDependencyPlan(all, all).error).toMatch(/depends on unknown gate "missing"/);
  });

  it("detects self-cycles and multi-node cycles", () => {
    const selfCycle: GateSpec[] = [{ name: "a", conditional: false, dependsOn: ["a"] }];
    expect(buildDependencyPlan(selfCycle, selfCycle).error).toMatch(/cyclic gate dependency: a -> a/);

    const cycle: GateSpec[] = [
      { name: "a", conditional: false, dependsOn: ["b"] },
      { name: "b", conditional: false, dependsOn: ["c"] },
      { name: "c", conditional: false, dependsOn: ["a"] },
    ];
    expect(buildDependencyPlan(cycle, cycle).error).toMatch(/cyclic gate dependency: a -> b -> c -> a/);
  });
});

describe("formatSkippedLine", () => {
  it("formats skipped gates aligned to width", () => {
    expect(formatSkippedLine("cov", ["test"], 8)).toBe("⊘ cov      (skipped: test failed)");
  });
});

describe("runCheckAllAsync concurrency, groups, and dependsOn", () => {
  const PARALLEL_GATE_SCRIPT = `
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const gate = process.argv[2];
const stateDir = process.env.TEST_STATE_DIR;
const logFile = join(stateDir, "events.log");
const record = (ev) => appendFileSync(logFile, ev + "\\n");

if (gate === "peer-a" || gate === "peer-b") {
  const other = gate === "peer-a" ? "peer-b" : "peer-a";
  writeFileSync(join(stateDir, gate + ".started"), "1");
  record("start:" + gate);
  const deadline = Date.now() + 3000;
  while (!existsSync(join(stateDir, other + ".started"))) {
    if (Date.now() > deadline) {
      console.error("FAIL timed out waiting for concurrent peer " + other);
      process.exit(1);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  record("end:" + gate);
  console.log("SCORE: " + gate + " — ok");
} else if (gate === "slow-pass") {
  record("start:" + gate);
  await new Promise((r) => setTimeout(r, 80));
  record("end:" + gate);
  console.log("SCORE: first — 1");
} else if (gate === "fast-pass") {
  record("start:" + gate);
  record("end:" + gate);
  console.log("SCORE: second — 2");
} else if (gate === "dep-child") {
  record("start:" + gate);
  record("end:" + gate);
} else if (gate === "dep-grandchild") {
  record("start:" + gate);
  record("end:" + gate);
} else if (gate === "fail-fast") {
  record("start:" + gate);
  console.error("FAIL boom");
  record("end:" + gate);
  process.exit(1);
} else if (gate === "slow-inflight") {
  record("start:" + gate);
  await new Promise((r) => setTimeout(r, 120));
  record("end:" + gate);
} else if (gate === "never-run") {
  record("start:" + gate);
}
`;

  function withParallelRepo(
    gates: GateSpec[],
    fn: (
      ctx: { repoRoot: string; config: typeof DEFAULT_CONFIG },
      stateDir: string,
      tmp: string,
    ) => Promise<void> | void,
  ): Promise<void> {
    const dir = mkdtempSync(join(tmpdir(), "repo-gates-par-"));
    const stateDir = join(dir, "state");
    const tmp = join(dir, "tmp");
    const prevTmp = process.env.TMPDIR;
    const prevState = process.env.TEST_STATE_DIR;
    mkdirSync(stateDir);
    mkdirSync(tmp);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: {} }));
    writeFileSync(join(dir, "gate.mjs"), PARALLEL_GATE_SCRIPT);
    process.env.TMPDIR = tmp;
    process.env.TEST_STATE_DIR = stateDir;
    const ctx = {
      repoRoot: dir,
      config: {
        ...DEFAULT_CONFIG,
        runner: `${process.execPath} ${join(dir, "gate.mjs")}`,
        gates,
      },
    };
    return Promise.resolve()
      .then(() => fn(ctx, stateDir, tmp))
      .finally(() => {
        if (prevTmp === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = prevTmp;
        if (prevState === undefined) delete process.env.TEST_STATE_DIR;
        else process.env.TEST_STATE_DIR = prevState;
        rmSync(dir, { recursive: true, force: true });
      });
  }

  function capture() {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    return {
      out: () => log.mock.calls.map((c) => String(c[0])).join("\n"),
      err: () => error.mock.calls.map((c) => String(c[0])).join("\n"),
      restore: () => {
        log.mockRestore();
        error.mockRestore();
      },
    };
  }

  it("runs independent gates concurrently when concurrency > 1", async () => {
    await withParallelRepo(
      [
        { name: "peer-a", conditional: false, group: "parallel" },
        { name: "peer-b", conditional: false, group: "parallel" },
      ],
      async (ctx, _stateDir, tmp) => {
        const io = capture();
        try {
          const code = await runCheckAllAsync(ctx, { concurrency: 2, groups: ["parallel"] });
          expect(code).toBe(0);
          expect(io.out()).toMatch(/2\/2 gates passed/);
          expect(readdirSync(tmp)).toEqual([]);
        } finally {
          io.restore();
        }
      },
    );
  });

  it("respects dependsOn ordering under concurrency and keeps manifest order in Scores", async () => {
    const { readFileSync } = await import("node:fs");
    await withParallelRepo(
      [
        { name: "slow-pass", conditional: false },
        { name: "fast-pass", conditional: false },
        { name: "dep-child", conditional: false, dependsOn: ["slow-pass"] },
      ],
      async (ctx, stateDir) => {
        const io = capture();
        try {
          const code = await runCheckAllAsync(ctx, { concurrency: 3 });
          expect(code).toBe(0);
          const events = readFileSync(join(stateDir, "events.log"), "utf8").trim().split("\n");
          expect(events.indexOf("end:slow-pass")).toBeLessThan(events.indexOf("start:dep-child"));
          const out = io.out();
          expect(out.indexOf("first   1")).toBeLessThan(out.indexOf("second  2"));
        } finally {
          io.restore();
        }
      },
    );
  });

  it("cascade-skips dependents when a prerequisite fails without bail", async () => {
    const { readFileSync } = await import("node:fs");
    await withParallelRepo(
      [
        { name: "fail-fast", conditional: false },
        { name: "dep-child", conditional: false, dependsOn: ["fail-fast"] },
        { name: "dep-grandchild", conditional: false, dependsOn: ["dep-child"] },
        { name: "fast-pass", conditional: false },
      ],
      async (ctx, stateDir) => {
        const io = capture();
        try {
          const code = await runCheckAllAsync(ctx, { concurrency: 2 });
          expect(code).toBe(1);
          const events = readFileSync(join(stateDir, "events.log"), "utf8").trim().split("\n");
          expect(events).toContain("start:fast-pass");
          expect(events).not.toContain("start:dep-child");
          expect(events).not.toContain("start:dep-grandchild");
          expect(io.out()).toContain("⊘ dep-child");
          expect(io.out()).toContain("⊘ dep-grandchild");
          expect(io.err()).toContain("2 skipped: dep-child, dep-grandchild");
        } finally {
          io.restore();
        }
      },
    );
  });

  it("stops scheduling queued gates on --bail while draining in-flight gates cleanly", async () => {
    const { readFileSync } = await import("node:fs");
    await withParallelRepo(
      [
        { name: "fail-fast", conditional: false },
        { name: "slow-inflight", conditional: false },
        { name: "never-run", conditional: false },
      ],
      async (ctx, stateDir, tmp) => {
        const io = capture();
        try {
          const code = await runCheckAllAsync(ctx, { concurrency: 2, bail: true });
          expect(code).toBe(1);
          const events = readFileSync(join(stateDir, "events.log"), "utf8").trim().split("\n");
          expect(events).toContain("end:slow-inflight");
          expect(events).not.toContain("start:never-run");
          expect(readdirSync(tmp)).toEqual([]);
        } finally {
          io.restore();
        }
      },
    );
  });

  it("forces concurrency=1 in verbose mode", async () => {
    await withParallelRepo([{ name: "fast-pass", conditional: false }], async (ctx) => {
      const io = capture();
      try {
        const code = await runCheckAllAsync(ctx, { concurrency: 4, verbose: true });
        expect(code).toBe(0);
        expect(io.out()).toContain("verbose mode forces concurrency=1");
      } finally {
        io.restore();
      }
    });
  });

  it("rejects concurrency > 1 in sync runCheckAll", async () => {
    await withParallelRepo([{ name: "fast-pass", conditional: false }], (ctx) => {
      const io = capture();
      try {
        expect(runCheckAll(ctx, { concurrency: 2 })).toBe(1);
        expect(io.err()).toContain("runCheckAllAsync");
      } finally {
        io.restore();
      }
    });
  });

  it("rejects duplicate gate names in the manifest before running", async () => {
    await withParallelRepo(
      [
        { name: "fast-pass", conditional: false },
        { name: "fast-pass", conditional: false },
      ],
      async (ctx) => {
        const io = capture();
        try {
          expect(runCheckAll(ctx)).toBe(1);
          expect(io.err()).toMatch(/duplicate gate name\(s\) in manifest: fast-pass/);
          expect(await runCheckAllAsync(ctx, { concurrency: 2 })).toBe(1);
        } finally {
          io.restore();
        }
      },
    );
  });
});
