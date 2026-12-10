import {
  FINAL_HEADER,
  OPEN_HEADER,
  finalLine,
  openCheckBlock,
  openSection,
  readRubrics,
} from "../../ai-repo-readiness-audit/scripts/lib/worklist.mjs";
import {
  ANSWER_NEEDS,
  REGISTRY,
} from "../../ai-repo-readiness-audit/scripts/lib/verdicts.mjs";
import { rubricFactPaths, sliceFacts } from "../lib/facts-slice.mjs";
import { auditFacts } from "../lib/fixture-repo.mjs";
import { skillSection } from "../lib/skill-text.mjs";

const RUBRICS = readRubrics();

function harnessNote(checkId, hasScriptVerdict) {
  const keep = hasScriptVerdict ? ", or {} to keep the script's verdict" : "";
  return `You are running Step 3 of the AI readiness audit for one check, Check \`${checkId}\`. You can't run commands or open files: the message already holds the worklist excerpt, the facts you would read and the files you would open. Reply with only a JSON object holding this check's changes-file entry, {"${checkId}": [status, evidence, remediation]}${keep}.`;
}

function rubricFor(checkId) {
  const section = RUBRICS.find((s) => s.checks[checkId]);
  if (!section)
    throw new Error(`references/checks.md has no rubric for ${checkId}`);
  return { section, check: section.checks[checkId] };
}

function checkInputs(checkId) {
  const scorer = REGISTRY[checkId];
  return [
    ...(scorer?.needs ?? []),
    ...(scorer?.inputs ?? []),
    ...(ANSWER_NEEDS[checkId] ?? []).map(({ key }) => `answers.${key}`),
  ];
}

function finalLinesNamedIn(rubricText, verdicts) {
  const lines = [];
  for (const section of RUBRICS)
    for (const [id, check] of Object.entries(section.checks))
      if (
        verdicts[id]?.confidence === "final" &&
        rubricText.includes(`\`${id}\``)
      )
        lines.push(finalLine(id, check, verdicts[id]));
  return lines;
}

function numbered(text) {
  return text
    .replace(/\n$/, "")
    .split("\n")
    .map((line, i) => `${String(i + 1).padStart(5)}  ${line}`)
    .join("\n");
}

export function unitPrompt({ vars }) {
  const { check: checkId, files = {}, untracked = {}, flags = {} } = vars;
  const facts = auditFacts({ files, untracked, flags });
  const { section, check } = rubricFor(checkId);
  const rubricText = check.lines.join("\n");
  const scriptVerdict = facts.verdicts?.[checkId];
  const factsSlice = sliceFacts(
    facts,
    rubricFactPaths(rubricText, facts, checkInputs(checkId)),
  );

  const user = [
    "# Worklist (excerpt)",
    FINAL_HEADER,
    finalLinesNamedIn(rubricText, facts.verdicts ?? {}).join("\n") ||
      "(none relevant)",
    OPEN_HEADER,
    openSection(section, [openCheckBlock(check, scriptVerdict)]),
    "# Facts (excerpt of the facts JSON)",
    "```json\n" + JSON.stringify(factsSlice, null, 2) + "\n```",
    "# Files you opened",
    Object.keys(files).length
      ? Object.entries(files)
          .map(([path, text]) => `=== ${path} ===\n${numbered(text)}`)
          .join("\n\n")
      : "(none)",
  ].join("\n\n");

  return [
    {
      role: "system",
      content: `${harnessNote(checkId, Boolean(scriptVerdict))}\n\n${skillSection("### Step 3", "### Step 5")}`,
    },
    { role: "user", content: user },
  ];
}
