import { test } from "node:test";
import assert from "node:assert/strict";
import { lib, makeRepo, gatherInProcess } from "./helpers.mjs";
import {
  eco,
  guardrailFacts,
  hit,
  securityFacts,
  st,
  tools,
  verdictFor,
} from "./facts.mjs";

const { buildVerdicts } = await lib("verdicts");

const ci = (...cmds) =>
  [
    "on: [push, pull_request]",
    "jobs:",
    "  build:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    ...cmds.map((c) => `      - run: ${c}`),
    "",
  ].join("\n");
const WORKFLOW = ".github/workflows/ci.yml";
const pkg = (o) =>
  JSON.stringify({ name: "app", version: "1.0.0", ...o }, null, 2);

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
const v = (facts, n) => facts.verdicts[n];

const TS_APP = {
  "package.json": pkg({ devDependencies: { typescript: "5" } }),
  "src/index.ts":
    "export const add = (a: number, b: number): number => a + b;\n".repeat(20),
};

test("strict-types: strict TypeScript checked in CI passes; the source line is cited", (t) => {
  const f = audit(t, {
    ...TS_APP,
    "tsconfig.json":
      '{\n  // base settings\n  "compilerOptions": {\n    "strict": true\n  }\n}\n',
    [WORKFLOW]: ci("npx tsc --noEmit"),
  });
  assert.equal(v(f, "strict-types").status, "Pass");
  assert.match(v(f, "strict-types").evidence, /strict \(tsconfig\.json:4\)/);
  assert.equal(v(f, "strict-types").confidence, "final");
});

test("strict-types: strict through a relative extends chain or a strictest preset", (t) => {
  const chain = audit(t, {
    ...TS_APP,
    "tsconfig.json": '{ "extends": "./tsconfig.base" }\n',
    "tsconfig.base.json": '{\n  "compilerOptions": { "strict": true }\n}\n',
    [WORKFLOW]: ci("npx tsc --noEmit"),
  });
  assert.equal(v(chain, "strict-types").status, "Pass");
  assert.match(v(chain, "strict-types").evidence, /tsconfig\.base\.json:2/);
  const preset = audit(t, {
    ...TS_APP,
    "tsconfig.json": '{ "extends": "@tsconfig/strictest/tsconfig.json" }\n',
    [WORKFLOW]: ci("npx tsc"),
  });
  assert.equal(v(preset, "strict-types").status, "Pass");
});

test("strict-types: not strict, or escape hatches at 1+ per 1,000 lines, is Partial", (t) => {
  const loose = audit(t, {
    ...TS_APP,
    "tsconfig.json": '{ "compilerOptions": { "strict": false } }\n',
    [WORKFLOW]: ci("npx tsc --noEmit"),
  });
  assert.equal(v(loose, "strict-types").status, "Partial");
  assert.match(v(loose, "strict-types").remediation, /strict/);

  const hatchy = audit(t, {
    ...TS_APP,
    "src/bad.ts":
      "// @ts-ignore\nexport const x = (y as any).z;\nexport function f(a: any) { return a; }\n",
    "tsconfig.json": '{ "compilerOptions": { "strict": true } }\n',
    [WORKFLOW]: ci("npx tsc --noEmit"),
  });
  const types = hatchy["tight-loops"].apps[0].types[0];
  assert.equal(types.escape_hatches.count, 3);
  assert.deepEqual(types.escape_hatches.by_marker, {
    "@ts-ignore": 1,
    "as any": 1,
    ": any": 1,
  });
  assert.equal(v(hatchy, "strict-types").status, "Partial");
  assert.match(v(hatchy, "strict-types").remediation, /src\/bad\.ts:\d/);
});

test("strict-types: a type checker CI doesn't run is Fail; JS without TS is N/A", (t) => {
  const noCi = audit(t, {
    ...TS_APP,
    "tsconfig.json": '{ "compilerOptions": { "strict": true } }\n',
  });
  assert.equal(v(noCi, "strict-types").status, "Fail");
  assert.match(v(noCi, "strict-types").remediation, /`tsc` in CI/);
  const js = audit(t, {
    "package.json": pkg({}),
    "index.js": "module.exports = 1;\n",
  });
  assert.equal(v(js, "strict-types").status, "N/A");
});

test("strict-types: compiled languages are strict when CI builds them", (t) => {
  const go = {
    "go.mod": "module example.com/x\n\ngo 1.22\n",
    "main.go": "package main\n\nfunc main() {}\n",
  };
  assert.equal(
    v(audit(t, { ...go, [WORKFLOW]: ci("go build ./...") }), "strict-types")
      .status,
    "Pass",
  );
  assert.equal(v(audit(t, go), "strict-types").status, "Fail");
});

test("strict-types: mypy strict and Sorbet strict sigils", (t) => {
  const py = audit(t, {
    "pyproject.toml": '[project]\nname = "x"\n\n[tool.mypy]\nstrict = true\n',
    "src/x.py": "def f(a: int) -> int:\n    return a\n".repeat(10),
    [WORKFLOW]: ci("mypy src"),
  });
  assert.equal(v(py, "strict-types").status, "Pass");
  assert.match(v(py, "strict-types").evidence, /pyproject\.toml:5/);

  const rb = audit(t, {
    Gemfile: "source 'https://rubygems.org'\ngem 'sorbet'\n",
    "lib/x.rb": "# typed: strict\nclass X; end\n",
    [WORKFLOW]: ci("bundle exec srb tc"),
  });
  assert.equal(v(rb, "strict-types").status, "Pass");
  const plainRuby = audit(t, {
    Gemfile: "source 'https://rubygems.org'\n",
    "lib/x.rb": "class X; end\n",
  });
  assert.equal(v(plainRuby, "strict-types").status, "N/A");
});

test("strict-types: rolls up per app, Partial when only some apps pass", (t) => {
  const app = (strict) => ({
    "package.json": pkg({}),
    "tsconfig.json": `{ "compilerOptions": { "strict": ${strict} } }\n`,
    "src/index.ts": "export const one: number = 1;\n",
  });
  const files = {
    "package.json": pkg({ private: true, workspaces: ["packages/*"] }),
    [WORKFLOW]: ci("npx tsc -b packages/a packages/b"),
  };
  for (const [dir, strict] of [
    ["packages/a", true],
    ["packages/b", false],
  ]) {
    for (const [p, c] of Object.entries(app(strict))) files[`${dir}/${p}`] = c;
  }
  const f = audit(t, files);
  assert.deepEqual(
    f["tight-loops"].apps.map((a) => a.dir),
    ["packages/a", "packages/b"],
  );
  assert.equal(v(f, "strict-types").status, "Partial");
  assert.match(v(f, "strict-types").evidence, /^1\/2 apps pass; packages\/b:/);
});

const NODE_TESTS = {
  "src/sum.js": "module.exports = (a, b) => a + b;\n",
  "src/sum.test.js": "test('adds', () => {});\n",
};
const README = "# App\n\nRun the tests:\n\n```bash\nnpm test\n```\n";

test("one-command-tests: a documented npm test ending in the runner passes", (t) => {
  const f = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({ scripts: { test: "jest" } }),
    "README.md": README,
  });
  assert.equal(v(f, "one-command-tests").status, "Pass");
  assert.match(
    v(f, "one-command-tests").evidence,
    /README\.md:6 `npm test` runs tests and takes a file path/,
  );
});

test("one-command-tests: a cd after a shell prompt still moves to that app", (t) => {
  const web = {
    "web/src/sum.js": "module.exports = 1;\n",
    "web/src/sum.test.js": "test('adds', () => {});\n",
    "web/package.json": pkg({ name: "web", scripts: { test: "jest" } }),
  };
  for (const [doc, line] of [
    ["~/repo $ cd web && npm test", 6],
    ["(venv) ~/repo $ cd web\n(venv) ~/repo/web $ npm test", 7],
  ]) {
    const f = audit(t, {
      ...web,
      "README.md": `# App\n\nRun the tests:\n\n\`\`\`console\n${doc}\n\`\`\`\n`,
    });
    assert.equal(v(f, "one-command-tests").status, "Pass", doc);
    assert.match(
      v(f, "one-command-tests").evidence,
      new RegExp(`README\\.md:${line} \`npm test\``),
      doc,
    );
  }
});

test("one-command-tests: a recipe chaining commands around the runner is Partial", (t) => {
  const f = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({
      scripts: { lint: "eslint .", test: "npm run lint && jest" },
    }),
    "README.md": README,
  });
  assert.equal(f["tight-loops"].apps[0].tests.commands[0].runs_tests, true);
  assert.equal(v(f, "one-command-tests").status, "Partial");
  assert.match(v(f, "one-command-tests").evidence, /chains steps/);
});

test("one-command-tests: make test with a fixed recipe is Partial; a documented single-test example passes", (t) => {
  const py = {
    "pyproject.toml": '[project]\nname = "x"\n',
    "src/x.py": "def f():\n    return 1\n",
    "tests/test_x.py": "def test_f():\n    assert True\n",
    Makefile: "test:\n\tpytest tests/\n",
  };
  const fixed = audit(t, {
    ...py,
    "AGENTS.md": "# Agents\n\nRun `make test`.\n",
  });
  assert.equal(v(fixed, "one-command-tests").status, "Partial");
  const example = audit(t, {
    ...py,
    "AGENTS.md":
      "# Agents\n\nRun `make test`, or one test with `pytest tests/test_x.py::test_f`.\n",
  });
  assert.equal(v(example, "one-command-tests").status, "Pass");
  assert.match(
    v(example, "one-command-tests").evidence,
    /single-test example AGENTS\.md:3|pytest tests\/test_x\.py::test_f/,
  );
});

test("one-command-tests: npm's default test stub and an unresolved command Fail", (t) => {
  const stub = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({
      scripts: { test: 'echo "Error: no test specified" && exit 1' },
    }),
    "README.md": README,
  });
  assert.equal(stub["tight-loops"].apps[0].tests.commands[0].stub, true);
  assert.equal(v(stub, "one-command-tests").status, "Fail");
  assert.match(v(stub, "one-command-tests").evidence, /no test specified/);
  const missing = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({ scripts: { build: "tsc" } }),
    "README.md": README,
  });
  assert.equal(v(missing, "one-command-tests").status, "Fail");
  assert.match(v(missing, "one-command-tests").evidence, /no npm test target/);
});

test("one-command-tests: no documented command, or no tests, Fails", (t) => {
  const undocumented = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({ scripts: { test: "jest" } }),
  });
  assert.equal(v(undocumented, "one-command-tests").status, "Fail");
  assert.match(
    v(undocumented, "one-command-tests").evidence,
    /no test command/,
  );
  const noTests = audit(t, {
    "src/sum.js": "module.exports = 1;\n",
    "package.json": pkg({ scripts: { test: "jest" } }),
    "README.md": README,
  });
  assert.equal(v(noTests, "one-command-tests").status, "Fail");
  assert.match(v(noTests, "one-command-tests").evidence, /No test files/);
});

test("one-command-tests: mocha tests under test/ without a .test suffix count", (t) => {
  const readme = `${README}\nOne file: \`npx mocha test/service/balance.js\`\n`;
  const f = audit(t, {
    "src/balance.js": "module.exports = 1;\n",
    "test/service/balance.js":
      "describe('balance', () => { it('adds', () => {}); });\n",
    "package.json": pkg({ scripts: { test: "mocha 'test/**/*.js'" } }),
    "README.md": readme,
  });
  assert.equal(f["tight-loops"].apps[0].tests.test_files, 1);
  assert.equal(v(f, "one-command-tests").status, "Pass");
});

test("one-command-tests: tests/ dirs and nested package test/ dirs count; helpers and setup files don't", (t) => {
  const readme = `${README}\nOne file: \`npx mocha tests/a.js\`\n`;
  const body = "describe('x', () => { it('y', () => {}); });\n";
  const f = audit(t, {
    "src/a.js": "module.exports = 1;\n",
    "tests/a.js": body,
    "tests/setup.js": "global.x = 1;\n",
    "tests/helpers/db.js": "module.exports = {};\n",
    "tests/mocks/api.js": "module.exports = {};\n",
    "packages/api/test/b.js": body,
    "package.json": pkg({ scripts: { test: "mocha 'tests/**/*.js'" } }),
    "README.md": readme,
  });
  assert.equal(f["tight-loops"].apps[0].tests.test_files, 2);
});

test("one-command-tests: a test/ dir holding only helpers and fixtures Fails", (t) => {
  const f = audit(t, {
    "src/a.js": "module.exports = 1;\n",
    "test/setup.js": "global.x = 1;\n",
    "test/fixtures/data.js": "module.exports = [];\n",
    "package.json": pkg({ scripts: { test: "mocha 'test/**/*.js'" } }),
    "README.md": `${README}\nOne file: \`npx mocha test/a.js\`\n`,
  });
  assert.equal(f["tight-loops"].apps[0].tests.test_files, 0);
  assert.equal(v(f, "one-command-tests").status, "Fail");
});

test("one-command-tests: a root fan-out reaches each app's own test script; apps roll up", (t) => {
  const f = audit(t, {
    "package.json": pkg({
      private: true,
      workspaces: ["packages/*"],
      scripts: { test: "turbo run test" },
    }),
    "README.md": README,
    "packages/a/package.json": pkg({
      name: "a",
      scripts: { test: "vitest run" },
    }),
    "packages/a/src/a.ts": "export const a = 1;\n",
    "packages/a/src/a.test.ts": "test('a', () => {});\n",
    "packages/b/package.json": pkg({ name: "b", scripts: { build: "tsc" } }),
    "packages/b/src/b.ts": "export const b = 1;\n",
    "packages/b/src/b.test.ts": "test('b', () => {});\n",
  });
  const [a, b] = f["tight-loops"].apps;
  assert.equal(a.tests.commands[0].via, "fan-out");
  assert.equal(a.tests.commands[0].runs_tests, true);
  assert.equal(b.tests.commands[0].resolves, false);
  assert.equal(v(f, "one-command-tests").status, "Partial");
  assert.match(v(f, "one-command-tests").evidence, /^0\/2 apps pass/);
});

const h = (f) => v(f, "headless-dev-loop");
const CONTAINER_TESTS = {
  ...NODE_TESTS,
  "test/db.int.test.js":
    "import { GenericContainer } from \"testcontainers\";\n\ntest('db', async () => {});\n",
};

test("headless-dev-loop: a plain documented npm test passes", (t) => {
  const f = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({ scripts: { test: "jest" } }),
    "README.md": README,
  });
  assert.equal(h(f).status, "Pass");
  assert.equal(h(f).confidence, "final");
  assert.match(
    h(f).evidence,
    /^README\.md:6 `npm test` needs no Docker, service or login.*starts no containers\.$/,
  );
  assert.deepEqual(f["tight-loops"].apps[0].headless.builds, []);
  assert.deepEqual(f["tight-loops"].apps[0].headless.commands[0].needs, []);
});

