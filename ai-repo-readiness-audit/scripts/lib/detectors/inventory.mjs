import { lstatSync, readlinkSync } from "node:fs";
import { posix } from "node:path";
import { isFile, readSafe, trackedFiles } from "./utils.mjs";
import { currentContext } from "../runtime/context.mjs";
import { parseJsonc } from "./jsonc.mjs";
import {
  agentsMdLoadedIn,
  packageInstructionSetup,
  packageRow,
} from "./agents-md.mjs";
import {
  LIMITS,
  base,
  depth,
  dirOf,
  existsExact,
  globToRe,
  inDir,
  scanFiles,
} from "./inventory/paths.mjs";
import { iniSections } from "./inventory/formats.mjs";
import { taskRunnersIn } from "./inventory/task-parsers.mjs";
import { detectWorkspaces } from "./inventory/workspaces.mjs";
import { testFileEcosystem } from "./inventory/test-ecosystem.mjs";

export {
  FIXTURE,
  LIMITS,
  VENDORED,
  base,
  depth,
  dirOf,
  existsExact,
  globToRe,
  inDir,
  scanFiles,
  underAny,
} from "./inventory/paths.mjs";
export {
  iniSections,
  tomlEntries,
  tomlStrings,
  yamlTopList,
} from "./inventory/formats.mjs";
export {
  parseCargoAliases,
  parseJustfile,
  parseJsonScripts,
  parseMakefile,
  parseMise,
  parsePyproject,
  parseTaskfile,
  parseTox,
  parseToxToml,
  taskRunnersIn,
} from "./inventory/task-parsers.mjs";
export { detectWorkspaces } from "./inventory/workspaces.mjs";
export { testFileEcosystem } from "./inventory/test-ecosystem.mjs";

