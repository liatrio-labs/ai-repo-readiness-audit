import {
  findByName,
  isDir,
  isFile,
  listDir,
  readSafe,
  toPosix,
} from "./utils.mjs";
import { buildOwnership } from "./owners.mjs";
import { labelLines } from "./markdown.mjs";

export const KNOWN_TOOL_SEPARATION = {
  coderabbit: "different",
  ellipsis: "different",
  reviewpad: "different",
};

export const AI_REVIEW_CONTENT_PATTERNS = [
  { re: /gpt-\d|openai|codex/i, tool_hint: "openai", separation: "different" },
  {
    re: /gemini|google[-_]?(?:ai|generative)/i,
    tool_hint: "google-ai",
    separation: "different",
  },
  {
    re: /mistral|llama|ollama|groq/i,
    tool_hint: "open-source-llm",
    separation: "different",
  },
  {
    re: /bedrock|aws[-_]?(?:ai|bedrock)/i,
    tool_hint: "aws-bedrock",
    separation: "different",
  },
  { re: /coderabbit/i, tool_hint: "coderabbit", separation: "different" },
  { re: /ellipsis/i, tool_hint: "ellipsis", separation: "different" },
  { re: /reviewpad/i, tool_hint: "reviewpad", separation: "different" },
  {
    re: /github\/copilot|copilot[-_]?review/i,
    tool_hint: "github-copilot",
    separation: "different",
  },
  { re: /qodo|codium/i, tool_hint: "qodo", separation: "different" },
  {
    re: /sonar(?:qube|cloud)/i,
    tool_hint: "sonarcloud",
    separation: "different",
  },
  { re: /deepsource/i, tool_hint: "deepsource", separation: "different" },
  { re: /claude[-_]code\b/i, tool_hint: "claude-code", separation: "same" },
  {
    re: /claude[-_](?:opus|sonnet|haiku|3[-_])/i,
    tool_hint: "claude-api",
    separation: "different",
  },
  { re: /anthropic/i, tool_hint: "anthropic", separation: "different" },
];

const AI_REVIEW_WORKFLOW_NAME_RE =
  /(?<!p)review|codex|copilot|ai[-_]?pr|pr[-_]?ai/i;
const AI_REVIEW_ACTIVITY_RE =
  /(?:post|add|create|write).{0,40}(?:comment|suggestion|finding|review)|review.{0,40}(?:pull.?request|\bpr\b|diff|patch)/i;

const BLOCK_SCALAR_RE = /(?:^|[:-])\s*[|>][+-]?\d?\s*$/;
const indentOf = (line) => line.length - line.trimStart().length;

function stripShellComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1])))
      return line.slice(0, i).trimEnd();
  }
  return line;
}

function stripYamlComments(content) {
  const literal = new Set();
  let blockIndent = null;
  let shell = false;
  const lines = content.split(/\r?\n/).map((line, n) => {
    if (blockIndent !== null) {
      if (!line.trim() || indentOf(line) > blockIndent) {
        literal.add(n);
        return shell ? stripShellComment(line) : line;
      }
      blockIndent = null;
    }
    let out = line;
    let quote = null;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quote) {
        if (ch === quote) quote = null;
        continue;
      }
      if (
        (ch === "'" || ch === '"') &&
        /(^|[:\-[{,])\s*$/.test(line.slice(0, i))
      )
        quote = ch;
      else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
        out = line.slice(0, i).trimEnd();
        break;
      }
    }
    if (BLOCK_SCALAR_RE.test(out)) {
      // The body is indented past the key, which for `- run: |` starts after the `- `.
      blockIndent =
        indentOf(line) + line.trimStart().match(/^(?:-\s+)*/)[0].length;
      shell = /(?:^|\s)run:\s*[|>]/.test(out);
    }
    return out;
  });
  return { lines, literal };
}

function jobBlock(lines, i) {
  const usesIndent = indentOf(lines[i]);
  let start = i;
  while (
    start > 0 &&
    (!lines[start].trim() || indentOf(lines[start]) >= usesIndent)
  )
    start--;
  const jobIndent = indentOf(lines[start]);
  let end = start + 1;
  while (
    end < lines.length &&
    (!lines[end].trim() || indentOf(lines[end]) > jobIndent)
  )
    end++;
  return { line: i + 1, text: lines.slice(start, end).join("\n") };
}

