import { execFileSync } from "node:child_process";
import { stripCommentLines } from "./detectors/guardrails.mjs";
import { extractTriggers } from "./detectors/security.mjs";
import {
  ciIncludedTexts,
  ciText,
  expandTaskRefs,
  isFile,
  listDir,
  literal,
  isArmOutput,
  readSafe,
  trackedFiles,
} from "./detectors/utils.mjs";
import { isEngineCopy } from "./detectors/not-source.mjs";
import { buildTestOverlap } from "./tight-loops.mjs";

const git = (...args) => {
  try {
    return execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 256 * 1024 * 1024,
    }).trim();
  } catch {
    return null;
  }
};

const base = (p) => p.slice(p.lastIndexOf("/") + 1);
const dirOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ".");
const within = (dir, p) => dir === "." || p === dir || p.startsWith(dir + "/");
const VENDORED_RE =
  /(^|\/)(node_modules|vendor|third_party|testdata|fixtures|__fixtures__)\//;

const localText = (text) =>
  text
    .split(/\r?\n/)
    .filter((l) => !l.startsWith("# expanded remote include "))
    .join("\n");
function ciSources(ci) {
  if (!ci) return [];
  const out = [...ci.workflows, ...ci.other_provider_files].map((w) => {
    const raw = readSafe(w.path) ?? "";
    const { raw_events: rawEv, normalized_events: ev } = extractTriggers(
      raw,
      w.provider,
    );
    const events =
      ev.length || w.provider === "github-actions"
        ? ev
        : ["push", "pull_request"];
    const onPr =
      events.some((e) => e === "pull_request" || e === "merge_group") ||
      (w.provider !== "github-actions" && events.includes("push"));
    return {
      source: "ci",
      path: w.path,
      events,
      on_pr: onPr,
      called: rawEv.includes("workflow_call"),
      text: stripCommentLines(ciText(w.path, w.provider)),
      includes: ciIncludedTexts(w.path, w.provider),
    };
  });
  for (let pass = 0; pass < 2; pass++) {
    for (const w of out.filter((x) => x.called)) {
      for (const c of out.filter(
        (x) => x !== w && localText(x.text).includes(`./${w.path}`),
      )) {
        w.events = [...new Set([...w.events, ...c.events])];
        w.on_pr ||= c.on_pr;
      }
    }
  }
  return out.map(({ called: _called, ...w }) => w);
}

const PKG_HOOK_KEYS = {
  "simple-git-hooks": "simple-git-hooks",
  "lint-staged": "lint-staged",
  "husky (package.json)": "husky",
  "pre-commit (npm)": "pre-commit",
};

function hookSources(pc) {
  if (!pc) return [];
  return pc.frameworks.map((f) => {
    let raw = "";
    if (PKG_HOOK_KEYS[f.name]) {
      try {
        raw = JSON.stringify(
          JSON.parse(readSafe("package.json"))[PKG_HOOK_KEYS[f.name]],
          null,
          2,
        );
      } catch {
        /* ignore */
      }
    } else if (f.config_path.endsWith("/")) {
      let paths = f.hook_files ?? [];
      if (!f.hook_files) {
        try {
          paths = listDir(f.config_path)
            .filter((n) => !n.startsWith("_"))
            .map((n) => f.config_path + n)
            .filter(isFile);
        } catch {
          /* ignore */
        }
      }
      raw = paths.map((p) => readSafe(p) ?? "").join("\n");
    } else {
      raw = readSafe(f.config_path) ?? "";
    }
    return {
      source: "hook",
      path: f.config_path,
      text: stripCommentLines(expandTaskRefs(raw)),
    };
  });
}

const CONFIG_RE = new RegExp(
  "^(?:" +
    [
      "package\\.json",
      "jest\\.(?:config|setup)\\.[cm]?[jt]s",
      "setupTests\\.[jt]sx?",
      "playwright(?:\\.[\\w-]+)?\\.config\\.[cm]?[jt]s",
      "cypress\\.config\\.[cm]?[jt]s",
      "cypress\\.json",
      "vitest\\.config\\.[cm]?[jt]s",
      "pytest\\.ini",
      "pyproject\\.toml",
      "setup\\.cfg",
      "tox\\.ini",
      "\\.flake8",
      "requirements[\\w.-]*\\.txt",
      "build\\.gradle(?:\\.kts)?",
      "settings\\.gradle(?:\\.kts)?",
      "gradle\\.properties",
      "pom\\.xml",
      "\\.bazelrc",
      "\\.golangci\\.(?:ya?ml|toml|json)",
      "eslint\\.config\\.[cm]?[jt]s",
      "\\.eslintrc(?:\\.\\w+)?",
      "\\.?ruff\\.toml",
      "\\.rubocop\\.yml",
      "\\.?clippy\\.toml",
      "Cargo\\.toml",
      "\\.jscpd\\.json",
      "\\.?knip\\.(?:json|jsonc|ts|js)",
      "detekt[\\w-]*\\.ya?ml",
      "\\.?pylintrc",
    ].join("|") +
    ")$",
);
const MAX_CONFIGS = 500;