export const ECOSYSTEMS = {
  node: {
    languages: ["JavaScript", "TypeScript"],
    manifests: ["package.json", "deno.json", "deno.jsonc"],
    lockfiles: [
      "package-lock.json",
      "npm-shrinkwrap.json",
      "yarn.lock",
      "pnpm-lock.yaml",
      "bun.lock",
      "bun.lockb",
      "deno.lock",
    ],
    typecheck: "optional",
    dep_audit_tools: ["npm audit", "yarn audit", "pnpm audit", "osv-scanner"],
    linter: "eslint",
    formatter: "prettier",
    typechecker: "tsc --noEmit",
    lint_tools: ["eslint", "biome lint", "biome check", "oxlint", "stylelint"],
  },
  python: {
    languages: ["Python"],
    manifests: [
      "pyproject.toml",
      "setup.py",
      "setup.cfg",
      "requirements.txt",
      "Pipfile",
    ],
    project_markers: ["pyproject.toml", "setup.py", "Pipfile"],
    lockfiles: ["poetry.lock", "uv.lock", "Pipfile.lock", "pdm.lock"],
    typecheck: "optional",
    dep_audit_tools: ["pip-audit", "safety", "osv-scanner"],
    linter: "ruff",
    formatter: "ruff format",
    typechecker: "mypy or pyright",
    lint_tools: ["ruff", "ruff check", "flake8", "pylint"],
  },
  go: {
    languages: ["Go"],
    manifests: ["go.mod"],
    lockfiles: ["go.sum"],
    typecheck: "compiler",
    dep_audit_tools: ["govulncheck", "osv-scanner"],
    linter: "golangci-lint",
    formatter: "gofmt",
    typechecker: "go vet",
    lint_tools: ["golangci-lint", "revive", "go vet", "staticcheck"],
  },
  rust: {
    languages: ["Rust"],
    manifests: ["Cargo.toml"],
    lockfiles: ["Cargo.lock"],
    typecheck: "compiler",
    dep_audit_tools: ["cargo audit", "cargo deny", "osv-scanner"],
    linter: "clippy",
    formatter: "rustfmt",
    typechecker: "cargo check",
    lint_tools: ["clippy"],
  },
  jvm: {
    languages: ["Java", "Kotlin", "Scala", "Groovy"],
    manifests: ["pom.xml", "build.gradle", "build.gradle.kts", "build.sbt"],
    lockfiles: ["gradle.lockfile"],
    typecheck: "compiler",
    dep_audit_tools: ["dependency-check", "osv-scanner"],
    linter: "checkstyle",
    formatter: "spotless",
    typechecker: "the Maven/Gradle compile",
    lint_tools: ["checkstyle", "ktlint", "detekt", "pmd"],
  },
  dotnet: {
    languages: ["C#", "F#", "Visual Basic"],
    manifests: ["*.csproj", "*.fsproj", "*.vbproj"],
    lockfiles: ["packages.lock.json"],
    typecheck: "compiler",
    dep_audit_tools: ["dotnet list package --vulnerable"],
    linter: "dotnet format analyzers",
    formatter: "dotnet format",
    typechecker: "dotnet build",
  },
  ruby: {
    languages: ["Ruby"],
    manifests: ["Gemfile", "*.gemspec"],
    lockfiles: ["Gemfile.lock"],
    typecheck: "optional",
    dep_audit_tools: ["bundler-audit", "bundle audit"],
    linter: "rubocop",
    formatter: "rubocop",
    typechecker: "sorbet",
    lint_tools: ["rubocop"],
  },
  php: {
    languages: ["PHP"],
    manifests: ["composer.json"],
    lockfiles: ["composer.lock"],
    typecheck: "optional",
    dep_audit_tools: ["composer audit"],
    linter: "phpcs",
    formatter: "php-cs-fixer",
    typechecker: "phpstan",
  },
  elixir: {
    languages: ["Elixir", "Erlang"],
    manifests: ["mix.exs", "rebar.config"],
    lockfiles: ["mix.lock", "rebar.lock"],
    typecheck: "optional",
    dep_audit_tools: ["mix hex.audit", "mix deps.audit"],
    linter: "credo",
    formatter: "mix format",
    typechecker: "dialyzer",
    lint_tools: ["credo"],
  },
  swift: {
    languages: ["Swift", "Objective-C"],
    manifests: ["Package.swift", "Podfile"],
    lockfiles: ["Package.resolved", "Podfile.lock"],
    typecheck: "compiler",
    dep_audit_tools: [],
    linter: "swiftlint",
    formatter: "swift-format",
    typechecker: "swift build",
    lint_tools: ["swiftlint"],
  },
  cpp: {
    languages: ["C", "C++"],
    manifests: [
      "CMakeLists.txt",
      "meson.build",
      "conanfile.txt",
      "conanfile.py",
      "vcpkg.json",
    ],
    lockfiles: ["conan.lock"],
    typecheck: "compiler",
    dep_audit_tools: [],
    by_extension: true,
    linter: "clang-tidy",
    formatter: "clang-format",
    typechecker: "the build",
    lint_tools: ["clang-tidy", "cppcheck"],
  },
  zig: {
    languages: ["Zig"],
    manifests: ["build.zig", "build.zig.zon"],
    project_markers: ["build.zig"],
    lockfiles: [],
    typecheck: "compiler",
    dep_audit_tools: [],
    formatter: "zig fmt",
    typechecker: "zig build",
  },
  terraform: {
    languages: ["Terraform"],
    manifests: [],
    lockfiles: [".terraform.lock.hcl"],
    typecheck: "none",
    dep_audit_tools: [],
    by_extension: true,
    linter: "tflint",
    formatter: "terraform fmt",
    lint_tools: ["tflint"],
  },
  shell: {
    languages: ["Shell"],
    manifests: [],
    lockfiles: [],
    typecheck: "none",
    dep_audit_tools: [],
    by_extension: true,
    linter: "shellcheck",
    formatter: "shfmt",
    lint_tools: ["shellcheck"],
  },
};

export const LANGUAGE_BY_EXT = {
  js: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  jsx: "JavaScript",
  ts: "TypeScript",
  tsx: "TypeScript",
  mts: "TypeScript",
  cts: "TypeScript",
  py: "Python",
  pyi: "Python",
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
  erl: "Erlang",
  swift: "Swift",
  m: "Objective-C",
  mm: "Objective-C",
  c: "C",
  h: "C",
  cc: "C++",
  cpp: "C++",
  cxx: "C++",
  hpp: "C++",
  hh: "C++",
  hxx: "C++",
  zig: "Zig",
  tf: "Terraform",
  tfvars: "Terraform",
  hcl: "HCL",
  sh: "Shell",
  bash: "Shell",
  zsh: "Shell",
  ps1: "PowerShell",
  psm1: "PowerShell",
  dart: "Dart",
  lua: "Lua",
  r: "R",
  jl: "Julia",
  clj: "Clojure",
  cljs: "Clojure",
  hs: "Haskell",
  ml: "OCaml",
  nix: "Nix",
  sql: "SQL",
  proto: "Protocol Buffers",
  vue: "Vue",
  svelte: "Svelte",
  md: "Markdown",
  mdx: "Markdown",
  rst: "reStructuredText",
  html: "HTML",
  htm: "HTML",
  css: "CSS",
  scss: "CSS",
  sass: "CSS",
  less: "CSS",
};
export const MARKUP = new Set(["Markdown", "reStructuredText", "HTML", "CSS"]);