test("headless-dev-loop: Docker, a service, a login or a link in the recipe is a final Partial, cited at the recipe line", (t) => {
  const docker = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({
      scripts: {
        test: "npm run db:up && jest",
        "db:up": "docker compose up -d db",
      },
    }),
    "README.md": README,
  });
  assert.equal(h(docker).status, "Partial", h(docker).evidence);
  assert.equal(h(docker).confidence, "final");
  assert.match(
    h(docker).evidence,
    /README\.md:6 `npm test` needs Docker \(`docker compose up -d db` in the recipe, package\.json:\d+\)/,
  );
  assert.match(h(docker).remediation, /test target that runs without Docker/);

  const login = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({ scripts: { test: "doppler run -- jest" } }),
    "README.md": README,
  });
  assert.deepEqual(
    [h(login).status, h(login).confidence],
    ["Partial", "final"],
  );
  assert.match(
    h(login).evidence,
    /^Tests: README\.md:6 `npm test` needs a login \(`doppler run -- jest` in the recipe, package\.json:\d+\)\.$/,
  );
  assert.match(
    h(login).remediation,
    /without Docker, a running service or a login/,
  );
  assert.deepEqual(
    login["tight-loops"].apps[0].headless.commands[0].needs.map((n) => [
      n.kind,
      n.source,
    ]),
    [["login", "recipe"]],
  );
  const link = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({ scripts: { test: "vercel link --yes && jest" } }),
    "README.md": README,
  });
  assert.deepEqual([h(link).status, h(link).confidence], ["Partial", "final"]);
  assert.match(
    h(link).evidence,
    /`npm test` needs a linked account \(`vercel link --yes` in the recipe, package\.json:\d+\)/,
  );
  const token = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({
      scripts: { test: "gh auth login --with-token < token.txt && jest" },
    }),
    "README.md": README,
  });
  assert.equal(h(token).status, "Pass", h(token).evidence);

  const service = audit(t, {
    ...NODE_TESTS,
    Makefile: "test:\n\tredis-server --daemonize yes\n\tnpx jest\n",
    "README.md": "# App\n\n```bash\nmake test\n```\n",
  });
  assert.equal(h(service).status, "Partial");
  assert.match(
    h(service).evidence,
    /needs a running service \(`redis-server --daemonize yes` in the recipe, Makefile:2\)/,
  );
});

test("headless-dev-loop: testcontainers in the test code is a candidate Partial naming an undocumented unit target", (t) => {
  const f = audit(t, {
    ...CONTAINER_TESTS,
    "package.json": pkg({
      scripts: {
        test: "jest",
        "test:unit": "jest --testPathIgnorePatterns=int",
      },
    }),
    "README.md": README,
  });
  assert.deepEqual(f["tight-loops"].apps[0].headless.setup, [
    { kind: "docker", text: "testcontainers", where: "test/db.int.test.js:1" },
  ]);
  assert.equal(h(f).status, "Partial");
  assert.equal(h(f).confidence, "candidate");
  assert.match(
    h(f).evidence,
    /needs Docker \(testcontainers in the tests, test\/db\.int\.test\.js:1\)/,
  );
  assert.match(
    h(f).evidence,
    /Undocumented `npm run test:unit` \(package\.json:\d+\) needs none/,
  );
  assert.match(h(f).remediation, /^Name `npm run test:unit`/);
});

test("headless-dev-loop: a documented unit target or an excluding filter passes beside container suites", (t) => {
  const unit = audit(t, {
    ...CONTAINER_TESTS,
    "package.json": pkg({
      scripts: {
        test: "jest",
        "test:unit": "jest --testPathIgnorePatterns=int",
      },
    }),
    "AGENTS.md":
      "# Agents\n\nRun `npm run test:unit` for the tests that need no Docker.\n",
  });
  assert.equal(h(unit).status, "Pass");
  assert.match(
    h(unit).evidence,
    /AGENTS\.md:3 `npm run test:unit`.*leaves out the suites that use testcontainers \(test\/db\.int\.test\.js:1\)/,
  );

  const py = audit(t, {
    "pyproject.toml":
      '[project]\nname = "x"\ndependencies = ["testcontainers[postgres]"]\n',
    "src/x.py": "def f():\n    return 1\n",
    "tests/test_x.py":
      "from testcontainers.postgres import PostgresContainer\n\ndef test_f():\n    assert True\n",
    "README.md": '# X\n\n```bash\npytest -m "not integration"\n```\n',
  });
  assert.equal(h(py).status, "Pass");
});

test("headless-dev-loop: a documented turbo, nx or lerna fan-out reads each package's own test recipe", (t) => {
  const app = {
    "packages/a/package.json": pkg({
      name: "a",
      scripts: { test: "docker compose up -d db && vitest run" },
    }),
    "packages/a/src/a.ts": "export const a = 1;\n",
    "packages/a/src/a.test.ts": "test('a', () => {});\n",
  };
  for (const command of [
    "npx turbo run test",
    "npx nx run-many -t test",
    "npx lerna run test",
  ]) {
    const f = audit(t, {
      ...app,
      "package.json": pkg({
        private: true,
        workspaces: ["packages/*"],
        devDependencies: { turbo: "^2.0.0", nx: "^19.0.0", lerna: "^8.0.0" },
      }),
      "turbo.json": '{ "tasks": { "test": {} } }\n',
      "README.md": `# App\n\n\`\`\`bash\n${command}\n\`\`\`\n`,
    });
    const a = f["tight-loops"].apps.find((x) => x.dir === "packages/a");
    assert.deepEqual(
      a.headless.commands.map((c) => c.needs.map((n) => n.kind)),
      [["docker"]],
      command,
    );
    assert.equal(h(f).status, "Partial", `${command}: ${h(f).evidence}`);
    assert.match(
      h(f).evidence,
      /needs Docker \(`docker compose up -d db` in the recipe, packages\/a\/package\.json:\d+\)/,
    );
  }
});

test("headless-dev-loop: a Docker step the docs give before the test command is a candidate Partial", (t) => {
  const f = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({ scripts: { test: "jest" } }),
    "README.md":
      "# App\n\n## Test\n\n```bash\ndocker compose up -d\nnpm test\n```\n\n## Other\n\n`gh auth login`\n",
  });
  assert.equal(h(f).status, "Partial");
  assert.equal(h(f).confidence, "candidate");
  assert.match(
    h(f).evidence,
    /README\.md:7 `npm test` needs Docker \(`docker compose up -d` in the docs, README\.md:6\)/,
  );
  assert.doesNotMatch(h(f).evidence, /gh auth login/);
});

test("headless-dev-loop: the evidence names every command, and one need only in the docs makes it a candidate", (t) => {
  const f = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({
      scripts: {
        test: "redis-server --daemonize yes && jest",
        "test:unit": "jest unit",
      },
    }),
    "README.md":
      "# App\n\n## Test\n\n```bash\nnpm test\n```\n\n## Unit\n\n```bash\ndocker compose up -d\nnpm run test:unit\n```\n",
  });
  assert.equal(h(f).status, "Partial", h(f).evidence);
  assert.match(
    h(f).evidence,
    /`npm test` needs a running service \(`redis-server --daemonize yes` in the recipe/,
  );
  assert.match(
    h(f).evidence,
    /`npm run test:unit` needs Docker \(`docker compose up -d` in the docs/,
  );
  assert.equal(h(f).confidence, "candidate");
});

test("headless-dev-loop: a container library named in a test string, not imported, doesn't count", (t) => {
  const f = audit(t, {
    ...NODE_TESTS,
    "src/fixture.test.js":
      "const text = 'import { GenericContainer } from \"testcontainers\"';\ntest('x', () => {});\n",
    "package.json": pkg({ scripts: { test: "jest" } }),
    "README.md": README,
  });
  assert.deepEqual(f["tight-loops"].apps[0].headless.setup, []);
  assert.equal(h(f).status, "Pass");
});

const SERVICE_CI = (cmd) =>
  [
    "on: [push]",
    "jobs:",
    "  test:",
    "    runs-on: ubuntu-latest",
    "    services:",
    "      db:",
    "        image: postgres:16",
    '        ports: ["5432:5432"]',
    "    steps:",
    `      - run: ${cmd}`,
    "  lint:",
    "    runs-on: ubuntu-latest",
    "    services:",
    "      cache:",
    "        image: redis:7",
    "    steps:",
    "      - run: npx eslint .",
    "",
  ].join("\n");

test("headless-dev-loop: a service CI runs beside the job that runs the tests is a candidate Partial", (t) => {
  const f = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({ scripts: { test: "jest" } }),
    "README.md": README,
    [WORKFLOW]: SERVICE_CI("npm test"),
  });
  const cmd = f["tight-loops"].apps[0].headless.commands[0];
  assert.deepEqual(cmd.needs, [
    { kind: "service", text: "postgres", where: `${WORKFLOW}:7`, source: "ci" },
  ]);
  assert.deepEqual([h(f).status, h(f).confidence], ["Partial", "candidate"]);
  assert.match(
    h(f).evidence,
    /^Tests: README\.md:6 `npm test` needs a running service \(CI provides postgres, \.github\/workflows\/ci\.yml:7\)\.$/,
  );
  const runner = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({ scripts: { test: "jest" } }),
    "README.md": README,
    [WORKFLOW]: SERVICE_CI("npx jest --ci"),
  });
  assert.equal(h(runner).status, "Partial", h(runner).evidence);

  const gitlab = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({ scripts: { test: "jest" } }),
    "README.md": README,
    ".gitlab-ci.yml":
      "services:\n  - name: mysql:8\n\ntest:\n  script:\n    - yarn test\n",
  });
  assert.deepEqual(
    gitlab["tight-loops"].apps[0].headless.commands[0].needs.map((n) => [
      n.text,
      n.where,
    ]),
    [["mysql", ".gitlab-ci.yml:2"]],
  );
  const circle = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({ scripts: { test: "jest" } }),
    "README.md": README,
    ".circleci/config.yml":
      "version: 2.1\njobs:\n  test:\n    docker:\n      - image: cimg/node:20.0\n      - image: cimg/postgres:15.0\n    steps:\n      - checkout\n      - run: npm test\n",
  });
  assert.deepEqual(
    circle["tight-loops"].apps[0].headless.commands[0].needs.map((n) => [
      n.text,
      n.where,
    ]),
    [["postgres", ".circleci/config.yml:6"]],
  );
  const azure = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({ scripts: { test: "jest" } }),
    "README.md": README,
    "azure-pipelines.yml":
      "resources:\n  containers:\n    - container: pg\n      image: postgres:16\njobs:\n  - job: Test\n    services:\n      postgres: pg\n    steps:\n      - script: npm test\n",
  });
  assert.deepEqual(
    azure["tight-loops"].apps[0].headless.commands[0].needs.map((n) => [
      n.text,
      n.where,
    ]),
    [["postgres", "azure-pipelines.yml:4"]],
  );
});

test("headless-dev-loop: a scoped command offsets a CI service; a job that doesn't run the tests doesn't count", (t) => {
  const scoped = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({
      scripts: { "test:unit": "jest --testPathIgnorePatterns=int" },
    }),
    "README.md": "# App\n\n```bash\nnpm run test:unit\n```\n",
    [WORKFLOW]: SERVICE_CI("npm run test:unit"),
  });
  assert.equal(h(scoped).status, "Pass", h(scoped).evidence);
  assert.match(
    h(scoped).evidence,
    /leaves out the suites that use CI's postgres \(\.github\/workflows\/ci\.yml:7\)\.$/,
  );

  const other = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({ scripts: { test: "jest" } }),
    "README.md": README,
    [WORKFLOW]: SERVICE_CI("npm run build"),
  });
  assert.deepEqual(other["tight-loops"].apps[0].headless.commands[0].needs, []);
  assert.equal(h(other).status, "Pass", h(other).evidence);
});

test("headless-dev-loop: tests that read a service's env var are a candidate Partial unless the command is scoped", (t) => {
  const DB_TESTS = {
    ...NODE_TESTS,
    "test/db.test.js":
      "const url = process.env.DATABASE_URL;\ntest('db', () => {});\n",
  };
  const f = audit(t, {
    ...DB_TESTS,
    "package.json": pkg({ scripts: { test: "jest" } }),
    "README.md": README,
  });
  assert.deepEqual(f["tight-loops"].apps[0].headless.env_services, [
    {
      kind: "service",
      text: "DATABASE_URL",
      service: "sql",
      where: "test/db.test.js:1",
    },
  ]);
  assert.deepEqual([h(f).status, h(f).confidence], ["Partial", "candidate"]);
  assert.match(
    h(f).evidence,
    /`npm test` needs a running service \(tests read DATABASE_URL, test\/db\.test\.js:1\)/,
  );

  const scoped = audit(t, {
    ...DB_TESTS,
    "package.json": pkg({
      scripts: { "test:unit": "jest --testPathIgnorePatterns=db" },
    }),
    "README.md": "# App\n\n```bash\nnpm run test:unit\n```\n",
  });
  assert.equal(h(scoped).status, "Pass", h(scoped).evidence);
  assert.match(
    h(scoped).evidence,
    /leaves out the suites that read DATABASE_URL \(test\/db\.test\.js:1\)\.$/,
  );

  const fixture = audit(t, {
    ...NODE_TESTS,
    "test/audit.test.js":
      "const GOOD = {\n  \"src/index.js\": \"const db = process.env.DATABASE_URL;\\nconst key = process.env['API_KEY'];\\n\",\n};\ntest('x', () => {});\n",
    "package.json": pkg({ scripts: { test: "jest" } }),
    "README.md": README,
  });
  assert.deepEqual(fixture["tight-loops"].apps[0].headless.env_services, []);
  assert.equal(h(fixture).status, "Pass", h(fixture).evidence);
  const template = audit(t, {
    ...NODE_TESTS,
    "test/db.test.js":
      "const url = `${process.env.REDIS_URL}/0`;\ntest('db', () => {});\n",
    "package.json": pkg({ scripts: { test: "jest" } }),
    "README.md": README,
  });
  assert.deepEqual(
    template["tight-loops"].apps[0].headless.env_services.map((e) => e.text),
    ["REDIS_URL"],
  );
  const comment = audit(t, {
    ...NODE_TESTS,
    "test/db.test.js":
      "// Set process.env.DATABASE_URL for the real suite.\ntest('db', () => {}); // os.environ['REDIS_URL']\n/*\n * The real suite reads process.env.MONGO_URL.\n */\n",
    "package.json": pkg({ scripts: { test: "jest" } }),
    "README.md": README,
  });
  assert.deepEqual(comment["tight-loops"].apps[0].headless.env_services, []);

  const both = audit(t, {
    ...CONTAINER_TESTS,
    ...DB_TESTS,
    "package.json": pkg({ scripts: { test: "jest" } }),
    "README.md": README,
  });
  assert.doesNotMatch(h(both).evidence, /DATABASE_URL/);
});

