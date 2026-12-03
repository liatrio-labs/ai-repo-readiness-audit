import { test } from "node:test";
import assert from "node:assert/strict";
import { lib, makeRepo, gatherInProcess } from "./helpers.mjs";
import {
  CLAUDE,
  agentsFacts,
  guardrailFacts,
  st,
  verdictFor,
} from "./facts.mjs";

const { buildVerdicts } = await lib("verdicts");

const verdictOf = (check, patch, answers = CLAUDE) =>
  buildVerdicts(agentsFacts(patch), answers)[check];
const statusOf = (check, patch, answers) =>
  verdictOf(check, patch, answers)?.status;

function audit(t, files) {
  const repo = makeRepo({ files });
  t.after(repo.cleanup);
  return gatherInProcess(repo.root);
}
const status = (facts, n) => facts.verdicts[n]?.status;

const lines = (n, prefix = "Line") =>
  Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}.`).join("\n");
const README = (body = "") =>
  `# App\n\n${lines(14, "About the app")}\n\n${body}`;
const pkg = (o = {}) => JSON.stringify({ name: "app", ...o }, null, 2);

const GOOD = {
  "README.md": README(
    "App is a small web service for orders.\n\n## Getting started\n\n```sh\nnpm install\ndocker compose up -d\nnpm run dev\n```\n\nSee [CONTRIBUTING](CONTRIBUTING.md).\n",
  ),
  "package.json": pkg({
    scripts: { dev: "node src/index.js", build: "tsc", test: "node --test" },
    dependencies: { pg: "^8.11.0" },
  }),
  "package-lock.json": "{}\n",
  ".gitignore": "node_modules/\ndist/\n.env\n.DS_Store\n",
  ".env.example": "DATABASE_URL=postgres://localhost/app\n# API_KEY=\n",
  "src/index.js":
    "const db = process.env.DATABASE_URL;\nconst key = process.env['API_KEY'];\nif (process.env.NODE_ENV) {}\n",
  "compose.yaml": "services:\n  db:\n    image: postgres:16\n",
  ".devcontainer/devcontainer.json": "{}\n",
};

test("a fully set-up repo passes every Foundations check", (t) => {
  const f = audit(t, GOOD);
  for (const n of [
    "front-door-readme",
    "locked-dependencies",
    "clone-to-running",
    "declared-configuration",
    "ignore-rules",
    "reproducible-workspace",
    "local-service-stand-ins",
  ])
    assert.equal(
      status(f, n),
      "Pass",
      `check ${n}: ${f.verdicts[n]?.evidence}`,
    );
  assert.equal(f.verdicts["clone-to-running"].confidence, "candidate");
  assert.equal(f.verdicts["local-service-stand-ins"].confidence, "candidate");
  assert.equal(f.verdicts["front-door-readme"].confidence, "candidate");
  assert.deepEqual(
    f.foundations.config.code_vars.map((v) => v.name),
    ["DATABASE_URL"],
  );
  assert.equal(f.foundations.config.secret_var_count, 1);
  assert.deepEqual(
    f.foundations.services.dependencies.map((d) => d.service),
    ["postgres", "sql"],
  );
});

test("an empty repo fails or is N/A", (t) => {
  const f = audit(t, { "notes.txt": "hi\n" });
  assert.equal(status(f, "front-door-readme"), "Fail");
  assert.equal(status(f, "locked-dependencies"), "N/A");
  assert.equal(status(f, "clone-to-running"), "Fail");
  assert.equal(status(f, "declared-configuration"), "N/A");
  assert.equal(status(f, "ignore-rules"), "Fail");
  assert.match(f.verdicts["ignore-rules"].evidence, /no root \.gitignore/);
  assert.equal(status(f, "reproducible-workspace"), "N/A");
  assert.equal(status(f, "non-interactive-bootstrap"), "N/A");
  assert.equal(status(f, "local-service-stand-ins"), "N/A");
});

test("front-door-readme: missing or empty README is a final Fail; otherwise a candidate from the script's guess", (t) => {
  const title = audit(t, { "README.md": "# r\n" });
  assert.deepEqual(
    [
      status(title, "front-door-readme"),
      title.verdicts["front-door-readme"].confidence,
    ],
    ["Partial", "candidate"],
  );
  assert.match(
    title.verdicts["front-door-readme"].evidence,
    /^README\.md: none of the three found; not found: what it is, install and run, where next\./,
  );
  assert.match(
    title.verdicts["front-door-readme"].remediation,
    /where to go next/,
  );
  const full = audit(t, {
    "README.md":
      "# App\n\nApp is a CLI that audits repos for agents.\n\n## Install\n\n```sh\nnpm i -g app\n```\n\nSee [the docs](docs/README.md).\n",
  });
  assert.deepEqual(
    [full.foundations.readme.signals, full.foundations.readme.headings],
    [{ what: 3, how: 5, next: 11 }, [":1 App", ":5 Install"]],
  );
  assert.deepEqual(
    [
      status(full, "front-door-readme"),
      full.verdicts["front-door-readme"].confidence,
    ],
    ["Pass", "candidate"],
  );
  assert.match(
    full.verdicts["front-door-readme"].evidence,
    /^README\.md: found what it is :3, install and run :5, where next :11\. Confirm/,
  );
  assert.match(
    full.verdicts["front-door-readme"].remediation,
    /^Make sure README\.md says/,
  );
  const some = audit(t, {
    "README.md":
      "# App\n\n[![CI](https://x/badge.svg)](https://x)\n\n```bash\nmake run\n```\n",
  });
  assert.deepEqual(
    [some.foundations.readme.signals, status(some, "front-door-readme")],
    [{ what: null, how: 5, next: null }, "Partial"],
  );
  const intro = "# App\n\nApp is a CLI that audits repos for agents.\n\n";
  for (const [name, tail] of [
    [
      "reference link",
      "Read the [crate documentation][docs].\n\n[docs]: https://docs.rs/app\n",
    ],
    [
      "docs host",
      "Docs: <https://app.readthedocs.io/en/latest/>, see [docs](https://app.readthedocs.io).\n",
    ],
    ["contributing heading", "## Contributing\n\nPRs welcome.\n"],
    ["bare docs dir", "See [docs](docs).\n"],
    ["docs path in a URL", "See [docs](https://app.dev/docs).\n"],
  ]) {
    assert.notEqual(
      audit(t, { "README.md": intro + tail }).foundations.readme.signals.next,
      null,
      name,
    );
  }
  assert.equal(
    audit(t, {
      "README.md": `${intro}## Contributors\n\nThanks to everyone.\n`,
    }).foundations.readme.signals.next,
    null,
    "contributors heading",
  );
  for (const h of [
    "How to contribute",
    "Contributions welcome",
    "Contributor Guide",
    "Contribution guidelines",
  ]) {
    assert.notEqual(
      audit(t, { "README.md": `${intro}## ${h}\n\nOpen a PR.\n` }).foundations
        .readme.signals.next,
      null,
      h,
    );
  }
  const rst = audit(t, {
    "README.rst":
      "App\n===\n\nApp is a CLI that audits repos for agents.\n\nInstall\n-------\n\nRun pip install app.\n\nSee the `docs <https://app.readthedocs.io>`_.\n",
  });
  assert.deepEqual(
    [
      rst.foundations.readme.signals,
      rst.foundations.readme.headings,
      status(rst, "front-door-readme"),
    ],
    [{ what: 4, how: 6, next: 11 }, [":1 App", ":6 Install"], "Pass"],
  );
  const empty = audit(t, { "README.md": "\n\n" });
  assert.deepEqual(
    [
      status(empty, "front-door-readme"),
      empty.verdicts["front-door-readme"].confidence,
      empty.verdicts["front-door-readme"].evidence,
    ],
    ["Fail", "final", "README.md is empty."],
  );
  const none = audit(t, { "src/x.js": "1\n" });
  assert.deepEqual(
    [
      status(none, "front-door-readme"),
      none.verdicts["front-door-readme"].confidence,
    ],
    ["Fail", "final"],
  );
});

