import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "ignore-rules",

  needs: ["foundations.ignore"],
  score: ({ foundations: { ignore: g } }) => {
    if (!g.gitignore) {
      return verdict(
        "Fail",
        "foundations.ignore.gitignore: false — no root .gitignore.",
        "Add a .gitignore covering .env files, dependency folders, build output and editor/OS files.",
      );
    }
    const committed = [...g.committed.env, ...g.committed.deps];
    if (committed.length) {
      return verdict(
        "Fail",
        `Committed: ${list(committed, 3)}.`,
        `Remove ${list(committed, 2)} from git (git rm --cached) and ignore them.`,
      );
    }
    const applies = Object.entries(g.categories)
      .filter(([, c]) => c.applies)
      .map(([k]) => k);
    const missing = applies.filter((k) => !g.categories[k].covered);
    const detail = (k) => {
      const c = g.categories[k];
      if (k === "env")
        return c.ignored.includes(".env.example")
          ? "env (.env.example ignored)"
          : "env (.env)";
      if (k === "editor")
        return g.committed.editor.length
          ? `editor (committed ${g.committed.editor[0]})`
          : "editor (.DS_Store, .idea/, *.swp)";
      return `${k} (${c.missing[0]})`;
    };
    const evidence =
      `.gitignore covers ${applies.length - missing.length}/${applies.length} categories` +
      `${missing.length ? `; missing ${list(missing.map(detail), 2)}` : ` (${applies.join(", ")})`}.`;
    if (!missing.length) return verdict("Pass", evidence);
    const fix = `Extend .gitignore to cover ${list(missing, 4)}${missing.includes("env") ? " (ignore .env but keep .env.example)" : ""}.`;
    return verdict(
      missing.length === applies.length ? "Fail" : "Partial",
      evidence,
      fix,
    );
  },
};
