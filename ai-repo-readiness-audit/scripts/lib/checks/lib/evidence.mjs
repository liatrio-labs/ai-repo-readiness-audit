import { list } from "../../verdicts/helpers.mjs";

export const span = (h) =>
  h.end > h.line ? `${h.line}-${h.end}` : `${h.line}`;
export const byCount = (n) => (n === 0 ? "Pass" : n <= 2 ? "Partial" : "Fail");
export const uncounted = (p) =>
  p.untracked?.length
    ? ` Not counted, untracked: ${list(
        p.untracked.map((u) => u.path),
        2,
      )}.`
    : "";
export const num = (n) => n.toLocaleString("en-US");
export const sentence = (parts) => {
  const s = parts.filter(Boolean).join("; ");
  return s.charAt(0).toUpperCase() + s.slice(1) + ".";
};
export const pathAt = (h) => (h.line ? `${h.path}:${h.line}` : h.path);
export const hitQuote = (h) => `${h.path}:${h.line} "${h.text.slice(0, 60)}"`;
export const names = (hits) =>
  list(
    hits.map((h) => `${h.name} (${h.path})`),
    2,
  );
export const commandAt = (c) => `${c.file}:${c.line} \`${c.command}\``;
export const hitAt = (h) => `${h.file}:${h.line}`;
