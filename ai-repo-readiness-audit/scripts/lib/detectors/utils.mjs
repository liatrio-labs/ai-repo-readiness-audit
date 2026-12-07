import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { currentContext } from "../runtime/context.mjs";
import {
  parseRemoteUses,
  REMOTE_LIMITS,
  sameRepoWorkflow,
} from "./remote-workflows.mjs";
import {
  detectProjects,
  detectTaskRunners,
  taskRunnersIn,
} from "./inventory.mjs";

export const toPosix = (p) => (sep === "/" ? p : p.split(sep).join("/"));
// A repo path as a git pathspec that matches only that path: no glob
// characters or `:(magic)` from the file name.
export const literal = (p) => `:(literal)${p}`;

export function detectGit() {
  try {
    const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    return { status: "ok", root: toPosix(root) };
  } catch (err) {
    if (
      err &&
      (err.code === "ENOENT" || /not found|ENOENT/i.test(err.message ?? ""))
    ) {
      return { status: "no-git" };
    }
    const stderr = (err && err.stderr ? err.stderr.toString() : "").trim();
    return {
      status: "not-a-repo",
      detail: stderr || (err?.message ?? "unknown error"),
    };
  }
}

export function getRepoIdentity() {
  try {
    const remote = execFileSync("git", ["remote", "get-url", "origin"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return parseRemoteUrl(remote);
  } catch {
    /* ignore */
  }
  return null;
}

export function getHeadCommit() {
  try {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return sha || null;
  } catch {
    return null;
  }
}

export function getEngineCommit(scriptPath) {
  if (!scriptPath) return null;
  try {
    const dir = resolve(scriptPath, "..");
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return sha || null;
  } catch {
    return null;
  }
}

function remoteHostPath(remote) {
  const url = remote.match(
    /^[a-z][\w+.-]*:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.*)$/i,
  );
  if (url) return { host: url[1].toLowerCase(), path: url[2] };
  const scp = remote.match(/^(?:[^@/]+@)?([^/:]+):(?!\/)(.*)$/);
  if (scp) return { host: scp[1].toLowerCase(), path: scp[2] };
  return null;
}

function decodeRemotePathPart(p) {
  try {
    return decodeURIComponent(p);
  } catch {
    return p;
  }
}

function remotePathParts(path) {
  return path
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .split("/")
    .filter(Boolean)
    .map(decodeRemotePathPart);
}

// Azure DevOps: dev.azure.com/<org>/<project>/_git/<repo>,
// <org>.visualstudio.com/[DefaultCollection/]<project>/_git/<repo>,
// ssh.dev.azure.com:v3/<org>/<project>/<repo>, vs-ssh.visualstudio.com:v3/...
function parseAzureSshRemote(host, parts) {
  if (parts.length !== 4 || parts[0] !== "v3") return null;
  const [, org, project, repo] = parts;
  const web =
    host === "ssh.dev.azure.com"
      ? "dev.azure.com"
      : `${org.toLowerCase()}.visualstudio.com`;
  return { host: web, owner: org, project, repo };
}

function parseAzureHttpsRemote(host, parts) {
  const gitIdx = parts.indexOf("_git");
  if (gitIdx < 1 || gitIdx !== parts.length - 2) return null;
  const repo = parts[gitIdx + 1];
  if (host === "dev.azure.com") {
    if (gitIdx !== 2) return null;
    return { host, owner: parts[0], project: parts[1], repo };
  }
  const org = host.slice(0, -".visualstudio.com".length);
  return { host, owner: org, project: parts[gitIdx - 1], repo };
}

// GitHub, GitLab (nested groups), Bitbucket Cloud, and self-hosted
// equivalents. Bitbucket Server HTTPS remotes carry an `scm/` prefix.
function parseGenericRemote(host, parts) {
  if (parts[0] === "scm" && parts.length === 3) parts.shift();
  if (host === "ssh.github.com") host = "github.com";
  if (parts.length < 2) return null;
  return {
    host,
    owner: parts.slice(0, -1).join("/"),
    repo: parts[parts.length - 1],
  };
}

export function parseRemoteUrl(remote) {
  if (!remote) return null;
  const matched = remoteHostPath(remote);
  if (!matched) return null;
  const { host, path } = matched;
  const parts = remotePathParts(path);
  if (host === "ssh.dev.azure.com" || host === "vs-ssh.visualstudio.com")
    return parseAzureSshRemote(host, parts);
  if (host === "dev.azure.com" || host.endsWith(".visualstudio.com"))
    return parseAzureHttpsRemote(host, parts);
  return parseGenericRemote(host, parts);
}

export const ARM_OUTPUT_RE =
  /^docs\/ai-native-(?:audit[^/]*\.(?:json|html|md)|remediation\.md)$/i;
export const isArmOutput = (p) => ARM_OUTPUT_RE.test(p);

export const WORK_DIR = ".ai-readiness";

export function ignoreTrackedPaths(paths) {
  const c = currentContext();
  for (const p of paths) c.ignoredTracked.add(p);
  c.trackedCache = undefined;
  c.invTrackedSet = undefined;
  c.invScan = undefined;
  c.ciTrackedSet = undefined;
  c.agentsTrackedSet = undefined;
}
export const isTracked = (p) => trackedFiles().includes(p);

export function trackedFiles() {
  const c = currentContext();
  if (c.trackedCache) return c.trackedCache;
  try {
    const out = execFileSync("git", ["ls-files", "-z"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 1024 * 1024 * 1024,
    });
    c.trackedCache = out
      .split("\0")
      .filter(Boolean)
      .map(toPosix)
      .filter((p) => !c.ignoredTracked.has(p) && !p.startsWith(`${WORK_DIR}/`));
  } catch {
    c.trackedCache = [];
  }
  return c.trackedCache;
}

export function lineCount(rel) {
  if (!insideRepo(rel)) return null;
  try {
    const buf = readFileSync(rel, "utf8");
    if (buf.length === 0) return 0;
    return buf.split(/\r?\n/).length - (buf.endsWith("\n") ? 1 : 0);
  } catch {
    return null;
  }
}

export function insideRepo(rel) {
  try {
    const cwd = process.cwd();
    const realRoot = currentContext().realRoot;
    if (!realRoot.has(cwd)) realRoot.set(cwd, realpathSync(cwd));
    const real = relative(realRoot.get(cwd), realpathSync(rel));
    return real.split(/[\\/]/)[0] !== ".." && !isAbsolute(real);
  } catch {
    return false;
  }
}

// A repo file's text, or null when it can't be read or resolves outside the
// repo. A leading UTF-8 BOM (Windows editors, PowerShell 5 `Out-File utf8`)
// is dropped, so every reader sees the same text with or without one.
export function readSafe(rel) {
  if (!insideRepo(rel)) return null;
  try {
    return readFileSync(rel, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return null;
  }
}

export function isFile(rel) {
  try {
    return statSync(rel).isFile();
  } catch {
    return false;
  }
}

export function isDir(rel) {
  try {
    return statSync(rel).isDirectory();
  } catch {
    return false;
  }
}

export function listDir(rel, opts) {
  if (!insideRepo(rel)) return [];
  const entries = readdirSync(rel, opts);
  if (resolve(rel) !== resolve(".")) return entries;
  return entries.filter(
    (e) => (typeof e === "string" ? e : e.name) !== WORK_DIR,
  );
}

export function walk(rel, maxDepth, depth = 0, out = []) {
  if (depth > maxDepth) return out;
  let entries;
  try {
    entries = listDir(rel, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith(".") && e.name !== ".github") continue;
    if (e.name === "node_modules" || e.name === "vendor") continue;
    const child = join(rel, e.name);
    if (e.isDirectory()) walk(child, maxDepth, depth + 1, out);
    else if (e.isFile()) out.push(toPosix(child));
  }
  return out;
}

export function findByName(dir, expected) {
  try {
    const lower = expected.toLowerCase();
    const match = listDir(dir).find((n) => n.toLowerCase() === lower);
    return match ? { name: match, exact_match: match === expected } : null;
  } catch {
    return null;
  }
}

export function findByRegex(dir, re) {
  try {
    return listDir(dir).find((n) => re.test(n)) || null;
  } catch {
    return null;
  }
}

export function loadPackageJson() {
  const c = currentContext();
  if (c.pkgJsonCache !== undefined) return c.pkgJsonCache;
  if (!isFile("package.json")) {
    c.pkgJsonCache = null;
    return null;
  }
  try {
    c.pkgJsonCache = JSON.parse(readSafe("package.json") ?? "{}");
  } catch {
    c.pkgJsonCache = null;
  }
  return c.pkgJsonCache;
}

const RUNNER_ARGS = "((?:[ \\t]+[^\\s;&|)`\"']+)+)";
const TASK_REF_PATTERNS = [
  [
    "npm",
    /\b(npm|yarn|pnpm|bun)(\s+run(?:-script)?)?\s+([a-zA-Z][\w:.-]*)/g,
    "pm",
  ],
  [
    "make",
    new RegExp(
      `(?:(?<![\\w./-])g?make|\\$\\(MAKE\\)|\\$\\{MAKE\\})${RUNNER_ARGS}`,
      "g",
    ),
    "multi",
  ],
  ["just", new RegExp(`(?<![\\w./-])just${RUNNER_ARGS}`, "g"), "multi"],
  ["task", new RegExp(`(?<![\\w./-])(?:go-)?task${RUNNER_ARGS}`, "g"), "multi"],
  [
    "mise",
    new RegExp(`(?<![\\w./-])mise[ \\t]+(?:run|r)${RUNNER_ARGS}`, "g"),
    "multi",
  ],
  ["poe", new RegExp(`(?<![\\w./-])poe${RUNNER_ARGS}`, "g"), "first"],
  ["tox", /(?<![\w./-])tox\b([^\n;&|]*)/g, "tox"],
  ["cargo", /(?<![\w./-])cargo[ \t]+([\w-]+)/g, "single"],
  [
    "composer",
    /(?<![\w./-])composer(?:[ \t]+(?:run-script|run))?[ \t]+([\w:.-]+)/g,
    "single",
  ],
  ["deno", /(?<![\w./-])deno[ \t]+task[ \t]+([\w:.-]+)/g, "single"],
  ["hatch", /(?<![\w./-])hatch[ \t]+run[ \t]+([\w:.-]+)/g, "single"],
];

// Package-manager commands that run a package.json script without `run`
// (or npm's long form, `run-script`). npm runs only its lifecycle shortcuts;
// yarn, pnpm and bun run any name that isn't one of their own commands
// (common ones listed; `bun test` and `bun build` are bun's own test runner
// and bundler).
const NPM_SCRIPT_CMDS = {
  test: "test",
  t: "test",
  tst: "test",
  start: "start",
  stop: "stop",
  restart: "restart",
  // Install, then run the test script.
  cit: "test",
  "install-ci-test": "test",
  it: "test",
  "install-test": "test",
};
const PM_BUILTINS = {
  yarn: new Set([
    "add",
    "audit",
    "bin",
    "cache",
    "config",
    "create",
    "dlx",
    "exec",
    "global",
    "info",
    "init",
    "install",
    "link",
    "outdated",
    "pack",
    "publish",
    "remove",
    "unlink",
    "up",
    "upgrade",
    "version",
    "why",
    "workspace",
    "workspaces",
  ]),
  pnpm: new Set([
    "add",
    "audit",
    "ci",
    "create",
    "deploy",
    "dlx",
    "exec",
    "i",
    "init",
    "install",
    "link",
    "list",
    "ls",
    "outdated",
    "pack",
    "publish",
    "rebuild",
    "remove",
    "rm",
    "store",
    "unlink",
    "up",
    "update",
    "why",
  ]),
  bun: new Set([
    "add",
    "audit",
    "build",
    "ci",
    "create",
    "exec",
    "i",
    "init",
    "install",
    "link",
    "outdated",
    "pack",
    "pm",
    "publish",
    "remove",
    "rm",
    "test",
    "unlink",
    "update",
    "upgrade",
    "x",
  ]),
};

function pmScript(tool, run, name) {
  if (run) return name;
  if (tool === "npm") return NPM_SCRIPT_CMDS[name] ?? null;
  return PM_BUILTINS[tool].has(name) ? null : name;
}

function runnerTargets(args, mode) {
  const out = [];
  for (const tok of args.trim().split(/\s+/)) {
    if (tok.startsWith("-")) {
      if (
        /^-(C|f)$|^--(directory|file|makefile|justfile|taskfile|dir)\b/.test(
          tok,
        )
      )
        return [];
      continue;
    }
    if (tok.includes("=")) continue;
    if (!/^[\w][\w:./-]*$/.test(tok)) break;
    out.push(tok);
    if (mode === "first") break;
  }
  return out;
}

function findTaskRefs(text) {
  const refs = [];
  for (const [runner, re, mode] of TASK_REF_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (mode === "single") refs.push([runner, m[1]]);
      else if (mode === "pm") {
        const name = pmScript(m[1], m[2], m[3]);
        if (name) refs.push([runner, name]);
      } else if (mode === "tox") {
        const envs = m[1].match(/(?:^|\s)-e[ \t=]*([\w,.-]+)/);
        if (envs) for (const e of envs[1].split(",")) refs.push([runner, e]);
        else refs.push([runner, "testenv"]);
      } else for (const t of runnerTargets(m[1], mode)) refs.push([runner, t]);
    }
  }
  return refs;
}

function taskIndex(dir = ".") {
  const cached = currentContext().taskIndex;
  if (cached.has(dir)) return cached.get(dir);
  const index = new Map();
  const runners =
    dir === "."
      ? detectTaskRunners().filter(
          (r) => !r.file.includes("/") || r.file.startsWith(".cargo/"),
        )
      : taskRunnersIn(dir);
  for (const r of runners) {
    const key = r.runner === "pyproject-scripts" ? null : r.runner;
    if (!key) continue;
    const entry = index.get(key) ?? { targets: {}, deps: {} };
    Object.assign(entry.targets, r.targets);
    Object.assign(entry.deps, r.deps ?? {});
    index.set(key, entry);
  }
  const projectJson = dir === "." ? "project.json" : `${dir}/project.json`;
  if (isFile(projectJson)) {
    try {
      const targets = JSON.parse(readSafe(projectJson) ?? "{}").targets ?? {};
      const nx = Object.fromEntries(
        Object.entries(targets)
          .map(([t, v]) => [
            t,
            String(v?.options?.command ?? v?.executor ?? ""),
          ])
          .filter(([, c]) => c),
      );
      if (Object.keys(nx).length) index.set("nx", { targets: nx, deps: {} });
    } catch {
      /* ignore */
    }
  }
  cached.set(dir, index);
  return index;
}

function subDir(base, d) {
  if (/[$~`]/.test(d) || d.startsWith("/")) return null;
  const p = posix.normalize(posix.join(base, d.replace(/^["']|["']$/g, "")));
  if (p === ".." || p.startsWith("../")) return null;
  return p === "." || isDir(p) ? p : null;
}

const DIR_SWITCHES = [
  [
    /(?<![\w-])(?:cd|pushd)[ \t]+([^\s;&|]+)[ \t]*(?:&&|;)[ \t]*([^\n]*)/g,
    (m) => [m[1], m[2]],
  ],
  [
    /\b(npm|yarn|pnpm|bun)[ \t]+(?:--prefix|--cwd|--dir|-C)(?:=|[ \t]+)([^\s;&|]+)([^\n;&|]*)/g,
    (m) => [m[2], `${m[1]}${m[3]}`],
  ],
  [
    /(?<![\w./-])g?make[ \t]+(?:-C[ \t]*|--directory(?:=|[ \t]+))([^\s;&|]+)([^\n;&|]*)/g,
    (m) => [m[1], `make${m[2]}`],
  ],
];

const NX_MANY_RE = /(?<![\w./-])nx[ \t]+(?:run-many|affected)\b([^\n;&|]*)/g;
const NX_RUN_RE = /(?<![\w./-])nx[ \t]+run[ \t]+([\w@./-]+):([\w-]+)/g;
const TURBO_RE = /(?<![\w./-])turbo[ \t]+([^\n;&|]*)/g;
const TURBO_VALUE_FLAGS = new Set([
  "--filter",
  "-F",
  "--concurrency",
  "--cache-dir",
  "--log-order",
  "--output-logs",
  "--graph",
  "--env-mode",
  "--cache",
  "--ui",
  "--cwd",
]);
const TURBO_BUILTINS = new Set([
  "prune",
  "login",
  "logout",
  "link",
  "unlink",
  "gen",
  "generate",
  "daemon",
  "ls",
  "query",
  "info",
  "watch",
  "telemetry",
  "scan",
  "bin",
  "boundaries",
  "devtools",
  "docs",
]);
const FANOUT_PACKAGES = 20;

function workspaceDirs() {
  const projects = detectProjects();
  const c = currentContext();
  if (c.fanout?.projects === projects) return c.fanout.dirs;
  const members = new Set(
    projects.list.filter((p) => p.workspace_member).map((p) => p.dir),
  );
  const js = projects.all_dirs.filter(
    (d) =>
      d !== "." && (isFile(`${d}/package.json`) || isFile(`${d}/project.json`)),
  );
  const dirs = [
    ...js.filter((d) => members.has(d)),
    ...js.filter((d) => !members.has(d)),
  ].slice(0, FANOUT_PACKAGES);
  c.fanout = { projects, dirs };
  return dirs;
}
function nxTargets(args) {
  const m = args.match(/(?:^|\s)(?:-t|--targets?)(?:=|\s+)([\w:,-]+)/);
  return m ? m[1].split(",").filter(Boolean) : [];
}
function turboTasks(args) {
  const out = [];
  let run = false;
  const toks = args.trim().split(/\s+/);
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i];
    if (!tok) continue;
    if (tok === "--") break;
    if (tok.startsWith("-")) {
      if (TURBO_VALUE_FLAGS.has(tok)) i++;
      continue;
    }
    if (!run && !out.length && tok === "run") {
      run = true;
      continue;
    }
    if (!run && !out.length && TURBO_BUILTINS.has(tok)) return [];
    if (/^[\w:#-]+$/.test(tok)) out.push(tok.split("#").pop());
  }
  return out;
}
function projectDir(name) {
  return (
    workspaceDirs().find((d) => {
      if (posix.basename(d) === name) return true;
      for (const f of ["package.json", "project.json"]) {
        try {
          if (JSON.parse(readSafe(`${d}/${f}`) ?? "{}").name === name)
            return true;
        } catch {
          /* ignore */
        }
      }
      return false;
    }) ?? null
  );
}

function dirTaskRefs(text, dir) {
  const refs = [];
  let rest = text;
  for (const [re, parts] of DIR_SWITCHES) {
    rest = rest.replace(re, (...args) => {
      const [sub, cmd] = parts(args);
      if (/[$~`]/.test(sub) || /^["']?\//.test(sub)) return args[0];
      const d = subDir(dir, sub);
      if (d) refs.push(...dirTaskRefs(cmd, d));
      return " ";
    });
  }
  const fanOut = (targets, dirs) => {
    for (const d of dirs)
      for (const t of targets) refs.push(["npm", t, d], ["nx", t, d]);
  };
  for (const m of rest.matchAll(NX_MANY_RE))
    fanOut(nxTargets(m[1]), workspaceDirs());
  for (const m of rest.matchAll(NX_RUN_RE)) {
    const d = projectDir(m[1]);
    if (d) fanOut([m[2]], [d]);
  }
  for (const m of rest.matchAll(TURBO_RE))
    fanOut(turboTasks(m[1]), workspaceDirs());
  for (const [runner, name] of findTaskRefs(rest))
    refs.push([runner, name, dir]);
  return refs;
}

