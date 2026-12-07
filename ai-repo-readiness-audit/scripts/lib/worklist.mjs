import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CHECKS_MD = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../references/checks.md",
);

export const FINAL_HEADER = `## Final verdicts (ID status — title: evidence). Copy them; override only with a concrete contrary fact, starting the evidence with "Override: <reason>".`;
export const OPEN_HEADER = "# Open checks, with their rubrics";

export function readRubrics() {
  return parseRubrics(readFileSync(CHECKS_MD, "utf8"));
}

export function parseRubrics(md) {
  const sections = [];
  let sec = null,
    cur = null;
  for (const line of md.split("\n")) {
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
  return sections;
}

export const joinLines = (lines) =>
  lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const skipNote = (v) => (v?.skip ? ` [skip: ${v.skip.reason}]` : "");

export function finalLine(id, check, v) {
  return `${id} ${v.status} — ${check.title}: ${v.evidence}${skipNote(v)}`;
}

export function openCheckBlock(check, v) {
  const head = v
    ? `Script candidate: ${v.status}. Evidence: ${v.evidence}${v.remediation ? ` Remediation: ${v.remediation}` : ""}`
    : "No script verdict: judge it.";
  return `${joinLines(check.lines)}\n  ${head}${skipNote(v)}`;
}

export function openSection(section, blocks) {
  return `## ${section.title}\n\n${joinLines(section.notes)}\n\n${blocks.join("\n\n")}`;
}
