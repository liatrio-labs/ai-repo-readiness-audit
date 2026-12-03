import { test } from "node:test";
import assert from "node:assert/strict";
import { makeRepo, gatherInProcess } from "./helpers.mjs";

const ID = "test-overlap";
const WORKFLOW = ".github/workflows/ci.yml";
const ci = (...cmds) =>
  [
    "on: [pull_request]",
    "jobs:",
    "  test:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    ...cmds.map((c) => `      - run: ${c}`),
    "",
  ].join("\n");
const pkg = (o) =>
  JSON.stringify({ name: "app", version: "1.0.0", ...o }, null, 2);
const NODE = {
  "src/add.js": "export const add = (a, b) => a + b;\n",
  "src/add.test.js": 'test("adds two numbers", () => {});\n',
};
const PY = {
  "app/core.py": "def total(xs):\n    return sum(xs)\n",
  "tests/test_core.py": "def test_total_adds_numbers():\n    pass\n",
};
const STRYKER = { "@stryker-mutator/core": "8.0.0" };

function audit(t, files) {
  const repo = makeRepo({ files });
  t.after(repo.cleanup);
  return gatherInProcess(repo.root, [
    "--harnesses",
    "claude-code",
    "--monorepo",
    "no",
  ]);
}
const verdictOf = (t, files) => audit(t, files).verdicts[ID];

test("test-overlap: a package script that runs Stryker, named in AGENTS.md, passes with file:line", (t) => {
  const v = verdictOf(t, {
    ...NODE,
    "package.json": pkg({
      scripts: { test: "jest", "test:mutation": "stryker run" },
      devDependencies: STRYKER,
    }),
    "stryker.config.json": '{ "coverageAnalysis": "perTest" }\n',
    "AGENTS.md":
      "# App\n\nRun `npm run test:mutation` to find tests that cover the same code.\n",
  });
  assert.equal(v.status, "Pass");
  assert.equal(v.confidence, "final");
  assert.equal(
    v.evidence,
    "package.json:6 `npm run test:mutation` runs Stryker; named in AGENTS.md:3.",
  );
  assert.equal(v.remediation, null);
});

test("test-overlap: per-test coverage contexts behind a make target, named in the dev guide, pass", (t) => {
  const f = audit(t, {
    ...PY,
    "pyproject.toml":
      '[project]\nname = "app"\n\n[tool.coverage.run]\ndynamic_context = "test_function"\n',
    Makefile:
      "test:\n\tpytest\n\ntest-overlap:\n\tpytest --cov=app --cov-context=test\n\tcoverage html --show-contexts\n",
    "docs/DEVELOPMENT.md":
      "# Development\n\nSee which tests hit the same lines:\n\n```bash\nmake test-overlap\n```\n",
  });
  const o = f.momentum.test_overlap;
  assert.deepEqual(
    o.configured.map((c) => [c.tool, `${c.file}:${c.line}`]),
    [["coverage.py contexts", "pyproject.toml:5"]],
  );
  assert.equal(f.verdicts[ID].status, "Pass");
  assert.match(
    f.verdicts[ID].evidence,
    /^Makefile:4 `make test-overlap` runs coverage\.py contexts; named in docs\/DEVELOPMENT\.md:6\.$/,
  );
});

test("test-overlap: the Gradle PIT plugin adds a pitest task, and a doc naming it passes", (t) => {
  const v = verdictOf(t, {
    "src/main/java/App.java": "class App {}\n",
    "src/test/java/AppTest.java": "class AppTest {}\n",
    "build.gradle":
      "plugins {\n  id 'java'\n  id 'info.solidsoft.pitest' version '1.15.0'\n}\n",
    "AGENTS.md":
      "# App\n\nRun `./gradlew pitest` to see which tests kill each mutant.\n",
  });
  assert.equal(v.status, "Pass");
  assert.match(
    v.evidence,
    /^build\.gradle:3 `\.\/gradlew pitest` runs PIT; named in AGENTS\.md:3\.$/,
  );
});

