import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  audit,
  gatherInProcess,
  makeRepo,
  repo,
} from "./wayfinding-helpers.mjs";

test("Check skill-and-tool-direction cites the line that directs the agent to a skill, not the first mention", (t) => {
  const skill = (n) =>
    `---\nname: ${n}\ndescription: Does ${n}.\n---\n# ${n}\n`;
  const repo = makeRepo({
    files: {
      "AGENTS.md": [
        "# Agents",
        "",
        "This repo holds the `audit` and `fix` skill packages.",
        "",
        "| Term | Meaning |",
        "| --- | --- |",
        "| audit | A run of the `audit` skill |",
        "| fix | A run of the `fix` skill |",
        "",
        "## Tools",
        "",
        "- Use `/audit` to audit a repo.",
        "- Prefer the `fix` skill for findings.",
        "",
      ].join("\n"),
      "audit/SKILL.md": skill("audit"),
      "fix/SKILL.md": skill("fix"),
    },
  });
  t.after(repo.cleanup);
  const hits = gatherInProcess(
    repo.root,
  ).agents_md_signals.tool_directions.hits.filter((h) => h.kind === "skill");
  assert.deepEqual(
    hits.map((h) => [h.name, h.line]),
    [
      ["audit", 12],
      ["fix", 13],
    ],
  );
});

test("Check skill-and-tool-direction prefers a line that tells the agent to use a skill over one that only says the verb", (t) => {
  const skill = (n) =>
    `---\nname: ${n}\ndescription: Does ${n}.\n---\n# ${n}\n`;
  const repo = makeRepo({
    files: {
      "AGENTS.md": [
        "# Agents",
        "",
        "| Term | Meaning |",
        "| --- | --- |",
        "| fix | A run of the `fix` skill |",
        "",
        "Each run of the `lint` skill writes a report.",
        "",
        "## Tools",
        "",
        "- Use the `fix` skill for findings.",
        "- Before you push, run the `lint` skill.",
        "",
      ].join("\n"),
      "fix/SKILL.md": skill("fix"),
      "lint/SKILL.md": skill("lint"),
    },
  });
  t.after(repo.cleanup);
  const hits = gatherInProcess(
    repo.root,
  ).agents_md_signals.tool_directions.hits.filter((h) => h.kind === "skill");
  assert.deepEqual(
    hits.map((h) => [h.name, h.line]),
    [
      ["fix", 11],
      ["lint", 12],
    ],
  );
});

test("MCP server names appear in tool-direction hits when .mcp.json is present", (t) => {
  const repo = makeRepo({
    files: {
      "AGENTS.md": "# Agents\n\nUse the github MCP server to read CI status.\n",
      ".mcp.json": JSON.stringify({
        mcpServers: { github: { command: "gh-mcp" } },
      }),
    },
  });
  t.after(repo.cleanup);
  const facts = gatherInProcess(repo.root);
  assert.ok(
    facts.agents_md_signals.tool_directions.hits.some(
      (h) => h.kind === "mcp" && h.name === "github",
    ),
  );
  assert.ok(facts.mcp);
});

test("e2e: well-formed repo scores the content checks from files", () => {
  const agents = [
    "# Agents",
    "",
    "## Glossary",
    "",
    "| Term | Meaning |",
    "| --- | --- |",
    "| audit | a run |",
    "| check | an item |",
    "| section | a group |",
    "",
    "**Commits:** Conventional commits — `type(scope): message`.",
    "**Branches:** `feature/<x>` for new work.",
    "",
    "Update `docs/ARCHITECTURE.md` when the structure changes.",
    "",
    "## Guardrails",
    "",
    "Do not run any of the following without explicit user confirmation:",
    "",
    "- `git push --force`",
    "- `rm -rf` outside temp dirs",
    "",
    "- Use `/audit` to run an audit.",
    "- Use the `gh` CLI for pull requests.",
    "",
    "@docs/ARCHITECTURE.md",
    "@docs/DEVELOPMENT.md",
    "",
  ].join("\n");
  const { root, cleanup } = makeRepo({
    files: {
      "AGENTS.md": agents,
      "package.json": JSON.stringify({
        name: "x",
        scripts: { test: "node --test", lint: "eslint ." },
      }),
      "docs/ARCHITECTURE.md":
        "# Architecture\n\n## Overview\n\nText.\n\n## Key design decisions\n\nText.\n",
      "docs/DEVELOPMENT.md":
        "# Development\n\nRun `npm install`, then `npm test` and `npm run lint`.\n\nAlso `npm run nope`.\n",
      "CHANGELOG.md": "# Changelog\n\nTODO: release notes\n",
      "docs/_snippets/example.md": "```js\n// todo\n```\n",
      "audit/SKILL.md": "---\nname: audit\ndescription: Run an audit.\n---\n",
      ".claude/settings.json": JSON.stringify(
        {
          permissions: {
            deny: ["Bash(git reset --hard:*)"],
            ask: ["Bash(rm -rf:*)"],
          },
        },
        null,
        2,
      ),
    },
    symlinks: { "CLAUDE.md": "AGENTS.md" },
    commits: ["feat(x): first", "fix: second", "not conventional"],
  });
  try {
    const out = gatherInProcess(root, [
      "--harnesses",
      "claude-code",
      "--monorepo",
      "no",
    ]);
    assert.deepEqual(out.documentation_set.excluded_generated, [
      "CHANGELOG.md",
      "docs/_snippets/example.md",
    ]);
    assert.deepEqual(out.agents_md_signals.destructive.prose_commands, [
      "git push --force",
      "rm -rf",
    ]);
    assert.equal(out.agents_md_signals.conventions.conventional_subjects, 2);
    const dev = out.doc_signals.development.find(
      (d) => d.path === "docs/DEVELOPMENT.md",
    );
    assert.equal(dev.resolved_count, 3);
    assert.deepEqual(dev.unresolved, [{ line: 5, command: "npm run nope" }]);
    assert.equal(out.verdicts["development-guide"].status, "Partial");
  } finally {
    cleanup();
  }
});

