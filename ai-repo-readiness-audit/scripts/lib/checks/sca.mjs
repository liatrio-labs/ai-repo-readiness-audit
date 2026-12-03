import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "sca",

  needs: ["security_gates.sca", "security_gates.required_checks_signals"],
  inputs: [
    "security_gates.sca.detected",
    "security_gates.sca.tools",
    "security_gates.required_checks_signals.dependabot_config",
    "security_gates.required_checks_signals.renovate_config",
  ],
  score: ({ security_gates: { sca, required_checks_signals: sig } }) => {
    const bots = [sig.dependabot_config, sig.renovate_config]
      .filter((c) => c.exists)
      .map((c) => c.path);
    const evidence = `sca.detected: ${sca.detected}${sca.tools.length ? ` (${list(sca.tools)})` : ""}; dependency bot config: ${bots.length ? list(bots) : "none"}.`;
    if (sca.detected && bots.length) return verdict("Pass", evidence);
    if (sca.detected)
      return verdict(
        "Partial",
        evidence,
        "Add Dependabot or Renovate so vulnerable dependencies get update PRs automatically.",
      );
    if (bots.length)
      return verdict(
        "Partial",
        evidence,
        "Add an SCA scanner (e.g. dependency-review-action, OSV-Scanner, Trivy) to CI.",
      );
    return verdict(
      "Fail",
      evidence,
      "Add an SCA scanner to CI and a Dependabot or Renovate config.",
    );
  },
};
