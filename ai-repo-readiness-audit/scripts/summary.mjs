#!/usr/bin/env node

import { existsSync, readFileSync, realpathSync } from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import {
  tally,
  scoreOf,
  pickEasyWins,
  phaseTallies,
  phaseIndexOf,
} from "./lib/report-data.mjs";
import { ARM_PHASES } from "./lib/arm-phases.mjs";
import { checkOf } from "./lib/checks.mjs";

function usage(msg) {
  if (msg) console.error(`summary: ${msg}`);
  console.error(
    "Usage: node summary.mjs <audit.json> [--html <report.html>] [--opened] [--top [n]]",
  );
  process.exit(1);
}

const argv = process.argv.slice(2);
let inputArg = null;
let htmlArg = null;
let opened = false;
let top = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--opened") opened = true;
  else if (a === "--html") {
    htmlArg = argv[++i];
    if (!htmlArg) usage("--html needs a path");
  } else if (a === "--top") {
    top = 3;
    if (/^\d+$/.test(argv[i + 1] ?? "")) top = Number(argv[++i]);
  } else if (a.startsWith("--")) usage(`unknown flag ${a}`);
  else if (!inputArg) inputArg = a;
  else usage(`unexpected argument ${a}`);
}
if (!inputArg) usage();

const inputPath = resolve(inputArg);
let findings;
try {
  findings = JSON.parse(readFileSync(inputPath, "utf8"));
} catch (e) {
  if (e instanceof SyntaxError) {
    console.error(`summary: JSON parse error — ${e.message}`);
    process.exit(2);
  }
  console.error(`summary: cannot read ${inputPath}`);
  process.exit(1);
}

const htmlPath = htmlArg
  ? resolve(htmlArg)
  : join(
      dirname(inputPath),
      basename(inputPath).replace(/\.json$/, "") + ".html",
    );
const checks = findings.checks ?? findings.findings ?? [];
const notEvaluated = (findings.not_evaluated ?? findings.skipped ?? []).length;

// Paths as the user would type them from the current directory. cwd is
// already resolved, so resolve p too (macOS /var is /private/var).
function shown(p) {
  let real = p;
  try {
    real = realpathSync(p);
  } catch {
    /* not there yet */
  }
  const rel = relative(process.cwd(), real);
  return (rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : p)
    .split("\\")
    .join("/");
}

if (top !== null) {
  const wins = pickEasyWins(checks, top);
  if (!wins.length)
    console.log("Nothing to fix: every scored check is Pass or N/A.");
  wins.forEach((c, i) => {
    const phase = ARM_PHASES[phaseIndexOf(c)]?.name ?? c.section ?? "";
    console.log(
      `${i + 1}. #${c.number} ${c.title} (${c.status}, ${phase})\n   ${c.remediation}`,
    );
  });
  process.exit(0);
}

const overall = tally(checks);
const score = scoreOf(overall);

function stage(s) {
  if (s === null) return "Nothing scored yet";
  if (s < 25) return "Starting out";
  if (s < 50) return "Gaining ground";
  if (s < 75) return "Well along";
  if (s < 100) return "Almost there";
  return "Agent-ready";
}

function bar(pct, width) {
  let n = pct === null ? 0 : Math.round((pct / 100) * width);
  if (pct > 0 && n === 0) n = 1;
  if (pct < 100 && n === width) n = width - 1;
  return "█".repeat(n) + "░".repeat(width - n);
}
const pctText = (s) => (s === null ? "—" : `${s}%`).padStart(4);

const counts = `  ✔ ${overall.pass} pass  ◐ ${overall.partial} partial  ✘ ${overall.fail} fail  – ${overall.na} n/a`;
const extra = [
  overall.skipped
    ? `  ⊘ ${overall.skipped} skipped in ${findings.config?.path ?? ".ai-readiness.jsonc"}`
    : null,
  notEvaluated ? `  ${notEvaluated} not evaluated (script-only report)` : null,
].filter(Boolean);

function configSaveHead(save) {
  const n = save.saved?.length ?? 0;
  if (save.status === "saved")
    return `${n} answer${n === 1 ? "" : "s"} saved to`;
  if (save.status === "unchanged" && save.found !== false)
    return "Answers up to date in";
  return null;
}

