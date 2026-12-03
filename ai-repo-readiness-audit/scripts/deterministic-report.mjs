#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDeterministicReport } from "./lib/deterministic.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const AUDIT = join(HERE, "audit.mjs");
const RENDER = join(HERE, "render-report.mjs");
const DEFAULT_OUT = "docs/ai-native-audit.deterministic.json";

const PASS_THROUGH = ["harnesses", "monorepo", "config", "remote-workflows"];
const VALUE_FLAGS = [...PASS_THROUGH, "out", "fail-on"];
const BOOL_FLAGS = ["include-candidates", "online"];
const FAIL_ON = { fail: ["Fail"], partial: ["Fail", "Partial"] };

function die(msg, code = 1) {
  console.error(`deterministic-report: ${msg}`);
  process.exit(code);
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i].match(/^--([a-z-]+)(?:=(.*))?$/);
    if (!m) die(`unexpected argument "${argv[i]}"`);
    const [, name, inline] = m;
    if (BOOL_FLAGS.includes(name)) {
      opts[name] = true;
      continue;
    }
    if (!VALUE_FLAGS.includes(name)) die(`unknown flag --${name}`);
    const value = inline ?? argv[++i];
    if (value == null || value.startsWith("--")) die(`--${name} needs a value`);
    opts[name] = value;
  }
  if (opts["fail-on"] && !FAIL_ON[opts["fail-on"]])
    die(`--fail-on must be "fail" or "partial"`);
  return opts;
}

function runAudit(opts) {
  const args = PASS_THROUGH.filter((n) => opts[n] != null).map(
    (n) => `--${n}=${opts[n]}`,
  );
  if (opts.online) args.push("--online");
  try {
    return JSON.parse(
      execFileSync(process.execPath, [AUDIT, ...args], {
        env: { ...process.env, AI_READINESS_UNATTENDED: "0" },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "inherit"],
        maxBuffer: 256 * 1024 * 1024,
      }),
    );
  } catch (err) {
    process.exit(
      typeof err.status === "number" && err.status !== 0 ? err.status : 1,
    );
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const facts = runAudit(opts);
  for (const w of facts.config?.warnings ?? [])
    console.error(`deterministic-report: config: ${w}`);

  const report = buildDeterministicReport(facts, {
    includeCandidates: !!opts["include-candidates"],
  });
  const jsonPath = opts.out
    ? resolve(opts.out)
    : join(facts.repo_root, DEFAULT_OUT);
  const htmlPath = jsonPath.replace(/\.json$/i, "") + ".html";

  try {
    mkdirSync(dirname(jsonPath), { recursive: true });
    writeFileSync(jsonPath, JSON.stringify(report, null, 2) + "\n");
    execFileSync(process.execPath, [RENDER, jsonPath, htmlPath], {
      stdio: ["ignore", "ignore", "inherit"],
    });
  } catch (err) {
    die(`could not write the report (${err.message.split("\n")[0]})`);
  }

  const s = report.summary;
  console.log(
    `deterministic-report: ${s.evaluated} of ${s.total} checks evaluated ` +
      `(${s.pass} Pass, ${s.partial} Partial, ${s.fail} Fail, ${s.na} N/A${s.skipped ? `, ${s.skipped} skipped by config` : ""}); ` +
      `wrote ${jsonPath} and ${htmlPath}`,
  );

  const threshold = FAIL_ON[opts["fail-on"]];
  if (
    threshold &&
    report.checks.some((c) => !c.skip && threshold.includes(c.status))
  )
    process.exit(4);
}

main();
