import { test } from "node:test";
import assert from "node:assert/strict";
import { lib, makeRepo, gatherInProcess } from "./helpers.mjs";
import { CLAUDE, reviewFacts } from "./facts.mjs";

const { buildVerdicts } = await lib("verdicts");

const verdictOf = (check, patch) =>
  buildVerdicts(reviewFacts(patch), CLAUDE)[check];
const statusOf = (check, patch) => verdictOf(check, patch)?.status;

function audit(t, files) {
  const repo = makeRepo({ files });
  t.after(repo.cleanup);
  const facts = gatherInProcess(repo.root);
  return { facts, h: facts.handoff, v: facts.verdicts };
}

const PKG = (deps) =>
  JSON.stringify({
    name: "app",
    dependencies: Object.fromEntries(deps.map((d) => [d, "1.0.0"])),
  });
const DOCKERFILE = 'FROM node:20\nCMD ["node", "server.js"]\n';

test("issue-acceptance-criteria: a markdown template with an acceptance criteria heading passes", (t) => {
  const { h, v } = audit(t, {
    ".github/ISSUE_TEMPLATE/feature.md":
      "---\nname: Feature\n---\n\n## Context\n\n## Acceptance Criteria\n\n- [ ] ...\n",
    ".github/ISSUE_TEMPLATE/config.yml": "blank_issues_enabled: false\n",
  });
  assert.deepEqual(
    h.issue_templates.templates.map((x) => x.path),
    [".github/ISSUE_TEMPLATE/feature.md"],
  );
  assert.equal(v["issue-acceptance-criteria"].status, "Pass");
  assert.equal(v["issue-acceptance-criteria"].confidence, "final");
  assert.match(
    v["issue-acceptance-criteria"].evidence,
    /feature\.md:7 "Acceptance Criteria"/,
  );
});

test("issue-acceptance-criteria: an issue form field label and a bold markdown label both count", (t) => {
  const form = [
    "name: Story",
    'labels: ["story"]',
    "body:",
    "  - type: textarea",
    "    attributes:",
    "      label: Summary",
    "  - type: textarea",
    "    attributes:",
    '      label: "Definition of Done"',
    "",
  ].join("\n");
  const { h, v } = audit(t, {
    ".github/ISSUE_TEMPLATE/story.yml": form,
    ".github/ISSUE_TEMPLATE/bug_report.md":
      "**Describe the bug**\nA description.\n\n**Expected behavior**\nWhat you expected.\n",
  });
  const byPath = Object.fromEntries(
    h.issue_templates.templates.map((x) => [x.path, x]),
  );
  assert.deepEqual(byPath[".github/ISSUE_TEMPLATE/story.yml"].criteria, {
    line: 9,
    text: "Definition of Done",
  });
  assert.equal(byPath[".github/ISSUE_TEMPLATE/story.yml"].format, "form");
  assert.deepEqual(byPath[".github/ISSUE_TEMPLATE/bug_report.md"].criteria, {
    line: 4,
    text: "Expected behavior",
  });
  assert.equal(v["issue-acceptance-criteria"].status, "Pass");
});

test("issue-acceptance-criteria: templates without criteria are Partial; none is Fail", (t) => {
  const { v } = audit(t, {
    ".gitlab/issue_templates/Bug.md":
      "## Summary\n\nWhat happened? Expected behavior goes here in prose.\n",
  });
  assert.equal(v["issue-acceptance-criteria"].status, "Partial");
  assert.match(
    v["issue-acceptance-criteria"].remediation,
    /\.gitlab\/issue_templates\/Bug\.md/,
  );
  assert.equal(
    audit(t, { "README.md": "# r\n" }).v["issue-acceptance-criteria"].status,
    "Fail",
  );
});

test('issue-acceptance-criteria: a "When done" section and the other common names pass', (t) => {
  const { h, v } = audit(t, {
    ".github/ISSUE_TEMPLATE/issue.md":
      "## Context\n\n## When done\n\n<!-- Checklist of observable outcomes that mean this issue is finished. -->\n\n- [ ]\n",
  });
  assert.deepEqual(h.issue_templates.templates[0].criteria, {
    line: 3,
    text: "When done",
  });
  assert.equal(v["issue-acceptance-criteria"].status, "Pass");
  assert.match(
    v["issue-acceptance-criteria"].evidence,
    /issue\.md:3 "When done"\.$/,
  );
  for (const name of [
    "Done when",
    "Success criteria",
    "Success metrics",
    "Exit criteria",
    "Completion criteria",
    "When it's done",
  ]) {
    assert.equal(
      audit(t, {
        ".github/ISSUE_TEMPLATE/a.md": `## Summary\n\n## ${name}\n\nDescribe it.\n`,
      }).v["issue-acceptance-criteria"].status,
      "Pass",
      name,
    );
  }
});

test("issue-acceptance-criteria: a checklist under an unrelated heading is Partial, with a fix that lists the names", (t) => {
  const { h, v } = audit(t, {
    ".github/ISSUE_TEMPLATE/task.md":
      "## Summary\n\n## Tasks\n\n- [ ]\n- [ ]\n",
  });
  assert.equal(h.issue_templates.templates[0].criteria, null);
  assert.equal(v["issue-acceptance-criteria"].status, "Partial");
  assert.match(
    v["issue-acceptance-criteria"].evidence,
    /task\.md: none asks for acceptance criteria, definition of done, done when or similar\.$/,
  );
  assert.match(
    v["issue-acceptance-criteria"].remediation,
    /^Give \.github\/ISSUE_TEMPLATE\/task\.md a heading named "Acceptance criteria", "Definition of done", "When done" or "Success criteria" that asks for checkable outcomes\.$/,
  );
});

