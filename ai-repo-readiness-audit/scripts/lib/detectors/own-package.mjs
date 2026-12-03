import { readSafe } from "./utils.mjs";
import { outsideCodeBlocks } from "./markdown.mjs";

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function ownNames(identity) {
  const out = { repos: [], npm: null, pypi: null, go: null };
  if (identity?.owner && identity?.repo)
    out.repos.push(`${identity.owner}/${identity.repo}`);
  try {
    out.npm = JSON.parse(readSafe("package.json") ?? "null")?.name ?? null;
  } catch {
    /* not JSON */
  }
  const py = (readSafe("pyproject.toml") ?? "").match(
    /^\[(?:project|tool\.poetry)\][^[]*?^name\s*=\s*["']([^"']+)["']/ms,
  );
  out.pypi = py?.[1] ?? null;
  out.go = (readSafe("go.mod") ?? "").match(/^module\s+(\S+)/m)?.[1] ?? null;
  return out;
}

export function ownInstallRe(identity) {
  const n = ownNames(identity);
  const alts = [];
  for (const r of n.repos) {
    alts.push(
      String.raw`\b(?:npx\s+(?:-y\s+)?)?skills\s+add\s+(?:\S*[/:])?${esc(r)}(?:\.git)?(?![\w.-])`,
    );
    alts.push(String.raw`\bgh\s+extension\s+install\s+${esc(r)}(?![\w.-])`);
  }
  if (n.npm)
    alts.push(
      String.raw`\b(?:npm\s+(?:install|i)|pnpm\s+add|yarn\s+(?:global\s+)?add|bun\s+add)\s+(?:-\S+\s+)*${esc(n.npm)}(?:@\S*)?(?![\w./-])|\bnpx\s+(?:-y\s+)?${esc(n.npm)}(?:@\S*)?(?![\w./-])`,
    );
  if (n.pypi)
    alts.push(
      String.raw`\b(?:pip3?|pipx|uv\s+(?:tool|pip))\s+install\s+(?:-\S+\s+)*${esc(n.pypi)}(?![\w.-])`,
    );
  if (n.go) alts.push(String.raw`\bgo\s+install\s+${esc(n.go)}(?:/\S*)?@`);
  return alts.length ? new RegExp(alts.join("|"), "i") : null;
}

export function consumerLines(text, re) {
  const out = new Set();
  if (!re) return out;
  const lines = text.split(/\r?\n/);
  const level = outsideCodeBlocks(text).map(
    (l) => l.match(/^\s{0,3}(#{1,6})\s/)?.[1].length ?? 0,
  );
  let start = 0;
  const close = (end) => {
    if (lines.slice(start, end).some((l) => re.test(l)))
      for (let i = start; i < end; i++) out.add(i);
  };
  level.forEach((lv, i) => {
    if (!lv || i === 0) return;
    close(i);
    start = i;
  });
  close(lines.length);
  return out;
}
