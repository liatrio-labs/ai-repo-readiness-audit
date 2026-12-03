import { test } from "node:test";
import assert from "node:assert/strict";
import { lib, makeRepo, gatherInProcess } from "./helpers.mjs";

const { PER_PACKAGE_CI_LIMIT } = await lib("detectors/guardrails");

function ciFacts(t, files) {
  const repo = makeRepo({ files });
  t.after(repo.cleanup);
  return gatherInProcess(repo.root).guardrails.ci_workflows;
}
const listed = (ci) =>
  ci.other_provider_files.map((w) => [w.path, w.provider, w.discovery]);

const TEMPLATE = "eng/pipelines/templates/stages/archetype-sdk-client.yml";
const packageCi = (service) =>
  [
    "trigger:",
    "  branches:",
    "    include: [main]",
    "extends:",
    `  template: /${TEMPLATE}`,
    "  parameters:",
    `    ServiceDirectory: ${service}`,
    "",
  ].join("\n");

test("a per-package ci.yml extending an eng/pipelines template is found, and the template's tools credited", (t) => {
  const ci = ciFacts(t, {
    "sdk/storage/ci.yml": packageCi("storage"),
    [TEMPLATE]:
      "stages:\n- stage: Build\n  jobs:\n  - job: Lint\n    steps:\n    - script: npx eslint .\n",
  });
  assert.deepEqual(listed(ci), [
    ["sdk/storage/ci.yml", "azure-pipelines", "content-sniff"],
  ]);
  assert.deepEqual(ci.tools.lint, ["eslint"]);
});

test("per-package pipeline names at any depth need markers of a provider that runs them from there", (t) => {
  const ci = ciFacts(t, {
    "sdk/a/ci.yml": packageCi("a"),
    "services/billing/deploy/release-pipeline.yml":
      "on: push\njobs:\n  r:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make release\n",
    "tools/lint/ci.yaml": "rules:\n  max-line-length: 120\n",
    "docs/ci.yml": "title: CI guide\n",
  });
  assert.deepEqual(listed(ci), [
    ["sdk/a/ci.yml", "azure-pipelines", "content-sniff"],
  ]);
});

test("at most PER_PACKAGE_CI_LIMIT per-package files are read", (t) => {
  const files = {};
  for (let i = 0; i < PER_PACKAGE_CI_LIMIT + 5; i++)
    files[`sdk/s${String(i).padStart(3, "0")}/ci.yml`] = packageCi(`s${i}`);
  const ci = ciFacts(t, files);
  assert.equal(ci.discovery_counts.content_sniff, PER_PACKAGE_CI_LIMIT);
});

test("example, fixture and vendored pipeline files earn no CI credit", (t) => {
  const gh =
    "on: pull_request\njobs:\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npx eslint .\n";
  const azure = "trigger: [main]\nsteps:\n- script: npx eslint .\n";
  for (const [path, body] of [
    ["examples/github/ci.yml", gh],
    ["test/fixtures/proj/ci.yml", gh],
    ["vendor/lib/ci.yml", gh],
    ["examples/azure/ci.yml", azure],
    ["third_party/sdk/build-pipeline.yml", azure],
  ]) {
    const ci = ciFacts(t, { [path]: body });
    assert.deepEqual([ci.detected, ci.tools.lint], [false, []], path);
  }
});

test("a per-package Azure template or an Argo CD Application isn't a pipeline", (t) => {
  const template =
    "parameters:\n- name: x\n  type: string\nstages:\n- stage: Build\n  jobs:\n  - job: Lint\n    steps:\n    - script: npx eslint .\n";
  const argoCd =
    "apiVersion: argoproj.io/v1alpha1\nkind: Application\nmetadata:\n  name: ci\nspec:\n  project: default\n";
  for (const [path, body] of [
    ["eng/templates/build-pipeline.yml", template],
    ["deploy/apps/ci.yaml", argoCd],
  ]) {
    const ci = ciFacts(t, { [path]: body });
    assert.deepEqual([ci.detected, ci.tools.lint], [false, []], path);
  }
  const wf = ciFacts(t, {
    "deploy/apps/ci.yaml":
      "apiVersion: argoproj.io/v1alpha1\nkind: Workflow\nmetadata:\n  generateName: ci-\nspec:\n  entrypoint: main\n",
  });
  assert.deepEqual(listed(wf), [
    ["deploy/apps/ci.yaml", "argo-workflows", "content-sniff"],
  ]);
});
