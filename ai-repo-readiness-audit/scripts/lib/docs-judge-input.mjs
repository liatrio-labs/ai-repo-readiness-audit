import { execFileSync } from "node:child_process";
import {
  checkRefs,
  docNames,
  refTargets,
  treeIndex,
} from "./detectors/doc-refs.mjs";
import { detectTaskRunners } from "./detectors/inventory.mjs";
import { isEngineCopy } from "./detectors/not-source.mjs";
import {
  insideRepo,
  isArmOutput,
  literal,
  readSafe,
  trackedFiles,
} from "./detectors/utils.mjs";
import { codePathspecs } from "./wayfinding.mjs";
import {
  DEEPEN_COMMAND,
  SHALLOW_NOTE,
  isShallow,
} from "./detectors/history.mjs";

export const DEFAULT_MAX = 60_000;
const DOC_MAX = 20_000;
const NAMED_MAX = 20_000;
const FILE_MAX = 4_000;
const MAX_COMMITS = 100;
const notTheRepos = (p) => isArmOutput(p) || isEngineCopy(p);

function git(args) {
  try {
    return execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 256 * 1024 * 1024,
    });
  } catch {
    return "";
  }
}

const clip = (text, max) =>
  Buffer.byteLength(text) <= max
    ? text
    : `${Buffer.from(text)
        .subarray(0, max)
        .toString("utf8")
        .replace(/\uFFFD$/, "")}\n[… truncated at ${max} bytes]\n`;

function shallowWarning(shallow) {
  if (!shallow) return null;
  return `=== WARNING: ${SHALLOW_NOTE.toUpperCase()} ===\n${SHALLOW_NOTE}: the code commits since the doc last changed may be missing or wrong (a doc older than the cut-off seems to change at it). Judge the doc from the current content below, not the commit list, and start Check docs-match-code's evidence with "${SHALLOW_NOTE};". For the full list, deepen with \`${DEEPEN_COMMAND}\` and run this again.`;
}

function lineNumberedDoc(doc, text) {
  const numbered = text
    .split(/\r?\n/)
    .map((l, i) => `${String(i + 1).padStart(5)}  ${l}`)
    .join("\n");
  return `=== DOC ${doc} (line-numbered) ===\n${clip(numbered, DOC_MAX)}`;
}

function whatDocNames(doc, text, refs, tree) {
  const refLines = [...refs, ...docNames(doc, text, tree)]
    .sort((a, b) => a.found - b.found || a.line - b.line)
    .map(
      (r) =>
        `${r.found ? "found    " : "NOT FOUND"}  line ${r.line}  ${r.kind}  ${r.ref}`,
    );
  return `=== WHAT THE DOC NAMES (checked against the repo now) ===\n${refLines.join("\n") || "(nothing)"}`;
}

function skippedRepoPath(p) {
  return `--- ${p} (${isArmOutput(p) ? "ARM's own output" : "a copy of ARM itself"}, not shown)`;
}

function folderEntries(p, files) {
  return `--- ${p}/ (folder, current entries)\n${[...files]
    .filter((f) => f.startsWith(`${p}/`))
    .map((f) => f.slice(p.length + 1))
    .slice(0, 60)
    .join("\n")}`;
}

function pathContentSnippet(p, files) {
  if (!files.has(p)) return folderEntries(p, files);
  if (!insideRepo(p)) return `--- ${p} (symlink outside the repo, not read)`;
  return `--- ${p} (current)\n${clip(readSafe(p) ?? "", FILE_MAX)}`;
}

function namedPathEntries(refs, doc, tree, files) {
  const named = [];
  const namedPaths = new Set();
  for (const r of refs.filter((x) => x.found && x.kind !== "command")) {
    for (const p of refTargets(r.ref, doc, tree)) {
      if (namedPaths.has(p)) continue;
      namedPaths.add(p);
      if (notTheRepos(p)) {
        named.push(skippedRepoPath(p));
        continue;
      }
      named.push(pathContentSnippet(p, files));
    }
  }
  return { named, namedPaths };
}

function commandBody(tr, name) {
  if (name === null) return Object.keys(tr.targets).slice(0, 30).join(", ");
  return tr.targets[name];
}