test("issue-acceptance-criteria: the fix for an issue form names a form field, and following it passes", (t) => {
  const form = (label) =>
    [
      "name: Task",
      "body:",
      "  - type: textarea",
      "    attributes:",
      `      label: ${label}`,
      "",
    ].join("\n");
  let f = audit(t, { ".github/ISSUE_TEMPLATE/task.yml": form("Summary") });
  assert.equal(f.v["issue-acceptance-criteria"].status, "Partial");
  assert.match(
    f.v["issue-acceptance-criteria"].remediation,
    /^Give \.github\/ISSUE_TEMPLATE\/task\.yml a form field named "Acceptance criteria"/,
  );
  f = audit(t, { ".github/ISSUE_TEMPLATE/task.yml": form("When done") });
  assert.deepEqual(f.h.issue_templates.templates[0].criteria, {
    line: 5,
    text: "When done",
  });
  assert.equal(f.v["issue-acceptance-criteria"].status, "Pass");
});

test("structured-observability: a library with no server framework is N/A", (t) => {
  const { h, v } = audit(t, {
    "package.json": PKG(["lodash", "pino"]),
    "index.js": "module.exports = 1;\n",
  });
  assert.deepEqual(h.observability.apps, []);
  assert.equal(h.observability.non_app_projects, 1);
  assert.equal(v["structured-observability"].status, "N/A");
});

test("structured-observability: an app with structured logs and telemetry passes; health is evidence", (t) => {
  const { h, v } = audit(t, {
    "package.json": PKG(["express", "pino", "@opentelemetry/sdk-node"]),
    "src/server.js": "app.get('/healthz', (req, res) => res.send('ok'));\n",
  });
  const [app] = h.observability.apps;
  assert.deepEqual(app.frameworks, ["express"]);
  assert.deepEqual(app.structured_logs, [
    { name: "pino", path: "package.json" },
  ]);
  assert.deepEqual(app.telemetry, [
    { name: "opentelemetry", path: "package.json" },
  ]);
  assert.deepEqual(app.health, ["src/server.js:1"]);
  assert.equal(v["structured-observability"].status, "Pass");
  assert.match(
    v["structured-observability"].evidence,
    /health: src\/server\.js:1/,
  );
});

test("structured-observability: health checks alone don't lift the status", (t) => {
  const { v } = audit(t, {
    "requirements.txt": "fastapi==0.110\n",
    "requirements-dev.txt": "structlog\n",
    "app/main.py": '@app.get("/health")\ndef health():\n    return {}\n',
    Dockerfile:
      "FROM python:3.12\nHEALTHCHECK CMD curl -f http://localhost/health\n",
  });
  assert.equal(v["structured-observability"].status, "Fail");
  assert.match(
    v["structured-observability"].evidence,
    /logs none; telemetry none; health: app\/main\.py:1/,
  );
});

test("structured-observability: one of logs or telemetry is Partial; winston needs a JSON format", (t) => {
  const plain = audit(t, {
    "package.json": PKG(["fastify", "winston", "prom-client"]),
    "index.js": "winston.createLogger({});\n",
  });
  assert.deepEqual(plain.h.observability.apps[0].structured_logs, []);
  assert.equal(plain.v["structured-observability"].status, "Partial");
  assert.match(
    plain.v["structured-observability"].remediation,
    /structured logs/,
  );
  const json = audit(t, {
    "package.json": PKG(["fastify", "winston", "prom-client"]),
    "index.js": "winston.createLogger({ format: winston.format.json() });\n",
  });
  assert.deepEqual(json.h.observability.apps[0].structured_logs, [
    { name: "winston (JSON)", path: "index.js:1" },
  ]);
  assert.equal(json.v["structured-observability"].status, "Pass");
});

test("structured-observability: rolls up per app in a monorepo", (t) => {
  const { h, v } = audit(t, {
    "package.json": JSON.stringify({
      name: "root",
      private: true,
      workspaces: ["apps/*"],
    }),
    "apps/api/package.json": PKG([
      "@nestjs/core",
      "nestjs-pino",
      "@sentry/node",
    ]),
    "apps/web/package.json": PKG(["next"]),
    "apps/worker/package.json": PKG(["bullmq"]),
    "apps/svc/go.mod":
      "module svc\n\ngo 1.22\n\nrequire go.uber.org/zap v1.27.0\n",
    "apps/svc/main.go":
      'package main\n\nfunc main() { http.ListenAndServe(":8080", nil) }\n',
  });
  const apps = Object.fromEntries(h.observability.apps.map((a) => [a.dir, a]));
  assert.deepEqual(Object.keys(apps).sort(), [
    "apps/api",
    "apps/svc",
    "apps/web",
  ]);
  assert.deepEqual(apps["apps/svc"].frameworks, ["net/http"]);
  assert.equal(v["structured-observability"].status, "Partial");
  assert.match(
    v["structured-observability"].evidence,
    /^1\/3 apps have structured logs and traces\/metrics; apps\/svc lacks traces\/metrics, apps\/web lacks/,
  );
});

test("structured-observability: Python optional extras don't make a library an app", (t) => {
  const { v } = audit(t, {
    "pyproject.toml":
      '[project]\nname = "sdk"\ndependencies = ["httpx"]\n\n[project.optional-dependencies]\nflask = ["flask>=2"]\n',
  });
  assert.equal(v["structured-observability"].status, "N/A");
});

