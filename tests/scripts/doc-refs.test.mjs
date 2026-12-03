import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT, makeRepo, gatherInProcess } from "./helpers.mjs";
import {
  checkRefs,
  namedRefs,
} from "../../ai-repo-readiness-audit/scripts/lib/detectors/doc-refs.mjs";
import { taskRunnersIn } from "../../ai-repo-readiness-audit/scripts/lib/detectors/inventory.mjs";
import { check as docPathsResolve } from "../../ai-repo-readiness-audit/scripts/lib/checks/doc-paths-resolve.mjs";

const START = process.cwd();
const FIXTURES = join(REPO_ROOT, "tests/scripts/fixtures/doc-refs");
const JUDGE_INPUT = join(
  REPO_ROOT,
  "ai-repo-readiness-audit/scripts/docs-judge-input.mjs",
);

function brokenHere(t, doc, text) {
  process.chdir(REPO_ROOT);
  t.after(() => process.chdir(START));
  const refs = checkRefs(doc, text, taskRunnersIn("."));
  return {
    checked: refs.length,
    broken: refs.filter((r) => !r.found).map((r) => `${r.kind} ${r.ref}`),
  };
}

test("Check doc-paths-resolve: a file name without a folder that isn't in the repo keeps Pass and N/A candidates", (t) => {
  const audit = (files) => {
    const repo = makeRepo({
      files: { "package.json": '{"name":"app"}\n', ...files },
    });
    t.after(repo.cleanup);
    return gatherInProcess(repo.root);
  };
  const v = (f) => [
    f.verdicts["doc-paths-resolve"].status,
    f.verdicts["doc-paths-resolve"].confidence,
  ];
  const copy =
    "# App\n\nCopy `config.example.yml` to `.env`, then run `npm start`.\n";
  const none = audit({ "README.md": copy });
  assert.deepEqual(
    none.wayfinding.docs_refs.missing_names.map((n) => n.ref),
    ["config.example.yml", ".env"],
  );
  assert.deepEqual(v(none), ["N/A", "candidate"]);
  assert.match(
    none.verdicts["doc-paths-resolve"].evidence,
    /README\.md:3 `config\.example\.yml`/,
  );
  const pass = audit({
    "README.md": `${copy}\nThe server is \`src/app.js\`.\n`,
    "src/app.js": "1\n",
  });
  assert.deepEqual(v(pass), ["Pass", "candidate"]);
  const tracked = audit({
    "README.md": "# App\n\nEdit `config.example.yml`, as in `src/app.js`.\n",
    "conf/config.example.yml": "a: 1\n",
    "src/app.js": "1\n",
  });
  assert.deepEqual(
    [tracked.wayfinding.docs_refs.missing_names, v(tracked)],
    [[], ["Pass", "final"]],
  );
  const code = audit({
    "README.md":
      "# App\n\nCall `console.log` or `os.path` in a `.md` or `.mjs` file, see `src/app.js`.\n",
    "src/app.js": "1\n",
  });
  assert.deepEqual(
    [code.wayfinding.docs_refs.missing_names, v(code)],
    [[], ["Pass", "final"]],
  );
});