test("locked-dependencies: missing lockfiles, floating versions and pinned requirements", (t) => {
  const none = audit(t, {
    "package.json": pkg({ dependencies: { express: "^4" } }),
  });
  assert.equal(status(none, "locked-dependencies"), "Fail");

  const partial = audit(t, {
    "package.json": pkg({ dependencies: { express: "latest" } }),
    "yarn.lock": "",
    "tools/go.mod": "module x\n\nrequire github.com/a/b v1.0.0\n",
  });
  assert.equal(status(partial, "locked-dependencies"), "Partial");
  assert.match(
    partial.verdicts["locked-dependencies"].evidence,
    /unlocked: tools\/go\.mod.*express: latest/,
  );

  const floating = audit(t, {
    "pom.xml":
      "<project>\n  <version>1.0-SNAPSHOT</version>\n  <dependencies>\n    <dependency>\n      <version>2.0-SNAPSHOT</version>\n    </dependency>\n  </dependencies>\n</project>\n",
    mvnw: "#!/bin/sh\n",
  });
  assert.equal(status(floating, "locked-dependencies"), "Partial");
  assert.equal(floating.foundations.locks.floating_count, 1);

  const pass = audit(t, {
    "package.json": pkg({ workspaces: ["packages/*"] }),
    "pnpm-lock.yaml": "",
    "packages/a/package.json": pkg({ name: "a" }),
    "svc/go.mod": "module svc\n\ngo 1.22\n",
    "py/requirements.txt": "requests==2.31.0\n# comment\n-r base.txt\n",
  });
  assert.equal(
    status(pass, "locked-dependencies"),
    "Pass",
    pass.verdicts["locked-dependencies"].evidence,
  );

  const many = {
    "package.json": pkg(),
    "package-lock.json": "{}",
    "zz/go.mod": "module x\n\nrequire a v1.0.0\n",
  };
  for (let i = 0; i < 24; i++)
    many[`packages/p${String(i).padStart(2, "0")}/package.json`] = pkg();
  const big = audit(t, many);
  assert.equal(big.foundations.locks.manifest_count, 26);
  assert.equal(big.foundations.locks.manifests[0].path, "zz/go.mod");
  assert.equal(status(big, "locked-dependencies"), "Partial");
  assert.equal(
    big.verdicts["locked-dependencies"].remediation,
    "Commit lockfiles for zz/go.mod.",
  );

  const loose = audit(t, { "requirements.txt": "requests>=2\nflask==3.0.0\n" });
  assert.equal(status(loose, "locked-dependencies"), "Fail");
  assert.deepEqual(
    loose.foundations.locks.floating.map((x) => x.spec),
    ["requests>=2"],
  );
});

test("clone-to-running: long or unresolved setup paths are Partial", (t) => {
  const long = audit(t, {
    "README.md": README(
      "## Development\n\n```sh\nnpm install\nnpm run a\nnpm run b\nnpm run c\nnpm run d\nnpm test\nnpm run lint\nnpm start\n```\n",
    ),
    "package.json": pkg({
      scripts: {
        a: "x",
        b: "x",
        c: "x",
        d: "x",
        start: "x",
        test: "x",
        lint: "x",
      },
    }),
  });
  assert.equal(long.foundations.run_path.best.step_count, 6);
  assert.equal(long.foundations.run_path.best.verify_skipped, 2);
  assert.equal(status(long, "clone-to-running"), "Partial");
  assert.match(long.verdicts["clone-to-running"].remediation, /five steps/);

  const unresolved = audit(t, {
    "README.md": README(
      "## Quick start\n\nRun `npm run setup` then `make serve`.\n",
    ),
    "package.json": pkg({ scripts: { dev: "x" } }),
  });
  assert.equal(status(unresolved, "clone-to-running"), "Partial");
  assert.match(
    unresolved.verdicts["clone-to-running"].evidence,
    /unresolved:.*npm run setup/,
  );

  const guide = audit(t, {
    "README.md": README(),
    "docs/DEVELOPMENT.md":
      "# Development\n\n## Setup\n\n```bash\nmake\nmake run\n```\n",
    Makefile: "all:\n\techo hi\nrun:\n\techo run\n",
  });
  assert.equal(status(guide, "clone-to-running"), "Pass");
  assert.equal(guide.foundations.run_path.best.path, "docs/DEVELOPMENT.md");
});

test("clone-to-running: the path must reach a start command; an install-only path is Partial", (t) => {
  const files = (readme, dev) => ({
    "README.md": README(readme),
    "docs/DEVELOPMENT.md": dev,
    "package.json": pkg({
      bin: { a: "cli.mjs" },
      scripts: { start: "node cli.mjs" },
    }),
    "cli.mjs": "1\n",
  });
  const both = audit(
    t,
    files(
      "## Install\n\n```sh\nnpm install\n```\n",
      "# Dev\n\n## Setup\n\n```bash\nnpm install\nnpm start\nnpm run lint\nnpm run docs\nnpm run x\nnpm run y\n```\n",
    ),
  );
  const best = both.foundations.run_path.best;
  assert.deepEqual(
    [best.path, best.step_count, best.reaches_run],
    ["docs/DEVELOPMENT.md", 2, true],
  );
  assert.equal(status(both, "clone-to-running"), "Pass");
  const install = audit(
    t,
    files("## Install\n\n```sh\nnpm install\n```\n", "# Dev\n"),
  );
  assert.equal(status(install, "clone-to-running"), "Partial");
  assert.match(
    install.verdicts["clone-to-running"].evidence,
    /README\.md .*1 step \(npm install\); it doesn't say how to run it\./,
  );
  assert.match(
    install.verdicts["clone-to-running"].remediation,
    /command that starts the app or tool/,
  );
  const later = audit(
    t,
    files(
      "## Developing\n\n```sh\nnpm install\n```\n\n## Running examples\n\n```sh\nnpm start\n```\n",
      "# Dev\n",
    ),
  );
  assert.deepEqual(
    later.foundations.run_path.best.steps.map((s) => s.command),
    ["npm install", "npm start"],
  );
  assert.equal(status(later, "clone-to-running"), "Pass");
  const broken = audit(t, {
    ...files("## Install\n\n```sh\nnpm install\nnpm start\n```\n", "# Dev\n"),
    "package.json": pkg({ bin: { a: "cli.mjs" } }),
  });
  assert.equal(status(broken, "clone-to-running"), "Partial");
  assert.match(
    broken.verdicts["clone-to-running"].evidence,
    /unresolved:.*npm start/,
  );
  assert.doesNotMatch(
    broken.verdicts["clone-to-running"].evidence,
    /doesn't say how to run it/,
  );
});

test("clone-to-running: a start command named earlier in the doc, or past the first three, still ends the path", (t) => {
  const files = (readme) => ({
    "README.md": README(readme),
    "package.json": pkg({
      scripts: {
        start: "node app.mjs",
        dev: "node app.mjs",
        serve: "node app.mjs",
        preview: "node app.mjs",
      },
    }),
    "app.mjs": "1\n",
  });
  const again = audit(
    t,
    files(
      "Run it with:\n\n```sh\nnpm start\n```\n\n## Getting Started\n\n```sh\nnpm install\nnpm start\n```\n",
    ),
  );
  assert.deepEqual(
    again.foundations.run_path.best.steps.map((s) => [s.command, s.starts]),
    [
      ["npm install", false],
      ["npm start", true],
    ],
  );
  assert.equal(status(again, "clone-to-running"), "Pass");
  const fourth = audit(
    t,
    files(
      "Try `npm run dev`, `npm run serve` or `npm run preview`.\n\n```sh\nnpm run dev\nnpm run serve\nnpm run preview\n```\n\n## Getting Started\n\n```sh\nnpm install\nnpm start\n```\n",
    ),
  );
  assert.deepEqual(
    fourth.foundations.run_path.best.steps.map((s) => [s.command, s.starts]),
    [
      ["npm install", false],
      ["npm start", true],
    ],
  );
  assert.equal(status(fourth, "clone-to-running"), "Pass");
});