test("check destructive-action-guardrails: committed settings.local.json hooks, Codex prompt rules and Gemini excludes count", (t) => {
  const hook = {
    hooks: {
      PreToolUse: [
        {
          matcher: "Bash",
          hooks: [{ type: "command", command: "./guard.sh" }],
        },
      ],
    },
  };
  const { root, cleanup } = makeRepo({
    files: {
      "AGENTS.md": "# Agents\n",
      ".codex/rules/default.rules":
        'prefix_rule(pattern = ["rm", "-rf"], decision = "prompt")\n',
      ".gemini/settings.json": JSON.stringify({
        tools: {
          exclude: [
            "run_shell_command(rm -rf)",
            "run_shell_command(git push --force)",
          ],
        },
      }),
    },
  });
  t.after(cleanup);
  mkdirSync(join(root, ".claude"));
  writeFileSync(
    join(root, ".claude/settings.local.json"),
    JSON.stringify(hook),
  );
  for (const args of [
    ["add", "-f", ".claude/settings.local.json"],
    ["commit", "-q", "--no-verify", "-m", "chore: hook"],
  ])
    execFileSync("git", args, { cwd: root });
  const out = gatherInProcess(root, [
    "--harnesses",
    "claude-code,codex,gemini",
    "--monorepo",
    "no",
  ]);
  const g = out.agents_md_signals.destructive.harness_guards;
  assert.deepEqual(
    g.confirm.map((c) => c.harness),
    ["claude-code", "codex"],
  );
  assert.equal(g.confirm[0].file, ".claude/settings.local.json");
  assert.deepEqual(g.rules[".gemini/settings.json"], [
    "rm -rf",
    "git push --force",
  ]);
  assert.equal(out.verdicts["destructive-action-guardrails"].status, "Pass");

  const legacy = makeRepo({
    files: {
      "AGENTS.md": "# Agents\n",
      ".gemini/settings.json": JSON.stringify({
        excludeTools: ["run_shell_command(rm -rf)"],
      }),
    },
  });
  t.after(legacy.cleanup);
  assert.deepEqual(
    gatherInProcess(legacy.root, ["--harnesses", "gemini"]).agents_md_signals
      .destructive.harness_guards.rules,
    { ".gemini/settings.json": ["rm -rf"] },
  );
});

test("check destructive-action-guardrails: Gemini with the shell tool excluded, or limited by an allow-list, blocks what it doesn't allow", (t) => {
  const guards = (settings) => {
    const repo = makeRepo({
      files: {
        "AGENTS.md": "# Agents\n",
        ".gemini/settings.json": JSON.stringify(settings),
      },
    });
    t.after(repo.cleanup);
    const out = gatherInProcess(repo.root, ["--harnesses", "gemini"]);
    return [
      out.agents_md_signals.destructive.harness_guards.rules[
        ".gemini/settings.json"
      ] ?? [],
      out.verdicts["destructive-action-guardrails"].status,
    ];
  };
  const all = [
    "rm -rf",
    "git push --force",
    "git reset --hard",
    "git clean -fd",
    "drop table/database",
    "terraform destroy",
    "kubectl delete",
    "truncate",
  ];
  assert.deepEqual(guards({ tools: { exclude: ["run_shell_command"] } }), [
    all,
    "Pass",
  ]);
  assert.deepEqual(guards({ excludeTools: ["ShellTool"] }), [all, "Pass"]);
  assert.deepEqual(
    guards({ tools: { core: ["run_shell_command(ls)", "read_file"] } }),
    [all, "Pass"],
  );
  assert.deepEqual(guards({ coreTools: ["read_file"] }), [all, "Pass"]);
  assert.deepEqual(
    guards({
      tools: {
        core: ["run_shell_command(git)", "run_shell_command(npm test)"],
      },
    }),
    [all.filter((c) => !c.startsWith("git ")), "Pass"],
  );
  assert.deepEqual(
    guards({ tools: { core: ["run_shell_command", "read_file"] } }),
    [[], "Fail"],
  );
});