export function detectTaskRunners() {
  const c = currentContext();
  if (c.taskRunners) return c.taskRunners;
  const dirs = [
    ".",
    ...detectProjects()
      .all_dirs.filter((d) => d !== ".")
      .slice(0, LIMITS.runnerDirs),
  ];
  c.taskRunners = dirs.flatMap(taskRunnersIn);
  return c.taskRunners;
}

function markerTables(key) {
  const byName = new Map();
  const byExt = new Map();
  for (const [eco, def] of Object.entries(ECOSYSTEMS)) {
    for (const m of def[key] ?? def.manifests) {
      if (m.startsWith("*.")) byExt.set(m.slice(1), eco);
      else byName.set(m, eco);
    }
  }
  return (name) =>
    byName.get(name) ?? byExt.get(name.slice(name.lastIndexOf(".")));
}

function lockfileEcoMap() {
  const lockEco = new Map();
  for (const [eco, def] of Object.entries(ECOSYSTEMS))
    for (const l of def.lockfiles) lockEco.set(l, eco);
  return lockEco;
}

function pushEcoPath(map, eco, path) {
  (map[eco] ??= []).push(path);
}

function countLanguageFiles() {
  const langCounts = new Map();
  for (const p of scanFiles().code) {
    const name = base(p);
    const dot = name.lastIndexOf(".");
    const lang =
      dot > 0 ? LANGUAGE_BY_EXT[name.slice(dot + 1).toLowerCase()] : null;
    if (lang) langCounts.set(lang, (langCounts.get(lang) ?? 0) + 1);
  }
  return langCounts;
}

function collectManifestLockfiles(manifestEco, lockEco) {
  const manifests = {};
  const lockfiles = {};
  for (const p of scanFiles().clean) {
    const name = base(p);
    const me = manifestEco(name);
    if (me) pushEcoPath(manifests, me, p);
    const le = lockEco.get(name);
    if (le) pushEcoPath(lockfiles, le, p);
  }
  return { manifests, lockfiles };
}

function languageBreakdown(langCounts) {
  const counted = [...langCounts.values()].reduce((a, b) => a + b, 0);
  const programming = [...langCounts]
    .filter(([l]) => !MARKUP.has(l))
    .reduce((a, [, n]) => a + n, 0);
  const languages = [...langCounts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([language, n]) => ({
      language,
      files: n,
      percent: Math.round((n / counted) * 1000) / 10,
    }));
  const primary = languages.find((l) => !MARKUP.has(l.language));
  return { counted, programming, languages, primary };
}

function matchesByExtension(def, langFiles, programming) {
  if (langFiles <= 0) return false;
  if (def.by_extension) return langFiles >= 3;
  return programming > 0 && langFiles / programming >= 0.1;
}

function sortManifestPaths(paths) {
  return paths.sort(
    (a, b) => depth(dirOf(a)) - depth(dirOf(b)) || a.localeCompare(b),
  );
}

function buildDetected(manifests, lockfiles, langCounts, programming) {
  const detected = [];
  for (const [name, def] of Object.entries(ECOSYSTEMS)) {
    const m = sortManifestPaths(manifests[name] ?? []);
    const langFiles = def.languages.reduce(
      (a, l) => a + (langCounts.get(l) ?? 0),
      0,
    );
    if (!m.length && !matchesByExtension(def, langFiles, programming)) continue;
    detected.push({
      name,
      detected_by: m.length ? "manifest" : "extension",
      source_files: langFiles,
      manifests: m.slice(0, LIMITS.manifests),
      manifest_count: m.length,
      lockfiles: (lockfiles[name] ?? []).slice(0, LIMITS.manifests),
      typecheck: def.typecheck,
      dep_audit_tools: def.dep_audit_tools,
    });
  }
  return detected;
}

export function detectEcosystems() {
  const files = trackedFiles();
  const manifestEco = markerTables("manifests");
  const lockEco = lockfileEcoMap();
  const langCounts = countLanguageFiles();
  const { manifests, lockfiles } = collectManifestLockfiles(
    manifestEco,
    lockEco,
  );
  const { counted, programming, languages, primary } =
    languageBreakdown(langCounts);
  const detected = buildDetected(manifests, lockfiles, langCounts, programming);
  return {
    tracked_file_count: files.length,
    language_file_count: counted,
    languages: languages.slice(0, LIMITS.languages),
    primary_language: primary ? primary.language : null,
    detected,
  };
}

