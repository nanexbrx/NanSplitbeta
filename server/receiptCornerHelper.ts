export interface NormalizedPoint2D {
  x: number;
  y: number;
}

export interface NormalizedReceiptQuad {
  tl: NormalizedPoint2D;
  tr: NormalizedPoint2D;
  br: NormalizedPoint2D;
  bl: NormalizedPoint2D;
}

export interface ReceiptQualityIssues {
  isTilted: boolean;
  isFoldedOrWrinkled: boolean;
  isBlurry: boolean;
  hasUnevenLightingOrShadow: boolean;
  hasFingerOutsideEdge: boolean;
  hasFingerCoveringText: boolean;
  occludedTextWarning: string;
}

export type DocumentOrientation =
  | 'portrait'
  | 'landscape'
  | 'rotated_90'
  | 'rotated_180'
  | 'rotated_270'
  | 'skewed';

export interface AiReceiptCornerDetectionResult {
  detectionStatus: 'detected' | 'full_frame_digital' | 'uncertain';
  detected: boolean;
  confidence: number;
  documentOrientation: DocumentOrientation;
  corners: NormalizedReceiptQuad | null;
  /** Corners come from the bounding box, because the paper edges were not clear enough */
  isApproximate: boolean;
  /** How many receipts are in the photo. Null when the AI did not say. */
  receiptCount: number | null;
  qualityIssues: ReceiptQualityIssues;
  notes: string;
}

/**
 * Short on purpose, and used without a response schema: a deep schema made flash-lite take 13-25s,
 * so detection often timed out and the photo was never cropped.
 */
export const RECEIPT_LOCATOR_PROMPT = `Locate ONE purchase receipt (or handwritten bill / order sheet) in this photo.
The photo may be cluttered: plates, phones, hands, bags, menus, cards, other papers. Ignore all of them.
A receipt lists bought items with prices and usually a total. If there are several receipts, pick the most complete and readable one, preferring the largest.

Return ONLY this JSON:
{"receiptCount":1,"box_2d":[ymin,xmin,ymax,xmax],"topLeft":{"x":0.0,"y":0.0},"topRight":{"x":0.0,"y":0.0},"bottomRight":{"x":0.0,"y":0.0},"bottomLeft":{"x":0.0,"y":0.0},"edgesClear":true,"confidence":0.95,"screenshot":false,"textRotation":0,"coveredText":""}

- receiptCount: number of separate receipts visible. 0 when there is none; then box_2d and all corners are null.
- box_2d: integers 0-1000. Tight box around the whole chosen receipt. Always give it when there is a receipt, even if edges are folded, blurry, cut off, covered or the same color as the table. Include every line of printed text.
- topLeft, topRight, bottomRight, bottomLeft: the exact 4 outer physical corners of the paper, x from left and y from top, decimals 0.0-1.0. On tilted paper each corner lies on a different side of box_2d. Never the corners of box_2d itself or of a printed frame inside the paper. Use null when you cannot see where the paper ends.
- edgesClear: false when any corner is a guess.
- confidence: 0-1, how sure you are that this is the receipt and that no printed text is left out.
- screenshot: true only for a digital receipt that already fills the whole image.
- textRotation: how far the text is turned clockwise from upright: 0, 90, 180 or 270.
- coveredText: in Indonesian, which part of the text is hidden by a finger or object. Empty when nothing is.`;

/** Turns the compact answer of RECEIPT_LOCATOR_PROMPT into the field names used below */
function expandCompactAnswer(obj: Record<string, any>): Record<string, any> {
  if (!('box_2d' in obj) && !('receiptCount' in obj)) return obj;
  const coveredText = typeof obj.coveredText === 'string' ? obj.coveredText.trim() : '';
  const rotation = Number(obj.textRotation) || 0;
  return {
    ...obj,
    detectionStatus: obj.screenshot === true ? 'full_frame_digital' : obj.receiptCount === 0 ? 'uncertain' : 'detected',
    documentOrientation: [90, 180, 270].includes(rotation) ? `rotated_${rotation}` : undefined,
    qualityIssues: { hasFingerCoveringText: coveredText.length > 0, occludedTextWarning: coveredText },
  };
}

