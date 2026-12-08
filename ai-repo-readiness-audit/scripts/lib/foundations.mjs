import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ciIncludedFiles,
  ciText,
  expandTaskRefs,
  findByRegex,
  isFile,
  readSafe,
  trackedFiles,
} from "./detectors/utils.mjs";
import {
  extractCommands,
  requiredTargets,
  targetIndex,
} from "./detectors/docs.mjs";
import {
  SHELL_LANG_RE,
  codeBlocks,
  outsideCodeBlocks,
} from "./detectors/markdown.mjs";
import { isEngineCopy } from "./detectors/not-source.mjs";
import { LOGIN_TOOLS } from "./detectors/logins.mjs";
import { consumerLines, ownInstallRe } from "./detectors/own-package.mjs";
import { detectCiWorkflows } from "./detectors/guardrails.mjs";
import { blankComments } from "./detectors/comments.mjs";
import { restrictedNetwork } from "./detectors/network.mjs";
import {
  INSTALL_RE,
  SETUP_SCRIPT_RE,
  detectBootstrap,
} from "./detectors/bootstrap.mjs";

const LIMITS = { sample: 10, files: 4000, bytes: 300_000, docs: 60 };

const base = (p) => p.slice(p.lastIndexOf("/") + 1);
const dirOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ".");
const inDir = (dir, name) => (dir === "." ? name : `${dir}/${name}`);
function ancestors(dir) {
  const out = [dir];
  while (dir !== ".") out.push((dir = dirOf(dir)));
  return out;
}
const lineOf = (lines, needle) =>
  lines.findIndex((l) => l.includes(needle)) + 1;
const lineAt = (text, index) => text.slice(0, index).split("\n").length;

const SKIP_DIR_RE =
  /(^|\/)(node_modules|vendor|third_party|bower_components|dist|build|testdata|fixtures?|__fixtures__|__mocks__|examples?)\//;
const TEST_PATH_RE =
  /(^|\/)(tests?|__tests__|specs?|e2e|[\w-]*-tests|cypress|playwright)\/|\.(test|spec)\.\w+$|_test\.go$|(^|\/)test_[^/]*\.py$|_spec\.rb$|(^|\/)(playwright|cypress|vitest|jest)\.config\.\w+$/;

const readmePath = () => {
  const p = findByRegex(".", /^readme(\.[a-z]+)?$/i);
  return p && isFile(p) ? p : null;
};

function frontDocs(facts) {
  const dev = facts.doc_classification?.development_candidates ?? [];
  return [...new Set([readmePath(), ...dev].filter(Boolean))].slice(0, 10);
}
const withAgentsMd = (facts) => [
  ...frontDocs(facts),
  ...(facts.briefing?.file ? [facts.briefing.file] : []),
];

const HOW_HEADING_RE =
  /\b(?:install(?:ation|ing)?|usage|using|run(?:ning)?|getting[- ]started|quick[- ]?start|set[- ]?up|build(?:ing)?|develop(?:ment|ing)?|how to)\b/i;
const NEXT_HEADING_RE =
  /\b(?:contribut(?!ors\b)\w*|documentation|docs|learn more|further reading|next steps|resources|support)\b/i;
