import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AUDIT, REPO_ROOT, lib, makeRepo, runAudit } from "./helpers.mjs";

const { CONFIG_FILE, configTemplate, fillAnswers, parseJsonc, templateValues } =
  await lib("config");

const SCRIPTS = join(REPO_ROOT, "ai-repo-readiness-audit/scripts");
const SUMMARY = join(SCRIPTS, "summary.mjs");
const WRITE = join(SCRIPTS, "write-audit.mjs");

function repo(t, files = {}) {
  const r = makeRepo({
    files: {
      "AGENTS.md": "# Agents\n",
      "package.json": '{"name":"fixture"}\n',
      ...files,
    },
  });
  t.after(r.cleanup);
  return r.root;
}

const configFile = (root) => join(root, CONFIG_FILE);
const answersOf = (root) =>
  parseJsonc(readFileSync(configFile(root), "utf8")).answers;
const given = (answers) => ({
  ...Object.fromEntries(
    Object.keys(templateValues().answers).map((k) => [k, null]),
  ),
  ...answers,
});

const HAND_WRITTEN = `// Our audit config. Uses { "replace": [...] } nowhere.
{
  "version": 1,
  "answers": {
    // We only use Claude Code.
    "harnesses": [ ],
    "ai_review": "no", // decided in the Nov 12 review
    /* still open */ "planning_workflow": null,
  },
  "paths": { "docs": ["handbook"] },
  "skips": { "structured-observability": { "reason": "No running service." } },
}
`;

test("fillAnswers fills only missing, null or [] answers and keeps every comment", () => {
  const { text, saved, kept } = fillAnswers(
    HAND_WRITTEN,
    given({
      harnesses: ["claude-code"],
      ai_review: "yes",
      planning_workflow: "jira",
      error_tickets: "some",
    }),
  );
  assert.deepEqual(saved, ["harnesses", "planning_workflow", "error_tickets"]);
  assert.deepEqual(kept, ["ai_review"]);
  for (const line of [
    '// Our audit config. Uses { "replace": [...] } nowhere.',
    "// We only use Claude Code.",
    "// decided in the Nov 12 review",
    "/* still open */",
  ]) {
    assert.ok(text.includes(line), `lost: ${line}`);
  }
  const parsed = parseJsonc(text);
  assert.deepEqual(parsed.answers, {
    harnesses: ["claude-code"],
    ai_review: "no",
    planning_workflow: "jira",
    error_tickets: "some",
  });
  assert.deepEqual(parsed.paths, { docs: ["handbook"] });
  assert.deepEqual(parsed.skips, {
    "structured-observability": { reason: "No running service." },
  });
  assert.match(text, /"harnesses": \["claude-code"\],/);
  assert.match(text, /\/\* still open \*\/ "planning_workflow": "jira",/);
});

test("fillAnswers adds an answers block when the file has none, and leaves a non-object one alone", () => {
  const bare = '{ "version": 1, "skips": {} }';
  const { text, saved } = fillAnswers(
    bare,
    given({ monorepo: ["packages/*"] }),
  );
  assert.deepEqual(saved, ["monorepo"]);
  assert.deepEqual(parseJsonc(text), {
    version: 1,
    answers: { monorepo: ["packages/*"] },
    skips: {},
  });

  const odd = '{ "answers": "ask me" }';
  const r = fillAnswers(odd, given({ monorepo: "no" }));
  assert.deepEqual([r.text, r.saved, r.kept], [odd, [], ["monorepo"]]);
});

test("fillAnswers changes nothing when the file already holds the answers", () => {
  const text = configTemplate().replace(
    '"error_tickets": null',
    '"error_tickets": "Some"',
  );
  const r = fillAnswers(text, given({ error_tickets: "some" }));
  assert.deepEqual([r.text, r.saved, r.kept], [text, [], []]);
});

