import { clip, get, isClaude, list, q, verdict } from "./verdicts/helpers.mjs";
import { loadChecks } from "./checks/load.mjs";
import { CHECK_IDS, byOrder, checkOf, sectionOf } from "./checks.mjs";

export { sectionOf };

const discovered = await loadChecks();
export const REGISTRY = Object.fromEntries(
  discovered
    .map((check) => [check.id, check])
    .sort(([a], [b]) => byOrder(a, b)),
);

function briefingVerdict(b, meta) {
  if (b.state === "none")
    return verdict(
      "N/A",
      `briefing.state: none (${b.reason}); the check "AGENTS.md is the only instruction file" scores the instruction files.`,
      meta.tip ?? null,
    );
  return verdict(
    "Fail",
    `Not yet: ${b.reason}.`,
    "Make AGENTS.md the only instruction file, so every harness reads the same briefing.",
  );
}

const H = { key: "harnesses" };
const M = { key: "monorepo" };
const P = { key: "planning_workflow" };
const AI_REVIEW = {
  key: "ai_review",
  when: (f) =>
    f.code_review?.ai_review_inferred?.needs_user_confirmation !== false,
};
export const ANSWER_NEEDS = {
  "agents-md-only-instruction-file": [
    { ...H, when: (f) => f.briefing?.setup?.kind === "claude_only" },
  ],
  "long-form-doc-references": [H],
  "nested-agents-md": [M],
  "skills-in-every-harness": [H],
  "mcp-server-docs": [H],
  "destructive-action-guardrails": [H],
  "no-go-zones": [H],
  "monorepo-skill-scoping": [M],
  "agent-tool-hooks": [H],
  "required-ci-checks": [
    {
      key: "required_checks",
      when: (f) =>
        f.online?.status !== "answered" &&
        !f.security_gates?.required_checks_signals?.github_settings_yml
          ?.required_checks,
    },
  ],
  "secrets-scanning": [
    {
      key: "secret_scanning",
      when: (f) =>
        f.online?.secret_scanning?.status !== "answered" &&
        !f.security_gates?.secrets_scanning?.detected,
    },
  ],
  "mcp-on-demand": [H],
  "mcp-scoped": [H],
  "agent-sandbox": [H],
  "planning-workflow": [P],
  "issue-acceptance-criteria": [P],
  "ai-code-review": [AI_REVIEW],
  "independent-ai-review": [
    AI_REVIEW,
    {
      key: "ai_review_model",
      when: (f, ctx) =>
        ctx.ai_review === "yes" || ctx.ai_review === "partially",
    },
  ],
  "errors-become-work": [
    {
      key: "error_tickets",
      when: (f) => {
        const e = f.momentum?.error_tracking;
        return Boolean(
          e &&
          !e.integrations.length &&
          e.apps.some((a) => a.entry_point && a.trackers.length),
        );
      },
    },
  ],
};

const LOOKED_AT = {
  harnesses: (f) =>
    `inventory.harness_files.suggested_harnesses: ${list(f.inventory?.harness_files?.suggested_harnesses ?? []) || "none"}`,
  monorepo: (f) => {
    const p = f.inventory?.projects;
    return `inventory.projects.suggested_monorepo: ${q(p?.suggested_monorepo ?? null)}${p?.suggested_monorepo_reason ? ` (${p.suggested_monorepo_reason})` : ""}`;
  },
  ai_review: (f) => {
    const ai = f.code_review?.ai_review_inferred;
    return `code_review.ai_review_inferred.configured: ${q(ai?.configured ?? null)}${ai?.model_evidence ? ` (${ai.model_evidence})` : ""}`;
  },
  ai_review_model: (f) =>
    `code_review.ai_review_inferred.model_separation: ${q(f.code_review?.ai_review_inferred?.model_separation ?? null)}`,
  planning_workflow: (f) => {
    const hits = f.specs?.planning_mentions ?? [];
    return `specs.planning_mentions: ${
      hits.length
        ? list(
            hits.map((h) => `${h.file}:${h.line}`),
            2,
          )
        : "none"
    }`;
  },
  error_tickets: (f) => {
    const e = f.momentum?.error_tracking;
    const trackers = [
      ...new Set((e?.apps ?? []).flatMap((a) => a.trackers.map((t) => t.name))),
    ];
    return `momentum.error_tracking: ${list(trackers, 2) || "no tracker"}, no ticket integration in the repo`;
  },
  required_checks: (f) => {
    const yml = f.security_gates?.required_checks_signals?.github_settings_yml;
    return `${f.online?.requested ? `--online: ${f.online.reason ?? f.online.status}` : "no --online"}; ${yml?.exists ? `${yml.path} declares no required checks` : "no .github/settings.yml"}`;
  },
  secret_scanning: (f) =>
    `no secrets scanner in CI or pre-commit; ${f.online?.requested ? `--online: ${f.online.secret_scanning?.reason ?? f.online.reason ?? "host scanning not read"}` : "no --online"}`,
};

