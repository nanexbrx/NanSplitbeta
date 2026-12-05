import crypto from 'node:crypto';

export const SHARE_TOKEN_REGEX = /^[A-Za-z0-9_-]{32,64}$/;
export const PAYER_KEY_REGEX = /^[A-Za-z0-9_-]{32,64}$/;
export const MEMBER_ID_REGEX = /^[A-Za-z0-9_-]{1,80}$/;
export const RECEIPT_ID_REGEX = /^rec_[A-Za-z0-9_-]{1,76}$/;
export const RESERVATION_ID_REGEX = /^rsv_[A-Za-z0-9_-]{16,80}$/;
export const PROOF_ID_REGEX = /^prf_[A-Za-z0-9_-]{16,80}$/;

export const MAX_JPEG_BYTES = 204800; // 200 KB
export const MIN_JPEG_BYTES = 125;
export const MAX_BASE64_LENGTH = 273068; // ceil(204800 / 3) * 4

export const RESERVATION_TTL_MS = 10 * 60 * 1000;
export const PROCESSING_LEASE_MS = 60 * 1000;

export const RATE_LIMITS = {
  RESERVE_IP_WINDOW_MS: 15 * 60 * 1000,
  RESERVE_IP_MAX: 5,
  MEMBER_MAX_ACTIVE_RESERVATIONS: 2,
  MEMBER_DAILY_COMMITTED_MAX: 5,
  HUB_DAILY_COMMITTED_MAX: 40,
  AI_GLOBAL_DAILY_MAX: 250,
};

export type PaymentStatus = 'unpaid' | 'qr_generated' | 'manually_paid';
export type ProofReviewStatus = 'pending_review' | 'approved' | 'rejected';
export type ReservationStatus = 'reserved' | 'processing' | 'used';

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function hashIpDaily(rawIp: string, salt: string, dateKey: string): string {
  const normalizedIp = String(rawIp || 'unknown').trim() || 'unknown';
  return crypto.createHmac('sha256', `${salt}:${dateKey}`).update(normalizedIp).digest('hex');
}

