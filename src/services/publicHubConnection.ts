import type { PublicPaymentHubSummary } from '../types';

export type PublicHubLifecycleStatus =
  | 'loading'
  | 'active'
  | 'invalid'
  | 'unavailable'
  | 'error';

export type PublicHubConnectionState = 'connecting' | 'live' | 'reconnecting';

export type PublicHubServerCheckResult =
  | { kind: 'active'; hub: PublicPaymentHubSummary }
  | { kind: 'unavailable'; reason: 'inactive' | 'missing' | 'inactive_or_missing' }
  | { kind: 'invalid' }
  | { kind: 'network'; errorCode?: string };

export interface PublicHubSubscriptionState {
  status: PublicHubLifecycleStatus;
  connectionState: PublicHubConnectionState;
  hub: PublicPaymentHubSummary | null;
  lastSyncedAt: number | null;
  retryCount: number;
  errorReason: string | null;
}

export interface SnapshotEventPayload {
  exists: boolean;
  fromCache: boolean;
  hasPendingWrites: boolean;
  data: PublicPaymentHubSummary | null;
}

export interface PublicHubConnectionDeps {
  attachSnapshot: (
    shareToken: string,
    onSnap: (event: SnapshotEventPayload) => void,
    onError: (err: { code?: string; message?: string }) => void
  ) => () => void;
  verifyHubFromServer: (shareToken: string) => Promise<PublicHubServerCheckResult>;
  refreshAuthIfPresent: () => Promise<void>;
  isNavigatorOnline?: () => boolean;
  isDocumentHidden?: () => boolean;
  now?: () => number;
  random?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
  setIntervalFn?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (id: ReturnType<typeof setInterval>) => void;
  addEventListenerFn?: (
    target: 'window' | 'document',
    eventName: string,
    handler: (event?: any) => void
  ) => () => void;
  baseRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  sleepJumpThresholdMs?: number;
  staleHeartbeatMs?: number;
  watchdogIntervalMs?: number;
  reattachOnWakeHiddenMs?: number;
}

export interface ResilientPublicHubHandle {
  unsubscribe: () => void;
  retryNow: () => void;
}

export function isValidShareTokenFormat(shareToken: string): boolean {
  return Boolean(shareToken && /^[A-Za-z0-9_-]{32,64}$/.test(shareToken));
}

export function computeReconnectBackoffMs(
  attempt: number,
  baseMs = 1000,
  maxMs = 30000,
  randomVal = Math.random()
): number {
  const safeBase = Math.max(50, baseMs);
  const safeMax = Math.max(safeBase, maxMs);
  const exp = Math.min(safeMax, safeBase * Math.pow(2, Math.max(0, attempt)));
  const clampedRand = Math.min(1, Math.max(0, Number.isFinite(randomVal) ? randomVal : 0.5));
  const jitterFactor = 0.8 + clampedRand * 0.4; // [0.8, 1.2]
  return Math.max(50, Math.min(safeMax, Math.round(exp * jitterFactor)));
}

export function defaultAddEventListener(
  target: 'window' | 'document',
  eventName: string,
  handler: (event?: any) => void
): () => void {
  const obj =
    target === 'window'
      ? typeof window !== 'undefined'
        ? window
        : null
      : typeof document !== 'undefined'
        ? document
        : null;
  if (!obj || typeof obj.addEventListener !== 'function') {
    return () => {};
  }
  obj.addEventListener(eventName, handler);
  return () => {
    try {
      obj.removeEventListener(eventName, handler);
    } catch {}
  };
}