test("clone-to-running: a library's path ends at a build or test command", (t) => {
  const lib = (readme) =>
    audit(t, {
      "README.md": README(readme),
      "package.json": pkg({ scripts: { build: "tsc", test: "node --test" } }),
      "src/index.ts": "export {};\n",
    });
  const built = lib(
    "## Development\n\n```sh\nnpm install\nnpm run build\nnpm test\n```\n",
  );
  assert.equal(built.foundations.run_path.library, true);
  assert.deepEqual(
    [
      built.foundations.run_path.best.steps.map((s) => s.command),
      status(built, "clone-to-running"),
    ],
    [["npm install", "npm run build"], "Pass"],
  );
  const tested = lib("## Development\n\n```sh\nnpm install\nnpm test\n```\n");
  assert.equal(status(tested, "clone-to-running"), "Pass");
  const install = lib("## Install\n\n```sh\nnpm install\n```\n");
  assert.equal(status(install, "clone-to-running"), "Partial");
  assert.match(
    install.verdicts["clone-to-running"].evidence,
    /it doesn't say how to build or test it\./,
  );
  assert.equal(status(lib("Nothing here.\n"), "clone-to-running"), "Fail");
  const py = audit(t, {
    "README.md": README(
      "## Development\n\n```sh\npip install build\npython -m build\n```\n",
    ),
    "pyproject.toml": '[project]\nname = "lib"\n',
    "src/lib/__init__.py": "x = 1\n",
  });
  assert.deepEqual(
    [
      py.foundations.run_path.best.steps.map((s) => s.command),
      status(py, "clone-to-running"),
    ],
    [["pip install build", "python -m build"], "Pass"],
  );
  const rg = audit(t, {
    "README.md": README("### Building\n\n```sh\ncargo build --release\n```\n"),
    "Cargo.toml": '[package]\nname = "rg"\n',
    "src/lib.rs": "pub fn f() {}\n",
  });
  assert.deepEqual(
    [
      rg.foundations.run_path.best.steps.map((s) => s.command),
      status(rg, "clone-to-running"),
    ],
    [["cargo build --release"], "Pass"],
  );
  const typer = audit(t, {
    "README.md": README(
      "## Development\n\n```sh\npip install -e .\npytest\n```\n",
    ),
    "pyproject.toml": '[project]\nname = "typer"\n',
    "typer/__init__.py": "x = 1\n",
    "docs_src/first_steps/main.py": "import typer\n",
    "docs_src/app.py": "import typer\n",
  });
  assert.equal(typer.foundations.run_path.library, true);
  assert.equal(status(typer, "clone-to-running"), "Pass");
});

test("declared-configuration: samples, docs tables and undeclared variables", (t) => {
  const code = {
    "app.py":
      "import os\nurl = os.environ['DATABASE_URL']\nport = os.getenv('PORT')\nhome = os.environ.get('HOME')\ntoken = os.getenv('TOKEN')\n",
  };
  const fail = audit(t, code);
  assert.equal(status(fail, "declared-configuration"), "Fail");
  assert.match(
    fail.verdicts["declared-configuration"].evidence,
    /2 vars read in code/,
  );
  assert.equal(fail.foundations.config.secret_var_count, 1);

  const partial = audit(t, { ...code, ".env.sample": "DATABASE_URL=\n" });
  assert.equal(status(partial, "declared-configuration"), "Partial");
  assert.match(
    partial.verdicts["declared-configuration"].evidence,
    /missing PORT \(app\.py:3\)/,
  );

  const table =
    "| Variable | Description |\n| --- | --- |\n| `DATABASE_URL` | db |\n| `PORT` | port |\n";
  const pass = audit(t, { ...code, "docs/config.md": `# Config\n\n${table}` });
  assert.equal(status(pass, "declared-configuration"), "Pass");
  assert.equal(pass.foundations.config.doc_tables[0].path, "docs/config.md");

  const na = audit(t, {
    "tests/app.test.js": "process.env.SECRET\n",
    "e2e-tests/playwright.config.ts": "process.env.BASE\n",
    "node_modules/x/i.js": "process.env.OTHER\n",
  });
  assert.equal(status(na, "declared-configuration"), "N/A");
});

test("declared-configuration and local-service-stand-ins: reads quoted in comments don't count", (t) => {
  const f = audit(t, {
    "src/app.js":
      '// Reads process.env.DATABASE_URL in the old version.\n/* process.env.BLOCK_VAR\n   os.getenv("OTHER") */\nconst home = "http://example.com"; const port = process.env.PORT; // process.env.TRAILING\n',
    "src/app.py":
      'import os\n# os.environ["REDIS_URL"] in a comment\nhost = os.getenv("API_HOST")  # os.getenv("AFTER")\nsep = "#"; mode = os.getenv("APP_MODE")\n',
  });
  assert.deepEqual(f.foundations.config.code_vars.map((v) => v.name).sort(), [
    "API_HOST",
    "APP_MODE",
    "PORT",
  ]);
  assert.deepEqual(
    f.foundations.config.code_vars.find((v) => v.name === "PORT"),
    { name: "PORT", file: "src/app.js", line: 4 },
  );
  assert.deepEqual(f.foundations.services.dependencies, []);
  assert.equal(
    status(f, "local-service-stand-ins"),
    "N/A",
    f.verdicts["local-service-stand-ins"].evidence,
  );
});

test("env-only-configuration: login steps in CI includes and PowerShell env refs", (t) => {
  const auth = (files) => audit(t, files).foundations.auth;
  const gitlab = auth({
    ".gitlab-ci.yml": "include:\n  - local: ci/deploy.yml\n",
    "ci/deploy.yml": "deploy:\n  script:\n    - aws configure\n",
  });
  assert.deepEqual(
    gitlab.steps.map((s) => [s.file, s.line, s.command, s.source]),
    [["ci/deploy.yml", 3, "aws configure", "ci"]],
  );
  const ps = auth({
    "scripts/login.ps1":
      "docker login -u me -p $env:MY_PASSWORD registry.example.com\n",
  });
  assert.deepEqual(
    ps.steps.map((s) => [s.file, s.env_path]),
    [["scripts/login.ps1", "inline"]],
  );
});

