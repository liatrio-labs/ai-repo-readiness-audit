import { execFileSync } from "node:child_process";
import { lstatSync, readlinkSync } from "node:fs";
import { posix } from "node:path";
import {
  findByName,
  insideRepo,
  isFile,
  isTracked,
  lineCount,
  listDir,
  readSafe,
  toPosix,
  trackedFiles,
} from "./utils.mjs";
import { currentContext } from "../runtime/context.mjs";
import { parseJsonc } from "./jsonc.mjs";
import {
  extractAgentRefs,
  extractAtRefs,
  extractSameRepoUrls,
  importedRefs,
  looksLikePath,
  resolveRef,
  countCodeFenceLines,
  findPlaceholders,
  codeBlocks,
  codeBlockSummary,
  outsideCodeBlocks,
  sectionUnder,
  near,
} from "./markdown.mjs";

// Claude Code expands `@path` imports, nested up to four hops, every session
// (https://code.claude.com/docs/en/memory, "Import additional files"), so
// they count toward AGENTS.md's length. Each file counts once. A ref
// that isn't a file in the repo (missing, outside, a folder, or prose like
// @octocat) adds nothing; one that looks like a path is listed as
// `file:line @ref`.
const IMPORT_HOPS = 4;
function importsOf(entry) {
  const imports = [];
  const unresolved = [];
  const seen = new Set([entry]);
  let level = [entry];
  for (let hop = 1; hop <= IMPORT_HOPS && level.length; hop++) {
    const next = [];
    for (const file of level) {
      for (const { ref, line } of importedRefs(readSafe(file) ?? "")) {
        const path = resolveRef(ref, file);
        if (seen.has(path)) continue;
        seen.add(path);
        if (!insideRepo(path) || !isFile(path)) {
          if (looksLikePath(ref)) unresolved.push(`${file}:${line} @${ref}`);
          continue;
        }
        imports.push({ path, lines: lineCount(path) ?? 0 });
        next.push(path);
      }
    }
    level = next;
  }
  return { imports, unresolved };
}

// How Claude Code loads AGENTS.md. Source:
// https://code.claude.com/docs/en/memory ("AGENTS.md", "Import additional files").
// It reads AGENTS.md directly (v2.1.277+) only when the directory has no
// CLAUDE.md or .claude/CLAUDE.md; otherwise it reads those, and AGENTS.md only
// through an `@AGENTS.md` import or a symlink.
export const CLAUDE_MD_FILES = ["CLAUDE.md", ".claude/CLAUDE.md"];
const NOT_LOADED = { via: null, exact: false, line: null };

