import { execFileSync } from "node:child_process";
import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { readSafe } from "./utils.mjs";
import { currentContext } from "../runtime/context.mjs";
import { extractTriggers } from "./security.mjs";

const TIMEOUT_MS = 20000;
const SAFE_NAME = /^(?!\.+$)[A-Za-z0-9_.][A-Za-z0-9_.-]*$/;
const SAFE_PATH = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_.-]+)*$/;
const SAFE_BRANCH = /^(?!-)(?!.*\.\.)[A-Za-z0-9_./-]+$/;

function run(cmd, args) {
  const runs = currentContext().onlineRuns;
  const key = JSON.stringify([cmd, args]);
  if (!runs.has(key)) runs.set(key, runOnce(cmd, args));
  return runs.get(key);
}
function runOnce(cmd, args) {
  try {
    const stdout = execFileSync(cmd, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: TIMEOUT_MS,
    });
    return { ok: true, stdout, stderr: "", http: 200, missing: false };
  } catch (err) {
    const stderr = String(err.stderr ?? "");
    const stdout = String(err.stdout ?? "");
    const http = Number((stderr.match(/HTTP (\d{3})/) ?? [])[1]) || null;
    const timedOut = err.code === "ETIMEDOUT" || err.signal === "SIGTERM";
    return {
      ok: false,
      stdout,
      stderr: timedOut ? `timed out after ${TIMEOUT_MS / 1000}s` : stderr,
      http,
      missing: err.code === "ENOENT",
    };
  }
}

const json = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};
const firstLine = (s) => (s.trim().split("\n")[0] ?? "").slice(0, 200);
const unverifiable = (reason, extra = {}) => ({
  status: "unverifiable",
  reason,
  ...extra,
});
const failReason = (cli, r) => {
  if (r.missing) return `${cli} is not installed`;
  const line = firstLine(r.stderr);
  return r.http && !line.includes(`HTTP ${r.http}`)
    ? `HTTP ${r.http}: ${line}`
    : line || `${cli} failed`;
};
const SIGN_IN =
  /\b(?:HTTP 401|not logged in|not logged into|auth login|authenticat|Bad credentials|401 Unauthorized)\b/i;
const firstReadReason = (cli, host, r) => {
  if (r.missing) return `${cli} is not installed`;
  if (r.http === 401 || SIGN_IN.test(r.stderr + r.stdout))
    return `${cli} is not signed in to ${host} (${failReason(cli, r)})`;
  return failReason(cli, r);
};

const QUOTED = /^(?:'((?:[^']|'')*)'|"((?:[^"\\]|\\.)*)")\s*(?:#.*)?$/;
const PLAIN = /^(?![-?:](?:\s|$))[^\s|>&*![\]{}#%@`,'"]/;
const yamlScalar = (v) => {
  const q = v.match(QUOTED);
  if (q) {
    if (q[1] !== undefined) return q[1].replace(/''/g, "'");
    try {
      return JSON.parse(`"${q[2]}"`);
    } catch {
      return null;
    }
  }
  return PLAIN.test(v) ? v.replace(/\s+#.*$/, "").trim() : null;
};

function workflowYamlNames(dir) {
  try {
    return readdirSync(dir)
      .filter((n) => /\.ya?ml$/i.test(n))
      .sort();
  } catch {
    return null;
  }
}

function isBlankOrComment(line) {
  return !line.trim() || /^\s*#/.test(line);
}

function applyJobDisplayName(cur, nameValue, lead, lines, i) {
  cur.name = yamlScalar(nameValue.trim());
  const next = lines.slice(i + 1).find((x) => !isBlankOrComment(x));
  if (next && next.length - next.trimStart().length > lead) cur.name = null;
  if (cur.name === null) cur.unreadable = true;
}

function jobIdAtIndent(l, lead, indent) {
  if (lead !== indent) return null;
  const key = l.match(/^\s*([\w-]+)\s*:/);
  return key ? key[1] : null;
}

function applyJobFieldLine(cur, indent, l, lines, i) {
  if (!cur) return;
  const lead = l.length - l.trimStart().length;
  if (lead !== indent + 2) return;
  if (/^\s*uses\s*:/.test(l)) cur.calls = true;
  const name = l.match(/^\s*name\s*:(.*)$/);
  if (name && cur.name === null && !cur.unreadable)
    applyJobDisplayName(cur, name[1], lead, lines, i);
}

function collectJobsFromWorkflow(path, text, jobs) {
  if (
    !extractTriggers(text, "github-actions").normalized_events.includes(
      "pull_request",
    )
  )
    return;
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^jobs\s*:/.test(l));
  if (start === -1) return;
  let indent = null;
  let cur = null;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (isBlankOrComment(l)) continue;
    const lead = l.length - l.trimStart().length;
    if (lead === 0) break;
    indent ??= lead;
    const id = jobIdAtIndent(l, lead, indent);
    if (id) {
      cur = { workflow: path, id, name: null, calls: false };
      jobs.push(cur);
      continue;
    }
    applyJobFieldLine(cur, indent, l, lines, i);
  }
}

