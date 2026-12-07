import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { toPosix } from "./detectors/utils.mjs";
import { byOrder, isCheck } from "./checks.mjs";

export const CONFIG_FILE = ".ai-readiness.jsonc";
export const CONFIG_VERSION = 1;

export const SCHEMA = {
  answers: {
    harnesses: {
      type: "list",
      default: [],
      values: [
        "claude-code",
        "cursor",
        "windsurf",
        "aider",
        "codex",
        "copilot",
        "gemini",
        "other",
      ],
      help: "Agent harnesses this repo targets",
    },
    monorepo: {
      type: "monorepo",
      default: null,
      help: '"no", or package globs that each own an AGENTS.md, e.g. ["packages/*", "apps/*"]',
    },
    ai_review: {
      type: "enum",
      default: null,
      values: ["yes", "partially", "no"],
      help: "Automated AI code review runs on pull requests",
    },
    ai_review_model: {
      type: "enum",
      default: null,
      values: ["different-model", "fresh-context", "same-agent", "unsure"],
      help: "Where that review runs relative to the development agent",
    },
    planning_workflow: {
      type: "enum",
      default: null,
      values: ["github-issues", "gitlab-issues", "jira", "linear", "no"],
      text: "where specs live",
      help: "Where the specs that document what you want built live, or no for none (planning workflow and issue acceptance criteria checks)",
    },
    error_tickets: {
      type: "enum",
      default: null,
      values: ["yes", "some", "no"],
      help: "Production errors open tickets automatically (errors become work check)",
    },
    code_health: {
      type: "enum",
      default: null,
      values: ["yes", "partially", "no"],
      help: "A code health platform checks complexity and duplication on pull requests, even one set up only in the host app with no repo config, such as SonarQube Cloud Automatic Analysis (code health watched check)",
    },
    required_checks: {
      type: "enum",
      default: null,
      values: ["yes", "no"],
      help: "Branch protection requires every CI check to pass before merge (required CI checks, when --online can't read it)",
    },
    secret_scanning: {
      type: "enum",
      default: null,
      values: ["push-protection", "scanning", "no"],
      help: "The host scans pushes for secrets: with push protection, scanning only, or not at all (secrets scanning, when --online can't read it)",
    },
  },
  paths: {
    docs: "Documentation-set roots scanned for docs, beyond docs/, doc/, documentation/ and .github/",
    arch_docs: "Files that count as architecture docs regardless of filename",
    dev_docs:
      "Files that count as development (build/test/run) docs regardless of filename",
    adr: "Architecture decision record directories",
    specs: "Spec roots, left out of the documentation set",
    ci: "CI config files or directories the built-in discovery misses",
    hooks: "Git hook directories",
    skills: "Directories searched for skill packages (dirs holding a SKILL.md)",
    codeowners: "Code ownership files (CODEOWNERS, OWNERS)",
  },
};

export const ANSWER_KEYS = Object.keys(SCHEMA.answers);
export const PATH_KEYS = Object.keys(SCHEMA.paths);
const TOP_KEYS = ["version", "answers", "paths", "skips"];
const GLOB_RE = /[*?[\]{}]/;

export class ConfigError extends Error {}

function jsoncStringEnd(src, i) {
  let j = i + 1;
  while (j < src.length && src[j] !== '"' && src[j] !== "\n")
    j += src[j] === "\\" ? 2 : 1;
  return j + 1;
}

function jsoncCommentEnd(src, i) {
  const block = src[i + 1] === "*";
  let end = block ? src.indexOf("*/", i + 2) : src.indexOf("\n", i);
  if (block && end === -1)
    throw new SyntaxError(`unterminated /* comment at position ${i}`);
  return end === -1 ? src.length : end + (block ? 2 : 0);
}

function scrubTrailingComma(out, comma) {
  if (comma === -1) return out;
  return out.slice(0, comma) + " " + out.slice(comma + 1);
}

