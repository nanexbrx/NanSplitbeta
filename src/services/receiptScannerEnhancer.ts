import {
  MAX_STORAGE_IMAGE_BYTES,
  blobToDataUrl,
  compressImageToJpegLimit,
} from './receiptImageStore';
import type { ReceiptScanMode } from '../types';

// Precomputed 0.5-luma-step bilateral weight LUT (sigma=18) for zero Math.exp calls inside pixel loops
const BILATERAL_EXP_LUT = (() => {
  const lut = new Float32Array(512);
  const inv2SigmaSq = 1 / (2 * 18 * 18);
  for (let i = 0; i < 512; i++) {
    const d = i * 0.5;
    lut[i] = Math.exp(-d * d * inv2SigmaSq);
  }
  return lut;
})();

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
  sourcePreviewDataUrl: string;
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

  if (areaRatio < 0.12) {
    return { valid: false, areaRatio, reason: 'Detected region too small (<12%)' };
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

  const minSide = Math.min(imgW, imgH) * 0.16;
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

  // 3. Edge-line TLS fit on boundary points close to each of the 4 sides for sub-pixel accuracy
  const fittedLines: Array<{ a: number; b: number; c: number }> = [];
  const edgeTol = Math.max(3.5, Math.min(w, h) * 0.022);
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
      if (proj >= sideLen * 0.12 && proj <= sideLen * 0.88) {
        if (pointToSegmentDist(p, pA, pB) <= edgeTol) {
          sidePts.push(p);
        }
      }
    }
    const line = fitLineTLS(sidePts);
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

function extractLargestComponentBoundary(
  mask: Uint8Array,
  w: number,
  h: number
): { boundaryPts: Point2D[]; area: number; solidity: number } | null {
  const total = w * h;
  const labels = new Int32Array(total);
  const queue = new Int32Array(total);
  let bestLabel = 0;
  let bestScore = -1;
  let bestArea = 0;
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

    if (tail < total * 0.10) continue;
    // Slight preference for centered components over edge noise
    const cx = (minX + maxX) * 0.5 / w;
    const cy = (minY + maxY) * 0.5 / h;
    const centerBonus = 1 - 0.35 * Math.hypot(cx - 0.5, cy - 0.5);
    const score = tail * centerBonus;
    if (score > bestScore) {
      bestScore = score;
      bestLabel = currentLabel;
      bestArea = tail;
    }
  }

  if (bestLabel === 0) return null;

  const boundaryPts: Point2D[] = [];
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const idx = row + x;
      if (labels[idx] !== bestLabel) continue;
      if (
        x === 0 ||
        x === w - 1 ||
        y === 0 ||
        y === h - 1 ||
        labels[idx - 1] !== bestLabel ||
        labels[idx + 1] !== bestLabel ||
        labels[idx - w] !== bestLabel ||
        labels[idx + w] !== bestLabel
      ) {
        boundaryPts.push({ x, y });
      }
    }
  }

  const hull = convexHull(boundaryPts);
  const hullArea = Math.max(1, polygonArea(hull));
  return {
    boundaryPts,
    area: bestArea,
    solidity: clamp(bestArea / hullArea, 0, 1),
  };
}