export function prWorkflowJobs(dir = ".github/workflows") {
  const names = workflowYamlNames(dir);
  if (!names) return [];
  const jobs = [];
  for (const n of names) {
    const path = `${dir}/${n}`;
    collectJobsFromWorkflow(path, readSafe(path) ?? "", jobs);
  }
  return jobs;
}

// A required status check context names a job by its `name:` or id; matrix
// jobs add " (…)" and called workflows add " / <job>".
const contextMatches = (ctx, job) =>
  [job.name, job.id]
    .filter(Boolean)
    .some(
      (n) => ctx === n || ctx.startsWith(`${n} (`) || ctx.startsWith(`${n} / `),
    );

// GitHub reports a job's name after evaluating its `${{ … }}` expressions, so
// a name with one can't be matched to a context by text, nor can a quoted
// name this reader couldn't decode. Such a job is listed apart, and Check required-ci-checks
// leaves the answer to the model.
const expressionOnly = (j) =>
  j.unreadable || (j.name != null && j.name.includes("${{"));

// A job that calls a reusable workflow (`uses:`) runs that workflow's jobs,
// each reported as "<caller> / <job>". One matching context doesn't show they
// are all required, so such a caller is listed apart too, with its contexts.
export function compareJobs(contexts, allJobs) {
  const callers = allJobs.filter((j) => j.calls && !expressionOnly(j));
  const jobs = allJobs.filter((j) => !expressionOnly(j) && !j.calls);
  const required = jobs.filter((j) =>
    contexts.some((c) => contextMatches(c, j)),
  );
  return {
    contexts,
    required_jobs: required.map((j) => j.name ?? j.id),
    not_required_jobs: jobs
      .filter((j) => !required.includes(j))
      .map((j) => j.name ?? j.id),
    unknown_contexts: contexts.filter(
      (c) => ![...jobs, ...callers].some((j) => contextMatches(c, j)),
    ),
    unmatchable_jobs: allJobs.filter(expressionOnly).map((j) => j.id),
    called_workflow_jobs: callers.map((j) => ({
      job: j.name ?? j.id,
      contexts: contexts.filter((c) => contextMatches(c, j)),
    })),
  };
}

function secretScanningFromRepo(info) {
  const sa = info.security_and_analysis;
  if (!sa)
    return unverifiable(
      "the repo response has no security_and_analysis (it needs admin access)",
    );
  return {
    status: "answered",
    scanning: sa.secret_scanning?.status === "enabled",
    push_protection: sa.secret_scanning_push_protection?.status === "enabled",
  };
}

function classicProtectionContexts(rsc) {
  if (!rsc) return [];
  return [
    ...new Set([
      ...(rsc.contexts ?? []),
      ...(rsc.checks ?? []).map((c) => c.context),
    ]),
  ];
}

function classicProtectionFromApi(prot) {
  if (prot.ok) {
    const p = json(prot.stdout) ?? {};
    const rpr = p.required_pull_request_reviews;
    return {
      status: "answered",
      protected: true,
      contexts: classicProtectionContexts(p.required_status_checks),
      approving_review_count: rpr
        ? (rpr.required_approving_review_count ?? 0)
        : 0,
      code_owner_reviews: Boolean(rpr?.require_code_owner_reviews),
    };
  }
  if (prot.http === 404 && /not protected/i.test(prot.stderr + prot.stdout)) {
    return {
      status: "answered",
      protected: false,
      contexts: [],
      approving_review_count: 0,
      code_owner_reviews: false,
    };
  }
  return unverifiable(failReason("gh", prot));
}