// CLAUDE.md text as Claude Code reads it for imports: block-level HTML
// comments are stripped, and code spans and code blocks (fenced, or indented
// by 4+ spaces after a blank line) aren't parsed. Line numbers are kept.
function importableLines(text) {
  const lines = outsideCodeBlocks(
    text.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, " ")),
  );
  let indented = false;
  return lines.map((l, i) => {
    indented =
      /^( {4}|\t)/.test(l) && (indented || i === 0 || !lines[i - 1].trim());
    return indented ? "" : l.replace(/`[^`]*`/g, (m) => " ".repeat(m.length));
  });
}

export function claudeMdLoads(claudePath, agentsPath) {
  const want = posix.normalize(agentsPath);
  if (!isFile(want)) return NOT_LOADED;
  const match = (p) =>
    p === want
      ? "exact"
      : p.toLowerCase() === want.toLowerCase()
        ? "case"
        : null;
  try {
    if (lstatSync(claudePath).isSymbolicLink()) {
      const m = match(
        posix.normalize(
          posix.join(
            posix.dirname(claudePath),
            toPosix(readlinkSync(claudePath)),
          ),
        ),
      );
      return m
        ? { via: "symlink", exact: m === "exact", line: null }
        : NOT_LOADED;
    }
  } catch {
    return NOT_LOADED;
  }
  const text = importableLines(readSafe(claudePath) ?? "").join("\n");
  const refs = extractAtRefs(text).map((r) => ({
    ...r,
    m: match(resolveRef(r.ref, claudePath)),
  }));
  const hit =
    refs.find((r) => r.m === "exact") ?? refs.find((r) => r.m === "case");
  return hit
    ? { via: "import", exact: hit.m === "exact", line: hit.line }
    : NOT_LOADED;
}

export function agentsMdLoadedIn(dir, agentsPath, has) {
  const files = CLAUDE_MD_FILES.map((f) => posix.join(dir, f)).filter(has);
  if (!files.length) {
    const above = [];
    for (let d = dir; d !== "." && d !== ""; d = posix.dirname(d))
      above.push(posix.dirname(d));
    const hiding = above
      .flatMap((d) => CLAUDE_MD_FILES.map((f) => posix.join(d, f)))
      .find(has);
    if (hiding) return { loaded: false, via: null, file: hiding, line: null };
    // Claude Code looks for exactly AGENTS.md; other casings miss on case-sensitive filesystems.
    return {
      loaded: posix.basename(agentsPath) === "AGENTS.md" && isFile(agentsPath),
      via: "direct",
      file: null,
      line: null,
    };
  }
  for (const file of files) {
    const l = claudeMdLoads(file, agentsPath);
    if (l.via && l.exact)
      return { loaded: true, via: l.via, file, line: l.line };
  }
  return { loaded: false, via: null, file: files[0], line: null };
}

export function checkAgentsMd() {
  const found = findByName(".", "AGENTS.md");
  if (!found) {
    return {
      path: "AGENTS.md",
      exists: false,
      actual_name: null,
      canonical_casing: false,
      line_count: null,
      imports: [],
      unresolved_imports: [],
      total_lines: null,
    };
  }
  const lc = lineCount(found.name);
  const { imports, unresolved } =
    lc == null ? { imports: [], unresolved: [] } : importsOf(found.name);
  return {
    path: found.name,
    exists: true,
    actual_name: found.name,
    canonical_casing: found.exact_match,
    line_count: lc,
    imports,
    unresolved_imports: unresolved,
    total_lines: lc == null ? null : imports.reduce((n, i) => n + i.lines, lc),
  };
}

const sameText = (a, b) => {
  const x = readSafe(a);
  return x != null && x.trim() === (readSafe(b) ?? "").trim();
};

export function checkClaudeMd(agentsActualName) {
  const dot = ".claude/CLAUDE.md";
  const agents = agentsActualName ?? "AGENTS.md";
  const dotLink = (() => {
    try {
      return lstatSync(dot).isSymbolicLink();
    } catch {
      return false;
    }
  })();
  const dotExists = dotLink || isFile(dot);
  const l = dotExists ? claudeMdLoads(dot, agents) : NOT_LOADED;
  return {
    ...rootClaudeMd(agentsActualName),
    dot_claude_md: {
      path: dot,
      exists: dotExists,
      loads_agents_md: Boolean(l.via && l.exact),
      via: l.via,
      import_line: l.line,
      case_only: Boolean(l.via && !l.exact),
      is_copy: dotExists && !dotLink && !l.via && sameText(dot, agents),
    },
  };
}

function rootClaudeMd(agentsActualName) {
  const found = findByName(".", "CLAUDE.md");
  if (!found) {
    return {
      path: "CLAUDE.md",
      exists: false,
      actual_name: null,
      canonical_casing: false,
      is_symlink: false,
      symlink_target: null,
      matches_agents_md: false,
      matches_agents_md_case_insensitive: false,
      is_regular_file_copy: false,
      imports_agents_md: false,
      imports_agents_md_case_insensitive: false,
      import_line: null,
    };
  }
  let lst;
  try {
    lst = lstatSync(found.name);
  } catch {
    return {
      path: found.name,
      exists: false,
      actual_name: found.name,
      canonical_casing: found.exact_match,
      is_symlink: false,
      symlink_target: null,
      matches_agents_md: false,
      matches_agents_md_case_insensitive: false,
      is_regular_file_copy: false,
      imports_agents_md: false,
      imports_agents_md_case_insensitive: false,
      import_line: null,
    };
  }
  const isSymlink = lst.isSymbolicLink();
  let rawTarget = null;
  if (isSymlink) {
    try {
      rawTarget = readlinkSync(found.name);
    } catch {
      rawTarget = null;
    }
  }
  const target = rawTarget == null ? null : toPosix(rawTarget);
  const expected = agentsActualName ?? "AGENTS.md";
  const loads = isSymlink ? null : claudeMdLoads(found.name, expected);
  const imports = loads?.via === "import";
  return {
    path: found.name,
    exists: true,
    actual_name: found.name,
    canonical_casing: found.exact_match,
    is_symlink: isSymlink,
    symlink_target: target,
    matches_agents_md: target === expected,
    matches_agents_md_case_insensitive:
      target != null && target.toLowerCase() === expected.toLowerCase(),
    is_regular_file_copy:
      !isSymlink && lst.isFile() && !imports && sameText(found.name, expected),
    imports_agents_md: imports && loads.exact,
    imports_agents_md_case_insensitive: imports,
    import_line: imports ? loads.line : null,
  };
}

const isClaudeHarness = (h) =>
  /^claude(-code)?$/.test(
    h
      .trim()
      .toLowerCase()
      .replace(/[\s_]+/g, "-"),
  );

function extraLines(path, importLine) {
  const text = (readSafe(path) ?? "").replace(/<!--[\s\S]*?-->/g, (c) =>
    c.replace(/[^\n]/g, " "),
  );
  return text
    .split(/\r?\n/)
    .flatMap((l, i) => (l.trim() && i + 1 !== importLine ? [i + 1] : []));
}

function linksTo(link, target) {
  try {
    return (
      lstatSync(link).isSymbolicLink() &&
      posix.normalize(
        posix.join(posix.dirname(link), toPosix(readlinkSync(link))),
      ) === posix.normalize(target)
    );
  } catch {
    return false;
  }
}

function claudeFileRole(path, agentsPath) {
  if (agentsPath && linksTo(agentsPath, path))
    return {
      path,
      role: "link",
      via: "agents_symlink",
      exact: true,
      import_line: null,
      extra_count: 0,
      extra_lines: [],
      is_copy: false,
    };
  const l = agentsPath ? claudeMdLoads(path, agentsPath) : NOT_LOADED;
  if (l.via === "symlink")
    return {
      path,
      role: "link",
      via: "symlink",
      exact: l.exact,
      import_line: null,
      extra_count: 0,
      extra_lines: [],
      is_copy: false,
    };
  if (l.via === "import") {
    const extra = extraLines(path, l.line);
    return {
      path,
      role: extra.length ? "import_extra" : "link",
      via: "import",
      exact: l.exact,
      import_line: l.line,
      extra_count: extra.length,
      extra_lines: extra.slice(0, 5),
      is_copy: false,
    };
  }
  let copy = false;
  try {
    copy =
      Boolean(agentsPath) &&
      !lstatSync(path).isSymbolicLink() &&
      sameText(path, agentsPath);
  } catch {
    /* gone */
  }
  return {
    path,
    role: "unlinked",
    via: null,
    exact: false,
    import_line: null,
    extra_count: 0,
    extra_lines: [],
    is_copy: copy,
  };
}

export function instructionSetup(agentsPath, claudePaths) {
  const claude = claudePaths.map((p) => claudeFileRole(p, agentsPath));
  const kind = !agentsPath
    ? claude.length
      ? "claude_only"
      : "none"
    : !claude.length
      ? "agents_only"
      : claude.some((c) => c.role === "unlinked")
        ? "unlinked"
        : claude.some((c) => c.role === "import_extra")
          ? "import_extra"
          : "linked";
  return {
    kind,
    agents: agentsPath,
    canonical:
      Boolean(agentsPath) && posix.basename(agentsPath) === "AGENTS.md",
    claude,
  };
}

export function rootInstructionSetup(agents, claude) {
  const files = [
    claude.exists ? claude.actual_name : null,
    claude.dot_claude_md?.exists ? claude.dot_claude_md.path : null,
  ].filter(Boolean);
  return instructionSetup(agents.exists ? agents.actual_name : null, files);
}

export function packageInstructionSetup(dir, has, names = {}) {
  const agents = names.agents ? posix.join(dir, names.agents) : null;
  const files = [
    names.claude ? posix.join(dir, names.claude) : null,
    posix.join(dir, ".claude/CLAUDE.md"),
  ].filter((p) => p && has(p));
  const setup = instructionSetup(agents, files);
  let hiddenBy = null;
  if (!files.length) {
    for (
      let d = dir;
      d !== "." && d !== "" && !hiddenBy;
      d = posix.dirname(d)
    ) {
      hiddenBy =
        CLAUDE_MD_FILES.map((f) => posix.join(posix.dirname(d), f)).find(has) ??
        null;
    }
  }
  return { ...setup, hidden_by: hiddenBy };
}

const DOC_FILE_RE = /\.(?:md|markdown|mdx|txt|rst|adoc|org)$/i;
const BUILD_FILE_RE =
  /^(?:Makefile|GNUmakefile|Dockerfile|Containerfile|Justfile|Gemfile|Rakefile|Procfile|Vagrantfile|Brewfile|Jenkinsfile|Tiltfile)$/i;
const isDocImport = (path) => {
  const name = posix.basename(path);
  return (
    DOC_FILE_RE.test(name) || (!/.\./.test(name) && !BUILD_FILE_RE.test(name))
  );
};
function contextCodeBlocks(path) {
  const lines = (readSafe(path) ?? "").split(/\r?\n/);
  const out = codeBlocks(lines).map((b) => ({
    path,
    line: b.start,
    lines: b.lines,
    lang: b.lang,
    script: /^#!/.test(lines[b.start] ?? ""),
  }));
  const prose = outsideCodeBlocks(lines);
  let i = 0;
  while (i < prose.length) {
    const prev =
      prose
        .slice(0, i)
        .reverse()
        .find((l) => l.trim()) ?? "";
    const startsBlock =
      /^(?: {4}|\t)\s*\S/.test(prose[i]) &&
      (i === 0 || !prose[i - 1].trim()) &&
      !/^\s*(?:[-*+]|\d+[.)])\s/.test(prev) &&
      !/^(?: {2,}|\t)/.test(prev);
    if (!startsBlock) {
      i++;
      continue;
    }
    let j = i;
    let last = i;
    while (
      j < prose.length &&
      (!prose[j].trim() || /^(?: {4}|\t)/.test(prose[j]))
    ) {
      if (prose[j].trim()) last = j;
      j++;
    }
    out.push({
      path,
      line: i + 1,
      lines: last - i + 1,
      lang: null,
      script: /^\s*#!/.test(prose[i]),
    });
    i = j;
  }
  return out;
}

function briefingForClaudeOnly(
  pick,
  both,
  claude,
  others,
  claudeFile,
  harnesses,
) {
  if (!claude)
    return pick(
      "none",
      null,
      `only ${claudeFile}, which no targeted harness (${harnesses.join(", ")}) reads`,
    );
  if (others) return pick("differ", claudeFile, both(`Only ${claudeFile}`));
  return pick(
    "read",
    claudeFile,
    `only ${claudeFile}, and Claude Code is the only harness`,
  );
}

function briefingForImportExtra(pick, both, offender, claude, others, setup) {
  if (claude && others)
    return pick(
      "differ",
      setup.agents,
      both(
        `${offender("import_extra")} imports AGENTS.md and adds lines of its own`,
      ),
    );
  return pick(
    "read",
    setup.agents,
    claude
      ? `${offender("import_extra")} imports AGENTS.md and adds lines; Claude Code reads both`
      : "no targeted harness reads CLAUDE.md",
  );
}

function briefingForUnlinked(
  pick,
  both,
  offender,
  claude,
  others,
  setup,
  claudeFile,
) {
  const copy = setup.claude.every((c) => c.role !== "unlinked" || c.is_copy);
  if (copy)
    return pick(
      "read",
      setup.agents,
      `${claudeFile} is a copy of AGENTS.md`,
      false,
    );
  const own = offender("unlinked");
  if (claude && others)
    return pick(
      "differ",
      setup.agents,
      both(`AGENTS.md and ${own} aren't linked`),
    );
  if (claude)
    return pick(
      "read",
      own,
      `AGENTS.md and ${own} aren't linked, and Claude Code is the only harness`,
    );
  return pick(
    "read",
    setup.agents,
    `AGENTS.md and ${own} aren't linked, and no targeted harness reads CLAUDE.md`,
  );
}

