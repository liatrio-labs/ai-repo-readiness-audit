/**
 * Apply or clear a check skip on an audit findings object (in memory).
 * Used by serve-report.mjs; durable next-audit skips still belong in
 * `.ai-readiness.jsonc` — this only edits the audit JSON artifact.
 */

import { MAX_LEN, clip } from "./verdicts/helpers.mjs";
import { tally } from "./report-data.mjs";

export { MAX_LEN };

const STATUS_COUNT_KEYS = ["pass", "partial", "fail", "na"];

/** Evaluated checks: prefer `checks[]`, fall back to legacy `findings[]`. */
function evaluatedList(findings) {
  if (Array.isArray(findings?.checks)) return findings.checks;
  if (Array.isArray(findings?.findings)) return findings.findings;
  return null;
}

/** Rows that can carry a skip: evaluated checks plus not_evaluated / skipped. */
function skipRows(findings) {
  const evaluated = evaluatedList(findings);
  if (!evaluated) return null;
  const unevaluated = findings.not_evaluated ?? findings.skipped;
  if (!Array.isArray(unevaluated) || unevaluated.length === 0) return evaluated;
  return [...evaluated, ...unevaluated];
}

function findSkipRow(findings, checkId) {
  const rows = skipRows(findings);
  if (!rows) return { error: "Audit has no checks[]", status: 400 };
  const check = rows.find((c) => c && c.id === checkId);
  if (!check) return { error: `Unknown check id: ${checkId}`, status: 404 };
  return { check };
}

/**
 * Recompute summary status counts from checks[] after a skip mutation.
 * Preserves narrative and mode-specific coverage fields (evaluated, total,
 * not_evaluated, …).
 */
export function refreshSummaryCounts(findings) {
  const checks = evaluatedList(findings);
  if (!Array.isArray(checks)) return;
  const applied = tally(checks, true);
  const all = tally(checks, false);

  if (findings.summary && typeof findings.summary === "object") {
    for (const key of STATUS_COUNT_KEYS) {
      findings.summary[key] = applied[key];
    }
    findings.summary.skipped = applied.skipped;
  }

  if (
    findings.summary_without_skips &&
    typeof findings.summary_without_skips === "object"
  ) {
    for (const key of STATUS_COUNT_KEYS) {
      findings.summary_without_skips[key] = all[key];
    }
  }
}

/**
 * @param {object} findings
 * @param {string} id
 * @param {string} reason
 * @returns {{ ok: true, reason: string } | { ok: false, error: string, status: number }}
 */
export function applySkip(findings, id, reason) {
  if (typeof id !== "string" || !id.trim()) {
    return { ok: false, error: "Check id is required", status: 400 };
  }
  const checkId = id.trim();
  const found = findSkipRow(findings, checkId);
  if (found.error) {
    return { ok: false, error: found.error, status: found.status };
  }
  const trimmed = typeof reason === "string" ? reason.trim() : "";
  if (!trimmed) {
    return { ok: false, error: "A reason is required", status: 400 };
  }
  const clipped = clip(trimmed);
  found.check.skip = { reason: clipped };
  syncSkipsApplied(findings, checkId, true);
  refreshSummaryCounts(findings);
  return { ok: true, reason: clipped };
}

/**
 * @param {object} findings
 * @param {string} id
 * @returns {{ ok: true } | { ok: false, error: string, status: number }}
 */
export function clearSkip(findings, id) {
  if (typeof id !== "string" || !id.trim()) {
    return { ok: false, error: "Check id is required", status: 400 };
  }
  const checkId = id.trim();
  const found = findSkipRow(findings, checkId);
  if (found.error) {
    return { ok: false, error: found.error, status: found.status };
  }
  delete found.check.skip;
  syncSkipsApplied(findings, checkId, false);
  refreshSummaryCounts(findings);
  return { ok: true };
}

function syncSkipsApplied(findings, checkId, add) {
  if (!findings.config || typeof findings.config !== "object") return;
  const prev = Array.isArray(findings.config.skips_applied)
    ? findings.config.skips_applied.filter((x) => typeof x === "string")
    : [];
  const set = new Set(prev);
  if (add) set.add(checkId);
  else set.delete(checkId);
  findings.config.skips_applied = [...set].sort();
}