function parseBox2d(raw: unknown): NormalizedReceiptQuad | null {
  if (!Array.isArray(raw)) return null;
  if (Array.isArray(raw[0])) {
    // One box per receipt: use the largest
    const boxes = raw.map(parseBox2d).filter((b): b is NormalizedReceiptQuad => b !== null);
    const size = (b: NormalizedReceiptQuad) => quadArea([b.tl, b.tr, b.br, b.bl]);
    return boxes.sort((a, b) => size(b) - size(a))[0] ?? null;
  }
  if (raw.length !== 4) return null;
  const values = raw.map(Number);
  // The model sometimes answers in 0-1 instead of 0-1000
  const scale = Math.max(...values) <= 1.05 ? 1 : 1000;
  const [y0, x0, y1, x1] = values.map((v) => v / scale);
  if (![y0, x0, y1, x1].every((v) => Number.isFinite(v) && v >= 0 && v <= 1.001)) return null;
  // A little room, so text near an unclear edge is never cut off
  const px = Math.abs(x1 - x0) * 0.03;
  const py = Math.abs(y1 - y0) * 0.03;
  const left = clamp01(Math.min(x0, x1) - px);
  const right = clamp01(Math.max(x0, x1) + px);
  const top = clamp01(Math.min(y0, y1) - py);
  const bottom = clamp01(Math.max(y0, y1) + py);
  if (right - left < MIN_SIDE || bottom - top < MIN_SIDE) return null;
  return {
    tl: { x: left, y: top },
    tr: { x: right, y: top },
    br: { x: right, y: bottom },
    bl: { x: left, y: bottom },
  };
}

/**
 * Paper seen from an angle keeps opposite sides close in length. When they differ a lot, a corner is
 * misplaced and the crop would cut off text.
 */
function looksLikePaper(q: NormalizedReceiptQuad): boolean {
  const side = (a: NormalizedPoint2D, b: NormalizedPoint2D) => Math.hypot(a.x - b.x, a.y - b.y);
  const similar = (a: number, b: number) => Math.min(a, b) / Math.max(a, b) >= 0.62;
  return similar(side(q.tl, q.tr), side(q.bl, q.br)) && similar(side(q.tl, q.bl), side(q.tr, q.br));
}

/** The corners must describe the same thing as the box. If not, one of them is wrong. */
function cornersMatchBox(q: NormalizedReceiptQuad, box: NormalizedReceiptQuad): boolean {
  const xs = [q.tl.x, q.tr.x, q.br.x, q.bl.x];
  const ys = [q.tl.y, q.tr.y, q.br.y, q.bl.y];
  const l = Math.min(...xs);
  const r = Math.max(...xs);
  const t = Math.min(...ys);
  const b = Math.max(...ys);
  const overlap =
    Math.max(0, Math.min(r, box.tr.x) - Math.max(l, box.tl.x)) *
    Math.max(0, Math.min(b, box.bl.y) - Math.max(t, box.tl.y));
  const union = (r - l) * (b - t) + (box.tr.x - box.tl.x) * (box.bl.y - box.tl.y) - overlap;
  return union > 0 && overlap / union >= 0.75;
}

/** A narrow receipt photographed from far away is still a receipt */
const MIN_AREA = 0.012;
const MIN_SIDE = 0.035;

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function cross2D(a: NormalizedPoint2D, b: NormalizedPoint2D, c: NormalizedPoint2D): number {
  return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
}

function quadArea(pts: NormalizedPoint2D[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const p1 = pts[i];
    const p2 = pts[(i + 1) % pts.length];
    sum += p1.x * p2.y - p2.x * p1.y;
  }
  return Math.abs(sum) * 0.5;
}

function cornerAngleDeg(
  prev: NormalizedPoint2D,
  curr: NormalizedPoint2D,
  next: NormalizedPoint2D
): number {
  const v1x = prev.x - curr.x;
  const v1y = prev.y - curr.y;
  const v2x = next.x - curr.x;
  const v2y = next.y - curr.y;
  const m1 = Math.hypot(v1x, v1y);
  const m2 = Math.hypot(v2x, v2y);
  if (m1 < 1e-6 || m2 < 1e-6) return 0;
  const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (m1 * m2)));
  return (Math.acos(cos) * 180) / Math.PI;
}

