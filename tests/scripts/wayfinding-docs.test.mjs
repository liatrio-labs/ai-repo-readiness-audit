import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CLAUDE,
  NO_AGENTS,
  agentsFacts,
  audit,
  buildVerdicts,
  doc,
  gatherInProcess,
  instruction,
  project,
  repo,
  statusOf,
  verdictOf,
} from "./wayfinding-helpers.mjs";

test("check agents-md-non-discoverable: discoverable content by offender count (candidate)", () => {
  const off = (n) => ({
    offender_count: n,
    offenders: n ? [{ line: 3, end: 9, kind: "tree" }] : [],
    linters: [],
  });
  assert.equal(
    statusOf("agents-md-non-discoverable", {
      "agents_md_signals.discoverable": off(0),
    }),
    "Pass",
  );
  assert.equal(
    statusOf("agents-md-non-discoverable", {
      "agents_md_signals.discoverable": off(2),
    }),
    "Partial",
  );
  const v = verdictOf("agents-md-non-discoverable", {
    "agents_md_signals.discoverable": off(3),
  });
  assert.equal(v.status, "Fail");
  assert.match(v.evidence, /AGENTS\.md:3-9 directory tree/);
  assert.equal(statusOf("agents-md-non-discoverable", NO_AGENTS), "N/A");
});

test("check domain-glossary: a glossary is recommended; any term passes, none is N/A with the tip kept", () => {
  const g = (terms) => ({
    "agents_md_signals.glossary": {
      file: "docs/A.md",
      line: 4,
      heading: "## Terms",
      terms,
    },
  });
  const tip = /^Optional: a Glossary section in AGENTS\.md/;
  let v = verdictOf("domain-glossary", g(1));
  assert.deepEqual(
    [v.status, v.evidence, v.remediation],
    ["Pass", 'docs/A.md:4 "## Terms": 1 term.', null],
  );
  assert.equal(statusOf("domain-glossary", g(2)), "Pass");
  v = verdictOf("domain-glossary", g(0));
  assert.deepEqual(
    [v.status, v.evidence],
    ["N/A", 'docs/A.md:4 "## Terms": 0 terms; a glossary is optional.'],
  );
  assert.match(v.remediation, tip);
  v = verdictOf("domain-glossary", { "agents_md_signals.glossary": null });
  assert.deepEqual(
    [v.status, v.evidence],
    [
      "N/A",
      "No glossary/terminology heading in AGENTS.md or its referenced docs; a glossary is optional.",
    ],
  );
  assert.match(v.remediation, tip);
  v = verdictOf("domain-glossary", NO_AGENTS);
  assert.equal(v.status, "N/A");
  assert.match(v.remediation, tip);
});

test("check skill-and-tool-direction: directions to skills and tools (candidate)", () => {
  const t = (count) => ({
    "agents_md_signals.tool_directions": {
      count,
      hits: count ? [{ line: 5, kind: "mcp", name: "github" }] : [],
    },
  });
  assert.equal(statusOf("skill-and-tool-direction", t(1)), "Partial");
  const v = verdictOf("skill-and-tool-direction", t(0));
  assert.deepEqual(
    [v.status, v.evidence],
    [
      "Fail",
      "No direction in AGENTS.md to use a skill, MCP server or CLI for a task. Build, test and lint commands count under the development guide check.",
    ],
  );
  assert.match(v.remediation, /gh pr checks/);
  assert.equal(statusOf("skill-and-tool-direction", NO_AGENTS), "N/A");
});

test("check architecture-docs-referenced: arch and dev docs referenced from AGENTS.md (candidate)", () => {
  assert.equal(
    statusOf("architecture-docs-referenced", {
      "agents_md_references.all_refs": ["docs/ARCHITECTURE.md"],
    }),
    "Partial",
  );
  const url = {
    "agents_md_references.all_refs": [],
    "agents_md_references.same_repo_url_refs": ["docs/DEVELOPMENT.md"],
  };
  assert.equal(statusOf("architecture-docs-referenced", url), "Partial");
  assert.equal(
    statusOf("architecture-docs-referenced", {
      "agents_md_references.all_refs": [],
    }),
    "Fail",
  );
});

