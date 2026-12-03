import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lib, makeRepo, gatherInProcess } from "./helpers.mjs";

const { classifyDocs } = await lib("detectors/docs");

// Symlinks need developer mode or admin rights on Windows.
const NO_SYMLINKS =
  process.platform === "win32" &&
  "symlinks are not reliably available on Windows";

const lines = (n) =>
  Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n") + "\n";

function audit(t, files, { symlinks = {}, remote = null } = {}) {
  const repo = makeRepo({ files, symlinks, remote });
  t.after(repo.cleanup);
  return gatherInProcess(repo.root);
}

test("Check agents-md-under-100-lines counts what Claude Code loads: AGENTS.md plus its @ imports", (t) => {
  const run = (files) => {
    const repo = makeRepo({ files });
    t.after(repo.cleanup);
    const f = gatherInProcess(repo.root);
    return { a: f.agents_md, v: f.verdicts["agents-md-under-100-lines"] };
  };
  const agents = (body) => `# Agents\n\n${body}\n`;
  let { a, v } = run({
    "AGENTS.md": agents("@docs/A.md"),
    "docs/A.md": lines(98),
  });
  assert.deepEqual(
    [a.line_count, a.total_lines, v.status],
    [3, 101, "Partial"],
  );
  assert.equal(
    v.evidence,
    "AGENTS.md 3 + @docs/A.md 98 = 101 lines (101–200).",
  );
  ({ a, v } = run({
    "AGENTS.md": agents("@docs/A.md"),
    "docs/A.md": lines(198),
  }));
  assert.deepEqual([a.total_lines, v.status], [201, "Fail"]);
  ({ a, v } = run({
    "AGENTS.md":
      "# Agents\n\nSee [A](docs/A.md) and `@docs/A.md`.\n\n```\n@docs/A.md\n```\n",
    "docs/A.md": lines(500),
  }));
  assert.deepEqual([a.imports, a.total_lines, v.status], [[], 7, "Pass"]);
  ({ a } = run({
    "AGENTS.md": agents("@docs/A.md\n@docs/B.md"),
    "docs/A.md": "@B.md\n@../AGENTS.md\n",
    "docs/B.md": "@A.md\n@C.md\n",
    "docs/C.md": lines(10),
  }));
  assert.deepEqual(
    a.imports.map((i) => [i.path, i.lines]),
    [
      ["docs/A.md", 2],
      ["docs/B.md", 2],
      ["docs/C.md", 10],
    ],
  );
  assert.equal(a.total_lines, 4 + 2 + 2 + 10);
  ({ a, v } = run({ "AGENTS.md": agents("@docs/GONE.md") }));
  assert.deepEqual(
    [a.unresolved_imports, a.total_lines, v.status],
    [["AGENTS.md:3 @docs/GONE.md"], 3, "Pass"],
  );
  assert.match(v.evidence, /; not loaded: AGENTS\.md:3 @docs\/GONE\.md\.$/);
  ({ a, v } = run({
    "AGENTS.md": "See @package.json for scripts.\n",
    "package.json": lines(300),
  }));
  assert.deepEqual(
    [a.imports, a.total_lines, v.status],
    [[{ path: "package.json", lines: 300 }], 301, "Fail"],
  );
  ({ a } = run({ "AGENTS.md": "See @README\n", README: lines(300) }));
  assert.deepEqual(a.imports, [{ path: "README", lines: 300 }]);
  ({ a } = run({
    "AGENTS.md": "See @docs/café.md and @docs/c++.md.\n",
    "docs/café.md": lines(75),
    "docs/c++.md": lines(75),
  }));
  assert.deepEqual(
    [a.imports.map((i) => i.path), a.total_lines],
    [["docs/café.md", "docs/c++.md"], 151],
  );
  ({ a } = run({
    "AGENTS.md": "- Read this:\n\n    @docs/big.md\n",
    "docs/big.md": lines(300),
  }));
  assert.deepEqual(a.imports, [{ path: "docs/big.md", lines: 300 }]);
  ({ a, v } = run({
    "AGENTS.md":
      "Ask @octocat; uses @types/node@latest; mail a@b.com; see @src.\n",
    "src/x.js": "x\n",
  }));
  assert.deepEqual(
    [a.imports, a.unresolved_imports, a.total_lines],
    [[], [], 1],
  );
  assert.equal(v.evidence, "AGENTS.md 1 line, no @ imports (100 or fewer).");
});

