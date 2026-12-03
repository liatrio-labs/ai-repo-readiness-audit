import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { lib, makeRepo, gatherInProcess } from "./helpers.mjs";

const { templateValues } = await lib("config");

const BASE = {
  "AGENTS.md": "# Agents\n\nRun `npm test` before committing.\n",
  "package.json": JSON.stringify({
    name: "fixture",
    scripts: { test: "node --test", build: "node build.mjs", lint: "eslint ." },
  }),
  "src/index.js": "export const x = 1;\n",
};

function repo(t, files) {
  const r = makeRepo({ files: { ...BASE, ...files } });
  t.after(r.cleanup);
  return r.root;
}

function writeConfig(root, paths = {}) {
  const v = templateValues();
  v.paths = { ...v.paths, ...paths };
  writeFileSync(join(root, ".ai-readiness.jsonc"), JSON.stringify(v, null, 2));
}

const auditBare = (root) =>
  gatherInProcess(root, ["--config", "no-such-config.jsonc"]);
const status = (facts, n) => facts.verdicts[n]?.status;
const docPaths = (facts) =>
  facts.documentation_set.files.map((f) => f.path).sort();

const HANDBOOK = {
  "handbook/ARCHITECTURE.md":
    "# Architecture\n\n## Overview\n\nThe src folder holds code.\n\n## Components\n\n- src\n- handbook\n",
  "handbook/DEVELOPMENT.md":
    "# Development\n\n```bash\nnpm run build\nnpm test\nnpm run lint\n```\n\nRead CI results with `gh run view`.\n",
  "handbook/CONTRIBUTING.md": "# Contributing\n\nOpen a pull request.\n",
  "handbook/CHANGELOG.md": "# Changelog\n",
  ".github/workflows/ci.yml":
    "on: [pull_request]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm run build\n      - run: npm test\n",
};

test("paths.docs: docs kept in handbook/ score as if they lived in docs/", (t) => {
  const root = repo(t, HANDBOOK);
  const before = auditBare(root);
  assert.deepEqual(docPaths(before), []);
  for (const n of [
    "clone-to-running",
    "development-guide",
    "long-form-docs",
    "doc-files-under-500-lines",
  ])
    assert.equal(status(before, n), "Fail", `Check ${n} before config`);
  assert.deepEqual(
    [
      status(before, "architecture-doc"),
      before.verdicts["architecture-doc"].confidence,
    ],
    ["Pass", "candidate"],
  );

  writeConfig(root, { docs: ["handbook/"] });
  const after = gatherInProcess(root);
  assert.deepEqual(after.config.warnings, []);
  assert.deepEqual(docPaths(after), [
    "handbook/ARCHITECTURE.md",
    "handbook/CONTRIBUTING.md",
    "handbook/DEVELOPMENT.md",
  ]);
  assert.ok(
    after.documentation_set.files.every((f) =>
      f.sources.includes("config (paths.docs)"),
    ),
  );
  assert.deepEqual(after.documentation_set.excluded_generated, [
    "handbook/CHANGELOG.md",
  ]);
  assert.deepEqual(after.documentation_set.discovery.config_roots_scanned, [
    "handbook",
  ]);
  assert.equal(
    after.documentation_set.discovery.config_replaces_builtin,
    false,
  );

  for (const n of [
    "clone-to-running",
    "development-guide",
    "long-form-docs",
    "architecture-doc",
    "doc-files-under-500-lines",
  ])
    assert.equal(
      status(after, n),
      "Pass",
      `Check ${n} with config: ${after.verdicts[n].evidence}`,
    );
  assert.match(
    after.verdicts["long-form-docs"].evidence,
    /handbook\/ARCHITECTURE\.md.*via \.ai-readiness\.jsonc paths/,
  );
  assert.match(
    after.verdicts["architecture-doc"].evidence,
    /^handbook\/ARCHITECTURE\.md: /,
  );
  assert.match(
    after.verdicts["development-guide"].evidence,
    /^handbook\/DEVELOPMENT\.md: 3\/3 commands resolve/,
  );
  assert.match(
    after.verdicts["clone-to-running"].evidence,
    /handbook\/DEVELOPMENT\.md/,
  );

  assert.ok(after.ci_access.files.includes("handbook/DEVELOPMENT.md"));
  assert.equal(
    after.ci_access.read_commands[0]?.file,
    "handbook/DEVELOPMENT.md",
  );
  assert.ok(
    after.wayfinding.docs_refs.docs.includes("handbook/CONTRIBUTING.md"),
  );
  assert.ok(
    !before.wayfinding.docs_refs.docs.includes("handbook/CONTRIBUTING.md"),
  );
});

