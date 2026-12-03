import { test } from "node:test";
import assert from "node:assert/strict";
import { lib, makeRepo, gatherInProcess } from "./helpers.mjs";

const { CONFIG_FILE, configTemplate, templateValues } = await lib("config");

const ANSWERS = ["--harnesses", "claude-code", "--monorepo", "no"];
const BASE = {
  "AGENTS.md": "# Agents\n\nRun `npm test` before committing.\n",
  "package.json":
    '{"name":"fixture","scripts":{"test":"node --test","lint":"eslint ."}}\n',
};

function repo(t, files = {}, symlinks = {}) {
  const r = makeRepo({ files: { ...BASE, ...files }, symlinks });
  t.after(r.cleanup);
  return r.root;
}

const config = (paths) => {
  const v = templateValues();
  Object.assign(v.paths, paths);
  return JSON.stringify(v, null, 2);
};

function beforeAfter(t, files, paths, symlinks = {}) {
  const before = gatherInProcess(repo(t, files, symlinks), [
    ...ANSWERS,
    "--config",
    "none.jsonc",
  ]);
  const after = gatherInProcess(
    repo(t, { ...files, [CONFIG_FILE]: config(paths) }, symlinks),
    ANSWERS,
  );
  assert.deepEqual(after.config.warnings, []);
  return { before, after };
}

const status = (facts, n) => facts.verdicts[n]?.status;
const evidence = (facts, n) => facts.verdicts[n]?.evidence ?? "";

const AZURE =
  "trigger:\n  - main\npr:\n  - main\nsteps:\n  - script: npm test\n  - script: npx eslint .\n";
const GITLAB =
  "stages:\n  - test\ntest:\n  stage: test\n  image: node:22\n  script:\n    - npm test\n";

test("ci: a configured file and directory become CI the checks score", (t) => {
  const files = { "build/release.yml": AZURE, "ci/pipeline.yml": GITLAB };
  const { before, after } = beforeAfter(t, files, {
    ci: ["build/release.yml", "ci"],
  });

  assert.equal(before.guardrails.ci_workflows.detected, false);
  const ci = after.guardrails.ci_workflows;
  assert.deepEqual(
    ci.other_provider_files.map((w) => [w.path, w.provider, w.discovery]),
    [
      ["build/release.yml", "azure-pipelines", "config"],
      ["ci/pipeline.yml", "gitlab-ci", "config"],
    ],
  );
  assert.equal(ci.discovery_counts.config, 2);
  assert.ok(ci.tools.test.includes("npm test"));

  assert.equal(status(before, "ci-on-git-lifecycle"), "Fail");
  assert.equal(status(after, "ci-on-git-lifecycle"), "Pass");
  assert.match(evidence(after, "ci-on-git-lifecycle"), /azure-pipelines/);
  assert.equal(status(before, "pre-commit-unit-tests"), "Fail");
  assert.equal(status(after, "pre-commit-unit-tests"), "Partial");
  assert.match(evidence(after, "pre-commit-unit-tests"), /npm test/);
  assert.equal(status(before, "pre-commit-in-ci"), "Fail");
  assert.equal(status(after, "pre-commit-in-ci"), "Partial");
  assert.equal(status(before, "agents-read-ci"), "N/A");
  assert.match(
    evidence(after, "agents-read-ci"),
    /^Unverified: .*Run `az pipelines runs list --top 1`/,
  );
  assert.ok(
    after.security_gates.ci_lifecycle.providers.includes("azure-pipelines"),
  );
});

test("ci: a configured file already found by discovery keeps its discovery label", (t) => {
  const root = repo(t, {
    ".github/workflows/ci.yml":
      "on: [pull_request]\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n",
    [CONFIG_FILE]: config({
      ci: [".github/workflows/ci.yml", ".github/workflows"],
    }),
  });
  const ci = gatherInProcess(root, ANSWERS).guardrails.ci_workflows;
  assert.deepEqual(
    ci.workflows.map((w) => [w.path, w.discovery]),
    [[".github/workflows/ci.yml", "canonical"]],
  );
  assert.equal(ci.discovery_counts.config, 0);
});

