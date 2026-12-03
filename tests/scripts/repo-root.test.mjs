import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { AUDIT, REPO_ROOT, makeRepo } from "./helpers.mjs";
import {
  resolveRepoRoot,
  startReportServer,
} from "../../ai-repo-readiness-audit/scripts/lib/serve-report.mjs";

const SCRIPTS = join(REPO_ROOT, "ai-repo-readiness-audit/scripts");
const ANSWERS = ["--harnesses", "claude-code", "--monorepo", "no"];
const CONFIG = ".ai-readiness.jsonc";
const AUDIT_JSON = "docs/ai-native-audit.json";
const DETERMINISTIC_JSON = "docs/ai-native-audit.deterministic.json";
const DEEP = "src/deep";
const SKIP_ID = "secrets-scanning";

const node = (script, args, cwd) => {
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const configText = (body) => JSON.stringify(body, null, 2) + "\n";

function fixture(t, files = {}) {
  const repo = makeRepo({
    files: {
      "AGENTS.md": "# Agents\n",
      "package.json": '{"name":"fixture"}\n',
      [`${DEEP}/index.js`]: "export {};\n",
      ...files,
    },
    symlinks: { "CLAUDE.md": "AGENTS.md" },
  });
  t.after(repo.cleanup);
  return realpathSync(repo.root);
}

function scratch(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ai-readiness-root-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function worktree(t, root) {
  const wt = join(scratch(t), "wt");
  git(root, "worktree", "add", "-q", "--detach", wt);
  t.after(() =>
    spawnSync("git", ["worktree", "remove", "--force", wt], { cwd: root }),
  );
  return wt;
}

function saveFacts(cwd, args = []) {
  return node(AUDIT, ["--save", ...ANSWERS, ...args], cwd);
}

function writeAudit(factsPath, cwd) {
  const facts = read(factsPath);
  const checks = Object.fromEntries(
    Object.keys(facts.arm_map)
      .filter((id) => !facts.verdicts[id])
      .map((id) => [id, ["Fail", "Judged from the rubric.", "Fix it."]]),
  );
  const changesPath = join(dirname(factsPath), "changes.json");
  writeFileSync(
    changesPath,
    JSON.stringify({ narrative: "n", answers: { ai_review: "no" }, checks }),
  );
  node(join(SCRIPTS, "write-audit.mjs"), [factsPath, changesPath], cwd);
}

function fullAudit(cwd, args = []) {
  writeAudit(saveFacts(cwd, args), cwd);
  const auditPath = join(git(cwd, "rev-parse", "--show-toplevel"), AUDIT_JSON);
  const htmlPath = auditPath.replace(/\.json$/, ".html");
  node(join(SCRIPTS, "render-report.mjs"), [auditPath, htmlPath], cwd);
  return auditPath;
}

async function postSkip(t, jsonPath, id, reason) {
  const { server, url } = await startReportServer({ jsonPath, port: 0 });
  t.after(() => new Promise((done) => server.close(() => done())));
  const res = await fetch(new URL("/api/skips", url), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, reason }),
  });
  const json = await res.json();
  assert.equal(res.status, 200, JSON.stringify(json));
  return json;
}

function filesUnder(dir) {
  return readdirSync(dir, { recursive: true });
}

test("write-audit writes to the git root from a subdirectory", (t) => {
  const root = fixture(t);
  const deep = join(root, DEEP);
  writeAudit(saveFacts(deep), deep);
  assert.ok(existsSync(join(root, AUDIT_JSON)));
  assert.deepEqual(filesUnder(deep), ["index.js"]);
});

test("write-audit writes to the git root when run outside the repo", (t) => {
  const root = fixture(t);
  const elsewhere = scratch(t);
  writeAudit(saveFacts(root), elsewhere);
  assert.ok(existsSync(join(root, AUDIT_JSON)));
  assert.deepEqual(filesUnder(elsewhere), []);
});

