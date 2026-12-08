#!/usr/bin/env node
/**
 * Verify the packed npm tarball before it is published (FORG-192).
 *
 * CI runs this after `check:all` has built dist and `pnpm pack` has written
 * exactly one .tgz into an owned directory. It:
 *   1. checks the tarball's manifest (name, version, exports, bin, files)
 *      against the checked-out package.json and its file list against the
 *      declared entry points;
 *   2. installs the tarball — not the source tree — into a private temporary
 *      consumer with its own npm cache and config, then imports every
 *      declared export and runs the installed `repo-gates` executable;
 *   3. drives the installed CLI's `check-all` through synthetic gates: more
 *      than 1 MiB per stream must pass, a FAIL after a >64 KiB carriage-return
 *      redraw must survive, and a capture file deleted by a child that exits 0
 *      must fail while reporting the true exit status, each with a private
 *      TMPDIR that must be empty afterwards;
 *   4. proves each assertion detects its old failure by running the same
 *      scenarios against mutants of the installed CLI bundle;
 *   5. writes provenance.json (checkout commit, PR head/base, tarball digest,
 *      runner) and the artifact name for upload.
 *
 * An export the table below does not know fails the run instead of going
 * untested. Usage:
 *   node scripts/verify-packed-package.mjs --pack-dir <dir> [--manifest package.json]
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const MiB = 1024 * 1024;
const CLI_TIMEOUT_MS = 120_000;

/** Every export the package may declare, with what a consumer must get from
 *  it. A declared export missing here fails the run (see reconcileExports). */
export const EXPORT_EXPECTATIONS = {
  ".": (m) => {
    expectFunction(m, "runCheckAll");
    expectFunction(m, "loadContext");
    expectFunction(m, "boundariesToEslintConfigs");
    expectObject(m, "DEFAULT_CONFIG");
    expectObject(m, "fileSizes");
    expectObject(m, "report");
  },
  "./config": (m) => {
    expectObject(m, "DEFAULT_CONFIG");
    expectFunction(m, "loadConfig");
    expectFunction(m, "mergeConfig");
    if (!Array.isArray(m.DEFAULT_CONFIG.gates) || m.DEFAULT_CONFIG.gates.length === 0) {
      throw new Error("DEFAULT_CONFIG.gates is empty");
    }
  },
  "./eslint-boundaries": (m) => {
    expectFunction(m, "boundariesToEslintConfigs");
    if (!Array.isArray(m.boundariesToEslintConfigs([]))) {
      throw new Error("boundariesToEslintConfigs([]) did not return an array");
    }
  },
  "./design-system": (m) => {
    expectObject(m, "designSystemRules");
    expectObject(m, "componentDefinitionRules");
  },
};

function expectFunction(m, name) {
  if (typeof m[name] !== "function") throw new Error(`missing function export ${name}`);
}
function expectObject(m, name) {
  if (m[name] === null || typeof m[name] !== "object") throw new Error(`missing object export ${name}`);
}

/** Declared exports and the expectation table must match exactly. */
export function reconcileExports(exportsField, table = EXPORT_EXPECTATIONS) {
  if (!exportsField || typeof exportsField !== "object") throw new Error("package.json has no exports map");
  const declared = Object.keys(exportsField);
  const unknown = declared.filter((k) => !(k in table));
  const missing = Object.keys(table).filter((k) => !declared.includes(k));
  if (unknown.length > 0) {
    throw new Error(`declared export(s) with no packed smoke test: ${unknown.join(", ")} — add them to EXPORT_EXPECTATIONS`);
  }
  if (missing.length > 0) throw new Error(`expected export(s) no longer declared: ${missing.join(", ")}`);
  return declared;
}

