import { list, rollUp, verdict } from "../verdicts/helpers.mjs";
import { appEvidence } from "./lib/size-bands.mjs";

export const check = {
  id: "contracts-in-source",

  needs: ["wayfinding.contracts"],
  inputs: [
    "wayfinding.contracts.apps",
    "wayfinding.contracts.shared",
    "inventory.projects.list[].dir",
  ],
  score: ({ wayfinding: { contracts: c } }) => {
    if (!c.apps.length) {
      return verdict(
        "N/A",
        "wayfinding.contracts.apps: [] — no web framework or database dependency in any app's manifests.",
      );
    }
    const rows = c.apps.map((a) => {
      const sides = [
        [
          "API",
          a.api,
          a.api_contracts.length ? a.api_contracts : c.shared.api_contracts,
        ],
        [
          "DB",
          a.db,
          a.data_contracts.length ? a.data_contracts : c.shared.data_contracts,
        ],
      ].filter(([, deps]) => deps.length);
      const missing = sides
        .filter(([, , found]) => !found.length)
        .map(([side]) => side);
      const status =
        missing.length === 0
          ? "Pass"
          : missing.length === sides.length
            ? "Fail"
            : "Partial";
      const text = `${a.dir}: ${sides.map(([side, deps, found]) => `${side} (${deps[0]}) → ${found[0] ?? "no contract"}`).join(", ")}`;
      return { dir: a.dir, status, missing, text };
    });
    const status = rollUp(rows);
    if (status === "Pass") return verdict("Pass", appEvidence(rows));
    const gaps = rows
      .filter((r) => r.missing.length)
      .map((r) => `${r.dir} ${r.missing.join("+")}`);
    return verdict(
      status,
      appEvidence(rows),
      `Commit an OpenAPI, GraphQL or proto spec for each API and a schema or migrations for each database (${list(gaps, 3)}).`,
    );
  },
};
