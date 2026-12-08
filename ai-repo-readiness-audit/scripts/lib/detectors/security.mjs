import { execFileSync } from "node:child_process";
import {
  ciIncludedTexts,
  ciText,
  expandTaskRefs,
  isFile,
  listDir,
  readSafe,
  toPosix,
} from "./utils.mjs";
import {
  compilePatterns,
  matchPatterns,
  readHookFiles,
  expandHookText,
} from "./guardrails.mjs";
import { findCodeowners, ownersFilePaths } from "./owners.mjs";
import { compareJobs, prWorkflowJobs } from "./online.mjs";

export const SECURITY_TOOL_PATTERNS = {
  sast: [
    "codeql",
    "github/codeql-action",
    "CodeQL3000Init",
    "CodeQL3000Finalize",
    "semgrep",
    "snyk code",
    "snyk-code",
    "sonar-scanner",
    "sonarqube",
    "sonarcloud",
    "sonarsource/sonarcloud-github-action",
    "sonarsource/sonarqube-scan-action",
    "bandit",
    "brakeman",
    "gosec",
    "checkov",
    "tfsec",
    "kics",
    "horusec",
    "njsscan",
    "spotbugs",
    "find-sec-bugs",
    "securego",
    "snyk/actions/iac",
    "trivy config",
    "SAST.gitlab-ci.yml",
    "SAST-IaC.gitlab-ci.yml",
  ],
  sca: [
    "snyk test",
    "snyk monitor",
    "snyk/actions/node",
    "snyk/actions/python",
    "snyk/actions/golang",
    "snyk/actions/maven",
    "trivy fs",
    "trivy image",
    "aquasecurity/trivy-action",
    "grype",
    "anchore/scan-action",
    "dependency-check",
    "owasp/dependency-check",
    "dependency-review-action",
    "mend.io",
    "mend-scan",
    "mend sca",
    "mend dep",
    "whitesource",
    "blackduck",
    "osv-scanner",
    "google/osv-scanner",
  ],
  secrets: [
    "gitleaks",
    "trufflehog",
    "trufflesecurity/trufflehog",
    "detect-secrets",
    "ggshield",
    "gitguardian",
    "secretlint",
    "noseyparker",
    "ripsecrets",
    "zricethezav/gitleaks-action",
  ],
  dep_audit: [
    "npm audit",
    "yarn audit",
    "pnpm audit",
    "bun audit",
    "pip-audit",
    "safety check",
    "safety scan",
    "cargo audit",
    "cargo-audit",
    "rustsec",
    "bundler-audit",
    "bundle audit",
    "bundle-audit",
    "govulncheck",
    "nancy sleuth",
    "nancy-github-action",
    "mix deps.audit",
    "mix hex.audit",
    "composer audit",
    "dotnet list package --vulnerable",
  ],
  dast: [
    "zaproxy/action-baseline",
    "zaproxy/action-full-scan",
    "zaproxy/action-api-scan",
    "zap-baseline.py",
    "zap-full-scan.py",
    "zap-api-scan.py",
    "ghcr.io/zaproxy/zaproxy",
    "owasp/zap2docker-stable",
    "owasp/zap2docker-weekly",
    "softwaresecurityproject/zap-stable",
    "projectdiscovery/nuclei-action",
    "nuclei -u",
    "nuclei -target",
    "nuclei -list",
    "stackhawk/hawkscan-action",
    "hawk scan",
    "DAST.gitlab-ci.yml",
    "DAST-API.gitlab-ci.yml",
    "NeuraLegion/run-scan",
    "brightsec/cli",
    "rapid7/insightappsec-scan-github-actions",
    "burp-suite-enterprise",
    "invicti",
    "netsparker",
  ],
};

const COMPILED_SECURITY_PATTERNS = compilePatterns(SECURITY_TOOL_PATTERNS);

// `codeql-action/upload-sarif` only uploads another tool's SARIF report (zizmor,
// trivy…); it is not CodeQL analysis, so it is blanked before matching.
const UPLOAD_SARIF_RE = /github\/codeql-action\/upload-sarif\b/gi;

function defaultBranch() {
  for (const args of [
    ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
    ["branch", "--show-current"],
  ]) {
    try {
      const b = execFileSync("git", args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      })
        .trim()
        .replace(/^origin\//, "");
      if (b) return b;
    } catch {
      /* next */
    }
  }
  return null;
}

