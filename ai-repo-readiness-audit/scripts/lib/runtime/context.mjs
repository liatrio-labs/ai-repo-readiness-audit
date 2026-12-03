import { realpathSync } from "node:fs";

export function createRunContext() {
  return {
    trackedCache: undefined,
    ignoredTracked: new Set(),
    realRoot: new Map(),
    pkgJsonCache: undefined,
    taskIndex: new Map(),
    fanout: null,
    ciTrackedSet: undefined,
    ciText: new Map(),
    ciIncluded: new Map(),
    ciRemote: new Map(),
    remote: { reader: null, refs: new Map(), fetched: 0, texts: new Map() },
    invTrackedSet: undefined,
    invScan: undefined,
    invRootNames: undefined,
    taskRunners: undefined,
    projects: undefined,
    engineRel: new Map(),
    engineCopies: undefined,
    linguist: undefined,
    byLinguist: undefined,
    agentsTrackedSet: undefined,
    tightLoopStats: undefined,
    wfEngineFiles: undefined,
    wfClean: undefined,
    wfSegMemo: new Map(),
    wfGenerated: undefined,
    hlSnippets: new Map(),
    hlSetupHits: undefined,
    hlEnvHits: undefined,
    hlJobs: new Map(),
    onlineRuns: new Map(),
  };
}

const stack = [];
const implicitByDir = new Map();

function implicitKey() {
  const cwd = process.cwd();
  try {
    return realpathSync(cwd);
  } catch {
    return cwd;
  }
}

export function currentContext() {
  if (stack.length) return stack[stack.length - 1];
  const key = implicitKey();
  let ctx = implicitByDir.get(key);
  if (!ctx) implicitByDir.set(key, (ctx = createRunContext()));
  return ctx;
}

export function runWithContext(ctx, fn) {
  stack.push(ctx);
  try {
    return fn();
  } finally {
    stack.pop();
  }
}
