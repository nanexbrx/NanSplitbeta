import { toBlob } from 'html-to-image';
import {
  buildPureImageShareData,
  createValidPngFile,
  triggerPngBlobDownload,
} from '../utils/qrisShare';

export interface ExportImageResult {
  dataUrl: string;
  blob: Blob | null;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Gagal membaca PNG hasil ekspor.'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Converts a DOM element to a high-resolution PNG Data URL and Blob with a single DOM capture pass.
 */
export async function captureElementToPng(
  element: HTMLElement,
  pixelRatio: number = 2
): Promise<ExportImageResult> {
  try {
    // Small delay to ensure all canvas/fonts/images in DOM are rendered
    await new Promise((resolve) => setTimeout(resolve, 60));

    const exportOptions = {
      pixelRatio,
      cacheBust: true,
      skipAutoScale: true,
      skipFonts: true, // Prevents html-to-image from accessing cross-origin Google Fonts stylesheets
      fontEmbedCSS: '',
    };

    const blob = await toBlob(element, exportOptions);
    if (!blob) {
      throw new Error('Gagal merender gambar PNG.');
    }
    const dataUrl = await blobToDataUrl(blob);

    return { dataUrl, blob };
  } catch (error) {
    console.error('Failed to capture element as PNG:', error);
    throw error;
  }
}

/**
 * Triggers a browser download for a data URL or Blob.
 */
export function downloadFile(dataUrl: string, fileName: string): void {
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

/**
 * Attempts to share the image via Web Share API (native mobile share sheet) as a pure image file,
 * falling back to triggering a valid PNG file download.
 */
export async function shareOrDownloadPng(
  element: HTMLElement,
  fileName: string,
  _title: string,
  _textDescription?: string
): Promise<{ shared: boolean; downloaded: boolean }> {
  try {
    const { dataUrl, blob } = await captureElementToPng(element, 2);

    if (blob && blob.size > 0) {
      const { file, blob: typedBlob, fileName: safeName } = createValidPngFile(blob, fileName);
      const shareData = buildPureImageShareData(file);

      if (
        typeof navigator !== 'undefined' &&
        typeof navigator.canShare === 'function' &&
        typeof navigator.share === 'function' &&
        navigator.canShare(shareData)
      ) {
        try {
          await navigator.share(shareData);
          return { shared: true, downloaded: false };
        } catch (shareErr: any) {
          if (shareErr?.name === 'AbortError') {
            return { shared: false, downloaded: false };
          }
          console.warn('Web Share failed, downloading file instead:', shareErr);
          triggerPngBlobDownload(typedBlob, safeName);
          return { shared: false, downloaded: true };
        }
      }

      triggerPngBlobDownload(typedBlob, safeName);
      return { shared: false, downloaded: true };
    }

    // Fallback: direct download
    downloadFile(dataUrl, fileName);
    return { shared: false, downloaded: true };
  } catch (err) {
    console.error('Error sharing/downloading PNG:', err);
    throw err;
  }
}
