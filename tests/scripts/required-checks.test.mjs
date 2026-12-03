import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { makeRepo, gatherInProcess } from "./helpers.mjs";

const CI = {
  ".github/workflows/ci.yml":
    "on: pull_request\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm run lint\n",
};
const SETTINGS =
  "repository:\n  name: app\nbranches:\n  - name: main\n    protection:\n      required_status_checks:\n        strict: true\n        contexts:\n          - test\n          - lint\n";
const branches = (...entries) =>
  `branches:\n${entries.map(([name, p]) => `  - name: ${name}\n    protection:\n${p}`).join("")}`;

function audit(t, files) {
  const repo = makeRepo({ files: { ...CI, ...files } });
  t.after(repo.cleanup);
  execFileSync("git", ["branch", "-M", "main"], { cwd: repo.root });
  return gatherInProcess(repo.root);
}
const v59 = (f) => [
  f.verdicts["required-ci-checks"].status,
  f.verdicts["required-ci-checks"].confidence,
];

test("59 offline: the default branch's declared checks are scored like the host's", (t) => {
  const f = audit(t, { ".github/settings.yml": SETTINGS });
  const rc =
    f.security_gates.required_checks_signals.github_settings_yml
      .required_checks;
  assert.deepEqual(
    [rc.line, rc.branch, rc.contexts, rc.required_jobs],
    [6, "main", ["test", "lint"], ["test", "lint"]],
  );
  assert.deepEqual(v59(f), ["Pass", "final"]);
  assert.match(
    f.verdicts["required-ci-checks"].evidence,
    /^\.github\/settings\.yml:6 for main \(no --online\): 2 required check\(s\) \(test, lint\); pull-request jobs required 2\/2\.$/,
  );
  const some = audit(t, {
    ".github/settings.yml": branches([
      "main",
      "      required_status_checks:\n        contexts: [lint]\n",
    ]),
  });
  assert.deepEqual(v59(some), ["Partial", "final"]);
  assert.match(
    some.verdicts["required-ci-checks"].evidence,
    /required 1\/2, not required: test/,
  );
  for (const p of [
    '      required_status_checks: {strict: true, contexts: ["test", lint]}\n',
    "      required_status_checks:\n        checks:\n          - context: test\n            app_id: 15368\n          - context: lint\n",
  ]) {
    assert.deepEqual(
      v59(audit(t, { ".github/settings.yml": branches(["main", p]) })),
      ["Pass", "final"],
    );
  }
  for (const p of [
    "      required_status_checks:\n        checks:\n          - app_id: 15368\n            context: test\n          - context: lint # required\n",
    '      required_status_checks:\n        checks: [{ app_id: 1, context: test }, { context: "lint" }]\n',
    "      required_status_checks:\n        checks:\n          - { app_id: 1, context: test }\n          - {context: lint}\n",
    "      required_status_checks: { strict: true, checks: [{ context: test }, { app_id: 2, context: lint }] }\n",
  ]) {
    assert.deepEqual(
      v59(audit(t, { ".github/settings.yml": branches(["main", p]) })),
      ["Pass", "final"],
      p,
    );
  }
  const other =
    "      required_status_checks:\n        contexts: [lint]\n      required_pull_request_reviews:\n        context: test\n";
  assert.deepEqual(
    v59(audit(t, { ".github/settings.yml": branches(["main", other]) })),
    ["Partial", "final"],
  );
  for (const yml of [
    branches(
      ["main", "      required_status_checks: null\n"],
      [
        "release",
        "      required_status_checks:\n        contexts: [test, lint]\n",
      ],
    ),
    branches([
      "release/*",
      "      required_status_checks:\n        contexts: [test, lint]\n",
    ]),
  ]) {
    assert.deepEqual(v59(audit(t, { ".github/settings.yml": yml })), [
      "N/A",
      "candidate",
    ]);
  }
});

test("59 offline: no signal and no answer is an Unverified N/A, never a Fail", (t) => {
  for (const files of [
    {},
    { ".github/CODEOWNERS": "* @team\n" },
    {
      ".github/settings.yml":
        "repository:\n  name: app\nbranches:\n  - name: main\n    protection:\n      required_status_checks:\n        strict: true\n        contexts: []\n",
    },
  ]) {
    const f = audit(t, files);
    assert.deepEqual(v59(f), ["N/A", "candidate"]);
    assert.match(
      f.verdicts["required-ci-checks"].evidence,
      /^Unverified: branch protection isn't in the repo \(no --online; .*\)\. Ask the user \(answers\.required_checks\), or use --online\.$/,
    );
  }
  assert.match(
    audit(t, { ".github/settings.yml": "repository:\n  name: app\n" }).verdicts[
      "required-ci-checks"
    ].evidence,
    /\.github\/settings\.yml has no entry for branch main/,
  );
  assert.match(
    audit(t, {
      ".github/settings.yml": branches([
        "develop",
        "      required_status_checks:\n        contexts: [test]\n",
      ]),
    }).verdicts["required-ci-checks"].evidence,
    /has no entry for branch main/,
  );
  assert.match(
    audit(t, {
      ".github/settings.yml": branches([
        "main",
        "      enforce_admins: true\n",
      ]),
    }).verdicts["required-ci-checks"].evidence,
    /declares no required checks for main/,
  );
  const label =
    "labels:\n  - name: main\n    color: ff0000\n" +
    branches([
      "main",
      "      required_status_checks:\n        contexts: [test, lint]\n",
    ]);
  assert.deepEqual(v59(audit(t, { ".github/settings.yml": label })), [
    "Pass",
    "final",
  ]);
});

test("59 offline: the answer decides, and contradicting the repo is flagged", (t) => {
  const answer = (a, files = {}) =>
    audit(t, {
      ...files,
      ".ai-readiness.jsonc": JSON.stringify({
        version: 1,
        answers: { required_checks: a },
      }),
    });
  const yes = answer("yes");
  assert.deepEqual(v59(yes), ["Pass", "final"]);
  assert.match(
    yes.verdicts["required-ci-checks"].evidence,
    /^answers\.required_checks: "yes" \(config\); branch protection not read \(no --online\)\.$/,
  );
  const no = answer("no");
  assert.deepEqual(v59(no), ["Fail", "final"]);
  assert.match(
    no.verdicts["required-ci-checks"].remediation,
    /Require every CI job as a status check/,
  );
  const clash = answer("no", { ".github/settings.yml": SETTINGS });
  assert.deepEqual(v59(clash), ["Pass", "final"]);
  assert.deepEqual(
    clash.answer_discrepancies.map((d) => [d.key, d.answer, d.found]),
    [
      [
        "required_checks",
        "no",
        "security_gates.required_checks_signals.github_settings_yml: .github/settings.yml:6",
      ],
    ],
  );
});
