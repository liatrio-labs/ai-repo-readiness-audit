import { REPO_ROOT, lib, makeRepo, gatherInProcess } from "./helpers.mjs";
import { CLAUDE, agentsFacts, doc, instruction, project } from "./facts.mjs";

const { buildVerdicts } = await lib("verdicts");

export const verdictOf = (check, patch, answers = CLAUDE) =>
  buildVerdicts(agentsFacts(patch), answers)[check];
export const statusOf = (check, patch, answers) =>
  verdictOf(check, patch, answers)?.status;
export const NO_AGENTS = {
  "briefing.state": "none",
  "briefing.reason": "no AGENTS.md or CLAUDE.md",
  "briefing.file": null,
};

export function repo(t, files, opts = {}) {
  const r = makeRepo({ files, ...opts });
  t.after(r.cleanup);
  return r.root;
}

export const audit = (root) => gatherInProcess(root);
export const verdict = (root, n) => audit(root).verdicts[n];
export const status = (root, n) => verdict(root, n)?.status;

export const lines = (n) => "const a = 1;\n".repeat(n);
export const pkg = (deps = {}) =>
  JSON.stringify({ name: "x", dependencies: deps });

export {
  REPO_ROOT,
  lib,
  makeRepo,
  gatherInProcess,
  CLAUDE,
  agentsFacts,
  doc,
  instruction,
  project,
  buildVerdicts,
};