function configSaveStatusLine(status) {
  if (status === "opted-out") return "  Answers not saved (you opted out)";
  if (status === "refused")
    return "  Answers not saved (the config is a symlink)";
  if (status === "unattended")
    return "  Answers not saved (no one to confirm them)";
  return "  No answers to save";
}

function configHeadLines(head, path) {
  const one = `  ${head} ${path}`;
  return one.length <= 50 ? [one] : [`  ${head}:`, `  ${path}`];
}

function configKeptLine(kept) {
  if (!kept) return null;
  return `  ${kept} answer${kept === 1 ? "" : "s"} left as the config sets ${kept === 1 ? "it" : "them"}`;
}

function configLines(save) {
  if (!save) return [];
  const path = save.path ?? ".ai-readiness.jsonc";
  const head = configSaveHead(save);
  const lines = head
    ? configHeadLines(head, path)
    : [configSaveStatusLine(save.status)];
  const keptLine = configKeptLine(save.kept?.length ?? 0);
  if (keptLine) lines.push(keptLine);
  return lines;
}

function wrap(lead, text) {
  const lines = [];
  let line = lead;
  for (const word of text.split(" ")) {
    if (line.trim() && [...`${line} ${word}`].length > 50) {
      lines.push(line);
      line = " ".repeat([...lead].length) + word;
    } else {
      line = line === lead ? lead + word : `${line} ${word}`;
    }
  }
  return [...lines, line];
}

function shallowLines(h) {
  if (!h?.shallow) return [];
  const held =
    h.commits == null
      ? ""
      : ` at ${h.commits} commit${h.commits === 1 ? "" : "s"}`;
  const checks = h.checks ?? [];
  return [
    "",
    ...wrap(" ⚠ ", `Shallow clone: history cut off${held}`),
    ...(checks.length
      ? [
          `  ${checks.length === 1 ? "This check reads" : "These checks read"} too little of it:`,
        ]
      : []),
    ...checks.flatMap((id) => wrap("  · ", checkOf(id)?.title ?? id)),
    "  Deepen, then re-run the audit:",
    `  ${h.deepen_command ?? "git fetch --depth=500"}`,
  ];
}

function keyLines(label, keys) {
  if (!keys.length) return [];
  const one = `  ${label}: ${keys.join(", ")}`;
  if (one.length <= 46) return [one];
  const lines = [`  ${label}:`];
  for (const k of keys) {
    const last = lines.length > 1 ? lines[lines.length - 1] : null;
    if (last && `${last}, ${k}`.length <= 46)
      lines[lines.length - 1] = `${last}, ${k}`;
    else lines.push(`    ${k}`);
  }
  return lines;
}

function unattendedLines(u) {
  if (!u) return [];
  return [
    ...keyLines("Inferred", u.inferred ?? []),
    ...keyLines("Not found (checks N/A)", Object.keys(u.not_found ?? {})),
  ];
}

const phaseRows = phaseTallies(checks).map((p) => {
  const audited = p.t.total + p.t.skipped > 0;
  const s = scoreOf(p.t);
  const right = audited
    ? `${pctText(s)}  ${`${p.t.fail + p.t.partial} to fix`.padStart(9)}`
    : "  not audited";
  return `  ${p.name.padEnd(14)}${bar(audited ? s : null, 13)} ${right}`;
});

const hasHtml = existsSync(htmlPath);

const repo = findings.scope?.[0] || "";

const title = `AI READINESS AUDIT${repo ? ` · ${repo}` : ""}`;
const out = [
  ` ${title}`,
  ` ${"━".repeat([...title].length)}`,
  "",
  `  Score  ${bar(score, 20)} ${pctText(score)}`,
  `         ${stage(score)}`,
  "",
  counts,
  ...extra,
  ...configLines(findings.config_save),
  ...shallowLines(findings.git_history),
  ...unattendedLines(findings.unattended),
  "",
  " BY PHASE",
  ...phaseRows,
  "",
  ...(hasHtml && !opened ? [" Open the report in a browser:"] : []),
  ...(hasHtml ? [` ${shown(htmlPath)}`] : []),
  ` ${shown(inputPath)}`,
];
console.log(out.join("\n"));
