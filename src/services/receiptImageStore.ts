import type { ProofVerificationReport } from '../types';
import { PerfProfiler } from '../utils/perfInstrumentation';

const DB_NAME = 'nansplit_receipt_images_v1';
const DB_VERSION = 2;
const STORE_NAME = 'receipt_images';
const VERIFY_STORE_NAME = 'proof_verifications';
const VERIFY_LS_PREFIX = 'nansplit_proof_verify_v1:';
export const MAX_STORAGE_IMAGE_BYTES = 204800; // 200 KB (RTDB Spark payload target)

const memoryFallback = new Map<string, Blob>();
const verificationMemoryCache = new Map<string, ProofVerificationReport>();
const MAX_MEMORY_BLOBS = 12;
const MAX_VERIFICATION_CACHE = 40;

function setLruBlob(key: string, blob: Blob) {
  if (memoryFallback.has(key)) {
    memoryFallback.delete(key);
  }
  memoryFallback.set(key, blob);
  while (memoryFallback.size > MAX_MEMORY_BLOBS) {
    const oldestKey = memoryFallback.keys().next().value;
    if (oldestKey === undefined) break;
    memoryFallback.delete(oldestKey);
  }
}

function setLruVerification(key: string, report: ProofVerificationReport) {
  if (verificationMemoryCache.has(key)) {
    verificationMemoryCache.delete(key);
  }
  verificationMemoryCache.set(key, report);
  while (verificationMemoryCache.size > MAX_VERIFICATION_CACHE) {
    const oldestKey = verificationMemoryCache.keys().next().value;
    if (oldestKey === undefined) break;
    verificationMemoryCache.delete(oldestKey);
  }
}

let cachedDbPromise: Promise<IDBDatabase | null> | null = null;
const missingBlobKeys = new Set<string>();
const MAX_MISSING_KEYS = 200;

function markMissingKey(key: string): void {
  if (!key) return;
  if (missingBlobKeys.size >= MAX_MISSING_KEYS) {
    missingBlobKeys.clear();
  }
  missingBlobKeys.add(key);
}

function openDb(): Promise<IDBDatabase | null> {
  if (cachedDbPromise) {
    return cachedDbPromise;
  }
  PerfProfiler.incrementCounter('idb_open_calls');
  const t0 = performance.now();
  const promise = new Promise<IDBDatabase | null>((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      PerfProfiler.recordTiming('idb_open', performance.now() - t0);
      if (!db && cachedDbPromise === promise) {
        cachedDbPromise = null;
      }
      resolve(db);
    };
    const timer = setTimeout(() => finish(null), 2500);
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
        if (!db.objectStoreNames.contains(VERIFY_STORE_NAME)) {
          db.createObjectStore(VERIFY_STORE_NAME);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onclose = () => {
          if (cachedDbPromise === promise) cachedDbPromise = null;
        };
        db.onversionchange = () => {
          try {
            db.close();
          } catch {}
          if (cachedDbPromise === promise) cachedDbPromise = null;
        };
        finish(db);
      };
      req.onerror = () => finish(null);
      req.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });
  cachedDbPromise = promise;
  return promise;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('Waktu memuat gambar untuk kompresi habis.'));
    }, 8000);
    img.onload = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error('Gagal memuat gambar untuk kompresi.'));
    };
    img.src = src;
  });
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Gagal mengonversi gambar ke format JPEG.'));
          return;
        }
        resolve(blob);
      },
      'image/jpeg',
      quality
    );
  });
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Gagal membaca data gambar.'));
    reader.readAsDataURL(blob);
  });
}

const JPEG_DATA_URL_PREFIX = 'data:image/jpeg;base64,';

export function validateJpegBase64DataUrl(
  dataUrl: unknown,
  options?: { minLength?: number; maxBytes?: number }
): { valid: boolean; sizeBytes: number; reason?: string } {
  const minLength = options?.minLength ?? 160;
  const maxBytes = options?.maxBytes ?? MAX_STORAGE_IMAGE_BYTES;
  if (typeof dataUrl !== 'string') {
    return { valid: false, sizeBytes: 0, reason: 'Data gambar bukan string.' };
  }
  const trimmed = dataUrl.trim();
  if (!trimmed.startsWith(JPEG_DATA_URL_PREFIX)) {
    return { valid: false, sizeBytes: 0, reason: 'Format gambar harus JPEG Base64.' };
  }
  if (trimmed.length < minLength) {
    return { valid: false, sizeBytes: 0, reason: 'Payload gambar terlalu kecil atau korup.' };
  }
  if (trimmed.length > 285000) {
    return { valid: false, sizeBytes: 0, reason: 'Payload Base64 melebihi batas 285.000 karakter.' };
  }
  const b64 = trimmed.slice(JPEG_DATA_URL_PREFIX.length).replace(/\s+/g, '');
  if (!b64 || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
    return { valid: false, sizeBytes: 0, reason: 'Encoding Base64 gambar tidak valid.' };
  }
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  const sizeBytes = Math.floor((b64.length * 3) / 4) - padding;
  if (sizeBytes <= 0 || sizeBytes > maxBytes) {
    return {
      valid: false,
      sizeBytes: Math.max(0, sizeBytes),
      reason: `Ukuran gambar (${sizeBytes} byte) melebihi batas ${maxBytes} byte.`,
    };
  }
  return { valid: true, sizeBytes };
}

