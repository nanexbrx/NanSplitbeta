import { ReceiptCharge, ReceiptItem, ReceiptScanMode } from '../types';

export type ReceiptOcrJobStatus =
  | 'queued'
  | 'analyzing'
  | 'retrying'
  | 'switching_model'
  | 'switching_provider'
  | 'document_ocr'
  | 'validating'
  | 'completed'
  | 'failed';

export interface ReceiptOcrCachedPayload {
  merchantName?: string;
  date?: string;
  currency?: string;
  paymentMethod?: string;
  providerUsed?: string;
  fallbackLayer?: number;
  modelUsed?: string;
  requiresUserVerification?: boolean;
  items: ReceiptItem[];
  charges?: ReceiptCharge[];
  subtotal?: number;
  tax?: number;
  serviceCharge?: number;
  discount?: number;
  additionalFees?: number;
  grandTotal?: number;
  printedSubtotal?: number;
  printedGrandTotal?: number;
  appliedInterpretations?: string[];
  unresolvedAmbiguities?: string[];
  validationWarnings?: string[];
  fieldsToVerify?: string[];
}

export interface PersistedReceiptOcrJob {
  jobId: string;
  sessionId: string;
  receiptNumber: number;
  draftReceiptId: string;
  imageHash: string;
  instructionsHash: string;
  scanMode: ReceiptScanMode;
  scanImageStatus: 'enhanced' | 'original_fallback' | 'unprocessed';
  status: ReceiptOcrJobStatus;
  statusMessage?: string;
  activeProvider?: string;
  activeModel?: string;
  fallbackLayer?: number;
  attemptedProviders?: string[];
  errorCode?: string;
  upstreamStatus?: number | null;
  errorMessage?: string;
  retryable?: boolean;
  isDailyQuotaExhausted?: boolean;
  cooldownUntil?: number;
  autoRetryCount?: number;
  nextAutoRetryAt?: number;
  attempts: number;
  createdAt: number;
  updatedAt: number;
  parsedResult?: ReceiptOcrCachedPayload;
}

const JOB_KEY_PREFIX = 'nansplit_ocr_job_v1_';
const CACHE_KEY = 'nansplit_ocr_result_cache_v1';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 16;

interface OcrCacheRecord {
  key: string;
  updatedAt: number;
  payload: ReceiptOcrCachedPayload;
}

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
    if (typeof globalThis !== 'undefined' && (globalThis as any).localStorage) {
      return (globalThis as any).localStorage as Storage;
    }
  } catch {
    // Ignore storage access restrictions
  }
  return null;
}

