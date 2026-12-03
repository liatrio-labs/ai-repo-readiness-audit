import { execFileSync } from "node:child_process";
import { byOrder, checkOf } from "../checks.mjs";

export const SHALLOW_NOTE = "Shallow clone, history cut off";
export const DEEPEN_COMMAND = "git fetch --depth=500";

export const HISTORY_CHECKS = [
  "skills-versioned",
  "commit-and-branch-conventions",
  "docs-match-code",
  "agents-in-history",
  "readiness-re-run",
].sort(byOrder);

const git = (...args) =>
  execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

export function isShallow() {
  try {
    return git("rev-parse", "--is-shallow-repository") === "true";
  } catch {
    return false;
  }
}

export function shallowWarning(commits, checks) {
  const held =
    commits == null
      ? "only part of the history"
      : `only ${commits} commit${commits === 1 ? "" : "s"}`;
  const names = checks.map((id) => checkOf(id)?.title ?? id);
  const affected = names.length
    ? `, so ${names.length === 1 ? "one check reads" : `${names.length} checks read`} too little history and ${names.length === 1 ? "is a candidate" : "are candidates"}: ${names.join("; ")}`
    : "";
  return `${SHALLOW_NOTE}: this clone holds ${held}${affected}. Deepen with \`${DEEPEN_COMMAND}\`, then re-run the audit.`;
}

export function gitHistory(inScope = () => true) {
  if (!isShallow())
    return {
      shallow: false,
      commits: null,
      checks: [],
      deepen_command: null,
      warning: null,
    };
  let commits = null;
  try {
    commits = Number(git("rev-list", "--count", "HEAD")) || 0;
  } catch {
    /* unborn HEAD */
  }
  const checks = HISTORY_CHECKS.filter(inScope);
  return {
    shallow: true,
    commits,
    checks,
    deepen_command: DEEPEN_COMMAND,
    warning: shallowWarning(commits, checks),
  };
}

export const shallowOf = (facts) => facts?.git_history?.shallow === true;