test("paths.docs: bare AGENTS.md mentions of handbook/ docs count as references", (t) => {
  const agents =
    "# Agents\n\nArchitecture: `handbook/ARCHITECTURE.md`. Setup: handbook/DEVELOPMENT.md.\n";
  const root = repo(t, { ...HANDBOOK, "AGENTS.md": agents });
  const before = auditBare(root);
  assert.deepEqual(before.agents_md_references.all_refs, []);

  writeConfig(root, { docs: ["handbook"] });
  const after = gatherInProcess(root, ["--harnesses", "claude-code"]);
  assert.deepEqual(after.agents_md_references.referenced_paths, [
    "handbook/ARCHITECTURE.md",
    "handbook/DEVELOPMENT.md",
  ]);
  assert.equal(
    status(after, "long-form-doc-references"),
    "Pass",
    after.verdicts["long-form-doc-references"].evidence,
  );
  assert.equal(
    status(after, "architecture-docs-referenced"),
    "Pass",
    after.verdicts["architecture-docs-referenced"].evidence,
  );
});

test("paths.docs replace mode scans only the configured roots", (t) => {
  const root = repo(t, {
    "README.md": "# Fixture\n\nSee [linked](docs/LINKED.md).\n",
    "docs/GUIDE.md": "# Guide\n",
    "docs/LINKED.md": "# Linked\n",
    "NOTES.md": "# Notes\n",
    "handbook/a/b/DEEP.md": "# Deep\n",
    "handbook/OVERVIEW.md": "# Overview\n",
  });
  const before = auditBare(root);
  assert.deepEqual(docPaths(before), [
    "NOTES.md",
    "docs/GUIDE.md",
    "docs/LINKED.md",
  ]);

  writeConfig(root, { docs: ["handbook"] });
  assert.deepEqual(docPaths(gatherInProcess(root)), [
    "NOTES.md",
    "docs/GUIDE.md",
    "docs/LINKED.md",
    "handbook/OVERVIEW.md",
    "handbook/a/b/DEEP.md",
  ]);

  writeConfig(root, { docs: { replace: ["handbook"] } });
  const after = gatherInProcess(root);
  assert.deepEqual(docPaths(after), [
    "docs/LINKED.md",
    "handbook/OVERVIEW.md",
    "handbook/a/b/DEEP.md",
  ]);
  assert.deepEqual(after.documentation_set.discovery.common_dirs_scanned, []);
  assert.deepEqual(after.documentation_set.discovery.top_level_md_files, []);
  assert.equal(after.documentation_set.discovery.config_replaces_builtin, true);
  assert.deepEqual(after.doc_classification.architecture_candidates, [
    "handbook/OVERVIEW.md",
  ]);
});

test("paths.docs replace mode: the key docs take CONTRIBUTING from the configured roots only", (t) => {
  const root = repo(t, {
    "docs/CONTRIBUTING.md": "# Old\n",
    "handbook/CONTRIBUTING.md": "# Contributing\n",
  });
  const contributing = (f) =>
    f.wayfinding.docs_refs.docs.filter((p) => /contributing/i.test(p));
  writeConfig(root, { docs: ["handbook"] });
  assert.equal(contributing(gatherInProcess(root))[0], "docs/CONTRIBUTING.md");
  writeConfig(root, { docs: { replace: ["handbook"] } });
  assert.deepEqual(contributing(gatherInProcess(root)), [
    "handbook/CONTRIBUTING.md",
  ]);
});

