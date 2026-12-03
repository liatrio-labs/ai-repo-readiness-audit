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
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { AUDIT, REPO_ROOT, makeRepo } from "./helpers.mjs";

const SCRIPTS = join(REPO_ROOT, "ai-repo-readiness-audit/scripts");
const ANSWERS = ["--harnesses", "claude-code", "--monorepo", "no"];

const node = (script, args, cwd) =>
  spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8" });
const save = (cwd, args = []) => {
  const r = node(AUDIT, ["--save", ...args], cwd);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const top = (cwd) => git(cwd, "rev-parse", "--show-toplevel");
const workFacts = (cwd) => join(top(cwd), ".ai-readiness", "facts.json");
const status = (cwd) => git(cwd, "status", "--porcelain");
const ignored = (cwd) => git(cwd, "status", "--porcelain", "--ignored");

function fixture(t, more = {}) {
  const repo = makeRepo({
    files: {
      "AGENTS.md": "# Agents\n",
      "package.json": '{"name":"fixture"}\n',
      "src/index.js": "export {};\n",
      ...more,
    },
    symlinks: { "CLAUDE.md": "AGENTS.md" },
  });
  t.after(repo.cleanup);
  return repo.root;
}

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "ai-readiness-save-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("a bare --save writes .ai-readiness/facts.json in a self-ignored folder and leaves git status clean", (t) => {
  const root = fixture(t);
  assert.equal(ignored(root), "");
  const out = save(root);
  assert.equal(out, workFacts(root));
  assert.equal(readFileSync(join(dirname(out), ".gitignore"), "utf8"), "*\n");
  const facts = read(out);
  assert.equal(facts.git_repo, true);
  assert.equal(facts.repo_root, top(root));
  assert.equal(status(root), "");
  assert.equal(ignored(root), "!! .ai-readiness/");
  assert.equal(existsSync(join(root, ".ai-readiness.jsonc")), false);
  assert.equal(save(join(root, "src"), []), out);
  assert.equal(read(out).schema_version, 30);
  assert.equal(status(root), "");
});

test("--save keeps a .gitignore already in .ai-readiness", (t) => {
  const root = fixture(t);
  mkdirSync(join(root, ".ai-readiness"));
  writeFileSync(join(root, ".ai-readiness/.gitignore"), "# ours\n*\n");
  save(root);
  assert.equal(
    readFileSync(join(root, ".ai-readiness/.gitignore"), "utf8"),
    "# ours\n*\n",
  );
  assert.equal(status(root), "");
});

test("--save <file> and --save=<file> write where they're told, relative to the current directory", (t) => {
  // Resolved, as the script's cwd is: macOS's tmpdir /var is /private/var.
  const root = realpathSync(fixture(t));
  const outside = realpathSync(scratch(t));

  const abs = join(outside, "nested", "facts.json");
  assert.equal(save(root, [abs, ...ANSWERS]), abs);
  assert.deepEqual(read(abs).answers.harnesses, ["claude-code"]);

  const sub = join(root, "src");
  assert.equal(
    save(sub, [relative(sub, join(outside, "rel.json"))]),
    join(outside, "rel.json"),
  );
  const eq = node(
    AUDIT,
    [`--save=${relative(sub, join(outside, "eq.json"))}`],
    sub,
  );
  assert.equal(eq.status, 0, eq.stderr);
  assert.equal(eq.stdout.trim(), join(outside, "eq.json"));
  assert.equal(read(join(outside, "eq.json")).schema_version, 30);

  assert.equal(existsSync(join(root, ".ai-readiness")), false);
  assert.equal(ignored(root), "");
});

test("a flag right after --save is read as a flag, not as the file", (t) => {
  const root = fixture(t);
  const out = save(root, ["--save-config", ...ANSWERS]);
  assert.equal(out, workFacts(root));
  const facts = read(out);
  assert.equal(facts.config_save.status, "saved");
  assert.deepEqual(facts.answers.harnesses, ["claude-code"]);
  assert.equal(save(root, []), workFacts(root));
  assert.equal(read(workFacts(root)).schema_version, 30);
  assert.deepEqual(
    readdirSync(root).filter((f) => f.startsWith("--")),
    [],
  );
  assert.equal(status(root), "?? .ai-readiness.jsonc");
  assert.equal(read(out).config.path, ".ai-readiness.jsonc");
});

test("in a linked worktree --save uses that worktree's own folder", (t) => {
  const root = fixture(t);
  const wt = join(scratch(t), "wt");
  git(root, "worktree", "add", "-q", "--detach", wt);
  t.after(() => {
    try {
      git(root, "worktree", "remove", "--force", wt);
    } catch {
      /* the scratch dir is gone */
    }
  });

  const mainFacts = save(root);
  const wtFacts = save(wt);
  assert.equal(mainFacts, workFacts(root));
  assert.equal(wtFacts, workFacts(wt));
  assert.notEqual(wtFacts, mainFacts);
  assert.equal(read(wtFacts).repo_root, top(wt));
  assert.equal(read(mainFacts).repo_root, top(root));
  assert.equal(status(root), "");
  assert.equal(status(wt), "");
});

