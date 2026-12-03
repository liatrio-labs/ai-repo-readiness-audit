import { test } from "node:test";
import assert from "node:assert/strict";
import { makeRepo, gatherInProcess } from "./helpers.mjs";

function ciTools(t, workflow) {
  const repo = makeRepo({
    files: {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        scripts: { lint: "echo no root linter", format: "echo none" },
      }),
      "web/package.json": JSON.stringify({
        name: "web",
        scripts: { lint: "eslint .", format: "prettier --check ." },
      }),
      "api/package.json": JSON.stringify({
        name: "api",
        scripts: { lint: "biome check ." },
      }),
      ".github/workflows/ci.yml": workflow,
    },
  });
  t.after(repo.cleanup);
  return gatherInProcess(repo.root).guardrails.ci_workflows.tools;
}

const wf = (...lines) => ["on: pull_request", ...lines, ""].join("\n");

const job = (name, ...lines) => [
  `  ${name}:`,
  "    runs-on: ubuntu-latest",
  ...lines,
];

test("a step's working-directory runs its command in that dir", (t) => {
  const tools = ciTools(
    t,
    wf(
      "jobs:",
      ...job(
        "lint",
        "    steps:",
        "      - run: npm run lint",
        "        working-directory: web",
      ),
    ),
  );
  assert.deepEqual(tools.lint, ["eslint"]);
});

test("steps listed at the same indent as steps: are read", (t) => {
  const tools = ciTools(
    t,
    wf(
      "jobs:",
      "  lint:",
      "    runs-on: x",
      "    steps:",
      "    - run: npm ci",
      "    - run: npm run lint",
      "      working-directory: web",
    ),
  );
  assert.deepEqual(tools.lint, ["eslint"]);
});

test("a block run: takes the working-directory too, wherever the key sits in the step", (t) => {
  const tools = ciTools(
    t,
    wf(
      "jobs:",
      ...job(
        "lint",
        "    steps:",
        "      - name: Lint",
        "        working-directory: ./web/",
        "        run: |",
        "          npm ci",
        "          npm run lint",
      ),
    ),
  );
  assert.deepEqual(tools.lint, ["eslint"]);
});

test("a job's defaults.run applies to its steps, and a step's own value wins", (t) => {
  const tools = ciTools(
    t,
    wf(
      "jobs:",
      ...job(
        "lint",
        "    defaults:",
        "      run:",
        "        working-directory: api",
        "    steps:",
        "      - run: npm run lint",
        "      - run: npm run lint",
        "        working-directory: web",
      ),
    ),
  );
  assert.deepEqual(tools.lint.sort(), ["biome check", "eslint"]);
});

test("the workflow's defaults.run applies to every job unless the job sets its own", (t) => {
  const tools = ciTools(
    t,
    wf(
      "defaults:",
      "  run:",
      "    working-directory: web",
      "jobs:",
      ...job("a", "    steps:", "      - run: npm run lint"),
      ...job(
        "b",
        "    defaults:",
        "      run:",
        "        working-directory: api",
        "    steps:",
        "      - run: npm run lint",
      ),
    ),
  );
  assert.deepEqual(tools.lint.sort(), ["biome check", "eslint"]);
});

test("an expression working-directory resolves at the root", (t) => {
  const tools = ciTools(
    t,
    wf(
      "defaults:",
      "  run:",
      "    working-directory: web",
      "jobs:",
      ...job(
        "lint",
        "    steps:",
        "      - run: npm run lint",
        "        working-directory: ${{ matrix.dir }}",
      ),
    ),
  );
  assert.deepEqual(tools.lint, ["npm lint"]);
});

test("an action's working-directory input doesn't move run steps", (t) => {
  const tools = ciTools(
    t,
    wf(
      "jobs:",
      ...job(
        "lint",
        "    steps:",
        "      - uses: some/action@v1",
        "        with:",
        "          working-directory: web",
        "      - run: npm run lint",
      ),
    ),
  );
  assert.deepEqual(tools.lint, ["npm lint"]);
});

function glTools(t, ci) {
  const repo = makeRepo({
    files: {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        scripts: { lint: "echo no root linter" },
      }),
      "web/package.json": JSON.stringify({
        name: "web",
        scripts: { lint: "eslint ." },
      }),
      "api/package.json": JSON.stringify({
        name: "api",
        scripts: { lint: "biome check ." },
      }),
      ".gitlab-ci.yml": ci,
    },
  });
  t.after(repo.cleanup);
  return gatherInProcess(repo.root).guardrails.ci_workflows.tools;
}

test("a GitLab job's before_script cd runs its script in that dir, in every script form", (t) => {
  const ci = [
    "lint-web:",
    "  before_script:",
    "    - npm ci",
    "    - cd web",
    "  script:",
    "    - npm run lint",
    "lint-api:",
    "  before_script:",
    "    - cd ./api/",
    "  script: npm run lint",
    "",
  ].join("\n");
  assert.deepEqual(glTools(t, ci).lint.sort(), ["biome check", "eslint"]);
});

test("GitLab default before_script applies unless the job has its own", (t) => {
  const ci = [
    "default:",
    "  before_script:",
    "    - cd web",
    "lint:",
    "  script:",
    "    - npm run lint",
    "lint-api:",
    "  before_script:",
    "    - cd api",
    "  script:",
    "    - npm run lint",
    "",
  ].join("\n");
  assert.deepEqual(glTools(t, ci).lint.sort(), ["biome check", "eslint"]);
});

