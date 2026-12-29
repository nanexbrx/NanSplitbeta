import {
  MAX_STORAGE_IMAGE_BYTES,
  blobToDataUrl,
  compressImageToJpegLimit,
} from './receiptImageStore';
import type { ReceiptScanMode } from '../types';
import type {
  AiReceiptCornerDetectionResult,
  DocumentOrientation,
  NormalizedReceiptQuad,
  ReceiptQualityIssues,
} from '../../server/receiptCornerHelper';

export type {
  AiReceiptCornerDetectionResult,
  DocumentOrientation,
  NormalizedReceiptQuad,
  ReceiptQualityIssues,
};

export interface Point2D {
  x: number;
  y: number;
}

export interface ReceiptQuad {
  tl: Point2D;
  tr: Point2D;
  br: Point2D;
  bl: Point2D;
}

export interface QuadValidationResult {
  valid: boolean;
  areaRatio: number;
  reason?: string;
}

export interface BoundaryDetectionOutput {
  quad: ReceiptQuad | null;
  rawQuad: ReceiptQuad | null;
  isAlreadyTightFrame: boolean;
  paperCoverageRatio: number;
  confidence: number;
  method: 'multi_cue_contour' | 'tight_frame' | 'none';
}

export interface ReceiptScanProcessResult {
  status: 'enhanced' | 'original_fallback' | 'unprocessed';
  scanMode: ReceiptScanMode;
  primaryBlob: Blob;
  primaryDataUrl: string;
  primarySizeBytes: number;
  originalBlob: Blob;
  originalDataUrl: string;
  originalSizeBytes: number;
  wasCropped: boolean;
  wasDeskewed: boolean;
  usedQuad: ReceiptQuad | null;
  detectedQuad: ReceiptQuad | null;
  detectionConfidence: number;
  documentOrientation?: DocumentOrientation;
  width: number;
  height: number;
  reason?: string;
}

export interface ReceiptScanDraft {
  workW: number;
  workH: number;
  srcRgba: Uint8ClampedArray;
  originalBlob: Blob;
  originalDataUrl: string;
  originalSizeBytes: number;
  detectedQuad: ReceiptQuad | null;
  rawDetectedQuad: ReceiptQuad | null;
  editableDefaultQuad: ReceiptQuad;
  isAlreadyTightFrame: boolean;
  detectionConfidence: number;
  detectionSource: 'gemini_vision' | 'local_contour' | 'tight_frame' | 'full_frame_fallback';
  documentOrientation?: DocumentOrientation;
  aiQualityIssues?: ReceiptQualityIssues;
  lowConfidenceWarning?: string | null;
  sourcePreviewDataUrl: string;
  /** Tepi struk tidak jelas, jadi potongannya kotak perkiraan AI */
  isApproximateCrop?: boolean;
  /** Banyaknya struk di foto menurut AI */
  receiptCount?: number | null;
  /** Bagian struk dari foto asli, lebih tajam daripada srcRgba. Hanya untuk potongan otomatis. */
  detail?: { rgba: Uint8ClampedArray; w: number; h: number; quad: ReceiptQuad };
}

export interface EnhancementMetrics {
  meanPaperLuma: number;
  meanInkLuma: number;
  paperUniformityStd: number;
  inkPaperContrast: number;
  paperRatio: number;
  inkRatio: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function polygonArea(pts: Point2D[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const p1 = pts[i];
    const p2 = pts[(i + 1) % pts.length];
    sum += p1.x * p2.y - p2.x * p1.y;
  }
  return Math.abs(sum) * 0.5;
}

function crossProduct(a: Point2D, b: Point2D, c: Point2D): number {
  return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
}

function cornerAngleDeg(prev: Point2D, curr: Point2D, next: Point2D): number {
  const v1x = prev.x - curr.x;
  const v1y = prev.y - curr.y;
  const v2x = next.x - curr.x;
  const v2y = next.y - curr.y;
  const mag1 = Math.hypot(v1x, v1y);
  const mag2 = Math.hypot(v2x, v2y);
  if (mag1 < 1e-3 || mag2 < 1e-3) return 0;
  const cos = clamp((v1x * v2x + v1y * v2y) / (mag1 * mag2), -1, 1);
  return (Math.acos(cos) * 180) / Math.PI;
}

export function validateReceiptQuad(
  quad: ReceiptQuad,
  imgW: number,
  imgH: number,
  options?: { allowFullFrame?: boolean }
): QuadValidationResult {
  if (imgW <= 0 || imgH <= 0) {
    return { valid: false, areaRatio: 0, reason: 'Invalid image dimensions' };
  }
  const pts = [quad.tl, quad.tr, quad.br, quad.bl];
  const totalArea = imgW * imgH;
  const quadArea = polygonArea(pts);
  const areaRatio = quadArea / totalArea;

  // Contour guesses must be large to be believed. A choice by the AI or the user may be small.
  const chosen = Boolean(options?.allowFullFrame);
  if (areaRatio < (chosen ? 0.012 : 0.12)) {
    return { valid: false, areaRatio, reason: 'Detected region too small' };
  }
  if (!options?.allowFullFrame && areaRatio > 0.965) {
    return { valid: false, areaRatio, reason: 'Receipt already covers full frame' };
  }

  // Must be strictly convex with consistent winding
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const cp = crossProduct(pts[i], pts[(i + 1) % 4], pts[(i + 2) % 4]);
    if (Math.abs(cp) < 1) {
      return { valid: false, areaRatio, reason: 'Degenerate collinear corner' };
    }
    const s = cp > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) {
      return { valid: false, areaRatio, reason: 'Non-convex quadrilateral' };
    }
  }

  for (let i = 0; i < 4; i++) {
    const angle = cornerAngleDeg(pts[(i + 3) % 4], pts[i], pts[(i + 1) % 4]);
    if (angle < 34 || angle > 146) {
      return { valid: false, areaRatio, reason: `Extreme corner angle (${Math.round(angle)}°)` };
    }
  }

  const topW = dist(quad.tl, quad.tr);
  const botW = dist(quad.bl, quad.br);
  const leftH = dist(quad.tl, quad.bl);
  const rightH = dist(quad.tr, quad.br);

  const minSide = Math.min(imgW, imgH) * (chosen ? 0.035 : 0.16);
  if (topW < minSide || botW < minSide || leftH < minSide || rightH < minSide) {
    return { valid: false, areaRatio, reason: 'Quad edge too narrow' };
  }

  return { valid: true, areaRatio };
}

export function orderQuadCorners(pts: Point2D[]): ReceiptQuad {
  const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
  // Sort clockwise around centroid in screen coordinates (x right, y down)
  const sorted = [...pts].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  // Pick TL as vertex with minimum (x + y)
  let tlIdx = 0;
  let bestSum = Infinity;
  for (let i = 0; i < 4; i++) {
    const sum = sorted[i].x + sorted[i].y;
    if (sum < bestSum) {
      bestSum = sum;
      tlIdx = i;
    }
  }
  return {
    tl: sorted[tlIdx],
    tr: sorted[(tlIdx + 1) % 4],
    br: sorted[(tlIdx + 2) % 4],
    bl: sorted[(tlIdx + 3) % 4],
  };
}

/**
 * Preserves the user's explicit Kiri Atas (tl) corner anchor from manual corner editing
 * while ensuring valid clockwise [tl -> tr -> br -> bl] winding so tilted receipts never flip 90°.
 */
export function preserveAnchorOrderQuad(quad: ReceiptQuad): ReceiptQuad {
  const areaSigned =
    crossProduct(quad.tl, quad.tr, quad.br) + crossProduct(quad.tl, quad.br, quad.bl);
  // In screen coords (x right, y down), crossProduct > 0 means clockwise (tl -> tr -> br)
  if (areaSigned < 0) {
    return { tl: quad.tl, tr: quad.bl, br: quad.br, bl: quad.tr };
  }
  return { tl: quad.tl, tr: quad.tr, br: quad.br, bl: quad.bl };
}

export function expandQuadWithSafetyMargin(
  quad: ReceiptQuad,
  imgW: number,
  imgH: number,
  marginRatio = 0.025
): ReceiptQuad {
  const cx = (quad.tl.x + quad.tr.x + quad.br.x + quad.bl.x) * 0.25;
  const cy = (quad.tl.y + quad.tr.y + quad.br.y + quad.bl.y) * 0.25;
  const expand = (p: Point2D): Point2D => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const len = Math.hypot(dx, dy) || 1;
    const padPx = Math.max(3, Math.min(imgW, imgH) * marginRatio);
    return {
      x: clamp(p.x + dx * marginRatio + (dx / len) * padPx * 0.28, 0, imgW - 1),
      y: clamp(p.y + dy * marginRatio + (dy / len) * padPx * 0.28, 0, imgH - 1),
    };
  };
  return {
    tl: expand(quad.tl),
    tr: expand(quad.tr),
    br: expand(quad.br),
    bl: expand(quad.bl),
  };
}

export function scaleQuad(quad: ReceiptQuad, scaleX: number, scaleY: number, maxW: number, maxH: number): ReceiptQuad {
  const mapPt = (p: Point2D): Point2D => ({
    x: clamp(p.x * scaleX, 0, maxW - 1),
    y: clamp(p.y * scaleY, 0, maxH - 1),
  });
  return {
    tl: mapPt(quad.tl),
    tr: mapPt(quad.tr),
    br: mapPt(quad.br),
    bl: mapPt(quad.bl),
  };
}

export function makeDefaultInsetQuad(w: number, h: number, insetRatio = 0.04): ReceiptQuad {
  const ix = Math.round(w * insetRatio);
  const iy = Math.round(h * insetRatio);
  return {
    tl: { x: ix, y: iy },
    tr: { x: Math.max(ix + 10, w - 1 - ix), y: iy },
    br: { x: Math.max(ix + 10, w - 1 - ix), y: Math.max(iy + 10, h - 1 - iy) },
    bl: { x: ix, y: Math.max(iy + 10, h - 1 - iy) },
  };
}

function solveLinear8x8(A: number[][], b: number[]): number[] | null {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(M[r][col]);
      if (val > maxVal) {
        maxVal = val;
        pivotRow = r;
      }
    }
    if (maxVal < 1e-9) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const pivot = M[col][col];
    for (let c = col; c <= n; c++) M[col][c] /= pivot;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (factor === 0) continue;
      for (let c = col; c <= n; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }
  return M.map((row) => row[n]);
}

export function computeInverseHomography(
  srcQuad: ReceiptQuad,
  dstW: number,
  dstH: number
): number[] | null {
  const dstPts: Point2D[] = [
    { x: 0, y: 0 },
    { x: dstW - 1, y: 0 },
    { x: dstW - 1, y: dstH - 1 },
    { x: 0, y: dstH - 1 },
  ];
  const srcPts: Point2D[] = [srcQuad.tl, srcQuad.tr, srcQuad.br, srcQuad.bl];

  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const dx = dstPts[i].x;
    const dy = dstPts[i].y;
    const sx = srcPts[i].x;
    const sy = srcPts[i].y;
    A.push([dx, dy, 1, 0, 0, 0, -sx * dx, -sx * dy]);
    b.push(sx);
    A.push([0, 0, 0, dx, dy, 1, -sy * dx, -sy * dy]);
    b.push(sy);
  }
  const h = solveLinear8x8(A, b);
  if (!h) return null;
  return [...h, 1];
}

