import { isClaude } from "../../verdicts/helpers.mjs";

export const harnessSlug = (h) =>
  isClaude(h)
    ? "claude"
    : /^codex/i.test(h.trim())
      ? "codex"
      : /^gemini/i.test(h.trim())
        ? "gemini"
        : "other";

export function sandboxFix(per, docker) {
  const claude = per
    .filter(([h]) => harnessSlug(h) === "claude")
    .map(([, d]) => d);
  if (claude.some((d) => d.sandbox === "advisory")) {
    return "A committed sandbox.enabled is advisory: commands run unsandboxed if it can't start. Set sandbox.failIfUnavailable to true; managed settings make it mandatory.";
  }
  if (docker.length && claude.some((d) => d.sandbox !== "configured")) {
    return `The Claude sandbox can't run docker (${docker[0]}): enable it with failIfUnavailable and list docker in sandbox.excludedCommands, or use a devcontainer with a firewall.`;
  }
  if (
    per.some(
      ([, d]) => d.sandbox === "documented" || d.network === "documented",
    )
  ) {
    return "Back the documented sandbox and egress approach with config (a sandbox setting or devcontainer firewall); a doc line alone isn't a boundary.";
  }
  return "Run agents in a sandbox or devcontainer with an egress allowlist, deny reads of secret paths (e.g. Read(./.env)), and document it in AGENTS.md.";
}