const LINTER_FILES = [
  ["eslint", /^(\.eslintrc(\.\w+)?|eslint\.config\.[cm]?[jt]s)$/],
  ["prettier", /^(\.prettierrc(\.\w+)?|prettier\.config\.[cm]?[jt]s)$/],
  ["biome", /^biome\.jsonc?$/],
  ["oxlint", /^\.oxlintrc\.json$/],
  ["dprint", /^\.?dprint\.jsonc?$/],
  ["stylelint", /^(\.stylelintrc(\.\w+)?|stylelint\.config\.[cm]?js)$/],
  ["markdownlint", /^\.markdownlint(-cli2)?(\.\w+)?$/],
  ["tsconfig", /^tsconfig(\.[\w-]+)?\.json$/],
  ["ruff", /^\.?ruff\.toml$/],
  ["mypy", /^\.?mypy\.ini$/],
  ["pyright", /^pyrightconfig\.json$/],
  ["flake8", /^\.flake8$/],
  ["pylint", /^\.?pylintrc$/],
  ["golangci-lint", /^\.golangci\.(ya?ml|toml|json)$/],
  ["rubocop", /^\.rubocop\.yml$/],
  ["rustfmt", /^\.?rustfmt\.toml$/],
  ["clippy", /^\.?clippy\.toml$/],
  ["clang-format", /^\.clang-format$/],
  ["clang-tidy", /^\.clang-tidy$/],
  ["checkstyle", /^checkstyle[\w-]*\.xml$/],
  ["detekt", /^detekt[\w-]*\.ya?ml$/],
  ["ktlint", /^\.ktlint$/],
  ["phpstan", /^phpstan(\.dist)?\.neon(\.dist)?$/],
  ["psalm", /^psalm\.xml(\.dist)?$/],
  ["php-cs-fixer", /^\.php-cs-fixer(\.dist)?\.php$/],
  ["swiftlint", /^\.swiftlint\.ya?ml$/],
  ["swiftformat", /^\.swiftformat$/],
  ["credo", /^\.credo\.exs$/],
  ["mix-format", /^\.formatter\.exs$/],
  ["stylecop", /^stylecop\.json$/],
  ["shellcheck", /^\.shellcheckrc$/],
  ["yamllint", /^\.yamllint(\.ya?ml)?$/],
  ["hadolint", /^\.hadolint\.ya?ml$/],
  ["tflint", /^\.tflint\.hcl$/],
  ["editorconfig", /^\.editorconfig$/],
];

const PYPROJECT_TOOLS = [
  "ruff",
  "mypy",
  "pyright",
  "black",
  "isort",
  "pylint",
  "flake8",
];
const SETUP_CFG_TOOLS = ["flake8", "mypy", "pylint", "isort"];
const LINTER_NAME_HINT =
  /^(eslint|prettier|biome|dprint|stylelint|tsconfig|ruff|mypy|pyright|pylint|checkstyle|detekt|phpstan|psalm|stylecop|rustfmt|clippy)/;

function addLinterHit(found, tool, path) {
  const e = found.get(tool) ?? { tool, paths: [], count: 0 };
  e.count++;
  if (e.paths.length < 5) e.paths.push(path);
  found.set(tool, e);
}

function collectLinterFiles(found) {
  for (const p of scanFiles().clean) {
    const name = base(p);
    if (!name.startsWith(".") && !LINTER_NAME_HINT.test(name)) continue;
    const hit = LINTER_FILES.find(([, re]) => re.test(name));
    if (hit) addLinterHit(found, hit[0], p);
  }
}

function collectEmbeddedLinters(found, projectDirs) {
  for (const dir of projectDirs.slice(0, LIMITS.runnerDirs)) {
    const py = inDir(dir, "pyproject.toml");
    if (existsExact(py)) {
      const text = readSafe(py) ?? "";
      for (const tool of PYPROJECT_TOOLS)
        if (new RegExp(`^\\[tool\\.${tool}[.\\]]`, "m").test(text))
          addLinterHit(found, tool, `${py} [tool.${tool}]`);
    }
    for (const f of ["setup.cfg", "tox.ini"]) {
      const path = inDir(dir, f);
      if (!existsExact(path)) continue;
      const sections = iniSections(readSafe(path) ?? "");
      for (const tool of SETUP_CFG_TOOLS)
        if (sections[tool] || sections[`tool:${tool}`])
          addLinterHit(found, tool, `${path} [${tool}]`);
    }
    const pkgPath = inDir(dir, "package.json");
    if (!existsExact(pkgPath)) continue;
    const pkg = parseJsonc(readSafe(pkgPath));
    if (pkg?.eslintConfig)
      addLinterHit(found, "eslint", `${pkgPath} eslintConfig`);
    if (pkg?.prettier) addLinterHit(found, "prettier", `${pkgPath} prettier`);
  }
}

export function detectLinterConfigs(projectDirs = ["."]) {
  const found = new Map();
  collectLinterFiles(found);
  collectEmbeddedLinters(found, projectDirs);
  return [...found.values()];
}