test("paths.arch_docs and paths.dev_docs classify oddly named files", (t) => {
  const root = repo(t, {
    "notes/how-it-fits.md":
      "# How it fits\n\n## Components\n\nsrc and notes.\n\n## Decisions\n\nKeep it small.\n",
    "notes/day-one.md":
      "# Day one\n\n```bash\nnpm run build\nnpm test\nnpm run lint\n```\n",
  });
  const before = auditBare(root);
  assert.equal(status(before, "architecture-doc"), "Fail");
  assert.equal(status(before, "development-guide"), "Fail");

  writeConfig(root, {
    arch_docs: ["notes/how-it-fits.md"],
    dev_docs: ["notes/day-one.md"],
  });
  const after = gatherInProcess(root);
  assert.deepEqual(after.doc_classification.architecture_candidates, [
    "notes/how-it-fits.md",
  ]);
  assert.deepEqual(after.doc_classification.development_candidates, [
    "notes/day-one.md",
  ]);
  assert.deepEqual(after.doc_classification.from_config, {
    architecture: ["notes/how-it-fits.md"],
    development: ["notes/day-one.md"],
  });
  const sources = Object.fromEntries(
    after.documentation_set.files.map((f) => [f.path, f.sources]),
  );
  assert.deepEqual(sources["notes/how-it-fits.md"], [
    "config (paths.arch_docs)",
  ]);
  assert.deepEqual(sources["notes/day-one.md"], ["config (paths.dev_docs)"]);

  assert.equal(status(after, "architecture-doc"), "Pass");
  assert.match(
    after.verdicts["architecture-doc"].evidence,
    /^notes\/how-it-fits\.md \(config paths\.arch_docs\): 2 design headings/,
  );
  assert.equal(status(after, "development-guide"), "Pass");
  assert.match(
    after.verdicts["development-guide"].evidence,
    /^notes\/day-one\.md \(config paths\.dev_docs\): 3\/3 commands resolve/,
  );
  assert.ok(after.ci_access.files.includes("notes/day-one.md"));
});

test("paths.dev_docs replace mode: only the configured files count", (t) => {
  const root = repo(t, {
    "docs/DEVELOPMENT.md": "# Development\n\nRun `npm test`.\n",
    "docs/SETUP.md": "# Setup\n",
    "eng/day-one.md": "# Day one\n\nRun `npm run build`.\n",
  });
  const before = auditBare(root);
  assert.deepEqual(before.doc_classification.development_candidates.sort(), [
    "docs/DEVELOPMENT.md",
    "docs/SETUP.md",
  ]);
  assert.ok(before.ci_access.files.includes("docs/DEVELOPMENT.md"));

  writeConfig(root, { dev_docs: ["eng/day-one.md"] });
  assert.deepEqual(
    gatherInProcess(root).doc_classification.development_candidates,
    ["eng/day-one.md", "docs/DEVELOPMENT.md", "docs/SETUP.md"],
  );

  writeConfig(root, { dev_docs: { replace: ["eng/day-one.md"] } });
  const after = gatherInProcess(root);
  assert.deepEqual(after.doc_classification.development_candidates, [
    "eng/day-one.md",
  ]);
  assert.ok(after.ci_access.files.includes("eng/day-one.md"));
  assert.ok(!after.ci_access.files.includes("docs/DEVELOPMENT.md"));
  assert.ok(docPaths(after).includes("docs/DEVELOPMENT.md"));
});

