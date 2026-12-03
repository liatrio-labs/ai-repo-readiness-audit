import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "no-long-code-blocks",

  needs: ["briefing.file"],
  inputs: [
    "briefing.file",
    "briefing.code_blocks",
    "briefing.code_block_files",
  ],
  score: ({ briefing: br }) => {
    const blocks = (br.code_blocks ?? []).filter(
      (x) => !/^mermaid$/i.test(x.lang ?? ""),
    );
    const at = (x) =>
      `${x.path}:${x.line} (${x.lines} lines${x.script ? ", a script" : ""})`;
    const fix =
      "Replace long code blocks and scripts in AGENTS.md with a reference to the source file; keep only short (≤10-line) examples.";
    const where = list(
      br.code_block_files?.length ? br.code_block_files : [br.file],
      3,
    );
    const fail = blocks
      .filter((x) => x.lines > 30 || (x.script && x.lines > 10))
      .sort((p, q) => q.lines - p.lines);
    if (fail.length)
      return verdict("Fail", `In ${where}: ${list(fail.map(at), 3)}.`, fix);
    const partial = blocks
      .filter((x) => x.lines > 10)
      .sort((p, q) => q.lines - p.lines);
    if (partial.length)
      return verdict(
        "Partial",
        `In ${where}: ${list(partial.map(at), 3)} over 10 lines.`,
        fix,
      );
    return verdict(
      "Pass",
      blocks.length
        ? `${blocks.length} code block${blocks.length > 1 ? "s" : ""} in ${where}, each 10 lines or fewer.`
        : `No code blocks in ${where}.`,
    );
  },
};