test("env-only-configuration: every outcome from login steps, secret files and secret-looking variables", (t) => {
  const v = (f) => f.verdicts["env-only-configuration"];
  const pass = audit(t, {
    "README.md":
      "# App\n\n## Setup\n\n```sh\ngh auth login\n```\n\nIn a sandbox, set `GH_TOKEN` instead.\n",
    ".github/workflows/ci.yml":
      'on: push\njobs:\n  b:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo "${{ secrets.REG }}" | docker login ghcr.io -u me --password-stdin\n',
    "src/index.js":
      "const key = process.env.STRIPE_API_KEY;\nconst port = process.env.PORT;\n",
    ".env.example": "STRIPE_API_KEY=\n",
  });
  assert.equal(v(pass).status, "Pass", v(pass).evidence);
  assert.equal(v(pass).confidence, "candidate");
  const a = pass.foundations.auth;
  assert.deepEqual(
    [
      a.login_count,
      a.unbacked_count,
      a.secret_var_count,
      a.undeclared_secret_count,
      a.consumer_count,
    ],
    [2, 0, 1, 0, 0],
  );
  assert.deepEqual(
    a.steps.map((s) => [s.file, s.line, s.command, s.env_path]),
    [
      ["README.md", 6, "gh auth login", "documented"],
      [".github/workflows/ci.yml", 6, "docker login", "inline"],
    ],
  );
  assert.deepEqual(a.steps[0].env, {
    name: "GH_TOKEN",
    file: "README.md",
    line: 9,
  });
  assert.match(
    v(pass).evidence,
    /^2\/2 login or secret-file steps have an env path; e\.g\. gh auth login \(GH_TOKEN at README\.md:9\)/,
  );
  assert.equal(status(pass, "declared-configuration"), "Partial");

  const partial = audit(t, {
    "README.md":
      "# App\n\n## Setup\n\n```sh\ngh auth login\n```\n\nIn a sandbox, set `GH_TOKEN` instead.\n\n## Private packages\n\nRun `npm login` before `npm install`.\n",
    "app.py": "import os\ntoken = os.getenv('OPENAI_API_KEY')\n",
  });
  assert.equal(v(partial).status, "Partial", v(partial).evidence);
  assert.equal(
    v(partial).evidence,
    "1/2 login or secret-file steps have an env path; none for npm login (README.md:13); 0/1 secret-looking vars declared, missing OPENAI_API_KEY (app.py:2).",
  );
  assert.equal(
    v(partial).remediation,
    "Document NPM_TOKEN beside npm login (README.md:13), and read it in scripts; declare OPENAI_API_KEY in .env.example; have tooling warn, not crash, when an API is unreachable.",
  );
  assert.equal(status(partial, "declared-configuration"), "N/A");
  assert.match(
    partial.verdicts["declared-configuration"].evidence,
    /; 1 secret-looking ones are Check env-only-configuration's\.$/,
  );
  const apart = audit(t, {
    "README.md":
      "# App\n\n## Setup\n\nRun `gh auth login`.\n\n## CI\n\nCI pushes with GH_TOKEN.\n",
  });
  assert.equal(v(apart).status, "Fail", v(apart).evidence);
  const login = "# App\n\n## Setup\n\nRun `gh auth login`.\n";
  const other = audit(t, {
    "README.md": login,
    "docs/ci.md":
      "# CI\n\n| Job | Notes |\n| --- | --- |\n| GH_TOKEN | pushes tags |\n",
  });
  assert.equal(other.foundations.auth.steps[0].env_path, null);
  assert.equal(v(other).status, "Fail", v(other).evidence);
  const vars = audit(t, {
    "README.md": login,
    "docs/config.md":
      "# Config\n\n| Variable | Use |\n| --- | --- |\n| `GH_TOKEN` | GitHub API |\n",
  });
  assert.deepEqual(vars.foundations.auth.steps[0].env, {
    name: "GH_TOKEN",
    file: "docs/config.md",
    line: 5,
  });
  assert.equal(v(vars).status, "Pass", v(vars).evidence);
  const vault = audit(t, {
    "README.md":
      "# App\n\n## Test\n\n```sh\nop run -- npm test\ngcloud auth login --cred-file=key.json\n```\n",
  });
  assert.deepEqual(
    vault.foundations.auth.steps.map((s) => [s.tool, s.command, s.env_path]),
    [
      ["1password", "op run", null],
      ["gcloud", "gcloud auth login", "inline"],
    ],
  );
  assert.match(v(vault).evidence, /none for op run \(README\.md:6\)/);
  const prose = audit(t, {
    "README.md":
      "# App\n\n## Setup\n\nYou don't need to run `gh auth login`; the CLI reads GH_TOKEN.\n\nThe gh auth login flow opens a browser.\n",
  });
  assert.equal(prose.foundations.auth.login_count, 0);
  assert.equal(v(prose).status, "N/A", v(prose).evidence);
  const undeclared = audit(t, {
    "app.py": "import os\ntoken = os.getenv('SENTRY_AUTH_TOKEN')\n",
  });
  assert.equal(v(undeclared).status, "Partial", v(undeclared).evidence);
  const lone = audit(t, {
    "README.md": login,
    "app.py": "import os\ntoken = os.getenv('SENTRY_AUTH_TOKEN')\n",
    ".env.example": "SENTRY_AUTH_TOKEN=\n",
  });
  assert.equal(v(lone).status, "Partial", v(lone).evidence);

  const fail = audit(t, {
    "README.md":
      "# App\n\n## Setup\n\nRun `aws configure` and enter your keys.\n\nThen run `aws configure set region us-east-1`.\n",
    "scripts/setup.sh":
      "#!/bin/sh\ncp ~/Downloads/key.json config/service-account.json\n",
  });
  assert.equal(v(fail).status, "Fail", v(fail).evidence);
  assert.deepEqual(
    fail.foundations.auth.steps.map((s) => s.command ?? s.secret_file),
    ["aws configure", "config/service-account.json"],
  );
  assert.match(
    v(fail).evidence,
    /^0\/2 login or secret-file steps have an env path; none for aws configure \(README\.md:5\), config\/service-account\.json \(scripts\/setup\.sh:2\)\.$/,
  );
  assert.match(
    v(fail).remediation,
    /^Document AWS_ACCESS_KEY_ID beside aws configure \(README\.md:5\), and one for each other step listed/,
  );
  const file = audit(t, {
    "scripts/setup.sh":
      "#!/bin/sh\ncp ~/Downloads/key.json config/service-account.json\n",
    ".env.example":
      "GOOGLE_APPLICATION_CREDENTIALS=config/service-account.json\n",
  });
  assert.equal(v(file).status, "Pass", v(file).evidence);

  const na = audit(t, {
    "README.md":
      "# App\n\nRun `aws configure list` to check.\n\n```sh\ncp secrets.example.yml secrets.example.yml.bak\n```\n",
    "src/index.js": "const port = process.env.PORT;\n",
    "tests/a.test.js": "process.env.API_TOKEN\n",
  });
  assert.equal(v(na).status, "N/A", v(na).evidence);
  assert.match(
    v(na).evidence,
    /^No login or secret-file steps for developing the repo and no secret-looking variables read in code/,
  );
});

test("env-only-configuration: steps for people installing the repo's own package don't count", (t) => {
  const v = (f) => f.verdicts["env-only-configuration"];
  const withRemote = (files) => {
    const repo = makeRepo({ files, remote: "git@github.com:acme/tool.git" });
    t.after(repo.cleanup);
    return gatherInProcess(repo.root);
  };
  const readme =
    "# Tool\n\n## Install\n\nYou need org access, e.g. `gh auth login`.\n\n```sh\nnpx skills add acme/tool\n```\n\n## Develop\n\n```sh\nnpm ci\n```\n";
  const skills = withRemote({ "README.md": readme });
  assert.deepEqual(
    [
      skills.foundations.auth.step_count,
      skills.foundations.auth.consumer_count,
    ],
    [0, 1],
  );
  assert.equal(skills.foundations.auth.consumer_steps[0].audience, "consumer");
  assert.equal(v(skills).status, "N/A", v(skills).evidence);
  assert.match(
    v(skills).evidence,
    /; 1 for people installing the package left out \(README\.md:5\)\.$/,
  );
  const dev = withRemote({
    "README.md": readme.replace("npm ci", "gh auth login"),
  });
  assert.equal(v(dev).status, "Fail", v(dev).evidence);
  assert.match(v(dev).evidence, /none for gh auth login \(README\.md:14\)/);
  const npm = audit(t, {
    "package.json": pkg({ name: "acme-cli" }),
    "README.md":
      "# acme-cli\n\n## Usage\n\nRun `npm login` for the private registry, then:\n\n```sh\nnpm install -g acme-cli\n```\n",
  });
  assert.equal(v(npm).status, "N/A", v(npm).evidence);
  const other = audit(t, {
    "package.json": pkg({ name: "acme-cli" }),
    "README.md":
      "# acme-cli\n\n## Setup\n\nRun `npm login`, then:\n\n```sh\nnpm install -g acme-helper\n```\n",
  });
  assert.equal(v(other).status, "Fail", v(other).evidence);
});

test("ignore-rules: categories covered, ignored samples and committed files", (t) => {
  const node = {
    "package.json": pkg({ scripts: { build: "tsc" } }),
    "package-lock.json": "{}",
  };
  const partial = audit(t, { ...node, ".gitignore": "node_modules\n.env*\n" });
  assert.equal(status(partial, "ignore-rules"), "Partial");
  assert.match(
    partial.verdicts["ignore-rules"].evidence,
    /env \(\.env\.example ignored\)/,
  );
  assert.deepEqual(partial.foundations.ignore.categories.build.missing, [
    "node: dist/ or build/ or out/ or .next/",
  ]);

  const none = audit(t, { ...node, ".gitignore": "*.log\n" });
  assert.equal(status(none, "ignore-rules"), "Fail");
  assert.match(none.verdicts["ignore-rules"].evidence, /covers 0\/4/);

  const committed = audit(t, {
    ...node,
    ".gitignore": "node_modules/\ndist/\n.DS_Store\n",
    "api/.env": "SECRET=1\n",
  });
  assert.equal(status(committed, "ignore-rules"), "Fail");
  assert.match(
    committed.verdicts["ignore-rules"].evidence,
    /Committed: api\/\.env/,
  );

  const pass = audit(t, {
    "package.json": pkg(),
    ".gitignore": "/node_modules/\n.env\n*.swp\n",
  });
  assert.equal(pass.foundations.ignore.categories.build.applies, false);
  assert.equal(status(pass, "ignore-rules"), "Pass");
});

