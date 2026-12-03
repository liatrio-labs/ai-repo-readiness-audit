import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { REPO_ROOT, lib, makeRepo, gatherInProcess } from "./helpers.mjs";
import {
  CLAUDE,
  OWNED,
  eco,
  reviewFacts,
  securityFacts,
  st,
  verdictFor,
} from "./facts.mjs";

const { buildVerdicts } = await lib("verdicts");

const verdictOf = (check, patch) =>
  buildVerdicts(reviewFacts(patch), CLAUDE)[check];

function audit(t, files, { harnesses = "claude-code" } = {}) {
  const repo = makeRepo({ files });
  t.after(repo.cleanup);
  return gatherInProcess(repo.root, [
    "--harnesses",
    harnesses,
    "--monorepo",
    "no",
  ]);
}
const v = (facts, n) => facts.verdicts[n];

// Tokens are assembled at runtime so this file never holds a matchable one.
const pseudo = (n, seed = 7) =>
  Array.from(
    { length: n },
    (_, i) => "Q3EGRVX7NK2ZT9MPW4HJ8B5L"[(i * seed + 3) % 24],
  ).join("");
const AWS_KEY = "AKIA" + pseudo(16);
const GH_TOKEN = "ghp" + "_" + pseudo(36, 5);
const PEM_KEY =
  "-----BEGIN " +
  "RSA PRIVATE KEY-----\nMIIBOgIBAAJBAKj34GkxFhD90vcNLYLInFEX6Ppy1tPf9Cnzj4p4WGeKLs1Pt8Qu\n-----END RSA PRIVATE KEY-----\n";
const ws = (o) => JSON.stringify(o, null, 2);

test("secrets-out-of-code: committed env file and token Fail, citing file:line without the value", (t) => {
  const f = audit(t, {
    ".env": "PORT=3000\nAPI_TOKEN=s3cr3t-Value-9\n",
    ".env.example": `API_TOKEN=${GH_TOKEN}\n`,
    "src/config.js": `export const region = "us-east-1";\nexport const key = "${AWS_KEY}";\n`,
  });
  const s = f["safe-passage"].secrets;
  assert.deepEqual(
    s.committed_files.map((c) => [c.path, c.kind, c.keys]),
    [[".env", "env", ["API_TOKEN"]]],
  );
  assert.deepEqual(s.token_hits, [
    {
      path: "src/config.js",
      line: 2,
      type: "aws-access-key-id",
      in_test_path: false,
    },
  ]);
  assert.deepEqual(s.env_templates, [".env.example"]);
  const out = JSON.stringify(f);
  for (const secret of [AWS_KEY, GH_TOKEN, "s3cr3t-Value-9"])
    assert.ok(!out.includes(secret), "never echoes a secret value");
  assert.equal(v(f, "secrets-out-of-code").status, "Fail");
  assert.equal(v(f, "secrets-out-of-code").confidence, "final");
  assert.match(
    v(f, "secrets-out-of-code").evidence,
    /\.env \(env\).*src\/config\.js:2 \(aws-access-key-id\)/,
  );
});

test("secrets-out-of-code: key files, npmrc tokens and token formats; placeholders and certs ignored", (t) => {
  const f = audit(t, {
    "deploy/id_rsa": "x\n",
    "certs/server.key": PEM_KEY,
    "certs/ca.pem":
      "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n",
    "keys/store.p12": "binary",
    ".npmrc": "//registry.npmjs.org/:_authToken=npm_" + pseudo(36) + "\n",
    "tools/.npmrc": "//registry.npmjs.org/:_authToken=${NPM_TOKEN}\n",
    "docs/setup.md":
      "Set AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE and GITHUB_TOKEN=ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\n",
    "scripts/notify.sh": `curl -H "Authorization: Bearer ${GH_TOKEN}" https://api.github.com\n`,
  });
  const s = f["safe-passage"].secrets;
  assert.deepEqual(s.committed_files.map((c) => `${c.path} ${c.kind}`).sort(), [
    ".npmrc npmrc-token",
    "certs/server.key private-key",
    "deploy/id_rsa ssh-key",
    "keys/store.p12 keystore",
  ]);
  assert.deepEqual(
    s.token_hits.map((h) => `${h.path}:${h.line} ${h.type}`),
    ["scripts/notify.sh:1 github-token"],
  );
  assert.equal(v(f, "secrets-out-of-code").status, "Fail");
});

test("secrets-out-of-code: secrets only under test dirs are a candidate Fail", (t) => {
  const f = audit(t, { "test/fixtures/key.pem": PEM_KEY });
  assert.equal(f["safe-passage"].secrets.committed_files[0].in_test_path, true);
  assert.deepEqual(
    [
      v(f, "secrets-out-of-code").status,
      v(f, "secrets-out-of-code").confidence,
    ],
    ["Fail", "candidate"],
  );
});

test("secrets-out-of-code: Partial without a manager or .env ignore rule, or with a tracked env file", (t) => {
  let f = audit(t, { "README.md": "# app\n" });
  assert.equal(v(f, "secrets-out-of-code").status, "Partial");
  assert.match(
    v(f, "secrets-out-of-code").evidence,
    /\.gitignore doesn't cover \.env; no secrets manager/,
  );
  f = audit(t, {
    ".gitignore": ".env\n",
    ".env.development": "PORT=3000\nAPI_URL=http://localhost:3000\n",
    ".github/workflows/ci.yml":
      "on: push\njobs:\n  a:\n    steps:\n      - run: echo ${{ secrets.NPM_TOKEN }}\n",
  });
  assert.deepEqual(f["safe-passage"].secrets.tracked_env_files, [
    ".env.development",
  ]);
  assert.equal(v(f, "secrets-out-of-code").status, "Partial");
  assert.match(v(f, "secrets-out-of-code").remediation, /git rm --cached/);
});

