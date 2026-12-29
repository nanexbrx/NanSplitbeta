import {
  AiProviderId,
  buildDetailedOcrFailureSummary,
  buildOcrRequestSignature,
  ClassifiedReceiptOcrError,
  classifyReceiptOcrError,
  computeReceiptRetryDelayMs,
  normalizeScannedReceiptPayload,
  ReceiptAiModelCandidate,
  ReceiptOcrAttemptDiagnostic,
  ReceiptOcrProgressEvent,
  ReceiptQuotaCoordinator,
  sanitizePublicErrorText,
  selectAvailableReceiptAiModels,
} from './receiptOcrHelper.js';

export interface ConfiguredProviderSummary {
  gemini: boolean;
  openai: boolean;
  anthropic: boolean;
  openrouter: boolean;
  groq: boolean;
  mistral: boolean;
  azure_doc_intel: boolean;
  ocr_space: boolean;
}

export interface ProviderEnvConfig {
  geminiApiKey?: string;
  openaiApiKey?: string;
  openaiModel?: string;
  anthropicApiKey?: string;
  anthropicModel?: string;
  openrouterApiKey?: string;
  openrouterModel?: string;
  groqApiKey?: string;
  groqModel?: string;
  mistralApiKey?: string;
  mistralModel?: string;
  azureEndpoint?: string;
  azureKey?: string;
  ocrSpaceApiKey?: string;
}

export function readProviderEnvConfig(env: NodeJS.ProcessEnv = process.env): ProviderEnvConfig {
  return {
    geminiApiKey: env.GEMINI_API_KEY?.trim() || undefined,
    openaiApiKey: env.OPENAI_API_KEY?.trim() || undefined,
    openaiModel: env.OPENAI_VISION_MODEL?.trim() || 'gpt-4o-mini',
    anthropicApiKey: env.ANTHROPIC_API_KEY?.trim() || undefined,
    anthropicModel: env.ANTHROPIC_VISION_MODEL?.trim() || 'claude-3-5-haiku-latest',
    openrouterApiKey: env.OPENROUTER_API_KEY?.trim() || undefined,
    openrouterModel: env.OPENROUTER_VISION_MODEL?.trim() || 'meta-llama/llama-3.2-11b-vision-instruct:free',
    groqApiKey: env.GROQ_API_KEY?.trim() || undefined,
    groqModel: env.GROQ_VISION_MODEL?.trim() || 'meta-llama/llama-4-scout-17b-16e-instruct',
    mistralApiKey: env.MISTRAL_API_KEY?.trim() || undefined,
    mistralModel: env.MISTRAL_VISION_MODEL?.trim() || 'pixtral-12b-2409',
    azureEndpoint: env.AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT?.trim() || undefined,
    azureKey: env.AZURE_DOCUMENT_INTELLIGENCE_KEY?.trim() || undefined,
    ocrSpaceApiKey: env.OCR_SPACE_API_KEY?.trim() || undefined,
  };
}

export function isValidSafeHttpsEndpoint(rawUrl?: string): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (!host) return false;
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function getConfiguredProvidersMap(cfg: ProviderEnvConfig): ConfiguredProviderSummary {
  return {
    gemini: Boolean(cfg.geminiApiKey),
    openai: Boolean(cfg.openaiApiKey),
    anthropic: Boolean(cfg.anthropicApiKey),
    openrouter: Boolean(cfg.openrouterApiKey),
    groq: Boolean(cfg.groqApiKey),
    mistral: Boolean(cfg.mistralApiKey),
    azure_doc_intel: Boolean(cfg.azureKey && isValidSafeHttpsEndpoint(cfg.azureEndpoint)),
    ocr_space: Boolean(cfg.ocrSpaceApiKey),
  };
}

export function extractReceiptJsonFromText(text: string): any {
  const raw = String(text || '').trim();
  if (!raw) {
    throw new Error('Could not parse valid JSON from empty AI response');
  }
  try {
    return JSON.parse(raw);
  } catch {
    const match = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    if (match && match[1]) {
      try {
        return JSON.parse(match[1]);
      } catch {}
    }
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start !== -1 && end !== -1 && end > start) {
      try {
        return JSON.parse(raw.substring(start, end + 1));
      } catch {}
    }
    const arrStart = raw.indexOf('[');
    const arrEnd = raw.lastIndexOf(']');
    if (arrStart !== -1 && arrEnd !== -1 && arrEnd > arrStart) {
      try {
        const arr = JSON.parse(raw.substring(arrStart, arrEnd + 1));
        if (Array.isArray(arr)) {
          return { items: arr };
        }
      } catch {}
    }
    throw new Error('Could not parse valid JSON from AI response');
  }
}

export function buildReceiptExtractionPrompt(userInstructions: string, includeJsonShape = false): string {
  const safeInstructions = String(userInstructions || '').trim();
  const userInstructionSection = safeInstructions
    ? `
USER CONTEXT: """${safeInstructions}"""
- Apply user context for taxes/inclusive pricing (isInclusive:true), extra fees (additional_fee), or discount sharing rules (record in 'appliedInterpretations').
- If user context conflicts with printed receipt text, do not fabricate data; report conflict in 'validationWarnings'.`
    : '';

  const corePrompt = `You are a receipt OCR parser for NanSplit. Extract merchantName, date, currency, paymentMethod, items, charges, subtotal, and grandTotal defensively.
${userInstructionSection}

RULES:
1. NEVER invent or guess unreadable text/numbers. If blurry/unclear, set item confidence='low', keep unreadable fields null/empty, and list checks in 'fieldsToVerify' (Indonesian).
2. MULTIPLE ITEM DISCOUNTS (e.g. AEON/retail): An item may have multiple discount rows ("Item Promo", "AEON Card Discount", "Member Discount", "Voucher"). Store each row separately in item.discountEntries:[{name, amount, percentage, source:"item_promo|aeon_card|member_card|voucher|merchant_promo|other", ocrStatus:"identified|needs_verification|unclear"}]. Set grossTotalPrice (before item discounts) and totalPrice (net after item discounts). Do NOT duplicate item discounts in receipt-level charges. If ownership/amount is ambiguous, do NOT guess; mark ocrStatus='needs_verification'|'unclear' and explain in 'fieldsToVerify' + 'unresolvedAmbiguities' (Indonesian).
3. RECEIPT-LEVEL CHARGES ('charges'): Extract every bill-wide charge: 'tax' (PB1/PPN/VAT), 'service_charge' (Service/SC), 'discount' (bill-wide promo/voucher, type='discount', positive amount), 'additional_fee' (Packaging/Take Away/Delivery/Platform/Admin), 'rounding', 'other_charge'.
4. INDONESIAN IDR INTEGERS: "." and "," in Indonesian prices are thousand separators ("45.000"->45000, "100.100"->100100, "206.250"->206250). NEVER output decimals like 100.1 for IDR — always output full integers.
5. TOTALS, DATE & PAYMENT: Extract printed 'subtotal' and 'grandTotal' exactly as printed; extract 'paymentMethod' if printed else null; parse purchase 'date' as YYYY-MM-DD (Indonesian DD/MM/YY -> 20YY-MM-DD) or null if absent.
6. CLUTTERED PHOTOS: Read only the receipt. Ignore other objects, screens, menus, posters and handwriting that is not part of it. If several receipts are visible, read ONLY the most complete one, never mix lines or totals between them, and add 'Ada lebih dari satu struk di foto' to 'validationWarnings'. If there is no receipt at all, return empty items and null totals.`;

  if (!includeJsonShape) {
    return corePrompt;
  }

  return `${corePrompt}

Return ONLY valid JSON (no markdown):
{"merchantName":"string","date":"YYYY-MM-DD|null","currency":"IDR","paymentMethod":"string|null","items":[{"name":"string","quantity":1,"unitPrice":0,"grossTotalPrice":0,"totalPrice":0,"discountEntries":[{"name":"string","amount":0,"percentage":null,"source":"item_promo|aeon_card|member_card|voucher|merchant_promo|other","ocrStatus":"identified|needs_verification|unclear"}],"confidence":"high|medium|low"}],"charges":[{"name":"string","category":"tax|service_charge|discount|additional_fee|rounding|other_charge","type":"charge|discount","amount":0,"isInclusive":false}],"subtotal":0,"tax":0,"serviceCharge":0,"discount":0,"additionalFees":0,"grandTotal":0,"fieldsToVerify":[],"appliedInterpretations":[],"unresolvedAmbiguities":[],"validationWarnings":[]}`;
}

