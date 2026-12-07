import {
  findByRegex,
  isArmOutput,
  isDir,
  isFile,
  lineCount,
  listDir,
  readSafe,
  trackedFiles,
  walk,
} from "./utils.mjs";
import { mergePaths } from "../config.mjs";
import { FIXTURE, underAny } from "./inventory.mjs";
import { isEngineCopy } from "./not-source.mjs";
import {
  extractMdLinks,
  extractAgentRefs,
  resolveRef,
  countCodeFenceLines,
  findPlaceholders,
  codeBlocks,
  codeBlockSummary,
  outsideCodeBlocks,
  SHELL_LANG_RE,
} from "./markdown.mjs";

const GENERATED_DOC_RE =
  /(^|\/)(changelog|history|release[-_]?notes|news|license|code[-_]of[-_]conduct)[^/]*$|(^|\/)security\.md$|(^|\/)_snippets\//i;

export const DOC_ROOTS = ["docs", "doc", "documentation", ".github"];
export const DOC_EXT_RE = /\.(md|markdown|rst)$/i;
const DOC_WALK_DEPTH = 3;

const entryPaths = (entry) => entry?.paths ?? [];

export const isUnder = (p, root) =>
  root === "." || p === root || p.startsWith(`${root}/`);

export function expandDocPaths(paths) {
  const out = [];
  for (const p of paths) {
    if (isFile(p)) out.push(p);
    else if (isDir(p))
      out.push(...walk(p, DOC_WALK_DEPTH).filter((f) => DOC_EXT_RE.test(f)));
  }
  return [...new Set(out)];
}

export function docRefDirs(paths = {}) {
  const dirs = ["docs", "arch_docs", "dev_docs", "adr"]
    .flatMap((k) => entryPaths(paths[k]))
    .map((p) =>
      isDir(p) ? p : p.slice(0, p.lastIndexOf("/") + 1).replace(/\/$/, ""),
    );
  return [...new Set(dirs.filter((d) => d && d !== "."))];
}

export function docRoots(paths = {}) {
  const entry = paths.docs;
  return {
    builtIn: entry?.replace ? [] : DOC_ROOTS.filter(isDir),
    configured: entryPaths(entry),
    replace: Boolean(entry?.replace),
  };
}

function resolveReadmeDocLinks() {
  const readmeName = findByRegex(".", /^readme(\.[a-z]+)?$/i);
  const readmeLinks = readmeName
    ? extractMdLinks(readSafe(readmeName) ?? "").map((l) =>
        resolveRef(l, readmeName),
      )
    : [];
  return { readmeName, readmeLinks };
}

function resolveAgentsDocRefs(agentsActualName, paths) {
  return agentsActualName
    ? extractAgentRefs(readSafe(agentsActualName) ?? "", docRefDirs(paths)).map(
        (l) => resolveRef(l, agentsActualName),
      )
    : [];
}

function scanBuiltInDocRoots(builtIn) {
  const scanned = [];
  for (const d of builtIn) {
    scanned.push(...walk(d, DOC_WALK_DEPTH).filter((f) => DOC_EXT_RE.test(f)));
  }
  return scanned;
}

function listTopLevelDocs(replace) {
  if (replace) return [];
  try {
    return listDir(".")
      .filter((n) => DOC_EXT_RE.test(n))
      .filter((n) => !/^readme(\.[a-z]+)?$/i.test(n))
      .filter(
        (n) =>
          n.toLowerCase() !== "agents.md" && n.toLowerCase() !== "claude.md",
      );
  } catch {
    return [];
  }
}

function isDocSetExcluded(p) {
  const lower = p.toLowerCase();
  if (lower === "agents.md" || lower === "claude.md") return true;
  if (/^readme(\.[a-z]+)?$/i.test(p)) return true;
  if (isArmOutput(p) || isEngineCopy(p)) return true;
  return false;
}

