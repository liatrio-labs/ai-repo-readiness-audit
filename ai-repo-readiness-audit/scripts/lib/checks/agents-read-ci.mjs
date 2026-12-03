import { candidate, list, verdict } from "../verdicts/helpers.mjs";
import { noCi, providers, readCommand, HOST_CI } from "./lib/ci-access.mjs";
import { hitAt } from "./lib/evidence.mjs";

export const check = {
  id: "agents-read-ci",

  needs: ["ci_access", "guardrails.ci_workflows"],
  inputs: [
    "online.ci_read",
    "ci_access.ci_mcp_servers",
    "ci_access.read_commands",
    "guardrails.ci_workflows.workflows[].provider",
  ],
  score: ({ ci_access: a, guardrails: { ci_workflows: ci }, online }) => {
    if (!ci.detected) return noCi();
    const docs = a.read_commands.length
      ? `; the docs give ${list(
          a.read_commands.map((h) => `${hitAt(h)} "${h.text.slice(0, 40)}"`),
          2,
        )}`
      : "";
    const fix =
      "Sign the host CLI in (gh, glab or az) with read access to CI, or configure the git host's MCP server, so an agent can read CI status and logs.";
    const native = HOST_CI[online?.provider];
    const r = native && providers(ci).includes(native) ? online.ci_read : null;
    const unread = providers(ci).filter((p) => p !== native);
    const settle = (v) =>
      unread.length
        ? candidate({
            ...v,
            evidence: `${v.evidence} CI also runs on ${list(unread, 2)}, which the host CLI doesn't read: confirm an agent can read it.`,
          })
        : v;
    if (r?.status === "answered" && r.can_read && r.runs > 0)
      return settle(
        verdict("Pass", `--online: \`${r.command}\` listed a CI run${docs}.`),
      );
    if (a.ci_mcp_servers.length)
      return candidate(
        verdict(
          "Pass",
          `ci_access.ci_mcp_servers: ${list(a.ci_mcp_servers)}, a git-host MCP server that can read CI status${docs}.`,
        ),
      );
    if (r?.status === "answered" && !r.can_read)
      return settle(
        verdict(
          "Fail",
          `--online: \`${r.command}\` was refused (${r.reason})${docs}.`,
          fix,
        ),
      );
    const why = !online?.requested
      ? "no --online"
      : !r
        ? `--online: CI here is ${list(providers(ci), 2) || "unknown"}, which the host CLI doesn't read`
        : r.status === "answered"
          ? `--online: \`${r.command}\` listed no runs`
          : `--online: ${r.reason}`;
    const cmd = readCommand(ci);
    return candidate(
      verdict(
        "N/A",
        `Unverified: CI read access wasn't tested (${why}). Run ${cmd ? `\`${cmd}\`` : "the CI provider's CLI or API to list one run"} (read-only): Pass if it lists runs, Fail if refused${docs}.`,
        fix,
      ),
    );
  },
};
