import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "./helpers.mjs";
import {
  parseSkillVersion,
  readSkillVersion,
  setSkillVersion,
} from "../../ai-repo-readiness-audit/scripts/lib/skill-version.mjs";
import {
  CODEX_PLUGIN,
  staleManifests,
} from "../../.github/scripts/lib/plugin-manifests.mjs";
import {
  SKILL_FILES,
  bump,
  bumpForMessages,
  bumpFromLog,
  bumpType,
  currentVersion,
  nextVersion,
} from "../../.github/scripts/lib/bump-version.mjs";

const BUMP = join(REPO_ROOT, ".github/scripts/bump-version.mjs");
const skill = (meta) =>
  `---\nname: x\ndescription: y\n${meta}---\n\n# X\n\nversion: "9.9.9" in the body is not the version.\n`;

test("every skill package carries the same MAJOR.MINOR.PATCH version", () => {
  assert.deepEqual(SKILL_FILES, ["ai-repo-readiness-audit/SKILL.md"]);
  const versions = SKILL_FILES.map((f) => readSkillVersion(join(REPO_ROOT, f)));
  for (const v of versions) assert.match(v ?? "", /^\d+\.\d+\.\d+$/);
  assert.equal(
    new Set(versions).size,
    1,
    `versions differ: ${versions.join(", ")}`,
  );
  assert.equal(currentVersion(), versions[0]);
});

test("parseSkillVersion reads metadata.version from the frontmatter only", () => {
  assert.equal(
    parseSkillVersion(skill('metadata:\n  version: "1.2.3"\n')),
    "1.2.3",
  );
  assert.equal(
    parseSkillVersion(skill("metadata:\n  author: me\n  version: '0.10.0'\n")),
    "0.10.0",
  );
  assert.equal(
    parseSkillVersion(skill("metadata:\n  version: 2.0.1\n")),
    "2.0.1",
  );
  assert.equal(
    parseSkillVersion(
      skill('metadata:\n  version: "1.2.3"\n').replace(/\n/g, "\r\n"),
    ),
    "1.2.3",
  );
  assert.equal(parseSkillVersion(skill("")), null);
  assert.equal(parseSkillVersion(skill('version: "1.2.3"\n')), null);
  assert.equal(parseSkillVersion(skill('other:\n  version: "1.2.3"\n')), null);
  assert.equal(parseSkillVersion(skill('metadata:\n  version: "1.0"\n')), null);
  assert.equal(
    parseSkillVersion(skill('metadata:\n  version: "01.0.0"\n')),
    null,
  );
  assert.equal(parseSkillVersion("no frontmatter"), null);
  assert.equal(
    readSkillVersion(join(tmpdir(), "no-such-dir", "SKILL.md")),
    null,
  );
});

test("setSkillVersion changes only the version line, and refuses a file without one", () => {
  const before = skill('metadata:\n  author: me\n  version: "1.2.3"\n');
  const after = setSkillVersion(before, "1.3.0");
  assert.equal(after, before.replace('version: "1.2.3"', 'version: "1.3.0"'));
  assert.equal(parseSkillVersion(after), "1.3.0");
  assert.throws(
    () => setSkillVersion(skill(""), "1.0.0"),
    /no metadata\.version/,
  );
  assert.throws(() => setSkillVersion(before, "v1.0.0"), /MAJOR\.MINOR\.PATCH/);
});

test("bumpType reads the conventional-commit header: breaking → major, feat → minor, else patch", () => {
  assert.equal(bumpType("feat(ai-repo-readiness-audit): new check"), "minor");
  assert.equal(bumpType("Feat: capitalised still counts"), "minor");
  assert.equal(bumpType("fix(report): escape titles"), "patch");
  assert.equal(bumpType("docs: typo"), "patch");
  assert.equal(bumpType("chore(deps): bump"), "patch");
  assert.equal(bumpType("Update README.md"), "patch");
  assert.equal(bumpType(""), "patch");
  assert.equal(bumpType("feat(report)!: drop schema 1"), "major");
  assert.equal(bumpType("fix!: change exit codes"), "major");
  assert.equal(
    bumpType("fix(x): y\n\n* detail\n\nBREAKING CHANGE: audit JSON renamed"),
    "major",
  );
  assert.equal(bumpType("fix: y\n\nBREAKING-CHANGE: also a footer"), "major");
  assert.equal(bumpType("docs: explain BREAKING CHANGE: footers"), "patch");
});

