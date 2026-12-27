import {
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  writeBatch,
  collection,
  getDocs,
  query,
  where,
} from 'firebase/firestore';
import {
  getDatabase,
  ref as rtdbRef,
  get as rtdbGet,
  set as rtdbSet,
  update as rtdbUpdate,
  onValue as rtdbOnValue,
  type Database,
} from 'firebase/database';
import {
  db,
  firebaseApp,
  getVisitorFirebaseApp,
  getPublicHubFirestore,
  firebaseProjectId,
  firebaseApiKey,
  firebaseAppId,
  firestoreDatabaseId,
  rtdbDatabaseUrl,
  FirebaseService,
  OperationType,
  handleFirestoreError,
  getOptionalAppCheckToken,
  sanitizeForFirestore,
} from './firebase';
import { StorageService } from './storage';
import { PerfProfiler } from '../utils/perfInstrumentation';
import {
  ReceiptImageStore,
  blobToDataUrl,
  compressImageToJpegLimit,
  getOriginalReceiptImageKey,
  MAX_STORAGE_IMAGE_BYTES,
  validateJpegBase64DataUrl,
} from './receiptImageStore';
import { calculateSessionBill } from './calculationEngine';
import { generateMemberPaymentQris } from './qrisEngine';
import { DEFAULT_PUBLIC_HUB_ORIGIN, isAiStudioPreviewHost } from '../utils/hubRoute';
import {
  createResilientPublicHubSubscription,
  createResilientHubClosedSubscription,
  isValidShareTokenFormat,
  type PublicHubConnectionState,
  type PublicHubLifecycleStatus,
  type PublicHubServerCheckResult,
  type PublicHubSubscriptionState,
  type ResilientPublicHubHandle,
} from './publicHubConnection';
export type {
  PublicHubConnectionState,
  PublicHubLifecycleStatus,
  PublicHubServerCheckResult,
  PublicHubSubscriptionState,
  ResilientPublicHubHandle,
};
import {
  shouldApplyAutoApproveLunas,
  reapplyDuplicateCheckToReport,
  resolveProofVerificationLifecycle,
  getHubReceiptStorageId,
  VISITOR_AI_GRACE_WINDOW_MS,
  AI_JOB_STALE_TIMEOUT_MS,
  PROOF_ADVISORY_DISCLAIMER,
  PAYER_KEY_REGEX,
  type ExistingProofSummaryForCheck,
} from '../../server/paymentHubHelpers';
export {
  resolveProofVerificationLifecycle,
  getHubReceiptStorageId,
  VISITOR_AI_GRACE_WINDOW_MS,
  AI_JOB_STALE_TIMEOUT_MS,
};
import {
  BankAccount,
  BillSession,
  EWalletAccount,
  PayerAccessState,
  PayerHubMethodsConfig,
  PayerQrisCatalogEntry,
  PaymentStatus,
  ProofAnalysisHistoryEntry,
  ProofReviewStatus,
  ProofVerificationReport,
  PublicHubMemberSummary,
  PublicHubReceiptMeta,
  PublicMemberPaymentDetail,
  PublicMemberQrisOption,
  PublicPaymentHubSummary,
  PublicProofRef,
  PublicQrisOption,
  SavedQrisAccount,
  TransferProofAiHint,
  TransferProofSubmission,
} from '../types';

const PAYMENT_HUBS_COLLECTION = 'payment_hubs';
const PROOF_SLOTS = ['slot_1', 'slot_2', 'slot_3'] as const;

// Bounded in-memory caches to keep RTDB reads & uploads one-shot & bandwidth minimal on Spark
const receiptImageCache = new Map<string, string>();
const proofImageCache = new Map<string, string>();
const proofErrorCache = new Map<string, string>();
const backfilledProofRefsCache = new Map<string, string>();
const uploadedReceiptFingerprintCache = new Map<string, string>();
const hubReceiptVerifiedCache = new Map<string, string>();
const parsedVerificationReportCache = new Map<string, { sig: string; report: ProofVerificationReport }>();
const inFlightOwnerReceiptSyncs = new Map<string, Promise<OwnerReceiptsSyncResult>>();
const inFlightHubReceiptRepairs = new Map<string, Promise<HubReceiptsRepairResult>>();
const scheduledOwnerReceiptTimers = new Map<string, ReturnType<typeof setTimeout>>();

const VAULT_SYNCED_SIGS_LS_KEY = 'nansplit_vault_synced_sigs_v1';

function buildSessionReceiptVaultSignature(session: BillSession, ownerUid: string): string {
  const recSig = (session.receipts || [])
    .slice(0, 15)
    .map((r) => `${r.id}:${r.hasReceiptImage ? 1 : 0}:${r.imageUrl ? 1 : 0}`)
    .join(',');
  return `${ownerUid}|${session.id}|${recSig}`;
}

function isSessionVaultSyncCached(session: BillSession, ownerUid: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    const raw = localStorage.getItem(VAULT_SYNCED_SIGS_LS_KEY);
    if (!raw) return false;
    const map = JSON.parse(raw) as Record<string, string>;
    return map?.[session.id] === buildSessionReceiptVaultSignature(session, ownerUid);
  } catch {
    return false;
  }
}

function saveSessionVaultSyncCached(session: BillSession, ownerUid: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem(VAULT_SYNCED_SIGS_LS_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    const entries = Object.entries(parsed && typeof parsed === 'object' ? parsed : {}).filter(
      ([k]) => k !== session.id
    );
    entries.push([session.id, buildSessionReceiptVaultSignature(session, ownerUid)]);
    const bounded = entries.slice(-60);
    localStorage.setItem(VAULT_SYNCED_SIGS_LS_KEY, JSON.stringify(Object.fromEntries(bounded)));
  } catch {}
}

export type OwnerReceiptCloudStatus =
  | 'synced_cloud'
  | 'local_ready'
  | 'missing_cloud_and_local'
  | 'no_image'
  | 'offline_or_unauth';

export interface ReceiptSyncInspectionItem {
  receiptId: string;
  storageRecId: string;
  name: string;
  hasReceiptImage: boolean;
  hasLocalPrimary: boolean;
  hasLocalOriginal: boolean;
  hasCloudPrimary: boolean;
  hasCloudOriginal: boolean;
  hasHubPrimary?: boolean;
  hasHubOriginal?: boolean;
  hubReceiptMetaHasImage?: boolean;
  needsHubSync?: boolean;
  status: OwnerReceiptCloudStatus;
  error?: string;
}

export interface HubReceiptsRepairResult {
  syncedReceiptIds: string[];
  repairedMetaCount: number;
  updatedSession?: BillSession;
  warnings: string[];
  missingMediaReceipts: string[];
}

export interface OwnerReceiptsSyncResult {
  syncedReceiptIds: string[];
  missingReceiptIds: string[];
  warnings: string[];
  hasPermissionDenied: boolean;
}

export interface OwnerReceiptPayload {
  receiptId: string;
  sessionId: string;
  ownerUid: string;
  isOriginal: boolean;
  sourceReceiptId: string;
  dataUrl: string;
  mimeType: 'image/jpeg';
  sizeBytes: number;
  updatedAt: number;
}

export function getOwnerReceiptSessionKey(sessionId: string | undefined | null): string {
  const raw = typeof sessionId === 'string' ? sessionId.trim() : '';
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^_+|_+$/g, '');
  const bounded = (cleaned || 'sess').slice(0, 120);
  return /^[A-Za-z0-9_-]{1,120}$/.test(bounded) ? bounded : 'sess';
}

export function buildOwnerReceiptPayload(params: {
  receiptId: string;
  sessionId: string;
  ownerUid: string;
  sourceReceiptId?: string;
  isOriginal?: boolean;
  dataUrl: string;
  updatedAt?: number;
}): OwnerReceiptPayload {
  const receiptId = String(params.receiptId || '').trim();
  if (!/^rec_[A-Za-z0-9_-]{1,76}$/.test(receiptId)) {
    throw new Error(`ID foto struk tidak valid untuk cloud sync: ${receiptId || '(kosong)'}`);
  }
  const sessionKey = getOwnerReceiptSessionKey(params.sessionId);
  const ownerUid = String(params.ownerUid || '').trim();
  if (!ownerUid) {
    throw new Error('UID pemilik tidak valid untuk cloud sync foto struk.');
  }
  const validation = validateJpegBase64DataUrl(params.dataUrl, {
    minLength: 160,
    maxBytes: MAX_STORAGE_IMAGE_BYTES,
  });
  if (!validation.valid) {
    throw new Error(validation.reason || 'Format JPEG Base64 foto struk tidak valid.');
  }
  const cleanSource = boundUtf8(
    String(params.sourceReceiptId || receiptId).trim() || receiptId,
    120
  );
  return {
    receiptId,
    sessionId: sessionKey,
    ownerUid,
    isOriginal: Boolean(params.isOriginal),
    sourceReceiptId: cleanSource,
    dataUrl: params.dataUrl.trim(),
    mimeType: 'image/jpeg',
    sizeBytes: validation.sizeBytes,
    updatedAt:
      typeof params.updatedAt === 'number' && Number.isFinite(params.updatedAt)
        ? params.updatedAt
        : Date.now(),
  };
}

export function isReceiptProcessedScanEligible(
  rec?: { scanImageStatus?: string | null } | null
): boolean {
  if (!rec) return false;
  return rec.scanImageStatus !== 'original_fallback' && rec.scanImageStatus !== 'unprocessed';
}

export function parseReceiptImagePayload(
  raw: unknown
): { dataUrl: string; sizeBytes: number; isOriginal?: boolean } | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawUrl = typeof obj.dataUrl === 'string' ? obj.dataUrl.trim() : '';
  const validation = validateJpegBase64DataUrl(rawUrl, {
    minLength: 32,
    maxBytes: MAX_STORAGE_IMAGE_BYTES,
  });
  if (!validation.valid) return null;
  return {
    dataUrl: rawUrl,
    sizeBytes:
      typeof obj.sizeBytes === 'number' && obj.sizeBytes > 0 && obj.sizeBytes <= MAX_STORAGE_IMAGE_BYTES
        ? obj.sizeBytes
        : validation.sizeBytes,
    ...(typeof obj.isOriginal === 'boolean' ? { isOriginal: obj.isOriginal } : {}),
  };
}

export interface ParsedReceiptPayloadWithMeta {
  dataUrl: string;
  sizeBytes: number;
  isOriginal?: boolean;
}

export function findReceiptEntriesInOwnerVault(
  vaultMap: Record<string, any> | null | undefined,
  rec: { id: string },
  receiptIndex = 0
): {
  primary: ParsedReceiptPayloadWithMeta | null;
  orig: ParsedReceiptPayloadWithMeta | null;
  primaryKey: string | null;
  origKey: string | null;
} {
  if (!vaultMap || typeof vaultMap !== 'object') {
    return { primary: null, orig: null, primaryKey: null, origKey: null };
  }
  const storageRecId = getHubReceiptStorageId(rec.id, receiptIndex);
  const zeroStorageRecId = getHubReceiptStorageId(rec.id, 0);
  const candidateBaseKeys = Array.from(
    new Set(
      [storageRecId, zeroStorageRecId].filter((k) => /^rec_[A-Za-z0-9_-]{1,76}$/.test(k))
    )
  );

  let primary: ParsedReceiptPayloadWithMeta | null = null;
  let primaryKey: string | null = null;
  let orig: ParsedReceiptPayloadWithMeta | null = null;
  let origKey: string | null = null;

  for (const baseKey of candidateBaseKeys) {
    if (!primary) {
      const parsed = parseReceiptImagePayload(vaultMap[baseKey]);
      if (parsed) {
        primary = parsed;
        primaryKey = baseKey;
      }
    }
    if (!orig) {
      const candidateOrigKey = getOriginalReceiptImageKey(baseKey);
      const parsedOrig = parseReceiptImagePayload(vaultMap[candidateOrigKey]);
      if (parsedOrig) {
        orig = parsedOrig;
        origKey = candidateOrigKey;
      }
    }
  }

  // Fallback scan by sourceReceiptId in case receipt index or ID sanitization changed across steps/devices
  if ((!primary || !orig) && rec.id) {
    for (const [entryKey, rawEntry] of Object.entries(vaultMap)) {
      if (!rawEntry || typeof rawEntry !== 'object') continue;
      const entryObj = rawEntry as Record<string, unknown>;
      const sourceId = typeof entryObj.sourceReceiptId === 'string' ? entryObj.sourceReceiptId : '';
      if (sourceId !== rec.id) continue;
      const parsed = parseReceiptImagePayload(entryObj);
      if (!parsed) continue;
      const isOrigEntry = entryObj.isOriginal === true || entryKey.endsWith('_orig');
      if (isOrigEntry && !orig) {
        orig = parsed;
        origKey = entryKey;
      } else if (!isOrigEntry && !primary) {
        primary = parsed;
        primaryKey = entryKey;
      }
    }
  }

  return { primary, orig, primaryKey, origKey };
}

export function detectMissingMediaReceipts(
  receipts: Array<{ id: string; name?: string; merchantName?: string; hasReceiptImage?: boolean; imageUrl?: string }>,
  resolvedImageMap: Map<string, boolean>
): string[] {
  const missing: string[] = [];
  (receipts || []).slice(0, 15).forEach((rec, idx) => {
    const expectsImage = Boolean(rec.hasReceiptImage || rec.imageUrl);
    if (!expectsImage) return;
    const storageRecId = getHubReceiptStorageId(rec.id, idx);
    const available =
      resolvedImageMap.get(rec.id) === true || resolvedImageMap.get(storageRecId) === true;
    if (!available) {
      missing.push(rec.name || rec.merchantName || `Struk ${idx + 1}`);
    }
  });
  return missing;
}

interface SharedProofStream {
  key: string;
  listeners: Set<(proofs: TransferProofSubmission[]) => void>;
  errorListeners: Set<(msg: string) => void>;
  latestProofs: TransferProofSubmission[] | null;
  seq: number;
  unsubscribeRtdb?: () => void;
  destroyed: boolean;
}
const sharedOwnerProofStreams = new Map<string, SharedProofStream>();
const inFlightAiProofJobs = new Map<string, Promise<any>>();
const CLIENT_AI_MAX_AUTO_RETRIES = 1;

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

function getCachedParsedReport(proofId: string, rawJson: string): ProofVerificationReport | null {
  const sig = `${rawJson.length}:${rawJson.slice(0, 48)}:${rawJson.slice(-24)}`;
  const cached = parsedVerificationReportCache.get(proofId);
  if (cached && cached.sig === sig) {
    return cached.report;
  }
  try {
    const parsed = JSON.parse(rawJson) as ProofVerificationReport;
    if (parsedVerificationReportCache.size > 120) {
      const oldest = parsedVerificationReportCache.keys().next().value;
      if (oldest) parsedVerificationReportCache.delete(oldest);
    }
    parsedVerificationReportCache.set(proofId, { sig, report: parsed });
    return parsed;
  } catch {
    return null;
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
  envOriginOverride?: string,
  envHubOnlyOverride?: string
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
  const hubOnly =
    envHubOnlyOverride ??
    (typeof import.meta !== 'undefined'
      ? (import.meta as any).env?.VITE_PUBLIC_HUB_ONLY
      : undefined);
  const isOwnerWebApp = String(hubOnly || '').trim().toLowerCase() === 'false';
  if (isAiStudioPreviewHost(host) || isOwnerWebApp) {
    return DEFAULT_PUBLIC_HUB_ORIGIN;
  }
  return null;
}

export function generatePayerKey(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function buildPublicHubUrl(shareToken: string, originOverride?: string | null): string {
  const cleanOrigin = originOverride ? String(originOverride).replace(/\/+$/, '') : '';
  if (cleanOrigin) return `${cleanOrigin}/?hub=${encodeURIComponent(shareToken)}`;
  const configuredOrigin = getConfiguredPublicHubOrigin();
  if (configuredOrigin) return `${configuredOrigin}/?hub=${encodeURIComponent(shareToken)}`;
  if (typeof window === 'undefined') return `/?hub=${encodeURIComponent(shareToken)}`;
  return `${window.location.origin}/?hub=${encodeURIComponent(shareToken)}`;
}

export function buildPayerHubUrl(
  shareToken: string,
  payerKey: string,
  originOverride?: string | null
): string {
  const baseUrl = buildPublicHubUrl(shareToken, originOverride);
  if (!payerKey || !PAYER_KEY_REGEX.test(payerKey)) return baseUrl;
  const separator = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${separator}payer=${encodeURIComponent(payerKey)}`;
}

export function reconcileHubUpdatesIntoSession(params: {
  session: BillSession;
  hubSummary?: PublicPaymentHubSummary | null;
  methodsConfig?: PayerHubMethodsConfig | null;
  isClosed?: boolean | null;
  now?: number;
}): { changed: boolean; session: BillSession } {
  const { session, hubSummary, methodsConfig, isClosed } = params;
  const now = params.now ?? Date.now();
  let changed = false;

  let nextPaymentStatuses = session.paymentStatuses ? { ...session.paymentStatuses } : {};
  let nextBankAccounts = session.bankAccounts;
  let nextEWallets = session.eWallets;
  let nextSelectedBankIds = session.selectedBankAccountIds;
  let nextSelectedWalletIds = session.selectedEWalletIds;
  let nextSelectedQrisIds = session.selectedQrisIds;
  let nextSelectedQrisId = session.selectedQrisId;
  let nextBankPaymentInfo = session.bankPaymentInfo;
  let nextMerchantQrisPayload = session.merchantQrisPayload;
  let nextMerchantQrisName = session.merchantQrisName;
  let nextIncludeQris = session.includeQris;
  let nextPaymentHub = session.paymentHub ? { ...session.paymentHub } : undefined;

  const sessionHubUpdatedAt = session.paymentHub?.updatedAt || session.updatedAt || 0;

  if (hubSummary && Array.isArray(hubSummary.membersSummary)) {
    for (const m of hubSummary.membersSummary) {
      if (!m || !m.memberId) continue;
      if (session.payerMemberId && m.memberId === session.payerMemberId) {
        if (nextPaymentStatuses[m.memberId] !== 'manually_paid') {
          nextPaymentStatuses[m.memberId] = 'manually_paid';
          changed = true;
        }
        continue;
      }
      const existingStatus = nextPaymentStatuses[m.memberId] || 'unpaid';
      if (m.paymentStatus && m.paymentStatus !== existingStatus) {
        if (hubSummary.updatedAt >= sessionHubUpdatedAt) {
          nextPaymentStatuses[m.memberId] = m.paymentStatus;
          changed = true;
        }
      }
    }
  }

  const incomingConfigUpdatedAt = Math.max(
    hubSummary?.updatedAt || 0,
    methodsConfig?.updatedAt || 0
  );

  if (incomingConfigUpdatedAt > sessionHubUpdatedAt) {
    if (methodsConfig) {
      const targetBanks = Array.isArray(methodsConfig.bankAccounts)
        ? methodsConfig.bankAccounts
        : [];
      const targetWallets = Array.isArray(methodsConfig.eWallets)
        ? methodsConfig.eWallets
        : [];
      const targetBankIds = Array.isArray(methodsConfig.enabledBankIds)
        ? methodsConfig.enabledBankIds
        : targetBanks.map((b) => b.id);
      const targetWalletIds = Array.isArray(methodsConfig.enabledWalletIds)
        ? methodsConfig.enabledWalletIds
        : targetWallets.map((w) => w.id);
      const targetQrisIds = Array.isArray(methodsConfig.enabledQrisIds)
        ? methodsConfig.enabledQrisIds
        : Array.isArray(methodsConfig.qrisOptions)
          ? methodsConfig.qrisOptions.map((q) => q.id)
          : undefined;
      const banksChanged =
        JSON.stringify(targetBanks) !== JSON.stringify(session.bankAccounts || []);
      const walletsChanged =
        JSON.stringify(targetWallets) !== JSON.stringify(session.eWallets || []);
      const qrisPayloadNext = methodsConfig.staticQrisPayload || '';
      const qrisNameNext = methodsConfig.qrisMerchantName || session.merchantQrisName;
      const includeQrisNext = Boolean(methodsConfig.includeQris && (qrisPayloadNext || (targetQrisIds && targetQrisIds.length > 0)));

      if (banksChanged) {
        nextBankAccounts = targetBanks;
        nextSelectedBankIds = targetBankIds;
        changed = true;
      }
      if (walletsChanged) {
        nextEWallets = targetWallets;
        nextSelectedWalletIds = targetWalletIds;
        changed = true;
      }
      if (targetQrisIds && JSON.stringify(targetQrisIds) !== JSON.stringify(session.selectedQrisIds || [])) {
        nextSelectedQrisIds = targetQrisIds;
        if (targetQrisIds[0]) {
          nextSelectedQrisId = targetQrisIds[0];
        }
        changed = true;
      }
      if (banksChanged || walletsChanged) {
        nextBankPaymentInfo = StorageService.formatPaymentSummary(
          nextBankAccounts || [],
          nextEWallets || []
        );
      }
      if (qrisPayloadNext !== (session.merchantQrisPayload || '')) {
        nextMerchantQrisPayload = qrisPayloadNext;
        changed = true;
      }
      if ((qrisNameNext || '') !== (session.merchantQrisName || '')) {
        nextMerchantQrisName = qrisNameNext || undefined;
        changed = true;
      }
      if (includeQrisNext !== Boolean(session.includeQris)) {
        nextIncludeQris = includeQrisNext;
        changed = true;
      }
    } else if (hubSummary) {
      const targetBanks = Array.isArray(hubSummary.bankAccounts) ? hubSummary.bankAccounts : [];
      const targetWallets = Array.isArray(hubSummary.eWallets) ? hubSummary.eWallets : [];
      const banksChanged =
        JSON.stringify(targetBanks) !== JSON.stringify(session.bankAccounts || []);
      const walletsChanged =
        JSON.stringify(targetWallets) !== JSON.stringify(session.eWallets || []);
      if (banksChanged) {
        nextBankAccounts = targetBanks;
        nextSelectedBankIds = targetBanks.map((b) => b.id);
        changed = true;
      }
      if (walletsChanged) {
        nextEWallets = targetWallets;
        nextSelectedWalletIds = targetWallets.map((w) => w.id);
        changed = true;
      }
      if (Array.isArray(hubSummary.qrisOptions)) {
        const targetQrisIds = hubSummary.qrisOptions.map((q) => q.id);
        if (JSON.stringify(targetQrisIds) !== JSON.stringify(session.selectedQrisIds || [])) {
          nextSelectedQrisIds = targetQrisIds;
          if (targetQrisIds[0]) {
            nextSelectedQrisId = targetQrisIds[0];
          }
          changed = true;
        }
      }
      if (banksChanged || walletsChanged) {
        nextBankPaymentInfo = StorageService.formatPaymentSummary(
          nextBankAccounts || [],
          nextEWallets || []
        );
      }
      if (Boolean(hubSummary.hasQris) !== Boolean(session.includeQris)) {
        nextIncludeQris = Boolean(hubSummary.hasQris);
        changed = true;
      }
      if (
        hubSummary.qrisMerchantName &&
        hubSummary.qrisMerchantName !== session.merchantQrisName
      ) {
        nextMerchantQrisName = hubSummary.qrisMerchantName;
        changed = true;
      }
    }
  }

  if (typeof isClosed === 'boolean' && nextPaymentHub && Boolean(nextPaymentHub.isClosed) !== isClosed) {
    nextPaymentHub = buildClosedSessionConfig(nextPaymentHub, isClosed, now);
    changed = true;
  }

  if (!changed) {
    return { changed: false, session };
  }

  const maxRemoteUpdatedAt = Math.max(
    now,
    (session.updatedAt || 0) + 1,
    hubSummary?.updatedAt || 0,
    methodsConfig?.updatedAt || 0,
    nextPaymentHub?.updatedAt || 0
  );

  if (nextPaymentHub) {
    nextPaymentHub = {
      ...nextPaymentHub,
      updatedAt: maxRemoteUpdatedAt,
      lastSyncedAt: now,
    };
  }

  return {
    changed: true,
    session: {
      ...session,
      paymentStatuses: nextPaymentStatuses,
      bankAccounts: nextBankAccounts,
      eWallets: nextEWallets,
      selectedBankAccountIds: nextSelectedBankIds,
      selectedEWalletIds: nextSelectedWalletIds,
      selectedQrisIds: nextSelectedQrisIds,
      selectedQrisId: nextSelectedQrisId,
      bankPaymentInfo: nextBankPaymentInfo,
      merchantQrisPayload: nextMerchantQrisPayload,
      merchantQrisName: nextMerchantQrisName,
      includeQris: nextIncludeQris,
      paymentHub: nextPaymentHub,
      updatedAt: maxRemoteUpdatedAt,
      syncState: 'synced',
    },
  };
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
let cachedActiveRtdbUrl: string = rtdbDatabaseUrl;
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

let primaryRtdbInstance: Database | null = null;

function getPrimaryRtdb(): Database {
  if (primaryRtdbInstance) return primaryRtdbInstance;
  primaryRtdbInstance = rtdbDatabaseUrl
    ? getDatabase(firebaseApp, rtdbDatabaseUrl)
    : getDatabase(firebaseApp);
  return primaryRtdbInstance;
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
    const primaryRtdb = getPrimaryRtdb();
    // 1. Probe configured RTDB URL first
    const primaryStatus = await probeRtdbEndpoint(rtdbDatabaseUrl, 3500);
    if (primaryStatus === 'ok') {
      cachedActiveRtdb = primaryRtdb;
      cachedActiveRtdbUrl = rtdbDatabaseUrl;
      cachedActiveRtdbAt = Date.now();
      return primaryRtdb;
    }
    if (primaryStatus === 'network-error') {
      // Fall back to default SDK instance when offline/fetch blocked rather than falsely claiming 404
      cachedActiveRtdbUrl = rtdbDatabaseUrl;
      return primaryRtdb;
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
      cachedActiveRtdbUrl = activeCandidate.url;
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

let cachedVisitorRtdb: Database | null = null;
let cachedVisitorRtdbUrl = '';

export async function resolveVisitorRtdb(): Promise<Database> {
  await resolveActiveRtdb();
  const targetUrl = (cachedActiveRtdbUrl || rtdbDatabaseUrl).replace(/\/+$/, '');
  if (cachedVisitorRtdb && cachedVisitorRtdbUrl === targetUrl) {
    return cachedVisitorRtdb;
  }
  const visitorApp = getVisitorFirebaseApp();
  cachedVisitorRtdb = targetUrl ? getDatabase(visitorApp, targetUrl) : getDatabase(visitorApp);
  cachedVisitorRtdbUrl = targetUrl;
  return cachedVisitorRtdb;
}

export async function resolveRtdbForPublicCaller(): Promise<Database> {
  if (FirebaseService.getCurrentUser()) {
    return resolveActiveRtdb();
  }
  return resolveVisitorRtdb();
}

function normalizeStaleProofAiState(proof: TransferProofSubmission, now = Date.now()): TransferProofSubmission {
  if (proof.verificationReport) {
    return {
      ...proof,
      aiInProgress: false,
      aiHintStatus:
        proof.aiHintStatus === 'available' || !proof.aiHintStatus ? 'available' : proof.aiHintStatus,
    };
  }
  const submittedAt = Number(proof.submittedAt) || 0;
  const elapsed = submittedAt > 0 ? now - submittedAt : Infinity;
  const isStaleAnalyzing =
    (proof.aiJobState === 'analyzing' || proof.aiJobState === 'retrying_auto' || proof.aiInProgress) &&
    (elapsed < 0 || elapsed >= AI_JOB_STALE_TIMEOUT_MS);
  if (isStaleAnalyzing) {
    return {
      ...proof,
      aiInProgress: false,
      aiJobState: 'pending_reanalysis',
      aiHintStatus:
        proof.aiHintStatus && proof.aiHintStatus !== 'not_requested'
          ? proof.aiHintStatus
          : 'unavailable',
      aiLastError:
        proof.aiLastError ||
        'Pemeriksaan AI terhenti atau melewati batas waktu. Bukti tetap tersimpan dan dapat dianalisis ulang.',
    };
  }
  return proof;
}

function getFirestoreRestDocsBase(): string {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    firebaseProjectId
  )}/databases/${encodeURIComponent(firestoreDatabaseId)}/documents`;
}

function buildFirestoreRestHeaders(
  idToken: string,
  appCheckToken?: string | null,
  includeJsonContentType = true
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${idToken}`,
    'X-Firebase-GMPID': firebaseAppId,
  };
  if (includeJsonContentType) {
    headers['Content-Type'] = 'application/json';
  }
  if (appCheckToken) {
    headers['X-Firebase-AppCheck'] = appCheckToken;
  }
  return headers;
}

async function createFirestoreRestError(
  resp: Response,
  stageLabel: string
): Promise<Error & { code?: string; httpStatus?: number; isDefinitiveRuleOrAuthError?: boolean; details?: unknown }> {
  const body = await resp.json().catch(() => ({}));
  const apiErr = Array.isArray(body) ? body[0]?.error : body?.error;
  const statusStr = String(apiErr?.status || '').toUpperCase();
  const message = String(apiErr?.message || resp.statusText || `HTTP ${resp.status} saat ${stageLabel}`);
  const err: any = new Error(message);
  err.httpStatus = resp.status;
  if (apiErr?.details) {
    err.details = apiErr.details;
  }

  if (resp.status === 403 || statusStr === 'PERMISSION_DENIED') {
    err.code = 'permission-denied';
    err.isDefinitiveRuleOrAuthError = true;
  } else if (resp.status === 404 || statusStr === 'NOT_FOUND') {
    err.code = 'not-found';
    err.isDefinitiveRuleOrAuthError = true;
  } else if (resp.status === 401 || statusStr === 'UNAUTHENTICATED') {
    err.code = 'unauthenticated';
    err.isDefinitiveRuleOrAuthError = true;
  } else if (resp.status === 429 || statusStr === 'RESOURCE_EXHAUSTED') {
    err.code = 'resource-exhausted';
  } else if (resp.status === 503 || statusStr === 'UNAVAILABLE') {
    err.code = 'unavailable';
  } else if (resp.status === 504 || statusStr === 'DEADLINE_EXCEEDED') {
    err.code = 'deadline-exceeded';
  } else {
    err.code = statusStr ? statusStr.toLowerCase().replace(/_/g, '-') : `http-${resp.status}`;
  }
  return err;
}

function extractRestStringField(fields: Record<string, any> | undefined, key: string): string {
  const val = fields?.[key];
  if (val && typeof val.stringValue === 'string') {
    return val.stringValue;
  }
  return '';
}

function extractDocIdFromRestName(name: string | undefined): string {
  if (!name) return '';
  const idx = name.lastIndexOf('/');
  return idx >= 0 ? name.slice(idx + 1) : name;
}

async function firestoreRestQueryByStringField(params: {
  collectionId: string;
  fieldPath: string;
  value: string;
  idToken: string;
  appCheckToken?: string | null;
  timeoutMs?: number;
  stageLabel: string;
}): Promise<Array<{ docId: string; fields: Record<string, any> }>> {
  const base = getFirestoreRestDocsBase();
  const url = `${base}:runQuery?key=${encodeURIComponent(firebaseApiKey)}`;
  const resp = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: buildFirestoreRestHeaders(params.idToken, params.appCheckToken, true),
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: params.collectionId }],
          where: {
            fieldFilter: {
              field: { fieldPath: params.fieldPath },
              op: 'EQUAL',
              value: { stringValue: params.value },
            },
          },
        },
      }),
    },
    params.timeoutMs ?? 8000,
    params.stageLabel
  );

  if (!resp.ok) {
    throw await createFirestoreRestError(resp, params.stageLabel);
  }
  const rows = await resp.json().catch(() => []);
  if (!Array.isArray(rows)) return [];
  const results: Array<{ docId: string; fields: Record<string, any> }> = [];
  for (const row of rows) {
    if (row?.document?.name) {
      results.push({
        docId: extractDocIdFromRestName(row.document.name),
        fields: row.document.fields || {},
      });
    }
  }
  return results;
}

async function firestoreRestGetDoc(params: {
  collectionId: string;
  docId: string;
  idToken: string;
  appCheckToken?: string | null;
  timeoutMs?: number;
  stageLabel: string;
}): Promise<{ docId: string; fields: Record<string, any> } | null> {
  const base = getFirestoreRestDocsBase();
  const url = `${base}/${encodeURIComponent(params.collectionId)}/${encodeURIComponent(
    params.docId
  )}?key=${encodeURIComponent(firebaseApiKey)}`;
  const resp = await fetchWithTimeout(
    url,
    {
      method: 'GET',
      headers: buildFirestoreRestHeaders(params.idToken, params.appCheckToken, false),
    },
    params.timeoutMs ?? 8000,
    params.stageLabel
  );
  if (resp.status === 404) return null;
  if (!resp.ok) {
    throw await createFirestoreRestError(resp, params.stageLabel);
  }
  const docObj = await resp.json().catch(() => null);
  if (!docObj?.name) return null;
  return {
    docId: extractDocIdFromRestName(docObj.name),
    fields: docObj.fields || {},
  };
}

function buildOptionalPublicRestHeaders(
  idToken?: string | null,
  appCheckToken?: string | null
): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Firebase-GMPID': firebaseAppId,
  };
  if (idToken) {
    headers.Authorization = `Bearer ${idToken}`;
  }
  if (appCheckToken) {
    headers['X-Firebase-AppCheck'] = appCheckToken;
  }
  return headers;
}

async function firestoreRestGetDocByPath(params: {
  docPathSegments: string[];
  idToken?: string | null;
  appCheckToken?: string | null;
  timeoutMs?: number;
  stageLabel: string;
}): Promise<{ docId: string; fields: Record<string, any> } | null> {
  const base = getFirestoreRestDocsBase();
  const encodedPath = params.docPathSegments.map((s) => encodeURIComponent(s)).join('/');
  const url = `${base}/${encodedPath}?key=${encodeURIComponent(firebaseApiKey)}`;
  const resp = await fetchWithTimeout(
    url,
    {
      method: 'GET',
      cache: 'no-store',
      headers: buildOptionalPublicRestHeaders(params.idToken, params.appCheckToken),
    },
    params.timeoutMs ?? 8000,
    params.stageLabel
  );
  if (resp.status === 404) return null;
  if (!resp.ok) {
    throw await createFirestoreRestError(resp, params.stageLabel);
  }
  const docObj = await resp.json().catch(() => null);
  if (!docObj?.name) return null;
  return {
    docId: extractDocIdFromRestName(docObj.name),
    fields: docObj.fields || {},
  };
}

export function parsePublicHubSummaryFromRestFields(
  fields: Record<string, any> | undefined,
  fallbackShareToken: string
): PublicPaymentHubSummary | null {
  if (!fields || typeof fields !== 'object') return null;
  const raw = fromFirestoreRestValue({ mapValue: { fields } });
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.sessionId !== 'string' || typeof raw.ownerUid !== 'string' || typeof raw.isActive !== 'boolean') {
    return null;
  }
  return {
    shareToken: typeof raw.shareToken === 'string' && raw.shareToken ? raw.shareToken : fallbackShareToken,
    sessionId: raw.sessionId,
    ownerUid: raw.ownerUid,
    sessionName: typeof raw.sessionName === 'string' ? raw.sessionName : 'Tagihan Patungan',
    location: typeof raw.location === 'string' ? raw.location : null,
    date: typeof raw.date === 'string' ? raw.date : '',
    currency: typeof raw.currency === 'string' ? raw.currency : 'IDR',
    ...(typeof raw.preGlobalGrandTotal === 'number' &&
    Number.isFinite(raw.preGlobalGrandTotal) &&
    raw.preGlobalGrandTotal >= 0
      ? { preGlobalGrandTotal: raw.preGlobalGrandTotal }
      : {}),
    ...(typeof raw.itemDiscountTotal === 'number' &&
    Number.isFinite(raw.itemDiscountTotal) &&
    raw.itemDiscountTotal >= 0
      ? { itemDiscountTotal: raw.itemDiscountTotal }
      : {}),
    ...(typeof raw.receiptDiscountTotal === 'number' &&
    Number.isFinite(raw.receiptDiscountTotal) &&
    raw.receiptDiscountTotal >= 0
      ? { receiptDiscountTotal: raw.receiptDiscountTotal }
      : {}),
    ...(typeof raw.globalDiscount === 'number' &&
    Number.isFinite(raw.globalDiscount) &&
    raw.globalDiscount >= 0
      ? { globalDiscount: raw.globalDiscount }
      : {}),
    ...(typeof raw.totalDiscount === 'number' &&
    Number.isFinite(raw.totalDiscount) &&
    raw.totalDiscount >= 0
      ? { totalDiscount: raw.totalDiscount }
      : {}),
    grandTotal: typeof raw.grandTotal === 'number' && Number.isFinite(raw.grandTotal) ? raw.grandTotal : 0,
    isActive: raw.isActive,
    payerMemberId: typeof raw.payerMemberId === 'string' ? raw.payerMemberId : null,
    payerName: typeof raw.payerName === 'string' ? raw.payerName : null,
    membersSummary: Array.isArray(raw.membersSummary) ? raw.membersSummary : [],
    receiptsMeta: Array.isArray(raw.receiptsMeta) ? raw.receiptsMeta : [],
    bankAccounts: Array.isArray(raw.bankAccounts) ? raw.bankAccounts : [],
    eWallets: Array.isArray(raw.eWallets) ? raw.eWallets : [],
    hasQris: Boolean(raw.hasQris),
    qrisMerchantName: typeof raw.qrisMerchantName === 'string' ? raw.qrisMerchantName : null,
    ...(Array.isArray(raw.qrisOptions)
      ? {
          qrisOptions: raw.qrisOptions
            .filter((q: any) => q && typeof q === 'object' && typeof q.id === 'string')
            .slice(0, 10)
            .map((q: any) => ({
              id: String(q.id),
              name: typeof q.name === 'string' ? q.name : 'QRIS',
              ...(typeof q.merchantName === 'string' ? { merchantName: q.merchantName } : {}),
            })),
        }
      : {}),
    createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : 0,
    updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
  };
}

export function parseMemberDetailFromRestFields(
  fields: Record<string, any> | undefined,
  fallbackShareToken: string,
  fallbackMemberId: string
): PublicMemberPaymentDetail | null {
  if (!fields || typeof fields !== 'object') return null;
  const raw = fromFirestoreRestValue({ mapValue: { fields } });
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.sessionId !== 'string' || typeof raw.ownerUid !== 'string') {
    return null;
  }
  return {
    shareToken: typeof raw.shareToken === 'string' && raw.shareToken ? raw.shareToken : fallbackShareToken,
    sessionId: raw.sessionId,
    ownerUid: raw.ownerUid,
    memberId: typeof raw.memberId === 'string' && raw.memberId ? raw.memberId : fallbackMemberId,
    memberName: typeof raw.memberName === 'string' ? raw.memberName : 'Anggota',
    color: typeof raw.color === 'string' ? raw.color : '#4F46E5',
    isPayer: Boolean(raw.isPayer),
    ...(typeof raw.preGlobalTotal === 'number' &&
    Number.isFinite(raw.preGlobalTotal) &&
    raw.preGlobalTotal >= 0
      ? { preGlobalTotal: raw.preGlobalTotal }
      : {}),
    ...(typeof raw.globalDiscountShare === 'number' &&
    Number.isFinite(raw.globalDiscountShare) &&
    raw.globalDiscountShare >= 0
      ? { globalDiscountShare: raw.globalDiscountShare }
      : {}),
    finalTotal: typeof raw.finalTotal === 'number' && Number.isFinite(raw.finalTotal) ? raw.finalTotal : 0,
    paymentStatus: raw.paymentStatus || 'unpaid',
    qrisPayload: typeof raw.qrisPayload === 'string' ? raw.qrisPayload : null,
    ...(Array.isArray(raw.qrisOptions)
      ? {
          qrisOptions: raw.qrisOptions
            .filter(
              (q: any) =>
                q &&
                typeof q === 'object' &&
                typeof q.qrisId === 'string' &&
                typeof q.payload === 'string'
            )
            .slice(0, 10)
            .map((q: any) => ({
              qrisId: String(q.qrisId),
              name: typeof q.name === 'string' ? q.name : 'QRIS',
              ...(typeof q.merchantName === 'string' ? { merchantName: q.merchantName } : {}),
              payload: String(q.payload),
            })),
        }
      : {}),
    receiptBreakdowns: Array.isArray(raw.receiptBreakdowns) ? raw.receiptBreakdowns : [],
    totalItemSubtotal:
      typeof raw.totalItemSubtotal === 'number' && Number.isFinite(raw.totalItemSubtotal)
        ? raw.totalItemSubtotal
        : 0,
    totalTax: typeof raw.totalTax === 'number' && Number.isFinite(raw.totalTax) ? raw.totalTax : 0,
    totalService: typeof raw.totalService === 'number' && Number.isFinite(raw.totalService) ? raw.totalService : 0,
    ...(typeof raw.totalItemDiscount === 'number' &&
    Number.isFinite(raw.totalItemDiscount) &&
    raw.totalItemDiscount >= 0
      ? { totalItemDiscount: raw.totalItemDiscount }
      : {}),
    totalDiscount:
      typeof raw.totalDiscount === 'number' && Number.isFinite(raw.totalDiscount) ? raw.totalDiscount : 0,
    totalFees: typeof raw.totalFees === 'number' && Number.isFinite(raw.totalFees) ? raw.totalFees : 0,
    updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
  };
}

async function probePublicFirestoreHealth(appCheckToken?: string | null): Promise<'healthy' | 'permission-denied' | 'network'> {
  try {
    await firestoreRestGetDocByPath({
      docPathSegments: ['test', 'connection'],
      idToken: null,
      appCheckToken,
      timeoutMs: 5000,
      stageLabel: 'memeriksa koneksi Firestore',
    });
    return 'healthy';
  } catch (err: any) {
    if (err?.code === 'permission-denied') {
      return 'permission-denied';
    }
    return 'network';
  }
}

async function verifyPublicHubFromServer(shareToken: string): Promise<PublicHubServerCheckResult> {
  if (!isValidShareTokenFormat(shareToken)) {
    return { kind: 'invalid' };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { kind: 'network', errorCode: 'offline' };
  }

  if (typeof fetch !== 'function') {
    try {
      const snap = await withTimeout(
        getDocFromServer(doc(db, PAYMENT_HUBS_COLLECTION, shareToken)),
        8000,
        'verifikasi status Payment Hub'
      );
      if (!snap.exists()) {
        return { kind: 'unavailable', reason: 'missing' };
      }
      const data = snap.data() as PublicPaymentHubSummary;
      if (!data.isActive) {
        return { kind: 'unavailable', reason: 'inactive' };
      }
      return { kind: 'active', hub: data };
    } catch (err: any) {
      const code = String(err?.code || '');
      if (code === 'not-found') {
        return { kind: 'unavailable', reason: 'missing' };
      }
      if (code === 'permission-denied') {
        const testOk = await FirebaseService.testConnection().catch(() => false);
        return testOk
          ? { kind: 'unavailable', reason: 'inactive_or_missing' }
          : { kind: 'network', errorCode: code };
      }
      return { kind: 'network', errorCode: code || 'network' };
    }
  }

  const [initialAppCheckToken, ownerIdToken] = await Promise.all([
    getOptionalAppCheckToken(false).catch(() => null),
    FirebaseService.getCurrentUser()
      ? FirebaseService.getIdToken(false).catch(() => null)
      : Promise.resolve(null),
  ]);
  let appCheckToken = initialAppCheckToken;

  // 1. If Google owner is signed in, try authenticated REST GET first (allows reading deactivated own hub cleanly)
  if (ownerIdToken) {
    try {
      const ownerDoc = await firestoreRestGetDocByPath({
        docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken],
        idToken: ownerIdToken,
        appCheckToken,
        timeoutMs: 8000,
        stageLabel: 'verifikasi Payment Hub pemilik',
      });
      if (!ownerDoc) {
        return { kind: 'unavailable', reason: 'missing' };
      }
      const parsedOwnerHub = parsePublicHubSummaryFromRestFields(ownerDoc.fields, shareToken);
      if (!parsedOwnerHub) {
        return { kind: 'network', errorCode: 'invalid-payload' };
      }
      if (!parsedOwnerHub.isActive) {
        return { kind: 'unavailable', reason: 'inactive' };
      }
      return { kind: 'active', hub: parsedOwnerHub };
    } catch (ownerErr: any) {
      const code = String(ownerErr?.code || '');
      if (code !== 'permission-denied' && code !== 'unauthenticated') {
        return { kind: 'network', errorCode: code || 'network' };
      }
      // If owner token expired/stale or viewer isn't the owner, fall through to unauthenticated public GET
    }
  }

  // 2. Unauthenticated public REST GET (never sends stale Auth ID token!)
  try {
    const publicDoc = await firestoreRestGetDocByPath({
      docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken],
      idToken: null,
      appCheckToken,
      timeoutMs: 8000,
      stageLabel: 'verifikasi Payment Hub publik',
    });
    if (!publicDoc) {
      return { kind: 'unavailable', reason: 'missing' };
    }
    const parsedHub = parsePublicHubSummaryFromRestFields(publicDoc.fields, shareToken);
    if (!parsedHub) {
      return { kind: 'network', errorCode: 'invalid-payload' };
    }
    if (!parsedHub.isActive) {
      return { kind: 'unavailable', reason: 'inactive' };
    }
    return { kind: 'active', hub: parsedHub };
  } catch (pubErr: any) {
    const code = String(pubErr?.code || '');
    if (code === 'not-found') {
      return { kind: 'unavailable', reason: 'missing' };
    }
    if (code === 'permission-denied') {
      // Confirm Firestore transport & App Check are healthy before concluding the hub was deleted/deactivated
      let health = await probePublicFirestoreHealth(appCheckToken);
      if (health === 'permission-denied') {
        const refreshedAppCheck = await getOptionalAppCheckToken(true).catch(() => null);
        if (refreshedAppCheck && refreshedAppCheck !== appCheckToken) {
          appCheckToken = refreshedAppCheck;
          try {
            const retriedDoc = await firestoreRestGetDocByPath({
              docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken],
              idToken: null,
              appCheckToken,
              timeoutMs: 8000,
              stageLabel: 'verifikasi ulang Payment Hub publik',
            });
            if (!retriedDoc) {
              return { kind: 'unavailable', reason: 'missing' };
            }
            const parsedRetry = parsePublicHubSummaryFromRestFields(retriedDoc.fields, shareToken);
            if (parsedRetry?.isActive) {
              return { kind: 'active', hub: parsedRetry };
            }
            if (parsedRetry && !parsedRetry.isActive) {
              return { kind: 'unavailable', reason: 'inactive' };
            }
          } catch (retryErr: any) {
            if (retryErr?.code !== 'permission-denied') {
              return { kind: 'network', errorCode: String(retryErr?.code || 'network') };
            }
          }
          health = await probePublicFirestoreHealth(appCheckToken);
        }
      }
      if (health === 'healthy') {
        return { kind: 'unavailable', reason: 'inactive_or_missing' };
      }
      return { kind: 'network', errorCode: health === 'permission-denied' ? 'app-check' : 'network' };
    }
    return { kind: 'network', errorCode: code || 'network' };
  }
}

async function firestoreRestDeactivateHubDoc(params: {
  docId: string;
  updatedAt: number;
  idToken: string;
  appCheckToken?: string | null;
  timeoutMs?: number;
}): Promise<void> {
  const base = getFirestoreRestDocsBase();
  const url =
    `${base}/${encodeURIComponent(PAYMENT_HUBS_COLLECTION)}/${encodeURIComponent(params.docId)}` +
    `?updateMask.fieldPaths=isActive&updateMask.fieldPaths=updatedAt&currentDocument.exists=true&key=${encodeURIComponent(
      firebaseApiKey
    )}`;
  const resp = await fetchWithTimeout(
    url,
    {
      method: 'PATCH',
      headers: buildFirestoreRestHeaders(params.idToken, params.appCheckToken, true),
      body: JSON.stringify({
        fields: {
          isActive: { booleanValue: false },
          updatedAt: { integerValue: String(Math.trunc(params.updatedAt)) },
        },
      }),
    },
    params.timeoutMs ?? 8000,
    'menonaktifkan Payment Hub di Firestore'
  );
  if (!resp.ok) {
    throw await createFirestoreRestError(resp, 'menonaktifkan Payment Hub di Firestore');
  }
}

async function firestoreRestDeleteDoc(params: {
  collectionId: string;
  docId: string;
  idToken: string;
  appCheckToken?: string | null;
  timeoutMs?: number;
  stageLabel: string;
}): Promise<void> {
  const base = getFirestoreRestDocsBase();
  const url = `${base}/${encodeURIComponent(params.collectionId)}/${encodeURIComponent(
    params.docId
  )}?key=${encodeURIComponent(firebaseApiKey)}`;
  const resp = await fetchWithTimeout(
    url,
    {
      method: 'DELETE',
      headers: buildFirestoreRestHeaders(params.idToken, params.appCheckToken, false),
    },
    params.timeoutMs ?? 8000,
    params.stageLabel
  );
  if (resp.status === 404) return;
  if (!resp.ok) {
    throw await createFirestoreRestError(resp, params.stageLabel);
  }
}

function toFirestoreRestValue(val: unknown): Record<string, any> {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { integerValue: '0' };
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return val.length > 0
      ? { arrayValue: { values: val.map((item) => toFirestoreRestValue(item)) } }
      : { arrayValue: {} };
  }
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) {
        fields[k] = toFirestoreRestValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function fromFirestoreRestValue(val: any): any {
  if (!val || typeof val !== 'object') return null;
  if ('stringValue' in val) return val.stringValue;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    const arr = Array.isArray(val.arrayValue?.values) ? val.arrayValue.values : [];
    return arr.map((item: any) => fromFirestoreRestValue(item));
  }
  if ('mapValue' in val) {
    const out: Record<string, any> = {};
    const fields = val.mapValue?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFirestoreRestValue(v);
    }
    return out;
  }
  return null;
}

async function firestoreRestPatchDocFields(params: {
  docPathSegments: string[];
  fields: Record<string, any>;
  updateMaskPaths: string[];
  idToken: string;
  appCheckToken?: string | null;
  timeoutMs?: number;
  requireExists?: boolean;
  stageLabel: string;
}): Promise<boolean> {
  const base = getFirestoreRestDocsBase();
  const encodedPath = params.docPathSegments.map((s) => encodeURIComponent(s)).join('/');
  const queryParts = params.updateMaskPaths.map(
    (p) => `updateMask.fieldPaths=${encodeURIComponent(p)}`
  );
  if (params.requireExists !== false) {
    queryParts.push('currentDocument.exists=true');
  }
  queryParts.push(`key=${encodeURIComponent(firebaseApiKey)}`);
  const url = `${base}/${encodedPath}?${queryParts.join('&')}`;

  const resp = await fetchWithTimeout(
    url,
    {
      method: 'PATCH',
      headers: buildFirestoreRestHeaders(params.idToken, params.appCheckToken, true),
      body: JSON.stringify({ fields: params.fields }),
    },
    params.timeoutMs ?? 8000,
    params.stageLabel
  );
  if (resp.status === 404) {
    return false;
  }
  if (!resp.ok) {
    throw await createFirestoreRestError(resp, params.stageLabel);
  }
  return true;
}

async function firestoreRestCreateDoc(params: {
  parentSegments?: string[];
  collectionId: string;
  docId: string;
  fields: Record<string, any>;
  idToken: string;
  appCheckToken?: string | null;
  timeoutMs?: number;
  stageLabel: string;
}): Promise<void> {
  const base = getFirestoreRestDocsBase();
  const parentPrefix =
    params.parentSegments && params.parentSegments.length > 0
      ? `${params.parentSegments.map((s) => encodeURIComponent(s)).join('/')}/`
      : '';
  const url = `${base}/${parentPrefix}${encodeURIComponent(
    params.collectionId
  )}?documentId=${encodeURIComponent(params.docId)}&key=${encodeURIComponent(firebaseApiKey)}`;

  const resp = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: buildFirestoreRestHeaders(params.idToken, params.appCheckToken, true),
      body: JSON.stringify({ fields: params.fields }),
    },
    params.timeoutMs ?? 8000,
    params.stageLabel
  );
  if (!resp.ok) {
    throw await createFirestoreRestError(resp, params.stageLabel);
  }
}

function getFirestoreRestDocName(docPathSegments: string[]): string {
  const encodedSegments = docPathSegments.map((s) => encodeURIComponent(s)).join('/');
  return `projects/${firebaseProjectId}/databases/${firestoreDatabaseId}/documents/${encodedSegments}`;
}

function buildFirestoreRestFields(obj: Record<string, any>): Record<string, any> {
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      fields[k] = toFirestoreRestValue(v);
    }
  }
  return fields;
}

export interface FirestoreRestCommitWrite {
  update?: {
    name: string;
    fields: Record<string, any>;
  };
  delete?: string;
  currentDocument?: { exists: boolean };
}

async function firestoreRestListDocIds(params: {
  parentSegments: string[];
  collectionId: string;
  idToken: string;
  appCheckToken?: string | null;
  timeoutMs?: number;
  stageLabel: string;
}): Promise<string[]> {
  const base = getFirestoreRestDocsBase();
  const parentPrefix =
    params.parentSegments.length > 0
      ? `${params.parentSegments.map((s) => encodeURIComponent(s)).join('/')}/`
      : '';
  const url = `${base}/${parentPrefix}${encodeURIComponent(
    params.collectionId
  )}?pageSize=100&mask.fieldPaths=__name__&key=${encodeURIComponent(firebaseApiKey)}`;
  const resp = await fetchWithTimeout(
    url,
    {
      method: 'GET',
      headers: buildFirestoreRestHeaders(params.idToken, params.appCheckToken, false),
    },
    params.timeoutMs ?? 8000,
    params.stageLabel
  );
  if (resp.status === 404) return [];
  if (!resp.ok) {
    throw await createFirestoreRestError(resp, params.stageLabel);
  }
  const data = await resp.json().catch(() => null);
  const docs = Array.isArray(data?.documents) ? data.documents : [];
  return docs
    .map((d: any) => extractDocIdFromRestName(d?.name))
    .filter((id: string) => Boolean(id));
}

async function firestoreRestCommitWrites(params: {
  writes: FirestoreRestCommitWrite[];
  idToken: string;
  appCheckToken?: string | null;
  timeoutMs?: number;
  stageLabel: string;
}): Promise<void> {
  if (params.writes.length === 0) return;
  const base = getFirestoreRestDocsBase();
  const url = `${base}:commit?key=${encodeURIComponent(firebaseApiKey)}`;
  const resp = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: buildFirestoreRestHeaders(params.idToken, params.appCheckToken, true),
      body: JSON.stringify({ writes: params.writes }),
    },
    params.timeoutMs ?? 12000,
    params.stageLabel
  );
  if (!resp.ok) {
    throw await createFirestoreRestError(resp, params.stageLabel);
  }
}

export function buildFirestoreCommitChunksForHub(params: {
  hubSummary: PublicPaymentHubSummary;
  memberDetails: PublicMemberPaymentDetail[];
  staleMemberDetailIds?: string[];
  maxDetailOpsPerCommit?: number;
}): FirestoreRestCommitWrite[][] {
  const maxDetailOps = Math.max(1, Math.min(6, params.maxDetailOpsPerCommit ?? 6));
  const shareToken = params.hubSummary.shareToken;
  const hubWrite: FirestoreRestCommitWrite = {
    update: {
      name: getFirestoreRestDocName([PAYMENT_HUBS_COLLECTION, shareToken]),
      fields: buildFirestoreRestFields(params.hubSummary as any),
    },
  };

  const detailOps: FirestoreRestCommitWrite[] = params.memberDetails.map((detail) => ({
    update: {
      name: getFirestoreRestDocName([
        PAYMENT_HUBS_COLLECTION,
        shareToken,
        'member_details',
        detail.memberId,
      ]),
      fields: buildFirestoreRestFields(detail as any),
    },
  }));

  const validMemberIds = new Set(params.memberDetails.map((d) => d.memberId));
  for (const staleId of params.staleMemberDetailIds || []) {
    if (staleId && !validMemberIds.has(staleId)) {
      detailOps.push({
        delete: getFirestoreRestDocName([
          PAYMENT_HUBS_COLLECTION,
          shareToken,
          'member_details',
          staleId,
        ]),
      });
    }
  }

  const firstBatchDetails = detailOps.slice(0, maxDetailOps);
  const chunks: FirestoreRestCommitWrite[][] = [[hubWrite, ...firstBatchDetails]];

  for (let i = maxDetailOps; i < detailOps.length; i += maxDetailOps) {
    chunks.push(detailOps.slice(i, i + maxDetailOps));
  }
  return chunks;
}

async function rtdbRestSetJson(params: {
  rtdbBaseUrl: string;
  path: string;
  payload: unknown;
  idToken: string;
  timeoutMs?: number;
  stageLabel: string;
}): Promise<void> {
  const cleanBase = params.rtdbBaseUrl.replace(/\/+$/, '');
  const cleanPath = params.path.replace(/^\/+/, '');
  const url = `${cleanBase}/${cleanPath}.json?auth=${encodeURIComponent(params.idToken)}`;
  const resp = await fetchWithTimeout(
    url,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.payload),
    },
    params.timeoutMs ?? 8000,
    params.stageLabel
  );
  if (!resp.ok) {
    const errBody = await resp.json().catch(() => ({}));
    const rawMsg = String(errBody?.error || resp.statusText || `HTTP ${resp.status}`);
    const err: any = new Error(rawMsg);
    if (resp.status === 401 || resp.status === 403 || rawMsg.toLowerCase().includes('permission denied')) {
      err.code = 'PERMISSION_DENIED';
      err.isDefinitiveRuleOrAuthError = true;
    } else if (resp.status === 404) {
      err.code = 'rtdb/not-found';
    }
    throw err;
  }
}

async function rtdbRestPatchJson(params: {
  rtdbBaseUrl: string;
  path: string;
  payload: Record<string, unknown>;
  idToken: string;
  timeoutMs?: number;
  stageLabel: string;
}): Promise<void> {
  const cleanBase = params.rtdbBaseUrl.replace(/\/+$/, '');
  const cleanPath = params.path.replace(/^\/+/, '');
  const url = `${cleanBase}/${cleanPath}.json?auth=${encodeURIComponent(params.idToken)}`;
  const resp = await fetchWithTimeout(
    url,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.payload),
    },
    params.timeoutMs ?? 8000,
    params.stageLabel
  );
  if (!resp.ok) {
    const errBody = await resp.json().catch(() => ({}));
    const rawMsg = String(errBody?.error || resp.statusText || `HTTP ${resp.status}`);
    const err: any = new Error(rawMsg);
    if (resp.status === 401 || resp.status === 403 || rawMsg.toLowerCase().includes('permission denied')) {
      err.code = 'PERMISSION_DENIED';
      err.isDefinitiveRuleOrAuthError = true;
    } else if (resp.status === 404) {
      err.code = 'rtdb/not-found';
    }
    throw err;
  }
}

async function rtdbRestGetJson<T = unknown>(params: {
  rtdbBaseUrl: string;
  path: string;
  idToken?: string | null;
  timeoutMs?: number;
  stageLabel: string;
}): Promise<T | null> {
  const cleanBase = params.rtdbBaseUrl.replace(/\/+$/, '');
  const cleanPath = params.path.replace(/^\/+/, '');
  const authSuffix = params.idToken ? `?auth=${encodeURIComponent(params.idToken)}` : '';
  const url = `${cleanBase}/${cleanPath}.json${authSuffix}`;
  const resp = await fetchWithTimeout(
    url,
    { method: 'GET' },
    params.timeoutMs ?? 8000,
    params.stageLabel
  );
  if (resp.status === 404) {
    return null;
  }
  if (!resp.ok) {
    const errBody = await resp.json().catch(() => ({}));
    const rawMsg = String(errBody?.error || resp.statusText || `HTTP ${resp.status}`);
    const err: any = new Error(rawMsg);
    if (resp.status === 401 || resp.status === 403 || rawMsg.toLowerCase().includes('permission denied')) {
      err.code = 'PERMISSION_DENIED';
      err.isDefinitiveRuleOrAuthError = true;
    } else if (resp.status === 404) {
      err.code = 'rtdb/not-found';
    }
    throw err;
  }
  return (await resp.json().catch(() => null)) as T | null;
}

async function rtdbRestDeletePath(params: {
  rtdbBaseUrl: string;
  path: string;
  idToken: string;
  timeoutMs?: number;
  stageLabel: string;
}): Promise<void> {
  const cleanBase = params.rtdbBaseUrl.replace(/\/+$/, '');
  const cleanPath = params.path.replace(/^\/+/, '');
  const url = `${cleanBase}/${cleanPath}.json?auth=${encodeURIComponent(params.idToken)}`;
  await fetchWithTimeout(
    url,
    { method: 'DELETE' },
    params.timeoutMs ?? 6000,
    params.stageLabel
  ).catch(() => {});
}

export function buildPublicProofRefPayload(params: {
  proofId: string;
  visitorUid: string;
  slotId: string;
  status: ProofReviewStatus;
  submittedAt: number;
}): PublicProofRef {
  return {
    proofId: String(params.proofId || '').trim().slice(0, 80),
    visitorUid: String(params.visitorUid || '').trim().slice(0, 128),
    slotId: String(params.slotId || '').trim().slice(0, 32),
    status:
      params.status === 'approved' || params.status === 'rejected'
        ? params.status
        : 'pending_review',
    submittedAt: Number.isFinite(params.submittedAt) && params.submittedAt > 0
      ? Math.trunc(params.submittedAt)
      : Date.now(),
  };
}

export function normalizePublicProofRefsMap(raw: unknown): Record<string, PublicProofRef> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const result: Record<string, PublicProofRef> = {};
  for (const [memberId, entry] of Object.entries(raw as Record<string, any>)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const proofId = typeof entry.proofId === 'string' ? entry.proofId.trim() : '';
    const visitorUid = typeof entry.visitorUid === 'string' ? entry.visitorUid.trim() : '';
    const slotId = typeof entry.slotId === 'string' ? entry.slotId.trim() : '';
    const status = entry.status;
    const submittedAt = Number(entry.submittedAt);
    if (!memberId || !/^prf_[A-Za-z0-9_-]{12,80}$/.test(proofId) || !visitorUid) continue;
    if (slotId !== 'slot_1' && slotId !== 'slot_2' && slotId !== 'slot_3') continue;
    if (status !== 'pending_review' && status !== 'approved' && status !== 'rejected') continue;
    if (!Number.isFinite(submittedAt) || submittedAt <= 0) continue;
    result[memberId] = buildPublicProofRefPayload({
      proofId,
      visitorUid,
      slotId,
      status,
      submittedAt,
    });
  }
  return result;
}

async function writePublicProofRefBestEffort(params: {
  ownerUid: string;
  shareToken: string;
  memberId: string;
  proofRef: PublicProofRef;
  idToken?: string | null;
}): Promise<void> {
  const { ownerUid, shareToken, memberId, proofRef } = params;
  if (!ownerUid || !shareToken || !memberId || !proofRef.proofId || !proofRef.visitorUid || !proofRef.slotId) {
    return;
  }
  try {
    const activeRtdb = await resolveRtdbForPublicCaller();
    const path = `hub_proof_refs/${ownerUid}/${shareToken}/${memberId}`;
    const publicUser = FirebaseService.getPublicHubAuthUser();
    const token =
      params.idToken ??
      (publicUser ? await publicUser.getIdToken(false).catch(() => null) : null);

    if (token && cachedActiveRtdbUrl) {
      try {
        await rtdbRestSetJson({
          rtdbBaseUrl: cachedActiveRtdbUrl,
          path,
          payload: proofRef,
          idToken: token,
          timeoutMs: 6000,
          stageLabel: 'memperbarui indeks bukti transfer',
        });
        return;
      } catch {
        // fallback cleanly to SDK below
      }
    }
    const nodeRef = rtdbRef(activeRtdb, path);
    await withTimeout(rtdbSet(nodeRef, proofRef), 6000, 'memperbarui indeks bukti transfer');
  } catch {
    // Non-blocking: if database.rules.json in Firebase Console hasn't been updated yet,
    // primary proof submission/review/hydration still succeeds seamlessly.
  }
}

export function formatPaymentHubError(err: any, stageContext?: string): string {
  const code = String(err?.code || '').trim();
  const rawMessage = String(err?.message || '').trim();
  const lower = rawMessage.toLowerCase();
  const prefix =
    stageContext && !rawMessage.startsWith(`${stageContext}:`) ? `${stageContext}: ` : '';

  if (code === 'auth/network-request-failed') {
    return 'Koneksi internet terputus. Coba lagi.';
  }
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

export function isRtdbPermissionDeniedError(err: unknown): boolean {
  const code = String((err as any)?.code || '').trim().toLowerCase();
  const message = String((err as any)?.message || err || '').toLowerCase();
  return (
    code === 'permission_denied' ||
    code === 'permission-denied' ||
    message.includes('permission_denied') ||
    message.includes('permission denied')
  );
}

export function buildLegacyCompatibleProofAiPatch(
  fullPatch: Record<string, any>
): Record<string, any> {
  const legacyPatch: Record<string, any> = {};
  if (fullPatch.aiHintStatus !== undefined) {
    legacyPatch.aiHintStatus = fullPatch.aiHintStatus;
  }
  if (fullPatch.aiHint !== undefined) {
    legacyPatch.aiHint = fullPatch.aiHint;
  }
  return legacyPatch;
}

export async function patchProofAiMetadataWithFallback(params: {
  fullPatch: Record<string, any>;
  writePatch: (patch: Record<string, any>) => Promise<void>;
}): Promise<{
  persisted: 'full' | 'legacy' | 'none';
  permissionDeniedOnExtendedSchema: boolean;
  error?: unknown;
}> {
  try {
    await params.writePatch(params.fullPatch);
    return { persisted: 'full', permissionDeniedOnExtendedSchema: false };
  } catch (fullErr) {
    if (!isRtdbPermissionDeniedError(fullErr)) {
      return { persisted: 'none', permissionDeniedOnExtendedSchema: false, error: fullErr };
    }
    const legacyPatch = buildLegacyCompatibleProofAiPatch(params.fullPatch);
    const hasExtendedKeys = Object.keys(params.fullPatch).some(
      (k) => k !== 'aiHintStatus' && k !== 'aiHint'
    );
    if (hasExtendedKeys && Object.keys(legacyPatch).length > 0) {
      try {
        await params.writePatch(legacyPatch);
        return { persisted: 'legacy', permissionDeniedOnExtendedSchema: true };
      } catch (legacyErr) {
        return {
          persisted: 'none',
          permissionDeniedOnExtendedSchema: true,
          error: legacyErr,
        };
      }
    }
    return {
      persisted: 'none',
      permissionDeniedOnExtendedSchema: true,
      error: fullErr,
    };
  }
}

export function isHubClosedFromRegistryMembers(membersVal: unknown): boolean {
  return Boolean(
    membersVal &&
      typeof membersVal === 'object' &&
      (membersVal as Record<string, unknown>).__closed__ === true
  );
}

export function buildClosedRegistryMembersMap(): Record<string, true> {
  return { __closed__: true };
}

export function buildDeletedRegistryPayload(sessionId: string, now = Date.now()) {
  return {
    isActive: false,
    sessionId,
    updatedAt: now,
    members: { __deleted__: true as const },
  };
}

export function collectHubTokensForSession(
  session: Pick<BillSession, 'id' | 'paymentHub'>,
  firestoreHubs: Array<{ shareToken: string; sessionId: string; docId?: string }>
): string[] {
  const tokenSet = new Set<string>();
  const directToken = session.paymentHub?.shareToken;
  if (directToken && /^[A-Za-z0-9_-]{32,64}$/.test(directToken)) {
    tokenSet.add(directToken);
  }
  const sanitizedTargetSessionId = sanitizeDocId(session.id, '', 100);
  for (const row of firestoreHubs) {
    const matchesSession =
      row &&
      (row.sessionId === session.id ||
        (Boolean(sanitizedTargetSessionId) && row.sessionId === sanitizedTargetSessionId));
    if (matchesSession) {
      if (row.shareToken && /^[A-Za-z0-9_-]{32,64}$/.test(row.shareToken)) {
        tokenSet.add(row.shareToken);
      }
      if (row.docId && /^[A-Za-z0-9_-]{32,64}$/.test(row.docId)) {
        tokenSet.add(row.docId);
      }
    }
  }
  return Array.from(tokenSet);
}

function isFirestorePermissionOrMissingError(err: any): 'permission-denied' | 'not-found' | null {
  const code = String(err?.code || '').trim().toLowerCase();
  const msg = String(err?.message || '').toLowerCase();
  if (code === 'not-found' || msg.includes('no document to update')) {
    return 'not-found';
  }
  if (
    code === 'permission-denied' ||
    code === 'permission_denied' ||
    msg.includes('missing or insufficient permissions') ||
    msg.includes('permission-denied')
  ) {
    return 'permission-denied';
  }
  return null;
}

export async function commitHubDeactivationWithDeleteFallback(params: {
  docIds: string[];
  commitBatchUpdate: (docIds: string[]) => Promise<void>;
  updateSingleDoc: (docId: string) => Promise<void>;
  deleteSingleDoc: (docId: string) => Promise<void>;
}): Promise<{ updatedDocIds: string[]; deletedDocIds: string[] }> {
  const uniqueDocIds = Array.from(new Set(params.docIds.filter(Boolean)));
  if (uniqueDocIds.length === 0) {
    return { updatedDocIds: [], deletedDocIds: [] };
  }

  try {
    await params.commitBatchUpdate(uniqueDocIds);
    return { updatedDocIds: uniqueDocIds, deletedDocIds: [] };
  } catch (batchErr: any) {
    const batchKind = isFirestorePermissionOrMissingError(batchErr);
    if (!batchKind) {
      throw batchErr;
    }

    const updatedDocIds: string[] = [];
    const deletedDocIds: string[] = [];

    for (const docId of uniqueDocIds) {
      try {
        await params.updateSingleDoc(docId);
        updatedDocIds.push(docId);
      } catch (updateErr: any) {
        const updateKind = isFirestorePermissionOrMissingError(updateErr);
        if (updateKind === 'not-found') {
          deletedDocIds.push(docId);
          continue;
        }
        if (updateKind === 'permission-denied') {
          // Existing/legacy payment_hubs docs may fail strict isValidPaymentHub checks on update;
          // permanent session deletion is allowed to delete owned hub docs via allow delete: if isOwner(...)
          try {
            await params.deleteSingleDoc(docId);
            deletedDocIds.push(docId);
          } catch (deleteErr: any) {
            if (isFirestorePermissionOrMissingError(deleteErr) === 'not-found') {
              deletedDocIds.push(docId);
              continue;
            }
            throw deleteErr;
          }
          continue;
        }
        throw updateErr;
      }
    }

    return { updatedDocIds, deletedDocIds };
  }
}

export function buildClosedSessionConfig(
  existingConfig: BillSession['paymentHub'] | undefined,
  isClosed: boolean,
  now = Date.now()
): NonNullable<BillSession['paymentHub']> {
  const base = existingConfig
    ? { ...existingConfig }
    : {
        shareToken: '',
        isActive: false,
        publishedAt: now,
        updatedAt: now,
      };

  const next: NonNullable<BillSession['paymentHub']> = {
    ...base,
    isClosed,
    updatedAt: now,
  };
  if (isClosed) {
    next.closedAt = existingConfig?.isClosed && existingConfig.closedAt ? existingConfig.closedAt : now;
  } else {
    delete next.closedAt;
  }
  return next;
}

function buildActiveRegistryMembersMap(session: BillSession): Record<string, true> {
  const membersMap: Record<string, true> = {};
  const usedIds = new Map<string, number>();
  (session.members || []).slice(0, 20).forEach((m, idx) => {
    const baseId = sanitizeDocId(m?.id, `mem_${idx + 1}`, 74);
    const seen = usedIds.get(baseId) || 0;
    usedIds.set(baseId, seen + 1);
    const uniqueId = seen === 0 ? baseId : boundUtf8(`${baseId}_${seen + 1}`, 80);
    membersMap[uniqueId] = true;
  });
  return membersMap;
}

async function runWithBoundedConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const runnerCount = Math.min(Math.max(1, limit), items.length);
  await Promise.all(
    Array.from({ length: runnerCount }, async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= items.length) break;
        results[idx] = await worker(items[idx], idx);
      }
    })
  );
  return results;
}

async function writeRtdbJsonFast(params: {
  path: string;
  payload: unknown;
  idToken?: string | null;
  timeoutMs?: number;
  stageLabel: string;
}): Promise<void> {
  const canUseRest = typeof fetch === 'function' && Boolean(params.idToken);
  const restBase = (cachedActiveRtdbUrl || rtdbDatabaseUrl).replace(/\/+$/, '');

  if (canUseRest && restBase && params.idToken) {
    try {
      await rtdbRestSetJson({
        rtdbBaseUrl: restBase,
        path: params.path,
        payload: params.payload,
        idToken: params.idToken,
        timeoutMs: params.timeoutMs ?? 8000,
        stageLabel: params.stageLabel,
      });
      if (!cachedActiveRtdb) {
        cachedActiveRtdb = getPrimaryRtdb();
      }
      cachedActiveRtdbUrl = restBase;
      cachedActiveRtdbAt = Date.now();
      return;
    } catch (restErr: any) {
      if (restErr?.isDefinitiveRuleOrAuthError) {
        throw restErr;
      }
      if (restErr?.code === 'rtdb/not-found') {
        const discoveredDb = await resolveActiveRtdb();
        const discoveredUrl = (cachedActiveRtdbUrl || rtdbDatabaseUrl).replace(/\/+$/, '');
        if (discoveredUrl && discoveredUrl !== restBase) {
          await rtdbRestSetJson({
            rtdbBaseUrl: discoveredUrl,
            path: params.path,
            payload: params.payload,
            idToken: params.idToken,
            timeoutMs: params.timeoutMs ?? 8000,
            stageLabel: params.stageLabel,
          });
          return;
        }
        const targetRef = rtdbRef(discoveredDb, params.path);
        await withTimeout(rtdbSet(targetRef, params.payload), params.timeoutMs ?? 10000, params.stageLabel);
        return;
      }
    }
  }

  const activeRtdb = await resolveActiveRtdb();
  const targetRef = rtdbRef(activeRtdb, params.path);
  await withTimeout(rtdbSet(targetRef, params.payload), params.timeoutMs ?? 10000, params.stageLabel);
}

async function sourceToRtdbJpeg(
  source: Blob | string,
  stageLabel: string
): Promise<{ dataUrl: string; sizeBytes: number; fingerprint: string }> {
  if (typeof source === 'string') {
    const validExisting = validateJpegBase64DataUrl(source, {
      minLength: 160,
      maxBytes: MAX_STORAGE_IMAGE_BYTES,
    });
    if (validExisting.valid) {
      const trimmed = source.trim();
      return {
        dataUrl: trimmed,
        sizeBytes: validExisting.sizeBytes,
        fingerprint: `${validExisting.sizeBytes}:image/jpeg`,
      };
    }
    const compressed = await withTimeout(
      compressImageToJpegLimit(source, MAX_STORAGE_IMAGE_BYTES),
      10000,
      stageLabel
    );
    return {
      dataUrl: compressed.dataUrl,
      sizeBytes: compressed.sizeBytes,
      fingerprint: `${compressed.sizeBytes}:image/jpeg`,
    };
  }

  if (source.type === 'image/jpeg' && source.size > 0 && source.size <= MAX_STORAGE_IMAGE_BYTES) {
    const dataUrl = await blobToDataUrl(source);
    const check = validateJpegBase64DataUrl(dataUrl, {
      minLength: 160,
      maxBytes: MAX_STORAGE_IMAGE_BYTES,
    });
    if (check.valid) {
      return {
        dataUrl: dataUrl.trim(),
        sizeBytes: check.sizeBytes,
        fingerprint: `${source.size}:${source.type || 'image/jpeg'}`,
      };
    }
  }

  const compressed = await withTimeout(
    compressImageToJpegLimit(source, MAX_STORAGE_IMAGE_BYTES),
    10000,
    stageLabel
  );
  return {
    dataUrl: compressed.dataUrl,
    sizeBytes: compressed.sizeBytes,
    fingerprint: `${source.size}:${source.type || 'unknown'}`,
  };
}

async function readOwnerVaultSessionMap(params: {
  ownerUid: string;
  sessionId: string;
  idToken?: string | null;
}): Promise<{ data: Record<string, any> | null; permissionDenied: boolean; error?: string }> {
  const sessionKey = getOwnerReceiptSessionKey(params.sessionId);
  const path = `owner_receipts/${params.ownerUid}/${sessionKey}`;
  try {
    await resolveActiveRtdb();
    const rtdbBase = (cachedActiveRtdbUrl || rtdbDatabaseUrl).replace(/\/+$/, '');
    if (typeof fetch === 'function' && rtdbBase && params.idToken) {
      try {
        const res = await rtdbRestGetJson<Record<string, any>>({
          rtdbBaseUrl: rtdbBase,
          path,
          idToken: params.idToken,
          timeoutMs: 7000,
          stageLabel: 'memeriksa arsip cloud foto struk',
        });
        return { data: res && typeof res === 'object' ? res : null, permissionDenied: false };
      } catch (restErr: any) {
        if (restErr?.code === 'PERMISSION_DENIED' || restErr?.isDefinitiveRuleOrAuthError) {
          return {
            data: null,
            permissionDenied: true,
            error: formatPaymentHubError(restErr, 'Arsip cloud foto struk'),
          };
        }
      }
    }
    const activeRtdb = await resolveActiveRtdb();
    const snap = await withTimeout(
      rtdbGet(rtdbRef(activeRtdb, path)),
      8000,
      'memeriksa arsip cloud foto struk'
    );
    const val = snap.exists() ? snap.val() : null;
    return { data: val && typeof val === 'object' ? val : null, permissionDenied: false };
  } catch (err: any) {
    const code = String(err?.code || '').toLowerCase();
    const msg = String(err?.message || '').toLowerCase();
    const isPermDenied = code.includes('permission') || msg.includes('permission denied');
    return {
      data: null,
      permissionDenied: isPermDenied,
      error: formatPaymentHubError(err, 'Arsip cloud foto struk'),
    };
  }
}

async function resolveLocalReceiptBlobs(
  rec: {
    id: string;
    imageUrl?: string;
    scanImageStatus?: string | null;
  },
  storageRecId: string,
  options?: { strictProcessedPrimaryOnly?: boolean }
): Promise<{ primaryBlob: Blob | null; originalBlob: Blob | null }> {
  const strictProcessedOnly = Boolean(options?.strictProcessedPrimaryOnly);
  const processedEligible = isReceiptProcessedScanEligible(rec);
  let primaryBlob: Blob | null = null;

  if (!strictProcessedOnly || processedEligible) {
    primaryBlob = await withTimeout(
      strictProcessedOnly
        ? ReceiptImageStore.getStrictPrimaryReceiptImageBlob(rec.id)
        : ReceiptImageStore.getReceiptImageBlob(rec.id),
      4000,
      'baca cache foto struk'
    ).catch(() => null);

    if (!primaryBlob && storageRecId !== rec.id) {
      primaryBlob = await withTimeout(
        strictProcessedOnly
          ? ReceiptImageStore.getStrictPrimaryReceiptImageBlob(storageRecId)
          : ReceiptImageStore.getReceiptImageBlob(storageRecId),
        4000,
        'baca cache foto struk'
      ).catch(() => null);
    }
  }

  let originalBlob: Blob | null = await withTimeout(
    ReceiptImageStore.getOriginalReceiptImageBlob(rec.id),
    4000,
    'baca cadangan foto struk asli'
  ).catch(() => null);

  if (!originalBlob && storageRecId !== rec.id) {
    originalBlob = await withTimeout(
      ReceiptImageStore.getOriginalReceiptImageBlob(storageRecId),
      4000,
      'baca cadangan foto struk asli'
    ).catch(() => null);
  }

  if (!strictProcessedOnly && !primaryBlob && originalBlob) {
    primaryBlob = originalBlob;
  }

  if (
    (!strictProcessedOnly || processedEligible) &&
    !primaryBlob &&
    typeof rec.imageUrl === 'string' &&
    rec.imageUrl.startsWith('data:image/')
  ) {
    try {
      const resp = await fetch(rec.imageUrl);
      if (resp.ok) {
        primaryBlob = await resp.blob();
      }
    } catch {}
  }

  return { primaryBlob, originalBlob };
}

async function syncHubRegistryAndReceiptsToRtdb(
  session: BillSession,
  ownerUid: string,
  shareToken: string,
  isActive: boolean,
  fallbackReceiptDataUrls?: Map<string, { dataUrl: string; sizeBytes: number }>,
  idToken?: string | null,
  syncOptions?: { forceHubWrite?: boolean }
): Promise<{
  imageMap: Map<string, boolean>;
  warnings: string[];
  missingMediaReceipts: string[];
  wroteHubCount: number;
}> {
  const imageMap = new Map<string, boolean>();
  const warnings: string[] = [];
  const now = Date.now();
  const sessionKey = getOwnerReceiptSessionKey(session.id);
  const forceHubWrite = Boolean(syncOptions?.forceHubWrite);
  let wroteHubCount = 0;

  const rawMembersMap = buildActiveRegistryMembersMap(session);
  if (Object.keys(rawMembersMap).length === 0) {
    throw new Error('Tambahkan minimal 1 anggota sebelum mengaktifkan Payment Hub.');
  }

  // When a Bill is CLOSED, replace valid member IDs in RTDB hub_registry with { __closed__: true }
  // so database.rules.json blocks all new visitor proof writes while keeping summary & receipt reads active.
  const registryMembers = session.paymentHub?.isClosed
    ? buildClosedRegistryMembersMap()
    : rawMembersMap;

  // 1. Write hub_registry/{ownerUid}/{shareToken} via fast RTDB REST (fallback to SDK)
  const writeRegistryTask = writeRtdbJsonFast({
    path: `hub_registry/${ownerUid}/${shareToken}`,
    payload: {
      isActive,
      sessionId: session.id,
      updatedAt: now,
      members: registryMembers,
    },
    idToken,
    timeoutMs: 10000,
    stageLabel: 'menyimpan registri Payment Hub ke Realtime Database',
  }).catch((err) => {
    throw new Error(formatPaymentHubError(err, 'Realtime Database'));
  });

  // Always fetch owner_receipts vault ONCE per publish when session has receipts so cross-device
  // devices (e.g. iPad) retrieve HP primary AND _orig photos reliably even if local cache only has primary
  // or if a receipt's hasReceiptImage metadata wasn't set yet.
  const receipts = (session.receipts || []).slice(0, 15);
  const ownerVaultPromise =
    receipts.length > 0
      ? readOwnerVaultSessionMap({ ownerUid, sessionId: session.id, idToken })
      : Promise.resolve({ data: null, permissionDenied: false });

  const ownerVaultResult = await ownerVaultPromise;
  if (ownerVaultResult.permissionDenied) {
    warnings.push(
      'Izin RTDB owner_receipts belum aktif. Publikasikan database.rules.json terbaru agar sinkronisasi lintas perangkat berjalan optimal.'
    );
  }
  const ownerVaultMap = ownerVaultResult.data || {};
  const rtdbBase = (cachedActiveRtdbUrl || rtdbDatabaseUrl).replace(/\/+$/, '');

  const readHubNode = async (
    targetPath: string,
    stageLabel: string
  ): Promise<{ dataUrl: string; sizeBytes: number } | null> => {
    if (typeof fetch === 'function' && rtdbBase) {
      try {
        const existingVal = await rtdbRestGetJson<{ dataUrl?: string; sizeBytes?: number }>({
          rtdbBaseUrl: rtdbBase,
          path: targetPath,
          idToken,
          timeoutMs: 6000,
          stageLabel,
        });
        return parseReceiptImagePayload(existingVal);
      } catch {}
    }
    try {
      const activeRtdb = await resolveActiveRtdb();
      const snap = await withTimeout(rtdbGet(rtdbRef(activeRtdb, targetPath)), 7000, stageLabel);
      return snap.exists() ? parseReceiptImagePayload(snap.val()) : null;
    } catch {
      return null;
    }
  };

  // 2. Upload ONLY final processed scans to hub_receipts (NEVER send _orig to Payment Hub),
  // while keeping both processed primary and _orig synced in Owner's private owner_receipts vault.
  const uploadReceiptsTask = runWithBoundedConcurrency(receipts, 3, async (rec, idx) => {
    const storageRecId = getHubReceiptStorageId(rec.id, idx);
    const origKey = getOriginalReceiptImageKey(storageRecId);
    const primaryPath = `hub_receipts/${ownerUid}/${shareToken}/${storageRecId}`;
    const origPath = `hub_receipts/${ownerUid}/${shareToken}/${origKey}`;
    const isValidOrigKey = /^rec_[A-Za-z0-9_-]{1,76}$/.test(origKey);
    const processedEligible = isReceiptProcessedScanEligible(rec);
    const setRecImagePresence = (val: boolean) => {
      imageMap.set(rec.id, val);
      imageMap.set(storageRecId, val);
    };

    try {
      const vaultEntries = findReceiptEntriesInOwnerVault(ownerVaultMap, rec, idx);
      const { primaryBlob, originalBlob } = await resolveLocalReceiptBlobs(rec, storageRecId, {
        strictProcessedPrimaryOnly: true,
      });
      const carriedOver = processedEligible
        ? fallbackReceiptDataUrls?.get(rec.id) || fallbackReceiptDataUrls?.get(storageRecId)
        : undefined;

      // Resolve processed PRIMARY payload strictly (never fall back to _orig)
      let primaryDataUrl = '';
      let primarySizeBytes = 0;
      let primaryFingerprint = '';
      let primarySourceKind: 'local' | 'carried' | 'vault' | 'hub' | 'none' = 'none';

      if (processedEligible) {
        if (primaryBlob) {
          try {
            const converted = await sourceToRtdbJpeg(
              primaryBlob,
              `kompresi hasil scan struk ${rec.name || storageRecId}`
            );
            primaryDataUrl = converted.dataUrl;
            primarySizeBytes = converted.sizeBytes;
            primaryFingerprint = `${primaryBlob.size}:${primaryBlob.type || 'unknown'}:${converted.sizeBytes}`;
            primarySourceKind = 'local';
          } catch (convErr) {
            if (vaultEntries.primary) {
              primaryDataUrl = vaultEntries.primary.dataUrl;
              primarySizeBytes = vaultEntries.primary.sizeBytes;
              primaryFingerprint = `vault:${vaultEntries.primary.sizeBytes}`;
              primarySourceKind = 'vault';
            } else {
              throw convErr;
            }
          }
        } else if (carriedOver && carriedOver.dataUrl.startsWith('data:image/jpeg;base64,')) {
          primaryDataUrl = carriedOver.dataUrl;
          primarySizeBytes = carriedOver.sizeBytes;
          primaryFingerprint = `carried:${carriedOver.sizeBytes}`;
          primarySourceKind = 'carried';
        } else if (vaultEntries.primary) {
          primaryDataUrl = vaultEntries.primary.dataUrl;
          primarySizeBytes = vaultEntries.primary.sizeBytes;
          primaryFingerprint = `vault:${vaultEntries.primary.sizeBytes}`;
          primarySourceKind = 'vault';
        }
      }

      // Resolve ORIGINAL (_orig) payload ONLY for Owner's internal vault (owner_receipts), NEVER for hub_receipts
      let origDataUrl = '';
      let origFingerprint = '';
      let origSourceKind: 'local' | 'vault' | 'none' = 'none';

      if (isValidOrigKey) {
        if (originalBlob && originalBlob.size > 0) {
          try {
            const origConverted = await sourceToRtdbJpeg(
              originalBlob,
              `kompresi foto struk asli ${rec.name || storageRecId}`
            );
            origDataUrl = origConverted.dataUrl;
            origFingerprint = `${originalBlob.size}:${originalBlob.type || 'unknown'}:${origConverted.sizeBytes}`;
            origSourceKind = 'local';
          } catch {
            if (vaultEntries.orig) {
              origDataUrl = vaultEntries.orig.dataUrl;
              origFingerprint = `vault_orig:${vaultEntries.orig.sizeBytes}`;
              origSourceKind = 'vault';
            }
          }
        } else if (vaultEntries.orig) {
          origDataUrl = vaultEntries.orig.dataUrl;
          origFingerprint = `vault_orig:${vaultEntries.orig.sizeBytes}`;
          origSourceKind = 'vault';
        }
      }

      // Legacy check: look up ONLY processed primary path on existing hub_receipts (never origPath)
      let existingHubPrimaryData: { dataUrl: string; sizeBytes: number } | null = null;
      if (processedEligible && !primaryDataUrl) {
        existingHubPrimaryData = await readHubNode(
          primaryPath,
          `periksa hasil scan struk ${rec.name || storageRecId}`
        );
        if (existingHubPrimaryData) {
          primaryDataUrl = existingHubPrimaryData.dataUrl;
          primarySizeBytes = existingHubPrimaryData.sizeBytes;
          primaryFingerprint = `hub:${existingHubPrimaryData.sizeBytes}`;
          primarySourceKind = 'hub';
        }
      }

      const hubPrimaryCacheKey = `${ownerUid}:${shareToken}:${storageRecId}:primary`;
      const ownerPrimaryFpKey = `owner:${ownerUid}:${sessionKey}:${storageRecId}:primary`;
      const ownerOrigFpKey = `owner:${ownerUid}:${sessionKey}:${origKey}`;

      const tasks: Promise<void>[] = [];

      // Always scrub any legacy _orig copy from public hub_receipts (original pre-scan must stay internal only)
      if (isValidOrigKey && idToken && rtdbBase && typeof fetch === 'function') {
        tasks.push(
          rtdbRestDeletePath({
            rtdbBaseUrl: rtdbBase,
            path: origPath,
            idToken,
            timeoutMs: 5000,
            stageLabel: 'membersihkan foto asli dari Payment Hub',
          })
        );
      }

      if (!processedEligible || !primaryDataUrl) {
        // Ensure no unprocessed/original image stays in hub_receipts
        if (idToken && rtdbBase && typeof fetch === 'function') {
          tasks.push(
            rtdbRestDeletePath({
              rtdbBaseUrl: rtdbBase,
              path: primaryPath,
              idToken,
              timeoutMs: 5000,
              stageLabel: 'membersihkan pratinjau non-scan dari Payment Hub',
            })
          );
        }
      } else {
        // A) Write processed primary scan to hub_receipts
        const shouldWriteHubPrimary =
          forceHubWrite ||
          (primarySourceKind === 'hub'
            ? !existingHubPrimaryData
            : hubReceiptVerifiedCache.get(hubPrimaryCacheKey) !== primaryFingerprint);

        if (shouldWriteHubPrimary) {
          tasks.push(
            writeRtdbJsonFast({
              path: primaryPath,
              payload: {
                receiptId: storageRecId,
                dataUrl: primaryDataUrl,
                mimeType: 'image/jpeg',
                sizeBytes: primarySizeBytes,
                updatedAt: now,
              },
              idToken,
              timeoutMs: 10000,
              stageLabel: `mengunggah hasil scan struk ${rec.name || storageRecId}`,
            }).then(() => {
              wroteHubCount += 1;
              setBoundedCache(hubReceiptVerifiedCache, hubPrimaryCacheKey, primaryFingerprint, 120);
              setBoundedCache(
                uploadedReceiptFingerprintCache,
                hubPrimaryCacheKey,
                primaryFingerprint,
                120
              );
              setBoundedCache(
                receiptImageCache,
                `${ownerUid}:${shareToken}:${storageRecId}:primary:${now}`,
                primaryDataUrl
              );
            })
          );
        }

        // B1) Backfill owner_receipts processed primary if missing in cloud vault
        if (
          !ownerVaultResult.permissionDenied &&
          !vaultEntries.primary &&
          uploadedReceiptFingerprintCache.get(ownerPrimaryFpKey) !== primaryFingerprint
        ) {
          tasks.push(
            writeRtdbJsonFast({
              path: `owner_receipts/${ownerUid}/${sessionKey}/${storageRecId}`,
              payload: buildOwnerReceiptPayload({
                receiptId: storageRecId,
                sessionId: sessionKey,
                ownerUid,
                sourceReceiptId: rec.id,
                isOriginal: false,
                dataUrl: primaryDataUrl,
                updatedAt: now,
              }),
              idToken,
              timeoutMs: 9000,
              stageLabel: `menyinkronkan hasil scan struk ${rec.name || storageRecId} ke cloud`,
            })
              .then(() => {
                setBoundedCache(
                  uploadedReceiptFingerprintCache,
                  ownerPrimaryFpKey,
                  primaryFingerprint,
                  120
                );
              })
              .catch((err) => {
                console.warn('[PaymentHub] Backfill owner_receipts primary notice:', err?.message || err);
              })
          );
        }
      }

      // B2) Preserve original photo exclusively in Owner's internal owner_receipts vault (for rescan/inspection)
      const hasDistinctOrig = Boolean(
        origDataUrl && (!primaryDataUrl || origDataUrl !== primaryDataUrl) && isValidOrigKey
      );
      if (
        hasDistinctOrig &&
        !ownerVaultResult.permissionDenied &&
        !vaultEntries.orig &&
        uploadedReceiptFingerprintCache.get(ownerOrigFpKey) !== origFingerprint
      ) {
        tasks.push(
          writeRtdbJsonFast({
            path: `owner_receipts/${ownerUid}/${sessionKey}/${origKey}`,
            payload: buildOwnerReceiptPayload({
              receiptId: origKey,
              sessionId: sessionKey,
              ownerUid,
              sourceReceiptId: rec.id,
              isOriginal: true,
              dataUrl: origDataUrl,
              updatedAt: now,
            }),
            idToken,
            timeoutMs: 9000,
            stageLabel: `menyinkronkan cadangan foto struk internal ${rec.name || storageRecId}`,
          })
            .then(() => {
              setBoundedCache(
                uploadedReceiptFingerprintCache,
                ownerOrigFpKey,
                origFingerprint,
                120
              );
            })
            .catch((err) => {
              console.warn('[PaymentHub] Backfill owner_receipts orig notice:', err?.message || err);
            })
        );
      }

      await Promise.all(tasks);

      if (!processedEligible || !primaryDataUrl) {
        setRecImagePresence(false);
        return;
      }

      // Keep local IndexedDB hydrated when retrieved from cloud
      if (primarySourceKind === 'vault' || primarySourceKind === 'hub' || origSourceKind === 'vault') {
        await ReceiptImageStore.cacheReceiptDataUrlPair(
          rec.id,
          primaryDataUrl,
          hasDistinctOrig ? origDataUrl : null
        ).catch(() => {});
      }

      setRecImagePresence(true);
    } catch (err: any) {
      setRecImagePresence(false);
      warnings.push(
        formatPaymentHubError(err, `Foto struk "${rec.name || rec.merchantName || rec.id}"`)
      );
    }
  });

  await Promise.all([writeRegistryTask, uploadReceiptsTask]);
  const missingMediaReceipts = detectMissingMediaReceipts(
    receipts.filter((r) => isReceiptProcessedScanEligible(r)),
    imageMap
  );
  return { imageMap, warnings, missingMediaReceipts, wroteHubCount };
}

const utf8Encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

function utf8ByteLength(ch: string): number {
  if (utf8Encoder) return utf8Encoder.encode(ch).length;
  const code = ch.codePointAt(0) || 0;
  if (code <= 0x7f) return 1;
  if (code <= 0x7ff) return 2;
  if (code <= 0xffff) return 3;
  return 4;
}

function boundUtf8(input: string, maxLen: number): string {
  if (!input || maxLen <= 0) return '';
  let result = '';
  let bytes = 0;
  for (const ch of input) {
    const nextBytes = bytes + utf8ByteLength(ch);
    if (nextBytes > maxLen) break;
    result += ch;
    bytes = nextBytes;
  }
  return result;
}

function nonEmptyBounded(val: unknown, fallback: string, maxLen: number): string {
  const s =
    typeof val === 'string'
      ? val.trim()
      : typeof val === 'number' && Number.isFinite(val)
        ? String(val)
        : '';
  return boundUtf8(s || fallback, maxLen);
}

function boundedStr(val: unknown, fallback: string, maxLen: number): string {
  const s =
    typeof val === 'string'
      ? val.trim()
      : typeof val === 'number' && Number.isFinite(val)
        ? String(val)
        : '';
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

function utf8ByteCount(input: string): number {
  let total = 0;
  for (const ch of input) {
    total += utf8ByteLength(ch);
  }
  return total;
}

function isOptStr(val: unknown, maxLen: number): boolean {
  return val === undefined || val === null || (typeof val === 'string' && utf8ByteCount(val) <= maxLen);
}

function isOptNum(val: unknown): boolean {
  return val === undefined || val === null || (typeof val === 'number' && Number.isFinite(val));
}

function isOptNonNegNum(val: unknown): boolean {
  return (
    val === undefined ||
    val === null ||
    (typeof val === 'number' && Number.isFinite(val) && val >= 0)
  );
}

function isSafeDocIdSegment(val: unknown, maxLen: number): boolean {
  return typeof val === 'string' && utf8ByteCount(val) >= 1 && utf8ByteCount(val) <= maxLen && !val.includes('/');
}

export interface PaymentHubRuleFailure {
  target: 'auth' | 'hubSummary' | `memberDetails[${number}]`;
  validator: string;
  path: string;
  index?: number;
  reason: string;
}

export interface PaymentHubRuleDiagnosticReport {
  ok: boolean;
  failedValidators: PaymentHubRuleFailure[];
  checkedCounts: {
    hubKeys: number;
    membersSummary: number;
    receiptsMeta: number;
    bankAccounts: number;
    eWallets: number;
    memberDetails: number;
  };
  summary: string;
}

function inspectKeySetDiff(
  obj: unknown,
  required: string[],
  allowed: string[]
): { isMap: boolean; missing: string[]; extra: string[] } {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { isMap: false, missing: required, extra: [] };
  }
  const keys = Object.keys(obj as Record<string, unknown>);
  const missing = required.filter((k) => !keys.includes(k));
  const extra = keys.filter((k) => !allowed.includes(k));
  return { isMap: true, missing, extra };
}

export function diagnosePaymentHubCreateRules(
  hubSummary: PublicPaymentHubSummary,
  memberDetails: PublicMemberPaymentDetail[],
  authContext?: { uid?: string | null; provider?: string | null; tokenUid?: string | null }
): PaymentHubRuleDiagnosticReport {
  const failures: PaymentHubRuleFailure[] = [];
  const push = (failure: PaymentHubRuleFailure) => {
    failures.push(failure);
  };

  if (authContext) {
    if (!authContext.uid) {
      push({
        target: 'auth',
        validator: 'isAuthenticated',
        path: 'request.auth.uid',
        reason: 'request.auth kosong (belum login)',
      });
    }
    if (authContext.provider === 'anonymous') {
      push({
        target: 'auth',
        validator: 'isNonAnonymousUser',
        path: 'request.auth.token.firebase.sign_in_provider',
        reason: 'provider bernilai anonymous',
      });
    }
    if (authContext.tokenUid && authContext.uid && authContext.tokenUid !== authContext.uid) {
      push({
        target: 'auth',
        validator: 'tokenSubMatchesUid',
        path: 'request.auth.uid',
        reason: `sub token tidak sama dengan user.uid`,
      });
    }
    if (authContext.uid && hubSummary?.ownerUid !== authContext.uid) {
      push({
        target: 'auth',
        validator: 'allow create (ownerUid == request.auth.uid)',
        path: 'hubSummary.ownerUid',
        reason: `ownerUid (${String(hubSummary?.ownerUid)}) != auth.uid (${authContext.uid})`,
      });
    }
  }

  const hubReq = [
    'shareToken', 'sessionId', 'ownerUid', 'sessionName', 'date', 'currency',
    'grandTotal', 'isActive', 'membersSummary', 'receiptsMeta',
    'bankAccounts', 'eWallets', 'hasQris', 'createdAt', 'updatedAt',
  ];
  const hubAllowed = [
    ...hubReq,
    'location',
    'payerMemberId',
    'payerName',
    'qrisMerchantName',
    'qrisOptions',
    'preGlobalGrandTotal',
    'itemDiscountTotal',
    'receiptDiscountTotal',
    'globalDiscount',
    'totalDiscount',
  ];
  const hubKeyDiff = inspectKeySetDiff(hubSummary, hubReq, hubAllowed);
  if (!hubKeyDiff.isMap) {
    push({
      target: 'hubSummary',
      validator: 'isValidPaymentHub(data is map)',
      path: 'hubSummary',
      reason: 'hubSummary bukan object map',
    });
  } else {
    if (hubKeyDiff.missing.length > 0) {
      push({
        target: 'hubSummary',
        validator: 'isValidPaymentHub.keys().hasAll',
        path: 'hubSummary',
        reason: `key wajib hilang: ${hubKeyDiff.missing.join(',')}`,
      });
    }
    if (hubKeyDiff.extra.length > 0) {
      push({
        target: 'hubSummary',
        validator: 'isValidPaymentHub.keys().hasOnly',
        path: 'hubSummary',
        reason: `key tambahan terlarang: ${hubKeyDiff.extra.join(',')}`,
      });
    }
  }

  if (!/^[A-Za-z0-9_-]{32,64}$/.test(hubSummary?.shareToken || '')) {
    push({
      target: 'hubSummary',
      validator: 'isValidShareToken',
      path: 'hubSummary.shareToken',
      reason: 'shareToken tidak sesuai pola ^[A-Za-z0-9_-]{32,64}$',
    });
  }
  if (!isSafeDocIdSegment(hubSummary?.sessionId, 100)) {
    push({
      target: 'hubSummary',
      validator: 'isValidPaymentHub.sessionId',
      path: 'hubSummary.sessionId',
      reason: `sessionId tidak valid (${typeof hubSummary?.sessionId})`,
    });
  }
  if (
    !hubSummary?.ownerUid ||
    typeof hubSummary.ownerUid !== 'string' ||
    utf8ByteCount(hubSummary.ownerUid) < 1 ||
    utf8ByteCount(hubSummary.ownerUid) > 128
  ) {
    push({
      target: 'hubSummary',
      validator: 'isValidPaymentHub.ownerUid',
      path: 'hubSummary.ownerUid',
      reason: 'ownerUid kosong, bukan string, atau > 128 byte',
    });
  }
  if (typeof hubSummary?.sessionName !== 'string' || utf8ByteCount(hubSummary.sessionName) > 200) {
    push({
      target: 'hubSummary',
      validator: 'isValidPaymentHub.sessionName',
      path: 'hubSummary.sessionName',
      reason: `sessionName tidak valid (${typeof hubSummary?.sessionName})`,
    });
  }
  if (!isOptStr(hubSummary?.location, 200)) {
    push({
      target: 'hubSummary',
      validator: 'isValidPaymentHub.location',
      path: 'hubSummary.location',
      reason: `location bukan string atau > 200 byte (${typeof hubSummary?.location})`,
    });
  }
  if (typeof hubSummary?.date !== 'string' || utf8ByteCount(hubSummary.date) > 40) {
    push({
      target: 'hubSummary',
      validator: 'isValidPaymentHub.date',
      path: 'hubSummary.date',
      reason: `date bukan string atau > 40 byte (${typeof hubSummary?.date})`,
    });
  }
  if (
    !hubSummary?.currency ||
    typeof hubSummary.currency !== 'string' ||
    utf8ByteCount(hubSummary.currency) < 1 ||
    utf8ByteCount(hubSummary.currency) > 12
  ) {
    push({
      target: 'hubSummary',
      validator: 'isValidPaymentHub.currency',
      path: 'hubSummary.currency',
      reason: 'currency kosong, bukan string, atau > 12 byte',
    });
  }
  if (typeof hubSummary?.grandTotal !== 'number' || !Number.isFinite(hubSummary.grandTotal) || hubSummary.grandTotal < 0) {
    push({
      target: 'hubSummary',
      validator: 'isValidPaymentHub.grandTotal',
      path: 'hubSummary.grandTotal',
      reason: `grandTotal harus number >= 0 (diterima ${String(hubSummary?.grandTotal)})`,
    });
  }
  if (!isOptNonNegNum(hubSummary?.preGlobalGrandTotal)) {
    push({
      target: 'hubSummary',
      validator: 'isValidPaymentHub.preGlobalGrandTotal',
      path: 'hubSummary.preGlobalGrandTotal',
      reason: `preGlobalGrandTotal harus number >= 0 (${String(hubSummary?.preGlobalGrandTotal)})`,
    });
  }
  if (!isOptNonNegNum(hubSummary?.itemDiscountTotal)) {
    push({
      target: 'hubSummary',
      validator: 'isValidPaymentHub.itemDiscountTotal',
      path: 'hubSummary.itemDiscountTotal',
      reason: `itemDiscountTotal harus number >= 0 (${String(hubSummary?.itemDiscountTotal)})`,
    });
  }
  if (!isOptNonNegNum(hubSummary?.receiptDiscountTotal)) {
    push({
      target: 'hubSummary',
      validator: 'isValidPaymentHub.receiptDiscountTotal',
      path: 'hubSummary.receiptDiscountTotal',
      reason: `receiptDiscountTotal harus number >= 0 (${String(hubSummary?.receiptDiscountTotal)})`,
    });
  }
  if (!isOptNonNegNum(hubSummary?.globalDiscount)) {
    push({
      target: 'hubSummary',
      validator: 'isValidPaymentHub.globalDiscount',
      path: 'hubSummary.globalDiscount',
      reason: `globalDiscount harus number >= 0 (${String(hubSummary?.globalDiscount)})`,
    });
  }
  if (!isOptNonNegNum(hubSummary?.totalDiscount)) {
    push({
      target: 'hubSummary',
      validator: 'isValidPaymentHub.totalDiscount',
      path: 'hubSummary.totalDiscount',
      reason: `totalDiscount harus number >= 0 (${String(hubSummary?.totalDiscount)})`,
    });
  }
  if (typeof hubSummary?.isActive !== 'boolean') {
    push({
      target: 'hubSummary',
      validator: 'isValidPaymentHub.isActive',
      path: 'hubSummary.isActive',
      reason: `isActive bukan boolean (${typeof hubSummary?.isActive})`,
    });
  }
  if (!isOptStr(hubSummary?.payerMemberId, 80)) {
    push({
      target: 'hubSummary',
      validator: 'isValidPaymentHub.payerMemberId',
      path: 'hubSummary.payerMemberId',
      reason: 'payerMemberId bukan string <= 80 byte',
    });
  }
  if (!isOptStr(hubSummary?.payerName, 100)) {
    push({
      target: 'hubSummary',
      validator: 'isValidPaymentHub.payerName',
      path: 'hubSummary.payerName',
      reason: 'payerName bukan string <= 100 byte',
    });
  }
  if (typeof hubSummary?.hasQris !== 'boolean') {
    push({
      target: 'hubSummary',
      validator: 'isValidPaymentHub.hasQris',
      path: 'hubSummary.hasQris',
      reason: `hasQris bukan boolean (${typeof hubSummary?.hasQris})`,
    });
  }
  if (!isOptStr(hubSummary?.qrisMerchantName, 120)) {
    push({
      target: 'hubSummary',
      validator: 'isValidPaymentHub.qrisMerchantName',
      path: 'hubSummary.qrisMerchantName',
      reason: 'qrisMerchantName bukan string <= 120 byte',
    });
  }
  if (typeof hubSummary?.createdAt !== 'number' || !Number.isFinite(hubSummary.createdAt)) {
    push({
      target: 'hubSummary',
      validator: 'isValidPaymentHub.createdAt',
      path: 'hubSummary.createdAt',
      reason: `createdAt bukan number valid (${String(hubSummary?.createdAt)})`,
    });
  }
  if (typeof hubSummary?.updatedAt !== 'number' || !Number.isFinite(hubSummary.updatedAt)) {
    push({
      target: 'hubSummary',
      validator: 'isValidPaymentHub.updatedAt',
      path: 'hubSummary.updatedAt',
      reason: `updatedAt bukan number valid (${String(hubSummary?.updatedAt)})`,
    });
  }

  // ALL elements of membersSummary (0..N-1)
  if (!Array.isArray(hubSummary?.membersSummary) || hubSummary.membersSummary.length > 20) {
    push({
      target: 'hubSummary',
      validator: 'isValidMembersSummaryList',
      path: 'hubSummary.membersSummary',
      reason: 'membersSummary bukan list atau > 20 anggota',
    });
  } else {
    const memberReq = ['memberId', 'name', 'color', 'finalTotal', 'paymentStatus', 'isPayer'];
    for (let i = 0; i < hubSummary.membersSummary.length; i++) {
      const m = hubSummary.membersSummary[i];
      const kd = inspectKeySetDiff(m, memberReq, memberReq);
      if (!kd.isMap) {
        push({
          target: 'hubSummary',
          validator: 'isValidMemberSummary',
          path: `membersSummary[${i}]`,
          index: i,
          reason: `elemen [${i}] bernilai ${m === null ? 'null' : typeof m}, bukan map`,
        });
        continue;
      }
      if (kd.missing.length > 0 || kd.extra.length > 0) {
        push({
          target: 'hubSummary',
          validator: 'isValidMemberSummary.keys',
          path: `membersSummary[${i}]`,
          index: i,
          reason: `missing=[${kd.missing.join(',')}] extra=[${kd.extra.join(',')}]`,
        });
      }
      if (!isSafeDocIdSegment(m.memberId, 80)) {
        push({
          target: 'hubSummary',
          validator: 'isValidMemberSummary.memberId',
          path: `membersSummary[${i}].memberId`,
          index: i,
          reason: `memberId tidak valid (${String(m.memberId)})`,
        });
      }
      if (!m.name || typeof m.name !== 'string' || utf8ByteCount(m.name) < 1 || utf8ByteCount(m.name) > 100) {
        push({
          target: 'hubSummary',
          validator: 'isValidMemberSummary.name',
          path: `membersSummary[${i}].name`,
          index: i,
          reason: `name kosong/bukan string/>100 byte`,
        });
      }
      if (!m.color || typeof m.color !== 'string' || utf8ByteCount(m.color) < 1 || utf8ByteCount(m.color) > 32) {
        push({
          target: 'hubSummary',
          validator: 'isValidMemberSummary.color',
          path: `membersSummary[${i}].color`,
          index: i,
          reason: `color kosong/bukan string/>32 byte`,
        });
      }
      if (typeof m.finalTotal !== 'number' || !Number.isFinite(m.finalTotal) || m.finalTotal < 0) {
        push({
          target: 'hubSummary',
          validator: 'isValidMemberSummary.finalTotal',
          path: `membersSummary[${i}].finalTotal`,
          index: i,
          reason: `finalTotal harus number >= 0 (${String(m.finalTotal)})`,
        });
      }
      if (!['unpaid', 'qr_generated', 'manually_paid'].includes(m.paymentStatus)) {
        push({
          target: 'hubSummary',
          validator: 'isValidMemberSummary.paymentStatus',
          path: `membersSummary[${i}].paymentStatus`,
          index: i,
          reason: `paymentStatus '${String(m.paymentStatus)}' di luar enum [unpaid, qr_generated, manually_paid]`,
        });
      }
      if (typeof m.isPayer !== 'boolean') {
        push({
          target: 'hubSummary',
          validator: 'isValidMemberSummary.isPayer',
          path: `membersSummary[${i}].isPayer`,
          index: i,
          reason: `isPayer bukan boolean (${typeof m.isPayer})`,
        });
      }
    }
  }

  // ALL elements of receiptsMeta (0..N-1)
  if (!Array.isArray(hubSummary?.receiptsMeta) || hubSummary.receiptsMeta.length > 15) {
    push({
      target: 'hubSummary',
      validator: 'isValidReceiptsMetaList',
      path: 'hubSummary.receiptsMeta',
      reason: 'receiptsMeta bukan list atau > 15 struk',
    });
  } else {
    const recReq = ['receiptId', 'name', 'merchantName', 'date', 'grandTotal', 'hasImage'];
    for (let i = 0; i < hubSummary.receiptsMeta.length; i++) {
      const r = hubSummary.receiptsMeta[i];
      const kd = inspectKeySetDiff(r, recReq, recReq);
      if (!kd.isMap) {
        push({
          target: 'hubSummary',
          validator: 'isValidReceiptMeta',
          path: `receiptsMeta[${i}]`,
          index: i,
          reason: `elemen [${i}] bernilai ${r === null ? 'null' : typeof r}, bukan map`,
        });
        continue;
      }
      if (kd.missing.length > 0 || kd.extra.length > 0) {
        push({
          target: 'hubSummary',
          validator: 'isValidReceiptMeta.keys',
          path: `receiptsMeta[${i}]`,
          index: i,
          reason: `missing=[${kd.missing.join(',')}] extra=[${kd.extra.join(',')}]`,
        });
      }
      if (!isSafeDocIdSegment(r.receiptId, 80)) {
        push({
          target: 'hubSummary',
          validator: 'isValidReceiptMeta.receiptId',
          path: `receiptsMeta[${i}].receiptId`,
          index: i,
          reason: `receiptId tidak valid (${String(r.receiptId)})`,
        });
      }
      if (typeof r.name !== 'string' || utf8ByteCount(r.name) > 160) {
        push({
          target: 'hubSummary',
          validator: 'isValidReceiptMeta.name',
          path: `receiptsMeta[${i}].name`,
          index: i,
          reason: `name bukan string atau > 160 byte`,
        });
      }
      if (typeof r.merchantName !== 'string' || utf8ByteCount(r.merchantName) > 160) {
        push({
          target: 'hubSummary',
          validator: 'isValidReceiptMeta.merchantName',
          path: `receiptsMeta[${i}].merchantName`,
          index: i,
          reason: `merchantName bukan string atau > 160 byte`,
        });
      }
      if (typeof r.date !== 'string' || utf8ByteCount(r.date) > 40) {
        push({
          target: 'hubSummary',
          validator: 'isValidReceiptMeta.date',
          path: `receiptsMeta[${i}].date`,
          index: i,
          reason: `date bukan string atau > 40 byte`,
        });
      }
      if (typeof r.grandTotal !== 'number' || !Number.isFinite(r.grandTotal) || r.grandTotal < 0) {
        push({
          target: 'hubSummary',
          validator: 'isValidReceiptMeta.grandTotal',
          path: `receiptsMeta[${i}].grandTotal`,
          index: i,
          reason: `grandTotal harus number >= 0 (${String(r.grandTotal)})`,
        });
      }
      if (typeof r.hasImage !== 'boolean') {
        push({
          target: 'hubSummary',
          validator: 'isValidReceiptMeta.hasImage',
          path: `receiptsMeta[${i}].hasImage`,
          index: i,
          reason: `hasImage bukan boolean (${typeof r.hasImage})`,
        });
      }
    }
  }

  // ALL elements of bankAccounts (0..N-1)
  if (!Array.isArray(hubSummary?.bankAccounts) || hubSummary.bankAccounts.length > 10) {
    push({
      target: 'hubSummary',
      validator: 'isValidBankAccountList',
      path: 'hubSummary.bankAccounts',
      reason: 'bankAccounts bukan list atau > 10 rekening',
    });
  } else {
    const bankReq = ['id', 'bankName', 'accountNumber', 'accountHolder'];
    const bankAllowed = [...bankReq, 'isDefault'];
    for (let i = 0; i < hubSummary.bankAccounts.length; i++) {
      const b = hubSummary.bankAccounts[i];
      const kd = inspectKeySetDiff(b, bankReq, bankAllowed);
      if (!kd.isMap) {
        push({
          target: 'hubSummary',
          validator: 'isValidBankAccount',
          path: `bankAccounts[${i}]`,
          index: i,
          reason: `elemen [${i}] bernilai ${b === null ? 'null' : typeof b}, bukan map`,
        });
        continue;
      }
      if (kd.missing.length > 0 || kd.extra.length > 0) {
        push({
          target: 'hubSummary',
          validator: 'isValidBankAccount.keys',
          path: `bankAccounts[${i}]`,
          index: i,
          reason: `missing=[${kd.missing.join(',')}] extra=[${kd.extra.join(',')}]`,
        });
      }
      if (!b.id || typeof b.id !== 'string' || utf8ByteCount(b.id) < 1 || utf8ByteCount(b.id) > 80) {
        push({
          target: 'hubSummary',
          validator: 'isValidBankAccount.id',
          path: `bankAccounts[${i}].id`,
          index: i,
          reason: 'id kosong, bukan string, atau > 80 byte',
        });
      }
      if (!b.bankName || typeof b.bankName !== 'string' || utf8ByteCount(b.bankName) < 1 || utf8ByteCount(b.bankName) > 80) {
        push({
          target: 'hubSummary',
          validator: 'isValidBankAccount.bankName',
          path: `bankAccounts[${i}].bankName`,
          index: i,
          reason: 'bankName kosong, bukan string, atau > 80 byte',
        });
      }
      if (!b.accountNumber || typeof b.accountNumber !== 'string' || utf8ByteCount(b.accountNumber) < 1 || utf8ByteCount(b.accountNumber) > 80) {
        push({
          target: 'hubSummary',
          validator: 'isValidBankAccount.accountNumber',
          path: `bankAccounts[${i}].accountNumber`,
          index: i,
          reason: 'accountNumber kosong, bukan string, atau > 80 byte',
        });
      }
      if (!b.accountHolder || typeof b.accountHolder !== 'string' || utf8ByteCount(b.accountHolder) < 1 || utf8ByteCount(b.accountHolder) > 120) {
        push({
          target: 'hubSummary',
          validator: 'isValidBankAccount.accountHolder',
          path: `bankAccounts[${i}].accountHolder`,
          index: i,
          reason: 'accountHolder kosong, bukan string, atau > 120 byte',
        });
      }
      if (b.isDefault !== undefined && b.isDefault !== null && typeof b.isDefault !== 'boolean') {
        push({
          target: 'hubSummary',
          validator: 'isValidBankAccount.isDefault',
          path: `bankAccounts[${i}].isDefault`,
          index: i,
          reason: `isDefault bukan boolean (${typeof b.isDefault})`,
        });
      }
    }
  }

  // ALL elements of eWallets (0..N-1)
  if (!Array.isArray(hubSummary?.eWallets) || hubSummary.eWallets.length > 10) {
    push({
      target: 'hubSummary',
      validator: 'isValidEWalletList',
      path: 'hubSummary.eWallets',
      reason: 'eWallets bukan list atau > 10 e-wallet',
    });
  } else {
    const walletReq = ['id', 'walletType', 'accountNumber', 'accountHolder'];
    const walletAllowed = [...walletReq, 'isDefault'];
    for (let i = 0; i < hubSummary.eWallets.length; i++) {
      const w = hubSummary.eWallets[i];
      const kd = inspectKeySetDiff(w, walletReq, walletAllowed);
      if (!kd.isMap) {
        push({
          target: 'hubSummary',
          validator: 'isValidEWallet',
          path: `eWallets[${i}]`,
          index: i,
          reason: `elemen [${i}] bernilai ${w === null ? 'null' : typeof w}, bukan map`,
        });
        continue;
      }
      if (kd.missing.length > 0 || kd.extra.length > 0) {
        push({
          target: 'hubSummary',
          validator: 'isValidEWallet.keys',
          path: `eWallets[${i}]`,
          index: i,
          reason: `missing=[${kd.missing.join(',')}] extra=[${kd.extra.join(',')}]`,
        });
      }
      if (!w.id || typeof w.id !== 'string' || utf8ByteCount(w.id) < 1 || utf8ByteCount(w.id) > 80) {
        push({
          target: 'hubSummary',
          validator: 'isValidEWallet.id',
          path: `eWallets[${i}].id`,
          index: i,
          reason: 'id kosong, bukan string, atau > 80 byte',
        });
      }
      if (!w.walletType || typeof w.walletType !== 'string' || utf8ByteCount(w.walletType) < 1 || utf8ByteCount(w.walletType) > 80) {
        push({
          target: 'hubSummary',
          validator: 'isValidEWallet.walletType',
          path: `eWallets[${i}].walletType`,
          index: i,
          reason: 'walletType kosong, bukan string, atau > 80 byte',
        });
      }
      if (!w.accountNumber || typeof w.accountNumber !== 'string' || utf8ByteCount(w.accountNumber) < 1 || utf8ByteCount(w.accountNumber) > 80) {
        push({
          target: 'hubSummary',
          validator: 'isValidEWallet.accountNumber',
          path: `eWallets[${i}].accountNumber`,
          index: i,
          reason: 'accountNumber kosong, bukan string, atau > 80 byte',
        });
      }
      if (!w.accountHolder || typeof w.accountHolder !== 'string' || utf8ByteCount(w.accountHolder) < 1 || utf8ByteCount(w.accountHolder) > 120) {
        push({
          target: 'hubSummary',
          validator: 'isValidEWallet.accountHolder',
          path: `eWallets[${i}].accountHolder`,
          index: i,
          reason: 'accountHolder kosong, bukan string, atau > 120 byte',
        });
      }
      if (w.isDefault !== undefined && w.isDefault !== null && typeof w.isDefault !== 'boolean') {
        push({
          target: 'hubSummary',
          validator: 'isValidEWallet.isDefault',
          path: `eWallets[${i}].isDefault`,
          index: i,
          reason: `isDefault bukan boolean (${typeof w.isDefault})`,
        });
      }
    }
  }

  // memberDetails checks (0..N-1)
  const detailReq = [
    'shareToken', 'sessionId', 'ownerUid', 'memberId', 'memberName',
    'color', 'isPayer', 'finalTotal', 'paymentStatus', 'receiptBreakdowns', 'updatedAt',
  ];
  const detailAllowed = [
    ...detailReq,
    'qrisPayload',
    'qrisOptions',
    'totalItemSubtotal',
    'totalTax',
    'totalService',
    'totalItemDiscount',
    'totalDiscount',
    'totalFees',
    'preGlobalTotal',
    'globalDiscountShare',
  ];
  const rbReq = [
    'receiptId', 'receiptName', 'merchantName', 'items',
    'itemSubtotal', 'taxShare', 'serviceShare', 'discountShare',
    'totalDiscount', 'feeShare', 'netTotal',
  ];
  const rbAllowed = [...rbReq, 'personalDiscount', 'itemDiscountTotal', 'chargeShares'];
  const biReq = ['itemId', 'itemName', 'quantity', 'unitPrice', 'portions', 'totalPortions', 'amount', 'isShared'];
  const biAllowed = [...biReq, 'memberQuantity', 'grossAmount', 'itemDiscountTotal', 'discountEntries'];

  for (let i = 0; i < (memberDetails || []).length; i++) {
    const d = memberDetails[i];
    const target: `memberDetails[${number}]` = `memberDetails[${i}]`;
    const dk = inspectKeySetDiff(d, detailReq, detailAllowed);
    if (!dk.isMap) {
      push({
        target,
        validator: 'isValidMemberDetail',
        path: target,
        index: i,
        reason: 'bukan object map',
      });
      continue;
    }
    if (dk.missing.length > 0 || dk.extra.length > 0) {
      push({
        target,
        validator: 'isValidMemberDetail.keys',
        path: target,
        index: i,
        reason: `missing=[${dk.missing.join(',')}] extra=[${dk.extra.join(',')}]`,
      });
    }
    if (d.shareToken !== hubSummary?.shareToken) {
      push({ target, validator: 'isValidMemberDetail.shareToken', path: `${target}.shareToken`, index: i, reason: 'shareToken mismatch' });
    }
    if (d.sessionId !== hubSummary?.sessionId) {
      push({ target, validator: 'isValidMemberDetail.sessionId', path: `${target}.sessionId`, index: i, reason: 'sessionId mismatch' });
    }
    if (d.ownerUid !== hubSummary?.ownerUid) {
      push({ target, validator: 'isValidMemberDetail.ownerUid', path: `${target}.ownerUid`, index: i, reason: 'ownerUid mismatch' });
    }
    if (!isSafeDocIdSegment(d.memberId, 80)) {
      push({ target, validator: 'isValidMemberDetail.memberId', path: `${target}.memberId`, index: i, reason: 'memberId tidak valid' });
    }
    if (!d.memberName || typeof d.memberName !== 'string' || utf8ByteCount(d.memberName) > 100) {
      push({ target, validator: 'isValidMemberDetail.memberName', path: `${target}.memberName`, index: i, reason: 'memberName tidak valid' });
    }
    if (!d.color || typeof d.color !== 'string' || utf8ByteCount(d.color) > 32) {
      push({ target, validator: 'isValidMemberDetail.color', path: `${target}.color`, index: i, reason: 'color tidak valid' });
    }
    if (typeof d.isPayer !== 'boolean') {
      push({ target, validator: 'isValidMemberDetail.isPayer', path: `${target}.isPayer`, index: i, reason: 'isPayer bukan boolean' });
    }
    if (typeof d.finalTotal !== 'number' || !Number.isFinite(d.finalTotal) || d.finalTotal < 0) {
      push({ target, validator: 'isValidMemberDetail.finalTotal', path: `${target}.finalTotal`, index: i, reason: 'finalTotal tidak valid' });
    }
    if (!['unpaid', 'qr_generated', 'manually_paid'].includes(d.paymentStatus)) {
      push({
        target,
        validator: 'isValidMemberDetail.paymentStatus',
        path: `${target}.paymentStatus`,
        index: i,
        reason: `paymentStatus '${String(d.paymentStatus)}' tidak valid`,
      });
    }
    if (!isOptStr(d.qrisPayload, 1024)) {
      push({ target, validator: 'isValidMemberDetail.qrisPayload', path: `${target}.qrisPayload`, index: i, reason: 'qrisPayload > 1024 byte' });
    }
    if (
      !isOptNum(d.totalItemSubtotal) ||
      !isOptNum(d.totalTax) ||
      !isOptNum(d.totalService) ||
      !isOptNonNegNum(d.totalItemDiscount) ||
      !isOptNum(d.totalDiscount) ||
      !isOptNum(d.totalFees) ||
      !isOptNonNegNum(d.preGlobalTotal) ||
      !isOptNonNegNum(d.globalDiscountShare)
    ) {
      push({ target, validator: 'isValidMemberDetail.totals', path: target, index: i, reason: 'field total bukan angka valid' });
    }
    if (typeof d.updatedAt !== 'number' || !Number.isFinite(d.updatedAt)) {
      push({ target, validator: 'isValidMemberDetail.updatedAt', path: `${target}.updatedAt`, index: i, reason: 'updatedAt bukan number' });
    }

    if (!Array.isArray(d.receiptBreakdowns) || d.receiptBreakdowns.length > 15) {
      push({ target, validator: 'isValidReceiptBreakdownsList', path: `${target}.receiptBreakdowns`, index: i, reason: 'receiptBreakdowns bukan list atau > 15' });
      continue;
    }
    for (let j = 0; j < d.receiptBreakdowns.length; j++) {
      const rb = d.receiptBreakdowns[j];
      const rbk = inspectKeySetDiff(rb, rbReq, rbAllowed);
      if (!rbk.isMap) {
        push({ target, validator: 'isValidReceiptBreakdown', path: `${target}.receiptBreakdowns[${j}]`, index: j, reason: 'bukan map' });
        continue;
      }
      if (rbk.missing.length > 0 || rbk.extra.length > 0) {
        push({
          target,
          validator: 'isValidReceiptBreakdown.keys',
          path: `${target}.receiptBreakdowns[${j}]`,
          index: j,
          reason: `missing=[${rbk.missing.join(',')}] extra=[${rbk.extra.join(',')}]`,
        });
      }
      if (!isSafeDocIdSegment(rb.receiptId, 80)) {
        push({ target, validator: 'isValidReceiptBreakdown.receiptId', path: `${target}.receiptBreakdowns[${j}].receiptId`, index: j, reason: 'receiptId tidak valid' });
      }
      if (typeof rb.receiptName !== 'string' || utf8ByteCount(rb.receiptName) > 160) {
        push({ target, validator: 'isValidReceiptBreakdown.receiptName', path: `${target}.receiptBreakdowns[${j}].receiptName`, index: j, reason: 'receiptName tidak valid' });
      }
      if (typeof rb.merchantName !== 'string' || utf8ByteCount(rb.merchantName) > 160) {
        push({ target, validator: 'isValidReceiptBreakdown.merchantName', path: `${target}.receiptBreakdowns[${j}].merchantName`, index: j, reason: 'merchantName tidak valid' });
      }
      if (
        typeof rb.itemSubtotal !== 'number' || !Number.isFinite(rb.itemSubtotal) || rb.itemSubtotal < 0 ||
        typeof rb.taxShare !== 'number' || !Number.isFinite(rb.taxShare) || rb.taxShare < 0 ||
        typeof rb.serviceShare !== 'number' || !Number.isFinite(rb.serviceShare) || rb.serviceShare < 0 ||
        typeof rb.discountShare !== 'number' || !Number.isFinite(rb.discountShare) || rb.discountShare < 0 ||
        !isOptNum(rb.personalDiscount) ||
        !isOptNonNegNum(rb.itemDiscountTotal) ||
        typeof rb.totalDiscount !== 'number' || !Number.isFinite(rb.totalDiscount) || rb.totalDiscount < 0 ||
        typeof rb.feeShare !== 'number' || !Number.isFinite(rb.feeShare) ||
        typeof rb.netTotal !== 'number' || !Number.isFinite(rb.netTotal) || rb.netTotal < 0
      ) {
        push({ target, validator: 'isValidReceiptBreakdown.numbers', path: `${target}.receiptBreakdowns[${j}]`, index: j, reason: 'angka breakdown tidak valid' });
      }
      if (rb.chargeShares !== undefined && rb.chargeShares !== null && (!Array.isArray(rb.chargeShares) || rb.chargeShares.length > 20)) {
        push({ target, validator: 'isValidReceiptBreakdown.chargeShares', path: `${target}.receiptBreakdowns[${j}].chargeShares`, index: j, reason: 'chargeShares > 20' });
      }
      if (!Array.isArray(rb.items) || rb.items.length > 20) {
        push({ target, validator: 'isValidBreakdownItemsList', path: `${target}.receiptBreakdowns[${j}].items`, index: j, reason: 'items > 20' });
        continue;
      }
      for (let k = 0; k < rb.items.length; k++) {
        const it = rb.items[k];
        const itk = inspectKeySetDiff(it, biReq, biAllowed);
        if (!itk.isMap) {
          push({ target, validator: 'isValidBreakdownItem', path: `${target}.receiptBreakdowns[${j}].items[${k}]`, index: k, reason: 'bukan map' });
          continue;
        }
        if (itk.missing.length > 0 || itk.extra.length > 0) {
          push({
            target,
            validator: 'isValidBreakdownItem.keys',
            path: `${target}.receiptBreakdowns[${j}].items[${k}]`,
            index: k,
            reason: `missing=[${itk.missing.join(',')}] extra=[${itk.extra.join(',')}]`,
          });
        }
        if (!isSafeDocIdSegment(it.itemId, 80)) {
          push({ target, validator: 'isValidBreakdownItem.itemId', path: `${target}.receiptBreakdowns[${j}].items[${k}].itemId`, index: k, reason: 'itemId tidak valid' });
        }
        if (!it.itemName || typeof it.itemName !== 'string' || utf8ByteCount(it.itemName) > 200) {
          push({ target, validator: 'isValidBreakdownItem.itemName', path: `${target}.receiptBreakdowns[${j}].items[${k}].itemName`, index: k, reason: 'itemName tidak valid' });
        }
        if (
          typeof it.quantity !== 'number' || !Number.isFinite(it.quantity) ||
          typeof it.unitPrice !== 'number' || !Number.isFinite(it.unitPrice) ||
          typeof it.portions !== 'number' || !Number.isFinite(it.portions) ||
          typeof it.totalPortions !== 'number' || !Number.isFinite(it.totalPortions) ||
          typeof it.amount !== 'number' || !Number.isFinite(it.amount) || it.amount < 0 ||
          typeof it.isShared !== 'boolean' ||
          !isOptNum(it.memberQuantity) ||
          !isOptNonNegNum(it.grossAmount) ||
          !isOptNonNegNum(it.itemDiscountTotal)
        ) {
          push({ target, validator: 'isValidBreakdownItem.types', path: `${target}.receiptBreakdowns[${j}].items[${k}]`, index: k, reason: 'tipe/nilai item tidak valid' });
        }
        if (it.discountEntries !== undefined && it.discountEntries !== null && (!Array.isArray(it.discountEntries) || it.discountEntries.length > 10)) {
          push({ target, validator: 'isValidBreakdownItem.discountEntries', path: `${target}.receiptBreakdowns[${j}].items[${k}].discountEntries`, index: k, reason: 'discountEntries bukan array atau > 10' });
        }
      }
    }
  }

  const summary =
    failures.length === 0
      ? 'pass'
      : failures
          .slice(0, 4)
          .map((f) => `${f.validator}@${f.path}:${f.reason}`)
          .join(' | ');

  return {
    ok: failures.length === 0,
    failedValidators: failures,
    checkedCounts: {
      hubKeys: hubSummary && typeof hubSummary === 'object' ? Object.keys(hubSummary).length : 0,
      membersSummary: Array.isArray(hubSummary?.membersSummary) ? hubSummary.membersSummary.length : 0,
      receiptsMeta: Array.isArray(hubSummary?.receiptsMeta) ? hubSummary.receiptsMeta.length : 0,
      bankAccounts: Array.isArray(hubSummary?.bankAccounts) ? hubSummary.bankAccounts.length : 0,
      eWallets: Array.isArray(hubSummary?.eWallets) ? hubSummary.eWallets.length : 0,
      memberDetails: Array.isArray(memberDetails) ? memberDetails.length : 0,
    },
    summary,
  };
}

export function validateHubPayloadsLocally(
  hubSummary: PublicPaymentHubSummary,
  memberDetails: PublicMemberPaymentDetail[]
): string[] {
  const report = diagnosePaymentHubCreateRules(hubSummary, memberDetails);
  return report.failedValidators.map((f) => `${f.validator} (${f.path}): ${f.reason}`);
}

export function buildSanitizedQrisCatalogEntries(
  accounts: Array<SavedQrisAccount | PayerQrisCatalogEntry>,
  legacyPayload?: string | null,
  legacyName?: string | null
): PayerQrisCatalogEntry[] {
  const seen = new Set<string>();
  const out: PayerQrisCatalogEntry[] = [];
  for (let i = 0; i < (accounts || []).length && out.length < 15; i++) {
    const raw = accounts[i];
    if (!raw || typeof raw.payload !== 'string' || !raw.payload.trim()) continue;
    const payload = raw.payload.trim().slice(0, 1024);
    const id = sanitizeDocId(raw.id, `qris_${i + 1}`, 80);
    if (seen.has(id)) continue;
    seen.add(id);
    const name = nonEmptyBounded(raw.name || raw.merchantName, `QRIS ${i + 1}`, 120);
    const merchantName = optionalNonEmptyStr(raw.merchantName, 120) || name;
    out.push({
      id,
      name,
      merchantName,
      payload,
      ...(typeof raw.isDefault === 'boolean' ? { isDefault: raw.isDefault } : {}),
    });
  }
  if (out.length === 0 && typeof legacyPayload === 'string' && legacyPayload.trim()) {
    const cleanPayload = legacyPayload.trim().slice(0, 1024);
    const cleanName = nonEmptyBounded(legacyName, 'QRIS Utama', 120);
    out.push({
      id: 'qris_default',
      name: cleanName,
      merchantName: cleanName,
      payload: cleanPayload,
      isDefault: true,
    });
  }
  return out;
}

export function buildAllOwnerAvailableQrisCatalog(params: {
  sessionActiveQris: PayerQrisCatalogEntry[];
  allOwnerQrisAccounts?: SavedQrisAccount[] | null;
  existingPayerQris?: PayerQrisCatalogEntry[] | null;
  maxCount?: number;
}): PayerQrisCatalogEntry[] {
  const maxCount = params.maxCount ?? 15;
  const out: PayerQrisCatalogEntry[] = [];
  const seenIds = new Set<string>();
  const seenPayloads = new Set<string>();

  const pushUnique = (entry: PayerQrisCatalogEntry | null | undefined) => {
    if (!entry || out.length >= maxCount) return;
    const cleanPayload = typeof entry.payload === 'string' ? entry.payload.trim().slice(0, 1024) : '';
    const cleanId = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (!cleanPayload || !cleanId) return;
    if (seenIds.has(cleanId) || seenPayloads.has(cleanPayload)) return;
    seenIds.add(cleanId);
    seenPayloads.add(cleanPayload);
    out.push({
      ...entry,
      id: cleanId,
      payload: cleanPayload,
    });
  };

  // 1. Keep session's active/default QRIS entries first
  for (const activeItem of params.sessionActiveQris || []) {
    pushUnique(activeItem);
  }

  // 2. Append all saved QRIS belonging to the Owner in NanSplit
  const ownerCatalog = buildSanitizedQrisCatalogEntries(params.allOwnerQrisAccounts || []);
  for (const ownerItem of ownerCatalog) {
    pushUnique(ownerItem);
  }

  // 3. Preserve any custom payer_* QRIS previously added on this Hub
  for (const pq of params.existingPayerQris || []) {
    if (pq?.id?.startsWith('payer_')) {
      pushUnique(pq);
    }
  }

  return out;
}

export function buildPublicQrisOptionsFromCatalog(
  entries: PayerQrisCatalogEntry[]
): PublicQrisOption[] {
  return entries.slice(0, 10).map((q) => ({
    id: q.id,
    name: q.name,
    ...(q.merchantName ? { merchantName: q.merchantName } : {}),
  }));
}

export function buildMemberQrisOptionsForAmount(
  activeEntries: PayerQrisCatalogEntry[],
  amount: number,
  isPayer: boolean
): PublicMemberQrisOption[] {
  if (isPayer || !Number.isFinite(amount) || amount <= 0) return [];
  const options: PublicMemberQrisOption[] = [];
  for (const entry of activeEntries.slice(0, 10)) {
    const res = generateMemberPaymentQris(entry.payload, amount);
    if (res.success && res.payload && res.payload.length <= 1024) {
      options.push({
        qrisId: entry.id,
        name: entry.name,
        ...(entry.merchantName ? { merchantName: entry.merchantName } : {}),
        payload: res.payload,
      });
    }
  }
  return options;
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

  const safeCalcMembers = (calc.members || [])
    .filter((m): m is NonNullable<typeof m> => Boolean(m && typeof m === 'object'))
    .slice(0, 20);
  const safeReceipts = (session.receipts || [])
    .filter((r): r is NonNullable<typeof r> => Boolean(r && typeof r === 'object'))
    .slice(0, 15);
  const safeBankAccounts = (methods.bankAccounts || [])
    .filter((b): b is NonNullable<typeof b> => Boolean(b && typeof b === 'object'))
    .slice(0, 10);
  const safeEWallets = (methods.eWallets || [])
    .filter((w): w is NonNullable<typeof w> => Boolean(w && typeof w === 'object'))
    .slice(0, 10);

  // Deduplicate sanitized member IDs so batch/commit never writes two docs at the same path
  const usedSafeMemberIds = new Map<string, number>();
  const resolvedMemberIds = safeCalcMembers.map((m, idx) => {
    const baseId = sanitizeDocId(m.memberId, `mem_${idx + 1}`, 74);
    const seen = usedSafeMemberIds.get(baseId) || 0;
    usedSafeMemberIds.set(baseId, seen + 1);
    return seen === 0 ? baseId : boundUtf8(`${baseId}_${seen + 1}`, 80);
  });

  const membersSummary: PublicHubMemberSummary[] = safeCalcMembers.map((m, idx) => ({
    memberId: resolvedMemberIds[idx],
    name: nonEmptyBounded(m.memberName, 'Anggota', 100),
    color: nonEmptyBounded(m.color, '#4F46E5', 32),
    finalTotal: finiteRoundedNonNeg(m.finalTotal),
    paymentStatus: normalizePaymentStatus(m.paymentStatus),
    isPayer: Boolean(m.isPayer),
  }));

  // Strict allowlist: NO storagePath, NO imageUrl, NO URLs on receiptsMeta
  const receiptsMeta: PublicHubReceiptMeta[] = safeReceipts.map((r, idx) => {
    const storageRecId = getHubReceiptStorageId(r.id, idx);
    const hasImg = Boolean(
      receiptImageAvailability.get(r.id) ||
        receiptImageAvailability.get(storageRecId)
    );
    return {
      receiptId: storageRecId,
      name: boundedStr(r.name || r.merchantName, 'Struk', 160),
      merchantName: boundedStr(r.merchantName || r.name, 'Merchant', 160),
      date: boundedStr(r.date || session.date, new Date(now).toISOString().slice(0, 10), 40),
      grandTotal: finiteRoundedNonNeg(r.grandTotal || 0),
      hasImage: hasImg,
    };
  });

  const bankAccounts = safeBankAccounts.map((b, idx) => ({
    id: sanitizeDocId(b.id, `bank_${idx + 1}`, 80),
    bankName: nonEmptyBounded(b.bankName, 'Bank', 80),
    accountNumber: nonEmptyBounded(b.accountNumber, '-', 80),
    accountHolder: nonEmptyBounded(b.accountHolder, 'Pemilik', 120),
    ...(typeof b.isDefault === 'boolean' ? { isDefault: b.isDefault } : {}),
  }));

  const eWallets = safeEWallets.map((w, idx) => ({
    id: sanitizeDocId(w.id, `wallet_${idx + 1}`, 80),
    walletType: nonEmptyBounded(w.walletType, 'E-Wallet', 80),
    accountNumber: nonEmptyBounded(w.accountNumber, '-', 80),
    accountHolder: nonEmptyBounded(w.accountHolder, 'Pemilik', 120),
    ...(typeof w.isDefault === 'boolean' ? { isDefault: w.isDefault } : {}),
  }));

  const activeQrisEntries = methods.includeQris
    ? buildSanitizedQrisCatalogEntries(
        methods.activeQrisAccounts || [],
        methods.qrisPayload,
        methods.qrisName || session.merchantQrisName
      )
    : [];
  const qrisOptions = buildPublicQrisOptionsFromCatalog(activeQrisEntries);
  const hasQris = Boolean(methods.includeQris && activeQrisEntries.length > 0);
  const safeLocation = optionalNonEmptyStr(session.location, 200);
  const safePayerMemberId = session.payerMemberId
    ? (() => {
        const payerIdx = safeCalcMembers.findIndex((m) => m.memberId === session.payerMemberId);
        if (payerIdx >= 0) return resolvedMemberIds[payerIdx];
        return sanitizeDocId(session.payerMemberId, '', 80) || undefined;
      })()
    : undefined;
  const safePayerName = optionalNonEmptyStr(payerMember?.name, 100);
  const safeQrisMerchantName = hasQris
    ? boundedStr(
        activeQrisEntries[0]?.merchantName ||
          activeQrisEntries[0]?.name ||
          methods.qrisName ||
          session.merchantQrisName,
        'QRIS',
        120
      )
    : undefined;

  const hubSummary: PublicPaymentHubSummary = {
    shareToken,
    sessionId: sanitizeDocId(session.id, `sess_${now}`, 100),
    ownerUid: nonEmptyBounded(ownerUid, ownerUid, 128),
    sessionName: boundedStr(session.name, 'Split Bill', 200),
    ...(safeLocation ? { location: safeLocation } : {}),
    date: boundedStr(session.date, new Date(now).toISOString().slice(0, 10), 40),
    currency: nonEmptyBounded(session.currency, 'IDR', 12),
    preGlobalGrandTotal: finiteRoundedNonNeg(calc.preGlobalGrandTotal),
    ...(calc.itemDiscountTotal && calc.itemDiscountTotal > 0
      ? { itemDiscountTotal: finiteRoundedNonNeg(calc.itemDiscountTotal) }
      : {}),
    receiptDiscountTotal: finiteRoundedNonNeg(calc.receiptDiscountTotal),
    globalDiscount: finiteRoundedNonNeg(calc.globalDiscount),
    totalDiscount: finiteRoundedNonNeg(calc.totalDiscount),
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
    ...(qrisOptions.length > 0 ? { qrisOptions } : {}),
    createdAt: finitePositiveInt(existingCreatedAt || session.paymentHub?.publishedAt, now),
    updatedAt: now,
  };

  const receiptIdBySourceId = new Map<string, string>();
  safeReceipts.forEach((r, idx) => {
    receiptIdBySourceId.set(r.id, getHubReceiptStorageId(r.id, idx));
  });

  const memberDetails: PublicMemberPaymentDetail[] = safeCalcMembers.map((m, idx) => {
    const safeBreakdowns = (m.receiptBreakdowns || []).slice(0, 15).map((b, rIdx) => {
      const safeReceiptId =
        receiptIdBySourceId.get(b.receiptId) || getHubReceiptStorageId(b.receiptId, rIdx);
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
        items: cappedItems.map((it, itIdx) => {
          const cleanDiscountEntries =
            Array.isArray(it.discountEntries) && it.discountEntries.length > 0
              ? it.discountEntries.slice(0, 10).map((de) => ({
                  name: nonEmptyBounded(de.name, 'Diskon Item', 120),
                  amount: finiteNonNeg(de.amount),
                  ...(de.percentage !== undefined && de.percentage !== null
                    ? { percentage: finiteNonNeg(de.percentage) }
                    : {}),
                  ...(typeof de.source === 'string' && de.source.trim()
                    ? { source: boundUtf8(de.source.trim(), 40) }
                    : {}),
                  ...(de.ocrStatus ? { ocrStatus: de.ocrStatus } : {}),
                }))
              : undefined;
          return {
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
            ...(cleanDiscountEntries
              ? {
                  grossAmount: finiteNonNeg(it.grossAmount ?? it.amount),
                  itemDiscountTotal: finiteNonNeg(
                    it.itemDiscountTotal ??
                      cleanDiscountEntries.reduce((sum, de) => sum + de.amount, 0)
                  ),
                  discountEntries: cleanDiscountEntries,
                }
              : {}),
          };
        }),
        itemSubtotal: finiteNonNeg(b.itemSubtotal),
        taxShare: finiteNonNeg(b.taxShare),
        serviceShare: finiteNonNeg(b.serviceShare),
        discountShare: finiteNonNeg(b.discountShare),
        ...(b.personalDiscount !== undefined && b.personalDiscount !== null
          ? { personalDiscount: finiteNonNeg(b.personalDiscount) }
          : {}),
        ...(b.itemDiscountTotal && b.itemDiscountTotal > 0
          ? { itemDiscountTotal: finiteNonNeg(b.itemDiscountTotal) }
          : {}),
        totalDiscount: finiteNonNeg(b.totalDiscount),
        feeShare: finiteNum(b.feeShare),
        ...(cleanChargeShares ? { chargeShares: cleanChargeShares } : {}),
        netTotal: finiteNonNeg(b.netTotal),
      };
    });

    const memberAmount = finiteRoundedNonNeg(m.finalTotal);
    const memberQrisOptions = hasQris
      ? buildMemberQrisOptionsForAmount(activeQrisEntries, memberAmount, Boolean(m.isPayer))
      : [];
    const safeQris =
      memberQrisOptions[0]?.payload ||
      (hasQris && typeof m.qrisPayload === 'string' && m.qrisPayload.length > 0 && m.qrisPayload.length <= 1024
        ? m.qrisPayload
        : undefined);

    return {
      shareToken,
      sessionId: hubSummary.sessionId,
      ownerUid: hubSummary.ownerUid,
      memberId: resolvedMemberIds[idx],
      memberName: nonEmptyBounded(m.memberName, 'Anggota', 100),
      color: nonEmptyBounded(m.color, '#4F46E5', 32),
      isPayer: Boolean(m.isPayer),
      preGlobalTotal: finiteRoundedNonNeg(m.preGlobalTotal),
      globalDiscountShare: finiteRoundedNonNeg(m.globalDiscountShare),
      finalTotal: memberAmount,
      paymentStatus: normalizePaymentStatus(m.paymentStatus),
      ...(safeQris ? { qrisPayload: safeQris } : {}),
      ...(memberQrisOptions.length > 0 ? { qrisOptions: memberQrisOptions } : {}),
      receiptBreakdowns: safeBreakdowns,
      totalItemSubtotal: finiteNonNeg(m.totalItemSubtotal),
      totalTax: finiteNonNeg(m.totalTax),
      totalService: finiteNonNeg(m.totalService),
      ...(m.totalItemDiscount && m.totalItemDiscount > 0
        ? { totalItemDiscount: finiteNonNeg(m.totalItemDiscount) }
        : {}),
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

async function getVisitorAuthHeaders(extra?: Record<string, string>): Promise<Record<string, string>> {
  const visitorUser = await FirebaseService.ensureAnonymousVisitorAuth();
  const token = await withTimeout(
    visitorUser.getIdToken(),
    10000,
    'verifikasi token pengunjung sementara'
  );
  if (!token) {
    throw new Error('Token sesi pengunjung tidak tersedia.');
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
  buildPayerHubUrl,
  generatePayerKey,
  reconcileHubUpdatesIntoSession,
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
      allowPartialReceiptSync?: boolean;
    }
  ): Promise<BillSession> {
    const existingPromise = inFlightPublishPromises.get(session.id);
    if (existingPromise) {
      return existingPromise;
    }

    const runPromise = (async (): Promise<BillSession> => {
      const user = FirebaseService.getCurrentUser();
      if (!user || user.isAnonymous) {
        throw new Error('Login dengan akun Google diperlukan untuk membuat atau memperbarui Payment Hub.');
      }
      if (!session.members || session.members.length === 0) {
        throw new Error('Tambahkan minimal 1 anggota terlebih dahulu sebelum mengaktifkan Payment Hub.');
      }

      options?.onStage?.('Memverifikasi sesi login Google...');
      let [idToken, appCheckToken] = await Promise.all([
        FirebaseService.getIdToken().catch((err) => {
          throw new Error(formatPaymentHubError(err, 'Verifikasi sesi Google'));
        }),
        getOptionalAppCheckToken().catch(() => null),
      ]);
      if (!idToken) {
        throw new Error('Token sesi Google tidak tersedia. Silakan login ulang dengan Google.');
      }

      // Publishing takes seconds: an edit made meanwhile, or one still waiting for upload, must survive it
      const storedSession = () => StorageService.getSessions().find((s) => s.id === session.id);
      const storedAtStart = storedSession()?.updatedAt;
      const unsentEdit = () => {
        const stored = storedSession();
        return stored && (stored.syncState === 'pending_sync' || stored.updatedAt !== storedAtStart)
          ? stored
          : undefined;
      };

      const existingConfig = session.paymentHub;
      const hasValidExistingToken = Boolean(
        existingConfig?.shareToken && /^[A-Za-z0-9_-]{32,64}$/.test(existingConfig.shareToken)
      );
      const isInitialCreate = !hasValidExistingToken;
      const rawToken = hasValidExistingToken
        ? (existingConfig!.shareToken as string)
        : getOrCreatePendingShareToken(session.id);
      let shareToken = /^[A-Za-z0-9_-]{32,64}$/.test(rawToken)
        ? rawToken
        : generateShareToken();
      const isActive = options?.isActive ?? existingConfig?.isActive ?? true;
      const now = Date.now();
      const expectedSanitizedSessionId = sanitizeDocId(session.id, `sess_${now}`, 100);
      const canUseRest = typeof fetch === 'function';

      const setPendingTokenForSession = (tok: string) => {
        pendingShareTokensMemory.set(session.id, tok);
        try {
          sessionStorage.setItem(`${PENDING_TOKEN_PREFIX}${session.id}`, tok);
        } catch {}
      };

      const inspectExistingHub = async (
        tokenToCheck: string
      ): Promise<{
        exists: boolean;
        data: Record<string, any> | null;
        staleMemberIds: string[];
        ownedByOther: boolean;
        getStatus: string;
      }> => {
        if (canUseRest) {
          try {
            const restDoc = await firestoreRestGetDoc({
              collectionId: PAYMENT_HUBS_COLLECTION,
              docId: tokenToCheck,
              idToken: idToken!,
              appCheckToken,
              timeoutMs: 8000,
              stageLabel: 'memeriksa Payment Hub di Firestore',
            });
            if (!restDoc) {
              return {
                exists: false,
                data: null,
                staleMemberIds: [],
                ownedByOther: false,
                getStatus: 'rest_404',
              };
            }
            const dataObj: Record<string, any> = {};
            for (const [k, v] of Object.entries(restDoc.fields || {})) {
              dataObj[k] = fromFirestoreRestValue(v);
            }
            if (dataObj.ownerUid && dataObj.ownerUid !== user.uid) {
              return {
                exists: true,
                data: dataObj,
                staleMemberIds: [],
                ownedByOther: true,
                getStatus: 'rest_found_other',
              };
            }
            const staleMemberIds = await firestoreRestListDocIds({
              parentSegments: [PAYMENT_HUBS_COLLECTION, tokenToCheck],
              collectionId: 'member_details',
              idToken: idToken!,
              appCheckToken,
              timeoutMs: 6000,
              stageLabel: 'memeriksa rincian anggota lama',
            }).catch(() => []);
            return {
              exists: true,
              data: dataObj,
              staleMemberIds,
              ownedByOther: false,
              getStatus: 'rest_found_owner',
            };
          } catch (restErr: any) {
            if (restErr?.code === 'permission-denied') {
              return {
                exists: true,
                data: null,
                staleMemberIds: [],
                ownedByOther: true,
                getStatus: 'rest_403_denied',
              };
            }
            if (restErr?.code === 'unauthenticated') {
              const refreshed = await FirebaseService.getIdToken(true).catch(() => null);
              if (refreshed) {
                idToken = refreshed;
              }
            }
            // Transient error: fall through to SDK below if needed
          }
        }

        const hubRef = doc(db, PAYMENT_HUBS_COLLECTION, tokenToCheck);
        try {
          const snap = await withTimeout(getDoc(hubRef), 10000, 'memeriksa Payment Hub di Firestore');
          if (!snap.exists()) {
            return {
              exists: false,
              data: null,
              staleMemberIds: [],
              ownedByOther: false,
              getStatus: 'sdk_404',
            };
          }
          const dataObj = snap.data() as Record<string, any>;
          if (dataObj.ownerUid && dataObj.ownerUid !== user.uid) {
            return {
              exists: true,
              data: dataObj,
              staleMemberIds: [],
              ownedByOther: true,
              getStatus: 'sdk_found_other',
            };
          }
          const existingDetailsSnap = await withTimeout(
            getDocs(collection(db, PAYMENT_HUBS_COLLECTION, tokenToCheck, 'member_details')),
            6000,
            'memeriksa rincian anggota lama'
          ).catch(() => null);
          const staleMemberIds = existingDetailsSnap ? existingDetailsSnap.docs.map((d) => d.id) : [];
          return {
            exists: true,
            data: dataObj,
            staleMemberIds,
            ownedByOther: false,
            getStatus: 'sdk_found_owner',
          };
        } catch (sdkErr: any) {
          if (sdkErr?.code === 'permission-denied') {
            return {
              exists: true,
              data: null,
              staleMemberIds: [],
              ownedByOther: true,
              getStatus: 'sdk_403_denied',
            };
          }
          throw sdkErr;
        }
      };

      const resolvedPayerKey =
        existingConfig?.payerKey && PAYER_KEY_REGEX.test(existingConfig.payerKey)
          ? existingConfig.payerKey
          : generatePayerKey();

      const sessionDraft: BillSession = {
        ...session,
        userId: user.uid,
        userEmail: user.email || session.userEmail,
        paymentHub: {
          shareToken,
          payerKey: resolvedPayerKey,
          isActive,
          ...(existingConfig?.isClosed ? { isClosed: true } : {}),
          ...(existingConfig?.isClosed && existingConfig.closedAt
            ? { closedAt: existingConfig.closedAt }
            : {}),
          publishedAt: existingConfig?.publishedAt || now,
          updatedAt: now,
          lastSyncedAt: now,
        },
        updatedAt: now,
      };

      const hasAnyReceiptMedia = (sessionDraft.receipts || []).some(
        (r) => Boolean(r.hasReceiptImage || r.imageUrl)
      );
      options?.onStage?.(
        hasAnyReceiptMedia
          ? 'Menyiapkan registri & mengunggah foto struk...'
          : 'Menyiapkan registri & memeriksa Payment Hub...'
      );

      // Run RTDB sync AND Firestore pre-check (even on initial create / retry!) concurrently
      const [rtdbResInitial, hubInspectInitial] = await Promise.all([
        syncHubRegistryAndReceiptsToRtdb(
          sessionDraft,
          user.uid,
          shareToken,
          isActive,
          options?.fallbackReceiptDataUrls,
          idToken
        ),
        inspectExistingHub(shareToken).catch((err: any) => {
          throw new Error(formatPaymentHubError(err, 'Memeriksa Payment Hub di Firestore'));
        }),
      ]);

      let { imageMap, warnings, missingMediaReceipts } = rtdbResInitial;
      let existingHubData = hubInspectInitial.data;
      let existingDetailIds = hubInspectInitial.staleMemberIds;
      let hubGetStatus = hubInspectInitial.getStatus;

      // Guard against collisions if a pending initial-create token already belongs to another user/session
      const matchesThisSession = Boolean(
        existingHubData &&
          (existingHubData.sessionId === expectedSanitizedSessionId ||
            existingHubData.sessionId === session.id)
      );
      if (hubInspectInitial.ownedByOther || (isInitialCreate && existingHubData && !matchesThisSession)) {
        if (!isInitialCreate) {
          throw new Error(
            'Akses Firebase ditolak (permission-denied): Anda bukan pemilik sah Payment Hub ini.'
          );
        }
        // Best-effort deactivate accidental RTDB node on the collided token, rotate to a fresh token
        await writeRtdbJsonFast({
          path: `hub_registry/${user.uid}/${shareToken}`,
          payload: buildDeletedRegistryPayload(session.id, now),
          idToken,
          timeoutMs: 5000,
          stageLabel: 'membersihkan registri sementara',
        }).catch(() => {});

        shareToken = generateShareToken();
        setPendingTokenForSession(shareToken);
        const reSync = await Promise.all([
          syncHubRegistryAndReceiptsToRtdb(
            {
              ...sessionDraft,
              paymentHub: { ...sessionDraft.paymentHub!, shareToken },
            },
            user.uid,
            shareToken,
            isActive,
            options?.fallbackReceiptDataUrls,
            idToken
          ),
          inspectExistingHub(shareToken),
        ]);
        imageMap = reSync[0].imageMap;
        warnings = reSync[0].warnings;
        missingMediaReceipts = reSync[0].missingMediaReceipts;
        existingHubData = reSync[1].data;
        existingDetailIds = reSync[1].staleMemberIds;
        hubGetStatus = `${hubGetStatus}->${reSync[1].getStatus}`;
      }

      if (warnings.length > 0) {
        options?.onWarning?.(warnings[0]);
      }

      if (isActive && !options?.allowPartialReceiptSync && missingMediaReceipts.length > 0) {
        if (isInitialCreate) {
          await writeRtdbJsonFast({
            path: `hub_registry/${user.uid}/${shareToken}`,
            payload: buildDeletedRegistryPayload(session.id, now),
            idToken,
            timeoutMs: 5000,
            stageLabel: 'menonaktifkan registri sementara',
          }).catch(() => {});
        }
        throw new Error(
          `Foto struk belum tersedia di cloud untuk: ${missingMediaReceipts.join(', ')}. ` +
            `Buka NanSplit di perangkat yang mengunggah foto tersebut dalam kondisi online agar foto tersinkron ke cloud, lalu aktifkan Payment Hub kembali.`
        );
      }

      const repairedReceiptsList = (sessionDraft.receipts || []).map((r, idx) => {
        const storageRecId = getHubReceiptStorageId(r.id, idx);
        const hasFoundImg = Boolean(imageMap.get(r.id) || imageMap.get(storageRecId));
        return hasFoundImg && !r.hasReceiptImage ? { ...r, hasReceiptImage: true } : r;
      });
      const hasRepairedReceiptFlags = repairedReceiptsList.some(
        (r, idx) => r.hasReceiptImage !== (sessionDraft.receipts || [])[idx]?.hasReceiptImage
      );

      const sessionWithHub: BillSession = {
        ...sessionDraft,
        ...(hasRepairedReceiptFlags ? { receipts: repairedReceiptsList } : {}),
        paymentHub: {
          ...sessionDraft.paymentHub!,
          shareToken,
        },
      };

      const preservedCreatedAt =
        typeof existingHubData?.createdAt === 'number' && Number.isFinite(existingHubData.createdAt)
          ? existingHubData.createdAt
          : undefined;

      const { hubSummary, memberDetails } = buildHubAndDetailPayloads(
        sessionWithHub,
        user.uid,
        shareToken,
        isActive,
        imageMap,
        preservedCreatedAt
      );

      const localValidationErrors = validateHubPayloadsLocally(hubSummary, memberDetails);
      if (localValidationErrors.length > 0) {
        throw new Error(
          `Validasi data Payment Hub lokal gagal sebelum mengirim ke Firestore: ${localValidationErrors.join('; ')}`
        );
      }

      options?.onStage?.(`Menyimpan Payment Hub (${memberDetails.length} anggota) ke Firestore...`);

      const commitViaRest = async (
        targetHub: PublicPaymentHubSummary,
        targetDetails: PublicMemberPaymentDetail[],
        staleIds: string[]
      ) => {
        const chunks = buildFirestoreCommitChunksForHub({
          hubSummary: targetHub,
          memberDetails: targetDetails,
          staleMemberDetailIds: staleIds,
          maxDetailOpsPerCommit: 6,
        });
        for (let i = 0; i < chunks.length; i++) {
          await firestoreRestCommitWrites({
            writes: chunks[i],
            idToken: idToken!,
            appCheckToken,
            timeoutMs: 12000,
            stageLabel:
              chunks.length > 1
                ? `menyimpan Payment Hub ke Firestore (${i + 1}/${chunks.length})`
                : 'menyimpan Payment Hub ke Firestore',
          });
        }
      };

      const parseTokenClaimsForDiag = (
        jwt: string
      ): { summary: string; provider?: string; sub?: string; exp?: number } => {
        try {
          const parts = jwt.split('.');
          if (parts.length < 2) return { summary: 'jwt=invalid' };
          const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
          const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
          const payload = JSON.parse(atob(padded));
          const provider = String(payload?.firebase?.sign_in_provider || 'none');
          const sub = typeof payload?.sub === 'string' ? payload.sub : '';
          const exp = typeof payload?.exp === 'number' ? payload.exp : undefined;
          const subMatch = sub === user.uid;
          const audMatch = payload?.aud === firebaseProjectId;
          return {
            summary: `provider=${provider}; subMatch=${subMatch}; audMatch=${audMatch}`,
            provider,
            sub,
            exp,
          };
        } catch {
          return { summary: 'jwt=unreadable' };
        }
      };

      const commitSequentiallyWithDiagnostics = async (
        targetHub: PublicPaymentHubSummary,
        targetDetails: PublicMemberPaymentDetail[],
        staleIds: string[],
        activeToken: string
      ) => {
        const hubFields = buildFirestoreRestFields(targetHub as any);
        const hubWriteOp: FirestoreRestCommitWrite = {
          update: {
            name: getFirestoreRestDocName([PAYMENT_HUBS_COLLECTION, shareToken]),
            fields: hubFields,
          },
        };

        try {
          await firestoreRestCommitWrites({
            writes: [hubWriteOp],
            idToken: activeToken,
            appCheckToken,
            timeoutMs: 8000,
            stageLabel: `membuat dokumen Payment Hub (${shareToken.slice(0, 8)}...)`,
          });
        } catch (hubErr: any) {
          let restCreateDiag = 'skipped';
          let restCreateHttp: string | number = 'n/a';
          let restCreateMsg = '';
          let restCreatedOk = false;
          if (!existingHubData && hubErr?.code !== 'unauthenticated') {
            try {
              await firestoreRestCreateDoc({
                collectionId: PAYMENT_HUBS_COLLECTION,
                docId: shareToken,
                fields: hubFields,
                idToken: activeToken,
                appCheckToken,
                timeoutMs: 8000,
                stageLabel: `membuat dokumen Payment Hub via REST CREATE (${shareToken.slice(0, 8)}...)`,
              });
              restCreateDiag = 'ok';
              restCreatedOk = true;
            } catch (restCreateErr: any) {
              restCreateDiag = restCreateErr?.code || 'err';
              restCreateHttp = restCreateErr?.httpStatus ?? 'n/a';
              restCreateMsg = String(restCreateErr?.message || '').slice(0, 180);
            }
          }

          if (!restCreatedOk) {
            const authEmail = user.email ? ` (${user.email})` : '';
            const claimsInfo = parseTokenClaimsForDiag(activeToken);
            const hubKeys = Object.keys(targetHub).sort().join(',');
            const ruleDiag = diagnosePaymentHubCreateRules(targetHub, targetDetails, {
              uid: user.uid,
              provider: claimsInfo.provider,
              tokenUid: claimsInfo.sub,
            });
            const commitHttp = hubErr?.httpStatus ?? 'n/a';
            const detailJson = hubErr?.details ? `; details=${JSON.stringify(hubErr.details).slice(0, 220)}` : '';
            const diagDetail =
              `${hubErr?.message || 'Missing or insufficient permissions.'} ` +
              `[tahap=payment_hubs/${shareToken}; get=${hubGetStatus}; ${claimsInfo.summary}; ` +
              `commitHttp=${commitHttp}; restCreate=${restCreateDiag}; restCreateHttp=${restCreateHttp}` +
              `${restCreateMsg ? `; restCreateMsg=${restCreateMsg}` : ''}${detailJson}; ` +
              `ruleParity=${ruleDiag.summary}; ` +
              `keyCount=${ruleDiag.checkedCounts.hubKeys}; keys=${hubKeys}; uidMatch=${targetHub.ownerUid === user.uid}; ` +
              `tokMatch=${targetHub.shareToken === shareToken}; sessionId=${targetHub.sessionId}; ` +
              `members=${targetHub.membersSummary.length}; receipts=${targetHub.receiptsMeta.length}; ` +
              `banks=${targetHub.bankAccounts.length}; wallets=${targetHub.eWallets.length}; ` +
              `curr=${targetHub.currency}; total=${targetHub.grandTotal}; ` +
              `uid=${user.uid}${authEmail}; db=${firestoreDatabaseId}]`;
            const taggedHubErr: any = new Error(diagDetail);
            taggedHubErr.code = hubErr?.code || 'permission-denied';
            taggedHubErr.httpStatus = hubErr?.httpStatus;
            taggedHubErr.isDefinitiveRuleOrAuthError = hubErr?.isDefinitiveRuleOrAuthError ?? true;
            throw taggedHubErr;
          }
        }

        const validIds = new Set(targetDetails.map((d) => d.memberId));
        const filteredStale = staleIds.filter((id) => id && !validIds.has(id));

        const detailOps: Array<{ memberId: string; op: FirestoreRestCommitWrite }> = targetDetails.map(
          (detail) => ({
            memberId: detail.memberId,
            op: {
              update: {
                name: getFirestoreRestDocName([
                  PAYMENT_HUBS_COLLECTION,
                  shareToken,
                  'member_details',
                  detail.memberId,
                ]),
                fields: buildFirestoreRestFields(detail as any),
              },
            },
          })
        );

        for (const staleId of filteredStale) {
          detailOps.push({
            memberId: `delete:${staleId}`,
            op: {
              delete: getFirestoreRestDocName([
                PAYMENT_HUBS_COLLECTION,
                shareToken,
                'member_details',
                staleId,
              ]),
            },
          });
        }

        for (let i = 0; i < detailOps.length; i += 4) {
          const slice = detailOps.slice(i, i + 4);
          try {
            await firestoreRestCommitWrites({
              writes: slice.map((x) => x.op),
              idToken: activeToken,
              appCheckToken,
              timeoutMs: 10000,
              stageLabel: `menyimpan rincian anggota (${i + 1}-${i + slice.length}/${detailOps.length})`,
            });
          } catch {
            // Isolate down to single member document so partial batch failure pinpoints exact doc
            for (const entry of slice) {
              try {
                await firestoreRestCommitWrites({
                  writes: [entry.op],
                  idToken: activeToken,
                  appCheckToken,
                  timeoutMs: 8000,
                  stageLabel: `menyimpan rincian anggota (${entry.memberId})`,
                });
              } catch (singleErr: any) {
                const detailObj = targetDetails.find((d) => d.memberId === entry.memberId);
                const rbCount = detailObj?.receiptBreakdowns?.length ?? 0;
                const diagDetail = `${singleErr?.message || 'Missing or insufficient permissions.'} [tahap=member_details/${entry.memberId}; breakdowns=${rbCount}; total=${detailObj?.finalTotal ?? 0}; db=${firestoreDatabaseId}]`;
                const taggedDetailErr: any = new Error(diagDetail);
                taggedDetailErr.code = singleErr?.code || 'permission-denied';
                taggedDetailErr.isDefinitiveRuleOrAuthError =
                  singleErr?.isDefinitiveRuleOrAuthError ?? true;
                throw taggedDetailErr;
              }
            }
          }
        }
      };

      const commitViaSdk = async (
        targetHub: PublicPaymentHubSummary,
        targetDetails: PublicMemberPaymentDetail[],
        staleIds: string[]
      ) => {
        const hubRef = doc(db, PAYMENT_HUBS_COLLECTION, shareToken);
        const validIds = new Set(targetDetails.map((d) => d.memberId));
        const filteredStale = staleIds.filter((id) => !validIds.has(id));
        const detailAndDeleteOps: Array<
          { kind: 'set'; detail: PublicMemberPaymentDetail } | { kind: 'del'; id: string }
        > = [
          ...targetDetails.map((detail) => ({ kind: 'set' as const, detail })),
          ...filteredStale.map((id) => ({ kind: 'del' as const, id })),
        ];

        const firstSlice = detailAndDeleteOps.slice(0, 6);
        const firstBatch = writeBatch(db);
        firstBatch.set(hubRef, targetHub, { merge: false });
        for (const op of firstSlice) {
          const detailRef = doc(
            db,
            PAYMENT_HUBS_COLLECTION,
            shareToken,
            'member_details',
            op.kind === 'set' ? op.detail.memberId : op.id
          );
          if (op.kind === 'set') {
            firstBatch.set(detailRef, op.detail, { merge: false });
          } else {
            firstBatch.delete(detailRef);
          }
        }
        await withTimeout(firstBatch.commit(), 15000, 'menyimpan Payment Hub ke Firestore');

        for (let i = 6; i < detailAndDeleteOps.length; i += 6) {
          const slice = detailAndDeleteOps.slice(i, i + 6);
          const nextBatch = writeBatch(db);
          for (const op of slice) {
            const detailRef = doc(
              db,
              PAYMENT_HUBS_COLLECTION,
              shareToken,
              'member_details',
              op.kind === 'set' ? op.detail.memberId : op.id
            );
            if (op.kind === 'set') {
              nextBatch.set(detailRef, op.detail, { merge: false });
            } else {
              nextBatch.delete(detailRef);
            }
          }
          await withTimeout(nextBatch.commit(), 12000, 'menyimpan rincian anggota ke Firestore');
        }
      };

      const rollbackRtdbIfInitial = async () => {
        if (isInitialCreate && !existingHubData) {
          await writeRtdbJsonFast({
            path: `hub_registry/${user.uid}/${shareToken}`,
            payload: buildDeletedRegistryPayload(session.id, Date.now()),
            idToken,
            timeoutMs: 5000,
            stageLabel: 'rollback registri Payment Hub',
          }).catch(() => {});
        }
      };

      let committed = false;
      let commitStage = canUseRest ? 'rest_commit' : 'sdk_commit';
      try {
        if (canUseRest) {
          try {
            await commitViaRest(hubSummary, memberDetails, existingDetailIds);
            committed = true;
          } catch (restErr: any) {
            if (restErr?.code === 'unauthenticated') {
              const refreshed = await FirebaseService.getIdToken(true).catch(() => null);
              if (refreshed) {
                idToken = refreshed;
                await commitViaRest(hubSummary, memberDetails, existingDetailIds);
                committed = true;
              }
            }

            if (!committed && restErr?.code === 'permission-denied') {
              // Refresh ID token only if missing exp or expiring within 60s
              const claims = parseTokenClaimsForDiag(idToken!);
              const isNearExpiry =
                typeof claims.exp !== 'number' || claims.exp * 1000 - Date.now() < 60_000;
              if (isNearExpiry) {
                const refreshed = await FirebaseService.getIdToken(true).catch(() => null);
                if (refreshed) {
                  idToken = refreshed;
                }
              }

              const canSelfHealLegacy = Boolean(
                existingHubData &&
                  existingHubData.ownerUid === user.uid &&
                  (existingHubData.sessionId === hubSummary.sessionId ||
                    existingHubData.sessionId === session.id)
              );
              if (canSelfHealLegacy) {
                commitStage = 'rest_recreate_legacy';
                for (const dId of existingDetailIds) {
                  await firestoreRestDeleteDoc({
                    collectionId: `${PAYMENT_HUBS_COLLECTION}/${encodeURIComponent(shareToken)}/member_details`,
                    docId: dId,
                    idToken: idToken!,
                    appCheckToken,
                    timeoutMs: 6000,
                    stageLabel: 'membersihkan rincian anggota lama',
                  }).catch(() => {});
                }
                await firestoreRestDeleteDoc({
                  collectionId: PAYMENT_HUBS_COLLECTION,
                  docId: shareToken,
                  idToken: idToken!,
                  appCheckToken,
                  timeoutMs: 8000,
                  stageLabel: 'membersihkan Payment Hub lama',
                });
                await commitSequentiallyWithDiagnostics(hubSummary, memberDetails, [], idToken!);
                committed = true;
              } else {
                commitStage = 'rest_sequential_recovery';
                await commitSequentiallyWithDiagnostics(
                  hubSummary,
                  memberDetails,
                  existingDetailIds,
                  idToken!
                );
                committed = true;
              }
            }

            if (!committed && !restErr?.isDefinitiveRuleOrAuthError) {
              console.warn(
                '[PaymentHub] REST commit fallback to Firestore Web SDK:',
                restErr?.message
              );
              commitStage = 'sdk_fallback_commit';
              await commitViaSdk(hubSummary, memberDetails, existingDetailIds);
              committed = true;
            } else if (!committed) {
              throw restErr;
            }
          }
        } else {
          await commitViaSdk(hubSummary, memberDetails, existingDetailIds);
          committed = true;
        }
      } catch (err: any) {
        await rollbackRtdbIfInitial();
        handleFirestoreError(
          err,
          existingHubData ? OperationType.UPDATE : OperationType.CREATE,
          `${PAYMENT_HUBS_COLLECTION}/${shareToken} [${commitStage}; members=${memberDetails.length}]`
        );
        throw new Error(formatPaymentHubError(err, 'Menyimpan Payment Hub ke Firestore'));
      }

      options?.onStage?.('Mengaktifkan akses Payer khusus...');
      // Sync ONLY methods explicitly active/selected for this Bill + preserve any Payer-added custom methods
      let existingPayerConfigRaw: Partial<PayerHubMethodsConfig> | null = null;
      if (existingHubData && canUseRest && idToken) {
        const existingCfgDoc = await firestoreRestGetDocByPath({
          docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken, 'payer_config', 'methods'],
          idToken,
          appCheckToken,
          timeoutMs: 5000,
          stageLabel: 'membaca metode Payer eksisting',
        }).catch(() => null);
        if (existingCfgDoc) {
          existingPayerConfigRaw = fromFirestoreRestValue({
            mapValue: { fields: existingCfgDoc.fields },
          }) as Partial<PayerHubMethodsConfig> | null;
        }
      }

      const resolvedMethodsSnapshot = StorageService.resolveSessionPaymentMethods(sessionWithHub);
      const sessionQrisCatalog = resolvedMethodsSnapshot.includeQris
        ? buildSanitizedQrisCatalogEntries(
            resolvedMethodsSnapshot.activeQrisAccounts || [],
            resolvedMethodsSnapshot.qrisPayload,
            hubSummary.qrisMerchantName
          )
        : [];
      const availableQrisCatalog = buildAllOwnerAvailableQrisCatalog({
        sessionActiveQris: sessionQrisCatalog,
        allOwnerQrisAccounts: resolvedMethodsSnapshot.allQrisAccounts || [],
        existingPayerQris: existingPayerConfigRaw?.availableQrisAccounts,
      });
      for (const pq of availableQrisCatalog) {
        if (pq.id.startsWith('payer_') && !sessionQrisCatalog.some((q) => q.id === pq.id) && sessionQrisCatalog.length < 15) {
          sessionQrisCatalog.push(pq);
        }
      }

      const sessionBanksCatalog: BankAccount[] = (resolvedMethodsSnapshot.bankAccounts || [])
        .slice(0, 10)
        .map((b, idx) => ({
          id: sanitizeDocId(b.id, `bank_${idx + 1}`, 80),
          bankName: nonEmptyBounded(b.bankName, 'Bank', 80),
          accountNumber: nonEmptyBounded(b.accountNumber, '-', 80),
          accountHolder: nonEmptyBounded(b.accountHolder, 'Pemilik', 120),
          ...(typeof b.isDefault === 'boolean' ? { isDefault: b.isDefault } : {}),
        }));
      for (const pb of existingPayerConfigRaw?.availableBankAccounts || []) {
        if (pb?.id?.startsWith('payer_') && !sessionBanksCatalog.some((b) => b.id === pb.id) && sessionBanksCatalog.length < 10) {
          sessionBanksCatalog.push(pb);
        }
      }

      const sessionWalletsCatalog: EWalletAccount[] = (resolvedMethodsSnapshot.eWallets || [])
        .slice(0, 10)
        .map((w, idx) => ({
          id: sanitizeDocId(w.id, `wallet_${idx + 1}`, 80),
          walletType: nonEmptyBounded(w.walletType, 'E-Wallet', 80),
          accountNumber: nonEmptyBounded(w.accountNumber, '-', 80),
          accountHolder: nonEmptyBounded(w.accountHolder, 'Pemilik', 120),
          ...(typeof w.isDefault === 'boolean' ? { isDefault: w.isDefault } : {}),
        }));
      for (const pw of existingPayerConfigRaw?.availableEWallets || []) {
        if (pw?.id?.startsWith('payer_') && !sessionWalletsCatalog.some((w) => w.id === pw.id) && sessionWalletsCatalog.length < 10) {
          sessionWalletsCatalog.push(pw);
        }
      }

      const existingEnabledBankSet = new Set(existingPayerConfigRaw?.enabledBankIds || []);
      const enabledBankIds = sessionBanksCatalog
        .filter((b) =>
          b.id.startsWith('payer_')
            ? existingEnabledBankSet.has(b.id)
            : hubSummary.bankAccounts.some((hb) => hb.id === b.id) || existingEnabledBankSet.has(b.id)
        )
        .map((b) => b.id);
      const activeConfigBanks = sessionBanksCatalog.filter((b) => enabledBankIds.includes(b.id));

      const existingEnabledWalletSet = new Set(existingPayerConfigRaw?.enabledWalletIds || []);
      const enabledWalletIds = sessionWalletsCatalog
        .filter((w) =>
          w.id.startsWith('payer_')
            ? existingEnabledWalletSet.has(w.id)
            : hubSummary.eWallets.some((hw) => hw.id === w.id) || existingEnabledWalletSet.has(w.id)
        )
        .map((w) => w.id);
      const activeConfigWallets = sessionWalletsCatalog.filter((w) => enabledWalletIds.includes(w.id));

      const enabledQrisIds = hubSummary.hasQris
        ? (hubSummary.qrisOptions && hubSummary.qrisOptions.length > 0
            ? hubSummary.qrisOptions.map((q) => q.id)
            : sessionQrisCatalog[0]
              ? [sessionQrisCatalog[0].id]
              : [])
        : [];
      const activeConfigQris = sessionQrisCatalog.filter((q) => enabledQrisIds.includes(q.id));
      const effectiveIncludeQris = Boolean(hubSummary.hasQris && activeConfigQris.length > 0);
      const payerStaticQris =
        resolvedMethodsSnapshot.qrisPayload &&
        resolvedMethodsSnapshot.qrisPayload.length <= 1024
          ? resolvedMethodsSnapshot.qrisPayload
          : activeConfigQris[0]?.payload || sessionQrisCatalog[0]?.payload || null;

      // Keep Firestore hubSummary consistent if Payer had previously added active payer_* methods
      if (
        JSON.stringify(activeConfigBanks) !== JSON.stringify(hubSummary.bankAccounts) ||
        JSON.stringify(activeConfigWallets) !== JSON.stringify(hubSummary.eWallets)
      ) {
        hubSummary.bankAccounts = activeConfigBanks;
        hubSummary.eWallets = activeConfigWallets;
        if (canUseRest && idToken) {
          await firestoreRestPatchDocFields({
            docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken],
            fields: {
              bankAccounts: toFirestoreRestValue(activeConfigBanks),
              eWallets: toFirestoreRestValue(activeConfigWallets),
              updatedAt: { integerValue: String(Math.trunc(now)) },
            },
            updateMaskPaths: ['bankAccounts', 'eWallets', 'updatedAt'],
            idToken,
            appCheckToken,
            timeoutMs: 6000,
            requireExists: true,
            stageLabel: 'menjaga rekening aktif Payment Hub',
          }).catch(() => {});
        }
      }

      const payerConfigPayload: PayerHubMethodsConfig = sanitizeForFirestore({
        shareToken,
        ownerUid: user.uid,
        staticQrisPayload: payerStaticQris,
        qrisMerchantName: hubSummary.qrisMerchantName || activeConfigQris[0]?.merchantName || null,
        includeQris: effectiveIncludeQris,
        qrisOptions: effectiveIncludeQris ? buildPublicQrisOptionsFromCatalog(activeConfigQris) : [],
        availableQrisAccounts: availableQrisCatalog,
        enabledQrisIds: effectiveIncludeQris ? enabledQrisIds : [],
        availableBankAccounts: sessionBanksCatalog,
        enabledBankIds,
        availableEWallets: sessionWalletsCatalog,
        enabledWalletIds,
        bankAccounts: activeConfigBanks,
        eWallets: activeConfigWallets,
        updatedAt: now,
      });

      const payerCredentialWrites: FirestoreRestCommitWrite[] = [
        {
          update: {
            name: getFirestoreRestDocName([
              PAYMENT_HUBS_COLLECTION,
              shareToken,
              'payer_secret',
              'credential',
            ]),
            fields: buildFirestoreRestFields({
              ownerUid: user.uid,
              shareToken,
              payerKey: resolvedPayerKey,
              updatedAt: now,
            }),
          },
        },
        {
          update: {
            name: getFirestoreRestDocName([
              PAYMENT_HUBS_COLLECTION,
              shareToken,
              'payer_capabilities',
              resolvedPayerKey,
            ]),
            fields: buildFirestoreRestFields({
              ownerUid: user.uid,
              shareToken,
              payerKey: resolvedPayerKey,
              updatedAt: now,
            }),
          },
        },
        {
          update: {
            name: getFirestoreRestDocName([
              PAYMENT_HUBS_COLLECTION,
              shareToken,
              'payer_config',
              'methods',
            ]),
            fields: buildFirestoreRestFields(payerConfigPayload as any),
          },
        },
      ];

      try {
        if (canUseRest && idToken) {
          await firestoreRestCommitWrites({
            writes: payerCredentialWrites,
            idToken,
            appCheckToken,
            timeoutMs: 8000,
            stageLabel: 'menyimpan kredensial Payer Link',
          });
        } else {
          const payerBatch = writeBatch(db);
          payerBatch.set(
            doc(db, PAYMENT_HUBS_COLLECTION, shareToken, 'payer_secret', 'credential'),
            {
              ownerUid: user.uid,
              shareToken,
              payerKey: resolvedPayerKey,
              updatedAt: now,
            }
          );
          payerBatch.set(
            doc(db, PAYMENT_HUBS_COLLECTION, shareToken, 'payer_capabilities', resolvedPayerKey),
            {
              ownerUid: user.uid,
              shareToken,
              payerKey: resolvedPayerKey,
              updatedAt: now,
            }
          );
          payerBatch.set(
            doc(db, PAYMENT_HUBS_COLLECTION, shareToken, 'payer_config', 'methods'),
            payerConfigPayload
          );
          await withTimeout(payerBatch.commit(), 10000, 'menyimpan kredensial Payer Link');
        }
      } catch (payerCredErr: any) {
        console.warn('[PaymentHub] Gagal menyimpan kredensial Payer di Firestore:', payerCredErr?.message);
      }

      // Sync RTDB payer key flag (non-blocking if user hasn't pasted updated database.rules.json yet)
      writeRtdbJsonFast({
        path: `hub_payer_keys/${user.uid}/${shareToken}`,
        payload: {
          key: resolvedPayerKey,
          enabled: Boolean(isActive),
          updatedAt: now,
        },
        idToken,
        timeoutMs: 6000,
        stageLabel: 'menyimpan kunci Payer di Realtime Database',
      }).catch((rtdbKeyErr: any) => {
        if (isRtdbPermissionDeniedError(rtdbKeyErr)) {
          options?.onWarning?.(
            'Aturan Realtime Database masih versi lama. Perbarui database.rules.json di Firebase Console agar Payer dapat meninjau bukti & menutup sesi.'
          );
        }
      });

      options?.onStage?.('Menyimpan tautan ke sesi Anda...');
      const finalizedAt = Math.max(Date.now(), (session.updatedAt || 0) + 1);
      const finalSession: BillSession = {
        ...sessionWithHub,
        paymentHub: {
          ...sessionWithHub.paymentHub!,
          payerKey: resolvedPayerKey,
          lastSyncedAt: Date.now(),
          updatedAt: finalizedAt,
        },
        updatedAt: finalizedAt,
        syncState: 'synced',
      };

      try {
        let sessionSavedViaRest = false;
        const shouldPatchRepairedReceipts = (sessionWithHub.receipts || []).some(
          (r, idx) => r.hasReceiptImage && !(session.receipts || [])[idx]?.hasReceiptImage
        );
        if (canUseRest && idToken) {
          // The patch carries no bill content, so it may only claim a newer version when none is waiting
          const stampVersion = !unsentEdit();
          const cleanRestReceipts = shouldPatchRepairedReceipts
            ? (finalSession.receipts || []).map((rec) => {
                const { imageUrl: _imgUrl, ...recRest } = rec;
                return {
                  ...recRest,
                  ...(rec.hasReceiptImage ? { hasReceiptImage: true } : {}),
                };
              })
            : undefined;
          sessionSavedViaRest = await firestoreRestPatchDocFields({
            docPathSegments: ['sessions', session.id],
            fields: {
              paymentHub: toFirestoreRestValue(finalSession.paymentHub),
              userId: toFirestoreRestValue(user.uid),
              ...(cleanRestReceipts ? { receipts: toFirestoreRestValue(cleanRestReceipts) } : {}),
              ...(finalSession.userEmail
                ? { userEmail: toFirestoreRestValue(finalSession.userEmail) }
                : {}),
              ...(stampVersion ? { updatedAt: toFirestoreRestValue(finalizedAt) } : {}),
            },
            updateMaskPaths: [
              'paymentHub',
              'userId',
              ...(cleanRestReceipts ? ['receipts'] : []),
              ...(finalSession.userEmail ? ['userEmail'] : []),
              ...(stampVersion ? ['updatedAt'] : []),
            ],
            idToken,
            appCheckToken,
            timeoutMs: 8000,
            requireExists: true,
            stageLabel: 'menyimpan tautan Payment Hub ke sesi',
          }).catch(() => false);
        }
        if (!sessionSavedViaRest) {
          await FirebaseService.saveSession(finalSession, true, { throwOnError: true });
        }
      } catch (err: any) {
        clearPendingShareToken(session.id);
        const unsynced: BillSession = {
          ...finalSession,
          ...unsentEdit(),
          paymentHub: finalSession.paymentHub,
          updatedAt: finalizedAt,
          syncState: 'pending_sync',
        };
        StorageService.saveSession(unsynced, { skipCloudSync: true, syncState: 'pending_sync' });
        options?.onWarning?.(
          formatPaymentHubError(err, 'Link Payment Hub aktif, namun sinkronisasi sesi cloud tertunda')
        );
        return unsynced;
      }

      clearPendingShareToken(session.id);
      const edited = unsentEdit();
      if (edited) {
        const withHub: BillSession = {
          ...edited,
          userId: user.uid,
          paymentHub: finalSession.paymentHub,
          syncState: 'pending_sync',
        };
        StorageService.saveSession(withHub);
        return withHub;
      }
      StorageService.saveSession(finalSession, { skipCloudSync: true, syncState: 'synced' });
      return finalSession;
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
    // Right after a sync, wait instead of skipping, or this edit would never reach the hub
    const cooldownMs = Math.max(0, 2500 - Math.max(0, Date.now() - lastSynced));

    if (activeBackgroundHubSyncTimer) {
      clearTimeout(activeBackgroundHubSyncTimer);
    }
    activeBackgroundHubSyncTimer = setTimeout(() => {
      activeBackgroundHubSyncTimer = null;
      this.publishOrSyncHub(session).catch((err) => {
        console.warn('Payment Hub background sync notice:', err);
      });
    }, Math.max(900, cooldownMs));
  },

  // Resilient public subscription to payment_hubs/{shareToken} with automatic recovery (no login required)
  subscribeResilientPublicHub(
    shareToken: string,
    onStateChange: (state: PublicHubSubscriptionState) => void
  ): ResilientPublicHubHandle {
    let hasDeliveredNonLoadingState = false;
    let unsubscribed = false;

    const wrappedOnStateChange = (state: PublicHubSubscriptionState) => {
      if (state.status !== 'loading') {
        hasDeliveredNonLoadingState = true;
      }
      onStateChange(state);
    };

    const handle = createResilientPublicHubSubscription(shareToken, wrappedOnStateChange, {
      attachSnapshot: (token, onSnap, onError) => {
        const hubRef = doc(db, PAYMENT_HUBS_COLLECTION, token);
        return onSnapshot(
          hubRef,
          { includeMetadataChanges: true },
          (snap) => {
            onSnap({
              exists: snap.exists(),
              fromCache: snap.metadata.fromCache,
              hasPendingWrites: snap.metadata.hasPendingWrites,
              data: snap.exists() ? (snap.data() as PublicPaymentHubSummary) : null,
            });
          },
          (err: any) => {
            onError({
              code: err?.code ? String(err.code) : 'network',
              message: err?.message ? String(err.message) : undefined,
            });
          }
        );
      },
      verifyHubFromServer: verifyPublicHubFromServer,
      refreshAuthIfPresent: () => FirebaseService.refreshSessionTokenSilently(),
    });

    // Optimistic REST pre-warm on mobile cold-start while Firestore WebChannel completes handshake
    const isBrowserOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
    if (typeof fetch === 'function' && isBrowserOnline && isValidShareTokenFormat(shareToken)) {
      verifyPublicHubFromServer(shareToken)
        .then((res) => {
          if (unsubscribed || hasDeliveredNonLoadingState) return;
          if (res.kind === 'active') {
            hasDeliveredNonLoadingState = true;
            onStateChange({
              status: 'active',
              connectionState: 'connecting',
              hub: res.hub,
              lastSyncedAt: Date.now(),
              retryCount: 0,
              errorReason: null,
            });
          }
        })
        .catch(() => {});
    }

    return {
      unsubscribe: () => {
        unsubscribed = true;
        handle.unsubscribe();
      },
      retryNow: () => handle.retryNow(),
    };
  },

  // Backward-compatible public subscription wrapper
  subscribePublicHub(
    shareToken: string,
    onData: (hub: PublicPaymentHubSummary | null, errorCode?: 'inactive_or_missing' | 'network') => void
  ): () => void {
    const handle = this.subscribeResilientPublicHub(shareToken, (state) => {
      if (state.status === 'unavailable' || state.status === 'invalid') {
        onData(null, 'inactive_or_missing');
      } else if (state.status === 'error') {
        onData(null, 'network');
      } else if (state.hub) {
        onData(state.hub);
      }
    });
    return () => handle.unsubscribe();
  },

  // Resilient public subscription to RTDB closed flag (members.__closed__ === true) while hub is active
  subscribeHubClosedState(
    ownerUid: string,
    shareToken: string,
    onChange: (isClosed: boolean) => void
  ): () => void {
    return createResilientHubClosedSubscription(onChange, {
      refreshAuthIfPresent: () => FirebaseService.refreshSessionTokenSilently(),
      attachClosedListener: async (onVal, onErr) => {
        const activeRtdb = await resolveActiveRtdb();
        const membersNodeRef = rtdbRef(
          activeRtdb,
          `hub_registry/${ownerUid}/${shareToken}/members`
        );
        return rtdbOnValue(
          membersNodeRef,
          (snap) => {
            onVal(isHubClosedFromRegistryMembers(snap.val()));
          },
          (err) => {
            onErr(err);
          }
        );
      },
    });
  },

  // Lazy load personal member breakdown & QRIS with stale-token-safe public REST + SDK fallback
  async fetchMemberPaymentDetail(
    shareToken: string,
    memberId: string
  ): Promise<PublicMemberPaymentDetail | null> {
    if (!isValidShareTokenFormat(shareToken) || !memberId) {
      return null;
    }

    if (typeof fetch === 'function') {
      const [appCheckToken, ownerIdToken] = await Promise.all([
        getOptionalAppCheckToken(false).catch(() => null),
        FirebaseService.getCurrentUser()
          ? FirebaseService.getIdToken(false).catch(() => null)
          : Promise.resolve(null),
      ]);

      if (ownerIdToken) {
        try {
          const ownerDoc = await firestoreRestGetDocByPath({
            docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken, 'member_details', memberId],
            idToken: ownerIdToken,
            appCheckToken,
            timeoutMs: 8000,
            stageLabel: 'memuat rincian pembayaran anggota',
          });
          if (!ownerDoc) return null;
          const parsed = parseMemberDetailFromRestFields(ownerDoc.fields, shareToken, memberId);
          if (parsed) return parsed;
        } catch (ownerErr: any) {
          const code = String(ownerErr?.code || '');
          if (code !== 'permission-denied' && code !== 'unauthenticated') {
            throw ownerErr;
          }
        }
      }

      try {
        const publicDoc = await firestoreRestGetDocByPath({
          docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken, 'member_details', memberId],
          idToken: null,
          appCheckToken,
          timeoutMs: 8000,
          stageLabel: 'memuat rincian pembayaran anggota',
        });
        if (!publicDoc) return null;
        const parsed = parseMemberDetailFromRestFields(publicDoc.fields, shareToken, memberId);
        if (parsed) return parsed;
      } catch (pubErr: any) {
        if (pubErr?.code === 'not-found') return null;
        if (pubErr?.code === 'permission-denied') {
          throw pubErr;
        }
        // Transient network error on REST: allow SDK fallback cleanly
      }
    }

    const detailRef = doc(db, PAYMENT_HUBS_COLLECTION, shareToken, 'member_details', memberId);
    const snap = await withTimeout(
      getDocFromServer(detailRef).catch((serverErr: any) => {
        if (serverErr?.code === 'permission-denied' || serverErr?.code === 'not-found') {
          throw serverErr;
        }
        return getDoc(detailRef);
      }),
      8000,
      'memuat rincian pembayaran anggota'
    );
    if (!snap.exists()) return null;
    return snap.data() as PublicMemberPaymentDetail;
  },

  // One-shot RTDB read with in-memory cache (never listens with onValue on image blobs)
  async fetchPublicReceiptImageDataUrl(
    ownerUid: string,
    shareToken: string,
    receiptId: string,
    cacheVersion?: number,
    variant: 'primary' | 'original' = 'primary'
  ): Promise<string> {
    if (variant === 'original') {
      throw new Error('Foto asli tidak tersedia di Payment Hub.');
    }

    const storageRecId = getHubReceiptStorageId(receiptId, 0);
    const candidateBaseIds =
      receiptId === storageRecId || !receiptId
        ? [storageRecId]
        : [receiptId, storageRecId];

    const cacheKey = `${ownerUid}:${shareToken}:${receiptId}:primary:${cacheVersion || 0}`;
    const cached = receiptImageCache.get(cacheKey);
    if (cached) return cached;

    await resolveActiveRtdb().catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Foto struk'));
    });
    const rtdbBase = (cachedActiveRtdbUrl || rtdbDatabaseUrl).replace(/\/+$/, '');
    const publicUser = FirebaseService.getPublicHubAuthUser();
    const idToken = publicUser ? await publicUser.getIdToken(false).catch(() => null) : null;

    const readSingleKey = async (rtdbReceiptKey: string): Promise<string> => {
      const path = `hub_receipts/${ownerUid}/${shareToken}/${rtdbReceiptKey}`;
      let dataUrl = '';

      if (typeof fetch === 'function' && rtdbBase) {
        try {
          const val = await rtdbRestGetJson<{ dataUrl?: string }>({
            rtdbBaseUrl: rtdbBase,
            path,
            idToken,
            timeoutMs: 10000,
            stageLabel: 'memuat hasil scan struk',
          });
          dataUrl = typeof val?.dataUrl === 'string' ? val.dataUrl : '';
        } catch (restErr: any) {
          // If visitor's cached anonymous token was rejected/expired while public hub_registry.isActive === true,
          // retry once anonymously without ?auth= so public receipt read still works.
          if (idToken && restErr?.code === 'PERMISSION_DENIED') {
            try {
              const anonVal = await rtdbRestGetJson<{ dataUrl?: string }>({
                rtdbBaseUrl: rtdbBase,
                path,
                idToken: null,
                timeoutMs: 8000,
                stageLabel: 'memuat hasil scan struk',
              });
              dataUrl = typeof anonVal?.dataUrl === 'string' ? anonVal.dataUrl : '';
            } catch {}
          }
        }
      }

      if (!dataUrl) {
        try {
          const activeRtdb = await resolveRtdbForPublicCaller();
          const snap = await withTimeout(
            rtdbGet(rtdbRef(activeRtdb, path)),
            9000,
            'memuat hasil scan struk'
          );
          if (snap.exists()) {
            const val = snap.val();
            dataUrl = typeof val?.dataUrl === 'string' ? val.dataUrl : '';
          }
        } catch {}
      }

      return dataUrl.startsWith('data:image/jpeg;base64,') ? dataUrl : '';
    };

    const keysToTry = Array.from(new Set(candidateBaseIds));

    for (const k of keysToTry) {
      const resolvedUrl = await readSingleKey(k);
      if (resolvedUrl) {
        setBoundedCache(receiptImageCache, cacheKey, resolvedUrl);
        return resolvedUrl;
      }
    }

    throw new Error('Hasil scan struk belum tersedia untuk sesi ini.');
  },

  async syncSingleReceiptToOwnerVault(params: {
    sessionId: string;
    receiptId: string;
    receiptIndex?: number;
    primarySource: Blob | string;
    originalSource?: Blob | string | null;
    shareToken?: string;
    isProcessedScan?: boolean;
  }): Promise<{ synced: boolean; warning?: string; permissionDenied?: boolean }> {
    const user = FirebaseService.getCurrentUser();
    if (!user || user.isAnonymous || !params.sessionId || !params.receiptId) {
      return { synced: false };
    }
    const idToken = await FirebaseService.getIdToken().catch(() => null);
    if (!idToken) return { synced: false };

    const sessionKey = getOwnerReceiptSessionKey(params.sessionId);
    const storageRecId = getHubReceiptStorageId(params.receiptId, params.receiptIndex ?? 0);
    const origKey = getOriginalReceiptImageKey(storageRecId);
    const now = Date.now();
    const allowHubPrimaryWrite = params.isProcessedScan !== false;

    try {
      const primaryConverted = await sourceToRtdbJpeg(
        params.primarySource,
        'mengompresi foto struk untuk cloud sync'
      );
      await writeRtdbJsonFast({
        path: `owner_receipts/${user.uid}/${sessionKey}/${storageRecId}`,
        payload: buildOwnerReceiptPayload({
          receiptId: storageRecId,
          sessionId: sessionKey,
          ownerUid: user.uid,
          sourceReceiptId: params.receiptId,
          isOriginal: false,
          dataUrl: primaryConverted.dataUrl,
          updatedAt: now,
        }),
        idToken,
        timeoutMs: 10000,
        stageLabel: 'menyinkronkan foto struk ke cloud',
      });
      setBoundedCache(
        uploadedReceiptFingerprintCache,
        `owner:${user.uid}:${sessionKey}:${storageRecId}:primary`,
        primaryConverted.fingerprint,
        120
      );

      if (allowHubPrimaryWrite && params.shareToken && isValidShareTokenFormat(params.shareToken)) {
        await writeRtdbJsonFast({
          path: `hub_receipts/${user.uid}/${params.shareToken}/${storageRecId}`,
          payload: {
            receiptId: storageRecId,
            dataUrl: primaryConverted.dataUrl,
            mimeType: 'image/jpeg',
            sizeBytes: primaryConverted.sizeBytes,
            updatedAt: now,
          },
          idToken,
          timeoutMs: 9000,
          stageLabel: 'memperbarui hasil scan struk di Payment Hub',
        }).catch(() => {});
      }

      if (params.originalSource && /^rec_[A-Za-z0-9_-]{1,76}$/.test(origKey)) {
        const origConverted = await sourceToRtdbJpeg(
          params.originalSource,
          'mengompresi foto struk asli untuk cloud sync'
        );
        if (origConverted.dataUrl !== primaryConverted.dataUrl) {
          await writeRtdbJsonFast({
            path: `owner_receipts/${user.uid}/${sessionKey}/${origKey}`,
            payload: buildOwnerReceiptPayload({
              receiptId: origKey,
              sessionId: sessionKey,
              ownerUid: user.uid,
              sourceReceiptId: params.receiptId,
              isOriginal: true,
              dataUrl: origConverted.dataUrl,
              updatedAt: now,
            }),
            idToken,
            timeoutMs: 10000,
            stageLabel: 'menyinkronkan foto struk asli ke arsip pemilik',
          }).catch(() => {});
          setBoundedCache(
            uploadedReceiptFingerprintCache,
            `owner:${user.uid}:${sessionKey}:${origKey}`,
            origConverted.fingerprint,
            120
          );
        }
      }

      return { synced: true };
    } catch (err: any) {
      const code = String(err?.code || '').toLowerCase();
      const msg = String(err?.message || '').toLowerCase();
      const permissionDenied = code.includes('permission') || msg.includes('permission denied');
      return {
        synced: false,
        permissionDenied,
        warning: formatPaymentHubError(err, 'Cloud sync foto struk'),
      };
    }
  },

  async syncSessionReceiptsToOwnerVault(
    session: BillSession,
    options?: { force?: boolean }
  ): Promise<OwnerReceiptsSyncResult> {
    const emptyRes: OwnerReceiptsSyncResult = {
      syncedReceiptIds: [],
      missingReceiptIds: [],
      warnings: [],
      hasPermissionDenied: false,
    };
    const user = FirebaseService.getCurrentUser();
    if (!user || user.isAnonymous || !session?.id) {
      return emptyRes;
    }
    const receipts = (session.receipts || []).slice(0, 15);
    if (receipts.length === 0) {
      return emptyRes;
    }

    const existingInFlight = inFlightOwnerReceiptSyncs.get(session.id);
    if (existingInFlight && !options?.force) {
      return existingInFlight;
    }

    if (!options?.force && isSessionVaultSyncCached(session, user.uid)) {
      StorageService.clearSessionVaultSyncPending(session.id);
      return {
        syncedReceiptIds: receipts.filter((r) => Boolean(r.hasReceiptImage || r.imageUrl)).map((r) => r.id),
        missingReceiptIds: [],
        warnings: [],
        hasPermissionDenied: false,
      };
    }

    const runPromise = (async (): Promise<OwnerReceiptsSyncResult> => {
      const syncStart = performance.now();
      PerfProfiler.incrementCounter('owner_vault_sync_runs');
      const idToken = await FirebaseService.getIdToken().catch(() => null);
      if (!idToken) {
        PerfProfiler.recordTiming('owner_vault_sync_run', performance.now() - syncStart);
        return emptyRes;
      }

      const sessionKey = getOwnerReceiptSessionKey(session.id);
      const vaultState = await readOwnerVaultSessionMap({
        ownerUid: user.uid,
        sessionId: session.id,
        idToken,
      });
      if (vaultState.permissionDenied) {
        return {
          syncedReceiptIds: [],
          missingReceiptIds: receipts
            .filter((r) => Boolean(r.hasReceiptImage || r.imageUrl))
            .map((r) => r.id),
          warnings: [
            vaultState.error ||
              'Izin RTDB owner_receipts belum aktif. Publikasikan database.rules.json di Firebase Console.',
          ],
          hasPermissionDenied: true,
        };
      }

      const vaultMap = vaultState.data || {};
      const now = Date.now();
      const syncedReceiptIds: string[] = [];
      const missingReceiptIds: string[] = [];
      const warnings: string[] = [];
      let hasPermissionDenied = false;

      await runWithBoundedConcurrency(receipts, 3, async (rec, idx) => {
        const storageRecId = getHubReceiptStorageId(rec.id, idx);
        const origKey = getOriginalReceiptImageKey(storageRecId);
        const vaultEntries = findReceiptEntriesInOwnerVault(vaultMap, rec, idx);
        const existingPrimary = vaultEntries.primary;
        const existingOrig = vaultEntries.orig;

        const { primaryBlob, originalBlob } = await resolveLocalReceiptBlobs(rec, storageRecId);
        const expectsImage = Boolean(
          rec.hasReceiptImage || rec.imageUrl || primaryBlob || originalBlob || existingPrimary || existingOrig
        );
        if (!expectsImage) return;

        try {
          if (primaryBlob) {
            const fpKey = `owner:${user.uid}:${sessionKey}:${storageRecId}:primary`;
            const fp = `${primaryBlob.size}:${primaryBlob.type || 'unknown'}`;
            let primaryConverted: { dataUrl: string; sizeBytes: number; fingerprint: string } | null = null;

            if (!existingPrimary || options?.force || uploadedReceiptFingerprintCache.get(fpKey) !== fp) {
              if (!existingPrimary || options?.force) {
                primaryConverted = await sourceToRtdbJpeg(
                  primaryBlob,
                  `kompresi foto struk ${rec.name || storageRecId}`
                );
                await writeRtdbJsonFast({
                  path: `owner_receipts/${user.uid}/${sessionKey}/${storageRecId}`,
                  payload: buildOwnerReceiptPayload({
                    receiptId: storageRecId,
                    sessionId: sessionKey,
                    ownerUid: user.uid,
                    sourceReceiptId: rec.id,
                    isOriginal: false,
                    dataUrl: primaryConverted.dataUrl,
                    updatedAt: now,
                  }),
                  idToken,
                  timeoutMs: 9000,
                  stageLabel: `menyinkronkan foto struk ${rec.name || storageRecId}`,
                });
              }
              setBoundedCache(uploadedReceiptFingerprintCache, fpKey, fp, 120);
            }

            if (
              originalBlob &&
              originalBlob.size > 0 &&
              /^rec_[A-Za-z0-9_-]{1,76}$/.test(origKey) &&
              (!existingOrig || options?.force)
            ) {
              const origFpKey = `owner:${user.uid}:${sessionKey}:${origKey}`;
              const origFp = `${originalBlob.size}:${originalBlob.type || 'unknown'}`;
              if (!existingOrig || uploadedReceiptFingerprintCache.get(origFpKey) !== origFp) {
                const origConverted = await sourceToRtdbJpeg(
                  originalBlob,
                  `kompresi foto struk asli ${rec.name || storageRecId}`
                );
                const compareUrl = primaryConverted?.dataUrl || existingPrimary?.dataUrl;
                if (!compareUrl || origConverted.dataUrl !== compareUrl) {
                  await writeRtdbJsonFast({
                    path: `owner_receipts/${user.uid}/${sessionKey}/${origKey}`,
                    payload: buildOwnerReceiptPayload({
                      receiptId: origKey,
                      sessionId: sessionKey,
                      ownerUid: user.uid,
                      sourceReceiptId: rec.id,
                      isOriginal: true,
                      dataUrl: origConverted.dataUrl,
                      updatedAt: now,
                    }),
                    idToken,
                    timeoutMs: 9000,
                    stageLabel: `menyinkronkan foto struk asli ${rec.name || storageRecId}`,
                  }).catch(() => {});
                  setBoundedCache(uploadedReceiptFingerprintCache, origFpKey, origFp, 120);
                }
              }
            }

            syncedReceiptIds.push(rec.id);
            return;
          }

          if (existingPrimary || existingOrig) {
            await ReceiptImageStore.cacheReceiptDataUrlPair(
              rec.id,
              (existingPrimary || existingOrig)!.dataUrl,
              existingOrig?.dataUrl || null
            ).catch(() => {});
            syncedReceiptIds.push(rec.id);
            return;
          }

          // Legacy backfill from hub_receipts (processed primary only; original photos never served from Hub)
          const shareToken = session.paymentHub?.shareToken;
          if (shareToken && isValidShareTokenFormat(shareToken) && isReceiptProcessedScanEligible(rec)) {
            const legacyPrimary = await this.fetchPublicReceiptImageDataUrl(
              user.uid,
              shareToken,
              storageRecId,
              session.updatedAt,
              'primary'
            ).catch(() => '');
            if (legacyPrimary && legacyPrimary.startsWith('data:image/jpeg;base64,')) {
              await ReceiptImageStore.cacheReceiptDataUrlPair(rec.id, legacyPrimary, null).catch(() => {});
              await writeRtdbJsonFast({
                path: `owner_receipts/${user.uid}/${sessionKey}/${storageRecId}`,
                payload: buildOwnerReceiptPayload({
                  receiptId: storageRecId,
                  sessionId: sessionKey,
                  ownerUid: user.uid,
                  sourceReceiptId: rec.id,
                  isOriginal: false,
                  dataUrl: legacyPrimary,
                  updatedAt: now,
                }),
                idToken,
                timeoutMs: 9000,
                stageLabel: 'backfill hasil scan struk ke arsip cloud',
              }).catch(() => {});
              syncedReceiptIds.push(rec.id);
              return;
            }
          }

          if (rec.hasReceiptImage || rec.imageUrl) {
            missingReceiptIds.push(rec.id);
          }
        } catch (err: any) {
          const code = String(err?.code || '').toLowerCase();
          const msg = String(err?.message || '').toLowerCase();
          if (code.includes('permission') || msg.includes('permission denied')) {
            hasPermissionDenied = true;
          }
          missingReceiptIds.push(rec.id);
          warnings.push(
            formatPaymentHubError(err, `Sync foto struk ${rec.name || storageRecId}`)
          );
        }
      });

      if (!hasPermissionDenied && missingReceiptIds.length === 0) {
        saveSessionVaultSyncCached(session, user.uid);
        StorageService.clearSessionVaultSyncPending(session.id);
      }
      PerfProfiler.recordTiming('owner_vault_sync_run', performance.now() - syncStart);
      return { syncedReceiptIds, missingReceiptIds, warnings, hasPermissionDenied };
    })();

    inFlightOwnerReceiptSyncs.set(session.id, runPromise);
    try {
      return await runPromise;
    } finally {
      if (inFlightOwnerReceiptSyncs.get(session.id) === runPromise) {
        inFlightOwnerReceiptSyncs.delete(session.id);
      }
    }
  },

  cancelPendingOwnerReceiptSyncs(): void {
    for (const timer of scheduledOwnerReceiptTimers.values()) {
      clearTimeout(timer);
    }
    scheduledOwnerReceiptTimers.clear();
    PerfProfiler.setListenerCount('scheduledReceiptTimers', 0);
  },

  scheduleOwnerReceiptsSync(session: BillSession, delayMs = 450): void {
    const user = FirebaseService.getCurrentUser();
    if (!user || user.isAnonymous || !session?.id) return;
    if (!(session.receipts || []).some((r) => Boolean(r.hasReceiptImage || r.imageUrl))) {
      return;
    }
    const prevTimer = scheduledOwnerReceiptTimers.get(session.id);
    if (prevTimer) {
      clearTimeout(prevTimer);
    }
    PerfProfiler.incrementCounter('owner_vault_sync_scheduled');
    const timer = setTimeout(() => {
      scheduledOwnerReceiptTimers.delete(session.id);
      PerfProfiler.setListenerCount('scheduledReceiptTimers', scheduledOwnerReceiptTimers.size);
      this.syncSessionReceiptsToOwnerVault(session).catch(() => {});
    }, delayMs);
    scheduledOwnerReceiptTimers.set(session.id, timer);
    PerfProfiler.setListenerCount('scheduledReceiptTimers', scheduledOwnerReceiptTimers.size);
  },

  async inspectSessionReceiptsCloudStatus(
    session: BillSession
  ): Promise<{ items: ReceiptSyncInspectionItem[]; permissionDenied: boolean; warning?: string }> {
    const receipts = (session.receipts || []).slice(0, 15);
    const user = FirebaseService.getCurrentUser();
    const ownerUid =
      user && !user.isAnonymous ? user.uid : session.userId || '';
    const isGoogleOwner = Boolean(user && !user.isAnonymous);
    const idToken = isGoogleOwner ? await FirebaseService.getIdToken().catch(() => null) : null;

    let vaultMap: Record<string, any> = {};
    let permissionDenied = false;
    let vaultWarning: string | undefined;

    if (isGoogleOwner && idToken && receipts.length > 0) {
      const vaultRes = await readOwnerVaultSessionMap({
        ownerUid: user!.uid,
        sessionId: session.id,
        idToken,
      });
      if (vaultRes.permissionDenied) {
        permissionDenied = true;
        vaultWarning =
          'Izin RTDB owner_receipts belum aktif. Publikasikan database.rules.json di Firebase Console agar sinkronisasi lintas perangkat bekerja.';
      } else if (vaultRes.error && !vaultRes.data) {
        vaultWarning = vaultRes.error;
      }
      vaultMap = vaultRes.data || {};
    }

    const shareToken = session.paymentHub?.shareToken;
    const hasValidHub = Boolean(ownerUid && shareToken && isValidShareTokenFormat(shareToken));
    const rtdbBase = (cachedActiveRtdbUrl || rtdbDatabaseUrl).replace(/\/+$/, '');

    // Also inspect published payment_hubs/{shareToken}.receiptsMeta when hub is active
    const hubMetaHasImageMap = new Map<string, boolean>();
    if (hasValidHub && typeof fetch === 'function' && idToken) {
      try {
        const appCheckToken = await getOptionalAppCheckToken().catch(() => null);
        const hubDoc = await firestoreRestGetDoc({
          collectionId: PAYMENT_HUBS_COLLECTION,
          docId: shareToken!,
          idToken,
          appCheckToken,
          timeoutMs: 6000,
          stageLabel: 'memeriksa metadata foto struk Payment Hub',
        }).catch(() => null);
        const rawMeta = hubDoc?.fields?.receiptsMeta
          ? fromFirestoreRestValue(hubDoc.fields.receiptsMeta)
          : null;
        if (Array.isArray(rawMeta)) {
          for (const entry of rawMeta) {
            if (entry && typeof entry.receiptId === 'string') {
              hubMetaHasImageMap.set(entry.receiptId, Boolean(entry.hasImage));
            }
          }
        }
      } catch {}
    }

    const items = await runWithBoundedConcurrency(receipts, 3, async (rec, idx) => {
      const storageRecId = getHubReceiptStorageId(rec.id, idx);
      const name = rec.name || rec.merchantName || `Struk ${idx + 1}`;
      const processedEligible = isReceiptProcessedScanEligible(rec);

      const { primaryBlob, originalBlob } = await resolveLocalReceiptBlobs(rec, storageRecId, {
        strictProcessedPrimaryOnly: true,
      });
      const hasLocalPrimary = Boolean(primaryBlob);
      const hasLocalOriginal = Boolean(originalBlob);

      const vaultEntries = findReceiptEntriesInOwnerVault(vaultMap, rec, idx);
      let hasCloudPrimary = Boolean(vaultEntries.primary);
      const hasCloudOriginal = Boolean(vaultEntries.orig);

      let hasHubPrimary = false;
      const hasHubOriginal = false;

      if (hasValidHub && rtdbBase && processedEligible) {
        try {
          const hubPrimary = await rtdbRestGetJson<{ dataUrl?: string }>({
            rtdbBaseUrl: rtdbBase,
            path: `hub_receipts/${ownerUid}/${shareToken}/${storageRecId}`,
            idToken,
            timeoutMs: 4500,
            stageLabel: 'periksa foto Payment Hub',
          });
          hasHubPrimary = Boolean(parseReceiptImagePayload(hubPrimary));
        } catch {}
        if (hasHubPrimary && !hasCloudPrimary) {
          hasCloudPrimary = true;
        }
      }

      const expectsImage = Boolean(
        rec.hasReceiptImage ||
          rec.imageUrl ||
          hasLocalPrimary ||
          hasLocalOriginal ||
          hasCloudPrimary ||
          hasCloudOriginal ||
          hasHubPrimary
      );

      if (!expectsImage) {
        return {
          receiptId: rec.id,
          storageRecId,
          name,
          hasReceiptImage: false,
          hasLocalPrimary: false,
          hasLocalOriginal: false,
          hasCloudPrimary: false,
          hasCloudOriginal: false,
          hasHubPrimary: false,
          hasHubOriginal: false,
          hubReceiptMetaHasImage: hubMetaHasImageMap.get(storageRecId),
          needsHubSync: false,
          status: 'no_image' as OwnerReceiptCloudStatus,
        };
      }

      const hubReceiptMetaHasImage = hubMetaHasImageMap.has(storageRecId)
        ? hubMetaHasImageMap.get(storageRecId)
        : undefined;
      const anyProcessedSource = hasLocalPrimary || hasCloudPrimary;
      const needsHubSync = Boolean(
        hasValidHub &&
          processedEligible &&
          anyProcessedSource &&
          (!hasHubPrimary || hubReceiptMetaHasImage === false)
      );

      let status: OwnerReceiptCloudStatus;
      if (hasCloudPrimary || hasCloudOriginal) {
        status = 'synced_cloud';
      } else if (hasLocalPrimary || hasLocalOriginal) {
        status = 'local_ready';
      } else if (!isGoogleOwner) {
        status = 'offline_or_unauth';
      } else {
        status = 'missing_cloud_and_local';
      }

      return {
        receiptId: rec.id,
        storageRecId,
        name,
        hasReceiptImage: true,
        hasLocalPrimary,
        hasLocalOriginal,
        hasCloudPrimary,
        hasCloudOriginal,
        hasHubPrimary,
        hasHubOriginal,
        hubReceiptMetaHasImage,
        needsHubSync,
        status,
      };
    });

    return { items, permissionDenied, warning: vaultWarning };
  },

  async syncHubReceiptsToExistingHub(session: BillSession): Promise<HubReceiptsRepairResult> {
    const emptyRes: HubReceiptsRepairResult = {
      syncedReceiptIds: [],
      repairedMetaCount: 0,
      warnings: [],
      missingMediaReceipts: [],
    };
    const user = FirebaseService.getCurrentUser();
    const shareToken = session.paymentHub?.shareToken;
    if (!user || user.isAnonymous || !shareToken || !isValidShareTokenFormat(shareToken)) {
      return emptyRes;
    }
    if ((session.receipts || []).length === 0) {
      return emptyRes;
    }

    const lockKey = `${session.id}:${shareToken}`;
    const existing = inFlightHubReceiptRepairs.get(lockKey);
    if (existing) return existing;

    const runPromise = (async (): Promise<HubReceiptsRepairResult> => {
      const [idToken, appCheckToken] = await Promise.all([
        FirebaseService.getIdToken().catch(() => null),
        getOptionalAppCheckToken().catch(() => null),
      ]);
      if (!idToken) {
        return {
          ...emptyRes,
          warnings: ['Sesi login Google pemilik diperlukan untuk menyinkronkan foto ke Payment Hub.'],
        };
      }

      const rtdbRes = await syncHubRegistryAndReceiptsToRtdb(
        session,
        user.uid,
        shareToken,
        Boolean(session.paymentHub?.isActive ?? true),
        undefined,
        idToken,
        { forceHubWrite: true }
      );

      const now = Date.now();
      const receipts = (session.receipts || []).slice(0, 15);
      const syncedReceiptIds: string[] = [];
      receipts.forEach((rec, idx) => {
        const storageRecId = getHubReceiptStorageId(rec.id, idx);
        if (rtdbRes.imageMap.get(rec.id) || rtdbRes.imageMap.get(storageRecId)) {
          syncedReceiptIds.push(rec.id);
        }
      });

      // Patch ONLY receiptsMeta + updatedAt on payment_hubs/{shareToken} so totals, statuses, and methods stay untouched
      let repairedMetaCount = 0;
      if (typeof fetch === 'function') {
        try {
          const hubDoc = await firestoreRestGetDoc({
            collectionId: PAYMENT_HUBS_COLLECTION,
            docId: shareToken,
            idToken,
            appCheckToken,
            timeoutMs: 8000,
            stageLabel: 'memeriksa metadata struk Payment Hub',
          });
          if (hubDoc) {
            const rawMeta = hubDoc.fields?.receiptsMeta
              ? fromFirestoreRestValue(hubDoc.fields.receiptsMeta)
              : null;
            const existingMetaMap = new Map<string, PublicHubReceiptMeta>();
            if (Array.isArray(rawMeta)) {
              for (const item of rawMeta) {
                if (item && typeof item.receiptId === 'string') {
                  existingMetaMap.set(item.receiptId, item as PublicHubReceiptMeta);
                }
              }
            }

            const nextReceiptsMeta: PublicHubReceiptMeta[] = receipts.map((r, idx) => {
              const storageRecId = getHubReceiptStorageId(r.id, idx);
              const prev = existingMetaMap.get(storageRecId);
              const resolvedHasImage = Boolean(
                rtdbRes.imageMap.get(r.id) ||
                  rtdbRes.imageMap.get(storageRecId) ||
                  prev?.hasImage
              );
              if (!prev || Boolean(prev.hasImage) !== resolvedHasImage) {
                repairedMetaCount += 1;
              }
              return {
                receiptId: storageRecId,
                name: boundedStr(prev?.name || r.name || r.merchantName, 'Struk', 160),
                merchantName: boundedStr(
                  prev?.merchantName || r.merchantName || r.name,
                  'Merchant',
                  160
                ),
                date: boundedStr(
                  prev?.date || r.date || session.date,
                  new Date(now).toISOString().slice(0, 10),
                  40
                ),
                grandTotal: finiteRoundedNonNeg(prev?.grandTotal ?? r.grandTotal ?? 0),
                hasImage: resolvedHasImage,
              };
            });

            if (repairedMetaCount > 0 || !Array.isArray(rawMeta) || rtdbRes.wroteHubCount > 0) {
              await firestoreRestPatchDocFields({
                docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken],
                fields: {
                  receiptsMeta: toFirestoreRestValue(nextReceiptsMeta),
                  updatedAt: { integerValue: String(Math.trunc(now)) },
                },
                updateMaskPaths: ['receiptsMeta', 'updatedAt'],
                idToken,
                appCheckToken,
                timeoutMs: 8000,
                requireExists: true,
                stageLabel: 'memperbarui status foto struk di Payment Hub',
              });
            }
          }
        } catch (err: any) {
          rtdbRes.warnings.push(
            formatPaymentHubError(err, 'Memperbarui metadata foto struk Payment Hub')
          );
        }
      }

      // Repair missing hasReceiptImage flags in session.receipts locally if images were discovered
      let updatedSession: BillSession | undefined;
      const repairedSessionReceipts = (session.receipts || []).map((rec, idx) => {
        const storageRecId = getHubReceiptStorageId(rec.id, idx);
        const foundImg = Boolean(
          rtdbRes.imageMap.get(rec.id) || rtdbRes.imageMap.get(storageRecId)
        );
        return foundImg && !rec.hasReceiptImage ? { ...rec, hasReceiptImage: true } : rec;
      });
      const receiptFlagsChanged = repairedSessionReceipts.some(
        (r, idx) => r.hasReceiptImage !== (session.receipts || [])[idx]?.hasReceiptImage
      );
      if (receiptFlagsChanged) {
        updatedSession = {
          ...session,
          receipts: repairedSessionReceipts,
          updatedAt: now,
        };
      }

      return {
        syncedReceiptIds,
        repairedMetaCount,
        updatedSession,
        warnings: rtdbRes.warnings,
        missingMediaReceipts: rtdbRes.missingMediaReceipts,
      };
    })();

    inFlightHubReceiptRepairs.set(lockKey, runPromise);
    try {
      return await runPromise;
    } finally {
      if (inFlightHubReceiptRepairs.get(lockKey) === runPromise) {
        inFlightHubReceiptRepairs.delete(lockKey);
      }
    }
  },

  async resolveOwnerReceiptImage(params: {
    ownerUid?: string;
    sessionId?: string;
    receiptId: string;
    receiptIndex?: number;
    shareToken?: string;
    variant?: 'primary' | 'original';
    forceCloudRefresh?: boolean;
    strictProcessedOnly?: boolean;
  }): Promise<{
    dataUrl: string | null;
    source: 'local' | 'owner_cloud' | 'hub_cloud' | 'none';
    permissionDenied?: boolean;
    error?: string;
  }> {
    const variant = params.variant === 'original' ? 'original' : 'primary';
    const strictProcessedOnly = Boolean(params.strictProcessedOnly && variant === 'primary');
    const receiptId = String(params.receiptId || '').trim();
    if (!receiptId) return { dataUrl: null, source: 'none' };

    const storageRecId = getHubReceiptStorageId(receiptId, params.receiptIndex ?? 0);
    const candidateKeys = Array.from(
      new Set([
        storageRecId,
        ...(getHubReceiptStorageId(receiptId, 0) !== storageRecId
          ? [getHubReceiptStorageId(receiptId, 0)]
          : []),
      ])
    );

    if (!params.forceCloudRefresh) {
      if (variant === 'original') {
        const localOrig =
          (await ReceiptImageStore.getOriginalReceiptImageDataUrl(receiptId).catch(() => null)) ||
          (storageRecId !== receiptId
            ? await ReceiptImageStore.getOriginalReceiptImageDataUrl(storageRecId).catch(() => null)
            : null);
        if (localOrig) return { dataUrl: localOrig, source: 'local' };
      } else {
        const localPrimary = strictProcessedOnly
          ? (await ReceiptImageStore.getStrictPrimaryReceiptImageDataUrl(receiptId).catch(() => null)) ||
            (storageRecId !== receiptId
              ? await ReceiptImageStore.getStrictPrimaryReceiptImageDataUrl(storageRecId).catch(() => null)
              : null)
          : (await ReceiptImageStore.getReceiptImageDataUrl(receiptId).catch(() => null)) ||
            (storageRecId !== receiptId
              ? await ReceiptImageStore.getReceiptImageDataUrl(storageRecId).catch(() => null)
              : null);
        if (localPrimary) return { dataUrl: localPrimary, source: 'local' };
      }
    }

    const currentUser = FirebaseService.getCurrentUser();
    const resolvedOwnerUid =
      currentUser && !currentUser.isAnonymous
        ? currentUser.uid
        : params.ownerUid || '';
    const idToken =
      currentUser && !currentUser.isAnonymous
        ? await FirebaseService.getIdToken().catch(() => null)
        : null;

    let permissionDenied = false;

    // 1. Try owner_receipts/{ownerUid}/{sessionKey} via canonical keys AND sourceReceiptId match
    if (resolvedOwnerUid && params.sessionId && idToken) {
      const sessionKey = getOwnerReceiptSessionKey(params.sessionId);
      const vaultRes = await readOwnerVaultSessionMap({
        ownerUid: resolvedOwnerUid,
        sessionId: params.sessionId,
        idToken,
      });
      if (vaultRes.permissionDenied) {
        permissionDenied = true;
      } else if (vaultRes.data) {
        const matched = findReceiptEntriesInOwnerVault(
          vaultRes.data,
          { id: receiptId },
          params.receiptIndex ?? 0
        );
        const chosen =
          variant === 'original'
            ? matched.orig
            : strictProcessedOnly
              ? matched.primary
              : matched.primary || matched.orig;
        if (chosen) {
          // Hydrate BOTH primary and distinct _orig locally when available so secondary devices
          // (like iPad) retain _orig internally for Owner inspection & rescanning
          const primaryToCache =
            matched.primary?.dataUrl || (!strictProcessedOnly && variant === 'primary' ? chosen.dataUrl : null);
          const origToCache =
            matched.orig?.dataUrl && matched.orig.dataUrl !== primaryToCache
              ? matched.orig.dataUrl
              : variant === 'original'
                ? chosen.dataUrl
                : null;
          await ReceiptImageStore.cacheReceiptDataUrlPair(
            receiptId,
            primaryToCache,
            origToCache
          ).catch(() => {});
          const targetKey =
            variant === 'original'
              ? matched.origKey || getOriginalReceiptImageKey(storageRecId)
              : matched.primaryKey || storageRecId;
          setBoundedCache(
            receiptImageCache,
            `owner:${resolvedOwnerUid}:${sessionKey}:${targetKey}`,
            chosen.dataUrl
          );
          return { dataUrl: chosen.dataUrl, source: 'owner_cloud' };
        }
      }
    }

    // 2. Fallback: hub_receipts/{ownerUid}/{shareToken}/{key} (processed primary only; public Hub never serves _orig)
    if (variant === 'primary' && resolvedOwnerUid && params.shareToken && isValidShareTokenFormat(params.shareToken)) {
      for (const key of candidateKeys) {
        const hubDataUrl = await this.fetchPublicReceiptImageDataUrl(
          resolvedOwnerUid,
          params.shareToken,
          key,
          undefined,
          'primary'
        ).catch(() => '');
        if (hubDataUrl && hubDataUrl.startsWith('data:image/jpeg;base64,')) {
          await ReceiptImageStore.cacheReceiptDataUrlPair(
            receiptId,
            hubDataUrl,
            null
          ).catch(() => {});

          if (currentUser && !currentUser.isAnonymous && params.sessionId && idToken && !permissionDenied) {
            const sessionKey = getOwnerReceiptSessionKey(params.sessionId);
            writeRtdbJsonFast({
              path: `owner_receipts/${currentUser.uid}/${sessionKey}/${key}`,
              payload: buildOwnerReceiptPayload({
                receiptId: key,
                sessionId: sessionKey,
                ownerUid: currentUser.uid,
                sourceReceiptId: receiptId,
                isOriginal: false,
                dataUrl: hubDataUrl,
              }),
              idToken,
              timeoutMs: 7000,
              stageLabel: 'backfill hasil scan struk ke arsip cloud',
            }).catch(() => {});
          }
          return { dataUrl: hubDataUrl, source: 'hub_cloud' };
        }
      }
    }

    return {
      dataUrl: null,
      source: 'none',
      permissionDenied,
      error: permissionDenied
        ? 'Izin RTDB owner_receipts belum dipublikasikan di Firebase Console.'
        : undefined,
    };
  },

  async fetchOwnerReceiptImageDataUrl(params: {
    ownerUid?: string;
    sessionId?: string;
    receiptId: string;
    receiptIndex?: number;
    shareToken?: string;
    variant?: 'primary' | 'original';
    forceCloudRefresh?: boolean;
  }): Promise<string | null> {
    const res = await this.resolveOwnerReceiptImage(params);
    return res.dataUrl;
  },

  // Public one-shot lightweight pointer map for which members have transfer proofs (never downloads image blobs)
  async fetchPublicProofRefsForHub(
    ownerUid: string,
    shareToken: string
  ): Promise<Record<string, PublicProofRef>> {
    if (!ownerUid || !isValidShareTokenFormat(shareToken)) {
      return {};
    }
    try {
      await resolveActiveRtdb();
      const rtdbBase = (cachedActiveRtdbUrl || rtdbDatabaseUrl).replace(/\/+$/, '');
      const path = `hub_proof_refs/${ownerUid}/${shareToken}`;

      if (typeof fetch === 'function' && rtdbBase) {
        try {
          const raw = await rtdbRestGetJson<Record<string, any>>({
            rtdbBaseUrl: rtdbBase,
            path,
            timeoutMs: 6000,
            stageLabel: 'memeriksa status bukti pembayaran',
          });
          return normalizePublicProofRefsMap(raw);
        } catch (restErr: any) {
          if (restErr?.code === 'PERMISSION_DENIED' || restErr?.code === 'rtdb/not-found') {
            return {};
          }
        }
      }

      const activeRtdb = await resolveActiveRtdb();
      const snap = await withTimeout(
        rtdbGet(rtdbRef(activeRtdb, path)),
        6000,
        'memeriksa status bukti pembayaran'
      );
      if (!snap.exists()) return {};
      return normalizePublicProofRefsMap(snap.val());
    } catch {
      return {};
    }
  },

  // Real-time lightweight pointer stream for hub_proof_refs (zero image blobs; drives live verification counts)
  subscribeHubProofRefs(
    ownerUid: string,
    shareToken: string,
    onRefs: (refs: Record<string, PublicProofRef>) => void
  ): () => void {
    if (!ownerUid || !isValidShareTokenFormat(shareToken)) {
      onRefs({});
      return () => {};
    }
    let destroyed = false;
    let unsubscribeRtdb: (() => void) | undefined;

    resolveActiveRtdb()
      .then((activeRtdb) => {
        if (destroyed) return;
        const refsRoot = rtdbRef(activeRtdb, `hub_proof_refs/${ownerUid}/${shareToken}`);
        unsubscribeRtdb = rtdbOnValue(
          refsRoot,
          (snap) => {
            if (destroyed) return;
            const raw = snap.exists() ? snap.val() : null;
            onRefs(normalizePublicProofRefsMap(raw));
          },
          () => {
            if (!destroyed) {
              // Fall back gracefully without breaking public hub view
              void this.fetchPublicProofRefsForHub(ownerUid, shareToken).then((refs) => {
                if (!destroyed) onRefs(refs);
              });
            }
          }
        );
      })
      .catch(() => {});

    return () => {
      destroyed = true;
      if (unsubscribeRtdb) unsubscribeRtdb();
    };
  },

  // On-demand single-leaf RTDB read of ONLY imageDataUrl when visitor clicks "Lihat Bukti Pembayaran"
  async fetchPublicMemberProofImageDataUrl(
    ownerUid: string,
    shareToken: string,
    memberId: string,
    proofRef: Pick<PublicProofRef, 'proofId' | 'visitorUid' | 'slotId'>
  ): Promise<string> {
    if (
      !ownerUid ||
      !isValidShareTokenFormat(shareToken) ||
      !memberId ||
      !proofRef?.proofId ||
      !proofRef?.visitorUid ||
      !proofRef?.slotId
    ) {
      throw new Error('Referensi bukti pembayaran tidak lengkap.');
    }

    const cacheKey = `${ownerUid}:${shareToken}:${proofRef.proofId}`;
    const cached = proofImageCache.get(cacheKey);
    if (cached && cached.startsWith('data:image/jpeg;base64,')) {
      return cached;
    }

    const activeRtdb = await resolveRtdbForPublicCaller().catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Bukti pembayaran'));
    });
    const rtdbBase = (cachedActiveRtdbUrl || rtdbDatabaseUrl).replace(/\/+$/, '');
    const leafPath = `hub_proofs/${ownerUid}/${shareToken}/${memberId}/${proofRef.visitorUid}/${proofRef.slotId}/imageDataUrl`;

    let dataUrl = '';
    let restResolved = false;
    const idToken = await FirebaseService.getAuthIdToken().catch(() => null);

    if (typeof fetch === 'function' && rtdbBase && idToken) {
      try {
        const res = await rtdbRestGetJson<string>({
          rtdbBaseUrl: rtdbBase,
          path: leafPath,
          idToken,
          timeoutMs: 10000,
          stageLabel: 'memuat gambar bukti pembayaran',
        });
        if (typeof res === 'string') {
          dataUrl = res;
        }
        restResolved = true;
      } catch (restErr: any) {
        if (restErr?.code === 'PERMISSION_DENIED') {
          throw new Error(formatPaymentHubError(restErr, 'Bukti pembayaran'));
        }
      }
    }

    if (!restResolved) {
      const leafRef = rtdbRef(activeRtdb, leafPath);
      const snap = await withTimeout(
        rtdbGet(leafRef),
        10000,
        'memuat gambar bukti pembayaran'
      ).catch((err) => {
        throw new Error(formatPaymentHubError(err, 'Bukti pembayaran'));
      });
      if (!snap.exists()) {
        throw new Error('Bukti pembayaran belum tersedia atau telah dihapus.');
      }
      const val = snap.val();
      dataUrl = typeof val === 'string' ? val : '';
    }

    if (!dataUrl || !dataUrl.startsWith('data:image/jpeg;base64,')) {
      throw new Error('Bukti pembayaran tidak ditemukan atau format gambar tidak valid.');
    }

    setBoundedCache(proofImageCache, cacheKey, dataUrl);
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
    reuseSlot?: { slotId: string; proofId: string } | null;
  }): Promise<TransferProofSubmission> {
    const { shareToken, ownerUid, sessionId, memberId, memberName, file, senderNote, reuseSlot } = params;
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
    const visitorToken = await withTimeout(
      visitorUser.getIdToken(false),
      10000,
      'verifikasi token pengunjung'
    ).catch(() => null);

    const activeRtdb = await resolveRtdbForPublicCaller().catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Realtime Database'));
    });
    const rtdbBase = (cachedActiveRtdbUrl || rtdbDatabaseUrl).replace(/\/+$/, '');
    const visitorSlotsPath = `hub_proofs/${ownerUid}/${shareToken}/${memberId}/${visitorUid}`;

    let existingSlots: Record<string, any> = {};
    let readSlotsViaRest = false;
    if (typeof fetch === 'function' && rtdbBase && visitorToken) {
      try {
        const restSlots = await rtdbRestGetJson<Record<string, any>>({
          rtdbBaseUrl: rtdbBase,
          path: visitorSlotsPath,
          idToken: visitorToken,
          timeoutMs: 8000,
          stageLabel: 'memeriksa kuota upload pengunjung',
        });
        existingSlots = restSlots && typeof restSlots === 'object' ? restSlots : {};
        readSlotsViaRest = true;
      } catch (restErr: any) {
        if (restErr?.isDefinitiveRuleOrAuthError || isRtdbPermissionDeniedError(restErr)) {
          throw new Error(formatPaymentHubError(restErr, 'Memeriksa slot bukti'));
        }
      }
    }

    if (!readSlotsViaRest) {
      const visitorSlotsRef = rtdbRef(activeRtdb, visitorSlotsPath);
      const existingSlotsSnap = await withTimeout(
        rtdbGet(visitorSlotsRef),
        10000,
        'memeriksa kuota upload pengunjung'
      ).catch((err) => {
        throw new Error(formatPaymentHubError(err, 'Memeriksa slot bukti'));
      });
      existingSlots = existingSlotsSnap.exists() ? existingSlotsSnap.val() || {} : {};
    }

    const canReuseGivenSlot = Boolean(
      reuseSlot?.slotId &&
        reuseSlot?.proofId &&
        (PROOF_SLOTS as readonly string[]).includes(reuseSlot.slotId) &&
        (!existingSlots[reuseSlot.slotId] ||
          (existingSlots[reuseSlot.slotId]?.proofId === reuseSlot.proofId &&
            existingSlots[reuseSlot.slotId]?.status === 'pending_review'))
    );

    const freeSlotId = canReuseGivenSlot
      ? reuseSlot!.slotId
      : PROOF_SLOTS.find((slot) => !existingSlots[slot]);

    if (!freeSlotId) {
      throw new Error(
        'Batas maksimum 3 upload bukti untuk sesi browser ini telah tercapai. Hubungi Payer atau pemilik tagihan jika perlu mengirim ulang.'
      );
    }

    const proofId = canReuseGivenSlot ? reuseSlot!.proofId : generateProofId();
    if (existingSlots[freeSlotId]?.proofId === proofId) {
      // Idempotent retry: already safely committed on RTDB during previous network blip
      const existingItem = existingSlots[freeSlotId] as TransferProofSubmission;
      await writePublicProofRefBestEffort({
        ownerUid,
        shareToken,
        memberId,
        proofRef: buildPublicProofRefPayload({
          proofId,
          visitorUid,
          slotId: freeSlotId,
          status: existingItem.status || 'pending_review',
          submittedAt: existingItem.submittedAt || Date.now(),
        }),
        idToken: visitorToken,
      });
      setBoundedCache(proofImageCache, `${ownerUid}:${shareToken}:${proofId}`, dataUrl);
      return normalizeStaleProofAiState({
        ...existingItem,
        memberId: existingItem.memberId || memberId,
        visitorUid: existingItem.visitorUid || visitorUid,
        slotId: existingItem.slotId || freeSlotId,
      });
    }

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

    const slotPath = `${visitorSlotsPath}/${freeSlotId}`;
    const retrySlot = { slotId: freeSlotId, proofId };
    let writtenViaRest = false;
    if (typeof fetch === 'function' && rtdbBase && visitorToken) {
      try {
        await rtdbRestSetJson({
          rtdbBaseUrl: rtdbBase,
          path: slotPath,
          payload: proofPayload,
          idToken: visitorToken,
          timeoutMs: 12000,
          stageLabel: 'mengirim bukti transfer',
        });
        writtenViaRest = true;
      } catch (restErr: any) {
        if (restErr?.isDefinitiveRuleOrAuthError || isRtdbPermissionDeniedError(restErr)) {
          const wrapped: any = new Error(formatPaymentHubError(restErr, 'Mengirim bukti transfer'));
          wrapped.retrySlot = retrySlot;
          throw wrapped;
        }
      }
    }

    if (!writtenViaRest) {
      const slotRef = rtdbRef(activeRtdb, slotPath);
      await withTimeout(rtdbSet(slotRef, proofPayload), 15000, 'mengirim bukti transfer').catch((err) => {
        const wrapped: any = new Error(formatPaymentHubError(err, 'Mengirim bukti transfer'));
        wrapped.retrySlot = retrySlot;
        throw wrapped;
      });
    }

    const refPayload = buildPublicProofRefPayload({
      proofId,
      visitorUid,
      slotId: freeSlotId,
      status: 'pending_review',
      submittedAt: proofPayload.submittedAt,
    });
    await writePublicProofRefBestEffort({
      ownerUid,
      shareToken,
      memberId,
      proofRef: refPayload,
      idToken: visitorToken,
    });

    setBoundedCache(proofImageCache, `${ownerUid}:${shareToken}:${proofId}`, dataUrl);
    return proofPayload;
  },

  // One-shot read of the visitor's own latest uploaded proof for the selected member (ONLY if already signed in; never triggers signInAnonymously passively)
  async fetchVisitorLatestProofForMember(
    ownerUid: string,
    shareToken: string,
    memberId: string,
    uidOverride?: string | null
  ): Promise<TransferProofSubmission | null> {
    const currentUser = FirebaseService.getPublicHubAuthUser();
    const targetUid = uidOverride || currentUser?.uid || '';
    if (!targetUid || !ownerUid || !shareToken || !memberId) {
      return null;
    }

    const visitorSlotsPath = `hub_proofs/${ownerUid}/${shareToken}/${memberId}/${targetUid}`;
    await resolveActiveRtdb().catch(() => null);
    const rtdbBase = (cachedActiveRtdbUrl || rtdbDatabaseUrl).replace(/\/+$/, '');
    const idToken = currentUser ? await currentUser.getIdToken(false).catch(() => null) : null;

    let rawSlots: Record<string, any> | null = null;
    if (typeof fetch === 'function' && rtdbBase && idToken) {
      rawSlots = await rtdbRestGetJson<Record<string, any>>({
        rtdbBaseUrl: rtdbBase,
        path: visitorSlotsPath,
        idToken,
        timeoutMs: 7000,
        stageLabel: 'memeriksa bukti transfer sebelumnya',
      }).catch(() => null);
    }

    if (!rawSlots) {
      const activeRtdb = await resolveRtdbForPublicCaller().catch(() => null);
      if (!activeRtdb) return null;
      const visitorSlotsRef = rtdbRef(activeRtdb, visitorSlotsPath);
      const snap = await withTimeout(
        rtdbGet(visitorSlotsRef),
        8000,
        'memeriksa bukti transfer sebelumnya'
      ).catch(() => null);
      if (snap && snap.exists()) {
        rawSlots = snap.val();
      }
    }

    if (!rawSlots || typeof rawSlots !== 'object') return null;

    const list: TransferProofSubmission[] = [];
    for (const [slotId, item] of Object.entries(rawSlots as Record<string, any>)) {
      if (!item || typeof item !== 'object' || !item.proofId) continue;
      let parsedReport: ProofVerificationReport | null = null;
      if (typeof item.verificationReportJson === 'string' && item.verificationReportJson.trim()) {
        try {
          parsedReport = JSON.parse(item.verificationReportJson) as ProofVerificationReport;
        } catch {}
      }
      list.push(
        normalizeStaleProofAiState({
          ...(item as TransferProofSubmission),
          memberId: item.memberId || memberId,
          visitorUid: item.visitorUid || targetUid,
          slotId: item.slotId || slotId,
          aiHintStatus: item.aiHintStatus || 'not_requested',
          verificationReport: parsedReport || item.verificationReport || null,
        })
      );
    }

    if (list.length === 0) return null;
    list.sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0));
    return list[0];
  },

  // Real-time subscription to the visitor's own uploaded proofs for the selected member (passive auth; never triggers signInAnonymously)
  subscribeVisitorLatestProofForMember(
    ownerUid: string,
    shareToken: string,
    memberId: string,
    visitorUidOverride: string | null | undefined,
    onProof: (proof: TransferProofSubmission | null, allProofs?: TransferProofSubmission[]) => void
  ): () => void {
    if (!ownerUid || !isValidShareTokenFormat(shareToken) || !memberId) {
      return () => {};
    }

    let destroyed = false;
    let unsubscribeRtdb: (() => void) | undefined;
    let unsubscribeAuth: (() => void) | undefined;
    let attachedUid = '';

    const attachForUid = (uid: string) => {
      if (destroyed || !uid || uid === attachedUid) return;
      attachedUid = uid;
      if (unsubscribeRtdb) {
        unsubscribeRtdb();
        unsubscribeRtdb = undefined;
      }

      void this.fetchVisitorLatestProofForMember(ownerUid, shareToken, memberId, uid)
        .then((initialProof) => {
          if (!destroyed && initialProof) {
            onProof(initialProof);
          }
        })
        .catch(() => {});

      resolveRtdbForPublicCaller()
        .then((activeRtdb) => {
          if (destroyed || attachedUid !== uid) return;
          const visitorSlotsRef = rtdbRef(
            activeRtdb,
            `hub_proofs/${ownerUid}/${shareToken}/${memberId}/${uid}`
          );
          unsubscribeRtdb = rtdbOnValue(
            visitorSlotsRef,
            (snap) => {
              if (destroyed) return;
              if (!snap.exists()) {
                onProof(null);
                return;
              }
              const rawSlots = snap.val();
              if (!rawSlots || typeof rawSlots !== 'object') {
                onProof(null);
                return;
              }
              const list: TransferProofSubmission[] = [];
              for (const [slotId, item] of Object.entries(rawSlots as Record<string, any>)) {
                if (!item || typeof item !== 'object' || !item.proofId) continue;
                let parsedReport: ProofVerificationReport | null = null;
                if (typeof item.verificationReportJson === 'string' && item.verificationReportJson.trim()) {
                  try {
                    parsedReport = JSON.parse(item.verificationReportJson) as ProofVerificationReport;
                  } catch {}
                }
                list.push(
                  normalizeStaleProofAiState({
                    ...(item as TransferProofSubmission),
                    memberId: item.memberId || memberId,
                    visitorUid: item.visitorUid || uid,
                    slotId: item.slotId || slotId,
                    aiHintStatus: item.aiHintStatus || 'not_requested',
                    verificationReport: parsedReport || item.verificationReport || null,
                  })
                );
              }
              if (list.length === 0) {
                onProof(null);
                return;
              }
              list.sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0));
              onProof(list[0], list);
            },
            () => {}
          );
        })
        .catch(() => {});
    };

    const initialUid = visitorUidOverride || FirebaseService.getPublicHubAuthUser()?.uid || '';
    if (initialUid) {
      attachForUid(initialUid);
    }
    if (!visitorUidOverride) {
      try {
        unsubscribeAuth = FirebaseService.subscribePublicHubAuth((u) => {
          if (u?.uid) {
            attachForUid(u.uid);
          }
        });
      } catch {}
    }

    return () => {
      destroyed = true;
      if (unsubscribeAuth) unsubscribeAuth();
      if (unsubscribeRtdb) unsubscribeRtdb();
    };
  },

  // Zero-AI HMAC verification call from NanSplit owner to confirm visitor-persisted verificationReportJson wasn't tampered
  async verifyStoredProofReport(proof: TransferProofSubmission): Promise<boolean> {
    if (
      !proof?.proofId ||
      !proof?.shareToken ||
      !proof?.sessionId ||
      !proof?.ownerUid ||
      !proof?.memberId ||
      !proof?.payloadSha256 ||
      !proof?.verificationReportJson ||
      !proof?.reportSignature ||
      !/^[a-f0-9]{64}$/.test(proof.reportSignature)
    ) {
      return false;
    }

    const headers = await getOwnerAuthHeaders({ 'Content-Type': 'application/json' });
    const resp = await fetchWithTimeout(
      '/api/payment-hub/verify-proof-report',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          proofId: proof.proofId,
          shareToken: proof.shareToken,
          sessionId: proof.sessionId,
          ownerUid: proof.ownerUid,
          memberId: proof.memberId,
          payloadSha256: proof.payloadSha256,
          verificationReportJson: proof.verificationReportJson,
          reportSignature: proof.reportSignature,
        }),
      },
      10000,
      'verifikasi tanda tangan laporan bukti'
    );

    if (!resp.ok) return false;
    const data = await resp.json().catch(() => null);
    return Boolean(data?.success && data?.valid === true);
  },

  // Visitor: immediate automatic read-only AI proof inspection right after RTDB upload.
  // Persists the canonical verificationReportJson + reportSignature + aiHint to RTDB as single source of truth
  // so NanSplit consumes it directly without calling Gemini a second time.
  async verifyVisitorUploadedProof(params: {
    shareToken: string;
    proof: TransferProofSubmission;
    hub: PublicPaymentHubSummary;
    memberDetail: PublicMemberPaymentDetail;
  }): Promise<{
    report: ProofVerificationReport;
    aiHint: TransferProofAiHint | null;
    verificationReportJson: string | null;
    reportSignature: string | null;
  }> {
    const { shareToken, proof, hub, memberDetail } = params;
    const jobKey = `visitor:${proof.ownerUid}:${shareToken}:${proof.proofId}`;
    const inFlight = inFlightAiProofJobs.get(jobKey);
    if (inFlight) {
      return inFlight;
    }

    if (proof.aiHintStatus === 'available' && proof.verificationReport) {
      return {
        report: proof.verificationReport,
        aiHint: proof.aiHint || null,
        verificationReportJson: proof.verificationReportJson || null,
        reportSignature: proof.reportSignature || null,
      };
    }

    const task = (async () => {
      const imageBase64 = proof.imageDataUrl || '';
      if (!imageBase64.startsWith('data:image/jpeg;base64,')) {
        throw new Error('Gambar bukti transfer tidak tersedia untuk diperiksa AI.');
      }

      const receiptDates = Array.from(
        new Set(
          (hub.receiptsMeta || [])
            .map((r) => (typeof r.date === 'string' ? r.date.trim() : ''))
            .filter(Boolean)
        )
      );
      const billDates = Array.from(
        new Set(
          [hub.date, ...receiptDates]
            .map((d) => (typeof d === 'string' ? d.trim() : ''))
            .filter(Boolean)
        )
      );

      const persistVisitorAiPatchToRtdb = async (patch: Record<string, any>) => {
        try {
          const activeRtdb = await resolveRtdbForPublicCaller();
          const rtdbPath = `hub_proofs/${proof.ownerUid}/${shareToken}/${proof.memberId}/${proof.visitorUid}/${proof.slotId}`;
          const slotRef = rtdbRef(activeRtdb, rtdbPath);
          const idToken = await FirebaseService.getAuthIdToken().catch(() => null);

          const writePatch = async (payload: Record<string, any>) => {
            if (idToken && cachedActiveRtdbUrl) {
              try {
                await rtdbRestPatchJson({
                  rtdbBaseUrl: cachedActiveRtdbUrl,
                  path: rtdbPath,
                  payload,
                  idToken,
                  timeoutMs: 8000,
                  stageLabel: 'menyimpan hasil pemeriksaan AI',
                });
                return;
              } catch (restErr: any) {
                if (restErr?.isDefinitiveRuleOrAuthError || isRtdbPermissionDeniedError(restErr)) {
                  throw restErr;
                }
              }
            }
            await withTimeout(rtdbUpdate(slotRef, payload), 10000, 'menyimpan hasil pemeriksaan AI');
          };

          const outcome = await patchProofAiMetadataWithFallback({
            fullPatch: patch,
            writePatch,
          });
          if (outcome.persisted === 'legacy') {
            console.warn(
              '[PaymentHub] Aturan RTDB belum mendukung verificationReportJson; ringkasan aiHint pengunjung tetap disimpan.'
            );
          } else if (outcome.persisted === 'none' && outcome.error) {
            console.warn(
              '[PaymentHub] Gagal menyimpan hasil AI pengunjung ke RTDB:',
              (outcome.error as any)?.message || outcome.error
            );
          }
        } catch (rtdbErr: any) {
          console.warn('[PaymentHub] Gagal menyimpan hasil AI pengunjung ke RTDB:', rtdbErr?.message || rtdbErr);
        }
      };

      const headers = await getVisitorAuthHeaders({ 'Content-Type': 'application/json' });
      const requestBody = JSON.stringify({
        proofId: proof.proofId,
        shareToken,
        sessionId: hub.sessionId,
        ownerUid: hub.ownerUid,
        memberId: proof.memberId,
        imageBase64,
        mimeType: 'image/jpeg',
        currency: hub.currency || 'IDR',
        expectedAmount: Math.max(0, Math.round(memberDetail.finalTotal || 0)),
        userConsented: true,
        context: {
          memberName: memberDetail.memberName || proof.memberName,
          sessionName: hub.sessionName,
          billDates,
          billCreatedAt: hub.createdAt || hub.date,
          receiptDates,
          senderNote: proof.senderNote || undefined,
          payerName: hub.payerName || undefined,
          qrisMerchantName: hub.qrisMerchantName || undefined,
          bankAccounts: hub.bankAccounts || [],
          eWallets: hub.eWallets || [],
          currentProofId: proof.proofId,
        },
      });

      await persistVisitorAiPatchToRtdb({
        aiJobState: 'analyzing',
        aiRetryCount: 0,
        aiNextRetryAt: null,
        aiLastError: null,
      });

      let data: any = {};
      let lastRespStatus = 0;
      let lastErrMsg = '';

      for (let attempt = 0; attempt <= CLIENT_AI_MAX_AUTO_RETRIES; attempt++) {
        try {
          const resp = await fetchWithTimeout(
            '/api/payment-hub/visitor-verify-proof',
            { method: 'POST', headers, body: requestBody },
            28000,
            'pemeriksaan AI bukti transfer'
          );
          lastRespStatus = resp.status;
          const rawBody = await resp.text();
          if (rawBody) {
            try {
              data = JSON.parse(rawBody);
            } catch {
              data = {};
              lastErrMsg = `Respons pemeriksaan AI tidak valid (HTTP ${resp.status}).`;
            }
          }
          if (resp.ok && data?.success && data?.verificationReport) {
            break;
          }
          const isRateLimit = resp.status === 429 || data?.errorCode === 'rate_limited';
          const isQuotaFatal = data?.errorCode === 'quota_exhausted' || data?.errorCode === 'auth' || data?.errorCode === 'missing_key';
          const retryable = !isQuotaFatal && resp.status !== 400 && resp.status !== 401 && Boolean(data?.retryable ?? (isRateLimit || resp.status >= 500));
          lastErrMsg = data?.error || `Pemeriksaan AI bukti transfer belum tersedia (HTTP ${resp.status}).`;

          if (!retryable || attempt >= CLIENT_AI_MAX_AUTO_RETRIES) {
            await persistVisitorAiPatchToRtdb({
              aiHintStatus: isRateLimit || isQuotaFatal ? 'rate_limited' : 'unavailable',
              aiLastError: lastErrMsg.slice(0, 300),
              aiJobState: 'pending_reanalysis',
              aiRetryCount: attempt + 1,
              aiNextRetryAt: null,
            });
            throw new Error(lastErrMsg);
          }

          const waitMs = Math.min(
            10000,
            Math.max(1500, Number(data?.retryAfterMs) || 1800 * Math.pow(2, attempt) + Math.floor(Math.random() * 500))
          );
          await persistVisitorAiPatchToRtdb({
            aiHintStatus: isRateLimit ? 'rate_limited' : 'unavailable',
            aiLastError: lastErrMsg.slice(0, 300),
            aiJobState: 'retrying_auto',
            aiRetryCount: attempt + 1,
            aiNextRetryAt: Date.now() + waitMs,
          });
          await new Promise((r) => setTimeout(r, waitMs));
        } catch (networkErr: any) {
          if (lastErrMsg && networkErr?.message === lastErrMsg) {
            throw networkErr;
          }
          lastErrMsg = networkErr?.message || 'Gagal terhubung ke layanan AI verifikasi bukti.';
          if (attempt >= CLIENT_AI_MAX_AUTO_RETRIES) {
            await persistVisitorAiPatchToRtdb({
              aiHintStatus: lastRespStatus === 429 ? 'rate_limited' : 'unavailable',
              aiLastError: lastErrMsg.slice(0, 300),
              aiJobState: 'pending_reanalysis',
              aiRetryCount: attempt + 1,
              aiNextRetryAt: null,
            });
            throw new Error(lastErrMsg);
          }
          const waitMs = 1800 * Math.pow(2, attempt) + Math.floor(Math.random() * 500);
          await persistVisitorAiPatchToRtdb({
            aiHintStatus: 'unavailable',
            aiLastError: lastErrMsg.slice(0, 300),
            aiJobState: 'retrying_auto',
            aiRetryCount: attempt + 1,
            aiNextRetryAt: Date.now() + waitMs,
          });
          await new Promise((r) => setTimeout(r, waitMs));
        }
      }

      const report = data.verificationReport as ProofVerificationReport;
      const sanitizedHint = sanitizeAiHintForRtdb(data.aiHint);
      const reportJson =
        typeof data.verificationReportJson === 'string' &&
        data.verificationReportJson.length > 0 &&
        data.verificationReportJson.length <= 45000
          ? data.verificationReportJson
          : null;
      const reportSignature =
        typeof data.reportSignature === 'string' && /^[a-f0-9]{64}$/.test(data.reportSignature)
          ? data.reportSignature
          : null;

      const rtdbPatch: Record<string, any> = {
        aiHintStatus: 'available',
        aiHint: sanitizedHint,
        aiLastError: null,
        aiJobState: 'completed',
        aiRetryCount: 0,
        aiNextRetryAt: null,
        ...(reportJson ? { verificationReportJson: reportJson } : {}),
        ...(reportSignature && reportJson ? { reportSignature } : {}),
      };
      await persistVisitorAiPatchToRtdb(rtdbPatch);

      await ReceiptImageStore.saveProofVerificationReport(
        proof.ownerUid,
        shareToken,
        proof.proofId,
        report
      ).catch(() => {});

      return {
        report,
        aiHint: sanitizedHint,
        verificationReportJson: reportJson,
        reportSignature,
      };
    })();

    inFlightAiProofJobs.set(jobKey, task);
    try {
      return await task;
    } finally {
      if (inFlightAiProofJobs.get(jobKey) === task) {
        inFlightAiProofJobs.delete(jobKey);
      }
    }
  },

  // Owner: normalize RTDB proofs tree in parallel with cached local reports, memoized verificationReportJson & images
  async _hydrateProofsTree(
    ownerUid: string,
    shareToken: string,
    tree: Record<string, Record<string, Record<string, TransferProofSubmission>>> | null
  ): Promise<TransferProofSubmission[]> {
    if (!tree || typeof tree !== 'object') return [];

    const rawEntries: Array<{
      memberId: string;
      visitorUid: string;
      slotId: string;
      item: TransferProofSubmission;
    }> = [];

    for (const [memberId, byVisitor] of Object.entries(tree || {})) {
      if (!byVisitor || typeof byVisitor !== 'object') continue;
      for (const [visitorUid, bySlot] of Object.entries(byVisitor)) {
        if (!bySlot || typeof bySlot !== 'object') continue;
        for (const [slotId, item] of Object.entries(bySlot)) {
          if (!item || typeof item !== 'object' || !item.proofId) continue;
          rawEntries.push({ memberId, visitorUid, slotId, item });
        }
      }
    }

    if (rawEntries.length === 0) return [];

    const savedReports = await Promise.all(
      rawEntries.map((entry) =>
        ReceiptImageStore.getProofVerificationReport(
          ownerUid,
          shareToken,
          entry.item.proofId
        ).catch(() => null)
      )
    );

    const flattened: TransferProofSubmission[] = [];
    for (let idx = 0; idx < rawEntries.length; idx++) {
      const { memberId, visitorUid, slotId, item } = rawEntries[idx];
      const savedReport = savedReports[idx];

      let rtdbParsedReport: ProofVerificationReport | null = null;
      if (typeof item.verificationReportJson === 'string' && item.verificationReportJson.trim()) {
        rtdbParsedReport = getCachedParsedReport(item.proofId, item.verificationReportJson);
      }

      let resolvedReport: ProofVerificationReport | null = item.verificationReport || null;
      if (rtdbParsedReport && savedReport) {
        if ((rtdbParsedReport.analyzedAt || 0) > (savedReport.analyzedAt || 0)) {
          resolvedReport = rtdbParsedReport;
        } else {
          resolvedReport = savedReport;
        }
      } else {
        resolvedReport = savedReport || rtdbParsedReport || resolvedReport;
      }

      if (
        resolvedReport &&
        item.status === 'approved' &&
        resolvedReport.decision === 'auto_approved_lunas' &&
        !resolvedReport.autoApprovedApplied
      ) {
        resolvedReport = {
          ...resolvedReport,
          autoApprovedApplied: true,
        };
      }

      const errKey = `${ownerUid}:${shareToken}:${item.proofId}`;
      const resolvedAiHintStatus: TransferProofSubmission['aiHintStatus'] =
        resolvedReport &&
        (!item.aiHintStatus ||
          item.aiHintStatus === 'not_requested' ||
          item.aiHintStatus === 'unavailable' ||
          item.aiHintStatus === 'rate_limited')
          ? 'available'
          : item.aiHintStatus || 'not_requested';
      const normalized: TransferProofSubmission = normalizeStaleProofAiState({
        ...item,
        memberId: item.memberId || memberId,
        visitorUid: item.visitorUid || visitorUid,
        slotId: item.slotId || slotId,
        aiHintStatus: resolvedAiHintStatus,
        aiInProgress: resolvedReport ? false : Boolean(item.aiInProgress),
        verificationReport: resolvedReport,
        verificationReportJson: item.verificationReportJson || null,
        reportSignature: item.reportSignature || null,
        aiLastError:
          !resolvedReport &&
          (resolvedAiHintStatus === 'unavailable' || resolvedAiHintStatus === 'rate_limited')
            ? item.aiLastError || proofErrorCache.get(errKey) || null
            : null,
      });
      if (normalized.imageDataUrl) {
        setBoundedCache(
          proofImageCache,
          `${ownerUid}:${shareToken}:${normalized.proofId}`,
          normalized.imageDataUrl
        );
      }
      flattened.push(normalized);
    }

    flattened.sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0));

    // Backfill lightweight /hub_proof_refs pointers for historical & active proofs (deduped in memory)
    const latestPerMember = new Map<string, TransferProofSubmission>();
    for (const p of flattened) {
      if (!latestPerMember.has(p.memberId)) {
        latestPerMember.set(p.memberId, p);
      }
    }
    for (const [mId, latest] of latestPerMember.entries()) {
      const cacheKey = `${ownerUid}:${shareToken}:${mId}`;
      const sig = `${latest.proofId}:${latest.status}`;
      if (backfilledProofRefsCache.get(cacheKey) !== sig) {
        setBoundedCache(backfilledProofRefsCache, cacheKey, sig, 200);
        void writePublicProofRefBestEffort({
          ownerUid,
          shareToken,
          memberId: mId,
          proofRef: buildPublicProofRefPayload({
            proofId: latest.proofId,
            visitorUid: latest.visitorUid,
            slotId: latest.slotId,
            status: latest.status,
            submittedAt: latest.submittedAt || Date.now(),
          }),
        });
      }
    }

    return flattened;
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
    return this._hydrateProofsTree(ownerUid, shareToken, snap.val());
  },

  // Owner: shared ref-counted RTDB subscription to incoming transfer proofs (prevents duplicate listeners across ConsolidatedBillingStep & modals)
  subscribeOwnerProofs(
    ownerUid: string,
    shareToken: string,
    onProofs: (proofs: TransferProofSubmission[]) => void,
    onError?: (message: string) => void
  ): () => void {
    const user = FirebaseService.getCurrentUser();
    if (!user || user.uid !== ownerUid || !shareToken) {
      return () => {};
    }

    const streamKey = `${ownerUid}:${shareToken}`;
    let stream = sharedOwnerProofStreams.get(streamKey);

    if (!stream) {
      stream = {
        key: streamKey,
        listeners: new Set(),
        errorListeners: new Set(),
        latestProofs: null,
        seq: 0,
        destroyed: false,
      };
      sharedOwnerProofStreams.set(streamKey, stream);

      const activeStream = stream;
      resolveActiveRtdb()
        .then((activeRtdb) => {
          if (activeStream.destroyed) return;
          const proofsRootRef = rtdbRef(activeRtdb, `hub_proofs/${ownerUid}/${shareToken}`);
          activeStream.unsubscribeRtdb = rtdbOnValue(
            proofsRootRef,
            (snap) => {
              if (activeStream.destroyed) return;
              const currentSeq = ++activeStream.seq;
              const rawTree = snap.exists() ? snap.val() : null;
              this._hydrateProofsTree(ownerUid, shareToken, rawTree)
                .then((list) => {
                  if (activeStream.destroyed || currentSeq !== activeStream.seq) return;
                  activeStream.latestProofs = list;
                  for (const listener of activeStream.listeners) {
                    try {
                      listener(list);
                    } catch {}
                  }
                })
                .catch(() => {});
            },
            (err) => {
              if (activeStream.destroyed) return;
              const errMsg = formatPaymentHubError(err, 'Memuat bukti transfer');
              for (const errListener of activeStream.errorListeners) {
                try {
                  errListener(errMsg);
                } catch {}
              }
            }
          );
        })
        .catch((err) => {
          if (activeStream.destroyed) return;
          const errMsg = formatPaymentHubError(err, 'Memuat bukti transfer');
          for (const errListener of activeStream.errorListeners) {
            try {
              errListener(errMsg);
            } catch {}
          }
        });
    }

    stream.listeners.add(onProofs);
    if (onError) {
      stream.errorListeners.add(onError);
    }

    // Immediately replay latest hydrated snapshot to newly attached subscriber (zero extra RTDB roundtrip)
    if (stream.latestProofs !== null) {
      const replay = stream.latestProofs;
      queueMicrotask(() => {
        if (!stream!.destroyed && stream!.listeners.has(onProofs)) {
          onProofs(replay);
        }
      });
    }

    let cleaned = false;
    return () => {
      if (cleaned) return;
      cleaned = true;
      stream!.listeners.delete(onProofs);
      if (onError) {
        stream!.errorListeners.delete(onError);
      }
      if (stream!.listeners.size === 0) {
        stream!.destroyed = true;
        if (stream!.unsubscribeRtdb) {
          stream!.unsubscribeRtdb();
        }
        if (sharedOwnerProofStreams.get(streamKey) === stream) {
          sharedOwnerProofStreams.delete(streamKey);
        }
      }
    };
  },

  getCachedProofImageDataUrl(proof: TransferProofSubmission): string | null {
    if (proof.imageDataUrl && proof.imageDataUrl.startsWith('data:image/jpeg;base64,')) {
      return proof.imageDataUrl;
    }
    return (
      proofImageCache.get(`${proof.ownerUid}:${proof.shareToken}:${proof.proofId}`) || null
    );
  },

  // Owner: marks proof valid/rejected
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
    const rtdbPath = `hub_proofs/${ownerUid}/${shareToken}/${proof.memberId}/${proof.visitorUid}/${proof.slotId}`;
    const patch: Record<string, any> = {
      status: decision,
      reviewedByUid: user.uid,
      reviewedAt,
      reviewNote: cleanNote,
    };

    const idToken = await FirebaseService.getIdToken().catch(() => null);
    let updatedViaRest = false;

    if (idToken && cachedActiveRtdbUrl) {
      try {
        await rtdbRestPatchJson({
          rtdbBaseUrl: cachedActiveRtdbUrl,
          path: rtdbPath,
          payload: patch,
          idToken,
          timeoutMs: 8000,
          stageLabel: 'menyimpan review bukti transfer',
        });
        updatedViaRest = true;
      } catch (restErr: any) {
        if (restErr?.isDefinitiveRuleOrAuthError) {
          throw new Error(formatPaymentHubError(restErr, 'Menyimpan review bukti'));
        }
        console.warn('[PaymentHub] RTDB REST reviewProof fallback to SDK:', restErr?.message);
      }
    }

    if (!updatedViaRest) {
      const slotRef = rtdbRef(activeRtdb, rtdbPath);
      await withTimeout(rtdbUpdate(slotRef, patch), 10000, 'menyimpan review bukti transfer').catch(
        (err) => {
          throw new Error(formatPaymentHubError(err, 'Menyimpan review bukti'));
        }
      );
    }

    await writePublicProofRefBestEffort({
      ownerUid,
      shareToken,
      memberId: proof.memberId,
      proofRef: buildPublicProofRefPayload({
        proofId: proof.proofId,
        visitorUid: proof.visitorUid,
        slotId: proof.slotId,
        status: decision,
        submittedAt: proof.submittedAt || reviewedAt,
      }),
      idToken,
    });

    return {
      ...proof,
      status: decision,
      reviewedByUid: user.uid,
      reviewedAt,
      reviewNote: cleanNote,
    };
  },

  // AI proof verification (triggered only if visitor-side AI didn't run or owner triggers manual retry)
  async requestOptionalAiHintForProof(params: {
    ownerUid: string;
    shareToken: string;
    proof: TransferProofSubmission;
    currency: string;
    expectedAmount: number;
    trigger?: 'auto' | 'manual_retry' | 'auto_sync';
    sessionContext?: {
      sessionName?: string;
      billDates?: string[];
      billCreatedAt?: number | string | null;
      receiptDates?: string[];
      dueDate?: string | null;
      payerName?: string;
      qrisMerchantName?: string;
      bankAccounts?: Array<{ bankName: string; accountNumber: string; accountHolder: string }>;
      eWallets?: Array<{ walletType: string; accountNumber: string; accountHolder: string }>;
    };
    otherProofs?: TransferProofSubmission[];
    onStatusChange?: (partial: Partial<TransferProofSubmission>) => void;
  }): Promise<TransferProofSubmission> {
    const {
      ownerUid,
      shareToken,
      proof,
      currency,
      expectedAmount,
      trigger = 'auto',
      sessionContext,
      otherProofs = [],
      onStatusChange,
    } = params;
    const user = FirebaseService.getCurrentUser();
    if (!user || user.uid !== ownerUid) {
      throw new Error('Hanya pemilik yang dapat menjalankan analisa AI.');
    }

    if (trigger !== 'manual_retry' && proof.aiHintStatus === 'available' && proof.verificationReport) {
      return proof;
    }

    const jobKey = `owner:${ownerUid}:${shareToken}:${proof.proofId}`;
    const existingJob = inFlightAiProofJobs.get(jobKey);
    if (existingJob) {
      return existingJob;
    }

    const task = (async (): Promise<TransferProofSubmission> => {
      const imageBase64 = this.getCachedProofImageDataUrl(proof);
      if (!imageBase64) {
        throw new Error('Data gambar bukti tidak tersedia di memori.');
      }

      const otherProofSummaries = await Promise.all(
        otherProofs
          .filter((p) => p.proofId !== proof.proofId)
          .slice(0, 25)
          .map(async (p) => {
            const cachedRep =
              p.verificationReport ||
              (await ReceiptImageStore.getProofVerificationReport(ownerUid, shareToken, p.proofId).catch(
                () => null
              ));
            return {
              proofId: p.proofId,
              memberId: p.memberId,
              memberName: p.memberName,
              payloadSha256: p.payloadSha256,
              transactionReference:
                cachedRep?.extracted?.transactionReference ||
                cachedRep?.extracted?.referenceNumber ||
                cachedRep?.extracted?.transactionId ||
                null,
              submittedAt: p.submittedAt,
            };
          })
      );

      const persistAiStatusToRtdb = async (
        statusToWrite: TransferProofSubmission['aiHintStatus'],
        hintToWrite: TransferProofAiHint | null,
        reportJsonToWrite?: string | null,
        signatureToWrite?: string | null,
        aiLastErrorToWrite?: string | null,
        jobMeta?: {
          aiJobState?: TransferProofSubmission['aiJobState'];
          aiRetryCount?: number | null;
          aiNextRetryAt?: number | null;
        }
      ): Promise<void> => {
        const activeRtdb = await resolveActiveRtdb().catch((err) => {
          console.warn('[PaymentHub] Gagal resolve RTDB untuk catatan AI:', err?.message || err);
          return null;
        });
        if (!activeRtdb) return;

        const rtdbPath = `hub_proofs/${ownerUid}/${shareToken}/${proof.memberId}/${proof.visitorUid}/${proof.slotId}`;
        const slotRef = rtdbRef(activeRtdb, rtdbPath);
        const idToken = await FirebaseService.getIdToken().catch(() => null);

        const patch: Record<string, any> = {
          aiHintStatus: statusToWrite,
          aiHint: hintToWrite,
          aiLastError: aiLastErrorToWrite ? aiLastErrorToWrite.slice(0, 300) : null,
          ...(jobMeta?.aiJobState !== undefined ? { aiJobState: jobMeta.aiJobState } : {}),
          ...(jobMeta?.aiRetryCount !== undefined ? { aiRetryCount: jobMeta.aiRetryCount } : {}),
          ...(jobMeta?.aiNextRetryAt !== undefined ? { aiNextRetryAt: jobMeta.aiNextRetryAt } : {}),
        };
        if (typeof reportJsonToWrite === 'string' && reportJsonToWrite.length > 0 && reportJsonToWrite.length <= 45000) {
          patch.verificationReportJson = reportJsonToWrite;
        }
        if (typeof signatureToWrite === 'string' && /^[a-f0-9]{64}$/.test(signatureToWrite) && patch.verificationReportJson) {
          patch.reportSignature = signatureToWrite;
        }

        const writePatch = async (payload: Record<string, any>) => {
          if (idToken && cachedActiveRtdbUrl) {
            try {
              await rtdbRestPatchJson({
                rtdbBaseUrl: cachedActiveRtdbUrl,
                path: rtdbPath,
                payload,
                idToken,
                timeoutMs: 8000,
                stageLabel: 'menyimpan catatan AI ke RTDB',
              });
              return;
            } catch (restErr: any) {
              if (restErr?.isDefinitiveRuleOrAuthError || isRtdbPermissionDeniedError(restErr)) {
                throw restErr;
              }
            }
          }
          await withTimeout(rtdbUpdate(slotRef, payload), 10000, 'menyimpan catatan AI ke RTDB');
        };

        await patchProofAiMetadataWithFallback({
          fullPatch: patch,
          writePatch,
        }).catch(() => {});
      };

      const errKey = `${ownerUid}:${shareToken}:${proof.proofId}`;
      const headers = await getOwnerAuthHeaders({ 'Content-Type': 'application/json' });
      const requestBody = JSON.stringify({
        proofId: proof.proofId,
        shareToken,
        sessionId: proof.sessionId,
        ownerUid,
        memberId: proof.memberId,
        imageBase64,
        mimeType: 'image/jpeg',
        currency,
        expectedAmount: Math.max(0, Math.round(expectedAmount || 0)),
        userConsented: true,
        context: {
          memberName: proof.memberName,
          sessionName: sessionContext?.sessionName,
          billDates: sessionContext?.billDates || [],
          billCreatedAt: sessionContext?.billCreatedAt,
          receiptDates: sessionContext?.receiptDates || [],
          dueDate: sessionContext?.dueDate,
          senderNote: proof.senderNote || undefined,
          payerName: sessionContext?.payerName,
          qrisMerchantName: sessionContext?.qrisMerchantName,
          bankAccounts: sessionContext?.bankAccounts || [],
          eWallets: sessionContext?.eWallets || [],
          currentProofId: proof.proofId,
          otherProofs: otherProofSummaries,
        },
      });

      onStatusChange?.({
        aiInProgress: true,
        aiJobState: 'analyzing',
        aiRetryCount: 0,
        aiNextRetryAt: null,
        aiLastError: null,
      });

      let data: any = {};
      let lastRespStatus = 0;
      let lastErrMsg = '';

      for (let attempt = 0; attempt <= CLIENT_AI_MAX_AUTO_RETRIES; attempt++) {
        try {
          const resp = await fetchWithTimeout(
            '/api/payment-hub/analyze-proof-hint',
            { method: 'POST', headers, body: requestBody },
            28000,
            'verifikasi AI bukti transfer'
          );
          lastRespStatus = resp.status;
          const rawBody = await resp.text();
          if (rawBody) {
            try {
              data = JSON.parse(rawBody);
            } catch {
              const contentType = (resp.headers.get('content-type') || '').split(';')[0].trim();
              lastErrMsg = `Respons server AI tidak valid (HTTP ${resp.status}${
                contentType ? `, ${contentType}` : ''
              }). Silakan muat ulang halaman atau klik Coba Lagi Analisis.`;
              data = {};
            }
          }

          if (resp.ok && data?.success) {
            break;
          }

          const isRateLimit = resp.status === 429 || data?.errorCode === 'rate_limited';
          const isFatal =
            data?.errorCode === 'quota_exhausted' ||
            data?.errorCode === 'auth' ||
            data?.errorCode === 'missing_key' ||
            resp.status === 400 ||
            resp.status === 401;
          const retryable = !isFatal && Boolean(data?.retryable ?? (isRateLimit || resp.status >= 500));
          lastErrMsg =
            data?.error ||
            lastErrMsg ||
            `Analisa AI bukti transfer tidak tersedia (HTTP ${resp.status}).`;

          if (!retryable || attempt >= CLIENT_AI_MAX_AUTO_RETRIES) {
            const finalStatus: TransferProofSubmission['aiHintStatus'] =
              isRateLimit || data?.errorCode === 'quota_exhausted' ? 'rate_limited' : 'unavailable';
            proofErrorCache.set(errKey, lastErrMsg);
            await persistAiStatusToRtdb(finalStatus, null, null, null, lastErrMsg, {
              aiJobState: 'pending_reanalysis',
              aiRetryCount: attempt + 1,
              aiNextRetryAt: null,
            }).catch(() => {});
            onStatusChange?.({
              aiInProgress: false,
              aiHintStatus: finalStatus,
              aiJobState: 'pending_reanalysis',
              aiRetryCount: attempt + 1,
              aiNextRetryAt: null,
              aiLastError: lastErrMsg,
            });
            throw new Error(lastErrMsg);
          }

          const waitMs = Math.min(
            10000,
            Math.max(1500, Number(data?.retryAfterMs) || 1800 * Math.pow(2, attempt) + Math.floor(Math.random() * 500))
          );
          const nextAt = Date.now() + waitMs;
          const statusSoFar: TransferProofSubmission['aiHintStatus'] = isRateLimit ? 'rate_limited' : 'unavailable';
          onStatusChange?.({
            aiInProgress: true,
            aiHintStatus: statusSoFar,
            aiJobState: 'retrying_auto',
            aiRetryCount: attempt + 1,
            aiNextRetryAt: nextAt,
            aiLastError: lastErrMsg,
          });
          await persistAiStatusToRtdb(statusSoFar, null, null, null, lastErrMsg, {
            aiJobState: 'retrying_auto',
            aiRetryCount: attempt + 1,
            aiNextRetryAt: nextAt,
          }).catch(() => {});
          await new Promise((r) => setTimeout(r, waitMs));
        } catch (networkErr: any) {
          if (lastErrMsg && networkErr?.message === lastErrMsg) {
            throw networkErr;
          }
          lastErrMsg = networkErr?.message || 'Gagal terhubung ke server AI verifikasi bukti.';
          if (attempt >= CLIENT_AI_MAX_AUTO_RETRIES) {
            const finalStatus: TransferProofSubmission['aiHintStatus'] =
              lastRespStatus === 429 ? 'rate_limited' : 'unavailable';
            proofErrorCache.set(errKey, lastErrMsg);
            await persistAiStatusToRtdb(finalStatus, null, null, null, lastErrMsg, {
              aiJobState: 'pending_reanalysis',
              aiRetryCount: attempt + 1,
              aiNextRetryAt: null,
            }).catch(() => {});
            onStatusChange?.({
              aiInProgress: false,
              aiHintStatus: finalStatus,
              aiJobState: 'pending_reanalysis',
              aiRetryCount: attempt + 1,
              aiNextRetryAt: null,
              aiLastError: lastErrMsg,
            });
            throw new Error(lastErrMsg);
          }

          const waitMs = 1800 * Math.pow(2, attempt) + Math.floor(Math.random() * 500);
          const nextAt = Date.now() + waitMs;
          onStatusChange?.({
            aiInProgress: true,
            aiHintStatus: 'unavailable',
            aiJobState: 'retrying_auto',
            aiRetryCount: attempt + 1,
            aiNextRetryAt: nextAt,
            aiLastError: lastErrMsg,
          });
          await persistAiStatusToRtdb('unavailable', null, null, null, lastErrMsg, {
            aiJobState: 'retrying_auto',
            aiRetryCount: attempt + 1,
            aiNextRetryAt: nextAt,
          }).catch(() => {});
          await new Promise((r) => setTimeout(r, waitMs));
        }
      }

      proofErrorCache.delete(errKey);

      const sanitizedHint = sanitizeAiHintForRtdb(data.aiHint);
      const nextAiStatus: TransferProofSubmission['aiHintStatus'] =
        sanitizedHint || data?.verificationReport ? 'available' : 'unavailable';

      let verificationReport: ProofVerificationReport | null =
        data?.verificationReport && typeof data.verificationReport === 'object'
          ? (data.verificationReport as ProofVerificationReport)
          : null;

      const reportJson =
        typeof data?.verificationReportJson === 'string' &&
        data.verificationReportJson.length > 0 &&
        data.verificationReportJson.length <= 45000
          ? data.verificationReportJson
          : null;
      const reportSignature =
        typeof data?.reportSignature === 'string' && /^[a-f0-9]{64}$/.test(data.reportSignature)
          ? data.reportSignature
          : null;

      if (verificationReport) {
        const prevReport = await ReceiptImageStore.getProofVerificationReport(
          ownerUid,
          shareToken,
          proof.proofId
        ).catch(() => null);
        const prevHistory: ProofAnalysisHistoryEntry[] = Array.isArray(prevReport?.analysisHistory)
          ? prevReport!.analysisHistory!
          : prevReport
            ? [
                {
                  analyzedAt: prevReport.analyzedAt,
                  verdict: prevReport.verdict,
                  riskLevel:
                    prevReport.riskLevel ||
                    (prevReport.verdict === 'high_fraud_risk'
                      ? 'high'
                      : prevReport.verdict === 'likely_valid'
                        ? 'low'
                        : 'medium'),
                  riskScore: prevReport.riskScore,
                  confidenceScore: prevReport.confidenceScore,
                  decision: prevReport.decision || 'manual_review',
                  decisionReason: prevReport.decisionReason || prevReport.recommendedAction,
                  trigger: 'auto',
                  autoApprovedLunas: prevReport.autoApprovedApplied,
                },
              ]
            : [];

        const newEntry: ProofAnalysisHistoryEntry = {
          analyzedAt: verificationReport.analyzedAt,
          verdict: verificationReport.verdict,
          riskLevel:
            verificationReport.riskLevel ||
            (verificationReport.verdict === 'high_fraud_risk'
              ? 'high'
              : verificationReport.verdict === 'likely_valid'
                ? 'low'
                : 'medium'),
          riskScore: verificationReport.riskScore,
          confidenceScore: verificationReport.confidenceScore,
          decision: verificationReport.decision || 'manual_review',
          decisionReason: verificationReport.decisionReason || verificationReport.recommendedAction,
          trigger,
        };

        verificationReport = {
          ...verificationReport,
          analysisHistory: [...prevHistory, newEntry].slice(-10),
        };

        await ReceiptImageStore.saveProofVerificationReport(
          ownerUid,
          shareToken,
          proof.proofId,
          verificationReport
        ).catch(() => {});
      }

      await persistAiStatusToRtdb(nextAiStatus, sanitizedHint, reportJson, reportSignature, null, {
        aiJobState: 'completed',
        aiRetryCount: 0,
        aiNextRetryAt: null,
      }).catch((err) => {
        console.warn('[PaymentHub] Gagal sinkronisasi metadata AI ke RTDB:', err?.message || err);
      });

      return {
        ...proof,
        aiHintStatus: nextAiStatus,
        aiHint: sanitizedHint,
        verificationReport,
        verificationReportJson: reportJson,
        reportSignature,
        aiLastError: null,
        aiInProgress: false,
        aiJobState: 'completed',
        aiRetryCount: 0,
        aiNextRetryAt: null,
      };
    })();

    inFlightAiProofJobs.set(jobKey, task);
    try {
      return await task;
    } finally {
      if (inFlightAiProofJobs.get(jobKey) === task) {
        inFlightAiProofJobs.delete(jobKey);
      }
    }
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
    const sessionUpdatedAt = Math.max(now, (session.updatedAt || 0) + 1);
    const idToken = await FirebaseService.getIdToken().catch(() => null);
    const appCheckToken = idToken ? await getOptionalAppCheckToken().catch(() => null) : null;

    let updatedViaRest = false;
    if (idToken) {
      let currentStage = 'get_hub';
      try {
        let hubRestDoc = await firestoreRestGetDoc({
          collectionId: PAYMENT_HUBS_COLLECTION,
          docId: shareToken,
          idToken,
          appCheckToken,
          timeoutMs: 8000,
          stageLabel: 'membaca Payment Hub',
        }).catch(async (getErr: any) => {
          if (getErr?.code !== 'permission-denied') {
            throw getErr;
          }
          // If Firestore rules denied direct GET (e.g. legacy rule on non-existent doc),
          // check owner's payment_hubs via owner-scoped query (allow list: if isOwner(resource.data.ownerUid))
          const ownedHubs = await firestoreRestQueryByStringField({
            collectionId: PAYMENT_HUBS_COLLECTION,
            fieldPath: 'ownerUid',
            value: user.uid,
            idToken,
            appCheckToken,
            timeoutMs: 8000,
            stageLabel: 'memeriksa kepemilikan Payment Hub',
          }).catch(() => null);
          const matched = ownedHubs?.find((row) => row.docId === shareToken);
          if (matched) return matched;
          if (ownedHubs !== null) return null;
          throw getErr;
        });

        const buildNormalizedHubFields = (
          isActiveVal: boolean,
          hasImageMap: Map<string, boolean>,
          createdAtVal?: number
        ) => {
          const nextStatuses = { ...(session.paymentStatuses || {}), [memberId]: status };
          const { hubSummary, memberDetails } = buildHubAndDetailPayloads(
            { ...session, paymentStatuses: nextStatuses },
            user.uid,
            shareToken,
            isActiveVal,
            hasImageMap,
            createdAtVal
          );
          const fields: Record<string, any> = {};
          for (const [k, v] of Object.entries(hubSummary)) {
            if (v !== undefined) {
              fields[k] = toFirestoreRestValue(v);
            }
          }
          return { hubSummary, memberDetails, fields };
        };

        if (!hubRestDoc) {
          const canAutoRestore =
            !session.userId ||
            session.userId.startsWith('user_') ||
            session.userId === user.uid;
          if (!canAutoRestore) {
            throw new Error('Anda bukan pemilik sah Payment Hub ini.');
          }
          currentStage = 'create_missing_hub';
          const fallbackHasImage = new Map<string, boolean>();
          for (const rec of session.receipts || []) {
            fallbackHasImage.set(rec.id, Boolean(rec.hasReceiptImage));
          }
          const { memberDetails, fields } = buildNormalizedHubFields(
            Boolean(session.paymentHub?.isActive ?? true),
            fallbackHasImage,
            session.paymentHub?.publishedAt || now
          );
          await firestoreRestCreateDoc({
            collectionId: PAYMENT_HUBS_COLLECTION,
            docId: shareToken,
            fields,
            idToken,
            appCheckToken,
            timeoutMs: 8000,
            stageLabel: 'memulihkan dokumen Payment Hub',
          });
          for (const detail of memberDetails) {
            const detailFields: Record<string, any> = {};
            for (const [k, v] of Object.entries(detail)) {
              if (v !== undefined) {
                detailFields[k] = toFirestoreRestValue(v);
              }
            }
            await firestoreRestCreateDoc({
              parentSegments: [PAYMENT_HUBS_COLLECTION, shareToken],
              collectionId: 'member_details',
              docId: detail.memberId,
              fields: detailFields,
              idToken,
              appCheckToken,
              timeoutMs: 6000,
              stageLabel: 'memulihkan rincian anggota',
            }).catch(() => {});
          }
          updatedViaRest = true;
        } else {
          const ownerUid = extractRestStringField(hubRestDoc.fields, 'ownerUid');
          if (ownerUid !== user.uid) {
            throw new Error('Anda bukan pemilik sah Payment Hub ini.');
          }

          const rawSummary = fromFirestoreRestValue(hubRestDoc.fields?.membersSummary);
          const currentSummary: PublicHubMemberSummary[] = Array.isArray(rawSummary) ? rawSummary : [];
          const nextMembersSummary = currentSummary.map((m) =>
            m && m.memberId === memberId ? { ...m, paymentStatus: status } : m
          );

          try {
            currentStage = 'patch_minimal';
            await firestoreRestPatchDocFields({
              docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken],
              fields: {
                membersSummary: toFirestoreRestValue(nextMembersSummary),
                updatedAt: { integerValue: String(Math.trunc(now)) },
              },
              updateMaskPaths: ['membersSummary', 'updatedAt'],
              idToken,
              appCheckToken,
              timeoutMs: 8000,
              requireExists: true,
              stageLabel: 'memperbarui status pembayaran',
            });
          } catch (minimalPatchErr: any) {
            if (minimalPatchErr?.code !== 'permission-denied') {
              throw minimalPatchErr;
            }

            const existingIsActive = fromFirestoreRestValue(hubRestDoc.fields?.isActive);
            const existingCreatedAt = fromFirestoreRestValue(hubRestDoc.fields?.createdAt);
            const existingReceiptsMeta = fromFirestoreRestValue(hubRestDoc.fields?.receiptsMeta);
            const existingHasImageMap = new Map<string, boolean>();
            if (Array.isArray(existingReceiptsMeta)) {
              for (const rm of existingReceiptsMeta) {
                if (rm && typeof rm.receiptId === 'string') {
                  existingHasImageMap.set(rm.receiptId, Boolean(rm.hasImage));
                }
              }
            } else {
              for (const rec of session.receipts || []) {
                existingHasImageMap.set(rec.id, Boolean(rec.hasReceiptImage));
              }
            }

            const { hubSummary: repairedHub } = buildNormalizedHubFields(
              typeof existingIsActive === 'boolean'
                ? existingIsActive
                : Boolean(session.paymentHub?.isActive ?? true),
              existingHasImageMap,
              typeof existingCreatedAt === 'number' && Number.isFinite(existingCreatedAt)
                ? existingCreatedAt
                : undefined
            );

            const mutableKeys = [
              'sessionName',
              'location',
              'date',
              'currency',
              'preGlobalGrandTotal',
              'itemDiscountTotal',
              'receiptDiscountTotal',
              'globalDiscount',
              'totalDiscount',
              'grandTotal',
              'isActive',
              'payerMemberId',
              'payerName',
              'membersSummary',
              'receiptsMeta',
              'bankAccounts',
              'eWallets',
              'hasQris',
              'qrisMerchantName',
              'updatedAt',
            ] as const;

            const repairFields: Record<string, any> = {};
            for (const key of mutableKeys) {
              const val = (repairedHub as any)[key];
              if (val !== undefined) {
                repairFields[key] = toFirestoreRestValue(val);
              }
            }

            try {
              currentStage = 'patch_repair';
              await firestoreRestPatchDocFields({
                docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken],
                fields: repairFields,
                updateMaskPaths: [...mutableKeys],
                idToken,
                appCheckToken,
                timeoutMs: 8000,
                requireExists: true,
                stageLabel: 'memperbarui status pembayaran',
              });
            } catch (repairErr: any) {
              if (repairErr?.code !== 'permission-denied') {
                throw repairErr;
              }
              // Legacy doc may contain extra deprecated fields or invalid immutable values blocking allow update;
              // owner can delete & immediately recreate a schema-compliant doc with the same shareToken.
              currentStage = 'recreate_legacy_hub';
              await firestoreRestDeleteDoc({
                collectionId: PAYMENT_HUBS_COLLECTION,
                docId: shareToken,
                idToken,
                appCheckToken,
                timeoutMs: 8000,
                stageLabel: 'menghapus dokumen Payment Hub lama',
              });
              const { memberDetails: freshDetails, fields: freshHubFields } =
                buildNormalizedHubFields(
                  typeof existingIsActive === 'boolean'
                    ? existingIsActive
                    : Boolean(session.paymentHub?.isActive ?? true),
                  existingHasImageMap,
                  typeof existingCreatedAt === 'number' && Number.isFinite(existingCreatedAt)
                    ? existingCreatedAt
                    : now
                );
              await firestoreRestCreateDoc({
                collectionId: PAYMENT_HUBS_COLLECTION,
                docId: shareToken,
                fields: freshHubFields,
                idToken,
                appCheckToken,
                timeoutMs: 8000,
                stageLabel: 'membuat ulang Payment Hub yang kompatibel',
              });
              for (const detail of freshDetails) {
                const detailFields: Record<string, any> = {};
                for (const [k, v] of Object.entries(detail)) {
                  if (v !== undefined) {
                    detailFields[k] = toFirestoreRestValue(v);
                  }
                }
                await firestoreRestPatchDocFields({
                  docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken, 'member_details', detail.memberId],
                  fields: detailFields,
                  updateMaskPaths: Object.keys(detailFields),
                  idToken,
                  appCheckToken,
                  timeoutMs: 6000,
                  requireExists: false,
                  stageLabel: 'memperbarui detail anggota',
                }).catch(() => {});
              }
            }
          }

          await firestoreRestPatchDocFields({
            docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken, 'member_details', memberId],
            fields: {
              paymentStatus: { stringValue: status },
              updatedAt: { integerValue: String(Math.trunc(now)) },
            },
            updateMaskPaths: ['paymentStatus', 'updatedAt'],
            idToken,
            appCheckToken,
            timeoutMs: 6000,
            requireExists: true,
            stageLabel: 'memperbarui detail anggota',
          }).catch((err: any) => {
            console.warn('[PaymentHub] member_details REST patch notice:', err?.message);
          });

          updatedViaRest = true;
        }
      } catch (restErr: any) {
        if (restErr?.code === 'permission-denied') {
          handleFirestoreError(restErr, OperationType.UPDATE, `${PAYMENT_HUBS_COLLECTION}/${shareToken}`);
          const taggedErr: any = new Error(`${restErr.message} [tahap: ${currentStage}]`);
          taggedErr.code = restErr.code;
          taggedErr.isDefinitiveRuleOrAuthError = restErr.isDefinitiveRuleOrAuthError;
          throw new Error(formatPaymentHubError(taggedErr, 'Konfirmasi status pembayaran'));
        }
        if (
          restErr?.isDefinitiveRuleOrAuthError ||
          String(restErr?.message || '').includes('Dokumen Payment Hub tidak ditemukan') ||
          String(restErr?.message || '').includes('Anda bukan pemilik sah')
        ) {
          throw new Error(formatPaymentHubError(restErr, 'Konfirmasi status pembayaran'));
        }
        console.warn(
          '[PaymentHub] Firestore REST confirmMemberPaymentStatus fallback to SDK:',
          restErr?.message
        );
      }
    }

    if (!updatedViaRest) {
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
      const detailSnap = await withTimeout(
        getDoc(detailRef),
        6000,
        'membaca detail anggota'
      ).catch(() => null);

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

      await withTimeout(batch.commit(), 10000, 'memperbarui status pembayaran').catch((err) => {
        throw new Error(formatPaymentHubError(err, 'Konfirmasi status pembayaran'));
      });
    }

    const nextPaymentStatuses = { ...(session.paymentStatuses || {}), [memberId]: status };
    const updatedLocally =
      StorageService.updateSessionPaymentStatusesLocally(session.id, memberId, status, sessionUpdatedAt) || {
        ...session,
        paymentStatuses: nextPaymentStatuses,
        updatedAt: sessionUpdatedAt,
      };

    // Persist paymentStatuses to Firestore sessions doc fast via REST without blocking UI on Web SDK
    if (idToken) {
      const patchedSession = await firestoreRestPatchDocFields({
        docPathSegments: ['sessions', session.id],
        fields: {
          paymentStatuses: toFirestoreRestValue(updatedLocally.paymentStatuses || nextPaymentStatuses),
          updatedAt: { integerValue: String(Math.trunc(sessionUpdatedAt)) },
        },
        updateMaskPaths: ['paymentStatuses', 'updatedAt'],
        idToken,
        appCheckToken,
        timeoutMs: 6000,
        requireExists: true,
        stageLabel: 'menyimpan status lunas sesi',
      }).catch(() => false);
      if (patchedSession) {
        StorageService.markSessionSyncedLocally(session.id, sessionUpdatedAt);
      } else {
        FirebaseService.saveSession(updatedLocally, false).catch(() => {});
      }
    } else {
      FirebaseService.saveSession(updatedLocally, false).catch(() => {});
    }

    return updatedLocally;
  },

  /**
   * Marks a Bill as CLOSED or reopens it.
   * Closed Bills preserve their final summary, payment history, and read-only Payment Hub link,
   * while disabling new transfer proof uploads at the RTDB security-rule layer.
   */
  async setSessionClosedState(session: BillSession, isClosed: boolean): Promise<BillSession> {
    const now = Date.now();
    const shareToken = session.paymentHub?.shareToken || '';
    const hasValidToken = /^[A-Za-z0-9_-]{32,64}$/.test(shareToken);
    const user = FirebaseService.getCurrentUser();

    if (hasValidToken && !user) {
      throw new Error(
        'Login dengan akun Google pemilik diperlukan untuk menutup atau membuka kembali tagihan yang memiliki Payment Hub.'
      );
    }

    if (hasValidToken && user) {
      const registryMembers = isClosed
        ? buildClosedRegistryMembersMap()
        : buildActiveRegistryMembersMap(session);

      if (Object.keys(registryMembers).length === 0) {
        throw new Error('Minimal 1 anggota diperlukan untuk membuka kembali Payment Hub.');
      }

      const activeRtdb = await resolveActiveRtdb().catch((err) => {
        throw new Error(formatPaymentHubError(err, 'Realtime Database'));
      });

      const registryRef = rtdbRef(activeRtdb, `hub_registry/${user.uid}/${shareToken}`);
      await withTimeout(
        rtdbSet(registryRef, {
          isActive: Boolean(session.paymentHub?.isActive),
          sessionId: session.id,
          updatedAt: now,
          members: registryMembers,
        }),
        10000,
        isClosed ? 'menutup upload bukti di Payment Hub' : 'membuka kembali upload bukti di Payment Hub'
      ).catch((err) => {
        throw new Error(formatPaymentHubError(err, 'Status Tutup Tagihan'));
      });
    }

    const updated: BillSession = {
      ...session,
      paymentHub: buildClosedSessionConfig(session.paymentHub, isClosed, now),
      updatedAt: Math.max(now, (session.updatedAt || 0) + 1),
    };

    if (user) {
      await FirebaseService.saveSession(updated, true, { throwOnError: true }).catch((err) => {
        throw new Error(formatPaymentHubError(err, 'Menyimpan status tagihan ke Firestore'));
      });
    }

    StorageService.saveSession(updated);
    return updated;
  },

  /**
   * Atomically deactivates ALL associated Payment Hubs for a Bill before deleting the Bill itself.
   * Aborts deletion cleanly if Google owner auth is missing for a hub-linked Bill or if deactivation fails.
   */
  async deleteSessionWithHubDeactivation(
    session: BillSession
  ): Promise<{ deactivatedTokens: string[] }> {
    FirebaseService.cancelPendingSessionWrites(session.id);
    await FirebaseService.awaitInFlightSessionWrite(session.id, 1200);

    const user = FirebaseService.getCurrentUser();
    const hasValidDirectToken = Boolean(
      session.paymentHub?.shareToken &&
        /^[A-Za-z0-9_-]{32,64}$/.test(session.paymentHub.shareToken)
    );

    if (hasValidDirectToken && !user) {
      throw new Error(
        'Tagihan ini memiliki Payment Hub. Silakan login dengan akun Google pemilik terlebih dahulu agar link Payment Hub ikut dinonaktifkan sebelum tagihan dihapus.'
      );
    }

    if (!user) {
      StorageService.deleteSessionLocalOnly(session.id);
      clearPendingShareToken(session.id);
      await Promise.allSettled(
        (session.receipts || []).map((r) => ReceiptImageStore.deleteReceiptImage(r.id))
      );
      return { deactivatedTokens: [] };
    }

    const idToken = await FirebaseService.getIdToken().catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Verifikasi akun Google sebelum hapus'));
    });
    if (!idToken) {
      throw new Error('Sesi Google tidak valid. Silakan login ulang sebelum menghapus tagihan.');
    }
    const appCheckToken = await getOptionalAppCheckToken();
    const canUseRest = typeof fetch === 'function';

    // 1. Discover ALL Firestore Payment Hubs linked to this sessionId owned by this user
    //    (REST API first to bypass WebChannel stream stalls, with Web SDK fallback)
    let queriedHubRows: Array<{ docId: string; shareToken: string; sessionId: string }> = [];
    try {
      let restLoaded = false;
      if (canUseRest) {
        try {
          const restDocs = await firestoreRestQueryByStringField({
            collectionId: PAYMENT_HUBS_COLLECTION,
            fieldPath: 'ownerUid',
            value: user.uid,
            idToken,
            appCheckToken,
            timeoutMs: 8000,
            stageLabel: 'memeriksa Payment Hub terkait',
          });
          queriedHubRows = restDocs.map((d) => ({
            docId: d.docId,
            shareToken: extractRestStringField(d.fields, 'shareToken') || d.docId,
            sessionId: extractRestStringField(d.fields, 'sessionId'),
          }));
          restLoaded = true;
        } catch (restErr: any) {
          if (restErr?.isDefinitiveRuleOrAuthError) {
            throw restErr;
          }
        }
      }

      if (!restLoaded) {
        const hubsSnap = await withTimeout(
          getDocs(query(collection(db, PAYMENT_HUBS_COLLECTION), where('ownerUid', '==', user.uid))),
          15000,
          'memeriksa Payment Hub terkait'
        );
        queriedHubRows = hubsSnap.docs.map((d) => {
          const data = d.data() as Partial<PublicPaymentHubSummary>;
          return {
            docId: d.id,
            shareToken: data.shareToken || d.id,
            sessionId: data.sessionId || '',
          };
        });
      }
    } catch (err: any) {
      throw new Error(
        formatPaymentHubError(err, 'Gagal memeriksa Payment Hub terkait sebelum menghapus tagihan')
      );
    }

    const tokensToDeactivate = collectHubTokensForSession(session, queriedHubRows);
    const sanitizedTargetSessionId = sanitizeDocId(session.id, '', 100);
    const directToken =
      session.paymentHub?.shareToken &&
      /^[A-Za-z0-9_-]{32,64}$/.test(session.paymentHub.shareToken)
        ? session.paymentHub.shareToken
        : null;
    const now = Date.now();

    // 2. Immediately deactivate RTDB registry for every linked hub token (aborts on failure)
    if (tokensToDeactivate.length > 0) {
      const activeRtdb = await resolveActiveRtdb().catch((err) => {
        throw new Error(formatPaymentHubError(err, 'Menonaktifkan Payment Hub di Realtime Database'));
      });
      const rtdbBase = cachedActiveRtdbUrl || rtdbDatabaseUrl;

      for (const token of tokensToDeactivate) {
        const deletedPayload = buildDeletedRegistryPayload(session.id, now);
        let rtdbWritten = false;

        if (canUseRest && rtdbBase) {
          try {
            await rtdbRestSetJson({
              rtdbBaseUrl: rtdbBase,
              path: `hub_registry/${user.uid}/${token}`,
              payload: deletedPayload,
              idToken,
              timeoutMs: 8000,
              stageLabel: 'menonaktifkan registri Payment Hub',
            });
            rtdbWritten = true;
          } catch (restErr: any) {
            if (restErr?.isDefinitiveRuleOrAuthError || restErr?.code === 'rtdb/not-found') {
              throw new Error(
                formatPaymentHubError(restErr, 'Menonaktifkan Payment Hub di Realtime Database')
              );
            }
          }
        }

        if (!rtdbWritten) {
          const registryRef = rtdbRef(activeRtdb, `hub_registry/${user.uid}/${token}`);
          await withTimeout(
            rtdbSet(registryRef, deletedPayload),
            12000,
            'menonaktifkan registri Payment Hub'
          ).catch((err) => {
            throw new Error(
              formatPaymentHubError(err, 'Menonaktifkan Payment Hub di Realtime Database')
            );
          });
        }

        // Best-effort disable RTDB payer key entry
        writeRtdbJsonFast({
          path: `hub_payer_keys/${user.uid}/${token}`,
          payload: {
            key:
              session.paymentHub?.payerKey && PAYER_KEY_REGEX.test(session.paymentHub.payerKey)
                ? session.paymentHub.payerKey
                : generatePayerKey(),
            enabled: false,
            updatedAt: now,
          },
          idToken,
          timeoutMs: 5000,
          stageLabel: 'menonaktifkan kunci Payer di Realtime Database',
        }).catch(() => {});
      }
    }

    // 3. Deactivate Firestore Payment Hub docs (falling back to owner deleteDoc if legacy doc fails update schema)
    const ownedDocIdsToDeactivate = new Set<string>();
    const coveredTokens = new Set<string>();
    for (const row of queriedHubRows) {
      const matchesSession =
        row.sessionId === session.id ||
        (Boolean(sanitizedTargetSessionId) && row.sessionId === sanitizedTargetSessionId) ||
        (Boolean(directToken) && (row.shareToken === directToken || row.docId === directToken));
      if (matchesSession) {
        ownedDocIdsToDeactivate.add(row.docId);
        coveredTokens.add(row.docId);
        if (row.shareToken) coveredTokens.add(row.shareToken);
      }
    }

    for (const token of tokensToDeactivate) {
      if (coveredTokens.has(token)) continue;
      let checkedViaRest = false;
      if (canUseRest) {
        try {
          const docRes = await firestoreRestGetDoc({
            collectionId: PAYMENT_HUBS_COLLECTION,
            docId: token,
            idToken,
            appCheckToken,
            timeoutMs: 8000,
            stageLabel: 'memverifikasi dokumen Payment Hub',
          });
          checkedViaRest = true;
          if (docRes && extractRestStringField(docRes.fields, 'ownerUid') === user.uid) {
            ownedDocIdsToDeactivate.add(docRes.docId);
          }
        } catch (restErr: any) {
          if (restErr?.code === 'permission-denied' || restErr?.code === 'not-found') {
            continue;
          }
          if (restErr?.isDefinitiveRuleOrAuthError) {
            throw new Error(formatPaymentHubError(restErr, 'Memverifikasi Payment Hub sebelum hapus'));
          }
        }
      }

      if (!checkedViaRest) {
        const hubRef = doc(db, PAYMENT_HUBS_COLLECTION, token);
        try {
          const hubSnap = await withTimeout(
            getDoc(hubRef),
            10000,
            'memverifikasi dokumen Payment Hub'
          );
          if (hubSnap.exists()) {
            const data = hubSnap.data() as Partial<PublicPaymentHubSummary>;
            if (data.ownerUid === user.uid) {
              ownedDocIdsToDeactivate.add(hubSnap.id);
            }
          }
        } catch (err: any) {
          if (err?.code === 'permission-denied' || err?.code === 'not-found') {
            continue;
          }
          throw new Error(formatPaymentHubError(err, 'Memverifikasi Payment Hub sebelum hapus'));
        }
      }
    }

    if (ownedDocIdsToDeactivate.size > 0) {
      const updateSingleHubDoc = async (docId: string): Promise<void> => {
        if (canUseRest) {
          try {
            await firestoreRestDeactivateHubDoc({
              docId,
              updatedAt: now,
              idToken,
              appCheckToken,
              timeoutMs: 8000,
            });
            return;
          } catch (restErr: any) {
            if (restErr?.isDefinitiveRuleOrAuthError) {
              throw restErr;
            }
          }
        }
        await withTimeout(
          updateDoc(doc(db, PAYMENT_HUBS_COLLECTION, docId), {
            isActive: false,
            updatedAt: now,
          }),
          12000,
          'menonaktifkan Payment Hub di Firestore'
        );
      };

      const deleteSingleHubDoc = async (docId: string): Promise<void> => {
        if (canUseRest) {
          try {
            await firestoreRestDeleteDoc({
              collectionId: PAYMENT_HUBS_COLLECTION,
              docId,
              idToken,
              appCheckToken,
              timeoutMs: 8000,
              stageLabel: 'menghapus Payment Hub lama di Firestore',
            });
            return;
          } catch (restErr: any) {
            if (restErr?.isDefinitiveRuleOrAuthError) {
              throw restErr;
            }
          }
        }
        await withTimeout(
          deleteDoc(doc(db, PAYMENT_HUBS_COLLECTION, docId)),
          12000,
          'menghapus Payment Hub lama di Firestore'
        );
      };

      await commitHubDeactivationWithDeleteFallback({
        docIds: Array.from(ownedDocIdsToDeactivate),
        commitBatchUpdate: async (docIds) => {
          if (canUseRest) {
            await Promise.all(docIds.map((docId) => updateSingleHubDoc(docId)));
            return;
          }
          const hubBatch = writeBatch(db);
          for (const docId of docIds) {
            hubBatch.update(doc(db, PAYMENT_HUBS_COLLECTION, docId), {
              isActive: false,
              updatedAt: now,
            });
          }
          await withTimeout(hubBatch.commit(), 15000, 'menonaktifkan Payment Hub di Firestore');
        },
        updateSingleDoc: updateSingleHubDoc,
        deleteSingleDoc: deleteSingleHubDoc,
      }).catch((err) => {
        throw new Error(
          formatPaymentHubError(err, 'Gagal menonaktifkan Payment Hub di Firestore')
        );
      });
    }

    // 4. Delete session document directly (REST first, Web SDK fallback; handles non-existent local-only sessions cleanly)
    const checkSessionStillExistsInCloud = async (): Promise<boolean> => {
      if (canUseRest) {
        try {
          const rows = await firestoreRestQueryByStringField({
            collectionId: 'sessions',
            fieldPath: 'userId',
            value: user.uid,
            idToken,
            appCheckToken,
            timeoutMs: 8000,
            stageLabel: 'memastikan status dokumen tagihan di Firestore',
          });
          return rows.some((r) => r.docId === session.id);
        } catch (restErr: any) {
          if (restErr?.isDefinitiveRuleOrAuthError) {
            throw restErr;
          }
        }
      }
      const ownedSnap = await withTimeout(
        getDocs(query(collection(db, 'sessions'), where('userId', '==', user.uid))),
        12000,
        'memastikan status dokumen tagihan di Firestore'
      );
      return ownedSnap.docs.some((d) => d.id === session.id);
    };

    try {
      let deletedViaRest = false;
      if (canUseRest) {
        try {
          await firestoreRestDeleteDoc({
            collectionId: 'sessions',
            docId: session.id,
            idToken,
            appCheckToken,
            timeoutMs: 8000,
            stageLabel: 'menghapus dokumen tagihan di Firestore',
          });
          deletedViaRest = true;
        } catch (restErr: any) {
          if (restErr?.isDefinitiveRuleOrAuthError) {
            throw restErr;
          }
        }
      }
      if (!deletedViaRest) {
        const sessionRef = doc(db, 'sessions', session.id);
        await withTimeout(deleteDoc(sessionRef), 15000, 'menghapus dokumen tagihan di Firestore');
      }
    } catch (err: any) {
      if (err?.code === 'permission-denied' || err?.code === 'not-found') {
        const stillExistsInCloud = await checkSessionStillExistsInCloud().catch((qErr) => {
          throw new Error(formatPaymentHubError(qErr, 'Memeriksa tagihan sebelum hapus'));
        });
        if (stillExistsInCloud) {
          throw new Error(formatPaymentHubError(err, 'Menghapus tagihan di Firestore'));
        }
      } else {
        throw new Error(formatPaymentHubError(err, 'Menghapus tagihan di Firestore'));
      }
    }

    // 5. Clean local cache, private owner_receipts cloud vault, & local IndexedDB ONLY after cloud deactivation + deletion succeed
    clearPendingShareToken(session.id);
    StorageService.deleteSessionLocalOnly(session.id);
    writeRtdbJsonFast({
      path: `owner_receipts/${user.uid}/${getOwnerReceiptSessionKey(session.id)}`,
      payload: null,
      idToken,
      timeoutMs: 6000,
      stageLabel: 'membersihkan arsip cloud foto struk',
    }).catch(() => {});
    await Promise.allSettled(
      (session.receipts || []).map((r) => ReceiptImageStore.deleteReceiptImage(r.id))
    );

    return { deactivatedTokens: tokensToDeactivate };
  },

  // =========================================================================
  // PAYER LINK AUTHORIZATION & MANAGEMENT APIS
  // =========================================================================

  async verifyAndRegisterPayerAccess(
    shareToken: string,
    ownerUid: string,
    payerKey: string
  ): Promise<PayerAccessState> {
    if (!isValidShareTokenFormat(shareToken) || !PAYER_KEY_REGEX.test(payerKey || '')) {
      return {
        status: 'rejected',
        payerKey: null,
        reason: 'Format kunci Payer Link tidak valid.',
      };
    }

    try {
      const authUser =
        FirebaseService.getPublicHubAuthUser() ||
        (await FirebaseService.ensureAnonymousVisitorAuth().catch((err) => {
          throw new Error(formatPaymentHubError(err, 'Autentikasi sesi Payer'));
        }));
      const idToken = await FirebaseService.getAuthIdToken().catch(() => null);
      if (!authUser || !idToken) {
        return {
          status: 'error',
          payerKey,
          reason: 'Gagal mendapatkan token autentikasi sementara untuk verifikasi Payer.',
        };
      }
      const appCheckToken = await getOptionalAppCheckToken(false).catch(() => null);

      // 1. Verify capability document via Firestore REST GET with caller JWT (no enumeration allowed)
      let capValid = false;
      try {
        const capDoc = await firestoreRestGetDocByPath({
          docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken, 'payer_capabilities', payerKey],
          idToken,
          appCheckToken,
          timeoutMs: 8000,
          stageLabel: 'memverifikasi akses Payer Link',
        });
        if (capDoc) {
          const capKey = extractRestStringField(capDoc.fields, 'payerKey');
          capValid = capKey === payerKey;
        }
      } catch (capErr: any) {
        if (capErr?.code === 'permission-denied' || capErr?.code === 'not-found') {
          return {
            status: 'rejected',
            payerKey: null,
            reason:
              'Link Payer tidak valid, sudah kedaluwarsa, atau pemilik perlu melakukan sinkronisasi Payment Hub ulang.',
          };
        }
        throw capErr;
      }

      if (!capValid) {
        return {
          status: 'rejected',
          payerKey: null,
          reason:
            'Kunci Payer tidak ditemukan atau sudah dicabut oleh pemilik tagihan.',
        };
      }

      const grantedAt = Date.now();
      const sessionDocFields = buildFirestoreRestFields({
        shareToken,
        payerKey,
        visitorUid: authUser.uid,
        grantedAt,
      });

      // 2. Register Firestore payer_sessions/{visitorUid} (strictly validated against payer_secret/credential)
      try {
        await firestoreRestPatchDocFields({
          docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken, 'payer_sessions', authUser.uid],
          fields: sessionDocFields,
          updateMaskPaths: ['shareToken', 'payerKey', 'visitorUid', 'grantedAt'],
          idToken,
          appCheckToken,
          timeoutMs: 8000,
          requireExists: false,
          stageLabel: 'mendaftarkan sesi Payer di Firestore',
        });
      } catch (sessErr: any) {
        if (sessErr?.code === 'permission-denied') {
          return {
            status: 'rejected',
            payerKey: null,
            reason: 'Kredensial Payer Link ditolak oleh aturan keamanan Firestore.',
          };
        }
        await withTimeout(
          setDoc(
            doc(db, PAYMENT_HUBS_COLLECTION, shareToken, 'payer_sessions', authUser.uid),
            { shareToken, payerKey, visitorUid: authUser.uid, grantedAt }
          ),
          8000,
          'mendaftarkan sesi Payer'
        );
      }

      // 3. Register RTDB payer session for reading/reviewing proofs & closing session
      let rtdbWarning: string | null = null;
      if (ownerUid) {
        try {
          await writeRtdbJsonFast({
            path: `hub_payer_sessions/${ownerUid}/${shareToken}/${payerKey}/${authUser.uid}`,
            payload: true,
            idToken,
            timeoutMs: 7000,
            stageLabel: 'mendaftarkan sesi Payer di Realtime Database',
          });
        } catch (rtdbErr: any) {
          if (isRtdbPermissionDeniedError(rtdbErr)) {
            rtdbWarning =
              'Beberapa aksi RTDB (lihat seluruh bukti masuk / tutup sesi) membutuhkan pembaruan database.rules.json di Firebase Console.';
          } else {
            rtdbWarning =
              'Koneksi Realtime Database tertunda; status pembayaran tetap dapat dikelola.';
          }
        }
      }

      return {
        status: 'authorized',
        payerKey,
        reason: null,
        warning: rtdbWarning,
      };
    } catch (err: any) {
      return {
        status: 'error',
        payerKey,
        reason: formatPaymentHubError(err, 'Memverifikasi akses Payer Link'),
      };
    }
  },

  async fetchPayerMethodsConfig(shareToken: string): Promise<PayerHubMethodsConfig | null> {
    if (!isValidShareTokenFormat(shareToken)) return null;
    const idToken = await FirebaseService.getAuthIdToken().catch(() => null);
    if (!idToken) return null;
    const appCheckToken = await getOptionalAppCheckToken(false).catch(() => null);

    try {
      const restDoc = await firestoreRestGetDocByPath({
        docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken, 'payer_config', 'methods'],
        idToken,
        appCheckToken,
        timeoutMs: 8000,
        stageLabel: 'membaca konfigurasi metode pembayaran Payer',
      });
      if (!restDoc) return null;
      const raw = fromFirestoreRestValue({ mapValue: { fields: restDoc.fields } });
      if (!raw || typeof raw !== 'object') return null;
      return {
        shareToken: typeof raw.shareToken === 'string' ? raw.shareToken : shareToken,
        ownerUid: typeof raw.ownerUid === 'string' ? raw.ownerUid : '',
        staticQrisPayload: typeof raw.staticQrisPayload === 'string' ? raw.staticQrisPayload : null,
        qrisMerchantName: typeof raw.qrisMerchantName === 'string' ? raw.qrisMerchantName : null,
        includeQris: Boolean(raw.includeQris),
        ...(Array.isArray(raw.qrisOptions) ? { qrisOptions: raw.qrisOptions } : {}),
        ...(Array.isArray(raw.availableQrisAccounts) ? { availableQrisAccounts: raw.availableQrisAccounts } : {}),
        ...(Array.isArray(raw.enabledQrisIds) ? { enabledQrisIds: raw.enabledQrisIds } : {}),
        ...(Array.isArray(raw.availableBankAccounts) ? { availableBankAccounts: raw.availableBankAccounts } : {}),
        ...(Array.isArray(raw.enabledBankIds) ? { enabledBankIds: raw.enabledBankIds } : {}),
        ...(Array.isArray(raw.availableEWallets) ? { availableEWallets: raw.availableEWallets } : {}),
        ...(Array.isArray(raw.enabledWalletIds) ? { enabledWalletIds: raw.enabledWalletIds } : {}),
        bankAccounts: Array.isArray(raw.bankAccounts) ? raw.bankAccounts : [],
        eWallets: Array.isArray(raw.eWallets) ? raw.eWallets : [],
        updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
      };
    } catch {
      try {
        const snap = await withTimeout(
          getDoc(doc(db, PAYMENT_HUBS_COLLECTION, shareToken, 'payer_config', 'methods')),
          8000,
          'membaca konfigurasi metode pembayaran'
        );
        return snap.exists() ? (snap.data() as PayerHubMethodsConfig) : null;
      } catch {
        return null;
      }
    }
  },

  subscribePayerMethodsConfig(
    shareToken: string,
    onConfig: (config: PayerHubMethodsConfig) => void
  ): () => void {
    if (!isValidShareTokenFormat(shareToken)) {
      return () => {};
    }
    let destroyed = false;
    let lastUpdated = -1;

    const emit = (cfg: PayerHubMethodsConfig | null) => {
      if (destroyed || !cfg) return;
      const ts = Number(cfg.updatedAt) || 0;
      if (ts >= lastUpdated) {
        lastUpdated = ts;
        onConfig(cfg);
      }
    };

    void this.fetchPayerMethodsConfig(shareToken).then(emit).catch(() => {});

    const unsubSnap = onSnapshot(
      doc(getPublicHubFirestore(), PAYMENT_HUBS_COLLECTION, shareToken, 'payer_config', 'methods'),
      (snap) => {
        if (destroyed || !snap.exists()) return;
        emit(snap.data() as PayerHubMethodsConfig);
      },
      () => {}
    );

    // Lightweight fallback poll every 15s for environments where visitor secondary Auth uses REST
    const pollId = setInterval(() => {
      if (destroyed) return;
      void this.fetchPayerMethodsConfig(shareToken).then(emit).catch(() => {});
    }, 15000);

    return () => {
      destroyed = true;
      unsubSnap();
      clearInterval(pollId);
    };
  },

  async syncOwnerPaymentCatalogToActiveHubs(sessionsOverride?: BillSession[]): Promise<number> {
    const user = FirebaseService.getCurrentUser();
    if (!user || user.isAnonymous) return 0;

    const idToken = await FirebaseService.getIdToken().catch(() => null);
    if (!idToken) return 0;
    const appCheckToken = await getOptionalAppCheckToken(false).catch(() => null);

    const sessions = (sessionsOverride || StorageService.getSessions()).filter(
      (s) =>
        Boolean(s?.paymentHub?.isActive) &&
        isValidShareTokenFormat(s?.paymentHub?.shareToken || '') &&
        (!s.userId || s.userId === user.uid || s.userId.startsWith('user_'))
    );
    if (sessions.length === 0) return 0;

    let syncedCount = 0;
    const now = Date.now();

    await runWithBoundedConcurrency(sessions.slice(0, 10), 3, async (sess) => {
      const shareToken = sess.paymentHub!.shareToken!;
      try {
        const existingDoc = await firestoreRestGetDocByPath({
          docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken, 'payer_config', 'methods'],
          idToken,
          appCheckToken,
          timeoutMs: 6000,
          stageLabel: 'membaca konfigurasi metode hub aktif',
        }).catch(() => null);

        const existingRaw = existingDoc
          ? (fromFirestoreRestValue({ mapValue: { fields: existingDoc.fields } }) as Partial<PayerHubMethodsConfig> | null)
          : null;

        // Sync strictly methods selected/enabled on THIS Bill session (never leak unselected global catalog accounts)
        const resolvedSessMethods = StorageService.resolveSessionPaymentMethods(sess);
        const sessionQris = resolvedSessMethods.includeQris
          ? buildSanitizedQrisCatalogEntries(
              resolvedSessMethods.activeQrisAccounts || [],
              resolvedSessMethods.qrisPayload,
              resolvedSessMethods.qrisName || sess.merchantQrisName
            )
          : [];
        const sessionBanks: BankAccount[] = (resolvedSessMethods.bankAccounts || [])
          .slice(0, 10)
          .map((b, idx) => ({
            id: sanitizeDocId(b.id, `bank_${idx + 1}`, 80),
            bankName: nonEmptyBounded(b.bankName, 'Bank', 80),
            accountNumber: nonEmptyBounded(b.accountNumber, '-', 80),
            accountHolder: nonEmptyBounded(b.accountHolder, 'Pemilik', 120),
            ...(typeof b.isDefault === 'boolean' ? { isDefault: b.isDefault } : {}),
          }));
        const sessionWallets: EWalletAccount[] = (resolvedSessMethods.eWallets || [])
          .slice(0, 10)
          .map((w, idx) => ({
            id: sanitizeDocId(w.id, `wallet_${idx + 1}`, 80),
            walletType: nonEmptyBounded(w.walletType, 'E-Wallet', 80),
            accountNumber: nonEmptyBounded(w.accountNumber, '-', 80),
            accountHolder: nonEmptyBounded(w.accountHolder, 'Pemilik', 120),
            ...(typeof w.isDefault === 'boolean' ? { isDefault: w.isDefault } : {}),
          }));

        // Populate availableQrisAccounts with ALL saved QRIS of Owner in NanSplit + custom payer_* QRIS
        // while keeping activeQris (enabled on Member Link) strictly scoped to sessionQris/existingEnabledQris.
        const mergedQris = buildAllOwnerAvailableQrisCatalog({
          sessionActiveQris: sessionQris,
          allOwnerQrisAccounts: resolvedSessMethods.allQrisAccounts || [],
          existingPayerQris: existingRaw?.availableQrisAccounts,
        });
        const mergedBanks: BankAccount[] = [...sessionBanks];
        for (const b of existingRaw?.availableBankAccounts || []) {
          if (b?.id?.startsWith('payer_') && !mergedBanks.some((o) => o.id === b.id) && mergedBanks.length < 10) {
            mergedBanks.push(b);
          }
        }
        const mergedWallets: EWalletAccount[] = [...sessionWallets];
        for (const w of existingRaw?.availableEWallets || []) {
          if (w?.id?.startsWith('payer_') && !mergedWallets.some((o) => o.id === w.id) && mergedWallets.length < 10) {
            mergedWallets.push(w);
          }
        }

        const existingEnabledQris = Array.isArray(existingRaw?.enabledQrisIds)
          ? existingRaw!.enabledQrisIds!
          : Array.isArray(existingRaw?.qrisOptions)
            ? existingRaw!.qrisOptions!.map((q) => q.id)
            : sessionQris.map((q) => q.id);
        const existingEnabledBanks = Array.isArray(existingRaw?.enabledBankIds)
          ? existingRaw!.enabledBankIds!
          : (existingRaw?.bankAccounts || sess.bankAccounts || []).map((b) => b.id);
        const existingEnabledWallets = Array.isArray(existingRaw?.enabledWalletIds)
          ? existingRaw!.enabledWalletIds!
          : (existingRaw?.eWallets || sess.eWallets || []).map((w) => w.id);

        const prevBankIds = new Set(
          (existingRaw?.availableBankAccounts || []).map((b) => b.id).filter(Boolean)
        );
        const prevWalletIds = new Set(
          (existingRaw?.availableEWallets || []).map((w) => w.id).filter(Boolean)
        );
        const prevQrisIds = new Set(
          (existingRaw?.availableQrisAccounts || []).map((q) => q.id).filter(Boolean)
        );

        const activeBanks = mergedBanks.filter((b) =>
          b.id.startsWith('payer_')
            ? existingEnabledBanks.includes(b.id)
            : sessionBanks.some((sb) => sb.id === b.id) &&
              (existingRaw && prevBankIds.has(b.id) ? existingEnabledBanks.includes(b.id) : true)
        );
        const activeWallets = mergedWallets.filter((w) =>
          w.id.startsWith('payer_')
            ? existingEnabledWallets.includes(w.id)
            : sessionWallets.some((sw) => sw.id === w.id) &&
              (existingRaw && prevWalletIds.has(w.id) ? existingEnabledWallets.includes(w.id) : true)
        );
        const activeQris = mergedQris.filter((q) =>
          q.id.startsWith('payer_')
            ? existingEnabledQris.includes(q.id)
            : sessionQris.some((sq) => sq.id === q.id) &&
              (existingRaw && prevQrisIds.has(q.id) ? existingEnabledQris.includes(q.id) : true)
        );
        const qrisOptions = buildPublicQrisOptionsFromCatalog(activeQris);
        const includeQris = Boolean((existingRaw ? existingRaw.includeQris : resolvedSessMethods.includeQris) && activeQris.length > 0);
        const primaryQris = activeQris[0] || mergedQris[0] || null;

        const nextConfig: PayerHubMethodsConfig = sanitizeForFirestore({
          shareToken,
          ownerUid: user.uid,
          staticQrisPayload: existingRaw?.staticQrisPayload || primaryQris?.payload || null,
          qrisMerchantName: primaryQris?.merchantName || existingRaw?.qrisMerchantName || null,
          includeQris,
          qrisOptions: includeQris ? qrisOptions : [],
          availableQrisAccounts: mergedQris,
          enabledQrisIds: includeQris ? activeQris.map((q) => q.id) : [],
          availableBankAccounts: mergedBanks,
          enabledBankIds: activeBanks.map((b) => b.id),
          availableEWallets: mergedWallets,
          enabledWalletIds: activeWallets.map((w) => w.id),
          bankAccounts: activeBanks,
          eWallets: activeWallets,
          updatedAt: now,
        });

        await firestoreRestPatchDocFields({
          docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken, 'payer_config', 'methods'],
          fields: buildFirestoreRestFields(nextConfig as any),
          updateMaskPaths: [
            'shareToken',
            'ownerUid',
            'staticQrisPayload',
            'qrisMerchantName',
            'includeQris',
            'qrisOptions',
            'availableQrisAccounts',
            'enabledQrisIds',
            'availableBankAccounts',
            'enabledBankIds',
            'availableEWallets',
            'enabledWalletIds',
            'bankAccounts',
            'eWallets',
            'updatedAt',
          ],
          idToken,
          appCheckToken,
          timeoutMs: 7000,
          requireExists: false,
          stageLabel: 'menyinkronkan katalog metode pembayaran NanSplit ke Payment Hub',
        });
        syncedCount++;
      } catch {
        // Non-blocking per-hub sync
      }
    });

    return syncedCount;
  },

  subscribePayerProofs(
    ownerUid: string,
    shareToken: string,
    onProofs: (proofs: TransferProofSubmission[]) => void,
    onError?: (message: string) => void
  ): () => void {
    if (!ownerUid || !isValidShareTokenFormat(shareToken)) {
      return () => {};
    }
    let destroyed = false;
    let unsubscribeRtdb: (() => void) | undefined;
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    let seq = 0;

    const handleRawTree = (rawTree: any) => {
      if (destroyed) return;
      const curSeq = ++seq;
      this._hydrateProofsTree(ownerUid, shareToken, rawTree)
        .then((list) => {
          if (!destroyed && curSeq === seq) {
            onProofs(list);
          }
        })
        .catch(() => {});
    };

    const fetchViaRestOnce = async (allowRetry: boolean): Promise<boolean> => {
      if (destroyed || typeof fetch !== 'function') return false;
      const token = await FirebaseService.getAuthIdToken().catch(() => null);
      if (!token || destroyed) return false;
      await resolveActiveRtdb().catch(() => null);
      const rtdbBase = (cachedActiveRtdbUrl || rtdbDatabaseUrl).replace(/\/+$/, '');
      if (!rtdbBase) return false;
      try {
        const rawTree = await rtdbRestGetJson<any>({
          rtdbBaseUrl: rtdbBase,
          path: `hub_proofs/${ownerUid}/${shareToken}`,
          idToken: token,
          timeoutMs: 8000,
          stageLabel: 'memuat bukti transfer di Mode Payer',
        });
        handleRawTree(rawTree);
        return true;
      } catch (err: any) {
        if (allowRetry && isRtdbPermissionDeniedError(err)) {
          await new Promise((r) => setTimeout(r, 750));
          return fetchViaRestOnce(false);
        }
        return false;
      }
    };

    void fetchViaRestOnce(true);

    resolveRtdbForPublicCaller()
      .then((activeRtdb) => {
        if (destroyed) return;
        const proofsRootRef = rtdbRef(activeRtdb, `hub_proofs/${ownerUid}/${shareToken}`);
        unsubscribeRtdb = rtdbOnValue(
          proofsRootRef,
          (snap) => {
            if (destroyed) return;
            handleRawTree(snap.exists() ? snap.val() : null);
          },
          (err) => {
            if (destroyed) return;
            // Fallback to authenticated REST poll if WebSocket hits transient race condition
            void fetchViaRestOnce(true).then((ok) => {
              if (!ok && !destroyed && onError) {
                onError(formatPaymentHubError(err, 'Memuat bukti transfer di Mode Payer'));
              }
            });
          }
        );
      })
      .catch((err) => {
        if (!destroyed && onError) {
          onError(formatPaymentHubError(err, 'Memuat bukti transfer di Mode Payer'));
        }
      });

    // Periodic lightweight REST sync backup while Payer dashboard stays open
    pollTimer = setInterval(() => {
      if (!destroyed) {
        void fetchViaRestOnce(false);
      }
    }, 12000);

    return () => {
      destroyed = true;
      if (unsubscribeRtdb) unsubscribeRtdb();
      if (pollTimer) clearInterval(pollTimer);
    };
  },

  async reviewProofAsPayer(
    ownerUid: string,
    shareToken: string,
    proof: TransferProofSubmission,
    decision: Exclude<ProofReviewStatus, 'pending_review'>,
    reviewNote?: string
  ): Promise<TransferProofSubmission> {
    const user =
      FirebaseService.getPublicHubAuthUser() ||
      (await FirebaseService.ensureAnonymousVisitorAuth().catch((err) => {
        throw new Error(formatPaymentHubError(err, 'Autentikasi Payer'));
      }));
    const idToken = await FirebaseService.getAuthIdToken().catch(() => null);
    if (!user || !idToken) {
      throw new Error('Sesi Payer tidak aktif. Muat ulang link Payer Anda.');
    }

    const activeRtdb = await resolveRtdbForPublicCaller().catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Menyimpan review bukti'));
    });

    const cleanNote = reviewNote?.trim() ? reviewNote.trim().slice(0, 300) : null;
    const reviewedAt = Date.now();
    const rtdbPath = `hub_proofs/${ownerUid}/${shareToken}/${proof.memberId}/${proof.visitorUid}/${proof.slotId}`;
    const patch: Record<string, any> = {
      status: decision,
      reviewedByUid: user.uid,
      reviewedAt,
      reviewNote: cleanNote,
    };

    let updatedViaRest = false;
    if (idToken && cachedActiveRtdbUrl) {
      try {
        await rtdbRestPatchJson({
          rtdbBaseUrl: cachedActiveRtdbUrl,
          path: rtdbPath,
          payload: patch,
          idToken,
          timeoutMs: 8000,
          stageLabel: 'menyimpan review bukti transfer',
        });
        updatedViaRest = true;
      } catch (restErr: any) {
        if (restErr?.isDefinitiveRuleOrAuthError) {
          throw new Error(formatPaymentHubError(restErr, 'Menyimpan review bukti'));
        }
      }
    }

    if (!updatedViaRest) {
      const slotRef = rtdbRef(activeRtdb, rtdbPath);
      await withTimeout(rtdbUpdate(slotRef, patch), 10000, 'menyimpan review bukti transfer').catch(
        (err) => {
          throw new Error(formatPaymentHubError(err, 'Menyimpan review bukti'));
        }
      );
    }

    await writePublicProofRefBestEffort({
      ownerUid,
      shareToken,
      memberId: proof.memberId,
      proofRef: buildPublicProofRefPayload({
        proofId: proof.proofId,
        visitorUid: proof.visitorUid,
        slotId: proof.slotId,
        status: decision,
        submittedAt: proof.submittedAt || reviewedAt,
      }),
      idToken,
    });

    return {
      ...proof,
      status: decision,
      reviewedByUid: user.uid,
      reviewedAt,
      reviewNote: cleanNote,
    };
  },

  async confirmMemberPaymentStatusAsPayer(params: {
    hub: PublicPaymentHubSummary;
    memberId: string;
    status: PaymentStatus;
  }): Promise<PublicPaymentHubSummary> {
    const { hub, memberId, status } = params;
    const shareToken = hub.shareToken;
    if (!isValidShareTokenFormat(shareToken)) {
      throw new Error('Token Payment Hub tidak valid.');
    }

    const targetMember = (hub.membersSummary || []).find((m) => m.memberId === memberId);
    if (!targetMember) {
      throw new Error('Anggota tidak ditemukan pada tagihan ini.');
    }
    if (targetMember.isPayer && status !== 'manually_paid') {
      throw new Error('Status Payer utama selalu lunas.');
    }

    const user =
      FirebaseService.getPublicHubAuthUser() ||
      (await FirebaseService.ensureAnonymousVisitorAuth().catch((err) => {
        throw new Error(formatPaymentHubError(err, 'Autentikasi Payer'));
      }));
    const idToken = await FirebaseService.getAuthIdToken().catch(() => null);
    if (!user || !idToken) {
      throw new Error('Sesi Payer tidak aktif. Muat ulang halaman.');
    }
    const appCheckToken = await getOptionalAppCheckToken(false).catch(() => null);
    const now = Date.now();

    // Fetch latest hub doc so we never overwrite concurrent bank/member status updates
    let latestHub = hub;
    try {
      const latestDoc = await firestoreRestGetDocByPath({
        docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken],
        idToken,
        appCheckToken,
        timeoutMs: 8000,
        stageLabel: 'membaca status terbaru Payment Hub',
      });
      if (latestDoc) {
        const parsed = parsePublicHubSummaryFromRestFields(latestDoc.fields, shareToken);
        if (parsed) latestHub = parsed;
      }
    } catch {}

    const nextMembersSummary = (latestHub.membersSummary || []).map((m) =>
      m.memberId === memberId
        ? {
            memberId: m.memberId,
            name: m.name,
            color: m.color,
            finalTotal: m.finalTotal,
            paymentStatus: status,
            isPayer: Boolean(m.isPayer),
          }
        : {
            memberId: m.memberId,
            name: m.name,
            color: m.color,
            finalTotal: m.finalTotal,
            paymentStatus: m.paymentStatus,
            isPayer: Boolean(m.isPayer),
          }
    );

    const updatedHub: PublicPaymentHubSummary = {
      ...latestHub,
      membersSummary: nextMembersSummary,
      updatedAt: now,
    };

    let updatedViaRest = false;
    if (typeof fetch === 'function') {
      try {
        await firestoreRestPatchDocFields({
          docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken],
          fields: {
            membersSummary: toFirestoreRestValue(nextMembersSummary),
            updatedAt: { integerValue: String(Math.trunc(now)) },
          },
          updateMaskPaths: ['membersSummary', 'updatedAt'],
          idToken,
          appCheckToken,
          timeoutMs: 8000,
          requireExists: true,
          stageLabel: 'memperbarui status lunas oleh Payer',
        });
        await firestoreRestPatchDocFields({
          docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken, 'member_details', memberId],
          fields: {
            paymentStatus: { stringValue: status },
            updatedAt: { integerValue: String(Math.trunc(now)) },
          },
          updateMaskPaths: ['paymentStatus', 'updatedAt'],
          idToken,
          appCheckToken,
          timeoutMs: 6000,
          requireExists: true,
          stageLabel: 'memperbarui detail status anggota',
        }).catch(() => {});
        updatedViaRest = true;
      } catch (restErr: any) {
        if (restErr?.isDefinitiveRuleOrAuthError) {
          throw new Error(formatPaymentHubError(restErr, 'Memperbarui status pembayaran'));
        }
      }
    }

    if (!updatedViaRest) {
      const hubRef = doc(db, PAYMENT_HUBS_COLLECTION, shareToken);
      const detailRef = doc(db, PAYMENT_HUBS_COLLECTION, shareToken, 'member_details', memberId);
      const batch = writeBatch(db);
      batch.update(hubRef, {
        membersSummary: nextMembersSummary,
        updatedAt: now,
      });
      batch.update(detailRef, {
        paymentStatus: status,
        updatedAt: now,
      });
      await withTimeout(batch.commit(), 10000, 'memperbarui status pembayaran oleh Payer').catch(
        (err) => {
          throw new Error(formatPaymentHubError(err, 'Memperbarui status pembayaran'));
        }
      );
    }

    return updatedHub;
  },

  async setHubClosedStateAsPayer(params: {
    ownerUid: string;
    shareToken: string;
    isClosed: boolean;
    memberIds: string[];
  }): Promise<boolean> {
    const { ownerUid, shareToken, isClosed, memberIds } = params;
    if (!ownerUid || !isValidShareTokenFormat(shareToken)) {
      throw new Error('Identitas Payment Hub tidak valid.');
    }

    const user =
      FirebaseService.getPublicHubAuthUser() ||
      (await FirebaseService.ensureAnonymousVisitorAuth().catch((err) => {
        throw new Error(formatPaymentHubError(err, 'Autentikasi Payer'));
      }));
    const idToken = await FirebaseService.getAuthIdToken().catch(() => null);
    if (!user || !idToken) {
      throw new Error('Sesi Payer tidak aktif.');
    }

    const membersMap: Record<string, true> = isClosed
      ? buildClosedRegistryMembersMap()
      : (() => {
          const map: Record<string, true> = {};
          memberIds.slice(0, 20).forEach((mId) => {
            if (mId && mId !== '__closed__' && mId !== '__deleted__') {
              map[mId] = true;
            }
          });
          return map;
        })();

    if (!isClosed && Object.keys(membersMap).length === 0) {
      throw new Error('Daftar anggota tidak ditemukan untuk membuka kembali sesi.');
    }

    const now = Date.now();
    await resolveActiveRtdb();
    await writeRtdbJsonFast({
      path: `hub_registry/${ownerUid}/${shareToken}/members`,
      payload: membersMap,
      idToken,
      timeoutMs: 8000,
      stageLabel: isClosed ? 'menutup sesi pembayaran' : 'membuka kembali sesi pembayaran',
    }).catch((err) => {
      throw new Error(formatPaymentHubError(err, 'Status Tutup Tagihan'));
    });

    writeRtdbJsonFast({
      path: `hub_registry/${ownerUid}/${shareToken}/updatedAt`,
      payload: now,
      idToken,
      timeoutMs: 6000,
      stageLabel: 'memperbarui waktu registri',
    }).catch(() => {});

    return isClosed;
  },

  async updateHubPaymentMethodsAsPayer(params: {
    hub: PublicPaymentHubSummary;
    staticQrisPayload?: string | null;
    qrisMerchantName?: string | null;
    includeQris: boolean;
    bankAccounts: BankAccount[];
    eWallets: EWalletAccount[];
    availableQrisAccounts?: Array<SavedQrisAccount | PayerQrisCatalogEntry>;
    enabledQrisIds?: string[];
    availableBankAccounts?: BankAccount[];
    enabledBankIds?: string[];
    availableEWallets?: EWalletAccount[];
    enabledWalletIds?: string[];
  }): Promise<{ hub: PublicPaymentHubSummary; config: PayerHubMethodsConfig }> {
    const { hub, staticQrisPayload, qrisMerchantName, includeQris } = params;
    const shareToken = hub.shareToken;
    if (!isValidShareTokenFormat(shareToken)) {
      throw new Error('Token Payment Hub tidak valid.');
    }

    const user =
      FirebaseService.getPublicHubAuthUser() ||
      (await FirebaseService.ensureAnonymousVisitorAuth().catch((err) => {
        throw new Error(formatPaymentHubError(err, 'Autentikasi Payer'));
      }));
    const idToken = await FirebaseService.getAuthIdToken().catch(() => null);
    if (!user || !idToken) {
      throw new Error('Sesi Payer tidak aktif.');
    }
    const appCheckToken = await getOptionalAppCheckToken(false).catch(() => null);
    const now = Date.now();

    const sanitizeBanksList = (items: BankAccount[]): BankAccount[] =>
      (items || []).slice(0, 10).map((b, idx) => ({
        id: sanitizeDocId(b.id, `bank_${idx + 1}`, 80),
        bankName: nonEmptyBounded(b.bankName, 'Bank', 80),
        accountNumber: nonEmptyBounded(b.accountNumber, '-', 80),
        accountHolder: nonEmptyBounded(b.accountHolder, 'Pemilik', 120),
        ...(typeof b.isDefault === 'boolean' ? { isDefault: b.isDefault } : {}),
      }));

    const sanitizeWalletsList = (items: EWalletAccount[]): EWalletAccount[] =>
      (items || []).slice(0, 10).map((w, idx) => ({
        id: sanitizeDocId(w.id, `wallet_${idx + 1}`, 80),
        walletType: nonEmptyBounded(w.walletType, 'E-Wallet', 80),
        accountNumber: nonEmptyBounded(w.accountNumber, '-', 80),
        accountHolder: nonEmptyBounded(w.accountHolder, 'Pemilik', 120),
        ...(typeof w.isDefault === 'boolean' ? { isDefault: w.isDefault } : {}),
      }));

    const fullBankCatalog = sanitizeBanksList(
      params.availableBankAccounts && params.availableBankAccounts.length > 0
        ? params.availableBankAccounts
        : params.bankAccounts || []
    );
    const fullWalletCatalog = sanitizeWalletsList(
      params.availableEWallets && params.availableEWallets.length > 0
        ? params.availableEWallets
        : params.eWallets || []
    );

    const enabledBankIdSet = new Set(
      Array.isArray(params.enabledBankIds)
        ? params.enabledBankIds
        : (params.bankAccounts || []).map((b) => sanitizeDocId(b.id, '', 80)).filter(Boolean)
    );
    const enabledWalletIdSet = new Set(
      Array.isArray(params.enabledWalletIds)
        ? params.enabledWalletIds
        : (params.eWallets || []).map((w) => sanitizeDocId(w.id, '', 80)).filter(Boolean)
    );

    const sanitizedBanks = Array.isArray(params.enabledBankIds)
      ? fullBankCatalog.filter((b) => enabledBankIdSet.has(b.id))
      : sanitizeBanksList(params.bankAccounts || []);
    const sanitizedWallets = Array.isArray(params.enabledWalletIds)
      ? fullWalletCatalog.filter((w) => enabledWalletIdSet.has(w.id))
      : sanitizeWalletsList(params.eWallets || []);

    const fullQrisCatalog = buildSanitizedQrisCatalogEntries(
      params.availableQrisAccounts || [],
      staticQrisPayload,
      qrisMerchantName || hub.qrisMerchantName
    );
    const enabledQrisIdSet = new Set(
      Array.isArray(params.enabledQrisIds)
        ? params.enabledQrisIds
        : includeQris && fullQrisCatalog[0]
          ? [fullQrisCatalog[0].id]
          : []
    );
    const activeQrisEntries = includeQris
      ? fullQrisCatalog.filter((q) => enabledQrisIdSet.has(q.id))
      : [];
    const activeQrisOptions = buildPublicQrisOptionsFromCatalog(activeQrisEntries);

    const cleanQrisPayload =
      activeQrisEntries[0]?.payload ||
      (typeof staticQrisPayload === 'string' && staticQrisPayload.trim().length > 0
        ? staticQrisPayload.trim().slice(0, 1024)
        : fullQrisCatalog[0]?.payload || null);
    const effectiveHasQris = Boolean(includeQris && activeQrisEntries.length > 0);
    const cleanMerchantName = effectiveHasQris
      ? boundedStr(
          activeQrisEntries[0]?.merchantName || activeQrisEntries[0]?.name || qrisMerchantName || hub.qrisMerchantName,
          'QRIS',
          120
        )
      : qrisMerchantName?.trim()
        ? qrisMerchantName.trim().slice(0, 120)
        : null;

    // Preserve latest server membersSummary while updating bankAccounts/eWallets/hasQris/qrisMerchantName/qrisOptions
    let latestHub = hub;
    try {
      const latestDoc = await firestoreRestGetDocByPath({
        docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken],
        idToken,
        appCheckToken,
        timeoutMs: 8000,
        stageLabel: 'membaca ringkasan terbaru Payment Hub',
      });
      if (latestDoc) {
        const parsed = parsePublicHubSummaryFromRestFields(latestDoc.fields, shareToken);
        if (parsed) latestHub = parsed;
      }
    } catch {}

    const safeMembersSummary = (latestHub.membersSummary || []).map((m) => ({
      memberId: m.memberId,
      name: m.name,
      color: m.color,
      finalTotal: m.finalTotal,
      paymentStatus: m.paymentStatus,
      isPayer: Boolean(m.isPayer),
    }));

    const nextConfig: PayerHubMethodsConfig = sanitizeForFirestore({
      shareToken,
      ownerUid: latestHub.ownerUid,
      staticQrisPayload: cleanQrisPayload,
      qrisMerchantName: cleanMerchantName,
      includeQris: effectiveHasQris,
      qrisOptions: activeQrisOptions,
      availableQrisAccounts: fullQrisCatalog,
      enabledQrisIds: activeQrisEntries.map((q) => q.id),
      availableBankAccounts: fullBankCatalog,
      enabledBankIds: sanitizedBanks.map((b) => b.id),
      availableEWallets: fullWalletCatalog,
      enabledWalletIds: sanitizedWallets.map((w) => w.id),
      bankAccounts: sanitizedBanks,
      eWallets: sanitizedWallets,
      updatedAt: now,
    });

    // 1. Update payment_hubs/{shareToken} allowed Payer fields
    const hubFieldsPatch: Record<string, any> = {
      membersSummary: toFirestoreRestValue(safeMembersSummary),
      bankAccounts: toFirestoreRestValue(sanitizedBanks),
      eWallets: toFirestoreRestValue(sanitizedWallets),
      hasQris: { booleanValue: effectiveHasQris },
      qrisMerchantName: effectiveHasQris && cleanMerchantName
        ? { stringValue: cleanMerchantName }
        : { nullValue: null },
      qrisOptions: toFirestoreRestValue(activeQrisOptions),
      updatedAt: { integerValue: String(Math.trunc(now)) },
    };

    let hubPatched = false;
    if (typeof fetch === 'function') {
      try {
        await firestoreRestPatchDocFields({
          docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken],
          fields: hubFieldsPatch,
          updateMaskPaths: [
            'membersSummary',
            'bankAccounts',
            'eWallets',
            'hasQris',
            'qrisMerchantName',
            'qrisOptions',
            'updatedAt',
          ],
          idToken,
          appCheckToken,
          timeoutMs: 8000,
          requireExists: true,
          stageLabel: 'memperbarui metode pembayaran tagihan',
        });
        hubPatched = true;
      } catch (restErr: any) {
        if (restErr?.isDefinitiveRuleOrAuthError) {
          throw new Error(formatPaymentHubError(restErr, 'Memperbarui metode pembayaran'));
        }
      }
    }

    if (!hubPatched) {
      await withTimeout(
        updateDoc(doc(db, PAYMENT_HUBS_COLLECTION, shareToken), {
          membersSummary: safeMembersSummary,
          bankAccounts: sanitizedBanks,
          eWallets: sanitizedWallets,
          hasQris: effectiveHasQris,
          qrisMerchantName: effectiveHasQris ? cleanMerchantName : null,
          qrisOptions: activeQrisOptions,
          updatedAt: now,
        }),
        10000,
        'memperbarui metode pembayaran'
      ).catch((err) => {
        throw new Error(formatPaymentHubError(err, 'Memperbarui metode pembayaran'));
      });
    }

    // 2. Persist full Payer methods config (catalog + active selection) for Payer & Owner sync
    try {
      await firestoreRestPatchDocFields({
        docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken, 'payer_config', 'methods'],
        fields: buildFirestoreRestFields(nextConfig as any),
        updateMaskPaths: [
          'shareToken',
          'ownerUid',
          'staticQrisPayload',
          'qrisMerchantName',
          'includeQris',
          'qrisOptions',
          'availableQrisAccounts',
          'enabledQrisIds',
          'availableBankAccounts',
          'enabledBankIds',
          'availableEWallets',
          'enabledWalletIds',
          'bankAccounts',
          'eWallets',
          'updatedAt',
        ],
        idToken,
        appCheckToken,
        timeoutMs: 8000,
        requireExists: false,
        stageLabel: 'menyimpan konfigurasi QRIS & rekening Payer',
      });
    } catch {
      await withTimeout(
        setDoc(
          doc(db, PAYMENT_HUBS_COLLECTION, shareToken, 'payer_config', 'methods'),
          nextConfig
        ),
        8000,
        'menyimpan konfigurasi QRIS & rekening Payer'
      ).catch(() => {});
    }

    // 3. Regenerate dynamic per-member qrisPayload & qrisOptions across member_details
    await runWithBoundedConcurrency(safeMembersSummary, 4, async (m) => {
      const memberQrisOpts = effectiveHasQris
        ? buildMemberQrisOptionsForAmount(activeQrisEntries, m.finalTotal, Boolean(m.isPayer))
        : [];
      const nextMemberQris = memberQrisOpts[0]?.payload || null;

      try {
        await firestoreRestPatchDocFields({
          docPathSegments: [PAYMENT_HUBS_COLLECTION, shareToken, 'member_details', m.memberId],
          fields: {
            qrisPayload: nextMemberQris ? { stringValue: nextMemberQris } : { nullValue: null },
            qrisOptions: toFirestoreRestValue(memberQrisOpts),
            updatedAt: { integerValue: String(Math.trunc(now)) },
          },
          updateMaskPaths: ['qrisPayload', 'qrisOptions', 'updatedAt'],
          idToken,
          appCheckToken,
          timeoutMs: 6000,
          requireExists: true,
          stageLabel: `memperbarui QRIS anggota ${m.name}`,
        });
      } catch {
        await updateDoc(
          doc(db, PAYMENT_HUBS_COLLECTION, shareToken, 'member_details', m.memberId),
          {
            qrisPayload: nextMemberQris,
            qrisOptions: memberQrisOpts,
            updatedAt: now,
          }
        ).catch(() => {});
      }
    });

    const updatedHub: PublicPaymentHubSummary = {
      ...latestHub,
      membersSummary: safeMembersSummary,
      bankAccounts: sanitizedBanks,
      eWallets: sanitizedWallets,
      hasQris: effectiveHasQris,
      qrisMerchantName: effectiveHasQris ? cleanMerchantName : null,
      qrisOptions: activeQrisOptions,
      updatedAt: now,
    };

    return { hub: updatedHub, config: nextConfig };
  },

  async verifyProofReportAsPayer(
    proof: TransferProofSubmission,
    payerKey: string
  ): Promise<boolean> {
    if (
      !proof?.proofId ||
      !proof?.shareToken ||
      !proof?.sessionId ||
      !proof?.ownerUid ||
      !proof?.memberId ||
      !proof?.payloadSha256 ||
      !proof?.verificationReportJson ||
      !proof?.reportSignature ||
      !/^[a-f0-9]{64}$/.test(proof.reportSignature) ||
      !PAYER_KEY_REGEX.test(payerKey || '')
    ) {
      return false;
    }

    const token = await FirebaseService.getAuthIdToken().catch(() => null);
    if (!token) return false;
    const appCheckToken = await getOptionalAppCheckToken(false).catch(() => null);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'X-Payer-Key': payerKey,
      ...(appCheckToken ? { 'X-Firebase-AppCheck': appCheckToken } : {}),
    };

    const resp = await fetchWithTimeout(
      '/api/payment-hub/verify-proof-report',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          proofId: proof.proofId,
          shareToken: proof.shareToken,
          sessionId: proof.sessionId,
          ownerUid: proof.ownerUid,
          memberId: proof.memberId,
          payloadSha256: proof.payloadSha256,
          verificationReportJson: proof.verificationReportJson,
          reportSignature: proof.reportSignature,
          payerKey,
        }),
      },
      10000,
      'verifikasi tanda tangan laporan bukti (Payer)'
    );

    if (!resp.ok) return false;
    const data = await resp.json().catch(() => null);
    return Boolean(data?.success && data?.valid === true);
  },

  async requestAiVerificationAsPayer(params: {
    ownerUid: string;
    shareToken: string;
    payerKey: string;
    proof: TransferProofSubmission;
    currency: string;
    expectedAmount: number;
    trigger?: 'auto' | 'manual_retry' | 'auto_sync';
    sessionContext?: {
      sessionName?: string;
      billDates?: string[];
      billCreatedAt?: number | string | null;
      receiptDates?: string[];
      dueDate?: string | null;
      payerName?: string;
      qrisMerchantName?: string;
      bankAccounts?: Array<{ bankName: string; accountNumber: string; accountHolder: string }>;
      eWallets?: Array<{ walletType: string; accountNumber: string; accountHolder: string }>;
    };
    otherProofs?: TransferProofSubmission[];
    onStatusChange?: (partial: Partial<TransferProofSubmission>) => void;
  }): Promise<TransferProofSubmission> {
    const {
      ownerUid,
      shareToken,
      payerKey,
      proof,
      currency,
      expectedAmount,
      trigger = 'manual_retry',
      sessionContext,
      otherProofs = [],
      onStatusChange,
    } = params;

    if (!PAYER_KEY_REGEX.test(payerKey || '')) {
      throw new Error('Kunci Payer Link tidak valid.');
    }

    if (trigger !== 'manual_retry' && proof.aiHintStatus === 'available' && proof.verificationReport) {
      return proof;
    }

    const jobKey = `payer:${ownerUid}:${shareToken}:${proof.proofId}`;
    const existingJob = inFlightAiProofJobs.get(jobKey);
    if (existingJob) {
      return existingJob;
    }

    const task = (async (): Promise<TransferProofSubmission> => {
      const user =
        FirebaseService.getPublicHubAuthUser() ||
        (await FirebaseService.ensureAnonymousVisitorAuth().catch((err) => {
          throw new Error(formatPaymentHubError(err, 'Autentikasi Payer'));
        }));
      const idToken = await FirebaseService.getAuthIdToken().catch(() => null);
      if (!user || !idToken) {
        throw new Error('Token sesi Payer tidak tersedia.');
      }
      const appCheckToken = await getOptionalAppCheckToken(false).catch(() => null);

      let imageBase64 = this.getCachedProofImageDataUrl(proof);
      if (!imageBase64) {
        imageBase64 = await this.fetchPublicMemberProofImageDataUrl(
          ownerUid,
          shareToken,
          proof.memberId,
          {
            proofId: proof.proofId,
            visitorUid: proof.visitorUid,
            slotId: proof.slotId,
          }
        ).catch(() => null);
      }
      if (!imageBase64) {
        throw new Error('Data gambar bukti tidak tersedia di memori.');
      }

      const otherProofSummaries = otherProofs
        .filter((p) => p.proofId !== proof.proofId)
        .slice(0, 25)
        .map((p) => ({
          proofId: p.proofId,
          memberId: p.memberId,
          memberName: p.memberName,
          payloadSha256: p.payloadSha256,
          transactionReference:
            p.verificationReport?.extracted?.transactionReference ||
            p.verificationReport?.extracted?.referenceNumber ||
            p.verificationReport?.extracted?.transactionId ||
            null,
          submittedAt: p.submittedAt,
        }));

      const persistAiStatusToRtdb = async (
        statusToWrite: TransferProofSubmission['aiHintStatus'],
        hintToWrite: TransferProofAiHint | null,
        reportJsonToWrite?: string | null,
        signatureToWrite?: string | null,
        aiLastErrorToWrite?: string | null,
        jobMeta?: {
          aiJobState?: TransferProofSubmission['aiJobState'];
          aiRetryCount?: number | null;
          aiNextRetryAt?: number | null;
        }
      ): Promise<void> => {
        const activeRtdb = await resolveRtdbForPublicCaller().catch(() => null);
        if (!activeRtdb) return;

        const rtdbPath = `hub_proofs/${ownerUid}/${shareToken}/${proof.memberId}/${proof.visitorUid}/${proof.slotId}`;
        const slotRef = rtdbRef(activeRtdb, rtdbPath);
        const latestToken = await FirebaseService.getAuthIdToken().catch(() => idToken);

        const patch: Record<string, any> = {
          aiHintStatus: statusToWrite,
          aiHint: hintToWrite,
          aiLastError: aiLastErrorToWrite ? aiLastErrorToWrite.slice(0, 300) : null,
          ...(jobMeta?.aiJobState !== undefined ? { aiJobState: jobMeta.aiJobState } : {}),
          ...(jobMeta?.aiRetryCount !== undefined ? { aiRetryCount: jobMeta.aiRetryCount } : {}),
          ...(jobMeta?.aiNextRetryAt !== undefined ? { aiNextRetryAt: jobMeta.aiNextRetryAt } : {}),
        };
        if (
          typeof reportJsonToWrite === 'string' &&
          reportJsonToWrite.length > 0 &&
          reportJsonToWrite.length <= 45000
        ) {
          patch.verificationReportJson = reportJsonToWrite;
        }
        if (
          typeof signatureToWrite === 'string' &&
          /^[a-f0-9]{64}$/.test(signatureToWrite) &&
          patch.verificationReportJson
        ) {
          patch.reportSignature = signatureToWrite;
        }

        const writePatch = async (payload: Record<string, any>) => {
          if (latestToken && cachedActiveRtdbUrl) {
            try {
              await rtdbRestPatchJson({
                rtdbBaseUrl: cachedActiveRtdbUrl,
                path: rtdbPath,
                payload,
                idToken: latestToken,
                timeoutMs: 8000,
                stageLabel: 'menyimpan catatan AI ke RTDB',
              });
              return;
            } catch (restErr: any) {
              if (restErr?.isDefinitiveRuleOrAuthError || isRtdbPermissionDeniedError(restErr)) {
                throw restErr;
              }
            }
          }
          await withTimeout(rtdbUpdate(slotRef, payload), 10000, 'menyimpan catatan AI ke RTDB');
        };

        await patchProofAiMetadataWithFallback({
          fullPatch: patch,
          writePatch,
        }).catch(() => {});
      };

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
        'X-Payer-Key': payerKey,
        ...(appCheckToken ? { 'X-Firebase-AppCheck': appCheckToken } : {}),
      };
      const requestBody = JSON.stringify({
        proofId: proof.proofId,
        shareToken,
        sessionId: proof.sessionId,
        ownerUid,
        memberId: proof.memberId,
        payerKey,
        imageBase64,
        mimeType: 'image/jpeg',
        currency,
        expectedAmount: Math.max(0, Math.round(expectedAmount || 0)),
        userConsented: true,
        context: {
          memberName: proof.memberName,
          sessionName: sessionContext?.sessionName,
          billDates: sessionContext?.billDates || [],
          billCreatedAt: sessionContext?.billCreatedAt,
          receiptDates: sessionContext?.receiptDates || [],
          dueDate: sessionContext?.dueDate,
          senderNote: proof.senderNote || undefined,
          payerName: sessionContext?.payerName,
          qrisMerchantName: sessionContext?.qrisMerchantName,
          bankAccounts: sessionContext?.bankAccounts || [],
          eWallets: sessionContext?.eWallets || [],
          currentProofId: proof.proofId,
          otherProofs: otherProofSummaries,
        },
      });

      onStatusChange?.({
        aiInProgress: true,
        aiJobState: 'analyzing',
        aiRetryCount: 0,
        aiNextRetryAt: null,
        aiLastError: null,
      });

      let data: any = {};
      let lastRespStatus = 0;
      let lastErrMsg = '';

      for (let attempt = 0; attempt <= CLIENT_AI_MAX_AUTO_RETRIES; attempt++) {
        try {
          const resp = await fetchWithTimeout(
            '/api/payment-hub/analyze-proof-hint',
            { method: 'POST', headers, body: requestBody },
            28000,
            'verifikasi AI bukti transfer oleh Payer'
          );
          lastRespStatus = resp.status;
          const rawBody = await resp.text();
          if (rawBody) {
            try {
              data = JSON.parse(rawBody);
            } catch {
              data = {};
              lastErrMsg = `Respons server AI tidak valid (HTTP ${resp.status}). Silakan klik Coba Lagi Analisis.`;
            }
          }

          if (resp.ok && data?.success) {
            break;
          }

          const isRateLimit = resp.status === 429 || data?.errorCode === 'rate_limited';
          const isFatal =
            data?.errorCode === 'quota_exhausted' ||
            data?.errorCode === 'auth' ||
            data?.errorCode === 'missing_key' ||
            resp.status === 400 ||
            resp.status === 401;
          const retryable = !isFatal && Boolean(data?.retryable ?? (isRateLimit || resp.status >= 500));
          lastErrMsg = data?.error || lastErrMsg || `Analisa AI tidak tersedia (HTTP ${resp.status}).`;

          if (!retryable || attempt >= CLIENT_AI_MAX_AUTO_RETRIES) {
            const finalStatus: TransferProofSubmission['aiHintStatus'] =
              isRateLimit || data?.errorCode === 'quota_exhausted' ? 'rate_limited' : 'unavailable';
            await persistAiStatusToRtdb(finalStatus, null, null, null, lastErrMsg, {
              aiJobState: 'pending_reanalysis',
              aiRetryCount: attempt + 1,
              aiNextRetryAt: null,
            });
            onStatusChange?.({
              aiInProgress: false,
              aiHintStatus: finalStatus,
              aiJobState: 'pending_reanalysis',
              aiRetryCount: attempt + 1,
              aiNextRetryAt: null,
              aiLastError: lastErrMsg,
            });
            throw new Error(lastErrMsg);
          }

          const waitMs = Math.min(
            10000,
            Math.max(1500, Number(data?.retryAfterMs) || 1800 * Math.pow(2, attempt) + Math.floor(Math.random() * 500))
          );
          const nextAt = Date.now() + waitMs;
          const statusSoFar: TransferProofSubmission['aiHintStatus'] = isRateLimit ? 'rate_limited' : 'unavailable';
          onStatusChange?.({
            aiInProgress: true,
            aiHintStatus: statusSoFar,
            aiJobState: 'retrying_auto',
            aiRetryCount: attempt + 1,
            aiNextRetryAt: nextAt,
            aiLastError: lastErrMsg,
          });
          await persistAiStatusToRtdb(statusSoFar, null, null, null, lastErrMsg, {
            aiJobState: 'retrying_auto',
            aiRetryCount: attempt + 1,
            aiNextRetryAt: nextAt,
          });
          await new Promise((r) => setTimeout(r, waitMs));
        } catch (err: any) {
          if (lastErrMsg && err?.message === lastErrMsg) {
            throw err;
          }
          lastErrMsg = err?.message || 'Gagal menjalankan analisa AI bukti transfer.';
          if (attempt >= CLIENT_AI_MAX_AUTO_RETRIES) {
            const finalStatus: TransferProofSubmission['aiHintStatus'] =
              lastRespStatus === 429 ? 'rate_limited' : 'unavailable';
            await persistAiStatusToRtdb(finalStatus, null, null, null, lastErrMsg, {
              aiJobState: 'pending_reanalysis',
              aiRetryCount: attempt + 1,
              aiNextRetryAt: null,
            });
            onStatusChange?.({
              aiInProgress: false,
              aiHintStatus: finalStatus,
              aiJobState: 'pending_reanalysis',
              aiRetryCount: attempt + 1,
              aiNextRetryAt: null,
              aiLastError: lastErrMsg,
            });
            throw new Error(lastErrMsg);
          }

          const waitMs = 1800 * Math.pow(2, attempt) + Math.floor(Math.random() * 500);
          const nextAt = Date.now() + waitMs;
          onStatusChange?.({
            aiInProgress: true,
            aiHintStatus: 'unavailable',
            aiJobState: 'retrying_auto',
            aiRetryCount: attempt + 1,
            aiNextRetryAt: nextAt,
            aiLastError: lastErrMsg,
          });
          await persistAiStatusToRtdb('unavailable', null, null, null, lastErrMsg, {
            aiJobState: 'retrying_auto',
            aiRetryCount: attempt + 1,
            aiNextRetryAt: nextAt,
          });
          await new Promise((r) => setTimeout(r, waitMs));
        }
      }

      const sanitizedHint = sanitizeAiHintForRtdb(data.aiHint);
      const nextAiStatus: TransferProofSubmission['aiHintStatus'] =
        sanitizedHint || data?.verificationReport ? 'available' : 'unavailable';
      const reportJson =
        typeof data?.verificationReportJson === 'string' &&
        data.verificationReportJson.length > 0 &&
        data.verificationReportJson.length <= 45000
          ? data.verificationReportJson
          : null;
      const reportSignature =
        typeof data?.reportSignature === 'string' && /^[a-f0-9]{64}$/.test(data.reportSignature)
          ? data.reportSignature
          : null;

      let verificationReport: ProofVerificationReport | null =
        data?.verificationReport && typeof data.verificationReport === 'object'
          ? (data.verificationReport as ProofVerificationReport)
          : null;

      if (verificationReport) {
        const prevHistory: ProofAnalysisHistoryEntry[] = Array.isArray(
          proof.verificationReport?.analysisHistory
        )
          ? proof.verificationReport!.analysisHistory!
          : [];
        const entry: ProofAnalysisHistoryEntry = {
          analyzedAt: verificationReport.analyzedAt,
          verdict: verificationReport.verdict,
          riskLevel:
            verificationReport.riskLevel ||
            (verificationReport.verdict === 'high_fraud_risk'
              ? 'high'
              : verificationReport.verdict === 'likely_valid'
                ? 'low'
                : 'medium'),
          riskScore: verificationReport.riskScore,
          confidenceScore: verificationReport.confidenceScore,
          decision: verificationReport.decision || 'manual_review',
          decisionReason: verificationReport.decisionReason || verificationReport.recommendedAction,
          trigger,
        };
        verificationReport = {
          ...verificationReport,
          analysisHistory: [...prevHistory, entry].slice(-10),
        };
      }

      await persistAiStatusToRtdb(nextAiStatus, sanitizedHint, reportJson, reportSignature, null, {
        aiJobState: 'completed',
        aiRetryCount: 0,
        aiNextRetryAt: null,
      });

      return {
        ...proof,
        aiHintStatus: nextAiStatus,
        aiHint: sanitizedHint,
        verificationReport,
        verificationReportJson: reportJson,
        reportSignature,
        aiLastError: null,
        aiInProgress: false,
        aiJobState: 'completed',
        aiRetryCount: 0,
        aiNextRetryAt: null,
      };
    })();

    inFlightAiProofJobs.set(jobKey, task);
    try {
      return await task;
    } finally {
      if (inFlightAiProofJobs.get(jobKey) === task) {
        inFlightAiProofJobs.delete(jobKey);
      }
    }
  },

  subscribeOwnerHubReconciliation(params: {
    getLatestSession: () => BillSession;
    onReconciledUpdate: (updatedSession: BillSession) => void;
  }): () => void {
    const initial = params.getLatestSession();
    const shareToken = initial.paymentHub?.shareToken || '';
    const ownerUid = FirebaseService.getCurrentUser()?.uid || '';
    if (!shareToken || !ownerUid || !initial.paymentHub?.isActive) {
      return () => {};
    }

    let destroyed = false;
    let latestHub: PublicPaymentHubSummary | null = null;
    let latestMethods: PayerHubMethodsConfig | null = null;
    let latestClosed: boolean | null = null;

    const applyReconciliation = () => {
      if (destroyed) return;
      const current = params.getLatestSession();
      if (!current.paymentHub?.shareToken || current.paymentHub.shareToken !== shareToken) return;
      const res = reconcileHubUpdatesIntoSession({
        session: current,
        hubSummary: latestHub,
        methodsConfig: latestMethods,
        isClosed: latestClosed,
      });
      if (res.changed) {
        params.onReconciledUpdate(res.session);
        // Persist owner's session doc in background without re-triggering publishOrSyncHub
        FirebaseService.saveSession(res.session, false).catch(() => {});
      }
    };

    const unsubHub = onSnapshot(
      doc(db, PAYMENT_HUBS_COLLECTION, shareToken),
      (snap) => {
        if (destroyed || !snap.exists()) return;
        latestHub = snap.data() as PublicPaymentHubSummary;
        applyReconciliation();
      },
      () => {}
    );

    const unsubMethods = onSnapshot(
      doc(db, PAYMENT_HUBS_COLLECTION, shareToken, 'payer_config', 'methods'),
      (snap) => {
        if (destroyed || !snap.exists()) return;
        latestMethods = snap.data() as PayerHubMethodsConfig;
        applyReconciliation();
      },
      () => {}
    );

    const unsubClosed = this.subscribeHubClosedState(ownerUid, shareToken, (closed) => {
      if (destroyed) return;
      latestClosed = closed;
      applyReconciliation();
    });

    return () => {
      destroyed = true;
      unsubHub();
      unsubMethods();
      unsubClosed();
    };
  },
};

export function collectSessionReceiptDates(session: BillSession): string[] {
  const dates = new Set<string>();
  for (const r of session.receipts || []) {
    if (r?.date && r.date.trim()) {
      dates.add(r.date.trim());
    }
  }
  return Array.from(dates);
}

export function collectSessionBillDates(session: BillSession): string[] {
  const dates = new Set<string>();
  if (session.date && session.date.trim()) {
    dates.add(session.date.trim());
  }
  for (const r of session.receipts || []) {
    if (r?.date && r.date.trim()) {
      dates.add(r.date.trim());
    }
  }
  return Array.from(dates);
}

export interface AutoProofOrchestratorDeps {
  analyzeProof: (params: {
    ownerUid: string;
    shareToken: string;
    proof: TransferProofSubmission;
    currency: string;
    expectedAmount: number;
    trigger: 'auto' | 'manual_retry' | 'auto_sync';
    sessionContext: {
      sessionName?: string;
      billDates?: string[];
      billCreatedAt?: number | string | null;
      receiptDates?: string[];
      dueDate?: string | null;
      payerName?: string;
      qrisMerchantName?: string;
      bankAccounts?: Array<{ bankName: string; accountNumber: string; accountHolder: string }>;
      eWallets?: Array<{ walletType: string; accountNumber: string; accountHolder: string }>;
    };
    otherProofs: TransferProofSubmission[];
  }) => Promise<TransferProofSubmission>;
  verifyReportSignature?: (proof: TransferProofSubmission) => Promise<boolean>;
  reviewProof: (
    ownerUid: string,
    shareToken: string,
    proof: TransferProofSubmission,
    decision: Exclude<ProofReviewStatus, 'pending_review'>,
    reviewNote?: string
  ) => Promise<TransferProofSubmission>;
  confirmMemberPayment: (
    session: BillSession,
    memberId: string,
    status: PaymentStatus
  ) => Promise<BillSession>;
  saveReport: (
    ownerUid: string,
    shareToken: string,
    proofId: string,
    report: ProofVerificationReport
  ) => Promise<void>;
  resolveMethods: (session: BillSession) => {
    qrisName?: string;
    bankAccounts: Array<{ bankName: string; accountNumber: string; accountHolder: string }>;
    eWallets: Array<{ walletType: string; accountNumber: string; accountHolder: string }>;
  };
}

const defaultOrchestratorDeps: AutoProofOrchestratorDeps = {
  analyzeProof: (p) => PaymentHubService.requestOptionalAiHintForProof(p),
  verifyReportSignature: (proof) => PaymentHubService.verifyStoredProofReport(proof),
  reviewProof: (ownerUid, shareToken, proof, decision, note) =>
    PaymentHubService.reviewProof(ownerUid, shareToken, proof, decision, note),
  confirmMemberPayment: (session, memberId, status) =>
    PaymentHubService.confirmMemberPaymentStatus(session, memberId, status),
  saveReport: (ownerUid, shareToken, proofId, report) =>
    ReceiptImageStore.saveProofVerificationReport(ownerUid, shareToken, proofId, report),
  resolveMethods: (session) => StorageService.resolveSessionPaymentMethods(session),
};

/**
 * Deduplicated, concurrency-safe background verifier & auto-LUNAS policy applier.
 * - Single-source-of-truth: if Payment Hub visitor upload already produced & persisted a valid AI report,
 *   NanSplit consumes it directly WITHOUT calling Gemini a second time.
 * - Verifies HMAC report signature & re-runs deterministic duplicate checks before auto-LUNAS.
 * - Serializes Firestore/RTDB settlement updates per session & member to prevent race conditions.
 */
export class ProofAutoVerificationQueue {
  private inFlightAnalysis = new Map<string, Promise<TransferProofSubmission>>();
  private processedAutoKeys = new Set<string>();
  private settledAutoProofKeys = new Set<string>();
  private sessionSerialLock = new Map<string, Promise<void>>();
  private listeners = new Set<() => void>();
  private deps: AutoProofOrchestratorDeps;

  constructor(deps: AutoProofOrchestratorDeps = defaultOrchestratorDeps) {
    this.deps = deps;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyListeners(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  static shouldProcessProof(
    proof: TransferProofSubmission,
    session?: BillSession,
    options?: { respectGraceWindow?: boolean; now?: number; graceWindowMs?: number }
  ): boolean {
    if (proof.status === 'rejected') {
      return false;
    }

    const isPayer = session ? session.payerMemberId === proof.memberId : false;
    const memberStatus = session ? session.paymentStatuses?.[proof.memberId] || 'unpaid' : 'unpaid';
    const isAlreadyPaid = Boolean(isPayer || memberStatus === 'manually_paid');

    if (proof.aiHintStatus === 'available' && proof.verificationReport) {
      if (proof.status === 'pending_review' && !proof.verificationReport.autoApprovedApplied && !isAlreadyPaid) {
        return true;
      }
      return false;
    }

    // Legacy / multi-device recovery when aiHint exists in RTDB without verificationReportJson
    if (
      proof.aiHintStatus === 'available' &&
      !proof.verificationReport &&
      proof.status === 'pending_review' &&
      !isAlreadyPaid
    ) {
      return true;
    }

    if (proof.aiJobState === 'analyzing' || proof.aiJobState === 'retrying_auto' || proof.aiJobState === 'pending_reanalysis') {
      if (!(proof.aiHintStatus === 'available' && proof.verificationReport)) {
        return false;
      }
    }

    if (proof.aiHintStatus === 'not_requested') {
      if (isAlreadyPaid) return false;
      if (options?.respectGraceWindow) {
        const now = options.now ?? Date.now();
        const graceMs = options.graceWindowMs ?? VISITOR_AI_GRACE_WINDOW_MS;
        const submittedAt = Number(proof.submittedAt) || 0;
        if (submittedAt > 0 && now - submittedAt >= 0 && now - submittedAt < graceMs) {
          return false;
        }
      }
      return true;
    }

    return false;
  }

  isAnalyzing(ownerUid: string, shareToken: string, proofId: string): boolean {
    return this.inFlightAnalysis.has(`${ownerUid}:${shareToken}:${proofId}`);
  }

  private enqueueSessionMutation(sessionId: string, task: () => Promise<void>): Promise<void> {
    const prev = this.sessionSerialLock.get(sessionId) || Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    const tracked = next.finally(() => {
      if (this.sessionSerialLock.get(sessionId) === tracked) {
        this.sessionSerialLock.delete(sessionId);
      }
    });
    this.sessionSerialLock.set(sessionId, tracked);
    return tracked;
  }

  private async settleStoredReport(params: {
    proof: TransferProofSubmission;
    allProofs: TransferProofSubmission[];
    getLatestSession: () => BillSession;
    verifySignature: boolean;
    onProofUpdated?: (updated: TransferProofSubmission) => void;
    onSessionUpdated?: (updated: BillSession) => void;
  }): Promise<TransferProofSubmission> {
    const { proof, allProofs, getLatestSession, verifySignature, onProofUpdated, onSessionUpdated } = params;
    const ownerUid = proof.ownerUid;
    const shareToken = proof.shareToken;
    const flightKey = `${ownerUid}:${shareToken}:${proof.proofId}`;
    const settleKey = `${flightKey}:${proof.payloadSha256 || 'nohash'}`;

    const baseReport = proof.verificationReport;
    if (!baseReport) {
      return { ...proof, aiInProgress: false };
    }

    const existingProofSummaries: ExistingProofSummaryForCheck[] = allProofs
      .filter((p) => p.proofId !== proof.proofId)
      .slice(0, 30)
      .map((p) => ({
        proofId: p.proofId,
        memberId: p.memberId,
        memberName: p.memberName,
        payloadSha256: p.payloadSha256,
        transactionReference:
          p.verificationReport?.extracted?.transactionReference ||
          p.verificationReport?.extracted?.referenceNumber ||
          p.verificationReport?.extracted?.transactionId ||
          null,
        submittedAt: p.submittedAt,
      }));

    const recheckedReport = reapplyDuplicateCheckToReport({
      report: baseReport as any,
      currentProofId: proof.proofId,
      currentSha256: proof.payloadSha256,
      existingProofs: existingProofSummaries,
    }) as unknown as ProofVerificationReport;

    let workingProof: TransferProofSubmission = {
      ...proof,
      verificationReport: recheckedReport,
      aiHintStatus: 'available',
      aiLastError: null,
      aiInProgress: false,
    };

    const sessionSnap = getLatestSession();
    await this.deps
      .saveReport(ownerUid, shareToken, workingProof.proofId, recheckedReport)
      .catch(() => {});

    if (!this.settledAutoProofKeys.has(settleKey)) {
      await this.enqueueSessionMutation(sessionSnap.id, async () => {
        const latestSession = getLatestSession();
        const currentMemberStatus = latestSession.paymentStatuses?.[workingProof.memberId] || 'unpaid';
        const isMemberPayer = latestSession.payerMemberId === workingProof.memberId;

        const canAuto = shouldApplyAutoApproveLunas({
          report: recheckedReport,
          currentProofStatus: workingProof.status,
          memberPaymentStatus: currentMemberStatus,
          isPayer: isMemberPayer,
        });

        if (!canAuto) return;

        if (verifySignature && this.deps.verifyReportSignature) {
          const sigValid = await this.deps.verifyReportSignature(workingProof).catch(() => false);
          if (!sigValid) {
            const heldReport: ProofVerificationReport = {
              ...recheckedReport,
              verdict: 'high_fraud_risk',
              riskLevel: 'high',
              decision: 'manual_review',
              decisionReason:
                'Laporan analisis dari browser pengunjung tidak memiliki tanda tangan server yang valid. Ditahan untuk verifikasi manual pemilik.',
              recommendedAction:
                'Periksa bukti transfer secara manual atau klik Analisa Ulang dari akun pemilik.',
            };
            workingProof = {
              ...workingProof,
              verificationReport: heldReport,
              aiInProgress: false,
            };
            await this.deps
              .saveReport(ownerUid, shareToken, workingProof.proofId, heldReport)
              .catch(() => {});
            return;
          }
        }

        this.settledAutoProofKeys.add(settleKey);

        const tierLabel = recheckedReport.riskLevel === 'medium' ? 'Risiko Sedang' : 'Low Risk';
        const autoNote = `[AUTO-APPROVE AI • ${tierLabel}] ${recheckedReport.decisionReason || 'Data konsisten'}`.slice(
          0,
          300
        );
        if (workingProof.status !== 'approved') {
          workingProof = await this.deps.reviewProof(
            ownerUid,
            shareToken,
            workingProof,
            'approved',
            autoNote
          );
        }

        const updatedSession = await this.deps.confirmMemberPayment(
          latestSession,
          workingProof.memberId,
          'manually_paid'
        );

        const nextHistory = Array.isArray(recheckedReport.analysisHistory)
          ? recheckedReport.analysisHistory.map((h, i, arr) =>
              i === arr.length - 1 ? { ...h, autoApprovedLunas: true } : h
            )
          : recheckedReport.analysisHistory;
        const patchedReport: ProofVerificationReport = {
          ...recheckedReport,
          autoApprovedApplied: true,
          ...(nextHistory ? { analysisHistory: nextHistory } : {}),
        };
        workingProof = {
          ...workingProof,
          verificationReport: patchedReport,
          aiInProgress: false,
        };
        await this.deps
          .saveReport(ownerUid, shareToken, workingProof.proofId, patchedReport)
          .catch(() => {});
        onSessionUpdated?.(updatedSession);
      });
    }

    onProofUpdated?.(workingProof);
    this.notifyListeners();
    return workingProof;
  }

  /**
   * Immediately consumes and settles a finalized report pushed from RTDB (e.g. visitor AI finished
   * while an owner-side fallback job was still in flight or on a second owner device).
   */
  async settleFromExternalReport(params: {
    proof: TransferProofSubmission;
    allProofs: TransferProofSubmission[];
    getLatestSession: () => BillSession;
    onProofUpdated?: (updated: TransferProofSubmission) => void;
    onSessionUpdated?: (updated: BillSession) => void;
  }): Promise<TransferProofSubmission | null> {
    const { proof, allProofs, getLatestSession, onProofUpdated, onSessionUpdated } = params;
    if (!proof.verificationReport) return null;

    const flightKey = `${proof.ownerUid}:${proof.shareToken}:${proof.proofId}`;
    const settleKey = `${flightKey}:${proof.payloadSha256 || 'nohash'}`;
    if (this.settledAutoProofKeys.has(settleKey)) {
      return null;
    }

    return this.settleStoredReport({
      proof,
      allProofs,
      getLatestSession,
      verifySignature: true,
      onProofUpdated,
      onSessionUpdated,
    });
  }

  async processSingleProof(params: {
    proof: TransferProofSubmission;
    expectedAmount: number;
    allProofs: TransferProofSubmission[];
    getLatestSession: () => BillSession;
    trigger: 'auto' | 'manual_retry' | 'auto_sync';
    onProofUpdated?: (updated: TransferProofSubmission) => void;
    onSessionUpdated?: (updated: BillSession) => void;
  }): Promise<TransferProofSubmission | null> {
    const {
      proof,
      expectedAmount,
      allProofs,
      getLatestSession,
      trigger,
      onProofUpdated,
      onSessionUpdated,
    } = params;

    const ownerUid = proof.ownerUid;
    const shareToken = proof.shareToken;
    const flightKey = `${ownerUid}:${shareToken}:${proof.proofId}`;
    const reportStatusTag = proof.aiHintStatus || 'not_requested';
    const dedupKey = `${flightKey}:${proof.payloadSha256 || 'nohash'}:${reportStatusTag}`;

    const existingFlight = this.inFlightAnalysis.get(flightKey);
    if (existingFlight) {
      return existingFlight;
    }

    if (trigger === 'auto') {
      const sessionPreview = getLatestSession();
      if (!ProofAutoVerificationQueue.shouldProcessProof(proof, sessionPreview)) {
        return null;
      }
      if (this.processedAutoKeys.has(dedupKey)) {
        return null;
      }
      this.processedAutoKeys.add(dedupKey);
    }

    const sessionSnap = getLatestSession();
    const methods = this.deps.resolveMethods(sessionSnap);
    const payerMember = (sessionSnap.members || []).find(
      (m) => m.id === sessionSnap.payerMemberId
    );
    const billDates = collectSessionBillDates(sessionSnap);
    const receiptDates = collectSessionReceiptDates(sessionSnap);

    const canConsumeStoredReportWithoutAi =
      trigger !== 'manual_retry' &&
      proof.aiHintStatus === 'available' &&
      Boolean(proof.verificationReport);

    const runPromise = (async (): Promise<TransferProofSubmission> => {
      if (canConsumeStoredReportWithoutAi && proof.verificationReport) {
        return this.settleStoredReport({
          proof,
          allProofs,
          getLatestSession,
          verifySignature: true,
          onProofUpdated,
          onSessionUpdated,
        });
      }

      onProofUpdated?.({ ...proof, aiInProgress: true, aiLastError: null });
      let analyzedProof: TransferProofSubmission;
      try {
        analyzedProof = await this.deps.analyzeProof({
          ownerUid,
          shareToken,
          proof,
          currency: sessionSnap.currency || 'IDR',
          expectedAmount,
          trigger,
          sessionContext: {
            sessionName: sessionSnap.name,
            billDates,
            billCreatedAt: sessionSnap.createdAt,
            receiptDates,
            payerName: payerMember?.name,
            qrisMerchantName: methods.qrisName || sessionSnap.merchantQrisName,
            bankAccounts: methods.bankAccounts,
            eWallets: methods.eWallets,
          },
          otherProofs: allProofs,
        });
      } catch (err: any) {
        const message = err?.message || 'Gagal memproses analisis AI bukti transfer.';
        const errStatus: TransferProofSubmission['aiHintStatus'] = message
          .toLowerCase()
          .includes('batas')
          ? 'rate_limited'
          : 'unavailable';
        const failedProof: TransferProofSubmission = {
          ...proof,
          aiHintStatus: errStatus,
          aiLastError: message,
          aiInProgress: false,
        };
        onProofUpdated?.(failedProof);
        throw err;
      }

      return this.settleStoredReport({
        proof: analyzedProof,
        allProofs,
        getLatestSession,
        verifySignature: false,
        onProofUpdated,
        onSessionUpdated,
      });
    })();

    this.inFlightAnalysis.set(flightKey, runPromise);
    this.notifyListeners();
    try {
      return await runPromise;
    } finally {
      if (this.inFlightAnalysis.get(flightKey) === runPromise) {
        this.inFlightAnalysis.delete(flightKey);
        this.notifyListeners();
      }
    }
  }
}

export const defaultAutoVerificationQueue = new ProofAutoVerificationQueue();