function rulesetsFromApi(rules) {
  const list = rules.ok ? json(rules.stdout) : null;
  if (!Array.isArray(list))
    return unverifiable(
      rules.ok ? "rulesets response is not a list" : failReason("gh", rules),
    );
  const checks = list
    .filter((r) => r.type === "required_status_checks")
    .flatMap((r) =>
      (r.parameters?.required_status_checks ?? []).map((c) => c.context),
    );
  const prs = list
    .filter((r) => r.type === "pull_request")
    .map((r) => r.parameters ?? {});
  return {
    status: "answered",
    contexts: [...new Set(checks)],
    approving_review_count: Math.max(
      0,
      ...prs.map((p) => p.required_approving_review_count ?? 0),
    ),
    code_owner_reviews: prs.some((p) => p.require_code_owner_review),
  };
}

function githubProtectionAnswer(branch, classic, rulesets, secret_scanning) {
  const answered = [classic, rulesets].filter((s) => s.status === "answered");
  if (!answered.length)
    return unverifiable(
      `branch protection: ${classic.reason}; rulesets: ${rulesets.reason}`,
      { default_branch: branch, classic, rulesets, secret_scanning },
    );
  const contexts = [...new Set(answered.flatMap((s) => s.contexts))];
  return {
    status: "answered",
    complete: classic.status === "answered" && rulesets.status === "answered",
    default_branch: branch,
    classic,
    rulesets,
    required_checks: {
      kind: "status-checks",
      ...compareJobs(contexts, prWorkflowJobs()),
    },
    reviews: {
      approving_review_count: Math.max(
        ...answered.map((s) => s.approving_review_count),
      ),
      code_owner_reviews: answered.some((s) => s.code_owner_reviews),
    },
    secret_scanning,
  };
}

function github({ host, owner, repo }) {
  if (!SAFE_NAME.test(owner) || !SAFE_NAME.test(repo))
    return unverifiable("owner or repo name has unexpected characters");
  const hostArgs = host === "github.com" ? [] : ["--hostname", host];
  if (!SAFE_NAME.test(host))
    return unverifiable("host name has unexpected characters");
  const api = (path) => run("gh", ["api", ...hostArgs, path]);
  const meta = api(`repos/${owner}/${repo}`);
  const info = meta.ok ? json(meta.stdout) : null;
  if (!info?.default_branch)
    return unverifiable(
      meta.ok
        ? "repo response has no default_branch"
        : firstReadReason("gh", host, meta),
    );
  const secret_scanning = secretScanningFromRepo(info);
  const branch = info.default_branch;
  if (!SAFE_BRANCH.test(branch))
    return unverifiable("default branch name has unexpected characters", {
      default_branch: branch,
      secret_scanning,
    });
  const b = encodeURIComponent(branch);
  const classic = classicProtectionFromApi(
    api(`repos/${owner}/${repo}/branches/${b}/protection`),
  );
  const rulesets = rulesetsFromApi(
    api(`repos/${owner}/${repo}/rules/branches/${b}`),
  );
  return githubProtectionAnswer(branch, classic, rulesets, secret_scanning);
}

// A GitLab project's `glab api` calls. A self-hosted instance takes
// --hostname: glab's --repo can't tell a host from a nested group. null when
// the path or host has unexpected characters.
function glabProject({ host, owner, repo }) {
  const path = `${owner}/${repo}`;
  if (
    !SAFE_PATH.test(path) ||
    path.split("/").some((s) => /^\.+$/.test(s)) ||
    !SAFE_NAME.test(host)
  )
    return null;
  const hostArgs = host === "gitlab.com" ? [] : ["--hostname", host];
  return {
    id: encodeURIComponent(path),
    hostArgs,
    args: (endpoint) => ["api", ...hostArgs, endpoint],
  };
}