test("87 and 93: N/A when nothing is deployed; example Dockerfiles don't count", (t) => {
  const { h, v } = audit(t, {
    "package.json": PKG(["lodash"]),
    "examples/demo/Dockerfile": DOCKERFILE,
    "docs/RUNBOOK.md": "# Runbook\n\n## Rollback\n",
    ".github/workflows/docs.yml":
      "on:\n  push:\n    branches: [main]\njobs:\n  d:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/deploy-pages@v4\n",
  });
  assert.equal(h.deployable.deployable, false);
  assert.equal(v["reversible-releases"].status, "N/A");
  assert.equal(v["incident-playbooks"].status, "N/A");
  assert.match(
    v["reversible-releases"].evidence,
    /^handoff\.deployable\.deployable: false/,
  );
});

test("deployable signals: deploy workflow, Kubernetes, IaC and platform configs", (t) => {
  const { h } = audit(t, {
    ".github/workflows/cd.yml":
      "on: push\njobs:\n  d:\n    runs-on: ubuntu-latest\n    environment: production\n    steps:\n      - run: helm upgrade --install app ./chart\n",
    "deploy/app.yaml":
      "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: app\n",
    "infra/main.tf": 'resource "aws_s3_bucket" "b" {}\n',
    "fly.toml": 'app = "x"\n',
  });
  const s = h.deployable.signals;
  assert.equal(h.deployable.deployable, true);
  assert.deepEqual(s.deploy_workflows, [".github/workflows/cd.yml:5"]);
  assert.deepEqual(s.kubernetes, ["deploy/app.yaml"]);
  assert.deepEqual(s.iac, ["infra/main.tf"]);
  assert.deepEqual(s.platform, ["fly.toml"]);
});

test("reversible-releases: flags, staged rollout and rollback docs pass as a candidate", (t) => {
  const { h, v } = audit(t, {
    "package.json": PKG(["@launchdarkly/node-server-sdk"]),
    Dockerfile: DOCKERFILE,
    "k8s/rollout.yaml":
      "apiVersion: argoproj.io/v1alpha1\nkind: Rollout\nmetadata:\n  name: app\n",
    "docs/operations.md":
      "# Operations\n\n## Rolling back a release\n\nRun the revert job.\n",
  });
  assert.deepEqual(h.reversibility.feature_flags, [
    { name: "launchdarkly", path: "package.json" },
  ]);
  assert.deepEqual(h.reversibility.staged_rollout, [
    { name: "argo-rollouts", path: "k8s/rollout.yaml:2" },
  ]);
  assert.deepEqual(h.reversibility.rollback_docs, [
    { path: "docs/operations.md", line: 3, text: "Rolling back a release" },
  ]);
  assert.deepEqual(
    [v["reversible-releases"].status, v["reversible-releases"].confidence],
    ["Pass", "candidate"],
  );
});

test("reversible-releases: some of flags, rollout and rollback docs is Partial; none is Fail", (t) => {
  const some = audit(t, {
    Dockerfile: DOCKERFILE,
    "template.yaml":
      "AWSTemplateFormatVersion: '2010-09-09'\nResources:\n  Fn:\n    Properties:\n      DeploymentPreference:\n        Type: Canary10Percent5Minutes\n",
  });
  assert.deepEqual(some.h.reversibility.staged_rollout, [
    { name: "codedeploy", path: "template.yaml:6" },
  ]);
  assert.equal(some.v["reversible-releases"].status, "Partial");
  assert.match(
    some.v["reversible-releases"].remediation,
    /feature-flag SDK.*Rollback/,
  );
  const none = audit(t, {
    Dockerfile: DOCKERFILE,
    "README.md": "# app\n\nWe never roll back.\n",
  });
  assert.equal(none.v["reversible-releases"].status, "Fail");
  const old =
    "# AI readiness audit\n\n#### Check reversible-releases — Rollback steps documented\n\n#### Check incident-playbooks — Incident playbooks and paging are defined\n";
  const arm = audit(t, {
    Dockerfile: DOCKERFILE,
    "README.md": "# app\n",
    "docs/ai-native-audit.md": old,
    "docs/ai-native-audit-2026-05-22.md": old,
  });
  assert.deepEqual(
    [arm.v["reversible-releases"].status, arm.v["incident-playbooks"].status],
    ["Fail", "Fail"],
  );
  assert.doesNotMatch(
    arm.v["reversible-releases"].evidence +
      arm.v["incident-playbooks"].evidence,
    /ai-native-audit/,
  );
});

const TAG_WORKFLOW =
  "on:\n  push:\n    tags: ['v*']\njobs:\n  r:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm publish\n";

test("pipeline-releases: a tag-triggered pipeline with a notes generator passes", (t) => {
  const { h, v } = audit(t, {
    ".github/workflows/release.yml": TAG_WORKFLOW,
    ".github/release.yml": "changelog:\n  categories: []\n",
  });
  assert.deepEqual(h.release.pipelines, [
    {
      path: ".github/workflows/release.yml",
      triggers: ["tag"],
      step: ".github/workflows/release.yml:8",
    },
  ]);
  assert.deepEqual(h.release.notes_tools, [
    {
      tool: "github-generated-notes",
      path: ".github/release.yml",
      in_ci: false,
    },
  ]);
  assert.deepEqual(
    [v["pipeline-releases"].status, v["pipeline-releases"].confidence],
    ["Pass", "final"],
  );
});

test("pipeline-releases: release-please on merge to main counts as pipeline and notes", (t) => {
  const wf =
    "on:\n  push:\n    branches:\n      - main\njobs:\n  r:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: googleapis/release-please-action@v4\n";
  const { h, v } = audit(t, { ".github/workflows/release-please.yml": wf });
  assert.deepEqual(h.release.pipelines[0].triggers, ["push-default"]);
  assert.equal(h.release.notes_tools[0].in_ci, true);
  assert.equal(v["pipeline-releases"].status, "Pass");
});

