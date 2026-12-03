import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  REPO_ROOT,
  lib,
  makeRepo,
  gatherInProcess,
  runAudit,
} from "./helpers.mjs";
import { briefing } from "./facts.mjs";

const { ANSWER_NEEDS, buildVerdicts } = await lib("verdicts");
const { buildAudit } = await lib("write-audit");
const { ANSWER_KEYS, CONFIG_FILE, configTemplate, mergeAnswers } =
  await lib("config");
const { isCheck } = await lib("checks");

const SCRIPTS = join(REPO_ROOT, "ai-repo-readiness-audit/scripts");
const node = (script, args, cwd) =>
  spawnSync(process.execPath, [join(SCRIPTS, script), ...args], {
    cwd,
    encoding: "utf8",
  });

const NOT_FOUND = {
  harnesses: [
    "agents-md-only-instruction-file",
    "long-form-doc-references",
    "skills-in-every-harness",
    "mcp-server-docs",
    "destructive-action-guardrails",
    "no-go-zones",
    "agent-tool-hooks",
    "mcp-on-demand",
    "mcp-scoped",
    "agent-sandbox",
  ],
  monorepo: ["nested-agents-md", "monorepo-skill-scoping"],
  required_checks: ["required-ci-checks"],
  secret_scanning: ["secrets-scanning"],
  planning_workflow: ["planning-workflow", "issue-acceptance-criteria"],
  ai_review: ["ai-code-review", "independent-ai-review"],
  error_tickets: ["errors-become-work"],
};

const FILES = {
  "CLAUDE.md": "# Claude\n\nRun `npm test`.\n",
  "package.json": JSON.stringify({
    name: "x",
    scripts: { start: "node index.js", test: "node --test" },
    dependencies: { "@sentry/node": "8.0.0" },
  }),
  "index.js": "console.log(1);\n",
  ".github/workflows/ci.yml":
    "on: [pull_request]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n",
  ".mcp.json": JSON.stringify({
    mcpServers: { gh: { command: "npx", args: ["x"] } },
  }),
};

function repo(t, files = FILES) {
  const r = makeRepo({ files });
  t.after(r.cleanup);
  return r.root;
}

test("every check that needs a pre-flight answer is in ANSWER_NEEDS, keyed by check ID and answer key", () => {
  for (const [id, needs] of Object.entries(ANSWER_NEEDS)) {
    assert.ok(isCheck(id), id);
    for (const n of needs)
      assert.ok(ANSWER_KEYS.includes(n.key), `${id}: ${n.key}`);
  }
  const listed = Object.entries(ANSWER_NEEDS)
    .flatMap(([id, needs]) => needs.map((n) => `${n.key} ${id}`))
    .sort();
  const expected = [
    ...Object.entries(NOT_FOUND).flatMap(([k, ids]) =>
      ids.map((id) => `${k} ${id}`),
    ),
    "ai_review_model independent-ai-review",
  ].sort();
  assert.deepEqual(listed, expected);
});

test("mergeAnswers --unattended: flag answers are inferred, config answers stay config, the rest not found", () => {
  const flags = Object.fromEntries(ANSWER_KEYS.map((k) => [k, null]));
  const { answers, sources } = mergeAnswers(
    { ...flags, harnesses: ["cursor"] },
    { ai_review: "no" },
    { unattended: true },
  );
  assert.deepEqual(answers.harnesses, ["cursor"]);
  assert.equal(answers.ai_review, "no");
  assert.equal(answers.monorepo, null);
  assert.deepEqual(sources, {
    harnesses: "inferred",
    monorepo: "not-found",
    ai_review: "config",
    ai_review_model: "not-found",
    planning_workflow: "not-found",
    error_tickets: "not-found",
    code_health: "not-found",
    required_checks: "not-found",
    secret_scanning: "not-found",
  });
  assert.equal(
    mergeAnswers({ harnesses: ["cursor"] }, {}).sources.harnesses,
    "flag",
  );
  assert.equal(mergeAnswers({}, {}).sources.monorepo, null);
});

