/**
 * Bounded, streaming digest of a gate's combined output.
 *
 * check:all must never hold a gate's whole log in memory: a passing gate can
 * print many MiB (turbo fan-out, verbose test reporters). The digest reads the
 * output incrementally and keeps only what the quiet summary needs — the first
 * matching failure signatures, `SCORE:` lines and a rolling tail of the last
 * non-empty lines — each with a bounded length.
 *
 * Lines are normalized before matching: ANSI escape sequences, carriage-return
 * progress redraws and turbo-style `<package>:<task>: ` prefixes would
 * otherwise hide anchored signatures such as `FAIL`, `✖` or `error:`.
 */

import { closeSync, openSync, readSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";

const SIGNATURE_RE =
  /error TS\d+|: error |^error:|^✗ |^✖|^× |^FAIL\b|^Error: |\bAssertionError\b|\bbelow floor\b|\berror\b.*\bbudget\b|exceeds? .*budget|\[error\]|Code style issues/i;

// CSI (colours, cursor moves), OSC (hyperlinks, titles) and two-byte escapes.
const ANSI_RE = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

// turbo prefixes every task line with `<package>:<task>: `, where the package
// may be scoped (`@acme/ui`) and the task may contain colons (`check:types`).
const TASK_PREFIX_RE = /^(?:@[\w.-]+\/)?[\w.-]+:[\w:.-]+: /;

const SCORE_PREFIX = "SCORE:";
const BREAK_RE = /[\r\n]/g;

export type DigestLimits = {
  /** Matching failure-signature lines kept (the first N). */
  signatures: number;
  /** Non-empty lines kept in the rolling tail (the last N). */
  tail: number;
  /** `SCORE:` lines kept (the first N). */
  scores: number;
  /** Characters kept per line; longer lines are truncated with `…`. */
  lineChars: number;
};

export const DEFAULT_DIGEST_LIMITS: DigestLimits = {
  signatures: 50,
  tail: 25,
  scores: 100,
  lineChars: 2000,
};

export type DigestResult = {
  /** The first matching signature lines, normalized for display. */
  signatures: string[];
  /** How many lines matched in total (may exceed `signatures.length`). */
  signatureCount: number;
  /** The first `SCORE:` payloads with the prefix removed. */
  scores: string[];
  /** How many `SCORE:` lines there were in total (may exceed `scores.length`). */
  scoreCount: number;
  /** The last non-empty lines, normalized for display. */
  tail: string[];
  /** Bytes of output read. */
  bytes: number;
};

/** Remove ANSI escape sequences. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

/**
 * Normalize one raw output line for display: strip ANSI, keep only the final
 * carriage-return redraw, and drop trailing whitespace.
 */
export function normalizeLine(raw: string): string {
  const clean = stripAnsi(raw);
  const segments = clean.split("\r").filter((s) => s.trim() !== "");
  return (segments.at(-1) ?? "").trimEnd();
}

/** The line with any turbo-style `<package>:<task>: ` prefix removed. */
export function stripTaskPrefix(line: string): string {
  return line.trim().replace(TASK_PREFIX_RE, "").trim();
}

/** Does a normalized line look like a failure signature? Tests the line both
 *  as printed and without a task prefix, so `pkg:test: FAIL …` matches. */
export function isFailureSignature(line: string): boolean {
  const trimmed = line.trim();
  return SIGNATURE_RE.test(trimmed) || SIGNATURE_RE.test(stripTaskPrefix(trimmed));
}

export class OutputDigest {
  private readonly limits: DigestLimits;
  private readonly decoder = new StringDecoder("utf8");
  private readonly signatures: string[] = [];
  private readonly scores: string[] = [];
  private readonly tail: string[] = [];
  private signatureCount = 0;
  private scoreCount = 0;
  private bytes = 0;
  // A line is split into carriage-return segments; like a terminal, only the
  // last non-empty segment is kept. Memory is two bounded segments: the one
  // being written and the last complete non-empty one.
  private segment = "";
  private segmentTruncated = false;
  private lastSegment = "";
  private lastSegmentTruncated = false;

  constructor(limits: Partial<DigestLimits> = {}) {
    this.limits = { ...DEFAULT_DIGEST_LIMITS, ...limits };
  }

  /** Feed a chunk of raw output (bytes are decoded as UTF-8 across chunks). */
  write(chunk: Buffer | string): void {
    if (typeof chunk === "string") {
      this.bytes += Buffer.byteLength(chunk);
      this.push(chunk);
    } else {
      this.bytes += chunk.length;
      this.push(this.decoder.write(chunk));
    }
  }

  /** Flush the last partial line and return the digest. */
  finish(): DigestResult {
    this.push(this.decoder.end());
    this.endLine();
    return {
      signatures: [...this.signatures],
      signatureCount: this.signatureCount,
      scores: [...this.scores],
      scoreCount: this.scoreCount,
      tail: [...this.tail],
      bytes: this.bytes,
    };
  }

  private push(text: string): void {
    let start = 0;
    while (start < text.length) {
      BREAK_RE.lastIndex = start;
      const m = BREAK_RE.exec(text);
      const end = m ? m.index : text.length;
      if (end > start) this.append(text.slice(start, end));
      if (!m) break;
      if (m[0] === "\r") this.endSegment();
      else this.endLine();
      start = end + 1;
    }
  }

  /** Add text to the current segment, keeping a bounded prefix. The slack
   *  over lineChars leaves room for ANSI sequences stripped later. */
  private append(text: string): void {
    if (this.segmentTruncated) return;
    const cap = this.limits.lineChars * 4;
    this.segment += text;
    if (this.segment.length > cap) {
      this.segment = this.segment.slice(0, cap);
      this.segmentTruncated = true;
    }
  }

  private endSegment(): void {
    if (stripAnsi(this.segment).trim() !== "") {
      this.lastSegment = this.segment;
      this.lastSegmentTruncated = this.segmentTruncated;
    }
    this.segment = "";
    this.segmentTruncated = false;
  }

  private endLine(): void {
    this.endSegment();
    const raw = this.lastSegment;
    const truncated = this.lastSegmentTruncated;
    this.lastSegment = "";
    this.lastSegmentTruncated = false;
    if (raw !== "") this.line(raw, truncated);
  }

  private line(raw: string, truncated: boolean): void {
    let line = normalizeLine(raw);
    if (line.trim() === "") return;
    if (truncated || line.length > this.limits.lineChars) {
      line = `${line.slice(0, this.limits.lineChars)}…`;
    }
    if (isFailureSignature(line)) {
      this.signatureCount += 1;
      if (this.signatures.length < this.limits.signatures) this.signatures.push(line.trim());
    }
    const bare = stripTaskPrefix(line);
    if (bare.startsWith(SCORE_PREFIX)) {
      const score = bare.slice(SCORE_PREFIX.length).trim();
      if (score.length > 0) {
        this.scoreCount += 1;
        if (this.scores.length < this.limits.scores) this.scores.push(score);
      }
    }
    this.tail.push(line);
    if (this.tail.length > this.limits.tail) this.tail.shift();
  }
}

/** Digest a string of output (tests and library callers). */
export function digestText(text: string, limits?: Partial<DigestLimits>): DigestResult {
  const digest = new OutputDigest(limits);
  digest.write(text);
  return digest.finish();
}

const READ_CHUNK_BYTES = 64 * 1024;

/** Digest a file incrementally, holding at most one chunk in memory. */
export function digestFile(path: string, limits?: Partial<DigestLimits>): DigestResult {
  const digest = new OutputDigest(limits);
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(READ_CHUNK_BYTES);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      digest.write(buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return digest.finish();
}