test("secrets-out-of-code: Pass with .env ignored and a secrets manager", (t) => {
  for (const files of [
    { ".sops.yaml": "creation_rules: []\n" },
    { ".gitattributes": "secrets/** filter=git-crypt diff=git-crypt\n" },
    { "k8s/db.yaml": "apiVersion: bitnami.com/v1alpha1\nkind: SealedSecret\n" },
    {
      ".github/workflows/ci.yml":
        "on: push\njobs:\n  a:\n    steps:\n      - run: echo ${{ secrets.NPM_TOKEN }}\n",
    },
    {
      "src/secrets.ts":
        'import { SecretsManagerClient } from "@aws-sdk/client-secrets-manager";\n',
    },
  ]) {
    const f = audit(t, {
      ".gitignore": "node_modules/\n.env*\n!.env.example\n",
      ...files,
    });
    assert.equal(f["safe-passage"].secrets.env_ignored.source, ".gitignore:2");
    assert.equal(
      v(f, "secrets-out-of-code").status,
      "Pass",
      Object.keys(files)[0],
    );
  }
});

test("secrets-out-of-code: a later negation un-ignores .env, and GITHUB_TOKEN is not a secret store", (t) => {
  const f = audit(t, {
    ".gitignore": ".env\n!.env\n",
    ".github/workflows/ci.yml":
      "on: push\njobs:\n  a:\n    steps:\n      - run: echo ${{ secrets.GITHUB_TOKEN }}\n",
  });
  assert.equal(f["safe-passage"].secrets.env_ignored.ignored, false);
  assert.deepEqual(f["safe-passage"].secrets.managers, []);
});

const DEPENDABOT = (cooldown = "", eco = "npm") =>
  `version: 2\nupdates:\n  - package-ecosystem: ${eco}\n    directory: /\n    schedule:\n      interval: weekly\n${cooldown}`;

test("update-bot-waiting-period: Fail without a bot, N/A with nothing to update", (t) => {
  let f = audit(t, { "package.json": ws({ name: "a" }) });
  assert.equal(v(f, "update-bot-waiting-period").status, "Fail");
  assert.match(
    v(f, "update-bot-waiting-period").evidence,
    /ecosystems to cover: node/,
  );
  f = audit(t, { "README.md": "# docs\n" });
  assert.equal(v(f, "update-bot-waiting-period").status, "N/A");
});

test("update-bot-waiting-period: Pass with full coverage and a 7+ day wait; Partial at 3–6 days or uncovered; Fail under 3 days", (t) => {
  const node = (cooldown, extra = {}) =>
    v(
      audit(t, {
        "package.json": ws({ name: "a" }),
        ...extra,
        ".github/dependabot.yml": DEPENDABOT(cooldown),
      }),
      "update-bot-waiting-period",
    );
  const cd = (body) => `    cooldown:\n${body}`;
  let r = node(cd("      default-days: 7\n"));
  assert.equal(r.status, "Pass");
  assert.match(r.evidence, /shortest wait: node \(7 days\)/);
  r = node(cd("      default-days: 6\n"));
  assert.equal(r.status, "Partial");
  assert.match(r.remediation, /at least 7 days .* for node/);
  r = node("");
  assert.equal(r.status, "Partial");
  assert.match(r.evidence, /shortest wait: node \(3 days\)/);
  r = node(cd("      semver-major-days: 30\n"));
  assert.equal(r.status, "Partial");
  assert.match(r.evidence, /node 3/);
  assert.equal(
    node(cd("      default-days: 10\n      semver-patch-days: 7\n")).status,
    "Pass",
  );
  r = node(cd("      default-days: 7\n"), { "go.mod": "module x\n" });
  assert.equal(r.status, "Partial");
  assert.match(r.evidence, /not covered: go/);
  assert.equal(node(cd("      default-days: 3\n")).status, "Partial");
  r = node(cd("      default-days: 2\n"));
  assert.equal(r.status, "Fail");
  assert.match(r.evidence, /shortest wait: node \(2 days\)/);
  assert.equal(
    node(cd("      default-days: 2\n"), { "go.mod": "module x\n" }).status,
    "Fail",
  );
  assert.equal(node(cd("      default-days: 0\n")).status, "Fail");
});

test("update-bot-waiting-period: the evidence names the ecosystem with the shortest wait first", (t) => {
  const yml =
    "version: 2\nupdates:\n" +
    "  - package-ecosystem: npm\n    directory: /\n    cooldown:\n      default-days: 14\n" +
    "  - package-ecosystem: gomod\n    directory: /\n    cooldown:\n      default-days: 2\n" +
    "  - package-ecosystem: github-actions\n    directory: /\n    cooldown:\n      default-days: 9\n";
  const r = v(
    audit(t, {
      "package.json": ws({ name: "a" }),
      "go.mod": "module x\n",
      ".github/dependabot.yml": yml,
    }),
    "update-bot-waiting-period",
  );
  assert.equal(r.status, "Fail");
  assert.match(
    r.evidence,
    /shortest wait: go \(2 days\); waiting days: go 2, github-actions 9, node 14/,
  );
  assert.match(r.remediation, /for go\b/);
  const one = yml.replace("default-days: 2", "default-days: 1");
  assert.match(
    v(
      audit(t, {
        "package.json": ws({ name: "a" }),
        "go.mod": "module x\n",
        ".github/dependabot.yml": one,
      }),
      "update-bot-waiting-period",
    ).evidence,
    /shortest wait: go \(1 day\);/,
  );
});

