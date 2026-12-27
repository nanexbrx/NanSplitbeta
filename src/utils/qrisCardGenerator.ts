import { QRIS_LOGO_DATA_URI } from '../assets/qrisLogoDataUri';
import { findTag, parseTLV } from '../services/qrisEngine';
import { yieldToScreen } from './afterMotion';
import { formatCurrency } from './currency';

export interface QrisCardMetadata {
  merchantName: string;
  merchantCity?: string;
  nmid?: string;
  amount?: number;
}

/**
 * Extracts merchant name (tag 59), city (tag 60), amount (tag 54), and NMID (sub-tag 02 in tag 51 or 26..45)
 * safely from an EMVCo Indonesian QRIS payload.
 */
export function extractQrisCardMetadata(
  payload: string,
  fallbackMerchantName?: string | null
): QrisCardMetadata {
  const defaultMerchant = fallbackMerchantName?.trim() || 'Merchant QRIS';
  if (!payload || typeof payload !== 'string') {
    return { merchantName: defaultMerchant };
  }

  try {
    const nodes = parseTLV(payload);
    const merchantTag = findTag(nodes, '59')?.value?.trim();
    const cityTag = findTag(nodes, '60')?.value?.trim();
    const amountStr = findTag(nodes, '54')?.value?.trim();
    const parsedAmount = amountStr ? Number(amountStr) : undefined;

    // Extract NMID from tag 51 first, then tags 26..45 sub-tag 02
    let nmid: string | undefined;
    const tag51 = findTag(nodes, '51');
    if (tag51?.value) {
      try {
        const sub51 = parseTLV(tag51.value);
        const sub02 = findTag(sub51, '02')?.value?.trim();
        if (sub02) nmid = sub02;
      } catch {}
    }

    if (!nmid) {
      for (const node of nodes) {
        const tagNum = Number(node.tag);
        if (Number.isInteger(tagNum) && tagNum >= 26 && tagNum <= 45 && node.value) {
          try {
            const subNodes = parseTLV(node.value);
            const candidate = findTag(subNodes, '02')?.value?.trim();
            if (candidate && /^ID\d+/i.test(candidate)) {
              nmid = candidate;
              break;
            }
          } catch {}
        }
      }
    }

    return {
      merchantName: merchantTag || defaultMerchant,
      ...(cityTag ? { merchantCity: cityTag } : {}),
      ...(nmid ? { nmid } : {}),
      ...(parsedAmount !== undefined && Number.isFinite(parsedAmount) && parsedAmount > 0
        ? { amount: parsedAmount }
        : {}),
    };
  } catch {
    return { merchantName: defaultMerchant };
  }
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function loadImageSafe(src: string, timeoutMs = 2500): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined') {
      resolve(null);
      return;
    }
    const img = new Image();
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);

    img.onload = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(img);
      }
    };
    img.onerror = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(null);
      }
    };
    img.src = src;
  });
}

