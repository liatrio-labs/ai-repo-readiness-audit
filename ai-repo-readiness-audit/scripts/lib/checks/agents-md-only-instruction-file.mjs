import { verdict } from "../verdicts/helpers.mjs";
import { scoreSetup } from "./lib/agents-setup.mjs";

export const check = {
  id: "agents-md-only-instruction-file",

  needs: ["briefing.setup"],
  inputs: ["briefing.setup", "briefing.harnesses", "briefing.harness_source"],
  score: ({ briefing: b }, ctx) => {
    const v = scoreSetup(b.setup, ctx.harnesses ?? b.harnesses);
    const guess = b.setup.kind === "claude_only" && ctx.harnesses === null;
    return {
      ...verdict(
        v.status,
        guess
          ? `${v.evidence} (harnesses from ${b.harness_source})`
          : v.evidence,
        v.remediation,
      ),
      ...(guess ? { confidence: "candidate" } : {}),
    };
  },
};
