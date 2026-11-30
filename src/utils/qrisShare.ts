export interface QrisShareFileResult {
  file: File;
  blob: Blob;
  fileName: string;
}

export type QrisNativeShareOutcome =
  | { status: 'shared' }
  | { status: 'aborted' }
  | { status: 'activation_expired'; reason: string }
  | { status: 'unsupported'; reason: string }
  | { status: 'failed'; reason: string };

/**
 * Generates a clean ASCII filename with an explicit .png extension.
 * Example: QRIS-NanSplit-Adnan-50000.png
 */
export function buildQrisShareFileName(memberName?: string | null, amount?: number | null): string {
  const cleanName = (memberName || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);

  const safeAmount =
    typeof amount === 'number' && Number.isFinite(amount) && amount > 0
      ? String(Math.round(amount))
      : '';

  const parts = ['QRIS-NanSplit'];
  if (cleanName) parts.push(cleanName);
  if (safeAmount) parts.push(safeAmount);
  return `${parts.join('-')}.png`;
}

/**
 * Normalizes any PNG Blob into a non-empty typed `image/png` Blob and `File`.
 */
export function createValidPngFile(blob: Blob, fileName: string): QrisShareFileResult {
  if (!blob || blob.size <= 0) {
    throw new Error('Gambar QRIS PNG kosong atau gagal dibuat.');
  }
  const safeName = fileName.toLowerCase().endsWith('.png') ? fileName : `${fileName}.png`;
  const normalizedBlob =
    blob.type === 'image/png' ? blob : new Blob([blob], { type: 'image/png' });

  const file = new File([normalizedBlob], safeName, {
    type: 'image/png',
    lastModified: Date.now(),
  });

  return {
    file,
    blob: normalizedBlob,
    fileName: safeName,
  };
}

/**
 * Builds the Web Share payload containing ONLY the single image File.
 *
 * Critical iOS Safari / WKWebView behavior:
 * Passing `text`, `title`, or `url` alongside `files` causes UIActivityViewController
 * to bundle an NSString item alongside UIImage, which breaks iOS bank/e-wallet
 * Share Extensions whose NSExtensionActivationRule requires exactly 1 image and 0 text/URLs.
 */
export function buildPureImageShareData(file: File): { files: [File] } {
  return { files: [file] };
}

export function canNavigatorSharePureFile(
  file: File,
  nav: {
    share?: (data: ShareData) => Promise<void>;
    canShare?: (data?: ShareData) => boolean;
  } | undefined = typeof navigator !== 'undefined' ? navigator : undefined
): boolean {
  if (!nav || typeof nav.share !== 'function' || typeof nav.canShare !== 'function') {
    return false;
  }
  try {
    return Boolean(nav.canShare(buildPureImageShareData(file)));
  } catch {
    return false;
  }
}

/**
 * Invokes native file sharing with ONLY `{ files: [file] }` and classifies the result accurately
 * so UI never reports false success or silently conflates user cancellation / activation loss.
 */
export async function shareImageFileNatively(
  file: File,
  nav: {
    share?: (data: ShareData) => Promise<void>;
    canShare?: (data?: ShareData) => boolean;
  } | undefined = typeof navigator !== 'undefined' ? navigator : undefined
): Promise<QrisNativeShareOutcome> {
  if (!canNavigatorSharePureFile(file, nav) || !nav?.share) {
    return {
      status: 'unsupported',
      reason: 'Browser ini belum mendukung berbagi file gambar langsung lewat menu Share.',
    };
  }

  try {
    await nav.share(buildPureImageShareData(file));
    return { status: 'shared' };
  } catch (err: any) {
    const errName = String(err?.name || '');
    const errMsg = String(err?.message || '');
    if (errName === 'AbortError') {
      return { status: 'aborted' };
    }
    if (errName === 'NotAllowedError') {
      return {
        status: 'activation_expired',
        reason:
          'Izin tap Share sempat kedaluwarsa saat menyiapkan gambar. Gambar kini sudah siap — ketuk sekali lagi untuk membuka Share.',
      };
    }
    return {
      status: 'failed',
      reason: errMsg || 'Gagal membuka menu Share untuk file gambar.',
    };
  }
}

/**
 * Triggers a clean Blob PNG file download (revoking object URL safely after 10s for mobile Safari).
 */
export function triggerPngBlobDownload(blob: Blob, fileName: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const safeName = fileName.toLowerCase().endsWith('.png') ? fileName : `${fileName}.png`;
  const normalizedBlob =
    blob.type === 'image/png' ? blob : new Blob([blob], { type: 'image/png' });
  const objectUrl = URL.createObjectURL(normalizedBlob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = safeName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => {
    try {
      URL.revokeObjectURL(objectUrl);
    } catch {}
  }, 10000);
}

export function isLikelyIosDevice(userAgent?: string, platform?: string, maxTouchPoints?: number): boolean {
  const ua = userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  const plat = platform ?? (typeof navigator !== 'undefined' ? navigator.platform : '');
  const touch = maxTouchPoints ?? (typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0);
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  if (plat === 'MacIntel' && (touch || 0) > 1) return true;
  return false;
}