function noteDocSetPath(
  path,
  source,
  merged,
  counters,
  isSpecArtifact,
  isSkillPackageFile,
) {
  if (!isFile(path)) return;
  if (isDocSetExcluded(path)) return;
  if (GENERATED_DOC_RE.test(path)) {
    counters.excludedGenerated.add(path);
    return;
  }
  if (isSpecArtifact(path)) {
    counters.specExcludedCount++;
    return;
  }
  if (isSkillPackageFile(path)) {
    counters.skillExcludedCount++;
    return;
  }
  const prev = merged.get(path) || { path, sources: new Set() };
  prev.sources.add(source);
  merged.set(path, prev);
}

function collectDocSetSources(
  readmeLinks,
  agentsRefs,
  scanned,
  paths,
  topLevel,
  note,
) {
  for (const p of readmeLinks) note(p, "README link");
  for (const p of agentsRefs) note(p, "AGENTS.md ref");
  for (const p of scanned) note(p, "common location");
  for (const key of ["docs", "arch_docs", "dev_docs", "adr"]) {
    for (const p of expandDocPaths(entryPaths(paths[key]))) {
      note(p, `config (paths.${key})`);
    }
  }
  for (const p of topLevel) note(p, "repo root");
}

function enrichDocSetFiles(merged) {
  return [...merged.values()].map(({ path, sources }) => {
    const content = readSafe(path) ?? "";
    const lc = lineCount(path);
    return {
      path,
      sources: [...sources],
      line_count: lc,
      under_500_lines: (lc ?? Infinity) <= 500,
      code_fence_lines: countCodeFenceLines(content),
      code_blocks: codeBlockSummary(content),
      placeholder_hits: findPlaceholders(content),
    };
  });
}

export function buildDocumentationSet(
  agentsActualName,
  specs,
  skillPackages,
  paths = {},
) {
  const { readmeName, readmeLinks } = resolveReadmeDocLinks();
  const agentsRefs = resolveAgentsDocRefs(agentsActualName, paths);
  const roots = docRoots(paths);
  const scanned = scanBuiltInDocRoots(roots.builtIn);
  const topLevel = listTopLevelDocs(roots.replace);

  const specPrefix = specs.detected ? specs.root + "/" : null;
  const isSpecArtifact = (p) => specPrefix !== null && p.startsWith(specPrefix);
  const skillPrefixes = (skillPackages ?? []).map((s) => s.path + "/");
  const isSkillPackageFile = (p) =>
    skillPrefixes.some((pre) => p.startsWith(pre));

  const counters = {
    specExcludedCount: 0,
    skillExcludedCount: 0,
    excludedGenerated: new Set(),
  };
  const merged = new Map();
  const note = (path, source) =>
    noteDocSetPath(
      path,
      source,
      merged,
      counters,
      isSpecArtifact,
      isSkillPackageFile,
    );
  collectDocSetSources(readmeLinks, agentsRefs, scanned, paths, topLevel, note);

  return {
    files: enrichDocSetFiles(merged),
    spec_excluded_count: counters.specExcludedCount,
    skill_excluded_count: counters.skillExcludedCount,
    excluded_generated: [...counters.excludedGenerated].sort().slice(0, 50),
    excluded_generated_count: counters.excludedGenerated.size,
    discovery: {
      readme: readmeName,
      readme_links: readmeLinks,
      agents_md_refs: agentsRefs,
      common_dirs_scanned: roots.builtIn,
      top_level_md_files: topLevel,
      config_roots_scanned: roots.configured,
      config_replaces_builtin: roots.replace,
    },
  };
}

export const ARCH_PATTERNS = [
  /arch/i,
  /design/i,
  /system[-_ ]?overview/i,
  /overview/i,
  /structure/i,
  /(?:^|[^a-z])internals(?:[^a-z]|$)/i,
];
const archWords = (p) => p.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
const wholeWordArch = (p) =>
  /(?:^|[^a-z])(?:arch|architectures?|architectural|designs?|overviews?|structures?|internals)(?:[^a-z]|$)/.test(
    archWords(p),
  );