test("check no-long-code-blocks: long code blocks or scripts in what AGENTS.md loads", () => {
  const cb = (path, line, lines, lang = "ts", script = false) => ({
    path,
    line,
    lines,
    lang,
    script,
  });
  const v = (code_blocks, files) =>
    buildVerdicts(
      agentsFacts({
        "briefing.code_blocks": code_blocks,
        ...(files && { "briefing.code_block_files": files }),
      }),
      CLAUDE,
    )["no-long-code-blocks"];
  assert.deepEqual(
    [v([]).status, v([]).evidence, v([]).confidence],
    ["Pass", "No code blocks in AGENTS.md.", "final"],
  );
  assert.equal(
    v([cb("AGENTS.md", 5, 10), cb("AGENTS.md", 20, 3, "bash")]).status,
    "Pass",
  );
  const partial = v([cb("AGENTS.md", 5, 11)]);
  assert.deepEqual(
    [partial.status, partial.evidence],
    ["Partial", "In AGENTS.md: AGENTS.md:5 (11 lines) over 10 lines."],
  );
  assert.equal(v([cb("AGENTS.md", 5, 30)]).status, "Partial");
  const fail = v(
    [cb("docs/conventions.md", 4, 31)],
    ["AGENTS.md", "docs/conventions.md"],
  );
  assert.deepEqual(
    [fail.status, fail.evidence],
    [
      "Fail",
      "In AGENTS.md, docs/conventions.md: docs/conventions.md:4 (31 lines).",
    ],
  );
  assert.equal(v([cb("AGENTS.md", 5, 3, "bash", true)]).status, "Pass");
  assert.equal(v([cb("AGENTS.md", 5, 11, "bash", true)]).status, "Fail");
  assert.equal(v([cb("AGENTS.md", 5, 40, "mermaid")]).status, "Pass");
});

test("check no-placeholders: placeholder tiers", () => {
  const hit = { line: 3, match: "TODO", text: "TODO: write" };
  const docs = (n) => ({
    "documentation_set.files": [
      doc("docs/A.md", { placeholder_hits: Array(n).fill(hit) }),
    ],
  });
  assert.equal(statusOf("no-placeholders", docs(3)), "Partial");
  assert.equal(statusOf("no-placeholders", docs(4)), "Fail");
  assert.equal(
    statusOf("no-placeholders", {
      "agents_md_hygiene.placeholder_hits": [hit],
    }),
    "Fail",
  );
});

