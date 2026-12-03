import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT, lib, makeRepo } from "./helpers.mjs";

const REPORT = join(
  REPO_ROOT,
  "ai-repo-readiness-audit/scripts/deterministic-report.mjs",
);
const RENDER = join(
  REPO_ROOT,
  "ai-repo-readiness-audit/scripts/render-report.mjs",
);
const DEFAULT_JSON = "docs/ai-native-audit.deterministic.json";
const DEFAULT_HTML = "docs/ai-native-audit.deterministic.html";
const GATED = [
  "long-form-doc-references",
  "nested-agents-md",
  "skills-in-every-harness",
];
const { CHECK_IDS: ALL, byOrder, numberOf } = await lib("checks");
const deterministic = await lib("deterministic");

function fixture(t) {
  const repo = makeRepo({
    files: {
      "AGENTS.md": "# Agents\n",
      "package.json": '{"name":"fixture"}\n',
    },
    symlinks: { "CLAUDE.md": "AGENTS.md" },
  });
  t.after(repo.cleanup);
  return repo.root;
}

function runReport(cwd, args = []) {
  const stdout = execFileSync(process.execPath, [REPORT, ...args], {
    cwd,
    encoding: "utf8",
  });
  return {
    stdout,
    json: JSON.parse(readFileSync(join(cwd, DEFAULT_JSON), "utf8")),
    html: readFileSync(join(cwd, DEFAULT_HTML), "utf8"),
  };
}

const rows = (report) =>
  [...report.checks, ...report.not_evaluated].sort(byOrder);
const ids = (report) => rows(report).map((c) => c.id);
const notEvaluatedReason = (report, id) =>
  report.not_evaluated.find((s) => s.id === id)?.reason;

test("rows take their section name, title and ARM criterion from checks.json", () => {
  const { rowOf } = deterministic;
  assert.deepEqual(rowOf("strict-types"), {
    id: "strict-types",
    number: numberOf("strict-types"),
    section: "Tight Loops",
    title: "Strict type settings",
    arm: { phase: "tight-loops", criterion: "Type safety" },
  });
  assert.equal(rowOf("agents-md-only-instruction-file").section, "Wayfinding");
  assert.equal(rowOf("secrets-out-of-code").section, "Safe Passage");
  assert.equal(rowOf("agents-in-history").section, "Momentum");
});