export function dataUrlToBlob(dataUrl: string): Blob | null {
  if (typeof dataUrl !== 'string') return null;
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0 || !dataUrl.startsWith('data:image/')) return null;
  const header = dataUrl.slice(0, commaIdx);
  const b64 = dataUrl.slice(commaIdx + 1).replace(/\s+/g, '');
  const mimeMatch = /^data:([^;]+);base64$/i.exec(header);
  if (!mimeMatch || !b64) return null;
  try {
    let bytes: Uint8Array;
    if (typeof atob === 'function') {
      const binary = atob(b64);
      bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
    } else if (typeof Buffer !== 'undefined') {
      bytes = new Uint8Array(Buffer.from(b64, 'base64'));
    } else {
      return null;
    }
    if (bytes.length === 0) return null;
    const arrayCopy = new Uint8Array(bytes.length);
    arrayCopy.set(bytes);
    return new Blob([arrayCopy.buffer], { type: mimeMatch[1] || 'image/jpeg' });
  } catch {
    return null;
  }
}

async function decodeDrawableSource(
  source: File | Blob | string
): Promise<{
  drawable: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}> {
  if (typeof source !== 'string' && typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(source);
      return {
        drawable: bitmap,
        width: bitmap.width || 960,
        height: bitmap.height || 1280,
        cleanup: () => {
          try {
            bitmap.close();
          } catch {}
        },
      };
    } catch {
      // Fall back to HTMLImageElement below
    }
  }
  let objectUrl: string | null = null;
  const src = typeof source === 'string' ? source : (objectUrl = URL.createObjectURL(source));
  try {
    const img = await loadImageElement(src);
    return {
      drawable: img,
      width: img.naturalWidth || img.width || 960,
      height: img.naturalHeight || img.height || 1280,
      cleanup: () => {
        if (objectUrl) {
          URL.revokeObjectURL(objectUrl);
        }
      },
    };
  } catch (err) {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
    throw err;
  }
}

export async function compressImageToJpegLimit(
  source: File | Blob | string,
  maxBytes: number = MAX_STORAGE_IMAGE_BYTES
): Promise<{ blob: Blob; dataUrl: string; sizeBytes: number }> {
  // Fast passthrough if source is already a small JPEG Blob/File (avoids redundant decode + re-encode)
  if (
    typeof source !== 'string' &&
    source.type === 'image/jpeg' &&
    source.size > 0 &&
    source.size <= maxBytes
  ) {
    const dataUrl = await blobToDataUrl(source);
    return { blob: source, dataUrl, sizeBytes: source.size };
  }

  const decoded = await decodeDrawableSource(source);
  try {
    let width = decoded.width;
    let height = decoded.height;
    const maxDim = 1600;
    if (width > maxDim || height > maxDim) {
      const ratio = Math.min(maxDim / width, maxDim / height);
      width = Math.max(1, Math.round(width * ratio));
      height = Math.max(1, Math.round(height * ratio));
    }

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D tidak tersedia pada browser ini.');
    }

    const scales = [1, 0.85, 0.72, 0.58, 0.45, 0.35];
    const qHigh = 0.84;
    const qLow = 0.3;

    for (const scale of scales) {
      const targetW = Math.max(120, Math.round(width * scale));
      const targetH = Math.max(120, Math.round(height * scale));
      canvas.width = targetW;
      canvas.height = targetH;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.drawImage(decoded.drawable, 0, 0, targetW, targetH);

      // 1) Try high quality first (1 encode fast path)
      const highBlob = await canvasToJpegBlob(canvas, qHigh);
      if (highBlob.size <= maxBytes) {
        const dataUrl = await blobToDataUrl(highBlob);
        return { blob: highBlob, dataUrl, sizeBytes: highBlob.size };
      }

      // 2) Check lowest acceptable quality at this scale before binary searching
      const lowBlob = await canvasToJpegBlob(canvas, qLow);
      if (lowBlob.size > maxBytes) {
        continue;
      }

      // 3) Binary search between [qLow..qHigh] for optimal visual quality within maxBytes (3 iterations)
      let lo = qLow;
      let hi = qHigh;
      let bestFitting = lowBlob;
      for (let iter = 0; iter < 3; iter++) {
        const mid = (lo + hi) * 0.5;
        const candidate = await canvasToJpegBlob(canvas, mid);
        if (candidate.size <= maxBytes) {
          bestFitting = candidate;
          lo = mid;
        } else {
          hi = mid;
        }
      }
      const dataUrl = await blobToDataUrl(bestFitting);
      return { blob: bestFitting, dataUrl, sizeBytes: bestFitting.size };
    }

    throw new Error('Ukuran gambar tetap melebihi 200 KB setelah dikompresi. Gunakan foto yang lebih kecil.');
  } finally {
    decoded.cleanup();
  }
}

