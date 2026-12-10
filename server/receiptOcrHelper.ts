import { createHash } from 'node:crypto';
import { parseIndonesianDateTime } from './paymentHubHelpers.js';

export type ReceiptOcrErrorCode =
  | 'missing_key'
  | 'auth'
  | 'invalid_request'
  | 'quota_exhausted'
  | 'rate_limited'
  | 'overloaded'
  | 'server_error'
  | 'timeout'
  | 'network_error'
  | 'model_unavailable'
  | 'invalid_json'
  | 'unknown';

export interface ClassifiedReceiptOcrError {
  code: ReceiptOcrErrorCode;
  upstreamStatus?: number;
  retryable: boolean;
  isDailyQuotaExhausted: boolean;
  quotaScope: 'none' | 'per_minute' | 'daily_or_project';
  retryAfterMs?: number;
  quotaMetric?: string;
  quotaModel?: string;
  quotaLimitValue?: number;
  userMessage: string;
}

export interface ReceiptOcrAttemptDiagnostic {
  model: string;
  upstreamStatus?: number;
  code: ReceiptOcrErrorCode;
  elapsedMs: number;
  skippedByCooldown?: boolean;
  quotaMetric?: string;
  retryAfterMs?: number;
}

function sanitizePublicErrorText(text: string): string {
  return String(text || '')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[redacted-key]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]');
}

export function extractRetryAfterMsFromError(err: any): number | undefined {
  try {
    const headerVal =
      typeof err?.headers?.get === 'function'
        ? err.headers.get('retry-after')
        : err?.headers?.['retry-after'] ?? err?.response?.headers?.['retry-after'];
    if (headerVal) {
      const sec = Number(String(headerVal).trim());
      if (Number.isFinite(sec) && sec > 0) {
        return Math.min(30000, Math.round(sec * 1000));
      }
      const dateMs = Date.parse(String(headerVal));
      if (Number.isFinite(dateMs) && dateMs > Date.now()) {
        return Math.min(30000, dateMs - Date.now());
      }
    }
    const msg = String(err?.message || '');
    const secMatch = msg.match(/retry(?:\s+in|\s+after)?\s+(\d+(?:\.\d+)?)\s*s/i);
    if (secMatch) {
      const sec = Number(secMatch[1]);
      if (Number.isFinite(sec) && sec > 0) {
        return Math.min(30000, Math.round(sec * 1000));
      }
    }
  } catch {
    // Ignore parse errors
  }
  return undefined;
}

function extractQuotaMetadata(msg: string): {
  quotaMetric?: string;
  quotaModel?: string;
  quotaLimitValue?: number;
} {
  const safe = sanitizePublicErrorText(msg);
  const metricMatch = safe.match(/metric:\s*([A-Za-z0-9_./-]+)/i);
  const modelMatch = safe.match(/model:\s*([A-Za-z0-9_.-]+)/i);
  const limitMatch = safe.match(/limit:\s*(\d+)/i);
  return {
    ...(metricMatch?.[1] ? { quotaMetric: metricMatch[1].slice(0, 100) } : {}),
    ...(modelMatch?.[1] ? { quotaModel: modelMatch[1].slice(0, 64) } : {}),
    ...(limitMatch?.[1] ? { quotaLimitValue: Number(limitMatch[1]) } : {}),
  };
}

