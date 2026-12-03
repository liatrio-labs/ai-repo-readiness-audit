import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, makeRepo, gatherInProcess } from "./helpers.mjs";

const SCRIPTS = join(REPO_ROOT, "ai-repo-readiness-audit/scripts");
const WRITE = join(SCRIPTS, "write-audit.mjs");
const WORKLIST = join(SCRIPTS, "worklist.mjs");
const RENDER = join(SCRIPTS, "render-report.mjs");
const ANSWERS = ["--harnesses", "claude-code", "--monorepo", "no"];

function setup(t, args = ANSWERS) {
  const repo = makeRepo({
    files: {
      "AGENTS.md": "# Agents\n",
      "package.json": '{"name":"fixture"}\n',
    },
    symlinks: { "CLAUDE.md": "AGENTS.md" },
  });
  t.after(repo.cleanup);
  const facts = gatherInProcess(repo.root, args);
  const factsPath = join(repo.root, "facts.json");
  writeFileSync(factsPath, JSON.stringify(facts));
  return {
    root: repo.root,
    facts,
    factsPath,
    changesPath: join(repo.root, "changes.json"),
    auditPath: join(repo.root, "docs/ai-native-audit.json"),
  };
}

const run = (...args) =>
  spawnSync(process.execPath, [WRITE, ...args], { encoding: "utf8" });
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const numbers = (facts) => Object.keys(facts.arm_map);
const judged = (facts) =>
  Object.fromEntries(
    numbers(facts)
      .filter((n) => !facts.verdicts[n])
      .map((n) => [n, ["Fail", "Judged from the rubric.", "Fix it."]]),
  );
const changes = (facts, extra = {}) => ({
  narrative: "Most room for improvement is in Handoff.",
  answers: { ai_review: "no" },
  checks: { ...judged(facts), ...extra },
});

test("the worklist lists every final verdict on one line and each open check with its rubric", (t) => {
  const { facts, factsPath } = setup(t);
  const out = execFileSync(process.execPath, [WORKLIST, factsPath], {
    encoding: "utf8",
  });
  const finals = numbers(facts).filter(
    (n) => facts.verdicts[n]?.confidence === "final",
  );
  const open = numbers(facts).filter(
    (n) => facts.verdicts[n]?.confidence !== "final",
  );
  assert.match(
    out,
    new RegExp(
      `^# Worklist: ${finals.length} final verdicts to copy, ${open.length} open checks to score`,
    ),
  );
  for (const n of finals)
    assert.match(
      out,
      new RegExp(`^${n} (Pass|Partial|Fail|N/A) — `, "m"),
      `final ${n}`,
    );
  for (const n of open)
    assert.match(
      out,
      new RegExp(`^- \\*\\*.+?\\*\\* \`${n}\``, "m"),
      `open ${n}`,
    );
  assert.match(out, /No script verdict: judge it\./);
  assert.match(out, /Script candidate: /);
});

test("checks the changes file leaves out keep the script's verdict", (t) => {
  const { facts, factsPath, changesPath, auditPath, root } = setup(t);
  writeFileSync(changesPath, JSON.stringify(changes(facts)));
  const r = run(factsPath, changesPath);
  assert.equal(r.status, 0, r.stderr);
  const audit = read(auditPath);
  assert.deepEqual(
    audit.checks.map((c) => c.id),
    numbers(facts),
  );
  assert.deepEqual(
    audit.checks.map((c) => c.number),
    audit.checks.map((_, i) => i + 1),
  );
  for (const c of audit.checks) {
    const v = facts.verdicts[c.id];
    if (v)
      assert.deepEqual(
        [c.status, c.evidence, c.remediation],
        [v.status, v.evidence, v.remediation ?? null],
        `check ${c.id}`,
      );
    else assert.equal(c.evidence, "Judged from the rubric.");
  }
  const only = audit.checks.find(
    (c) => c.id === "agents-md-only-instruction-file",
  );
  assert.deepEqual(
    [only.number, only.section, only.title],
    [
      audit.checks.indexOf(only) + 1,
      "Wayfinding",
      "AGENTS.md is the only instruction file",
    ],
  );
  assert.deepEqual(only.arm, {
    phase: "wayfinding",
    criterion: "Agent briefing file",
  });
  const tally = (s) => audit.checks.filter((c) => c.status === s).length;
  assert.deepEqual(audit.summary, {
    pass: tally("Pass"),
    partial: tally("Partial"),
    fail: tally("Fail"),
    na: tally("N/A"),
    narrative: "Most room for improvement is in Handoff.",
  });
  assert.deepEqual(audit.scope.slice(1), [
    "monorepo=No",
    "Planning=Not asked",
    "AI-review=No",
  ]);
  assert.deepEqual(
    [
      audit.schema_version,
      audit.target_harnesses,
      audit.is_monorepo,
      audit.target_commit,
    ],
    [4, ["claude-code"], false, facts.target_commit],
  );
  assert.match(audit.skill_version, /^\d+\.\d+\.\d+$/);
  assert.equal(audit.skill_version, facts.skill_version);

  const html = spawnSync(
    process.execPath,
    [RENDER, auditPath, join(root, "docs/ai-native-audit.html")],
    { encoding: "utf8" },
  );
  assert.equal(html.status, 0);
  assert.doesNotMatch(html.stderr, /disagree/);
});

