import { basename } from "node:path";
import { enrichCheck } from "./check-explain.mjs";
import { rowOf } from "./deterministic.mjs";
import { CHECK_IDS, checkOf, isCheck } from "./checks.mjs";
import { normalizeAnswer } from "./config.mjs";

export const AUDIT_SCHEMA_VERSION = 4;
const STATUSES = ["Pass", "Partial", "Fail", "N/A"];

const yesNo = (v) => (v ? v[0].toUpperCase() + v.slice(1) : null);
const ANSWER_CHECKS = {
  ai_review: ["ai-code-review", "independent-ai-review"],
};

function scopeAnswers(facts) {
  const a = facts.answers ?? {};
  const inferred = facts.code_review?.ai_review_inferred;
  return {
    ai_review:
      a.ai_review ??
      (inferred && inferred.needs_user_confirmation === false
        ? inferred.configured
          ? "yes"
          : "no"
        : null),
  };
}

function skipOf(facts, id) {
  if (!(facts.config_applied?.skips_applied ?? []).includes(id)) return null;
  return (
    facts.verdicts?.[id]?.skip ?? {
      reason: facts.config?.skips?.[id]?.reason ?? "",
    }
  );
}

function runOf(facts, changes, { now }, errors) {
  let model = null;
  if (changes?.model != null) {
    if (typeof changes.model === "string" && changes.model.trim())
      model = changes.model.trim();
    else
      errors.push(
        "model must be a non-empty string (your model ID) or left out",
      );
  }
  const started = Date.parse(facts.generated_at ?? "");
  const finished = now instanceof Date ? now : new Date();
  const duration = Number.isNaN(started)
    ? null
    : Math.max(0, Math.round((finished.getTime() - started) / 1000));
  return {
    model,
    started_at: Number.isNaN(started) ? null : facts.generated_at,
    finished_at: finished.toISOString(),
    duration_seconds: duration,
  };
}

const asRow = (c) =>
  Array.isArray(c)
    ? { status: c[0], evidence: c[1], remediation: c[2] ?? null }
    : (c ?? null);

function validateChangeKeys(given, errors) {
  for (const k of Object.keys(given)) {
    if (/^\d+$/.test(k))
      errors.push(
        `check ${k}: key checks by ID (the worklist and the facts' verdicts use them), not number`,
      );
    else if (!isCheck(k)) errors.push(`check ${k}: no such check ID`);
  }
}

function validateStatusEvidence(n, c, errors) {
  if (!STATUSES.includes(c.status))
    errors.push(`check ${n}: status must be one of ${STATUSES.join(", ")}`);
  if (typeof c.evidence !== "string" || !c.evidence.trim())
    errors.push(`check ${n}: evidence is empty`);
  if (
    (c.status === "Fail" || c.status === "Partial") &&
    !(typeof c.remediation === "string" && c.remediation.trim())
  ) {
    errors.push(`check ${n}: ${c.status} needs a remediation`);
  }
}

function trackChangeStats(n, v, c, stats, errors) {
  if (v?.confidence === "final") {
    if (!String(c.evidence).startsWith("Override:"))
      errors.push(
        `check ${n}: final verdict; start the evidence with "Override: <reason>" or drop it`,
      );
    stats.overrides++;
  } else {
    if (String(c.evidence).startsWith("Override:"))
      errors.push(
        `check ${n}: not a final verdict; drop "Override:" from the evidence`,
      );
    if (v) stats.changed++;
    else stats.judged++;
  }
}

function remediationOf(n, c) {
  let remediation = c.remediation ?? null;
  if (c.status === "Pass" || (c.status === "N/A" && !checkOf(n).tip))
    remediation = null;
  return remediation;
}

function methodOf(c, v) {
  if (!c) return v.confidence === "candidate" ? "hybrid" : "script";
  return !v ? "ai" : "hybrid";
}

function rowFromVerdict(v) {
  return {
    status: v.status,
    evidence: v.evidence,
    remediation: v.remediation ?? null,
  };
}

function mergeCheck(n, facts, given, stats, errors) {
  const v = facts.verdicts?.[n];
  const c = asRow(given[n]);
  let row;
  if (!c) {
    if (!v) {
      errors.push(`check ${n}: no script verdict; judge it`);
      return null;
    }
    row = rowFromVerdict(v);
    stats.kept++;
  } else {
    validateStatusEvidence(n, c, errors);
    trackChangeStats(n, v, c, stats, errors);
    row = {
      status: c.status,
      evidence: c.evidence,
      remediation: remediationOf(n, c),
    };
  }
  const check = { ...rowOf(n), ...row };
  const skip = skipOf(facts, n);
  if (skip) check.skip = skip;
  return enrichCheck({ ...check, method: methodOf(c, v), inputs: v?.inputs });
}

