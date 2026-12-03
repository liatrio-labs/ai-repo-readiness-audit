import { test } from "node:test";
import assert from "node:assert/strict";
import { makeRepo, gatherInProcess } from "./helpers.mjs";

const START = process.cwd();

const check68 = (t, files, harnesses = "claude-code") => {
  const repo = makeRepo({ files });
  t.after(() => {
    process.chdir(START);
    repo.cleanup();
  });
  return gatherInProcess(repo.root, ["--harnesses", harnesses]).verdicts[
    "mcp-on-demand"
  ];
};
const BROKEN =
  '{ "mcpServers": { "a": { "command": "a" }, "b": { "command": "b" } ';
const ONE = '{ "mcpServers": { "x": { "command": "x" } } }\n';

test("check mcp-on-demand is a candidate naming any MCP file it can't parse", (t) => {
  for (const [path, harness, other] of [
    [".mcp.json", "claude-code", ".cursor/mcp.json"],
    [".gemini/settings.json", "gemini", ".mcp.json"],
  ]) {
    const v = check68(
      t,
      { [path]: BROKEN, [other]: ONE },
      `${harness},${other === ".mcp.json" ? "claude-code" : "cursor"}`,
    );
    assert.equal(v.confidence, "candidate", path);
    assert.match(
      v.evidence,
      new RegExp(
        `could not parse ${path.replace(/\\/g, "\\\\").replace(/\./g, "\\.")}`,
      ),
      path,
    );
  }
  const mixed = check68(
    t,
    {
      ".gemini/settings.json": JSON.stringify({
        mcpServers: Object.fromEntries(
          "abcd".split("").map((n) => [n, { command: n }]),
        ),
      }),
      ".mcp.json": BROKEN,
    },
    "claude-code,gemini",
  );
  assert.deepEqual([mixed.status, mixed.confidence], ["Partial", "candidate"]);
});

test("check mcp-on-demand stays final when every MCP file parses", (t) => {
  const v = check68(t, { ".mcp.json": ONE });
  assert.deepEqual([v.status, v.confidence], ["Pass", "final"]);
  assert.doesNotMatch(v.evidence, /could not parse/);
});