function gitlab({ host, owner, repo }) {
  const g = glabProject({ host, owner, repo });
  if (!g) return unverifiable("project path has unexpected characters");
  const { id } = g;
  // No `glab auth status` pre-check (GITLAB_TOKEN can work without it); the first read decides.
  const api = (p) => run("glab", g.args(p));
  const proj = api(`projects/${id}`);
  const info = proj.ok ? json(proj.stdout) : null;
  if (!info?.default_branch)
    return unverifiable(
      proj.ok
        ? "project response has no default_branch"
        : firstReadReason("glab", host, proj),
    );
  const branch = info.default_branch;
  const prot = api(`projects/${id}/protected_branches`);
  const protList = prot.ok ? json(prot.stdout) : null;
  const rules = api(`projects/${id}/approval_rules`);
  const ruleList = rules.ok ? json(rules.stdout) : null;
  if (!Array.isArray(protList) || !Array.isArray(ruleList)) {
    return unverifiable(
      failReason("glab", !Array.isArray(protList) ? prot : rules),
      { default_branch: branch },
    );
  }
  const own = protList.find((p) => p.name === branch);
  return {
    status: "answered",
    complete: true,
    default_branch: branch,
    required_checks: {
      kind: "pipeline-must-succeed",
      pipeline_must_succeed: Boolean(
        info.only_allow_merge_if_pipeline_succeeds,
      ),
    },
    reviews: {
      approving_review_count: Math.max(
        0,
        info.approvals_before_merge ?? 0,
        ...ruleList
          .filter((r) => ["regular", "any_approver"].includes(r.rule_type))
          .filter(
            (r) =>
              !r.protected_branches?.length ||
              r.protected_branches.some((p) => p.name === branch),
          )
          .map((r) => r.approvals_required ?? 0),
      ),
      code_owner_reviews: Boolean(own?.code_owner_approval_required),
    },
  };
}

function azure({ host, owner, project, repo }) {
  if (![owner, project, repo].every((v) => v && SAFE_NAME.test(v)))
    return unverifiable(
      "organization, project or repo name has unexpected characters",
    );
  const org =
    host === "dev.azure.com"
      ? `https://dev.azure.com/${owner}`
      : `https://${owner}.visualstudio.com`;
  const base = ["--org", org, "--project", project, "--output", "json"];
  const show = run("az", ["repos", "show", "--repository", repo, ...base]);
  const info = show.ok ? json(show.stdout) : null;
  if (!info?.id)
    return unverifiable(
      show.missing ? "az is not installed" : failReason("az", show),
    );
  const branch = (info.defaultBranch ?? "refs/heads/main").replace(
    /^refs\/heads\//,
    "",
  );
  if (!SAFE_BRANCH.test(branch) || !/^[\w-]+$/.test(info.id))
    return unverifiable("repo id or default branch has unexpected characters");
  const pol = run("az", [
    "repos",
    "policy",
    "list",
    "--repository-id",
    info.id,
    "--branch",
    branch,
    ...base,
  ]);
  const list = pol.ok ? json(pol.stdout) : null;
  if (!Array.isArray(list))
    return unverifiable(failReason("az", pol), { default_branch: branch });
  const on = list.filter((p) => p.isEnabled !== false);
  const kind = (p) => p.type?.displayName ?? "";
  const builds = on.filter((p) => kind(p) === "Build");
  const reviewers = on.filter((p) => kind(p) === "Minimum number of reviewers");
  return {
    status: "answered",
    complete: true,
    default_branch: branch,
    required_checks: {
      kind: "build-validation",
      blocking: builds.filter((p) => p.isBlocking).length,
      optional: builds.filter((p) => !p.isBlocking).length,
    },
    reviews: {
      approving_review_count: Math.max(
        0,
        ...reviewers
          .filter((p) => p.isBlocking)
          .map((p) => p.settings?.minimumApproverCount ?? 0),
      ),
      code_owner_reviews: on.some(
        (p) => kind(p) === "Required reviewers" && p.isBlocking,
      ),
    },
  };
}

const ghRunList = ({ host, owner, repo }) => [
  "run",
  "list",
  "--limit",
  "100",
  "--status",
  "completed",
  "--json",
  "event,headBranch,headSha,conclusion,startedAt,updatedAt",
  "--repo",
  host === "github.com" ? `${owner}/${repo}` : `${host}/${owner}/${repo}`,
];

