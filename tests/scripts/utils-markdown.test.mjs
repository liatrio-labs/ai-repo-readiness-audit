import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { REPO_ROOT, lib, makeRepo } from "./helpers.mjs";

const UTILS = join(
  REPO_ROOT,
  "ai-repo-readiness-audit/scripts/lib/detectors/utils.mjs",
);
const u = await lib("detectors/utils");
const md = await lib("detectors/markdown");

function inChild(cwd, expr, env = process.env) {
  const code = `import(${JSON.stringify(UTILS)}).then((m) => process.stdout.write(JSON.stringify(${expr})))`;
  return JSON.parse(
    execFileSync(process.execPath, ["--input-type=module", "-e", code], {
      cwd,
      env,
      encoding: "utf8",
    }),
  );
}

function repo(t, opts) {
  const r = makeRepo(opts);
  t.after(r.cleanup);
  return r.root;
}

function plainDir(t, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ai-readiness-utils-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  return dir;
}

test("toPosix gives forward slashes for a native path and leaves posix paths alone", () => {
  assert.equal(u.toPosix(join("a", "b", "c.md")), "a/b/c.md");
  assert.equal(u.toPosix("docs/x.md"), "docs/x.md");
});

test("detectGit reports ok with the root, not-a-repo, and no-git", (t) => {
  const root = repo(t, { files: { "src/a.js": "1\n" } });
  const ok = inChild(join(root, "src"), "m.detectGit()");
  assert.equal(ok.status, "ok");
  assert.equal(ok.root, realpathSync(root).split(sep).join("/"));

  const outside = inChild(plainDir(t), "m.detectGit()");
  assert.equal(outside.status, "not-a-repo");
  assert.match(outside.detail, /not a git repository/i);

  const empty = plainDir(t);
  assert.deepEqual(
    inChild(root, "m.detectGit()", { ...process.env, PATH: empty }),
    { status: "no-git" },
  );
});

test("getRepoIdentity reads origin over SSH or HTTPS, with or without .git, and is null without a remote", (t) => {
  const want = {
    host: "github.com",
    owner: "liatrio-labs",
    repo: "ai-repo-readiness-audit",
  };
  for (const remote of [
    "git@github.com:liatrio-labs/ai-repo-readiness-audit.git",
    "git@github.com:liatrio-labs/ai-repo-readiness-audit",
    "https://github.com/liatrio-labs/ai-repo-readiness-audit.git",
    "https://github.com/liatrio-labs/ai-repo-readiness-audit",
  ]) {
    assert.deepEqual(
      inChild(repo(t, { remote }), "m.getRepoIdentity()"),
      want,
      remote,
    );
  }
  assert.equal(inChild(repo(t), "m.getRepoIdentity()"), null);
});

test("getHeadCommit and getEngineCommit give the 40-char HEAD, or null outside a repo", (t) => {
  const root = repo(t);
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  assert.match(head, /^[0-9a-f]{40}$/);
  assert.equal(inChild(root, "m.getHeadCommit()"), head);
  assert.equal(inChild(plainDir(t), "m.getHeadCommit()"), null);

  const script = JSON.stringify(join(root, "audit.mjs"));
  assert.equal(inChild(plainDir(t), `m.getEngineCommit(${script})`), head);
  assert.equal(u.getEngineCommit(join(plainDir(t), "audit.mjs")), null);
  assert.equal(u.getEngineCommit(null), null);
});

test("trackedFiles lists tracked paths only, and ignoreTrackedPaths drops paths after a first read", (t) => {
  const root = repo(t, {
    files: { "a.md": "a\n", "docs/b.md": "b\n", ".ai-readiness.jsonc": "{}\n" },
  });
  writeFileSync(join(root, "untracked.md"), "u\n");
  assert.deepEqual(inChild(root, "m.trackedFiles()").sort(), [
    ".ai-readiness.jsonc",
    "a.md",
    "docs/b.md",
  ]);
  assert.deepEqual(
    inChild(
      root,
      '(m.trackedFiles(), m.ignoreTrackedPaths([".ai-readiness.jsonc"]), m.trackedFiles().sort())',
    ),
    ["a.md", "docs/b.md"],
  );
  assert.deepEqual(inChild(plainDir(t), "m.trackedFiles()"), []);
});