test("pipeline-releases: semantic-release run through an npm script counts as pipeline and notes", (t) => {
  const wf =
    "on:\n  push:\n    branches:\n      - main\njobs:\n  r:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm ci\n      - run: npm run release\n";
  const { h, v } = audit(t, {
    ".github/workflows/release.yml": wf,
    ".releaserc.js": "module.exports = {};\n",
    "package.json": JSON.stringify({
      name: "app",
      scripts: { release: "semantic-release" },
    }),
  });
  assert.deepEqual(h.release.pipelines, [
    {
      path: ".github/workflows/release.yml",
      triggers: ["push-default"],
      step: ".github/workflows/release.yml:10",
    },
  ]);
  assert.equal(h.release.notes_tools[0].in_ci, true);
  assert.equal(v["pipeline-releases"].status, "Pass");
});

test("pipeline-releases: an npm release script that publishes nothing is no pipeline", (t) => {
  const wf =
    "on:\n  push:\n    branches:\n      - main\njobs:\n  r:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm run release\n";
  const { h } = audit(t, {
    ".github/workflows/release.yml": wf,
    "package.json": JSON.stringify({ scripts: { release: "echo hi" } }),
  });
  assert.deepEqual(h.release.pipelines, []);
});

test("pipeline-releases: chained npm run and --if-present still expand the release script", (t) => {
  const pkg = JSON.stringify({
    name: "app",
    scripts: { build: "echo build", release: "semantic-release" },
  });
  for (const step of [
    "npm run build && npm run release",
    "npm run --if-present release",
  ]) {
    const wf = `on:\n  push:\n    branches:\n      - main\njobs:\n  r:\n    runs-on: ubuntu-latest\n    steps:\n      - run: ${step}\n`;
    const { h, v } = audit(t, {
      ".github/workflows/release.yml": wf,
      ".releaserc.js": "module.exports = {};\n",
      "package.json": pkg,
    });
    assert.equal(h.release.pipelines.length, 1, step);
    assert.equal(h.release.notes_tools[0].in_ci, true, step);
    assert.equal(v["pipeline-releases"].status, "Pass", step);
  }
});

test("pipeline-releases: a pipeline with hand-written notes, or a notes tool run by hand, is Partial", (t) => {
  const pipeline = audit(t, {
    ".github/workflows/release.yml": TAG_WORKFLOW,
    "CHANGELOG.md": "# Changelog\n",
  });
  assert.equal(pipeline.v["pipeline-releases"].status, "Partial");
  assert.match(pipeline.v["pipeline-releases"].remediation, /release\.yml/);
  const tool = audit(t, { ".changeset/config.json": "{}\n" });
  assert.deepEqual(tool.h.release.notes_tools, [
    { tool: "changesets", path: ".changeset/config.json", in_ci: false },
  ]);
  assert.equal(tool.v["pipeline-releases"].status, "Partial");
  assert.match(
    tool.v["pipeline-releases"].remediation,
    /^Run changesets from a CI workflow/,
  );
});

test("pipeline-releases: CI on pull requests and plain pushes to main without a release step fails", (t) => {
  const ci =
    "on:\n  push:\n    branches: [main]\n  pull_request:\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n";
  const { h, v } = audit(t, { ".github/workflows/ci.yml": ci });
  assert.deepEqual(h.release.pipelines, []);
  assert.equal(v["pipeline-releases"].status, "Fail");
});

const RULES =
  "groups:\n  - name: app\n    rules:\n      - alert: HighErrorRate\n        expr: rate(errors[5m]) > 1\n";

test("incident-playbooks: alert rules plus a runbook pass as a candidate", (t) => {
  const { h, v } = audit(t, {
    Dockerfile: DOCKERFILE,
    "monitoring/alerts.yml": RULES,
    "docs/runbooks/database.md": "# Database failover\n",
  });
  assert.deepEqual(h.incident.alerts, [
    { name: "prometheus-rules", path: "monitoring/alerts.yml:4" },
  ]);
  assert.deepEqual(h.incident.procedures, [
    { path: "docs/runbooks/database.md", source: "file" },
  ]);
  assert.deepEqual(
    [v["incident-playbooks"].status, v["incident-playbooks"].confidence],
    ["Pass", "candidate"],
  );
});

test("incident-playbooks: only alerts, or only a paging link, is Partial; neither is Fail", (t) => {
  const alerts = audit(t, {
    "main.tf": 'resource "datadog_monitor" "cpu" {\n  name = "cpu"\n}\n',
  });
  assert.deepEqual(alerts.h.incident.alerts, [
    { name: "terraform", path: "main.tf:1" },
  ]);
  assert.equal(alerts.v["incident-playbooks"].status, "Partial");
  const link = audit(t, {
    Dockerfile: DOCKERFILE,
    "README.md":
      "# app\n\nPage the team via https://acme.pagerduty.com/schedules/ABC.\n",
  });
  assert.equal(link.h.incident.procedures[0].source, "link");
  assert.equal(link.v["incident-playbooks"].status, "Partial");
  assert.equal(
    audit(t, { Dockerfile: DOCKERFILE }).v["incident-playbooks"].status,
    "Fail",
  );
});

