import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "long-form-doc-references",

  needs: ["agents_md_references"],
  inputs: [
    "agents_md_references.all_refs",
    "agents_md_references.same_repo_url_refs",
    "agents_md_references.referenced_paths",
    "agents_md_references.broken_refs",
    "agents_md_references.broken_same_repo_urls",
  ],
  score: ({ agents_md_references: r }, ctx) => {
    const broken = [...r.broken_refs, ...r.broken_same_repo_urls];
    const counts = `all_refs: ${r.all_refs.length}, same_repo_url_refs: ${r.same_repo_url_refs.length}, referenced_paths: ${r.referenced_paths.length}`;
    const brokenText = broken.length ? `; broken: ${list(broken, 2)}` : "";
    const harness = ctx.claude
      ? "Claude Code targeted"
      : "Claude Code not targeted";
    const evidence = `${counts}${brokenText} (${harness}).`;
    const fixBroken = `Fix or remove the broken references in AGENTS.md: ${list(broken, 2)}.`;
    const noDocs =
      "Reference the long-form docs (architecture, development guide) from AGENTS.md.";

    if (r.all_refs.length === 0 && r.same_repo_url_refs.length === 0) {
      return verdict(
        "Fail",
        evidence,
        ctx.claude
          ? "Reference the long-form docs from AGENTS.md with @<path> (e.g. @docs/ARCHITECTURE.md)."
          : noDocs,
      );
    }
    if (ctx.claude) {
      if (
        r.referenced_paths.length &&
        !r.broken_refs.length &&
        !r.same_repo_url_refs.length
      )
        return verdict("Pass", evidence);
      if (r.same_repo_url_refs.length) {
        return verdict(
          "Partial",
          evidence,
          broken.length
            ? fixBroken
            : "Replace absolute same-repo GitHub URLs in AGENTS.md with @<path> references.",
        );
      }
      return verdict("Partial", evidence, broken.length ? fixBroken : noDocs);
    }
    if (broken.length) return verdict("Partial", evidence, fixBroken);
    if (r.referenced_paths.length) return verdict("Pass", evidence);
    return verdict("Partial", evidence, noDocs);
  },
};