test("check destructive-action-guardrails: an untracked settings.local.json is personal: its hooks and rules don't count", (t) => {
  const local = {
    permissions: { deny: ["Bash(rm -rf:*)", "Bash(git push --force:*)"] },
    hooks: { PreToolUse: [{ matcher: "Bash", hooks: [] }] },
  };
  const { root, cleanup } = makeRepo({ files: { "AGENTS.md": "# Agents\n" } });
  t.after(cleanup);
  mkdirSync(join(root, ".claude"), { recursive: true });
  writeFileSync(
    join(root, ".claude/settings.local.json"),
    JSON.stringify(local),
  );
  const untracked = gatherInProcess(root, ["--harnesses", "claude-code"]);
  assert.deepEqual(untracked.agents_md_signals.destructive.harness_guards, {
    rules: {},
    confirm: [],
    shell_allowed: [],
  });
  assert.equal(
    untracked.verdicts["destructive-action-guardrails"].status,
    "Fail",
  );
  for (const args of [
    ["add", "-f", ".claude/settings.local.json"],
    ["commit", "-q", "--no-verify", "-m", "chore: share settings"],
  ])
    execFileSync("git", args, { cwd: root });
  const tracked = gatherInProcess(root, ["--harnesses", "claude-code"]);
  assert.deepEqual(tracked.agents_md_signals.destructive.harness_guards.rules, {
    ".claude/settings.local.json": ["rm -rf", "git push --force"],
  });
  assert.equal(
    tracked.verdicts["destructive-action-guardrails"].status,
    "Pass",
  );
});

test("check destructive-action-guardrails: settings read as JSONC and only when committed; an allowed shell makes it a candidate", (t) => {
  const deny2 = { deny: ["Bash(rm -rf:*)", "Bash(git push --force:*)"] };
  const run = (files, harness = "claude-code") => {
    const repo = makeRepo({ files: { "AGENTS.md": "# Agents\n", ...files } });
    t.after(repo.cleanup);
    const out = gatherInProcess(repo.root, ["--harnesses", harness]);
    return {
      g: out.agents_md_signals.destructive.harness_guards,
      v: out.verdicts["destructive-action-guardrails"],
      root: repo.root,
    };
  };
  const jsonc = run(
    {
      ".gemini/settings.json":
        '{\n  // block the worst\n  "tools": { "exclude": ["run_shell_command(rm -rf)", "run_shell_command(git push --force)",] }\n}\n',
    },
    "gemini",
  );
  assert.deepEqual(
    [
      jsonc.g.rules[".gemini/settings.json"],
      jsonc.v.status,
      jsonc.v.confidence,
    ],
    [["rm -rf", "git push --force"], "Pass", "final"],
  );

  const { root, v } = run({});
  assert.equal(v.status, "Fail");
  mkdirSync(join(root, ".claude"), { recursive: true });
  writeFileSync(
    join(root, ".claude/settings.json"),
    JSON.stringify({ permissions: deny2 }),
  );
  assert.deepEqual(
    gatherInProcess(root, ["--harnesses", "claude-code"]).agents_md_signals
      .destructive.harness_guards.rules,
    {},
  );
  for (const args of [
    ["add", "-f", ".claude/settings.json"],
    ["commit", "-q", "--no-verify", "-m", "chore: settings"],
  ])
    execFileSync("git", args, { cwd: root });
  assert.equal(
    gatherInProcess(root, ["--harnesses", "claude-code"]).verdicts[
      "destructive-action-guardrails"
    ].status,
    "Pass",
  );

  for (const allow of [
    "Bash(bash:*)",
    "Bash(sh -c:*)",
    "Bash(sudo:*)",
    "Bash(env:*)",
    "Bash",
    "Bash(*)",
    "Bash(:*)",
    "Bash(python -c:*)",
    "Bash(python3:*)",
    "Bash(node -e:*)",
    "Bash(node --eval:*)",
    "Bash(ruby -e:*)",
    "Bash(perl -E:*)",
    "Bash(php -r:*)",
    "Bash(deno eval:*)",
  ]) {
    const { g, v: w } = run({
      ".claude/settings.json": JSON.stringify({
        permissions: { ...deny2, allow: [allow] },
      }),
    });
    assert.deepEqual(
      [g.shell_allowed, w.status, w.confidence],
      [[".claude/settings.json"], "Pass", "candidate"],
      allow,
    );
    assert.match(
      w.evidence,
      /\.claude\/settings\.json allows a shell, which runs any command \(to confirm\)/,
    );
  }
  for (const allow of [
    "Bash(bashful:*)",
    "Bash(shellcheck:*)",
    "Bash(npm test:*)",
    "Bash(python -m pytest:*)",
    "Bash(node scripts/build.js:*)",
    "Bash(ruby -v)",
    "Bash(nodemon:*)",
  ]) {
    const { g, v: w } = run({
      ".claude/settings.json": JSON.stringify({
        permissions: { ...deny2, allow: [allow] },
      }),
    });
    assert.deepEqual(
      [g.shell_allowed, w.status, w.confidence],
      [[], "Pass", "final"],
      allow,
    );
  }
  for (const allow of ["Shell", "Shell(*)"]) {
    const { g, v: w } = run(
      {
        ".cursor/cli.json": JSON.stringify({
          permissions: {
            deny: ["Shell(rm -rf)", "Shell(git push --force)"],
            allow: [allow],
          },
        }),
      },
      "cursor",
    );
    assert.deepEqual(
      [g.shell_allowed, w.status, w.confidence],
      [[".cursor/cli.json"], "Pass", "candidate"],
      allow,
    );
  }
  const core = run(
    {
      ".gemini/settings.json": JSON.stringify({
        tools: {
          core: ["run_shell_command(sh)", "run_shell_command(npm test)"],
        },
      }),
    },
    "gemini",
  );
  assert.deepEqual(
    [core.g.shell_allowed, core.v.status, core.v.confidence],
    [[".gemini/settings.json"], "Pass", "candidate"],
  );
});