function chdirTo(t, dir) {
  const start = process.cwd();
  process.chdir(dir);
  t.after(() => process.chdir(start));
}

test("lineCount counts lines with or without a final newline, CRLF too; null when missing", (t) => {
  const dir = plainDir(t, {
    empty: "",
    one: "a",
    oneNl: "a\n",
    three: "a\nb\nc",
    crlf: "a\r\nb\r\n",
    blankEnd: "a\n\n",
  });
  chdirTo(t, dir);
  const n = (f) => u.lineCount(f);
  assert.deepEqual(
    ["empty", "one", "oneNl", "three", "crlf", "blankEnd"].map(n),
    [0, 1, 1, 3, 2, 2],
  );
  assert.equal(n("missing"), null);
});

test("readSafe, isFile and isDir handle missing paths and follow symlinks inside the repo", (t) => {
  const dir = plainDir(t, { "f.txt": "hi\n", "d/x": "" });
  const outside = plainDir(t, { "secret.txt": "SECRET\n" });
  symlinkSync("f.txt", join(dir, "link-file"));
  symlinkSync("d", join(dir, "link-dir"));
  symlinkSync("gone", join(dir, "dangling"));
  symlinkSync(join(outside, "secret.txt"), join(dir, "link-out"));
  chdirTo(t, dir);
  const p = (f) => f;
  assert.equal(u.readSafe(p("f.txt")), "hi\n");
  assert.equal(u.readSafe(p("link-file")), "hi\n");
  assert.equal(u.readSafe(p("missing")), null);
  assert.equal(u.readSafe(p("d")), null);
  assert.equal(u.readSafe(p("link-out")), null);
  assert.equal(u.insideRepo("link-out"), false);
  assert.equal(u.readSafe(join(outside, "secret.txt")), null);
  assert.equal(u.lineCount("link-out"), null);
  assert.deepEqual(
    ["f.txt", "d", "link-file", "link-dir", "dangling", "missing"].map((f) => [
      u.isFile(p(f)),
      u.isDir(p(f)),
    ]),
    [
      [true, false],
      [false, true],
      [true, false],
      [false, true],
      [false, false],
      [false, false],
    ],
  );
});

test("walk honours the depth limit and skips dot dirs (but not .github), node_modules and vendor", (t) => {
  const dir = plainDir(t, {
    "a.md": "",
    "l1/b.md": "",
    "l1/l2/c.md": "",
    "l1/l2/l3/d.md": "",
    ".git/config": "",
    ".hidden/e.md": "",
    ".github/f.md": "",
    "node_modules/p/g.md": "",
    "vendor/h.md": "",
  });
  chdirTo(t, dir);
  const rel = (out) => out.map((p) => p.split("\\").join("/")).sort();
  assert.deepEqual(rel(u.walk(".", 0)), ["a.md"]);
  assert.deepEqual(rel(u.walk(".", 2)), [
    ".github/f.md",
    "a.md",
    "l1/b.md",
    "l1/l2/c.md",
  ]);
  assert.deepEqual(rel(u.walk(".", 3)), [
    ".github/f.md",
    "a.md",
    "l1/b.md",
    "l1/l2/c.md",
    "l1/l2/l3/d.md",
  ]);
  assert.deepEqual(u.walk("missing", 3), []);
});

test("findByName matches case-insensitively and says whether the casing was exact", (t) => {
  chdirTo(t, plainDir(t, { "Agents.md": "", "README.md": "" }));
  assert.deepEqual(u.findByName(".", "README.md"), {
    name: "README.md",
    exact_match: true,
  });
  assert.deepEqual(u.findByName(".", "AGENTS.md"), {
    name: "Agents.md",
    exact_match: false,
  });
  assert.equal(u.findByName(".", "CLAUDE.md"), null);
  assert.equal(u.findByName("missing", "README.md"), null);
});