export function classifyReceiptOcrError(err: any): ClassifiedReceiptOcrError {
  const rawStatus = Number(err?.status || err?.statusCode || 0);
  const upstreamStatus = Number.isFinite(rawStatus) && rawStatus > 0 ? rawStatus : undefined;
  const rawMsg = String(err?.message || '');
  const upper = rawMsg.toUpperCase();
  const lower = rawMsg.toLowerCase();
  const retryAfterMs = extractRetryAfterMsFromError(err);
  const quotaMeta = extractQuotaMetadata(rawMsg);

  if (
    upstreamStatus === 401 ||
    upstreamStatus === 403 ||
    upper.includes('API_KEY_INVALID') ||
    upper.includes('PERMISSION_DENIED') ||
    lower.includes('api key not valid') ||
    lower.includes('api_key_invalid')
  ) {
    return {
      code: 'auth',
      upstreamStatus: upstreamStatus || 401,
      retryable: false,
      isDailyQuotaExhausted: false,
      quotaScope: 'none',
      userMessage:
        'Autentikasi Gemini API ditolak (API key tidak valid atau tidak berizin). Periksa konfigurasi kunci API atau gunakan Input Manual / Tempel Teks.',
    };
  }

  if (
    upstreamStatus === 400 ||
    upper.includes('INVALID_ARGUMENT') ||
    lower.includes('invalid argument') ||
    lower.includes('unable to process input image') ||
    lower.includes('unsupported mime')
  ) {
    return {
      code: 'invalid_request',
      upstreamStatus: upstreamStatus || 400,
      retryable: false,
      isDailyQuotaExhausted: false,
      quotaScope: 'none',
      userMessage:
        'Format atau payload gambar struk ditolak oleh API AI. Coba foto ulang / potong gambar lebih jelas atau gunakan Input Manual.',
    };
  }

  if (
    upstreamStatus === 404 ||
    (upper.includes('NOT_FOUND') && (lower.includes('model') || lower.includes('models/')))
  ) {
    return {
      code: 'model_unavailable',
      upstreamStatus: upstreamStatus || 404,
      retryable: false,
      isDailyQuotaExhausted: false,
      quotaScope: 'none',
      ...quotaMeta,
      userMessage:
        'Model AI Gemini yang diminta tidak tersedia pada proyek ini. Sistem mencoba model AI alternatif atau silakan gunakan Coba Lagi / Input Manual.',
    };
  }

  const hasDailyOrZeroQuotaSignal =
    quotaMeta.quotaLimitValue === 0 ||
    lower.includes('limit: 0') ||
    lower.includes('perday') ||
    lower.includes('per_day') ||
    lower.includes('requestsperday') ||
    lower.includes('daily quota') ||
    lower.includes('insufficient quota') ||
    (lower.includes('free_tier') && !retryAfterMs) ||
    (lower.includes('billing') && !retryAfterMs) ||
    (lower.includes('quota exceeded for metric') && !retryAfterMs);

  const is429OrQuota =
    upstreamStatus === 429 ||
    upper.includes('RESOURCE_EXHAUSTED') ||
    lower.includes('rate limit') ||
    lower.includes('quota');

  if (is429OrQuota && hasDailyOrZeroQuotaSignal) {
    return {
      code: 'quota_exhausted',
      upstreamStatus: upstreamStatus || 429,
      retryable: false,
      isDailyQuotaExhausted: true,
      quotaScope: 'daily_or_project',
      ...quotaMeta,
      userMessage:
        'Kuota harian / batas kuota AI Gemini pada model ini telah habis dan tidak ada model AI alternatif dengan kuota tersisa. Tekan Coba Lagi nanti atau gunakan Input Manual / Tempel Teks.',
    };
  }

  if (is429OrQuota) {
    const waitSec = retryAfterMs ? Math.max(2, Math.ceil(retryAfterMs / 1000)) : 5;
    return {
      code: 'rate_limited',
      upstreamStatus: upstreamStatus || 429,
      retryable: true,
      isDailyQuotaExhausted: false,
      quotaScope: 'per_minute',
      retryAfterMs: retryAfterMs ?? 5000,
      ...quotaMeta,
      userMessage: `Batas permintaan per menit (HTTP 429) AI Gemini tercapai di seluruh model aktif. Tunggu ±${waitSec} detik lalu tekan Coba Lagi.`,
    };
  }

  if (
    err?.name === 'AbortError' ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('aborted')
  ) {
    return {
      code: 'timeout',
      upstreamStatus,
      retryable: true,
      isDailyQuotaExhausted: false,
      quotaScope: 'none',
      retryAfterMs: 1200,
      userMessage:
        'Permintaan AI pembacaan struk melewati batas waktu tunggu (Timeout). Foto struk tetap tersimpan — tekan Coba Lagi atau gunakan Input Manual.',
    };
  }

  if (
    upstreamStatus === 503 ||
    upper.includes('UNAVAILABLE') ||
    lower.includes('high demand') ||
    lower.includes('overloaded') ||
    lower.includes('service unavailable')
  ) {
    return {
      code: 'overloaded',
      upstreamStatus: upstreamStatus || 503,
      retryable: true,
      isDailyQuotaExhausted: false,
      quotaScope: 'none',
      retryAfterMs: retryAfterMs ?? 2000,
      userMessage:
        'Seluruh model AI Gemini yang tersedia sedang mengalami beban tinggi sementara (HTTP 503). Tekan Coba Lagi beberapa saat lagi atau gunakan Input Manual / Tempel Teks.',
    };
  }

  if (
    upstreamStatus === 500 ||
    upstreamStatus === 502 ||
    upstreamStatus === 504 ||
    upper.includes('INTERNAL') ||
    lower.includes('bad gateway') ||
    lower.includes('gateway timeout')
  ) {
    return {
      code: 'server_error',
      upstreamStatus: upstreamStatus || 500,
      retryable: true,
      isDailyQuotaExhausted: false,
      quotaScope: 'none',
      retryAfterMs: retryAfterMs ?? 1500,
      userMessage: `Terjadi gangguan sementara pada server AI Gemini (HTTP ${upstreamStatus || 500}). Foto tetap tersimpan — tekan Coba Lagi atau gunakan Input Manual.`,
    };
  }

  if (
    lower.includes('fetch failed') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('enotfound') ||
    lower.includes('eai_again') ||
    lower.includes('socket') ||
    lower.includes('network')
  ) {
    return {
      code: 'network_error',
      upstreamStatus,
      retryable: true,
      isDailyQuotaExhausted: false,
      quotaScope: 'none',
      retryAfterMs: 1200,
      userMessage:
        'Koneksi jaringan ke layanan AI Gemini bermasalah atau terputus. Periksa koneksi lalu tekan Coba Lagi, atau gunakan Input Manual.',
    };
  }

  if (lower.includes('format json') || lower.includes('parse valid json') || err instanceof SyntaxError) {
    return {
      code: 'invalid_json',
      upstreamStatus,
      retryable: true,
      isDailyQuotaExhausted: false,
      quotaScope: 'none',
      retryAfterMs: 600,
      userMessage:
        'Respons AI belum berbentuk JSON struk yang lengkap. Foto tetap tersimpan — silakan tekan Coba Lagi atau gunakan Input Manual / Tempel Teks.',
    };
  }

  return {
    code: 'unknown',
    upstreamStatus,
    retryable: true,
    isDailyQuotaExhausted: false,
    quotaScope: 'none',
    retryAfterMs: 1500,
    userMessage:
      'Pembacaan AI Gemini tidak menghasilkan data struk yang valid. Foto tetap tersimpan — tekan Coba Lagi atau gunakan Input Manual / Tempel Teks.',
  };
}

