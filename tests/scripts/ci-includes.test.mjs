import { test } from "node:test";
import assert from "node:assert/strict";
import { lib, makeRepo, gatherInProcess } from "./helpers.mjs";

const { ciText } = await lib("detectors/utils");

function audit(t, files) {
  const repo = makeRepo({
    files: {
      "package.json": '{"name":"x"}',
      "src/a.js": "export const a = 1;\n",
      ...files,
    },
  });
  t.after(repo.cleanup);
  return gatherInProcess(repo.root, [
    "--harnesses",
    "claude-code",
    "--monorepo",
    "no",
  ]);
}
const sastSources = (facts) =>
  facts.security_gates.sast.sources.map((s) => s.path);

test("a reusable GitHub workflow's CodeQL is credited to the caller and its PR trigger", (t) => {
  const facts = audit(t, {
    ".github/workflows/ci.yml":
      "on: [pull_request]\njobs:\n  scan:\n    uses: ./.github/workflows/codeql.yml\n",
    ".github/workflows/codeql.yml":
      "on: workflow_call\njobs:\n  analyze:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: github/codeql-action/init@v3\n      - uses: github/codeql-action/analyze@v3\n",
  });
  assert.ok(sastSources(facts).includes(".github/workflows/ci.yml"));
  const caller = facts.security_gates.sast.sources.find(
    (s) => s.path === ".github/workflows/ci.yml",
  );
  assert.equal(caller.runs_on_pr, true);
  assert.equal(facts.verdicts["sast"].status, "Pass");
});

test("commented-out steps and includes in a template earn no credit", (t) => {
  const facts = audit(t, {
    ".github/workflows/ci.yml":
      "on: [pull_request]\njobs:\n  ci:\n    uses: ./.github/workflows/reuse.yml\n",
    ".github/workflows/reuse.yml":
      "on: workflow_call\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      # - run: npx eslint .   # disabled for now\n      # - uses: ./.github/workflows/codeql.yml\n      - run: npm test\n",
    ".github/workflows/codeql.yml":
      "on: workflow_call\njobs:\n  a:\n    steps:\n      - uses: github/codeql-action/analyze@v3\n",
  });
  const ci = facts.guardrails.ci_workflows.workflows.find(
    (w) => w.path === ".github/workflows/ci.yml",
  );
  assert.deepEqual(ci.tools.lint, []);
  assert.ok(!sastSources(facts).includes(".github/workflows/ci.yml"));
});

test("each provider's include syntax applies only to that provider's files", (t) => {
  const facts = audit(t, {
    ".github/workflows/release.yml":
      "on: [pull_request]\njobs:\n  notes:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: some/release-notes@v1\n        with:\n          template: ../release-template.yml\n",
    ".github/release-template.yml": "steps:\n  - run: npx eslint .\n",
  });
  const gh = facts.guardrails.ci_workflows.workflows.find(
    (w) => w.path === ".github/workflows/release.yml",
  );
  assert.deepEqual(gh.tools.lint, []);
});

test("a composite action's eslint step counts as lint in CI", (t) => {
  const facts = audit(t, {
    ".github/workflows/ci.yml":
      "on: [pull_request]\njobs:\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: ./.github/actions/lint\n",
    ".github/actions/lint/action.yml":
      "runs:\n  using: composite\n  steps:\n    - run: npx eslint .\n      shell: bash\n",
  });
  const ci = facts.guardrails.ci_workflows.workflows.find(
    (w) => w.path === ".github/workflows/ci.yml",
  );
  assert.ok(ci.tools.lint.includes("eslint"), JSON.stringify(ci.tools));
});