test("write-audit in a linked worktree writes to that worktree", (t) => {
  const root = fixture(t);
  const wt = worktree(t, root);
  writeAudit(saveFacts(join(wt, DEEP)), join(wt, DEEP));
  assert.ok(existsSync(join(wt, AUDIT_JSON)));
  assert.equal(existsSync(join(root, AUDIT_JSON)), false);
});

test("deterministic-report writes its default output at the git root from a subdirectory", (t) => {
  const root = fixture(t);
  const deep = join(root, DEEP);
  node(join(SCRIPTS, "deterministic-report.mjs"), ANSWERS, deep);
  assert.ok(existsSync(join(root, DETERMINISTIC_JSON)));
  assert.ok(
    existsSync(join(root, DETERMINISTIC_JSON.replace(".json", ".html"))),
  );
  assert.deepEqual(filesUnder(deep), ["index.js"]);
});

test("deterministic-report --out is relative to where it runs", (t) => {
  const root = fixture(t);
  const deep = join(root, DEEP);
  node(
    join(SCRIPTS, "deterministic-report.mjs"),
    [...ANSWERS, "--out", "rel/x.json"],
    deep,
  );
  assert.ok(existsSync(join(deep, "rel/x.json")));
  assert.ok(existsSync(join(deep, "rel/x.html")));
  assert.equal(existsSync(join(root, "rel")), false);
});

test("an audit from a subdirectory reads the root config, never one beside it", (t) => {
  const reason = "Root config reason.";
  const root = fixture(t, {
    [CONFIG]: configText({
      answers: { error_tickets: "some" },
      skips: { "secrets-scanning": { reason } },
    }),
    [`${DEEP}/${CONFIG}`]: configText({
      answers: { error_tickets: "none" },
      skips: { "secrets-scanning": { reason: "Decoy." } },
    }),
  });
  const facts = read(saveFacts(join(root, DEEP)));
  assert.equal(facts.config.found, true);
  assert.equal(facts.config.path, CONFIG);
  assert.equal(facts.answers.error_tickets, "some");
  assert.deepEqual(facts.config.skips, { "secrets-scanning": { reason } });
});

test("each worktree reads its own config", (t) => {
  const root = fixture(t);
  const wt = worktree(t, root);
  const skip = (reason) =>
    configText({ skips: { "secrets-scanning": { reason } } });
  writeFileSync(join(root, CONFIG), skip("Main checkout."));
  writeFileSync(join(wt, CONFIG), skip("Worktree."));
  const reasonIn = (cwd) =>
    read(saveFacts(cwd)).config.skips["secrets-scanning"].reason;
  assert.equal(reasonIn(join(root, DEEP)), "Main checkout.");
  assert.equal(reasonIn(join(wt, DEEP)), "Worktree.");
});

test("--config is relative to the git root, not the current directory", (t) => {
  const root = fixture(t, {
    "ci/audit.jsonc": configText({ answers: { error_tickets: "some" } }),
    [`${DEEP}/ci/audit.jsonc`]: configText({
      answers: { error_tickets: "none" },
    }),
  });
  const facts = read(
    saveFacts(join(root, DEEP), ["--config", "ci/audit.jsonc"]),
  );
  assert.equal(facts.config.path, "ci/audit.jsonc");
  assert.equal(facts.answers.error_tickets, "some");
});

test("a skip saved from the report is read by the next audit from a subdirectory", async (t) => {
  const root = fixture(t);
  const auditPath = fullAudit(root);
  const saved = await postSkip(
    t,
    auditPath,
    SKIP_ID,
    "Handled at the org level.",
  );
  assert.equal(saved.config.status, "saved");
  assert.equal(saved.config.path, CONFIG);
  assert.ok(existsSync(join(root, CONFIG)));
  assert.equal(existsSync(join(root, "docs", CONFIG)), false);

  const facts = read(saveFacts(join(root, DEEP)));
  assert.deepEqual(facts.config.skips[SKIP_ID], {
    reason: "Handled at the org level.",
  });
  assert.ok(facts.config_applied.skips_applied.includes(SKIP_ID));
});

