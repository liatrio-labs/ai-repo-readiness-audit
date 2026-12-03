import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  AUDIT,
  REPO_ROOT,
  lib,
  makeRepo,
  gatherInProcess,
} from "./helpers.mjs";

const { parseRemoteUses, REMOTE_LIMITS } = await lib(
  "detectors/remote-workflows",
);
const { REMOTE_CI_CHECKS } = await lib("verdicts");
const { clip } = await lib("verdicts/helpers");

const skip =
  process.platform === "win32" ? "fake CLIs are POSIX scripts" : false;

const SHARED = "acme/shared/.github/workflows";
const CALLER = (uses) =>
  `on: [pull_request]\njobs:\n  security:\n    uses: ${uses}\n`;
const CODEQL =
  "on: workflow_call\njobs:\n  analyze:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: github/codeql-action/init@v3\n      - uses: github/codeql-action/analyze@v3\n";
const BASE = {
  "package.json": '{"name":"x"}',
  "package-lock.json": "{}",
  "src/a.js": "export const a = 1;\n",
};

function clones(t, files) {
  const dir = mkdtempSync(join(tmpdir(), "ai-readiness-clones-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

function audit(t, files, args = []) {
  const repo = makeRepo({ files: { ...BASE, ...files } });
  t.after(repo.cleanup);
  return gatherInProcess(repo.root, [
    "--harnesses",
    "claude-code",
    "--monorepo",
    "no",
    ...args,
  ]);
}
const remote = (facts) => facts.guardrails.ci_workflows.remote_workflows;
const sastSources = (facts) =>
  facts.security_gates.sast.sources.map((s) => s.path);

test("a remote reusable workflow call parses only when every part is safe", () => {
  assert.deepEqual(parseRemoteUses(`${SHARED}/sast.yml@v1`), {
    uses: `${SHARED}/sast.yml@v1`,
    owner: "acme",
    repo: "shared",
    path: ".github/workflows/sast.yml",
    ref: "v1",
    key: "acme/shared/.github/workflows/sast.yml@v1",
  });
  assert.equal(
    parseRemoteUses(
      `${SHARED}/sast.yml@0123456789abcdef0123456789abcdef01234567`,
    ).ref.length,
    40,
  );
  assert.equal(
    parseRemoteUses("Acme-Org/shared.repo/.github/workflows/ci.yaml@release/v2")
      .ref,
    "release/v2",
  );
  for (const v of [
    "actions/checkout@v4",
    "github/codeql-action/analyze@v3",
    "./.github/workflows/x.yml",
    "docker://alpine:3",
  ]) {
    assert.equal(parseRemoteUses(v), null, v);
  }
  for (const v of [
    `${SHARED}/sast.yml`,
    `${SHARED}/sast.yml@`,
    `${SHARED}/sast.yml@\${{inputs.ref}}`,
    `-oops/shared/.github/workflows/sast.yml@v1`,
    `acme/../.github/workflows/sast.yml@v1`,
    `acme/shared/.github/workflows/../../etc/passwd.yml@v1`,
    `acme/shared/.github/workflows/sub/x.yml@v1`,
    `acme/shared/.github/workflows/sast.yml@--output=x`,
    `acme/shared/.github/workflows/sast.yml@v1..v2`,
    `acme/shared/.github/workflows/sast.yml@$(touch\${IFS}pwned)`,
    `acme/shared/.github/workflows/sast.yml@main;id`,
  ]) {
    const r = parseRemoteUses(v);
    assert.ok(r?.invalid, v);
    assert.equal(r.key, undefined, v);
  }
});

test("a remote callee read from local clones credits its SAST, SCA and nested calls to the caller", (t) => {
  const dir = clones(t, {
    "acme/shared/.github/workflows/security.yml":
      "on: workflow_call\njobs:\n  sast:\n    uses: ./.github/workflows/codeql.yml\n  deps:\n    uses: acme/deps/.github/workflows/sca.yml@main\n",
    "acme/shared/.github/workflows/codeql.yml": CODEQL,
    "deps/.github/workflows/sca.yml":
      "on: workflow_call\njobs:\n  scan:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: snyk/actions/node@master\n",
  });
  const facts = audit(
    t,
    { ".github/workflows/ci.yml": CALLER(`${SHARED}/security.yml@v1`) },
    ["--remote-workflows", dir],
  );
  const rw = remote(facts);
  assert.deepEqual(rw.sources, ["dir"]);
  assert.deepEqual(rw.read.map((r) => r.uses).sort(), [
    "acme/deps/.github/workflows/sca.yml@main",
    `${SHARED}/codeql.yml@v1`,
    `${SHARED}/security.yml@v1`,
  ]);
  assert.ok(
    rw.read.every(
      (r) =>
        r.source === "dir" && r.callers.includes(".github/workflows/ci.yml"),
    ),
  );
  assert.deepEqual(rw.unread, []);
  assert.ok(sastSources(facts).includes(".github/workflows/ci.yml"));
  assert.equal(
    facts.verdicts.sast.status,
    "Pass",
    facts.verdicts.sast.evidence,
  );
  assert.ok(
    facts.security_gates.sca.detected,
    JSON.stringify(facts.security_gates.sca),
  );
});

test("without the callee, the same caller's sast Fail is an Incomplete candidate, and Pass once it's read", (t) => {
  const caller = {
    ".github/workflows/ci.yml": CALLER(`${SHARED}/sast.yml@v1`),
    "tsconfig.json": "{}\n",
    "src/b.ts": "export const b = 1;\n",
  };
  const unread = audit(t, caller, ["--secret-scanning", "no"]);
  assert.equal(unread.verdicts.sast.status, "Fail");
  assert.equal(unread.verdicts.sast.confidence, "candidate");
  assert.match(
    unread.verdicts.sast.evidence,
    /^Incomplete: 1 remote reusable workflow not read \(not fetched\)\. /,
  );
  assert.ok(
    unread.verdicts.sast.inputs.includes(
      "guardrails.ci_workflows.remote_workflows.unread",
    ),
  );
  assert.deepEqual(remote(unread).sources, []);
  assert.deepEqual(remote(unread).unread, [
    {
      uses: `${SHARED}/sast.yml@v1`,
      status: "not-fetched",
      reason:
        "remote workflows are read only with --online or --remote-workflows <dir>",
      callers: [".github/workflows/ci.yml"],
    },
  ]);
  for (const id of [
    "pre-commit-unit-tests",
    "pre-commit-type-check",
    "secrets-scanning",
  ]) {
    const v = unread.verdicts[id];
    assert.equal(v.status, "Fail", `${id}: ${v.evidence}`);
    assert.equal(v.confidence, "candidate", id);
    assert.match(v.evidence, /^Incomplete: /, id);
  }

  const dir = clones(t, { "acme/shared/.github/workflows/sast.yml": CODEQL });
  const read = audit(t, caller, [
    "--secret-scanning",
    "no",
    "--remote-workflows",
    dir,
  ]);
  assert.equal(read.verdicts.sast.status, "Pass", read.verdicts.sast.evidence);
  assert.equal(read.verdicts.sast.confidence, "final");
  assert.deepEqual(remote(read).unread, []);
  for (const id of [
    "pre-commit-unit-tests",
    "pre-commit-type-check",
    "secrets-scanning",
  ]) {
    assert.equal(read.verdicts[id].confidence, "final", id);
    assert.ok(!read.verdicts[id].evidence.startsWith("Incomplete"), id);
  }
});

test("each CI check's Fail or Partial that more CI could raise is an Incomplete candidate while a remote workflow is unread", (t) => {
  const hook = (id, entry) =>
    `      - id: ${id}\n        name: ${id}\n        entry: ${entry}\n        language: system\n`;
  const files = {
    ".pre-commit-config.yaml": `repos:\n  - repo: local\n    hooks:\n${hook("eslint", "npx eslint .")}${hook("test", "npm test")}`,
    "test/a.test.js": "test('a', () => {});\n",
  };
  const job =
    "on: [pull_request]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n";
  const withRemote = audit(t, {
    ...files,
    ".github/workflows/ci.yml": `${job}  shared:\n    uses: ${SHARED}/all.yml@v1\n`,
  });
  const without = audit(t, { ...files, ".github/workflows/ci.yml": job });
  const demoted = [];
  for (const id of Object.keys(REMOTE_CI_CHECKS)) {
    const v = withRemote.verdicts[id];
    const base = without.verdicts[id];
    if (!v || !base) continue;
    assert.equal(v.status, base.status, id);
    assert.ok(!base.evidence.startsWith("Incomplete"), id);
    if (v.evidence.startsWith("Incomplete")) {
      assert.ok(["Fail", "Partial"].includes(v.status), id);
      assert.equal(v.confidence, "candidate", id);
      assert.equal(
        v.evidence,
        clip(
          `Incomplete: 1 remote reusable workflow not read (not fetched). ${base.evidence}`,
        ),
        id,
      );
      demoted.push(id);
    } else {
      assert.equal(v.evidence, base.evidence, id);
      assert.equal(v.confidence, base.confidence, id);
    }
  }
  for (const id of [
    "sast",
    "sca",
    "pre-commit-in-ci",
    "loop-speed-tracked",
    "coverage-floor",
  ])
    assert.ok(demoted.includes(id), `${id}: ${demoted.join(", ")}`);
  assert.equal(withRemote.verdicts["pre-commit-in-ci"].status, "Partial");
  assert.equal(withRemote.verdicts.sast.status, "Fail");
  assert.equal(without.verdicts.sast.confidence, "final");
  assert.equal(
    withRemote.verdicts["ignore-rules"].evidence,
    without.verdicts["ignore-rules"].evidence,
  );
});

test("a Partial more CI can't raise stays final beside an unread remote workflow", (t) => {
  const facts = audit(t, {
    ".github/workflows/ci.yml": `on: [pull_request]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n      - run: npx tsc --noEmit\n  shared:\n    uses: ${SHARED}/all.yml@v1\n`,
    "tsconfig.json": "{}\n",
    "src/b.ts": "export const b = 1;\n",
    "test/a.test.js": "test('a', () => {});\n",
  });
  assert.equal(remote(facts).unread.length, 1);
  for (const id of [
    "pre-commit-unit-tests",
    "pre-commit-type-check",
    "pre-commit-in-ci",
  ]) {
    const v = facts.verdicts[id];
    assert.equal(v.status, "Partial", `${id}: ${v.evidence}`);
    assert.equal(v.confidence, "final", id);
    assert.ok(!v.evidence.startsWith("Incomplete"), id);
  }
});

test("the script-only report leaves an Incomplete sast unscored, and passes --remote-workflows through", (t) => {
  const repo = makeRepo({
    files: {
      ...BASE,
      ".github/workflows/ci.yml": CALLER(`${SHARED}/sast.yml@v1`),
    },
  });
  t.after(repo.cleanup);
  const dir = clones(t, { "acme/shared/.github/workflows/sast.yml": CODEQL });
  const report = (...args) => {
    const out = join(dir, "out.json");
    execFileSync(
      process.execPath,
      [
        join(
          REPO_ROOT,
          "ai-repo-readiness-audit/scripts/deterministic-report.mjs",
        ),
        "--out",
        out,
        ...args,
      ],
      {
        cwd: repo.root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, AI_READINESS_UNATTENDED: "0" },
      },
    );
    return JSON.parse(readFileSync(out, "utf8"));
  };
  const unread = report();
  assert.equal(
    unread.not_evaluated.find((n) => n.id === "sast")?.reason,
    "candidate",
  );
  const read = report("--remote-workflows", dir);
  assert.ok(!read.not_evaluated.some((n) => n.id === "sast"));
  assert.equal(read.checks.find((c) => c.id === "sast").status, "Pass");
});

test("a uses: with an expression is recorded as unread, even with spaces in it", (t) => {
  const facts = audit(t, {
    ".github/workflows/ci.yml": CALLER(
      "${{ github.repository_owner }}/shared/.github/workflows/sast.yml@main",
    ),
  });
  assert.deepEqual(
    remote(facts).unread.map((u) => [u.uses, u.status, u.reason]),
    [
      [
        "${{ github.repository_owner }}/shared/.github/workflows/sast.yml@main",
        "invalid",
        "it uses an expression",
      ],
    ],
  );
  assert.equal(facts.verdicts.sast.confidence, "candidate");
  assert.match(
    facts.verdicts.sast.evidence,
    /^Incomplete: 1 remote reusable workflow not read \(unsafe ref\)\. /,
  );
});

test("a remote workflow's ./ call names its own repo, so a same-named local workflow doesn't take the caller's triggers", (t) => {
  const dir = clones(t, {
    "acme/shared/.github/workflows/wrap.yml":
      "on: workflow_call\njobs:\n  health:\n    uses: ./.github/workflows/health.yml\n",
    "acme/shared/.github/workflows/health.yml":
      "on: workflow_call\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo shared\n",
  });
  const facts = audit(
    t,
    {
      ".github/workflows/ci.yml": CALLER(`${SHARED}/wrap.yml@v1`),
      ".github/workflows/health.yml":
        "on: workflow_call\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npx knip\n",
    },
    ["--remote-workflows", dir],
  );
  assert.deepEqual(
    remote(facts)
      .read.map((r) => r.uses)
      .sort(),
    [`${SHARED}/health.yml@v1`, `${SHARED}/wrap.yml@v1`],
  );
  const knip = facts.momentum.code_health.analyzers.find(
    (a) => a.name === "knip" && a.path === ".github/workflows/health.yml",
  );
  assert.equal(
    knip?.on_pr,
    false,
    JSON.stringify(facts.momentum.code_health.analyzers),
  );
});

test("a remote SAST job that may fail is non-blocking, cited at the remote workflow", (t) => {
  const dir = clones(t, {
    "acme/shared/.github/workflows/sast.yml": CODEQL.replace(
      "runs-on: ubuntu-latest\n",
      "runs-on: ubuntu-latest\n    continue-on-error: true\n",
    ),
  });
  const facts = audit(
    t,
    { ".github/workflows/ci.yml": CALLER(`${SHARED}/sast.yml@v1`) },
    ["--remote-workflows", dir],
  );
  const caller = facts.security_gates.sast.sources.find(
    (s) => s.path === ".github/workflows/ci.yml",
  );
  assert.equal(caller.non_blocking, true);
  assert.ok(
    caller.non_blocking_lines.every((l) =>
      l.startsWith(`${SHARED}/sast.yml@v1:`),
    ),
    caller.non_blocking_lines.join(),
  );
  assert.notEqual(facts.verdicts.sast.status, "Pass");
});

test("a callee missing from the clones folder, or linked outside it, is unread", (t) => {
  const outside = mkdtempSync(join(tmpdir(), "ai-readiness-outside-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(join(outside, "secret.yml"), CODEQL);
  const dir = clones(t, {});
  mkdirSync(join(dir, "acme/shared/.github/workflows"), { recursive: true });
  symlinkSync(
    join(outside, "secret.yml"),
    join(dir, "acme/shared/.github/workflows/sast.yml"),
  );
  const facts = audit(
    t,
    {
      ".github/workflows/ci.yml": `on: [pull_request]\njobs:\n  a:\n    uses: ${SHARED}/sast.yml@v1\n  b:\n    uses: ${SHARED}/gone.yml@v1\n`,
    },
    ["--remote-workflows", dir],
  );
  const rw = remote(facts);
  assert.deepEqual(rw.read, []);
  assert.deepEqual(rw.unread.map((u) => [u.uses, u.status, u.reason]).sort(), [
    [
      `${SHARED}/gone.yml@v1`,
      "unreachable",
      "not in the --remote-workflows folder",
    ],
    [
      `${SHARED}/sast.yml@v1`,
      "unreachable",
      "not in the --remote-workflows folder",
    ],
  ]);
  assert.equal(facts.verdicts.sast.confidence, "candidate");
  assert.match(
    facts.verdicts.sast.evidence,
    /^Incomplete: 2 remote reusable workflows not read \(unreachable\)\. /,
  );
});

test("remote reading is bounded by nesting depth and file size", (t) => {
  const chain = {};
  const depth = REMOTE_LIMITS.depth + 1;
  for (let i = 1; i <= depth; i++) {
    chain[`acme/shared/.github/workflows/l${i}.yml`] =
      i < depth
        ? `on: workflow_call\njobs:\n  next:\n    uses: ./.github/workflows/l${i + 1}.yml\n`
        : CODEQL;
  }
  chain["acme/shared/.github/workflows/big.yml"] =
    `on: workflow_call\n#${"x".repeat(REMOTE_LIMITS.bytes)}\n`;
  const dir = clones(t, chain);
  const facts = audit(
    t,
    {
      ".github/workflows/ci.yml":
        CALLER(`${SHARED}/l1.yml@v1`) +
        `  big:\n    uses: ${SHARED}/big.yml@v1\n`,
    },
    ["--remote-workflows", dir],
  );
  const rw = remote(facts);
  assert.deepEqual(rw.limits, REMOTE_LIMITS);
  assert.deepEqual(
    rw.read.map((r) => r.uses).sort(),
    Array.from({ length: depth - 1 }, (_, i) => `${SHARED}/l${i + 1}.yml@v1`),
  );
  assert.deepEqual(rw.unread.map((u) => [u.uses, u.status, u.reason]).sort(), [
    [
      `${SHARED}/big.yml@v1`,
      "limit",
      `larger than ${REMOTE_LIMITS.bytes / 1024} KiB`,
    ],
    [
      `${SHARED}/l${depth}.yml@v1`,
      "limit",
      `nested more than ${REMOTE_LIMITS.depth} remote calls deep`,
    ],
  ]);
  assert.ok(!sastSources(facts).includes(".github/workflows/ci.yml"));
  assert.match(
    facts.verdicts.sast.evidence,
    /^Incomplete: 2 remote reusable workflows not read \(over a limit\)\. /,
  );
});

test("remote reading is bounded by files per run", (t) => {
  const many = Array.from(
    { length: REMOTE_LIMITS.files + 2 },
    (_, i) => `m${i}`,
  );
  const dir = clones(
    t,
    Object.fromEntries(
      many.map((n) => [
        `acme/shared/.github/workflows/${n}.yml`,
        "on: workflow_call\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n",
      ]),
    ),
  );
  const facts = audit(
    t,
    {
      ".github/workflows/ci.yml": `on: [pull_request]\njobs:\n${many.map((n) => `  ${n}:\n    uses: ${SHARED}/${n}.yml@v1\n`).join("")}`,
    },
    ["--remote-workflows", dir],
  );
  const rw = remote(facts);
  assert.equal(rw.read.length, REMOTE_LIMITS.files);
  assert.deepEqual(
    rw.unread.map((u) => [u.status, u.reason]),
    Array(2).fill([
      "limit",
      `over the ${REMOTE_LIMITS.files}-file limit for one run`,
    ]),
  );
});

const FAKE = `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2).join(" ");
fs.appendFileSync(process.env.FAKE_LOG, args + "\\n");
const r = JSON.parse(fs.readFileSync(process.env.FAKE_RESPONSES, "utf8"))[args] ?? { code: 1, stderr: "gh: Not Found (HTTP 404)" };
if (r.stdout) process.stdout.write(typeof r.stdout === "string" ? r.stdout : JSON.stringify(r.stdout));
if (r.stderr) process.stderr.write(r.stderr + "\\n");
process.exit(r.code ?? 0);
`;
const file = (text) => ({
  code: 0,
  stdout: {
    type: "file",
    encoding: "base64",
    size: Buffer.byteLength(text),
    content: Buffer.from(text).toString("base64"),
  },
});

function onlineAudit(
  t,
  files,
  responses,
  { remoteUrl = "https://github.com/acme/widget.git", online = true } = {},
) {
  const repo = makeRepo({ files: { ...BASE, ...files }, remote: remoteUrl });
  const bin = mkdtempSync(join(tmpdir(), "ai-readiness-bin-"));
  t.after(() => {
    repo.cleanup();
    rmSync(bin, { recursive: true, force: true });
  });
  for (const tool of ["git", "node"])
    symlinkSync(
      execFileSync("which", [tool], { encoding: "utf8" }).trim(),
      join(bin, tool),
    );
  writeFileSync(join(bin, "gh"), FAKE);
  chmodSync(join(bin, "gh"), 0o755);
  writeFileSync(join(bin, "responses.json"), JSON.stringify(responses));
  writeFileSync(join(bin, "calls.log"), "");
  const env = {
    ...process.env,
    PATH: bin,
    FAKE_LOG: join(bin, "calls.log"),
    FAKE_RESPONSES: join(bin, "responses.json"),
  };
  const out = execFileSync(
    process.execPath,
    [AUDIT, ...(online ? ["--online"] : [])],
    { cwd: repo.root, encoding: "utf8", env },
  );
  return {
    facts: JSON.parse(out),
    calls: readFileSync(join(bin, "calls.log"), "utf8")
      .split("\n")
      .filter(Boolean),
    root: repo.root,
    bin,
  };
}
const contents = (path, ref, host = null) =>
  `api ${host ? `--hostname ${host} ` : ""}repos/acme/shared/contents/.github/workflows/${path}?ref=${encodeURIComponent(ref)}`;

test(
  "--online reads a mocked remote callee through gh api, once a run, and credits its CodeQL to each caller",
  { skip },
  (t) => {
    const { facts, calls } = onlineAudit(
      t,
      {
        ".github/workflows/ci.yml": CALLER(`${SHARED}/sast.yml@release/v1`),
        ".github/workflows/nightly.yml": `on: [schedule]\njobs:\n  scan:\n    uses: ${SHARED}/sast.yml@release/v1\n`,
      },
      {
        [contents("sast.yml", "release/v1")]: file(CODEQL),
      },
    );
    assert.deepEqual(
      calls.filter((c) => c.includes("/contents/")),
      [contents("sast.yml", "release/v1")],
    );
    assert.deepEqual(remote(facts).sources, ["online"]);
    assert.deepEqual(remote(facts).read, [
      {
        uses: `${SHARED}/sast.yml@release/v1`,
        source: "online",
        callers: [".github/workflows/ci.yml", ".github/workflows/nightly.yml"],
      },
    ]);
    assert.deepEqual(sastSources(facts).sort(), [
      ".github/workflows/ci.yml",
      ".github/workflows/nightly.yml",
    ]);
    assert.equal(
      facts.verdicts.sast.status,
      "Pass",
      facts.verdicts.sast.evidence,
    );
    assert.equal(facts.verdicts.sast.confidence, "final");
  },
);

test(
  "--online asks a GitHub Enterprise host for its own remote workflows",
  { skip },
  (t) => {
    const host = "github.example.com";
    const { facts, calls } = onlineAudit(
      t,
      { ".github/workflows/ci.yml": CALLER(`${SHARED}/sast.yml@v1`) },
      {
        [contents("sast.yml", "v1", host)]: file(CODEQL),
      },
      { remoteUrl: `https://${host}/acme/widget.git` },
    );
    assert.ok(
      calls.includes(contents("sast.yml", "v1", host)),
      calls.join("\n"),
    );
    assert.equal(
      facts.verdicts.sast.status,
      "Pass",
      facts.verdicts.sast.evidence,
    );
  },
);

test(
  "--online asks a GitHub Enterprise Cloud (*.ghe.com) host for its own remote workflows, never github.com",
  { skip },
  (t) => {
    const host = "acme.ghe.com";
    const { facts, calls } = onlineAudit(
      t,
      { ".github/workflows/ci.yml": CALLER(`${SHARED}/sast.yml@v1`) },
      {
        [contents("sast.yml", "v1", host)]: file(CODEQL),
      },
      { remoteUrl: `https://${host}/acme/widget.git` },
    );
    assert.deepEqual(
      calls.filter((c) => c.includes("/contents/")),
      [contents("sast.yml", "v1", host)],
    );
    assert.equal(
      facts.verdicts.sast.status,
      "Pass",
      facts.verdicts.sast.evidence,
    );
  },
);

test(
  "an unreachable remote callee under --online is Incomplete evidence, not a final no-SAST Fail",
  { skip },
  (t) => {
    const { facts, calls } = onlineAudit(
      t,
      {
        ".github/workflows/ci.yml": CALLER(`${SHARED}/sast.yml@v1`),
        ".github/workflows/nightly.yml": `on: [schedule]\njobs:\n  scan:\n    uses: ${SHARED}/sast.yml@v1\n`,
      },
      {},
    );
    assert.equal(calls.filter((c) => c.includes("/contents/")).length, 1);
    const [u] = remote(facts).unread;
    assert.equal(u.status, "unreachable");
    assert.match(u.reason, /HTTP 404/);
    assert.equal(facts.verdicts.sast.status, "Fail");
    assert.equal(facts.verdicts.sast.confidence, "candidate");
    assert.match(
      facts.verdicts.sast.evidence,
      /^Incomplete: 1 remote reusable workflow not read \(unreachable\)\. /,
    );
  },
);

test(
  "without --online, gh is never asked for a remote workflow",
  { skip },
  (t) => {
    const { facts, calls } = onlineAudit(
      t,
      { ".github/workflows/ci.yml": CALLER(`${SHARED}/sast.yml@v1`) },
      { [contents("sast.yml", "v1")]: file(CODEQL) },
      { online: false },
    );
    assert.deepEqual(calls, []);
    assert.equal(remote(facts).unread[0].status, "not-fetched");
  },
);

test("hostile remote uses values never reach gh or a shell", { skip }, (t) => {
  const hostile = [
    "acme/shared/.github/workflows/x.yml@$(touch pwned1)",
    "acme/shared/.github/workflows/x.yml@`touch pwned2`",
    "acme/shared/.github/workflows/x.yml@--hostname=evil.example",
    "-R/shared/.github/workflows/x.yml@v1",
    "acme/shared/.github/workflows/x.yml@v1;touch${IFS}pwned3",
  ];
  const { facts, calls, root, bin } = onlineAudit(
    t,
    {
      ".github/workflows/ci.yml": `on: [pull_request]\njobs:\n${hostile.map((u, i) => `  j${i}:\n    uses: '${u}'\n`).join("")}`,
    },
    {},
  );
  assert.deepEqual(
    calls.filter((c) => c.includes("/contents/")),
    [],
  );
  for (const d of [root, bin])
    assert.deepEqual(
      readdirSync(d, { recursive: true }).filter((p) => /(^|\/)pwned/.test(p)),
      [],
    );
  assert.ok(
    remote(facts).unread.length >= 4,
    JSON.stringify(remote(facts).unread),
  );
  assert.ok(remote(facts).unread.every((u) => u.status === "invalid"));
  assert.ok(!existsSync(join(root, "pwned1")));
});