test("headless-dev-loop: a documented build that runs Docker or needs a login is a Partial, named as the build", (t) => {
  const BUILD_README = "# App\n\n```bash\nmake build\nnpm test\n```\n";
  const docker = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({ scripts: { test: "jest" } }),
    Makefile: "build:\n\tdocker build -t app .\n",
    "README.md": BUILD_README,
  });
  assert.deepEqual(docker["tight-loops"].apps[0].headless.builds, [
    {
      file: "README.md",
      line: 4,
      command: "make build",
      needs: [
        {
          kind: "docker",
          text: "docker build -t app .",
          where: "Makefile:2",
          source: "recipe",
        },
      ],
    },
  ]);
  assert.deepEqual(
    [h(docker).status, h(docker).confidence],
    ["Partial", "final"],
  );
  assert.match(
    h(docker).evidence,
    /^Build: README\.md:4 `make build` needs Docker \(`docker build -t app \.` in the recipe, Makefile:2\)\. Tests: README\.md:5 `npm test` needs none\.$/,
  );
  assert.match(
    h(docker).remediation,
    /^Give agents a build command that runs without Docker/,
  );

  const registry = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({ scripts: { test: "jest" } }),
    Makefile: "build:\n\tdocker login ghcr.io\n\tnpx tsc\n",
    "README.md": BUILD_README,
  });
  assert.deepEqual(
    [h(registry).status, h(registry).confidence],
    ["Partial", "final"],
  );
  assert.match(
    h(registry).evidence,
    /^Build: README\.md:4 `make build` needs a login \(`docker login ghcr\.io` in the recipe, Makefile:2\)\./,
  );

  const docs = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({ scripts: { test: "jest", build: "tsc" } }),
    "README.md":
      "# App\n\n## Build\n\n```bash\nnpm login --registry https://npm.pkg.github.com\nnpm run build\n```\n\n## Test\n\n```bash\nnpm test\n```\n",
  });
  assert.deepEqual(
    [h(docs).status, h(docs).confidence],
    ["Partial", "candidate"],
  );
  assert.match(
    h(docs).evidence,
    /^Build: README\.md:7 `npm run build` needs a login \(`npm login --registry https:\/\/npm\.pkg\.github\.com` in the docs, README\.md:6\)\./,
  );

  const both = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({
      scripts: { test: "redis-server --daemonize yes && jest", build: "tsc" },
    }),
    "README.md":
      "# App\n\n## Build\n\n```bash\nnpm login --registry https://npm.pkg.github.com\nnpm run build\n```\n\n## Test\n\n```bash\nnpm test\n```\n",
  });
  assert.deepEqual([h(both).status, h(both).confidence], ["Partial", "final"]);
  assert.match(
    h(both).evidence,
    /^Tests: README\.md:\d+ `npm test` needs a running service .*\. Build: README\.md:7 `npm run build` needs a login/,
  );
  assert.match(
    h(both).remediation,
    /^Give agents a build command and a test target/,
  );
});

test("headless-dev-loop: a clean build and a clean test command pass; one clean build is enough", (t) => {
  const f = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({ scripts: { test: "jest", build: "tsc" } }),
    Makefile: "image:\n\tdocker build -t app .\n",
    "README.md":
      "# App\n\n```bash\nnpm run build\nnpm test\ndocker build -t app .\n```\n",
  });
  const b = f["tight-loops"].apps[0].headless.builds;
  assert.deepEqual(
    b.map((x) => [x.command, x.needs.map((n) => n.kind)]),
    [
      ["npm run build", []],
      ["docker build -t app .", ["docker"]],
    ],
  );
  assert.deepEqual([h(f).status, h(f).confidence], ["Pass", "final"]);
  assert.match(
    h(f).evidence,
    /^README\.md:5 `npm test` and README\.md:4 `npm run build` need no Docker, service or login in their recipes .*starts no containers\.$/,
  );
});

test("headless-dev-loop: a root build fan-out reads each package's own build recipe", (t) => {
  const f = audit(t, {
    "packages/a/package.json": pkg({
      name: "a",
      scripts: { test: "vitest run", build: "docker build -t a ." },
    }),
    "packages/a/src/a.ts": "export const a = 1;\n",
    "packages/a/src/a.test.ts": "test('a', () => {});\n",
    "package.json": pkg({
      private: true,
      workspaces: ["packages/*"],
      scripts: { build: "turbo run build" },
      devDependencies: { turbo: "^2.0.0" },
    }),
    "turbo.json": '{ "tasks": { "test": {}, "build": {} } }\n',
    "README.md": "# App\n\n```bash\nnpm run build\nnpx turbo run test\n```\n",
  });
  const a = f["tight-loops"].apps.find((x) => x.dir === "packages/a");
  assert.deepEqual(
    a.headless.builds.map((x) => [x.command, x.needs.map((n) => n.text)]),
    [["npm run build", ["docker build -t a ."]]],
  );
  assert.equal(h(f).status, "Partial", h(f).evidence);
  assert.match(
    h(f).evidence,
    /^packages\/a: Build: README\.md:4 `npm run build` needs Docker \(`docker build -t a \.` in the recipe, packages\/a\/package\.json:\d+\)/,
  );
});

test("headless-dev-loop: tests with no documented command Fail; no tests is N/A", (t) => {
  const undocumented = audit(t, {
    ...NODE_TESTS,
    "package.json": pkg({ scripts: { test: "jest" } }),
  });
  assert.equal(h(undocumented).status, "Fail");
  assert.match(
    h(undocumented).evidence,
    /test files, but no documented command that runs them/,
  );
  const none = audit(t, {
    "package.json": pkg({}),
    "src/sum.js": "module.exports = 1;\n",
    "README.md": README,
  });
  assert.equal(h(none).status, "N/A");
  assert.match(h(none).evidence, /No test files/);
});

const WEB = {
  "package.json": pkg({ scripts: { test: "jest" } }),
  "src/app.js": "module.exports = {};\n",
};

test("end-to-end-confidence: a Playwright suite CI runs passes; one CI skips is Partial; none Fails", (t) => {
  const pw = { ...WEB, "playwright.config.ts": "export default {};\n" };
  const run = audit(t, { ...pw, [WORKFLOW]: ci("npx playwright test") });
  assert.equal(v(run, "end-to-end-confidence").status, "Pass");
  assert.match(
    v(run, "end-to-end-confidence").evidence,
    /playwright playwright\.config\.ts runs in CI \(\.github\/workflows\/ci\.yml\)/,
  );
  assert.equal(
    v(audit(t, { ...pw, [WORKFLOW]: ci("npm test") }), "end-to-end-confidence")
      .status,
    "Partial",
  );
  assert.equal(
    v(
      audit(t, {
        ...WEB,
        "package.json": pkg({
          scripts: { test: "jest", start: "node src/app.js" },
        }),
        [WORKFLOW]: ci("npm test"),
      }),
      "end-to-end-confidence",
    ).status,
    "Fail",
  );
  assert.equal(
    v(audit(t, { ...WEB, [WORKFLOW]: ci("npm test") }), "end-to-end-confidence")
      .status,
    "N/A",
  );
});

test("end-to-end-confidence: skill evals count as a suite; a skills repo without evals Fails", (t) => {
  const skill = {
    "skills/review/SKILL.md":
      "---\nname: review\ndescription: x\n---\n# Review\n",
  };
  const none = audit(t, { ...skill, [WORKFLOW]: ci("npm test") });
  assert.equal(v(none, "end-to-end-confidence").status, "Fail");
  assert.match(
    v(none, "end-to-end-confidence").remediation,
    /Add evals for the 1 skill package/,
  );
  const pf = audit(t, {
    ...skill,
    "evals/promptfooconfig.yaml": "prompts: []\n",
    [WORKFLOW]: ci("npx promptfoo eval -c evals/promptfooconfig.yaml"),
  });
  assert.equal(v(pf, "end-to-end-confidence").status, "Pass");
  assert.match(
    v(pf, "end-to-end-confidence").evidence,
    /promptfoo evals\/promptfooconfig\.yaml runs in CI/,
  );
  const dir = audit(t, {
    ...skill,
    "evals/review/cases.jsonl": "{}\n",
    [WORKFLOW]: ci("npm test"),
  });
  assert.deepEqual(
    [
      v(dir, "end-to-end-confidence").status,
      v(dir, "end-to-end-confidence").confidence,
      /evals dir evals/.test(v(dir, "end-to-end-confidence").evidence),
    ],
    ["Partial", "candidate", true],
  );
  assert.match(
    v(dir, "end-to-end-confidence").evidence,
    /Confirm evals holds agent or skill evals, not code or fixtures\.$/,
  );
  const bt = audit(t, {
    ...WEB,
    "src/review.eval.ts": "export default {};\n",
    [WORKFLOW]: ci("npx braintrust eval src"),
  });
  assert.equal(v(bt, "end-to-end-confidence").status, "Pass");
  const dep = audit(t, {
    "pyproject.toml": '[project]\nname = "x"\ndependencies = ["deepeval>=1"]\n',
    "x/__init__.py": "",
    "x/__main__.py": "print(1)\n",
    [WORKFLOW]: ci("deepeval test run tests/"),
  });
  assert.equal(v(dep, "end-to-end-confidence").status, "Pass");
  for (const f of [
    "serverless.yml",
    "wrangler.toml",
    "host.json",
    "vercel.json",
  ]) {
    assert.equal(
      v(
        audit(t, { ...WEB, [f]: "x\n", [WORKFLOW]: ci("npm test") }),
        "end-to-end-confidence",
      ).status,
      "Fail",
      f,
    );
  }
  assert.equal(
    v(
      audit(t, {
        ...WEB,
        "template.yaml":
          "Resources:\n  Fn:\n    Type: AWS::Serverless::Function\n",
        [WORKFLOW]: ci("npm test"),
      }),
      "end-to-end-confidence",
    ).status,
    "Fail",
  );
  assert.equal(
    v(
      audit(t, {
        ...WEB,
        "src/eval/index.js": "module.exports = 1;\n",
        [WORKFLOW]: ci("npm test"),
      }),
      "end-to-end-confidence",
    ).status,
    "N/A",
  );
  assert.equal(
    v(
      audit(t, {
        "go.mod": "module x\n",
        "pkg/eval/eval.go": "package eval\n",
        [WORKFLOW]: ci("go test ./pkg/eval/..."),
      }),
      "end-to-end-confidence",
    ).status,
    "N/A",
  );
  const lint = audit(t, {
    ...skill,
    "evals/cases.jsonl": "{}\n",
    [WORKFLOW]: ci("npm run lint -- --rule no-eval:error"),
  });
  assert.equal(v(lint, "end-to-end-confidence").status, "Partial");
  const evalsRun = v(
    audit(t, {
      ...skill,
      "evals/cases.jsonl": "{}\n",
      [WORKFLOW]: ci("npm run evals"),
    }),
    "end-to-end-confidence",
  );
  assert.deepEqual(
    [evalsRun.status, evalsRun.confidence],
    ["Pass", "candidate"],
  );
  assert.equal(
    v(
      audit(t, {
        ...WEB,
        "src/eval/index.js": "1\n",
        "src/eval/README.md": "# Eval\n",
        [WORKFLOW]: ci("npm test"),
      }),
      "end-to-end-confidence",
    ).status,
    "N/A",
  );
  assert.equal(
    v(
      audit(t, {
        "go.mod": "module x\n",
        "main.go": "package main\n",
        "pkg/eval/eval.go": "package eval\n",
        "pkg/eval/README.md": "# Eval\n",
        [WORKFLOW]: ci("go test ./pkg/eval/..."),
      }),
      "end-to-end-confidence",
    ).status,
    "Fail",
  );
  assert.equal(v(pf, "end-to-end-confidence").confidence, "final");
});

test("end-to-end-confidence: more app shapes are runnable; nothing runnable and skills without evals are candidates", (t) => {
  const status = (files) => {
    const f = audit(t, { ...files, [WORKFLOW]: ci("make test") });
    return [
      v(f, "end-to-end-confidence").status,
      v(f, "end-to-end-confidence").confidence,
    ];
  };
  for (const [name, files] of [
    [
      "flutter",
      { "pubspec.yaml": "name: app\n", "lib/main.dart": "void main() {}\n" },
    ],
    [
      "phoenix",
      {
        "mix.exs": "defmodule App.MixProject do\nend\n",
        "lib/app/application.ex": "defmodule App.Application do\nend\n",
      },
    ],
    [
      "android",
      {
        "build.gradle": "\n",
        "app/src/main/AndroidManifest.xml": "<manifest/>\n",
        "app/src/main/java/x/MainActivity.kt": "class MainActivity\n",
      },
    ],
    [
      "java",
      {
        "pom.xml": "<project/>\n",
        "src/main/java/x/Main.java": "class Main {}\n",
      },
    ],
  ])
    assert.deepEqual(status(files), ["Fail", "candidate"], name);
  assert.deepEqual(
    status({
      "pom.xml": "<project/>\n",
      "src/main/java/x/Main.java": "class Main {}\n",
      Dockerfile: "FROM x\n",
    }),
    ["Fail", "final"],
  );
  const flutter = audit(t, {
    "pubspec.yaml": "name: app\n",
    "lib/main.dart": "void main() {}\n",
    [WORKFLOW]: ci("make test"),
  });
  assert.equal(v(flutter, "hands-on-run-path").status, "Fail");
  for (const [name, files] of [
    [
      "swiftui",
      {
        "Package.swift": "// swift\n",
        "App/MyApp.swift": "@main struct MyApp: App {}\n",
      },
    ],
    [
      "node main",
      {
        "package.json": pkg({ main: "server.js" }),
        "server.js": "require('http').createServer().listen(3000);\n",
      },
    ],
    [
      "java domain class",
      {
        "pom.xml": "<project/>\n",
        "src/main/java/x/Domain.java": "class Domain {}\n",
      },
    ],
    [
      "harness skill",
      {
        "go.mod": "module x\n",
        "lib.go": "package x\n",
        ".claude/skills/release/SKILL.md":
          "---\nname: release\ndescription: x\n---\n",
      },
    ],
  ])
    assert.deepEqual(status(files), ["N/A", "candidate"], name);

  const skill = {
    "skills/review/SKILL.md":
      "---\nname: review\ndescription: x\n---\n# Review\n",
  };
  assert.deepEqual(status(skill), ["Fail", "candidate"]);
  assert.match(
    v(
      audit(t, { ...skill, [WORKFLOW]: ci("make test") }),
      "end-to-end-confidence",
    ).evidence,
    /Confirm no skill evals exist under another name\.$/,
  );
  assert.deepEqual(status({ ...skill, "src/retrievals/cases.md": "# x\n" }), [
    "Fail",
    "candidate",
  ]);
  assert.deepEqual(
    status({ ...skill, "skills/review/evals/case1.md": "# Case 1\n" }),
    ["Partial", "candidate"],
  );
  const py = audit(t, {
    ...skill,
    "tests/skill_evals/test_review.py": "def test(): pass\n",
    [WORKFLOW]: ci("pytest tests/skill_evals"),
  });
  assert.deepEqual(
    [
      v(py, "end-to-end-confidence").status,
      v(py, "end-to-end-confidence").confidence,
    ],
    ["Pass", "candidate"],
  );

  const app = {
    "x/__init__.py": "",
    "x/__main__.py": "print(1)\n",
    [WORKFLOW]: ci("deepeval test run tests/"),
  };
  assert.match(
    v(
      audit(t, { ...app, "requirements.txt": "deepeval==1.0\n" }),
      "end-to-end-confidence",
    ).evidence,
    /^eval framework requirements\.txt:1 runs in CI/,
  );
  assert.match(
    v(
      audit(t, { ...app, "requirements.txt": "requests\ndeepeval==1.0\n" }),
      "end-to-end-confidence",
    ).evidence,
    /^eval framework requirements\.txt:2 runs in CI/,
  );
  assert.equal(
    v(
      audit(t, { ...app, "requirements.txt": "mydeepeval==1.0\ndeepevalx\n" }),
      "end-to-end-confidence",
    ).status,
    "Fail",
  );
});

