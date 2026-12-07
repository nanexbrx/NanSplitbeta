export interface PerfEventRecord {
  name: string;
  ts: number;
  durationMs?: number;
  detail?: Record<string, unknown>;
}

export interface NanSplitPerfSnapshot {
  startedAt: number;
  elapsedMs: number;
  renderCounts: Record<string, number>;
  counters: Record<string, number>;
  timingsMs: Record<string, { count: number; totalMs: number; maxMs: number; lastMs: number }>;
  longTasks: Array<{ startTime: number; duration: number; name: string }>;
  longTaskCount: number;
  longTaskTotalMs: number;
  startNewMetrics: {
    tapCount: number;
    lastTapAt: number | null;
    lastHandlerSyncMs: number | null;
    lastTapToSetupMountMs: number | null;
    lastTapToSetupInteractiveMs: number | null;
    duplicateTapBlockedCount: number;
  };
  activeListeners: {
    firestoreSnapshots: number;
    rtdbListeners: number;
    authListeners: number;
    scheduledReceiptTimers: number;
  };
  memory: {
    usedJSHeapSizeMB: number | null;
    totalJSHeapSizeMB: number | null;
  };
  events: PerfEventRecord[];
}

interface InternalPerfState {
  startedAt: number;
  renderCounts: Record<string, number>;
  counters: Record<string, number>;
  timingsMs: Record<string, { count: number; totalMs: number; maxMs: number; lastMs: number }>;
  longTasks: Array<{ startTime: number; duration: number; name: string }>;
  longTaskCount: number;
  longTaskTotalMs: number;
  startNewMetrics: {
    tapCount: number;
    lastTapAt: number | null;
    lastHandlerSyncMs: number | null;
    lastTapToSetupMountMs: number | null;
    lastTapToSetupInteractiveMs: number | null;
    duplicateTapBlockedCount: number;
  };
  activeListeners: {
    firestoreSnapshots: number;
    rtdbListeners: number;
    authListeners: number;
    scheduledReceiptTimers: number;
  };
  events: PerfEventRecord[];
  observerInitialized: boolean;
}

const MAX_EVENTS = 120;
const MAX_LONGTASKS = 80;

function getNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

const state: InternalPerfState = {
  startedAt: getNow(),
  renderCounts: {},
  counters: {},
  timingsMs: {},
  longTasks: [],
  longTaskCount: 0,
  longTaskTotalMs: 0,
  startNewMetrics: {
    tapCount: 0,
    lastTapAt: null,
    lastHandlerSyncMs: null,
    lastTapToSetupMountMs: null,
    lastTapToSetupInteractiveMs: null,
    duplicateTapBlockedCount: 0,
  },
  activeListeners: {
    firestoreSnapshots: 0,
    rtdbListeners: 0,
    authListeners: 0,
    scheduledReceiptTimers: 0,
  },
  events: [],
  observerInitialized: false,
};

function ensureLongTaskObserver(): void {
  if (state.observerInitialized) return;
  state.observerInitialized = true;
  if (typeof PerformanceObserver === 'undefined') return;
  try {
    const supported = (PerformanceObserver as any).supportedEntryTypes;
    if (Array.isArray(supported) && !supported.includes('longtask')) {
      return;
    }
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        state.longTaskCount += 1;
        state.longTaskTotalMs += entry.duration;
        state.longTasks.push({
          startTime: Math.round(entry.startTime * 10) / 10,
          duration: Math.round(entry.duration * 10) / 10,
          name: entry.name || 'self',
        });
        if (state.longTasks.length > MAX_LONGTASKS) {
          state.longTasks.shift();
        }
      }
    });
    observer.observe({ entryTypes: ['longtask'] });
  } catch {
    // PerformanceObserver('longtask') not supported on all WebKit versions; safe no-op
  }
}