// [harness, matcher over posix paths]. Root-anchored except CLAUDE.md /
// GEMINI.md, which harnesses also read from subdirectories.
const HARNESS_FILES = [
  ["claude-code", (p) => base(p) === "CLAUDE.md", "CLAUDE.md"],
  ["claude-code", (p) => p.startsWith(".claude/"), ".claude/"],
  ["cursor", (p) => p.startsWith(".cursor/rules/"), ".cursor/rules/"],
  ["cursor", (p) => p === ".cursorrules", ".cursorrules"],
  [
    "cursor",
    (p) => p.startsWith(".cursor/") && !p.startsWith(".cursor/rules/"),
    ".cursor/",
  ],
  [
    "copilot",
    (p) => p === ".github/copilot-instructions.md",
    ".github/copilot-instructions.md",
  ],
  [
    "copilot",
    (p) => /^\.github\/instructions\/.+\.instructions\.md$/.test(p),
    ".github/instructions/*.instructions.md",
  ],
  [
    "copilot",
    (p) => /^\.github\/prompts\/.+\.prompt\.md$/.test(p),
    ".github/prompts/*.prompt.md",
  ],
  ["gemini", (p) => base(p) === "GEMINI.md", "GEMINI.md"],
  ["gemini", (p) => p.startsWith(".gemini/"), ".gemini/"],
  ["windsurf", (p) => p === ".windsurfrules", ".windsurfrules"],
  ["windsurf", (p) => p.startsWith(".windsurf/"), ".windsurf/"],
  ["aider", (p) => /^\.aider\.conf\.ya?ml$/.test(p), ".aider.conf.yml"],
  ["aider", (p) => p === "CONVENTIONS.md", "CONVENTIONS.md"],
  ["codex", (p) => p.startsWith(".codex/"), ".codex/"],
  [
    "other",
    (p) => p === ".clinerules" || p.startsWith(".clinerules/"),
    ".clinerules",
  ],
  ["other", (p) => p.startsWith(".roo/") || p === ".roorules", ".roo/"],
  ["other", (p) => p.startsWith(".kiro/"), ".kiro/"],
  ["other", (p) => p.startsWith(".amazonq/"), ".amazonq/"],
  ["other", (p) => p.startsWith(".junie/"), ".junie/"],
  ["other", (p) => p.startsWith(".continue/"), ".continue/"],
];

export function detectHarnessFiles() {
  const hits = new Map();
  for (const p of scanFiles().tracked) {
    if (!p.startsWith(".") && !p.endsWith(".md")) continue;
    for (const [harness, match, label] of HARNESS_FILES) {
      if (!match(p)) continue;
      const e = hits.get(label) ?? {
        harness,
        pattern: label,
        paths: [],
        count: 0,
      };
      e.count++;
      if (e.paths.length < 5) e.paths.push(p);
      hits.set(label, e);
      break;
    }
  }
  const files = [...hits.values()];
  const suggested = [
    ...new Set(
      files.filter((f) => f.pattern !== "CONVENTIONS.md").map((f) => f.harness),
    ),
  ];
  return { files, suggested_harnesses: suggested };
}

function memberGlobs(members) {
  return members.filter((m) => !m.startsWith("!")).map(globToRe);
}

function collectAgentFiles() {
  const agentFiles = new Map();
  for (const p of scanFiles().code) {
    if (!/(^|\/)(agents|claude)\.md$/i.test(p)) continue;
    const name = base(p);
    const e = agentFiles.get(dirOf(p)) ?? {};
    e[name.toLowerCase() === "agents.md" ? "agents" : "claude"] = name;
    agentFiles.set(dirOf(p), e);
  }
  return agentFiles;
}

function collectMarkersByEco(markerEco) {
  const byEco = new Map();
  for (const p of scanFiles().clean) {
    const name = base(p);
    const eco = markerEco(name);
    if (!eco) continue;
    const dir = dirOf(p);
    const m = byEco.get(eco) ?? new Map();
    if (!m.has(dir)) m.set(dir, []);
    m.get(dir).push(name);
    byEco.set(eco, m);
  }
  return byEco;
}

function absorbedByKept(dir, kept) {
  let parent = dir;
  while (parent.includes("/")) {
    parent = parent.slice(0, parent.lastIndexOf("/"));
    if (kept.has(parent)) return true;
  }
  return false;
}