// Andrew's Monotone Chain Convex Hull (O(N log N))
function convexHull(points: Point2D[]): Point2D[] {
  if (points.length <= 3) return [...points];
  const pts = [...points].sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
  const cross = (o: Point2D, a: Point2D, b: Point2D) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Point2D[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Point2D[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function pointToSegmentDist(p: Point2D, a: Point2D, b: Point2D): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-6) return dist(p, a);
  const t = clamp(((p.x - a.x) * vx + (p.y - a.y) * vy) / lenSq, 0, 1);
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

function fitLineTLS(pts: Point2D[]): { a: number; b: number; c: number } | null {
  if (pts.length < 3) return null;
  let mx = 0;
  let my = 0;
  for (const p of pts) {
    mx += p.x;
    my += p.y;
  }
  mx /= pts.length;
  my /= pts.length;

  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of pts) {
    const dx = p.x - mx;
    const dy = p.y - my;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  // Normal corresponds to eigenvector with smallest eigenvalue
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  // Tangent is (cos(theta), sin(theta)); Normal is (-sin(theta), cos(theta))
  const nx = -Math.sin(theta);
  const ny = Math.cos(theta);
  const c = -(nx * mx + ny * my);
  return { a: nx, b: ny, c };
}

function intersectLines(
  l1: { a: number; b: number; c: number },
  l2: { a: number; b: number; c: number }
): Point2D | null {
  const det = l1.a * l2.b - l2.a * l1.b;
  if (Math.abs(det) < 1e-5) return null;
  const x = (l1.b * l2.c - l2.b * l1.c) / det;
  const y = (l1.c * l2.a - l2.c * l1.a) / det;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

/**
 * Deterministic RANSAC + inlier-only TLS line fitter:
 * Ignores finger notches, curled wave bulges, and corner clutter when fitting straight receipt borders.
 */
function fitLineRobustRansacTLS(
  pts: Point2D[],
  inlierTol: number
): { a: number; b: number; c: number } | null {
  if (pts.length < 3) return null;
  if (pts.length < 7) return fitLineTLS(pts);

  const n = pts.length;
  const maxSamples = Math.min(28, n);
  const step = Math.max(1, Math.floor(n / maxSamples));

  let bestScore = -1;
  let bestLine: { a: number; b: number; c: number } | null = null;

  for (let i = 0; i < n; i += step) {
    const p1 = pts[i];
    for (let j = i + Math.max(2, Math.floor(n / 6)); j < n; j += step) {
      const p2 = pts[j];
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const len = Math.hypot(dx, dy);
      if (len < 6) continue;
      const nx = -dy / len;
      const ny = dx / len;
      const c = -(nx * p1.x + ny * p1.y);

      let score = 0;
      for (let k = 0; k < n; k++) {
        const d = Math.abs(nx * pts[k].x + ny * pts[k].y + c);
        if (d <= inlierTol) {
          score += 1 - (d / inlierTol) * 0.45;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestLine = { a: nx, b: ny, c };
      }
    }
  }

  if (!bestLine) return fitLineTLS(pts);

  const inliers: Point2D[] = [];
  for (const p of pts) {
    const d = Math.abs(bestLine.a * p.x + bestLine.b * p.y + bestLine.c);
    if (d <= inlierTol * 1.15) {
      inliers.push(p);
    }
  }
  return inliers.length >= 4 ? fitLineTLS(inliers) || bestLine : fitLineTLS(pts);
}

/**
 * Extracts the best 4-corner quadrilateral from a convex hull + boundary points
 * via alternating area maximization followed by Total Least Squares edge-line intersection.
 */
function fitQuadFromBoundaryPoints(
  boundaryPts: Point2D[],
  w: number,
  h: number
): ReceiptQuad | null {
  if (boundaryPts.length < 16) return null;
  const hull = convexHull(boundaryPts);
  const n = hull.length;
  if (n < 4) return null;

  let idxs: [number, number, number, number];
  if (n === 4) {
    idxs = [0, 1, 2, 3];
  } else {
    // 1. Seed opposite pair maximizing diameter from centroid farthest vertex
    let cx = 0;
    let cy = 0;
    for (const p of hull) {
      cx += p.x;
      cy += p.y;
    }
    cx /= n;
    cy /= n;

    let i0 = 0;
    let maxR = -1;
    for (let i = 0; i < n; i++) {
      const r = (hull[i].x - cx) ** 2 + (hull[i].y - cy) ** 2;
      if (r > maxR) {
        maxR = r;
        i0 = i;
      }
    }

    let i2 = (i0 + Math.floor(n / 2)) % n;
    let maxD = -1;
    for (let i = 0; i < n; i++) {
      const d = (hull[i].x - hull[i0].x) ** 2 + (hull[i].y - hull[i0].y) ** 2;
      if (d > maxD) {
        maxD = d;
        i2 = i;
      }
    }

    const triArea = (a: Point2D, b: Point2D, c: Point2D) =>
      Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));

    let i1 = (i0 + 1) % n;
    let maxA1 = -1;
    for (let step = 1; ; step++) {
      const k = (i0 + step) % n;
      if (k === i2) break;
      const a = triArea(hull[i0], hull[k], hull[i2]);
      if (a > maxA1) {
        maxA1 = a;
        i1 = k;
      }
    }

    let i3 = (i2 + 1) % n;
    let maxA3 = -1;
    for (let step = 1; ; step++) {
      const k = (i2 + step) % n;
      if (k === i0) break;
      const a = triArea(hull[i2], hull[k], hull[i0]);
      if (a > maxA3) {
        maxA3 = a;
        i3 = k;
      }
    }
    idxs = [i0, i1, i2, i3];

    // 2. Alternating coordinate ascent on hull vertices to maximize inscribed quad area
    for (let iter = 0; iter < 4; iter++) {
      let changed = false;
      for (let v = 0; v < 4; v++) {
        const prev = idxs[(v + 3) % 4];
        const next = idxs[(v + 1) % 4];
        let bestIdx = idxs[v];
        let bestArea = polygonArea([hull[idxs[0]], hull[idxs[1]], hull[idxs[2]], hull[idxs[3]]]);
        for (let step = 1; ; step++) {
          const cand = (prev + step) % n;
          if (cand === next) break;
          const testQuad = [hull[idxs[0]], hull[idxs[1]], hull[idxs[2]], hull[idxs[3]]];
          testQuad[v] = hull[cand];
          const area = polygonArea(testQuad);
          if (area > bestArea) {
            bestArea = area;
            bestIdx = cand;
          }
        }
        if (bestIdx !== idxs[v]) {
          idxs[v] = bestIdx;
          changed = true;
        }
      }
      if (!changed) break;
    }
  }

  const maxAreaCorners = idxs.map((i) => hull[i]);

  // 3. Outlier-resistant RANSAC + TLS fit along each of the 4 sides for sub-pixel accuracy
  const fittedLines: Array<{ a: number; b: number; c: number }> = [];
  const edgeTol = Math.max(3.5, Math.min(w, h) * 0.024);
  const inlierTol = Math.max(1.8, Math.min(w, h) * 0.011);
  let tlsOk = true;

  for (let s = 0; s < 4; s++) {
    const pA = maxAreaCorners[s];
    const pB = maxAreaCorners[(s + 1) % 4];
    const sideLen = dist(pA, pB);
    if (sideLen < 12) {
      tlsOk = false;
      break;
    }
    const vx = (pB.x - pA.x) / sideLen;
    const vy = (pB.y - pA.y) / sideLen;

    const sidePts: Point2D[] = [];
    for (const p of boundaryPts) {
      const proj = (p.x - pA.x) * vx + (p.y - pA.y) * vy;
      if (proj >= sideLen * 0.1 && proj <= sideLen * 0.9) {
        if (pointToSegmentDist(p, pA, pB) <= edgeTol) {
          sidePts.push(p);
        }
      }
    }
    const line = fitLineRobustRansacTLS(sidePts, inlierTol);
    if (!line) {
      tlsOk = false;
      break;
    }
    fittedLines.push(line);
  }

  if (tlsOk && fittedLines.length === 4) {
    const intersected: Point2D[] = [];
    let validInts = true;
    const padBound = Math.max(w, h) * 0.06;
    for (let i = 0; i < 4; i++) {
      const inter = intersectLines(fittedLines[(i + 3) % 4], fittedLines[i]);
      if (
        !inter ||
        inter.x < -padBound ||
        inter.x > w - 1 + padBound ||
        inter.y < -padBound ||
        inter.y > h - 1 + padBound
      ) {
        validInts = false;
        break;
      }
      intersected.push({
        x: clamp(inter.x, 0, w - 1),
        y: clamp(inter.y, 0, h - 1),
      });
    }
    if (validInts) {
      const ordered = orderQuadCorners(intersected);
      if (validateReceiptQuad(ordered, w, h).valid) {
        return ordered;
      }
    }
  }

  const fallback = orderQuadCorners(maxAreaCorners);
  return validateReceiptQuad(fallback, w, h).valid ? fallback : null;
}

/**
 * Snaps each of the 4 quad borders perpendicularly onto the peak paper-vs-background gradient
 * transition so wavy curls and light borders lock sharply onto the true paper edge.
 */
function refineQuadEdgesWithGradient(
  quad: ReceiptQuad,
  w: number,
  h: number,
  gradMag: Float32Array,
  whiteness: Float32Array,
  skinPenalty: Uint8Array
): ReceiptQuad {
  const ordered = orderQuadCorners([quad.tl, quad.tr, quad.br, quad.bl]);
  const corners = [ordered.tl, ordered.tr, ordered.br, ordered.bl];
  const cx = (ordered.tl.x + ordered.tr.x + ordered.br.x + ordered.bl.x) * 0.25;
  const cy = (ordered.tl.y + ordered.tr.y + ordered.br.y + ordered.bl.y) * 0.25;
  const searchRadius = clamp(Math.round(Math.min(w, h) * 0.042), 5, 14);
  const inlierTol = Math.max(1.6, Math.min(w, h) * 0.01);

  const refinedLines: Array<{ a: number; b: number; c: number }> = [];

  for (let s = 0; s < 4; s++) {
    const a = corners[s];
    const b = corners[(s + 1) % 4];
    const edgeLen = dist(a, b);
    if (edgeLen < 16) return ordered;

    const tx = (b.x - a.x) / edgeLen;
    const ty = (b.y - a.y) / edgeLen;
    // Compute inward unit normal (pointing toward quad centroid)
    let nx = -ty;
    let ny = tx;
    const midX = (a.x + b.x) * 0.5;
    const midY = (a.y + b.y) * 0.5;
    if (nx * (cx - midX) + ny * (cy - midY) < 0) {
      nx = -nx;
      ny = -ny;
    }

    const snappedPts: Point2D[] = [];
    const stations = 21;
    for (let st = 0; st < stations; st++) {
      const frac = 0.14 + (0.72 * st) / (stations - 1);
      const bx = a.x + (b.x - a.x) * frac;
      const by = a.y + (b.y - a.y) * frac;

      let bestOffset = 0;
      let bestEdgeScore = -Infinity;
      for (let off = -searchRadius; off <= searchRadius; off++) {
        const px = Math.round(bx + nx * off);
        const py = Math.round(by + ny * off);
        if (px < 1 || px >= w - 1 || py < 1 || py >= h - 1) continue;
        const pIdx = py * w + px;
        if (skinPenalty[pIdx]) continue;

        // Sample [2..5]px inward max whiteness (resistant to printed borders near edges) vs outward min whiteness
        let inMaxW = 0;
        let outMinW = 255;
        let outSkinHit = false;
        for (let k = 2; k <= 5; k++) {
          const inX = clamp(Math.round(px + nx * k), 0, w - 1);
          const inY = clamp(Math.round(py + ny * k), 0, h - 1);
          const iw = whiteness[inY * w + inX];
          if (iw > inMaxW) inMaxW = iw;

          const outX = clamp(Math.round(px - nx * k), 0, w - 1);
          const outY = clamp(Math.round(py - ny * k), 0, h - 1);
          const outIdx = outY * w + outX;
          if (skinPenalty[outIdx]) outSkinHit = true;
          const ow = whiteness[outIdx];
          if (ow < outMinW) outMinW = ow;
        }
        if (outSkinHit) continue;

        const step = inMaxW - outMinW;
        if (step <= 8) continue;

        // Strong gradient + clean dark-to-bright paper step + gentle prior near initial contour
        const score = gradMag[pIdx] * 0.85 + step * 0.52 - Math.abs(off) * 1.15;
        if (score > bestEdgeScore) {
          bestEdgeScore = score;
          bestOffset = off;
        }
      }
      if (bestEdgeScore > 14) {
        snappedPts.push({
          x: clamp(bx + nx * bestOffset, 0, w - 1),
          y: clamp(by + ny * bestOffset, 0, h - 1),
        });
      }
    }

    const line = fitLineRobustRansacTLS(snappedPts, inlierTol);
    if (!line) return ordered;
    refinedLines.push(line);
  }

  const pts: Point2D[] = [];
  const padBound = Math.max(w, h) * 0.04;
  for (let i = 0; i < 4; i++) {
    const inter = intersectLines(refinedLines[(i + 3) % 4], refinedLines[i]);
    if (
      !inter ||
      inter.x < -padBound ||
      inter.x > w - 1 + padBound ||
      inter.y < -padBound ||
      inter.y > h - 1 + padBound
    ) {
      return ordered;
    }
    pts.push({
      x: clamp(inter.x, 0, w - 1),
      y: clamp(inter.y, 0, h - 1),
    });
  }
  const candidate = orderQuadCorners(pts);
  const val = validateReceiptQuad(candidate, w, h);
  if (!val.valid) return ordered;
  // Ensure refined area did not collapse relative to initial quad
  const oldArea = polygonArea([ordered.tl, ordered.tr, ordered.br, ordered.bl]);
  const newArea = polygonArea([candidate.tl, candidate.tr, candidate.br, candidate.bl]);
  if (newArea < oldArea * 0.72 || newArea > oldArea * 1.25) return ordered;
  return candidate;
}

function otsuThreshold(hist: Uint32Array, total: number): number {
  let sumTotal = 0;
  for (let t = 0; t < 256; t++) sumTotal += t * hist[t];
  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let thresh = 140;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sumTotal - sumB) / wF;
    const betweenVar = wB * wF * (mB - mF) * (mB - mF);
    if (betweenVar > maxVar) {
      maxVar = betweenVar;
      thresh = t;
    }
  }
  return thresh;
}

function separableMax1D(src: Float32Array, dst: Float32Array, len: number, stride: number, offset: number, radius: number) {
  const dequeIdx = new Int32Array(len);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < len + radius; i++) {
    if (i < len) {
      const val = src[offset + i * stride];
      while (tail > head && src[offset + dequeIdx[tail - 1] * stride] <= val) {
        tail--;
      }
      dequeIdx[tail++] = i;
    }
    const outPos = i - radius;
    if (outPos >= 0) {
      while (head < tail && dequeIdx[head] < outPos - radius) {
        head++;
      }
      dst[offset + outPos * stride] = src[offset + dequeIdx[head] * stride];
    }
  }
}

function fastSeparableDilation(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    separableMax1D(src, tmp, w, 1, y * w, radius);
  }
  for (let x = 0; x < w; x++) {
    separableMax1D(tmp, out, h, w, x, radius);
  }
  return out;
}

function separableMin1D(src: Float32Array, dst: Float32Array, len: number, stride: number, offset: number, radius: number) {
  const dequeIdx = new Int32Array(len);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < len + radius; i++) {
    if (i < len) {
      const val = src[offset + i * stride];
      while (tail > head && src[offset + dequeIdx[tail - 1] * stride] >= val) {
        tail--;
      }
      dequeIdx[tail++] = i;
    }
    const outPos = i - radius;
    if (outPos >= 0) {
      while (head < tail && dequeIdx[head] < outPos - radius) {
        head++;
      }
      dst[offset + outPos * stride] = src[offset + dequeIdx[head] * stride];
    }
  }
}

function fastSeparableErosion(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    separableMin1D(src, tmp, w, 1, y * w, radius);
  }
  for (let x = 0; x < w; x++) {
    separableMin1D(tmp, out, h, w, x, radius);
  }
  return out;
}

function fastSeparableBoxBlur(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    let count = 0;
    for (let x = 0; x <= Math.min(w - 1, radius); x++) {
      sum += src[row + x];
      count++;
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / count;
      const addIdx = x + radius + 1;
      const remIdx = x - radius;
      if (addIdx < w) {
        sum += src[row + addIdx];
        count++;
      }
      if (remIdx >= 0) {
        sum -= src[row + remIdx];
        count--;
      }
    }
  }
  // Vertical pass
  for (let x = 0; x < w; x++) {
    let sum = 0;
    let count = 0;
    for (let y = 0; y <= Math.min(h - 1, radius); y++) {
      sum += tmp[y * w + x];
      count++;
    }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / count;
      const addIdx = y + radius + 1;
      const remIdx = y - radius;
      if (addIdx < h) {
        sum += tmp[addIdx * w + x];
        count++;
      }
      if (remIdx >= 0) {
        sum -= tmp[remIdx * w + x];
        count--;
      }
    }
  }
  return out;
}

function dilateBinary(src: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let cnt = 0;
    for (let x = 0; x <= Math.min(w - 1, radius); x++) cnt += src[row + x];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = cnt > 0 ? 1 : 0;
      const addX = x + radius + 1;
      const remX = x - radius;
      if (addX < w) cnt += src[row + addX];
      if (remX >= 0) cnt -= src[row + remX];
    }
  }
  for (let x = 0; x < w; x++) {
    let cnt = 0;
    for (let y = 0; y <= Math.min(h - 1, radius); y++) cnt += tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = cnt > 0 ? 1 : 0;
      const addY = y + radius + 1;
      const remY = y - radius;
      if (addY < h) cnt += tmp[addY * w + x];
      if (remY >= 0) cnt -= tmp[remY * w + x];
    }
  }
  return out;
}

function erodeBinary(src: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const total = w * h;
  const inv = new Uint8Array(total);
  for (let i = 0; i < total; i++) inv[i] = src[i] ? 0 : 1;
  const dilInv = dilateBinary(inv, w, h, radius);
  const out = new Uint8Array(total);
  for (let i = 0; i < total; i++) out[i] = dilInv[i] ? 0 : 1;
  return out;
}

function extractTopComponentsBoundary(
  mask: Uint8Array,
  w: number,
  h: number,
  maxComponents = 2
): Array<{ boundaryPts: Point2D[]; area: number; solidity: number }> {
  const total = w * h;
  const labels = new Int32Array(total);
  const queue = new Int32Array(total);
  const ranked: Array<{ label: number; score: number; area: number }> = [];
  let currentLabel = 0;

  for (let i = 0; i < total; i++) {
    if (!mask[i] || labels[i] !== 0) continue;
    currentLabel++;
    let head = 0;
    let tail = 0;
    queue[tail++] = i;
    labels[i] = currentLabel;

    let minX = w;
    let maxX = 0;
    let minY = h;
    let maxY = 0;

    while (head < tail) {
      const idx = queue[head++];
      const x = idx % w;
      const y = (idx - x) / w;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      if (x > 0 && mask[idx - 1] && labels[idx - 1] === 0) {
        labels[idx - 1] = currentLabel;
        queue[tail++] = idx - 1;
      }
      if (x + 1 < w && mask[idx + 1] && labels[idx + 1] === 0) {
        labels[idx + 1] = currentLabel;
        queue[tail++] = idx + 1;
      }
      if (y > 0 && mask[idx - w] && labels[idx - w] === 0) {
        labels[idx - w] = currentLabel;
        queue[tail++] = idx - w;
      }
      if (y + 1 < h && mask[idx + w] && labels[idx + w] === 0) {
        labels[idx + w] = currentLabel;
        queue[tail++] = idx + w;
      }
    }

    if (tail < total * 0.08) continue;
    const cx = (minX + maxX) * 0.5 / w;
    const cy = (minY + maxY) * 0.5 / h;
    const centerBonus = 1 - 0.42 * Math.hypot(cx - 0.5, cy - 0.5);
    ranked.push({ label: currentLabel, score: tail * centerBonus, area: tail });
  }

  if (ranked.length === 0) return [];
  ranked.sort((a, b) => b.score - a.score);
  const topRanked = ranked.slice(0, maxComponents);
  const wantedLabels = new Set(topRanked.map((c) => c.label));
  const boundaryMap = new Map<number, Point2D[]>();
  for (const c of topRanked) boundaryMap.set(c.label, []);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const idx = row + x;
      const lbl = labels[idx];
      if (!wantedLabels.has(lbl)) continue;
      if (
        x === 0 ||
        x === w - 1 ||
        y === 0 ||
        y === h - 1 ||
        labels[idx - 1] !== lbl ||
        labels[idx + 1] !== lbl ||
        labels[idx - w] !== lbl ||
        labels[idx + w] !== lbl
      ) {
        boundaryMap.get(lbl)!.push({ x, y });
      }
    }
  }

  const results: Array<{ boundaryPts: Point2D[]; area: number; solidity: number }> = [];
  for (const c of topRanked) {
    const boundaryPts = boundaryMap.get(c.label)!;
    if (boundaryPts.length < 16) continue;
    const hull = convexHull(boundaryPts);
    const hullArea = Math.max(1, polygonArea(hull));
    results.push({
      boundaryPts,
      area: c.area,
      solidity: clamp(c.area / hullArea, 0, 1),
    });
  }
  return results;
}