function orderNormalizedQuad(pts: NormalizedPoint2D[]): NormalizedReceiptQuad {
  const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) * 0.25;
  const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) * 0.25;
  const sorted = [...pts].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)
  );
  // Start at top-left (smallest x + y)
  let tlIdx = 0;
  let minSum = Infinity;
  for (let i = 0; i < 4; i++) {
    const s = sorted[i].x + sorted[i].y;
    if (s < minSum) {
      minSum = s;
      tlIdx = i;
    }
  }
  const ordered = [
    sorted[tlIdx],
    sorted[(tlIdx + 1) % 4],
    sorted[(tlIdx + 2) % 4],
    sorted[(tlIdx + 3) % 4],
  ];
  return {
    tl: ordered[0],
    tr: ordered[1],
    br: ordered[2],
    bl: ordered[3],
  };
}

function validateNormalizedQuad(q: NormalizedReceiptQuad): boolean {
  const pts = [q.tl, q.tr, q.br, q.bl];
  const area = quadArea(pts);
  if (!Number.isFinite(area) || area < MIN_AREA || area > 0.99) {
    return false;
  }

  // Strictly convex with non-degenerate winding
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const cp = cross2D(pts[i], pts[(i + 1) % 4], pts[(i + 2) % 4]);
    if (Math.abs(cp) < 1e-4) return false;
    const s = cp > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }

  for (let i = 0; i < 4; i++) {
    const ang = cornerAngleDeg(pts[(i + 3) % 4], pts[i], pts[(i + 1) % 4]);
    if (ang < 22 || ang > 160) return false;
  }

  const minSide = Math.min(
    Math.hypot(q.tr.x - q.tl.x, q.tr.y - q.tl.y),
    Math.hypot(q.br.x - q.tr.x, q.br.y - q.tr.y),
    Math.hypot(q.bl.x - q.br.x, q.bl.y - q.br.y),
    Math.hypot(q.tl.x - q.bl.x, q.tl.y - q.bl.y)
  );
  return minSide >= MIN_SIDE;
}

