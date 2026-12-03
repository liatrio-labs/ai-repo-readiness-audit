import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "./helpers.mjs";

const RENDER = join(
  REPO_ROOT,
  "ai-repo-readiness-audit/scripts/render-report.mjs",
);
const FIXTURE = join(
  REPO_ROOT,
  "tests/scripts/fixtures/render-report/audit.json",
);
const SNAPSHOT = join(
  REPO_ROOT,
  "tests/scripts/fixtures/render-report/audit.html",
);

function tmp(t) {
  const dir = mkdtempSync(join(tmpdir(), "render-report-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const render = (...args) =>
  spawnSync(process.execPath, [RENDER, ...args], { encoding: "utf8" });

function renderJson(t, findings) {
  const dir = tmp(t);
  const input = join(dir, "audit.json");
  writeFileSync(input, JSON.stringify(findings));
  const r = render(input, join(dir, "out.html"));
  assert.equal(r.status, 0, r.stderr);
  return readFileSync(join(dir, "out.html"), "utf8");
}
const fixture = () => JSON.parse(readFileSync(FIXTURE, "utf8"));
const stable = (html) =>
  html.replace(/(<dt>Generated<\/dt><dd>)[^<]*(<\/dd>)/, "$1(date)$2");
const tile = (html, label) =>
  Number(
    html.match(
      new RegExp(`${label}</span>\\s*<span class="tile-value">(\\d+)<`),
    )?.[1],
  );

test("exit codes: 1 without args or with an unreadable file, 2 for invalid JSON, 0 on success", (t) => {
  const dir = tmp(t);
  assert.equal(render().status, 1);
  assert.equal(render(join(dir, "missing.json")).status, 1);
  writeFileSync(join(dir, "bad.json"), "{ not json");
  const bad = render(join(dir, "bad.json"));
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /JSON parse error/);
  writeFileSync(join(dir, "ok.json"), "{}");
  assert.equal(
    render(join(dir, "ok.json"), join(dir, "ok-out.html")).status,
    0,
  );
});

test("without an output path it writes <input>.html next to the input", (t) => {
  const dir = tmp(t);
  writeFileSync(join(dir, "ai-native-audit.json"), readFileSync(FIXTURE));
  const r = render(join(dir, "ai-native-audit.json"));
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(dir, "ai-native-audit.html")));
  assert.match(r.stdout, /ai-native-audit\.html/);
});

test("golden snapshot: every status, several ARM phases, N/A, blocked and unmapped checks", (t) => {
  const html = stable(renderJson(t, fixture()));
  if (process.env.UPDATE_SNAPSHOTS) writeFileSync(SNAPSHOT, html);
  assert.ok(
    existsSync(SNAPSHOT),
    "no snapshot yet: run UPDATE_SNAPSHOTS=1 npm test",
  );
  assert.equal(
    html,
    readFileSync(SNAPSHOT, "utf8"),
    "HTML changed: review it, then run UPDATE_SNAPSHOTS=1 npm test",
  );
});

test("evidence, remediation and title are HTML-escaped", (t) => {
  const evil = `<script>alert("x")</script> & "quoted"`;
  const f = fixture();
  Object.assign(f.checks[0], {
    title: `T ${evil}`,
    evidence: `E ${evil}`,
    remediation: `R ${evil}`,
    why: `W ${evil}`,
  });
  f.summary.narrative = `N ${evil}`;
  const html = renderJson(t, f);
  assert.ok(!html.includes(evil), "raw payload reached the report");
  assert.ok(!html.includes(`alert("x")`), "a raw quote reached the report");
  const escaped =
    "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &quot;quoted&quot;";
  for (const prefix of ["T", "E", "R", "N", "W"])
    assert.ok(html.includes(`${prefix} ${escaped}`), prefix);
});

test("summary tiles match the scored checks[] statuses (N/A omitted)", (t) => {
  const f = fixture();
  const want = { Pass: 2, Partial: 2, "Not yet": 2 };
  for (const findings of [f, { ...f, summary: {} }]) {
    const html = renderJson(t, findings);
    for (const [l, n] of Object.entries(want))
      assert.equal(tile(html, l), n, l);
    assert.ok(Number.isNaN(tile(html, "N/A")), "N/A has no summary tile");
    assert.ok(
      !html.includes('data-filter="na"'),
      "N/A is not a bar/filter control",
    );
    assert.ok(
      !/<span class="legend-item"><span class="swatch s-na"><\/span>N\/A<\/span>/.test(
        html,
      ),
    );
  }
});

