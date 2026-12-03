import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { lib } from "./helpers.mjs";

const {
  extractFrontmatterField,
  detectSkillPackages,
  checkSkillsDir,
  SKILL_SEARCH_ROOTS,
} = await lib("detectors/skills");
const {
  detectSpecs,
  specDirs,
  planningMentions,
  planningReadOrder,
  SPEC_DIR_CANDIDATES,
} = await lib("detectors/specs");

const START = process.cwd();
const noSymlinks =
  process.platform === "win32" && "symlinks need privileges on Windows";

function inDir(t, files = {}, links = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ai-readiness-skills-specs-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  for (const [path, target] of Object.entries(links)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    symlinkSync(target, join(dir, path));
  }
  process.chdir(dir);
  t.after(() => {
    process.chdir(START);
    rmSync(dir, { recursive: true, force: true });
  });
}

const skill = (name, description = `Use ${name}.`) =>
  `---\nname: ${name}\n${description === null ? "" : `description: ${description}\n`}---\n# ${name}\n`;

test("extractFrontmatterField reads quoted and unquoted values", () => {
  const fm =
    "---\nname: plain\ntitle: \"double quoted\"\nalias: 'single quoted'\nempty:\n---\n# body\n";
  assert.equal(extractFrontmatterField(fm, "name"), "plain");
  assert.equal(extractFrontmatterField(fm, "title"), "double quoted");
  assert.equal(extractFrontmatterField(fm, "alias"), "single quoted");
  assert.equal(extractFrontmatterField(fm, "empty"), "");
});

test("extractFrontmatterField folds > scalars and keeps | scalars' lines", () => {
  for (const marker of [">", ">-", ">+"]) {
    const fm = `---\nname: x\ndescription: ${marker}\n  Reviews pull requests\n  for security.\nversion: 1\n---\n`;
    assert.equal(
      extractFrontmatterField(fm, "description"),
      "Reviews pull requests for security.",
      marker,
    );
  }
  for (const marker of ["|", "|-"]) {
    const fm = `---\ndescription: ${marker}\n  line one\n  line two\nname: x\n---\n`;
    assert.equal(
      extractFrontmatterField(fm, "description"),
      "line one\nline two",
      marker,
    );
  }
});

test("extractFrontmatterField gives null for a missing field or no frontmatter", () => {
  assert.equal(
    extractFrontmatterField("---\nname: x\n---\n", "description"),
    null,
  );
  assert.equal(extractFrontmatterField("# Title\n\nname: x\n", "name"), null);
  assert.equal(
    extractFrontmatterField(
      "---\nname: x\n---\ndescription: later\n",
      "description",
    ),
    null,
  );
  assert.equal(
    extractFrontmatterField("---\nnamespace: z\n---\n", "name"),
    null,
  );
});

test("detectSkillPackages finds packages under each search root", (t) => {
  assert.deepEqual(SKILL_SEARCH_ROOTS.slice(0, 4), [
    ".github/skills",
    ".claude/skills",
    "skills",
    ".agents/skills",
  ]);
  assert.ok(
    SKILL_SEARCH_ROOTS.includes(".cursor/skills") &&
      SKILL_SEARCH_ROOTS.includes(".roo/skills"),
  );
  for (const root of SKILL_SEARCH_ROOTS) {
    inDir(t, {
      [`${root}/review/SKILL.md`]: skill("review"),
      [`${root}/notes/README.md`]: "# not a skill\n",
    });
    const pkgs = detectSkillPackages();
    assert.deepEqual(
      pkgs.map((p) => p.path),
      [`${root}/review`],
      root,
    );
    assert.deepEqual(
      [
        pkgs[0].skill_md_path,
        pkgs[0].name,
        pkgs[0].description,
        pkgs[0].has_description,
        pkgs[0].skill_md_line_count,
      ],
      [`${root}/review/SKILL.md`, "review", "Use review.", true, 5],
      root,
    );
  }
});

test("detectSkillPackages finds top-level packages, but not in dot dirs, node_modules or vendor", (t) => {
  inDir(t, {
    "ai-repo-readiness-audit/SKILL.md": skill("ai-repo-readiness-audit"),
    ".github/SKILL.md": skill("github-root"),
    ".hidden/SKILL.md": skill("hidden"),
    "node_modules/SKILL.md": skill("dep"),
    "vendor/SKILL.md": skill("vendored"),
    "docs/guide.md": "# not a skill\n",
  });
  assert.deepEqual(
    detectSkillPackages()
      .map((p) => p.path)
      .sort(),
    [".github", "ai-repo-readiness-audit"],
  );
});

