import { q, list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "development-guide",

  needs: ["doc_signals"],
  inputs: [
    "doc_signals.development",
    "doc_signals.build_ci",
    "doc_classification.development_candidates",
    "inventory.task_runners",
  ],
  score: ({ doc_signals: d }) => {
    const fix =
      "Write docs/DEVELOPMENT.md with the exact build, test and lint commands, using targets that exist.";
    if (!d.development.length)
      return verdict(
        "Fail",
        "doc_classification.development_candidates: [] — no development guide.",
        fix,
      );
    const rank = (f) =>
      (f.resolved_count >= 3 && !f.unresolved_count ? 1e6 : 0) +
      f.resolved_count * 10 -
      f.unresolved_count;
    const best = d.development.reduce((m, f) => (rank(f) > rank(m) ? f : m));
    const unresolved = best.unresolved.map(
      (u) => `${best.path}:${u.line} ${q(u.command)}`,
    );
    const evidence =
      `${best.path}${best.from_config ? " (config paths.dev_docs)" : ""}: ${best.resolved_count}/${best.command_count} commands resolve` +
      `${unresolved.length ? `; unresolved: ${list(unresolved, 2)}` : ""}.`;
    const b = d.build_ci;
    if (
      best.resolved_count >= 3 &&
      !best.unresolved_count &&
      b?.status === "differs"
    ) {
      const doc = b.documented[0];
      const ci = b.ci_build.length
        ? `CI builds with ${q(b.ci_build[0].command)}`
        : "CI runs no build step";
      return verdict(
        "Partial",
        `${evidence.slice(0, -1)}; build ${q(doc.command)} (${doc.file}:${doc.line}) not run in CI; ${ci}.`,
        `Run ${q(doc.command)} in CI, or document the build command CI actually runs.`,
      );
    }
    if (best.resolved_count >= 3 && !best.unresolved_count)
      return verdict("Pass", evidence);
    if (best.resolved_count) {
      return verdict(
        "Partial",
        evidence,
        best.unresolved_count
          ? `Fix the unresolved commands in ${best.path} to match real task-runner targets.`
          : `Add the exact build, test and lint commands to ${best.path}.`,
      );
    }
    return verdict("Fail", evidence, fix);
  },
};
