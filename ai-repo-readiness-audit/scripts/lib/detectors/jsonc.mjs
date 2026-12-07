function skipLineComment(text, i) {
  while (i < text.length && text[i] !== "\n") i++;
  return i;
}

function skipBlockComment(text, i) {
  const end = text.indexOf("*/", i + 2);
  return end === -1 ? -1 : end + 1;
}

function stripJsoncComments(text) {
  let out = "";
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === '"') inStr = false;
    } else if (c === '"') {
      inStr = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      i = skipLineComment(text, i);
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = skipBlockComment(text, i);
      if (i === -1) break;
    } else {
      out += c;
    }
  }
  return out;
}

function parseStrippedJsonc(text) {
  try {
    return JSON.parse(text.replace(/,(\s*[}\]])/g, "$1"));
  } catch {
    return null;
  }
}

export function parseJsonc(text) {
  if (text == null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return parseStrippedJsonc(stripJsoncComments(text));
  }
}
