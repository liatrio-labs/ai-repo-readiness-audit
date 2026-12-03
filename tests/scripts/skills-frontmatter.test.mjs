import { test } from "node:test";
import assert from "node:assert/strict";
import { readSafe } from "../../ai-repo-readiness-audit/scripts/lib/detectors/utils.mjs";
import { makeRepo, gatherInProcess } from "./helpers.mjs";

const START = process.cwd();

const crlf = (s) => s.replace(/\n/g, "\r\n");
const BOM = "\uFEFF";

test("readSafe drops a leading UTF-8 BOM", (t) => {
  const repo = makeRepo({
    files: { "a.json": `${BOM}{"a": 1}\n`, "b.txt": `x${BOM}y\n` },
  });
  t.after(() => {
    process.chdir(START);
    repo.cleanup();
  });
  process.chdir(repo.root);
  assert.equal(readSafe("a.json"), '{"a": 1}\n');
  assert.equal(readSafe("b.txt"), `x${BOM}y\n`);
});

test("a BOM changes no verdict across a full audit", (t) => {
  const servers = Object.fromEntries(
    "abcdef".split("").map((n) => [n, { command: n }]),
  );
  const files = {
    "AGENTS.md": "# Agents\n\nRun `npm test`.\n",
    ".claude/skills/review/SKILL.md":
      "---\nname: review\ndescription: Reviews PRs.\n---\n# Review\n",
    ".claude/settings.json": JSON.stringify(
      { permissions: { deny: ["Bash(rm -rf:*)"] } },
      null,
      2,
    ),
    ".claude/agents/reviewer.md":
      "---\nname: reviewer\ntools: Read, Grep\n---\nReview.\n",
    ".mcp.json": JSON.stringify({ mcpServers: servers }, null, 2),
    "package.json": JSON.stringify(
      {
        name: "x",
        workspaces: ["packages/*"],
        scripts: { test: "node --test" },
      },
      null,
      2,
    ),
    "packages/a/package.json": JSON.stringify(
      { name: "a", scripts: { test: "node --test" } },
      null,
      2,
    ),
  };
  const audit = (prefix) => {
    const repo = makeRepo({
      files: Object.fromEntries(
        Object.entries(files).map(([p, c]) => [p, prefix + crlf(c)]),
      ),
    });
    t.after(() => {
      process.chdir(START);
      repo.cleanup();
    });
    const v = gatherInProcess(repo.root, [
      "--harnesses",
      "claude-code",
    ]).verdicts;
    return Object.fromEntries(
      Object.entries(v).map(([n, x]) => [
        n,
        [x.status, x.confidence, x.evidence.replaceAll(repo.root, "<root>")],
      ]),
    );
  };
  const plain = audit("");
  assert.equal(plain["skill-descriptions"][0], "Pass");
  assert.equal(plain["mcp-server-docs"][0], "Fail");
  assert.deepEqual(audit(BOM), plain);
});
