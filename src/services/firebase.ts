import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getFirestore,
  initializeFirestore,
  collection,
  doc,
  setDoc,
  FieldPath,
  getDoc,
  getDocs,
  getDocsFromServer,
  deleteDoc,
  onSnapshot,
  query,
  where,
  limit,
  getDocFromServer,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import {
  getAuth,
  initializeAuth,
  inMemoryPersistence,
  signInWithPopup,
  signInAnonymously,
  GoogleAuthProvider,
  signOut,
  onAuthStateChanged,
  type Auth,
  User,
} from 'firebase/auth';
import {
  initializeAppCheck,
  ReCaptchaV3Provider,
  getToken as fetchAppCheckToken,
  type AppCheck,
} from 'firebase/app-check';
import firebaseConfig from '../../firebase-applet-config.json';
import { BillSession, BankAccount, EWalletAccount } from '../types';
import { PerfProfiler } from '../utils/perfInstrumentation';
import { MAX_MEMBERS_PER_SESSION, MAX_RECEIPTS_PER_SESSION } from '../utils/billLimits';

// Initialize Firebase App singleton (Owner / NanSplit primary IndexedDB persistence)
export const firebaseApp = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const firebaseProjectId = firebaseConfig.projectId;
export const firebaseApiKey = firebaseConfig.apiKey;
export const firebaseAppId = firebaseConfig.appId;
export const firestoreDatabaseId = firebaseConfig.firestoreDatabaseId || '(default)';

export const auth = getAuth(firebaseApp);

// Isolated in-memory Auth instance for anonymous Payment Hub visitors & Payers.
// Prevents signInAnonymously() from overwriting the owner's Google session in IndexedDB.
let visitorAuthInstance: Auth | null = null;
let visitorFirestoreInstance: Firestore | null = null;

export function getVisitorFirebaseApp() {
  return (
    getApps().find((appItem) => appItem.name === 'nansplit_visitor') ||
    initializeApp(firebaseConfig, 'nansplit_visitor')
  );
}

function getOrCreateVisitorAuth(): Auth {
  if (visitorAuthInstance) return visitorAuthInstance;
  const visitorApp = getVisitorFirebaseApp();
  try {
    visitorAuthInstance = initializeAuth(visitorApp, {
      persistence: inMemoryPersistence,
    });
  } catch {
    visitorAuthInstance = getAuth(visitorApp);
  }
  return visitorAuthInstance;
}

export function getVisitorFirestore(): Firestore {
  if (visitorFirestoreInstance) return visitorFirestoreInstance;
  const visitorApp = getVisitorFirebaseApp();
  const settings = { experimentalAutoDetectLongPolling: true };
  try {
    visitorFirestoreInstance = firebaseConfig.firestoreDatabaseId
      ? initializeFirestore(visitorApp, settings, firebaseConfig.firestoreDatabaseId)
      : initializeFirestore(visitorApp, settings);
  } catch {
    visitorFirestoreInstance = firebaseConfig.firestoreDatabaseId
      ? getFirestore(visitorApp, firebaseConfig.firestoreDatabaseId)
      : getFirestore(visitorApp);
  }
  return visitorFirestoreInstance;
}

function createFirestoreClient(): Firestore {
  const settings = { experimentalAutoDetectLongPolling: true };
  try {
    return firebaseConfig.firestoreDatabaseId
      ? initializeFirestore(firebaseApp, settings, firebaseConfig.firestoreDatabaseId)
      : initializeFirestore(firebaseApp, settings);
  } catch {
    return firebaseConfig.firestoreDatabaseId
      ? getFirestore(firebaseApp, firebaseConfig.firestoreDatabaseId)
      : getFirestore(firebaseApp);
  }
}

export const db = createFirestoreClient();

export function getPublicHubFirestore(): Firestore {
  return isGoogleOwnerUser(auth.currentUser) ? db : getVisitorFirestore();
}

const resolvedDatabaseUrl =
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_FIREBASE_DATABASE_URL) ||
  (firebaseConfig as any).databaseURL ||
  '';
export const rtdbDatabaseUrl = resolvedDatabaseUrl
  ? String(resolvedDatabaseUrl).replace(/\/+$/, '')
  : `https://${firebaseConfig.projectId}-default-rtdb.asia-southeast1.firebasedatabase.app`;

