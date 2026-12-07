import { at, list, verdict } from "../verdicts/helpers.mjs";

function stepName(s) {
  return s.kind === "login" ? s.command : s.secret_file;
}

function consumerNote(a) {
  if (!a.consumer_count) return "";
  return `; ${a.consumer_count} for people installing the package left out (${at(a.consumer_steps[0].file, a.consumer_steps[0].line)})`;
}

function backedStepLabel(s) {
  if (s.env_path === "inline") {
    return `${stepName(s)} (inline at ${at(s.file, s.line)})`;
  }
  return `${stepName(s)} (${s.env.name} at ${at(s.env.file, s.env.line)})`;
}

function stepEvidenceParts(a, unbacked, backed) {
  if (!a.step_count) return [];
  const parts = [
    `${a.step_count - a.unbacked_count}/${a.step_count} login or secret-file steps have an env path`,
  ];
  if (unbacked.length) {
    parts.push(
      `none for ${list(
        unbacked.map((s) => `${stepName(s)} (${at(s.file, s.line)})`),
        2,
      )}`,
    );
    return parts;
  }
  parts.push(`e.g. ${list(backed.map(backedStepLabel), 2)}`);
  return parts;
}

function secretVarPart(a) {
  if (!a.secret_var_count) return null;
  const missing = a.undeclared_secret_vars.map(
    (v) => `${v.name} (${at(v.file, v.line)})`,
  );
  return `${a.secret_var_count - a.undeclared_secret_count}/${a.secret_var_count} secret-looking vars declared${missing.length ? `, missing ${list(missing, 2)}` : ""}`;
}

function unbackedFix(a, unbacked) {
  if (!unbacked.length) return null;
  const s = unbacked[0];
  const more =
    a.unbacked_count > 1 ? ", and one for each other step listed" : "";
  if (s.alternatives.length) {
    return `Document ${s.alternatives[0].replace(/\*$/, "<HOST>")} beside ${stepName(s)} (${at(s.file, s.line)})${more}, and read it in scripts`;
  }
  return `Replace ${stepName(s)} (${at(s.file, s.line)}) with a documented env var${more}`;
}

function undeclaredFix(a) {
  if (!a.undeclared_secret_count) return null;
  return `declare ${list(
    a.undeclared_secret_vars.map((v) => v.name),
    2,
  )} in .env.example`;
}

function remediationText(a, unbacked) {
  const fixes = [unbackedFix(a, unbacked), undeclaredFix(a)].filter(Boolean);
  const fix = `${fixes.join("; ")}; have tooling warn, not crash, when an API is unreachable.`;
  return fix[0].toUpperCase() + fix.slice(1);
}

function scoredVerdict(a, evidence, remediation) {
  if (a.unbacked_count === a.step_count && !a.secret_var_count) {
    return verdict("Fail", evidence, remediation);
  }
  return verdict("Partial", evidence, remediation);
}

export const check = {
  id: "env-only-configuration",

  needs: ["foundations.auth"],
  score: ({ foundations: { auth: a } }) => {
    const consumers = consumerNote(a);
    if (!a.step_count && !a.secret_var_count) {
      return verdict(
        "N/A",
        `No login or secret-file steps for developing the repo and no secret-looking variables read in code (${a.files_scanned} docs, scripts and CI files scanned)${consumers}.`,
      );
    }
    const unbacked = a.steps.filter((s) => !s.env_path);
    const backed = a.steps.filter((s) => s.env_path);
    const parts = stepEvidenceParts(a, unbacked, backed);
    const secret = secretVarPart(a);
    if (secret) parts.push(secret);
    const evidence = `${parts.join("; ")}${consumers}.`;
    if (!a.unbacked_count && !a.undeclared_secret_count) {
      return verdict("Pass", evidence);
    }
    return scoredVerdict(a, evidence, remediationText(a, unbacked));
  },
};
