/**
 * Menunda kerja berat sampai animasi masuk selesai, supaya lembar naik tanpa tersendat.
 * Mengembalikan fungsi untuk membatalkan.
 */
export function afterMotion(run: () => void, delayMs = 480): () => void {
  let idle = 0;
  const canIdle = typeof window.requestIdleCallback === 'function';
  const timer = window.setTimeout(() => {
    if (canIdle) idle = window.requestIdleCallback(run, { timeout: 400 });
    else run();
  }, delayMs);
  return () => {
    window.clearTimeout(timer);
    if (idle) window.cancelIdleCallback(idle);
  };
}

/** Versi Promise dari afterMotion. */
export const motionDone = (delayMs?: number) =>
  new Promise<void>((resolve) => {
    afterMotion(resolve, delayMs);
  });

/** Memberi giliran ke layar di antara dua langkah berat. */
export const yieldToScreen = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Mengunduh bagian app satu per satu saat senggang. Sekaligus semuanya malah membuat layar tersendat. */
export function preloadInOrder(loaders: (() => Promise<unknown>)[], delayMs = 600): () => void {
  let cancel = () => {};
  const next = (index: number, wait: number) => {
    if (index >= loaders.length) return;
    cancel = afterMotion(() => {
      let stopped = false;
      cancel = () => {
        stopped = true;
      };
      loaders[index]()
        .catch(() => {})
        .finally(() => {
          if (!stopped) next(index + 1, 30);
        });
    }, wait);
  };
  next(0, delayMs);
  return () => cancel();
}