function notFoundKey(id, facts, ctx, notFound) {
  return (
    (ANSWER_NEEDS[id] ?? []).find(
      (n) => notFound.has(n.key) && (!n.when || n.when(facts, ctx)),
    )?.key ?? null
  );
}

function notFoundVerdict(key, facts) {
  return {
    status: "N/A",
    evidence: clip(
      `Unverified: answers.${key} not found (no one to answer, and the agent couldn't infer it); looked at ${LOOKED_AT[key](facts)}.`,
    ),
    remediation: null,
    confidence: "final",
    inputs: [`answers.${key}`],
    not_found: key,
  };
}

export function unattendedAnswers(facts) {
  const sources = facts.answer_sources ?? {};
  const inferred = Object.keys(sources).filter(
    (k) => sources[k] === "inferred",
  );
  const not_found = {};
  for (const [id, v] of Object.entries(facts.verdicts ?? {})) {
    if (v.not_found) (not_found[v.not_found] ??= []).push(id);
  }
  return { inferred, not_found };
}

const FAIL_OR_PARTIAL = (v) => v.status === "Fail" || v.status === "Partial";
const FAIL_ONLY = (v) => v.status === "Fail";
export const REMOTE_CI_CHECKS = {
  "pre-commit-in-ci": (v, f) =>
    v.status === "Fail" ||
    (v.status === "Partial" &&
      Object.values(f.guardrails?.coverage ?? {}).some((c) => c.pre_commit)),
  "pre-commit-type-check": FAIL_ONLY,
  "strict-types": FAIL_OR_PARTIAL,
  "pre-commit-unit-tests": FAIL_ONLY,
  "end-to-end-confidence": FAIL_OR_PARTIAL,
  "coverage-floor": FAIL_OR_PARTIAL,
  "secrets-scanning": FAIL_ONLY,
  sca: FAIL_OR_PARTIAL,
  sast: FAIL_OR_PARTIAL,
  dast: FAIL_OR_PARTIAL,
  "dependency-audit": FAIL_OR_PARTIAL,
  "self-checking-briefing": FAIL_OR_PARTIAL,
  "loop-speed-tracked": FAIL_OR_PARTIAL,
  "code-health-watched": FAIL_OR_PARTIAL,
  "readiness-re-run": FAIL_OR_PARTIAL,
};

const UNREAD_WHY = {
  "not-fetched": "not fetched",
  unreachable: "unreachable",
  invalid: "unsafe ref",
  limit: "over a limit",
};
function incompleteNote(unread) {
  const why = [
    ...new Set(unread.map((u) => UNREAD_WHY[u.status] ?? u.status)),
  ].join(", ");
  return `Incomplete: ${unread.length} remote reusable workflow${unread.length === 1 ? "" : "s"} not read (${why}). `;
}

const OTHER_ANSWERS = [
  "ai_review",
  "ai_review_model",
  "planning_workflow",
  "error_tickets",
  "code_health",
  "required_checks",
  "secret_scanning",
];
export const GATES = ["harness", "monorepo", ...OTHER_ANSWERS];

function scoringCtx(answers) {
  const harnesses = answers.harnesses ?? null;
  const monorepo = answers.monorepo ?? null;
  const ctx = {
    harnesses,
    claude: harnesses === null || harnesses.some(isClaude),
    monorepo,
  };
  for (const k of OTHER_ANSWERS) ctx[k] = answers[k] ?? null;
  return { ctx, harnesses, monorepo };
}

function notFoundSet(sources) {
  return new Set(
    Object.keys(sources).filter((k) => sources[k] === "not-found"),
  );
}

function knownGates(ctx, notFound, harnesses, monorepo) {
  const known = {
    harness: harnesses !== null || notFound.has("harnesses"),
    monorepo: monorepo !== null || notFound.has("monorepo"),
  };
  for (const k of OTHER_ANSWERS) known[k] = ctx[k] !== null || notFound.has(k);
  return known;
}

