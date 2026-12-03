import { q, list, verdict } from "../verdicts/helpers.mjs";
import { hookSlug, HOOK_KINDS } from "./lib/ci-access.mjs";

export const check = {
  id: "agent-tool-hooks",

  needs: ["guardrails.agent_hooks.hooks"],
  inputs: [
    "guardrails.agent_hooks.by_harness",
    "guardrails.agent_hooks.hooks[].kind",
    "answers.harnesses",
  ],
  score: ({ guardrails: { agent_hooks: ah } }, ctx) => {
    const targeted = ctx.harnesses ?? ["claude-code"];
    const slugs = [...new Set(targeted.map(hookSlug).filter(Boolean))];
    const skipped = targeted.filter((h) => !hookSlug(h));
    const skipText = skipped.length
      ? ` Not inspectable: ${list(skipped)}.`
      : "";
    if (slugs.length === 0)
      return verdict(
        "N/A",
        `No targeted harness has a repo-level hook config the script reads (${list(targeted)}).`,
      );
    const per = slugs.map((s) => ({ s, kinds: ah.by_harness[s]?.kinds ?? [] }));
    const evidence = `agent_hooks by harness: ${per.map(({ s, kinds }) => `${s} ${kinds.length ? q(kinds) : "none"}`).join("; ")}.${skipText}`;
    const good = per.filter(({ kinds }) =>
      kinds.some((k) => HOOK_KINDS.includes(k)),
    );
    if (good.length === per.length) return verdict("Pass", evidence);
    if (good.length || per.some(({ kinds }) => kinds.length)) {
      return verdict(
        "Partial",
        evidence,
        "Add a format/lint-on-edit or pre-commit hook for every targeted harness (e.g. Claude Code PostToolUse on Edit|Write).",
      );
    }
    return verdict(
      "Fail",
      evidence,
      "Add agent hooks that run the formatter/linter after edits (e.g. Claude Code PostToolUse on Edit|Write).",
    );
  },
};
