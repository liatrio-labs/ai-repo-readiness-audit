import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "no-committed-specs",

  needs: ["specs.tracked_files"],
  inputs: [
    "specs.tracked_roots",
    "specs.tracked_files",
    "specs.tracked_count",
    "specs.root",
  ],
  score: ({ specs }) => {
    const n = specs.tracked_count;
    if (n) {
      const roots = specs.tracked_roots;
      const shown = specs.tracked_files.slice(0, 5);
      const more = n > shown.length ? ` +${n - shown.length} more` : "";
      return verdict(
        "Fail",
        `${n} spec file${n === 1 ? " is" : "s are"} committed under ${list(
          roots.map((r) => `${r}/`),
          2,
        )}: ${shown.join(", ")}${more}.`,
        `Run \`git rm -r --cached ${roots.join(" ")}\`, add ${roots.length === 1 ? "it" : "them"} to .gitignore, and keep specs local or in your issue tracker.`,
      );
    }
    if (specs.detected)
      return verdict(
        "Pass",
        `Spec files at ${specs.root}/ are on disk but not committed.`,
      );
    return verdict("Pass", "No spec files are committed.");
  },
};