function drawFittedSingleLineText(
  ctx: CanvasRenderingContext2D,
  text: string,
  centerX: number,
  y: number,
  maxWidth: number,
  initialSizePx: number,
  minSizePx: number,
  fontWeight: string,
  color: string
) {
  let fontSize = initialSizePx;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;

  while (fontSize > minSizePx) {
    ctx.font = `${fontWeight} ${fontSize}px Inter, system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
    if (ctx.measureText(text).width <= maxWidth) break;
    fontSize -= 2;
  }

  let output = text;
  ctx.font = `${fontWeight} ${fontSize}px Inter, system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
  if (ctx.measureText(output).width > maxWidth) {
    while (output.length > 4 && ctx.measureText(`${output}...`).width > maxWidth) {
      output = output.slice(0, -1);
    }
    output = `${output}...`;
  }
  ctx.fillText(output, centerX, y);
}

/**
 * Generates a crisp, high-resolution, bank/e-wallet compatible composite QRIS poster PNG:
 * - Official QRIS header badge + standard title (never touching QR modules)
 * - Parsed Merchant Name, City, and NMID
 * - Pure high-contrast QR code with generous white quiet zone (no overlays inside the QR box)
 * - Member name + formatted nominal footer
 */
export async function createFramedQrisPngBlob(params: {
  payload: string;
  memberName: string;
  amount: number;
  currency: string;
  fallbackMerchantName?: string | null;
  footerTitle?: string;
  footerSubtitle?: string;
  headerSubtitle?: string;
}): Promise<Blob> {
  const {
    payload,
    memberName,
    amount,
    currency,
    fallbackMerchantName,
    footerTitle,
    footerSubtitle,
    headerSubtitle,
  } = params;
  const meta = extractQrisCardMetadata(payload, fallbackMerchantName);
  const formattedNominal = formatCurrency(Math.round(amount), currency || 'IDR');
  const resolvedFooterTitle = footerTitle ?? `Tagihan: ${memberName || 'Anggota'}`;
  const resolvedFooterSubtitle = footerSubtitle ?? formattedNominal;
  const resolvedHeaderSubtitle = headerSubtitle ?? 'NanSplit Payment Hub';

  const W = 900;
  const H = 1140;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context tidak tersedia.');
  }

  // Pure white outer background for maximum QR scanner contrast in dark-mode gallery / e-wallet apps
  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(0, 0, W, H);

  // Outer card frame
  const cardX = 36;
  const cardY = 36;
  const cardW = W - cardX * 2;
  const cardH = H - cardY * 2;

  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 8;
  drawRoundedRectPath(ctx, cardX, cardY, cardW, cardH, 36);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  drawRoundedRectPath(ctx, cardX, cardY, cardW, cardH, 36);
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#CBD5E1';
  ctx.stroke();

  // Top Header Strip
  ctx.save();
  drawRoundedRectPath(ctx, cardX, cardY, cardW, 136, 36);
  ctx.clip();
  ctx.fillStyle = '#EEF2FF';
  ctx.fillRect(cardX, cardY, cardW, 136);
  ctx.fillStyle = '#E2E8F0';
  ctx.fillRect(cardX, cardY + 134, cardW, 2);
  ctx.restore();

  // Official QRIS Logo + Indonesian standard header label
  const qrisImg = await loadImageSafe(QRIS_LOGO_DATA_URI);
  if (qrisImg && qrisImg.width > 0 && qrisImg.height > 0) {
    const logoH = 44;
    const logoW = Math.round((qrisImg.width / qrisImg.height) * logoH);
    ctx.drawImage(qrisImg, cardX + 44, cardY + 46, logoW, logoH);
  } else {
    ctx.font = '800 32px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#0F172A';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('QRIS', cardX + 44, cardY + 68);
  }

  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.font = '800 18px Inter, system-ui, sans-serif';
  ctx.fillStyle = '#3730A3';
  ctx.fillText('STANDAR PEMBAYARAN NASIONAL', cardX + cardW - 44, cardY + 56);
  ctx.font = '600 16px Inter, system-ui, sans-serif';
  ctx.fillStyle = '#475569';
  ctx.fillText(resolvedHeaderSubtitle, cardX + cardW - 44, cardY + 86);

  // Merchant Name, City, & NMID Block
  const centerX = W / 2;
  drawFittedSingleLineText(
    ctx,
    meta.merchantName.toUpperCase(),
    centerX,
    224,
    cardW - 88,
    34,
    20,
    '800',
    '#0F172A'
  );

  const subParts: string[] = [];
  if (meta.nmid) subParts.push(`NMID: ${meta.nmid}`);
  if (meta.merchantCity) subParts.push(meta.merchantCity.toUpperCase());
  const subText = subParts.join('  •  ') || (footerSubtitle ? 'Pembayaran QRIS' : 'Pembayaran QRIS Dinamis');

  drawFittedSingleLineText(
    ctx,
    subText,
    centerX,
    266,
    cardW - 96,
    20,
    14,
    '600',
    '#475569'
  );

  // High-Contrast QR Frame with Clean Quiet Zone (ZERO overlays or logos inside the QR box)
  const qrBoxSize = 600;
  const qrBoxX = (W - qrBoxSize) / 2;
  const qrBoxY = 306;

  drawRoundedRectPath(ctx, qrBoxX - 18, qrBoxY - 18, qrBoxSize + 36, qrBoxSize + 36, 28);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#E2E8F0';
  ctx.stroke();

  const { default: QRCode } = await import('qrcode');
  await yieldToScreen();
  const qrCanvas = document.createElement('canvas');
  await QRCode.toCanvas(qrCanvas, payload, {
    width: qrBoxSize,
    margin: 4,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#0F172A',
      light: '#FFFFFF',
    },
  });
  await yieldToScreen();
  ctx.drawImage(qrCanvas, qrBoxX, qrBoxY, qrBoxSize, qrBoxSize);

  // Footer Summary Card: Tagihan Member + Nominal (or Session + QRIS Label for Payer Link)
  const footerX = cardX + 44;
  const footerY = 946;
  const footerW = cardW - 88;
  const footerH = 114;

  drawRoundedRectPath(ctx, footerX, footerY, footerW, footerH, 22);
  ctx.fillStyle = '#F8FAFC';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#E2E8F0';
  ctx.stroke();

  drawFittedSingleLineText(
    ctx,
    resolvedFooterTitle,
    centerX,
    footerY + 34,
    footerW - 40,
    22,
    15,
    '700',
    '#475569'
  );

  drawFittedSingleLineText(
    ctx,
    resolvedFooterSubtitle,
    centerX,
    footerY + 78,
    footerW - 40,
    footerSubtitle ? 28 : 38,
    18,
    '900',
    '#3730A3'
  );

  await yieldToScreen();
  let blob = await new Promise<Blob | null>((resolve) => {
    try {
      canvas.toBlob((b) => resolve(b), 'image/png');
    } catch {
      resolve(null);
    }
  });

  if (!blob || blob.size <= 0) {
    try {
      const dataUrl = canvas.toDataURL('image/png');
      const base64Part = dataUrl.split(',')[1];
      if (base64Part) {
        const binary = atob(base64Part);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        blob = new Blob([bytes], { type: 'image/png' });
      }
    } catch {
      blob = null;
    }
  }

  if (!blob || blob.size <= 0) {
    throw new Error('Gagal membuat gambar PNG QRIS.');
  }

  return blob.type === 'image/png' ? blob : new Blob([blob], { type: 'image/png' });
}