/**
 * Multi-cue document boundary & 4-corner detector:
 * Handles tilted, perspective-trapezoid, shadowed, wrinkled, faint thermal,
 * screenshot letterbox/UI bars, fingers gripping edges, and wood/beige tables.
 */
export function detectReceiptBoundaryFromRgba(
  rgba: Uint8ClampedArray,
  w: number,
  h: number
): BoundaryDetectionOutput {
  const total = w * h;
  if (total < 400) {
    return {
      quad: null,
      rawQuad: null,
      isAlreadyTightFrame: true,
      paperCoverageRatio: 1,
      confidence: 0,
      method: 'tight_frame',
    };
  }

  // 1. Pre-compute smoothed RGB, luma, chroma, whiteness, and color gradient
  const rawLuma = new Float32Array(total);
  const rChan = new Float32Array(total);
  const gChan = new Float32Array(total);
  const bChan = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    const r = rgba[idx];
    const g = rgba[idx + 1];
    const b = rgba[idx + 2];
    rChan[i] = r;
    gChan[i] = g;
    bChan[i] = b;
    rawLuma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }

  // Detect uniform screenshot top/bottom letterbox or status/toolbar bars (pure black/white/solid flat strips)
  const classifyUniformUiRow = (y: number): 'dark' | 'white' | 'none' => {
    const row = y * w;
    let sumY = 0;
    let sumC = 0;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      sumY += rawLuma[i];
      sumC += Math.max(rChan[i], gChan[i], bChan[i]) - Math.min(rChan[i], gChan[i], bChan[i]);
    }
    const meanY = sumY / w;
    const meanC = sumC / w;
    if (meanC > 16) return 'none';
    let varY = 0;
    for (let x = 0; x < w; x++) {
      const d = rawLuma[row + x] - meanY;
      varY += d * d;
    }
    const rowStd = Math.sqrt(varY / w);
    if (meanY < 28 && rowStd < 7) return 'dark';
    if (meanY > 246 && rowStd < 7) return 'white';
    return 'none';
  };

  let activeYStart = 0;
  let hasDarkBars = false;
  const maxTopBar = Math.floor(h * 0.24);
  while (activeYStart < maxTopBar) {
    const kind = classifyUniformUiRow(activeYStart);
    if (kind === 'none') break;
    if (kind === 'dark') hasDarkBars = true;
    activeYStart++;
  }
  let activeYEnd = h - 1;
  const minBotBar = Math.ceil(h * 0.76);
  while (activeYEnd > minBotBar) {
    const kind = classifyUniformUiRow(activeYEnd);
    if (kind === 'none') break;
    if (kind === 'dark') hasDarkBars = true;
    activeYEnd--;
  }
  if (activeYEnd - activeYStart < h * 0.45) {
    activeYStart = 0;
    activeYEnd = h - 1;
    hasDarkBars = false;
  }

  // Blur with radius 2 to eliminate wood grain / fabric / halftone micro-patterns before segmentation
  const sR = fastSeparableBoxBlur(rChan, w, h, 2);
  const sG = fastSeparableBoxBlur(gChan, w, h, 2);
  const sB = fastSeparableBoxBlur(bChan, w, h, 2);
  const luma = new Float32Array(total);
  const chroma = new Float32Array(total);
  const whiteness = new Float32Array(total);
  const activeWhitenessHist = new Uint32Array(256);
  let activePixelCount = 0;

  for (let y = 0; y < h; y++) {
    const inActiveY = y >= activeYStart && y <= activeYEnd;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const r = sR[i];
      const g = sG[i];
      const b = sB[i];
      const py = 0.299 * r + 0.587 * g + 0.114 * b;
      const c = Math.max(r, g, b) - Math.min(r, g, b);
      const whiteScore = clamp(py - 0.55 * c, 0, 255);
      luma[i] = py;
      chroma[i] = c;
      whiteness[i] = whiteScore;
      if (inActiveY) {
        activeWhitenessHist[clamp(Math.round(whiteScore), 0, 255)]++;
        activePixelCount++;
      }
    }
  }

  // Color Sobel edge magnitude
  const gradMag = new Float32Array(total);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      const gxr = sR[i + 1] - sR[i - 1];
      const gyr = sR[i + w] - sR[i - w];
      const gxg = sG[i + 1] - sG[i - 1];
      const gyg = sG[i + w] - sG[i - w];
      const gxb = sB[i + 1] - sB[i - 1];
      const gyb = sB[i + w] - sB[i - w];
      gradMag[i] = Math.max(
        Math.hypot(gxr, gyr),
        Math.hypot(gxg, gyg),
        Math.hypot(gxb, gyb)
      );
    }
  }

  // 2. Estimate border background model inside [activeYStart..activeYEnd] (ignoring screenshot bars)
  const activeH = activeYEnd - activeYStart + 1;
  const marginX = Math.max(2, Math.floor(w * 0.04));
  const marginY = Math.max(2, Math.floor(activeH * 0.04));
  const fullMarginY = Math.max(2, Math.floor(h * 0.04));
  let bgSumR = 0;
  let bgSumG = 0;
  let bgSumB = 0;
  let bgSumW = 0;
  let strictWhiteBorderCount = 0;
  let borderGradSum = 0;
  let bgTotal = 0;
  for (let y = activeYStart; y <= activeYEnd; y++) {
    for (let x = 0; x < w; x++) {
      if (x < marginX || x >= w - marginX || y < activeYStart + marginY || y > activeYEnd - marginY) {
        const i = y * w + x;
        bgSumR += sR[i];
        bgSumG += sG[i];
        bgSumB += sB[i];
        bgSumW += whiteness[i];
        borderGradSum += gradMag[i];
        if (whiteness[i] >= 198 && chroma[i] <= 26) strictWhiteBorderCount++;
        bgTotal++;
      }
    }
  }
  const bgR = bgSumR / Math.max(1, bgTotal);
  const bgG = bgSumG / Math.max(1, bgTotal);
  const bgB = bgSumB / Math.max(1, bgTotal);
  const bgMeanWhite = bgSumW / Math.max(1, bgTotal);
  const strictWhiteBorderRatio = strictWhiteBorderCount / Math.max(1, bgTotal);
  const borderMeanGrad = borderGradSum / Math.max(1, bgTotal);

  let fullWhiteRatio = strictWhiteBorderRatio;
  let fullBorderGrad = borderMeanGrad;
  if (!hasDarkBars && (activeYStart > 0 || activeYEnd < h - 1)) {
    let fWhite = 0;
    let fGrad = 0;
    let fTotal = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x < marginX || x >= w - marginX || y < fullMarginY || y >= h - fullMarginY) {
          const i = y * w + x;
          if (whiteness[i] >= 198 && chroma[i] <= 26) fWhite++;
          fGrad += gradMag[i];
          fTotal++;
        }
      }
    }
    fullWhiteRatio = fWhite / Math.max(1, fTotal);
    fullBorderGrad = fGrad / Math.max(1, fTotal);
  }

  if (!hasDarkBars && fullWhiteRatio > 0.86 && fullBorderGrad < 18) {
    return {
      quad: null,
      rawQuad: null,
      isAlreadyTightFrame: true,
      paperCoverageRatio: fullWhiteRatio,
      confidence: 0,
      method: 'tight_frame',
    };
  }
  const hasScreenshotBars = hasDarkBars || activeYStart > 4 || activeYEnd < h - 5;

  // Sample neutral-bright interior core (top 14% avoids table bleed even for narrow thermal strips)
  const cx0 = Math.floor(w * 0.24);
  const cx1 = Math.ceil(w * 0.76);
  const cy0 = Math.floor(activeYStart + activeH * 0.16);
  const cy1 = Math.ceil(activeYStart + activeH * 0.84);
  const coreWhiteHist = new Uint32Array(256);
  let coreTotal = 0;
  for (let y = cy0; y < cy1; y++) {
    for (let x = cx0; x < cx1; x++) {
      const i = y * w + x;
      if (chroma[i] <= 55) {
        coreWhiteHist[clamp(Math.round(whiteness[i]), 0, 255)]++;
        coreTotal++;
      }
    }
  }
  let paperThresholdW = 140;
  if (coreTotal > 30) {
    let acc = 0;
    for (let b = 255; b >= 0; b--) {
      acc += coreWhiteHist[b];
      if (acc >= coreTotal * 0.14) {
        paperThresholdW = Math.max(85, b - 10);
        break;
      }
    }
  }
  let pRSum = 0;
  let pGSum = 0;
  let pBSum = 0;
  let pYSum = 0;
  let pCSum = 0;
  let pWSum = 0;
  let pCount = 0;
  for (let y = cy0; y < cy1; y++) {
    for (let x = cx0; x < cx1; x++) {
      const i = y * w + x;
      if (chroma[i] <= 55 && whiteness[i] >= paperThresholdW) {
        pRSum += sR[i];
        pGSum += sG[i];
        pBSum += sB[i];
        pYSum += luma[i];
        pCSum += chroma[i];
        pWSum += whiteness[i];
        pCount++;
      }
    }
  }
  const paperR = pCount > 15 ? pRSum / pCount : 225;
  const paperG = pCount > 15 ? pGSum / pCount : 222;
  const paperB = pCount > 15 ? pBSum / pCount : 216;
  const paperY = pCount > 15 ? pYSum / pCount : 222;
  const paperC = pCount > 15 ? pCSum / pCount : 14;
  const paperW = pCount > 15 ? pWSum / pCount : 214;
  const paperNormSum = Math.max(30, paperR + paperG + paperB);
  const pCr = paperR / paperNormSum;
  const pCg = paperG / paperNormSum;
  const pCb = paperB / paperNormSum;

  // Skin / finger / warm wooden / UI bar exclusion mask
  const skinOrColoredBg = new Uint8Array(total);
  const paperWarmBias = paperR - paperB;
  const maxPaperChroma = clamp(Math.max(48, paperC + 30), 44, 68);
  for (let y = 0; y < h; y++) {
    const outOfActiveY = y < activeYStart || y > activeYEnd;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (outOfActiveY) {
        skinOrColoredBg[i] = 1;
        continue;
      }
      const r = sR[i];
      const g = sG[i];
      const b = sB[i];
      const isWarmSkin =
        r > b + 16 &&
        r - g > 6 &&
        r - b - paperWarmBias > 20 &&
        chroma[i] > Math.max(24, paperC + 10);
      const isStrongColor = chroma[i] > maxPaperChroma;
      if (isWarmSkin || isStrongColor) {
        skinOrColoredBg[i] = 1;
      }
    }
  }

  // 3. Generate 4 complementary candidate paper masks:
  // Mask A: Whiteness Otsu inside active photo frame + skin/color exclusion
  const wThresh = clamp(otsuThreshold(activeWhitenessHist, Math.max(1, activePixelCount)) - 8, 82, 195);
  const maskA = new Uint8Array(total);
  let maskACount = 0;
  for (let i = 0; i < total; i++) {
    if (!skinOrColoredBg[i] && whiteness[i] >= wThresh) {
      maskA[i] = 1;
      maskACount++;
    }
  }

  // Mask B: Shadow-resilient local + background-separation paper mask
  const localMaxBg = fastSeparableBoxBlur(luma, w, h, Math.max(10, Math.round(Math.min(w, h) * 0.10)));
  const maskB = new Uint8Array(total);
  let maskBCount = 0;
  for (let i = 0; i < total; i++) {
    if (skinOrColoredBg[i]) continue;
    const colorDistFromBg = Math.hypot(sR[i] - bgR, sG[i] - bgG, sB[i] - bgB);
    const brighterThanBorder = whiteness[i] > bgMeanWhite + 18;
    const locallyBright = luma[i] >= localMaxBg[i] * 0.80 && luma[i] >= 72;
    if (
      (whiteness[i] >= wThresh * 0.82 && brighterThanBorder) ||
      (colorDistFromBg > 28 && locallyBright && brighterThanBorder)
    ) {
      maskB[i] = 1;
      maskBCount++;
    }
  }

  // Mask C: Interior paper chromaticity-affinity mask (separates white/warm paper from beige/wood tables)
  const maskC = new Uint8Array(total);
  let maskCCount = 0;
  for (let i = 0; i < total; i++) {
    if (skinOrColoredBg[i]) continue;
    const sum = sR[i] + sG[i] + sB[i];
    if (sum < 180) continue;
    const cr = sR[i] / sum;
    const cg = sG[i] / sum;
    const cb = sB[i] / sum;
    const chromDist = Math.hypot(cr - pCr, cg - pCg, cb - pCb);
    const bgChromSum = Math.max(30, bgR + bgG + bgB);
    const distFromBorderRgb = Math.hypot(sR[i] - bgR, sG[i] - bgG, sB[i] - bgB);
    const distFromBorderChrom = Math.hypot(
      cr - bgR / bgChromSum,
      cg - bgG / bgChromSum,
      cb - bgB / bgChromSum
    );
    if (
      chromDist < 0.052 &&
      luma[i] >= Math.max(68, paperY * 0.44) &&
      (distFromBorderRgb > 20 || distFromBorderChrom > 0.026)
    ) {
      maskC[i] = 1;
      maskCCount++;
    }
  }

  // Mask D: Paper-Core Tone + Local Whiteness Mask (immune to dark/white screenshot UI bars)
  const maskD = new Uint8Array(total);
  let maskDCount = 0;
  const minCoreWhite = clamp(paperW * 0.62, 82, 178);
  for (let i = 0; i < total; i++) {
    if (skinOrColoredBg[i]) continue;
    const sum = sR[i] + sG[i] + sB[i];
    if (sum < 165) continue;
    const cr = sR[i] / sum;
    const cg = sG[i] / sum;
    const cb = sB[i] / sum;
    const chromDist = Math.hypot(cr - pCr, cg - pCg, cb - pCb);
    const nearPaperLuma = luma[i] >= paperY * 0.50;
    const locallyClean = luma[i] >= localMaxBg[i] * 0.78 || whiteness[i] >= minCoreWhite;
    if (chromDist < 0.048 && nearPaperLuma && locallyClean && whiteness[i] >= minCoreWhite) {
      maskD[i] = 1;
      maskDCount++;
    }
  }

  // Evaluate candidate masks: open lightly to sever touching finger tips, then close to bridge printed lines/logos
  const closeRadius = clamp(Math.round(Math.min(w, h) * 0.016), 2, 5);
  const candidates: Array<{ quad: ReceiptQuad; score: number; coverage: number }> = [];

  for (const [rawMask, rawCount] of [
    [maskA, maskACount],
    [maskB, maskBCount],
    [maskC, maskCCount],
    [maskD, maskDCount],
  ] as const) {
    if (rawCount < total * 0.07 || rawCount > total * 0.92) continue;
    const opened = dilateBinary(erodeBinary(rawMask, w, h, 1), w, h, 1);
    const closed = erodeBinary(dilateBinary(opened, w, h, closeRadius), w, h, closeRadius);
    const comps = extractTopComponentsBoundary(closed, w, h, 2);

    for (const comp of comps) {
      const initialQuad = fitQuadFromBoundaryPoints(comp.boundaryPts, w, h);
      if (!initialQuad) continue;

      const refinedQuad = refineQuadEdgesWithGradient(
        initialQuad,
        w,
        h,
        gradMag,
        whiteness,
        skinOrColoredBg
      );

      // Score quad by edge gradient support + inside-vs-outside separation + solidity
      const pts = [refinedQuad.tl, refinedQuad.tr, refinedQuad.br, refinedQuad.bl];
      const qcx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) * 0.25;
      const qcy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) * 0.25;
      let edgeGradSum = 0;
      let separationSum = 0;
      let edgeSamples = 0;
      for (let s = 0; s < 4; s++) {
        const a = pts[s];
        const b = pts[(s + 1) % 4];
        const eLen = Math.max(1, dist(a, b));
        let nx = -(b.y - a.y) / eLen;
        let ny = (b.x - a.x) / eLen;
        const mx = (a.x + b.x) * 0.5;
        const my = (a.y + b.y) * 0.5;
        if (nx * (qcx - mx) + ny * (qcy - my) < 0) {
          nx = -nx;
          ny = -ny;
        }
        const steps = Math.max(12, Math.round(eLen / 2));
        for (let t = 0; t <= steps; t++) {
          const px = Math.round(a.x + ((b.x - a.x) * t) / steps);
          const py = Math.round(a.y + ((b.y - a.y) * t) / steps);
          let maxLocalG = 0;
          for (let dy = -2; dy <= 2; dy++) {
            for (let dx = -2; dx <= 2; dx++) {
              const g = gradMag[clamp(py + dy, 0, h - 1) * w + clamp(px + dx, 0, w - 1)];
              if (g > maxLocalG) maxLocalG = g;
            }
          }
          const inIdx = clamp(Math.round(py + ny * 3), 0, h - 1) * w + clamp(Math.round(px + nx * 3), 0, w - 1);
          const outIdx = clamp(Math.round(py - ny * 3), 0, h - 1) * w + clamp(Math.round(px - nx * 3), 0, w - 1);
          separationSum += clamp(whiteness[inIdx] - whiteness[outIdx], -30, 80);
          edgeGradSum += maxLocalG;
          edgeSamples++;
        }
      }
      const avgEdgeGrad = edgeGradSum / Math.max(1, edgeSamples);
      const avgSeparation = separationSum / Math.max(1, edgeSamples);
      const areaRatio = polygonArea(pts) / total;
      // Penalize full-frame screenshot rectangles that swallow both receipt and desk
      const nearActiveBoxPenalty =
        hasScreenshotBars && areaRatio > (activeH / h) * 0.88 ? -26 : 0;
      const score =
        avgEdgeGrad * 1.35 +
        avgSeparation * 0.68 +
        comp.solidity * 45 +
        (areaRatio > 0.14 && areaRatio < 0.87 ? 15 : 0) +
        nearActiveBoxPenalty;
      candidates.push({ quad: refinedQuad, score, coverage: areaRatio });
    }
  }

  // Fallback Mask E (only when neutral thermal Masks A-D find no paper — e.g. yellow/cream/pastel menus)
  if (candidates.length === 0 && !hasDarkBars) {
    let cRSum = 0;
    let cGSum = 0;
    let cBSum = 0;
    let cCnt = 0;
    for (let y = cy0; y < cy1; y++) {
      for (let x = cx0; x < cx1; x++) {
        const i = y * w + x;
        if (luma[i] >= 120 && chroma[i] <= 155) {
          cRSum += sR[i];
          cGSum += sG[i];
          cBSum += sB[i];
          cCnt++;
        }
      }
    }
    if (cCnt > 40) {
      const mR = cRSum / cCnt;
      const mG = cGSum / cCnt;
      const mB = cBSum / cCnt;
      const centerVsBg = Math.hypot(mR - bgR, mG - bgG, mB - bgB);
      if (centerVsBg >= 30) {
        const maskE = new Uint8Array(total);
        let maskECount = 0;
        for (let y = activeYStart; y <= activeYEnd; y++) {
          for (let x = 0; x < w; x++) {
            const i = y * w + x;
            const dCenter = Math.hypot(sR[i] - mR, sG[i] - mG, sB[i] - mB);
            const dBorder = Math.hypot(sR[i] - bgR, sG[i] - bgG, sB[i] - bgB);
            if (dCenter < 54 && dBorder > 24 && luma[i] >= 85) {
              maskE[i] = 1;
              maskECount++;
            }
          }
        }
        if (maskECount >= total * 0.12 && maskECount <= total * 0.90) {
          const closedE = erodeBinary(dilateBinary(maskE, w, h, closeRadius + 1), w, h, closeRadius + 1);
          const compsE = extractTopComponentsBoundary(closedE, w, h, 2);
          for (const comp of compsE) {
            const initQ = fitQuadFromBoundaryPoints(comp.boundaryPts, w, h);
            if (!initQ) continue;
            const pts = [initQ.tl, initQ.tr, initQ.br, initQ.bl];
            const areaRatio = polygonArea(pts) / total;
            candidates.push({
              quad: initQ,
              score: comp.solidity * 48 + Math.min(35, centerVsBg * 0.55) + (areaRatio > 0.14 && areaRatio < 0.88 ? 14 : 0),
              coverage: areaRatio,
            });
          }
        }
      }
    }
  }

  if (candidates.length === 0) {
    return {
      quad: null,
      rawQuad: null,
      isAlreadyTightFrame: false,
      paperCoverageRatio: maskACount / total,
      confidence: 0,
      method: 'none',
    };
  }

  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  const confidence = clamp(best.score / 110, 0.25, 0.99);

  // Smart finger-safe margin: expand slightly (~0.6%) unless adjacent outside pixels are skin/fingers
  const qCenter = {
    x: (best.quad.tl.x + best.quad.tr.x + best.quad.br.x + best.quad.bl.x) * 0.25,
    y: (best.quad.tl.y + best.quad.tr.y + best.quad.br.y + best.quad.bl.y) * 0.25,
  };
  const safeExpandCorner = (pt: Point2D): Point2D => {
    const dx = pt.x - qCenter.x;
    const dy = pt.y - qCenter.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    // Check 4px outside corner for fingers/skin
    const probeX = clamp(Math.round(pt.x + ux * 4), 0, w - 1);
    const probeY = clamp(Math.round(pt.y + uy * 4), 0, h - 1);
    if (skinOrColoredBg[probeY * w + probeX]) {
      return { x: pt.x, y: pt.y };
    }
    const padPx = Math.max(1.5, Math.min(w, h) * 0.006);
    return {
      x: clamp(pt.x + dx * 0.005 + ux * padPx * 0.5, 0, w - 1),
      y: clamp(pt.y + dy * 0.005 + uy * padPx * 0.5, 0, h - 1),
    };
  };
  const padded: ReceiptQuad = {
    tl: safeExpandCorner(best.quad.tl),
    tr: safeExpandCorner(best.quad.tr),
    br: safeExpandCorner(best.quad.br),
    bl: safeExpandCorner(best.quad.bl),
  };

  return {
    quad: padded,
    rawQuad: best.quad,
    isAlreadyTightFrame: false,
    paperCoverageRatio: best.coverage,
    confidence,
    method: 'multi_cue_contour',
  };
}

