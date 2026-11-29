import { toBlob } from 'html-to-image';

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
 * Attempts to share the image via Web Share API (native mobile share sheet),
 * falling back to triggering a file download.
 */
export async function shareOrDownloadPng(
  element: HTMLElement,
  fileName: string,
  title: string,
  textDescription?: string
): Promise<{ shared: boolean; downloaded: boolean }> {
  try {
    const { dataUrl, blob } = await captureElementToPng(element, 2);

    // Check if navigator.share supports sharing files
    if (
      blob &&
      typeof navigator !== 'undefined' &&
      navigator.canShare &&
      navigator.canShare({
        files: [new File([blob], fileName, { type: 'image/png' })],
      })
    ) {
      try {
        const file = new File([blob], fileName, { type: 'image/png' });
        await navigator.share({
          title,
          text: textDescription || title,
          files: [file],
        });
        return { shared: true, downloaded: false };
      } catch (shareErr: any) {
        // User aborted share sheet or cancelled
        if (shareErr.name !== 'AbortError') {
          console.warn('Web Share failed, downloading file instead:', shareErr);
          downloadFile(dataUrl, fileName);
          return { shared: false, downloaded: true };
        }
        return { shared: false, downloaded: false };
      }
    }

    // Fallback: direct download
    downloadFile(dataUrl, fileName);
    return { shared: false, downloaded: true };
  } catch (err) {
    console.error('Error sharing/downloading PNG:', err);
    throw err;
  }
}