test("detectSkillPackages looks one level into a root, and marks missing descriptions", (t) => {
  inDir(t, {
    "skills/no-desc/SKILL.md": skill("no-desc", null),
    "skills/group/nested/SKILL.md": skill("nested"),
  });
  const pkgs = detectSkillPackages();
  assert.deepEqual(
    pkgs.map((p) => [p.path, p.has_description, p.description]),
    [["skills/no-desc", false, null]],
  );
});

test("detectSkillPackages counts each SKILL.md body and flags stubs", (t) => {
  const fm = (n) => `---\nname: ${n}\ndescription: The ${n} skill.\n---\n`;
  inDir(t, {
    ".agents/skills/deploy/SKILL.md": `${fm("deploy")}# Deploy\n\n1. Run make release.\n2. Watch the dashboard.\n`,
    ".agents/skills/empty/SKILL.md": fm("empty"),
    ".agents/skills/filler/SKILL.md": `${fm("filler")}# Filler\n\nFollow best practices.\n`,
    ".agents/skills/todo/SKILL.md": `${fm("todo")}- TODO\nComing soon: the release steps.\n`,
    ".agents/skills/real-bp/SKILL.md": `${fm("real-bp")}Follow our team best practices in docs/conventions.md: name handlers verb_noun, return Result, never panic in lib code.\n`,
    ".agents/skills/api/SKILL.md": `${fm("api")}Follow our API best practices in docs/api.md.\n`,
    ".agents/skills/long/SKILL.md": `${fm("long")}Best practices for this repo: every handler returns a typed Result and logs its request id.\n`,
  });
  const by = Object.fromEntries(
    detectSkillPackages().map((p) => [p.name, [p.body_lines, p.stub]]),
  );
  assert.deepEqual(by, {
    deploy: [2, false],
    empty: [0, true],
    filler: [1, true],
    todo: [2, true],
    "real-bp": [1, false],
    api: [1, false],
    long: [1, false],
  });
});

test("an empty skill is a stub with CR line endings or spaces after the opening fence", (t) => {
  inDir(t, {
    ".agents/skills/cr/SKILL.md":
      "---\rname: cr\rdescription: The cr skill.\r---\r",
    ".agents/skills/spaces/SKILL.md":
      "---  \nname: spaces\ndescription: The spaces skill.\n---\n",
  });
  const by = Object.fromEntries(
    detectSkillPackages().map((p) => [p.name, [p.body_lines, p.stub]]),
  );
  assert.deepEqual(by, { cr: [0, true], spaces: [0, true] });
});

test("checkSkillsDir lists .agents/skills packages with their descriptions", (t) => {
  inDir(t, {
    ".agents/skills/a/SKILL.md": skill("a"),
    ".agents/skills/b/SKILL.md": skill("b", null),
    ".agents/skills/c/README.md": "# no SKILL.md\n",
  });
  const { agents_skills_dir: d, claude_skills_symlink: c } = checkSkillsDir();
  assert.deepEqual(
    [d.exists, d.path, d.skill_count, d.all_have_descriptions],
    [true, ".agents/skills", 2, false],
  );
  assert.deepEqual(
    d.skills.map((s) => [s.path, s.name, s.has_description]).sort(),
    [
      [".agents/skills/a", "a", true],
      [".agents/skills/b", "b", false],
    ],
  );
  assert.deepEqual(c, {
    exists: false,
    is_symlink: false,
    symlink_target: null,
    points_to_agents_skills: false,
  });
});

test("checkSkillsDir: all_have_descriptions needs at least one skill", (t) => {
  inDir(t, { ".agents/skills/a/SKILL.md": skill("a") });
  assert.equal(checkSkillsDir().agents_skills_dir.all_have_descriptions, true);
});

test("checkSkillsDir with no .agents/skills", (t) => {
  inDir(t, { "README.md": "# r\n" });
  const { agents_skills_dir: d, claude_skills_symlink: c } = checkSkillsDir();
  assert.deepEqual(
    [d.exists, d.path, d.skill_count, d.all_have_descriptions, d.skills],
    [false, ".agents/skills", 0, false, []],
  );
  assert.equal(c.exists, false);
});