test("an Azure pipeline template's CodeQL step turns Check sast from Fail to Pass", (t) => {
  const facts = audit(t, {
    "azure-pipelines.yml":
      "trigger: [main]\npr: [main]\nextends:\n  template: eng/pipelines/templates/stages/main.yml\n",
    "eng/pipelines/templates/stages/main.yml":
      "stages:\n  - stage: Build\n    jobs:\n      - template: ../jobs/ci.yml\n",
    "eng/pipelines/templates/jobs/ci.yml":
      "jobs:\n  - job: Analyze\n    steps:\n      - task: AdvancedSecurity-Codeql-Init@1\n      - script: dotnet build\n      - task: AdvancedSecurity-Codeql-Analyze@1\n",
  });
  assert.deepEqual(sastSources(facts), ["azure-pipelines.yml"]);
  assert.equal(
    facts.verdicts["sast"].status,
    "Pass",
    facts.verdicts["sast"].evidence,
  );
});

test("templates are followed past two levels: CodeQL in a steps template still counts", (t) => {
  const facts = audit(t, {
    "azure-pipelines.yml":
      "pr: [main]\nextends:\n  template: eng/pipelines/templates/stages/main.yml\n",
    "eng/pipelines/templates/stages/main.yml":
      "stages:\n  - stage: Build\n    jobs:\n      - template: ../jobs/ci.yml\n",
    "eng/pipelines/templates/jobs/ci.yml":
      "jobs:\n  - job: Analyze\n    steps:\n      - template: ../steps/codeql.yml\n",
    "eng/pipelines/templates/steps/codeql.yml":
      "steps:\n  - task: CodeQL3000Init@0\n  - script: dotnet build\n  - task: CodeQL3000Finalize@0\n",
  });
  assert.deepEqual(sastSources(facts), ["azure-pipelines.yml"]);
  assert.equal(
    facts.verdicts["sast"].status,
    "Pass",
    facts.verdicts["sast"].evidence,
  );
});

test("the Azure CodeQL3000 tasks count as SAST, without loosening the codeql match", async () => {
  const { classifySecurity } = await lib("detectors/security");
  assert.deepEqual(classifySecurity("- task: CodeQL3000Init@0").sast, [
    "CodeQL3000Init",
  ]);
  assert.deepEqual(classifySecurity("- task: CodeQL3000Finalize@0").sast, [
    "CodeQL3000Finalize",
  ]);
  assert.deepEqual(classifySecurity("- task: CodeQL2000Init@0").sast, []);
});

test("an Azure template's CodeQL3000 tasks give Check sast Pass", (t) => {
  const facts = audit(t, {
    "azure-pipelines.yml":
      "pr: [main]\nextends:\n  template: eng/pipelines/templates/jobs/ci.yml\n",
    "eng/pipelines/templates/jobs/ci.yml":
      "jobs:\n  - job: Build\n    steps:\n      - task: CodeQL3000Init@0\n      - script: dotnet build\n      - task: CodeQL3000Finalize@0\n",
  });
  assert.equal(
    facts.verdicts["sast"].status,
    "Pass",
    facts.verdicts["sast"].evidence,
  );
});

test("Microsoft's eng/pipelines layout is discovered and its templates followed", (t) => {
  const facts = audit(t, {
    "eng/pipelines/pullrequest.yml":
      "pr:\n  branches:\n    include: [main]\nextends:\n  template: /eng/pipelines/templates/jobs/ci.yml\n",
    "eng/pipelines/templates/jobs/ci.yml":
      "jobs:\n  - job: Build\n    steps:\n      - task: CodeQL3000Init@0\n      - script: dotnet build\n      - task: CodeQL3000Finalize@0\n",
  });
  assert.deepEqual(
    facts.guardrails.ci_workflows.other_provider_files.map((w) => w.path),
    ["eng/pipelines/pullrequest.yml"],
  );
  assert.notEqual(
    facts.verdicts["sast"].status,
    "Fail",
    facts.verdicts["sast"].evidence,
  );
});

