import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "agents-md-under-100-lines",

  needs: ["briefing.file"],
  inputs: [
    "briefing.file",
    "briefing.line_count",
    "briefing.imports",
    "briefing.unresolved_imports",
    "briefing.total_lines",
  ],
  score: ({ briefing: a }) => {
    const n = a.total_lines;
    if (n == null) {
      return verdict(
        "Fail",
        `briefing.line_count: null — ${a.actual_name} can't be read as a file in the repo.`,
        `Make ${a.actual_name} a regular file in the repo, under 100 lines with its @ imports.`,
      );
    }
    const lines = (k) => `${k} line${k === 1 ? "" : "s"}`;
    const parts = a.imports.length
      ? `${a.actual_name} ${a.line_count} + ${list(
          a.imports.map((i) => `@${i.path} ${i.lines}`),
          3,
        )} = ${lines(n)}`
      : `${a.actual_name} ${lines(n)}, no @ imports`;
    const unresolved = a.unresolved_imports.length
      ? `; not loaded: ${list(a.unresolved_imports, 2)}`
      : "";
    const band = n <= 100 ? "100 or fewer" : n <= 200 ? "101–200" : "over 200";
    const evidence = `${parts} (${band})${unresolved}.`;
    if (n <= 100) return verdict("Pass", evidence);
    const trim = `Cut what Claude Code loads each session to 100 lines: trim ${a.actual_name}, and reference long docs as plain paths, not @ imports.`;
    return verdict(n <= 200 ? "Partial" : "Fail", evidence, trim);
  },
};
