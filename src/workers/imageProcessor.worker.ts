import {
  detectReceiptBoundaryFromRgba,
  enhanceProofInspectionPixels,
  processReceiptScanPixels,
  type DocumentOrientation,
  type ReceiptQuad,
} from '../services/receiptScannerEnhancer';
import type { ReceiptScanMode } from '../types';

type WorkerRequest =
  | {
      id: number;
      type: 'detect_boundary';
      buffer: ArrayBuffer;
      width: number;
      height: number;
    }
  | {
      id: number;
      type: 'process_scan';
      buffer: ArrayBuffer;
      workW: number;
      workH: number;
      mode: ReceiptScanMode;
      requestedQuad: ReceiptQuad | null;
      orientation?: DocumentOrientation | null;
    }
  | {
      id: number;
      type: 'enhance_proof';
      buffer: ArrayBuffer;
      width: number;
      height: number;
    };

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  if (!msg) return;

  try {
    if (msg.type === 'detect_boundary') {
      const pixels = new Uint8ClampedArray(msg.buffer);
      const result = detectReceiptBoundaryFromRgba(pixels, msg.width, msg.height);
      (self as unknown as Worker).postMessage({ id: msg.id, result });
      return;
    }

    if (msg.type === 'process_scan') {
      const srcRgba = new Uint8ClampedArray(msg.buffer);
      const out = processReceiptScanPixels(
        srcRgba,
        msg.workW,
        msg.workH,
        msg.mode,
        msg.requestedQuad,
        msg.orientation
      );
      if (out.ok && out.workPixels) {
        const buf = out.workPixels.buffer as ArrayBuffer;
        (self as unknown as Worker).postMessage(
          {
            id: msg.id,
            result: {
              ok: true,
              buffer: buf,
              outW: out.outW,
              outH: out.outH,
              wasCropped: out.wasCropped,
              wasDeskewed: out.wasDeskewed,
              usedQuad: out.usedQuad,
            },
          },
          [buf]
        );
      } else {
        (self as unknown as Worker).postMessage({
          id: msg.id,
          result: {
            ok: false,
            outW: out.outW,
            outH: out.outH,
            wasCropped: false,
            wasDeskewed: false,
            usedQuad: null,
          },
        });
      }
      return;
    }

    if (msg.type === 'enhance_proof') {
      const pixels = new Uint8ClampedArray(msg.buffer);
      const enhanced = enhanceProofInspectionPixels(pixels, msg.width, msg.height);
      const buf = enhanced.buffer as ArrayBuffer;
      (self as unknown as Worker).postMessage({ id: msg.id, result: buf }, [buf]);
    }
  } catch (err: any) {
    (self as unknown as Worker).postMessage({
      id: msg.id,
      error: err?.message || 'Worker image processing failed',
    });
  }
};
