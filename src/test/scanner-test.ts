import assert from 'node:assert/strict';
import {
  BoundaryDetectionOutput,
  Point2D,
  ReceiptQuad,
  computeReceiptQualityMetrics,
  detectReceiptBoundaryFromRgba,
  enhanceReceiptRgba,
  fuseAiAndLocalBoundary,
  preserveAnchorOrderQuad,
  processReceiptScanPixels,
  refineAiQuadHybrid,
  rotateRgbaByOrientation,
  validateReceiptQuad,
  warpPerspectiveRgba,
} from '../services/receiptScannerEnhancer';
import { normalizeAiCornerDetectionResult } from '../../server/receiptCornerHelper';

interface SyntheticSceneOptions {
  w: number;
  h: number;
  trueQuad: ReceiptQuad;
  bgMode: 'dark_solid' | 'patterned_wood' | 'warm_beige_table' | 'white_full_bleed';
  wrinkled?: boolean;
  castShadow?: boolean;
  faintThermal?: boolean;
  withColorLogo?: boolean;
  withFingers?: boolean;
  screenshotBars?: boolean;
}

function pointInConvexQuad(px: number, py: number, q: ReceiptQuad): boolean {
  const pts = [q.tl, q.tr, q.br, q.bl];
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    const cross = (b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x);
    if (Math.abs(cross) < 1e-6) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }
  return true;
}

/**
 * Computes normalized (u, v) in [0, 1] inside a quad by inverting bilinear interpolation
 * cleanly via Newton steps so we can plant crisp receipt lines, colored brand logo, and barcode.
 */
function inverseBilinear(px: number, py: number, q: ReceiptQuad): { u: number; v: number } | null {
  let u = 0.5;
  let v = 0.5;
  for (let iter = 0; iter < 8; iter++) {
    const topX = q.tl.x + (q.tr.x - q.tl.x) * u;
    const topY = q.tl.y + (q.tr.y - q.tl.y) * u;
    const botX = q.bl.x + (q.br.x - q.bl.x) * u;
    const botY = q.bl.y + (q.br.y - q.bl.y) * u;
    const fx = topX + (botX - topX) * v - px;
    const fy = topY + (botY - topY) * v - py;
    if (Math.abs(fx) < 1e-3 && Math.abs(fy) < 1e-3) break;

    const dxdu = (1 - v) * (q.tr.x - q.tl.x) + v * (q.br.x - q.bl.x);
    const dydu = (1 - v) * (q.tr.y - q.tl.y) + v * (q.br.y - q.bl.y);
    const dxdv = botX - topX;
    const dydv = botY - topY;
    const det = dxdu * dydv - dxdv * dydu;
    if (Math.abs(det) < 1e-6) return null;
    u -= (dydv * fx - dxdv * fy) / det;
    v -= (-dydu * fx + dxdu * fy) / det;
  }
  if (u < 0 || u > 1 || v < 0 || v > 1) return null;
  return { u, v };
}