test("update-bot-waiting-period: waiting periods from Renovate, pnpm, Yarn and uv", (t) => {
  const wait = (files) => {
    const f = audit(t, files);
    return [
      f["safe-passage"].dependency_updates.waiting_periods.map((p) => [
        p.tool,
        p.days,
      ]),
      v(f, "update-bot-waiting-period").status,
    ];
  };
  const pkg = { "package.json": ws({ name: "a" }) };
  const renovate = (o) => ({
    ...pkg,
    "renovate.json": ws({ extends: ["config:recommended"], ...o }),
  });
  assert.deepEqual(wait(renovate({ minimumReleaseAge: "7 days" })), [
    [["renovate", 7]],
    "Pass",
  ]);
  const none = audit(t, renovate({}));
  assert.equal(v(none, "update-bot-waiting-period").status, "Fail");
  assert.match(
    v(none, "update-bot-waiting-period").evidence,
    /shortest wait: node \(none\)/,
  );
  const two = {
    ...renovate({}),
    ".github/dependabot.yml": DEPENDABOT(
      "    cooldown:\n      default-days: 7\n",
    ),
  };
  assert.deepEqual(
    [
      v(audit(t, two), "update-bot-waiting-period").status,
      audit(t, two)["safe-passage"].dependency_updates.ecosystems.find(
        (e) => e.name === "node",
      ).waiting_days,
    ],
    ["Fail", null],
  );
  assert.equal(
    v(
      audit(t, { ...two, "pnpm-workspace.yaml": "minimumReleaseAge: 10080\n" }),
      "update-bot-waiting-period",
    ).status,
    "Pass",
  );
  assert.equal(
    v(
      audit(t, {
        ...renovate({ minimumReleaseAge: "2 days" }),
        ".github/dependabot.yml": DEPENDABOT(
          "    cooldown:\n      default-days: 7\n",
        ),
      }),
      "update-bot-waiting-period",
    ).status,
    "Fail",
  );
  assert.deepEqual(wait(renovate({ minimumReleaseAge: "3 days" })), [
    [["renovate", 3]],
    "Partial",
  ]);
  assert.deepEqual(wait(renovate({ stabilityDays: 2 })), [
    [["renovate", 2]],
    "Fail",
  ]);
  assert.deepEqual(
    wait(renovate({ extends: ["security:minimumReleaseAgeNpm"] })),
    [[["renovate", 3]], "Partial"],
  );
  assert.deepEqual(
    wait({
      ...pkg,
      "package.json": ws({
        name: "a",
        renovate: { minimumReleaseAge: "1 week" },
      }),
    }),
    [[["renovate", 7]], "Pass"],
  );
  const bot = { ".github/dependabot.yml": DEPENDABOT() };
  const db = ["dependabot", 3];
  assert.deepEqual(
    wait({
      ...pkg,
      ...bot,
      "pnpm-workspace.yaml": "packages: []\nminimumReleaseAge: 10080\n",
    }),
    [[db, ["pnpm", 7]], "Pass"],
  );
  assert.deepEqual(
    wait({
      ...pkg,
      ...bot,
      "pnpm-workspace.yaml": "minimumReleaseAge: 1440 # one day\n",
    }),
    [[db, ["pnpm", 1]], "Partial"],
  );
  assert.deepEqual(
    wait({ ...pkg, ...bot, ".yarnrc.yml": "npmMinimalAgeGate: 4320\n" }),
    [[db, ["yarn", 3]], "Partial"],
  );
  assert.deepEqual(
    wait({ ...pkg, ...bot, ".yarnrc.yml": 'npmMinimalAgeGate: "7d"\n' }),
    [[db, ["yarn", 7]], "Pass"],
  );
  const py = {
    "pyproject.toml":
      '[project]\nname = "a"\n\n[tool.uv]\nexclude-newer = "7 days"\n',
    ".github/dependabot.yml": DEPENDABOT("", "uv"),
  };
  assert.deepEqual(wait(py), [[db, ["uv", 7]], "Pass"]);
  assert.deepEqual(
    wait({ ...py, "pyproject.toml": '[tool.uv]\nexclude-newer = "PT168H"\n' }),
    [[db, ["uv", 7]], "Pass"],
  );
  assert.deepEqual(
    wait({
      ...py,
      "pyproject.toml": '[tool.uv]\nexclude-newer = "2020-01-01T00:00:00Z"\n',
    }),
    [[db, ["uv", null]], "Partial"],
  );
});

test("update-bot-waiting-period: Renovate enabledManagers narrows coverage", (t) => {
  const f = audit(t, {
    "package.json": ws({ name: "a" }),
    "go.mod": "module x\n",
    "renovate.json": ws({
      enabledManagers: ["npm", "github-actions"],
      minimumReleaseAge: "3 days",
    }),
  });
  const d = f["safe-passage"].dependency_updates;
  assert.deepEqual(d.bots[0].ecosystems, ["node"]);
  assert.deepEqual(d.bots[0].other_ecosystems, ["github-actions"]);
  assert.equal(v(f, "update-bot-waiting-period").status, "Partial");
});

const SHA = "8e5e7e5ab8b370d6c329ec480221332ada57f0ab";
const wf = ({
  perms = "permissions:\n  contents: read\n",
  on = "on: [push, pull_request]",
  steps = [],
} = {}) =>
  `name: ci\n${on}\n${perms}jobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n${steps.map((s) => `      - ${s}\n`).join("")}`;

