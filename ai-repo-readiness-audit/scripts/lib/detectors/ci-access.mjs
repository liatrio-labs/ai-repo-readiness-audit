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

function addDocCandidate(out, p) {
  if (out.size < DOC_LIMIT && !isArmOutput(p) && !isEngineCopy(p) && isFile(p))
    out.add(p);
}

function docDepthUnder(p, roots) {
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
}

function isDevDocName(p, devConfig, paths) {
  if (devConfig.includes(p)) return true;
  if (paths.dev_docs?.replace) return false;
  const name = p.slice(p.lastIndexOf("/") + 1).replace(/\.\w+$/, "");
  return DEV_NAME_PATTERNS.some((re) => re.test(name));
}

function inSkillRoot(p, paths) {
  return (paths.skills?.paths ?? []).some((r) => r !== "." && isUnder(p, r));
}

function isSkillDoc(p, paths) {
  return (
    SKILL_DOC.test(p) || (inSkillRoot(p, paths) && /(^|\/)SKILL\.md$/.test(p))
  );
}

function addAgentsNameDocs(out, agentsName, paths) {
  if (!agentsName) return;
  addDocCandidate(out, agentsName);
  const text = readSafe(agentsName) ?? "";
  for (const ref of [
    ...extractAgentRefs(text, docRefDirs(paths)),
    ...extractMdLinks(text),
  ]) {
    if (/\.(md|markdown|rst|txt)$/i.test(ref))
      addDocCandidate(out, resolveRef(ref, agentsName));
  }
}

function expandedConfigDocPaths(paths, devOnly) {
  const devConfig = expandDocPaths(paths.dev_docs?.paths ?? []);
  return {
    devConfig,
    docs: [
      ...devConfig,
      ...(devOnly ? [] : expandDocPaths(paths.arch_docs?.paths ?? [])),
    ],
  };
}

function isSkillRelatedDoc(p, paths, devOnly) {
  return (
    isSkillDoc(p, paths) ||
    (!devOnly && (SKILL_REF.test(p) || inSkillRoot(p, paths)))
  );
}

function trackedDocAction(p, { out, roots, devConfig, paths, devOnly }) {
  if (out.size >= DOC_LIMIT) return "break";
  if (!/\.(md|markdown|rst)$/i.test(p)) return "skip";
  if (isSkillRelatedDoc(p, paths, devOnly)) return "add";
  if (docDepthUnder(p, roots) > 4) return "skip";
  if (!devOnly || isDevDocName(p, devConfig, paths)) return "add";
  return "skip";
}

export function agentDocFiles(
  agentsName,
  { devOnly = false, paths = {} } = {},
) {
  const out = new Set();
  addAgentsNameDocs(out, agentsName, paths);
  for (const p of INSTRUCTION_FILES) if (!isSymlink(p)) addDocCandidate(out, p);
  const { devConfig, docs } = expandedConfigDocPaths(paths, devOnly);
  for (const p of docs) addDocCandidate(out, p);
  const roots = docRoots(paths);
  for (const p of trackedFiles()) {
    const action = trackedDocAction(p, {
      out,
      roots,
      devConfig,
      paths,
      devOnly,
    });
    if (action === "break") break;
    if (action === "add") addDocCandidate(out, p);
  }
  if (!devOnly) for (const p of ENV_TEMPLATES) addDocCandidate(out, p);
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
