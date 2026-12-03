import { execFileSync } from "node:child_process";
import { posix } from "node:path";
import { readSafe, trackedFiles } from "./utils.mjs";
import { isLinguistMarked } from "./not-source.mjs";
import { extractCommands, requiredTargets, targetIndex } from "./docs.mjs";
import {
  codeBlocks,
  extractMdLinks,
  outsideCodeBlocks,
  SHELL_LANG_RE,
} from "./markdown.mjs";

const MAX_BROKEN = 20;

const DOMAIN_RE =
  /^[\w-]+(\.[\w-]+)*\.(com|org|net|io|dev|app|co|gov|edu|ai|sh|me|xyz|cloud|run|page|so|in|us|uk|de)$/i;
const PLACEHOLDER_SEG_RE =
  /^(x{2,}|\.{3}|…|foo|bar|baz|qux|example|examples?-?\w*|your[-_]?\w*|my[-_][\w-]+|some[-_]?\w*|name|path|to)$/i;
const PATHY_RE = /^[\w.@+-]+(\/[\w.@+-]+)*\/?$/;
const OUTPUT_FLAG_RE = /^(>|>>|-o|--out|--output|--out-file|--outfile)$/;

const clean = (tok) =>
  tok
    .replace(/^[("'`[]+|[)"'`\],.:;!?]+$/g, "")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "");

function pathRef(raw) {
  if (/[<>{}$*%|=`~\\]/.test(raw) || /^(-|\/|~|@|#)/.test(raw)) return null;
  if (
    /^[a-z][\w+.-]*:/i.test(raw) ||
    raw.startsWith("www.") ||
    raw.startsWith("//")
  )
    return null;
  const p = clean(raw);
  if (!p.includes("/") || !PATHY_RE.test(p) || p.startsWith("@")) return null;
  const segs = p.split("/");
  if (
    segs.some((s) => !s || PLACEHOLDER_SEG_RE.test(s)) ||
    DOMAIN_RE.test(segs[0])
  )
    return null;
  if (p.includes("path/to/")) return null;
  return p;
}

const FILE_EXTS =
  "jsonc?|json5|ya?ml|toml|ini|cfg|conf|md|mdx|txt|csv|lock|xml|html?|css|s[ac]ss|less|[cm]?js|tsx?|jsx|vue|svelte|py|ipynb|rb|go|rs|java|kts?|cs|c|h|cc|cpp|hpp|swift|php|sh|ps1|sql|graphql|gql|proto|tf|gradle|properties|pem|example|sample|template|dist";
const BUILD_NAMES =
  "(?:Makefile|GNUmakefile|Justfile|Rakefile|Gemfile|Procfile|Vagrantfile|Brewfile|Taskfile|(?:Docker|Container)file(?:\\.[\\w-]+)?|LICEN[CS]E|NOTICE|CODEOWNERS)";
const FILE_NAME_RE = new RegExp(
  `^(?:[\\w-][\\w.-]*\\.(?:${FILE_EXTS})|\\.[\\w-]+(?:\\.[\\w-]+)*|${BUILD_NAMES})$`,
  "i",
);
const BUILD_NAME_RE = new RegExp(`^${BUILD_NAMES}$`, "i");
const BARE_EXT_RE = new RegExp(`^\\.(?:${FILE_EXTS})$`, "i");
const NOT_A_FILE_RE =
  /^(?:(?:node|vue|next|nuxt|express|three|d3|chart|ember|backbone|socket\.io|alpine|solid|preact|deno)\.js|\.(?:then|catch|finally|map|filter|reduce|forEach|push|length|call|apply|bind|log)|\.(?:bashrc|bash_profile|zshrc|zprofile|profile|inputrc|vimrc))$/i;
const notAFile = (t) => NOT_A_FILE_RE.test(t) || /^\.[A-Z]+$/.test(t);

export function namedRefs(text, { names = false, skip = () => false } = {}) {
  const out = [];
  const seen = new Set();
  const add = (r) => {
    const key = `${r.kind}\0${r.ref}`;
    if (!seen.has(key) && !skip(r.line)) {
      seen.add(key);
      out.push(r);
    }
  };
  for (const c of extractCommands(text)) {
    if (!c.elsewhere)
      add({
        line: c.line,
        kind: "command",
        ref: c.command,
        targets: requiredTargets(c.command),
      });
  }
  const lines = text.split(/\r?\n/);
  const tokensOf = (s, line) => {
    const toks = s
      .trim()
      .replace(/^(?:\$|>|PS[^>]*>)\s+/, "")
      .split(/\s+/);
    toks.forEach((t, i) => {
      if (i > 0 && OUTPUT_FLAG_RE.test(toks[i - 1])) return;
      if (/^--?[\w-]+=/.test(t)) t = t.slice(t.indexOf("=") + 1);
      const p = pathRef(t);
      if (p) add({ line, kind: "path", ref: p });
      else if (
        names &&
        FILE_NAME_RE.test(clean(t)) &&
        !BARE_EXT_RE.test(clean(t)) &&
        !notAFile(clean(t))
      )
        add({ line, kind: "name", ref: clean(t) });
    });
  };
  for (const b of codeBlocks(text)) {
    if (!SHELL_LANG_RE.test(b.lang ?? "")) continue;
    for (let i = b.start; i < b.end - 1; i++)
      if (!/^\s*#/.test(lines[i]))
        tokensOf(lines[i].replace(/\s#.*$/, ""), i + 1);
  }
  outsideCodeBlocks(text).forEach((l, i) => {
    for (const m of l.matchAll(/`([^`]+)`/g)) tokensOf(m[1], i + 1);
    for (const target of extractMdLinks(l)) {
      const p = pathRef(target.replace(/[?#].*$/, ""));
      const bare = target.replace(/[?#].*$/, "").replace(/^\.\//, "");
      if (
        p ||
        ((/^[\w.-]+\.\w+$/.test(bare) || BUILD_NAME_RE.test(bare)) &&
          !/^[a-z][\w+.-]*:/i.test(target))
      )
        add({ line: i + 1, kind: "link", ref: p ?? clean(bare) });
    }
  });
  return out;
}

const VENDORED_TAIL =
  /(^|\/)(node_modules|vendor|third_party|bower_components)(\/|$)/;

export function treeIndex() {
  const files = new Set(trackedFiles());
  const dirs = new Set();
  for (const f of files) {
    const parts = f.split("/");
    for (let i = 1; i < parts.length; i++)
      dirs.add(parts.slice(0, i).join("/"));
  }
  const tails = [...files, ...dirs].filter(
    (p) => !VENDORED_TAIL.test(p) && !isLinguistMarked(p),
  );
  const dirNames = new Set(
    [...dirs].map((d) => d.slice(d.lastIndexOf("/") + 1)),
  );
  return { files, dirs, tails, dirNames };
}

const SCRIPT_EXTS = ["", ".js", ".mjs", ".cjs", ".ts"];
export function refTargets(ref, doc, tree = treeIndex(), limit = 3) {
  const exts = /\.[^/]+$/.test(ref) ? [""] : SCRIPT_EXTS;
  const hit = (p) =>
    tree.dirs.has(p)
      ? p
      : exts.map((e) => p + e).find((f) => tree.files.has(f));
  const rel = posix.normalize(posix.join(posix.dirname(doc), ref));
  const exact = [
    ...new Set(
      [ref, rel]
        .filter((p) => !p.startsWith(".."))
        .map(hit)
        .filter(Boolean),
    ),
  ];
  if (exact.length || ref.startsWith("..")) return exact;
  const out = [];
  for (const e of exts) {
    for (const p of tree.tails) {
      if (!p.endsWith(`/${ref}${e}`) || out.includes(p)) continue;
      out.push(p);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

function resolution(ref, doc, tree) {
  const hit = refTargets(ref, doc, tree, 1)[0];
  if (!hit) return null;
  const rel = posix.normalize(posix.join(posix.dirname(doc), ref));
  const exts = /\.[^/]+$/.test(ref) ? [""] : SCRIPT_EXTS;
  return [ref, rel].some((p) => exts.some((e) => p + e === hit))
    ? "exact"
    : "tail";
}

const slugLike = (ref, tree) => {
  const segs = ref.split("/");
  return (
    segs.length === 2 &&
    !segs.some((s) => s.includes(".")) &&
    !tree.dirNames.has(segs[0])
  );
};

const SCAFFOLD_RE =
  /(?:^|[\s;&|(])(?:npx\s+(?:-\S+\s+)*(?:create-[\w-]+|[\w@/.-]*generator)|(?:npm|yarn|pnpm|bun)\s+(?:create|init)\s+[\w@]|(?:npm|yarn|pnpm)\s+(?:i|install|add|global\s+add)\s+(?:-g\s+|--global\s+)?[\w@/.-]*(?:generator|create-)|cookiecutter\s|copier\s+copy\s|django-admin\s+startproject|rails\s+new\s|cargo\s+(?:new|generate)\s|dotnet\s+new\s)/;
const CD_RE = /(?:^|[\s;&|(])(?:cd|pushd)\s+([^\s;&|)]+)/g;

function scaffoldedSpans(text, tree) {
  const lines = text.split(/\r?\n/);
  const outside = outsideCodeBlocks(text);
  const code = lines.map(() => []);
  for (const b of codeBlocks(text)) {
    if (!SHELL_LANG_RE.test(b.lang ?? "")) continue;
    for (let i = b.start; i < b.end - 1; i++)
      code[i].push(lines[i].replace(/^\s*(?:\$|>|PS[^>]*>)\s+/, ""));
  }
  outside.forEach((l, i) => {
    for (const m of l.matchAll(/`([^`]+)`/g)) code[i].push(m[1]);
  });
  const inRepo = (dir) => {
    const d = dir.replace(/^\.\//, "").replace(/\/+$/, "");
    return (
      !d ||
      d === "." ||
      d.startsWith("..") ||
      /[$<{%]/.test(d) ||
      tree.dirs.has(d) ||
      tree.tails.some((p) => p.endsWith(`/${d}`))
    );
  };
  const spans = [];
  let cloned = false;
  let from = null;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s{0,3}#{1,6}\s/.test(outside[i])) {
      if (from !== null) spans.push([from, i + 1]);
      from = null;
      cloned = false;
    }
    for (const c of code[i]) {
      if (/\bgit\s+clone\s/.test(c)) cloned = true;
      const leaves = [...c.matchAll(CD_RE)].some(
        (m) => !cloned && !inRepo(m[1]),
      );
      if (from === null && (SCAFFOLD_RE.test(c) || leaves)) from = i + 2;
    }
  }
  if (from !== null) spans.push([from, Infinity]);
  return (line) => spans.some(([a, b]) => line >= a && line < b);
}

function ignoredPaths(paths) {
  const list = [...new Set(paths)].filter((p) => p && !p.startsWith(".."));
  if (!list.length) return new Set();
  let out;
  try {
    out = execFileSync("git", ["check-ignore", "--no-index", "--", ...list], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch (e) {
    out = typeof e.stdout === "string" ? e.stdout : ""; // exit 1: none matched
  }
  return new Set(out.split(/\r?\n/).filter(Boolean));
}

export function checkRefs(doc, text, taskRunners, tree = treeIndex()) {
  const index = targetIndex(taskRunners);
  const target = ([runner, name]) =>
    name === null ? index.has(runner) : Boolean(index.get(runner)?.has(name));
  const scaffolded = scaffoldedSpans(text, tree);
  const out = [];
  const missing = [];
  for (const r of namedRefs(text, { skip: scaffolded })) {
    if (r.kind === "command") {
      out.push({ ...r, found: r.targets.every(target) });
      continue;
    }
    const how = resolution(r.ref, doc, tree);
    const found = how !== null;
    if (!found && r.kind === "path" && slugLike(r.ref, tree)) continue;
    const ref = { ...r, found, ...(how === "tail" ? { tail: true } : {}) };
    if (!found) missing.push(ref);
    out.push(ref);
  }
  const relOf = (ref) => posix.normalize(posix.join(posix.dirname(doc), ref));
  const ignored = ignoredPaths(missing.flatMap((r) => [r.ref, relOf(r.ref)]));
  return out.filter(
    (r) => r.found || !(ignored.has(r.ref) || ignored.has(relOf(r.ref))),
  );
}

export function docRefs(docs, taskRunners) {
  const tree = treeIndex();
  let checked = 0;
  const broken = [];
  const tail = [];
  const names = [];
  for (const doc of docs) {
    const text = readSafe(doc);
    if (text == null) continue;
    for (const r of checkRefs(doc, text, taskRunners, tree)) {
      if (r.kind === "command") continue;
      checked++;
      if (!r.found)
        broken.push({ doc, line: r.line, kind: r.kind, ref: r.ref });
      else if (r.tail) tail.push({ doc, line: r.line, ref: r.ref });
    }
    for (const n of docNames(doc, text, tree))
      if (!n.found) names.push({ doc, line: n.line, ref: n.ref });
  }
  return {
    docs,
    checked,
    broken: broken.slice(0, MAX_BROKEN),
    broken_count: broken.length,
    tail_matches: tail.slice(0, MAX_BROKEN),
    tail_count: tail.length,
    missing_names: names.slice(0, MAX_BROKEN),
    missing_names_count: names.length,
  };
}

export function docNames(doc, text, tree = treeIndex()) {
  const scaffolded = scaffoldedSpans(text, tree);
  const names = namedRefs(text, { names: true, skip: scaffolded }).filter(
    (r) => r.kind === "name",
  );
  const base = new Set(tree.tails.map((p) => posix.basename(p)));
  const ignored = ignoredPaths(
    names.filter((n) => !base.has(n.ref)).map((n) => n.ref),
  );
  return names.map((n) => ({
    line: n.line,
    kind: "name",
    ref: n.ref,
    found: base.has(n.ref) || ignored.has(n.ref),
  }));
}
