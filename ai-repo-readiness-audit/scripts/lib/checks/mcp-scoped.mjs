import { scoreMcpScoping } from "../verdicts/mcp-harness.mjs";

export const check = {
  id: "mcp-scoped",

  needs: ["mcp.settings_files", "mcp.agent_configs"],
  inputs: [
    "answers.harnesses",
    "mcp.settings_files[].mcp_servers[].tool_filters",
    "mcp.claude_settings[].mcp_permission_rules.deny",
    "mcp.agent_configs",
    "mcp.tool_lists",
  ],
  score: ({ mcp, inventory }, ctx) =>
    scoreMcpScoping(
      mcp,
      ctx.harnesses,
      inventory?.harness_files?.suggested_harnesses,
    ),
};
