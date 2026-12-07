import { candidate, final, list, verdict } from "../verdicts/helpers.mjs";
import { providers } from "./lib/ci-access.mjs";

const SPEED_FIX =
  "Speed CI up to under 10 minutes (cache dependencies, split or parallelize slow jobs, run the slow suites after merge).";

function hasActions(ci) {
  return (ci.workflows ?? []).some((w) => w.provider === "github-actions");
}

function durationStatus(median) {
  if (median <= 10) return "Pass";
  if (median <= 30) return "Partial";
  return "Fail";
}

function fromOnlineDurations(d, ci, fix) {
  const evidence = `--online: CI took a median ${d.median_minutes} min per commit over the last ${d.commits} ${d.event} commits (longest ${d.max_minutes} min).`;
  const status = durationStatus(d.median_minutes);
  const v =
    status === "Pass"
      ? verdict("Pass", evidence)
      : verdict(status, evidence, fix);
  const unread = providers(ci).filter((p) => p !== "github-actions");
  if (!unread.length) return final(v);
  return candidate({
    ...v,
    evidence: `${evidence} CI also runs on ${list(unread, 2)}, whose run times weren't read: confirm how long it takes.`,
  });
}

function onlineDetail(online, d, actions) {
  if (d?.reason) return d.reason;
  if (!actions) return "run times are read for GitHub Actions only";
  if (online.provider && online.provider !== "github") {
    return "the remote isn't GitHub, so Actions run times weren't read";
  }
  return online.reason ?? "not read";
}

function unreadWhy(online, d, actions) {
  if (!online?.requested) return "no --online";
  return `--online: ${onlineDetail(online, d, actions)}`;
}

function fromTimeoutBudget(wt, why, fix) {
  const vals = wt.flatMap((w) => w.values);
  const over = wt.filter((w) => w.values.some((v) => v > 10));
  const base = `Run times weren't read (${why}); declared timeouts are a budget, not a runtime`;
  if (!vals.length) return verdict("Partial", `${base}: none declared.`, fix);
  if (over.length) {
    return verdict(
      "Partial",
      `${base}: over 10 min in ${list(
        over.map((w) => `${w.path} (${Math.max(...w.values)} min)`),
        2,
      )}.`,
      fix,
    );
  }
  return verdict(
    "Pass",
    `${base}: every one is 10 min or less (${list(
      wt.map((w) => w.path),
      2,
    )}).`,
  );
}

export const check = {
  id: "fast-ci",

  needs: ["guardrails.ci_workflows", "security_gates.workflow_timeouts"],
  inputs: ["online.ci_durations", "security_gates.workflow_timeouts"],
  score: ({
    guardrails: { ci_workflows: ci },
    security_gates: { workflow_timeouts: wt },
    online,
  }) => {
    if (!ci.detected)
      return final(
        verdict(
          "Fail",
          "guardrails.ci_workflows.detected: false — no CI.",
          "Add CI that runs on pull requests, kept under 10 minutes.",
        ),
      );
    const d = online?.ci_durations;
    const actions = hasActions(ci);
    if (d?.status === "answered" && actions) {
      return fromOnlineDurations(d, ci, SPEED_FIX);
    }
    return fromTimeoutBudget(wt, unreadWhy(online, d, actions), SPEED_FIX);
  },
};
