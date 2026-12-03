import {
  answerText,
  candidate,
  list,
  rollUp,
  uniq,
  verdict,
} from "../verdicts/helpers.mjs";
import { areaText, HEALTH_HINTS } from "./lib/code-health.mjs";

export const check = {
  id: "code-health-watched",

  needs: ["momentum.code_health"],
  inputs: [
    "answers.code_health",
    "momentum.code_health.apps",
    "momentum.code_health.platforms",
    "momentum.code_health.analyzers",
    "online.hosted_checks",
  ],
  score: ({ momentum: { code_health: h }, online }, ctx) => {
    if (!h.apps.length)
      return verdict(
        "N/A",
        "No project roots or code ecosystems in inventory; no app code to watch.",
      );
    const rows = h.apps.map((a) => ({
      ...a,
      status:
        a.areas_on_pr.length >= 2
          ? "Pass"
          : a.areas.length
            ? "Partial"
            : "Fail",
    }));
    const scanned = rollUp(rows);
    const status =
      ctx.code_health === "yes"
        ? "Pass"
        : ctx.code_health === "partially" && scanned === "Fail"
          ? "Partial"
          : scanned;
    const platform = (p) =>
      p.hosted
        ? `${p.name} (hosted checks API, --online: "${p.hosted.checks[0]}")`
        : `${p.name} (${p.path})`;
    const tools = uniq([
      ...h.platforms.map(platform),
      ...h.analyzers.map((a) => `${a.name}${a.on_pr ? "" : " (not on PRs)"}`),
    ]);
    const found = tools.length ? `; found ${list(tools, 2)}` : "";
    const failing = rows.filter((r) => r.status !== "Pass");
    const answer =
      ctx.code_health === null ? "" : `${answerText(ctx, "code_health")}; `;
    const evidence =
      answer +
      (answer && !tools.length
        ? "no code health platform config or analyzer in the repo."
        : rows.length === 1
          ? `On PRs: ${areaText(rows[0].areas_on_pr)}; anywhere: ${areaText(rows[0].areas)}${found}.`
          : `${rows.length - failing.length}/${rows.length} apps cover 2+ areas on PRs; short: ${
              list(
                failing.map((r) => r.dir),
                2,
              ) || "none"
            }${found}.`);
    if (status === "Pass") return verdict("Pass", evidence);
    const hints = uniq(
      failing.flatMap((r) =>
        r.ecosystems.map((e) => HEALTH_HINTS[e]).filter(Boolean),
      ),
    );
    const hint = hints.length ? ` (e.g. ${list(hints, 2)})` : "";
    const lead =
      ctx.code_health === "partially"
        ? "Have the code health platform analyze every pull request in every app, or run"
        : "Run";
    const v = verdict(
      status,
      evidence,
      status === "Partial"
        ? `${lead} analyzers for two of complexity, duplication, unused code, unused deps on PRs in every app${hint}.`
        : `Add a code health platform (SonarCloud, Qlty) or PR analyzers for complexity and duplication${hint}.`,
    );
    const hc = online?.hosted_checks;
    if (!hc) return v;
    const asked = ctx.code_health !== null;
    if (hc.status !== "answered")
      return asked
        ? v
        : candidate({
            ...v,
            evidence: `--online: hosted checks not read (${hc.reason.slice(0, 80)}). ${evidence}`,
          });
    if (!hc.runs_seen)
      return asked
        ? v
        : candidate({
            ...v,
            evidence: `--online: no check runs on the ${hc.commits_read} commit(s) read. ${evidence}`,
          });
    return {
      ...v,
      evidence: `--online: no code health app among ${hc.runs_seen} checks read. ${evidence}`,
    };
  },
};
