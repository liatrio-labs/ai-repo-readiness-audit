import { list, verdict } from "../verdicts/helpers.mjs";
import { appStatus, appGap } from "./lib/observability.mjs";

export const check = {
  id: "structured-observability",

  needs: ["handoff.observability"],
  inputs: [
    "handoff.observability.apps",
    "handoff.observability.non_app_projects",
    "handoff.observability.repo_health",
  ],
  score: ({ handoff: { observability: o } }) => {
    if (!o.apps.length) {
      return verdict(
        "N/A",
        `No server framework in ${o.non_app_projects} project root${o.non_app_projects === 1 ? "" : "s"}; libraries and CLIs aren't scored.`,
      );
    }
    const health = o.apps.flatMap((a) => a.health).concat(o.repo_health);
    const healthText = `health: ${health.length ? list(health, 1) : "none"}`;
    const statuses = o.apps.map(appStatus);
    if (o.apps.length === 1) {
      const [a] = o.apps;
      const evidence =
        `${a.dir} (${a.frameworks.join(", ")}): logs ${a.structured_logs.map((h) => h.name).join(", ") || "none"}; ` +
        `telemetry ${a.telemetry.map((h) => h.name).join(", ") || "none"}; ${healthText}.`;
      if (statuses[0] === "Pass") return verdict("Pass", evidence);
      return verdict(
        statuses[0],
        evidence,
        `Add ${appGap(a)} to ${a.dir}, e.g. pino or structlog with JSON output and an OpenTelemetry SDK.`,
      );
    }
    const passing = statuses.filter((s) => s === "Pass").length;
    const gaps = o.apps.filter((a) => appStatus(a) !== "Pass");
    const evidence =
      `${passing}/${o.apps.length} apps have structured logs and traces/metrics` +
      `${
        gaps.length
          ? `; ${list(
              gaps.map((a) => `${a.dir} lacks ${appGap(a)}`),
              2,
            )}`
          : ""
      }; ${healthText}.`;
    if (!gaps.length) return verdict("Pass", evidence);
    const status = statuses.every((s) => s === "Fail") ? "Fail" : "Partial";
    return verdict(
      status,
      evidence,
      `Add structured JSON logging and an OpenTelemetry or Prometheus SDK to ${list(
        gaps.map((a) => a.dir),
        2,
      )}.`,
    );
  },
};
