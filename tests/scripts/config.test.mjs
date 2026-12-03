import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AUDIT,
  REPO_ROOT,
  lib,
  makeRepo,
  gatherInProcess,
} from "./helpers.mjs";

const {
  ANSWER_KEYS,
  CONFIG_FILE,
  ConfigError,
  configTemplate,
  loadConfig,
  mergeAnswers,
  mergePaths,
  parseJsonc,
  templateValues,
} = await lib("config");
const { buildVerdicts } = await lib("verdicts");
const { appliedConfig } = await lib("config");

const REPORT = join(
  REPO_ROOT,
  "ai-repo-readiness-audit/scripts/deterministic-report.mjs",
);

function configText(patch = {}) {
  const v = templateValues();
  for (const [k, val] of Object.entries(patch))
    v[k] =
      typeof val === "object" && !Array.isArray(val) && val
        ? { ...v[k], ...val }
        : val;
  return JSON.stringify(v, null, 2);
}

function tempDir(t, files = {}) {
  const root = mkdtempSync(join(tmpdir(), "ai-readiness-config-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return root;
}

function repo(t, files = {}) {
  const r = makeRepo({
    files: {
      "AGENTS.md": "# Agents\n\nRun `npm test` before committing.\n",
      "package.json": '{"name":"fixture","scripts":{"test":"node --test"}}\n',
      "docs/ARCHITECTURE.md": "# Architecture\n",
      ".github/workflows/ci.yml":
        "on: [pull_request]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n",
      ...files,
    },
    symlinks: { "CLAUDE.md": "AGENTS.md" },
  });
  t.after(r.cleanup);
  return r.root;
}

test("parseJsonc keeps comment-like text inside strings", () => {
  assert.deepEqual(
    parseJsonc(`{
    // line comment
    "url": "https://example.com/a", // trailing
    "block": "a /* not */ b",
    "quote": "say \\"hi\\" // still a string",
    "slash": "ends with \\\\" /* comment after an escaped backslash */
  }`),
    {
      url: "https://example.com/a",
      block: "a /* not */ b",
      quote: 'say "hi" // still a string',
      slash: "ends with \\",
    },
  );
});

test("parseJsonc tolerates trailing commas and multi-line block comments", () => {
  assert.deepEqual(
    parseJsonc(`{
    "a": [1, 2, /* two */ ],
    "b": { "c": "x,", },
    "d": ["]", ","],
    /* a
       multi-line
       comment */
  }`),
    { a: [1, 2], b: { c: "x," }, d: ["]", ","] },
  );
  assert.deepEqual(parseJsonc('\uFEFF{"a": 1} // no newline at end'), { a: 1 });
});

test("parseJsonc rejects bad JSON and unterminated comments", () => {
  assert.throws(() => parseJsonc('{ "a": 1,, }'), SyntaxError);
  assert.throws(() => parseJsonc('{ "a": 1 /* open'), /unterminated/);
  assert.throws(() => parseJsonc("{ a: 1 }"), SyntaxError);
});

test("a missing config yields the defaults with no warnings", (t) => {
  const cfg = loadConfig(tempDir(t));
  assert.equal(cfg.path, CONFIG_FILE);
  assert.equal(cfg.found, false);
  assert.equal(cfg.version, null);
  assert.ok(Object.values(cfg.answers).every((v) => v === null));
  assert.ok(
    Object.values(cfg.paths).every(
      (p) => p.paths.length === 0 && p.replace === false,
    ),
  );
  assert.deepEqual(cfg.skips, {});
  assert.deepEqual(cfg.warnings, []);
});

test("a missing --config path warns", (t) => {
  const cfg = loadConfig(tempDir(t), "ci/audit.jsonc");
  assert.equal(cfg.path, "ci/audit.jsonc");
  assert.equal(cfg.found, false);
  assert.match(cfg.warnings[0], /ci\/audit\.jsonc not found/);
});

test("the template parses to the defaults and loads with no warnings", (t) => {
  const root = tempDir(t, { [CONFIG_FILE]: configTemplate() });
  const cfg = loadConfig(root);
  assert.equal(cfg.found, true);
  assert.equal(cfg.version, 1);
  assert.deepEqual(cfg.warnings, []);
  assert.deepEqual(parseJsonc(configTemplate()), templateValues());
});

test("unparseable configs and non-object top levels throw ConfigError", (t) => {
  assert.throws(
    () => loadConfig(tempDir(t, { [CONFIG_FILE]: '{ "version": 1,' })),
    (e) => e instanceof ConfigError && e.message.includes(CONFIG_FILE),
  );
  assert.throws(
    () => loadConfig(tempDir(t, { [CONFIG_FILE]: "[1, 2]" })),
    /top level must be a JSON object/,
  );
  assert.throws(
    () => loadConfig(tempDir(t, { "ci/x.jsonc": "nope" }), "ci/x.jsonc"),
    /ci\/x\.jsonc/,
  );
});

test("[] normalizes to null and answers are case-insensitive", (t) => {
  const root = tempDir(t, {
    [CONFIG_FILE]: configText({
      answers: {
        harnesses: [],
        monorepo: [],
        ai_review: "Yes",
        planning_workflow: "NO",
      },
    }),
  });
  const cfg = loadConfig(root);
  assert.equal(cfg.answers.harnesses, null);
  assert.equal(cfg.answers.monorepo, null);
  assert.equal(cfg.answers.ai_review, "yes");
  assert.equal(cfg.answers.planning_workflow, "no");
  const where = loadConfig(
    tempDir(t, {
      [CONFIG_FILE]: configText({
        answers: { planning_workflow: " Jira project WEB " },
      }),
    }),
  );
  assert.equal(where.answers.planning_workflow, "Jira project WEB");
  for (const none of ["Nowhere", " none ", "N/A", "nothing"]) {
    assert.equal(
      loadConfig(
        tempDir(t, {
          [CONFIG_FILE]: configText({ answers: { planning_workflow: none } }),
        }),
      ).answers.planning_workflow,
      "no",
      none,
    );
  }
  for (const unsure of ["unknown", "Not sure", "don't know"]) {
    const c = loadConfig(
      tempDir(t, {
        [CONFIG_FILE]: configText({ answers: { planning_workflow: unsure } }),
      }),
    );
    assert.equal(c.answers.planning_workflow, null, unsure);
    assert.match(c.warnings.join("\n"), /planning_workflow/, unsure);
  }
  for (const place of ["Notion", "None of the above, we use Linear"]) {
    assert.equal(
      loadConfig(
        tempDir(t, {
          [CONFIG_FILE]: configText({ answers: { planning_workflow: place } }),
        }),
      ).answers.planning_workflow,
      place,
      place,
    );
  }
  const spaced = loadConfig(
    tempDir(t, {
      [CONFIG_FILE]: configText({
        answers: { planning_workflow: "Jira\n\tproject  WEB\u0007" },
      }),
    }),
  );
  assert.equal(spaced.answers.planning_workflow, "Jira project WEB");
  const blank = loadConfig(
    tempDir(t, {
      [CONFIG_FILE]: configText({
        answers: { planning_workflow: " ", ai_review: "GitHub" },
      }),
    }),
  );
  assert.deepEqual(
    [blank.answers.planning_workflow, blank.answers.ai_review],
    [null, null],
  );
  const more = loadConfig(
    tempDir(t, {
      [CONFIG_FILE]: configText({
        answers: { harnesses: ["Cursor", "cursor"], monorepo: "No" },
      }),
    }),
  );
  assert.deepEqual(more.answers.harnesses, ["cursor"]);
  assert.equal(more.answers.monorepo, "no");
  const globs = loadConfig(
    tempDir(t, {
      [CONFIG_FILE]: configText({
        answers: { monorepo: ["packages/*", " apps/*"] },
      }),
    }),
  );
  assert.deepEqual(globs.answers.monorepo, ["packages/*", "apps/*"]);
});

test("each class of bad value is dropped with a warning", (t) => {
  const root = tempDir(t, {
    "docs/guide.md": "# Guide\n",
    "eng/hooks/pre-commit": "#!/bin/sh\n",
    [CONFIG_FILE]: configText({
      version: 2,
      extra: true,
      answers: {
        harnesses: "cursor",
        ai_review: "maybe",
        ai_review_model: 3,
        planning_workflow: "yes",
        bogus: "x",
      },
      paths: {
        docs: [
          "../outside",
          "/etc",
          "docs/*.md",
          "missing-dir",
          "./docs/",
          "docs",
        ],
        hooks: { replace: ["eng/hooks"], also: 1 },
        ci: "ci.yml",
        nope: [],
      },
      skips: {
        120: { reason: "x" },
        abc: { reason: "x" },
        "agents-md-under-100-lines": {},
        "agents-md-non-discoverable": { reason: "  " },
        "domain-glossary": "Docs-only repo",
        "long-form-doc-references": {
          reason: " Docs are on the wiki. ",
          note: "x",
        },
      },
    }),
  });
  const cfg = loadConfig(root);
  const w = cfg.warnings.join("\n");
  const expect = [
    /unknown key extra/,
    /version: 2 is not supported/,
    /answers\.harnesses must be a list/,
    /answers\.ai_review: "maybe" is not one of yes \| partially \| no/,
    /answers\.ai_review_model: 3 is not one of/,
    /unknown key answers\.bogus/,
    /paths\.docs: "\.\.\/outside" must stay inside the repo/,
    /paths\.docs: "\/etc" must be relative/,
    /paths\.docs: "docs\/\*\.md" contains glob characters/,
    /paths\.docs: "missing-dir" does not exist/,
    /unknown key paths\.hooks\.also/,
    /paths\.ci must be a list of paths/,
    /unknown key paths\.nope/,
    /skips\.120: skips are keyed by check ID, not number; ask the agent for the check's ID \(ignored\)/,
    /skips\.abc: "abc" is not a check ID \(ignored\)/,
    /skips\.agents-md-under-100-lines\.reason is required \(skip ignored\)/,
    /skips\.agents-md-non-discoverable\.reason is required/,
    /skips\.domain-glossary must be an object/,
    /unknown key skips\.long-form-doc-references\.note/,
  ];
  for (const re of expect) assert.match(w, re);
  assert.equal(cfg.warnings.length, expect.length);
  assert.equal(cfg.version, null);
  assert.equal(cfg.answers.harnesses, null);
  assert.equal(cfg.answers.ai_review, null);
  assert.equal(cfg.answers.planning_workflow, "yes");
  assert.deepEqual(cfg.paths.docs, { paths: ["docs"], replace: false });
  assert.deepEqual(cfg.paths.hooks, { paths: ["eng/hooks"], replace: true });
  assert.deepEqual(cfg.paths.ci, { paths: [], replace: false });
  assert.deepEqual(cfg.skips, {
    "long-form-doc-references": { reason: "Docs are on the wiki." },
  });
});

test("paths that resolve outside the repo through a symlink are dropped", (t) => {
  const outside = tempDir(t, { "SECRET.md": "# Secret\n" });
  const root = tempDir(t, { "handbook/guide.md": "# Guide\n" });
  symlinkSync(outside, join(root, "linked"));
  symlinkSync("handbook", join(root, "inside"));
  writeFileSync(
    join(root, CONFIG_FILE),
    configText({
      paths: { docs: ["linked", "inside"], arch_docs: ["linked/SECRET.md"] },
    }),
  );
  const cfg = loadConfig(root);
  assert.deepEqual(cfg.paths.docs, { paths: ["inside"], replace: false });
  assert.deepEqual(cfg.paths.arch_docs, { paths: [], replace: false });
  assert.match(
    cfg.warnings.join("\n"),
    /paths\.docs: "linked" resolves outside the repo/,
  );
  assert.match(
    cfg.warnings.join("\n"),
    /paths\.arch_docs: "linked\/SECRET\.md" resolves outside the repo/,
  );
});

test("a config may leave keys out without warnings", (t) => {
  const cfg = loadConfig(
    tempDir(t, {
      [CONFIG_FILE]: `{
    "version": 1,
    "answers": { "harnesses": ["codex"], "monorepo": "no", "ai_review": null, "ai_review_model": null,
                 "planning_workflow": null },
    "paths": {}
  }`,
    }),
  );
  assert.deepEqual(cfg.answers.harnesses, ["codex"]);
  assert.deepEqual(cfg.warnings, []);
  assert.equal(cfg.answers.error_tickets, null);
  assert.deepEqual(cfg.paths.docs, { paths: [], replace: false });
});

test("skips take only a reason: verdict fields are dropped with a warning", (t) => {
  const cfg = loadConfig(
    tempDir(t, {
      [CONFIG_FILE]: configText({
        skips: {
          "coverage-floor": {
            status: "N/A",
            reason: "Docs-only repo: no code to cover.",
          },
          "secrets-scanning": {
            status: "Pass",
            remediation: "x",
            evidence: "y",
            confidence: "final",
          },
        },
      }),
    }),
  );
  const w = cfg.warnings.join("\n");
  assert.match(
    w,
    /skips\.coverage-floor\.status is not supported: a skip keeps the scanner's verdict/,
  );
  for (const k of ["status", "remediation", "evidence", "confidence"]) {
    assert.match(
      w,
      new RegExp(
        `skips\\.secrets-scanning\\.${k} is not supported: a skip keeps the scanner's verdict`,
      ),
    );
  }
  assert.match(
    w,
    /skips\.secrets-scanning\.reason is required \(skip ignored\)/,
  );
  assert.deepEqual(cfg.skips, {
    "coverage-floor": { reason: "Docs-only repo: no code to cover." },
  });
});

test("a leftover checks section points at skips and sets nothing", (t) => {
  const v = templateValues();
  delete v.skips;
  v.checks = { 60: { status: "Pass", reason: "Org-level scanning." } };
  const cfg = loadConfig(tempDir(t, { [CONFIG_FILE]: JSON.stringify(v) }));
  assert.match(
    cfg.warnings.join("\n"),
    /checks is not supported \(ignored\): results can't be overridden; use skips/,
  );
  assert.deepEqual(cfg.skips, {});
  assert.equal("checks" in cfg, false);
});

test("mergePaths extends, dedups, replaces, and ignores a missing entry", () => {
  assert.deepEqual(mergePaths(["docs", "doc"], undefined), ["docs", "doc"]);
  assert.deepEqual(
    mergePaths(["docs", "doc"], {
      paths: ["handbook", "docs"],
      replace: false,
    }),
    ["docs", "doc", "handbook"],
  );
  assert.deepEqual(
    mergePaths(["docs", "doc"], { paths: ["handbook"], replace: true }),
    ["handbook"],
  );
  assert.deepEqual(mergePaths(["docs"], { paths: [], replace: true }), []);
});

test("mergeAnswers: flag beats config beats null, per key", () => {
  const { answers, sources } = mergeAnswers(
    { harnesses: ["claude-code"], monorepo: null },
    {
      harnesses: ["cursor"],
      monorepo: "no",
      ai_review: "yes",
      planning_workflow: null,
    },
  );
  assert.deepEqual(answers.harnesses, ["claude-code"]);
  assert.equal(answers.monorepo, "no");
  assert.equal(answers.ai_review, "yes");
  assert.equal(answers.planning_workflow, null);
  assert.deepEqual(Object.keys(answers), ANSWER_KEYS);
  assert.deepEqual(sources, {
    harnesses: "flag",
    monorepo: "config",
    ai_review: "config",
    ai_review_model: null,
    planning_workflow: null,
    error_tickets: null,
    code_health: null,
    required_checks: null,
    secret_scanning: null,
  });
});

test("buildVerdicts attaches skips to scored checks only, and skipsInScope lists them all", () => {
  const facts = {
    specs: { detected: false, planning_mentions: [] },
    answer_sources: { planning_workflow: "config" },
    config: {
      path: CONFIG_FILE,
      found: true,
      paths: {},
      warnings: [],
      skips: {
        "coding-standards": { reason: "Agents read the wiki." },
        "planning-workflow": { reason: "Plans live in Jira." },
      },
    },
  };
  const plain = buildVerdicts(
    { ...facts, config: { ...facts.config, skips: {} } },
    { planning_workflow: "no" },
  );
  const v = buildVerdicts(facts, { planning_workflow: "no" });
  assert.equal(
    v["coding-standards"],
    undefined,
    "no verdict to attach a judgment check's skip to",
  );
  assert.deepEqual(v["planning-workflow"], {
    ...plain["planning-workflow"],
    skip: { reason: "Plans live in Jira." },
  });
  assert.ok(
    Object.values(v)
      .filter((x) => x !== v["planning-workflow"])
      .every((x) => !("skip" in x)),
  );
  assert.deepEqual(appliedConfig({ ...facts, verdicts: v }).skips_applied, [
    "coding-standards",
    "planning-workflow",
  ]);
  assert.deepEqual(
    appliedConfig({
      ...facts,
      verdicts: buildVerdicts(facts, { planning_workflow: "no" }),
    }).skips_applied,
    ["coding-standards", "planning-workflow"],
  );
});

test("a config that fails to parse exits 5 with the path on stderr", (t) => {
  const root = repo(t, { [CONFIG_FILE]: '{ "version": 1, oops }' });
  const r = spawnSync(process.execPath, [AUDIT], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(r.status, 5);
  assert.match(r.stderr, /cannot parse \.ai-readiness\.jsonc/);
  const top = repo(t, { "ci/a.jsonc": '"just a string"' });
  const r2 = spawnSync(process.execPath, [AUDIT, "--config", "ci/a.jsonc"], {
    cwd: top,
    encoding: "utf8",
  });
  assert.equal(r2.status, 5);
  assert.match(r2.stderr, /ci\/a\.jsonc: the top level must be a JSON object/);
});

test("answers: flags beat the config and answer_sources says which won", (t) => {
  const root = repo(t, {
    [CONFIG_FILE]: configText({
      answers: {
        harnesses: ["cursor"],
        monorepo: "no",
        ai_review: "partially",
      },
    }),
  });
  const facts = gatherInProcess(root, ["--harnesses", "claude-code"]);
  assert.deepEqual(facts.answers.harnesses, ["claude-code"]);
  assert.equal(facts.answers.monorepo, "no");
  assert.equal(facts.answers.ai_review, "partially");
  assert.equal(facts.answer_sources.harnesses, "flag");
  assert.equal(facts.answer_sources.monorepo, "config");
  assert.equal(facts.answer_sources.planning_workflow, null);
  const fromConfig = gatherInProcess(root);
  assert.deepEqual(fromConfig.answers.harnesses, ["cursor"]);
  assert.equal(
    fromConfig.verdicts["long-form-doc-references"].confidence,
    "final",
  );
});

test("skips keep the script's verdict and list unscored checks", (t) => {
  const skips = {
    "agents-md-only-instruction-file": {
      reason: "AGENTS.md is generated by the platform team.",
    },
    "coding-standards": { reason: "Agents read the wiki." },
    "secrets-scanning": { reason: "Org-level scanning outside the repo." },
  };
  const root = repo(t, { [CONFIG_FILE]: configText({ skips }) });
  const plain = repo(t);
  const facts = gatherInProcess(root);
  const control = gatherInProcess(plain);
  assert.equal(facts.config.found, true);
  assert.deepEqual(facts.config.warnings, []);
  assert.deepEqual(facts.config.skips, skips);
  assert.deepEqual(facts.verdicts["agents-md-only-instruction-file"], {
    ...control.verdicts["agents-md-only-instruction-file"],
    skip: { reason: skips["agents-md-only-instruction-file"].reason },
  });
  assert.deepEqual(facts.verdicts["secrets-scanning"], {
    ...control.verdicts["secrets-scanning"],
    skip: { reason: skips["secrets-scanning"].reason },
  });
  assert.equal(
    facts.verdicts["coding-standards"],
    undefined,
    "judgment check: no verdict",
  );
  assert.deepEqual(facts.config_applied.skips_applied, [
    "agents-md-only-instruction-file",
    "coding-standards",
    "secrets-scanning",
  ]);
  for (const [n, v] of Object.entries(facts.verdicts)) {
    if (!["agents-md-only-instruction-file", "secrets-scanning"].includes(n))
      assert.deepEqual(v, control.verdicts[n], `check ${n}`);
  }
});

test("audit.mjs never writes the config file", (t) => {
  const root = repo(t);
  const facts = gatherInProcess(root);
  assert.equal(facts.config.found, false);
  assert.equal(facts.config_applied, null);
  assert.equal(existsSync(join(root, CONFIG_FILE)), false);
});

test("--init-config --write creates the template once and refuses to overwrite", (t) => {
  const root = repo(t);
  mkdirSync(join(root, "sub"));
  const first = spawnSync(
    process.execPath,
    [AUDIT, "--init-config", "--write"],
    { cwd: join(root, "sub"), encoding: "utf8" },
  );
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /wrote \.ai-readiness\.jsonc at the repo root/);
  assert.equal(readFileSync(join(root, CONFIG_FILE), "utf8"), configTemplate());
  assert.equal(existsSync(join(root, "sub", CONFIG_FILE)), false);

  const custom = configText({ answers: { planning_workflow: "no" } });
  writeFileSync(join(root, CONFIG_FILE), custom);
  const again = spawnSync(
    process.execPath,
    [AUDIT, "--init-config", "--write"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(again.status, 6);
  assert.match(
    again.stderr,
    /\.ai-readiness\.jsonc already exists at the repo root; not overwriting it/,
  );
  assert.equal(again.stdout, "");
  assert.equal(readFileSync(join(root, CONFIG_FILE), "utf8"), custom);

  const bare = tempDir(t);
  const outside = spawnSync(
    process.execPath,
    [AUDIT, "--init-config", "--write"],
    { cwd: bare, encoding: "utf8" },
  );
  assert.equal(outside.status, 2);
  assert.equal(existsSync(join(bare, CONFIG_FILE)), false);
});

test("--config accepts absolute paths inside the repo", (t) => {
  const root = repo(t, {
    "ci/audit.jsonc": configText({ answers: { error_tickets: "some" } }),
  });
  const facts = gatherInProcess(root, [
    "--config",
    join(root, "ci/audit.jsonc"),
  ]);
  assert.equal(facts.config.path, "ci/audit.jsonc");
  assert.equal(facts.answers.error_tickets, "some");
  assert.equal(existsSync(join(root, CONFIG_FILE)), false);
  const missing = gatherInProcess(root, ["--config=nope.jsonc"]);
  assert.equal(missing.config.found, false);
  assert.equal(existsSync(join(root, CONFIG_FILE)), false);
});

test("--init-config prints the template, writes nothing, and parses to the defaults", (t) => {
  const root = repo(t);
  const out = execFileSync(process.execPath, [AUDIT, "--init-config"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(out, configTemplate());
  assert.deepEqual(parseJsonc(out), templateValues());
  assert.equal(existsSync(join(root, CONFIG_FILE)), false);
});

test("the generated template changes no verdict, untracked or committed", (t) => {
  const root = repo(t);
  const args = ["--harnesses", "claude-code", "--monorepo", "no"];
  const before = gatherInProcess(root, args);
  execFileSync(process.execPath, [AUDIT, "--init-config", "--write"], {
    cwd: root,
    stdio: "pipe",
  });
  const rerun = gatherInProcess(root, args);
  assert.equal(rerun.config.found, true);
  assert.deepEqual(rerun.verdicts, before.verdicts);
  assert.deepEqual(rerun.documentation_set, before.documentation_set);

  const twin = repo(t);
  const commit = (cwd, ...extra) =>
    execFileSync(
      "git",
      [
        "commit",
        "-q",
        "--no-verify",
        ...extra,
        "-m",
        "chore: add ai-repo-readiness-audit config",
      ],
      { cwd, stdio: "pipe" },
    );
  execFileSync("git", ["add", CONFIG_FILE], { cwd: root, stdio: "pipe" });
  commit(root);
  commit(twin, "--allow-empty");
  const committed = gatherInProcess(root, args);
  const control = gatherInProcess(twin, args);
  assert.deepEqual(committed.verdicts, control.verdicts);
  assert.deepEqual(committed.inventory, control.inventory);
});

test("deterministic-report passes --config through and writes no config file", (t) => {
  const root = repo(t, {
    "ci/audit.jsonc": configText({
      skips: { "coding-standards": { reason: "Covered by the wiki." } },
    }),
  });
  execFileSync(process.execPath, [REPORT, "--config", "ci/audit.jsonc"], {
    cwd: root,
    encoding: "utf8",
  });
  const json = JSON.parse(
    readFileSync(join(root, "docs/ai-native-audit.deterministic.json"), "utf8"),
  );
  const standards = json.not_evaluated.find((s) => s.id === "coding-standards");
  assert.equal(standards.reason, "judgment");
  assert.deepEqual(standards.skip, { reason: "Covered by the wiki." });
  assert.deepEqual(json.config.skips_applied, ["coding-standards"]);
  assert.equal(existsSync(join(root, CONFIG_FILE)), false);
});

test("a replace list with no usable paths keeps the built-in search; a literal [] switches it off", (t) => {
  const typo = loadConfig(
    tempDir(t, {
      [CONFIG_FILE]: `{ "paths": { "docs": { "replace": ["no-such-dir"] } } }`,
    }),
  );
  assert.deepEqual(typo.paths.docs, { paths: [], replace: false });
  assert.ok(
    typo.warnings.some(
      (w) =>
        w ===
        "paths.docs.replace has no usable paths; using the built-in search",
    ),
  );
  const off = loadConfig(
    tempDir(t, { [CONFIG_FILE]: `{ "paths": { "docs": { "replace": [] } } }` }),
  );
  assert.deepEqual(off.paths.docs, { paths: [], replace: true });
});

test("skip reasons are clipped like verdict evidence", () => {
  const long = "x".repeat(400);
  const v = buildVerdicts(
    {
      specs: { detected: false, planning_mentions: [] },
      config: { skips: { "planning-workflow": { reason: long } } },
    },
    { planning_workflow: "no" },
  );
  assert.ok(
    v["planning-workflow"].skip.reason.length <= 200,
    `reason ${v["planning-workflow"].skip.reason.length}`,
  );
});