export function parseJsonc(text) {
  const src = text.replace(/^\uFEFF/, "");
  let out = "";
  let comma = -1;
  for (let i = 0; i < src.length;) {
    const c = src[i];
    if (c === '"') {
      const end = jsoncStringEnd(src, i);
      out += src.slice(i, end);
      i = end;
      comma = -1;
    } else if (c === "/" && (src[i + 1] === "/" || src[i + 1] === "*")) {
      const end = jsoncCommentEnd(src, i);
      out += src.slice(i, end).replace(/[^\n]/g, " ");
      i = end;
    } else {
      if (c === "}" || c === "]") out = scrubTrailingComma(out, comma);
      else if (c === ",") {
        comma = out.length;
        out += c;
        i++;
        continue;
      }
      if (!/\s/.test(c)) comma = -1;
      out += c;
      i++;
    }
  }
  return JSON.parse(out);
}

export function templateValues() {
  return {
    version: CONFIG_VERSION,
    answers: Object.fromEntries(
      ANSWER_KEYS.map((k) => [k, structuredClone(SCHEMA.answers[k].default)]),
    ),
    paths: Object.fromEntries(PATH_KEYS.map((k) => [k, []])),
    skips: {},
  };
}

export function configTemplate() {
  const keyLines = (entries) =>
    entries
      .map(
        ([key, help, value], i, all) =>
          `    // ${help}\n    ${JSON.stringify(key)}: ${JSON.stringify(value)}${i < all.length - 1 ? "," : ""}`,
      )
      .join("\n");
  const answers = ANSWER_KEYS.map((k) => {
    const a = SCHEMA.answers[k];
    return [
      k,
      a.values
        ? `${a.help}: ${[...a.values, ...(a.text ? [a.text] : [])].join(" | ")}`
        : a.help,
      a.default,
    ];
  });
  const paths = PATH_KEYS.map((k) => [k, SCHEMA.paths[k], []]);
  return `// ai-repo-readiness-audit audit config (optional). Add it only when the scan misreads this
// repo; audit.mjs and deterministic-report.mjs read it on every run.
// null or [] means "use the built-in behavior". Answer flags such as
// --harnesses beat \`answers\`; --save-config fills them in here. Paths are repo-relative files or directories (no globs)
// and add to the built-in search; write { "replace": ["path", ...] } instead of
// a list to use only your paths. Run audit.mjs --init-config to print this template.
{
  "version": ${CONFIG_VERSION},

  // Pre-flight answers the audit would otherwise ask for.
  "answers": {
${keyLines(answers)}
  },

  // Extra places the detectors look.
  "paths": {
${keyLines(paths)}
  },

  // Checks to set aside, keyed by check ID, each with a required reason.
  // A skip keeps the scanner's verdict but leaves the check out of the scores;
  // reports can still show every check. Ask the agent for a check's ID.
  "skips": {
    // "structured-observability": { "reason": "Docs-only repo: no running service to observe." }
  }
}
`;
}

export function writeTemplate(root) {
  try {
    writeFileSync(join(root, CONFIG_FILE), configTemplate(), { flag: "wx" });
    return true;
  } catch (err) {
    if (err.code === "EEXIST") return false;
    throw err;
  }
}

const isObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const show = (v) => JSON.stringify(v);

function emptyConfig(path) {
  return {
    path,
    found: false,
    version: null,
    answers: Object.fromEntries(ANSWER_KEYS.map((k) => [k, null])),
    paths: Object.fromEntries(
      PATH_KEYS.map((k) => [k, { paths: [], replace: false }]),
    ),
    skips: {},
    warnings: [],
  };
}

function checkKeys(obj, known, prefix, warn) {
  for (const k of Object.keys(obj)) {
    if (known.includes(k)) continue;
    warn(
      !prefix && k === "checks"
        ? 'checks is not supported (ignored): results can\'t be overridden; use skips, { "<check-id>": { "reason": "..." } }, to set a check aside'
        : `unknown key ${prefix}${k} (ignored)`,
    );
  }
}

function normalizeListAnswer(name, value, values, warn) {
  if (!Array.isArray(value)) {
    warn(`${name} must be a list (ignored)`);
    return null;
  }
  const out = [];
  for (const v of value) {
    const s = typeof v === "string" ? v.trim().toLowerCase() : v;
    if (!values.includes(s))
      warn(`${name}: ${show(v)} is not one of ${values.join(" | ")} (ignored)`);
    else if (!out.includes(s)) out.push(s);
  }
  return out.length ? out : null;
}

