import { list, rollUp, verdict } from "../verdicts/helpers.mjs";
import { num } from "./lib/evidence.mjs";
import {
  OVERSIZED_PERCENT,
  OVERSIZED_PARTIAL,
  appEvidence,
} from "./lib/size-bands.mjs";

export const check = {
  id: "files-under-1000-lines",

  needs: ["wayfinding.structure"],
  inputs: [
    "wayfinding.structure.apps[].oversized_count",
    "wayfinding.structure.apps[].source_files",
    "wayfinding.structure.apps[].oversized_sample",
    "wayfinding.structure.generated_excluded",
  ],
  score: ({ wayfinding: { structure: s } }) => {
    if (!s.apps.length)
      return verdict(
        "N/A",
        "wayfinding.structure.apps: [] — no source files outside vendored and generated code.",
      );
    const rows = s.apps.map((a) => {
      const p = a.oversized_percent;
      const within = (pct) => a.oversized_count * 100 <= pct * a.source_files;
      const status = within(OVERSIZED_PERCENT)
        ? "Pass"
        : within(OVERSIZED_PARTIAL) || a.oversized_count === 1
          ? "Partial"
          : "Fail";
      const top = a.oversized_sample[0];
      const big = top
        ? `${a.oversized_count} file(s) >1k lines (${p}%, e.g. ${top.path} ${num(top.lines)})`
        : "no file >1k lines";
      return {
        ...a,
        status,
        text: `${a.dir}: ${num(a.source_files)} files, ${big}`,
      };
    });
    const status = rollUp(rows);
    if (status === "Pass") return verdict("Pass", appEvidence(rows));
    const split = rows
      .filter((r) => r.status !== "Pass")
      .flatMap((r) => r.oversized_sample.map((o) => o.path));
    return verdict(
      status,
      appEvidence(rows),
      `Split files over 1,000 lines (${list(split, 2)}) so 2% or fewer of each app's files exceed it.`,
    );
  },
};
