import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT, lib, makeRepo, gatherInProcess } from "./helpers.mjs";

const { buildVerdicts } = await lib("verdicts");
const { HISTORY_CHECKS, shallowWarning } = await lib("detectors/history");

const SCRIPTS = join(REPO_ROOT, "ai-repo-readiness-audit/scripts");
const JUDGE_INPUT = join(SCRIPTS, "docs-judge-input.mjs");
const SUMMARY = join(SCRIPTS, "summary.mjs");
const WORKLIST = join(SCRIPTS, "worklist.mjs");
const WRITE = join(SCRIPTS, "write-audit.mjs");
const REPORT = join(SCRIPTS, "deterministic-report.mjs");
const ANSWERS = ["--harnesses", "claude-code", "--monorepo", "no"];
const NOTE = /^Shallow clone, history cut off; /;

function repos(t, opts, depth = 1) {
  const repo = makeRepo(opts);
  t.after(repo.cleanup);
  const dir = mkdtempSync(join(tmpdir(), "ai-readiness-shallow-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shallow = join(dir, "clone");
  execFileSync(
    "git",
    ["clone", "-q", "--depth", String(depth), `file://${repo.root}`, shallow],
    { stdio: "pipe" },
  );
  return { full: repo.root, shallow };
}

const gha = (on, step) =>
  `name: ci\non: ${on}\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - ${step}\n`;
const CRON = gha(
  "\n  schedule:\n    - cron: '0 6 * * 1'",
  "run: node ai-repo-readiness-audit/scripts/deterministic-report.mjs",
);
const MANUAL = gha(
  "[workflow_dispatch]",
  "run: node ai-repo-readiness-audit/scripts/deterministic-report.mjs",
);
const AUDIT_JSON = "docs/ai-native-audit.json";
const TWO_VERSIONS = [
  { message: "chore: audit 1", files: { [AUDIT_JSON]: '{"v":1}\n' } },
  { message: "chore: audit 2", files: { [AUDIT_JSON]: '{"v":2}\n' } },
];

test("git_history: a full clone says not shallow; a shallow one names the history checks in scope and the deepen", (t) => {
  const { full, shallow } = repos(t, { commits: ["feat: a", "feat: b"] });
  assert.deepEqual(gatherInProcess(full).git_history, {
    shallow: false,
    commits: null,
    checks: [],
    deepen_command: null,
    warning: null,
  });

  const all = gatherInProcess(shallow).git_history;
  assert.equal(all.shallow, true);
  assert.equal(all.commits, 1);
  assert.deepEqual(all.checks, HISTORY_CHECKS);
  assert.deepEqual(all.checks, [
    "commit-and-branch-conventions",
    "docs-match-code",
    "skills-versioned",
    "agents-in-history",
    "readiness-re-run",
  ]);
  assert.equal(all.deepen_command, "git fetch --depth=500");
  assert.doesNotMatch(all.warning, /unshallow/);
  assert.match(
    all.warning,
    /^Shallow clone, history cut off: this clone holds only 1 commit, so 5 checks read too little history/,
  );
  for (const title of [
    "Commit message and branch naming conventions",
    "Docs match the code",
    "Skills are version-controlled and updated",
    "Agents in the commit history",
    "Readiness re-run regularly",
  ])
    assert.ok(all.warning.includes(title), title);
  assert.match(
    all.warning,
    /Deepen with `git fetch --depth=500`, then re-run the audit\.$/,
  );

  assert.deepEqual(gatherInProcess(shallow).git_history.checks, HISTORY_CHECKS);
});

test("git_history: the warning counts commits and checks in the singular too", () => {
  assert.match(
    shallowWarning(1, ["agents-in-history"]),
    /only 1 commit, so one check reads too little history and is a candidate: Agents in the commit history\./,
  );
  assert.match(shallowWarning(500, []), /only 500 commits\. Deepen/);
});

const CONVENTIONS = {
  "AGENTS.md":
    "# Agents\n\n## Conventions\n\nUse conventional commits.\n\nName branches `feature/<desc>`.\n",
};

test("commit-and-branch-conventions: a shallow clone samples one subject and says the history is cut off", (t) => {
  const { full, shallow } = repos(t, {
    files: CONVENTIONS,
    commits: ["feat: a", "fix: b", "chore: c"],
  });
  const f = gatherInProcess(full, [...ANSWERS]);
  const s = gatherInProcess(shallow, [...ANSWERS]);
  assert.equal(f.agents_md_signals.conventions.recent_subjects, 3);
  assert.equal(s.agents_md_signals.conventions.recent_subjects, 1);
  const fv = f.verdicts["commit-and-branch-conventions"];
  const sv = s.verdicts["commit-and-branch-conventions"];
  assert.deepEqual([fv.status, fv.confidence], ["Pass", "candidate"]);
  assert.doesNotMatch(fv.evidence, /Shallow/);
  assert.match(fv.evidence, /3\/3 recent subjects conventional/);
  assert.deepEqual([sv.status, sv.confidence], ["Pass", "candidate"]);
  assert.match(sv.evidence, NOTE);
  assert.match(sv.evidence, /1\/1 recent subjects conventional/);
  assert.ok(sv.inputs.includes("git_history.shallow"));
});

test("commit-and-branch-conventions: Partial and Fail are still reachable on a shallow clone, as candidates", (t) => {
  const { shallow } = repos(t, {
    files: { "AGENTS.md": "# Agents\n\nUse conventional commits.\n" },
  });
  const v = gatherInProcess(shallow, [...ANSWERS]).verdicts[
    "commit-and-branch-conventions"
  ];
  assert.deepEqual([v.status, v.confidence], ["Partial", "candidate"]);
  assert.match(v.evidence, NOTE);
  const none = repos(t, { files: { "AGENTS.md": "# Agents\n" } }).shallow;
  const fail = gatherInProcess(none, [...ANSWERS]).verdicts[
    "commit-and-branch-conventions"
  ];
  assert.deepEqual([fail.status, fail.confidence], ["Fail", "candidate"]);
  assert.match(fail.evidence, NOTE);
});

const SKILL = {
  ".agents/skills/demo/SKILL.md":
    "---\nname: demo\ndescription: Demo skill.\n---\n",
};
const OLD = "2024-01-01T00:00:00Z";

test("skills-versioned: a stale skill looks fresh at the cut-off, so a shallow Pass is a candidate", (t) => {
  const { full, shallow } = repos(t, {
    files: SKILL,
    commits: [
      { message: "feat: skill", date: OLD },
      { message: "docs: readme", files: { "README.md": "# x\n" } },
    ],
  });
  const f = gatherInProcess(full, [...ANSWERS]);
  assert.equal(
    f.skill_packages.packages[0].last_commit_iso.slice(0, 4),
    "2024",
  );
  const fv = f.verdicts["skills-versioned"];
  assert.deepEqual([fv.status, fv.confidence], ["Partial", "final"]);
  assert.doesNotMatch(fv.evidence, /Shallow/);

  const s = gatherInProcess(shallow, [...ANSWERS]);
  assert.equal(s.repo_first_commit_iso, null);
  const sv = s.verdicts["skills-versioned"];
  assert.deepEqual([sv.status, sv.confidence], ["Pass", "candidate"]);
  assert.match(sv.evidence, NOTE);
  assert.equal(sv.remediation, null);
});

test("skills-versioned: a shallow clone cut off over 6 months ago still Partials, final", (t) => {
  const { shallow } = repos(t, {
    files: SKILL,
    commits: [
      { message: "feat: skill", date: OLD },
      { message: "fix: x", date: "2024-02-01T00:00:00Z" },
    ],
  });
  const v = gatherInProcess(shallow, [...ANSWERS]).verdicts["skills-versioned"];
  assert.deepEqual([v.status, v.confidence], ["Partial", "final"]);
  assert.match(v.evidence, NOTE);
});

test("skills-versioned: on a shallow clone Fail, N/A and a young repo's Pass are unchanged", () => {
  const pkg = (o = {}) => ({
    path: "skills/a",
    has_description: true,
    committed: true,
    last_commit_iso: "2025-01-01T00:00:00Z",
    ...o,
  });
  const facts = (o) => ({
    generated_at: "2026-10-28T00:00:00.000Z",
    repo_first_commit_iso: null,
    git_history: { shallow: true },
    skill_packages: { detected: true, packages: [pkg()] },
    ...o,
  });
  const v = (o) => {
    const { status, confidence } = buildVerdicts(facts(o), {})[
      "skills-versioned"
    ];
    return [status, confidence];
  };
  const packages = (o) => ({
    skill_packages: { detected: true, packages: [pkg(o)] },
  });
  assert.deepEqual(v(packages({ committed: false })), ["Fail", "final"]);
  assert.deepEqual(v({ skill_packages: { detected: false, packages: [] } }), [
    "N/A",
    "final",
  ]);
  assert.deepEqual(v({}), ["Partial", "final"]);
  assert.deepEqual(v(packages({ last_commit_iso: "2026-10-01T00:00:00Z" })), [
    "Pass",
    "candidate",
  ]);
  assert.deepEqual(
    v({
      git_history: { shallow: false },
      repo_first_commit_iso: "2026-09-01T00:00:00Z",
    }),
    ["Pass", "final"],
  );
});

test("agents-in-history: a Pass on a shallow clone stays final and says the history is cut off", (t) => {
  const trailer = "feat: a\n\nCo-Authored-By: Claude <noreply@anthropic.com>";
  const { full, shallow } = repos(t, { commits: ["feat: old", trailer] });
  const fv = gatherInProcess(full).verdicts["agents-in-history"];
  assert.deepEqual([fv.status, fv.confidence], ["Pass", "final"]);
  assert.doesNotMatch(fv.evidence, /Shallow/);
  const sv = gatherInProcess(shallow).verdicts["agents-in-history"];
  assert.deepEqual([sv.status, sv.confidence], ["Pass", "final"]);
  assert.match(sv.evidence, NOTE);
});

test("readiness-re-run: a depth-1 clone counts one version, so a full clone's Pass becomes a candidate Partial", (t) => {
  const { full, shallow } = repos(t, {
    files: { ".github/workflows/readiness.yml": CRON },
    commits: TWO_VERSIONS,
  });
  const f = gatherInProcess(full);
  assert.deepEqual(f.momentum.readiness_runs.results, [
    { path: AUDIT_JSON, versions: 2 },
  ]);
  const fv = f.verdicts["readiness-re-run"];
  assert.deepEqual([fv.status, fv.confidence], ["Pass", "final"]);
  assert.doesNotMatch(fv.evidence, /Shallow/);

  const s = gatherInProcess(shallow);
  assert.deepEqual(s.momentum.readiness_runs.results, [
    { path: AUDIT_JSON, versions: 1 },
  ]);
  const sv = s.verdicts["readiness-re-run"];
  assert.deepEqual([sv.status, sv.confidence], ["Partial", "candidate"]);
  assert.match(sv.evidence, NOTE);
  assert.match(sv.remediation, /Commit the audit JSON/);
});

test("readiness-re-run: on a shallow clone Pass stays final, a stored-only Partial is a candidate, and Fail is unchanged", (t) => {
  const pass = repos(
    t,
    {
      files: { ".github/workflows/readiness.yml": CRON },
      commits: TWO_VERSIONS,
    },
    2,
  ).shallow;
  const pv = gatherInProcess(pass).verdicts["readiness-re-run"];
  assert.deepEqual([pv.status, pv.confidence], ["Pass", "final"]);
  assert.match(pv.evidence, NOTE);

  const stored = repos(t, {
    files: { ".github/workflows/readiness.yml": MANUAL },
    commits: TWO_VERSIONS,
  }).shallow;
  const sv = gatherInProcess(stored).verdicts["readiness-re-run"];
  assert.deepEqual([sv.status, sv.confidence], ["Partial", "candidate"]);
  assert.match(sv.evidence, NOTE);

  const fail = repos(t, {
    files: { ".github/workflows/readiness.yml": MANUAL },
  }).shallow;
  const fv = gatherInProcess(fail).verdicts["readiness-re-run"];
  assert.deepEqual([fv.status, fv.confidence], ["Fail", "final"]);
  assert.doesNotMatch(fv.evidence, /Shallow/);
});

test("docs-judge-input: a shallow clone starts with the warning; a full clone has none", (t) => {
  const { full, shallow } = repos(t, {
    files: {
      "README.md": "# Demo\n\nRun `node src/index.js`.\n",
      "src/index.js": "console.log(1);\n",
    },
    commits: [
      "docs: readme",
      {
        message: "feat: change code",
        files: { "src/index.js": "console.log(2);\n" },
      },
    ],
  });
  const input = (cwd) =>
    execFileSync(process.execPath, [JUDGE_INPUT, "README.md"], {
      cwd,
      encoding: "utf8",
    });
  const f = input(full);
  assert.doesNotMatch(f, /SHALLOW|Shallow/);
  assert.match(
    f,
    /=== CODE COMMITS SINCE THE DOC LAST CHANGED \([0-9a-f]{7}, [\d-]+\) ===\n[0-9a-f]+ [\d-]+ feat: change code/,
  );

  const s = input(shallow);
  assert.match(
    s,
    /^=== WARNING: SHALLOW CLONE, HISTORY CUT OFF ===\nShallow clone, history cut off: /,
  );
  assert.match(
    s,
    /start Check docs-match-code's evidence with "Shallow clone, history cut off;"/,
  );
  assert.match(s, /deepen with `git fetch --depth=500`/);
  assert.match(
    s,
    /=== CODE COMMITS SINCE THE DOC LAST CHANGED \([0-9a-f]{7}, [\d-]+; shallow clone, history cut off\) ===\n\(none\)/,
  );
  const small = execFileSync(
    process.execPath,
    [JUDGE_INPUT, "README.md", "--max-bytes", "1000"],
    { cwd: shallow, encoding: "utf8" },
  );
  assert.match(small, /^=== WARNING: SHALLOW CLONE/);
});

test("write-audit copies git_history into the audit JSON on a shallow clone, and summary.mjs and the worklist warn", (t) => {
  const { full, shallow } = repos(t, {
    files: {
      "AGENTS.md": "# Agents\n",
      "package.json": '{"name":"fixture"}\n',
    },
    commits: ["feat: a", "feat: b"],
  });
  const audit = (root) => {
    const facts = gatherInProcess(root, ANSWERS);
    const factsPath = join(root, "facts.json");
    const changesPath = join(root, "changes.json");
    writeFileSync(factsPath, JSON.stringify(facts));
    const judged = Object.fromEntries(
      Object.keys(facts.arm_map)
        .filter((id) => !facts.verdicts[id])
        .map((id) => [id, ["Fail", "Judged.", "Fix it."]]),
    );
    writeFileSync(
      changesPath,
      JSON.stringify({
        narrative: "Most room in Handoff.",
        answers: { ai_review: "no" },
        checks: judged,
      }),
    );
    const r = spawnSync(process.execPath, [WRITE, factsPath, changesPath], {
      cwd: root,
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    const json = join(root, "docs/ai-native-audit.json");
    return {
      facts,
      json: JSON.parse(readFileSync(json, "utf8")),
      summary: execFileSync(process.execPath, [SUMMARY, json], {
        cwd: root,
        encoding: "utf8",
      }),
      worklist: execFileSync(process.execPath, [WORKLIST, factsPath], {
        encoding: "utf8",
      }),
    };
  };

  const f = audit(full);
  assert.equal("git_history" in f.json, false);
  assert.doesNotMatch(f.summary, /Shallow|git fetch/);
  assert.doesNotMatch(f.worklist, /this clone holds/);

  const s = audit(shallow);
  assert.deepEqual(s.json.git_history, s.facts.git_history);
  assert.match(
    s.summary,
    /\n ⚠ Shallow clone: history cut off at 1 commit\n {2}These checks read too little of it:\n/,
  );
  for (const title of [
    "Commit message and branch naming conventions",
    "Docs match the code",
    "Agents in the commit history",
  ]) {
    assert.match(s.summary, new RegExp(`\\n {2}· ${title}\\n`));
  }
  assert.match(
    s.summary,
    /\n {2}Deepen, then re-run the audit:\n {2}git fetch --depth=500\n\n BY PHASE\n/,
  );
  for (const l of s.summary.trimEnd().split("\n")) {
    assert.ok([...l].length <= 50, `too wide: ${l}`);
    assert.doesNotMatch(l, /\s$/, `trailing space: ${l}`);
  }
  assert.match(
    s.worklist,
    /^# Worklist: .+\n\nShallow clone, history cut off: this clone holds only 1 commit/,
  );
});

test("summary.mjs wraps a long check title and the deterministic report carries git_history", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "summary-shallow-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const json = join(dir, "audit.json");
  writeFileSync(
    json,
    JSON.stringify({
      checks: [],
      git_history: {
        shallow: true,
        commits: null,
        checks: ["mcp-server-docs"],
        deepen_command: "git fetch --depth=500",
      },
    }),
  );
  const out = execFileSync(process.execPath, [SUMMARY, json], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.match(
    out,
    /⚠ Shallow clone: history cut off\n {2}This check reads too little of it:\n {2}· Docs say when and how to use each MCP server,\n {4}and how to authenticate\n/,
  );
  for (const l of out.trimEnd().split("\n"))
    assert.ok([...l].length <= 50, `too wide: ${l}`);

  const { shallow } = repos(t, { files: { "AGENTS.md": "# Agents\n" } });
  mkdirSync(join(shallow, "out"));
  const r = spawnSync(
    process.execPath,
    [REPORT, ...ANSWERS, "--out", join(shallow, "out/det.json")],
    { cwd: shallow, encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  const det = JSON.parse(readFileSync(join(shallow, "out/det.json"), "utf8"));
  assert.equal(det.git_history.shallow, true);
  assert.match(
    det.summary.narrative,
    /Shallow clone, history cut off: deepen with git fetch --depth=500 and re-run\./,
  );
});
