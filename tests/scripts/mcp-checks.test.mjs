import { test } from "node:test";
import assert from "node:assert/strict";
import { makeRepo, gatherInProcess } from "./helpers.mjs";

function audit(t, files, harnesses = "claude-code") {
  const repo = makeRepo({ files });
  t.after(repo.cleanup);
  const args = ["--monorepo", "no"];
  if (harnesses) args.push("--harnesses", harnesses);
  return gatherInProcess(repo.root, args).verdicts;
}
const names = (n) => Array.from({ length: n }, (_, i) => `s${i + 1}`);
const servers = (n, extra = {}) =>
  Object.fromEntries(
    names(n).map((s) => [s, { command: `${s}-mcp`, ...extra }]),
  );
const json = (o) => JSON.stringify(o);
const codexToml = (n, extra = "") =>
  names(n)
    .map((s) => `[mcp_servers.${s}]\ncommand = "${s}-mcp"\n${extra}`)
    .join("\n");

const SETUPS = {
  "claude-code": (n, extra) => ({
    ".mcp.json": json({ mcpServers: servers(n, extra) }),
  }),
  codex: (n) => ({ ".codex/config.toml": codexToml(n) }),
  cursor: (n, extra) => ({
    ".cursor/mcp.json": json({ mcpServers: servers(n, extra) }),
  }),
  copilot: (n, extra) => ({
    ".vscode/mcp.json": json({ servers: servers(n, extra) }),
  }),
  gemini: (n, extra) => ({
    ".gemini/settings.json": json({ mcpServers: servers(n, extra) }),
  }),
  windsurf: (n, extra) => ({
    ".devin/mcp_config.json": json({ mcpServers: servers(n, extra) }),
  }),
};

test("mcp-on-demand: the same servers score the same on every deferring harness, and by count elsewhere", (t) => {
  for (const h of ["claude-code", "codex", "cursor", "copilot"]) {
    const v = audit(t, SETUPS[h](6), h)["mcp-on-demand"];
    assert.deepEqual([v.status, v.confidence], ["Pass", "final"], h);
    assert.match(v.evidence, new RegExp(`${h} defers MCP tools; 0 of 6`), h);
  }
  for (const h of ["gemini", "windsurf"]) {
    for (const [n, want] of [
      [3, "Pass"],
      [4, "Partial"],
      [6, "Fail"],
    ]) {
      assert.equal(
        audit(t, SETUPS[h](n), h)["mcp-on-demand"].status,
        want,
        `${h} ${n}`,
      );
    }
  }
});

test("mcp-on-demand: per-server upfront keys and tool search off count for the harness that honors them", (t) => {
  assert.equal(
    audit(t, SETUPS["claude-code"](4, { alwaysLoad: true }))["mcp-on-demand"]
      .status,
    "Partial",
  );
  assert.equal(
    audit(t, SETUPS["claude-code"](4, { deferTools: "never" }))["mcp-on-demand"]
      .status,
    "Pass",
  );
  assert.equal(
    audit(t, SETUPS.copilot(4, { deferTools: "never" }), "copilot")[
      "mcp-on-demand"
    ].status,
    "Partial",
  );
  assert.equal(
    audit(t, SETUPS.copilot(4, { alwaysLoad: true }), "copilot")[
      "mcp-on-demand"
    ].status,
    "Pass",
  );
  const off = (env) => ({
    ...SETUPS["claude-code"](4),
    ".claude/settings.json": json({ env: { ENABLE_TOOL_SEARCH: env } }),
  });
  const v = audit(t, off("false"))["mcp-on-demand"];
  assert.equal(v.status, "Partial");
  assert.match(v.remediation, /ENABLE_TOOL_SEARCH=false/);
  assert.equal(audit(t, off("auto"))["mcp-on-demand"].status, "Pass");
  const denied = {
    ...SETUPS["claude-code"](6),
    ".claude/settings.json": json({ permissions: { deny: ["ToolSearch"] } }),
  };
  assert.equal(audit(t, denied)["mcp-on-demand"].status, "Fail");
});

test("mcp-on-demand: a tool filter counts only for a harness that honors it", (t) => {
  const filter = { includeTools: ["read"] };
  const claudeOff = {
    ...SETUPS["claude-code"](4, filter),
    ".claude/settings.json": json({ env: { ENABLE_TOOL_SEARCH: "0" } }),
  };
  assert.equal(audit(t, claudeOff)["mcp-on-demand"].status, "Partial");
  assert.equal(
    audit(t, SETUPS.gemini(4, filter), "gemini")["mcp-on-demand"].status,
    "Pass",
  );
  assert.equal(
    audit(
      t,
      SETUPS.copilot(4, { deferTools: "never", tools: ["get_issue"] }),
      "copilot",
    )["mcp-on-demand"].status,
    "Pass",
  );
  assert.equal(
    audit(
      t,
      SETUPS.copilot(4, { deferTools: "never", tools: ["*"] }),
      "copilot",
    )["mcp-on-demand"].status,
    "Partial",
  );
});

