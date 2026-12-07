import { CHECK_IDS } from "../../ai-repo-readiness-audit/scripts/lib/checks.mjs";

const STATUSES = ["Pass", "Partial", "Fail", "N/A"];
const SKILL_LIMIT_CHARS = 200;
const SLACK_CHARS = 50;
const MAX_CHARS = SKILL_LIMIT_CHARS + SLACK_CHARS;
const HYPHENATED_IDS = CHECK_IDS.filter((id) => id.includes("-"));

export function parseChangesEntry(output) {
  const fenced = output.match(/```(?:json)?\s*([\s\S]*?)```/);
  const json = (fenced ? fenced[1] : output).trim();
  return JSON.parse(json);
}

function evidenceCiteProblems(evidence, expectCite) {
  if (typeof evidence !== "string" || !evidence.trim())
    return ["evidence is empty"];
  return expectCite && !new RegExp(expectCite, "i").test(evidence)
    ? [`evidence doesn't cite /${expectCite}/`]
    : [];
}

function lengthProblems(evidence, remediation) {
  return [
    ["evidence", evidence],
    ["remediation", remediation],
  ]
    .filter(([, text]) => typeof text === "string" && text.length > MAX_CHARS)
    .map(([field, text]) => `${field} is ${text.length} chars`);
}

function remediationProblems(status, remediation) {
  const needsRemediation = status === "Fail" || status === "Partial";
  const given = typeof remediation === "string" && remediation.trim() !== "";
  if (needsRemediation && !given) return [`${status} without a remediation`];
  return !needsRemediation && remediation !== null
    ? [`${status} with a remediation`]
    : [];
}

function checkIdProblems(evidence, remediation) {
  const text = `${evidence} ${remediation ?? ""}`;
  const named = HYPHENATED_IDS.filter((id) =>
    new RegExp(`(^|[^a-z0-9-])${id}($|[^a-z0-9-])`).test(text),
  );
  return named.length ? [`names checks by ID: ${named.join(", ")}`] : [];
}

function judgmentProblems([status, evidence], vars) {
  if (!STATUSES.includes(status)) return [`unknown status ${status}`];
  return [
    ...(status === vars.expect_status
      ? []
      : [`status ${status}, expected ${vars.expect_status}`]),
    ...evidenceCiteProblems(evidence, vars.expect_cite),
  ];
}

function formatProblems([status, evidence, remediation]) {
  return [
    ...lengthProblems(evidence, remediation),
    ...remediationProblems(status, remediation),
    ...checkIdProblems(evidence, remediation),
  ];
}

function entryOrProblem(output, vars) {
  let changes;
  try {
    changes = parseChangesEntry(output);
  } catch (error) {
    return { problem: `not JSON: ${error.message}` };
  }
  const entry = changes?.[vars.check];
  if (vars.expect_status === "keep")
    return entry === undefined
      ? { kept: true }
      : { problem: `changed the script's verdict to ${entry[0]}` };
  if (entry === undefined) return { problem: `no entry for ${vars.check}` };
  if (!Array.isArray(entry) || entry.length !== 3)
    return { problem: "entry is not [status, evidence, remediation]" };
  return { entry };
}

function grade(problems, passReason) {
  return problems.length
    ? { pass: false, score: 0, reason: problems.join("; ") }
    : { pass: true, score: 1, reason: passReason };
}

export function judgment(output, { vars }) {
  const { entry, problem, kept } = entryOrProblem(output, vars);
  if (problem) return grade([problem]);
  if (kept) return grade([], "kept the script's verdict");
  return grade(judgmentProblems(entry, vars), `${vars.expect_status}, cited`);
}

export function format(output, { vars }) {
  const { entry, problem, kept } = entryOrProblem(output, vars);
  if (problem) return grade([problem]);
  if (kept) return grade([], "no entry to format");
  return grade(formatProblems(entry), "short, well-formed entry");
}