test("Check doc-paths-resolve: build files and more file types count as file names; products, methods and home dotfiles don't", (t) => {
  const audit = (files) => {
    const repo = makeRepo({
      files: {
        "package.json": '{"name":"app"}\n',
        "src/app.js": "1\n",
        ...files,
      },
    });
    t.after(repo.cleanup);
    return {
      f: gatherInProcess(repo.root),
      root: repo.root,
    };
  };
  const missing = (files) =>
    audit(files).f.wayfinding.docs_refs.missing_names.map((n) => n.ref);
  const doc = (names) =>
    `# App\n\nSee \`src/app.js\`. ${names.map((n) => `\`${n}\``).join(", ")}.\n`;
  const kinds = [
    "Makefile",
    "Dockerfile.dev",
    "LICENSE",
    "App.vue",
    "theme.scss",
    "data.csv",
    "demo.ipynb",
    "schema.graphql",
    "cert.pem",
    "main.c",
    "config.json5",
    ".env",
  ];
  assert.deepEqual(missing({ "README.md": doc(kinds) }), kinds);
  const words = ["Node.js", "Vue.js", ".NET", ".then", ".bashrc"];
  const prose = audit({ "README.md": doc(words) }).f;
  assert.deepEqual(
    [
      prose.wayfinding.docs_refs.missing_names,
      prose.verdicts["doc-paths-resolve"].status,
      prose.verdicts["doc-paths-resolve"].confidence,
    ],
    [[], "Pass", "final"],
  );
  assert.deepEqual(
    missing({
      "README.md": doc(["Makefile"]),
      "vendor/lib/Makefile": "all:\n",
    }),
    ["Makefile"],
  );
  assert.deepEqual(
    missing({ "README.md": doc(["Makefile"]), Makefile: "all:\n" }),
    [],
  );
  const scaffold =
    "# App\n\nSee `src/app.js`.\n\n## New project\n\n```bash\nnpm create vite@latest my-app\n```\n\nEdit `vite.config.ts`.\n";
  assert.deepEqual(missing({ "README.md": scaffold }), []);
  const many = Array.from({ length: 25 }, (_, i) => `f${i}.yml`);
  const { f: lots, root } = audit({ "README.md": doc(many) });
  assert.deepEqual(
    [
      lots.wayfinding.docs_refs.missing_names.length,
      lots.wayfinding.docs_refs.missing_names_count,
    ],
    [20, 25],
  );
  assert.match(
    lots.verdicts["doc-paths-resolve"].evidence,
    /25 file names without a folder aren't in the repo/,
  );
  const input = execFileSync(process.execPath, [JUDGE_INPUT, "README.md"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.match(input, /NOT FOUND {2}line 3 {2}name {2}f0\.yml/);
});

test("Check doc-paths-resolve: a name or path first named in a scaffolded section is still checked where it's named again; links reach build files", (t) => {
  const audit = (files) => {
    const repo = makeRepo({
      files: {
        "package.json": '{"name":"app"}\n',
        "src/app.js": "1\n",
        ...files,
      },
    });
    t.after(repo.cleanup);
    return gatherInProcess(repo.root).wayfinding.docs_refs;
  };
  const doc = (ref) =>
    `# App\n\n## New project\n\n\`\`\`bash\nnpm create vite@latest my-app\n\`\`\`\n\nEdit \`${ref}\`.\n\n## This repo\n\nSee \`src/app.js\` and \`${ref}\`.\n`;
  assert.deepEqual(
    audit({ "README.md": doc("vite.config.ts") }).missing_names.map((n) => [
      n.ref,
      n.line,
    ]),
    [["vite.config.ts", 13]],
  );
  assert.deepEqual(
    audit({ "README.md": doc("src/main.ts") }).broken.map((b) => [
      b.ref,
      b.line,
    ]),
    [["src/main.ts", 13]],
  );
  const link = audit({
    "README.md": "# App\n\nSee `src/app.js` and the [Makefile](Makefile).\n",
  });
  assert.deepEqual(
    link.broken.map((b) => [b.kind, b.ref]),
    [["link", "Makefile"]],
  );
  for (const [text, ref] of [
    ["[make](./Makefile)", "Makefile"],
    ["[cfg](./vite.config.ts)", "vite.config.ts"],
    ["[make](Makefile#L3)", "Makefile"],
  ]) {
    assert.deepEqual(
      audit({
        "README.md": `# App\n\nSee \`src/app.js\` and ${text}.\n`,
      }).broken.map((b) => [b.kind, b.ref]),
      [["link", ref]],
      text,
    );
  }
  assert.deepEqual(
    audit({
      "README.md": "# App\n\nSee `src/app.js` and the [Makefile](Makefile).\n",
      Makefile: "all:\n",
    }).broken,
    [],
  );
});

test("this repo's current key docs have no broken references", (t) => {
  for (const doc of [
    "README.md",
    "AGENTS.md",
    "CONTRIBUTING.md",
    "docs/DEVELOPMENT.md",
    "docs/ARCHITECTURE.md",
  ]) {
    const { checked, broken } = brokenHere(
      t,
      doc,
      readFileSync(join(REPO_ROOT, doc), "utf8"),
    );
    assert.ok(checked > 0, doc);
    assert.deepEqual(broken, [], doc);
  }
});

