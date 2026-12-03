import { test } from "node:test";
import assert from "node:assert/strict";
import { lib, makeRepo, gatherInProcess } from "./helpers.mjs";

const { MCP_SETTINGS_PATHS, parseJsonc, varRefs } = await lib("detectors/mcp");

function mcp(t, files) {
  const repo = makeRepo({ files });
  t.after(repo.cleanup);
  return gatherInProcess(repo.root).mcp;
}

const json = (key, servers) => JSON.stringify({ [key]: servers });
const codex = (names) =>
  names.map((n) => `[mcp_servers.${n}]\ncommand = "${n}-mcp"\n`).join("\n");
const settingsFor = ({ key }, names) => {
  const servers = Object.fromEntries(
    names.map((n) => [n, { command: `${n}-mcp` }]),
  );
  return key === null ? codex(names) : json(key, servers);
};

test("every MCP settings path is read, with one or several servers", (t) => {
  for (const entry of MCP_SETTINGS_PATHS) {
    for (const names of [["alpha"], ["alpha", "beta", "gamma"]]) {
      const out = mcp(t, { [entry.path]: settingsFor(entry, names) });
      assert.deepEqual(
        out.settings_files.map((f) => [
          f.path,
          f.harness,
          f.parse_ok,
          f.mcp_server_count,
        ]),
        [[entry.path, entry.harness, true, names.length]],
        `${entry.path} with ${names.length}`,
      );
      assert.deepEqual(
        out.global_servers.map((s) => [s.name, s.command, s.transport]),
        names.map((n) => [n, `${n}-mcp`, "stdio"]),
        entry.path,
      );
      assert.equal(out.global_server_count, names.length, entry.path);
    }
  }
});

test("all settings paths together are listed in path order", (t) => {
  const files = Object.fromEntries(
    MCP_SETTINGS_PATHS.map((e, i) => [e.path, settingsFor(e, [`s${i}`])]),
  );
  const out = mcp(t, files);
  assert.deepEqual(
    out.settings_files.map((f) => f.path),
    MCP_SETTINGS_PATHS.map((e) => e.path),
  );
  assert.equal(out.global_server_count, MCP_SETTINGS_PATHS.length);
});

test("a server named in several files counts once, with the first file's definition", (t) => {
  const out = mcp(t, {
    ".mcp.json": json("mcpServers", {
      github: { command: "gh-claude" },
      sentry: { command: "sentry-mcp" },
    }),
    ".cursor/mcp.json": json("mcpServers", {
      github: { command: "gh-cursor" },
      linear: { url: "https://mcp.linear.app/sse" },
    }),
    ".vscode/mcp.json": json("servers", { github: { command: "gh-vscode" } }),
  });
  assert.deepEqual(
    out.settings_files.map((f) => f.mcp_server_count),
    [2, 2, 1],
  );
  assert.deepEqual(
    out.global_servers.map((s) => s.name),
    ["github", "sentry", "linear"],
  );
  assert.equal(out.global_servers[0].command, "gh-claude");
  assert.equal(out.global_server_count, 3);
});

test("a malformed dedicated MCP file is reported with parse_ok false, not thrown", (t) => {
  for (const path of [
    ".mcp.json",
    ".cursor/mcp.json",
    ".vscode/mcp.json",
    "mcp.json",
  ]) {
    const out = mcp(t, {
      [path]: '{ "mcpServers": { "github": { "command": "gh" ',
    });
    assert.deepEqual(
      out.settings_files.map((f) => [f.path, f.parse_ok, f.mcp_server_count]),
      [[path, false, 0]],
      path,
    );
    assert.equal(out.global_server_count, 0, path);
  }
});

test("a dedicated file without its servers key is listed with no servers", (t) => {
  const out = mcp(t, {
    ".vscode/mcp.json": json("mcpServers", { github: { command: "gh" } }),
  });
  assert.deepEqual(
    out.settings_files.map((f) => [f.path, f.parse_ok, f.mcp_server_count]),
    [[".vscode/mcp.json", true, 0]],
  );
});

test("a malformed shared settings file doesn't throw", (t) => {
  const gemini = mcp(t, {
    ".gemini/settings.json": '{ "mcpServers": { "s": { "command": "x" } ',
  });
  assert.deepEqual(
    gemini.settings_files.map((f) => [f.path, f.parse_ok, f.mcp_server_count]),
    [[".gemini/settings.json", false, 0]],
  );
  assert.equal(gemini.global_server_count, 0);
  const toml = mcp(t, {
    ".codex/config.toml":
      '[mcp_servers.ok]\ncommand = "ok-mcp"\n[mcp_servers.bad\ncommand = \n',
  });
  assert.deepEqual(
    toml.settings_files.map((f) => [f.path, f.parse_ok]),
    [[".codex/config.toml", true]],
  );
  assert.ok(
    toml.global_servers.some((s) => s.name === "ok" && s.command === "ok-mcp"),
  );
});

test("JSONC settings with comments and trailing commas are read", (t) => {
  const jsonc = `{
    // project servers
    "mcpServers": {
      /* the GitHub server */
      "github": { "command": "gh-mcp", "args": ["--url", "https://x.test/a//b"], },
      "docs": { "url": "https://docs.test/mcp" }, // remote
    },
  }`;
  for (const path of [
    ".cursor/mcp.json",
    ".gemini/settings.json",
    "mcp.json",
  ]) {
    const out = mcp(t, { [path]: jsonc });
    assert.deepEqual(
      out.settings_files.map((f) => [f.parse_ok, f.mcp_server_count]),
      [[true, 2]],
      path,
    );
    assert.deepEqual(
      out.global_servers.map((s) => [s.name, s.transport]),
      [
        ["github", "stdio"],
        ["docs", "http"],
      ],
      path,
    );
  }
});

test("with no MCP config the result is empty, not null", (t) => {
  const out = mcp(t, { "README.md": "# r\n" });
  assert.deepEqual(out.settings_files, []);
  assert.deepEqual(out.global_servers, []);
  assert.equal(out.global_server_count, 0);
  assert.deepEqual(out.claude_settings, []);
  assert.deepEqual(out.agent_configs, []);
  assert.equal(out.agent_configs_dir_exists, false);
  assert.deepEqual(out.tool_lists, []);
  assert.deepEqual(out.doc_setup_lines, []);
  assert.deepEqual(out.server_docs, { files_scanned: 0, servers: [] });
});

test("mcp's parseJsonc returns null for bad input instead of throwing", () => {
  assert.deepEqual(parseJsonc('{"a": 1}'), { a: 1 });
  assert.deepEqual(
    parseJsonc('{"url": "https://x//y", "b": "/* no */", // c\n}'),
    { url: "https://x//y", b: "/* no */" },
  );
  assert.deepEqual(parseJsonc('{"s": "quote \\" // still a string"}'), {
    s: 'quote " // still a string',
  });
  assert.deepEqual(parseJsonc("[1, 2, ]"), [1, 2]);
  for (const bad of ["", "{", "{ a: 1 }", '{"a": 1 /* open', "not json"])
    assert.equal(parseJsonc(bad), null, JSON.stringify(bad));
});

test("varRefs finds ${VAR}, defaults, ${env:VAR} and ${input:id} once each", () => {
  assert.deepEqual(
    varRefs([
      "${TOKEN}",
      "Bearer ${TOKEN}",
      "${HOST:-localhost}",
      "${env:API_KEY}",
      "${input:pat}",
      "$PLAIN",
      42,
      null,
    ]),
    ["TOKEN", "HOST", "API_KEY", "input:pat"],
  );
});
