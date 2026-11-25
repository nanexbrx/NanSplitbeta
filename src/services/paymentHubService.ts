import {
  doc,
  getDoc,
  onSnapshot,
  writeBatch,
  collection,
  getDocs,
  deleteDoc,
} from 'firebase/firestore';
import {
  getDatabase,
  ref as rtdbRef,
  get as rtdbGet,
  set as rtdbSet,
  update as rtdbUpdate,
  remove as rtdbRemove,
  type Database,
} from 'firebase/database';
import {
  db,
  rtdb,
  firebaseApp,
  firebaseProjectId,
  rtdbDatabaseUrl,
  FirebaseService,
  OperationType,
  handleFirestoreError,
  getOptionalAppCheckToken,
  sanitizeForFirestore,
} from './firebase';
import { StorageService } from './storage';
import {
  ReceiptImageStore,
  compressImageToJpegLimit,
  MAX_STORAGE_IMAGE_BYTES,
} from './receiptImageStore';
import { calculateSessionBill } from './calculationEngine';
import { DEFAULT_PUBLIC_HUB_ORIGIN, isAiStudioPreviewHost } from '../utils/hubRoute';
import {
  BillSession,
  PaymentStatus,
  ProofReviewStatus,
  PublicHubMemberSummary,
  PublicHubReceiptMeta,
  PublicMemberPaymentDetail,
  PublicPaymentHubSummary,
  TransferProofAiHint,
  TransferProofSubmission,
} from '../types';

const PAYMENT_HUBS_COLLECTION = 'payment_hubs';
const PROOF_SLOTS = ['slot_1', 'slot_2', 'slot_3'] as const;

// Bounded in-memory caches to keep RTDB reads one-shot & bandwidth minimal on Spark
const receiptImageCache = new Map<string, string>();
const proofImageCache = new Map<string, string>();

function setBoundedCache(cache: Map<string, string>, key: string, val: string, maxEntries = 60) {
  if (cache.has(key)) {
    cache.delete(key);
  }
  cache.set(key, val);
  if (cache.size > maxEntries) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }
}