const DOCS_URL_RE =
  /\.(?:md|rst|adoc)\b|(?:^|\/)docs?(?=[/#?]|$)|contributing|readthedocs\.io|docs\.rs|pkg\.go\.dev|^https?:\/\/docs\./i;
const linkTargets = (l) =>
  [
    ...[...l.matchAll(/\]\(\s*<?([^)\s>]+)/g)].map((m) => m[1]),
    ...[...l.matchAll(/^\s*\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/g)].map(
      (m) => m[1],
    ),
    ...[...l.matchAll(/<([^<>\s]+)>`_/g)].map((m) => m[1]),
    ...[...l.matchAll(/^\s*\.\.\s+_[^:]+:\s*(\S+)/g)].map((m) => m[1]),
  ].filter((u) => !/\.(?:svg|png|gif|jpe?g)(?:[?#]|$)/i.test(u));
function frontDoor() {
  const path = readmePath();
  if (!path)
    return {
      path: null,
      non_blank_lines: 0,
      headings: [],
      signals: { what: null, how: null, next: null },
    };
  const lines = (readSafe(path) ?? "").split(/\r?\n/);
  const prose = outsideCodeBlocks(lines);
  const isHeading = (i) =>
    /^#{1,6}\s+\S/.test(prose[i]) ||
    (/\S/.test(prose[i]) &&
      /^([=\-~^"'`*+#])\1{2,}\s*$/.test(prose[i + 1] ?? ""));
  const headings = prose
    .flatMap((l, i) =>
      isHeading(i) && /^#{0,3}\s*\S/.test(l) && !/^#{4,}/.test(l)
        ? [
            `:${i + 1} ${l
              .replace(/^#+\s*/, "")
              .trim()
              .slice(0, 40)}`,
          ]
        : [],
    )
    .slice(0, 8);
  const first = (test) => {
    const i = prose.findIndex(test);
    return i === -1 ? null : i + 1;
  };
  const words = (l) =>
    l
      .replace(/!?\[[^\]]*\]\([^)]*\)|<[^>]+>|[`*_]/g, " ")
      .trim()
      .split(/\s+/)
      .filter((w) => /[a-z]/i.test(w)).length;
  const what = first(
    (l, i) =>
      !isHeading(i) &&
      !/^\s*(?:#|[-*+]\s|\d+\.\s|>|\||\[!\[|!\[|\.\.\s|[=\-~^]{3,})/.test(l) &&
      words(l) >= 4,
  );
  const shell = codeBlocks(lines).find(
    (b) => SHELL_LANG_RE.test(b.lang ?? "") && b.lines > 0,
  );
  const how =
    first((l, i) => isHeading(i) && HOW_HEADING_RE.test(l)) ??
    (shell ? shell.start : null);
  const next = first(
    (l, i) =>
      linkTargets(l).some((u) => DOCS_URL_RE.test(u)) ||
      (isHeading(i) && NEXT_HEADING_RE.test(l)),
  );
  return {
    path,
    non_blank_lines: lines.filter((l) => l.trim()).length,
    headings,
    signals: { what, how, next },
  };
}

const LOCKS = [
  [
    /^package\.json$/,
    "node",
    [
      "package-lock.json",
      "npm-shrinkwrap.json",
      "yarn.lock",
      "pnpm-lock.yaml",
      "bun.lock",
      "bun.lockb",
    ],
  ],
  [/^deno\.jsonc?$/, "node", ["deno.lock"]],
  [
    /^(pyproject\.toml|setup\.py|setup\.cfg|Pipfile|requirements\.txt)$/,
    "python",
    ["poetry.lock", "uv.lock", "pdm.lock", "Pipfile.lock"],
  ],
  [/^go\.mod$/, "go", ["go.sum"]],
  [/^Cargo\.toml$/, "rust", ["Cargo.lock"]],
  [/^Gemfile$/, "ruby", ["Gemfile.lock"]],
  [/^composer\.json$/, "php", ["composer.lock"]],
  [/\.(cs|fs|vb)proj$/, "dotnet", ["packages.lock.json"]],
  [/^pom\.xml$/, "jvm", ["mvnw"]],
  [/^build\.gradle(\.kts)?$/, "jvm", ["gradlew", "gradle.lockfile"]],
  [/^mix\.exs$/, "elixir", ["mix.lock"]],
  [/^rebar\.config$/, "elixir", ["rebar.lock"]],
  [/^Package\.swift$/, "swift", ["Package.resolved"]],
  [/^Podfile$/, "swift", ["Podfile.lock"]],
];
const lockKind = (path) => LOCKS.find(([re]) => re.test(base(path)));
const REQUIREMENTS_RE = /(^|\/)requirements[\w.-]*\.txt$/;

function unpinnedRequirements(text) {
  const out = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const l = raw.replace(/\s+#.*$/, "").trim();
    if (!l || /^[#-]/.test(l) || /:\/\//.test(l)) return;
    if (!/[^<>!~=]===?(?!=)/.test(l))
      out.push({ line: i + 1, spec: l.slice(0, 60) });
  });
  return out;
}

function floatingNpmOrComposer(name, text, lines, at) {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return;
  }
  const npm = name === "package.json";
  for (const key of npm
    ? ["dependencies", "devDependencies", "optionalDependencies"]
    : ["require", "require-dev"]) {
    for (const [dep, v] of Object.entries(json?.[key] ?? {})) {
      if (
        typeof v !== "string" ||
        (!npm && (dep === "php" || dep.startsWith("ext-")))
      )
        continue;
      const spec = v.trim();
      const floats = npm
        ? /^(latest|next|\*|x)?$/i.test(spec)
        : spec === "*" || spec.startsWith("dev-");
      if (floats) at(lineOf(lines, `"${dep}"`), `${dep}: ${spec || '""'}`);
    }
  }
}

function floatingPomXml(lines, at) {
  let depth = 0;
  lines.forEach((l, i) => {
    if (/<(dependency|parent|plugin)>/.test(l)) depth++;
    const m =
      depth > 0 &&
      l.match(/<version>\s*([^<]*-SNAPSHOT|LATEST|RELEASE)\s*<\/version>/);
    if (m) at(i + 1, m[1]);
    if (/<\/(dependency|parent|plugin)>/.test(l))
      depth = Math.max(0, depth - 1);
  });
}

function floatingGradle(lines, at) {
  lines.forEach((l, i) => {
    const m = l.match(
      /["']([\w.-]+:[\w.-]+:(?:[^"']*\+|[^"']*-SNAPSHOT|latest\.\w+))["']/,
    );
    if (m) at(i + 1, m[1]);
  });
}

function floatingCargoToml(lines, at) {
  lines.forEach((l, i) => {
    if (/^\s*[\w-]+\s*=\s*"\*"|\bversion\s*=\s*"\*"/.test(l))
      at(i + 1, l.trim());
  });
}

function floatingDotnetProj(lines, at) {
  lines.forEach((l, i) => {
    const m = l.match(
      /<PackageReference\b[^>]*\bInclude="([^"]+)"[^>]*\bVersion="([^"]*\*[^"]*)"/,
    );
    if (m) at(i + 1, `${m[1]} ${m[2]}`);
  });
}

function floatingIn(path, text) {
  const name = base(path);
  const lines = text.split(/\r?\n/);
  const hits = [];
  const at = (line, spec) => hits.push({ path, line, spec: spec.slice(0, 60) });
  if (name === "package.json" || name === "composer.json") {
    floatingNpmOrComposer(name, text, lines, at);
  } else if (name === "pom.xml") {
    floatingPomXml(lines, at);
  } else if (/^build\.gradle(\.kts)?$/.test(name)) {
    floatingGradle(lines, at);
  } else if (name === "Cargo.toml") {
    floatingCargoToml(lines, at);
  } else if (/\.(cs|fs|vb)proj$/.test(name)) {
    floatingDotnetProj(lines, at);
  }
  return hits;
}

function lockedVersions(tracked) {
  const manifests = [...tracked]
    .filter((p) => !SKIP_DIR_RE.test(p) && lockKind(p))
    .sort();
  const reqs = [...tracked].filter(
    (p) => REQUIREMENTS_RE.test(p) && !SKIP_DIR_RE.test(p),
  );
  const floating = [];
  const seen = new Set();
  const addFloating = (h) => {
    const k = `${h.path}:${h.line}`;
    if (!seen.has(k)) {
      seen.add(k);
      floating.push(h);
    }
  };

  const out = manifests.map((path) => {
    const name = base(path);
    const dir = dirOf(path);
    const text = readSafe(path) ?? "";
    floatingIn(path, text).forEach(addFloating);
    const [, ecosystem, locks] = lockKind(path);
    const lock = ancestors(dir)
      .flatMap((d) => locks.map((l) => inDir(d, l)))
      .find((p) => tracked.has(p));
    if (lock) return { path, ecosystem, locked: true, by: lock };
    if (name === "go.mod" && !/^\s*require\b/m.test(text))
      return { path, ecosystem, locked: true, by: "no require block" };
    if (ecosystem === "python") {
      const files = reqs.filter((p) => dirOf(p) === dir);
      const loose = files.flatMap((p) =>
        unpinnedRequirements(readSafe(p) ?? "").map((u) => ({ path: p, ...u })),
      );
      loose.forEach(addFloating);
      if (files.length && !loose.length)
        return { path, ecosystem, locked: true, by: files[0] };
    }
    return { path, ecosystem, locked: false, by: null };
  });
  const unlocked = out.filter((m) => !m.locked);
  return {
    manifests: [...unlocked, ...out.filter((m) => m.locked)].slice(0, 20),
    manifest_count: out.length,
    locked_count: out.length - unlocked.length,
    floating: floating.slice(0, LIMITS.sample),
    floating_count: floating.length,
  };
}

const SETUP_HEADING_RE =
  /\b(getting[- ]started|quick[- ]?start|set[- ]?up|install(ation|ing)?|develop(ment|ing)?|run(ning)?\b.*\b(locally|the app|it)|local (dev(elopment)?|setup)|how to run|build(ing)?)\b/i;
const VERIFY_TOOL_RE =
  /^(eslint|prettier|ruff|vitest|jest|playwright|pytest|tox)\b/;
const VERIFY_WORD_RE =
  /(^|[\s:_-])(test|tests|pytest|lint|fmt|format|check|typecheck|type-check|coverage|vet|clippy|audit|e2e|bench)([\s:_-]|$)/;
const isVerify = (cmd) =>
  VERIFY_TOOL_RE.test(cmd) ||
  VERIFY_WORD_RE.test(cmd.slice(cmd.indexOf(" ") + 1));

function setupSections(lines) {
  const prose = outsideCodeBlocks(lines);
  const level = (l) => l.match(/^(#{1,6})\s/)?.[1].length ?? 0;
  const out = [];
  for (let i = 0; i < prose.length; i++) {
    const lv = level(prose[i]);
    if (!lv || !SETUP_HEADING_RE.test(prose[i])) continue;
    let end = i + 1;
    while (
      end < prose.length &&
      !(level(prose[end]) && level(prose[end]) <= lv)
    )
      end++;
    out.push({
      heading: prose[i]
        .replace(/^#+\s*/, "")
        .trim()
        .slice(0, 60),
      line: i + 1,
      start: i,
      end,
    });
    i = end - 1;
  }
  return out;
}

const BUILD_RE =
  /\b(?:build|compile|assemble|package)\b|^(?:cargo|go|dotnet|swift|zig)\s+(?:build|test)\b|^(?:make|just|task)$/;
const INSTALL_PKG_RE =
  /^(?:(?:python3?\s+-m\s+)?pip3?|uv(?:\s+pip)?|npm|yarn|pnpm|bun|poetry|pdm|pipenv|cargo|gem|composer)\s+(?:install|add|i)\b|^go\s+(?:get|install)\b/;

function pushExtractedStep(
  steps,
  seen,
  c,
  s,
  path,
  startAt,
  resolves,
  library,
) {
  if (seen.has(c.command)) return 0;
  seen.add(c.command);
  const line = c.line + s.start;
  const installing = INSTALL_PKG_RE.test(c.command);
  const verifying = !installing && isVerify(c.command);
  const resolved = c.elsewhere || requiredTargets(c.command).every(resolves);
  if (library && !installing && (verifying || BUILD_RE.test(c.command))) {
    steps.push({ line, command: c.command, resolved, starts: true });
    return 0;
  }
  if (verifying) return 1;
  steps.push({
    line,
    command: c.command,
    resolved,
    starts:
      startAt.has(`${path}:${line}`) || startAt.has(`${path}\0${c.command}`),
  });
  return 0;
}

function collectPathSteps(
  path,
  raw,
  sections,
  startCommands,
  startAt,
  resolves,
  library,
) {
  const seen = new Set();
  const steps = [];
  let verify = 0;
  for (const s of sections) {
    for (const c of extractCommands(raw.slice(s.start, s.end).join("\n"))) {
      verify += pushExtractedStep(
        steps,
        seen,
        c,
        s,
        path,
        startAt,
        resolves,
        library,
      );
    }
    for (const c of startCommands) {
      if (
        c.file !== path ||
        c.line <= s.start ||
        c.line > s.end ||
        seen.has(c.command)
      )
        continue;
      seen.add(c.command);
      steps.push({
        line: c.line,
        command: c.command,
        resolved: c.resolves,
        starts: true,
      });
    }
  }
  steps.sort((a, b) => a.line - b.line);
  return { steps, verify };
}

function trimStepsToRun(steps, path, startCommands) {
  let run = steps.findIndex((s) => s.starts);
  if (run !== -1) {
    steps.splice(run + 1);
    return run;
  }
  const last = Math.max(...steps.map((s) => s.line));
  const later = startCommands
    .filter((c) => c.file === path && c.line > last)
    .sort((a, b) => b.resolves - a.resolves || a.line - b.line)[0];
  if (!later) return -1;
  steps.push({
    line: later.line,
    command: later.command,
    resolved: later.resolves,
    starts: true,
  });
  return steps.length - 1;
}

function rankRunPath(c) {
  return (
    (c.reaches_run ? 0 : 1e7) +
    (c.step_count <= 5 && !c.unresolved_count ? 0 : 1e6) +
    c.unresolved_count * 100 +
    c.step_count
  );
}

function runPathCandidate(path, startCommands, startAt, resolves, library) {
  const raw = (readSafe(path) ?? "").split(/\r?\n/);
  const sections = setupSections(raw);
  const { steps, verify } = collectPathSteps(
    path,
    raw,
    sections,
    startCommands,
    startAt,
    resolves,
    library,
  );
  if (!steps.length) return null;
  const run = trimStepsToRun(steps, path, startCommands);
  return {
    path,
    headings: sections.map((s) => `:${s.line} ${s.heading}`).slice(0, 3),
    ranges: sections.map((s) => [s.start + 1, s.end]),
    step_count: steps.length,
    unresolved_count: steps.filter((s) => !s.resolved).length,
    reaches_run: run !== -1,
    verify_skipped: verify,
    steps: steps.slice(0, LIMITS.sample),
  };
}

function runPath(facts, startCommands = [], library = false) {
  const startAt = new Set(
    startCommands.flatMap((c) => [
      `${c.file}:${c.line}`,
      `${c.file}\0${c.command}`,
    ]),
  );
  const index = targetIndex(facts.inventory?.task_runners);
  const resolves = ([runner, name]) =>
    name === null ? index.has(runner) : Boolean(index.get(runner)?.has(name));
  const docs = frontDocs(facts);
  const candidates = [];
  for (const path of docs) {
    const c = runPathCandidate(path, startCommands, startAt, resolves, library);
    if (c) candidates.push(c);
  }
  const best = candidates.reduce(
    (m, c) => (m === null || rankRunPath(c) < rankRunPath(m) ? c : m),
    null,
  );
  return {
    docs_scanned: docs,
    library,
    best,
    candidates: candidates.map(({ steps: _steps, ...c }) => c).slice(0, 5),
  };
}

const CODE_EXT_RE =
  /\.(m?[jt]sx?|c[jt]s|py|go|java|kt|kts|scala|groovy|rb|rs|cs|fs|php|exs?|swift)$/i;
export const ENV_READ_RES = [
  /\bprocess\.env\.([A-Za-z_]\w*)/g,
  /\bprocess\.env\[\s*["'`]([A-Za-z_]\w*)["'`]\s*\]/g,
  /\bimport\.meta\.env\.([A-Za-z_]\w*)/g,
  /\bDeno\.env\.get\(\s*["']([A-Za-z_]\w*)["']/g,
  /\bos\.environ(?:\.get)?\s*[[(]\s*["']([A-Za-z_]\w*)["']/g,
  /\bos\.getenv\(\s*["']([A-Za-z_]\w*)["']/g,
  /\bos\.(?:Getenv|LookupEnv)\(\s*"([A-Za-z_]\w*)"/g,
  /\bSystem\.getenv\(\s*"([A-Za-z_]\w*)"/g,
  /\bENV(?:\.fetch\(|\[)\s*["']([A-Za-z_]\w*)["']/g,
  /\b(?:std::)?env::var(?:_os)?\(\s*"([A-Za-z_]\w*)"/g,
  /\benv!\(\s*"([A-Za-z_]\w*)"/g,
  /\bEnvironment\.GetEnvironmentVariable\(\s*"([A-Za-z_]\w*)"/g,
  /(?<![.\w])getenv\(\s*['"]([A-Za-z_]\w*)['"]/g,
  /\$_ENV\[\s*['"]([A-Za-z_]\w*)['"]/g,
];
const STANDARD_VARS = new Set([
  "CI",
  "HOME",
  "PATH",
  "NODE_ENV",
  "USER",
  "USERNAME",
  "USERPROFILE",
  "SHELL",
  "PWD",
  "OLDPWD",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LANGUAGE",
  "TERM",
  "TZ",
  "HOSTNAME",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMFILES",
  "SYSTEMROOT",
  "COMSPEC",
  "EDITOR",
  "VISUAL",
  "PAGER",
  "NO_COLOR",
  "FORCE_COLOR",
  "DEBUG",
  "NODE_OPTIONS",
  "NODE_DEBUG",
  "PYTHONPATH",
  "VIRTUAL_ENV",
  "GOPATH",
  "GOROOT",
  "JAVA_HOME",
  "RUST_LOG",
  "RUST_BACKTRACE",
  "OUT_DIR",
  "MODE",
  "DEV",
  "PROD",
  "SSR",
  "BASE_URL",
]);
const STANDARD_PREFIX_RE =
  /^(GITHUB_|RUNNER_|XDG_|npm_|CARGO_|CI_|LC_|BUILDKITE_|CIRCLE_|GITLAB_)/;
const SAMPLE_RE =
  /^(\.env\.(example|sample|template|dist)|(example|sample)\.env|\.env\.[\w-]+\.(example|sample|template))$/i;
const SAMPLE_KEY_RE = /^\s*#?\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;
const sampleKeys = (path) =>
  (readSafe(path) ?? "")
    .split(/\r?\n/)
    .map((l) => l.match(SAMPLE_KEY_RE)?.[1])
    .filter(Boolean);

function varTables(paths) {
  const out = [];
  for (const path of paths) {
    const lines = outsideCodeBlocks(readSafe(path) ?? "");
    for (let i = 0; i + 1 < lines.length; i++) {
      if (
        !/^\s*\|.*\|/.test(lines[i]) ||
        !/^\s*\|?\s*:?-{3,}/.test(lines[i + 1])
      )
        continue;
      if (!/variable|env|name|key|setting/i.test(lines[i])) continue;
      const rows = [];
      for (let j = i + 2; j < lines.length && /^\s*\|/.test(lines[j]); j++) {
        const cell = (lines[j].split("|")[1] ?? "")
          .replace(/[`*$]/g, "")
          .trim();
        if (/^[A-Z][A-Z0-9_]+$/.test(cell))
          rows.push({ name: cell, line: j + 1 });
      }
      if (rows.length)
        out.push({ path, line: i + 1, names: rows.map((r) => r.name), rows });
    }
  }
  return out;
}

function codeEnvVars(tracked) {
  const found = new Map();
  let scanned = 0;
  for (const p of tracked) {
    if (scanned >= LIMITS.files) break;
    if (
      !CODE_EXT_RE.test(p) ||
      SKIP_DIR_RE.test(p) ||
      TEST_PATH_RE.test(p) ||
      isEngineCopy(p)
    )
      continue;
    const text = readSafe(p);
    if (!text || text.length > LIMITS.bytes) continue;
    scanned++;
    const code = blankComments(text, p);
    for (const re of ENV_READ_RES) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(code)) !== null) {
        const name = m[1];
        if (
          STANDARD_VARS.has(name) ||
          STANDARD_PREFIX_RE.test(name) ||
          found.has(name)
        )
          continue;
        found.set(name, { name, file: p, line: lineAt(text, m.index) });
      }
    }
  }
  return { vars: [...found.values()], files_scanned: scanned };
}

const configSamples = (tracked) =>
  [...tracked]
    .filter((p) => SAMPLE_RE.test(base(p)) && !SKIP_DIR_RE.test(p))
    .sort();
const configDocs = (tracked) =>
  [...tracked]
    .filter(
      (p) =>
        /\.(md|markdown)$/i.test(p) &&
        (!p.includes("/") || /^docs?\//i.test(p)) &&
        p.split("/").length <= 4,
    )
    .slice(0, LIMITS.docs);
const declaredNames = (tracked) =>
  new Set([
    ...configSamples(tracked).flatMap(sampleKeys),
    ...varTables(configDocs(tracked)).flatMap((t) => t.names),
  ]);

function declaredConfig(tracked, code) {
  const samples = configSamples(tracked);
  const tables = varTables(configDocs(tracked));
  const declared = declaredNames(tracked);
  const vars = code.vars.filter((v) => !isSecretName(v.name));
  const undeclared = vars.filter((v) => !declared.has(v.name));
  return {
    samples: samples.slice(0, LIMITS.sample),
    doc_tables: tables
      .map(({ path, line, names }) => ({ path, line, count: names.length }))
      .slice(0, 5),
    declared_count: declared.size,
    code_vars: vars.slice(0, 25),
    code_var_count: vars.length,
    secret_var_count: code.vars.length - vars.length,
    undeclared: undeclared.slice(0, LIMITS.sample),
    undeclared_count: undeclared.length,
    files_scanned: code.files_scanned,
  };
}

const SECRET_FILES = [
  [/(?:^|\/)master\.key$/, ["RAILS_MASTER_KEY"]],
  [
    /service[-_]?account[\w.-]*\.json$|(?:^|\/)application_default_credentials\.json$/,
    ["GOOGLE_APPLICATION_CREDENTIALS"],
  ],
  [
    /\.aws\/credentials$/,
    ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_PROFILE"],
  ],
  [/(?:^|\/)\.npmrc$/, ["NPM_TOKEN", "NODE_AUTH_TOKEN"]],
  [
    /(?:^|\/)\.pypirc$/,
    [
      "TWINE_PASSWORD",
      "TWINE_USERNAME",
      "UV_PUBLISH_TOKEN",
      "POETRY_PYPI_TOKEN_*",
    ],
  ],
  [/(?:^|\/)\.pgpass$/, ["PGPASSWORD"]],
  [/(?:^|\/)\.netrc$/, []],
  [
    /(?:^|[/.])(?:secrets?|credentials?)(?:\.[\w-]+)*\.(?:ya?ml|json|toml|ini|properties|conf|cfg|xml|txt)$/i,
    null,
  ],
];
const SECRET_PATH_RE =
  /(?:~\/)?[\w./-]*(?:master\.key|service[-_]?account[\w.-]*\.json|application_default_credentials\.json|\.aws\/credentials|\.npmrc|\.pypirc|\.pgpass|\.netrc|(?:secrets?|credentials?)(?:\.[\w-]+)*\.(?:ya?ml|json|toml|ini|properties|conf|cfg|xml|txt))(?![\w.-])/gi;
const WRITE_RE =
  /\b(?:cp|copy|mv|move|touch|tee|create|save|put|place|download|edit|write|store|populate)\b|>\s*\S/i;
const SAMPLE_FILE_RE =
  /\.(?:example|sample|template|dist|tmpl)(?:\.\w+)?$|\.(?:example|sample|template)$/i;
const SECRET_NAME_RE =
  /(?:^|_)(?:TOKEN|SECRET|PASSWORD|PASSWD|PASS|PWD|APIKEY|PAT|CREDENTIALS?)(?:_|$)|(?:^|_)(?:API|ACCESS|PRIVATE|SECRET|SIGNING|ENCRYPTION|MASTER|CLIENT|LICENSE)_KEY(?:_|$)|(?:^|_)KEY$/;
const isSecretName = (n) =>
  SECRET_NAME_RE.test(n) && !/(?:^|_)(?:PUBLIC|PUBLISHABLE)_KEY$/.test(n);
// The step reads its credential itself, from stdin, a token flag or a variable.
// PowerShell `$env:NAME` comes first, or `$env` would match as the name.
const VAR_REF_RE =
  /\$\{\{\s*secrets\.\w+|\$env:([A-Za-z_][A-Za-z0-9_]*)|\$\{?([A-Za-z_][A-Za-z0-9_]*)|%([A-Za-z_][A-Za-z0-9_]*)%/g;
const matchesName = (name, alt) =>
  alt.endsWith("*") ? name.startsWith(alt.slice(0, -1)) : name === alt;
function inlineCredential(line, alts, ok) {
  if (ok?.test(line)) return true;
  for (const m of line.matchAll(VAR_REF_RE)) {
    if (m[0].includes("secrets.")) return true;
    const name = m[1] ?? m[2] ?? m[3];
    if (isSecretName(name) || alts.some((a) => matchesName(name, a)))
      return true;
  }
  return false;
}
const nameRe = (alt) =>
  new RegExp(
    `(?<![A-Za-z0-9_])${alt.endsWith("*") ? `${alt.slice(0, -1)}[A-Za-z0-9_]+` : alt}(?![A-Za-z0-9_])`,
  );

const NOT_A_STEP_RE =
  /\b(?:don['’]t|do not|doesn['’]t|does not|never|no need|not needed|instead of|rather than|without|avoid|skip|isn['’]t|aren['’]t|won['’]t|can['’]t|cannot|no longer)\b/i;

const SCRIPT_EXT_RE = /\.(?:sh|bash|zsh|fish|ps1|psm1)$/i;
const RUNNER_RE =
  /^(?:Makefile|makefile|GNUmakefile|[Jj]ustfile|\.justfile|Taskfile\.ya?ml|package\.json|Rakefile|noxfile\.py|tasks\.py)$/;
const SCRIPT_DIR_RE = /^(?:scripts?|bin|tools|hack)\/[^/.]+$|^\.devcontainer\//;
const NOT_AUTH_DOC_RE =
  /(?:^|\/)(?:CHANGELOG|CHANGES|HISTORY|RELEASES?)(?:\.\w+)?$|(?:^|\/)ai-native-(?:audit|remediation)[\w.-]*$/i;

function authSources(facts, tracked) {
  const docs = [
    ...new Set([
      ...withAgentsMd(facts),
      ...configDocs(tracked),
      ...(tracked.has("CONTRIBUTING.md") ? ["CONTRIBUTING.md"] : []),
    ]),
  ].filter((p) => !NOT_AUTH_DOC_RE.test(p) && !isEngineCopy(p));
  const scripts = [...tracked]
    .filter(
      (p) =>
        !SKIP_DIR_RE.test(p) &&
        !TEST_PATH_RE.test(p) &&
        !isEngineCopy(p) &&
        !p.startsWith(".github/workflows/") &&
        (SCRIPT_EXT_RE.test(p) ||
          RUNNER_RE.test(base(p)) ||
          SCRIPT_DIR_RE.test(p) ||
          SETUP_SCRIPT_RE.test(p)),
    )
    .sort()
    .slice(0, 200);
  const ci =
    facts.guardrails?.ci_workflows ??
    detectCiWorkflows({ ci: facts.config?.paths?.ci });
  const ciPaths = [
    ...new Set(
      [...ci.workflows, ...ci.other_provider_files].flatMap((w) => [
        w.path,
        ...(ciIncludedFiles(w.path, w.provider) ?? []),
      ]),
    ),
  ];
  return [
    ...docs.map((path) => ({ path, kind: "doc" })),
    ...scripts.map((path) => ({ path, kind: "script" })),
    ...ciPaths.map((path) => ({ path, kind: "ci" })),
  ];
}

function envOnlyAuth(facts, tracked, code, declared) {
  const sources = authSources(facts, tracked);
  const texts = new Map();
  const textOf = (p) =>
    texts.has(p) ? texts.get(p) : texts.set(p, readSafe(p) ?? "").get(p);
  const secretVars = code.vars
    .filter((v) => isSecretName(v.name))
    .map((v) => ({ ...v, declared: declared.has(v.name) }));
  const docFiles = sources.filter((s) => s.kind === "doc").map((s) => s.path);
  const tableRows = varTables(docFiles).flatMap((t) =>
    t.rows.map((r) => ({ ...r, file: t.path })),
  );
  const samples = configSamples(tracked);
  const find = (file, alts, from = 0, to = Infinity, keep = () => true) => {
    const lines = textOf(file).split(/\r?\n/);
    for (const alt of alts) {
      const re = nameRe(alt);
      for (let i = Math.max(0, from); i < Math.min(lines.length, to); i++) {
        if (keep(lines[i]) && re.test(lines[i]))
          return { name: lines[i].match(re)[0], file, line: i + 1 };
      }
    }
    return null;
  };
  function documented(alts, own, kind, index) {
    let hit;
    if (kind === "doc") {
      const heads = new Set(
        outsideCodeBlocks(textOf(own))
          .map((l, i) => (/^\s{0,3}#{1,6}\s/.test(l) ? i : -1))
          .filter((i) => i !== -1),
      );
      let from = index;
      while (from > 0 && !heads.has(from) && index - from < 25) from--;
      let to = index + 1;
      while (!heads.has(to) && to - index < 25) to++;
      hit = find(own, alts, from, to);
    } else hit = find(own, alts);
    for (const file of samples) hit ??= find(file, alts);
    for (const alt of alts) {
      const row = hit ? null : tableRows.find((r) => matchesName(r.name, alt));
      if (row) hit = { name: row.name, file: row.file, line: row.line };
    }
    return hit;
  }
  const steps = [];
  const consumer = [];
  const seen = new Set();
  const ownInstall = ownInstallRe(facts.repo_identity);
  for (const { path, kind } of sources) {
    const text = textOf(path);
    if (!text || text.length > LIMITS.bytes) continue;
    const forConsumers =
      kind === "doc" ? consumerLines(text, ownInstall) : new Set();
    const fenced = new Set(
      kind === "doc"
        ? codeBlocks(text).flatMap((b) =>
            Array.from({ length: b.end - b.start + 1 }, (_, k) => b.start + k),
          )
        : [],
    );
    const isStep = (line, n, re) =>
      kind !== "doc" ||
      fenced.has(n) ||
      ([...line.matchAll(/`([^`]+)`/g)].some((c) => re.test(c[1])) &&
        !NOT_A_STEP_RE.test(line));
    text.split(/\r?\n/).forEach((l, i) => {
      if (steps.length >= 200) return;
      const add = (step, alts, ok) => {
        const key = `${path}:${i + 1}:${step.tool ?? step.secret_file}`;
        if (seen.has(key)) return;
        seen.add(key);
        const inline = inlineCredential(l, alts, ok);
        const env =
          inline || !alts.length ? null : documented(alts, path, kind, i);
        const row = {
          ...step,
          file: path,
          line: i + 1,
          source: kind,
          text: l.trim().slice(0, 120),
          env_path: inline ? "inline" : env ? "documented" : null,
          env: env ?? null,
          alternatives: alts,
        };
        (forConsumers.has(i) ? consumer : steps).push(
          forConsumers.has(i) ? { ...row, audience: "consumer" } : row,
        );
      };
      for (const [tool, re, alts, ok] of LOGIN_TOOLS) {
        const m = l.match(re);
        if (m && isStep(l, i + 1, re))
          add(
            { kind: "login", tool, command: m[0].replace(/\s+/g, " ") },
            alts,
            ok,
          );
      }
      if (!WRITE_RE.test(l)) return;
      const paths = [...l.matchAll(SECRET_PATH_RE)]
        .map((m) => m[0])
        .filter((p) => !SAMPLE_FILE_RE.test(p) && !/^\.?env\b/i.test(base(p)));
      const target = paths.at(-1);
      if (!target) return;
      const known = SECRET_FILES.find(([re]) => re.test(target));
      if (!known) return;
      add(
        { kind: "secret-file", secret_file: target },
        known[1] ?? secretVars.filter((v) => v.declared).map((v) => v.name),
      );
    });
  }
  const unbacked = steps.filter((s) => !s.env_path);
  return {
    files_scanned: sources.length,
    steps: [...unbacked, ...steps.filter((s) => s.env_path)].slice(
      0,
      LIMITS.sample,
    ),
    step_count: steps.length,
    login_count: steps.filter((s) => s.kind === "login").length,
    secret_file_count: steps.filter((s) => s.kind === "secret-file").length,
    unbacked_count: unbacked.length,
    secret_vars: secretVars.slice(0, LIMITS.sample),
    secret_var_count: secretVars.length,
    undeclared_secret_vars: secretVars
      .filter((v) => !v.declared)
      .slice(0, LIMITS.sample),
    undeclared_secret_count: secretVars.filter((v) => !v.declared).length,
    consumer_steps: consumer.slice(0, 3),
    consumer_count: consumer.length,
  };
}

const IGNORE_DIRS = {
  node: { deps: ["node_modules"], build: ["dist", "build", "out", ".next"] },
  python: { deps: [".venv", "venv"], build: ["dist", "build", "__pycache__"] },
  rust: { deps: ["target"] },
  jvm: { build: ["target", "build", ".gradle"] },
  dotnet: { build: ["bin", "obj"] },
  php: { deps: ["vendor"] },
  ruby: { deps: [".bundle", "vendor/bundle"] },
  elixir: { deps: ["deps"], build: ["_build"] },
  swift: { build: [".build"] },
  cpp: { build: ["build", "cmake-build-debug"] },
  zig: { build: ["zig-out", ".zig-cache", "zig-cache"] },
  terraform: { deps: [".terraform"] },
};
const EDITOR_PROBES = [".DS_Store", ".idea/", "*.swp"];
const PROBE = "ai-readiness-probe";
const probePath = (p) =>
  p === "*.swp" ? `${PROBE}.swp` : p.endsWith("/") ? `${p}${PROBE}` : p;
const TRACKED_ENV_RE = /^\.env(\.local|\.[\w-]+\.local)?$/;
const TRACKED_DEPS_RE = /(^|\/)(node_modules|\.venv|bower_components)\//;
const TRACKED_EDITOR_RE = /(^|\/)(\.DS_Store$|\.idea\/|[^/]+\.swp$)/;

function ignoredSet(paths) {
  const args = [
    "-c",
    `core.excludesFile=${join(tmpdir(), "ai-readiness-no-excludes")}`,
    "check-ignore",
    "--no-index",
    "--stdin",
  ];
  try {
    const out = execFileSync("git", args, {
      input: paths.join("\n") + "\n",
      encoding: "utf8",
      stdio: ["pipe", "pipe", "ignore"],
    });
    return new Set(out.split(/\r?\n/).filter(Boolean));
  } catch (err) {
    // Exit 1 means nothing matched.
    return new Set(
      (err.stdout ?? "").toString().split(/\r?\n/).filter(Boolean),
    );
  }
}

function ignoreRules(facts, tracked) {
  const ecos = (facts.inventory?.ecosystems?.detected ?? []).filter(
    (e) => IGNORE_DIRS[e.name],
  );
  const npmBuild = (facts.inventory?.task_runners ?? []).some(
    (r) =>
      r.runner === "npm" &&
      Object.keys(r.targets).some((n) => BUILD_TARGET_RE.test(n)),
  );
  const dirProbes = ecos.flatMap((e) => {
    const root = e.manifests?.length ? dirOf(e.manifests[0]) : ".";
    const kinds = Object.entries(IGNORE_DIRS[e.name]).filter(
      ([category]) => !(e.name === "node" && category === "build" && !npmBuild),
    );
    return kinds.map(([category, dirs]) => ({
      category,
      ecosystem: e.name,
      paths: dirs.map((d) => inDir(root, `${d}/${PROBE}`)),
    }));
  });
  const ignored = ignoredSet([
    ".env",
    ".env.example",
    ...EDITOR_PROBES.map(probePath),
    ...dirProbes.flatMap((p) => p.paths),
  ]);
  const shown = (p) => p.replace(PROBE, "");

  const files = [...tracked];
  const committed = {
    env: files.filter((p) => TRACKED_ENV_RE.test(base(p))).slice(0, 5),
    deps: files.filter((p) => TRACKED_DEPS_RE.test(p)).slice(0, 5),
    editor: files.filter((p) => TRACKED_EDITOR_RE.test(p)).slice(0, 5),
  };

  const categories = {
    env: {
      applies: true,
      covered:
        ignored.has(".env") &&
        !ignored.has(".env.example") &&
        !committed.env.length,
      ignored: [".env", ".env.example"].filter((p) => ignored.has(p)),
    },
  };
  for (const category of ["deps", "build"]) {
    const probes = dirProbes.filter((p) => p.category === category);
    const missing = probes.filter((p) => !p.paths.some((x) => ignored.has(x)));
    categories[category] = {
      applies: probes.length > 0,
      covered:
        probes.length > 0 &&
        !missing.length &&
        !(category === "deps" && committed.deps.length),
      missing: missing
        .map((p) => `${p.ecosystem}: ${p.paths.map(shown).join(" or ")}`)
        .slice(0, 5),
    };
  }
  const editorHits = EDITOR_PROBES.filter((p) => ignored.has(probePath(p)));
  categories.editor = {
    applies: true,
    covered: editorHits.length > 0 && !committed.editor.length,
    ignored: editorHits,
  };
  return { gitignore: isFile(".gitignore"), categories, committed };
}

const WORKSPACE_FILES = {
  devcontainer:
    /^\.devcontainer\.json$|^\.devcontainer\/([^/]+\/)?devcontainer\.json$/,
  nix: /^(flake\.nix|shell\.nix|devenv\.nix|devbox\.json|\.gitpod\.ya?ml)$/,
  cloud_agent:
    /^(\.github\/workflows\/copilot-setup-steps\.ya?ml|\.cursor\/environment\.json)$/,
};
const VERSION_PIN_RE =
  /^(\.tool-versions|\.?mise\.toml|\.nvmrc|\.node-version|\.python-version|\.ruby-version|\.java-version|\.go-version|rust-toolchain(\.toml)?|\.sdkmanrc)$/;

const DOCKERFILE_RE =
  /^(Dockerfile|Containerfile)(\.[\w.-]+)?$|\.(Dockerfile|Containerfile)$/;
const CONTAINER_SKIP_RE =
  /(^|\/)(node_modules|vendor|third_party|bower_components|testdata|fixtures?|__fixtures__|__mocks__|examples?)\//;
const SERVICE_IMAGE_RE = new RegExp(
  `^(?:${[
    "postgres(?:ql)?",
    "postgis",
    "pgvector",
    "timescaledb",
    "mysql",
    "mariadb",
    "mssql",
    "redis",
    "valkey",
    "mongo(?:db)?",
    "rabbitmq",
    "kafka",
    "cp-kafka",
    "zookeeper",
    "cp-zookeeper",
    "nats",
    "elasticsearch",
    "opensearch",
    "minio",
    "localstack",
    "memcached",
    "dynamodb-local",
    "cassandra",
    "neo4j",
    "clickhouse",
    "couchdb",
    "cockroach(?:db)?",
    "nginx",
    "traefik",
    "caddy",
    "haproxy",
    "prometheus",
    "grafana",
    "opentelemetry-collector",
    "jaeger(?:tracing)?",
    "keycloak",
    "mailhog",
    "mailpit",
  ].join("|")})(?![a-z])`,
);
const isServiceImage = (image) =>
  image
    .replace(/@.*$/, "")
    .replace(/:[^/]*$/, "")
    .toLowerCase()
    .split("/")
    .some((seg) => SERVICE_IMAGE_RE.test(seg));
const PWD_RE = /^\$(?:PWD|\{PWD(?::-\.)?\})/;

function composeDevService(text) {
  const services = [];
  let indent = null;
  let svc = null;
  let inServices = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(#|$)/.test(line)) continue;
    const lead = line.match(/^\s*/)[0].length;
    if (lead === 0) {
      inServices = /^services\s*:/.test(line);
      svc = null;
      continue;
    }
    if (!inServices) continue;
    indent ??= lead;
    if (lead === indent) {
      svc = { image: null, build: false, mounts: [] };
      services.push(svc);
      continue;
    }
    if (!svc) continue;
    const image = line.match(/^\s*image\s*:\s*["']?([^\s"'#]+)/);
    if (image) svc.image = image[1];
    if (/^\s*build\s*:/.test(line)) svc.build = true;
    const SRC = String.raw`(\.\.?|\$(?:PWD|\{PWD(?::-\.)?\}))(\/[^:\s"']*)?`;
    const mount =
      line.match(new RegExp(String.raw`^\s*-\s*["']?${SRC}:`)) ??
      line.match(new RegExp(String.raw`^\s*source\s*:\s*["']?${SRC}["']?\s*$`));
    if (mount)
      svc.mounts.push(
        (PWD_RE.test(mount[1]) ? "." : mount[1]) + (mount[2] ?? ""),
      );
  }
  return services.some(
    (sv) =>
      sv.build ||
      sv.mounts.some((m) => /^\.\.?\/?$/.test(m)) ||
      (sv.mounts.length > 0 && !(sv.image && isServiceImage(sv.image))),
  );
}
const FROM_IMAGE = String.raw`^\s*FROM\s+(?:--\S+\s+)*(\S+)`;
const DEV_STAGE_RE = new RegExp(
  String.raw`${FROM_IMAGE}\s+AS\s+(dev|development|test|ci)\b`,
  "im",
);
const NODE_INSTALL_RE =
  /\b(npm\s+(ci|install|i)|yarn(\s+install)?|pnpm\s+(install|i))\b/;
const DEP_INSTALL_RE =
  /\b(npm\s+(ci|install|i)|yarn(\s+install)?|pnpm\s+(install|i)|bun\s+install|poetry\s+install|pip3?\s+install|uv\s+sync|bundle\s+install)\b/;
const PROD_ENV_RE = /\bNODE_ENV[= ]["']?production\b/;

function prodMarker(line, prodEnv) {
  if (/--include[= ]dev\b|--production=false\b|--dev\b/.test(line)) return null;
  const m = line.match(
    /--omit[= ]dev\b|--production(?!=)\b|--only[= ]main\b|--without[= ]dev\b/,
  );
  if (m) return m[0];
  if (NODE_INSTALL_RE.test(line) && (prodEnv || PROD_ENV_RE.test(line)))
    return "NODE_ENV=production";
  if (/\bpip3?\s+install\b/.test(line) && !/dev|test/i.test(line))
    return "pip install without dev/test requirements";
  return null;
}

function dockerfileStages(raw) {
  return raw
    .split(/\r?\n/)
    .filter((l) => !/^\s*#/.test(l))
    .join("\n")
    .replace(/\\\r?\n/g, " ")
    .split(/^(?=\s*FROM\s)/im)
    .filter((st) => /^\s*FROM\s/i.test(st));
}

function finalStageCopyFromOnly(stages) {
  if (stages.length <= 1) return false;
  const last = stages[stages.length - 1];
  const copies = last.split(/\r?\n/).filter((l) => /^\s*(COPY|ADD)\s/i.test(l));
  return (
    copies.length > 0 &&
    copies.every((l) => /--from[= ]/i.test(l)) &&
    !DEP_INSTALL_RE.test(last)
  );
}

function prodInstallMarkers(stages) {
  let marker = null;
  for (const stage of stages) {
    let prodEnv = false;
    for (const cmd of stage.split(/\r?\n|&&|\|\||;/)) {
      if (PROD_ENV_RE.test(cmd) && !DEP_INSTALL_RE.test(cmd)) prodEnv = true;
      if (!DEP_INSTALL_RE.test(cmd)) continue;
      const m = prodMarker(cmd, prodEnv);
      if (!m) return null;
      marker ??= m;
    }
  }
  return marker;
}

export function dockerfileProdOnly(raw) {
  if (DEV_STAGE_RE.test(raw)) return null;
  const stages = dockerfileStages(raw);
  if (!stages.length) return null;
  const image =
    stages[stages.length - 1].match(new RegExp(FROM_IMAGE, "i"))?.[1] ?? null;
  if (finalStageCopyFromOnly(stages)) {
    return {
      image,
      marker: "final stage only copies build output (COPY --from)",
    };
  }
  const marker = prodInstallMarkers(stages);
  return marker ? { image, marker } : null;
}

function composeFiles(files, skip = SKIP_DIR_RE) {
  return files
    .filter((p) => COMPOSE_RE.test(base(p)) && !skip.test(p))
    .slice(0, 10);
}

function containers(files) {
  const dev = [];
  const prodOnly = [];
  for (const path of composeFiles(files, CONTAINER_SKIP_RE)) {
    if (composeDevService(readSafe(path) ?? "")) dev.push(path);
  }
  for (const path of files
    .filter((p) => DOCKERFILE_RE.test(base(p)) && !CONTAINER_SKIP_RE.test(p))
    .slice(0, 10)) {
    const prod = dockerfileProdOnly(readSafe(path) ?? "");
    if (prod) prodOnly.push({ path, ...prod });
    else dev.push(path);
  }
  return {
    containers: dev.slice(0, 5),
    container_prod_only: prodOnly.slice(0, 5),
  };
}

function reproducibleWorkspace(facts, tracked) {
  const files = [...tracked];
  const match = (re) => files.filter((p) => re.test(p)).slice(0, 5);
  const brewfile = tracked.has("Brewfile");
  return {
    toolchain: (facts.inventory?.ecosystems?.detected ?? []).map((e) => e.name),
    devcontainer: match(WORKSPACE_FILES.devcontainer),
    nix: match(WORKSPACE_FILES.nix),
    cloud_agent: match(WORKSPACE_FILES.cloud_agent),
    setup_scripts: files
      .filter(
        (p) =>
          SETUP_SCRIPT_RE.test(p) &&
          (brewfile || INSTALL_RE.test(readSafe(p) ?? "")),
      )
      .slice(0, 5),
    ...containers(files),
    brewfile,
    version_pins: files.filter(
      (p) => !p.includes("/") && VERSION_PIN_RE.test(p),
    ),
  };
}

const SERVICE_DEPS = {
  postgres:
    /^(pg|postgres|postgresql|pg-promise|psycopg2?(-binary)?|psycopg|asyncpg|github\.com\/lib\/pq|github\.com\/jackc\/pgx(\/v\d+)?|npgsql[\w.]*|tokio-postgres)$/i,
  mysql:
    /^(mysql2?|mysqlclient|pymysql|aiomysql|github\.com\/go-sql-driver\/mysql|mysql-connector(-java|-python|-j)?|mysql\.data)$/i,
  redis:
    /^(redis|ioredis|aioredis|github\.com\/(go-redis\/redis|redis\/go-redis)(\/v\d+)?|jedis|lettuce-core|stackexchange\.redis)$/i,
  mongodb:
    /^(mongodb|mongoose|pymongo|motor|go\.mongodb\.org\/mongo-driver|mongodb-driver(-sync)?|mongoid|mongodb\.driver)$/i,
  kafka:
    /^(kafkajs|kafka-python|confluent-kafka|github\.com\/(ibm|shopify)\/sarama|kafka-clients|rdkafka|github\.com\/segmentio\/kafka-go|ruby-kafka)$/i,
  rabbitmq:
    /^(amqplib|amqp|amqp-connection-manager|pika|aio-pika|github\.com\/(streadway\/amqp|rabbitmq\/amqp091-go)|amqp-client|bunny|rabbitmq\.client)$/i,
  sql: /^(sqlalchemy|sequelize|typeorm|knex|prisma|@prisma\/client)$/i,
};
export const SERVICE_ENV = [
  [/^DATABASE_URL$/, "sql"],
  [/^(POSTGRES_\w+|PG(HOST|USER|PASSWORD|DATABASE|PORT))$/, "postgres"],
  [/^MYSQL_\w+$/, "mysql"],
  [/^REDIS_\w+$/, "redis"],
  [/^MONGO(DB)?_\w+$/, "mongodb"],
  [/^KAFKA_\w+$/, "kafka"],
  [/^(AMQP|RABBITMQ)_\w+$/, "rabbitmq"],
];
export const IMAGE_SERVICE = [
  [/(^|\/)(postgres|postgis|pgvector|timescaledb)/, "postgres"],
  [/(^|\/)(mysql|mariadb)/, "mysql"],
  [/(^|\/)(redis|valkey)/, "redis"],
  [/(^|\/)mongo/, "mongodb"],
  [/(^|\/)(kafka|cp-kafka|redpanda)/, "kafka"],
  [/(^|\/)rabbitmq/, "rabbitmq"],
];
const COMPOSE_RE = /^(docker-)?compose(\.[\w-]+)?\.ya?ml$/;
const START_DOC_RE =
  /\b(docker|podman)[ -]compose\b.*\bup\b|\btilt\s+up\b|\bskaffold\s+(dev|run)\b|\blocalstack\s+start\b|\btestcontainers\b/i;
const MOCK_DOC_RE =
  /\b(mock|stub|fake|in-memory)\w*\b.*\b(database|db|redis|queue|broker|kafka|service)s?\b/i;
const COVERS = { sql: ["postgres", "mysql"] };

function manifestTokens(path, text) {
  if (/(^|\/)(package|composer)\.json$/.test(path)) {
    try {
      const j = JSON.parse(text);
      return [
        "dependencies",
        "devDependencies",
        "optionalDependencies",
        "require",
        "require-dev",
      ].flatMap((k) => Object.keys(j?.[k] ?? {}));
    } catch {
      return [];
    }
  }
  return text
    .split(/\r?\n/)
    .filter((l) => !/^\s*(#|\/\/)/.test(l))
    .flatMap((l) => l.match(/[@\w][\w@./-]*/g) ?? []);
}

function serviceStandIns(facts, tracked, envNames) {
  const deps = new Map();
  const addDep = (service, source) => {
    const s = deps.get(service) ?? [];
    if (s.length < 3) s.push(source);
    deps.set(service, s);
  };
  const testcontainers = new Set();
  for (const path of (facts.inventory?.ecosystems?.detected ?? []).flatMap(
    (e) => e.manifests,
  )) {
    for (const tok of new Set(manifestTokens(path, readSafe(path) ?? ""))) {
      if (/testcontainers/i.test(tok)) testcontainers.add(`${path}: ${tok}`);
      for (const [service, re] of Object.entries(SERVICE_DEPS))
        if (re.test(tok)) addDep(service, `${path}: ${tok}`);
    }
  }
  for (const name of envNames) {
    const hit = SERVICE_ENV.find(([re]) => re.test(name));
    if (hit) addDep(hit[1], `env ${name}`);
  }

  const files = [...tracked];
  const compose = composeFiles(files).map((path) => {
    const images = [
      ...(readSafe(path) ?? "").matchAll(/^\s*image:\s*["']?([^\s"']+)/gm),
    ].map((m) => m[1].toLowerCase());
    const services = [
      ...new Set(
        images.flatMap((img) =>
          IMAGE_SERVICE.filter(([re]) => re.test(img)).map(([, s]) => s),
        ),
      ),
    ];
    return { path, images: images.slice(0, 8), services };
  });
  const orchestrators = files
    .filter((p) => /^(Tiltfile|skaffold\.ya?ml)$/.test(base(p)))
    .slice(0, 5);

  const generic = testcontainers.size > 0 || orchestrators.length > 0;
  const standing = new Set(compose.flatMap((c) => c.services));
  const covered = (s) =>
    generic ||
    standing.has(s) ||
    (COVERS[s] ?? []).some((x) => standing.has(x));

  const docs = withAgentsMd(facts);
  const scan = (re, expand = (t) => t) =>
    docs
      .flatMap((file) =>
        (readSafe(file) ?? "")
          .split(/\r?\n/)
          .map((text, i) => ({ file, line: i + 1, text }))
          .filter((h) => re.test(expand(h.text)))
          .map((h) => ({ ...h, text: h.text.trim().slice(0, 80) })),
      )
      .slice(0, 3);

  return {
    dependencies: [...deps].map(([service, sources]) => ({
      service,
      sources,
      stand_in: covered(service),
    })),
    compose,
    testcontainers: [...testcontainers].slice(0, 3),
    orchestrators,
    start_docs: scan(START_DOC_RE, expandTaskRefs),
    mock_docs: scan(MOCK_DOC_RE),
  };
}

export const BUILD_TARGET_RE =
  /^(build|compile|package|dist|bundle)([:_-]\w+)?$/i;
const BUILD_TOOL_RE =
  /^(cargo build|go build|zig build|swift build|dotnet (build|publish|pack)|(mvn|gradle)\b.*\b(package|install|verify|compile|build|assemble)\b|tsc\b|docker build|bazel build|cmake --build|mix compile|hatch build|poetry build|uv build|python -m build)/;
const WRAPPERS = {
  "./mvnw": "mvn",
  "./gradlew": "gradle",
  mvnw: "mvn",
  gradlew: "gradle",
  python3: "python",
};
const SUBCOMMAND_TOOLS = new Set([
  "cargo",
  "go",
  "zig",
  "swift",
  "dotnet",
  "mvn",
  "gradle",
  "docker",
  "bazel",
  "cmake",
  "mix",
  "hatch",
  "poetry",
  "uv",
  "python",
  "deno",
]);

const normalize = (cmd) =>
  cmd
    .trim()
    .split(/\s+/)
    .map((w, i) => (i === 0 ? (WRAPPERS[w] ?? w) : w))
    .join(" ");

function signature(cmd) {
  const norm = normalize(cmd);
  const targets = requiredTargets(norm);
  if (targets.length)
    return targets.map(([r, n]) => `${r}:${n ?? ""}`).join(",");
  const [tool, ...rest] = norm.split(" ");
  const sub = SUBCOMMAND_TOOLS.has(tool)
    ? rest.find((w) => !w.startsWith("-") && !w.includes("="))
    : null;
  return sub ? `${tool} ${sub}` : tool;
}

export function isBuild(cmd) {
  const norm = normalize(cmd);
  const targets = requiredTargets(norm);
  return targets.length
    ? targets.some(([, n]) => n && BUILD_TARGET_RE.test(n))
    : BUILD_TOOL_RE.test(norm);
}

function ciCommands({ path, provider }) {
  const out = [];
  const text = readSafe(path) ?? "";
  const own = text.split(/\r?\n/).length;
  ciText(path, provider)
    .split(/\r?\n/)
    .forEach((raw, i) => {
      let l = raw.replace(/^# expanded [^:]+:\s*/, "");
      if (/^\s*#/.test(l)) return;
      l = l
        .replace(/^\s*(-\s+)?((run|script|command|cmd|sh)\s*:\s*)?/, "")
        .replace(/^["']|["']$/g, "");
      for (const seg of l.split(/\s*(?:&&|\|\||;|\|)\s*/)) {
        const cmd = seg.trim();
        if (cmd && /^[.\w]/.test(cmd) && !/^[\w-]+:(\s|$)/.test(cmd))
          out.push({
            path,
            line: i < own ? i + 1 : null,
            command: cmd.slice(0, 80),
          });
      }
    });
  return out;
}

export function buildVsCi(facts) {
  const documented = [];
  for (const file of withAgentsMd(facts)) {
    for (const c of extractCommands(readSafe(file) ?? "")) {
      if (
        isBuild(c.command) &&
        !documented.some((d) => d.command === c.command)
      )
        documented.push({ file, line: c.line, command: c.command });
    }
  }
  const ci =
    facts.guardrails?.ci_workflows ??
    detectCiWorkflows({ ci: facts.config?.paths?.ci });
  const ciPaths = [...ci.workflows, ...ci.other_provider_files].map(
    (w) => w.path,
  );
  const run = [...ci.workflows, ...ci.other_provider_files].flatMap(ciCommands);
  const sigs = new Set(documented.map((d) => signature(d.command)));
  const matched = run.filter((r) => sigs.has(signature(r.command)));
  const status = !documented.length
    ? "not-documented"
    : !ciPaths.length
      ? "no-ci"
      : matched.length
        ? "match"
        : "differs";
  return {
    documented: documented.slice(0, 5),
    ci_files: ciPaths.length,
    ci_build: run.filter((r) => isBuild(r.command)).slice(0, 5),
    matched: matched.slice(0, 3),
    status,
  };
}

export function buildFoundations(facts, startCommands = [], library = false) {
  const tracked = new Set(trackedFiles());
  const code = codeEnvVars(tracked);
  const config = declaredConfig(tracked, code);
  const run = runPath(facts, startCommands, library);
  return {
    readme: frontDoor(),
    locks: lockedVersions(tracked),
    run_path: run,
    config,
    auth: envOnlyAuth(facts, tracked, code, declaredNames(tracked)),
    ignore: ignoreRules(facts, tracked),
    workspace: reproducibleWorkspace(facts, tracked),
    bootstrap: detectBootstrap({
      tracked,
      docs: withAgentsMd(facts),
      taskRunners: facts.inventory?.task_runners,
      ecosystems: facts.inventory?.ecosystems?.detected,
    }),
    services: serviceStandIns(
      facts,
      tracked,
      new Set([
        ...code.vars.map((v) => v.name),
        ...config.samples.flatMap(sampleKeys),
      ]),
    ),
    network: restrictedNetwork(
      facts,
      tracked,
      [
        ...withAgentsMd(facts),
        ...(tracked.has("CONTRIBUTING.md") ? ["CONTRIBUTING.md"] : []),
      ],
      run.best,
    ),
  };
}
