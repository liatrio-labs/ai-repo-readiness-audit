import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AUDIT, REPO_ROOT, makeRepo } from "./helpers.mjs";

const REPORT = join(
  REPO_ROOT,
  "ai-repo-readiness-audit/scripts/deterministic-report.mjs",
);

const skip =
  process.platform === "win32" ? "fake CLIs are POSIX scripts" : false;

const FAKE = `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2).join(" ");
fs.appendFileSync(process.env.FAKE_LOG, require("path").basename(process.argv[1]) + " " + args + "\\n");
const r = JSON.parse(fs.readFileSync(process.env.FAKE_RESPONSES, "utf8"))[args] ?? { code: 1, stderr: "Not Found (HTTP 404)" };
if (r.stdout) process.stdout.write(typeof r.stdout === "string" ? r.stdout : JSON.stringify(r.stdout));
if (r.stderr) process.stderr.write(r.stderr + "\\n");
process.exit(r.code ?? 0);
`;

const WORKFLOW = [
  "on: pull_request",
  "jobs:",
  "  test:",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - run: npm test",
  "  lint:",
  "    name: Lint",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - run: npm run lint",
  "",
].join("\n");

function audit(
  t,
  {
    clis = {},
    online = true,
    remote = "https://github.com/acme/widget.git",
    files = {},
    report = false,
  } = {},
) {
  const repo = makeRepo({
    files: {
      ".github/workflows/ci.yml": WORKFLOW,
      ".github/CODEOWNERS": "* @acme/devs\n",
      ...files,
    },
    remote,
  });
  const bin = mkdtempSync(join(tmpdir(), "ai-readiness-bin-"));
  t.after(() => {
    repo.cleanup();
    rmSync(bin, { recursive: true, force: true });
  });
  for (const tool of ["git", "node"])
    symlinkSync(
      execFileSync("which", [tool], { encoding: "utf8" }).trim(),
      join(bin, tool),
    );
  const responses = join(bin, "responses.json");
  const log = join(bin, "calls.log");
  writeFileSync(log, "");
  const all = {};
  for (const [cli, map] of Object.entries(clis)) {
    if (map === null) continue;
    writeFileSync(join(bin, cli), FAKE);
    chmodSync(join(bin, cli), 0o755);
    for (const [k, v] of Object.entries(map)) all[k] = v;
  }
  writeFileSync(responses, JSON.stringify(all));
  const env = {
    ...process.env,
    PATH: bin,
    FAKE_LOG: log,
    FAKE_RESPONSES: responses,
  };
  const flags = [...(online ? ["--online"] : [])];
  const calls = () =>
    existsSync(log)
      ? readFileSync(log, "utf8").split("\n").filter(Boolean)
      : [];
  if (report) {
    const outFile = join(bin, "report.json");
    execFileSync(process.execPath, [REPORT, ...flags, "--out", outFile], {
      cwd: repo.root,
      encoding: "utf8",
      env,
    });
    return { facts: JSON.parse(readFileSync(outFile, "utf8")), calls: calls() };
  }
  const out = execFileSync(process.execPath, [AUDIT, ...flags], {
    cwd: repo.root,
    encoding: "utf8",
    env,
  });
  return { facts: JSON.parse(out), calls: calls() };
}

const R = "repos/acme/widget";
const RUNS =
  "run list --limit 100 --status completed --json event,headBranch,headSha,conclusion,startedAt,updatedAt --repo acme/widget";
const PULLS = `${R}/pulls?state=all&sort=updated&direction=desc&per_page=3`;
const ok = (stdout) => ({ code: 0, stdout });
const gh = (extra = {}) => ({
  "auth status": ok("Logged in"),
  [`api ${R}`]: ok({ default_branch: "main" }),
  [`api ${R}/rules/branches/main`]: ok([]),
  ...extra,
});
const protection = (contexts, reviews = 1, owners = false) =>
  ok({
    required_status_checks: {
      contexts,
      checks: contexts.map((context) => ({ context })),
    },
    required_pull_request_reviews: {
      required_approving_review_count: reviews,
      require_code_owner_reviews: owners,
    },
  });

test(
  "--online with full GitHub branch protection gives final Pass on required CI checks and human review",
  { skip },
  (t) => {
    const { facts, calls } = audit(t, {
      clis: {
        gh: gh({
          [`api ${R}/branches/main/protection`]: protection(
            ["test", "Lint"],
            2,
            true,
          ),
        }),
      },
    });
    assert.equal(facts.online.status, "answered");
    assert.deepEqual(facts.online.required_checks.required_jobs.sort(), [
      "Lint",
      "test",
    ]);
    assert.deepEqual(facts.online.reviews, {
      approving_review_count: 2,
      code_owner_reviews: true,
    });
    assert.deepEqual(
      [
        facts.verdicts["required-ci-checks"].status,
        facts.verdicts["required-ci-checks"].confidence,
      ],
      ["Pass", "final"],
    );
    assert.deepEqual(
      [
        facts.verdicts["human-review"].status,
        facts.verdicts["human-review"].confidence,
      ],
      ["Pass", "final"],
    );
    assert.deepEqual(calls, [
      `gh api ${R}`,
      `gh api ${R}/branches/main/protection`,
      `gh api ${R}/rules/branches/main`,
      `gh ${RUNS}`,
      `gh api ${PULLS}`,
      `gh api ${R}/commits/main/check-runs?per_page=100`,
      `gh api ${R}/commits/main/status`,
    ]);
  },
);

test(
  "a token that works while `gh auth status` fails still reads branch protection and secret scanning",
  { skip },
  (t) => {
    const sa = {
      default_branch: "main",
      security_and_analysis: {
        secret_scanning: { status: "enabled" },
        secret_scanning_push_protection: { status: "enabled" },
      },
    };
    const { facts, calls } = audit(t, {
      clis: {
        gh: gh({
          "auth status": {
            code: 1,
            stderr: "The token in GH_TOKEN is invalid.",
          },
          [`api ${R}`]: ok(sa),
          [`api ${R}/branches/main/protection`]: protection(["test", "Lint"]),
        }),
      },
    });
    assert.equal(facts.online.status, "answered");
    assert.ok(!calls.includes("gh auth status"), "no auth status pre-check");
    assert.deepEqual(
      [
        facts.verdicts["required-ci-checks"].status,
        facts.verdicts["required-ci-checks"].confidence,
      ],
      ["Pass", "final"],
    );
    assert.equal(facts.online.secret_scanning.status, "answered");
    assert.equal(facts.verdicts["secrets-scanning"].status, "Pass");
  },
);

