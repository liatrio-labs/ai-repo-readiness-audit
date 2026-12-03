#!/usr/bin/env node

import { staleManifests, writeManifests } from "./lib/plugin-manifests.mjs";

try {
  if (process.argv.includes("--check")) {
    const stale = staleManifests();
    if (stale.length) {
      process.stderr.write(
        `out of date: ${stale.join(", ")}. Run: node .github/scripts/plugin-manifests.mjs\n`,
      );
      process.exit(1);
    }
  } else {
    const changed = writeManifests();
    process.stdout.write(
      changed.length
        ? `wrote ${changed.join(", ")}\n`
        : "manifests already up to date\n",
    );
  }
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exit(1);
}
