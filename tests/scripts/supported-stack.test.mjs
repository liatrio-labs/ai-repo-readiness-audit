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
  DOC_PATH,
  render,
} from "../../.github/scripts/lib/supported-stack.mjs";

const SCRIPT = ".github/scripts/supported-stack.mjs";

test("the supported stack page matches the detectors' tables", () => {
  assert.equal(
    readFileSync(join(REPO_ROOT, DOC_PATH), "utf8"),
    render(),
    `${DOC_PATH} is out of date. Run: node ${SCRIPT}`,
  );
});

test("--check fails on a stale page and passes once it is rewritten", (t) => {
  const root = mkdtempSync(join(tmpdir(), "stack-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of [
    ".github/scripts",
    "ai-repo-readiness-audit/scripts",
    "docs",
  ])
    cpSync(join(REPO_ROOT, dir), join(root, dir), { recursive: true });
  const run = (...args) =>
    spawnSync(process.execPath, [join(root, SCRIPT), ...args], {
      encoding: "utf8",
    });
  writeFileSync(join(root, DOC_PATH), "# Supported stack\n");
  const stale = run("--check");
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /out of date/);
  assert.equal(run().status, 0);
  assert.equal(run("--check").status, 0);
});
