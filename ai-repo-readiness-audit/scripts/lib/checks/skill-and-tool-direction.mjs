import { at, list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "skill-and-tool-direction",

  needs: ["agents_md_signals.tool_directions"],
  inputs: [
    "agents_md_signals.tool_directions",
    "skill_packages.packages[].name",
    "mcp.global_servers[].name",
  ],
  score: ({ briefing: a, agents_md_signals: { tool_directions: t } }) => {
    const fix =
      'Name the tools agents should use, and when: e.g. "use `gh pr checks` to read CI", "use the Playwright MCP for screenshots".';
    if (!t.count)
      return verdict(
        "Fail",
        `No direction in ${a.actual_name} to use a skill, MCP server or CLI for a task. Build, test and lint commands count under the development guide check.`,
        fix,
      );
    const evidence = `${t.count} tool direction${t.count === 1 ? "" : "s"}: ${list(
      t.hits.map((h) => `${at(a.actual_name, h.line)} ${h.name ?? h.kind}`),
      3,
    )}.`;
    return t.count >= 2
      ? verdict("Pass", evidence)
      : verdict("Partial", evidence, fix);
  },
};