test("least-privilege-workflows: Pass, Partial either way, Fail on both and N/A without workflows", (t) => {
  const st = (yml) =>
    v(
      audit(t, { ".github/workflows/ci.yml": yml }),
      "least-privilege-workflows",
    );
  assert.equal(
    st(
      wf({
        steps: ["uses: actions/checkout@v4", `uses: pnpm/action-setup@${SHA}`],
      }),
    ).status,
    "Pass",
  );
  const unpinned = st(wf({ steps: ["uses: pnpm/action-setup@v4"] }));
  assert.equal(unpinned.status, "Partial");
  assert.match(
    unpinned.evidence,
    /1\/1 third-party actions not SHA-pinned, e\.g\. \.github\/workflows\/ci\.yml:\d+ pnpm\/action-setup@v4/,
  );
  assert.equal(
    st(wf({ perms: "", steps: [`uses: pnpm/action-setup@${SHA}`] })).status,
    "Partial",
  );
  assert.equal(
    st(
      wf({
        perms: "permissions: write-all\n",
        steps: [`uses: pnpm/action-setup@${SHA}`],
      }),
    ).status,
    "Partial",
  );
  assert.equal(
    st(wf({ perms: "", steps: ["uses: pnpm/action-setup@v4"] })).status,
    "Fail",
  );
  assert.equal(
    v(audit(t, { "README.md": "# x\n" }), "least-privilege-workflows").status,
    "N/A",
  );
});

test("least-privilege-workflows: pull_request_target with a PR-head checkout Fails; without one it doesn't", (t) => {
  const on = "on:\n  pull_request_target:\n    types: [opened]";
  const head = [
    "uses: actions/checkout@v4\n        with:\n          ref: ${{ github.event.pull_request.head.sha }}",
  ];
  const risky = v(
    audit(t, { ".github/workflows/pr.yml": wf({ on, steps: head }) }),
    "least-privilege-workflows",
  );
  assert.equal(risky.status, "Fail");
  assert.match(
    risky.evidence,
    /pull_request_target checks out the PR head at \.github\/workflows\/pr\.yml:\d+/,
  );
  assert.equal(
    v(
      audit(t, {
        ".github/workflows/pr.yml": wf({
          on,
          steps: ["uses: actions/labeler@v5"],
        }),
      }),
      "least-privilege-workflows",
    ).status,
    "Pass",
  );
  assert.equal(
    v(
      audit(t, { ".github/workflows/pr.yml": wf({ steps: head }) }),
      "least-privilege-workflows",
    ).status,
    "Pass",
  );
});

test("agent-sandbox: an enforced Claude sandbox plus secret deny rules Pass; bypassPermissions drops credentials", (t) => {
  const settings = (o) => ({ ".claude/settings.json": ws(o) });
  const on = { enabled: true, failIfUnavailable: true };
  let f = audit(
    t,
    settings({
      sandbox: on,
      permissions: { deny: ["Read(./.env)", "Read(./**/*.pem)", "Bash(rm:*)"] },
    }),
  );
  assert.deepEqual(f["safe-passage"].sandbox.claude[0].secret_deny_rules, [
    "Read(./.env)",
    "Read(./**/*.pem)",
  ]);
  assert.equal(f["safe-passage"].sandbox.claude[0].fail_if_unavailable, true);
  assert.deepEqual(
    [v(f, "agent-sandbox").status, v(f, "agent-sandbox").confidence],
    ["Pass", "candidate"],
  );
  f = audit(
    t,
    settings({
      sandbox: { ...on, filesystem: { denyRead: ["~/.aws", "./.env"] } },
    }),
  );
  assert.deepEqual(f["safe-passage"].sandbox.claude[0].secret_deny_rules, [
    "~/.aws",
    "./.env",
  ]);
  assert.equal(v(f, "agent-sandbox").status, "Pass");
  f = audit(
    t,
    settings({
      sandbox: on,
      permissions: { defaultMode: "bypassPermissions", deny: ["Read(./.env)"] },
    }),
  );
  assert.equal(v(f, "agent-sandbox").status, "Partial");
  assert.match(
    v(f, "agent-sandbox").evidence,
    /missing: claude-code credentials\.$/,
  );
  f = audit(t, { "README.md": "# x\n" });
  assert.equal(v(f, "agent-sandbox").status, "Fail");
  assert.match(
    v(f, "agent-sandbox").remediation,
    /^Run agents in a sandbox or devcontainer/,
  );
});

test("agent-sandbox: a committed sandbox without failIfUnavailable is advisory, so Partial", (t) => {
  const f = audit(t, {
    ".claude/settings.json": ws({
      sandbox: { enabled: true, excludedCommands: ["docker compose *"] },
      permissions: { deny: ["Read(./.env)"] },
    }),
  });
  assert.deepEqual(f["safe-passage"].sandbox.claude[0].excluded_commands, [
    "docker compose *",
  ]);
  const r = v(f, "agent-sandbox");
  assert.equal(r.status, "Partial");
  assert.match(
    r.evidence,
    /sandbox true without failIfUnavailable, 1 secret deny rules; missing: claude-code sandbox \(advisory\)\/network \(advisory\)\.$/,
  );
  assert.match(
    r.remediation,
    /^A committed sandbox\.enabled is advisory.*failIfUnavailable to true; managed settings make it mandatory\.$/,
  );
  const codex = v(
    audit(
      t,
      { ".claude/settings.json": ws({ sandbox: { enabled: true } }) },
      { harnesses: "codex" },
    ),
    "agent-sandbox",
  );
  assert.equal(codex.status, "Fail");
  assert.match(codex.remediation, /^Run agents in a sandbox or devcontainer/);
});

