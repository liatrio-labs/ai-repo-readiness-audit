import {
  EXAMPLE_DIR_RE,
  FIXTURE,
  VENDORED,
  detectTestFiles,
  underAny,
} from "./inventory.mjs";
import { parseJsonc } from "./mcp.mjs";
import { agentDocFiles, scanLines } from "./ci-access.mjs";
import { execFileSync } from "node:child_process";
import { dirname, relative, resolve } from "node:path";
import { mergePaths } from "../config.mjs";
import {
  ciIncludedFiles,
  ciText,
  expandTaskRefs,
  isDir,
  remoteWorkflowFacts,
  isFile,
  isTracked,
  lineCount,
  listDir,
  literal,
  readSafe,
  toPosix,
  trackedFiles as allTrackedFiles,
  walk,
} from "./utils.mjs";

export const TOOL_PATTERNS = {
  lint: [
    "eslint",
    "ruff check",
    "ruff",
    "flake8",
    "pylint",
    "golangci-lint",
    "revive",
    "rubocop",
    "clippy",
    "stylelint",
    "biome lint",
    "biome check",
    "oxlint",
    "swiftlint",
    "checkstyle",
    "ktlint",
    "detekt",
    "shellcheck",
    "hadolint",
    "markdownlint",
    "yamllint",
    "pmd",
    "go vet",
    "staticcheck",
    "tflint",
    "credo",
    "clang-tidy",
    "cppcheck",
    "actionlint",
  ],
  format: [
    "prettier",
    "biome format",
    "biome check",
    "black",
    "ruff format",
    "ruff-format",
    "gofmt",
    "goimports",
    "rustfmt",
    "cargo fmt",
    "dotnet format",
    "dotnet-format",
    "swift-format",
    "ktfmt",
    "shfmt",
    "dprint",
    "autopep8",
    "isort",
    "buildifier",
    "oxfmt",
    "clang-format",
    "terraform fmt",
    "zig fmt",
    "mix format",
    "csharpier",
    "ng-dev format",
    // pre-commit-terraform's hook IDs, which run `terraform fmt` and `terragrunt hclfmt`.
    "terraform_fmt",
    "terragrunt_fmt",
  ],
  typecheck: [
    "mypy",
    "pyright",
    "pyre",
    "pyrefly",
    "tsc",
    "typecheck",
    "typechecking",
    "type-check",
    "type check",
    "type checking",
    "pytype",
    "sorbet",
    "flow check",
    "tsgo",
    "svelte-check",
    "phpstan",
    "psalm",
  ],
  test: [
    "pytest",
    "jest",
    "vitest",
    "mocha",
    "jasmine",
    "ava",
    "npx tap",
    "node --test",
    "go test",
    "cargo test",
    "dotnet test",
    "mix test",
    "rspec",
    "gradle test",
    "gradlew test",
    "mvn test",
    "mvnw test",
    "mvn verify",
    "mvnw verify",
    "npm test",
    "yarn test",
    "pnpm test",
    "bun test",
    "phpunit",
    "rake test",
    "lein test",
    "ctest",
    "swift test",
    "rye test",
    "nox",
    "tox",
  ],
};

export function compilePatterns(table) {
  const out = {};
  for (const [cat, patterns] of Object.entries(table)) {
    out[cat] = patterns.map((name) => {
      const body = name
        .split(/ +/)
        .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("[ \\t]+");
      const pre = /^\w/.test(name) ? "(?<!\\w)" : "";
      const post = /\w$/.test(name) ? "(?!\\w|\\.\\w)" : "";
      return { name, re: new RegExp(pre + body + post, "gi") };
    });
  }
  return out;
}

