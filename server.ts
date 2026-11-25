import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import compression from 'compression';
import type { ThinkingLevel as ThinkingLevelType } from '@google/genai';
import { verifyFirebaseIdToken } from './server/firebaseJwtVerifier.js';
import { validateAndDecodeProofJpeg } from './server/paymentHubHelpers.js';

interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId?: string;
  databaseURL?: string;
}

function loadFirebaseAppletConfig(): FirebaseAppletConfig {
  const candidates = [
    path.join(process.cwd(), 'firebase-applet-config.json'),
    ...(typeof __dirname !== 'undefined'
      ? [
          path.join(__dirname, 'firebase-applet-config.json'),
          path.resolve(__dirname, '..', 'firebase-applet-config.json'),
        ]
      : []),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        return JSON.parse(fs.readFileSync(p, 'utf8'));
      }
    } catch {}
  }
  return {
    projectId: process.env.GOOGLE_CLOUD_PROJECT || 'gen-lang-client-0572992469',
    firestoreDatabaseId: process.env.FIRESTORE_DATABASE_ID,
    databaseURL: process.env.VITE_FIREBASE_DATABASE_URL,
  };
}

const firebaseConfig = loadFirebaseAppletConfig();

// In-memory rate limit for optional owner-triggered AI proof hint (stateless, zero-IAM, Spark-safe)
const aiHintRateBuckets = new Map<string, { count: number; resetAt: number }>();
const AI_HINT_WINDOW_MS = 10 * 60 * 1000;
const AI_HINT_MAX_PER_WINDOW = 20;

function checkOwnerAiHintRateLimit(uid: string): boolean {
  const now = Date.now();
  const bucket = aiHintRateBuckets.get(uid);
  if (!bucket || now >= bucket.resetAt) {
    aiHintRateBuckets.set(uid, { count: 1, resetAt: now + AI_HINT_WINDOW_MS });
    return true;
  }
  if (bucket.count >= AI_HINT_MAX_PER_WINDOW) {
    return false;
  }
  bucket.count += 1;
  return true;
}

async function analyzeTransferProofReadOnly(params: {
  jpegBuffer: Buffer;
  currency: string;
  expectedAmount: number;
}): Promise<{
  aiHint: Record<string, any> | null;
  aiHintStatus: 'available' | 'unavailable';
}> {
  const { jpegBuffer, currency, expectedAmount } = params;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return { aiHint: null, aiHintStatus: 'unavailable' };
  }

  try {
    const { GoogleGenAI, Type, ThinkingLevel } = await import('@google/genai');
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const prompt = `Read this Indonesian bank or e-wallet transfer receipt image carefully.
Extract ONLY what is visibly written on the screenshot (do NOT guess or mark payment as paid):
- detectedAmount: integer numeric transfer amount (no currency symbols/separators, expected currency ${currency}, bill hint ${expectedAmount})
- detectedSender: sender name or account alias if visible
- detectedBankOrWallet: bank or e-wallet name (e.g. BCA, Mandiri, BRI, BNI, GoPay, OVO, DANA, QRIS)
- detectedTimestamp: date/time string as shown on receipt
- confidence: 'high', 'medium', or 'low'
- notes: short note in Indonesian (<= 140 chars) summarizing receipt clarity or mismatch with ${expectedAmount}.`;

    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('AI hint timeout')), 12000)
    );

    const response: any = await Promise.race([
      ai.models.generateContent({
        model: 'gemini-3.1-flash-lite',
        contents: {
          parts: [
            { inlineData: { mimeType: 'image/jpeg', data: jpegBuffer.toString('base64') } },
            { text: prompt },
          ],
        },
        config: {
          responseMimeType: 'application/json',
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              detectedAmount: { type: Type.NUMBER },
              detectedSender: { type: Type.STRING },
              detectedBankOrWallet: { type: Type.STRING },
              detectedTimestamp: { type: Type.STRING },
              confidence: { type: Type.STRING },
              notes: { type: Type.STRING },
            },
          },
        },
      }),
      timeoutPromise,
    ]);

    const raw = response?.text?.trim();
    if (!raw) return { aiHint: null, aiHintStatus: 'unavailable' };
    const parsed = JSON.parse(raw);
    const aiHint = {
      detectedAmount:
        typeof parsed.detectedAmount === 'number' && !isNaN(parsed.detectedAmount)
          ? Math.round(parsed.detectedAmount)
          : null,
      detectedSender: parsed.detectedSender ? String(parsed.detectedSender).slice(0, 120) : null,
      detectedBankOrWallet: parsed.detectedBankOrWallet
        ? String(parsed.detectedBankOrWallet).slice(0, 80)
        : null,
      detectedTimestamp: parsed.detectedTimestamp ? String(parsed.detectedTimestamp).slice(0, 80) : null,
      confidence:
        parsed.confidence === 'high' || parsed.confidence === 'low' ? parsed.confidence : 'medium',
      notes: parsed.notes ? String(parsed.notes).slice(0, 200) : null,
    };

    return { aiHint, aiHintStatus: 'available' };
  } catch {
    return { aiHint: null, aiHintStatus: 'unavailable' };
  }
}

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const isVercelServerless = Boolean(
  process.env.VERCEL || process.env.VERCEL_ENV || process.env.NOW_REGION
);