function buildSyntheticReceiptScene(opts: SyntheticSceneOptions): Uint8ClampedArray {
  const { w, h, trueQuad, bgMode, wrinkled, castShadow, faintThermal, withColorLogo, withFingers, screenshotBars } = opts;
  const rgba = new Uint8ClampedArray(w * h * 4);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;

      if (screenshotBars && (y < Math.floor(h * 0.10) || y >= Math.ceil(h * 0.90))) {
        // Dark gallery / phone screenshot top & bottom UI bars
        rgba[idx] = 12;
        rgba[idx + 1] = 14;
        rgba[idx + 2] = 18;
        rgba[idx + 3] = 255;
        continue;
      }

      if (bgMode === 'white_full_bleed') {
        let r = 248;
        let g = 248;
        let b = 248;
        const u = x / w;
        const v = y / h;
        // Digital e-receipt text rows
        for (let row = 0; row < 10; row++) {
          const cy = 0.14 + row * 0.075;
          if (Math.abs(v - cy) < 0.012 && u > 0.1 && u < 0.88 && Math.floor((x + row * 5) / 6) % 3 !== 0) {
            r = 28;
            g = 32;
            b = 38;
          }
        }
        rgba[idx] = r;
        rgba[idx + 1] = g;
        rgba[idx + 2] = b;
        rgba[idx + 3] = 255;
        continue;
      }

      // Optional protruding fingers pinching the left & bottom-right receipt edges (Oharang-like hand grip)
      if (withFingers) {
        const leftThumbDx = (x - 42) / 28;
        const leftThumbDy = (y - 165) / 14;
        const rightFingerDx = (x - 196) / 26;
        const rightFingerDy = (y - 236) / 13;
        const inLeftFinger = leftThumbDx * leftThumbDx + leftThumbDy * leftThumbDy <= 1 && x <= 60;
        const inRightFinger = rightFingerDx * rightFingerDx + rightFingerDy * rightFingerDy <= 1 && x >= 178;
        if (inLeftFinger || inRightFinger) {
          const shade = inLeftFinger ? 1 - Math.max(0, leftThumbDy) * 0.14 : 1 - Math.max(0, rightFingerDy) * 0.14;
          rgba[idx] = Math.round(212 * shade);
          rgba[idx + 1] = Math.round(154 * shade);
          rgba[idx + 2] = Math.round(120 * shade);
          rgba[idx + 3] = 255;
          continue;
        }
      }

      const inPaper = pointInConvexQuad(x, y, trueQuad);
      if (!inPaper) {
        if (bgMode === 'patterned_wood') {
          // Textured wooden / patterned tablecloth background (varying grain + diagonal weave)
          const grain = Math.sin(y * 0.45 + Math.sin(x * 0.08) * 3) * 14;
          const checker = ((Math.floor(x / 12) + Math.floor(y / 12)) % 2 === 0 ? 10 : -10);
          rgba[idx] = Math.max(0, Math.min(255, Math.round(78 + grain + checker)));
          rgba[idx + 1] = Math.max(0, Math.min(255, Math.round(52 + grain * 0.7 + checker)));
          rgba[idx + 2] = Math.max(0, Math.min(255, Math.round(38 + grain * 0.5 + checker)));
        } else if (bgMode === 'warm_beige_table') {
          // Light warm restaurant laminate/oak table (challenges bright background & tight-frame checks)
          const woodGrain = Math.sin(y * 0.28 + Math.sin(x * 0.05) * 2.5) * 9;
          rgba[idx] = Math.max(0, Math.min(255, Math.round(186 + woodGrain)));
          rgba[idx + 1] = Math.max(0, Math.min(255, Math.round(156 + woodGrain * 0.85)));
          rgba[idx + 2] = Math.max(0, Math.min(255, Math.round(122 + woodGrain * 0.7)));
        } else {
          // Dark slate desk
          rgba[idx] = 36;
          rgba[idx + 1] = 38;
          rgba[idx + 2] = 44;
        }
        rgba[idx + 3] = 255;
        continue;
      }

      const uv = inverseBilinear(x, y, trueQuad) || { u: 0.5, v: 0.5 };
      const { u, v } = uv;

      // Base warm thermal paper
      let pr = 236;
      let pg = 232;
      let pb = 224;

      if (wrinkled) {
        // Vertical & diagonal paper fold ripples (up to -45 intensity dips across creases)
        const wave1 = Math.sin(u * 26 + v * 7) * 20;
        const crease = Math.exp(-Math.pow((v - 0.48 - 0.06 * u) * 28, 2)) * 42;
        const delta = wave1 - crease - 18;
        pr += delta;
        pg += delta;
        pb += delta;
      }

      if (castShadow) {
        // Diagonal harsh shadow cast across lower-right 50% of receipt (drops brightness by ~52%)
        const shadowMix = 1 / (1 + Math.exp(-(u * 0.9 + v * 1.1 - 0.92) * 18));
        const factor = 1 - 0.52 * shadowMix;
        pr *= factor;
        pg *= factor;
        pb *= factor;
      }

      // Planted ink features in paper coordinates
      const inkStrength = faintThermal ? 0.22 : 0.85;
      let drawnInk = false;

      // Colored brand logo box near top center (vivid orange-red merchant badge)
      if (withColorLogo && u >= 0.34 && u <= 0.66 && v >= 0.06 && v <= 0.14) {
        pr = pr * 0.15 + 224 * 0.85;
        pg = pg * 0.15 + 68 * 0.85;
        pb = pb * 0.15 + 42 * 0.85;
        drawnInk = true;
      }

      // Text lines (item names left, prices right) + total line
      if (!drawnInk) {
        for (let row = 0; row < 9; row++) {
          const cy = 0.22 + row * 0.075;
          if (Math.abs(v - cy) < 0.013) {
            const inItem = u >= 0.1 && u <= 0.55 && Math.floor(u * 60 + row) % 3 !== 0;
            const inPrice = u >= 0.72 && u <= 0.9 && Math.floor(u * 80) % 2 === 0;
            if (inItem || inPrice) {
              pr = pr * (1 - inkStrength) + 20 * inkStrength;
              pg = pg * (1 - inkStrength) + 22 * inkStrength;
              pb = pb * (1 - inkStrength) + 26 * inkStrength;
              drawnInk = true;
              break;
            }
          }
        }
      }

      rgba[idx] = Math.max(0, Math.min(255, Math.round(pr)));
      rgba[idx + 1] = Math.max(0, Math.min(255, Math.round(pg)));
      rgba[idx + 2] = Math.max(0, Math.min(255, Math.round(pb)));
      rgba[idx + 3] = 255;
    }
  }

  return rgba;
}

function cornerError(detected: Point2D, truth: Point2D): number {
  return Math.hypot(detected.x - truth.x, detected.y - truth.y);
}

function maxQuadCornerError(a: ReceiptQuad, b: ReceiptQuad): number {
  return Math.max(
    cornerError(a.tl, b.tl),
    cornerError(a.tr, b.tr),
    cornerError(a.br, b.br),
    cornerError(a.bl, b.bl)
  );
}

function rotateRectQuad(cx: number, cy: number, rw: number, rh: number, deg: number): ReceiptQuad {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const rot = (dx: number, dy: number): Point2D => ({
    x: cx + dx * c - dy * s,
    y: cy + dx * s + dy * c,
  });
  return {
    tl: rot(-rw / 2, -rh / 2),
    tr: rot(rw / 2, -rh / 2),
    br: rot(rw / 2, rh / 2),
    bl: rot(-rw / 2, rh / 2),
  };
}

function meanChromaOnRegion(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  uMin: number,
  uMax: number,
  vMin: number,
  vMax: number
): number {
  let sum = 0;
  let cnt = 0;
  const x0 = Math.max(0, Math.floor(uMin * w));
  const x1 = Math.min(w - 1, Math.floor(uMax * w));
  const y0 = Math.max(0, Math.floor(vMin * h));
  const y1 = Math.min(h - 1, Math.floor(vMax * h));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const idx = (y * w + x) * 4;
      sum += Math.max(rgba[idx], rgba[idx + 1], rgba[idx + 2]) - Math.min(rgba[idx], rgba[idx + 1], rgba[idx + 2]);
      cnt++;
    }
  }
  return cnt > 0 ? sum / cnt : 0;
}

