import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "ships-agent-skills",

  needs: ["skills_directory.shipped"],
  inputs: [
    "skills_directory.shipped.folders",
    "skills_directory.shipped.plugins",
    "skills_directory.shipped.submodules",
    "skills_directory.shipped.remote_plugins",
  ],
  score: ({ skills_directory: { shipped: s, agents_skills_dir: d } }) => {
    const configured = d?.configured_paths?.[0];
    const where = [
      ...s.folders.map(
        (f) => `${f.dir === "." ? "top level" : f.dir} (${f.count})`,
      ),
      ...s.plugins.map((p) => `plugin ${p.dir} (${p.count})`),
    ];
    if (s.count > 0)
      return verdict(
        "Pass",
        `${s.count} committed skill package${s.count > 1 ? "s" : ""}: ${list(where, 3)}.`,
      );
    if (s.other_count) {
      return {
        ...verdict(
          "Pass",
          `${s.other_count} committed SKILL.md file${s.other_count > 1 ? "s" : ""} outside the usual skills folders: ${list(
            (s.other ?? []).map((o) => `${o.dir} (${o.count})`),
            3,
          )}. Confirm they're agent skills the team uses.`,
        ),
        confidence: "candidate",
      };
    }
    if (s.submodules?.length) {
      return {
        ...verdict(
          "Pass",
          `No committed skill packages, but ${list(s.submodules, 2)} ${s.submodules.length > 1 ? "are submodules" : "is a submodule"} in a skills folder. Confirm it ships skills.`,
        ),
        confidence: "candidate",
      };
    }
    if (s.remote_plugins.length) {
      return {
        ...verdict(
          "Pass",
          `No committed skill packages, but ${list(
            s.remote_plugins.map((r) => `${r.plugin} (${r.source})`),
            2,
          )} enabled. Confirm the plugin ships skills.`,
        ),
        confidence: "candidate",
      };
    }
    return verdict(
      "Fail",
      "No committed skill package in a harness skills folder (.agents/skills, .claude/skills, .github/skills, …) or a plugin.",
      configured
        ? `Add at least one skill package (<name>/SKILL.md) under ${configured}/.`
        : "Commit at least one skill package (<name>/SKILL.md) in .agents/skills/ or your agent tool's skills folder.",
    );
  },
};
