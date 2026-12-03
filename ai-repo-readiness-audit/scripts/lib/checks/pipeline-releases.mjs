import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "pipeline-releases",

  needs: ["handoff.release"],
  inputs: [
    "handoff.release.pipelines",
    "handoff.release.notes_tools",
    "handoff.release.default_branch",
  ],
  score: ({ handoff: { release: r } }) => {
    const p = r.pipelines[0];
    const pipeline = p
      ? `release pipeline ${p.path} (${p.triggers.join(", ")})`
      : "no release pipeline";
    const tools = r.notes_tools.filter(
      (n, i) => r.notes_tools.findIndex((o) => o.tool === n.tool) === i,
    );
    const notes = tools.length
      ? `notes: ${list(
          tools.map((n) => `${n.tool} (${n.path})`),
          2,
        )}`
      : "no generated notes";
    const evidence = `${pipeline}; ${notes}.`;
    const branch = r.default_branch ?? "main";
    if (p && r.notes_tools.length) return verdict("Pass", evidence);
    if (p)
      return verdict(
        "Partial",
        evidence,
        `Generate release notes in ${p.path}, e.g. release-please or \`gh release create --generate-notes\`.`,
      );
    if (r.notes_tools.length) {
      return verdict(
        "Partial",
        evidence,
        `Run ${r.notes_tools[0].tool} from a CI workflow on tag push or merge to ${branch}.`,
      );
    }
    return verdict(
      "Fail",
      evidence,
      `Add a release workflow on tag push or merge to ${branch} that generates notes, e.g. release-please.`,
    );
  },
};