test("ci: replace uses only the configured paths", (t) => {
  const root = repo(t, {
    ".github/workflows/ci.yml":
      "on: [push]\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n",
    "azure-pipelines.yml": AZURE,
    "build/azure-pipelines.yml": AZURE,
    [CONFIG_FILE]: config({ ci: { replace: ["build/azure-pipelines.yml"] } }),
  });
  const ci = gatherInProcess(root, ANSWERS).guardrails.ci_workflows;
  assert.equal(ci.github_actions_workflow_count, 0);
  assert.deepEqual(
    [...ci.workflows, ...ci.other_provider_files].map((w) => w.path),
    ["build/azure-pipelines.yml"],
  );
  assert.deepEqual(ci.discovery_counts, {
    canonical: 0,
    filename_pattern: 0,
    content_sniff: 0,
    config: 1,
  });
});

const HOOK = "#!/bin/sh\nnpx eslint .\nnpm test\n";
const WIRED = { Makefile: "setup:\n\tgit config core.hooksPath dev/hooks\n" };

test("hooks: a configured, wired hook directory counts as a pre-commit framework", (t) => {
  const files = { ...WIRED, "dev/hooks/pre-commit": HOOK };
  const { before, after } = beforeAfter(t, files, { hooks: ["dev/hooks"] });

  assert.equal(before.guardrails.pre_commit.detected, false);
  const fw = after.guardrails.pre_commit.frameworks;
  assert.deepEqual(
    fw.map((f) => [f.name, f.config_path, f.source]),
    [["git-hooks-dir", "dev/hooks/", "config"]],
  );
  assert.equal(status(before, "pre-commit-framework"), "Fail");
  assert.equal(status(after, "pre-commit-framework"), "Pass");
  assert.match(evidence(after, "pre-commit-framework"), /dev\/hooks\//);
  assert.equal(status(before, "pre-commit-unit-tests"), "Fail");
  assert.equal(status(after, "pre-commit-unit-tests"), "Pass");
});

test("hooks: a configured hook file stands for its directory; unwired dirs stay unwired", (t) => {
  const root = repo(t, {
    "dev/hooks/pre-commit": HOOK,
    [CONFIG_FILE]: config({ hooks: ["dev/hooks/pre-commit"] }),
  });
  const pc = gatherInProcess(root, ANSWERS).guardrails.pre_commit;
  assert.equal(pc.detected, false);
  assert.deepEqual(pc.unwired_hook_dirs, [
    {
      path: "dev/hooks/",
      hook_files: ["dev/hooks/pre-commit"],
      source: "config",
    },
  ]);
});

test("hooks: replace drops the built-in hook directories", (t) => {
  const root = repo(t, {
    ...WIRED,
    "package.json":
      '{"name":"fixture","scripts":{"prepare":"git config core.hooksPath .githooks"}}\n',
    ".githooks/pre-commit": HOOK,
    "dev/hooks/pre-commit": HOOK,
    [CONFIG_FILE]: config({ hooks: { replace: ["dev/hooks"] } }),
  });
  const fw = gatherInProcess(root, ANSWERS).guardrails.pre_commit.frameworks;
  assert.deepEqual(
    fw.map((f) => f.config_path),
    ["dev/hooks/"],
  );
});

const skill = (name) =>
  `---\nname: ${name}\ndescription: Does ${name}.\n---\n\n# ${name}\n`;

test("skills: a configured directory counts as the skills directory", (t) => {
  const files = { "tools/agent-skills/review/SKILL.md": skill("review") };
  const { before, after } = beforeAfter(t, files, {
    skills: ["tools/agent-skills"],
  });

  assert.equal(before.skill_packages.detected, false);
  assert.deepEqual(
    after.skill_packages.packages.map((p) => [p.path, p.source]),
    [["tools/agent-skills/review", "config"]],
  );
  assert.deepEqual(
    [
      status(before, "ships-agent-skills"),
      before.verdicts["ships-agent-skills"].confidence,
    ],
    ["Pass", "candidate"],
  );
  assert.deepEqual(
    [
      status(after, "ships-agent-skills"),
      after.verdicts["ships-agent-skills"].confidence,
    ],
    ["Pass", "final"],
  );
  assert.match(evidence(after, "ships-agent-skills"), /tools\/agent-skills/);
  assert.equal(status(before, "skill-descriptions"), "N/A");
  assert.equal(status(after, "skill-descriptions"), "Pass");
  assert.equal(status(after, "skills-versioned"), "Pass");
});

test("skills: a configured path that is itself a package counts as shipped", (t) => {
  for (const configured of ["tools/review", "tools/review/SKILL.md"]) {
    const { after } = beforeAfter(
      t,
      { "tools/review/SKILL.md": skill("review") },
      { skills: [configured] },
    );
    assert.deepEqual(
      after.skills_directory.shipped.folders,
      [{ dir: "tools/review", count: 1, packages: ["tools/review"] }],
      configured,
    );
    assert.deepEqual(
      [
        status(after, "ships-agent-skills"),
        after.verdicts["ships-agent-skills"].confidence,
      ],
      ["Pass", "final"],
      configured,
    );
  }
});

test("skills: agent doc scans read skills under a configured directory", (t) => {
  const files = {
    "tools/agent-skills/ci/SKILL.md": `${skill("ci")}\nRead CI logs with \`gh run view --log-failed\`.\n`,
  };
  const { before, after } = beforeAfter(t, files, {
    skills: ["tools/agent-skills"],
  });

  assert.ok(!before.ci_access.files.includes("tools/agent-skills/ci/SKILL.md"));
  assert.equal(
    after.ci_access.read_commands[0]?.file,
    "tools/agent-skills/ci/SKILL.md",
  );
});

test("skills: .claude/skills may point at a configured skills directory, which counts as the shared folder", (t) => {
  const files = { "tools/agent-skills/review/SKILL.md": skill("review") };
  const links = { ".claude/skills": "../tools/agent-skills" };
  const { before, after } = beforeAfter(
    t,
    files,
    { skills: ["tools/agent-skills"] },
    links,
  );
  assert.equal(status(before, "skills-in-every-harness"), "Partial");
  assert.equal(status(after, "skills-in-every-harness"), "Pass");
  assert.equal(after.skill_packages.packages.length, 1);
  assert.equal(after.skills_directory.agents_skills_dir.skill_count, 1);
});

test("skills: replace searches only the configured roots", (t) => {
  const root = repo(t, {
    ".agents/skills/a/SKILL.md": skill("a"),
    "pkg/SKILL.md": skill("pkg"),
    "tools/agent-skills/b/SKILL.md": skill("b"),
    "tools/solo/SKILL.md": skill("solo"),
    [CONFIG_FILE]: config({
      skills: { replace: ["tools/agent-skills", "tools/solo"] },
    }),
  });
  const facts = gatherInProcess(root, ANSWERS);
  assert.deepEqual(facts.skill_packages.packages.map((p) => p.path).sort(), [
    "tools/agent-skills/b",
    "tools/solo",
  ]);
  const dir = facts.skills_directory.agents_skills_dir;
  assert.deepEqual(dir.skills.map((s) => s.path).sort(), [
    "tools/agent-skills/b",
    "tools/solo",
  ]);
  assert.equal(dir.path, "tools/agent-skills");
});

test("codeowners: a configured CODEOWNERS file is scored for coverage", (t) => {
  const files = { ".config/CODEOWNERS": "* @org/team\n" };
  const { before, after } = beforeAfter(t, files, {
    codeowners: [".config/CODEOWNERS"],
  });

  assert.equal(before.code_review.ownership.file, null);
  const o = after.code_review.ownership;
  assert.equal(o.file, ".config/CODEOWNERS");
  assert.equal(o.file_source, "config");
  assert.equal(o.has_catch_all, true);
  assert.equal(status(before, "code-owners"), "Fail");
  assert.equal(status(after, "code-owners"), "Pass");
  assert.match(evidence(after, "code-owners"), /\.config\/CODEOWNERS/);
  assert.deepEqual(after.security_gates.required_checks_signals.codeowners, {
    exists: true,
    path: ".config/CODEOWNERS",
  });
});

test("codeowners: a configured OWNERS file or directory adds Prow owners", (t) => {
  const files = {
    "owners/OWNERS": "approvers:\n  - alice\n",
    "src/a.js": "1\n",
  };
  const { before, after } = beforeAfter(t, files, { codeowners: ["owners"] });
  assert.equal(before.code_review.ownership.owners_files.count, 1);
  assert.deepEqual(after.code_review.ownership.owners_files.paths, [
    "owners/OWNERS",
  ]);
  assert.equal(
    after.security_gates.required_checks_signals.owners_files.exists,
    true,
  );
});

test("codeowners: replace ignores the built-in locations", (t) => {
  const root = repo(t, {
    ".github/CODEOWNERS": "* @org/all\n",
    OWNERS: "approvers:\n  - bob\n",
    ".config/CODEOWNERS": "/src/ @org/src\n",
    "src/a.js": "1\n",
    [CONFIG_FILE]: config({ codeowners: { replace: [".config/CODEOWNERS"] } }),
  });
  const facts = gatherInProcess(root, ANSWERS);
  const o = facts.code_review.ownership;
  assert.equal(o.file, ".config/CODEOWNERS");
  assert.equal(o.has_catch_all, false);
  assert.equal(o.owners_files.count, 0);
  assert.equal(status(facts, "code-owners"), "Partial");
  assert.equal(
    facts.security_gates.required_checks_signals.owners_files.exists,
    false,
  );
  assert.ok(
    facts.wayfinding.no_go_zones.zones.some(
      (z) => z.path === ".config/CODEOWNERS" && z.kinds.includes("codeowners"),
    ),
  );
});

test("the empty template config changes no facts or verdicts", (t) => {
  const files = {
    ".github/workflows/ci.yml":
      "on: [push, pull_request]\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n",
    "ci/pipeline.yml": GITLAB,
    ".githooks/pre-commit": HOOK,
    Makefile: "setup:\n\tgit config core.hooksPath .githooks\n",
    ".agents/skills/a/SKILL.md": skill("a"),
    "pkg/SKILL.md": skill("pkg"),
    ".github/CODEOWNERS": "* @org/all\n",
    "src/OWNERS": "approvers:\n  - bob\n",
  };
  const root = repo(t, { ...files, [CONFIG_FILE]: configTemplate() });
  const without = gatherInProcess(root, [...ANSWERS, "--config", "none.jsonc"]);
  const withEmpty = gatherInProcess(root, ANSWERS);
  assert.equal(withEmpty.config.found, true);
  for (const key of [
    "guardrails",
    "skill_packages",
    "skills_directory",
    "code_review",
    "security_gates",
    "wayfinding",
  ]) {
    assert.deepEqual(withEmpty[key], without[key], key);
  }
  const pick = (f) =>
    Object.fromEntries(
      Object.entries(f.verdicts).map(([n, v]) => [n, [v.status, v.evidence]]),
    );
  assert.deepEqual(pick(withEmpty), pick(without));
});

test("skills: a configured directory with no packages fails and names that directory", (t) => {
  const { after } = beforeAfter(
    t,
    { "tools/agent-skills/README.md": "# Skills\n" },
    { skills: ["tools/agent-skills"] },
  );
  assert.equal(status(after, "ships-agent-skills"), "Fail");
  assert.match(
    after.verdicts["ships-agent-skills"].remediation,
    /under tools\/agent-skills\//,
  );
});