const checkContexts = (text) =>
  [
    ...text.matchAll(
      /(?:^|[\s{,-])context\s*:\s*("[^"]*"|'[^']*'|[^,}\]\s][^,}\]]*)/g,
    ),
  ]
    .map((m) => m[1].trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);

const yamlUnquote = (v) => v.trim().replace(/^["']|["']$/g, "");
const yamlCsvList = (v) => v.split(",").map(yamlUnquote).filter(Boolean);
const yamlLineIndent = (l) => l.match(/^\s*/)[0].length;

function branchesBlockRange(lines) {
  const top = lines.findIndex((l) => /^branches\s*:\s*$/.test(l));
  if (top === -1) return null;
  let stop = top + 1;
  while (
    stop < lines.length &&
    (!lines[stop].trim() ||
      yamlLineIndent(lines[stop]) > 0 ||
      /^-/.test(lines[stop]))
  )
    stop++;
  return { top, stop };
}

function branchEntryRange(lines, branch, top, stop) {
  const at = lines.findIndex(
    (l, i) =>
      i > top &&
      i < stop &&
      yamlUnquote(l.match(/^\s*-\s*name\s*:\s*(.+)$/)?.[1] ?? "") === branch,
  );
  if (at === -1) return null;
  let end = at + 1;
  while (
    end < lines.length &&
    (!lines[end].trim() ||
      yamlLineIndent(lines[end]) > yamlLineIndent(lines[at]))
  )
    end++;
  return { at, end };
}

function inlineStatusCheckContexts(rest) {
  return [
    ...yamlCsvList(rest.match(/\bcontexts\s*:\s*\[([^\]]*)\]/)?.[1] ?? ""),
    ...checkContexts(rest.match(/\bchecks\s*:\s*(\[.*\])/)?.[1] ?? ""),
  ];
}

function appendStatusCheckKey(contexts, key, value) {
  if (key === "contexts")
    contexts.push(...yamlCsvList(value.match(/^\[(.*)\]/)?.[1] ?? ""));
  if (key === "checks") contexts.push(...checkContexts(value));
}

function appendStatusCheckItem(contexts, key, line) {
  if (key === "contexts") {
    const item = line.match(/^\s*-\s*(.+)$/);
    if (item) contexts.push(yamlUnquote(item[1]));
  } else if (key === "checks") {
    contexts.push(...checkContexts(line));
  }
}

function blockStatusCheckContexts(lines, start, end) {
  const contexts = [];
  let key = null;
  let keyIndent = Infinity;
  for (
    let j = start + 1;
    j < end &&
    (!lines[j].trim() ||
      yamlLineIndent(lines[j]) > yamlLineIndent(lines[start]));
    j++
  ) {
    const kv = lines[j].match(/^\s*(\w+)\s*:\s*(.*)$/);
    if (kv && yamlLineIndent(lines[j]) <= keyIndent) {
      [key, keyIndent] = [kv[1], yamlLineIndent(lines[j])];
      appendStatusCheckKey(contexts, key, kv[2]);
      continue;
    }
    appendStatusCheckItem(contexts, key, lines[j]);
  }
  return contexts;
}

function parseRequiredStatusContexts(lines, i, end) {
  const m = lines[i].match(/required_status_checks\s*:\s*(.*)$/);
  if (!m) return null;
  const rest = m[1].trim();
  if (rest.startsWith("{")) return inlineStatusCheckContexts(rest);
  if (!rest) return blockStatusCheckContexts(lines, i, end);
  return [];
}

function requiredChecksResult(contexts, line, branch) {
  return {
    entry: true,
    checks: contexts.length
      ? {
          line,
          branch,
          kind: "status-checks",
          ...compareJobs([...new Set(contexts)], prWorkflowJobs()),
        }
      : null,
  };
}

function declaredRequiredChecks(text, branch) {
  const none = { entry: false, checks: null };
  if (!branch) return none;
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+#.*$/, ""));
  const range = branchesBlockRange(lines);
  if (!range) return none;
  const entry = branchEntryRange(lines, branch, range.top, range.stop);
  if (!entry) return none;
  for (let i = entry.at; i < entry.end; i++) {
    const contexts = parseRequiredStatusContexts(lines, i, entry.end);
    if (contexts) return requiredChecksResult(contexts, i + 1, branch);
  }
  return { entry: true, checks: null };
}
export function classifySecurity(text) {
  return matchPatterns(
    text?.replace(UPLOAD_SARIF_RE, ""),
    COMPILED_SECURITY_PATTERNS,
  );
}

export const GH_NATIVE_EVENTS = new Set([
  "push",
  "pull_request",
  "pull_request_target",
  "pull_request_review",
  "schedule",
  "workflow_dispatch",
  "workflow_call",
  "workflow_run",
  "release",
  "merge_group",
  "issue_comment",
  "issues",
  "fork",
  "create",
  "delete",
  "deployment",
  "deployment_status",
  "label",
  "milestone",
  "page_build",
  "project",
  "project_card",
  "project_column",
  "public",
  "registry_package",
  "repository_dispatch",
  "status",
  "watch",
  "discussion",
  "discussion_comment",
  "check_run",
  "check_suite",
  "gollum",
]);

function normalizeGhEvent(ev) {
  switch (ev) {
    case "push":
      return "push";
    case "pull_request":
    case "pull_request_target":
    case "pull_request_review":
      return "pull_request";
    case "schedule":
      return "schedule";
    case "workflow_dispatch":
      return "manual";
    case "release":
    case "create":
      return "tag";
    case "workflow_call":
    case "workflow_run":
    case "repository_dispatch":
      return "external";
    case "merge_group":
      return "merge_group";
    default:
      return null;
  }
}

function addGhNativeEvent(raw, name) {
  if (GH_NATIVE_EVENTS.has(name)) raw.add(name);
}

function addInlineOnTriggers(raw, rest) {
  if (rest.startsWith("[") && rest.endsWith("]")) {
    for (const ev of rest.slice(1, -1).split(",")) {
      addGhNativeEvent(raw, ev.trim().replace(/^["']|["']$/g, ""));
    }
    return;
  }
  addGhNativeEvent(raw, rest.replace(/^["']|["']$/g, ""));
}

function yamlTopLevelEnded(line) {
  return line.length > 0 && !/^\s/.test(line) && line.trim() !== "";
}

function addOnBlockLineTrigger(raw, line) {
  const mapMatch = line.match(/^\s+([a-z_]+)\s*:/);
  const listMatch = line.match(/^\s*-\s*([a-z_]+)\s*$/);
  if (listMatch) addGhNativeEvent(raw, listMatch[1]);
  else if (mapMatch) addGhNativeEvent(raw, mapMatch[1]);
}

function normalizedGhTriggerEvents(raw) {
  const normalized = new Set();
  for (const ev of raw) {
    const n = normalizeGhEvent(ev);
    if (n) normalized.add(n);
  }
  return [...normalized];
}

// The trigger key may be quoted (yamllint's `truthy` rule asks for it, since a
// bare `on` is a YAML 1.1 boolean) or already read as `true` by such a parser.
function extractGhActionsTriggers(content) {
  if (!content) return { raw_events: [], normalized_events: [] };
  const lines = content.split(/\r?\n/);
  const raw = new Set();
  let inOnBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!inOnBlock) {
      const m = line.match(/^(?:on|"on"|'on'|true)\s*:\s*(.*)$/);
      if (!m) continue;
      const rest = m[1].split("#")[0].trim();
      if (rest) {
        addInlineOnTriggers(raw, rest);
        break;
      }
      inOnBlock = true;
      continue;
    }
    if (yamlTopLevelEnded(line)) break;
    addOnBlockLineTrigger(raw, line);
  }
  return {
    raw_events: [...raw],
    normalized_events: normalizedGhTriggerEvents(raw),
  };
}

// GitLab CI (`.gitlab-ci.yml`). The pipeline runs on every push unless
// restricted by `workflow:` or per-job `rules:` / `only:` / `except:`. The
// $CI_PIPELINE_SOURCE values are the source of truth for normalization:
// https://docs.gitlab.com/ci/jobs/job_rules/#ci_pipeline_source-predefined-variable
function extractGitlabTriggers(content) {
  if (!content) return { raw_events: [], normalized_events: [] };
  const lower = content.toLowerCase();
  const raw = new Set();
  const norm = new Set();
  const add = (rawEv, normEv) => {
    raw.add(rawEv);
    if (normEv) norm.add(normEv);
  };
  if (/merge_request_event/.test(lower) || /\bmerge_requests?\b/.test(lower))
    add("merge_request_event", "pull_request");
  if (/external_pull_request_event/.test(lower))
    add("external_pull_request_event", "pull_request");
  if (
    /\bschedules?\b/.test(lower) ||
    /\$ci_pipeline_source\s*==\s*['"]schedule['"]/i.test(content)
  )
    add("schedule", "schedule");
  if (
    /\$ci_pipeline_source\s*==\s*['"]web['"]/i.test(content) ||
    /\bweb\b/.test(lower)
  )
    add("web", "manual");
  if (
    /\$ci_pipeline_source\s*==\s*['"]api['"]/i.test(content) ||
    /\btrigger\b/.test(lower)
  )
    add("api", "external");
  if (/\bparent_pipeline\b/.test(lower)) add("parent_pipeline", "external");
  if (/^tags?:/m.test(content) || /\$ci_commit_tag/i.test(content))
    add("tag", "tag");
  if (gitlabRunsOnPush(content)) add("push", "push");
  return { raw_events: [...raw], normalized_events: [...norm] };
}

// The end (exclusive) of the block under the key on lines[at]: blank and
// comment-only lines, lines indented deeper, and `- ` items at the key's own
// indent, since YAML lets a list sit at its key's indent (`only:` then `- main`).
function keyBlockEnd(lines, at) {
  const indent = (l) => l.match(/^\s*/)[0].length;
  const own = indent(lines[at]);
  const dashes = !/^\s*-/.test(lines[at]);
  let end = at + 1;
  while (
    end < lines.length &&
    (/^\s*(?:#.*)?$/.test(lines[end]) ||
      indent(lines[end]) > own ||
      (dashes &&
        indent(lines[end]) === own &&
        /^\s*-(?:\s|$)/.test(lines[end])))
  )
    end++;
  return end;
}

function gitlabRefs(body, key) {
  const indent = (l) => l.match(/^\s*/)[0].length;
  const strip = (l) => l.replace(/(?:^|\s+)#.*$/, "");
  const unquote = (v) => v.trim().replace(/^(["'])(.*)\1$/, "$2");
  const names = (v) =>
    v
      .trim()
      .replace(/^\[|\]$/g, "")
      .split(",")
      .map(unquote)
      .filter(Boolean);
  const at = body.findIndex((l) => new RegExp(`^\\s+${key}\\s*:`).test(l));
  if (at === -1) return null;
  const end = keyBlockEnd(body, at);
  const rest = strip(body[at])
    .replace(/^\s*\w+\s*:/, "")
    .trim();
  const kids = body
    .slice(at + 1, end)
    .map(strip)
    .filter((l) => l.trim());
  if (rest && !rest.startsWith("{")) return { refs: names(rest), keys: [] };
  const map = new Map();
  if (rest) {
    for (const m of rest
      .slice(1, -1)
      .matchAll(/(\w+)\s*:\s*(\[[^\]]*\]|[^,]+)/g))
      map.set(m[1], names(m[2]));
  } else if (kids.length && /^\s*-/.test(kids[0])) {
    return {
      refs: kids
        .filter((l) => indent(l) === indent(kids[0]))
        .map((l) => unquote(l.replace(/^\s*-\s*/, ""))),
      keys: [],
    };
  } else {
    const own = kids.length ? indent(kids[0]) : 0;
    kids.forEach((l, i) => {
      const m = indent(l) === own && l.match(/^\s*(\w+)\s*:\s*(.*)$/);
      if (!m) return;
      const items = m[2] ? names(m[2]) : [];
      for (
        let j = i + 1;
        j < kids.length && (indent(kids[j]) > own || /^\s*-/.test(kids[j]));
        j++
      )
        if (/^\s*-/.test(kids[j]))
          items.push(unquote(kids[j].replace(/^\s*-\s*/, "")));
      map.set(m[1], items);
    });
  }
  return { refs: map.get("refs") ?? null, keys: [...map.keys()] };
}

function gitlabList(body, key) {
  const at = body.findIndex((l) => new RegExp(`^\\s+${key}\\s*:`).test(l));
  if (at === -1) return null;
  const inline = body[at]
    .split(":")
    .slice(1)
    .join(":")
    .replace(/\s+#.*$/, "")
    .trim();
  if (inline)
    return inline
      .replace(/^\[|\]$/g, "")
      .split(",")
      .map((x) => [`- ${x.trim()}`]);
  const items = [];
  for (let i = at + 1; i < keyBlockEnd(body, at); i++) {
    if (/^\s*-\s/.test(body[i])) items.push([]);
    items.at(-1)?.push(body[i].replace(/(?:^|\s+)#.*$/, ""));
  }
  return items;
}

const BRANCH_EQ_RE = /^\$CI_COMMIT_(?:BRANCH|REF_NAME)\s*==\s*\S+$/;
const SOURCE_EQ_RE = /^\$CI_PIPELINE_SOURCE\s*==\s*["']?(\w+)["']?$/;
function rulesOnFeaturePush(rules) {
  const term = (t) => {
    if (TAG_ONLY_RE.test(t)) return false;
    if (/^\$CI_COMMIT_BRANCH$/.test(t)) return true;
    if (BRANCH_EQ_RE.test(t)) return false;
    const source = t.match(SOURCE_EQ_RE)?.[1];
    return source ? source.toLowerCase() === "push" : null;
  };
  for (const r of rules) {
    const text = r.join("\n");
    const cond = text
      .match(/\bif\s*:\s*(.+)/)?.[1]
      ?.trim()
      .replace(/^(["'])(.*)\1$/, "$2");
    const terms = cond
      ? cond.split("||").map((t) =>
          term(
            t
              .trim()
              .replace(/^\(|\)$/g, "")
              .trim(),
          ),
        )
      : [true];
    const match = terms.includes(true)
      ? true
      : terms.includes(null)
        ? null
        : false;
    if (match === false) continue;
    if (match === null) return null;
    return !/\bwhen\s*:\s*never\b/.test(text);
  }
  return false;
}

// GitLab runs a pipeline on every branch push unless `workflow: rules` lets
// none through, or no job would run in it: a tag job, a nightly schedule or a
// deploy job beside the tests doesn't stop the push pipeline. Rules apply in
// order and the first match wins, so a push is stopped only by a
// `when: never` that matches every push before a rule that lets one through.
const SOURCE_TEST_RE = /\$CI_PIPELINE_SOURCE\s*==\s*["']?(\w+)["']?/g;
const TAG_ONLY_RE = /^["']?\$CI_COMMIT_TAG(?:\s*(?:==|=~)\s*\S+)?["']?$/;
const ONLY_PUSH_KEYWORDS = new Set(["branches", "pushes"]);
function gitlabRunsOnPush(content) {
  const lines = content.split(/\r?\n/);
  const blockAt = (i) => {
    const out = [];
    for (let j = i + 1; j < keyBlockEnd(lines, i); j++) out.push(lines[j]);
    return out;
  };
  const listUnder = gitlabList;
  const rulesAllow = (rules) => {
    for (const r of rules) {
      const text = r.join("\n");
      const cond = text.match(/\bif\s*:\s*(.+)/)?.[1]?.trim();
      const sources = cond
        ? [...cond.matchAll(SOURCE_TEST_RE)].map((m) => m[1].toLowerCase())
        : [];
      const either = cond && /\|\||!=|!~/.test(cond);
      const mayMatch =
        !cond ||
        either ||
        (sources.length ? sources.includes("push") : !TAG_ONLY_RE.test(cond));
      if (!mayMatch) continue;
      if (!/\bwhen\s*:\s*never\b/.test(text)) return true;
      if (
        !cond ||
        /^["']?\$CI_PIPELINE_SOURCE\s*==\s*["']?push["']?["']?$/.test(cond)
      )
        return false;
    }
    return false;
  };
  const wf = lines.findIndex((l) => /^workflow\s*:/.test(l));
  const wfRules = wf === -1 ? null : listUnder(blockAt(wf), "rules");
  if (wfRules?.length && !rulesAllow(wfRules)) return false;
  const blocks = new Map(
    lines.flatMap((l, i) => {
      const key = l
        .match(/^([^\s#-][^:]*):(?:\s|$)/)?.[1]
        ?.trim()
        .replace(/^(["'])(.*)\1$/, "$2");
      return key && !GITLAB_GLOBAL_KEYS.has(key) ? [[key, blockAt(i)]] : [];
    }),
  );
  const jobs = [...blocks]
    .filter(([key]) => !key.startsWith("."))
    .map(([, body]) => body);
  if (!jobs.length) return true;
  const refs = (items) =>
    items?.map((r) =>
      r[0]
        .replace(/^\s*-\s*/, "")
        .trim()
        .replace(/^(["'])(.*)\1$/, "$2"),
    );
  // A job's own key wins; else the last template it `extends` that has it,
  // as GitLab merges them. A template from an include can't be read here;
  // the branch-limit reader marks that uncertain.
  const inherited = (body, key, read = listUnder, depth = 0) => {
    const own = read(body, key);
    if (own || depth >= 5) return own;
    for (const parent of (refs(listUnder(body, "extends")) ?? []).reverse()) {
      const found = blocks.has(parent)
        ? inherited(blocks.get(parent), key, read, depth + 1)
        : null;
      if (found) return found;
    }
    return null;
  };
  return jobs.some((body) => {
    const rules = inherited(body, "rules");
    if (rules) return rulesAllow(rules);
    if (
      inherited(body, "except", gitlabRefs)?.refs?.some((x) =>
        ONLY_PUSH_KEYWORDS.has(x),
      )
    )
      return false;
    const only = inherited(body, "only", gitlabRefs)?.refs;
    return (
      !only ||
      only.some(
        (x) => ONLY_PUSH_KEYWORDS.has(x) || !GITLAB_ONLY_KEYWORDS.has(x),
      )
    );
  });
}

function extractCircleciTriggers(content) {
  if (!content) return { raw_events: [], normalized_events: [] };
  const lower = content.toLowerCase();
  const raw = new Set();
  const norm = new Set();
  const add = (r, n) => {
    raw.add(r);
    if (n) norm.add(n);
  };
  if (/triggers?\s*:/.test(lower) && /\bschedule\s*:/.test(lower))
    add("schedule", "schedule");
  if (/pipeline\.trigger_source/.test(lower) && /webhook/.test(lower))
    add("webhook", "external");
  if (/pull[_-]?request/.test(lower)) add("pull_request", "pull_request");
  if (/tag/.test(lower) && /filters?\s*:/.test(lower)) add("tag", "tag");
  // CircleCI implicitly runs workflows on push unless `when:` restricts it.
  add("push", "push");
  return { raw_events: [...raw], normalized_events: [...norm] };
}

// Azure Pipelines (`azure-pipelines.yml`, `.azure-pipelines.yml`, files under
// `eng/`). Top-level `trigger:` is CI (push); `pr:` is PR validation;
// `schedules:` is cron. https://learn.microsoft.com/azure/devops/pipelines/build/triggers
function extractAzurePipelinesTriggers(content) {
  if (!content) return { raw_events: [], normalized_events: [] };
  const raw = new Set();
  const norm = new Set();
  const add = (r, n) => {
    raw.add(r);
    if (n) norm.add(n);
  };
  // `trigger: none` / `pr: none` turn those triggers off. With no `trigger:`
  // key at all, Azure runs CI on every branch push.
  if (
    /^trigger\s*:(?!\s*none\b)/m.test(content) ||
    !/^trigger\s*:/m.test(content)
  )
    add("trigger", "push");
  if (/^pr\s*:(?!\s*none\b)/m.test(content)) add("pr", "pull_request");
  if (/^schedules\s*:/m.test(content)) add("schedules", "schedule");
  if (/^resources\s*:/m.test(content) && /pipelines\s*:/.test(content))
    add("resources.pipelines", "external");
  if (/^tags\s*:/m.test(content)) add("tags", "tag");
  return { raw_events: [...raw], normalized_events: [...norm] };
}

function extractBitbucketTriggers(content) {
  if (!content) return { raw_events: [], normalized_events: [] };
  const raw = new Set();
  const norm = new Set();
  const add = (r, n) => {
    raw.add(r);
    if (n) norm.add(n);
  };
  if (/^\s*pull[-_]requests\s*:/m.test(content))
    add("pull-requests", "pull_request");
  if (/^\s*branches\s*:/m.test(content)) add("branches", "push");
  if (/^\s*tags\s*:/m.test(content)) add("tags", "tag");
  if (/^\s*schedules\s*:/m.test(content)) add("schedules", "schedule");
  if (/^\s*custom\s*:/m.test(content)) add("custom", "manual");
  if (/^\s*default\s*:/m.test(content)) add("default", "push");
  return { raw_events: [...raw], normalized_events: [...norm] };
}

function extractJenkinsTriggers(content) {
  if (!content) return { raw_events: [], normalized_events: [] };
  const lower = content.toLowerCase();
  const raw = new Set();
  const norm = new Set();
  const add = (r, n) => {
    raw.add(r);
    if (n) norm.add(n);
  };
  if (/\bcron\s*\(/.test(lower)) add("cron", "schedule");
  if (/\bpollscm\s*\(/.test(lower)) add("pollSCM", "push");
  if (/\bupstream\s*\(/.test(lower)) add("upstream", "external");
  if (
    /githubpullrequests?|pullrequest|ghprb|github\s+pull\s+request|ghprbtrigger/.test(
      lower,
    )
  )
    add("pullRequest", "pull_request");
  if (/githubpush|gitlabpush|bitbucketpush|generictrigger/.test(lower))
    add("push", "push");
  if (/\btag\b/.test(lower) && /trigger/.test(lower)) add("tag", "tag");
  return { raw_events: [...raw], normalized_events: [...norm] };
}

const GITLAB_ONLY_KEYWORDS = new Set([
  "merge_requests",
  "branches",
  "pushes",
  "external_pull_requests",
  "api",
  "web",
  "schedules",
  "triggers",
  "tags",
  "chat",
  "pipelines",
  "refs",
  "variables",
  "changes",
  "kubernetes",
]);
const GITLAB_GLOBAL_KEYS = new Set([
  "stages",
  "variables",
  "include",
  "default",
  "workflow",
  "image",
  "services",
  "cache",
  "before_script",
  "after_script",
]);
const BRANCH_RULE_RE = /\$CI_COMMIT_(?:BRANCH|REF_NAME)\s*(?:==|=~)/;
const CIRCLE_BRANCH_FILTER_RE =
  /\bbranches\s*:\s*(?:\n\s*only\s*:|\{\s*only\s*:)/;
// `branches: ignore: /.*/` (a tag-only job) skips every branch push.
const CIRCLE_IGNORE_ALL_RE =
  /\bbranches\s*:\s*(?:\n\s*ignore\s*:|\{\s*ignore\s*:)\s*(?:\n\s*-\s*)?["']?\/\^?\.[*+]\$?\/["']?/;
const REGEX_REF_RE = /^\/.*\/$/;
const CIRCLE_REGEX_ONLY_RE =
  /\bbranches\s*:\s*(?:\n\s*only\s*:|\{\s*only\s*:)\s*(?:\n\s*-\s*)?["']?\//;

function gitlabPushBranchLimited(blocks, itemsUnder, shaky) {
  const byKey = new Map(blocks.map((x) => [x.key, x]));
  const workflow = byKey.get("workflow");
  if (workflow && BRANCH_RULE_RE.test(workflow.lines.join("\n")))
    return { limited: true, uncertain: false };
  let unresolved = false;
  const hasFilter = (j) =>
    j.lines.some((l) => /^\s+(?:only|except|rules)\s*:/.test(l));
  const ownLimit = (j) => {
    const rules = gitlabList(j.lines, "rules");
    if (rules) {
      const runs = rulesOnFeaturePush(rules);
      if (runs === null) unresolved = true;
      return runs === false;
    }
    const only = gitlabRefs(j.lines, "only");
    if (only?.keys.some((k) => k === "variables" || k === "kubernetes"))
      unresolved = true;
    const names = only?.refs ?? [];
    if (names.some((x) => REGEX_REF_RE.test(x))) unresolved = true;
    if (
      gitlabRefs(j.lines, "except")?.refs?.some((x) =>
        ONLY_PUSH_KEYWORDS.has(x),
      )
    )
      return true;
    if (BRANCH_RULE_RE.test(j.lines.join("\n"))) return true;
    return names.length > 0 && !names.some((x) => ONLY_PUSH_KEYWORDS.has(x));
  };
  const limited = (j, depth = 0) => {
    if (hasFilter(j)) return ownLimit(j);
    if (depth >= 3) return false;
    const parents = itemsUnder("extends", j.lines)
      .map((n) => {
        const t = byKey.get(n);
        if (!t) unresolved = true;
        return t;
      })
      .filter(Boolean)
      .reverse();
    const from = parents.find(
      (t) => hasFilter(t) || itemsUnder("extends", t.lines).length,
    );
    return from ? limited(from, depth + 1) : false;
  };
  const jobs = blocks.filter(
    (x) => !GITLAB_GLOBAL_KEYS.has(x.key) && !x.key.startsWith("."),
  );
  const result = jobs.length > 0 && jobs.every((j) => limited(j));
  return {
    limited: result,
    uncertain: shaky || unresolved || byKey.has("include"),
  };
}

function circleciPushBranchLimited(blocks, indent, shaky) {
  const wf = blocks.find((x) => x.key === "workflows");
  if (!wf) return { limited: false, uncertain: shaky };
  const items = wf.lines.flatMap((l, i) =>
    /^\s*-\s*[\w./-]+\s*:?\s*$/.test(l) ? [i] : [],
  );
  const top = Math.min(...items.map((i) => indent(wf.lines[i])));
  const entries = items.filter((i) => indent(wf.lines[i]) === top);
  const text = (k) =>
    wf.lines.slice(entries[k], entries[k + 1] ?? wf.lines.length).join("\n");
  const regexOnly = entries.some((_, k) => CIRCLE_REGEX_ONLY_RE.test(text(k)));
  const limitedEntry = (k) =>
    CIRCLE_BRANCH_FILTER_RE.test(text(k)) || CIRCLE_IGNORE_ALL_RE.test(text(k));
  return {
    limited: entries.length > 0 && entries.every((_, k) => limitedEntry(k)),
    uncertain: shaky || regexOnly,
  };
}

function azurePushBranchLimited(blocks, itemsUnder) {
  const block = blocks.find((x) => x.key === "trigger");
  if (!block) return { limited: false, uncertain: false };
  const branches = block.lines.findIndex((l) => /^\s+branches\s*:/.test(l));
  let names;
  if (branches === -1) names = itemsUnder("trigger", block.lines);
  else {
    const end = keyBlockEnd(block.lines, branches);
    names = itemsUnder("include", block.lines.slice(branches, end));
  }
  return {
    limited: names.length > 0 && !names.includes("*"),
    uncertain: names.some((x) => REGEX_REF_RE.test(x)),
  };
}

export function pushBranchLimited(content, provider) {
  const none = { limited: false, uncertain: false };
  if (!content) return none;
  const lines = content.split(/\r?\n/);
  const indent = (l) => l.match(/^\s*/)[0].length;
  const unquote = (v) => v.trim().replace(/^(["'])(.*)\1$/, "$2");
  const itemsUnder = (key, ls = lines) => {
    const out = [];
    ls.forEach((l, i) => {
      const m = l.match(new RegExp(`^(\\s*)${key}\\s*:\\s*(.*)$`));
      if (!m) return;
      const rest = m[2].split("#")[0].trim();
      if (rest)
        out.push(
          ...rest
            .replace(/^\[|\]$/g, "")
            .split(",")
            .map(unquote)
            .filter(Boolean),
        );
      for (let j = i + 1; j < keyBlockEnd(ls, i); j++) {
        const item = ls[j].match(/^\s*-\s*(.+?)\s*(?:#.*)?$/);
        if (item) out.push(unquote(item[1]));
      }
    });
    return out;
  };
  const starts = lines.flatMap((l, i) =>
    /^[^\s#-][^:]*:(?:\s|$)/.test(l) ? [i] : [],
  );
  const blocks = starts.map((st, k) => ({
    key: unquote(lines[st].slice(0, lines[st].indexOf(":"))),
    lines: lines.slice(st, starts[k + 1] ?? lines.length),
  }));
  const shaky = /^\s*<<\s*:|(?:^|\s)[&*][\w-]+(?:\s|$)|!reference\b/m.test(
    content,
  );
  switch (provider) {
    case "gitlab-ci":
      return gitlabPushBranchLimited(blocks, itemsUnder, shaky);
    case "circleci":
      return circleciPushBranchLimited(blocks, indent, shaky);
    case "azure-pipelines":
      return azurePushBranchLimited(blocks, itemsUnder);
    case "bitbucket-pipelines":
      return { limited: !/^\s*default\s*:/m.test(content), uncertain: shaky };
    default:
      return none;
  }
}

export const PARSED_CI = new Set([
  "github-actions",
  "gitlab-ci",
  "circleci",
  "azure-pipelines",
  "bitbucket-pipelines",
]);

export function extractTriggers(content, provider) {
  switch (provider) {
    case "github-actions":
      return extractGhActionsTriggers(content);
    case "gitlab-ci":
      return extractGitlabTriggers(content);
    case "circleci":
      return extractCircleciTriggers(content);
    case "azure-pipelines":
      return extractAzurePipelinesTriggers(content);
    case "bitbucket-pipelines":
      return extractBitbucketTriggers(content);
    case "jenkins":
      return extractJenkinsTriggers(content);
    default:
      return { raw_events: [], normalized_events: [] };
  }
}

export function parseDurationToMinutes(s) {
  if (typeof s !== "string") return null;
  const cleaned = s.trim().replace(/^["']|["']$/g, "");
  if (/^\d+$/.test(cleaned)) return parseInt(cleaned, 10);
  let total = 0;
  let matched = false;
  const re =
    /(\d+(?:\.\d+)?)\s*(h(?:ours?)?|m(?:in(?:utes?)?)?|s(?:ec(?:onds?)?)?|d(?:ays?)?)/gi;
  let m;
  while ((m = re.exec(cleaned)) !== null) {
    matched = true;
    const n = parseFloat(m[1]);
    const u = m[2].toLowerCase()[0];
    if (u === "h") total += n * 60;
    else if (u === "m") total += n;
    else if (u === "s") total += n / 60;
    else if (u === "d") total += n * 60 * 24;
  }
  return matched ? Math.round(total) : null;
}

function pushTimeout(values, raw, minutes) {
  if (minutes !== null && Number.isFinite(minutes)) {
    values.push({ raw: String(raw), minutes });
  }
}

function matchIntTimeouts(content, re, values) {
  for (const m of content.matchAll(re)) {
    pushTimeout(values, m[1], parseInt(m[1], 10));
  }
}

function matchDurationTimeouts(content, re, values) {
  for (const m of content.matchAll(re)) {
    pushTimeout(values, m[1], parseDurationToMinutes(m[1]));
  }
}

function jenkinsTimeoutMinutes(n, unit) {
  if (unit === "HOURS") return n * 60;
  if (unit === "SECONDS") return Math.round(n / 60);
  if (unit === "DAYS") return n * 60 * 24;
  return n;
}

function extractJenkinsTimeouts(content, values) {
  for (const m of content.matchAll(
    /timeout\s*\(\s*time\s*:\s*(\d+)\s*,\s*unit\s*:\s*['"]([A-Z]+)['"]/g,
  )) {
    const n = parseInt(m[1], 10);
    const unit = m[2].toUpperCase();
    pushTimeout(values, `${n} ${unit}`, jenkinsTimeoutMinutes(n, unit));
  }
}

export function extractTimeouts(content, provider) {
  if (!content) return [];
  const values = [];
  switch (provider) {
    case "github-actions":
      matchIntTimeouts(content, /timeout-minutes\s*:\s*(\d+)/g, values);
      break;
    case "gitlab-ci":
      matchDurationTimeouts(
        content,
        /^\s*timeout\s*:\s*["']?([^"\n#]+)["']?/gm,
        values,
      );
      break;
    case "azure-pipelines":
      matchIntTimeouts(content, /timeoutInMinutes\s*:\s*(\d+)/g, values);
      break;
    case "circleci":
      matchDurationTimeouts(
        content,
        /no_output_timeout\s*:\s*["']?([^"\n#]+)["']?/g,
        values,
      );
      break;
    case "bitbucket-pipelines":
      matchIntTimeouts(content, /^\s*max-time\s*:\s*(\d+)/gm, values);
      break;
    case "jenkins":
      extractJenkinsTimeouts(content, values);
      break;
  }
  return values;
}

const ALLOW_FAIL_KEY_RE =
  /^\s*(?:-\s+)?(continue-on-error|continueOnError|allow_failure|soft_fail|soft-fail)\s*:\s*["']?true\b/;
const ALLOW_FAIL_CMD_RE =
  /\|\|\s*(true|:|exit\s+0)\b|--exit-zero\b|--soft-fail\b|(?:^|\s)-?-no-fail\b|--ignore-on-exit\b/;

const indentOf = (l) => l.match(/^\s*/)[0].length;
const blank = (l) => /^\s*(#.*)?$/.test(l);

function blockEnd(lines, start) {
  const ind = indentOf(lines[start]);
  let i = start + 1;
  for (; i < lines.length; i++) {
    if (blank(lines[i])) continue;
    if (indentOf(lines[i]) <= ind) break;
  }
  return i;
}

function blockHasAllowFailKey(lines, start, end) {
  for (let k = start; k < end; k++)
    if (ALLOW_FAIL_KEY_RE.test(lines[k])) return true;
  return false;
}

function childKeysAllowFail(lines, start, end) {
  let child = null;
  for (let k = start; k < end; k++) {
    if (blank(lines[k])) continue;
    child ??= indentOf(lines[k]);
    if (indentOf(lines[k]) === child && ALLOW_FAIL_KEY_RE.test(lines[k]))
      return true;
  }
  return false;
}

export function allowedToFail(lines, idx) {
  if (ALLOW_FAIL_CMD_RE.test(lines[idx])) return true;
  let ind = indentOf(lines[idx]);
  let sawItem = /^\s*-\s/.test(lines[idx]);
  if (sawItem && blockHasAllowFailKey(lines, idx, blockEnd(lines, idx)))
    return true;
  for (let j = idx - 1; j >= 0; j--) {
    if (blank(lines[j]) || indentOf(lines[j]) >= ind) continue;
    ind = indentOf(lines[j]);
    const end = blockEnd(lines, j);
    if (!sawItem && /^\s*-\s/.test(lines[j])) {
      sawItem = true;
      if (blockHasAllowFailKey(lines, j, end)) return true;
      continue;
    }
    if (childKeysAllowFail(lines, j + 1, end)) return true;
  }
  return false;
}

const SAST_RES = compilePatterns({
  sast: SECURITY_TOOL_PATTERNS.sast,
}).sast.map((p) => new RegExp(p.re.source, "i"));
const DAST_RES = compilePatterns({
  dast: SECURITY_TOOL_PATTERNS.dast,
}).dast.map((p) => new RegExp(p.re.source, "i"));
// The ZAP GitHub Actions only open an issue unless `fail_action: true`, so a
// ZAP action step without it can't fail the job.
const ZAP_ACTION_RE = /zaproxy\/action-(?:baseline|full-scan|api-scan)\b/i;
const FAIL_ACTION_RE = /^\s*fail_action\s*:\s*["']?true\b/;
function zapActionPasses(lines, idx) {
  if (!ZAP_ACTION_RE.test(lines[idx])) return false;
  let start = idx;
  while (start > 0 && !/^\s*-\s/.test(lines[start])) start--;
  const end = blockEnd(lines, start);
  for (let k = start; k < end; k++)
    if (FAIL_ACTION_RE.test(lines[k])) return false;
  return true;
}
const RUNS_PRE_COMMIT_RE =
  /pre-commit\/action|pre-commit[ \t]+run|prek[ \t]+run|lefthook[ \t]+run/;
// GitLab branch pipelines show on (and can block) merge requests.
const gatesPr = (w) =>
  w.normalized_events.includes("pull_request") ||
  w.normalized_events.includes("merge_group") ||
  (w.provider === "gitlab-ci" && w.normalized_events.includes("push"));

export function annotateSastSources(sources, workflowTriggers) {
  return annotateGateSources(sources, workflowTriggers, SAST_RES);
}

export function annotateDastSources(sources, workflowTriggers) {
  return annotateGateSources(
    sources,
    workflowTriggers,
    DAST_RES,
    zapActionPasses,
  );
}

function annotateGateSources(
  sources,
  workflowTriggers,
  scannerRes,
  softStep = () => false,
) {
  const byPath = new Map(workflowTriggers.map((w) => [w.path, w]));
  const prCiRunsPreCommit = workflowTriggers.some(
    (w) => gatesPr(w) && RUNS_PRE_COMMIT_RE.test(readSafe(w.path) ?? ""),
  );
  const hasSast = (text) =>
    scannerRes.some((re) => re.test(text.replace(UPLOAD_SARIF_RE, "")));
  return sources.map((s) => {
    if (s.source !== "ci")
      return {
        ...s,
        runs_on_pr: prCiRunsPreCommit,
        non_blocking: false,
        non_blocking_lines: [],
      };
    const w = byPath.get(s.path);
    const flagged = [];
    const files = [
      { file: s.path, text: readSafe(s.path) ?? "" },
      ...(w ? ciIncludedTexts(s.path, w.provider) : []),
    ];
    for (const { file, text } of files) {
      const lines = text.split(/\r?\n/);
      lines.forEach((l, i) => {
        if (/^\s*#/.test(l)) return;
        const recipe = hasSast(l)
          ? []
          : expandTaskRefs(l).slice(l.length).split("\n").filter(hasSast);
        if (!hasSast(l) && recipe.length === 0) return;
        if (
          allowedToFail(lines, i) ||
          softStep(lines, i) ||
          recipe.some((r) => ALLOW_FAIL_CMD_RE.test(r))
        )
          flagged.push(`${file}:${i + 1}`);
      });
    }
    return {
      ...s,
      runs_on_pr: w ? gatesPr(w) : false,
      non_blocking: flagged.length > 0,
      non_blocking_lines: flagged.slice(0, 5),
    };
  });
}

export function detectOwnersFiles({ codeowners } = {}) {
  let tracked = [];
  try {
    const out = execFileSync(
      "git",
      ["ls-files", "-z", "--", ":(glob)**/OWNERS"],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    tracked = out.split("\0").filter(Boolean);
  } catch {
    if (isFile("OWNERS")) tracked = ["OWNERS"];
  }
  tracked = ownersFilePaths(codeowners, tracked).sort();
  const hasRoot = tracked.includes("OWNERS");
  const nested = tracked.filter((p) => p !== "OWNERS");
  return {
    exists: tracked.length > 0,
    path: hasRoot ? "OWNERS" : (nested[0] ?? null),
    nested_count: nested.length,
  };
}

function hasSecurityTools(sec) {
  return Boolean(
    sec.sast.length ||
    sec.sca.length ||
    sec.secrets.length ||
    sec.dep_audit.length ||
    sec.dast.length,
  );
}

function huskyHookBody() {
  let body = "";
  try {
    for (const name of listDir(".husky")) {
      const file = `.husky/${name}`;
      if (isFile(file) && !name.startsWith("_"))
        body += "\n" + (readSafe(file) ?? "");
    }
  } catch {
    /* ignore */
  }
  return body;
}

function preCommitFrameworkBody(f) {
  if (f.config_path === ".husky/") return huskyHookBody();
  if (f.hook_files) return readHookFiles(f.hook_files);
  return readSafe(f.config_path) ?? "";
}

function collectPreCommitSources(frameworks) {
  const sources = [];
  for (const f of frameworks) {
    const sec = classifySecurity(expandHookText(preCommitFrameworkBody(f)));
    if (hasSecurityTools(sec))
      sources.push({
        source: "pre_commit",
        path: f.config_path,
        framework: f.name,
        security_tools: sec,
      });
  }
  return sources;
}

function pushBranchLimitFields(content, provider, normalizedEvents) {
  if (!normalizedEvents.includes("push") || provider === "github-actions")
    return { push_branch_limited: false };
  const p = pushBranchLimited(content, provider);
  return {
    push_branch_limited: p.limited,
    ...(p.uncertain ? { push_branch_uncertain: true } : {}),
  };
}

function collectWorkflowTriggers(ciFiles) {
  return ciFiles.map((w) => {
    const content = readSafe(w.path) ?? "";
    const trig = extractTriggers(content, w.provider);
    return {
      path: w.path,
      provider: w.provider,
      raw_events: trig.raw_events,
      normalized_events: trig.normalized_events,
      ...pushBranchLimitFields(content, w.provider, trig.normalized_events),
    };
  });
}

function collectCiSecuritySources(ciFiles) {
  const sources = [];
  for (const w of ciFiles) {
    const sec = classifySecurity(ciText(w.path, w.provider));
    if (hasSecurityTools(sec))
      sources.push({
        source: "ci",
        path: w.path,
        provider: w.provider,
        security_tools: sec,
      });
  }
  return sources;
}

function securityCategory(allSources, cat) {
  const tools = new Set();
  const sources = [];
  for (const s of allSources) {
    const found = s.security_tools[cat] || [];
    if (found.length === 0) continue;
    for (const t of found) tools.add(t);
    sources.push({ source: s.source, path: s.path, tools: found });
  }
  return { detected: tools.size > 0, tools: [...tools], sources };
}

function annotatedSecurityCategory(
  allSources,
  cat,
  annotate,
  workflowTriggers,
) {
  const gate = securityCategory(allSources, cat);
  return {
    ...gate,
    sources: annotate(gate.sources, workflowTriggers),
  };
}

function findFirstFile(paths) {
  for (const p of paths) if (isFile(p)) return toPosix(p);
  return null;
}

function requiredChecksSignals(paths = {}) {
  const codeowners =
    findCodeowners(paths.codeowners, [
      "CODEOWNERS",
      ".github/CODEOWNERS",
      "docs/CODEOWNERS",
      ".gitlab/CODEOWNERS",
      ".bitbucket/CODEOWNERS",
    ])?.path ?? null;
  const settingsYml = findFirstFile([
    ".github/settings.yml",
    ".github/settings.yaml",
  ]);
  const branch = settingsYml ? defaultBranch() : null;
  const declared = settingsYml
    ? declaredRequiredChecks(readSafe(settingsYml) ?? "", branch)
    : null;
  const dependabot = findFirstFile([
    ".github/dependabot.yml",
    ".github/dependabot.yaml",
  ]);
  const renovate = findFirstFile([
    "renovate.json",
    "renovate.json5",
    ".renovaterc",
    ".renovaterc.json",
    ".github/renovate.json",
    ".github/renovate.json5",
  ]);
  return {
    codeowners: { exists: codeowners !== null, path: codeowners },
    github_settings_yml: {
      exists: settingsYml !== null,
      path: settingsYml,
      branch,
      branch_entry: declared?.entry ?? false,
      required_checks: declared?.checks ?? null,
    },
    dependabot_config: { exists: dependabot !== null, path: dependabot },
    renovate_config: { exists: renovate !== null, path: renovate },
    owners_files: detectOwnersFiles({ codeowners: paths.codeowners }),
  };
}

function collectWorkflowTimeouts(ciFiles) {
  const timeouts = [];
  for (const w of ciFiles) {
    const content = readSafe(w.path) ?? "";
    const values = extractTimeouts(content, w.provider);
    if (values.length === 0) continue;
    timeouts.push({
      path: w.path,
      provider: w.provider,
      values: values.map((v) => v.minutes),
      values_detail: values,
    });
  }
  return timeouts;
}

function ciLifecycle(ciFiles, workflowTriggers) {
  const unionEvents = [
    ...new Set(workflowTriggers.flatMap((w) => w.normalized_events)),
  ];
  const unionRawEvents = [
    ...new Set(workflowTriggers.flatMap((w) => w.raw_events)),
  ];
  return {
    providers: [...new Set(ciFiles.map((w) => w.provider))],
    workflows: workflowTriggers,
    union_events: unionEvents,
    union_raw_events: unionRawEvents,
    has_push: unionEvents.includes("push"),
    has_pull_request: unionEvents.includes("pull_request"),
    has_merge_group: unionEvents.includes("merge_group"),
    has_schedule: unionEvents.includes("schedule"),
    has_manual: unionEvents.includes("manual"),
  };
}

export function buildSecurityGates(preCommit, ci, { paths = {} } = {}) {
  const allCiFiles = [...ci.workflows, ...ci.other_provider_files];
  const workflowTriggers = collectWorkflowTriggers(allCiFiles);
  const allSources = [
    ...collectCiSecuritySources(allCiFiles),
    ...collectPreCommitSources(preCommit.frameworks),
  ];
  return {
    ci_lifecycle: ciLifecycle(allCiFiles, workflowTriggers),
    sast: annotatedSecurityCategory(
      allSources,
      "sast",
      annotateSastSources,
      workflowTriggers,
    ),
    dast: annotatedSecurityCategory(
      allSources,
      "dast",
      annotateDastSources,
      workflowTriggers,
    ),
    sca: securityCategory(allSources, "sca"),
    secrets_scanning: securityCategory(allSources, "secrets"),
    dependency_audit: securityCategory(allSources, "dep_audit"),
    required_checks_signals: requiredChecksSignals(paths),
    workflow_timeouts: collectWorkflowTimeouts(allCiFiles),
  };
}