function workflowSteps({ lines, literal }) {
  const steps = [];
  let stepsIndent = null;
  let itemIndent = null;
  let cur = null;
  const close = () => {
    if (cur) steps.push({ line: cur.line, text: cur.lines.join("\n") });
    cur = null;
  };
  const jobUses = (line, i) => {
    if (/^\s+uses:\s*\S/.test(line)) steps.push(jobBlock(lines, i));
  };
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    const indent = indentOf(line);
    const inItem = cur && (literal.has(i) || indent > itemIndent);
    if (inItem) {
      cur.lines.push(line);
      return;
    }
    if (literal.has(i)) return;
    if (/^\s*steps:\s*$/.test(line)) {
      close();
      stepsIndent = indent;
      itemIndent = null;
      return;
    }
    if (stepsIndent === null) {
      jobUses(line, i);
      return;
    }
    const item = /^\s*-\s/.test(line);
    if (
      item &&
      (itemIndent === null ? indent >= stepsIndent : indent === itemIndent)
    ) {
      close();
      itemIndent = indent;
      cur = { line: i + 1, lines: [line] };
    } else {
      close();
      stepsIndent = null;
      jobUses(line, i);
    }
  });
  close();
  return steps.sort((a, b) => a.line - b.line);
}

const patternFor = (text) =>
  AI_REVIEW_CONTENT_PATTERNS.find(({ re }) => re.test(text));