function makeHttpError(status: number, message: string, headers?: any): Error {
  return Object.assign(new Error(sanitizePublicErrorText(message)), {
    status,
    statusCode: status,
    headers,
  });
}

async function parseErrorResponseMessage(resp: Response, fallbackPrefix: string): Promise<string> {
  const txt = await resp.text().catch(() => '');
  if (!txt) return `${fallbackPrefix} HTTP ${resp.status}`;
  try {
    const j = JSON.parse(txt);
    const msg =
      j?.error?.message ||
      j?.message ||
      j?.ErrorMessage ||
      (Array.isArray(j?.ErrorMessage) ? j.ErrorMessage.join('; ') : '') ||
      txt;
    return `${fallbackPrefix} HTTP ${resp.status}: ${sanitizePublicErrorText(String(msg)).slice(0, 320)}`;
  } catch {
    return `${fallbackPrefix} HTTP ${resp.status}: ${sanitizePublicErrorText(txt).slice(0, 320)}`;
  }
}

async function withBoundedAbortTimeout<T>(
  timeoutMs: number,
  run: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  let timer: any;
  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        const err = Object.assign(new Error('AI request timed out'), { name: 'AbortError' });
        controller.abort(err);
        reject(err);
      }, timeoutMs);
    });
    return await Promise.race([run(controller.signal), timeoutPromise]);
  } catch (err: any) {
    if (timedOut) {
      throw Object.assign(new Error('AI request timed out'), { name: 'AbortError' });
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function validateExtractedReceiptObject(extracted: any): any {
  if (
    extracted &&
    typeof extracted === 'object' &&
    (Array.isArray(extracted.items) ||
      typeof extracted.grandTotal === 'number' ||
      typeof extracted.subtotal === 'number')
  ) {
    return extracted;
  }
  throw new Error('Could not parse valid JSON receipt structure from AI response');
}

export async function callOpenAiCompatibleVision(params: {
  provider: 'openai' | 'openrouter' | 'groq' | 'mistral';
  endpoint: string;
  apiKey: string;
  model: string;
  mimeType: string;
  cleanBase64: string;
  prompt: string;
  timeoutMs: number;
  fetchFn: typeof fetch;
  extraHeaders?: Record<string, string>;
  supportsJsonMode?: boolean;
}): Promise<any> {
  return withBoundedAbortTimeout(params.timeoutMs, async (signal) => {
    const body: any = {
      model: params.model,
      temperature: 0.1,
      max_tokens: 2500,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: params.prompt },
            {
              type: 'image_url',
              image_url: {
                url: `data:${params.mimeType};base64,${params.cleanBase64}`,
                ...(params.provider === 'openai' ? { detail: 'high' } : {}),
              },
            },
          ],
        },
      ],
    };
    if (params.supportsJsonMode !== false) {
      body.response_format = { type: 'json_object' };
    }

    const resp = await params.fetchFn(params.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
        ...(params.extraHeaders || {}),
      },
      body: JSON.stringify(body),
      signal,
    });

    if (!resp.ok) {
      const msg = await parseErrorResponseMessage(resp, params.provider.toUpperCase());
      throw makeHttpError(resp.status, msg, resp.headers);
    }

    const json: any = await resp.json();
    const content = json?.choices?.[0]?.message?.content;
    const text = Array.isArray(content)
      ? content.map((c: any) => (typeof c?.text === 'string' ? c.text : '')).join('\n')
      : String(content || '');
    return validateExtractedReceiptObject(extractReceiptJsonFromText(text));
  });
}

export async function callAnthropicVision(params: {
  apiKey: string;
  model: string;
  mimeType: string;
  cleanBase64: string;
  prompt: string;
  timeoutMs: number;
  fetchFn: typeof fetch;
}): Promise<any> {
  return withBoundedAbortTimeout(params.timeoutMs, async (signal) => {
    const mediaType =
      params.mimeType === 'image/png' || params.mimeType === 'image/webp' || params.mimeType === 'image/jpeg'
        ? params.mimeType
        : 'image/jpeg';

    const resp = await params.fetchFn('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': params.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: params.model,
        max_tokens: 2500,
        temperature: 0.1,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: mediaType,
                  data: params.cleanBase64,
                },
              },
              {
                type: 'text',
                text: params.prompt,
              },
            ],
          },
        ],
      }),
      signal,
    });

    if (!resp.ok) {
      const msg = await parseErrorResponseMessage(resp, 'ANTHROPIC');
      throw makeHttpError(resp.status, msg, resp.headers);
    }

    const json: any = await resp.json();
    const blocks = Array.isArray(json?.content) ? json.content : [];
    const text = blocks
      .filter((b: any) => b?.type === 'text' && typeof b?.text === 'string')
      .map((b: any) => b.text)
      .join('\n');
    return validateExtractedReceiptObject(extractReceiptJsonFromText(text));
  });
}

function readAzureFieldNumber(field: any): number {
  if (!field || typeof field !== 'object') return 0;
  if (typeof field.valueNumber === 'number' && Number.isFinite(field.valueNumber)) {
    return field.valueNumber;
  }
  if (field.valueCurrency && typeof field.valueCurrency.amount === 'number') {
    return field.valueCurrency.amount;
  }
  return 0;
}

