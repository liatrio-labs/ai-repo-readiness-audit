import { at, list, verdict } from "../verdicts/helpers.mjs";
import { num } from "./lib/evidence.mjs";
import { SMALL_CODEBASE } from "./lib/size-bands.mjs";

export const check = {
  id: "repo-structure-documented",

  needs: ["wayfinding.structure", "wayfinding.structure_docs"],
  inputs: [
    "wayfinding.structure.apps[].source_lines",
    "wayfinding.structure.boundary_tools",
    "wayfinding.structure_docs.mentions",
    "wayfinding.structure_docs.docs_skipped",
  ],
  score: ({ wayfinding: { structure: s, structure_docs: d } }) => {
    const lines = s.apps.reduce((n, a) => n + a.source_lines, 0);
    if (lines < SMALL_CODEBASE)
      return verdict(
        "N/A",
        `${num(lines)} source lines, under ${num(SMALL_CODEBASE)}: a small repo needs no structure doc.`,
      );
    const tools = s.boundary_tools;
    if (tools.length)
      return verdict(
        "Pass",
        `Module-boundary rules document the structure: ${list(
          tools.map((t) => `${t.tool} (${t.path})`),
          2,
        )}.`,
      );
    const cut = d.docs_skipped
      ? ` (${num(d.docs_skipped)} more not read: the cap is 40 docs)`
      : "";
    if (d.mention_count) {
      return verdict(
        "Pass",
        `${d.mention_count} folder mention${d.mention_count === 1 ? "" : "s"} in ${d.docs_read} doc${d.docs_read === 1 ? "" : "s"}, e.g. ${list(
          d.mentions.map((m) => `${at(m.file, m.line)} ${m.dir}/`),
          3,
        )}${cut}.`,
      );
    }
    return verdict(
      "Fail",
      `No doc names a top-level or app folder (${d.docs_read} doc${d.docs_read === 1 ? "" : "s"} read: architecture doc, README, AGENTS.md, folder READMEs)${cut}.`,
      "Name the main folders and what each holds in docs/ARCHITECTURE.md or the README.",
    );
  },
};