test(
  "GitLab: a token that works while `glab auth status` fails still reads the project",
  { skip },
  (t) => {
    const id = "acme%2Fwidget";
    const { facts, calls } = audit(t, {
      remote: "https://gitlab.com/acme/widget.git",
      files: { ".gitlab-ci.yml": "test:\n  script:\n    - npm test\n" },
      clis: {
        glab: {
          "auth status": { code: 1, stderr: "not logged in" },
          [`api projects/${id}`]: ok({
            default_branch: "main",
            only_allow_merge_if_pipeline_succeeds: true,
          }),
          [`api projects/${id}/protected_branches`]: ok([]),
          [`api projects/${id}/approval_rules`]: ok([]),
        },
      },
    });
    assert.equal(facts.online.status, "answered");
    assert.ok(!calls.includes("glab auth status"), "no auth status pre-check");
    const unsigned = audit(t, {
      remote: "https://gitlab.com/acme/widget.git",
      clis: {
        glab: {
          [`api projects/${id}`]: {
            code: 1,
            stderr: "glab: 401 Unauthorized (HTTP 401)",
          },
        },
      },
    }).facts;
    assert.match(
      unsigned.online.reason,
      /^glab is not signed in to gitlab\.com/,
    );
  },
);

test(
  "a pull-request job that isn't required gives final Partial, and none required gives Fail",
  { skip },
  (t) => {
    const some = audit(t, {
      clis: {
        gh: gh({ [`api ${R}/branches/main/protection`]: protection(["test"]) }),
      },
    }).facts;
    assert.deepEqual(
      [
        some.verdicts["required-ci-checks"].status,
        some.verdicts["required-ci-checks"].confidence,
      ],
      ["Partial", "final"],
    );
    assert.deepEqual(some.online.required_checks.not_required_jobs, ["Lint"]);
    const none = audit(t, {
      clis: {
        gh: gh({
          [`api ${R}/branches/main/protection`]: {
            code: 1,
            stderr: "gh: Branch not protected (HTTP 404)",
          },
        }),
      },
    }).facts;
    assert.equal(none.online.classic.protected, false);
    assert.deepEqual(
      [
        none.verdicts["required-ci-checks"].status,
        none.verdicts["required-ci-checks"].confidence,
      ],
      ["Fail", "final"],
    );
    assert.deepEqual(
      [
        none.verdicts["human-review"].status,
        none.verdicts["human-review"].confidence,
      ],
      ["Partial", "candidate"],
    );
  },
);

test(
  "rulesets alone count, but without classic protection a non-Pass stays a candidate",
  { skip },
  (t) => {
    const rules = (contexts) =>
      ok([
        {
          type: "required_status_checks",
          parameters: {
            required_status_checks: contexts.map((context) => ({ context })),
          },
        },
        {
          type: "pull_request",
          parameters: {
            required_approving_review_count: 1,
            require_code_owner_review: false,
          },
        },
      ]);
    const forbidden = {
      code: 1,
      stderr: "gh: Must have admin rights to Repository. (HTTP 403)",
    };
    const all = audit(t, {
      clis: {
        gh: gh({
          [`api ${R}/branches/main/protection`]: forbidden,
          [`api ${R}/rules/branches/main`]: rules(["test", "Lint"]),
        }),
      },
    }).facts;
    assert.equal(all.online.complete, false);
    assert.deepEqual(
      [
        all.verdicts["required-ci-checks"].status,
        all.verdicts["required-ci-checks"].confidence,
      ],
      ["Pass", "final"],
    );
    assert.match(
      all.verdicts["required-ci-checks"].evidence,
      /rulesets \(classic branch protection unreadable\)/,
    );
    assert.match(
      all.verdicts["human-review"].evidence,
      /^github rulesets require 1 approving review\(s\) on main; classic branch protection unreadable\.$/,
    );
    const part = audit(t, {
      clis: {
        gh: gh({
          [`api ${R}/branches/main/protection`]: forbidden,
          [`api ${R}/rules/branches/main`]: rules(["test"]),
        }),
      },
    }).facts;
    assert.deepEqual(
      [
        part.verdicts["required-ci-checks"].status,
        part.verdicts["required-ci-checks"].confidence,
      ],
      ["Partial", "candidate"],
    );
  },
);

test(
  "a 403 on everything, no sign-in, or no gh gives unverifiable and repo-side candidates",
  { skip },
  (t) => {
    const forbidden = {
      code: 1,
      stderr: "gh: Resource not accessible (HTTP 403)",
    };
    const cases = {
      "HTTP 403": gh({
        [`api ${R}/branches/main/protection`]: forbidden,
        [`api ${R}/rules/branches/main`]: forbidden,
      }),
      "not signed in": {
        "auth status": {
          code: 1,
          stderr: "You are not logged into any GitHub hosts.",
        },
        [`api ${R}`]: { code: 1, stderr: "gh: Bad credentials (HTTP 401)" },
      },
      "no repo access": {
        "auth status": ok("Logged in"),
        [`api ${R}`]: { code: 1, stderr: "gh: Not Found (HTTP 404)" },
      },
    };
    for (const [label, map] of Object.entries(cases)) {
      const { facts } = audit(t, { clis: { gh: map } });
      assert.equal(facts.online.status, "unverifiable", label);
      assert.ok(facts.online.reason, label);
      assert.deepEqual(
        [
          facts.verdicts["required-ci-checks"].status,
          facts.verdicts["required-ci-checks"].confidence,
        ],
        ["N/A", "candidate"],
        label,
      );
      assert.match(
        facts.verdicts["required-ci-checks"].evidence,
        /^Unverified: branch protection isn't in the repo \(--online: unverifiable/,
        label,
      );
      assert.equal(facts.verdicts["human-review"], undefined, label);
    }
    const unsigned = audit(t, {
      clis: {
        gh: {
          [`api ${R}`]: { code: 1, stderr: "gh: Bad credentials (HTTP 401)" },
        },
      },
    }).facts;
    assert.match(
      unsigned.online.reason,
      /^gh is not signed in to github\.com \(gh: Bad credentials \(HTTP 401\)\)$/,
    );
    const loginHint = audit(t, {
      clis: {
        gh: {
          [`api ${R}`]: {
            code: 4,
            stderr:
              "To get started with GitHub CLI, please run:  gh auth login",
          },
        },
      },
    }).facts;
    assert.match(
      loginHint.online.reason,
      /^gh is not signed in to github\.com/,
    );
    const missing = audit(t, { clis: { gh: null } }).facts;
    assert.deepEqual(
      [missing.online.status, missing.online.reason],
      ["unverifiable", "gh is not installed"],
    );
    assert.equal(
      missing.verdicts["required-ci-checks"].confidence,
      "candidate",
    );
  },
);

test("without --online no host CLI is called", { skip }, (t) => {
  const { facts, calls } = audit(t, {
    online: false,
    clis: {
      gh: gh({
        [`api ${R}/branches/main/protection`]: protection(["test", "Lint"]),
      }),
    },
  });
  assert.deepEqual(calls, []);
  assert.deepEqual(facts.online, {
    requested: false,
    cli: { name: "gh", found: true },
  });
  assert.deepEqual(
    [
      facts.verdicts["required-ci-checks"].status,
      facts.verdicts["required-ci-checks"].confidence,
    ],
    ["N/A", "candidate"],
  );
  assert.match(
    facts.verdicts["required-ci-checks"].evidence,
    /^Unverified: .*no --online/,
  );
  assert.equal(facts.verdicts["human-review"], undefined);
});

