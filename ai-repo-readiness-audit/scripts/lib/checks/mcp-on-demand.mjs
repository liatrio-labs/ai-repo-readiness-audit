import { scoreMcpLoading } from "../verdicts/mcp-harness.mjs";

export const check = {
  id: "mcp-on-demand",

  needs: ["mcp.settings_files", "mcp.doc_setup_lines"],
  inputs: [
    "answers.harnesses",
    "mcp.settings_files",
    "mcp.claude_settings",
    "mcp.agent_configs[].mcp_servers",
    "mcp.doc_setup_lines",
  ],
  score: ({ mcp, inventory }, ctx) =>
    scoreMcpLoading(
      mcp,
      ctx.harnesses,
      inventory?.harness_files?.suggested_harnesses,
    ),
};
