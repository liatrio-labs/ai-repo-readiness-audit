import { basename } from "node:path";
import { REGISTRY } from "./verdicts.mjs";
import { CHECK_IDS, checkOf, numberOf } from "./checks.mjs";
import { CONFIG_FILE, appliedConfig } from "./config.mjs";
import { enrichCheck } from "./check-explain.mjs";
import { armOf } from "./arm-phases.mjs";
import { SHALLOW_NOTE } from "./detectors/history.mjs";

export { appliedConfig };

export const NOT_EVALUATED_REASONS = [
  "candidate",
  "judgment",
  "inputs-missing",
];

export const rowOf = (id) => ({
  id,
  number: numberOf(id),
  section: checkOf(id).phaseName,
  title: checkOf(id).title,
  arm: armOf(id),
});

const GATE_FLAG = { harness: "--harnesses", monorepo: "--monorepo" };
const GATE_ANSWER = { harness: "harnesses", monorepo: "monorepo" };

export function notEvaluatedFor(facts, id) {
  const scorer = REGISTRY[id];
  const meta = checkOf(id);
  if (!scorer) {
    return {
      reason: "judgment",
      note: "Needs AI review: judgment check with no script verdict.",
    };
  }
  if (!facts.verdicts?.[id]) {
    const answerKeys = (scorer.inputs ?? []).filter((p) =>
      p.startsWith("answers."),
    );
    if (answerKeys.length) {
      const unanswered = answerKeys.filter(
        (p) => facts.answers?.[p.slice("answers.".length)] == null,
      );
      const how = unanswered.length
        ? `, or set ${unanswered.join(" and ")} in ${CONFIG_FILE}`
        : "";
      return {
        reason: "judgment",
        note: `Needs AI review: judgment check with no script verdict${how}.`,
      };
    }
    return {
      reason: "inputs-missing",
      note: "Not evaluated: the script had no verdict for these facts.",
    };
  }
  const gate = meta.gate;
  const key = GATE_ANSWER[gate] ?? gate;
  if (gate && meta.method !== "hybrid" && facts.answers?.[key] == null) {
    const how = GATE_FLAG[gate]
      ? `pass ${GATE_FLAG[gate]} (or set answers.${key} in ${CONFIG_FILE})`
      : `set answers.${key} in ${CONFIG_FILE}`;
    return {
      reason: "candidate",
      note: `Needs AI review: ${how} to make this verdict final.`,
    };
  }
  return {
    reason: "candidate",
    note: "Needs AI review: script verdict is a candidate to confirm.",
  };
}

const describeHarnesses = (h) => (h ? h.join(", ") : "not passed");
const describeMonorepo = (m) =>
  m === "no" ? "No" : m ? m.join(", ") : "not passed";

const fromConfig = (facts, key) =>
  facts.answer_sources?.[key] === "config" ? " (from config)" : "";

const STATUS_COUNT_KEYS = [
  ["pass", "Pass"],
  ["partial", "Partial"],
  ["fail", "Fail"],
  ["na", "N/A"],
];

function statusCounts(list) {
  return Object.fromEntries(
    STATUS_COUNT_KEYS.map(([k, s]) => [
      k,
      list.filter((c) => c.status === s).length,
    ]),
  );
}

function skipOfId(facts, skips, id) {
  if (!skips.has(id)) return null;
  return (
    facts.verdicts?.[id]?.skip ?? {
      reason: facts.config.skips[id].reason,
    }
  );
}

function partitionChecks(facts, includeCandidates, skips) {
  const checks = [];
  const notEvaluated = [];
  for (const id of CHECK_IDS) {
    const row = rowOf(id);
    const v = facts.verdicts?.[id];
    const skip = skipOfId(facts, skips, id);
    if (v && v.confidence === "final") {
      const check = enrichCheck({
        ...row,
        status: v.status,
        evidence: v.evidence,
        remediation: v.remediation,
        method: "script",
        inputs: v.inputs,
      });
      if (skip) check.skip = skip;
      checks.push(check);
      continue;
    }
    const entry = { ...row, ...notEvaluatedFor(facts, id) };
    if (includeCandidates && entry.reason === "candidate") {
      entry.candidate = {
        status: v.status,
        evidence: v.evidence,
        remediation: v.remediation,
      };
    }
    if (skip) entry.skip = skip;
    notEvaluated.push(entry);
  }
  return { checks, notEvaluated };
}