test("--save-config creates the config from the template when it's missing", (t) => {
  const root = repo(t);
  const facts = runAudit(root, [
    "--save-config",
    "--harnesses",
    "claude-code,cursor",
    "--monorepo",
    "no",
    "--planning-workflow",
    "github-issues",
  ]);
  assert.deepEqual(facts.config_save, {
    path: CONFIG_FILE,
    status: "saved",
    found: true,
    created: true,
    saved: ["harnesses", "monorepo", "planning_workflow"],
    kept: [],
  });
  const text = readFileSync(configFile(root), "utf8");
  assert.equal(text.split("\n").length, configTemplate().split("\n").length);
  assert.ok(
    text.includes("// Pre-flight answers the audit would otherwise ask for."),
  );
  assert.deepEqual(parseJsonc(text), {
    ...templateValues(),
    answers: {
      ...templateValues().answers,
      harnesses: ["claude-code", "cursor"],
      monorepo: "no",
      planning_workflow: "github-issues",
    },
  });
  assert.equal(facts.config.found, true);
  assert.equal(facts.answers.planning_workflow, "github-issues");
});

test("--save-config merges into an existing file, keeping comments, user values, paths and skips", (t) => {
  const root = repo(t, {
    [CONFIG_FILE]: HAND_WRITTEN,
    "handbook/guide.md": "# Guide\n",
  });
  const facts = runAudit(root, [
    "--save-config",
    "--harnesses",
    "claude-code",
    "--ai-review",
    "yes",
    "--required-checks",
    "yes",
  ]);
  assert.equal(facts.config_save.status, "saved");
  assert.equal(facts.config_save.created, false);
  assert.deepEqual(facts.config_save.saved, ["harnesses", "required_checks"]);
  assert.deepEqual(facts.config_save.kept, ["ai_review"]);
  const text = readFileSync(configFile(root), "utf8");
  assert.ok(text.includes("// decided in the Nov 12 review"));
  assert.deepEqual(answersOf(root), {
    harnesses: ["claude-code"],
    ai_review: "no",
    planning_workflow: null,
    required_checks: "yes",
  });
  const parsed = parseJsonc(text);
  assert.deepEqual(parsed.skips, {
    "structured-observability": { reason: "No running service." },
  });
  assert.deepEqual(parsed.paths, { docs: ["handbook"] });
  assert.equal(facts.answers.ai_review, "yes");
  assert.equal(facts.answer_sources.ai_review, "flag");
});

test("--save-config with every answer already in the config doesn't rewrite the file", (t) => {
  const root = repo(t);
  runAudit(root, [
    "--save-config",
    "--harnesses",
    "claude-code",
    "--monorepo",
    "no",
  ]);
  const before = readFileSync(configFile(root), "utf8");
  const mtime = statSync(configFile(root)).mtimeMs;
  for (const args of [
    ["--save-config"],
    ["--save-config", "--harnesses", "claude-code"],
  ]) {
    const facts = runAudit(root, args);
    assert.deepEqual(facts.config_save, {
      path: CONFIG_FILE,
      status: "unchanged",
      found: true,
      created: false,
      saved: [],
      kept: [],
    });
  }
  assert.equal(readFileSync(configFile(root), "utf8"), before);
  assert.equal(statSync(configFile(root)).mtimeMs, mtime);
});

test("--no-save-config writes nothing and records the opt-out, even beside --save-config", (t) => {
  const root = repo(t);
  const facts = runAudit(root, [
    "--no-save-config",
    "--save-config",
    "--harnesses",
    "claude-code",
  ]);
  assert.deepEqual(facts.config_save, {
    path: CONFIG_FILE,
    status: "opted-out",
    found: false,
    created: false,
    saved: [],
    kept: [],
  });
  assert.equal(existsSync(configFile(root)), false);
  assert.equal(facts.answers.harnesses[0], "claude-code");
  const plain = runAudit(root, ["--harnesses", "claude-code"]);
  assert.equal(plain.config_save, null);
  assert.equal(existsSync(configFile(root)), false);
});