test("agent-sandbox: doc lines alone are Partial, not Pass, and the fix asks for config", (t) => {
  const docs =
    "# Agents\n\n## Safety\n\nAgents run in a sandbox.\nEgress goes through an allowlist.\nCredentials stay out of the agent's reach; never read .env files.\n";
  const f = audit(t, { "AGENTS.md": docs });
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(f["safe-passage"].sandbox.docs).map(([k, hits]) => [
        k,
        hits.length > 0,
      ]),
    ),
    { sandbox: true, network: true, credentials: true },
  );
  const r = v(f, "agent-sandbox");
  assert.equal(r.status, "Partial");
  assert.match(
    r.evidence,
    /missing: claude-code sandbox \(docs only\)\/network \(docs only\)\.$/,
  );
  assert.match(
    r.remediation,
    /^Back the documented sandbox and egress approach with config/,
  );
});

test("agent-sandbox: docker tooling turns the fix toward excludedCommands or a devcontainer", (t) => {
  let f = audit(t, {
    "package.json": ws({
      name: "a",
      scripts: { sast: "docker run --rm semgrep/semgrep semgrep scan" },
    }),
    "deploy/Dockerfile.dev": "FROM node:20\n",
    ".devcontainer/Dockerfile": "FROM node:20\n",
  });
  assert.deepEqual(f["safe-passage"].sandbox.docker, [
    "package.json",
    "deploy/Dockerfile.dev",
  ]);
  assert.equal(v(f, "agent-sandbox").status, "Fail");
  assert.match(
    v(f, "agent-sandbox").remediation,
    /^The Claude sandbox can't run docker \(package\.json\): .*sandbox\.excludedCommands, or use a devcontainer with a firewall\.$/,
  );
  f = audit(t, {
    "package.json": ws({
      name: "a",
      scripts: { lint: "echo no docker needed" },
    }),
  });
  assert.deepEqual(f["safe-passage"].sandbox.docker, []);
  f = audit(t, { "compose.yaml": "services: {}\n" }, { harnesses: "codex" });
  assert.deepEqual(f["safe-passage"].sandbox.docker, ["compose.yaml"]);
  assert.match(
    v(f, "agent-sandbox").remediation,
    /^Run agents in a sandbox or devcontainer/,
  );
});

test("agent-sandbox: ARM's own outputs aren't sandbox or data-rule docs", (t) => {
  const todo =
    "- [ ] Agent sandbox boundaries: add a sandbox with an egress allowlist; redact PII from logs and use synthetic test data.\n";
  const f = audit(t, {
    "AGENTS.md":
      "# Agents\nSee docs/ai-native-remediation.md and docs/ai-native-audit.html.\n",
    "docs/ai-native-remediation.md": `# Remediation\n${todo}`,
    "docs/ai-native-audit.html": `<p>${todo}</p>\n`,
    "docs/ai-native-audit.json": JSON.stringify({
      checks: [{ remediation: todo }],
    }),
    "docs/ai-native-audit.deterministic.json": JSON.stringify({
      checks: [{ remediation: todo }],
    }),
  });
  const files = (hits) =>
    Object.values(hits)
      .flat()
      .map((h) => h.file);
  assert.deepEqual(files(f["safe-passage"].sandbox.docs), []);
  assert.deepEqual(
    files({ r: f["safe-passage"].sensitive_data.written_rules }),
    [],
  );
  assert.equal(f["safe-passage"].sensitive_data.apps.length, 0);
});

test("agent-sandbox: devcontainer firewall and written rules serve any harness; Codex and Gemini configs", (t) => {
  let f = audit(
    t,
    {
      ".devcontainer/devcontainer.json": ws({
        build: { dockerfile: "Dockerfile" },
        postStartCommand: "sudo /usr/local/bin/init-firewall.sh",
      }),
      ".devcontainer/init-firewall.sh":
        "#!/bin/bash\niptables -P OUTPUT DROP\n",
      "AGENTS.md":
        "# Agents\n\n## Safety\n\nProduction credentials stay out of the agent's reach; never read .env files.\n",
    },
    { harnesses: "cursor" },
  );
  assert.deepEqual(f["safe-passage"].sandbox.devcontainer.firewall, [
    ".devcontainer/init-firewall.sh",
  ]);
  assert.equal(v(f, "agent-sandbox").status, "Pass");
  f = audit(
    t,
    {
      ".codex/config.toml":
        'sandbox_mode = "workspace-write"\n\n[sandbox_workspace_write]\nnetwork_access = false\n',
    },
    { harnesses: "codex" },
  );
  assert.equal(v(f, "agent-sandbox").status, "Partial");
  assert.match(v(f, "agent-sandbox").evidence, /missing: codex credentials/);
  f = audit(
    t,
    { ".gemini/settings.json": ws({ tools: { sandbox: "docker" } }) },
    { harnesses: "gemini" },
  );
  assert.match(
    v(f, "agent-sandbox").evidence,
    /gemini sandbox docker.*missing: gemini network\/credentials/,
  );
  f = audit(
    t,
    { ".gemini/settings.json": ws({ tools: { sandbox: "docker" } }) },
    { harnesses: "claude-code" },
  );
  assert.equal(v(f, "agent-sandbox").status, "Fail");
});

const PRISMA = "model User {\n  id    Int    @id\n  email String @unique\n}\n";
const LOGGER =
  'import pino from "pino";\nexport const log = pino({ redact: ["user.email"] });\n';
const RULES =
  "# Agents\n\n## Data handling\n\nNever log PII; use synthetic users in tests.\n";