test("older README and ARCHITECTURE versions flag their renamed paths", (t) => {
  const old = (name) => readFileSync(join(FIXTURES, `${name}.txt`), "utf8");
  assert.deepEqual(
    brokenHere(t, "README.md", old("README-031cf8e.md")).broken.sort(),
    [
      "link ai-readiness/SKILL.md",
      "link docs/checklist.md",
      "path docs/ai-native-audit.md",
      "path docs/checklist.md",
    ],
  );
  assert.deepEqual(
    brokenHere(t, "README.md", old("README-27c8604.md")).broken.sort(),
    [
      "link ai-readiness/SKILL.md",
      "link ai-readiness/checklist.md",
      "path ai-readiness/checklist.md",
      "path docs/ai-native-audit.md",
    ],
  );
  assert.deepEqual(
    brokenHere(
      t,
      "docs/ARCHITECTURE.md",
      old("ARCHITECTURE-aecc99f.md"),
    ).broken.sort(),
    [
      "path docs/ai-native-remediation.md",
      "path references/01-triage.md",
      "path references/02-remediate.md",
      "path references/04-checks.md",
      "path references/04-verdicts.md",
      "path scripts/lib/verdicts/section-N.mjs",
    ],
  );
});

test("slugs, domains, placeholders, URLs and command outputs aren't reported", (t) => {
  const text = [
    "Install with `go get github.com/spf13/cobra@latest` from spf13/cobra.",
    "Use `npm i @scope/pkg`, see `https://x.dev/a/b` and `www.example.com/a`.",
    "Name it `path/to/file.md`, `<dir>/x.md`, `playground/xxx`, `$HOME/x`, `~/.claude/skills`, `/etc/hosts`.",
    "Status is `N/A` and/or `I/O`; branch `origin/main`.",
    "```bash",
    "node run.mjs --out build/audit.json > out/log.txt",
    "```",
  ].join("\n");
  assert.deepEqual(
    namedRefs(text)
      .filter((r) => r.kind !== "command")
      .map((r) => r.ref),
    ["N/A", "I/O", "origin/main"],
  );
  assert.deepEqual(brokenHere(t, "README.md", text).broken, []);
});

function recentDocRepo(t) {
  const repo = makeRepo({
    files: {
      "package.json": JSON.stringify({
        name: "app",
        scripts: { build: "tsc", test: "node --test" },
      }),
      "src/app.js": "export const app = 1;\n",
      "README.md": "# App\n\nRun `npm run build`, then `npm test`.\n",
    },
    commits: [
      { message: "feat: app", date: "2025-12-01T00:00:00Z" },
      {
        message: "chore: drop the build step",
        date: "2025-12-10T00:00:00Z",
        files: {
          "package.json": JSON.stringify({
            name: "app",
            scripts: { test: "node --test" },
          }),
          "src/app.js": "export const app = 2;\n",
        },
      },
      {
        message: "docs: reword",
        date: "2025-12-20T00:00:00Z",
        files: {
          "README.md":
            "# App\n\nRun `npm run build`, then `npm test`. Code is in `src/app.js` and `src/old.js`.\n",
        },
      },
    ],
  });
  t.after(repo.cleanup);
  return repo;
}

test("a recently edited doc naming a removed file fails Check doc-paths-resolve", (t) => {
  const repo = recentDocRepo(t);
  const facts = gatherInProcess(repo.root);
  const refs = facts.wayfinding.docs_refs;
  assert.deepEqual(refs.docs, ["README.md"]);
  assert.deepEqual(
    [
      refs.checked,
      refs.broken.map((b) => `${b.doc}:${b.line} ${b.kind} ${b.ref}`),
    ],
    [2, ["README.md:3 path src/old.js"]],
  );
  const v30 = facts.verdicts["doc-paths-resolve"];
  assert.deepEqual([v30.status, v30.confidence], ["Partial", "candidate"]);
  assert.match(
    v30.evidence,
    /^1 of 2 paths the key docs name aren't in the repo: README\.md:3 `src\/old\.js`\./,
  );
  assert.equal(
    facts.verdicts["docs-match-code"],
    undefined,
    "Check docs-match-code is the model's",
  );

  const input = execFileSync(process.execPath, [JUDGE_INPUT, "README.md"], {
    cwd: repo.root,
    encoding: "utf8",
  });
  assert.match(
    input,
    /^=== DOC README\.md \(line-numbered\) ===\n {4}1 {2}# App/,
  );
  assert.match(input, /NOT FOUND {2}line 3 {2}command {2}npm run build/);
  assert.match(input, /--- src\/app\.js \(current\)\nexport const app = 2;/);
  assert.match(input, /--- npm test in package\.json \(current\)\nnode --test/);
  assert.match(
    input,
    /=== CODE COMMITS SINCE THE DOC LAST CHANGED \(\w{7}, 2025-12-20\) ===\n\(none\)/,
  );
});

