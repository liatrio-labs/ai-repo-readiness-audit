import { verdict } from "../verdicts/helpers.mjs";
import { names } from "./lib/evidence.mjs";
import { notDeployed } from "./lib/observability.mjs";

export const check = {
  id: "reversible-releases",

  needs: ["handoff.deployable", "handoff.reversibility"],
  inputs: [
    "handoff.deployable",
    "handoff.reversibility.feature_flags",
    "handoff.reversibility.staged_rollout",
    "handoff.reversibility.rollback_docs",
  ],
  score: ({ handoff: { deployable: d, reversibility: r } }) => {
    if (!d.deployable) return notDeployed();
    const rb = r.rollback_docs[0];
    const parts = [
      [
        "flags",
        r.feature_flags.length ? names(r.feature_flags) : null,
        "a feature-flag SDK (e.g. OpenFeature)",
      ],
      [
        "staged rollout",
        r.staged_rollout.length ? names(r.staged_rollout) : null,
        "a canary or staged rollout (Argo Rollouts, Flagger)",
      ],
      [
        "rollback docs",
        rb ? `${rb.path}:${rb.line}` : null,
        'a "Rollback" section in the runbook',
      ],
    ];
    const evidence =
      parts.map(([k, v]) => `${k}: ${v ?? "none"}`).join("; ") + ".";
    const missing = parts.filter(([, v]) => !v);
    if (!missing.length) return verdict("Pass", evidence);
    const status = missing.length === parts.length ? "Fail" : "Partial";
    return verdict(
      status,
      evidence,
      `Add ${missing.map(([, , fix]) => fix).join(", ")}.`,
    );
  },
};