function stepReviewers(step) {
  const uses = step.text.match(/^\s*-?\s*uses:\s*["']?([^\s"']+)/m)?.[1];
  const action = uses && patternFor(uses);
  if (action) return [action];
  return AI_REVIEW_CONTENT_PATTERNS.filter(({ re }) => re.test(step.text));
}

function detectAiReviewWorkflows(ciWorkflows) {
  const results = [];
  for (const w of ciWorkflows.workflows || []) {
    const name = w.path.split("/").pop();
    if (!AI_REVIEW_WORKFLOW_NAME_RE.test(name)) continue;

    const yaml = stripYamlComments(readSafe(w.path) ?? "");
    const { lines } = yaml;
    const reviewers = [];
    const add = (blocks) => {
      for (const block of blocks) {
        for (const p of stepReviewers(block)) {
          if (!reviewers.some((r) => r.tool_hint === p.tool_hint)) {
            reviewers.push({
              tool_hint: p.tool_hint,
              separation: p.separation,
              line: block.line,
            });
          }
        }
      }
    };
    add(workflowSteps(yaml));
    if (!reviewers.length) add([{ line: 1, text: lines.join("\n") }]);

    if (!reviewers.length) {
      if (!AI_REVIEW_ACTIVITY_RE.test(lines.join("\n"))) continue;
      results.push({
        path: w.path,
        tool_hint: "unknown",
        model_separation: "unknown",
        model_source: "filename-only",
        reviewers: [],
      });
      continue;
    }

    const same = reviewers.find((r) => r.separation === "same");
    const separation = same
      ? "same"
      : reviewers.some((r) => r.separation === "different")
        ? "different"
        : "unknown";
    const primary = same ?? reviewers[0];
    results.push({
      path: w.path,
      tool_hint: primary.tool_hint,
      model_separation: separation,
      model_source: "content-pattern",
      reviewers,
    });
  }
  return results;
}

function buildAiReviewInferred(aiReviewTools, aiReviewWorkflows) {
  const allSignals = [
    ...aiReviewTools.map((t) => ({
      source: t.path,
      tool_hint: t.tool,
      separation: KNOWN_TOOL_SEPARATION[t.tool] ?? "unknown",
    })),
    ...aiReviewWorkflows.map((w) => ({
      source: w.path,
      tool_hint: w.tool_hint,
      separation: w.model_separation,
    })),
  ];

  if (allSignals.length === 0) {
    return {
      configured: false,
      model_separation: null,
      model_evidence: null,
      needs_user_confirmation: true,
    };
  }

  const hasSame = allSignals.some((s) => s.separation === "same");
  const hasDifferent = allSignals.some((s) => s.separation === "different");
  const hasUnknown = allSignals.some((s) => s.separation === "unknown");

  const modelSeparation = hasSame
    ? "same"
    : hasDifferent
      ? "different"
      : "unknown";
  const evidence = allSignals
    .map((s) => `${s.tool_hint} (${s.source})`)
    .join(", ");

  return {
    configured: true,
    model_separation: modelSeparation,
    model_evidence: evidence,
    needs_user_confirmation: hasUnknown && !hasDifferent && !hasSame,
  };
}

export const INTENT_PROMPT_RE =
  /\b(why|motivation|motivated|problem|context|intent|purpose|background|rationale|current behaviou?r)\b/i;
export const CHANGE_PROMPT_RE =
  /\b(describe|description|summary|summari[sz]e|what (?:i|you|this pr|it) (?:did|does|changes?)|changes? (?:made|introduced)|what changed)\b/i;
const MAX_PROMPTS = 5;

export function templatePrompts(paths) {
  const intent = [];
  const change = [];
  for (const path of paths) {
    let fenced = false;
    const lines = (readSafe(path) ?? "").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*(```|~~~)/.test(lines[i])) {
        fenced = !fenced;
        continue;
      }
      if (fenced) continue;
      const text = lines[i]
        .replace(/\]\([^)]*\)/g, "]")
        .replace(/https?:\/\/\S+/g, "")
        .trim();
      if (!text) continue;
      const hit = { path, line: i + 1, text: text.slice(0, 120) };
      if (INTENT_PROMPT_RE.test(text)) intent.push(hit);
      else if (CHANGE_PROMPT_RE.test(text)) change.push(hit);
    }
  }
  return {
    intent_prompts: intent.slice(0, MAX_PROMPTS),
    change_prompts: change.slice(0, MAX_PROMPTS),
  };
}

export const PR_SECTIONS = {
  summary:
    /\b(summary|summari[sz]e|description|describe|overview|what|changes?)\b/i,
  testing: /\b(tests?|testing|tested|verification|verif(?:y|ied))\b/i,
  risk: /\b(risks?|impact|roll ?back|breaking)\b/i,
};

export function templateSections(paths) {
  const out = Object.fromEntries(
    Object.keys(PR_SECTIONS).map((k) => [k, null]),
  );
  for (const path of paths) {
    for (const { line, text } of labelLines(readSafe(path) ?? "")) {
      for (const [k, re] of Object.entries(PR_SECTIONS)) {
        if (!out[k] && re.test(text))
          out[k] = { path, line, text: text.slice(0, 80) };
      }
    }
  }
  return out;
}

export const REVIEW_DIMENSIONS = {
  security: /\b(security|secure|vulnerab\w*|injection|xss|csrf|secrets?)\b/i,
  architecture:
    /\b(architecture|architectural|design patterns?|layering|coupling|separation of concerns|module boundar\w*)\b/i,
  performance:
    /\b(performance|latency|efficien\w*|memory leaks?|n\+1|algorithmic complexity)\b/i,
  testing: /\b(tests?|testing|testability|testable|test coverage)\b/i,
  accessibility: /\b(accessibility|accessible|a11y|aria|wcag)\b/i,
  conventions:
    /\b(conventions?|style guide|coding style|code style|naming|idiomatic|linting)\b/i,
};

const PROMPT_KEY_RE =
  /^(\s*)(?:-\s+)?([\w-]*(?:instructions|prompt)[\w-]*)\s*:\s*(.*)$/i;

function promptBlocks(content) {
  const out = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(PROMPT_KEY_RE);
    if (!m) continue;
    const indent = m[1].length;
    if (m[3].trim()) out.push({ line: i + 1, text: m[3] });
    for (let j = i + 1; j < lines.length; j++) {
      if (!lines[j].trim()) continue;
      if (lines[j].match(/^\s*/)[0].length <= indent) break;
      out.push({ line: j + 1, text: lines[j] });
      i = j;
    }
  }
  return out;
}

function reviewLines(content) {
  const out = [];
  let level = 0;
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i].match(/^(#{1,6})\s+(.*)$/);
    if (h)
      level = /\breview/i.test(h[2])
        ? h[1].length
        : level && h[1].length > level
          ? level
          : 0;
    if (level || /\breview/i.test(lines[i]))
      out.push({ line: i + 1, text: lines[i] });
  }
  return out;
}

export function detectReviewDimensions(
  aiReviewTools,
  aiReviewWorkflows,
  agentsMdName,
) {
  const sources = [
    ...aiReviewTools.map((t) => t.path),
    ...aiReviewWorkflows.map((w) => w.path),
  ];
  const hits = {};
  const scan = (path, lines) => {
    for (const { line, text } of lines) {
      for (const [dim, re] of Object.entries(REVIEW_DIMENSIONS)) {
        if (!hits[dim] && re.test(text))
          hits[dim] = { path, line, text: text.trim().slice(0, 120) };
      }
    }
  };
  for (const path of sources) scan(path, promptBlocks(readSafe(path) ?? ""));
  if (agentsMdName) {
    sources.push(agentsMdName);
    scan(agentsMdName, reviewLines(readSafe(agentsMdName) ?? ""));
  }
  const dims = Object.keys(REVIEW_DIMENSIONS).filter((d) => hits[d]);
  return { sources_scanned: sources, dimensions: dims, hits };
}

const PR_TEMPLATE_FILES = [
  [".github", "pull_request_template.md"],
  ["docs", "pull_request_template.md"],
  [".", "pull_request_template.md"],
  [".azuredevops", "pull_request_template.md"],
  [".vsts", "pull_request_template.md"],
];

const PR_TEMPLATE_DIRS = [
  [".github", "pull_request_template"],
  ["docs", "pull_request_template"],
  [".", "pull_request_template"],
  [".gitlab", "merge_request_templates"],
];

const AI_REVIEW_CONFIG_PATHS = [
  { path: ".coderabbit.yaml", tool: "coderabbit" },
  { path: ".coderabbit.yml", tool: "coderabbit" },
  { path: ".coderabbit.json", tool: "coderabbit" },
  { path: "reviewpad.yml", tool: "reviewpad" },
  { path: ".reviewpad.yml", tool: "reviewpad" },
  { path: ".ellipsis.yml", tool: "ellipsis" },
  { path: ".ellipsis.yaml", tool: "ellipsis" },
];

function prTemplateRelPath(dir, name) {
  return toPosix(dir === "." ? name : `${dir}/${name}`);
}

function collectPrTemplateSingles() {
  const singleFiles = [];
  for (const [dir, name] of PR_TEMPLATE_FILES) {
    const hit = findByName(dir, name);
    if (hit && isFile(prTemplateRelPath(dir, hit.name)))
      singleFiles.push(prTemplateRelPath(dir, hit.name));
  }
  return singleFiles;
}

function markdownFilesInDir(full) {
  try {
    const files = [];
    for (const f of listDir(full).sort()) {
      if (/\.(md|markdown)$/i.test(f) && isFile(`${full}/${f}`))
        files.push(`${full}/${f}`);
    }
    return files;
  } catch {
    return [];
  }
}

function collectPrTemplateDirs() {
  const templateDirs = [];
  for (const [dir, name] of PR_TEMPLATE_DIRS) {
    const hit = findByName(dir, name);
    if (!hit || !isDir(prTemplateRelPath(dir, hit.name))) continue;
    const full = prTemplateRelPath(dir, hit.name);
    const files = markdownFilesInDir(full);
    if (files.length > 0) templateDirs.push({ path: full, files });
  }
  return templateDirs;
}

function buildPrTemplate(singleFiles, templateDirs) {
  const templatePaths = [
    ...singleFiles,
    ...templateDirs.flatMap((d) => d.files),
  ];
  const prompts = {
    ...templatePrompts(templatePaths),
    sections: templateSections(templatePaths),
  };
  if (singleFiles.length > 0)
    return {
      exists: true,
      path: singleFiles[0],
      multiple_templates_dir: false,
      template_paths: templatePaths,
      ...prompts,
    };
  if (templateDirs.length > 0)
    return {
      exists: true,
      path: templateDirs[0].path,
      multiple_templates_dir: true,
      template_paths: templatePaths,
      ...prompts,
    };
  return {
    exists: false,
    path: null,
    multiple_templates_dir: false,
    template_paths: [],
    ...prompts,
  };
}

function detectAiReviewTools() {
  const aiReviewTools = [];
  for (const { path, tool } of AI_REVIEW_CONFIG_PATHS) {
    if (isFile(path)) aiReviewTools.push({ tool, path: toPosix(path) });
  }
  return aiReviewTools;
}

export function detectCodeReview(
  ciWorkflows,
  agentsMdName = null,
  { codeowners } = {},
) {
  const singleFiles = collectPrTemplateSingles();
  const templateDirs = collectPrTemplateDirs();
  const prTemplate = buildPrTemplate(singleFiles, templateDirs);
  const aiReviewTools = detectAiReviewTools();
  const aiReviewWorkflows = detectAiReviewWorkflows(
    ciWorkflows ?? { workflows: [] },
  );
  const aiReviewInferred = buildAiReviewInferred(
    aiReviewTools,
    aiReviewWorkflows,
  );

  return {
    pr_template: prTemplate,
    ai_review_tools: aiReviewTools,
    ai_review_workflows: aiReviewWorkflows,
    ai_review_inferred: aiReviewInferred,
    review_dimensions: detectReviewDimensions(
      aiReviewTools,
      aiReviewWorkflows,
      agentsMdName,
    ),
    ownership: buildOwnership({ codeowners }),
  };
}