function cubicWeight(t: number): number {
  // Catmull-Rom spline (a = -0.5)
  const at = Math.abs(t);
  if (at <= 1) return 1.5 * at * at * at - 2.5 * at * at + 1;
  if (at < 2) return -0.5 * at * at * at + 2.5 * at * at - 4 * at + 2;
  return 0;
}

/**
 * Pure RGBA perspective warp with Catmull-Rom bicubic interpolation for crisp small receipt digits.
 */
export function warpPerspectiveRgba(
  srcData: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  srcQuad: ReceiptQuad
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const H = computeInverseHomography(srcQuad, dstW, dstH);
  if (!H) {
    return out;
  }
  const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = H;

  for (let y = 0; y < dstH; y++) {
    for (let x = 0; x < dstW; x++) {
      const denom = h6 * x + h7 * y + h8;
      const sx = denom !== 0 ? (h0 * x + h1 * y + h2) / denom : 0;
      const sy = denom !== 0 ? (h3 * x + h4 * y + h5) / denom : 0;

      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      const fx = sx - ix;
      const fy = sy - iy;

      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;

      if (ix >= 1 && ix < srcW - 2 && iy >= 1 && iy < srcH - 2) {
        const wx0 = cubicWeight(fx + 1);
        const wx1 = cubicWeight(fx);
        const wx2 = cubicWeight(fx - 1);
        const wx3 = cubicWeight(fx - 2);

        for (let m = -1; m <= 2; m++) {
          const wy = cubicWeight(fy - m);
          const rowBase = ((iy + m) * srcW + ix) * 4;
          const w0 = wx0 * wy;
          const w1 = wx1 * wy;
          const w2 = wx2 * wy;
          const w3 = wx3 * wy;
          const i0 = rowBase - 4;
          const i1 = rowBase;
          const i2 = rowBase + 4;
          const i3 = rowBase + 8;
          rAcc += srcData[i0] * w0 + srcData[i1] * w1 + srcData[i2] * w2 + srcData[i3] * w3;
          gAcc += srcData[i0 + 1] * w0 + srcData[i1 + 1] * w1 + srcData[i2 + 1] * w2 + srcData[i3 + 1] * w3;
          bAcc += srcData[i0 + 2] * w0 + srcData[i1 + 2] * w1 + srcData[i2 + 2] * w2 + srcData[i3 + 2] * w3;
        }
      } else {
        // Border fallback: bilinear
        const x0 = clamp(ix, 0, srcW - 1);
        const y0 = clamp(iy, 0, srcH - 1);
        const x1 = clamp(x0 + 1, 0, srcW - 1);
        const y1 = clamp(y0 + 1, 0, srcH - 1);
        const bx = clamp(sx - x0, 0, 1);
        const by = clamp(sy - y0, 0, 1);
        const i00 = (y0 * srcW + x0) * 4;
        const i10 = (y0 * srcW + x1) * 4;
        const i01 = (y1 * srcW + x0) * 4;
        const i11 = (y1 * srcW + x1) * 4;
        const w00 = (1 - bx) * (1 - by);
        const w10 = bx * (1 - by);
        const w01 = (1 - bx) * by;
        const w11 = bx * by;
        rAcc = srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11;
        gAcc = srcData[i00 + 1] * w00 + srcData[i10 + 1] * w10 + srcData[i01 + 1] * w01 + srcData[i11 + 1] * w11;
        bAcc = srcData[i00 + 2] * w00 + srcData[i10 + 2] * w10 + srcData[i01 + 2] * w01 + srcData[i11 + 2] * w11;
      }

      const oIdx = (y * dstW + x) * 4;
      out[oIdx] = clamp(Math.round(rAcc), 0, 255);
      out[oIdx + 1] = clamp(Math.round(gAcc), 0, 255);
      out[oIdx + 2] = clamp(Math.round(bAcc), 0, 255);
      out[oIdx + 3] = 255;
    }
  }
  return out;
}

/**
 * Computes measurable readability metrics on an RGBA receipt buffer (used in automated quality tests).
 */
export function computeReceiptQualityMetrics(
  rgba: Uint8ClampedArray,
  w: number,
  h: number
): EnhancementMetrics {
  const total = w * h;
  const luma = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    luma[i] = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
  }
  const sorted = Float32Array.from(luma).sort();
  // Bottom 8% approximates ink strokes, top 50% approximates paper background
  const inkEnd = Math.max(1, Math.floor(total * 0.08));
  const paperStart = Math.floor(total * 0.45);
  let inkSum = 0;
  for (let i = 0; i < inkEnd; i++) inkSum += sorted[i];
  const meanInkLuma = inkSum / inkEnd;

  let paperSum = 0;
  const paperCount = Math.max(1, total - paperStart);
  for (let i = paperStart; i < total; i++) paperSum += sorted[i];
  const meanPaperLuma = paperSum / paperCount;

  let paperVarSum = 0;
  for (let i = paperStart; i < total; i++) {
    const d = sorted[i] - meanPaperLuma;
    paperVarSum += d * d;
  }
  const paperUniformityStd = Math.sqrt(paperVarSum / paperCount);

  let brightCount = 0;
  let darkCount = 0;
  for (let i = 0; i < total; i++) {
    if (luma[i] >= 210) brightCount++;
    if (luma[i] <= 165) darkCount++;
  }

  return {
    meanPaperLuma,
    meanInkLuma,
    paperUniformityStd,
    inkPaperContrast: meanPaperLuma - meanInkLuma,
    paperRatio: brightCount / total,
    inkRatio: darkCount / total,
  };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function estimateSmoothBgChannel(
  grid: Float32Array,
  bw: number,
  bh: number,
  rClose: number,
  rBlur: number
): Float32Array {
  const dilated = fastSeparableDilation(grid, bw, bh, rClose);
  const closed = fastSeparableErosion(dilated, bw, bh, Math.max(3, Math.round(rClose * 0.88)));
  const blur1 = fastSeparableBoxBlur(closed, bw, bh, rBlur);
  return fastSeparableBoxBlur(blur1, bw, bh, Math.max(2, Math.round(rBlur * 0.75)));
}

/**
 * Applies CamScanner-grade multi-scale RGB illumination & white-balance surface normalization,
 * C1 continuous soft-knee tone mapping (eliminates white blowout and grainy speckling),
 * faint-thermal ink lift, and stroke-gated sharpening in 3 explicit modes:
 * - 'original_color': Natural colors strictly untouched after optional perspective warp
 * - 'document': Clean bright uniform document paper + crisp dark readable ink with smooth edges
 * - 'enhanced_color' (DEFAULT): Evenly lit, white-balanced natural paper + crisp ink + vivid colored logos
 */