function ciRead(provider, { host, owner, project, repo }) {
  let cmd;
  let args;
  if (provider === "github") {
    if (![host, owner, repo].every((v) => SAFE_NAME.test(v)))
      return unverifiable("owner or repo name has unexpected characters");
    [cmd, args] = ["gh", ghRunList({ host, owner, repo })];
  } else if (provider === "gitlab") {
    const g = glabProject({ host, owner, repo });
    if (!g) return unverifiable("project path has unexpected characters");
    [cmd, args] = ["glab", g.args(`projects/${g.id}/pipelines?per_page=1`)];
  } else if (provider === "azure-devops") {
    if (![owner, project].every((v) => v && SAFE_NAME.test(v)))
      return unverifiable(
        "organization or project name has unexpected characters",
      );
    const org =
      host === "dev.azure.com"
        ? `https://dev.azure.com/${owner}`
        : `https://${owner}.visualstudio.com`;
    [cmd, args] = [
      "az",
      [
        "pipelines",
        "runs",
        "list",
        "--top",
        "1",
        "--org",
        org,
        "--project",
        project,
        "--output",
        "json",
      ],
    ];
  } else return unverifiable(`no CI reader for ${host}`);
  const command =
    cmd === "glab"
      ? `glab api ${args.at(-1)}`
      : `${cmd} ${args.slice(0, cmd === "gh" ? 6 : 4).join(" ")}`;
  const r = run(cmd, args);
  if (r.ok) {
    const list = json(r.stdout);
    return Array.isArray(list)
      ? {
          status: "answered",
          can_read: true,
          runs: Math.min(list.length, 1),
          command,
        }
      : unverifiable(`${cmd} output is not a list`, { command });
  }
  if (r.missing) return unverifiable(`${cmd} is not installed`, { command });
  // A 403 is the host refusing this identity. A 404 also comes from a renamed
  // repo, a fork's remote or an auditor who can't see the client's repo, and
  // anything else (not signed in, a timeout) says nothing about access.
  if (r.http === 403)
    return {
      status: "answered",
      can_read: false,
      command,
      reason: firstLine(r.stderr) || failReason(cmd, r),
    };
  return unverifiable(failReason(cmd, r), { command });
}

function pushAccess(provider, { host, owner, repo }) {
  if (provider === "github") {
    if (![host, owner, repo].every((v) => SAFE_NAME.test(v)))
      return unverifiable("owner or repo name has unexpected characters");
    const path = `repos/${owner}/${repo}`;
    const r = run("gh", [
      "api",
      ...(host === "github.com" ? [] : ["--hostname", host]),
      path,
    ]);
    const info = r.ok ? json(r.stdout) : null;
    if (typeof info?.permissions?.push !== "boolean")
      return unverifiable(
        r.ok
          ? "the repo response has no permissions (not signed in?)"
          : failReason("gh", r),
        { command: `gh api ${path}` },
      );
    return {
      status: "answered",
      can_push: info.permissions.push,
      command: `gh api ${path}`,
    };
  }
  if (provider === "gitlab") {
    const g = glabProject({ host, owner, repo });
    if (!g) return unverifiable("project path has unexpected characters");
    const api = `projects/${g.id}`;
    const r = run("glab", g.args(api));
    const p = r.ok ? json(r.stdout)?.permissions : null;
    if (!p)
      return unverifiable(
        r.ok
          ? "the project response has no permissions"
          : failReason("glab", r),
        { command: `glab api ${api}` },
      );
    // Developer (30) and above can push branches.
    const level = Math.max(
      p.project_access?.access_level ?? 0,
      p.group_access?.access_level ?? 0,
    );
    return {
      status: "answered",
      can_push: level >= 30,
      command: `glab api ${api}`,
    };
  }
  return unverifiable(`push access isn't read for ${host}`);
}

const COMMITS = 20;
function ciDurations({ host, owner, repo }, branch) {
  if (![host, owner, repo].every((v) => SAFE_NAME.test(v)))
    return unverifiable("owner or repo name has unexpected characters");
  const r = run("gh", ghRunList({ host, owner, repo }));
  const list = r.ok ? json(r.stdout) : null;
  if (!Array.isArray(list))
    return unverifiable(
      r.ok ? "gh run list output is not a list" : failReason("gh", r),
    );
  const ok = list.filter(
    (x) =>
      !["skipped", "cancelled"].includes(x.conclusion) &&
      Number.isFinite(Date.parse(x.startedAt)) &&
      Number.isFinite(Date.parse(x.updatedAt)),
  );
  const pr = ok.filter(
    (x) => x.event === "pull_request" || x.event === "merge_group",
  );
  const [picked, event] = pr.length
    ? [pr, "pull request"]
    : [
        ok.filter((x) => x.event === "push" && x.headBranch === branch),
        `${branch ?? "default-branch"} push`,
      ];
  const commits = new Map();
  for (const x of picked) {
    const took = (Date.parse(x.updatedAt) - Date.parse(x.startedAt)) / 60000;
    if (took >= 0)
      commits.set(x.headSha, Math.max(commits.get(x.headSha) ?? 0, took));
  }
  const m = [...commits.values()].slice(0, COMMITS).sort((a, b) => a - b);
  if (!m.length)
    return unverifiable("no completed pull-request or default-branch runs");
  const mid =
    m.length % 2
      ? m[(m.length - 1) / 2]
      : (m[m.length / 2 - 1] + m[m.length / 2]) / 2;
  const round = (n) => Math.round(n * 10) / 10;
  return {
    status: "answered",
    median_minutes: round(mid),
    max_minutes: round(m.at(-1)),
    commits: m.length,
    event,
  };
}

