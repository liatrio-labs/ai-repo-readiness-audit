import { q, list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "clone-to-running",

  needs: ["foundations.run_path"],
  score: ({ foundations: { run_path: r } }) => {
    const b = r.best;
    if (!b) {
      const where = r.docs_scanned.length
        ? list(r.docs_scanned, 2)
        : "a README or dev guide";
      return verdict(
        "Fail",
        `No setup/getting-started section with commands in ${where}.`,
        "Add a Getting started section to the README with the few commands that take a fresh clone to a running app.",
      );
    }
    const unresolved = b.steps
      .filter((s) => !s.resolved)
      .map((s) => `:${s.line} ${q(s.command)}`);
    const evidence =
      `${b.path} ${b.headings[0]}: ${b.step_count} step${b.step_count === 1 ? "" : "s"} (${list(
        b.steps.map((s) => s.command),
        3,
      )})` +
      `${unresolved.length ? `; unresolved: ${list(unresolved, 2)}` : ""}.`;
    if (!b.reaches_run) {
      return r.library
        ? verdict(
            "Partial",
            `${evidence.slice(0, -1)}; it doesn't say how to build or test it.`,
            `End the setup in ${b.path} with the command that builds or tests the library.`,
          )
        : verdict(
            "Partial",
            `${evidence.slice(0, -1)}; it doesn't say how to run it.`,
            `End the setup in ${b.path} with the command that starts the app or tool (and what to expect).`,
          );
    }
    if (b.step_count <= 5 && !b.unresolved_count)
      return verdict("Pass", evidence);
    return verdict(
      "Partial",
      evidence,
      b.unresolved_count
        ? `Point the setup steps in ${b.path} at scripts or targets that exist.`
        : `Shorten the setup in ${b.path} to five steps or fewer, e.g. one bootstrap target.`,
    );
  },
};
