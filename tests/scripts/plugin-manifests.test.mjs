import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "./helpers.mjs";
import {
  CLAUDE_MARKETPLACE,
  CODEX_MARKETPLACE,
  CODEX_PLUGIN,
  MANIFESTS,
  SKILL_DIR,
  readSkill,
  render,
  staleManifests,
  writeManifests,
} from "../../.github/scripts/lib/plugin-manifests.mjs";

const SCRIPT = join(REPO_ROOT, ".github/scripts/plugin-manifests.mjs");
const read = (root, path) => JSON.parse(readFileSync(join(root, path), "utf8"));

function skillCopy(t) {
  const root = mkdtempSync(join(tmpdir(), "plugin-manifests-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(
    join(REPO_ROOT, SKILL_DIR, "SKILL.md"),
    join(root, SKILL_DIR, "SKILL.md"),
    { recursive: true },
  );
  return root;
}

test("the committed manifests match what the script writes", () => {
  assert.deepEqual(
    staleManifests(),
    [],
    "run: node .github/scripts/plugin-manifests.mjs",
  );
  assert.deepEqual(Object.keys(render()), MANIFESTS);
  const check = spawnSync(process.execPath, [SCRIPT, "--check"], {
    encoding: "utf8",
  });
  assert.equal(check.status, 0, check.stderr);
});

test("each manifest carries the skill's own name, description and version", () => {
  const skill = readSkill();
  const claude = read(REPO_ROOT, CLAUDE_MARKETPLACE);
  assert.equal(claude.plugins.length, 1);
  const [entry] = claude.plugins;
  assert.equal(entry.name, skill.name);
  assert.equal(entry.description, skill.description);
  assert.equal(entry.version, skill.version);
  assert.equal(claude.name, read(REPO_ROOT, CODEX_MARKETPLACE).name);

  const codex = read(REPO_ROOT, CODEX_PLUGIN);
  assert.equal(codex.name, skill.name);
  assert.equal(codex.version, skill.version);
  assert.equal(codex.description, skill.description);
  assert.ok(
    skill.description.startsWith(skill.summary) && skill.summary.endsWith("."),
    skill.summary,
  );
  assert.equal(codex.interface.shortDescription, skill.summary);
});

test("every source and skills path lands on the skill's SKILL.md", () => {
  const [entry] = read(REPO_ROOT, CLAUDE_MARKETPLACE).plugins;
  for (const s of entry.skills)
    assert.ok(
      existsSync(join(REPO_ROOT, entry.source, s, "SKILL.md")),
      `${entry.source} + ${s}`,
    );
  const [codexEntry] = read(REPO_ROOT, CODEX_MARKETPLACE).plugins;
  const pluginRoot = join(REPO_ROOT, codexEntry.source.path);
  assert.ok(
    existsSync(join(pluginRoot, CODEX_PLUGIN)),
    "the Codex plugin root holds .codex-plugin/plugin.json",
  );
  const { skills } = read(REPO_ROOT, CODEX_PLUGIN);
  assert.notEqual(skills.replace(/\/$/, ""), ".");
  assert.ok(existsSync(join(pluginRoot, skills, "SKILL.md")), skills);
});

test("a changed SKILL.md makes the manifests stale until they're rewritten", (t) => {
  const root = skillCopy(t);
  assert.deepEqual(
    staleManifests(root),
    MANIFESTS,
    "missing manifests count as stale",
  );
  assert.deepEqual(writeManifests(root), MANIFESTS);
  assert.deepEqual(staleManifests(root), []);
  assert.deepEqual(
    writeManifests(root),
    [],
    "an up-to-date run writes nothing",
  );

  const path = join(root, SKILL_DIR, "SKILL.md");
  writeFileSync(
    path,
    readFileSync(path, "utf8").replace(
      /^ {2}version: .*$/m,
      '  version: "9.8.7"',
    ),
  );
  assert.deepEqual(staleManifests(root), [CLAUDE_MARKETPLACE, CODEX_PLUGIN]);
  writeManifests(root);
  assert.equal(read(root, CODEX_PLUGIN).version, "9.8.7");
  assert.equal(read(root, CLAUDE_MARKETPLACE).plugins[0].version, "9.8.7");
});

test("a SKILL.md without a version or description is refused, not written as blanks", (t) => {
  const root = skillCopy(t);
  const path = join(root, SKILL_DIR, "SKILL.md");
  const text = readFileSync(path, "utf8");
  writeFileSync(path, text.replace(/^ {2}version: .*\n/m, ""));
  assert.throws(() => render(root), /no metadata\.version/);
  writeFileSync(path, text.replace(/^description: .*\n/m, ""));
  assert.throws(() => render(root), /no one-line "description:"/);
});