test("reproducible-workspace: devcontainer, setup script, version pins only, or nothing", (t) => {
  const node = { "package.json": pkg() };
  assert.equal(
    status(
      audit(t, {
        ...node,
        "script/bootstrap": "#!/bin/sh\nnpm ci\nbrew bundle\n",
      }),
      "reproducible-workspace",
    ),
    "Pass",
  );
  for (const cmd of ["npm ci", "pnpm i --frozen-lockfile", "yarn"]) {
    assert.equal(
      status(
        audit(t, { ...node, "bin/setup": `#!/bin/sh\nset -e\n${cmd}\n` }),
        "reproducible-workspace",
      ),
      "Pass",
      cmd,
    );
  }
  assert.equal(
    status(
      audit(t, { ...node, "flake.nix": "{}\n" }),
      "reproducible-workspace",
    ),
    "Pass",
  );
  assert.equal(
    status(
      audit(t, {
        ...node,
        ".github/workflows/copilot-setup-steps.yml": "on: workflow_dispatch\n",
      }),
      "reproducible-workspace",
    ),
    "Pass",
  );
  assert.equal(
    status(audit(t, { ...node, ".nvmrc": "20\n" }), "reproducible-workspace"),
    "Partial",
  );
  assert.equal(
    status(
      audit(t, { ...node, "bin/setup": "#!/bin/sh\necho hello\n" }),
      "reproducible-workspace",
    ),
    "Fail",
  );
});

test("non-interactive-bootstrap: a named setup entry with no prompts passes", (t) => {
  const node = { "package.json": pkg() };
  const nib = (files) =>
    audit(t, { ...node, ...files }).verdicts["non-interactive-bootstrap"];
  const readme = nib({
    "script/setup": "#!/bin/sh\nset -e\nnpm ci\n",
    "README.md": "# App\n\nRun `script/setup` first.\n",
  });
  assert.deepEqual([readme.status, readme.confidence], ["Pass", "final"]);
  assert.match(
    readme.evidence,
    /script\/setup \(script\/setup:1, named at README\.md:3\)/,
  );
  const hook = {
    hooks: {
      SessionStart: [
        {
          hooks: [
            { type: "command", command: '"$CLAUDE_PROJECT_DIR"/script/setup' },
          ],
        },
      ],
    },
  };
  const viaHook = nib({
    "script/setup": "#!/bin/sh\nnpm ci\n",
    ".claude/settings.json": JSON.stringify(hook, null, 2),
  });
  assert.equal(viaHook.status, "Pass");
  assert.match(viaHook.evidence, /named at \.claude\/settings\.json:8/);
  const cursor = nib({
    "script/setup": "#!/bin/sh\nnpm ci\n",
    ".cursor/environment.json": '{\n  "install": "./script/setup"\n}\n',
  });
  assert.equal(cursor.status, "Pass");
  assert.match(
    cursor.evidence,
    /^No prompts in script\/setup \(script\/setup:1, named at \.cursor\/environment\.json:2\), \.cursor\/environment\.json install \(\.cursor\/environment\.json:2\)\.$/,
  );
  const copilot = nib({
    "package.json": pkg({ scripts: { setup: "npm ci" } }),
    ".github/workflows/copilot-setup-steps.yml":
      "jobs:\n  copilot-setup-steps:\n    steps:\n      - uses: actions/setup-node@v4\n      - run: npm run setup\n",
  });
  assert.equal(copilot.status, "Pass", copilot.evidence);
  const make = nib({
    Makefile: "setup: deps\n\ndeps:\n\tnpm ci\n",
    "README.md": "# App\n\n```sh\nmake setup\n```\n",
  });
  assert.match(
    make.evidence,
    /^No prompts in make setup \(Makefile:1, named at README\.md:4\)/,
  );
  const ctx = {
    hooks: {
      SessionStart: [
        { hooks: [{ type: "command", command: "cat docs/CONTEXT.md" }] },
      ],
    },
  };
  assert.equal(
    nib({ ".claude/settings.json": JSON.stringify(ctx) }).status,
    "Fail",
  );
});

test("non-interactive-bootstrap: a package's own setup target runs from its directory", (t) => {
  const root = pkg({
    workspaces: ["packages/*"],
    scripts: { setup: "echo root" },
  });
  const web = pkg({
    name: "web",
    scripts: { setup: "npm ci", bootstrap: "npm run setup" },
  });
  const nib = (files) =>
    audit(t, {
      "package.json": root,
      "packages/web/package.json": web,
      ...files,
    }).verdicts["non-interactive-bootstrap"];
  const cursor = nib({
    ".cursor/environment.json":
      '{\n  "install": "cd packages/web && npm run setup"\n}\n',
  });
  assert.equal(cursor.status, "Pass");
  assert.match(
    cursor.evidence,
    /cd packages\/web && npm run setup \(packages\/web\/package\.json:\d+, named at \.cursor\/environment\.json:2\)/,
  );
  const prefix = nib({
    ".claude/settings.json": JSON.stringify(
      {
        hooks: {
          SessionStart: [
            {
              hooks: [
                {
                  type: "command",
                  command: "npm --prefix packages/web run bootstrap",
                },
              ],
            },
          ],
        },
      },
      null,
      2,
    ),
  });
  assert.equal(prefix.status, "Pass");
  assert.match(
    prefix.evidence,
    /cd packages\/web && npm run bootstrap \(packages\/web\/package\.json:\d+, named at \.claude\/settings\.json:\d+\)/,
  );
});

test("non-interactive-bootstrap: prompt markers, unnamed scripts and Docker-only setups are Partial; docs-only and nothing are Fail", (t) => {
  const node = { "package.json": pkg() };
  const nib = (files) =>
    audit(t, { ...node, ...files }).verdicts["non-interactive-bootstrap"];
  const named = { "README.md": "# App\n\n```sh\n./bin/setup\n```\n" };
  const prompt = nib({
    ...named,
    "bin/setup":
      "#!/bin/bash\nnpm ci\ngh auth login\nsudo apt-get install \\\n  jq\n",
  });
  assert.deepEqual([prompt.status, prompt.confidence], ["Partial", "final"]);
  assert.match(
    prompt.evidence,
    /^bin\/setup prompts \("gh auth login" at bin\/setup:3, "apt-get install without -y" at bin\/setup:4\); a cloud agent has no terminal to answer\.$/,
  );
  assert.match(
    prompt.remediation,
    /^Make bin\/setup non-interactive: add -y \/ --yes, drop interactive logins/,
  );
  const deep = nib({
    Makefile: "setup:\n\t./script/bootstrap\n",
    "script/bootstrap": "#!/bin/sh\nnpm ci\naws configure\n",
    "README.md": "# App\n\n`make setup`\n",
  });
  assert.match(
    deep.evidence,
    /^make setup prompts \("aws configure" at script\/bootstrap:3\)/,
  );
  const login = nib({
    ...named,
    "bin/setup": "#!/bin/bash\nnpm ci\ngh auth login\n",
  });
  assert.deepEqual([login.status, login.confidence], ["Partial", "final"]);
  assert.match(
    login.evidence,
    /^bin\/setup prompts \("gh auth login" at bin\/setup:3\)/,
  );
  assert.equal(
    nib({
      ...named,
      "bin/setup":
        '#!/bin/bash\nnpm ci\necho "$GH_TOKEN" | gh auth login --with-token\n',
    }).status,
    "Pass",
  );
  const guarded = nib({
    ...named,
    "bin/setup":
      "#!/bin/bash\nnpm ci\nif [ -t 0 ]; then read -rp 'Name? ' n; fi\n",
  });
  assert.deepEqual(
    [guarded.status, guarded.confidence],
    ["Partial", "candidate"],
  );
  assert.match(guarded.evidence, /checks for a terminal or CI/);
  const unnamed = nib({ "script/setup": "#!/bin/sh\nnpm ci\n" });
  assert.equal(unnamed.status, "Partial");
  assert.match(
    unnamed.evidence,
    /^script\/setup \(script\/setup:1\) installs the toolchain, but no README/,
  );
  const docker = nib({
    ".devcontainer/devcontainer.json":
      '{\n  "postCreateCommand": "npm ci"\n}\n',
  });
  assert.deepEqual([docker.status, docker.confidence], ["Partial", "final"]);
  assert.match(
    docker.evidence,
    /^Setup only through Docker \(\.devcontainer\/devcontainer\.json postCreateCommand \(\.devcontainer\/devcontainer\.json:2\)\)/,
  );
  assert.equal(
    nib({
      Dockerfile: "FROM node:20\nRUN npm ci\n",
      "README.md": "# App\n\n```sh\nnpm install\n```\n",
    }).status,
    "Partial",
  );
  const devc = nib({
    "script/setup": "#!/bin/sh\nnpm ci\n",
    ".devcontainer/devcontainer.json":
      '{ "postCreateCommand": "bash script/setup" }\n',
  });
  assert.match(
    devc.evidence,
    /^No prompts in script\/setup \(script\/setup:1, named at \.devcontainer\/devcontainer\.json:1\)/,
  );
  const cursor = nib({
    ".cursor/environment.json": '{\n  "install": "npm ci"\n}\n',
  });
  assert.deepEqual([cursor.status, cursor.confidence], ["Partial", "final"]);
  assert.match(
    cursor.evidence,
    /^Setup lives only in \.cursor\/environment\.json install \(\.cursor\/environment\.json:2\), which calls no tracked setup script or setup target; other harnesses can't call it\.$/,
  );
  assert.match(
    cursor.remediation,
    /^Move the install steps into script\/setup .*call it from \.cursor\/environment\.json install/,
  );
  const copilot = nib({
    ".github/workflows/copilot-setup-steps.yml":
      "jobs:\n  copilot-setup-steps:\n    steps:\n      - uses: actions/setup-node@v4\n      - run: npm ci\n",
  });
  assert.equal(copilot.status, "Partial");
  assert.match(
    copilot.evidence,
    /^Setup lives only in \.github\/workflows\/copilot-setup-steps\.yml /,
  );
  assert.equal(
    nib({
      "script/lint.sh": "#!/bin/sh\necho lint\n",
      ".cursor/environment.json":
        '{ "install": "npm ci && ./script/lint.sh" }\n',
    }).status,
    "Partial",
  );
  assert.match(
    nib({
      "script/setup": "#!/bin/sh\nnpm ci\n",
      ".cursor/environment.json": '{ "install": "npm ci" }\n',
    }).evidence,
    /^script\/setup \(script\/setup:1\) installs the toolchain, but no README/,
  );
  const docs = nib({
    "README.md":
      "# App\n\n## Getting started\n\n```sh\nnpm install\nnpm start\n```\n",
  });
  assert.deepEqual([docs.status, docs.confidence], ["Fail", "final"]);
  assert.match(
    docs.evidence,
    /^Setup only as documented commands \(README\.md:6 "npm install"\); no tracked setup script/,
  );
  const fail = nib({});
  assert.equal(fail.status, "Fail");
  assert.match(fail.remediation, /^Add script\/setup/);
});