export function computeFastContentHash(input: string): string {
  const str = String(input || '');
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}_${str.length}`;
}

export function buildOcrCacheKey(imageHash: string, userInstructions: string): string {
  const instrHash = computeFastContentHash(String(userInstructions || '').trim().toLowerCase());
  return `${imageHash}::${instrHash}`;
}

export function computeClientAutoRetryDelayMs(
  autoRetryCount: number,
  serverCooldownMs = 0,
  randomFn: () => number = Math.random
): number {
  const expBase = Math.min(24_000, 4000 * Math.pow(2, Math.max(0, autoRetryCount)));
  const jitter = Math.floor(Math.max(0, Math.min(1, randomFn())) * 1500);
  return Math.max(expBase + jitter, Math.max(0, serverCooldownMs));
}

function jobStorageKey(sessionId: string, receiptNumber: number): string {
  return `${JOB_KEY_PREFIX}${sessionId}_${receiptNumber}`;
}

export const ReceiptOcrJobStore = {
  getJob(sessionId: string, receiptNumber: number): PersistedReceiptOcrJob | null {
    const storage = getStorage();
    if (!storage) return null;
    try {
      const raw = storage.getItem(jobStorageKey(sessionId, receiptNumber));
      if (!raw) return null;
      return JSON.parse(raw) as PersistedReceiptOcrJob;
    } catch {
      return null;
    }
  },

  saveJob(job: PersistedReceiptOcrJob): void {
    const storage = getStorage();
    if (!storage) return;
    try {
      storage.setItem(jobStorageKey(job.sessionId, job.receiptNumber), JSON.stringify(job));
    } catch {
      // Ignore quota exceeded
    }
  },

  clearJob(sessionId: string, receiptNumber: number): void {
    const storage = getStorage();
    if (!storage) return;
    try {
      storage.removeItem(jobStorageKey(sessionId, receiptNumber));
    } catch {}
  },

  /**
   * Normalizes an interrupted in-flight AI OCR job after page reload so UI never stays stuck loading
   * while preserving the stored draftReceiptId photo and attemptedProviders so the user can retry cleanly.
   */
  recoverAfterReload(sessionId: string, receiptNumber: number): PersistedReceiptOcrJob | null {
    const existing = this.getJob(sessionId, receiptNumber);
    if (!existing) return null;

    if (
      existing.status === 'queued' ||
      existing.status === 'analyzing' ||
      existing.status === 'retrying' ||
      existing.status === 'switching_model' ||
      existing.status === 'switching_provider' ||
      existing.status === 'document_ocr' ||
      existing.status === 'validating' ||
      (existing.status as string) === 'fallback_ocr' ||
      (existing.status as string) === 'needs_manual_input'
    ) {
      const recovered: PersistedReceiptOcrJob = {
        ...existing,
        status: 'failed',
        statusMessage: 'Proses pembacaan AI terhenti karena halaman dimuat ulang.',
        errorCode: 'interrupted_by_reload',
        errorMessage:
          'Analisis AI struk terhenti saat halaman dimuat ulang. Foto struk Anda tetap tersimpan aman — tekan Coba Lagi Sekarang atau gunakan Tempel Teks / Isi Manual.',
        retryable: true,
        updatedAt: Date.now(),
      };
      this.saveJob(recovered);
      return recovered;
    }

    return existing;
  },

  getCachedOcrResult(imageHash: string, userInstructions: string): ReceiptOcrCachedPayload | null {
    const storage = getStorage();
    if (!storage || !imageHash) return null;
    try {
      const raw = storage.getItem(CACHE_KEY);
      if (!raw) return null;
      const list = JSON.parse(raw) as OcrCacheRecord[];
      if (!Array.isArray(list)) return null;
      const key = buildOcrCacheKey(imageHash, userInstructions);
      const now = Date.now();
      const match = list.find((r) => r.key === key && now - r.updatedAt < CACHE_TTL_MS);
      return match ? match.payload : null;
    } catch {
      return null;
    }
  },

  saveCachedOcrResult(imageHash: string, userInstructions: string, payload: ReceiptOcrCachedPayload): void {
    const storage = getStorage();
    if (!storage || !imageHash) return;
    try {
      const key = buildOcrCacheKey(imageHash, userInstructions);
      const now = Date.now();
      let list: OcrCacheRecord[] = [];
      const raw = storage.getItem(CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          list = parsed.filter((r) => r && r.key !== key && now - r.updatedAt < CACHE_TTL_MS);
        }
      }
      list.unshift({ key, updatedAt: now, payload });
      if (list.length > MAX_CACHE_ENTRIES) {
        list = list.slice(0, MAX_CACHE_ENTRIES);
      }
      storage.setItem(CACHE_KEY, JSON.stringify(list));
    } catch {
      // Ignore quota exceeded
    }
  },

  removeCachedOcrResult(imageHash: string, userInstructions: string): void {
    const storage = getStorage();
    if (!storage || !imageHash) return;
    try {
      const raw = storage.getItem(CACHE_KEY);
      if (!raw) return;
      const list = JSON.parse(raw) as OcrCacheRecord[];
      if (!Array.isArray(list)) return;
      const key = buildOcrCacheKey(imageHash, userInstructions);
      const filtered = list.filter((r) => r && r.key !== key);
      storage.setItem(CACHE_KEY, JSON.stringify(filtered));
    } catch {}
  },
};

/**
 * Global client-side serialized OCR scan queue with per-key single-flight deduplication.
 * Ensures:
 * 1. Repeated rapid taps on the same receipt/image share one active OCR task (zero duplicate Bills/requests).
 * 2. Simultaneous multi-receipt uploads run sequentially (queued) so provider RPM limits aren't overwhelmed.
 */
export class ReceiptScanQueueManager {
  private tail: Promise<void> = Promise.resolve();
  private inFlightByKey = new Map<string, Promise<any>>();
  private activeCount = 0;
  private waitingCount = 0;

  getStats(): { activeCount: number; waitingCount: number; inFlightKeys: number } {
    return {
      activeCount: this.activeCount,
      waitingCount: this.waitingCount,
      inFlightKeys: this.inFlightByKey.size,
    };
  }

  enqueue<T>(
    dedupKey: string,
    runner: () => Promise<T>,
    onQueued?: (positionAhead: number) => void
  ): { promise: Promise<T>; deduplicated: boolean } {
    const existing = this.inFlightByKey.get(dedupKey);
    if (existing) {
      return { promise: existing as Promise<T>, deduplicated: true };
    }

    const ahead = this.activeCount + this.waitingCount;
    if (ahead > 0 && onQueued) {
      try {
        onQueued(ahead);
      } catch {}
    }

    this.waitingCount += 1;
    const taskPromise = this.tail
      .catch(() => {})
      .then(async () => {
        this.waitingCount = Math.max(0, this.waitingCount - 1);
        this.activeCount += 1;
        try {
          return await runner();
        } finally {
          this.activeCount = Math.max(0, this.activeCount - 1);
        }
      });

    this.tail = taskPromise.then(
      () => undefined,
      () => undefined
    );

    const tracked = taskPromise.finally(() => {
      if (this.inFlightByKey.get(dedupKey) === tracked) {
        this.inFlightByKey.delete(dedupKey);
      }
    });

    this.inFlightByKey.set(dedupKey, tracked);
    return { promise: tracked, deduplicated: false };
  }

  reset(): void {
    this.tail = Promise.resolve();
    this.inFlightByKey.clear();
    this.activeCount = 0;
    this.waitingCount = 0;
  }
}

export const ReceiptScanQueue = new ReceiptScanQueueManager();