test("check destructive-action-guardrails: a prefix deny covers every command under it; a Claude allow reaches the other settings file; Devin's Exec rules", (t) => {
  const run = (files, harness) => {
    const repo = makeRepo({ files: { "AGENTS.md": "# Agents\n", ...files } });
    t.after(repo.cleanup);
    const out = gatherInProcess(repo.root, ["--harnesses", harness]);
    return {
      g: out.agents_md_signals.destructive.harness_guards,
      v: out.verdicts["destructive-action-guardrails"],
    };
  };
  const git3 = ["git push --force", "git reset --hard", "git clean -fd"];
  for (const [file, deny, harness] of [
    [".claude/settings.json", "Bash(git:*)", "claude-code"],
    [".cursor/cli.json", "Shell(git)", "cursor"],
    [".devin/config.json", "Exec(git)", "windsurf"],
  ]) {
    const { g, v } = run(
      { [file]: JSON.stringify({ permissions: { deny: [deny] } }) },
      harness,
    );
    assert.deepEqual([g.rules[file], v.status], [git3, "Pass"], deny);
  }
  const gem = run(
    {
      ".gemini/settings.json": JSON.stringify({
        tools: { exclude: ["run_shell_command(git)"] },
      }),
    },
    "gemini",
  );
  assert.deepEqual(gem.g.rules[".gemini/settings.json"], git3);

  const split = makeRepo({
    files: {
      "AGENTS.md": "# Agents\n",
      ".claude/settings.json": JSON.stringify({
        permissions: { deny: ["Bash(rm -rf:*)", "Bash(git push --force:*)"] },
      }),
    },
  });
  t.after(split.cleanup);
  writeFileSync(
    join(split.root, ".claude/settings.local.json"),
    JSON.stringify({ permissions: { allow: ["Bash(bash:*)"] } }),
  );
  for (const args of [
    ["add", "-f", ".claude/settings.local.json"],
    ["commit", "-q", "--no-verify", "-m", "chore: share settings"],
  ])
    execFileSync("git", args, { cwd: split.root });
  const out = gatherInProcess(split.root, ["--harnesses", "claude-code"]);
  assert.deepEqual(
    [
      out.agents_md_signals.destructive.harness_guards.shell_allowed,
      out.verdicts["destructive-action-guardrails"].status,
      out.verdicts["destructive-action-guardrails"].confidence,
    ],
    [[".claude/settings.local.json"], "Pass", "candidate"],
  );
  assert.match(
    out.verdicts["destructive-action-guardrails"].evidence,
    /but \.claude\/settings\.local\.json allows a shell/,
  );

  const all = [
    "rm -rf",
    "git push --force",
    "git reset --hard",
    "git clean -fd",
    "drop table/database",
    "terraform destroy",
    "kubectl delete",
    "truncate",
  ];
  for (const [file, deny, harness] of [
    [".claude/settings.json", "Bash", "claude-code"],
    [".claude/settings.json", "Bash(*)", "claude-code"],
    [".cursor/cli.json", "Shell(*)", "cursor"],
    [".devin/config.json", "Exec", "windsurf"],
    [".devin/config.json", "Exec(*)", "windsurf"],
  ]) {
    const { g, v } = run(
      { [file]: JSON.stringify({ permissions: { deny: [deny] } }) },
      harness,
    );
    assert.deepEqual(
      [g.rules[file], v.status, v.confidence],
      [all, "Pass", "final"],
      deny,
    );
  }
  const claudeDeny = {
    ".claude/settings.json": JSON.stringify({
      permissions: { deny: ["Bash(rm -rf:*)", "Bash(git push --force:*)"] },
    }),
  };
  for (const h of ["claude-code,aider", "claude-code,other"]) {
    const silent = run(claudeDeny, h).v;
    assert.deepEqual(
      [silent.status, silent.confidence],
      ["Partial", "final"],
      h,
    );
    assert.match(silent.evidence, /aider|other/, h);
    assert.match(
      silent.remediation,
      /in AGENTS\.md: (aider|other) has no settings/,
      h,
    );
    const named = run(
      {
        ...claudeDeny,
        "AGENTS.md": "# Agents\n\nNever run `rm -rf` or `git push --force`.\n",
      },
      h,
    ).v;
    assert.deepEqual([named.status, named.confidence], ["Pass", "final"], h);
  }
  for (const alias of ["devin", "Devin CLI"]) {
    const { v } = run(
      {
        ".devin/config.json": JSON.stringify({
          permissions: { deny: ["Exec(rm -rf)", "Exec(git push --force)"] },
        }),
      },
      alias,
    );
    assert.deepEqual([v.status, v.confidence], ["Pass", "final"], alias);
  }
  for (const allow of ["Exec", "Exec(*)", "Exec(bash)"]) {
    const { g, v } = run(
      {
        ".devin/config.json": JSON.stringify({
          permissions: {
            deny: ["Exec(rm -rf)", "Exec(git push --force)"],
            allow: [allow],
          },
        }),
      },
      "windsurf",
    );
    assert.deepEqual(
      [g.shell_allowed, v.status, v.confidence],
      [[".devin/config.json"], "Pass", "candidate"],
      allow,
    );
  }
});

