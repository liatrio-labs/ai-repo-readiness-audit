import {
  answerText,
  list,
  rollUp,
  uniq,
  verdict,
} from "../verdicts/helpers.mjs";

export const check = {
  id: "errors-become-work",

  needs: ["momentum.error_tracking"],
  inputs: [
    "answers.error_tickets",
    "momentum.error_tracking.apps",
    "momentum.error_tracking.integrations",
  ],
  score: ({ momentum: { error_tracking: e } }, ctx) => {
    const apps = e.apps.filter((a) => a.entry_point);
    if (!apps.length) {
      return verdict(
        "N/A",
        `No app entry point (bin, start script, main, Dockerfile) in ${
          list(
            e.apps.map((a) => a.dir),
            3,
          ) || "the repo"
        }; libraries don't run in production.`,
      );
    }
    const answered = ctx.error_tickets !== null;
    const tickets =
      answered && !e.integrations.some((i) => i.kind !== "docs")
        ? ctx.error_tickets === "yes"
        : e.integrations.length > 0;
    const rows = apps.map((a) => ({
      ...a,
      status: !a.trackers.length ? "Fail" : tickets ? "Pass" : "Partial",
    }));
    const status = rollUp(rows);
    const integ = e.integrations.length
      ? `ticket creation: ${list(
          e.integrations.map((i) => `${i.kind} ${i.path}`),
          2,
        )}`
      : "no in-repo ticket creation";
    const trackers = uniq(
      apps.flatMap((a) => a.trackers.map((t) => `${t.name} (${t.path})`)),
    );
    const untracked = rows.filter((r) => !r.trackers.length).map((r) => r.dir);
    const answer = answered ? `${answerText(ctx, "error_tickets")}; ` : "";
    const evidence =
      answer +
      (rows.length === 1
        ? `${trackers.length ? `Error tracking: ${list(trackers, 2)}` : `No error tracker in ${rows[0].dir} manifests (entry ${rows[0].entry_point})`}; ${integ}.`
        : `${rows.length - untracked.length}/${rows.length} apps have error tracking${trackers.length ? ` (${list(trackers, 2)})` : ""}; ${integ}.`);
    if (status === "Pass") return verdict("Pass", evidence);
    if (!untracked.length) {
      return verdict(
        "Partial",
        evidence,
        `Route new errors to tickets (e.g. a Sentry alert rule that opens Jira or GitHub issues)${answered ? " in every app" : ", or confirm it's set up in the tracker"}.`,
      );
    }
    return verdict(
      status,
      evidence,
      `Add error tracking (e.g. Sentry) to ${list(untracked, 2)} and route new errors to the issue tracker automatically.`,
    );
  },
};
