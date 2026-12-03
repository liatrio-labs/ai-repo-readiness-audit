import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "architecture-docs-referenced",

  needs: ["doc_signals", "agents_md_references"],
  inputs: [
    "doc_signals.architecture",
    "doc_signals.development",
    "agents_md_references.all_refs",
    "agents_md_references.same_repo_url_refs",
  ],
  score: ({ doc_signals: d, agents_md_references: r }) => {
    const pick = (files, good) =>
      (files.some(good) ? files.filter(good) : files).map((f) => f.path);
    const arch = pick(d.architecture, (f) => f.heading_count >= 2);
    const dev = pick(d.development, (f) => f.resolved_count > 0);
    const viaAt = (paths) => paths.filter((p) => r.all_refs.includes(p));
    const viaUrl = (paths) =>
      paths.filter((p) => r.same_repo_url_refs.includes(p));
    const [aAt, dAt, aUrl, dUrl] = [
      viaAt(arch),
      viaAt(dev),
      viaUrl(arch),
      viaUrl(dev),
    ];
    const show = (label, at_, url) =>
      `${label}: ${at_.length ? list(at_, 1) : url.length ? `${list(url, 1)} (URL)` : "not referenced"}`;
    const evidence = `${show("arch", aAt, aUrl)}; ${show("dev", dAt, dUrl)} (of ${arch.length} arch / ${dev.length} dev candidates).`;
    if (aAt.length && dAt.length) return verdict("Pass", evidence);
    if (aAt.length + dAt.length + aUrl.length + dUrl.length) {
      return verdict(
        "Partial",
        evidence,
        "Reference both the architecture doc and the development guide from AGENTS.md with @<path>.",
      );
    }
    return verdict(
      "Fail",
      evidence,
      "Reference docs/ARCHITECTURE.md and docs/DEVELOPMENT.md from AGENTS.md with @<path>.",
    );
  },
};