test("pr-template: summary, testing and risk sections pass; a missing one is Partial", (t) => {
  const full = audit(t, {
    ".github/pull_request_template.md":
      "## Summary\n\n## How was this tested?\n\n## Risk and rollback\n",
  });
  const s = full.facts.code_review.pr_template.sections;
  assert.deepEqual([s.summary.line, s.testing.line, s.risk.line], [1, 3, 5]);
  assert.equal(full.v["pr-template"].status, "Pass");

  const partial = audit(t, {
    ".github/pull_request_template.md":
      "**Description**\n\n**Testing**\n- [ ] Unit tests\n",
  });
  assert.equal(partial.facts.code_review.pr_template.sections.risk, null);
  assert.equal(partial.v["pr-template"].status, "Partial");
  assert.match(partial.v["pr-template"].evidence, /missing risk\.$/);
  assert.match(partial.v["pr-template"].remediation, /"## Risk and rollback"/);

  assert.equal(
    audit(t, { "README.md": "# r\n" }).v["pr-template"].status,
    "Fail",
  );
});

test("frameworks match only their own ecosystem's manifests (Python bandit is not Elixir Bandit)", (t) => {
  const { h, v } = audit(t, {
    "requirements.txt": "requests\nbandit\n",
    "setup.py": "setup(name='lib', install_requires=['rocket', 'warp'])\n",
  });
  assert.deepEqual(h.observability.apps, []);
  assert.equal(h.deployable.deployable, false);
  assert.deepEqual(
    [
      v["structured-observability"].status,
      v["reversible-releases"].status,
      v["incident-playbooks"].status,
    ],
    ["N/A", "N/A", "N/A"],
  );
  const elixir = audit(t, {
    "mix.exs": 'defp deps do\n  [{:bandit, "~> 1.0"}]\nend\n',
  });
  assert.deepEqual(
    elixir.h.observability.apps.map((a) => a.frameworks),
    [["plug_cowboy"]],
  );
});

test("projects and flag SDKs under examples/ don't make the repo an app or deployable", (t) => {
  const { h, v } = audit(t, {
    "package.json": PKG(["lodash"]),
    "examples/django/pyproject.toml":
      '[project]\nname = "demo"\ndependencies = ["django", "launchdarkly-server-sdk"]\n',
  });
  assert.deepEqual(h.observability.apps, []);
  assert.deepEqual(h.reversibility.feature_flags, []);
  assert.equal(h.deployable.deployable, false);
  assert.deepEqual(
    [
      v["structured-observability"].status,
      v["reversible-releases"].status,
      v["incident-playbooks"].status,
    ],
    ["N/A", "N/A", "N/A"],
  );
});

test("Kubernetes probes appear in the health evidence", (t) => {
  const { h } = audit(t, {
    "package.json": PKG(["express"]),
    "k8s/deploy.yaml":
      "apiVersion: apps/v1\nkind: Deployment\nspec:\n  template:\n    spec:\n      containers:\n        - name: app\n          livenessProbe:\n            httpGet: { path: /healthz, port: 8080 }\n",
  });
  assert.deepEqual(h.observability.repo_health, ["k8s/deploy.yaml:8"]);
});

const LIATRIO_SPECS = {
  "docs/specs/01-spec-login/01-spec-login.md":
    "# Login\n\n- [ ] Users can sign in.\n",
  "docs/specs/02-spec-logout/02-spec-logout.md":
    "# Logout\n\n- [ ] Users can sign out.\n",
};

test("no-committed-specs: committed spec files fail, naming the root and the files", (t) => {
  const { facts, v } = audit(t, {
    "AGENTS.md": "# Agents\n",
    ...LIATRIO_SPECS,
  });
  assert.deepEqual(
    [facts.specs.tracked_roots, facts.specs.tracked_count],
    [["docs/specs"], 2],
  );
  assert.deepEqual(facts.specs.tracked_files, Object.keys(LIATRIO_SPECS));
  assert.deepEqual(
    [v["no-committed-specs"].status, v["no-committed-specs"].confidence],
    ["Fail", "final"],
  );
  assert.equal(
    v["no-committed-specs"].evidence,
    "2 spec files are committed under docs/specs/: docs/specs/01-spec-login/01-spec-login.md, docs/specs/02-spec-logout/02-spec-logout.md.",
  );
  assert.equal(
    v["no-committed-specs"].remediation,
    "Run `git rm -r --cached docs/specs`, add it to .gitignore, and keep specs local or in your issue tracker.",
  );
});

test("no-committed-specs: spec files on disk but gitignored pass", (t) => {
  const { facts, v } = audit(t, {
    "AGENTS.md": "# Agents\n",
    ".gitignore": "docs/specs/\n",
    ...LIATRIO_SPECS,
  });
  assert.equal(facts.specs.detected, true);
  assert.deepEqual(
    [facts.specs.tracked_count, facts.specs.tracked_files],
    [0, []],
  );
  assert.deepEqual(
    [v["no-committed-specs"].status, v["no-committed-specs"].evidence],
    ["Pass", "Spec files at docs/specs/ are on disk but not committed."],
  );
  assert.equal(v["no-committed-specs"].remediation, null);
});

test("no-committed-specs: no spec files pass, and an RSpec spec/ tree isn't one", (t) => {
  const none = audit(t, { "AGENTS.md": "# Agents\n" });
  assert.deepEqual(
    [
      none.v["no-committed-specs"].status,
      none.v["no-committed-specs"].evidence,
    ],
    ["Pass", "No spec files are committed."],
  );
  const rspec = audit(t, {
    "spec/models/user_spec.rb": "",
    "spec/requests/api_spec.rb": "",
  });
  assert.deepEqual(
    [rspec.facts.specs.tracked_count, rspec.v["no-committed-specs"].status],
    [0, "Pass"],
  );
});

