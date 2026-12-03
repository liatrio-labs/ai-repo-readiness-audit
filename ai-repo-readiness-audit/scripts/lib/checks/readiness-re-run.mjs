import { candidate, list, verdict } from "../verdicts/helpers.mjs";
import { SHALLOW_NOTE, shallowOf } from "../detectors/history.mjs";

export const check = {
  id: "readiness-re-run",

  needs: ["momentum.readiness_runs"],
  inputs: [
    "momentum.readiness_runs.runs",
    "momentum.readiness_runs.results",
    "git_history.shallow",
  ],
  score: (facts) => {
    const {
      momentum: { readiness_runs: r },
    } = facts;
    const recurring = r.runs.some((x) => x.recurring);
    const stored = r.results.some((x) => x.versions >= 2);
    const cut = shallowOf(facts) && r.results.length > 0;
    const demote = (v) => (cut ? candidate(v) : v);
    const runs = r.runs.length
      ? `Audit runs in ${list(
          r.runs.map((x) => `${x.path} (${x.events.join("/") || "manual"})`),
          2,
        )}`
      : "No CI job runs the audit";
    const results = r.results.length
      ? `results: ${list(
          r.results.map(
            (x) =>
              `${x.path} (${x.versions} version${x.versions === 1 ? "" : "s"})`,
          ),
          2,
        )}`
      : "no docs/ai-native-audit*.json tracked";
    const evidence = `${cut ? `${SHALLOW_NOTE}; ` : ""}${runs}; ${results}.`;
    if (recurring && stored) return verdict("Pass", evidence);
    if (recurring)
      return demote(
        verdict(
          "Partial",
          evidence,
          "Commit the audit JSON (docs/ai-native-audit.json) from each run so results can be compared over time.",
        ),
      );
    if (r.results.length)
      return demote(
        verdict(
          "Partial",
          evidence,
          "Run the audit in CI on a schedule or every PR (e.g. deterministic-report.mjs in a cron workflow).",
        ),
      );
    return verdict(
      "Fail",
      evidence,
      "Run the audit on a schedule in CI and commit docs/ai-native-audit.json each time so readiness can be compared.",
    );
  },
};
