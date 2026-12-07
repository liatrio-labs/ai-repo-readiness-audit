import { readFileSync } from "node:fs";

const SKILL_MD = readFileSync(
  new URL("../../ai-repo-readiness-audit/SKILL.md", import.meta.url),
  "utf8",
);

export function skillSection(fromHeading, toHeading) {
  const start = SKILL_MD.indexOf(fromHeading);
  const end = SKILL_MD.indexOf(toHeading, start);
  if (start < 0 || end < 0)
    throw new Error(`SKILL.md has no "${fromHeading}" … "${toHeading}" span`);
  return SKILL_MD.slice(start, end).trim();
}
