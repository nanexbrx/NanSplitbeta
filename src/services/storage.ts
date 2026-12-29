import {
  BillSession,
  SavedPerson,
  SavedCircle,
  BankAccount,
  EWalletAccount,
  SavedQrisAccount,
  PaymentStatus,
} from '../types';
import { ReceiptImageStore } from './receiptImageStore';
import { PerfProfiler } from '../utils/perfInstrumentation';
import { MAX_MEMBERS_PER_SESSION, MAX_RECEIPTS_PER_SESSION } from '../utils/billLimits';

let firebaseModulePromise: Promise<typeof import('./firebase')> | null = null;
function getFirebaseService() {
  if (!firebaseModulePromise) {
    firebaseModulePromise = import('./firebase');
  }
  return firebaseModulePromise.then((m) => m.FirebaseService);
}

const LEGACY_KEYS = {
  SESSIONS: 'nansplit_sessions_v1',
  ACTIVE_SESSION: 'nansplit_active_session_v1',
  DEFAULT_QRIS: 'nansplit_default_qris_v1',
  DEFAULT_QRIS_MERCHANT: 'nansplit_default_qris_merchant_v1',
  QRIS_ACCOUNTS: 'nansplit_qris_accounts_v1',
  DEFAULT_QRIS_ID: 'nansplit_default_qris_id_v1',
  BANK_PAYMENT_INFO: 'nansplit_bank_info_v1',
  BANK_ACCOUNTS: 'nansplit_bank_accounts_v1',
  E_WALLETS: 'nansplit_e_wallets_v1',
  RECENT_MEMBERS: 'nansplit_recent_members_v1',
  SAVED_PERSONS: 'nansplit_saved_persons_v1',
  SAVED_CIRCLES: 'nansplit_saved_circles_v1',
  USER_PROFILE: 'nansplit_user_profile_v1',
  MIGRATED_V2: 'nansplit_ns_migrated_v2',
  CLIENT_UID: 'nansplit_client_uid',
};

const BASE_KEYS = {
  SESSIONS: 'sessions',
  SESSION_BACKUPS: 'session_backups',
  ACTIVE_SESSION: 'active_session',
  DEFAULT_QRIS: 'default_qris',
  DEFAULT_QRIS_MERCHANT: 'default_qris_merchant',
  QRIS_ACCOUNTS: 'qris_accounts',
  DEFAULT_QRIS_ID: 'default_qris_id',
  BANK_PAYMENT_INFO: 'bank_info',
  BANK_ACCOUNTS: 'bank_accounts',
  E_WALLETS: 'e_wallets',
  RECENT_MEMBERS: 'recent_members',
  SAVED_PERSONS: 'saved_persons',
  SAVED_CIRCLES: 'saved_circles',
  SETTINGS_DIRTY: 'settings_dirty',
  DELETED_ACCOUNTS: 'deleted_accounts',
  SETTINGS_UPDATED_AT: 'settings_updated_at',
  SEEN_IN_CLOUD: 'seen_in_cloud',
};

function getDeviceClientUid(): string {
  try {
    let uid = localStorage.getItem(LEGACY_KEYS.CLIENT_UID);
    if (!uid) {
      uid = 'user_' + Math.random().toString(36).substring(2, 11) + Date.now().toString(36);
      localStorage.setItem(LEGACY_KEYS.CLIENT_UID, uid);
    }
    return uid;
  } catch {
    return 'user_device_local';
  }
}

function getStoredUserProfile(): {
  uid: string;
  displayName?: string | null;
  email?: string | null;
  photoURL?: string | null;
} | null {
  try {
    const data = localStorage.getItem(LEGACY_KEYS.USER_PROFILE);
    return data ? JSON.parse(data) : null;
  } catch {
    return null;
  }
}

let activeGoogleUid: string | null = getStoredUserProfile()?.uid || null;

function namespacePrefixForUid(googleUid: string | null): string {
  if (googleUid) {
    return `nansplit_u_${googleUid}_`;
  }
  return `nansplit_g_${getDeviceClientUid()}_`;
}

function nsKey(baseKey: string, overrideGoogleUid?: string | null): string {
  const uidToUse = overrideGoogleUid !== undefined ? overrideGoogleUid : activeGoogleUid;
  return `${namespacePrefixForUid(uidToUse)}${baseKey}`;
}

function filterOutDemos(sessions: BillSession[]): BillSession[] {
  return sessions.filter((s) => !s.id.startsWith('session_demo_') && !s.id.startsWith('sample_session_'));
}

// Strip legacy Base64 data URLs from receipts and offload them to IndexedDB ReceiptImageStore
function offloadLegacyReceiptImages(sessions: BillSession[]): BillSession[] {
  let changed = false;
  const cleaned = sessions.map((sess) => {
    let sessChanged = false;
    const receipts = (sess.receipts || []).map((rec) => {
      if (typeof rec.imageUrl === 'string' && rec.imageUrl.startsWith('data:')) {
        sessChanged = true;
        changed = true;
        const dataUri = rec.imageUrl;
        ReceiptImageStore.saveReceiptImage(rec.id, dataUri).catch(() => {});
        const { imageUrl: _removed, ...rest } = rec;
        return { ...rest, hasReceiptImage: true };
      }
      return rec;
    });
    return sessChanged ? { ...sess, receipts } : sess;
  });
  return changed ? cleaned : sessions;
}

export function isSessionMeaningfullyPopulated(s?: Partial<BillSession> | null): boolean {
  if (!s || typeof s !== 'object') return false;
  const hasReceipts = Array.isArray(s.receipts) && s.receipts.length > 0;
  const hasItems =
    hasReceipts &&
    s.receipts!.some(
      (r) =>
        (Array.isArray(r?.items) && r.items.length > 0) ||
        (typeof r?.grandTotal === 'number' && r.grandTotal > 0)
    );
  const hasMembers = Array.isArray(s.members) && s.members.length > 0;
  return Boolean(hasItems || hasReceipts || (hasMembers && s.paymentHub?.shareToken));
}

function mergePaymentStatusesSafely(
  olderStatuses?: Record<string, PaymentStatus>,
  newerStatuses?: Record<string, PaymentStatus>,
  payerMemberId?: string
): Record<string, PaymentStatus> | undefined {
  if (!olderStatuses && !newerStatuses) return undefined;
  const merged: Record<string, PaymentStatus> = {
    ...(olderStatuses || {}),
    ...(newerStatuses || {}),
  };
  if (payerMemberId) {
    merged[payerMemberId] = 'manually_paid';
  }
  return merged;
}

/**
 * Prevents accidental zero/empty regression on a BillSession:
 * - Never lets a candidate with empty receipts overwrite a populated session unless `allowReceiptRemoval` is true.
 * - Preserves non-empty members, discounts, paymentHub metadata, and monotonic updatedAt.
 */
export function guardSessionAntiRegression(
  candidate: BillSession,
  existing?: BillSession | null,
  options?: { allowReceiptRemoval?: boolean; preserveCreatedAt?: number }
): BillSession {
  if (!existing || existing.id !== candidate.id) {
    return options?.preserveCreatedAt && options.preserveCreatedAt > 0
      ? { ...candidate, createdAt: options.preserveCreatedAt }
      : candidate;
  }

  const candidateReceipts = Array.isArray(candidate.receipts) ? candidate.receipts : [];
  const existingReceipts = Array.isArray(existing.receipts) ? existing.receipts : [];
  const candidateMembers = Array.isArray(candidate.members) ? candidate.members : [];
  const existingMembers = Array.isArray(existing.members) ? existing.members : [];

  const receiptsWipedUnexpectedly =
    !options?.allowReceiptRemoval &&
    existingReceipts.length > 0 &&
    candidateReceipts.length === 0;

  const membersWipedUnexpectedly =
    !options?.allowReceiptRemoval &&
    existingMembers.length > 0 &&
    candidateMembers.length === 0;

  // Check if individual items inside receipts were accidentally dropped when receipt count stayed same
  let repairedReceipts = receiptsWipedUnexpectedly ? existingReceipts : candidateReceipts;
  let itemsRepaired = false;
  if (!receiptsWipedUnexpectedly && existingReceipts.length > 0 && candidateReceipts.length > 0) {
    const existingById = new Map(existingReceipts.map((r) => [r.id, r]));
    repairedReceipts = candidateReceipts.map((r) => {
      const prev = existingById.get(r.id);
      if (
        prev &&
        Array.isArray(prev.items) &&
        prev.items.length > 0 &&
        (!Array.isArray(r.items) || r.items.length === 0) &&
        (prev.grandTotal || 0) > 0 &&
        (r.grandTotal || 0) === 0
      ) {
        itemsRepaired = true;
        return {
          ...prev,
          ...r,
          items: prev.items,
          grandTotal: prev.grandTotal,
          tax: prev.tax,
          serviceCharge: prev.serviceCharge,
          additionalFees: prev.additionalFees,
          discount: prev.discount,
          charges: prev.charges ?? prev.charges,
        };
      }
      return r;
    });
  }

  const preservedPaymentHub =
    candidate.paymentHub?.shareToken
      ? {
          ...(existing.paymentHub || {}),
          ...candidate.paymentHub,
          payerKey: candidate.paymentHub.payerKey || existing.paymentHub?.payerKey,
        }
      : existing.paymentHub;

  // An empty map is a real "discounts cleared" edit, unless the whole bill looks wiped
  const preservedDiscounts =
    candidate.memberGlobalDiscounts &&
    (Object.keys(candidate.memberGlobalDiscounts).length > 0 ||
      !(receiptsWipedUnexpectedly || membersWipedUnexpectedly))
      ? candidate.memberGlobalDiscounts
      : existing.memberGlobalDiscounts;

  const preservedGlobalDiscount =
    typeof candidate.globalDiscount === 'number' && candidate.globalDiscount > 0
      ? candidate.globalDiscount
      : receiptsWipedUnexpectedly
        ? existing.globalDiscount
        : candidate.globalDiscount;

  const repaired =
    receiptsWipedUnexpectedly ||
    membersWipedUnexpectedly ||
    itemsRepaired;

  return {
    ...existing,
    ...candidate,
    name: candidate.name?.trim() ? candidate.name : existing.name,
    members: membersWipedUnexpectedly ? existingMembers : candidateMembers,
    receipts: repairedReceipts,
    ...(preservedDiscounts ? { memberGlobalDiscounts: preservedDiscounts } : {}),
    ...(preservedGlobalDiscount !== undefined ? { globalDiscount: preservedGlobalDiscount } : {}),
    ...(preservedPaymentHub ? { paymentHub: preservedPaymentHub } : {}),
    paymentStatuses: mergePaymentStatusesSafely(
      existing.paymentStatuses,
      candidate.paymentStatuses,
      candidate.payerMemberId || existing.payerMemberId
    ),
    createdAt:
      options?.preserveCreatedAt && options.preserveCreatedAt > 0
        ? options.preserveCreatedAt
        : Math.min(
            candidate.createdAt || existing.createdAt || Date.now(),
            existing.createdAt || candidate.createdAt || Date.now()
          ),
    updatedAt: Math.max(candidate.updatedAt || 0, existing.updatedAt || 0),
    ...(repaired && candidate.syncState === 'synced' ? { syncState: 'pending_sync' as const } : {}),
  };
}

// Entries past the cloud cap are never uploaded, so their absence from the cloud copy is not a deletion
function withEntriesBeyondCloudCap<T extends { id: string }>(
  cloudList: T[] | undefined,
  localList: T[] | undefined,
  cap: number
): T[] {
  const cloud = Array.isArray(cloudList) ? cloudList : [];
  const neverUploaded = (Array.isArray(localList) ? localList : []).slice(cap);
  if (neverUploaded.length === 0) return cloud;
  const cloudIds = new Set(cloud.map((x) => x.id));
  return [...cloud, ...neverUploaded.filter((x) => !cloudIds.has(x.id))];
}