export function isGoogleOwnerUser(user: User | null | undefined): user is User {
  return Boolean(user && !user.isAnonymous);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err: any = new Error(`Operasi ${label} melewati batas waktu (${Math.round(ms / 1000)} dtk).`);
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

// Optional Firebase App Check (gradual rollout when recaptchaSiteKey is configured)
let appCheckInstance: AppCheck | null = null;
try {
  const siteKey =
    (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_FIREBASE_APP_CHECK_SITE_KEY) ||
    (firebaseConfig as any).recaptchaSiteKey ||
    '';
  if (typeof window !== 'undefined' && siteKey && String(siteKey).trim().length > 0) {
    appCheckInstance = initializeAppCheck(firebaseApp, {
      provider: new ReCaptchaV3Provider(String(siteKey).trim()),
      isTokenAutoRefreshEnabled: true,
    });
  }
} catch (err) {
  console.warn('App Check initialization skipped:', err);
}

export async function getOptionalAppCheckToken(forceRefresh = false): Promise<string | null> {
  if (!appCheckInstance) return null;
  try {
    const res = await fetchAppCheckToken(appCheckInstance, forceRefresh);
    return res?.token || null;
  } catch {
    return null;
  }
}

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({
  prompt: 'select_account',
});

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.warn('Firestore Error Context:', JSON.stringify(errInfo));
  return errInfo;
}

// Stable local client UID for unauthenticated users on this browser/device
export function getClientUserId(): string {
  try {
    const key = 'nansplit_client_uid';
    let uid = localStorage.getItem(key);
    if (!uid) {
      uid = 'user_' + Math.random().toString(36).substring(2, 11) + Date.now().toString(36);
      localStorage.setItem(key, uid);
    }
    return uid;
  } catch {
    return 'user_device_' + Date.now();
  }
}

export function getEffectiveUserId(): string {
  if (isGoogleOwnerUser(auth.currentUser)) return auth.currentUser.uid;
  return getClientUserId();
}

// Deep clean undefined values so Firestore doesn't reject them
export function sanitizeForFirestore<T>(obj: T): T {
  if (obj === null || obj === undefined) return null as any;
  if (Array.isArray(obj)) {
    return obj.map(sanitizeForFirestore) as any;
  }
  if (typeof obj === 'object') {
    const res: Record<string, any> = {};
    for (const [key, val] of Object.entries(obj)) {
      if (val !== undefined) {
        res[key] = sanitizeForFirestore(val);
      }
    }
    return res as any;
  }
  return obj;
}

function boundString(val: unknown, maxLen: number): string | undefined {
  if (typeof val !== 'string') return undefined;
  return val.length > maxLen ? val.slice(0, maxLen) : val;
}

function cleanBankAccountListForRules(raw: unknown): BankAccount[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const cleaned: BankAccount[] = [];
  for (let i = 0; i < raw.length && cleaned.length < 10; i++) {
    const b = raw[i];
    if (!b || typeof b !== 'object') continue;
    const id = boundString(String((b as any).id || `bank_${i + 1}`).trim(), 80);
    const bankName = boundString(String((b as any).bankName || '').trim(), 80);
    const accountNumber = boundString(String((b as any).accountNumber || '').trim(), 80);
    const accountHolder = boundString(String((b as any).accountHolder || '').trim(), 120);
    if (!id || !bankName || !accountNumber || !accountHolder) continue;
    const entry: BankAccount = { id, bankName, accountNumber, accountHolder };
    if (typeof (b as any).isDefault === 'boolean') {
      entry.isDefault = (b as any).isDefault;
    }
    cleaned.push(entry);
  }
  return cleaned;
}

function cleanEWalletListForRules(raw: unknown): EWalletAccount[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const cleaned: EWalletAccount[] = [];
  for (let i = 0; i < raw.length && cleaned.length < 10; i++) {
    const w = raw[i];
    if (!w || typeof w !== 'object') continue;
    const id = boundString(String((w as any).id || `wallet_${i + 1}`).trim(), 80);
    const walletType = boundString(String((w as any).walletType || '').trim(), 80);
    const accountNumber = boundString(String((w as any).accountNumber || '').trim(), 80);
    const accountHolder = boundString(String((w as any).accountHolder || '').trim(), 120);
    if (!id || !walletType || !accountNumber || !accountHolder) continue;
    const entry: EWalletAccount = { id, walletType, accountNumber, accountHolder };
    if (typeof (w as any).isDefault === 'boolean') {
      entry.isDefault = (w as any).isDefault;
    }
    cleaned.push(entry);
  }
  return cleaned;
}