test("check nested-agents-md: each package scored like Check agents-md-only-instruction-file, then rolled up, gated on the monorepo answer", () => {
  assert.equal(
    statusOf(
      "nested-agents-md",
      {},
      { harnesses: ["claude-code"], monorepo: "no" },
    ),
    "N/A",
  );

  const rows = (r, extra = {}) => ({
    "agents_md_signals.monorepo_packages": {
      globs: ["packages/*"],
      dir_count: r.length,
      truncated: false,
      dirs: r,
      ...extra,
    },
  });
  const pkg = (dir, agents, claude, more = {}) => ({
    dir,
    ...instruction(dir, agents, claude),
    ...more,
  });
  const globs = { harnesses: ["claude-code"], monorepo: ["packages/*"] };
  const all = rows([
    pkg("packages/a", true, false),
    pkg("packages/b", true, false),
  ]);
  assert.deepEqual(
    [
      verdictOf("nested-agents-md", all, globs).status,
      verdictOf("nested-agents-md", all, globs).confidence,
    ],
    ["Pass", "final"],
  );
  let v = verdictOf(
    "nested-agents-md",
    rows([pkg("packages/a", true, false), pkg("packages/b", true, true)]),
    globs,
  );
  assert.equal(v.status, "Partial");
  assert.equal(
    v.evidence,
    "answers.monorepo: packages/*; 1/2 packages pass; packages/b (CLAUDE.md only links).",
  );
  assert.match(
    v.remediation,
    /^Give each package listed in Evidence an AGENTS\.md and no CLAUDE\.md \(packages\/b: Delete packages\/b\/CLAUDE\.md/,
  );
  const hidden = rows([
    pkg("packages/a", true, false, { hidden_by: "CLAUDE.md" }),
  ]);
  v = verdictOf("nested-agents-md", hidden, globs);
  assert.equal(v.status, "Fail");
  assert.match(v.evidence, /packages\/a \(hidden by CLAUDE\.md\)/);
  assert.equal(
    statusOf("nested-agents-md", hidden, {
      harnesses: ["cursor"],
      monorepo: ["packages/*"],
    }),
    "Pass",
  );
  assert.equal(
    statusOf(
      "nested-agents-md",
      rows([pkg("packages/a", false, false)]),
      globs,
    ),
    "Fail",
  );
  assert.equal(statusOf("nested-agents-md", rows([]), globs), "Fail");
  v = verdictOf(
    "nested-agents-md",
    rows([pkg("packages/a", false, false)], {
      dir_count: 300,
      truncated: true,
    }),
    globs,
  );
  assert.equal(v.status, "Partial");
  assert.match(
    v.evidence,
    /299\/300 packages pass; packages\/a \(no AGENTS\.md\)/,
  );

  const unanswered = { harnesses: ["claude-code"], monorepo: null };
  const v2 = verdictOf("nested-agents-md", {}, unanswered);
  assert.deepEqual([v2.status, v2.confidence], ["N/A", "candidate"]);
  const projects = {
    "inventory.projects": {
      suggested_monorepo: true,
      suggested_monorepo_reason:
        "pnpm-workspace.yaml declares 2 member projects",
      truncated: false,
      list: [
        project(".", true, true, false),
        project("packages/a", true, false),
        project("packages/b", false, false),
        project("examples/x", false, false, false),
      ],
    },
  };
  const v3 = verdictOf("nested-agents-md", projects, unanswered);
  assert.deepEqual([v3.status, v3.confidence], ["Partial", "candidate"]);
  assert.match(
    v3.evidence,
    /1\/2 packages pass; packages\/b \(no AGENTS\.md\)/,
  );
});

test("check architecture-doc: architecture doc headings and ADR dirs (candidate)", () => {
  const arch = (heading_count) => [
    { path: "docs/ARCH.md", heading_count, headings: [] },
  ];
  assert.equal(
    statusOf("architecture-doc", { "doc_signals.architecture": arch(1) }),
    "Partial",
  );
  assert.equal(
    statusOf("architecture-doc", {
      "doc_signals.architecture": [],
      "doc_signals.adr_dirs": ["docs/adr"],
    }),
    "Partial",
  );
  assert.equal(
    statusOf("architecture-doc", { "doc_signals.architecture": [] }),
    "Fail",
  );
  const v = buildVerdicts(
    agentsFacts({ "doc_signals.architecture": [], "doc_signals.adr_dirs": [] }),
    CLAUDE,
  )["architecture-doc"];
  assert.deepEqual([v.status, v.confidence], ["Fail", "final"]);
  const found = buildVerdicts(
    agentsFacts({ "doc_signals.architecture": arch(3) }),
    CLAUDE,
  )["architecture-doc"];
  assert.deepEqual([found.status, found.confidence], ["Pass", "candidate"]);
  assert.match(
    found.evidence,
    /Confirm it describes the system: components, how they fit, key decisions\.$/,
  );
  assert.match(
    found.remediation,
    /describe the components, how they fit together and the key decisions/,
  );
});

test("check doc-files-under-500-lines: tiers by number and size of oversized docs", () => {
  const big = (n, lines) =>
    Array.from({ length: n }, (_, i) =>
      doc(`docs/B${i}.md`, { line_count: lines, under_500_lines: false }),
    );
  assert.equal(
    statusOf("doc-files-under-500-lines", {
      "documentation_set.files": big(2, 900),
    }),
    "Partial",
  );
  assert.equal(
    statusOf("doc-files-under-500-lines", {
      "documentation_set.files": big(1, 9453),
    }),
    "Fail",
  );
  assert.equal(
    statusOf("doc-files-under-500-lines", {
      "documentation_set.files": big(4, 700),
    }),
    "Partial",
  );
  assert.equal(
    statusOf("doc-files-under-500-lines", {
      "documentation_set.files": big(3, 800),
    }),
    "Fail",
  );
  assert.equal(
    statusOf("doc-files-under-500-lines", { "documentation_set.files": [] }),
    "Fail",
  );
});

test("check commit-and-branch-conventions: commit and branch conventions (candidate)", () => {
  assert.equal(
    statusOf("commit-and-branch-conventions", {
      "agents_md_signals.conventions.branch_lines": [],
    }),
    "Partial",
  );
  const neither = {
    "agents_md_signals.conventions.branch_lines": [],
    "agents_md_signals.conventions.commit_lines": [],
  };
  assert.equal(statusOf("commit-and-branch-conventions", neither), "Fail");
  assert.equal(statusOf("commit-and-branch-conventions", NO_AGENTS), "N/A");
  assert.match(
    verdictOf("commit-and-branch-conventions", {}).evidence,
    /commit: AGENTS\.md:20; branch: AGENTS\.md:22; .* 10\/10 recent/,
  );
});

test("check docs-kept-current: doc upkeep guidance (candidate)", () => {
  assert.equal(
    statusOf("docs-kept-current", { "agents_md_signals.docs_upkeep": [] }),
    "Fail",
  );
  assert.equal(statusOf("docs-kept-current", NO_AGENTS), "N/A");
});

test("check destructive-action-guardrails: destructive-action guardrails each harness enforces", () => {
  const d = (prose, rules = {}, confirm = []) => ({
    "agents_md_signals.destructive": {
      file: "AGENTS.md",
      prose_hits: prose.map((command, i) => ({ line: 10 + i, command })),
      prose_commands: prose,
      harness_guards: { rules, confirm },
    },
  });
  const claude2 = { ".claude/settings.json": ["rm -rf", "git push --force"] };
  const pass = verdictOf("destructive-action-guardrails", d([], claude2));
  assert.deepEqual([pass.status, pass.confidence], ["Pass", "final"]);
  assert.match(
    pass.evidence,
    /^claude-code: blocks rm -rf, git push --force; AGENTS\.md names no destructive command\.$/,
  );
  assert.equal(
    statusOf(
      "destructive-action-guardrails",
      d([], { ".claude/settings.local.json": ["rm -rf"] }),
    ),
    "Partial",
  );
  assert.equal(
    statusOf(
      "destructive-action-guardrails",
      d(["rm -rf", "git reset --hard"]),
    ),
    "Partial",
  );
  assert.equal(
    statusOf("destructive-action-guardrails", d(["rm -rf"])),
    "Fail",
  );
  assert.equal(
    statusOf(
      "destructive-action-guardrails",
      d([], { ".cursor/cli.json": ["rm -rf", "git push --force"] }),
    ),
    "Fail",
  );
  const hook = verdictOf(
    "destructive-action-guardrails",
    d([], {}, [{ harness: "claude-code", file: ".claude/settings.json" }]),
  );
  assert.deepEqual([hook.status, hook.confidence], ["Pass", "candidate"]);
  assert.match(
    hook.evidence,
    /^claude-code: a hook in \.claude\/settings\.json \(to confirm what it blocks\); /,
  );
  const both = ["claude-code", "cursor"];
  const cursor2 = { ".cursor/cli.json": ["rm -rf", "git push --force"] };
  assert.equal(
    verdictOf("destructive-action-guardrails", d([], claude2), {
      harnesses: both,
    }).status,
    "Partial",
  );
  assert.match(
    verdictOf("destructive-action-guardrails", d([], claude2), {
      harnesses: both,
    }).remediation,
    /in cursor's committed settings/,
  );
  assert.equal(
    verdictOf(
      "destructive-action-guardrails",
      d([], { ...claude2, ...cursor2 }),
      { harnesses: both },
    ).status,
    "Pass",
  );
  const aider = { harnesses: ["aider"] };
  assert.deepEqual(
    [
      verdictOf(
        "destructive-action-guardrails",
        d(["rm -rf", "git push --force"]),
        aider,
      ).status,
      verdictOf("destructive-action-guardrails", d(["rm -rf"]), aider).status,
      verdictOf("destructive-action-guardrails", d([]), aider).status,
    ],
    ["Pass", "Partial", "Fail"],
  );
  assert.match(
    verdictOf("destructive-action-guardrails", d([]), aider).remediation,
    /in AGENTS\.md\.$/,
  );
  const codex = verdictOf(
    "destructive-action-guardrails",
    d([], {}, [{ harness: "codex", file: ".codex/rules/default.rules" }]),
    { harnesses: ["codex"] },
  );
  assert.deepEqual([codex.status, codex.confidence], ["Pass", "candidate"]);
  assert.match(
    codex.evidence,
    /Codex and Gemini ignore committed config until the folder is trusted\.$/,
  );
});

test("architecture-doc: a found design doc is a candidate; none at all is a final Fail", (t) => {
  const design =
    "# Design\n\n## Overview\n\nText.\n\n## Components\n\n- src/api\n- src/web\n\n## Key decisions\n\nText.\n";
  const base = { "src/api/a.js": "", "src/web/b.js": "" };
  const found = audit(
    repo(t, { ...base, "docs/architecture/README.md": design }),
  );
  assert.equal(found.verdicts["architecture-doc"].confidence, "candidate");
  const none = audit(repo(t, { ...base, "README.md": "# App\n" }));
  assert.deepEqual(
    [
      none.verdicts["architecture-doc"].status,
      none.verdicts["architecture-doc"].confidence,
    ],
    ["Fail", "final"],
  );
});

test("architecture-doc: a capped scan and noise", (t) => {
  const design = "# Notes\n\n## Components\n\n- api\n- web\n";
  const base = { "src/api/a.js": "", "src/web/b.js": "" };
  const v22 = (files) =>
    audit(repo(t, { ...base, ...files })).verdicts["architecture-doc"];
  const pages = Object.fromEntries(
    Array.from({ length: 310 }, (_, i) => [
      `docs/p${i}.md`,
      `# Page ${i}\n\nText.\n`,
    ]),
  );
  const found = v22({
    ...pages,
    "services/api/README.md": "# API\n\n## Architecture\n\nText.\n",
  });
  assert.deepEqual(
    [found.confidence, /services\/api\/README\.md/.test(found.evidence)],
    ["candidate", true],
  );
  const capped = v22(pages);
  assert.deepEqual(
    [capped.status, capped.confidence],
    ["Partial", "candidate"],
  );
  assert.match(capped.evidence, /only 300 of 310 docs were read/);
  const vendor = v22({ "vendor/lib/ARCHITECTURE.md": design });
  assert.deepEqual([vendor.status, vendor.confidence], ["Fail", "final"]);
});

test("architecture-doc: design-hint headings are Partial candidates; noise Fails", (t) => {
  const v22 = (files) =>
    audit(repo(t, { "src/a.js": "", ...files })).verdicts["architecture-doc"];
  const hint = v22({
    "README.md":
      "# App\n\nApp is a CLI.\n\n## How it works\n\nThe parser feeds the planner.\n",
  });
  assert.deepEqual([hint.status, hint.confidence], ["Partial", "candidate"]);
  const noise = v22({
    "README.md":
      "# App\n\nApp is a CLI.\n\n## Architectures supported\n\nx86 and arm.\n",
  });
  assert.deepEqual([noise.status, noise.confidence], ["Fail", "final"]);
});

test("architecture-doc: fixture ADR folders aren't design docs; a design heading beats name noise", (t) => {
  const v22 = (files) =>
    audit(repo(t, { "src/a.js": "", ...files })).verdicts["architecture-doc"];
  const fixture = v22({
    "tests/fixtures/x/adr/0001-use-x.md": "# Use X\n\nText.\n",
  });
  assert.deepEqual([fixture.status, fixture.confidence], ["Fail", "final"]);
  assert.equal(
    v22({ "adr/0001-use-x.md": "# Use X\n\nText.\n" }).confidence,
    "candidate",
  );
  const noise = Object.fromEntries(
    Array.from({ length: 30 }, (_, i) => [
      `design-system/c${i}.md`,
      `# Button ${i}\n\nText.\n`,
    ]),
  );
  const out = audit(
    repo(t, {
      "src/a.js": "",
      ...noise,
      "README.md":
        "# App\n\nApp is a CLI.\n\n## Architecture\n\nThe parser feeds the planner.\n",
    }),
  );
  assert.ok(out.doc_signals.architecture.some((d) => d.path === "README.md"));
});

test("architecture-doc: a configured architecture doc ranks before name matches", (t) => {
  const pages = Object.fromEntries(
    Array.from({ length: 30 }, (_, i) => [
      `docs/architecture/p${i}.md`,
      `# Page ${i}\n\nText.\n`,
    ]),
  );
  const root = repo(t, {
    "src/a.js": "",
    ...pages,
    "handbook/system.md": "# System\n\nText.\n",
    ".ai-readiness.jsonc": JSON.stringify({
      version: 1,
      paths: { arch_docs: ["handbook/system.md"] },
    }),
  });
  const out = audit(root);
  assert.equal(out.doc_signals.architecture[0].path, "handbook/system.md");
  assert.equal(out.doc_signals.architecture[0].from_config, true);
});

test("no-long-code-blocks: indented blocks count; imported code files don't", (t) => {
  const v17 = (files) => audit(repo(t, files)).verdicts["no-long-code-blocks"];
  const script =
    ["#!/usr/bin/env bash", "set -e", ...Array(40).fill("echo hi")].join("\n") +
    "\n";
  assert.equal(
    v17({
      "AGENTS.md": "# Agents\n\n@scripts/deploy.sh\n",
      "scripts/deploy.sh": script,
    }).status,
    "Pass",
  );
  assert.equal(
    v17({
      "AGENTS.md": "# Agents\n\n@package.json\n",
      "package.json": JSON.stringify(
        {
          name: "x",
          scripts: Object.fromEntries(
            Array.from({ length: 40 }, (_, i) => [`s${i}`, "x"]),
          ),
        },
        null,
        2,
      ),
    }).status,
    "Pass",
  );
  const longDoc = v17({
    "AGENTS.md": "# Agents\n\n@docs/conventions.md\n",
    "docs/conventions.md": `# C\n\n\`\`\`ts\n${Array(31).fill("x();").join("\n")}\n\`\`\`\n`,
  });
  assert.equal(longDoc.status, "Fail");
  const indented = v17({
    "AGENTS.md": `# Agents\n\nRun this:\n\n${Array(40).fill("    echo hi").join("\n")}\n\nDone.\n`,
  });
  assert.equal(indented.status, "Fail");
  assert.match(indented.evidence, /AGENTS\.md:5 \(40 lines\)/);
  const list = v17({
    "AGENTS.md": `# Agents\n\n- Step one\n\n${Array(12).fill("    more about step one").join("\n")}\n`,
  });
  assert.equal(list.status, "Pass");
});

test("no-long-code-blocks: an indented block may start deeper than 4 spaces; the evidence names only the files read", (t) => {
  const v17 = (files) => audit(repo(t, files)).verdicts["no-long-code-blocks"];
  for (const pad of ["     ", "      ", "        ", "\t"]) {
    const v = v17({
      "AGENTS.md": `# Agents\n\nRun this:\n\n${Array(40).fill(`${pad}echo hi`).join("\n")}\n`,
    });
    assert.deepEqual(
      [v.status, v.evidence],
      ["Fail", "In AGENTS.md: AGENTS.md:5 (40 lines)."],
      JSON.stringify(pad),
    );
  }
  for (const pad of ["    ", "      ", "        ", "\t  "]) {
    const v = v17({
      "AGENTS.md": `# Agents\n\nRun this:\n\n${[`${pad}#!/bin/sh`, ...Array(14).fill(`${pad}echo hi`)].join("\n")}\n`,
    });
    assert.deepEqual(
      [v.status, v.evidence],
      ["Fail", "In AGENTS.md: AGENTS.md:5 (15 lines, a script)."],
      JSON.stringify(pad),
    );
  }
  const list = v17({
    "AGENTS.md": `# Agents\n\n- Step one\n\n${Array(12).fill("      more about step one").join("\n")}\n`,
  });
  assert.equal(list.status, "Pass");
  const files = {
    "AGENTS.md": "# Agents\n\n@scripts/deploy.sh\n@docs/guide.md\n",
    "scripts/deploy.sh": "#!/bin/sh\necho hi\n",
    "docs/guide.md": "# Guide\n\nShort.\n",
  };
  const f = audit(repo(t, files));
  assert.deepEqual(
    [f.briefing.code_block_files, f.verdicts["no-long-code-blocks"].evidence],
    [
      ["AGENTS.md", "docs/guide.md"],
      "No code blocks in AGENTS.md, docs/guide.md.",
    ],
  );
});

test("no-long-code-blocks: imported code files in any language aren't scanned; a CLAUDE.md's own imports are", (t) => {
  const block = `\`\`\`bash\n${Array(40).fill("echo hi").join("\n")}\n\`\`\`\n`;
  const indented = `x\n\n${Array(40).fill("    y = 1").join("\n")}\n`;
  for (const name of [
    "scripts/init.lua",
    "src/App.vue",
    "flake.nix",
    "Makefile",
    "Dockerfile",
    "notes.md.bak",
  ]) {
    assert.equal(
      audit(
        repo(t, { "AGENTS.md": `# Agents\n\n@${name}\n`, [name]: indented }),
      ).verdicts["no-long-code-blocks"].status,
      "Pass",
      name,
    );
  }
  for (const name of [
    "docs/guide.mdx",
    "docs/guide.markdown",
    "notes.txt",
    "docs/guide.rst",
  ]) {
    assert.equal(
      audit(
        repo(t, {
          "AGENTS.md": `# Agents\n\n@${name}\n`,
          [name]: `Guide\n\n${block}`,
        }),
      ).verdicts["no-long-code-blocks"].status,
      "Fail",
      name,
    );
  }
  const r = repo(t, {
    "AGENTS.md": "# Agents\n\nBe brief.\n",
    "CLAUDE.md": "@AGENTS.md\n@docs/claude-notes.md\n\n## Claude\n\nShort.\n",
    "docs/claude-notes.md": `# Notes\n\n${block}`,
  });
  const v = gatherInProcess(r, ["--harnesses", "claude-code"]).verdicts[
    "no-long-code-blocks"
  ];
  assert.deepEqual(
    [v.status, v.evidence],
    [
      "Fail",
      "In AGENTS.md, CLAUDE.md, docs/claude-notes.md: docs/claude-notes.md:3 (40 lines).",
    ],
  );
});

test("no-long-code-blocks: CLAUDE.md's own lines and imports without a doc extension are scanned", (t) => {
  const block = `\`\`\`bash\n${Array(40).fill("echo hi").join("\n")}\n\`\`\`\n`;
  const claudeOnly = gatherInProcess(
    repo(t, {
      "AGENTS.md": "# Agents\n\nBe brief.\n",
      "CLAUDE.md": `@AGENTS.md\n\n## Claude\n\n${block}`,
    }),
    ["--harnesses", "claude-code"],
  ).verdicts["no-long-code-blocks"];
  assert.equal(claudeOnly.status, "Fail");
  assert.match(claudeOnly.evidence, /CLAUDE\.md:5 \(40 lines\)/);
  for (const name of ["CONVENTIONS", "docs/guide.adoc", "notes.org"]) {
    const v = audit(
      repo(t, {
        "AGENTS.md": `# Agents\n\n@${name}\n`,
        [name]: `Guide\n\n${block}`,
      }),
    ).verdicts["no-long-code-blocks"];
    assert.equal(v.status, "Fail", name);
  }
});
