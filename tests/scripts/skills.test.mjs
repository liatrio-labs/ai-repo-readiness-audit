import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { REPO_ROOT, makeRepo, gatherInProcess } from "./helpers.mjs";

const skill = (name) =>
  `---\nname: ${name}\ndescription: ${name} skill\n---\n\n# ${name}\n`;

test("a .claude/skills symlink to .agents/skills lists each skill once, under its tracked path", (t) => {
  const repo = makeRepo({
    files: {
      ".agents/skills/alpha/SKILL.md": skill("alpha"),
      ".agents/skills/beta/SKILL.md": skill("beta"),
    },
    symlinks: { ".claude/skills": "../.agents/skills" },
  });
  t.after(repo.cleanup);
  const pkgs = gatherInProcess(repo.root).skill_packages.packages;
  assert.deepEqual(pkgs.map((p) => p.path).sort(), [
    ".agents/skills/alpha",
    ".agents/skills/beta",
  ]);
  for (const p of pkgs) {
    assert.equal(p.git_tracked, true, p.path);
    assert.match(p.last_commit_iso, /^\d{4}-\d{2}-\d{2}T/, p.path);
  }
});

test("last_commit_iso is the newest commit touching each SKILL.md", (t) => {
  const repo = makeRepo({
    files: {
      "skills/alpha/SKILL.md": skill("alpha"),
      "skills/beta/SKILL.md": skill("beta"),
    },
    commits: ["feat: add skills", "chore: empty follow-up"],
  });
  t.after(repo.cleanup);
  const pkgs = gatherInProcess(repo.root).skill_packages.packages;
  assert.equal(pkgs.length, 2);
  assert.ok(pkgs.every((p) => p.git_tracked && p.last_commit_iso));
  assert.equal(gatherInProcess(repo.root).skill_packages.all_git_tracked, true);
});

test("untracked skills are listed under untracked, not packages", (t) => {
  const repo = makeRepo({ files: { "README.md": "# r\n" } });
  t.after(repo.cleanup);
  mkdirSync(`${repo.root}/skills/gamma`, { recursive: true });
  writeFileSync(`${repo.root}/skills/gamma/SKILL.md`, skill("gamma"));
  const p = gatherInProcess(repo.root).skill_packages;
  assert.deepEqual(p.packages, []);
  assert.deepEqual(p.untracked, [{ path: "skills/gamma", name: "gamma" }]);
  assert.equal(p.detected, false);
  assert.equal(p.all_git_tracked, false);
});

function installUncommitted(root, names) {
  for (const name of names) {
    mkdirSync(`${root}/.agents/skills/${name}`, { recursive: true });
    writeFileSync(`${root}/.agents/skills/${name}/SKILL.md`, skill(name));
    mkdirSync(`${root}/.claude/skills`, { recursive: true });
    symlinkSync(
      `../../.agents/skills/${name}`,
      `${root}/.claude/skills/${name}`,
    );
  }
  writeFileSync(`${root}/skills-lock.json`, "{}\n");
}
const SKILL_CHECKS = [
  "agents-md-skill-extraction",
  "ships-agent-skills",
  "skills-in-every-harness",
  "skill-descriptions",
  "skills-versioned",
];
const skillVerdicts = (root) => {
  const f = gatherInProcess(root, [
    "--harnesses",
    "claude-code",
    "--monorepo",
    "no",
  ]);
  return {
    f,
    v: Object.fromEntries(SKILL_CHECKS.map((id) => [id, f.verdicts[id]])),
  };
};
const LONG_AGENTS = `# Agents\n\n${"Line of guidance.\n".repeat(220)}`;

