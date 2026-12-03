import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "sast",

  needs: ["security_gates.sast"],
  inputs: [
    "security_gates.sast.detected",
    "security_gates.sast.sources[].runs_on_pr",
    "security_gates.sast.sources[].non_blocking",
    "security_gates.ci_lifecycle.workflows[].normalized_events",
  ],
  score: ({ security_gates: { sast } }) => {
    if (!sast.detected) {
      return verdict(
        "Fail",
        "security_gates.sast.detected: false — no SAST tool in CI or pre-commit.",
        "Add a SAST scanner (e.g. CodeQL, Semgrep) to CI on pull_request and make it a required check.",
      );
    }
    const desc = (s) =>
      `${s.path} [${s.source}${s.runs_on_pr ? ", PR" : ""}${s.non_blocking ? ", non-blocking" : ""}]`;
    const evidence = `sast.tools: ${list(sast.tools, 2)}; sources: ${list(sast.sources.map(desc), 2)}.`;
    if (sast.sources.some((s) => s.runs_on_pr && !s.non_blocking))
      return verdict("Pass", evidence);
    const flagged = sast.sources.flatMap((s) => s.non_blocking_lines ?? []);
    if (flagged.length) {
      return verdict(
        "Partial",
        `${evidence} Allowed to fail at ${list(flagged, 2)}.`,
        "Remove continue-on-error / allow_failure / `|| true` from the SAST step so findings fail the PR check.",
      );
    }
    return verdict(
      "Partial",
      evidence,
      "Run the SAST scanner on pull_request events so findings block the merge, not just post-merge.",
    );
  },
};