export function computeReceiptRetryDelayMs(
  attempt: number,
  serverRetryAfterMs?: number,
  remainingBudgetMs = 20000,
  randomFn: () => number = Math.random
): number {
  const expBase = Math.min(8000, 1000 * Math.pow(2, Math.max(0, attempt - 1)));
  const jitter = Math.floor(Math.max(0, Math.min(1, randomFn())) * 450);
  const serverFloor = serverRetryAfterMs ? Math.min(12000, Math.max(0, serverRetryAfterMs)) : 0;
  const candidate = Math.max(expBase + jitter, serverFloor);
  const maxAllowed = Math.max(300, remainingBudgetMs - 5000);
  return Math.max(300, Math.min(candidate, maxAllowed));
}

export function buildOcrRequestSignature(cleanBase64: string, userInstructions: string): string {
  const hash = createHash('sha256');
  hash.update(cleanBase64);
  hash.update('\n::instr::\n');
  hash.update(String(userInstructions || '').trim().toLowerCase());
  return hash.digest('hex');
}

interface ModelCooldownEntry {
  until: number;
  recordedAt: number;
  code: ReceiptOcrErrorCode;
  upstreamStatus?: number;
  quotaMetric?: string;
  isDaily: boolean;
}

interface CachedOcrEntry {
  expiresAt: number;
  payload: any;
}

