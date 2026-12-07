import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  OutputDigest,
  digestFile,
  digestText,
  isFailureSignature,
  normalizeLine,
  stripAnsi,
  stripTaskPrefix,
} from "./output-digest.ts";

const ESC = "\u001b";

describe("normalization", () => {
  it("strips CSI colours and OSC hyperlinks", () => {
    expect(stripAnsi(`${ESC}[31m${ESC}[1mFAIL${ESC}[22m${ESC}[39m x`)).toBe("FAIL x");
    expect(stripAnsi(`${ESC}]8;;https://x${ESC}\\link${ESC}]8;;${ESC}\\`)).toBe("link");
  });

  it("keeps the final carriage-return redraw and drops CRLF", () => {
    expect(normalizeLine("10%\r50%\r✖ 2 problems\r")).toBe("✖ 2 problems");
  });

  it("removes scoped and unscoped turbo task prefixes", () => {
    expect(stripTaskPrefix("@acme/ui:check:types: error: boom")).toBe("error: boom");
    expect(stripTaskPrefix("web:test:  FAIL  src/a.test.ts")).toBe("FAIL  src/a.test.ts");
  });

  it("matches anchored signatures behind a turbo prefix but not plain noise", () => {
    expect(isFailureSignature("web:test:  FAIL  src/a.test.ts")).toBe(true);
    expect(isFailureSignature("@acme/ui:lint: ✖ 3 problems")).toBe(true);
    expect(isFailureSignature("api:build: Error: Cannot find module 'x'")).toBe(true);
    expect(isFailureSignature("src/a.ts:1:2: error no-unused-vars")).toBe(true);
    expect(isFailureSignature("web:build: compiled successfully")).toBe(false);
  });
});

describe("OutputDigest", () => {
  it("bounds signatures, tail and line length while counting every match", () => {
    const lines = Array.from({ length: 500 }, (_, i) => `FAIL test ${i}`);
    const out = digestText(lines.join("\n"), { signatures: 3, tail: 2 });
    expect(out.signatures).toEqual(["FAIL test 0", "FAIL test 1", "FAIL test 2"]);
    expect(out.signatureCount).toBe(500);
    expect(out.tail).toEqual(["FAIL test 498", "FAIL test 499"]);
  });

  it("truncates a multi-MiB line with no newline instead of buffering it", () => {
    const digest = new OutputDigest({ lineChars: 100 });
    const chunk = "x".repeat(64 * 1024);
    for (let i = 0; i < 80; i++) digest.write(chunk); // 5 MiB, one line
    digest.write("\nError: after the long line\n");
    const out = digest.finish();
    expect(out.tail[0]).toHaveLength(101);
    expect(out.tail[0]?.endsWith("…")).toBe(true);
    expect(out.signatures).toEqual(["Error: after the long line"]);
    expect(out.bytes).toBe(80 * chunk.length + 28);
  });

  it("keeps a failure written after a carriage return that follows an overlong line", () => {
    const digest = new OutputDigest({ lineChars: 2000 });
    digest.write("x".repeat(9000));
    digest.write("\rFAIL actual failure\n");
    const out = digest.finish();
    expect(out.signatures).toEqual(["FAIL actual failure"]);
    expect(out.tail).toEqual(["FAIL actual failure"]);
  });

  it("keeps the last non-empty redraw when the line ends with a carriage return", () => {
    const digest = new OutputDigest({ lineChars: 100 });
    for (let i = 0; i < 50; i++) digest.write(`${"p".repeat(1000)}\r`);
    digest.write("\u001b[31m✖ 2 problems\u001b[39m\r");
    digest.write("\u001b[0m\r\n");
    expect(digest.finish().signatures).toEqual(["✖ 2 problems"]);
  });

  it("keeps the truncated redraw when nothing follows it", () => {
    const out = digestText(`${"y".repeat(5000)}\r   \nnext`, { lineChars: 10 });
    expect(out.tail).toEqual(["yyyyyyyyyy…", "next"]);
  });

  it("counts SCORE lines beyond the kept limit instead of dropping them silently", () => {
    const lines = Array.from({ length: 101 }, (_, i) => `SCORE: s${i} — ${i}`);
    const out = digestText(lines.join("\n"));
    expect(out.scores).toHaveLength(100);
    expect(out.scoreCount).toBe(101);
  });

  it("decodes multi-byte characters split across chunks", () => {
    const digest = new OutputDigest();
    const bytes = Buffer.from("✖ broken\n");
    digest.write(bytes.subarray(0, 1));
    digest.write(bytes.subarray(1));
    expect(digest.finish().signatures).toEqual(["✖ broken"]);
  });

  it("collects prefixed SCORE lines", () => {
    expect(digestText("pkg:coverage: SCORE: coverage — 90%\nSCORE: \n").scores).toEqual([
      "coverage — 90%",
    ]);
  });

  it("digests a file in chunks", () => {
    const dir = mkdtempSync(join(tmpdir(), "repo-gates-digest-"));
    try {
      const file = join(dir, "log");
      writeFileSync(file, `${"noise\n".repeat(400_000)}error TS2322: bad\n`);
      const out = digestFile(file);
      expect(out.signatures).toEqual(["error TS2322: bad"]);
      expect(out.bytes).toBeGreaterThan(2 * 1024 * 1024);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