test(
  "checkSkillsDir: .claude/skills as a symlink to .agents/skills",
  { skip: noSymlinks },
  (t) => {
    inDir(
      t,
      { ".agents/skills/a/SKILL.md": skill("a") },
      { ".claude/skills": "../.agents/skills" },
    );
    assert.deepEqual(checkSkillsDir().claude_skills_symlink, {
      exists: true,
      is_symlink: true,
      symlink_target: "../.agents/skills",
      points_to_agents_skills: true,
    });
  },
);

test(
  "checkSkillsDir: .claude/skills as a symlink elsewhere",
  { skip: noSymlinks },
  (t) => {
    inDir(
      t,
      {
        ".agents/skills/a/SKILL.md": skill("a"),
        "other/a/SKILL.md": skill("a"),
      },
      { ".claude/skills": "../other" },
    );
    const c = checkSkillsDir().claude_skills_symlink;
    assert.deepEqual(
      [c.exists, c.is_symlink, c.symlink_target, c.points_to_agents_skills],
      [true, true, "../other", false],
    );
  },
);

test("checkSkillsDir: .claude/skills as a real directory", (t) => {
  inDir(t, {
    ".agents/skills/a/SKILL.md": skill("a"),
    ".claude/skills/a/SKILL.md": skill("a"),
  });
  const c = checkSkillsDir().claude_skills_symlink;
  assert.deepEqual(
    [c.exists, c.is_symlink, c.symlink_target, c.points_to_agents_skills],
    [true, false, null, false],
  );
});

const twoSpecs = (root) => ({
  [`${root}/01-login/spec.md`]: "# Login\n",
  [`${root}/02-logout/spec.md`]: "# Logout\n",
});

test("detectSpecs finds two spec subdirs with markdown under each candidate root", (t) => {
  assert.deepEqual(SPEC_DIR_CANDIDATES, [
    "docs/specs",
    "docs/spec",
    "specs",
    "spec",
    ".specs",
  ]);
  for (const root of SPEC_DIR_CANDIDATES) {
    inDir(t, twoSpecs(root));
    const specs = detectSpecs();
    assert.deepEqual(
      [
        specs.detected,
        specs.root,
        specs.subdir_count,
        specs.tool,
        specs.source,
      ],
      [true, root, 2, "generic", "built-in"],
      root,
    );
  }
});

test("detectSpecs tries the candidates in order", (t) => {
  inDir(t, { ...twoSpecs("specs"), ...twoSpecs("docs/spec") });
  assert.equal(detectSpecs().root, "docs/spec");
});

test("detectSpecs needs two spec subdirs with markdown under a generic root", (t) => {
  inDir(t, {
    "docs/specs/01-login/spec.md": "# Login\n",
    "docs/specs/02-empty/notes.txt": "x\n",
  });
  assert.equal(detectSpecs().detected, false);
});

test("detectSpecs counts markdown one level down, and names Liatrio-style dirs", (t) => {
  inDir(t, {
    "docs/specs/01-spec-login/01-spec-login.md": "# Login\n",
    "docs/specs/02-spec-logout/proofs/02-proof.md": "proof\n",
  });
  assert.deepEqual(
    [detectSpecs().tool, detectSpecs().subdir_count],
    ["liatrio", 2],
  );
});

test("detectSpecs names Liatrio specs by their file names too", (t) => {
  inDir(t, {
    "docs/specs/login/01-tasks-login.md": "- [ ] 1.0\n",
    "docs/specs/logout/notes.md": "# Notes\n",
  });
  assert.equal(detectSpecs().tool, "liatrio");
});

test("detectSpecs with nothing found lists where it looked", (t) => {
  inDir(t, { "README.md": "# r\n" });
  assert.deepEqual(detectSpecs(), {
    detected: false,
    root: null,
    subdir_count: 0,
    tool: null,
    source: null,
    searched: ["docs/specs", "specs", ".kiro/specs", "openspec"],
  });
});