export function selectBriefing(setup, harnesses, harnessSource) {
  const claude = harnesses.some(isClaudeHarness);
  const others = harnesses.some((h) => !isClaudeHarness(h));
  const claudeFile =
    setup.claude.find((c) => c.path === "CLAUDE.md" || !c.path.includes("/"))
      ?.path ??
    setup.claude[0]?.path ??
    null;
  const pick = (state, file, reason, dependent = true) => {
    const lines = file ? lineCount(file) : null;
    const extra =
      setup.kind === "import_extra" &&
      file === setup.agents &&
      claude &&
      !others
        ? setup.claude.reduce((n, c) => n + c.extra_count, 0)
        : 0;
    const own = lines == null ? null : lines + extra;
    const { imports, unresolved } =
      own == null ? { imports: [], unresolved: [] } : importsOf(file);
    const extraFiles = extra
      ? setup.claude.filter((c) => c.role === "import_extra").map((c) => c.path)
      : [];
    const extraImports = extraFiles.flatMap((f) =>
      importsOf(f).imports.map((i) => i.path),
    );
    const loaded =
      own == null
        ? []
        : [
            ...new Set([
              file,
              ...imports.map((i) => i.path),
              ...extraFiles,
              ...extraImports,
            ]),
          ];
    const code_block_files = loaded.filter((p, i) => i === 0 || isDocImport(p));
    const code_blocks = code_block_files.flatMap(contextCodeBlocks);
    return {
      file,
      state,
      reason,
      setup,
      harnesses,
      harness_source: harnessSource,
      harness_dependent: dependent,
      exists: Boolean(file),
      actual_name: file,
      line_count: own,
      imports,
      unresolved_imports: unresolved,
      total_lines:
        own == null ? null : imports.reduce((n, i) => n + i.lines, own),
      code_blocks,
      code_block_files,
    };
  };
  const offender = (role) =>
    setup.claude.find((c) => c.role === role && !c.is_copy)?.path ?? claudeFile;
  const both = (what) =>
    `${what}, and ${harnesses.join(", ")} ${harnesses.length > 1 ? "are" : "is"} targeted, so the harnesses see different instructions`;
  switch (setup.kind) {
    case "none":
      return pick("none", null, "no AGENTS.md or CLAUDE.md", false);
    case "agents_only":
    case "linked":
      return pick(
        "read",
        setup.agents,
        setup.kind === "linked"
          ? "CLAUDE.md only loads AGENTS.md"
          : "AGENTS.md is the only instruction file",
        false,
      );
    case "claude_only":
      return briefingForClaudeOnly(
        pick,
        both,
        claude,
        others,
        claudeFile,
        harnesses,
      );
    case "import_extra":
      return briefingForImportExtra(
        pick,
        both,
        offender,
        claude,
        others,
        setup,
      );
    default:
      return briefingForUnlinked(
        pick,
        both,
        offender,
        claude,
        others,
        setup,
        claudeFile,
      );
  }
}