test("no-committed-specs: Superpowers and Kiro folders count with a single file, and several roots are named", (t) => {
  const { facts, v } = audit(t, {
    "docs/superpowers/specs/2026-11-09-report-design.md": "# Design\n",
    "docs/superpowers/plans/2026-11-09-report.md": "# Plan\n",
    ".kiro/specs/payments/tasks.md": "# Tasks\n",
  });
  assert.deepEqual(facts.specs.tracked_roots.sort(), [
    ".kiro/specs",
    "docs/superpowers/plans",
    "docs/superpowers/specs",
  ]);
  assert.equal(v["no-committed-specs"].status, "Fail");
  assert.match(
    v["no-committed-specs"].evidence,
    /^3 spec files are committed under /,
  );
  assert.match(
    v["no-committed-specs"].remediation,
    /^Run `git rm -r --cached \S+ \S+ \S+`, add them to \.gitignore/,
  );
});

test("no-committed-specs: a paths.specs root counts, and the fact lists at most 20 files", (t) => {
  const files = Object.fromEntries(
    Array.from({ length: 25 }, (_, i) => [
      `rfcs/${String(i).padStart(2, "0")}/a.md`,
      "# Spec\n",
    ]),
  );
  const { facts, v } = audit(t, {
    ...files,
    ".ai-readiness.jsonc": '{ "version": 1, "paths": { "specs": ["rfcs"] } }\n',
  });
  assert.deepEqual(
    [
      facts.specs.tracked_roots,
      facts.specs.tracked_count,
      facts.specs.tracked_files.length,
    ],
    [["rfcs"], 25, 20],
  );
  assert.equal(v["no-committed-specs"].status, "Fail");
  assert.equal(
    v["no-committed-specs"].evidence,
    "25 spec files are committed under rfcs/: rfcs/00/a.md, rfcs/01/a.md, rfcs/02/a.md, rfcs/03/a.md, rfcs/04/a.md +20 more.",
  );
});

test("check planning-workflow: unanswered, it asks and offers doc lines; spec files never count", () => {
  const v = verdictOf("planning-workflow");
  assert.deepEqual([v.status, v.confidence], ["N/A", "final"]);
  assert.equal(
    v.evidence,
    'Not answered: ask whether the team writes specs that document what to build, and where they live. AGENTS.md:7 "We use spec-driven development." may say where.',
  );
  assert.equal(v.remediation, null);
  const specsOnly = verdictOf("planning-workflow", {
    "specs.planning_mentions": [],
  });
  assert.deepEqual(
    [specsOnly.status, specsOnly.evidence],
    [
      "N/A",
      "Not answered: ask whether the team writes specs that document what to build, and where they live.",
    ],
  );
  assert.equal(
    statusOf("planning-workflow", {
      "briefing.state": "none",
      "briefing.reason": "no AGENTS.md or CLAUDE.md",
    }),
    "N/A",
  );
});

test("check pr-template: PR template summary, testing and risk sections", () => {
  assert.match(
    verdictOf("pr-template").evidence,
    /summary \(\.github\/pull_request_template\.md:1\), testing .*risk/,
  );
  const noRisk = verdictOf("pr-template", {
    "code_review.pr_template.sections.risk": null,
  });
  assert.equal(noRisk.status, "Partial");
  assert.match(noRisk.evidence, /missing risk\.$/);
  const none = verdictOf("pr-template", {
    "code_review.pr_template.sections": {
      summary: null,
      testing: null,
      risk: null,
    },
  });
  assert.match(
    none.evidence,
    /has no summary, testing or risk section; missing summary, testing, risk/,
  );
  assert.equal(
    statusOf("pr-template", { "code_review.pr_template.exists": false }),
    "Fail",
  );
});

test("check pr-template-intent: PR template intent prompts", () => {
  assert.equal(statusOf("pr-template-intent"), "Pass");
  assert.match(
    verdictOf("pr-template-intent").evidence,
    /pull_request_template\.md:3 "## Why"/,
  );
  assert.equal(
    statusOf("pr-template-intent", {
      "code_review.pr_template.intent_prompts": [],
    }),
    "Partial",
  );
  assert.equal(
    statusOf("pr-template-intent", {
      "code_review.pr_template.intent_prompts": [],
      "code_review.pr_template.change_prompts": [],
    }),
    "Fail",
  );
  assert.equal(
    statusOf("pr-template-intent", { "code_review.pr_template.exists": false }),
    "N/A",
  );
});

test("check multi-dimension-review: review dimensions", () => {
  assert.equal(
    statusOf("multi-dimension-review", {
      "code_review.review_dimensions.dimensions": ["security"],
    }),
    "Partial",
  );
  const none = verdictOf("multi-dimension-review", {
    "code_review.review_dimensions.dimensions": [],
  });
  assert.deepEqual([none.status, none.confidence], ["Fail", "candidate"]);
  assert.match(none.evidence, /review_dimensions: none in /);
  const empty = verdictOf("multi-dimension-review", {
    "code_review.review_dimensions.dimensions": [],
    "code_review.review_dimensions.sources_scanned": [],
  });
  assert.equal(
    empty.evidence,
    "No review config or AGENTS.md review lines to check for review dimensions.",
  );
  assert.equal(
    statusOf("multi-dimension-review", {
      "code_review.ai_review_inferred": { configured: false },
    }),
    "N/A",
  );
});