test("test-overlap: a documented target named for overlap that runs no known tool is a Pass candidate", (t) => {
  const v = verdictOf(t, {
    ...PY,
    Makefile: "test-overlap:\n\tpython scripts/overlap_report.py\n",
    "AGENTS.md": "# App\n\nRun `make test-overlap` before adding tests.\n",
  });
  assert.equal(v.status, "Pass");
  assert.equal(v.confidence, "candidate");
  assert.match(
    v.evidence,
    /`make test-overlap`, named in AGENTS\.md:3, runs no known tool: confirm .*; Fail if not\.$/,
  );

  const withTool = verdictOf(t, {
    ...PY,
    "requirements-dev.txt": "pytest\nmutmut\n",
    Makefile: "test-overlap:\n\tpython scripts/overlap_report.py\n",
    "AGENTS.md": "# App\n\nRun `make test-overlap` before adding tests.\n",
  });
  assert.deepEqual(
    [withTool.status, withTool.confidence],
    ["Pass", "candidate"],
  );
  assert.match(withTool.evidence, /; Partial if not\.$/);
});

test("test-overlap: a command no doc names is Partial with the suggestion to name it (target or CI step)", (t) => {
  const target = verdictOf(t, {
    ...NODE,
    "package.json": pkg({
      scripts: { test: "jest" },
      devDependencies: STRYKER,
    }),
    Makefile: "test-overlap:\n\tnpx stryker run\n",
    "README.md": "# App\n\nRun `npm test`.\n",
  });
  assert.equal(target.status, "Partial");
  assert.equal(target.confidence, "final");
  assert.match(
    target.evidence,
    /^Makefile:1 `make test-overlap` runs Stryker, but no doc names it \(\d+ docs read\)\.$/,
  );
  assert.match(target.remediation, /^Name `make test-overlap` in AGENTS\.md/);

  const step = verdictOf(t, {
    ...PY,
    "requirements-dev.txt": "pytest\nmutmut\n",
    [WORKFLOW]: ci("pytest", "mutmut run"),
  });
  assert.equal(step.status, "Partial");
  assert.match(
    step.evidence,
    /^\.github\/workflows\/ci\.yml:\d+ `mutmut run` runs mutmut, but no doc names it/,
  );
  assert.match(step.remediation, /^Name `mutmut run`/);
});

test("test-overlap: a tool set up with no command is Partial with the suggestion to add a target", (t) => {
  const v = verdictOf(t, {
    ...NODE,
    "package.json": pkg({
      scripts: { test: "jest" },
      devDependencies: STRYKER,
    }),
    "AGENTS.md": "# App\n\nRun `npm test`.\n",
  });
  assert.equal(v.status, "Partial");
  assert.equal(v.confidence, "final");
  assert.match(
    v.evidence,
    /^Stryker is set up \(package\.json:8\), but no target, script or CI step runs it/,
  );
  assert.match(v.remediation, /`make test-overlap` that runs Stryker/);
});

test("test-overlap: test files with only plain coverage Fail with an ecosystem hint; coverage isn't overlap", (t) => {
  const v = verdictOf(t, {
    ...NODE,
    "package.json": pkg({ scripts: { test: "jest --coverage" } }),
    "jest.config.js":
      "module.exports = { coverageThreshold: { global: { lines: 80 } } };\n",
    [WORKFLOW]: ci("npx jest --coverage"),
  });
  assert.equal(v.status, "Fail");
  assert.equal(v.confidence, "final");
  assert.match(
    v.evidence,
    /^1 test file, but no per-test coverage or mutation testing tool and no target for one\.$/,
  );
  assert.match(v.remediation, /mutation testing \(Stryker\)/);
});

test("test-overlap: a repo with no test files is N/A with no suggestion", (t) => {
  const v = verdictOf(t, {
    "src/add.js": "export const add = (a, b) => a + b;\n",
    "package.json": pkg({}),
  });
  assert.equal(v.status, "N/A");
  assert.equal(v.evidence, "No test files: nothing to find overlap in.");
  assert.equal(v.remediation, null);
});