/** Package-relative files each export and bin entry points at. */
export function entryFiles(manifest) {
  const files = new Set();
  for (const [key, target] of Object.entries(manifest.exports ?? {})) {
    if (typeof target === "string") files.add(target);
    else if (target && typeof target === "object") {
      for (const value of Object.values(target)) {
        if (typeof value !== "string") throw new Error(`export ${key} has a nested condition; extend the smoke test`);
        files.add(value);
      }
    }
  }
  for (const target of Object.values(binMap(manifest))) files.add(target);
  for (const field of ["main", "types"]) if (manifest[field]) files.add(manifest[field]);
  return [...files].map((f) => f.replace(/^\.\//, ""));
}

export function binMap(manifest) {
  if (typeof manifest.bin === "string") return { [manifest.name.split("/").pop()]: manifest.bin };
  return manifest.bin ?? {};
}

/** The packed manifest must be the checked-out one. */
export function checkManifest(packed, source) {
  for (const field of ["name", "version", "exports", "bin", "files", "main", "types", "type", "dependencies"]) {
    if (JSON.stringify(packed[field]) !== JSON.stringify(source[field])) {
      throw new Error(`packed ${field} ${JSON.stringify(packed[field])} != source ${JSON.stringify(source[field])}`);
    }
  }
  if (!packed.version || !/^\d+\.\d+\.\d+/.test(packed.version)) throw new Error(`bad version ${packed.version}`);
  if (Object.keys(binMap(packed)).length === 0) throw new Error("package declares no bin");
}

const ALWAYS_PACKED = /^(package\.json|README(\.[^/]*)?|LICEN[CS]E(\.[^/]*)?|CHANGELOG(\.[^/]*)?)$/i;

/** Check the tarball file list (paths relative to `package/`). */
export function checkPackList(files, manifest) {
  const listed = new Set(files);
  const absent = entryFiles(manifest).filter((f) => !listed.has(f));
  if (absent.length > 0) throw new Error(`entry file(s) missing from tarball: ${absent.join(", ")}`);
  const allowed = (manifest.files ?? []).map((f) => f.replace(/\/$/, ""));
  const stray = files.filter(
    (f) => !ALWAYS_PACKED.test(f) && !allowed.some((a) => f === a || f.startsWith(`${a}/`)),
  );
  if (stray.length > 0) throw new Error(`unexpected file(s) in tarball: ${stray.join(", ")}`);
  const tests = files.filter((f) => /\.test\.|(^|\/)src\//.test(f));
  if (tests.length > 0) throw new Error(`source/test file(s) in tarball: ${tests.join(", ")}`);
  if (!listed.has("package.json")) throw new Error("tarball has no package.json");
}

/**
 * Replace the first match of `pattern` after the single occurrence of
 * `anchor`. Throws unless the anchor is unique and the pattern matches, so a
 * mutant that no longer applies fails visibly instead of testing nothing.
 */
export function mutateAfter(text, anchor, pattern, replacement) {
  const anchorRe = new RegExp(anchor.source, "g");
  const anchors = [...text.matchAll(anchorRe)];
  if (anchors.length !== 1) throw new Error(`mutant anchor ${anchor} matched ${anchors.length} times`);
  const from = anchors[0].index + anchors[0][0].length;
  const rest = text.slice(from);
  const m = pattern.exec(rest);
  if (!m) throw new Error(`mutant pattern ${pattern} not found after ${anchor}`);
  return text.slice(0, from) + rest.slice(0, m.index) + rest.slice(m.index).replace(pattern, replacement);
}

const CAPTURE_ANCHOR = /"repo-gates-check-all-"/;

/** Mutants that reintroduce each old failure into the installed CLI bundle.
 *  `detects` names the scenario assertion that must catch it. */
export const MUTANTS = [
  {
    name: "pipe-capture",
    why: "capture through spawnSync pipes with the default 1 MiB maxBuffer (ENOBUFS)",
    scenario: "big-pass",
    detects: "exit-0",
    apply: (t) => mutateAfter(t, CAPTURE_ANCHOR, /stdio: \["ignore", (\w+), \1\]/, 'stdio: "pipe"'),
  },
  {
    name: "keep-capture-dir",
    why: "never remove the private capture directory",
    scenario: "big-pass",
    detects: "tmpdir-clean",
    apply: (t) => mutateAfter(t, CAPTURE_ANCHOR, /rmSync\d*\(\w+, \{ recursive: true, force: true \}\);/, ";"),
  },
  {
    name: "sticky-truncation",
    why: "a carriage return does not reset an overlong segment's truncation",
    scenario: "long-progress",
    detects: "fail-signature",
    apply: (t) => mutateAfter(t, /endSegment\(\)(?::\s*\w+)?\s*\{/, /this\.segmentTruncated = false;/, ";"),
  },
  {
    name: "read-error-passes",
    why: "an unreadable capture file does not fail a gate that exited 0",
    scenario: "read-error-0",
    detects: "exit-1",
    apply: (t) =>
      mutateAfter(
        mutateAfter(t, /could not read gate output: /, /(\w+) \?\?= "exited with code 0";/, ";"),
        /function result\(/,
        /ok: (\w+) === null && \w+\.readError === null/,
        "ok: $1 === null",
      ),
  },
  {
    name: "read-error-hides-status",
    why: "an unreadable capture file hides the gate's real exit status",
    scenario: "read-error-0",
    detects: "true-exit-status",
    apply: (t) => mutateAfter(t, /could not read gate output: /, /(\w+) \?\?= "exited with code 0";/, ";"),
  },
];

/** Synthetic gates run by the installed CLI (its argv[2] is the gate name). */
const GATE_SCRIPT = `
import { readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const gate = process.argv[2];
const line = "y".repeat(1023) + "\\n";
function flood(stream, bytes) {
  let written = 0;
  const chunk = line.repeat(64);
  while (written < bytes) { stream.write(chunk); written += chunk.length; }
  return written;
}
if (gate === "big-pass") {
  const out = flood(process.stdout, ${Math.round(1.5 * MiB)});
  const err = flood(process.stderr, ${Math.round(1.5 * MiB)});
  process.stdout.write("SCORE: packed — ok\\n");
  writeFileSync(join(process.cwd(), "bytes.json"), JSON.stringify({ stdout: out, stderr: err }));
} else if (gate === "long-progress") {
  for (let i = 0; i < 70; i++) process.stdout.write("x".repeat(1000));
  process.stdout.write("\\rFAIL actual failure\\n");
  process.exitCode = 1;
} else if (gate.startsWith("read-error-")) {
  const tmp = process.env.TMPDIR;
  const own = readdirSync(tmp).filter((d) => d.startsWith("repo-gates-check-all-"));
  if (own.length !== 1) { console.error("expected one capture dir, found " + own.length); process.exit(97); }
  unlinkSync(join(tmp, own[0], "output.log"));
  process.exitCode = Number(gate.slice("read-error-".length));
} else {
  console.error("unknown gate " + gate);
  process.exitCode = 98;
}
`;

/** Assertions per scenario: id → check(result) returning true when it holds. */
export const SCENARIOS = {
  "big-pass": {
    "exit-0": (r) => r.status === 0,
    "pass-line": (r) => /✓ big-pass/.test(r.stdout),
    "tally": (r) => r.stdout.includes("1/1 gates passed"),
    "score": (r) => /packed\s+ok/.test(r.stdout),
    "no-enobufs": (r) => !/ENOBUFS/.test(r.stdout + r.stderr),
    "over-1-mib-per-stream": (r) => r.bytes !== null && r.bytes.stdout > MiB && r.bytes.stderr > MiB,
    "tmpdir-clean": (r) => r.tmpLeft.length === 0,
  },
  "long-progress": {
    "exit-1": (r) => r.status === 1,
    "fail-line": (r) => /✗ long-progress/.test(r.stdout),
    "fail-signature": (r) => r.stderr.includes("  FAIL actual failure"),
    "true-exit-status": (r) => r.stderr.includes("↳ exited with code 1"),
    "tmpdir-clean": (r) => r.tmpLeft.length === 0,
  },
  ...Object.fromEntries(
    [0, 3].map((code) => [
      `read-error-${code}`,
      {
        "exit-1": (r) => r.status === 1,
        "fail-line": (r) => new RegExp(`✗ read-error-${code}`).test(r.stdout),
        "no-tally": (r) => !/gates passed/.test(r.stdout),
        "read-error-reported": (r) => /could not read gate output: .*ENOENT/.test(r.stderr),
        "true-exit-status": (r) => r.stderr.includes(`↳ exited with code ${code}`),
        "tmpdir-clean": (r) => r.tmpLeft.length === 0,
      },
    ]),
  ),
};

/** Assertion ids that fail for a result. */
export function failedAssertions(scenario, result) {
  return Object.entries(SCENARIOS[scenario])
    .filter(([, check]) => !check(result))
    .map(([id]) => id);
}

function log(line) {
  console.log(line);
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * MiB, timeout: CLI_TIMEOUT_MS, ...opts });
  if (r.error) throw new Error(`${cmd} ${args.join(" ")}: ${r.error.message}`);
  return r;
}

function runOk(cmd, args, opts) {
  const r = run(cmd, args, opts);
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} exited ${r.status}\n${r.stdout}\n${r.stderr}`);
  return r;
}

/** Environment without anything that could substitute host packages. */
function cleanEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(npm_|NODE_PATH$|NODE_OPTIONS$|PNPM_|COREPACK_)/i.test(k)) continue;
    env[k] = v;
  }
  return { ...env, ...extra };
}

function sha(file, algo) {
  return createHash(algo).update(readFileSync(file)).digest(algo === "sha512" ? "base64" : "hex");
}

function git(args) {
  return runOk("git", args).stdout.trim();
}

function parseArgs(argv) {
  const out = { manifest: "package.json", packDir: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--pack-dir") out.packDir = argv[++i];
    else if (argv[i] === "--manifest") out.manifest = argv[++i];
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (!out.packDir) throw new Error("--pack-dir is required");
  return out;
}

function findTarball(packDir) {
  const tgz = readdirSync(packDir).filter((f) => f.endsWith(".tgz"));
  if (tgz.length !== 1) throw new Error(`expected exactly one .tgz in ${packDir}, found ${tgz.length}`);
  return resolve(packDir, tgz[0]);
}

function inspectTarball(tarball, source, root) {
  const listing = runOk("tar", ["-tzf", tarball]).stdout.split("\n").filter(Boolean);
  const outside = listing.filter((f) => !f.startsWith("package/"));
  if (outside.length > 0) throw new Error(`tarball entries outside package/: ${outside.join(", ")}`);
  const files = listing.map((f) => f.slice("package/".length)).filter((f) => f && !f.endsWith("/"));
  const extract = join(root, "extract");
  mkdirSync(extract);
  runOk("tar", ["-xzf", tarball, "-C", extract, "package/package.json"]);
  const packed = JSON.parse(readFileSync(join(extract, "package/package.json"), "utf8"));
  checkManifest(packed, source);
  checkPackList(files, packed);
  log(`PASS manifest ${packed.name}@${packed.version} matches the checked-out package.json`);
  log(`PASS tarball holds ${files.length} files; every export/bin entry present; no src or tests`);
  for (const f of files.sort()) log(`  file ${f}`);
  return { packed, files };
}

function installConsumer(tarball, root) {
  const consumer = join(root, "consumer");
  mkdirSync(consumer);
  writeFileSync(
    join(consumer, "package.json"),
    JSON.stringify({ name: "packed-smoke-consumer", private: true, type: "module" }, null, 2),
  );
  const userconfig = join(root, "npmrc");
  writeFileSync(userconfig, "");
  // npm writes caches (e.g. node-compile-cache) under TMPDIR; keep them in the owned root.
  const npmTmp = join(root, "npm-tmp");
  mkdirSync(npmTmp);
  runOk(
    "npm",
    [
      "install",
      "--no-audit",
      "--no-fund",
      "--ignore-scripts",
      "--no-package-lock",
      "--prefer-online",
      `--cache=${join(root, "npm-cache")}`,
      `--userconfig=${userconfig}`,
      tarball,
    ],
    { cwd: consumer, env: cleanEnv({ TMPDIR: npmTmp }) },
  );
  return consumer;
}

async function verifyInstalled(root, consumer, packed, files) {
  const binTmp = join(root, "bin-tmp");
  mkdirSync(binTmp);
  const installed = join(consumer, "node_modules", ...packed.name.split("/"));
  if (lstatSync(installed).isSymbolicLink()) throw new Error(`${installed} is a symlink, not an installed copy`);
  const installedManifest = JSON.parse(readFileSync(join(installed, "package.json"), "utf8"));
  if (installedManifest.version !== packed.version || installedManifest.name !== packed.name) {
    throw new Error(`installed ${installedManifest.name}@${installedManifest.version} is not the packed package`);
  }
  const missing = files.filter((f) => !existsSync(join(installed, f)));
  if (missing.length > 0) throw new Error(`installed copy lacks packed file(s): ${missing.join(", ")}`);
  log(`PASS installed from tarball into ${relative(consumer, installed)} (real directory, ${files.length} files)`);

  const declared = reconcileExports(packed.exports);
  const req = createRequire(join(consumer, "package.json"));
  const realInstalled = realpathSync(installed) + sep;
  for (const key of declared) {
    const spec = key === "." ? packed.name : `${packed.name}/${key.slice(2)}`;
    const resolved = realpathSync(req.resolve(spec));
    if (!resolved.startsWith(realInstalled)) throw new Error(`${spec} resolved outside the installed copy: ${resolved}`);
    const types = packed.exports[key].types;
    if (types && !existsSync(join(installed, types))) throw new Error(`${spec} types ${types} missing`);
    const mod = await import(pathToFileURL(resolved).href);
    EXPORT_EXPECTATIONS[key](mod);
    log(`PASS import ${spec} → ${relative(installed, resolved)} (${Object.keys(mod).length} exports)`);
  }

  for (const binName of Object.keys(binMap(packed))) {
    const bin = join(consumer, "node_modules", ".bin", binName);
    const target = realpathSync(bin);
    if (!target.startsWith(realInstalled)) throw new Error(`bin ${binName} points outside the installed copy`);
    if (!readFileSync(target, "utf8").startsWith("#!/usr/bin/env node")) throw new Error(`bin ${binName} has no node shebang`);
    if ((statSync(target).mode & 0o111) === 0) throw new Error(`bin ${binName} is not executable`);
    const help = run(bin, ["--help"], { cwd: consumer, env: cleanEnv({ TMPDIR: binTmp }) });
    if (help.status !== 0 || !help.stdout.startsWith(`${binName} — `)) {
      throw new Error(`${binName} --help failed (${help.status}): ${help.stdout}${help.stderr}`);
    }
    const bare = run(bin, [], { cwd: consumer, env: cleanEnv({ TMPDIR: binTmp }) });
    if (bare.status !== 1 || !bare.stdout.includes("Usage:")) throw new Error(`${binName} without a command did not print usage and exit 1`);
    log(`PASS executable ${binName} --help (exit 0) and bare usage (exit 1) via node_modules/.bin`);
  }
  return installed;
}

/** Run one scenario through a CLI script with a private TMPDIR. */
function runScenario(root, cliScript, scenario, label) {
  const repo = mkdtempSync(join(root, `repo-${label}-`));
  const tmp = join(repo, "private-tmp");
  mkdirSync(tmp);
  writeFileSync(join(repo, "gate.mjs"), GATE_SCRIPT);
  writeFileSync(join(repo, "package.json"), JSON.stringify({ private: true, scripts: {} }));
  const runner = `${process.execPath} ${join(repo, "gate.mjs")}`;
  if (/\s/.test(process.execPath) || /\s/.test(repo)) throw new Error(`runner path has whitespace: ${runner}`);
  writeFileSync(
    join(repo, "repo-gates.config.json"),
    JSON.stringify({ runner, gates: [{ name: scenario, conditional: false }] }),
  );
  const r = run(process.execPath, [cliScript, "check-all"], { cwd: repo, env: cleanEnv({ TMPDIR: tmp }) });
  const bytesFile = join(repo, "bytes.json");
  const result = {
    status: r.status,
    signal: r.signal,
    stdout: r.stdout,
    stderr: r.stderr,
    bytes: existsSync(bytesFile) ? JSON.parse(readFileSync(bytesFile, "utf8")) : null,
    tmpLeft: readdirSync(tmp),
  };
  rmSync(repo, { recursive: true, force: true });
  return result;
}

function describeResult(r) {
  const tail = (s) => s.trimEnd().split("\n").slice(-12).map((l) => `    | ${l.slice(0, 200)}`).join("\n");
  return `  exit ${r.status}${r.signal ? ` signal ${r.signal}` : ""}; bytes ${JSON.stringify(r.bytes)}; tmp left ${JSON.stringify(r.tmpLeft)}\n  stdout:\n${tail(r.stdout)}\n  stderr:\n${tail(r.stderr)}`;
}

function verifyCli(root, installed, packed) {
  const binName = Object.keys(binMap(packed))[0];
  const cli = join(installed, binMap(packed)[binName]);
  for (const scenario of Object.keys(SCENARIOS)) {
    const r = runScenario(root, cli, scenario, scenario);
    const failed = failedAssertions(scenario, r);
    if (failed.length > 0) throw new Error(`packed CLI scenario ${scenario} failed: ${failed.join(", ")}\n${describeResult(r)}`);
    const extra = r.bytes ? ` (stdout ${r.bytes.stdout} B, stderr ${r.bytes.stderr} B)` : "";
    log(`PASS check-all ${scenario}${extra}: ${Object.keys(SCENARIOS[scenario]).join(", ")}`);
  }

  const original = readFileSync(cli, "utf8");
  for (const mutant of MUTANTS) {
    const mutantCli = join(dirname(cli), `mutant-${mutant.name}.js`);
    writeFileSync(mutantCli, mutant.apply(original));
    let r;
    try {
      r = runScenario(root, mutantCli, mutant.scenario, `mutant-${mutant.name}`);
    } finally {
      rmSync(mutantCli, { force: true });
    }
    const failed = failedAssertions(mutant.scenario, r);
    if (!failed.includes(mutant.detects)) {
      throw new Error(
        `negative control ${mutant.name} (${mutant.why}) was not detected by ${mutant.scenario}/${mutant.detects}; failed: [${failed.join(", ")}]\n${describeResult(r)}`,
      );
    }
    log(`PASS control ${mutant.name}: ${mutant.why} → ${mutant.scenario} fails [${failed.join(", ")}]`);
  }
}

/** Static negative controls for the manifest and export checks. */
function verifyStaticControls(packed, files) {
  const controls = [
    ["unknown export", () => reconcileExports({ ...packed.exports, "./future": "./dist/future.js" })],
    ["dropped export", () => reconcileExports(Object.fromEntries(Object.entries(packed.exports).slice(1)))],
    ["missing entry file", () => checkPackList(files.filter((f) => f !== entryFiles(packed)[0]), packed)],
    ["stray source file", () => checkPackList([...files, "src/index.ts"], packed)],
    ["version mismatch", () => checkManifest(packed, { ...packed, version: `${packed.version}-other` })],
  ];
  for (const [name, fn] of controls) {
    let threw = false;
    try {
      fn();
    } catch {
      threw = true;
    }
    if (!threw) throw new Error(`static negative control '${name}' was not detected`);
    log(`PASS control ${name}: rejected`);
  }
}

function provenance(tarball, packed) {
  const checkout = git(["rev-parse", "HEAD"]);
  // Read parents from the commit object: a shallow checkout has no parent history.
  const parents = git(["cat-file", "-p", "HEAD"])
    .split("\n")
    .filter((l) => l.startsWith("parent "))
    .map((l) => l.slice("parent ".length));
  const prHead = process.env.PR_HEAD_SHA || null;
  const prBase = process.env.PR_BASE_SHA || null;
  if (prHead && parents.length === 2 && parents[1] !== prHead) {
    throw new Error(`checkout ${checkout} is a merge whose second parent ${parents[1]} is not the PR head ${prHead}`);
  }
  if (prHead && parents.length !== 2 && checkout !== prHead) {
    throw new Error(`checkout ${checkout} is neither the PR head ${prHead} nor its test merge`);
  }
  const record = {
    package: packed.name,
    version: packed.version,
    tarball: tarball.split(sep).pop(),
    sha256: sha(tarball, "sha256"),
    integrity: `sha512-${sha(tarball, "sha512")}`,
    checkoutCommit: checkout,
    checkoutParents: parents,
    checkoutIsPrMergeCommit: Boolean(prHead) && checkout !== prHead,
    prHeadSha: prHead,
    prBaseSha: prBase,
    event: process.env.GITHUB_EVENT_NAME ?? null,
    ref: process.env.GITHUB_REF ?? null,
    repository: process.env.GITHUB_REPOSITORY ?? null,
    runId: process.env.GITHUB_RUN_ID ?? null,
    runAttempt: process.env.GITHUB_RUN_ATTEMPT ?? null,
    runner: process.env.RUNNER_NAME ?? null,
    runnerOs: process.env.RUNNER_OS ?? null,
    runnerArch: process.env.RUNNER_ARCH ?? null,
    node: process.version,
    note: "Built by CI before publication. The release workflow rebuilds before publishing; this tarball is not claimed byte-identical to the published one.",
  };
  const shortName = packed.name.replace(/^@/, "").replace(/\//g, "-");
  const name = [
    `${shortName}-${packed.version}`,
    prHead ? `head-${prHead}` : null,
    `checkout-${checkout}`,
  ]
    .filter(Boolean)
    .join("-");
  return { record, name };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const source = JSON.parse(readFileSync(args.manifest, "utf8"));
  const tarball = findTarball(args.packDir);
  log(`Verifying ${tarball} for ${source.name}@${source.version}`);
  const root = mkdtempSync(join(tmpdir(), "repo-gates-packed-smoke-"));
  try {
    const { packed, files } = inspectTarball(tarball, source, root);
    verifyStaticControls(packed, files);
    const consumer = installConsumer(tarball, root);
    const installed = await verifyInstalled(root, consumer, packed, files);
    verifyCli(root, installed, packed);
    const { record, name } = provenance(tarball, packed);
    writeFileSync(join(args.packDir, "provenance.json"), `${JSON.stringify(record, null, 2)}\n`);
    log(`PASS provenance ${JSON.stringify(record)}`);
    log(`ARTIFACT ${name}`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `artifact-name=${name}\n`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  if (existsSync(root)) throw new Error(`could not remove ${root}`);
  log(`PASS private smoke directory removed`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`FAIL ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}

export { GATE_SCRIPT };