test("a GitLab job's own before_script without a cd keeps it at the root", (t) => {
  const ci = [
    "default:",
    "  before_script:",
    "    - cd web",
    "lint:",
    "  before_script:",
    "    - echo hi",
    "  script:",
    "    - npm run lint",
    "",
  ].join("\n");
  assert.deepEqual(glTools(t, ci).lint, ["npm lint"]);
});

test("a GitLab cd to a variable stays at the root", (t) => {
  const ci = [
    "lint:",
    "  before_script:",
    "    - cd $CI_PROJECT_DIR/web",
    "  script:",
    "    - npm run lint",
    "",
  ].join("\n");
  assert.deepEqual(glTools(t, ci).lint, ["npm lint"]);
});

test("a GitLab job takes before_script from the template it extends, not the default", (t) => {
  const base = [
    "default:",
    "  before_script:",
    "    - cd api",
    ".base:",
    "  before_script:",
    "    - echo x",
    ".web:",
    "  before_script:",
    "    - cd web",
  ];
  assert.deepEqual(
    glTools(
      t,
      [
        ...base,
        "lint:",
        "  extends: .base",
        "  script:",
        "    - npm run lint",
        "",
      ].join("\n"),
    ).lint,
    ["npm lint"],
  );
  assert.deepEqual(
    glTools(
      t,
      [
        ...base,
        "lint:",
        "  extends: [.base, .web]",
        "  script:",
        "    - npm run lint",
        "",
      ].join("\n"),
    ).lint,
    ["eslint"],
  );
  assert.deepEqual(
    glTools(
      t,
      [
        ...base,
        "lint:",
        "  inherit:",
        "    default: false",
        "  script:",
        "    - npm run lint",
        "",
      ].join("\n"),
    ).lint,
    ["npm lint"],
  );
});

test("a GitLab template's own before_script cd moves its script, and a job's cd moves an inherited script", (t) => {
  const own = [
    ".web:",
    "  before_script:",
    "    - cd web",
    "  script:",
    "    - npm run lint",
    "lint:",
    "  extends: .web",
    "",
  ];
  assert.deepEqual(glTools(t, own.join("\n")).lint, ["eslint"]);
  const inherited = [
    ".lint:",
    "  script:",
    "    - npm run lint",
    "lint:",
    "  extends: .lint",
    "  before_script:",
    "    - cd web",
    "",
  ];
  assert.deepEqual(glTools(t, inherited.join("\n")).lint, ["eslint"]);
  const t2 = [
    ".t:",
    "  before_script:",
    "    - cd web",
    "  script:",
    "    - npm run lint",
    "lint:",
    "  extends: .t",
    "  before_script:",
  ];
  assert.deepEqual(glTools(t, [...t2, "    - cd api", ""].join("\n")).lint, [
    "biome check",
  ]);
  assert.deepEqual(glTools(t, [...t2, "    - npm ci", ""].join("\n")).lint, [
    "npm lint",
  ]);
});

test("a GitLab before_script cd joined to another command still counts", (t) => {
  for (const cd of ["cd web && npm ci", "cd web; npm ci", "cd web &&npm ci"]) {
    const ci = [
      "lint:",
      "  before_script:",
      `    - ${cd}`,
      "  script:",
      "    - npm run lint",
      "",
    ].join("\n");
    assert.deepEqual(glTools(t, ci).lint, ["eslint"], cd);
  }
});

test("included GitLab files and reusable GitHub workflows are rewritten too", (t) => {
  const gl = ciToolsWith(t, {
    ".gitlab-ci.yml": "include:\n  - local: ci/lint.yml\n",
    "ci/lint.yml":
      "lint:\n  before_script:\n    - cd web\n  script:\n    - npm run lint\n",
  });
  assert.deepEqual(gl.lint, ["eslint"]);
  const gh = ciToolsWith(t, {
    ".github/workflows/ci.yml": wf(
      "jobs:",
      "  lint:",
      "    uses: ./.github/workflows/lint.yml",
    ),
    ".github/workflows/lint.yml": wf(
      "jobs:",
      ...job(
        "lint",
        "    steps:",
        "      - run: npm run lint",
        "        working-directory: web",
      ),
    ),
  });
  assert.deepEqual(gh.lint, ["eslint"]);
  const action = ciToolsWith(t, {
    ".github/workflows/ci.yml": wf(
      "jobs:",
      ...job("lint", "    steps:", "      - uses: ./.github/actions/lint"),
    ),
    ".github/actions/lint/action.yml":
      "runs:\n  using: composite\n  steps:\n    - run: npm run lint\n      shell: bash\n      working-directory: web\n",
  });
  assert.deepEqual(action.lint, ["eslint"]);
});

function ciToolsWith(t, ci) {
  const repo = makeRepo({
    files: {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        scripts: { lint: "echo no root linter" },
      }),
      "web/package.json": JSON.stringify({
        name: "web",
        scripts: { lint: "eslint ." },
      }),
      ...ci,
    },
  });
  t.after(repo.cleanup);
  return gatherInProcess(repo.root).guardrails.ci_workflows.tools;
}