test("Check doc-paths-resolve: Pass when every path resolves, Partial when some don't, Fail when most don't, N/A without paths", () => {
  const score = (refs) =>
    docPathsResolve.score({ wayfinding: { docs_refs: refs } });
  const bad = (n) =>
    Array.from({ length: n }, (_, i) => ({
      doc: "README.md",
      line: i + 1,
      kind: "path",
      ref: `gone/${i}.md`,
    }));
  const refs = (checked, n) => ({
    docs: ["README.md", "AGENTS.md"],
    checked,
    broken: bad(n),
    broken_count: n,
  });
  assert.equal(score(refs(4, 0)).status, "Pass");
  assert.equal(score(refs(4, 0)).remediation, null);
  assert.equal(score(refs(4, 2)).status, "Partial");
  assert.equal(score(refs(4, 3)).status, "Fail");
  assert.match(score(refs(4, 3)).remediation, /Update or remove/);
  assert.match(
    score({ ...refs(30, 7), broken: bad(7).slice(0, 20) }).evidence,
    /^7 of 30 paths the key docs name aren't in the repo: README\.md:1 `gone\/0\.md`, .*README\.md:5 `gone\/4\.md` \(\+2 more\)\.$/,
  );
  assert.equal(score(refs(0, 0)).status, "N/A");
  assert.equal(
    score({ docs: [], checked: 0, broken: [], broken_count: 0 }).status,
    "N/A",
  );
  assert.equal(docPathsResolve.confidence, undefined);
  assert.equal(score(refs(4, 0)).confidence, undefined);
  assert.equal(score(refs(4, 2)).confidence, "candidate");
  assert.equal(score(refs(4, 3)).confidence, "candidate");
});

test("Check doc-paths-resolve: a path found only as the tail of a longer one keeps Pass a candidate; vendored copies don't count", (t) => {
  const audit = (files) => {
    const repo = makeRepo({
      files: { "package.json": '{"name":"app"}\n', ...files },
    });
    t.after(repo.cleanup);
    return gatherInProcess(repo.root);
  };
  const tail = audit({
    "README.md": "# App\n\nSettings live in `src/config.json`.\n",
    "tests/fixtures/src/config.json": "{}\n",
  });
  const r = tail.wayfinding.docs_refs;
  assert.deepEqual(
    [r.broken_count, r.tail_count, r.tail_matches],
    [0, 1, [{ doc: "README.md", line: 3, ref: "src/config.json" }]],
  );
  assert.deepEqual(
    [
      tail.verdicts["doc-paths-resolve"].status,
      tail.verdicts["doc-paths-resolve"].confidence,
    ],
    ["Pass", "candidate"],
  );
  assert.match(
    tail.verdicts["doc-paths-resolve"].evidence,
    /1 only as the tail of a longer path, e\.g\. README\.md:3 `src\/config\.json`/,
  );

  const exact = audit({
    "README.md": "# App\n\nSettings live in `src/config.json`.\n",
    "src/config.json": "{}\n",
    "tests/fixtures/src/config.json": "{}\n",
  });
  assert.equal(exact.wayfinding.docs_refs.tail_count, 0);
  assert.deepEqual(
    [
      exact.verdicts["doc-paths-resolve"].status,
      exact.verdicts["doc-paths-resolve"].confidence,
    ],
    ["Pass", "final"],
  );

  const vendored = audit({
    "README.md": "# App\n\nThe server is `lib/server.js`.\n",
    "node_modules/pkg/lib/server.js": "1\n",
  });
  assert.deepEqual(
    vendored.wayfinding.docs_refs.broken.map((b) => b.ref),
    ["lib/server.js"],
  );
  const marked = audit({
    "README.md": "# App\n\nThe server is `lib/server.js`.\n",
    "third/pkg/lib/server.js": "1\n",
    ".gitattributes": "third/** linguist-vendored\n",
  });
  assert.deepEqual(
    marked.wayfinding.docs_refs.broken.map((b) => b.ref),
    ["lib/server.js"],
  );
});

