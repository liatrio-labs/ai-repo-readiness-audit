import { list, verdict } from "../verdicts/helpers.mjs";
import { sentence } from "./lib/evidence.mjs";

export const check = {
  id: "least-privilege-workflows",

  needs: ["safe-passage.workflows"],
  inputs: ["safe-passage.workflows.files"],
  score: ({ "safe-passage": { workflows: w } }) => {
    if (!w.count)
      return verdict(
        "N/A",
        "safe-passage.workflows.count: 0 — no GitHub Actions workflows.",
      );
    const risky = w.files
      .filter((f) => f.pr_head_checkout_lines.length)
      .map((f) => `${f.path}:${f.pr_head_checkout_lines[0]}`);
    if (risky.length) {
      return verdict(
        "Fail",
        `pull_request_target checks out the PR head at ${list(risky, 2)}.`,
        "Don't check out PR head code under pull_request_target; use pull_request, or run it in a job with no secrets and a read-only token.",
      );
    }
    const noPerms = w.files
      .filter(
        (f) => f.permissions !== "top-level" && f.permissions !== "all-jobs",
      )
      .map((f) => f.path);
    const writeAll = w.files.flatMap((f) =>
      f.write_all_lines.map((l) => `${f.path}:${l}`),
    );
    const unpinned = w.files.flatMap((f) =>
      f.unpinned.map((u) => `${f.path}:${u.line} ${u.uses}`),
    );
    const unpinnedCount = w.files.reduce((n, f) => n + f.unpinned_count, 0);
    const thirdParty = w.files.reduce((n, f) => n + f.third_party_actions, 0);
    const permsOk = !noPerms.length && !writeAll.length;
    if (permsOk && !unpinnedCount) {
      return verdict(
        "Pass",
        `${w.count} workflows set permissions without write-all; ${thirdParty} third-party actions, all SHA-pinned.`,
      );
    }
    const evidence =
      [
        noPerms.length ? `no permissions: ${list(noPerms, 2)}` : null,
        writeAll.length ? `write-all at ${list(writeAll, 2)}` : null,
        unpinnedCount
          ? `${unpinnedCount}/${thirdParty} third-party actions not SHA-pinned, e.g. ${unpinned[0]}`
          : null,
      ]
        .filter(Boolean)
        .join("; ") + ".";
    return verdict(
      permsOk || !unpinnedCount ? "Partial" : "Fail",
      evidence,
      sentence([
        permsOk
          ? null
          : "set `permissions:` (e.g. contents: read) at the top of every workflow and drop write-all",
        unpinnedCount ? "pin third-party actions to a full commit SHA" : null,
      ]),
    );
  },
};