// Guarantee no Base64 data URIs, client-only transient fields, or rule-violating lengths/caps are written into Firestore
export function sanitizeSessionForFirestore(session: BillSession, ownerUid: string): Record<string, any> {
  const { syncState: _ignoredSyncState, ...rest } = session;
  const cleanReceipts = (Array.isArray(rest.receipts) ? rest.receipts : []).slice(0, MAX_RECEIPTS_PER_SESSION).map((rec) => {
    const isBase64 = typeof rec.imageUrl === 'string' && rec.imageUrl.startsWith('data:');
    const { imageUrl, ...recRest } = rec;
    return {
      ...recRest,
      ...(imageUrl && !isBase64 ? { imageUrl } : {}),
      ...(rec.hasReceiptImage || isBase64 ? { hasReceiptImage: true } : {}),
    };
  });

  const safeMemberGlobalDiscounts: Record<string, number> = {};
  if (rest.memberGlobalDiscounts && typeof rest.memberGlobalDiscounts === 'object') {
    for (const [mId, val] of Object.entries(rest.memberGlobalDiscounts)) {
      if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
        safeMemberGlobalDiscounts[mId] = val;
      }
    }
  }

  const safeGlobalDiscount =
    typeof rest.globalDiscount === 'number' &&
    Number.isFinite(rest.globalDiscount) &&
    rest.globalDiscount >= 0
      ? rest.globalDiscount
      : 0;

  const cleanBanks = cleanBankAccountListForRules(rest.bankAccounts);
  const cleanWallets = cleanEWalletListForRules(rest.eWallets);
  const safeNow = Date.now();
  const safeCreatedAt =
    typeof rest.createdAt === 'number' && Number.isFinite(rest.createdAt) && rest.createdAt > 0
      ? rest.createdAt
      : safeNow;
  const safeUpdatedAt =
    typeof rest.updatedAt === 'number' && Number.isFinite(rest.updatedAt) && rest.updatedAt > 0
      ? rest.updatedAt
      : safeNow;

  const payload: Record<string, any> = {
    id: boundString(String(rest.id || '').trim(), 100) || `sess_${safeNow}`,
    name: boundString(String(rest.name || ''), 200) || '',
    members: (Array.isArray(rest.members) ? rest.members : []).slice(0, MAX_MEMBERS_PER_SESSION),
    receipts: cleanReceipts,
    memberGlobalDiscounts: safeMemberGlobalDiscounts,
    globalDiscount: safeGlobalDiscount,
    userId: boundString(ownerUid, 128) || ownerUid,
    createdAt: safeCreatedAt,
    updatedAt: safeUpdatedAt,
  };

  if (rest.location !== undefined) payload.location = boundString(rest.location, 200) ?? null;
  if (rest.date !== undefined) payload.date = boundString(rest.date, 40) ?? null;
  if (rest.currency !== undefined) payload.currency = boundString(rest.currency, 12) ?? null;
  if (rest.payerMemberId !== undefined) payload.payerMemberId = boundString(rest.payerMemberId, 80) ?? null;
  if (rest.merchantQrisPayload !== undefined) {
    payload.merchantQrisPayload = boundString(rest.merchantQrisPayload, 1024) ?? null;
  }
  if (rest.merchantQrisInfo !== undefined) payload.merchantQrisInfo = rest.merchantQrisInfo;
  if (rest.merchantQrisName !== undefined) {
    payload.merchantQrisName = boundString(rest.merchantQrisName, 120) ?? null;
  }
  if (rest.selectedQrisId !== undefined) payload.selectedQrisId = boundString(rest.selectedQrisId, 80) ?? null;
  if (Array.isArray(rest.selectedQrisIds)) payload.selectedQrisIds = rest.selectedQrisIds.slice(0, 15);
  if (typeof rest.includeQris === 'boolean') payload.includeQris = rest.includeQris;
  if (rest.paymentStatuses !== undefined) payload.paymentStatuses = rest.paymentStatuses;
  if (rest.bankPaymentInfo !== undefined) {
    payload.bankPaymentInfo = boundString(rest.bankPaymentInfo, 1000) ?? null;
  }
  if (cleanBanks !== undefined) payload.bankAccounts = cleanBanks;
  if (cleanWallets !== undefined) payload.eWallets = cleanWallets;
  if (Array.isArray(rest.selectedBankAccountIds)) {
    payload.selectedBankAccountIds = rest.selectedBankAccountIds.slice(0, 10);
  }
  if (Array.isArray(rest.selectedEWalletIds)) {
    payload.selectedEWalletIds = rest.selectedEWalletIds.slice(0, 10);
  }
  if (rest.paymentHub !== undefined) payload.paymentHub = rest.paymentHub;
  if (rest.userEmail !== undefined) payload.userEmail = boundString(rest.userEmail, 200) ?? null;

  return sanitizeForFirestore(payload);
}

