import { verdict, answerText } from "../verdicts/helpers.mjs";
import { requiredChecksVerdict } from "./lib/branch-protection.mjs";

export const check = {
  id: "required-ci-checks",

  needs: ["security_gates.required_checks_signals"],
  inputs: [
    "online.status",
    "online.required_checks",
    "security_gates.required_checks_signals.github_settings_yml",
    "answers.required_checks",
  ],
  score: (
    { online, security_gates: { required_checks_signals: sig } },
    ctx = {},
  ) => {
    if (online?.status === "answered") return requiredChecksVerdict(online);
    const why = online?.requested
      ? `--online: unverifiable (${online.reason})`
      : "no --online";
    const yml = sig.github_settings_yml;
    if (yml.required_checks) {
      return requiredChecksVerdict(
        {
          required_checks: yml.required_checks,
          default_branch: yml.required_checks.branch,
          complete: true,
        },
        `${yml.path}:${yml.required_checks.line} for ${yml.required_checks.branch} (${why})`,
      );
    }
    const fix = "Require every CI job as a status check in branch protection.";
    const answer = ctx.required_checks ?? null;
    if (answer) {
      const evidence = `${answerText(ctx, "required_checks")}; branch protection not read (${why}).`;
      return answer === "yes"
        ? verdict("Pass", evidence)
        : verdict("Fail", evidence, fix);
    }
    return {
      ...verdict(
        "N/A",
        `Unverified: branch protection isn't in the repo (${why}; ${!yml.exists ? "no .github/settings.yml" : yml.branch_entry ? `${yml.path} declares no required checks for ${yml.branch}` : `${yml.path} has no entry for branch ${yml.branch ?? "(unknown)"}`}). Ask the user (answers.required_checks), or use --online.`,
        fix,
      ),
      confidence: "candidate",
    };
  },
};