app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS || 1));
if (!isVercelServerless) {
  app.use(compression({ threshold: 1024 }));
}

// Strict body size limit for optional 200KB proof AI hint
app.use('/api/payment-hub/analyze-proof-hint', express.json({ limit: '340kb' }));

// Support large image payloads for receipt OCR
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Dedicated error handler for body parsing errors to guarantee JSON responses
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (err) {
    console.warn('Body parser error intercepted:', err.type || err.message);
    if (err.type === 'entity.too.large' || err.status === 413) {
      const isProofRoute = req.originalUrl?.includes('/api/payment-hub');
      return res.status(413).json({
        success: false,
        error: isProofRoute
          ? 'Ukuran gambar melebihi batas analisis bukti transfer (maks 200 KB JPEG).'
          : 'Ukuran foto struk melebihi batas server. Silakan potong (crop) foto atau gunakan Fallback Input Teks.',
      });
    }
    return res.status(err.status || 400).json({
      success: false,
      error: 'Format data unggahan tidak valid. Silakan coba unggah ulang.',
    });
  }
  next();
});

// Stateless JWT Authentication Middleware using Google public signing certificates (zero IAM / zero Admin SDK)
async function requireVerifiedGoogleOwner(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  const authHeader = req.header('Authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]) {
    return res.status(401).json({
      success: false,
      error: 'Autentikasi pemilik (Firebase ID Token Google) diperlukan.',
    });
  }

  try {
    const verified = await verifyFirebaseIdToken(match[1], firebaseConfig.projectId);
    (req as any).verifiedUid = verified.uid;
    return next();
  } catch (err: any) {
    return res.status(401).json({
      success: false,
      error: err?.message || 'Token sesi Google tidak valid atau kedaluwarsa.',
    });
  }
}

// ============================================================================
// Health Check & Public Origin Check
// ============================================================================
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', mode: 'spark-stateless', time: new Date().toISOString() });
});