test("the header shows the skill version when the report has one", (t) => {
  const row = /<dt>Version<\/dt><dd>([^<]*)<\/dd>/;
  assert.equal(
    renderJson(t, { ...fixture(), skill_version: "1.4.2" }).match(row)?.[1],
    "v1.4.2",
  );
  assert.doesNotMatch(renderJson(t, fixture()), row);
});

test("missing narrative and target_harnesses don't crash", (t) => {
  const f = fixture();
  delete f.summary.narrative;
  delete f.target_harnesses;
  const html = renderJson(t, f);
  assert.match(html, /<dt>Harnesses<\/dt><dd>—<\/dd>/);
  assert.ok(!html.includes('class="narrative"'));
});

test("an N/A's remediation (a recommended check's tip) is labelled Suggestion, not Remediation", (t) => {
  const f = fixture();
  const i = f.checks.findIndex((c) => c.status === "N/A");
  Object.assign(f.checks[i], { remediation: "Optional: add a glossary." });
  const html = renderJson(t, f);
  assert.match(
    html,
    /<span class="fix-label">Suggestion<\/span><p>Optional: add a glossary\.<\/p>/,
  );
  assert.doesNotMatch(
    html,
    /<span class="fix-label">Remediation<\/span><p>Optional: add a glossary\./,
  );
});

test("the phase menu lists only the numbered phases shown, in order", (t) => {
  const f = fixture();
  f.config = {
    path: ".ai-readiness.jsonc",
    found: true,
    answers_applied: { monorepo: "no" },
  };
  const html = renderJson(t, f);
  assert.match(
    html,
    /id="config"/,
    "fixture should render an Applied config panel",
  );
  assert.match(
    html,
    /id="phase-unmapped"/,
    "fixture should render an Unmapped section",
  );
  const nav = html.match(
    /<nav class="phase-nav full-only" id="phase-nav" aria-label="Phases">([\s\S]*?)<\/nav>/,
  );
  assert.ok(nav, "no phase menu");
  const numbered = [
    ...html.matchAll(/<section class="phase full-only" id="(phase-\d+)"/g),
  ].map((m) => m[1]);
  const links = [...nav[1].matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  assert.ok(numbered.length > 1);
  assert.deepEqual(
    links,
    numbered,
    "only numbered phases: no overview, config or unmapped entries",
  );
  assert.equal((nav[1].match(/<li>/g) ?? []).length, numbered.length);
  assert.doesNotMatch(
    nav[1],
    /phase-nav-title|Overview|Applied config|Unmapped/,
  );
});

test("the phase menu takes no room: the page lays out as without it", (t) => {
  const html = renderJson(t, fixture());
  assert.doesNotMatch(html, /\.wrap \{[^}]*(1324px|padding-left: 268px)/);
  assert.doesNotMatch(html, /\.phase-nav \{[^}]*position: sticky/);
  assert.match(
    html,
    /body\.mode-full \.phase-nav \{[^}]*position: fixed;[^}]*opacity: 0; visibility: hidden; pointer-events: none;/,
  );
  assert.match(
    html,
    /body\.mode-full\.phase-nav-on \.phase-nav \{[^}]*opacity: 1; visibility: visible; pointer-events: auto;/,
  );
  assert.match(
    html,
    /body\.classList\.toggle\("phase-nav-on", full && navLinks\.length > 0 && !!journey && journey\.getBoundingClientRect\(\)\.bottom < 0\)/,
  );
  assert.ok(html.indexOf('id="phase-nav"') > html.indexOf('id="journey"'));
  assert.match(
    html,
    /body\.mode-fix-next \.phase-nav, body\.mode-full \.phase-nav \{ display: none !important; \}/,
  );
});

test("the phase menu has a layout for every width: panel, number rail, top bar", (t) => {
  const html = renderJson(t, fixture());
  const band = (q) =>
    html.match(
      new RegExp(
        `@media screen and ${q.replace(/[().]/g, "\\$&")} \\{([\\s\\S]*?)\\n  \\}\\n`,
      ),
    )?.[1];
  const wide = band("(min-width: 1528px)");
  const rail = band("(min-width: 1200px) and (max-width: 1527.98px)");
  const bar = band("(max-width: 1199.98px)");
  assert.ok(wide && rail && bar, "a width band is missing");
  assert.match(
    wide,
    /left: calc\(\(100vw - 1080px\) \/ 2 - 216px\); width: 200px;/,
  );
  assert.match(
    rail,
    /left: calc\(\(100vw - 1080px\) \/ 2 - 52px\); width: 44px;/,
  );
  assert.match(
    rail,
    /\.phase-nav-name, body\.mode-full \.phase-nav-pct \{ position: absolute; width: 1px; height: 1px; overflow: hidden; clip:/,
  );
  assert.match(
    html,
    /class="phase-nav-link" title="[^"]+"/,
    "rail entries get the phase name as a tooltip",
  );
  assert.match(bar, /top: 0; left: 0; right: 0;/);
  assert.match(
    bar,
    /\.phase-nav ol \{[^}]*flex-direction: row;[^}]*overflow-x: auto;/,
  );
  assert.match(
    bar,
    /body\.mode-full \.phase, body\.mode-full \.check \{ scroll-margin-top: 64px; \}/,
  );
});

