import { execFileSync } from "node:child_process";
import { posix } from "node:path";
import { agentDocFiles } from "./detectors/ci-access.mjs";
import {
  PROMPT_RE,
  extractCommands,
  requiredTargets,
} from "./detectors/docs.mjs";
import {
  DOC_RUN_PATTERNS,
  classifyCompile,
  classifyTools,
  stripCommentLines,
} from "./detectors/guardrails.mjs";
import {
  DOTNET_PROJECT_RE,
  TEST_PROJECT_SUFFIX_RE,
  dotnetProjectName,
  dotnetTestProject,
  testFileEcosystem,
} from "./detectors/inventory.mjs";
import { testOverlapFacts } from "./detectors/test-overlap.mjs";
import { notSource } from "./detectors/not-source.mjs";
import {
  SHELL_LANG_RE,
  codeBlocks,
  outsideCodeBlocks,
} from "./detectors/markdown.mjs";
import { ciText, isFile, readSafe, trackedFiles } from "./detectors/utils.mjs";
import { currentContext } from "./runtime/context.mjs";
import { BUILD_TARGET_RE, isBuild } from "./detectors/build-commands.mjs";
import { detectServerFrameworks } from "./handoff.mjs";
import { OPT_OUT_TARGET, headlessFacts } from "./headless.mjs";

const LIMIT = { apps: 50, samples: 5 };

const base = (p) => p.slice(p.lastIndexOf("/") + 1);
const dirOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ".");
const inDir = (dir, name) => (dir === "." ? name : `${dir}/${name}`);
const under = (p, dir) => dir === "." || p === dir || p.startsWith(dir + "/");
const rel = (p, dir) => (dir === "." ? p : p.slice(dir.length + 1));
const lineAt = (text, index) => text.slice(0, index).split("\n").length;
const at = (h) => `${h.path}:${h.line}`;
const rate = (n, lines) => (lines ? Math.round((n * 100000) / lines) / 100 : 0);
const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const SKIP_PATH =
  /(^|\/)(node_modules|vendor|third_party|bower_components|testdata|fixtures|__fixtures__|test-fixtures)\//;
const NOT_SHIPPED = String.raw`examples?|samples?|demos?|docs?|benchmarks?|playground|templates?|\.[^/]+`;
const NON_APP_DIR = new RegExp(
  String.raw`(^|/)(${NOT_SHIPPED}|tests?|__tests__|spec|e2e|(?:e2e|integration)[-_]tests?)(/|$)`,
  "i",
);
const NOT_SHIPPED_DIR = new RegExp(String.raw`(^|/)(${NOT_SHIPPED})(/|$)`, "i");

function ownerFn(dirs, alias = new Map()) {
  const sorted = [...dirs, ...alias.keys()].sort((a, b) => b.length - a.length);
  const memo = new Map();
  const root = (p, isDir = false) => {
    const d = isDir ? p : dirOf(p);
    if (!memo.has(d)) memo.set(d, sorted.find((a) => under(d, a)) ?? null);
    return memo.get(d);
  };
  const owner = (p, isDir = false) => {
    const r = root(p, isDir);
    return alias.has(r) ? alias.get(r) : r;
  };
  owner.root = root;
  return owner;
}

const LANG_BY_EXT = {
  ts: "TypeScript",
  tsx: "TypeScript",
  mts: "TypeScript",
  cts: "TypeScript",
  js: "JavaScript",
  jsx: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  vue: "JavaScript",
  svelte: "JavaScript",
  py: "Python",
  go: "Go",
  rs: "Rust",
  java: "Java",
  kt: "Kotlin",
  kts: "Kotlin",
  scala: "Scala",
  groovy: "Groovy",
  cs: "C#",
  fs: "F#",
  vb: "Visual Basic",
  rb: "Ruby",
  php: "PHP",
  ex: "Elixir",
  exs: "Elixir",
  swift: "Swift",
  m: "Objective-C",
  mm: "Objective-C",
  c: "C",
  h: "C",
  cc: "C++",
  cpp: "C++",
  cxx: "C++",
  hpp: "C++",
  zig: "Zig",
  dart: "Dart",
  lua: "Lua",
  sh: "Shell",
  bash: "Shell",
};
const SOURCE_SPECS = Object.keys(LANG_BY_EXT).map((e) => `*.${e}`);
const GENERATED = /\.d\.[cm]?ts$|\.min\.[cm]?js$/;
const langOf = (p) =>
  GENERATED.test(p)
    ? null
    : (LANG_BY_EXT[p.slice(p.lastIndexOf(".") + 1)] ?? null);

