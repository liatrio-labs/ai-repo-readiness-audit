import { lstatSync } from "node:fs";
import { isArmOutput, isFile, readSafe, trackedFiles } from "./utils.mjs";
import { isEngineCopy } from "./not-source.mjs";
import { extractAgentRefs, extractMdLinks, resolveRef } from "./markdown.mjs";
import {
  DEV_PATTERNS,
  docRefDirs,
  docRoots,
  expandDocPaths,
  isUnder,
} from "./docs.mjs";

const DOC_DIRS = /^(docs?|documentation|\.github)\//;
const SKILL_ROOT =
  "(?:^|/)(?:\\.agents/|\\.claude/|\\.github/)skills/|^skills/";
const SKILL_DOC = new RegExp(
  `(?:${SKILL_ROOT}).*SKILL\\.md$|^\\.claude/(?:commands|agents)/.+\\.md$`,
);
const SKILL_REF = new RegExp(`(?:${SKILL_ROOT}).+\\.md$`);
const ENV_TEMPLATES = [
  ".env.example",
  ".env.sample",
  ".env.template",
  ".env.dist",
  "example.env",
];
const INSTRUCTION_FILES = [
  "CLAUDE.md",
  "GEMINI.md",
  ".github/copilot-instructions.md",
];
export const DOC_LIMIT = 300;
const DEV_NAME_PATTERNS = [...DEV_PATTERNS, /^hack/i];

const isSymlink = (p) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

export function agentDocFiles(
  agentsName,
  { devOnly = false, paths = {} } = {},
) {
  const out = new Set();
  const add = (p) => {
    if (
      out.size < DOC_LIMIT &&
      !isArmOutput(p) &&
      !isEngineCopy(p) &&
      isFile(p)
    )
      out.add(p);
  };
  if (agentsName) {
    add(agentsName);
    const text = readSafe(agentsName) ?? "";
    for (const ref of [
      ...extractAgentRefs(text, docRefDirs(paths)),
      ...extractMdLinks(text),
    ]) {
      if (/\.(md|markdown|rst|txt)$/i.test(ref))
        add(resolveRef(ref, agentsName));
    }
  }
  for (const p of INSTRUCTION_FILES) if (!isSymlink(p)) add(p);
  const devConfig = expandDocPaths(paths.dev_docs?.paths ?? []);
  for (const p of [
    ...devConfig,
    ...(devOnly ? [] : expandDocPaths(paths.arch_docs?.paths ?? [])),
  ])
    add(p);
  const roots = docRoots(paths);
  const depthUnder = (p) => {
    const root = roots.configured.find((r) => isUnder(p, r));
    if (root === p) return 1;
    if (root !== undefined)
      return (
        p.split("/").length - (root === "." ? 0 : root.split("/").length - 1)
      );
    if (roots.replace) return /^readme(\.\w+)?$/i.test(p) ? 1 : Infinity;
    return p.indexOf("/") === -1 || DOC_DIRS.test(p)
      ? p.split("/").length
      : Infinity;
  };
  const devName = (p) => {
    if (devConfig.includes(p)) return true;
    if (paths.dev_docs?.replace) return false;
    const name = p.slice(p.lastIndexOf("/") + 1).replace(/\.\w+$/, "");
    return DEV_NAME_PATTERNS.some((re) => re.test(name));
  };
  const inSkillRoot = (p) =>
    (paths.skills?.paths ?? []).some((r) => r !== "." && isUnder(p, r));
  const skillDoc = (p) =>
    SKILL_DOC.test(p) || (inSkillRoot(p) && /(^|\/)SKILL\.md$/.test(p));
  for (const p of trackedFiles()) {
    if (out.size >= DOC_LIMIT) break;
    if (!/\.(md|markdown|rst)$/i.test(p)) continue;
    if (skillDoc(p) || (!devOnly && (SKILL_REF.test(p) || inSkillRoot(p)))) {
      add(p);
      continue;
    }
    if (depthUnder(p) > 4) continue;
    if (!devOnly || devName(p)) add(p);
  }
  if (!devOnly) for (const p of ENV_TEMPLATES) add(p);
  return [...out];
}