test("no phase menu when no checks map to a phase", (t) => {
  const f = fixture();
  f.checks = [];
  const html = renderJson(t, f);
  assert.ok(!html.includes('id="phase-nav"'));
});

test("backtick spans in remediation and evidence render as inline code, still escaped", (t) => {
  const f = fixture();
  const i = f.checks.findIndex((c) => c.status === "Fail");
  Object.assign(f.checks[i], {
    remediation:
      "Run `tsc --noEmit` in pre-commit; keep `<b>` and a lone ` backtick as text.",
    evidence: "`npm test` runs the tests.",
  });
  const html = renderJson(t, f);
  assert.match(
    html,
    /<p>Run <code>tsc --noEmit<\/code> in pre-commit; keep <code>&lt;b&gt;<\/code> and a lone ` backtick as text\.<\/p>/,
  );
  assert.match(
    html,
    /<p class="evidence"><code>npm test<\/code> runs the tests\.<\/p>/,
  );
  assert.ok(
    !html.includes("<code><b></code>"),
    "code span content must stay escaped",
  );
});

test("Fix next cards stack the Remediation label above the text", (t) => {
  const html = renderJson(t, fixture());
  assert.match(html, /\.fix-card \.fix \{[^}]*flex-direction: column/);
});

test("every remediation has a copy button that copies its raw text, escaped in the attribute", (t) => {
  const f = fixture();
  const i = f.checks.findIndex((c) => c.status === "Fail");
  f.checks[i].remediation = 'Run `tsc --noEmit`; keep "<b>" & quotes.';
  f.checks[f.checks.findIndex((c) => c.status === "N/A")].remediation =
    "Optional: add a glossary.";
  const html = renderJson(t, f);
  const blocks = html.match(/<div class="fix">/g) ?? [];
  const buttons = html.match(/<button type="button" class="fix-copy"/g) ?? [];
  assert.ok(blocks.length > 0);
  assert.equal(
    buttons.length,
    blocks.length,
    "one copy button per remediation block",
  );
  assert.ok(
    html.includes(
      'data-copy="Run `tsc --noEmit`; keep &quot;&lt;b&gt;&quot; &amp; quotes."',
    ),
    "raw text, backticks kept, HTML-escaped",
  );
  assert.match(
    html,
    /aria-label="Copy suggestion"/,
    "an N/A's suggestion is labelled as such",
  );
  assert.match(
    html,
    /\.fix-copy \{ position: absolute; top: 4px; right: 4px;/,
    "sits in the block's top-right corner",
  );
  assert.match(
    html,
    /@media print \{[^]*?\.fix-copy[^{]*\{ display: none/,
    "hidden in print",
  );
});

test("Fail/Partial rows get hidden Doesn't apply controls keyed by check id; Pass/N/A do not", (t) => {
  const html = renderJson(t, fixture());
  assert.match(html, /\.skip-action \{ display: none; \}/);
  assert.match(html, /html\.interactive-skips \.skip-action/);
  // Custom display must not override the closed-dialog UA rule.
  assert.match(html, /\.skip-dialog:not\(\[open\]\) \{ display: none; \}/);
  // Skips-applied view collapses skipped rows to the title line.
  assert.match(
    html,
    /\.check\.is-skipped \.why,\s*\.check\.is-skipped \.evidence,\s*\.check\.is-skipped \.how-scored,\s*\.check\.is-skipped \.fix \{ display: none; \}/,
  );
  assert.match(
    html,
    /:root:has\(#view-all:checked\) \.check\.is-skipped \.why,\s*:root:has\(#view-all:checked\) \.check\.is-skipped \.evidence,\s*:root:has\(#view-all:checked\) \.check\.is-skipped \.how-scored,\s*:root:has\(#view-all:checked\) \.check\.is-skipped \.fix \{ display: revert; \}/,
  );
  assert.match(
    html,
    /<dialog class="skip-dialog" id="skip-dialog" aria-labelledby="skip-dialog-title">/,
  );
  assert.doesNotMatch(html, /<dialog[^>]*\bopen\b/);
  assert.match(html, /\/api\/capabilities/);
  assert.match(html, /data-check-id="strict-types"/);
  assert.match(html, /data-skip-mark="strict-types"[^>]*>Doesn't apply</);
  assert.match(html, /data-skip-mark="agents-md-only-instruction-file"/);
  // Pass / N/A rows have data-check-id but no skip-action control.
  const passChunk = html.slice(
    html.indexOf('data-check-id="front-door-readme"'),
    html.indexOf('data-check-id="agents-md-only-instruction-file"'),
  );
  assert.doesNotMatch(passChunk, /skip-action/);
  const naChunk = html.slice(
    html.indexOf('data-check-id="agents-in-history"'),
    html.indexOf('data-check-id="unmapped-check"'),
  );
  assert.doesNotMatch(naChunk, /skip-action/);
});

test("each check is listed and counted once, under its criterion in checks.json", async (t) => {
  const { CHECKS, numberOf } = await import(
    join(REPO_ROOT, "ai-repo-readiness-audit/scripts/lib/checks.mjs")
  );
  const checks = CHECKS.map(({ id }) => ({
    id,
    number: numberOf(id),
    title: `Check ${id}`,
    status: "Pass",
    evidence: "e",
  }));
  const html = renderJson(t, { summary: {}, checks });
  for (const { id } of CHECKS)
    assert.equal(
      html.split(`data-check="${numberOf(id)}"`).length - 1,
      1,
      `check ${id}`,
    );
  const phaseCounts = [
    ...html.matchAll(/<span class="phase-sub">(\d+) checks?</g),
  ].map((m) => Number(m[1]));
  assert.equal(
    phaseCounts.reduce((a, b) => a + b, 0),
    CHECKS.length,
  );
  const criterionOf = (id) =>
    html
      .slice(0, html.indexOf(`data-check="${numberOf(id)}"`))
      .match(/.*<h3>([^<]+)<\/h3>/s)[1];
  for (const c of CHECKS)
    assert.equal(criterionOf(c.id), c.criterion, `check ${c.id}`);
  assert.doesNotMatch(html, /crit-id|Anchor|Incomplete/);
});

test("actionable UX: Fix next default, filters, why, and collapsed Pass/N/A", (t) => {
  const html = renderJson(t, fixture());
  assert.match(html, /class="mode-fix-next"/);
  assert.match(html, /id="theme-toggle"/);
  assert.match(html, /--pass: #3d7c3a/);
  assert.match(html, /--partial: #9a6540/);
  assert.match(html, /--not-yet: #6f6c64/);
  assert.match(html, /--na: #7a7873/);
  assert.match(html, /--pass: #74b86a/);
  assert.match(html, /--not-yet: #a8a49c/);
  assert.match(html, /ai-readiness-theme/);
  assert.match(html, /id="fix-next"/);
  assert.match(html, /Do these three now/);
  assert.match(html, /Stay on path/);
  assert.match(html, /data-filter="fail"/);
  assert.match(html, /class="why"/);
  assert.match(html, /collapsed-bucket/);
  assert.match(html, /class="phase full-only"/);
  const withWhy = fixture();
  withWhy.checks[0].why = "Custom why for agents.";
  const custom = renderJson(t, withWhy);
  assert.ok(custom.includes("Custom why for agents."));
});

test("explain UX: method chip and collapsed Checked/Found/Verdict (#8)", (t) => {
  const f = fixture();
  Object.assign(f.checks[0], {
    id: "front-door-readme",
    number: 1,
    method: "script",
    why: "Front door matters.",
    checked: "Root README*",
    found: "README.md: 18 lines",
    verdict_why: "≥15 → Pass",
  });
  f.checks.push({
    id: "smoke-tests",
    number: 3,
    section: "Foundations",
    title: "Smoke tests verify the app runs",
    status: "Partial",
    evidence: "start only",
    method: "hybrid",
    why: "Need a real smoke.",
    checked: "smoke signals",
    found: "documented start only",
    verdict_why: "Script Partial; AI kept it.",
    remediation: "Add a smoke test.",
    arm: { phase: "foundations", criterion: "Clone-to-running path" },
  });
  f.checks.push({
    id: "retired-spec-check",
    number: 74,
    section: "Handoff",
    title: "Specs are treated as executable artifacts",
    status: "Partial",
    evidence: "soft contracts",
    method: "ai",
    why: "Specs must be the contract.",
    checked: "AGENTS.md + sdd_specs",
    found: "informal contracts",
    verdict_why: "AI: soft contracts → Partial",
    remediation: "Enforce update-or-flag.",
    arm: { phase: "handoff", criterion: "Well-shaped tickets" },
  });
  const html = renderJson(t, f);
  assert.match(html, /data-method="script"/);
  assert.match(html, /data-method="hybrid"/);
  assert.match(html, /data-method="ai"/);
  assert.match(html, /class="method script"/);
  assert.match(html, /class="method hybrid"/);
  assert.match(html, /class="method ai"/);
  assert.match(html, /class="how-scored"/);
  assert.match(html, /Show what we checked/);
  assert.match(html, /<dt>Checked<\/dt><dd>Root README\*<\/dd>/);
  assert.match(html, /<dt>Found<\/dt><dd>README\.md: 18 lines<\/dd>/);
  assert.match(html, /<dt>Verdict<\/dt><dd>≥15 → Pass<\/dd>/);
  assert.ok(html.includes("✨"), "AI/hybrid sparkle mark");
  assert.doesNotMatch(html, /<details class="how-scored" open/);
  const bare = fixture();
  bare.checks[0].id = "front-door-readme";
  bare.checks[0].title = "Front-door README";
  const enriched = renderJson(t, bare);
  assert.match(enriched, /data-method="script"/);
  assert.match(enriched, /Show what we checked/);
});

test("the header shows the run's model, run time and engine, and older reports without a run block omit them", (t) => {
  const html = renderJson(t, fixture());
  assert.match(html, /<dt>Model<\/dt><dd>test-model<\/dd>/);
  assert.match(html, /<dt>Run time<\/dt><dd>4m 12s<\/dd>/);
  assert.match(html, /<dt>Engine<\/dt><dd>1111111<\/dd>/);

  const noCommit = renderJson(t, {
    ...fixture(),
    engine_commit: null,
    run: { ...fixture().run, model: null, duration_seconds: 3725 },
  });
  assert.match(noCommit, /<dt>Model<\/dt><dd>not recorded<\/dd>/);
  assert.match(noCommit, /<dt>Run time<\/dt><dd>1h 2m<\/dd>/);
  assert.doesNotMatch(noCommit, /<dt>Engine<\/dt>/);

  const { run: _run, ...older } = fixture();
  assert.ok(older.engine_commit);
  const old = renderJson(t, older);
  assert.doesNotMatch(old, /<dt>(Model|Run time|Engine)<\/dt>/);
});

test("Fix-next and check rows show effort size chip when present", (t) => {
  const f = fixture();
  const actionable = f.checks.find(
    (c) => c.status === "Fail" || c.status === "Partial",
  );
  assert.ok(actionable, "fixture needs an actionable check");
  actionable.effort = {
    scope: "low",
    friction: "low",
    band: "<1h",
    size: "S",
    why: "One file change in this fixture repo.",
  };
  actionable.remediation = actionable.remediation || "Fix it";
  const html = renderJson(t, f);
  assert.match(html, /class="[^"]*effort-size[^"]*"[^>]*>\s*S\s*</);
  assert.match(html, /One file change in this fixture repo/);
});

test("effort chip is HTML-escaped and absent without effort", (t) => {
  const f = fixture();
  const actionable = f.checks.find(
    (c) => c.status === "Fail" || c.status === "Partial",
  );
  actionable.effort = { band: "<1h", size: "S", why: `<b>"x"</b>` };
  const html = renderJson(t, f);
  assert.ok(
    html.includes('data-tip="&lt;1h — &lt;b&gt;&quot;x&quot;&lt;/b&gt;"'),
    "data-tip escaped",
  );
  assert.ok(!html.includes(`<b>"x"</b>`));
  assert.ok(
    !/<span class="effort-size"/.test(renderJson(t, fixture())),
    "no chip without effort",
  );
});

test("Pass and skipped checks with effort do not render a size chip", (t) => {
  const sized = {
    scope: "low",
    friction: "low",
    band: "<1h",
    size: "S",
    why: "should not show",
  };
  const pass = fixture();
  const passCheck = pass.checks.find((c) => c.status === "Pass");
  assert.ok(passCheck, "fixture needs a Pass check");
  passCheck.effort = sized;
  const passHtml = renderJson(t, pass);
  assert.ok(
    !/<span class="effort-size"/.test(passHtml),
    "chip must not render on Pass",
  );

  const skipped = fixture();
  const skippedCheck = skipped.checks.find(
    (c) => c.status === "Fail" || c.status === "Partial",
  );
  assert.ok(skippedCheck, "fixture needs an actionable check");
  skippedCheck.effort = sized;
  skippedCheck.skip = { reason: "out of scope" };
  const skippedHtml = renderJson(t, skipped);
  assert.ok(
    !/<span class="effort-size"/.test(skippedHtml),
    "chip must not render on skipped",
  );
});