export const taskRefsAt = (text, dir = ".") => dirTaskRefs(text, dir);

function taskRefLabel(runner, name, dir) {
  const base =
    runner === "npm" ? `npm script ${name}` : `${runner} target ${name}`;
  return dir === "." ? base : `${base} in ${dir}`;
}

function appendExpandedTaskBody(expanded, label, body) {
  for (const line of body.split("\n"))
    expanded += `\n# expanded ${label}: ${line}`;
  return expanded;
}

function processTaskRef(queue, seen, next, expanded) {
  const [runner, name, dir] = queue.shift();
  const key = `${dir}\0${runner}:${name}`;
  if (seen.has(key)) return expanded;
  seen.add(key);
  const idx = taskIndex(dir).get(runner);
  if (!idx || typeof idx.targets[name] !== "string") return expanded;
  const body = idx.targets[name];
  expanded = appendExpandedTaskBody(
    expanded,
    taskRefLabel(runner, name, dir),
    body,
  );
  next.push([body, dir]);
  for (const dep of idx.deps[name] ?? []) queue.push([runner, dep, dir]);
  return expanded;
}

function withLintStaged(expanded) {
  const pkg = loadPackageJson();
  if (
    /lint-staged/i.test(expanded) &&
    pkg &&
    typeof pkg === "object" &&
    pkg["lint-staged"]
  ) {
    expanded += "\n# lint-staged: " + JSON.stringify(pkg["lint-staged"]);
  }
  return expanded;
}

