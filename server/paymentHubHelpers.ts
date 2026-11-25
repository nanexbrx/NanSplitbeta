import crypto from 'node:crypto';

export const SHARE_TOKEN_REGEX = /^[A-Za-z0-9_-]{32,64}$/;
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