test("a headless run with no config scores each check an unfound answer decides as a final N/A", (t) => {
  const root = repo(t);
  const facts = runAudit(root, ["--unattended", "--save-config"]);
  assert.equal(facts.briefing.setup.kind, "claude_only");
  assert.deepEqual(facts.unattended.inferred, []);
  assert.equal(facts.unattended.trigger, "flag");
  assert.deepEqual(
    Object.keys(facts.unattended.not_found).sort(),
    Object.keys(NOT_FOUND).sort(),
  );
  for (const [key, ids] of Object.entries(NOT_FOUND)) {
    assert.deepEqual(
      [...facts.unattended.not_found[key]].sort(),
      [...ids].sort(),
      key,
    );
    for (const id of ids) {
      const v = facts.verdicts[id];
      assert.ok(v, `${id} has a verdict`);
      assert.deepEqual(
        [v.status, v.confidence, v.not_found, v.remediation],
        ["N/A", "final", key, null],
        id,
      );
      assert.match(
        v.evidence,
        new RegExp(
          `^Unverified: answers\\.${key} not found \\(no one to answer.*looked at \\S`,
        ),
        id,
      );
    }
  }
  assert.match(
    facts.verdicts["agents-md-only-instruction-file"].evidence,
    /suggested_harnesses: claude-code/,
  );
  assert.match(
    facts.verdicts["required-ci-checks"].evidence,
    /no --online; no \.github\/settings\.yml/,
  );
  assert.deepEqual(
    [
      facts.verdicts["code-health-watched"].status,
      facts.verdicts["code-health-watched"].confidence,
    ],
    ["Fail", "final"],
  );
  assert.equal(existsSync(join(root, CONFIG_FILE)), false);
  assert.deepEqual(facts.config_save, {
    path: CONFIG_FILE,
    status: "unattended",
    found: false,
    created: false,
    saved: [],
    kept: [],
  });
});