function answerContext(facts, answers) {
  const { ctx, harnesses, monorepo } = scoringCtx(answers);
  ctx.answer_sources = facts.answer_sources ?? {};
  const notFound = notFoundSet(ctx.answer_sources);
  return {
    ctx,
    notFound,
    known: knownGates(ctx, notFound, harnesses, monorepo),
    harnesses,
    unreadRemote:
      facts.guardrails?.ci_workflows?.remote_workflows?.unread ?? [],
  };
}

function isSharedBriefing(brief, check, facts) {
  return Boolean(
    brief && brief.state !== "read" && !check.scoreAnyway?.(facts),
  );
}

function needsMissing(check, facts, shared) {
  return !shared && check.needs.some((p) => get(facts, p) == null);
}

function isIncompleteRemote(shared, unreadRemote, id, v, facts) {
  return (
    !shared &&
    unreadRemote.length > 0 &&
    Boolean(REMOTE_CI_CHECKS[id]?.(v, facts))
  );
}

function isCandidateVerdict(flags) {
  const { shared, meta, v, known, brief, harnesses, incomplete } = flags;
  return (
    (!shared && meta.method === "hybrid" && v.confidence !== "final") ||
    v.confidence === "candidate" ||
    (meta.gate != null && !known[meta.gate]) ||
    Boolean(brief && brief.harness_dependent && harnesses === null) ||
    incomplete
  );
}

function verdictRemediation(v, candidate, meta) {
  if (
    (!candidate &&
      (v.status === "Pass" || (v.status === "N/A" && !meta.tip))) ||
    v.remediation == null
  )
    return null;
  return clip(v.remediation);
}

function verdictInputs(shared, brief, check, incomplete) {
  const base = shared
    ? ["briefing.state", "briefing.reason"]
    : brief
      ? ["briefing.file", ...(check.inputs ?? check.needs)]
      : [...(check.inputs ?? check.needs)];
  return incomplete
    ? [...base, "guardrails.ci_workflows.remote_workflows.unread"]
    : base;
}

function assembleVerdict(v, opts) {
  const { shared, incomplete, unreadRemote, candidate, meta, check, brief } =
    opts;
  return {
    status: v.status,
    evidence: clip(
      incomplete ? incompleteNote(unreadRemote) + v.evidence : v.evidence,
    ),
    remediation: verdictRemediation(v, candidate, meta),
    confidence: candidate ? "candidate" : "final",
    inputs: verdictInputs(shared, brief, check, incomplete),
  };
}

function scoreRegistryCheck(id, check, facts, scope) {
  const { ctx, notFound, known, harnesses, unreadRemote } = scope;
  const meta = checkOf(id);
  const brief = meta.briefing && facts.briefing;
  const shared = isSharedBriefing(brief, check, facts);
  if (needsMissing(check, facts, shared)) return null;
  const missing = notFoundKey(id, facts, ctx, notFound);
  if (missing) return notFoundVerdict(missing, facts);
  const v = shared ? briefingVerdict(brief, meta) : check.score(facts, ctx);
  if (!v) return null;
  const incomplete = isIncompleteRemote(shared, unreadRemote, id, v, facts);
  const candidate = isCandidateVerdict({
    shared,
    meta,
    v,
    known,
    brief,
    harnesses,
    incomplete,
  });
  return assembleVerdict(v, {
    shared,
    incomplete,
    unreadRemote,
    candidate,
    meta,
    check,
    brief,
  });
}

function fillNotFoundOnly(out, facts, ctx, notFound) {
  for (const id of Object.keys(ANSWER_NEEDS)) {
    if (REGISTRY[id]) continue;
    const missing = notFoundKey(id, facts, ctx, notFound);
    if (missing) out[id] = notFoundVerdict(missing, facts);
  }
}

function applyConfigSkips(out, facts) {
  for (const [id, s] of Object.entries(facts.config?.skips ?? {})) {
    if (out[id]) out[id].skip = { reason: clip(s.reason) };
  }
}

function orderedVerdicts(out) {
  return Object.fromEntries(
    CHECK_IDS.filter((id) => out[id]).map((id) => [id, out[id]]),
  );
}

export function buildVerdicts(facts, answers = {}) {
  const scope = answerContext(facts, answers);
  const out = {};
  for (const [id, check] of Object.entries(REGISTRY)) {
    const row = scoreRegistryCheck(id, check, facts, scope);
    if (row) out[id] = row;
  }
  fillNotFoundOnly(out, facts, scope.ctx, scope.notFound);
  applyConfigSkips(out, facts);
  return orderedVerdicts(out);
}