/**
 * Multi-cue document boundary & 4-corner detector:
 * Handles tilted, perspective-trapezoid, shadowed, wrinkled, faint thermal,
 * and dark/patterned backgrounds via smoothed color-distance + local illumination +
 * convex-hull TLS line intersection.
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

  // Blur with radius 2 to eliminate wood grain / fabric / halftone micro-patterns before segmentation
  const sR = fastSeparableBoxBlur(rChan, w, h, 2);
  const sG = fastSeparableBoxBlur(gChan, w, h, 2);
  const sB = fastSeparableBoxBlur(bChan, w, h, 2);
  const luma = new Float32Array(total);
  const chroma = new Float32Array(total);
  const whiteness = new Float32Array(total);
  const whitenessHist = new Uint32Array(256);

  for (let i = 0; i < total; i++) {
    const r = sR[i];
    const g = sG[i];
    const b = sB[i];
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    const c = Math.max(r, g, b) - Math.min(r, g, b);
    const whiteScore = clamp(y - 0.55 * c, 0, 255);
    luma[i] = y;
    chroma[i] = c;
    whiteness[i] = whiteScore;
    whitenessHist[clamp(Math.round(whiteScore), 0, 255)]++;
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
        Math.hypot(gxg, gyb === 0 ? gyg : gyg),
        Math.hypot(gxb, gyb)
      );
    }
  }

  // 2. Estimate border background model (outer 4% frame)
  const marginX = Math.max(2, Math.floor(w * 0.04));
  const marginY = Math.max(2, Math.floor(h * 0.04));
  let bgSumR = 0;
  let bgSumG = 0;
  let bgSumB = 0;
  let bgSumW = 0;
  let bgBrightCount = 0;
  let bgTotal = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x < marginX || x >= w - marginX || y < marginY || y >= h - marginY) {
        const i = y * w + x;
        bgSumR += sR[i];
        bgSumG += sG[i];
        bgSumB += sB[i];
        bgSumW += whiteness[i];
        if (whiteness[i] >= 165 && chroma[i] <= 48) bgBrightCount++;
        bgTotal++;
      }
    }
  }
  const bgR = bgSumR / Math.max(1, bgTotal);
  const bgG = bgSumG / Math.max(1, bgTotal);
  const bgB = bgSumB / Math.max(1, bgTotal);
  const bgMeanWhite = bgSumW / Math.max(1, bgTotal);
  const borderBrightRatio = bgBrightCount / Math.max(1, bgTotal);

  if (borderBrightRatio > 0.72) {
    return {
      quad: null,
      rawQuad: null,
      isAlreadyTightFrame: true,
      paperCoverageRatio: borderBrightRatio,
      confidence: 0,
      method: 'tight_frame',
    };
  }

  // 3. Generate multi-cue candidate paper masks:
  // Mask A: Whiteness Otsu + chroma cap (great for dark/warm/patterned tables)
  const wThresh = clamp(otsuThreshold(whitenessHist, total) - 8, 82, 195);
  const maskA = new Uint8Array(total);
  let maskACount = 0;
  for (let i = 0; i < total; i++) {
    if (whiteness[i] >= wThresh && chroma[i] <= 66) {
      maskA[i] = 1;
      maskACount++;
    }
  }

  // Mask B: Shadow-resilient local + background-separation paper mask
  // Helps when half the receipt is in a dark shadow (luma drops from 230 to 105)
  const localMaxBg = fastSeparableBoxBlur(luma, w, h, Math.max(10, Math.round(Math.min(w, h) * 0.08)));
  const maskB = new Uint8Array(total);
  let maskBCount = 0;
  for (let i = 0; i < total; i++) {
    const colorDistFromBg = Math.hypot(sR[i] - bgR, sG[i] - bgG, sB[i] - bgB);
    const brighterThanBorder = whiteness[i] > bgMeanWhite + 24;
    const locallyBright = luma[i] >= localMaxBg[i] * 0.82 && luma[i] >= 80;
    const isNeutral = chroma[i] <= 56;
    if (
      isNeutral &&
      ((whiteness[i] >= wThresh * 0.84 && brighterThanBorder) ||
        (colorDistFromBg > 34 && locallyBright && brighterThanBorder))
    ) {
      maskB[i] = 1;
      maskBCount++;
    }
  }

  // Evaluate both masks (closing to bridge printed lines/logos)
  const closeRadius = clamp(Math.round(Math.min(w, h) * 0.016), 2, 5);
  const candidates: Array<{ quad: ReceiptQuad; score: number; coverage: number }> = [];

  for (const [rawMask, rawCount] of [
    [maskA, maskACount],
    [maskB, maskBCount],
  ] as const) {
    if (rawCount < total * 0.08 || rawCount > total * 0.92) continue;
    const closed = erodeBinary(dilateBinary(rawMask, w, h, closeRadius), w, h, closeRadius);
    const comp = extractLargestComponentBoundary(closed, w, h);
    if (!comp) continue;

    const quad = fitQuadFromBoundaryPoints(comp.boundaryPts, w, h);
    if (!quad) continue;

    // Score quad by edge gradient support along the 4 edges + solidity + contrast inside vs outside
    const pts = [quad.tl, quad.tr, quad.br, quad.bl];
    let edgeGradSum = 0;
    let edgeSamples = 0;
    for (let s = 0; s < 4; s++) {
      const a = pts[s];
      const b = pts[(s + 1) % 4];
      const steps = Math.max(12, Math.round(dist(a, b) / 2));
      for (let t = 0; t <= steps; t++) {
        const px = Math.round(a.x + ((b.x - a.x) * t) / steps);
        const py = Math.round(a.y + ((b.y - a.y) * t) / steps);
        let maxLocalG = 0;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const nx = clamp(px + dx, 0, w - 1);
            const ny = clamp(py + dy, 0, h - 1);
            const g = gradMag[ny * w + nx];
            if (g > maxLocalG) maxLocalG = g;
          }
        }
        edgeGradSum += maxLocalG;
        edgeSamples++;
      }
    }
    const avgEdgeGrad = edgeGradSum / Math.max(1, edgeSamples);
    const areaRatio = polygonArea(pts) / total;
    const score = avgEdgeGrad * 1.4 + comp.solidity * 45 + (areaRatio > 0.2 && areaRatio < 0.88 ? 15 : 0);
    candidates.push({ quad, score, coverage: areaRatio });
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
  const confidence = clamp(best.score / 95, 0.25, 0.99);
  const padded = expandQuadWithSafetyMargin(best.quad, w, h, 0.025);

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

/**
 * Applies CamScanner-grade shadow/wrinkle illumination normalization, edge-preserving denoise,
 * faint-thermal adaptive contrast, and halo-free sharpening in one of 3 explicit scan modes:
 * - 'original_color': Natural colors preserved (perspective-warped & deskewed only)
 * - 'document': Clean white background + crisp dark readable ink (without destructive hard binary cutoff)
 * - 'enhanced_color' (DEFAULT): Evenly illuminated clean paper + crisp ink + natural logos/colors preserved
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
    // Only validate image isn't solid empty; leave colors untouched
    return true;
  }

  const luma = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    luma[i] = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
  }

  // 1. Edge-preserving 3x3 selective denoise on luminance using LUT (zero Math.exp calls)
  const denoisedY = new Float32Array(luma);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      const yc = luma[i];
      let wSum = 1;
      let vSum = yc;
      for (let dy = -1; dy <= 1; dy++) {
        const nRow = i + dy * w;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const yn = luma[nRow + dx];
          const ad = yn >= yc ? yn - yc : yc - yn;
          const lutIdx = ad >= 255.5 ? 511 : ((ad * 2 + 0.5) | 0);
          const weight = BILATERAL_EXP_LUT[lutIdx];
          vSum += yn * weight;
          wSum += weight;
        }
      }
      denoisedY[i] = vSum / wSum;
    }
  }

  // 2. Dense smooth illumination surface estimation via separable grayscale dilation + box smoothing
  // Dilation radius ~3.5% of shorter edge bridges across all text strokes, barcodes & logos,
  // tracking cast shadows & paper wrinkles cleanly without blocking artifacts.
  const dilateR = clamp(Math.round(Math.min(w, h) * 0.036), 8, 32);
  const dilated = fastSeparableDilation(denoisedY, w, h, dilateR);
  const smoothR = Math.max(4, Math.round(dilateR * 0.55));
  const bgSurface = fastSeparableBoxBlur(dilated, w, h, smoothR);

  // 3. Measure reflectance ratio distribution to adapt smoothly to faint thermal vs bold receipts
  const ratios = new Float32Array(total);
  const ratioHist = new Uint32Array(256);
  for (let i = 0; i < total; i++) {
    const bg = bgSurface[i] > 42 ? bgSurface[i] : 42;
    let r = (denoisedY[i] + 10) / (bg + 10);
    if (r < 0) r = 0;
    else if (r > 1.15) r = 1.15;
    ratios[i] = r;
    const bin = ((r / 1.15) * 255 + 0.5) | 0;
    ratioHist[bin > 255 ? 255 : bin]++;
  }

  // Find low-quantile ink peak (p03) & paper floor (p60) so faint thermal text automatically gains crisp contrast
  let cum = 0;
  let p03Ratio = 0.55;
  let p60Ratio = 0.94;
  let gotP03 = false;
  for (let b = 0; b < 256; b++) {
    cum += ratioHist[b];
    const rVal = (b / 255) * 1.15;
    if (!gotP03 && cum >= total * 0.03) {
      p03Ratio = rVal;
      gotP03 = true;
    }
    if (cum >= total * 0.60) {
      p60Ratio = rVal;
      break;
    }
  }

  // Adaptive paper cutoff: slightly below median paper reflectance so wrinkles/shadows vanish cleanly
  const paperCutoff = clamp(Math.min(0.92, p60Ratio * 0.955), 0.82, 0.925);
  // Faint thermal boost: if darkest 3% ink is faint (e.g. ratio ~0.72), raise gamma exponent so it becomes crisp dark ink!
  const inkDepth = clamp(paperCutoff - p03Ratio, 0.08, 0.72);
  const adaptiveGamma =
    mode === 'document'
      ? clamp(1.75 + (0.42 - inkDepth) * 2.2, 1.65, 3.0)
      : clamp(1.55 + (0.42 - inkDepth) * 1.9, 1.45, 2.75);

  // Precompute 1025-entry gamma curve LUT so inner loop executes zero Math.pow() calls
  const gammaLut = new Float32Array(1025);
  for (let k = 0; k <= 1024; k++) {
    gammaLut[k] = Math.pow(k / 1024, adaptiveGamma);
  }
  const blackFloor = clamp(p03Ratio * 0.55, 0.05, paperCutoff * 0.45);
  const invInkRange = 1 / Math.max(0.05, paperCutoff - blackFloor);
  const invTopRange = 1 / Math.max(0.05, 1.04 - paperCutoff);
  const targetMax = mode === 'document' ? 228 : 234;
  const targetMin = mode === 'document' ? 8 : 14;
  const targetSpan = targetMax - targetMin;

  const normLuma = new Float32Array(total);
  let paperPixels = 0;
  let inkPixels = 0;

  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const yOrig = luma[i] > 1 ? luma[i] : 1;
    const ratio = ratios[i];

    let enhancedY: number;
    if (ratio >= paperCutoff) {
      let tPaper = (ratio - paperCutoff) * invTopRange;
      if (tPaper < 0) tPaper = 0;
      else if (tPaper > 1) tPaper = 1;
      if (mode === 'document') {
        enhancedY = clamp(244 + tPaper * 11, 242, 255);
      } else {
        enhancedY = clamp(238 + tPaper * 17, 236, 255);
      }
      paperPixels++;
    } else {
      // Map ink ratio [blackFloor .. paperCutoff] smoothly to [8 .. 232] via precomputed gamma LUT
      let tInk = (ratio - blackFloor) * invInkRange;
      if (tInk < 0) tInk = 0;
      else if (tInk > 1) tInk = 1;
      const gVal = gammaLut[(tInk * 1024 + 0.5) | 0];
      enhancedY = clamp(targetMin + gVal * targetSpan, targetMin, targetMax);
      if (enhancedY < 180) inkPixels++;
    }

    normLuma[i] = enhancedY;

    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    const scale = enhancedY / yOrig;
    const sr = r * scale;
    const sg = g * scale;
    const sb = b * scale;

    let keepColorFactor: number;
    if (mode === 'document') {
      // Document mode: mostly clean neutral white + dark ink, preserving only vivid stamps/logos softly
      keepColorFactor = ratio < paperCutoff && chroma > 42 ? 0.35 : 0.04;
    } else {
      // Enhanced Color (Default): remove yellow/shadow paper cast on bright paper while keeping logo/brand/stamp colors vivid
      if (ratio >= paperCutoff && chroma < 34) {
        keepColorFactor = 0.14;
      } else if (chroma >= 26) {
        keepColorFactor = clamp(0.45 + (chroma - 26) / 65, 0.45, 0.94);
      } else {
        keepColorFactor = 0.25;
      }
    }

    data[idx] = clamp(Math.round(enhancedY + (sr - enhancedY) * keepColorFactor), 0, 255);
    data[idx + 1] = clamp(Math.round(enhancedY + (sg - enhancedY) * keepColorFactor), 0, 255);
    data[idx + 2] = clamp(Math.round(enhancedY + (sb - enhancedY) * keepColorFactor), 0, 255);
  }

  // Degeneracy sanity guard
  if (paperPixels / total < 0.10 || inkPixels / total < 0.0015) {
    return false;
  }

  // 4. Halo-free mild unsharp mask on enhanced output
  const copy = new Uint8ClampedArray(data);
  const strength = mode === 'document' ? 0.42 : 0.35;
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      const blur =
        (normLuma[i - w - 1] +
          normLuma[i - w] +
          normLuma[i - w + 1] +
          normLuma[i - 1] +
          normLuma[i] +
          normLuma[i + 1] +
          normLuma[i + w - 1] +
          normLuma[i + w] +
          normLuma[i + w + 1]) /
        9;
      const delta = clamp((normLuma[i] - blur) * strength, -34, 34);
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

/**
 * Pure pixel-level receipt crop + enhancement (used directly or inside imageProcessor.worker.ts).
 */
