import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeRepo, gatherInProcess } from "./helpers.mjs";

const SKILL = "---\nname: x\ndescription: Does x.\n---\n# X\n";
function audit(t, files, untracked = {}) {
  const repo = makeRepo({ files: { "README.md": "# r\n", ...files } });
  t.after(repo.cleanup);
  for (const [p, c] of Object.entries(untracked)) {
    mkdirSync(join(repo.root, p, ".."), { recursive: true });
    writeFileSync(join(repo.root, p), c);
  }
  return gatherInProcess(repo.root, [
    "--harnesses",
    "claude-code",
    "--monorepo",
    "no",
  ]);
}

test("ships-agent-skills: skills in any harness folder or a local plugin count", (t) => {
  for (const dir of [
    ".cursor/skills",
    ".claude/skills",
    ".github/skills",
    ".gemini/skills",
    ".devin/skills",
  ]) {
    const f = audit(t, { [`${dir}/review/SKILL.md`]: SKILL });
    assert.deepEqual(
      [
        f.verdicts["ships-agent-skills"].status,
        f.verdicts["ships-agent-skills"].confidence,
      ],
      ["Pass", "final"],
      dir,
    );
    assert.match(
      f.verdicts["ships-agent-skills"].evidence,
      new RegExp(
        `^1 committed skill package: ${dir.replace(/\\/g, "\\\\").replace(/\./g, "\\.")} \\(1\\)\\.$`,
      ),
    );
  }
  const plugin = audit(t, {
    "plugins/review/.claude-plugin/plugin.json": '{"name":"review"}\n',
    "plugins/review/skills/check/SKILL.md": SKILL,
  });
  assert.deepEqual(plugin.skills_directory.shipped.plugins, [
    {
      dir: "plugins/review",
      count: 1,
      packages: ["plugins/review/skills/check"],
    },
  ]);
  assert.equal(plugin.verdicts["ships-agent-skills"].status, "Pass");
});

test("ships-agent-skills: uncommitted skills don't count; an enabled marketplace plugin is a candidate", (t) => {
  const local = audit(t, {}, { ".agents/skills/review/SKILL.md": SKILL });
  assert.deepEqual(
    [
      local.verdicts["ships-agent-skills"].status,
      local.verdicts["ships-agent-skills"].confidence,
    ],
    ["Fail", "final"],
  );
  const remote = audit(t, {
    ".claude/settings.json": JSON.stringify({
      enabledPlugins: { "review@acme-tools": true, "off@acme-tools": false },
    }),
  });
  assert.deepEqual(remote.skills_directory.shipped.remote_plugins, [
    { plugin: "review@acme-tools", source: ".claude/settings.json" },
  ]);
  assert.deepEqual(
    [
      remote.verdicts["ships-agent-skills"].status,
      remote.verdicts["ships-agent-skills"].confidence,
    ],
    ["Pass", "candidate"],
  );
  assert.deepEqual(
    [
      remote.verdicts["skills-in-every-harness"].status,
      remote.verdicts["skills-in-every-harness"].confidence,
    ],
    ["Pass", "candidate"],
  );
  assert.match(
    remote.verdicts["ships-agent-skills"].evidence,
    /Confirm the plugin ships skills\.$/,
  );
  const both = audit(t, {
    ".claude/settings.json": JSON.stringify({
      enabledPlugins: { "review@local": true },
    }),
    "plugins/review/.claude-plugin/plugin.json": '{"name":"review"}\n',
    "plugins/review/skills/x/SKILL.md": SKILL,
  });
  assert.deepEqual(both.skills_directory.shipped.remote_plugins, []);
});