export function agentsMdReferences(
  agentsActualName,
  docSetPaths,
  repoIdentity,
  docDirs = [],
) {
  if (!agentsActualName) {
    return {
      all_refs: [],
      same_repo_url_refs: [],
      referenced_paths: [],
      unreferenced_doc_paths: docSetPaths,
      broken_refs: [],
      broken_same_repo_urls: [],
    };
  }
  const content = readSafe(agentsActualName) ?? "";
  const refs = extractAgentRefs(content, docDirs).map((r) =>
    resolveRef(r, agentsActualName),
  );
  const sameRepoUrls = extractSameRepoUrls(content, repoIdentity);
  const referenced = docSetPaths.filter(
    (p) => refs.includes(p) || sameRepoUrls.includes(p),
  );
  const broken = refs.filter((r) => !isFile(r));
  const brokenUrls = sameRepoUrls.filter((u) => !isFile(u));
  return {
    all_refs: refs,
    same_repo_url_refs: sameRepoUrls,
    referenced_paths: referenced,
    unreferenced_doc_paths: docSetPaths.filter((p) => !referenced.includes(p)),
    broken_refs: broken,
    broken_same_repo_urls: brokenUrls,
  };
}

export function agentsMdHygiene(agentsActualName) {
  if (!agentsActualName)
    return {
      code_fence_lines: null,
      code_blocks: null,
      placeholder_hits: null,
    };
  const content = readSafe(agentsActualName) ?? "";
  return {
    code_fence_lines: countCodeFenceLines(content),
    code_blocks: codeBlockSummary(content),
    placeholder_hits: findPlaceholders(content),
  };
}

const MAX_HITS = 10;
const hit = (lines, line, extra = {}) => ({
  line,
  text: lines[line - 1].trim().slice(0, 80),
  ...extra,
});

function groupRuns(hits, gap = 2) {
  const runs = [];
  for (const h of hits) {
    const last = runs.at(-1);
    if (last && h.line - last.end <= gap && last.kind === h.kind)
      last.end = Math.max(last.end, h.end ?? h.line);
    else runs.push({ ...h, end: h.end ?? h.line });
  }
  return runs;
}