test("without answers: only final verdicts are scored and gated checks are not evaluated", (t) => {
  const { json } = runReport(fixture(t));
  assert.equal(json.mode, "deterministic");
  assert.equal(json.schema_version, 5);
  assert.match(json.skill_version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(ids(json), ALL);
  assert.deepEqual(
    rows(json).map((c) => c.number),
    ALL.map((_, i) => i + 1),
  );
  for (const n of GATED)
    assert.equal(notEvaluatedReason(json, n), "candidate", `check ${n}`);
  assert.match(
    json.not_evaluated.find((s) => s.id === "long-form-doc-references").note,
    /--harnesses/,
  );
  assert.equal(notEvaluatedReason(json, "agent-tool-hooks"), "candidate");
  assert.doesNotMatch(
    json.not_evaluated.find((s) => s.id === "agent-tool-hooks").note,
    /--harnesses/,
  );
  assert.equal(notEvaluatedReason(json, "coding-standards"), "judgment");
  assert.ok(Object.values(json.answers).every((v) => v === null));
  assert.equal(json.is_monorepo, null);

  const s = json.summary;
  assert.equal(s.evaluated, json.checks.length);
  assert.equal(s.pass + s.partial + s.fail + s.na, s.evaluated);
  assert.equal(s.skipped, 0);
  assert.equal(
    Object.values(s.not_evaluated).reduce((a, b) => a + b),
    json.not_evaluated.length,
  );
  assert.match(s.narrative, /\d+ not evaluated \(/);
  assert.match(s.narrative, /harnesses not passed; monorepo not passed/);
});

test("with answers: the gated checks become final and are scored", (t) => {
  const { json } = runReport(fixture(t), [
    "--harnesses",
    "claude-code",
    "--monorepo",
    "no",
  ]);
  const scored = json.checks.map((c) => c.id);
  for (const n of GATED) assert.ok(scored.includes(n), `check ${n} scored`);
  assert.equal(notEvaluatedReason(json, "agent-tool-hooks"), "candidate");
  assert.deepEqual(json.target_harnesses, ["claude-code"]);
  assert.equal(json.is_monorepo, false);
  assert.match(json.summary.narrative, /harnesses claude-code; monorepo No/);
});

test("--include-candidates attaches unconfirmed verdicts without scoring them", (t) => {
  const { json, html } = runReport(fixture(t), ["--include-candidates"]);
  const refs = json.not_evaluated.find(
    (s) => s.id === "long-form-doc-references",
  );
  assert.ok(refs.candidate?.status);
  assert.ok(!json.checks.some((c) => c.id === "long-form-doc-references"));
  assert.match(html, /Unconfirmed candidate/);
});

test("two runs on the same commit are identical apart from generated_at", (t) => {
  const root = fixture(t);
  const a = runReport(root, ["--harnesses", "claude-code", "--monorepo", "no"]);
  const b = runReport(root, ["--harnesses", "claude-code", "--monorepo", "no"]);
  const strip = (j) => ({ ...j, generated_at: null });
  assert.deepEqual(strip(a.json), strip(b.json));
  const dropDate = (h) => h.replace(/<dt>Generated<\/dt><dd>[^<]*<\/dd>/, "");
  assert.equal(dropDate(a.html), dropDate(b.html));
});

test("default output leaves a full audit's docs/ai-native-audit.json alone", (t) => {
  const root = fixture(t);
  const full = '{"mode":"full"}\n';
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "docs/ai-native-audit.json"), full);
  const { stdout } = runReport(root);
  assert.equal(
    readFileSync(join(root, "docs/ai-native-audit.json"), "utf8"),
    full,
  );
  assert.ok(!existsSync(join(root, "docs/ai-native-audit.html")));
  assert.match(stdout, /checks evaluated/);
});

test("--out writes JSON and HTML to the given path", (t) => {
  const root = fixture(t);
  const out = mkdtempSync(join(tmpdir(), "ai-readiness-out-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  execFileSync(
    process.execPath,
    [REPORT, "--out", join(out, "nested/report.json")],
    { cwd: root, stdio: "pipe" },
  );
  assert.ok(existsSync(join(out, "nested/report.json")));
  assert.ok(existsSync(join(out, "nested/report.html")));
});

test("--fail-on exits 4 when an evaluated check fails, and bad flags exit 1", (t) => {
  const root = fixture(t);
  const run = (args) =>
    spawnSync(process.execPath, [REPORT, ...args], {
      cwd: root,
      encoding: "utf8",
    });
  assert.equal(run(["--fail-on", "fail"]).status, 4);
  assert.equal(run(["--fail-on", "sometimes"]).status, 1);
  assert.equal(run(["--nope"]).status, 1);
});

test("renderer greys out not-evaluated checks and keeps them out of scores", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ai-readiness-render-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, "audit.json");
  const output = join(dir, "audit.html");
  writeFileSync(
    input,
    JSON.stringify({
      mode: "deterministic",
      generated_at: "2026-10-28T00:00:00.000Z",
      scope: ["fixture"],
      target_harnesses: [],
      summary: { pass: 1, partial: 0, fail: 0, na: 0 },
      checks: [
        {
          id: "agents-md-under-100-lines",
          number: 12,
          section: "Wayfinding",
          title: "Under 100 lines, counting @ imports",
          status: "Pass",
          evidence: "ok",
          remediation: null,
        },
      ],
      not_evaluated: [
        {
          id: "destructive-action-guardrails",
          number: 40,
          section: "Wayfinding",
          title: "Destructive ops",
          reason: "candidate",
          note: "Needs AI review.",
        },
      ],
    }),
  );
  execFileSync(process.execPath, [RENDER, input, output], { stdio: "pipe" });
  const html = readFileSync(output, "utf8");

  assert.match(html, /class="check s-not-evaluated" data-check="40"/);
  assert.match(html, /Not evaluated/);
  assert.match(html, /hero-value">100%/);
  assert.match(html, /1 of 2 checks evaluated/);
  assert.match(html, /<h2>Wayfinding<\/h2>/);
  assert.match(html, /1 check · 1 not evaluated/);
  assert.match(html, /Harnesses<\/dt><dd>not passed/);
  assert.doesNotMatch(html, /id="view-all"|<span class="skip-chip /);
});

test("renderer still reads skipped[] from schema 2 deterministic JSON", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ai-readiness-render-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, "audit.json");
  writeFileSync(
    input,
    JSON.stringify({
      schema_version: 2,
      mode: "deterministic",
      summary: {
        pass: 1,
        partial: 0,
        fail: 0,
        na: 0,
        skipped: { candidate: 1 },
      },
      checks: [
        {
          id: "agents-md-under-100-lines",
          number: 12,
          section: "Wayfinding",
          title: "Under 100 lines, counting @ imports",
          status: "Pass",
          evidence: "ok",
          remediation: null,
        },
      ],
      skipped: [
        {
          id: "destructive-action-guardrails",
          number: 40,
          section: "Wayfinding",
          title: "Destructive ops",
          reason: "candidate",
          note: "Needs AI review.",
        },
      ],
    }),
  );
  execFileSync(process.execPath, [RENDER, input], { stdio: "pipe" });
  const html = readFileSync(join(dir, "audit.html"), "utf8");
  assert.match(html, /class="check s-not-evaluated" data-check="40"/);
  assert.match(html, /1 of 2 checks evaluated/);
  assert.doesNotMatch(
    html,
    /<span class="skip-chip |class="check [^"]*is-skipped/,
  );
});