function parseRawPoint(rawPt: any): NormalizedPoint2D | null {
  if (!rawPt || typeof rawPt !== 'object') return null;
  const x = Number(rawPt.x);
  const y = Number(rawPt.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

const VALID_ORIENTATIONS = new Set<DocumentOrientation>([
  'portrait',
  'landscape',
  'rotated_90',
  'rotated_180',
  'rotated_270',
  'skewed',
]);

function normalizeDocumentOrientation(
  rawOrientation: unknown,
  corners: NormalizedReceiptQuad | null,
  isTilted: boolean
): DocumentOrientation {
  const raw = typeof rawOrientation === 'string' ? rawOrientation.trim().toLowerCase() : '';
  if (VALID_ORIENTATIONS.has(raw as DocumentOrientation)) {
    return raw as DocumentOrientation;
  }
  if (raw === '90' || raw === 'cw_90' || raw === 'clockwise_90') return 'rotated_90';
  if (raw === '180' || raw === 'upside_down') return 'rotated_180';
  if (raw === '270' || raw === 'ccw_90' || raw === 'counterclockwise_90') return 'rotated_270';
  if (corners) {
    const avgW =
      (Math.hypot(corners.tr.x - corners.tl.x, corners.tr.y - corners.tl.y) +
        Math.hypot(corners.br.x - corners.bl.x, corners.br.y - corners.bl.y)) *
      0.5;
    const avgH =
      (Math.hypot(corners.bl.x - corners.tl.x, corners.bl.y - corners.tl.y) +
        Math.hypot(corners.br.x - corners.tr.x, corners.br.y - corners.tr.y)) *
      0.5;
    if (isTilted) return 'skewed';
    return avgW > avgH * 1.15 ? 'landscape' : 'portrait';
  }
  return isTilted ? 'skewed' : 'portrait';
}

/**
 * Pure validator/normalizer for Gemini Vision receipt corner & quality detection output.
 * Handles 0..1 normalized coordinates, optional 0..100 percentages, arbitrary corner order,
 * convexity/area validation, document orientation, and safe uncertainty downgrade.
 */
export function normalizeAiCornerDetectionResult(raw: unknown): AiReceiptCornerDetectionResult {
  const obj = expandCompactAnswer(raw && typeof raw === 'object' ? (raw as Record<string, any>) : {});
  const rawCount = Number(obj.receiptCount);
  const receiptCount =
    obj.receiptCount != null && Number.isFinite(rawCount) ? Math.max(0, Math.round(rawCount)) : null;

  const rawIssues =
    obj.qualityIssues && typeof obj.qualityIssues === 'object' ? obj.qualityIssues : {};
  const hasFingerCoveringText = Boolean(rawIssues.hasFingerCoveringText);
  const rawOccludedWarn =
    typeof rawIssues.occludedTextWarning === 'string'
      ? rawIssues.occludedTextWarning.trim().slice(0, 260)
      : '';
  const qualityIssues: ReceiptQualityIssues = {
    isTilted: Boolean(rawIssues.isTilted),
    isFoldedOrWrinkled: Boolean(rawIssues.isFoldedOrWrinkled),
    isBlurry: Boolean(rawIssues.isBlurry),
    hasUnevenLightingOrShadow: Boolean(rawIssues.hasUnevenLightingOrShadow),
    hasFingerOutsideEdge: Boolean(rawIssues.hasFingerOutsideEdge),
    hasFingerCoveringText,
    occludedTextWarning: hasFingerCoveringText
      ? rawOccludedWarn ||
        'Sebagian teks struk terlihat tertutup jari/objek. Periksa kembali item & total atau ambil ulang foto tanpa menutup tulisan.'
      : '',
  };

  let confidence = Number(obj.confidence);
  if (!Number.isFinite(confidence)) {
    confidence = 0;
  } else if (confidence > 1 && confidence <= 100) {
    confidence = confidence / 100;
  }
  confidence = clamp01(confidence);

  const rawStatus = typeof obj.detectionStatus === 'string' ? obj.detectionStatus.trim() : '';
  const notes = typeof obj.notes === 'string' ? obj.notes.trim().slice(0, 240) : '';

  if (rawStatus === 'full_frame_digital') {
    return {
      detectionStatus: 'full_frame_digital',
      detected: false,
      confidence,
      documentOrientation: normalizeDocumentOrientation(
        obj.documentOrientation,
        null,
        qualityIssues.isTilted
      ),
      corners: null,
      isApproximate: false,
      receiptCount,
      qualityIssues,
      notes,
    };
  }

  const pTl = parseRawPoint(obj.topLeft);
  const pTr = parseRawPoint(obj.topRight);
  const pBr = parseRawPoint(obj.bottomRight);
  const pBl = parseRawPoint(obj.bottomLeft);

  let normalizedCorners: NormalizedReceiptQuad | null = null;
  if (pTl && pTr && pBr && pBl) {
    const rawArr = [pTl, pTr, pBr, pBl];
    const maxCoord = Math.max(...rawArr.flatMap((p) => [Math.abs(p.x), Math.abs(p.y)]));
    const scale =
      maxCoord > 100.5 && maxCoord <= 1005
        ? 0.001
        : maxCoord > 1.05 && maxCoord <= 100.5
          ? 0.01
          : 1;
    if (maxCoord <= 1005) {
      const scaled = rawArr.map((p) => ({
        x: clamp01(p.x * scale),
        y: clamp01(p.y * scale),
      }));
      const ordered = orderNormalizedQuad(scaled);
      if (validateNormalizedQuad(ordered)) {
        normalizedCorners = ordered;
      }
    }
  }

  const box = parseBox2d(obj.box_2d ?? obj.box ?? obj.boundingBox);
  const cornersUsable =
    normalizedCorners !== null &&
    obj.edgesClear !== false &&
    confidence >= 0.58 &&
    (!box || (looksLikePaper(normalizedCorners) && cornersMatchBox(normalizedCorners, box)));
  const isApproximate = !cornersUsable && box !== null;
  if (isApproximate) normalizedCorners = box;

  const wantsDetected =
    rawStatus === 'detected' || (rawStatus === '' && obj.detected === true);

  if (wantsDetected && normalizedCorners && confidence >= 0.35) {
    return {
      detectionStatus: 'detected',
      detected: true,
      confidence,
      documentOrientation: normalizeDocumentOrientation(
        obj.documentOrientation,
        normalizedCorners,
        qualityIssues.isTilted
      ),
      corners: normalizedCorners,
      isApproximate,
      receiptCount,
      qualityIssues,
      notes,
    };
  }

  return {
    detectionStatus: 'uncertain',
    detected: false,
    confidence: normalizedCorners ? confidence : Math.min(confidence, 0.35),
    documentOrientation: normalizeDocumentOrientation(
      obj.documentOrientation,
      normalizedCorners,
      qualityIssues.isTilted
    ),
    corners: null,
    isApproximate: false,
    receiptCount,
    qualityIssues,
    // Coordinates only, to see why an answer could not be used
    notes: notes || JSON.stringify({ box: obj.box_2d, tl: obj.topLeft, br: obj.bottomRight }).slice(0, 240),
  };
}