test("e2e: anti-patterns and monorepo globs", () => {
  const tree = ["```", "src/", "├── a.ts", "└── b.ts", "```"].join("\n");
  const longBlock = ["```bash", ...Array(16).fill("echo hi"), "```"].join("\n");
  const { root, cleanup } = makeRepo({
    files: {
      "AGENTS.md": `# Agents\n\n${tree}\n\nRun \`make test\` before pushing.\n\nUse 2-space indentation and single quotes.\n\nTODO: finish this\n`,
      Makefile: "test:\n\tgo test ./...\n",
      ".editorconfig": "root = true\n",
      "docs/GUIDE.md": `# Guide\n\n${longBlock}\n`,
      "packages/a/AGENTS.md": "# A\n",
      "packages/a/package.json": "{}",
      "packages/b/package.json": "{}",
    },
    symlinks: { "packages/a/CLAUDE.md": "AGENTS.md" },
  });
  try {
    const out = gatherInProcess(root, [
      "--harnesses",
      "claude-code",
      "--monorepo",
      "packages/*",
    ]);
    const v = out.verdicts;
    assert.equal(out.agents_md_signals.discoverable.offender_count, 3);
    assert.equal(v["agents-md-non-discoverable"].status, "Fail");
    assert.equal(v["domain-glossary"].status, "N/A");
    assert.equal(v["destructive-action-guardrails"].status, "Fail");
    assert.equal(v["no-long-code-blocks"].status, "Pass");
    assert.match(
      v["no-long-code-blocks"].evidence,
      /^1 code block in AGENTS\.md, each 10 lines or fewer\.$/,
    );
    assert.equal(v["no-placeholders"].status, "Fail");
    const mp = out.agents_md_signals.monorepo_packages;
    assert.deepEqual(
      mp.dirs.map((d) => [d.dir, d.kind]),
      [
        ["packages/a", "linked"],
        ["packages/b", "none"],
      ],
    );
    assert.equal(mp.clean_count, 0);
    assert.equal(v["nested-agents-md"].status, "Partial");
    assert.match(
      v["nested-agents-md"].evidence,
      /0\/2 packages pass; packages\/a \(CLAUDE\.md only links\), packages\/b \(no AGENTS\.md\)/,
    );
    assert.equal(v["nested-agents-md"].confidence, "final");
  } finally {
    cleanup();
  }
});

test("Check commit-and-branch-conventions cites a dash-style branch rule from AGENTS.md", (t) => {
  const root = repo(t, {
    "AGENTS.md":
      "# Agents\n\n## Conventions\n\n- Use conventional commits.\n- Name branches `<type>-<short-description>`, e.g. `feat-leaderboard-filter`. Never put `/` in a branch name; it breaks some automation.\n",
  });
  const c = audit(root).agents_md_signals.conventions;
  assert.deepEqual(
    c.branch_lines.map((l) => l.line),
    [6],
  );
});

