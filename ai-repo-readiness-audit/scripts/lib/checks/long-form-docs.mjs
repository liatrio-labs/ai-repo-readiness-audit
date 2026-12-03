import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "long-form-docs",

  needs: ["documentation_set.files"],
  score: ({ documentation_set: d }) => {
    if (d.files.length === 0) {
      return verdict(
        "Fail",
        "documentation_set.files: [] — no long-form docs discovered.",
        "Add long-form docs (e.g. docs/ARCHITECTURE.md, docs/DEVELOPMENT.md) and reference them from AGENTS.md.",
      );
    }
    const viaConfig = d.files.filter((f) =>
      f.sources?.some((s) => s.startsWith("config ")),
    ).length;
    const via = viaConfig ? `; ${viaConfig} via .ai-readiness.jsonc paths` : "";
    return verdict(
      "Pass",
      `documentation_set.files: ${d.files.length} (${list(d.files.map((f) => f.path))})${via}.`,
    );
  },
};