test("renderer output for a full audit has no not-evaluated state", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ai-readiness-render-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, "audit.json");
  writeFileSync(
    input,
    JSON.stringify({
      checks: [
        {
          id: "agents-md-under-100-lines",
          number: 12,
          section: "Wayfinding",
          title: "Under 100 lines, counting @ imports",
          status: "Pass",
          evidence: "ok",
          remediation: null,
        },
      ],
    }),
  );
  execFileSync(process.execPath, [RENDER, input], { stdio: "pipe" });
  const html = readFileSync(join(dir, "audit.html"), "utf8");
  assert.doesNotMatch(html, /s-not-evaluated"|not evaluated/);
});

test("renderer headline counts come from checks[], and a disagreeing summary is reported on stderr", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ai-readiness-render-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const check = (number, status) => ({
    number,
    section: "Wayfinding",
    title: `Check ${number}`,
    status,
    evidence: "ok",
    remediation: null,
  });
  const checks = [
    check("agents-md-non-discoverable", "Pass"),
    check("domain-glossary", "Fail"),
    check("long-form-doc-references", "Fail"),
  ];
  const render = (summary) => {
    const input = join(dir, "audit.json");
    writeFileSync(input, JSON.stringify({ summary, checks }));
    const run = spawnSync(process.execPath, [RENDER, input], {
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    return {
      html: readFileSync(join(dir, "audit.html"), "utf8"),
      stderr: run.stderr,
    };
  };
  const tile = (html, label) =>
    html.match(
      new RegExp(`${label}</span>\\s*<span class="tile-value">(\\d+)<`),
    )?.[1];

  const wrong = render({
    pass: 3,
    partial: 0,
    fail: 0,
    na: 0,
    narrative: "Kept narrative.",
  });
  assert.match(wrong.html, /hero-value">33%/);
  assert.match(wrong.html, /hero-note">3 checks</);
  assert.equal(tile(wrong.html, "Pass"), "1");
  assert.equal(tile(wrong.html, "Not yet"), "2");
  assert.match(wrong.html, /Kept narrative\./);
  assert.doesNotMatch(wrong.html, /disagree/);
  assert.match(
    wrong.stderr,
    /summary counts disagree with checks\[\].*pass 3 → 1, fail 0 → 2/,
  );

  const right = render({ pass: 1, partial: 0, fail: 2, na: 0 });
  assert.match(right.html, /hero-value">33%/);
  assert.equal(right.stderr, "");
});