test(
  "without --online the facts say whether the host's CLI is on PATH, without running it",
  { skip },
  (t) => {
    const cli = (opts) => {
      const { facts, calls } = audit(t, { online: false, ...opts });
      assert.deepEqual(calls, []);
      return facts.online.cli;
    };
    assert.deepEqual(cli({ clis: { gh: null } }), { name: "gh", found: false });
    assert.deepEqual(cli({ clis: { az: {} } }), { name: "gh", found: false });
    assert.deepEqual(
      cli({ remote: "https://gitlab.com/acme/widget.git", clis: { glab: {} } }),
      { name: "glab", found: true },
    );
    assert.deepEqual(
      cli({ remote: "https://dev.azure.com/acme/proj/_git/widget", clis: {} }),
      { name: "az", found: false },
    );
    assert.equal(
      cli({
        remote: "https://bitbucket.org/acme/widget.git",
        clis: { gh: {} },
      }),
      null,
    );
    assert.equal(cli({ remote: null, clis: { gh: {} } }), null);
  },
);

test(
  "a hostile owner or branch name is refused, not passed to the CLI",
  { skip },
  (t) => {
    const bad = audit(t, {
      remote: "https://github.com/acme/wid;get.git",
      clis: { gh: gh() },
    });
    assert.equal(bad.facts.online.status, "unverifiable");
    assert.deepEqual(bad.calls, []);
    const branch = audit(t, {
      clis: {
        gh: { ...gh(), [`api ${R}`]: ok({ default_branch: "main$(touch x)" }) },
      },
    });
    assert.equal(branch.facts.online.status, "unverifiable");
    assert.deepEqual(branch.calls.slice(1), [`gh ${RUNS}`]);
    const dash = audit(t, {
      remote: "https://github.com/acme/-widget.git",
      clis: { gh: gh() },
    });
    assert.equal(dash.facts.online.status, "unverifiable");
    assert.deepEqual(dash.calls, []);
    const dashBranch = audit(t, {
      clis: { gh: { ...gh(), [`api ${R}`]: ok({ default_branch: "-x" }) } },
    });
    assert.equal(dashBranch.facts.online.status, "unverifiable");
    for (const remote of [
      "https://github.com/../widget.git",
      "https://github.com/acme/..git",
      "https://gitlab.com/acme/../widget.git",
    ]) {
      const dots = audit(t, {
        remote,
        clis: { gh: gh(), glab: { "auth status": ok("Logged in") } },
      });
      assert.equal(dots.facts.online.status, "unverifiable", remote);
      assert.deepEqual(dots.calls, [], remote);
    }
  },
);

test(
  "GitLab and Azure DevOps answers score required CI checks and human review",
  { skip },
  (t) => {
    const id = "acme%2Fwidget";
    const gl = audit(t, {
      remote: "https://gitlab.com/acme/widget.git",
      clis: {
        glab: {
          "auth status": ok("Logged in"),
          [`api projects/${id}`]: ok({
            default_branch: "main",
            only_allow_merge_if_pipeline_succeeds: true,
            approvals_before_merge: 0,
          }),
          [`api projects/${id}/protected_branches`]: ok([
            { name: "main", code_owner_approval_required: true },
          ]),
          [`api projects/${id}/approval_rules`]: ok([
            {
              rule_type: "any_approver",
              approvals_required: 1,
              protected_branches: [],
            },
          ]),
        },
      },
    }).facts;
    assert.deepEqual(
      [
        gl.online.provider,
        gl.verdicts["required-ci-checks"].status,
        gl.verdicts["required-ci-checks"].confidence,
      ],
      ["gitlab", "Pass", "final"],
    );
    assert.deepEqual(
      [
        gl.verdicts["human-review"].status,
        gl.online.reviews.code_owner_reviews,
      ],
      ["Pass", true],
    );

    const org = [
      "--org",
      "https://dev.azure.com/acme",
      "--project",
      "proj",
      "--output",
      "json",
    ].join(" ");
    const az = audit(t, {
      remote: "https://dev.azure.com/acme/proj/_git/widget",
      clis: {
        az: {
          [`repos show --repository widget ${org}`]: ok({
            id: "1234-abcd",
            defaultBranch: "refs/heads/main",
          }),
          [`repos policy list --repository-id 1234-abcd --branch main ${org}`]:
            ok([
              {
                isEnabled: true,
                isBlocking: false,
                type: { displayName: "Build" },
              },
              {
                isEnabled: true,
                isBlocking: true,
                type: { displayName: "Minimum number of reviewers" },
                settings: { minimumApproverCount: 2 },
              },
            ]),
        },
      },
    }).facts;
    assert.deepEqual(
      [
        az.online.provider,
        az.verdicts["required-ci-checks"].status,
        az.verdicts["required-ci-checks"].confidence,
      ],
      ["azure-devops", "Partial", "final"],
    );
    assert.deepEqual(
      [
        az.verdicts["human-review"].status,
        az.online.reviews.approving_review_count,
      ],
      ["Pass", 2],
    );
  },
);

test(
  "deterministic-report passes --online through to the audit",
  { skip },
  (t) => {
    const clis = {
      gh: gh({
        [`api ${R}/branches/main/protection`]: protection(
          ["test", "Lint"],
          2,
          true,
        ),
      }),
    };
    const on = audit(t, { clis, report: true });
    assert.ok(on.calls.includes(`gh api ${R}/branches/main/protection`));
    assert.equal(
      on.facts.checks.find((c) => c.id === "required-ci-checks")?.status,
      "Pass",
    );
    const off = audit(t, { clis, report: true, online: false });
    assert.deepEqual(off.calls, []);
    assert.ok(!off.facts.checks.some((c) => c.id === "required-ci-checks"));
  },
);

test(
  "any expression in a PR job's name makes required-ci-checks a candidate, whatever is required",
  { skip },
  (t) => {
    const wf = (name) =>
      [
        "on: pull_request",
        "jobs:",
        "  test:",
        `    name: ${name}`,
        "    strategy:",
        "      matrix:",
        "        os: [linux, mac]",
        "        node: [19]",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - run: npm test",
        "  lint:",
        "    name: Lint",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - run: npm run lint",
        "  e2e:",
        "    name: e2e-tests",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - run: npm run e2e",
        "",
      ].join("\n");
    for (const name of [
      "${{ matrix.os }}",
      "Test ${{ matrix.os }}",
      "${{ matrix.os }}-${{ matrix.node }}",
    ]) {
      for (const contexts of [
        ["Lint", "e2e-tests"],
        ["Lint", "e2e-tests", "Test linux", "Test mac", "linux-20", "mac-20"],
      ]) {
        const { facts } = audit(t, {
          files: { ".github/workflows/ci.yml": wf(name) },
          clis: {
            gh: gh({
              [`api ${R}/branches/main/protection`]: protection(contexts),
            }),
          },
        });
        const rc = facts.online.required_checks;
        assert.deepEqual(rc.unmatchable_jobs, ["test"], name);
        assert.deepEqual(rc.required_jobs.sort(), ["Lint", "e2e-tests"], name);
        assert.equal(
          facts.verdicts["required-ci-checks"].confidence,
          "candidate",
          `${name} ${contexts}`,
        );
        assert.match(
          facts.verdicts["required-ci-checks"].evidence,
          /check by hand \(name not literal\): test/,
          name,
        );
      }
    }
  },
);