export function normalizeAzureReceiptAnalyzeResult(analyzeResult: any): any {
  const doc = analyzeResult?.documents?.[0];
  if (!doc || !doc.fields) {
    throw new Error('Could not parse valid JSON receipt structure from Azure Document Intelligence');
  }
  const fields = doc.fields;
  const merchantName = String(fields.MerchantName?.valueString || fields.MerchantName?.content || '').trim();
  const txDate = String(fields.TransactionDate?.valueDate || fields.TransactionDate?.content || '').trim();
  const currency =
    String(
      fields.Total?.valueCurrency?.currencyCode ||
        fields.Subtotal?.valueCurrency?.currencyCode ||
        'IDR'
    ).trim() || 'IDR';

  const rawItems: any[] = Array.isArray(fields.Items?.valueArray) ? fields.Items.valueArray : [];
  const items = rawItems
    .map((entry: any) => {
      const obj = entry?.valueObject || {};
      const name = String(obj.Description?.valueString || obj.Description?.content || '').trim();
      const qty = Math.max(1, Number(obj.Quantity?.valueNumber) || 1);
      const totalPrice = Math.max(0, readAzureFieldNumber(obj.TotalPrice));
      const unitPrice = Math.max(0, readAzureFieldNumber(obj.Price)) || (qty > 0 ? Math.round(totalPrice / qty) : 0);
      const confScore = typeof entry?.confidence === 'number' ? entry.confidence : 0.7;
      return {
        name: name || 'Item Struk',
        quantity: qty,
        unitPrice,
        totalPrice: totalPrice || unitPrice * qty,
        confidence: confScore >= 0.85 ? 'high' : confScore >= 0.6 ? 'medium' : 'low',
      };
    })
    .filter((i) => i.name && (i.totalPrice > 0 || i.unitPrice > 0));

  const subtotal = Math.max(0, readAzureFieldNumber(fields.Subtotal));
  const tax = Math.max(0, readAzureFieldNumber(fields.TotalTax));
  const tip = Math.max(0, readAzureFieldNumber(fields.Tip));
  const discount = Math.max(0, readAzureFieldNumber(fields.TotalDiscount));
  const grandTotal = Math.max(0, readAzureFieldNumber(fields.Total));

  return validateExtractedReceiptObject({
    merchantName: merchantName || 'Resto / Merchant',
    date: txDate || undefined,
    currency,
    items,
    subtotal: subtotal || undefined,
    tax: tax || undefined,
    serviceCharge: tip || undefined,
    discount: discount || undefined,
    grandTotal: grandTotal || undefined,
    fieldsToVerify: [
      'Diekstrak lewat layanan Document OCR cadangan — harap periksa nama item, diskon, dan pajak di form review.',
    ],
  });
}

export async function callAzureDocumentIntelligenceReceipt(params: {
  endpoint: string;
  apiKey: string;
  mimeType: string;
  cleanBase64: string;
  timeoutMs: number;
  fetchFn: typeof fetch;
}): Promise<any> {
  if (!isValidSafeHttpsEndpoint(params.endpoint)) {
    throw makeHttpError(400, 'AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT tidak valid (harus HTTPS publik)');
  }
  const baseEndpoint = params.endpoint.replace(/\/+$/, '');
  const submitUrl = `${baseEndpoint}/documentintelligence/documentModels/prebuilt-receipt:analyze?api-version=2024-11-30`;

  return withBoundedAbortTimeout(params.timeoutMs, async (signal) => {
    const submitResp = await params.fetchFn(submitUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Ocp-Apim-Subscription-Key': params.apiKey,
      },
      body: JSON.stringify({
        base64Source: params.cleanBase64,
      }),
      signal,
    });

    if (!submitResp.ok) {
      const msg = await parseErrorResponseMessage(submitResp, 'AZURE_DOC_INTEL');
      throw makeHttpError(submitResp.status, msg, submitResp.headers);
    }

    // Support immediate JSON analyzeResult in tests/proxies OR async 202 operation-location polling
    const immediateBody = await submitResp.text().catch(() => '');
    if (immediateBody) {
      try {
        const parsedImmediate = JSON.parse(immediateBody);
        if (parsedImmediate?.analyzeResult) {
          return normalizeAzureReceiptAnalyzeResult(parsedImmediate.analyzeResult);
        }
      } catch {}
    }

    const opLocation = submitResp.headers.get('operation-location');
    if (!opLocation || !isValidSafeHttpsEndpoint(opLocation)) {
      throw makeHttpError(502, 'AZURE_DOC_INTEL tidak mengembalikan operation-location yang valid');
    }

    for (let poll = 0; poll < 6; poll++) {
      if (signal.aborted) {
        throw Object.assign(new Error('AI request timed out'), { name: 'AbortError' });
      }
      await new Promise((r) => setTimeout(r, 900));
      const pollResp = await params.fetchFn(opLocation, {
        method: 'GET',
        headers: { 'Ocp-Apim-Subscription-Key': params.apiKey },
        signal,
      });
      if (!pollResp.ok) {
        const msg = await parseErrorResponseMessage(pollResp, 'AZURE_DOC_INTEL_POLL');
        throw makeHttpError(pollResp.status, msg, pollResp.headers);
      }
      const pollJson: any = await pollResp.json();
      if (pollJson?.status === 'succeeded' && pollJson?.analyzeResult) {
        return normalizeAzureReceiptAnalyzeResult(pollJson.analyzeResult);
      }
      if (pollJson?.status === 'failed') {
        throw makeHttpError(500, pollJson?.error?.message || 'Azure Document Intelligence gagal membaca struk');
      }
    }

    throw Object.assign(new Error('AI request timed out'), { name: 'AbortError' });
  });
}

export function parseStructuredTextReceiptForDocOcr(parsedText: string): any {
  const lines = String(parsedText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    throw new Error('Could not parse valid JSON receipt structure from Document OCR');
  }

  const items: any[] = [];
  let tax = 0;
  let serviceCharge = 0;
  let discount = 0;
  let printedSubtotal = 0;
  let printedGrandTotal = 0;
  let merchantName = '';

  const parsePriceToken = (raw: string): number => {
    const cleaned = raw.replace(/[^\d.,]/g, '');
    if (!cleaned) return 0;
    const normalized = cleaned.replace(/[.,](\d{3})(?=$|\D)/g, '$1').replace(/,/g, '');
    const num = Number(normalized);
    return Number.isFinite(num) && num >= 100 ? Math.round(num) : 0;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && !/\d{4,}/.test(line) && line.length >= 2 && line.length <= 50) {
      merchantName = line;
      continue;
    }

    const match = line.match(/^(.+?)\s+(?:(\d+)\s*[xX*]\s*)?(?:Rp\.?\s*)?(-?[\d.,]{3,})$/);
    if (!match) continue;
    const label = match[1].trim();
    const qty = Math.max(1, Number(match[2]) || 1);
    const amount = parsePriceToken(match[3]);
    if (amount <= 0) continue;

    const lower = label.toLowerCase();
    if (/^(grand\s*)?total(\s*bayar)?\b/.test(lower)) {
      printedGrandTotal = amount;
    } else if (/^sub\s*-?\s*total\b/.test(lower)) {
      printedSubtotal = amount;
    } else if (/\b(pb1|ppn|tax|pajak|vat)\b/.test(lower)) {
      tax += amount;
    } else if (/\b(service|servis|layanan|sc)\b/.test(lower)) {
      serviceCharge += amount;
    } else if (/\b(disc|diskon|promo|voucher|potongan)\b/.test(lower)) {
      discount += amount;
    } else if (!/\b(tunai|cash|qris|debit|kembali|change|bayar)\b/.test(lower)) {
      items.push({
        name: label,
        quantity: qty,
        unitPrice: qty > 1 ? Math.round(amount / qty) : amount,
        totalPrice: amount,
        confidence: 'medium',
      });
    }
  }

  if (items.length === 0 && printedGrandTotal <= 0 && printedSubtotal <= 0) {
    throw new Error('Could not parse valid JSON receipt structure from Document OCR');
  }

  return validateExtractedReceiptObject({
    merchantName: merchantName || 'Resto / Merchant',
    currency: 'IDR',
    items,
    ...(printedSubtotal > 0 ? { subtotal: printedSubtotal } : {}),
    ...(tax > 0 ? { tax } : {}),
    ...(serviceCharge > 0 ? { serviceCharge } : {}),
    ...(discount > 0 ? { discount } : {}),
    ...(printedGrandTotal > 0 ? { grandTotal: printedGrandTotal } : {}),
    fieldsToVerify: [
      'Dibaca via layanan Document OCR cadangan — periksa kesesuaian nama item, diskon, dan nominal sebelum split.',
    ],
  });
}