function normalizeMonorepoAnswer(name, value, warn) {
  if (typeof value === "string" && value.trim().toLowerCase() === "no")
    return "no";
  if (!Array.isArray(value)) {
    warn(`${name} must be "no" or a list of package globs (ignored)`);
    return null;
  }
  const out = [];
  for (const v of value) {
    if (typeof v !== "string" || !v.trim())
      warn(`${name}: ${show(v)} is not a package glob (ignored)`);
    else if (!out.includes(v.trim())) out.push(v.trim());
  }
  return out.length ? out : null;
}

function normalizeFreeTextAnswer(value) {
  const text = value
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim()
    .slice(0, 80);
  if (/^(?:nowhere|none|nothing|n\/a)$/i.test(text)) return "no";
  if (text && !/^(?:unknown|not sure|unsure|don'?t know)$/i.test(text))
    return text;
  return null;
}

function allowedAnswerLabels(spec) {
  return [...spec.values, ...(spec.text ? [spec.text] : [])].join(" | ");
}

function normalizeEnumAnswer(name, value, spec, warn) {
  const s = typeof value === "string" ? value.trim().toLowerCase() : value;
  if (spec.values.includes(s)) return s;
  if (spec.text && typeof value === "string") {
    const text = normalizeFreeTextAnswer(value);
    if (text !== null) return text;
  }
  warn(
    `${name}: ${show(value)} is not one of ${allowedAnswerLabels(spec)} (ignored)`,
  );
  return null;
}

export function normalizeAnswer(key, value, warn = () => {}) {
  const spec = SCHEMA.answers[key];
  const name = `answers.${key}`;
  if (value === null || value === undefined) return null;
  if (spec.type === "list")
    return normalizeListAnswer(name, value, spec.values, warn);
  if (spec.type === "monorepo")
    return normalizeMonorepoAnswer(name, value, warn);
  return normalizeEnumAnswer(name, value, spec, warn);
}

function normalizePath(name, value, root, warn) {
  if (typeof value !== "string" || !value.trim()) {
    warn(`${name}: ${show(value)} is not a path (ignored)`);
    return null;
  }
  const raw = value.trim().replace(/\\/g, "/");
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) {
    warn(`${name}: ${show(value)} must be relative to the repo root (ignored)`);
    return null;
  }
  const p = raw.replace(/^(\.\/)+/, "").replace(/\/+$/, "") || ".";
  if (p.split("/").includes("..")) {
    warn(`${name}: ${show(value)} must stay inside the repo (ignored)`);
    return null;
  }
  if (GLOB_RE.test(p)) {
    warn(
      `${name}: ${show(value)} contains glob characters, which v1 doesn't support (ignored)`,
    );
    return null;
  }
  if (!existsSync(join(root, p))) {
    warn(`${name}: ${show(value)} does not exist (ignored)`);
    return null;
  }
  const real = relative(realpathSync(root), realpathSync(join(root, p)));
  if (real.split(/[\\/]/)[0] === ".." || isAbsolute(real)) {
    warn(`${name}: ${show(value)} resolves outside the repo (ignored)`);
    return null;
  }
  return p;
}

function normalizePathEntry(key, value, root, warn) {
  const name = `paths.${key}`;
  const entry = { paths: [], replace: false };
  let list = value;
  if (value === null || value === undefined) return entry;
  if (isObject(value)) {
    for (const k of Object.keys(value))
      if (k !== "replace") warn(`unknown key ${name}.${k} (ignored)`);
    if (!Array.isArray(value.replace)) {
      warn(`${name}.replace must be a list of paths (ignored)`);
      return entry;
    }
    entry.replace = true;
    list = value.replace;
  } else if (!Array.isArray(value)) {
    warn(`${name} must be a list of paths or { "replace": [...] } (ignored)`);
    return entry;
  }
  for (const v of list) {
    const p = normalizePath(name, v, root, warn);
    if (p !== null && !entry.paths.includes(p)) entry.paths.push(p);
  }
  if (entry.replace && list.length && !entry.paths.length) {
    warn(`${name}.replace has no usable paths; using the built-in search`);
    entry.replace = false;
  }
  return entry;
}

const VERDICT_FIELDS = ["status", "evidence", "remediation", "confidence"];

function normalizeSkip(key, value, warn) {
  const name = `skips.${key}`;
  if (/^\d+$/.test(key)) {
    warn(
      `${name}: skips are keyed by check ID, not number; ask the agent for the check's ID (ignored)`,
    );
    return null;
  }
  if (!isCheck(key)) {
    warn(`${name}: ${show(key)} is not a check ID (ignored)`);
    return null;
  }
  if (!isObject(value)) {
    warn(`${name} must be an object with a reason (ignored)`);
    return null;
  }
  for (const k of Object.keys(value)) {
    if (k === "reason") continue;
    warn(
      VERDICT_FIELDS.includes(k)
        ? `${name}.${k} is not supported: a skip keeps the scanner's verdict (ignored)`
        : `unknown key ${name}.${k} (ignored)`,
    );
  }
  if (typeof value.reason !== "string" || !value.reason.trim()) {
    warn(`${name}.reason is required (skip ignored)`);
    return null;
  }
  return [key, { reason: value.reason.trim() }];
}

function normalize(raw, cfg, root) {
  const warn = (msg) => cfg.warnings.push(msg);
  checkKeys(raw, TOP_KEYS, "", warn);

  if (raw.version === CONFIG_VERSION) cfg.version = CONFIG_VERSION;
  else if ("version" in raw)
    warn(
      `version: ${show(raw.version)} is not supported; reading as version ${CONFIG_VERSION}`,
    );

  if (isObject(raw.answers)) {
    checkKeys(raw.answers, ANSWER_KEYS, "answers.", warn);
    for (const k of ANSWER_KEYS)
      cfg.answers[k] = normalizeAnswer(k, raw.answers[k], warn);
  } else if (raw.answers != null) warn("answers must be an object (ignored)");

  if (isObject(raw.paths)) {
    checkKeys(raw.paths, PATH_KEYS, "paths.", warn);
    for (const k of PATH_KEYS)
      cfg.paths[k] = normalizePathEntry(k, raw.paths[k], root, warn);
  } else if (raw.paths != null) warn("paths must be an object (ignored)");

  if (isObject(raw.skips)) {
    for (const [k, v] of Object.entries(raw.skips)) {
      const hit = normalizeSkip(k, v, warn);
      if (hit) cfg.skips[hit[0]] = hit[1];
    }
  } else if (raw.skips != null) warn("skips must be an object (ignored)");
}

function configPath(root, configArg) {
  const abs = configArg ? resolve(root, configArg) : join(root, CONFIG_FILE);
  const inside = (r) => r && !r.startsWith("..") && !isAbsolute(r);
  let rel = relative(root, abs);
  if (!inside(rel) && existsSync(abs))
    rel = relative(realpathSync(root), realpathSync(abs));
  if (!inside(rel))
    throw new ConfigError(
      `${configArg} is outside the repo; pass a config file inside it`,
    );
  return { abs, path: toPosix(rel) };
}

export function loadConfig(root, configArg = null) {
  const { abs, path } = configPath(root, configArg);
  const cfg = emptyConfig(path);
  if (!existsSync(abs)) {
    if (configArg)
      cfg.warnings.push(
        `config file ${path} not found; using built-in behavior`,
      );
    return cfg;
  }
  let raw;
  try {
    raw = parseJsonc(readFileSync(abs, "utf8"));
  } catch (err) {
    throw new ConfigError(`cannot parse ${path}: ${err.message}`);
  }
  if (!isObject(raw))
    throw new ConfigError(`${path}: the top level must be a JSON object`);
  cfg.found = true;
  normalize(raw, cfg, root);
  return cfg;
}

function skipBlank(src, i) {
  for (;;) {
    while (i < src.length && /\s/.test(src[i])) i++;
    if (src.startsWith("//", i)) {
      const nl = src.indexOf("\n", i);
      i = nl === -1 ? src.length : nl;
    } else if (src.startsWith("/*", i)) i = src.indexOf("*/", i + 2) + 2;
    else return i;
  }
}

function stringEnd(src, i) {
  let j = i + 1;
  while (j < src.length && src[j] !== '"') j += src[j] === "\\" ? 2 : 1;
  return j + 1;
}

function valueEnd(src, i) {
  if (src[i] === '"') return stringEnd(src, i);
  if (src[i] !== "{" && src[i] !== "[") {
    while (i < src.length && !/[\s,}\]/]/.test(src[i])) i++;
    return i;
  }
  let depth = 0;
  while (i < src.length) {
    i = skipBlank(src, i);
    if (src[i] === '"') {
      i = stringEnd(src, i);
      continue;
    }
    if (src[i] === "{" || src[i] === "[") depth++;
    else if (src[i] === "}" || src[i] === "]") depth--;
    i++;
    if (!depth) break;
  }
  return i;
}

