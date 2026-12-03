import { dirname, relative, resolve } from "node:path";
import { toPosix } from "./utils.mjs";

export function extractMdLinks(content) {
  const links = [];
  const re = /\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    const target = m[2].trim();
    if (/^[a-z]+:\/\//i.test(target)) continue;
    if (target.startsWith("#")) continue;
    if (target.startsWith("mailto:")) continue;
    links.push(target.split("#")[0]);
  }
  return links;
}

export function extractAtRefs(content) {
  const out = [];
  content.split(/\r?\n/).forEach((text, i) => {
    for (const m of text.matchAll(
      /(?:^|[\s(])@([./\w][^\s)`]*\.(?:md|markdown|rst|txt))/gi,
    ))
      out.push({ ref: m[1], line: i + 1 });
  });
  return out;
}

// The `@` imports Claude Code loads from a file's text, as { ref, line }. Any
// file can be imported (`@README`, `@package.json`), so every `@<token>` is a
// candidate; the caller keeps those that resolve to a file. Block-level HTML
// comments are stripped, and code spans and code blocks (fenced, or indented
// by 4+ spaces after a blank line outside a list) aren't parsed. An indented
// paragraph under a list item is list content in CommonMark, so it's read.
// https://code.claude.com/docs/en/memory ("Import additional files").
const LIST_ITEM = /^\s{0,3}(?:[-*+]|\d{1,9}[.)])\s/;
export function importedRefs(content) {
  const lines = outsideCodeBlocks(
    content.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, " ")),
  );
  let indented = false;
  let inList = false;
  const out = [];
  lines.forEach((l, i) => {
    const isIndented = /^( {4}|\t)/.test(l);
    indented =
      isIndented && !inList && (indented || i === 0 || !lines[i - 1].trim());
    if (l.trim() && !isIndented) inList = LIST_ITEM.test(l);
    if (indented) return;
    const text = l.replace(/`[^`]*`/g, (m) => " ".repeat(m.length));
    for (const m of text.matchAll(/(?:^|[\s(])@([^\s)`]+)/g)) {
      const ref = m[1].replace(/[.,;:!?'"]+$/, "");
      if (ref) out.push({ ref, line: i + 1 });
    }
  });
  return out;
}

export const looksLikePath = (ref) =>
  /[/.]/.test(ref) && !/^[a-z0-9][\w.-]*\/[\w-]+(@\S*)?$/i.test(ref);

export function extractAgentRefs(content, dirs = []) {
  const refs = new Set(extractAtRefs(content).map((r) => r.ref));
  let m;
  const extra = dirs
    .map((d) => `${d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\/|`)
    .join("");
  const bareRe = new RegExp(
    `(?:^|[\\s(\`])((?:${extra}\\.\\/|docs\\/|doc\\/|documentation\\/|\\.github\\/)[^\\s)\`'"]+\\.(?:md|markdown|rst|txt))`,
    "gi",
  );
  while ((m = bareRe.exec(content)) !== null)
    refs.add(m[1].replace(/^\.\//, ""));
  return [...refs];
}

export function extractSameRepoUrls(content, identity) {
  if (!identity) return [];
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (identity.project) return azureSameRepoUrls(content, identity, esc);
  const base = `https?://(?:www\\.)?${esc(identity.host)}/${esc(identity.owner)}/${esc(identity.repo)}(?:\\.git)?`;
  const re = new RegExp(
    `${base}/(?:-/)?(?:blob|raw|tree|src)/[^/\\s)]+/([^\\s)#?]+\\.(?:md|markdown|rst|txt))`,
    "gi",
  );
  const refs = new Set();
  for (const m of content.matchAll(re)) refs.add(m[1]);
  return [...refs];
}

// Azure DevOps file links put the path in a query string:
// `https://dev.azure.com/<org>/<project>/_git/<repo>?path=/docs/x.md`, or
// `https://<org>.visualstudio.com/[DefaultCollection/]<project>/_git/<repo>?path=…`,
// in either form whichever form the remote uses.
// The project may be URL-encoded (`My%20Project`) and the path too (`%2Fdocs%2Fx.md`).
// The path ends at its doc extension, so bold, brackets or punctuation after it
// don't stick to it; `x.md.bak` and `x.mdx` are not docs.
function azureSameRepoUrls(content, identity, esc) {
  const decode = (s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  // Every organisation is served at both hosts, whichever the remote used.
  const org = esc(identity.owner);
  const prefix = `(?:dev\\.azure\\.com/${org}|${org}\\.visualstudio\\.com(?:/DefaultCollection)?)`;
  const re = new RegExp(
    `https?://(?:[^@/\\s]+@)?${prefix}/([^/\\s)]+)/_git/([^/?\\s)]+)/?\\?(?:[^\\s)#]*&)?path=([^&\\s)#<>"'\`]*\\.(?:md|markdown|rst|txt))(?![A-Za-z0-9]|\\.[A-Za-z0-9])`,
    "gi",
  );
  const same = (a, b) => decode(a).toLowerCase() === b.toLowerCase();
  const refs = new Set();
  for (const m of content.matchAll(re)) {
    if (!same(m[1], identity.project) || !same(m[2], identity.repo)) continue;
    refs.add(decode(m[3]).replace(/^\/+/, ""));
  }
  return [...refs];
}

export function resolveRef(ref, fromFile = ".") {
  const base = fromFile === "." ? "." : dirname(fromFile);
  const resolved = relative(".", resolve(base, ref));
  return toPosix(resolved || ref);
}

const splitLines = (content) =>
  Array.isArray(content) ? content : content.split(/\r?\n/);

export function codeBlocks(content) {
  const lines = splitLines(content);
  const blocks = [];
  let open = null;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)/);
    if (!m) continue;
    if (!open) open = { fence: m[1], start: i + 1, lang: m[2] || null };
    else if (
      m[1][0] === open.fence[0] &&
      m[1].length >= open.fence.length &&
      !m[2]
    ) {
      blocks.push({
        start: open.start,
        end: i + 1,
        lines: i - open.start,
        lang: open.lang,
      });
      open = null;
    }
  }
  if (open)
    blocks.push({
      start: open.start,
      end: lines.length + 1,
      lines: lines.length - open.start,
      lang: open.lang,
    });
  return blocks;
}

export const SHELL_LANG_RE =
  /^(|bash|sh|shell|zsh|fish|console|terminal|shell-session|powershell|pwsh|ps1|cmd|bat|text|txt)$/i;
export const isCommandBlock = (b) =>
  b.lines <= 5 && SHELL_LANG_RE.test(b.lang ?? "");

export function codeBlockSummary(content) {
  const blocks = codeBlocks(content);
  const longest = blocks.reduce(
    (m, b) => (b.lines > (m?.lines ?? -1) ? b : m),
    null,
  );
  const commandBlocks = blocks.filter(isCommandBlock).length;
  return {
    count: blocks.length,
    command_blocks: commandBlocks,
    max_lines: longest?.lines ?? 0,
    longest_at: longest?.start ?? null,
    blocks: blocks.slice(0, 10),
  };
}

export function outsideCodeBlocks(content) {
  const lines = [...splitLines(content)];
  for (const b of codeBlocks(lines)) lines.fill("", b.start - 1, b.end);
  return lines;
}

export function labelLines(content, { bold = true } = {}) {
  const out = [];
  outsideCodeBlocks(content).forEach((l, i) => {
    const m =
      l.match(/^\s{0,3}#{1,6}\s+(.+?)[\s#]*$/) ??
      (bold ? l.match(/^\s*(?:[-*]\s+)?\*\*([^*]+?)\*\*/) : null);
    if (m) out.push({ line: i + 1, text: m[1].trim() });
  });
  return out;
}

export function sectionUnder(content, headingRe) {
  const lines = outsideCodeBlocks(content);
  const level = (l) => l.match(/^(#{1,6})\s/)?.[1].length ?? 0;
  const at = lines.findIndex((l) => level(l) && headingRe.test(l));
  if (at === -1) return null;
  let end = at + 1;
  while (
    end < lines.length &&
    !(level(lines[end]) && level(lines[end]) <= level(lines[at]))
  )
    end++;
  return {
    heading: lines[at].trim(),
    line: at + 1,
    body: lines.slice(at + 1, end),
  };
}

export function near(content, reA, reB, n = 2) {
  const lines = splitLines(content);
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    if (!reA.test(lines[i])) continue;
    const window = lines.slice(Math.max(0, i - n), i + n + 1);
    if (window.some((l) => reB.test(l))) hits.push(i + 1);
  }
  return hits;
}

export function countCodeFenceLines(content) {
  let n = 0;
  for (const line of content.split(/\r?\n/)) if (/^\s*```/.test(line)) n++;
  return n;
}

export const PLACEHOLDER_RE = /\b(?:TODO|TBD|FIXME)\b/;
export const PLACEHOLDER_PHRASE_RE = /\bcoming\s+soon\b|\bto-do\b/i;
export function findPlaceholders(content) {
  const hits = [];
  const lines = outsideCodeBlocks(content);
  for (let i = 0; i < lines.length; i++) {
    const prose = lines[i].replace(/`[^`]*`/g, "");
    const m = prose.match(PLACEHOLDER_RE) ?? prose.match(PLACEHOLDER_PHRASE_RE);
    if (m)
      hits.push({
        line: i + 1,
        match: m[0],
        text: lines[i].trim().slice(0, 200),
      });
  }
  return hits;
}