export function mergeCloudAndLocalSessions(
  localSessions: BillSession[],
  cloudSessions: BillSession[]
): BillSession[] {
  const sessionMap = new Map<string, BillSession>();
  for (const s of localSessions) {
    if (s && s.id) {
      sessionMap.set(s.id, s);
    }
  }
  for (const cloud of cloudSessions) {
    if (!cloud || !cloud.id) continue;
    const existing = sessionMap.get(cloud.id);
    if (!existing) {
      sessionMap.set(cloud.id, { ...cloud, syncState: 'synced' });
      continue;
    }
    const cloudUpdated = cloud.updatedAt || 0;
    const localUpdated = existing.updatedAt || 0;
    const canonicalCreatedAt =
      typeof cloud.createdAt === 'number' && Number.isFinite(cloud.createdAt) && cloud.createdAt > 0
        ? cloud.createdAt
        : undefined;
    if (existing.syncState === 'pending_sync' && localUpdated > cloudUpdated) {
      sessionMap.set(
        cloud.id,
        guardSessionAntiRegression(existing, cloud, { preserveCreatedAt: canonicalCreatedAt })
      );
    } else if (cloudUpdated >= localUpdated) {
      sessionMap.set(
        cloud.id,
        guardSessionAntiRegression(
          {
            ...cloud,
            receipts: withEntriesBeyondCloudCap(cloud.receipts, existing.receipts, MAX_RECEIPTS_PER_SESSION),
            members: withEntriesBeyondCloudCap(cloud.members, existing.members, MAX_MEMBERS_PER_SESSION),
            syncState: 'synced',
          },
          existing,
          { preserveCreatedAt: canonicalCreatedAt }
        )
      );
    } else {
      // Newer than the server although marked synced: that upload never arrived, so queue it again
      const unsent: BillSession =
        existing.syncState === 'synced' ? { ...existing, syncState: 'pending_sync' } : existing;
      sessionMap.set(
        cloud.id,
        guardSessionAntiRegression(unsent, cloud, { preserveCreatedAt: canonicalCreatedAt })
      );
    }
  }
  return Array.from(sessionMap.values()).sort(
    (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
  );
}

export function normalizeQrisCatalogEntry(raw: any): SavedQrisAccount | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) return null;
  const isDeleted = raw.isDeleted === true;
  const payload = typeof raw.payload === 'string' ? raw.payload.trim() : '';
  if (!isDeleted && !payload) return null;
  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
      ? raw.createdAt
      : typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
        ? raw.updatedAt
        : 0;
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
      ? raw.updatedAt
      : createdAt;
  const revision =
    typeof raw.revision === 'number' && Number.isFinite(raw.revision) && raw.revision >= 1
      ? Math.floor(raw.revision)
      : 1;
  const isActive = isDeleted ? false : raw.isActive === false ? false : true;
  const isDefault = !isDeleted && isActive && raw.isDefault === true;
  const deletedAt =
    isDeleted
      ? typeof raw.deletedAt === 'number' && Number.isFinite(raw.deletedAt)
        ? raw.deletedAt
        : updatedAt || Date.now()
      : undefined;

  return {
    id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : 'QRIS',
    payload,
    merchantName:
      typeof raw.merchantName === 'string' && raw.merchantName.trim()
        ? raw.merchantName.trim()
        : 'Merchant',
    ...(typeof raw.merchantCity === 'string' && raw.merchantCity.trim()
      ? { merchantCity: raw.merchantCity.trim() }
      : {}),
    isDefault,
    isActive,
    createdAt,
    updatedAt,
    revision,
    ...(isDeleted ? { isDeleted: true, deletedAt } : {}),
    ...(typeof raw.updatedByDevice === 'string' && raw.updatedByDevice.trim()
      ? { updatedByDevice: raw.updatedByDevice.trim() }
      : {}),
  };
}

function shouldPreferIncomingQris(
  current: SavedQrisAccount,
  incoming: SavedQrisAccount,
  preferIncomingOnTie: boolean
): boolean {
  const curUpdated = current.updatedAt || current.createdAt || 0;
  const incUpdated = incoming.updatedAt || incoming.createdAt || 0;
  if (incUpdated !== curUpdated) {
    return incUpdated > curUpdated;
  }
  const curRev = current.revision || 1;
  const incRev = incoming.revision || 1;
  if (incRev !== curRev) {
    return incRev > curRev;
  }
  if (Boolean(incoming.isDeleted) !== Boolean(current.isDeleted)) {
    return Boolean(incoming.isDeleted);
  }
  return preferIncomingOnTie;
}

/**
 * Deterministic, conflict-safe per-ID merge of QRIS catalog entries across devices.
 * - Never lets an empty remote or local snapshot erase valid entries on the other device.
 * - Resolves concurrent edits/toggles/deletes by (updatedAt, revision, tombstone tie-break).
 * - Guarantees at most one active default QRIS among active, non-deleted entries.
 */
export function mergeQrisCatalogEntries(
  localRaw: SavedQrisAccount[],
  cloudRaw: SavedQrisAccount[]
): SavedQrisAccount[] {
  const map = new Map<string, SavedQrisAccount>();

  for (const item of localRaw || []) {
    const norm = normalizeQrisCatalogEntry(item);
    if (!norm) continue;
    const prev = map.get(norm.id);
    if (!prev || shouldPreferIncomingQris(prev, norm, false)) {
      map.set(norm.id, norm);
    }
  }

  for (const item of cloudRaw || []) {
    const norm = normalizeQrisCatalogEntry(item);
    if (!norm) continue;
    const prev = map.get(norm.id);
    if (!prev || shouldPreferIncomingQris(prev, norm, true)) {
      map.set(norm.id, norm);
    }
  }

  const all = Array.from(map.values());
  const activeDefaults = all.filter((q) => !q.isDeleted && q.isActive !== false && q.isDefault);
  let chosenDefaultId: string | null = null;
  if (activeDefaults.length > 0) {
    activeDefaults.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    chosenDefaultId = activeDefaults[0].id;
  } else {
    const firstActive = all.find((q) => !q.isDeleted && q.isActive !== false);
    chosenDefaultId = firstActive ? firstActive.id : null;
  }

  const normalized = all.map((q) => ({
    ...q,
    isDefault: Boolean(chosenDefaultId && q.id === chosenDefaultId && !q.isDeleted && q.isActive !== false),
  }));

  normalized.sort((a, b) => {
    const aDel = a.isDeleted ? 1 : 0;
    const bDel = b.isDeleted ? 1 : 0;
    if (aDel !== bDel) return aDel - bDel;
    const aDef = a.isDefault ? 1 : 0;
    const bDef = b.isDefault ? 1 : 0;
    if (aDef !== bDef) return bDef - aDef;
    return (a.createdAt || 0) - (b.createdAt || 0);
  });

  return normalized;
}

/**
 * Keeps QRIS catalog within Firestore rule limit (`<= 15`), preserving all active/inactive
 * non-deleted items first and keeping most recent delete tombstones in remaining slots.
 */
export function compactQrisCatalogForCloudSync(
  entries: SavedQrisAccount[],
  maxItems = 15
): SavedQrisAccount[] {
  const nonDeleted = entries.filter((q) => !q.isDeleted);
  const deleted = entries
    .filter((q) => q.isDeleted)
    .sort((a, b) => (b.deletedAt || b.updatedAt || 0) - (a.deletedAt || a.updatedAt || 0));
  const keptNonDeleted = nonDeleted.slice(0, maxItems);
  const remainingSlots = Math.max(0, maxItems - keptNonDeleted.length);
  return [...keptNonDeleted, ...deleted.slice(0, remainingSlots)];
}

export function mergeEntityListById<T extends { id?: string }>(
  localList: T[],
  cloudList: T[],
  preferCloud: boolean
): T[] {
  const map = new Map<string, T>();
  const primary = preferCloud ? localList : cloudList;
  const secondary = preferCloud ? cloudList : localList;
  for (const item of primary || []) {
    if (item && typeof item.id === 'string' && item.id) {
      map.set(item.id, item);
    }
  }
  for (const item of secondary || []) {
    if (item && typeof item.id === 'string' && item.id) {
      map.set(item.id, item);
    }
  }
  return Array.from(map.values());
}

// One-time safe migration from shared v1 keys into identity-isolated namespaces
function ensureNamespaceMigration(): void {
  try {
    if (localStorage.getItem(LEGACY_KEYS.MIGRATED_V2) === '1') return;

    const legacySessionsRaw = localStorage.getItem(LEGACY_KEYS.SESSIONS);
    if (legacySessionsRaw) {
      const parsed = JSON.parse(legacySessionsRaw);
      if (Array.isArray(parsed)) {
        const cleaned = offloadLegacyReceiptImages(filterOutDemos(parsed));
        const guestSessions: BillSession[] = [];
        const byGoogleUid = new Map<string, BillSession[]>();

        for (const sess of cleaned) {
          if (sess.userId && !sess.userId.startsWith('user_')) {
            const list = byGoogleUid.get(sess.userId) || [];
            list.push(sess);
            byGoogleUid.set(sess.userId, list);
          } else {
            guestSessions.push({ ...sess, syncState: sess.syncState || 'local_only' });
          }
        }

        if (guestSessions.length > 0) {
          localStorage.setItem(nsKey(BASE_KEYS.SESSIONS, null), JSON.stringify(guestSessions));
        }
        for (const [uid, list] of byGoogleUid.entries()) {
          localStorage.setItem(nsKey(BASE_KEYS.SESSIONS, uid), JSON.stringify(list));
        }
      }
    }

    const targetUid = activeGoogleUid;
    const keyMap: Array<[string, string]> = [
      [LEGACY_KEYS.ACTIVE_SESSION, BASE_KEYS.ACTIVE_SESSION],
      [LEGACY_KEYS.DEFAULT_QRIS, BASE_KEYS.DEFAULT_QRIS],
      [LEGACY_KEYS.DEFAULT_QRIS_MERCHANT, BASE_KEYS.DEFAULT_QRIS_MERCHANT],
      [LEGACY_KEYS.QRIS_ACCOUNTS, BASE_KEYS.QRIS_ACCOUNTS],
      [LEGACY_KEYS.DEFAULT_QRIS_ID, BASE_KEYS.DEFAULT_QRIS_ID],
      [LEGACY_KEYS.BANK_PAYMENT_INFO, BASE_KEYS.BANK_PAYMENT_INFO],
      [LEGACY_KEYS.BANK_ACCOUNTS, BASE_KEYS.BANK_ACCOUNTS],
      [LEGACY_KEYS.E_WALLETS, BASE_KEYS.E_WALLETS],
      [LEGACY_KEYS.RECENT_MEMBERS, BASE_KEYS.RECENT_MEMBERS],
      [LEGACY_KEYS.SAVED_PERSONS, BASE_KEYS.SAVED_PERSONS],
      [LEGACY_KEYS.SAVED_CIRCLES, BASE_KEYS.SAVED_CIRCLES],
    ];
    for (const [legacyKey, baseKey] of keyMap) {
      const val = localStorage.getItem(legacyKey);
      if (val && !localStorage.getItem(nsKey(baseKey, targetUid))) {
        localStorage.setItem(nsKey(baseKey, targetUid), val);
      }
    }

    localStorage.setItem(LEGACY_KEYS.MIGRATED_V2, '1');
  } catch (err) {
    console.warn('Legacy namespace migration notice:', err);
  }
}