export function scanLines(files, patterns, cap = 5) {
  const out = Object.fromEntries(Object.keys(patterns).map((k) => [k, []]));
  for (const file of files) {
    const lines = (readSafe(file) ?? "").split(/\r?\n/);
    lines.forEach((text, i) => {
      for (const [label, re] of Object.entries(patterns)) {
        if (out[label].length < cap && re.test(text))
          out[label].push({
            file,
            line: i + 1,
            text: text.trim().slice(0, 80),
          });
      }
    });
  }
  return out;
}

export const CI_DOC_PATTERNS = {
  read: /\bgh\s+run\b(?!\s+rerun)|\bgh\s+pr\s+checks\b|\bgh\s+workflow\s+(view|list)\b|\bglab\s+(ci|pipeline)\s+(status|view|list|trace|get)\b|\baz\s+pipelines\s+(runs|show)\b|\bcircleci\b/i,
  trigger:
    /\bgh\s+workflow\s+run\b|\bgh\s+run\s+rerun\b|\bglab\s+(ci|pipeline)\s+(run|retry)\b|\baz\s+pipelines\s+run\b|\bcircleci\b.*\btrigger\b/i,
  push_ci:
    /\bpush(es|ing)?\b.*(\bCI\b|\bchecks\b|pipeline|workflow)|(\bCI\b|pipeline|workflow).*\bpush(es|ed)?\b/i,
  push: /\bgit\s+push\b/,
  host_cli:
    /GitHub CLI|`gh`|\bgh\s+(pr|api|issue)\b|\bglab\b|\baz\s+(devops|repos)\b/,
  ci_mention:
    /\bCI\b|continuous integration|GitHub Actions|GitLab CI|Azure Pipelines|CircleCI|Jenkins|Buildkite/,
};

const CI_MCP_RE = /github|gitlab|azure-?devops|\bado\b/i;

const MANUAL_TRIGGERS = [
  ["github-actions", /^\s*-?\s*workflow_dispatch\b/m, "workflow_dispatch"],
  ["gitlab-ci", /^\s*when\s*:\s*manual\b/m, "when: manual"],
  ["azure-pipelines", /^trigger\s*:\s*none\b/m, "trigger: none"],
];

export function buildCiAccess(agentsName, ci, mcp, paths = {}) {
  const files = agentDocFiles(agentsName, { devOnly: true, paths });
  const { ci_mention, host_cli, ...docPatterns } = CI_DOC_PATTERNS;
  const instructions = [agentsName, ...INSTRUCTION_FILES].filter(
    (p) => p && files.includes(p),
  );
  const hits = {
    ...scanLines(files, docPatterns),
    ...scanLines(instructions, { ci_mention, host_cli }),
  };
  const manual = [];
  for (const w of [...ci.workflows, ...ci.other_provider_files]) {
    for (const [provider, re, kind] of MANUAL_TRIGGERS) {
      if (w.provider === provider && re.test(readSafe(w.path) ?? ""))
        manual.push({ path: w.path, kind });
    }
  }
  const servers = (mcp?.global_servers ?? [])
    .filter((s) => CI_MCP_RE.test(`${s.name} ${s.command ?? ""}`))
    .map((s) => s.name);
  return {
    files_scanned: files.length,
    files: files.slice(0, 20),
    read_commands: hits.read,
    trigger_commands: hits.trigger,
    push_ci_lines: hits.push_ci,
    push_lines: hits.push,
    host_cli_mentions: hits.host_cli,
    ci_mentions: hits.ci_mention,
    ci_mcp_servers: servers,
    manual_triggers: manual.slice(0, 10),
  };
}
