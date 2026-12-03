import { at, list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "local-service-stand-ins",

  needs: ["foundations.services"],
  score: ({ foundations: { services: s } }) => {
    if (!s.dependencies.length)
      return verdict(
        "N/A",
        "No service drivers in manifests and no service env vars (DATABASE_URL, REDIS_URL, ...).",
      );
    const deps = s.dependencies.map((d) => `${d.service} (${d.sources[0]})`);
    const standIns = [
      ...s.compose.map((c) => c.path),
      ...s.testcontainers.map((t) => `${t.split(":")[0]} testcontainers`),
      ...s.orchestrators,
    ];
    const bare = s.dependencies
      .filter((d) => !d.stand_in)
      .map((d) => d.service);
    if (!standIns.length) {
      if (s.mock_docs.length) {
        const m = s.mock_docs[0];
        return verdict(
          "Partial",
          `Services: ${list(deps, 2)}; no stand-ins, docs describe mocks (${at(m.file, m.line)}).`,
          "Add a compose file (or testcontainers) that starts real local stand-ins, and document how to start it.",
        );
      }
      return verdict(
        "Fail",
        `Services: ${list(deps, 2)}; no compose file, testcontainers, Tilt or Skaffold.`,
        `Add a compose file with local ${list(bare, 3)} and document the command that starts it.`,
      );
    }
    const doc = s.start_docs[0];
    const evidence =
      `Services: ${list(
        s.dependencies.map((d) => d.service),
        4,
      )}; stand-ins: ${list(standIns, 2)}` +
      `${bare.length ? `; none for ${list(bare, 3)}` : ""}${doc ? `; started per ${at(doc.file, doc.line)}` : "; no start command documented"}.`;
    if (!bare.length && doc) return verdict("Pass", evidence);
    return verdict(
      "Partial",
      evidence,
      bare.length
        ? `Add local stand-ins for ${list(bare, 3)} to the compose file.`
        : "Document the command that starts the local services (e.g. docker compose up -d) in the README.",
    );
  },
};