export interface ReceiptOcrProgressEvent {
  phase: 'primary' | 'retrying_primary' | 'alternative_model';
  model: string;
  attempt: number;
  message: string;
}

interface InFlightJobEntry<T = any> {
  promise: Promise<T>;
  listeners: Set<(ev: ReceiptOcrProgressEvent) => void>;
}

export class ReceiptQuotaCoordinator {
  private inFlightJobs = new Map<string, InFlightJobEntry>();
  private resultCache = new Map<string, CachedOcrEntry>();
  private modelCooldowns = new Map<string, ModelCooldownEntry>();
  private listedModelsCache: { expiresAt: number; modelIds: Set<string> } | null = null;
  private readonly cacheTtlMs: number;
  private readonly maxCacheEntries: number;

  constructor(options?: { cacheTtlMs?: number; maxCacheEntries?: number }) {
    this.cacheTtlMs = options?.cacheTtlMs ?? 5 * 60 * 1000;
    this.maxCacheEntries = options?.maxCacheEntries ?? 80;
  }

  getCachedListedModels(now = Date.now()): Set<string> | null {
    if (!this.listedModelsCache || now >= this.listedModelsCache.expiresAt) {
      return null;
    }
    return this.listedModelsCache.modelIds;
  }

  setCachedListedModels(modelIds: Iterable<string>, now = Date.now(), ttlMs = 10 * 60 * 1000): void {
    this.listedModelsCache = {
      expiresAt: now + ttlMs,
      modelIds: new Set(modelIds),
    };
  }

  getCachedResult(signature: string, now = Date.now()): any | null {
    const entry = this.resultCache.get(signature);
    if (!entry) return null;
    if (now >= entry.expiresAt) {
      this.resultCache.delete(signature);
      return null;
    }
    return entry.payload;
  }

  setCachedResult(signature: string, payload: any, now = Date.now()): void {
    if (this.resultCache.size >= this.maxCacheEntries) {
      const oldestKey = this.resultCache.keys().next().value;
      if (oldestKey) this.resultCache.delete(oldestKey);
    }
    this.resultCache.set(signature, {
      expiresAt: now + this.cacheTtlMs,
      payload,
    });
  }

  runSingleFlight<T>(
    signature: string,
    runner: (emitProgress: (ev: ReceiptOcrProgressEvent) => void) => Promise<T>,
    onProgress?: (ev: ReceiptOcrProgressEvent) => void
  ): { promise: Promise<T>; deduplicated: boolean } {
    const existing = this.inFlightJobs.get(signature);
    if (existing) {
      if (onProgress) existing.listeners.add(onProgress);
      return { promise: existing.promise as Promise<T>, deduplicated: true };
    }
    const listeners = new Set<(ev: ReceiptOcrProgressEvent) => void>();
    if (onProgress) listeners.add(onProgress);

    const emitProgress = (ev: ReceiptOcrProgressEvent) => {
      for (const listener of listeners) {
        try {
          listener(ev);
        } catch {}
      }
    };

    const entry: InFlightJobEntry<T> = {
      listeners,
      promise: Promise.resolve()
        .then(() => runner(emitProgress))
        .finally(() => {
          if (this.inFlightJobs.get(signature) === entry) {
            this.inFlightJobs.delete(signature);
          }
          listeners.clear();
        }),
    };
    this.inFlightJobs.set(signature, entry);
    return { promise: entry.promise, deduplicated: false };
  }