test("a skip goes to the config file the audit used", async (t) => {
  const root = fixture(t, { "ci/audit.jsonc": configText({}) });
  const auditPath = fullAudit(join(root, DEEP), ["--config", "ci/audit.jsonc"]);
  await postSkip(t, auditPath, SKIP_ID, "Custom config.");
  assert.match(
    readFileSync(join(root, "ci/audit.jsonc"), "utf8"),
    /Custom config\./,
  );
  assert.equal(existsSync(join(root, CONFIG)), false);
  const facts = read(
    saveFacts(join(root, DEEP), ["--config", "ci/audit.jsonc"]),
  );
  assert.deepEqual(facts.config.skips[SKIP_ID], { reason: "Custom config." });
});

test("a relative report path from a subdirectory still saves to the root config", async (t) => {
  const root = fixture(t);
  const auditPath = fullAudit(root);
  const deep = join(root, DEEP);
  const prev = process.cwd();
  process.chdir(deep);
  t.after(() => process.chdir(prev));
  await postSkip(t, relative(deep, auditPath), SKIP_ID, "Rel.");
  assert.ok(existsSync(join(root, CONFIG)));
  assert.deepEqual(filesUnder(deep), ["index.js"]);
});

test("a report opened through a symlinked path saves to the repo's config", async (t) => {
  const root = fixture(t);
  fullAudit(root);
  const link = join(scratch(t), "link");
  symlinkSync(root, link);
  await postSkip(t, join(link, AUDIT_JSON), SKIP_ID, "Link.");
  assert.match(readFileSync(join(root, CONFIG), "utf8"), /Link\./);
});

test("resolveRepoRoot ignores GIT_DIR and GIT_WORK_TREE from the environment", (t) => {
  const root = fixture(t);
  const other = fixture(t);
  mkdirSync(join(root, "docs"));
  const saved = { dir: process.env.GIT_DIR, tree: process.env.GIT_WORK_TREE };
  process.env.GIT_DIR = join(other, ".git");
  process.env.GIT_WORK_TREE = other;
  t.after(() => {
    for (const [k, v] of [
      ["GIT_DIR", saved.dir],
      ["GIT_WORK_TREE", saved.tree],
    ])
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  });
  assert.equal(resolveRepoRoot(join(root, AUDIT_JSON)), root);
});

function assertNoMachinePath(root, files) {
  const needles = [...new Set([root, realpathSync(root), homedir()])];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const needle of needles)
      assert.equal(text.includes(needle), false, `${file} contains ${needle}`);
  }
}

test("no report output contains a machine path", (t) => {
  const root = fixture(t);
  const auditPath = fullAudit(join(root, DEEP));
  node(join(SCRIPTS, "deterministic-report.mjs"), ANSWERS, join(root, DEEP));
  const det = join(root, DETERMINISTIC_JSON);
  assertNoMachinePath(root, [
    auditPath,
    auditPath.replace(/\.json$/, ".html"),
    det,
    det.replace(/\.json$/, ".html"),
  ]);
});

test("a --config outside the repo is refused and writes nothing", (t) => {
  const root = fixture(t);
  const outside = join(scratch(t), "shared.jsonc");
  writeFileSync(outside, configText({ answers: { error_tickets: "some" } }));
  for (const [script, args] of [
    [AUDIT, ["--save", ...ANSWERS]],
    [join(SCRIPTS, "deterministic-report.mjs"), ANSWERS],
  ]) {
    const r = spawnSync(
      process.execPath,
      [script, ...args, "--config", outside],
      { cwd: root, encoding: "utf8" },
    );
    assert.equal(r.status, 5, r.stderr);
    assert.match(r.stderr, /outside the repo/);
  }
  assert.equal(existsSync(join(root, "docs")), false);
  assert.equal(existsSync(join(root, ".ai-readiness")), false);
});
