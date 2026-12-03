import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "doc-paths-resolve",

  needs: ["wayfinding.docs_refs"],
  inputs: [
    "wayfinding.docs_refs.docs",
    "wayfinding.docs_refs.checked",
    "wayfinding.docs_refs.broken",
    "wayfinding.docs_refs.missing_names",
    "wayfinding.docs_refs.missing_names_count",
  ],
  score: ({ wayfinding: { docs_refs: r } }) => {
    if (!r.docs.length)
      return verdict(
        "N/A",
        "No key doc (README, AGENTS.md, CONTRIBUTING or a dev guide) is tracked.",
      );
    const names = r.missing_names ?? [];
    const n = r.missing_names_count ?? names.length;
    const unsure = (v) =>
      names.length
        ? {
            ...v,
            evidence: `${v.evidence} ${n} file name${n > 1 ? "s" : ""} without a folder ${n > 1 ? "aren't" : "isn't"} in the repo, e.g. ${names
              .slice(0, 3)
              .map((n) => `${n.doc}:${n.line} \`${n.ref}\``)
              .join(", ")}: confirm they're files the reader creates.`,
            confidence: "candidate",
          }
        : v;
    if (!r.checked)
      return unsure(
        verdict("N/A", `The key docs (${list(r.docs)}) name no repo paths.`),
      );
    if (!r.broken_count) {
      const pass = verdict(
        "Pass",
        `All ${r.checked} paths the key docs name resolve (${list(r.docs)})${r.tail_count ? `; ${r.tail_count} only as the tail of a longer path, e.g. ${r.tail_matches[0].doc}:${r.tail_matches[0].line} \`${r.tail_matches[0].ref}\`` : ""}.`,
      );
      return unsure(r.tail_count ? { ...pass, confidence: "candidate" } : pass);
    }
    const shown = r.broken
      .slice(0, 5)
      .map((x) => `${x.doc}:${x.line} \`${x.ref}\``);
    const more =
      r.broken_count > shown.length
        ? ` (+${r.broken_count - shown.length} more)`
        : "";
    return {
      ...verdict(
        r.broken_count * 2 > r.checked ? "Fail" : "Partial",
        `${r.broken_count} of ${r.checked} paths the key docs name aren't in the repo: ${shown.join(", ")}${more}.`,
        "Update or remove the doc references to paths that no longer exist.",
      ),
      confidence: "candidate",
    };
  },
};