test("end-to-end-confidence: Flutter, Android, Phoenix and JVM e2e conventions count as suites", (t) => {
  const run = (files, cmd) => {
    const f = audit(t, {
      ...Object.fromEntries(
        Object.entries(files).filter(([, c]) => c !== undefined),
      ),
      [WORKFLOW]: ci(cmd),
    });
    return [
      v(f, "end-to-end-confidence").status,
      v(f, "end-to-end-confidence").confidence,
    ];
  };
  const flutter = {
    "pubspec.yaml":
      "name: app\ndev_dependencies:\n  integration_test:\n    sdk: flutter\n",
    "lib/main.dart": "void main() {}\n",
    "integration_test/app_test.dart": "void main() {}\n",
  };
  assert.deepEqual(run(flutter, "flutter test integration_test"), [
    "Pass",
    "final",
  ]);
  assert.deepEqual(run(flutter, "flutter analyze"), ["Partial", "final"]);
  const android = {
    "settings.gradle": "include ':app'\n",
    "app/src/main/AndroidManifest.xml": "<manifest/>\n",
    "app/build.gradle":
      "dependencies {\n  androidTestImplementation 'androidx.test.espresso:espresso-core:3.5.1'\n}\n",
    "app/src/androidTest/java/x/MainTest.kt": "class MainTest\n",
  };
  assert.deepEqual(run(android, "./gradlew connectedAndroidTest"), [
    "Pass",
    "final",
  ]);
  assert.deepEqual(run(android, "./gradlew lint"), ["Partial", "final"]);
  const phoenix = {
    "mix.exs": 'defp deps do\n  [{:wallaby, "~> 0.30", only: :test}]\nend\n',
    "lib/app/application.ex": "x\n",
    "test/features/home_test.exs": "x\n",
  };
  assert.deepEqual(run(phoenix, "mix test"), ["Pass", "final"]);
  const main = { "src/main/java/x/Main.java": "class Main {}\n" };
  const unit = { "src/test/java/x/MainTest.java": "class MainTest {}\n" };
  assert.deepEqual(
    run(
      {
        ...main,
        ...unit,
        "pom.xml": "<artifactId>selenium-java</artifactId>\n",
      },
      "mvn test",
    ),
    ["Pass", "candidate"],
  );
  assert.deepEqual(
    run(
      { ...main, "pom.xml": "<groupId>com.microsoft.playwright</groupId>\n" },
      "mvn test",
    ),
    ["Pass", "candidate"],
  );
  assert.deepEqual(
    run({ ...phoenix, "test/features/home_test.exs": undefined }, "mix test"),
    ["Pass", "candidate"],
  );
  assert.deepEqual(
    run(
      {
        ...main,
        "pom.xml": "<artifactId>selenium-java</artifactId>\n",
        "src/test/java/x/CheckoutE2ETest.java": "x\n",
      },
      "mvn test",
    ),
    ["Pass", "final"],
  );
  assert.deepEqual(
    run(
      {
        ...main,
        "pom.xml": "<groupId>com.microsoft.playwright</groupId>\n",
        "src/test/java/x/LoginIT.java": "x\n",
      },
      "mvn test",
    ),
    ["Pass", "final"],
  );
  assert.match(
    v(
      audit(t, {
        ...main,
        "pom.xml": "<groupId>com.microsoft.playwright</groupId>\n",
        [WORKFLOW]: ci("mvn test"),
      }),
      "end-to-end-confidence",
    ).evidence,
    /No e2e test file found: confirm the suite exists and CI runs it\.$/,
  );
  assert.deepEqual(
    run(
      {
        ...main,
        "pom.xml": "<project/>\n",
        "src/test/java/x/E2ETest.java": "class E2ETest {}\n",
      },
      "mvn test",
    ),
    ["Pass", "final"],
  );
  for (const [name, files] of [
    [
      "E2EHelper class",
      {
        ...main,
        "pom.xml": "<project/>\n",
        "src/test/java/x/E2EHelper.java": "class E2EHelper {}\n",
      },
    ],
    [
      "selenium-javascript",
      { ...main, "pom.xml": "<artifactId>selenium-javascript</artifactId>\n" },
    ],
    [
      "espresso-idling-resource",
      {
        ...android,
        "app/src/androidTest/java/x/MainTest.kt": undefined,
        "app/build.gradle":
          "dependencies {\n  implementation 'androidx.test.espresso:espresso-idling-resource:3.5.1'\n}\n",
      },
    ],
    [
      "wallaby_helpers",
      {
        ...phoenix,
        "mix.exs": 'defp deps do\n  [{:wallaby_helpers, "~> 0.1"}]\nend\n',
      },
    ],
  ])
    assert.deepEqual(run(files, "make test"), ["Fail", "candidate"], name);
});

test("end-to-end-confidence: e2e dirs, testcontainers, Failsafe ITs and pytest markers count as suites", (t) => {
  const dir = audit(t, {
    ...WEB,
    "tests/integration/api.test.js": "test('api', () => {});\n",
    [WORKFLOW]: ci("npx jest tests/integration"),
  });
  assert.equal(v(dir, "end-to-end-confidence").status, "Pass");
  assert.match(
    v(dir, "end-to-end-confidence").evidence,
    /tests\/integration\//,
  );

  const tc = audit(t, {
    ...WEB,
    "package.json": pkg({
      scripts: { test: "jest" },
      devDependencies: { testcontainers: "10" },
    }),
    [WORKFLOW]: ci("npm test"),
  });
  assert.deepEqual(
    [
      v(tc, "end-to-end-confidence").status,
      v(tc, "end-to-end-confidence").confidence,
    ],
    ["Pass", "candidate"],
  );
  assert.match(
    v(tc, "end-to-end-confidence").evidence,
    /testcontainers package\.json:\d/,
  );
  const tcFile = audit(t, {
    ...WEB,
    "package.json": pkg({
      scripts: { test: "jest" },
      devDependencies: { testcontainers: "10" },
    }),
    "tests/integration/db.test.js": "x\n",
    [WORKFLOW]: ci("npm test"),
  });
  assert.deepEqual(
    [
      v(tcFile, "end-to-end-confidence").status,
      v(tcFile, "end-to-end-confidence").confidence,
    ],
    ["Pass", "final"],
  );

  const it = audit(t, {
    "pom.xml": "<project><artifactId>x</artifactId></project>\n",
    "src/main/java/x/App.java": "class App {}\n",
    "src/test/java/x/AppIT.java": "class AppIT {}\n",
    [WORKFLOW]: ci("./mvnw -B verify"),
  });
  assert.equal(v(it, "end-to-end-confidence").status, "Pass");
  assert.match(v(it, "end-to-end-confidence").evidence, /failsafe/);

  const marker = audit(t, {
    "pyproject.toml":
      '[project]\nname = "x"\n\n[tool.pytest.ini_options]\nmarkers = [\n  "integration: hits the database",\n]\n',
    "src/x.py": "x = 1\n",
    [WORKFLOW]: ci('pytest -m "not integration"'),
  });
  assert.equal(
    marker["tight-loops"].apps[0].e2e.suites[0].path,
    "pyproject.toml:6",
  );
  assert.equal(v(marker, "end-to-end-confidence").status, "Partial");
  const markerFiles = {
    "pyproject.toml":
      '[project]\nname = "x"\n\n[tool.pytest.ini_options]\nmarkers = ["integration: db"]\n',
    "src/x.py": "x = 1\n",
  };
  assert.equal(
    v(
      audit(t, { ...markerFiles, [WORKFLOW]: ci("pytest -m unit") }),
      "end-to-end-confidence",
    ).status,
    "Partial",
  );
  assert.equal(
    v(
      audit(t, {
        ...markerFiles,
        [WORKFLOW]: ci('pytest -m "integration and not slow"'),
      }),
      "end-to-end-confidence",
    ).status,
    "Pass",
  );
  assert.equal(
    v(
      audit(t, { ...markerFiles, [WORKFLOW]: ci("pytest") }),
      "end-to-end-confidence",
    ).status,
    "Pass",
  );
});

test("coverage-floor: an enforced threshold of 75%+ passes and the lowest is reported with file:line", (t) => {
  const run = (lines, branches) =>
    v(
      audit(t, {
        ...WEB,
        "jest.config.js": `module.exports = {\n  coverageThreshold: {\n    global: { lines: ${lines}, branches: ${branches} },\n  },\n};\n`,
        [WORKFLOW]: ci("npx jest --coverage"),
      }),
      "coverage-floor",
    );
  let r = run(89, 75);
  assert.equal(r.status, "Pass");
  assert.equal(
    r.evidence,
    "jest coverageThreshold.global.branches: 75 (jest.config.js:3); CI runs it (.github/workflows/ci.yml).",
  );
  r = run(89, 74);
  assert.equal(r.status, "Partial");
  assert.match(r.evidence, /branches: 74 \(jest\.config\.js:3\): below 75%/);
  assert.equal(r.remediation, "Raise the coverage floor to at least 75%.");
});

test("coverage-floor: below 75%, not run in CI, or collected with no threshold is Partial; nothing Fails", (t) => {
  const cfg =
    "module.exports = { coverageThreshold: { global: { lines: 30 } } };\n";
  const low = audit(t, {
    ...WEB,
    "jest.config.js": cfg,
    [WORKFLOW]: ci("npx jest --coverage"),
  });
  assert.equal(v(low, "coverage-floor").status, "Partial");
  assert.match(v(low, "coverage-floor").evidence, /below 75%/);
  const noCi = audit(t, {
    ...WEB,
    "jest.config.js": cfg.replace("30", "80"),
    [WORKFLOW]: ci("npx jest"),
  });
  assert.equal(v(noCi, "coverage-floor").status, "Partial");
  assert.match(v(noCi, "coverage-floor").evidence, /no CI step runs jest/);
  const collected = audit(t, { ...WEB, [WORKFLOW]: ci("npx jest --coverage") });
  assert.equal(v(collected, "coverage-floor").status, "Partial");
  assert.match(v(collected, "coverage-floor").evidence, /no threshold/);
  assert.equal(
    v(audit(t, { ...WEB, [WORKFLOW]: ci("npx jest") }), "coverage-floor")
      .status,
    "Fail",
  );
});

test("coverage-floor: a repo-level Codecov target applies, and CI flags count for the matching ecosystem only", (t) => {
  const f = audit(t, {
    ...WEB,
    "codecov.yml":
      "coverage:\n  status:\n    project:\n      default:\n        target: 75%\n",
    [WORKFLOW]: ci(
      "npx jest --coverage",
      "pytest --cov-fail-under=20",
      "uses: codecov/codecov-action@v4",
    ),
  });
  const tools = f["tight-loops"].apps[0].coverage.thresholds.map((x) => x.tool);
  assert.deepEqual(tools, ["codecov"]);
  assert.equal(v(f, "coverage-floor").status, "Pass");
});

test("coverage-floor: Codecov auto or patch targets alone are Partial; a numeric project floor decides", (t) => {
  const run = (yml) =>
    audit(t, {
      ...WEB,
      "codecov.yml": yml,
      [WORKFLOW]: ci("npx jest --coverage", "uses: codecov/codecov-action@v4"),
    });
  const auto = run(
    "coverage:\n  status:\n    project:\n      default:\n        target: auto\n",
  );
  assert.equal(v(auto, "coverage-floor").status, "Partial");
  assert.match(
    v(auto, "coverage-floor").evidence,
    /codecov project\.target: auto .*: a ratchet, not a floor; CI runs it/,
  );
  assert.match(
    v(auto, "coverage-floor").remediation,
    /fixed overall coverage floor of at least 75%/,
  );
  const both = run(
    "coverage:\n  status:\n    project:\n      default:\n        target: auto\n    patch:\n      default:\n        target: 80%\n",
  );
  assert.equal(v(both, "coverage-floor").status, "Partial");
  assert.match(
    v(both, "coverage-floor").evidence,
    /project\.target: auto .*a ratchet, not a floor/,
  );
  const patchOnly = run(
    "coverage:\n  status:\n    patch:\n      default:\n        target: 90%\n",
  );
  assert.equal(v(patchOnly, "coverage-floor").status, "Partial");
  assert.match(
    v(patchOnly, "coverage-floor").evidence,
    /patch\.target: 90 .*covers changed lines, not the whole codebase/,
  );
  const project = run(
    "coverage:\n  status:\n    project:\n      default:\n        target: 80%\n    patch:\n      default:\n        target: auto\n",
  );
  assert.equal(v(project, "coverage-floor").status, "Pass");
});

test("coverage-floor: a multi-line addopts threshold is enforced by a plain pytest run in CI", (t) => {
  const f = audit(t, {
    "pyproject.toml": '[project]\nname = "x"\n',
    "src/x.py": "x = 1\n",
    "pytest.ini":
      "[pytest]\naddopts =\n    --cov=src\n    --cov-fail-under=80\n",
    [WORKFLOW]: ci("pytest"),
  });
  assert.equal(v(f, "coverage-floor").status, "Pass");
  assert.match(
    v(f, "coverage-floor").evidence,
    /pytest-cov fail-under: 80 \(pytest\.ini:4\); CI runs it/,
  );
});

test("hands-on-run-path: a library with no entry point is N/A", (t) => {
  const f = audit(t, {
    "package.json": pkg({ main: "index.js" }),
    "index.js": "module.exports = 1;\n",
  });
  assert.equal(v(f, "hands-on-run-path").status, "N/A");
  assert.equal(v(f, "hands-on-run-path").confidence, "candidate");
});

test("hands-on-run-path: an entry point with no documented start command Fails", (t) => {
  const f = audit(t, {
    ...WEB,
    Dockerfile: "FROM node:20\n",
    "README.md": "# App\n",
  });
  assert.equal(v(f, "hands-on-run-path").status, "Fail");
  assert.match(v(f, "hands-on-run-path").evidence, /Dockerfile/);
});