const DOC_LIKE_RE = /\.(?:md|mdx|markdown|rst|adoc|asciidoc|txt|org)$/i;
const archHtml = (p) =>
  /\.html?$/i.test(p) && wholeWordArch(p.replace(/\.html?$/i, ""));
const ARCH_BARE_RE = /(?:^|\/)(?:ARCHITECTURE|DESIGN|INTERNALS)$/;
const NOT_ARCH_DIR_RE =
  /(^|\/)(?:node_modules|vendor|third_party|bower_components|tests?|__tests__|fixtures?|examples?|samples?)\//i;
const NOT_ARCH_NAME_RE =
  /(^|\/)(?:change[-_]?log|changes|history|news|migrations?|migrating|migration[-_]guide|upgrad(?:e|ing)(?:[-_]guide)?|release[-_]?notes?|releases?)\.[^/.]+$/i;
const notArchDoc = (p) =>
  NOT_ARCH_DIR_RE.test(p) ||
  NOT_ARCH_NAME_RE.test(p) ||
  underAny(p, FIXTURE) ||
  isArmOutput(p) ||
  isEngineCopy(p);
export const DEV_PATTERNS = [
  /^dev/i,
  /develop/i,
  /contribut/i,
  /getting[-_ ]?started/i,
  /setup/i,
  /build/i,
  /workflow/i,
  /^hacking/i,
];

export function classifyDocs(files, paths = {}) {
  const baseName = (p) =>
    p
      .split("/")
      .pop()
      .replace(/\.[a-z]+$/i, "");
  const pick = (patterns, entry, name = baseName) => {
    const configured = expandDocPaths(entryPaths(entry));
    const matched = entry?.replace
      ? []
      : files
          .filter((f) => patterns.some((re) => re.test(name(f.path))))
          .map((f) => f.path);
    return { all: [...new Set([...configured, ...matched])], configured };
  };
  const arch = pick(ARCH_PATTERNS, paths.arch_docs, (p) =>
    p.replace(/\.[a-z]+$/i, ""),
  );
  arch.all = arch.all.filter(
    (p) => arch.configured.includes(p) || !notArchDoc(p),
  );
  const dev = pick(DEV_PATTERNS, paths.dev_docs);
  return {
    architecture_candidates: arch.all,
    development_candidates: dev.all,
    from_config: { architecture: arch.configured, development: dev.configured },
  };
}

const ARCH_WORD_RE =
  /\b(?:overview|architecture|components?|design|decisions?|structure|patterns?)\b/i;
const ARCH_HINT_RE =
  /^(?:how (?:(?:the|this|our|its)\s+)?[\w'-]+(?:\s+[\w'-]+)? works|(?:code|source|repo(?:sitory)?|project|directory|folder) (?:layout|organi[sz]ation)|code ?map|under the hood)[\s:.!?]*$/i;
