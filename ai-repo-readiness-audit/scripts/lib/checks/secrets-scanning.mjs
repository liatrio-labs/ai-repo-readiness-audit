import {
  list,
  verdict,
  sourcesText,
  answerText,
} from "../verdicts/helpers.mjs";

function onlineHostScanning(online) {
  return online?.secret_scanning?.status === "answered"
    ? online.secret_scanning
    : null;
}

function secretsEvidence(s, host, online, answer, ctx) {
  return [
    s.detected
      ? `secrets_scanning.tools: ${list(s.tools)}; sources: ${sourcesText(s.sources)}`
      : "No secrets scanner in CI or pre-commit",
    host
      ? `${online.provider} secret scanning ${host.scanning ? "on" : "off"}, push protection ${host.push_protection ? "on" : "off"} (--online)`
      : null,
    answer ? answerText(ctx, "secret_scanning") : null,
  ]
    .filter(Boolean)
    .join("; ");
}

function unverifiedHostWhy(online) {
  if (!online?.requested) return "no --online";
  const reason =
    online.secret_scanning?.reason ??
    (online.status === "unverifiable"
      ? online.reason
      : `not read from ${online.provider ?? "this host"}`);
  return `--online: ${reason}`;
}

function hasPreCommitSource(s) {
  return s.sources.some((x) => x.source === "pre_commit");
}

function scoreSecrets(s, online, ctx) {
  const host = onlineHostScanning(online);
  const answer = host ? null : (ctx.secret_scanning ?? null);
  const push = host ? host.push_protection : answer === "push-protection";
  const scans = push || (host ? host.scanning : answer === "scanning");
  const evidence = secretsEvidence(s, host, online, answer, ctx);
  const fix =
    "Turn on push protection, or add the secrets scanner to pre-commit, so secrets are caught before they enter history.";
  if (push || hasPreCommitSource(s)) return verdict("Pass", `${evidence}.`);
  if (s.detected || scans) return verdict("Partial", `${evidence}.`, fix);
  if (host || answer)
    return verdict(
      "Fail",
      `${evidence}.`,
      "Turn on the host's secret scanning with push protection, or add a secrets scanner (e.g. gitleaks) to pre-commit.",
    );
  return {
    ...verdict(
      "N/A",
      `Unverified: no secrets scanner in CI or pre-commit, and host scanning isn't in the repo (${unverifiedHostWhy(online)}). Ask the user (answers.secret_scanning), or use --online.`,
      "Turn on the host's secret scanning with push protection, or add a secrets scanner (e.g. gitleaks) to pre-commit.",
    ),
    confidence: "candidate",
  };
}

export const check = {
  id: "secrets-scanning",

  needs: ["security_gates.secrets_scanning"],
  inputs: [
    "security_gates.secrets_scanning.detected",
    "security_gates.secrets_scanning.sources[].source",
    "online.secret_scanning",
    "answers.secret_scanning",
  ],
  score: ({ security_gates: { secrets_scanning: s }, online }, ctx = {}) =>
    scoreSecrets(s, online, ctx),
};