test("hands-on-run-path: start only is Partial; install, start and an interaction Pass, with or without a login step", (t) => {
  const app = {
    ...WEB,
    "package.json": pkg({ scripts: { start: "node src/app.js" } }),
    "db/seeds.rb": "",
  };
  const partial = audit(t, {
    ...app,
    "README.md": "# App\n\n```bash\nnpm install\nnpm start\n```\n",
  });
  assert.equal(v(partial, "hands-on-run-path").status, "Partial");
  assert.match(
    v(partial, "hands-on-run-path").evidence,
    /^start README\.md:5 `npm start`; install README\.md:4; login isn't scored \(only an app with auth needs one\); no interaction step\./,
  );
  const full = audit(t, {
    ...app,
    "README.md":
      "# App\n\n```bash\nnpm install\nnpm start\n```\n\nLog in as the seeded test user `demo@example.com`, then open http://localhost:3000/orders.\n",
  });
  assert.equal(v(full, "hands-on-run-path").status, "Pass");
  assert.match(v(full, "hands-on-run-path").evidence, /login README\.md:8\.$/);
  const noAuth = audit(t, {
    ...app,
    "README.md":
      "# App\n\n```bash\nnpm install\nnpm start\n```\n\nThen open http://localhost:3000/orders.\n",
  });
  assert.equal(v(noAuth, "hands-on-run-path").status, "Pass");
  assert.match(
    v(noAuth, "hands-on-run-path").evidence,
    /login isn't scored \(only an app with auth needs one\)\.$/,
  );
  assert.deepEqual(full["tight-loops"].apps[0].run.seed_data, ["db/seeds.rb"]);
});

test("hands-on-run-path: a CLI's documented command and its output are the interaction", (t) => {
  const py = {
    "pyproject.toml":
      '[project]\nname = "mytool"\n\n[project.scripts]\nmytool = "mytool.cli:main"\n',
    "mytool/__init__.py": "x = 1\n",
    "mytool/cli.py": "def main():\n    print(1)\n",
  };
  const usage =
    "## Install\n\n```bash\npip install -e .\n```\n\n## Usage\n\n```console\n$ mytool --version\nmytool 1.0\n```\n";
  const f = audit(t, { ...py, "README.md": `# mytool\n\n${usage}` });
  assert.equal(f["tight-loops"].apps[0].run.cli, true);
  assert.equal(v(f, "hands-on-run-path").status, "Pass");
  assert.match(
    v(f, "hands-on-run-path").evidence,
    /^start README\.md:12 `mytool --version`; install README\.md:6; interaction README\.md:12 \(command and its output\)/,
  );
  assert.deepEqual(
    f["tight-loops"].apps[0].run.start_commands.map((c) => c.command),
    ["mytool --version"],
  );
  const bare = audit(t, {
    ...py,
    "README.md":
      "# mytool\n\n```bash\npip install -e .\nmytool --version\n```\n",
  });
  assert.equal(v(bare, "hands-on-run-path").status, "Partial");
  assert.match(
    v(bare, "hands-on-run-path").remediation,
    /a command an agent can run, with its expected output/,
  );
  const node = audit(t, {
    "package.json": pkg({ name: "@acme/greet", bin: { greet: "cli.js" } }),
    "cli.js": "console.log('hi');\n",
    "README.md":
      "# greet\n\n```bash\nnpm install\ngreet --name Ada\n```\n\n```text\nHello, Ada\n```\n",
  });
  assert.equal(v(node, "hands-on-run-path").status, "Pass");
  assert.match(
    v(node, "hands-on-run-path").evidence,
    /interaction README\.md:5 \(command and its output\)/,
  );
  const server = audit(t, {
    "package.json": pkg({
      name: "srv",
      bin: { srv: "cli.js" },
      dependencies: { express: "^4" },
    }),
    "cli.js": "1\n",
    "README.md":
      "# srv\n\n```bash\nnpm install\nsrv --port 3000\n```\n\n```text\nlistening\n```\n",
  });
  assert.equal(server["tight-loops"].apps[0].run.cli, false);
  assert.equal(v(server, "hands-on-run-path").status, "Partial");
  const prose = audit(t, {
    ...py,
    "README.md": "# mytool\n\nInstall `mytool` with pip.\n",
  });
  assert.deepEqual(prose["tight-loops"].apps[0].run.start_commands, []);
});

test("hands-on-run-path: Cargo [[bin]] and setup.cfg console_scripts name commands too", (t) => {
  const rust = audit(t, {
    "Cargo.toml":
      '[package]\nname = "ripgrep"\n\n[[bin]]\nname = "rg"\npath = "crates/core/main.rs"\n',
    "crates/core/main.rs": "fn main() {}\n",
    "README.md":
      "# rg\n\n```bash\ncargo install ripgrep\n```\n\n```\n$ rg foo\nsrc/a.rs:1:foo\n```\n",
  });
  assert.deepEqual(
    rust["tight-loops"].apps[0].run.start_commands.map((c) => c.command),
    ["rg foo"],
  );
  assert.equal(v(rust, "hands-on-run-path").status, "Pass");
  const cfg = audit(t, {
    "setup.cfg":
      "[metadata]\nname = httpie\n\n[options.entry_points]\nconsole_scripts =\n    http = httpie.__main__:main\n    https = httpie.__main__:main_https\n",
    "httpie/__main__.py": "def main():\n    pass\n",
    "README.md":
      "# HTTPie\n\n```bash\npip install httpie\n```\n\n```bash\n$ http pie.dev/get\nHTTP/1.1 200 OK\n```\n",
  });
  assert.deepEqual(
    cfg["tight-loops"].apps[0].run.start_commands.map((c) => c.command),
    ["http pie.dev/get"],
  );
  assert.equal(v(cfg, "hands-on-run-path").status, "Pass");
});

test("hands-on-run-path: a binary run by path, cargo-fuzz bins and <PLACEHOLDER> lines", (t) => {
  const rg = audit(t, {
    "Cargo.toml":
      '[package]\nname = "ripgrep"\n\n[[bin]]\nname = "rg"\npath = "crates/core/main.rs"\n',
    "crates/core/main.rs": "fn main() {}\n",
    "fuzz/Cargo.toml":
      '[package]\nname = "rg-fuzz"\n\n[package.metadata]\ncargo-fuzz = true\n\n[[bin]]\nname = "fuzz_glob"\npath = "fuzz_targets/glob.rs"\n',
    "fuzz/fuzz_targets/glob.rs": "fn main() {}\n",
    "README.md":
      "# rg\n\n### Installation\n\n```\n$ cargo install ripgrep\n```\n\n### Building\n\n```\n$ git clone https://github.com/BurntSushi/ripgrep\n$ cd ripgrep\n$ cargo build --release\n$ ./target/release/rg --version\n0.1.3\n```\n\nFor SIMD:\n\n```\n$ cargo build --release --features simd\n```\n",
  });
  assert.deepEqual(
    rg.foundations.run_path.best.steps.map((s) => s.command),
    [
      "cargo install ripgrep",
      "cargo build --release",
      "./target/release/rg --version",
    ],
  );
  assert.equal(v(rg, "clone-to-running").status, "Pass");
  const fuzz = rg["tight-loops"].apps.find((a) => a.dir === "fuzz");
  assert.deepEqual(fuzz ? [fuzz.run.cli, fuzz.run.entry_points] : [false, []], [
    false,
    [],
  ]);
  assert.match(
    v(rg, "hands-on-run-path").evidence,
    /start README\.md:15 `\.\/target\/release\/rg --version`; install README\.md:6; interaction README\.md:15 \(command and its output\)/,
  );
  const tpl = audit(t, {
    "setup.cfg":
      "[options.entry_points]\nconsole_scripts =\n    http = httpie.__main__:main\n",
    "httpie/__main__.py": "def main():\n    pass\n",
    "README.md":
      "# HTTPie\n\n```bash\n$ http --debug <COMPLETE ARGUMENT LIST THAT TRIGGERS THE ERROR>\n<COMPLETE OUTPUT>\n```\n",
  });
  assert.deepEqual(tpl["tight-loops"].apps[0].run.start_commands, []);
  assert.deepEqual(tpl["tight-loops"].apps[0].run.output_docs, []);
  const which = audit(t, {
    "setup.cfg":
      "[options.entry_points]\nconsole_scripts =\n    http = httpie.__main__:main\n",
    "httpie/__main__.py": "def main():\n    pass\n",
    "README.md":
      "# HTTPie\n\n```bash\n(httpie) ~/Code/httpie $ which http\n/Users/<user>/Code/httpie/venv/bin/http\n(httpie) ~/Code/httpie $ http --version\n3.2.4\n```\n",
  });
  assert.deepEqual(
    which["tight-loops"].apps[0].run.start_commands.map((c) => c.command),
    ["http --version"],
  );
  assert.deepEqual(which["tight-loops"].apps[0].run.output_docs, [
    "README.md:6",
  ]);
  const venv = audit(t, {
    "pyproject.toml":
      '[project]\nname = "mytool"\n\n[project.scripts]\nmytool = "mytool.cli:main"\n',
    "mytool/__init__.py": "x = 1\n",
    "README.md":
      "# mytool\n\n## Getting started\n\n```console\n(venv) ~/code/t $ pip install -e .\n(venv) ~/code/t $ mytool hello\nHello\n```\n",
  });
  assert.deepEqual(
    venv.foundations.run_path.best.steps.map((s) => s.command),
    ["pip install -e .", "mytool hello"],
  );
  assert.equal(v(venv, "hands-on-run-path").status, "Pass");
  assert.match(v(venv, "hands-on-run-path").evidence, /install README\.md:6/);
});

test("hands-on-run-path: a root docker compose up reaches every app when the root is not an app", (t) => {
  const f = audit(t, {
    "compose.yaml": "services:\n  api:\n    build: api\n",
    "README.md": "# Stack\n\n```bash\ndocker compose up\n```\n",
    "api/package.json": pkg({
      name: "api",
      scripts: { start: "node index.js" },
    }),
    "api/index.js": "module.exports = 1;\n",
    "web/package.json": pkg({ name: "web", scripts: { dev: "vite" } }),
    "web/main.js": "export default 1;\n",
  });
  assert.deepEqual(
    f["tight-loops"].apps.map((a) => a.run.start_commands[0]?.command),
    ["docker compose up", "docker compose up"],
  );
  assert.equal(v(f, "hands-on-run-path").status, "Partial");
  assert.match(
    v(f, "hands-on-run-path").evidence,
    /^0\/2 apps pass; api: start README\.md:4 `docker compose up`/,
  );
});

test("hands-on-run-path: an unprompted start in a block with prompts, and a command fence that isn't output", (t) => {
  const web = audit(t, {
    "pyproject.toml": '[project]\nname = "x"\ndependencies = ["fastapi"]\n',
    "app.py": "app = 1\n",
    "README.md":
      '# App\n\n```bash\nuvicorn app:app --reload\n$ curl http://localhost:8000/\n{"ok": true}\n```\n',
  });
  assert.deepEqual(
    web["tight-loops"].apps[0].run.start_commands.map((c) => c.command),
    ["uvicorn app:app --reload"],
  );
  const py = {
    "pyproject.toml":
      '[project]\nname = "mytool"\n\n[project.scripts]\nmytool = "mytool.cli:main"\n',
    "mytool/__init__.py": "x = 1\n",
    "mytool/cli.py": "def main():\n    print(1)\n",
  };
  for (const second of ["```console\n$ mytool b\n```", "```\nmytool b\n```"]) {
    const f = audit(t, {
      ...py,
      "README.md": `# mytool\n\n\`\`\`bash\npip install -e .\nmytool a\n\`\`\`\n\n${second}\n`,
    });
    assert.equal(v(f, "hands-on-run-path").status, "Partial", second);
  }
  const version = audit(t, {
    ...py,
    "README.md":
      "# mytool\n\n```bash\npip install -e .\nmytool --version\n```\n\n```text\nmytool 1.0\n```\n",
  });
  assert.equal(v(version, "hands-on-run-path").status, "Pass");
});

test("hands-on-run-path: framework run commands count as start commands", (t) => {
  const django = audit(t, {
    "pyproject.toml": '[project]\nname = "x"\n',
    "manage.py": "import sys\n",
    "README.md":
      "# App\n\n```bash\npip install -e .\npython manage.py runserver\n```\n\nThen open http://localhost:8000/.\n",
  });
  assert.equal(v(django, "hands-on-run-path").status, "Pass");
  assert.match(
    v(django, "hands-on-run-path").evidence,
    /^start README\.md:5 `python manage\.py runserver`/,
  );
  const laravel = audit(t, {
    "composer.json": "{}\n",
    artisan: "#!/usr/bin/env php\n",
    "app/Http/Kernel.php": "<?php\n",
    "README.md":
      "# App\n\nRun `composer install`, then `cd . && php artisan serve` and open http://localhost:8000.\n",
  });
  assert.match(
    v(laravel, "hands-on-run-path").evidence,
    /^start README\.md:3 `php artisan serve`/,
  );
});

test("pre-commit-lint: lint suppressions at 1+ per 1,000 source lines turn Pass into Partial", (t) => {
  const files = {
    "package.json": pkg({}),
    ".pre-commit-config.yaml":
      "repos:\n  - repo: local\n    hooks:\n      - id: eslint\n        entry: eslint\n        language: system\n",
    "src/a.js": "const a = 1;\n".repeat(100),
    "src/b.js":
      "// eslint-disable-next-line no-console\nconsole.log(1);\nconst x = 1; // noqa\n",
  };
  const f = audit(t, files);
  const s = f.guardrails.lint_suppressions;
  assert.equal(s.count, 1);
  assert.equal(s.source_lines, 103);
  assert.equal(s.per_kloc, 9.71);
  assert.deepEqual(s.samples, ["src/b.js:1"]);
  assert.equal(v(f, "pre-commit-lint").status, "Partial");
  assert.match(
    v(f, "pre-commit-lint").evidence,
    /lint_suppressions: 9\.71 per 1k lines/,
  );

  const clean = audit(
    t,
    { ...files, "src/b.js": "console.log(1);\n" },
    "tight-loops",
  );
  assert.equal(clean.guardrails.lint_suppressions.count, 0);
  assert.equal(v(clean, "pre-commit-lint").status, "Pass");
});

