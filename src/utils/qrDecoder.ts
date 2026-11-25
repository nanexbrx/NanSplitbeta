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
export async function decodeQrFromImage(file: File | Blob): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          resolve(null);
          return;
        }

        const originalWidth = img.width;
        const originalHeight = img.height;

        // Candidate maximum dimensions for scanning
        const candidateMaxSizes = [900, 1400, 600, Math.max(originalWidth, originalHeight)];

        for (const maxSize of candidateMaxSizes) {
          let targetW = originalWidth;
          let targetH = originalHeight;

          if (originalWidth > maxSize || originalHeight > maxSize) {
            const ratio = Math.min(maxSize / originalWidth, maxSize / originalHeight);
            targetW = Math.round(originalWidth * ratio);
            targetH = Math.round(originalHeight * ratio);
          }

          canvas.width = targetW;
          canvas.height = targetH;
          ctx.clearRect(0, 0, targetW, targetH);
          ctx.drawImage(img, 0, 0, targetW, targetH);

          const result = tryDecode(canvas, ctx, targetW, targetH);
          if (result) {
            resolve(result);
            return;
          }
        }

        resolve(null);
      };
      img.onerror = () => resolve(null);
      img.src = reader.result as string;
    };
    reader.onerror = () => reject(new Error('Gagal membaca berkas gambar.'));
    reader.readAsDataURL(file);
  });
}