test("test-overlap: a documented direct call to a tool the repo sets up counts as the command", (t) => {
  const v = verdictOf(t, {
    ...NODE,
    "package.json": pkg({
      scripts: { test: "jest" },
      devDependencies: STRYKER,
    }),
    "CONTRIBUTING.md":
      "# Contributing\n\nRun `npx stryker run` to see which tests cover each mutant.\n",
  });
  assert.equal(v.status, "Pass");
  assert.equal(
    v.evidence,
    "CONTRIBUTING.md:3 `npx stryker run` runs Stryker; named in CONTRIBUTING.md:3.",
  );
});

test("test-overlap: a call late in a long doc line is still read whole", (t) => {
  const v = verdictOf(t, {
    ...PY,
    "pyproject.toml":
      '[project]\nname = "app"\n\n[tool.mutmut]\npaths_to_mutate = ["app/"]\n',
    "AGENTS.md": `# App\n\n${"Before you add a test, check whether another one already covers the same behaviour: ".repeat(2)}run \`mutmut run\`.\n`,
  });
  assert.equal(v.status, "Pass");
  assert.match(v.evidence, /^AGENTS\.md:3 `mutmut run` runs mutmut;/);
});

test("test-overlap: CI step labels and comments aren't commands; a reusable workflow CI calls is read with its own lines", (t) => {
  const labels = audit(t, {
    ...PY,
    "requirements-dev.txt": "pytest\nmutmut\n",
    [WORKFLOW]:
      "on: [pull_request]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - name: mutmut run happens nightly\n        run: pytest # mutmut run later\n",
  });
  assert.deepEqual(labels.momentum.test_overlap.commands, []);
  assert.match(labels.verdicts[ID].evidence, /^mutmut is set up/);

  const called = audit(t, {
    ...PY,
    "requirements-dev.txt": "pytest\nmutmut\n",
    [WORKFLOW]:
      "on: [pull_request]\njobs:\n  mutation:\n    uses: ./.github/workflows/mutation.yml\n",
    ".github/workflows/mutation.yml":
      "on: [workflow_call]\njobs:\n  run:\n    runs-on: ubuntu-latest\n    steps:\n      - run: mutmut run\n",
  });
  const cmd = called.momentum.test_overlap.commands.find(
    (c) => c.kind === "ci",
  );
  assert.ok(cmd, "the called workflow's step is a command");
  assert.equal(`${cmd.file}:${cmd.line}`, ".github/workflows/mutation.yml:6");
});

test("test-overlap: a coverage.py report with --show-contexts counts only when contexts are recorded", (t) => {
  const files = (pyproject) => ({
    ...PY,
    "pyproject.toml": pyproject,
    Makefile: "coverage-report:\n\tcoverage html --show-contexts\n",
    "AGENTS.md": "# App\n\nRun `make coverage-report`.\n",
  });
  const plain = verdictOf(t, files('[project]\nname = "app"\n'));
  assert.equal(plain.status, "Fail");
  assert.match(plain.evidence, /no per-test coverage or mutation testing tool/);
  const recorded = verdictOf(
    t,
    files(
      '[project]\nname = "app"\n\n[tool.coverage.run]\ndynamic_context = "test_function"\n',
    ),
  );
  assert.equal(recorded.status, "Pass");
  assert.match(
    recorded.evidence,
    /^Makefile:1 `make coverage-report` runs coverage\.py contexts; named in AGENTS\.md:3\.$/,
  );
});

test("test-overlap: Rust inline test blocks count as test files, so a crate with only those Fails", (t) => {
  const v = verdictOf(t, {
    "Cargo.toml":
      '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2021"\n',
    "src/lib.rs":
      "pub fn add(a: i32, b: i32) -> i32 { a + b }\n\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn adds() { assert_eq!(super::add(1, 2), 3); }\n}\n",
  });
  assert.equal(v.status, "Fail");
  assert.match(v.evidence, /^1 test file, but/);
  assert.match(v.remediation, /cargo-mutants/);
});