  recordModelFailure(modelName: string, classified: ClassifiedReceiptOcrError, now = Date.now()): void {
    if (classified.code === 'quota_exhausted') {
      this.modelCooldowns.set(modelName, {
        until: now + 3 * 60 * 1000,
        recordedAt: now,
        code: classified.code,
        upstreamStatus: classified.upstreamStatus,
        quotaMetric: classified.quotaMetric,
        isDaily: true,
      });
    } else if (classified.code === 'rate_limited') {
      const waitMs = Math.max(3000, Math.min(30000, classified.retryAfterMs || 6000));
      this.modelCooldowns.set(modelName, {
        until: now + waitMs,
        recordedAt: now,
        code: classified.code,
        upstreamStatus: classified.upstreamStatus,
        quotaMetric: classified.quotaMetric,
        isDaily: false,
      });
    } else if (classified.code === 'model_unavailable') {
      this.modelCooldowns.set(modelName, {
        until: now + 10 * 60 * 1000,
        recordedAt: now,
        code: classified.code,
        upstreamStatus: classified.upstreamStatus,
        isDaily: false,
      });
    }
  }

  clearModelCooldown(modelName: string): void {
    this.modelCooldowns.delete(modelName);
  }

  getActiveCooldown(modelName: string, now = Date.now()): ModelCooldownEntry | null {
    const entry = this.modelCooldowns.get(modelName);
    if (!entry) return null;
    if (now >= entry.until) {
      this.modelCooldowns.delete(modelName);
      return null;
    }
    return entry;
  }

  reset(): void {
    this.inFlightJobs.clear();
    this.resultCache.clear();
    this.modelCooldowns.clear();
    this.listedModelsCache = null;
  }
}

export interface ReceiptAiModelCandidate {
  name: string;
  tier: 'primary' | 'alternative';
  timeoutMs: number;
  thinkingLevel?: 'LOW' | 'MINIMAL';
  useSchema: boolean;
  maxAttempts: number;
}

const PAID_OR_DEPRECATED_BLOCKLIST = new Set([
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-pro',
  'gemini-2.0-flash',
  'gemini-2.0-pro',
  'gemini-2.0-flash-thinking',
  'gemini-4-carbon',
  'gemini-4-neon',
  'gemini-4-argon',
  'gemini-3-pro-image',
  'gemini-nano-banana-2.1',
  'gemini-3.1-flash-lite-image',
  'gemini-omni-1.2-flash',
  'genie-4',
]);

export const DEFAULT_RECEIPT_AI_CHAIN: ReceiptAiModelCandidate[] = [
  {
    name: 'gemini-4-hydrogen',
    tier: 'primary',
    timeoutMs: 16000,
    thinkingLevel: 'LOW',
    useSchema: true,
    maxAttempts: 2, // Initial try + 1 exponential backoff with jitter retry on transient errors
  },
  {
    name: 'gemini-3.5-flash-lite',
    tier: 'alternative',
    timeoutMs: 16000,
    useSchema: true,
    maxAttempts: 1,
  },
  {
    name: 'gemini-3.1-flash-lite',
    tier: 'alternative',
    timeoutMs: 13000,
    thinkingLevel: 'MINIMAL',
    useSchema: true,
    maxAttempts: 1,
  },
  {
    name: 'gemini-3.7-flash',
    tier: 'alternative',
    timeoutMs: 12000,
    useSchema: true,
    maxAttempts: 1,
  },
];

export function selectAvailableReceiptAiModels(
  listedModelIds?: Set<string> | null
): ReceiptAiModelCandidate[] {
  const filtered = DEFAULT_RECEIPT_AI_CHAIN.filter((candidate) => {
    if (PAID_OR_DEPRECATED_BLOCKLIST.has(candidate.name)) return false;
    if (listedModelIds && listedModelIds.size > 0) {
      return listedModelIds.has(candidate.name);
    }
    return true;
  });
  return filtered.length > 0 ? filtered : DEFAULT_RECEIPT_AI_CHAIN.slice(0, 3);
}

const VALID_DISCOUNT_OCR_STATUSES = new Set(['identified', 'needs_verification', 'unclear']);

function normalizeOcrDiscountStatus(status: any, amount: number): 'identified' | 'needs_verification' | 'unclear' {
  const s = String(status || '').trim().toLowerCase();
  if (amount <= 0) {
    return s === 'needs_verification' ? 'needs_verification' : 'unclear';
  }
  if (VALID_DISCOUNT_OCR_STATUSES.has(s)) {
    return s as 'identified' | 'needs_verification' | 'unclear';
  }
  return 'identified';
}