export async function callOcrSpaceReceipt(params: {
  apiKey: string;
  mimeType: string;
  cleanBase64: string;
  timeoutMs: number;
  fetchFn: typeof fetch;
}): Promise<any> {
  return withBoundedAbortTimeout(params.timeoutMs, async (signal) => {
    const form = new URLSearchParams();
    form.set('base64Image', `data:${params.mimeType};base64,${params.cleanBase64}`);
    form.set('language', 'eng');
    form.set('isTable', 'true');
    form.set('scale', 'true');
    form.set('OCREngine', '2');

    const resp = await params.fetchFn('https://api.ocr.space/parse/image', {
      method: 'POST',
      headers: {
        apikey: params.apiKey,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      signal,
    });

    if (!resp.ok) {
      const msg = await parseErrorResponseMessage(resp, 'OCR_SPACE');
      throw makeHttpError(resp.status, msg, resp.headers);
    }

    const json: any = await resp.json();
    if (json?.IsErroredOnProcessing) {
      const errText = Array.isArray(json.ErrorMessage) ? json.ErrorMessage.join('; ') : String(json.ErrorMessage || 'OCR.space error');
      throw makeHttpError(502, errText);
    }
    const parsedText = String(json?.ParsedResults?.[0]?.ParsedText || '').trim();
    return parseStructuredTextReceiptForDocOcr(parsedText);
  });
}

export interface GeminiCallArgs {
  model: string;
  timeoutMs: number;
  thinkingLevel?: 'LOW' | 'MINIMAL';
  useSchema: boolean;
  mimeType: string;
  cleanBase64: string;
  prompt: string;
}

export interface ScanReceiptRouterInput {
  cleanBase64: string;
  mimeType: string;
  userInstructions: string;
  bypassCache?: boolean;
  failedProvidersHint?: AiProviderId[];
  envConfig?: ProviderEnvConfig;
  coordinator?: ReceiptQuotaCoordinator;
  onProgress?: (ev: ReceiptOcrProgressEvent) => void;
  totalBudgetMs?: number;
  /** Optional dependency injection for unit/integration simulation tests */
  callGeminiFn?: (args: GeminiCallArgs) => Promise<any>;
  listGeminiModelsFn?: () => Promise<Iterable<string>>;
  fetchFn?: typeof fetch;
  randomFn?: () => number;
}

export interface ScanReceiptRouterOutcome {
  httpStatus: number;
  body: {
    success: boolean;
    cached?: boolean;
    providerUsed?: AiProviderId;
    fallbackLayer?: number;
    model?: string;
    diagnostics?: any;
    data?: any;
    error?: string;
    errorCode?: string;
    upstreamStatus?: number | null;
    retryable?: boolean;
    isDailyQuotaExhausted?: boolean;
    quotaScope?: string;
    quotaMetric?: string | null;
    retryAfterMs?: number | null;
    cooldownRemainingMs?: number;
    attemptedProviders?: AiProviderId[];
    attemptedModels?: string[];
    configuredProviders?: ConfiguredProviderSummary;
    imagePayloadKB?: number;
  };
}

const DEFAULT_ROUTER_COORDINATOR = new ReceiptQuotaCoordinator();

export async function routeReceiptOcrRequest(
  input: ScanReceiptRouterInput
): Promise<ScanReceiptRouterOutcome> {
  const coordinator = input.coordinator ?? DEFAULT_ROUTER_COORDINATOR;
  const envCfg = input.envConfig ?? readProviderEnvConfig();
  const configured = getConfiguredProvidersMap(envCfg);
  const fetchFn = input.fetchFn ?? fetch;
  const safeInstructions = typeof input.userInstructions === 'string' ? input.userInstructions.slice(0, 1200) : '';
  const signature = buildOcrRequestSignature(input.cleanBase64, safeInstructions);
  const imagePayloadKB = Math.max(1, Math.round((input.cleanBase64.length * 0.75) / 1024));

  const anyConfigured = Object.values(configured).some(Boolean);
  if (!anyConfigured) {
    return {
      httpStatus: 500,
      body: {
        success: false,
        errorCode: 'missing_key',
        upstreamStatus: 500,
        retryable: false,
        configuredProviders: configured,
        error:
          'Belum ada API key AI yang dikonfigurasi di server. Periksa Settings > Secrets atau gunakan Input Manual / Tempel Teks.',
      },
    };
  }

  if (!input.bypassCache) {
    const cached = coordinator.getCachedResult(signature);
    if (cached) {
      return {
        httpStatus: 200,
        body: {
          success: true,
          cached: true,
          providerUsed: cached.providerUsed,
          fallbackLayer: cached.fallbackLayer,
          model: cached.model,
          diagnostics: cached.diagnostics,
          data: cached.data,
        },
      };
    }
  }

  const hasLayer3Or4 =
    configured.openai ||
    configured.anthropic ||
    configured.openrouter ||
    configured.groq ||
    configured.mistral ||
    configured.azure_doc_intel ||
    configured.ocr_space;

  const { promise } = coordinator.runSingleFlight(
    signature,
    async (emitProgress) => {
      const startedAt = Date.now();
      const deadlineAt = startedAt + (input.totalBudgetMs ?? 56000);
      const diagnostics: ReceiptOcrAttemptDiagnostic[] = [];
      const attemptedProviders = new Set<AiProviderId>();
      const attemptedModels: string[] = [];

      let parsedData: any = null;
      let usedProvider: AiProviderId | undefined;
      let usedModel = '';
      let fallbackLayer = 1;
      let lastError: any = null;
      let lastClassified: ClassifiedReceiptOcrError = classifyReceiptOcrError(
        new Error('Layanan AI tidak merespons')
      );
      let stopAll = false;

      const failedHintSet = new Set<AiProviderId>(input.failedProvidersHint || []);
      const promptWithSchema = buildReceiptExtractionPrompt(safeInstructions, false);
      const promptJsonText = buildReceiptExtractionPrompt(safeInstructions, true);

      // Helper to order providers: skip open circuits ONLY when alternative providers exist (or auth key is invalid),
      // NEVER let a circuit breaker lock out the sole configured provider during automatic/manual retries!
      const shouldSkipByCircuit = (provider: AiProviderId): boolean => {
        if (coordinator.isProviderCircuitOpen(provider)) {
          const st = coordinator.getProviderCircuitState(provider);
          if (provider === 'gemini' && !hasLayer3Or4 && st?.tripReason !== 'auth_invalid_key') {
            return false;
          }
          diagnostics.push({
            provider,
            model: provider,
            upstreamStatus: st?.lastErrorStatus,
            code: st?.lastErrorCode || 'overloaded',
            elapsedMs: 0,
            skippedByCircuitBreaker: true,
            retryAfterMs: st ? Math.max(0, st.openUntil - Date.now()) : undefined,
          });
          return true;
        }
        return false;
      };

      // =========================================================================
      // LAYER 1 & LAYER 2 — Gemini Primary & Gemini Alternative Vision Models
      // =========================================================================
      const tryGeminiLayers = async (): Promise<void> => {
        if (!configured.gemini || envCfg.geminiApiKey === undefined) return;
        if (shouldSkipByCircuit('gemini')) return;

        let callGemini = input.callGeminiFn;
        let listedSet = coordinator.getCachedListedModels();

        if (!callGemini) {
          const { GoogleGenAI, Type, ThinkingLevel } = await import('@google/genai');
          const ai = new GoogleGenAI({
            apiKey: envCfg.geminiApiKey,
            httpOptions: {
              headers: {
                'User-Agent': 'aistudio-build',
              },
            },
          });

          if (!listedSet) {
            try {
              const listCtrl = new AbortController();
              const listTimer = setTimeout(() => listCtrl.abort(), 3200);
              try {
                if (input.listGeminiModelsFn) {
                  const customIds = await input.listGeminiModelsFn();
                  coordinator.setCachedListedModels(customIds);
                  listedSet = coordinator.getCachedListedModels();
                } else {
                  const pager = await ai.models.list({ config: { pageSize: 100 } });
                  const ids: string[] = [];
                  for await (const m of pager) {
                    if (listCtrl.signal.aborted) break;
                    const name = String(m.name || '').replace(/^models\//, '');
                    const actions = Array.isArray(m.supportedActions) ? m.supportedActions : [];
                    if (actions.includes('generateContent') && name) {
                      ids.push(name);
                    }
                  }
                  if (ids.length > 0) {
                    coordinator.setCachedListedModels(ids);
                    listedSet = coordinator.getCachedListedModels();
                  }
                }
              } finally {
                clearTimeout(listTimer);
              }
            } catch {
              // Proceed with default curated chain if listing times out
            }
          }

          const schemaConfig = {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                merchantName: { type: Type.STRING, description: 'Store or restaurant name' },
                date: { type: Type.STRING, description: 'YYYY-MM-DD or null' },
                currency: { type: Type.STRING, description: 'Currency code' },
                paymentMethod: { type: Type.STRING, description: 'Payment method or null' },
                items: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      name: { type: Type.STRING },
                      quantity: { type: Type.NUMBER },
                      unitPrice: { type: Type.NUMBER },
                      grossTotalPrice: { type: Type.NUMBER },
                      totalPrice: { type: Type.NUMBER },
                      discountEntries: {
                        type: Type.ARRAY,
                        items: {
                          type: Type.OBJECT,
                          properties: {
                            name: { type: Type.STRING },
                            amount: { type: Type.NUMBER },
                            percentage: { type: Type.NUMBER },
                            source: { type: Type.STRING },
                            ocrStatus: { type: Type.STRING },
                          },
                          required: ['name', 'amount', 'ocrStatus'],
                        },
                      },
                      confidence: { type: Type.STRING },
                    },
                    required: ['name', 'quantity', 'totalPrice'],
                  },
                },
                charges: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      name: { type: Type.STRING },
                      category: { type: Type.STRING },
                      type: { type: Type.STRING },
                      amount: { type: Type.NUMBER },
                      confidence: { type: Type.STRING },
                      notes: { type: Type.STRING },
                      isInclusive: { type: Type.BOOLEAN },
                    },
                    required: ['name', 'category', 'type', 'amount'],
                  },
                },
                subtotal: { type: Type.NUMBER },
                tax: { type: Type.NUMBER },
                serviceCharge: { type: Type.NUMBER },
                discount: { type: Type.NUMBER },
                additionalFees: { type: Type.NUMBER },
                grandTotal: { type: Type.NUMBER },
                fieldsToVerify: { type: Type.ARRAY, items: { type: Type.STRING } },
                appliedInterpretations: { type: Type.ARRAY, items: { type: Type.STRING } },
                unresolvedAmbiguities: { type: Type.ARRAY, items: { type: Type.STRING } },
                validationWarnings: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
              required: ['items'],
            },
          };

          callGemini = async (args: GeminiCallArgs) => {
            return withBoundedAbortTimeout(args.timeoutMs, async (signal) => {
              const baseConfig: any = args.useSchema
                ? { ...schemaConfig }
                : { responseMimeType: 'application/json' };
              if (args.thinkingLevel === 'LOW') {
                baseConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
              } else if (args.thinkingLevel === 'MINIMAL') {
                baseConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
              }
              baseConfig.abortSignal = signal;

              const response: any = await ai.models.generateContent({
                model: args.model,
                contents: {
                  parts: [
                    { inlineData: { mimeType: args.mimeType, data: args.cleanBase64 } },
                    { text: args.prompt },
                  ],
                },
                config: baseConfig,
              });

              const raw = response?.text?.trim();
              return validateExtractedReceiptObject(extractReceiptJsonFromText(raw));
            });
          };
        } else if (!listedSet && input.listGeminiModelsFn) {
          try {
            const customIds = await input.listGeminiModelsFn();
            coordinator.setCachedListedModels(customIds);
            listedSet = coordinator.getCachedListedModels();
          } catch {}
        }

        const modelsToTry: ReceiptAiModelCandidate[] = selectAvailableReceiptAiModels(listedSet);
        attemptedProviders.add('gemini');
        let sawSchemaOrParseFailure = false;
        let consecutiveGeminiOutageFailures = 0;
        const maxGeminiOutageFailuresBeforeSwitch = hasLayer3Or4 ? 4 : modelsToTry.length + 1;
        let stopGemini = false;
        let emittedAlternativeModel = false;

        for (const target of modelsToTry) {
          if (stopAll || stopGemini || parsedData) break;
          const remainingBudget = deadlineAt - Date.now();
          // Reserve ~14s for Layer 3/4 when external fallback providers exist
          if (hasLayer3Or4 && target.tier === 'alternative' && remainingBudget < 15000) {
            break;
          }
          if (remainingBudget < 3500) {
            stopAll = true;
            break;
          }

          const cooldown = coordinator.getActiveCooldown(target.name);
          if (cooldown) {
            diagnostics.push({
              provider: 'gemini',
              layer: target.tier === 'primary' ? 1 : 2,
              model: target.name,
              upstreamStatus: cooldown.upstreamStatus,
              code: cooldown.code,
              elapsedMs: 0,
              skippedByCooldown: true,
              quotaMetric: cooldown.quotaMetric,
              retryAfterMs: Math.max(0, cooldown.until - Date.now()),
            });
            lastClassified = classifyReceiptOcrError({
              status: cooldown.upstreamStatus || 429,
              message: cooldown.isDaily
                ? `Quota exceeded for metric: ${cooldown.quotaMetric || 'requests'}, limit: 0`
                : `Rate limit active, retry in ${Math.max(1, Math.ceil((cooldown.until - Date.now()) / 1000))}s`,
            });
            continue;
          }

          attemptedModels.push(target.name);

          if (target.tier === 'primary') {
            emitProgress({
              phase: 'primary',
              provider: 'gemini',
              layer: 1,
              model: target.name,
              attempt: 1,
              message: 'Membaca struk dengan Gemini...',
            });
          } else if (!emittedAlternativeModel) {
            emittedAlternativeModel = true;
            emitProgress({
              phase: 'alternative_model',
              provider: 'gemini',
              layer: 2,
              model: target.name,
              attempt: 1,
              message: 'Model utama sedang sibuk, mencoba model alternatif...',
            });
          } else {
            emitProgress({
              phase: 'alternative_model',
              provider: 'gemini',
              layer: 2,
              model: target.name,
              attempt: 1,
              message: 'Model utama sedang sibuk, mencoba model alternatif...',
            });
          }

          for (let attempt = 1; attempt <= target.maxAttempts; attempt++) {
            const remMs = deadlineAt - Date.now();
            if (remMs < 3500) {
              stopAll = true;
              break;
            }
            if (target.tier === 'primary' && attempt > 1) {
              emitProgress({
                phase: 'retrying_primary',
                provider: 'gemini',
                layer: 1,
                model: target.name,
                attempt,
                message: 'Model utama sedang sibuk, mencoba ulang sebentar...',
              });
            }

            const attemptStart = Date.now();
            try {
              const effectiveTimeout = Math.min(target.timeoutMs, Math.max(3000, remMs - (hasLayer3Or4 ? 8000 : 1000)));
              const candidateResult = await callGemini({
                model: target.name,
                timeoutMs: Math.max(3000, effectiveTimeout),
                thinkingLevel: target.thinkingLevel,
                useSchema: target.useSchema,
                mimeType: input.mimeType,
                cleanBase64: input.cleanBase64,
                prompt: target.useSchema ? promptWithSchema : promptJsonText,
              });
              parsedData = candidateResult;
              usedProvider = 'gemini';
              usedModel = target.name;
              fallbackLayer = target.tier === 'primary' ? 1 : 2;
              coordinator.clearModelCooldown(target.name);
              coordinator.recordProviderSuccess('gemini');
              diagnostics.push({
                provider: 'gemini',
                layer: fallbackLayer,
                model: target.name,
                upstreamStatus: 200,
                code: 'ok',
                elapsedMs: Date.now() - attemptStart,
              });
              break;
            } catch (err: any) {
              lastError = err;
              const classified = classifyReceiptOcrError(err);
              lastClassified = classified;
              const elapsedMs = Date.now() - attemptStart;
              const rawDetail = sanitizePublicErrorText(String(err?.message || '')).replace(/\s+/g, ' ').slice(0, 180);
              diagnostics.push({
                provider: 'gemini',
                layer: target.tier === 'primary' ? 1 : 2,
                model: target.name,
                upstreamStatus: classified.upstreamStatus,
                code: classified.code,
                elapsedMs,
                quotaMetric: classified.quotaMetric,
                retryAfterMs: classified.retryAfterMs,
                ...(rawDetail ? { detail: rawDetail } : {}),
              });
              console.warn(
                `[AI OCR][gemini] ${target.name} attempt=${attempt} code=${classified.code} status=${classified.upstreamStatus || '-'} payloadKB=${imagePayloadKB} elapsed=${elapsedMs}ms`
              );

              coordinator.recordModelFailure(target.name, classified);

              if (classified.code === 'auth') {
                coordinator.recordProviderFailure('gemini', classified, { tripThreshold: 1 });
                stopGemini = true;
                if (!hasLayer3Or4) stopAll = true;
                break;
              }
              if (classified.code === 'invalid_request') {
                stopAll = true;
                break;
              }
              if (classified.code === 'network_error') {
                coordinator.recordProviderFailure('gemini', classified, { tripThreshold: 1 });
                stopGemini = true;
                break;
              }
              if (classified.code === 'invalid_json') {
                sawSchemaOrParseFailure = true;
                break;
              }

              if (
                classified.code === 'overloaded' ||
                classified.code === 'server_error' ||
                classified.code === 'timeout' ||
                classified.code === 'quota_exhausted'
              ) {
                consecutiveGeminiOutageFailures += 1;
              }

              if (consecutiveGeminiOutageFailures >= maxGeminiOutageFailuresBeforeSwitch && hasLayer3Or4) {
                coordinator.recordProviderFailure('gemini', classified, {
                  tripThreshold: 1,
                  forceOpenMs: 45_000,
                  tripReason: 'gemini_multi_model_outage',
                });
                stopGemini = true;
                break;
              }

              if (classified.code === 'quota_exhausted' || classified.code === 'model_unavailable') {
                break;
              }

              if (attempt < target.maxAttempts && classified.retryable) {
                const remAfter = deadlineAt - Date.now();
                const delay = computeReceiptRetryDelayMs(
                  attempt,
                  classified.retryAfterMs,
                  remAfter,
                  input.randomFn
                );
                if (remAfter > 8000 && (!classified.retryAfterMs || classified.retryAfterMs <= 6000)) {
                  await new Promise((r) => setTimeout(r, delay));
                  continue;
                }
              }
              break;
            }
          }
        }

        // One no-schema fallback attempt inside Gemini if only schema/JSON formatting failed
        if (!parsedData && !stopAll && !stopGemini && sawSchemaOrParseFailure) {
          const remainingMs = deadlineAt - Date.now();
          const alt = modelsToTry.find(
            (m) => m.tier === 'alternative' && !coordinator.getActiveCooldown(m.name)
          );
          if (remainingMs >= 5000 && alt) {
            emitProgress({
              phase: 'alternative_model',
              provider: 'gemini',
              layer: 2,
              model: alt.name,
              attempt: 1,
              message: 'Model utama sedang sibuk, mencoba model alternatif...',
            });
            const attemptStart = Date.now();
            try {
              parsedData = await callGemini({
                model: alt.name,
                timeoutMs: Math.min(11000, remainingMs - 1000),
                thinkingLevel: alt.thinkingLevel,
                useSchema: false,
                mimeType: input.mimeType,
                cleanBase64: input.cleanBase64,
                prompt: promptJsonText,
              });
              usedProvider = 'gemini';
              usedModel = alt.name;
              fallbackLayer = 2;
              coordinator.recordProviderSuccess('gemini');
              diagnostics.push({
                provider: 'gemini',
                layer: 2,
                model: `${alt.name}(no-schema)`,
                upstreamStatus: 200,
                code: 'ok',
                elapsedMs: Date.now() - attemptStart,
              });
            } catch (err: any) {
              lastError = err;
              lastClassified = classifyReceiptOcrError(err);
              const rawDetail = sanitizePublicErrorText(String(err?.message || '')).replace(/\s+/g, ' ').slice(0, 180);
              diagnostics.push({
                provider: 'gemini',
                layer: 2,
                model: `${alt.name}(no-schema)`,
                upstreamStatus: lastClassified.upstreamStatus,
                code: lastClassified.code,
                elapsedMs: Date.now() - attemptStart,
                ...(rawDetail ? { detail: rawDetail } : {}),
              });
            }
          }
        }

        // End-of-chain re-probe of Layer 1 primary if it failed ONLY from a transient 503/timeout spike
        // and alternative models burned enough time for the spike to clear
        if (!parsedData && !stopAll && !stopGemini && !hasLayer3Or4) {
          const primaryTarget = modelsToTry.find((m) => m.tier === 'primary');
          const primaryLastAttempt = primaryTarget
            ? [...diagnostics].reverse().find((d) => d.model === primaryTarget.name && !d.skippedByCooldown)
            : undefined;
          const hadOtherModelsAfterPrimary = Boolean(
            primaryTarget &&
              diagnostics.some((d) => d.model !== primaryTarget.name)
          );
          const primaryTransientlyFailed =
            primaryLastAttempt &&
            (primaryLastAttempt.code === 'overloaded' ||
              primaryLastAttempt.code === 'server_error' ||
              primaryLastAttempt.code === 'timeout');
          const remainingMs = deadlineAt - Date.now();

          if (
            primaryTarget &&
            primaryTransientlyFailed &&
            hadOtherModelsAfterPrimary &&
            !coordinator.getActiveCooldown(primaryTarget.name) &&
            remainingMs >= 9000
          ) {
            for (let reProbe = 1; reProbe <= 2 && !parsedData; reProbe++) {
              const remBefore = deadlineAt - Date.now();
              if (remBefore < 9000) break;
              if (remBefore >= 14000) {
                await new Promise((r) => setTimeout(r, reProbe === 1 ? 1200 : 1800));
              }
              const remFinal = deadlineAt - Date.now();
              if (remFinal < 7500) break;
              emitProgress({
                phase: 'retrying_primary',
                provider: 'gemini',
                layer: 1,
                model: primaryTarget.name,
                attempt: 2 + reProbe,
                message: 'Mencoba ulang model utama setelah model alternatif sibuk...',
              });
              const attemptStart = Date.now();
              try {
                parsedData = await callGemini({
                  model: primaryTarget.name,
                  timeoutMs: Math.min(14000, remFinal - 800),
                  thinkingLevel: primaryTarget.thinkingLevel,
                  useSchema: primaryTarget.useSchema,
                  mimeType: input.mimeType,
                  cleanBase64: input.cleanBase64,
                  prompt: primaryTarget.useSchema ? promptWithSchema : promptJsonText,
                });
                usedProvider = 'gemini';
                usedModel = primaryTarget.name;
                fallbackLayer = 1;
                coordinator.clearModelCooldown(primaryTarget.name);
                coordinator.recordProviderSuccess('gemini');
                diagnostics.push({
                  provider: 'gemini',
                  layer: 1,
                  model: primaryTarget.name,
                  upstreamStatus: 200,
                  code: 'ok',
                  elapsedMs: Date.now() - attemptStart,
                });
                break;
              } catch (err: any) {
                lastError = err;
                lastClassified = classifyReceiptOcrError(err);
                const rawDetail = sanitizePublicErrorText(String(err?.message || '')).replace(/\s+/g, ' ').slice(0, 180);
                diagnostics.push({
                  provider: 'gemini',
                  layer: 1,
                  model: primaryTarget.name,
                  upstreamStatus: lastClassified.upstreamStatus,
                  code: lastClassified.code,
                  elapsedMs: Date.now() - attemptStart,
                  quotaMetric: lastClassified.quotaMetric,
                  retryAfterMs: lastClassified.retryAfterMs,
                  ...(rawDetail ? { detail: rawDetail } : {}),
                });
                if (!lastClassified.retryable || lastClassified.code === 'quota_exhausted') {
                  break;
                }
              }
            }
          }
        }
      };

      // =========================================================================
      // LAYER 3 — Alternative AI Vision Providers (Env-Gated Only)
      // =========================================================================
      interface ExternalAdapterSpec {
        provider: AiProviderId;
        layer: 3 | 4;
        modelLabel: string;
        enabled: boolean;
        timeoutMs: number;
        execute: (timeoutMs: number) => Promise<any>;
      }

      const allExternalSpecs: ExternalAdapterSpec[] = [
        {
          provider: 'openai',
          layer: 3,
          modelLabel: envCfg.openaiModel || 'gpt-4o-mini',
          enabled: configured.openai,
          timeoutMs: 14000,
          execute: (timeoutMs) =>
            callOpenAiCompatibleVision({
              provider: 'openai',
              endpoint: 'https://api.openai.com/v1/chat/completions',
              apiKey: envCfg.openaiApiKey!,
              model: envCfg.openaiModel || 'gpt-4o-mini',
              mimeType: input.mimeType,
              cleanBase64: input.cleanBase64,
              prompt: promptJsonText,
              timeoutMs,
              fetchFn,
              supportsJsonMode: true,
            }),
        },
        {
          provider: 'anthropic',
          layer: 3,
          modelLabel: envCfg.anthropicModel || 'claude-3-5-haiku-latest',
          enabled: configured.anthropic,
          timeoutMs: 14000,
          execute: (timeoutMs) =>
            callAnthropicVision({
              apiKey: envCfg.anthropicApiKey!,
              model: envCfg.anthropicModel || 'claude-3-5-haiku-latest',
              mimeType: input.mimeType,
              cleanBase64: input.cleanBase64,
              prompt: promptJsonText,
              timeoutMs,
              fetchFn,
            }),
        },
        {
          provider: 'openrouter',
          layer: 3,
          modelLabel: envCfg.openrouterModel || 'meta-llama/llama-3.2-11b-vision-instruct:free',
          enabled: configured.openrouter,
          timeoutMs: 13000,
          execute: (timeoutMs) =>
            callOpenAiCompatibleVision({
              provider: 'openrouter',
              endpoint: 'https://openrouter.ai/api/v1/chat/completions',
              apiKey: envCfg.openrouterApiKey!,
              model: envCfg.openrouterModel || 'meta-llama/llama-3.2-11b-vision-instruct:free',
              mimeType: input.mimeType,
              cleanBase64: input.cleanBase64,
              prompt: promptJsonText,
              timeoutMs,
              fetchFn,
              extraHeaders: {
                'HTTP-Referer': 'https://nansplitbeta.vercel.app',
                'X-Title': 'NanSplit Receipt OCR',
              },
              supportsJsonMode: false,
            }),
        },
        {
          provider: 'groq',
          layer: 3,
          modelLabel: envCfg.groqModel || 'meta-llama/llama-4-scout-17b-16e-instruct',
          enabled: configured.groq,
          timeoutMs: 12000,
          execute: (timeoutMs) =>
            callOpenAiCompatibleVision({
              provider: 'groq',
              endpoint: 'https://api.groq.com/openai/v1/chat/completions',
              apiKey: envCfg.groqApiKey!,
              model: envCfg.groqModel || 'meta-llama/llama-4-scout-17b-16e-instruct',
              mimeType: input.mimeType,
              cleanBase64: input.cleanBase64,
              prompt: promptJsonText,
              timeoutMs,
              fetchFn,
              supportsJsonMode: true,
            }),
        },
        {
          provider: 'mistral',
          layer: 3,
          modelLabel: envCfg.mistralModel || 'pixtral-12b-2409',
          enabled: configured.mistral,
          timeoutMs: 12000,
          execute: (timeoutMs) =>
            callOpenAiCompatibleVision({
              provider: 'mistral',
              endpoint: 'https://api.mistral.ai/v1/chat/completions',
              apiKey: envCfg.mistralApiKey!,
              model: envCfg.mistralModel || 'pixtral-12b-2409',
              mimeType: input.mimeType,
              cleanBase64: input.cleanBase64,
              prompt: promptJsonText,
              timeoutMs,
              fetchFn,
              supportsJsonMode: true,
            }),
        },
        // LAYER 4 — Document Intelligence / Receipt OCR (Env-Gated Only)
        {
          provider: 'azure_doc_intel',
          layer: 4,
          modelLabel: 'azure-prebuilt-receipt',
          enabled: configured.azure_doc_intel,
          timeoutMs: 12000,
          execute: (timeoutMs) =>
            callAzureDocumentIntelligenceReceipt({
              endpoint: envCfg.azureEndpoint!,
              apiKey: envCfg.azureKey!,
              mimeType: input.mimeType,
              cleanBase64: input.cleanBase64,
              timeoutMs,
              fetchFn,
            }),
        },
        {
          provider: 'ocr_space',
          layer: 4,
          modelLabel: 'ocr-space-engine2-table',
          enabled: configured.ocr_space,
          timeoutMs: 10000,
          execute: (timeoutMs) =>
            callOcrSpaceReceipt({
              apiKey: envCfg.ocrSpaceApiKey!,
              mimeType: input.mimeType,
              cleanBase64: input.cleanBase64,
              timeoutMs,
              fetchFn,
            }),
        },
      ];
      const layer3And4Specs: ExternalAdapterSpec[] = allExternalSpecs.filter((spec) => spec.enabled);

      // Prioritize healthy/unfailed Layer 3/4 providers if user retried after a partial failure
      const orderedExternalSpecs = [...layer3And4Specs].sort((a, b) => {
        if (a.layer !== b.layer) return a.layer - b.layer;
        const aHintedFailed = failedHintSet.has(a.provider) ? 1 : 0;
        const bHintedFailed = failedHintSet.has(b.provider) ? 1 : 0;
        return aHintedFailed - bHintedFailed;
      });

      const runExternalSpec = async (spec: ExternalAdapterSpec) => {
        if (parsedData || stopAll) return;
        const remainingMs = deadlineAt - Date.now();
        if (remainingMs < 2500) {
          stopAll = true;
          return;
        }
        if (shouldSkipByCircuit(spec.provider)) return;

        attemptedProviders.add(spec.provider);
        attemptedModels.push(`${spec.provider}:${spec.modelLabel}`);

        emitProgress({
          phase: spec.layer === 3 ? 'alternative_provider' : 'document_ocr',
          provider: spec.provider,
          layer: spec.layer,
          model: spec.modelLabel,
          attempt: 1,
          message:
            spec.layer === 3
              ? 'Mengalihkan ke AI provider alternatif...'
              : 'Mengalihkan ke layanan pembacaan dokumen...',
        });

        const attemptStart = Date.now();
        try {
          const effectiveTimeout = Math.min(spec.timeoutMs, Math.max(2500, remainingMs - 500));
          parsedData = await spec.execute(effectiveTimeout);
          usedProvider = spec.provider;
          usedModel = spec.modelLabel;
          fallbackLayer = spec.layer;
          coordinator.recordProviderSuccess(spec.provider);
          diagnostics.push({
            provider: spec.provider,
            layer: spec.layer,
            model: spec.modelLabel,
            upstreamStatus: 200,
            code: 'ok',
            elapsedMs: Date.now() - attemptStart,
          });
        } catch (err: any) {
          lastError = err;
          const classified = classifyReceiptOcrError(err);
          lastClassified = classified;
          const elapsedMs = Date.now() - attemptStart;
          const rawDetail = sanitizePublicErrorText(String(err?.message || '')).replace(/\s+/g, ' ').slice(0, 180);
          diagnostics.push({
            provider: spec.provider,
            layer: spec.layer,
            model: spec.modelLabel,
            upstreamStatus: classified.upstreamStatus,
            code: classified.code,
            elapsedMs,
            quotaMetric: classified.quotaMetric,
            retryAfterMs: classified.retryAfterMs,
            ...(rawDetail ? { detail: rawDetail } : {}),
          });
          console.warn(
            `[AI OCR][${spec.provider}] ${spec.modelLabel} code=${classified.code} status=${classified.upstreamStatus || '-'} payloadKB=${imagePayloadKB} elapsed=${elapsedMs}ms`
          );
          coordinator.recordProviderFailure(spec.provider, classified, {
            tripThreshold: classified.code === 'auth' || classified.code === 'quota_exhausted' || classified.code === 'network_error' ? 1 : 2,
          });
          if (classified.code === 'invalid_request') {
            stopAll = true;
          }
        }
      };

      // Execution order: If gemini wasn't hinted as failed or Layer 3 isn't hinted preferred, try Gemini first; otherwise try healthy Layer 3 before re-probing failed Gemini
      const shouldProbeHealthyLayer3BeforeGemini =
        failedHintSet.has('gemini') &&
        orderedExternalSpecs.some((s) => s.layer === 3 && !failedHintSet.has(s.provider));

      if (shouldProbeHealthyLayer3BeforeGemini) {
        for (const spec of orderedExternalSpecs.filter((s) => s.layer === 3 && !failedHintSet.has(s.provider))) {
          if (parsedData || stopAll) break;
          await runExternalSpec(spec);
        }
        if (!parsedData && !stopAll) {
          await tryGeminiLayers();
        }
        for (const spec of orderedExternalSpecs.filter((s) => !(s.layer === 3 && !failedHintSet.has(s.provider)))) {
          if (parsedData || stopAll) break;
          await runExternalSpec(spec);
        }
      } else {
        await tryGeminiLayers();
        for (const spec of orderedExternalSpecs) {
          if (parsedData || stopAll) break;
          await runExternalSpec(spec);
        }
      }

      if (!parsedData) {
        const finalClassified = lastError ? classifyReceiptOcrError(lastError) : lastClassified;
        const allFailedByAuth =
          diagnostics.length > 0 && diagnostics.every((d) => d.code === 'auth');
        const allFailedByQuota =
          diagnostics.length > 0 && diagnostics.every((d) => d.code === 'quota_exhausted');
        const anyRetryableAttempt =
          diagnostics.some((d) =>
            d.code === 'overloaded' ||
            d.code === 'server_error' ||
            d.code === 'rate_limited' ||
            d.code === 'timeout' ||
            d.code === 'network_error' ||
            d.code === 'invalid_json'
          ) || finalClassified.retryable;

        const minCooldownRem = diagnostics.reduce((minRem, d) => {
          if (!d.retryAfterMs) return minRem;
          return minRem === -1 ? d.retryAfterMs : Math.min(minRem, d.retryAfterMs);
        }, -1);

        const failureSummary = buildDetailedOcrFailureSummary(diagnostics, finalClassified);

        const httpStatus = allFailedByAuth
          ? 500
          : failureSummary.errorCode === 'invalid_request'
            ? 400
            : allFailedByQuota || failureSummary.errorCode === 'rate_limited'
              ? 429
              : 200;

        return {
          httpStatus,
          body: {
            success: false,
            error: failureSummary.errorMessage,
            errorCode: failureSummary.errorCode,
            upstreamStatus: failureSummary.upstreamStatus,
            retryable: !allFailedByAuth && !allFailedByQuota && failureSummary.errorCode !== 'invalid_request' && anyRetryableAttempt,
            isDailyQuotaExhausted: allFailedByQuota,
            quotaScope: finalClassified.quotaScope,
            quotaMetric: finalClassified.quotaMetric ?? null,
            retryAfterMs: finalClassified.retryAfterMs ?? null,
            cooldownRemainingMs: minCooldownRem > 0 ? minCooldownRem : 0,
            attemptedProviders: Array.from(attemptedProviders),
            attemptedModels,
            configuredProviders: configured,
            imagePayloadKB,
            diagnostics,
          },
        };
      }

      emitProgress({
        phase: 'validating',
        provider: usedProvider,
        layer: fallbackLayer,
        model: usedModel || 'ai-ocr',
        attempt: 1,
        message: 'Memvalidasi hasil pembacaan...',
      });

      const normalized = normalizeScannedReceiptPayload(parsedData, safeInstructions);
      const finalProvider: AiProviderId = usedProvider || 'gemini';
      const finalModel = usedModel || 'gemini-3.5-flash-lite';

      const successDiagnostics = {
        providerUsed: finalProvider,
        fallbackLayer,
        model: finalModel,
        imagePayloadKB,
        elapsedMs: Date.now() - startedAt,
        attemptedProviders: Array.from(attemptedProviders),
        attempts: diagnostics,
      };

      coordinator.setCachedResult(signature, {
        providerUsed: finalProvider,
        fallbackLayer,
        model: finalModel,
        diagnostics: successDiagnostics,
        data: normalized,
      });

      return {
        httpStatus: 200,
        body: {
          success: true,
          providerUsed: finalProvider,
          fallbackLayer,
          model: finalModel,
          diagnostics: successDiagnostics,
          data: normalized,
        },
      };
    },
    input.onProgress
  );

  return promise;
}