function auditEnv(root, env, args = []) {
  const r = spawnSync(process.execPath, [join(SCRIPTS, "audit.mjs"), ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test("AI_READINESS_UNATTENDED=1 or a truthy CI runs unattended and records the trigger; 0 turns it off", (t) => {
  const root = repo(t);
  assert.equal(gatherInProcess(root).unattended, null);
  assert.equal(
    gatherInProcess(root, ["--unattended"]).unattended.trigger,
    "flag",
  );
  const cases = [
    [{ AI_READINESS_UNATTENDED: "1" }, "env:AI_READINESS_UNATTENDED"],
    [{ AI_READINESS_UNATTENDED: "true" }, "env:AI_READINESS_UNATTENDED"],
    [{ CI: "true" }, "env:CI"],
    [{ CI: "1" }, "env:CI"],
    [{ CI: "false" }, null],
    [{ CI: "0" }, null],
    [{ CI: "" }, null],
    [{ CI: "true", AI_READINESS_UNATTENDED: "0" }, null],
    [{ CI: "true", AI_READINESS_UNATTENDED: "false" }, null],
    [
      { CI: "false", AI_READINESS_UNATTENDED: "1" },
      "env:AI_READINESS_UNATTENDED",
    ],
  ];
  for (const [env, trigger] of cases) {
    const facts = auditEnv(root, env, ["--save-config"]);
    assert.equal(
      facts.unattended?.trigger ?? null,
      trigger,
      JSON.stringify(env),
    );
    if (trigger) {
      assert.equal(
        facts.answer_sources.harnesses,
        "not-found",
        JSON.stringify(env),
      );
      assert.equal(
        facts.verdicts["planning-workflow"].not_found,
        "planning_workflow",
      );
      assert.equal(facts.config_save.status, "unattended");
    }
  }
  assert.equal(existsSync(join(root, CONFIG_FILE)), false);
  assert.equal(
    auditEnv(root, { AI_READINESS_UNATTENDED: "0" }, ["--unattended"])
      .unattended.trigger,
    "flag",
  );
});

test("the script-only report ignores CI's environment and leaves unanswered checks not evaluated", (t) => {
  const root = repo(t);
  const r = spawnSync(
    process.execPath,
    [join(SCRIPTS, "deterministic-report.mjs")],
    { cwd: root, encoding: "utf8", env: { ...process.env, CI: "true" } },
  );
  assert.equal(r.status, 0, r.stderr);
  const report = JSON.parse(
    readFileSync(join(root, "docs/ai-native-audit.deterministic.json"), "utf8"),
  );
  assert.ok(report.not_evaluated.some((c) => c.id === "nested-agents-md"));
  assert.ok(
    !report.checks.some((c) => /^Unverified: answers\./.test(c.evidence)),
  );
});

test("an inferred ai_review of yes with no ai_review_model leaves independent-ai-review N/A for the model answer", (t) => {
  const facts = gatherInProcess(repo(t), [
    "--unattended",
    "--ai-review",
    "yes",
  ]);
  assert.equal(facts.answer_sources.ai_review, "inferred");
  assert.equal(facts.verdicts["ai-code-review"].status, "Pass");
  assert.match(
    facts.verdicts["ai-code-review"].evidence,
    /answers\.ai_review: "yes" \(inferred\)/,
  );
  const v = facts.verdicts["independent-ai-review"];
  assert.deepEqual([v.status, v.not_found], ["N/A", "ai_review_model"]);
  assert.match(
    v.evidence,
    /answers\.ai_review_model not found.*model_separation/,
  );
  assert.deepEqual(facts.unattended.not_found.ai_review_model, [
    "independent-ai-review",
  ]);
  assert.equal(facts.unattended.not_found.ai_review, undefined);
});

test("inferred answers score as usual, are listed as inferred and are never saved", (t) => {
  const root = repo(t);
  writeFileSync(join(root, CONFIG_FILE), configTemplate());
  const before = readFileSync(join(root, CONFIG_FILE), "utf8");
  const facts = runAudit(root, [
    "--unattended",
    "--save-config",
    "--harnesses",
    "claude-code",
    "--monorepo",
    "no",
    "--planning-workflow",
    "jira",
  ]);
  assert.deepEqual(facts.unattended.inferred, [
    "harnesses",
    "monorepo",
    "planning_workflow",
  ]);
  for (const k of ["harnesses", "monorepo", "planning_workflow"])
    assert.equal(facts.unattended.not_found[k], undefined, k);
  for (const id of [
    ...NOT_FOUND.harnesses,
    ...NOT_FOUND.monorepo,
    ...NOT_FOUND.planning_workflow,
  ]) {
    assert.equal(facts.verdicts[id]?.not_found, undefined, id);
  }
  assert.equal(facts.verdicts["nested-agents-md"].status, "N/A");
  assert.match(
    facts.verdicts["nested-agents-md"].evidence,
    /^answers\.monorepo: "no"/,
  );
  assert.equal(
    facts.verdicts["monorepo-skill-scoping"],
    undefined,
    "judged by the model again",
  );
  assert.match(facts.verdicts["planning-workflow"].evidence, /\(inferred\)/);
  assert.equal(
    readFileSync(join(root, CONFIG_FILE), "utf8"),
    before,
    "the config is untouched",
  );
  assert.equal(facts.config_save.status, "unattended");
  writeFileSync(
    join(root, CONFIG_FILE),
    '{ "answers": { "secret_scanning": "no" } }\n',
  );
  const again = runAudit(root, ["--unattended", "--save-config"]);
  assert.equal(again.answer_sources.secret_scanning, "config");
  assert.equal(again.verdicts["secrets-scanning"].status, "Fail");
  assert.equal(again.unattended.not_found.secret_scanning, undefined);
});

function factsWith(patch = {}) {
  return {
    answer_sources: Object.fromEntries(
      ANSWER_KEYS.map((k) => [k, "not-found"]),
    ),
    inventory: {
      harness_files: { suggested_harnesses: [] },
      projects: {
        suggested_monorepo: false,
        suggested_monorepo_reason: "one root",
      },
    },
    briefing: briefing(),
    code_review: {
      ai_review_inferred: {
        configured: false,
        model_separation: null,
        model_evidence: null,
        needs_user_confirmation: true,
      },
      review_dimensions: { dimensions: [], hits: {}, sources_scanned: [] },
    },
    specs: {
      detected: false,
      planning_mentions: [
        { file: "CONTRIBUTING.md", line: 4, text: "specs live in Jira" },
      ],
    },
    momentum: {
      error_tracking: {
        apps: [{ dir: ".", entry_point: "package.json start", trackers: [] }],
        integrations: [],
      },
    },
    security_gates: {
      required_checks_signals: { github_settings_yml: { exists: false } },
      secrets_scanning: { detected: false, tools: [], sources: [] },
    },
    online: null,
    ...patch,
  };
}
const NONE = Object.fromEntries(ANSWER_KEYS.map((k) => [k, null]));
const verdicts = (patch) => buildVerdicts(factsWith(patch), NONE);

test("not-found answers the repo makes moot leave the checks scored from the repo", () => {
  const v = verdicts();
  assert.equal(v["agents-md-only-instruction-file"].status, "Pass");
  assert.equal(v["agents-md-only-instruction-file"].not_found, undefined);
  assert.equal(v["errors-become-work"].status, "Fail");
  assert.equal(v["errors-become-work"].not_found, undefined);
  assert.equal(v["errors-become-work"].confidence, "final");
  assert.match(
    v["planning-workflow"].evidence,
    /answers\.planning_workflow not found.*CONTRIBUTING\.md:4/,
  );
});

test("required checks and secret scanning need the answer only when the repo and host don't show them", () => {
  const yml = {
    exists: true,
    path: ".github/settings.yml",
    branch: "main",
    branch_entry: true,
    required_checks: { branch: "main", line: 3, contexts: ["test"] },
  };
  const settled = verdicts({
    security_gates: {
      required_checks_signals: { github_settings_yml: yml },
      secrets_scanning: {
        detected: true,
        tools: ["gitleaks"],
        sources: [{ path: ".github/workflows/ci.yml", source: "ci" }],
      },
    },
  });
  assert.equal(settled["required-ci-checks"].not_found, undefined);
  assert.equal(settled["secrets-scanning"].status, "Partial");
  assert.equal(settled["secrets-scanning"].not_found, undefined);
  const open = verdicts();
  assert.deepEqual(
    [open["required-ci-checks"].status, open["required-ci-checks"].not_found],
    ["N/A", "required_checks"],
  );
  assert.deepEqual(
    [open["secrets-scanning"].status, open["secrets-scanning"].not_found],
    ["N/A", "secret_scanning"],
  );
});

test("an AI review the repo settles is left to the model, as when someone can answer", () => {
  const v = verdicts({
    code_review: {
      ai_review_inferred: {
        configured: true,
        model_separation: "different",
        model_evidence: ".coderabbit.yaml",
        needs_user_confirmation: false,
      },
      review_dimensions: { dimensions: [], hits: {}, sources_scanned: [] },
    },
  });
  assert.equal(v["ai-code-review"], undefined);
  assert.equal(v["independent-ai-review"], undefined);
});

test("write-audit accepts an ai_review no one could find while its checks are N/A", (t) => {
  const facts = gatherInProcess(repo(t), ["--unattended"]);
  const open = Object.fromEntries(
    Object.keys(facts.arm_map)
      .filter((id) => !facts.verdicts[id])
      .map((id) => [id, ["N/A", "Judged from the rubric.", null]]),
  );
  const changes = {
    narrative: "Most room for improvement is in Wayfinding.",
    checks: open,
  };
  const { audit, errors } = buildAudit(facts, changes);
  assert.deepEqual(errors, []);
  assert.deepEqual(audit.scope.slice(2), [
    "Planning=Not found",
    "AI-review=Not found",
  ]);
  assert.deepEqual(audit.unattended, facts.unattended);
  assert.equal(audit.config_save.status, "unattended");

  const scored = buildAudit(facts, {
    ...changes,
    checks: {
      ...open,
      "ai-code-review": ["Fail", "Override: no review bot.", "Add one."],
    },
  });
  assert.match(
    scored.errors.join("\n"),
    /answers\.ai_review wasn't found \(--unattended\), so ai-code-review must be N/,
  );
  const answered = buildAudit(facts, {
    ...changes,
    answers: { ai_review: "no" },
    checks: {
      ...open,
      "ai-code-review": ["Fail", "Override: no review bot.", "Add one."],
    },
  });
  assert.deepEqual(answered.errors, []);

  const attended = buildAudit(
    { ...facts, answer_sources: { ...facts.answer_sources, ai_review: null } },
    changes,
  );
  assert.match(
    attended.errors.join("\n"),
    /answers\.ai_review is unresolved; .*--unattended/,
  );
});

test("a headless run writes the audit JSON and HTML, and the summary lists inferred and not-found answers", (t) => {
  const root = repo(t);
  const save = node(
    "audit.mjs",
    ["--save", "--unattended", "--harnesses", "claude-code"],
    root,
  );
  assert.equal(save.status, 0, save.stderr);
  const factsPath = save.stdout.trim();
  const facts = JSON.parse(readFileSync(factsPath, "utf8"));
  const changesPath = join(root, "changes.json");
  writeFileSync(
    changesPath,
    JSON.stringify({
      narrative: "Most room for improvement is in Wayfinding.",
      checks: Object.fromEntries(
        Object.keys(facts.arm_map)
          .filter((id) => !facts.verdicts[id])
          .map((id) => [id, ["N/A", "Judged from the rubric.", null]]),
      ),
    }),
  );
  const write = node("write-audit.mjs", [factsPath, changesPath], root);
  assert.equal(write.status, 0, write.stderr);
  const render = node(
    "render-report.mjs",
    ["docs/ai-native-audit.json", "docs/ai-native-audit.html"],
    root,
  );
  assert.equal(render.status, 0, render.stderr);
  assert.ok(existsSync(join(root, "docs/ai-native-audit.json")));
  assert.ok(existsSync(join(root, "docs/ai-native-audit.html")));
  assert.equal(existsSync(join(root, CONFIG_FILE)), false);

  const summary = node("summary.mjs", ["docs/ai-native-audit.json"], root);
  assert.equal(summary.status, 0, summary.stderr);
  const lines = summary.stdout.split("\n");
  assert.ok(
    lines.includes("  Answers not saved (no one to confirm them)"),
    summary.stdout,
  );
  assert.ok(lines.includes("  Inferred: harnesses"), summary.stdout);
  const at = lines.indexOf("  Not found (checks N/A):");
  assert.ok(at !== -1, summary.stdout);
  const listed = lines
    .slice(at + 1)
    .filter((l) => l.startsWith("    "))
    .join(", ")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  assert.deepEqual(
    listed.sort(),
    Object.keys(NOT_FOUND)
      .filter((k) => k !== "harnesses")
      .sort(),
  );
  const from = lines.indexOf("  Answers not saved (no one to confirm them)");
  for (const l of lines.slice(from, lines.indexOf(" BY PHASE")))
    assert.ok([...l].length <= 46, `too wide: ${l}`);
});
