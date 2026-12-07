/**
 * Build the self-contained HTML report string from an audit findings object.
 * Used by render-report.mjs (CLI write) and serve-report.mjs (localhost serve).
 *
 * Optional `warn` receives mismatch messages that the CLI used to print on
 * stderr; the server can silence or log them.
 */

import { ARM_PHASES, phaseIndexOf } from "./arm-phases.mjs";
import { byOrder, isCheck, numberOf } from "./checks.mjs";
import { enrichCheck, methodLabel } from "./check-explain.mjs";
import {
  NOT_EVALUATED,
  statusKey,
  isSkipped,
  tally,
  scoreOf,
  isActionable as isActionableStatus,
  pickEasyWins,
} from "./report-data.mjs";

/**
 * @param {object} findings
 * @param {{ warn?: (msg: string) => void }} [opts]
 * @returns {string} HTML document
 */

function normalizeFindings(findings) {
  if (!findings.checks && Array.isArray(findings.findings)) {
    findings.checks = findings.findings;
    const m = findings.meta ?? {};
    findings.generated_at = findings.generated_at ?? m.generated;
    findings.target_harnesses = findings.target_harnesses ?? m.harnesses ?? [];
    findings.scope = findings.scope ?? [];
  }
  return findings;
}

function buildNotEvaluatedRows(findings, notEvalLabel) {
  return (findings.not_evaluated ?? findings.skipped ?? []).map((s) =>
    enrichCheck({
      ...s,
      status: notEvalLabel,
      evidence: s.candidate
        ? `${s.note} Unconfirmed candidate: ${s.candidate.status}. ${s.candidate.evidence}`
        : s.note,
      remediation: null,
    }),
  );
}

function groupCheckRows(checks, notEvaluated) {
  const rowsById = new Map();
  const unmapped = [];
  for (const c of [...checks, ...notEvaluated]) {
    if (!isCheck(c.id)) {
      unmapped.push(c);
      continue;
    }
    if (!rowsById.has(c.id)) rowsById.set(c.id, []);
    rowsById.get(c.id).push(c);
  }
  return { rowsById, unmapped };
}

function buildPhasesModel(rowsById) {
  return ARM_PHASES.map((p, i) => {
    const criteria = p.criteria
      .map((cr) => ({
        name: cr.name,
        list: cr.checks.flatMap((id) => rowsById.get(id) ?? []),
      }))
      .filter((cr) => cr.list.length);
    const list = criteria.flatMap((cr) => cr.list);
    return {
      ...p,
      num: i + 1,
      criteria,
      criteriaTotal: p.criteria.length,
      t: tally(list),
      tAll: tally(list, false),
    };
  });
}

function computeOverallTallies(
  checks,
  statuses,
  summary,
  summaryWithoutSkips,
  warn,
) {
  const overallOf = (applySkips, counts, name) => {
    const t = tally(checks, applySkips);
    const mismatch = statuses
      .filter((s) => counts?.[s.key] != null && counts[s.key] !== t[s.key])
      .map((s) => `${s.key} ${counts[s.key]} → ${t[s.key]}`);
    if (mismatch.length) {
      warn(
        `render-report: ${name} counts disagree with checks[]; using checks[] (${mismatch.join(", ")})`,
      );
    }
    return t;
  };
  const overall = overallOf(true, summary, "summary");
  const overallAll = overallOf(
    false,
    summaryWithoutSkips,
    "summary_without_skips",
  );
  return {
    overall,
    overallAll,
    score: scoreOf(overall) ?? 0,
    scoreAll: scoreOf(overallAll) ?? 0,
  };
}

function formatRunTime(seconds) {
  if (!Number.isFinite(seconds)) return null;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h ? `${h}h ${m}m` : m ? `${m}m ${s}s` : `${s}s`;
}

function buildRunMeta(findings) {
  const run = findings.run ?? null;
  const engine =
    run && findings.engine_commit ? findings.engine_commit.slice(0, 7) : null;
  return [
    run ? ["Model", run.model ?? "not recorded"] : null,
    run && formatRunTime(run.duration_seconds)
      ? ["Run time", formatRunTime(run.duration_seconds)]
      : null,
    engine ? ["Engine", engine] : null,
  ].filter(Boolean);
}

function buildScopeMeta(scopeItems) {
  return scopeItems.slice(1).map((item) => {
    const eq = item.indexOf("=");
    if (eq === -1) return { key: item, value: "" };
    const v = item.slice(eq + 1).trim();
    return {
      key: item.slice(0, eq).trim(),
      value: v === "true" ? "Yes" : v === "false" ? "No" : v,
    };
  });
}

function buildConfigPanelState(findings, checks, notEvaluated) {
  const configBlock =
    findings.config && typeof findings.config === "object"
      ? findings.config
      : {};
  const configPath = configBlock.path || ".ai-readiness.jsonc";
  const rowById = new Map([...notEvaluated, ...checks].map((c) => [c.id, c]));
  const skipIds = [
    ...new Set([
      ...(configBlock.skips_applied ?? []),
      ...[...checks, ...notEvaluated].filter(isSkipped).map((c) => c.id),
    ]),
  ].sort(byOrder);
  const configAnswers = Object.entries(
    configBlock.answers_applied ?? {},
  ).filter(([, v]) => v != null);
  const configPaths = Object.entries(configBlock.paths_applied ?? {}).filter(
    ([, e]) => e && (e.paths?.length || e.replace),
  );
  const configWarnings = (configBlock.warnings ?? []).filter(Boolean);
  const discrepancies = (
    Array.isArray(configBlock.answer_discrepancies)
      ? configBlock.answer_discrepancies
      : []
  ).filter((d) => d && typeof d === "object" && d.key);
  const configApplied =
    configAnswers.length + configPaths.length + skipIds.length > 0;
  const hasConfigPanel =
    configApplied || configWarnings.length > 0 || discrepancies.length > 0;
  return {
    configPath,
    rowById,
    skipIds,
    configAnswers,
    configPaths,
    configWarnings,
    discrepancies,
    configApplied,
    hasConfigPanel,
  };
}

function answerText(k, v) {
  return Array.isArray(v)
    ? v.join(", ")
    : k === "monorepo" && v === "no"
      ? "No"
      : String(v);
}

function valueText(v) {
  return v == null || v === ""
    ? "nothing"
    : Array.isArray(v)
      ? v.join(", ") || "nothing"
      : typeof v === "object"
        ? JSON.stringify(v)
        : String(v);
}

function buildHeaderMeta(findings, deterministic) {
  const generatedAt = findings.generated_at
    ? new Date(findings.generated_at).toLocaleString(undefined, {
        dateStyle: "long",
        timeStyle: "short",
      })
    : "unknown";
  const skillVersion =
    typeof findings.skill_version === "string" && findings.skill_version
      ? `v${findings.skill_version}`
      : null;
  const harnesses =
    (findings.target_harnesses ?? []).join(", ") ||
    (deterministic ? "not passed" : "—");
  return { generatedAt, skillVersion, harnesses };
}

function prepareReportInputs(findings) {
  const checks = (findings.checks ?? []).map(enrichCheck);
  const summary = findings.summary ?? {};
  const deterministic = findings.mode === "deterministic";
  const scopeItems = findings.scope ?? [];
  const repoName = scopeItems[0] ?? "";
  return { checks, summary, deterministic, scopeItems, repoName };
}

function findPathFocus(phases) {
  const openPhase = phases.find((p) => p.t.fail > 0 || p.t.partial > 0) ?? null;
  const pathCheck = openPhase
    ? (openPhase.criteria
        .flatMap((cr) => cr.list)
        .find((c) => isActionableStatus(c) && !isSkipped(c)) ?? null)
    : null;
  return { openPhase, pathCheck };
}

function buildLegendStatuses(
  summaryStatuses,
  notEval,
  skip,
  notEvaluated,
  skipIds,
) {
  return [
    ...summaryStatuses,
    ...(notEvaluated.length ? [notEval] : []),
    ...(skipIds.length ? [skip] : []),
  ];
}

function whenNonEmpty(list, html) {
  return list.length ? html : "";
}

function buildReportFragments({
  repoName,
  deterministic,
  skillVersion,
  hasConfigPanel,
  configPath,
  hasSkips,
  viewSwitch,
  narrative,
  notEvaluatedCount,
  esc,
}) {
  return {
    titlePrefix: repoName ? `${esc(repoName)} — ` : "",
    eyebrow: `AI native repo audit${deterministic ? " · Deterministic" : ""}`,
    heading: esc(repoName || "Repository"),
    skillVersionRow: skillVersion
      ? `
      <div><dt>Version</dt><dd>${esc(skillVersion)}</dd></div>`
      : "",
    configMetaRow: hasConfigPanel
      ? `<div><dt>Config</dt><dd><a href="#config">${esc(configPath)}</a></dd></div>`
      : "",
    viewSwitchSlot: hasSkips ? viewSwitch : "",
    narrativeHtml: narrative
      ? `<p class="narrative">${esc(narrative)}</p>`
      : "",
    footerExtra:
      (notEvaluatedCount
        ? " Not-evaluated checks count toward no score."
        : "") +
      (hasSkips
        ? ` Checks skipped in ${esc(configPath)} keep their verdict and count toward no score unless All checks is chosen.`
        : ""),
  };
}

