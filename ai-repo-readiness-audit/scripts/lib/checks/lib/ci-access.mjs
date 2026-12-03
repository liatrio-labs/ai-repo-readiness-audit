import { verdict, isClaude } from "../../verdicts/helpers.mjs";
import { PARSED_CI } from "../../detectors/security.mjs";

export { PARSED_CI };

export const HOOK_HARNESSES = {
  cursor: "cursor",
  gemini: "gemini",
  "gemini-cli": "gemini",
  windsurf: "windsurf",
  aider: "aider",
};
export const hookSlug = (h) =>
  isClaude(h)
    ? "claude-code"
    : (HOOK_HARNESSES[h.trim().toLowerCase()] ?? null);
export const HOOK_KINDS = ["edit", "pre_commit"];

export const noCi = () =>
  verdict(
    "N/A",
    "guardrails.ci_workflows.detected: false — no CI to read or trigger.",
  );
export const READ_COMMANDS = {
  "github-actions": "gh run list --limit 1",
  "gitlab-ci": "glab ci list --per-page 1",
  "azure-pipelines": "az pipelines runs list --top 1",
};
export const providers = (ci) => [
  ...new Set(
    [...(ci.workflows ?? []), ...(ci.other_provider_files ?? [])].map(
      (w) => w.provider,
    ),
  ),
];
export const readCommand = (ci) =>
  READ_COMMANDS[providers(ci).find((p) => READ_COMMANDS[p])] ?? null;
export const HOST_CI = {
  github: "github-actions",
  gitlab: "gitlab-ci",
  "azure-devops": "azure-pipelines",
};
export const TRIGGER_CHECKS = {
  github: "gh api repos/{owner}/{repo} --jq .permissions.push",
  gitlab: "glab api projects/:id (permissions access_level 30+)",
};
export const hostOf = (ciProvider) =>
  Object.keys(HOST_CI).find((h) => HOST_CI[h] === ciProvider);