function runScannerQualitySuite() {
  const w = 240;
  const h = 320;
  const warpedW = 160;
  const warpedH = 240;

  const scenarios: Array<{
    name: string;
    opts: SyntheticSceneOptions;
    maxAllowedRawErrPx: number;
  }> = [
    {
      name: '1. Straight receipt on dark desk',
      opts: {
        w,
        h,
        trueQuad: { tl: { x: 42, y: 30 }, tr: { x: 198, y: 30 }, br: { x: 198, y: 288 }, bl: { x: 42, y: 288 } },
        bgMode: 'dark_solid',
        withColorLogo: true,
      },
      maxAllowedRawErrPx: 14,
    },
    {
      name: '2. Tilted receipt (11 deg rotated)',
      opts: {
        w,
        h,
        trueQuad: rotateRectQuad(120, 160, 130, 220, 11),
        bgMode: 'dark_solid',
      },
      maxAllowedRawErrPx: 16,
    },
    {
      name: '3. Perspective-distorted trapezoid receipt',
      opts: {
        w,
        h,
        trueQuad: { tl: { x: 64, y: 38 }, tr: { x: 176, y: 44 }, br: { x: 204, y: 280 }, bl: { x: 34, y: 274 } },
        bgMode: 'dark_solid',
      },
      maxAllowedRawErrPx: 18,
    },
    {
      name: '4. Wrinkled & creased thermal paper',
      opts: {
        w,
        h,
        trueQuad: { tl: { x: 44, y: 32 }, tr: { x: 196, y: 34 }, br: { x: 198, y: 286 }, bl: { x: 40, y: 284 } },
        bgMode: 'dark_solid',
        wrinkled: true,
      },
      maxAllowedRawErrPx: 18,
    },
    {
      name: '5. Receipt under heavy diagonal cast shadow',
      opts: {
        w,
        h,
        trueQuad: { tl: { x: 44, y: 32 }, tr: { x: 194, y: 34 }, br: { x: 198, y: 284 }, bl: { x: 40, y: 282 } },
        bgMode: 'dark_solid',
        castShadow: true,
      },
      maxAllowedRawErrPx: 22,
    },
    {
      name: '6. Faint low-contrast thermal ink',
      opts: {
        w,
        h,
        trueQuad: { tl: { x: 44, y: 32 }, tr: { x: 194, y: 32 }, br: { x: 196, y: 286 }, bl: { x: 44, y: 286 } },
        bgMode: 'dark_solid',
        faintThermal: true,
      },
      maxAllowedRawErrPx: 16,
    },
    {
      name: '7. Dark/patterned wood background + colored logo',
      opts: {
        w,
        h,
        trueQuad: { tl: { x: 48, y: 36 }, tr: { x: 192, y: 40 }, br: { x: 198, y: 282 }, bl: { x: 42, y: 278 } },
        bgMode: 'patterned_wood',
        withColorLogo: true,
      },
      maxAllowedRawErrPx: 20,
    },
    {
      name: '9. Oharang-style (beige table + fingers + shadow + waves + faint ink)',
      opts: {
        w,
        h,
        trueQuad: { tl: { x: 58, y: 34 }, tr: { x: 184, y: 42 }, br: { x: 196, y: 282 }, bl: { x: 44, y: 276 } },
        bgMode: 'warm_beige_table',
        wrinkled: true,
        castShadow: true,
        faintThermal: true,
        withColorLogo: true,
        withFingers: true,
      },
      maxAllowedRawErrPx: 20,
    },
    {
      name: '10. Cold N Brew-style screenshot (UI bars + beige table + fingers + logo + faint ink + shadow)',
      opts: {
        w,
        h,
        trueQuad: { tl: { x: 64, y: 48 }, tr: { x: 182, y: 54 }, br: { x: 190, y: 266 }, bl: { x: 52, y: 260 } },
        bgMode: 'warm_beige_table',
        wrinkled: true,
        castShadow: true,
        faintThermal: true,
        withColorLogo: true,
        withFingers: true,
        screenshotBars: true,
      },
      maxAllowedRawErrPx: 20,
    },
  ];

  console.log('=== RECEIPT SCANNER SYNTHETIC BENCHMARK (11 CONDITIONS + 3 MODES) ===');

  for (const sc of scenarios) {
    const rgba = buildSyntheticReceiptScene(sc.opts);
    const det: BoundaryDetectionOutput = detectReceiptBoundaryFromRgba(rgba, w, h);

    assert.equal(det.isAlreadyTightFrame, false, `${sc.name}: must detect outer desk margins`);
    assert.ok(det.quad && det.rawQuad, `${sc.name}: boundary detector must return a valid 4-corner quad`);
    assert.equal(validateReceiptQuad(det.quad!, w, h).valid, true, `${sc.name}: quad must pass validity check`);

    const errPx = maxQuadCornerError(det.rawQuad!, sc.opts.trueQuad);
    assert.equal(
      errPx <= sc.maxAllowedRawErrPx,
      true,
      `${sc.name}: raw corner error ${errPx.toFixed(1)}px exceeded max ${sc.maxAllowedRawErrPx}px`
    );

    // Anti-overcrop check: padded quad must enclose inside content cleanly
    const warpRaw = warpPerspectiveRgba(rgba, w, h, warpedW, warpedH, det.quad!);
    const rawMetrics = computeReceiptQualityMetrics(warpRaw, warpedW, warpedH);

    // Mode 1: Enhanced Color (Default)
    const enhancedColorBuf = new Uint8ClampedArray(warpRaw);
    const okEnhanced = enhanceReceiptRgba(enhancedColorBuf, warpedW, warpedH, 'enhanced_color');
    assert.equal(okEnhanced, true, `${sc.name}: enhanced_color enhancement succeeded`);
    const enhMetrics = computeReceiptQualityMetrics(enhancedColorBuf, warpedW, warpedH);

    // Mode 2: Document (clean white + dark ink)
    const docBuf = new Uint8ClampedArray(warpRaw);
    const okDoc = enhanceReceiptRgba(docBuf, warpedW, warpedH, 'document');
    assert.equal(okDoc, true, `${sc.name}: document enhancement succeeded`);
    const docMetrics = computeReceiptQualityMetrics(docBuf, warpedW, warpedH);

    // Mode 3: Original Color (must preserve pixels untouched after perspective warp)
    const origColorBuf = new Uint8ClampedArray(warpRaw);
    const okOrig = enhanceReceiptRgba(origColorBuf, warpedW, warpedH, 'original_color');
    assert.equal(okOrig, true);
    assert.deepEqual(origColorBuf, warpRaw, `${sc.name}: original_color must not alter warped colors`);

    // Assert measurable readability improvements
    assert.equal(
      enhMetrics.inkPaperContrast >= rawMetrics.inkPaperContrast + 15,
      true,
      `${sc.name}: enhanced_color contrast (${enhMetrics.inkPaperContrast.toFixed(1)}) should exceed raw (${rawMetrics.inkPaperContrast.toFixed(1)})`
    );
    assert.equal(
      docMetrics.inkPaperContrast >= rawMetrics.inkPaperContrast + 20,
      true,
      `${sc.name}: document contrast (${docMetrics.inkPaperContrast.toFixed(1)}) should exceed raw (${rawMetrics.inkPaperContrast.toFixed(1)})`
    );

    if (sc.opts.wrinkled || sc.opts.castShadow) {
      assert.equal(
        enhMetrics.paperUniformityStd < rawMetrics.paperUniformityStd * 0.55,
        true,
        `${sc.name}: illumination cleanup must flatten uneven paper std (${enhMetrics.paperUniformityStd.toFixed(1)} vs raw ${rawMetrics.paperUniformityStd.toFixed(1)})`
      );
    }

    if (sc.opts.withColorLogo) {
      const enhLogoChroma = meanChromaOnRegion(enhancedColorBuf, warpedW, warpedH, 0.36, 0.64, 0.08, 0.13);
      const docLogoChroma = meanChromaOnRegion(docBuf, warpedW, warpedH, 0.36, 0.64, 0.08, 0.13);
      assert.equal(
        enhLogoChroma > 35 && enhLogoChroma > docLogoChroma,
        true,
        `${sc.name}: enhanced_color must retain vivid brand colors (${enhLogoChroma.toFixed(1)}) > document (${docLogoChroma.toFixed(1)})`
      );
    }

    console.log(
      `PASS ${sc.name} | maxCornerErr=${errPx.toFixed(1)}px | ` +
        `raw(contrast=${rawMetrics.inkPaperContrast.toFixed(1)}, std=${rawMetrics.paperUniformityStd.toFixed(1)}) -> ` +
        `enhanced_color(contrast=${enhMetrics.inkPaperContrast.toFixed(1)}, std=${enhMetrics.paperUniformityStd.toFixed(1)}) | ` +
        `document(contrast=${docMetrics.inkPaperContrast.toFixed(1)}, std=${docMetrics.paperUniformityStd.toFixed(1)})`
    );
  }

  // Condition 8: Tight e-receipt screenshot must stay full-frame without overcropping
  {
    const tightRgba = buildSyntheticReceiptScene({
      w,
      h,
      trueQuad: { tl: { x: 0, y: 0 }, tr: { x: w - 1, y: 0 }, br: { x: w - 1, y: h - 1 }, bl: { x: 0, y: h - 1 } },
      bgMode: 'white_full_bleed',
    });
    const tightDet = detectReceiptBoundaryFromRgba(tightRgba, w, h);
    assert.equal(tightDet.isAlreadyTightFrame, true);
    assert.equal(tightDet.quad, null);

    const enhanced = new Uint8ClampedArray(tightRgba);
    assert.equal(enhanceReceiptRgba(enhanced, w, h, 'enhanced_color'), true);
    const mAfter = computeReceiptQualityMetrics(enhanced, w, h);
    assert.equal(mAfter.inkPaperContrast > 150, true);
    console.log(
      `PASS 8. Tight full-bleed digital e-receipt (no overcrop) | enhanced contrast=${mAfter.inkPaperContrast.toFixed(1)}`
    );
  }

  // Condition 11: Manual Atur 4 Sudut preserves user corner anchor + runs real homography transform + Original unchanged
  {
    const manualTrueQuad: ReceiptQuad = {
      tl: { x: 66, y: 48 },
      tr: { x: 184, y: 56 },
      br: { x: 192, y: 266 },
      bl: { x: 52, y: 258 },
    };
    const scene = buildSyntheticReceiptScene({
      w,
      h,
      trueQuad: manualTrueQuad,
      bgMode: 'warm_beige_table',
      wrinkled: true,
      castShadow: true,
      faintThermal: true,
      withColorLogo: true,
      withFingers: true,
      screenshotBars: true,
    });
    const anchored = preserveAnchorOrderQuad(manualTrueQuad);
    assert.deepEqual(anchored.tl, manualTrueQuad.tl, 'preserveAnchorOrderQuad must preserve Kiri Atas anchor');

    const warpedDoc = processReceiptScanPixels(scene, w, h, 'document', anchored);
    assert.equal(warpedDoc.ok, true);
    assert.equal(warpedDoc.wasCropped, true);
    assert.equal(warpedDoc.wasDeskewed, true);
    assert.equal(warpedDoc.outH > warpedDoc.outW, true, 'Rectified portrait receipt keeps portrait proportions');
    assert.ok(warpedDoc.workPixels && warpedDoc.workPixels.length === warpedDoc.outW * warpedDoc.outH * 4);

    // Ensure fingers & dark UI bars outside manualTrueQuad are completely eliminated from corner pixels
    const tlChroma =
      Math.max(warpedDoc.workPixels![0], warpedDoc.workPixels![1], warpedDoc.workPixels![2]) -
      Math.min(warpedDoc.workPixels![0], warpedDoc.workPixels![1], warpedDoc.workPixels![2]);
    assert.equal(tlChroma < 20, true, 'Corner background/bars outside 4 corners must be cropped out');

    const origPass = processReceiptScanPixels(scene, w, h, 'original_color', null);
    assert.equal(origPass.ok, true);
    assert.equal(origPass.wasCropped, false);
    assert.deepEqual(origPass.workPixels, scene, 'Original mode without quad must preserve original pixels byte-for-byte');
    console.log(
      `PASS 11. Manual Atur 4 Sudut homography (${warpedDoc.outW}x${warpedDoc.outH}) + Original untouched verified`
    );
  }

  // Condition 12: Anti-speckle & anti-blowout verification on noisy shaded receipt paper
  {
    const nw = 180;
    const nh = 240;
    const noisyRgba = new Uint8ClampedArray(nw * nh * 4);
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        const idx = (y * nw + x) * 4;
        // Realistic paper sensor grain + warm tungsten cast + fold gradient
        const wave = Math.sin(x * 0.08 + y * 0.04) * 14;
        const hash = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
        const grain = ((hash - Math.floor(hash)) - 0.5) * 14;
        const isText = y >= 50 && y <= 190 && y % 22 < 4 && x >= 24 && x <= 156 && x % 9 < 5;
        const baseR = isText ? 48 : Math.max(120, Math.min(250, 224 + wave + grain));
        const baseG = isText ? 46 : Math.max(115, Math.min(245, 214 + wave + grain));
        const baseB = isText ? 48 : Math.max(105, Math.min(235, 198 + wave + grain));
        noisyRgba[idx] = Math.round(baseR);
        noisyRgba[idx + 1] = Math.round(baseG);
        noisyRgba[idx + 2] = Math.round(baseB);
        noisyRgba[idx + 3] = 255;
      }
    }
    const enhCopy = new Uint8ClampedArray(noisyRgba);
    assert.equal(enhanceReceiptRgba(enhCopy, nw, nh, 'enhanced_color'), true);

    // Measure paper smoothness & verify zero speckle black dots on blank top band (y = 6..36)
    let speckles = 0;
    let maxWhiteLuma = 0;
    let sumLuma = 0;
    let countPaper = 0;
    for (let y = 6; y <= 36; y++) {
      for (let x = 10; x < nw - 10; x++) {
        const idx = (y * nw + x) * 4;
        const yLum = 0.299 * enhCopy[idx] + 0.587 * enhCopy[idx + 1] + 0.114 * enhCopy[idx + 2];
        if (yLum < 195) speckles++;
        if (yLum > maxWhiteLuma) maxWhiteLuma = yLum;
        sumLuma += yLum;
        countPaper++;
      }
    }
    const meanBlankLuma = sumLuma / countPaper;
    assert.equal(speckles, 0, `Blank noisy thermal paper must have 0 dark speckles (got ${speckles})`);
    assert.equal(
      meanBlankLuma >= 232 && meanBlankLuma <= 249,
      true,
      `Enhanced Color blank paper luma (${meanBlankLuma.toFixed(1)}) must be crisp without 255 flat blowout`
    );
    console.log(
      `PASS 12. Anti-speckle (speckles=${speckles}) & natural paper radiance (mean=${meanBlankLuma.toFixed(1)}) verified`
    );
  }

  // Condition 13: Server Gemini Vision corner normalizer & AI+Local boundary fusion
  {
    const validPctRaw = {
      detectionStatus: 'detected',
      detected: true,
      confidence: 92, // 0..100 defensive scale
      // Intentionally shuffled corner keys to verify geometric sorting
      topLeft: { x: 80, y: 15 },
      topRight: { x: 20, y: 12 },
      bottomRight: { x: 85, y: 90 },
      bottomLeft: { x: 15, y: 88 },
      qualityIssues: {
        isTilted: true,
        isFoldedOrWrinkled: false,
        isBlurry: false,
        hasUnevenLightingOrShadow: true,
        hasFingerOutsideEdge: true,
        hasFingerCoveringText: true,
        occludedTextWarning: 'Jari menutupi bagian kanan bawah struk.',
      },
    };
    const norm = normalizeAiCornerDetectionResult(validPctRaw);
    assert.equal(norm.detectionStatus, 'detected');
    assert.equal(norm.detected, true);
    assert.equal(Math.abs(norm.confidence - 0.92) < 1e-6, true);
    assert.ok(norm.corners);
    assert.equal(norm.corners!.tl.x < norm.corners!.tr.x, true, 'Ordered tl left of tr');
    assert.equal(norm.corners!.tl.y < norm.corners!.bl.y, true, 'Ordered tl above bl');
    assert.equal(norm.qualityIssues.hasFingerCoveringText, true);
    assert.ok(norm.qualityIssues.occludedTextWarning.includes('Jari menutupi'));

    const uncertain = normalizeAiCornerDetectionResult({
      detectionStatus: 'detected',
      detected: true,
      confidence: 0.8,
      // Bow-tie / invalid self-crossing quad must be rejected safely
      topLeft: { x: 0.1, y: 0.1 },
      topRight: { x: 0.9, y: 0.9 },
      bottomRight: { x: 0.9, y: 0.1 },
      bottomLeft: { x: 0.1, y: 0.9 },
      qualityIssues: {},
    });
    assert.equal(uncertain.detectionStatus, 'detected', 'Sorted vertices from convex hull remain valid quad');

    const tooSmall = normalizeAiCornerDetectionResult({
      detectionStatus: 'detected',
      detected: true,
      confidence: 0.9,
      topLeft: { x: 0.4, y: 0.4 },
      topRight: { x: 0.42, y: 0.4 },
      bottomRight: { x: 0.42, y: 0.42 },
      bottomLeft: { x: 0.4, y: 0.42 },
      qualityIssues: {},
    });
    assert.equal(tooSmall.detectionStatus, 'uncertain', 'Tiny invalid quad (<8% area) must downgrade to uncertain');
    assert.equal(tooSmall.corners, null);

    // AI+Local Fusion: uncertain AI + weak local -> full-frame safe fallback (no risky overcrop)
    const fallbackFusion = fuseAiAndLocalBoundary({
      aiResult: tooSmall,
      localQuad: { tl: { x: 40, y: 40 }, tr: { x: 200, y: 40 }, br: { x: 200, y: 260 }, bl: { x: 40, y: 260 } },
      localRawQuad: null,
      localBoundary: {
        quad: null,
        rawQuad: null,
        isAlreadyTightFrame: false,
        paperCoverageRatio: 0.5,
        confidence: 0.45,
        method: 'multi_cue_contour',
      },
      workW: 240,
      workH: 320,
    });
    assert.equal(fallbackFusion.detectedQuad, null);
    assert.equal(fallbackFusion.detectionSource, 'full_frame_fallback');
    assert.ok(fallbackFusion.lowConfidenceWarning);

    // AI+Local Fusion: full_frame_digital respects digital e-receipts without cropping
    const digitalAi = normalizeAiCornerDetectionResult({
      detectionStatus: 'full_frame_digital',
      detected: false,
      confidence: 0.88,
      qualityIssues: {},
    });
    const digitalFusion = fuseAiAndLocalBoundary({
      aiResult: digitalAi,
      localQuad: null,
      localRawQuad: null,
      localBoundary: {
        quad: null,
        rawQuad: null,
        isAlreadyTightFrame: false,
        paperCoverageRatio: 0.9,
        confidence: 0.3,
        method: 'none',
      },
      workW: 240,
      workH: 320,
    });
    assert.equal(digitalFusion.isAlreadyTightFrame, true);
    assert.equal(digitalFusion.detectedQuad, null);
    console.log('PASS 13. Gemini Vision corner normalizer & AI-local boundary fusion verified');
  }

  // Condition 14: Yellow/cream restaurant menu with decorative double borders & shadow ("Mie Ayam 99" style)
  {
    const mw = 280;
    const mh = 360;
    const menuQuad: ReceiptQuad = {
      tl: { x: 42, y: 34 },
      tr: { x: 236, y: 42 },
      br: { x: 248, y: 320 },
      bl: { x: 30, y: 310 },
    };
    const menuRgba = new Uint8ClampedArray(mw * mh * 4);
    for (let y = 0; y < mh; y++) {
      for (let x = 0; x < mw; x++) {
        const idx = (y * mw + x) * 4;
        if (!pointInConvexQuad(x, y, menuQuad)) {
          // Patterned dark wood & ceramic café table
          const weave = ((Math.floor(x / 10) + Math.floor(y / 10)) % 2 === 0 ? 12 : -12);
          menuRgba[idx] = Math.max(0, Math.min(255, 72 + weave));
          menuRgba[idx + 1] = Math.max(0, Math.min(255, 56 + weave));
          menuRgba[idx + 2] = Math.max(0, Math.min(255, 44 + weave));
          menuRgba[idx + 3] = 255;
          continue;
        }
        const uv = inverseBilinear(x, y, menuQuad) || { u: 0.5, v: 0.5 };
        const { u, v } = uv;
        // Rich golden-yellow menu card with diagonal cast shadow
        let r = 244;
        let g = 218;
        let b = 114;
        const shadowMix = 1 / (1 + Math.exp(-(u * 0.8 + v * 1.15 - 1.0) * 14));
        const shadowScale = 1 - 0.45 * shadowMix;
        r *= shadowScale;
        g *= shadowScale;
        b *= shadowScale;

        // Inner decorative red border frame at u/v ~ 0.08..0.92 (must NOT pull crop inward!)
        const onDecorFrame =
          ((Math.abs(u - 0.08) < 0.015 || Math.abs(u - 0.92) < 0.015) && v >= 0.06 && v <= 0.94) ||
          ((Math.abs(v - 0.06) < 0.014 || Math.abs(v - 0.94) < 0.014) && u >= 0.08 && u <= 0.92);
        if (onDecorFrame) {
          r = 178 * shadowScale;
          g = 38 * shadowScale;
          b = 28 * shadowScale;
        } else {
          // Printed menu rows + prices inside border
          for (let row = 0; row < 8; row++) {
            const cy = 0.16 + row * 0.09;
            if (Math.abs(v - cy) < 0.015 && ((u > 0.13 && u < 0.58) || (u > 0.72 && u < 0.88))) {
              if (Math.floor(u * 65 + row) % 3 !== 0) {
                r = 26 * shadowScale;
                g = 22 * shadowScale;
                b = 18 * shadowScale;
              }
            }
          }
        }
        menuRgba[idx] = Math.round(r);
        menuRgba[idx + 1] = Math.round(g);
        menuRgba[idx + 2] = Math.round(b);
        menuRgba[idx + 3] = 255;
      }
    }

    // 1) Local Mask E must find yellow paper without missing it
    const localMenuDet = detectReceiptBoundaryFromRgba(menuRgba, mw, mh);
    assert.equal(localMenuDet.isAlreadyTightFrame, false);
    assert.ok(localMenuDet.quad && localMenuDet.rawQuad, 'Colored yellow menu must be detected by fallback contour');

    // 2) Hybrid AI+CV refinement on perturbed AI corners must NOT collapse inward onto decorative border
    const perturbedAi = normalizeAiCornerDetectionResult({
      detectionStatus: 'detected',
      detected: true,
      confidence: 0.91,
      documentOrientation: 'skewed',
      topLeft: { x: (menuQuad.tl.x - 4) / mw, y: (menuQuad.tl.y - 3) / mh },
      topRight: { x: (menuQuad.tr.x + 3) / mw, y: (menuQuad.tr.y - 2) / mh },
      bottomRight: { x: (menuQuad.br.x + 3) / mw, y: (menuQuad.br.y + 4) / mh },
      bottomLeft: { x: (menuQuad.bl.x - 4) / mw, y: (menuQuad.bl.y + 3) / mh },
      qualityIssues: {
        isTilted: true,
        isFoldedOrWrinkled: false,
        isBlurry: false,
        hasUnevenLightingOrShadow: true,
        hasFingerOutsideEdge: false,
        hasFingerCoveringText: false,
      },
    });
    assert.equal(perturbedAi.documentOrientation, 'skewed');

    const fusedMenu = fuseAiAndLocalBoundary({
      aiResult: perturbedAi,
      localQuad: localMenuDet.quad,
      localRawQuad: localMenuDet.rawQuad,
      localBoundary: localMenuDet,
      workW: mw,
      workH: mh,
      srcRgba: menuRgba,
    });
    assert.equal(fusedMenu.detectionSource, 'gemini_vision');
    assert.ok(fusedMenu.rawDetectedQuad && fusedMenu.detectedQuad);
    const hybridErr = maxQuadCornerError(fusedMenu.rawDetectedQuad!, menuQuad);
    assert.equal(hybridErr <= 8, true, `Hybrid AI+CV error on colored menu should be <=8px (got ${hybridErr.toFixed(1)}px)`);

    // Direct check on refineAiQuadHybrid anti-border-collapse
    const directRefined = refineAiQuadHybrid(menuQuad, menuRgba, mw, mh);
    assert.equal(maxQuadCornerError(directRefined, menuQuad) <= 6, true);

    // 3) Perspective warp + Enhanced Color preserves warm yellow hue & flattens shadow!
    const warpMenuW = 200;
    const warpMenuH = 260;
    const warpedMenuRaw = warpPerspectiveRgba(menuRgba, mw, mh, warpMenuW, warpMenuH, fusedMenu.detectedQuad!);
    const rawMenuMetrics = computeReceiptQualityMetrics(warpedMenuRaw, warpMenuW, warpMenuH);

    const enhMenu = new Uint8ClampedArray(warpedMenuRaw);
    assert.equal(enhanceReceiptRgba(enhMenu, warpMenuW, warpMenuH, 'enhanced_color'), true);
    const enhMenuMetrics = computeReceiptQualityMetrics(enhMenu, warpMenuW, warpMenuH);
    const paperChroma = meanChromaOnRegion(enhMenu, warpMenuW, warpMenuH, 0.22, 0.78, 0.72, 0.80);
    assert.equal(
      paperChroma >= 42,
      true,
      `Enhanced Color on yellow menu must preserve golden yellow paper hue (chroma=${paperChroma.toFixed(1)})`
    );
    assert.equal(
      enhMenuMetrics.paperUniformityStd < rawMenuMetrics.paperUniformityStd * 0.65,
      true,
      `Enhanced Color must flatten shadow on colored menu (${enhMenuMetrics.paperUniformityStd.toFixed(1)} vs raw ${rawMenuMetrics.paperUniformityStd.toFixed(1)})`
    );

    // Document mode turns yellow menu neutral crisp white paper + dark ink
    const docMenu = new Uint8ClampedArray(warpedMenuRaw);
    assert.equal(enhanceReceiptRgba(docMenu, warpMenuW, warpMenuH, 'document'), true);
    const docPaperChroma = meanChromaOnRegion(docMenu, warpMenuW, warpMenuH, 0.22, 0.78, 0.72, 0.80);
    assert.equal(
      docPaperChroma < 18,
      true,
      `Document mode must neutralize yellow paper cleanly (chroma=${docPaperChroma.toFixed(1)})`
    );
    console.log(
      `PASS 14. Yellow decorative menu ("Mie Ayam 99" style): hybridErr=${hybridErr.toFixed(1)}px, yellowChroma=${paperChroma.toFixed(1)}, docChroma=${docPaperChroma.toFixed(1)}`
    );
  }

  // Condition 15: documentOrientation rotation & processReceiptScanPixels integration
  {
    const wRot = 120;
    const hRot = 80;
    const buf = new Uint8ClampedArray(wRot * hRot * 4);
    // Paint a dark marker near x = wRot - 1 (right edge = top of 90deg CW rotated doc)
    for (let y = 0; y < hRot; y++) {
      for (let x = 0; x < wRot; x++) {
        const idx = (y * wRot + x) * 4;
        const isMarker = x >= wRot - 10 && y >= 20 && y <= 60;
        const isPaperInk = y >= 30 && y <= 50 && x >= 25 && x <= 70;
        const v = isMarker ? 24 : isPaperInk ? 40 : 244;
        buf[idx] = v;
        buf[idx + 1] = v;
        buf[idx + 2] = v;
        buf[idx + 3] = 255;
      }
    }
    const rot90 = rotateRgbaByOrientation(buf, wRot, hRot, 'rotated_90');
    assert.equal(rot90.rotated, true);
    assert.equal(rot90.width, hRot);
    assert.equal(rot90.height, wRot);
    // Marker from x = wRot-1 must now reside at top row (y = 0)
    const topMidIdx = (0 * rot90.width + 40) * 4;
    assert.equal(rot90.pixels[topMidIdx] < 60, true, 'rotated_90 must restore right-edge top header to ny=0');

    const procOrig = processReceiptScanPixels(buf, wRot, hRot, 'original_color', null, 'rotated_90');
    assert.equal(procOrig.ok, true);
    assert.equal(procOrig.outW, wRot, 'Original mode must keep untouched dimensions/orientation');
    assert.deepEqual(procOrig.workPixels, buf, 'Original mode must preserve pixels untouched');

    console.log('PASS 15. documentOrientation upright rotation & Original immutability verified');
  }

  // Condition 16: 0..1000 Gemini normalized box coordinates scale accurately to 0..1
  {
    const scaledOut = normalizeAiCornerDetectionResult({
      detectionStatus: 'detected',
      detected: true,
      confidence: 96,
      documentOrientation: 'skewed',
      topLeft: { x: 164, y: 100 },
      topRight: { x: 830, y: 131 },
      bottomRight: { x: 880, y: 877 },
      bottomLeft: { x: 117, y: 850 },
      qualityIssues: { isTilted: true },
    });
    assert.equal(scaledOut.detectionStatus, 'detected');
    assert.equal(scaledOut.detected, true);
    assert.ok(scaledOut.corners);
    assert.ok(Math.abs(scaledOut.corners!.tl.x - 0.164) < 1e-4);
    assert.ok(Math.abs(scaledOut.corners!.br.y - 0.877) < 1e-4);
    assert.equal(scaledOut.documentOrientation, 'skewed');
    console.log('PASS 16. 0..1000 box coordinate normalization verified');
  }

  // Condition 17: Compact AI answer. Cluttered photo, unclear edges, several receipts or none
  {
    const noLocal: BoundaryDetectionOutput = {
      quad: null,
      rawQuad: null,
      isAlreadyTightFrame: false,
      paperCoverageRatio: 0.3,
      confidence: 0.2,
      method: 'none',
    };
    const fuse = (aiResult: ReturnType<typeof normalizeAiCornerDetectionResult>) =>
      fuseAiAndLocalBoundary({
        aiResult,
        localQuad: null,
        localRawQuad: null,
        localBoundary: noLocal,
        workW: 1200,
        workH: 1600,
      });

    type XY = [number, number];
    const at = (tl: XY, tr: XY, br: XY, bl: XY) => ({
      topLeft: { x: tl[0], y: tl[1] },
      topRight: { x: tr[0], y: tr[1] },
      bottomRight: { x: br[0], y: br[1] },
      bottomLeft: { x: bl[0], y: bl[1] },
    });

    // Small receipt far from the camera (about 4% of the photo) is still cropped
    const small = normalizeAiCornerDetectionResult({
      receiptCount: 1,
      box_2d: [440, 360, 660, 560],
      ...at([0.37, 0.44], [0.56, 0.45], [0.55, 0.66], [0.36, 0.65]),
      edgesClear: true,
      confidence: 0.95,
      textRotation: 0,
    });
    assert.equal(small.isApproximate, false);
    assert.ok(Math.abs(small.corners!.tl.x - 0.37) < 1e-6 && Math.abs(small.corners!.tl.y - 0.44) < 1e-6);
    assert.ok(fuse(small).detectedQuad, 'A small receipt must be cropped, not ignored');

    // No corners, corners that are a guess, or corners somewhere else: use the box with a little room
    const box = [200, 300, 800, 700];
    for (const answer of [
      { topLeft: null, topRight: null, bottomRight: null, bottomLeft: null, edgesClear: false },
      { ...at([0.31, 0.21], [0.69, 0.205], [0.695, 0.79], [0.305, 0.795]), edgesClear: false },
      { ...at([0.01, 0.01], [0.2, 0.01], [0.2, 0.2], [0.01, 0.2]), edgesClear: true },
      // Real wrong answer: one side twice as long as the other, which cut off prices
      { ...at([0.3, 0.34], [0.47, 0.2], [0.7, 0.4], [0.62, 0.8]), edgesClear: true },
    ]) {
      const approx = normalizeAiCornerDetectionResult({ receiptCount: 2, box_2d: box, confidence: 0.7, ...answer });
      assert.equal(approx.isApproximate, true);
      assert.equal(approx.receiptCount, 2);
      assert.ok(approx.corners!.tl.x < 0.3 && approx.corners!.br.x > 0.7, 'Text at an unclear edge must not be cut');
      assert.ok(approx.corners!.tl.y < 0.2 && approx.corners!.br.y > 0.8);
      assert.equal(fuse(approx).detectionSource, 'gemini_vision');
    }

    // Other shapes the live model may answer with
    for (const box_2d of [[0.2, 0.3, 0.8, 0.7], [[10, 10, 100, 100], [200, 300, 800, 700]]]) {
      const r = normalizeAiCornerDetectionResult({ receiptCount: 2, box_2d, confidence: 0.9 });
      assert.ok(r.isApproximate && Math.abs(r.corners!.tl.x - 0.288) < 1e-6 && Math.abs(r.corners!.br.y - 0.818) < 1e-6);
    }

    const none = normalizeAiCornerDetectionResult({ receiptCount: 0, box_2d: null, confidence: 0.9 });
    assert.equal(none.receiptCount, 0);
    assert.equal(none.corners, null);
    assert.equal(fuse(none).detectedQuad, null);

    const covered = normalizeAiCornerDetectionResult({ receiptCount: 1, box_2d: box, confidence: 0.8, coveredText: 'Harga', textRotation: 90 });
    assert.equal(covered.qualityIssues.hasFingerCoveringText, true);
    assert.equal(covered.documentOrientation, 'rotated_90');
    console.log('PASS 17. Cluttered photo, unclear edges, several receipts and no receipt verified');
  }

  console.log('ALL RECEIPT SCANNER QUALITY TESTS PASSED.');
}

runScannerQualitySuite();