const SLN_APP = "src/Acme.Api";
const dotnetRepo = ({
  test = "src/Acme.Api.Tests/Acme.Api.Tests.csproj",
  csproj,
  extra = {},
} = {}) => ({
  "Acme.sln": [
    "Microsoft Visual Studio Solution File, Format Version 12.00",
    `Project("{9A19103F-16F7-4668-BE54-9A1E7A4F7556}") = "Acme.Api", "${SLN_APP.replace("/", "\\")}\\Acme.Api.csproj", "{11111111-1111-1111-1111-111111111111}"`,
    "EndProject",
    `Project("{9A19103F-16F7-4668-BE54-9A1E7A4F7556}") = "Tests", "${test.replaceAll("/", "\\")}", "{22222222-2222-2222-2222-222222222222}"`,
    "EndProject",
    "",
  ].join("\n"),
  [`${SLN_APP}/Acme.Api.csproj`]:
    '<Project Sdk="Microsoft.NET.Sdk.Web">\n  <PropertyGroup>\n    <TargetFramework>net8.0</TargetFramework>\n  </PropertyGroup>\n</Project>\n',
  [`${SLN_APP}/Program.cs`]:
    'var app = WebApplication.CreateBuilder(args).Build();\napp.MapGet("/", () => "hi");\napp.Run();\n',
  [test]:
    csproj ??
    [
      '<Project Sdk="Microsoft.NET.Sdk">',
      "  <PropertyGroup>",
      "    <TargetFramework>net8.0</TargetFramework>",
      "    <CollectCoverage>true</CollectCoverage>",
      "    <Threshold>80</Threshold>",
      "  </PropertyGroup>",
      "  <ItemGroup>",
      '    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.10.0" />',
      '    <PackageReference Include="xunit" Version="2.8.0" />',
      '    <PackageReference Include="coverlet.msbuild" Version="6.0.2" />',
      "  </ItemGroup>",
      "  <ItemGroup>",
      `    <ProjectReference Include="${posixRelative(test, `${SLN_APP}/Acme.Api.csproj`).replaceAll("/", "\\")}" />`,
      "  </ItemGroup>",
      "</Project>",
      "",
    ].join("\n"),
  [`${test.slice(0, test.lastIndexOf("/"))}/ApiTests.cs`]:
    "using Xunit;\npublic class ApiTests {\n  [Fact]\n  public void Works() { Assert.True(true); }\n}\n",
  "README.md":
    "# Acme\n\nInstall: `dotnet restore`\n\nTest: `dotnet test`, or one class: `dotnet test --filter ApiTests`\n\nStart: `dotnet run --project src/Acme.Api`, then open http://localhost:5000\n",
  [WORKFLOW]: ci("dotnet build", "dotnet test"),
  ...extra,
});
function posixRelative(from, to) {
  const a = from.split("/").slice(0, -1);
  const b = to.split("/");
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/");
}
const PER_APP = [
  "strict-types",
  "one-command-tests",
  "headless-dev-loop",
  "end-to-end-confidence",
  "coverage-floor",
  "hands-on-run-path",
];
const outcomes = (facts) =>
  Object.fromEntries(PER_APP.map((id) => [id, v(facts, id).status]));

test(".NET test projects aren't apps: their tests, coverage and e2e setup count for the app they test", (t) => {
  const facts = audit(t, dotnetRepo());
  assert.deepEqual(
    facts["tight-loops"].apps.map((a) => a.dir),
    [SLN_APP],
  );
  const app = facts["tight-loops"].apps[0];
  assert.equal(app.tests.test_files, 1);
  assert.deepEqual(
    app.coverage.thresholds.map((x) => [x.tool, x.value, x.source]),
    [["coverlet", 80, "src/Acme.Api.Tests/Acme.Api.Tests.csproj:5"]],
  );
  assert.deepEqual(outcomes(facts), {
    "strict-types": "Pass",
    "one-command-tests": "Pass",
    "headless-dev-loop": "Pass",
    "end-to-end-confidence": "Fail",
    "coverage-floor": "Pass",
    "hands-on-run-path": "Pass",
  });
  for (const id of PER_APP)
    assert.doesNotMatch(
      v(facts, id).evidence,
      /apps pass|Acme\.Api\.Tests:/,
      id,
    );
  assert.match(
    v(facts, "one-command-tests").evidence,
    /^src\/Acme\.Api: 1 test files; README\.md:5 `dotnet test --filter ApiTests` runs tests/,
  );
  assert.match(
    v(facts, "coverage-floor").evidence,
    /^src\/Acme\.Api: coverlet Threshold: 80 \(src\/Acme\.Api\.Tests\/Acme\.Api\.Tests\.csproj:5\)/,
  );
  const TEST = "src/Acme.Api.Tests/Acme.Api.Tests.csproj";
  const withTc = dotnetRepo()[TEST].replace(
    "  </ItemGroup>",
    '    <PackageReference Include="Testcontainers.PostgreSql" Version="3.9.0" />\n  </ItemGroup>',
  );
  const tc = audit(
    t,
    dotnetRepo({
      csproj: withTc,
      extra: {
        "src/Acme.Api.Tests/Fixture.cs":
          "using Testcontainers.PostgreSql;\npublic class Db { }\n",
      },
    }),
  );
  assert.deepEqual(
    tc["tight-loops"].apps.map((a) => a.dir),
    [SLN_APP],
  );
  assert.deepEqual(
    tc["tight-loops"].apps[0].e2e.suites.map((x) => [x.kind, x.path]),
    [["testcontainers", `${TEST}:11`]],
  );
  assert.deepEqual(
    [
      v(tc, "end-to-end-confidence").status,
      v(tc, "end-to-end-confidence").confidence,
    ],
    ["Pass", "candidate"],
  );
  assert.match(
    v(tc, "end-to-end-confidence").evidence,
    /^src\/Acme\.Api: testcontainers src\/Acme\.Api\.Tests\/Acme\.Api\.Tests\.csproj:11 runs in CI/,
  );
  assert.deepEqual(
    [v(tc, "headless-dev-loop").status, v(tc, "headless-dev-loop").confidence],
    ["Partial", "candidate"],
  );
  assert.match(
    v(tc, "headless-dev-loop").evidence,
    /^src\/Acme\.Api: .*needs Docker \(testcontainers in the tests, src\/Acme\.Api\.Tests\/Fixture\.cs:1\)/,
  );
});

test(".NET test projects are found by name, IsTestProject or a test framework, and a test project under tests/ counts for its app too", (t) => {
  const plain = (props = "", refs = "") =>
    `<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>${props}</PropertyGroup>\n  <ItemGroup>${refs}\n    <ProjectReference Include="..\\Acme.Api\\Acme.Api.csproj" />\n  </ItemGroup>\n</Project>\n`;
  for (const [test, csproj] of [
    ["src/Acme.Api.UnitTests/Acme.Api.UnitTests.csproj", plain()],
    ["src/Acme.Api.IntegrationTests/Acme.Api.IntegrationTests.csproj", plain()],
    ["src/Acme.Api.Test/Acme.Api.Test.csproj", plain()],
    [
      "src/Acme.Api.Specs/Acme.Api.Specs.csproj",
      plain("<IsTestProject>true</IsTestProject>"),
    ],
    [
      "src/Acme.Api.Checks/Acme.Api.Checks.csproj",
      plain("", '\n    <PackageReference Include="NUnit" Version="4.1.0" />'),
    ],
    [
      "src/Acme.Api.Checks/Acme.Api.Checks.csproj",
      plain(
        "",
        '\n    <PackageReference Version="3.4.3" Include="MSTest.TestFramework" />',
      ),
    ],
    [
      "src/Acme.Api.Checks/Acme.Api.Checks.csproj",
      '<Project Sdk="MSTest.Sdk/3.6.4">\n  <ItemGroup>\n    <ProjectReference Include="..\\Acme.Api\\Acme.Api.csproj" />\n  </ItemGroup>\n</Project>\n',
    ],
    ["tests/Acme.Api.Tests/Acme.Api.Tests.csproj", plain()],
  ]) {
    const facts = audit(t, dotnetRepo({ test, csproj }));
    assert.deepEqual(
      facts["tight-loops"].apps.map((a) => a.dir),
      [SLN_APP],
      test,
    );
    assert.equal(facts["tight-loops"].apps[0].tests.test_files, 1, test);
    assert.equal(v(facts, "one-command-tests").status, "Pass", test);
  }
  for (const [test, csproj] of [
    [
      "src/Acme.Worker/Acme.Worker.csproj",
      plain(
        "<!-- <IsTestProject>true</IsTestProject> -->",
        '\n    <!-- <PackageReference Include="xunit" /> -->',
      ),
    ],
    [
      "src/Acme.Worker/Acme.Worker.csproj",
      plain(
        "<!-- <!-- --> -->",
        '\n    <!-- unclosed <PackageReference Include="xunit" />',
      ),
    ],
    [
      "src/Acme.Api.Tests/Acme.Api.Tests.csproj",
      plain("<IsTestProject>false</IsTestProject>"),
    ],
  ]) {
    const facts = audit(t, dotnetRepo({ test, csproj }));
    const dir = test.slice(0, test.lastIndexOf("/"));
    assert.deepEqual(
      facts["tight-loops"].apps.map((a) => a.dir).sort(),
      [SLN_APP, dir].sort(),
      test,
    );
    assert.match(
      v(facts, "one-command-tests").evidence,
      /^1\/2 apps pass; src\/Acme\.Api: No test files\./,
      test,
    );
  }
});

test("a .NET test project goes to the app its name or references point at, or to no app", (t) => {
  const two = {
    "src/Acme.Worker/Acme.Worker.csproj":
      '<Project Sdk="Microsoft.NET.Sdk.Worker">\n</Project>\n',
    "src/Acme.Worker/Program.cs":
      "Host.CreateDefaultBuilder(args).Build().Run();\n",
  };
  const csproj = (refs) =>
    `<Project Sdk="Microsoft.NET.Sdk">\n  <ItemGroup>\n    <PackageReference Include="xunit" Version="2.8.0" />${refs.map((r) => `\n    <ProjectReference Include="${r}" />`).join("")}\n  </ItemGroup>\n</Project>\n`;
  const testsOf = (facts) =>
    Object.fromEntries(
      facts["tight-loops"].apps.map((a) => [a.dir, a.tests.test_files]),
    );
  const both = audit(
    t,
    dotnetRepo({
      csproj: csproj([
        "..\\Acme.Worker\\Acme.Worker.csproj",
        "..\\Acme.Api\\Acme.Api.csproj",
      ]),
      extra: two,
    }),
  );
  assert.deepEqual(testsOf(both), { [SLN_APP]: 1, "src/Acme.Worker": 0 });
  const ref = audit(
    t,
    dotnetRepo({
      csproj: csproj(["../Acme.Worker/Acme.Worker.csproj"]),
      extra: two,
    }),
  );
  assert.deepEqual(testsOf(ref), { [SLN_APP]: 0, "src/Acme.Worker": 1 });
  const named = audit(
    t,
    dotnetRepo({
      csproj: csproj([
        "..\\..\\..\\Other\\Other.csproj",
        "$(RepoRoot)src\\Acme.Worker\\Acme.Worker.csproj",
      ]),
      extra: two,
    }),
  );
  assert.deepEqual(testsOf(named), { [SLN_APP]: 1, "src/Acme.Worker": 0 });
  const none = audit(
    t,
    dotnetRepo({
      test: "src/Contoso.Tests/Contoso.Tests.csproj",
      csproj: csproj([]),
      extra: two,
    }),
  );
  assert.deepEqual(testsOf(none), { [SLN_APP]: 0, "src/Acme.Worker": 0 });
  for (const test of [
    "samples/Acme.Api.Tests/Acme.Api.Tests.csproj",
    "examples/demo/Acme.Api.Tests/Acme.Api.Tests.csproj",
  ]) {
    const sample = audit(t, dotnetRepo({ test, extra: two }));
    assert.deepEqual(
      testsOf(sample),
      { [SLN_APP]: 0, "src/Acme.Worker": 0 },
      test,
    );
    assert.equal(v(sample, "one-command-tests").status, "Fail", test);
  }
});

test("per-app roll-up: all pass, some pass, none pass, and N/A apps left out", () => {
  const blank = {
    ecosystems: ["node"],
    types: [],
    tests: { test_files: 0, commands: [], single_test_examples: [] },
    e2e: { suites: [] },
    run: {
      entry_points: [],
      start_commands: [],
      install_commands: [],
      auth_docs: [],
      visit_docs: [],
      seed_data: [],
    },
  };
  const app = (dir, threshold) => ({
    ...blank,
    dir,
    coverage: {
      thresholds:
        threshold == null
          ? []
          : [
              {
                tool: "jest",
                metric: "lines",
                value: threshold,
                source: `${dir}/jest.config.js:1`,
                ci: "ci.yml",
              },
            ],
      collect_configured: [],
      collects_in_ci: null,
    },
  });
  const score = (apps) =>
    buildVerdicts({ "tight-loops": { apps } })["coverage-floor"];
  assert.equal(score([app("a", 80), app("b", 90)]).status, "Pass");
  assert.match(
    score([app("a", 80), app("b", 90)]).evidence,
    /^All 2 apps pass \(a, b\)/,
  );
  const some = score([app("a", 80), app("b", null)]);
  assert.equal(some.status, "Partial");
  assert.match(some.evidence, /^1\/2 apps pass; b: No coverage threshold/);
  assert.match(some.remediation, /^b: /);
  assert.equal(score([app("a", 30), app("b", null)]).status, "Partial");
  assert.equal(score([app("a", null), app("b", null)]).status, "Fail");
  const types = (dir, t) => ({ ...app(dir, null), types: t });
  const lone = buildVerdicts({
    "tight-loops": {
      apps: [
        types("a", []),
        types("b", [
          {
            ecosystem: "go",
            checker: "compiler",
            strict: true,
            strict_source: "compiled",
            ci: "ci.yml: go build",
          },
        ]),
      ],
    },
  })["strict-types"];
  assert.equal(lone.status, "Pass");
  assert.match(lone.evidence, /^b: go strict/);
});

test("pre-commit-lint: push-only, non-code-only Partial, and N/A for unlinted stacks", () => {
  assert.equal(
    st(
      "pre-commit-lint",
      guardrailFacts({
        pc: {
          tools: tools({ lint: ["eslint"] }),
          pre_push_only: tools({ lint: ["eslint"] }),
        },
      }),
    ),
    "Partial",
  );
  assert.equal(
    st(
      "pre-commit-lint",
      guardrailFacts({
        pc: { tools: tools({ lint: ["markdownlint", "shellcheck"] }) },
        ecos: [eco("jvm", "compiler")],
      }),
    ),
    "Partial",
  );
  assert.equal(
    st("pre-commit-lint", guardrailFacts({ ecos: [eco("zig", "compiler")] })),
    "N/A",
  );
});

test("pre-commit-in-ci: pre-commit categories mirrored in CI", () => {
  const cov = (o) => ({
    lint: { pre_commit: false, ci: false },
    format: { pre_commit: false, ci: false },
    typecheck: { pre_commit: false, ci: false },
    test: { pre_commit: false, ci: false },
    ...o,
  });
  const both = { pre_commit: true, ci: true };
  const local = { pre_commit: true, ci: false };
  assert.equal(
    st(
      "pre-commit-in-ci",
      guardrailFacts({
        cov: cov({ lint: both, test: { pre_commit: false, ci: true } }),
      }),
    ),
    "Pass",
  );
  assert.equal(
    st(
      "pre-commit-in-ci",
      guardrailFacts({ cov: cov({ lint: both, format: local }) }),
    ),
    "Partial",
  );
  assert.equal(
    st(
      "pre-commit-in-ci",
      guardrailFacts({ cov: cov({ lint: local, format: local }) }),
    ),
    "Fail",
  );
  assert.equal(
    st(
      "pre-commit-in-ci",
      guardrailFacts({ cov: cov({ test: { pre_commit: false, ci: true } }) }),
    ),
    "Partial",
  );
  assert.equal(
    st(
      "pre-commit-in-ci",
      guardrailFacts({ cov: cov({ lint: both }), ci: { detected: false } }),
    ),
    "Fail",
  );
});