test("ships-agent-skills: a local marketplace plugin in object form isn't remote; a malformed plugins list is ignored", (t) => {
  const market = (m) =>
    audit(t, { ".agents/plugins/marketplace.json": JSON.stringify(m) });
  for (const source of [
    { source: "local", path: "plugins/foo" },
    { path: "./plugins/foo" },
    { source: "local" },
  ]) {
    const f = market({ plugins: [{ name: "foo", source }] });
    assert.deepEqual(
      f.skills_directory.shipped.remote_plugins,
      [],
      JSON.stringify(source),
    );
    assert.deepEqual(
      [
        f.verdicts["ships-agent-skills"].status,
        f.verdicts["ships-agent-skills"].confidence,
      ],
      ["Fail", "final"],
    );
  }
  for (const source of [
    "./../outside",
    { path: "../outside" },
    { source: "local", path: "/opt/plugins/foo" },
    { path: "~/plugins/foo" },
    { path: "C:\\plugins\\foo" },
    { path: "plugins/../../foo" },
  ]) {
    const f = market({ plugins: [{ name: "foo", source }] });
    assert.deepEqual(
      f.skills_directory.shipped.remote_plugins,
      [{ plugin: "foo", source: ".agents/plugins/marketplace.json" }],
      JSON.stringify(source),
    );
    assert.deepEqual(
      [
        f.verdicts["ships-agent-skills"].status,
        f.verdicts["ships-agent-skills"].confidence,
      ],
      ["Pass", "candidate"],
      JSON.stringify(source),
    );
  }
  assert.deepEqual(
    market({ plugins: [{ name: "foo", source: { path: "./plugins/../foo" } }] })
      .skills_directory.shipped.remote_plugins,
    [],
  );
  const remote = market({
    plugins: [{ name: "bar", source: { source: "github", repo: "acme/bar" } }],
  });
  assert.deepEqual(remote.skills_directory.shipped.remote_plugins, [
    { plugin: "bar", source: ".agents/plugins/marketplace.json" },
  ]);
  for (const plugins of [{ foo: {} }, 3, "x", [null, 7]]) {
    const f = market({ plugins });
    assert.deepEqual(
      f.skills_directory.shipped.remote_plugins,
      [],
      JSON.stringify(plugins),
    );
    assert.equal(f.verdicts["ships-agent-skills"].status, "Fail");
  }
});

test("ships-agent-skills: skills anywhere in the repo count; unusual places are a candidate", (t) => {
  for (const p of [
    "skills/pdf/SKILL.md",
    "packages/web/.claude/skills/x/SKILL.md",
    ".codex/skills/x/SKILL.md",
    ".opencode/skills/x/SKILL.md",
    ".kiro/skills/x/SKILL.md",
  ]) {
    const f = audit(t, { [p]: SKILL });
    assert.deepEqual(
      [
        f.verdicts["ships-agent-skills"].status,
        f.verdicts["ships-agent-skills"].confidence,
      ],
      ["Pass", "final"],
      p,
    );
  }
  for (const p of [
    ".claude/skills/team/review/SKILL.md",
    "plugins/p/skills/x/SKILL.md",
    "tools/agent/my-skills/x/SKILL.md",
  ]) {
    const f = audit(t, { [p]: SKILL });
    assert.deepEqual(
      [
        f.verdicts["ships-agent-skills"].status,
        f.verdicts["ships-agent-skills"].confidence,
      ],
      ["Pass", "candidate"],
      p,
    );
    assert.match(
      f.verdicts["ships-agent-skills"].evidence,
      /outside the usual skills folders: .*Confirm they're agent skills the team uses\.$/,
    );
  }
  for (const p of [
    ".claude/skills/spec/SKILL.md",
    ".agents/skills/test/SKILL.md",
  ]) {
    assert.deepEqual(
      [
        audit(t, { [p]: SKILL }).verdicts["ships-agent-skills"].status,
        audit(t, { [p]: SKILL }).verdicts["ships-agent-skills"].confidence,
      ],
      ["Pass", "final"],
      p,
    );
  }
  for (const p of [
    "tests/fixtures/skills/x/SKILL.md",
    "node_modules/pkg/skills/x/SKILL.md",
  ]) {
    assert.deepEqual(
      [
        audit(t, { [p]: SKILL }).verdicts["ships-agent-skills"].status,
        audit(t, { [p]: SKILL }).verdicts["ships-agent-skills"].confidence,
      ],
      ["Fail", "final"],
      p,
    );
  }
});