function foldProjectsByEco(byEco, isMember) {
  const projects = new Map();
  let folded = 0;
  for (const [eco, dirs] of byEco) {
    const kept = new Set();
    for (const dir of [...dirs.keys()].sort((a, b) => depth(a) - depth(b))) {
      if (absorbedByKept(dir, kept) && !isMember(dir)) {
        folded++;
        continue;
      }
      kept.add(dir);
      const proj = projects.get(dir) ?? { dir, ecosystems: [], markers: [] };
      proj.ecosystems.push(eco);
      proj.markers.push(...dirs.get(dir).map((n) => inDir(dir, n)));
      projects.set(dir, proj);
    }
  }
  return { projects, folded };
}

function decorateProjects(sorted, isMember, agentFiles) {
  for (const p of sorted) {
    p.workspace_member = p.dir !== "." && isMember(p.dir);
    Object.assign(p, agentFileState(p.dir, agentFiles.get(p.dir)));
  }
}

function attachWorkspaceMatches(workspaces, sorted) {
  for (const w of workspaces) {
    const res = memberGlobs(w.members);
    w.matched_projects = sorted.filter(
      (p) => p.dir !== "." && res.some((re) => re.test(p.dir)),
    ).length;
    w.members = w.members.slice(0, LIMITS.members);
  }
}

function projectsSnapshot(sorted, folded, workspaces, sln_count, suggestion) {
  return {
    total: sorted.length,
    folded_markers: folded,
    truncated: sorted.length > LIMITS.projects,
    list: sorted.slice(0, LIMITS.projects),
    all_dirs: sorted.map((p) => p.dir),
    with_agents_md: sorted.filter((p) => p.agents_md.exists).length,
    with_claude_symlink: sorted.filter((p) => p.claude_md.points_to_agents_md)
      .length,
    with_claude_loading_agents_md: sorted.filter(
      (p) => p.claude_md.loads_agents_md,
    ).length,
    workspaces: workspaces.slice(0, LIMITS.workspaces),
    sln_count,
    ...suggestion,
  };
}

export function detectProjects() {
  const c = currentContext();
  if (c.projects) return c.projects;
  const markerEco = markerTables("project_markers");
  const { list: workspaces, sln_count } = detectWorkspaces();
  const memberRes = workspaces.flatMap((w) => memberGlobs(w.members));
  const isMember = (dir) => memberRes.some((re) => re.test(dir));
  const agentFiles = collectAgentFiles();
  const byEco = collectMarkersByEco(markerEco);
  const { projects, folded } = foldProjectsByEco(byEco, isMember);
  const sorted = [...projects.values()].sort(
    (a, b) => depth(a.dir) - depth(b.dir) || a.dir.localeCompare(b.dir),
  );
  decorateProjects(sorted, isMember, agentFiles);
  attachWorkspaceMatches(workspaces, sorted);
  const nonRoot = sorted.filter((p) => p.dir !== ".");
  const suggestion = suggestMonorepo(workspaces, nonRoot, sln_count);
  c.projects = projectsSnapshot(
    sorted,
    folded,
    workspaces,
    sln_count,
    suggestion,
  );
  return c.projects;
}

function agentFileState(dir, names = {}) {
  const agents = names.agents ?? null;
  const claude = names.claude ?? null;
  let isSymlink = false;
  let target = null;
  if (claude) {
    const path = inDir(dir, claude);
    try {
      isSymlink = lstatSync(path).isSymbolicLink();
      if (isSymlink) target = readlinkSync(path).split("\\").join("/");
    } catch {
      /* not on disk */
    }
  }
  const pointsTo = Boolean(
    isSymlink &&
    agents &&
    target &&
    posix.normalize(posix.join(dir, target)) ===
      posix.normalize(inDir(dir, agents)),
  );
  const l = agents
    ? agentsMdLoadedIn(dir, inDir(dir, agents), (p) => isFile(p))
    : { loaded: false, via: null };
  const imports = l.via === "import";
  return {
    agents_md: {
      exists: Boolean(agents),
      actual_name: agents,
      canonical_casing: agents === "AGENTS.md",
    },
    claude_md: {
      exists: Boolean(claude),
      actual_name: claude,
      is_symlink: isSymlink,
      symlink_target: target,
      points_to_agents_md: pointsTo,
      imports_agents_md: imports,
      loads_agents_md: l.loaded,
    },
    instruction: packageRow(
      packageInstructionSetup(dir, (p) => isFile(p), names),
    ),
  };
}