test(
  "GitLab counts only approval rules for the default branch",
  { skip },
  (t) => {
    const id = "acme%2Fwidget";
    const gl = (rules) =>
      audit(t, {
        remote: "https://gitlab.com/acme/widget.git",
        clis: {
          glab: {
            "auth status": ok("Logged in"),
            [`api projects/${id}`]: ok({
              default_branch: "main",
              only_allow_merge_if_pipeline_succeeds: true,
              approvals_before_merge: 0,
            }),
            [`api projects/${id}/protected_branches`]: ok([{ name: "main" }]),
            [`api projects/${id}/approval_rules`]: ok(rules),
          },
        },
      }).facts;
    const other = gl([
      {
        rule_type: "report_approver",
        approvals_required: 2,
        protected_branches: [],
      },
      {
        rule_type: "regular",
        approvals_required: 1,
        protected_branches: [{ name: "release" }],
      },
      {
        rule_type: "code_owner",
        approvals_required: 1,
        protected_branches: [],
      },
    ]);
    assert.equal(other.online.reviews.approving_review_count, 0);
    assert.deepEqual(
      [
        other.verdicts["human-review"].status,
        other.verdicts["human-review"].confidence,
      ],
      ["Partial", "candidate"],
    );
    const main = gl([
      {
        rule_type: "regular",
        approvals_required: 2,
        protected_branches: [{ name: "main" }],
      },
    ]);
    assert.equal(main.online.reviews.approving_review_count, 2);
  },
);

test("a job name's trailing comment is ignored", { skip }, (t) => {
  const wf = [
    "on: pull_request",
    "jobs:",
    "  lint:",
    "    name: Lint # runs eslint",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: npm run lint",
    "  test:",
    "    name: Test  # see ${{ docs }}",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: npm test",
    "  tag:",
    '    name: "C# build"',
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: make",
    "",
  ].join("\n");
  const { facts } = audit(t, {
    files: { ".github/workflows/ci.yml": wf },
    clis: {
      gh: gh({
        [`api ${R}/branches/main/protection`]: protection([
          "Lint",
          "Test",
          "C# build",
        ]),
      }),
    },
  });
  const rc = facts.online.required_checks;
  assert.deepEqual(rc.required_jobs.sort(), ["C# build", "Lint", "Test"]);
  assert.deepEqual(rc.unmatchable_jobs, []);
  assert.deepEqual(
    [
      facts.verdicts["required-ci-checks"].status,
      facts.verdicts["required-ci-checks"].confidence,
    ],
    ["Pass", "final"],
  );
});

test(
  "a reusable-workflow caller is listed apart, and required-ci-checks is a candidate",
  { skip },
  (t) => {
    const wf = [
      "on: pull_request",
      "jobs:",
      "  ci:",
      "    uses: ./.github/workflows/reusable.yml",
      "  lint:",
      "    name: Lint",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: npm run lint",
      "",
    ].join("\n");
    const { facts } = audit(t, {
      files: { ".github/workflows/ci.yml": wf },
      clis: {
        gh: gh({
          [`api ${R}/branches/main/protection`]: protection([
            "Lint",
            "ci / build",
          ]),
        }),
      },
    });
    const rc = facts.online.required_checks;
    assert.deepEqual(rc.called_workflow_jobs, [
      { job: "ci", contexts: ["ci / build"] },
    ]);
    assert.deepEqual(rc.required_jobs, ["Lint"]);
    assert.deepEqual(rc.unknown_contexts, []);
    assert.equal(facts.verdicts["required-ci-checks"].confidence, "candidate");
    assert.match(
      facts.verdicts["required-ci-checks"].evidence,
      /check by hand \(calls a reusable workflow\): ci \[ci \/ build\]/,
    );
  },
);

test(
  "job name shapes: plain names pass; folded names stay a candidate",
  { skip },
  (t) => {
    const { facts } = audit(t, {
      files: {
        ".github/workflows/ci.yml": [
          "on: pull_request",
          "jobs:",
          "  lint:",
          "    name: Lint",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - run: npm run lint",
          "",
        ].join("\n"),
      },
      clis: {
        gh: gh({
          [`api ${R}/branches/main/protection`]: protection(["Lint"]),
        }),
      },
    });
    assert.deepEqual(facts.online.required_checks.required_jobs, ["Lint"]);
    assert.deepEqual(
      [
        facts.verdicts["required-ci-checks"].status,
        facts.verdicts["required-ci-checks"].confidence,
      ],
      ["Pass", "final"],
    );

    const unreadOnline = audit(t, {
      files: {
        ".github/workflows/ci.yml": [
          "on: pull_request",
          "jobs:",
          "  lint:",
          "    name: >-",
          "      Lint",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - run: npm run lint",
          "",
        ].join("\n"),
      },
      clis: {
        gh: gh({
          [`api ${R}/branches/main/protection`]: protection(["lint", "Lint"]),
        }),
      },
    }).facts;
    assert.deepEqual(unreadOnline.online.required_checks.unmatchable_jobs, [
      "lint",
    ]);
    assert.equal(
      unreadOnline.verdicts["required-ci-checks"].confidence,
      "candidate",
    );
  },
);

test(
  "--online tests CI read access for Check agents-read-ci",
  { skip },
  (t) => {
    const LIST = RUNS;
    const run = (extra) =>
      audit(t, {
        clis: {
          gh: gh({
            [`api ${R}/branches/main/protection`]: protection(["test", "Lint"]),
            ...extra,
          }),
        },
      }).facts;
    const read = run({ [LIST]: ok([{ databaseId: 1 }]) });
    assert.deepEqual(read.online.ci_read, {
      status: "answered",
      can_read: true,
      runs: 1,
      command: "gh run list --limit 100 --status completed",
    });
    assert.deepEqual(
      [
        read.verdicts["agents-read-ci"].status,
        read.verdicts["agents-read-ci"].confidence,
      ],
      ["Pass", "final"],
    );
    const refused = run({
      [LIST]: {
        code: 1,
        stderr: "gh: Resource not accessible by integration (HTTP 403)",
      },
    });
    assert.deepEqual(
      [
        refused.verdicts["agents-read-ci"].status,
        refused.verdicts["agents-read-ci"].confidence,
      ],
      ["Fail", "final"],
    );
    assert.match(
      refused.verdicts["agents-read-ci"].evidence,
      /was refused \(gh: Resource not accessible by integration \(HTTP 403\)\)\.$/,
    );
    assert.equal(
      refused.online.ci_durations.reason,
      "gh: Resource not accessible by integration (HTTP 403)",
    );
    assert.match(
      refused.verdicts["fast-ci"].evidence,
      /^Run times weren't read \(--online: gh: Resource not accessible by integration \(HTTP 403\)\)/,
    );
    const empty = run({ [LIST]: ok([]) });
    assert.deepEqual(
      [
        empty.verdicts["agents-read-ci"].status,
        empty.verdicts["agents-read-ci"].confidence,
      ],
      ["N/A", "candidate"],
    );
    assert.match(
      empty.verdicts["agents-read-ci"].evidence,
      /\(--online: `gh run list --limit 100 --status completed` listed no runs\)/,
    );
    const missing = run({
      [LIST]: { code: 1, stderr: "gh: Not Found (HTTP 404)" },
    });
    assert.deepEqual(
      [
        missing.online.ci_read.status,
        missing.verdicts["agents-read-ci"].status,
        missing.verdicts["agents-read-ci"].confidence,
      ],
      ["unverifiable", "N/A", "candidate"],
    );
    const odd = run({ [LIST]: { code: 1, stderr: "timeout" } });
    assert.deepEqual(
      [
        odd.online.ci_read.status,
        odd.verdicts["agents-read-ci"].status,
        odd.verdicts["agents-read-ci"].confidence,
      ],
      ["unverifiable", "N/A", "candidate"],
    );
  },
);