const TS = ["TypeScript"];
const JS_TS = ["JavaScript", "TypeScript"];
const PY = ["Python"];
const RB = ["Ruby"];
const JVM = ["Java", "Kotlin", "Scala", "Groovy"];
const MARKERS = [
  ["hatch", "@ts-ignore", TS, "@ts-ignore", /@ts-ignore\b/],
  ["hatch", "@ts-nocheck", TS, "@ts-nocheck", /@ts-nocheck\b/],
  ["hatch", "as any", TS, "as[[:space:]]+any", /\bas\s+any\b/],
  ["hatch", ": any", TS, ":[[:space:]]*any", /:\s*any\b(?![\w$-])/],
  [
    "hatch",
    "# type: ignore",
    PY,
    "type:[[:space:]]*ignore",
    /#\s*type:\s*ignore\b/,
  ],
  [
    "sigil",
    "strict",
    RB,
    "typed:[[:space:]]*(strict|strong)",
    /^\s*#\s*typed:\s*(?:strict|strong)\b/,
  ],
  [
    "sigil",
    "lax",
    RB,
    "typed:[[:space:]]*(false|true|ignore)",
    /^\s*#\s*typed:\s*(?:false|true|ignore)\b/,
  ],
  [
    "inline_test",
    "#[cfg(test)]",
    ["Rust"],
    "#\\[cfg\\(test\\)\\]",
    /#\[cfg\(test\)\]/,
  ],
  ["inline_test", "test block", ["Zig"], '^test[[:space:]]+"', /^test\s+"/],
  [
    "suppression",
    "eslint-disable",
    JS_TS,
    "eslint-disable",
    /(?:\/\/|\/\*)\s*eslint-disable/,
  ],
  ["suppression", "# noqa", PY, "noqa", /#\s*noqa\b/],
  ["suppression", "//nolint", ["Go"], "nolint", /\/\/\s*nolint\b/],
  [
    "suppression",
    "# rubocop:disable",
    RB,
    "rubocop:disable",
    /#\s*rubocop:disable\b/,
  ],
  [
    "suppression",
    "@SuppressWarnings",
    JVM,
    "@SuppressWarnings",
    /@SuppressWarnings\b/,
  ],
];

function gitGrep(args) {
  try {
    return execFileSync("git", ["grep", "-I", "-z", "--no-color", ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 1024 * 1024 * 1024,
    });
  } catch (err) {
    return typeof err.stdout === "string" ? err.stdout : "";
  }
}

function sourceStats() {
  const c = currentContext();
  if (c.tightLoopStats) return c.tightLoopStats;
  const files = [];
  for (const row of gitGrep(["-c", "-e", ".", "--", ...SOURCE_SPECS]).split(
    "\n",
  )) {
    const [path, n] = row.split("\0");
    const lang =
      n && !SKIP_PATH.test(path) && !notSource(path) ? langOf(path) : null;
    if (lang) files.push({ path, lang, lines: Number(n) });
  }
  const hits = [];
  const args = [
    "-n",
    "-E",
    ...MARKERS.flatMap((m) => ["-e", m[3]]),
    "--",
    ...SOURCE_SPECS,
  ];
  for (const row of gitGrep(args).split("\n")) {
    const [path, line, text] = row.split("\0");
    if (text === undefined || SKIP_PATH.test(path) || notSource(path)) continue;
    const lang = langOf(path);
    for (const [kind, label, langs, , re] of MARKERS) {
      if (langs.includes(lang) && re.test(text))
        hits.push({ kind, label, lang, path, line: Number(line) });
    }
  }
  c.tightLoopStats = { files, hits };
  return c.tightLoopStats;
}

function countBy(hits) {
  const out = {};
  for (const h of hits) out[h.label] = (out[h.label] ?? 0) + 1;
  return out;
}

export function lintSuppressions() {
  const { files, hits } = sourceStats();
  const lines = files.reduce((a, f) => a + f.lines, 0);
  const sup = hits.filter((h) => h.kind === "suppression");
  return {
    count: sup.length,
    source_lines: lines,
    per_kloc: rate(sup.length, lines),
    by_marker: countBy(sup),
    samples: sup.slice(0, LIMIT.samples).map(at),
  };
}

function runnersIn(taskRunners, dir) {
  const index = new Map();
  for (const r of taskRunners ?? []) {
    if (
      r.runner === "pyproject-scripts" ||
      dirOf(r.file.replace(/(^|\/)\.cargo\//, "$1")) !== dir
    )
      continue;
    const e = index.get(r.runner) ?? { targets: {}, deps: {} };
    Object.assign(e.targets, r.targets);
    Object.assign(e.deps, r.deps ?? {});
    index.set(r.runner, e);
  }
  return index;
}

const bare = (seg) =>
  seg
    .trim()
    .replace(/^(?:(?:env|cross-env)\s+)?(?:[A-Za-z_]\w*=\S*\s+)+/, "")
    .replace(/^(?:env|cross-env)\s+/, "");
const SPLIT = /\s*(?:&&|\|\||;|\|)\s*/;
const segments = (body) =>
  body
    .split("\n")
    .flatMap((l) => l.split(SPLIT))
    .map(bare)
    .filter(Boolean);

function expandTarget(
  runner,
  name,
  index,
  depth = 0,
  seen = new Set([`${runner}:${name}`]),
) {
  const entry = index.get(runner);
  const out = [];
  for (const d of entry?.deps?.[name] ?? []) {
    if (depth >= 3 || entry.targets[d] == null || seen.has(`${runner}:${d}`))
      continue;
    seen.add(`${runner}:${d}`);
    out.push(...expandTarget(runner, d, index, depth + 1, seen));
  }
  for (const seg of segments(entry?.targets[name] ?? "")) {
    const refs =
      depth < 3
        ? requiredTargets(seg).filter(
            ([r, n]) =>
              n && index.get(r)?.targets[n] != null && !seen.has(`${r}:${n}`),
          )
        : [];
    if (!refs.length) {
      out.push(seg);
      continue;
    }
    for (const [r, n] of refs) {
      seen.add(`${r}:${n}`);
      out.push(...expandTarget(r, n, index, depth + 1, seen));
    }
  }
  return out;
}

const forwards = (runner, body) =>
  /^(npm|deno|composer|poe|mise)$/.test(runner) ||
  (runner === "just" && body.includes("{{")) ||
  (runner === "task" && body.includes("CLI_ARGS"));

function argReceiver(cmd, index, depth = 0) {
  const refs = requiredTargets(cmd);
  if (!refs.length) return cmd;
  if (refs.length !== 1 || depth >= 3) return null;
  const [runner, name] = refs[0];
  const body = name ? index.get(runner)?.targets[name] : null;
  // `yarn jest`: no script of that name, so the package manager runs the bin.
  if (body == null) return runner === "npm" ? cmd : null;
  if (!forwards(runner, body)) return null;
  const segs = segments(body);
  return segs.length === 1 ? argReceiver(segs[0], index, depth + 1) : null;
}

const WRAP = String.raw`(?:(?:npx|bunx|pnpx|pnpm\s+(?:exec|dlx)|pnpm|yarn(?:\s+exec)?|npm\s+exec|uv\s+run|uvx|poetry\s+run|pipenv\s+run|pdm\s+run|hatch\s+run|rye\s+run|bundle\s+exec|python3?\s+-m|dotenv\s+--)\s+(?:--?[\w-]+\s+)*)*(?:[\w.-]*\/)*`;
const runnerRe = (names) => new RegExp(`^${WRAP}(?:${names})(?![\\w-])`);
const FILE_RUNNERS = String.raw`jest|vitest|mocha|node\s+(?:--?[\w-]+(?:=\S+)?\s+)*--test|pytest|py\.test|go\s+test|cargo\s+test|rspec|phpunit`;
const FILE_RUNNER_RE = runnerRe(FILE_RUNNERS);
const TEST_RUNNER_RE = runnerRe(
  FILE_RUNNERS +
    String.raw`|ava|jasmine|karma|tap|bun\s+test|deno\s+test|unittest|nose2|gotestsum|cargo\s+nextest|mvnw?\s.*\b(?:test|verify|package|install)|gradlew?\s.*\b(?:test|check|build)|dotnet\s+test|rake(?:\s+\S+)*\s+(?:test|spec)|rails\s+test|mix\s+test|tox|nox|pest|swift\s+test|ctest|ng\s+test|zig\s+build\s+test|bats|playwright\s+test|cypress\s+run|react-scripts\s+test|turbo\s+(?:run\s+)?test|nx\s+(?:run-many|affected)\s.*\btest|nx\s+test|lerna\s+run\s+test|pnpm\s+(?:-r|--recursive)\s+(?:run\s+)?test|npm\s+(?:run\s+)?test\s.*--workspaces|yarn\s+workspaces\s.*\btest`,
);
const FANOUT_RE =
  /\bturbo\b|\bnx\s+(?:run-many|affected)\b|\blerna\s+run\b|\bpnpm\s+(?:-r|--recursive)\b|\s--workspaces\b|\s-ws\b|\byarn\s+workspaces\b/;
const STUB_RE = /no test specified/i;
const TEST_TARGET =
  /^(?:tests?|unit|spec)(?:[:_-](?:unit|all|ci|run|once))?$|^unit[:_-]tests?$/i;
const SINGLE_EXAMPLE =
  /\s(?:-t|-k|-run|--filter|--grep|--testNamePattern|--test-name-pattern|--tests)(?=[\s=]|$)|\s-Dtest=|::|\.(?:test|spec)\.[cm]?[jt]sx?\b|(?:^|[\s/])test_\w+\.py\b|\w_test\.(?:go|py)\b|_spec\.rb\b|\w(?:Tests?|IT)\.(?:java|kt|cs|php)\b/;
const RUNNER_ECO = [
  [
    "node",
    /\b(?:jest|vitest|mocha|ava|jasmine|karma|tap|node|bun|deno|playwright|cypress)\b/,
  ],
  ["python", /\b(?:pytest|py\.test|unittest|nose2|tox|nox)\b/],
  ["go", /\bgo\s+test\b|\bgotestsum\b/],
  ["rust", /\bcargo\b/],
  ["jvm", /\b(?:mvnw?|gradlew?)\b/],
  ["dotnet", /\bdotnet\b/],
  ["ruby", /\b(?:rspec|rake|rails)\b/],
  ["elixir", /\bmix\b/],
  ["php", /\b(?:phpunit|pest)\b/],
  ["swift", /\bswift\b/],
  ["cpp", /\bctest\b/],
  ["zig", /\bzig\b/],
];
const runnerEco = (cmd) =>
  RUNNER_ECO.find(([, re]) => re.test(cmd))?.[0] ?? null;

const NO_TARGET = {
  resolves: false,
  runs_tests: false,
  stub: false,
  fanout: false,
  single_file: false,
};

function resolveTarget(runner, name, index, cmd = null) {
  let body = index.get(runner)?.targets[name];
  // `tox -e py311` with factor envs runs [testenv].
  if (
    body == null &&
    runner === "tox" &&
    index.get("tox")?.targets.testenv != null
  ) {
    name = "testenv";
    body = index.get("tox").targets.testenv;
  }
  if (body == null) return { ...NO_TARGET };
  const leaves = expandTarget(runner, name, index);
  const stub = STUB_RE.test(body);
  const runs = !stub && leaves.some((s) => TEST_RUNNER_RE.test(s));
  const recv = runs && cmd ? argReceiver(cmd, index) : null;
  return {
    resolves: true,
    runs_tests: runs,
    stub,
    fanout: leaves.some((s) => FANOUT_RE.test(s)),
    single_file: recv != null && FILE_RUNNER_RE.test(recv),
    recipe: body.replace(/\s+/g, " ").trim().slice(0, 80),
  };
}

function resolveTest(command, index) {
  const cmd = bare(command);
  const refs = requiredTargets(cmd);
  if (refs.length) {
    const hit = refs.find(([, n]) => n && TEST_TARGET.test(n));
    return hit
      ? { target: hit.join(" "), ...resolveTarget(hit[0], hit[1], index, cmd) }
      : null;
  }
  if (!TEST_RUNNER_RE.test(cmd)) return null;
  return {
    direct: true,
    resolves: true,
    runs_tests: true,
    stub: false,
    fanout: FANOUT_RE.test(cmd),
    single_file: FILE_RUNNER_RE.test(cmd),
  };
}

const DOC_NAME =
  /^(?:readme|agents|contributing|development|developing|hacking|getting[-_]started|setup)\.(?:md|markdown|rst)$/i;
const TOOL_DOC =
  /(^|\/)(?:\.agents|\.claude|\.cursor|\.github\/(?:skills|prompts|instructions|agents)|skills)\//;
const DIR_FLAG =
  /^(?:--prefix|-C|--cwd|--dir|--directory|-w|--workspace|--filter|-F)$/;
const CD_RE = /(?:^|&&|;)\s*(?:\$\s+)?(?:cd|pushd)\s+([^\s;&|]+)/g;

function docFiles(facts, appDirs) {
  const files = new Set(
    agentDocFiles(facts.briefing?.file ?? null, {
      devOnly: true,
      paths: facts.config?.paths,
    }),
  );
  const dirs = new Set([".", ...appDirs]);
  for (const p of trackedFiles())
    if (DOC_NAME.test(base(p)) && dirs.has(dirOf(p))) files.add(p);
  return [...files].filter((p) => !TOOL_DOC.test(p));
}

function cdBefore(lines, lineNo) {
  for (let i = lineNo - 1; i >= 0 && i >= lineNo - 30; i--) {
    if (i < lineNo - 1 && /^\s*(?:`{3,}|~{3,})/.test(lines[i])) break;
    const hits = [...(lines[i] ?? "").replace(PROMPT_RE, "").matchAll(CD_RE)];
    if (hits.length) return hits[hits.length - 1][1];
  }
  return null;
}

function retarget(cmd) {
  if (!/^(?:npm|yarn|pnpm|bunx?|make|just|task)\s/.test(cmd))
    return { to: null, cmd };
  const toks = cmd.split(/\s+/);
  for (let i = 1; i < toks.length; i++) {
    const eq = toks[i].match(
      /^(?:--prefix|--cwd|--dir|--directory|--workspace|--filter)=(.+)$/,
    );
    if (eq)
      return {
        to: eq[1],
        cmd: [...toks.slice(0, i), ...toks.slice(i + 1)].join(" "),
      };
    if (DIR_FLAG.test(toks[i]) && toks[i + 1])
      return {
        to: toks[i + 1],
        cmd: [...toks.slice(0, i), ...toks.slice(i + 2)].join(" "),
      };
  }
  return { to: null, cmd };
}

const OUTSIDE_CD_RE = /^[/~$\\]|^[A-Za-z]:/;
const ABSOLUTE_CD_RE = /^[/\\]|^[A-Za-z]:/;
function place(to, from, ctx) {
  const t = to
    .replace(/^["']|["']$/g, "")
    .replace(/^\{?\.\//, "")
    .replace(/(?:\}|\.\.\.)$/, "")
    .replace(/\/+$/, "");
  if (ABSOLUTE_CD_RE.test(t)) return null;
  if (ctx.names.has(t)) return ctx.names.get(t);
  const p = posix.normalize(posix.join(from, t));
  if (p.startsWith("..")) return null;
  return ctx.owner(p, true) ?? (p === "." ? "." : null);
}

function extraStarts(lines, cli = new Set()) {
  const out = [];
  const runsCli = (s, inline) =>
    cli.has(toolName(s)) && (!inline || /\s/.test(s));
  const add = (text, line, elsewhere, inline = false, cliRun = true) => {
    const cmd = text
      .replace(PROMPT_RE, "")
      .split(/\s*(?:&&|;)\s*/)
      .map((s) => s.trim().replace(/^(?:\$|>)\s+/, ""))
      .find(
        (s) =>
          START_RUN.test(s) ||
          INTERPRETER_FILE.test(s) ||
          (cliRun && runsCli(s, inline)),
      );
    const to =
      text
        .replace(PROMPT_RE, "")
        .match(/(?:^|&&|;)\s*(?:\$\s+)?(?:cd|pushd)\s+([^\s;&|]+)/)?.[1] ??
      null;
    if (cmd)
      out.push({
        line,
        command: cmd.slice(0, 80),
        elsewhere: elsewhere || to != null,
        to,
      });
  };
  for (const b of codeBlocks(lines)) {
    if (!SHELL_LANG_RE.test(b.lang ?? "")) continue;
    const prompted = lines
      .slice(b.start, b.end - 1)
      .some((l) => PROMPT_RE.test(l));
    for (let i = b.start; i < b.end - 1; i++) {
      add(
        lines[i],
        i + 1,
        cdBefore(lines, i + 1) != null,
        false,
        !prompted || PROMPT_RE.test(lines[i]),
      );
    }
  }
  outsideCodeBlocks(lines).forEach((l, i) => {
    for (const m of l.matchAll(/`([^`]+)`/g)) add(m[1], i + 1, false, true);
  });
  return out;
}

function mergeExtraStarts(found, lines, cli) {
  const seen = new Set(found.map((c) => `${c.line}:${c.command}`));
  for (const c of extraStarts(lines, cli))
    if (!seen.has(`${c.line}:${c.command}`)) found.push(c);
  return found;
}

function resolveCommandCwd(to, home) {
  if (!to) return home.startsWith("..") ? null : home;
  const target = to.replace(/^["']|["']$/g, "");
  if (OUTSIDE_CD_RE.test(target)) return null;
  const cwd = posix.normalize(posix.join(home, target));
  return cwd.startsWith("..") ? null : cwd;
}

function resolveCommandDir(c, to, home, ctx) {
  let dir = c.elsewhere ? (to ? place(to, home, ctx) : null) : home;
  const r = retarget(c.command);
  if (r.to && dir != null) dir = place(r.to, dir, ctx);
  return { dir, command: r.cmd };
}

function docCommandEntry(c, file, lines, home, ctx) {
  const to = c.to ?? cdBefore(lines, c.line);
  const { dir, command } = resolveCommandDir(c, to, home, ctx);
  if (dir == null) return null;
  return {
    file,
    line: c.line,
    command,
    dir,
    cwd: resolveCommandCwd(to, home),
  };
}

function docCommands(docs, ctx) {
  const out = [];
  for (const file of docs) {
    const text = readSafe(file) ?? "";
    const lines = text.split(/\r?\n/);
    const home = ctx.owner(file) ?? ".";
    for (const c of mergeExtraStarts(extractCommands(text), lines, ctx.cli)) {
      const entry = docCommandEntry(c, file, lines, home, ctx);
      if (entry) out.push(entry);
    }
  }
  return out;
}

function ciFiles(facts) {
  const ci = facts.guardrails?.ci_workflows;
  const files = ci ? [...ci.workflows, ...ci.other_provider_files] : [];
  return files.map(({ path, provider }) => {
    const raw = readSafe(path) ?? "";
    return {
      path,
      provider,
      raw,
      text: stripCommentLines(ciText(path, provider)),
    };
  });
}

function appCiText(app, ctx) {
  if (app.dir === ".") return "";
  const t = ctx.ciText;
  if (!(
    t.includes(app.dir) ||
    (app.name && t.includes(app.name)) ||
    FANOUT_RE.test(t)
  ))
    return "";
  const idx = ctx.index(app.dir);
  const out = [];
  for (const [runner, e] of idx) {
    for (const name of Object.keys(e.targets)) {
      if (new RegExp(`(?<![\\w:-])${reEscape(name)}(?![\\w:-])`).test(t))
        out.push(...expandTarget(runner, name, idx));
    }
  }
  return out.join("\n");
}

function ciSources(app, ctx) {
  if (!ctx.ciSourceCache.has(app.dir)) {
    const extra = appCiText(app, ctx);
    ctx.ciSourceCache.set(
      app.dir,
      extra
        ? [...ctx.ci, { path: `${app.dir} scripts`, raw: "", text: extra }]
        : ctx.ci,
    );
  }
  return ctx.ciSourceCache.get(app.dir);
}
const ciHit = (sources, test) =>
  sources.find((s) => test(s.text))?.path ?? null;

const E2E_SEG =
  /^(?:e2e|e2e[-_]tests?|end[-_]to[-_]end|cypress|playwright|integration_test)$/i;
const INT_SEG = /^(?:integration|integration[-_]tests?)$/i;
const E2E_CONFIGS = [
  ["playwright", /^playwright(\.[\w-]+)?\.config\.[cm]?[jt]s$/],
  ["cypress", /^cypress(\.config\.[cm]?[jt]s|\.json)$/],
  ["webdriverio", /^wdio(\.[\w-]+)?\.conf\.[cm]?[jt]s$/],
  ["detox", /^\.detoxrc(\.\w+)?$|^detox\.config\.[cm]?[jt]s$/],
];
const ENTRY_FILE =
  /(?:^|\/)(?:Dockerfile|Containerfile|Procfile|(?:docker-)?compose(?:\.[\w-]+)?\.ya?ml|main\.go|src\/main\.rs|src\/bin\/[^/]+\.rs|__main__\.py|manage\.py|wsgi\.py|asgi\.py|app\.py|main\.py|\w*Application\.(?:java|kt)|Program\.cs|config\.ru|bin\/rails|artisan|public\/index\.php|main\.swift|src\/main\.zig|main\.(?:c|cc|cpp)|Main\.(?:java|kt)|lib\/main\.dart|lib\/[^/]+\/application\.ex|AndroidManifest\.xml)$/;
export const UNSURE_E2E_ENTRY =
  /(?:^|\/)(?:Main\.(?:java|kt)|lib\/main\.dart|lib\/[^/]+\/application\.ex|AndroidManifest\.xml)$/;
const NOT_ENTRY_DIR =
  /(^|\/)(tests?|spec|__tests__|examples?|samples?|scripts|tools|docs?|docs?_src|docs?_examples)\//;
const NOT_START_DIR =
  /(^|\/)(tests?|spec|__tests__|examples?|samples?|scripts|tools|extras|bench[\w-]*|benchmarks?|profiling|docs?)\//;
const NOT_START_FILE =
  /(?:^|\/)(?:setup|noxfile|conftest|fabfile|tasks|manage)\.py$/;
const isStartFile = (p) => !NOT_START_DIR.test(p) && !NOT_START_FILE.test(p);
const SEED_FILE =
  /(?:^|\/)(?:seeds?|seed[-_]data)\/|(?:^|\/)db\/seeds\.rb$|(?:^|\/)seed[\w.-]*\.(?:sql|[cm]?[jt]s|py|rb|json|ya?ml|sh)$|(?:^|\/)db\/fixtures\//i;
const COVERAGE_FILE =
  /^(?:jest\.config\.[cm]?[jt]s(?:on)?|(?:vitest|vite)\.config\.[cm]?[jt]s|vitest\.workspace\.[cm]?[jt]s|\.nycrc(?:\.json|\.ya?ml)?|nyc\.config\.[cm]?js|\.c8rc(?:\.json)?|package\.json|pytest\.ini|pyproject\.toml|setup\.cfg|tox\.ini|\.coveragerc|\.testcoverage\.ya?ml|pom\.xml|build\.gradle(?:\.kts)?|\.?tarpaulin\.toml|.+\.csproj|Directory\.Build\.props|\.simplecov|spec_helper\.rb|test_helper\.rb|\.?codecov\.ya?ml|[Mm]akefile|GNUmakefile|[Jj]ustfile|Taskfile\.ya?ml|noxfile\.py)$/;
const MANIFEST_FILE =
  /^(?:package\.json|pom\.xml|build\.gradle(?:\.kts)?|go\.mod|pyproject\.toml|requirements[\w.-]*\.txt|Gemfile|Cargo\.toml|composer\.json|mix\.exs|.+\.csproj)$/;

function newBucket() {
  return {
    tests: 0,
    top: [],
    e2e_dirs: new Set(),
    e2e_configs: [],
    failsafe: [],
    e2e_classes: [],
    e2e_files: 0,
    entry: [],
    seeds: [],
    coverage: [],
    manifests: [],
    sorbet: false,
    evals: [],
    skills: 0,
    functions: [],
  };
}

const EVAL_CONFIG_RE = /^promptfooconfig\.(?:ya?ml|json|[cm]?[jt]s)$/;
const EVAL_FILE_RE = /\.evals?\.(?:[cm]?[jt]sx?|py|ya?ml|json|jsonl)$/;
const EVALS_DIR_RE = /^(?:[\w-]*[-_])?evals$/i;
const EVAL_DIR_RE = /^eval$/i;
const EVAL_DATA_RE = /\.(?:jsonl?|ya?ml|csv|tsv)$/i;
const CONTRIBUTOR_SKILL_RE = /(?:^|\/)\.(?:claude|agents|cursor)\//;
const FUNCTIONS_FILE_RE =
  /^(?:serverless\.(?:ya?ml|json|[cm]?[jt]s)|wrangler\.(?:toml|jsonc?)|host\.json|netlify\.toml|vercel\.json|samconfig\.toml)$/;

function pushUnique(arr, v, cap) {
  if (arr.length < cap && !arr.includes(v)) arr.push(v);
}

function e2eSegmentIndex(segs, isTest) {
  return segs.findIndex(
    (s, i) =>
      E2E_SEG.test(s) ||
      (INT_SEG.test(s) &&
        (isTest ||
          (i > 0 && /^(?:tests?|spec|__tests__)$/i.test(segs[i - 1])))),
  );
}

function noteEvalPaths(b, segs, name, home, p) {
  if (EVAL_CONFIG_RE.test(name))
    pushUnique(b.evals, { kind: "promptfoo", path: p }, 10);
  else if (EVAL_FILE_RE.test(name))
    pushUnique(b.evals, { kind: "eval files", path: p }, 10);
  else {
    const i = segs.findIndex(
      (s) =>
        EVALS_DIR_RE.test(s) ||
        (EVAL_DIR_RE.test(s) && EVAL_DATA_RE.test(name)),
    );
    const dir = i === -1 ? null : inDir(home, segs.slice(0, i + 1).join("/"));
    if (dir && !b.evals.some((e) => e.path === dir))
      pushUnique(b.evals, { kind: "evals dir", path: dir }, 10);
  }
}

function noteServerless(b, name, p) {
  if (
    FUNCTIONS_FILE_RE.test(name) ||
    (/^template\.ya?ml$/.test(name) &&
      /AWS::Serverless/.test(readSafe(p) ?? ""))
  )
    pushUnique(b.functions, p, 5);
}

function noteE2eForFile(b, p, info) {
  const { name, r, segs, home, isTest } = info;
  const e2e = e2eSegmentIndex(segs, isTest);
  if (e2e !== -1) b.e2e_dirs.add(inDir(home, segs.slice(0, e2e + 1).join("/")));
  for (const [kind, re] of E2E_CONFIGS)
    if (re.test(name)) pushUnique(b.e2e_configs, { kind, path: p }, 20);
  if (/IT\.(?:java|kt)$/.test(name)) pushUnique(b.failsafe, p, 1);
  if (/E2ETests?\.(?:java|kt)$/.test(name)) pushUnique(b.e2e_classes, p, 1);
  if (
    e2e !== -1 ||
    /(?:IT|E2ETests?|IntegrationTests?)\.(?:java|kt)$/.test(name) ||
    /(?:^|\/)(?:test\/features|src\/androidTest)\//.test(r)
  )
    b.e2e_files++;
}

function noteFileKinds(b, p, name, r, isTest) {
  if (ENTRY_FILE.test(r) && !isTest && !NOT_ENTRY_DIR.test(r))
    pushUnique(b.entry, p, LIMIT.samples);
  if (COVERAGE_FILE.test(name)) pushUnique(b.coverage, p, 100);
  if (MANIFEST_FILE.test(name)) pushUnique(b.manifests, p, 50);
  if (/(^|\/)sorbet\/config$/.test(r)) b.sorbet = true;
  if (name === "SKILL.md" && !CONTRIBUTOR_SKILL_RE.test(p)) b.skills++;
}

function classifyTrackedFile(p, owner, buckets) {
  const own = owner(p) ?? "";
  if (!buckets.has(own)) buckets.set(own, newBucket());
  const b = buckets.get(own);
  const name = base(p);
  const home = owner.root(p) ?? ".";
  const r = rel(p, home);
  if (SEED_FILE.test(r)) pushUnique(b.seeds, p, LIMIT.samples);
  if (SKIP_PATH.test(p)) return;
  if (dirOf(p) === (own || ".")) b.top.push(p);
  const isTest = Boolean(testFileEcosystem(p));
  if (isTest) b.tests++;
  const segs = r.split("/").slice(0, -1);
  noteE2eForFile(b, p, { name, r, segs, home, isTest });
  noteFileKinds(b, p, name, r, isTest);
  noteEvalPaths(b, segs, name, home, p);
  noteServerless(b, name, p);
}

function scanTree(owner) {
  const buckets = new Map();
  for (const p of trackedFiles()) classifyTrackedFile(p, owner, buckets);
  return buckets;
}

const COMPILED = new Set([
  "go",
  "rust",
  "jvm",
  "dotnet",
  "swift",
  "cpp",
  "zig",
]);
const TYPECHECK_ECO = {
  node: /^(?:tsc|tsgo|svelte-check|flow check)$/,
  python: /^(?:mypy|pyright|pyre|pyrefly|pytype)$/,
  ruby: /^(?:sorbet|srb tc)$/,
  php: /^(?:phpstan|psalm)$/,
  elixir: /^dialyzer$/,
};
const CHECKER = {
  node: "tsc",
  python: "mypy/pyright",
  ruby: "sorbet",
  php: "phpstan/psalm",
  elixir: "dialyzer",
};
const TSCONFIG = /^tsconfig(\.[\w-]+)?\.json$/;

const stripJsonComments = (text) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ""))
    .replace(/(^|[^:"])\/\/[^\n]*/g, "$1");

function tsStrictIn(path, depth = 0) {
  const raw = readSafe(path);
  if (raw == null) return null;
  const text = stripJsonComments(raw);
  const m = /"strict"\s*:\s*(true|false)/.exec(text);
  if (m) return m[1] === "true" ? `${path}:${lineAt(text, m.index)}` : null;
  const ext = /"extends"\s*:\s*(\[[^\]]*\]|"[^"]*")/.exec(text);
  if (!ext || depth >= 3) return null;
  for (const v of (ext[1].match(/"[^"]+"/g) ?? []).map((s) => s.slice(1, -1))) {
    if (!v.startsWith(".")) {
      if (/strict/.test(v))
        return `${path}:${lineAt(text, ext.index)} (extends ${v})`;
      continue;
    }
    let target = posix.normalize(posix.join(dirOf(path), v));
    if (!target.endsWith(".json")) target += ".json";
    const hit = tsStrictIn(target, depth + 1);
    if (hit) return hit;
  }
  return null;
}

function iniKeyLine(text, sectionRe, keyRe) {
  let inSection = sectionRe === null;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (sectionRe && /^\s*\[/.test(lines[i])) {
      inSection = sectionRe.test(lines[i].trim());
      continue;
    }
    if (inSection && keyRe.test(lines[i])) return i + 1;
  }
  return null;
}

const PY_STRICT = [
  [/^pyproject\.toml$/, /^\[tool\.mypy\]$/, /^\s*strict\s*=\s*true\b/i],
  [
    /^pyproject\.toml$/,
    /^\[tool\.(?:based)?pyright\]$/,
    /^\s*typeCheckingMode\s*=\s*["'](?:strict|all)["']/,
  ],
  [
    /^\.?mypy\.ini$|^setup\.cfg$/,
    /^\[mypy\]$/,
    /^\s*strict\s*=\s*(?:true|1|yes|on)\b/i,
  ],
  [/^pyrightconfig\.json$/, null, /"typeCheckingMode"\s*:\s*"(?:strict|all)"/],
];

function pyStrict(configs, ciText) {
  for (const p of configs) {
    for (const [file, section, key] of PY_STRICT) {
      if (!file.test(base(p))) continue;
      const line = iniKeyLine(readSafe(p) ?? "", section, key);
      if (line) return `${p}:${line}`;
    }
  }
  return /\bmypy\b[^\n]*\s--strict\b/.test(ciText) ? "CI: mypy --strict" : null;
}

function phpStrict(configs) {
  for (const p of configs) {
    const text = readSafe(p) ?? "";
    const level = /^\s*level\s*:\s*(max|\d+)/m.exec(text);
    if (
      /^phpstan/.test(base(p)) &&
      level &&
      (level[1] === "max" || Number(level[1]) >= 8)
    )
      return `${p}:${lineAt(text, level.index)}`;
    const psalm = /errorLevel\s*=\s*"1"/.exec(text);
    if (/^psalm/.test(base(p)) && psalm)
      return `${p}:${lineAt(text, psalm.index)}`;
  }
  return null;
}

function typecheckToolsIn(text) {
  return [
    ...new Set([
      ...classifyTools(text).typecheck,
      ...(/\bsrb\s+tc\b/.test(text) ? ["srb tc"] : []),
      ...(/\bdialyzer\b/.test(text) ? ["dialyzer"] : []),
    ]),
  ];
}

function compiledTypeFact(eco, compile, sources) {
  const steps = compile[eco] ?? [];
  const where = ciHit(
    sources,
    (t) => (classifyCompile(t)[eco] ?? []).length > 0,
  );
  return {
    ecosystem: eco,
    checker: "compiler",
    strict: true,
    strict_source: "compiled",
    ci: steps.length ? `${where}: ${steps.join(", ")}` : null,
  };
}

function nodeStrictSource(local, ctx) {
  const own = local.top.filter((p) => TSCONFIG.test(base(p)));
  const tsconfigs = (
    own.length ? own : ctx.rootTop.filter((p) => TSCONFIG.test(p))
  ).sort((a, b) =>
    base(a) === "tsconfig.json"
      ? -1
      : base(b) === "tsconfig.json"
        ? 1
        : a.localeCompare(b),
  );
  for (const p of tsconfigs) {
    const src = tsStrictIn(p);
    if (src) return src;
  }
  return null;
}

function strictSourceFor(eco, ctx, local) {
  const { configs, text, sigils } = ctx;
  if (eco === "node") return nodeStrictSource(local, ctx);
  if (eco === "python") return pyStrict(configs, text);
  if (eco === "ruby") {
    const strict = sigils.find((h) => h.label === "strict");
    return strict ? `${at(strict)} (# typed: strict)` : null;
  }
  if (eco === "php") return phpStrict(configs);
  return "dialyzer has no strict mode";
}

function typedEcoFact(eco, ctx, local) {
  const { sources, tools } = ctx;
  const lang =
    eco === "node" ? "TypeScript" : eco === "python" ? "Python" : null;
  const lines = lang ? (local.lines[lang] ?? 0) : 0;
  const strictSource = strictSourceFor(eco, ctx, local);
  const ecoTools = tools.filter(
    (t) =>
      TYPECHECK_ECO[eco]?.test(t) ||
      !Object.values(TYPECHECK_ECO).some((re) => re.test(t)),
  );
  const hatches = lang
    ? local.hits.filter((h) => h.kind === "hatch" && h.lang === lang)
    : [];
  const where = ciHit(sources, (t) =>
    ecoTools.some(
      (x) => classifyTools(t).typecheck.includes(x) || t.includes(x),
    ),
  );
  return {
    ecosystem: eco,
    checker: CHECKER[eco],
    strict: Boolean(strictSource),
    strict_source: strictSource,
    escape_hatches: {
      count: hatches.length,
      lines,
      per_kloc: rate(hatches.length, lines),
      by_marker: countBy(hatches),
      samples: hatches.slice(0, 3).map(at),
    },
    ci: ecoTools.length ? `${where}: ${ecoTools.join(", ")}` : null,
  };
}

function shouldSkipEco(eco, local, sorbet) {
  const lang =
    eco === "node" ? "TypeScript" : eco === "python" ? "Python" : null;
  const lines = lang ? (local.lines[lang] ?? 0) : 0;
  return (eco === "node" && !lines) || (eco === "ruby" && !sorbet);
}

function typeFacts(app, ctx, local) {
  const sources = ciSources(app, ctx);
  const text = sources.map((s) => s.text).join("\n");
  const tools = typecheckToolsIn(text);
  const compile = classifyCompile(text);
  const configs = [...local.top, ...(app.dir === "." ? [] : ctx.rootTop)];
  const sigils = local.hits.filter((h) => h.kind === "sigil");
  const sorbet =
    sigils.length > 0 ||
    local.sorbet ||
    ctx.preCommitTypecheck.includes("sorbet") ||
    tools.some((t) => TYPECHECK_ECO.ruby.test(t));
  const typeCtx = { ...ctx, sources, tools, text, configs, sigils };
  const out = [];
  for (const eco of app.ecosystems) {
    if (shouldSkipEco(eco, local, sorbet)) continue;
    if (COMPILED.has(eco)) {
      out.push(compiledTypeFact(eco, compile, sources));
      continue;
    }
    if (!CHECKER[eco]) continue;
    out.push(typedEcoFact(eco, typeCtx, local));
  }
  return out;
}

function viaRoot(app, c, ctx, resolve) {
  const root = resolve(c.command, ctx.index("."));
  if (!root) return null;
  const name = requiredTargets(bare(c.command))[0]?.[1];
  if (root.fanout && name) {
    const own = ctx.index(app.dir);
    const runner = [...own.keys()].find(
      (r) => own.get(r).targets[name] != null,
    );
    const mine = runner
      ? resolve(`${runner === "npm" ? "npm run" : runner} ${name}`, own)
      : null;
    return { ...(mine ?? NO_TARGET), single_file: false, via: "fan-out" };
  }
  if (root.direct) {
    const eco = runnerEco(bare(c.command));
    return (eco ? app.ecosystems.includes(eco) : !ctx.rootIsApp)
      ? { ...root, via: "root" }
      : null;
  }
  return ctx.rootIsApp ? null : { ...root, single_file: false, via: "root" };
}

function testCommands(app, ctx) {
  const cmds = [];
  for (const c of ctx.commands) {
    const r =
      c.dir === app.dir
        ? resolveTest(c.command, ctx.index(app.dir))
        : c.dir === "."
          ? viaRoot(app, c, ctx, resolveTest)
          : null;
    if (!r) continue;
    cmds.push({
      file: c.file,
      line: c.line,
      command: c.command,
      dir: c.dir,
      ...r,
      example: r.runs_tests && SINGLE_EXAMPLE.test(` ${c.command}`),
    });
  }
  const score = (c) =>
    c.single_file || c.example ? 3 : c.runs_tests ? 2 : c.resolves ? 1 : 0;
  return cmds.sort((a, b) => score(b) - score(a));
}

function testFacts(app, ctx, local, cmds) {
  const inline = new Set(
    local.hits.filter((h) => h.kind === "inline_test").map((h) => h.path),
  ).size;
  return {
    test_files: local.tests + inline,
    commands: cmds
      .slice(0, LIMIT.samples)
      .map(
        ({
          file,
          line,
          command,
          target,
          recipe,
          via,
          resolves,
          runs_tests,
          stub,
          single_file,
        }) => ({
          file,
          line,
          command,
          target: target ?? null,
          recipe: recipe ?? null,
          via: via ?? null,
          resolves,
          runs_tests,
          stub,
          single_file,
        }),
      ),
    single_test_examples: cmds
      .filter((c) => c.example)
      .slice(0, 3)
      .map((c) => `${c.file}:${c.line}`),
  };
}

const RUN_TARGET = {
  npm: "npm run",
  make: "make",
  just: "just",
  task: "task",
  mise: "mise run",
  poe: "poe",
  deno: "deno task",
  composer: "composer run",
  tox: "tox -e",
};

function fanOutTask(cmd) {
  const m =
    cmd.match(/(?<![\w./-])turbo\s+(?:run\s+)?([\w:-]+)/) ??
    cmd.match(
      /(?<![\w./-])nx\s+(?:run-many|affected)\b.*?\s(?:-t|--targets?)[=\s]+([\w:-]+)/,
    ) ??
    cmd.match(/(?<![\w./-])lerna\s+run\s+([\w:-]+)/);
  return m?.[1] ?? null;
}

function commandLeaves(c, app, ctx) {
  const index = ctx.index(c.dir);
  const out = [];
  for (const seg of segments(bare(c.command))) {
    const refs = requiredTargets(seg).filter(
      ([r, n]) => n && index.get(r)?.targets[n] != null,
    );
    if (!refs.length) out.push(seg);
    for (const [r, n] of refs) out.push(...expandTarget(r, n, index));
  }
  const name =
    c.via === "fan-out"
      ? requiredTargets(bare(c.command))[0]?.[1]
      : c.dir === "." && app.dir !== "."
        ? fanOutTask(bare(c.command))
        : null;
  const own = ctx.index(app.dir);
  for (const [r, e] of name ? own : [])
    if (e.targets[name] != null) out.push(...expandTarget(r, name, own));
  return out;
}

const SECRETS_WRAP =
  /^(?:(?:doppler|op|infisical|teller)\s+run|(?:aws-vault|chamber)\s+exec)\b.*?\s--\s+/;
const wrapsRunner = (leaves) =>
  leaves.some(
    (l) =>
      SECRETS_WRAP.test(l) && TEST_RUNNER_RE.test(l.replace(SECRETS_WRAP, "")),
  );

const WRAP_RE = new RegExp(`^${WRAP}`);
const runnerOf = (seg) =>
  seg.trim().match(TEST_RUNNER_RE)?.[0].replace(WRAP_RE, "").split(/\s+/)[0] ||
  null;

function resolveBuild(command, index) {
  const cmd = bare(command);
  if (!isBuild(cmd)) return null;
  const hit = requiredTargets(cmd).find(
    ([, n]) => n && BUILD_TARGET_RE.test(n),
  );
  if (!hit)
    return {
      direct: true,
      resolves: true,
      runs_tests: false,
      stub: false,
      fanout: FANOUT_RE.test(cmd),
      single_file: false,
    };
  const body = index.get(hit[0])?.targets[hit[1]];
  if (body == null) return { ...NO_TARGET, target: hit.join(" ") };
  return {
    ...NO_TARGET,
    target: hit.join(" "),
    resolves: true,
    fanout: expandTarget(hit[0], hit[1], index).some((s) => FANOUT_RE.test(s)),
  };
}

function buildCommands(app, ctx) {
  const out = [];
  for (const c of ctx.commands) {
    const r =
      c.dir === app.dir
        ? resolveBuild(c.command, ctx.index(app.dir))
        : c.dir === "."
          ? viaRoot(app, c, ctx, resolveBuild)
          : null;
    if (
      r?.resolves &&
      !out.some((o) => o.command === c.command && o.dir === c.dir)
    )
      out.push({ ...c, ...r });
  }
  return out;
}

function headlessInput(app, ctx, cmds) {
  const index = ctx.index(app.dir);
  const commands = cmds
    .filter(
      (c) =>
        c.runs_tests ||
        (c.resolves && !c.stub && wrapsRunner(commandLeaves(c, app, ctx))),
    )
    .map((c) => ({
      ...c,
      scoped: Boolean(
        c.target && OPT_OUT_TARGET.test(c.target.split(" ")[1] ?? ""),
      ),
    }));
  const optOuts = [];
  for (const [runner, e] of index) {
    for (const name of Object.keys(e.targets)) {
      if (
        !OPT_OUT_TARGET.test(name) ||
        !resolveTarget(runner, name, index).runs_tests
      )
        continue;
      const named = (c) =>
        c.dir === app.dir &&
        requiredTargets(bare(c.command)).some(
          ([r, n]) => r === runner && n === name,
        );
      const doc = ctx.commands.find(named);
      if (!doc)
        optOuts.push({
          command: `${RUN_TARGET[runner] ?? runner} ${name}`,
          name,
          leaves: expandTarget(runner, name, index),
        });
      else if (!commands.some(named)) commands.push({ ...doc, scoped: true });
    }
  }
  const isTest = (b) =>
    commands.some(
      (c) => c.file === b.file && c.line === b.line && c.command === b.command,
    );
  return {
    commands: commands.map((c) => ({
      file: c.file,
      line: c.line,
      command: c.command,
      scoped: c.scoped,
      leaves: commandLeaves(c, app, ctx),
    })),
    builds: buildCommands(app, ctx)
      .filter((b) => !isTest(b))
      .map((c) => ({
        file: c.file,
        line: c.line,
        command: c.command,
        leaves: commandLeaves(c, app, ctx),
      })),
    opt_outs: optOuts,
    recipe_files: [...new Set([app.dir, "."].flatMap(ctx.runnerFiles))],
  };
}

const E2E_CI = {
  playwright: /\bplaywright\s+test\b|playwright-github-action/,
  cypress: /\bcypress\s+run\b|cypress-io\/github-action/,
  webdriverio: /\bwdio\b/,
  detox: /\bdetox\s+test\b/,
  failsafe:
    /\bmvnw?\b[^\n]*\b(?:verify|install|integration-test|failsafe:\w+)\b|\bgradlew?\b[^\n]*\bintegrationTest\b/,
  espresso: /\bconnected\w*(?:AndroidTest|Check)\b|android-emulator-runner/,
};
const E2E_DEPS = [
  ["espresso", /\bespresso-core\b|\buiautomator\b/],
  ["wallaby", /\{\s*:(?:wallaby|hound)\b/],
  ["selenium", /\bselenium-java\b/],
  ["playwright-java", /\bcom\.microsoft\.playwright\b/],
];
const runsIntegrationMarker = (t) =>
  t.split("\n").some((l) => {
    if (!/\bpytest\b/.test(l)) return false;
    const m = l.match(/\s-m\s*(?:"([^"]*)"|'([^']*)'|(\S+))/);
    return !m || /(?<!\bnot\s+)\bintegration\b/.test(m[1] ?? m[2] ?? m[3]);
  });
const E2E_RUNNERS = [
  E2E_CI.playwright,
  E2E_CI.cypress,
  E2E_CI.webdriverio,
  E2E_CI.detox,
];
const EVAL_KINDS = new Set([
  "promptfoo",
  "eval files",
  "evals dir",
  "eval framework",
]);
const EVAL_CI =
  /\bpromptfoo\b[^\n]*\beval\b|\bbraintrust\s+eval\b|\bdeepeval\s+test\b|\binspect\s+eval\b|\bclaude\s+plugin\s+eval\b|\b(?:npm|yarn|pnpm|bun)\s+(?:run\s+)?evals?(?![\w-])|\b(?:make|just|task)\s+evals?(?![\w-])|\b(?:uv|poetry|pdm|hatch)\s+run\s+[\w-]*evals?(?![\w-])/;
const E2E_TASK =
  /\b(?:npm|yarn|pnpm|bun|make|just|task|nx|turbo|gradlew?|mvnw?|tox|nox|mix|go|cargo|dotnet|pytest)\b[^\n]*(?<!\bnot\s+)\b(?:e2e|integration(?:[-_]?tests?)?|integrationTest)\b/i;

function collectBucketSuites(own, shared) {
  const suites = [];
  for (const b of [own, shared]) {
    for (const d of b.e2e_dirs) suites.push({ kind: "dir", path: d });
    for (const c of b.e2e_configs) suites.push({ kind: c.kind, path: c.path });
    for (const p of b.failsafe) suites.push({ kind: "failsafe", path: p });
    for (const p of b.e2e_classes)
      suites.push({ kind: "e2e test class", path: p });
  }
  for (const e of [...own.evals, ...shared.evals])
    if (suites.filter((s) => s.kind === e.kind).length < 2)
      suites.push({ ...e });
  return suites;
}

function pushManifestDep(suites, kind, path, extra = {}) {
  if (suites.some((s) => s.kind === kind)) return;
  suites.push({ kind, path, dependency: true, ...extra });
}

function suitesFromManifests(own, suites) {
  for (const p of own.manifests) {
    const text = readSafe(p) ?? "";
    const ev =
      /(?:^|["'\s])(deepeval|inspect[-_]ai|promptfoo|braintrust|autoevals|ragas)(?=["'\s=<>~^@]|$)/m.exec(
        text,
      );
    if (ev)
      pushManifestDep(
        suites,
        "eval framework",
        `${p}:${lineAt(text, ev.index + ev[0].indexOf(ev[1]))}`,
        { tool: ev[1] },
      );
    const tc = /testcontainers/i.exec(text);
    if (tc)
      suites.push({
        kind: "testcontainers",
        path: `${p}:${lineAt(text, tc.index)}`,
        dependency: true,
      });
    const fs = /maven-failsafe-plugin/.exec(text);
    if (fs && !suites.some((s) => s.kind === "failsafe"))
      suites.push({ kind: "failsafe", path: `${p}:${lineAt(text, fs.index)}` });
    for (const [kind, re] of E2E_DEPS) {
      const m = re.exec(text);
      if (m) pushManifestDep(suites, kind, `${p}:${lineAt(text, m.index)}`);
    }
  }
}

function suitesFromPytestMarkers(own, suites) {
  for (const p of own.top.filter((f) =>
    /^(?:pytest\.ini|pyproject\.toml|setup\.cfg|tox\.ini)$/.test(base(f)),
  )) {
    const text = readSafe(p) ?? "";
    const m = /^\s*markers\s*=.*(?:\n(?:[ \t]+|\s*["']).*)*/m.exec(text);
    const hit = m && /\bintegration\b/.exec(m[0]);
    if (hit)
      suites.push({
        kind: "pytest marker",
        path: `${p}:${lineAt(text, m.index + hit.index)}`,
      });
  }
}

function e2eCiMatcher(s, app) {
  const where = s.path.replace(/:\d+$/, "");
  if (
    [
      "testcontainers",
      "wallaby",
      "selenium",
      "playwright-java",
      "e2e test class",
    ].includes(s.kind)
  )
    return (t) => classifyTools(t).test.length > 0 || E2E_TASK.test(t);
  if (s.kind === "pytest marker") return runsIntegrationMarker;
  if (s.kind === "dir")
    return (t) =>
      t.includes(where) ||
      t.includes(rel(where, app.dir)) ||
      E2E_TASK.test(t) ||
      E2E_RUNNERS.some((re) => re.test(t));
  if (EVAL_KINDS.has(s.kind))
    return (t) =>
      EVAL_CI.test(t) ||
      (s.kind !== "eval framework" &&
        (t.includes(where) || t.includes(rel(where, app.dir))));
  return (t) => E2E_CI[s.kind].test(t) || E2E_TASK.test(t);
}

function annotateE2eSuites(suites, sources, app, own, shared) {
  for (const s of suites) {
    s.ci = ciHit(sources, e2eCiMatcher(s, app));
    if (s.dependency) s.no_e2e_files = !own.e2e_files && !shared.e2e_files;
    delete s.dependency;
  }
}

function e2eFacts(app, ctx, buckets) {
  const sources = ciSources(app, ctx);
  const own = buckets.get(app.dir) ?? newBucket();
  const shared =
    app.dir === "." ? newBucket() : (buckets.get("") ?? newBucket());
  const suites = collectBucketSuites(own, shared);
  suitesFromManifests(own, suites);
  suitesFromPytestMarkers(own, suites);
  annotateE2eSuites(suites, sources, app, own, shared);
  return {
    suites: suites.slice(0, 8),
    skills: own.skills,
    functions: own.functions,
  };
}

const METRIC =
  /["']?(lines|branches|functions|statements)["']?\s*:\s*(-?\d+(?:\.\d+)?)/g;
const CLI_THRESHOLDS = [
  [
    "node:test",
    /--test-coverage-(lines|branches|functions)[=\s]+(\d+(?:\.\d+)?)/g,
  ],
  ["pytest-cov", /--cov-fail-under[=\s]+(\d+(?:\.\d+)?)/g],
  ["llvm-cov", /--fail-under-(lines|functions|regions)[=\s]+(\d+(?:\.\d+)?)/g],
  ["tarpaulin", /\btarpaulin\b[^\n]*?--fail-under[=\s]+(\d+(?:\.\d+)?)/g],
  ["coverlet", /[/-]p:Threshold=(\d+(?:\.\d+)?)/g],
];
const TOOL_ECO = {
  jest: "node",
  vitest: "node",
  nyc: "node",
  c8: "node",
  "node:test": "node",
  "pytest-cov": "python",
  "coverage.py": "python",
  "go-test-coverage": "go",
  jacoco: "jvm",
  kover: "jvm",
  "llvm-cov": "rust",
  tarpaulin: "rust",
  coverlet: "dotnet",
  simplecov: "ruby",
  codecov: null,
};

function blockAfter(text, re, from = 0, to = text.length) {
  const m = new RegExp(re.source, re.flags.replace("g", "")).exec(
    text.slice(from, to),
  );
  if (!m) return null;
  const start = from + m.index + m[0].length;
  const open = text.indexOf("{", start);
  if (open === -1 || open >= to || !/^[\s(]*$/.test(text.slice(start, open)))
    return null;
  let depth = 0;
  for (let i = open; i < to; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return [open, i];
  }
  return null;
}

function makeThresholdSink(text) {
  const thresholds = [];
  const collect = [];
  const add = (tool, metric, value, index) => {
    const v = value === "auto" ? "auto" : Number(value);
    if (v === "auto" || v > 0)
      thresholds.push({ tool, metric, value: v, line: lineAt(text, index) });
  };
  const metrics = ([s, e], tool, prefix) => {
    for (const m of text.slice(s, e).matchAll(METRIC))
      add(tool, `${prefix}.${m[1]}`, m[2], s + m.index);
    const all = /["']?100["']?\s*:\s*true/.exec(text.slice(s, e));
    if (all) add(tool, `${prefix}.100`, 100, s + all.index);
  };
  const nycBlock = (range, tool) => {
    if (/["']?check-?[cC]overage["']?\s*:\s*true/.test(text.slice(...range)))
      metrics(range, tool, tool);
  };
  const ratio = (v) =>
    Number(v) <= 1 ? Math.round(Number(v) * 1000) / 10 : Number(v);
  return { thresholds, collect, add, metrics, nycBlock, ratio };
}

function jestThresholds(name, text, sink) {
  if (
    !/^jest\.config\.[cm]?[jt]s(?:on)?$/.test(name) &&
    name !== "package.json"
  )
    return;
  const blk = blockAfter(text, /["']?coverageThreshold["']?\s*:/);
  const global =
    blk && blockAfter(text, /["']?global["']?\s*:/, blk[0], blk[1]);
  if (global) sink.metrics(global, "jest", "coverageThreshold.global");
  if (/["']?collectCoverage["']?\s*:\s*true/.test(text))
    sink.collect.push("jest");
}

function vitestThresholds(name, text, sink) {
  if (
    !/^(?:vitest|vite)\.config\.[cm]?[jt]s$|^vitest\.workspace\.[cm]?[jt]s$/.test(
      name,
    )
  )
    return;
  const cov = blockAfter(text, /\bcoverage\s*:/);
  if (!cov) return;
  const th = blockAfter(text, /\bthresholds\s*:/, cov[0], cov[1]);
  sink.metrics(th ?? cov, "vitest", th ? "coverage.thresholds" : "coverage");
  if (/\benabled\s*:\s*true/.test(text.slice(...cov)))
    sink.collect.push("vitest");
}

function jestVitestThresholds(name, text, sink) {
  jestThresholds(name, text, sink);
  vitestThresholds(name, text, sink);
}

function nycC8Thresholds(name, text, sink) {
  if (
    /^\.nycrc(?:\.json|\.ya?ml)?$|^nyc\.config\.[cm]?js$|^\.c8rc(?:\.json)?$/.test(
      name,
    )
  )
    sink.nycBlock([0, text.length], /c8/.test(name) ? "c8" : "nyc");
  if (name === "package.json") {
    for (const tool of ["nyc", "c8"]) {
      const blk = blockAfter(text, new RegExp(`"${tool}"\\s*:`));
      if (blk) sink.nycBlock(blk, tool);
    }
  }
  for (const m of text.matchAll(/\b(nyc|c8)\b[^\n]*?--check-coverage[^\n]*/g)) {
    for (const f of m[0].matchAll(
      /--(lines|branches|functions|statements)[=\s]+(\d+(?:\.\d+)?)/g,
    ))
      sink.add(m[1], f[1], f[2], m.index + f.index);
    const all = /\s--100\b/.exec(m[0]);
    if (all) sink.add(m[1], "100", 100, m.index + all.index);
  }
}

function cliCoverageThresholds(text, sink) {
  for (const [tool, re] of CLI_THRESHOLDS) {
    for (const m of text.matchAll(re))
      sink.add(
        tool,
        m[2] === undefined ? "fail-under" : m[1],
        m[2] ?? m[1],
        m.index,
      );
  }
}

function pythonCoverageThresholds(name, text, sink) {
  const addopts =
    /^(?:pyproject\.toml|pytest\.ini|setup\.cfg|tox\.ini)$/.test(name) &&
    text.match(/^\s*addopts\s*=.*(?:\r?\n(?:[ \t]+|\s*["'\]]).*)*/m);
  if (addopts && /--cov-fail-under/.test(addopts[0]))
    sink.collect.push("pytest:addopts");
  if (/^(?:pyproject\.toml|\.coveragerc|setup\.cfg|tox\.ini)$/.test(name)) {
    for (const m of text.matchAll(/^\s*fail_under\s*=\s*(\d+(?:\.\d+)?)/gm))
      sink.add("coverage.py", "fail_under", m[1], m.index);
  }
}

function goCoverageThresholds(name, text, sink) {
  if (!/^\.testcoverage\.ya?ml$/.test(name)) return;
  for (const m of text.matchAll(
    /^\s*(file|package|total)\s*:\s*(\d+(?:\.\d+)?)/gm,
  ))
    sink.add("go-test-coverage", `threshold.${m[1]}`, m[2], m.index);
}

function jvmCoverageThresholds(name, text, sink) {
  if (
    name === "pom.xml" &&
    /jacoco-maven-plugin/.test(text) &&
    /<goal>\s*check\s*<\/goal>/.test(text)
  ) {
    sink.collect.push("jacoco:maven");
    for (const m of text.matchAll(/<minimum>\s*([\d.]+)\s*<\/minimum>/g))
      sink.add("jacoco", "minimum", sink.ratio(m[1]), m.index);
  }
  if (!/^build\.gradle(?:\.kts)?$/.test(name)) return;
  if (/jacocoTestCoverageVerification/.test(text)) {
    for (const m of text.matchAll(/\bminimum\s*=\s*[^\d\n]*([\d.]+)/g))
      sink.add("jacoco", "minimum", sink.ratio(m[1]), m.index);
    if (
      /dependsOn[\s(]*["']?(?:tasks\.)?(?:named\s*\(\s*["'])?jacocoTestCoverageVerification/.test(
        text,
      )
    )
      sink.collect.push("jacoco:wired");
  }
  for (const m of text.matchAll(/\bminBound\s*\(\s*(\d+(?:\.\d+)?)/g))
    sink.add("kover", "minBound", m[1], m.index);
}

function rustCoverageThresholds(name, text, sink) {
  if (!/^\.?tarpaulin\.toml$/.test(name)) return;
  for (const m of text.matchAll(/^\s*fail-under\s*=\s*(\d+(?:\.\d+)?)/gm))
    sink.add("tarpaulin", "fail-under", m[1], m.index);
}

function dotnetCoverageThresholds(name, text, sink) {
  if (!/\.csproj$|^Directory\.Build\.props$/.test(name)) return;
  for (const m of text.matchAll(/<Threshold>\s*(\d+(?:\.\d+)?)/g))
    sink.add("coverlet", "Threshold", m[1], m.index);
  if (/<CollectCoverage>\s*true/i.test(text)) sink.collect.push("coverlet");
}

function rubyCoverageThresholds(name, text, sink) {
  if (!/^(?:\.simplecov|spec_helper\.rb|test_helper\.rb)$/.test(name)) return;
  for (const m of text.matchAll(
    /\bminimum_coverage\s*\(?\s*(?:line:\s*)?(\d+(?:\.\d+)?)/g,
  ))
    sink.add("simplecov", "minimum_coverage", m[1], m.index);
}

function codecovThresholds(name, text, sink) {
  if (!/^\.?codecov\.ya?ml$/.test(name) || !/^\s*status\s*:/m.test(text))
    return;
  let scope = "status";
  let offset = 0;
  for (const line of text.split("\n")) {
    scope = line.match(/^\s*(project|patch)\s*:/)?.[1] ?? scope;
    const t = line.match(/^\s*target\s*:\s*["']?(auto|\d+(?:\.\d+)?)%?/);
    if (t) sink.add("codecov", `${scope}.target`, t[1], offset);
    offset += line.length + 1;
  }
}

export function thresholdsIn(path, text) {
  const name = base(path);
  const sink = makeThresholdSink(text);
  jestVitestThresholds(name, text, sink);
  nycC8Thresholds(name, text, sink);
  cliCoverageThresholds(text, sink);
  pythonCoverageThresholds(name, text, sink);
  goCoverageThresholds(name, text, sink);
  jvmCoverageThresholds(name, text, sink);
  rustCoverageThresholds(name, text, sink);
  dotnetCoverageThresholds(name, text, sink);
  rubyCoverageThresholds(name, text, sink);
  codecovThresholds(name, text, sink);
  return { thresholds: sink.thresholds, collect: sink.collect };
}

const ENFORCED_BY = {
  jest: (t, c) =>
    /\bjest\b/.test(t) && (/--coverage\b/.test(t) || c.has("jest")),
  vitest: (t, c) =>
    /\bvitest\b/.test(t) && (/--coverage\b/.test(t) || c.has("vitest")),
  nyc: (t) => /\bnyc\b/.test(t),
  c8: (t) => /\bc8\b/.test(t),
  "node:test": (t) => /--experimental-test-coverage|--test-coverage-/.test(t),
  "pytest-cov": (t, c) =>
    /--cov\b/.test(t) || (c.has("pytest:addopts") && /\bpytest\b/.test(t)),
  "coverage.py": (t) => /\bcoverage\s+report\b|--cov\b/.test(t),
  "go-test-coverage": (t) => /go-test-coverage/.test(t),
  jacoco: (t, c) =>
    /jacocoTestCoverageVerification|jacoco:check/.test(t) ||
    (c.has("jacoco:maven") &&
      /\bmvnw?\b[^\n]*\b(?:verify|install|deploy)\b/.test(t)) ||
    (c.has("jacoco:wired") && /\bgradlew?\b[^\n]*\b(?:check|build)\b/.test(t)),
  kover: (t) => /koverVerify|\bgradlew?\b[^\n]*\b(?:check|build)\b/.test(t),
  "llvm-cov": (t) => /llvm-cov/.test(t),
  tarpaulin: (t) => /tarpaulin/.test(t),
  coverlet: (t) => /\bdotnet\s+test\b/.test(t),
  simplecov: (t) => /\b(?:rspec|rake|rails\s+test|bundle\s+exec)\b/.test(t),
  codecov: (t) => /codecov/i.test(t),
};
const COLLECT_RE =
  /--coverage\b|--cov\b|\bcoverage\s+(?:run|report|xml|html|lcov)\b|\bc8\b|\bnyc\b|llvm-cov|tarpaulin|jacoco|kover|CollectCoverage|XPlat Code Coverage|coverlet|codecov|coveralls|--experimental-test-coverage|-coverprofile|\s-cover\b|simplecov/i;

function coverageFacts(app, ctx, buckets) {
  const sources = ciSources(app, ctx);
  const ecoOk = (tool) =>
    TOOL_ECO[tool] == null || app.ecosystems.includes(TOOL_ECO[tool]);
  const own = (buckets.get(app.dir) ?? newBucket()).coverage;
  const shared =
    app.dir === "." ? [] : (buckets.get("") ?? newBucket()).coverage;
  const found = [];
  const collect = new Set();
  for (const [files, filter] of [
    [own, false],
    [shared, true],
  ]) {
    for (const p of files) {
      const r = thresholdsIn(p, readSafe(p) ?? "");
      for (const t of r.thresholds)
        if (!filter || ecoOk(t.tool)) found.push({ ...t, file: p });
      r.collect.forEach((c) => collect.add(c));
    }
  }
  for (const s of ctx.ci) {
    for (const t of thresholdsIn(s.path, s.raw).thresholds)
      if (ecoOk(t.tool)) found.push({ ...t, file: s.path, ci: s.path });
  }
  for (const t of found)
    t.ci ??= ciHit(sources, (text) => ENFORCED_BY[t.tool](text, collect));
  const value = (t) => (t.value === "auto" ? Infinity : t.value);
  found.sort((a, b) => value(a) - value(b));
  return {
    thresholds: found
      .slice(0, 8)
      .map(({ tool, metric, value: v, file, line, ci }) => ({
        tool,
        metric,
        value: v,
        source: `${file}:${line}`,
        ci,
      })),
    collect_configured: [...collect].filter((c) => !c.includes(":")),
    collects_in_ci: ciHit(sources, (t) => COLLECT_RE.test(t)),
  };
}

const START_TARGET =
  /^(?:start|dev|serve|server|run|preview|up|develop)(?:[:_-][\w-]+)?$/;
const INSTALL_RE =
  /^(?:npm\s+(?:ci|install|i)\b|yarn(?:\s+install)?$|pnpm\s+(?:i|install)\b|bun\s+install\b|pip3?\s+install\b|uv\s+sync\b|poetry\s+install\b|pipenv\s+install\b|pdm\s+install\b|bundle(?:\s+install)?$|go\s+mod\s+download\b|cargo\s+(?:build|fetch|install)\b|(?:\.\/)?mvnw?\s.*\b(?:install|package|compile)\b|(?:\.\/)?gradlew?\s.*\b(?:build|assemble)\b|dotnet\s+(?:restore|build)\b|composer\s+install\b|mix\s+deps\.get\b|(?:make|just|task)\s+(?:setup|install|bootstrap|deps|init)\b|docker[ -]compose\s+(?:build|pull)\b|nix\s+develop\b|deno\s+install\b|swift\s+build\b|zig\s+build\b)/;
const START_RUN =
  /\bmanage\.py\s+runserver\b|\bartisan\s+serve\b|\b(?:bin\/)?rails\s+s(?:erver)?\b|\b(?:uvicorn|gunicorn|hypercorn)\s+\S|\bflask\s+run\b|\bfastapi\s+(?:dev|run)\b|\bstreamlit\s+run\b|\bphp\s+-S\b|\bsymfony\s+serve\b|\bmix\s+phx\.server\b|\biex\s+-S\s+mix\b|\b(?:swift|deno)\s+run\b|\bbun\s+run\s+\S+\.[cm]?[jt]s\b|\bnode\s+\S+\.[cm]?js\b/;
const INTERPRETER_FILE =
  /^(?:python3?|node|ruby|php|bun|(?:go|deno)\s+run)\s+(?:(?!-[mc](?:\s|$))-{1,2}[\w-]+(?:=\S+)?\s+)*((?:\.\/)?[\w][\w./-]*\.(?:py|[cm]?js|ts|rb|go|php))(?:\s|$)/;
const AUTH_RE =
  /\b(?:test|demo|dev|sample|default|seed(?:ed)?|local)[ -](?:user|account|login|credentials?|admin)s?\b|\bdev(?:elopment)?[ -]?login\b|\b(?:auth(?:entication)?|login|sso)[ -]bypass\b|\bbypass(?:es|ing)?\s+(?:the\s+)?(?:auth|login|sso)\b|\b(?:skip|disable)[_ -]?auth\b|\bAUTH_(?:DISABLED|BYPASS)\b|\bDISABLE_AUTH\b|\blog\s*in\s+(?:as|with)\b/i;
const VISIT_RE =
  /\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0):\d{2,5}\b|\bcurl\s+.*https?:\/\/|\b(?:open|visit|navigate to|browse to|go to)\s+<?https?:\/\//i;

const toolName = (s) => {
  const first = s.trim().split(/\s+/)[0];
  return /<[\w -]+>/.test(s) || /^(?:\/|~|[A-Za-z]:\\)/.test(first)
    ? null
    : first.replace(/^.*\//, "");
};
const TOOL_NAMES = new Set([
  "npm",
  "npx",
  "yarn",
  "pnpm",
  "bun",
  "node",
  "deno",
  "python",
  "python3",
  "pip",
  "pip3",
  "uv",
  "poetry",
  "make",
  "just",
  "task",
  "cargo",
  "go",
  "docker",
  "git",
  "gh",
  "sh",
  "bash",
  "test",
  "build",
]);

function cliNames(dir, ctx) {
  const names = new Set(ctx.pyScripts(dir));
  for (const f of ["setup.cfg", "setup.py"]) {
    const text = readSafe(inDir(dir, f)) ?? "";
    const at = text.indexOf("console_scripts");
    if (at !== -1)
      for (const m of text
        .slice(at, at + 2000)
        .matchAll(/^[\s'"[]*([A-Za-z][\w.-]*)\s*=\s*[\w.]+:[\w.]+/gm))
        names.add(m[1]);
  }
  const pkg = ctx.pkg(dir);
  if (typeof pkg?.bin === "string" && typeof pkg.name === "string")
    names.add(pkg.name.replace(/^@[^/]+\//, ""));
  else if (pkg?.bin && typeof pkg.bin === "object")
    for (const n of Object.keys(pkg.bin)) names.add(n);
  // A cargo-fuzz crate's bins are fuzz targets, not commands.
  const cargo = (readSafe(inDir(dir, "Cargo.toml")) ?? "").replace(
    /^[\s\S]*\bcargo-fuzz\s*=\s*true[\s\S]*$/,
    "",
  );
  for (const m of cargo.matchAll(
    /^\[\[bin\]\][^[]*?^\s*name\s*=\s*"([^"]+)"/gm,
  ))
    names.add(m[1]);
  const crate = cargo.match(/^\[package\][^[]*?^\s*name\s*=\s*"([^"]+)"/m)?.[1];
  if (crate && ctx.tracked.has(inDir(dir, "src/main.rs"))) names.add(crate);
  return [...names].filter((n) => !TOOL_NAMES.has(n));
}

function promptRunsCommand(lines, i, runs) {
  return (
    PROMPT_RE.test(lines[i]) &&
    runs(lines[i]) &&
    lines[i + 1].trim() &&
    !PROMPT_RE.test(lines[i + 1])
  );
}

function fenceLooksLikeCommand(body, runs, lang) {
  const first = body.find((l) => l.trim())?.trim() ?? "";
  const command =
    (runs(first) && !/^\S+\s+v?\d/.test(first)) ||
    START_RUN.test(first) ||
    INTERPRETER_FILE.test(first);
  return (
    body.some((l) => PROMPT_RE.test(l)) ||
    (command && !/^output$/i.test(lang ?? ""))
  );
}

function nextFenceIsOutput(blocks, k, runs, lines) {
  const b = blocks[k];
  const next = blocks[k + 1];
  if (!SHELL_LANG_RE.test(b.lang ?? "") || !next || next.start - 1 - b.end > 2)
    return false;
  if (
    !/^(|text|txt|console|output|plaintext)$/i.test(next.lang ?? "") ||
    next.lines === 0
  )
    return false;
  const body = lines.slice(next.start, next.end - 1);
  return !fenceLooksLikeCommand(body, runs, next.lang);
}

function scanCommandOutputBlock(lines, blocks, k, runs, out) {
  const b = blocks[k];
  for (let i = b.start; i < b.end - 2; i++) {
    if (promptRunsCommand(lines, i, runs)) {
      out.push(i + 1);
      return;
    }
  }
  if (!nextFenceIsOutput(blocks, k, runs, lines)) return;
  for (let i = b.start; i < b.end - 1; i++)
    if (runs(lines[i])) {
      out.push(i + 1);
      return;
    }
}

function commandOutput(lines, names) {
  const out = [];
  const blocks = codeBlocks(lines);
  const runs = (l) =>
    names.has(toolName(l.replace(PROMPT_RE, "").replace(/^\s*>\s+/, "")));
  blocks.forEach((_b, k) =>
    scanCommandOutputBlock(lines, blocks, k, runs, out),
  );
  return out;
}

function resolveStart(command, index, ctx, dir, cwd = dir) {
  const cmd = bare(command);
  const script = cmd.match(
    /^(?:uv|poetry|pdm|hatch|pipenv|rye)\s+run\s+([\w.-]+)/,
  )?.[1];
  if (script && ctx.pyScripts(dir).includes(script))
    return {
      target: `pyproject script ${script}`,
      resolves: true,
      fanout: false,
    };
  const refs = requiredTargets(cmd);
  if (refs.length) {
    const hit = refs.find(([, n]) => n && START_TARGET.test(n));
    if (!hit) return null;
    const ok = index.get(hit[0])?.targets[hit[1]] != null;
    return {
      target: hit.join(" "),
      resolves: ok,
      fanout:
        ok &&
        expandTarget(hit[0], hit[1], index).some((s) => FANOUT_RE.test(s)),
    };
  }
  const file = cmd.match(INTERPRETER_FILE)?.[1];
  if (file && !file.split("/").includes("..")) {
    const entry = [cwd, dir, "."]
      .map((d) => posix.normalize(inDir(d ?? ".", file)))
      .some((p) => !p.startsWith("..") && isStartFile(p) && isFile(p));
    if (entry) return { resolves: true, fanout: false, direct: true };
  }
  if (!DOC_RUN_PATTERNS.run.test(cmd) && !START_RUN.test(cmd)) return null;
  const compose = (d) =>
    (ctx.topOf(d) ?? []).some((p) =>
      /^(?:docker-)?compose(?:\.[\w-]+)?\.ya?ml$/.test(base(p)),
    );
  return {
    resolves:
      !/docker[ -]compose\s+up/.test(cmd) || compose(dir) || compose("."),
    fanout: false,
    direct: true,
  };
}

function collectStartCommands(app, ctx, everyStart) {
  const start = [];
  const install = [];
  for (const c of ctx.commands) {
    if (c.dir !== app.dir && c.dir !== ".") continue;
    if (INSTALL_RE.test(bare(c.command))) install.push(`${c.file}:${c.line}`);
    const tool = ctx.cli.get(toolName(bare(c.command)));
    if (tool != null) {
      if (tool === app.dir)
        start.push({
          file: c.file,
          line: c.line,
          command: c.command,
          resolves: true,
        });
      continue;
    }
    const r =
      c.dir === app.dir
        ? resolveStart(c.command, ctx.index(app.dir), ctx, app.dir, c.cwd)
        : viaRoot(app, c, ctx, (cmd, idx) =>
            resolveStart(cmd, idx, ctx, ".", c.cwd),
          );
    if (r)
      start.push({
        file: c.file,
        line: c.line,
        command: c.command,
        resolves: r.resolves,
      });
  }
  start.sort((a, b) => b.resolves - a.resolves);
  everyStart.push(...start);
  return { start, install };
}

function collectRunDocs(app, ctx, cli, names) {
  const auth = [];
  const visit = [];
  const output = [];
  for (const file of ctx.docs.filter((d) =>
    [app.dir, "."].includes(ctx.owner(d) ?? "."),
  )) {
    const lines = (readSafe(file) ?? "").split(/\r?\n/);
    lines.forEach((l, i) => {
      if (auth.length < 3 && AUTH_RE.test(l)) auth.push(`${file}:${i + 1}`);
      if (visit.length < 3 && VISIT_RE.test(l)) visit.push(`${file}:${i + 1}`);
    });
    if (cli)
      for (const n of commandOutput(lines, new Set(names)))
        if (output.length < 3) output.push(`${file}:${n}`);
  }
  return { auth, visit, output };
}

function collectEntryPoints(app, ctx, local, names) {
  const seedTargets = [...ctx.index(app.dir)].flatMap(([r, e]) =>
    Object.keys(e.targets)
      .filter((n) => /seed/i.test(n))
      .map((n) => `${r} ${n}`),
  );
  const entry = [...local.entry];
  const pkg = ctx.pkg(app.dir);
  if (pkg?.bin) entry.push(`${inDir(app.dir, "package.json")} bin`);
  for (const n of ["start", "dev", "serve"])
    if (typeof pkg?.scripts?.[n] === "string") entry.push(`npm script ${n}`);
  if (ctx.pyScripts(app.dir).length)
    entry.push(`${inDir(app.dir, "pyproject.toml")} scripts`);
  if (!entry.length && names.length)
    entry.push(`commands ${names.slice(0, 3).join(", ")}`);
  return {
    entry_points: entry.slice(0, LIMIT.samples),
    seed_data: [...seedTargets, ...local.seeds].slice(0, LIMIT.samples),
  };
}

function runFacts(app, ctx, buckets, everyStart = []) {
  const local = buckets.get(app.dir) ?? newBucket();
  const { start, install } = collectStartCommands(app, ctx, everyStart);
  const names = ctx.cliNames(app.dir);
  const cli = names.length > 0 && !ctx.servers().has(app.dir);
  const { auth, visit, output } = collectRunDocs(app, ctx, cli, names);
  const { entry_points, seed_data } = collectEntryPoints(
    app,
    ctx,
    local,
    names,
  );
  return {
    entry_points,
    start_commands: start.slice(0, 3),
    install_commands: install.slice(0, 3),
    auth_docs: auth,
    visit_docs: visit,
    cli,
    output_docs: output,
    seed_data,
  };
}

function dotnetTestDirs(projects) {
  const out = new Map();
  for (const p of projects) {
    if (
      p.dir === "." ||
      p.ecosystems.length !== 1 ||
      p.ecosystems[0] !== "dotnet"
    )
      continue;
    const files = (p.markers ?? []).filter((m) => DOTNET_PROJECT_RE.test(m));
    const read = files.map(dotnetTestProject);
    if (files.length && read.every(Boolean))
      out.set(p.dir, {
        names: files.map(dotnetProjectName),
        refs: read.flatMap((r) => r.refs),
      });
  }
  return out;
}

function testedApps(tests, appDirs, projects) {
  const appOf = ownerFn(appDirs);
  const nameToApp = new Map();
  for (const p of projects) {
    if (!appDirs.includes(p.dir)) continue;
    for (const m of p.markers ?? [])
      if (DOTNET_PROJECT_RE.test(m))
        nameToApp.set(dotnetProjectName(m).toLowerCase(), p.dir);
  }
  const alias = new Map();
  for (const [dir, t] of tests) {
    if (NOT_SHIPPED_DIR.test(dir)) continue;
    const named = t.names
      .map((n) =>
        nameToApp.get(n.replace(TEST_PROJECT_SUFFIX_RE, "").toLowerCase()),
      )
      .filter((d) => d != null);
    const refd = [
      ...new Set(t.refs.map((r) => appOf(r)).filter((d) => d != null)),
    ];
    const app = refd.find((d) => named.includes(d)) ?? refd[0] ?? named[0];
    if (app != null && app !== appOf(dir, true)) alias.set(dir, app);
  }
  return alias;
}

function selectApps(facts, stats) {
  const projects = facts.inventory?.projects?.list ?? [];
  const tests = dotnetTestDirs(projects);
  const candidates = projects
    .filter(
      (p) => p.dir === "." || (!NON_APP_DIR.test(p.dir) && !tests.has(p.dir)),
    )
    .map((p) => ({ dir: p.dir, ecosystems: p.ecosystems }));
  if (!candidates.length)
    candidates.push({
      dir: ".",
      ecosystems: (facts.inventory?.ecosystems?.detected ?? []).map(
        (e) => e.name,
      ),
    });

  const byLines = new Map(candidates.map((a) => [a.dir, 0]));
  const firstOwner = ownerFn(candidates.map((a) => a.dir));
  for (const f of stats.files) {
    const o = firstOwner(f.path);
    if (o != null) byLines.set(o, byLines.get(o) + f.lines);
  }
  const withCode = candidates.filter((a) => byLines.get(a.dir) > 0);
  const kept = (withCode.length ? withCode : candidates.slice(0, 1)).slice(
    0,
    LIMIT.apps,
  );
  const owner = ownerFn(
    kept.map((a) => a.dir),
    testedApps(
      tests,
      kept.map((a) => a.dir),
      projects,
    ),
  );
  return { candidates, withCode, kept, owner, projects };
}

function pkgReader() {
  const pkgCache = new Map();
  return (dir) => {
    if (!pkgCache.has(dir)) {
      let v = null;
      try {
        v = JSON.parse(readSafe(inDir(dir, "package.json")) ?? "null");
      } catch {
        /* ignore */
      }
      pkgCache.set(dir, v && typeof v === "object" ? v : null);
    }
    return pkgCache.get(dir);
  };
}

function buildTightLoopsContext(facts, apps, parts) {
  const { owner, buckets, rootTop, ci, pkg } = parts;
  const indexCache = new Map();
  const ctx = {
    owner,
    names: new Map(apps.filter((a) => a.name).map((a) => [a.name, a.dir])),
    rootIsApp: apps.some((a) => a.dir === "."),
    index: (dir) => {
      if (!indexCache.has(dir))
        indexCache.set(dir, runnersIn(facts.inventory?.task_runners, dir));
      return indexCache.get(dir);
    },
    pyScripts: (dir) =>
      (facts.inventory?.task_runners ?? [])
        .filter(
          (r) => r.runner === "pyproject-scripts" && dirOf(r.file) === dir,
        )
        .flatMap((r) => Object.keys(r.targets)),
    runnerFiles: (dir) =>
      (facts.inventory?.task_runners ?? [])
        .filter(
          (r) =>
            r.runner !== "pyproject-scripts" &&
            dirOf(r.file.replace(/(^|\/)\.cargo\//, "$1")) === dir,
        )
        .map((r) => r.file),
    pkg,
    rootTop,
    tracked: new Set(trackedFiles()),
    topOf: (dir) => (dir === "." ? rootTop : buckets.get(dir)?.top),
    ci,
    ciText: ci.map((s) => s.text).join("\n"),
    ciSourceCache: new Map(),
    preCommitTypecheck: facts.guardrails?.pre_commit?.tools?.typecheck ?? [],
  };
  ctx.cliNames = (dir) => cliNames(dir, ctx);
  ctx.cli = new Map();
  for (const a of apps)
    for (const n of ctx.cliNames(a.dir))
      if (!ctx.cli.has(n)) ctx.cli.set(n, a.dir);
  let servers = null;
  ctx.servers = () =>
    (servers ??= new Set(
      detectServerFrameworks(facts)
        .filter((p) => p.frameworks.length)
        .map((p) => p.dir),
    ));
  ctx.docs = docFiles(
    facts,
    apps.map((a) => a.dir),
  );
  ctx.commands = docCommands(ctx.docs, ctx);
  return ctx;
}

function localByApp(apps, stats, owner) {
  const local = new Map(apps.map((a) => [a.dir, { lines: {}, hits: [] }]));
  for (const f of stats.files) {
    const l = local.get(owner(f.path));
    if (l) l.lines[f.lang] = (l.lines[f.lang] ?? 0) + f.lines;
  }
  for (const h of stats.hits) local.get(owner(h.path))?.hits.push(h);
  return local;
}

function appTightFacts(app, ctx, parts) {
  const { buckets, local, rootTop, ci, everyStart } = parts;
  const b = buckets.get(app.dir) ?? newBucket();
  const l = {
    ...local.get(app.dir),
    top: app.dir === "." ? rootTop : b.top,
    tests: b.tests,
    sorbet: b.sorbet,
  };
  const cmds = testCommands(app, ctx);
  return {
    dir: app.dir,
    ecosystems: app.ecosystems,
    source_lines: Object.values(l.lines).reduce((a, n) => a + n, 0),
    types: typeFacts(app, ctx, l),
    tests: testFacts(app, ctx, l, cmds),
    headless: headlessFacts(app.dir, headlessInput(app, ctx, cmds), {
      owner: ctx.owner,
      manifests: b.manifests,
      ci,
      runner: runnerOf,
    }),
    e2e: e2eFacts(app, ctx, buckets),
    coverage: coverageFacts(app, ctx, buckets),
    run: runFacts(app, ctx, buckets, everyStart),
  };
}

export function buildTightLoops(facts, everyStart = []) {
  const stats = sourceStats();
  const { candidates, withCode, kept, owner } = selectApps(facts, stats);
  const pkg = pkgReader();
  const apps = kept.map((a) => ({
    ...a,
    name: typeof pkg(a.dir)?.name === "string" ? pkg(a.dir).name : null,
  }));
  const buckets = scanTree(owner);
  const rootTop = trackedFiles().filter((p) => !p.includes("/"));
  const ci = ciFiles(facts);
  const ctx = buildTightLoopsContext(facts, apps, {
    owner,
    buckets,
    rootTop,
    ci,
    pkg,
  });
  const local = localByApp(apps, stats, owner);
  return {
    apps: apps.map((app) =>
      appTightFacts(app, ctx, { buckets, local, rootTop, ci, everyStart }),
    ),
    apps_total: candidates.length,
    apps_without_source: candidates
      .filter((a) => !withCode.includes(a))
      .map((a) => a.dir)
      .slice(0, 10),
    truncated: withCode.length > LIMIT.apps,
    ci_files: ci.map((s) => s.path),
    docs_scanned: ctx.docs.length,
  };
}

export function buildTestOverlap(facts) {
  const runners = facts.inventory?.task_runners ?? [];
  const dirs = (facts.inventory?.projects?.list ?? [])
    .map((p) => p.dir)
    .filter((d) => d !== "." && !NON_APP_DIR.test(d));
  const indexCache = new Map();
  const index = (dir) => {
    if (!indexCache.has(dir)) indexCache.set(dir, runnersIn(runners, dir));
    return indexCache.get(dir);
  };
  return testOverlapFacts({
    runners,
    expand: (runner, name, file) =>
      expandTarget(
        runner,
        name,
        index(dirOf(file.replace(/(^|\/)\.cargo\//, "$1"))),
      ),
    run: (runner, name) => `${RUN_TARGET[runner] ?? runner} ${name}`,
    ci: ciFiles(facts),
    docs: docFiles(facts, dirs.slice(0, LIMIT.apps)),
    inlineTests: sourceStats()
      .hits.filter((h) => h.kind === "inline_test")
      .map((h) => h.path),
  });
}
