export const BRANCH = "chore/audit-refresh";
export const REPORTS = [
  "docs/ai-native-audit.json",
  "docs/ai-native-audit.html",
];

const REPORT_STATUS = /^( M|\?\?|M | A|A ) docs\/ai-native-audit\.(json|html)$/;

export function unexpectedChanges(porcelain) {
  return porcelain
    .split("\n")
    .filter((line) => line !== "" && !REPORT_STATUS.test(line));
}

export function staleReason(before, after) {
  const was = before?.generated_at ?? "";
  const now = after?.generated_at ?? "";
  if (now && now > was) return null;
  return `The agent did not write a new report (generated_at: '${now}', before: '${was}').`;
}

export function normalizeAudit(audit) {
  const { narrative: _narrative, ...summary } = audit?.summary ?? {};
  void _narrative;
  return {
    summary,
    checks: (audit?.checks ?? []).map(({ id, status }) => ({ id, status })),
  };
}

export function scoresChanged(before, after) {
  return stable(normalizeAudit(before)) !== stable(normalizeAudit(after));
}

function stable(value) {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : v,
  );
}

// Claude's execution file is a JSON array, or several JSON values back to back.
export function parseExecution(text) {
  const events = [];
  const push = (value) =>
    Array.isArray(value) ? value.forEach(push) : events.push(value);
  try {
    push(JSON.parse(text));
    return events;
  } catch {
    // Fall through to one value per line.
  }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      push(JSON.parse(line));
    } catch {
      // A line that isn't JSON is not an event.
    }
  }
  return events;
}

export function executionSummary(events) {
  const result = events.filter((e) => e?.type === "result").at(-1);
  let message = result?.result ?? "";
  if (!message) {
    message =
      events
        .filter((e) => e?.type === "assistant")
        .flatMap((e) => e.message?.content ?? [])
        .filter((c) => c?.type === "text")
        .map((c) => c.text)
        .at(-1) ?? "";
  }
  const denied = (result?.permission_denials ?? [])
    .map((d) => `${d.tool_name}: ${JSON.stringify(d.tool_input)}`.slice(0, 300))
    .slice(0, 20);
  return { message, denied };
}

export function prBody({ before, after, online, branch = BRANCH, runUrl }) {
  const note = online
    ? "Run unattended, with `--online`: host facts were read through `gh`, but answers weren't confirmed or saved. Scores can differ from an interactive run."
    : "Run unattended, without `--online`: answers weren't confirmed or saved, and checks that need host facts (branch protection, secret scanning) are unverified or N/A. Scores can differ from an interactive run.";
  const block = (text) => ["```text", text.replace(/\n+$/, ""), "```"];
  return [
    "Refreshes the readiness report: the `ai-repo-readiness-audit` skill, run with Claude on `main`.",
    "",
    "**Before**",
    "",
    ...block(before),
    "",
    "**After**",
    "",
    ...block(after),
    "",
    note,
    "",
    `This branch (\`${branch}\`) is owned by the bot: it is reset from \`main\` and force-pushed on every run, so don't push to it.`,
    "",
    `[Workflow run](${runUrl})`,
    "",
  ].join("\n");
}

// The --force-with-lease argument: the tip just fetched, or, when the remote
// branch doesn't exist yet, an empty expectation that only succeeds while it
// is still absent.
export function leaseArg(branch, remoteSha) {
  return `--force-with-lease=${branch}:${remoteSha ?? ""}`;
}
