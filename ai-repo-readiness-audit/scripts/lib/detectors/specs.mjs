import { isDir, listDir, readSafe, toPosix } from "./utils.mjs";

export const SPEC_DIR_CANDIDATES = [
  "docs/specs",
  "docs/spec",
  "specs",
  "spec",
  ".specs",
];

const KIRO_ROOT = ".kiro/specs";
const OPENSPEC_ROOT = "openspec";
const OPENSPEC_DIRS = ["openspec/specs", "openspec/changes"];

const subdirs = (dir) => {
  try {
    return listDir(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
};

export function specDirs(root, tool) {
  if (tool === "openspec") {
    return OPENSPEC_DIRS.flatMap((d) =>
      subdirs(d)
        .filter((n) => n !== "archive")
        .map((n) => `${d}/${n}`),
    );
  }
  return subdirs(root).map((n) => toPosix(`${root}/${n}`));
}

function hasMarkdown(dir) {
  try {
    return listDir(dir, { withFileTypes: true }).some(
      (e) =>
        (e.isFile() && /\.md$/i.test(e.name)) ||
        (e.isDirectory() &&
          listDir(`${dir}/${e.name}`).some((f) => /\.md$/i.test(f))),
    );
  } catch {
    return false;
  }
}

function looksLiatrio(dirs) {
  return dirs.some((d) => {
    if (/^\d+-spec-/.test(d.split("/").pop())) return true;
    try {
      return listDir(d).some((f) => /^\d+-(spec|tasks)-.*\.md$/i.test(f));
    } catch {
      return false;
    }
  });
}

const BUILT_IN_SEARCHED = ["docs/specs", "specs", KIRO_ROOT, OPENSPEC_ROOT];

function configuredTool(root, dirs) {
  if (root === KIRO_ROOT) return "kiro";
  if (root === OPENSPEC_ROOT) return "openspec";
  if (root === "specs" && isDir(".specify")) return "spec-kit";
  return looksLiatrio(dirs) ? "liatrio" : "generic";
}

function searchedSpecPaths(entry) {
  const configured = entry?.paths ?? [];
  if (entry?.replace) return [...configured];
  return [
    ...configured,
    ...BUILT_IN_SEARCHED.filter((d) => !configured.includes(d)),
  ];
}

function makeFound(searched) {
  return (root, subdirCount, tool, source) => ({
    detected: true,
    root,
    subdir_count: subdirCount,
    tool,
    source,
    searched,
  });
}

function markdownSpecDirs(dir, tool = null) {
  return specDirs(dir, tool).filter(hasMarkdown);
}

function detectFromConfigured(configured, found) {
  for (const dir of configured) {
    if (!isDir(dir)) continue;
    const dirs = markdownSpecDirs(
      dir,
      dir === OPENSPEC_ROOT ? "openspec" : null,
    );
    if (dirs.length)
      return found(dir, dirs.length, configuredTool(dir, dirs), "config");
  }
  return null;
}

function detectFromBuiltInCandidates(found) {
  for (const dir of SPEC_DIR_CANDIDATES) {
    if (!isDir(dir)) continue;
    const dirs = markdownSpecDirs(dir);
    if (dirs.length < 2) continue;
    return found(dir, dirs.length, configuredTool(dir, dirs), "built-in");
  }
  return null;
}

function detectFromBuiltInTools(found) {
  const kiro = specDirs(KIRO_ROOT, "kiro");
  if (kiro.length) return found(KIRO_ROOT, kiro.length, "kiro", "built-in");
  if (isDir(".specify")) {
    const kit = specDirs("specs", "spec-kit");
    if (kit.length) return found("specs", kit.length, "spec-kit", "built-in");
  }
  const open = specDirs(OPENSPEC_ROOT, "openspec");
  if (open.length)
    return found(OPENSPEC_ROOT, open.length, "openspec", "built-in");
  return null;
}

function undetectedSpecs(searched) {
  return {
    detected: false,
    root: null,
    subdir_count: 0,
    tool: null,
    source: null,
    searched,
  };
}

export function detectSpecs(paths = {}) {
  const entry = paths.specs;
  const configured = entry?.paths ?? [];
  const searched = searchedSpecPaths(entry);
  const found = makeFound(searched);
  const hit = detectFromConfigured(configured, found);
  if (hit) return hit;
  if (entry?.replace) return undetectedSpecs(searched);
  return (
    detectFromBuiltInCandidates(found) ??
    detectFromBuiltInTools(found) ??
    undetectedSpecs(searched)
  );
}

export const TOOL_SPEC_ROOTS = [
  KIRO_ROOT,
  "docs/superpowers/specs",
  "docs/superpowers/plans",
];
const MAX_TRACKED_LISTED = 20;

export function trackedSpecFiles(specs, paths = {}, tracked = []) {
  const candidates = [
    ...new Set(
      [
        ...(specs?.detected ? [specs.root] : []),
        ...(paths.specs?.paths ?? []),
        ...TOOL_SPEC_ROOTS,
      ].map((r) => toPosix(r).replace(/(.)\/+$/, "$1")),
    ),
  ];
  const roots = [];
  const files = [];
  for (const path of tracked) {
    const root = candidates.find(
      (r) => r === "." || path === r || path.startsWith(`${r}/`),
    );
    if (!root) continue;
    if (!roots.includes(root)) roots.push(root);
    files.push(path);
  }
  return {
    tracked_roots: roots,
    tracked_files: files.slice(0, MAX_TRACKED_LISTED),
    tracked_count: files.length,
  };
}

const SDD_WORD_RE = /(?<![\w.])SDD(?![\w.])/;
const HINT_RE = new RegExp(
  [
    String.raw`\bplan mode\b`,
    String.raw`\bplan(?:s|ning|ned)?\b`,
    String.raw`\bspec[- ](?:driven|first)\b`,
    String.raw`\bspec(?:s|ification|ifications)?\b`,
    String.raw`\bdesign (?:docs?|documents?|reviews?)\b`,
    String.raw`\btech(?:nical)? designs?\b`,
    String.raw`\bproposals?\b`,
    String.raw`\bRFCs?\b`,
    String.raw`\bADRs?\b`,
    String.raw`\barchitecture decision records?\b`,
    String.raw`\bPRDs?\b`,
    String.raw`\bacceptance criteria\b`,
    String.raw`\buser stor(?:y|ies)\b`,
    String.raw`\bwork items?\b`,
    String.raw`\btickets?\b`,
    String.raw`\bbacklogs?\b`,
    String.raw`\bepics?\b`,
    String.raw`\bstories\b`,
    String.raw`\bdesign first\b`,
    String.raw`\bscope (?:docs?|documents?)\b`,
    String.raw`\boutlin(?:e|es|ed|ing)\b[^.]{0,40}(?<![@\w/-])scope\b`,
    String.raw`\b(?:outlin(?:e|es|ed|ing)|(?<!\bof )(?<![@\w/-])scop(?:e|ing))\b[^.]{0,60}\b(?:before|first)\b`,
    String.raw`\bjira\b`,
    String.raw`\blinear\b`,
    String.raw`\bshortcut\b`,
    String.raw`\basana\b`,
    String.raw`\bazure boards\b`,
    String.raw`\btrello\b`,
    String.raw`\bclickup\b`,
    String.raw`\byoutrack\b`,
    String.raw`\bnotion\b`,
    String.raw`\bconfluence\b`,
    String.raw`\b(?:github|gitlab) (?:issues?|projects?|discussions?)\b`,
    String.raw`\b(?:reference|link)s?\b[^.]{0,20}\bissues?\b`,
    String.raw`\b(?:issues?|discussions?)\b[^.]{0,60}\b(?:before|first|start(?:s|ed|ing)?)\b`,
    String.raw`\b(?:before|first|start(?:s|ed|ing)?)\b[^.]{0,60}\b(?:issues?|discussions?)\b`,
  ].join("|"),
  "i",
);
const MAX_MENTIONS = 8;
const MAX_PER_FILE = 2;
const MAX_FILES = 400;
const PLANNING_SKIP_RE =
  /(?:^|\/)(?:node_modules|vendor|third_party|fixtures?|testdata|__snapshots__)\//i;
const OUTPUT_RE = /^docs\/ai-native-/;
const DOC_EXT_RE = /\.(?:md|mdx|mdc|markdown|rst|txt|adoc|asciidoc|org)$/i;
const RULES_FILE_RE = /(?:^|\/)\.(?:cursor|windsurf|cline)rules$/;
const TEMPLATE_RE =
  /(?:^|\/)\.github\/(?:ISSUE_TEMPLATE|DISCUSSION_TEMPLATE)\/[^/]+\.ya?ml$/i;
const BARE_KEY_DOC_RE = /(?:^|\/)(?:readme|contributing|development|hacking)$/i;
export const isPlanningDoc = (p) =>
  (DOC_EXT_RE.test(p) ||
    RULES_FILE_RE.test(p) ||
    TEMPLATE_RE.test(p) ||
    BARE_KEY_DOC_RE.test(p)) &&
  !PLANNING_SKIP_RE.test(p) &&
  !OUTPUT_RE.test(p);
const CHANGELOG_RE =
  /(?:^|\/)(?:change(?:s|log)|history|news|releases?|release[-_ ]?notes)(?:\.\w+)?$/i;
const docRank = (p) =>
  /^(?:\.github\/)?(?:readme|contributing|development|agents|claude)(?:\.\w+)?$/i.test(
    p,
  ) || RULES_FILE_RE.test(p)
    ? 0
    : /^(?:\.github|docs)\//i.test(p)
      ? 1
      : p.includes("/")
        ? 3
        : 2;
export const planningReadOrder = (paths) =>
  paths
    .filter((p) => isPlanningDoc(p) && !CHANGELOG_RE.test(p))
    .map((p, i) => [docRank(p), i, p])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
    .map((x) => x[2]);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function planningMentions(files, root) {
  const rootTail = root?.includes("/") ? "(?:/|(?![\\w-]))" : "/";
  const rootRe = root
    ? new RegExp(`(?<![\\w./-])${escapeRe(root)}${rootTail}`)
    : null;
  const out = [];
  const unique = [...new Set(files.filter(Boolean))];
  let read = 0;
  let tried = 0;
  for (const file of unique.slice(0, MAX_FILES)) {
    if (out.length >= MAX_MENTIONS) break;
    tried++;
    const content = readSafe(file);
    if (!content) continue;
    read++;
    let fenced = false;
    let inFile = 0;
    const lines = content.split(/\r?\n/);
    for (
      let i = 0;
      i < lines.length && out.length < MAX_MENTIONS && inFile < MAX_PER_FILE;
      i++
    ) {
      if (/^\s*(```|~~~)/.test(lines[i])) {
        fenced = !fenced;
        continue;
      }
      if (fenced) continue;
      const m =
        lines[i].match(SDD_WORD_RE) ??
        (rootRe && lines[i].match(rootRe)) ??
        lines[i].match(HINT_RE);
      if (m) {
        out.push({
          file,
          line: i + 1,
          match: m[0],
          text: lines[i].trim().slice(0, 120),
        });
        inFile++;
      }
    }
  }
  return {
    mentions: out,
    files_read: read,
    files_unread: unique.length - tried,
  };
}
