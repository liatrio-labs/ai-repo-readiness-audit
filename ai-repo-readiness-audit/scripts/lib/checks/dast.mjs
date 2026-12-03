import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "dast",

  needs: ["security_gates.dast", "safe-passage.dast_targets"],
  inputs: [
    "security_gates.dast.detected",
    "security_gates.dast.sources[].runs_on_pr",
    "security_gates.dast.sources[].non_blocking",
    "safe-passage.dast_targets.apps",
    "security_gates.ci_lifecycle.workflows[].normalized_events",
  ],
  score: ({
    security_gates: { dast },
    "safe-passage": { dast_targets: t },
  }) => {
    const appsText = t.apps.length
      ? list(
          t.apps.map((a) => `${a.dir} (${a.frameworks.join(", ")})`),
          2,
        )
      : null;
    if (!dast.detected) {
      if (!t.app_count) {
        return {
          ...verdict(
            "N/A",
            `No server framework in ${t.projects} project root${t.projects === 1 ? "" : "s"} and no DAST tool in CI; libraries and CLIs have nothing to scan.`,
          ),
          confidence: "candidate",
        };
      }
      return verdict(
        "Fail",
        `security_gates.dast.detected: false — no DAST tool in CI for ${t.app_count} app${t.app_count === 1 ? "" : "s"}: ${appsText}.`,
        "Start the app in CI (e.g. docker compose up -d and a wait), run an OWASP ZAP baseline scan against it on pull_request with fail_action: true, and make it a required check.",
      );
    }
    const desc = (s) =>
      `${s.path} [${s.source}${s.runs_on_pr ? ", PR" : ""}${s.non_blocking ? ", non-blocking" : ""}]`;
    const evidence = `dast.tools: ${list(dast.tools, 2)}; sources: ${list(dast.sources.map(desc), 2)}${appsText ? `; apps: ${appsText}` : ""}.`;
    if (dast.sources.some((s) => s.runs_on_pr && !s.non_blocking))
      return verdict("Pass", evidence);
    const flagged = dast.sources.flatMap((s) => s.non_blocking_lines ?? []);
    if (flagged.length) {
      return verdict(
        "Partial",
        `${evidence} Allowed to fail at ${list(flagged, 2)}.`,
        "Let DAST findings fail the PR check: set fail_action: true on the ZAP action, and remove continue-on-error / allow_failure / `|| true` from the scan step.",
      );
    }
    return verdict(
      "Partial",
      evidence,
      "Run the DAST scan on pull_request events, not only on a schedule or by hand, so findings block the merge.",
    );
  },
};
