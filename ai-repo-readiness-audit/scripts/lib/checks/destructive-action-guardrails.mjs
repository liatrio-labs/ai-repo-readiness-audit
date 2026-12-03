import { list, verdict } from "../verdicts/helpers.mjs";
import { GUARD_SOURCES } from "../verdicts/harness-facts.mjs";
import { harnessKey } from "../verdicts/mcp-harness.mjs";

export const check = {
  id: "destructive-action-guardrails",

  needs: ["agents_md_signals.destructive"],
  inputs: [
    "agents_md_signals.destructive.harness_guards",
    "agents_md_signals.destructive.prose_commands",
    "agents_md_signals.destructive.prose_hits",
  ],
  score: ({ briefing: a, agents_md_signals: { destructive: d } }, ctx) => {
    const g = d.harness_guards ?? { rules: {}, confirm: [], shell_allowed: [] };
    const keys = [
      ...new Set((ctx.harnesses ?? ["claude-code"]).map(harnessKey)),
    ];
    const targets = keys.filter((h) => GUARD_SOURCES[h]);
    const prose = d.prose_commands ?? [];
    const unguarded = keys.filter((h) => !GUARD_SOURCES[h]);
    const proseRow = unguarded.length
      ? [
          {
            h: unguarded.join(", "),
            cmds: prose,
            prose: true,
            enforced: prose.length >= 2,
            unsure: false,
          },
        ]
      : [];
    const rows = targets.map((h) => {
      const cmds = [
        ...new Set(GUARD_SOURCES[h].rules.flatMap((f) => g.rules[f] ?? [])),
      ];
      const hook = g.confirm.find((c) => c.harness === h);
      const shell = GUARD_SOURCES[h].rules.find((f) =>
        (g.shell_allowed ?? []).includes(f),
      );
      return {
        h,
        cmds,
        hook,
        shell,
        enforced: cmds.length >= 2 || Boolean(hook),
        unsure: (cmds.length < 2 && Boolean(hook)) || Boolean(shell),
      };
    });
    const proseText = `${a.exists ? a.actual_name : "AGENTS.md"} names ${prose.length ? list(prose, 3) : "no destructive command"}`;
    const rowText = [
      ...rows.map(
        (r) =>
          `${r.h}: ${[r.cmds.length || !r.hook ? `blocks ${r.cmds.length ? list(r.cmds, 3) : "none"}` : "", r.shell ? `but ${r.shell} allows a shell, which runs any command (to confirm)` : "", r.hook ? `a hook in ${r.hook.file} (to confirm what it blocks)` : ""].filter(Boolean).join(", ")}`,
      ),
      ...(proseRow.length && rows.length
        ? [`${proseRow[0].h}: AGENTS.md only`]
        : []),
    ];
    const trust = rows.some(
      (r) => GUARD_SOURCES[r.h].trust && (r.cmds.length || r.hook),
    )
      ? " Codex and Gemini ignore committed config until the folder is trusted."
      : "";
    const evidence = `${rowText.join("; ")}${rowText.length ? "; " : ""}${proseText}.${trust}`;
    const short = rows.filter((r) => !r.enforced).map((r) => r.h);
    const fix = short.length
      ? `Deny or ask before destructive commands (rm -rf, git push --force, git reset --hard) in ${list(short, 3)}'s committed settings or a pre-tool hook, and name them in AGENTS.md.`
      : `Name the destructive commands (rm -rf, git push --force, git reset --hard) agents must not run without asking in AGENTS.md: ${proseRow[0]?.h} has no settings that block them.`;
    if (!rows.length) {
      const why = `${proseText}; no targeted agent tool has committed guard settings.`;
      return prose.length >= 2
        ? verdict("Pass", why)
        : verdict(
            prose.length ? "Partial" : "Fail",
            why,
            "Name the destructive commands (rm -rf, git push --force, git reset --hard) agents must not run without asking in AGENTS.md.",
          );
    }
    const asCandidate = (v) =>
      rows.some((r) => r.unsure) ? { ...v, confidence: "candidate" } : v;
    if (rows.every((r) => r.enforced) && proseRow.every((r) => r.enforced))
      return asCandidate(verdict("Pass", evidence));
    if (rows.some((r) => r.enforced || r.cmds.length) || prose.length >= 2)
      return asCandidate(verdict("Partial", evidence, fix));
    return verdict("Fail", evidence, fix);
  },
};