test(
  "--online reads push access for Check agents-trigger-ci",
  { skip },
  (t) => {
    const run = (meta) =>
      audit(t, {
        clis: {
          gh: gh({
            [`api ${R}`]: meta,
            [`api ${R}/branches/main/protection`]: protection(["test", "Lint"]),
          }),
        },
      });
    const can = run(
      ok({ default_branch: "main", permissions: { push: true } }),
    );
    assert.deepEqual(can.facts.online.push_access, {
      status: "answered",
      can_push: true,
      command: `gh api ${R}`,
    });
    assert.deepEqual(
      [
        can.facts.verdicts["agents-trigger-ci"].status,
        can.facts.verdicts["agents-trigger-ci"].confidence,
      ],
      ["Pass", "final"],
    );
    assert.ok(
      can.calls.every((c) => /^gh (api |run list )/.test(c)),
      "read-only calls only",
    );
    const cannot = run(
      ok({ default_branch: "main", permissions: { push: false } }),
    );
    assert.deepEqual(
      [
        cannot.facts.verdicts["agents-trigger-ci"].status,
        cannot.facts.verdicts["agents-trigger-ci"].confidence,
      ],
      ["Fail", "final"],
    );
    const hidden = run(ok({ default_branch: "main" }));
    assert.deepEqual(
      [
        hidden.facts.online.push_access.status,
        hidden.facts.verdicts["agents-trigger-ci"].status,
        hidden.facts.verdicts["agents-trigger-ci"].confidence,
      ],
      ["unverifiable", "N/A", "candidate"],
    );
  },
);

test(
  "--online scores Check fast-ci from the median time per commit",
  { skip },
  (t) => {
    const at = (m) =>
      new Date(Date.UTC(2026, 0, 1, 0, 0, Math.round(m * 60))).toISOString();
    let n = 0;
    const commits = (list, event = "pull_request", headBranch = "feature") =>
      list.flatMap((mins) => {
        const headSha = `sha${n++}`;
        return (Array.isArray(mins) ? mins : [mins]).map((m) => ({
          event,
          headBranch,
          headSha,
          conclusion: "success",
          startedAt: at(0),
          updatedAt: at(m),
        }));
      });
    const run = (list) =>
      audit(t, {
        clis: {
          gh: gh({
            [`api ${R}/branches/main/protection`]: protection(["test", "Lint"]),
            [RUNS]: ok(list),
          }),
        },
      }).facts;
    const fast = run([...commits([4, 6, 8]), ...commits([90], "push", "main")]);
    assert.deepEqual(fast.online.ci_durations, {
      status: "answered",
      median_minutes: 6,
      max_minutes: 8,
      commits: 3,
      event: "pull request",
    });
    assert.deepEqual(
      [fast.verdicts["fast-ci"].status, fast.verdicts["fast-ci"].confidence],
      ["Pass", "final"],
    );
    assert.equal(
      fast.verdicts["fast-ci"].evidence,
      "--online: CI took a median 6 min per commit over the last 3 pull request commits (longest 8 min).",
    );
    const mixed = run(
      commits(Array.from({ length: 10 }, () => [15, 1, 0.1, 0.05])),
    );
    assert.deepEqual(
      [
        mixed.online.ci_durations.median_minutes,
        mixed.online.ci_durations.commits,
        mixed.verdicts["fast-ci"].status,
      ],
      [15, 10, "Partial"],
    );
    const rerun = run(
      commits(Array.from({ length: 10 }, () => [15])).concat(
        Array.from({ length: 6 }, (_, i) => ({
          event: "pull_request",
          headBranch: "feature",
          headSha: `sha${n - 10 + i}`,
          conclusion: "success",
          startedAt: at(180),
          updatedAt: at(181),
        })),
      ),
    );
    assert.deepEqual(
      [
        rerun.online.ci_durations.median_minutes,
        rerun.verdicts["fast-ci"].status,
      ],
      [15, "Partial"],
    );
    const skipped = run(
      commits([5, 5, 5]).concat([
        {
          event: "pull_request",
          headBranch: "x",
          headSha: "late",
          conclusion: "cancelled",
          startedAt: at(0),
          updatedAt: at(80),
        },
      ]),
    );
    assert.equal(skipped.online.ci_durations.max_minutes, 5);
    assert.equal(
      run(commits([12, 20, 25])).verdicts["fast-ci"].status,
      "Partial",
    );
    assert.deepEqual(
      [
        run(commits([31, 40, 45, 50])).verdicts["fast-ci"].status,
        run(commits([31, 40, 45, 50])).verdicts["fast-ci"].confidence,
      ],
      ["Fail", "final"],
    );
    const pushes = run([
      ...commits([5, 7], "push", "main"),
      ...commits([60], "push", "dev"),
    ]);
    assert.deepEqual(
      [
        pushes.online.ci_durations.event,
        pushes.online.ci_durations.median_minutes,
      ],
      ["main push", 6],
    );
    const none = run([]);
    assert.deepEqual(
      [none.online.ci_durations.status, none.verdicts["fast-ci"].confidence],
      ["unverifiable", "candidate"],
    );
    assert.match(
      none.verdicts["fast-ci"].evidence,
      /^Run times weren't read \(--online: no completed pull-request or default-branch runs\)/,
    );
  },
);