export async function normalizeToStorableJpegBlob(source: Blob | string): Promise<Blob> {
  if (typeof source === 'string') {
    const compressed = await compressImageToJpegLimit(source, MAX_STORAGE_IMAGE_BYTES);
    return compressed.blob;
  }
  if (source.type === 'image/jpeg' && source.size <= MAX_STORAGE_IMAGE_BYTES) {
    return source;
  }
  const compressed = await compressImageToJpegLimit(source, MAX_STORAGE_IMAGE_BYTES);
  return compressed.blob;
}

async function putBlobAtKey(key: string, blob: Blob): Promise<void> {
  PerfProfiler.incrementCounter('idb_put_calls');
  const t0 = performance.now();
  missingBlobKeys.delete(key);
  setLruBlob(key, blob);
  const db = await openDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      PerfProfiler.recordTiming('idb_put', performance.now() - t0);
      resolve();
    };
    const timer = setTimeout(done, 3000);
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(blob, key);
      tx.oncomplete = done;
      tx.onerror = done;
      tx.onabort = done;
    } catch {
      done();
    }
  });
}

async function getBlobAtKey(key: string): Promise<Blob | null> {
  if (!key) return null;
  PerfProfiler.incrementCounter('idb_get_calls');
  const t0 = performance.now();
  const mem = memoryFallback.get(key);
  if (mem) {
    setLruBlob(key, mem);
    PerfProfiler.incrementCounter('idb_get_mem_hits');
    return mem;
  }
  if (missingBlobKeys.has(key)) {
    PerfProfiler.incrementCounter('idb_get_neg_hits');
    return null;
  }

  const db = await openDb();
  if (!db) return null;

  return new Promise((resolve) => {
    let settled = false;
    const done = (val: Blob | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      PerfProfiler.recordTiming('idb_get', performance.now() - t0);
      resolve(val);
    };
    const timer = setTimeout(() => done(null), 3000);
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => {
        const res = req.result;
        if (res instanceof Blob) {
          missingBlobKeys.delete(key);
          setLruBlob(key, res);
          done(res);
        } else {
          markMissingKey(key);
          done(null);
        }
      };
      req.onerror = () => done(null);
      tx.onabort = () => done(null);
    } catch {
      done(null);
    }
  });
}

async function deleteBlobAtKey(key: string): Promise<void> {
  memoryFallback.delete(key);
  markMissingKey(key);
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, 2500);
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = done;
      tx.onerror = done;
      tx.onabort = done;
    } catch {
      done();
    }
  });
}

export function getOriginalReceiptImageKey(receiptId: string): string {
  return `${receiptId}_orig`;
}