export const HOSTED_CHECK_APPS = [
  {
    name: "SonarQube/SonarCloud",
    kind: "code-health",
    apps: ["sonarqubecloud", "sonarcloud"],
    names: /^Sonar(?:Cloud|Qube)\b/i,
  },
  {
    name: "Codacy",
    kind: "code-health",
    apps: ["codacy-production"],
    names: /^Codacy\b/i,
  },
  {
    name: "Code Climate",
    kind: "code-health",
    apps: ["codeclimate"],
    names: /^codeclimate\b/i,
  },
  {
    name: "DeepSource",
    kind: "code-health",
    apps: ["deepsource-io"],
    names: /^DeepSource\b/i,
  },
  { name: "Qlty", kind: "code-health", apps: ["qltysh"], names: /^qlty\b/i },
  {
    name: "CodeRabbit",
    kind: "ai-review",
    apps: ["coderabbitai"],
    names: /^CodeRabbit\b/i,
  },
  {
    name: "Cursor Bugbot",
    kind: "ai-review",
    apps: ["cursor"],
    names: /^Cursor Bugbot\b/i,
  },
  {
    name: "Greptile",
    kind: "ai-review",
    apps: ["greptile-apps"],
    names: /^Greptile\b/i,
  },
  {
    name: "Snyk",
    kind: "security",
    apps: ["snyk-io"],
    names: /^(?:security\/)?snyk\b/i,
  },
  {
    name: "GitGuardian",
    kind: "security",
    apps: ["gitguardian"],
    names: /^GitGuardian\b/i,
  },
];

const hostedApp = (slug, label) =>
  HOSTED_CHECK_APPS.find(
    (a) =>
      (slug && a.apps.includes(slug)) ||
      (slug !== "github-actions" &&
        typeof label === "string" &&
        a.names.test(label)),
  );

const PULLS = 3;
const SHA = /^[0-9a-f]{40}$/;

function noteHostedApp(found, entry, label, on) {
  const f = found.get(entry.name) ?? {
    name: entry.name,
    kind: entry.kind,
    checks: new Set(),
    seen_on: new Set(),
  };
  f.checks.add(String(label ?? entry.name).slice(0, 80));
  f.seen_on.add(on);
  found.set(entry.name, f);
}

function hostedPullRefs(api, R, branch, failures) {
  const refs = [{ ref: encodeURIComponent(branch), on: "default branch" }];
  const pulls = api(
    `${R}/pulls?state=all&sort=updated&direction=desc&per_page=${PULLS}`,
  );
  const prList = pulls.ok ? json(pulls.stdout) : null;
  if (Array.isArray(prList)) {
    const shas = new Set(
      prList
        .map((p) => p?.head?.sha)
        .filter((s) => typeof s === "string" && SHA.test(s)),
    );
    for (const sha of [...shas].slice(0, PULLS))
      refs.push({ ref: sha, on: "pull request" });
  } else
    failures.push(
      pulls.ok
        ? "the pull request list is not a list"
        : failReason("gh", pulls),
    );
  return refs;
}

function scanHostedRef(api, R, { ref, on }, found, failures) {
  let read = 0;
  let seen = 0;
  const runs = api(`${R}/commits/${ref}/check-runs?per_page=100`);
  const runList = runs.ok ? json(runs.stdout)?.check_runs : null;
  if (Array.isArray(runList)) {
    read++;
    seen += runList.length;
    for (const c of runList) {
      const entry = hostedApp(c?.app?.slug, c?.name);
      if (entry) noteHostedApp(found, entry, c.name, on);
    }
  } else
    failures.push(
      runs.ok ? "the check-runs response has no list" : failReason("gh", runs),
    );
  const status = api(`${R}/commits/${ref}/status`);
  const statuses = status.ok ? json(status.stdout)?.statuses : null;
  if (Array.isArray(statuses)) {
    seen += statuses.length;
    for (const s of statuses) {
      const entry = hostedApp(null, s?.context);
      if (entry) noteHostedApp(found, entry, s.context, on);
    }
  } else
    failures.push(
      status.ok ? "the status response has no list" : failReason("gh", status),
    );
  return { read, seen };
}

