#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const HERE = dirname(fileURLToPath(import.meta.url));
const factsPath = process.argv[2];
if (!factsPath) {
  console.error("usage: worklist.mjs <facts.json>");
  process.exit(1);
}
const facts = JSON.parse(readFileSync(factsPath, "utf8"));
const md = readFileSync(join(HERE, "../references/checks.md"), "utf8").split(
  "\n",
);

const sections = [];
let sec = null,
  cur = null;
for (const line of md) {
  const h = line.match(/^## Section \d+ — (.+?)\s*$/);
  if (h) {
    sec = { title: h[1], notes: [], checks: {} };
    sections.push(sec);
    cur = null;
    continue;
  }
  if (!sec) continue;
  const b = line.match(/^- \*\*(.+?)\*\* `([a-z0-9-]+)`/);
  if (b) {
    cur = { title: b[1].replace(/`/g, ""), lines: [line] };
    sec.checks[b[2]] = cur;
    continue;
  }
  if (cur && (line === "" || /^\s/.test(line))) {
    cur.lines.push(line);
    continue;
  }
  cur = null;
  sec.notes.push(line);
}

const verdicts = facts.verdicts ?? {};
const trim = (lines) =>
  lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
const out = [];
let nFinal = 0,
  nOpen = 0;
const finals = [];
const open = [];
sections.forEach((s) => {
  const openHere = [];
  for (const [id, c] of Object.entries(s.checks)) {
    const v = verdicts[id];
    if (v?.confidence === "final") {
      nFinal++;
      finals.push(
        `${id} ${v.status} — ${c.title}: ${v.evidence}${v.skip ? ` [skip: ${v.skip.reason}]` : ""}`,
      );
    } else {
      nOpen++;
      const head = v
        ? `Script candidate: ${v.status}. Evidence: ${v.evidence}${v.remediation ? ` Remediation: ${v.remediation}` : ""}`
        : "No script verdict: judge it.";
      openHere.push(
        `${trim(c.lines)}\n  ${head}${v?.skip ? ` [skip: ${v.skip.reason}]` : ""}`,
      );
    }
  }
  if (openHere.length)
    open.push(`## ${s.title}\n\n${trim(s.notes)}\n\n${openHere.join("\n\n")}`);
});

out.push(
  `# Worklist: ${nFinal} final verdicts to copy, ${nOpen} open checks to score`,
);
if (facts.git_history?.warning) out.push(`\n${facts.git_history.warning}`);
out.push(
  `\n## Final verdicts (ID status — title: evidence). Copy them; override only with a concrete contrary fact, starting the evidence with "Override: <reason>".\n`,
);
out.push(finals.join("\n"));
out.push(`\n# Open checks, with their rubrics\n`);
out.push(open.join("\n\n"));
process.stdout.write(out.join("\n") + "\n");