test("non-interactive-bootstrap: a setup must install every toolchain the manifests declare", (t) => {
  const repo = {
    "package.json": pkg(),
    "go.mod": "module example.com/app\n\ngo 1.22\n",
  };
  const setup = (body) => ({
    "script/setup": `#!/bin/sh\n${body}\n`,
    ".claude/settings.json": JSON.stringify(
      {
        hooks: {
          SessionStart: [
            { hooks: [{ type: "command", command: "./script/setup" }] },
          ],
        },
      },
      null,
      2,
    ),
  });
  const nib = (files) =>
    audit(t, { ...repo, ...files }).verdicts["non-interactive-bootstrap"];
  assert.equal(nib(setup("npm ci && go mod download")).status, "Pass");
  assert.equal(
    nib({
      ...setup("mise install"),
      ".tool-versions": "nodejs 20.11.0\ngolang 1.22.1\n",
    }).status,
    "Pass",
  );
  assert.equal(nib(setup("devbox install")).status, "Pass");
  const steps =
    "jobs:\n  copilot-setup-steps:\n    steps:\n      - uses: actions/setup-node@v4\n      - uses: actions/setup-go@v5\n      - run: ./script/setup\n";
  assert.equal(
    nib({
      "script/setup": "#!/bin/sh\nnpm ci\n",
      ".github/workflows/copilot-setup-steps.yml": steps,
    }).status,
    "Pass",
  );
  const half = nib(setup("npm ci"));
  assert.deepEqual([half.status, half.confidence], ["Partial", "candidate"]);
  assert.match(
    half.evidence,
    /^script\/setup \(script\/setup:1, named at \.claude\/settings\.json:\d+\) installs node, not go \(inventory\.ecosystems\.detected\)\.$/,
  );
  assert.match(half.remediation, /^Install go in script\/setup too/);
  assert.match(
    nib(setup("pip install pre-commit")).evidence,
    /installs no detected toolchain, not node, go/,
  );
  assert.equal(
    nib({
      ...setup("npm ci && go mod download"),
      "tools/a.py": "print(1)\n",
      "tools/b.py": "print(2)\n",
    }).status,
    "Pass",
  );
});

test("non-interactive-bootstrap: a setup that only runs brew is macOS-only", (t) => {
  const repo = {
    "package.json": pkg(),
    "README.md": "# App\n\n```sh\nbin/setup\n```\n",
    Brewfile: 'brew "node"\n',
  };
  const nib = (files) =>
    audit(t, { ...repo, ...files }).verdicts["non-interactive-bootstrap"];
  const mac = nib({ "bin/setup": "#!/bin/sh\nset -e\nbrew bundle\n" });
  assert.deepEqual([mac.status, mac.confidence], ["Partial", "final"]);
  assert.match(
    mac.evidence,
    /^macOS-only setup: bin\/setup \(bin\/setup:1, named at README\.md:4\) installs only with brew \(bin\/setup:3 "brew bundle"\) and never checks the OS/,
  );
  assert.match(mac.remediation, /^Branch bin\/setup on the OS/);
  assert.match(
    nib({ "bin/setup": "#!/bin/sh\necho ready\n" }).evidence,
    /^macOS-only setup: .*\(Brewfile:1\)/,
  );
  const both = nib({
    "bin/setup":
      '#!/bin/sh\nif [ "$(uname)" = Darwin ]; then\n  brew bundle\nelse\n  sudo apt-get install -y nodejs\nfi\n',
  });
  assert.equal(both.status, "Pass", both.evidence);
});

test("local-service-stand-ins: stand-ins missing, undocumented, or docs describe mocks", (t) => {
  const deps = {
    "go.mod":
      "module x\n\nrequire (\n\tgithub.com/redis/go-redis/v9 v9.0.0\n\tgithub.com/lib/pq v1.10.0\n)\n",
    "go.sum": "",
  };
  const fail = audit(t, { ...deps, "README.md": README() });
  assert.equal(status(fail, "local-service-stand-ins"), "Fail");
  assert.deepEqual(
    fail.foundations.services.dependencies.map((d) => d.service),
    ["redis", "postgres"],
  );

  const mocks = audit(t, {
    ...deps,
    "README.md": README("Tests use an in-memory fake for the database.\n"),
  });
  assert.equal(status(mocks, "local-service-stand-ins"), "Partial");
  assert.match(
    mocks.verdicts["local-service-stand-ins"].evidence,
    /docs describe mocks/,
  );

  const compose = "services:\n  cache:\n    image: redis:7\n";
  const undocumented = audit(t, {
    ...deps,
    "README.md": README(),
    "docker-compose.yml": compose,
  });
  assert.equal(status(undocumented, "local-service-stand-ins"), "Partial");
  assert.match(
    undocumented.verdicts["local-service-stand-ins"].evidence,
    /none for postgres/,
  );

  const partialDocs = audit(t, {
    ...deps,
    "README.md": README("Start services with `docker compose up -d`.\n"),
    "docker-compose.yml": `${compose}  db:\n    image: postgres:16\n`,
  });
  assert.equal(status(partialDocs, "local-service-stand-ins"), "Pass");

  const viaMake = audit(t, {
    ...deps,
    "README.md": README("Run `make up` to start Redis and Postgres.\n"),
    Makefile: "up:\n\tdocker compose up -d\n",
    "docker-compose.yml": `${compose}  db:\n    image: pgvector/pgvector:pg16\n`,
  });
  assert.equal(status(viaMake, "local-service-stand-ins"), "Pass");
  assert.match(
    viaMake.verdicts["local-service-stand-ins"].evidence,
    /started per README\.md:18/,
  );

  const tc = audit(t, {
    "package.json": pkg({
      devDependencies: { "@testcontainers/postgresql": "^10" },
    }),
    "src/db.js": "connect(process.env.DATABASE_URL)\n",
    "README.md": README(
      "Integration tests start Postgres with Testcontainers.\n",
    ),
  });
  assert.equal(status(tc, "local-service-stand-ins"), "Pass");
});

const DEV_GUIDE =
  "# Development\n\n```sh\nnpm install\nnpm run build\nnpm test\nnpm run lint\n```\n";
const BUILD_REPO = {
  "docs/DEVELOPMENT.md": DEV_GUIDE,
  "package.json": pkg({
    scripts: {
      build: "tsc",
      test: "node --test",
      lint: "eslint .",
      all: "npm run build && npm test",
    },
  }),
};
const workflow = (run) =>
  `on: [push]\njobs:\n  ci:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: ${run}\n`;

