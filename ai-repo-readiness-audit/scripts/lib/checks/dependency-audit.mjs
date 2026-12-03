import { q, list, verdict, sourcesText } from "../verdicts/helpers.mjs";

export const check = {
  id: "dependency-audit",

  needs: ["security_gates.dependency_audit", "security_gates.sca"],
  inputs: [
    "security_gates.dependency_audit.detected",
    "security_gates.dependency_audit.sources",
    "security_gates.sca.detected",
    "inventory.ecosystems.detected[].dep_audit_tools",
  ],
  score: ({ security_gates: { dependency_audit: d, sca }, inventory }) => {
    if (d.detected)
      return verdict(
        "Pass",
        `dependency_audit.tools: ${list(d.tools)}; sources: ${sourcesText(d.sources)}.`,
      );
    const ecos = inventory?.ecosystems?.detected;
    if (ecos && !ecos.some((e) => e.dep_audit_tools.length)) {
      return verdict(
        "N/A",
        `No detected ecosystem has a package-manager audit command (ecosystems: ${q(ecos.map((e) => e.name))}).`,
      );
    }
    const fix =
      "Run the package manager's audit command (npm audit, pip-audit, cargo audit, govulncheck) in CI or pre-commit.";
    if (sca.detected)
      return verdict(
        "Partial",
        `dependency_audit.detected: false; sca.detected: true (${list(sca.tools)}).`,
        fix,
      );
    return verdict(
      "Fail",
      "dependency_audit.detected: false and sca.detected: false.",
      fix,
    );
  },
};
