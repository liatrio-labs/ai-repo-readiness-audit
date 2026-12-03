import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  configTemplate,
  fillSkip,
  saveSkip,
  parseJsonc,
} from "../../ai-repo-readiness-audit/scripts/lib/config.mjs";

test("fillSkip adds, updates, and clears a skip while keeping the template shell", () => {
  const base = configTemplate();
  const added = fillSkip(base, "strict-types", "Org enforces this.");
  assert.equal(added.changed, true);
  assert.equal(
    parseJsonc(added.text).skips["strict-types"].reason,
    "Org enforces this.",
  );
  assert.match(added.text, /Pre-flight answers/);

  const updated = fillSkip(added.text, "strict-types", "Updated reason.");
  assert.equal(
    parseJsonc(updated.text).skips["strict-types"].reason,
    "Updated reason.",
  );

  const cleared = fillSkip(updated.text, "strict-types", null);
  assert.equal(cleared.changed, true);
  assert.equal(parseJsonc(cleared.text).skips["strict-types"], undefined);
});

test("saveSkip creates .ai-readiness.jsonc when missing", () => {
  const dir = mkdtempSync(join(tmpdir(), "config-skip-"));
  try {
    const r = saveSkip(dir, null, "strict-types", "n/a here");
    assert.equal(r.status, "saved");
    assert.equal(r.created, true);
    const text = readFileSync(join(dir, ".ai-readiness.jsonc"), "utf8");
    assert.equal(parseJsonc(text).skips["strict-types"].reason, "n/a here");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