export const ReceiptImageStore = {
  async saveReceiptImage(receiptId: string, source: Blob | string): Promise<void> {
    if (!receiptId) return;
    const blob = await normalizeToStorableJpegBlob(source);
    await putBlobAtKey(receiptId, blob);
  },

  /**
   * Stores the immutable original uploaded receipt image once; never overwrites an existing original.
   */
  async saveOriginalReceiptImage(receiptId: string, source: Blob | string): Promise<void> {
    if (!receiptId) return;
    const origKey = getOriginalReceiptImageKey(receiptId);
    const existing = await getBlobAtKey(origKey);
    if (existing) return; // Immutable once written
    const blob = await normalizeToStorableJpegBlob(source);
    await putBlobAtKey(origKey, blob);
  },

  async getReceiptImageBlob(receiptId: string): Promise<Blob | null> {
    if (!receiptId) return null;
    const primary = await getBlobAtKey(receiptId);
    if (primary) return primary;
    return getBlobAtKey(getOriginalReceiptImageKey(receiptId));
  },

  /**
   * Returns strictly the final processed primary scan blob (never falls back to `_orig`).
   */
  async getStrictPrimaryReceiptImageBlob(receiptId: string): Promise<Blob | null> {
    if (!receiptId) return null;
    return getBlobAtKey(receiptId);
  },

  async getOriginalReceiptImageBlob(receiptId: string): Promise<Blob | null> {
    if (!receiptId) return null;
    return getBlobAtKey(getOriginalReceiptImageKey(receiptId));
  },

  async getReceiptImageDataUrl(receiptId: string): Promise<string | null> {
    const blob = await this.getReceiptImageBlob(receiptId);
    if (!blob) return null;
    return blobToDataUrl(blob);
  },

  async getStrictPrimaryReceiptImageDataUrl(receiptId: string): Promise<string | null> {
    const blob = await this.getStrictPrimaryReceiptImageBlob(receiptId);
    if (!blob) return null;
    return blobToDataUrl(blob);
  },

  async getOriginalReceiptImageDataUrl(receiptId: string): Promise<string | null> {
    const blob = await this.getOriginalReceiptImageBlob(receiptId);
    if (!blob) return null;
    return blobToDataUrl(blob);
  },

  async deleteReceiptImage(receiptId: string): Promise<void> {
    if (!receiptId) return;
    await deleteBlobAtKey(receiptId);
    await deleteBlobAtKey(getOriginalReceiptImageKey(receiptId));
  },

  async cacheReceiptDataUrlPair(
    receiptId: string,
    primaryDataUrl?: string | null,
    originalDataUrl?: string | null
  ): Promise<void> {
    if (!receiptId) return;
    if (primaryDataUrl && primaryDataUrl.startsWith('data:image/')) {
      const primaryBlob = dataUrlToBlob(primaryDataUrl);
      if (primaryBlob && primaryBlob.size > 0 && primaryBlob.size <= MAX_STORAGE_IMAGE_BYTES) {
        await putBlobAtKey(receiptId, primaryBlob);
      } else {
        await this.saveReceiptImage(receiptId, primaryDataUrl).catch(() => {});
      }
    }
    if (originalDataUrl && originalDataUrl.startsWith('data:image/')) {
      const origKey = getOriginalReceiptImageKey(receiptId);
      const existingOrig = await getBlobAtKey(origKey);
      if (!existingOrig) {
        const origBlob = dataUrlToBlob(originalDataUrl);
        if (origBlob && origBlob.size > 0 && origBlob.size <= MAX_STORAGE_IMAGE_BYTES) {
          await putBlobAtKey(origKey, origBlob);
        } else {
          await this.saveOriginalReceiptImage(receiptId, originalDataUrl).catch(() => {});
        }
      }
    }
  },

  async saveProofVerificationReport(
    ownerUid: string,
    shareToken: string,
    proofId: string,
    report: ProofVerificationReport
  ): Promise<void> {
    if (!ownerUid || !shareToken || !proofId) return;
    const key = `${ownerUid}:${shareToken}:${proofId}`;
    setLruVerification(key, report);

    const db = await openDb();
    let storedInIdb = false;
    if (db) {
      storedInIdb = await new Promise<boolean>((resolve) => {
        let settled = false;
        const done = (ok: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(ok);
        };
        const timer = setTimeout(() => done(false), 2500);
        try {
          const tx = db.transaction(VERIFY_STORE_NAME, 'readwrite');
          tx.objectStore(VERIFY_STORE_NAME).put(report, key);
          tx.oncomplete = () => done(true);
          tx.onerror = () => done(false);
          tx.onabort = () => done(false);
        } catch {
          done(false);
        }
      });
    }

    // Only write synchronous localStorage fallback if IndexedDB is unavailable/failed
    if (!storedInIdb) {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(`${VERIFY_LS_PREFIX}${key}`, JSON.stringify(report));
        }
      } catch {}
    }
  },

  async getProofVerificationReport(
    ownerUid: string,
    shareToken: string,
    proofId: string
  ): Promise<ProofVerificationReport | null> {
    if (!ownerUid || !shareToken || !proofId) return null;
    const key = `${ownerUid}:${shareToken}:${proofId}`;
    const mem = verificationMemoryCache.get(key);
    if (mem) {
      setLruVerification(key, mem);
      return mem;
    }

    const db = await openDb();
    if (db) {
      const fromIdb = await new Promise<ProofVerificationReport | null>((resolve) => {
        let settled = false;
        const done = (val: ProofVerificationReport | null) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(val);
        };
        const timer = setTimeout(() => done(null), 2500);
        try {
          const tx = db.transaction(VERIFY_STORE_NAME, 'readonly');
          const req = tx.objectStore(VERIFY_STORE_NAME).get(key);
          req.onsuccess = () => done((req.result as ProofVerificationReport) || null);
          req.onerror = () => done(null);
          tx.onabort = () => done(null);
        } catch {
          done(null);
        }
      });
      if (fromIdb) {
        setLruVerification(key, fromIdb);
        return fromIdb;
      }
    }

    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(`${VERIFY_LS_PREFIX}${key}`);
        if (raw) {
          const parsed = JSON.parse(raw) as ProofVerificationReport;
          setLruVerification(key, parsed);
          return parsed;
        }
      }
    } catch {}
    return null;
  },
};