function configSources() {
  return trackedFiles()
    .filter((p) => !VENDORED_RE.test(p) && CONFIG_RE.test(base(p)))
    .slice(0, MAX_CONFIGS)
    .map((p) => ({ source: "config", path: p, text: readSafe(p) ?? "" }));
}

const WINDOW_DAYS = 90;
const MAX_COMMITS = 5000;

export const AGENT_IDENTITIES = [
  ["claude", /noreply@anthropic\.com|\bclaude\[bot\]/i],
  [
    "copilot",
    /copilot-swe-agent\[bot\]|\d+\+Copilot@users\.noreply\.github\.com/i,
  ],
  ["cursor", /cursoragent@cursor\.com|\bcursor\[bot\]/i],
  ["codex", /chatgpt-codex-connector\[bot\]/i],
  ["devin", /devin-ai-integration\[bot\]/i],
  ["jules", /google-labs-jules\[bot\]/i],
  ["amazon-q", /amazon-q-developer\[bot\]|\bAmazon Q\b/i],
  ["aider", /noreply@aider\.chat|\(aider\)/i],
  ["openhands", /openhands@all-hands\.dev|\bopenhands(?:-agent|\[bot\])/i],
];
const GENERATED_WITH_RE = /Generated with \[?Claude Code\]?/i;
export const DEP_BOT_RE =
  /\b(?:dependabot(?:-preview)?|renovate|github-actions)\[bot\]|bot@renovateapp\.com/i;

export function commitAgents(author, body) {
  const ids = [
    author,
    ...[...body.matchAll(/^co-authored-by:\s*(.+)$/gim)].map((m) => m[1]),
  ];
  const found = AGENT_IDENTITIES.filter(([, re]) =>
    ids.some((s) => re.test(s)),
  ).map(([a]) => a);
  if (GENERATED_WITH_RE.test(body) && !found.includes("claude"))
    found.push("claude");
  return found;
}

function readCommits(...range) {
  const out =
    git(
      "log",
      "--no-merges",
      `--max-count=${MAX_COMMITS}`,
      "--format=%H%x1f%cI%x1f%an <%ae>%x1f%B%x1e",
      ...range,
    ) ?? "";
  return out
    .split("\x1e")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((rec) => {
      const [sha, date, author, body = ""] = rec.split("\x1f");
      return { sha: sha.slice(0, 7), date, author, body };
    });
}

function agentCommits() {
  const latest = Number(git("log", "-1", "--format=%ct"));
  const empty = {
    by_agent: {},
    sample: [],
    truncated: false,
    older_agent_commit: null,
  };
  if (!latest)
    return {
      latest_commit_iso: null,
      window_days: WINDOW_DAYS,
      window_start_iso: null,
      commits_in_window: 0,
      bot_commits_excluded: 0,
      agent_commits_in_window: 0,
      agent_share_percent: 0,
      ...empty,
    };
  const iso = (secs) =>
    new Date(secs * 1000).toISOString().replace(/\.\d+Z$/, "Z");
  const start = iso(latest - WINDOW_DAYS * 86400);
  const all = readCommits(`--since=${start}`);
  const commits = all.filter((c) => !DEP_BOT_RE.test(c.author));
  const byAgent = {};
  const sample = [];
  let marked = 0;
  for (const c of commits) {
    const agents = commitAgents(c.author, c.body);
    if (!agents.length) continue;
    marked++;
    for (const a of agents) byAgent[a] = (byAgent[a] ?? 0) + 1;
    if (sample.length < 3) sample.push({ sha: c.sha, date: c.date, agents });
  }
  let older = null;
  if (!marked) {
    const hit = readCommits(`--until=${start}`).find(
      (c) =>
        !DEP_BOT_RE.test(c.author) && commitAgents(c.author, c.body).length,
    );
    if (hit)
      older = {
        sha: hit.sha,
        date: hit.date,
        agents: commitAgents(hit.author, hit.body),
      };
  }
  return {
    latest_commit_iso: iso(latest),
    window_days: WINDOW_DAYS,
    window_start_iso: start,
    commits_in_window: commits.length,
    bot_commits_excluded: all.length - commits.length,
    agent_commits_in_window: marked,
    agent_share_percent: commits.length
      ? Math.round((marked / commits.length) * 100)
      : 0,
    by_agent: byAgent,
    sample,
    truncated: all.length >= MAX_COMMITS,
    older_agent_commit: older,
  };
}