test("Check commit-and-branch-conventions evidence cites every branch line, not just the first", (t) => {
  const root = repo(t, {
    "AGENTS.md":
      "# Agents\n\n- Use conventional commits.\n- Branches are named after the ticket.\n- Branch names use `feat-<desc>`.\n",
  });
  const v = audit(root).verdicts["commit-and-branch-conventions"];
  assert.match(v.evidence, /branch: AGENTS\.md:4, 5;/);
});

test("e2e: Check agents-md-only-instruction-file scores AGENTS.md as the only instruction file, per the first table of its rules", () => {
  const audit = (files, args = ["--harnesses", "claude-code"]) => {
    const r = makeRepo({ files });
    try {
      return gatherInProcess(r.root, args);
    } finally {
      r.cleanup();
    }
  };
  const v10 = (files, harnesses = "claude-code") =>
    audit(files, ["--harnesses", harnesses]).verdicts[
      "agents-md-only-instruction-file"
    ];
  const AG = { "AGENTS.md": "# Agents\n" };

  let v = v10(AG);
  assert.deepEqual(
    [v.status, v.evidence],
    ["Pass", "AGENTS.md is the only instruction file."],
  );
  for (const harnesses of ["claude-code", "codex"]) {
    v = v10({ ...AG, "CLAUDE.md": "@AGENTS.md\n" }, harnesses);
    assert.equal(v.status, "Partial", harnesses);
    assert.match(
      v.evidence,
      /^CLAUDE\.md only imports AGENTS\.md; AGENTS\.md alone is enough: Claude Code v2\.1\.277\+ reads AGENTS\.md/,
    );
  }
  assert.equal(
    v10({ ...AG, ".claude/CLAUDE.md": "@../AGENTS.md\n" }).status,
    "Partial",
  );
  assert.equal(
    v10({ ...AG, "CLAUDE.md": "- Instructions:\n    @AGENTS.md\n" }).status,
    "Fail",
  );
  assert.equal(
    v10({
      ...AG,
      "CLAUDE.md":
        "<!-- Claude reads AGENTS.md. -->\n@AGENTS.md\n\n<!--\nnotes\n-->\n",
    }).status,
    "Partial",
  );
  v = v10({ ...AG, "CLAUDE.md": "# Claude\n\n@AGENTS.md\n\nUse plan mode.\n" });
  assert.deepEqual(
    [v.status, v.evidence],
    [
      "Fail",
      "CLAUDE.md:3 imports AGENTS.md and adds 2 lines of its own (CLAUDE.md:1, 5).",
    ],
  );
  for (const claude of [
    "# Claude\n```\n@AGENTS.md\n```\n",
    "# Claude\n\n    @AGENTS.md\n",
    "Read `@AGENTS.md` first.\n",
    "<!--\n@AGENTS.md\n-->\n",
    "See AGENTS.md for everything.\n",
  ]) {
    v = v10({ ...AG, "CLAUDE.md": claude });
    assert.deepEqual(
      [v.status, v.evidence],
      [
        "Fail",
        "AGENTS.md and CLAUDE.md aren't linked, so harnesses read different instructions.",
      ],
      claude,
    );
  }
  v = v10({ ...AG, ".claude/CLAUDE.md": "# Agents\n" });
  assert.deepEqual(
    [v.status, v.evidence],
    ["Fail", ".claude/CLAUDE.md is a copy of AGENTS.md, which drifts."],
  );
  const rev = makeRepo({
    files: { "CLAUDE.md": "# A\n" },
    symlinks: { "AGENTS.md": "CLAUDE.md" },
  });
  try {
    for (const h of ["claude-code", "claude-code,codex"]) {
      const out = gatherInProcess(rev.root, ["--harnesses", h]);
      assert.deepEqual(
        [
          out.verdicts["agents-md-only-instruction-file"].status,
          out.verdicts["agents-md-only-instruction-file"].evidence,
        ],
        [
          "Partial",
          "AGENTS.md is a symlink to CLAUDE.md; AGENTS.md alone is enough: Claude Code v2.1.277+ reads AGENTS.md when there's no CLAUDE.md.",
        ],
        h,
      );
      assert.match(
        out.verdicts["agents-md-only-instruction-file"].remediation,
        /^Make AGENTS\.md the real file \(move CLAUDE\.md into it\)/,
      );
      assert.deepEqual(
        [out.briefing.file, out.briefing.state],
        ["AGENTS.md", "read"],
      );
    }
  } finally {
    rev.cleanup();
  }
  const only = { "CLAUDE.md": "# Claude\n" };
  assert.equal(v10(only).status, "Partial");
  v = v10(only, "claude-code,codex");
  assert.deepEqual(
    [v.status, v.evidence],
    ["Fail", "Only CLAUDE.md, which codex doesn't read."],
  );
  assert.equal(v10({ "CLAUDE.md": "@AGENTS.md\n" }).status, "Partial");
  v = v10({ "agents.md": "# Agents\n" });
  assert.deepEqual(
    [v.status, v.remediation],
    ["Partial", "Rename agents.md to AGENTS.md."],
  );
  assert.equal(v10({ "README.md": "# x\n" }).status, "Fail");
  v = audit(
    {
      ...only,
      ".codex/config.toml": 'model = "o3"\n',
      ".claude/settings.json": "{}",
    },
    [],
  ).verdicts["agents-md-only-instruction-file"];
  assert.deepEqual([v.status, v.confidence], ["Fail", "candidate"]);
  assert.match(v.evidence, /\(harnesses from repo config\)$/);
});

