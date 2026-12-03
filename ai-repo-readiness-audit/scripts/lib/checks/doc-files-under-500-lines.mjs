import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "doc-files-under-500-lines",

  needs: ["documentation_set.files"],
  inputs: [
    "documentation_set.files[].under_500_lines",
    "documentation_set.files[].line_count",
    "documentation_set.excluded_generated",
  ],
  score: ({ documentation_set: d }) => {
    if (d.files.length === 0) {
      return verdict(
        "Fail",
        "documentation_set.files: [] — no long-form docs to evaluate.",
        "Add long-form docs, keeping each under 500 lines.",
      );
    }
    const over = d.files
      .filter((f) => !f.under_500_lines)
      .sort((x, y) => (y.line_count ?? 0) - (x.line_count ?? 0));
    if (over.length) {
      const under = (n) => over.every((f) => (f.line_count ?? Infinity) <= n);
      const status =
        (over.length <= 2 && under(1000)) || under(750) ? "Partial" : "Fail";
      return verdict(
        status,
        `under_500_lines: false for ${over.length}: ${list(over.map((f) => `${f.path} (${f.line_count})`))}.`,
        `Split ${over[0].path}${over.length > 1 ? " and the others listed" : ""} into files under 500 lines each.`,
      );
    }
    const largest = d.files.reduce((m, f) =>
      (f.line_count ?? 0) > (m.line_count ?? 0) ? f : m,
    );
    return verdict(
      "Pass",
      `All ${d.files.length} documentation_set.files under_500_lines: true; largest ${largest.path} (${largest.line_count}).`,
    );
  },
};
