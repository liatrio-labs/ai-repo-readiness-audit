import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "no-placeholders",

  needs: ["documentation_set.files", "agents_md_hygiene"],
  inputs: [
    "agents_md_hygiene.placeholder_hits",
    "documentation_set.files[].placeholder_hits",
  ],
  score: (facts) => {
    const agentsName = facts.briefing.file;
    const inAgents = (facts.agents_md_hygiene.placeholder_hits ?? []).map(
      (h) => `${agentsName}:${h.line} (${h.match})`,
    );
    const hits = [
      ...inAgents,
      ...facts.documentation_set.files.flatMap((f) =>
        f.placeholder_hits.map((h) => `${f.path}:${h.line} (${h.match})`),
      ),
    ];
    if (hits.length === 0) {
      return verdict(
        "Pass",
        "placeholder_hits empty in agents_md_hygiene and every documentation_set file (code blocks skipped).",
      );
    }
    const status =
      hits.length <= 3 && inAgents.length === 0 ? "Partial" : "Fail";
    return verdict(
      status,
      `${hits.length} placeholder_hits: ${list(hits)}.`,
      "Resolve or remove the TODO/TBD/coming-soon placeholders listed in Evidence.",
    );
  },
};