ensureNamespaceMigration();

const jsonParseCache = new Map<string, { raw: string; parsed: unknown }>();
const stringReadCache = new Map<string, string | null>();
const cleanSessionsCheckedRaw = new Map<string, string>();

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (e) => {
    if (!e.key) {
      jsonParseCache.clear();
      stringReadCache.clear();
      cleanSessionsCheckedRaw.clear();
      return;
    }
    jsonParseCache.delete(e.key);
    stringReadCache.delete(e.key);
    cleanSessionsCheckedRaw.delete(e.key);
  });
}

function readCachedString(fullKey: string): string | null {
  try {
    const raw = localStorage.getItem(fullKey);
    stringReadCache.set(fullKey, raw);
    return raw;
  } catch {
    return null;
  }
}

function writeCachedString(fullKey: string, value: string): void {
  localStorage.setItem(fullKey, value);
  stringReadCache.set(fullKey, value);
}

function removeCachedKey(fullKey: string): void {
  localStorage.removeItem(fullKey);
  stringReadCache.delete(fullKey);
  jsonParseCache.delete(fullKey);
  cleanSessionsCheckedRaw.delete(fullKey);
}

function readCachedJson<T>(fullKey: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(fullKey);
    if (!raw) {
      jsonParseCache.delete(fullKey);
      return fallback;
    }
    const cached = jsonParseCache.get(fullKey);
    if (cached && cached.raw === raw) {
      return cached.parsed as T;
    }
    const parsed = JSON.parse(raw) as T;
    jsonParseCache.set(fullKey, { raw, parsed });
    return parsed;
  } catch {
    return fallback;
  }
}

function writeCachedJson<T>(fullKey: string, value: T): void {
  const raw = JSON.stringify(value);
  localStorage.setItem(fullKey, raw);
  jsonParseCache.set(fullKey, { raw, parsed: value });
  stringReadCache.set(fullKey, raw);
}

function readSessionBackupsForIdentity(googleUid: string | null): Record<string, BillSession> {
  try {
    const fullKey = nsKey(BASE_KEYS.SESSION_BACKUPS, googleUid);
    const parsed = readCachedJson<Record<string, BillSession>>(fullKey, {});
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

const lastBackupSignatureByIdentity = new Map<string, string>();

function computeBackupSignature(sessions: BillSession[], deletedSessionIds?: Set<string>): string {
  const delSig = deletedSessionIds && deletedSessionIds.size > 0
    ? Array.from(deletedSessionIds).sort().join(',')
    : '';
  let sig = delSig;
  for (const s of sessions) {
    if (!s || !s.id || !isSessionMeaningfullyPopulated(s)) continue;
    sig += `|${s.id}:${s.updatedAt || 0}:${s.receipts?.length || 0}:${s.members?.length || 0}:${s.paymentHub?.shareToken || ''}:${s.paymentHub?.isClosed ? 1 : 0}`;
  }
  return sig;
}

function updateSessionBackupsForIdentity(
  sessions: BillSession[],
  googleUid: string | null,
  deletedSessionIds?: Set<string>
): void {
  const sigKey = googleUid || '__guest__';
  const nextSig = computeBackupSignature(sessions, deletedSessionIds);
  if (lastBackupSignatureByIdentity.get(sigKey) === nextSig) {
    return;
  }
  const t0 = performance.now();
  try {
    const fullKey = nsKey(BASE_KEYS.SESSION_BACKUPS, googleUid);
    const existing = { ...readSessionBackupsForIdentity(googleUid) };
    let changed = false;
    if (deletedSessionIds) {
      for (const id of deletedSessionIds) {
        if (id in existing) {
          delete existing[id];
          changed = true;
        }
      }
    }
    for (const sess of sessions) {
      if (!sess || !sess.id) continue;
      if (isSessionMeaningfullyPopulated(sess)) {
        const prev = existing[sess.id];
        if (!prev) {
          existing[sess.id] = sess;
          changed = true;
        } else if (
          prev !== sess &&
          ((sess.updatedAt || 0) !== (prev.updatedAt || 0) ||
            (sess.receipts?.length || 0) !== (prev.receipts?.length || 0) ||
            (sess.members?.length || 0) !== (prev.members?.length || 0) ||
            sess.paymentHub?.shareToken !== prev.paymentHub?.shareToken)
        ) {
          existing[sess.id] = guardSessionAntiRegression(sess, prev);
          changed = true;
        }
      }
    }
    lastBackupSignatureByIdentity.set(sigKey, nextSig);
    if (!changed) {
      return;
    }
    // Bound backup map size to 40 most recently updated sessions to respect localStorage quota
    const entries = Object.entries(existing)
      .sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0))
      .slice(0, 40);
    writeCachedJson(fullKey, Object.fromEntries(entries));
    PerfProfiler.incrementCounter('ls_backup_writes');
  } catch {
    // Best-effort backup snapshot
  } finally {
    PerfProfiler.recordTiming('ls_update_backups', performance.now() - t0);
  }
}

/**
 * Local session data that no longer parses is moved aside untouched, and the bills are rebuilt
 * from backups, so the next save cannot overwrite everything with an almost empty list.
 */
function recoverCorruptSessions(fullKey: string, raw: string, googleUid: string | null): BillSession[] {
  const restored = Object.values(readSessionBackupsForIdentity(googleUid)).sort(
    (a, b) => (b?.updatedAt || 0) - (a?.updatedAt || 0)
  );
  console.warn(`Data sesi lokal rusak. ${restored.length} tagihan dipulihkan dari cadangan.`);
  const corruptKey = `${fullKey}_corrupt_${Date.now()}`;
  try {
    // Move instead of copy: two full copies may not fit in the storage quota
    localStorage.removeItem(fullKey);
    localStorage.setItem(corruptKey, raw);
  } catch {
    localStorage.setItem(fullKey, raw);
    return restored;
  }
  try {
    writeCachedJson(fullKey, restored);
  } catch {
    // Storage is full: the backups are still there and will be read again after the next save
  }
  return restored;
}