function objectMembers(src, open) {
  const members = {};
  let i = open + 1;
  for (;;) {
    i = skipBlank(src, i);
    if (i >= src.length || src[i] === "}") return members;
    if (src[i] === ",") {
      i++;
      continue;
    }
    const keyStart = i;
    const keyEnd = stringEnd(src, i);
    const valueStart = skipBlank(src, skipBlank(src, keyEnd) + 1);
    i = valueEnd(src, valueStart);
    members[JSON.parse(src.slice(keyStart, keyEnd))] = {
      keyStart,
      valueStart,
      valueEnd: i,
    };
  }
}

const isUnset = (v) =>
  v === undefined || v === null || (Array.isArray(v) && !v.length);
const canon = (v) =>
  JSON.stringify(v, (_, x) =>
    isObject(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, x[k]]),
        )
      : x,
  );

function classifyAnswerKeys(raw, answers) {
  const editable = raw.answers === undefined || isObject(raw.answers);
  const saved = [];
  const kept = [];
  for (const k of ANSWER_KEYS) {
    if (answers[k] == null) continue;
    const current = editable ? raw.answers?.[k] : raw.answers;
    if (editable && isUnset(current)) saved.push(k);
    else if (
      !editable ||
      canon(normalizeAnswer(k, current)) !== canon(answers[k])
    )
      kept.push(k);
  }
  return { saved, kept };
}