export function buildHtml(findings, { warn = () => {} } = {}) {
  findings = normalizeFindings(findings);

  // ── helpers ───────────────────────────────────────────────────────────────────

  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  // Escape, then show `backtick` spans as inline code. Remediations and evidence
  // name commands, files and keys this way (e.g. `tsc --noEmit`, `permissions:`).
  const escCode = (s) => esc(s).replace(/`([^`\n]+)`/g, "<code>$1</code>");

  const STATUSES = [
    { key: "pass", label: "Pass" },
    { key: "partial", label: "Partial" },
    { key: "fail", label: "Not yet" },
    { key: "na", label: "N/A" },
  ];
  // N/A is excluded from scores, so bars / tiles / legend / filters only show the
  // statuses that move the readiness percentage.
  const SUMMARY_STATUSES = STATUSES.filter((s) => s.key !== "na");
  // Checks a deterministic report did not evaluate. They render greyed out and
  // stay out of every total and score.
  const NOT_EVAL = { key: "not-evaluated", label: NOT_EVALUATED };
  // Checks the repo config set aside; drawn grey and hatched, never in a status color.
  const SKIP = { key: "skipped", label: "Skipped" };
  const STATUS_LABEL = Object.fromEntries(
    [...STATUSES, NOT_EVAL].map((s) => [s.key, s.label]),
  );
  const statusLabel = (s) => STATUS_LABEL[statusKey(s)];

  const icon = (key) =>
    `<svg class="ico" aria-hidden="true"><use href="#i-${key}"/></svg>`;
  const COPY_ICON = `<svg class="fix-copy-icon" viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10.5 3.2V3a1.5 1.5 0 0 0-1.5-1.5H3A1.5 1.5 0 0 0 1.5 3v6A1.5 1.5 0 0 0 3 10.5h.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg><svg class="fix-copied-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

  function pill(status) {
    const k = statusKey(status);
    return `<span class="pill s-${k}">${icon(k)}${esc(statusLabel(status))}</span>`;
  }

  function stackedBar(t, { filterable = false } = {}) {
    const label = SUMMARY_STATUSES.map((s) => `${t[s.key]} ${s.label}`).join(
      ", ",
    );
    const segs = [...SUMMARY_STATUSES, SKIP]
      .filter((s) => t[s.key] > 0)
      .map((s) => {
        const canFilter =
          filterable && SUMMARY_STATUSES.some((x) => x.key === s.key);
        const filterAttrs = canFilter
          ? ` data-filter="${s.key}" tabindex="0" role="button" aria-pressed="false" aria-label="${esc(`${t[s.key]} ${s.label}`)}"`
          : "";
        return `<span class="seg s-${s.key}" style="flex-grow:${t[s.key]}" data-tip="${t[s.key]} ${s.label}"${filterAttrs}></span>`;
      })
      .join("");
    const cls = filterable ? "bar bar-filter" : "bar";
    const aria = filterable ? `${label}. Click a segment to filter.` : label;
    return `<div class="${cls}" role="${filterable ? "group" : "img"}" aria-label="${esc(aria)}">${segs}</div>`;
  }

  // Why-it-matters: enrichCheck already fills `why`; keep a thin fallback for
  // not_evaluated rows that skip enrichment.
  function whyText(c) {
    if (typeof c.why === "string" && c.why.trim()) return c.why.trim();
    return enrichCheck(c).why;
  }

  function methodChip(c) {
    const m = methodLabel(c.method ?? enrichCheck(c).method);
    const sparkle = m.sparkle
      ? `<span class="method-sparkle" aria-hidden="true">✨</span>`
      : "";
    return `<span class="method ${m.cls}" title="How this check was scored">${sparkle}${esc(m.text)}</span>`;
  }

  // T-shirt size for the work a remediation takes; hover shows band + why (CSS tip via data-tip —
  // native title= is too easy to miss next to cursor: help).
  function effortChip(c) {
    if (!isActionableStatus(c) || isSkipped(c)) return "";
    const e = c.effort;
    if (!e?.size) return "";
    const tip = [e.band, e.why].filter(Boolean).join(" — ");
    if (!tip) return `<span class="effort-size">${esc(e.size)}</span>`;
    return `<span class="effort-size" tabindex="0" data-tip="${esc(tip)}" aria-label="Effort ${esc(e.size)}: ${esc(tip)}">${esc(e.size)}</span>`;
  }

  function explainDetails(c) {
    const checked = c.checked ?? "";
    const found = c.found ?? c.evidence ?? "";
    const verdict = c.verdict_why ?? "";
    if (!checked && !found && !verdict) return "";
    return `<details class="how-scored">
                <summary>Show what we checked</summary>
                <dl class="facets">
                  <div class="facet"><dt>Checked</dt><dd>${esc(checked)}</dd></div>
                  <div class="facet"><dt>Found</dt><dd>${esc(found)}</dd></div>
                  <div class="facet"><dt>Verdict</dt><dd>${esc(verdict)}</dd></div>
                </dl>
              </details>`;
  }

  const ACTIONABLE_RANK = {
    fail: 0,
    partial: 1,
    pass: 2,
    na: 3,
    [NOT_EVAL.key]: 4,
    [SKIP.key]: 5,
  };

  function miniCounts(t) {
    return [...STATUSES, NOT_EVAL, SKIP]
      .filter((s) => t[s.key] > 0)
      .map(
        (s) =>
          `<span class="mini s-${s.key}">${icon(s.key)}${t[s.key]}<span class="sr"> ${s.label}</span></span>`,
      )
      .join("");
  }

  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const checkCount = (t) =>
    plural(t.total, "check") +
    (t.skipped ? ` · ${t.skipped} skipped` : "") +
    (t[NOT_EVAL.key] ? ` · ${t[NOT_EVAL.key]} not evaluated` : "");

  // ── data preparation ──────────────────────────────────────────────────────────

  const { checks, summary, deterministic, scopeItems, repoName } =
    prepareReportInputs(findings);

  const notEvaluated = buildNotEvaluatedRows(findings, NOT_EVAL.label);

  // Headline counts come from checks[] so the report can't contradict itself.
  // Two views when the config skipped evaluated checks: skips applied (skipped
  // checks left out, like summary) and all checks (like summary_without_skips).
  // A summary that disagrees is reported on stderr, not in the HTML.
  const hasSkips = checks.some(isSkipped);
  const { overall, overallAll, score, scoreAll } = computeOverallTallies(
    checks,
    STATUSES,
    summary,
    findings.summary_without_skips,
    warn,
  );

  // Content for both views; one copy when nothing is skipped or they match.
  const views = (applied, all, tag = "span") =>
    !hasSkips || applied === all
      ? applied
      : `<${tag} class="v-skips">${applied}</${tag}><${tag} class="v-all">${all}</${tag}>`;

  const { generatedAt, skillVersion, harnesses } = buildHeaderMeta(
    findings,
    deterministic,
  );

  // Run metadata (audit schema 2+): which model scored the report, how long it
  // took and which engine wrote it, so two reports can be compared. Older
  // reports have no run block and show none of these rows, not even Engine,
  // although they may carry engine_commit.
  const runMeta = buildRunMeta(findings);
  const scopeMeta = buildScopeMeta(scopeItems);

  const { rowsById, unmapped } = groupCheckRows(checks, notEvaluated);
  const byNumber = (a, b) => Number(a.number) - Number(b.number);

  const phases = buildPhasesModel(rowsById);

  // ── applied config ────────────────────────────────────────────────────────────

  const {
    configPath,
    rowById,
    skipIds,
    configAnswers,
    configPaths,
    configWarnings,
    discrepancies,
    configApplied,
    hasConfigPanel,
  } = buildConfigPanelState(findings, checks, notEvaluated);

  const ANSWER_LABEL = {
    harnesses: "Harnesses",
    monorepo: "Monorepo",
    ai_review: "AI review",
    ai_review_model: "AI review model",
    planning_workflow: "Planning workflow",
    sdd: "SDD",
    sdd_specs: "SDD specs",
    sdd_lifecycle: "SDD lifecycle",
    error_tickets: "Error tickets",
    code_health: "Code health",
    required_checks: "Required checks",
    secret_scanning: "Secret scanning",
  };
  const skipTitle = `Set aside in ${configPath}: the verdict is kept but left out of the scores`;
  // "⊘ Skipped · <reason>", set in the check's title line.
  const skipChip = (c) =>
    `<span class="skip-chip s-${SKIP.key}" title="${esc(skipTitle)}"><span class="skip-chip-label">${icon(SKIP.key)}${SKIP.label}</span><span class="skip-chip-reason">${esc(c.skip.reason ?? "no reason given")}</span></span>`;

  // ARM phase colors, one per phase in journey order.
  const PHASE_COLOR = [
    "#2a7f5f",
    "#2471ad",
    "#5b4bc4",
    "#b05d14",
    "#a83254",
    "#3f7d12",
  ];
  const pcStyle = (num) =>
    PHASE_COLOR[num - 1] ? ` style="--pc:${PHASE_COLOR[num - 1]}"` : "";

  // A CSS-only switch between the two views; no script.
  const VIEW_SWITCH = `<div class="view-switch" role="radiogroup" aria-label="Scores">
        <input type="radio" name="view" id="view-skips" checked><label for="view-skips">Skips applied</label>
        <input type="radio" name="view" id="view-all"><label for="view-all">All checks</label>
      </div>`;

  // ── HTML ──────────────────────────────────────────────────────────────────────

  // A remediation block with a copy button in its top-right corner, so the fix
  // can be pasted into an AI. The button copies the raw text, backticks included.
  function fixBlock(label, text) {
    return `<div class="fix"><span class="fix-label">${label}</span><p>${escCode(text)}</p><button type="button" class="fix-copy" data-copy="${esc(text)}" aria-label="Copy ${label.toLowerCase()}" title="Copy ${label.toLowerCase()}">${COPY_ICON}</button></div>`;
  }

  // Skip edit controls stay hidden until serve-report confirms interactive mode
  // (html.interactive-skips). Static / shared HTML looks unchanged.
  function skipAction(c) {
    const skipped = isSkipped(c);
    const actionable = isActionableStatus(c);
    if (!skipped && !actionable) return "";
    if (skipped) {
      return `<button type="button" class="skip-action skip-clear" data-skip-clear="${esc(c.id)}" aria-label="Remove skip for #${esc(c.number)}">Apply again</button>`;
    }
    return `<button type="button" class="skip-action skip-mark" data-skip-mark="${esc(c.id)}" aria-label="Mark #${esc(c.number)} as does not apply">Doesn't apply</button>`;
  }

  function renderCheck(c) {
    // An N/A only carries a remediation for a recommended check: a suggestion, not a defect.
    const rem = c.remediation
      ? fixBlock(
          c.status === "N/A" ? "Suggestion" : "Remediation",
          c.remediation,
        )
      : "";
    const skipped = isSkipped(c);
    const id = ` id="check-${esc(c.number)}"`;
    const why = whyText(c) ? `<p class="why">${esc(whyText(c))}</p>` : "";
    const found = c.found ?? c.evidence ?? "";
    const checkIdAttr = c.id ? ` data-check-id="${esc(c.id)}"` : "";
    return `
          <li class="check s-${statusKey(c.status)}${skipped ? " is-skipped" : ""}" data-check="${esc(c.number)}"${checkIdAttr} data-status="${statusKey(c.status)}" data-method="${esc(c.method ?? "")}"${id}>
            ${pill(c.status)}
            <div class="check-main">
              <div class="check-head">
                ${methodChip(c)}
                <span class="check-num">#${esc(c.number)}</span>
                <h4>${esc(c.title)}</h4>${effortChip(c)}${
                  skipped
                    ? `
                ${skipChip(c)}`
                    : ""
                }
                ${skipAction(c)}
              </div>
              ${why}
              <p class="evidence">${escCode(found)}</p>
              ${explainDetails(c)}
              ${rem}
            </div>
          </li>`;
  }

  function bucketSummary(rest) {
    const t = tally(rest, false);
    const bits = [];
    if (t.pass) bits.push(`${t.pass} passed`);
    if (t.na) bits.push(`${t.na} N/A`);
    if (t[NOT_EVAL.key]) bits.push(`${t[NOT_EVAL.key]} not evaluated`);
    if (t.skipped) bits.push(`${t.skipped} skipped`);
    return bits.join(", ") || plural(rest.length, "check");
  }

  function renderCriterion(name, list) {
    const sorted = [...list].sort((a, b) => {
      const ra = ACTIONABLE_RANK[statusKey(a.status)] ?? 9;
      const rb = ACTIONABLE_RANK[statusKey(b.status)] ?? 9;
      return ra - rb || byNumber(a, b);
    });
    const open = sorted.filter(isActionableStatus);
    const rest = sorted.filter((c) => !isActionableStatus(c));
    const restBucket = rest.length
      ? `
        <details class="collapsed-bucket">
          <summary>Hidden by default · ${esc(bucketSummary(rest))}</summary>
          <ol class="checks">${rest.map(renderCheck).join("")}
          </ol>
        </details>`
      : "";
    return `
      <article class="criterion${list.length && list.every(isSkipped) ? " all-skipped" : ""}">
        <header class="crit-head">
          <h3>${esc(name)}</h3>
          <span class="crit-counts">${views(miniCounts(tally(list)), miniCounts(tally(list, false)))}</span>
        </header>
        <ol class="checks">${open.map(renderCheck).join("")}
        </ol>${restBucket}
      </article>`;
  }

  const pct = (t) => {
    const s = scoreOf(t);
    return s === null ? "—" : `${s}%`;
  };

  function renderPhaseHead(num, name, tagline, t, tAll) {
    return `
      <header class="phase-head">
        <span class="phase-num">${esc(num)}</span>
        <div class="phase-title">
          <h2>${esc(name)}</h2>
          ${tagline ? `<p>${esc(tagline)}</p>` : ""}
        </div>
        <div class="phase-score">
          <span class="phase-pct">${views(pct(t), pct(tAll))}</span>
          <span class="phase-sub">${views(checkCount(t), checkCount(tAll))}</span>
        </div>
      </header>`;
  }

  const shown = (t) => t.total + t.skipped + t[NOT_EVAL.key];
  const journeyBar = (t) =>
    t.total === 0 ? `<span class="bar bar-empty"></span>` : stackedBar(t);

  const overviewRows = phases
    .map((p) => {
      const empty = shown(p.t) === 0;
      return `
        <li>
          <${empty ? "div" : `a href="#phase-${p.num}"`} class="journey-row${empty ? " is-empty" : ""}"${pcStyle(p.num)}>
            <span class="phase-num">${p.num}</span>
            <span class="journey-name"><strong>${esc(p.name)}</strong><span>${esc(p.tagline)}</span></span>
            <span class="journey-bar">
              ${views(journeyBar(p.t), journeyBar(p.tAll))}
              <span class="journey-meta">${empty ? "No checks map here yet" : `${views(checkCount(p.t), checkCount(p.tAll))} · ${p.criteria.length} of ${p.criteriaTotal} criteria covered`}</span>
            </span>
            <span class="journey-pct">${views(pct(p.t), pct(p.tAll))}</span>
          </${empty ? "div" : "a"}>
        </li>`;
    })
    .join("");

  const phaseSections = phases
    .filter((p) => shown(p.t) > 0)
    .map(
      (p) => `
    <section class="phase full-only" id="phase-${p.num}"${pcStyle(p.num)}>
      ${renderPhaseHead(p.num, p.name, p.tagline, p.t, p.tAll)}
      ${p.criteria.map((cr) => renderCriterion(cr.name, cr.list)).join("")}
    </section>`,
    )
    .join("");

  const unmappedSection = whenNonEmpty(
    unmapped,
    `
    <section class="phase full-only" id="phase-unmapped">
      ${renderPhaseHead("?", "Unmapped", "Checks with no ARM criterion assigned yet", tally(unmapped), tally(unmapped, false))}
      ${renderCriterion("Unmapped checks", unmapped)}
    </section>`,
  );

  // Full report: once you scroll past the ARM journey card, a menu of the
  // numbered phases appears beside the page. It floats over the margin and
  // takes no room, so the page lays out exactly as without it: a panel with
  // names on wide screens, a rail of phase numbers on medium ones, a bar across
  // the top on narrow ones.
  const navPhases = phases.filter((p) => shown(p.t) > 0);
  const navItem = (p) => `
      <li><a href="#phase-${p.num}" class="phase-nav-link" title="${esc(p.name)}"${pcStyle(p.num)}>
        <span class="phase-num">${esc(p.num)}</span>
        <span class="phase-nav-name">${esc(p.name)}</span>
        <span class="phase-nav-pct">${views(pct(p.t), pct(p.tAll))}</span>
      </a></li>`;
  const phaseNav = whenNonEmpty(
    navPhases,
    `
  <nav class="phase-nav full-only" id="phase-nav" aria-label="Phases">
    <ol>${navPhases.map(navItem).join("")}
    </ol>
  </nav>`,
  );

  const easyWins = pickEasyWins(checks);
  const { openPhase, pathCheck } = findPathFocus(phases);

  function renderFixCard(c, i) {
    const phaseName = ARM_PHASES[phaseIndexOf(c)]?.name ?? c.section ?? "";
    const rem = c.remediation ? fixBlock("Remediation", c.remediation) : "";
    return `
      <article class="fix-card s-${statusKey(c.status)}">
        <div class="fix-card-top">
          <span class="fix-card-rank">Fix ${i + 1}</span>
          ${pill(c.status)}${effortChip(c)}
        </div>
        <h3>#${esc(c.number)} ${esc(c.title)}</h3>
        <p class="fix-card-meta">${esc(phaseName)}</p>
        ${whyText(c) ? `<p class="why">${esc(whyText(c))}</p>` : ""}
        ${rem}
        <a class="jump" href="#check-${esc(c.number)}" data-jump-check="${esc(c.number)}">Open in full report →</a>
      </article>`;
  }

  function renderFixNext() {
    const cards = easyWins.length
      ? `<div class="fix-grid">${easyWins.map(renderFixCard).join("")}
    </div>`
      : `<p class="fix-next-intro">Nothing to fix — every scored check is Pass or N/A.</p>`;
    const hint =
      openPhase && pathCheck
        ? `<aside class="path-hint" id="path-hint">
      <span class="label">Stay on path</span>
      <p><strong>${esc(openPhase.name)}</strong> is the earliest phase still open (${pct(openPhase.t)}). Clearing <a href="#check-${esc(pathCheck.number)}" data-jump-check="${esc(pathCheck.number)}">#${esc(pathCheck.number)} ${esc(pathCheck.title)}</a> keeps the journey honest before chasing later-phase wins.</p>
    </aside>`
        : openPhase
          ? `<aside class="path-hint" id="path-hint">
      <span class="label">Stay on path</span>
      <p><strong>${esc(openPhase.name)}</strong> is the earliest phase still open (${pct(openPhase.t)}).</p>
    </aside>`
          : "";
    return `
  <section class="card fix-next fix-next-only" id="fix-next" aria-label="Next fixes">
    <div class="fix-next-top">
      <h2 class="card-title">Do these three now</h2>
    </div>
    <p class="fix-next-intro">Smallest effort first (when sized) — short remediations you can finish one at a time. The path hint below keeps you oriented to the earliest unfinished phase.</p>
    ${cards}
    ${hint}
  </section>`;
  }

  const MODE_BAR = `
  <div class="mode-bar">
    <div class="mode-switch" role="group" aria-label="Report mode">
      <button type="button" id="mode-fix-next" aria-pressed="true">Fix next</button>
      <button type="button" id="mode-full" aria-pressed="false">Full report</button>
    </div>
    <div class="filter-chip-row" aria-label="Status filters">
      <span class="sr">Filter by status</span>
      <button type="button" class="filter-chip s-pass" data-filter="pass" aria-pressed="false">${icon("pass")}Pass</button>
      <button type="button" class="filter-chip s-partial" data-filter="partial" aria-pressed="false">${icon("partial")}Partial</button>
      <button type="button" class="filter-chip s-fail" data-filter="fail" aria-pressed="false">${icon("fail")}Not yet</button>
      <button type="button" class="filter-clear" id="filter-clear" hidden>Clear filters</button>
    </div>
  </div>`;

  function heroNote(t) {
    const counted = notEvaluated.length
      ? `${t.total + t.skipped} of ${t.total + t.skipped + notEvaluated.length} checks evaluated`
      : plural(t.total, "check");
    return `${counted}${t.skipped ? ` · ${t.skipped} skipped` : ""}`;
  }

  const tiles = SUMMARY_STATUSES.map(
    (s) => `
          <div class="tile s-${s.key}" role="button" tabindex="0" data-filter="${s.key}" aria-pressed="false">
            <span class="tile-label s-${s.key}">${icon(s.key)}${s.label}</span>
            <span class="tile-value">${views(String(overall[s.key]), String(overallAll[s.key]))}</span>
          </div>`,
  ).join("");

  function renderConfigPanel() {
    if (!hasConfigPanel) return "";
    const group = (title, body) => `
      <div class="config-group">
        <h3>${title}</h3>
        ${body}
      </div>`;
    const answers = configAnswers.length
      ? group(
          "Answers",
          `<dl>${configAnswers
            .map(
              ([k, v]) =>
                `<dt>${esc(ANSWER_LABEL[k] ?? k)}</dt><dd>${esc(answerText(k, v))}</dd>`,
            )
            .join("")}</dl>`,
        )
      : "";
    const paths = configPaths.length
      ? group(
          "Search paths",
          `<dl>${configPaths
            .map(([k, e]) => {
              const list = e.paths?.length
                ? e.paths.map((p) => `<code>${esc(p)}</code>`).join(", ")
                : "none";
              return `<dt><code>${esc(k)}</code></dt><dd>${list} <span class="config-mode">${e.replace ? "replaces built-in" : "added"}</span></dd>`;
            })
            .join("")}</dl>`,
        )
      : "";
    const skipItems = skipIds
      .map((id) => {
        const c = rowById.get(id);
        const n = c?.number ?? numberOf(id);
        if (!c)
          return `<li><span></span><span><span class="check-num">#${esc(n)}</span> <span class="config-mode">not in this report</span></span></li>`;
        const reason =
          isSkipped(c) && c.skip.reason
            ? `<span class="config-mode">${esc(c.skip.reason)}</span>`
            : "";
        return `<li><span class="config-status s-${statusKey(c.status)}" title="Scanner verdict: ${esc(statusLabel(c.status))}">${icon(statusKey(c.status))}<span class="sr">${esc(statusLabel(c.status))}</span></span><span><a href="#check-${esc(n)}"><span class="check-num">#${esc(n)}</span> ${esc(c.title)}</a>${reason}</span></li>`;
      })
      .join("");
    // Collapsed by default: the list can grow long, and the rows below already carry each reason.
    const skipsGroup = skipIds.length
      ? `
      <details class="config-group config-skips">
        <summary><h3>Skipped checks</h3><span class="config-count">${skipIds.length}</span><span class="config-toggle" aria-hidden="true"></span></summary>
        <ul class="config-checks">${skipItems}</ul>
      </details>`
      : "";
    const discrepancyItems = discrepancies
      .map(
        (d) => `<li><strong>${esc(ANSWER_LABEL[d.key] ?? d.key)}</strong>
          <span>Answer: ${esc(d.answer == null ? "none" : answerText(d.key, d.answer))}${d.source ? ` <span class="config-mode">(${esc(d.source)})</span>` : ""}</span>
          <span>Scan found: ${esc(valueText(d.found))}</span>${
            d.note
              ? `
          <span class="config-mode">${esc(d.note)}</span>`
              : ""
          }</li>`,
      )
      .join("");
    const discrepancyGroup = discrepancies.length
      ? group(
          "Answers that don't match the scan",
          `<ul class="config-discrepancies">${discrepancyItems}</ul>`,
        )
      : "";
    // A long list (e.g. every key missing from an old config) starts collapsed.
    const warnings = configWarnings.length
      ? `
    <details class="config-warnings"${configWarnings.length <= 5 ? " open" : ""}>
      <summary>${plural(configWarnings.length, "warning")} from loading the config</summary>
      <ul>${configWarnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>
    </details>`
      : "";
    const skipText = skipIds.length
      ? " Skipped checks keep the scanner's verdict and are left out of the scores; choose All checks above to count them."
      : "";
    const intro = configApplied
      ? `Settings from this file changed how the audit ran.${skipText}`
      : discrepancies.length
        ? "Nothing in this file changed the results; see the notes below."
        : "Nothing in this file changed the results; the notes below explain what was ignored.";
    return `
  <section class="card config full-only" id="config" aria-label="Applied config">
    <div class="config-top">
      <h2 class="card-title">Applied config</h2>
      <code class="config-path">${esc(configPath)}</code>
    </div>
    <p class="config-intro">${intro}</p>
    ${
      answers || paths || skipsGroup || discrepancyGroup
        ? `<div class="config-grid">${answers}${paths}${skipsGroup}${discrepancyGroup}
    </div>`
        : ""
    }${warnings}
  </section>`;
  }

  const legend = buildLegendStatuses(
    SUMMARY_STATUSES,
    NOT_EVAL,
    SKIP,
    notEvaluated,
    skipIds,
  )
    .map(
      (s) =>
        `<span class="legend-item"><span class="swatch s-${s.key}"></span>${s.label}</span>`,
    )
    .join("");

  const {
    titlePrefix,
    eyebrow,
    heading,
    skillVersionRow,
    configMetaRow,
    viewSwitchSlot,
    narrativeHtml,
    footerExtra,
  } = buildReportFragments({
    repoName,
    deterministic,
    skillVersion,
    hasConfigPanel,
    configPath,
    hasSkips,
    viewSwitch: VIEW_SWITCH,
    narrative: summary.narrative,
    notEvaluatedCount: notEvaluated.length,
    esc,
  });

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${titlePrefix}AI Native Repo Audit</title>
<script>
(function () {
  try {
    var theme = localStorage.getItem("ai-readiness-theme");
    if (theme === "light" || theme === "dark") document.documentElement.setAttribute("data-theme", theme);
  } catch (e) {}
})();
</script>
<style>
  :root {
    color-scheme: light;
    --page: #f4f4f1;
    --surface: #fcfcfb;
    --surface-2: #f4f4f1;
    --ink: #0b0b0b;
    --ink-2: #52514e;
    --muted: #7a7873;
    --hairline: rgba(11, 11, 11, 0.10);
    --track: #e1e0d9;
    --accent: #3d7c3a;
    --pass: #3d7c3a;
    --partial: #9a6540;
    --not-yet: #6f6c64;
    --na: #7a7873;
    --tint: 16%;
    --hatch: rgba(11, 11, 11, 0.06);
    --shadow: 0 1px 2px rgba(11, 11, 11, 0.04), 0 4px 16px rgba(11, 11, 11, 0.04);
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      color-scheme: dark;
      --page: #0d0d0d;
      --surface: #1a1a19;
      --surface-2: #222220;
      --ink: #f0efec;
      --ink-2: #c3c2b7;
      --muted: #898781;
      --hairline: rgba(255, 255, 255, 0.10);
      --track: #2c2c2a;
      --accent: #74b86a;
      --pass: #74b86a;
      --partial: #d4a078;
      --not-yet: #a8a49c;
      --na: #898781;
      --tint: 22%;
      --hatch: rgba(255, 255, 255, 0.065);
      --shadow: none;
    }
  }
  :root[data-theme="dark"] {
    color-scheme: dark;
    --page: #0d0d0d;
    --surface: #1a1a19;
    --surface-2: #222220;
    --ink: #f0efec;
    --ink-2: #c3c2b7;
    --muted: #898781;
    --hairline: rgba(255, 255, 255, 0.10);
    --track: #2c2c2a;
    --accent: #74b86a;
    --pass: #74b86a;
    --partial: #d4a078;
    --not-yet: #a8a49c;
    --na: #898781;
    --tint: 22%;
    --hatch: rgba(255, 255, 255, 0.065);
    --shadow: none;
  }

  *, *::before, *::after { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--page);
    color: var(--ink);
    font: 15px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  h1, h2, h3, h4, p { margin: 0; }
  a { color: inherit; text-decoration: none; }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  .wrap { max-width: 1080px; margin: 0 auto; padding: 0 24px; }

  /* status color is one Liatrio green, dark to light, so a low score reads as a path, not a grade;
     it is carried by marks only and text stays in ink */
  .s-pass    { --status: var(--pass); }
  .s-partial { --status: var(--partial); }
  .s-fail    { --status: var(--not-yet); }
  .s-na      { --status: var(--na); }
  .s-not-evaluated { --status: var(--muted); }
  .check.s-not-evaluated { opacity: .62; }
  .check.s-not-evaluated .pill { background: transparent; box-shadow: inset 0 0 0 1px var(--hairline); }
  /* skipped by config: grey and hatched, never a status color; the scanner's verdict
     stays readable beside it. "All checks" brings the colors back. */
  .s-skipped { --status: var(--muted); }
  .check.is-skipped, .criterion.all-skipped .crit-head, .seg.s-skipped, .swatch.s-skipped {
    background-image: repeating-linear-gradient(135deg, var(--hatch) 0 1px, transparent 1px 8px);
  }
  .seg.s-skipped, .swatch.s-skipped { background-color: var(--track); background-image: repeating-linear-gradient(135deg, color-mix(in srgb, var(--muted) 55%, transparent) 0 1.5px, transparent 1.5px 4px); }
  /* the verdict pill stays readable but grey while skipped */
  .check.is-skipped > .pill { background: color-mix(in srgb, var(--muted) 16%, transparent); color: var(--ink-2); }
  .check.is-skipped > .pill .ico { color: var(--muted); }
  .check.is-skipped h4 { color: var(--ink-2); flex: 0 1 auto; }
  /* Skips-applied view: collapse to title + skip chip (why / evidence / fix stay in All checks). */
  .check.is-skipped { align-items: center; padding-top: 12px; padding-bottom: 12px; }
  .check.is-skipped .why,
  .check.is-skipped .evidence,
  .check.is-skipped .how-scored,
  .check.is-skipped .fix { display: none; }
  .check.is-skipped .evidence, .check.is-skipped .fix { color: var(--muted); }
  .check.is-skipped .fix p { color: var(--muted); }
  .check.is-skipped .fix { background: transparent; border-left: 2px solid var(--hairline); padding-left: 13px; }
  .skip-chip { display: inline-flex; align-items: stretch; max-width: 100%; border: 1px dashed var(--muted); border-radius: 8px; font-size: 12.5px; line-height: 1.4; overflow: hidden; }
  .skip-chip-label { display: inline-flex; align-items: center; gap: 5px; flex-shrink: 0; padding: 2px 8px 2px 7px; font-weight: 600; color: var(--ink-2); background: color-mix(in srgb, var(--muted) 14%, transparent); }
  .skip-chip-label .ico { width: 12px; height: 12px; }
  .skip-chip-reason { padding: 2px 9px; color: var(--ink); min-width: 0; overflow-wrap: anywhere; }
  .criterion.all-skipped { background: transparent; border-style: dashed; border-color: color-mix(in srgb, var(--muted) 55%, transparent); box-shadow: none; }
  .criterion.all-skipped .crit-head { background-color: transparent; }
  .criterion.all-skipped .crit-head h3 { color: var(--ink-2); }
  /* Skipped rows always keep the hatch — even inside all-skipped criteria — so a
     lone interactive skip matches a fully-skipped criterion when filters hide peers. */
  :root:has(#view-all:checked) .check.is-skipped { background-image: none; }
  :root:has(#view-all:checked) .criterion.all-skipped { background: var(--surface); border: 1px solid var(--hairline); box-shadow: var(--shadow); }
  :root:has(#view-all:checked) .criterion.all-skipped .crit-head { background: var(--surface-2); }
  :root:has(#view-all:checked) .criterion.all-skipped .crit-head h3 { color: var(--ink); }
  :root:has(#view-all:checked) .check.is-skipped h4 { color: var(--ink); }
  :root:has(#view-all:checked) .check.is-skipped > .pill { background: color-mix(in srgb, var(--status) var(--tint), transparent); color: var(--ink); }
  :root:has(#view-all:checked) .check.is-skipped > .pill .ico { color: var(--status); }
  :root:has(#view-all:checked) .check.is-skipped .why,
  :root:has(#view-all:checked) .check.is-skipped .evidence,
  :root:has(#view-all:checked) .check.is-skipped .how-scored,
  :root:has(#view-all:checked) .check.is-skipped .fix { display: revert; }
  :root:has(#view-all:checked) .check.is-skipped .evidence { color: var(--ink-2); }
  :root:has(#view-all:checked) .check.is-skipped .fix { background: var(--surface-2); border-left: 3px solid var(--status); padding-left: 12px; }
  :root:has(#view-all:checked) .check.is-skipped .fix p { color: var(--ink); }

  /* two score views; without :has() support the default view stays */
  .v-skips { display: contents; }
  .v-all { display: none; }
  :root:has(#view-all:checked) .v-skips { display: none; }
  :root:has(#view-all:checked) .v-all { display: contents; }
  .view-switch { display: inline-flex; align-self: flex-start; gap: 2px; margin-top: 10px; padding: 2px; border-radius: 999px; background: var(--surface-2); border: 1px solid var(--hairline); font-size: 12px; }
  .view-switch input { position: absolute; opacity: 0; pointer-events: none; }
  .view-switch label { padding: 3px 10px; border-radius: 999px; cursor: pointer; color: var(--ink-2); font-weight: 600; }
  .view-switch input:checked + label { background: var(--surface); color: var(--ink); box-shadow: 0 0 0 1px var(--hairline); }
  .view-switch input:focus-visible + label { outline: 2px solid var(--accent); outline-offset: 1px; }
  .ico { width: 14px; height: 14px; flex-shrink: 0; color: var(--status); }

  /* ── masthead ── */
  .masthead { position: relative; padding: 48px 52px 28px 0; }
  .theme-toggle {
    position: absolute; top: 48px; right: 0;
    width: 34px; height: 34px; padding: 0; border-radius: 999px;
    border: 1px solid var(--hairline); background: var(--surface); color: var(--ink-2);
    box-shadow: var(--shadow); cursor: pointer; display: grid; place-items: center;
  }
  .theme-toggle:hover { color: var(--ink); background: var(--surface-2); }
  .theme-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .theme-toggle svg { width: 16px; height: 16px; display: block; }
  .theme-toggle .theme-sun { display: none; }
  :root[data-theme="dark"] .theme-toggle .theme-moon { display: none; }
  :root[data-theme="dark"] .theme-toggle .theme-sun { display: block; }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) .theme-toggle .theme-moon { display: none; }
    :root:not([data-theme="light"]) .theme-toggle .theme-sun { display: block; }
  }
  .eyebrow { font-size: 12px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--accent); }
  .masthead h1 { font-size: 34px; line-height: 1.15; font-weight: 700; letter-spacing: -.02em; margin-top: 6px; overflow-wrap: anywhere; }
  .meta { display: flex; flex-wrap: wrap; gap: 6px 22px; margin: 14px 0 0; }
  .meta div { display: flex; gap: 6px; font-size: 13px; }
  .meta dt { color: var(--muted); }
  .meta dd { margin: 0; color: var(--ink-2); font-weight: 500; }

  /* ── cards ── */
  .card {
    background: var(--surface);
    border: 1px solid var(--hairline);
    border-radius: 14px;
    box-shadow: var(--shadow);
  }
  .card-title { font-size: 13px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); }

  /* ── summary ── */
  .summary { display: grid; grid-template-columns: minmax(200px, 260px) 1fr; }
  .hero { padding: 28px; border-right: 1px solid var(--hairline); display: flex; flex-direction: column; justify-content: center; }
  .hero-value { font-size: 64px; line-height: 1; font-weight: 650; letter-spacing: -.03em; margin: 10px 0 8px; }
  .hero-note { font-size: 13px; color: var(--muted); }
  .summary-body { padding: 28px; display: flex; flex-direction: column; gap: 20px; min-width: 0; }
  .tiles { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
  .tile { background: var(--surface-2); border-radius: 10px; padding: 12px 14px; display: flex; flex-direction: column; gap: 2px; cursor: pointer; border: 1px solid transparent; transition: border-color .12s, box-shadow .12s; }
  .tile:hover { border-color: var(--hairline); }
  .tile.is-filter-on { border-color: color-mix(in srgb, var(--status) 50%, var(--hairline)); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--status) 25%, transparent); }
  .tile:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .tile-label { display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--ink-2); }
  .tile-value { font-size: 26px; font-weight: 650; letter-spacing: -.01em; }
  .narrative { color: var(--ink-2); font-size: 15px; max-width: 72ch; }

  /* ── modes, filters, fix-next ── */
  .mode-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin: 20px 0 8px; }
  .mode-switch { display: inline-flex; gap: 2px; padding: 3px; border-radius: 999px; background: var(--surface); border: 1px solid var(--hairline); box-shadow: var(--shadow); font-size: 13px; }
  .mode-switch button { appearance: none; border: 0; background: transparent; cursor: pointer; padding: 7px 14px; border-radius: 999px; font: inherit; font-weight: 650; color: var(--ink-2); }
  .mode-switch button[aria-pressed="true"] { background: var(--surface-2); color: var(--ink); box-shadow: inset 0 0 0 1px var(--hairline); }
  .mode-switch button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .filter-chip-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 13px; color: var(--ink-2); }
  .filter-chip { appearance: none; border: 1px solid var(--hairline); background: var(--surface); border-radius: 999px; padding: 4px 10px; cursor: pointer; font: inherit; font-weight: 600; color: var(--ink-2); display: inline-flex; align-items: center; gap: 6px; }
  .filter-chip[aria-pressed="true"] { color: var(--ink); border-color: color-mix(in srgb, var(--status) 55%, var(--hairline)); background: color-mix(in srgb, var(--status) 14%, var(--surface)); }
  .filter-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .filter-clear { appearance: none; border: 0; background: transparent; color: var(--muted); font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; text-decoration: underline; text-underline-offset: 2px; padding: 4px 2px; }
  .filter-clear:hover { color: var(--ink); }
  .filter-clear[hidden] { display: none; }
  .bar.bar-filter .seg { cursor: pointer; }
  .bar.bar-filter .seg.is-filter-on { outline: 2px solid var(--ink); outline-offset: 2px; z-index: 1; }
  .bar.bar-filter .seg:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  body.mode-fix-next .full-only { display: none !important; }
  body.mode-full .fix-next-only { display: none !important; }
  .fix-next { margin-top: 20px; padding: 24px 28px 28px; }
  .fix-next-top { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 10px 20px; align-items: baseline; }
  .fix-next-intro { font-size: 14px; color: var(--ink-2); margin-top: 6px; max-width: 72ch; }
  .fix-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; margin-top: 18px; }
  .fix-card { background: var(--surface-2); border: 1px solid var(--hairline); border-radius: 12px; padding: 16px; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
  .fix-card-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .effort-size {
    position: relative; display: inline-flex; align-items: center; padding: 1px 8px;
    border: 1px solid var(--hairline); border-radius: 999px;
    font: 600 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums;
    color: var(--ink-2); cursor: help;
  }
  /* Open below the chip. Criterion used to use overflow:hidden (rounded corners); that clipped tips.
     Fix-next chips sit on the left of a card → grow right. Check-row chips sit on the right → grow left. */
  .effort-size[data-tip]:hover::after, .effort-size[data-tip]:focus-visible::after {
    content: attr(data-tip);
    position: absolute; top: calc(100% + 6px); bottom: auto; z-index: 40;
    width: max-content; max-width: min(320px, 70vw); padding: 8px 10px;
    border-radius: 8px; border: 1px solid var(--hairline);
    background: var(--ink); color: var(--surface);
    font: 500 12px/1.45 system-ui, -apple-system, sans-serif; font-variant-numeric: normal;
    white-space: normal; text-align: left; box-shadow: var(--shadow);
    pointer-events: none;
  }
  .fix-card .effort-size[data-tip]:hover::after, .fix-card .effort-size[data-tip]:focus-visible::after {
    left: 0; right: auto;
  }
  .check .effort-size[data-tip]:hover::after, .check .effort-size[data-tip]:focus-visible::after {
    left: auto; right: 0;
  }
  .fix-card-rank { font-size: 11px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); }
  .fix-card h3 { font-size: 16px; font-weight: 650; letter-spacing: -.01em; line-height: 1.3; }
  .fix-card .why, .check .why { font-size: 13.5px; color: var(--ink-2); margin: 0; }
  .fix-card .why::before, .check .why::before { content: "Why — "; font-weight: 700; color: var(--ink); letter-spacing: .01em; }
  .fix-card .fix { margin-top: auto; flex-direction: column; gap: 4px; background: var(--surface); }
  .fix-card-meta { font-size: 12px; color: var(--muted); }
  .fix-card a.jump { font-size: 13px; font-weight: 650; color: var(--accent); align-self: flex-start; }
  .fix-card a.jump:hover { text-decoration: underline; text-underline-offset: 2px; }
  .path-hint { margin-top: 16px; padding: 14px 16px; border-radius: 12px; border: 1px solid var(--hairline); background: var(--surface); display: grid; gap: 4px; }
  .path-hint .label { font-size: 11px; font-weight: 700; letter-spacing: .07em; text-transform: uppercase; color: var(--muted); }
  .path-hint p { margin: 0; font-size: 14px; color: var(--ink-2); }
  .path-hint strong { color: var(--ink); font-weight: 650; }
  .check .why { margin: 2px 0 6px; }
  .check.is-filtered-out { display: none !important; }
  .criterion.is-filtered-out { display: none !important; }
  .phase.is-filtered-out { display: none !important; }
  .collapsed-bucket { margin-top: 12px; border: 1px dashed var(--hairline); border-radius: 12px; background: transparent; }
  .collapsed-bucket > summary { list-style: none; cursor: pointer; padding: 12px 16px; font-size: 13px; font-weight: 650; color: var(--ink-2); display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .collapsed-bucket > summary::-webkit-details-marker { display: none; }
  .collapsed-bucket > summary::after { content: ""; width: 7px; height: 7px; border-right: 2px solid var(--muted); border-bottom: 2px solid var(--muted); transform: rotate(45deg); transition: transform .12s; flex-shrink: 0; }
  .collapsed-bucket[open] > summary::after { transform: rotate(225deg); translate: 0 2px; }
  .collapsed-bucket .checks { padding: 0 8px 8px; }

  /* ── stacked bar ── */
  .bar { display: flex; gap: 2px; height: 10px; width: 100%; }
  .bar-empty { background: var(--track); border-radius: 0 4px 4px 0; }
  .seg { position: relative; min-width: 4px; background: var(--status); }
  .seg:last-child { border-radius: 0 4px 4px 0; }
  .seg:hover { filter: brightness(1.12); }
  .seg::after {
    content: attr(data-tip);
    position: absolute; bottom: calc(100% + 8px); left: 50%; transform: translateX(-50%);
    padding: 4px 8px; border-radius: 6px; white-space: nowrap;
    background: var(--ink); color: var(--surface); font-size: 12px; font-weight: 600;
    opacity: 0; pointer-events: none; transition: opacity .12s;
  }
  .seg:hover::after { opacity: 1; }
  .legend { display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 13px; color: var(--ink-2); }
  .legend-item { display: inline-flex; align-items: center; gap: 6px; }
  .swatch { width: 10px; height: 10px; border-radius: 2px; background: var(--status); }

  /* ── journey overview ── */
  .journey { margin-top: 20px; padding: 24px 28px 12px; }
  .journey-top { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 10px 20px; }
  .journey-intro { font-size: 14px; color: var(--ink-2); margin-top: 6px; }
  .journey ol { list-style: none; margin: 16px 0 0; padding: 0; }
  .journey li + li { border-top: 1px solid var(--hairline); }
  .journey-row {
    display: grid; grid-template-columns: 32px minmax(180px, 1fr) minmax(200px, 1.6fr) 56px;
    align-items: center; gap: 18px; padding: 14px 8px; margin: 0 -8px; border-radius: 10px;
  }
  a.journey-row:hover { background: var(--surface-2); }
  .journey-name { display: flex; flex-direction: column; min-width: 0; }
  .journey-name strong { font-weight: 600; }
  .journey-name span { font-size: 13px; color: var(--muted); }
  .journey-bar { display: flex; flex-direction: column; gap: 6px; }
  .journey-meta { font-size: 12px; color: var(--muted); }
  .journey-pct { text-align: right; font-weight: 650; font-size: 17px; font-variant-numeric: tabular-nums; }
  .is-empty .journey-name strong, .is-empty .journey-pct { color: var(--muted); }

  .phase-num {
    display: inline-grid; place-items: center; width: 32px; height: 32px; border-radius: 50%;
    border: 2px solid var(--pc); font-size: 14px; font-weight: 700;
  }
  .is-empty .phase-num { border-color: var(--na); color: var(--muted); }

  /* ── phase sections ── */
  .phase { margin-top: 56px; scroll-margin-top: 24px; }
  .phase, .journey-row { --pc: #52514e; }
  .phase-head { display: flex; align-items: center; gap: 14px; padding-bottom: 16px; border-bottom: 1px solid var(--hairline); margin-bottom: 18px; }
  .phase-head .phase-num { width: 40px; height: 40px; font-size: 16px; background: var(--pc); color: #fff; border: 0; }
  .phase-title { flex: 1; min-width: 0; }
  .phase-title h2 { font-size: 24px; font-weight: 700; letter-spacing: -.015em; }
  .phase-title p { color: var(--muted); font-size: 14px; }
  .phase-score { display: flex; flex-direction: column; align-items: flex-end; }
  .phase-pct { font-size: 24px; font-weight: 650; }
  .phase-sub { font-size: 12px; color: var(--muted); }

  /* overflow:visible so effort-size tips aren't clipped; round the head/last row instead. */
  .criterion { background: var(--surface); border: 1px solid var(--hairline); border-radius: 14px; box-shadow: var(--shadow); overflow: visible; }
  .criterion + .criterion { margin-top: 16px; }
  .crit-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 10px; padding: 14px 20px; background: var(--surface-2); border-bottom: 1px solid var(--hairline); border-radius: 14px 14px 0 0; }
  .crit-head h3 { font-size: 16px; font-weight: 600; }
  .crit-counts { margin-left: auto; display: flex; gap: 12px; }
  .mini { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; font-weight: 600; color: var(--ink-2); font-variant-numeric: tabular-nums; }

  /* ── check rows: identical layout for every check ── */
  .checks { list-style: none; margin: 0; padding: 0; }
  .check { display: grid; grid-template-columns: 84px 1fr; gap: 16px; padding: 18px 20px; }
  .check + .check { border-top: 1px solid var(--hairline); }
  .checks > .check:last-child { border-radius: 0 0 14px 14px; }
  .pill {
    display: inline-flex; align-items: center; gap: 6px; align-self: start; justify-self: start;
    font-size: 13px; font-weight: 600; padding: 3px 10px 3px 8px; border-radius: 999px;
    background: color-mix(in srgb, var(--status) var(--tint), transparent);
    color: var(--ink);
  }
  .check-main { min-width: 0; }
  .check-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 10px; }
  .check-num { font: 500 13px/1 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--muted); font-variant-numeric: tabular-nums; }
  .check-head h4 { font-size: 15px; font-weight: 600; flex: 1 1 240px; }
  .method {
    display: inline-flex; align-items: center; gap: 4px;
    font-size: 11px; font-weight: 650; letter-spacing: .04em; text-transform: uppercase;
    padding: 2px 8px; border-radius: 999px; border: 1px solid var(--hairline);
    color: var(--ink-2); background: var(--surface-2); white-space: nowrap;
  }
  .method.script { color: var(--muted); }
  .method.ai {
    --method-fg: #5b4bc4;
    border-color: color-mix(in srgb, var(--method-fg) 35%, var(--hairline));
    color: var(--method-fg);
  }
  .method.hybrid {
    --method-fg: #2471ad;
    border-color: color-mix(in srgb, var(--method-fg) 40%, var(--hairline));
    color: var(--method-fg);
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) .method.ai { --method-fg: #b5a8f0; }
    :root:not([data-theme="light"]) .method.hybrid { --method-fg: #7eb6e8; }
  }
  :root[data-theme="dark"] .method.ai { --method-fg: #b5a8f0; }
  :root[data-theme="dark"] .method.hybrid { --method-fg: #7eb6e8; }
  .method-sparkle { font-size: 11px; line-height: 1; }
  .evidence { margin-top: 6px; color: var(--ink-2); font-size: 14px; overflow-wrap: anywhere; }
  .how-scored {
    margin-top: 8px; border: 1px solid var(--hairline); border-radius: 8px;
    background: var(--surface-2);
  }
  .how-scored > summary {
    cursor: pointer; list-style: none; padding: 8px 12px;
    font-size: 12.5px; font-weight: 650; color: var(--ink-2);
  }
  .how-scored > summary::-webkit-details-marker { display: none; }
  .how-scored > summary::after {
    content: ""; float: right; width: 6px; height: 6px; margin-top: 4px;
    border-right: 1.5px solid var(--muted); border-bottom: 1.5px solid var(--muted);
    transform: rotate(45deg);
  }
  .how-scored[open] > summary::after { transform: translateY(2px) rotate(225deg); }
  .facets { margin: 0; padding: 0 12px 12px; display: grid; gap: 6px; }
  .facet {
    display: grid; grid-template-columns: 7.5rem 1fr; gap: 8px;
    font-size: 13px; padding: 6px 0; border-top: 1px dashed var(--hairline);
  }
  .facet:first-child { border-top: 0; padding-top: 0; }
  .facet dt {
    margin: 0; font-size: 11px; font-weight: 700; letter-spacing: .05em;
    text-transform: uppercase; color: var(--muted); padding-top: 2px;
  }
  .facet dd { margin: 0; color: var(--ink); overflow-wrap: anywhere; }
  .fix { margin-top: 10px; padding: 8px 12px; border-radius: 0 8px 8px 0; border-left: 3px solid var(--status); background: var(--surface-2); font-size: 14px; display: flex; gap: 12px; }
  .fix-label { flex-shrink: 0; font-size: 11px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); padding-top: 2px; }
  .fix p { color: var(--ink); overflow-wrap: anywhere; }
  .fix { position: relative; padding-right: 40px; }
  .fix-copy { position: absolute; top: 4px; right: 4px; width: 28px; height: 28px; display: grid; place-items: center; border: 0; border-radius: 6px; background: transparent; color: var(--muted); cursor: pointer; }
  .fix-copy:hover { color: var(--ink); background: color-mix(in srgb, var(--muted) 14%, transparent); }
  .fix-copy:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .fix-copy svg { width: 15px; height: 15px; display: block; }
  .fix-copy .fix-copied-icon { display: none; }
  .fix-copy.is-copied { color: var(--accent); }
  .fix-copy.is-copied .fix-copy-icon { display: none; }
  .fix-copy.is-copied .fix-copied-icon { display: block; }
  .fix code, .check .evidence code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .9em; padding: 1px 5px; border-radius: 4px; background: color-mix(in srgb, var(--muted) 14%, transparent); overflow-wrap: anywhere; }

  /* ── applied config: neutral, reads as context rather than a status ── */
  .config { margin-top: 20px; padding: 24px 28px; scroll-margin-top: 24px; }
  .config-top { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 14px; }
  .config code { font: 500 13px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; }
  .config-path { padding: 2px 7px; border-radius: 6px; background: var(--surface-2); border: 1px solid var(--hairline); color: var(--ink-2); }
  .config-intro { font-size: 14px; color: var(--ink-2); margin-top: 6px; max-width: 72ch; }
  .config-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 18px 32px; margin-top: 18px; }
  .config h3 { font-size: 12px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); margin-bottom: 8px; }
  .config-skips { grid-column: 1 / -1; }
  .config-skips summary { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; list-style: none; padding: 2px 0; }
  .config-skips summary::-webkit-details-marker { display: none; }
  .config-skips summary h3 { margin: 0; }
  .config-skips summary:hover h3, .config-skips summary:focus-visible h3 { color: var(--ink-2); }
  .config-skips summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 4px; }
  .config-count { font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; padding: 0 7px; border-radius: 999px; background: var(--surface-2); border: 1px solid var(--hairline); color: var(--ink-2); }
  .config-toggle { font-size: 12px; font-weight: 600; color: var(--muted); display: inline-flex; align-items: center; gap: 4px; }
  .config-toggle::before { content: "Show"; }
  .config-toggle::after { content: ""; width: 6px; height: 6px; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: translateY(-2px) rotate(45deg); transition: transform .15s; }
  .config-skips[open] .config-toggle::before { content: "Hide"; }
  .config-skips[open] .config-toggle::after { transform: translateY(1px) rotate(-135deg); }
  .config-skips[open] summary { margin-bottom: 10px; }
  @media print { .config-skips > ul { display: flex; } }
  .config dl { margin: 0; display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px; font-size: 14px; }
  .config dt { color: var(--muted); }
  .config dd { margin: 0; color: var(--ink); min-width: 0; overflow-wrap: anywhere; }
  .config-mode { font-size: 12px; color: var(--muted); }
  .config-checks { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; font-size: 14px; }
  .config-checks li { display: grid; grid-template-columns: 76px 1fr; align-items: baseline; gap: 10px; }
  .config-checks li:has(> .config-status) { grid-template-columns: 16px 1fr; }
  .config-status .ico { transform: translateY(2px); color: var(--muted); }
  .config-checks li > span:last-child { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .config-checks .pill { font-size: 12px; padding: 1px 8px 1px 6px; }
  .config-checks a:hover { text-decoration: underline; text-underline-offset: 2px; }
  .config-discrepancies { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; font-size: 14px; }
  .config-discrepancies li { display: flex; flex-direction: column; gap: 1px; min-width: 0; overflow-wrap: anywhere; }
  .config-discrepancies li > span { color: var(--ink-2); }
  .config-warnings { margin-top: 18px; padding: 10px 14px; border-left: 3px solid var(--na); border-radius: 0 8px 8px 0; background: var(--surface-2); }
  .config-warnings summary { cursor: pointer; font-size: 13px; font-weight: 600; color: var(--ink-2); }
  .config-warnings ul { margin: 6px 0 0; padding-left: 18px; font-size: 13px; color: var(--ink-2); overflow-wrap: anywhere; }
  .check { scroll-margin-top: 24px; }
  .check:target { background: var(--surface-2); }

  .footer { margin: 56px 0 48px; padding-top: 18px; border-top: 1px solid var(--hairline); font-size: 13px; color: var(--muted); }

  /* ── narrow screens ── */
  @media (max-width: 760px) {
    .wrap { padding: 0 16px; }
    .masthead { padding-top: 32px; }
    .theme-toggle { top: 32px; }
    .masthead h1 { font-size: 26px; }
    .summary { grid-template-columns: 1fr; }
    .hero { border-right: 0; border-bottom: 1px solid var(--hairline); padding: 22px; }
    .hero-value { font-size: 52px; }
    .summary-body { padding: 22px; }
    .tiles { grid-template-columns: repeat(2, 1fr); }
    .journey { padding: 20px 18px 8px; }
    .config { padding: 20px 18px; }
    .journey-row { grid-template-columns: 32px 1fr auto; gap: 8px 12px; }
    .journey-bar { grid-column: 2 / -1; grid-row: 2; }
    .journey-pct { grid-column: 3; grid-row: 1; }
    .phase-title h2 { font-size: 20px; }
    .crit-head { padding: 12px 16px; }
    .crit-counts { margin-left: 0; width: 100%; }
    .check { grid-template-columns: 1fr; gap: 10px; padding: 16px; }
    .fix { flex-direction: column; gap: 2px; }
    .fix-grid { grid-template-columns: 1fr; }
  }

  /* ── phase menu (Full report): appears once the ARM journey card scrolls away ── */
  .phase-nav { display: none; }
  @media screen {
    body.mode-full .phase-nav {
      display: block; position: fixed; z-index: 5; top: 24px; max-height: calc(100vh - 48px); overflow-y: auto;
      background: var(--surface); border: 1px solid var(--hairline); border-radius: 14px; box-shadow: var(--shadow);
      opacity: 0; visibility: hidden; pointer-events: none; transform: translateX(-8px);
      transition: opacity .18s ease, transform .18s ease, visibility 0s linear .18s;
    }
    body.mode-full.phase-nav-on .phase-nav {
      opacity: 1; visibility: visible; pointer-events: auto; transform: none;
      transition: opacity .18s ease, transform .18s ease;
    }
  }
  .phase-nav ol { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
  .phase-nav-link { --pc: #52514e; display: grid; grid-template-columns: 24px 1fr auto; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 8px; color: var(--ink-2); font-size: 13.5px; text-decoration: none; }
  .phase-nav-link:hover { background: var(--surface-2); color: var(--ink); }
  .phase-nav-link[aria-current="true"] { background: var(--surface-2); color: var(--ink); font-weight: 650; box-shadow: inset 3px 0 0 var(--pc); }
  .phase-nav-link .phase-num { width: 22px; height: 22px; font-size: 11.5px; }
  .phase-nav-link[aria-current="true"] .phase-num { background: var(--pc); border-color: var(--pc); color: #fff; }
  .phase-nav-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .phase-nav-pct { font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .phase-nav-link.is-filtered-out { opacity: .5; }
  /* Wide: names and scores in the left margin. The content column is 1080px. */
  @media screen and (min-width: 1528px) {
    body.mode-full .phase-nav { left: calc((100vw - 1080px) / 2 - 216px); width: 200px; padding: 8px; }
  }
  /* Medium: a rail of phase numbers; the name shows on hover. */
  @media screen and (min-width: 1200px) and (max-width: 1527.98px) {
    body.mode-full .phase-nav { left: calc((100vw - 1080px) / 2 - 52px); width: 44px; padding: 5px; }
    body.mode-full .phase-nav-link { grid-template-columns: 24px; justify-content: center; padding: 5px 4px; }
    body.mode-full .phase-nav-link[aria-current="true"] { box-shadow: none; }
    body.mode-full .phase-nav-name, body.mode-full .phase-nav-pct { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  }
  /* Narrow: a bar of phase chips across the top that scrolls sideways. */
  @media screen and (max-width: 1199.98px) {
    body.mode-full .phase-nav {
      top: 0; left: 0; right: 0; max-height: none; overflow: visible; padding: 8px 24px; border-radius: 0; border-width: 0 0 1px;
      background: color-mix(in srgb, var(--page) 92%, transparent); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
      transform: translateY(-100%);
    }
    body.mode-full .phase-nav ol { position: relative; flex-direction: row; gap: 6px; overflow-x: auto; scrollbar-width: none; overscroll-behavior-x: contain; }
    body.mode-full .phase-nav ol::-webkit-scrollbar { display: none; }
    body.mode-full .phase-nav li { flex: none; }
    body.mode-full .phase-nav-link { display: flex; padding: 4px 10px 4px 5px; gap: 6px; border: 1px solid var(--hairline); border-radius: 999px; background: var(--surface); white-space: nowrap; font-size: 13px; }
    body.mode-full .phase-nav-link[aria-current="true"] { box-shadow: none; border-color: var(--pc); }
    body.mode-full .phase-nav-name { overflow: visible; }
    /* Leave room for the bar when jumping to a phase or a check. */
    body.mode-full .phase, body.mode-full .check { scroll-margin-top: 64px; }
  }
  @media screen and (max-width: 760px) {
    body.mode-full .phase-nav { padding: 8px 16px; }
    body.mode-full .phase-nav-pct { display: none; }
  }

  /* Skip edit UI: hidden until serve-report sets html.interactive-skips */
  .skip-action { display: none; }
  html.interactive-skips .skip-action {
    display: inline-flex; align-items: center; margin-left: auto; flex: 0 0 auto;
    font: inherit; font-size: 12px; font-weight: 500; line-height: 1.2;
    padding: 4px 8px; border-radius: 6px; cursor: pointer;
    border: 1px solid var(--hairline); background: var(--surface); color: var(--ink-2);
  }
  html.interactive-skips .skip-action:hover { color: var(--ink); border-color: color-mix(in srgb, var(--ink) 22%, transparent); }
  html.interactive-skips .skip-action:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  html.interactive-skips .skip-action:disabled { opacity: 0.55; cursor: wait; }
  /* Reset UA dialog chrome (white border/background) — we paint the overlay ourselves.
     display:grid on .skip-dialog overrides the UA closed-dialog display:none, so hide
     closed dialogs explicitly. */
  .skip-dialog:not([open]) { display: none; }
  .skip-dialog {
    position: fixed; inset: 0; z-index: 40; display: grid; place-items: center;
    width: 100%; max-width: none; height: 100%; max-height: none; margin: 0;
    padding: 24px; border: 0; outline: none; color: inherit;
    background: color-mix(in srgb, var(--ink) 45%, transparent);
  }
  .skip-dialog::backdrop { background: transparent; }
  .skip-dialog-panel {
    width: min(420px, 100%); background: var(--surface); color: var(--ink);
    border-radius: 12px; box-shadow: var(--shadow); padding: 20px 20px 16px;
    border: 1px solid var(--hairline);
  }
  .skip-dialog-panel h2 { margin: 0 0 6px; font-size: 17px; }
  .skip-dialog-panel p { margin: 0 0 12px; color: var(--ink-2); font-size: 14px; }
  .skip-dialog-panel label { display: block; font-size: 13px; font-weight: 500; margin-bottom: 6px; }
  .skip-dialog-panel textarea {
    width: 100%; min-height: 88px; resize: vertical; box-sizing: border-box;
    font: inherit; font-size: 14px; padding: 8px 10px; border-radius: 8px;
    border: 1px solid var(--hairline); background: var(--surface-2); color: var(--ink);
  }
  .skip-dialog-panel textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .skip-dialog-error { color: #a83254; font-size: 13px; min-height: 1.2em; margin: 8px 0 0; }
  .skip-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
  .skip-dialog-actions button {
    font: inherit; font-size: 13px; font-weight: 500; padding: 7px 12px; border-radius: 8px; cursor: pointer;
    border: 1px solid var(--hairline); background: var(--surface); color: var(--ink);
  }
  .skip-dialog-actions button.skip-dialog-confirm { background: var(--accent); color: var(--surface); border-color: transparent; }
  .skip-dialog-actions button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  @media print {
    body { background: #fff; }
    .card, .criterion { box-shadow: none; }
    .check, .crit-head, .journey-row { break-inside: avoid; }
    .phase { break-before: page; }
    .view-switch, .mode-bar, .theme-toggle, .fix-copy, .skip-action, .skip-dialog { display: none !important; }
    .fix { padding-right: 12px; }
    body.mode-fix-next .full-only { display: block !important; }
    body.mode-fix-next .phase-nav, body.mode-full .phase-nav { display: none !important; }
    body.mode-full .fix-next-only { display: block !important; }
  }
</style>
</head>
<body class="mode-fix-next">
<svg width="0" height="0" style="position:absolute" aria-hidden="true">
  <symbol id="i-pass" viewBox="0 0 16 16"><circle cx="8" cy="8" r="8" fill="currentColor"/><path d="M4.6 8.3l2.2 2.2 4.6-4.8" fill="none" style="stroke: var(--surface)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></symbol>
  <symbol id="i-partial" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 1a7 7 0 0 1 0 14z" fill="currentColor"/></symbol>
  <symbol id="i-fail" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" stroke-width="2"/></symbol>
  <symbol id="i-na" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5 8h6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></symbol>
  <symbol id="i-skipped" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3.4 12.6L12.6 3.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></symbol>
  <symbol id="i-not-evaluated" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="3 2.5"/></symbol>
</svg>

<main class="wrap">
  <header class="masthead">
    <button type="button" class="theme-toggle" id="theme-toggle" aria-label="Switch color theme">
      <svg class="theme-moon" viewBox="0 0 16 16" aria-hidden="true"><path d="M9.4 1.7a5.7 5.7 0 1 0 4.9 8.2A4.7 4.7 0 0 1 9.4 1.7z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>
      <svg class="theme-sun" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="2.6" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 1.4v1.7M8 12.9v1.7M1.4 8h1.7M12.9 8h1.7M3.3 3.3l1.2 1.2M11.5 11.5l1.2 1.2M3.3 12.7l1.2-1.2M11.5 4.5l1.2-1.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
    </button>
    <div class="eyebrow">${eyebrow}</div>
    <h1>${heading}</h1>
    <dl class="meta">
      <div><dt>Generated</dt><dd>${esc(generatedAt)}</dd></div>${skillVersionRow}
      <div><dt>Harnesses</dt><dd>${esc(harnesses)}</dd></div>
      ${runMeta.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join("\n      ")}
      ${scopeMeta.map((m) => `<div><dt>${esc(m.key)}</dt><dd>${esc(m.value || "—")}</dd></div>`).join("\n      ")}
      ${configMetaRow}
    </dl>
  </header>

  <section class="card summary" aria-label="Summary">
    <div class="hero">
      <span class="card-title">Overall readiness</span>
      ${viewSwitchSlot}
      <span class="hero-value">${views(`${score}%`, `${scoreAll}%`)}</span>
      <span class="hero-note">${views(heroNote(overall), heroNote(overallAll))}</span>
    </div>
    <div class="summary-body">
      <div class="tiles" id="summary-tiles">${tiles}
      </div>
      ${views(stackedBar(overall, { filterable: true }), stackedBar(overallAll, { filterable: true }), "div")}
      ${narrativeHtml}
    </div>
  </section>
${MODE_BAR}
${renderFixNext()}
  <section class="card journey full-only" id="journey" aria-label="ARM journey">
    <div class="journey-top">
      <h2 class="card-title">ARM journey</h2>
      <div class="legend">${legend}</div>
    </div>
    <p class="journey-intro">Checks grouped by Agent-Ready Mapping phase. A repo moves through the phases in order; each one makes the next safe to attempt.</p>
    <ol>${overviewRows}
    </ol>
  </section>${phaseNav}
${renderConfigPanel()}
${phaseSections}
${unmappedSection}
  <footer class="footer">
    Grouped by ARM (Agent-Ready Mapping). Phase scores count Pass as 1 and Partial as ½, with N/A left out. Criteria without a matching audit check are not shown.${footerExtra}
  </footer>
</main>
<dialog class="skip-dialog" id="skip-dialog" aria-labelledby="skip-dialog-title">
  <form class="skip-dialog-panel" id="skip-dialog-form" method="dialog">
    <h2 id="skip-dialog-title">Doesn't apply?</h2>
    <p id="skip-dialog-lead">Why doesn't this check apply to this repo?</p>
    <label for="skip-dialog-reason">Reason <span aria-hidden="true">(required)</span></label>
    <textarea id="skip-dialog-reason" name="reason" maxlength="200" required rows="4" placeholder="e.g. Docs-only repo: no running service to observe."></textarea>
    <p class="skip-dialog-error" id="skip-dialog-error" role="alert"></p>
    <div class="skip-dialog-actions">
      <button type="button" id="skip-dialog-cancel">Cancel</button>
      <button type="submit" class="skip-dialog-confirm" id="skip-dialog-confirm">Save skip</button>
    </div>
  </form>
</dialog>
<script>
(function () {
  const body = document.body;
  const modeFix = document.getElementById("mode-fix-next");
  const modeFull = document.getElementById("mode-full");
  const clearBtn = document.getElementById("filter-clear");
  let filters = new Set();

  function statusOf(el) {
    return el.getAttribute("data-status") || null;
  }

  function syncFilterUi() {
    document.querySelectorAll("[data-filter]").forEach((el) => {
      if (el.closest(".journey")) return;
      const on = filters.has(el.dataset.filter);
      el.classList.toggle("is-filter-on", on);
      if (el.hasAttribute("aria-pressed")) el.setAttribute("aria-pressed", on ? "true" : "false");
    });
    if (clearBtn) clearBtn.hidden = filters.size === 0;
  }

  function applyFilters() {
    document.querySelectorAll(".check").forEach((check) => {
      const st = statusOf(check);
      const show = filters.size === 0 || (st && filters.has(st));
      check.classList.toggle("is-filtered-out", !show);
    });
    document.querySelectorAll(".collapsed-bucket").forEach((bucket) => {
      const any = [...bucket.querySelectorAll(".check")].some((c) => !c.classList.contains("is-filtered-out"));
      bucket.hidden = filters.size > 0 && !any;
      if (filters.size > 0 && any) bucket.open = true;
      else if (filters.size === 0) bucket.open = false;
    });
    document.querySelectorAll(".criterion").forEach((crit) => {
      const anyCheck = [...crit.querySelectorAll(".check")].some((c) => !c.classList.contains("is-filtered-out"));
      crit.classList.toggle("is-filtered-out", !anyCheck);
    });
    document.querySelectorAll(".phase").forEach((phase) => {
      const any = [...phase.querySelectorAll(".criterion")].some((c) => !c.classList.contains("is-filtered-out"));
      phase.classList.toggle("is-filtered-out", !any);
      document.querySelector('.phase-nav a[href="#' + phase.id + '"]')?.classList.toggle("is-filtered-out", !any);
    });
  }

  function toggleFilter(key) {
    if (filters.has(key)) filters.delete(key);
    else filters.add(key);
    syncFilterUi();
    applyFilters();
  }

  function clearFilters() {
    filters = new Set();
    syncFilterUi();
    applyFilters();
  }

  function setMode(next, opts) {
    const defaultFilters = opts && opts.defaultFilters;
    body.classList.toggle("mode-fix-next", next === "fix-next");
    body.classList.toggle("mode-full", next === "full");
    modeFix?.setAttribute("aria-pressed", next === "fix-next" ? "true" : "false");
    modeFull?.setAttribute("aria-pressed", next === "full" ? "true" : "false");
    if (next === "full" && defaultFilters && filters.size === 0) {
      filters = new Set(["fail", "partial"]);
    }
    syncFilterUi();
    applyFilters();
  }

  function revealCheck(check) {
    const bucket = check?.closest(".collapsed-bucket");
    if (bucket) bucket.open = true;
    check?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function jumpToCheck(num) {
    const check = document.getElementById("check-" + num);
    const st = check ? statusOf(check) : null;
    if (st === "fail" || st === "partial" || st === "pass" || st === "na") filters = new Set([st]);
    else filters = new Set();
    setMode("full");
    location.hash = "check-" + num;
    revealCheck(check);
  }

  function showFullTarget(id) {
    const el = document.getElementById(id);
    if (!el) return;
    if (id.startsWith("check-")) {
      jumpToCheck(id.slice("check-".length));
      return;
    }
    const fromFix = body.classList.contains("mode-fix-next");
    setMode("full", { defaultFilters: fromFix });
    if (el.classList.contains("phase") && el.classList.contains("is-filtered-out")) clearFilters();
    location.hash = id;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  document.querySelectorAll("[data-filter]").forEach((el) => {
    if (el.closest(".journey")) return;
    const activate = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const fromFix = body.classList.contains("mode-fix-next");
      toggleFilter(el.dataset.filter);
      if (fromFix) setMode("full");
    };
    el.addEventListener("click", activate);
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") activate(e);
    });
  });
  clearBtn?.addEventListener("click", clearFilters);
  const themeBtn = document.getElementById("theme-toggle");
  const themeRoot = document.documentElement;
  function systemTheme() {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  function currentTheme() {
    const set = themeRoot.getAttribute("data-theme");
    return set === "light" || set === "dark" ? set : systemTheme();
  }
  function syncThemeButton() {
    if (!themeBtn) return;
    const dark = currentTheme() === "dark";
    themeBtn.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
  }
  themeBtn?.addEventListener("click", () => {
    const next = currentTheme() === "dark" ? "light" : "dark";
    themeRoot.setAttribute("data-theme", next);
    try { localStorage.setItem("ai-readiness-theme", next); } catch (e) {}
    syncThemeButton();
  });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (!themeRoot.getAttribute("data-theme")) syncThemeButton();
  });
  syncThemeButton();

  // Copy a remediation's raw text. navigator.clipboard needs a secure context;
  // a report opened from disk may not have one, so fall back to execCommand.
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise((resolve, reject) => {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      ok ? resolve() : reject(new Error("copy failed"));
    });
  }
  document.querySelectorAll(".fix-copy").forEach((btn) => {
    const label = btn.getAttribute("aria-label");
    let timer;
    btn.addEventListener("click", () => {
      copyText(btn.getAttribute("data-copy") || "").then(() => {
        btn.classList.add("is-copied");
        btn.setAttribute("aria-label", "Copied");
        btn.title = "Copied";
        clearTimeout(timer);
        timer = setTimeout(() => {
          btn.classList.remove("is-copied");
          btn.setAttribute("aria-label", label);
          btn.title = label;
        }, 1500);
      }).catch(() => {});
    });
  });

  modeFix?.addEventListener("click", () => setMode("fix-next"));
  modeFull?.addEventListener("click", () => setMode("full", { defaultFilters: true }));
  document.querySelectorAll("[data-jump-check]").forEach((a) => {
    a.addEventListener("click", (e) => {
      e.preventDefault();
      jumpToCheck(a.getAttribute("data-jump-check"));
    });
  });
  document.querySelectorAll('a[href="#config"], a.journey-row[href^="#phase-"], .phase-nav a[href^="#phase-"]').forEach((a) => {
    a.addEventListener("click", (e) => {
      e.preventDefault();
      showFullTarget(a.getAttribute("href").slice(1));
    });
  });

  // Show the phase menu once the ARM journey card has scrolled out of view, and
  // highlight the entry for the phase being read.
  const journey = document.getElementById("journey");
  const navLinks = [...document.querySelectorAll(".phase-nav a")];
  const navTargets = navLinks.map((a) => document.getElementById(a.getAttribute("href").slice(1)));
  let spyQueued = false;
  function syncNav() {
    spyQueued = false;
    const full = body.classList.contains("mode-full");
    body.classList.toggle("phase-nav-on", full && navLinks.length > 0 && !!journey && journey.getBoundingClientRect().bottom < 0);
    if (!full) return;
    // The section whose top is closest above the fold, whatever the menu order.
    let current = 0;
    let best = -Infinity;
    navTargets.forEach((el, i) => {
      if (!el || el.offsetParent === null) return;
      const top = el.getBoundingClientRect().top;
      if (top <= 120 && top > best) { best = top; current = i; }
    });
    navLinks.forEach((a, i) => {
      if (i === current) a.setAttribute("aria-current", "true");
      else a.removeAttribute("aria-current");
    });
    // As a chip bar, scroll the bar sideways (never the page) to keep the current entry in view.
    const bar = navLinks[current]?.closest("ol");
    const link = navLinks[current];
    if (bar && link && bar.scrollWidth > bar.clientWidth) {
      const left = link.offsetLeft;
      const right = left + link.offsetWidth;
      if (left < bar.scrollLeft || right > bar.scrollLeft + bar.clientWidth) {
        bar.scrollTo({ left: Math.max(0, left - (bar.clientWidth - link.offsetWidth) / 2), behavior: "smooth" });
      }
    }
  }
  window.addEventListener("scroll", () => {
    if (!spyQueued) { spyQueued = true; requestAnimationFrame(syncNav); }
  }, { passive: true });
  modeFull?.addEventListener("click", () => requestAnimationFrame(syncNav));
  modeFix?.addEventListener("click", () => requestAnimationFrame(syncNav));
  syncNav();

  // After a skip save/clear, restore mode + filters + scroll without jumping.
  const SKIP_VIEW_KEY = "ai-readiness-skip-view";
  const FILTER_KEYS = new Set(["fail", "partial", "pass", "na"]);
  let restoredSkipView = false;
  try {
    const raw = sessionStorage.getItem(SKIP_VIEW_KEY);
    if (raw) {
      sessionStorage.removeItem(SKIP_VIEW_KEY);
      const saved = JSON.parse(raw);
      if (saved && (saved.mode === "full" || saved.mode === "fix-next")) {
        if (Array.isArray(saved.filters)) {
          filters = new Set(saved.filters.filter((k) => FILTER_KEYS.has(k)));
        }
        setMode(saved.mode);
        restoredSkipView = true;
        const y = Number(saved.scrollY);
        if (Number.isFinite(y)) {
          requestAnimationFrame(() => window.scrollTo(0, y));
        }
      }
    }
  } catch (e) {}

  const boot = location.hash.slice(1);
  if (!restoredSkipView && (boot === "config" || boot.startsWith("phase-") || boot.startsWith("check-"))) showFullTarget(boot);

  let printOpen = [];
  window.addEventListener("beforeprint", () => {
    printOpen = [...document.querySelectorAll(".collapsed-bucket")].map((d) => d.open);
    document.querySelectorAll(".collapsed-bucket").forEach((d) => { d.open = true; });
  });
  window.addEventListener("afterprint", () => {
    document.querySelectorAll(".collapsed-bucket").forEach((d, i) => { d.open = printOpen[i]; });
  });

  // Progressive enhancement: skip edit UI only when serve-report answers.
  (function enableInteractiveSkips() {
    const proto = location.protocol;
    if (proto !== "http:" && proto !== "https:") return;
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = setTimeout(() => { try { ctrl?.abort(); } catch (e) {} }, 800);
    fetch("/api/capabilities", { signal: ctrl?.signal, headers: { Accept: "application/json" } })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((cap) => {
        clearTimeout(timer);
        if (!cap || cap.skips !== true) return;
        document.documentElement.classList.add("interactive-skips");
        wireSkipUi();
      })
      .catch(() => { clearTimeout(timer); });
  })();

  function wireSkipUi() {
    const dialog = document.getElementById("skip-dialog");
    const form = document.getElementById("skip-dialog-form");
    const reasonEl = document.getElementById("skip-dialog-reason");
    const errEl = document.getElementById("skip-dialog-error");
    const cancelBtn = document.getElementById("skip-dialog-cancel");
    const confirmBtn = document.getElementById("skip-dialog-confirm");
    const leadEl = document.getElementById("skip-dialog-lead");
    if (!dialog || !form || !reasonEl) return;
    let pendingId = null;
    let busy = false;
    let returnFocus = null;

    function openDialog(id, title) {
      pendingId = id;
      errEl.textContent = "";
      reasonEl.value = "";
      leadEl.textContent = title
        ? \`Why doesn't “\${title}” apply to this repo?\`
        : "Why doesn't this check apply to this repo?";
      returnFocus = document.activeElement;
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
      reasonEl.focus();
    }
    function closeDialog() {
      pendingId = null;
      errEl.textContent = "";
      if (typeof dialog.close === "function" && dialog.open) dialog.close();
      else dialog.removeAttribute("open");
      const focusBack = returnFocus;
      returnFocus = null;
      if (focusBack && typeof focusBack.focus === "function") {
        try { focusBack.focus(); } catch (e) {}
      }
    }
    cancelBtn?.addEventListener("click", (e) => {
      e.preventDefault();
      closeDialog();
    });
    dialog.addEventListener("click", (e) => {
      if (e.target === dialog) closeDialog();
    });
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      closeDialog();
    });

    async function postSkip(id, reason) {
      const res = await fetch("/api/skips", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ id, reason }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Could not save skip");
      return body;
    }
    async function deleteSkip(id) {
      const res = await fetch("/api/skips/" + encodeURIComponent(id), {
        method: "DELETE",
        headers: { Accept: "application/json" },
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Could not clear skip");
      return body;
    }

    function reloadInPlace() {
      try {
        sessionStorage.setItem(SKIP_VIEW_KEY, JSON.stringify({
          mode: body.classList.contains("mode-full") ? "full" : "fix-next",
          filters: [...filters],
          scrollY: window.scrollY || window.pageYOffset || 0,
        }));
      } catch (e) {}
      if (location.hash) {
        history.replaceState(null, "", location.pathname + location.search);
      }
      location.reload();
    }

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (busy || !pendingId) return;
      const reason = reasonEl.value.trim();
      if (!reason) {
        errEl.textContent = "A reason is required.";
        reasonEl.focus();
        return;
      }
      busy = true;
      confirmBtn.disabled = true;
      errEl.textContent = "";
      try {
        await postSkip(pendingId, reason);
        reloadInPlace();
      } catch (err) {
        errEl.textContent = err.message || "Could not save skip";
        busy = false;
        confirmBtn.disabled = false;
      }
    });

    document.querySelectorAll("[data-skip-mark]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const row = btn.closest(".check");
        const title = row?.querySelector("h4")?.textContent?.trim() || "";
        openDialog(btn.getAttribute("data-skip-mark"), title);
      });
    });
    document.querySelectorAll("[data-skip-clear]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (busy) return;
        busy = true;
        btn.disabled = true;
        try {
          await deleteSkip(btn.getAttribute("data-skip-clear"));
          reloadInPlace();
        } catch (err) {
          busy = false;
          btn.disabled = false;
          alert(err.message || "Could not clear skip");
        }
      });
    });
  }
})();
</script>
</body>
</html>
`;

  return html;
}