test("paths.adr adds a decision-record dir", (t) => {
  const root = repo(t, {
    "records/0001-use-node.md": "# 1. Use Node\n\nAccepted.\n",
    "adr/0001-built-in.md": "# 1. Built-in ADR dir\n",
  });
  const before = auditBare(root);
  assert.deepEqual(before.doc_signals.adr_dirs, ["adr"]);
  assert.deepEqual(before.doc_signals.adr_dirs_from_config, []);

  writeConfig(root, { adr: ["records"] });
  const after = gatherInProcess(root);
  assert.deepEqual(after.doc_signals.adr_dirs, ["adr", "records"]);
  assert.deepEqual(after.doc_signals.adr_dirs_from_config, ["records"]);
  assert.match(
    after.verdicts["architecture-doc"].evidence,
    /ADR dir adr, records/,
  );
  assert.ok(docPaths(after).includes("records/0001-use-node.md"));

  writeConfig(root, { adr: { replace: ["records"] } });
  const replaced = gatherInProcess(root);
  assert.deepEqual(replaced.doc_signals.adr_dirs, ["records"]);
  assert.equal(status(replaced, "architecture-doc"), "Partial");
  assert.match(
    replaced.verdicts["architecture-doc"].evidence,
    /^ADR dir records\. Confirm/,
  );
});

test("paths.specs makes a configured dir the spec root", (t) => {
  const root = repo(t, {
    "product/features/01-login/spec.md":
      "# Login\n\n## Requirements\n\n- [ ] Users can log in\n",
    "product/features/01-login/tasks.md": "# Tasks\n\n- [ ] Build it\n",
    "product/notes/readme.txt": "just notes\n",
  });
  const before = auditBare(root);
  assert.equal(before.specs.detected, false);
  assert.equal(before.specs.source, null);
  assert.equal(status(before, "planning-workflow"), "N/A");

  writeConfig(root, { specs: ["product/features"] });
  const after = gatherInProcess(root);
  assert.equal(after.specs.detected, true);
  assert.equal(after.specs.root, "product/features");
  assert.equal(after.specs.source, "config");
  assert.equal(after.specs.subdir_count, 1);
  assert.deepEqual(
    [
      status(after, "planning-workflow"),
      after.verdicts["planning-workflow"].confidence,
    ],
    ["N/A", "final"],
  );

  writeConfig(root, { specs: { replace: ["product/notes"] } });
  const none = gatherInProcess(root);
  assert.equal(none.specs.detected, false);
  assert.deepEqual(none.specs.searched, ["product/notes"]);
  assert.equal(status(none, "planning-workflow"), "N/A");
});

test("paths.specs replace mode skips the built-in spec dirs", (t) => {
  const root = repo(t, {
    "specs/01-a/spec.md": "# A\n",
    "specs/02-b/spec.md": "# B\n",
    "plans/01-c/spec.md": "# C\n",
  });
  assert.equal(auditBare(root).specs.root, "specs");
  writeConfig(root, { specs: ["plans"] });
  assert.equal(
    gatherInProcess(root).specs.root,
    "plans",
    "configured roots are tried first",
  );
  writeConfig(root, { specs: { replace: ["plans"] } });
  const after = gatherInProcess(root);
  assert.equal(after.specs.root, "plans");
  assert.equal(after.specs.source, "config");
  assert.deepEqual(after.specs.searched, ["plans"]);
});

test("an empty config changes no verdict", (t) => {
  const root = repo(t, {
    ...HANDBOOK,
    "README.md": "# Fixture\n\nSee [the guide](docs/GUIDE.md).\n",
    "docs/GUIDE.md": "# Guide\n",
    "docs/ARCHITECTURE.md": "# Architecture\n\n## Overview\n\nsrc\n",
    "docs/adr/0001-x.md": "# 1. X\n",
    "CONTRIBUTING.md": "# Contributing\n\nRun `npm test`.\n",
    "docs/specs/01-a/01-spec-a.md":
      "# A\n\n## Acceptance Criteria\n\n- [ ] a\n",
    "docs/specs/02-b/02-spec-b.md": "# B\n",
  });
  const strip = (facts) => JSON.parse(JSON.stringify(facts.verdicts));
  const bare = auditBare(root);
  writeConfig(root);
  const empty = gatherInProcess(root);
  assert.equal(empty.config.found, true);
  assert.deepEqual(empty.config.warnings, []);
  assert.deepEqual(strip(empty), strip(bare));
  assert.deepEqual(empty.documentation_set, bare.documentation_set);
  assert.deepEqual(empty.doc_signals, bare.doc_signals);
  assert.deepEqual(empty.specs, bare.specs);
});