export function createResilientPublicHubSubscription(
  shareToken: string,
  onStateChange: (state: PublicHubSubscriptionState) => void,
  deps: PublicHubConnectionDeps
): ResilientPublicHubHandle {
  if (!isValidShareTokenFormat(shareToken)) {
    onStateChange({
      status: 'invalid',
      connectionState: 'live',
      hub: null,
      lastSyncedAt: null,
      retryCount: 0,
      errorReason: 'invalid_token',
    });
    return {
      unsubscribe: () => {},
      retryNow: () => {},
    };
  }

  const now = deps.now || (() => Date.now());
  const random = deps.random || (() => Math.random());
  const isOnline =
    deps.isNavigatorOnline ||
    (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  const isHidden =
    deps.isDocumentHidden ||
    (() => (typeof document === 'undefined' ? false : document.visibilityState === 'hidden'));
  const setTimeoutFn = deps.setTimeoutFn || ((fn, ms) => setTimeout(fn, ms));
  const clearTimeoutFn = deps.clearTimeoutFn || ((id) => clearTimeout(id));
  const setIntervalFn = deps.setIntervalFn || ((fn, ms) => setInterval(fn, ms));
  const clearIntervalFn = deps.clearIntervalFn || ((id) => clearInterval(id));
  const addEventListenerFn = deps.addEventListenerFn || defaultAddEventListener;

  const baseRetryDelayMs = deps.baseRetryDelayMs ?? 1000;
  const maxRetryDelayMs = deps.maxRetryDelayMs ?? 30000;
  const sleepJumpThresholdMs = deps.sleepJumpThresholdMs ?? 120000;
  const staleHeartbeatMs = deps.staleHeartbeatMs ?? 300000;
  const watchdogIntervalMs = deps.watchdogIntervalMs ?? 60000;
  const reattachOnWakeHiddenMs = deps.reattachOnWakeHiddenMs ?? 60000;

  let destroyed = false;
  let terminalUnavailable = false;
  let lastValidHub: PublicPaymentHubSummary | null = null;
  let lastServerAckAt = 0;
  let currentStatus: PublicHubLifecycleStatus = 'loading';
  let currentConnectionState: PublicHubConnectionState = 'connecting';
  let retryCount = 0;
  let errorReason: string | null = null;

  let unsubscribeSnap: (() => void) | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let watchdogTimer: ReturnType<typeof setInterval> | null = null;
  let hiddenAt: number | null = isHidden() ? now() : null;
  let lastWatchdogTickAt = now();
  let lastAuthRefreshAt = now();

  let inFlightVerify: Promise<void> | null = null;
  let pendingReverify = false;
  let pendingReattach = false;
  let pendingReverifyReason = '';

  const eventUnsubs: Array<() => void> = [];

  const emit = () => {
    if (destroyed) return;
    onStateChange({
      status: currentStatus,
      connectionState: currentConnectionState,
      hub: lastValidHub,
      lastSyncedAt: lastServerAckAt || null,
      retryCount,
      errorReason,
    });
  };

  const detachSnapshot = () => {
    if (unsubscribeSnap) {
      try {
        unsubscribeSnap();
      } catch {}
      unsubscribeSnap = null;
    }
  };

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      clearTimeoutFn(retryTimer);
      retryTimer = null;
    }
  };

  const scheduleBackoffRetry = () => {
    if (destroyed || terminalUnavailable || retryTimer !== null) return;
    const delayMs = computeReconnectBackoffMs(
      retryCount,
      baseRetryDelayMs,
      maxRetryDelayMs,
      random()
    );
    retryCount += 1;
    retryTimer = setTimeoutFn(() => {
      retryTimer = null;
      if (destroyed || terminalUnavailable) return;
      void triggerServerVerify('backoff_retry', true);
    }, delayMs);
  };

  const handleSnap = (snap: SnapshotEventPayload) => {
    if (destroyed || terminalUnavailable) return;

    if (!snap.exists || !snap.data) {
      if (snap.fromCache) {
        if (lastValidHub) {
          currentStatus = 'active';
          currentConnectionState = isOnline() ? 'connecting' : 'reconnecting';
          emit();
        }
        void triggerServerVerify('cache_missing', false);
        return;
      }
      // Server snapshot reported missing: verify authoritatively before declaring unavailable
      void triggerServerVerify('server_snapshot_missing', false);
      return;
    }

    if (!snap.data.isActive) {
      if (snap.fromCache) {
        void triggerServerVerify('cache_inactive', false);
        return;
      }
      lastValidHub = null;
      terminalUnavailable = true;
      clearRetryTimer();
      detachSnapshot();
      currentStatus = 'unavailable';
      currentConnectionState = 'live';
      errorReason = 'inactive';
      emit();
      return;
    }

    // Active hub snapshot received
    clearRetryTimer();
    retryCount = 0;
    lastValidHub = snap.data;
    currentStatus = 'active';
    if (!snap.fromCache) {
      lastServerAckAt = now();
      currentConnectionState = 'live';
      errorReason = null;
    } else if (!isOnline()) {
      currentConnectionState = 'reconnecting';
    } else if (lastServerAckAt === 0) {
      currentConnectionState = 'connecting';
    }
    emit();
  };

  const handleSnapError = (err: { code?: string; message?: string }) => {
    if (destroyed || terminalUnavailable) return;
    // Firestore onSnapshot stops permanently once error callback fires
    detachSnapshot();

    const code = String(err?.code || 'network').trim() || 'network';
    errorReason = code;

    if (lastValidHub) {
      currentStatus = 'active';
      currentConnectionState = 'reconnecting';
      emit();
    } else if (currentStatus === 'error') {
      currentConnectionState = 'reconnecting';
      emit();
    }

    void triggerServerVerify(`snapshot_error:${code}`, true);
  };

  const ensureSnapshotAttached = (forceReattach = false) => {
    if (destroyed || terminalUnavailable) return;
    if (unsubscribeSnap && !forceReattach) return;
    if (forceReattach) {
      detachSnapshot();
    }
    try {
      const unsub = deps.attachSnapshot(shareToken, handleSnap, handleSnapError);
      if (destroyed || terminalUnavailable) {
        try {
          unsub();
        } catch {}
        return;
      }
      unsubscribeSnap = unsub;
    } catch (attachErr: any) {
      handleSnapError({ code: attachErr?.code || 'unknown', message: attachErr?.message });
    }
  };

  const triggerServerVerify = (reason: string, reattachOnSuccess: boolean): Promise<void> => {
    if (destroyed || terminalUnavailable) return Promise.resolve();
    if (inFlightVerify) {
      pendingReverify = true;
      pendingReverifyReason = reason;
      if (reattachOnSuccess) {
        pendingReattach = true;
      }
      return inFlightVerify;
    }

    const run = async () => {
      if (destroyed || terminalUnavailable) return;

      const isProactiveWatchdogRefreshDue =
        reason.includes('watchdog') && now() - lastAuthRefreshAt >= 40 * 60 * 1000;
      const shouldRefreshAuth =
        reason.includes('permission-denied') ||
        reason.includes('unauthenticated') ||
        reason.includes('visibility') ||
        reason.includes('sleep') ||
        reason.includes('pageshow') ||
        reason.includes('online') ||
        reason.includes('manual') ||
        isProactiveWatchdogRefreshDue;

      if (shouldRefreshAuth) {
        lastAuthRefreshAt = now();
        await deps.refreshAuthIfPresent().catch(() => {});
      }
      if (destroyed || terminalUnavailable) return;

      const result = await deps
        .verifyHubFromServer(shareToken)
        .catch((err: any): PublicHubServerCheckResult => ({
          kind: 'network',
          errorCode: String(err?.code || 'network'),
        }));
      if (destroyed || terminalUnavailable) return;

      if (result.kind === 'invalid') {
        lastValidHub = null;
        terminalUnavailable = true;
        clearRetryTimer();
        detachSnapshot();
        currentStatus = 'invalid';
        currentConnectionState = 'live';
        errorReason = 'invalid_token';
        emit();
        return;
      }

      if (result.kind === 'unavailable') {
        lastValidHub = null;
        terminalUnavailable = true;
        clearRetryTimer();
        detachSnapshot();
        currentStatus = 'unavailable';
        currentConnectionState = 'live';
        errorReason = result.reason;
        emit();
        return;
      }

      if (result.kind === 'active') {
        clearRetryTimer();
        retryCount = 0;
        lastValidHub = result.hub;
        lastServerAckAt = now();
        currentStatus = 'active';
        currentConnectionState = 'live';
        errorReason = null;
        emit();
        if (reattachOnSuccess || pendingReattach || !unsubscribeSnap) {
          pendingReattach = false;
          ensureSnapshotAttached(true);
        }
        return;
      }

      // Transient / network error: NEVER discard lastValidHub!
      if (lastValidHub) {
        currentStatus = 'active';
        currentConnectionState = 'reconnecting';
      } else {
        currentStatus = 'error';
        currentConnectionState = 'reconnecting';
      }
      errorReason = result.errorCode || 'network';
      emit();
      scheduleBackoffRetry();
    };

    inFlightVerify = run().finally(() => {
      inFlightVerify = null;
      if (pendingReverify && !destroyed && !terminalUnavailable) {
        const nextReason = pendingReverifyReason || 'coalesced_reverify';
        const nextReattach = pendingReattach;
        pendingReverify = false;
        pendingReattach = false;
        pendingReverifyReason = '';
        void triggerServerVerify(nextReason, nextReattach);
      }
    });

    return inFlightVerify;
  };

  const triggerImmediateRecovery = (reason: string, forceReattach: boolean) => {
    if (destroyed || terminalUnavailable) return;
    clearRetryTimer();
    retryCount = 0;
    if (lastValidHub && currentConnectionState !== 'reconnecting') {
      currentConnectionState = 'reconnecting';
      emit();
    }
    void triggerServerVerify(reason, forceReattach);
  };

  // Initial mount: emit loading, attach live Firestore snapshot & watch lifecycle events
  emit();
  ensureSnapshotAttached(false);

  // If initial open happens while browser is already offline, verify immediately so loading won't hang forever
  if (!isOnline()) {
    void triggerServerVerify('initial_offline', true);
  }

  eventUnsubs.push(
    addEventListenerFn('window', 'online', () => {
      if (destroyed || terminalUnavailable) return;
      triggerImmediateRecovery('online', true);
    })
  );

  eventUnsubs.push(
    addEventListenerFn('window', 'offline', () => {
      if (destroyed || terminalUnavailable) return;
      if (lastValidHub) {
        currentConnectionState = 'reconnecting';
        errorReason = 'offline';
        emit();
      }
    })
  );

  eventUnsubs.push(
    addEventListenerFn('document', 'visibilitychange', () => {
      if (destroyed || terminalUnavailable) return;
      if (isHidden()) {
        hiddenAt = now();
        return;
      }
      const currentNow = now();
      const hiddenDuration = hiddenAt !== null ? Math.max(0, currentNow - hiddenAt) : 0;
      hiddenAt = null;
      const elapsedSinceAck = lastServerAckAt > 0 ? currentNow - lastServerAckAt : 0;
      const needsRecovery =
        !unsubscribeSnap ||
        currentConnectionState !== 'live' ||
        hiddenDuration >= 15000 ||
        elapsedSinceAck >= staleHeartbeatMs;
      if (needsRecovery) {
        const shouldReattach = !unsubscribeSnap || hiddenDuration >= reattachOnWakeHiddenMs;
        triggerImmediateRecovery('visibility_resume', shouldReattach);
      }
    })
  );

  eventUnsubs.push(
    addEventListenerFn('window', 'pageshow', (event?: any) => {
      if (destroyed || terminalUnavailable) return;
      if (event?.persisted || !unsubscribeSnap || currentConnectionState !== 'live') {
        triggerImmediateRecovery('pageshow', true);
      }
    })
  );

  eventUnsubs.push(
    addEventListenerFn('window', 'focus', () => {
      if (destroyed || terminalUnavailable || isHidden()) return;
      const elapsedSinceAck = lastServerAckAt > 0 ? now() - lastServerAckAt : 0;
      if (!unsubscribeSnap || currentConnectionState !== 'live' || elapsedSinceAck >= 30000) {
        triggerImmediateRecovery('focus', !unsubscribeSnap);
      }
    })
  );

  watchdogTimer = setIntervalFn(() => {
    if (destroyed || terminalUnavailable) return;
    const t = now();
    const tickDelta = Math.max(0, t - lastWatchdogTickAt);
    lastWatchdogTickAt = t;

    // Detect OS/device sleep time-jump even when tab remained "visible"
    if (tickDelta >= sleepJumpThresholdMs) {
      triggerImmediateRecovery('sleep_time_jump', true);
      return;
    }

    if (isHidden()) return;

    if (!unsubscribeSnap && retryTimer === null && !inFlightVerify) {
      triggerImmediateRecovery('missing_listener_watchdog', true);
      return;
    }

    if (
      lastServerAckAt > 0 &&
      t - lastServerAckAt >= staleHeartbeatMs &&
      retryTimer === null &&
      !inFlightVerify
    ) {
      void triggerServerVerify('watchdog_heartbeat', false);
    }
  }, watchdogIntervalMs);

  return {
    unsubscribe: () => {
      if (destroyed) return;
      destroyed = true;
      clearRetryTimer();
      detachSnapshot();
      if (watchdogTimer !== null) {
        clearIntervalFn(watchdogTimer);
        watchdogTimer = null;
      }
      for (const unsub of eventUnsubs) {
        try {
          unsub();
        } catch {}
      }
      eventUnsubs.length = 0;
    },
    retryNow: () => {
      if (destroyed) return;
      if (terminalUnavailable) {
        terminalUnavailable = false;
      }
      triggerImmediateRecovery('manual_retry', true);
    },
  };
}

