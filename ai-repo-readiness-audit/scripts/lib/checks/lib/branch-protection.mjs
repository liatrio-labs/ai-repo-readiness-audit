import { list, verdict } from "../../verdicts/helpers.mjs";

export const MIN_WAIT_DAYS = 7;
export const NOT_YET_DAYS = 3;

export const hostWhat = (o) =>
  o.provider === "github"
    ? o.complete === false
      ? "rulesets (classic branch protection unreadable)"
      : "branch protection and rulesets"
    : o.provider === "gitlab"
      ? "project merge settings"
      : "branch policies";

const calledWorkflowJobLabel = (c) =>
  `${c.job} [${c.contexts.length ? c.contexts.join(", ") : "no required context"}]`;

const statusChecksEvidence = (rc, at) => {
  const req = rc.required_jobs.length;
  const not = rc.not_required_jobs.length;
  return (
    `${at}: ${rc.contexts.length} required check(s)${rc.contexts.length ? ` (${list(rc.contexts, 4)})` : ""}; pull-request jobs required ${req}/${req + not}` +
    (not ? `, not required: ${list(rc.not_required_jobs, 4)}` : "") +
    (rc.unmatchable_jobs?.length
      ? `; check by hand (name not literal): ${list(rc.unmatchable_jobs, 3)}`
      : "") +
    (rc.called_workflow_jobs?.length
      ? `; check by hand (calls a reusable workflow): ${list(
          rc.called_workflow_jobs.map(calledWorkflowJobLabel),
          3,
        )}`
      : "") +
    (rc.unknown_contexts.length
      ? `; required but not a workflow job: ${list(rc.unknown_contexts, 3)}`
      : "") +
    "."
  );
};

const statusChecksFix = (branch, notRequired) =>
  `Mark every pull-request CI job as a required status check on ${branch}${notRequired.length ? `: ${list(notRequired, 4)}` : ""}.`;

const statusChecksFromJobs = (req, not, evidence, fix, hasContexts) => {
  if (req + not === 0)
    return hasContexts
      ? verdict("Pass", evidence)
      : verdict("Fail", evidence, fix);
  if (not === 0) return verdict("Pass", evidence);
  return req
    ? verdict("Partial", evidence, fix)
    : verdict("Fail", evidence, fix);
};

const statusChecksVerdict = (rc, at, defaultBranch) => {
  const req = rc.required_jobs.length;
  const not = rc.not_required_jobs.length;
  return statusChecksFromJobs(
    req,
    not,
    statusChecksEvidence(rc, at),
    statusChecksFix(defaultBranch, rc.not_required_jobs),
    rc.contexts.length,
  );
};

const pipelineMustSucceedVerdict = (rc, at) => {
  const evidence = `${at}: pipelines must succeed: ${rc.pipeline_must_succeed}.`;
  return rc.pipeline_must_succeed
    ? verdict("Pass", evidence)
    : verdict(
        "Fail",
        evidence,
        'Turn on "Pipelines must succeed" in the project\'s merge request settings.',
      );
};

const buildValidationVerdict = (rc, at, defaultBranch) => {
  const evidence = `${at}: ${rc.blocking} required build validation policy(ies), ${rc.optional} optional.`;
  const fix = `Add a required (blocking) build validation policy on ${defaultBranch}.`;
  return rc.blocking
    ? verdict("Pass", evidence)
    : rc.optional
      ? verdict("Partial", evidence, fix)
      : verdict("Fail", evidence, fix);
};

const maybeCandidate = (v, o, rc) => {
  if (rc.unmatchable_jobs?.length || rc.called_workflow_jobs?.length)
    return { ...v, confidence: "candidate" };
  return !o.complete && v.status !== "Pass"
    ? { ...v, confidence: "candidate" }
    : v;
};

export function requiredChecksVerdict(
  o,
  at = `${o.provider} ${hostWhat(o)} for ${o.default_branch}`,
) {
  const rc = o.required_checks;
  const v =
    rc.kind === "status-checks"
      ? statusChecksVerdict(rc, at, o.default_branch)
      : rc.kind === "pipeline-must-succeed"
        ? pipelineMustSucceedVerdict(rc, at)
        : buildValidationVerdict(rc, at, o.default_branch);
  return maybeCandidate(v, o, rc);
}
