import { at, q, list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "locked-dependencies",

  needs: ["foundations.locks"],
  score: ({ foundations: { locks: l } }) => {
    if (l.manifest_count === 0)
      return verdict(
        "N/A",
        "foundations.locks.manifests: [] — no package manifests.",
      );
    const unlocked = l.manifests.filter((m) => !m.locked).map((m) => m.path);
    const floats = l.floating.map((f) => `${at(f.path, f.line)} ${q(f.spec)}`);
    const missing = l.manifest_count - l.locked_count;
    const named = `${unlocked.slice(0, 2).join(", ")}${missing > 2 ? ` +${missing - 2} more` : ""}`;
    const evidence =
      `${l.locked_count}/${l.manifest_count} manifests locked` +
      `${missing ? `; unlocked: ${named}` : ""}${floats.length ? `; floating: ${list(floats, 2)}` : ""}.`;
    if (l.locked_count === 0)
      return verdict(
        "Fail",
        evidence,
        `Commit a lockfile (or build-tool wrapper) for ${list(unlocked, 2)}.`,
      );
    if (l.locked_count === l.manifest_count && !l.floating_count)
      return verdict("Pass", evidence);
    return verdict(
      "Partial",
      evidence,
      unlocked.length
        ? `Commit lockfiles for ${list(unlocked, 2)}${floats.length ? " and pin the floating versions" : ""}.`
        : "Pin the floating versions (latest, *, -SNAPSHOT, +, unpinned requirements) to exact releases.",
    );
  },
};
