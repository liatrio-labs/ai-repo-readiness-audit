import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "self-checking-briefing",

  needs: ["agents_md", "claude_md", "momentum.briefing_checks"],
  inputs: ["agents_md.exists", "claude_md.exists", "momentum.briefing_checks"],
  score: ({
    agents_md: a,
    claude_md: c,
    momentum: { briefing_checks: hits },
  }) => {
    if (!a.exists && !c.exists)
      return verdict(
        "N/A",
        'agents_md.exists: false — covered by "AGENTS.md is the only instruction file".',
      );
    const text = (hs) =>
      list(
        hs.map((h) => `${h.tool} (${h.source} ${h.path})`),
        2,
      );
    const covering = hits.filter((h) => h.covers_briefing);
    if (covering.length)
      return verdict("Pass", `Briefing checked by ${text(covering)}.`);
    if (hits.length) {
      return verdict(
        "Partial",
        `${text(hits)} run, but not on AGENTS.md/CLAUDE.md (no briefing path or root *.md glob).`,
        "Point the link or command check at AGENTS.md and CLAUDE.md (or a root **/*.md glob) so the briefing itself is verified.",
      );
    }
    return verdict(
      "Fail",
      "No link checker, doc command runner or audit run in CI or hooks; markdown linting alone doesn't count.",
      "Add a CI job that checks the briefing's links and commands, e.g. lychee on AGENTS.md, or run audit.mjs in CI.",
    );
  },
};
