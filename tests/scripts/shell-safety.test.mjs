import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeRepo, REPO_ROOT } from "./helpers.mjs";

const SCRIPTS = join(REPO_ROOT, "ai-repo-readiness-audit/scripts");
const skill = `---\nname: hostile\ndescription: hostile skill\n---\n\n# hostile\n`;

function pwned(dir) {
  return readdirSync(dir, { recursive: true }).filter((p) =>
    /(^|\/)pwned/.test(p),
  );
}

test("hostile file names in the audited repo are never executed", (t) => {
  const repo = makeRepo({
    files: {
      "README.md": "# r\n",
      "$(touch pwned1)": "x\n",
      "; touch pwned2": "x\n",
      "`touch pwned3`": "x\n",
      "--output=pwned4": "x\n",
      "src/$(touch pwned5).js": "export const a = 1;\n",
      ".agents/skills/$(touch pwned6)/SKILL.md": skill,
      "--output=src/SKILL.md": skill,
      "docs/$(touch pwned8).md": "# doc\n",
      "docs/ai-native-audit$(touch pwned9).json": "{}\n",
      "docs/ai-native-audit--output=pwned10.json": "{}\n",
    },
  });
  t.after(repo.cleanup);
  const before = pwned(SCRIPTS);

  const out = execFileSync(process.execPath, [join(SCRIPTS, "audit.mjs")], {
    cwd: repo.root,
    encoding: "utf8",
  });
  const facts = JSON.parse(out);

  assert.deepEqual(pwned(repo.root), []);
  assert.deepEqual(pwned(SCRIPTS), before);
  assert.equal(existsSync(join(repo.root, "src/SKILL.md")), false);
  const skills = facts.skill_packages.packages;
  assert.deepEqual(skills.map((p) => p.path).sort(), [
    "--output=src",
    ".agents/skills/$(touch pwned6)",
  ]);
  for (const p of skills) {
    assert.equal(p.git_tracked, true, p.path);
    assert.match(p.last_commit_iso ?? "", /^\d{4}-/, p.path);
  }
});

test("scripts run git only as execFileSync with an argv array, never through a shell", () => {
  for (const rel of readdirSync(SCRIPTS, { recursive: true }).filter((p) =>
    p.endsWith(".mjs"),
  )) {
    const src = readFileSync(join(SCRIPTS, rel), "utf8");
    const uses = src
      .split("\n")
      .filter((l) => /["'`](?:node:)?child_process["'`]/.test(l));
    for (const line of uses) {
      assert.equal(
        line,
        `import { execFileSync } from "node:child_process";`,
        rel,
      );
    }
    if (uses.length)
      assert.doesNotMatch(
        src,
        /\bshell\s*:(?!\s*false\b)/,
        `${rel} passes a shell option`,
      );
  }
});
