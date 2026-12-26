import type { BillSession } from '../types';
import { computeReconnectBackoffMs, defaultAddEventListener } from './publicHubConnection';

export interface KeepSubscribedDeps {
  now?: () => number;
  isHidden?: () => boolean;
  setTimeoutFn?: (fn: () => void, ms: number) => any;
  clearTimeoutFn?: (id: any) => void;
  addEventListenerFn?: typeof defaultAddEventListener;
  /** A tab hidden at least this long gets a fresh listener when it returns */
  reattachAfterHiddenMs?: number;
}

/**
 * Keeps a realtime listener open. Firestore closes a listener for good after an error, and phones
 * suspend the connection of a background tab, so it is opened again in both cases.
 */
export function keepSubscribed(
  attach: (onAlive: () => void, onDead: () => void) => () => void,
  deps: KeepSubscribedDeps = {}
): () => void {
  const now = deps.now || (() => Date.now());
  const isHidden =
    deps.isHidden || (() => typeof document !== 'undefined' && document.visibilityState === 'hidden');
  const setTimeoutFn = deps.setTimeoutFn || ((fn, ms) => setTimeout(fn, ms));
  const clearTimeoutFn = deps.clearTimeoutFn || ((id) => clearTimeout(id));
  const addEventListenerFn = deps.addEventListenerFn || defaultAddEventListener;
  const reattachAfterHiddenMs = deps.reattachAfterHiddenMs ?? 30_000;

  let stopped = false;
  let generation = 0;
  let detach: (() => void) | null = null;
  let retryTimer: any = null;
  let retryCount = 0;
  let hiddenAt: number | null = isHidden() ? now() : null;

  const close = () => {
    generation++; // Callbacks of the previous listener are ignored from here on
    if (retryTimer !== null) {
      clearTimeoutFn(retryTimer);
      retryTimer = null;
    }
    detach?.();
    detach = null;
  };

  const open = () => {
    close();
    if (stopped) return;
    const mine = generation;
    const unsubscribe = attach(
      () => {
        if (mine === generation) retryCount = 0;
      },
      () => {
        if (mine !== generation) return;
        close();
        retryTimer = setTimeoutFn(open, computeReconnectBackoffMs(retryCount++, 2000, 60_000));
      }
    );
    // attach may already have failed synchronously
    if (mine === generation) detach = unsubscribe;
    else unsubscribe();
  };

  const onVisibility = () => {
    if (isHidden()) {
      hiddenAt = now();
      return;
    }
    const sleptMs = hiddenAt === null ? 0 : now() - hiddenAt;
    hiddenAt = null;
    if (retryTimer !== null || sleptMs >= reattachAfterHiddenMs) open();
  };

  const removeListeners = [
    addEventListenerFn('document', 'visibilitychange', onVisibility),
    addEventListenerFn('window', 'online', open),
  ];
  open();

  return () => {
    stopped = true;
    close();
    removeListeners.forEach((remove) => remove());
  };
}

/**
 * True for a bill that a Payment Hub sync just wrote to the cloud itself. A sync stamps the bill and
 * its hub with the same time; an edit made afterwards moves only the bill's, so it still gets uploaded.
 */
export function isHubSyncResult(session: BillSession, now = Date.now()): boolean {
  const hub = session.paymentHub;
  return Boolean(
    session.syncState === 'synced' &&
      hub?.lastSyncedAt &&
      now - hub.lastSyncedAt < 2500 &&
      session.updatedAt === hub.updatedAt
  );
}