const SESSIONS_COLLECTION = 'sessions';

// Replaces every field it sends, so an entry removed from a map (such as one person's discount) is
// removed in the cloud too. Hub fields are sent one by one: the hub service also writes them.
function sessionWriteFields(clean: Record<string, any>): Array<string | FieldPath> {
  return Object.keys(clean).flatMap((key): Array<string | FieldPath> => {
    const hubKeys = key === 'paymentHub' && clean.paymentHub ? Object.keys(clean.paymentHub) : [];
    return hubKeys.length > 0 ? hubKeys.map((k) => new FieldPath('paymentHub', k)) : [key];
  });
}

export function writeSessionDoc(session: BillSession, ownerUid: string): Promise<void> {
  const clean = sanitizeSessionForFirestore(session, ownerUid);
  return setDoc(doc(db, SESSIONS_COLLECTION, session.id), clean, { mergeFields: sessionWriteFields(clean) });
}
const SETTINGS_COLLECTION = 'settings';

// Write queues & debouncers to protect Firestore write stream from exhaustion
const sessionWriteTimers = new Map<string, ReturnType<typeof setTimeout>>();
const inFlightSessionWrites = new Set<string>();
const pendingSessionUpdates = new Map<string, BillSession>();

let settingsWriteTimer: ReturnType<typeof setTimeout> | null = null;
let inFlightSettingsWrite = false;
let inFlightSettingsWritePromise: Promise<void> | null = null;
let pendingSettingsData: any = null;

const inFlightSessionWritePromises = new Map<string, Promise<void>>();

async function executeSessionWrite(sessionId: string, throwOnError = false): Promise<void> {
  const session = pendingSessionUpdates.get(sessionId);
  if (!session) return;
  pendingSessionUpdates.delete(sessionId);

  const authUser = auth.currentUser;
  if (!isGoogleOwnerUser(authUser)) {
    // Guests & anonymous visitors persist locally until Google sign-in; never attempt owner Firestore writes
    return;
  }

  // Never overwrite a session belonging to another Google account
  if (session.userId && !session.userId.startsWith('user_') && session.userId !== authUser.uid) {
    return;
  }

  inFlightSessionWrites.add(sessionId);
  const writeTask = (async () => {
    try {
      await withTimeout(
        writeSessionDoc(session, authUser.uid),
        12000,
        `simpan sesi ${sessionId}`
      );
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(
          new CustomEvent('nansplit:session-sync-result', {
            detail: { sessionId, ok: true, updatedAt: session.updatedAt },
          })
        );
      }
    } catch (error) {
      const info = handleFirestoreError(error, OperationType.WRITE, `${SESSIONS_COLLECTION}/${sessionId}`);
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(
          new CustomEvent('nansplit:session-sync-result', {
            detail: { sessionId, ok: false, error: info.error },
          })
        );
      }
      if (throwOnError) {
        throw error;
      }
    } finally {
      inFlightSessionWrites.delete(sessionId);
      inFlightSessionWritePromises.delete(sessionId);
      if (pendingSessionUpdates.has(sessionId)) {
        setTimeout(() => {
          executeSessionWrite(sessionId);
        }, 350);
      }
    }
  })();

  inFlightSessionWritePromises.set(sessionId, writeTask);
  await writeTask;
}

