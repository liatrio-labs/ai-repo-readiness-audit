import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, lib, makeRepo } from "./helpers.mjs";

const { CHECK_IDS } = await lib("checks");
const { isEffortGated } = await lib("effort");
const { ANSWER_KEYS, CONFIG_FILE } = await lib("config");

const SCRIPTS = join(REPO_ROOT, "ai-repo-readiness-audit/scripts");
const AUDIT_JSON = "docs/ai-native-audit.json";
const AUDIT_HTML = "docs/ai-native-audit.html";
const MODEL = "pipeline-test-model";
const JUDGED_STATUSES = ["Pass", "Partial", "Fail", "N/A"];

const ANSWER_FLAGS = [
  ["--harnesses", "claude-code,other"],
  ["--monorepo", "no"],
  ["--ai-review", "yes"],
  ["--ai-review-model", "different-model"],
  ["--planning-workflow", "github-issues"],
  ["--error-tickets", "no"],
  ["--code-health", "no"],
  ["--required-checks", "yes"],
  ["--secret-scanning", "scanning"],
].flat();

const FIXTURE = {
  "AGENTS.md": [
    "# Agents",
    "",
    "Run `npm test` before pushing. Read `docs/ARCHITECTURE.md` before changing structure.",
    "",
    "Never run `git push --force`.",
    "",
  ].join("\n"),
  "README.md": "# Fixture\n\nA small service. See `docs/DEVELOPMENT.md`.\n",
  "docs/ARCHITECTURE.md":
    "# Architecture\n\n`src/server.js` starts the app and `src/routes.js` maps the routes.\n",
  "docs/DEVELOPMENT.md":
    "# Development\n\n```bash\nnpm install\nnpm test\nnpm run lint\n```\n",
  "package.json": JSON.stringify(
    {
      name: "fixture",
      scripts: {
        start: "node src/server.js",
        test: "node --test",
        lint: "eslint .",
      },
      devDependencies: { eslint: "9.0.0" },
    },
    null,
    2,
  ),
  "src/server.js": "import { routes } from './routes.js';\nroutes();\n",
  "src/routes.js": "export function routes() {}\n",
  "test/routes.test.js":
    "import { test } from 'node:test';\ntest('routes', () => {});\n",
  ".github/workflows/ci.yml":
    "on: [pull_request]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: npm ci\n      - run: npm run lint\n      - run: npm test\n",
};

function runScript(cwd, script, args = []) {
  const r = spawnSync(process.execPath, [join(SCRIPTS, script), ...args], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, `${script} ${args.join(" ")}\n${r.stderr}`);
  return r.stdout;
}

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

function judgment(id, i) {
  const status = JUDGED_STATUSES[i % JUDGED_STATUSES.length];
  const fixable = status === "Fail" || status === "Partial";
  return [
    status,
    `Judged ${id} from the rubric.`,
    fixable ? `Fix ${id}.` : null,
  ];
}

function otherStatus(status) {
  return status === "Pass" ? "Fail" : "Pass";
}

function scoringDecisions(verdicts) {
  const checks = {};
  const unjudged = CHECK_IDS.filter((id) => !verdicts[id]);
  unjudged.forEach((id, i) => (checks[id] = judgment(id, i)));

  const changedCandidate = CHECK_IDS.find(
    (id) => verdicts[id]?.confidence === "candidate",
  );
  const status = otherStatus(verdicts[changedCandidate].status);
  checks[changedCandidate] = [
    status,
    "The cited lines say otherwise.",
    status === "Fail" ? "Fix it." : null,
  ];

  const overridden = CHECK_IDS.find(
    (id) => verdicts[id]?.confidence === "final" && !verdicts[id].skip,
  );
  checks[overridden] = [
    verdicts[overridden].status,
    "Override: the user confirmed it from outside the repo.",
    verdicts[overridden].remediation ?? null,
  ];

  return { checks, unjudged, changedCandidate, overridden };
}

function sizing(audit) {
  const effort = {};
  audit.checks.filter(isEffortGated).forEach((c, i) => {
    effort[c.id] = {
      scope: ["low", "medium", "high"][i % 3],
      friction: ["low", "medium"][i % 2],
      why: `Sized ${c.id} from the fixture.`,
    };
  });
  return effort;
}

function changedFiles(root) {
  return execFileSync(
    "git",
    ["status", "--porcelain", "--untracked-files=all"],
    {
      cwd: root,
      encoding: "utf8",
    },
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => line.slice(3))
    .sort();
}