export function enhanceReceiptRgba(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  mode: ReceiptScanMode = 'enhanced_color'
): boolean {
  const total = w * h;
  if (total < 100) return false;

  if (mode === 'original_color') {
    return true;
  }

  const rArr = new Float32Array(total);
  const gArr = new Float32Array(total);
  const bArr = new Float32Array(total);
  const luma = new Float32Array(total);

  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    rArr[i] = r;
    gArr[i] = g;
    bArr[i] = b;
    luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }

  // 1. Multi-scale downsampled RGB illumination & color-cast surface estimation
  // Uses <= 240px analysis grid so wide shadows, creases, tungsten lamp gradients, and bold logos bridge smoothly.
  const gridMax = 240;
  const gridScale = Math.min(0.5, gridMax / Math.max(w, h));
  const bw = clamp(Math.round(w * gridScale), 36, 240);
  const bh = clamp(Math.round(h * gridScale), 36, 240);
  const stepX = w / bw;
  const stepY = h / bh;

  const gridR = new Float32Array(bw * bh);
  const gridG = new Float32Array(bw * bh);
  const gridB = new Float32Array(bw * bh);

  for (let by = 0; by < bh; by++) {
    const sy0 = clamp(Math.floor(by * stepY), 0, h - 1);
    const sy1 = clamp(Math.ceil((by + 1) * stepY) - 1, sy0, h - 1);
    for (let bx = 0; bx < bw; bx++) {
      const sx0 = clamp(Math.floor(bx * stepX), 0, w - 1);
      const sx1 = clamp(Math.ceil((bx + 1) * stepX) - 1, sx0, w - 1);
      let sR = 0;
      let sG = 0;
      let sB = 0;
      let cnt = 0;
      for (let sy = sy0; sy <= sy1; sy++) {
        const row = sy * w;
        for (let sx = sx0; sx <= sx1; sx++) {
          const i = row + sx;
          sR += rArr[i];
          sG += gArr[i];
          sB += bArr[i];
          cnt++;
        }
      }
      const bIdx = by * bw + bx;
      gridR[bIdx] = sR / Math.max(1, cnt);
      gridG[bIdx] = sG / Math.max(1, cnt);
      gridB[bIdx] = sB / Math.max(1, cnt);
    }
  }

  const minGridDim = Math.min(bw, bh);
  const rCloseSmall = clamp(Math.round(minGridDim * 0.024), 3, 5);
  const rBlurSmall = clamp(Math.round(rCloseSmall * 0.5), 1, 3);
  const rCloseLarge = clamp(Math.round(minGridDim * 0.058), 6, 16);
  const rBlurLarge = clamp(Math.round(rCloseLarge * 0.45), 3, 7);

  const smallBgR = estimateSmoothBgChannel(gridR, bw, bh, rCloseSmall, rBlurSmall);
  const smallBgG = estimateSmoothBgChannel(gridG, bw, bh, rCloseSmall, rBlurSmall);
  const smallBgB = estimateSmoothBgChannel(gridB, bw, bh, rCloseSmall, rBlurSmall);

  const largeBgR = estimateSmoothBgChannel(gridR, bw, bh, rCloseLarge, rBlurLarge);
  const largeBgG = estimateSmoothBgChannel(gridG, bw, bh, rCloseLarge, rBlurLarge);
  const largeBgB = estimateSmoothBgChannel(gridB, bw, bh, rCloseLarge, rBlurLarge);

  const rawFollowWeight = new Float32Array(bw * bh);
  for (let k = 0; k < bw * bh; k++) {
    const sL = 0.299 * smallBgR[k] + 0.587 * smallBgG[k] + 0.114 * smallBgB[k];
    const lL = 0.299 * largeBgR[k] + 0.587 * largeBgG[k] + 0.114 * largeBgB[k];
    const gChroma = Math.max(gridR[k], gridG[k], gridB[k]) - Math.min(gridR[k], gridG[k], gridB[k]);
    const isPaperToneShadow = smoothstep(0.62, 0.76, sL / Math.max(20, lL));
    const isNeutralCast = 1 - smoothstep(28, 52, gChroma);
    rawFollowWeight[k] = isPaperToneShadow * isNeutralCast;
  }
  const followWeight = fastSeparableBoxBlur(rawFollowWeight, bw, bh, 2);

  const bgGridR = new Float32Array(bw * bh);
  const bgGridG = new Float32Array(bw * bh);
  const bgGridB = new Float32Array(bw * bh);
  const bgGridL = new Float32Array(bw * bh);
  for (let k = 0; k < bw * bh; k++) {
    const wSmall = clamp(followWeight[k], 0, 1);
    const wLarge = 1 - wSmall;
    const r = largeBgR[k] * wLarge + smallBgR[k] * wSmall;
    const g = largeBgG[k] * wLarge + smallBgG[k] * wSmall;
    const b = largeBgB[k] * wLarge + smallBgB[k] * wSmall;
    bgGridR[k] = r;
    bgGridG[k] = g;
    bgGridB[k] = b;
    bgGridL[k] = 0.299 * r + 0.587 * g + 0.114 * b;
  }

  // Estimate dominant well-lit base paper color across bright background grid tiles
  // so Enhanced Color preserves authentic yellow/cream/pastel paper hues instead of bleaching them white.
  const sortedBgIdx = Array.from({ length: bw * bh }, (_, k) => k).sort((a, b) => bgGridL[a] - bgGridL[b]);
  const topStart = Math.floor(sortedBgIdx.length * 0.58);
  const topEnd = Math.max(topStart + 1, Math.floor(sortedBgIdx.length * 0.90));
  let anchorRSum = 0;
  let anchorGSum = 0;
  let anchorBSum = 0;
  let anchorCount = 0;
  for (let t = topStart; t < topEnd; t++) {
    const k = sortedBgIdx[t];
    anchorRSum += bgGridR[k];
    anchorGSum += bgGridG[k];
    anchorBSum += bgGridB[k];
    anchorCount++;
  }
  const anchorR = anchorCount > 0 ? anchorRSum / anchorCount : 240;
  const anchorG = anchorCount > 0 ? anchorGSum / anchorCount : 240;
  const anchorB = anchorCount > 0 ? anchorBSum / anchorCount : 240;
  const anchorLuma = Math.max(40, 0.299 * anchorR + 0.587 * anchorG + 0.114 * anchorB);
  const anchorChroma = Math.max(anchorR, anchorG, anchorB) - Math.min(anchorR, anchorG, anchorB);
  // Warm thermal tungsten receipts typically stay <= 28 chroma; yellow/cream/colored menus sit >= 38+
  const paperTintPreserve = smoothstep(32, 56, anchorChroma);
  const tintNormR = anchorR / anchorLuma;
  const tintNormG = anchorG / anchorLuma;
  const tintNormB = anchorB / anchorLuma;
  const maxTintScale = Math.max(1, tintNormR, tintNormG, tintNormB);

  // Bilinearly upsample RGB & luminance illumination field + reflectance ratios
  const ratioR = new Float32Array(total);
  const ratioG = new Float32Array(total);
  const ratioB = new Float32Array(total);
  const ratios = new Float32Array(total);
  const ratioHist = new Uint32Array(256);

  const scaleToGridX = (bw - 1) / Math.max(1, w - 1);
  const scaleToGridY = (bh - 1) / Math.max(1, h - 1);

  for (let y = 0; y < h; y++) {
    const fy = y * scaleToGridY;
    const y0 = Math.min(bh - 1, fy | 0);
    const y1 = Math.min(bh - 1, y0 + 1);
    const wy = fy - y0;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const fx = x * scaleToGridX;
      const x0 = Math.min(bw - 1, fx | 0);
      const x1 = Math.min(bw - 1, x0 + 1);
      const wx = fx - x0;

      const i00 = y0 * bw + x0;
      const i10 = y0 * bw + x1;
      const i01 = y1 * bw + x0;
      const i11 = y1 * bw + x1;
      const w00 = (1 - wx) * (1 - wy);
      const w10 = wx * (1 - wy);
      const w01 = (1 - wx) * wy;
      const w11 = wx * wy;

      const bgR = Math.max(42, bgGridR[i00] * w00 + bgGridR[i10] * w10 + bgGridR[i01] * w01 + bgGridR[i11] * w11);
      const bgG = Math.max(42, bgGridG[i00] * w00 + bgGridG[i10] * w10 + bgGridG[i01] * w01 + bgGridG[i11] * w11);
      const bgB = Math.max(42, bgGridB[i00] * w00 + bgGridB[i10] * w10 + bgGridB[i01] * w01 + bgGridB[i11] * w11);

      const i = row + x;
      const rr = clamp((rArr[i] + 10) / (bgR + 10), 0, 1.18);
      const rg = clamp((gArr[i] + 10) / (bgG + 10), 0, 1.18);
      const rb = clamp((bArr[i] + 10) / (bgB + 10), 0, 1.18);
      ratioR[i] = rr;
      ratioG[i] = rg;
      ratioB[i] = rb;

      const lumR = clamp(0.299 * rr + 0.587 * rg + 0.114 * rb, 0, 1.15);
      ratios[i] = lumR;
      const bin = ((lumR / 1.15) * 255 + 0.5) | 0;
      ratioHist[bin > 255 ? 255 : bin]++;
    }
  }

  // Local neighborhood mean ratio to boost subtle thermal digits inside creases while suppressing broad noise
  const minDim = Math.min(w, h);
  const localMeanR = fastSeparableBoxBlur(ratios, w, h, clamp(Math.round(minDim * 0.015), 4, 14));

  let cum = 0;
  let p03Ratio = 0.55;
  let p14Ratio = 0.72;
  let p62Ratio = 0.95;
  let gotP03 = false;
  let gotP14 = false;
  for (let b = 0; b < 256; b++) {
    cum += ratioHist[b];
    const rVal = (b / 255) * 1.15;
    if (!gotP03 && cum >= total * 0.03) {
      p03Ratio = rVal;
      gotP03 = true;
    }
    if (!gotP14 && cum >= total * 0.14) {
      p14Ratio = rVal;
      gotP14 = true;
    }
    if (cum >= total * 0.62) {
      p62Ratio = rVal;
      break;
    }
  }

  const paperAnchor = clamp(Math.min(0.955, p62Ratio * 0.968), 0.85, 0.955);
  const inkRefRatio = p03Ratio * 0.38 + p14Ratio * 0.62;
  const inkDepth = clamp(paperAnchor - inkRefRatio, 0.05, 0.68);
  const isFaintThermal = inkDepth < 0.27;

  // Continuous C1 tone curve bands (NO hard binary jump -> zero speckling & smooth anti-aliased digits)
  const noiseGate = isFaintThermal ? 0.036 : 0.048;
  const edgeFadeTop = noiseGate + (isFaintThermal ? 0.085 : 0.105);
  const inkSolid = clamp(
    (paperAnchor - inkRefRatio * 0.64) / Math.max(0.20, paperAnchor),
    0.24,
    0.72
  );
  const invSolidSpan = 1 / Math.max(0.14, inkSolid - noiseGate);
  const adaptiveGamma =
    mode === 'document'
      ? clamp(1.85 + (0.45 - inkDepth) * 2.1, 1.75, 2.95)
      : clamp(1.52 + (0.45 - inkDepth) * 1.85, 1.42, 2.65);

  const gammaLut = new Float32Array(1025);
  for (let k = 0; k <= 1024; k++) {
    gammaLut[k] = Math.pow(k / 1024, adaptiveGamma);
  }

  // Natural paper target: neutral crisp white on thermal receipts & Document mode,
  // while colored/yellow/cream menus keep headroom so dominant channel doesn't clip out of hue.
  const tintedCap = clamp(Math.round(244 / maxTintScale), 205, 244);
  const paperFloorLuma =
    mode === 'document'
      ? 245
      : Math.round(237 * (1 - paperTintPreserve) + Math.min(234, tintedCap - 8) * paperTintPreserve);
  const paperCeilLuma =
    mode === 'document'
      ? 252
      : Math.round(246 * (1 - paperTintPreserve) + tintedCap * paperTintPreserve);
  const targetInkFloor = mode === 'document' ? 12 : 20;
  const targetInkShoulder = mode === 'document' ? 185 : 198;

  const normLuma = new Float32Array(total);
  let paperPixels = 0;
  let inkPixels = 0;

  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    const origR = rArr[i];
    const origG = gArr[i];
    const origB = bArr[i];
    const origL = Math.max(14, luma[i]);
    const chroma = Math.max(origR, origG, origB) - Math.min(origR, origG, origB);

    const rr = ratioR[i];
    const rg = ratioG[i];
    const rb = ratioB[i];
    const ratio = ratios[i];
    const localR = localMeanR[i];

    const globalDeficit = ratio < paperAnchor ? (paperAnchor - ratio) / Math.max(0.20, paperAnchor) : 0;
    const localDip = ratio < localR ? (localR - ratio) / Math.max(0.20, localR) : 0;
    const inkStrength = Math.max(globalDeficit * 0.94, localDip * 1.42 + globalDeficit * 0.34);

    // Continuous paper radiance with gentle highlight rolloff (prevents flat white 255 clipping)
    const tTop = clamp((ratio - (paperAnchor - 0.04)) / 0.14, 0, 1);
    const paperY = paperFloorLuma + smoothstep(0, 1, tTop) * (paperCeilLuma - paperFloorLuma);

    // Smooth continuous ink curve
    const tDark = clamp((inkStrength - noiseGate) * invSolidSpan, 0, 1);
    const tInk = 1 - tDark;
    const gammaY = targetInkFloor + gammaLut[(tInk * 1024 + 0.5) | 0] * (targetInkShoulder - targetInkFloor);

    // Smooth C1 blend across anti-aliased edge transition [noiseGate .. edgeFadeTop]
    const inkMix = smoothstep(noiseGate, edgeFadeTop, inkStrength);
    let enhancedY = paperY * (1 - inkMix) + gammaY * inkMix;

    // Preserve natural bright hue floor on vivid brand logos/stamps/decorative borders in Enhanced Color
    if (mode === 'enhanced_color' && chroma >= 26 && inkMix > 0.25) {
      const colorFloor = clamp(32 + chroma * 0.58, 32, 134);
      if (enhancedY < colorFloor) {
        enhancedY = enhancedY + (colorFloor - enhancedY) * smoothstep(26, 56, chroma);
      }
    }

    if (inkMix < 0.2) paperPixels++;
    if (enhancedY < 188) inkPixels++;

    normLuma[i] = enhancedY;

    // White-balanced reflectance color restoration using (ratioR, ratioG, ratioB)
    const ratioLuma = Math.max(0.08, ratio);
    const wbR = clamp(enhancedY * (rr / ratioLuma), 0, 255);
    const wbG = clamp(enhancedY * (rg / ratioLuma), 0, 255);
    const wbB = clamp(enhancedY * (rb / ratioLuma), 0, 255);

    if (mode === 'document') {
      // Document: crisp clean neutral white paper + deep ink; faint tint only on saturated stamps
      const keepColorFactor = inkMix > 0.45 && chroma > 48 ? 0.22 * inkMix : 0.02;
      data[idx] = clamp(Math.round(enhancedY + (wbR - enhancedY) * keepColorFactor), 0, 255);
      data[idx + 1] = clamp(Math.round(enhancedY + (wbG - enhancedY) * keepColorFactor), 0, 255);
      data[idx + 2] = clamp(Math.round(enhancedY + (wbB - enhancedY) * keepColorFactor), 0, 255);
    } else {
      // Enhanced Color:
      // 1) Neutral/thermal receipts: softly clean warm/cool cast on paper while keeping stamps vivid
      // 2) Colored/yellow/cream menus: preserve authentic paper hue & borders cleanly while removing shadows
      const bgCastStrip = smoothstep(18, 48, chroma);
      const keepThermalFactor = 0.08 + bgCastStrip * (0.48 + 0.40 * smoothstep(24, 72, chroma));
      const baseR = enhancedY + (wbR - enhancedY) * keepThermalFactor;
      const baseG = enhancedY + (wbG - enhancedY) * keepThermalFactor;
      const baseB = enhancedY + (wbB - enhancedY) * keepThermalFactor;

      // Scalar illumination color restoration preserves yellow paper & decorative borders without bleaching
      const paperAnchoredR = clamp(enhancedY * tintNormR, 0, 255);
      const paperAnchoredG = clamp(enhancedY * tintNormG, 0, 255);
      const paperAnchoredB = clamp(enhancedY * tintNormB, 0, 255);
      const scalarR = clamp(origR * (enhancedY / origL), 0, 255);
      const scalarG = clamp(origG * (enhancedY / origL), 0, 255);
      const scalarB = clamp(origB * (enhancedY / origL), 0, 255);
      const stampStrength = smoothstep(24, 62, chroma) * smoothstep(0.15, 0.55, inkMix);
      const colorMenuR = paperAnchoredR * (1 - stampStrength) + scalarR * stampStrength;
      const colorMenuG = paperAnchoredG * (1 - stampStrength) + scalarG * stampStrength;
      const colorMenuB = paperAnchoredB * (1 - stampStrength) + scalarB * stampStrength;

      const tintMix = paperTintPreserve * (1 - inkMix * 0.65);
      data[idx] = clamp(Math.round(baseR * (1 - tintMix) + colorMenuR * tintMix), 0, 255);
      data[idx + 1] = clamp(Math.round(baseG * (1 - tintMix) + colorMenuG * tintMix), 0, 255);
      data[idx + 2] = clamp(Math.round(baseB * (1 - tintMix) + colorMenuB * tintMix), 0, 255);
    }
  }

  // Degeneracy sanity guard
  if (paperPixels / total < 0.08 || inkPixels / total < 0.0012) {
    return false;
  }

  // 2. Noise-cored stroke-aware 3x3 sharpening (sharpens glyph edges without amplifying flat paper noise)
  const copy = new Uint8ClampedArray(data);
  const strength = mode === 'document' ? 0.46 : 0.38;
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      const gBlur =
        (normLuma[i - w - 1] +
          normLuma[i - w] * 2 +
          normLuma[i - w + 1] +
          normLuma[i - 1] * 2 +
          normLuma[i] * 4 +
          normLuma[i + 1] * 2 +
          normLuma[i + w - 1] +
          normLuma[i + w] * 2 +
          normLuma[i + w + 1]) /
        16;
      const lap = normLuma[i] - gBlur;
      const absLap = Math.abs(lap);
      if (absLap <= 2.6) continue;
      const coring = smoothstep(2.6, 12.0, absLap);
      const delta = clamp(lap * strength * coring, -28, 28);
      const idx = i * 4;
      data[idx] = clamp(Math.round(copy[idx] + delta), 0, 255);
      data[idx + 1] = clamp(Math.round(copy[idx + 1] + delta), 0, 255);
      data[idx + 2] = clamp(Math.round(copy[idx + 2] + delta), 0, 255);
    }
  }

  return true;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('Waktu memuat gambar struk habis.'));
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
      reject(new Error('Gagal membaca gambar struk.'));
    };
    img.src = src;
  });
}