test("the judge input puts named paths' hunks first and stays under its cap", (t) => {
  const big = Array.from(
    { length: 4000 },
    (_, i) => `export const v${i} = ${i};`,
  ).join("\n");
  const repo = makeRepo({
    files: {
      "README.md": "# App\n\nSee `src/core.js`.\n",
      "src/core.js": "export const core = 1;\n",
      "src/big.js": "x\n",
    },
    commits: [
      { message: "docs: readme", date: "2025-12-01T00:00:00Z" },
      {
        message: "feat: big change",
        date: "2025-12-05T00:00:00Z",
        files: {
          "src/big.js": `${big}\n`,
          "src/core.js": "export const core = 2;\n",
        },
      },
    ],
  });
  t.after(repo.cleanup);
  const input = execFileSync(
    process.execPath,
    [JUDGE_INPUT, "README.md", "--max-bytes", "8000"],
    { cwd: repo.root, encoding: "utf8" },
  );
  assert.ok(
    Buffer.byteLength(input) <= 8001,
    `${Buffer.byteLength(input)} bytes`,
  );
  const hunks = input.slice(input.indexOf("=== DIFF HUNKS"));
  assert.ok(
    hunks.indexOf("src/core.js") < hunks.indexOf("src/big.js"),
    "named path first",
  );
  assert.match(input, /feat: big change/);
});