test("mcp-on-demand: switched-off and subagent-defined servers don't load", (t) => {
  const ws = {
    ".devin/mcp_config.json": json({
      mcpServers: {
        ...servers(2),
        ...Object.fromEntries(
          ["x1", "x2", "x3"].map((s) => [s, { command: s, disabled: true }]),
        ),
      },
    }),
  };
  assert.equal(audit(t, ws, "windsurf")["mcp-on-demand"].status, "Pass");
  assert.equal(
    audit(t, SETUPS.windsurf(6, { disabled: true }), "windsurf")[
      "mcp-on-demand"
    ].status,
    "N/A",
  );
  assert.equal(
    audit(t, SETUPS["claude-code"](4, { alwaysLoad: true, disabled: true }))[
      "mcp-on-demand"
    ].status,
    "Partial",
  );
  const listed = {
    ...SETUPS["claude-code"](4, { alwaysLoad: true }),
    ".claude/settings.json": json({ disabledMcpjsonServers: ["s1"] }),
  };
  assert.equal(audit(t, listed)["mcp-on-demand"].status, "Pass");
  const gemini = {
    ...SETUPS.gemini(3),
    ".gemini/agents/db.md":
      "---\nname: db\ndescription: Database work\nmcpServers:\n  postgres:\n    command: pg-mcp\n---\n",
  };
  assert.equal(audit(t, gemini, "gemini")["mcp-on-demand"].status, "Pass");
});

test("mcp-on-demand: Copilot reads .mcp.json and .github/mcp.json too, and the evidence names the GPT setting", (t) => {
  for (const path of [".mcp.json", ".github/mcp.json"]) {
    const v = audit(
      t,
      { [path]: json({ mcpServers: servers(4, { deferTools: "never" }) }) },
      "copilot",
    )["mcp-on-demand"];
    assert.equal(v.status, "Partial", path);
    assert.match(v.evidence, /toolSearchTool\.enabled/);
  }
});

test("mcp-on-demand: a doc setup line counts only for the harness it names", (t) => {
  const docs = {
    "AGENTS.md":
      "# A\n\nRun `claude mcp add linear https://mcp.linear.app` once.\n",
  };
  assert.equal(audit(t, docs, "windsurf")["mcp-on-demand"].status, "N/A");
  const claude = audit(t, docs)["mcp-on-demand"];
  assert.deepEqual([claude.status, claude.confidence], ["Pass", "final"]);
  const generic = {
    "README.md": "# R\n\nAdd this to your `mcpServers` block.\n",
  };
  assert.equal(
    audit(t, generic, "gemini")["mcp-on-demand"].confidence,
    "candidate",
  );
  assert.equal(
    audit(t, { "README.md": "# R\n" })["mcp-on-demand"].status,
    "N/A",
  );
});

test("mcp-on-demand: aider and unknown agents aren't scored; harnesses unanswered make it a candidate", (t) => {
  const v = audit(t, { "mcp.json": json({ mcpServers: servers(8) }) }, "other")[
    "mcp-on-demand"
  ];
  assert.equal(v.status, "N/A");
  assert.match(v.evidence, /not scored: other/);
  assert.equal(
    audit(t, SETUPS["claude-code"](2), null)["mcp-on-demand"].confidence,
    "candidate",
  );
});

test("mcp-scoped: deny rules, honored filters and subagent servers narrow; allow rules don't", (t) => {
  const two = SETUPS["claude-code"](2);
  const rules = (perms) => ({
    ...two,
    ".claude/settings.json": json({ permissions: perms }),
  });
  const none = audit(t, rules({ allow: ["mcp__s1", "mcp__s2__write"] }))[
    "mcp-scoped"
  ];
  assert.deepEqual([none.status, none.confidence], ["Fail", "candidate"]);
  assert.equal(
    audit(t, rules({ deny: ["mcp__s1__delete"] }))["mcp-scoped"].status,
    "Partial",
  );
  assert.equal(
    audit(t, rules({ deny: ["mcp__s1__delete", "mcp__s2__write"] }))[
      "mcp-scoped"
    ].status,
    "Pass",
  );
  const agent = {
    ...two,
    ".claude/agents/qa.md":
      "---\nname: qa\ndescription: Browser QA\nmcpServers:\n  playwright:\n    command: pw\n---\n",
  };
  const v = audit(t, agent)["mcp-scoped"];
  assert.equal(v.status, "Partial");
  assert.match(v.evidence, /subagents define playwright/);
  assert.equal(
    audit(t, SETUPS.gemini(2, { excludeTools: ["drop"] }), "gemini")[
      "mcp-scoped"
    ].status,
    "Pass",
  );
});

