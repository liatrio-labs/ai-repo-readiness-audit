import { candidate, final, list, verdict } from "../verdicts/helpers.mjs";
import { providers } from "./lib/ci-access.mjs";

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
    const fix =
      "Speed CI up to under 10 minutes (cache dependencies, split or parallelize slow jobs, run the slow suites after merge).";
    const d = online?.ci_durations;
    const actions = (ci.workflows ?? []).some(
      (w) => w.provider === "github-actions",
    );
    if (d?.status === "answered" && actions) {
      const evidence = `--online: CI took a median ${d.median_minutes} min per commit over the last ${d.commits} ${d.event} commits (longest ${d.max_minutes} min).`;
      const v =
        d.median_minutes <= 10
          ? verdict("Pass", evidence)
          : verdict(d.median_minutes <= 30 ? "Partial" : "Fail", evidence, fix);
      const unread = providers(ci).filter((p) => p !== "github-actions");
      return unread.length
        ? candidate({
            ...v,
            evidence: `${evidence} CI also runs on ${list(unread, 2)}, whose run times weren't read: confirm how long it takes.`,
          })
        : final(v);
    }
    const why = !online?.requested
      ? "no --online"
      : `--online: ${
          d?.reason ??
          (!actions
            ? "run times are read for GitHub Actions only"
            : online.provider && online.provider !== "github"
              ? "the remote isn't GitHub, so Actions run times weren't read"
              : (online.reason ?? "not read"))
        }`;
    const vals = wt.flatMap((w) => w.values);
    const over = wt.filter((w) => w.values.some((v) => v > 10));
    const base = `Run times weren't read (${why}); declared timeouts are a budget, not a runtime`;
    const v = !vals.length
      ? verdict("Partial", `${base}: none declared.`, fix)
      : over.length
        ? verdict(
            "Partial",
            `${base}: over 10 min in ${list(
              over.map((w) => `${w.path} (${Math.max(...w.values)} min)`),
              2,
            )}.`,
            fix,
          )
        : verdict(
            "Pass",
            `${base}: every one is 10 min or less (${list(
              wt.map((w) => w.path),
              2,
            )}).`,
          );
    return v;
  },
};