test("sensitive-data-care: N/A without personal data, Fail with none of the safeguards, Pass with all three", (t) => {
  assert.equal(
    v(audit(t, { "package.json": ws({ name: "a" }) }), "sensitive-data-care")
      .status,
    "N/A",
  );
  let f = audit(t, {
    "package.json": ws({ name: "a" }),
    "prisma/schema.prisma": PRISMA,
  });
  assert.deepEqual(f["safe-passage"].sensitive_data.apps[0].personal_data, [
    { path: "prisma/schema.prisma", line: 3, field: "email" },
  ]);
  assert.deepEqual(
    [
      v(f, "sensitive-data-care").status,
      v(f, "sensitive-data-care").confidence,
    ],
    ["Fail", "candidate"],
  );
  f = audit(t, {
    "package.json": ws({
      name: "a",
      devDependencies: { "@faker-js/faker": "^9.0.0" },
    }),
    "prisma/schema.prisma": PRISMA,
    "src/logger.js": LOGGER,
    "AGENTS.md": RULES,
  });
  assert.equal(v(f, "sensitive-data-care").status, "Pass");
  assert.match(
    v(f, "sensitive-data-care").evidence,
    /\.: redaction\+fake data\+rules; rules AGENTS\.md:3/,
  );
});

test("sensitive-data-care: rolls up per app, Partial when only some apps pass", (t) => {
  const f = audit(t, {
    "package.json": ws({
      name: "root",
      private: true,
      workspaces: ["packages/*"],
    }),
    "packages/api/package.json": ws({
      name: "api",
      devDependencies: { "@faker-js/faker": "^9.0.0" },
    }),
    "packages/api/src/models/user.ts":
      "export interface User { email: string }\n",
    "packages/api/src/log.ts": LOGGER,
    "packages/billing/package.json": ws({ name: "billing" }),
    "packages/billing/db/migrate/001_cards.rb":
      "create_table :cards do |t|\n  t.string :card_number\nend\n",
    "AGENTS.md": RULES,
  });
  const apps = Object.fromEntries(
    f["safe-passage"].sensitive_data.apps.map((a) => [a.dir, a]),
  );
  assert.equal(apps["packages/api"].redaction[0].tool, "pino redact");
  assert.equal(apps["packages/billing"].personal_data[0].field, "card_number");
  assert.equal(apps["packages/billing"].synthetic_data.length, 0);
  assert.equal(v(f, "sensitive-data-care").status, "Partial");
  assert.match(
    v(f, "sensitive-data-care").evidence,
    /2 apps with personal data/,
  );
});

test("sensitive-data-care: scores every project root, not just the 200 the inventory lists", (t) => {
  const files = {
    "package.json": ws({
      name: "root",
      private: true,
      workspaces: ["packages/*"],
    }),
  };
  for (let i = 0; i < 205; i++)
    files[`packages/p${String(i).padStart(3, "0")}/package.json`] = ws({
      name: `p${i}`,
    });
  files["packages/p204/prisma/schema.prisma"] = PRISMA;
  const f = audit(t, files);
  assert.equal(f.inventory.projects.list.length, 200);
  assert.equal(f["safe-passage"].sensitive_data.app_count, 206);
  assert.deepEqual(
    f["safe-passage"].sensitive_data.apps.map((a) => a.dir),
    ["packages/p204"],
  );
  assert.equal(v(f, "sensitive-data-care").status, "Fail");
});

test("the skill's own files are skipped when the audit starts in a subdirectory", () => {
  const f = gatherInProcess(join(REPO_ROOT, "ai-repo-readiness-audit"), []);
  const paths = [
    ...f["safe-passage"].secrets.managers.map((m) => m.path),
    ...f["safe-passage"].sensitive_data.apps.flatMap((a) =>
      [...a.redaction, ...a.personal_data].map((h) => h.path),
    ),
  ];
  assert.ok(
    !paths.some((p) => p.startsWith("ai-repo-readiness-audit/")),
    paths.join(", "),
  );
});

test("code-owners: invalid owner syntax or a pattern matching nothing turns Pass into Partial", (t) => {
  const files = { "src/a.ts": "x\n", "docs/b.md": "x\n" };
  let f = audit(t, {
    ...files,
    ".github/CODEOWNERS": "* @org/team\n/src/ @alice dev@example.com\n",
  });
  assert.deepEqual(f.code_review.ownership.invalid_lines, []);
  assert.equal(v(f, "code-owners").status, "Pass");
  f = audit(t, {
    ...files,
    ".github/CODEOWNERS":
      "* @org/team\n/legacy/ @alice\ndocs/ alice\n# comment\n",
  });
  assert.deepEqual(f.code_review.ownership.invalid_lines, [
    { line: 2, pattern: "/legacy/", reason: "matches no tracked file" },
    { line: 3, pattern: "docs/", reason: 'bad owner "alice"' },
  ]);
  assert.equal(v(f, "code-owners").status, "Partial");
  assert.match(
    v(f, "code-owners").evidence,
    /^2 invalid CODEOWNERS lines, e\.g\. \.github\/CODEOWNERS:2 matches no tracked file/,
  );
});

test("check code-owners: ownership coverage tiers", () => {
  const partial = verdictOf("code-owners", {
    "code_review.ownership": { ...OWNED, coverage_percent: 79.9 },
  });
  assert.equal(partial.status, "Partial");
  assert.match(
    partial.evidence,
    /coverage_percent: 79\.9 of 40 tracked files; unowned e\.g\. scripts\/a\.sh/,
  );
  const prow = {
    ...OWNED,
    file: null,
    owners_files: { count: 3, paths: ["OWNERS"] },
    coverage_percent: 50,
  };
  assert.match(
    verdictOf("code-owners", { "code_review.ownership": prow }).evidence,
    /^3 OWNERS files:/,
  );
});