function fillAnswersIntoText(text, open, block, saved, answers) {
  const member = (k) => `${JSON.stringify(k)}: ${JSON.stringify(answers[k])}`;
  const edits = [];
  if (!block) {
    edits.push([
      open + 1,
      open + 1,
      `\n  "answers": {\n${saved.map((k) => `    ${member(k)}`).join(",\n")}\n  },`,
    ]);
  } else {
    const inner = objectMembers(text, block.valueStart);
    const indent = memberIndent(text, inner);
    const added = [];
    for (const k of saved) {
      if (inner[k])
        edits.push([
          inner[k].valueStart,
          inner[k].valueEnd,
          JSON.stringify(answers[k]),
        ]);
      else added.push(`\n${indent}${member(k)},`);
    }
    if (added.length)
      edits.push([block.valueStart + 1, block.valueStart + 1, added.join("")]);
  }
  let out = text;
  for (const [start, end, rep] of edits.sort((x, y) => y[0] - x[0]))
    out = out.slice(0, start) + rep + out.slice(end);
  return out;
}

function expectedAnswersAfter(raw, saved, answers) {
  return {
    ...raw,
    answers: {
      ...raw.answers,
      ...Object.fromEntries(saved.map((k) => [k, answers[k]])),
    },
  };
}

export function fillAnswers(text, answers) {
  const raw = parseJsonc(text);
  if (!isObject(raw))
    throw new ConfigError("the top level must be a JSON object");
  const { saved, kept } = classifyAnswerKeys(raw, answers);
  if (!saved.length) return { text, saved, kept };

  const open = topObjectOpen(text);
  const out = fillAnswersIntoText(
    text,
    open,
    objectMembers(text, open).answers,
    saved,
    answers,
  );

  if (
    canon(parseJsonc(out)) !== canon(expectedAnswersAfter(raw, saved, answers))
  )
    throw new Error("could not fill the answers into the config text");
  return { text: out, saved, kept };
}

