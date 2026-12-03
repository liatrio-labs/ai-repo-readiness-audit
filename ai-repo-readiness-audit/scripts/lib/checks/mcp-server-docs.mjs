import { list, verdict } from "../verdicts/helpers.mjs";
import { docServers } from "../verdicts/mcp-harness.mjs";

export const check = {
  id: "mcp-server-docs",

  needs: ["mcp.server_docs"],
  inputs: [
    "answers.harnesses",
    "mcp.server_docs.servers",
    "mcp.agent_configs[].description",
  ],
  score: ({ mcp, inventory }, ctx) => {
    const servers = docServers(
      mcp,
      ctx.harnesses,
      inventory?.harness_files?.suggested_harnesses,
    );
    if (!servers.length)
      return verdict(
        "N/A",
        "No MCP servers in the repo's settings, subagents or docs.",
      );
    const named = (s) =>
      s.mentions.length > 0 || (s.origin === "subagent" && s.description);
    const keysOk = (s) =>
      s.credential_docs.length > 0 || s.credential_keys.length === 0;
    const done = servers.filter((s) => named(s) && keysOk(s));
    const key = (s) =>
      s.credential_docs.length
        ? ` (key ${s.credential_docs[0].file}:${s.credential_docs[0].line})`
        : "";
    const where = (s) =>
      `${s.mentions.length ? `${s.mentions[0].file}:${s.mentions[0].line}` : s.description?.path}${key(s)}`;
    const readOnly = servers.filter((s) => s.read_only).map((s) => s.name);
    const noDocs = servers.filter((s) => !named(s)).map((s) => s.name);
    const noKeys = servers
      .filter((s) => named(s) && !keysOk(s))
      .map((s) => `${s.name} (${list(s.credential_keys, 2)})`);
    const evidence =
      `MCP servers documented ${done.length}/${servers.length}` +
      (done.length
        ? `: ${list(
            done.map((s) => `${s.name} ${where(s)}`),
            2,
          )}`
        : "") +
      (noDocs.length ? `; no docs: ${list(noDocs, 3)}` : "") +
      (noKeys.length
        ? `; credentials not documented: ${list(noKeys, 2)}`
        : "") +
      (readOnly.length ? `; read-only in config: ${list(readOnly, 2)}` : "") +
      ".";
    if (done.length === servers.length) return verdict("Pass", evidence);
    const missing = [
      ...noDocs,
      ...servers.filter((s) => named(s) && !keysOk(s)).map((s) => s.name),
    ];
    const fix = `In AGENTS.md or a skill, say when and how to use ${list(missing, 3)}, and how to get each key with the access it needs.`;
    return verdict(done.length ? "Partial" : "Fail", evidence, fix);
  },
};
