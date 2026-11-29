import jsQR from 'jsqr';

/**
 * Decodes a QR code from an image File or Blob.
 */
function tryDecode(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, width: number, height: number): string | null {
  try {
    const imageData = ctx.getImageData(0, 0, width, height);
    // 1. Regular attempt
    const code = jsQR(imageData.data, imageData.width, imageData.height, {
      inversionAttempts: 'attemptBoth',
    });
    if (code && code.data && code.data.trim()) {
      return code.data.trim();
    }

    // 2. High-contrast thresholding pass
    const d = imageData.data;
    for (let i = 0; i < d.length; i += 4) {
      const gray = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114);
      const v = gray > 128 ? 255 : 0;
      d[i] = v;
      d[i + 1] = v;
      d[i + 2] = v;
    }
    const codeContrast = jsQR(d, width, height, {
      inversionAttempts: 'attemptBoth',
    });
    if (codeContrast && codeContrast.data && codeContrast.data.trim()) {
      return codeContrast.data.trim();
    }
  } catch {
    // Ignore canvas extraction errors
  }
  return null;
}

/**
 * Decodes a QR code from an image File or Blob with multi-scale support.
 */
async function loadDrawableForQr(
  file: File | Blob
): Promise<{ drawable: CanvasImageSource; width: number; height: number; cleanup: () => void } | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        drawable: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => {
          try {
            bitmap.close();
          } catch {}
        },
      };
    } catch {
      // Fall back to object URL + Image
    }
  }
  const objectUrl = URL.createObjectURL(file);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      resolve({
        drawable: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        cleanup: () => URL.revokeObjectURL(objectUrl),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(null);
    };
    img.src = objectUrl;
  });
}

export async function decodeQrFromImage(file: File | Blob): Promise<string | null> {
  const loaded = await loadDrawableForQr(file);
  if (!loaded) return null;

  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    const originalWidth = loaded.width;
    const originalHeight = loaded.height;
    const maxOrig = Math.max(originalWidth, originalHeight);

    // Deduplicate candidate dimensions so small images don't run identical passes twice
    const seenDims = new Set<string>();
    const candidateMaxSizes = [900, 1400, 600, maxOrig];

    for (const maxSize of candidateMaxSizes) {
      let targetW = originalWidth;
      let targetH = originalHeight;

      if (originalWidth > maxSize || originalHeight > maxSize) {
        const ratio = Math.min(maxSize / originalWidth, maxSize / originalHeight);
        targetW = Math.round(originalWidth * ratio);
        targetH = Math.round(originalHeight * ratio);
      }

      const dimKey = `${targetW}x${targetH}`;
      if (seenDims.has(dimKey)) continue;
      seenDims.add(dimKey);

      canvas.width = targetW;
      canvas.height = targetH;
      ctx.clearRect(0, 0, targetW, targetH);
      ctx.drawImage(loaded.drawable, 0, 0, targetW, targetH);

      const result = tryDecode(canvas, ctx, targetW, targetH);
      if (result) {
        return result;
      }
    }

    return null;
  } finally {
    loaded.cleanup();
  }
}