// Lines appended by `expandTaskRefs` are comments by design
// (`# expanded ...`, `# lint-staged: ...`) and are kept.
export function stripCommentLines(text) {
  return text
    .split(/\r?\n/)
    .filter(
      (l) =>
        !/^\s*(?:#|\/\/)/.test(l) || /^#\s*(?:expanded\b|lint-staged:)/.test(l),
    )
    .join("\n");
}

export function matchPatterns(text, compiled) {
  const out = Object.fromEntries(Object.keys(compiled).map((c) => [c, []]));
  if (!text) return out;
  const body = stripCommentLines(text);
  const hitsByName = new Map();
  const hitsByStart = new Map();
  let maxLen = 0;
  for (const [cat, entries] of Object.entries(compiled)) {
    for (const { name, re } of entries) {
      for (const m of body.matchAll(re)) {
        const h = { cat, start: m.index, len: m[0].length };
        const key = cat + "\0" + name;
        if (!hitsByName.has(key)) hitsByName.set(key, []);
        hitsByName.get(key).push(h);
        if (!hitsByStart.has(h.start)) hitsByStart.set(h.start, []);
        hitsByStart.get(h.start).push(h);
        maxLen = Math.max(maxLen, h.len);
      }
    }
  }
  const covered = (h) => {
    for (let s = h.start; s >= 0 && s > h.start - maxLen; s--) {
      for (const o of hitsByStart.get(s) ?? []) {
        if (
          o.cat !== h.cat &&
          o.start + o.len >= h.start + h.len &&
          o.len > h.len
        )
          return true;
      }
    }
    return false;
  };
  for (const [cat, entries] of Object.entries(compiled)) {
    for (const { name } of entries) {
      if ((hitsByName.get(cat + "\0" + name) ?? []).some((h) => !covered(h)))
        out[cat].push(name);
    }
  }
  return out;
}

const COMPILED_TOOL_PATTERNS = compilePatterns(TOOL_PATTERNS);

const TASK_NAME_CATEGORIES = {
  lint: /^(lint|eslint|stylelint|clippy)$/,
  format: /^(fmt|format|prettier)$/,
  typecheck: /^(typecheck|tsc|types|check-types|type-check)$/,
  test: /^(test|tests)$/,
};
const TASK_NAME_SKIP = /^(lint-staged|pre-commit|precommit|husky|lefthook)$/;
// Token-shaped middle (`[^\s;&|]+`) so the outer `*` cannot backtrack through
// overlapping flag alternatives (CodeQL js/polynomial-redos on the old form).
const PM_TASK_RE =
  /(?<![\w./-])(npm|yarn|pnpm|bun)((?:[ \t]+[^\s;&|]+)*)(?:[ \t]+run)?[ \t]+([a-z][\w:.-]*)/g;
const RUNNER_TASK_RE =
  /(?<![\w./-])(make|just|task|turbo(?:[ \t]+run)?|moon[ \t]+run)((?:[ \t]+[\w:./-]+)+)/g;
const NX_TARGETS_RE =
  /(?<![\w./-])nx[ \t]+(?:run-many|affected)\b[^\n]*?(?:-t|--targets?)(?:[ \t]+|=)(\S+)/g;
const NX_RUN_RE =
  /(?<![\w./-])nx[ \t]+(?:run[ \t]+[\w@/.-]+:([\w-]+)|([\w-]+)[ \t]+[\w@/.-]+)/g;

function taskCategories(name) {
  const whole = name.toLowerCase();
  if (TASK_NAME_SKIP.test(whole)) return [];
  const segs = whole.split(/[:_-]/);
  return Object.entries(TASK_NAME_CATEGORIES)
    .filter(([, re]) => re.test(whole) || segs.some((s) => re.test(s)))
    .map(([cat]) => cat);
}

function resolveVar(token, text) {
  const m = token.match(/^\$\{\{\s*env\.(\w+)\s*\}\}$|^\$\{?(\w+)\}?$/);
  if (!m) return token;
  const name = m[1] ?? m[2];
  const def = text.match(
    new RegExp(`^[ \\t-]*${name}[ \\t]*[:=][ \\t]*["']?([^"'\\s#]+)`, "m"),
  );
  return def ? def[1] : "";
}

export function classifyTaskNames(text) {
  const out = { lint: [], format: [], typecheck: [], test: [] };
  if (!text) return out;
  const body = stripCommentLines(text);
  const add = (runner, name) => {
    for (const cat of taskCategories(name)) {
      const label = `${runner} ${name}`;
      if (!out[cat].includes(label)) out[cat].push(label);
    }
  };
  for (const m of body.matchAll(PM_TASK_RE)) add(m[1], m[3]);
  for (const m of body.matchAll(RUNNER_TASK_RE)) {
    const runner = m[1].split(/[ \t]/)[0];
    for (const tok of m[2].trim().split(/[ \t]+/)) {
      if (tok.startsWith("-") || tok.includes("=")) continue;
      add(runner, tok);
    }
  }
  for (const m of body.matchAll(NX_TARGETS_RE)) {
    for (const t of resolveVar(m[1].replace(/^["']|["']$/g, ""), body).split(
      ",",
    ))
      if (t) add("nx", t.trim());
  }
  for (const m of body.matchAll(NX_RUN_RE)) add("nx", m[1] ?? m[2]);
  return out;
}

export function classifyTools(text) {
  const tools = matchPatterns(text, COMPILED_TOOL_PATTERNS);
  const tasks = classifyTaskNames(text);
  for (const cat of Object.keys(tools))
    if (tools[cat].length === 0) tools[cat] = tasks[cat];
  return tools;
}

export const COMPILE_PATTERNS = {
  go: ["go build", "go vet", "go test"],
  rust: ["cargo check", "cargo build", "cargo test", "cargo clippy", "clippy"],
  jvm: ["mvn", "mvnw", "gradle", "gradlew"],
  dotnet: ["dotnet build", "dotnet test"],
  swift: ["swift build", "swift test", "xcodebuild"],
  cpp: ["cmake --build"],
  zig: ["zig build"],
};
const COMPILED_COMPILE_PATTERNS = compilePatterns(COMPILE_PATTERNS);

export function classifyCompile(text) {
  return Object.fromEntries(
    Object.entries(matchPatterns(text, COMPILED_COMPILE_PATTERNS)).filter(
      ([, v]) => v.length,
    ),
  );
}

const LINT_STAGED_FILES = [
  ".lintstagedrc",
  ".lintstagedrc.json",
  ".lintstagedrc.yaml",
  ".lintstagedrc.yml",
  ".lintstagedrc.mjs",
  ".lintstagedrc.cjs",
  ".lintstagedrc.js",
  "lint-staged.config.js",
  "lint-staged.config.mjs",
  "lint-staged.config.cjs",
  "lint-staged.config.ts",
];

export function expandHookText(text) {
  const expanded = expandTaskRefs(text);
  if (!/lint-staged/i.test(expanded ?? "")) return expanded;
  const cfg = LINT_STAGED_FILES.find(isFile);
  return cfg ? `${expanded}\n${readSafe(cfg) ?? ""}` : expanded;
}

export function mergeTools(...results) {
  const merged = { lint: [], format: [], typecheck: [], test: [] };
  for (const r of results) {
    if (!r) continue;
    for (const cat of Object.keys(merged)) {
      for (const t of r[cat] || []) {
        if (!merged[cat].includes(t)) merged[cat].push(t);
      }
    }
  }
  return merged;
}

export const GIT_HOOK_DIRS = [
  ".githooks",
  ".git-hooks",
  "githooks",
  "scripts/git-hooks",
  ".hooks",
  "tools/hooks",
];
export const GIT_HOOK_NAMES = [
  "pre-commit",
  "pre-push",
  "commit-msg",
  "prepare-commit-msg",
];

const HOOKS_PATH_TASK_FILES = [
  "Makefile",
  "makefile",
  "GNUmakefile",
  "justfile",
  "Justfile",
  ".justfile",
  "Taskfile.yml",
  "Taskfile.yaml",
  "mise.toml",
  ".mise.toml",
];
const HOOKS_PATH_SCRIPT_DIRS = [
  ".",
  "scripts",
  "script",
  "bin",
  "tools",
  "hack",
];
const SETUP_SCRIPT_RE = /(?:setup|bootstrap|install|hooks?)/i;

const normHooksPath = (p) =>
  p
    .replace(/^["']|["']$/g, "")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "");

export function hooksPathValues(text) {
  const out = [];
  for (const m of (text ?? "").matchAll(
    /core\.hooksPath["']?[ \t]*[= ][ \t]*(["']?[^\s"';&|)]+["']?)/gi,
  )) {
    out.push(normHooksPath(m[1]));
  }
  return out;
}

function trackedFiles(paths) {
  if (paths.length === 0) return [];
  try {
    const out = execFileSync(
      "git",
      ["ls-files", "-z", "--", ...paths.map(literal)],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    const tracked = new Set(out.split("\0").filter(Boolean));
    return paths.filter((p) => tracked.has(p));
  } catch {
    return paths.filter(isFile);
  }
}

function packageJsonHooksPathWiring(dir) {
  const pkg = readSafe("package.json");
  if (pkg && hooksPathValues(pkg).includes(dir))
    return [{ kind: "package.json", path: "package.json" }];
  return [];
}

function taskRunnerHooksPathWiring(dir) {
  const wiring = [];
  for (const p of HOOKS_PATH_TASK_FILES) {
    if (isFile(p) && hooksPathValues(readSafe(p)).includes(dir))
      wiring.push({ kind: "task-runner", path: p });
  }
  return wiring;
}

function collectHooksPathScriptCandidates(dir) {
  const scriptCandidates = [];
  for (const d of [...HOOKS_PATH_SCRIPT_DIRS, dir]) {
    let names;
    try {
      names = listDir(d);
    } catch {
      continue;
    }
    for (const name of names) {
      if (d !== dir && !SETUP_SCRIPT_RE.test(name)) continue;
      scriptCandidates.push(d === "." ? name : `${d}/${name}`);
    }
  }
  return scriptCandidates;
}

function setupScriptHooksPathWiring(dir) {
  const wiring = [];
  for (const p of collectHooksPathScriptCandidates(dir)) {
    if (isFile(p) && hooksPathValues(readSafe(p)).includes(dir))
      wiring.push({ kind: "setup-script", path: toPosix(p) });
  }
  return wiring;
}

function gitConfigHooksPathWiring(dir) {
  try {
    const configured = execFileSync(
      "git",
      ["config", "--get", "core.hooksPath"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    if (!configured) return [];
    const rel = toPosix(relative(process.cwd(), resolve(configured)));
    if (normHooksPath(rel) === dir) return [{ kind: "git-config", path: null }];
    return [];
  } catch {
    return [];
  }
}

function hooksPathWiring(dir) {
  return [
    ...packageJsonHooksPathWiring(dir),
    ...taskRunnerHooksPathWiring(dir),
    ...setupScriptHooksPathWiring(dir),
    ...gitConfigHooksPathWiring(dir),
  ];
}

const PUSH_HOOK_RE = /^pre-push$/;

export function splitLefthook(text) {
  const out = { commit: "", push: "" };
  let push = false;
  for (const line of (text ?? "").split(/\r?\n/)) {
    const top = line.match(/^([\w-]+)\s*:/);
    if (top) push = PUSH_HOOK_RE.test(top[1]);
    out[push ? "push" : "commit"] += line + "\n";
  }
  return out;
}

export function splitPreCommitConfig(text) {
  const stagesOf = (block, key) => {
    const m = block.match(
      new RegExp(
        `^\\s*${key}\\s*:\\s*(\\[[^\\]]*\\]|\\n(?:\\s*-\\s*[\\w-]+\\s*\\n?)+)`,
        "m",
      ),
    );
    return m ? (m[1].match(/[\w-]+/g) ?? []) : null;
  };
  const pushOnly = (stages) =>
    stages != null &&
    stages.length > 0 &&
    stages.every((st) => /^(pre-)?push$/.test(st));
  const blocks = (text ?? "").split(/^(?=\s*-\s+id\s*:)/m);
  const defaultPush = pushOnly(stagesOf(blocks[0] ?? "", "default_stages"));
  const out = { commit: blocks[0] ?? "", push: "" };
  for (const b of blocks.slice(1)) {
    const own = stagesOf(b, "stages");
    out[(own ? pushOnly(own) : defaultPush) ? "push" : "commit"] += b;
  }
  return out;
}

export function splitHookFiles(paths) {
  const out = { commit: "", push: "" };
  for (const p of paths)
    out[
      PUSH_HOOK_RE.test(p.slice(p.lastIndexOf("/") + 1)) ? "push" : "commit"
    ] += "\n" + (readSafe(p) ?? "");
  return out;
}

function classifyHook({ commit, push = "" }, expand = true) {
  const ex = (t) => (expand ? expandHookText(t) : t);
  const commitBody = ex(commit);
  const tools = classifyTools(push ? ex(`${commit}\n${push}`) : commitBody);
  const commitTools = push ? classifyTools(commitBody) : tools;
  return {
    tools,
    compile: classifyCompile(commitBody),
    compile_pre_push: push ? classifyCompile(ex(push)) : {},
    pre_push_only: Object.fromEntries(
      Object.entries(tools).map(([c, names]) => [
        c,
        names.filter((n) => !commitTools[c].includes(n)),
      ]),
    ),
  };
}

function mergeCompile(results) {
  const out = {};
  for (const r of results)
    for (const [eco, names] of Object.entries(r ?? {}))
      out[eco] = [...new Set([...(out[eco] ?? []), ...names])];
  return out;
}

function mergePushOnly(frameworks) {
  const out = {};
  for (const cat of ["lint", "format", "typecheck", "test"]) {
    const commit = new Set(
      frameworks.flatMap((f) =>
        f.tools[cat].filter((t) => !f.pre_push_only[cat].includes(t)),
      ),
    );
    out[cat] = [
      ...new Set(frameworks.flatMap((f) => f.pre_push_only[cat])),
    ].filter((t) => !commit.has(t));
  }
  return out;
}

export function gitHookDirs(entry) {
  const configured = (entry?.paths ?? []).map((p) =>
    isDir(p) ? p : toPosix(dirname(p)),
  );
  const dirs = mergePaths(
    GIT_HOOK_DIRS,
    entry && { ...entry, paths: configured },
  );
  return dirs.map((dir) => ({
    dir,
    source: configured.includes(dir) ? "config" : "built-in",
  }));
}

function configFileFrameworks(paths, name, splitFn) {
  const frameworks = [];
  for (const p of paths) {
    if (!isFile(p)) continue;
    const content = readSafe(p) ?? "";
    frameworks.push({
      name,
      config_path: toPosix(p),
      raw_excerpt_length: content.length,
      ...classifyHook(splitFn(content)),
    });
  }
  return frameworks;
}

function huskyFrameworks() {
  if (!isDir(".husky")) return [];
  let files = [];
  try {
    files = listDir(".husky")
      .filter((name) => !name.startsWith("_"))
      .map((name) => `.husky/${name}`)
      .filter(isFile);
  } catch {
    /* ignore */
  }
  const split = splitHookFiles(files);
  return [
    {
      name: "husky",
      config_path: ".husky/",
      raw_excerpt_length: split.commit.length + split.push.length,
      ...classifyHook(split),
    },
  ];
}

const PACKAGE_JSON_HOOK_KEYS = [
  ["simple-git-hooks", "simple-git-hooks"],
  ["lint-staged", "lint-staged"],
  ["husky", "husky (package.json)"],
  ["pre-commit", "pre-commit (npm)"],
];

function packageJsonFrameworks() {
  if (!isFile("package.json")) return [];
  try {
    const pkg = JSON.parse(readSafe("package.json") ?? "");
    const scripts = JSON.stringify(pkg.scripts || {});
    return PACKAGE_JSON_HOOK_KEYS.filter(([key]) => pkg[key]).map(
      ([key, tool]) => {
        const body = JSON.stringify(pkg[key]);
        return {
          name: tool,
          config_path: "package.json",
          raw_excerpt_length: body.length,
          ...classifyHook({ commit: body + "\n" + scripts }, false),
        };
      },
    );
  } catch {
    return [];
  }
}

function gitHooksDirFrameworks(hooks) {
  const frameworks = [];
  const unwiredHookDirs = [];
  for (const { dir, source } of gitHookDirs(hooks)) {
    if (!isDir(dir)) continue;
    const at = dir === "." ? "" : `${dir}/`;
    const hookFiles = trackedFiles(GIT_HOOK_NAMES.map((n) => `${at}${n}`));
    if (hookFiles.length === 0) continue;
    const wiredBy = hooksPathWiring(dir);
    const provenance = source === "config" ? { source } : {};
    if (wiredBy.length === 0) {
      unwiredHookDirs.push({
        path: at || "./",
        hook_files: hookFiles,
        ...provenance,
      });
      continue;
    }
    const split = splitHookFiles(hookFiles);
    frameworks.push({
      name: "git-hooks-dir",
      config_path: at || "./",
      raw_excerpt_length: split.commit.length + split.push.length,
      ...classifyHook(split),
      hook_files: hookFiles,
      wired_by: wiredBy,
      ...provenance,
    });
  }

  return { frameworks, unwiredHookDirs };
}

export function detectPreCommit({ hooks } = {}) {
  const asCommit = (content) => ({ commit: content });
  const gitHooksDir = gitHooksDirFrameworks(hooks);
  const frameworks = [
    ...configFileFrameworks(
      [".pre-commit-config.yaml", ".pre-commit-config.yml"],
      "pre-commit",
      splitPreCommitConfig,
    ),
    ...configFileFrameworks(
      [
        "lefthook.yml",
        "lefthook.yaml",
        ".lefthook.yml",
        ".lefthook.yaml",
        ".config/lefthook.yml",
        ".config/lefthook.yaml",
      ],
      "lefthook",
      splitLefthook,
    ),
    ...huskyFrameworks(),
    ...packageJsonFrameworks(),
    ...configFileFrameworks(
      ["captainhook.json", ".captainhook.json"],
      "captainhook",
      asCommit,
    ),
    ...configFileFrameworks([".overcommit.yml"], "overcommit", asCommit),
    ...gitHooksDir.frameworks,
  ];
  const unwiredHookDirs = gitHooksDir.unwiredHookDirs;

  return {
    detected: frameworks.length > 0,
    frameworks,
    tools: mergeTools(...frameworks.map((f) => f.tools)),
    compile: mergeCompile(frameworks.map((f) => f.compile)),
    compile_pre_push: mergeCompile(frameworks.map((f) => f.compile_pre_push)),
    pre_push_only: mergePushOnly(frameworks),
    unwired_hook_dirs: unwiredHookDirs,
  };
}

export function readHookFiles(paths) {
  return paths.map((p) => readSafe(p) ?? "").join("\n");
}

export const CANONICAL_CI_PATHS = [
  [".gitlab-ci.yml", "gitlab-ci"],
  [".circleci/config.yml", "circleci"],
  [".circleci/config.yaml", "circleci"],
  ["azure-pipelines.yml", "azure-pipelines"],
  ["azure-pipelines.yaml", "azure-pipelines"],
  ["Jenkinsfile", "jenkins"],
  ["bitbucket-pipelines.yml", "bitbucket-pipelines"],
  [".drone.yml", "drone"],
  [".woodpecker.yml", "woodpecker"],
  [".woodpecker.yaml", "woodpecker"],
];

export const CI_FILENAME_PATTERNS = [
  { re: /^Jenkinsfile($|[._-])/i, provider: "jenkins" },
  { re: /^azure[-_]?pipelines?.*\.ya?ml$/i, provider: "azure-pipelines" },
];

export const CI_HINT_DIRS = [
  "ci",
  "pipelines",
  "build/pipelines",
  "eng/pipelines",
  "eng/common/pipelines",
  ".azure-pipelines",
  ".azuredevops",
  "tekton",
  ".tekton",
  ".buildkite",
  ".woodpecker",
];

function hasAzurePipelineMarkers(content) {
  return (
    /^trigger\s*:/m.test(content) ||
    /^pr\s*:/m.test(content) ||
    /^stages\s*:/m.test(content) ||
    /^extends\s*:/m.test(content)
  );
}

function hasAzurePipelineSubstance(content) {
  return (
    /\bsteps\s*:/.test(content) ||
    /\bjobs\s*:/.test(content) ||
    /\btemplate\s*:/.test(content)
  );
}

function matchAzurePipelines(content) {
  if (/^pool\s*:/m.test(content) && /(vmImage|vmName)\s*:/.test(content))
    return true;
  const hasOn = /^(?:on|"on"|'on'|true)\s*:/m.test(content);
  const hasRunsOn = /\bruns-on\s*:/.test(content);
  if (!hasOn && !hasRunsOn) {
    if (hasAzurePipelineMarkers(content) && hasAzurePipelineSubstance(content))
      return true;
  }
  return false;
}

export function sniffCiYaml(content) {
  if (!content) return null;
  if (/^apiVersion:\s*tekton\.dev/m.test(content)) return "tekton";
  if (/^apiVersion:\s*argoproj\.io/m.test(content)) return "argo-workflows";
  if (
    /^(?:on|"on"|'on'|true)\s*:/m.test(content) &&
    /\bruns-on\s*:/.test(content)
  )
    return "github-actions";
  if (matchAzurePipelines(content)) return "azure-pipelines";
  return null;
}

const PER_PACKAGE_CI_RE = /(?:^|\/)(?:ci|[^/]+-pipelines?)\.ya?ml$/i;
const ANY_PATH_PROVIDERS = {
  "azure-pipelines": /^(?:trigger|pr|schedules|pool|extends)\s*:/m,
  "argo-workflows":
    /^kind:\s*["']?(?:Workflow|WorkflowTemplate|ClusterWorkflowTemplate|CronWorkflow)["']?\s*$/m,
  tekton: /./,
};
export const PER_PACKAGE_CI_LIMIT = 200;

export function discoverNonCanonicalCi(canonicalPaths) {
  const canonical = new Set(canonicalPaths.map(toPosix));
  const seen = new Set(canonical);
  const out = [];

  const recordHit = (path, provider, discovery) => {
    const posix = toPosix(path);
    if (seen.has(posix)) return;
    if (!isFile(posix)) return;
    seen.add(posix);
    out.push({
      provider,
      path: posix,
      line_count: lineCount(posix),
      tools: classifyTools(ciText(posix, provider)),
      discovery,
    });
  };

  try {
    for (const name of listDir(".")) {
      for (const fp of CI_FILENAME_PATTERNS) {
        if (fp.re.test(name)) recordHit(name, fp.provider, "filename-pattern");
      }
    }
  } catch {
    /* ignore */
  }

  for (const dir of CI_HINT_DIRS) {
    if (!isDir(dir)) continue;
    const paths = walk(dir, 4);
    for (const p of paths) {
      const name = p.split("/").pop();
      const fp = CI_FILENAME_PATTERNS.find((fp) => fp.re.test(name));
      if (fp) {
        recordHit(p, fp.provider, "filename-pattern");
        continue;
      }
      if (!/\.ya?ml$/i.test(name)) continue;
      const content = readSafe(p) ?? "";
      const sniffed = sniffCiYaml(content);
      if (sniffed) recordHit(p, sniffed, "content-sniff");
    }
  }

  const candidates = allTrackedFiles().filter(
    (p) =>
      PER_PACKAGE_CI_RE.test(p) &&
      !seen.has(p) &&
      !EXAMPLE_DIR_RE.test(p) &&
      !underAny(p, FIXTURE) &&
      !underAny(p, VENDORED),
  );
  for (const p of candidates.slice(0, PER_PACKAGE_CI_LIMIT)) {
    const content = readSafe(p) ?? "";
    const sniffed = sniffCiYaml(content);
    if (ANY_PATH_PROVIDERS[sniffed]?.test(content))
      recordHit(p, sniffed, "content-sniff");
  }

  return out;
}

export function configuredCiProvider(path, content = "") {
  if (/^\.github\/workflows\/[^/]+\.ya?ml$/i.test(path))
    return "github-actions";
  const name = path.split("/").pop();
  const byName =
    CANONICAL_CI_PATHS.find(
      ([p]) => !p.includes("/") && p.toLowerCase() === name.toLowerCase(),
    )?.[1] ?? CI_FILENAME_PATTERNS.find((fp) => fp.re.test(name))?.provider;
  if (byName) return byName;
  const sniffed = sniffCiYaml(content);
  if (sniffed) return sniffed;
  if (
    /^\s+script\s*:/m.test(content) &&
    /^(?:stages|include|default|workflow)\s*:|^\s+(?:stage|image)\s*:/m.test(
      content,
    )
  )
    return "gitlab-ci";
  if (/^\s*pipeline\s*\{/m.test(content)) return "jenkins";
  return "unknown";
}

function configuredCiFiles(paths) {
  const out = [];
  for (const p of paths) {
    if (isFile(p)) out.push(toPosix(p));
    else if (isDir(p)) {
      for (const f of walk(p, 4)) {
        const name = f.split("/").pop();
        if (
          /\.ya?ml$/i.test(name) ||
          CI_FILENAME_PATTERNS.some((fp) => fp.re.test(name))
        )
          out.push(f);
      }
    }
  }
  return [...new Set(out)];
}

function ciWorkflowEntry(path, provider, discovery) {
  return {
    provider,
    path: toPosix(path),
    line_count: lineCount(path),
    tools: classifyTools(ciText(toPosix(path), provider)),
    discovery,
  };
}

function collectCanonicalGithubWorkflows() {
  const workflows = [];
  const ghDir = ".github/workflows";
  if (!isDir(ghDir)) return workflows;
  try {
    for (const name of listDir(ghDir)) {
      if (!/\.(ya?ml)$/i.test(name)) continue;
      const file = `${ghDir}/${name}`;
      if (isFile(file))
        workflows.push(ciWorkflowEntry(file, "github-actions", "canonical"));
    }
  } catch {
    /* ignore */
  }
  return workflows;
}

function collectCanonicalOtherProviders() {
  const otherProviders = [];
  for (const [path, provider] of CANONICAL_CI_PATHS) {
    if (isFile(path))
      otherProviders.push(ciWorkflowEntry(path, provider, "canonical"));
  }
  return otherProviders;
}

function appendDiscoveredCi(workflows, otherProviders) {
  const canonicalPaths = [
    ...workflows.map((w) => w.path),
    ...otherProviders.map((w) => w.path),
  ];
  const discovered = discoverNonCanonicalCi(canonicalPaths);
  const included = new Set(
    [...workflows, ...otherProviders, ...discovered].flatMap((w) =>
      ciIncludedFiles(w.path, w.provider),
    ),
  );
  otherProviders.push(...discovered.filter((w) => !included.has(w.path)));
}

function isGithubActionsWorkflowPath(path, provider) {
  return (
    provider === "github-actions" && /^\.github\/workflows\/[^/]+$/.test(path)
  );
}

function appendConfiguredCiFiles(workflows, otherProviders, paths) {
  const seen = new Set([...workflows, ...otherProviders].map((w) => w.path));
  for (const path of configuredCiFiles(paths)) {
    if (seen.has(path)) continue;
    const provider = configuredCiProvider(path, readSafe(path) ?? "");
    const bucket = isGithubActionsWorkflowPath(path, provider)
      ? workflows
      : otherProviders;
    bucket.push(ciWorkflowEntry(path, provider, "config"));
  }
}

function ciDiscoveryCounts(all) {
  return {
    canonical: all.filter((w) => w.discovery === "canonical").length,
    filename_pattern: all.filter((w) => w.discovery === "filename-pattern")
      .length,
    content_sniff: all.filter((w) => w.discovery === "content-sniff").length,
    config: all.filter((w) => w.discovery === "config").length,
  };
}

export function detectCiWorkflows({ ci } = {}) {
  const workflows = [];
  const otherProviders = [];

  if (!ci?.replace) {
    workflows.push(...collectCanonicalGithubWorkflows());
    otherProviders.push(...collectCanonicalOtherProviders());
    appendDiscoveredCi(workflows, otherProviders);
  }

  appendConfiguredCiFiles(workflows, otherProviders, ci?.paths ?? []);

  const all = [...workflows, ...otherProviders];
  return {
    detected: all.length > 0,
    github_actions_workflow_count: workflows.length,
    workflows,
    other_provider_files: otherProviders,
    tools: mergeTools(...all.map((w) => w.tools)),
    discovery_counts: ciDiscoveryCounts(all),
    remote_workflows: remoteWorkflowFacts(),
  };
}

const EDIT_TOOL_RE =
  /\b(Edit|Write|MultiEdit|NotebookEdit|write_file|replace|edit_file|edit)\b/i;
const SHELL_TOOL_RE = /\b(Bash|run_shell_command|shell)\b/i;
const GIT_COMMIT_RE = /git\s+commit|pre-?commit/i;
const anyTool = (m) => m === "" || m === "*" || m === ".*";

const HOOK_SOURCES = [
  ...[".claude/settings.json", ".claude/settings.local.json"].map((path) => ({
    harness: "claude-code",
    path,
    key: "hooks",
    kind: (ev, m, cmd) => {
      if (ev === "PostToolUse" && (anyTool(m) || EDIT_TOOL_RE.test(m)))
        return "edit";
      if (
        ev === "PreToolUse" &&
        (anyTool(m) || SHELL_TOOL_RE.test(m)) &&
        GIT_COMMIT_RE.test(`${m}\n${cmd}`)
      )
        return "pre_commit";
      if (ev === "Stop" || ev === "SubagentStop") return "end_of_turn";
      return "other";
    },
  })),
  {
    harness: "cursor",
    path: ".cursor/hooks.json",
    key: "hooks",
    kind: (ev, m, cmd) => {
      if (/^after(Tab)?FileEdit$/.test(ev)) return "edit";
      if (ev === "beforeShellExecution" && GIT_COMMIT_RE.test(`${m}\n${cmd}`))
        return "pre_commit";
      if (ev === "stop") return "end_of_turn";
      return "other";
    },
  },
  {
    harness: "gemini",
    path: ".gemini/settings.json",
    key: "hooks",
    kind: (ev, m, cmd) => {
      if (ev === "AfterTool" && (anyTool(m) || EDIT_TOOL_RE.test(m)))
        return "edit";
      if (
        ev === "BeforeTool" &&
        (anyTool(m) || SHELL_TOOL_RE.test(m)) &&
        GIT_COMMIT_RE.test(`${m}\n${cmd}`)
      )
        return "pre_commit";
      if (ev === "AfterAgent") return "end_of_turn";
      return "other";
    },
  },
  // Windsurf (Devin Desktop) Cascade hooks: `.devin/hooks.json` at the
  // workspace root, else the legacy `.windsurf/hooks.json` when the new file
  // is absent or defines no hooks. Entries are `{ command }`, no matcher.
  // https://docs.devin.ai/desktop/cascade/hooks
  ...[".devin/hooks.json", ".windsurf/hooks.json"].map((path, i) => ({
    harness: "windsurf",
    path,
    key: "hooks",
    legacy: i === 1,
    kind: (ev, m, cmd) => {
      if (ev === "post_write_code") return "edit";
      if (ev === "pre_run_command" && GIT_COMMIT_RE.test(cmd))
        return "pre_commit";
      if (
        ev === "post_cascade_response" ||
        ev === "post_cascade_response_with_transcript"
      )
        return "end_of_turn";
      return "other";
    },
  })),
];

function hookCommandText(cmd) {
  let text = cmd;
  for (const m of cmd.matchAll(
    /(?:\$\{?\w*PROJECT_DIR\}?"?\/)?((?:\.?[\w-]+\/)+[\w.-]+)/g,
  )) {
    if (isFile(m[1])) text += "\n" + (readSafe(m[1]) ?? "").slice(0, 65536);
  }
  return text;
}

function hookEntries(events) {
  const out = [];
  for (const [event, list] of Object.entries(events)) {
    for (const e of Array.isArray(list) ? list : [list]) {
      if (!e || typeof e !== "object") continue;
      const nested = Array.isArray(e.hooks) ? e.hooks : [];
      const commands = [e.command, ...nested.map((h) => h?.command)].filter(
        (c) => typeof c === "string",
      );
      out.push({
        event,
        matcher: typeof e.matcher === "string" ? e.matcher : "",
        commands,
      });
    }
  }
  return out;
}

// aider: `lint-cmd` runs after each edit (auto-lint defaults on); `test-cmd`
// does when `auto-test: true`.
function aiderHooks() {
  const path = [".aider.conf.yml", ".aider.conf.yaml"].find(isTracked);
  if (!path) return [];
  const text = readSafe(path) ?? "";
  const val = (k) =>
    text.match(new RegExp(`^${k}\\s*:\\s*(.*)$`, "m"))?.[1]?.trim() ?? null;
  const out = [];
  if (val("lint-cmd") && val("auto-lint") !== "false")
    out.push({
      harness: "aider",
      path,
      event: "lint-cmd",
      matcher: "",
      kind: "edit",
    });
  if (val("test-cmd") && val("auto-test") === "true")
    out.push({
      harness: "aider",
      path,
      event: "test-cmd",
      matcher: "",
      kind: "edit",
    });
  return out;
}

export function detectAgentHooks() {
  const files = [];
  const hooks = [];
  for (const src of HOOK_SOURCES) {
    if (!isTracked(src.path)) continue;
    const parsed = parseJsonc(readSafe(src.path) ?? "");
    const events =
      parsed && parsed[src.key] && typeof parsed[src.key] === "object"
        ? parsed[src.key]
        : {};
    if (src.legacy && hooks.some((h) => h.harness === src.harness)) continue;
    let hookCount = 0;
    for (const { event, matcher, commands } of hookEntries(events)) {
      hookCount++;
      const kind = src.kind(
        event,
        matcher,
        commands.map(hookCommandText).join("\n"),
      );
      hooks.push({
        harness: src.harness,
        path: src.path,
        event,
        matcher,
        kind,
      });
    }
    if (src.harness === "claude-code") {
      files.push({
        path: src.path,
        exists: true,
        parse_ok: parsed !== null,
        has_hooks: Object.keys(events).length > 0,
        hook_events: Object.keys(events),
        hook_count: hookCount,
      });
    }
  }
  hooks.push(...aiderHooks());
  const byHarness = {};
  for (const h of hooks) {
    const e = (byHarness[h.harness] ??= { paths: [], kinds: [] });
    if (!e.paths.includes(h.path)) e.paths.push(h.path);
    if (!e.kinds.includes(h.kind)) e.kinds.push(h.kind);
  }
  return {
    detected: files.some((f) => f.has_hooks),
    files,
    hooks,
    by_harness: byHarness,
  };
}

const TEST_DIR_NAMES = ["tests", "test", "__tests__", "spec", "specs"];
const E2E_DIR_NAMES = [
  "e2e",
  "cypress",
  "playwright",
  "integration",
  "integration-tests",
  "tests/e2e",
  "tests/integration",
  "test/e2e",
  "test/integration",
];
const SMOKE_DIR_NAMES = [
  "smoke",
  "tests/smoke",
  "test/smoke",
  "smoke-tests",
  "smoketest",
  "smoketests",
];

function listDirents(path) {
  try {
    return listDir(path, { withFileTypes: true });
  } catch {
    return [];
  }
}

function isScannableTopDir(entry) {
  return (
    entry.isDirectory() &&
    !entry.name.startsWith(".") &&
    entry.name !== "node_modules" &&
    entry.name !== "vendor"
  );
}

function collectTopLevelTestDirs() {
  const testDirs = [];
  const e2eDirs = [];
  const smokeDirs = [];
  for (const e of listDirents(".")) {
    if (!isScannableTopDir(e)) continue;
    const lower = e.name.toLowerCase();
    const path = toPosix(e.name);
    if (TEST_DIR_NAMES.includes(lower)) testDirs.push(path);
    if (E2E_DIR_NAMES.includes(lower)) e2eDirs.push(path);
    if (SMOKE_DIR_NAMES.includes(lower)) smokeDirs.push(path);
  }
  return { testDirs, e2eDirs, smokeDirs };
}

function collectNestedE2eSmokeDirs(testDirs) {
  const e2eDirs = [];
  const smokeDirs = [];
  for (const td of testDirs) {
    for (const e of listDirents(td)) {
      if (!e.isDirectory()) continue;
      const lower = e.name.toLowerCase();
      const full = toPosix(`${td}/${e.name}`);
      if (E2E_DIR_NAMES.includes(lower) || lower === "e2e") e2eDirs.push(full);
      if (SMOKE_DIR_NAMES.includes(lower) || lower === "smoke")
        smokeDirs.push(full);
    }
  }
  return { e2eDirs, smokeDirs };
}

export function detectTests() {
  const top = collectTopLevelTestDirs();
  const nested = collectNestedE2eSmokeDirs(top.testDirs);
  return {
    test_directories: [...new Set(top.testDirs)],
    e2e_directories: [...new Set([...top.e2eDirs, ...nested.e2eDirs])],
    smoke_directories: [...new Set([...top.smokeDirs, ...nested.smokeDirs])],
    files: detectTestFiles(),
  };
}

const PLAYWRIGHT_RE = /^playwright(\.[\w-]+)?\.config\.[cm]?[jt]s$/;
const CYPRESS_RE = /^cypress(\.config\.[cm]?[jt]s|\.json)$/;
const DOCKERFILE_RE =
  /^(Dockerfile|Containerfile)(\.[\w.-]+)?$|\.(Dockerfile|Containerfile)$/;
const COMPOSE_RE = /^(docker-)?compose(\.[\w-]+)?\.ya?ml$/;
const SMOKE_FILE_RE = /smoke/i;
const SMOKE_CODE_RE =
  /\.(m?[jt]sx?|cjs|py|go|rs|java|kt|scala|cs|fs|rb|php|exs?|swift|c|cc|cpp|zig|sh|bash|bats|ps1)$/i;
const CI_PROBE_RE =
  /^(?!\s*#).*(?:\b(?:wait-on|start-server-and-test|wait-for-it|dockerize[ \t]+-wait)\b|\b(?:curl|wget)\b.*\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0)\b)/;
const SMOKE_LIMITS = { configs: 10, dockerfiles: 20, compose: 10, sample: 5 };

function matchingLines(text, re) {
  const out = [];
  (text ?? "").split(/\r?\n/).forEach((l, i) => {
    if (re.test(l)) out.push(i + 1);
  });
  return out;
}

export const DOC_RUN_PATTERNS = {
  smoke: /`[^`]*smoke[^`]*`|smoke[- ]?test.*`[^`]+`/i,
  run: /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:start|dev|serve|preview)\b|\bzig\s+build\s+run\b|\bcargo\s+run\b|\bgo\s+run\b|\bdocker[ -]compose\s+up\b|\bmake\s+(?:run|serve|start|dev)\b|spring-boot:run|\bbootRun\b|\bdotnet\s+run\b|\bflask\s+run\b|\buvicorn\s|\brails\s+s(?:erver)?\b|\bphx\.server\b|\bnode\s+dist\//,
};

function collectSmokeTrackedFiles() {
  const playwright = [];
  const cypress = [];
  const dockerfiles = [];
  const compose = [];
  const smokeFiles = [];
  for (const p of allTrackedFiles()) {
    const name = p.slice(p.lastIndexOf("/") + 1);
    if (PLAYWRIGHT_RE.test(name)) playwright.push(p);
    else if (CYPRESS_RE.test(name)) cypress.push(p);
    else if (DOCKERFILE_RE.test(name)) dockerfiles.push(p);
    else if (COMPOSE_RE.test(name)) compose.push(p);
    if (SMOKE_FILE_RE.test(name) && SMOKE_CODE_RE.test(name))
      smokeFiles.push(p);
  }
  return { playwright, cypress, dockerfiles, compose, smokeFiles };
}

function collectSmokeHealthchecks(dockerfiles, compose) {
  const healthchecks = [];
  for (const p of dockerfiles.slice(0, SMOKE_LIMITS.dockerfiles)) {
    for (const n of matchingLines(readSafe(p), /^\s*HEALTHCHECK\s+(?!NONE)/i))
      healthchecks.push(`${p}:${n}`);
  }
  for (const p of compose.slice(0, SMOKE_LIMITS.compose)) {
    for (const n of matchingLines(readSafe(p), /^\s+healthcheck\s*:/))
      healthchecks.push(`${p}:${n}`);
  }
  return healthchecks;
}

function collectSmokeCiProbes(ci) {
  const ciProbes = [];
  for (const w of [...ci.workflows, ...ci.other_provider_files]) {
    for (const n of matchingLines(readSafe(w.path), CI_PROBE_RE))
      ciProbes.push(`${w.path}:${n}`);
  }
  return ciProbes;
}

function playwrightConfigEntries(playwright) {
  return playwright.slice(0, SMOKE_LIMITS.configs).map((path) => ({
    path,
    web_server: /\bwebServer\s*:/.test(readSafe(path) ?? ""),
  }));
}

function smokeDocCommands(agentsName, paths) {
  const hits = scanLines(
    agentDocFiles(agentsName, { devOnly: true, paths }),
    { smoke: DOC_RUN_PATTERNS.smoke },
    3,
  );
  const at = (h) => ({ file: h.file, line: h.line, text: h.text });
  return { smoke: hits.smoke.map(at) };
}

export function detectSmokeSignals(ci, agentsName = null, paths = {}) {
  const { playwright, cypress, dockerfiles, compose, smokeFiles } =
    collectSmokeTrackedFiles();
  const healthchecks = collectSmokeHealthchecks(dockerfiles, compose);
  const ciProbes = collectSmokeCiProbes(ci);
  return {
    playwright_configs: playwrightConfigEntries(playwright),
    cypress_configs: cypress.slice(0, SMOKE_LIMITS.configs),
    healthchecks: healthchecks.slice(0, SMOKE_LIMITS.sample),
    smoke_test_files: {
      count: smokeFiles.length,
      sample: smokeFiles.slice(0, SMOKE_LIMITS.sample),
    },
    ci_probes: ciProbes.slice(0, SMOKE_LIMITS.sample),
    doc_commands: smokeDocCommands(agentsName, paths),
  };
}

export function buildGuardrails(agentsName = null, { paths = {} } = {}) {
  const preCommit = detectPreCommit({ hooks: paths.hooks });
  const ci = detectCiWorkflows({ ci: paths.ci });
  const agentHooks = detectAgentHooks();
  const tests = {
    ...detectTests(),
    smoke_signals: detectSmokeSignals(ci, agentsName, paths),
  };

  const coverage = {};
  for (const cat of ["lint", "format", "typecheck", "test"]) {
    coverage[cat] = {
      pre_commit: (preCommit.tools[cat] || []).length > 0,
      ci: (ci.tools[cat] || []).length > 0,
    };
  }

  return {
    pre_commit: preCommit,
    ci_workflows: ci,
    agent_hooks: agentHooks,
    tests,
    coverage,
  };
}