test("findByRegex returns the first matching name, or null", (t) => {
  chdirTo(t, plainDir(t, { "eslint.config.mjs": "", "README.md": "" }));
  assert.equal(u.findByRegex(".", /^eslint\.config\./), "eslint.config.mjs");
  assert.equal(u.findByRegex(".", /^\.eslintrc/), null);
  assert.equal(u.findByRegex("missing", /x/), null);
});

test("a folder symlinked out of the repo lists no names; one inside still lists", (t) => {
  const dir = plainDir(t, { "docs/a.md": "" });
  const outside = plainDir(t, { id_ed25519: "", creds: "" });
  symlinkSync(outside, join(dir, "specs-out"));
  symlinkSync("docs", join(dir, "specs-in"));
  chdirTo(t, dir);
  assert.deepEqual(u.listDir("specs-out"), []);
  assert.equal(u.findByName("specs-out", "creds"), null);
  assert.equal(u.findByRegex("specs-out", /id_/), null);
  assert.deepEqual(u.listDir("specs-in"), ["a.md"]);
  assert.deepEqual(u.listDir(".").sort(), ["docs", "specs-in", "specs-out"]);
});

test("loadPackageJson parses the root package.json, or gives null when missing or malformed", (t) => {
  assert.deepEqual(
    inChild(
      plainDir(t, { "package.json": '{"name":"x","scripts":{"t":"jest"}}' }),
      "m.loadPackageJson()",
    ),
    { name: "x", scripts: { t: "jest" } },
  );
  assert.equal(inChild(plainDir(t), "m.loadPackageJson()"), null);
  assert.equal(
    inChild(
      plainDir(t, { "package.json": "{ not json" }),
      "m.loadPackageJson()",
    ),
    null,
  );
});

test("expandTaskRefs expands npm, yarn, pnpm and bun scripts, and leaves a missing script alone", (t) => {
  const root = repo(t, {
    files: {
      "package.json": JSON.stringify({
        name: "x",
        scripts: { lint: "eslint .", test: "jest" },
      }),
    },
  });
  const expand = (text) =>
    inChild(root, `m.expandTaskRefs(${JSON.stringify(text)})`);
  for (const cmd of [
    "npm run lint",
    "yarn lint",
    "pnpm lint",
    "bun run lint",
  ]) {
    assert.equal(
      expand(cmd),
      `${cmd}\n# expanded npm script lint: eslint .`,
      cmd,
    );
  }
  assert.equal(expand("npm run nope"), "npm run nope");
  assert.equal(expand(""), "");
});

test("ciIncludedFiles lists the tracked local files a CI file includes", (t) => {
  const root = repo(t, {
    files: {
      ".github/workflows/ci.yml":
        "on: [pull_request]\njobs:\n  a:\n    uses: ./.github/workflows/reuse.yml\n  b:\n    uses: ./.github/workflows/missing.yml\n",
      ".github/workflows/reuse.yml":
        "on: workflow_call\njobs:\n  t:\n    steps:\n      - run: npm test\n",
    },
  });
  assert.deepEqual(
    inChild(
      root,
      'm.ciIncludedFiles(".github/workflows/ci.yml", "github-actions")',
    ),
    [".github/workflows/reuse.yml"],
  );
  assert.deepEqual(
    inChild(
      root,
      'm.ciIncludedFiles(".github/workflows/reuse.yml", "github-actions")',
    ),
    [],
  );
});

test("extractMdLinks keeps relative targets without anchors, and drops URLs, anchors and mailto", () => {
  const text = [
    '[guide](docs/guide.md) and [api](./api.md "API")',
    "[sec](docs/arch.md#layers) [top](#top) [site](https://x.test/a.md) [mail](mailto:a@b.test)",
    "[img](images/a.png)",
  ].join("\n");
  assert.deepEqual(md.extractMdLinks(text), [
    "docs/guide.md",
    "./api.md",
    "docs/arch.md",
    "images/a.png",
  ]);
  assert.deepEqual(md.extractMdLinks("```md\n[x](docs/x.md)\n```"), [
    "docs/x.md",
  ]);
});