export function expandTaskRefs(text) {
  if (!text) return text;
  const seen = new Set();
  let expanded = text;
  let frontier = [[text, "."]];
  for (let depth = 0; depth < 3 && frontier.length; depth++) {
    const next = [];
    const queue = frontier.flatMap(([t, d]) => dirTaskRefs(t, d));
    while (queue.length) expanded = processTaskRef(queue, seen, next, expanded);
    frontier = next;
  }
  return withLintStaged(expanded);
}

const GH_USES_RE = /^\s*(?:-\s*)?uses:\s*["']?(\.\/[^\s"'@#]+)/gm;
const GH_ANY_USES_RE = /^\s*(?:-\s*)?uses:\s*["']?([^\s"'#]+)/gm;
const AZ_TEMPLATE_RE = /^\s*(?:-\s*)?template:\s*["']?([^\s"'#]+)/gm;
const GL_LOCAL_RE = /^\s*(?:-\s*)?local:\s*["']?([^\s"'#]+)/gm;
const GL_INCLUDE_RE = /^include:\s*["']?([^\s"'#{[]+)["']?\s*$/gm;

function ciIncludeRefs(path, text, provider) {
  const dir = posix.dirname(path);
  const refs = [];
  if (provider === "github-actions")
    for (const m of text.matchAll(GH_USES_RE)) {
      const p = m[1].replace(/\/$/, "");
      refs.push(
        ...(/\.ya?ml$/i.test(p)
          ? [p]
          : [`${p}/action.yml`, `${p}/action.yaml`]),
      );
    }
  if (provider === "azure-pipelines")
    for (const m of text.matchAll(AZ_TEMPLATE_RE)) {
      const [file, repo] = m[1].split("@");
      if ((repo && repo !== "self") || file.includes("$")) continue;
      refs.push(file.startsWith("/") ? file : posix.join(dir, file));
    }
  if (provider === "gitlab-ci")
    for (const re of [GL_LOCAL_RE, GL_INCLUDE_RE]) {
      for (const m of text.matchAll(re))
        if (!/^\w+:\/\//.test(m[1]) && !m[1].includes("$")) refs.push(m[1]);
    }
  return refs;
}

const liveLines = (text) =>
  text.split(/\r?\n/).filter((l) => !/^\s*(#|\/\/|$)/.test(l));

const indentWidth = (l) => l.length - l.trimStart().length;
const cleanYamlScalar = (v) =>
  v
    .replace(/\s+#.*$/, "")
    .trim()
    .replace(/^(["'])(.*)\1$/, "$2");
const usableWorkflowDir = (d) =>
  d && d !== "." && !/\$\{\{|^\/|\s/.test(d) ? d.replace(/\/+$/, "") : null;

function consumeBlockScalarLine(walk, line, i) {
  if (walk.blockIndent === null) return false;
  if (!line.trim() || indentWidth(line) > walk.blockIndent) {
    if (walk.step?.blockRun) walk.step.runLines.push(i);
    return true;
  }
  walk.blockIndent = null;
  if (walk.step) walk.step.blockRun = false;
  return false;
}

function popSiblingItems(stack, itemIndent) {
  // A list may sit at its key's own indent (`steps:` then `- run:`), so
  // only a sibling item at this indent is popped, not the parent key.
  while (
    stack.length &&
    (stack.at(-1).indent > itemIndent ||
      (stack.at(-1).indent === itemIndent && stack.at(-1).key === "[]"))
  )
    stack.pop();
  stack.push({ indent: itemIndent, key: "[]" });
}

function enterKey(stack, m) {
  const itemIndent = m[1].length;
  const keyIndent = itemIndent + (m[2]?.length ?? 0);
  if (m[2]) popSiblingItems(stack, itemIndent);
  while (stack.length && stack.at(-1).indent >= keyIndent) stack.pop();
  const path = stack.map((e) => e.key);
  stack.push({ indent: keyIndent, key: m[3] });
  return { path, keyIndent };
}

function recordStepKey(walk, { m, path, block, i }) {
  const { stack } = walk;
  const [key, value = ""] = [m[3], m[4] ?? ""];
  const jobName = path[0] === "jobs" ? path[1] : null;
  let { step } = walk;
  if (m[2] || !step || step.job !== jobName || step.item !== stack.at(-2)) {
    step = {
      job: jobName,
      item: stack.at(-2),
      runLines: [],
      dir: undefined,
      blockRun: false,
    };
    walk.step = step;
    walk.steps.push(step);
  }
  if (key === "working-directory")
    step.dir = usableWorkflowDir(cleanYamlScalar(value));
  if (key === "run") {
    if (block) step.blockRun = true;
    else step.runLines.push(i);
  }
}

function recordKey(walk, m, i) {
  const { path, keyIndent } = enterKey(walk.stack, m);
  const [key, value = ""] = [m[3], m[4] ?? ""];
  const block = /^[|>][+-]?\d?\s*(#.*)?$/.test(value);
  if (block) walk.blockIndent = keyIndent;
  const at = path.join(".");
  if (key === "working-directory" && at === "defaults.run")
    walk.wfDir = usableWorkflowDir(cleanYamlScalar(value));
  else if (
    key === "working-directory" &&
    /^jobs\.[^.]+\.defaults\.run$/.test(at)
  )
    walk.jobDirs[path[1]] = usableWorkflowDir(cleanYamlScalar(value));
  else if (/^(?:jobs\.[^.]+|runs)\.steps\.\[\]$/.test(at))
    recordStepKey(walk, { m, path, block, i });
}

function walkWorkflowLine(walk, line, i) {
  if (consumeBlockScalarLine(walk, line, i)) return;
  if (!line.trim() || /^\s*#/.test(line)) return;
  const m = line.match(/^(\s*)(-\s+)?([\w.-]+):(?:\s+(.*))?$/);
  if (m) recordKey(walk, m, i);
}

function withWorkingDirs(text) {
  const lines = text.split(/\r?\n/);
  const walk = {
    stack: [],
    blockIndent: null,
    wfDir: null,
    jobDirs: {},
    steps: [],
    step: null,
  };
  lines.forEach((line, i) => walkWorkflowLine(walk, line, i));
  const { steps, jobDirs, wfDir } = walk;
  const clean = cleanYamlScalar;
  for (const st of steps) {
    const dir =
      st.dir !== undefined
        ? st.dir
        : st.job === null
          ? null
          : jobDirs[st.job] !== undefined
            ? jobDirs[st.job]
            : wfDir;
    if (!dir) continue;
    for (const i of st.runLines) {
      const line = lines[i];
      const single = line.match(/^(\s*(?:-\s+)?run:\s+)(.*)$/);
      if (single) lines[i] = `${single[1]}cd ${dir} && ${clean(single[2])}`;
      else if (line.trim() && !/^\s*#/.test(line))
        lines[i] = line.replace(/^(\s*)/, `$1cd ${dir} && `);
    }
  }
  return lines.join("\n");
}

const GL_KEYWORDS = new Set([
  "default",
  "include",
  "stages",
  "variables",
  "workflow",
  "image",
  "services",
  "cache",
  "before_script",
  "after_script",
  "spec",
]);
function withGitlabCd(text) {
  const lines = text.split(/\r?\n/);
  const indentOf = (l) => l.length - l.trimStart().length;
  const unquote = (v) => v.replace(/^(["'])(.*)\1$/, "$2");
  const usable = (d) =>
    d && d !== "." && !/\$|^\/|\s/.test(d)
      ? d.replace(/^\.\//, "").replace(/\/+$/, "")
      : null;
  const blocks = [];
  lines.forEach((line, i) => {
    const m = line.match(/^([^\s#-][^:]*):\s*(#.*)?$/);
    if (!m) return;
    if (blocks.length) blocks.at(-1).end = i;
    blocks.push({ name: m[1].trim(), start: i, end: lines.length });
  });
  const commands = (at, end) => {
    const out = [];
    const base = indentOf(lines[at]);
    for (let i = at + 1; i < end; i++) {
      const line = lines[i];
      if (!line.trim() || /^\s*#/.test(line)) continue;
      if (
        indentOf(line) < base ||
        (indentOf(line) === base && !/^\s*-\s/.test(line))
      )
        break;
      const m = line.match(/^(\s*-\s+)(.*)$/) ?? line.match(/^(\s*)(.*)$/);
      out.push({ i, lead: m[1], cmd: unquote(m[2].trim()) });
    }
    return out;
  };
  const keyCommands = (block, key) => {
    for (let i = block.start + 1; i < block.end; i++) {
      const m = lines[i].match(
        new RegExp(`^(\\s+${key}:\\s*)(.*?)\\s*(#.*)?$`),
      );
      if (!m) continue;
      return m[2] && !/^[|>]/.test(m[2])
        ? [{ i, lead: m[1], cmd: unquote(m[2]) }]
        : commands(i, block.end);
    }
    return null;
  };
  const cdOf = (cmds) =>
    cmds.reduce((dir, { cmd }) => {
      const m = cmd.match(/^cd\s+([^\s;&|]+)\s*(?:$|&&|;)/);
      return m ? usable(unquote(m[1])) : dir;
    }, null);
  const dflt = blocks.find((b) => b.name === "default");
  const top = blocks.find((b) => b.name === "before_script");
  const fallback = cdOf(
    (dflt && keyCommands(dflt, "before_script")) ??
      (top ? commands(top.start, top.end) : []),
  );
  const extendsOf = (job) => {
    const one = keyCommands(job, "extends") ?? [];
    return one
      .flatMap(({ cmd }) => cmd.replace(/^\[|\]$/g, "").split(","))
      .map((n) => unquote(n.trim()))
      .filter(Boolean);
  };
  const hasKey = (job, key) => keyCommands(job, key) !== null;
  const units = blocks.filter((b) => !GL_KEYWORDS.has(b.name));
  units.sort(
    (a, b) => Number(a.name.startsWith(".")) - Number(b.name.startsWith(".")),
  );
  const rewritten = new Set();
  for (const job of units) {
    const hidden = job.name.startsWith(".");
    const templates = extendsOf(job)
      .map((n) => blocks.find((b) => b.name === n))
      .filter(Boolean);
    const lastWith = (key) =>
      [...templates]
        .reverse()
        .map((b) => keyCommands(b, key))
        .find(Boolean);
    const own = keyCommands(job, "before_script") ?? lastWith("before_script");
    const noDefault =
      hidden || [job, ...templates].some((b) => hasKey(b, "inherit"));
    const dir = own ? cdOf(own) : noDefault ? null : fallback;
    for (const { i, lead, cmd } of keyCommands(job, "script") ??
      lastWith("script") ??
      []) {
      if (!cmd || rewritten.has(i)) continue;
      rewritten.add(i);
      if (dir) lines[i] = `${lead}cd ${dir} && ${cmd}`;
    }
  }
  return lines.join("\n");
}

export function configureRemoteWorkflows(reader = null) {
  const c = currentContext();
  c.remote = { reader, refs: new Map(), fetched: 0, texts: new Map() };
  c.ciText.clear();
  c.ciIncluded.clear();
  c.ciRemote.clear();
}

const GH_EXPR_USES_RE =
  /^\s*(?:-\s*)?uses:\s*["']?([^\n"'#]*\$\{\{[^\n"'#]*)/gm;
function ghRemoteRefs(text, parent) {
  const out = [];
  for (const m of text.matchAll(GH_EXPR_USES_RE)) {
    const v = m[1].trim();
    if (!v.startsWith("./"))
      out.push({ uses: v.slice(0, 200), invalid: "it uses an expression" });
  }
  for (const m of text.matchAll(GH_ANY_USES_RE)) {
    const v = m[1];
    if (v.includes("${{")) continue;
    if (v.startsWith("./")) {
      if (parent && /^\.\/\.github\/workflows\/[^/]+\.ya?ml$/i.test(v))
        out.push(
          sameRepoWorkflow(parent, v) ?? {
            uses: v.slice(0, 200),
            invalid: "its path has unexpected characters",
          },
        );
      continue;
    }
    const r = parseRemoteUses(v);
    if (r) out.push(r);
  }
  return out;
}

function remoteWorkflow(r, depth, caller) {
  const key = r.key ?? `invalid:${r.uses}`;
  const entry = currentContext().remote.refs.get(key) ?? {
    uses: r.uses,
    status: null,
    source: null,
    reason: null,
    tooDeep: false,
    callers: new Set(),
  };
  currentContext().remote.refs.set(key, entry);
  entry.callers.add(caller);
  if (entry.status === "read") return currentContext().remote.texts.get(key);
  if (entry.status && !entry.tooDeep) return null;
  const set = (status, reason, tooDeep = false) => {
    Object.assign(entry, { status, reason, tooDeep });
    return null;
  };
  if (r.invalid) return set("invalid", r.invalid);
  if (!currentContext().remote.reader)
    return set(
      "not-fetched",
      "remote workflows are read only with --online or --remote-workflows <dir>",
    );
  if (depth > REMOTE_LIMITS.depth)
    return set(
      "limit",
      `nested more than ${REMOTE_LIMITS.depth} remote calls deep`,
      true,
    );
  if (currentContext().remote.fetched >= REMOTE_LIMITS.files)
    return set(
      "limit",
      `over the ${REMOTE_LIMITS.files}-file limit for one run`,
    );
  currentContext().remote.fetched++;
  const got = currentContext().remote.reader.fetch(r);
  if (!got.ok) return set(got.status, got.reason);
  Object.assign(entry, {
    status: "read",
    source: got.source,
    reason: null,
    tooDeep: false,
  });
  currentContext().remote.texts.set(key, got.text);
  return got.text;
}

export function remoteWorkflowFacts() {
  const all = [...currentContext().remote.refs.values()].map((e) => ({
    uses: e.uses,
    status: e.status,
    source: e.source,
    reason: e.reason,
    callers: [...e.callers].sort(),
  }));
  return {
    sources: currentContext().remote.reader?.sources ?? [],
    limits: { ...REMOTE_LIMITS },
    read: all
      .filter((e) => e.status === "read")
      .map(({ uses, source, callers }) => ({ uses, source, callers })),
    unread: all
      .filter((e) => e.status !== "read")
      .map(({ uses, status, reason, callers }) => ({
        uses,
        status,
        reason,
        callers,
      })),
  };
}

function ciRewrite(provider) {
  return (text) =>
    provider === "github-actions"
      ? withWorkingDirs(text)
      : provider === "gitlab-ci"
        ? withGitlabCd(text)
        : text;
}

function usableLocalCiPath(p, seen, tracked) {
  return (
    !p.startsWith("..") &&
    !posix.isAbsolute(p) &&
    !seen.has(p) &&
    tracked.has(p)
  );
}

function expandLocalCiIncludes(
  from,
  text,
  provider,
  depth,
  seen,
  tracked,
  rewrite,
  next,
) {
  let added = "";
  for (const ref of ciIncludeRefs(from, text, provider)) {
    const p = posix.normalize(ref.replace(/^\.?\//, ""));
    if (!usableLocalCiPath(p, seen, tracked)) continue;
    seen.add(p);
    const lines = liveLines(rewrite(readSafe(p) ?? ""));
    added += lines.map((l) => `\n# expanded include ${p}: ${l}`).join("");
    next.push({ from: p, text: lines.join("\n"), remote: null, depth });
  }
  return added;
}

function expandRemoteCiIncludes(
  text,
  remote,
  depth,
  rootPath,
  seenRemote,
  rewrite,
  remoteTexts,
  next,
) {
  let added = "";
  for (const r of ghRemoteRefs(text, remote)) {
    const id = r.key ?? r.uses;
    if (seenRemote.has(id)) continue;
    seenRemote.add(id);
    const body = remoteWorkflow(r, depth + 1, rootPath);
    if (body == null) continue;
    const lines = liveLines(rewrite(body));
    added += lines
      .map((l) => `\n# expanded remote include ${r.uses}: ${l}`)
      .join("");
    remoteTexts.push({ file: r.uses, text: body });
    next.push({
      from: r.uses,
      text: lines.join("\n"),
      remote: r,
      depth: depth + 1,
    });
  }
  return added;
}

export function ciText(path, provider) {
  const key = `${provider}:${path}`;
  if (currentContext().ciText.has(key)) return currentContext().ciText.get(key);
  const c = currentContext();
  const tracked = (c.ciTrackedSet ??= new Set(trackedFiles()));
  const seen = new Set([path]);
  const seenRemote = new Set();
  const remoteTexts = [];
  const rewrite = ciRewrite(provider);
  let out = rewrite(readSafe(path) ?? "");
  let frontier = [
    { from: path, text: liveLines(out).join("\n"), remote: null, depth: 0 },
  ];
  while (frontier.length) {
    const next = [];
    for (const { from, text, remote, depth } of frontier) {
      if (!remote)
        out += expandLocalCiIncludes(
          from,
          text,
          provider,
          depth,
          seen,
          tracked,
          rewrite,
          next,
        );
      if (provider !== "github-actions") continue;
      out += expandRemoteCiIncludes(
        text,
        remote,
        depth,
        path,
        seenRemote,
        rewrite,
        remoteTexts,
        next,
      );
    }
    frontier = next;
  }
  const text = expandTaskRefs(out);
  currentContext().ciText.set(key, text);
  currentContext().ciIncluded.set(
    key,
    [...seen].filter((p) => p !== path),
  );
  currentContext().ciRemote.set(key, remoteTexts);
  return text;
}

export function ciIncludedFiles(path, provider) {
  ciText(path, provider);
  return currentContext().ciIncluded.get(`${provider}:${path}`);
}

export function ciIncludedTexts(path, provider) {
  ciText(path, provider);
  const key = `${provider}:${path}`;
  return [
    ...currentContext()
      .ciIncluded.get(key)
      .map((file) => ({ file, text: readSafe(file) ?? "" })),
    ...currentContext().ciRemote.get(key),
  ];
}