app.get('/api/public-origin-status', async (req, res) => {
  const rawHost = String(req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  let appUrlHost = '';
  try {
    if (process.env.APP_URL) {
      appUrlHost = new URL(process.env.APP_URL).host;
    }
  } catch {}

  const effectiveHost = rawHost || appUrlHost;
  const devMatch = effectiveHost.match(/^ais-dev-([a-z0-9-]+)\.([a-z0-9-]+)\.run\.app$/i);
  if (!devMatch) {
    return res.json({
      isDevPreviewHost: false,
      suggestedPublicOrigin: null,
      isSuggestedPublicOriginLive: true,
    });
  }

  const suggestedOrigin = `https://ais-pre-${devMatch[1]}.${devMatch[2]}.run.app`;
  let isLive = false;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const resp = await fetch(`${suggestedOrigin}/api/health`, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (resp.status === 200) {
      const json = await resp.json().catch(() => null);
      isLive = Boolean(json && json.status === 'ok');
    }
  } catch {
    isLive = false;
  }

  return res.json({
    isDevPreviewHost: true,
    suggestedPublicOrigin: suggestedOrigin,
    isSuggestedPublicOriginLive: isLive,
  });
});

// ============================================================================
// Optional & Consent-Gated Read-Only AI Proof Analysis (Owner-Triggered Only)
// Never alters paymentStatus, never reads/writes Firestore/RTDB from backend.
// ============================================================================
app.post('/api/payment-hub/analyze-proof-hint', requireVerifiedGoogleOwner, async (req, res) => {
  const callerUid = (req as any).verifiedUid as string;
  const { imageBase64, mimeType, currency = 'IDR', expectedAmount = 0, userConsented } = req.body || {};

  if (userConsented !== true) {
    return res.status(400).json({
      success: false,
      error: 'Persetujuan eksplisit pengguna diperlukan sebelum mengirim gambar ke AI.',
    });
  }

  if (!checkOwnerAiHintRateLimit(callerUid)) {
    return res.status(429).json({
      success: false,
      error: 'Batas analisis AI sementara tercapai. Tunggu beberapa menit sebelum mencoba lagi.',
    });
  }

  const decodedJpeg = validateAndDecodeProofJpeg({ imageBase64, mimeType });
  if (decodedJpeg.ok === false) {
    return res.status(decodedJpeg.status).json({ success: false, error: decodedJpeg.error });
  }

  const safeCurrency = typeof currency === 'string' && currency.trim() ? currency.trim().slice(0, 8) : 'IDR';
  const safeExpected = typeof expectedAmount === 'number' && Number.isFinite(expectedAmount)
    ? Math.max(0, Math.round(expectedAmount))
    : 0;

  const { aiHint, aiHintStatus } = await analyzeTransferProofReadOnly({
    jpegBuffer: decodedJpeg.buffer,
    currency: safeCurrency,
    expectedAmount: safeExpected,
  });

  if (aiHintStatus !== 'available' || !aiHint) {
    return res.status(503).json({
      success: false,
      aiHint: null,
      aiHintStatus: 'unavailable',
      error: 'Layanan AI pembaca bukti sedang tidak tersedia. Anda tetap dapat memeriksa bukti secara manual.',
    });
  }

  return res.json({
    success: true,
    aiHint,
    aiHintStatus,
  });
});


// ============================================================================
// Existing Gemini AI Receipt Scanning Endpoint (Preserved Intact)
// ============================================================================
app.post('/api/scan-receipt', async (req, res) => {
  try {
    const { imageBase64, mimeType = 'image/jpeg', userInstructions = '' } = req.body || {};

    if (!imageBase64) {
      return res.status(400).json({
        success: false,
        error: 'Tidak ada data gambar struk yang diterima oleh server.',
      });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(503).json({
        success: false,
        error: 'Gemini API key is not configured in server environment. Please enter receipt manually or configure secrets.',
      });
    }

    const cleanBase64 = imageBase64.replace(/^data:image\/[a-zA-Z+]+;base64,/, '');

    const { GoogleGenAI, Type, ThinkingLevel } = await import('@google/genai');

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const userInstructionSection = userInstructions && typeof userInstructions === 'string' && userInstructions.trim()
      ? `
USER CONTEXT & INSTRUCTIONS:
The user provided the following specific instruction/context before scanning this receipt:
"""${userInstructions.trim()}"""

HOW TO HANDLE USER INSTRUCTIONS:
1. Interpret user context carefully regarding items, discounts, taxes, service charges, packaging fees, or corrections.
2. If user states "harga sudah termasuk pajak" or "tax-inclusive", mark the tax charge with isInclusive: true.
3. If user states there is an unprinted fee (e.g. "ada biaya tambahan 5000"), add it as an additional_fee charge and note it.
4. If user states how discounts/fees should be distributed (e.g. "diskon bagi adil sesuai persenan", "diskon proporsional", "bagi rata"), record it in 'appliedInterpretations' explaining clearly that the discount is distributed proportionally (according to order percentage) or equally to each member.
5. If user instruction conflicts with clearly printed visual text on the receipt, do not invent false data; apply the most reasonable interpretation and report the conflict in 'validationWarnings'.
6. Record every user context rule applied in 'appliedInterpretations'.
`
      : '';

    const prompt = `You are an expert financial receipt OCR parser for NanSplit.
Analyze this receipt image defensively and accurately.
Extract the merchant name, date, currency, all individual line items (name, quantity, unit price, total price), and ALL fee/charge/discount components.
${userInstructionSection}

CRITICAL CHARGE DETECTION & CLASSIFICATION RULES:
1. Identify EVERY charge component printed on the receipt, not just standard tax and service.
2. For each charge, preserve the exact printed name and assign the appropriate category:
   - 'tax': PB1, PPN, Restaurant Tax, VAT, Pajak.
   - 'service_charge': Service Charge, SC, Servis, Layanan.
   - 'discount': Bill discount, promo, voucher, cashback deduction, voucher potongan (type must be 'discount', amount positive).
   - 'additional_fee': Packaging fee, Take Away charge, Delivery fee, Platform fee, Admin fee.
   - 'rounding': Pembulatan, Rounding, +/- adjustment.
   - 'other_charge': Any unfamiliar, ambiguous, or custom surcharge. If uncertain, classify as 'other_charge' with explanatory notes. DO NOT drop or ignore charges.
3. In Indonesian receipts (IDR / Rupiah), numbers like 45.000 or 45000 mean 45000. Convert all prices to standard numbers.
4. Total price for an item = quantity * unitPrice (unless an item-level discount is already deducted).
5. Subtotal: Sum of ordered items before tax/service/fees.
6. Grand Total: Final amount payable.
7. Set confidence level ('high', 'medium', 'low') and explain any ambiguous charges in 'notes'.`;

    const schemaConfig = {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          merchantName: { type: Type.STRING, description: 'Store or restaurant name' },
          date: { type: Type.STRING, description: 'Receipt date in YYYY-MM-DD if available' },
          currency: { type: Type.STRING, description: 'Currency code, e.g. IDR, USD' },
          items: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING, description: 'Item name' },
                quantity: { type: Type.NUMBER, description: 'Quantity purchased' },
                unitPrice: { type: Type.NUMBER, description: 'Price per unit' },
                totalPrice: { type: Type.NUMBER, description: 'Total price for this line item' },
                confidence: {
                  type: Type.STRING,
                  description: 'high, medium, or low based on clarity',
                },
              },
              required: ['name', 'quantity', 'totalPrice'],
            },
          },
          charges: {
            type: Type.ARRAY,
            description: 'All non-item charges, fees, taxes, and discounts found on receipt or specified by user',
            items: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING, description: 'Exact name as printed on receipt or instructed by user' },
                category: {
                  type: Type.STRING,
                  description: 'tax, service_charge, discount, additional_fee, rounding, or other_charge',
                },
                type: {
                  type: Type.STRING,
                  description: 'charge (adds to total) or discount (subtracts from total)',
                },
                amount: { type: Type.NUMBER, description: 'Positive numeric amount' },
                confidence: { type: Type.STRING, description: 'high, medium, or low' },
                notes: { type: Type.STRING, description: 'Classification rationale or ambiguity description' },
                isInclusive: { type: Type.BOOLEAN, description: 'True if charge is already included in item prices' },
              },
              required: ['name', 'category', 'type', 'amount'],
            },
          },
          subtotal: { type: Type.NUMBER, description: 'Items subtotal before tax and service' },
          tax: { type: Type.NUMBER, description: 'Tax amount (e.g. PB1 10%)' },
          serviceCharge: { type: Type.NUMBER, description: 'Service charge amount' },
          discount: { type: Type.NUMBER, description: 'Total discount amount deducted' },
          additionalFees: { type: Type.NUMBER, description: 'Rounding or takeaway or other fees' },
          grandTotal: { type: Type.NUMBER, description: 'Final payable total' },
          appliedInterpretations: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Interpretations applied from user context or receipt logic',
          },
          unresolvedAmbiguities: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Ambiguities or unclear charges that could not be resolved with high certainty',
          },
          validationWarnings: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Warnings about discrepancies or conflicts with user instructions',
          },
        },
        required: ['items'],
      },
    };

    const extractJson = (text: string): any => {
      try {
        return JSON.parse(text);
      } catch {
        const match = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
        if (match && match[1]) {
          try {
            return JSON.parse(match[1]);
          } catch {}
        }
        const start = text.indexOf('{');
        const end = text.lastIndexOf('}');
        if (start !== -1 && end !== -1 && end > start) {
          try {
            return JSON.parse(text.substring(start, end + 1));
          } catch {}
        }
        const arrStart = text.indexOf('[');
        const arrEnd = text.lastIndexOf(']');
        if (arrStart !== -1 && arrEnd !== -1 && arrEnd > arrStart) {
          try {
            const arr = JSON.parse(text.substring(arrStart, arrEnd + 1));
            if (Array.isArray(arr)) {
              return { items: arr };
            }
          } catch {}
        }
        throw new Error('Could not parse valid JSON from AI response');
      }
    };

    const modelsToTry: Array<{ name: string; timeoutMs: number; thinkingLevel?: ThinkingLevelType }> = [
      { name: 'gemini-4-hydrogen', timeoutMs: 25000, thinkingLevel: ThinkingLevel.LOW },
      { name: 'gemini-3.1-flash-lite', timeoutMs: 20000, thinkingLevel: ThinkingLevel.MINIMAL },
    ];

    let parsedData: any = null;
    let lastError: any = null;
    let isFatalAuthError = false;

    const callWithTimeout = async (promise: Promise<any>, timeoutMs: number = 25000) => {
      let timer: any;
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('AI request timed out')), timeoutMs);
      });
      try {
        const res = await Promise.race([promise, timeoutPromise]);
        return res;
      } finally {
        clearTimeout(timer);
      }
    };

    const isTransientError = (err: any) => {
      const msg = String(err?.message || '').toLowerCase();
      return (
        err?.status === 503 ||
        err?.status === 429 ||
        msg.includes('503') ||
        msg.includes('429') ||
        msg.includes('unavailable') ||
        msg.includes('high demand') ||
        msg.includes('timed out')
      );
    };

    const isAuthOrKeyError = (err: any) => {
      const msg = String(err?.message || '').toUpperCase();
      return (
        err?.status === 401 ||
        err?.status === 403 ||
        msg.includes('API_KEY_INVALID') ||
        msg.includes('PERMISSION_DENIED')
      );
    };

    for (const target of modelsToTry) {
      if (isFatalAuthError) break;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const config: any = { ...schemaConfig };
          if (target.thinkingLevel) {
            config.thinkingConfig = { thinkingLevel: target.thinkingLevel };
          }

          const response: any = await callWithTimeout(
            ai.models.generateContent({
              model: target.name,
              contents: {
                parts: [
                  { inlineData: { mimeType, data: cleanBase64 } },
                  { text: prompt },
                ],
              },
              config,
            }),
            target.timeoutMs
          );

          const raw = response?.text?.trim();
          if (raw) {
            const extracted = extractJson(raw);
            if (extracted && (Array.isArray(extracted.items) || typeof extracted.grandTotal === 'number' || typeof extracted.subtotal === 'number')) {
              parsedData = extracted;
              break;
            }
          }
        } catch (err: any) {
          lastError = err;
          if (isAuthOrKeyError(err)) {
            isFatalAuthError = true;
            console.error(`[AI OCR] Auth/Key error on ${target.name}:`, err?.message || err?.status);
            break;
          }
          if (isTransientError(err) && attempt === 1) {
            await new Promise((r) => setTimeout(r, 800 * attempt));
            continue;
          }
          console.warn(`[AI OCR] ${target.name} attempt ${attempt} failed: ${err?.status || ''} ${err?.message || 'unknown error'}`);
          break;
        }
      }
      if (parsedData) break;
    }

    if (!parsedData && !isFatalAuthError) {
      const flexiblePrompt = `${prompt}\n\nIMPORTANT: Return ONLY a valid JSON object matching this structure: {"merchantName": "string", "date": "YYYY-MM-DD", "currency": "IDR", "items": [{"name": "string", "quantity": 1, "unitPrice": 0, "totalPrice": 0}], "charges": [{"name": "string", "category": "tax|service_charge|discount|additional_fee|rounding|other_charge", "type": "charge|discount", "amount": 0}], "subtotal": 0, "tax": 0, "serviceCharge": 0, "discount": 0, "additionalFees": 0, "grandTotal": 0}. Do not include markdown explanation outside the JSON.`;

      const fallbackModels: Array<{ name: string; timeoutMs: number; thinkingLevel?: ThinkingLevelType }> = [
        { name: 'gemini-4-hydrogen', timeoutMs: 20000, thinkingLevel: ThinkingLevel.LOW },
        { name: 'gemini-3.1-flash-lite', timeoutMs: 20000, thinkingLevel: ThinkingLevel.MINIMAL },
      ];

      for (const target of fallbackModels) {
        try {
          const config: any = { responseMimeType: 'application/json' };
          if (target.thinkingLevel) {
            config.thinkingConfig = { thinkingLevel: target.thinkingLevel };
          }

          const response: any = await callWithTimeout(
            ai.models.generateContent({
              model: target.name,
              contents: {
                parts: [
                  { inlineData: { mimeType, data: cleanBase64 } },
                  { text: flexiblePrompt },
                ],
              },
              config,
            }),
            target.timeoutMs
          );

          const raw = response?.text?.trim();
          if (raw) {
            const data = extractJson(raw);
            if (data && (Array.isArray(data.items) || typeof data.grandTotal === 'number' || typeof data.subtotal === 'number')) {
              parsedData = data;
              break;
            }
          }
        } catch (err: any) {
          lastError = err;
          if (isAuthOrKeyError(err)) {
            isFatalAuthError = true;
            break;
          }
        }
      }
    }

    if (!parsedData) {
      const errMsg = String(lastError?.message || lastError?.status || 'Gemini model unavailable');
      const isTimeout = errMsg.toLowerCase().includes('timed out') || errMsg.toLowerCase().includes('timeout');
      const isQuotaOrDemand =
        errMsg.includes('429') ||
        errMsg.includes('quota') ||
        errMsg.includes('RESOURCE_EXHAUSTED') ||
        errMsg.includes('503') ||
        errMsg.includes('high demand') ||
        errMsg.includes('UNAVAILABLE') ||
        lastError?.status === 503 ||
        lastError?.status === 429;

      let userError = 'Gagal mengekstrak struk belanja. Silakan coba scan ulang atau gunakan input manual.';
      if (isFatalAuthError) {
        userError = 'Kunci API Gemini tidak valid atau tidak memiliki izin. Silakan periksa pengaturan GEMINI_API_KEY di Settings > Secrets.';
      } else if (isQuotaOrDemand) {
        userError = 'Layanan AI Gemini sedang mengalami beban tinggi atau batas kuota sementara. Silakan coba lagi sebentar atau gunakan Input Manual / Tempel Teks.';
      } else if (isTimeout) {
        userError = 'Pemrosesan AI struk melebihi batas waktu tunggu. Silakan coba scan ulang atau gunakan opsi Input Manual / Tempel Teks.';
      } else if (lastError?.message) {
        userError = `Gagal memproses struk (${lastError.message}). Silakan coba scan ulang.`;
      }

      return res.status(isFatalAuthError ? 403 : 200).json({
        success: false,
        error: userError,
      });
    }

    if (!parsedData.items || !Array.isArray(parsedData.items)) {
      parsedData.items = [];
    }
    if (parsedData.items.length === 0 && (parsedData.grandTotal > 0 || parsedData.subtotal > 0)) {
      const totalAmount = parsedData.grandTotal || parsedData.subtotal;
      parsedData.items.push({
        name: 'Total Belanja Struk',
        quantity: 1,
        unitPrice: totalAmount,
        totalPrice: totalAmount,
        confidence: 'medium',
      });
    }
    if (!parsedData.merchantName) parsedData.merchantName = 'Resto / Merchant';
    if (!parsedData.currency) parsedData.currency = 'IDR';
    if (!parsedData.subtotal && parsedData.items.length > 0) {
      parsedData.subtotal = parsedData.items.reduce((acc: number, itm: any) => acc + (itm.totalPrice || 0), 0);
    }

    const VALID_CATEGORIES = new Set(['tax', 'service_charge', 'discount', 'additional_fee', 'rounding', 'other_charge']);
    let normalizedCharges: any[] = [];

    if (Array.isArray(parsedData.charges) && parsedData.charges.length > 0) {
      normalizedCharges = parsedData.charges
        .filter((c: any) => c && typeof c.name === 'string' && (c.name.trim() || c.amount > 0))
        .map((c: any, index: number) => {
          let category = String(c.category || '').toLowerCase().trim();
          if (!VALID_CATEGORIES.has(category)) {
            category = 'other_charge';
          }
          const type = (c.type === 'discount' || category === 'discount') ? 'discount' : 'charge';
          const amount = Math.abs(Number(c.amount) || 0);
          return {
            id: `charge_${Date.now()}_${index}`,
            name: c.name.trim() || 'Biaya Tambahan',
            category,
            type,
            amount,
            confidence: c.confidence === 'high' || c.confidence === 'low' ? c.confidence : 'medium',
            distributionMethod: 'proportional',
            notes: c.notes ? String(c.notes).trim() : undefined,
            isInclusive: Boolean(c.isInclusive),
          };
        });
    } else {
      if (parsedData.tax > 0) {
        normalizedCharges.push({
          id: `charge_${Date.now()}_tax`,
          name: 'Pajak (PB1/PPN)',
          category: 'tax',
          type: 'charge',
          amount: Math.abs(Number(parsedData.tax) || 0),
          confidence: 'high',
          distributionMethod: 'proportional',
        });
      }
      if (parsedData.serviceCharge > 0) {
        normalizedCharges.push({
          id: `charge_${Date.now()}_sc`,
          name: 'Service Charge',
          category: 'service_charge',
          type: 'charge',
          amount: Math.abs(Number(parsedData.serviceCharge) || 0),
          confidence: 'high',
          distributionMethod: 'proportional',
        });
      }
      if (parsedData.discount > 0) {
        normalizedCharges.push({
          id: `charge_${Date.now()}_disc`,
          name: 'Diskon Struk',
          category: 'discount',
          type: 'discount',
          amount: Math.abs(Number(parsedData.discount) || 0),
          confidence: 'high',
          distributionMethod: 'proportional',
        });
      }
      if (parsedData.additionalFees > 0) {
        normalizedCharges.push({
          id: `charge_${Date.now()}_fees`,
          name: 'Biaya Tambahan',
          category: 'additional_fee',
          type: 'charge',
          amount: Math.abs(Number(parsedData.additionalFees) || 0),
          confidence: 'high',
          distributionMethod: 'proportional',
        });
      }
    }

    const instrLower = typeof userInstructions === 'string' ? userInstructions.toLowerCase() : '';
    const isExplicitEqualDiscount = instrLower.includes('diskon bagi rata') || instrLower.includes('diskon rata');
    const isExplicitProportionalDiscount =
      instrLower.includes('diskon bagi adil') ||
      instrLower.includes('diskon proporsional') ||
      instrLower.includes('persenan') ||
      instrLower.includes('persen') ||
      instrLower.includes('porsi');

    if (isExplicitEqualDiscount || isExplicitProportionalDiscount) {
      normalizedCharges.forEach((c) => {
        if (c.type === 'discount' || c.category === 'discount') {
          c.distributionMethod = isExplicitEqualDiscount ? 'equal' : 'proportional';
        }
      });
      if (!Array.isArray(parsedData.appliedInterpretations)) {
        parsedData.appliedInterpretations = [];
      }
      const discNote = isExplicitEqualDiscount
        ? 'Diskon struk diatur dibagi rata sama besar ke semua anggota sesuai instruksi.'
        : 'Diskon struk diatur dibagi secara adil/proporsional sesuai persentase pesanan masing-masing pengguna.';
      if (!parsedData.appliedInterpretations.includes(discNote)) {
        parsedData.appliedInterpretations.push(discNote);
      }
    }

    parsedData.charges = normalizedCharges;

    parsedData.tax = normalizedCharges
      .filter((c) => c.category === 'tax' && !c.isInclusive)
      .reduce((sum, c) => sum + c.amount, 0);
    parsedData.serviceCharge = normalizedCharges
      .filter((c) => c.category === 'service_charge' && c.type === 'charge')
      .reduce((sum, c) => sum + c.amount, 0);
    parsedData.discount = normalizedCharges
      .filter((c) => c.type === 'discount' || c.category === 'discount')
      .reduce((sum, c) => sum + c.amount, 0);
    parsedData.additionalFees = normalizedCharges
      .filter((c) => (c.category === 'additional_fee' || c.category === 'rounding' || c.category === 'other_charge') && c.type === 'charge')
      .reduce((sum, c) => sum + c.amount, 0);

    const nonInclusiveChargesSum = normalizedCharges
      .filter((c) => c.type === 'charge' && !c.isInclusive)
      .reduce((sum, c) => sum + c.amount, 0);
    const discountsSum = normalizedCharges
      .filter((c) => c.type === 'discount')
      .reduce((sum, c) => sum + c.amount, 0);

    parsedData.grandTotal = Math.max(0, (parsedData.subtotal || 0) + nonInclusiveChargesSum - discountsSum);

    return res.json({
      success: true,
      data: parsedData,
    });
  } catch (error: any) {
    console.error('Gemini receipt extraction error:', error);
    return res.status(500).json({
      success: false,
      error: error?.message || 'Gagal memproses struk. Silakan coba kembali.',
    });
  }
});

// JSON 404 guard for unknown /api/* routes before Vite/SPA fallback
app.use('/api', (_req, res) => {
  res.status(404).json({
    success: false,
    error: 'Endpoint API tidak ditemukan.',
  });
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(
      express.static(distPath, {
        maxAge: '1y',
        immutable: true,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('*', (req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`NanSplit server running on http://0.0.0.0:${PORT}`);
  });
}

export { app };
export default app;

if (!isVercelServerless) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