test("a changed candidate replaces the script's verdict; Pass drops its remediation", (t) => {
  const { facts, factsPath, changesPath, auditPath } = setup(t);
  const cand = numbers(facts).find(
    (n) => facts.verdicts[n]?.confidence === "candidate",
  );
  writeFileSync(
    changesPath,
    JSON.stringify(
      changes(facts, {
        [cand]: ["Pass", "Confirmed at AGENTS.md:1.", "Dropped on a Pass."],
      }),
    ),
  );
  assert.equal(run(factsPath, changesPath).status, 0);
  const c = read(auditPath).checks.find((x) => x.id === cand);
  assert.deepEqual(
    [c.status, c.evidence, c.remediation],
    ["Pass", "Confirmed at AGENTS.md:1.", null],
  );
});

test("Override: is required on a final verdict and refused on any other; problems write nothing", (t) => {
  const { facts, factsPath, changesPath, auditPath } = setup(t);
  const final = numbers(facts).find(
    (n) =>
      facts.verdicts[n]?.confidence === "final" &&
      facts.verdicts[n].status === "Fail",
  );
  const cand = numbers(facts).find(
    (n) => facts.verdicts[n]?.confidence === "candidate",
  );
  const bad = changes(facts, {
    [final]: ["Pass", "The detector missed docs/x.md.", null],
    [cand]: ["Pass", "Override: not allowed here.", null],
    "no-such-check": ["Pass", "x", null],
    53: ["Pass", "x", null],
  });
  delete bad.checks["coding-standards"];
  bad.narrative = "";
  writeFileSync(changesPath, JSON.stringify(bad));
  const r = run(factsPath, changesPath);
  assert.equal(r.status, 2);
  assert.match(
    r.stderr,
    new RegExp(
      `check ${final}: final verdict; start the evidence with "Override: <reason>"`,
    ),
  );
  assert.match(
    r.stderr,
    new RegExp(`check ${cand}: not a final verdict; drop "Override:"`),
  );
  assert.match(r.stderr, /check no-such-check: no such check ID/);
  assert.match(r.stderr, /check 53: key checks by ID .*not number/);
  assert.match(r.stderr, /check coding-standards: no script verdict; judge it/);
  assert.match(r.stderr, /narrative is empty/);
  assert.equal(existsSync(auditPath), false);

  writeFileSync(
    changesPath,
    JSON.stringify(
      changes(facts, {
        [final]: ["Pass", "Override: the detector missed docs/x.md.", null],
      }),
    ),
  );
  assert.equal(run(factsPath, changesPath).status, 0);
  const c = read(auditPath).checks.find((x) => x.id === final);
  assert.deepEqual(
    [c.status, c.evidence],
    ["Pass", "Override: the detector missed docs/x.md."],
  );
});

test("an unresolved AI review answer must be given in the changes file", (t) => {
  const { facts, factsPath, changesPath } = setup(t);
  const c = changes(facts);
  delete c.answers;
  writeFileSync(changesPath, JSON.stringify(c));
  const r = run(factsPath, changesPath);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /answers\.ai_review is unresolved/);
});