function reasonCounts(notEvaluated) {
  return Object.fromEntries(
    NOT_EVALUATED_REASONS.map((r) => [
      r,
      notEvaluated.filter((s) => s.reason === r).length,
    ]),
  );
}

function skippedConfigText(nSkipped, config) {
  if (!nSkipped) return "";
  const label =
    nSkipped === 1 ? "1 evaluated check" : `${nSkipped} evaluated checks`;
  return `${label} skipped by ${config.path} and left out of these counts. `;
}

function mismatchNarrative(mismatches) {
  if (!mismatches.length) return "";
  const label =
    mismatches.length === 1
      ? "1 answer doesn't"
      : `${mismatches.length} answers don't`;
  return `${label} match the scan: ${mismatches.map((d) => d.key).join(", ")}. `;
}

function shallowHistory(facts) {
  return facts.git_history?.shallow ? facts.git_history : null;
}

function shallowNarrative(shallow) {
  if (!shallow) return "";
  return `${SHALLOW_NOTE}: deepen with ${shallow.deepen_command} and re-run. `;
}

function reportNarrative({
  checks,
  notEvaluated,
  byReason,
  answers,
  facts,
  config,
  nSkipped,
  mismatches,
  shallow,
}) {
  const reasonText = NOT_EVALUATED_REASONS.filter((r) => byReason[r] > 0)
    .map((r) => `${byReason[r]} ${r}`)
    .join(", ");
  const notEvalSuffix = reasonText ? ` (${reasonText})` : "";
  return (
    `Script-only report: ${checks.length} of ${CHECK_IDS.length} checks evaluated from final verdicts, with no model in the loop. ` +
    `${notEvaluated.length} not evaluated${notEvalSuffix}. ` +
    `Answers used: harnesses ${describeHarnesses(answers.harnesses)}${fromConfig(facts, "harnesses")}; ` +
    `monorepo ${describeMonorepo(answers.monorepo)}${fromConfig(facts, "monorepo")}. ` +
    skippedConfigText(nSkipped, config) +
    mismatchNarrative(mismatches) +
    shallowNarrative(shallow) +
    "Run /ai-repo-readiness-audit for a full audit."
  );
}

function reportSummary(checks, notEvaluated, parts) {
  const counted = checks.filter((c) => !c.skip);
  const byReason = reasonCounts(notEvaluated);
  const nSkipped = checks.length - counted.length;
  return {
    ...statusCounts(counted),
    skipped: nSkipped,
    evaluated: checks.length,
    total: CHECK_IDS.length,
    not_evaluated: byReason,
    narrative: reportNarrative({
      checks,
      notEvaluated,
      byReason,
      nSkipped,
      ...parts,
    }),
  };
}

export function buildDeterministicReport(
  facts,
  { includeCandidates = false } = {},
) {
  const answers = facts.answers ?? { harnesses: null, monorepo: null };
  const config = appliedConfig(facts);
  const skips = new Set(config?.skips_applied ?? []);
  const { checks, notEvaluated } = partitionChecks(
    facts,
    includeCandidates,
    skips,
  );
  const mismatches = facts.answer_discrepancies ?? [];
  const shallow = shallowHistory(facts);

  return {
    schema_version: 5,
    mode: "deterministic",
    generated_at: facts.generated_at,
    skill_version: facts.skill_version ?? null,
    scope: [
      facts.repo_identity?.repo ?? basename(facts.repo_root ?? ""),
      "Mode=Deterministic (script only)",
      `Monorepo=${describeMonorepo(answers.monorepo)}`,
      "Sections=All",
    ],
    target_harnesses: answers.harnesses ?? [],
    is_monorepo: answers.monorepo === null ? null : answers.monorepo !== "no",
    answers,
    config,
    ...(shallow ? { git_history: shallow } : {}),
    summary: reportSummary(checks, notEvaluated, {
      answers,
      facts,
      config,
      mismatches,
      shallow,
    }),
    summary_without_skips: statusCounts(checks),
    checks,
    not_evaluated: notEvaluated,
  };
}