async function compressCanvasToJpegLimit(
  sourceCanvas: HTMLCanvasElement,
  maxBytes = MAX_STORAGE_IMAGE_BYTES
): Promise<{ blob: Blob; dataUrl: string; sizeBytes: number }> {
  const scales = [1, 0.85, 0.72, 0.58];
  const qHigh = 0.84;
  const qLow = 0.36;

  const workCanvas = document.createElement('canvas');
  const workCtx = workCanvas.getContext('2d');
  if (!workCtx) {
    throw new Error('Canvas 2D tidak tersedia.');
  }

  const encode = (q: number) =>
    new Promise<Blob>((resolve, reject) => {
      workCanvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Gagal membuat JPEG hasil scan.'))),
        'image/jpeg',
        q
      );
    });

  for (const scale of scales) {
    const targetW = Math.max(160, Math.round(sourceCanvas.width * scale));
    const targetH = Math.max(160, Math.round(sourceCanvas.height * scale));
    workCanvas.width = targetW;
    workCanvas.height = targetH;
    workCtx.fillStyle = '#ffffff';
    workCtx.fillRect(0, 0, targetW, targetH);
    workCtx.drawImage(sourceCanvas, 0, 0, targetW, targetH);

    // 1) Try qHigh fast path (1 encode)
    const highBlob = await encode(qHigh);
    if (highBlob.size <= maxBytes) {
      const dataUrl = await blobToDataUrl(highBlob);
      return { blob: highBlob, dataUrl, sizeBytes: highBlob.size };
    }

    // 2) Check lowest acceptable quality at this scale before binary searching
    const lowBlob = await encode(qLow);
    if (lowBlob.size > maxBytes) {
      continue;
    }

    // 3) Binary search between [qLow..qHigh] (3 iterations)
    let lo = qLow;
    let hi = qHigh;
    let bestFitting = lowBlob;
    for (let iter = 0; iter < 3; iter++) {
      const mid = (lo + hi) * 0.5;
      const candidate = await encode(mid);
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

  throw new Error('Ukuran hasil scan melebihi batas 200 KB.');
}

function estimateRectifiedDimensions(
  quad: ReceiptQuad,
  srcW: number,
  srcH: number,
  maxLongEdge = 1600,
  maxTotalPixels = 1_650_000
): { outW: number; outH: number } {
  const topW = dist(quad.tl, quad.tr);
  const botW = dist(quad.bl, quad.br);
  const leftH = dist(quad.tl, quad.bl);
  const rightH = dist(quad.tr, quad.br);

  const midLeft = { x: (quad.tl.x + quad.bl.x) * 0.5, y: (quad.tl.y + quad.bl.y) * 0.5 };
  const midRight = { x: (quad.tr.x + quad.br.x) * 0.5, y: (quad.tr.y + quad.br.y) * 0.5 };
  const midTop = { x: (quad.tl.x + quad.tr.x) * 0.5, y: (quad.tl.y + quad.tr.y) * 0.5 };
  const midBot = { x: (quad.bl.x + quad.br.x) * 0.5, y: (quad.bl.y + quad.br.y) * 0.5 };

  const orthoW = Math.max((topW + botW) * 0.5, dist(midLeft, midRight));
  const orthoH = Math.max((leftH + rightH) * 0.5, dist(midTop, midBot));
  const orthoAspect = Math.max(0.16, orthoW / Math.max(1, orthoH));

  // Projective aspect recovery (Zhang/Whitehead planar rectangle estimator) when perspective taper is clear
  let aspect = orthoAspect;
  const cx = srcW * 0.5;
  const cy = srcH * 0.5;
  const toH = (p: Point2D): [number, number, number] => [p.x - cx, p.y - cy, 1];
  const cross3 = (a: [number, number, number], b: [number, number, number]): [number, number, number] => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const dot3 = (a: [number, number, number], b: [number, number, number]) =>
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  const m1 = toH(quad.tl);
  const m2 = toH(quad.tr);
  const m3 = toH(quad.br);
  const m4 = toH(quad.bl);
  const k2 = dot3(cross3(m1, m4), m3) / (dot3(cross3(m2, m4), m3) || 1e-9);
  const k3 = dot3(cross3(m1, m4), m2) / (dot3(cross3(m3, m4), m2) || 1e-9);

  if (Number.isFinite(k2) && Number.isFinite(k3) && Math.abs(k2 - 1) > 0.04 && Math.abs(k3 - 1) > 0.04) {
    const n2: [number, number, number] = [k2 * m2[0] - m1[0], k2 * m2[1] - m1[1], k2 - 1];
    const n3: [number, number, number] = [k3 * m3[0] - m1[0], k3 * m3[1] - m1[1], k3 - 1];
    const fSq = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2] || 1e-9);
    const maxSrcDim = Math.max(srcW, srcH);
    if (fSq > (maxSrcDim * 0.45) ** 2 && fSq < (maxSrcDim * 3.5) ** 2) {
      const estAspectSq =
        (n2[0] * n2[0] + n2[1] * n2[1] + fSq * n2[2] * n2[2]) /
        Math.max(1e-6, n3[0] * n3[0] + n3[1] * n3[1] + fSq * n3[2] * n3[2]);
      if (Number.isFinite(estAspectSq) && estAspectSq > 0) {
        const estAspect = Math.sqrt(estAspectSq);
        aspect = clamp(estAspect, orthoAspect * 0.6, orthoAspect * 1.65);
      }
    }
  }

  const baseLong = Math.max(orthoW, orthoH);
  const desiredLong = clamp(Math.round(baseLong * 1.12), 280, maxLongEdge);
  let outW: number;
  let outH: number;
  if (aspect >= 1) {
    outW = desiredLong;
    outH = Math.max(200, Math.round(desiredLong / aspect));
  } else {
    outH = desiredLong;
    outW = Math.max(200, Math.round(desiredLong * aspect));
  }

  const px = outW * outH;
  if (px > maxTotalPixels) {
    const s = Math.sqrt(maxTotalPixels / px);
    outW = Math.max(200, Math.round(outW * s));
    outH = Math.max(200, Math.round(outH * s));
  }
  return { outW, outH };
}

export function rotateRgbaByOrientation(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  orientation?: DocumentOrientation | null
): { pixels: Uint8ClampedArray; width: number; height: number; rotated: boolean } {
  if (!orientation || orientation === 'portrait' || orientation === 'landscape' || orientation === 'skewed') {
    return { pixels: rgba, width: w, height: h, rotated: false };
  }
  if (orientation === 'rotated_180') {
    const out = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      const sy = h - 1 - y;
      for (let x = 0; x < w; x++) {
        const sx = w - 1 - x;
        const sIdx = (sy * w + sx) * 4;
        const dIdx = (y * w + x) * 4;
        out[dIdx] = rgba[sIdx];
        out[dIdx + 1] = rgba[sIdx + 1];
        out[dIdx + 2] = rgba[sIdx + 2];
        out[dIdx + 3] = rgba[sIdx + 3];
      }
    }
    return { pixels: out, width: w, height: h, rotated: true };
  }
  if (orientation === 'rotated_90') {
    // Document text rotated 90 deg CW -> rotate 90 deg CCW to restore upright
    const outW = h;
    const outH = w;
    const out = new Uint8ClampedArray(outW * outH * 4);
    for (let ny = 0; ny < outH; ny++) {
      const sx = w - 1 - ny;
      for (let nx = 0; nx < outW; nx++) {
        const sy = nx;
        const sIdx = (sy * w + sx) * 4;
        const dIdx = (ny * outW + nx) * 4;
        out[dIdx] = rgba[sIdx];
        out[dIdx + 1] = rgba[sIdx + 1];
        out[dIdx + 2] = rgba[sIdx + 2];
        out[dIdx + 3] = rgba[sIdx + 3];
      }
    }
    return { pixels: out, width: outW, height: outH, rotated: true };
  }
  // orientation === 'rotated_270' -> text rotated 90 deg CCW -> rotate 90 deg CW to restore upright
  const outW = h;
  const outH = w;
  const out = new Uint8ClampedArray(outW * outH * 4);
  for (let ny = 0; ny < outH; ny++) {
    const sx = ny;
    for (let nx = 0; nx < outW; nx++) {
      const sy = h - 1 - nx;
      const sIdx = (sy * w + sx) * 4;
      const dIdx = (ny * outW + nx) * 4;
      out[dIdx] = rgba[sIdx];
      out[dIdx + 1] = rgba[sIdx + 1];
      out[dIdx + 2] = rgba[sIdx + 2];
      out[dIdx + 3] = rgba[sIdx + 3];
    }
  }
  return { pixels: out, width: outW, height: outH, rotated: true };
}

/**
 * Pure pixel-level receipt crop + perspective warp + optional upright orientation + enhancement
 * (used directly or inside imageProcessor.worker.ts).
 */
export function processReceiptScanPixels(
  srcRgba: Uint8ClampedArray,
  workW: number,
  workH: number,
  mode: ReceiptScanMode,
  requestedQuad: ReceiptQuad | null,
  orientation?: DocumentOrientation | null
): {
  ok: boolean;
  workPixels?: Uint8ClampedArray;
  outW: number;
  outH: number;
  wasCropped: boolean;
  wasDeskewed: boolean;
  usedQuad: ReceiptQuad | null;
} {
  let outW = workW;
  let outH = workH;
  let workPixels: Uint8ClampedArray;
  let wasCropped = false;
  let wasDeskewed = false;
  let usedQuad: ReceiptQuad | null = null;

  if (
    requestedQuad &&
    validateReceiptQuad(requestedQuad, workW, workH, { allowFullFrame: true }).valid
  ) {
    const rectDims = estimateRectifiedDimensions(requestedQuad, workW, workH, 1600, 1_650_000);
    outW = rectDims.outW;
    outH = rectDims.outH;

    workPixels = warpPerspectiveRgba(
      srcRgba,
      workW,
      workH,
      outW,
      outH,
      requestedQuad
    );
    wasCropped = true;
    wasDeskewed = true;
    usedQuad = requestedQuad;
  } else {
    workPixels = new Uint8ClampedArray(srcRgba);
  }

  if (mode !== 'original_color' && orientation) {
    const rot = rotateRgbaByOrientation(workPixels, outW, outH, orientation);
    if (rot.rotated) {
      workPixels = rot.pixels;
      outW = rot.width;
      outH = rot.height;
      wasDeskewed = true;
    }
  }

  const filterOk = enhanceReceiptRgba(workPixels, outW, outH, mode);
  if (!filterOk) {
    return {
      ok: false,
      outW: workW,
      outH: workH,
      wasCropped: false,
      wasDeskewed: false,
      usedQuad: null,
    };
  }

  return {
    ok: true,
    workPixels,
    outW,
    outH,
    wasCropped,
    wasDeskewed,
    usedQuad,
  };
}

/**
 * Pure pixel-level high-contrast proof inspection pass (shared with Web Worker).
 */
export function enhanceProofInspectionPixels(
  data: Uint8ClampedArray,
  w: number,
  h: number
): Uint8ClampedArray {
  const copy = new Uint8ClampedArray(data);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = (row + x) * 4;
      const topIdx = ((y - 1) * w + x) * 4;
      const botIdx = ((y + 1) * w + x) * 4;
      const leftIdx = idx - 4;
      const rightIdx = idx + 4;
      for (let c = 0; c < 3; c++) {
        const center = copy[idx + c];
        const avgNeighbor =
          (copy[topIdx + c] + copy[botIdx + c] + copy[leftIdx + c] + copy[rightIdx + c]) * 0.25;
        const contrasted = 128 + (center - 128) * 1.28;
        const sharpened = contrasted + (center - avgNeighbor) * 0.75;
        data[idx + c] = clamp(Math.round(sharpened), 0, 255);
      }
    }
  }
  return data;
}

// Lazy singleton Web Worker bridge so heavy mobile pixel loops never freeze the UI thread
let cachedImageWorker: Worker | null = null;
let imageWorkerDisabled = false;
let workerReqSeq = 0;
const pendingWorkerRequests = new Map<
  number,
  { resolve: (val: any) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
>();

function getImageProcessorWorker(): Worker | null {
  if (imageWorkerDisabled || typeof window === 'undefined' || typeof Worker === 'undefined') {
    return null;
  }
  if (cachedImageWorker) return cachedImageWorker;
  try {
    const worker = new Worker(
      new URL('../workers/imageProcessor.worker.ts', import.meta.url),
      { type: 'module' }
    );
    worker.onmessage = (event: MessageEvent) => {
      const msg = event.data;
      if (!msg || typeof msg.id !== 'number') return;
      const pending = pendingWorkerRequests.get(msg.id);
      if (!pending) return;
      pendingWorkerRequests.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(new Error(msg.error));
      } else {
        pending.resolve(msg.result);
      }
    };
    worker.onerror = () => {
      imageWorkerDisabled = true;
      cachedImageWorker = null;
      for (const [id, pending] of pendingWorkerRequests.entries()) {
        clearTimeout(pending.timer);
        pending.reject(new Error('Image worker crashed'));
        pendingWorkerRequests.delete(id);
      }
      try {
        worker.terminate();
      } catch {}
    };
    cachedImageWorker = worker;
    return worker;
  } catch {
    imageWorkerDisabled = true;
    return null;
  }
}

function callImageWorker<T>(
  payload: Record<string, unknown>,
  transfer: Transferable[] = [],
  timeoutMs = 15000
): Promise<T | null> {
  const worker = getImageProcessorWorker();
  if (!worker) return Promise.resolve(null);
  const id = ++workerReqSeq;
  return new Promise<T | null>((resolve) => {
    const timer = setTimeout(() => {
      pendingWorkerRequests.delete(id);
      resolve(null);
    }, timeoutMs);
    pendingWorkerRequests.set(id, {
      resolve: (val: T) => resolve(val),
      reject: () => resolve(null),
      timer,
    });
    try {
      worker.postMessage({ id, ...payload }, transfer);
    } catch {
      pendingWorkerRequests.delete(id);
      clearTimeout(timer);
      resolve(null);
    }
  });
}