function namedCommandEntries(refs, runners) {
  const named = [];
  for (const r of refs.filter((x) => x.kind === "command")) {
    for (const [runner, name] of r.targets) {
      for (const tr of runners.filter((x) => x.runner === runner)) {
        const body = commandBody(tr, name);
        if (body != null)
          named.push(
            `--- ${runner} ${name ?? "(default)"} in ${tr.file} (current)\n${clip(String(body), FILE_MAX)}`,
          );
      }
    }
  }
  return named;
}

function currentNamedContent(named) {
  return `=== CURRENT CONTENT OF WHAT THE DOC NAMES ===\n${clip(named.join("\n\n") || "(nothing found to show)", NAMED_MAX)}`;
}

function commitsSinceDoc(doc) {
  return git(["log", "-1", "--format=%H %cs", "--", literal(doc)]).trim();
}

function commitSubjects(range, code) {
  return git([
    "log",
    "--no-merges",
    `--max-count=${MAX_COMMITS}`,
    "--format=%h %cs %s",
    range,
    "--",
    ...code,
  ]).trim();
}

function diffStat(range, code) {
  return git(["diff", "--stat=120", range, "--", ...code])
    .trim()
    .split("\n")
    .slice(-60)
    .join("\n");
}

function namedPathDiff(range, namedPaths) {
  const diffPaths = [...namedPaths].filter((p) => !notTheRepos(p));
  if (!diffPaths.length) return "";
  const hidden = trackedFiles()
    .filter(notTheRepos)
    .map((p) => `:(exclude,literal)${p}`);
  return git([
    "diff",
    "-U2",
    range,
    "--",
    ...diffPaths.map(literal),
    ...hidden,
  ]);
}

function otherPathDiff(range, code, namedPaths) {
  return git([
    "diff",
    "-U2",
    range,
    "--",
    ...code,
    ...[...namedPaths].map((p) => `:(exclude,literal)${p}`),
  ]);
}

function codeCommitsSince(doc, namedPaths, shallow, parts, maxBytes) {
  const since = commitsSinceDoc(doc);
  if (!since) {
    return "=== CODE COMMITS SINCE THE DOC LAST CHANGED ===\n(the doc has no commit in this history)";
  }
  const [sha, date] = since.split(" ");
  const range = `${sha}..HEAD`;
  const code = codePathspecs();
  const subjects = commitSubjects(range, code);
  const stat = diffStat(range, code);
  const shallowNote = shallow ? `; ${SHALLOW_NOTE.toLowerCase()}` : "";
  const head = `=== CODE COMMITS SINCE THE DOC LAST CHANGED (${sha.slice(0, 7)}, ${date}${shallowNote}) ===\n${subjects || "(none)"}\n\n=== DIFF STAT ===\n${stat || "(none)"}\n\n=== DIFF HUNKS (named paths first) ===\n`;
  const used =
    Buffer.byteLength(parts.join("\n\n")) + Buffer.byteLength(head) + 4;
  return (
    head +
    clip(
      `${namedPathDiff(range, namedPaths)}${otherPathDiff(range, code, namedPaths)}` ||
        "(none)\n",
      Math.max(0, maxBytes - used - 64),
    )
  );
}

export function judgeInput(doc, maxBytes = DEFAULT_MAX) {
  const text = readSafe(doc);
  if (text == null) return null;
  const tree = treeIndex();
  const { files } = tree;
  const runners = detectTaskRunners();
  const refs = checkRefs(doc, text, runners, tree);
  const shallow = isShallow();
  const parts = [];
  const warn = shallowWarning(shallow);
  if (warn) parts.push(warn);
  parts.push(lineNumberedDoc(doc, text));
  parts.push(whatDocNames(doc, text, refs, tree));
  const { named, namedPaths } = namedPathEntries(refs, doc, tree, files);
  named.push(...namedCommandEntries(refs, runners));
  parts.push(currentNamedContent(named));
  parts.push(codeCommitsSince(doc, namedPaths, shallow, parts, maxBytes));
  return clip(parts.join("\n\n"), maxBytes);
}
