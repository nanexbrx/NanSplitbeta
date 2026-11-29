import type { ProofVerificationReport } from '../types';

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

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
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
      req.onsuccess = () => finish(req.result);
      req.onerror = () => finish(null);
      req.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });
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
    const maxDim = 1280;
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

    const scales = [1, 0.82, 0.66, 0.5, 0.38];
    const qHigh = 0.8;
    const qLow = 0.25;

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

async function normalizeToStorableJpegBlob(source: Blob | string): Promise<Blob> {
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
  setLruBlob(key, blob);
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
  const mem = memoryFallback.get(key);
  if (mem) {
    setLruBlob(key, mem);
    return mem;
  }

  const db = await openDb();
  if (!db) return null;

  return new Promise((resolve) => {
    let settled = false;
    const done = (val: Blob | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const timer = setTimeout(() => done(null), 3000);
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => {
        const res = req.result;
        if (res instanceof Blob) {
          setLruBlob(key, res);
          done(res);
        } else {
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

  async getOriginalReceiptImageBlob(receiptId: string): Promise<Blob | null> {
    if (!receiptId) return null;
    return getBlobAtKey(getOriginalReceiptImageKey(receiptId));
  },

  async getReceiptImageDataUrl(receiptId: string): Promise<string | null> {
    const blob = await this.getReceiptImageBlob(receiptId);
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