test("PR templates with and without intent prompts score 86", (t) => {
  const withIntent = makeRepo({
    files: {
      ".github/pull_request_template.md":
        "## What\n\nDescribe the change.\n\n## Why\n\nWhat problem does this solve?\n",
    },
  });
  t.after(withIntent.cleanup);
  const pt = gatherInProcess(withIntent.root).code_review.pr_template;
  assert.deepEqual(
    pt.intent_prompts.map((p) => p.line),
    [5, 7],
  );
  assert.deepEqual(
    pt.change_prompts.map((p) => p.line),
    [3],
  );

  const changesOnly = makeRepo({
    files: {
      ".github/pull_request_template.md":
        "## Description\n\nSummarize the changes. See [the guide](https://x.test/background#context).\n\n- [ ] Tests added\n",
    },
  });
  t.after(changesOnly.cleanup);
  const v = gatherInProcess(changesOnly.root).verdicts["pr-template-intent"];
  assert.equal(v.status, "Partial");
  assert.match(v.evidence, /only change prompts/);

  const none = makeRepo({ files: { "README.md": "# r\n" } });
  t.after(none.cleanup);
  assert.equal(
    gatherInProcess(none.root).verdicts["pr-template-intent"].status,
    "N/A",
  );
});

test("review dimensions come from CodeRabbit instructions, not other keys", (t) => {
  const repo = makeRepo({
    files: {
      ".coderabbit.yaml": [
        "reviews:",
        "  path_filters:",
        "    - '!tests/**'",
        "  path_instructions:",
        "    - path: 'src/**'",
        "      instructions: |",
        "        Check for security issues such as injection.",
        "        Flag architecture violations across module boundaries.",
        "",
      ].join("\n"),
    },
  });
  t.after(repo.cleanup);
  const out = gatherInProcess(repo.root);
  assert.deepEqual(out.code_review.review_dimensions.dimensions, [
    "security",
    "architecture",
  ]);
  assert.equal(out.code_review.review_dimensions.hits.security.line, 7);
  assert.deepEqual(
    [
      out.verdicts["multi-dimension-review"].status,
      out.verdicts["multi-dimension-review"].confidence,
    ],
    ["Pass", "candidate"],
  );
});

test("preview-deploy workflows are not AI review workflows", (t) => {
  const repo = makeRepo({
    files: {
      ".github/workflows/preview-build.yml":
        "on: pull_request\njobs:\n  b:\n    steps:\n      - run: post a comment on the pull request\n",
    },
  });
  t.after(repo.cleanup);
  assert.deepEqual(
    gatherInProcess(repo.root).code_review.ai_review_workflows,
    [],
  );
});

const KIRO_REQUIREMENTS = [
  "# Requirements Document",
  "",
  "## Requirements",
  "",
  "### Requirement 1",
  "",
  "**User Story:** As a user, I want to pay, so that I can check out.",
  "",
  "#### Acceptance Criteria",
  "",
  "1. WHEN a user submits payment THEN THE SYSTEM SHALL charge the card",
  "",
].join("\n");

test("Kiro specs are detected, and AGENTS.md naming them is offered as the answer", (t) => {
  const repo = makeRepo({
    files: {
      "AGENTS.md": "# Agents\n\nFeature specs live in .kiro/specs/.\n",
      ".kiro/specs/payments/requirements.md": KIRO_REQUIREMENTS,
      ".kiro/specs/payments/design.md":
        "# Design\n\n## Overview\n\nA service.\n",
      ".kiro/specs/payments/tasks.md":
        "# Tasks\n\n- [x] 1. Add model\n- [ ] 2. Add API\n",
    },
  });
  t.after(repo.cleanup);
  const out = gatherInProcess(repo.root);
  assert.deepEqual(
    [
      out.specs.detected,
      out.specs.root,
      out.specs.subdir_count,
      out.specs.tool,
    ],
    [true, ".kiro/specs", 1, "kiro"],
  );
  assert.deepEqual(
    out.specs.planning_mentions.map((m) => [m.file, m.line, m.match])[0],
    ["AGENTS.md", 3, ".kiro/specs/"],
  );
  const v = out.verdicts["planning-workflow"];
  assert.deepEqual([v.status, v.confidence], ["N/A", "final"]);
  assert.match(
    v.evidence,
    /^Not answered: ask .* AGENTS\.md:3 "Feature specs live in \.kiro\/specs\/\."/,
  );
});

test("spec-kit and OpenSpec layouts are detected", (t) => {
  const kit = makeRepo({
    files: {
      ".specify/memory/constitution.md": "# Constitution\n",
      "specs/001-chat/spec.md":
        "# Spec\n\n## Acceptance Criteria\n\n- [ ] chat works\n",
      "specs/001-chat/tasks.md": "- [ ] T001 setup\n",
    },
  });
  t.after(kit.cleanup);
  const k = gatherInProcess(kit.root);
  assert.deepEqual(
    [k.specs.tool, k.specs.root, k.specs.subdir_count],
    ["spec-kit", "specs", 1],
  );
  assert.deepEqual(
    [
      k.verdicts["planning-workflow"].status,
      k.verdicts["planning-workflow"].confidence,
    ],
    ["N/A", "final"],
    "spec files don't count",
  );

  const open = makeRepo({
    files: {
      "openspec/specs/auth/spec.md":
        "# Auth\n\n## Requirements\n\n### Requirement: Login\nThe system SHALL log users in.\n",
      "openspec/changes/add-2fa/proposal.md": "# Proposal\n",
      "openspec/changes/add-2fa/tasks.md": "- [ ] 1.1 Add TOTP\n",
      "openspec/changes/add-2fa/specs/auth/spec.md":
        "## ADDED Requirements\n\n- The system SHALL require a code\n",
      "openspec/changes/archive/2025-01-01-old/tasks.md": "- [x] done\n",
    },
  });
  t.after(open.cleanup);
  const o = gatherInProcess(open.root);
  assert.deepEqual(
    [o.specs.tool, o.specs.root, o.specs.subdir_count],
    ["openspec", "openspec", 2],
  );
  assert.equal(
    o.verdicts["planning-workflow"].status,
    "N/A",
    "spec files don't count",
  );
});

