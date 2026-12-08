const HASH_EXT = new Set(["py", "rb", "ex", "exs", "sh", "bash", "zsh", "php"]);
const SLASH_FREE = new Set(["py", "rb", "ex", "exs", "sh", "bash", "zsh"]);
const JS_EXT_RE = /^(?:m?[jt]sx?|c[jt]s)$/;
const BEFORE_REGEX = new Set([..."(,=:[!&|?{};+-*%<>~^"]);

function lineEnd(text, from) {
  const j = text.indexOf("\n", from);
  return j === -1 ? text.length : j;
}

function blankRange(out, from, to) {
  for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
}

function prevSig(text, i) {
  let k = i - 1;
  while (k >= 0 && /\s/.test(text[k])) k--;
  return k < 0 ? "" : text[k];
}

function regexEnd(text, i) {
  let cls = false;
  for (let k = i + 1; k < text.length; k++) {
    const c = text[k];
    if (c === "\n") return -1;
    if (c === "\\") k++;
    else if (cls) cls = c !== "]";
    else if (c === "[") cls = true;
    else if (c === "/") return k + 1;
  }
  return -1;
}

function jsRegexLiteralEnd(text, i) {
  if (text[i + 1] === "/" || text[i + 1] === "*") return -1;
  const p = prevSig(text, i);
  const mayBeRegex =
    p === "" ||
    BEFORE_REGEX.has(p) ||
    /\b(?:return|typeof|case|in|of)$/.test(
      text.slice(Math.max(0, i - 8), i).trimEnd(),
    );
  return mayBeRegex ? regexEnd(text, i) : -1;
}

function commentEndAt(text, i, slash, hash) {
  const ch = text[i];
  if (slash && ch === "/" && text[i + 1] === "/") return lineEnd(text, i);
  if (slash && ch === "/" && text[i + 1] === "*") {
    const j = text.indexOf("*/", i + 2);
    return j === -1 ? text.length : j + 2;
  }
  if (hash && ch === "#") return lineEnd(text, i);
  return -1;
}

function closesQuote(ch, quote) {
  return ch === quote || (ch === "\n" && quote !== "`");
}

function stringDelimiter(ch) {
  return ch === '"' || ch === "'" || ch === "`" ? ch : null;
}

function skipJsRegexAt(text, i, js) {
  if (!js || text[i] !== "/") return -1;
  const r = jsRegexLiteralEnd(text, i);
  return r === -1 ? -1 : r - 1;
}

export function blankComments(text, path = "") {
  const ext = (path.match(/\.([^./\\]+)$/)?.[1] ?? "").toLowerCase();
  const hash = HASH_EXT.has(ext);
  const slash = !SLASH_FREE.has(ext);
  const js = JS_EXT_RE.test(ext);
  const out = text.split("");
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (closesQuote(ch, quote)) quote = null;
      continue;
    }
    quote = stringDelimiter(ch);
    if (quote) continue;
    const regexTo = skipJsRegexAt(text, i, js);
    if (regexTo !== -1) {
      i = regexTo;
      continue;
    }
    const end = commentEndAt(text, i, slash, hash);
    if (end === -1) continue;
    blankRange(out, i, end);
    i = end - 1;
  }
  return out.join("");
}
