import { list } from "../../verdicts/helpers.mjs";
import { checkOf } from "../../checks.mjs";

export const STALE_DAYS = 30;
export const OVERSIZED_PERCENT = 2;
export const OVERSIZED_PARTIAL = 10;
export const SMALL_CODEBASE = 10000;
export const GLOSSARY_TIP = checkOf("domain-glossary").tip;

export function appEvidence(rows) {
  const bad = rows.filter((r) => r.status !== "Pass");
  const shown = (bad.length ? bad : rows).map((r) => r.text);
  const prefix =
    rows.length > 1
      ? `${rows.length - bad.length}/${rows.length} apps pass; `
      : "";
  return `${prefix}${list(shown, 2)}.`;
}