function hostedChecksAnswer(found, read, seen, failures) {
  if (!read) return unverifiable(failures[0] ?? "no check runs were read");
  const apps = [...found.values()].map((f) => ({
    name: f.name,
    kind: f.kind,
    checks: [...f.checks].sort(),
    seen_on: [...f.seen_on],
  }));
  return {
    status: "answered",
    apps,
    commits_read: read,
    runs_seen: seen,
    ...(failures.length ? { partial: failures[0] } : {}),
  };
}

function hostedChecks({ host, owner, repo }, branch) {
  if (![host, owner, repo].every((v) => SAFE_NAME.test(v)))
    return unverifiable("owner or repo name has unexpected characters");
  if (!branch || !SAFE_BRANCH.test(branch))
    return unverifiable("the default branch wasn't read");
  const api = (path) =>
    run("gh", [
      "api",
      ...(host === "github.com" ? [] : ["--hostname", host]),
      path,
    ]);
  const R = `repos/${owner}/${repo}`;
  const failures = [];
  const refs = hostedPullRefs(api, R, branch, failures);
  const found = new Map();
  let read = 0;
  let seen = 0;
  for (const item of refs) {
    const part = scanHostedRef(api, R, item, found, failures);
    read += part.read;
    seen += part.seen;
  }
  return hostedChecksAnswer(found, read, seen, failures);
}

// GitHub Enterprise Cloud with data residency serves each enterprise from its
// own subdomain of ghe.com (`acme.ghe.com`). Only a real subdomain counts:
// `ghe.com` itself, `xghe.com` or `ghe.com.evil.example` don't. `gh` reads it
// with --hostname, like any other GitHub host.
const GHE_CLOUD = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+ghe\.com$/;
export const isGitHubHost = (host) =>
  host === "github.com" || /github/i.test(host) || GHE_CLOUD.test(host);

export const ONLINE_CLIS = {
  github: "gh",
  gitlab: "glab",
  "azure-devops": "az",
};
function providerOf(host) {
  if (isGitHubHost(host)) return "github";
  if (host === "gitlab.com" || /gitlab/i.test(host)) return "gitlab";
  if (host === "dev.azure.com" || host.endsWith(".visualstudio.com"))
    return "azure-devops";
  return null;
}

function onPath(cmd) {
  const exts =
    process.platform === "win32"
      ? ["", ...(process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";")]
      : [""];
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      try {
        const file = join(dir, cmd + ext);
        if (!statSync(file).isFile()) continue;
        if (process.platform !== "win32") accessSync(file, constants.X_OK);
        return true;
      } catch {
        /* not here */
      }
    }
  }
  return false;
}

export function detectOnline(identity, online) {
  const host = identity?.host ?? null;
  if (!online) {
    const name = host ? ONLINE_CLIS[providerOf(host)] : null;
    return {
      requested: false,
      cli: name ? { name, found: onPath(name) } : null,
    };
  }
  const base = { requested: true, host };
  if (!identity)
    return { ...base, provider: null, ...unverifiable("no origin remote") };
  const provider = providerOf(host);
  if (provider === "github") {
    const g = github(identity);
    return {
      ...base,
      provider: "github",
      ...g,
      ci_read: ciRead("github", identity),
      push_access: pushAccess("github", identity),
      ci_durations: ciDurations(identity, g.default_branch ?? null),
      hosted_checks: hostedChecks(identity, g.default_branch ?? null),
    };
  }
  if (provider === "gitlab")
    return {
      ...base,
      provider: "gitlab",
      ...gitlab(identity),
      ci_read: ciRead("gitlab", identity),
      push_access: pushAccess("gitlab", identity),
    };
  if (provider === "azure-devops")
    return {
      ...base,
      provider: "azure-devops",
      ...azure(identity),
      ci_read: ciRead("azure-devops", identity),
      push_access: pushAccess("azure-devops", identity),
    };
  return {
    ...base,
    provider: null,
    ...unverifiable(`no branch-protection reader for ${host}`),
  };
}