test("a repo whose only skills are uncommitted: the skill checks are N/A and ships-agent-skills fails", (t) => {
  const repo = makeRepo({
    files: { "README.md": "# r\n", "AGENTS.md": LONG_AGENTS },
  });
  t.after(repo.cleanup);
  installUncommitted(repo.root, [
    "ai-readiness-remediation",
    "ai-repo-readiness-audit",
  ]);
  const { f, v } = skillVerdicts(repo.root);
  assert.equal(f.skill_packages.detected, false);
  assert.deepEqual(
    f.skill_packages.untracked.map((u) => u.path),
    [
      ".agents/skills/ai-readiness-remediation",
      ".agents/skills/ai-repo-readiness-audit",
    ],
  );
  assert.deepEqual(f.skills_directory.shipped.reach.folders, {});
  assert.equal(v["ships-agent-skills"].status, "Fail");
  assert.equal(v["skills-in-every-harness"].status, "N/A");
  assert.equal(v["skill-descriptions"].status, "N/A");
  assert.equal(v["skills-versioned"].status, "N/A");
  assert.match(
    v["skills-versioned"].evidence,
    /no committed skill packages\. Not counted, untracked: \.agents\/skills\/ai-readiness-remediation, \.agents\/skills\/ai-repo-readiness-audit\.$/,
  );
  assert.equal(v["agents-md-skill-extraction"].status, "Fail");
  assert.match(
    v["agents-md-skill-extraction"].evidence,
    /Not counted, untracked/,
  );
});

test("the readiness skill committed, under its current or pre-rename name, counts as a skill package, marked engine_copy", (t) => {
  const repo = makeRepo({
    files: { "README.md": "# r\n", "AGENTS.md": LONG_AGENTS },
  });
  t.after(repo.cleanup);
  installUncommitted(repo.root, ["ai-readiness", "ai-repo-readiness-audit"]);
  const git = (...args) =>
    execFileSync("git", args, { cwd: repo.root, stdio: "pipe" });
  git("add", "-A");
  git("commit", "-qm", "chore: add the readiness skill", "--no-verify");
  const { f, v } = skillVerdicts(repo.root);
  assert.deepEqual(
    f.skill_packages.packages.map((p) => [
      p.path,
      p.git_tracked,
      p.committed,
      p.engine_copy,
    ]),
    [
      [".agents/skills/ai-readiness", true, true, true],
      [".agents/skills/ai-repo-readiness-audit", true, true, true],
    ],
  );
  assert.deepEqual(f.skill_packages.untracked, []);
  assert.equal(f.skill_packages.all_git_tracked, true);
  for (const id of [
    "ships-agent-skills",
    "skills-in-every-harness",
    "skill-descriptions",
    "skills-versioned",
    "agents-md-skill-extraction",
  ]) {
    assert.equal(v[id].status, "Pass", `${id}: ${v[id].evidence}`);
  }
});

test("tracked and untracked skills together: only the tracked ones count", (t) => {
  const repo = makeRepo({
    files: {
      "README.md": "# r\n",
      ".agents/skills/team/SKILL.md":
        "---\nname: team\n---\n# Team\n\nOur deploy steps.\n",
    },
  });
  t.after(repo.cleanup);
  installUncommitted(repo.root, [
    "ai-readiness-remediation",
    "ai-repo-readiness-audit",
  ]);
  const { f, v } = skillVerdicts(repo.root);
  assert.deepEqual(
    f.skill_packages.packages.map((p) => [p.path, p.engine_copy]),
    [[".agents/skills/team", false]],
  );
  assert.equal(f.skill_packages.untracked.length, 2);
  assert.equal(f.skill_packages.all_git_tracked, false);
  assert.equal(v["skill-descriptions"].status, "Fail");
  assert.equal(
    v["skill-descriptions"].evidence,
    "has_description: false for all 1 skill_packages. Not counted, untracked: .agents/skills/ai-readiness-remediation, .agents/skills/ai-repo-readiness-audit.",
  );
  assert.equal(v["skills-versioned"].status, "Pass");
  assert.equal(v["ships-agent-skills"].status, "Pass");
  assert.deepEqual(f.skills_directory.shipped.reach.folders, {
    ".agents/skills": [".agents/skills/team"],
  });
  assert.deepEqual(
    [
      v["skills-in-every-harness"].status,
      v["skills-in-every-harness"].evidence,
    ],
    ["Fail", "1 skill; found by claude-code 0/1."],
  );
});

