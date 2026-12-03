import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeRepo, gatherInProcess } from "./helpers.mjs";

const SKILL = "---\nname: x\ndescription: Does x.\n---\n# X\n";
function v33(t, { files = {}, symlinks = {}, harnesses = "claude-code" }) {
  const repo = makeRepo({
    files: { "README.md": "# r\n", ...files },
    symlinks,
  });
  t.after(repo.cleanup);
  return gatherInProcess(repo.root, [
    "--harnesses",
    harnesses,
    "--monorepo",
    "no",
  ]).verdicts["skills-in-every-harness"];
}

const LINK = "ln -s ../.agents/skills .claude/skills";
const plugin = (manifests, dir = "plugins/p") =>
  Object.fromEntries([
    ...manifests.map((m) => [
      m === "plugin.json" ? `${dir}/plugin.json` : `${dir}/${m}/plugin.json`,
      '{"name":"p"}\n',
    ]),
    [`${dir}/skills/x/SKILL.md`, SKILL],
  ]);

test("skills-in-every-harness: the shared folder passes; a harness's own folder that every targeted harness reads is Partial", (t) => {
  const claudeOnly = v33(t, {
    files: { ".claude/skills/review/SKILL.md": SKILL },
  });
  assert.deepEqual(
    [claudeOnly.status, claudeOnly.confidence],
    ["Partial", "final"],
  );
  assert.equal(
    claudeOnly.evidence,
    "1 skill; found by claude-code 1/1. Not in .agents/skills or an Agent Plugins plugin: .claude/skills/review.",
  );
  assert.equal(
    claudeOnly.remediation,
    `Move the skills to .agents/skills, the folder most harnesses read, and link .claude/skills to it (${LINK}).`,
  );
  assert.equal(
    v33(t, {
      files: { ".github/skills/review/SKILL.md": SKILL },
      harnesses: "copilot",
    }).status,
    "Partial",
  );
  const files = { ".agents/skills/review/SKILL.md": SKILL };
  assert.equal(v33(t, { files, harnesses: "codex" }).status, "Pass");
  assert.equal(
    v33(t, { files, symlinks: { ".claude/skills": "../.agents/skills" } })
      .status,
    "Pass",
  );
  assert.equal(
    v33(t, {
      files: { ...files, ".claude/skills/README.md": "x\n" },
      symlinks: { ".claude/skills/review": "../../.agents/skills/review" },
    }).status,
    "Pass",
  );
  assert.equal(
    v33(t, {
      files,
      symlinks: { ".claude/skills": "../.agents/skills" },
      harnesses: "claude-code,codex,cursor",
    }).status,
    "Pass",
  );
});

test("skills-in-every-harness: a targeted harness that can't load the skills fails", (t) => {
  const files = { ".agents/skills/review/SKILL.md": SKILL };
  const alone = v33(t, { files });
  assert.deepEqual(
    [alone.status, alone.evidence],
    ["Fail", "1 skill; found by claude-code 0/1."],
  );
  assert.equal(
    alone.remediation,
    `For Claude Code, link .claude/skills to .agents/skills (${LINK}).`,
  );
  assert.equal(
    v33(t, { files, harnesses: "claude-code,codex" }).status,
    "Fail",
  );
  const roo = v33(t, {
    files: { ".roo/skills/x/SKILL.md": SKILL },
    harnesses: "codex",
  });
  assert.deepEqual(
    [roo.status, roo.confidence, roo.remediation],
    ["Fail", "final", "Move the skills to .agents/skills, which codex reads."],
  );
  assert.equal(
    v33(t, { files, harnesses: "kiro" }).remediation,
    "Link .kiro/skills to .agents/skills for kiro.",
  );
});

