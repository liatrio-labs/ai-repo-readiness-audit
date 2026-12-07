import { testFileEcosystem } from "./inventory.mjs";
import { ciIncludedFiles, readSafe, trackedFiles } from "./utils.mjs";

const SKIP_PATH =
  /(^|\/)(node_modules|vendor|third_party|bower_components|testdata|fixtures|__fixtures__|test-fixtures|src\/test\/resources)\//;
const base = (p) => p.slice(p.lastIndexOf("/") + 1);
const dirOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ".");
const within = (dir, p) => dir === "." || p === dir || p.startsWith(`${dir}/`);

export const OVERLAP_TOOLS = [
  // coverage.py records which test ran each line with `dynamic_context =
  // test_function` or pytest-cov's `--cov-context=test`; `--show-contexts`
  // (or `[html] show_contexts`) puts them in the report, so it counts only
  // when one of those records them. `test_function` is the only dynamic
  // context coverage.py has, so a value read from an env var
  // (`${COVERAGE_DYNCTX-none}`) wires it up too. Any config file can be
  // passed with `--rcfile`, so every .ini, .cfg, .toml and .coveragerc is read.
  {
    tool: "coverage.py contexts",
    eco: "python",
    kind: "per-test coverage",
    command: /--cov-context[= ]test\b/,
    report: /--show-contexts\b/,
    keys: [
      [
        /^(?:\.coveragerc[\w.-]*|[\w.-]+\.(?:ini|cfg|toml))$/,
        /^\s*dynamic_context\s*=\s*["']?(?:test_function\b|\$\{)/m,
      ],
      [
        /^(?:pytest\.ini|setup\.cfg|tox\.ini|pyproject\.toml)$/,
        /--cov-context[= ]test\b/,
      ],
    ],
  },
  {
    tool: "mutmut",
    eco: "python",
    kind: "mutation",
    command: /\bmutmut\s+run\b/,
    keys: [
      [/^(?:setup\.cfg|pyproject\.toml)$/, /^\s*\[(?:tool\.)?mutmut\]/m],
      [
        /^(?:pyproject\.toml|requirements[\w.-]*\.txt|Pipfile|setup\.cfg)$/,
        /^\s*["']?mutmut\b/m,
      ],
    ],
  },
  {
    tool: "Cosmic Ray",
    eco: "python",
    kind: "mutation",
    command: /\bcosmic-ray\s+exec\b/,
    keys: [
      [
        /^(?:pyproject\.toml|requirements[\w.-]*\.txt|Pipfile|setup\.cfg)$/,
        /^\s*["']?cosmic-ray\b/m,
      ],
    ],
  },
  // Stryker's default `coverageAnalysis: "perTest"` records which tests cover
  // each mutant, and its report lists them.
  {
    tool: "Stryker",
    eco: "node",
    kind: "mutation",
    command: /\bstryker\s+run\b/,
    files: /^\.?stryker\.(?:conf|config)\.(?:json|[cm]?js)$/,
    keys: [[/^package\.json$/, /"@stryker-mutator\/core"\s*:/]],
  },
  // PIT's mutation matrix (`fullMutationMatrix`) lists the tests that kill each mutant.
  {
    tool: "PIT",
    eco: "jvm",
    kind: "mutation",
    command:
      /\bpitest(?:-maven)?:mutationCoverage\b|\bgradlew?\b[^\n]*\bpitest\b/,
    task: {
      file: /^build\.gradle(?:\.kts)?$/,
      text: /info\.solidsoft\.pitest/,
      command: "./gradlew pitest",
    },
    keys: [
      [/^pom\.xml$/, /<artifactId>\s*pitest-maven\s*</],
      [/^build\.gradle(?:\.kts)?$/, /info\.solidsoft\.pitest/],
    ],
  },
  {
    tool: "Stryker.NET",
    eco: "dotnet",
    kind: "mutation",
    command: /\bdotnet\s+(?:tool\s+run\s+)?(?:dotnet-)?stryker\b/,
    files: /^stryker-config\.(?:json|ya?ml)$/,
    keys: [[/^dotnet-tools\.json$/, /"dotnet-stryker"\s*:/]],
  },
  {
    tool: "stryker4s",
    eco: "jvm",
    kind: "mutation",
    command: /\bsbt\b[^\n]*\bstryker\b/,
    files: /^stryker4s\.conf$/,
  },
  {
    tool: "cargo-mutants",
    eco: "rust",
    kind: "mutation",
    command: /\bcargo\s+mutants\b/,
    files: /(?:^|\/)\.cargo\/mutants\.toml$/,
  },
  {
    tool: "Gremlins",
    eco: "go",
    kind: "mutation",
    command: /\bgremlins\s+unleash\b/,
    files: /^\.gremlins\.ya?ml$/,
    keys: [[/^(?:go\.mod|tools\.go)$/, /go-gremlins\/gremlins/]],
  },
  {
    tool: "go-mutesting",
    eco: "go",
    kind: "mutation",
    command: /\bgo-mutesting\b/,
    keys: [[/^(?:go\.mod|tools\.go)$/, /\/go-mutesting\b/]],
  },
  {
    tool: "mutant",
    eco: "ruby",
    kind: "mutation",
    command: /\bmutant\s+run\b/,
    files: /(?:^|\/)(?:\.mutant|mutant)\.yml$/,
    keys: [[/^Gemfile$/, /^\s*gem\s+["']mutant(?:-rspec|-minitest)?["']/m]],
  },
  {
    tool: "Infection",
    eco: "php",
    kind: "mutation",
    command: /(?:^|[\s/])infection(?:\s|$)/,
    files: /^infection\.json5?(?:\.dist)?$/,
    keys: [[/^composer\.json$/, /"infection\/infection"\s*:/]],
  },
  {
    tool: "Muter",
    eco: "swift",
    kind: "mutation",
    command: /(?:^|\s)muter(?:\s+run)?(?:\s|$)/,
    files: /^muter\.conf\.ya?ml$/,
  },
];

export const OVERLAP_TARGET =
  /(?:^|[-_:.])(?:overlap|bloat|redundan(?:t|cy)|mutations?|mutate|mutants?|per[-_]?test|who[-_]?tests[-_]?what)(?:$|[-_:.])/i;

const runsTool = (t, text, set) =>
  t.command.test(text) || Boolean(t.report?.test(text) && set.has(t.tool));
const toolsIn = (text, set) =>
  OVERLAP_TOOLS.filter((t) => runsTool(t, text, set)).map((t) => t.tool);

function callIn(code, tool) {
  const t = OVERLAP_TOOLS.find((x) => x.tool === tool);
  const re = t.report
    ? new RegExp(`${t.command.source}|${t.report.source}`)
    : t.command;
  return code
    .split("\n")
    .find((c) => re.test(c))
    .trim()
    .slice(0, 80);
}

function codeLines(content) {
  const lines = content.split(/\r?\n/);
  const out = [];
  let fence = null;
  let literal = null;
  const indent = (l) => l.match(/^\s*/)[0].length;
  for (const l of lines) {
    const f = l.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fence) {
      out.push(l);
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length)
        fence = null;
      continue;
    }
    if (f) {
      fence = f[1];
      out.push("");
      continue;
    }
    if (literal !== null && (!l.trim() || indent(l) > literal)) {
      out.push(l);
      continue;
    }
    literal = /::\s*$/.test(l) ? indent(l) : null;
    if (/^\s*\$\s/.test(l)) {
      out.push(l.replace(/^\s*\$\s+/, ""));
      continue;
    }
    out.push([...l.matchAll(/`([^`]+)`/g)].map((m) => m[1]).join("\n"));
  }
  return out;
}

const LABEL_KEY = /^\s*-?\s*(?:name|description|displayName|title|label)\s*:/;
const ciCommand = (l) =>
  /^\s*#/.test(l) || LABEL_KEY.test(l) ? "" : l.replace(/\s+#\s.*$/, "");
const lineOf = (lines, re) => {
  const i = lines.findIndex((l) => re.test(l));
  return i === -1 ? null : i + 1;
};
const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const nameRe = (name) =>
  new RegExp(`(?<![\\w:.-])${reEscape(name)}(?![\\w-]|:[\\w])`);

function configured(files) {
  const out = [];
  for (const p of files) {
    if (SKIP_PATH.test(p)) continue;
    const name = base(p);
    for (const t of OVERLAP_TOOLS) {
      if (t.files?.test(p) || t.files?.test(name)) {
        out.push({ tool: t.tool, eco: t.eco, file: p, line: 1, text: name });
        continue;
      }
      for (const [file, re] of t.keys ?? []) {
        if (!file.test(name)) continue;
        const lines = (readSafe(p) ?? "").split(/\r?\n/);
        const line = lineOf(lines, re);
        if (line) {
          out.push({
            tool: t.tool,
            eco: t.eco,
            file: p,
            line,
            text: lines[line - 1].trim().slice(0, 80),
          });
          break;
        }
      }
    }
  }
  return out;
}

function makeCommandAdder(commands) {
  const seen = new Set();
  return (c) => {
    const key = `${c.file}:${c.line}:${c.command}`;
    if (!seen.has(key)) {
      seen.add(key);
      commands.push(c);
    }
  };
}

function collectRunnerCommands(runners, expand, run, set, add) {
  for (const r of runners) {
    if (r.runner === "pyproject-scripts") continue;
    const lines = (readSafe(r.file) ?? "").split(/\r?\n/);
    for (const name of Object.keys(r.targets)) {
      const tools = toolsIn(expand(r.runner, name, r.file).join("\n"), set);
      if (!tools.length && !OVERLAP_TARGET.test(name)) continue;
      add({
        kind: "target",
        file: r.file,
        line: lineOf(lines, nameRe(name)) ?? 1,
        command: run(r.runner, name),
        target: name,
        tools,
      });
    }
  }
}

function matchesPluginConfig(t, x) {
  return (
    x.tool === t.tool &&
    t.task.file.test(base(x.file)) &&
    t.task.text.test(x.text)
  );
}

function collectPluginCommands(config, add) {
  for (const t of OVERLAP_TOOLS.filter((x) => x.task)) {
    for (const c of config.filter((x) => matchesPluginConfig(t, x))) {
      add({
        kind: "plugin",
        file: c.file,
        line: c.line,
        command: t.task.command,
        target: null,
        tools: [t.tool],
      });
    }
  }
}

function ciSourceFiles(s) {
  return [
    [s.path, s.raw],
    ...(s.provider ? ciIncludedFiles(s.path, s.provider) : []).map((p) => [
      p,
      readSafe(p) ?? "",
    ]),
  ];
}

function addCiLineCommand(path, line, i, set, add) {
  const cmd = ciCommand(line);
  const tools = toolsIn(cmd, set);
  if (!tools.length) return;
  add({
    kind: "ci",
    file: path,
    line: i + 1,
    command: cmd
      .trim()
      .replace(/^-?\s*(?:run|script):\s*/, "")
      .slice(0, 80),
    target: null,
    tools,
  });
}

function collectCiCommands(ci, set, add) {
  for (const s of ci) {
    for (const [path, raw] of ciSourceFiles(s)) {
      raw
        .split(/\r?\n/)
        .forEach((l, i) => addCiLineCommand(path, l, i, set, add));
    }
  }
}

function pkgName(file) {
  if (base(file) !== "package.json") return null;
  try {
    return JSON.parse(readSafe(file) ?? "null")?.name ?? null;
  } catch {
    return null;
  }
}

function commandHome(c) {
  return dirOf(c.file.replace(/(^|\/)\.cargo\//, "$1"));
}

function reachesCommand(c, file, raw, code) {
  const dir = commandHome(c);
  if (within(dir, dirOf(file)) || raw.includes(dir)) return true;
  const name = pkgName(c.file);
  return Boolean(name && nameRe(name).test(code));
}

function docLineCommands(commands, file, line, code) {
  return commands.filter(
    (c) =>
      c.target &&
      (nameRe(c.target).test(code) || line.includes(c.command)) &&
      reachesCommand(c, file, line, code),
  );
}

function scanDocHits(docs, commands, set) {
  const docHits = [];
  for (const file of docs) {
    const raw = readSafe(file) ?? "";
    const code = codeLines(raw);
    raw.split(/\r?\n/).forEach((l, i) => {
      const tools = toolsIn(code[i], set);
      const cmds = docLineCommands(commands, file, l, code[i]);
      if (tools.length || cmds.length)
        docHits.push({
          file,
          line: i + 1,
          code: code[i],
          text: l.trim().slice(0, 80),
          tools,
          cmds,
        });
    });
  }
  return docHits;
}

function addDocCommands(docHits, config, add) {
  for (const d of docHits) {
    const own = d.tools.filter((t) => config.some((c) => c.tool === t));
    if (own.length && !d.cmds.length)
      add({
        kind: "docs",
        file: d.file,
        line: d.line,
        command: callIn(d.code, own[0]),
        target: null,
        tools: own,
      });
  }
}

function commandNamedInDoc(c, d) {
  if (c.kind === "docs") return d.file === c.file && d.line === c.line;
  if (c.target) return d.cmds.includes(c);
  return c.tools.some((t) => d.tools.includes(t));
}

function attachCommandDocs(commands, docHits) {
  for (const c of commands) {
    c.docs = docHits
      .filter((d) => commandNamedInDoc(c, d))
      .slice(0, 3)
      .map((d) => `${d.file}:${d.line}`);
  }
}

function commandRank(c) {
  return (c.tools.length ? 2 : 0) + (c.docs.length ? 1 : 0);
}

export function testOverlapFacts({
  runners = [],
  expand,
  run,
  ci = [],
  docs = [],
  inlineTests = [],
}) {
  const tracked = trackedFiles();
  const config = configured(tracked);
  const set = new Set(config.map((c) => c.tool));
  const commands = [];
  const add = makeCommandAdder(commands);

  collectRunnerCommands(runners, expand, run, set, add);
  collectPluginCommands(config, add);
  collectCiCommands(ci, set, add);

  const docHits = scanDocHits(docs, commands, set);
  addDocCommands(docHits, config, add);
  attachCommandDocs(commands, docHits);

  commands.sort((a, b) => commandRank(b) - commandRank(a));
  return {
    test_files: new Set([
      ...tracked.filter((p) => !SKIP_PATH.test(p) && testFileEcosystem(p)),
      ...inlineTests,
    ]).size,
    commands: commands.slice(0, 10),
    configured: config.slice(0, 10),
    docs: docHits
      .slice(0, 10)
      .map(({ file, line, text }) => ({ file, line, text })),
    docs_scanned: docs.length,
  };
}
