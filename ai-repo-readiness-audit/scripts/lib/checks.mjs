import { readFileSync } from "node:fs";

const MANIFEST = JSON.parse(
  readFileSync(new URL("./checks.json", import.meta.url), "utf8"),
);

export const PHASES = MANIFEST.phases;

export const CHECKS = PHASES.flatMap((p) =>
  p.criteria.flatMap((cr) =>
    cr.checks.map((id) => ({
      id,
      phase: p.slug,
      phaseName: p.name,
      criterion: cr.name,
      ...MANIFEST.checks[id],
    })),
  ),
);

const INDEX = new Map(CHECKS.map((c, i) => [c.id, i]));

export const CHECK_IDS = CHECKS.map((c) => c.id);
export const SECTIONS = PHASES.map((p) => p.slug);

export const isCheck = (id) => INDEX.has(id);

export const checkOf = (id) => (INDEX.has(id) ? CHECKS[INDEX.get(id)] : null);

export const numberOf = (id) => (INDEX.has(id) ? INDEX.get(id) + 1 : null);

export const sectionOf = (id) => checkOf(id)?.phase ?? null;

export const byOrder = (a, b) =>
  (INDEX.get(a.id ?? a) ?? Infinity) - (INDEX.get(b.id ?? b) ?? Infinity);
