import { verdict } from "../verdicts/helpers.mjs";
import { names } from "./lib/evidence.mjs";
import { notDeployed } from "./lib/observability.mjs";

export const check = {
  id: "incident-playbooks",

  needs: ["handoff.deployable", "handoff.incident"],
  inputs: [
    "handoff.deployable",
    "handoff.incident.alerts",
    "handoff.incident.procedures",
  ],
  score: ({ handoff: { deployable: d, incident: i } }) => {
    if (!d.deployable) return notDeployed();
    const proc = i.procedures[0];
    const evidence =
      `alerts: ${i.alerts.length ? names(i.alerts) : "none"}; ` +
      `procedures: ${proc ? `${proc.path}${proc.line ? `:${proc.line}` : ""} (${proc.source})` : "none"}.`;
    if (i.alerts.length && proc) return verdict("Pass", evidence);
    if (i.alerts.length)
      return verdict(
        "Partial",
        evidence,
        "Add docs/RUNBOOK.md with incident and on-call steps, and link it from AGENTS.md.",
      );
    if (proc)
      return verdict(
        "Partial",
        evidence,
        "Define alerts as code (Prometheus rules, Datadog or CloudWatch monitors) that page the on-call rotation.",
      );
    return verdict(
      "Fail",
      evidence,
      "Add alert rules as code that page on-call, and a docs/RUNBOOK.md incident procedure.",
    );
  },
};