export const CI_AGENTS = [
  [
    "claude",
    /anthropics\/claude-code(?:-base)?-action|(?<![\w-])claude[ \t]+(?:-p|--print)\b/,
  ],
  [
    "cursor",
    /(?<![\w-])cursor-agent\b[^\n]*(?:\s-p|--print)\b|cursor\.com\/install/,
  ],
  ["codex", /openai\/codex-action|(?<![\w-])codex[ \t]+exec\b/],
  [
    "gemini",
    /google-github-actions\/run-gemini-cli|(?<![\w-])gemini[ \t]+(?:-p|--prompt)\b/,
  ],
  ["aider", /(?<![\w-])aider\b[^\n]*(?:--message|\s-m)\b/],
  ["opencode", /(?<![\w-])opencode[ \t]+run\b|sst\/opencode\/github/],
  ["openhands", /openhands[-_.]resolver/i],
  [
    "amazon-q",
    /(?<![\w-])q[ \t]+chat\b[^\n]*--no-interactive|amazon-q-developer-cli/,
  ],
];
const COPILOT_SETUP_RE = /(^|\/)copilot-setup-steps\.ya?ml$/;

function ciAgents(ci) {
  const out = [];
  for (const w of ci) {
    if (COPILOT_SETUP_RE.test(w.path))
      out.push({ agent: "copilot", path: w.path });
    for (const [agent, re] of CI_AGENTS)
      if (re.test(w.text)) out.push({ agent, path: w.path });
  }
  return out;
}

