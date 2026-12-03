import { at, q, list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "docs-kept-current",

  needs: ["agents_md_signals.docs_upkeep"],
  inputs: ["agents_md_signals.docs_upkeep"],
  score: ({ briefing: a, agents_md_signals: { docs_upkeep: hits } }) => {
    const fix =
      "Tell agents in AGENTS.md to update the long-form docs (e.g. docs/ARCHITECTURE.md) as part of each change.";
    if (hits.length)
      return verdict(
        "Pass",
        `Doc upkeep instruction at ${list(
          hits.map((h) => at(a.actual_name, h.line)),
          2,
        )}: ${q(hits[0].text)}.`,
      );
    return verdict(
      "Fail",
      `agents_md_signals.docs_upkeep: [] — no update/keep-current instruction near a docs mention in ${a.actual_name}.`,
      fix,
    );
  },
};
