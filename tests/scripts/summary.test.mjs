import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "./helpers.mjs";

const SUMMARY = join(REPO_ROOT, "ai-repo-readiness-audit/scripts/summary.mjs");
const RENDER = join(
  REPO_ROOT,
  "ai-repo-readiness-audit/scripts/render-report.mjs",
);
const FIXTURE = join(
  REPO_ROOT,
  "tests/scripts/fixtures/render-report/audit.json",
);

function setup(
  t,
  findings = JSON.parse(readFileSync(FIXTURE, "utf8")),
  { html = true } = {},
) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "summary-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "docs"));
  const json = join(dir, "docs/ai-native-audit.json");
  writeFileSync(json, JSON.stringify(findings));
  if (html) spawnSync(process.execPath, [RENDER, json], { encoding: "utf8" });
  return dir;
}

const run = (dir, args) =>
  spawnSync(process.execPath, [SUMMARY, ...args], {
    cwd: dir,
    encoding: "utf8",
  });

test("exit codes: 1 without args or with a missing file, 2 for invalid JSON", (t) => {
  const dir = setup(t);
  assert.equal(run(dir, []).status, 1);
  assert.equal(run(dir, ["docs/missing.json"]).status, 1);
  writeFileSync(join(dir, "bad.json"), "{");
  assert.equal(run(dir, ["bad.json"]).status, 2);
});

test("the summary shows the score, stage, counts, phases and report path, and fits a narrow window", (t) => {
  const dir = setup(t);
  const r = run(dir, ["docs/ai-native-audit.json"]);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trimEnd().split("\n");
  for (const l of lines) {
    assert.ok([...l].length <= 50, `too wide: ${l}`);
    assert.doesNotMatch(l, /\s$/, `trailing space: ${l}`);
  }
  assert.match(r.stdout, /AI READINESS AUDIT · fixture-repo\n ━+\n/);
  assert.match(r.stdout, /Score +█+░+ +50%/);
  assert.match(r.stdout, /Well along/);
  assert.match(r.stdout, /✔ 2 pass +◐ 2 partial +✘ 2 fail +– 1 n\/a/);
  assert.match(r.stdout, /Foundations +█{13} +100% +0 to fix/);
  assert.match(r.stdout, /Tight Loops +░{13} +0% +1 to fix/);
  assert.match(
    r.stdout,
    /\n Open the report in a browser:\n docs\/ai-native-audit\.html\n/,
  );
  assert.doesNotMatch(r.stdout, /WHAT NEXT|remediation/i);
  assert.match(
    r.stdout,
    / docs\/ai-native-audit\.html\n docs\/ai-native-audit\.json\n$/,
  );
  assert.doesNotMatch(r.stdout, /\b(fixed|added|changed)\b/i);
});

test("skipped and not-evaluated checks get their own line, and stay out of the score", (t) => {
  const findings = JSON.parse(readFileSync(FIXTURE, "utf8"));
  findings.checks.find((c) => c.status === "Fail").skip = {
    reason: "not ours",
  };
  findings.config = { path: ".ai-readiness.jsonc" };
  findings.not_evaluated = [
    { number: 31, title: "Docs keep pace", note: "judgment" },
  ];
  const r = run(setup(t, findings), ["docs/ai-native-audit.json"]);
  assert.match(r.stdout, /⊘ 1 skipped in \.ai-readiness\.jsonc/);
  assert.match(r.stdout, /1 not evaluated \(script-only report\)/);
  assert.match(r.stdout, /✘ 1 fail/);
  assert.match(r.stdout, /Score +█+░+ +60%/);
});

test("--opened drops the nudge to open the report, and still gives its path", (t) => {
  const dir = setup(t);
  const r = run(dir, ["docs/ai-native-audit.json", "--opened"]);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /Open the report/);
  assert.match(
    r.stdout,
    /\n docs\/ai-native-audit\.html\n docs\/ai-native-audit\.json\n$/,
  );
});

test("with no HTML report, the summary gives only the JSON path", (t) => {
  const dir = setup(t, undefined, { html: false });
  const out = run(dir, ["docs/ai-native-audit.json"]).stdout;
  assert.doesNotMatch(out, /Open the report|\.html/);
  assert.match(out, /\n docs\/ai-native-audit\.json\n$/);
});

test("the summary has no opener of its own: --open is an unknown flag", (t) => {
  const r = run(setup(t), ["docs/ai-native-audit.json", "--open"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unknown flag --open/);
});

test("--top lists the report's Fix next picks in the same order", (t) => {
  const dir = setup(t);
  const r = run(dir, ["docs/ai-native-audit.json", "--top"]);
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(join(dir, "docs/ai-native-audit.html"), "utf8");
  const cards = [
    ...html.matchAll(/<article class="fix-card[^"]*">[\s\S]*?<h3>#(\d+) /g),
  ].map((m) => m[1]);
  const listed = [...r.stdout.matchAll(/^\d+\. #(\d+) /gm)].map((m) => m[1]);
  assert.equal(listed.length, 3);
  assert.deepEqual(listed, cards);
});