export function normalizeScannedReceiptPayload(rawParsed: any, userInstructions = ''): any {
  const parsedData = rawParsed && typeof rawParsed === 'object' ? { ...rawParsed } : {};
  if (!parsedData.items || !Array.isArray(parsedData.items)) {
    parsedData.items = [];
  }
  const fieldsToVerify: string[] = Array.isArray(parsedData.fieldsToVerify)
    ? parsedData.fieldsToVerify.map((s: any) => String(s || '').trim()).filter(Boolean)
    : [];
  const unresolvedAmbiguities: string[] = Array.isArray(parsedData.unresolvedAmbiguities)
    ? parsedData.unresolvedAmbiguities.map((s: any) => String(s || '').trim()).filter(Boolean)
    : [];
  const validationWarnings: string[] = Array.isArray(parsedData.validationWarnings)
    ? parsedData.validationWarnings.map((s: any) => String(s || '').trim()).filter(Boolean)
    : [];

  // Capture printed subtotal / grandTotal BEFORE normalization overwrites them
  const rawPrintedSubtotal = Number(rawParsed?.printedSubtotal ?? rawParsed?.subtotal);
  const rawPrintedGrandTotal = Number(rawParsed?.printedGrandTotal ?? rawParsed?.grandTotal);
  const printedSubtotal =
    Number.isFinite(rawPrintedSubtotal) && rawPrintedSubtotal > 0 ? Math.round(rawPrintedSubtotal * 100) / 100 : undefined;
  const printedGrandTotal =
    Number.isFinite(rawPrintedGrandTotal) && rawPrintedGrandTotal > 0 ? Math.round(rawPrintedGrandTotal * 100) / 100 : undefined;

  if (!parsedData.merchantName || !String(parsedData.merchantName).trim()) {
    parsedData.merchantName = 'Resto / Merchant';
    if (!fieldsToVerify.some((f) => /merchant|toko|resto/i.test(f))) {
      fieldsToVerify.push('Nama merchant tidak terbaca jelas — harap periksa dan lengkapi di form review.');
    }
  } else {
    parsedData.merchantName = String(parsedData.merchantName).trim();
  }

  let totalItemDiscountSum = 0;
  const itemDiscountSignatures = new Set<string>();

  if (parsedData.items.length === 0 && (parsedData.grandTotal > 0 || parsedData.subtotal > 0)) {
    const totalAmount = parsedData.grandTotal || parsedData.subtotal;
    parsedData.items.push({
      name: 'Total Belanja Struk',
      quantity: 1,
      unitPrice: totalAmount,
      totalPrice: totalAmount,
      confidence: 'low',
    });
    fieldsToVerify.push('Rincian baris item tidak terbaca lengkap — hanya total belanja yang terdeteksi.');
  } else {
    parsedData.items = parsedData.items.map((itm: any, idx: number) => {
      const name = String(itm?.name || '').trim() || `Item #${idx + 1}`;
      const qty = Math.max(1, Number(itm?.quantity) || 1);
      const rawTotal = Math.max(0, Number(itm?.totalPrice) || 0);
      const rawUnit = Math.max(0, Number(itm?.unitPrice) || 0);
      const rawGross = Math.max(0, Number(itm?.grossTotalPrice) || 0);

      const rawEntries = Array.isArray(itm?.discountEntries) ? itm.discountEntries : [];
      const discountEntries = rawEntries
        .filter((e: any) => e && (String(e.name || '').trim() || Number(e.amount) > 0 || e.ocrStatus))
        .map((e: any, dIdx: number) => {
          const entryName = String(e.name || '').trim() || `Diskon Item #${dIdx + 1}`;
          const rawAmt = Number(e.amount);
          const amount = Number.isFinite(rawAmt) ? Math.max(0, Math.round(Math.abs(rawAmt) * 100) / 100) : 0;
          const pctRaw = e.percentage === null || e.percentage === undefined ? undefined : Number(e.percentage);
          const percentage =
            pctRaw !== undefined && Number.isFinite(pctRaw) && pctRaw >= 0 && pctRaw <= 100
              ? Math.round(pctRaw * 100) / 100
              : undefined;
          const source = typeof e.source === 'string' && e.source.trim() ? e.source.trim() : undefined;
          const ocrStatus = normalizeOcrDiscountStatus(e.ocrStatus, amount);

          if (ocrStatus !== 'identified' || amount <= 0) {
            fieldsToVerify.push(
              `Periksa diskon "${entryName}" pada item "${name}" (${
                amount <= 0 ? 'nominal belum terbaca jelas' : 'perlu verifikasi alokasi/nominal'
              }).`
            );
            unresolvedAmbiguities.push(
              `Diskon "${entryName}" pada "${name}" berstatus ${ocrStatus === 'unclear' ? 'belum jelas' : 'perlu verifikasi'}.`
            );
          }

          if (amount > 0) {
            itemDiscountSignatures.add(`${entryName.toLowerCase()}::${Math.round(amount)}`);
          }

          return {
            id: typeof e.id === 'string' && e.id.trim() ? e.id.trim() : `disc_${idx}_${dIdx}_${Date.now()}`,
            name: entryName,
            amount,
            ...(percentage !== undefined ? { percentage } : {}),
            ...(source ? { source } : {}),
            ocrStatus,
          };
        });

      const discountSum = discountEntries.reduce((sum: number, e: any) => sum + (Number(e.amount) || 0), 0);
      totalItemDiscountSum += discountSum;

      let unit = rawUnit;
      let grossTotalPrice = rawGross;
      let netTotalPrice = rawTotal;

      if (discountEntries.length > 0) {
        const qtyTimesUnit = qty > 0 && rawUnit > 0 ? Math.round(qty * rawUnit * 100) / 100 : 0;
        if (rawGross > 0) {
          grossTotalPrice = rawGross;
        } else if (qtyTimesUnit > 0) {
          // If unitPrice was already gross (qty * unit - discountSum matches rawTotal, or rawTotal <= 0, or qtyTimesUnit >= rawTotal + discountSum - 5)
          if (
            rawTotal <= 0 ||
            Math.abs(qtyTimesUnit - discountSum - rawTotal) <= Math.abs(qtyTimesUnit - rawTotal)
          ) {
            grossTotalPrice = qtyTimesUnit;
          } else {
            grossTotalPrice = rawTotal + discountSum;
          }
        } else if (rawTotal > 0) {
          grossTotalPrice = rawTotal + discountSum;
        }

        if (unit <= 0 && grossTotalPrice > 0 && qty > 0) {
          unit = Math.round((grossTotalPrice / qty) * 100) / 100;
        }
        netTotalPrice = Math.max(0, Math.round((grossTotalPrice - discountSum) * 100) / 100);

        if (grossTotalPrice < discountSum) {
          validationWarnings.push(
            `Total diskon item "${name}" (${discountSum}) melebihi harga awal item (${grossTotalPrice}). Harap verifikasi.`
          );
          fieldsToVerify.push(`Periksa diskon item "${name}" karena melebihi harga awal.`);
        }
      } else {
        unit = unit || (qty > 0 ? Math.round(rawTotal / qty) : 0);
        netTotalPrice = rawTotal;
      }

      const conf = itm?.confidence === 'high' || itm?.confidence === 'low' ? itm.confidence : 'medium';
      if (conf === 'low' || (netTotalPrice <= 0 && discountSum === 0)) {
        fieldsToVerify.push(`Periksa item "${name}" (harga atau kuantitas kurang jelas).`);
      }

      const normalizedItem: any = {
        ...itm,
        name,
        quantity: qty,
        unitPrice: unit,
        totalPrice: netTotalPrice,
        confidence: conf,
      };
      if (discountEntries.length > 0) {
        normalizedItem.grossTotalPrice = grossTotalPrice;
        normalizedItem.discountEntries = discountEntries;
      } else {
        delete normalizedItem.discountEntries;
        if (rawGross > 0) {
          normalizedItem.grossTotalPrice = rawGross;
        } else {
          delete normalizedItem.grossTotalPrice;
        }
      }
      return normalizedItem;
    });
  }

  if (!parsedData.currency) parsedData.currency = 'IDR';
  if (typeof parsedData.paymentMethod === 'string' && parsedData.paymentMethod.trim()) {
    parsedData.paymentMethod = parsedData.paymentMethod.trim().slice(0, 80);
  } else {
    delete parsedData.paymentMethod;
  }

  if (typeof parsedData.date === 'string' && parsedData.date.trim()) {
    const normalizedDate = parseIndonesianDateTime(parsedData.date).calendarDateIso;
    if (normalizedDate) {
      parsedData.date = normalizedDate;
    } else {
      delete parsedData.date;
    }
  } else {
    delete parsedData.date;
  }

  const computedNetSubtotal =
    parsedData.items.length > 0
      ? Math.round(parsedData.items.reduce((acc: number, itm: any) => acc + (Number(itm.totalPrice) || 0), 0) * 100) / 100
      : 0;
  parsedData.subtotal = parsedData.items.length > 0 ? computedNetSubtotal : printedSubtotal || 0;

  if (printedSubtotal !== undefined) {
    parsedData.printedSubtotal = printedSubtotal;
  }
  if (printedGrandTotal !== undefined) {
    parsedData.printedGrandTotal = printedGrandTotal;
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
        const type = c.type === 'discount' || category === 'discount' ? 'discount' : 'charge';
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

  // Prevent double-subtraction when AI places item-level discounts in BOTH item.discountEntries and charges[]
  if (totalItemDiscountSum > 0 && normalizedCharges.length > 0) {
    const filteredCharges: any[] = [];
    let removedDuplicateItemDiscount = false;
    for (const c of normalizedCharges) {
      const isDisc = c.type === 'discount' || c.category === 'discount';
      if (isDisc) {
        const sig = `${String(c.name || '').trim().toLowerCase()}::${Math.round(c.amount)}`;
        const matchesItemSum = Math.abs(c.amount - totalItemDiscountSum) <= 5;
        if (itemDiscountSignatures.has(sig) || matchesItemSum) {
          removedDuplicateItemDiscount = true;
          continue;
        }
      }
      filteredCharges.push(c);
    }
    if (removedDuplicateItemDiscount) {
      normalizedCharges = filteredCharges;
      if (!Array.isArray(parsedData.appliedInterpretations)) {
        parsedData.appliedInterpretations = [];
      }
      parsedData.appliedInterpretations.push(
        'Diskon khusus per item dipisahkan dari diskon tingkat struk agar tidak terhitung dua kali.'
      );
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

  const computedGrandTotal = Math.max(0, (parsedData.subtotal || 0) + nonInclusiveChargesSum - discountsSum);
  parsedData.grandTotal = computedGrandTotal;

  // Detect reconciliation mismatch with printed subtotal/grandTotal WITHOUT altering printed values
  if (printedGrandTotal !== undefined && Math.abs(printedGrandTotal - computedGrandTotal) > 5) {
    const warn = `Selisih total terdeteksi: Total tercetak pada struk (${printedGrandTotal}) berbeda dari total hitung sistem (${computedGrandTotal}). Harap periksa rincian item & diskon.`;
    validationWarnings.push(warn);
    fieldsToVerify.push(warn);
  }

  parsedData.fieldsToVerify = Array.from(new Set(fieldsToVerify)).slice(0, 12);
  if (unresolvedAmbiguities.length > 0) {
    parsedData.unresolvedAmbiguities = Array.from(new Set(unresolvedAmbiguities)).slice(0, 12);
  }
  const combinedWarnings = [...validationWarnings];
  for (const f of parsedData.fieldsToVerify) {
    if (!combinedWarnings.includes(f)) {
      combinedWarnings.push(f);
    }
  }
  if (combinedWarnings.length > 0) {
    parsedData.validationWarnings = combinedWarnings.slice(0, 12);
  }

  return parsedData;
}