export function saveAnswers(root, configArg, answers) {
  const { abs, path } = configPath(root, configArg);
  const found = existsSync(abs);
  if (isSymlink(abs))
    return {
      path,
      status: "refused",
      found,
      created: false,
      saved: [],
      kept: [],
    };
  let result = { saved: [], kept: [] };
  if (ANSWER_KEYS.some((k) => answers[k] != null)) {
    try {
      result = fillAnswers(
        found ? readFileSync(abs, "utf8") : configTemplate(),
        answers,
      );
    } catch (err) {
      if (err instanceof SyntaxError || err instanceof ConfigError)
        throw new ConfigError(`cannot parse ${path}: ${err.message}`);
      throw err;
    }
    if (result.saved.length) writeFileSync(abs, result.text);
  }
  const written = result.saved.length > 0;
  return {
    path,
    status: written ? "saved" : "unchanged",
    found: found || written,
    created: written && !found,
    saved: result.saved,
    kept: result.kept,
  };
}

// Span of one object member (key through value), including the comma that
// kept it valid JSON so the rest of the object still parses.
function memberSpan(src, open, key) {
  const m = objectMembers(src, open)[key];
  if (!m) return null;
  let start = m.keyStart;
  let end = m.valueEnd;
  const after = skipBlank(src, end);
  if (src[after] === ",") {
    end = after + 1;
  } else {
    let i = start - 1;
    while (i > open && /\s/.test(src[i])) i--;
    if (src[i] === ",") start = i;
  }
  return { start, end };
}

function topObjectOpen(text) {
  return skipBlank(text, text.charCodeAt(0) === 0xfeff ? 1 : 0);
}

function memberIndent(text, inner) {
  const first = Object.values(inner)[0];
  const lead = first
    ? text.slice(text.lastIndexOf("\n", first.keyStart) + 1, first.keyStart)
    : "";
  return first && /^\s*$/.test(lead) ? lead : "    ";
}

function removeSkipFromText(text, top, raw, checkId) {
  if (!top.skips || !isObject(raw.skips) || !(checkId in raw.skips))
    return null;
  const span = memberSpan(text, top.skips.valueStart, checkId);
  if (!span) return null;
  return text.slice(0, span.start) + text.slice(span.end);
}

function upsertSkipInText(text, open, top, checkId, entry) {
  if (!top.skips) {
    return (
      text.slice(0, open + 1) +
      `\n  "skips": {\n    ${JSON.stringify(checkId)}: ${entry}\n  },` +
      text.slice(open + 1)
    );
  }
  const inner = objectMembers(text, top.skips.valueStart);
  if (inner[checkId]) {
    return (
      text.slice(0, inner[checkId].valueStart) +
      entry +
      text.slice(inner[checkId].valueEnd)
    );
  }
  const indent = memberIndent(text, inner);
  return (
    text.slice(0, top.skips.valueStart + 1) +
    `\n${indent}${JSON.stringify(checkId)}: ${entry},` +
    text.slice(top.skips.valueStart + 1)
  );
}

function expectedSkipsAfter(raw, checkId, reason) {
  const expectedSkips = { ...(isObject(raw.skips) ? raw.skips : {}) };
  if (reason == null) delete expectedSkips[checkId];
  else expectedSkips[checkId] = { reason: String(reason).trim() };
  return expectedSkips;
}

