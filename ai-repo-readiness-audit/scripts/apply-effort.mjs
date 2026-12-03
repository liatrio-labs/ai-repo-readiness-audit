#!/usr/bin/env node

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  applyEffortToChecks,
  deriveEffort,
  isEffortGated,
} from "./lib/effort.mjs";

const die = (msg, code = 1) => {
  console.error(`apply-effort: ${msg}`);
  process.exit(code);
};
const usage = (msg) =>
  die(
    `${msg ? `${msg}\n` : ""}Usage: node apply-effort.mjs <audit.json> <effort-changes.json> [--out <path>]`,
  );

const argv = process.argv.slice(2);
const positional = [];
let outArg = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--out") {
    outArg = argv[++i];
    if (!outArg) usage("--out needs a path");
  } else if (a.startsWith("--")) usage(`unknown flag ${a}`);
  else positional.push(a);
}
if (positional.length !== 2)
  usage(
    positional.length < 2
      ? "need an audit file and an effort changes file"
      : `unexpected argument ${positional[2]}`,
  );

const auditPath = resolve(positional[0]);
const changesPath = resolve(positional[1]);
const outPath = outArg ? resolve(outArg) : auditPath;

function readJson(p) {
  let text;
  try {
    text = readFileSync(p, "utf8");
  } catch {
    die(`cannot read ${p}`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    die(`JSON parse error in ${p} — ${e.message}`, 2);
  }
}

const audit = readJson(auditPath);
const changes = readJson(changesPath);

const isObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);
if (!isObject(audit) || !Array.isArray(audit.checks))
  die(`${auditPath} has no checks array`, 2);
if (!isObject(changes) || !isObject(changes.effort))
  die(`${changesPath} needs an "effort" object keyed by check ID`, 2);

const errors = [];
const known = new Set(audit.checks.map((c) => c.id));
const gated = new Set(audit.checks.filter(isEffortGated).map((c) => c.id));
for (const [key, raw] of Object.entries(changes.effort)) {
  if (/^\d+$/.test(key)) {
    errors.push(
      `check ${key}: key checks by ID (the audit rows' id), not number`,
    );
    continue;
  }
  if (!known.has(key)) {
    errors.push(`check ${key}: not in audit`);
    continue;
  }
  if (!gated.has(key)) continue;
  try {
    if (!isObject(raw)) throw new Error("effort entry must be an object");
    deriveEffort(raw);
  } catch (e) {
    errors.push(`check ${key}: ${e.message}`);
  }
}
if (errors.length) {
  for (const e of errors) console.error(`apply-effort: ${e}`);
  die(
    `${errors.length} invalid effort entr${errors.length === 1 ? "y" : "ies"} in ${changesPath}; nothing written`,
    2,
  );
}

const { checks, warnings } = applyEffortToChecks(audit.checks, changes.effort);
for (const w of warnings) console.error(`apply-effort: warning: ${w}`);

const merged = { ...audit, checks };
try {
  writeFileSync(outPath, JSON.stringify(merged, null, 2) + "\n");
} catch (e) {
  die(`cannot write ${outPath} (${e.message.split("\n")[0]})`);
}
const sized = checks.filter((c) => c.effort).length;
console.log(
  `apply-effort: wrote ${outPath}: ${sized} of ${gated.size} gated check(s) sized, ${warnings.length} warning(s).`,
);