test("e2e: the briefing checks read the file the briefing-file rules pick", () => {
  const run = (files, harnesses) => {
    const r = makeRepo({ files });
    try {
      return gatherInProcess(r.root, [
        ...(harnesses ? ["--harnesses", harnesses] : []),
      ]);
    } finally {
      r.cleanup();
    }
  };
  const AG = {
    "AGENTS.md":
      "# Agents\n\n## Glossary\n\n| Term | Meaning |\n| --- | --- |\n| a | b |\n| c | d |\n| e | f |\n",
  };
  const CL = { "CLAUDE.md": "# Claude\n\nClaude's own notes.\n" };
  const pick = (files, harnesses) => {
    const out = run(files, harnesses);
    return [
      out.briefing.file,
      out.briefing.state,
      out.verdicts["domain-glossary"].status,
    ];
  };
  assert.deepEqual(pick(AG, "claude-code,codex"), [
    "AGENTS.md",
    "read",
    "Pass",
  ]);
  assert.deepEqual(
    pick({ ...AG, "CLAUDE.md": "@AGENTS.md\n" }, "claude-code,codex"),
    ["AGENTS.md", "read", "Pass"],
  );
  assert.deepEqual(pick(CL, "claude-code"), ["CLAUDE.md", "read", "N/A"]);
  assert.deepEqual(pick({ ...AG, ...CL }, "claude-code"), [
    "CLAUDE.md",
    "read",
    "N/A",
  ]);
  assert.deepEqual(pick({ ...AG, ...CL }, "codex,cursor"), [
    "AGENTS.md",
    "read",
    "Pass",
  ]);
  for (const files of [
    { ...AG, ...CL },
    CL,
    { ...AG, "CLAUDE.md": "@AGENTS.md\nUse plan mode.\n" },
  ]) {
    const out = run(files, "claude-code,codex");
    assert.equal(out.briefing.state, "differ", Object.keys(files).join());
    for (const n of [
      "agents-md-under-100-lines",
      "agents-md-non-discoverable",
      "domain-glossary",
      "long-form-doc-references",
      "skill-and-tool-direction",
      "agents-md-skill-extraction",
      "commit-and-branch-conventions",
      "docs-kept-current",
    ]) {
      assert.equal(out.verdicts[n].status, "Fail", `check ${n}`);
      assert.match(
        out.verdicts[n].evidence,
        /^Not yet: .* so the harnesses see different instructions\.$/,
      );
    }
    assert.notEqual(out.verdicts["long-form-docs"].status, undefined);
  }
  const extra = run(
    { ...AG, "CLAUDE.md": "@AGENTS.md\nUse plan mode.\n" },
    "claude-code",
  );
  assert.deepEqual(
    [extra.briefing.file, extra.briefing.state, extra.briefing.line_count],
    ["AGENTS.md", "read", 9 + 1],
  );
  assert.equal(extra.verdicts["domain-glossary"].status, "Pass");
  const deny = run(
    {
      ".claude/settings.json": JSON.stringify({
        permissions: { deny: ["Bash(rm -rf:*)"] },
      }),
    },
    "claude-code",
  );
  assert.deepEqual(
    [
      deny.briefing.state,
      deny.verdicts["destructive-action-guardrails"].status,
    ],
    ["none", "Partial"],
  );
  assert.equal(
    run({ "README.md": "# x\n" }, "claude-code").verdicts[
      "destructive-action-guardrails"
    ].status,
    "Fail",
  );
  for (const [files, harnesses] of [
    [{ "README.md": "# x\n" }, "claude-code"],
    [CL, "codex"],
  ]) {
    const out = run(files, harnesses);
    assert.equal(out.briefing.state, "none");
    assert.equal(out.verdicts["domain-glossary"].status, "N/A");
    assert.equal(
      out.verdicts["agents-md-only-instruction-file"].status,
      "Fail",
    );
  }
  const mixed = { ...AG, ".claude/CLAUDE.md": "# Claude\n\nOwn notes.\n" };
  const linkedRoot = (harnesses) => {
    const r = makeRepo({
      files: mixed,
      symlinks: { "CLAUDE.md": "AGENTS.md" },
    });
    try {
      return gatherInProcess(r.root, ["--harnesses", harnesses]).briefing;
    } finally {
      r.cleanup();
    }
  };
  assert.deepEqual(
    [linkedRoot("claude-code").file, linkedRoot("claude-code").state],
    [".claude/CLAUDE.md", "read"],
  );
  assert.match(
    linkedRoot("claude-code,codex").reason,
    /^AGENTS\.md and \.claude\/CLAUDE\.md aren't linked/,
  );
  assert.deepEqual(
    pick({ ...AG, "CLAUDE.md": AG["AGENTS.md"] }, "claude-code,codex"),
    ["AGENTS.md", "read", "Pass"],
  );
  const guess = run({
    ...AG,
    ...CL,
    ".codex/config.toml": 'model = "o3"\n',
    ".claude/settings.json": "{}",
  });
  assert.deepEqual(
    [guess.briefing.state, guess.briefing.harness_source],
    ["differ", "repo config"],
  );
  assert.equal(guess.verdicts["domain-glossary"].confidence, "candidate");
});