test("extractAgentRefs finds @path refs and bare doc paths, not emails or non-doc files", () => {
  const text = [
    "Read @docs/ARCHITECTURE.md and @./CONTRIBUTING.md first.",
    "See docs/guide.md, `doc/setup.rst`, (documentation/faq.txt) and .github/pull_request_template.md.",
    "Also ./notes/plan.md and @src/index.ts and mail ops@docs/x.md.",
    "Upper @docs/README.MD too.",
  ].join("\n");
  assert.deepEqual(md.extractAgentRefs(text).sort(), [
    "./CONTRIBUTING.md",
    ".github/pull_request_template.md",
    "doc/setup.rst",
    "docs/ARCHITECTURE.md",
    "docs/README.MD",
    "docs/guide.md",
    "documentation/faq.txt",
    "notes/plan.md",
  ]);
  assert.deepEqual(md.extractAgentRefs("See handbook/run.md"), []);
  assert.deepEqual(md.extractAgentRefs("See handbook/run.md", ["handbook"]), [
    "handbook/run.md",
  ]);
});

test("resolveRef resolves from the referring file's directory, including ..", () => {
  assert.equal(md.resolveRef("docs/a.md"), "docs/a.md");
  assert.equal(md.resolveRef("./docs/a.md", "README.md"), "docs/a.md");
  assert.equal(md.resolveRef("b.md", "docs/a.md"), "docs/b.md");
  assert.equal(
    md.resolveRef("../README.md", "docs/guides/a.md"),
    "docs/README.md",
  );
  assert.equal(md.resolveRef("../../x.md", "docs/a.md"), "../x.md");
});

test("labelLines gives headings and bold labels outside code, or headings only", () => {
  const text =
    "# Title\n**Summary**\n- **Risk:** low\n```\n## Not a heading\n**nor this**\n```\n### Testing ###\nplain **bold** text";
  assert.deepEqual(md.labelLines(text), [
    { line: 1, text: "Title" },
    { line: 2, text: "Summary" },
    { line: 3, text: "Risk:" },
    { line: 8, text: "Testing" },
  ]);
  assert.deepEqual(
    md.labelLines(text, { bold: false }).map((l) => l.text),
    ["Title", "Testing"],
  );
});

test("countCodeFenceLines counts backtick fence lines, including an unclosed one", () => {
  assert.equal(
    md.countCodeFenceLines("```sh\nnpm test\n```\n  ```\nx\n```"),
    4,
  );
  assert.equal(md.countCodeFenceLines("```\nunclosed"), 1);
  assert.equal(md.countCodeFenceLines("no fences\n`inline`"), 0);
  assert.equal(md.countCodeFenceLines("~~~\nx\n~~~"), 0);
});

test("findPlaceholders matches TODO, TBD, FIXME and phrases as whole words only", () => {
  const text = [
    "TODO: x",
    "Status: TBD",
    "FIXME later",
    "coming soon",
    "TODOS are done",
    "mastodon handle",
    "FIXMEs",
    "a TBDX",
  ].join("\n");
  assert.deepEqual(
    md.findPlaceholders(text).map((h) => [h.line, h.match]),
    [
      [1, "TODO"],
      [2, "TBD"],
      [3, "FIXME"],
      [4, "coming soon"],
    ],
  );
  assert.equal(md.PLACEHOLDER_RE.test("todo"), false);
  assert.equal(md.PLACEHOLDER_PHRASE_RE.test("To-Do"), true);
  const [hit] = md.findPlaceholders(`TODO ${"x".repeat(300)}`);
  assert.equal(hit.text.length, 200);
});

test("SHELL_LANG_RE accepts shell and unlabelled fences only", () => {
  for (const lang of ["", "bash", "sh", "zsh", "console", "powershell", "TEXT"])
    assert.equal(md.SHELL_LANG_RE.test(lang), true, lang);
  for (const lang of ["js", "python", "bash-session", "yaml"])
    assert.equal(md.SHELL_LANG_RE.test(lang), false, lang);
});
