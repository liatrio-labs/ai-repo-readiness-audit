// import(), not
// require(): Node 22.0–22.11 throws ERR_REQUIRE_ESM on an ES module, and this
// skill supports Node.js 22 or later.

import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));

export async function loadChecks() {
  const found = new Map();
  for (const name of readdirSync(root)) {
    if (!name.endsWith(".mjs") || name === "load.mjs") continue;
    const mod = await import(pathToFileURL(join(root, name)).href);
    const check = mod.check;
    if (!check?.id) continue;
    if (found.has(check.id)) throw new Error(`duplicate check id ${check.id}`);
    found.set(check.id, check);
  }
  return [...found.values()];
}