const TREE_RE = /[├└]──|│/;
const PATH_LINE_RE = /^\s*\.{0,2}\/?[\w@.-]+(\/[\w@.-]+)*\/?\s*(#.*)?$/;
const STYLE_RE =
  /\b(\d+[- ]spaces?|tabs? (for|not|over) (spaces|indent\w*)|spaces? (for|not|over) (tabs|indent\w*)|indent(ation|ed)? (with|of|using|by)|(single|double)[- ]quotes?|semicolons?|line[- ]length|max(imum)?[- ]line|\d+[- ](chars?|characters?|columns?) (per line|wide|limit)|trailing commas?)\b/i;
const TYPECHECK_ONLY = new Set(["tsconfig", "mypy", "pyright"]);
const RUNNER_PREFIX = {
  npm: "(?:npm|yarn|pnpm|bun)(?:\\s+run)?",
  make: "g?make",
  just: "just",
  task: "task",
  mise: "mise\\s+run",
  poe: "poe",
  tox: "tox\\s+-e",
  composer: "composer(?:\\s+run)?",
  deno: "deno\\s+task",
  hatch: "hatch\\s+run",
  cargo: "cargo",
};
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function discoverable(lines, prose, inventory) {
  const hits = [];
  lines.forEach((l, i) => {
    if (TREE_RE.test(l)) hits.push(hit(lines, i + 1, { kind: "tree" }));
  });
  for (const b of codeBlocks(lines)) {
    const body = lines.slice(b.start, b.end - 1).filter((l) => l.trim());
    const paths = body.filter((l) => PATH_LINE_RE.test(l));
    if (
      paths.length >= 3 &&
      paths.length >= body.length * 0.6 &&
      paths.some((l) => l.includes("/"))
    ) {
      hits.push({
        ...hit(lines, b.start + 1, { kind: "tree" }),
        end: b.end - 1,
      });
    }
  }

  const invocations = [];
  const bodies = [];
  for (const r of inventory?.task_runners ?? []) {
    const names = Object.keys(r.targets)
      .filter((n) => n.length > 1)
      .slice(0, 200);
    if (RUNNER_PREFIX[r.runner] && names.length) {
      invocations.push(
        new RegExp(
          `(?<![\\w-])${RUNNER_PREFIX[r.runner]}\\s+(?:${names.map(esc).join("|")})(?![\\w:-])`,
        ),
      );
    }
    for (const body of Object.values(r.targets))
      if (typeof body === "string" && body.length >= 10 && !body.includes("\n"))
        bodies.push(body);
  }
  lines.forEach((l, i) => {
    if (
      invocations.some((re) => re.test(l)) ||
      bodies.some((b) => l.includes(b))
    )
      hits.push(hit(lines, i + 1, { kind: "runner" }));
  });

  const linters = (inventory?.linter_configs ?? [])
    .map((c) => c.tool)
    .filter((t) => !TYPECHECK_ONLY.has(t));
  if (linters.length)
    prose.forEach((l, i) => {
      if (STYLE_RE.test(l)) hits.push(hit(lines, i + 1, { kind: "style" }));
    });

  const offenders = groupRuns(
    hits.sort((a, b) => a.line - b.line || a.kind.localeCompare(b.kind)),
  );
  const count =
    offenders.filter((o) => o.kind === "tree").length +
    new Set(offenders.filter((o) => o.kind !== "tree").map((o) => o.kind)).size;
  return {
    offender_count: count,
    offenders: offenders.slice(0, MAX_HITS),
    linters: linters.slice(0, 5),
  };
}

const GLOSSARY_HEADING_RE =
  /^#+\s*(glossary|terminology|vocabulary|terms|domain (terms|language|model))/i;
const TABLE_SEP_RE = /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?$/;

export function countGlossaryTerms(body) {
  const n = { table: 0, list: 0, def: 0 };
  for (let i = 0; i < body.length; i++) {
    const l = body[i].trim();
    if (l.startsWith("|")) {
      if (
        !TABLE_SEP_RE.test(l) &&
        !TABLE_SEP_RE.test((body[i + 1] ?? "").trim())
      )
        n.table++;
    } else if (/^[-*+]\s+(\*\*[^*]+\*\*|`[^`]+`|[^:\s][^:]{0,60}:)/.test(l))
      n.list++;
    else if (/^(\*\*[^*]+\*\*|`[^`]+`|[^\s:|-][^:]{0,60}:\s+\S)/.test(l))
      n.def++;
  }
  return Math.max(n.table, n.list, n.def);
}

function findGlossary(agentsName, content, refs) {
  const sources = [
    [agentsName, content],
    ...(refs ?? []).filter(isFile).map((r) => [r, readSafe(r) ?? ""]),
  ];
  let best = null;
  for (const [file, text] of sources) {
    const sec = sectionUnder(text, GLOSSARY_HEADING_RE);
    if (!sec) continue;
    const terms = countGlossaryTerms(sec.body);
    if (!best || terms > best.terms)
      best = { file, line: sec.line, heading: sec.heading.slice(0, 60), terms };
  }
  return best;
}

const COMMIT_RE =
  /conventional commits?|type\(scope\)|\bfeat(\([\w-]+\))?:|\bfix(\([\w-]+\))?:|commit message/i;
const BRANCH_TYPES =
  "feat|feature|fix|bugfix|hotfix|chore|refactor|release|perf";
const BRANCH_WORD_RE = /\bbranch(?:es)?\b/i;
const BRANCH_RULE_RES = [
  /\b(?:names|named|naming|prefix(?:e[sd])?|conventions?)\b/i,
  /\bname\s+(?:your\s+|new\s+|all\s+)?branch/i,
  /[<{][\w .-]+[>}][-_/]|[-_/][<{][\w .-]+[>}]/,
  new RegExp(
    `\`(?:${BRANCH_TYPES}|type|your-?name|user(?:name)?s?)[-_/]\\w[^\`]*(?<!\\.[a-z][a-z0-9]{1,4})\``,
    "i",
  ),
  /`[A-Z][A-Z0-9]+-\d+[^`]*`/,
  new RegExp(`\\b(?:${BRANCH_TYPES})/(?=[,;]|\\s+(?:or|and)\\b|\\.?$)`, "i"),
];
export const isBranchRule = (line) =>
  BRANCH_WORD_RE.test(line) && BRANCH_RULE_RES.some((re) => re.test(line));
const COMMIT_CONFIG_RE =
  /^(commitlint\.config\.[cm]?[jt]s|\.commitlintrc(\.\w+)?|\.cz\.(toml|json|ya?ml)|\.czrc|cz\.(json|toml|ya?ml)|\.gitmessage)$/;
const CONVENTIONAL_SUBJECT_RE = /^(\w+)(\(.+\))?!?: .+/;

function commitConventions(lines) {
  const configs = [];
  try {
    for (const n of listDir(".")) if (COMMIT_CONFIG_RE.test(n)) configs.push(n);
  } catch {
    /* ignore */
  }
  if (/^\[tool\.commitizen\]/m.test(readSafe("pyproject.toml") ?? ""))
    configs.push("pyproject.toml [tool.commitizen]");
  if (/"commitlint"\s*:|"commitizen"\s*:/.test(readSafe("package.json") ?? ""))
    configs.push("package.json commitlint/commitizen");

  let subjects = [];
  try {
    subjects = execFileSync(
      "git",
      ["log", "-100", "--no-merges", "--format=%s"],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    )
      .split("\n")
      .filter(Boolean);
  } catch {
    /* empty repo */
  }
  const conforming = subjects.filter((s) =>
    CONVENTIONAL_SUBJECT_RE.test(s),
  ).length;

  const matching = (test) =>
    lines.flatMap((l, i) => (test(l) ? [hit(lines, i + 1)] : [])).slice(0, 5);
  return {
    commit_lines: matching((l) => COMMIT_RE.test(l)),
    branch_lines: matching(isBranchRule),
    configs,
    recent_subjects: subjects.length,
    conventional_subjects: conforming,
    conventional_rate: subjects.length
      ? Math.round((conforming / subjects.length) * 100) / 100
      : null,
  };
}

const UPKEEP_RE =
  /\bupdate\b|\bkeep\b.*\b(current|up[- ]to[- ]date|in sync|accurate)\b/i;
const DOCS_RE = /\bdocs?\b|ARCHITECTURE|README|documentation/i;

const DESTRUCTIVE = [
  ["rm -rf", /\brm\s+-\w*(rf|fr)\w*/i, "rm -rf"],
  [
    "git push --force",
    /\bpush\b.{0,40}?\s(--force\b|-f\b)|\bforce[- ]push/i,
    "git push --force",
  ],
  ["git reset --hard", /\breset\s+--hard\b/i, "git reset --hard"],
  ["git clean -fd", /\bclean\s+-\w*(fd|df)\w*/i, "git clean -fd"],
  ["drop table/database", /\bdrop\s+(table|database|schema)\b/i, "drop table"],
  ["terraform destroy", /\bterraform\s+destroy\b/i, "terraform destroy"],
  ["kubectl delete", /\bkubectl\s+delete\b/i, "kubectl delete"],
  ["truncate", /\btruncate\b/i, "truncate"],
];
const CAUTION_RE =
  /\b(never|don['’]t|do not|avoid|without (explicit )?(user )?confirm\w*|ask (first|before))\b/i;
const LIST_ITEM_RE = /^\s*([-*+]|\d+[.)])\s/;

function cautioned(lines, i) {
  if (lines.slice(Math.max(0, i - 2), i + 3).some((l) => CAUTION_RE.test(l)))
    return true;
  if (!LIST_ITEM_RE.test(lines[i])) return false;
  for (let j = i - 1; j >= 0 && i - j <= 20; j--) {
    if (
      LIST_ITEM_RE.test(lines[j]) ||
      lines[j].trim() === "" ||
      /^\s{2,}\S/.test(lines[j])
    )
      continue;
    return CAUTION_RE.test(lines[j]);
  }
  return false;
}

function destructiveSignals(agentsName, lines) {
  const prose = [];
  lines.forEach((l, i) => {
    for (const [label, re] of DESTRUCTIVE)
      if (re.test(l) && cautioned(lines, i))
        prose.push(hit(lines, i + 1, { command: label }));
  });

  const distinct = (arr) => [...new Set(arr.map((h) => h.command))];
  return {
    harness_guards: harnessGuards(),
    file: agentsName,
    prose_hits: prose.slice(0, MAX_HITS),
    prose_commands: distinct(prose),
  };
}

const coveredBy = (inner) =>
  DESTRUCTIVE.filter(
    ([, re, example]) =>
      re.test(inner) || example.startsWith(inner + " ") || example === inner,
  ).map(([name]) => name);
const SHELL_WRAPPER_RE =
  /^(?:(?:(?:ba|z|k|da|fi|c|tc)?sh|pwsh|powershell|cmd|env|sudo|xargs|eval)(?:\s|$)|(?:python[\d.]*|node|ruby|perl|php|deno|bun)(?:$|\s+(?:-[ceEpr]\b|--eval\b|eval\b)))/;
const ALLOW_ALL_RE = /^(?:(?:Bash|Shell|[Ee]xec)(?:\(\s*:?\*?\s*\))?|\*)$/;

function readHarnessJson(file) {
  if (!isTracked(file)) return null;
  try {
    return parseJsonc(readSafe(file) ?? "");
  } catch {
    return null;
  }
}

function permissionInners(entries, unwrap) {
  return (Array.isArray(entries) ? entries : [])
    .map((r) => (typeof r === "string" ? unwrap(r) : null))
    .filter(Boolean);
}

function applyPermissionRules(
  rules,
  shellAllowed,
  file,
  entries,
  unwrap,
  allow = [],
) {
  const denyAll = (Array.isArray(entries) ? entries : []).some(
    (r) => typeof r === "string" && ALLOW_ALL_RE.test(r.trim()),
  );
  const cmds = denyAll
    ? DESTRUCTIVE.map(([name]) => name)
    : [...new Set(permissionInners(entries, unwrap).flatMap(coveredBy))];
  if (cmds.length) rules[file] = cmds;
  const allowsAll = (Array.isArray(allow) ? allow : []).some(
    (r) => typeof r === "string" && ALLOW_ALL_RE.test(r.trim()),
  );
  if (
    allowsAll ||
    permissionInners(allow, unwrap).some((c) => SHELL_WRAPPER_RE.test(c))
  )
    shellAllowed.add(file);
}

function harnessConfigHasKey(file, path) {
  let v = readHarnessJson(file);
  for (const k of path) v = v?.[k];
  return Array.isArray(v)
    ? v.length > 0
    : v != null && typeof v === "object"
      ? Object.keys(v).length > 0
      : false;
}

function collectHarnessConfirm(claudeFiles) {
  const confirm = [];
  const claudeHooks = claudeFiles.find((f) =>
    harnessConfigHasKey(f, ["hooks", "PreToolUse"]),
  );
  if (claudeHooks) confirm.push({ harness: "claude-code", file: claudeHooks });
  if (harnessConfigHasKey(".gemini/settings.json", ["hooks", "BeforeTool"]))
    confirm.push({ harness: "gemini", file: ".gemini/settings.json" });
  if (
    harnessConfigHasKey(".cursor/hooks.json", ["hooks", "beforeShellExecution"])
  )
    confirm.push({ harness: "cursor", file: ".cursor/hooks.json" });
  if (
    harnessConfigHasKey(".devin/hooks.v1.json", ["PreToolUse"]) ||
    harnessConfigHasKey(".devin/hooks.v1.json", ["hooks", "PreToolUse"])
  )
    confirm.push({ harness: "windsurf", file: ".devin/hooks.v1.json" });
  for (const f of trackedFiles().filter((p) =>
    /^\.github\/hooks\/[^/]+\.json$/.test(p),
  )) {
    const j = readHarnessJson(f);
    if (
      harnessConfigHasKey(f, ["hooks", "preToolUse"]) ||
      harnessConfigHasKey(f, ["preToolUse"]) ||
      (j && /preToolUse/.test(JSON.stringify(j)))
    ) {
      confirm.push({ harness: "copilot", file: f });
      break;
    }
  }
  for (const f of trackedFiles().filter((p) =>
    /^\.codex\/rules\/[^/]+\.rules$/.test(p),
  )) {
    if (/decision\s*=\s*"(?:forbidden|prompt)"/.test(readSafe(f) ?? "")) {
      confirm.push({ harness: "codex", file: f });
      break;
    }
  }
  return confirm;
}

function harnessGuards() {
  const rules = {};
  const shellAllowed = new Set();
  const claudeFiles = [".claude/settings.json", ".claude/settings.local.json"];
  const bash = (r) =>
    r
      .match(/^Bash\((.*)\)$/)?.[1]
      .replace(/:?\*$/, "")
      .trim();
  for (const file of claudeFiles) {
    const p = readHarnessJson(file)?.permissions;
    applyPermissionRules(
      rules,
      shellAllowed,
      file,
      [...(p?.deny ?? []), ...(p?.ask ?? [])],
      bash,
      p?.allow,
    );
  }
  const cursor = readHarnessJson(".cursor/cli.json")?.permissions;
  applyPermissionRules(
    rules,
    shellAllowed,
    ".cursor/cli.json",
    cursor?.deny,
    (r) =>
      r
        .match(/^Shell\((.*)\)$/)?.[1]
        .replace(/:?\*$/, "")
        .trim(),
    cursor?.allow,
  );
  const devin = readHarnessJson(".devin/config.json")?.permissions;
  applyPermissionRules(
    rules,
    shellAllowed,
    ".devin/config.json",
    devin?.deny,
    (r) =>
      (r.match(/^(?:Bash|Shell|[Ee]xec)\((.*)\)$/)?.[1] ?? r)
        .replace(/:?\*$/, "")
        .trim(),
    devin?.allow,
  );
  const gemini = geminiBlocks(readHarnessJson(".gemini/settings.json"));
  if (gemini.blocked.length) rules[".gemini/settings.json"] = gemini.blocked;
  if (gemini.shellAllowed) shellAllowed.add(".gemini/settings.json");
  const guarded = (f) =>
    claudeFiles.includes(f) ? claudeFiles.some((c) => rules[c]) : rules[f];
  return {
    rules,
    confirm: collectHarnessConfirm(claudeFiles),
    shell_allowed: [...shellAllowed].filter(guarded),
  };
}

// Gemini blocks a shell command named in tools.exclude (legacy excludeTools),
// every command when the shell tool itself is excluded, and every command a
// tools.core (legacy coreTools) allow-list doesn't allow by prefix.
const GEMINI_SHELL_RE = /^(?:run_shell_command|ShellTool)(?:\((.*)\))?$/;
function geminiBlocks(cfg) {
  const all = DESTRUCTIVE.map(([name]) => name);
  const shell = (list) =>
    (Array.isArray(list) ? list : [])
      .filter((r) => typeof r === "string")
      .map((r) => r.trim().match(GEMINI_SHELL_RE))
      .filter(Boolean);
  const excluded = shell([
    ...(cfg?.tools?.exclude ?? []),
    ...(cfg?.excludeTools ?? []),
  ]);
  if (excluded.some((m) => m[1] === undefined))
    return { blocked: all, shellAllowed: false };
  const blocked = new Set(excluded.flatMap((m) => coveredBy(m[1].trim())));
  const core = cfg?.tools?.core ?? cfg?.coreTools;
  let shellAllowed = false;
  if (Array.isArray(core) && core.length) {
    const allowed = shell(core);
    if (!allowed.some((m) => m[1] === undefined)) {
      const prefixes = allowed.map((m) => m[1].trim());
      shellAllowed = prefixes.some((p) => SHELL_WRAPPER_RE.test(p));
      for (const [name, , example] of DESTRUCTIVE)
        if (!prefixes.some((p) => example === p || example.startsWith(`${p} `)))
          blocked.add(name);
    }
  }
  return { blocked: all.filter((n) => blocked.has(n)), shellAllowed };
}

const USE_TOOL_VERB_RE = /\b(?:use|run|invoke|prefer|call|load)\b/i;
const USE_TOOL_RE =
  /\b(use|run|invoke|prefer) (the )?(?!(a|an|any|one|this|that|each|every)\s)\S+ (skill|mcp|tool|cli|subagent)s?\b/i;

function toolDirections(lines, prose, skillPackages, mcp) {
  const hits = [];
  for (const name of (skillPackages?.packages ?? [])
    .map((p) => p.name)
    .filter(Boolean)) {
    const slash = new RegExp(`(^|[\\s(\`])/${esc(name)}(?![\\w-])`);
    const named = new RegExp(`\`${esc(name)}\`|\\b${esc(name)}\`? skill\\b`);
    const directed = new RegExp(
      `\\b(?:use|run|invoke|prefer|call|load)\\s+(?:the\\s+)?(?:${named.source})`,
      "i",
    );
    let i = lines.findIndex((l) => slash.test(l));
    if (i === -1) i = lines.findIndex((l) => directed.test(l));
    if (i === -1)
      i = lines.findIndex((l) => named.test(l) && USE_TOOL_VERB_RE.test(l));
    if (i === -1) i = lines.findIndex((l) => named.test(l));
    if (i !== -1) hits.push(hit(lines, i + 1, { kind: "skill", name }));
  }
  for (const name of (mcp?.global_servers ?? [])
    .map((s) => s.name)
    .filter(Boolean)) {
    const re = new RegExp(`(?<![\\w-])${esc(name)}(?![\\w-])`, "i");
    const i = lines.findIndex((l) => re.test(l) && /mcp|server|tool/i.test(l));
    if (i !== -1) hits.push(hit(lines, i + 1, { kind: "mcp", name }));
  }
  prose.forEach((l, i) => {
    if (USE_TOOL_RE.test(l)) hits.push(hit(lines, i + 1, { kind: "phrase" }));
  });
  return { count: hits.length, hits: hits.slice(0, MAX_HITS) };
}

const MAX_PACKAGE_DIRS = 200;

export function globToRe(glob) {
  const g = glob.trim().replace(/^\.\//, "").replace(/\/+$/, "");
  const src = g
    .split(/(\*\*\/?|\*|\?)/)
    .map((part) => {
      if (part === "**/") return "(?:.*/)?";
      if (part === "**") return ".*";
      if (part === "*") return "[^/]*";
      if (part === "?") return "[^/]";
      return esc(part);
    })
    .join("");
  return new RegExp(`^${src}$`);
}

function packageDirs(globs) {
  const res = globs.map(globToRe);
  const tested = new Set();
  const dirs = [];
  for (const p of trackedFiles()) {
    for (let i = p.indexOf("/"); i !== -1; i = p.indexOf("/", i + 1)) {
      const d = p.slice(0, i);
      if (tested.has(d)) continue;
      tested.add(d);
      if (res.some((re) => re.test(d))) dirs.push(d);
    }
  }
  dirs.sort();
  const tracked = trackedSet();
  const byLower = new Map([...tracked].map((p) => [p.toLowerCase(), p]));
  const all = dirs.map((dir) => {
    const name = (n) => {
      const p = byLower.get(posix.join(dir, n));
      return p ? posix.basename(p) : null;
    };
    return {
      dir,
      ...packageRow(
        packageInstructionSetup(dir, (p) => tracked.has(p), {
          agents: name("agents.md"),
          claude: name("claude.md"),
        }),
      ),
    };
  });
  const clean = (r) => r.kind === "agents_only" && r.canonical && !r.hidden_by;
  return {
    globs,
    dir_count: dirs.length,
    clean_count: all.filter(clean).length,
    truncated: dirs.length > MAX_PACKAGE_DIRS,
    dirs: [...all.filter((r) => !clean(r)), ...all.filter(clean)].slice(
      0,
      MAX_PACKAGE_DIRS,
    ),
  };
}

export const packageRow = (s) => ({
  kind: s.kind,
  agents: s.agents,
  canonical: s.canonical,
  hidden_by: s.hidden_by,
  claude: s.claude.map((c) => ({
    path: c.path,
    role: c.role,
    exact: c.exact,
    extra_count: c.extra_count,
    via: c.via,
    extra_lines: c.extra_lines,
    is_copy: c.is_copy,
  })),
});

const trackedSet = () =>
  (currentContext().agentsTrackedSet ??= new Set(trackedFiles()));

export function agentsMdSignals(facts) {
  const name = facts.briefing?.file ?? null;
  const content = name ? (readSafe(name) ?? "") : "";
  const lines = content.split(/\r?\n/);
  const prose = outsideCodeBlocks(lines);
  const monorepo = facts.answers?.monorepo;
  return {
    discoverable: discoverable(lines, prose, facts.inventory),
    glossary: findGlossary(
      name,
      content,
      name ? facts.agents_md_references?.all_refs : [],
    ),
    conventions: commitConventions(prose),
    docs_upkeep: near(prose, UPKEEP_RE, DOCS_RE, 1)
      .slice(0, 5)
      .map((n) => hit(lines, n)),
    destructive: destructiveSignals(name, lines),
    tool_directions: toolDirections(
      lines,
      prose,
      facts.skill_packages,
      facts.mcp,
    ),
    monorepo_packages: Array.isArray(monorepo) ? packageDirs(monorepo) : null,
  };
}