test(
  "--online reads GitHub secret scanning and push protection for Check secrets-scanning",
  { skip },
  (t) => {
    const sa = (scan, push) =>
      ok({
        default_branch: "main",
        security_and_analysis: {
          secret_scanning: { status: scan ? "enabled" : "disabled" },
          secret_scanning_push_protection: {
            status: push ? "enabled" : "disabled",
          },
        },
      });
    const run = (meta) =>
      audit(t, {
        clis: {
          gh: gh({
            [`api ${R}`]: meta,
            [`api ${R}/branches/main/protection`]: protection(["test", "Lint"]),
          }),
        },
      }).facts;
    const push = run(sa(true, true));
    assert.deepEqual(push.online.secret_scanning, {
      status: "answered",
      scanning: true,
      push_protection: true,
    });
    assert.deepEqual(
      [
        push.verdicts["secrets-scanning"].status,
        push.verdicts["secrets-scanning"].confidence,
      ],
      ["Pass", "final"],
    );
    assert.match(
      push.verdicts["secrets-scanning"].evidence,
      /^No secrets scanner in CI or pre-commit; github secret scanning on, push protection on \(--online\)\.$/,
    );
    assert.equal(
      run(sa(true, false)).verdicts["secrets-scanning"].status,
      "Partial",
    );
    assert.deepEqual(
      [
        run(sa(false, false)).verdicts["secrets-scanning"].status,
        run(sa(false, false)).verdicts["secrets-scanning"].confidence,
      ],
      ["Fail", "final"],
    );
    const hidden = run(ok({ default_branch: "main" }));
    assert.equal(hidden.online.secret_scanning.status, "unverifiable");
    assert.deepEqual(
      [
        hidden.verdicts["secrets-scanning"].status,
        hidden.verdicts["secrets-scanning"].confidence,
      ],
      ["N/A", "candidate"],
    );
    assert.match(
      hidden.verdicts["secrets-scanning"].evidence,
      /^Unverified: .*\(--online: the repo response has no security_and_analysis \(it needs admin access\)\)/,
    );
    const config = {
      ".ai-readiness.jsonc": JSON.stringify({
        version: 1,
        answers: { secret_scanning: "no" },
      }),
    };
    const clash = audit(t, {
      files: config,
      clis: {
        gh: gh({
          [`api ${R}`]: sa(true, true),
          [`api ${R}/branches/main/protection`]: protection(["test", "Lint"]),
        }),
      },
    }).facts;
    assert.equal(clash.verdicts["secrets-scanning"].status, "Pass");
    assert.deepEqual(
      clash.answer_discrepancies.map((d) => [d.key, d.answer, d.found]),
      [
        [
          "secret_scanning",
          "no",
          "online.secret_scanning: scanning on, push protection on",
        ],
      ],
    );
    const agree = audit(t, {
      files: {
        ".ai-readiness.jsonc": JSON.stringify({
          version: 1,
          answers: { secret_scanning: "push-protection" },
        }),
      },
      clis: {
        gh: gh({
          [`api ${R}`]: sa(true, true),
          [`api ${R}/branches/main/protection`]: protection(["test", "Lint"]),
        }),
      },
    }).facts;
    assert.deepEqual(agree.answer_discrepancies, []);
  },
);

test(
  "GitLab CI read access goes through glab api, with --hostname when self-hosted",
  { skip },
  (t) => {
    for (const [remote, hostArgs, id] of [
      [
        "https://gitlab.acme.io/platform/tools/widget.git",
        "--hostname gitlab.acme.io ",
        "platform%2Ftools%2Fwidget",
      ],
      ["https://gitlab.com/acme/widget.git", "", "acme%2Fwidget"],
    ]) {
      const pipelines = `api ${hostArgs}projects/${id}/pipelines?per_page=1`;
      const { facts, calls } = audit(t, {
        remote,
        files: { ".gitlab-ci.yml": "test:\n  script:\n    - npm test\n" },
        clis: {
          glab: {
            [`auth status${hostArgs ? ` ${hostArgs.trim()}` : ""}`]:
              ok("Logged in"),
            [`api ${hostArgs}projects/${id}`]: ok({ default_branch: "main" }),
            [`api ${hostArgs}projects/${id}/protected_branches`]: ok([]),
            [`api ${hostArgs}projects/${id}/approval_rules`]: ok([]),
            [pipelines]: ok([{ id: 1 }]),
          },
        },
      });
      assert.equal(facts.online.status, "answered", remote);
      assert.ok(calls.includes(`glab ${pipelines}`), remote);
      assert.deepEqual(
        facts.online.ci_read,
        {
          status: "answered",
          can_read: true,
          runs: 1,
          command: `glab api projects/${id}/pipelines?per_page=1`,
        },
        remote,
      );
      assert.deepEqual(
        [
          facts.verdicts["agents-read-ci"].status,
          facts.verdicts["agents-read-ci"].confidence,
        ],
        ["Pass", "candidate"],
        remote,
      );
      assert.doesNotMatch(
        facts.verdicts["fast-ci"].evidence,
        /undefined/,
        remote,
      );
      assert.match(
        facts.verdicts["fast-ci"].evidence,
        /^Run times weren't read \(--online: the remote isn't GitHub, so Actions run times weren't read\)/,
        remote,
      );
      assert.equal(facts.verdicts["fast-ci"].confidence, "candidate", remote);
    }
  },
);

const NODE_APP = { "package.json": '{"name":"app"}\n' };
const sha = (n) => String(n).repeat(40).slice(0, 40);
const checkRuns = (...runs) =>
  ok({
    total_count: runs.length,
    check_runs: runs.map(([slug, name]) => ({ name, app: { slug } })),
  });
const statuses = (...contexts) =>
  ok({ state: "success", statuses: contexts.map((context) => ({ context })) });
const ACTIONS = ["github-actions", "test"];
const hosted = (refs, prs = Object.keys(refs).filter((r) => r !== "main")) => ({
  [`api ${PULLS}`]: ok(
    prs.map((s, i) => ({ number: i + 1, head: { sha: s } })),
  ),
  ...Object.fromEntries(
    Object.entries(refs).flatMap(([ref, [runs, status]]) => [
      [`api ${R}/commits/${ref}/check-runs?per_page=100`, runs],
      [`api ${R}/commits/${ref}/status`, status ?? statuses()],
    ]),
  ),
});
const health = (t, ghMap, files = NODE_APP) => {
  const { facts, calls } = audit(t, {
    files,
    clis: { gh: gh(ghMap) },
  });
  return {
    facts,
    calls,
    v: facts.verdicts["code-health-watched"],
    hc: facts.online.hosted_checks,
  };
};

test(
  "--online: a hosted SonarQube Cloud check run makes code-health-watched a final Pass",
  { skip },
  (t) => {
    const { v, hc, facts } = health(
      t,
      hosted({
        main: [
          checkRuns(ACTIONS, ["sonarqubecloud", "SonarCloud Code Analysis"]),
        ],
        [sha(1)]: [
          checkRuns(ACTIONS, ["coderabbitai", "CodeRabbit"]),
          statuses("security/snyk (acme)"),
        ],
      }),
    );
    assert.deepEqual([v.status, v.confidence], ["Pass", "final"]);
    assert.match(
      v.evidence,
      /found SonarQube\/SonarCloud \(hosted checks API, --online: "SonarCloud Code Analysis"\)\.$/,
    );
    assert.ok(v.inputs.includes("online.hosted_checks"));
    assert.deepEqual(hc, {
      status: "answered",
      commits_read: 2,
      runs_seen: 5,
      apps: [
        {
          name: "SonarQube/SonarCloud",
          kind: "code-health",
          checks: ["SonarCloud Code Analysis"],
          seen_on: ["default branch"],
        },
        {
          name: "CodeRabbit",
          kind: "ai-review",
          checks: ["CodeRabbit"],
          seen_on: ["pull request"],
        },
        {
          name: "Snyk",
          kind: "security",
          checks: ["security/snyk (acme)"],
          seen_on: ["pull request"],
        },
      ],
    });
    assert.deepEqual(facts.momentum.code_health.platforms, [
      {
        name: "SonarQube/SonarCloud",
        path: null,
        scope: ".",
        hosted: {
          checks: ["SonarCloud Code Analysis"],
          seen_on: ["default branch"],
        },
      },
    ]);
    assert.equal(
      health(
        t,
        hosted({
          main: [checkRuns(["acme-sonarqube", "SonarQube Code Analysis"])],
        }),
      ).v.status,
      "Pass",
    );
    assert.equal(
      health(t, hosted({ main: [checkRuns(ACTIONS), statuses("codeclimate")] }))
        .v.status,
      "Pass",
    );
  },
);

