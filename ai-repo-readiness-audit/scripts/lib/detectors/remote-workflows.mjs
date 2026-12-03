import { execFileSync } from "node:child_process";
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { isAbsolute, join, relative } from "node:path";

export const REMOTE_LIMITS = { files: 25, depth: 4, bytes: 256 * 1024 };
const TIMEOUT_MS = 20000;

// GitHub's own rules: a login is alphanumeric (`_` on managed accounts) with
// single dashes inside; a
// repo name is letters, digits, `.`, `_` and `-` (not all dots); a reusable
// workflow sits directly in `.github/workflows/`. A ref is a branch, tag or
// SHA with no `..`, no leading `-` (it would read as a CLI option), no `:`
// and no expression.
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9_]|-(?=[A-Za-z0-9_])){0,38}$/;
const REPO_RE = /^(?!\.+$)[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}$/;
const PATH_RE =
  /^\.github\/workflows\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,200}\.ya?ml$/;
const REF_RE =
  /^(?![-./])(?!.*\.\.)(?!.*\/\/)(?!.*[./]$)[A-Za-z0-9_./+-]{1,200}$/;
const HOST_RE = /^(?!-)[A-Za-z0-9.-]{1,253}$/;

const SHAPE_RE =
  /^([^/\s]+)\/([^/\s]+)\/(\.github\/workflows\/[^@\s]+)(?:@(\S*))?$/;

export function parseRemoteUses(value) {
  const m = String(value ?? "").match(SHAPE_RE);
  if (!m) return null;
  const [uses, owner, repo, path, ref] = m;
  const label = uses.slice(0, 200);
  if (ref == null || ref === "")
    return { uses: label, invalid: "it names no @ref" };
  if (uses.includes("${{"))
    return { uses: label, invalid: "it uses an expression" };
  if (
    !OWNER_RE.test(owner) ||
    !REPO_RE.test(repo) ||
    !PATH_RE.test(path) ||
    !REF_RE.test(ref)
  ) {
    return {
      uses: label,
      invalid: "its owner, repo, path or ref has unexpected characters",
    };
  }
  return {
    uses,
    owner,
    repo,
    path,
    ref,
    key: `${owner.toLowerCase()}/${repo.toLowerCase()}/${path}@${ref}`,
  };
}

export function sameRepoWorkflow(parent, localPath) {
  return parseRemoteUses(
    `${parent.owner}/${parent.repo}/${localPath.replace(/^\.\//, "")}@${parent.ref}`,
  );
}

const firstLine = (s) =>
  (
    String(s ?? "")
      .trim()
      .split("\n")[0] ?? ""
  ).slice(0, 160);
const tooBig = {
  ok: false,
  status: "limit",
  reason: `larger than ${REMOTE_LIMITS.bytes / 1024} KiB`,
};

function fromDir(root, r) {
  for (const base of [join(root, r.owner, r.repo), join(root, r.repo)]) {
    let real;
    try {
      real = realpathSync(join(base, r.path));
    } catch {
      continue;
    }
    const rel = relative(root, real);
    if (rel.split(/[\\/]/)[0] === ".." || isAbsolute(rel)) continue;
    // One open file, checked and read through its descriptor, so the file
    // that is checked is the file that is read. Non-blocking, so a FIFO
    // left in the folder can't hang the open.
    let fd;
    try {
      fd = openSync(real, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
      const st = fstatSync(fd);
      if (!st.isFile()) continue;
      if (st.size > REMOTE_LIMITS.bytes) return tooBig;
      return {
        ok: true,
        source: "dir",
        text: readFileSync(fd, "utf8").replace(/^\uFEFF/, ""),
      };
    } catch {
      continue;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
  return {
    ok: false,
    status: "unreachable",
    reason: "not in the --remote-workflows folder",
  };
}

function fromHost(host, r) {
  const args = [
    "api",
    ...(host === "github.com" ? [] : ["--hostname", host]),
    `repos/${r.owner}/${r.repo}/contents/${r.path}?ref=${encodeURIComponent(r.ref)}`,
  ];
  let stdout;
  try {
    stdout = execFileSync("gh", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: TIMEOUT_MS,
      maxBuffer: 4 * REMOTE_LIMITS.bytes,
    });
  } catch (err) {
    if (err.code === "ENOENT")
      return {
        ok: false,
        status: "unreachable",
        reason: "gh is not installed",
      };
    if (err.code === "ETIMEDOUT" || err.signal === "SIGTERM")
      return {
        ok: false,
        status: "unreachable",
        reason: `gh timed out after ${TIMEOUT_MS / 1000}s`,
      };
    if (err.code === "ENOBUFS") return tooBig;
    const stderr = String(err.stderr ?? "");
    const http = (stderr.match(/HTTP (\d{3})/) ?? [])[1];
    const why =
      http === "404"
        ? "HTTP 404: not found, or this identity can't read it"
        : firstLine(stderr) || "gh failed";
    return { ok: false, status: "unreachable", reason: why };
  }
  let body;
  try {
    body = JSON.parse(stdout);
  } catch {
    return {
      ok: false,
      status: "unreachable",
      reason: "gh output is not JSON",
    };
  }
  if (body?.type !== "file")
    return {
      ok: false,
      status: "unreachable",
      reason: "the path is not a file",
    };
  if ((body.size ?? 0) > REMOTE_LIMITS.bytes) return tooBig;
  if (body.encoding !== "base64" || typeof body.content !== "string")
    return {
      ok: false,
      status: "unreachable",
      reason: "the response has no file content",
    };
  return {
    ok: true,
    source: "online",
    text: Buffer.from(body.content, "base64")
      .toString("utf8")
      .replace(/^\uFEFF/, ""),
  };
}

export function remoteWorkflowReader({
  dir = null,
  online = false,
  host = "github.com",
} = {}) {
  const sources = [];
  let root = null;
  let dirProblem = null;
  if (dir) {
    sources.push("dir");
    try {
      root = realpathSync(dir);
      if (!statSync(root).isDirectory()) {
        root = null;
        dirProblem = "the --remote-workflows path is not a folder";
      }
    } catch {
      dirProblem = "the --remote-workflows folder doesn't exist";
    }
  }
  const ghHost = HOST_RE.test(host ?? "") ? host.toLowerCase() : null;
  if (online) sources.push("online");
  if (!sources.length) return null;
  const fetch = (r) => {
    const reasons = [];
    if (dir) {
      const got = root
        ? fromDir(root, r)
        : { ok: false, status: "unreachable", reason: dirProblem };
      if (got.ok || got.status === "limit") return got;
      reasons.push(got.reason);
    }
    if (online) {
      const got = ghHost
        ? fromHost(ghHost, r)
        : {
            ok: false,
            status: "unreachable",
            reason: "host name has unexpected characters",
          };
      if (got.ok) return got;
      return { ...got, reason: [...reasons, got.reason].join("; ") };
    }
    return { ok: false, status: "unreachable", reason: reasons.join("; ") };
  };
  return { sources, fetch };
}
