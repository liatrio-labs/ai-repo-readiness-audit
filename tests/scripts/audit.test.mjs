import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import {
  AUDIT,
  DEFAULT_COMMIT_DATE,
  REPO_ROOT,
  makeRepo,
  runAudit,
} from "./helpers.mjs";

test("emits facts JSON for a minimal repo", (t) => {
  const repo = makeRepo({
    files: { "AGENTS.md": "# Agents\n" },
    symlinks: { "CLAUDE.md": "AGENTS.md" },
  });
  t.after(repo.cleanup);
  const facts = runAudit(repo.root);
  assert.equal(facts.git_repo, true);
  assert.equal(facts.schema_version, 30);
  assert.equal(facts.agents_md.exists, true);
  assert.equal(facts.claude_md.is_symlink, true);
  assert.equal(facts.claude_md.matches_agents_md, true);
});

test("exits 2 outside a git repository", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ai-readiness-nogit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.throws(
    () =>
      execFileSync(process.execPath, [AUDIT], {
        cwd: dir,
        stdio: "pipe",
        env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() },
      }),
    (err) => err.status === 2,
  );
});

const PHASE_KEYS = [
  "foundations",
  "wayfinding",
  "tight-loops",
  "safe-passage",
  "handoff",
  "momentum",
];

function cliRepo(t) {
  const repo = makeRepo({
    files: { "AGENTS.md": "# Agents\n", "src/app/main.js": "export {};\n" },
  });
  t.after(repo.cleanup);
  return repo.root;
}

test("all phase fact keys are gathered on a full audit", (t) => {
  const root = cliRepo(t);
  const facts = runAudit(root);
  for (const key of PHASE_KEYS) assert.notEqual(facts[key], null, key);
  assert.ok(facts.guardrails?.pre_commit && facts.guardrails?.ci_workflows);
});

test("exits 3 when git isn't on PATH", (t) => {
  const root = cliRepo(t);
  const empty = mkdtempSync(join(tmpdir(), "ai-readiness-nopath-"));
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  assert.throws(
    () =>
      execFileSync(process.execPath, [AUDIT], {
        cwd: root,
        stdio: "pipe",
        env: { ...process.env, PATH: empty },
      }),
    (err) =>
      err.status === 3 && /git is not installed/.test(err.stderr.toString()),
  );
});

test("run from a subdirectory, repo_root is still the repo root", (t) => {
  const root = cliRepo(t);
  const facts = runAudit(join(root, "src/app"));
  assert.equal(facts.repo_root, realpathSync(root).split(sep).join("/"));
  assert.equal(facts.agents_md.exists, true);
});

const KEYS_SNAPSHOT = join(
  REPO_ROOT,
  "tests/scripts/fixtures/audit-cli/top-level-keys.json",
);
test("top-level output keys match the snapshot for this SCHEMA_VERSION", (t) => {
  const facts = runAudit(cliRepo(t));
  const now = {
    schema_version: facts.schema_version,
    keys: Object.keys(facts),
  };
  const old = JSON.parse(readFileSync(KEYS_SNAPSHOT, "utf8"));
  const changed = JSON.stringify(now.keys) !== JSON.stringify(old.keys);
  if (changed && now.schema_version === old.schema_version) {
    assert.fail(
      `top-level keys changed without a SCHEMA_VERSION bump (still ${old.schema_version}): bump it in audit.mjs, then run UPDATE_SNAPSHOTS=1 npm test`,
    );
  }
  if (process.env.UPDATE_SNAPSHOTS)
    writeFileSync(KEYS_SNAPSHOT, JSON.stringify(now, null, 2) + "\n");
  else
    assert.deepEqual(
      now,
      old,
      "SCHEMA_VERSION changed: review the keys, then run UPDATE_SNAPSHOTS=1 npm test",
    );
  for (const key of [
    "schema_version",
    "generated_at",
    "repo_root",
    "target_commit",
    "engine_commit",
  ])
    assert.ok(now.keys.includes(key), key);
});

test("generated_at is the current time and fixture commits default to a day earlier", (t) => {
  const repo = makeRepo({ files: { "README.md": "# x\n" } });
  t.after(repo.cleanup);
  const before = Date.now();
  const facts = runAudit(repo.root);
  const at = Date.parse(facts.generated_at);
  assert.ok(at >= before && at <= Date.now(), facts.generated_at);
  const date = execFileSync("git", ["log", "-1", "--format=%cI"], {
    cwd: repo.root,
    encoding: "utf8",
  }).trim();
  assert.equal(Date.parse(date), Date.parse(DEFAULT_COMMIT_DATE));
});

// SOURCE_DATE_EPOCH belongs to build tools (Nix sets it to 1980) and must not
// move a real audit's clock.
test("SOURCE_DATE_EPOCH doesn't change generated_at", (t) => {
  const repo = makeRepo({ files: { "README.md": "# x\n" } });
  t.after(repo.cleanup);
  const env = { ...process.env, SOURCE_DATE_EPOCH: "315532800" };
  const facts = JSON.parse(
    execFileSync(process.execPath, [AUDIT], {
      cwd: repo.root,
      encoding: "utf8",
      env,
    }),
  );
  assert.doesNotMatch(facts.generated_at, /^1980-/);
});