test(
  "--online: a hosted platform covers every app and lifts a Partial to Pass",
  { skip },
  (t) => {
    const mono = {
      "packages/web/package.json": '{"name":"web"}\n',
      "services/api/go.mod": "module api\n",
    };
    const sonar = hosted({
      main: [checkRuns(["sonarqubecloud", "SonarCloud Code Analysis"])],
    });
    const both = health(t, sonar, mono);
    assert.deepEqual(
      both.facts.momentum.code_health.apps.map((a) => [a.dir, a.areas_on_pr]),
      [
        ["packages/web", ["complexity", "duplication"]],
        ["services/api", ["complexity", "duplication"]],
      ],
    );
    assert.deepEqual([both.v.status, both.v.confidence], ["Pass", "final"]);
    const eslint = {
      ...NODE_APP,
      "eslint.config.js":
        "export default [{ rules: { complexity: ['error', 10] } }];\n",
      ".github/workflows/ci.yml":
        "on: pull_request\njobs:\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npx eslint .\n",
    };
    const partial = health(t, hosted({ main: [checkRuns(ACTIONS)] }), eslint);
    assert.deepEqual(
      [partial.v.status, partial.v.confidence],
      ["Partial", "final"],
    );
    assert.match(
      partial.v.evidence,
      /^--online: no code health app among 1 checks read\. On PRs: complexity;/,
    );
    assert.equal(health(t, sonar, eslint).v.status, "Pass");
  },
);

test(
  "--online: hosted checks that answer with no code health app leave a final Fail; GitHub Actions jobs never match by name",
  { skip },
  (t) => {
    const { v, hc } = health(
      t,
      hosted({
        main: [
          checkRuns(
            ACTIONS,
            ["github-actions", "SonarCloud"],
            ["github-advanced-security", "CodeQL"],
          ),
        ],
        [sha(1)]: [checkRuns(["cursor", "Cursor Bugbot"])],
      }),
    );
    assert.deepEqual(
      hc.apps.map((a) => [a.name, a.kind]),
      [["Cursor Bugbot", "ai-review"]],
    );
    assert.deepEqual([v.status, v.confidence], ["Fail", "final"]);
    assert.match(
      v.evidence,
      /^--online: no code health app among 4 checks read\. On PRs: none; anywhere: none\.$/,
    );
    assert.match(v.remediation, /code health platform/);
  },
);

test(
  "--online: empty, refused or missing hosted checks never give a hard Fail",
  { skip },
  (t) => {
    const empty = health(t, hosted({ main: [checkRuns()] }));
    assert.deepEqual([empty.hc.status, empty.hc.runs_seen], ["answered", 0]);
    assert.deepEqual(
      [empty.v.status, empty.v.confidence],
      ["Fail", "candidate"],
    );
    assert.match(
      empty.v.evidence,
      /^--online: no check runs on the 1 commit\(s\) read\. /,
    );
    const forbidden = {
      code: 1,
      stderr: "gh: Resource not accessible by integration (HTTP 403)",
    };
    const refused = health(t, {
      [`api ${PULLS}`]: forbidden,
      [`api ${R}/commits/main/check-runs?per_page=100`]: forbidden,
      [`api ${R}/commits/main/status`]: forbidden,
    });
    assert.deepEqual(
      [refused.hc.status, refused.hc.reason],
      ["unverifiable", "gh: Resource not accessible by integration (HTTP 403)"],
    );
    assert.deepEqual(
      [refused.v.status, refused.v.confidence],
      ["Fail", "candidate"],
    );
    assert.match(
      refused.v.evidence,
      /^--online: hosted checks not read \(gh: Resource not accessible by integration \(HTTP 403\)\)\. /,
    );
    const some = health(t, {
      ...hosted({
        [sha(2)]: [checkRuns(["sonarqubecloud", "SonarCloud Code Analysis"])],
      }),
      [`api ${R}/commits/main/check-runs?per_page=100`]: forbidden,
    });
    assert.deepEqual(
      [some.hc.status, some.hc.commits_read, some.hc.partial],
      ["answered", 1, "gh: Resource not accessible by integration (HTTP 403)"],
    );
    assert.deepEqual([some.v.status, some.v.confidence], ["Pass", "final"]);
    const noRepo = audit(t, {
      files: NODE_APP,
      clis: {
        gh: { [`api ${R}`]: { code: 1, stderr: "gh: Not Found (HTTP 404)" } },
      },
    });
    assert.deepEqual(noRepo.facts.online.hosted_checks, {
      status: "unverifiable",
      reason: "the default branch wasn't read",
    });
    assert.ok(!noRepo.calls.some((c) => c.includes("check-runs")));
    assert.equal(
      noRepo.facts.verdicts["code-health-watched"].confidence,
      "candidate",
    );
    assert.equal(
      health(t, hosted({ main: [checkRuns()] }), { "README.md": "# docs\n" }).v
        .status,
      "N/A",
    );
    const offPr = {
      ...NODE_APP,
      ".github/workflows/ci.yml":
        "on:\n  push:\n    branches: [main]\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npx knip\n",
    };
    const offPrV = health(
      t,
      { [`api ${R}/commits/main/check-runs?per_page=100`]: forbidden },
      offPr,
    ).v;
    assert.deepEqual(
      [offPrV.status, offPrV.confidence],
      ["Partial", "candidate"],
    );
  },
);

test(
  "--online: a code_health answer settles what unread hosted checks leave open",
  { skip },
  (t) => {
    const forbidden = {
      code: 1,
      stderr: "gh: Resource not accessible by integration (HTTP 403)",
    };
    const refused = {
      [`api ${R}/commits/main/check-runs?per_page=100`]: forbidden,
    };
    const answered = (code_health) => ({
      ...NODE_APP,
      ".ai-readiness.jsonc": JSON.stringify({
        version: 1,
        answers: { code_health },
      }),
    });
    for (const map of [refused, hosted({ main: [checkRuns()] })]) {
      const yes = health(t, map, answered("yes")).v;
      assert.deepEqual([yes.status, yes.confidence], ["Pass", "final"]);
      const partly = health(t, map, answered("partially")).v;
      assert.deepEqual(
        [partly.status, partly.confidence],
        ["Partial", "final"],
      );
      const no = health(t, map, answered("no")).v;
      assert.deepEqual([no.status, no.confidence], ["Fail", "final"]);
    }
    const seen = health(
      t,
      hosted({
        main: [checkRuns(["sonarqubecloud", "SonarCloud Code Analysis"])],
      }),
      answered("no"),
    ).v;
    assert.deepEqual([seen.status, seen.confidence], ["Pass", "final"]);
  },
);