test("skills-in-every-harness: a skill copied into two folders fails and counts once", (t) => {
  const v = v33(t, {
    files: {
      ".agents/skills/x/SKILL.md": SKILL,
      ".claude/skills/x/SKILL.md": SKILL,
    },
    harnesses: "claude-code,codex",
  });
  assert.equal(v.status, "Fail");
  assert.equal(
    v.evidence,
    "1 skill; found by claude-code 1/1, codex 1/1. Copied, not linked: .agents/skills/x and .claude/skills/x.",
  );
  assert.match(
    v.remediation,
    /^Keep one copy of each skill in \.agents\/skills and replace the others with links/,
  );
});

test("skills-in-every-harness: any plugin-capable harness loads a plugin's skills; the Agent Plugins plugin.json is the shared manifest", (t) => {
  assert.equal(
    v33(t, {
      files: plugin(["plugin.json"]),
      harnesses: "claude-code,codex,cursor,copilot",
    }).status,
    "Pass",
  );
  assert.equal(
    v33(t, {
      files: plugin(["plugin.json", ".claude-plugin"]),
      harnesses: "claude-code,cursor",
    }).status,
    "Pass",
  );
  const claude = v33(t, {
    files: plugin([".claude-plugin"]),
    harnesses: "claude-code,cursor",
  });
  assert.deepEqual(
    [claude.status, claude.evidence],
    [
      "Partial",
      "1 skill; found by claude-code 1/1, cursor 1/1. Not in .agents/skills or an Agent Plugins plugin: plugins/p/skills/x.",
    ],
  );
  assert.equal(
    claude.remediation,
    "Add an Agent Plugins plugin.json at the plugin root; if .claude-plugin/plugin.json holds only metadata, make it a symlink to that file.",
  );
  const gemini = v33(t, {
    files: plugin(["plugin.json"]),
    harnesses: "claude-code,gemini",
  });
  assert.deepEqual(
    [gemini.status, gemini.remediation],
    [
      "Fail",
      "gemini doesn't load plugins: symlink the plugin's skills into .agents/skills.",
    ],
  );
  assert.equal(
    v33(t, { files: plugin([".factory-plugin"]), harnesses: "factory" }).status,
    "Partial",
  );
  assert.equal(
    v33(t, { files: plugin([".plugin"]), harnesses: "copilot" }).status,
    "Partial",
  );
});

test("skills-in-every-harness: harness names map as in the other checks; no skills is N/A", (t) => {
  const files = { ".agents/skills/review/SKILL.md": SKILL };
  for (const h of ["devin", "vscode", "opencode", "droid", "zed"])
    assert.equal(v33(t, { files, harnesses: h }).status, "Pass", h);
  assert.equal(v33(t, { files, harnesses: "aider" }).status, "N/A");
  assert.equal(v33(t, {}).status, "N/A");
});

test("skills-in-every-harness: a plugin enabled in settings counts for the harnesses that read that file", (t) => {
  const files = { ".codex/config.toml": '[plugins."r@a"]\nenabled = true\n' };
  const claude = v33(t, { files });
  assert.deepEqual([claude.status, claude.confidence], ["Fail", "candidate"]);
  assert.match(
    claude.evidence,
    /claude-code doesn't read that file\. Confirm the plugin ships skills\.$/,
  );
  assert.match(
    claude.remediation,
    /^Enable the plugin in \.claude\/settings\.json too/,
  );
  assert.deepEqual(
    [
      v33(t, { files, harnesses: "codex" }).status,
      v33(t, { files, harnesses: "codex" }).confidence,
    ],
    ["Pass", "candidate"],
  );
  const noSkillHarness = v33(t, { files, harnesses: "aider" });
  assert.equal(noSkillHarness.status, "N/A");
  assert.match(
    noSkillHarness.evidence,
    /No targeted agent tool loads skills \(aider\)\./,
  );
});