export interface HubClosedSubscriptionDeps {
  attachClosedListener: (
    onValue: (isClosed: boolean) => void,
    onError: (err: unknown) => void
  ) => Promise<() => void>;
  refreshAuthIfPresent?: () => Promise<void>;
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
  addEventListenerFn?: (
    target: 'window' | 'document',
    eventName: string,
    handler: (event?: any) => void
  ) => () => void;
  isDocumentHidden?: () => boolean;
  now?: () => number;
  random?: () => number;
  baseRetryDelayMs?: number;
  maxRetryDelayMs?: number;
}

export function createResilientHubClosedSubscription(
  onChange: (isClosed: boolean) => void,
  deps: HubClosedSubscriptionDeps
): () => void {
  const setTimeoutFn = deps.setTimeoutFn || ((fn, ms) => setTimeout(fn, ms));
  const clearTimeoutFn = deps.clearTimeoutFn || ((id) => clearTimeout(id));
  const addEventListenerFn = deps.addEventListenerFn || defaultAddEventListener;
  const isHidden =
    deps.isDocumentHidden ||
    (() => (typeof document === 'undefined' ? false : document.visibilityState === 'hidden'));
  const now = deps.now || (() => Date.now());
  const random = deps.random || (() => Math.random());
  const baseRetryDelayMs = deps.baseRetryDelayMs ?? 1500;
  const maxRetryDelayMs = deps.maxRetryDelayMs ?? 30000;

  let destroyed = false;
  let unsubscribeRtdb: (() => void) | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryCount = 0;
  let isAttaching = false;
  let hiddenAt: number | null = isHidden() ? now() : null;
  let lastKnownClosed: boolean | null = null;
  const eventUnsubs: Array<() => void> = [];

  const detachRtdb = () => {
    if (unsubscribeRtdb) {
      try {
        unsubscribeRtdb();
      } catch {}
      unsubscribeRtdb = null;
    }
  };

  const clearRetry = () => {
    if (retryTimer !== null) {
      clearTimeoutFn(retryTimer);
      retryTimer = null;
    }
  };

  const scheduleReconnect = () => {
    if (destroyed || retryTimer !== null) return;
    const delayMs = computeReconnectBackoffMs(
      retryCount,
      baseRetryDelayMs,
      maxRetryDelayMs,
      random()
    );
    retryCount += 1;
    retryTimer = setTimeoutFn(() => {
      retryTimer = null;
      if (!destroyed) {
        void attach();
      }
    }, delayMs);
  };

  const attach = async (forceReattach = false) => {
    if (destroyed || isAttaching) return;
    if (unsubscribeRtdb && !forceReattach) return;
    isAttaching = true;
    clearRetry();
    if (forceReattach) {
      detachRtdb();
    }
    try {
      if (deps.refreshAuthIfPresent) {
        await deps.refreshAuthIfPresent().catch(() => {});
      }
      if (destroyed) return;
      const unsub = await deps.attachClosedListener(
        (closed) => {
          if (destroyed) return;
          retryCount = 0;
          lastKnownClosed = closed;
          onChange(closed);
        },
        () => {
          if (destroyed) return;
          // Preserve lastKnownClosed instead of resetting to false on transient RTDB errors
          detachRtdb();
          scheduleReconnect();
        }
      );
      if (destroyed) {
        try {
          unsub();
        } catch {}
        return;
      }
      unsubscribeRtdb = unsub;
    } catch {
      if (!destroyed) {
        detachRtdb();
        // Keep lastKnownClosed intact and retry with backoff
        if (lastKnownClosed === null) {
          onChange(false);
        }
        scheduleReconnect();
      }
    } finally {
      isAttaching = false;
    }
  };

  void attach();

  eventUnsubs.push(
    addEventListenerFn('window', 'online', () => {
      if (destroyed) return;
      retryCount = 0;
      void attach(true);
    })
  );

  eventUnsubs.push(
    addEventListenerFn('document', 'visibilitychange', () => {
      if (destroyed) return;
      if (isHidden()) {
        hiddenAt = now();
        return;
      }
      const hiddenDuration = hiddenAt !== null ? Math.max(0, now() - hiddenAt) : 0;
      hiddenAt = null;
      if (!unsubscribeRtdb || hiddenDuration >= 60000) {
        retryCount = 0;
        void attach(true);
      }
    })
  );

  return () => {
    if (destroyed) return;
    destroyed = true;
    clearRetry();
    detachRtdb();
    for (const unsub of eventUnsubs) {
      try {
        unsub();
      } catch {}
    }
    eventUnsubs.length = 0;
  };
}