test("an uncommitted .claude/skills link to committed skills doesn't count for skills-in-every-harness; a committed one does", (t) => {
  const files = {
    "README.md": "# r\n",
    ".agents/skills/team/SKILL.md": skill("team"),
  };
  const loose = makeRepo({ files });
  t.after(loose.cleanup);
  mkdirSync(`${loose.root}/.claude`);
  symlinkSync("../.agents/skills", `${loose.root}/.claude/skills`);
  assert.equal(
    skillVerdicts(loose.root).v["skills-in-every-harness"].status,
    "Fail",
  );
  const linked = makeRepo({
    files,
    symlinks: { ".claude/skills": "../.agents/skills" },
  });
  t.after(linked.cleanup);
  assert.equal(
    skillVerdicts(linked.root).v["skills-in-every-harness"].status,
    "Pass",
  );
});

test("skills-versioned fails a skill package that is staged but never committed", (t) => {
  const repo = makeRepo({
    files: { "README.md": "# r\n", "skills/alpha/SKILL.md": skill("alpha") },
  });
  t.after(repo.cleanup);
  mkdirSync(`${repo.root}/skills/beta`, { recursive: true });
  writeFileSync(`${repo.root}/skills/beta/SKILL.md`, skill("beta"));
  execFileSync("git", ["add", "skills/beta/SKILL.md"], { cwd: repo.root });
  const { f, v } = skillVerdicts(repo.root);
  assert.deepEqual(
    f.skill_packages.packages.map((p) => [p.path, p.git_tracked, p.committed]),
    [
      ["skills/alpha", true, true],
      ["skills/beta", true, false],
    ],
  );
  assert.deepEqual(
    [
      v["skills-versioned"].status,
      v["skills-versioned"].evidence,
      v["skills-versioned"].remediation,
    ],
    [
      "Fail",
      "Staged but never committed: skills/beta.",
      "Commit the skill packages: skills/beta.",
    ],
  );
});

test("skill paths with glob characters or pathspec magic are matched literally", (t) => {
  const repo = makeRepo({
    files: {
      "skills/a*/SKILL.md": skill("star"),
      ":(glob)x/SKILL.md": skill("magic"),
    },
    commits: [
      { message: "feat: add skills", date: "2024-01-01T00:00:00Z" },
      {
        message: "docs: other",
        date: "2025-06-01T00:00:00Z",
        files: { "skills/abc/SKILL.md": skill("abc") },
      },
    ],
  });
  t.after(repo.cleanup);
  const pkgs = Object.fromEntries(
    gatherInProcess(repo.root).skill_packages.packages.map((p) => [
      p.skill_md_path,
      p,
    ]),
  );
  const star = pkgs["skills/a*/SKILL.md"];
  const magic = pkgs[":(glob)x/SKILL.md"];
  assert.equal(star.git_tracked, true);
  assert.match(star.last_commit_iso, /^2024-01-01/);
  assert.equal(magic.git_tracked, true);
  assert.match(magic.last_commit_iso, /^2024-01-01/);
});

test("pathspec env vars from the user's shell don't change what the audit matches", (t) => {
  const repo = makeRepo({
    files: {
      "skills/plain/SKILL.md": skill("plain"),
      ":(glob)x/SKILL.md": skill("magic"),
    },
  });
  t.after(repo.cleanup);
  for (const v of [
    "GIT_LITERAL_PATHSPECS",
    "GIT_NOGLOB_PATHSPECS",
    "GIT_ICASE_PATHSPECS",
    "GIT_GLOB_PATHSPECS",
  ]) {
    const out = execFileSync(
      process.execPath,
      [join(REPO_ROOT, "ai-repo-readiness-audit/scripts/audit.mjs")],
      {
        cwd: repo.root,
        encoding: "utf8",
        env: { ...process.env, [v]: "1" },
      },
    );
    for (const p of JSON.parse(out).skill_packages.packages) {
      assert.equal(p.git_tracked, true, `${v} ${p.path}`);
      assert.match(p.last_commit_iso ?? "", /^\d{4}-/, `${v} ${p.path}`);
    }
  }
});
