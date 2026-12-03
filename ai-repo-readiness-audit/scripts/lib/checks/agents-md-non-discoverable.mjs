import { at, list, verdict } from "../verdicts/helpers.mjs";
import { span, byCount } from "./lib/evidence.mjs";

export const check = {
  id: "agents-md-non-discoverable",

  needs: ["agents_md_signals.discoverable"],
  inputs: [
    "agents_md_signals.discoverable",
    "inventory.task_runners",
    "inventory.linter_configs",
  ],
  score: ({ briefing: a, agents_md_signals: { discoverable: d } }) => {
    const kinds = {
      tree: "directory tree",
      runner: "restated task-runner target",
      style: "lint-enforced style rule",
    };
    const status = byCount(d.offender_count);
    if (status === "Pass")
      return verdict(
        "Pass",
        `agents_md_signals.discoverable: no directory trees, restated task-runner targets or linter-enforced style rules in ${a.actual_name}.`,
      );
    return verdict(
      status,
      `${d.offender_count} discoverable: ${list(
        d.offenders.map(
          (h) => `${at(a.actual_name, span(h))} ${kinds[h.kind]}`,
        ),
        3,
      )}.`,
      "Remove the directory trees, restated runner commands and lint-enforced style rules listed in Evidence from AGENTS.md.",
    );
  },
};