test("e2e: Check nested-agents-md scores each package like Check agents-md-only-instruction-file; a root CLAUDE.md hides package AGENTS.md from Claude Code", () => {
  const audit = (files, args) => {
    const r = makeRepo({ files });
    try {
      return gatherInProcess(r.root, args);
    } finally {
      r.cleanup();
    }
  };
  const pkgs = {
    "AGENTS.md": "# Agents\n",
    "packages/a/AGENTS.md": "# A\n",
    "packages/a/CLAUDE.md": "@./AGENTS.md\n",
    "packages/a/package.json": "{}",
    "packages/b/AGENTS.md": "# B\n",
    "packages/b/CLAUDE.md": "See AGENTS.md for everything.\n",
    "packages/b/package.json": "{}",
    "packages/c/AGENTS.md": "# C\n",
    "packages/c/package.json": "{}",
  };
  const globs = ["--harnesses", "claude-code", "--monorepo", "packages/*"];
  let out = audit(pkgs, globs);
  assert.equal(out.verdicts["nested-agents-md"].status, "Partial");
  assert.match(
    out.verdicts["nested-agents-md"].evidence,
    /1\/3 packages pass; packages\/a \(CLAUDE\.md only links\), packages\/b \(CLAUDE\.md not linked\)/,
  );
  out = audit(pkgs, ["--harnesses", "claude-code"]);
  assert.deepEqual(
    out.inventory.projects.list
      .filter((p) => p.dir !== ".")
      .map((p) => [p.dir, p.instruction.kind]),
    [
      ["packages/a", "linked"],
      ["packages/b", "unlinked"],
      ["packages/c", "agents_only"],
    ],
  );
  assert.match(out.verdicts["nested-agents-md"].evidence, /1\/3 packages pass/);

  const hidden = { ...pkgs, "CLAUDE.md": "@AGENTS.md\n" };
  out = audit(hidden, globs);
  assert.equal(out.verdicts["nested-agents-md"].status, "Partial");
  assert.match(
    out.verdicts["nested-agents-md"].evidence,
    /0\/3 packages pass;/,
  );
  assert.equal(
    out.agents_md_signals.monorepo_packages.dirs.find(
      (d) => d.dir === "packages/c",
    ).hidden_by,
    "CLAUDE.md",
  );
  assert.equal(
    audit(hidden, [
      "--harnesses",
      "codex",
      "--monorepo",
      "packages/*",
    ]).verdicts["nested-agents-md"].evidence.includes("hidden"),
    false,
  );
  out = audit(hidden, ["--harnesses", "claude-code"]);
  assert.equal(
    out.inventory.projects.list.find((p) => p.dir === "packages/c").instruction
      .hidden_by,
    "CLAUDE.md",
  );

  const r = makeRepo({
    files: {
      "AGENTS.md": "# Agents\n",
      "packages/a/CLAUDE.md": "# A\n",
      "packages/a/package.json": "{}",
      "packages/b/AGENTS.md": "# B\n",
      "packages/b/package.json": "{}",
    },
    symlinks: { "packages/a/AGENTS.md": "CLAUDE.md" },
  });
  try {
    for (const args of [globs, ["--harnesses", "claude-code"]]) {
      out = gatherInProcess(r.root, args);
      assert.equal(
        out.verdicts["nested-agents-md"].status,
        "Partial",
        args.join(" "),
      );
      assert.match(
        out.verdicts["nested-agents-md"].remediation,
        /Make packages\/a\/AGENTS\.md the real file/,
        args.join(" "),
      );
      assert.doesNotMatch(
        out.verdicts["nested-agents-md"].remediation,
        /Delete packages\/a\/CLAUDE\.md/,
        args.join(" "),
      );
    }
  } finally {
    r.cleanup();
  }
});