// Set or clear one skip in config text while keeping comments. `reason` null
// removes the entry. Returns { text, changed }.
export function fillSkip(text, id, reason) {
  if (typeof id !== "string" || !id.trim())
    throw new ConfigError("skip id is required");
  if (!isCheck(id)) throw new ConfigError(`unknown check id for skip: ${id}`);
  const checkId = id.trim();
  const raw = parseJsonc(text);
  if (!isObject(raw))
    throw new ConfigError("the top level must be a JSON object");
  if (raw.skips != null && !isObject(raw.skips))
    throw new ConfigError("skips must be an object");

  const open = topObjectOpen(text);
  const top = objectMembers(text, open);
  let out;

  if (reason == null) {
    out = removeSkipFromText(text, top, raw, checkId);
    if (out == null) return { text, changed: false };
  } else {
    const trimmed = String(reason).trim();
    if (!trimmed) throw new ConfigError("A reason is required");
    out = upsertSkipInText(
      text,
      open,
      top,
      checkId,
      JSON.stringify({ reason: trimmed }),
    );
  }

  const expected = { ...raw, skips: expectedSkipsAfter(raw, checkId, reason) };
  if (canon(parseJsonc(out)) !== canon(expected))
    throw new Error("could not write the skip into the config text");
  return { text: out, changed: true };
}

// Write or clear a skip in `.ai-readiness.jsonc` (creates the template when
// missing). Returns { path, status, found, created } like saveAnswers.
export function saveSkip(root, configArg, id, reason) {
  const { abs, path } = configPath(root, configArg);
  // Read-or-create without existsSync-then-write (avoids TOCTOU). A symlink at
  // the config path is refused before any write.
  let text;
  let found = false;
  try {
    if (isSymlink(abs))
      return { path, status: "refused", found: true, created: false };
    text = readFileSync(abs, "utf8");
    found = true;
  } catch (err) {
    if (err && err.code === "ENOENT") text = configTemplate();
    else throw new ConfigError(`cannot read ${path}: ${err.message}`);
  }
  let result;
  try {
    result = fillSkip(text, id, reason);
  } catch (err) {
    if (err instanceof SyntaxError || err instanceof ConfigError)
      throw new ConfigError(`cannot update ${path}: ${err.message}`);
    throw err;
  }
  if (!result.changed)
    return { path, status: "unchanged", found, created: false };
  if (isSymlink(abs)) return { path, status: "refused", found, created: false };
  writeFileSync(abs, result.text);
  return {
    path,
    status: "saved",
    found: true,
    created: !found,
  };
}

function isSymlink(abs) {
  try {
    return lstatSync(abs).isSymbolicLink();
  } catch {
    return false;
  }
}

export function mergeAnswers(
  flags = {},
  configAnswers = {},
  { unattended = false } = {},
) {
  const answers = {};
  const sources = {};
  for (const k of ANSWER_KEYS) {
    const from =
      flags[k] != null ? "flag" : configAnswers?.[k] != null ? "config" : null;
    answers[k] =
      from === "flag" ? flags[k] : from === "config" ? configAnswers[k] : null;
    sources[k] = !unattended
      ? from
      : from === "flag"
        ? "inferred"
        : (from ?? "not-found");
  }
  return { answers, sources };
}

export function mergePaths(builtIn, entry) {
  if (!entry) return builtIn;
  return entry.replace
    ? [...entry.paths]
    : [...new Set([...builtIn, ...entry.paths])];
}

export function appliedConfig(facts) {
  const cfg = facts.config;
  if (!cfg) return null;
  const sources = facts.answer_sources ?? {};
  const answers_applied = Object.fromEntries(
    Object.keys(sources)
      .filter((k) => sources[k] === "config")
      .map((k) => [k, facts.answers?.[k] ?? null]),
  );
  const paths_applied = Object.fromEntries(
    Object.entries(cfg.paths ?? {})
      .filter(([, e]) => e && (e.paths?.length || e.replace))
      .map(([k, e]) => [k, { paths: [...e.paths], replace: !!e.replace }]),
  );
  const skips_applied = skipsInScope(facts);
  const warnings = [...(cfg.warnings ?? [])];
  const answer_discrepancies = [...(facts.answer_discrepancies ?? [])];
  const applied =
    Object.keys(answers_applied).length +
    Object.keys(paths_applied).length +
    skips_applied.length +
    answer_discrepancies.length;
  if (!applied && !warnings.length && !cfg.found) return null;
  return {
    path: cfg.path,
    found: !!cfg.found,
    answers_applied,
    paths_applied,
    skips_applied,
    answer_discrepancies,
    warnings,
  };
}

export function skipsInScope(facts) {
  return Object.keys(facts.config?.skips ?? {}).sort(byOrder);
}
