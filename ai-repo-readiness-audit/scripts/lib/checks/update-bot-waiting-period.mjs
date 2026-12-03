import { list, verdict } from "../verdicts/helpers.mjs";
import { MIN_WAIT_DAYS, NOT_YET_DAYS } from "./lib/branch-protection.mjs";
import { sentence } from "./lib/evidence.mjs";

export const check = {
  id: "update-bot-waiting-period",

  needs: ["safe-passage.dependency_updates"],
  inputs: [
    "safe-passage.dependency_updates.bots",
    "safe-passage.dependency_updates.ecosystems",
    "safe-passage.dependency_updates.waiting_periods",
    "safe-passage.dependency_updates.grouping",
    "guardrails.ci_workflows.github_actions_workflow_count",
  ],
  score: ({ "safe-passage": { dependency_updates: d }, guardrails }) => {
    if (!d.bots.length) {
      if (
        !d.required_ecosystems.length &&
        !guardrails?.ci_workflows?.github_actions_workflow_count
      ) {
        return verdict(
          "N/A",
          "No dependency manifests or GitHub Actions workflows for an update bot to cover.",
        );
      }
      const ecos = d.required_ecosystems.length
        ? list(d.required_ecosystems)
        : "github-actions";
      return verdict(
        "Fail",
        `No Dependabot or Renovate config; ecosystems to cover: ${ecos}.`,
        `Add .github/dependabot.yml (or Renovate) for every ecosystem, with a cooldown of at least ${MIN_WAIT_DAYS} days.`,
      );
    }
    const updated = d.ecosystems.filter((e) => e.bots.length);
    const uncovered = d.ecosystems
      .filter((e) => e.required && !e.bots.length)
      .map((e) => e.name);
    const short = updated
      .filter((e) => !(e.waiting_days >= MIN_WAIT_DAYS))
      .map((e) => e.name);
    const byWait = [...updated].sort(
      (a, b) => (a.waiting_days ?? -1) - (b.waiting_days ?? -1),
    );
    const days = (e) =>
      e.waiting_days == null
        ? "none"
        : `${e.waiting_days} day${e.waiting_days === 1 ? "" : "s"}`;
    const shortest = byWait.length
      ? `; shortest wait: ${byWait[0].name} (${days(byWait[0])})`
      : "";
    const evidence =
      `${list(
        d.bots.map((b) => b.path),
        2,
      )}${shortest}; waiting days: ${list(
        byWait.map((e) => `${e.name} ${e.waiting_days ?? "none"}`),
        4,
      )}` +
      `${uncovered.length ? `; not covered: ${list(uncovered)}` : ""}; grouping: ${d.grouping}.`;
    if (!uncovered.length && !short.length) return verdict("Pass", evidence);
    const tooShort = updated
      .filter((e) => !(e.waiting_days >= NOT_YET_DAYS))
      .map((e) => e.name);
    return verdict(
      tooShort.length ? "Fail" : "Partial",
      evidence,
      sentence([
        uncovered.length ? `add update entries for ${list(uncovered)}` : null,
        short.length
          ? `wait at least ${MIN_WAIT_DAYS} days (Dependabot cooldown, Renovate minimumReleaseAge) for ${list(short)}`
          : null,
      ]),
    );
  },
};
