/**
 * Localhost report server: serves the HTML audit report and accepts skip
 * write-backs to the sibling JSON. Bound to 127.0.0.1 only.
 */

import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { dirname, basename, join, resolve } from "node:path";
import { buildHtml } from "./render-html.mjs";
import { applySkip, clearSkip } from "./audit-skips.mjs";
import { saveSkip, CONFIG_FILE } from "./config.mjs";

export const DEFAULT_PORT = 8765;

export function resolveRepoRoot(jsonPath) {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  try {
    const top = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: dirname(resolve(jsonPath)),
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return top || null;
  } catch {
    return null;
  }
}

export function htmlPathFor(jsonPath) {
  return join(
    dirname(jsonPath),
    basename(jsonPath).replace(/\.json$/i, "") + ".html",
  );
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJsonAtomic(path, data) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  renameSync(tmp, path);
}

function writeHtml(jsonPath, findings) {
  const html = buildHtml(findings);
  const out = htmlPathFor(jsonPath);
  writeFileSync(out, html, "utf8");
  return out;
}

function sendJson(res, status, body) {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(raw),
    "Cache-Control": "no-store",
  });
  res.end(raw);
}

function sendHtml(res, html) {
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(html),
    "Cache-Control": "no-store",
  });
  res.end(html);
}

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 64 * 1024) {
        // Plain object (not Error) so the HTTP response never carries exception text.
        reject({ status: 413, error: "Body too large" });
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolveBody(Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => reject({ status: 500, error: "Server error" }));
  });
}

function configPersistOk(configSave) {
  return (
    configSave &&
    (configSave.status === "saved" || configSave.status === "unchanged")
  );
}

// Durable skips live in the audited repo's `.ai-readiness.jsonc`. reason null clears.
function persistConfigSkip(findings, id, reason, jsonPath) {
  const root = resolveRepoRoot(jsonPath);
  if (!root) {
    return {
      status: "skipped",
      path: null,
      error: "Could not resolve repo root; config skip not written",
    };
  }
  const configArg =
    findings.config && typeof findings.config.path === "string"
      ? findings.config.path
      : null;
  try {
    return saveSkip(root, configArg, id, reason);
  } catch {
    // Do not put Error.message in the HTTP body (CodeQL stack-trace exposure).
    return {
      status: "error",
      path: configArg || CONFIG_FILE,
      error: "Could not update config skip",
    };
  }
}

/**
 * @param {{ jsonPath: string, port?: number }} opts
 * @returns {Promise<{ server: import("node:http").Server, port: number, url: string }>}
 */
export function startReportServer({ jsonPath, port = DEFAULT_PORT }) {
  if (!existsSync(jsonPath)) {
    return Promise.reject(new Error(`Cannot read ${jsonPath}`));
  }

  const handler = async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const { pathname } = url;
      const method = req.method || "GET";

      if (method === "GET" && pathname === "/api/capabilities") {
        sendJson(res, 200, { skips: true });
        return;
      }

      if (
        method === "GET" &&
        (pathname === "/" || pathname === "/index.html")
      ) {
        const findings = readJson(jsonPath);
        sendHtml(res, buildHtml(findings));
        return;
      }

      if (method === "POST" && pathname === "/api/skips") {
        const raw = await readBody(req);
        let body;
        try {
          body = JSON.parse(raw || "{}");
        } catch {
          sendJson(res, 400, { error: "Invalid JSON body" });
          return;
        }
        const findings = readJson(jsonPath);
        const result = applySkip(findings, body.id, body.reason);
        if (!result.ok) {
          sendJson(res, result.status, { error: result.error });
          return;
        }
        const id = String(body.id).trim();
        const configSave = persistConfigSkip(
          findings,
          id,
          result.reason,
          jsonPath,
        );
        if (!configPersistOk(configSave)) {
          sendJson(res, 500, {
            error:
              configSave.error ||
              `Could not persist skip to config (${configSave.status})`,
            config: configSave,
          });
          return;
        }
        writeJsonAtomic(jsonPath, findings);
        writeHtml(jsonPath, findings);
        const check = (findings.checks ?? findings.findings ?? []).find(
          (c) => c && c.id === id,
        );
        sendJson(res, 200, {
          ok: true,
          id,
          reason: result.reason,
          number: check?.number ?? null,
          config: configSave,
        });
        return;
      }

      const clearMatch = pathname.match(/^\/api\/skips\/([^/]+)$/);
      if (method === "DELETE" && clearMatch) {
        const id = decodeURIComponent(clearMatch[1]);
        const findings = readJson(jsonPath);
        const result = clearSkip(findings, id);
        if (!result.ok) {
          sendJson(res, result.status, { error: result.error });
          return;
        }
        const configSave = persistConfigSkip(findings, id, null, jsonPath);
        if (!configPersistOk(configSave)) {
          sendJson(res, 500, {
            error:
              configSave.error ||
              `Could not clear skip in config (${configSave.status})`,
            config: configSave,
          });
          return;
        }
        writeJsonAtomic(jsonPath, findings);
        writeHtml(jsonPath, findings);
        const check = (findings.checks ?? findings.findings ?? []).find(
          (c) => c && c.id === id,
        );
        sendJson(res, 200, {
          ok: true,
          id,
          number: check?.number ?? null,
          config: configSave,
        });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (e) {
      const status =
        e && typeof e.status === "number" && e.status >= 400 ? e.status : 500;
      const error =
        e && typeof e.error === "string" && e.error ? e.error : "Server error";
      sendJson(res, status, { error });
    }
  };

  return new Promise((resolveListen, reject) => {
    const server = createServer((req, res) => {
      handler(req, res);
    });
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      const bound = typeof addr === "object" && addr ? addr.port : port;
      resolveListen({
        server,
        port: bound,
        url: `http://127.0.0.1:${bound}/`,
      });
    });
  });
}

/**
 * Try DEFAULT_PORT then the next few ports if busy.
 * @param {{ jsonPath: string, port?: number, tries?: number }} opts
 */
export async function startReportServerAvailable(opts) {
  const base = opts.port ?? DEFAULT_PORT;
  const tries = opts.tries ?? 10;
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      return await startReportServer({ ...opts, port: base + i });
    } catch (e) {
      lastErr = e;
      if (e && (e.code === "EADDRINUSE" || e.code === "EACCES")) continue;
      throw e;
    }
  }
  throw lastErr ?? new Error(`No free port near ${base}`);
}
