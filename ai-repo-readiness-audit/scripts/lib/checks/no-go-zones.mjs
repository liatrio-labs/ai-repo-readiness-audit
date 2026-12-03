import { list, verdict } from "../verdicts/helpers.mjs";
import { NO_GO_SOURCES } from "../verdicts/harness-facts.mjs";
import { harnessKey } from "../verdicts/mcp-harness.mjs";

export const check = {
  id: "no-go-zones",

  scoreAnyway: (f) => Boolean(f.wayfinding?.no_go_zones?.block_files?.length),
  needs: ["wayfinding.no_go_zones"],
  inputs: [
    "wayfinding.no_go_zones.zones",
    "wayfinding.no_go_zones.boundaries_section",
    "wayfinding.no_go_zones.block_files",
    "briefing.file",
  ],
  score: ({ wayfinding: { no_go_zones: z }, agents_md_signals: sig }, ctx) => {
    const label = (x) => `${x.path} (${x.kinds.join("/")})`;
    const sec = z.boundaries_section;
    const where = sec
      ? `${z.agents_md}:${sec.line} "${sec.heading.replace(/^#+\s*/, "")}"`
      : null;
    if (!z.zone_count) {
      return sec
        ? verdict(
            "Pass",
            `${where}; no generated, vendored, migration or CODEOWNERS paths found.`,
          )
        : verdict(
            "N/A",
            "No generated, vendored, migration or CODEOWNERS-owned paths, and no boundaries section in AGENTS.md.",
          );
    }
    const hooks = new Set(
      (sig?.destructive?.harness_guards?.confirm ?? []).map((c) => c.harness),
    );
    const keys = [
      ...new Set((ctx.harnesses ?? ["claude-code"]).map(harnessKey)),
    ];
    const known = keys.filter((h) => NO_GO_SOURCES[h] && h !== "other");
    const rest = keys.filter((h) => !known.includes(h));
    const covers = (src, hook, x) =>
      hook ||
      (x.blocked_by ?? []).some(
        (f) => src.enforce.includes(f) || src.best.includes(f),
      ) ||
      ((!src.enforce.length || x.kinds.includes("codeowners")) &&
        Boolean(sec) &&
        x.mentioned);
    const rows = [
      ...known.map((h) => [h, NO_GO_SOURCES[h]]),
      ...(rest.length ? [[rest.join(", "), NO_GO_SOURCES.other]] : []),
    ].map(([h, src]) => {
      const hook = Boolean(src.hook && hooks.has(h));
      const ok = (z.coverage ?? [])
        .filter((g) => covers(src, hook, g))
        .reduce((t, g) => t + g.count, 0);
      return {
        h,
        src,
        hook,
        ok,
        missed: z.zones.filter((x) => !covers(src, hook, x)),
      };
    });
    const n = z.zone_count;
    const short = rows.filter((r) => r.ok < n);
    const missed = [...new Set(short.flatMap((r) => r.missed))];
    const evidence =
      `${n} no-go path${n === 1 ? "" : "s"}; covered for ${rows.map((r) => `${r.h} ${r.ok}/${n}${r.hook ? " (hook, to confirm)" : ""}`).join(", ")}` +
      `${missed.length ? `; missing ${list(missed.map(label), 2)}` : ""}${where ? `; ${where}` : "; no boundaries section"}.`;
    if (!short.length) return verdict("Pass", evidence);
    const paths = list(
      missed.map((x) => x.path),
      3,
    );
    const blockable = short.filter((r) => r.src.enforce.length);
    const fix = blockable.length
      ? `Block agent edits to ${paths} in ${list(
          blockable.map((r) => `${r.src.enforce[0]} (${r.h})`),
          2,
        )}${short.length > blockable.length || !sec ? ", and name them in an AGENTS.md Boundaries section" : ""}.`
      : `Add a Boundaries section to AGENTS.md naming the no-go paths (${paths}) and who must review them.`;
    const named = (z.coverage ?? []).some(
      (g) => g.mentioned || g.blocked_by.length,
    );
    return verdict(named ? "Partial" : "Fail", evidence, fix);
  },
};