test(
  "Check agents-md-under-100-lines: an AGENTS.md symlinked out of the repo can't be measured, so it fails",
  { skip: NO_SYMLINKS },
  (t) => {
    const outside = mkdtempSync(join(tmpdir(), "ai-readiness-outside-"));
    t.after(() => rmSync(outside, { recursive: true, force: true }));
    writeFileSync(join(outside, "AGENTS.md"), lines(10));
    const repo = makeRepo({
      files: { "README.md": "# x\n" },
      symlinks: { "AGENTS.md": join(outside, "AGENTS.md") },
    });
    t.after(repo.cleanup);
    const f = gatherInProcess(repo.root);
    assert.deepEqual(
      [f.agents_md.exists, f.agents_md.line_count],
      [true, null],
    );
    assert.equal(f.verdicts["agents-md-under-100-lines"].status, "Fail");
    assert.match(
      f.verdicts["agents-md-under-100-lines"].evidence,
      /line_count: null/,
    );
  },
);

test("agentsMdReferences: referenced, unreferenced and broken refs", (t) => {
  const facts = audit(
    t,
    {
      "AGENTS.md":
        [
          "# Agents",
          "See docs/ARCH.md and @docs/guides/setup.md.",
          "Old: docs/GONE.md",
          "Spec: https://github.com/acme/app/blob/main/docs/DEV.md",
          "Lost: https://github.com/acme/app/blob/main/docs/MISSING.md",
          "Other repo: https://github.com/acme/other/blob/main/docs/X.md",
        ].join("\n") + "\n",
      "docs/ARCH.md": "# Arch\n",
      "docs/guides/setup.md": "# Setup\n",
      "docs/DEV.md": "# Dev\n",
      "docs/RUNBOOK.md": "# Runbook\n",
    },
    { remote: "https://github.com/acme/app.git" },
  );
  const r = facts.agents_md_references;
  assert.deepEqual(r.all_refs.sort(), [
    "docs/ARCH.md",
    "docs/GONE.md",
    "docs/guides/setup.md",
  ]);
  assert.deepEqual(r.same_repo_url_refs, ["docs/DEV.md", "docs/MISSING.md"]);
  assert.deepEqual(r.referenced_paths.sort(), [
    "docs/ARCH.md",
    "docs/DEV.md",
    "docs/guides/setup.md",
  ]);
  assert.deepEqual(r.unreferenced_doc_paths, ["docs/RUNBOOK.md"]);
  assert.deepEqual(r.broken_refs, ["docs/GONE.md"]);
  assert.deepEqual(r.broken_same_repo_urls, ["docs/MISSING.md"]);
});

test("agentsMdReferences: without AGENTS.md every doc is unreferenced", (t) => {
  const r = audit(t, { "docs/ARCH.md": "# Arch\n" }).agents_md_references;
  assert.deepEqual(r, {
    all_refs: [],
    same_repo_url_refs: [],
    referenced_paths: [],
    unreferenced_doc_paths: ["docs/ARCH.md"],
    broken_refs: [],
    broken_same_repo_urls: [],
  });
});

test("agentsMdHygiene: fence lines and placeholders; null fields without AGENTS.md", (t) => {
  const h = audit(t, {
    "AGENTS.md":
      [
        "# Agents",
        "```bash",
        "npm test # TODO inside code is not a placeholder",
        "```",
        "Deploy steps: TBD",
        "Use `TODO` markers sparingly.",
        "```",
        "x",
        "```",
      ].join("\n") + "\n",
  }).agents_md_hygiene;
  assert.equal(h.code_fence_lines, 4);
  assert.equal(h.code_blocks.count, 2);
  assert.deepEqual(
    h.placeholder_hits.map((p) => [p.line, p.match]),
    [[5, "TBD"]],
  );

  assert.deepEqual(audit(t, { "README.md": "# r\n" }).agents_md_hygiene, {
    code_fence_lines: null,
    code_blocks: null,
    placeholder_hits: null,
  });
});