export function generateShareToken(): string {
  const bytes = new Uint8Array(24); // 24 bytes => 32 base64url characters (^[A-Za-z0-9_-]{32,64}$)
  crypto.getRandomValues(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function generateProofId(): string {
  const bytes = new Uint8Array(18); // 24 base64url characters
  crypto.getRandomValues(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const suffix = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `prf_${suffix}`;
}

export function getConfiguredPublicHubOrigin(
  hostnameOverride?: string,
  envOriginOverride?: string
): string | null {
  const configured =
    envOriginOverride ??
    (typeof import.meta !== 'undefined'
      ? (import.meta as any).env?.VITE_PUBLIC_HUB_ORIGIN
      : undefined);
  const trimmed = configured ? String(configured).trim().replace(/\/+$/, '') : '';
  if (trimmed && /^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  const host = (
    hostnameOverride ?? (typeof window !== 'undefined' ? window.location.hostname : '')
  ).trim();
  if (isAiStudioPreviewHost(host)) {
    return DEFAULT_PUBLIC_HUB_ORIGIN;
  }
  return null;
}

export function buildPublicHubUrl(shareToken: string, originOverride?: string | null): string {
  const cleanOrigin = originOverride ? String(originOverride).replace(/\/+$/, '') : '';
  if (cleanOrigin) return `${cleanOrigin}/?hub=${encodeURIComponent(shareToken)}`;
  const configuredOrigin = getConfiguredPublicHubOrigin();
  if (configuredOrigin) return `${configuredOrigin}/?hub=${encodeURIComponent(shareToken)}`;
  if (typeof window === 'undefined') return `/?hub=${encodeURIComponent(shareToken)}`;
  return `${window.location.origin}/?hub=${encodeURIComponent(shareToken)}`;
}

export interface PublicOriginStatus {
  isDevPreviewHost: boolean;
  suggestedPublicOrigin: string | null;
  isSuggestedPublicOriginLive: boolean;
}

const PENDING_TOKEN_PREFIX = 'nansplit_pending_hub_';
const inFlightPublishPromises = new Map<string, Promise<BillSession>>();
const pendingShareTokensMemory = new Map<string, string>();

export function withTimeout<T>(promise: Promise<T>, ms: number, stageLabel: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err: any = new Error(
        `Proses "${stageLabel}" melewati batas waktu (${Math.round(ms / 1000)} detik). Periksa koneksi internet atau status Firebase.`
      );
      err.code = 'deadline-exceeded';
      reject(err);
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 15000,
  stageLabel = 'koneksi ke server'
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      const timeoutErr: any = new Error(
        `Permintaan ${stageLabel} melewati batas waktu (${Math.round(timeoutMs / 1000)} detik).`
      );
      timeoutErr.code = 'deadline-exceeded';
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

const RTDB_REACHABLE_CACHE_TTL_MS = 60_000;
let cachedActiveRtdb: Database | null = null;
let cachedActiveRtdbAt = 0;
let inFlightRtdbProbe: Promise<Database> | null = null;

async function probeRtdbEndpoint(
  baseUrl: string,
  timeoutMs = 3500
): Promise<'ok' | 'not-found' | 'network-error'> {
  if (typeof fetch !== 'function') return 'network-error';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const cleanBase = baseUrl.replace(/\/+$/, '');
    const resp = await fetch(`${cleanBase}/.json?shallow=true`, {
      method: 'GET',
      mode: 'cors',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (resp.status === 404) {
      return 'not-found';
    }
    // 200 (readable), 401 (auth required), 403 (forbidden) all prove an active RTDB exists
    return 'ok';
  } catch {
    return 'network-error';
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveActiveRtdb(): Promise<Database> {
  if (
    cachedActiveRtdb &&
    Date.now() - cachedActiveRtdbAt < RTDB_REACHABLE_CACHE_TTL_MS
  ) {
    return cachedActiveRtdb;
  }
  if (inFlightRtdbProbe) {
    return inFlightRtdbProbe;
  }

  inFlightRtdbProbe = (async (): Promise<Database> => {
    // 1. Probe configured RTDB URL first
    const primaryStatus = await probeRtdbEndpoint(rtdbDatabaseUrl, 3500);
    if (primaryStatus === 'ok') {
      cachedActiveRtdb = rtdb;
      cachedActiveRtdbAt = Date.now();
      return rtdb;
    }
    if (primaryStatus === 'network-error') {
      // Fall back to default SDK instance when offline/fetch blocked rather than falsely claiming 404
      return rtdb;
    }

    // 2. Primary returned HTTP 404 — auto-discover standard Spark regions in case RTDB was created elsewhere
    const candidateUrls = [
      `https://${firebaseProjectId}-default-rtdb.firebaseio.com`,
      `https://${firebaseProjectId}-default-rtdb.europe-west1.firebasedatabase.app`,
      `https://${firebaseProjectId}-default-rtdb.asia-southeast1.firebasedatabase.app`,
      `https://${firebaseProjectId}.firebaseio.com`,
    ].filter((u) => u.replace(/\/+$/, '') !== rtdbDatabaseUrl.replace(/\/+$/, ''));

    const candidateResults = await Promise.all(
      candidateUrls.map(async (url) => ({
        url,
        status: await probeRtdbEndpoint(url, 3500),
      }))
    );

    const activeCandidate = candidateResults.find((r) => r.status === 'ok');
    if (activeCandidate) {
      const discoveredDb = getDatabase(firebaseApp, activeCandidate.url);
      cachedActiveRtdb = discoveredDb;
      cachedActiveRtdbAt = Date.now();
      return discoveredDb;
    }

    // 3. All regions returned HTTP 404 — fail fast (<2s) instead of waiting 12s for WebSocket retries
    const err: any = new Error(
      `Firebase Realtime Database belum dibuat atau diaktifkan untuk project "${firebaseProjectId}" (HTTP 404 Not Found). ` +
        `Aktifkan di https://console.firebase.google.com/project/${firebaseProjectId}/database (Spark gratis) lalu pasang database.rules.json.`
    );
    err.code = 'rtdb/not-found';
    throw err;
  })();

  try {
    return await inFlightRtdbProbe;
  } finally {
    inFlightRtdbProbe = null;
  }
}

export function formatPaymentHubError(err: any, stageContext?: string): string {
  const code = String(err?.code || '').trim();
  const rawMessage = String(err?.message || '').trim();
  const lower = rawMessage.toLowerCase();
  const prefix =
    stageContext && !rawMessage.startsWith(`${stageContext}:`) ? `${stageContext}: ` : '';

  if (code === 'rtdb/not-found') {
    const suffix = rawMessage.includes('rtdb/not-found') ? '' : ' (rtdb/not-found)';
    return `${prefix}${rawMessage}${suffix}`;
  }
  if (
    code === 'permission-denied' ||
    code === 'PERMISSION_DENIED' ||
    lower.includes('permission_denied') ||
    rawMessage.includes('Missing or insufficient permissions')
  ) {
    return `${prefix}Akses Firebase ditolak (${code || 'permission-denied'}). Pastikan Anda login dengan akun Google pemilik dan aturan Firestore + Realtime Database telah dipasang. Detail: ${rawMessage}`;
  }
  if (code === 'unauthenticated' || code === 'auth/user-token-expired' || code === 'auth/id-token-expired') {
    return `${prefix}Sesi login Google tidak valid atau kedaluwarsa (${code}). Silakan login ulang dengan Google.`;
  }
  if (code === 'auth/admin-restricted-operation' || code === 'auth/operation-not-allowed') {
    return `${prefix}Autentikasi pengunjung anonim (Anonymous Auth) belum diaktifkan di Firebase Console (${code}).`;
  }
  if (code === 'deadline-exceeded') {
    return `${prefix}${rawMessage || 'Koneksi ke Firebase melewati batas waktu. Pastikan Realtime Database sudah aktif di Firebase Console.'}`;
  }
  if (code === 'unavailable') {
    return `${prefix}Layanan Firebase sedang tidak dapat dijangkau (unavailable). Periksa koneksi internet Anda. Detail: ${rawMessage}`;
  }
  if (code === 'failed-precondition') {
    return `${prefix}Kondisi database belum terpenuhi (failed-precondition). Detail: ${rawMessage}`;
  }

  if (code && rawMessage && !rawMessage.includes(code)) {
    return `${prefix}${rawMessage} (${code})`;
  }
  return `${prefix}${rawMessage || 'Terjadi kesalahan saat memproses Payment Hub.'}`;
}

export function getOrCreatePendingShareToken(sessionId: string): string {
  const mem = pendingShareTokensMemory.get(sessionId);
  if (mem) return mem;
  try {
    const stored = sessionStorage.getItem(`${PENDING_TOKEN_PREFIX}${sessionId}`);
    if (stored && /^[A-Za-z0-9_-]{32,64}$/.test(stored)) {
      pendingShareTokensMemory.set(sessionId, stored);
      return stored;
    }
  } catch {}
  const fresh = generateShareToken();
  pendingShareTokensMemory.set(sessionId, fresh);
  try {
    sessionStorage.setItem(`${PENDING_TOKEN_PREFIX}${sessionId}`, fresh);
  } catch {}
  return fresh;
}

export function clearPendingShareToken(sessionId: string): void {
  pendingShareTokensMemory.delete(sessionId);
  try {
    sessionStorage.removeItem(`${PENDING_TOKEN_PREFIX}${sessionId}`);
  } catch {}
}

async function computeSha256Hex(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function sanitizeAiHintForRtdb(raw: TransferProofAiHint | null | undefined): TransferProofAiHint | null {
  if (!raw || typeof raw !== 'object') return null;
  const cleaned: TransferProofAiHint = {};
  if (typeof raw.detectedAmount === 'number' && Number.isFinite(raw.detectedAmount)) {
    cleaned.detectedAmount = Math.round(raw.detectedAmount);
  }
  if (typeof raw.detectedSender === 'string' && raw.detectedSender.trim()) {
    cleaned.detectedSender = raw.detectedSender.trim().slice(0, 120);
  }
  if (typeof raw.detectedBankOrWallet === 'string' && raw.detectedBankOrWallet.trim()) {
    cleaned.detectedBankOrWallet = raw.detectedBankOrWallet.trim().slice(0, 80);
  }
  if (typeof raw.detectedTimestamp === 'string' && raw.detectedTimestamp.trim()) {
    cleaned.detectedTimestamp = raw.detectedTimestamp.trim().slice(0, 80);
  }
  if (raw.confidence === 'high' || raw.confidence === 'medium' || raw.confidence === 'low') {
    cleaned.confidence = raw.confidence;
  }
  if (typeof raw.notes === 'string' && raw.notes.trim()) {
    cleaned.notes = raw.notes.trim().slice(0, 200);
  }
  return Object.keys(cleaned).length > 0 ? cleaned : null;
}

async function syncHubRegistryAndReceiptsToRtdb(
  session: BillSession,
  ownerUid: string,
  shareToken: string,
  isActive: boolean,
  fallbackReceiptDataUrls?: Map<string, { dataUrl: string; sizeBytes: number }>
): Promise<{ imageMap: Map<string, boolean>; warnings: string[] }> {
  const imageMap = new Map<string, boolean>();
  const warnings: string[] = [];
  const now = Date.now();

  const membersMap: Record<string, true> = {};
  (session.members || []).slice(0, 20).forEach((m, idx) => {
    const safeId = sanitizeDocId(m?.id, `mem_${idx + 1}`, 80);
    membersMap[safeId] = true;
  });
  if (Object.keys(membersMap).length === 0) {
    throw new Error('Tambahkan minimal 1 anggota sebelum mengaktifkan Payment Hub.');
  }

  const activeRtdb = await resolveActiveRtdb().catch((err) => {
    throw new Error(formatPaymentHubError(err, 'Realtime Database'));
  });

  // 1. Update hub_registry/{ownerUid}/{shareToken} first so RTDB rules know active status & valid member IDs
  const registryRef = rtdbRef(activeRtdb, `hub_registry/${ownerUid}/${shareToken}`);
  await withTimeout(
    rtdbSet(registryRef, {
      isActive,
      sessionId: session.id,
      updatedAt: now,
      members: membersMap,
    }),
    12000,
    'menyimpan registri Payment Hub ke Realtime Database'
  ).catch((err) => {
    throw new Error(formatPaymentHubError(err, 'Realtime Database'));
  });

  // 2. Upload compressed <= 200 KB JPEG receipt images to hub_receipts/{ownerUid}/{shareToken}/{receiptId}
  const receipts = (session.receipts || []).slice(0, 15);
  const activeReceiptIds = new Set<string>();

  for (const rec of receipts) {
    if (!/^rec_[A-Za-z0-9_-]{1,76}$/.test(rec.id)) {
      imageMap.set(rec.id, false);
      continue;
    }
    activeReceiptIds.add(rec.id);
    const receiptNodeRef = rtdbRef(activeRtdb, `hub_receipts/${ownerUid}/${shareToken}/${rec.id}`);

    try {
      const localBlob = await withTimeout(
        ReceiptImageStore.getReceiptImageBlob(rec.id),
        4000,
        'baca cache foto struk'
      );

      if (localBlob) {
        const compressed = await withTimeout(
          compressImageToJpegLimit(localBlob, MAX_STORAGE_IMAGE_BYTES),
          10000,
          `kompresi foto struk ${rec.name || rec.id}`
        );
        if (
          compressed.sizeBytes > MAX_STORAGE_IMAGE_BYTES ||
          !compressed.dataUrl.startsWith('data:image/jpeg;base64,') ||
          compressed.dataUrl.length > 285000
        ) {
          throw new Error('Hasil kompresi JPEG melebihi batas 200 KB.');
        }

        await withTimeout(
          rtdbSet(receiptNodeRef, {
            receiptId: rec.id,
            dataUrl: compressed.dataUrl,
            mimeType: 'image/jpeg',
            sizeBytes: compressed.sizeBytes,
            updatedAt: now,
          }),
          12000,
          `mengunggah foto struk ${rec.name || rec.id}`
        );
        setBoundedCache(
          receiptImageCache,
          `${ownerUid}:${shareToken}:${rec.id}:${now}`,
          compressed.dataUrl
        );
        imageMap.set(rec.id, true);
        continue;
      }

      const carriedOver = fallbackReceiptDataUrls?.get(rec.id);
      if (carriedOver && carriedOver.dataUrl.startsWith('data:image/jpeg;base64,')) {
        await withTimeout(
          rtdbSet(receiptNodeRef, {
            receiptId: rec.id,
            dataUrl: carriedOver.dataUrl,
            mimeType: 'image/jpeg',
            sizeBytes: carriedOver.sizeBytes,
            updatedAt: now,
          }),
          12000,
          `menyalin foto struk ${rec.name || rec.id}`
        );
        imageMap.set(rec.id, true);
        continue;
      }

      if (rec.hasReceiptImage || rec.imageUrl) {
        const existingSnap = await withTimeout(
          rtdbGet(receiptNodeRef),
          8000,
          `periksa foto struk ${rec.name || rec.id}`
        );
        imageMap.set(rec.id, existingSnap.exists());
      } else {
        imageMap.set(rec.id, false);
      }
    } catch (err: any) {
      imageMap.set(rec.id, false);
      warnings.push(
        formatPaymentHubError(err, `Foto struk "${rec.name || rec.merchantName || rec.id}"`)
      );
    }
  }

  return { imageMap, warnings };
}

function boundUtf8(input: string, maxLen: number): string {
  if (!input || maxLen <= 0) return '';
  let result = '';
  let units = 0;
  for (const ch of input) {
    const nextUnits = units + ch.length;
    if (nextUnits > maxLen) break;
    result += ch;
    units = nextUnits;
  }
  return result;
}

function nonEmptyBounded(val: unknown, fallback: string, maxLen: number): string {
  const s = typeof val === 'string' ? val.trim() : typeof val === 'number' ? String(val) : '';
  return boundUtf8(s || fallback, maxLen);
}

function boundedStr(val: unknown, fallback: string, maxLen: number): string {
  const s = typeof val === 'string' ? val.trim() : typeof val === 'number' ? String(val) : '';
  return boundUtf8(s || fallback, maxLen);
}

function optionalNonEmptyStr(val: unknown, maxLen: number): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (!trimmed) return undefined;
  const bounded = boundUtf8(trimmed, maxLen);
  return bounded || undefined;
}

function sanitizeDocId(val: unknown, fallback: string, maxLen: number): string {
  const raw = typeof val === 'string' ? val.trim() : typeof val === 'number' ? String(val) : '';
  const cleaned = raw.replace(/[/\\.\[\]#$\s]+/g, '_').replace(/^_+|_+$/g, '');
  return boundUtf8(cleaned || fallback, maxLen);
}

function noNegZero(n: number): number {
  return n === 0 ? 0 : n;
}

function finiteNonNeg(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? noNegZero(n) : 0;
}

function finiteNum(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) ? noNegZero(n) : 0;
}

function finiteRoundedNonNeg(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) ? noNegZero(Math.max(0, Math.round(n))) : 0;
}

function finitePositiveInt(val: unknown, fallback: number): number {
  const n = Number(val);
  if (Number.isFinite(n) && n > 0) {
    return Math.trunc(n);
  }
  return Math.trunc(fallback);
}

function normalizePaymentStatus(val: unknown): PaymentStatus {
  if (val === 'manually_paid' || val === 'qr_generated' || val === 'unpaid') {
    return val;
  }
  return 'unpaid';
}

function hasExactRuleKeys(
  obj: Record<string, any>,
  required: string[],
  allowed: string[]
): boolean {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const keys = Object.keys(obj);
  return required.every((k) => keys.includes(k)) && keys.every((k) => allowed.includes(k));
}

function isOptStr(val: unknown, maxLen: number): boolean {
  return val === undefined || val === null || (typeof val === 'string' && val.length <= maxLen);
}

function isOptNum(val: unknown): boolean {
  return val === undefined || val === null || (typeof val === 'number' && Number.isFinite(val));
}

function isSafeDocIdSegment(val: unknown, maxLen: number): boolean {
  return typeof val === 'string' && val.length >= 1 && val.length <= maxLen && !val.includes('/');
}

export function validateHubPayloadsLocally(
  hubSummary: PublicPaymentHubSummary,
  memberDetails: PublicMemberPaymentDetail[]
): string[] {
  const errors: string[] = [];
  const hubReq = [
    'shareToken', 'sessionId', 'ownerUid', 'sessionName', 'date', 'currency',
    'grandTotal', 'isActive', 'membersSummary', 'receiptsMeta',
    'bankAccounts', 'eWallets', 'hasQris', 'createdAt', 'updatedAt',
  ];
  const hubAllowed = [...hubReq, 'location', 'payerMemberId', 'payerName', 'qrisMerchantName'];
  if (!hasExactRuleKeys(hubSummary as any, hubReq, hubAllowed)) {
    errors.push('hubSummary memiliki key wajib yang hilang atau key tambahan terlarang');
  }
  if (!/^[A-Za-z0-9_-]{32,64}$/.test(hubSummary.shareToken || '')) {
    errors.push('hubSummary.shareToken tidak valid');
  }
  if (!isSafeDocIdSegment(hubSummary.sessionId, 100)) {
    errors.push('hubSummary.sessionId tidak valid atau > 100 karakter');
  }
  if (!hubSummary.ownerUid || typeof hubSummary.ownerUid !== 'string' || hubSummary.ownerUid.length > 128) {
    errors.push('hubSummary.ownerUid kosong atau > 128 karakter');
  }
  if (typeof hubSummary.sessionName !== 'string' || hubSummary.sessionName.length > 200) {
    errors.push('hubSummary.sessionName tidak valid atau > 200 karakter');
  }
  if (!isOptStr(hubSummary.location, 200)) errors.push('hubSummary.location > 200 karakter');
  if (typeof hubSummary.date !== 'string' || hubSummary.date.length > 40) {
    errors.push('hubSummary.date tidak valid atau > 40 karakter');
  }
  if (!hubSummary.currency || typeof hubSummary.currency !== 'string' || hubSummary.currency.length > 12) {
    errors.push('hubSummary.currency kosong atau > 12 karakter');
  }
  if (typeof hubSummary.grandTotal !== 'number' || !Number.isFinite(hubSummary.grandTotal) || hubSummary.grandTotal < 0) {
    errors.push('hubSummary.grandTotal harus angka >= 0');
  }
  if (typeof hubSummary.isActive !== 'boolean') errors.push('hubSummary.isActive bukan boolean');
  if (!isOptStr(hubSummary.payerMemberId, 80)) errors.push('hubSummary.payerMemberId > 80 karakter');
  if (!isOptStr(hubSummary.payerName, 100)) errors.push('hubSummary.payerName > 100 karakter');
  if (typeof hubSummary.hasQris !== 'boolean') errors.push('hubSummary.hasQris bukan boolean');
  if (!isOptStr(hubSummary.qrisMerchantName, 120)) errors.push('hubSummary.qrisMerchantName > 120 karakter');
  if (typeof hubSummary.createdAt !== 'number' || !Number.isFinite(hubSummary.createdAt)) errors.push('hubSummary.createdAt bukan angka');
  if (typeof hubSummary.updatedAt !== 'number' || !Number.isFinite(hubSummary.updatedAt)) errors.push('hubSummary.updatedAt bukan angka');

  if (!Array.isArray(hubSummary.membersSummary) || hubSummary.membersSummary.length > 20) {
    errors.push('hubSummary.membersSummary tidak valid atau > 20 anggota');
  } else {
    for (let i = 0; i < hubSummary.membersSummary.length; i++) {
      const m = hubSummary.membersSummary[i];
      if (!hasExactRuleKeys(m as any, ['memberId', 'name', 'color', 'finalTotal', 'paymentStatus', 'isPayer'], ['memberId', 'name', 'color', 'finalTotal', 'paymentStatus', 'isPayer'])) {
        errors.push(`membersSummary[${i}] key tidak cocok`);
      }
      if (!isSafeDocIdSegment(m.memberId, 80)) errors.push(`membersSummary[${i}].memberId tidak valid`);
      if (!m.name || typeof m.name !== 'string' || m.name.length > 100) errors.push(`membersSummary[${i}].name tidak valid`);
      if (!m.color || typeof m.color !== 'string' || m.color.length > 32) errors.push(`membersSummary[${i}].color tidak valid`);
      if (typeof m.finalTotal !== 'number' || !Number.isFinite(m.finalTotal) || m.finalTotal < 0) {
        errors.push(`membersSummary[${i}].finalTotal tidak valid`);
      }
      if (!['unpaid', 'qr_generated', 'manually_paid'].includes(m.paymentStatus)) {
        errors.push(`membersSummary[${i}].paymentStatus tidak valid`);
      }
      if (typeof m.isPayer !== 'boolean') errors.push(`membersSummary[${i}].isPayer bukan boolean`);
    }
  }

  if (!Array.isArray(hubSummary.receiptsMeta) || hubSummary.receiptsMeta.length > 15) {
    errors.push('hubSummary.receiptsMeta tidak valid atau > 15 struk');
  } else {
    for (let i = 0; i < hubSummary.receiptsMeta.length; i++) {
      const r = hubSummary.receiptsMeta[i];
      if (!hasExactRuleKeys(r as any, ['receiptId', 'name', 'merchantName', 'date', 'grandTotal', 'hasImage'], ['receiptId', 'name', 'merchantName', 'date', 'grandTotal', 'hasImage'])) {
        errors.push(`receiptsMeta[${i}] key tidak cocok`);
      }
      if (!isSafeDocIdSegment(r.receiptId, 80)) errors.push(`receiptsMeta[${i}].receiptId tidak valid`);
      if (typeof r.name !== 'string' || r.name.length > 160) errors.push(`receiptsMeta[${i}].name tidak valid`);
      if (typeof r.merchantName !== 'string' || r.merchantName.length > 160) errors.push(`receiptsMeta[${i}].merchantName tidak valid`);
      if (typeof r.date !== 'string' || r.date.length > 40) errors.push(`receiptsMeta[${i}].date tidak valid`);
      if (typeof r.grandTotal !== 'number' || !Number.isFinite(r.grandTotal) || r.grandTotal < 0) errors.push(`receiptsMeta[${i}].grandTotal tidak valid`);
      if (typeof r.hasImage !== 'boolean') errors.push(`receiptsMeta[${i}].hasImage bukan boolean`);
    }
  }

  if (!Array.isArray(hubSummary.bankAccounts) || hubSummary.bankAccounts.length > 10) {
    errors.push('hubSummary.bankAccounts tidak valid atau > 10');
  } else {
    for (let i = 0; i < hubSummary.bankAccounts.length; i++) {
      const b = hubSummary.bankAccounts[i];
      if (!hasExactRuleKeys(b as any, ['id', 'bankName', 'accountNumber', 'accountHolder'], ['id', 'bankName', 'accountNumber', 'accountHolder', 'isDefault'])) {
        errors.push(`bankAccounts[${i}] key tidak cocok`);
      }
      if (!b.id || b.id.length > 80 || !b.bankName || b.bankName.length > 80 || !b.accountNumber || b.accountNumber.length > 80 || !b.accountHolder || b.accountHolder.length > 120) {
        errors.push(`bankAccounts[${i}] memiliki field kosong atau melebihi batas panjang`);
      }
      if (b.isDefault !== undefined && b.isDefault !== null && typeof b.isDefault !== 'boolean') {
        errors.push(`bankAccounts[${i}].isDefault bukan boolean`);
      }
    }
  }

  if (!Array.isArray(hubSummary.eWallets) || hubSummary.eWallets.length > 10) {
    errors.push('hubSummary.eWallets tidak valid atau > 10');
  } else {
    for (let i = 0; i < hubSummary.eWallets.length; i++) {
      const w = hubSummary.eWallets[i];
      if (!hasExactRuleKeys(w as any, ['id', 'walletType', 'accountNumber', 'accountHolder'], ['id', 'walletType', 'accountNumber', 'accountHolder', 'isDefault'])) {
        errors.push(`eWallets[${i}] key tidak cocok`);
      }
      if (!w.id || w.id.length > 80 || !w.walletType || w.walletType.length > 80 || !w.accountNumber || w.accountNumber.length > 80 || !w.accountHolder || w.accountHolder.length > 120) {
        errors.push(`eWallets[${i}] memiliki field kosong atau melebihi batas panjang`);
      }
      if (w.isDefault !== undefined && w.isDefault !== null && typeof w.isDefault !== 'boolean') {
        errors.push(`eWallets[${i}].isDefault bukan boolean`);
      }
    }
  }

  const detailReq = [
    'shareToken', 'sessionId', 'ownerUid', 'memberId', 'memberName',
    'color', 'isPayer', 'finalTotal', 'paymentStatus', 'receiptBreakdowns', 'updatedAt',
  ];
  const detailAllowed = [
    ...detailReq, 'qrisPayload', 'totalItemSubtotal', 'totalTax', 'totalService', 'totalDiscount', 'totalFees',
  ];
  const rbReq = [
    'receiptId', 'receiptName', 'merchantName', 'items',
    'itemSubtotal', 'taxShare', 'serviceShare', 'discountShare',
    'totalDiscount', 'feeShare', 'netTotal',
  ];
  const rbAllowed = [...rbReq, 'personalDiscount', 'chargeShares'];
  const biReq = ['itemId', 'itemName', 'quantity', 'unitPrice', 'portions', 'totalPortions', 'amount', 'isShared'];
  const biAllowed = [...biReq, 'memberQuantity'];

  for (let i = 0; i < memberDetails.length; i++) {
    const d = memberDetails[i];
    if (!hasExactRuleKeys(d as any, detailReq, detailAllowed)) {
      errors.push(`memberDetails[${i}] key tidak cocok`);
    }
    if (d.shareToken !== hubSummary.shareToken) errors.push(`memberDetails[${i}].shareToken mismatch`);
    if (d.sessionId !== hubSummary.sessionId) errors.push(`memberDetails[${i}].sessionId mismatch`);
    if (d.ownerUid !== hubSummary.ownerUid) errors.push(`memberDetails[${i}].ownerUid mismatch`);
    if (!isSafeDocIdSegment(d.memberId, 80)) errors.push(`memberDetails[${i}].memberId tidak valid`);
    if (!d.memberName || typeof d.memberName !== 'string' || d.memberName.length > 100) errors.push(`memberDetails[${i}].memberName tidak valid`);
    if (!d.color || typeof d.color !== 'string' || d.color.length > 32) errors.push(`memberDetails[${i}].color tidak valid`);
    if (typeof d.isPayer !== 'boolean') errors.push(`memberDetails[${i}].isPayer bukan boolean`);
    if (typeof d.finalTotal !== 'number' || !Number.isFinite(d.finalTotal) || d.finalTotal < 0) {
      errors.push(`memberDetails[${i}].finalTotal tidak valid`);
    }
    if (!['unpaid', 'qr_generated', 'manually_paid'].includes(d.paymentStatus)) {
      errors.push(`memberDetails[${i}].paymentStatus tidak valid`);
    }
    if (!isOptStr(d.qrisPayload, 1024)) {
      errors.push(`memberDetails[${i}].qrisPayload melebihi 1024 karakter`);
    }
    if (!isOptNum(d.totalItemSubtotal) || !isOptNum(d.totalTax) || !isOptNum(d.totalService) || !isOptNum(d.totalDiscount) || !isOptNum(d.totalFees)) {
      errors.push(`memberDetails[${i}] field total bukan angka`);
    }
    if (typeof d.updatedAt !== 'number' || !Number.isFinite(d.updatedAt)) errors.push(`memberDetails[${i}].updatedAt bukan angka`);

    if (!Array.isArray(d.receiptBreakdowns) || d.receiptBreakdowns.length > 15) {
      errors.push(`memberDetails[${i}].receiptBreakdowns tidak valid atau > 15`);
      continue;
    }
    for (let j = 0; j < d.receiptBreakdowns.length; j++) {
      const rb = d.receiptBreakdowns[j];
      if (!hasExactRuleKeys(rb as any, rbReq, rbAllowed)) {
        errors.push(`memberDetails[${i}].receiptBreakdowns[${j}] key tidak cocok`);
      }
      if (!isSafeDocIdSegment(rb.receiptId, 80)) {
        errors.push(`memberDetails[${i}].receiptBreakdowns[${j}].receiptId tidak valid`);
      }
      if (typeof rb.receiptName !== 'string' || rb.receiptName.length > 160) {
        errors.push(`memberDetails[${i}].receiptBreakdowns[${j}].receiptName tidak valid`);
      }
      if (typeof rb.merchantName !== 'string' || rb.merchantName.length > 160) {
        errors.push(`memberDetails[${i}].receiptBreakdowns[${j}].merchantName tidak valid`);
      }
      if (
        typeof rb.itemSubtotal !== 'number' || !Number.isFinite(rb.itemSubtotal) || rb.itemSubtotal < 0 ||
        typeof rb.taxShare !== 'number' || !Number.isFinite(rb.taxShare) || rb.taxShare < 0 ||
        typeof rb.serviceShare !== 'number' || !Number.isFinite(rb.serviceShare) || rb.serviceShare < 0 ||
        typeof rb.discountShare !== 'number' || !Number.isFinite(rb.discountShare) || rb.discountShare < 0 ||
        !isOptNum(rb.personalDiscount) ||
        typeof rb.totalDiscount !== 'number' || !Number.isFinite(rb.totalDiscount) || rb.totalDiscount < 0 ||
        typeof rb.feeShare !== 'number' || !Number.isFinite(rb.feeShare) ||
        typeof rb.netTotal !== 'number' || !Number.isFinite(rb.netTotal) || rb.netTotal < 0
      ) {
        errors.push(`memberDetails[${i}].receiptBreakdowns[${j}] angka tidak valid`);
      }
      if (rb.chargeShares !== undefined && rb.chargeShares !== null && (!Array.isArray(rb.chargeShares) || rb.chargeShares.length > 20)) {
        errors.push(`memberDetails[${i}].receiptBreakdowns[${j}].chargeShares > 20`);
      }
      if (!Array.isArray(rb.items) || rb.items.length > 20) {
        errors.push(`memberDetails[${i}].receiptBreakdowns[${j}].items > 20`);
        continue;
      }
      for (let k = 0; k < rb.items.length; k++) {
        const it = rb.items[k];
        if (!hasExactRuleKeys(it as any, biReq, biAllowed)) {
          errors.push(`memberDetails[${i}].receiptBreakdowns[${j}].items[${k}] key tidak cocok`);
        }
        if (!isSafeDocIdSegment(it.itemId, 80)) {
          errors.push(`items[${k}].itemId tidak valid`);
        }
        if (!it.itemName || typeof it.itemName !== 'string' || it.itemName.length > 200) {
          errors.push(`items[${k}].itemName tidak valid`);
        }
        if (
          typeof it.quantity !== 'number' || !Number.isFinite(it.quantity) ||
          typeof it.unitPrice !== 'number' || !Number.isFinite(it.unitPrice) ||
          typeof it.portions !== 'number' || !Number.isFinite(it.portions) ||
          typeof it.totalPortions !== 'number' || !Number.isFinite(it.totalPortions) ||
          typeof it.amount !== 'number' || !Number.isFinite(it.amount) || it.amount < 0 ||
          typeof it.isShared !== 'boolean' ||
          !isOptNum(it.memberQuantity)
        ) {
          errors.push(`memberDetails[${i}].receiptBreakdowns[${j}].items[${k}] tipe/nilai tidak valid`);
        }
      }
    }
  }
  return errors;
}

export function buildHubAndDetailPayloads(
  session: BillSession,
  ownerUid: string,
  shareToken: string,
  isActive: boolean,
  receiptImageAvailability: Map<string, boolean>,
  existingCreatedAt?: number
): {
  hubSummary: PublicPaymentHubSummary;
  memberDetails: PublicMemberPaymentDetail[];
} {
  const now = finitePositiveInt(Date.now(), 1);
  const methods = StorageService.resolveSessionPaymentMethods(session);
  const calcSession: BillSession = {
    ...session,
    merchantQrisPayload: methods.qrisPayload || undefined,
    includeQris: methods.includeQris,
  };
  const calc = calculateSessionBill(calcSession, { skipQris: !methods.includeQris });

  const payerMember = (session.members || []).find((m) => m.id === session.payerMemberId);

  const membersSummary: PublicHubMemberSummary[] = calc.members.slice(0, 20).map((m, idx) => ({
    memberId: sanitizeDocId(m.memberId, `mem_${idx + 1}`, 80),
    name: nonEmptyBounded(m.memberName, 'Anggota', 100),
    color: nonEmptyBounded(m.color, '#4F46E5', 32),
    finalTotal: finiteRoundedNonNeg(m.finalTotal),
    paymentStatus: normalizePaymentStatus(m.paymentStatus),
    isPayer: Boolean(m.isPayer),
  }));

  // Strict allowlist: NO storagePath, NO imageUrl, NO URLs on receiptsMeta
  const receiptsMeta: PublicHubReceiptMeta[] = (session.receipts || []).slice(0, 15).map((r, idx) => ({
    receiptId: sanitizeDocId(r.id, `rec_${idx + 1}`, 80),
    name: boundedStr(r.name || r.merchantName, 'Struk', 160),
    merchantName: boundedStr(r.merchantName || r.name, 'Merchant', 160),
    date: boundedStr(r.date || session.date, new Date(now).toISOString().slice(0, 10), 40),
    grandTotal: finiteRoundedNonNeg(r.grandTotal || 0),
    hasImage: Boolean(receiptImageAvailability.get(r.id)),
  }));

  const bankAccounts = (methods.bankAccounts || []).slice(0, 10).map((b, idx) => ({
    id: sanitizeDocId(b.id, `bank_${idx + 1}`, 80),
    bankName: nonEmptyBounded(b.bankName, 'Bank', 80),
    accountNumber: nonEmptyBounded(b.accountNumber, '-', 80),
    accountHolder: nonEmptyBounded(b.accountHolder, 'Pemilik', 120),
    ...(typeof b.isDefault === 'boolean' ? { isDefault: b.isDefault } : {}),
  }));

  const eWallets = (methods.eWallets || []).slice(0, 10).map((w, idx) => ({
    id: sanitizeDocId(w.id, `wallet_${idx + 1}`, 80),
    walletType: nonEmptyBounded(w.walletType, 'E-Wallet', 80),
    accountNumber: nonEmptyBounded(w.accountNumber, '-', 80),
    accountHolder: nonEmptyBounded(w.accountHolder, 'Pemilik', 120),
    ...(typeof w.isDefault === 'boolean' ? { isDefault: w.isDefault } : {}),
  }));

  const hasQris = Boolean(methods.includeQris && methods.qrisPayload);
  const safeLocation = optionalNonEmptyStr(session.location, 200);
  const safePayerMemberId = session.payerMemberId
    ? sanitizeDocId(session.payerMemberId, '', 80) || undefined
    : undefined;
  const safePayerName = optionalNonEmptyStr(payerMember?.name, 100);
  const safeQrisMerchantName = hasQris
    ? boundedStr(methods.qrisName || session.merchantQrisName, 'QRIS', 120)
    : undefined;

  const hubSummary: PublicPaymentHubSummary = {
    shareToken,
    sessionId: sanitizeDocId(session.id, `sess_${now}`, 100),
    ownerUid: nonEmptyBounded(ownerUid, ownerUid, 128),
    sessionName: boundedStr(session.name, 'Split Bill', 200),
    ...(safeLocation ? { location: safeLocation } : {}),
    date: boundedStr(session.date, new Date(now).toISOString().slice(0, 10), 40),
    currency: nonEmptyBounded(session.currency, 'IDR', 12),
    grandTotal: finiteRoundedNonNeg(calc.grandTotal),
    isActive: Boolean(isActive),
    ...(safePayerMemberId ? { payerMemberId: safePayerMemberId } : {}),
    ...(safePayerName ? { payerName: safePayerName } : {}),
    membersSummary,
    receiptsMeta,
    bankAccounts,
    eWallets,
    hasQris,
    ...(safeQrisMerchantName ? { qrisMerchantName: safeQrisMerchantName } : {}),
    createdAt: finitePositiveInt(existingCreatedAt || session.paymentHub?.publishedAt, now),
    updatedAt: now,
  };

  const memberDetails: PublicMemberPaymentDetail[] = calc.members.slice(0, 20).map((m, idx) => {
    const safeBreakdowns = m.receiptBreakdowns.slice(0, 15).map((b, rIdx) => {
      const safeReceiptId = sanitizeDocId(b.receiptId, `rec_${rIdx + 1}`, 80);
      const cappedItems = b.items.slice(0, 19);
      if (b.items.length > 19) {
        const rest = b.items.slice(19);
        const restTotal = rest.reduce((s, x) => s + finiteNonNeg(x.amount), 0);
        cappedItems.push({
          itemId: boundUtf8(`more_${safeReceiptId}`, 80),
          itemName: `${rest.length} item lainnya`,
          quantity: 1,
          unitPrice: restTotal,
          portions: 1,
          totalPortions: 1,
          amount: restTotal,
          isShared: false,
          memberQuantity: 1,
        });
      }
      const cleanChargeShares = Array.isArray(b.chargeShares)
        ? b.chargeShares.slice(0, 20).map((cs, csIdx) => ({
            chargeId: sanitizeDocId(cs?.chargeId, `chg_${csIdx + 1}`, 80),
            name: boundedStr(cs?.name, 'Biaya', 120),
            category: cs?.category || 'other_charge',
            type: (cs?.type === 'discount' ? 'discount' : 'charge') as 'discount' | 'charge',
            amount: finiteNum(cs?.amount),
            isInclusive: Boolean(cs?.isInclusive),
          }))
        : undefined;

      return {
        receiptId: safeReceiptId,
        receiptName: boundedStr(b.receiptName || b.merchantName, 'Struk', 160),
        merchantName: boundedStr(b.merchantName, 'Merchant', 160),
        items: cappedItems.map((it, itIdx) => ({
          itemId: sanitizeDocId(it.itemId, `itm_${itIdx + 1}`, 80),
          itemName: nonEmptyBounded(it.itemName, 'Item', 200),
          quantity: finiteNum(it.quantity) || 1,
          unitPrice: finiteNum(it.unitPrice),
          portions: finiteNum(it.portions) || 1,
          totalPortions: finiteNum(it.totalPortions) || 1,
          amount: finiteNonNeg(it.amount),
          isShared: Boolean(it.isShared),
          ...(it.memberQuantity !== undefined && it.memberQuantity !== null
            ? { memberQuantity: finiteNum(it.memberQuantity) }
            : {}),
        })),
        itemSubtotal: finiteNonNeg(b.itemSubtotal),
        taxShare: finiteNonNeg(b.taxShare),
        serviceShare: finiteNonNeg(b.serviceShare),
        discountShare: finiteNonNeg(b.discountShare),
        ...(b.personalDiscount !== undefined && b.personalDiscount !== null
          ? { personalDiscount: finiteNonNeg(b.personalDiscount) }
          : {}),
        totalDiscount: finiteNonNeg(b.totalDiscount),
        feeShare: finiteNum(b.feeShare),
        ...(cleanChargeShares ? { chargeShares: cleanChargeShares } : {}),
        netTotal: finiteNonNeg(b.netTotal),
      };
    });

    const safeQris =
      hasQris && typeof m.qrisPayload === 'string' && m.qrisPayload.length > 0 && m.qrisPayload.length <= 1024
        ? m.qrisPayload
        : undefined;

    return {
      shareToken,
      sessionId: hubSummary.sessionId,
      ownerUid: hubSummary.ownerUid,
      memberId: sanitizeDocId(m.memberId, `mem_${idx + 1}`, 80),
      memberName: nonEmptyBounded(m.memberName, 'Anggota', 100),
      color: nonEmptyBounded(m.color, '#4F46E5', 32),
      isPayer: Boolean(m.isPayer),
      finalTotal: finiteRoundedNonNeg(m.finalTotal),
      paymentStatus: normalizePaymentStatus(m.paymentStatus),
      ...(safeQris ? { qrisPayload: safeQris } : {}),
      receiptBreakdowns: safeBreakdowns,
      totalItemSubtotal: finiteNonNeg(m.totalItemSubtotal),
      totalTax: finiteNonNeg(m.totalTax),
      totalService: finiteNonNeg(m.totalService),
      totalDiscount: finiteNonNeg(m.totalDiscount),
      totalFees: finiteNum(m.totalFees),
      updatedAt: now,
    };
  });

  return {
    hubSummary: sanitizeForFirestore(hubSummary) as PublicPaymentHubSummary,
    memberDetails: sanitizeForFirestore(memberDetails) as PublicMemberPaymentDetail[],
  };
}

async function getOwnerAuthHeaders(extra?: Record<string, string>): Promise<Record<string, string>> {
  const token = await FirebaseService.getIdToken();
  if (!token) {
    throw new Error('Silakan login dengan akun Google terlebih dahulu untuk mengelola Payment Hub.');
  }
  const headers: Record<string, string> = {
    ...(extra || {}),
    Authorization: `Bearer ${token}`,
  };
  const appCheckToken = await getOptionalAppCheckToken();
  if (appCheckToken) {
    headers['X-Firebase-AppCheck'] = appCheckToken;
  }
  return headers;
}

let activeBackgroundHubSyncTimer: ReturnType<typeof setTimeout> | null = null;

export const PaymentHubService = {
  buildPublicHubUrl,
  getConfiguredPublicHubOrigin,

  async checkPublicOriginStatus(): Promise<PublicOriginStatus> {
    if (typeof window === 'undefined') {
      return {
        isDevPreviewHost: false,
        suggestedPublicOrigin: null,
        isSuggestedPublicOriginLive: true,
      };
    }
    const configuredPublicOrigin = getConfiguredPublicHubOrigin();
    const isLocalDevMatch = /^ais-dev-([a-z0-9-]+)\.([a-z0-9-]+)\.run\.app$/i.test(
      window.location.hostname
    );
    if (configuredPublicOrigin) {
      return {
        isDevPreviewHost: isLocalDevMatch || isAiStudioPreviewHost(window.location.hostname),
        suggestedPublicOrigin: configuredPublicOrigin,
        isSuggestedPublicOriginLive: true,
      };
    }
    try {
      const resp = await fetchWithTimeout('/api/public-origin-status', { method: 'GET' }, 4500, 'cek origin publik');
      if (resp.ok) {
        const data = await resp.json();
        return {
          isDevPreviewHost: Boolean(data?.isDevPreviewHost ?? isLocalDevMatch),
          suggestedPublicOrigin:
            typeof data?.suggestedPublicOrigin === 'string' ? data.suggestedPublicOrigin : null,
          isSuggestedPublicOriginLive: Boolean(data?.isSuggestedPublicOriginLive),
        };
      }
    } catch {}
    return {
      isDevPreviewHost: isLocalDevMatch,
      suggestedPublicOrigin: isLocalDevMatch
        ? `https://${window.location.hostname.replace(/^ais-dev-/, 'ais-pre-')}`
        : null,
      isSuggestedPublicOriginLive: false,
    };
  },

  isPublishInFlight(sessionId: string): boolean {
    return inFlightPublishPromises.has(sessionId);
  },

  async publishOrSyncHub(
    session: BillSession,
    options?: {
      isActive?: boolean;
      onStage?: (stageLabel: string) => void;
      onWarning?: (warningMsg: string) => void;
      fallbackReceiptDataUrls?: Map<string, { dataUrl: string; sizeBytes: number }>;
    }
  ): Promise<BillSession> {
    const existingPromise = inFlightPublishPromises.get(session.id);
    if (existingPromise) {
      return existingPromise;
    }

    const runPromise = (async (): Promise<BillSession> => {
      const user = FirebaseService.getCurrentUser();
      if (!user) {
        throw new Error('Login dengan akun Google diperlukan untuk membuat atau memperbarui Payment Hub.');
      }
      if (!session.members || session.members.length === 0) {
        throw new Error('Tambahkan minimal 1 anggota terlebih dahulu sebelum mengaktifkan Payment Hub.');
      }

      options?.onStage?.('Memverifikasi sesi login Google...');
      const idToken = await FirebaseService.getIdToken().catch((err) => {
        throw new Error(formatPaymentHubError(err, 'Verifikasi sesi Google'));
      });
      if (!idToken) {
        throw new Error('Token sesi Google tidak tersedia. Silakan login ulang dengan Google.');
      }

      const existingConfig = session.paymentHub;
      const hasValidExistingToken = Boolean(
        existingConfig?.shareToken && /^[A-Za-z0-9_-]{32,64}$/.test(existingConfig.shareToken)
      );
      const isInitialCreate = !hasValidExistingToken;
      const rawToken = hasValidExistingToken
        ? (existingConfig!.shareToken as string)
        : getOrCreatePendingShareToken(session.id);
      const shareToken = /^[A-Za-z0-9_-]{32,64}$/.test(rawToken)
        ? rawToken
        : generateShareToken();
      const isActive = options?.isActive ?? existingConfig?.isActive ?? true;
      const now = Date.now();

      const sessionWithHub: BillSession = {
        ...session,
        userId: user.uid,
        userEmail: user.email || session.userEmail,
        paymentHub: {
          shareToken,
          isActive,
          publishedAt: existingConfig?.publishedAt || now,
          updatedAt: now,
          lastSyncedAt: now,
        },
        updatedAt: now,
      };

      const hasAnyReceiptMedia = (sessionWithHub.receipts || []).some(
        (r) => Boolean(r.hasReceiptImage || r.imageUrl)
      );
      options?.onStage?.(
        hasAnyReceiptMedia
          ? 'Mengompresi & menyimpan foto struk ke Realtime Database...'
          : 'Menyiapkan registri Payment Hub...'
      );

      const { imageMap, warnings } = await syncHubRegistryAndReceiptsToRtdb(
        sessionWithHub,
        user.uid,
        shareToken,
        isActive,
        options?.fallbackReceiptDataUrls
      );
      if (warnings.length > 0) {
        options?.onWarning?.(warnings[0]);
      }

      options?.onStage?.('Memeriksa data Payment Hub di Firestore...');
      const hubRef = doc(db, PAYMENT_HUBS_COLLECTION, shareToken);
      let existingHubData: any = null;
      if (!isInitialCreate) {
        try {
          const existingHubSnap = await withTimeout(
            getDoc(hubRef),
            10000,
            'memeriksa Payment Hub di Firestore'
          );
          if (existingHubSnap.exists()) {
            existingHubData = existingHubSnap.data();
          }
        } catch (err: any) {
          throw new Error(formatPaymentHubError(err, 'Memeriksa Payment Hub di Firestore'));
        }
      }

      const { hubSummary, memberDetails } = buildHubAndDetailPayloads(
        sessionWithHub,
        user.uid,
        shareToken,
        isActive,
        imageMap,
        existingHubData?.createdAt
      );

      const localValidationErrors = validateHubPayloadsLocally(hubSummary, memberDetails);
      if (localValidationErrors.length > 0) {
        throw new Error(
          `Validasi data Payment Hub lokal gagal sebelum mengirim ke Firestore: ${localValidationErrors.join('; ')}`
        );
      }

      options?.onStage?.('Menyimpan Payment Hub ke Firestore...');
      const batch = writeBatch(db);
      batch.set(hubRef, hubSummary, { merge: false });

      const validMemberIds = new Set(memberDetails.map((d) => d.memberId));
      for (const detail of memberDetails) {
        const detailRef = doc(db, PAYMENT_HUBS_COLLECTION, shareToken, 'member_details', detail.memberId);
        batch.set(detailRef, detail, { merge: false });
      }

      if (existingHubData) {
        try {
          const existingDetailsSnap = await withTimeout(
            getDocs(collection(db, PAYMENT_HUBS_COLLECTION, shareToken, 'member_details')),
            8000,
            'memeriksa rincian anggota lama'
          );
          existingDetailsSnap.forEach((d) => {
            if (!validMemberIds.has(d.id)) {
              batch.delete(d.ref);
            }
          });
        } catch {
          // Non-fatal cleanup skip
        }
      }

      try {
        await withTimeout(batch.commit(), 15000, 'menyimpan Payment Hub ke Firestore');
      } catch (err: any) {
        handleFirestoreError(
          err,
          existingHubData ? OperationType.UPDATE : OperationType.CREATE,
          `${PAYMENT_HUBS_COLLECTION}/${shareToken}`
        );
        throw new Error(formatPaymentHubError(err, 'Menyimpan Payment Hub ke Firestore'));
      }

      options?.onStage?.('Menyimpan tautan ke sesi Anda...');
      try {
        await FirebaseService.saveSession(sessionWithHub, true, { throwOnError: true });
      } catch (err: any) {
        StorageService.saveSession(sessionWithHub);
        clearPendingShareToken(session.id);
        options?.onWarning?.(
          formatPaymentHubError(err, 'Link Payment Hub aktif, namun sinkronisasi sesi cloud tertunda')
        );
        return sessionWithHub;
      }

      clearPendingShareToken(session.id);
      StorageService.saveSession(sessionWithHub);
      return sessionWithHub;
    })();

    inFlightPublishPromises.set(session.id, runPromise);
    try {
      return await runPromise;
    } finally {
      inFlightPublishPromises.delete(session.id);
    }
  },

  scheduleBackgroundSyncIfActive(session: BillSession): void {
    if (!session.paymentHub?.shareToken || !FirebaseService.getCurrentUser()) return;
    if (inFlightPublishPromises.has(session.id)) return;
    const lastSynced = session.paymentHub.lastSyncedAt || 0;
    if (Date.now() - lastSynced < 2500) return;

    if (activeBackgroundHubSyncTimer) {
      clearTimeout(activeBackgroundHubSyncTimer);
    }
    activeBackgroundHubSyncTimer = setTimeout(() => {
      activeBackgroundHubSyncTimer = null;
      this.publishOrSyncHub(session).catch((err) => {
        console.warn('Payment Hub background sync notice:', err);
      });
    }, 900);
  },

  // Public subscription to payment_hubs/{shareToken} (no login required)
  subscribePublicHub(
    shareToken: string,
    onData: (hub: PublicPaymentHubSummary | null, errorCode?: 'inactive_or_missing' | 'network') => void
  ): () => void {
    const hubRef = doc(db, PAYMENT_HUBS_COLLECTION, shareToken);
    return onSnapshot(
      hubRef,
      (snap) => {
        if (!snap.exists()) {
          onData(null, 'inactive_or_missing');
          return;
        }
        const data = snap.data() as PublicPaymentHubSummary;
        if (!data.isActive) {
          onData(null, 'inactive_or_missing');
          return;
        }
        onData(data);
      },
      (err: any) => {
        const code = err?.code || '';
        if (code === 'permission-denied' || code === 'not-found') {
          onData(null, 'inactive_or_missing');
        } else {
          onData(null, 'network');
        }
      }
    );
  },

  // Lazy load personal member breakdown & QRIS ONLY when visitor chooses a member
  async fetchMemberPaymentDetail(
    shareToken: string,
    memberId: string
  ): Promise<PublicMemberPaymentDetail | null> {
    const detailRef = doc(db, PAYMENT_HUBS_COLLECTION, shareToken, 'member_details', memberId);
    const snap = await getDoc(detailRef);
    if (!snap.exists()) return null;
    return snap.data() as PublicMemberPaymentDetail;
  },

  // One-shot RTDB read with in-memory cache (never listens with onValue on image blobs)
  async fetchPublicReceiptImageDataUrl(
    ownerUid: string,
    shareToken: string,
    receiptId: string,
    cacheVersion?: number
  ): Promise<string> {
    const cacheKey = `${ownerUid}:${shareToken}:${receiptId}:${cacheVersion || 0}`;
    const cached = receiptImageCache.get(cacheKey);
    if (cached) return cached;

    const activeRtdb = await resolveActiveRtdb().catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Foto struk'));
    });

    const receiptNodeRef = rtdbRef(activeRtdb, `hub_receipts/${ownerUid}/${shareToken}/${receiptId}`);
    const snap = await withTimeout(
      rtdbGet(receiptNodeRef),
      10000,
      'memuat foto struk asli'
    ).catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Foto struk'));
    });

    if (!snap.exists()) {
      throw new Error('Foto struk belum diunggah atau tidak tersedia untuk sesi ini.');
    }
    const val = snap.val();
    const dataUrl = typeof val?.dataUrl === 'string' ? val.dataUrl : '';
    if (!dataUrl.startsWith('data:image/jpeg;base64,')) {
      throw new Error('Format foto struk di database tidak valid.');
    }
    setBoundedCache(receiptImageCache, cacheKey, dataUrl);
    return dataUrl;
  },

  // Visitor transfer proof upload via Anonymous Auth + RTDB per-visitorUid 3-slot tree
  async submitProofToRtdb(params: {
    shareToken: string;
    ownerUid: string;
    sessionId: string;
    memberId: string;
    memberName: string;
    file: File | Blob;
    senderNote?: string;
  }): Promise<TransferProofSubmission> {
    const { shareToken, ownerUid, sessionId, memberId, memberName, file, senderNote } = params;
    if (!file) {
      throw new Error('Pilih foto bukti transfer terlebih dahulu.');
    }
    if (!ownerUid || !sessionId || !shareToken || !memberId) {
      throw new Error('Metadata Payment Hub tidak lengkap. Silakan muat ulang halaman.');
    }

    const compressed = await withTimeout(
      compressImageToJpegLimit(file, MAX_STORAGE_IMAGE_BYTES),
      10000,
      'kompresi foto bukti transfer'
    );
    const dataUrl = compressed.dataUrl;
    if (
      compressed.sizeBytes <= 0 ||
      compressed.sizeBytes > MAX_STORAGE_IMAGE_BYTES ||
      !dataUrl.startsWith('data:image/jpeg;base64,') ||
      dataUrl.length > 285000
    ) {
      throw new Error('Ukuran bukti transfer melebihi batas 200 KB JPEG setelah kompresi.');
    }

    const payloadSha256 = await computeSha256Hex(compressed.blob);

    // Lazily invoke Firebase Anonymous Auth ONLY on proof submission
    const visitorUser = await FirebaseService.ensureAnonymousVisitorAuth().catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Autentikasi pengunjung'));
    });
    const visitorUid = visitorUser.uid;

    const activeRtdb = await resolveActiveRtdb().catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Realtime Database'));
    });

    const visitorSlotsRef = rtdbRef(
      activeRtdb,
      `hub_proofs/${ownerUid}/${shareToken}/${memberId}/${visitorUid}`
    );
    const existingSlotsSnap = await withTimeout(
      rtdbGet(visitorSlotsRef),
      10000,
      'memeriksa kuota upload pengunjung'
    ).catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Memeriksa slot bukti'));
    });

    const existingSlots = existingSlotsSnap.exists() ? existingSlotsSnap.val() || {} : {};
    const freeSlotId = PROOF_SLOTS.find((slot) => !existingSlots[slot]);
    if (!freeSlotId) {
      throw new Error(
        'Batas maksimum 3 upload bukti untuk sesi browser ini telah tercapai. Hubungi pemilik tagihan jika perlu mengirim ulang.'
      );
    }

    const proofId = generateProofId();
    const cleanNote = senderNote?.trim() ? senderNote.trim().slice(0, 200) : undefined;
    const proofPayload: TransferProofSubmission = {
      proofId,
      shareToken,
      sessionId,
      ownerUid,
      memberId,
      memberName: (memberName || 'Anggota').slice(0, 100),
      visitorUid,
      slotId: freeSlotId,
      imageDataUrl: dataUrl,
      mimeType: 'image/jpeg',
      sizeBytes: compressed.sizeBytes,
      payloadSha256,
      status: 'pending_review',
      aiHintStatus: 'not_requested',
      submittedAt: Date.now(),
      ...(cleanNote ? { senderNote: cleanNote } : {}),
    };

    const slotRef = rtdbRef(
      activeRtdb,
      `hub_proofs/${ownerUid}/${shareToken}/${memberId}/${visitorUid}/${freeSlotId}`
    );
    await withTimeout(rtdbSet(slotRef, proofPayload), 15000, 'mengirim bukti transfer').catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Mengirim bukti transfer'));
    });

    return proofPayload;
  },

  // Owner: one-shot read of all incoming transfer proofs under /hub_proofs/{ownerUid}/{shareToken}
  async fetchOwnerProofs(ownerUid: string, shareToken: string): Promise<TransferProofSubmission[]> {
    const user = FirebaseService.getCurrentUser();
    if (!user || user.uid !== ownerUid) {
      throw new Error('Silakan login dengan akun Google pemilik tagihan terlebih dahulu.');
    }

    const activeRtdb = await resolveActiveRtdb().catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Memuat bukti transfer'));
    });

    const proofsRootRef = rtdbRef(activeRtdb, `hub_proofs/${ownerUid}/${shareToken}`);
    const snap = await withTimeout(
      rtdbGet(proofsRootRef),
      12000,
      'memuat daftar bukti transfer'
    ).catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Memuat bukti transfer'));
    });

    if (!snap.exists()) return [];

    const tree = snap.val() as Record<
      string,
      Record<string, Record<string, TransferProofSubmission>>
    >;
    const flattened: TransferProofSubmission[] = [];

    for (const [memberId, byVisitor] of Object.entries(tree || {})) {
      if (!byVisitor || typeof byVisitor !== 'object') continue;
      for (const [visitorUid, bySlot] of Object.entries(byVisitor)) {
        if (!bySlot || typeof bySlot !== 'object') continue;
        for (const [slotId, item] of Object.entries(bySlot)) {
          if (!item || typeof item !== 'object' || !item.proofId) continue;
          const normalized: TransferProofSubmission = {
            ...item,
            memberId: item.memberId || memberId,
            visitorUid: item.visitorUid || visitorUid,
            slotId: item.slotId || slotId,
            aiHintStatus: item.aiHintStatus || 'not_requested',
          };
          if (normalized.imageDataUrl) {
            setBoundedCache(
              proofImageCache,
              `${ownerUid}:${shareToken}:${normalized.proofId}`,
              normalized.imageDataUrl
            );
          }
          flattened.push(normalized);
        }
      }
    }

    flattened.sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0));
    return flattened;
  },

  getCachedProofImageDataUrl(proof: TransferProofSubmission): string | null {
    if (proof.imageDataUrl && proof.imageDataUrl.startsWith('data:image/jpeg;base64,')) {
      return proof.imageDataUrl;
    }
    return (
      proofImageCache.get(`${proof.ownerUid}:${proof.shareToken}:${proof.proofId}`) || null
    );
  },

  // Owner: marks proof valid/rejected (Payment Approval Invariant: NEVER alters paymentStatus)
  async reviewProof(
    ownerUid: string,
    shareToken: string,
    proof: TransferProofSubmission,
    decision: Exclude<ProofReviewStatus, 'pending_review'>,
    reviewNote?: string
  ): Promise<TransferProofSubmission> {
    const user = FirebaseService.getCurrentUser();
    if (!user || user.uid !== ownerUid) {
      throw new Error('Hanya pemilik terverifikasi yang dapat meninjau bukti transfer.');
    }

    const activeRtdb = await resolveActiveRtdb().catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Menyimpan review bukti'));
    });

    const cleanNote = reviewNote?.trim() ? reviewNote.trim().slice(0, 300) : null;
    const reviewedAt = Date.now();
    const slotRef = rtdbRef(
      activeRtdb,
      `hub_proofs/${ownerUid}/${shareToken}/${proof.memberId}/${proof.visitorUid}/${proof.slotId}`
    );

    const patch: Record<string, any> = {
      status: decision,
      reviewedByUid: user.uid,
      reviewedAt,
      reviewNote: cleanNote,
    };

    await withTimeout(rtdbUpdate(slotRef, patch), 10000, 'menyimpan review bukti transfer').catch(
      (err) => {
        throw new Error(formatPaymentHubError(err, 'Menyimpan review bukti'));
      }
    );

    return {
      ...proof,
      status: decision,
      reviewedByUid: user.uid,
      reviewedAt,
      reviewNote: cleanNote,
    };
  },

  // Owner opt-in & explicit-consent AI proof reader (NEVER changes paymentStatus)
  async requestOptionalAiHintForProof(params: {
    ownerUid: string;
    shareToken: string;
    proof: TransferProofSubmission;
    currency: string;
    expectedAmount: number;
  }): Promise<TransferProofSubmission> {
    const { ownerUid, shareToken, proof, currency, expectedAmount } = params;
    const user = FirebaseService.getCurrentUser();
    if (!user || user.uid !== ownerUid) {
      throw new Error('Hanya pemilik yang dapat menjalankan analisa AI opsional.');
    }
    const imageBase64 = this.getCachedProofImageDataUrl(proof);
    if (!imageBase64) {
      throw new Error('Data gambar bukti tidak tersedia di memori.');
    }

    const headers = await getOwnerAuthHeaders({ 'Content-Type': 'application/json' });
    const resp = await fetchWithTimeout(
      '/api/payment-hub/analyze-proof-hint',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          imageBase64,
          mimeType: 'image/jpeg',
          currency,
          expectedAmount: Math.max(0, Math.round(expectedAmount || 0)),
          userConsented: true,
        }),
      },
      18000,
      'analisa AI bukti transfer'
    );

    const data = await resp.json().catch(() => ({}));
    if (resp.status === 429) {
      throw new Error(data?.error || 'Batas permintaan analisa AI sementara tercapai.');
    }
    if (!resp.ok || !data?.success) {
      throw new Error(
        data?.error || `Analisa AI bukti transfer tidak tersedia (HTTP ${resp.status}).`
      );
    }

    const sanitizedHint = sanitizeAiHintForRtdb(data.aiHint);
    const nextAiStatus: TransferProofSubmission['aiHintStatus'] = sanitizedHint
      ? 'available'
      : 'unavailable';

    const activeRtdb = await resolveActiveRtdb().catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Menyimpan catatan AI'));
    });

    const slotRef = rtdbRef(
      activeRtdb,
      `hub_proofs/${ownerUid}/${shareToken}/${proof.memberId}/${proof.visitorUid}/${proof.slotId}`
    );

    await withTimeout(
      rtdbUpdate(slotRef, {
        aiHintStatus: nextAiStatus,
        aiHint: sanitizedHint,
      }),
      10000,
      'menyimpan catatan AI ke RTDB'
    ).catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Menyimpan catatan AI'));
    });

    return {
      ...proof,
      aiHintStatus: nextAiStatus,
      aiHint: sanitizedHint,
    };
  },

  // Owner explicit manual payment confirmation (the ONLY path allowed to set manually_paid)
  async confirmMemberPaymentStatus(
    session: BillSession,
    memberId: string,
    status: PaymentStatus
  ): Promise<BillSession> {
    const user = FirebaseService.getCurrentUser();
    if (!user) {
      throw new Error('Login Google pemilik diperlukan untuk mengonfirmasi status pembayaran.');
    }
    const shareToken = session.paymentHub?.shareToken;
    if (!shareToken) {
      throw new Error('Payment Hub belum aktif untuk sesi ini.');
    }
    if (session.payerMemberId && session.payerMemberId === memberId && status !== 'manually_paid') {
      throw new Error('Status Payer utama selalu lunas.');
    }

    const now = Date.now();
    const hubRef = doc(db, PAYMENT_HUBS_COLLECTION, shareToken);
    const hubSnap = await withTimeout(getDoc(hubRef), 10000, 'membaca Payment Hub').catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Membaca Payment Hub'));
    });
    if (!hubSnap.exists()) {
      throw new Error('Dokumen Payment Hub tidak ditemukan di Firestore.');
    }
    const hubData = hubSnap.data() as PublicPaymentHubSummary;
    if (hubData.ownerUid !== user.uid) {
      throw new Error('Anda bukan pemilik sah Payment Hub ini.');
    }

    const nextMembersSummary = (hubData.membersSummary || []).map((m) =>
      m.memberId === memberId ? { ...m, paymentStatus: status } : m
    );

    const detailRef = doc(db, PAYMENT_HUBS_COLLECTION, shareToken, 'member_details', memberId);
    const detailSnap = await getDoc(detailRef).catch(() => null);

    const batch = writeBatch(db);
    batch.update(hubRef, {
      membersSummary: nextMembersSummary,
      updatedAt: now,
    });
    if (detailSnap && detailSnap.exists()) {
      batch.update(detailRef, {
        paymentStatus: status,
        updatedAt: now,
      });
    }

    await withTimeout(batch.commit(), 12000, 'memperbarui status pembayaran').catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Konfirmasi status pembayaran'));
    });

    const updatedLocally =
      StorageService.updateSessionPaymentStatusesLocally(session.id, memberId, status) || {
        ...session,
        paymentStatuses: { ...(session.paymentStatuses || {}), [memberId]: status },
        updatedAt: now,
      };
    await FirebaseService.saveSession(updatedLocally, true).catch(() => {});
    return updatedLocally;
  },

  async toggleHubActive(session: BillSession, isActive: boolean): Promise<BillSession> {
    const user = FirebaseService.getCurrentUser();
    if (!user) {
      throw new Error('Login Google pemilik diperlukan untuk mengubah status Payment Hub.');
    }
    const shareToken = session.paymentHub?.shareToken;
    if (!shareToken) {
      throw new Error('Payment Hub belum dibuat.');
    }
    const now = Date.now();

    const activeRtdb = await resolveActiveRtdb().catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Status Realtime Database'));
    });

    // Update RTDB registry first so receipt reads revoke/restore instantaneously
    const registryRef = rtdbRef(activeRtdb, `hub_registry/${user.uid}/${shareToken}`);
    await withTimeout(
      rtdbUpdate(registryRef, { isActive, updatedAt: now }),
      10000,
      'mengubah status aktif di Realtime Database'
    ).catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Status Realtime Database'));
    });

    const hubRef = doc(db, PAYMENT_HUBS_COLLECTION, shareToken);
    const batch = writeBatch(db);
    batch.update(hubRef, { isActive, updatedAt: now });
    await withTimeout(batch.commit(), 10000, 'mengubah status aktif Payment Hub').catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Status Firestore Payment Hub'));
    });

    const updated: BillSession = {
      ...session,
      paymentHub: {
        ...(session.paymentHub || {
          shareToken,
          publishedAt: now,
          updatedAt: now,
        }),
        shareToken,
        isActive,
        updatedAt: now,
      },
      updatedAt: now,
    };
    StorageService.saveSession(updated);
    await FirebaseService.saveSession(updated, true).catch(() => {});
    return updated;
  },

  async regenerateHubLink(oldShareToken: string, session: BillSession): Promise<BillSession> {
    const user = FirebaseService.getCurrentUser();
    if (!user) {
      throw new Error('Silakan login dengan akun Google terlebih dahulu.');
    }

    const activeRtdb = await resolveActiveRtdb().catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Realtime Database'));
    });

    // Read existing RTDB receipts before creating new link so receipt photos survive cross-device regeneration
    const fallbackReceiptDataUrls = new Map<string, { dataUrl: string; sizeBytes: number }>();
    try {
      const oldReceiptsSnap = await withTimeout(
        rtdbGet(rtdbRef(activeRtdb, `hub_receipts/${user.uid}/${oldShareToken}`)),
        8000,
        'menyalin foto struk lama'
      );
      if (oldReceiptsSnap.exists()) {
        const map = oldReceiptsSnap.val() || {};
        for (const [recId, item] of Object.entries<any>(map)) {
          if (
            item &&
            typeof item.dataUrl === 'string' &&
            item.dataUrl.startsWith('data:image/jpeg;base64,') &&
            typeof item.sizeBytes === 'number'
          ) {
            fallbackReceiptDataUrls.set(recId, {
              dataUrl: item.dataUrl,
              sizeBytes: item.sizeBytes,
            });
          }
        }
      }
    } catch {
      // Non-fatal; receipts in IndexedDB will still upload
    }

    clearPendingShareToken(session.id);
    const newShareToken = generateShareToken();
    const updatedSession = await this.publishOrSyncHub(
      {
        ...session,
        paymentHub: {
          shareToken: newShareToken,
          isActive: true,
          publishedAt: Date.now(),
          updatedAt: Date.now(),
          lastSyncedAt: Date.now(),
        },
      },
      { isActive: true, fallbackReceiptDataUrls }
    );

    // Revoke and delete old link data from RTDB + Firestore
    await Promise.allSettled([
      rtdbRemove(rtdbRef(activeRtdb, `hub_registry/${user.uid}/${oldShareToken}`)),
      rtdbRemove(rtdbRef(activeRtdb, `hub_receipts/${user.uid}/${oldShareToken}`)),
      rtdbRemove(rtdbRef(activeRtdb, `hub_proofs/${user.uid}/${oldShareToken}`)),
      (async () => {
        const oldDetailsSnap = await getDocs(
          collection(db, PAYMENT_HUBS_COLLECTION, oldShareToken, 'member_details')
        );
        const delBatch = writeBatch(db);
        oldDetailsSnap.forEach((d) => delBatch.delete(d.ref));
        delBatch.delete(doc(db, PAYMENT_HUBS_COLLECTION, oldShareToken));
        await delBatch.commit();
      })().catch(async () => {
        await deleteDoc(doc(db, PAYMENT_HUBS_COLLECTION, oldShareToken)).catch(() => {});
      }),
    ]);

    return updatedSession;
  },
};