test("answers in the changes file are read like the config's answers", (t) => {
  const { facts, factsPath, changesPath, auditPath } = setup(t);
  const cases = [
    ["No", "Planning=No"],
    ["nowhere", "Planning=No"],
    ["docs/plans", "Planning=Yes"],
    ["unsure", "Planning=Not asked"],
    [false, "Planning=Not asked"],
  ];
  for (const [answer, shown] of cases) {
    writeFileSync(
      changesPath,
      JSON.stringify({
        ...changes(facts),
        answers: { ai_review: "No", planning_workflow: answer },
      }),
    );
    assert.equal(run(factsPath, changesPath).status, 0);
    assert.deepEqual(
      read(auditPath).scope.slice(2),
      [shown, "AI-review=No"],
      `planning_workflow: ${answer}`,
    );
  }
});

test("the run block records the model and the scoring time", (t) => {
  const { facts, factsPath, changesPath, auditPath } = setup(t);
  writeFileSync(
    changesPath,
    JSON.stringify({ ...changes(facts), model: "  test-model  " }),
  );
  const before = Date.now();
  const r = run(factsPath, changesPath);
  assert.equal(r.status, 0, r.stderr);
  const audit = read(auditPath);
  const { model, started_at, finished_at, duration_seconds } = audit.run;
  assert.deepEqual(Object.keys(audit.run), [
    "model",
    "started_at",
    "finished_at",
    "duration_seconds",
  ]);
  assert.equal(model, "test-model");
  assert.equal(started_at, facts.generated_at);
  assert.ok(Date.parse(finished_at) >= before - 1000, finished_at);
  assert.equal(
    duration_seconds,
    Math.round((Date.parse(finished_at) - Date.parse(started_at)) / 1000),
  );
  assert.equal(audit.engine_commit, facts.engine_commit);
});

test("a changes file without a model writes model null; a non-string model is a problem", (t) => {
  const { facts, factsPath, changesPath, auditPath } = setup(t);
  writeFileSync(changesPath, JSON.stringify(changes(facts)));
  assert.equal(run(factsPath, changesPath).status, 0);
  assert.equal(read(auditPath).run.model, null);
  rmSync(auditPath);

  for (const model of [42, "", "  ", ["test-model"]]) {
    writeFileSync(changesPath, JSON.stringify({ ...changes(facts), model }));
    const r = run(factsPath, changesPath);
    assert.equal(r.status, 2, `model: ${JSON.stringify(model)}`);
    assert.match(r.stderr, /model must be a non-empty string/);
    assert.equal(existsSync(auditPath), false);
  }
});

test("buildAudit measures the run from the facts' generated_at to now", async () => {
  const { buildAudit } =
    await import("../../ai-repo-readiness-audit/scripts/lib/write-audit.mjs");
  const facts = {
    generated_at: "2026-01-02T03:04:05.000Z",
    verdicts: {},
  };
  const now = new Date("2026-01-02T03:08:17.400Z");
  const { audit } = buildAudit(facts, { narrative: "x", model: "m" }, { now });
  assert.deepEqual(audit.run, {
    model: "m",
    started_at: "2026-01-02T03:04:05.000Z",
    finished_at: "2026-01-02T03:08:17.400Z",
    duration_seconds: 252,
  });
  const noDate = buildAudit(
    { ...facts, generated_at: undefined },
    { narrative: "x" },
    { now },
  ).audit.run;
  assert.deepEqual([noDate.started_at, noDate.duration_seconds], [null, null]);
  // A non-Date now falls back to the clock; finished_at is still an ISO string.
  const fallback = buildAudit(facts, { narrative: "x" }, { now: 0 }).audit.run;
  assert.ok(Number.isFinite(Date.parse(fallback.finished_at)));
});

test("buildAudit accepts an inferred AI-review answer without the changes file", async (t) => {
  const { buildAudit } =
    await import("../../ai-repo-readiness-audit/scripts/lib/write-audit.mjs");
  const { facts } = setup(t);
  const base = changes(facts);
  delete base.answers;
  for (const [configured, shown] of [
    [true, "AI-review=Yes"],
    [false, "AI-review=No"],
  ]) {
    const { audit, errors } = buildAudit(
      {
        ...facts,
        answers: { ...facts.answers, ai_review: null },
        code_review: {
          ...(facts.code_review ?? {}),
          ai_review_inferred: {
            needs_user_confirmation: false,
            configured,
          },
        },
      },
      base,
    );
    assert.deepEqual(errors, [], `configured=${configured}`);
    assert.equal(audit.scope[3], shown, `configured=${configured}`);
  }
});