test("development-guide: a documented build that CI runs (directly or via a script) passes", (t) => {
  const direct = audit(t, {
    ...BUILD_REPO,
    ".github/workflows/ci.yml": workflow("pnpm build"),
  });
  assert.equal(direct.doc_signals.build_ci.status, "match");
  assert.equal(status(direct, "development-guide"), "Pass");

  const nested = audit(t, {
    ...BUILD_REPO,
    ".github/workflows/ci.yml": workflow("npm run all"),
  });
  assert.equal(nested.doc_signals.build_ci.status, "match");
});

test("development-guide: Partial when CI builds differently or not at all", (t) => {
  const other = audit(t, {
    ...BUILD_REPO,
    ".github/workflows/ci.yml": workflow(
      "|\n          npm ci\n          cargo build --release",
    ),
  });
  assert.equal(other.doc_signals.build_ci.status, "differs");
  assert.equal(status(other, "development-guide"), "Partial");
  assert.match(
    other.verdicts["development-guide"].evidence,
    /build "npm run build" \(docs\/DEVELOPMENT\.md:5\) not run in CI; CI builds with "cargo build --release"/,
  );

  const noBuild = audit(t, {
    ...BUILD_REPO,
    ".github/workflows/ci.yml": workflow("npm test"),
  });
  assert.equal(status(noBuild, "development-guide"), "Partial");
  assert.match(
    noBuild.verdicts["development-guide"].evidence,
    /CI runs no build step/,
  );
});

test("development-guide: no CI or no documented build leaves the verdict alone", (t) => {
  const noCi = audit(t, BUILD_REPO);
  assert.equal(noCi.doc_signals.build_ci.status, "no-ci");
  assert.equal(status(noCi, "development-guide"), "Pass");

  const undocumented = audit(t, {
    ...BUILD_REPO,
    "docs/DEVELOPMENT.md":
      "# Development\n\n```sh\nnpm install\nnpm test\nnpm run lint\n```\n",
    ".github/workflows/ci.yml": workflow("npm test"),
  });
  assert.equal(undocumented.doc_signals.build_ci.status, "not-documented");
  assert.equal(status(undocumented, "development-guide"), "Pass");
});

test("development-guide: tool builds compare by subcommand and wrappers normalize", (t) => {
  const f = audit(t, {
    "docs/DEVELOPMENT.md":
      "# Development\n\n```sh\n./mvnw -B package\nmvn test\nmvn verify\n```\n",
    "pom.xml": "<project/>\n",
    ".gitlab-ci.yml": "build:\n  script:\n    - mvn -B -DskipTests package\n",
  });
  assert.equal(f.doc_signals.build_ci.status, "match");
  assert.equal(f.doc_signals.build_ci.matched[0].path, ".gitlab-ci.yml");
});

test("smoke-tests and hands-on-run-path share one start-command detector", (t) => {
  const repo = makeRepo({
    files: {
      "package.json": JSON.stringify({
        name: "a",
        bin: { a: "scripts/cli.mjs" },
      }),
      "scripts/cli.mjs": "console.log(1);\n",
      "docs/DEVELOPMENT.md":
        "# Dev\n\n## Run\n\n```bash\nnpm install\nnode scripts/cli.mjs\n```\n",
    },
  });
  t.after(repo.cleanup);
  const f = gatherInProcess(repo.root);
  assert.equal(f.verdicts["smoke-tests"].status, "Partial");
  assert.match(
    f.verdicts["smoke-tests"].evidence,
    /run command docs\/DEVELOPMENT\.md:7/,
  );
  const both = gatherInProcess(repo.root);
  assert.match(
    both.verdicts["hands-on-run-path"].evidence,
    /start docs\/DEVELOPMENT\.md:7/,
  );
});

test("ruby, php and bun file runs are start commands; a docs cd to an absolute path drops the command, and a home or variable path isn't a repo folder", (t) => {
  const dev = (cmd) => `# Dev\n\n## Run\n\n\`\`\`bash\n${cmd}\n\`\`\`\n`;
  const starts = (files, cmd) => {
    const repo = makeRepo({
      files: { ...files, "docs/DEVELOPMENT.md": dev(cmd) },
    });
    t.after(repo.cleanup);
    return (gatherInProcess(repo.root).foundations.start_commands ?? [])
      .filter((c) => c.resolves)
      .map((c) => c.command);
  };
  for (const [file, cmd] of [
    ["app.rb", "ruby app.rb"],
    ["public/index.php", "php public/index.php"],
    ["server.ts", "bun server.ts"],
    ["main.ts", "deno run main.ts"],
  ]) {
    assert.deepEqual(starts({ [file]: "x\n" }, cmd), [cmd], cmd);
  }
  assert.deepEqual(
    starts({ "app.py": "x\n", "tmp/app.py": "x\n" }, "cd /tmp\npython app.py"),
    [],
  );
  assert.deepEqual(
    starts(
      { "tmp/app.py": "x\n", "~/tmp/app.py": "x\n" },
      "cd ~/tmp\npython app.py",
    ),
    [],
  );
  const pkg = {
    "package.json": JSON.stringify({ scripts: { start: "node index.js" } }),
  };
  for (const cd of [
    '"$REPO_ROOT"',
    "$(git rev-parse --show-toplevel)",
    "~/code/myapp",
  ])
    assert.deepEqual(starts(pkg, `cd ${cd}\nnpm start`), ["npm start"], cd);
  assert.deepEqual(starts({ "tmp/app.py": "x\n" }, "cd tmp\npython app.py"), [
    "python app.py",
  ]);
});

test("an interpreter running a repo file is a start command for smoke-tests and hands-on-run-path", (_t) => {
  const dev = (cmd) =>
    `# Dev\n\n## Run\n\n\`\`\`bash\npip install -r requirements.txt\n${cmd}\n\`\`\`\n`;
  const files = {
    "requirements.txt": "flask\n",
    "app.py": "print(1)\n",
    "src/main.go": "package main\n",
    "server/app.py": "print(2)\n",
    "web/server.js": "console.log(1);\n",
    "tests/test_x.py": "def test(): pass\n",
    "setup.py": "x\n",
    "tools/lint.py": "x\n",
    "extras/profiling/run.py": "x\n",
    "manage.py": "x\n",
    "server.py": "x\n",
    "run.py": "x\n",
    "bot.py": "x\n",
    "src/myapp/server.py": "x\n",
  };
  const run = (cmd) => {
    const repo = makeRepo({
      files: { ...files, "docs/DEVELOPMENT.md": dev(cmd) },
    });
    try {
      return gatherInProcess(repo.root);
    } finally {
      repo.cleanup();
    }
  };
  const starts = (f) =>
    (f.foundations.start_commands ?? [])
      .filter((c) => c.resolves)
      .map((c) => c.command);
  for (const cmd of [
    "python app.py",
    "python3 -u app.py --port 8000",
    "go run src/main.go",
    "cd server\npython app.py",
    "cd web && node server.js",
    "python server.py",
    "python run.py",
    "python bot.py",
    "python src/myapp/server.py",
  ]) {
    const f = run(cmd);
    assert.equal(f.verdicts["smoke-tests"].status, "Partial", cmd);
    assert.match(
      f.verdicts["hands-on-run-path"].evidence,
      /^start docs\/DEVELOPMENT\.md:/,
      cmd,
    );
  }
  for (const cmd of [
    "python -m pytest tests/test_x.py",
    "python -c print(1)",
    "python hello.py --count=3",
    "python ../outside/evil.py",
    "python setup.py install",
    "python tools/lint.py",
    "python extras/profiling/run.py",
    "python manage.py migrate",
  ]) {
    assert.deepEqual(starts(run(cmd)), [], cmd);
  }
  assert.deepEqual(starts(run("npm run build\nnode dist/index.js")), [
    "node dist/index.js",
  ]);
});
test("smoke-tests: app-launch vs e2e-only vs nothing", () => {
  const signals = (o = {}) => ({
    playwright_configs: [],
    cypress_configs: [],
    healthchecks: [],
    smoke_test_files: { count: 0, sample: [] },
    ci_probes: [],
    doc_commands: { smoke: [] },
    ...o,
  });
  const tests = (o = {}, dirs = {}) => ({
    smoke_directories: [],
    e2e_directories: [],
    smoke_signals: signals(o),
    ...dirs,
  });
  assert.equal(
    st(
      "smoke-tests",
      guardrailFacts({
        tests: tests({
          playwright_configs: [
            { path: "playwright.config.ts", web_server: true },
          ],
        }),
      }),
    ),
    "Pass",
  );
  assert.equal(
    st(
      "smoke-tests",
      guardrailFacts({
        tests: tests({ ci_probes: [".github/workflows/ci.yml:12"] }),
      }),
    ),
    "Pass",
  );
  assert.equal(
    st(
      "smoke-tests",
      guardrailFacts({
        tests: tests({
          doc_commands: { smoke: [{ file: "AGENTS.md", line: 3 }] },
        }),
      }),
    ),
    "Pass",
  );
  assert.equal(
    st(
      "smoke-tests",
      guardrailFacts({
        tests: tests(),
        runners: [
          { file: "Makefile", targets: { "smoke-test": "./smoke.sh" } },
        ],
      }),
    ),
    "Pass",
  );
  assert.equal(
    st(
      "smoke-tests",
      guardrailFacts({
        tests: tests({
          playwright_configs: [
            { path: "playwright.config.ts", web_server: false },
          ],
        }),
      }),
    ),
    "Partial",
  );
  assert.equal(
    st(
      "smoke-tests",
      guardrailFacts({ tests: tests({ healthchecks: ["Dockerfile:9"] }) }),
    ),
    "Partial",
  );
  const started = (resolves) => ({
    ...guardrailFacts({ tests: tests() }),
    foundations: {
      start_commands: [
        { file: "HACKING.md", line: 4, command: "npm start", resolves },
      ],
    },
  });
  assert.equal(st("smoke-tests", started(true)), "Partial");
  assert.match(
    verdictFor("smoke-tests", started(true)).evidence,
    /run command HACKING\.md:4/,
  );
  assert.equal(st("smoke-tests", started(false)), "Fail");
  assert.equal(
    st(
      "smoke-tests",
      guardrailFacts({ tests: tests({}, { e2e_directories: ["e2e"] }) }),
    ),
    "Partial",
  );
  const fail = verdictFor("smoke-tests", guardrailFacts({ tests: tests() }));
  assert.deepEqual([fail.status, fail.confidence], ["Fail", "candidate"]);
});