test("--save-config with no answers and no file writes nothing", (t) => {
  const root = repo(t);
  const facts = runAudit(root, ["--save-config"]);
  assert.equal(facts.config_save.status, "unchanged");
  assert.equal(facts.config_save.found, false);
  assert.equal(existsSync(configFile(root)), false);
});

test("--save-config never writes through a symlinked config, dangling or not", (t) => {
  const outside = mkdtempSync(join(tmpdir(), "ai-readiness-outside-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const target = join(outside, "victim.jsonc");
  const answers = [
    "--save-config",
    "--harnesses",
    "claude-code",
    "--monorepo",
    "no",
  ];

  const dangling = repo(t);
  symlinkSync(target, configFile(dangling));
  const d = runAudit(dangling, answers);
  assert.equal(d.config_save.status, "refused");
  assert.deepEqual([d.config_save.created, d.config_save.saved], [false, []]);
  assert.equal(existsSync(target), false);

  writeFileSync(target, "{}\n");
  const linked = repo(t);
  symlinkSync(target, configFile(linked));
  const l = runAudit(linked, answers);
  assert.equal(l.config_save.status, "refused");
  assert.equal(readFileSync(target, "utf8"), "{}\n");
  assert.ok(lstatSync(configFile(linked)).isSymbolicLink());
});

test("invalid answer flags are dropped with a warning naming the flag, and never saved", (t) => {
  const root = repo(t);
  const facts = runAudit(root, [
    "--save-config",
    "--ai-review",
    "maybe",
    "--harnesses",
    "Claude-Code,vim",
  ]);
  assert.deepEqual(facts.config_save.saved, ["harnesses"]);
  assert.deepEqual(answersOf(root).harnesses, ["claude-code"]);
  assert.equal(answersOf(root).ai_review, null);
  assert.ok(
    facts.config.warnings.some((w) => w.startsWith('--ai-review: "maybe"')),
  );
  assert.ok(
    facts.config.warnings.includes(
      '--harnesses: "vim" is not one of claude-code | cursor | windsurf | aider | codex | copilot | gemini | other (not saved)',
    ),
  );
  assert.deepEqual(facts.answers.harnesses, ["Claude-Code", "vim"]);
});

test("an answer flag scores exactly like the same answer in the config", (t) => {
  const root = repo(t);
  const viaFlag = runAudit(root, [
    "--error-tickets",
    "yes",
    "--secret-scanning",
    "push-protection",
    "--ai-review",
    "no",
    "--code-health",
    "partially",
  ]);
  const other = repo(t, {
    [CONFIG_FILE]: JSON.stringify({
      answers: {
        error_tickets: "yes",
        secret_scanning: "push-protection",
        ai_review: "no",
        code_health: "partially",
      },
    }),
  });
  const viaConfig = runAudit(other);
  const verdict = (f, n) => ({
    ...f.verdicts[n],
    evidence: f.verdicts[n].evidence.replace("(flag)", "(config)"),
  });
  for (const n of [
    "secrets-scanning",
    "ai-code-review",
    "errors-become-work",
    "code-health-watched",
  ])
    assert.deepEqual(verdict(viaFlag, n), verdict(viaConfig, n), `check ${n}`);
  assert.equal(viaFlag.verdicts["code-health-watched"].status, "Partial");
});

test("--save-config saves a code_health answer, and the next run scores Check code-health-watched from the config", (t) => {
  const root = repo(t);
  assert.equal(runAudit(root).verdicts["code-health-watched"].status, "Fail");
  const facts = runAudit(root, ["--save-config", "--code-health", "Yes"]);
  assert.deepEqual(facts.config_save.saved, ["code_health"]);
  assert.equal(answersOf(root).code_health, "yes");
  assert.match(
    readFileSync(configFile(root), "utf8"),
    /\/\/ A code health platform .*SonarQube Cloud Automatic Analysis.*: yes \| partially \| no\n\s*"code_health": "yes"/,
  );
  const rerun = runAudit(root);
  assert.equal(rerun.answer_sources.code_health, "config");
  assert.deepEqual(
    [
      rerun.verdicts["code-health-watched"].status,
      rerun.verdicts["code-health-watched"].confidence,
    ],
    ["Pass", "final"],
  );
  assert.match(
    rerun.verdicts["code-health-watched"].evidence,
    /^answers\.code_health: "yes" \(config\);/,
  );
});

test("a config that can't be parsed stops --save-config with exit 5 and is left as is", (t) => {
  const root = repo(t, { [CONFIG_FILE]: '{ "answers": ' });
  const r = spawnSync(
    process.execPath,
    [AUDIT, "--save-config", "--harnesses", "claude-code"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(r.status, 5);
  assert.equal(readFileSync(configFile(root), "utf8"), '{ "answers": ');
});

function summaryOf(root, args) {
  const facts = runAudit(root, args);
  const factsPath = join(root, "facts.json");
  writeFileSync(factsPath, JSON.stringify(facts));
  const judged = Object.fromEntries(
    Object.keys(facts.arm_map)
      .filter((n) => !facts.verdicts[n])
      .map((n) => [n, ["Fail", "Judged.", "Fix it."]]),
  );
  writeFileSync(
    join(root, "changes.json"),
    JSON.stringify({
      narrative: "Room to grow.",
      answers: { ai_review: "no", planning_workflow: "no" },
      checks: judged,
    }),
  );
  const w = spawnSync(
    process.execPath,
    [WRITE, factsPath, join(root, "changes.json")],
    { encoding: "utf8" },
  );
  assert.equal(w.status, 0, w.stderr);
  const audit = JSON.parse(
    readFileSync(join(root, "docs/ai-native-audit.json"), "utf8"),
  );
  const s = spawnSync(
    process.execPath,
    [SUMMARY, "docs/ai-native-audit.json"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(s.status, 0, s.stderr);
  return { audit, out: s.stdout };
}

test("the summary states the config status: saved, already up to date, opted out or refused", (t) => {
  const root = repo(t);
  mkdirSync(join(root, "docs"), { recursive: true });
  const saved = summaryOf(root, [
    "--save-config",
    "--harnesses",
    "claude-code",
    "--monorepo",
    "no",
  ]);
  assert.equal(saved.audit.config_save.status, "saved");
  assert.match(saved.out, /\n {2}2 answers saved to \.ai-readiness\.jsonc\n/);

  const same = summaryOf(root, ["--save-config"]);
  assert.match(same.out, /\n {2}Answers up to date in \.ai-readiness\.jsonc\n/);

  const kept = summaryOf(root, ["--save-config", "--monorepo", "packages/*"]);
  assert.match(
    kept.out,
    /Answers up to date in \.ai-readiness\.jsonc\n {2}1 answer left as the config sets it\n/,
  );

  const other = repo(t);
  const out = summaryOf(other, [
    "--no-save-config",
    "--harnesses",
    "claude-code",
    "--monorepo",
    "no",
  ]);
  assert.equal(out.audit.config_save.status, "opted-out");
  assert.match(out.out, /\n {2}Answers not saved \(you opted out\)\n/);
  assert.equal(existsSync(configFile(other)), false);

  const link = repo(t);
  symlinkSync(join(link, "elsewhere.jsonc"), configFile(link));
  const refused = summaryOf(link, [
    "--save-config",
    "--harnesses",
    "claude-code",
    "--monorepo",
    "no",
  ]);
  assert.equal(refused.audit.config_save.status, "refused");
  assert.match(
    refused.out,
    /\n {2}Answers not saved \(the config is a symlink\)\n/,
  );

  const plain = summaryOf(other, [
    "--harnesses",
    "claude-code",
    "--monorepo",
    "no",
  ]);
  assert.equal("config_save" in plain.audit, false);
  assert.doesNotMatch(plain.out, /Answers|answers saved/);

  for (const l of [saved, same, kept, out, refused].flatMap((r) =>
    r.out.split("\n"),
  ))
    assert.ok([...l].length <= 50, `too wide: ${l}`);
});