export function timingSafeEqualHex(hexA: string, hexB: string): boolean {
  if (!hexA || !hexB || hexA.length !== hexB.length) return false;
  try {
    const bufA = Buffer.from(hexA, 'hex');
    const bufB = Buffer.from(hexB, 'hex');
    if (bufA.length === 0 || bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

export function getUtcDateKey(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

const JAKARTA_MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Agu',
  'Sep',
  'Okt',
  'Nov',
  'Des',
];

export function getJakartaDateTimeInfo(now = Date.now()): {
  calendarDateIso: string;
  formattedJakarta: string;
  formattedIsoJakarta: string;
} {
  const jkt = new Date(now + 7 * 3600 * 1000);
  const year = jkt.getUTCFullYear();
  const monthIdx = jkt.getUTCMonth();
  const day = jkt.getUTCDate();
  const hour = jkt.getUTCHours();
  const minute = jkt.getUTCMinutes();
  const second = jkt.getUTCSeconds();
  const p2 = (n: number) => (n < 10 ? `0${n}` : String(n));
  const calendarDateIso = `${year}-${p2(monthIdx + 1)}-${p2(day)}`;
  return {
    calendarDateIso,
    formattedJakarta: `${p2(day)} ${JAKARTA_MONTH_NAMES[monthIdx] || 'Jan'} ${year} ${p2(hour)}:${p2(minute)} WIB`,
    formattedIsoJakarta: `${calendarDateIso}T${p2(hour)}:${p2(minute)}:${p2(second)}+07:00`,
  };
}

export const PROOF_REPORT_JSON_MAX_LEN = 45000;

export function buildProofReportSignatureInput(params: {
  proofId: string;
  shareToken: string;
  sessionId: string;
  ownerUid: string;
  memberId: string;
  payloadSha256: string;
  verificationReportJson: string;
}): string {
  return [
    params.proofId,
    params.shareToken,
    params.sessionId,
    params.ownerUid,
    params.memberId,
    params.payloadSha256,
    params.verificationReportJson,
  ].join('|');
}

export function signProofVerificationReport(
  params: {
    proofId: string;
    shareToken: string;
    sessionId: string;
    ownerUid: string;
    memberId: string;
    payloadSha256: string;
    verificationReportJson: string;
  },
  secret: string
): string {
  const canonical = buildProofReportSignatureInput(params);
  return crypto
    .createHmac('sha256', `nansplit-proof-report-v1:${secret}`)
    .update(canonical)
    .digest('hex');
}

export function verifyProofVerificationReportSignature(
  params: {
    proofId: string;
    shareToken: string;
    sessionId: string;
    ownerUid: string;
    memberId: string;
    payloadSha256: string;
    verificationReportJson: string;
  },
  signatureHex: string,
  secret: string
): boolean {
  if (!signatureHex || !/^[a-f0-9]{64}$/.test(signatureHex) || !secret) return false;
  const expected = signProofVerificationReport(params, secret);
  return timingSafeEqualHex(expected, signatureHex);
}

export function isValidPaymentStatus(val: unknown): val is PaymentStatus {
  return val === 'unpaid' || val === 'qr_generated' || val === 'manually_paid';
}

export function validateAndDecodeProofJpeg(input: {
  imageBase64: unknown;
  mimeType?: unknown;
}):
  | { ok: true; buffer: Buffer; sha256: string; sizeBytes: number }
  | { ok: false; status: number; error: string } {
  const { imageBase64, mimeType } = input || {};

  if (mimeType !== undefined && mimeType !== 'image/jpeg') {
    return {
      ok: false,
      status: 400,
      error: 'Format bukti transfer harus JPEG (image/jpeg).',
    };
  }

  if (typeof imageBase64 !== 'string' || !imageBase64.trim()) {
    return {
      ok: false,
      status: 400,
      error: 'Data gambar bukti transfer tidak ditemukan.',
    };
  }

  let clean = imageBase64.trim();
  if (clean.startsWith('data:')) {
    const prefix = 'data:image/jpeg;base64,';
    if (!clean.startsWith(prefix)) {
      return {
        ok: false,
        status: 400,
        error: 'Hanya data URI image/jpeg;base64 yang diizinkan.',
      };
    }
    clean = clean.slice(prefix.length);
  }

  if (clean.length > MAX_BASE64_LENGTH) {
    return {
      ok: false,
      status: 413,
      error: 'Ukuran gambar melebihi batas maksimum 200 KB.',
    };
  }

  if (clean.length < 168 || clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) {
    return {
      ok: false,
      status: 400,
      error: 'Encoding Base64 gambar tidak valid.',
    };
  }

  const buffer = Buffer.from(clean, 'base64');
  if (buffer.length < MIN_JPEG_BYTES || buffer.length > MAX_JPEG_BYTES) {
    return {
      ok: false,
      status: buffer.length > MAX_JPEG_BYTES ? 413 : 400,
      error:
        buffer.length > MAX_JPEG_BYTES
          ? 'Ukuran file JPEG melebihi batas 200 KB.'
          : 'File JPEG terlalu kecil atau rusak.',
    };
  }

  // Verify JPEG SOI marker (FF D8 FF)
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
    return {
      ok: false,
      status: 400,
      error: 'Signature biner file bukan JPEG yang valid.',
    };
  }

  return {
    ok: true,
    buffer,
    sha256: sha256Hex(buffer),
    sizeBytes: buffer.length,
  };
}

export interface ProofReservationRecord {
  reservationId: string;
  proofId: string;
  shareToken: string;
  sessionId: string;
  ownerUid: string;
  memberId: string;
  memberName: string;
  secretHash: string;
  status: ReservationStatus;
  createdAt: number;
  expiresAt: number;
  leaseExpiresAt?: number | null;
  payloadSha256?: string | null;
  expectedStoragePath?: string | null;
  usedAt?: number | null;
}

export type ClaimEvaluationResult =
  | {
      action: 'proceed_upload';
      expectedStoragePath: string;
      isCrashRecovery: boolean;
    }
  | {
      action: 'skip_upload_commit_only';
      expectedStoragePath: string;
    }
  | {
      action: 'idempotent_existing';
      proofId: string;
    }
  | {
      action: 'error';
      status: number;
      error: string;
    };

export function evaluateReservationClaim(params: {
  reservation: ProofReservationRecord;
  providedSecret: string;
  shareToken: string;
  memberId: string;
  incomingSha256: string;
  now: number;
  existingProofExists: boolean;
  existingStorageMeta?: {
    exists: boolean;
    sha256?: string;
    contentType?: string;
    size?: number;
  } | null;
}): ClaimEvaluationResult {
  const {
    reservation,
    providedSecret,
    shareToken,
    memberId,
    incomingSha256,
    now,
    existingProofExists,
    existingStorageMeta,
  } = params;

  const providedSecretHash = sha256Hex(providedSecret || '');
  if (!timingSafeEqualHex(providedSecretHash, reservation.secretHash)) {
    return { action: 'error', status: 403, error: 'Kunci reservasi tidak valid.' };
  }

  if (reservation.shareToken !== shareToken || reservation.memberId !== memberId) {
    return { action: 'error', status: 403, error: 'Reservasi tidak cocok dengan tagihan atau anggota ini.' };
  }

  const storagePath =
    reservation.expectedStoragePath ||
    `payment_hubs/${reservation.ownerUid}/${shareToken}/proofs/${memberId}/${reservation.proofId}.jpg`;

  if (reservation.status === 'used') {
    if (reservation.payloadSha256 && reservation.payloadSha256 !== incomingSha256) {
      return {
        action: 'error',
        status: 409,
        error: 'Reservasi ini sudah dipakai dengan file bukti transfer berbeda (anti-replay).',
      };
    }
    if (!existingProofExists) {
      return {
        action: 'error',
        status: 409,
        error: 'Status reservasi tidak konsisten. Silakan buat reservasi baru.',
      };
    }
    return { action: 'idempotent_existing', proofId: reservation.proofId };
  }

  if (reservation.status === 'processing') {
    if (typeof reservation.leaseExpiresAt === 'number' && now < reservation.leaseExpiresAt) {
      return {
        action: 'error',
        status: 409,
        error: 'Pengiriman bukti sedang diproses. Mohon tunggu beberapa detik.',
      };
    }

    // Crash recovery after expired lease: MUST match initial payloadSha256
    if (reservation.payloadSha256 && reservation.payloadSha256 !== incomingSha256) {
      return {
        action: 'error',
        status: 409,
        error: 'Retry harus menggunakan file bukti transfer yang sama persis dengan percobaan awal.',
      };
    }

    if (existingProofExists) {
      return { action: 'idempotent_existing', proofId: reservation.proofId };
    }

    if (existingStorageMeta?.exists) {
      const metaOk =
        existingStorageMeta.sha256 === reservation.payloadSha256 &&
        existingStorageMeta.contentType === 'image/jpeg' &&
        typeof existingStorageMeta.size === 'number' &&
        existingStorageMeta.size > 0 &&
        existingStorageMeta.size <= MAX_JPEG_BYTES;

      if (!metaOk) {
        return {
          action: 'error',
          status: 409,
          error: 'Metadata file pemulihan tidak cocok dengan payload awal. Silakan ulangi upload baru.',
        };
      }

      return { action: 'skip_upload_commit_only', expectedStoragePath: storagePath };
    }

    return {
      action: 'proceed_upload',
      expectedStoragePath: storagePath,
      isCrashRecovery: true,
    };
  }

  // First-time claim ('reserved')
  if (now > reservation.expiresAt) {
    return {
      action: 'error',
      status: 410,
      error: 'Sesi reservasi upload telah kedaluwarsa. Silakan kirim ulang.',
    };
  }

  return {
    action: 'proceed_upload',
    expectedStoragePath: storagePath,
    isCrashRecovery: false,
  };
}

// Payment Approval Invariant: reviewing a proof NEVER changes paymentStatus
export function buildProofReviewUpdate(params: {
  proofOwnerUid: string;
  callerUid: string;
  decision: unknown;
  reviewNote?: unknown;
  now?: number;
}):
  | {
      ok: true;
      proofPatch: {
        status: 'approved' | 'rejected';
        reviewedByUid: string;
        reviewedAt: number;
        reviewNote: string | null;
      };
    }
  | { ok: false; status: number; error: string } {
  const { proofOwnerUid, callerUid, decision, reviewNote, now = Date.now() } = params;

  if (!callerUid || proofOwnerUid !== callerUid) {
    return { ok: false, status: 403, error: 'Anda bukan pemilik tagihan ini.' };
  }

  if (decision !== 'approved' && decision !== 'rejected') {
    return { ok: false, status: 400, error: 'Keputusan review harus approved atau rejected.' };
  }

  const cleanNote =
    typeof reviewNote === 'string' && reviewNote.trim().length > 0
      ? reviewNote.trim().slice(0, 300)
      : null;

  return {
    ok: true,
    proofPatch: {
      status: decision,
      reviewedByUid: callerUid,
      reviewedAt: now,
      reviewNote: cleanNote,
    },
  };
}

// Payment Approval Invariant: ONLY explicit owner confirmation sets paymentStatus (including manually_paid)
export function buildExplicitOwnerPaymentStatusUpdate(params: {
  callerUid: string;
  hubOwnerUid: string;
  sessionOwnerUid: string;
  payerMemberId?: string | null;
  memberId: string;
  nextStatus: unknown;
  explicitOwnerConfirmation: unknown;
  now?: number;
}):
  | {
      ok: true;
      status: PaymentStatus;
      updatedAt: number;
    }
  | { ok: false; status: number; error: string } {
  const {
    callerUid,
    hubOwnerUid,
    sessionOwnerUid,
    payerMemberId,
    memberId,
    nextStatus,
    explicitOwnerConfirmation,
    now = Date.now(),
  } = params;

  if (!callerUid || hubOwnerUid !== callerUid || sessionOwnerUid !== callerUid) {
    return { ok: false, status: 403, error: 'Hanya pemilik terverifikasi yang dapat mengubah status pembayaran.' };
  }

  if (explicitOwnerConfirmation !== true) {
    return {
      ok: false,
      status: 400,
      error: 'Konfirmasi eksplisit pemilik wajib disertakan untuk mengubah status pembayaran.',
    };
  }

  if (!isValidPaymentStatus(nextStatus)) {
    return { ok: false, status: 400, error: 'Status pembayaran tidak valid.' };
  }

  if (payerMemberId && payerMemberId === memberId && nextStatus !== 'manually_paid') {
    return { ok: false, status: 400, error: 'Status Payer utama selalu lunas.' };
  }

  return { ok: true, status: nextStatus, updatedAt: now };
}

export const PROOF_ADVISORY_DISCLAIMER =
  'Analisis AI ini hanya bersifat penasihat (advisory) berdasarkan tampilan gambar dan bukan bukti bahwa dana telah masuk ke rekening. Selalu periksa mutasi rekening/e-wallet Anda secara langsung sebelum menekan Konfirmasi Lunas.';

export type ProofVerificationVerdict = 'likely_valid' | 'needs_review' | 'high_fraud_risk';

export type FieldMatchState = 'MATCH' | 'MISMATCH' | 'NOT AVAILABLE';

export type ProofRiskLevel = 'low' | 'medium' | 'high';

export type ProofAutoDecision = 'auto_approved_lunas' | 'manual_review';

export type ProofIndicatorCategory =
  | 'image_manipulation'
  | 'transaction_mismatch'
  | 'ocr_inconsistency'
  | 'duplicate_reuse'
  | 'prompt_injection'
  | 'incomplete_evidence';

export interface ProofFieldComparison {
  field: string;
  label: string;
  state?: FieldMatchState;
  expected?: string;
  observed: string;
  severity?: 'low' | 'medium' | 'high';
  matchConfidence?: 'exact_or_strong' | 'contextual_partial' | 'none';
  detail: string;
}

export interface ProofSuspiciousIndicator {
  category: ProofIndicatorCategory;
  title: string;
  severity: 'low' | 'medium' | 'high';
  explanation: string;
}

export interface ProofDuplicateCheckResult {
  isDuplicateImage: boolean;
  isDuplicateReference: boolean;
  matchedProofIds: string[];
  detail: string | null;
}

export interface ProofVerificationExtractedDetails {
  detectedAmount: number | null;
  currency: string | null;
  recipientName: string | null;
  destinationAccount: string | null;
  senderName: string | null;
  paymentMethod: string | null;
  transactionStatus: string | null;
  transactionTimestamp: string | null;
  transactionReference: string | null;
  payerFullName?: string | null;
  payerShortName?: string | null;
  panOrMaskedPan?: string | null;
  qrisMerchantName?: string | null;
  merchantDetail?: string | null;
  transactionAmount?: number | null;
  adminFee?: number | null;
  totalAmount?: number | null;
  transactionDate?: string | null;
  transactionTime?: string | null;
  referenceNumber?: string | null;
  transactionId?: string | null;
  transactionCode?: string | null;
  transactionNote?: string | null;
  rawExtractedText?: string | null;
  additionalMetadata?: Record<string, string> | null;
}

export interface ProofVerificationBillSummary {
  expectedAmount: number;
  currency: string;
  memberName?: string;
  merchantOrRecipientExpected?: string[];
  billDates?: string[];
  billCreatedDate?: string;
  receiptDates?: string[];
  dueDate?: string;
  sessionName?: string;
}

export interface ProofVerificationReport {
  verdict: ProofVerificationVerdict;
  riskLevel: ProofRiskLevel;
  decision: ProofAutoDecision;
  decisionReason: string;
  confidenceScore: number;
  riskScore: number;
  extracted: ProofVerificationExtractedDetails;
  matchedFields: ProofFieldComparison[];
  mismatchedFields: ProofFieldComparison[];
  notAvailableFields: ProofFieldComparison[];
  fieldEvaluations: ProofFieldComparison[];
  suspiciousIndicators: ProofSuspiciousIndicator[];
  missingOrUnverifiable: string[];
  duplicateCheck: ProofDuplicateCheckResult;
  billComparisonSummary: ProofVerificationBillSummary;
  recommendedAction: string;
  advisoryDisclaimer: string;
  analyzedAt: number;
  payloadSha256?: string;
}

export interface ExistingProofSummaryForCheck {
  proofId: string;
  memberId: string;
  memberName?: string;
  payloadSha256?: string;
  transactionReference?: string | null;
  submittedAt?: number;
}

export interface ProofExpectedContext {
  currency: string;
  expectedAmount: number;
  memberName?: string;
  payerName?: string;
  qrisMerchantName?: string;
  sessionName?: string;
  billDates?: string[];
  billCreatedAt?: number | string | null;
  receiptDates?: string[];
  dueDate?: string | null;
  senderNote?: string;
  bankAccounts?: Array<{ bankName: string; accountNumber: string; accountHolder: string }>;
  eWallets?: Array<{ walletType: string; accountNumber: string; accountHolder: string }>;
  currentProofId?: string;
  currentSha256?: string;
  existingProofs?: ExistingProofSummaryForCheck[];
}

export interface RawAiProofVerificationInput {
  detectedAmount?: number | null;
  currency?: string | null;
  recipientName?: string | null;
  destinationAccount?: string | null;
  senderName?: string | null;
  paymentMethod?: string | null;
  transactionStatus?: string | null;
  transactionTimestamp?: string | null;
  transactionReference?: string | null;
  payerFullName?: string | null;
  payerShortName?: string | null;
  panOrMaskedPan?: string | null;
  qrisMerchantName?: string | null;
  merchantDetail?: string | null;
  transactionAmount?: number | null;
  adminFee?: number | null;
  totalAmount?: number | null;
  transactionDate?: string | null;
  transactionTime?: string | null;
  referenceNumber?: string | null;
  transactionId?: string | null;
  transactionCode?: string | null;
  transactionNote?: string | null;
  rawExtractedText?: string | null;
  additionalMetadata?: Array<{ key?: string; value?: string }> | Record<string, string> | null;
  promptInjectionDetected?: boolean;
  promptInjectionEvidence?: string | null;
  visualIndicators?: Array<{
    category?: string;
    title?: string;
    severity?: string;
    explanation?: string;
  }>;
  missingOrUnverifiable?: string[];
  modelConfidence?: number;
  modelRiskScore?: number;
  modelSummaryNotes?: string | null;
}

function cleanOptString(v: unknown, maxLen: number): string | null {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  if (!trimmed || /^(null|undefined|n\/a|-|none|tidak ada|not available)$/i.test(trimmed)) return null;
  return trimmed.slice(0, maxLen);
}

function cleanOptInt(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null;
  return Math.round(v);
}

function normalizeAdditionalMetadata(
  raw: RawAiProofVerificationInput['additionalMetadata']
): Record<string, string> | null {
  if (!raw) return null;
  const out: Record<string, string> = {};
  if (Array.isArray(raw)) {
    for (const entry of raw.slice(0, 15)) {
      const k = cleanOptString(entry?.key, 60);
      const val = cleanOptString(entry?.value, 160);
      if (k && val) out[k] = val;
    }
  } else if (typeof raw === 'object') {
    for (const [kRaw, vRaw] of Object.entries(raw).slice(0, 15)) {
      const k = cleanOptString(kRaw, 60);
      const val = cleanOptString(vRaw, 160);
      if (k && val) out[k] = val;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

function normalizeAlnum(v: string): string {
  return v.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function normalizeHumanText(v: string): string {
  return v.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

const HONORIFIC_WORDS = new Set([
  'pak',
  'bpk',
  'bapak',
  'bu',
  'ibu',
  'mas',
  'mbak',
  'kak',
  'sdr',
  'sdri',
  'mr',
  'mrs',
  'ms',
  'dr',
  'hj',
  'h',
  'pt',
  'cv',
  'tbk',
]);

function normalizePhoneticIndonesian(v: string): string {
  return normalizeHumanText(v)
    .replace(/dj/g, 'j')
    .replace(/tj/g, 'c')
    .replace(/oe/g, 'u')
    .replace(/th/g, 't')
    .replace(/dh/g, 'd')
    .replace(/ph/g, 'f')
    .replace(/kh/g, 'k')
    .replace(/sy/g, 's')
    .replace(/sh/g, 's')
    .replace(/ch/g, 'c')
    .replace(/y/g, 'i')
    .replace(/([a-z0-9])\1+/g, '$1');
}

function extractNameTokens(v: string): string[] {
  return normalizeHumanText(v)
    .split(' ')
    .filter((w) => w.length >= 1 && !HONORIFIC_WORDS.has(w));
}

function humanTokensOverlap(a: string, b: string): boolean {
  const na = normalizeHumanText(a);
  const nb = normalizeHumanText(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const ta = extractNameTokens(a).filter((w) => w.length >= 3);
  const tb = extractNameTokens(b).filter((w) => w.length >= 3);
  if (ta.some((w) => tb.includes(w))) return true;
  const pa = normalizePhoneticIndonesian(na);
  const pb = normalizePhoneticIndonesian(nb);
  if (pa && pb && pa === pb) return true;
  return false;
}

export interface NameMatchEvaluation {
  state: FieldMatchState;
  confidence: 'exact_or_strong' | 'contextual_partial' | 'none';
  matchedAgainst?: string;
  detail: string;
}

/**
 * Contextual Indonesian payer identity matcher:
 * - Compares proof payerFullName / payerShortName / senderName ONLY against Bill memberName.
 * - Supports full-name vs nickname & phonetic Indonesian variants (e.g. "Dita" <-> "ANIENDITHA PUTRI FAUZI")
 *   as contextual partial matches without rejecting long legal names or false-matching unrelated names.
 */
export function evaluatePayerIdentityMatch(
  billMemberName: string | undefined,
  observedCandidates: Array<string | null | undefined>
): NameMatchEvaluation {
  const cleanMember = cleanOptString(billMemberName, 120);
  const validObserved = observedCandidates
    .map((c) => cleanOptString(c, 120))
    .filter((c): c is string => Boolean(c));

  if (validObserved.length === 0) {
    return {
      state: 'NOT AVAILABLE',
      confidence: 'none',
      detail: 'Nama pengirim/pembayar tidak tercantum pada gambar bukti.',
    };
  }

  if (!cleanMember) {
    return {
      state: 'NOT AVAILABLE',
      confidence: 'none',
      detail: `Nama pembayar terbaca (${validObserved[0]}), tetapi nama pembanding pada Bill tidak tersedia.`,
    };
  }

  const memberTokens = extractNameTokens(cleanMember);
  const memberPhoneticTokens = memberTokens.map(normalizePhoneticIndonesian).filter(Boolean);
  const memberPhoneticFull = normalizePhoneticIndonesian(cleanMember).replace(/\s+/g, '');

  let bestPartial: NameMatchEvaluation | null = null;

  for (const candidate of validObserved) {
    const obsTokens = extractNameTokens(candidate);
    const obsPhoneticTokens = obsTokens.map(normalizePhoneticIndonesian).filter(Boolean);
    const obsPhoneticFull = normalizePhoneticIndonesian(candidate).replace(/\s+/g, '');

    if (!memberPhoneticFull || !obsPhoneticFull) continue;

    // 1. Exact or token-for-token phonetic match (allows reordered words like "Budi Santoso" <-> "SANTOSO BUDI")
    if (memberPhoneticFull === obsPhoneticFull) {
      return {
        state: 'MATCH',
        confidence: 'exact_or_strong',
        matchedAgainst: candidate,
        detail: `Nama pembayar "${candidate}" cocok langsung dengan "${cleanMember}".`,
      };
    }

    // Check exact token overlap (case- & phonetic-insensitive, whole word >= 2 chars)
    let exactTokenMatches = 0;
    let initialMatches = 0;
    for (let i = 0; i < memberPhoneticTokens.length; i++) {
      const mt = memberPhoneticTokens[i];
      if (mt.length >= 2 && obsPhoneticTokens.includes(mt)) {
        exactTokenMatches += 1;
      } else if (mt.length === 1 && obsPhoneticTokens.some((ot) => ot.startsWith(mt))) {
        initialMatches += 1;
      } else if (
        mt.length >= 3 &&
        obsPhoneticTokens.some((ot) => ot.length === 1 && mt.startsWith(ot))
      ) {
        initialMatches += 1;
      }
    }

    // Strong match when all distinctive bill tokens match whole tokens OR 1 bill word matches full token + no conflict, or >=2 tokens match
    const significantMemberTokens = memberPhoneticTokens.filter((t) => t.length >= 2);
    if (
      significantMemberTokens.length > 0 &&
      exactTokenMatches === significantMemberTokens.length
    ) {
      return {
        state: 'MATCH',
        confidence: 'exact_or_strong',
        matchedAgainst: candidate,
        detail: `Nama pembayar "${candidate}" cocok kuat dengan anggota "${cleanMember}".`,
      };
    }

    if (exactTokenMatches >= 1 && exactTokenMatches + initialMatches === memberPhoneticTokens.length) {
      return {
        state: 'MATCH',
        confidence: 'exact_or_strong',
        matchedAgainst: candidate,
        detail: `Nama & inisial pembayar "${candidate}" sesuai dengan "${cleanMember}".`,
      };
    }

    if (exactTokenMatches >= 1 && significantMemberTokens.length >= 2) {
      bestPartial = {
        state: 'MATCH',
        confidence: 'contextual_partial',
        matchedAgainst: candidate,
        detail: `Sebagian unsur nama "${candidate}" cocok dengan "${cleanMember}" (kecocokan parsial).`,
      };
      continue;
    }

    // 2. Indonesian nickname / syllable match (e.g. "Dita" inside "ANIENDITHA PUTRI FAUZI")
    // Guard against weak short false positives (e.g. "Adi" vs "Budi" or "Nadia"):
    // - Length >= 4 can match phonetically inside a longer token (e.g., "dita" inside "aniendita")
    // - Length == 3 only matches as a clear token prefix (e.g., "adi" at start of "aditia")
    let nicknameMatched = false;
    for (const mt of significantMemberTokens) {
      if (mt.length >= 4) {
        if (
          obsPhoneticTokens.some((ot) => ot.length > mt.length && ot.includes(mt))
        ) {
          nicknameMatched = true;
          break;
        }
      } else if (mt.length === 3) {
        if (obsPhoneticTokens.some((ot) => ot.length >= 4 && ot.startsWith(mt))) {
          nicknameMatched = true;
          break;
        }
      }
    }
    // Reverse: proof uses short nickname while Bill uses full legal name (e.g., Bill "Anienditha", Proof "Dita")
    if (!nicknameMatched) {
      for (const ot of obsPhoneticTokens) {
        if (ot.length >= 4 && memberPhoneticTokens.some((mt) => mt.length > ot.length && mt.includes(ot))) {
          nicknameMatched = true;
          break;
        }
        if (ot.length === 3 && memberPhoneticTokens.some((mt) => mt.length >= 4 && mt.startsWith(ot))) {
          nicknameMatched = true;
          break;
        }
      }
    }

    if (nicknameMatched) {
      bestPartial = {
        state: 'MATCH',
        confidence: 'contextual_partial',
        matchedAgainst: candidate,
        detail: `Kecocokan nama kontekstual/parsial: "${candidate}" relevan sebagai nama lengkap/panggilan dari "${cleanMember}".`,
      };
    }
  }

  if (bestPartial) return bestPartial;

  return {
    state: 'MISMATCH',
    confidence: 'none',
    matchedAgainst: validObserved[0],
    detail: `Nama pembayar pada bukti ("${validObserved.join(' / ')}") berbeda dengan nama anggota Bill ("${cleanMember}").`,
  };
}

function accountMatchesConfigured(observedAcc: string, configuredAcc: string): boolean {
  const obsDigits = observedAcc.replace(/[^0-9a-z]/gi, '').toLowerCase();
  const cfgDigits = configuredAcc.replace(/[^0-9a-z]/gi, '').toLowerCase();
  if (!obsDigits || !cfgDigits) return false;
  if (obsDigits === cfgDigits) return true;
  if (obsDigits.length >= 4 && cfgDigits.endsWith(obsDigits.slice(-4))) return true;
  if (cfgDigits.length >= 4 && obsDigits.endsWith(cfgDigits.slice(-4))) return true;
  return false;
}

const MERCHANT_STOP_WORDS = new Set([
  'toko',
  'warung',
  'kedai',
  'resto',
  'restaurant',
  'cafe',
  'kafe',
  'store',
  'shop',
  'mart',
  'official',
  'indonesia',
  'id',
  'qris',
  'merchant',
  'pt',
  'cv',
]);

function merchantNamesMatch(observed: string, expected: string): { matched: boolean; truncated: boolean } {
  if (humanTokensOverlap(observed, expected)) {
    return { matched: true, truncated: false };
  }
  const cleanObsRaw = observed.replace(/\.{2,}$|…$/g, '').trim();
  const cleanExpRaw = expected.replace(/\.{2,}$|…$/g, '').trim();
  const obsAlnum = normalizeAlnum(cleanObsRaw);
  const expAlnum = normalizeAlnum(cleanExpRaw);
  if (!obsAlnum || !expAlnum) return { matched: false, truncated: false };
  if (obsAlnum === expAlnum) return { matched: true, truncated: false };

  // Prefix / truncation tolerance for QRIS terminal truncation (e.g. "NANEBRX ST..." vs "Nanebrx Store")
  if (obsAlnum.length >= 5 && expAlnum.startsWith(obsAlnum)) {
    return { matched: true, truncated: true };
  }
  if (expAlnum.length >= 5 && obsAlnum.startsWith(expAlnum)) {
    return { matched: true, truncated: obsAlnum.length > expAlnum.length };
  }

  // Distinctive brand tokens >= 4 chars (excluding generic store suffixes)
  const obsTokens = extractNameTokens(cleanObsRaw).filter(
    (t) => t.length >= 4 && !MERCHANT_STOP_WORDS.has(t)
  );
  const expTokens = extractNameTokens(cleanExpRaw).filter(
    (t) => t.length >= 4 && !MERCHANT_STOP_WORDS.has(t)
  );
  for (const ot of obsTokens) {
    for (const et of expTokens) {
      if (ot === et || (ot.length >= 5 && et.startsWith(ot)) || (et.length >= 5 && ot.startsWith(et))) {
        return { matched: true, truncated: ot !== et };
      }
    }
  }
  return { matched: false, truncated: false };
}

const ID_MONTHS: Record<string, number> = {
  jan: 0,
  januari: 0,
  january: 0,
  feb: 1,
  februari: 1,
  february: 1,
  peb: 1,
  mar: 2,
  maret: 2,
  march: 2,
  apr: 3,
  april: 3,
  mei: 4,
  may: 4,
  jun: 5,
  juni: 5,
  june: 5,
  jul: 6,
  juli: 6,
  july: 6,
  agu: 7,
  ags: 7,
  agustus: 7,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  okt: 9,
  oktober: 9,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  nop: 10,
  nopember: 10,
  des: 11,
  desember: 11,
  dec: 11,
  december: 11,
};

export interface ParsedTimestampInfo {
  parsedMs: number | null;
  hasTime: boolean;
  calendarDateIso: string | null;
  explicitTz: boolean;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Deterministic parser for Indonesian & ISO banking timestamps (with WIB/WITA/WIT & dot-time support).
 * Defaults unspecified timezone to WIB (+07:00), returning calendarDateIso (`YYYY-MM-DD`).
 */
export function parseIndonesianDateTime(rawInput: string | null | undefined): ParsedTimestampInfo {
  const s = cleanOptString(rawInput, 120);
  if (!s) {
    return { parsedMs: null, hasTime: false, calendarDateIso: null, explicitTz: false };
  }

  let tzOffsetHours = 7; // Default Indonesia WIB (+7)
  let explicitTz = false;
  if (/\bWITA\b/i.test(s)) {
    tzOffsetHours = 8;
    explicitTz = true;
  } else if (/\bWIT\b/i.test(s)) {
    tzOffsetHours = 9;
    explicitTz = true;
  } else if (/\bWIB\b/i.test(s)) {
    tzOffsetHours = 7;
    explicitTz = true;
  } else if (/\b(?:UTC|GMT|Z)\b/i.test(s) || /[+-]\d{2}:?\d{2}$/.test(s)) {
    explicitTz = true;
  }

  let year: number | null = null;
  let month: number | null = null; // 0..11
  let day: number | null = null;
  let matchedDateSlice = '';

  // Pattern 1: ISO YYYY-MM-DD (or YYYY/MM/DD)
  const isoMatch = s.match(/\b(20\d{2}|19\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (isoMatch) {
    year = Number(isoMatch[1]);
    month = Number(isoMatch[2]) - 1;
    day = Number(isoMatch[3]);
    matchedDateSlice = isoMatch[0];
  }

  // Pattern 2: DD Mon YYYY (e.g., "24 Nov 2026", "15 Oktober 2026", "05 Agu 25")
  if (year == null) {
    const dmyTextMatch = s.match(/\b(\d{1,2})[\s-]+([a-zA-Z]+)[\s,-]+(\d{2,4})\b/);
    if (dmyTextMatch) {
      const mLookup = ID_MONTHS[dmyTextMatch[2].toLowerCase()];
      if (mLookup !== undefined) {
        day = Number(dmyTextMatch[1]);
        month = mLookup;
        const yRaw = Number(dmyTextMatch[3]);
        year = yRaw < 100 ? 2000 + yRaw : yRaw;
        matchedDateSlice = dmyTextMatch[0];
      }
    }
  }

  // Pattern 3: Mon DD, YYYY (e.g., "Nov 24, 2026")
  if (year == null) {
    const mdyTextMatch = s.match(/\b([a-zA-Z]+)[\s]+(\d{1,2})[\s,-]+(\d{2,4})\b/);
    if (mdyTextMatch) {
      const mLookup = ID_MONTHS[mdyTextMatch[1].toLowerCase()];
      if (mLookup !== undefined) {
        month = mLookup;
        day = Number(mdyTextMatch[2]);
        const yRaw = Number(mdyTextMatch[3]);
        year = yRaw < 100 ? 2000 + yRaw : yRaw;
        matchedDateSlice = mdyTextMatch[0];
      }
    }
  }

  // Pattern 4: DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY (or DD.MM.YY)
  if (year == null) {
    const dmyNumMatch = s.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/);
    if (dmyNumMatch) {
      const first = Number(dmyNumMatch[1]);
      const second = Number(dmyNumMatch[2]);
      const yRaw = Number(dmyNumMatch[3]);
      year = yRaw < 100 ? 2000 + yRaw : yRaw;
      if (second >= 1 && second <= 12) {
        day = first;
        month = second - 1;
        matchedDateSlice = dmyNumMatch[0];
      } else if (first >= 1 && first <= 12) {
        month = first - 1;
        day = second;
        matchedDateSlice = dmyNumMatch[0];
      }
    }
  }

  // Extract time ONLY from remainder after removing the matched date slice so dotted dates (e.g. "15.10.26")
  // are never mistaken for HH.MM.SS timestamps.
  const remainingForTime = matchedDateSlice ? s.replace(matchedDateSlice, ' ') : s;
  let hour = 12;
  let minute = 0;
  let second = 0;
  let hasTime = false;
  const timeMatch = remainingForTime.match(
    /(?:^|[\s,T])(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?(?:\s*(?:WIB|WITA|WIT|UTC|GMT))?(?=$|\s|Z|[+-])/i
  );
  if (timeMatch) {
    const h = Number(timeMatch[1]);
    const m = Number(timeMatch[2]);
    const sec = timeMatch[3] ? Number(timeMatch[3]) : 0;
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59 && sec >= 0 && sec <= 59) {
      hour = h;
      minute = m;
      second = sec;
      hasTime = true;
    }
  }

  if (
    year != null &&
    month != null &&
    day != null &&
    month >= 0 &&
    month <= 11 &&
    day >= 1 &&
    day <= 31
  ) {
    const calendarDateIso = `${year}-${pad2(month + 1)}-${pad2(day)}`;
    // Respect explicit numeric offset or Z if parsed cleanly by Date.parse for ISO timestamps
    let parsedMs: number;
    if (explicitTz && /[+-]\d{2}:?\d{2}$|Z$/i.test(s) && !Number.isNaN(Date.parse(s))) {
      parsedMs = Date.parse(s);
    } else if (explicitTz && /\b(?:UTC|GMT)\b/i.test(s)) {
      parsedMs = Date.UTC(year, month, day, hour, minute, second);
    } else {
      parsedMs = Date.UTC(year, month, day, hour, minute, second) - tzOffsetHours * 3600 * 1000;
    }
    return {
      parsedMs: Number.isFinite(parsedMs) ? parsedMs : null,
      hasTime,
      calendarDateIso,
      explicitTz,
    };
  }

  // Fallback native Date.parse for uncommon formats
  const fallback = Date.parse(s);
  if (!Number.isNaN(fallback)) {
    const d = new Date(fallback + tzOffsetHours * 3600 * 1000);
    return {
      parsedMs: fallback,
      hasTime,
      calendarDateIso: `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`,
      explicitTz: true,
    };
  }

  return { parsedMs: null, hasTime, calendarDateIso: null, explicitTz };
}

function mapIndicatorCategory(rawCat: unknown): ProofIndicatorCategory {
  if (
    rawCat === 'image_manipulation' ||
    rawCat === 'transaction_mismatch' ||
    rawCat === 'ocr_inconsistency' ||
    rawCat === 'duplicate_reuse' ||
    rawCat === 'prompt_injection' ||
    rawCat === 'incomplete_evidence'
  ) {
    return rawCat;
  }
  const s = String(rawCat || '').toLowerCase();
  if (s.includes('manip') || s.includes('edit') || s.includes('tamper') || s.includes('font') || s.includes('splice') || s.includes('visual')) {
    return 'image_manipulation';
  }
  if (s.includes('ocr') || s.includes('text') || s.includes('format')) {
    return 'ocr_inconsistency';
  }
  if (s.includes('dup') || s.includes('reus')) {
    return 'duplicate_reuse';
  }
  if (s.includes('inject') || s.includes('prompt')) {
    return 'prompt_injection';
  }
  if (s.includes('miss') || s.includes('incomp') || s.includes('blur')) {
    return 'incomplete_evidence';
  }
  return 'transaction_mismatch';
}

function mapSeverity(raw: unknown): 'low' | 'medium' | 'high' {
  if (raw === 'high' || raw === 'medium' || raw === 'low') return raw;
  return 'medium';
}

function clampScore(n: unknown, fallback: number): number {
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.max(0, Math.min(100, Math.round(v)));
}

/**
 * Pure guardrail helper determining whether an AI verification report is eligible
 * for automatic payment settlement (LOW RISK or qualifying MEDIUM RISK -> LUNAS).
 */
export function shouldApplyAutoApproveLunas(params: {
  report: {
    verdict: ProofVerificationVerdict;
    riskLevel?: ProofRiskLevel;
    decision?: ProofAutoDecision;
    riskScore: number;
    duplicateCheck: ProofDuplicateCheckResult;
    mismatchedFields: ProofFieldComparison[];
    suspiciousIndicators: ProofSuspiciousIndicator[];
  };
  currentProofStatus?: 'pending_review' | 'approved' | 'rejected';
  memberPaymentStatus?: 'unpaid' | 'qr_generated' | 'manually_paid';
  isPayer?: boolean;
}): boolean {
  const { report, currentProofStatus, memberPaymentStatus, isPayer } = params;
  if (isPayer) return false;
  if (memberPaymentStatus === 'manually_paid') return false;
  if (currentProofStatus === 'rejected') return false;
  const hasBlockingIndicator = (report.suspiciousIndicators || []).some(
    (ind) => ind.severity === 'high' || ind.severity === 'medium'
  );
  return (
    (report.riskLevel === 'low' || report.riskLevel === 'medium') &&
    report.decision === 'auto_approved_lunas' &&
    report.verdict === 'likely_valid' &&
    report.riskScore < 70 &&
    !report.duplicateCheck.isDuplicateImage &&
    !report.duplicateCheck.isDuplicateReference &&
    report.mismatchedFields.length === 0 &&
    !hasBlockingIndicator
  );
}

export function finalizeProofVerificationReport(
  raw: RawAiProofVerificationInput,
  context: ProofExpectedContext,
  now = Date.now()
): ProofVerificationReport {
  const txAmount = cleanOptInt(raw.transactionAmount);
  const adminFee = cleanOptInt(raw.adminFee);
  const totalAmount = cleanOptInt(raw.totalAmount);
  const rawDetected = cleanOptInt(raw.detectedAmount);
  const detectedAmount = txAmount ?? rawDetected ?? totalAmount;

  const refNum = cleanOptString(raw.referenceNumber, 120);
  const trxId = cleanOptString(raw.transactionId, 120);
  const trxCode = cleanOptString(raw.transactionCode, 80);
  const rawTrxRef = cleanOptString(raw.transactionReference, 120);
  const combinedRef = rawTrxRef || refNum || trxId || trxCode || null;

  const txDateStr = cleanOptString(raw.transactionDate, 60);
  const txTimeStr = cleanOptString(raw.transactionTime, 40);
  const combinedTimestamp =
    cleanOptString(raw.transactionTimestamp, 80) ||
    ([txDateStr, txTimeStr].filter(Boolean).join(' ') || null);

  const payerFull = cleanOptString(raw.payerFullName, 120);
  const payerShort = cleanOptString(raw.payerShortName, 80);
  const senderGeneric = cleanOptString(raw.senderName, 120) || payerFull || payerShort || null;

  const qrisMerchant = cleanOptString(raw.qrisMerchantName, 120);
  const recipientGeneric = cleanOptString(raw.recipientName, 120) || qrisMerchant || null;

  const extracted: ProofVerificationExtractedDetails = {
    detectedAmount,
    currency: cleanOptString(raw.currency, 12)?.toUpperCase() || null,
    recipientName: recipientGeneric,
    destinationAccount: cleanOptString(raw.destinationAccount, 80),
    senderName: senderGeneric,
    paymentMethod: cleanOptString(raw.paymentMethod, 80),
    transactionStatus: cleanOptString(raw.transactionStatus, 80),
    transactionTimestamp: combinedTimestamp,
    transactionReference: combinedRef,
    payerFullName: payerFull,
    payerShortName: payerShort,
    panOrMaskedPan: cleanOptString(raw.panOrMaskedPan, 60),
    qrisMerchantName: qrisMerchant,
    merchantDetail: cleanOptString(raw.merchantDetail, 160),
    transactionAmount: txAmount,
    adminFee,
    totalAmount,
    transactionDate: txDateStr,
    transactionTime: txTimeStr,
    referenceNumber: refNum,
    transactionId: trxId,
    transactionCode: trxCode,
    transactionNote: cleanOptString(raw.transactionNote, 200),
    rawExtractedText: cleanOptString(raw.rawExtractedText, 4000),
    additionalMetadata: normalizeAdditionalMetadata(raw.additionalMetadata),
  };

  const matchedFields: ProofFieldComparison[] = [];
  const mismatchedFields: ProofFieldComparison[] = [];
  const notAvailableFields: ProofFieldComparison[] = [];
  const fieldEvaluations: ProofFieldComparison[] = [];
  const suspiciousIndicators: ProofSuspiciousIndicator[] = [];
  const missingSet = new Set<string>();

  const recordField = (entry: ProofFieldComparison) => {
    fieldEvaluations.push(entry);
    if (entry.state === 'MATCH') matchedFields.push(entry);
    else if (entry.state === 'MISMATCH') mismatchedFields.push(entry);
    else notAvailableFields.push(entry);
  };

  // --------------------------------------------------------------------------
  // 1. Amount Check (distinguishing transactionAmount vs adminFee vs totalAmount)
  // --------------------------------------------------------------------------
  const expectedAmount = Math.max(0, Math.round(Number(context.expectedAmount) || 0));
  const expectedCurrency = (context.currency || 'IDR').toUpperCase();
  let hasExactAmountMatch = false;
  let hasRoundingAmountMatch = false;

  // Internal arithmetic check inside the same screenshot
  if (txAmount != null && adminFee != null && totalAmount != null) {
    if (Math.abs(txAmount + adminFee - totalAmount) > 10) {
      suspiciousIndicators.push({
        category: 'ocr_inconsistency',
        title: 'Inkonsistensi Nominal + Biaya Admin != Total',
        severity: 'high',
        explanation: `Nominal pokok (${txAmount.toLocaleString('id-ID')}) + biaya admin (${adminFee.toLocaleString('id-ID')}) tidak sama dengan total tercetak (${totalAmount.toLocaleString('id-ID')}).`,
      });
    }
  }

  if (expectedAmount > 0) {
    const netFromTotal =
      totalAmount != null && adminFee != null ? Math.max(0, totalAmount - adminFee) : null;
    const candidateAmounts = Array.from(
      new Set(
        [txAmount, detectedAmount, netFromTotal, totalAmount].filter(
          (v): v is number => v != null && Number.isFinite(v)
        )
      )
    );

    if (candidateAmounts.length === 0) {
      missingSet.add('Nominal transfer tidak terbaca jelas pada gambar');
      recordField({
        field: 'amount',
        label: 'Nominal Transfer',
        state: 'NOT AVAILABLE',
        expected: `${expectedCurrency} ${expectedAmount.toLocaleString('id-ID')}`,
        observed: 'Tidak terbaca',
        detail: 'Nominal transfer tidak terlihat jelas pada screenshot.',
      });
    } else {
      // Choose candidate closest to expectedAmount
      let bestAmt = candidateAmounts[0];
      let bestDiff = Math.abs(bestAmt - expectedAmount);
      for (const cand of candidateAmounts) {
        const d = Math.abs(cand - expectedAmount);
        if (d < bestDiff) {
          bestDiff = d;
          bestAmt = cand;
        }
      }
      const pct = bestDiff / expectedAmount;
      const feeContext =
        adminFee != null && adminFee > 0 && totalAmount != null
          ? ` (termasuk admin ${expectedCurrency} ${adminFee.toLocaleString('id-ID')} -> Total ${expectedCurrency} ${totalAmount.toLocaleString('id-ID')})`
          : '';

      if (bestDiff <= 5) {
        hasExactAmountMatch = true;
        recordField({
          field: 'amount',
          label: 'Nominal Transfer',
          state: 'MATCH',
          matchConfidence: 'exact_or_strong',
          expected: `${expectedCurrency} ${expectedAmount.toLocaleString('id-ID')}`,
          observed: `${extracted.currency || expectedCurrency} ${bestAmt.toLocaleString('id-ID')}${feeContext}`,
          detail:
            bestDiff === 0
              ? `Nominal cocok persis dengan tagihan${feeContext ? ` (${feeContext.trim()})` : ''}.`
              : `Nominal cocok dengan toleransi pembulatan minimal.${feeContext}`,
        });
      } else if (bestDiff <= 500 && pct <= 0.005) {
        hasRoundingAmountMatch = true;
        recordField({
          field: 'amount',
          label: 'Nominal Transfer',
          state: 'MATCH',
          matchConfidence: 'contextual_partial',
          expected: `${expectedCurrency} ${expectedAmount.toLocaleString('id-ID')}`,
          observed: `${extracted.currency || expectedCurrency} ${bestAmt.toLocaleString('id-ID')}${feeContext}`,
          detail: `Nominal mendekati tagihan (selisih pembulatan ${expectedCurrency} ${bestDiff.toLocaleString('id-ID')}).`,
        });
      } else if (bestDiff <= 1000 || pct <= 0.02) {
        recordField({
          field: 'amount',
          label: 'Nominal Transfer',
          state: 'MISMATCH',
          severity: 'low',
          expected: `${expectedCurrency} ${expectedAmount.toLocaleString('id-ID')}`,
          observed: `${extracted.currency || expectedCurrency} ${bestAmt.toLocaleString('id-ID')}${feeContext}`,
          detail: `Selisih tipis sebesar ${expectedCurrency} ${bestDiff.toLocaleString('id-ID')} (${(pct * 100).toFixed(1)}%).`,
        });
        suspiciousIndicators.push({
          category: 'transaction_mismatch',
          title: 'Selisih Nominal Kecil',
          severity: 'low',
          explanation: `Nominal terbaca (${bestAmt.toLocaleString('id-ID')}) berbeda tipis dari tagihan (${expectedAmount.toLocaleString('id-ID')}).`,
        });
      } else {
        const isShortfallLarge = bestAmt < expectedAmount && pct > 0.15;
        const severity: 'medium' | 'high' = isShortfallLarge || pct > 0.25 ? 'high' : 'medium';
        recordField({
          field: 'amount',
          label: 'Nominal Transfer',
          state: 'MISMATCH',
          severity,
          expected: `${expectedCurrency} ${expectedAmount.toLocaleString('id-ID')}`,
          observed: `${extracted.currency || expectedCurrency} ${bestAmt.toLocaleString('id-ID')}${feeContext}`,
          detail: `Selisih signifikan sebesar ${expectedCurrency} ${bestDiff.toLocaleString('id-ID')} (${(pct * 100).toFixed(1)}%).`,
        });
        suspiciousIndicators.push({
          category: 'transaction_mismatch',
          title: 'Nominal Transfer Tidak Cocok',
          severity,
          explanation: `Nominal pada bukti (${bestAmt.toLocaleString('id-ID')}) berbeda dari tagihan anggota (${expectedAmount.toLocaleString('id-ID')}).`,
        });
      }
    }
  }

  // --------------------------------------------------------------------------
  // 2. Currency Check
  // --------------------------------------------------------------------------
  if (extracted.currency) {
    const isIdrAlias =
      (expectedCurrency === 'IDR' && (extracted.currency === 'RP' || extracted.currency === 'RUPIAH')) ||
      (extracted.currency === 'IDR' && expectedCurrency === 'RP') ||
      extracted.currency === expectedCurrency;
    if (isIdrAlias) {
      recordField({
        field: 'currency',
        label: 'Mata Uang',
        state: 'MATCH',
        matchConfidence: 'exact_or_strong',
        expected: expectedCurrency,
        observed: extracted.currency,
        detail: 'Mata uang transaksi sesuai.',
      });
    } else {
      recordField({
        field: 'currency',
        label: 'Mata Uang',
        state: 'MISMATCH',
        severity: 'high',
        expected: expectedCurrency,
        observed: extracted.currency,
        detail: `Mata uang bukti (${extracted.currency}) tidak sesuai dengan mata uang tagihan (${expectedCurrency}).`,
      });
      suspiciousIndicators.push({
        category: 'transaction_mismatch',
        title: 'Mata Uang Tidak Sesuai',
        severity: 'high',
        explanation: `Bukti menggunakan mata uang ${extracted.currency}, sedangkan sesi tagihan memakai ${expectedCurrency}.`,
      });
    }
  } else {
    recordField({
      field: 'currency',
      label: 'Mata Uang',
      state: 'NOT AVAILABLE',
      expected: expectedCurrency,
      observed: 'Tidak tercetak eksplisit',
      detail: 'Kode mata uang tidak tercetak terpisah (netral).',
    });
  }

  // --------------------------------------------------------------------------
  // 3. Transaction Status Check
  // --------------------------------------------------------------------------
  let statusKind: 'success' | 'pending' | 'failed' | 'unknown' = 'unknown';
  if (extracted.transactionStatus) {
    const st = extracted.transactionStatus.toLowerCase();
    if (/(gagal|failed|batal|cancel|ditolak|reject|expired|kadaluarsa|kedaluwarsa|error|declined|unsuccessful)/.test(st)) {
      statusKind = 'failed';
      recordField({
        field: 'transactionStatus',
        label: 'Status Transaksi',
        state: 'MISMATCH',
        severity: 'high',
        expected: 'Berhasil / Sukses',
        observed: extracted.transactionStatus,
        detail: 'Status transaksi menunjukkan gagal, dibatalkan, atau kedaluwarsa.',
      });
      suspiciousIndicators.push({
        category: 'transaction_mismatch',
        title: 'Status Transaksi Gagal / Dibatalkan',
        severity: 'high',
        explanation: `Tertulis status "${extracted.transactionStatus}" pada gambar bukti.`,
      });
    } else if (/(pending|proses|processing|menunggu|wait|hold|antri|queue)/.test(st)) {
      statusKind = 'pending';
      recordField({
        field: 'transactionStatus',
        label: 'Status Transaksi',
        state: 'MISMATCH',
        severity: 'medium',
        expected: 'Berhasil / Selesai',
        observed: extracted.transactionStatus,
        detail: 'Transaksi masih berstatus menunggu / dalam proses.',
      });
      suspiciousIndicators.push({
        category: 'incomplete_evidence',
        title: 'Status Transaksi Masih Pending',
        severity: 'medium',
        explanation: `Status "${extracted.transactionStatus}" belum menunjukkan transaksi selesai.`,
      });
    } else if (/(berhasil|sukses|success|selesai|complete|settled|lunas|paid|terkirim|done|approved)/.test(st)) {
      statusKind = 'success';
      recordField({
        field: 'transactionStatus',
        label: 'Status Transaksi',
        state: 'MATCH',
        matchConfidence: 'exact_or_strong',
        expected: 'Berhasil / Selesai',
        observed: extracted.transactionStatus,
        detail: 'Status pada bukti menyatakan transaksi berhasil.',
      });
    } else {
      missingSet.add(`Status transaksi tidak konklusif ("${extracted.transactionStatus}")`);
      recordField({
        field: 'transactionStatus',
        label: 'Status Transaksi',
        state: 'NOT AVAILABLE',
        expected: 'Berhasil / Selesai',
        observed: extracted.transactionStatus,
        detail: 'Label status tidak cukup konklusif.',
      });
    }
  } else {
    missingSet.add('Status transaksi (berhasil/gagal) tidak terbaca');
    recordField({
      field: 'transactionStatus',
      label: 'Status Transaksi',
      state: 'NOT AVAILABLE',
      expected: 'Berhasil / Selesai',
      observed: 'Tidak terbaca',
      detail: 'Status keberhasilan transaksi tidak terlihat pada bukti.',
    });
  }

  // --------------------------------------------------------------------------
  // 4. Destination / QRIS Merchant / Recipient Check (NEVER compares senderName here!)
  // --------------------------------------------------------------------------
  const knownQrisMerchants: string[] = [];
  const knownHolders: string[] = [];
  const knownAccounts: Array<{ label: string; accountNumber: string }> = [];
  if (context.qrisMerchantName) {
    knownQrisMerchants.push(context.qrisMerchantName);
    knownHolders.push(context.qrisMerchantName);
  }
  if (context.payerName) knownHolders.push(context.payerName);
  for (const b of context.bankAccounts || []) {
    if (b.accountHolder) knownHolders.push(b.accountHolder);
    if (b.accountNumber) {
      knownAccounts.push({ label: `${b.bankName} ${b.accountNumber}`, accountNumber: b.accountNumber });
    }
  }
  for (const w of context.eWallets || []) {
    if (w.accountHolder) knownHolders.push(w.accountHolder);
    if (w.accountNumber) {
      knownAccounts.push({ label: `${w.walletType} ${w.accountNumber}`, accountNumber: w.accountNumber });
    }
  }

  const hasConfiguredDestinations = knownHolders.length > 0 || knownAccounts.length > 0;
  let destinationState: FieldMatchState = 'NOT AVAILABLE';
  let destinationMatchConfidence: 'exact_or_strong' | 'contextual_partial' | 'none' = 'none';

  const observedDestNames = [
    extracted.qrisMerchantName,
    extracted.recipientName,
    extracted.merchantDetail,
  ].filter((s): s is string => Boolean(s));

  if (hasConfiguredDestinations) {
    let destAccountMatched = false;
    let destAccountConflict = false;
    let destNameMatched = false;
    let destNameTruncated = false;
    let destNameConflict = false;
    let isQrisConflict = false;

    if (extracted.destinationAccount && knownAccounts.length > 0) {
      destAccountMatched = knownAccounts.some((a) =>
        accountMatchesConfigured(extracted.destinationAccount!, a.accountNumber)
      );
      if (!destAccountMatched) {
        destAccountConflict = true;
      }
    }

    if (observedDestNames.length > 0 && knownHolders.length > 0) {
      for (const obsName of observedDestNames) {
        for (const expName of knownHolders) {
          const res = merchantNamesMatch(obsName, expName);
          if (res.matched) {
            destNameMatched = true;
            if (res.truncated) destNameTruncated = true;
            break;
          }
        }
        if (destNameMatched) break;
      }

      if (!destNameMatched && !destAccountMatched) {
        destNameConflict = true;
        if (
          knownQrisMerchants.length > 0 &&
          (extracted.qrisMerchantName || /qris/i.test(extracted.paymentMethod || ''))
        ) {
          isQrisConflict = true;
        }
      }
    }

    const expectedSummary = Array.from(
      new Set([
        ...knownQrisMerchants,
        ...knownAccounts.slice(0, 2).map((a) => a.label),
        ...knownHolders.slice(0, 2),
      ])
    )
      .filter(Boolean)
      .join(' / ');

    const observedSummary = [
      extracted.qrisMerchantName || extracted.recipientName,
      extracted.destinationAccount,
      extracted.merchantDetail,
    ]
      .filter(Boolean)
      .join(' • ');

    if (destAccountMatched || destNameMatched) {
      destinationState = 'MATCH';
      destinationMatchConfidence = destNameTruncated && !destAccountMatched ? 'contextual_partial' : 'exact_or_strong';
      recordField({
        field: 'destination',
        label: 'Merchant / Penerima Tujuan',
        state: 'MATCH',
        matchConfidence: destinationMatchConfidence,
        expected: expectedSummary || 'Tujuan Sesi',
        observed: observedSummary || 'Cocok',
        detail: destNameTruncated
          ? 'Nama merchant/penerima cocok dengan nama tujuan yang terpotong (truncated) pada struk/QRIS.'
          : 'Nama merchant/penerima atau nomor rekening cocok dengan tujuan pembayaran sesi ini.',
      });
    } else if (destAccountConflict || destNameConflict) {
      destinationState = 'MISMATCH';
      const severity: 'medium' | 'high' = destAccountConflict || isQrisConflict ? 'high' : 'medium';
      recordField({
        field: 'destination',
        label: 'Merchant / Penerima Tujuan',
        state: 'MISMATCH',
        severity,
        expected: expectedSummary || 'Rekening/Merchant Pemilik Sesi',
        observed: observedSummary,
        detail: destAccountConflict
          ? 'Nomor rekening/akun tujuan pada bukti tidak cocok dengan rekening sesi ini.'
          : isQrisConflict
            ? 'Nama merchant QRIS pada bukti berbeda dari merchant QRIS sesi ini.'
            : 'Nama penerima pada bukti tidak cocok dengan pemilik/merchant sesi ini.',
      });
      suspiciousIndicators.push({
        category: 'transaction_mismatch',
        title: destAccountConflict
          ? 'Nomor Tujuan Transfer Berbeda'
          : isQrisConflict
            ? 'Merchant QRIS Berbeda'
            : 'Nama Penerima Berbeda',
        severity,
        explanation: `Tertulis tujuan "${observedSummary}", sementara tujuan sesi adalah ${expectedSummary}.`,
      });
    } else {
      missingSet.add('Nama merchant/penerima atau rekening tujuan tidak terbaca');
      recordField({
        field: 'destination',
        label: 'Merchant / Penerima Tujuan',
        state: 'NOT AVAILABLE',
        expected: expectedSummary || 'Tujuan Sesi',
        observed: 'Tidak terbaca',
        detail: 'Tujuan pembayaran tidak tercantum pada screenshot (tidak otomatis dianggap kecurangan).',
      });
    }
  } else {
    recordField({
      field: 'destination',
      label: 'Merchant / Penerima Tujuan',
      state: 'NOT AVAILABLE',
      observed:
        [extracted.qrisMerchantName || extracted.recipientName, extracted.destinationAccount]
          .filter(Boolean)
          .join(' • ') || 'Tidak terbaca',
      detail: 'Tujuan pembayaran pada sesi Bill belum dikonfigurasi untuk dibandingkan.',
    });
  }

  // --------------------------------------------------------------------------
  // 5. Payer Identity Check (ONLY compares payerFullName / payerShortName / senderName vs context.memberName)
  // --------------------------------------------------------------------------
  const payerEval = evaluatePayerIdentityMatch(context.memberName, [
    extracted.payerFullName,
    extracted.payerShortName,
    extracted.senderName,
  ]);

  const observedPayerDisplay = [extracted.payerFullName, extracted.payerShortName]
    .filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx)
    .join(' / ') || extracted.senderName || 'Tidak terlihat di bukti';

  if (payerEval.state === 'MATCH') {
    recordField({
      field: 'payerIdentity',
      label: 'Identitas Pembayar',
      state: 'MATCH',
      matchConfidence: payerEval.confidence,
      expected: context.memberName || undefined,
      observed: observedPayerDisplay,
      detail: payerEval.detail,
    });
  } else if (payerEval.state === 'MISMATCH') {
    recordField({
      field: 'payerIdentity',
      label: 'Identitas Pembayar',
      state: 'MISMATCH',
      severity: 'medium',
      expected: context.memberName || undefined,
      observed: observedPayerDisplay,
      detail: payerEval.detail,
    });
    suspiciousIndicators.push({
      category: 'transaction_mismatch',
      title: 'Nama Pembayar Berbeda dari Anggota Bill',
      severity: 'medium',
      explanation: payerEval.detail,
    });
  } else {
    // Missing payer name on e.g. buyer QRIS screenshot is NOT a conflict or fraud indicator!
    recordField({
      field: 'payerIdentity',
      label: 'Identitas Pembayar',
      state: 'NOT AVAILABLE',
      expected: context.memberName || undefined,
      observed: 'Tidak terlihat di bukti',
      detail: payerEval.detail,
    });
  }

  // --------------------------------------------------------------------------
  // 6. Date & Time Chronology Check (Separated: Bill Creation, Receipt Dates, Due Date, Proof Date, & Dynamic Asia/Jakarta System Clock)
  // --------------------------------------------------------------------------
  const jakartaClock = getJakartaDateTimeInfo(now);
  const billCreatedDateIso =
    typeof context.billCreatedAt === 'number' && Number.isFinite(context.billCreatedAt) && context.billCreatedAt > 0
      ? getJakartaDateTimeInfo(context.billCreatedAt).calendarDateIso
      : typeof context.billCreatedAt === 'string'
        ? parseIndonesianDateTime(context.billCreatedAt).calendarDateIso
        : null;

  const normalizedReceiptDates = Array.from(
    new Set(
      (context.receiptDates || [])
        .map((d) => parseIndonesianDateTime(d).calendarDateIso)
        .filter((d): d is string => Boolean(d))
    )
  ).sort();

  const explicitBillDates = Array.from(
    new Set(
      (context.billDates || [])
        .map((d) => parseIndonesianDateTime(d).calendarDateIso)
        .filter((d): d is string => Boolean(d))
    )
  ).sort();

  const normalizedDueDateIso = context.dueDate
    ? parseIndonesianDateTime(context.dueDate).calendarDateIso
    : null;

  const normalizedBillDates = Array.from(
    new Set([
      ...explicitBillDates,
      ...normalizedReceiptDates,
      ...(billCreatedDateIso ? [billCreatedDateIso] : []),
    ])
  ).sort();

  const combinedExplicitPurchaseDates = Array.from(
    new Set([...normalizedReceiptDates, ...explicitBillDates])
  ).sort();

  const referenceAnchorDates =
    combinedExplicitPurchaseDates.length > 0 ? combinedExplicitPurchaseDates : normalizedBillDates;
  const earliestAnchorIso = referenceAnchorDates[0] || null;

  const parsedTs = parseIndonesianDateTime(extracted.transactionTimestamp);
  let timestampState: FieldMatchState = 'NOT AVAILABLE';
  let timestampSeverity: 'low' | 'medium' | 'high' | undefined;
  let isFutureTime = false;

  if (!extracted.transactionTimestamp) {
    // Missing proof date/time is strictly NOT AVAILABLE — never triggers "Bukti Tidak Lengkap" fraud risk.
    recordField({
      field: 'transactionTimestamp',
      label: 'Waktu Transaksi',
      state: 'NOT AVAILABLE',
      expected: earliestAnchorIso ? `Sekitar/setelah ${earliestAnchorIso}` : undefined,
      observed: 'Tidak terlihat',
      detail: 'Tanggal/jam transaksi tidak terbaca pada screenshot (ditandai NOT AVAILABLE, tidak dianggap kecurangan).',
    });
  } else if (parsedTs.parsedMs == null) {
    recordField({
      field: 'transactionTimestamp',
      label: 'Waktu Transaksi',
      state: 'MATCH',
      matchConfidence: 'contextual_partial',
      expected: earliestAnchorIso ? `Sekitar/setelah ${earliestAnchorIso}` : undefined,
      observed: extracted.transactionTimestamp,
      detail: 'Teks waktu transaksi terbaca tetapi format tanggalnya tidak standar untuk cek kronologi otomatis.',
    });
  } else {
    // Adjust for easternmost Indonesian timezone (WIT +9 vs default parsed WIB +7) + 15m clock skew
    const earliestPossibleUtcMs =
      parsedTs.parsedMs - (parsedTs.explicitTz ? 0 : 2 * 3600 * 1000);
    const nowPlusSkewMs = now + 15 * 60 * 1000;
    const nowInWit = new Date(now + 9 * 3600 * 1000);
    const maxCurrentDateIsoWit = `${nowInWit.getUTCFullYear()}-${pad2(nowInWit.getUTCMonth() + 1)}-${pad2(nowInWit.getUTCDate())}`;

    isFutureTime = parsedTs.hasTime
      ? earliestPossibleUtcMs > nowPlusSkewMs
      : Boolean(parsedTs.calendarDateIso && parsedTs.calendarDateIso > maxCurrentDateIsoWit);

    let billChronologyIssue: 'none' | 'mild_before' | 'far_before' = 'none';
    if (!isFutureTime && earliestAnchorIso && parsedTs.calendarDateIso) {
      const proofDayMs = Date.parse(`${parsedTs.calendarDateIso}T00:00:00Z`);
      const billDayMs = Date.parse(`${earliestAnchorIso}T00:00:00Z`);
      const daysAfterBill = (proofDayMs - billDayMs) / 86_400_000;
      if (daysAfterBill < -14) {
        billChronologyIssue = 'far_before';
      } else if (daysAfterBill < -2) {
        billChronologyIssue = 'mild_before';
      }
    }

    if (isFutureTime) {
      timestampState = 'MISMATCH';
      timestampSeverity = 'high';
      recordField({
        field: 'transactionTimestamp',
        label: 'Waktu Transaksi',
        state: 'MISMATCH',
        severity: 'high',
        expected: `Maksimal ${jakartaClock.formattedJakarta}`,
        observed: extracted.transactionTimestamp,
        detail: `Waktu transaksi pada bukti berada di masa depan terhadap jam sistem aktual (${jakartaClock.formattedJakarta}).`,
      });
      suspiciousIndicators.push({
        category: 'transaction_mismatch',
        title: 'Waktu Transaksi di Masa Depan',
        severity: 'high',
        explanation: `Tertulis waktu transaksi "${extracted.transactionTimestamp}" yang melampaui waktu sistem aktual (${jakartaClock.formattedJakarta}).`,
      });
    } else if (billChronologyIssue === 'far_before') {
      timestampState = 'MISMATCH';
      timestampSeverity = 'high';
      recordField({
        field: 'transactionTimestamp',
        label: 'Waktu Transaksi',
        state: 'MISMATCH',
        severity: 'high',
        expected: `Tanggal Bill/Struk ${earliestAnchorIso}`,
        observed: extracted.transactionTimestamp,
        detail: `Tanggal bukti lebih dari 14 hari lebih awal daripada tanggal struk/Bill (${earliestAnchorIso}).`,
      });
      suspiciousIndicators.push({
        category: 'transaction_mismatch',
        title: 'Anomali Kronologi Tanggal Pembayaran',
        severity: 'high',
        explanation: `Transaksi terjadi jauh sebelum tanggal struk/Bill (${earliestAnchorIso}). Pastikan bukan bukti lama.`,
      });
    } else if (billChronologyIssue === 'mild_before') {
      timestampState = 'MISMATCH';
      timestampSeverity = 'medium';
      recordField({
        field: 'transactionTimestamp',
        label: 'Waktu Transaksi',
        state: 'MISMATCH',
        severity: 'medium',
        expected: `Tanggal Bill/Struk ${earliestAnchorIso}`,
        observed: extracted.transactionTimestamp,
        detail: `Tanggal bukti beberapa hari sebelum tanggal struk/Bill (${earliestAnchorIso}), perlu pengecekan pemilik.`,
      });
      suspiciousIndicators.push({
        category: 'transaction_mismatch',
        title: 'Tanggal Bukti Mendahului Tanggal Struk',
        severity: 'medium',
        explanation: `Tertulis tanggal "${extracted.transactionTimestamp}", lebih awal dari tanggal struk/Bill (${earliestAnchorIso}).`,
      });
    } else {
      timestampState = 'MATCH';
      recordField({
        field: 'transactionTimestamp',
        label: 'Waktu Transaksi',
        state: 'MATCH',
        matchConfidence: 'exact_or_strong',
        expected: earliestAnchorIso
          ? `Sekitar/setelah ${earliestAnchorIso} (<= ${jakartaClock.calendarDateIso})`
          : `Valid <= ${jakartaClock.calendarDateIso}`,
        observed: extracted.transactionTimestamp,
        detail: earliestAnchorIso
          ? `Waktu transaksi wajar terhadap tanggal Bill/struk (${earliestAnchorIso}) dan jam sistem aktual (${jakartaClock.formattedJakarta}).`
          : `Tanggal/jam transaksi valid terhadap jam sistem aktual (${jakartaClock.formattedJakarta}).`,
      });
    }
  }

  // --------------------------------------------------------------------------
  // 7. Duplicate / Reused Proof Detection (SHA-256 & Reference Number / Transaction ID)
  // --------------------------------------------------------------------------
  const otherProofs = (context.existingProofs || []).filter(
    (p) => p.proofId && p.proofId !== context.currentProofId
  );
  const matchedProofIds = new Set<string>();
  let isDuplicateImage = false;
  let isDuplicateReference = false;

  if (context.currentSha256) {
    for (const other of otherProofs) {
      if (other.payloadSha256 && other.payloadSha256 === context.currentSha256) {
        isDuplicateImage = true;
        matchedProofIds.add(other.proofId);
      }
    }
  }

  const refCandidatesToCheck = Array.from(
    new Set(
      [extracted.transactionReference, extracted.referenceNumber, extracted.transactionId]
        .filter((r): r is string => Boolean(r))
        .map((r) => normalizeAlnum(r))
        .filter((norm) => norm.length >= 5)
    )
  );

  if (refCandidatesToCheck.length > 0) {
    for (const other of otherProofs) {
      if (other.transactionReference) {
        const otherNorm = normalizeAlnum(other.transactionReference);
        if (otherNorm.length >= 5 && refCandidatesToCheck.includes(otherNorm)) {
          isDuplicateReference = true;
          matchedProofIds.add(other.proofId);
        }
      }
    }
  }

  const dupIdsList = Array.from(matchedProofIds);
  let duplicateDetail: string | null = null;
  if (isDuplicateImage || isDuplicateReference) {
    duplicateDetail =
      isDuplicateImage && isDuplicateReference
        ? `File gambar identik (SHA-256) dan nomor referensi "${extracted.transactionReference}" sudah pernah diunggah sebelumnya.`
        : isDuplicateImage
          ? `File gambar yang sama persis (SHA-256) terdeteksi pada ${dupIdsList.length} unggahan bukti lain di hub ini.`
          : `Nomor referensi "${extracted.transactionReference}" sudah pernah digunakan pada bukti lain di hub ini.`;

    recordField({
      field: 'duplicate',
      label: 'Keunikan Bukti & Referensi',
      state: 'MISMATCH',
      severity: 'high',
      expected: 'Bukti & referensi transaksi unik',
      observed: duplicateDetail,
      detail: duplicateDetail,
    });
    suspiciousIndicators.push({
      category: 'duplicate_reuse',
      title: isDuplicateImage
        ? 'Gambar Bukti Terdeteksi Duplikat'
        : 'Nomor Referensi Transaksi Digunakan Ulang',
      severity: 'high',
      explanation: duplicateDetail,
    });
  } else {
    recordField({
      field: 'duplicate',
      label: 'Keunikan Bukti & Referensi',
      state: 'MATCH',
      matchConfidence: 'exact_or_strong',
      observed: 'Tidak ada duplikasi gambar/referensi pada hub ini',
      detail: 'Belum ditemukan duplikasi SHA-256 maupun nomor referensi pada bukti lain.',
    });
  }

  const duplicateCheck: ProofDuplicateCheckResult = {
    isDuplicateImage,
    isDuplicateReference,
    matchedProofIds: dupIdsList,
    detail: duplicateDetail,
  };

  // --------------------------------------------------------------------------
  // 8. Optional Informational Fields (NEVER raise risk when NOT AVAILABLE)
  // --------------------------------------------------------------------------
  if (extracted.paymentMethod) {
    recordField({
      field: 'paymentMethod',
      label: 'Bank / E-Wallet / Kanal',
      state: 'MATCH',
      matchConfidence: 'exact_or_strong',
      observed: extracted.paymentMethod,
      detail: 'Kanal pembayaran tercantum pada bukti.',
    });
  } else {
    recordField({
      field: 'paymentMethod',
      label: 'Bank / E-Wallet / Kanal',
      state: 'NOT AVAILABLE',
      observed: 'Tidak terbaca',
      detail: 'Nama bank/e-wallet tidak tercetak eksplisit.',
    });
  }

  if (extracted.transactionReference || extracted.referenceNumber || extracted.transactionId) {
    recordField({
      field: 'transactionReference',
      label: 'No. Referensi / Transaction ID',
      state: isDuplicateReference ? 'MISMATCH' : 'MATCH',
      matchConfidence: isDuplicateReference ? 'none' : 'exact_or_strong',
      observed:
        [extracted.referenceNumber, extracted.transactionId, extracted.transactionCode]
          .filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx)
          .join(' • ') || extracted.transactionReference!,
      detail: isDuplicateReference
        ? 'Nomor referensi terdeteksi duplikat.'
        : 'Nomor referensi/ID transaksi tercantum.',
    });
  } else {
    recordField({
      field: 'transactionReference',
      label: 'No. Referensi / Transaction ID',
      state: 'NOT AVAILABLE',
      observed: 'Tidak tersedia di format bukti ini',
      detail: 'Tidak semua bank/e-wallet menampilkan nomor referensi di ringkasan (bukan indikator kecurangan).',
    });
  }

  if (extracted.panOrMaskedPan) {
    recordField({
      field: 'panOrMaskedPan',
      label: 'PAN / Masked PAN',
      state: 'MATCH',
      matchConfidence: 'exact_or_strong',
      observed: extracted.panOrMaskedPan,
      detail: 'Nomor kartu / masked PAN sumber terbaca.',
    });
  } else {
    recordField({
      field: 'panOrMaskedPan',
      label: 'PAN / Masked PAN',
      state: 'NOT AVAILABLE',
      observed: 'Tidak tercantum',
      detail: 'PAN/rekening pengirim disamarkan atau tidak ditampilkan oleh bank (normal).',
    });
  }

  // --------------------------------------------------------------------------
  // 9. Prompt Injection & Forensic Visual Indicators
  // --------------------------------------------------------------------------
  if (raw.promptInjectionDetected) {
    suspiciousIndicators.push({
      category: 'prompt_injection',
      title: 'Upaya Manipulasi Instruksi (Prompt Injection)',
      severity: 'high',
      explanation:
        cleanOptString(raw.promptInjectionEvidence, 240) ||
        'Teks di dalam gambar berisi instruksi yang mencoba memaksa sistem menyetujui/meluluskan verifikasi.',
    });
  }

  const seenTitles = new Set(suspiciousIndicators.map((s) => s.title.toLowerCase()));
  for (const ind of raw.visualIndicators || []) {
    const title = cleanOptString(ind?.title, 100);
    const explanation = cleanOptString(ind?.explanation, 280);
    if (!title || !explanation) continue;
    // Prevent Gemini from duplicating deterministic timestamp/missing-field hallucinations in visualIndicators
    const lowerCombined = `${title} ${explanation}`.toLowerCase();
    if (
      /(tidak ada pan|tanpa pan|tanpa nomor referensi|referensi tidak ada|masked pan)/.test(
        lowerCombined
      )
    ) {
      continue;
    }
    // Never allow hallucinated future-date accusations when deterministic clock check confirmed date is NOT future
    if (
      !isFutureTime &&
      /(masa depan|future date|belum terjadi|di masa mendatang|melebihi tanggal sistem|melebihi waktu sistem|tanggal belum lewat)/.test(
        lowerCombined
      )
    ) {
      continue;
    }
    // Never turn missing optional/date fields into false "Bukti Tidak Lengkap" fraud alerts unless image is actually blurry/cropped
    const mappedCat = mapIndicatorCategory(ind?.category);
    const mentionsPhysicalDefect = /(buram|blur|terpotong|tertimpa|tertutup|gelap|pecah|cropped|tempelan|patch)/.test(
      lowerCombined
    );
    if (
      !mentionsPhysicalDefect &&
      (mappedCat === 'incomplete_evidence' ||
        /(bukti tidak lengkap|tanggal tidak ada|tanpa tanggal|tanggal transaksi tidak|tidak mencantumkan tanggal|tidak ada tanggal|jam tidak terlihat)/.test(
          lowerCombined
        ))
    ) {
      continue;
    }
    if (seenTitles.has(lowerCombined)) continue;
    if (seenTitles.has(title.toLowerCase())) continue;
    seenTitles.add(title.toLowerCase());
    suspiciousIndicators.push({
      category: mappedCat,
      title,
      severity: mapSeverity(ind?.severity),
      explanation,
    });
  }

  // Optional raw missing list (filtered to exclude optional bank fields so UI isn't noisy)
  if (Array.isArray(raw.missingOrUnverifiable)) {
    for (const s of raw.missingOrUnverifiable) {
      const cleaned = cleanOptString(s, 140);
      if (cleaned) missingSet.add(cleaned);
    }
  }
  const missingOrUnverifiable = Array.from(missingSet).slice(0, 10);

  // --------------------------------------------------------------------------
  // 10. 3-Tier Risk Scoring & Automatic Decision Policy
  // --------------------------------------------------------------------------
  const highIndicators = suspiciousIndicators.filter((s) => s.severity === 'high');
  const medIndicators = suspiciousIndicators.filter((s) => s.severity === 'medium');
  const lowIndicators = suspiciousIndicators.filter((s) => s.severity === 'low');

  let confidenceScore = clampScore(raw.modelConfidence, 65);
  if (detectedAmount == null) confidenceScore = Math.min(confidenceScore, 55);
  if (statusKind === 'unknown') confidenceScore = Math.min(confidenceScore, 65);
  if (!extracted.paymentMethod && !extracted.transactionTimestamp) {
    confidenceScore = Math.min(confidenceScore, 55);
  }

  const hasCriticalAmountMismatch = mismatchedFields.some((m) => m.field === 'amount');
  const hasCriticalCurrencyMismatch = mismatchedFields.some((m) => m.field === 'currency');
  const hasCriticalDestinationMismatch = destinationState === 'MISMATCH';
  const hasSignificantPayerConflict = payerEval.state === 'MISMATCH';

  const isHighRisk =
    highIndicators.length > 0 ||
    medIndicators.length >= 2 ||
    statusKind === 'failed' ||
    isDuplicateImage ||
    isDuplicateReference ||
    Boolean(raw.promptInjectionDetected) ||
    timestampSeverity === 'high' ||
    hasCriticalAmountMismatch ||
    hasCriticalCurrencyMismatch ||
    hasCriticalDestinationMismatch ||
    hasSignificantPayerConflict;

  const hasAmountReadyForAuto = expectedAmount === 0 || hasExactAmountMatch;
  const hasAmountAcceptableForMediumAuto =
    expectedAmount === 0 || hasExactAmountMatch || hasRoundingAmountMatch;
  const hasPayerStrongMatch =
    payerEval.state === 'MATCH' && payerEval.confidence === 'exact_or_strong';
  const hasPayerAcceptableForMediumAuto = payerEval.state !== 'MISMATCH';
  const hasDestinationSatisfied = hasConfiguredDestinations
    ? destinationState === 'MATCH'
    : Boolean(extracted.paymentMethod && extracted.transactionTimestamp);
  const hasDestinationSatisfiedForMediumAuto = hasConfiguredDestinations
    ? destinationState === 'MATCH'
    : Boolean(extracted.paymentMethod);
  const hasTimestampOk = timestampState === 'MATCH';
  const hasTimestampAcceptableForMediumAuto = timestampState !== 'MISMATCH';
  const zeroConflictsOrWarnings =
    mismatchedFields.length === 0 && suspiciousIndicators.length === 0;

  // Low Risk Auto-Approve conditions (strictly requires convincing payer + destination + exact amount + success + valid timestamp + zero conflicts)
  const qualifiesLowRiskAutoApprove =
    !isHighRisk &&
    zeroConflictsOrWarnings &&
    hasAmountReadyForAuto &&
    statusKind === 'success' &&
    hasDestinationSatisfied &&
    hasPayerStrongMatch &&
    hasTimestampOk &&
    confidenceScore >= 60;

  // Medium Risk Auto-Approve conditions:
  // Primary transaction data (amount, success status, destination/merchant, reasonable/non-conflicting payer, no duplicates) matches,
  // and only minor/non-critical anomalies exist (nickname/partial name, truncated merchant, rounding, missing optional/date/ref fields).
  const qualifiesMediumRiskAutoApprove =
    !isHighRisk &&
    !qualifiesLowRiskAutoApprove &&
    mismatchedFields.length === 0 &&
    medIndicators.length === 0 &&
    !isDuplicateImage &&
    !isDuplicateReference &&
    hasAmountAcceptableForMediumAuto &&
    statusKind === 'success' &&
    hasDestinationSatisfiedForMediumAuto &&
    hasPayerAcceptableForMediumAuto &&
    hasTimestampAcceptableForMediumAuto &&
    confidenceScore >= 55;

  const riskLevel: ProofRiskLevel = isHighRisk
    ? 'high'
    : qualifiesLowRiskAutoApprove
      ? 'low'
      : 'medium';

  const decision: ProofAutoDecision =
    riskLevel === 'low' || (riskLevel === 'medium' && qualifiesMediumRiskAutoApprove)
      ? 'auto_approved_lunas'
      : 'manual_review';

  const verdict: ProofVerificationVerdict =
    riskLevel === 'high'
      ? 'high_fraud_risk'
      : decision === 'auto_approved_lunas'
        ? 'likely_valid'
        : 'needs_review';

  let riskScore = clampScore(raw.modelRiskScore, 18);
  if (riskLevel === 'high') {
    const highCount = Math.max(highIndicators.length, mismatchedFields.length, 1);
    riskScore = Math.max(riskScore, 75 + Math.min(25, (highCount - 1) * 8));
    riskScore = Math.min(100, riskScore);
  } else if (riskLevel === 'medium') {
    const baseMed =
      medIndicators.length > 0 || mismatchedFields.length > 0
        ? 45
        : lowIndicators.length > 0 || hasRoundingAmountMatch
          ? 38
          : 34;
    riskScore = Math.max(baseMed, Math.min(Math.max(riskScore, baseMed), 69));
  } else {
    // Low risk never gets penalized just for missing optional bank details like PAN or Ref No
    riskScore = Math.min(Math.max(5, riskScore), 29);
  }

  // Explainable decision rationale
  let decisionReason: string;
  if (riskLevel === 'low' && decision === 'auto_approved_lunas') {
    decisionReason =
      'Otomatis disetujui LUNAS (Risiko Rendah): nominal cocok, status transaksi berhasil, identitas pembayar & merchant/tujuan meyakinkan, waktu transaksi wajar, dan tidak ada indikasi duplikasi maupun manipulasi.';
  } else if (riskLevel === 'medium' && decision === 'auto_approved_lunas') {
    const minorNotes: string[] = [];
    if (payerEval.confidence === 'contextual_partial') minorNotes.push('variasi nama pembayar (panggilan vs lengkap)');
    else if (payerEval.state === 'NOT AVAILABLE') minorNotes.push('nama pembayar tidak tercantum');
    if (destinationMatchConfidence === 'contextual_partial') minorNotes.push('nama merchant terpotong sebagian');
    if (hasRoundingAmountMatch) minorNotes.push('selisih pembulatan tipis');
    if (timestampState === 'NOT AVAILABLE') minorNotes.push('tanggal tidak tercantum di bukti');
    if (!extracted.transactionReference) minorNotes.push('nomor referensi tidak tercantum');
    if (lowIndicators.length > 0) {
      minorNotes.push(...lowIndicators.slice(0, 2).map((i) => i.title.toLowerCase()));
    }
    decisionReason = `Otomatis disetujui LUNAS (Risiko Sedang • Tanpa Konflik Kritis): nominal, status berhasil, dan merchant/tujuan pembayaran sesuai${minorNotes.length > 0 ? `; hanya catatan minor non-kritis (${minorNotes.join(', ')})` : ''}.`;
  } else if (riskLevel === 'high') {
    const reasons = Array.from(
      new Set([
        ...highIndicators.map((i) => i.title),
        ...mismatchedFields.map((m) => m.label),
      ])
    );
    decisionReason = `Ditahan untuk review pemilik (Risiko Tinggi): ${reasons.slice(0, 3).join('; ') || 'terdapat konflik data utama atau indikasi risiko tinggi'}. Sistem tidak pernah menolak otomatis.`;
  } else {
    const medReasons: string[] = [];
    if (detectedAmount == null) medReasons.push('nominal tidak terbaca');
    else if (!hasAmountAcceptableForMediumAuto) medReasons.push('nominal memerlukan konfirmasi');
    if (statusKind !== 'success') medReasons.push('status berhasil belum terkonfirmasi');
    if (hasConfiguredDestinations && destinationState !== 'MATCH') {
      medReasons.push(
        destinationState === 'MISMATCH'
          ? 'merchant/penerima tidak cocok'
          : 'tujuan pembayaran tidak tercantum'
      );
    }
    if (payerEval.state === 'MISMATCH') {
      medReasons.push('nama pengirim di bukti berbeda dari nama anggota');
    }
    if (timestampState === 'MISMATCH') medReasons.push('waktu transaksi perlu dicek');
    if (confidenceScore < 55) medReasons.push('kualitas gambar/teks kurang jelas');
    if (medIndicators.length > 0 || lowIndicators.length > 0) {
      medReasons.push(
        ...[...medIndicators, ...lowIndicators].slice(0, 2).map((i) => i.title.toLowerCase())
      );
    }
    decisionReason = `Menunggu verifikasi pemilik (Risiko Sedang): ${medReasons.join(', ') || 'bukti belum cukup konklusif untuk auto-approve'}.`;
  }

  let recommendedAction: string;
  if (riskLevel === 'high') {
    recommendedAction =
      'Jangan tandai Lunas dulu. Periksa mutasi rekening/e-wallet secara ketat, inspeksi kontras gambar bukti, atau minta pengirim mengunggah bukti transfer ulang yang jelas & asli.';
  } else if (riskLevel === 'medium' && decision === 'auto_approved_lunas') {
    recommendedAction =
      'Sistem telah menyetujui otomatis sebagai LUNAS (Risiko Sedang tanpa konflik kritis). Pemilik tetap dapat memeriksa detail minor atau membatalkan status Lunas kapan saja.';
  } else if (riskLevel === 'medium') {
    recommendedAction =
      'Tinjau manual rincian bukti karena ada informasi utama yang belum terkonfirmasi (misal nominal/status/tujuan belum terbaca) sebelum menandai Lunas.';
  } else {
    recommendedAction =
      'Sistem telah menyetujui otomatis sebagai LUNAS berdasarkan konsistensi data visual (Low Risk). Pemilik tetap disarankan sesekali mengecek mutasi bank dan dapat membatalkan status Lunas kapan saja.';
  }

  const merchantOrRecipientExpected = Array.from(
    new Set([
      ...knownQrisMerchants,
      ...(context.payerName ? [context.payerName] : []),
      ...(context.bankAccounts || []).map((b) => `${b.bankName} ${b.accountNumber} (${b.accountHolder})`),
      ...(context.eWallets || []).map((w) => `${w.walletType} ${w.accountNumber} (${w.accountHolder})`),
    ])
  ).filter(Boolean);

  return {
    verdict,
    riskLevel,
    decision,
    decisionReason,
    confidenceScore,
    riskScore,
    extracted,
    matchedFields,
    mismatchedFields,
    notAvailableFields,
    fieldEvaluations,
    suspiciousIndicators,
    missingOrUnverifiable,
    duplicateCheck,
    billComparisonSummary: {
      expectedAmount,
      currency: expectedCurrency,
      ...(context.memberName ? { memberName: context.memberName } : {}),
      ...(merchantOrRecipientExpected.length > 0 ? { merchantOrRecipientExpected } : {}),
      ...(normalizedBillDates.length > 0 ? { billDates: normalizedBillDates } : {}),
      ...(billCreatedDateIso ? { billCreatedDate: billCreatedDateIso } : {}),
      ...(normalizedReceiptDates.length > 0 ? { receiptDates: normalizedReceiptDates } : {}),
      ...(normalizedDueDateIso ? { dueDate: normalizedDueDateIso } : {}),
      ...(context.sessionName ? { sessionName: context.sessionName } : {}),
    },
    recommendedAction,
    advisoryDisclaimer: PROOF_ADVISORY_DISCLAIMER,
    analyzedAt: now,
    ...(context.currentSha256 ? { payloadSha256: context.currentSha256 } : {}),
  };
}

/**
 * Pure local duplicate re-checker run when NanSplit consumes a report originally created on Payment Hub.
 * Ensures newly uploaded duplicate proofs (SHA-256 or Reference No.) block auto-LUNAS immediately without calling Gemini again.
 */
export function reapplyDuplicateCheckToReport(params: {
  report: ProofVerificationReport;
  currentProofId: string;
  currentSha256?: string;
  existingProofs: ExistingProofSummaryForCheck[];
}): ProofVerificationReport {
  const { report, currentProofId, currentSha256, existingProofs } = params;
  const otherProofs = (existingProofs || []).filter(
    (p) => p.proofId && p.proofId !== currentProofId
  );
  const sha = currentSha256 || report.payloadSha256;
  const matchedIds = new Set<string>(report.duplicateCheck?.matchedProofIds || []);
  let isDuplicateImage = Boolean(report.duplicateCheck?.isDuplicateImage);
  let isDuplicateReference = Boolean(report.duplicateCheck?.isDuplicateReference);

  if (sha) {
    for (const other of otherProofs) {
      if (other.payloadSha256 && other.payloadSha256 === sha) {
        isDuplicateImage = true;
        matchedIds.add(other.proofId);
      }
    }
  }

  const refCandidatesToCheck = Array.from(
    new Set(
      [
        report.extracted?.transactionReference,
        report.extracted?.referenceNumber,
        report.extracted?.transactionId,
      ]
        .filter((r): r is string => Boolean(r))
        .map((r) => normalizeAlnum(r))
        .filter((norm) => norm.length >= 5)
    )
  );

  if (refCandidatesToCheck.length > 0) {
    for (const other of otherProofs) {
      if (other.transactionReference) {
        const otherNorm = normalizeAlnum(other.transactionReference);
        if (otherNorm.length >= 5 && refCandidatesToCheck.includes(otherNorm)) {
          isDuplicateReference = true;
          matchedIds.add(other.proofId);
        }
      }
    }
  }

  const dupIdsList = Array.from(matchedIds);
  if (!isDuplicateImage && !isDuplicateReference) {
    return report;
  }

  const dupDetail =
    isDuplicateImage && isDuplicateReference
      ? `File gambar identik (SHA-256) dan nomor referensi "${report.extracted?.transactionReference}" terdeteksi duplikat.`
      : isDuplicateImage
        ? `File gambar yang sama persis (SHA-256) terdeteksi pada ${dupIdsList.length} unggahan bukti lain di hub ini.`
        : `Nomor referensi "${report.extracted?.transactionReference}" sudah digunakan pada bukti lain di hub ini.`;

  const nextFieldEvaluations = (report.fieldEvaluations || []).map((f) =>
    f.field === 'duplicate'
      ? {
          ...f,
          state: 'MISMATCH' as FieldMatchState,
          severity: 'high' as const,
          observed: dupDetail,
          detail: dupDetail,
        }
      : f
  );
  const nextMatched = (report.matchedFields || []).filter((f) => f.field !== 'duplicate');
  const nextMismatched = nextFieldEvaluations.filter((f) => f.state === 'MISMATCH');

  const alreadyHasDupInd = (report.suspiciousIndicators || []).some(
    (ind) => ind.category === 'duplicate_reuse'
  );
  const nextIndicators = alreadyHasDupInd
    ? report.suspiciousIndicators
    : [
        ...report.suspiciousIndicators,
        {
          category: 'duplicate_reuse' as const,
          title: isDuplicateImage
            ? 'Gambar Bukti Terdeteksi Duplikat'
            : 'Nomor Referensi Transaksi Digunakan Ulang',
          severity: 'high' as const,
          explanation: dupDetail,
        },
      ];

  return {
    ...report,
    verdict: 'high_fraud_risk',
    riskLevel: 'high',
    decision: 'manual_review',
    riskScore: Math.max(80, report.riskScore || 0),
    decisionReason: `Ditahan untuk review pemilik (Risiko Tinggi): ${dupDetail}`,
    matchedFields: nextMatched,
    mismatchedFields: nextMismatched,
    fieldEvaluations: nextFieldEvaluations,
    suspiciousIndicators: nextIndicators,
    duplicateCheck: {
      isDuplicateImage,
      isDuplicateReference,
      matchedProofIds: dupIdsList,
      detail: dupDetail,
    },
    recommendedAction:
      'Jangan tandai Lunas dulu. Periksa mutasi rekening/e-wallet secara ketat karena bukti/referensi terdeteksi duplikat.',
  };
}

export function serializeVerificationReportBounded(
  report: ProofVerificationReport,
  maxChars = 42000
): string {
  const direct = JSON.stringify(report);
  if (direct.length <= maxChars) return direct;

  const trimmedRaw = report.extracted?.rawExtractedText
    ? report.extracted.rawExtractedText.slice(0, 1200)
    : report.extracted?.rawExtractedText;
  const slim: ProofVerificationReport = {
    ...report,
    extracted: {
      ...report.extracted,
      ...(trimmedRaw !== undefined ? { rawExtractedText: trimmedRaw } : {}),
    },
  };
  const slimStr = JSON.stringify(slim);
  if (slimStr.length <= maxChars) return slimStr;

  const ultraSlim: ProofVerificationReport = {
    ...slim,
    extracted: {
      ...slim.extracted,
      rawExtractedText: null,
    },
  };
  return JSON.stringify(ultraSlim).slice(0, maxChars);
}

export function buildRtdbCompatAiHintFromReport(report: ProofVerificationReport): {
  detectedAmount?: number;
  detectedSender?: string;
  detectedBankOrWallet?: string;
  detectedTimestamp?: string;
  confidence: 'high' | 'medium' | 'low';
  notes: string;
} {
  const verdictLabel =
    report.verdict === 'high_fraud_risk'
      ? 'Risiko Tinggi'
      : report.verdict === 'needs_review'
        ? 'Perlu Tinjau'
        : report.decision === 'auto_approved_lunas'
          ? report.riskLevel === 'medium'
            ? 'Auto-LUNAS (Med Risk)'
            : 'Auto-LUNAS (Low Risk)'
          : 'Kemungkinan Sesuai';

  const confidence: 'high' | 'medium' | 'low' =
    report.confidenceScore >= 75 ? 'high' : report.confidenceScore >= 50 ? 'medium' : 'low';

  const topReason =
    report.suspiciousIndicators[0]?.title ||
    report.mismatchedFields[0]?.detail ||
    (report.decision === 'auto_approved_lunas'
      ? 'Data utama konsisten & cocok'
      : report.missingOrUnverifiable[0]
        ? `Perlu cek: ${report.missingOrUnverifiable[0]}`
        : 'Cocokkan dgn mutasi bank');

  const summaryNote = `[${verdictLabel} • Risiko ${report.riskScore}%] ${topReason}`.slice(0, 200);

  return {
    ...(report.extracted.detectedAmount != null
      ? { detectedAmount: report.extracted.detectedAmount }
      : {}),
    ...(report.extracted.senderName
      ? { detectedSender: report.extracted.senderName.slice(0, 120) }
      : {}),
    ...(report.extracted.paymentMethod
      ? { detectedBankOrWallet: report.extracted.paymentMethod.slice(0, 80) }
      : {}),
    ...(report.extracted.transactionTimestamp
      ? { detectedTimestamp: report.extracted.transactionTimestamp.slice(0, 80) }
      : {}),
    confidence,
    notes: summaryNote,
  };
}

export const VISITOR_AI_GRACE_WINDOW_MS = 10_000;
export const AI_JOB_STALE_TIMEOUT_MS = 45_000;

export function getHubReceiptStorageId(receiptId: string | undefined | null, index = 0): string {
  const raw = typeof receiptId === 'string' ? receiptId.trim() : '';
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^_+|_+$/g, '');
  const withPrefix = cleaned.startsWith('rec_')
    ? cleaned
    : cleaned
      ? `rec_${cleaned}`
      : `rec_${index + 1}`;
  // Leave room for '_orig' suffix (5 chars) so both primary and _orig pass ^rec_[A-Za-z0-9_-]{1,76}$
  const bounded = withPrefix.slice(0, 70);
  if (/^rec_[A-Za-z0-9_-]{1,76}$/.test(bounded)) {
    return bounded;
  }
  return `rec_${index + 1}`;
}

export type ProofVerificationLifecycleStatus =
  | 'PENDING'
  | 'ANALYZING'
  | 'AUTO_PAID'
  | 'PENDING_OWNER_REVIEW'
  | 'FAILED';

export interface ProofVerificationLifecycleState {
  status: ProofVerificationLifecycleStatus;
  isFinal: boolean;
  isAnalyzing: boolean;
  isAutoPaid: boolean;
  isFailed: boolean;
  needsManualReview: boolean;
  shouldWaitForVisitorPipeline: boolean;
}

export interface ProofLifecycleInput {
  status?: ProofReviewStatus;
  submittedAt?: number;
  aiHintStatus?: 'not_requested' | 'available' | 'unavailable' | 'rate_limited';
  aiInProgress?: boolean;
  aiJobState?: 'analyzing' | 'retrying_auto' | 'pending_reanalysis' | 'completed' | null;
  aiLastError?: string | null;
  verificationReport?: {
    verdict?: string;
    riskLevel?: ProofRiskLevel;
    decision?: ProofAutoDecision;
    autoApprovedApplied?: boolean;
    analyzedAt?: number;
  } | null;
  verificationReportJson?: string | null;
}

export function resolveProofVerificationLifecycle(params: {
  proof: ProofLifecycleInput | null | undefined;
  memberPaymentStatus?: PaymentStatus | null;
  isPayer?: boolean;
  isQueueAnalyzing?: boolean;
  now?: number;
  graceWindowMs?: number;
  staleTimeoutMs?: number;
}): ProofVerificationLifecycleState {
  const {
    proof,
    memberPaymentStatus = 'unpaid',
    isPayer = false,
    isQueueAnalyzing = false,
    now = Date.now(),
    graceWindowMs = VISITOR_AI_GRACE_WINDOW_MS,
    staleTimeoutMs = AI_JOB_STALE_TIMEOUT_MS,
  } = params;

  if (!proof) {
    return {
      status: 'PENDING',
      isFinal: false,
      isAnalyzing: false,
      isAutoPaid: false,
      isFailed: false,
      needsManualReview: false,
      shouldWaitForVisitorPipeline: false,
    };
  }

  // 1. Explicit rejection always terminates cleanly as finalized manual decision
  if (proof.status === 'rejected') {
    return {
      status: 'PENDING_OWNER_REVIEW',
      isFinal: true,
      isAnalyzing: false,
      isAutoPaid: false,
      isFailed: false,
      needsManualReview: false,
      shouldWaitForVisitorPipeline: false,
    };
  }

  let report = proof.verificationReport || null;
  if (!report && typeof proof.verificationReportJson === 'string' && proof.verificationReportJson.trim()) {
    try {
      report = JSON.parse(proof.verificationReportJson);
    } catch {
      report = null;
    }
  }

  // 2. Final AI verificationReport ALWAYS clears any in-flight/analyzing state (Single Source of Truth)
  if (report) {
    const decision = report.decision;
    const isAutoDecision =
      decision === 'auto_approved_lunas' ||
      (!decision && report.riskLevel !== 'high' && report.verdict === 'likely_valid');
    const ownerRevertedToUnpaid =
      memberPaymentStatus === 'unpaid' &&
      (proof.status === 'approved' || Boolean(report.autoApprovedApplied));

    if (isPayer || memberPaymentStatus === 'manually_paid') {
      return {
        status: 'AUTO_PAID',
        isFinal: true,
        isAnalyzing: false,
        isAutoPaid: true,
        isFailed: false,
        needsManualReview: false,
        shouldWaitForVisitorPipeline: false,
      };
    }

    if (isAutoDecision && !ownerRevertedToUnpaid) {
      return {
        status: 'AUTO_PAID',
        isFinal: true,
        isAnalyzing: false,
        isAutoPaid: true,
        isFailed: false,
        needsManualReview: false,
        shouldWaitForVisitorPipeline: false,
      };
    }

    return {
      status: 'PENDING_OWNER_REVIEW',
      isFinal: true,
      isAnalyzing: false,
      isAutoPaid: false,
      isFailed: false,
      needsManualReview: true,
      shouldWaitForVisitorPipeline: false,
    };
  }

  // 3. Member already confirmed paid (manual override or payer)
  if (isPayer || memberPaymentStatus === 'manually_paid') {
    return {
      status: 'AUTO_PAID',
      isFinal: true,
      isAnalyzing: false,
      isAutoPaid: true,
      isFailed: false,
      needsManualReview: false,
      shouldWaitForVisitorPipeline: false,
    };
  }

  // 4. Explicit failure / pending manual reanalysis clears infinite spinner cleanly
  const isActivelyRetryingOrAnalyzingJob =
    proof.aiJobState === 'retrying_auto' || proof.aiJobState === 'analyzing';
  if (
    !isQueueAnalyzing &&
    !proof.aiInProgress &&
    (proof.aiJobState === 'pending_reanalysis' ||
      (!isActivelyRetryingOrAnalyzingJob &&
        (proof.aiHintStatus === 'unavailable' || proof.aiHintStatus === 'rate_limited')))
  ) {
    return {
      status: 'FAILED',
      isFinal: false,
      isAnalyzing: false,
      isAutoPaid: false,
      isFailed: true,
      needsManualReview: true,
      shouldWaitForVisitorPipeline: false,
    };
  }

  // 5. Active local/server AI execution in progress (bounded against stale RTDB flags after reload/disconnect)
  const submittedAt = Number(proof.submittedAt) || 0;
  const elapsedSinceSubmit = submittedAt > 0 ? now - submittedAt : Infinity;
  const isStaleRemoteAnalyzing =
    !isQueueAnalyzing &&
    !proof.aiInProgress &&
    (proof.aiJobState === 'analyzing' || proof.aiJobState === 'retrying_auto') &&
    (elapsedSinceSubmit < 0 || elapsedSinceSubmit >= staleTimeoutMs);

  if (isStaleRemoteAnalyzing) {
    return {
      status: 'FAILED',
      isFinal: false,
      isAnalyzing: false,
      isAutoPaid: false,
      isFailed: true,
      needsManualReview: true,
      shouldWaitForVisitorPipeline: false,
    };
  }

  if (
    isQueueAnalyzing ||
    proof.aiInProgress ||
    proof.aiJobState === 'analyzing' ||
    proof.aiJobState === 'retrying_auto'
  ) {
    return {
      status: 'ANALYZING',
      isFinal: false,
      isAnalyzing: true,
      isAutoPaid: false,
      isFailed: false,
      needsManualReview: false,
      shouldWaitForVisitorPipeline: false,
    };
  }

  // 6. Freshly uploaded proof within visitor AI pipeline grace window: wait instead of running a duplicate AI call
  if (
    proof.aiHintStatus === 'not_requested' &&
    submittedAt > 0 &&
    elapsedSinceSubmit >= 0 &&
    elapsedSinceSubmit < graceWindowMs
  ) {
    return {
      status: 'ANALYZING',
      isFinal: false,
      isAnalyzing: true,
      isAutoPaid: false,
      isFailed: false,
      needsManualReview: false,
      shouldWaitForVisitorPipeline: true,
    };
  }

  // 7. Pending owner queue / fallback analysis
  return {
    status: 'PENDING',
    isFinal: false,
    isAnalyzing: false,
    isAutoPaid: false,
    isFailed: false,
    needsManualReview: true,
    shouldWaitForVisitorPipeline: false,
  };
}



