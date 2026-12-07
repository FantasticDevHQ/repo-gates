import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG, type GateSpec } from "./config.ts";
import {
  describeExit,
  extractFailureSignatures,
  extractScores,
  formatGateLine,
  formatScoresBlock,
  resolveGates,
  runCheckAll,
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
});