test("check development-guide: dev-guide commands resolved against task runners (candidate)", () => {
  const dev = (resolved_count, unresolved_count) => [
    {
      path: "docs/DEV.md",
      command_count: resolved_count + unresolved_count,
      resolved_count,
      resolved_samples: [],
      unresolved: Array.from({ length: unresolved_count }, () => ({
        line: 7,
        command: "make nope",
      })),
      unresolved_count,
    },
  ];
  const v = verdictOf("development-guide", {
    "doc_signals.development": dev(3, 1),
  });
  assert.equal(v.status, "Partial");
  assert.match(v.evidence, /docs\/DEV\.md:7 "make nope"/);
  assert.equal(
    statusOf("development-guide", { "doc_signals.development": dev(2, 0) }),
    "Partial",
  );
  assert.equal(
    statusOf("development-guide", { "doc_signals.development": dev(0, 2) }),
    "Fail",
  );
  assert.equal(
    statusOf("development-guide", { "doc_signals.development": [] }),
    "Fail",
  );
});

test("Check reproducible-workspace: containers count as a reproducible workspace unless production-only", (t) => {
  const app = {
    "package.json": pkg(),
    "package-lock.json": "{}\n",
    ".nvmrc": "26\n",
  };
  const check7 = (files) =>
    audit(t, { ...app, ...files }).verdicts["reproducible-workspace"];
  const pass = (files) => {
    const v = check7(files);
    assert.equal(v.status, "Pass", v.evidence);
    assert.equal(v.confidence, "final");
  };
  const prodOnly = (files, marker) => {
    const v = check7(files);
    assert.equal(v.status, "Partial", v.evidence);
    assert.equal(v.confidence, "candidate");
    assert.match(v.evidence, marker);
    assert.match(v.remediation, /dev stage|compose service/);
  };

  pass({
    Dockerfile:
      'FROM node:26-slim\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci\nCOPY . .\nCMD ["npm", "start"]\n',
  });
  pass({
    Dockerfile:
      "FROM node:26 AS dev\nRUN npm ci\n\nFROM node:26-slim\nCOPY --from=dev /app/dist ./dist\n",
  });
  pass({ "compose.yaml": "services:\n  app:\n    build: .\n" });
  pass({
    "docker-compose.yml":
      "services:\n  app:\n    image: node:26\n    volumes:\n      - .:/app\n",
  });

  prodOnly(
    { Dockerfile: "FROM node:26-slim\nCOPY . .\nRUN npm ci --omit=dev\n" },
    /pins node:26-slim.*--omit=dev/,
  );
  prodOnly(
    {
      Dockerfile:
        "FROM node:26-slim\nENV NODE_ENV=production\nCOPY . .\nRUN npm ci\n",
    },
    /NODE_ENV=production/,
  );
  prodOnly(
    {
      Dockerfile:
        'FROM node:26 AS build\nRUN npm ci && npm run build\n\nFROM node:26-slim\nCOPY --from=build /app/dist ./dist\nCMD ["node", "dist/index.js"]\n',
    },
    /COPY --from/,
  );
  prodOnly(
    {
      Dockerfile:
        "FROM python:3.13-slim\nCOPY . .\nRUN pip install -r requirements.txt\n",
    },
    /pip install without dev/,
  );
});

test("Check reproducible-workspace: a compose service counts when it builds or mounts the repo, not a datastore's files", (t) => {
  const app = {
    "package.json": pkg(),
    "package-lock.json": "{}\n",
    ".nvmrc": "26\n",
  };
  const check7 = (compose) =>
    audit(t, { ...app, "docker-compose.yml": compose }).verdicts[
      "reproducible-workspace"
    ];
  const pg =
    "services:\n  db:\n    image: postgres:16\n    volumes:\n      - ./db/init.sql:/docker-entrypoint-initdb.d/init.sql\n      - ./data:/var/lib/postgresql/data\n";
  assert.equal(check7(pg).status, "Partial");
  assert.equal(
    check7(
      "services:\n  db:\n    image: docker.io/bitnami/redis:7\n    volumes:\n      - ./redis.conf:/etc/redis.conf\n",
    ).status,
    "Partial",
  );
  assert.equal(
    check7(
      "services:\n  app:\n    image: node:20\n    volumes:\n      - ./src:/app/src\n",
    ).status,
    "Pass",
  );
  assert.equal(
    check7(
      `${pg}  app:\n    image: node:20\n    volumes:\n      - type: bind\n        source: .\n        target: /app\n`,
    ).status,
    "Pass",
  );
  assert.equal(
    check7(
      "services:\n  db:\n    image: postgres:16\n    volumes:\n      - .:/repo\n",
    ).status,
    "Pass",
  );
  for (const image of [
    "bitnami/postgresql:16",
    "bitnami/mongodb:7",
    "mcr.microsoft.com/mssql/server:2022-latest",
    "amazon/dynamodb-local",
    "nginx:1.27",
  ]) {
    assert.equal(
      check7(
        `services:\n  svc:\n    image: ${image}\n    volumes:\n      - ./config:/etc/config\n`,
      ).status,
      "Partial",
      image,
    );
  }
  for (const src of ["${PWD}", "$PWD", "${PWD:-.}"]) {
    assert.equal(
      check7(
        `services:\n  app:\n    image: node:22\n    volumes:\n      - ${src}:/app\n`,
      ).status,
      "Pass",
      src,
    );
  }
});

test("Check reproducible-workspace: service-only compose files and vendored or fixture Dockerfiles don't count", (t) => {
  const app = {
    "package.json": pkg(),
    "package-lock.json": "{}\n",
    ".nvmrc": "26\n",
  };
  for (const files of [
    { "compose.yaml": "services:\n  db:\n    image: postgres:16\n" },
    { "vendor/lib/Dockerfile": "FROM node:26\nRUN npm ci\n" },
    { "testdata/Dockerfile": "FROM node:26\nRUN npm ci\n" },
  ]) {
    const v = audit(t, { ...app, ...files }).verdicts["reproducible-workspace"];
    assert.equal(v.status, "Partial", JSON.stringify(files));
    assert.match(v.evidence, /^Only version pins/);
  }
});