test("sast: SAST on PR and blocking", () => {
  const src = (o) => ({
    source: "ci",
    path: ".github/workflows/sast.yml",
    tools: ["semgrep"],
    runs_on_pr: true,
    non_blocking: false,
    non_blocking_lines: [],
    ...o,
  });
  const sast = (...sources) => ({
    detected: true,
    tools: ["semgrep"],
    sources,
  });
  const nb = verdictFor(
    "sast",
    securityFacts({
      sast: sast(
        src({
          non_blocking: true,
          non_blocking_lines: [".github/workflows/sast.yml:14"],
        }),
      ),
    }),
  );
  assert.equal(nb.status, "Partial");
  assert.match(nb.evidence, /sast\.yml:14/);
  assert.equal(
    st("sast", securityFacts({ sast: sast(src({ runs_on_pr: false })) })),
    "Partial",
  );
  const pre = (runs) => ({
    source: "pre_commit",
    path: ".pre-commit-config.yaml",
    tools: ["bandit"],
    runs_on_pr: runs,
    non_blocking: false,
  });
  assert.equal(
    st("sast", securityFacts({ sast: sast(pre(false)) })),
    "Partial",
  );
  assert.equal(verdictFor("sast", securityFacts()).confidence, "final");
  assert.equal(st("sast", securityFacts()), "Fail");
});

test("dependency-audit: N/A when no ecosystem has an audit command", () => {
  assert.equal(
    st("dependency-audit", securityFacts({ ecos: [eco("zig", "compiler")] })),
    "N/A",
  );
  assert.equal(
    st(
      "dependency-audit",
      securityFacts({ ecos: [eco("zig", "compiler")], depAudit: true }),
    ),
    "Pass",
  );
  assert.equal(
    st(
      "dependency-audit",
      securityFacts({
        ecos: [eco("node", "optional", ["npm audit"])],
        sca: true,
      }),
    ),
    "Partial",
  );
  assert.equal(
    st(
      "dependency-audit",
      securityFacts({ ecos: [eco("node", "optional", ["npm audit"])] }),
    ),
    "Fail",
  );
});

test("CODEOWNERS with `*` passes code-owners", (t) => {
  const repo = makeRepo({
    files: {
      ".github/CODEOWNERS": "* @acme/core\n",
      "src/a.ts": "",
      "README.md": "# r\n",
    },
  });
  t.after(repo.cleanup);
  const out = gatherInProcess(repo.root);
  assert.deepEqual(
    [
      out.code_review.ownership.has_catch_all,
      out.code_review.ownership.coverage_percent,
      out.verdicts["code-owners"].status,
    ],
    [true, 100, "Pass"],
  );
});

test("partial CODEOWNERS is Partial and nested OWNERS files own their subtree", (t) => {
  const repo = makeRepo({
    files: {
      CODEOWNERS: "/docs/ @docs\n",
      "docs/a.md": "",
      "src/a.ts": "",
      "src/b.ts": "",
      "pkg/api/OWNERS": "approvers:\n  - bob\n",
      "pkg/api/x.go": "",
      "pkg/api/v1/y.go": "",
      "tools/run.sh": "",
      Makefile: "",
    },
  });
  t.after(repo.cleanup);
  const out = gatherInProcess(repo.root);
  const o = out.code_review.ownership;
  assert.equal(o.file, "CODEOWNERS");
  assert.deepEqual(o.owners_files, { count: 1, paths: ["pkg/api/OWNERS"] });
  assert.deepEqual(
    [o.owned_files, o.tracked_files, o.coverage_percent],
    [4, 9, 44.4],
  );
  assert.ok(!o.unowned_sample.includes("pkg/api/x.go"));
  assert.equal(out.verdicts["code-owners"].status, "Partial");
});

test("no CODEOWNERS fails 64; a pullapprove config is a Partial candidate", (t) => {
  const none = makeRepo({ files: { "README.md": "# r\n" } });
  t.after(none.cleanup);
  assert.equal(
    gatherInProcess(none.root).verdicts["code-owners"].status,
    "Fail",
  );
  const alt = makeRepo({ files: { ".pullapprove.yml": "version: 3\n" } });
  t.after(alt.cleanup);
  const v = gatherInProcess(alt.root).verdicts["code-owners"];
  assert.deepEqual([v.status, v.confidence], ["Partial", "candidate"]);
});

test("SAST job with continue-on-error is Partial; upload-sarif isn't SAST", (t) => {
  const repo = makeRepo({
    files: {
      ".github/workflows/sast.yml": [
        "on:",
        "  pull_request:",
        "jobs:",
        "  sast:",
        "    runs-on: ubuntu-latest",
        "    continue-on-error: true",
        "    steps:",
        "      - uses: actions/checkout@v4",
        "      - run: semgrep ci",
        "",
      ].join("\n"),
      ".github/workflows/zizmor.yml": [
        "on: [pull_request]",
        "jobs:",
        "  z:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - run: zizmor --format sarif . > z.sarif",
        "      - uses: github/codeql-action/upload-sarif@v3",
        "",
      ].join("\n"),
    },
  });
  t.after(repo.cleanup);
  const facts = gatherInProcess(repo.root);
  const sast = facts.security_gates.sast;
  assert.deepEqual(
    sast.sources.map((s) => [
      s.path,
      s.runs_on_pr,
      s.non_blocking,
      s.non_blocking_lines,
    ]),
    [
      [
        ".github/workflows/sast.yml",
        true,
        true,
        [".github/workflows/sast.yml:9"],
      ],
    ],
  );
  assert.equal(facts.verdicts["sast"].status, "Partial");
  assert.equal(facts.verdicts["sast"].confidence, "final");
});

