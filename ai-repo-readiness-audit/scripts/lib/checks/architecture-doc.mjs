import { list, verdict } from "../verdicts/helpers.mjs";

const ARCH_FIX =
  "Write docs/ARCHITECTURE.md covering the components, how they fit together and the key decisions.";

function bestArchitecture(files) {
  return files.reduce(
    (m, f) => (f.heading_count > (m?.heading_count ?? -1) ? f : m),
    null,
  );
}

function missingArchitectureVerdict(scan) {
  if (scan?.truncated)
    return {
      ...verdict(
        "Partial",
        `No architecture doc or ADR dir found, but only ${scan.read} of ${scan.total} docs were read for design headings. Confirm whether one exists.`,
        ARCH_FIX,
      ),
      confidence: "candidate",
    };
  const read = scan?.read
    ? `none of the ${scan.read} docs read has a design heading`
    : "no other doc to read for design headings";
  return verdict(
    "Fail",
    `No architecture doc: no doc path names architecture, design, overview, structure or internals, ${read}, and there's no adr, decisions or rfcs folder.`,
    ARCH_FIX,
  );
}

function staleTopDirs(t) {
  return Boolean(t && t.total >= 3 && t.mentioned / t.total < 0.5);
}

function headingHints(best) {
  if (!best.headings.some((h) => h.hint)) return "";
  return `, ${best.headings.filter((h) => h.hint).length} hinting at design`;
}

function headingSamples(best) {
  if (!best.headings.length) return "";
  return ` (${list(
    best.headings.map((h) => `:${h.line} ${h.text.replace(/^[#=]+\s*/, "")}`),
    2,
  )})`;
}

function topDirEvidence(t, stale) {
  if (!t?.total) return "";
  return `, names ${t.mentioned}/${t.total} top-level dirs${
    stale ? ` (missing ${list(t.missing, 2)})` : ""
  }`;
}

function architectureDocEvidence(best, stale) {
  if (!best) return "";
  const config = best.from_config ? " (config paths.arch_docs)" : "";
  return `${best.path}${config}: ${best.heading_count} design headings${headingHints(best)}${headingSamples(best)}${topDirEvidence(best.top_dirs, stale)}`;
}

function architectureRemediation(best, stale) {
  if (!best) return ARCH_FIX;
  const staleNote = stale
    ? `, and name the current top-level folders (${list(best.top_dirs.missing, 3)})`
    : "";
  return `Make ${best.path} describe the components, how they fit together and the key decisions${staleNote}.`;
}

export const check = {
  id: "architecture-doc",

  needs: ["doc_signals"],
  inputs: [
    "doc_signals.architecture",
    "doc_signals.adr_dirs",
    "doc_classification.architecture_candidates",
  ],
  score: ({ doc_signals: d }) => {
    const best = bestArchitecture(d.architecture);
    const adr = d.adr_dirs.length ? `ADR dir ${list(d.adr_dirs, 2)}` : "";
    if (!best && !adr) return missingArchitectureVerdict(d.architecture_scan);
    const stale = staleTopDirs(best?.top_dirs);
    const doc = architectureDocEvidence(best, stale);
    const guess =
      best && best.heading_count >= 2 && !stale ? "Pass" : "Partial";
    return {
      ...verdict(
        guess,
        `${[doc, adr].filter(Boolean).join("; ")}. Confirm it describes the system: components, how they fit, key decisions.`,
        architectureRemediation(best, stale),
      ),
      confidence: "candidate",
    };
  },
};
