export const MAX_LEN = 200;

export const get = (obj, path) =>
  path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
export const clip = (s) =>
  s.length <= MAX_LEN ? s : s.slice(0, MAX_LEN - 1) + "…";
export const q = (v) => JSON.stringify(v);
export const list = (arr, n = 3) =>
  arr.length <= n
    ? arr.join(", ")
    : `${arr.slice(0, n).join(", ")} +${arr.length - n} more`;
export const verdict = (status, evidence, remediation = null) => ({
  status,
  evidence,
  remediation,
});
export const candidate = (v) => ({ ...v, confidence: "candidate" });
export const final = (v) => ({ ...v, confidence: "final" });
export const at = (file, line) => `${file}:${line}`;
export const uniq = (arr) => [...new Set(arr)];

export const RANK = { Pass: 0, Partial: 1, Fail: 2 };
export function rollUp(rows) {
  const pass = rows.filter((r) => r.status === "Pass").length;
  if (pass === rows.length) return "Pass";
  return pass || rows.some((r) => r.status === "Partial") ? "Partial" : "Fail";
}
export const sourcesText = (sources) =>
  list(
    sources.map((s) => `${s.path} [${s.source}]`),
    2,
  );

export const isClaude = (h) =>
  /^claude(-code)?$/.test(
    h
      .trim()
      .toLowerCase()
      .replace(/[\s_]+/g, "-"),
  );

export const answerText = (ctx, key) => {
  const src = ctx.answer_sources?.[key];
  return `answers.${key}: ${q(ctx[key])}${src ? ` (${src})` : ""}`;
};