test("worklist, write-audit and apply-effort work with their files in .ai-readiness", (t) => {
  const root = fixture(t);
  const factsPath = save(root, ANSWERS);
  const dir = dirname(factsPath);
  assert.equal(dir, join(top(root), ".ai-readiness"));
  const facts = read(factsPath);
  const ids = Object.keys(facts.arm_map);

  const list = node(join(SCRIPTS, "worklist.mjs"), [factsPath], root);
  assert.equal(list.status, 0, list.stderr);
  assert.match(
    list.stdout,
    /^# Worklist: \d+ final verdicts to copy, \d+ open checks to score/,
  );

  const changesPath = join(dir, "changes.json");
  const judged = Object.fromEntries(
    ids
      .filter((id) => !facts.verdicts[id])
      .map((id) => [id, ["Fail", "Judged from the rubric.", "Fix it."]]),
  );
  writeFileSync(
    changesPath,
    JSON.stringify({
      narrative: "Most room for improvement is in Handoff.",
      answers: { ai_review: "no" },
      checks: judged,
    }),
  );
  const write = node(
    join(SCRIPTS, "write-audit.mjs"),
    [factsPath, changesPath],
    root,
  );
  assert.equal(write.status, 0, write.stderr);
  const auditPath = join(root, "docs/ai-native-audit.json");
  const audit = read(auditPath);
  assert.deepEqual(
    audit.checks.map((c) => c.id),
    ids,
  );

  const gated = audit.checks.find(
    (c) =>
      (c.status === "Fail" || c.status === "Partial") &&
      c.remediation &&
      !c.skip,
  );
  assert.ok(gated, "the fixture has a Fail or Partial check to size");
  const effortPath = join(dir, "effort.json");
  writeFileSync(
    effortPath,
    JSON.stringify({
      effort: {
        [gated.id]: { scope: "low", friction: "low", why: "One file to add." },
      },
    }),
  );
  const effort = node(
    join(SCRIPTS, "apply-effort.mjs"),
    [auditPath, effortPath],
    root,
  );
  assert.equal(effort.status, 0, effort.stderr);
  assert.equal(
    read(auditPath).checks.find((c) => c.id === gated.id).effort.size,
    "S",
  );

  assert.equal(status(root), "?? docs/");
});

test("no detector counts what's in .ai-readiness as repo content", (t) => {
  const root = fixture(t, {
    "README.md": "# Fixture\n",
    "tests/a.test.js": "test();\n",
  });
  const facts = () => {
    const f = JSON.parse(
      execFileSync(process.execPath, [AUDIT, ...ANSWERS], {
        cwd: root,
        encoding: "utf8",
      }),
    );
    delete f.generated_at;
    return f;
  };
  const before = facts();
  const junk = {
    ".gitignore": "*\n",
    "facts.json": "{}\n",
    "changes.json": '{"narrative": "sandbox egress allowlist"}\n',
    "ARCHITECTURE.md": "# Architecture\n",
    "CONTRIBUTING.md": "# Contributing\n",
    Jenkinsfile: "pipeline {}\n",
    "azure-pipelines.yml": "steps: []\n",
    "commitlint.config.js": "module.exports = {};\n",
    "e2e/a.spec.js": "test();\n",
    "my-skill/SKILL.md": "---\nname: x\ndescription: y\n---\n",
    ".mcp.json": '{"mcpServers": {"x": {}}}\n',
  };
  for (const [rel, text] of Object.entries(junk)) {
    mkdirSync(dirname(join(root, ".ai-readiness", rel)), { recursive: true });
    writeFileSync(join(root, ".ai-readiness", rel), text);
  }
  const after = facts();
  assert.deepEqual(after, before);
  assert.doesNotMatch(JSON.stringify(after), /\.ai-readiness\//);

  git(root, "add", "-f", ".ai-readiness/ARCHITECTURE.md");
  git(
    root,
    "commit",
    "-q",
    "--no-verify",
    "-m",
    "docs: commit a file in the work folder",
  );
  const committed = facts();
  assert.doesNotMatch(JSON.stringify(committed), /\.ai-readiness\//);
  assert.deepEqual(committed.documentation_set, before.documentation_set);
  const r = node(AUDIT, ["--save"], root);
  assert.equal(r.status, 7);
  assert.match(
    r.stderr,
    /--save won't write to \.ai-readiness: the repo commits files there; pass --save <file> instead/,
  );
  assert.equal(
    readFileSync(join(root, ".ai-readiness/facts.json"), "utf8"),
    "{}\n",
  );
});

test("--save never writes through a symlinked .ai-readiness folder or facts file", (t) => {
  const root = fixture(t);
  const outside = scratch(t);
  symlinkSync(outside, join(root, ".ai-readiness"));
  let r = node(AUDIT, ["--save"], root);
  assert.equal(r.status, 7);
  assert.match(
    r.stderr,
    /--save won't write to \.ai-readiness: it or a file in it is a symlink/,
  );
  assert.deepEqual(readdirSync(outside), []);

  rmSync(join(root, ".ai-readiness"));
  mkdirSync(join(root, ".ai-readiness"));
  const target = join(outside, "victim.txt");
  writeFileSync(target, "keep\n");
  symlinkSync(target, join(root, ".ai-readiness/facts.json"));
  r = node(AUDIT, ["--save"], root);
  assert.equal(r.status, 7);
  assert.equal(readFileSync(target, "utf8"), "keep\n");
});

test("--save exits 7 when it can't write the facts file", (t) => {
  const root = fixture(t);
  const blocker = join(scratch(t), "a-file");
  writeFileSync(blocker, "");
  const r = node(AUDIT, ["--save", join(blocker, "facts.json")], root);
  assert.equal(r.status, 7);
  assert.match(r.stderr, /--save couldn't write .*facts\.json/);
  assert.equal(r.stdout, "");
});