test("pre-commit-type-check: typecheck tools, compile steps, push/CI-only, N/A for untyped stacks", () => {
  assert.equal(
    st(
      "pre-commit-type-check",
      guardrailFacts({ pc: { tools: tools({ typecheck: ["tsc"] }) } }),
    ),
    "Pass",
  );
  const go = { ecos: [eco("go", "compiler")], langs: ["Go"] };
  assert.equal(
    st(
      "pre-commit-type-check",
      guardrailFacts({ ...go, pc: { compile: { go: ["go vet"] } } }),
    ),
    "Pass",
  );
  assert.equal(
    st(
      "pre-commit-type-check",
      guardrailFacts({ ...go, pc: { compile_pre_push: { go: ["go build"] } } }),
    ),
    "Partial",
  );
  assert.equal(
    st(
      "pre-commit-type-check",
      guardrailFacts({
        pc: {
          tools: tools({ typecheck: ["tsc"] }),
          pre_push_only: tools({ typecheck: ["tsc"] }),
        },
      }),
    ),
    "Partial",
  );
  assert.equal(
    st(
      "pre-commit-type-check",
      guardrailFacts({ ci: { tools: tools({ typecheck: ["tsc"] }) } }),
    ),
    "Partial",
  );
  assert.equal(st("pre-commit-type-check", guardrailFacts(go)), "Fail");
  assert.equal(
    st(
      "pre-commit-type-check",
      guardrailFacts({ ...go, pc: { compile: { rust: ["cargo check"] } } }),
    ),
    "Fail",
  );
  assert.equal(
    st(
      "pre-commit-type-check",
      guardrailFacts({ ecos: [eco("shell", "none")], langs: ["Shell"] }),
    ),
    "N/A",
  );
  assert.equal(
    st("pre-commit-type-check", guardrailFacts({ langs: ["JavaScript"] })),
    "N/A",
  );
  assert.equal(
    st(
      "pre-commit-type-check",
      guardrailFacts({ ecos: [eco("ruby", "optional")], langs: ["Ruby"] }),
    ),
    "N/A",
  );
});

test("pre-commit-format: N/A without ecosystems", () => {
  assert.equal(st("pre-commit-format", guardrailFacts({ ecos: [] })), "N/A");
});

test("pre-commit-format: pre-commit-terraform's terraform_fmt and terragrunt_fmt hooks are formatters", (t) => {
  const config = (id, stages = "") =>
    [
      "repos:",
      "  - repo: https://github.com/antonbabenko/pre-commit-terraform",
      "    rev: v1.96.1",
      "    hooks:",
      `      - id: ${id}`,
      ...(stages ? [`        stages: [${stages}]`] : []),
      "      - id: terraform_validate",
      "",
    ].join("\n");
  const tf = Object.fromEntries(
    ["main", "variables", "outputs"].map((n) => [`${n}.tf`, `# ${n}\n`]),
  );
  const run = (cfg) => audit(t, { ...tf, ".pre-commit-config.yaml": cfg });
  for (const id of ["terraform_fmt", "terragrunt_fmt"]) {
    const pass = run(config(id));
    assert.deepEqual(pass.guardrails.pre_commit.tools.format, [id], id);
    assert.deepEqual(
      [
        v(pass, "pre-commit-format").status,
        v(pass, "pre-commit-format").confidence,
      ],
      ["Pass", "final"],
      id,
    );
    assert.equal(
      v(pass, "pre-commit-format").evidence,
      `pre_commit.tools.format: ${id}.`,
      id,
    );
    const push = run(config(id, "pre-push"));
    assert.deepEqual(push.guardrails.pre_commit.pre_push_only.format, [id], id);
    assert.equal(v(push, "pre-commit-format").status, "Partial", id);
  }
  const none = run(config("terraform_docs"));
  assert.equal(v(none, "pre-commit-format").status, "Fail");
  assert.match(
    v(none, "pre-commit-format").evidence,
    /terraform \(terraform fmt\)/,
  );
});

test("agent-tool-hooks: Partial/Fail/N/A and unanswered harnesses stay candidates", () => {
  const hooks = (by) => ({ hooks: [], by_harness: by });
  const edit = { paths: [".claude/settings.json"], kinds: ["edit"] };
  assert.equal(
    st(
      "agent-tool-hooks",
      guardrailFacts({ hooks: hooks({ "claude-code": edit }) }),
      { harnesses: ["claude-code", "cursor"] },
    ),
    "Partial",
  );
  assert.equal(
    st(
      "agent-tool-hooks",
      guardrailFacts({
        hooks: hooks({ "claude-code": { paths: [], kinds: ["other"] } }),
      }),
    ),
    "Partial",
  );
  assert.equal(
    st("agent-tool-hooks", guardrailFacts({ hooks: hooks({}) })),
    "Fail",
  );
  assert.equal(
    st(
      "agent-tool-hooks",
      guardrailFacts({
        hooks: hooks({ cursor: { paths: [], kinds: ["pre_commit"] } }),
      }),
      { harnesses: ["cursor", "codex"] },
    ),
    "Pass",
  );
  assert.equal(
    st("agent-tool-hooks", guardrailFacts({ hooks: hooks({}) }), {
      harnesses: ["codex"],
    }),
    "N/A",
  );
  const v = verdictFor(
    "agent-tool-hooks",
    guardrailFacts({ hooks: hooks({}) }),
    { harnesses: null, monorepo: null },
  );
  assert.equal(v.confidence, "candidate");
});

test("pre-commit-unit-tests: tests in pre-commit, pre-push or CI only, or nowhere", () => {
  assert.equal(
    st(
      "pre-commit-unit-tests",
      guardrailFacts({ pc: { tools: tools({ test: ["vitest"] }) } }),
    ),
    "Pass",
  );
  assert.equal(
    st(
      "pre-commit-unit-tests",
      guardrailFacts({
        pc: {
          tools: tools({ test: ["vitest"] }),
          pre_push_only: tools({ test: ["vitest"] }),
        },
      }),
    ),
    "Partial",
  );
  assert.equal(
    st(
      "pre-commit-unit-tests",
      guardrailFacts({ ci: { tools: tools({ test: ["jest"] }) } }),
    ),
    "Partial",
  );
  assert.equal(st("pre-commit-unit-tests", guardrailFacts()), "Fail");
});

test("readable-test-cases: test-name readability", () => {
  const t = (total, avg, dirs = []) => ({
    test_directories: dirs,
    files: {
      total,
      avg_name_words: avg,
      names: [{ file: "a_test.go", name: "TestParse" }],
    },
  });
  assert.equal(
    st("readable-test-cases", guardrailFacts({ tests: t(10, 2.5) })),
    "Partial",
  );
  assert.equal(
    st("readable-test-cases", guardrailFacts({ tests: t(10, 1.4) })),
    "Partial",
  );
  assert.equal(
    st("readable-test-cases", guardrailFacts({ tests: t(10, null) })),
    "Partial",
  );
  assert.equal(
    st("readable-test-cases", guardrailFacts({ tests: t(0, null, ["tests"]) })),
    "Partial",
  );
  assert.equal(
    st("readable-test-cases", guardrailFacts({ tests: t(0, null) })),
    "Fail",
  );
});

test("agents-read-ci: CI status access is tested, not read from docs", () => {
  const withCi = (f, provider = "github-actions") => ({
    ...f,
    guardrails: {
      ci_workflows: {
        detected: true,
        workflows: [{ path: "ci", provider }],
        other_provider_files: [],
      },
    },
  });
  const online = (ci_read, provider) =>
    withCi(
      {
        ...securityFacts(),
        online: {
          requested: true,
          provider: "github",
          status: "answered",
          ci_read,
        },
      },
      provider,
    );
  const CMD = "gh run list --limit 1";
  const read = verdictFor(
    "agents-read-ci",
    online({ status: "answered", can_read: true, runs: 1, command: CMD }),
  );
  assert.deepEqual(
    [read.status, read.confidence, read.evidence],
    ["Pass", "final", "--online: `gh run list --limit 1` listed a CI run."],
  );
  const refused = verdictFor(
    "agents-read-ci",
    online({
      status: "answered",
      can_read: false,
      runs: 0,
      command: CMD,
      reason: "gh: Resource not accessible (HTTP 403)",
    }),
  );
  assert.deepEqual(
    [refused.status, refused.confidence, refused.evidence],
    [
      "Fail",
      "final",
      "--online: `gh run list --limit 1` was refused (gh: Resource not accessible (HTTP 403)).",
    ],
  );
  const both = (v) => ({
    ...v,
    guardrails: {
      ci_workflows: {
        detected: true,
        workflows: [{ path: "labeler", provider: "github-actions" }],
        other_provider_files: [
          { path: ".circleci/config.yml", provider: "circleci" },
        ],
      },
    },
  });
  const mixedRead = verdictFor(
    "agents-read-ci",
    both(online({ status: "answered", can_read: true, runs: 1, command: CMD })),
  );
  assert.deepEqual(
    [mixedRead.status, mixedRead.confidence],
    ["Pass", "candidate"],
  );
  assert.match(
    mixedRead.evidence,
    /listed a CI run\. CI also runs on circleci, which the host CLI doesn't read: confirm an agent can read it\.$/,
  );
  const mixedRefused = verdictFor(
    "agents-read-ci",
    both(
      online({
        status: "answered",
        can_read: false,
        runs: 0,
        command: CMD,
        reason: "HTTP 403",
      }),
    ),
  );
  assert.deepEqual(
    [mixedRefused.status, mixedRefused.confidence],
    ["Fail", "candidate"],
  );
  const empty = verdictFor(
    "agents-read-ci",
    online({ status: "answered", can_read: true, runs: 0, command: CMD }),
  );
  assert.deepEqual([empty.status, empty.confidence], ["N/A", "candidate"]);
  assert.match(
    empty.evidence,
    /\(--online: `gh run list --limit 1` listed no runs\)/,
  );
  const circle = verdictFor(
    "agents-read-ci",
    online(
      { status: "answered", can_read: true, runs: 1, command: CMD },
      "circleci",
    ),
  );
  assert.deepEqual([circle.status, circle.confidence], ["N/A", "candidate"]);
  assert.match(
    circle.evidence,
    /CI here is circleci, which the host CLI doesn't read\)\. Run the CI provider's CLI or API to list one run \(read-only\)/,
  );
  assert.deepEqual(
    [
      verdictFor(
        "agents-read-ci",
        securityFacts({ access: { ci_mcp_servers: ["github"] } }),
      ).status,
      verdictFor(
        "agents-read-ci",
        securityFacts({ access: { ci_mcp_servers: ["github"] } }),
      ).confidence,
    ],
    ["Pass", "candidate"],
  );
  const offline = verdictFor(
    "agents-read-ci",
    withCi(
      securityFacts({
        access: { read_commands: [hit("AGENTS.md", 4, "gh pr checks")] },
      }),
    ),
  );
  assert.deepEqual([offline.status, offline.confidence], ["N/A", "candidate"]);
  assert.match(
    offline.evidence,
    /^Unverified: CI read access wasn't tested \(no --online\)\. Run `gh run list --limit 1` \(read-only\): Pass if it lists runs, Fail if refused; the docs give AGENTS\.md:4/,
  );
  assert.equal(st("agents-read-ci", securityFacts()), "N/A");
  assert.equal(st("agents-read-ci", securityFacts({ ci: false })), "N/A");
});

test("agents-trigger-ci: CI trigger access is tested, not read from docs", () => {
  const lc = (union_events) => ({ ci_lifecycle: { union_events } });
  const f = (o = {}, events = ["push", "pull_request"], access = {}) => {
    const b = securityFacts({ access });
    return {
      ...b,
      guardrails: {
        ci_workflows: {
          detected: true,
          workflows: [{ path: "ci", provider: "github-actions" }],
          other_provider_files: [],
        },
      },
      security_gates: { ...b.security_gates, ...lc(events) },
      ...o,
    };
  };
  const online = (push_access) => ({
    online: {
      requested: true,
      provider: "github",
      status: "answered",
      push_access,
    },
  });
  const can = verdictFor(
    "agents-trigger-ci",
    f(
      online({
        status: "answered",
        can_push: true,
        command: "gh api repos/acme/widget",
      }),
    ),
  );
  assert.deepEqual(
    [can.status, can.confidence, can.evidence],
    [
      "Pass",
      "final",
      "--online: `gh api repos/acme/widget` says the signed-in identity can push and CI runs on push, pull_request.",
    ],
  );
  const cannot = verdictFor(
    "agents-trigger-ci",
    f(
      online({
        status: "answered",
        can_push: false,
        command: "gh api repos/acme/widget",
      }),
    ),
  );
  assert.deepEqual([cannot.status, cannot.confidence], ["Fail", "final"]);
  const sched = verdictFor(
    "agents-trigger-ci",
    f(
      online({
        status: "answered",
        can_push: true,
        command: "gh api repos/acme/widget",
      }),
      ["schedule"],
    ),
  );
  assert.deepEqual([sched.status, sched.confidence], ["Fail", "final"]);
  assert.match(
    sched.evidence,
    /^CI runs only on schedule: nothing an agent can start/,
  );
  for (const ev of [["tag"], ["external"]]) {
    assert.deepEqual(
      [
        verdictFor(
          "agents-trigger-ci",
          f(
            online({
              status: "answered",
              can_push: true,
              command: "gh api repos/acme/widget",
            }),
            ev,
          ),
        ).status,
      ],
      ["Pass"],
      ev[0],
    );
  }
  const circle = {
    guardrails: {
      ci_workflows: {
        detected: true,
        workflows: [],
        other_provider_files: [
          { path: ".circleci/config.yml", provider: "circleci" },
        ],
      },
    },
  };
  const circleSched = verdictFor("agents-trigger-ci", {
    ...f({}, ["schedule"]),
    ...circle,
  });
  assert.deepEqual(
    [circleSched.status, circleSched.confidence],
    ["Fail", "candidate"],
  );
  const unparsed = verdictFor(
    "agents-trigger-ci",
    f(
      online({
        status: "answered",
        can_push: true,
        command: "gh api repos/acme/widget",
      }),
      [],
    ),
  );
  assert.deepEqual([unparsed.status, unparsed.confidence], ["Pass", "final"]);
  assert.deepEqual(
    [
      verdictFor("agents-trigger-ci", f({}, [])).status,
      verdictFor("agents-trigger-ci", f({}, [])).confidence,
    ],
    ["N/A", "candidate"],
  );
  assert.deepEqual(
    [
      verdictFor(
        "agents-trigger-ci",
        f({}, undefined, { ci_mcp_servers: ["github"] }),
      ).status,
      verdictFor(
        "agents-trigger-ci",
        f({}, undefined, { ci_mcp_servers: ["github"] }),
      ).confidence,
    ],
    ["Pass", "candidate"],
  );
  const offline = verdictFor(
    "agents-trigger-ci",
    f({}, ["pull_request", "manual"], {
      trigger_commands: [hit("AGENTS.md", 2, "gh workflow run ci.yml")],
    }),
  );
  assert.deepEqual([offline.status, offline.confidence], ["N/A", "candidate"]);
  assert.match(
    offline.evidence,
    /^Unverified \(no --online\): run `gh api repos\/\{owner\}\/\{repo\} --jq \.permissions\.push`; Pass if it can push \(CI runs on pull_request, manual\); the docs give AGENTS\.md:2 "gh workflow run ci\.yml"\.$/,
  );
  assert.equal(st("agents-trigger-ci", securityFacts({ ci: false })), "N/A");
});