test("SAST run through a task-runner recipe is judged on the recipe", (t) => {
  const workflow = (target) =>
    [
      "on:",
      "  pull_request:",
      "jobs:",
      "  sast:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - uses: actions/checkout@v4",
      `      - run: make ${target}`,
      "",
    ].join("\n");
  const repo = makeRepo({
    files: {
      Makefile:
        "sast:\n\tsemgrep ci || true\n\nsast-strict:\n\tsemgrep ci --error\n",
      ".github/workflows/sast.yml": workflow("sast"),
      ".github/workflows/strict.yml": workflow("sast-strict"),
    },
  });
  t.after(repo.cleanup);
  const facts = gatherInProcess(repo.root);
  const byPath = Object.fromEntries(
    facts.security_gates.sast.sources.map((s) => [s.path, s]),
  );
  assert.equal(byPath[".github/workflows/sast.yml"].non_blocking, true);
  assert.deepEqual(byPath[".github/workflows/sast.yml"].non_blocking_lines, [
    ".github/workflows/sast.yml:8",
  ]);
  assert.equal(byPath[".github/workflows/strict.yml"].non_blocking, false);
  assert.equal(facts.verdicts["sast"].status, "Pass");
});

const APP_PKG = JSON.stringify({
  name: "app",
  dependencies: { express: "4.19.0" },
});
const LIB_PKG = JSON.stringify({
  name: "lib",
  version: "1.0.0",
  main: "index.js",
});
const zapWorkflow = ({
  on = ["on:", "  pull_request:"],
  step = [
    "      - uses: zaproxy/action-baseline@v0.14.0",
    "        with:",
    "          target: http://localhost:3000",
    "          fail_action: true",
  ],
  job = [],
} = {}) =>
  [
    ...on,
    "jobs:",
    "  dast:",
    "    runs-on: ubuntu-latest",
    ...job,
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - run: docker compose up -d",
    ...step,
    "",
  ].join("\n");

test("dast: N/A (candidate) for a library with no DAST tool", (t) => {
  const f = audit(t, {
    "package.json": LIB_PKG,
    "index.js": "module.exports = 1;\n",
  });
  assert.equal(f["safe-passage"].dast_targets.app_count, 0);
  assert.equal(v(f, "dast").status, "N/A");
  assert.equal(v(f, "dast").confidence, "candidate");
});

test("dast: Fail for an app with no DAST tool", (t) => {
  const f = audit(t, {
    "package.json": APP_PKG,
    "server.js": "require('express')().listen(3000);\n",
  });
  assert.deepEqual(f["safe-passage"].dast_targets.apps, [
    { dir: ".", frameworks: ["express"] },
  ]);
  assert.equal(v(f, "dast").status, "Fail");
  assert.equal(v(f, "dast").confidence, "final");
  assert.match(v(f, "dast").remediation, /ZAP baseline/);
});

test("dast: Pass when a blocking ZAP scan runs on pull requests", (t) => {
  const f = audit(t, {
    "package.json": APP_PKG,
    ".github/workflows/dast.yml": zapWorkflow(),
  });
  assert.deepEqual(f.security_gates.dast.tools, ["zaproxy/action-baseline"]);
  assert.equal(v(f, "dast").status, "Pass", v(f, "dast").evidence);
  assert.equal(v(f, "dast").confidence, "final");
});

test("dast: Partial when the ZAP action has no fail_action: true", (t) => {
  const step = [
    "      - uses: zaproxy/action-baseline@v0.14.0",
    "        with:",
    "          target: http://localhost:3000",
  ];
  const f = audit(t, {
    "package.json": APP_PKG,
    ".github/workflows/dast.yml": zapWorkflow({ step }),
  });
  assert.equal(f.security_gates.dast.sources[0].non_blocking, true);
  assert.equal(v(f, "dast").status, "Partial");
  assert.match(v(f, "dast").evidence, /dast\.yml:\d+/);
  assert.match(v(f, "dast").remediation, /fail_action: true/);
});

test("dast: Partial when the scan is allowed to fail", (t) => {
  const f = audit(t, {
    "package.json": APP_PKG,
    ".github/workflows/dast.yml": zapWorkflow({
      job: ["    continue-on-error: true"],
    }),
  });
  assert.equal(v(f, "dast").status, "Partial");
});

test("dast: Partial when the scan runs only on a schedule", (t) => {
  const f = audit(t, {
    "package.json": APP_PKG,
    ".github/workflows/dast.yml": zapWorkflow({
      on: ["on:", "  schedule:", "    - cron: '0 3 * * *'"],
    }),
  });
  assert.equal(f.security_gates.dast.sources[0].runs_on_pr, false);
  assert.equal(v(f, "dast").status, "Partial");
  assert.match(v(f, "dast").remediation, /pull_request/);
});

test("dast: a ZAP CLI scan blocks by its exit code; a DAST tool without a detected app is still scored", (t) => {
  const step = [
    "      - run: docker run --network host ghcr.io/zaproxy/zaproxy:stable zap-baseline.py -t http://localhost:8080",
  ];
  const f = audit(t, {
    Makefile: "all:\n\techo hi\n",
    ".github/workflows/dast.yml": zapWorkflow({ step }),
  });
  assert.equal(f["safe-passage"].dast_targets.app_count, 0);
  assert.equal(v(f, "dast").status, "Pass", v(f, "dast").evidence);
});

test("dast: GitLab's DAST template on a push pipeline gates merge requests", (t) => {
  const f = audit(t, {
    "package.json": APP_PKG,
    ".gitlab-ci.yml":
      "include:\n  - template: DAST.gitlab-ci.yml\nstages: [dast]\ndast:\n  variables:\n    DAST_WEBSITE: http://app:3000\n",
  });
  assert.ok(f.security_gates.dast.detected);
  assert.equal(v(f, "dast").status, "Pass", v(f, "dast").evidence);
});
