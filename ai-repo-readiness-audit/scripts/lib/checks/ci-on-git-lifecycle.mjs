import { q, list, verdict } from "../verdicts/helpers.mjs";
import { PARSED_CI } from "./lib/ci-access.mjs";

export const check = {
  id: "ci-on-git-lifecycle",

  needs: ["guardrails.ci_workflows", "security_gates.ci_lifecycle"],
  inputs: [
    "guardrails.ci_workflows.detected",
    "security_gates.ci_lifecycle.union_events",
    "security_gates.ci_lifecycle.providers",
    "security_gates.ci_lifecycle.has_push",
    "security_gates.ci_lifecycle.has_pull_request",
    "security_gates.ci_lifecycle.has_merge_group",
    "security_gates.ci_lifecycle.workflows",
  ],
  score: ({
    guardrails: { ci_workflows: ci },
    security_gates: { ci_lifecycle: lc },
  }) => {
    if (!ci.detected) {
      return verdict(
        "Fail",
        "guardrails.ci_workflows.detected: false — no CI configuration.",
        "Add a CI pipeline that runs on pull requests.",
      );
    }
    const evidence = `union_events: ${q(lc.union_events)}; providers: ${q(lc.providers)}`;
    if (lc.union_events.length === 0) {
      return {
        ...verdict(
          "Partial",
          `${evidence}. Confirm in ${list(
            (lc.workflows ?? []).map((w) => w.path),
            2,
          )}: its triggers weren't parsed; Pass if CI runs on every pull request.`,
          "Run CI on every pull or merge request.",
        ),
        confidence: "candidate",
      };
    }
    const read = (lc.workflows ?? []).filter((w) => PARSED_CI.has(w.provider));
    const unread = (lc.workflows ?? []).filter(
      (w) => !PARSED_CI.has(w.provider),
    );
    const pushes = read.filter(
      (w) =>
        w.provider !== "github-actions" && w.normalized_events.includes("push"),
    );
    const branchPipeline = pushes.filter((w) => !w.push_branch_limited);
    const unsure = (v, ws) =>
      ws.some((w) => w.push_branch_uncertain)
        ? {
            ...v,
            confidence: "candidate",
            evidence: `${v.evidence} Confirm ${list(
              ws.filter((w) => w.push_branch_uncertain).map((w) => w.path),
              2,
            )}: its jobs' branch filters weren't all readable.`,
          }
        : v;
    if (
      read.some(
        (w) =>
          w.normalized_events.includes("pull_request") ||
          w.normalized_events.includes("merge_group"),
      )
    )
      return verdict("Pass", `${evidence}.`);
    if (branchPipeline.length)
      return unsure(
        verdict(
          "Pass",
          `${evidence}; ${list(
            branchPipeline.map((w) => w.path),
            2,
          )} ${branchPipeline.length > 1 ? "run" : "runs"} on every branch push, merge requests included.`,
        ),
        branchPipeline,
      );
    if (unread.length) {
      return {
        ...verdict(
          "Partial",
          `${evidence}. Confirm in ${list(
            unread.map((w) => w.path),
            2,
          )}: its triggers weren't parsed; Pass if CI runs on every pull request.`,
          "Run CI on every pull or merge request.",
        ),
        confidence: "candidate",
      };
    }
    return unsure(
      verdict(
        "Partial",
        `${evidence}; no pull request trigger.`,
        lc.has_push
          ? "Run CI on every pull or merge request (e.g. GitHub `pull_request`, GitLab `merge_request_event`, Azure `pr:`); running on every push is optional."
          : "Trigger CI on pull requests, not only manual or scheduled runs.",
      ),
      pushes,
    );
  },
};