test("fast-ci: offline, declared timeouts give a candidate", () => {
  const f = (timeouts, detected = true) => ({
    guardrails: {
      ci_workflows: {
        detected,
        workflows: [{ path: "ci.yml", provider: "github-actions" }],
      },
    },
    security_gates: { workflow_timeouts: timeouts },
  });
  const short = verdictFor(
    "fast-ci",
    f([{ path: "ci.yml", provider: "github-actions", values: [5, 10] }]),
  );
  assert.deepEqual([short.status, short.confidence], ["Pass", "candidate"]);
  assert.match(
    short.evidence,
    /^Run times weren't read \(no --online\); declared timeouts are a budget, not a runtime: every one is 10 min or less/,
  );
  const long = verdictFor(
    "fast-ci",
    f([{ path: "ci.yml", provider: "github-actions", values: [5, 45] }]),
  );
  assert.deepEqual([long.status, long.confidence], ["Partial", "candidate"]);
  assert.match(long.evidence, /over 10 min in ci\.yml \(45 min\)/);
  assert.equal(verdictFor("fast-ci", f([])).status, "Partial");
  assert.deepEqual(
    [
      verdictFor("fast-ci", f([], false)).status,
      verdictFor("fast-ci", f([], false)).confidence,
    ],
    ["Fail", "final"],
  );
});

test("fast-ci: GitHub run times don't settle it when other CI runs the tests", () => {
  const durations = {
    status: "answered",
    median_minutes: 0.1,
    max_minutes: 0.2,
    commits: 5,
    event: "pull request",
  };
  const f = (other) => ({
    guardrails: {
      ci_workflows: {
        detected: true,
        workflows: [{ path: "labeler.yml", provider: "github-actions" }],
        other_provider_files: other,
      },
    },
    security_gates: { workflow_timeouts: [] },
    online: { requested: true, provider: "github", ci_durations: durations },
  });
  const alone = verdictFor("fast-ci", f([]));
  assert.deepEqual([alone.status, alone.confidence], ["Pass", "final"]);
  const mixed = verdictFor(
    "fast-ci",
    f([{ path: ".circleci/config.yml", provider: "circleci" }]),
  );
  assert.deepEqual([mixed.status, mixed.confidence], ["Pass", "candidate"]);
  assert.match(
    mixed.evidence,
    /CI also runs on circleci, whose run times weren't read: confirm how long it takes\.$/,
  );
});

test("go repo with go vet in pre-commit passes 46 via compile", (t) => {
  const repo = makeRepo({
    files: {
      "go.mod": "module example.com/x\n\ngo 1.22\n",
      "main.go": "package main\n\nfunc main() {}\n",
      "main_test.go":
        'package main\n\nimport "testing"\n\nfunc TestMainRunsWithoutPanicking(t *testing.T) {}\n',
      ".pre-commit-config.yaml":
        "repos:\n- repo: local\n  hooks:\n  - id: vet\n    name: go vet\n    entry: go vet ./...\n    language: system\n",
    },
  });
  t.after(repo.cleanup);
  const facts = gatherInProcess(repo.root);
  assert.deepEqual(facts.guardrails.pre_commit.compile, { go: ["go vet"] });
  assert.deepEqual(facts.guardrails.pre_commit.tools.typecheck, []);
  assert.equal(facts.verdicts["pre-commit-type-check"].status, "Pass");
  assert.equal(facts.verdicts["pre-commit-type-check"].confidence, "final");
  assert.equal(facts.verdicts["pre-commit-lint"].status, "Pass");
  assert.deepEqual(
    [
      facts.verdicts["readable-test-cases"].status,
      facts.verdicts["readable-test-cases"].confidence,
    ],
    ["Pass", "candidate"],
  );
});

test("shell-only repo: 46 N/A, 44 Fail with shellcheck hint", (t) => {
  const repo = makeRepo({
    files: Object.fromEntries(
      ["a", "b", "c"].map((n) => [`scripts/${n}.sh`, "#!/bin/sh\necho hi\n"]),
    ),
  });
  t.after(repo.cleanup);
  const v = gatherInProcess(repo.root).verdicts;
  assert.equal(v["pre-commit-type-check"].status, "N/A");
  assert.equal(v["pre-commit-lint"].status, "Fail");
  assert.match(v["pre-commit-lint"].remediation, /shellcheck/);
  assert.equal(v["dependency-audit"].status, "N/A");
});

test("Claude PostToolUse on Edit is a format-on-edit hook; Cursor and Windsurf hooks are read", (t) => {
  const repo = makeRepo({
    files: {
      ".claude/settings.json": JSON.stringify({
        hooks: {
          PostToolUse: [
            {
              matcher: "Edit|Write|MultiEdit",
              hooks: [
                { type: "command", command: 'npx prettier --write "$FILE"' },
              ],
            },
          ],
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [{ type: "command", command: ".claude/hooks/guard.sh" }],
            },
          ],
          Stop: [{ hooks: [{ type: "command", command: "npm test" }] }],
        },
      }),
      ".claude/hooks/guard.sh":
        "#!/bin/sh\njq -r .tool_input.command | grep -q 'git commit' && npm run lint\n",
      ".cursor/hooks.json": JSON.stringify({
        version: 1,
        hooks: { afterFileEdit: [{ command: "./fmt.sh" }] },
      }),
      ".windsurf/hooks.json": JSON.stringify({
        hooks: { post_cascade_response: [{ command: "./notify.sh" }] },
      }),
    },
  });
  t.after(repo.cleanup);
  const facts = gatherInProcess(repo.root, [
    "--harnesses",
    "claude-code,cursor",
  ]);
  const ah = facts.guardrails.agent_hooks;
  assert.deepEqual(
    ah.hooks
      .filter((h) => h.harness === "claude-code")
      .map((h) => [h.event, h.kind]),
    [
      ["PostToolUse", "edit"],
      ["PreToolUse", "pre_commit"],
      ["Stop", "end_of_turn"],
    ],
  );
  assert.deepEqual(ah.by_harness.cursor.kinds, ["edit"]);
  assert.deepEqual(ah.by_harness.windsurf.kinds, ["end_of_turn"]);
  assert.equal(ah.detected, true);
  assert.deepEqual(
    [
      facts.verdicts["agent-tool-hooks"].status,
      facts.verdicts["agent-tool-hooks"].confidence,
    ],
    ["Pass", "candidate"],
  );
  const ws = gatherInProcess(repo.root, [
    "--harnesses",
    "claude-code,windsurf",
  ]);
  assert.equal(ws.verdicts["agent-tool-hooks"].status, "Partial");
});

test("lint-staged rc file, lefthook pre-push and nx targets feed coverage", (t) => {
  const repo = makeRepo({
    files: {
      "package.json": JSON.stringify({
        name: "x",
        scripts: { lint: "cd code && yarn lint" },
      }),
      "tsconfig.json": "{}",
      "src/a.ts": "export const a = 1;\n",
      ".husky/pre-commit": "yarn lint-staged\n",
      ".lintstagedrc.mjs":
        "export default { '*.ts': ['oxfmt', 'yarn --cwd code lint:js'] };\n",
      "lefthook.yml":
        "pre-push:\n  commands:\n    test:\n      run: vitest run\n",
      ".github/workflows/nx.yml":
        "on: [push, pull_request]\nenv:\n  TASKS: lint,fmt,test\njobs:\n  a:\n    runs-on: x\n    steps:\n      - run: yarn nx run-many -t $TASKS\n",
    },
  });
  t.after(repo.cleanup);
  const facts = gatherInProcess(repo.root);
  const pc = facts.guardrails.pre_commit;
  assert.deepEqual(pc.tools.format, ["oxfmt"]);
  assert.ok(pc.tools.lint.includes("yarn lint:js"));
  assert.deepEqual(pc.pre_push_only.test, ["vitest"]);
  assert.deepEqual(facts.guardrails.ci_workflows.tools.lint, ["nx lint"]);
  assert.equal(facts.verdicts["pre-commit-unit-tests"].status, "Partial");
  assert.equal(facts.verdicts["pre-commit-in-ci"].status, "Pass");
});

test("ci_access and smoke signals from docs, CI and Docker", (t) => {
  const repo = makeRepo({
    files: {
      "AGENTS.md":
        "# Agents\n\nCI runs on every PR. Check it with `gh pr checks`.\nSee [dev](docs/DEVELOPMENT.md).\n",
      "docs/DEVELOPMENT.md":
        "# Dev\n\nRun `npm run dev` to start the app.\nPush your branch and CI runs automatically.\n",
      Dockerfile:
        "FROM node:20\nHEALTHCHECK CMD curl -f http://localhost:3000/ || exit 1\n",
      ".github/workflows/ci.yml":
        "on:\n  pull_request:\n  workflow_dispatch:\njobs:\n  e2e:\n    runs-on: x\n    steps:\n      - run: npm start &\n      - run: npx wait-on http://localhost:3000\n",
    },
  });
  t.after(repo.cleanup);
  const facts = gatherInProcess(repo.root);
  const a = facts.ci_access;
  assert.deepEqual(
    a.read_commands.map((h) => [h.file, h.line]),
    [["AGENTS.md", 3]],
  );
  assert.deepEqual(
    a.push_ci_lines.map((h) => h.file),
    ["docs/DEVELOPMENT.md"],
  );
  assert.deepEqual(a.manual_triggers, [
    { path: ".github/workflows/ci.yml", kind: "workflow_dispatch" },
  ]);
  assert.match(
    facts.verdicts["agents-read-ci"].evidence,
    /^Unverified: .*Run `gh run list --limit 1`.*the docs give AGENTS\.md:3/,
  );
  assert.match(
    facts.verdicts["agents-trigger-ci"].evidence,
    /^Unverified \(no --online\): .*the docs give docs\/DEVELOPMENT\.md/,
  );
  const s = facts.guardrails.tests.smoke_signals;
  assert.deepEqual(s.healthchecks, ["Dockerfile:2"]);
  assert.deepEqual(s.ci_probes, [".github/workflows/ci.yml:9"]);
  assert.deepEqual(Object.keys(s.doc_commands), ["smoke"]);
  assert.equal(facts.verdicts["smoke-tests"].status, "Pass");
});

test("Windsurf hooks: .devin/hooks.json wins, legacy .windsurf/hooks.json is the fallback", (t) => {
  // Shapes as documented at https://docs.devin.ai/desktop/cascade/hooks and as
  // committed in public repos (juxt/allium, 1Password/agent-hooks).
  const hooks = (files) => {
    const repo = makeRepo({ files });
    t.after(repo.cleanup);
    return gatherInProcess(repo.root, ["--harnesses", "windsurf"])
      .guardrails.agent_hooks.hooks.filter((h) => h.harness === "windsurf")
      .map((h) => [h.path, h.event, h.kind]);
  };
  const devin = JSON.stringify({
    hooks: {
      post_write_code: [
        { command: "node ./hooks/check.mjs", show_output: true },
      ],
      post_cascade_response_with_transcript: [
        { command: "./log.sh", powershell: "./log.ps1" },
      ],
    },
  });
  const legacy = JSON.stringify({
    hooks: {
      pre_run_command: [
        { command: "bin/run-hook.sh guard", show_output: true },
      ],
    },
  });
  assert.deepEqual(hooks({ ".devin/hooks.json": devin }), [
    [".devin/hooks.json", "post_write_code", "edit"],
    [
      ".devin/hooks.json",
      "post_cascade_response_with_transcript",
      "end_of_turn",
    ],
  ]);
  assert.deepEqual(
    hooks({ ".devin/hooks.json": devin, ".windsurf/hooks.json": legacy }).map(
      (h) => h[0],
    ),
    [".devin/hooks.json", ".devin/hooks.json"],
  );
  assert.deepEqual(
    hooks({
      ".devin/hooks.json": '{"hooks": {}}',
      ".windsurf/hooks.json": legacy,
    }),
    [[".windsurf/hooks.json", "pre_run_command", "other"]],
  );
});

test("end-to-end-confidence: a library's N/A keeps a passing app's roll-up a candidate; root evals reach package apps; an eval dependency alone is a candidate", (t) => {
  const ws = {
    "package.json": pkg({ private: true, workspaces: ["packages/*"] }),
  };
  const web = {
    "packages/web/package.json": pkg({
      name: "web",
      scripts: { start: "node app.js" },
    }),
    "packages/web/app.js": "1\n",
    "packages/web/playwright.config.ts": "export default {};\n",
  };
  const utils = {
    "packages/utils/package.json": pkg({ name: "utils" }),
    "packages/utils/index.js": "module.exports = 1;\n",
  };
  const mixed = audit(t, {
    ...ws,
    ...web,
    ...utils,
    [WORKFLOW]: ci("cd packages/web && npx playwright test"),
  });
  assert.deepEqual(
    [
      v(mixed, "end-to-end-confidence").status,
      v(mixed, "end-to-end-confidence").confidence,
    ],
    ["Pass", "candidate"],
    "app Pass + library N/A",
  );
  assert.match(
    v(mixed, "end-to-end-confidence").evidence,
    /^Confirm these have nothing runnable: packages\/utils\./,
    "names the package to confirm",
  );
  const libs = Object.fromEntries(
    [...Array(12).keys()].flatMap((i) => [
      [`packages/lib${i}/package.json`, pkg({ name: `lib${i}` })],
      [`packages/lib${i}/index.js`, "1\n"],
    ]),
  );
  assert.match(
    v(
      audit(t, {
        ...ws,
        ...web,
        ...libs,
        [WORKFLOW]: ci("cd packages/web && npx playwright test"),
      }),
      "end-to-end-confidence",
    ).evidence,
    /lib0.*lib5/,
    "many packages still listed",
  );
  const app = {
    "packages/a/package.json": pkg({
      name: "a",
      scripts: { start: "node a.js" },
    }),
    "packages/a/a.js": "1\n",
    "promptfooconfig.yaml": "prompts: []\n",
  };
  assert.equal(
    v(
      audit(t, { ...ws, ...app, [WORKFLOW]: ci("npx promptfoo eval") }),
      "end-to-end-confidence",
    ).status,
    "Pass",
    "root promptfoo config",
  );
  const dep = audit(t, {
    "package.json": pkg({
      scripts: { start: "node app.js" },
      devDependencies: { autoevals: "1" },
    }),
    "app.js": "1\n",
    [WORKFLOW]: ci("npm run evals"),
  });
  assert.deepEqual(
    [
      v(dep, "end-to-end-confidence").status,
      v(dep, "end-to-end-confidence").confidence,
    ],
    ["Pass", "candidate"],
    "eval dependency only",
  );
});
