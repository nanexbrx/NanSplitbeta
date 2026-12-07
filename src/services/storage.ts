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
  options?: { allowReceiptRemoval?: boolean }
): BillSession {
  if (!existing || existing.id !== candidate.id) {
    return candidate;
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

  const preservedDiscounts =
    candidate.memberGlobalDiscounts && Object.keys(candidate.memberGlobalDiscounts).length > 0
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
    repairedReceipts !== candidateReceipts;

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
    createdAt: Math.min(
      candidate.createdAt || existing.createdAt || Date.now(),
      existing.createdAt || candidate.createdAt || Date.now()
    ),
    updatedAt: Math.max(candidate.updatedAt || 0, existing.updatedAt || 0),
    ...(repaired && candidate.syncState === 'synced' ? { syncState: 'pending_sync' as const } : {}),
  };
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
    if (existing.syncState === 'pending_sync' && localUpdated > cloudUpdated) {
      sessionMap.set(cloud.id, guardSessionAntiRegression(existing, cloud));
    } else if (cloudUpdated >= localUpdated) {
      sessionMap.set(
        cloud.id,
        guardSessionAntiRegression({ ...cloud, syncState: 'synced' }, existing)
      );
    } else {
      sessionMap.set(cloud.id, guardSessionAntiRegression(existing, cloud));
    }
  }
  return Array.from(sessionMap.values()).sort(
    (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
  );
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
    const parsed = JSON.parse(data);
    if (!Array.isArray(parsed)) return [];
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
  options?: { allowReceiptRemovalSessionId?: string; deletedSessionId?: string }
): void {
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
      options?.deletedSessionId ? new Set([options.deletedSessionId]) : undefined
    );
  } catch (e) {
    console.error('Failed to persist sessions locally:', e);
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
    const cloudSessions = filterOutDemos(await fb.getSessions(user.uid));
    const userLocalSessions = readSessionsForIdentity(user.uid);

    const cloudIds = new Set(cloudSessions.map((s) => s.id));
    const claimableGuestSessions: BillSession[] = [];

    for (const gs of guestSessions) {
      // Do not overwrite an existing cloud session with stale guest data
      if (!cloudIds.has(gs.id)) {
        claimableGuestSessions.push({
          ...gs,
          userId: user.uid,
          userEmail: user.email || gs.userEmail,
          syncState: 'pending_sync',
        });
      }
    }

    if (claimableGuestSessions.length > 0) {
      await fb.saveSessionsBatch(claimableGuestSessions);
      claimableGuestSessions.forEach((s) => {
        s.syncState = 'synced';
      });
    }

    // Clear migrated guest session bucket so another Google user on same browser cannot re-claim them
    const remainingGuest = readSessionsForIdentity(null).filter(
      (s) => !guestSessions.some((m) => m.id === s.id)
    );
    writeSessionsForIdentity(remainingGuest, null);
    localStorage.removeItem(nsKey(BASE_KEYS.ACTIVE_SESSION, null));

    const mergedMap = new Map<string, BillSession>();
    for (const s of userLocalSessions) {
      mergedMap.set(s.id, s);
    }
    for (const s of claimableGuestSessions) {
      mergedMap.set(s.id, s);
    }
    for (const s of cloudSessions) {
      const existing = mergedMap.get(s.id);
      if (!existing || (s.updatedAt || 0) >= (existing.updatedAt || 0)) {
        mergedMap.set(s.id, { ...s, syncState: 'synced' });
      }
    }

    const merged = Array.from(mergedMap.values()).sort(
      (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
    );
    writeSessionsForIdentity(merged, user.uid);
    await this.syncSettingsFromCloud();
    return merged;
  },

  // Get all saved sessions for active identity
  getSessions(): BillSession[] {
    return readSessionsForIdentity(activeGoogleUid);
  },

  saveSessions(
    sessions: BillSession[],
    options?: { allowReceiptRemovalSessionId?: string; deletedSessionId?: string }
  ): void {
    writeSessionsForIdentity(sessions, activeGoogleUid, options);
  },

  mergeCloudSnapshot(cloudSessions: BillSession[]): BillSession[] {
    const cleanedCloud = filterOutDemos(cloudSessions);
    const localSessions = this.getSessions();
    const merged = mergeCloudAndLocalSessions(localSessions, cleanedCloud);
    const isUnchanged =
      merged.length === localSessions.length &&
      merged.every((m, idx) => {
        const l = localSessions[idx];
        return (
          l &&
          l.id === m.id &&
          (l.updatedAt || 0) === (m.updatedAt || 0) &&
          l.syncState === m.syncState &&
          (l.receipts?.length || 0) === (m.receipts?.length || 0) &&
          (l.members?.length || 0) === (m.members?.length || 0) &&
          l.paymentHub?.shareToken === m.paymentHub?.shareToken &&
          Boolean(l.paymentHub?.isClosed) === Boolean(m.paymentHub?.isClosed) &&
          JSON.stringify(l.paymentStatuses || {}) === JSON.stringify(m.paymentStatuses || {})
        );
      });
    if (!isUnchanged) {
      this.saveSessions(merged);
    }
    return merged;
  },

  async pushPendingSessionsToCloud(): Promise<void> {
    if (!activeGoogleUid) return;
    const localSessions = this.getSessions();
    const pendingLocal = localSessions.filter(
      (s) => s.syncState === 'pending_sync' && (!s.userId || s.userId === activeGoogleUid)
    );
    if (pendingLocal.length === 0) return;
    try {
      const fb = await getFirebaseService();
      await fb.saveSessionsBatch(pendingLocal);
    } catch (err) {
      console.warn('Background pending session push notice:', err);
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

  // Save or update a single session (local + Firebase Cloud Firestore if authenticated)
  saveSession(
    session: BillSession,
    options?: {
      skipCloudSync?: boolean;
      syncState?: BillSession['syncState'];
      allowReceiptRemoval?: boolean;
    }
  ): void {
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
          : Math.max(Date.now(), guarded.updatedAt || 0),
      syncState:
        options?.syncState ?? (activeGoogleUid ? 'pending_sync' : 'local_only'),
    };

    if (index !== -1) {
      sessions[index] = updated;
    } else {
      sessions.unshift(updated);
    }
    this.saveSessions(
      sessions,
      options?.allowReceiptRemoval ? { allowReceiptRemovalSessionId: updated.id } : undefined
    );
    this.setActiveSession(updated);

    if (activeGoogleUid && !options?.skipCloudSync) {
      getFirebaseService()
        .then((fb) => fb.saveSession(updated))
        .catch((err) => {
          console.warn('Firebase background save notice:', err);
        });
    }
  },

  // Update a specific member's payment status locally after verified backend change
  updateSessionPaymentStatusesLocally(
    sessionId: string,
    memberId: string,
    status: PaymentStatus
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
      updatedAt: Date.now(),
      syncState: 'synced',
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
        (s) => s.syncState === 'pending_sync' && (!s.userId || s.userId === activeGoogleUid)
      );
      if (pendingLocal.length > 0) {
        const cloudById = new Map(cleanedCloud.map((c) => [c.id, c]));
        const toPush = pendingLocal.filter((l) => {
          const c = cloudById.get(l.id);
          return !c || (l.updatedAt || 0) > (c.updatedAt || 0) ||
            (isSessionMeaningfullyPopulated(l) && !isSessionMeaningfullyPopulated(c));
        });
        if (toPush.length > 0) {
          await fb.saveSessionsBatch(toPush);
        }
      }

      const merged = mergeCloudAndLocalSessions(localSessions, cleanedCloud);
      this.saveSessions(merged);
      return { sessions: merged };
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
      writeCachedString(nsKey(BASE_KEYS.DEFAULT_QRIS), payload);
      if (merchantName) {
        writeCachedString(nsKey(BASE_KEYS.DEFAULT_QRIS_MERCHANT), merchantName);
      }
      const accounts = this.getQrisAccounts();
      const existing = accounts.find((a) => a.payload === payload);
      if (existing) {
        this.setDefaultQrisAccount(existing.id);
      } else if (payload.trim()) {
        this.addQrisAccount({
          name: merchantName || 'QRIS Utama',
          payload: payload.trim(),
          merchantName: merchantName || 'Merchant',
          isDefault: true,
        });
      }
      this.syncUserSettingsToCloud();
    } catch (e) {
      console.error('Failed to save default QRIS:', e);
    }
  },

  getQrisAccountsForIdentity(googleUid: string | null): SavedQrisAccount[] {
    const parsed = readCachedJson<SavedQrisAccount[]>(nsKey(BASE_KEYS.QRIS_ACCOUNTS, googleUid), []);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : [];
  },

  getQrisAccounts(): SavedQrisAccount[] {
    try {
      const key = nsKey(BASE_KEYS.QRIS_ACCOUNTS);
      const parsed = readCachedJson<SavedQrisAccount[]>(key, []);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
      const legacyPayload = readCachedString(nsKey(BASE_KEYS.DEFAULT_QRIS));
      if (legacyPayload) {
        const legacyMerchant = readCachedString(nsKey(BASE_KEYS.DEFAULT_QRIS_MERCHANT)) || 'QRIS Utama';
        const migrated: SavedQrisAccount = {
          id: `qris_${Date.now()}`,
          name: legacyMerchant,
          payload: legacyPayload,
          merchantName: legacyMerchant,
          isDefault: true,
          createdAt: Date.now(),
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

  saveQrisAccounts(accounts: SavedQrisAccount[]): void {
    try {
      writeCachedJson(nsKey(BASE_KEYS.QRIS_ACCOUNTS), accounts);
      const defaultAcc = accounts.find((a) => a.isDefault) || accounts[0];
      if (defaultAcc) {
        writeCachedString(nsKey(BASE_KEYS.DEFAULT_QRIS), defaultAcc.payload);
        writeCachedString(nsKey(BASE_KEYS.DEFAULT_QRIS_MERCHANT), defaultAcc.merchantName);
        writeCachedString(nsKey(BASE_KEYS.DEFAULT_QRIS_ID), defaultAcc.id);
      } else {
        removeCachedKey(nsKey(BASE_KEYS.DEFAULT_QRIS));
        removeCachedKey(nsKey(BASE_KEYS.DEFAULT_QRIS_MERCHANT));
        removeCachedKey(nsKey(BASE_KEYS.DEFAULT_QRIS_ID));
      }
      this.syncUserSettingsToCloud();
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
  }): SavedQrisAccount {
    const accounts = this.getQrisAccounts();
    const isFirst = accounts.length === 0;
    const shouldBeDefault = data.isDefault ?? isFirst;

    const newAccount: SavedQrisAccount = {
      id: `qris_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      name: data.name.trim() || data.merchantName || 'QRIS Baru',
      payload: data.payload.trim(),
      merchantName: data.merchantName || 'Merchant',
      merchantCity: data.merchantCity,
      isDefault: shouldBeDefault,
      createdAt: Date.now(),
    };

    const updatedList = shouldBeDefault
      ? [newAccount, ...accounts.map((a) => ({ ...a, isDefault: false }))]
      : [...accounts, newAccount];

    this.saveQrisAccounts(updatedList);
    return newAccount;
  },

  updateQrisAccount(id: string, updates: Partial<SavedQrisAccount>): void {
    const accounts = this.getQrisAccounts();
    const index = accounts.findIndex((a) => a.id === id);
    if (index === -1) return;
    const updated = accounts.map((a, idx) => {
      if (idx === index) {
        return { ...a, ...updates };
      }
      return updates.isDefault ? { ...a, isDefault: false } : a;
    });
    this.saveQrisAccounts(updated);
  },

  deleteQrisAccount(id: string): void {
    const accounts = this.getQrisAccounts();
    const deleted = accounts.find((a) => a.id === id);
    const updated = accounts.filter((a) => a.id !== id).map((a) => ({ ...a }));
    if (deleted?.isDefault && updated.length > 0) {
      updated[0].isDefault = true;
    }
    this.saveQrisAccounts(updated);
  },

  setDefaultQrisAccount(id: string): void {
    const accounts = this.getQrisAccounts();
    const updated = accounts.map((a) => ({ ...a, isDefault: a.id === id }));
    this.saveQrisAccounts(updated);
  },

  getDefaultQrisAccount(): SavedQrisAccount | null {
    const accounts = this.getQrisAccounts();
    if (accounts.length === 0) return null;
    return accounts.find((a) => a.isDefault) || accounts[0];
  },

  getBankAccountsForIdentity(googleUid: string | null): BankAccount[] {
    const parsed = readCachedJson<BankAccount[]>(nsKey(BASE_KEYS.BANK_ACCOUNTS, googleUid), []);
    return Array.isArray(parsed) ? parsed : [];
  },

  getBankAccounts(): BankAccount[] {
    return this.getBankAccountsForIdentity(activeGoogleUid);
  },

  saveBankAccounts(accounts: BankAccount[]): void {
    try {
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
      activeQrisAccounts = allQris.filter((q) => selectedQrisSet.has(q.id));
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
        chosenSingle = allQris.find((q) => q.id === session.selectedQrisId) || null;
      }
      if (!chosenSingle && session?.merchantQrisPayload) {
        chosenSingle = allQris.find((q) => q.payload === session.merchantQrisPayload) || null;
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
        allQris.find((q) => q.id === session.selectedQrisId) ||
        null;
    }
    if (!selectedQrisAccount && activeQrisAccounts.length > 0) {
      selectedQrisAccount = activeQrisAccounts[0];
    }
    if (!selectedQrisAccount && session?.merchantQrisPayload) {
      selectedQrisAccount = allQris.find((q) => q.payload === session.merchantQrisPayload) || null;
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

  syncUserSettingsToCloud(): void {
    if (!activeGoogleUid) return;
    const payload = {
      defaultQrisPayload: this.getDefaultQris(),
      defaultQrisMerchantName: this.getDefaultQrisMerchant(),
      defaultQrisId: this.getDefaultQrisAccount()?.id,
      qrisAccounts: this.getQrisAccounts(),
      bankAccounts: this.getBankAccounts(),
      eWallets: this.getEWallets(),
      bankPaymentInfo: this.getBankPaymentInfo(),
      recentMembers: this.getRecentMembers(),
      savedPersons: this.getSavedPersons(),
      savedCircles: this.getSavedCircles(),
    };
    getFirebaseService()
      .then((fb) => fb.saveUserSettings(payload))
      .catch(() => {});
  },

  async syncSettingsFromCloud(): Promise<void> {
    if (!activeGoogleUid) return;
    try {
      const fb = await getFirebaseService();
      const cloudSettings = await fb.getUserSettings(activeGoogleUid);
      if (!cloudSettings) return;

      if (cloudSettings.savedCircles && Array.isArray(cloudSettings.savedCircles)) {
        const localCircles = this.getSavedCircles();
        if (localCircles.length === 0 && cloudSettings.savedCircles.length > 0) {
          localStorage.setItem(nsKey(BASE_KEYS.SAVED_CIRCLES), JSON.stringify(cloudSettings.savedCircles));
        }
      }

      if (cloudSettings.savedPersons && Array.isArray(cloudSettings.savedPersons)) {
        const localPersons = this.getSavedPersons();
        if (localPersons.length === 0 && cloudSettings.savedPersons.length > 0) {
          localStorage.setItem(nsKey(BASE_KEYS.SAVED_PERSONS), JSON.stringify(cloudSettings.savedPersons));
        }
      }

      if (cloudSettings.bankAccounts && Array.isArray(cloudSettings.bankAccounts)) {
        const localBanks = this.getBankAccounts();
        if (localBanks.length === 0 && cloudSettings.bankAccounts.length > 0) {
          localStorage.setItem(nsKey(BASE_KEYS.BANK_ACCOUNTS), JSON.stringify(cloudSettings.bankAccounts));
        }
      }

      if (cloudSettings.eWallets && Array.isArray(cloudSettings.eWallets)) {
        const localWallets = this.getEWallets();
        if (localWallets.length === 0 && cloudSettings.eWallets.length > 0) {
          localStorage.setItem(nsKey(BASE_KEYS.E_WALLETS), JSON.stringify(cloudSettings.eWallets));
        }
      }

      if (
        cloudSettings.qrisAccounts &&
        Array.isArray(cloudSettings.qrisAccounts) &&
        cloudSettings.qrisAccounts.length > 0
      ) {
        const localQris = this.getQrisAccounts();
        if (localQris.length === 0) {
          localStorage.setItem(nsKey(BASE_KEYS.QRIS_ACCOUNTS), JSON.stringify(cloudSettings.qrisAccounts));
          if (cloudSettings.defaultQrisId) {
            localStorage.setItem(nsKey(BASE_KEYS.DEFAULT_QRIS_ID), cloudSettings.defaultQrisId);
          }
        }
      }

      if (cloudSettings.defaultQrisPayload && !this.getDefaultQris()) {
        localStorage.setItem(nsKey(BASE_KEYS.DEFAULT_QRIS), cloudSettings.defaultQrisPayload);
      }
      if (cloudSettings.defaultQrisMerchantName && !this.getDefaultQrisMerchant()) {
        localStorage.setItem(
          nsKey(BASE_KEYS.DEFAULT_QRIS_MERCHANT),
          cloudSettings.defaultQrisMerchantName
        );
      }
      if (cloudSettings.bankPaymentInfo && !this.getBankPaymentInfo()) {
        localStorage.setItem(nsKey(BASE_KEYS.BANK_PAYMENT_INFO), cloudSettings.bankPaymentInfo);
      }
    } catch (err) {
      console.warn('Sync settings from cloud error:', err);
    }
  },

  clearLocalUserData(): void {
    this.onUserLogout();
  },
};