const UNDERLINE_RE = /^([=\-~^"'`*+#])\1{2,}\s*$/;
function archHeadings(content) {
  const lines = outsideCodeBlocks(content);
  const end = lines[0]?.trim() === "---" ? lines.indexOf("---", 1) : -1;
  const out = [];
  lines.forEach((l, i) => {
    if (i <= end) return;
    const atx = /^\s{0,3}(?:#{1,6}|={1,6})\s+\S/.test(l);
    const titled =
      /\w/.test(l) &&
      !/^\s{4}/.test(l) &&
      UNDERLINE_RE.test(lines[i + 1] ?? "");
    if (!atx && !titled) return;
    const text = l
      .trim()
      .replace(/^[#=]+\s*/, "")
      .replace(/\s+[#=]+$/, "");
    if (ARCH_WORD_RE.test(l))
      out.push({ line: i + 1, text: l.trim().slice(0, 80) });
    else if (ARCH_HINT_RE.test(text))
      out.push({ line: i + 1, text: l.trim().slice(0, 80), hint: true });
  });
  return out;
}
export const ADR_DIRS = [
  "docs/adr",
  "docs/adrs",
  "docs/decisions",
  "docs/architecture/decisions",
  "adr",
  "doc/adr",
  "doc/decisions",
];
const MAX_CANDIDATES = 25;

const RUNNER_WORD =
  /^(?:npm|npx|yarn|pnpm|bunx?|make|just|task|mise|poe|tox|hatch|uv|uvx|poetry|pip3?|pipx|python3?|pytest|cargo|go|dotnet|mvn|\.\/mvnw|gradle|\.\/gradlew|deno|composer|bundle|rake|mix|swift|zig|bazel|bazelisk|cmake|ctest|nix|docker|docker-compose|terraform|node|tsc|vitest|jest|playwright|ruff|eslint|prettier)(?=\s|$)/;
const NPM_BUILTINS = new Set([
  "install",
  "i",
  "ci",
  "add",
  "remove",
  "rm",
  "uninstall",
  "exec",
  "dlx",
  "x",
  "create",
  "init",
  "publish",
  "pack",
  "link",
  "update",
  "up",
  "upgrade",
  "outdated",
  "audit",
  "why",
  "list",
  "ls",
  "config",
  "login",
  "version",
  "help",
  "info",
  "view",
  "set",
  "cache",
  "workspace",
  "workspaces",
  "rebuild",
  "prune",
  "dedupe",
  "import",
  "patch",
  "env",
  "store",
  "fetch",
  "licenses",
  "global",
  "dev",
  "tsc",
  "node",
]);
const VALUE_FLAGS =
  /^(-w|--workspace|--prefix|--filter|-F|--cwd|-C|-f|--file|--dir|-d|--directory|-p|--project)$/;

function positionals(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    if (VALUE_FLAGS.test(tokens[i])) {
      i++;
      continue;
    }
    if (tokens[i].startsWith("-") || tokens[i].includes("=")) continue;
    out.push(tokens[i]);
  }
  return out;
}

const TASK_FILE_FLAGS =
  /^(-C|-f|--directory|--file|--makefile|--justfile|--taskfile|--dir)$/;

function npmRequiredTargets(args) {
  if (/^run(-script)?$/.test(args[0])) return args[1] ? [["npm", args[1]]] : [];
  return /^(test|t|start|stop|restart)$/.test(args[0])
    ? [["npm", args[0] === "t" ? "test" : args[0]]]
    : [];
}

function packageManagerRequiredTargets(word, args) {
  const name = args[0] === "run" ? args[1] : args[0];
  return name &&
    !NPM_BUILTINS.has(name) &&
    !(word === "bun" && /[./]/.test(name))
    ? [["npm", name]]
    : [];
}

function taskRunnerRequiredTargets(word, args, rest) {
  if (rest.some((t) => TASK_FILE_FLAGS.test(t))) return [];
  return args.length ? args.map((t) => [word, t]) : [[word, null]];
}

function miseRequiredTargets(args) {
  return /^(run|r)$/.test(args[0]) && args[1] ? [["mise", args[1]]] : [];
}

function poeRequiredTargets(args) {
  return args[0] ? [["poe", args[0]]] : [];
}

function denoRequiredTargets(args) {
  return args[0] === "task" && args[1] ? [["deno", args[1]]] : [];
}

function composerRequiredTargets(args) {
  return /^(run|run-script)$/.test(args[0]) && args[1]
    ? [["composer", args[1]]]
    : [];
}

function toxRequiredTargets(rest) {
  const env = rest.join(" ").match(/(?:^|\s)-e[ \t=]*([\w,.-]+)/);
  return env ? env[1].split(",").map((e) => ["tox", e]) : [];
}

const REQUIRED_TARGET_BY_WORD = {
  npm: (args) => npmRequiredTargets(args),
  yarn: (args, _rest, word) => packageManagerRequiredTargets(word, args),
  pnpm: (args, _rest, word) => packageManagerRequiredTargets(word, args),
  bun: (args, _rest, word) => packageManagerRequiredTargets(word, args),
  make: (args, rest, word) => taskRunnerRequiredTargets(word, args, rest),
  just: (args, rest, word) => taskRunnerRequiredTargets(word, args, rest),
  task: (args, rest, word) => taskRunnerRequiredTargets(word, args, rest),
  mise: (args) => miseRequiredTargets(args),
  poe: (args) => poeRequiredTargets(args),
  deno: (args) => denoRequiredTargets(args),
  composer: (args) => composerRequiredTargets(args),
  tox: (_args, rest) => toxRequiredTargets(rest),
};

export function requiredTargets(cmd) {
  const [word, ...rest] = cmd.split(/\s+/);
  const args = positionals(rest);
  const handler = REQUIRED_TARGET_BY_WORD[word];
  return handler ? handler(args, rest, word) : [];
}

export const PROMPT_RE = /^\s*(?:\([\w.-]+\)\s+)?(?:[\w@.:~/-]+\s*)?\$\s+/;

export function extractCommands(content) {
  const lines = content.split(/\r?\n/);
  const found = new Map();
  const add = (text, line, inline, state) => {
    for (const seg of text
      .replace(PROMPT_RE, "")
      .split(/\s*(?:&&|\|\||;|\|)\s*/)) {
      const cmd = seg.trim().replace(/^(?:\$|>|PS[^>]*>)\s+/, "");
      if (/^(cd|pushd)\s+(?!\.?\/?$)/.test(cmd)) state.elsewhere = true;
      if (!RUNNER_WORD.test(cmd)) continue;
      if (inline && !/\s/.test(cmd) && !/^(make|just|task|tox)$/.test(cmd))
        continue;
      if (!found.has(cmd))
        found.set(cmd, {
          line,
          command: cmd.slice(0, 80),
          elsewhere: state.elsewhere,
        });
    }
  };
  for (const b of codeBlocks(lines)) {
    if (!SHELL_LANG_RE.test(b.lang ?? "")) continue;
    const state = { elsewhere: false };
    for (let i = b.start; i < b.end - 1; i++)
      if (!/^\s*#/.test(lines[i])) add(lines[i], i + 1, false, state);
  }
  outsideCodeBlocks(lines).forEach((l, i) => {
    for (const m of l.matchAll(/`([^`]+)`/g))
      add(m[1], i + 1, true, { elsewhere: false });
  });
  return [...found.values()];
}

export function targetIndex(taskRunners) {
  const index = new Map();
  for (const r of taskRunners ?? []) {
    const set = index.get(r.runner) ?? new Set();
    for (const name of Object.keys(r.targets)) set.add(name);
    index.set(r.runner, set);
  }
  return index;
}

export function topLevelDirs() {
  const dirs = new Set();
  for (const p of trackedFiles()) {
    const i = p.indexOf("/");
    if (i > 0 && !p.startsWith(".")) dirs.add(p.slice(0, i));
  }
  return [...dirs]
    .filter(
      (d) => !/^(node_modules|vendor|third_party|bower_components)$/.test(d),
    )
    .sort();
}

const ADR_DIR_NAME =
  /^(?:adrs?|rfcs?|decisions|architecture[-_]decisions?(?:[-_]records?)?)$/i;
export function adrDirs(paths = {}) {
  const found = new Set();
  for (const f of trackedFiles()) {
    if (!/\.(?:md|mdx|markdown|adoc|rst|txt)$/i.test(f) || notArchDoc(f))
      continue;
    const segs = f.split("/").slice(0, -1);
    const i = segs.findIndex((s) => ADR_DIR_NAME.test(s));
    if (i !== -1) found.add(segs.slice(0, i + 1).join("/"));
  }
  return [
    ...new Set(mergePaths([...ADR_DIRS, ...[...found].sort()], paths.adr)),
  ].filter(isDir);
}

const ARCH_FIRST_RE = /(^|\/)(?:readme|architecture|design|index)\.[^/]+$/i;
const DOCS_DIR_RE = /(^|\/)docs?\//i;
const MAX_SCANNED = 300;

export function docSignals(facts) {
  const cls = facts.doc_classification ?? {
    architecture_candidates: [],
    development_candidates: [],
  };
  const paths = facts.config?.paths ?? {};
  const configured = (kind) => new Set(cls.from_config?.[kind] ?? []);
  const archConfig = configured("architecture");
  const devConfig = configured("development");
  const index = targetIndex(facts.inventory?.task_runners);
  const resolves = ([runner, name]) =>
    name === null ? index.has(runner) : Boolean(index.get(runner)?.has(name));
  const topDirs = topLevelDirs();

  const docLike = trackedFiles().filter(
    (p) =>
      (DOC_LIKE_RE.test(p) || archHtml(p) || ARCH_BARE_RE.test(p)) &&
      !notArchDoc(p),
  );
  const listed = new Set(cls.architecture_candidates);
  const named = docLike.filter(
    (p) =>
      !listed.has(p) &&
      (archHtml(p) ||
        ARCH_BARE_RE.test(p) ||
        ARCH_PATTERNS.some((re) => re.test(p.replace(/\.[a-z]+$/i, "")))),
  );
  named.forEach((p) => listed.add(p));
  const rank = (p) => (ARCH_FIRST_RE.test(p) ? 0 : DOCS_DIR_RE.test(p) ? 1 : 2);
  const pool = [
    ...new Set([
      ...docLike.filter((p) => rank(p) < 2 && !archHtml(p)),
      ...(facts.documentation_set?.files ?? [])
        .map((f) => f.path)
        .filter((p) => !notArchDoc(p)),
    ]),
  ]
    .filter((p) => !listed.has(p))
    .sort((a, b) => rank(a) - rank(b));
  const headed = pool
    .slice(0, MAX_SCANNED)
    .filter((p) => archHeadings(readSafe(p) ?? "").length > 0);
  const architecture_scan = {
    read: Math.min(pool.length, MAX_SCANNED),
    total: pool.length,
    truncated: pool.length > MAX_SCANNED,
  };
  const isHeaded = new Set(headed);
  const rankDoc = (p) =>
    archConfig.has(p)
      ? 0
      : wholeWordArch(p.split("/").pop())
        ? 1
        : isHeaded.has(p)
          ? 2
          : wholeWordArch(p)
            ? 3
            : 4;
  const ranked = [...cls.architecture_candidates, ...named, ...headed]
    .map((p, i) => [p, i])
    .sort((a, b) => rankDoc(a[0]) - rankDoc(b[0]) || a[1] - b[1])
    .map(([p]) => p);
  const architecture = ranked.slice(0, MAX_CANDIDATES).map((path) => {
    const content = readSafe(path) ?? "";
    const headings = archHeadings(content);
    const missing = topDirs.filter(
      (d) =>
        !new RegExp(
          `(?<![\\w.-])${d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`,
        ).test(content),
    );
    const top_dirs = {
      total: topDirs.length,
      mentioned: topDirs.length - missing.length,
      missing: missing.slice(0, 10),
    };
    return {
      path,
      heading_count: headings.filter((h) => !h.hint).length,
      headings: headings.slice(0, 8),
      top_dirs,
      ...(archConfig.has(path) && { from_config: true }),
    };
  });

  const development = cls.development_candidates
    .slice(0, MAX_CANDIDATES)
    .map((path) => {
      const commands = extractCommands(readSafe(path) ?? "");
      const resolved = [];
      const unresolved = [];
      for (const c of commands)
        (c.elsewhere || requiredTargets(c.command).every(resolves)
          ? resolved
          : unresolved
        ).push(c);
      return {
        path,
        command_count: commands.length,
        resolved_count: resolved.length,
        resolved_samples: resolved
          .slice(0, 5)
          .map(({ line, command }) => ({ line, command })),
        unresolved: unresolved
          .slice(0, 10)
          .map(({ line, command }) => ({ line, command })),
        unresolved_count: unresolved.length,
        ...(devConfig.has(path) && { from_config: true }),
      };
    });

  const adr = adrDirs(paths);
  const adrConfig = new Set(paths.adr?.paths ?? []);
  return {
    architecture,
    architecture_scan,
    adr_dirs: adr,
    adr_dirs_from_config: adr.filter((d) => adrConfig.has(d)),
    development,
  };
}