test("an RSpec spec/ tree is not a spec root; with no planning hints Check planning-workflow only asks", (t) => {
  const repo = makeRepo({
    files: {
      "spec/models/user_spec.rb": "",
      "spec/requests/api_spec.rb": "",
      "AGENTS.md": "# Agents\n",
    },
  });
  t.after(repo.cleanup);
  const out = gatherInProcess(repo.root);
  assert.deepEqual(
    [out.specs.detected, out.specs.tool, out.specs.planning_mentions],
    [false, null, []],
  );
  assert.deepEqual(
    [
      out.verdicts["planning-workflow"].status,
      out.verdicts["planning-workflow"].confidence,
    ],
    ["N/A", "final"],
  );
  assert.match(
    out.verdicts["planning-workflow"].evidence,
    /^Not answered: ask whether/,
  );
});

const PLANNING_CASES = [
  [
    "a nested doc",
    {
      "docs/process/planning.md":
        "Work starts with a design doc in Notion, reviewed before you implement.\n",
    },
    "docs/process/planning.md",
  ],
  [
    "a Cursor rule",
    {
      ".cursor/rules/workflow.mdc":
        "---\nalwaysApply: true\n---\nAlways write a plan before coding.\n",
    },
    ".cursor/rules/workflow.mdc",
  ],
  [
    "an issue form",
    {
      ".github/ISSUE_TEMPLATE/feature.yml":
        "name: Feature\nbody:\n  - type: textarea\n    attributes:\n      label: Acceptance criteria\n",
    },
    ".github/ISSUE_TEMPLATE/feature.yml",
  ],
  [
    "a design doc",
    { "AGENTS.md": "Write a design doc for big changes.\n" },
    "AGENTS.md",
  ],
  [
    "a ticket",
    { "CONTRIBUTING.md": "Open a ticket before you start work.\n" },
    "CONTRIBUTING.md",
  ],
];

test("check planning-workflow: code and package scopes aren't planning hints", (t) => {
  const { facts } = audit(t, {
    "AGENTS.md":
      "# Agents\n\nVariables are block-scoped before use.\nBuild @scope/ui first.\nThat is out of scope for the first release.\n",
  });
  assert.deepEqual(facts.specs.planning_mentions, []);
});

test("check planning-workflow: words that only start like a planning word aren't hints", (t) => {
  const { facts } = audit(t, {
    "AGENTS.md":
      "# Agents\n\nThe storybook renders components.\nOur notions differ.\nThe epicenter moved.\nThe confluencer runs.\n",
  });
  assert.deepEqual(facts.specs.planning_mentions, []);
});

for (const [name, files, file] of PLANNING_CASES) {
  test(`check planning-workflow: a planning line in ${name} is offered as the answer`, (t) => {
    const { facts, v } = audit(t, files);
    assert.ok(
      facts.specs.planning_mentions.some((m) => m.file === file),
      `a hint in ${file}`,
    );
    assert.deepEqual(
      [v["planning-workflow"].status, v["planning-workflow"].confidence],
      ["N/A", "final"],
    );
    assert.match(
      v["planning-workflow"].evidence,
      new RegExp(
        `^Not answered: ask .*${file.replace(/[.\\/]/g, "\\$&")}:\\d+ ".*" may say where`,
      ),
    );
  });
}

test("check planning-workflow: a committed plans folder is no hint", (t) => {
  const plans = audit(t, { "plans/login.md": "# Login\n\nUsers sign in.\n" });
  assert.deepEqual(
    [
      plans.v["planning-workflow"].status,
      plans.v["planning-workflow"].confidence,
    ],
    ["N/A", "final"],
  );
  assert.doesNotMatch(plans.v["planning-workflow"].evidence, /plans\//);

  const none = audit(t, {
    "AGENTS.md": "# Agents\n\nRun `npm test`.\n",
    "docs/guide.md": "# Guide\n\nUse the CLI.\n",
  });
  assert.deepEqual(
    [none.facts.specs.planning_files_read, none.facts.specs.planning_mentions],
    [2, []],
  );
  assert.match(
    none.v["planning-workflow"].evidence,
    /^Not answered: ask whether/,
  );
  const skipped = audit(t, {
    "tests/fixtures/AGENTS.md": "Write a plan first.\n",
    "docs/ai-native-audit.md": "plans\n",
  });
  assert.deepEqual(skipped.facts.specs.planning_mentions, []);
});

test("check planning-workflow: changelogs are skipped and the key docs are read first", (t) => {
  const notes = Array.from(
    { length: 10 },
    (_, i) => `- Fix spec compliance for RFC ${7230 + i}`,
  ).join("\n");
  const { facts, v } = audit(t, {
    "History.md": `${notes}\n`,
    "CHANGELOG.md": `${notes}\n`,
    "a/notes.md": "The plan for v2.\nAnother plan.\nA third plan.\n",
    "Readme.md":
      "# app\n\nAsk in GitHub Discussions before you open a pull request.\n",
  });
  const files = facts.specs.planning_mentions.map((m) => m.file);
  assert.equal(files[0], "Readme.md");
  assert.ok(
    !files.some((f) => /History|CHANGELOG/.test(f)),
    "no changelog hits",
  );
  assert.equal(
    files.filter((f) => f === "a/notes.md").length,
    2,
    "at most 2 hits per file",
  );
  assert.match(
    v["planning-workflow"].evidence,
    /^Not answered: ask .* Readme\.md:3/,
  );
});
