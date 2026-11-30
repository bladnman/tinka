// While Tinka replaces itself, its server stops for a few seconds. Writes across
// the page and any same-origin Markdown/item iframes wait on one shared gate on
// window.top instead of failing, and retry once across a transient backend swap.
const fallbackState = {gate: null, release: null, inflight: 0, idleWaiters: new Set(), pageVersion: null};

function topScope() {
  if (typeof window === 'undefined') return null;
  try {
    if (window.top && window.top.location?.origin === window.location.origin) return window.top;
  } catch {}
  return window;
}

function gateState() {
  const scope = topScope();
  if (!scope) return fallbackState;
  return scope.__tinkaWriteGate ||= {gate: null, release: null, inflight: 0, idleWaiters: new Set(), pageVersion: null};
}

function notifyIdle(state) {
  if (state.inflight > 0) return;
  const waiters = [...state.idleWaiters];
  state.idleWaiters.clear();
  for (const resolve of waiters) resolve();
}

export function holdWrites() {
  const state = gateState();
  if (!state.gate) state.gate = new Promise(resolve => { state.release = resolve; });
}

export function releaseWrites() {
  const state = gateState();
  const open = state.release;
  state.gate = state.release = null;
  open?.();
}

export function writesHeld() {
  const scope = topScope();
  const state = gateState();
  return Boolean(state.gate || scope?.document?.body?.classList?.contains('tinka-updating'));
}

export function writesReady() {
  const scope = topScope();
  if (scope && scope !== window && typeof scope.__tinkaWritesReady === 'function') {
    return scope.__tinkaWritesReady();
  }
  return gateState().gate || Promise.resolve();
}

export function setPageVersion(version) {
  const scope = topScope();
  const state = gateState();
  state.pageVersion = version;
  if (scope) scope.__tinkaPageVersion = version;
}

export function getPageVersion() {
  const scope = topScope();
  return scope?.__tinkaPageVersion ?? gateState().pageVersion ?? null;
}

export function waitForWritesIdle(timeoutMs = 5000) {
  const state = gateState();
  if (state.inflight <= 0) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      state.idleWaiters.delete(done);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    state.idleWaiters.add(done);
  });
}

async function probeHealth() {
  const response = await fetch('/api/health', {cache: 'no-store', signal: AbortSignal.timeout(1500)});
  if (!response.ok) throw new Error(`Health unavailable (${response.status})`);
  return response.json();
}

export async function swapFetch(url, init = {}, {workspaceId} = {}) {
  const state = gateState();
  state.inflight++;
  try {
    await writesReady();
    const heldBefore = writesHeld();
    try {
      return await fetch(url, init);
    } catch (error) {
      if (init?.signal?.aborted || error?.name === 'AbortError') throw error;
      let shouldReplay = heldBefore || writesHeld();
      const knownVersion = getPageVersion();
      if (!shouldReplay) {
        try {
          const health = await probeHealth();
          if (workspaceId && health?.workspaceId && health.workspaceId !== workspaceId) throw error;
          if (knownVersion && health?.version && health.version !== knownVersion) shouldReplay = true;
        } catch {
          shouldReplay = true;
        }
      }
      if (!shouldReplay) throw error;
      const deadline = Date.now() + 8000;
      let healthy = null;
      while (Date.now() < deadline) {
        if (init?.signal?.aborted) throw error;
        try {
          healthy = await probeHealth();
          break;
        } catch {
          await new Promise(resolve => setTimeout(resolve, 150));
        }
      }
      if (!healthy) throw error;
      if (workspaceId && healthy.workspaceId && healthy.workspaceId !== workspaceId) throw error;
      if (writesHeld()) {
        await Promise.race([writesReady(), new Promise(resolve => setTimeout(resolve, 4000))]);
      }
      return await fetch(url, init);
    }
  } finally {
    state.inflight = Math.max(0, state.inflight - 1);
    notifyIdle(state);
  }
}

if (typeof window !== 'undefined') {
  gateState();
  window.__tinkaHoldWrites = holdWrites;
  window.__tinkaReleaseWrites = releaseWrites;
  window.__tinkaWritesReady = writesReady;
  window.__tinkaWritesHeld = writesHeld;
}
