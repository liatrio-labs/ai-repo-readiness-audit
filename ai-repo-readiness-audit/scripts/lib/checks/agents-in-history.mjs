import { candidate, list, uniq, verdict } from "../verdicts/helpers.mjs";
import { day } from "./lib/code-health.mjs";
import { SHALLOW_NOTE, shallowOf } from "../detectors/history.mjs";

export const check = {
  id: "agents-in-history",

  needs: ["momentum.agent_commits", "momentum.ci_agents"],
  inputs: [
    "momentum.agent_commits",
    "momentum.ci_agents[].agent",
    "momentum.ci_agents[].path",
    "git_history.shallow",
  ],
  score: (facts) => {
    const {
      momentum: { agent_commits: c, ci_agents: ci },
    } = facts;
    const cut = shallowOf(facts);
    const shallow = cut ? `${SHALLOW_NOTE}; ` : "";
    const ciText = ci.length
      ? `CI agents: ${list(uniq(ci.map((a) => `${a.agent} (${a.path})`)), 2)}`
      : "";
    if (c.agent_commits_in_window) {
      const by = Object.entries(c.by_agent)
        .map(([a, n]) => `${a} ${n}`)
        .join(", ");
      return verdict(
        "Pass",
        `${shallow}${c.agent_commits_in_window}/${c.commits_in_window} commits (${c.agent_share_percent}%) in the ${c.window_days} days to ${day(c.latest_commit_iso)} have agent markers (${by}).${ciText ? ` ${ciText}.` : ""}`,
      );
    }
    const window = `No agent markers in ${c.commits_in_window} commits since ${day(c.window_start_iso) ?? "the first commit"}`;
    const demote = (v) => (cut ? candidate(v) : v);
    const o = c.older_agent_commit;
    if (ci.length || o) {
      const older = o
        ? `; last agent commit ${o.sha} (${day(o.date)}, ${o.agents.join(", ")}) predates the window`
        : "";
      return demote(
        verdict(
          "Partial",
          `${shallow}${window}${older}${ciText ? `; ${ciText}` : ""}.`,
          "Land agent work through normal PRs with Co-Authored-By trailers so agent contributions show in recent history.",
        ),
      );
    }
    return demote(
      verdict(
        "Fail",
        `${shallow}${window} and no agent workflows in CI.`,
        "Have agents open PRs through the normal gates with Co-Authored-By trailers, or add an agent workflow (e.g. claude-code-action).",
      ),
    );
  },
};