export const AUDIT_RUN_RE =
  /(?:^|[\s/"'])(?:audit|deterministic-report)\.mjs\b|(?:^|[\s"'])\/ai-repo-readiness-audit(?![\w/-])/m;

const BRIEFING_CHECKERS = [
  ["link", "lychee", /(?<![\w-])lychee(?![\w.])/],
  ["link", "markdown-link-check", /markdown-link-check/],
  ["link", "linkinator", /linkinator/],
  ["link", "remark-validate-links", /remark-validate-links/],
  ["command", "runme", /(?<![\w-])runme[ \t]+run\b|stateful\/runme-action/],
  ["command", "pytest --doctest-glob", /--doctest-glob[= ]?["']?[^\s"']*\.md/],
  ["command", "pytest-markdown-docs", /pytest-markdown-docs|--markdown-docs\b/],
  ["command", "byexample", /(?<![\w-])byexample\b/],
  ["audit", "ai-repo-readiness-audit audit", AUDIT_RUN_RE],
];
const BRIEFING_RE = /\b(?:AGENTS|CLAUDE)\.md\b/;
const ROOT_MD_RE =
  /(?:^|[\s'"=,[(])(?:\.\/)?(?:\*\*\/)?\*\.(?:md|markdown)\b|(?:^|[\s'"=])\.\/?(?=[\s'"]|$)/m;
const VERIFIES_RE =
  /\b(?:execSync|execFileSync|spawnSync|exec|execFile|spawn|child_process|subprocess|os\.system|existsSync|accessSync|os\.path\.exists|fetch|requests\.(?:get|head)|curl|wget)\b|\.exists\(\)|(?:\btest|\[\[?)[ \t]+-[efd]\b/;
const SCRIPT_RE =
  /(?:^|[\s"'=])(?:\.\/)?([\w.-]+(?:\/[\w.-]+)*\.(?:mjs|cjs|js|ts|py|sh|rb))\b/g;

function stepBlock(lines, i) {
  if (/^#\s*(?:expanded\b|lint-staged:)/.test(lines[i])) return lines[i];
  let s = i;
  while (s > 0 && !/^\s*-\s/.test(lines[s])) s--;
  const indent = lines[s].search(/\S/);
  let e = i + 1;
  while (
    e < lines.length &&
    (lines[e].trim() === "" || lines[e].search(/\S/) > indent)
  )
    e++;
  return lines.slice(s, e).join("\n");
}

function coversBriefing(block, source) {
  if (BRIEFING_RE.test(block) || ROOT_MD_RE.test(block)) return true;
  const files = block.match(/^\s*files\s*:\s*["']?([^"'\n]+)/m);
  if (files) {
    try {
      return ["AGENTS.md", "CLAUDE.md"].some((f) =>
        new RegExp(files[1].trim()).test(f),
      );
    } catch {
      return false;
    }
  }
  if (/lycheeverse\/lychee-action/.test(block))
    return !/^\s*args\s*:/m.test(block);
  if (/github-action-markdown-link-check/.test(block))
    return !/^\s*(?:folder-path|file-path)\s*:/m.test(block);
  return source === "hook" && /^\s*-\s*id\s*:/m.test(block);
}

function briefingChecks(sources) {
  const hits = new Map();
  const add = (h) => {
    const key = `${h.tool}\0${h.path}`;
    const prev = hits.get(key);
    if (prev) prev.covers_briefing ||= h.covers_briefing;
    else hits.set(key, h);
  };
  const texts = (s) => [
    s.text
      .split(/\r?\n/)
      .filter((l) => !/^# expanded (?:remote )?include /.test(l)),
    ...(s.includes ?? []).map(({ text }) =>
      stripCommentLines(text).split(/\r?\n/),
    ),
  ];
  for (const s of sources)
    for (const lines of texts(s)) {
      lines.forEach((line, i) => {
        for (const [kind, tool, re] of BRIEFING_CHECKERS) {
          if (re.test(line))
            add({
              kind,
              tool,
              source: s.source,
              path: s.path,
              covers_briefing:
                kind === "audit" ||
                coversBriefing(stepBlock(lines, i), s.source),
            });
        }
        for (const [, script] of line.matchAll(SCRIPT_RE)) {
          if (AUDIT_RUN_RE.test(` ${script}`) || !isFile(script)) continue;
          const body = readSafe(script) ?? "";
          if (!BRIEFING_RE.test(body) || !VERIFIES_RE.test(body)) continue;
          add({
            kind: "command",
            tool: `script ${script}`,
            source: s.source,
            path: s.path,
            covers_briefing: true,
          });
        }
      });
    }
  return [...hits.values()];
}

const LOOP_SIGNALS = {
  caching: [
    ["actions/cache", /actions\/cache(?:\/restore|\/save)?@/],
    [
      "CI cache key",
      /^\s*-?\s*cache\s*:(?!\s*false\b)|\b(?:save|restore)_cache\b/m,
      /\.ya?ml$/,
    ],
    ["buildx cache-from", /cache-from\b/],
    [
      "Gradle build cache",
      /org\.gradle\.caching\s*=\s*true|--build-cache\b|gradle\/actions\/setup-gradle|gradle\/gradle-build-action/,
    ],
    ["Bazel remote cache", /--(?:remote|disk)_cache\b/],
    ["sccache", /sccache/],
    ["ccache", /(?<![\w-])ccache\b/],
    ["rust-cache", /Swatinem\/rust-cache/],
  ],
  timing: [
    ["dorny/test-reporter", /dorny\/test-reporter/],
    ["action-junit-report", /mikepenz\/action-junit-report/],
    ["publish-unit-test-result", /publish-unit-test-result-action/],
    ["GitLab junit report", /^\s*junit\s*:\s*\S/m, /^\.gitlab-ci\.ya?ml$/],
    ["pytest --durations", /--durations(?:=|\s+)\d+/],
    [
      "Gradle build scans",
      /(?<![\w-])--scan\b|com\.gradle\.(?:develocity|enterprise)/,
    ],
    [
      "Datadog CI Visibility",
      /datadog-ci[ \t]+junit|DD_CIVISIBILITY|test-visibility-github-action/,
    ],
    ["BuildPulse", /buildpulse/i],
    ["Trunk", /trunk-io\/analytics-uploader|trunk[ \t]+flakytests/],
  ],
  flaky: [
    ["jest retryTimes", /\bretryTimes\b/],
    [
      "test retries",
      /\bretries["']?\s*:\s*(?!0\b)[^\s,}]/,
      /^(?:playwright|cypress)(?:\.[\w-]+)?\.(?:config\.[cm]?[jt]s|json)$/,
    ],
    ["pytest-rerunfailures", /pytest-rerunfailures|--reruns\b/],
    ["Gradle test-retry", /org\.gradle\.test-retry/],
    ["Surefire rerun", /rerunFailingTestsCount/],
    ["gotestsum --rerun-fails", /--rerun-fails\b/],
    ["quarantine", /quarantin/i],
  ],
};
const JUNIT_RE = /--junitxml\b|jest-junit|--reporter[= ]junit/;

function loopSpeed(sources) {
  const out = { caching: [], timing: [], flaky: [], junit_output: [] };
  const add = (cat, signal, path) => {
    if (
      out[cat].length < 5 &&
      !out[cat].some((h) => h.signal === signal && h.path === path)
    )
      out[cat].push({ signal, path });
  };
  for (const s of sources) {
    for (const [cat, signals] of Object.entries(LOOP_SIGNALS)) {
      for (const [signal, re, file] of signals) {
        if ((!file || file.test(base(s.path))) && re.test(s.text))
          add(cat, signal, s.path);
      }
    }
    if (JUNIT_RE.test(s.text) && out.junit_output.length < 5)
      out.junit_output.push(s.path);
  }
  const tracked = trackedFiles();
  for (const [name, signal] of [
    ["nx.json", "Nx cache"],
    ["turbo.json", "Turborepo cache"],
  ])
    if (tracked.includes(name)) add("caching", signal, name);
  const quarantine = tracked.find(
    (p) => !VENDORED_RE.test(p) && /quarantin/i.test(base(p)),
  );
  if (quarantine) add("flaky", "quarantine list", quarantine);
  return out;
}

export const HEALTH_AREAS = [
  "complexity",
  "duplication",
  "unused_code",
  "unused_deps",
];

const HEALTH_PLATFORMS = [
  [
    "SonarQube/SonarCloud",
    /(^|\/)sonar-project\.properties$/,
    /sonarqube-scan-action|sonarcloud-github-action|(?<![\w-])sonar-scanner\b|sonar:sonar|gradlew?[ \t]+sonar(?:qube)?\b/i,
  ],
  ["Code Climate", /(^|\/)\.codeclimate\.ya?ml$/, null],
  ["Codacy", /(^|\/)\.codacy\.ya?ml$/, /codacy-analysis-cli-action/],
  ["DeepSource", /(^|\/)\.deepsource\.toml$/, null],
  [
    "Qlty",
    /(^|\/)\.qlty\/qlty\.toml$/,
    /qltysh\/qlty-action|(?<![\w-])qlty[ \t]+check\b/,
  ],
];
const PLATFORM_AREAS = ["complexity", "duplication"];

// golangci-lint enables `unused`, RuboCop its Metrics cops and pylint
// `duplicate-code` by default.
const ESLINT_CFG =
  /^(?:eslint\.config\.[cm]?[jt]s|\.eslintrc(?:\.\w+)?|package\.json)$/;
const JVM_BUILD = /^(?:pom\.xml|build\.gradle(?:\.kts)?)$/;
const ANALYZERS = [
  [
    "eslint complexity",
    ["complexity"],
    "node",
    /["']?complexity["']?\s*:\s*\[?\s*["']?(?:error|warn|[12])\b/,
    /(?<![\w-])eslint\b/,
    ESLINT_CFG,
  ],
  [
    "eslint-plugin-sonarjs",
    ["complexity"],
    "node",
    /eslint-plugin-sonarjs|\bsonarjs\b/,
    /(?<![\w-])eslint\b/,
    ESLINT_CFG,
  ],
  [
    "ruff C90 / mccabe",
    ["complexity"],
    "python",
    /["']C90\d?["']|\bC901\b|max-complexity/,
    /\bruff\b|\bflake8\b/,
    /^(?:\.?ruff\.toml|pyproject\.toml|setup\.cfg|tox\.ini|\.flake8)$/,
  ],
  [
    "radon / xenon",
    ["complexity"],
    "python",
    /(?<![\w-])(?:radon|xenon)\b/,
    null,
    null,
  ],
  [
    "golangci complexity",
    ["complexity"],
    "go",
    /\b(?:gocyclo|gocognit|cyclop)\b/,
    /golangci-lint/,
    /^\.golangci\./,
  ],
  [
    "golangci dupl",
    ["duplication"],
    "go",
    /\bdupl\b/,
    /golangci-lint/,
    /^\.golangci\./,
  ],
  ["golangci-lint unused", ["unused_code"], "go", /golangci-lint/, null, null],
  [
    "clippy cognitive_complexity",
    ["complexity"],
    "rust",
    /cognitive[_-]complexity/,
    /clippy/,
    /^(?:\.?clippy\.toml|Cargo\.toml)$/,
  ],
  [
    "PMD",
    ["complexity"],
    "jvm",
    /(?<![\w-])pmd(?:Main|Test)?\b(?!\.)|maven-pmd-plugin/,
    /pmd|gradlew?\b|mvnw?\b/,
    JVM_BUILD,
  ],
  [
    "PMD CPD",
    ["duplication"],
    "jvm",
    /(?<![\w-])cpd(?:Check)?\b|pmd:cpd/,
    /cpd|gradlew?\b|mvnw?\b/,
    JVM_BUILD,
  ],
  [
    "Checkstyle",
    ["complexity"],
    "jvm",
    /checkstyle/i,
    /checkstyle|gradlew?\b|mvnw?\b/,
    JVM_BUILD,
  ],
  [
    "detekt",
    ["complexity"],
    "jvm",
    /\bdetekt\b/,
    /detekt|gradlew?\b/,
    /^(?:detekt[\w-]*\.ya?ml|build\.gradle(?:\.kts)?)$/,
  ],
  [
    "RuboCop Metrics",
    ["complexity"],
    "ruby",
    /Metrics\/|rubocop|AllCops/,
    /rubocop/,
    /^\.rubocop\.yml$/,
  ],
  [
    "pylint duplicate-code",
    ["duplication"],
    "python",
    /duplicate-code|R0801|(?<![\w-])pylint\b/,
    /pylint/,
    /^(?:\.?pylintrc|pyproject\.toml|setup\.cfg)$/,
  ],
  ["jscpd", ["duplication"], null, /jscpd/, /jscpd/, /^\.jscpd\.json$/],
  [
    "knip",
    ["unused_code", "unused_deps"],
    "node",
    /(?<![\w-])knip\b/,
    /(?<![\w-])knip\b/,
    /^\.?knip\./,
  ],
  ["ts-prune", ["unused_code"], "node", /ts-prune/, null, null],
  ["vulture", ["unused_code"], "python", /(?<![\w-])vulture\b/, null, null],
  ["depcheck", ["unused_deps"], "node", /(?<![\w-])depcheck\b/, null, null],
  ["deptry", ["unused_deps"], "python", /(?<![\w-])deptry\b/, null, null],
  [
    "cargo-machete / cargo-udeps",
    ["unused_deps"],
    "rust",
    /cargo[- ](?:machete|udeps)/,
    null,
    null,
  ],
];
const RUNS_PRE_COMMIT_RE =
  /pre-commit\/action|pre-commit[ \t]+run|prek[ \t]+run|lefthook[ \t]+run/;
const MAX_ANALYZER_HITS = 30;

function projectsOf(inventory) {
  const list = inventory?.projects?.list ?? [];
  if (list.length)
    return list.map((p) => ({ dir: p.dir, ecosystems: p.ecosystems }));
  const ecos = (inventory?.ecosystems?.detected ?? [])
    .map((e) => e.name)
    .filter((e) => e !== "shell" && e !== "terraform");
  return ecos.length ? [{ dir: ".", ecosystems: ecos }] : [];
}

function hostedPlatforms(online) {
  const h = online?.hosted_checks;
  if (h?.status !== "answered") return [];
  return h.apps
    .filter((a) => a.kind === "code-health")
    .map((a) => ({
      name: a.name,
      path: null,
      scope: ".",
      hosted: { checks: a.checks, seen_on: a.seen_on },
    }));
}

function codeHealth(ci, hooks, configs, projects, online) {
  const prCi = ci.filter((w) => w.on_pr);
  const prRunsHooks = prCi.some((w) => RUNS_PRE_COMMIT_RE.test(w.text));
  const runsOnPr = (re) =>
    prCi.some((w) => re.test(w.text)) ||
    (prRunsHooks && hooks.some((h) => re.test(h.text)));
  const tracked = trackedFiles();

  const platforms = [];
  for (const [name, file, ciRe] of HEALTH_PLATFORMS) {
    const cfg = tracked.find((p) => file.test(p));
    const run = ciRe && ci.find((w) => ciRe.test(w.text));
    if (cfg)
      platforms.push({
        name,
        path: cfg,
        scope: dirOf(cfg.replace(/\.qlty\//, "")),
      });
    else if (run) platforms.push({ name, path: run.path, scope: "." });
  }
  platforms.push(...hostedPlatforms(online));

  const analyzers = [];
  for (const [name, areas, ecosystem, re, runner, cfgFile] of ANALYZERS) {
    for (const s of [...ci, ...hooks, ...configs]) {
      if (s.source === "config" && !cfgFile?.test(base(s.path))) continue;
      if (!re.test(s.text)) continue;
      const onPr =
        s.source === "ci"
          ? s.on_pr
          : s.source === "hook"
            ? prRunsHooks
            : runsOnPr(runner ?? re);
      const scope = s.source === "config" ? dirOf(s.path) : ".";
      analyzers.push({
        name,
        areas,
        ecosystem,
        source: s.source,
        path: s.path,
        scope,
        on_pr: onPr,
      });
    }
  }

  const apps = projects.map((p) => {
    const areas = new Set();
    const onPr = new Set();
    for (const pf of platforms)
      if (within(pf.scope, p.dir))
        for (const a of PLATFORM_AREAS) {
          areas.add(a);
          onPr.add(a);
        }
    for (const a of analyzers) {
      if (
        !within(a.scope, p.dir) ||
        (a.ecosystem && !p.ecosystems.includes(a.ecosystem))
      )
        continue;
      for (const area of a.areas) {
        areas.add(area);
        if (a.on_pr) onPr.add(area);
      }
    }
    const order = (s) => HEALTH_AREAS.filter((a) => s.has(a));
    return {
      dir: p.dir,
      ecosystems: p.ecosystems,
      areas: order(areas),
      areas_on_pr: order(onPr),
    };
  });
  return { platforms, analyzers: analyzers.slice(0, MAX_ANALYZER_HITS), apps };
}

const ENTRY_POINTS = {
  node: (f) => {
    let pkg;
    try {
      pkg = JSON.parse(f.read("package.json") ?? "");
    } catch {
      return null;
    }
    if (pkg?.bin) return "package.json bin";
    const s = Object.keys(pkg?.scripts ?? {}).find((k) =>
      /^(?:start|dev|serve)$/.test(k),
    );
    return s ? `package.json scripts.${s}` : null;
  },
  python: (f) =>
    f.find(
      /^(?:__main__|manage|app|main|wsgi|asgi)\.py$|^src\/[\w-]+\/__main__\.py$/,
    ) ??
    (/^\[(?:project|tool\.poetry)\.scripts\]/m.test(
      f.read("pyproject.toml") ?? "",
    )
      ? "pyproject.toml scripts"
      : null) ??
    (/console_scripts/.test(
      (f.read("setup.py") ?? "") + (f.read("setup.cfg") ?? ""),
    )
      ? "console_scripts"
      : null),
  go: (f) => f.find(/^main\.go$|^cmd\/.+\.go$/),
  rust: (f) =>
    f.find(/^src\/main\.rs$|^src\/bin\//) ??
    (/^\[\[bin\]\]/m.test(f.read("Cargo.toml") ?? "")
      ? "Cargo.toml [[bin]]"
      : null),
  jvm: (f) => {
    const re =
      /org\.springframework\.boot|com\.android\.application|mainClass|^\s*(?:id\s*\(?\s*["']application["']|application\b)/m;
    const build = ["build.gradle", "build.gradle.kts", "pom.xml"].find((n) =>
      re.test(f.read(n) ?? ""),
    );
    return build ? `${build} application` : null;
  },
  dotnet: (f) =>
    f.find(/^[^/]+\.(?:cs|fs|vb)proj$/, (t) =>
      /<OutputType>\s*(?:Win)?Exe|Microsoft\.NET\.Sdk\.Web/.test(t),
    ),
  ruby: (f) => f.find(/^config\.ru$|^bin\/rails$|^exe\//),
  php: (f) => f.find(/^artisan$|^public\/index\.php$|^bin\/console$/),
  elixir: (f) =>
    /\bmod:\s*\{/.test(f.read("mix.exs") ?? "")
      ? "mix.exs application mod"
      : null,
  swift: (f) =>
    /\.executable(?:Target)?\(/.test(f.read("Package.swift") ?? "")
      ? "Package.swift executable"
      : f.find(/^[^/]+\.xcodeproj\//),
  cpp: (f) =>
    /add_executable\s*\(/.test(f.read("CMakeLists.txt") ?? "")
      ? "CMakeLists.txt add_executable"
      : null,
  zig: (f) =>
    /addExecutable\s*\(/.test(f.read("build.zig") ?? "")
      ? "build.zig addExecutable"
      : null,
};

export function appEntryPoint(project, files = trackedFiles()) {
  const prefix = project.dir === "." ? "" : project.dir + "/";
  const rel = files
    .filter((p) => p.startsWith(prefix) && !VENDORED_RE.test(p))
    .map((p) => p.slice(prefix.length));
  const f = {
    read: (name) => readSafe(prefix + name),
    find: (re, test) => {
      const hit = rel.find(
        (p) => re.test(p) && (!test || test(readSafe(prefix + p) ?? "")),
      );
      return hit ? prefix + hit : null;
    },
  };
  for (const eco of project.ecosystems) {
    const hit = ENTRY_POINTS[eco]?.(f);
    if (hit) return hit;
  }
  return f.find(/^(?:Dockerfile|Containerfile)(?:\.[\w.-]+)?$/);
}

export const ERROR_TRACKERS = [
  ["Sentry", /sentry/i],
  ["Bugsnag", /bugsnag/i],
  ["Rollbar", /rollbar/i],
  ["Honeybadger", /honeybadger/i],
  ["Raygun", /raygun/i],
  ["Airbrake", /airbrake/i],
  ["AppSignal", /appsignal/i],
  ["Crashlytics", /crashlytics/i],
  ["Datadog", /dd-trace|ddtrace|@datadog\/browser-(?:rum|logs)/i],
  ["New Relic", /newrelic|new_relic/i],
];
const TRACKER_FILE_RE =
  /^(?:package\.json|requirements[\w.-]*\.txt|pyproject\.toml|setup\.(?:py|cfg)|Pipfile|go\.mod|Cargo\.toml|Gemfile|[\w.-]+\.gemspec|composer\.json|mix\.exs|pom\.xml|build\.gradle(?:\.kts)?|[\w.-]+\.(?:cs|fs|vb)proj|Package\.swift|Podfile|sentry\.properties|\.sentryclirc|sentry\.[\w.-]+\.config\.[cm]?[jt]s|newrelic\.(?:js|yml|ini)|appsignal\.(?:yml|exs)|honeybadger\.yml)$/;
const TICKET_RE =
  /\b(?:jira|linear|github issues?|tickets?|issue tracker|azure boards)\b/i;
const MAX_DOCS = 300;

function errorTracking(ci, projects) {
  const files = trackedFiles();
  const trackerFiles = files.filter(
    (p) => TRACKER_FILE_RE.test(base(p)) && !VENDORED_RE.test(p),
  );
  const apps = projects.map((p) => {
    const trackers = [];
    for (const path of trackerFiles.filter((f) => dirOf(f) === p.dir)) {
      const text = readSafe(path) ?? "";
      for (const [name, re] of ERROR_TRACKERS)
        if (re.test(text) && !trackers.some((t) => t.name === name))
          trackers.push({ name, path });
    }
    return { dir: p.dir, entry_point: appEntryPoint(p, files), trackers };
  });

  const integrations = [];
  for (const path of files
    .filter((p) => p.endsWith(".tf") && !VENDORED_RE.test(p))
    .slice(0, MAX_CONFIGS)) {
    const text = readSafe(path) ?? "";
    if (
      /sentry_issue_alert/.test(text) &&
      /jira|github|linear|azure_devops/i.test(text)
    )
      integrations.push({ kind: "terraform", path });
  }
  for (const w of ci) {
    if (
      /failure\(\)|when:\s*on_failure/.test(w.text) &&
      /gh[ \t]+issue[ \t]+create|issues\.create|create-an-issue|create-issue/i.test(
        w.text,
      )
    )
      integrations.push({ kind: "workflow", path: w.path });
  }
  const tracker = new RegExp(
    ERROR_TRACKERS.map(([, re]) => re.source).join("|"),
    "i",
  );
  for (const path of files
    .filter(
      (p) =>
        /\.mdx?$/i.test(p) &&
        !VENDORED_RE.test(p) &&
        !isArmOutput(p) &&
        !isEngineCopy(p),
    )
    .slice(0, MAX_DOCS)) {
    const lines = (readSafe(path) ?? "").split("\n");
    const i = lines.findIndex((l) => tracker.test(l) && TICKET_RE.test(l));
    if (i !== -1) integrations.push({ kind: "docs", path: `${path}:${i + 1}` });
  }
  return { apps, integrations: integrations.slice(0, 10) };
}

const RESULT_RE = /^docs\/ai-native-audit[^/]*\.json$/;
const MAX_VERSIONS = 100;

function readinessRuns(ci) {
  const runs = ci
    .filter((w) => AUDIT_RUN_RE.test(w.text))
    .map((w) => ({
      path: w.path,
      events: w.events,
      recurring: w.events.some((e) =>
        ["schedule", "push", "pull_request", "merge_group"].includes(e),
      ),
    }));
  const results = trackedFiles()
    .filter((p) => RESULT_RE.test(p))
    .map((path) => ({
      path,
      versions: Number(
        git(
          "rev-list",
          "--count",
          `--max-count=${MAX_VERSIONS}`,
          "HEAD",
          "--",
          literal(path),
        ) ?? 0,
      ),
    }));
  return { runs, results };
}

export function buildMomentum(facts) {
  const ci = ciSources(facts.guardrails?.ci_workflows);
  const hooks = hookSources(facts.guardrails?.pre_commit);
  const configs = configSources();
  const projects = projectsOf(facts.inventory);
  return {
    agent_commits: agentCommits(),
    ci_agents: ciAgents(ci),
    briefing_checks: briefingChecks([...ci, ...hooks]),
    loop_speed: loopSpeed([...ci, ...hooks, ...configs]),
    code_health: codeHealth(ci, hooks, configs, projects, facts.online),
    test_overlap: buildTestOverlap(facts),
    error_tracking: errorTracking(ci, projects),
    readiness_runs: readinessRuns(ci),
  };
}