test("a GitLab include: local: file's linter counts", (t) => {
  for (const include of [
    "include:\n  - local: ci/lint.yml\n",
    "include:\n  local: 'ci/lint.yml'\n",
    "include: '/ci/lint.yml'\n",
  ]) {
    const facts = audit(t, {
      ".gitlab-ci.yml": `${include}stages: [test]\n`,
      "ci/lint.yml": "lint:\n  stage: test\n  script:\n    - npx eslint .\n",
    });
    const gl = facts.guardrails.ci_workflows.other_provider_files.find(
      (w) => w.path === ".gitlab-ci.yml",
    );
    assert.ok(gl.tools.lint.includes("eslint"), include);
  }
});

test("includes stop at cycles, outside paths, other repos and untracked files", (t) => {
  const repo = makeRepo({
    files: {
      "a.yml":
        "steps:\n  - template: b.yml\n  - template: ../outside.yml\n  - template: steps.yml@templates\n  - template: missing.yml\n",
      "b.yml": "steps:\n  - template: a.yml\n  - script: semgrep scan\n",
    },
  });
  t.after(repo.cleanup);
  const cwd = process.cwd();
  process.chdir(repo.root);
  try {
    const text = ciText("a.yml", "azure-pipelines");
    assert.match(text, /# expanded include b\.yml: +- script: semgrep scan/);
    const included = new Set(
      [...text.matchAll(/^# expanded include ([^:]+):/gm)].map((m) => m[1]),
    );
    assert.deepEqual([...included], ["b.yml"]);
  } finally {
    process.chdir(cwd);
  }
});

test("an included SAST job that may fail is non-blocking, cited at the included file", (t) => {
  const gh = audit(t, {
    ".github/workflows/ci.yml":
      "on: [pull_request]\njobs:\n  scan:\n    uses: ./.github/workflows/codeql.yml\n",
    ".github/workflows/codeql.yml":
      "on: workflow_call\njobs:\n  analyze:\n    runs-on: ubuntu-latest\n    continue-on-error: true\n    steps:\n      - uses: github/codeql-action/init@v3\n      - uses: github/codeql-action/analyze@v3\n",
  });
  const caller = gh.security_gates.sast.sources.find(
    (s) => s.path === ".github/workflows/ci.yml",
  );
  assert.equal(caller.runs_on_pr, true);
  assert.equal(caller.non_blocking, true);
  assert.ok(
    caller.non_blocking_lines.every((l) =>
      l.startsWith(".github/workflows/codeql.yml:"),
    ),
    caller.non_blocking_lines.join(),
  );
  assert.notEqual(gh.verdicts["sast"].status, "Pass");

  const gl = audit(t, {
    ".gitlab-ci.yml": "include:\n  - local: ci/sast.yml\nstages: [test]\n",
    "ci/sast.yml":
      "semgrep:\n  stage: test\n  allow_failure: true\n  script:\n    - semgrep scan --config auto\n",
  });
  const glSrc = gl.security_gates.sast.sources.find(
    (s) => s.path === ".gitlab-ci.yml",
  );
  assert.equal(glSrc.non_blocking, true);
  assert.ok(glSrc.non_blocking_lines.some((l) => l.startsWith("ci/sast.yml:")));
  assert.notEqual(gl.verdicts["sast"].status, "Pass");
});

test("an included lychee step keeps its args, so one limited to docs/ doesn't cover the briefing", (t) => {
  const run = (step) =>
    audit(t, {
      "AGENTS.md": "# Agents\n",
      ".github/workflows/ci.yml":
        "on: [pull_request]\njobs:\n  docs:\n    uses: ./.github/workflows/links.yml\n",
      ".github/workflows/links.yml": `on: workflow_call\njobs:\n  links:\n    runs-on: ubuntu-latest\n    steps:\n      - ${step}\n`,
    });
  assert.equal(
    run(
      "uses: lycheeverse/lychee-action@v2\n        with:\n          args: docs/",
    ).verdicts["self-checking-briefing"].status,
    "Partial",
  );
  assert.equal(
    run("uses: lycheeverse/lychee-action@v2").verdicts["self-checking-briefing"]
      .status,
    "Pass",
  );
});
