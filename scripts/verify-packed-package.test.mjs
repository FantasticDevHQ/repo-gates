import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  EXPORT_EXPECTATIONS,
  MUTANTS,
  SCENARIOS,
  checkManifest,
  checkPackList,
  entryFiles,
  failedAssertions,
  mutateAfter,
  reconcileExports,
} from "./verify-packed-package.mjs";

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const packedFiles = [
  "package.json",
  "README.md",
  "LICENSE",
  "setup.md",
  ...entryFiles(manifest).filter((f) => f.startsWith("dist/")),
];

test("every currently declared export has a smoke expectation", () => {
  assert.deepEqual(reconcileExports(manifest.exports), [".", "./config", "./eslint-boundaries", "./design-system"]);
  assert.deepEqual(Object.keys(EXPORT_EXPECTATIONS).sort(), Object.keys(manifest.exports).sort());
});

test("an unknown future export fails instead of going untested", () => {
  assert.throws(() => reconcileExports({ ...manifest.exports, "./future": "./dist/future.js" }), /no packed smoke test: \.\/future/);
});

test("a dropped export fails", () => {
  const { "./config": _dropped, ...rest } = manifest.exports;
  assert.throws(() => reconcileExports(rest), /no longer declared: \.\/config/);
});

test("entry files cover every export target and the bin", () => {
  const files = entryFiles(manifest);
  for (const target of Object.values(manifest.exports)) {
    for (const f of Object.values(target)) assert.ok(files.includes(f.replace(/^\.\//, "")), f);
  }
  assert.ok(files.includes(manifest.bin["repo-gates"]));
});

test("the packed manifest must match the source manifest, version read from it", () => {
  assert.doesNotThrow(() => checkManifest(structuredClone(manifest), manifest));
  assert.throws(() => checkManifest({ ...manifest, version: "9.9.9" }, manifest), /packed version/);
  assert.throws(() => checkManifest({ ...manifest, name: "other" }, manifest), /packed name/);
  assert.throws(() => checkManifest({ ...manifest, bin: {} }, manifest), /packed bin/);
});

test("the pack list must hold every entry file and nothing outside files", () => {
  assert.doesNotThrow(() => checkPackList(packedFiles, manifest));
  assert.throws(() => checkPackList(packedFiles.filter((f) => f !== "dist/config.js"), manifest), /missing from tarball: dist\/config\.js/);
  assert.throws(() => checkPackList([...packedFiles, "src/index.ts"], manifest), /unexpected file/);
  assert.throws(() => checkPackList([...packedFiles, "dist/x.test.js"], manifest), /source\/test file/);
});

test("mutateAfter refuses ambiguous anchors and missing patterns", () => {
  assert.equal(mutateAfter("a X b X", /a/, /X/, "Y"), "a Y b X");
  assert.throws(() => mutateAfter("a a X", /a/, /X/, "Y"), /matched 2 times/);
  assert.throws(() => mutateAfter("a b", /a/, /X/, "Y"), /not found/);
});

test("every mutant applies once to the check-all source and changes it", () => {
  // The CLI bundle preserves this source text; the packed run applies the
  // same mutants to the real bundle and fails if one no longer matches.
  const source = ["../src/check-all.ts", "../src/lib/output-digest.ts"]
    .map((p) => readFileSync(new URL(p, import.meta.url), "utf8"))
    .join("\n");
  for (const mutant of MUTANTS) {
    const mutated = mutant.apply(source);
    assert.notEqual(mutated, source, mutant.name);
    assert.ok(SCENARIOS[mutant.scenario][mutant.detects], `${mutant.name} targets a real assertion`);
  }
});

const ok = { signal: null, bytes: null, tmpLeft: [] };

test("scenario assertions accept the fixed behaviour", () => {
  assert.deepEqual(
    failedAssertions("big-pass", {
      ...ok,
      status: 0,
      stdout: "✓ big-pass (1.0s)\n\n1/1 gates passed (1.0s)\n\nScores:\n  packed  ok",
      stderr: "",
      bytes: { stdout: 1_600_000, stderr: 1_600_000 },
    }),
    [],
  );
  assert.deepEqual(
    failedAssertions("read-error-0", {
      ...ok,
      status: 1,
      stdout: "✗ read-error-0 (0.1s)",
      stderr: "  could not read gate output: ENOENT: no such file\n  ↳ exited with code 0",
    }),
    [],
  );
});

test("scenario assertions reject each old failure", () => {
  assert.ok(
    failedAssertions("big-pass", {
      ...ok,
      status: 1,
      stdout: "✗ big-pass",
      stderr: "↳ spawn error: spawnSync node ENOBUFS",
      bytes: { stdout: 1_600_000, stderr: 1_600_000 },
    }).includes("exit-0"),
  );
  assert.ok(failedAssertions("big-pass", { ...ok, status: 0, stdout: "", stderr: "", bytes: { stdout: 10, stderr: 10 } }).includes("over-1-mib-per-stream"));
  assert.ok(failedAssertions("big-pass", { ...ok, status: 0, stdout: "", stderr: "", tmpLeft: ["repo-gates-check-all-x"] }).includes("tmpdir-clean"));
  assert.ok(failedAssertions("long-progress", { ...ok, status: 1, stdout: "✗ long-progress", stderr: "  xxxx…" }).includes("fail-signature"));
  assert.ok(failedAssertions("read-error-0", { ...ok, status: 0, stdout: "1/1 gates passed", stderr: "" }).includes("exit-1"));
  assert.ok(
    failedAssertions("read-error-0", { ...ok, status: 1, stdout: "✗ read-error-0", stderr: "could not read gate output: ENOENT" }).includes(
      "true-exit-status",
    ),
  );
});
