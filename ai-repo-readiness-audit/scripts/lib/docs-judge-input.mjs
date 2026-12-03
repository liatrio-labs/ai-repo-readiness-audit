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

export function judgeInput(doc, maxBytes = DEFAULT_MAX) {
  const text = readSafe(doc);
  if (text == null) return null;
  const tree = treeIndex();
  const { files } = tree;
  const runners = detectTaskRunners();
  const refs = checkRefs(doc, text, runners, tree);
  const parts = [];
  const shallow = isShallow();
  if (shallow) {
    parts.push(
      `=== WARNING: ${SHALLOW_NOTE.toUpperCase()} ===\n${SHALLOW_NOTE}: the code commits since the doc last changed may be missing or wrong (a doc older than the cut-off seems to change at it). Judge the doc from the current content below, not the commit list, and start Check docs-match-code's evidence with "${SHALLOW_NOTE};". For the full list, deepen with \`${DEEPEN_COMMAND}\` and run this again.`,
    );
  }

  const numbered = text
    .split(/\r?\n/)
    .map((l, i) => `${String(i + 1).padStart(5)}  ${l}`)
    .join("\n");
  parts.push(`=== DOC ${doc} (line-numbered) ===\n${clip(numbered, DOC_MAX)}`);

  const refLines = [...refs, ...docNames(doc, text, tree)]
    .sort((a, b) => a.found - b.found || a.line - b.line)
    .map(
      (r) =>
        `${r.found ? "found    " : "NOT FOUND"}  line ${r.line}  ${r.kind}  ${r.ref}`,
    );
  parts.push(
    `=== WHAT THE DOC NAMES (checked against the repo now) ===\n${refLines.join("\n") || "(nothing)"}`,
  );

  const named = [];
  const namedPaths = new Set();
  for (const r of refs.filter((x) => x.found && x.kind !== "command")) {
    for (const p of refTargets(r.ref, doc, tree)) {
      if (namedPaths.has(p)) continue;
      if (notTheRepos(p)) {
        named.push(
          `--- ${p} (${isArmOutput(p) ? "ARM's own output" : "a copy of ARM itself"}, not shown)`,
        );
        namedPaths.add(p);
        continue;
      }
      namedPaths.add(p);
      if (files.has(p))
        named.push(
          insideRepo(p)
            ? `--- ${p} (current)\n${clip(readSafe(p) ?? "", FILE_MAX)}`
            : `--- ${p} (symlink outside the repo, not read)`,
        );
      else
        named.push(
          `--- ${p}/ (folder, current entries)\n${[...files]
            .filter((f) => f.startsWith(`${p}/`))
            .map((f) => f.slice(p.length + 1))
            .slice(0, 60)
            .join("\n")}`,
        );
    }
  }
  for (const r of refs.filter((x) => x.kind === "command")) {
    for (const [runner, name] of r.targets) {
      for (const tr of runners.filter((x) => x.runner === runner)) {
        const body =
          name === null
            ? Object.keys(tr.targets).slice(0, 30).join(", ")
            : tr.targets[name];
        if (body != null)
          named.push(
            `--- ${runner} ${name ?? "(default)"} in ${tr.file} (current)\n${clip(String(body), FILE_MAX)}`,
          );
      }
    }
  }
  parts.push(
    `=== CURRENT CONTENT OF WHAT THE DOC NAMES ===\n${clip(named.join("\n\n") || "(nothing found to show)", NAMED_MAX)}`,
  );

  const since = git([
    "log",
    "-1",
    "--format=%H %cs",
    "--",
    literal(doc),
  ]).trim();
  if (!since) {
    parts.push(
      "=== CODE COMMITS SINCE THE DOC LAST CHANGED ===\n(the doc has no commit in this history)",
    );
  } else {
    const [sha, date] = since.split(" ");
    const range = `${sha}..HEAD`;
    const code = codePathspecs();
    const subjects = git([
      "log",
      "--no-merges",
      `--max-count=${MAX_COMMITS}`,
      "--format=%h %cs %s",
      range,
      "--",
      ...code,
    ]).trim();
    const stat = git(["diff", "--stat=120", range, "--", ...code])
      .trim()
      .split("\n")
      .slice(-60)
      .join("\n");
    const head = `=== CODE COMMITS SINCE THE DOC LAST CHANGED (${sha.slice(0, 7)}, ${date}${shallow ? `; ${SHALLOW_NOTE.toLowerCase()}` : ""}) ===\n${subjects || "(none)"}\n\n=== DIFF STAT ===\n${stat || "(none)"}\n\n=== DIFF HUNKS (named paths first) ===\n`;
    const diffPaths = [...namedPaths].filter((p) => !notTheRepos(p));
    const hidden = trackedFiles()
      .filter(notTheRepos)
      .map((p) => `:(exclude,literal)${p}`);
    const namedDiff = diffPaths.length
      ? git(["diff", "-U2", range, "--", ...diffPaths.map(literal), ...hidden])
      : "";
    const otherDiff = git([
      "diff",
      "-U2",
      range,
      "--",
      ...code,
      ...[...namedPaths].map((p) => `:(exclude,literal)${p}`),
    ]);
    const used =
      Buffer.byteLength(parts.join("\n\n")) + Buffer.byteLength(head) + 4;
    parts.push(
      head +
        clip(
          `${namedDiff}${otherDiff}` || "(none)\n",
          Math.max(0, maxBytes - used - 64),
        ),
    );
  }
  return clip(parts.join("\n\n"), maxBytes);
}