export const EXAMPLE_DIR_RE = /(^|\/)(examples?|samples?|demos?)(\/|$)/i;
function suggestMonorepo(workspaces, nonRoot, slnCount) {
  const pkgWs = workspaces.filter(
    (w) => w.kind === "packages" && w.matched_projects >= 2,
  );
  if (pkgWs.length) {
    const w = pkgWs[0];
    return {
      suggested_monorepo: true,
      suggested_monorepo_reason: `${w.file} (${w.tool}) declares ${w.matched_projects} member projects`,
    };
  }
  const rootSln =
    slnCount === 1 &&
    workspaces.find((w) => w.tool === "dotnet-sln" && !w.file.includes("/"));
  if (rootSln) {
    return {
      suggested_monorepo: false,
      suggested_monorepo_reason: `${rootSln.file} is the repo's only solution, usually one product`,
    };
  }
  const build = workspaces.filter(
    (w) => w.kind === "build" && w.matched_projects > 0,
  );
  const inBuild = (dir) =>
    build.some((w) =>
      w.members.some((m) => dir === m || dir.startsWith(m + "/")),
    );
  const examples = nonRoot.filter((p) => EXAMPLE_DIR_RE.test(p.dir));
  const counted = nonRoot.filter((p) => !EXAMPLE_DIR_RE.test(p.dir));
  const exampleDir = (dir) => {
    const m = dir.match(EXAMPLE_DIR_RE);
    return dir.slice(0, m.index + m[0].length).replace(/\/?$/, "/");
  };
  const exampleDirs = [...new Set(examples.map((p) => exampleDir(p.dir)))];
  const skipped = examples.length
    ? ` (${examples.length} under ${exampleDirs.slice(0, 2).join(", ")}${exampleDirs.length > 2 ? ", …" : ""} not counted)`
    : "";
  const loose = counted.filter((p) => !p.workspace_member && !inBuild(p.dir));
  if (loose.length >= 2) {
    const sample = loose
      .slice(0, 3)
      .map((p) => p.dir)
      .join(", ");
    return {
      suggested_monorepo: true,
      suggested_monorepo_reason: `${loose.length} project roots outside the repo root (${sample}${loose.length > 3 ? ", …" : ""})${skipped}`,
    };
  }
  if (build.length) {
    return {
      suggested_monorepo: false,
      suggested_monorepo_reason: `${build[0].file} is a ${build[0].tool} multi-module build (${build[0].matched_projects} modules), usually one product`,
    };
  }
  return {
    suggested_monorepo: false,
    suggested_monorepo_reason:
      (counted.length
        ? "one project root outside the repo root"
        : "no project roots below the repo root") + skipped,
  };
}

export const DOTNET_PROJECT_RE = /\.(?:cs|fs|vb)proj$/i;
export const TEST_PROJECT_SUFFIX_RE =
  /(?:^|[._])(?:Unit|Integration|Functional|Acceptance|Component|E2E|EndToEnd)?Tests?$/i;
