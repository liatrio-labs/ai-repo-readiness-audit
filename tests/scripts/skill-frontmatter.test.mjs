import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "./helpers.mjs";

const PACKAGES = ["ai-repo-readiness-audit"];

for (const pkg of PACKAGES) {
  test(`${pkg}/SKILL.md frontmatter is valid plain YAML`, () => {
    const text = readFileSync(join(REPO_ROOT, pkg, "SKILL.md"), "utf8");
    const fm = text.match(/^---\n([\s\S]*?)\n---\n/);
    assert.ok(fm, "frontmatter block");
    const fields = Object.fromEntries(
      fm[1]
        .split("\n")
        .map((l) => l.match(/^(\w[\w-]*):\s*(.*)$/))
        .filter(Boolean)
        .map((m) => [m[1], m[2]]),
    );
    assert.equal(fields.name, pkg);
    assert.ok(fields.description, "description");
    assert.ok(
      fields.description.length <= 1024,
      `description is ${fields.description.length} chars`,
    );
    for (const [key, value] of Object.entries(fields)) {
      if (/^["']/.test(value)) continue;
      assert.ok(
        !/:\s/.test(value) && !/\s#/.test(value),
        `${key}: unquoted value contains ": " or " #"`,
      );
    }
  });
}
