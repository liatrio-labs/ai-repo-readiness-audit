import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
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

const { appliedConfig } = await lib("deterministic");
const { numberOf } = await lib("checks");
const SCAN = numberOf("secrets-scanning");

const SKIPS = {
  "coding-standards": { reason: "Agents read the wiki." },
  "coverage-floor": { reason: "Docs-only repo: no code to cover." },
  "secrets-scanning": {
    reason: "Secret scanning is enforced by the GitHub org.",
  },
};
const CONFIG = JSON.stringify({
  version: 1,
  answers: {
    harnesses: ["claude-code"],
    planning_workflow: "no",
    secret_scanning: "no",
    bogus: 1,
  },
  paths: { docs: ["handbook"], skills: { replace: [] }, ci: ["nope"] },
  skips: SKIPS,
});

function repo(t, files = {}) {
  const r = makeRepo({
    files: {
      "AGENTS.md": "# Agents\n",
      "handbook/README.md": "# Handbook\n",
      ...files,
    },
    symlinks: { "CLAUDE.md": "AGENTS.md" },
  });
  t.after(r.cleanup);
  return r.root;
}

const report = (cwd, args = []) =>
  spawnSync(process.execPath, [REPORT, ...args], { cwd, encoding: "utf8" });

function render(t, findings) {
  const dir = mkdtempSync(join(tmpdir(), "ai-readiness-render-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "audit.json"), JSON.stringify(findings));
  execFileSync(process.execPath, [RENDER, join(dir, "audit.json")], {
    stdio: "pipe",
  });
  return readFileSync(join(dir, "audit.html"), "utf8");
}

const UNDER_100_LINES = {
  id: "agents-md-under-100-lines",
  number: 11,
  section: "Wayfinding",
  title: "AGENTS.md is under 100 lines, counting @ imports",
  status: "Pass",
  evidence: "ok",
  remediation: null,
};
const SECRETS_SCANNING = {
  id: "secrets-scanning",
  number: SCAN,
  section: "Safe Passage",
  title: "Secrets scanning is active",
  status: "Fail",
  evidence: "No secret scanner found.",
  remediation: "Add gitleaks.",
  skip: { reason: "Secret scanning is enforced by the GitHub org." },
};

test("appliedConfig keeps only what the config changed", () => {
  const facts = {
    answers: { harnesses: ["cursor"], monorepo: "no", sdd: "no" },
    answer_sources: { harnesses: "flag", monorepo: null, sdd: "config" },
    config: {
      path: ".ai-readiness.jsonc",
      found: true,
      warnings: ["w"],
      paths: {
        docs: { paths: ["handbook"], replace: false },
        adr: { paths: [], replace: false },
        skills: { paths: [], replace: true },
      },
      skips: {
        "secrets-scanning": { reason: "a" },
        "coding-standards": { reason: "b" },
      },
    },
    verdicts: {
      "secrets-scanning": { status: "Fail", skip: { reason: "a" } },
      "agents-md-under-100-lines": { status: "Pass" },
    },
  };
  assert.deepEqual(appliedConfig(facts), {
    path: ".ai-readiness.jsonc",
    found: true,
    answers_applied: { sdd: "no" },
    paths_applied: {
      docs: { paths: ["handbook"], replace: false },
      skills: { paths: [], replace: true },
    },
    skips_applied: ["coding-standards", "secrets-scanning"],
    answer_discrepancies: [],
    warnings: ["w"],
  });
});

test("appliedConfig keeps a found config's path even when it changed nothing", () => {
  const paths = { docs: { paths: [], replace: false } };
  const config = { path: "x", paths, skips: {}, warnings: [] };
  const facts = (found) => ({
    answer_sources: { sdd: null },
    config: { ...config, found },
    verdicts: {},
  });
  assert.equal(appliedConfig(facts(true)).path, "x");
  assert.equal(appliedConfig(facts(false)), null);
  assert.deepEqual(
    appliedConfig({
      config: {
        path: "x",
        found: true,
        paths,
        skips: { "secrets-scanning": { reason: "a" } },
        warnings: [],
      },
    }).skips_applied,
    ["secrets-scanning"],
  );
  assert.equal(appliedConfig({}), null);
});

test("deterministic report keeps skipped verdicts and emits both summary views", (t) => {
  const root = repo(t, { ".ai-readiness.jsonc": CONFIG });
  const run = report(root, ["--monorepo", "no"]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(
    run.stderr,
    /deterministic-report: config: unknown key answers\.bogus \(ignored\)/,
  );
  assert.match(
    run.stderr,
    /deterministic-report: config: paths\.ci: "nope" does not exist/,
  );
  assert.match(run.stdout, /, 2 skipped by config\); wrote/);

  const json = JSON.parse(readFileSync(join(root, DEFAULT_JSON), "utf8"));
  const control = repo(t, {
    ".ai-readiness.jsonc": JSON.stringify({ ...JSON.parse(CONFIG), skips: {} }),
  });
  assert.equal(report(control, ["--monorepo", "no"]).status, 0);
  const plain = JSON.parse(readFileSync(join(control, DEFAULT_JSON), "utf8"));

  assert.equal(json.schema_version, 5);
  assert.equal(json.config.path, ".ai-readiness.jsonc");
  assert.equal(json.config.found, true);
  assert.deepEqual(json.config.answers_applied, {
    harnesses: ["claude-code"],
    planning_workflow: "no",
    secret_scanning: "no",
  });
  assert.deepEqual(json.config.paths_applied, {
    docs: { paths: ["handbook"], replace: false },
    skills: { paths: [], replace: true },
  });
  assert.deepEqual(json.config.skips_applied, [
    "coding-standards",
    "coverage-floor",
    "secrets-scanning",
  ]);
  assert.ok(json.config.warnings.length >= 2);

  for (const n of ["coverage-floor", "secrets-scanning"]) {
    const c = json.checks.find((x) => x.id === n);
    assert.deepEqual(c, {
      ...plain.checks.find((x) => x.id === n),
      skip: SKIPS[n],
    });
    assert.equal(c.status, "Fail");
  }
  assert.deepEqual(
    json.not_evaluated.find((x) => x.id === "coding-standards"),
    {
      ...plain.not_evaluated.find((x) => x.id === "coding-standards"),
      skip: SKIPS["coding-standards"],
    },
  );
  assert.ok(
    json.checks.every(
      (c) =>
        ["coverage-floor", "secrets-scanning"].includes(c.id) || !("skip" in c),
    ),
  );

  const s = json.summary;
  assert.equal(s.skipped, 2);
  assert.equal(s.pass + s.partial + s.fail + s.na + s.skipped, s.evaluated);
  assert.deepEqual(json.summary_without_skips, {
    pass: plain.summary.pass,
    partial: plain.summary.partial,
    fail: plain.summary.fail,
    na: plain.summary.na,
  });
  assert.equal(s.fail, plain.summary.fail - 2);
  assert.deepEqual(s.not_evaluated, plain.summary.not_evaluated);
  assert.match(
    s.narrative,
    /harnesses claude-code \(from config\); monorepo No\./,
  );
  assert.match(
    s.narrative,
    /2 evaluated checks skipped by \.ai-readiness\.jsonc and left out of these counts/,
  );

  const html = readFileSync(
    join(root, "docs/ai-native-audit.deterministic.html"),
    "utf8",
  );
  assert.match(html, /id="config" aria-label="Applied config"/);
  assert.match(
    html,
    new RegExp(
      `class="check s-fail is-skipped" data-check="${SCAN}"[^>]*data-status="fail"[^>]*id="check-${SCAN}">[\\s\\S]*?class="skip-chip[\\s\\S]*?Secret scanning is enforced`,
    ),
  );
  const coding = numberOf("coding-standards");
  assert.match(
    html,
    new RegExp(
      `data-check="${coding}"[^>]*id="check-${coding}">[\\s\\S]*?class="skip-chip[\\s\\S]*?Agents read the wiki\\.`,
    ),
  );
  assert.match(html, /id="view-all"/);
});

test("--fail-on ignores checks the config skips", (t) => {
  const args = [
    "--harnesses",
    "claude-code",
    "--monorepo",
    "no",
    "--fail-on",
    "fail",
  ];
  const bare = repo(t);
  assert.equal(report(bare, args).status, 4);
  const fails = JSON.parse(readFileSync(join(bare, DEFAULT_JSON), "utf8"))
    .checks.filter((c) => c.status === "Fail" && !c.skip)
    .map((c) => c.id);
  assert.ok(fails.length > 0);
  const skips = Object.fromEntries(
    fails.map((id) => [id, { reason: "Skipped for fail-on test." }]),
  );
  assert.equal(
    report(repo(t, { ".ai-readiness.jsonc": JSON.stringify({ skips }) }), args)
      .status,
    0,
  );
});

test("deterministic report without a config: no config block, no file written", (t) => {
  const root = repo(t);
  const run = report(root);
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(run.stdout, /template|skipped by config/);
  assert.equal(run.stderr, "");
  assert.equal(existsSync(join(root, ".ai-readiness.jsonc")), false);
  const json = JSON.parse(readFileSync(join(root, DEFAULT_JSON), "utf8"));
  assert.equal(json.config, null);
  assert.equal(json.summary.skipped, 0);
  assert.ok(json.checks.every((c) => !("skip" in c)));
  const { pass, partial, fail, na } = json.summary;
  assert.deepEqual(json.summary_without_skips, { pass, partial, fail, na });
});

test("an unparseable config exits 5 from deterministic-report", (t) => {
  const root = repo(t, { ".ai-readiness.jsonc": "{ not json" });
  const run = report(root);
  assert.equal(run.status, 5);
  assert.match(run.stderr, /cannot parse \.ai-readiness\.jsonc/);
});

test("renderer shows the applied-config panel with skips and their reasons", (t) => {
  const html = render(t, {
    scope: ["demo"],
    config: {
      path: "ci/audit.jsonc",
      found: true,
      answers_applied: { sdd: "no", monorepo: "no" },
      paths_applied: {
        docs: { paths: ["handbook", "wiki/eng"], replace: false },
        skills: { paths: [], replace: true },
      },
      skips_applied: ["secrets-scanning", "sca"],
      warnings: ['paths.ci: "nope" does not exist (ignored)'],
    },
    checks: [UNDER_100_LINES, SECRETS_SCANNING],
  });
  assert.match(
    html,
    /<section class="card config full-only" id="config" aria-label="Applied config">/,
  );
  assert.match(html, /<code class="config-path">ci\/audit\.jsonc<\/code>/);
  assert.match(html, /<dt>Config<\/dt><dd><a href="#config">ci\/audit\.jsonc/);
  assert.match(html, /<dt>SDD<\/dt><dd>no<\/dd><dt>Monorepo<\/dt><dd>No<\/dd>/);
  assert.match(
    html,
    /<code>handbook<\/code>, <code>wiki\/eng<\/code> <span class="config-mode">added/,
  );
  assert.match(
    html,
    /<code>skills<\/code><\/dt><dd>none <span class="config-mode">replaces built-in/,
  );
  assert.match(
    html,
    /<li><span class="config-status s-fail" title="Scanner verdict: Not yet"><svg class="ico"[^>]*><use href="#i-fail"\/><\/svg>/,
  );
  assert.match(
    html,
    /<details class="config-group config-skips">\s*<summary><h3>Skipped checks<\/h3><span class="config-count">\d+<\/span>/,
  );
  assert.match(
    html,
    new RegExp(
      `<h3>Skipped checks<\\/h3>[\\s\\S]*?href="#check-${SCAN}"><span class="check-num">#${SCAN}<\\/span> Secrets scanning is active<\\/a><span class="config-mode">Secret scanning is enforced by the GitHub org\\.`,
    ),
  );
  assert.match(
    html,
    new RegExp(
      `#${numberOf("sca")}<\\/span> <span class="config-mode">not in this report`,
    ),
  );
  assert.match(
    html,
    /Skipped checks keep the scanner's verdict and are left out of the scores/,
  );
  assert.match(
    html,
    /<details class="config-warnings" open>[\s\S]*?does not exist/,
  );
  assert.match(html, /Checks skipped in ci\/audit\.jsonc keep their verdict/);
});

test("renderer marks a skipped check and keeps the scanner's verdict", (t) => {
  const html = render(t, {
    checks: [
      UNDER_100_LINES,
      SECRETS_SCANNING,
      {
        ...UNDER_100_LINES,
        id: "other-check",
        number: 13,
        title: "Other",
        skip: { reason: "Not ours." },
      },
    ],
  });
  assert.match(
    html,
    new RegExp(
      `<li class="check s-fail is-skipped" data-check="${SCAN}"[^>]*data-status="fail"[^>]*id="check-${SCAN}">\\s*<span class="pill s-fail">[\\s\\S]*?Not yet<\\/span>`,
    ),
  );
  assert.match(
    html,
    /<h4>Secrets scanning is active<\/h4>\s*<span class="skip-chip s-skipped"[^>]*>[\s\S]*?Skipped<\/span><span class="skip-chip-reason">Secret scanning is enforced by the GitHub org\.<\/span><\/span>[\s\S]*?<\/div>/,
  );
  assert.match(
    html,
    new RegExp(
      `<article class="criterion all-skipped">[\\s\\S]*?data-check="${SCAN}"`,
    ),
  );
  assert.match(html, /class="seg s-skipped"/);
  assert.match(
    html,
    new RegExp(`data-check="${SCAN}"[\\s\\S]*?Add gitleaks\\.`),
  );
  assert.match(html, /<li class="check s-pass" data-check="11"/);
  assert.match(html, /aria-label="Applied config"/);
  assert.match(html, /\.ai-readiness\.jsonc/);
});

test("renderer switches the scores between skips applied and all checks", (t) => {
  const html = render(t, { checks: [UNDER_100_LINES, SECRETS_SCANNING] });
  assert.match(
    html,
    /<input type="radio" name="view" id="view-skips" checked><label for="view-skips">Skips applied<\/label>/,
  );
  assert.match(
    html,
    /<input type="radio" name="view" id="view-all"><label for="view-all">All checks<\/label>/,
  );
  assert.match(
    html,
    /hero-value"><span class="v-skips">100%<\/span><span class="v-all">50%<\/span>/,
  );
  assert.match(
    html,
    /hero-note"><span class="v-skips">1 check · 1 skipped<\/span><span class="v-all">2 checks<\/span>/,
  );
  assert.match(
    html,
    /Not yet<\/span>\s*<span class="tile-value"><span class="v-skips">0<\/span><span class="v-all">1<\/span>/,
  );
  assert.match(
    html,
    /<span class="phase-pct"><span class="v-skips">—<\/span><span class="v-all">0%<\/span>/,
  );
  assert.match(
    html,
    /<span class="phase-sub"><span class="v-skips">0 checks · 1 skipped<\/span><span class="v-all">1 check<\/span>/,
  );
  assert.match(
    html,
    /:root:has\(#view-all:checked\) \.v-all \{ display: contents; \}/,
  );
});

test("both views count checks[], and a summary that disagrees is reported on stderr", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ai-readiness-render-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, "audit.json"),
    JSON.stringify({
      summary: { pass: 4, partial: 0, fail: 0, na: 0 },
      summary_without_skips: { pass: 4, partial: 0, fail: 4, na: 0 },
      checks: [UNDER_100_LINES, SECRETS_SCANNING],
    }),
  );
  const run = spawnSync(process.execPath, [RENDER, join(dir, "audit.json")], {
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  const html = readFileSync(join(dir, "audit.html"), "utf8");
  assert.match(
    html,
    /hero-value"><span class="v-skips">100%<\/span><span class="v-all">50%<\/span>/,
  );
  assert.match(
    html,
    /Not yet<\/span>\s*<span class="tile-value"><span class="v-skips">0<\/span><span class="v-all">1<\/span>/,
  );
  assert.match(
    run.stderr,
    /summary counts disagree with checks\[\]; using checks\[\] \(pass 4 → 1\)/,
  );
  assert.match(
    run.stderr,
    /summary_without_skips counts disagree with checks\[\]; using checks\[\] \(pass 4 → 1, fail 4 → 1\)/,
  );
});

test("renderer lists answers that don't match the scan", (t) => {
  const html = render(t, {
    config: {
      path: ".ai-readiness.jsonc",
      found: true,
      answers_applied: {},
      paths_applied: {},
      skips_applied: [],
      warnings: [],
      answer_discrepancies: [
        {
          key: "sdd",
          answer: "no",
          source: "config",
          found: ["docs/specs/"],
          note: "Spec files are committed.",
        },
        {
          key: "harnesses",
          answer: ["cursor"],
          source: "flag",
          found: "CLAUDE.md",
        },
      ],
    },
    checks: [UNDER_100_LINES],
  });
  assert.match(html, /<h3>Answers that don't match the scan<\/h3>/);
  assert.match(
    html,
    /<strong>SDD<\/strong>\s*<span>Answer: no <span class="config-mode">\(config\)<\/span><\/span>\s*<span>Scan found: docs\/specs\/<\/span>\s*<span class="config-mode">Spec files are committed\.<\/span>/,
  );
  assert.match(
    html,
    /<strong>Harnesses<\/strong>\s*<span>Answer: cursor <span class="config-mode">\(flag\)<\/span><\/span>\s*<span>Scan found: CLAUDE\.md<\/span><\/li>/,
  );
  assert.match(
    html,
    /Nothing in this file changed the results; see the notes below\./,
  );
  assert.doesNotMatch(html, /id="view-all"/);
});

test("renderer shows warnings alone when the config changed nothing", (t) => {
  const many = Array.from({ length: 7 }, (_, i) => `warning ${i}`);
  const html = render(t, {
    config: {
      path: ".ai-readiness.jsonc",
      found: true,
      answers_applied: {},
      paths_applied: {},
      skips_applied: [],
      warnings: many,
    },
    checks: [UNDER_100_LINES],
  });
  assert.match(
    html,
    /Nothing in this file changed the results; the notes below explain what was ignored/,
  );
  assert.match(html, /<details class="config-warnings">\s*<summary>7 warnings/);
  assert.doesNotMatch(html, /class="config-grid"|Checks skipped in/);
});

test("renderer omits the panel and the switch for old JSON and for an empty config block", (t) => {
  const old = render(t, { scope: ["demo"], checks: [UNDER_100_LINES] });
  const empty = render(t, {
    config: {
      path: ".ai-readiness.jsonc",
      found: true,
      answers_applied: {},
      paths_applied: {},
      skips_applied: [],
      warnings: [],
    },
    checks: [UNDER_100_LINES],
  });
  for (const html of [old, empty]) {
    assert.doesNotMatch(
      html,
      /aria-label="Applied config"|<span class="skip-chip |<dt>Config<\/dt>|Checks skipped in|id="view-all"|class="v-skips"/,
    );
    assert.match(
      html,
      /data-check="11"[^>]*data-status="pass"[^>]*id="check-11"/,
    );
    assert.match(html, /hero-value">100%</);
  }
});
