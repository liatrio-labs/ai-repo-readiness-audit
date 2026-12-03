import { PHASES, checkOf } from "./checks.mjs";

export const ARM_PHASES = PHASES;

export function armOf(id) {
  const c = checkOf(id);
  return c ? { phase: c.phase, criterion: c.criterion } : null;
}

export function phaseIndexOf(row) {
  const c = checkOf(row?.id);
  return c ? ARM_PHASES.findIndex((p) => p.slug === c.phase) : -1;
}