export function processReceiptScanPixels(
  srcRgba: Uint8ClampedArray,
  workW: number,
  workH: number,
  mode: ReceiptScanMode,
  requestedQuad: ReceiptQuad | null
): {
  ok: boolean;
  workPixels?: Uint8ClampedArray;
  outW: number;
  outH: number;
  wasCropped: boolean;
  wasDeskewed: boolean;
  usedQuad: ReceiptQuad | null;
} {
  const maxDim = 1280;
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
    const topW = dist(requestedQuad.tl, requestedQuad.tr);
    const botW = dist(requestedQuad.bl, requestedQuad.br);
    const leftH = dist(requestedQuad.tl, requestedQuad.bl);
    const rightH = dist(requestedQuad.tr, requestedQuad.br);
    const rawW = Math.max(topW, botW);
    const rawH = Math.max(leftH, rightH);
    const outScale = Math.min(1.2, maxDim / Math.max(rawW, rawH, 1));
    outW = clamp(Math.round(rawW * outScale), 240, maxDim);
    outH = clamp(Math.round(rawH * outScale), 240, maxDim);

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

/**
 * Step 1 of interactive scan: compresses immutable original <= 200 KB JPEG, loads working pixel buffer,
 * and auto-detects the 4 receipt corners for auto-crop & manual adjustment preview (worker-offloaded).
 */
export async function prepareReceiptScanDraft(
  source: File | Blob | string
): Promise<ReceiptScanDraft> {
  const [original, decoded] = await Promise.all([
    compressImageToJpegLimit(source, MAX_STORAGE_IMAGE_BYTES),
    decodeReceiptSourceToDrawable(source),
  ]);

  try {
    const natW = decoded.width;
    const natH = decoded.height;
    const maxDim = 1280;
    const scaleFactor = natW > maxDim || natH > maxDim ? Math.min(maxDim / natW, maxDim / natH) : 1;
    const workW = Math.max(160, Math.round(natW * scaleFactor));
    const workH = Math.max(160, Math.round(natH * scaleFactor));

    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = workW;
    srcCanvas.height = workH;
    const srcCtx = srcCanvas.getContext('2d');
    if (!srcCtx) throw new Error('Canvas 2D tidak tersedia.');
    srcCtx.fillStyle = '#ffffff';
    srcCtx.fillRect(0, 0, workW, workH);
    srcCtx.drawImage(decoded.drawable, 0, 0, workW, workH);
    const srcRgba = srcCtx.getImageData(0, 0, workW, workH).data;

    // Downsampled ~320px analysis buffer for boundary & 4-corner detection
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

    const detectPixels = new Uint8ClampedArray(detectCtx.getImageData(0, 0, dW, dH).data);
    let boundary = await callImageWorker<BoundaryDetectionOutput>(
      { type: 'detect_boundary', buffer: detectPixels.buffer, width: dW, height: dH },
      [detectPixels.buffer]
    );
    if (!boundary) {
      // Fallback if worker unavailable or timed out (re-read if detached)
      const fallbackPixels =
        detectPixels.byteLength > 0 ? detectPixels : detectCtx.getImageData(0, 0, dW, dH).data;
      boundary = detectReceiptBoundaryFromRgba(fallbackPixels, dW, dH);
    }

    const invX = workW / dW;
    const invY = workH / dH;
    const detectedQuad =
      boundary.quad && !boundary.isAlreadyTightFrame
        ? scaleQuad(boundary.quad, invX, invY, workW, workH)
        : null;
    const rawDetectedQuad =
      boundary.rawQuad && !boundary.isAlreadyTightFrame
        ? scaleQuad(boundary.rawQuad, invX, invY, workW, workH)
        : null;

    return {
      workW,
      workH,
      srcRgba,
      originalBlob: original.blob,
      originalDataUrl: original.dataUrl,
      originalSizeBytes: original.sizeBytes,
      detectedQuad,
      rawDetectedQuad,
      editableDefaultQuad: detectedQuad || makeDefaultInsetQuad(workW, workH, 0.04),
      isAlreadyTightFrame: boundary.isAlreadyTightFrame,
      detectionConfidence: boundary.confidence,
      sourcePreviewDataUrl: original.dataUrl,
    };
  } finally {
    decoded.cleanup();
  }
}

/**
 * Step 2 of interactive scan: applies optional 4-point perspective warp (auto or manually adjusted)
 * + selected scan mode enhancement ('enhanced_color' | 'document' | 'original_color'),
 * and produces a <= 200 KB JPEG output without ever modifying the immutable original.
 */
export async function renderReceiptScanDraft(
  draft: ReceiptScanDraft,
  options?: {
    mode?: ReceiptScanMode;
    quad?: ReceiptQuad | null;
  }
): Promise<ReceiptScanProcessResult> {
  const mode: ReceiptScanMode = options?.mode ?? 'enhanced_color';
  const requestedQuad = options && 'quad' in options ? options.quad : draft.detectedQuad;

  try {
    // Copy draft buffer before transferring so draft.srcRgba stays intact across mode/corner edits
    const srcCopy = new Uint8ClampedArray(draft.srcRgba);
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
        workW: draft.workW,
        workH: draft.workH,
        mode,
        requestedQuad,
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
        draft.srcRgba,
        draft.workW,
        draft.workH,
        mode,
        requestedQuad
      );
      ok = syncResult.ok;
      outPixels = syncResult.workPixels;
      outW = syncResult.outW;
      outH = syncResult.outH;
      wasCropped = syncResult.wasCropped;
      wasDeskewed = syncResult.wasDeskewed;
      usedQuad = syncResult.usedQuad;
    }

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