const TEST_PACKAGE_RE =
  /<PackageReference\b[^>]*?\bInclude\s*=\s*["']\s*(?:Microsoft\.NET\.Test\.Sdk|xunit|xunit\.v3|xunit\.core|NUnit|MSTest|MSTest\.TestFramework)\s*["']/i;
const MSTEST_SDK_RE =
  /<Project\b[^>]*?\bSdk\s*=\s*["'][^"']*\bMSTest\.Sdk\b|<Sdk\b[^>]*?\bName\s*=\s*["']MSTest\.Sdk\b/i;
const IS_TEST_PROJECT_RE =
  /<IsTestProject>\s*(true|false)\s*<\/IsTestProject>/gi;
const PROJECT_REF_RE =
  /<ProjectReference\b[^>]*?\bInclude\s*=\s*["']([^"']+)["']/gi;

export function stripXmlComments(text) {
  let cur = text;
  while (cur.includes("<!--")) {
    let out = "";
    let i = 0;
    for (
      let start = cur.indexOf("<!--");
      start !== -1;
      start = cur.indexOf("<!--", i)
    ) {
      out += cur.slice(i, start);
      const end = cur.indexOf("-->", start + 4);
      i = end === -1 ? cur.length : end + 3;
    }
    cur = out + cur.slice(i);
  }
  return cur;
}

export const dotnetProjectName = (path) =>
  base(path).replace(DOTNET_PROJECT_RE, "");

export function dotnetTestProject(path) {
  if (!DOTNET_PROJECT_RE.test(path)) return null;
  const raw = readSafe(path);
  if (raw == null) return null;
  const text = stripXmlComments(raw);
  const flags = [...text.matchAll(IS_TEST_PROJECT_RE)].map((m) =>
    m[1].toLowerCase(),
  );
  const isTest =
    flags.includes("true") ||
    (!flags.includes("false") &&
      (TEST_PACKAGE_RE.test(text) ||
        MSTEST_SDK_RE.test(text) ||
        TEST_PROJECT_SUFFIX_RE.test(dotnetProjectName(path))));
  if (!isTest) return null;
  const refs = [];
  for (const m of text.matchAll(PROJECT_REF_RE)) {
    const inc = m[1].trim().replace(/\\/g, "/");
    if (!inc || inc.includes("$(") || /^(?:\/|[A-Za-z]:)/.test(inc)) continue;
    const ref = posix.normalize(posix.join(dirOf(path), inc));
    if (ref !== ".." && !ref.startsWith("../") && !refs.includes(ref))
      refs.push(ref);
  }
  return { refs };
}

const TEST_NAME_RES = {
  python: [/^\s*(?:async\s+)?def\s+(test_\w+)/gm],
  go: [/^func\s+(Test\w+)\s*\(/gm],
  node: [/\b(?:it|test)(?:\.(?:only|skip|concurrent))?\s*\(\s*(['"`])(.+?)\1/g],
  jvm: [
    /@Test\b(?:\([^)]*\))?\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:(?:public|private|protected|internal|open|suspend)\s+)*(?:void\s+(\w+)|fun\s+(`[^`]+`|\w+))/g,
  ],
  rust: [
    /#\[(?:[\w:]+::)?test[^\]]*\]\s*(?:#\[[^\]]*\]\s*)*(?:pub\s+)?(?:async\s+)?fn\s+(\w+)/g,
  ],
  dotnet: [
    /\[(?:Fact|Theory|Test|TestMethod|TestCase)\b[^\]]*\]\s*(?:\[[^\]]*\]\s*)*(?:(?:public|private|internal|async|static|virtual)\s+)*[\w<>[\],.]+\s+(\w+)\s*\(/g,
  ],
  ruby: [
    /^\s*it\s*\(?\s*(['"])(.+?)\1/gm,
    /^\s*test\s+(['"])(.+?)\1/gm,
    /^\s*def\s+(test_\w+)/gm,
  ],
  php: [/function\s+(test\w+)\s*\(/g],
  elixir: [/^\s*test\s+"([^"]+)"/gm],
  swift: [/func\s+(test\w+)\s*\(/g],
  cpp: [/\bTEST(?:_F|_P)?\(\s*\w+\s*,\s*(\w+)\s*\)/g],
  shell: [/@test\s+"([^"]+)"/g],
  terraform: [/^\s*run\s+"([^"]+)"\s*\{/gm],
};

export function nameWords(name) {
  const words = name
    .replace(/`/g, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_\-.]+/)
    .filter(Boolean);
  if (words.length > 1 && /^test$/i.test(words[0])) words.shift();
  return words;
}

const spread = (arr, n) =>
  arr.length <= n
    ? arr
    : Array.from(
        { length: n },
        (_, i) => arr[Math.floor((i * arr.length) / n)],
      );

export function detectTestFiles() {
  const byEco = new Map();
  for (const p of scanFiles().clean) {
    const eco = testFileEcosystem(p);
    if (!eco) continue;
    if (!byEco.has(eco)) byEco.set(eco, []);
    byEco.get(eco).push(p);
  }
  const ecos = [...byEco.keys()];
  const perEco = (n) =>
    ecos
      .flatMap((e) =>
        spread(byEco.get(e), Math.max(1, Math.ceil(n / ecos.length))).map(
          (p) => [e, p],
        ),
      )
      .slice(0, n);

  const names = [];
  let wordTotal = 0;
  let nameTotal = 0;
  const toRead = perEco(30);
  for (const [eco, file] of toRead) {
    const text = readSafe(file);
    if (!text) continue;
    for (const re of TEST_NAME_RES[eco] ?? []) {
      re.lastIndex = 0;
      for (const m of text.matchAll(re)) {
        const name = [...m]
          .slice(1)
          .reverse()
          .find((g) => g !== undefined && !/^['"`]$/.test(g));
        if (!name) continue;
        wordTotal += nameWords(name).length;
        nameTotal++;
        if (names.length < 50) names.push({ file, name });
      }
    }
  }

  return {
    total: [...byEco.values()].reduce((a, l) => a + l.length, 0),
    by_ecosystem: Object.fromEntries(ecos.map((e) => [e, byEco.get(e).length])),
    sample_paths: perEco(10).map(([, p]) => p),
    files_read: toRead.length,
    names,
    name_count: nameTotal,
    avg_name_words: nameTotal
      ? Math.round((wordTotal / nameTotal) * 10) / 10
      : null,
  };
}

export function buildInventory() {
  const projects = detectProjects();
  const { all_dirs, ...projectsOut } = projects;
  return {
    ecosystems: detectEcosystems(),
    task_runners: detectTaskRunners(),
    linter_configs: detectLinterConfigs(all_dirs),
    harness_files: detectHarnessFiles(),
    projects: projectsOut,
  };
}