test("buildAudit attaches config skips and leaves them out of the summary", async (t) => {
  const { buildAudit } =
    await import("../../ai-repo-readiness-audit/scripts/lib/write-audit.mjs");
  const { facts } = setup(t);
  const id = numbers(facts).find((n) => facts.verdicts[n]?.status === "Fail");
  assert.ok(id, "fixture needs a Fail verdict to skip");
  const withSkip = {
    ...facts,
    config_applied: {
      ...(facts.config_applied ?? {}),
      skips_applied: [id],
    },
    verdicts: {
      ...facts.verdicts,
      [id]: {
        ...facts.verdicts[id],
        skip: { reason: "Skipped by org policy." },
      },
    },
  };
  const { audit, errors } = buildAudit(withSkip, changes(facts));
  assert.deepEqual(errors, []);
  assert.deepEqual(audit.checks.find((c) => c.id === id).skip, {
    reason: "Skipped by org policy.",
  });
  const scoredFails = audit.checks.filter(
    (c) => c.status === "Fail" && !c.skip,
  ).length;
  assert.equal(audit.summary.fail, scoredFails);

  // When the verdict has no skip object, the config's reason is used.
  const fromConfig = buildAudit(
    {
      ...facts,
      config: { skips: { [id]: { reason: "From .ai-readiness.jsonc." } } },
      config_applied: {
        ...(facts.config_applied ?? {}),
        skips_applied: [id],
      },
    },
    changes(facts),
  ).audit.checks.find((c) => c.id === id);
  assert.deepEqual(fromConfig.skip, {
    reason: "From .ai-readiness.jsonc.",
  });
});

test("buildAudit rejects bad statuses, empty evidence, and Fail/Partial without remediation", async (t) => {
  const { buildAudit } =
    await import("../../ai-repo-readiness-audit/scripts/lib/write-audit.mjs");
  const { facts } = setup(t);
  const cand = numbers(facts).find(
    (n) => facts.verdicts[n]?.confidence === "candidate",
  );
  const judged = numbers(facts).find((n) => !facts.verdicts[n]);
  assert.ok(cand, "fixture needs a candidate check");
  assert.ok(judged, "fixture needs a judgment check");
  const bad = buildAudit(
    facts,
    changes(facts, {
      [cand]: ["Nope", "  ", null],
      "domain-glossary": ["Partial", "Half done.", ""],
      [judged]: ["Fail", "Missing.", null],
    }),
  ).errors;
  assert.match(bad.join("\n"), new RegExp(`check ${cand}: status must be`));
  assert.match(bad.join("\n"), new RegExp(`check ${cand}: evidence is empty`));
  assert.match(
    bad.join("\n"),
    /check domain-glossary: Partial needs a remediation/,
  );
  assert.match(
    bad.join("\n"),
    new RegExp(`check ${judged}: Fail needs a remediation`),
  );
  // N/A on a tipped check keeps the remediation; a non-string narrative is empty.
  const tipped = buildAudit(facts, {
    ...changes(facts, {
      "domain-glossary": ["N/A", "No glossary section.", "Add a Glossary."],
    }),
    narrative: 42,
  });
  assert.match(tipped.errors.join("\n"), /narrative is empty/);
  assert.equal(
    tipped.audit.checks.find((c) => c.id === "domain-glossary").remediation,
    "Add a Glossary.",
  );
});

test("buildAudit falls back to the repo folder name and shows a monorepo Yes", async (t) => {
  const { buildAudit } =
    await import("../../ai-repo-readiness-audit/scripts/lib/write-audit.mjs");
  const { facts } = setup(t);
  const { audit, errors } = buildAudit(
    {
      ...facts,
      repo_identity: {},
      repo_root: "/tmp/fixture-repo",
      answers: { ...facts.answers, monorepo: "packages/*" },
    },
    changes(facts),
  );
  assert.deepEqual(errors, []);
  assert.equal(audit.scope[0], "fixture-repo");
  assert.equal("repo_root" in audit, false);
  assert.equal(audit.scope[1], "monorepo=Yes");
  assert.equal(audit.is_monorepo, true);
});
