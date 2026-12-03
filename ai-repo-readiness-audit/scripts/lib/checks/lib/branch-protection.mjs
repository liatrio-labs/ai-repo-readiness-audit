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
export function requiredChecksVerdict(
  o,
  at = `${o.provider} ${hostWhat(o)} for ${o.default_branch}`,
) {
  const rc = o.required_checks;
  let v;
  if (rc.kind === "status-checks") {
    const req = rc.required_jobs.length;
    const not = rc.not_required_jobs.length;
    const evidence =
      `${at}: ${rc.contexts.length} required check(s)${rc.contexts.length ? ` (${list(rc.contexts, 4)})` : ""}; pull-request jobs required ${req}/${req + not}` +
      (not ? `, not required: ${list(rc.not_required_jobs, 4)}` : "") +
      (rc.unmatchable_jobs?.length
        ? `; check by hand (name not literal): ${list(rc.unmatchable_jobs, 3)}`
        : "") +
      (rc.called_workflow_jobs?.length
        ? `; check by hand (calls a reusable workflow): ${list(
            rc.called_workflow_jobs.map(
              (c) =>
                `${c.job} [${c.contexts.length ? c.contexts.join(", ") : "no required context"}]`,
            ),
            3,
          )}`
        : "") +
      (rc.unknown_contexts.length
        ? `; required but not a workflow job: ${list(rc.unknown_contexts, 3)}`
        : "") +
      ".";
    const fix = `Mark every pull-request CI job as a required status check on ${o.default_branch}${not ? `: ${list(rc.not_required_jobs, 4)}` : ""}.`;
    if (req + not === 0)
      v = rc.contexts.length
        ? verdict("Pass", evidence)
        : verdict("Fail", evidence, fix);
    else
      v =
        not === 0
          ? verdict("Pass", evidence)
          : req
            ? verdict("Partial", evidence, fix)
            : verdict("Fail", evidence, fix);
  } else if (rc.kind === "pipeline-must-succeed") {
    const evidence = `${at}: pipelines must succeed: ${rc.pipeline_must_succeed}.`;
    v = rc.pipeline_must_succeed
      ? verdict("Pass", evidence)
      : verdict(
          "Fail",
          evidence,
          'Turn on "Pipelines must succeed" in the project\'s merge request settings.',
        );
  } else {
    const evidence = `${at}: ${rc.blocking} required build validation policy(ies), ${rc.optional} optional.`;
    const fix = `Add a required (blocking) build validation policy on ${o.default_branch}.`;
    v = rc.blocking
      ? verdict("Pass", evidence)
      : rc.optional
        ? verdict("Partial", evidence, fix)
        : verdict("Fail", evidence, fix);
  }
  if (rc.unmatchable_jobs?.length || rc.called_workflow_jobs?.length)
    return { ...v, confidence: "candidate" };
  return !o.complete && v.status !== "Pass"
    ? { ...v, confidence: "candidate" }
    : v;
}