test("nextVersion bumps one part and resets the ones after it", () => {
  assert.equal(nextVersion("1.2.3", "patch"), "1.2.4");
  assert.equal(nextVersion("1.2.3", "minor"), "1.3.0");
  assert.equal(nextVersion("1.2.3", "major"), "2.0.0");
  assert.equal(nextVersion("0.9.9", "minor"), "0.10.0");
  assert.throws(() => nextVersion("1.2", "patch"), /MAJOR\.MINOR\.PATCH/);
  assert.throws(() => nextVersion("1.2.3", "huge"), /one of/);
});

test("bumpForMessages bumps once per merge in order and skips release commits", () => {
  assert.deepEqual(
    bumpForMessages("1.0.0", ["fix(x): a (#2)", "feat(y): b (#3)"]),
    { to: "1.1.0", bumps: ["patch", "minor"] },
  );
  assert.deepEqual(bumpForMessages("1.1.0", ["feat: b", "fix: a"]).to, "1.2.1");
  assert.deepEqual(
    bumpForMessages("1.1.0", ["fix: a\n\nBREAKING CHANGE: x", "docs: d"]).to,
    "2.0.1",
  );
  assert.deepEqual(
    bumpForMessages("1.1.0", ["chore(release): v1.1.0", "", "  \n"]),
    { to: "1.1.0", bumps: [] },
  );
  assert.deepEqual(bumpForMessages("1.1.0", []), { to: "1.1.0", bumps: [] });
});

function copyRepo(t) {
  const root = mkdtempSync(join(tmpdir(), "bump-version-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const f of SKILL_FILES)
    cpSync(join(REPO_ROOT, f), join(root, f), { recursive: true });
  return root;
}

test("bump writes the new version to every SKILL.md and the plugin manifests", (t) => {
  const root = copyRepo(t);
  const from = currentVersion(root);
  const before = SKILL_FILES.map((f) => readFileSync(join(root, f), "utf8"));
  const { to } = bump("minor", root);
  assert.equal(to, nextVersion(from, "minor"));
  SKILL_FILES.forEach((f, i) => {
    assert.equal(
      readFileSync(join(root, f), "utf8"),
      before[i].replace(`version: "${from}"`, `version: "${to}"`),
      f,
    );
  });
  assert.deepEqual(staleManifests(root), []);
  assert.equal(
    JSON.parse(readFileSync(join(root, CODEX_PLUGIN), "utf8")).version,
    to,
  );
});

test("bumpFromLog writes the version only when there is a merge to release", (t) => {
  const root = copyRepo(t);
  const from = currentVersion(root);
  const before = readFileSync(join(root, SKILL_FILES[0]), "utf8");
  assert.deepEqual(bumpFromLog(["chore(release): v" + from, ""], root), {
    from,
    to: from,
    bumps: [],
  });
  assert.equal(readFileSync(join(root, SKILL_FILES[0]), "utf8"), before);
  const { to } = bumpFromLog(["fix: a", "feat: b"], root);
  assert.equal(to, nextVersion(nextVersion(from, "patch"), "minor"));
  for (const f of SKILL_FILES)
    assert.equal(readSkillVersion(join(root, f)), to, f);
});

test("bump refuses a SKILL.md with no version", (t) => {
  const root = copyRepo(t);
  const path = join(root, SKILL_FILES[0]);
  writeFileSync(
    path,
    readFileSync(path, "utf8").replace(/^ {2}version: .*\n/m, ""),
  );
  assert.throws(() => bump("patch", root), /no metadata\.version/);
});

test("the CLI prints the current version and rejects a bad bump", () => {
  const cur = spawnSync(process.execPath, [BUMP, "--current"], {
    encoding: "utf8",
  });
  assert.equal(cur.status, 0, cur.stderr);
  assert.equal(cur.stdout.trim(), currentVersion());
  const bad = spawnSync(process.execPath, [BUMP, "huge"], { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /usage/);
  const log = join(mkdtempSync(join(tmpdir(), "bump-log-")), "merges");
  writeFileSync(log, "chore(release): v1.0.0\n\0\n");
  const nothing = spawnSync(process.execPath, [BUMP, "--from-log", log], {
    encoding: "utf8",
    env: { ...process.env, GITHUB_OUTPUT: "" },
  });
  rmSync(join(log, ".."), { recursive: true, force: true });
  assert.equal(nothing.status, 0, nothing.stderr);
  assert.equal(nothing.stdout.trim(), currentVersion());
  assert.match(nothing.stderr, /nothing to release/);
  const env = { ...process.env };
  delete env.COMMIT_MESSAGE;
  const none = spawnSync(process.execPath, [BUMP], { encoding: "utf8", env });
  assert.equal(none.status, 1);
  assert.match(none.stderr, /COMMIT_MESSAGE/);
});
