import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "architecture-doc",

  needs: ["doc_signals"],
  inputs: [
    "doc_signals.architecture",
    "doc_signals.adr_dirs",
    "doc_classification.architecture_candidates",
  ],
  score: ({ doc_signals: d }) => {
    const best = d.architecture.reduce(
      (m, f) => (f.heading_count > (m?.heading_count ?? -1) ? f : m),
      null,
    );
    const adr = d.adr_dirs.length ? `ADR dir ${list(d.adr_dirs, 2)}` : "";
    const fix =
      "Write docs/ARCHITECTURE.md covering the components, how they fit together and the key decisions.";
    if (!best && !adr) {
      const s = d.architecture_scan;
      if (s?.truncated)
        return {
          ...verdict(
            "Partial",
            `No architecture doc or ADR dir found, but only ${s.read} of ${s.total} docs were read for design headings. Confirm whether one exists.`,
            fix,
          ),
          confidence: "candidate",
        };
      const read = s?.read
        ? `none of the ${s.read} docs read has a design heading`
        : "no other doc to read for design headings";
      return verdict(
        "Fail",
        `No architecture doc: no doc path names architecture, design, overview, structure or internals, ${read}, and there's no adr, decisions or rfcs folder.`,
        fix,
      );
    }
    const t = best?.top_dirs;
    const stale = t && t.total >= 3 && t.mentioned / t.total < 0.5;
    const doc = best
      ? `${best.path}${best.from_config ? " (config paths.arch_docs)" : ""}: ${best.heading_count} design headings${best.headings.some((h) => h.hint) ? `, ${best.headings.filter((h) => h.hint).length} hinting at design` : ""}${
          best.headings.length
            ? ` (${list(
                best.headings.map(
                  (h) => `:${h.line} ${h.text.replace(/^[#=]+\s*/, "")}`,
                ),
                2,
              )})`
            : ""
        }${t?.total ? `, names ${t.mentioned}/${t.total} top-level dirs${stale ? ` (missing ${list(t.missing, 2)})` : ""}` : ""}`
      : "";
    const guess =
      best && best.heading_count >= 2 && !stale ? "Pass" : "Partial";
    return {
      ...verdict(
        guess,
        `${[doc, adr].filter(Boolean).join("; ")}. Confirm it describes the system: components, how they fit, key decisions.`,
        best
          ? `Make ${best.path} describe the components, how they fit together and the key decisions${stale ? `, and name the current top-level folders (${list(t.missing, 3)})` : ""}.`
          : fix,
      ),
      confidence: "candidate",
    };
  },
};