async function executeSettingsWrite(throwOnError = false): Promise<void> {
  if (!pendingSettingsData) return;
  const data = pendingSettingsData;
  pendingSettingsData = null;

  const authUser = auth.currentUser;
  if (!isGoogleOwnerUser(authUser)) {
    if (throwOnError) {
      throw new Error('Akun Google belum login untuk menyimpan pengaturan ke cloud.');
    }
    return;
  }

  inFlightSettingsWrite = true;
  const writeTask = (async () => {
    try {
      const settingsRef = doc(db, SETTINGS_COLLECTION, authUser.uid);
      await withTimeout(
        setDoc(
          settingsRef,
          sanitizeForFirestore({
            userId: authUser.uid,
            userEmail: authUser.email || undefined,
            userDisplayName: authUser.displayName || undefined,
            ...data,
            updatedAt: data?.updatedAt || Date.now(),
          }),
          { merge: true }
        ),
        12000,
        'simpan pengaturan pembayaran & QRIS'
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `${SETTINGS_COLLECTION}/${authUser.uid}`);
      if (throwOnError) {
        throw error;
      }
    } finally {
      inFlightSettingsWrite = false;
      if (inFlightSettingsWritePromise === writeTask) {
        inFlightSettingsWritePromise = null;
      }
      if (pendingSettingsData) {
        setTimeout(() => {
          executeSettingsWrite();
        }, 350);
      }
    }
  })();
  inFlightSettingsWritePromise = writeTask;
  await writeTask;
}