async function decodeReceiptSourceToDrawable(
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
      // Fallback to HTMLImageElement
    }
  }
  let objectUrl: string | null = null;
  const srcUrl = typeof source === 'string' ? source : (objectUrl = URL.createObjectURL(source));
  try {
    const img = await loadImage(srcUrl);
    return {
      drawable: img,
      width: img.naturalWidth || img.width || 960,
      height: img.naturalHeight || img.height || 1280,
      cleanup: () => {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      },
    };
  } catch (err) {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

export function scaleNormalizedQuadToPixels(
  norm: NormalizedReceiptQuad,
  w: number,
  h: number
): ReceiptQuad {
  const maxX = Math.max(1, w - 1);
  const maxY = Math.max(1, h - 1);
  return orderQuadCorners([
    { x: clamp(norm.tl.x * w, 0, maxX), y: clamp(norm.tl.y * h, 0, maxY) },
    { x: clamp(norm.tr.x * w, 0, maxX), y: clamp(norm.tr.y * h, 0, maxY) },
    { x: clamp(norm.br.x * w, 0, maxX), y: clamp(norm.br.y * h, 0, maxY) },
    { x: clamp(norm.bl.x * w, 0, maxX), y: clamp(norm.bl.y * h, 0, maxY) },
  ]);
}

function isPointSkinTone(rgba: Uint8ClampedArray, w: number, h: number, px: number, py: number): boolean {
  const x = clamp(Math.round(px), 0, w - 1);
  const y = clamp(Math.round(py), 0, h - 1);
  const idx = (y * w + x) * 4;
  const r = rgba[idx];
  const g = rgba[idx + 1];
  const b = rgba[idx + 2];
  const chroma = Math.max(r, g, b) - Math.min(r, g, b);
  return r > b + 20 && r - g > 6 && chroma > 24 && r > 90;
}

export function applyFingerSafeOuterMargin(
  quad: ReceiptQuad,
  w: number,
  h: number,
  rgba?: Uint8ClampedArray
): ReceiptQuad {
  const qCenter = {
    x: (quad.tl.x + quad.tr.x + quad.br.x + quad.bl.x) * 0.25,
    y: (quad.tl.y + quad.tr.y + quad.br.y + quad.bl.y) * 0.25,
  };
  const padPx = Math.max(2, Math.min(w, h) * 0.006);
  const expandCorner = (pt: Point2D): Point2D => {
    const dx = pt.x - qCenter.x;
    const dy = pt.y - qCenter.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    if (rgba) {
      for (const probeDist of [4, 10]) {
        if (isPointSkinTone(rgba, w, h, pt.x + ux * probeDist, pt.y + uy * probeDist)) {
          return { x: pt.x, y: pt.y };
        }
      }
    }
    return {
      x: clamp(pt.x + dx * 0.005 + ux * padPx * 0.5, 0, w - 1),
      y: clamp(pt.y + dy * 0.005 + uy * padPx * 0.5, 0, h - 1),
    };
  };
  return {
    tl: expandCorner(quad.tl),
    tr: expandCorner(quad.tr),
    br: expandCorner(quad.br),
    bl: expandCorner(quad.bl),
  };
}

/**
 * Hybrid AI + Computer Vision edge refiner:
 * Tightens Gemini Vision's 4 polygon sides within a narrow ±2.2% band using local RGB+luma
 * boundary contrast (works on both white thermal paper and colored/yellow/cream menus),
 * while guarding strictly against collapsing inward across decorative menu borders.
 */
export function refineAiQuadHybrid(
  quad: ReceiptQuad,
  rgba: Uint8ClampedArray,
  w: number,
  h: number
): ReceiptQuad {
  if (!rgba || rgba.length < w * h * 4 || w < 60 || h < 60) return quad;
  const ordered = orderQuadCorners([quad.tl, quad.tr, quad.br, quad.bl]);
  const corners = [ordered.tl, ordered.tr, ordered.br, ordered.bl];
  const cx = (ordered.tl.x + ordered.tr.x + ordered.br.x + ordered.bl.x) * 0.25;
  const cy = (ordered.tl.y + ordered.tr.y + ordered.br.y + ordered.bl.y) * 0.25;
  const searchRadius = clamp(Math.round(Math.min(w, h) * 0.022), 3, 18);
  const inlierTol = Math.max(1.8, Math.min(w, h) * 0.009);
  const refinedLines: Array<{ a: number; b: number; c: number }> = [];

  const sampleRgb = (px: number, py: number): [number, number, number] => {
    const ix = clamp(Math.round(px), 0, w - 1);
    const iy = clamp(Math.round(py), 0, h - 1);
    const idx = (iy * w + ix) * 4;
    return [rgba[idx], rgba[idx + 1], rgba[idx + 2]];
  };

  for (let s = 0; s < 4; s++) {
    const a = corners[s];
    const b = corners[(s + 1) % 4];
    const edgeLen = dist(a, b);
    if (edgeLen < 24) return ordered;

    const tx = (b.x - a.x) / edgeLen;
    const ty = (b.y - a.y) / edgeLen;
    let nx = -ty;
    let ny = tx;
    const midX = (a.x + b.x) * 0.5;
    const midY = (a.y + b.y) * 0.5;
    if (nx * (cx - midX) + ny * (cy - midY) < 0) {
      nx = -nx;
      ny = -ny;
    }

    const snappedPts: Point2D[] = [];
    const stations = 19;
    const stepProbe = Math.max(2, Math.round(searchRadius * 0.32));

    for (let st = 0; st < stations; st++) {
      const frac = 0.12 + (0.76 * st) / (stations - 1);
      const bx = a.x + (b.x - a.x) * frac;
      const by = a.y + (b.y - a.y) * frac;

      // Anchor reference inside document ~14px inward so moving inward across a printed border can be detected
      const deepIn = sampleRgb(bx + nx * (stepProbe * 3.2), by + ny * (stepProbe * 3.2));

      let bestOffset = 0;
      let bestScore = -Infinity;
      const offStep = searchRadius > 10 ? 2 : 1;

      for (let off = -searchRadius; off <= searchRadius; off += offStep) {
        const px = bx + nx * off;
        const py = by + ny * off;
        if (px < 1 || px >= w - 1 || py < 1 || py >= h - 1) continue;
        if (isPointSkinTone(rgba, w, h, px - nx * 3, py - ny * 3)) continue;

        const in1 = sampleRgb(px + nx * stepProbe, py + ny * stepProbe);
        const in2 = sampleRgb(px + nx * (stepProbe * 1.8), py + ny * (stepProbe * 1.8));
        const inR = (in1[0] + in2[0]) * 0.5;
        const inG = (in1[1] + in2[1]) * 0.5;
        const inB = (in1[2] + in2[2]) * 0.5;

        const out1 = sampleRgb(px - nx * stepProbe, py - ny * stepProbe);
        const out2 = sampleRgb(px - nx * (stepProbe * 1.8), py - ny * (stepProbe * 1.8));
        const outR = (out1[0] + out2[0]) * 0.5;
        const outG = (out1[1] + out2[1]) * 0.5;
        const outB = (out1[2] + out2[2]) * 0.5;

        const diffRgb = Math.hypot(inR - outR, inG - outG, inB - outB);
        if (diffRgb < 16) continue;

        // Guard: if moving inward (off > 2) leaves paper-like pixels outside off, reject snapping onto inner border!
        let innerBorderPenalty = 0;
        if (off > 2) {
          const outsidePaperDist = Math.hypot(outR - deepIn[0], outG - deepIn[1], outB - deepIn[2]);
          if (outsidePaperDist < 24) {
            innerBorderPenalty = 28;
          }
        }

        const score = diffRgb - Math.abs(off) * 1.35 - innerBorderPenalty;
        if (score > bestScore) {
          bestScore = score;
          bestOffset = off;
        }
      }

      if (bestScore >= 18) {
        snappedPts.push({
          x: clamp(bx + nx * bestOffset, 0, w - 1),
          y: clamp(by + ny * bestOffset, 0, h - 1),
        });
      }
    }

    const line =
      snappedPts.length >= 6
        ? fitLineRobustRansacTLS(snappedPts, inlierTol)
        : fitLineTLS([a, b, { x: midX, y: midY }]);
    if (!line) return ordered;
    refinedLines.push(line);
  }

  const pts: Point2D[] = [];
  const padBound = Math.max(w, h) * 0.03;
  for (let i = 0; i < 4; i++) {
    const inter = intersectLines(refinedLines[(i + 3) % 4], refinedLines[i]);
    if (
      !inter ||
      inter.x < -padBound ||
      inter.x > w - 1 + padBound ||
      inter.y < -padBound ||
      inter.y > h - 1 + padBound
    ) {
      return ordered;
    }
    pts.push({
      x: clamp(inter.x, 0, w - 1),
      y: clamp(inter.y, 0, h - 1),
    });
  }

  const candidate = orderQuadCorners(pts);
  if (!validateReceiptQuad(candidate, w, h, { allowFullFrame: true }).valid) return ordered;

  const oldArea = polygonArea([ordered.tl, ordered.tr, ordered.br, ordered.bl]);
  const newArea = polygonArea([candidate.tl, candidate.tr, candidate.br, candidate.bl]);
  if (newArea < oldArea * 0.92 || newArea > oldArea * 1.07) return ordered;

  const maxShift = Math.max(
    dist(ordered.tl, candidate.tl),
    dist(ordered.tr, candidate.tr),
    dist(ordered.br, candidate.br),
    dist(ordered.bl, candidate.bl)
  );
  if (maxShift > Math.max(6, Math.min(w, h) * 0.032)) return ordered;

  return candidate;
}

/** Tebakan kontur sering kena tulisan di pinggir struk yang panjang, jadi keempat sisinya dilebarkan. */
function widenContourQuad(q: ReceiptQuad, w: number, h: number): ReceiptQuad {
  const across = (dist(q.tl, q.tr) + dist(q.bl, q.br)) / 2;
  const down = (dist(q.tl, q.bl) + dist(q.tr, q.br)) / 2;
  const pad = Math.min(across, down) * 0.08;
  // Titik digeser menjauh dari kedua tetangganya
  const push = (p: Point2D, a: Point2D, b: Point2D): Point2D => {
    const da = dist(p, a) || 1;
    const db = dist(p, b) || 1;
    return {
      x: clamp(p.x + ((p.x - a.x) / da + (p.x - b.x) / db) * pad, 0, w - 1),
      y: clamp(p.y + ((p.y - a.y) / da + (p.y - b.y) / db) * pad, 0, h - 1),
    };
  };
  return {
    tl: push(q.tl, q.tr, q.bl),
    tr: push(q.tr, q.tl, q.br),
    br: push(q.br, q.bl, q.tr),
    bl: push(q.bl, q.br, q.tl),
  };
}

/**
 * Pure fusion of server Gemini Vision corner detection + hybrid CV edge refinement + local contour fallback.
 * Keeps AI accuracy priority when confident (>= 0.58), refines borders cleanly onto physical paper edges,
 * respects tight digital screenshots, prevents risky over-crop when uncertain, and carries documentOrientation.
 */
export function fuseAiAndLocalBoundary(params: {
  aiResult: AiReceiptCornerDetectionResult | null;
  localQuad: ReceiptQuad | null;
  localRawQuad: ReceiptQuad | null;
  localBoundary: BoundaryDetectionOutput;
  workW: number;
  workH: number;
  srcRgba?: Uint8ClampedArray;
}): {
  detectedQuad: ReceiptQuad | null;
  rawDetectedQuad: ReceiptQuad | null;
  isAlreadyTightFrame: boolean;
  detectionConfidence: number;
  detectionSource: 'gemini_vision' | 'local_contour' | 'tight_frame' | 'full_frame_fallback';
  documentOrientation: DocumentOrientation;
  lowConfidenceWarning: string | null;
} {
  const { aiResult, localQuad, localRawQuad, localBoundary, workW, workH, srcRgba } = params;
  const fallbackOrientation: DocumentOrientation = workW > workH * 1.15 ? 'landscape' : 'portrait';

  if (aiResult) {
    if (aiResult.detectionStatus === 'full_frame_digital' && aiResult.confidence >= 0.55) {
      return {
        detectedQuad: null,
        rawDetectedQuad: null,
        isAlreadyTightFrame: true,
        detectionConfidence: aiResult.confidence,
        detectionSource: 'tight_frame',
        documentOrientation: aiResult.documentOrientation || fallbackOrientation,
        lowConfidenceWarning: null,
      };
    }

    if (aiResult.detectionStatus === 'detected' && aiResult.corners && aiResult.confidence >= (aiResult.isApproximate ? 0.4 : 0.58)) {
      const aiPixelQuad = scaleNormalizedQuadToPixels(aiResult.corners, workW, workH);
      const val = validateReceiptQuad(aiPixelQuad, workW, workH, { allowFullFrame: true });
      if (val.valid) {
        const refinedRawQuad = srcRgba && !aiResult.isApproximate
          ? refineAiQuadHybrid(aiPixelQuad, srcRgba, workW, workH)
          : aiPixelQuad;
        const safeQuad = aiResult.isApproximate
          ? refinedRawQuad
          : applyFingerSafeOuterMargin(refinedRawQuad, workW, workH, srcRgba);
        return {
          detectedQuad: safeQuad,
          rawDetectedQuad: refinedRawQuad,
          isAlreadyTightFrame: false,
          detectionConfidence: aiResult.confidence,
          detectionSource: 'gemini_vision',
          documentOrientation: aiResult.documentOrientation || fallbackOrientation,
          lowConfidenceWarning: null,
        };
      }
    }
  }

  // Fallback to local contour detection only when local confidence is solid
  if (localBoundary.isAlreadyTightFrame && !aiResult?.detected) {
    return {
      detectedQuad: null,
      rawDetectedQuad: null,
      isAlreadyTightFrame: true,
      detectionConfidence: localBoundary.confidence,
      detectionSource: 'tight_frame',
      documentOrientation: aiResult?.documentOrientation || fallbackOrientation,
      lowConfidenceWarning: null,
    };
  }

  const localThreshold = aiResult?.detectionStatus === 'uncertain' ? 0.72 : 0.55;
  // Kalau AI yakin tidak ada struk, bentuk yang ditemukan kontur pasti benda lain
  if (localQuad && localBoundary.confidence >= localThreshold && aiResult?.receiptCount !== 0) {
    return {
      detectedQuad: widenContourQuad(localQuad, workW, workH),
      rawDetectedQuad: localRawQuad,
      isAlreadyTightFrame: false,
      detectionConfidence: localBoundary.confidence,
      detectionSource: 'local_contour',
      documentOrientation: aiResult?.documentOrientation || fallbackOrientation,
      lowConfidenceWarning:
        localBoundary.confidence < 0.70
          ? 'Batas struk terdeteksi dengan keyakinan sedang. Pakai "Atur sudut" kalau tepinya kurang pas.'
          : null,
    };
  }

  return {
    detectedQuad: null,
    rawDetectedQuad: null,
    isAlreadyTightFrame: false,
    detectionConfidence: aiResult?.confidence || localBoundary.confidence || 0,
    detectionSource: 'full_frame_fallback',
    documentOrientation: aiResult?.documentOrientation || fallbackOrientation,
    lowConfidenceWarning:
      'Batas kertas belum terdeteksi meyakinkan; frame penuh dipertahankan agar tulisan tidak terpotong.',
  };
}

const clientCornerCache = new Map<string, AiReceiptCornerDetectionResult>();
const clientCornerInFlight = new Map<string, Promise<AiReceiptCornerDetectionResult | null>>();

function fastDataUrlKey(s: string): string {
  let h = 2166136261;
  const step = Math.max(1, Math.floor(s.length / 256));
  for (let i = 0; i < s.length; i += step) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${s.length}_${(h >>> 0).toString(36)}`;
}

async function requestAiCornerDetection(
  detectJpegDataUrl: string,
  signal?: AbortSignal
): Promise<AiReceiptCornerDetectionResult | null> {
  if (typeof fetch !== 'function' || !detectJpegDataUrl) return null;
  if (signal?.aborted) return null;

  const key = fastDataUrlKey(detectJpegDataUrl);
  const cached = clientCornerCache.get(key);
  if (cached) return cached;

  const existingFlight = clientCornerInFlight.get(key);
  if (existingFlight) return existingFlight;

  const runPromise = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('AI corner timeout')), 18000);
    const onOuterAbort = () => controller.abort(signal?.reason);
    if (signal) {
      signal.addEventListener('abort', onOuterAbort, { once: true });
    }

    try {
      const resp = await fetch('/api/detect-receipt-corners', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: detectJpegDataUrl,
          mimeType: 'image/jpeg',
        }),
        signal: controller.signal,
      });
      if (!resp.ok) return null;
      const json = (await resp.json().catch(() => null)) as {
        success?: boolean;
        data?: AiReceiptCornerDetectionResult | null;
      } | null;
      if (json?.success && json.data) {
        if (clientCornerCache.size >= 24) {
          const oldest = clientCornerCache.keys().next().value;
          if (oldest) clientCornerCache.delete(oldest);
        }
        clientCornerCache.set(key, json.data);
        return json.data;
      }
      return null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      if (signal) {
        signal.removeEventListener('abort', onOuterAbort);
      }
      if (clientCornerInFlight.get(key) === runPromise) {
        clientCornerInFlight.delete(key);
      }
    }
  })();

  clientCornerInFlight.set(key, runPromise);
  return runPromise;
}

/** Mengambil ulang bagian struk dari foto asli, supaya struk kecil di foto besar tetap tajam. */
function cropReceiptDetail(
  drawable: CanvasImageSource,
  natW: number,
  natH: number,
  workW: number,
  workH: number,
  quad: ReceiptQuad
): ReceiptScanDraft['detail'] {
  const toNatX = natW / workW;
  const toNatY = natH / workH;
  const xs = [quad.tl.x, quad.tr.x, quad.br.x, quad.bl.x];
  const ys = [quad.tl.y, quad.tr.y, quad.br.y, quad.bl.y];
  const padX = (Math.max(...xs) - Math.min(...xs)) * 0.05 + 4;
  const padY = (Math.max(...ys) - Math.min(...ys)) * 0.05 + 4;
  const x0 = Math.max(0, Math.floor((Math.min(...xs) - padX) * toNatX));
  const y0 = Math.max(0, Math.floor((Math.min(...ys) - padY) * toNatY));
  const cropW = Math.min(natW, Math.ceil((Math.max(...xs) + padX) * toNatX)) - x0;
  const cropH = Math.min(natH, Math.ceil((Math.max(...ys) + padY) * toNatY)) - y0;
  if (cropW < 60 || cropH < 60) return undefined;
  const scale = Math.min(1, 1600 / Math.max(cropW, cropH), Math.sqrt(1_650_000 / (cropW * cropH)));
  if (scale * toNatX < 1.2) return undefined; // Tidak lebih tajam daripada yang sudah ada
  const w = Math.round(cropW * scale);
  const h = Math.round(cropH * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return undefined;
  ctx.drawImage(drawable, x0, y0, cropW, cropH, 0, 0, w, h);
  const map = (p: Point2D): Point2D => ({
    x: clamp((p.x * toNatX - x0) * scale, 0, w - 1),
    y: clamp((p.y * toNatY - y0) * scale, 0, h - 1),
  });
  return {
    rgba: ctx.getImageData(0, 0, w, h).data,
    w,
    h,
    quad: { tl: map(quad.tl), tr: map(quad.tr), br: map(quad.br), bl: map(quad.bl) },
  };
}

/**
 * Step 1 of interactive scan: compresses immutable original <= 200 KB JPEG, loads working pixel buffer,
 * and runs single-flight Gemini Vision + hybrid CV 4-corner detection (gracefully falling back to local/full-frame).
 */
export async function prepareReceiptScanDraft(
  source: File | Blob | string,
  options?: { signal?: AbortSignal; enableAiDetection?: boolean }
): Promise<ReceiptScanDraft> {
  const enableAi = options?.enableAiDetection ?? true;
  const [original, decoded] = await Promise.all([
    compressImageToJpegLimit(source, MAX_STORAGE_IMAGE_BYTES),
    decodeReceiptSourceToDrawable(source),
  ]);

  try {
    const natW = decoded.width;
    const natH = decoded.height;
    const maxDim = 1600;
    const scaleFactor = natW > maxDim || natH > maxDim ? Math.min(maxDim / natW, maxDim / natH) : 1;
    let workW = Math.max(160, Math.round(natW * scaleFactor));
    let workH = Math.max(160, Math.round(natH * scaleFactor));
    if (workW * workH > 1_650_000) {
      const pxScale = Math.sqrt(1_650_000 / (workW * workH));
      workW = Math.max(160, Math.round(workW * pxScale));
      workH = Math.max(160, Math.round(workH * pxScale));
    }

    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = workW;
    srcCanvas.height = workH;
    const srcCtx = srcCanvas.getContext('2d');
    if (!srcCtx) throw new Error('Canvas 2D tidak tersedia.');
    srcCtx.fillStyle = '#ffffff';
    srcCtx.fillRect(0, 0, workW, workH);
    srcCtx.drawImage(decoded.drawable, 0, 0, workW, workH);
    const srcRgba = srcCtx.getImageData(0, 0, workW, workH).data;

    // Downsampled ~320px analysis buffer for local worker contour detection
    const detectMax = 320;
    const detectScale = Math.min(1, detectMax / Math.max(workW, workH));
    const dW = Math.max(60, Math.round(workW * detectScale));
    const dH = Math.max(60, Math.round(workH * detectScale));
    const detectCanvas = document.createElement('canvas');
    detectCanvas.width = dW;
    detectCanvas.height = dH;
    const detectCtx = detectCanvas.getContext('2d');
    if (!detectCtx) throw new Error('Canvas 2D detection tidak tersedia.');
    detectCtx.drawImage(srcCanvas, 0, 0, dW, dH);

    // Compact <= 768px JPEG for Gemini Vision document boundary detection
    let aiDetectDataUrl = '';
    if (enableAi) {
      const aiMax = 768;
      const aiScale = Math.min(1, aiMax / Math.max(workW, workH));
      const aW = Math.max(120, Math.round(workW * aiScale));
      const aH = Math.max(120, Math.round(workH * aiScale));
      const aiCanvas = document.createElement('canvas');
      aiCanvas.width = aW;
      aiCanvas.height = aH;
      const aiCtx = aiCanvas.getContext('2d');
      if (aiCtx) {
        aiCtx.drawImage(srcCanvas, 0, 0, aW, aH);
        aiDetectDataUrl = aiCanvas.toDataURL('image/jpeg', 0.76);
      }
    }

    const detectPixels = new Uint8ClampedArray(detectCtx.getImageData(0, 0, dW, dH).data);
    const localPromise = (async () => {
      let boundary = await callImageWorker<BoundaryDetectionOutput>(
        { type: 'detect_boundary', buffer: detectPixels.buffer, width: dW, height: dH },
        [detectPixels.buffer]
      );
      if (!boundary) {
        const fallbackPixels =
          detectPixels.byteLength > 0 ? detectPixels : detectCtx.getImageData(0, 0, dW, dH).data;
        boundary = detectReceiptBoundaryFromRgba(fallbackPixels, dW, dH);
      }
      return boundary;
    })();

    const aiPromise =
      enableAi && aiDetectDataUrl
        ? requestAiCornerDetection(aiDetectDataUrl, options?.signal)
        : Promise.resolve(null);

    const [boundary, aiResult] = await Promise.all([localPromise, aiPromise]);

    const invX = workW / dW;
    const invY = workH / dH;
    const localQuad =
      boundary.quad && !boundary.isAlreadyTightFrame
        ? scaleQuad(boundary.quad, invX, invY, workW, workH)
        : null;
    const localRawQuad =
      boundary.rawQuad && !boundary.isAlreadyTightFrame
        ? scaleQuad(boundary.rawQuad, invX, invY, workW, workH)
        : null;

    const fused = fuseAiAndLocalBoundary({
      aiResult,
      localQuad,
      localRawQuad,
      localBoundary: boundary,
      workW,
      workH,
      srcRgba,
    });

    const sourcePreviewDataUrl = srcCanvas.toDataURL('image/jpeg', 0.88);
    const detail = fused.detectedQuad
      ? cropReceiptDetail(decoded.drawable, natW, natH, workW, workH, fused.detectedQuad)
      : undefined;

    return {
      workW,
      workH,
      srcRgba,
      originalBlob: original.blob,
      originalDataUrl: original.dataUrl,
      originalSizeBytes: original.sizeBytes,
      detectedQuad: fused.detectedQuad,
      rawDetectedQuad: fused.rawDetectedQuad,
      editableDefaultQuad: fused.detectedQuad || makeDefaultInsetQuad(workW, workH, 0.04),
      isAlreadyTightFrame: fused.isAlreadyTightFrame,
      detectionConfidence: fused.detectionConfidence,
      detectionSource: fused.detectionSource,
      documentOrientation: fused.documentOrientation,
      ...(aiResult ? { aiQualityIssues: aiResult.qualityIssues } : {}),
      lowConfidenceWarning: fused.lowConfidenceWarning,
      sourcePreviewDataUrl,
      isApproximateCrop: fused.detectionSource === 'local_contour' || Boolean(fused.detectedQuad && aiResult?.isApproximate),
      receiptCount: aiResult?.receiptCount ?? null,
      ...(detail ? { detail } : {}),
    };
  } finally {
    decoded.cleanup();
  }
}

/**
 * Step 2 of interactive scan: applies optional 4-point perspective warp (auto or manually adjusted),
 * upright orientation normalization, + selected scan mode enhancement ('enhanced_color' | 'document' | 'original_color'),
 * and produces a <= 200 KB JPEG output without ever modifying the immutable original.
 */
export async function renderReceiptScanDraft(
  draft: ReceiptScanDraft,
  options?: {
    mode?: ReceiptScanMode;
    quad?: ReceiptQuad | null;
    applyOrientation?: boolean;
  }
): Promise<ReceiptScanProcessResult> {
  const mode: ReceiptScanMode = options?.mode ?? 'enhanced_color';
  const requestedQuad = options && 'quad' in options ? options.quad : draft.detectedQuad;
  const effectiveOrientation =
    mode !== 'original_color' && options?.applyOrientation !== false
      ? draft.documentOrientation
      : null;

  // Original mode without crop/warp returns the exact unmodified original buffer without re-encoding
  if (mode === 'original_color' && !requestedQuad) {
    return {
      status: 'unprocessed',
      scanMode: 'original_color',
      primaryBlob: draft.originalBlob,
      primaryDataUrl: draft.originalDataUrl,
      primarySizeBytes: draft.originalSizeBytes,
      originalBlob: draft.originalBlob,
      originalDataUrl: draft.originalDataUrl,
      originalSizeBytes: draft.originalSizeBytes,
      wasCropped: false,
      wasDeskewed: false,
      usedQuad: null,
      detectedQuad: draft.detectedQuad,
      detectionConfidence: draft.detectionConfidence,
      documentOrientation: draft.documentOrientation,
      width: draft.workW,
      height: draft.workH,
    };
  }

  try {
    // Copy draft buffer before transferring so draft.srcRgba stays intact across mode/corner edits
    const detail = requestedQuad && requestedQuad === draft.detectedQuad ? draft.detail : undefined;
    const src = detail
      ? { rgba: detail.rgba, w: detail.w, h: detail.h, quad: detail.quad }
      : { rgba: draft.srcRgba, w: draft.workW, h: draft.workH, quad: requestedQuad };
    const srcCopy = new Uint8ClampedArray(src.rgba);
    let processed = await callImageWorker<{
      ok: boolean;
      buffer?: ArrayBuffer;
      outW: number;
      outH: number;
      wasCropped: boolean;
      wasDeskewed: boolean;
      usedQuad: ReceiptQuad | null;
    }>(
      {
        type: 'process_scan',
        buffer: srcCopy.buffer,
        workW: src.w,
        workH: src.h,
        mode,
        requestedQuad: src.quad,
        orientation: effectiveOrientation,
      },
      [srcCopy.buffer]
    );

    let ok: boolean;
    let outPixels: Uint8ClampedArray | undefined;
    let outW: number;
    let outH: number;
    let wasCropped: boolean;
    let wasDeskewed: boolean;
    let usedQuad: ReceiptQuad | null;

    if (processed) {
      ok = processed.ok;
      outPixels = processed.buffer ? new Uint8ClampedArray(processed.buffer) : undefined;
      outW = processed.outW;
      outH = processed.outH;
      wasCropped = processed.wasCropped;
      wasDeskewed = processed.wasDeskewed;
      usedQuad = processed.usedQuad;
    } else {
      const syncResult = processReceiptScanPixels(
        src.rgba,
        src.w,
        src.h,
        mode,
        src.quad,
        effectiveOrientation
      );
      ok = syncResult.ok;
      outPixels = syncResult.workPixels;
      outW = syncResult.outW;
      outH = syncResult.outH;
      wasCropped = syncResult.wasCropped;
      wasDeskewed = syncResult.wasDeskewed;
      usedQuad = syncResult.usedQuad;
    }

    if (wasCropped) usedQuad = requestedQuad ?? null;

    if (!ok || !outPixels) {
      return {
        status: 'original_fallback',
        scanMode: mode,
        primaryBlob: draft.originalBlob,
        primaryDataUrl: draft.originalDataUrl,
        primarySizeBytes: draft.originalSizeBytes,
        originalBlob: draft.originalBlob,
        originalDataUrl: draft.originalDataUrl,
        originalSizeBytes: draft.originalSizeBytes,
        wasCropped: false,
        wasDeskewed: false,
        usedQuad: null,
        detectedQuad: draft.detectedQuad,
        detectionConfidence: draft.detectionConfidence,
        documentOrientation: draft.documentOrientation,
        width: draft.workW,
        height: draft.workH,
        reason: 'Kontras hasil scan terlalu ekstrem; gambar asli dipertahankan.',
      };
    }

    const outCanvas = document.createElement('canvas');
    outCanvas.width = outW;
    outCanvas.height = outH;
    const outCtx = outCanvas.getContext('2d');
    if (!outCtx) throw new Error('Canvas 2D output tidak tersedia.');
    const imgData = new ImageData(new Uint8ClampedArray(outPixels), outW, outH);
    outCtx.putImageData(imgData, 0, 0);

    const compressed = await compressCanvasToJpegLimit(outCanvas, MAX_STORAGE_IMAGE_BYTES);
    const isEnhanced = mode !== 'original_color' || wasCropped || wasDeskewed;

    return {
      status: isEnhanced ? 'enhanced' : 'unprocessed',
      scanMode: mode,
      primaryBlob: compressed.blob,
      primaryDataUrl: compressed.dataUrl,
      primarySizeBytes: compressed.sizeBytes,
      originalBlob: draft.originalBlob,
      originalDataUrl: draft.originalDataUrl,
      originalSizeBytes: draft.originalSizeBytes,
      wasCropped,
      wasDeskewed,
      usedQuad,
      detectedQuad: draft.detectedQuad,
      detectionConfidence: draft.detectionConfidence,
      documentOrientation: draft.documentOrientation,
      width: outW,
      height: outH,
    };
  } catch (err: any) {
    return {
      status: 'original_fallback',
      scanMode: mode,
      primaryBlob: draft.originalBlob,
      primaryDataUrl: draft.originalDataUrl,
      primarySizeBytes: draft.originalSizeBytes,
      originalBlob: draft.originalBlob,
      originalDataUrl: draft.originalDataUrl,
      originalSizeBytes: draft.originalSizeBytes,
      wasCropped: false,
      wasDeskewed: false,
      usedQuad: null,
      detectedQuad: draft.detectedQuad,
      detectionConfidence: draft.detectionConfidence,
      width: draft.workW,
      height: draft.workH,
      reason: err?.message || 'Fallback ke foto asli.',
    };
  }
}

/**
 * Full CamScanner-style receipt pipeline (one-shot wrapper using Enhanced Color default).
 */
export async function processReceiptScan(
  source: File | Blob | string,
  options?: { skipEnhancement?: boolean; mode?: ReceiptScanMode; quad?: ReceiptQuad | null }
): Promise<ReceiptScanProcessResult> {
  if (options?.skipEnhancement) {
    const original = await compressImageToJpegLimit(source, MAX_STORAGE_IMAGE_BYTES);
    return {
      status: 'unprocessed',
      scanMode: 'original_color',
      primaryBlob: original.blob,
      primaryDataUrl: original.dataUrl,
      primarySizeBytes: original.sizeBytes,
      originalBlob: original.blob,
      originalDataUrl: original.dataUrl,
      originalSizeBytes: original.sizeBytes,
      wasCropped: false,
      wasDeskewed: false,
      usedQuad: null,
      detectedQuad: null,
      detectionConfidence: 0,
      width: 0,
      height: 0,
    };
  }

  try {
    const draft = await prepareReceiptScanDraft(source);
    return await renderReceiptScanDraft(draft, {
      mode: options?.mode ?? 'enhanced_color',
      quad: options && 'quad' in options ? options.quad : draft.detectedQuad,
    });
  } catch (err: any) {
    const original = await compressImageToJpegLimit(source, MAX_STORAGE_IMAGE_BYTES);
    return {
      status: 'original_fallback',
      scanMode: options?.mode ?? 'enhanced_color',
      primaryBlob: original.blob,
      primaryDataUrl: original.dataUrl,
      primarySizeBytes: original.sizeBytes,
      originalBlob: original.blob,
      originalDataUrl: original.dataUrl,
      originalSizeBytes: original.sizeBytes,
      wasCropped: false,
      wasDeskewed: false,
      usedQuad: null,
      detectedQuad: null,
      detectionConfidence: 0,
      width: 0,
      height: 0,
      reason: err?.message || 'Fallback ke foto asli.',
    };
  }
}

/**
 * Generates an on-demand high-contrast sharpened inspection copy of a proof screenshot
 * so owners can inspect typography, pasted boxes, and digit edges without altering the original proof.
 */
export async function createEnhancedProofInspectionDataUrl(dataUrl: string): Promise<string> {
  if (!dataUrl || typeof document === 'undefined') return dataUrl;
  try {
    const img = await loadImage(dataUrl);
    const w = clamp(img.naturalWidth || img.width || 600, 120, 1200);
    const h = clamp(img.naturalHeight || img.height || 800, 120, 1200);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return dataUrl;
    ctx.drawImage(img, 0, 0, w, h);

    const imgData = ctx.getImageData(0, 0, w, h);
    const workerInput = new Uint8ClampedArray(imgData.data);
    const workerOut = await callImageWorker<ArrayBuffer>(
      { type: 'enhance_proof', buffer: workerInput.buffer, width: w, height: h },
      [workerInput.buffer]
    );

    const resultPixels = workerOut
      ? new Uint8ClampedArray(workerOut)
      : enhanceProofInspectionPixels(imgData.data, w, h);
    ctx.putImageData(new ImageData(new Uint8ClampedArray(resultPixels), w, h), 0, 0);
    return canvas.toDataURL('image/jpeg', 0.9);
  } catch {
    return dataUrl;
  }
}
