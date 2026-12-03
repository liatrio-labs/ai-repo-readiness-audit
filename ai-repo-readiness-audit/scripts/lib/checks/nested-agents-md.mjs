import { verdict } from "../verdicts/helpers.mjs";
import { scorePackages } from "./lib/agents-setup.mjs";

export const check = {
  id: "nested-agents-md",

  needs: ["inventory.projects", "briefing.harnesses"],
  inputs: [
    "answers.monorepo",
    "agents_md_signals.monorepo_packages",
    "inventory.projects.suggested_monorepo",
    "inventory.projects.list[].instruction",
    "briefing.harnesses",
  ],
  score: (facts, ctx) => {
    const p = facts.inventory.projects;
    const hs = ctx.harnesses ?? facts.briefing.harnesses;
    if (ctx.monorepo === "no")
      return verdict(
        "N/A",
        'answers.monorepo: "no" — not a monorepo; nested AGENTS.md not needed.',
      );
    if (Array.isArray(ctx.monorepo)) {
      const mp = facts.agents_md_signals?.monorepo_packages;
      const label = `answers.monorepo: ${ctx.monorepo.join(",")}`;
      if (!mp?.dir_count) {
        return verdict(
          "Fail",
          `${label}; no tracked dirs match the globs.`,
          "Check the package globs, then add AGENTS.md to each package dir.",
        );
      }
      return scorePackages(mp.dirs, hs, label, mp.dir_count - mp.dirs.length);
    }
    if (!p.suggested_monorepo)
      return verdict(
        "N/A",
        `inventory.projects.suggested_monorepo: false (${p.suggested_monorepo_reason}).`,
      );
    const nonRoot = p.list.filter((r) => r.dir !== ".");
    const members = nonRoot.filter((r) => r.workspace_member);
    const rows = (members.length ? members : nonRoot).map((r) => ({
      dir: r.dir,
      ...r.instruction,
    }));
    const sample = p.truncated
      ? ` (sample of ${p.list.length} of ${p.total} projects)`
      : "";
    return scorePackages(
      rows,
      hs,
      `suggested_monorepo: ${p.suggested_monorepo_reason}${sample}`,
    );
  },
};
