import { readFileSync } from "node:fs";

export const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const METADATA_VERSION = /^metadata:[ \t]*\r?\n((?:[ \t]+.*(?:\r?\n|$))*)/m;
const VERSION_LINE = /^([ \t]+version:[ \t]*)(["']?)([^"'\r\n]*)\2[ \t]*$/m;

export function parseSkillVersion(text) {
  const fm = String(text ?? "").match(FRONTMATTER);
  const block = fm?.[1].match(METADATA_VERSION)?.[1];
  const value = block?.match(VERSION_LINE)?.[3].trim();
  return value && SEMVER.test(value) ? value : null;
}

export function setSkillVersion(text, version) {
  if (!SEMVER.test(version))
    throw new Error(`not a MAJOR.MINOR.PATCH version: ${version}`);
  const fm = String(text).match(FRONTMATTER);
  const block = fm?.[1].match(METADATA_VERSION);
  if (!block || !VERSION_LINE.test(block[1]))
    throw new Error("SKILL.md frontmatter has no metadata.version line");
  const newBlock = block[1].replace(
    VERSION_LINE,
    (_, lead) => `${lead}"${version}"`,
  );
  const newFm = fm[1].replace(block[1], newBlock);
  return text.replace(fm[1], newFm);
}

export function readSkillVersion(path) {
  try {
    return parseSkillVersion(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}