export const FirebaseService = {
  // Google Authentication
  async loginWithGoogle(): Promise<User> {
    const result = await signInWithPopup(auth, googleProvider);
    return result.user;
  },

  async logout(): Promise<void> {
    // Cancel pending debounced writes before signing out so they don't run for wrong identity
    for (const timer of sessionWriteTimers.values()) {
      clearTimeout(timer);
    }
    sessionWriteTimers.clear();
    pendingSessionUpdates.clear();
    if (settingsWriteTimer) {
      clearTimeout(settingsWriteTimer);
      settingsWriteTimer = null;
    }
    pendingSettingsData = null;
    await signOut(auth);
  },

  getCurrentUser(): User | null {
    return isGoogleOwnerUser(auth.currentUser) ? auth.currentUser : null;
  },

  getPublicHubAuthUser(): User | null {
    const primaryUser: User | null = auth.currentUser;
    if (isGoogleOwnerUser(primaryUser)) {
      return primaryUser;
    }
    if (visitorAuthInstance?.currentUser) {
      return visitorAuthInstance.currentUser;
    }
    const fallbackPrimary: User | null = auth.currentUser;
    if (fallbackPrimary?.isAnonymous) {
      return fallbackPrimary;
    }
    return null;
  },

  async ensureAnonymousVisitorAuth(): Promise<User> {
    if (isGoogleOwnerUser(auth.currentUser)) {
      return auth.currentUser;
    }
    const vAuth = getOrCreateVisitorAuth();
    if (vAuth.currentUser) {
      return vAuth.currentUser;
    }
    const result = await withTimeout(
      signInAnonymously(vAuth),
      12000,
      'membuat sesi pengunjung sementara'
    );
    return result.user;
  },

  async getIdToken(forceRefresh = false): Promise<string | null> {
    if (!isGoogleOwnerUser(auth.currentUser)) return null;
    return withTimeout(
      auth.currentUser.getIdToken(forceRefresh),
      10000,
      'verifikasi token sesi Google'
    );
  },

  async getAuthIdToken(forceRefresh = false): Promise<string | null> {
    const user = this.getPublicHubAuthUser() || (await this.ensureAnonymousVisitorAuth());
    if (!user) return null;
    return withTimeout(
      user.getIdToken(forceRefresh),
      10000,
      'verifikasi token sesi Firebase'
    );
  },

  async refreshSessionTokenSilently(): Promise<void> {
    const publicUser = this.getPublicHubAuthUser();
    if (!publicUser) return;
    try {
      await withTimeout(publicUser.getIdToken(true), 6000, 'memperbarui token sesi');
    } catch (err: any) {
      const code = String(err?.code || '').toLowerCase();
      if (
        publicUser.isAnonymous &&
        (code === 'auth/user-token-expired' ||
          code === 'auth/invalid-user-token' ||
          code === 'auth/user-disabled')
      ) {
        if (visitorAuthInstance && visitorAuthInstance.currentUser === publicUser) {
          await signOut(visitorAuthInstance).catch(() => {});
        }
      }
    }
  },

  subscribeAuth(callback: (user: User | null) => void): () => void {
    PerfProfiler.adjustListener('authListeners', 1);
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      callback(isGoogleOwnerUser(fbUser) ? fbUser : null);
    });
    return () => {
      PerfProfiler.adjustListener('authListeners', -1);
      unsub();
    };
  },

  subscribePublicHubAuth(callback: (user: User | null) => void): () => void {
    const vAuth = getOrCreateVisitorAuth();
    const emitCurrent = () => {
      callback(this.getPublicHubAuthUser());
    };
    emitCurrent();
    const unsubPrimary = onAuthStateChanged(auth, emitCurrent);
    const unsubVisitor = onAuthStateChanged(vAuth, emitCurrent);
    return () => {
      unsubPrimary();
      unsubVisitor();
    };
  },

  // Test Firestore connection
  async testConnection(): Promise<boolean> {
    try {
      await getDocFromServer(doc(db, 'test', 'connection'));
      return true;
    } catch (error) {
      if (error instanceof Error && error.message.includes('the client is offline')) {
        console.warn('Firestore connection: operating in offline mode.');
      }
      return false;
    }
  },

  // Save session directly to Google Cloud Firestore with coalesced write debouncing
  async saveSession(
    session: BillSession,
    immediate = false,
    options?: { throwOnError?: boolean }
  ): Promise<void> {
    if (!session || !session.id || !isGoogleOwnerUser(auth.currentUser)) return;
    pendingSessionUpdates.set(session.id, session);

    const existingTimer = sessionWriteTimers.get(session.id);
    if (existingTimer) {
      clearTimeout(existingTimer);
      sessionWriteTimers.delete(session.id);
    }

    if (immediate) {
      const existingInFlight = inFlightSessionWritePromises.get(session.id);
      if (existingInFlight) {
        await existingInFlight.catch(() => {});
      }
      if (pendingSessionUpdates.has(session.id)) {
        await executeSessionWrite(session.id, Boolean(options?.throwOnError));
      }
      return;
    }

    const timer = setTimeout(() => {
      sessionWriteTimers.delete(session.id);
      if (!inFlightSessionWrites.has(session.id)) {
        executeSessionWrite(session.id);
      }
    }, 450);

    sessionWriteTimers.set(session.id, timer);
  },

  // Batch save multiple sessions with atomic writeBatch and per-session fallback so 1 bad legacy doc never blocks all others
  async saveSessionsBatch(
    sessions: BillSession[]
  ): Promise<{ succeededIds: string[]; failedIds: string[]; errors: Record<string, string> }> {
    const result: { succeededIds: string[]; failedIds: string[]; errors: Record<string, string> } = {
      succeededIds: [],
      failedIds: [],
      errors: {},
    };
    const authUser = auth.currentUser;
    if (!sessions || sessions.length === 0 || !isGoogleOwnerUser(authUser)) return result;

    const eligible = sessions
      .slice(0, 100)
      .filter(
        (sess) =>
          Boolean(sess?.id) &&
          (!sess.userId || sess.userId.startsWith('user_') || sess.userId === authUser.uid)
      );
    if (eligible.length === 0) return result;

    try {
      const batch = writeBatch(db);
      for (const sess of eligible) {
        const sessionRef = doc(db, SESSIONS_COLLECTION, sess.id);
        const cleanSession = sanitizeSessionForFirestore(sess, authUser.uid);
        batch.set(sessionRef, cleanSession, { mergeFields: sessionWriteFields(cleanSession) });
      }
      await withTimeout(batch.commit(), 12000, 'simpan batch sesi');
      result.succeededIds = eligible.map((s) => s.id);
      return result;
    } catch (batchErr) {
      handleFirestoreError(batchErr, OperationType.WRITE, SESSIONS_COLLECTION);
      // Fallback: attempt per-session writes so valid sessions still sync across devices
      for (const sess of eligible) {
        try {
          await withTimeout(writeSessionDoc(sess, authUser.uid), 10000, `simpan sesi ${sess.id}`);
          result.succeededIds.push(sess.id);
        } catch (err) {
          const info = handleFirestoreError(err, OperationType.WRITE, `${SESSIONS_COLLECTION}/${sess.id}`);
          result.failedIds.push(sess.id);
          result.errors[sess.id] = info.error;
        }
      }
      return result;
    }
  },

  cancelPendingSessionWrites(sessionId: string): void {
    const timer = sessionWriteTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      sessionWriteTimers.delete(sessionId);
    }
    pendingSessionUpdates.delete(sessionId);
  },

  async awaitInFlightSessionWrite(sessionId: string, maxWaitMs = 3000): Promise<void> {
    const inFlight = inFlightSessionWritePromises.get(sessionId);
    if (!inFlight) return;
    await Promise.race([
      inFlight.catch(() => {}),
      new Promise<void>((resolve) => setTimeout(resolve, maxWaitMs)),
    ]);
  },

  // Delete session from Firestore
  async deleteSession(sessionId: string): Promise<void> {
    if (!isGoogleOwnerUser(auth.currentUser)) return;
    try {
      this.cancelPendingSessionWrites(sessionId);
      const sessionRef = doc(db, SESSIONS_COLLECTION, sessionId);
      await deleteDoc(sessionRef);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `${SESSIONS_COLLECTION}/${sessionId}`);
    }
  },

  // Fetch sessions for the authenticated user from Firestore (server-preferred so stale empty cache never hides cloud bills)
  async getSessionsWithResult(
    filterUserId?: string
  ): Promise<{ sessions: BillSession[]; error?: string; fromCache?: boolean }> {
    const activeUserId =
      filterUserId || (isGoogleOwnerUser(auth.currentUser) ? auth.currentUser.uid : undefined);
    if (!activeUserId) return { sessions: [] };
    const t0 = performance.now();
    PerfProfiler.incrementCounter('firestore_get_sessions');
    try {
      const q = query(
        collection(db, SESSIONS_COLLECTION),
        where('userId', '==', activeUserId),
        limit(100)
      );
      let snapshot;
      let fromCache = false;
      try {
        snapshot = await withTimeout(getDocsFromServer(q), 10000, 'memuat sesi tagihan dari server');
      } catch (serverErr) {
        const msg = serverErr instanceof Error ? serverErr.message : String(serverErr);
        const isOfflineish =
          /offline|unavailable|network|deadline-exceeded|batas waktu/i.test(msg);
        if (!isOfflineish) {
          throw serverErr;
        }
        snapshot = await withTimeout(getDocs(q), 8000, 'memuat sesi tagihan');
        fromCache = snapshot.metadata?.fromCache ?? false;
      }
      const sessions: BillSession[] = [];
      snapshot.forEach((d) => {
        if (d.metadata.hasPendingWrites) return;
        const data = d.data() as BillSession;
        sessions.push({ ...data, syncState: 'synced' });
      });
      sessions.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      PerfProfiler.recordTiming('firestore_get_sessions', performance.now() - t0, {
        count: sessions.length,
        fromCache,
      });
      return { sessions, fromCache };
    } catch (error) {
      PerfProfiler.recordTiming('firestore_get_sessions_err', performance.now() - t0);
      const info = handleFirestoreError(error, OperationType.LIST, SESSIONS_COLLECTION);
      return { sessions: [], error: info.error };
    }
  },

  // Fetch recent sessions for the authenticated user from Firestore
  async getSessions(filterUserId?: string): Promise<BillSession[]> {
    const res = await this.getSessionsWithResult(filterUserId);
    return res.sessions;
  },

  // Real-time listener for authenticated user's sessions. Bills with a write the server has not
  // confirmed are left out: reporting them as cloud data would mark an unsent edit as synced.
  subscribeSessions(
    callback: (
      sessions: BillSession[],
      metadata?: { fromCache: boolean; hasPendingWrites: boolean; allCloudIds?: string[] }
    ) => void,
    filterUserId?: string,
    onError?: (errorMessage: string) => void
  ): () => void {
    const targetUser =
      filterUserId || (isGoogleOwnerUser(auth.currentUser) ? auth.currentUser.uid : undefined);
    if (!targetUser) {
      return () => {};
    }
    try {
      const q = query(
        collection(db, SESSIONS_COLLECTION),
        where('userId', '==', targetUser),
        limit(100)
      );
      PerfProfiler.adjustListener('firestoreSnapshots', 1);
      const unsub = onSnapshot(
        q,
        { includeMetadataChanges: true },
        (snapshot) => {
          PerfProfiler.incrementCounter('firestore_snapshot_events');
          const list: BillSession[] = [];
          snapshot.forEach((d) => {
            if (d.metadata.hasPendingWrites) return;
            const data = d.data() as BillSession;
            list.push({ ...data, syncState: 'synced' });
          });
          list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
          callback(list, {
            fromCache: snapshot.metadata?.fromCache ?? false,
            hasPendingWrites: snapshot.metadata?.hasPendingWrites ?? false,
            // Every bill on the server, unless the query limit may have cut the list short
            allCloudIds: snapshot.size < 100 ? snapshot.docs.map((d) => d.id) : undefined,
          });
        },
        (err) => {
          const info = handleFirestoreError(err, OperationType.GET, SESSIONS_COLLECTION);
          onError?.(info.error);
        }
      );
      return () => {
        PerfProfiler.adjustListener('firestoreSnapshots', -1);
        unsub();
      };
    } catch (err) {
      const info = handleFirestoreError(err, OperationType.GET, SESSIONS_COLLECTION);
      onError?.(info.error);
      return () => {};
    }
  },

  // Save host settings to Firestore (debounced or immediate with error propagation)
  async saveUserSettings(
    data: {
      defaultQrisPayload?: string | null;
      defaultQrisMerchantName?: string | null;
      defaultQrisId?: string | null;
      qrisAccounts?: any[];
      bankAccounts?: BankAccount[];
      eWallets?: EWalletAccount[];
      bankPaymentInfo?: string;
      recentMembers?: string[];
      savedPersons?: any[];
      savedCircles?: any[];
      updatedAt?: number;
    },
    immediate = false,
    options?: { throwOnError?: boolean }
  ): Promise<void> {
    if (!isGoogleOwnerUser(auth.currentUser)) {
      if (options?.throwOnError) {
        throw new Error('Akun Google belum login untuk sinkronisasi cloud.');
      }
      return;
    }
    pendingSettingsData = { ...(pendingSettingsData || {}), ...data };

    if (settingsWriteTimer) {
      clearTimeout(settingsWriteTimer);
      settingsWriteTimer = null;
    }

    if (immediate) {
      if (inFlightSettingsWritePromise) {
        await inFlightSettingsWritePromise.catch(() => {});
      }
      if (pendingSettingsData) {
        await executeSettingsWrite(Boolean(options?.throwOnError));
      }
      return;
    }

    settingsWriteTimer = setTimeout(() => {
      settingsWriteTimer = null;
      if (!inFlightSettingsWrite) {
        executeSettingsWrite();
      }
    }, 500);
  },

  // Real-time listener for owner's settings/{uid} (QRIS catalog, bank, e-wallets, circles)
  subscribeUserSettings(
    userId: string,
    callback: (settings: any | null, metadata?: { fromCache: boolean; hasPendingWrites: boolean }) => void,
    onError?: (errorMessage: string) => void
  ): () => void {
    if (!userId || !isGoogleOwnerUser(auth.currentUser) || auth.currentUser.uid !== userId) {
      return () => {};
    }
    try {
      const settingsRef = doc(db, SETTINGS_COLLECTION, userId);
      PerfProfiler.adjustListener('firestoreSnapshots', 1);
      const unsub = onSnapshot(
        settingsRef,
        (snapshot) => {
          PerfProfiler.incrementCounter('firestore_snapshot_events');
          callback(snapshot.exists() ? snapshot.data() : null, {
            fromCache: snapshot.metadata?.fromCache ?? false,
            hasPendingWrites: snapshot.metadata?.hasPendingWrites ?? false,
          });
        },
        (err) => {
          const info = handleFirestoreError(err, OperationType.GET, `${SETTINGS_COLLECTION}/${userId}`);
          onError?.(info.error);
        }
      );
      return () => {
        PerfProfiler.adjustListener('firestoreSnapshots', -1);
        unsub();
      };
    } catch (err) {
      const info = handleFirestoreError(err, OperationType.GET, `${SETTINGS_COLLECTION}/${userId}`);
      onError?.(info.error);
      return () => {};
    }
  },

  // Load user settings from Firestore (fresh server-preferred read with cache fallback)
  async getUserSettings(targetUserId?: string): Promise<any | null> {
    const userId = targetUserId || (isGoogleOwnerUser(auth.currentUser) ? auth.currentUser.uid : undefined);
    if (!userId) return null;
    try {
      const settingsRef = doc(db, SETTINGS_COLLECTION, userId);
      try {
        const serverSnap = await withTimeout(getDocFromServer(settingsRef), 6500, 'sinkron pengaturan dari server');
        return serverSnap.exists() ? serverSnap.data() : null;
      } catch {
        const snapshot = await withTimeout(getDoc(settingsRef), 8000, 'muat pengaturan cloud');
        return snapshot.exists() ? snapshot.data() : null;
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `${SETTINGS_COLLECTION}/${userId}`);
      return null;
    }
  },
};