test("buildDocumentationSet: sources, exclusions and excluded counts", (t) => {
  const facts = audit(t, {
    "README.md":
      "# App\n[guide](guide/USING.md) [dev](DEVELOPMENT.md) [skill ref](review/references/a.md)\n",
    "AGENTS.md": "# Agents\nSee docs/ARCH.md\n",
    "CLAUDE.md": "@AGENTS.md\n",
    "DEVELOPMENT.md": "# Dev\n",
    "CHANGELOG.md": "# Changes\n",
    "LICENSE.md": "MIT\n",
    "guide/USING.md": "# Using\n",
    "docs/ARCH.md": "# Arch\n",
    "docs/ai-native-audit.md": "# old audit\n",
    "docs/ai-native-remediation.md":
      "# Remediation\n- [ ] Add a sandbox with an egress allowlist\n",
    "docs/ai-native-audit-2026-10.md": "# an older audit copy\n",
    "docs/deep/a/b/ok.md": "# three dirs down is scanned\n",
    "docs/deep/a/b/c/too-deep.md": "# four dirs down is not\n",
    "docs/specs/01-login/01-spec-login.md": "# Spec\n",
    "docs/specs/01-login/01-tasks-login.md": "- [ ] t\n",
    "docs/specs/02-logout/02-spec-logout.md": "# Spec\n",
    ".github/pull_request_template.md": "## Summary\n",
    "review/SKILL.md":
      "---\nname: review\ndescription: Reviews code.\n---\n# Review\n",
    "review/references/a.md": "# a\n",
    ".github/skills/lint/SKILL.md":
      "---\nname: lint\ndescription: Lints.\n---\n# Lint\n",
    ".github/skills/lint/notes.md": "# notes\n",
  });
  const ds = facts.documentation_set;
  const byPath = Object.fromEntries(ds.files.map((f) => [f.path, f.sources]));
  assert.deepEqual(Object.keys(byPath).sort(), [
    ".github/pull_request_template.md",
    "DEVELOPMENT.md",
    "docs/ARCH.md",
    "docs/deep/a/b/ok.md",
    "guide/USING.md",
  ]);
  assert.deepEqual(byPath["docs/ARCH.md"].sort(), [
    "AGENTS.md ref",
    "common location",
  ]);
  assert.deepEqual(byPath["DEVELOPMENT.md"].sort(), [
    "README link",
    "repo root",
  ]);
  assert.deepEqual(byPath["guide/USING.md"], ["README link"]);

  assert.equal(facts.specs.detected, true);
  assert.equal(ds.spec_excluded_count, 3);
  assert.equal(facts.specs.excluded_files_count, 3);
  assert.equal(ds.skill_excluded_count, 3);
  assert.equal(facts.skill_packages.excluded_files_count, 3);
  assert.deepEqual(ds.excluded_generated, ["CHANGELOG.md", "LICENSE.md"]);
  assert.equal(ds.excluded_generated_count, 2);
  assert.equal(ds.discovery.readme, "README.md");
  assert.deepEqual(ds.discovery.common_dirs_scanned, ["docs", ".github"]);
});

test("buildDocumentationSet: a file reached twice is counted twice in the excluded counts", (t) => {
  const ds = audit(t, {
    "README.md": "# App\n[spec](docs/specs/01-a/spec.md)\n",
    "docs/specs/01-a/spec.md": "# A\n",
    "docs/specs/02-b/spec.md": "# B\n",
  }).documentation_set;
  assert.equal(ds.spec_excluded_count, 3);
});

const classify = (...paths) => classifyDocs(paths.map((path) => ({ path })));

test("classifyDocs: architecture and development names", () => {
  const c = classify(
    "docs/ARCHITECTURE.md",
    "docs/design-notes.md",
    "docs/system_overview.md",
    "docs/structure.md",
    "DEVELOPMENT.md",
    "CONTRIBUTING.md",
    "docs/getting-started.md",
    "docs/setup.md",
    "docs/BUILD.md",
    "docs/release-workflow.md",
    "HACKING.md",
    "docs/dev.md",
    "docs/RUNBOOK.md",
  );
  assert.deepEqual(c.architecture_candidates, [
    "docs/ARCHITECTURE.md",
    "docs/design-notes.md",
    "docs/system_overview.md",
    "docs/structure.md",
  ]);
  assert.deepEqual(c.development_candidates, [
    "DEVELOPMENT.md",
    "CONTRIBUTING.md",
    "docs/getting-started.md",
    "docs/setup.md",
    "docs/BUILD.md",
    "docs/release-workflow.md",
    "HACKING.md",
    "docs/dev.md",
  ]);
  const byDir = classify(
    "architecture/RUNBOOK.md",
    "dev/notes.md",
    "docs/design/system.md",
  );
  assert.deepEqual(
    [byDir.architecture_candidates, byDir.development_candidates],
    [["architecture/RUNBOOK.md", "docs/design/system.md"], []],
  );
});

test("classifyDocs: substring patterns also match unrelated names", () => {
  assert.deepEqual(
    classify("docs/product-overview.md").architecture_candidates,
    ["docs/product-overview.md"],
  );
  assert.deepEqual(classify("docs/infrastructure.md").architecture_candidates, [
    "docs/infrastructure.md",
  ]);
  assert.deepEqual(classify("docs/design-system.md").architecture_candidates, [
    "docs/design-system.md",
  ]);
  assert.deepEqual(
    classify("docs/search.md", "docs/research.md").architecture_candidates,
    ["docs/search.md", "docs/research.md"],
  );
  assert.deepEqual(
    classify("docs/devices.md", "docs/rebuild-index.md").development_candidates,
    ["docs/devices.md", "docs/rebuild-index.md"],
  );
});
