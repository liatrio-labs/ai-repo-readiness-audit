import { verdict } from "../../verdicts/helpers.mjs";

export const notDeployed = () =>
  verdict(
    "N/A",
    "handoff.deployable.deployable: false — no deploy workflow, container image, Kubernetes, IaC, platform config or server framework.",
  );

export const appStatus = (a) => {
  const n = (a.structured_logs.length > 0) + (a.telemetry.length > 0);
  return n === 2 ? "Pass" : n === 1 ? "Partial" : "Fail";
};
export const appGap = (a) =>
  [
    !a.structured_logs.length && "structured logs",
    !a.telemetry.length && "traces/metrics",
  ]
    .filter(Boolean)
    .join(" and ");