function parseSessionList(raw: string): BillSession[] | null {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Sebuah tagihan milik identitas ini bila belum punya pemilik, masih milik mode tamu (userId diawali
 * "user_"), atau userId-nya sama dengan akun Google yang sedang dibaca. Tagihan milik akun Google lain
 * tidak pernah ikut ditampilkan, berapa pun isinya, sebagai pengaman kalau namespace sempat tercampur.
 */
function sessionBelongsToIdentity(userId: string | undefined, googleUid: string | null): boolean {
  if (!userId || userId.startsWith('user_')) return true;
  return userId === googleUid;
}

function readSessionsForIdentity(googleUid: string | null): BillSession[] {
  const t0 = performance.now();
  PerfProfiler.incrementCounter('ls_read_sessions');
  try {
    const fullKey = nsKey(BASE_KEYS.SESSIONS, googleUid);
    const data = localStorage.getItem(fullKey);
    if (!data) {
      jsonParseCache.delete(fullKey);
      cleanSessionsCheckedRaw.delete(fullKey);
      return [];
    }
    const cached = jsonParseCache.get(fullKey);
    if (cached && cached.raw === data && cleanSessionsCheckedRaw.get(fullKey) === data) {
      return cached.parsed as BillSession[];
    }
    const backups = readSessionBackupsForIdentity(googleUid);
    const parsed = parseSessionList(data);
    if (!parsed) return recoverCorruptSessions(fullKey, data, googleUid);
    const cleaned = offloadLegacyReceiptImages(filterOutDemos(parsed)).map((s) =>
      backups[s.id] ? guardSessionAntiRegression(s, backups[s.id]) : s
    );
    if (cleaned !== parsed) {
      const cleanedRaw = JSON.stringify(cleaned);
      localStorage.setItem(fullKey, cleanedRaw);
      jsonParseCache.set(fullKey, { raw: cleanedRaw, parsed: cleaned });
      cleanSessionsCheckedRaw.set(fullKey, cleanedRaw);
    } else {
      jsonParseCache.set(fullKey, { raw: data, parsed: cleaned });
      cleanSessionsCheckedRaw.set(fullKey, data);
    }
    return cleaned;
  } catch {
    return [];
  } finally {
    PerfProfiler.recordTiming('ls_read_sessions', performance.now() - t0);
  }
}

function writeSessionsForIdentity(
  sessions: BillSession[],
  googleUid: string | null,
  options?: { allowReceiptRemovalSessionId?: string; deletedSessionId?: string; deletedSessionIds?: string[] }
): boolean {
  const t0 = performance.now();
  PerfProfiler.incrementCounter('ls_write_sessions');
  try {
    const fullKey = nsKey(BASE_KEYS.SESSIONS, googleUid);
    const prevList = readSessionsForIdentity(googleUid);
    const prevById = new Map(prevList.map((s) => [s.id, s]));
    const backups = readSessionBackupsForIdentity(googleUid);

    const guarded = offloadLegacyReceiptImages(filterOutDemos(sessions)).map((sess) => {
      const allowReceiptRemoval = options?.allowReceiptRemovalSessionId === sess.id;
      if (allowReceiptRemoval) {
        return sess;
      }
      const existing = prevById.get(sess.id) || backups[sess.id];
      return existing ? guardSessionAntiRegression(sess, existing) : sess;
    });

    const raw = JSON.stringify(guarded);
    localStorage.setItem(fullKey, raw);
    jsonParseCache.set(fullKey, { raw, parsed: guarded });
    cleanSessionsCheckedRaw.set(fullKey, raw);

    updateSessionBackupsForIdentity(
      guarded,
      googleUid,
      options?.deletedSessionId
        ? new Set([options.deletedSessionId])
        : options?.deletedSessionIds?.length
          ? new Set(options.deletedSessionIds)
          : undefined
    );
    return true;
  } catch (e) {
    console.error('Failed to persist sessions locally:', e);
    return false;
  } finally {
    PerfProfiler.recordTiming('ls_write_sessions', performance.now() - t0);
  }
}

export const StorageService = {
  getDeviceClientUid,

  getActiveGoogleUid(): string | null {
    return activeGoogleUid;
  },

  // User Profile & Identity switching
  getUserProfile(): {
    uid: string;
    displayName?: string | null;
    email?: string | null;
    photoURL?: string | null;
  } | null {
    return getStoredUserProfile();
  },

  saveUserProfile(
    user: {
      uid: string;
      displayName?: string | null;
      email?: string | null;
      photoURL?: string | null;
    } | null
  ): void {
    try {
      if (user) {
        activeGoogleUid = user.uid;
        localStorage.setItem(LEGACY_KEYS.USER_PROFILE, JSON.stringify(user));
      } else {
        // Never wipe user's offline/pending_sync cache on logout; simply switch active namespace to guest
        activeGoogleUid = null;
        localStorage.removeItem(LEGACY_KEYS.USER_PROFILE);
      }
    } catch (e) {
      console.error('Failed to save user profile:', e);
    }
  },

  onUserLogout(): void {
    this.saveUserProfile(null);
  },

  // Safely migrate ONLY local guest sessions created on this device to the newly logged-in Google user
  async migrateGuestDataToGoogleUser(user: {
    uid: string;
    displayName?: string | null;
    email?: string | null;
    photoURL?: string | null;
  }): Promise<BillSession[]> {
    const deviceUid = getDeviceClientUid();
    const guestSessions = readSessionsForIdentity(null).filter(
      (s) => !s.userId || s.userId === deviceUid || s.userId.startsWith('user_')
    );
    const guestBanks = this.getBankAccountsForIdentity(null);
    const guestWallets = this.getEWalletsForIdentity(null);
    const guestQris = this.getQrisAccountsForIdentity(null);

    // Switch namespace to the authenticated Google user BEFORE cloud merge
    this.saveUserProfile(user);

    // Preserve any existing local settings in the user's namespace; seed from guest only if empty
    if (this.getBankAccounts().length === 0 && guestBanks.length > 0) {
      localStorage.setItem(nsKey(BASE_KEYS.BANK_ACCOUNTS), JSON.stringify(guestBanks));
    }
    if (this.getEWallets().length === 0 && guestWallets.length > 0) {
      localStorage.setItem(nsKey(BASE_KEYS.E_WALLETS), JSON.stringify(guestWallets));
    }
    if (this.getQrisAccounts().length === 0 && guestQris.length > 0) {
      localStorage.setItem(nsKey(BASE_KEYS.QRIS_ACCOUNTS), JSON.stringify(guestQris));
    }

    const fb = await getFirebaseService();
    const cloudRes = await fb.getSessionsWithResult(user.uid);
    if (cloudRes.error) {
      throw new Error(`Gagal memuat sesi dari Google Cloud: ${cloudRes.error}. Data lokal tetap aman.`);
    }
    const cloudSessions = filterOutDemos(cloudRes.sessions);
    const userLocalSessions = readSessionsForIdentity(user.uid);

    const cloudIds = new Set(cloudSessions.map((s) => s.id));
    const claimableGuestSessions: BillSession[] = [];

    for (const gs of guestSessions) {
      // Do not overwrite an existing cloud session or migrate completely blank sessions
      if (!cloudIds.has(gs.id) && isSessionMeaningfullyPopulated(gs)) {
        claimableGuestSessions.push({
          ...gs,
          userId: user.uid,
          userEmail: user.email || gs.userEmail,
          syncState: 'pending_sync',
        });
      }
    }

    const succeededGuestIds = new Set<string>();
    if (claimableGuestSessions.length > 0) {
      const batchRes = await fb.saveSessionsBatch(claimableGuestSessions);
      batchRes.succeededIds.forEach((id) => succeededGuestIds.add(id));
      claimableGuestSessions.forEach((s) => {
        s.syncState = succeededGuestIds.has(s.id) ? 'synced' : 'pending_sync';
      });
    }

    // Remove ONLY guest sessions already in cloud OR successfully uploaded; retain failed ones in guest bucket
    const migratedOrAlreadyInCloudIds = new Set<string>([...cloudIds, ...succeededGuestIds]);
    const remainingGuest = readSessionsForIdentity(null).filter(
      (s) => !migratedOrAlreadyInCloudIds.has(s.id) && isSessionMeaningfullyPopulated(s)
    );
    writeSessionsForIdentity(remainingGuest, null);
    localStorage.removeItem(nsKey(BASE_KEYS.ACTIVE_SESSION, null));

    const merged = mergeCloudAndLocalSessions(
      [...userLocalSessions, ...claimableGuestSessions],
      cloudSessions
    );
    writeSessionsForIdentity(merged, user.uid);
    await this.syncSettingsFromCloud();
    this.releaseGuestPaymentMethods(user.uid);
    return merged;
  },

  /**
   * Rekening mode tamu sudah jadi milik akun yang login, jadi dihapus dari mode tamu. Kalau tidak,
   * akun berikutnya yang login di browser ini ikut mendapat rekening yang sama.
   */
  releaseGuestPaymentMethods(uid: string): void {
    if (activeGoogleUid !== uid) return;
    const missing = <T,>(own: T[], guest: T[], key: (x: T) => string) => {
      const known = new Set(own.map(key));
      return guest.filter((x) => !known.has(key(x)));
    };
    const banks = missing<BankAccount>(this.getBankAccounts(), this.getBankAccountsForIdentity(null), (x) => x.id);
    if (banks.length > 0) this.saveBankAccounts([...this.getBankAccounts(), ...banks]);
    const wallets = missing<EWalletAccount>(this.getEWallets(), this.getEWalletsForIdentity(null), (x) => x.id);
    if (wallets.length > 0) this.saveEWallets([...this.getEWallets(), ...wallets]);
    const qris = missing<SavedQrisAccount>(this.getQrisAccounts(), this.getQrisAccountsForIdentity(null), (x) => x.payload);
    qris.forEach((q) => this.addQrisAccount({ ...q, isDefault: undefined }));
    for (const key of [
      BASE_KEYS.BANK_ACCOUNTS,
      BASE_KEYS.E_WALLETS,
      BASE_KEYS.QRIS_ACCOUNTS,
      BASE_KEYS.DEFAULT_QRIS,
      BASE_KEYS.DEFAULT_QRIS_MERCHANT,
      BASE_KEYS.DEFAULT_QRIS_ID,
      BASE_KEYS.BANK_PAYMENT_INFO,
    ]) {
      removeCachedKey(nsKey(key, null));
    }
  },

  // Get all saved sessions for active identity
  getSessions(): BillSession[] {
    // Pengaman tampil: tagihan milik akun Google lain tidak pernah ikut, walau namespace sempat tercampur
    return readSessionsForIdentity(activeGoogleUid).filter((s) =>
      sessionBelongsToIdentity(s.userId, activeGoogleUid)
    );
  },

  saveSessions(
    sessions: BillSession[],
    options?: { allowReceiptRemovalSessionId?: string; deletedSessionId?: string; deletedSessionIds?: string[] }
  ): boolean {
    return writeSessionsForIdentity(sessions, activeGoogleUid, options);
  },

  /**
   * `allCloudIds` lists every bill on the server. With it, a bill that this device has already seen
   * there and that is now gone was deleted on another device, so it is removed here too.
   */
  mergeCloudSnapshot(
    cloudSessions: BillSession[],
    options?: { allCloudIds?: string[]; onDeletedElsewhere?: (ids: string[]) => void }
  ): BillSession[] {
    const cleanedCloud = filterOutDemos(cloudSessions);
    if (options?.allCloudIds) {
      const removed = this.removeSessionsDeletedElsewhere(cleanedCloud, options.allCloudIds);
      if (removed.length > 0) options.onDeletedElsewhere?.(removed);
    }
    const localSessions = this.getSessions();
    const merged = mergeCloudAndLocalSessions(localSessions, cleanedCloud);
    const isUnchanged =
      merged.length === localSessions.length &&
      merged.every((m, idx) => {
        const l = localSessions[idx];
        return l && l.id === m.id && JSON.stringify(l) === JSON.stringify(m);
      });
    if (!isUnchanged) {
      this.saveSessions(merged);
    }
    return merged;
  },

  removeSessionsDeletedElsewhere(cloudSessions: BillSession[], allCloudIds: string[]): string[] {
    if (!activeGoogleUid) return [];
    const key = nsKey(BASE_KEYS.SEEN_IN_CLOUD);
    const seen = readCachedJson<Record<string, number>>(key, {}) || {};
    const inCloud = new Set(allCloudIds);
    const localSessions = this.getSessions();

    // Unsent edits, or a version newer than the server ever had, are never thrown away
    const removed = localSessions
      .filter(
        (s) =>
          s.id in seen &&
          !inCloud.has(s.id) &&
          s.syncState === 'synced' &&
          (s.updatedAt || 0) <= seen[s.id]
      )
      .map((s) => s.id);
    // A server that suddenly holds nothing looks like a fault, not like someone deleting every bill
    if (allCloudIds.length === 0 && removed.length > 1) return [];

    if (removed.length > 0) {
      const gone = new Set(removed);
      this.saveSessions(
        localSessions.filter((s) => !gone.has(s.id)),
        { deletedSessionIds: removed }
      );
      const active = this.getActiveSession();
      if (active && gone.has(active.id)) removeCachedKey(nsKey(BASE_KEYS.ACTIVE_SESSION));
    }

    const nextSeen: Record<string, number> = {};
    for (const id of Object.keys(seen)) {
      if (inCloud.has(id)) nextSeen[id] = seen[id];
    }
    for (const s of cloudSessions) nextSeen[s.id] = s.updatedAt || 0;
    if (JSON.stringify(nextSeen) !== JSON.stringify(seen)) writeCachedJson(key, nextSeen);
    return removed;
  },

  async pushPendingSessionsToCloud(): Promise<{
    pushedCount: number;
    failedIds: string[];
    error?: string;
  }> {
    if (!activeGoogleUid) return { pushedCount: 0, failedIds: [] };
    const localSessions = this.getSessions();
    const pendingLocal = localSessions.filter(
      (s) =>
        s.syncState === 'pending_sync' &&
        (!s.userId || s.userId === activeGoogleUid || s.userId.startsWith('user_')) &&
        (isSessionMeaningfullyPopulated(s) || Boolean(s.name?.trim()))
    );
    if (pendingLocal.length === 0) return { pushedCount: 0, failedIds: [] };
    try {
      const fb = await getFirebaseService();
      const batchRes = await fb.saveSessionsBatch(pendingLocal);
      if (batchRes.succeededIds.length > 0) {
        const okSet = new Set(batchRes.succeededIds);
        const updated = this.getSessions().map((s) =>
          okSet.has(s.id) && s.syncState === 'pending_sync'
            ? { ...s, userId: activeGoogleUid!, syncState: 'synced' as const }
            : s
        );
        this.saveSessions(updated);
      }
      const firstErr =
        batchRes.failedIds.length > 0
          ? batchRes.errors[batchRes.failedIds[0]] || 'Sebagian sesi gagal diunggah ke cloud.'
          : undefined;
      return {
        pushedCount: batchRes.succeededIds.length,
        failedIds: batchRes.failedIds,
        ...(firstErr ? { error: firstErr } : {}),
      };
    } catch (err: any) {
      console.warn('Background pending session push notice:', err);
      return {
        pushedCount: 0,
        failedIds: pendingLocal.map((s) => s.id),
        error: err?.message || 'Gagal mengunggah sesi lokal ke cloud.',
      };
    }
  },

  markSessionSyncedLocally(sessionId: string, syncedUpdatedAt?: number): void {
    if (!sessionId) return;
    const sessions = this.getSessions();
    const idx = sessions.findIndex((s) => s.id === sessionId);
    if (idx === -1) return;
    const cur = sessions[idx];
    if (cur.syncState === 'synced') return;
    if (syncedUpdatedAt && (cur.updatedAt || 0) > syncedUpdatedAt) return;
    const next = [...sessions];
    next[idx] = { ...cur, syncState: 'synced' };
    this.saveSessions(next);
    const active = this.getActiveSession();
    if (active?.id === sessionId && (!syncedUpdatedAt || (active.updatedAt || 0) <= syncedUpdatedAt)) {
      this.setActiveSession(next[idx]);
    }
  },

  getPendingVaultSyncSessionIds(): string[] {
    try {
      const raw = localStorage.getItem('nansplit_pending_receipt_syncs_v1');
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  },

  markSessionVaultSyncPending(sessionId: string): void {
    if (!sessionId) return;
    try {
      const current = new Set(this.getPendingVaultSyncSessionIds());
      current.add(sessionId);
      const bounded = Array.from(current).slice(-20);
      localStorage.setItem('nansplit_pending_receipt_syncs_v1', JSON.stringify(bounded));
    } catch {}
  },

  clearSessionVaultSyncPending(sessionId: string): void {
    if (!sessionId) return;
    try {
      const current = this.getPendingVaultSyncSessionIds().filter((id) => id !== sessionId);
      if (current.length === 0) {
        localStorage.removeItem('nansplit_pending_receipt_syncs_v1');
      } else {
        localStorage.setItem('nansplit_pending_receipt_syncs_v1', JSON.stringify(current));
      }
    } catch {}
  },

  // Save or update a single session (local + Firebase Cloud Firestore if authenticated).
  // Returns false when the bill could not be written to this browser's storage.
  saveSession(
    session: BillSession,
    options?: {
      skipCloudSync?: boolean;
      syncState?: BillSession['syncState'];
      allowReceiptRemoval?: boolean;
    }
  ): boolean {
    const sessions = [...this.getSessions()];
    const index = sessions.findIndex((s) => s.id === session.id);
    const existing = index !== -1 ? sessions[index] : readSessionBackupsForIdentity(activeGoogleUid)[session.id];
    const guarded = guardSessionAntiRegression(session, existing, {
      allowReceiptRemoval: options?.allowReceiptRemoval,
    });
    const updated: BillSession = {
      ...guarded,
      updatedAt:
        options?.skipCloudSync && guarded.updatedAt
          ? guarded.updatedAt
          : // Always later than the version it replaces, even when this device's clock runs behind
            Math.max(Date.now(), session.updatedAt || 0, (existing?.updatedAt || 0) + 1),
      syncState:
        options?.syncState ?? (activeGoogleUid ? 'pending_sync' : 'local_only'),
    };

    if (index !== -1) {
      sessions[index] = updated;
    } else {
      sessions.unshift(updated);
    }
    const savedLocally = this.saveSessions(
      sessions,
      options?.allowReceiptRemoval ? { allowReceiptRemovalSessionId: updated.id } : undefined
    );
    this.setActiveSession(updated);

    const isCompletelyBlank =
      !updated.name?.trim() &&
      (!updated.members || updated.members.length === 0) &&
      (!updated.receipts || updated.receipts.length === 0);

    if (activeGoogleUid && !options?.skipCloudSync && !isCompletelyBlank) {
      getFirebaseService()
        .then((fb) => fb.saveSession(updated))
        .catch((err) => {
          console.warn('Firebase background save notice:', err);
        });
    }
    return savedLocally;
  },

  // Update a specific member's payment status locally after verified backend change
  updateSessionPaymentStatusesLocally(
    sessionId: string,
    memberId: string,
    status: PaymentStatus,
    updatedAt = Date.now()
  ): BillSession | null {
    const sessions = [...this.getSessions()];
    const idx = sessions.findIndex((s) => s.id === sessionId);
    if (idx === -1) return null;
    const current = sessions[idx];
    const updated: BillSession = {
      ...current,
      paymentStatuses: {
        ...(current.paymentStatuses || {}),
        [memberId]: status,
      },
      updatedAt,
      syncState: activeGoogleUid ? 'pending_sync' : 'local_only',
    };
    sessions[idx] = updated;
    this.saveSessions(sessions);
    const active = this.getActiveSession();
    if (active?.id === sessionId) {
      this.setActiveSession(updated);
    }
    return updated;
  },

  // Remove a session from local namespace & activeSession only (used after atomic cloud delete + hub deactivation)
  deleteSessionLocalOnly(sessionId: string): void {
    const sessions = this.getSessions().filter((s) => s.id !== sessionId);
    this.saveSessions(sessions, { deletedSessionId: sessionId });
    const active = this.getActiveSession();
    if (active?.id === sessionId) {
      removeCachedKey(nsKey(BASE_KEYS.ACTIVE_SESSION));
    }
  },

  // Delete a session (local + Firebase Cloud Firestore)
  deleteSession(sessionId: string): void {
    this.deleteSessionLocalOnly(sessionId);

    if (activeGoogleUid) {
      getFirebaseService()
        .then((fb) => fb.deleteSession(sessionId))
        .catch((err) => {
          console.warn('Firebase background delete notice:', err);
        });
    }
  },

  // Synchronize between Google Cloud Firestore and local identity cache (with explicit error feedback)
  async syncFromCloudWithResult(): Promise<{ sessions: BillSession[]; error?: string }> {
    if (!activeGoogleUid) {
      return { sessions: this.getSessions() };
    }
    try {
      const fb = await getFirebaseService();
      const cloudRes = await fb.getSessionsWithResult(activeGoogleUid);
      const localSessions = this.getSessions();
      if (cloudRes.error) {
        return { sessions: localSessions, error: cloudRes.error };
      }

      const cleanedCloud = filterOutDemos(cloudRes.sessions);
      const pendingLocal = localSessions.filter(
        (s) =>
          s.syncState === 'pending_sync' &&
          (!s.userId || s.userId === activeGoogleUid || s.userId.startsWith('user_')) &&
          (isSessionMeaningfullyPopulated(s) || Boolean(s.name?.trim()))
      );
      let pushError: string | undefined;
      const pushedOkIds = new Set<string>();
      if (pendingLocal.length > 0) {
        const cloudById = new Map(cleanedCloud.map((c) => [c.id, c]));
        const toPush = pendingLocal.filter((l) => {
          const c = cloudById.get(l.id);
          return !c || (l.updatedAt || 0) > (c.updatedAt || 0) ||
            (isSessionMeaningfullyPopulated(l) && !isSessionMeaningfullyPopulated(c));
        });
        if (toPush.length > 0) {
          const batchRes = await fb.saveSessionsBatch(toPush);
          batchRes.succeededIds.forEach((id) => pushedOkIds.add(id));
          if (batchRes.failedIds.length > 0) {
            pushError = batchRes.errors[batchRes.failedIds[0]] || 'Sebagian sesi gagal diunggah ke cloud.';
          }
        }
      }

      const localAfterPush = localSessions.map((s) =>
        pushedOkIds.has(s.id)
          ? { ...s, userId: activeGoogleUid!, syncState: 'synced' as const }
          : s
      );
      const merged = mergeCloudAndLocalSessions(localAfterPush, cleanedCloud);
      this.saveSessions(merged);
      return pushError ? { sessions: merged, error: pushError } : { sessions: merged };
    } catch (err: any) {
      console.error('Cloud sync error:', err);
      return {
        sessions: this.getSessions(),
        error: err?.message || 'Gagal sinkronisasi dengan cloud.',
      };
    }
  },

  async syncFromCloud(): Promise<BillSession[]> {
    const res = await this.syncFromCloudWithResult();
    return res.sessions;
  },

  // Get active session
  getActiveSession(): BillSession | null {
    try {
      const key = nsKey(BASE_KEYS.ACTIVE_SESSION);
      const parsed = readCachedJson<BillSession | null>(key, null);
      if (!parsed) return null;
      if (parsed.id?.startsWith('session_demo_') || parsed.id?.startsWith('sample_session_')) {
        removeCachedKey(key);
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  },

  // Set active session
  setActiveSession(session: BillSession | null): void {
    try {
      const key = nsKey(BASE_KEYS.ACTIVE_SESSION);
      if (session) {
        writeCachedJson(key, session);
      } else {
        removeCachedKey(key);
      }
    } catch (e) {
      console.error('Failed to set active session:', e);
    }
  },

  getDefaultQris(): string {
    try {
      const direct = readCachedString(nsKey(BASE_KEYS.DEFAULT_QRIS));
      if (direct) return direct;
      const defAcc = this.getDefaultQrisAccount();
      return defAcc ? defAcc.payload : '';
    } catch {
      return '';
    }
  },

  getDefaultQrisMerchant(): string {
    try {
      const direct = readCachedString(nsKey(BASE_KEYS.DEFAULT_QRIS_MERCHANT));
      if (direct) return direct;
      const defAcc = this.getDefaultQrisAccount();
      return defAcc ? defAcc.merchantName : '';
    } catch {
      return '';
    }
  },

  saveDefaultQris(payload: string, merchantName?: string): void {
    try {
      const trimmed = payload.trim();
      if (trimmed) {
        writeCachedString(nsKey(BASE_KEYS.DEFAULT_QRIS), trimmed);
      } else {
        removeCachedKey(nsKey(BASE_KEYS.DEFAULT_QRIS));
      }
      if (merchantName) {
        writeCachedString(nsKey(BASE_KEYS.DEFAULT_QRIS_MERCHANT), merchantName);
      } else if (!trimmed) {
        removeCachedKey(nsKey(BASE_KEYS.DEFAULT_QRIS_MERCHANT));
      }
      const catalog = this.getQrisCatalog();
      const existing = trimmed ? catalog.find((a) => a.payload === trimmed) : undefined;
      if (existing) {
        this.setDefaultQrisAccount(existing.id);
      } else if (trimmed) {
        this.addQrisAccount({
          name: merchantName || 'QRIS Utama',
          payload: trimmed,
          merchantName: merchantName || 'Merchant',
          isDefault: true,
          isActive: true,
        });
      }
      void this.syncUserSettingsToCloud();
    } catch (e) {
      console.error('Failed to save default QRIS:', e);
    }
  },

  getRawQrisAccountsForIdentity(googleUid: string | null): SavedQrisAccount[] {
    const key = nsKey(BASE_KEYS.QRIS_ACCOUNTS, googleUid);
    const parsed = readCachedJson<SavedQrisAccount[]>(key, []);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => normalizeQrisCatalogEntry(item))
      .filter((item): item is SavedQrisAccount => Boolean(item));
  },

  getQrisAccountsForIdentity(googleUid: string | null): SavedQrisAccount[] {
    return this.getRawQrisAccountsForIdentity(googleUid).filter(
      (q) => !q.isDeleted && q.isActive !== false
    );
  },

  getQrisCatalog(): SavedQrisAccount[] {
    try {
      const key = nsKey(BASE_KEYS.QRIS_ACCOUNTS);
      const hasInitializedCatalog = localStorage.getItem(key) !== null;
      const raw = this.getRawQrisAccountsForIdentity(activeGoogleUid);
      if (hasInitializedCatalog) {
        return raw.filter((q) => !q.isDeleted);
      }
      const legacyPayload = readCachedString(nsKey(BASE_KEYS.DEFAULT_QRIS));
      if (legacyPayload) {
        const legacyMerchant = readCachedString(nsKey(BASE_KEYS.DEFAULT_QRIS_MERCHANT)) || 'QRIS Utama';
        const now = Date.now();
        const migrated: SavedQrisAccount = {
          id: `qris_legacy_${activeGoogleUid || 'local'}`,
          name: legacyMerchant,
          payload: legacyPayload,
          merchantName: legacyMerchant,
          isDefault: true,
          isActive: true,
          createdAt: now,
          updatedAt: now,
          revision: 1,
          updatedByDevice: getDeviceClientUid(),
        };
        writeCachedJson(key, [migrated]);
        writeCachedString(nsKey(BASE_KEYS.DEFAULT_QRIS_ID), migrated.id);
        return [migrated];
      }
      return [];
    } catch {
      return [];
    }
  },

  getQrisAccounts(options?: { includeInactive?: boolean }): SavedQrisAccount[] {
    const catalog = this.getQrisCatalog();
    if (options?.includeInactive) {
      return catalog;
    }
    return catalog.filter((q) => q.isActive !== false);
  },

  getQrisCatalogForCloudSync(): SavedQrisAccount[] {
    const key = nsKey(BASE_KEYS.QRIS_ACCOUNTS);
    if (localStorage.getItem(key) === null) {
      // Trigger legacy migration if needed before reading raw catalog
      this.getQrisCatalog();
    }
    const raw = this.getRawQrisAccountsForIdentity(activeGoogleUid);
    return compactQrisCatalogForCloudSync(raw, 15);
  },

  _commitRawQrisCatalog(
    rawEntries: SavedQrisAccount[],
    options?: { skipCloudSync?: boolean; markDirty?: boolean; immediateCloudSync?: boolean }
  ): void {
    const compacted = compactQrisCatalogForCloudSync(rawEntries, 15);
    writeCachedJson(nsKey(BASE_KEYS.QRIS_ACCOUNTS), compacted);

    const activeList = compacted.filter((q) => !q.isDeleted && q.isActive !== false);
    const defaultAcc = activeList.find((a) => a.isDefault) || activeList[0] || null;
    if (defaultAcc) {
      writeCachedString(nsKey(BASE_KEYS.DEFAULT_QRIS), defaultAcc.payload);
      writeCachedString(nsKey(BASE_KEYS.DEFAULT_QRIS_MERCHANT), defaultAcc.merchantName);
      writeCachedString(nsKey(BASE_KEYS.DEFAULT_QRIS_ID), defaultAcc.id);
    } else {
      removeCachedKey(nsKey(BASE_KEYS.DEFAULT_QRIS));
      removeCachedKey(nsKey(BASE_KEYS.DEFAULT_QRIS_MERCHANT));
      removeCachedKey(nsKey(BASE_KEYS.DEFAULT_QRIS_ID));
    }

    if (options?.markDirty !== false) {
      writeCachedString(nsKey(BASE_KEYS.SETTINGS_DIRTY), '1');
      writeCachedString(nsKey(BASE_KEYS.SETTINGS_UPDATED_AT), String(Date.now()));
    }

    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(
        new CustomEvent('nansplit:settings-updated', { detail: { uid: activeGoogleUid } })
      );
    }

    if (!options?.skipCloudSync) {
      void this.syncUserSettingsToCloud({
        immediate: options?.immediateCloudSync ?? false,
      });
    }
  },

  saveQrisAccounts(accounts: SavedQrisAccount[]): void {
    try {
      const now = Date.now();
      const deviceUid = getDeviceClientUid();
      const existingRaw: SavedQrisAccount[] = this.getRawQrisAccountsForIdentity(activeGoogleUid);
      const existingById = new Map<string, SavedQrisAccount>(existingRaw.map((q) => [q.id, q]));

      const incomingNormalized = (accounts || [])
        .map((a) => normalizeQrisCatalogEntry(a))
        .filter((a): a is SavedQrisAccount => Boolean(a));
      const incomingIds = new Set(incomingNormalized.map((a) => a.id));

      const nextEntries: SavedQrisAccount[] = incomingNormalized.map((a) => {
        const prev = existingById.get(a.id);
        const changed =
          !prev ||
          prev.name !== a.name ||
          prev.payload !== a.payload ||
          prev.merchantName !== a.merchantName ||
          (prev.merchantCity || '') !== (a.merchantCity || '') ||
          Boolean(prev.isDefault) !== Boolean(a.isDefault) ||
          (prev.isActive !== false) !== (a.isActive !== false);
        return {
          ...a,
          updatedAt: changed ? Math.max(now, (prev?.updatedAt || 0) + 1) : a.updatedAt || now,
          revision: changed ? (prev?.revision || 0) + 1 : a.revision || 1,
          updatedByDevice: changed ? deviceUid : a.updatedByDevice || deviceUid,
        };
      });

      // Preserve tombstones for previously deleted entries or entries removed via saveQrisAccounts
      for (const prev of existingRaw) {
        if (!incomingIds.has(prev.id)) {
          nextEntries.push(
            prev.isDeleted
              ? prev
              : {
                  ...prev,
                  isDeleted: true,
                  isActive: false,
                  isDefault: false,
                  deletedAt: now,
                  updatedAt: Math.max(now, (prev.updatedAt || 0) + 1),
                  revision: (prev.revision || 0) + 1,
                  updatedByDevice: deviceUid,
                }
          );
        }
      }

      this._commitRawQrisCatalog(nextEntries, { immediateCloudSync: false });
    } catch (e) {
      console.error('Failed to save QRIS accounts:', e);
    }
  },

  addQrisAccount(data: {
    name: string;
    payload: string;
    merchantName?: string;
    merchantCity?: string;
    isDefault?: boolean;
    isActive?: boolean;
  }): SavedQrisAccount {
    // Ensure migration runs before reading raw list
    this.getQrisCatalog();
    const rawCatalog = this.getRawQrisAccountsForIdentity(activeGoogleUid);
    const activeCatalog = rawCatalog.filter((q) => !q.isDeleted);
    const isActive = data.isActive !== false;
    const hasActiveDefault = activeCatalog.some((q) => q.isActive !== false && q.isDefault);
    const shouldBeDefault = isActive && (data.isDefault ?? !hasActiveDefault);
    const now = Date.now();
    const deviceUid = getDeviceClientUid();

    const newAccount: SavedQrisAccount = {
      id: `qris_${now}_${Math.random().toString(36).substring(2, 6)}`,
      name: data.name.trim() || data.merchantName || 'QRIS Baru',
      payload: data.payload.trim(),
      merchantName: data.merchantName || 'Merchant',
      ...(data.merchantCity ? { merchantCity: data.merchantCity } : {}),
      isDefault: shouldBeDefault,
      isActive,
      createdAt: now,
      updatedAt: now,
      revision: 1,
      updatedByDevice: deviceUid,
    };

    const updatedRaw = rawCatalog.map((a) =>
      shouldBeDefault && !a.isDeleted && a.isDefault
        ? {
            ...a,
            isDefault: false,
            updatedAt: Math.max(now, (a.updatedAt || 0) + 1),
            revision: (a.revision || 1) + 1,
            updatedByDevice: deviceUid,
          }
        : a
    );
    const nextList = shouldBeDefault ? [newAccount, ...updatedRaw] : [...updatedRaw, newAccount];

    this._commitRawQrisCatalog(nextList, { immediateCloudSync: false });
    return newAccount;
  },

  updateQrisAccount(id: string, updates: Partial<SavedQrisAccount>): SavedQrisAccount | null {
    this.getQrisCatalog();
    const rawCatalog = this.getRawQrisAccountsForIdentity(activeGoogleUid);
    const target = rawCatalog.find((a) => a.id === id && !a.isDeleted);
    if (!target) return null;

    const now = Date.now();
    const deviceUid = getDeviceClientUid();
    const nextIsActive = updates.isActive !== undefined ? updates.isActive : target.isActive !== false;
    const requestedDefault = updates.isDefault === true && nextIsActive;

    let updatedTarget: SavedQrisAccount = {
      ...target,
      ...updates,
      isActive: nextIsActive,
      isDefault: nextIsActive ? (updates.isDefault !== undefined ? updates.isDefault : target.isDefault) : false,
      updatedAt: Math.max(now, (target.updatedAt || 0) + 1),
      revision: (target.revision || 1) + 1,
      updatedByDevice: deviceUid,
    };

    let updatedRaw = rawCatalog.map((a) => {
      if (a.id === id) return updatedTarget;
      if (requestedDefault && a.isDefault && !a.isDeleted) {
        return {
          ...a,
          isDefault: false,
          updatedAt: Math.max(now, (a.updatedAt || 0) + 1),
          revision: (a.revision || 1) + 1,
          updatedByDevice: deviceUid,
        };
      }
      return a;
    });

    // If default was deactivated, promote first remaining active QRIS to default
    const hasActiveDefault = updatedRaw.some((q) => !q.isDeleted && q.isActive !== false && q.isDefault);
    if (!hasActiveDefault) {
      const firstActiveIdx = updatedRaw.findIndex((q) => !q.isDeleted && q.isActive !== false);
      if (firstActiveIdx !== -1) {
        const promo = updatedRaw[firstActiveIdx];
        updatedRaw[firstActiveIdx] = {
          ...promo,
          isDefault: true,
          updatedAt: Math.max(now, (promo.updatedAt || 0) + 1),
          revision: (promo.revision || 1) + 1,
          updatedByDevice: deviceUid,
        };
        if (promo.id === id) {
          updatedTarget = updatedRaw[firstActiveIdx];
        }
      }
    }

    this._commitRawQrisCatalog(updatedRaw, { immediateCloudSync: false });
    return updatedTarget;
  },

  toggleQrisAccountActive(id: string, nextActive?: boolean): SavedQrisAccount | null {
    const target = this.getQrisCatalog().find((a) => a.id === id);
    if (!target) return null;
    const resolvedActive = nextActive !== undefined ? nextActive : target.isActive === false;
    return this.updateQrisAccount(id, {
      isActive: resolvedActive,
      ...(resolvedActive ? {} : { isDefault: false }),
    });
  },

  deleteQrisAccount(id: string): void {
    this.getQrisCatalog();
    const rawCatalog = this.getRawQrisAccountsForIdentity(activeGoogleUid);
    const target = rawCatalog.find((a) => a.id === id && !a.isDeleted);
    if (!target) return;

    const now = Date.now();
    const deviceUid = getDeviceClientUid();

    const updatedRaw = rawCatalog.map((a) =>
      a.id === id
        ? {
            ...a,
            isDeleted: true,
            isActive: false,
            isDefault: false,
            deletedAt: now,
            updatedAt: Math.max(now, (a.updatedAt || 0) + 1),
            revision: (a.revision || 1) + 1,
            updatedByDevice: deviceUid,
          }
        : a
    );

    if (target.isDefault) {
      const firstActiveIdx = updatedRaw.findIndex((a) => !a.isDeleted && a.isActive !== false);
      if (firstActiveIdx !== -1) {
        const nextDef = updatedRaw[firstActiveIdx];
        updatedRaw[firstActiveIdx] = {
          ...nextDef,
          isDefault: true,
          updatedAt: Math.max(now, (nextDef.updatedAt || 0) + 1),
          revision: (nextDef.revision || 1) + 1,
          updatedByDevice: deviceUid,
        };
      }
    }

    this._commitRawQrisCatalog(updatedRaw, { immediateCloudSync: false });
  },

  setDefaultQrisAccount(id: string): void {
    this.updateQrisAccount(id, { isDefault: true, isActive: true });
  },

  getDefaultQrisAccount(): SavedQrisAccount | null {
    const activeAccounts = this.getQrisAccounts();
    if (activeAccounts.length === 0) return null;
    return activeAccounts.find((a) => a.isDefault) || activeAccounts[0];
  },

  getBankAccountsForIdentity(googleUid: string | null): BankAccount[] {
    const parsed = readCachedJson<BankAccount[]>(nsKey(BASE_KEYS.BANK_ACCOUNTS, googleUid), []);
    return Array.isArray(parsed) ? parsed : [];
  },

  getBankAccounts(): BankAccount[] {
    return this.getBankAccountsForIdentity(activeGoogleUid);
  },

  /**
   * Tandai ada perubahan sebelum dikirim, supaya data lama dari cloud yang datang belakangan
   * tidak menimpa rekening baru atau memunculkan lagi yang sudah dihapus.
   */
  _noteAccountChange(previous: { id: string }[], next: { id: string }[]): void {
    const kept = new Set(next.map((x) => x.id));
    const removed = previous.filter((x) => !kept.has(x.id)).map((x) => x.id);
    if (removed.length > 0) {
      const key = nsKey(BASE_KEYS.DELETED_ACCOUNTS);
      const known = readCachedJson<string[]>(key, []);
      writeCachedJson(key, [...new Set([...known, ...removed])].slice(-100));
    }
    if (activeGoogleUid) writeCachedString(nsKey(BASE_KEYS.SETTINGS_DIRTY), '1');
  },

  saveBankAccounts(accounts: BankAccount[]): void {
    try {
      this._noteAccountChange(this.getBankAccounts(), accounts);
      writeCachedJson(nsKey(BASE_KEYS.BANK_ACCOUNTS), accounts);
      this.updateFormattedPaymentInfo();
      this.syncUserSettingsToCloud();
    } catch (e) {
      console.error('Failed to save bank accounts:', e);
    }
  },

  getEWalletsForIdentity(googleUid: string | null): EWalletAccount[] {
    const parsed = readCachedJson<EWalletAccount[]>(nsKey(BASE_KEYS.E_WALLETS, googleUid), []);
    return Array.isArray(parsed) ? parsed : [];
  },

  getEWallets(): EWalletAccount[] {
    return this.getEWalletsForIdentity(activeGoogleUid);
  },

  saveEWallets(wallets: EWalletAccount[]): void {
    try {
      this._noteAccountChange(this.getEWallets(), wallets);
      writeCachedJson(nsKey(BASE_KEYS.E_WALLETS), wallets);
      this.updateFormattedPaymentInfo();
      this.syncUserSettingsToCloud();
    } catch (e) {
      console.error('Failed to save e-wallets:', e);
    }
  },

  formatPaymentSummary(banks?: BankAccount[], ewallets?: EWalletAccount[]): string {
    const bList = banks || this.getBankAccounts();
    const wList = ewallets || this.getEWallets();
    const parts: string[] = [];

    bList.forEach((b) => {
      parts.push(`${b.bankName}: ${b.accountNumber} (a.n. ${b.accountHolder})`);
    });

    wList.forEach((w) => {
      parts.push(`${w.walletType}: ${w.accountNumber} (a.n. ${w.accountHolder})`);
    });

    return parts.join(' • ');
  },

  resolveSessionPaymentMethods(session?: Partial<BillSession> | null): {
    bankAccounts: BankAccount[];
    eWallets: EWalletAccount[];
    formattedInfo: string;
    isCustomSelection: boolean;
    includeQris: boolean;
    hasQris: boolean;
    qrisPayload: string | null;
    qrisName: string | null;
    qrisAccount: SavedQrisAccount | null;
    activeQrisAccounts: SavedQrisAccount[];
    allQrisAccounts: SavedQrisAccount[];
  } {
    const allBanks = this.getBankAccounts();
    const allWallets = this.getEWallets();
    const allQris = this.getQrisAccounts();
    const fullQrisCatalog = this.getQrisCatalog();

    let activeBanks: BankAccount[];
    let activeWallets: EWalletAccount[];
    let isCustomSelection = false;

    if (session?.selectedBankAccountIds !== undefined) {
      isCustomSelection = true;
      const selectedIds = new Set(session.selectedBankAccountIds);
      const fromSettings = allBanks.filter((b) => selectedIds.has(b.id));
      activeBanks =
        fromSettings.length > 0
          ? fromSettings
          : (session.bankAccounts || []).filter((b) => selectedIds.has(b.id));
    } else if (session?.bankAccounts && session.bankAccounts.length > 0) {
      activeBanks = session.bankAccounts;
    } else {
      activeBanks = allBanks;
    }

    if (session?.selectedEWalletIds !== undefined) {
      isCustomSelection = true;
      const selectedIds = new Set(session.selectedEWalletIds);
      const fromSettings = allWallets.filter((w) => selectedIds.has(w.id));
      activeWallets =
        fromSettings.length > 0
          ? fromSettings
          : (session.eWallets || []).filter((w) => selectedIds.has(w.id));
    } else if (session?.eWallets && session.eWallets.length > 0) {
      activeWallets = session.eWallets;
    } else {
      activeWallets = allWallets;
    }

    const formattedInfo = this.formatPaymentSummary(activeBanks, activeWallets);

    let activeQrisAccounts: SavedQrisAccount[] = [];
    if (Array.isArray(session?.selectedQrisIds)) {
      isCustomSelection = true;
      const selectedQrisSet = new Set(session.selectedQrisIds);
      activeQrisAccounts = fullQrisCatalog.filter((q) => selectedQrisSet.has(q.id));
      if (
        activeQrisAccounts.length === 0 &&
        session.selectedQrisIds.length > 0 &&
        session?.merchantQrisPayload
      ) {
        activeQrisAccounts = [
          {
            id: session.selectedQrisId || session.selectedQrisIds[0],
            name: session.merchantQrisName || 'QRIS Utama',
            payload: session.merchantQrisPayload,
            merchantName: session.merchantQrisInfo?.merchantName || session.merchantQrisName || 'QRIS',
            createdAt: 0,
          },
        ];
      }
    } else {
      let chosenSingle: SavedQrisAccount | null = null;
      if (session?.selectedQrisId) {
        chosenSingle = fullQrisCatalog.find((q) => q.id === session.selectedQrisId) || null;
      }
      if (!chosenSingle && session?.merchantQrisPayload) {
        chosenSingle = fullQrisCatalog.find((q) => q.payload === session.merchantQrisPayload) || null;
      }
      if (!chosenSingle) {
        chosenSingle = this.getDefaultQrisAccount();
      }
      if (chosenSingle) {
        activeQrisAccounts = [chosenSingle];
      } else if (session?.merchantQrisPayload || this.getDefaultQris()) {
        const legacyPayload = session?.merchantQrisPayload || this.getDefaultQris();
        if (legacyPayload) {
          activeQrisAccounts = [
            {
              id: session?.selectedQrisId || 'qris_default',
              name: session?.merchantQrisName || 'QRIS Utama',
              payload: legacyPayload,
              merchantName: session?.merchantQrisInfo?.merchantName || session?.merchantQrisName || 'QRIS',
              createdAt: 0,
            },
          ];
        }
      }
    }

    let selectedQrisAccount: SavedQrisAccount | null = null;
    if (session?.selectedQrisId) {
      selectedQrisAccount =
        activeQrisAccounts.find((q) => q.id === session.selectedQrisId) ||
        fullQrisCatalog.find((q) => q.id === session.selectedQrisId) ||
        null;
    }
    if (!selectedQrisAccount && activeQrisAccounts.length > 0) {
      selectedQrisAccount = activeQrisAccounts[0];
    }
    if (!selectedQrisAccount && session?.merchantQrisPayload) {
      selectedQrisAccount = fullQrisCatalog.find((q) => q.payload === session.merchantQrisPayload) || null;
    }
    if (!selectedQrisAccount && !Array.isArray(session?.selectedQrisIds)) {
      selectedQrisAccount = this.getDefaultQrisAccount();
    }

    const availableQris =
      selectedQrisAccount?.payload ||
      (!Array.isArray(session?.selectedQrisIds) ? session?.merchantQrisPayload || this.getDefaultQris() : null) ||
      null;
    const availableQrisName =
      selectedQrisAccount?.name ||
      session?.merchantQrisName ||
      (selectedQrisAccount?.merchantName ? `QRIS (${selectedQrisAccount.merchantName})` : 'QRIS');
    const hasQris = activeQrisAccounts.length > 0 || Boolean(availableQris);
    const includeQris = session?.includeQris === false ? false : hasQris;

    const fallbackInfo = isCustomSelection
      ? ''
      : session?.bankPaymentInfo || this.getBankPaymentInfo() || '';

    return {
      bankAccounts: activeBanks,
      eWallets: activeWallets,
      formattedInfo: formattedInfo || fallbackInfo,
      isCustomSelection,
      includeQris,
      hasQris,
      qrisPayload: includeQris ? availableQris : null,
      qrisName: includeQris ? availableQrisName : null,
      qrisAccount: selectedQrisAccount,
      activeQrisAccounts: includeQris ? activeQrisAccounts : [],
      allQrisAccounts: allQris,
    };
  },

  updateFormattedPaymentInfo(): string {
    const formatted = this.formatPaymentSummary();
    if (formatted) {
      writeCachedString(nsKey(BASE_KEYS.BANK_PAYMENT_INFO), formatted);
    }
    return formatted;
  },

  getBankPaymentInfo(): string {
    try {
      const direct = readCachedString(nsKey(BASE_KEYS.BANK_PAYMENT_INFO));
      if (direct) return direct;
      return this.updateFormattedPaymentInfo();
    } catch {
      return '';
    }
  },

  saveBankPaymentInfo(info: string): void {
    try {
      writeCachedString(nsKey(BASE_KEYS.BANK_PAYMENT_INFO), info);
      this.syncUserSettingsToCloud();
    } catch (e) {
      console.error('Failed to save bank info:', e);
    }
  },

  getSavedPersons(): SavedPerson[] {
    const parsed = readCachedJson<SavedPerson[]>(nsKey(BASE_KEYS.SAVED_PERSONS), []);
    return Array.isArray(parsed) ? parsed : [];
  },

  savePerson(person: SavedPerson): void {
    try {
      const current = [...this.getSavedPersons()];
      const index = current.findIndex(
        (p) => p.id === person.id || p.name.toLowerCase() === person.name.toLowerCase()
      );
      if (index >= 0) {
        current[index] = { ...current[index], ...person };
      } else {
        current.unshift(person);
      }
      writeCachedJson(nsKey(BASE_KEYS.SAVED_PERSONS), current);
      this.addRecentMember(person.name);
      this.syncUserSettingsToCloud();
    } catch (e) {
      console.error('Failed to save person:', e);
    }
  },

  deletePerson(personId: string): void {
    try {
      const current = this.getSavedPersons().filter((p) => p.id !== personId);
      writeCachedJson(nsKey(BASE_KEYS.SAVED_PERSONS), current);
      this.syncUserSettingsToCloud();
    } catch (e) {
      console.error('Failed to delete person:', e);
    }
  },

  getSavedCircles(): SavedCircle[] {
    const parsed = readCachedJson<SavedCircle[]>(nsKey(BASE_KEYS.SAVED_CIRCLES), []);
    return Array.isArray(parsed) ? parsed : [];
  },

  saveCircle(circle: SavedCircle): void {
    try {
      const current = [...this.getSavedCircles()];
      const index = current.findIndex((c) => c.id === circle.id);
      if (index >= 0) {
        current[index] = circle;
      } else {
        current.unshift(circle);
      }
      writeCachedJson(nsKey(BASE_KEYS.SAVED_CIRCLES), current);
      this.syncUserSettingsToCloud();
    } catch (e) {
      console.error('Failed to save circle:', e);
    }
  },

  deleteCircle(circleId: string): void {
    try {
      const current = this.getSavedCircles().filter((c) => c.id !== circleId);
      writeCachedJson(nsKey(BASE_KEYS.SAVED_CIRCLES), current);
      this.syncUserSettingsToCloud();
    } catch (e) {
      console.error('Failed to delete circle:', e);
    }
  },

  getRecentMembers(): string[] {
    const parsed = readCachedJson<string[]>(nsKey(BASE_KEYS.RECENT_MEMBERS), []);
    return Array.isArray(parsed) ? parsed : [];
  },

  addRecentMember(name: string): void {
    try {
      const current = this.getRecentMembers();
      const trimmed = name.trim();
      if (trimmed && !current.some((n) => n.toLowerCase() === trimmed.toLowerCase())) {
        const updated = [trimmed, ...current].slice(0, 20);
        writeCachedJson(nsKey(BASE_KEYS.RECENT_MEMBERS), updated);
        this.syncUserSettingsToCloud();
      }
    } catch (e) {
      console.error('Failed to save recent member:', e);
    }
  },

  hasPendingSettingsSync(): boolean {
    if (!activeGoogleUid) return false;
    return readCachedString(nsKey(BASE_KEYS.SETTINGS_DIRTY)) === '1';
  },

  async syncUserSettingsToCloud(options?: {
    immediate?: boolean;
  }): Promise<{ synced: boolean; reason?: 'not_logged_in' | 'error'; error?: string }> {
    if (!activeGoogleUid) {
      return { synced: false, reason: 'not_logged_in', error: 'Belum masuk akun Google.' };
    }
    const immediate = options?.immediate !== false;
    const defAcc = this.getDefaultQrisAccount();
    const qrisForCloud = this.getQrisCatalogForCloudSync();
    const now = Math.max(
      Date.now(),
      Number(readCachedString(nsKey(BASE_KEYS.SETTINGS_UPDATED_AT)) || '0')
    );

    const payload = {
      defaultQrisPayload: defAcc ? defAcc.payload : null,
      defaultQrisMerchantName: defAcc ? defAcc.merchantName : null,
      defaultQrisId: defAcc ? defAcc.id : null,
      qrisAccounts: qrisForCloud,
      bankAccounts: this.getBankAccounts(),
      eWallets: this.getEWallets(),
      bankPaymentInfo: this.getBankPaymentInfo(),
      recentMembers: this.getRecentMembers(),
      savedPersons: this.getSavedPersons(),
      savedCircles: this.getSavedCircles(),
      updatedAt: now,
    };

    try {
      const fb = await getFirebaseService();
      const liveUser = fb.getCurrentUser();
      if (!liveUser || liveUser.uid !== activeGoogleUid) {
        writeCachedString(nsKey(BASE_KEYS.SETTINGS_DIRTY), '1');
        return { synced: false, reason: 'not_logged_in', error: 'Sesi Google belum aktif.' };
      }

      await fb.saveUserSettings(payload, immediate, { throwOnError: immediate });
      if (immediate) {
        removeCachedKey(nsKey(BASE_KEYS.SETTINGS_DIRTY));
        writeCachedString(nsKey(BASE_KEYS.SETTINGS_UPDATED_AT), String(now));
      }
      return { synced: true };
    } catch (err: any) {
      writeCachedString(nsKey(BASE_KEYS.SETTINGS_DIRTY), '1');
      return {
        synced: false,
        reason: 'error',
        error: err?.message || 'Gagal menyinkronkan pengaturan ke Google Cloud.',
      };
    }
  },

  async pushPendingSettingsToCloud(): Promise<void> {
    if (!activeGoogleUid || !this.hasPendingSettingsSync()) return;
    await this.syncUserSettingsToCloud({ immediate: true });
  },

  applyCloudSettingsSnapshot(
    cloudSettings: any,
    metadata?: { fromCache?: boolean; hasPendingWrites?: boolean }
  ): { changed: boolean; needsPushMerged: boolean } {
    if (!activeGoogleUid || !cloudSettings || typeof cloudSettings !== 'object') {
      return { changed: false, needsPushMerged: false };
    }

    let changed = false;
    let needsPushMerged = false;
    const isDirty = this.hasPendingSettingsSync();
    const localSettingsUpdatedAt = Number(
      readCachedString(nsKey(BASE_KEYS.SETTINGS_UPDATED_AT)) || '0'
    );
    const cloudUpdatedAt =
      typeof cloudSettings.updatedAt === 'number' && Number.isFinite(cloudSettings.updatedAt)
        ? cloudSettings.updatedAt
        : 0;
    const preferCloud = !isDirty && cloudUpdatedAt >= localSettingsUpdatedAt;

    // 1. Merge QRIS catalog deterministically per ID (preserving active/inactive & tombstones)
    const qrisKey = nsKey(BASE_KEYS.QRIS_ACCOUNTS);
    const localHasQrisKey = localStorage.getItem(qrisKey) !== null;
    const localRawQris = this.getRawQrisAccountsForIdentity(activeGoogleUid);
    const cloudHasQrisField = Array.isArray(cloudSettings.qrisAccounts);
    let cloudRawQris: SavedQrisAccount[] = cloudHasQrisField
      ? cloudSettings.qrisAccounts
          .map((item: any) => normalizeQrisCatalogEntry(item))
          .filter((item: SavedQrisAccount | null): item is SavedQrisAccount => Boolean(item))
      : [];

    if (
      cloudRawQris.length === 0 &&
      typeof cloudSettings.defaultQrisPayload === 'string' &&
      cloudSettings.defaultQrisPayload.trim() &&
      localRawQris.length === 0
    ) {
      const legacyTs = cloudUpdatedAt || Date.now();
      cloudRawQris = [
        {
          id:
            typeof cloudSettings.defaultQrisId === 'string' && cloudSettings.defaultQrisId.trim()
              ? cloudSettings.defaultQrisId.trim()
              : `qris_legacy_${activeGoogleUid}`,
          name: cloudSettings.defaultQrisMerchantName || 'QRIS Utama',
          payload: cloudSettings.defaultQrisPayload.trim(),
          merchantName: cloudSettings.defaultQrisMerchantName || 'Merchant',
          isDefault: true,
          isActive: true,
          createdAt: legacyTs,
          updatedAt: legacyTs,
          revision: 1,
        },
      ];
    }

    if (cloudHasQrisField || cloudRawQris.length > 0 || localHasQrisKey) {
      const mergedQris = compactQrisCatalogForCloudSync(
        mergeQrisCatalogEntries(localRawQris, cloudRawQris),
        15
      );
      const localSig = JSON.stringify(localRawQris);
      const mergedSig = JSON.stringify(mergedQris);
      const cloudSig = JSON.stringify(compactQrisCatalogForCloudSync(cloudRawQris, 15));

      if (mergedSig !== localSig || (!localHasQrisKey && cloudHasQrisField)) {
        writeCachedJson(qrisKey, mergedQris);
        const activeList = mergedQris.filter((q) => !q.isDeleted && q.isActive !== false);
        const defAcc = activeList.find((a) => a.isDefault) || activeList[0] || null;
        if (defAcc) {
          writeCachedString(nsKey(BASE_KEYS.DEFAULT_QRIS), defAcc.payload);
          writeCachedString(nsKey(BASE_KEYS.DEFAULT_QRIS_MERCHANT), defAcc.merchantName);
          writeCachedString(nsKey(BASE_KEYS.DEFAULT_QRIS_ID), defAcc.id);
        } else {
          removeCachedKey(nsKey(BASE_KEYS.DEFAULT_QRIS));
          removeCachedKey(nsKey(BASE_KEYS.DEFAULT_QRIS_MERCHANT));
          removeCachedKey(nsKey(BASE_KEYS.DEFAULT_QRIS_ID));
        }
        changed = true;
      }

      if (!metadata?.fromCache && !metadata?.hasPendingWrites && mergedSig !== cloudSig && mergedQris.length > 0) {
        needsPushMerged = true;
      }
    }

    const deletedAccounts = new Set(readCachedJson<string[]>(nsKey(BASE_KEYS.DELETED_ACCOUNTS), []));
    const notDeleted = (x: { id?: string }) => !x?.id || !deletedAccounts.has(x.id);

    // 2. Merge Bank Accounts, E-Wallets, Saved Persons, and Saved Circles safely (no silent empty-only lock)
    if (Array.isArray(cloudSettings.bankAccounts)) {
      const localBanks = this.getBankAccounts();
      const nextBanks =
        preferCloud && !isDirty
          ? cloudSettings.bankAccounts.filter(notDeleted)
          : mergeEntityListById(localBanks, cloudSettings.bankAccounts.filter(notDeleted), preferCloud);
      if (JSON.stringify(nextBanks) !== JSON.stringify(localBanks)) {
        writeCachedJson(nsKey(BASE_KEYS.BANK_ACCOUNTS), nextBanks);
        changed = true;
      }
    }

    if (Array.isArray(cloudSettings.eWallets)) {
      const localWallets = this.getEWallets();
      const nextWallets =
        preferCloud && !isDirty
          ? cloudSettings.eWallets.filter(notDeleted)
          : mergeEntityListById(localWallets, cloudSettings.eWallets.filter(notDeleted), preferCloud);
      if (JSON.stringify(nextWallets) !== JSON.stringify(localWallets)) {
        writeCachedJson(nsKey(BASE_KEYS.E_WALLETS), nextWallets);
        changed = true;
      }
    }

    if (Array.isArray(cloudSettings.savedCircles)) {
      const localCircles = this.getSavedCircles();
      const nextCircles =
        preferCloud && !isDirty
          ? cloudSettings.savedCircles
          : mergeEntityListById(localCircles, cloudSettings.savedCircles, preferCloud);
      if (JSON.stringify(nextCircles) !== JSON.stringify(localCircles)) {
        writeCachedJson(nsKey(BASE_KEYS.SAVED_CIRCLES), nextCircles);
        changed = true;
      }
    }

    if (Array.isArray(cloudSettings.savedPersons)) {
      const localPersons = this.getSavedPersons();
      const nextPersons =
        preferCloud && !isDirty
          ? cloudSettings.savedPersons
          : mergeEntityListById(localPersons, cloudSettings.savedPersons, preferCloud);
      if (JSON.stringify(nextPersons) !== JSON.stringify(localPersons)) {
        writeCachedJson(nsKey(BASE_KEYS.SAVED_PERSONS), nextPersons);
        changed = true;
      }
    }

    if (Array.isArray(cloudSettings.recentMembers) && cloudSettings.recentMembers.length > 0) {
      const localRecent = this.getRecentMembers();
      const mergedRecent = Array.from(new Set([...localRecent, ...cloudSettings.recentMembers])).slice(0, 20);
      if (JSON.stringify(mergedRecent) !== JSON.stringify(localRecent)) {
        writeCachedJson(nsKey(BASE_KEYS.RECENT_MEMBERS), mergedRecent);
        changed = true;
      }
    }

    const formatted = this.formatPaymentSummary();
    if (formatted) {
      if (readCachedString(nsKey(BASE_KEYS.BANK_PAYMENT_INFO)) !== formatted) {
        writeCachedString(nsKey(BASE_KEYS.BANK_PAYMENT_INFO), formatted);
        changed = true;
      }
    } else if (typeof cloudSettings.bankPaymentInfo === 'string' && cloudSettings.bankPaymentInfo) {
      if (readCachedString(nsKey(BASE_KEYS.BANK_PAYMENT_INFO)) !== cloudSettings.bankPaymentInfo) {
        writeCachedString(nsKey(BASE_KEYS.BANK_PAYMENT_INFO), cloudSettings.bankPaymentInfo);
        changed = true;
      }
    }

    if (cloudUpdatedAt > localSettingsUpdatedAt) {
      writeCachedString(nsKey(BASE_KEYS.SETTINGS_UPDATED_AT), String(cloudUpdatedAt));
    }

    if (changed && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(
        new CustomEvent('nansplit:settings-updated', { detail: { uid: activeGoogleUid } })
      );
    }

    return { changed, needsPushMerged };
  },

  async syncSettingsFromCloud(): Promise<{ changed: boolean }> {
    if (!activeGoogleUid) return { changed: false };
    try {
      const fb = await getFirebaseService();
      const cloudSettings = await fb.getUserSettings(activeGoogleUid);
      if (!cloudSettings) {
        // If cloud doc doesn't exist yet and this device has local QRIS/settings, seed cloud once
        if (
          this.getQrisCatalog().length > 0 ||
          this.getBankAccounts().length > 0 ||
          this.getEWallets().length > 0
        ) {
          await this.syncUserSettingsToCloud({ immediate: true });
        }
        return { changed: false };
      }

      const res = this.applyCloudSettingsSnapshot(cloudSettings);
      if (this.hasPendingSettingsSync() || res.needsPushMerged) {
        await this.syncUserSettingsToCloud({ immediate: true });
      }
      return { changed: res.changed };
    } catch (err) {
      console.warn('Sync settings from cloud error:', err);
      return { changed: false };
    }
  },

  clearLocalUserData(): void {
    this.onUserLogout();
  },
};
