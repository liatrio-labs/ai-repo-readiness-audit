import { candidate, list, verdict } from "../verdicts/helpers.mjs";
import { noCi, providers, TRIGGER_CHECKS, hostOf } from "./lib/ci-access.mjs";
import { hitAt } from "./lib/evidence.mjs";

const AGENT_CI_EVENTS = [
  "push",
  "pull_request",
  "merge_group",
  "manual",
  "tag",
  "external",
];

const PUSH_FIX =
  "Give the agent's identity push access (a branch push or PR starts CI), or configure the git host's MCP server.";

function docsPlus(a) {
  const docs = [...a.trigger_commands, ...a.push_ci_lines].slice(0, 2);
  return docs.length
    ? `; the docs give ${list(
        docs.map((h) => `${hitAt(h)} "${h.text.slice(0, 40)}"`),
        2,
      )}`
    : "";
}

function unrunnableEventsResult(ci, events) {
  const v = verdict(
    "Fail",
    `CI runs only on ${list(events, 3) || "no parsed event"}: nothing an agent can start by pushing, opening a PR or dispatching.`,
    "Run CI on pull requests (or push), or add a manual trigger (workflow_dispatch) an agent can start.",
  );
  return providers(ci).every((p) => p === "github-actions") ? v : candidate(v);
}

function triggerCheckCmd(online, ci) {
  return (
    TRIGGER_CHECKS[online?.provider] ??
    TRIGGER_CHECKS[
      providers(ci)
        .map(hostOf)
        .find((h) => TRIGGER_CHECKS[h])
    ]
  );
}

function unverifiedWhy(online, r) {
  return !online?.requested
    ? "no --online"
    : `--online: ${r?.reason ?? online.reason ?? "not read"}`;
}

function unverifiedResult(online, ci, runsOn, plus) {
  const why = unverifiedWhy(online, online?.push_access);
  const cmd = triggerCheckCmd(online, ci);
  return candidate(
    verdict(
      "N/A",
      `Unverified (${why}): ${cmd ? `run \`${cmd}\`` : "check the agent's identity can push"}; Pass if it can push${runsOn.length ? ` (CI runs on ${list(runsOn, 3)})` : ""}${plus}.`,
      PUSH_FIX,
    ),
  );
}

function scorePushAccess({ a, ci, online, runsOn, on, plus }) {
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
      PUSH_FIX,
    );
  return unverifiedResult(online, ci, runsOn, plus);
}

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
    const runsOn = events.filter((e) => AGENT_CI_EVENTS.includes(e));
    const plus = docsPlus(a);
    if (events.length && !runsOn.length)
      return unrunnableEventsResult(ci, events);
    const on = runsOn.length ? ` and CI runs on ${list(runsOn, 3)}` : "";
    return scorePushAccess({ a, ci, online, runsOn, on, plus });
  },
};
