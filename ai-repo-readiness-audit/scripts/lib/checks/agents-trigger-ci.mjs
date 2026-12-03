import { candidate, list, verdict } from "../verdicts/helpers.mjs";
import { noCi, providers, TRIGGER_CHECKS, hostOf } from "./lib/ci-access.mjs";
import { hitAt } from "./lib/evidence.mjs";

export const check = {
  id: "agents-trigger-ci",

  needs: ["ci_access", "guardrails.ci_workflows"],
  inputs: [
    "online.push_access",
    "security_gates.ci_lifecycle.union_events",
    "ci_access.ci_mcp_servers",
    "ci_access.trigger_commands",
    "ci_access.push_ci_lines",
  ],
  score: ({
    ci_access: a,
    guardrails: { ci_workflows: ci },
    security_gates: sg,
    online,
  }) => {
    if (!ci.detected) return noCi();
    const events = sg?.ci_lifecycle?.union_events ?? [];
    const runsOn = events.filter((e) =>
      [
        "push",
        "pull_request",
        "merge_group",
        "manual",
        "tag",
        "external",
      ].includes(e),
    );
    const docs = [...a.trigger_commands, ...a.push_ci_lines].slice(0, 2);
    const plus = docs.length
      ? `; the docs give ${list(
          docs.map((h) => `${hitAt(h)} "${h.text.slice(0, 40)}"`),
          2,
        )}`
      : "";
    if (events.length && !runsOn.length) {
      const v = verdict(
        "Fail",
        `CI runs only on ${list(events, 3) || "no parsed event"}: nothing an agent can start by pushing, opening a PR or dispatching.`,
        "Run CI on pull requests (or push), or add a manual trigger (workflow_dispatch) an agent can start.",
      );
      return providers(ci).every((p) => p === "github-actions")
        ? v
        : candidate(v);
    }
    const on = runsOn.length ? ` and CI runs on ${list(runsOn, 3)}` : "";
    const fix =
      "Give the agent's identity push access (a branch push or PR starts CI), or configure the git host's MCP server.";
    const r = online?.push_access;
    if (r?.status === "answered" && r.can_push)
      return verdict(
        "Pass",
        `--online: \`${r.command}\` says the signed-in identity can push${on}${plus}.`,
      );
    if (a.ci_mcp_servers.length)
      return candidate(
        verdict(
          "Pass",
          `ci_access.ci_mcp_servers: ${list(a.ci_mcp_servers)}, a git-host MCP server that can start CI${on}${plus}.`,
        ),
      );
    if (r?.status === "answered")
      return verdict(
        "Fail",
        `--online: \`${r.command}\` says the signed-in identity can't push${plus}.`,
        fix,
      );
    const why = !online?.requested
      ? "no --online"
      : `--online: ${r?.reason ?? online.reason ?? "not read"}`;
    const cmd =
      TRIGGER_CHECKS[online?.provider] ??
      TRIGGER_CHECKS[
        providers(ci)
          .map(hostOf)
          .find((h) => TRIGGER_CHECKS[h])
      ];
    return candidate(
      verdict(
        "N/A",
        `Unverified (${why}): ${cmd ? `run \`${cmd}\`` : "check the agent's identity can push"}; Pass if it can push${runsOn.length ? ` (CI runs on ${list(runsOn, 3)})` : ""}${plus}.`,
        fix,
      ),
    );
  },
};