test("mcp-scoped: N/A with no servers, and for a harness that can neither filter nor scope", (t) => {
  assert.equal(audit(t, { "README.md": "# R\n" })["mcp-scoped"].status, "N/A");
  const v = audit(t, SETUPS.windsurf(3), "windsurf")["mcp-scoped"];
  assert.equal(v.status, "N/A");
  assert.match(v.evidence, /windsurf can neither filter/);
  const off = audit(
    t,
    {
      ".codex/config.toml": '[mcp_servers.a]\ncommand = "a"\nenabled = false\n',
    },
    "codex",
  )["mcp-scoped"];
  assert.equal(
    off.evidence,
    "No MCP servers in the repo's settings or subagents for codex; 1 switched-off server(s) don't count.",
  );
});

const GITHUB = {
  type: "http",
  url: "https://api.githubcopilot.com/mcp/",
  headers: { Authorization: "Bearer ${GITHUB_PAT}" },
};

test("mcp-server-docs: a credentialed server needs its key documented; a browser sign-in server needs only a mention", (t) => {
  const mcp = {
    ".mcp.json": json({
      mcpServers: {
        github: GITHUB,
        linear: { type: "http", url: "https://mcp.linear.app/mcp" },
      },
    }),
  };
  const named =
    "Use the `github` MCP server to read PRs. Use the linear MCP server for tickets.\n";
  const partial = audit(t, { ...mcp, "AGENTS.md": `# A\n\n${named}` })[
    "mcp-server-docs"
  ];
  assert.deepEqual(
    [partial.status, partial.confidence],
    ["Partial", "candidate"],
  );
  assert.match(
    partial.evidence,
    /credentials not documented: github \(GITHUB_PAT, Authorization\)/,
  );
  const pass = audit(t, {
    ...mcp,
    "AGENTS.md": `# A\n\n${named}Set GITHUB_PAT to a fine-grained token with read access.\n`,
  })["mcp-server-docs"];
  assert.equal(pass.status, "Pass");
});

test("mcp-server-docs: a generic name in prose and an install line alone don't count", (t) => {
  const v = audit(t, {
    ".mcp.json": json({ mcpServers: { github: { command: "gh-mcp" } } }),
    "AGENTS.md":
      "# A\n\nPush to github to run CI.\n\n`claude mcp add sentry https://mcp.sentry.dev`\n",
  })["mcp-server-docs"];
  assert.equal(v.status, "Fail");
  assert.match(v.evidence, /no docs: github, sentry/);
});

test("mcp-server-docs: a subagent's description says when; a tools:-only name isn't a server", (t) => {
  const v = audit(t, {
    ".claude/agents/qa.md":
      "---\nname: qa\ndescription: Runs browser checks before a release\ntools: Read, mcp__jira__get_issue\nmcpServers:\n  playwright:\n    command: pw\n---\n",
    "AGENTS.md": "# A\n",
  })["mcp-server-docs"];
  assert.equal(v.status, "Pass");
  assert.match(
    v.evidence,
    /documented 1\/1: playwright \.claude\/agents\/qa\.md/,
  );
});

test("mcp-server-docs: only the targeted harnesses' servers count; N/A with none", (t) => {
  const files = {
    ".mcp.json": json({ mcpServers: { github: { command: "gh" } } }),
    ".gemini/settings.json": json({ mcpServers: { db: { command: "db" } } }),
    "AGENTS.md": "# A\n\nThe `github` MCP server reads PRs.\n",
  };
  assert.equal(audit(t, files)["mcp-server-docs"].status, "Pass");
  assert.equal(audit(t, files, "gemini")["mcp-server-docs"].status, "Fail");
  assert.equal(audit(t, files, null)["mcp-server-docs"].status, "Fail");
  assert.equal(
    audit(t, { ...files, "CLAUDE.md": "# C\n" }, null)["mcp-server-docs"]
      .status,
    "Partial",
  );
  assert.equal(
    audit(t, { "README.md": "# R\n" })["mcp-server-docs"].status,
    "N/A",
  );
});

test("mcp-on-demand and mcp-scoped: a Claude deny rule narrows like a tool filter; one with parentheses is ignored", (t) => {
  const off = (deny) => ({
    ...SETUPS["claude-code"](4),
    ".claude/settings.json": json({
      env: { ENABLE_TOOL_SEARCH: "false" },
      permissions: { deny },
    }),
  });
  const all = audit(t, off(names(4).map((s) => `mcp__${s}__write`)));
  assert.equal(all["mcp-on-demand"].status, "Pass");
  assert.equal(all["mcp-scoped"].status, "Pass");
  const parens = audit(t, off(["mcp__s1__run(rm)"]));
  assert.equal(parens["mcp-on-demand"].status, "Partial");
  assert.equal(parens["mcp-scoped"].status, "Fail");
});