export const PerfProfiler = {
  init(): void {
    ensureLongTaskObserver();
  },

  recordRender(componentName: string): void {
    state.renderCounts[componentName] = (state.renderCounts[componentName] || 0) + 1;
  },

  incrementCounter(name: string, delta = 1): void {
    state.counters[name] = (state.counters[name] || 0) + delta;
  },

  recordTiming(name: string, durationMs: number, detail?: Record<string, unknown>): void {
    const safeDuration = Math.max(0, Math.round(durationMs * 100) / 100);
    const existing = state.timingsMs[name] || { count: 0, totalMs: 0, maxMs: 0, lastMs: 0 };
    existing.count += 1;
    existing.totalMs = Math.round((existing.totalMs + safeDuration) * 100) / 100;
    existing.maxMs = Math.max(existing.maxMs, safeDuration);
    existing.lastMs = safeDuration;
    state.timingsMs[name] = existing;
    if (detail || safeDuration >= 8) {
      this.pushEvent(name, safeDuration, detail);
    }
  },

  pushEvent(name: string, durationMs?: number, detail?: Record<string, unknown>): void {
    state.events.push({
      name,
      ts: Math.round(getNow() * 100) / 100,
      ...(durationMs !== undefined ? { durationMs: Math.round(durationMs * 100) / 100 } : {}),
      ...(detail ? { detail } : {}),
    });
    if (state.events.length > MAX_EVENTS) {
      state.events.shift();
    }
  },

  markStartNewTap(): number {
    ensureLongTaskObserver();
    const now = getNow();
    state.startNewMetrics.tapCount += 1;
    state.startNewMetrics.lastTapAt = now;
    state.startNewMetrics.lastTapToSetupMountMs = null;
    state.startNewMetrics.lastTapToSetupInteractiveMs = null;
    this.pushEvent('start_new_tap', undefined, { tapCount: state.startNewMetrics.tapCount });
    return now;
  },

  markStartNewDuplicateBlocked(): void {
    state.startNewMetrics.duplicateTapBlockedCount += 1;
    this.incrementCounter('startNewDuplicateBlocked');
  },

  markStartNewHandlerDone(startTs: number): void {
    const dur = Math.max(0, getNow() - startTs);
    state.startNewMetrics.lastHandlerSyncMs = Math.round(dur * 100) / 100;
    this.recordTiming('start_new_handler_sync', dur);
  },

  markSetupMounted(): void {
    const now = getNow();
    if (state.startNewMetrics.lastTapAt !== null && state.startNewMetrics.lastTapToSetupMountMs === null) {
      const dur = Math.max(0, now - state.startNewMetrics.lastTapAt);
      state.startNewMetrics.lastTapToSetupMountMs = Math.round(dur * 100) / 100;
      this.recordTiming('start_new_to_setup_mount', dur);
    }
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (state.startNewMetrics.lastTapAt !== null && state.startNewMetrics.lastTapToSetupInteractiveMs === null) {
          const readyDur = Math.max(0, getNow() - state.startNewMetrics.lastTapAt);
          state.startNewMetrics.lastTapToSetupInteractiveMs = Math.round(readyDur * 100) / 100;
          this.recordTiming('start_new_to_setup_interactive', readyDur);
        }
      });
    }
  },

  adjustListener(kind: keyof InternalPerfState['activeListeners'], delta: number): void {
    state.activeListeners[kind] = Math.max(0, state.activeListeners[kind] + delta);
  },

  setListenerCount(kind: keyof InternalPerfState['activeListeners'], count: number): void {
    state.activeListeners[kind] = Math.max(0, count);
  },

  getSnapshot(): NanSplitPerfSnapshot {
    const perfAny = typeof performance !== 'undefined' ? (performance as any) : null;
    const mem = perfAny && perfAny.memory ? perfAny.memory : null;
    return {
      startedAt: state.startedAt,
      elapsedMs: Math.round((getNow() - state.startedAt) * 100) / 100,
      renderCounts: { ...state.renderCounts },
      counters: { ...state.counters },
      timingsMs: JSON.parse(JSON.stringify(state.timingsMs)),
      longTasks: [...state.longTasks],
      longTaskCount: state.longTaskCount,
      longTaskTotalMs: Math.round(state.longTaskTotalMs * 100) / 100,
      startNewMetrics: { ...state.startNewMetrics },
      activeListeners: { ...state.activeListeners },
      memory: {
        usedJSHeapSizeMB: mem ? Math.round((mem.usedJSHeapSize / (1024 * 1024)) * 100) / 100 : null,
        totalJSHeapSizeMB: mem ? Math.round((mem.totalJSHeapSize / (1024 * 1024)) * 100) / 100 : null,
      },
      events: [...state.events],
    };
  },

  reset(): void {
    state.startedAt = getNow();
    state.renderCounts = {};
    state.counters = {};
    state.timingsMs = {};
    state.longTasks = [];
    state.longTaskCount = 0;
    state.longTaskTotalMs = 0;
    state.events = [];
    state.startNewMetrics = {
      tapCount: 0,
      lastTapAt: null,
      lastHandlerSyncMs: null,
      lastTapToSetupMountMs: null,
      lastTapToSetupInteractiveMs: null,
      duplicateTapBlockedCount: 0,
    };
  },
};

if (typeof window !== 'undefined') {
  ensureLongTaskObserver();
  (window as any).__NANSPLIT_PERF__ = PerfProfiler;
}
