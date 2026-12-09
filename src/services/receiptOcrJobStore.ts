import { ReceiptCharge, ReceiptItem, ReceiptScanMode } from '../types';

export type ReceiptOcrJobStatus =
  | 'queued'
  | 'analyzing'
  | 'retrying'
  | 'switching_model'
  | 'completed'
  | 'failed';

export interface ReceiptOcrCachedPayload {
  merchantName?: string;
  date?: string;
  currency?: string;
  paymentMethod?: string;
  modelUsed?: string;
  items: ReceiptItem[];
  charges?: ReceiptCharge[];
  subtotal?: number;
  tax?: number;
  serviceCharge?: number;
  discount?: number;
  additionalFees?: number;
  grandTotal?: number;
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
  activeModel?: string;
  errorCode?: string;
  upstreamStatus?: number | null;
  errorMessage?: string;
  retryable?: boolean;
  isDailyQuotaExhausted?: boolean;
  cooldownUntil?: number;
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
   * while preserving the stored draftReceiptId photo so the user can tap Coba Lagi without re-uploading.
   */
  recoverAfterReload(sessionId: string, receiptNumber: number): PersistedReceiptOcrJob | null {
    const existing = this.getJob(sessionId, receiptNumber);
    if (!existing) return null;

    if (
      existing.status === 'queued' ||
      existing.status === 'analyzing' ||
      existing.status === 'retrying' ||
      existing.status === 'switching_model' ||
      // Cleanly normalize any legacy persisted job state from previous version
      (existing.status as string) === 'fallback_ocr' ||
      (existing.status as string) === 'needs_manual_input'
    ) {
      const recovered: PersistedReceiptOcrJob = {
        ...existing,
        status: 'failed',
        statusMessage: 'Proses pembacaan AI terhenti karena halaman dimuat ulang.',
        errorCode: 'interrupted_by_reload',
        errorMessage:
          'Analisis AI struk terhenti saat halaman dimuat ulang. Foto struk Anda tetap tersimpan aman — tekan Coba Lagi atau gunakan Input Manual / Tempel Teks.',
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
};
