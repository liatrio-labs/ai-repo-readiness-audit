import {
  answerText,
  candidate,
  list,
  rollUp,
  uniq,
  verdict,
} from "../verdicts/helpers.mjs";
import { areaText, HEALTH_HINTS } from "./lib/code-health.mjs";

function appStatus(a) {
  return a.areas_on_pr.length >= 2
    ? "Pass"
    : a.areas.length
      ? "Partial"
      : "Fail";
}

function watchedStatus(codeHealth, scanned) {
  return codeHealth === "yes"
    ? "Pass"
    : codeHealth === "partially" && scanned === "Fail"
      ? "Partial"
      : scanned;
}

function platformLabel(p) {
  return p.hosted
    ? `${p.name} (hosted checks API, --online: "${p.hosted.checks[0]}")`
    : `${p.name} (${p.path})`;
}

function toolLabels(h) {
  return uniq([
    ...h.platforms.map(platformLabel),
    ...h.analyzers.map((a) => `${a.name}${a.on_pr ? "" : " (not on PRs)"}`),
  ]);
}

function watchedEvidence(rows, tools, ctx) {
  const found = tools.length ? `; found ${list(tools, 2)}` : "";
  const failing = rows.filter((r) => r.status !== "Pass");
  const answer =
    ctx.code_health === null ? "" : `${answerText(ctx, "code_health")}; `;
  if (answer && !tools.length)
    return answer + "no code health platform config or analyzer in the repo.";
  if (rows.length === 1)
    return (
      answer +
      `On PRs: ${areaText(rows[0].areas_on_pr)}; anywhere: ${areaText(rows[0].areas)}${found}.`
    );
  return (
    answer +
    `${rows.length - failing.length}/${rows.length} apps cover 2+ areas on PRs; short: ${
      list(
        failing.map((r) => r.dir),
        2,
      ) || "none"
    }${found}.`
  );
}

function watchedHint(failing) {
  const hints = uniq(
    failing.flatMap((r) =>
      r.ecosystems.map((e) => HEALTH_HINTS[e]).filter(Boolean),
    ),
  );
  return hints.length ? ` (e.g. ${list(hints, 2)})` : "";
}

function nonPassVerdict(status, evidence, failing, ctx) {
  const hint = watchedHint(failing);
  const lead =
    ctx.code_health === "partially"
      ? "Have the code health platform analyze every pull request in every app, or run"
      : "Run";
  return verdict(
    status,
    evidence,
    status === "Partial"
      ? `${lead} analyzers for two of complexity, duplication, unused code, unused deps on PRs in every app${hint}.`
      : `Add a code health platform (SonarCloud, Qlty) or PR analyzers for complexity and duplication${hint}.`,
  );
}

function withOnline(v, online, ctx, evidence) {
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
}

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
    const rows = h.apps.map((a) => ({ ...a, status: appStatus(a) }));
    const scanned = rollUp(rows);
    const status = watchedStatus(ctx.code_health, scanned);
    const tools = toolLabels(h);
    const evidence = watchedEvidence(rows, tools, ctx);
    if (status === "Pass") return verdict("Pass", evidence);
    const failing = rows.filter((r) => r.status !== "Pass");
    return withOnline(
      nonPassVerdict(status, evidence, failing, ctx),
      online,
      ctx,
      evidence,
    );
  },
};