describe("the scripts run in SKILL.md's order produce a complete report", () => {
  const run = {};

  before(() => {
    const repo = makeRepo({
      files: FIXTURE,
      symlinks: { "CLAUDE.md": "AGENTS.md" },
    });
    run.root = repo.root;
    run.cleanup = repo.cleanup;
    const { root } = run;

    run.firstFacts = readJson(runScript(root, "audit.mjs", ["--save"]).trim());
    run.factsPath = runScript(root, "audit.mjs", [
      "--save",
      "--save-config",
      ...ANSWER_FLAGS,
    ]).trim();
    run.facts = readJson(run.factsPath);

    run.worklist = runScript(root, "worklist.mjs", [run.factsPath]);
    run.docsJudged = run.facts.wayfinding.docs_refs.docs.map((doc) => ({
      doc,
      input: runScript(root, "docs-judge-input.mjs", [doc]),
    }));

    run.decisions = scoringDecisions(run.facts.verdicts);
    const changesPath = join(root, ".ai-readiness/changes.json");
    writeFileSync(
      changesPath,
      JSON.stringify({
        model: MODEL,
        narrative: "Most room for improvement is in Wayfinding.",
        checks: run.decisions.checks,
      }),
    );
    runScript(root, "write-audit.mjs", [run.factsPath, changesPath]);
    runScript(root, "render-report.mjs", [AUDIT_JSON, AUDIT_HTML]);
    run.written = readJson(join(root, AUDIT_JSON));

    run.effort = sizing(run.written);
    const effortPath = join(root, ".ai-readiness/effort.json");
    writeFileSync(effortPath, JSON.stringify({ effort: run.effort }));
    runScript(root, "apply-effort.mjs", [AUDIT_JSON, effortPath]);
    runScript(root, "render-report.mjs", [AUDIT_JSON, AUDIT_HTML]);

    run.audit = readJson(join(root, AUDIT_JSON));
    run.html = readFileSync(join(root, AUDIT_HTML), "utf8");
    run.summary = runScript(root, "summary.mjs", [AUDIT_JSON]);
    run.top = runScript(root, "summary.mjs", [AUDIT_JSON, "--top"]);
  });

  after(() => run.cleanup?.());

  test("the rerun takes every pre-flight answer as a flag and saves them all", () => {
    assert.equal(run.firstFacts.git_repo, true);
    for (const key of ANSWER_KEYS)
      assert.equal(run.facts.answer_sources[key], "flag", key);
    assert.equal(run.facts.config_save.status, "saved");
    assert.deepEqual(
      [...run.facts.config_save.saved].sort(),
      [...ANSWER_KEYS].sort(),
    );
    assert.ok(existsSync(join(run.root, CONFIG_FILE)));
  });

  test("the worklist lists every final verdict and every open check by ID", () => {
    for (const id of CHECK_IDS) {
      const v = run.facts.verdicts[id];
      if (v?.confidence === "final")
        assert.ok(
          run.worklist.includes(`\n${id} ${v.status} — `),
          `final ${id}`,
        );
      else assert.ok(run.worklist.includes(`\`${id}\``), `open ${id}`);
    }
  });

  test("docs-judge-input reads every doc the docs judge covers", () => {
    assert.ok(run.docsJudged.length > 0);
    for (const { doc, input } of run.docsJudged)
      assert.ok(input.trim().length > 0, `empty judge input for ${doc}`);
  });

  test("the audit has one row per check, in a valid status", () => {
    const ids = run.audit.checks.map((c) => c.id);
    assert.deepEqual([...ids].sort(), [...CHECK_IDS].sort());
    for (const c of run.audit.checks) {
      assert.ok(JUDGED_STATUSES.includes(c.status), `${c.id}: ${c.status}`);
      assert.ok(c.evidence.trim(), `${c.id} has no evidence`);
      if (c.status === "Fail" || c.status === "Partial")
        assert.ok(c.remediation?.trim(), `${c.id} has no remediation`);
    }
  });

  test("script verdicts left out of the changes file reach the audit unchanged", () => {
    const byId = new Map(run.audit.checks.map((c) => [c.id, c]));
    for (const [id, v] of Object.entries(run.facts.verdicts)) {
      if (id in run.decisions.checks) continue;
      const row = byId.get(id);
      assert.equal(row.status, v.status, id);
      assert.equal(row.evidence, v.evidence, id);
    }
  });

  test("judged, changed and overridden checks take the changes file's verdict", () => {
    const byId = new Map(run.audit.checks.map((c) => [c.id, c]));
    for (const [id, [status, evidence]] of Object.entries(
      run.decisions.checks,
    )) {
      assert.equal(byId.get(id).status, status, id);
      assert.equal(byId.get(id).evidence, evidence, id);
    }
    for (const id of run.decisions.unjudged)
      assert.equal(byId.get(id).method, "ai", id);
    assert.equal(byId.get(run.decisions.changedCandidate).method, "hybrid");
  });

  test("the summary counts match the rows, and the run records the model", () => {
    const counted = run.audit.checks.filter((c) => !c.skip);
    const count = (s) => counted.filter((c) => c.status === s).length;
    const { pass, partial, fail, na } = run.audit.summary;
    assert.deepEqual(
      { pass, partial, fail, na },
      {
        pass: count("Pass"),
        partial: count("Partial"),
        fail: count("Fail"),
        na: count("N/A"),
      },
    );
    assert.equal(run.audit.run.model, MODEL);
  });

  test("apply-effort sizes every Fail and Partial with a remediation", () => {
    const gated = run.audit.checks.filter(isEffortGated);
    assert.ok(gated.length > 0);
    assert.deepEqual(
      gated.map((c) => c.id).sort(),
      Object.keys(run.effort).sort(),
    );
    for (const c of gated) {
      assert.ok(c.effort?.band, `${c.id} has no effort band`);
      assert.ok(c.effort?.size, `${c.id} has no effort size`);
    }
  });

  test("the HTML report has a row for every check", () => {
    for (const id of CHECK_IDS)
      assert.ok(run.html.includes(`data-check-id="${id}"`), `no row for ${id}`);
  });

  test("summary.mjs prints the score and the report paths, and --top lists fixes", () => {
    assert.match(run.summary, /Score {2}[█░]+ +\d+%/);
    assert.ok(run.summary.includes(AUDIT_HTML), run.summary);
    assert.ok(run.summary.includes(AUDIT_JSON), run.summary);
    assert.match(run.top, /^1\. #\d+ /);
  });

  test("the run changes only the reports and the saved answers", () => {
    assert.deepEqual(
      changedFiles(run.root),
      [CONFIG_FILE, AUDIT_HTML, AUDIT_JSON].sort(),
    );
  });
});
