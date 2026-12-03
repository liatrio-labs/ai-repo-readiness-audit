import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSkillVersion } from "../../../ai-repo-readiness-audit/scripts/lib/skill-version.mjs";

export const REPO_ROOT = resolve(
  fileURLToPath(import.meta.url),
  "..",
  "..",
  "..",
  "..",
);
export const SKILL_DIR = "ai-repo-readiness-audit";
// The marketplace's name is what users type after the @ when they install, so
// it stays the same when the repo moves or is renamed.
export const MARKETPLACE = "ai-repo-readiness-audit";
const OWNER = "Liatrio";

export const CLAUDE_MARKETPLACE = ".claude-plugin/marketplace.json";
export const CODEX_MARKETPLACE = ".agents/plugins/marketplace.json";
export const CODEX_PLUGIN = ".codex-plugin/plugin.json";
export const MANIFESTS = [CLAUDE_MARKETPLACE, CODEX_MARKETPLACE, CODEX_PLUGIN];

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

function field(frontmatter, key) {
  const value = frontmatter
    .match(new RegExp(`^${key}:[ \\t]*(.+)$`, "m"))?.[1]
    .trim();
  if (!value)
    throw new Error(
      `${SKILL_DIR}/SKILL.md: no one-line "${key}:" in the frontmatter`,
    );
  return value.replace(/^(["'])(.*)\1$/, "$2");
}

export function readSkill(root = REPO_ROOT) {
  const text = readFileSync(join(root, SKILL_DIR, "SKILL.md"), "utf8");
  const fm = text.match(FRONTMATTER)?.[1];
  if (!fm) throw new Error(`${SKILL_DIR}/SKILL.md: no frontmatter`);
  const version = parseSkillVersion(text);
  if (!version) throw new Error(`${SKILL_DIR}/SKILL.md: no metadata.version`);
  const description = field(fm, "description");
  const summary = description.match(/^.*?\.(?=\s|$)/)?.[0] ?? description;
  return { name: field(fm, "name"), description, summary, version };
}

const json = (data) => `${JSON.stringify(data, null, 2)}\n`;

export function render(root = REPO_ROOT) {
  const { name, description, summary, version } = readSkill(root);
  return {
    // Claude Code: the plugin is the skill folder itself. strict: false lets
    // the marketplace entry stand in for a plugin.json, and `skills` points at
    // the folder's own SKILL.md.
    [CLAUDE_MARKETPLACE]: json({
      name: MARKETPLACE,
      owner: { name: OWNER },
      metadata: { description: summary },
      plugins: [
        {
          name,
          description,
          version,
          source: `./${SKILL_DIR}`,
          strict: false,
          skills: ["./"],
        },
      ],
    }),
    // Codex: a plugin's `skills` must name a folder that holds a SKILL.md, not
    // the plugin's own root, so the plugin is the repo root and points at the
    // skill folder.
    [CODEX_MARKETPLACE]: json({
      name: MARKETPLACE,
      interface: { displayName: "AI Readiness Audit" },
      plugins: [
        {
          name,
          source: { source: "local", path: "./" },
          policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
          category: "Productivity",
        },
      ],
    }),
    [CODEX_PLUGIN]: json({
      name,
      version,
      description,
      author: { name: OWNER },
      skills: `./${SKILL_DIR}`,
      interface: {
        displayName: "AI Readiness Audit",
        shortDescription: summary,
        developerName: OWNER,
        category: "Productivity",
        capabilities: ["Interactive"],
      },
    }),
  };
}

export function writeManifests(root = REPO_ROOT) {
  const changed = [];
  for (const [path, text] of Object.entries(render(root))) {
    const file = join(root, path);
    let current = null;
    try {
      current = readFileSync(file, "utf8");
    } catch {
      /* new file */
    }
    if (current === text) continue;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    changed.push(path);
  }
  return changed;
}

export function staleManifests(root = REPO_ROOT) {
  return Object.entries(render(root))
    .filter(([path, text]) => {
      try {
        return readFileSync(join(root, path), "utf8") !== text;
      } catch {
        return true;
      }
    })
    .map(([path]) => path);
}