test("the judge input leaves ARM's own outputs out of the named content and the diffs", (t) => {
  const audit = (n) =>
    JSON.stringify({
      checks: Array.from({ length: n }, (_, i) => ({
        number: i,
        evidence: "AUDIT-BODY",
      })),
    });
  const repo = makeRepo({
    files: {
      "README.md":
        "# App\n\nSee `src/core.js`, `docs/ai-native-audit.json`, `docs/ai-native-audit.html` and `docs/ai-native-remediation.md`.\n",
      "src/core.js": "export const core = 1;\n",
      "docs/ai-native-audit.json": audit(1),
      "docs/ai-native-audit.html": "<p>AUDIT-BODY</p>\n",
      "docs/ai-native-remediation.md": "- [ ] AUDIT-BODY\n",
    },
    commits: [
      { message: "docs: readme", date: "2025-12-01T00:00:00Z" },
      {
        message: "chore: rerun audit",
        date: "2025-12-05T00:00:00Z",
        files: {
          "src/core.js": "export const core = 2;\n",
          "docs/ai-native-audit.json": audit(500),
          "docs/ai-native-audit.html": "<p>AUDIT-BODY 2</p>\n",
          "docs/ai-native-remediation.md": "- [x] AUDIT-BODY\n",
        },
      },
    ],
  });
  t.after(repo.cleanup);
  const input = execFileSync(process.execPath, [JUDGE_INPUT, "README.md"], {
    cwd: repo.root,
    encoding: "utf8",
  });
  assert.doesNotMatch(input, /AUDIT-BODY/);
  assert.match(
    input,
    /--- docs\/ai-native-audit\.json \(ARM's own output, not shown\)/,
  );
  assert.match(input, /--- src\/core\.js \(current\)/);
  assert.match(input, /export const core = 2/);
});

function assertSkillCopyHidden(t, referenceRel) {
  const skill = (body) =>
    `---\nname: ai-repo-readiness-audit\ndescription: d\n---\n\n${body}\n`;
  const refPath = `.claude/skills/ai-repo-readiness-audit/${referenceRel}`;
  const repo = makeRepo({
    files: {
      "README.md":
        "# App\n\nSee `src/core.js`, `.claude/skills/ai-repo-readiness-audit/SKILL.md` and `.claude/skills/ai-repo-readiness-audit/references/`.\n",
      "src/core.js": "export const core = 1;\n",
      ".claude/skills/ai-repo-readiness-audit/SKILL.md": skill("COPY-BODY"),
      [refPath]: "COPY-BODY\n",
      ".claude/skills/ai-repo-readiness-audit/extra.mjs":
        "export const owned = 1;\n",
    },
    commits: [
      { message: "docs: readme", date: "2025-12-01T00:00:00Z" },
      {
        message: "chore: update the skill",
        date: "2025-12-05T00:00:00Z",
        files: {
          "src/core.js": "export const core = 2;\n",
          ".claude/skills/ai-repo-readiness-audit/SKILL.md":
            skill("COPY-BODY 2"),
          [refPath]: "COPY-BODY 2\n",
          ".claude/skills/ai-repo-readiness-audit/extra.mjs":
            "export const owned = 2;\n",
        },
      },
    ],
  });
  t.after(repo.cleanup);
  const input = execFileSync(process.execPath, [JUDGE_INPUT, "README.md"], {
    cwd: repo.root,
    encoding: "utf8",
  });
  assert.doesNotMatch(input, /COPY-BODY/);
  assert.match(
    input,
    /--- \.claude\/skills\/ai-repo-readiness-audit\/SKILL\.md \(a copy of ARM itself, not shown\)/,
  );
  assert.match(input, /export const core = 2/);
  assert.match(input, /export const owned = 2/);
}

test("the judge input leaves a committed copy of the skill out of the named content and the diffs", (t) => {
  assertSkillCopyHidden(t, "references/checks.md");
});

test("the judge input also hides older numbered reference files in a committed skill copy", (t) => {
  assertSkillCopyHidden(t, "references/04-checks.md");
});

test("the judge input hides retired scope.md in a committed skill copy", (t) => {
  assertSkillCopyHidden(t, "references/scope.md");
});

test("the judge input hides retired numbered 03-scope.md in a committed skill copy", (t) => {
  assertSkillCopyHidden(t, "references/03-scope.md");
});

test("tox envs in pyproject, gitignored paths and a generated app's commands aren't reported", (t) => {
  const readme = [
    "# App",
    "",
    "Run `tox r -e stress` or `tox -e lint`. Then `source venv/bin/activate` and `venv/bin/pytest`; output is in `dist/app.js`.",
    "",
    "## Quick start",
    "",
    "```console",
    "$ npm install -g express-generator@4",
    "```",
    "",
    "```console",
    "$ express /tmp/foo && cd /tmp/foo",
    "```",
    "",
    "```console",
    "$ npm start",
    "$ ls bin/www",
    "```",
    "",
    "## From source",
    "",
    "```bash",
    "git clone https://example.com/app.git",
    "```",
    "",
    "Then `cd app` and `npm run nope`.",
    "",
    "## Tests",
    "",
    "Run `npm run missing`; see `tests/gone.js`.",
    "Try `node ./scripts/run` (scripts/run.mjs); `node ./scripts/gone` is broken.",
    "",
  ].join("\n");
  const repo = makeRepo({
    files: {
      "README.md": readme,
      ".gitignore": "venv/\ndist/\n",
      "package.json": JSON.stringify({
        name: "app",
        scripts: { test: "node --test" },
      }),
      "pyproject.toml":
        '[tool.tox]\nlegacy_tox_ini = """\n[testenv:lint]\ncommands = ruff check\n"""\n\n[tool.tox.env.stress]\ncommands = [["pytest", "tests/stress"]]\n',
      "src/app.js": "x\n",
      "scripts/run.mjs": "export const RUN_BODY = 1;\n",
    },
  });
  t.after(repo.cleanup);
  const refs = gatherInProcess(repo.root).wayfinding.docs_refs;
  assert.deepEqual(
    refs.broken.map((b) => `${b.line} ${b.kind} ${b.ref}`),
    ["30 path tests/gone.js", "31 path scripts/gone"],
  );
  const input = execFileSync(process.execPath, [JUDGE_INPUT, "README.md"], {
    cwd: repo.root,
    encoding: "utf8",
  });
  assert.deepEqual(
    input
      .split("\n")
      .filter((l) => l.startsWith("NOT FOUND"))
      .map((l) => l.replace(/\s+/g, " ")),
    [
      "NOT FOUND line 26 command npm run nope",
      "NOT FOUND line 30 command npm run missing",
      "NOT FOUND line 30 path tests/gone.js",
      "NOT FOUND line 31 path scripts/gone",
    ],
  );
  assert.match(
    input,
    /--- scripts\/run\.mjs \(current\)\nexport const RUN_BODY = 1;/,
  );
});

function outsideFile(t, text) {
  const dir = mkdtempSync(join(tmpdir(), "ai-readiness-outside-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "creds"), text);
  return join(dir, "creds");
}

test("a named symlink that leaves the repo isn't read into the judge input; one inside still is", (t) => {
  const secret = outsideFile(t, "FAKE-SECRET token=abc123\n");
  const repo = makeRepo({
    files: {
      "README.md":
        "# App\n\nSettings: `config/settings.txt`; defaults: `config/defaults.txt`.\n",
      "real.txt": "INSIDE-OK\n",
    },
    symlinks: {
      "config/settings.txt": secret,
      "config/defaults.txt": "../real.txt",
    },
  });
  t.after(repo.cleanup);
  const input = execFileSync(process.execPath, [JUDGE_INPUT, "README.md"], {
    cwd: repo.root,
    encoding: "utf8",
  });
  assert.doesNotMatch(input, /FAKE-SECRET/);
  assert.match(
    input,
    /--- config\/settings\.txt \(symlink outside the repo, not read\)/,
  );
  assert.match(input, /--- config\/defaults\.txt \(current\)\nINSIDE-OK/);
});

test("a key doc that is a symlink out of the repo is neither judged nor checked for refs", (t) => {
  const secret = outsideFile(
    t,
    "# Host file\n\nFAKE-SECRET in `secret/thing.txt`.\n",
  );
  const repo = makeRepo({
    files: { "src/app.js": "x\n" },
    symlinks: { "README.md": secret },
  });
  t.after(repo.cleanup);
  let err = null;
  try {
    execFileSync(process.execPath, [JUDGE_INPUT, "README.md"], {
      cwd: repo.root,
      stdio: "pipe",
      encoding: "utf8",
    });
  } catch (e) {
    err = e;
  }
  assert.equal(err?.status, 1);
  assert.doesNotMatch(`${err?.stdout}`, /FAKE-SECRET/);
  assert.match(`${err?.stderr}`, /can't read README\.md/);
  const facts = gatherInProcess(repo.root);
  assert.equal(facts.wayfinding.docs_refs?.checked ?? 0, 0);
  assert.doesNotMatch(JSON.stringify(facts), /FAKE-SECRET|secret\/thing/);
});

test("the judge input refuses a doc outside the repo, and bad flags", (t) => {
  const repo = makeRepo({ files: { "README.md": "# x\n" } });
  t.after(repo.cleanup);
  const run = (args) => {
    try {
      execFileSync(process.execPath, [JUDGE_INPUT, ...args], {
        cwd: repo.root,
        stdio: "pipe",
      });
      return 0;
    } catch (e) {
      return e.status;
    }
  };
  assert.equal(run(["../x.md"]), 1);
  assert.equal(run([]), 1);
  assert.equal(run(["README.md", "--max-bytes", "5"]), 1);
  assert.equal(run(["missing.md"]), 1);
});

test("the judge input runs through a symlink to the script or its skill folder, as an installed skill is", (t) => {
  const repo = makeRepo({ files: { "README.md": "# App\n" } });
  t.after(repo.cleanup);
  const links = mkdtempSync(join(tmpdir(), "ai-readiness-links-"));
  t.after(() => rmSync(links, { recursive: true, force: true }));
  symlinkSync(JUDGE_INPUT, join(links, "docs-judge-input.mjs"));
  symlinkSync(
    join(REPO_ROOT, "ai-repo-readiness-audit"),
    join(links, "ai-repo-readiness-audit"),
    "dir",
  );
  const viaFolder = join(
    links,
    "ai-repo-readiness-audit/scripts/docs-judge-input.mjs",
  );
  // --preserve-symlinks-main loads the script by the linked path, so only the
  // linked folder (as installed) still finds its ./lib imports.
  const runs = [
    [join(links, "docs-judge-input.mjs")],
    [viaFolder],
    ["--preserve-symlinks-main", viaFolder],
  ];
  for (const args of runs) {
    const input = execFileSync(process.execPath, [...args, "README.md"], {
      cwd: repo.root,
      encoding: "utf8",
    });
    assert.match(
      input,
      /^=== DOC README\.md \(line-numbered\) ===\n {4}1 {2}# App/,
      args.join(" "),
    );
  }
});