test(
  "--online: hosted-check reads are bounded and read-only, and skip a bad sha",
  { skip },
  (t) => {
    const prs = [sha(1), sha(2), "nope; rm -rf", sha(3), sha(4)];
    const { calls } = health(
      t,
      hosted(
        {
          main: [checkRuns()],
          [sha(1)]: [checkRuns()],
          [sha(2)]: [checkRuns()],
          [sha(3)]: [checkRuns()],
        },
        prs,
      ),
    );
    const reads = calls.filter((c) => /\/(?:pulls\?|commits\/)/.test(c));
    assert.deepEqual(reads, [
      `gh api ${PULLS}`,
      ...["main", sha(1), sha(2), sha(3)].flatMap((ref) => [
        `gh api ${R}/commits/${ref}/check-runs?per_page=100`,
        `gh api ${R}/commits/${ref}/status`,
      ]),
    ]);
    assert.ok(
      calls.every((c) => /^gh (api |run list )/.test(c)),
      "read-only calls only",
    );
    const ghes = "https://github.acme.io/acme/widget.git";
    const e = audit(t, {
      files: NODE_APP,
      remote: ghes,
      clis: {
        gh: Object.fromEntries(
          Object.entries(
            gh(
              hosted({
                main: [
                  checkRuns(["sonarqubecloud", "SonarCloud Code Analysis"]),
                ],
              }),
            ),
          ).map(([k, v]) => [
            k.replace(/^api /, "api --hostname github.acme.io "),
            v,
          ]),
        ),
      },
    });
    assert.equal(e.facts.verdicts["code-health-watched"].status, "Pass");
    assert.ok(
      e.calls.includes(
        `gh api --hostname github.acme.io ${R}/commits/main/check-runs?per_page=100`,
      ),
    );
  },
);

test(
  "without --online, or on a host other than GitHub, code-health-watched scores the repo alone",
  { skip },
  (t) => {
    const off = audit(t, {
      online: false,
      files: NODE_APP,
      clis: {
        gh: gh(
          hosted({
            main: [checkRuns(["sonarqubecloud", "SonarCloud Code Analysis"])],
          }),
        ),
      },
    });
    assert.deepEqual(off.calls, []);
    assert.deepEqual(
      [
        off.facts.verdicts["code-health-watched"].status,
        off.facts.verdicts["code-health-watched"].confidence,
      ],
      ["Fail", "final"],
    );
    assert.doesNotMatch(
      off.facts.verdicts["code-health-watched"].evidence,
      /--online/,
    );
    const gl = audit(t, {
      remote: "https://gitlab.com/acme/widget.git",
      files: NODE_APP,
      clis: { glab: {} },
    }).facts;
    assert.equal(gl.online.hosted_checks, undefined);
    assert.deepEqual(
      [
        gl.verdicts["code-health-watched"].status,
        gl.verdicts["code-health-watched"].confidence,
      ],
      ["Fail", "final"],
    );
  },
);

test(
  "a GHE Cloud remote (*.ghe.com) is read as GitHub through gh --hostname",
  { skip },
  (t) => {
    const sa = {
      default_branch: "main",
      permissions: { push: true },
      security_and_analysis: {
        secret_scanning: { status: "enabled" },
        secret_scanning_push_protection: { status: "enabled" },
      },
    };
    for (const [remote, host] of [
      ["https://acme.ghe.com/acme/widget.git", "acme.ghe.com"],
      ["git@acme.ghe.com:acme/widget.git", "acme.ghe.com"],
      ["https://eu.acme.ghe.com/acme/widget.git", "eu.acme.ghe.com"],
    ]) {
      const H = `--hostname ${host}`;
      const runs = RUNS.replace(
        "--repo acme/widget",
        `--repo ${host}/acme/widget`,
      );
      const fakes = {
        gh: {
          [`api ${H} ${R}`]: ok(sa),
          [`api ${H} ${R}/branches/main/protection`]: protection(
            ["test", "Lint"],
            1,
          ),
          [`api ${H} ${R}/rules/branches/main`]: ok([]),
          [runs]: ok([{ databaseId: 1 }]),
        },
      };
      const { facts, calls } = audit(t, {
        remote,
        clis: fakes,
      });
      assert.deepEqual(
        [facts.online.host, facts.online.provider, facts.online.status],
        [host, "github", "answered"],
        remote,
      );
      assert.deepEqual(
        calls,
        [
          `gh api ${H} ${R}`,
          `gh api ${H} ${R}/branches/main/protection`,
          `gh api ${H} ${R}/rules/branches/main`,
          `gh ${runs}`,
          `gh api ${H} ${PULLS}`,
          `gh api ${H} ${R}/commits/main/check-runs?per_page=100`,
          `gh api ${H} ${R}/commits/main/status`,
        ],
        remote,
      );
      assert.deepEqual(
        [
          facts.verdicts["required-ci-checks"].status,
          facts.verdicts["required-ci-checks"].confidence,
        ],
        ["Pass", "final"],
        remote,
      );
      assert.deepEqual(
        [
          facts.verdicts["human-review"].status,
          facts.verdicts["human-review"].confidence,
        ],
        ["Pass", "final"],
        remote,
      );
      assert.deepEqual(
        [
          facts.verdicts["secrets-scanning"].status,
          facts.verdicts["secrets-scanning"].confidence,
        ],
        ["Pass", "final"],
        remote,
      );
      assert.deepEqual(
        [
          facts.verdicts["agents-read-ci"].status,
          facts.verdicts["agents-read-ci"].confidence,
        ],
        ["Pass", "final"],
        remote,
      );
      assert.deepEqual(
        [
          facts.verdicts["agents-trigger-ci"].status,
          facts.verdicts["agents-trigger-ci"].confidence,
        ],
        ["Pass", "final"],
        remote,
      );
    }
  },
);

test("only a real subdomain of ghe.com counts as GHE Cloud", { skip }, (t) => {
  for (const remote of [
    "https://ghe.com.evil.example/acme/widget.git",
    "https://xghe.com/acme/widget.git",
    "https://ghe.com/acme/widget.git",
    "https://acme.ghe.community/acme/widget.git",
  ]) {
    const { facts, calls } = audit(t, { remote, clis: { gh: gh() } });
    assert.deepEqual(
      [facts.online.provider, facts.online.status],
      [null, "unverifiable"],
      remote,
    );
    assert.match(
      facts.online.reason,
      /^no branch-protection reader for /,
      remote,
    );
    assert.deepEqual(calls, [], remote);
    assert.deepEqual(
      [
        facts.verdicts["required-ci-checks"].status,
        facts.verdicts["required-ci-checks"].confidence,
      ],
      ["N/A", "candidate"],
      remote,
    );
  }
});