test("specDirs lists a root's subdirs, and OpenSpec's specs and changes without the archive", (t) => {
  inDir(t, {
    "docs/specs/b/spec.md": "",
    "docs/specs/a/spec.md": "",
    "docs/specs/file.md": "",
    "openspec/specs/auth/spec.md": "",
    "openspec/changes/add-2fa/tasks.md": "",
    "openspec/changes/archive/old/tasks.md": "",
  });
  assert.deepEqual(specDirs("docs/specs", "generic"), [
    "docs/specs/a",
    "docs/specs/b",
  ]);
  assert.deepEqual(specDirs("openspec", "openspec"), [
    "openspec/specs/auth",
    "openspec/changes/add-2fa",
  ]);
  assert.deepEqual(specDirs("missing", "generic"), []);
});

test("planningMentions finds where plans live and when to write one, in any tool", (t) => {
  const lines = [
    "We follow spec-driven development.",
    "Write specs before code.",
    "Specs live in specs/ by feature.",
    "Use the SDD skills.",
    "The plan goes in docs/plans/.",
    "Our tests cover the specs.",
  ];
  inDir(t, {
    ...Object.fromEntries(lines.map((l, i) => [`d${i}.md`, `# Doc\n${l}\n`])),
    "CONTRIBUTING.md":
      "# Contributing\n\nEach feature starts as a Jira epic with a plan.\n\n```\nplan in a template folder\n```\nSee scripts/sdd.mjs.\n",
  });
  const { mentions: hits, files_read } = planningMentions(
    [...lines.map((_, i) => `d${i}.md`), "CONTRIBUTING.md", "missing.md"],
    "specs",
  );
  assert.equal(files_read, 7, "a missing file isn't counted");
  assert.deepEqual(
    hits.map((h) => [h.file, h.line, h.match]),
    [
      ["d0.md", 2, "spec-driven"],
      ["d1.md", 2, "specs"],
      ["d2.md", 2, "specs/"],
      ["d3.md", 2, "SDD"],
      ["d4.md", 2, "plan"],
      ["d5.md", 2, "specs"],
      ["CONTRIBUTING.md", 3, "Jira"],
    ],
  );
  assert.equal(hits[0].text, "We follow spec-driven development.");
});

test("planningMentions matches a nested root as a path, gives 2 hits a file and stops at eight", (t) => {
  inDir(
    t,
    Object.fromEntries(
      Array.from({ length: 6 }, (_, i) => [
        `d${i}.md`,
        ["See docs/specs for features.", "SDD applies.", "SDD again."].join(
          "\n",
        ),
      ]),
    ),
  );
  const out = planningMentions(
    Array.from({ length: 6 }, (_, i) => `d${i}.md`),
    "docs/specs",
  );
  assert.equal(out.mentions.length, 8);
  assert.deepEqual(
    [out.mentions[0].line, out.mentions[0].match, out.mentions[1].match],
    [1, "docs/specs", "SDD"],
  );
  assert.ok(
    out.mentions.every((m) => m.line <= 2),
    "no third hit from one file",
  );
  assert.equal(
    out.files_unread,
    2,
    "the 8-hit cap stopped before the last two files",
  );
});

test("planningMentions reads at most 400 files and counts the rest as unread", (t) => {
  const files = Object.fromEntries(
    Array.from({ length: 450 }, (_, i) => [
      `a/${String(i).padStart(3, "0")}.md`,
      "# Notes\n",
    ]),
  );
  inDir(t, {
    ...files,
    "z/CONTRIBUTING.md": "Before implementing, write a plan in docs/plans/.\n",
  });
  const out = planningMentions(
    [...Object.keys(files), "z/CONTRIBUTING.md"],
    null,
  );
  assert.deepEqual(
    [out.mentions, out.files_read, out.files_unread],
    [[], 400, 51],
  );
});

test("planningReadOrder puts key docs, .github and docs/ first and skips changelogs", () => {
  assert.deepEqual(
    planningReadOrder([
      "pkg/README.md",
      "CHANGELOG.md",
      "notes.md",
      "docs/x.md",
      "History.md",
      "README.md",
      ".github/CONTRIBUTING.md",
      "NEWS",
      "docs/RELEASES.md",
      "src/a.js",
    ]),
    [
      "README.md",
      ".github/CONTRIBUTING.md",
      "docs/x.md",
      "notes.md",
      "pkg/README.md",
    ],
  );
});