test("skills-in-every-harness: packages outside every skills folder and plugin make a candidate", (t) => {
  for (const [dir, files] of [
    ["pdf", { "pdf/SKILL.md": SKILL }],
    ["skills/pdf", { "skills/pdf/SKILL.md": SKILL }],
    [".claude/skills/team/x", { ".claude/skills/team/x/SKILL.md": SKILL }],
  ]) {
    const v = v33(t, { files });
    assert.deepEqual([v.status, v.confidence], ["Fail", "candidate"], dir);
    assert.match(
      v.evidence,
      new RegExp(
        `Outside every skills folder and plugin: ${dir.replace(/\\/g, "\\\\").replace(/\./g, "\\.")}\\.$`,
      ),
      dir,
    );
    assert.equal(
      v.remediation,
      `If agents here should use ${dir}, move it to .agents/skills.`,
      dir,
    );
  }
  const mixed = v33(t, {
    files: { ".agents/skills/a/SKILL.md": SKILL, "skills/b/SKILL.md": SKILL },
    harnesses: "codex",
  });
  assert.deepEqual([mixed.status, mixed.confidence], ["Pass", "candidate"]);
  assert.equal(
    mixed.remediation,
    "If agents here should use skills/b, move it to .agents/skills.",
  );
  assert.equal(
    v33(t, {
      files: { ".agents/skills/a/SKILL.md": SKILL },
      harnesses: "codex",
    }).confidence,
    "final",
  );
});

test("skills-in-every-harness: a nested skills folder counts for the harnesses that read that folder", (t) => {
  for (const dir of [
    "packages/web/.opencode/skills",
    "packages/web/.kiro/skills",
  ]) {
    const repo = makeRepo({
      files: { "README.md": "# r\n", [`${dir}/x/SKILL.md`]: SKILL },
    });
    t.after(repo.cleanup);
    const f = gatherInProcess(repo.root, [
      "--harnesses",
      "claude-code",
      "--monorepo",
      "no",
    ]);
    assert.deepEqual(
      Object.keys(f.skills_directory.shipped.reach.folders),
      [dir.slice("packages/web/".length)],
      dir,
    );
    assert.deepEqual(
      [
        f.verdicts["skills-in-every-harness"].status,
        f.verdicts["skills-in-every-harness"].confidence,
      ],
      ["Fail", "final"],
      dir,
    );
  }
  const read = v33(t, {
    files: { "packages/web/.claude/skills/x/SKILL.md": SKILL },
  });
  assert.deepEqual([read.status, read.confidence], ["Partial", "final"]);
});

test("skills-in-every-harness: a skill linked from outside the repo leaves no host path in the facts", (t) => {
  const outside = mkdtempSync(join(tmpdir(), "ai-readiness-outside-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  mkdirSync(join(outside, "ext"));
  writeFileSync(join(outside, "ext/SKILL.md"), SKILL);
  const repo = makeRepo({
    files: { "README.md": "# r\n", ".claude/skills/a/SKILL.md": SKILL },
    symlinks: { ".claude/skills/ext": join(outside, "ext") },
  });
  t.after(repo.cleanup);
  const reach = gatherInProcess(repo.root, [
    "--harnesses",
    "claude-code",
    "--monorepo",
    "no",
  ]).skills_directory.shipped.reach;
  assert.deepEqual(reach.folders, { ".claude/skills": [".claude/skills/a"] });
  assert.doesNotMatch(JSON.stringify(reach), /\.\.|ai-readiness-outside-/);
});

test("skills-in-every-harness: skills only in a submodule are a candidate naming the harnesses that don't read its folder", (t) => {
  const repo = makeRepo({ files: { "README.md": "# r\n" } });
  t.after(repo.cleanup);
  const git = (...args) =>
    execFileSync("git", args, { cwd: repo.root, encoding: "utf8" }).trim();
  git(
    "update-index",
    "--add",
    "--cacheinfo",
    `160000,${git("rev-parse", "HEAD")},.agents/skills`,
  );
  git("commit", "-q", "--no-verify", "-m", "chore: add skills submodule");
  const v = gatherInProcess(repo.root, [
    "--harnesses",
    "claude-code,codex",
    "--monorepo",
    "no",
  ]).verdicts["skills-in-every-harness"];
  assert.deepEqual([v.status, v.confidence], ["N/A", "candidate"]);
  assert.match(
    v.evidence,
    /\.agents\/skills is a submodule.*claude-code doesn't read that folder/,
  );
});