test("ships-agent-skills: a skills folder that is a submodule is a candidate", (t) => {
  for (const path of [".agents/skills", ".claude/skills/shared"]) {
    const repo = makeRepo({ files: { "README.md": "# r\n" } });
    t.after(repo.cleanup);
    const git = (...args) =>
      execFileSync("git", args, { cwd: repo.root, encoding: "utf8" }).trim();
    git(
      "update-index",
      "--add",
      "--cacheinfo",
      `160000,${git("rev-parse", "HEAD")},${path}`,
    );
    git("commit", "-q", "--no-verify", "-m", "chore: add skills submodule");
    const f = gatherInProcess(repo.root, [
      "--harnesses",
      "claude-code",
      "--monorepo",
      "no",
    ]);
    assert.deepEqual(f.skills_directory.shipped.submodules, [path]);
    assert.deepEqual(
      [
        f.verdicts["ships-agent-skills"].status,
        f.verdicts["ships-agent-skills"].confidence,
      ],
      ["Pass", "candidate"],
      path,
    );
  }
  const plain = makeRepo({ files: { "README.md": "# r\n" } });
  t.after(plain.cleanup);
  const git = (...args) =>
    execFileSync("git", args, { cwd: plain.root, encoding: "utf8" }).trim();
  git(
    "update-index",
    "--add",
    "--cacheinfo",
    `160000,${git("rev-parse", "HEAD")},vendor/lib`,
  );
  git("commit", "-q", "--no-verify", "-m", "chore: add submodule");
  assert.equal(
    gatherInProcess(plain.root, [
      "--harnesses",
      "claude-code",
      "--monorepo",
      "no",
    ]).verdicts["ships-agent-skills"].status,
    "Fail",
  );
});

test("ships-agent-skills: an Agent Plugins plugin.json, a Factory plugin and other harnesses' folders count", (t) => {
  const neutral = audit(t, {
    "plugins/review/plugin.json": '{"name":"review"}\n',
    "plugins/review/skills/check/SKILL.md": SKILL,
  });
  assert.deepEqual(neutral.skills_directory.shipped.plugins, [
    {
      dir: "plugins/review",
      count: 1,
      packages: ["plugins/review/skills/check"],
    },
  ]);
  assert.deepEqual(
    [
      neutral.verdicts["ships-agent-skills"].status,
      neutral.verdicts["ships-agent-skills"].confidence,
    ],
    ["Pass", "final"],
  );
  const factory = audit(t, {
    "p/.factory-plugin/plugin.json": '{"name":"p"}\n',
    "p/skills/x/SKILL.md": SKILL,
  });
  assert.deepEqual(
    factory.skills_directory.shipped.plugins.map((p) => p.dir),
    ["p"],
  );
  const copilot = audit(t, {
    "q/.plugin/plugin.json": '{"name":"q"}\n',
    "q/skills/x/SKILL.md": SKILL,
  });
  assert.deepEqual(
    copilot.skills_directory.shipped.plugins.map((p) => p.dir),
    ["q"],
  );
  for (const dir of [
    ".roo/skills",
    ".factory/skills",
    ".junie/skills",
    ".goose/skills",
    ".warp/skills",
  ]) {
    const f = audit(t, { [`${dir}/x/SKILL.md`]: SKILL });
    assert.deepEqual(
      [
        f.verdicts["ships-agent-skills"].status,
        f.verdicts["ships-agent-skills"].confidence,
      ],
      ["Pass", "final"],
      dir,
    );
  }
  const generic = audit(t, {
    "wp/plugin.json": '{"name":"wp"}\n',
    "wp/docs/x/SKILL.md": SKILL,
  });
  assert.deepEqual(generic.skills_directory.shipped.plugins, []);
});

test("ships-agent-skills: plugins enabled in Codex config are candidates; Devin and Copilot config isn't read", (t) => {
  const codex = audit(t, {
    ".codex/config.toml":
      '[plugins."review@acme"]\nenabled = true\n\n[plugins."off@acme"]\nenabled = false\n',
  });
  assert.deepEqual(codex.skills_directory.shipped.remote_plugins, [
    { plugin: "review@acme", source: ".codex/config.toml" },
  ]);
  assert.deepEqual(
    [
      codex.verdicts["ships-agent-skills"].status,
      codex.verdicts["ships-agent-skills"].confidence,
    ],
    ["Pass", "candidate"],
  );
  const devin = audit(t, {
    ".devin/config.json": JSON.stringify({ requiredPlugins: ["acme/review"] }),
    ".github/copilot/settings.json": JSON.stringify({
      enabledPlugins: { "x@y": true },
    }),
  });
  assert.deepEqual(devin.skills_directory.shipped.remote_plugins, []);
});

test("skill-descriptions and skills-versioned read the skills Check ships-agent-skills counts", (t) => {
  const f = audit(
    t,
    { ".cursor/skills/x/SKILL.md": SKILL },
    { ".cursor/skills/y/SKILL.md": SKILL },
  );
  assert.equal(f.verdicts["skills-versioned"].status, "Pass");
  assert.match(
    f.verdicts["skills-versioned"].evidence,
    /Not counted, untracked: \.cursor\/skills\/y\.$/,
  );
});