test("mcp-scoped: a tools: list is cited but doesn't narrow; with no subagents the evidence says to judge the filter half", (t) => {
  const two = SETUPS["claude-code"](2);
  const listed = audit(t, {
    ...two,
    ".claude/agents/a.md": "---\nname: a\ntools: mcp__s1__read\n---\n",
  })["mcp-scoped"];
  assert.equal(listed.status, "Fail");
  assert.match(
    listed.evidence,
    /1 agent\(s\) with tools: lists \(main session still loads all\)/,
  );
  assert.match(
    audit(t, two)["mcp-scoped"].evidence,
    /no subagents: judge the filter half/,
  );
});

test("mcp-on-demand: Codex inline-table servers are read; docs it can't count say so", (t) => {
  const toml =
    '[mcp_servers]\na = { command = "a", env = { API_TOKEN = "${T}" } }\nb = { command = "b", enabled = false }\n';
  assert.match(
    audit(t, { ".codex/config.toml": toml }, "codex")["mcp-on-demand"].evidence,
    /codex defers MCP tools; 0 of 1 server/,
  );
  const docs = audit(
    t,
    { "README.md": "# R\n\nAdd `mcpServers` to your config.\n" },
    "gemini",
  )["mcp-on-demand"];
  assert.equal(docs.confidence, "candidate");
  assert.match(
    docs.evidence,
    /gemini: the docs set up servers the script can't count/,
  );
});

test("mcp-server-docs: a read-only header is a plus, not a credential", (t) => {
  const v = audit(t, {
    ".mcp.json": json({
      mcpServers: {
        github: {
          type: "http",
          url: "https://api.githubcopilot.com/mcp/",
          headers: { "X-MCP-Readonly": "true" },
        },
      },
    }),
    "AGENTS.md": "# A\n\nUse the `github` MCP server to read PRs.\n",
  })["mcp-server-docs"];
  assert.equal(v.status, "Pass");
  assert.match(v.evidence, /read-only in config: github/);
});

test("mcp-server-docs: a subagent's inline server needs its credentials documented", (t) => {
  const agent =
    "---\nname: tickets\ndescription: Triage Jira tickets\nmcpServers:\n  jira:\n    url: https://jira.example/mcp\n    headers:\n      Authorization: Bearer ${JIRA_TOKEN}\n---\n";
  const v = audit(t, {
    ".claude/agents/tickets.md": agent,
    "AGENTS.md": "# A\n",
  })["mcp-server-docs"];
  assert.equal(v.status, "Fail");
  assert.match(v.evidence, /credentials not documented: jira \(JIRA_TOKEN/);
});

test("mcp-server-docs: list-style subagent servers keep their nested credential lines", (t) => {
  const listed = (item) =>
    `---\nname: tickets\ndescription: Triage Jira tickets\nmcpServers:\n  ${item}\n      url: https://jira.example/mcp\n      args:\n        - --verbose\n      headers:\n        Authorization: Bearer \${JIRA_TOKEN}\n---\n`;
  for (const item of ["- jira:", "- name: jira"]) {
    const repo = audit(t, {
      ".claude/agents/tickets.md": listed(item),
      "AGENTS.md": "# A\n",
    });
    assert.equal(repo["mcp-server-docs"].status, "Fail", item);
    assert.match(
      repo["mcp-server-docs"].evidence,
      /MCP servers documented 0\/1; credentials not documented: jira \(JIRA_TOKEN/,
      item,
    );
  }
});

test("mcp-server-docs: a tools:-only line and generic prose don't document a server", (t) => {
  const v = audit(t, {
    ".mcp.json": json({
      mcpServers: { github: { command: "gh" }, git: { command: "git-mcp" } },
    }),
    ".claude/agents/a.md": "---\nname: a\ntools: mcp__github__read\n---\n",
    "AGENTS.md":
      "# A\n\nDeploy to the server via git push.\n\nCode lives on github and the server builds it.\n\nUse git tools to rebase before pushing.\n",
  })["mcp-server-docs"];
  assert.equal(v.status, "Fail");
  assert.match(v.evidence, /no docs: github, git/);
});

test("mcp-server-docs: a key named without its scope is a candidate that cites the key line", (t) => {
  const v = audit(t, {
    ".mcp.json": json({
      mcpServers: {
        github: { command: "gh", env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" } },
      },
    }),
    "AGENTS.md":
      "# A\n\nUse the `github` MCP server for PRs.\n\nExport GITHUB_TOKEN first.\n",
  })["mcp-server-docs"];
  assert.deepEqual([v.status, v.confidence], ["Pass", "candidate"]);
  assert.match(v.evidence, /github AGENTS\.md:3 \(key AGENTS\.md:5\)/);
});