test("test-overlap: coverage.py contexts wired to an env var in any config file count as set up", (t) => {
  const v = verdictOf(t, {
    ...PY,
    "tools/selfcov.ini":
      "[run]\nbranch = true\n# set COV_DYNCTX to test_function to see which test ran each line\ndynamic_context = ${COV_DYNCTX-none}\n",
    Makefile: "selfcov:\n\tCOVERAGE_RCFILE=tools/selfcov.ini pytest\n",
    "README.md": "# App\n\nRun `make selfcov` to measure coverage.\n",
  });
  assert.deepEqual([v.status, v.confidence], ["Partial", "final"]);
  assert.match(
    v.evidence,
    /^coverage\.py contexts is set up \(tools\/selfcov\.ini:4\), but no target, script or CI step runs it\.$/,
  );
});

test("test-overlap: prose that mentions a tool isn't a call, and test resources aren't set-up tools", (t) => {
  const v = verdictOf(t, {
    "src/main/java/App.java": "class App {}\n",
    "src/test/java/AppTest.java": "class AppTest {}\n",
    "pom.xml":
      "<project>\n  <build><plugins><plugin>\n    <artifactId>pitest-maven</artifactId>\n  </plugin></plugins></build>\n</project>\n",
    "src/test/resources/sample/pom.xml":
      "<project>\n  <artifactId>pitest-maven</artifactId>\n</project>\n",
    "README.md":
      "# App\n\nSome gradle users may hit api issues with the pitest plugin.\n",
  });
  assert.deepEqual([v.status, v.confidence], ["Partial", "final"]);
  assert.match(v.evidence, /^PIT is set up \(pom\.xml:3\)/);
  const f = audit(t, {
    "src/main/java/App.java": "class App {}\n",
    "src/test/java/AppTest.java": "class AppTest {}\n",
    "src/test/resources/sample/pom.xml":
      "<project>\n  <artifactId>pitest-maven</artifactId>\n</project>\n",
  });
  assert.deepEqual(f.momentum.test_overlap.configured, []);
  assert.equal(f.verdicts[ID].status, "Fail");
});

test("test-overlap: a root doc's `npm test` doesn't name a nested package's test script; naming the folder does", (t) => {
  const files = (line) => ({
    ...NODE,
    "package.json": pkg({
      scripts: { test: "jest" },
      devDependencies: STRYKER,
    }),
    "e2e/sample/package.json": pkg({
      name: "sample",
      scripts: { test: "stryker run" },
    }),
    "CONTRIBUTING.md": `# Contributing\n\n${line}\n`,
  });
  const root = verdictOf(t, files("Use `npm test` to run the unit tests."));
  assert.equal(root.status, "Partial");
  assert.match(
    root.evidence,
    /^e2e\/sample\/package\.json:\d+ `npm run test` runs Stryker, but no doc names it/,
  );
  const named = verdictOf(
    t,
    files(
      "Run `npm test --prefix e2e/sample` to see which tests kill each mutant.",
    ),
  );
  assert.equal(named.status, "Pass");
  assert.match(
    named.evidence,
    /^e2e\/sample\/package\.json:\d+ `npm run test` runs Stryker; named in CONTRIBUTING\.md:3\.$/,
  );
});

test("test-overlap: an RST literal block and a target's full command in prose name it", (t) => {
  const make = "test-overlap:\n\tpytest --cov=app --cov-context=test\n";
  const rst = verdictOf(t, {
    ...PY,
    Makefile: make,
    "CONTRIBUTING.rst":
      "Contributing\n============\n\nFind overlapping tests::\n\n    make test-overlap\n",
  });
  assert.equal(rst.status, "Pass");
  assert.match(rst.evidence, /named in CONTRIBUTING\.rst:6\.$/);
  const prose = verdictOf(t, {
    ...PY,
    Makefile: make,
    "AGENTS.md": "# App\n\nRun make test-overlap before adding tests.\n",
  });
  assert.equal(prose.status, "Pass");
});