function mergeChecks(facts, given, errors) {
  const checks = [];
  const stats = { kept: 0, changed: 0, judged: 0, overrides: 0 };
  for (const n of CHECK_IDS) {
    const check = mergeCheck(n, facts, given, stats, errors);
    if (check) checks.push(check);
  }
  return { checks, stats };
}

function resolveAnswers(facts, changes) {
  const answers = scopeAnswers(facts);
  const fromChanges = (k) => normalizeAnswer(k, changes?.answers?.[k]);
  for (const k of Object.keys(answers)) answers[k] ??= fromChanges(k);
  const planning =
    facts.answers?.planning_workflow ?? fromChanges("planning_workflow");
  return {
    answers,
    planning,
    notFound: (k) => facts.answer_sources?.[k] === "not-found",
  };
}

function validateUnresolvedAnswers(answers, checks, notFound, errors) {
  for (const k of Object.keys(answers)) {
    if (answers[k] != null) continue;
    const scored = (ANSWER_CHECKS[k] ?? []).filter(
      (id) => checks.find((c) => c.id === id)?.status !== "N/A",
    );
    if (!notFound(k))
      errors.push(
        `answers.${k} is unresolved; add it to the changes file (or, when no one can answer, rerun audit.mjs with --unattended)`,
      );
    else if (scored.length)
      errors.push(
        `answers.${k} wasn't found (--unattended), so ${scored.join(" and ")} must be N/A; add the answer to the changes file to score ${scored.length === 1 ? "it" : "them"}`,
      );
  }
}

function monorepoScope(monorepo) {
  return monorepo == null || monorepo === "no" ? "No" : "Yes";
}

function planningScope(planning, notFound) {
  if (planning == null)
    return notFound("planning_workflow") ? "Not found" : "Not asked";
  return planning === "no" ? "No" : "Yes";
}

function aiReviewScope(answer, notFound) {
  return yesNo(answer) ?? (notFound("ai_review") ? "Not found" : "Not asked");
}

function repoName(facts) {
  return facts.repo_identity?.repo ?? basename(facts.repo_root ?? "");
}

function isMonorepo(monorepo) {
  return monorepo != null && monorepo !== "no";
}

function optionalAuditFields(facts) {
  const out = {};
  if (facts.config_applied) out.config = facts.config_applied;
  if (facts.config_save) out.config_save = facts.config_save;
  if (facts.git_history?.shallow) out.git_history = facts.git_history;
  if (facts.unattended) out.unattended = facts.unattended;
  return out;
}

function scopeOf(facts, answers, planning, notFound) {
  const monorepo = facts.answers?.monorepo;
  return [
    repoName(facts),
    `monorepo=${monorepoScope(monorepo)}`,
    `Planning=${planningScope(planning, notFound)}`,
    `AI-review=${aiReviewScope(answers.ai_review, notFound)}`,
  ];
}

function summaryOf(checks, narrative) {
  const counted = checks.filter((c) => !c.skip);
  const count = (s) => counted.filter((c) => c.status === s).length;
  return {
    pass: count("Pass"),
    partial: count("Partial"),
    fail: count("Fail"),
    na: count("N/A"),
    narrative,
  };
}

function assembleAudit(facts, parts) {
  const { narrative, answers, planning, notFound, run, checks } = parts;
  const monorepo = facts.answers?.monorepo;
  return {
    schema_version: AUDIT_SCHEMA_VERSION,
    generated_at: facts.generated_at,
    target_commit: facts.target_commit ?? null,
    engine_commit: facts.engine_commit ?? null,
    skill_version: facts.skill_version ?? null,
    run,
    scope: scopeOf(facts, answers, planning, notFound),
    target_harnesses: facts.answers?.harnesses ?? [],
    is_monorepo: isMonorepo(monorepo),
    ...optionalAuditFields(facts),
    summary: summaryOf(checks, narrative),
    checks,
  };
}

export function buildAudit(facts, changes, { now = new Date() } = {}) {
  const errors = [];
  const given = changes?.checks ?? {};
  validateChangeKeys(given, errors);
  const { checks, stats } = mergeChecks(facts, given, errors);
  const narrative =
    typeof changes?.narrative === "string" ? changes.narrative.trim() : "";
  if (!narrative) errors.push("narrative is empty");
  const { answers, planning, notFound } = resolveAnswers(facts, changes);
  validateUnresolvedAnswers(answers, checks, notFound, errors);
  const run = runOf(facts, changes, { now }, errors);
  const audit = assembleAudit(facts, {
    narrative,
    answers,
    planning,
    notFound,
    run,
    checks,
  });
  return { audit, errors, stats };
}
