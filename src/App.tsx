import { openHubCurtain } from './utils/hubCurtain';
import React, { useState, useEffect, useRef, useCallback, useLayoutEffect, Suspense } from 'react';
import { BillSession, Member, Receipt, CurrencyCode } from './types';
import { isHubSyncResult, keepSubscribed } from './services/sessionSync';
import { StorageService } from './services/storage';
import { Navbar } from './components/Navbar';
import { HomeScreen } from './components/HomeScreen';
import { HubSkeleton } from './components/HubSkeleton';
import { SessionSetupStep } from './components/SessionSetupStep';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { PerfProfiler } from './utils/perfInstrumentation';
import { MAX_RECEIPTS_PER_SESSION } from './utils/billLimits';
import { applyCatalogToSession, type PaymentCatalog } from './utils/paymentCatalog';
import { finalizeReceipt } from './utils/receiptDraft';
import { inspectMerchantQris } from './services/qrisEngine';
import { HistoryScreen } from './components/HistoryScreen';
import { AccountScreen } from './components/AccountScreen';
import { BottomNav } from './components/BottomNav';
import { CircleUserRound, History, House, Plus, WalletCards } from 'lucide-react';

import { preloadInOrder } from './utils/afterMotion';
import { lazyReady } from './utils/lazyReady';
import {
  detectPublicHubRoute,
  isPublicHubOnlyDeployment,
  PublicHubRouteMatch,
} from './utils/hubRoute';

// Lazy load heavy secondary steps, modals, and Payment Hub routes
const PaymentHubPage = lazyReady(() => import('./components/PaymentHubPage').then((m) => m.PaymentHubPage));
const PublicHubPortal = lazyReady(() => import('./components/PublicHubPortal').then((m) => m.PublicHubPortal));
const MembersStep = lazyReady(() => import('./components/MembersStep').then((m) => m.MembersStep));
const ReceiptScannerStep = lazyReady(() => import('./components/ReceiptScannerStep').then((m) => m.ReceiptScannerStep));
const ReceiptReviewStep = lazyReady(() => import('./components/ReceiptReviewStep').then((m) => m.ReceiptReviewStep));
const ItemAllocationStep = lazyReady(() => import('./components/ItemAllocationStep').then((m) => m.ItemAllocationStep));
const MultiReceiptOverview = lazyReady(() => import('./components/MultiReceiptOverview').then((m) => m.MultiReceiptOverview));
const ConsolidatedBillingStep = lazyReady(() => import('./components/ConsolidatedBillingStep').then((m) => m.ConsolidatedBillingStep));
const QrisSettingsModal = lazyReady(() => import('./components/QrisSettingsModal').then((m) => m.QrisSettingsModal));
const GoogleAuthModal = lazyReady(() => import('./components/GoogleAuthModal').then((m) => m.GoogleAuthModal));

/** Semua layar app diunduh saat browser senggang, supaya pindah layar tidak menunggu. */
const appScreens = [
  ReceiptScannerStep.preload,
  ConsolidatedBillingStep.preload,
  MembersStep.preload,
  QrisSettingsModal.preload,
  GoogleAuthModal.preload,
  MultiReceiptOverview.preload,
  ReceiptReviewStep.preload,
  ItemAllocationStep.preload,
];

const StepLoadingFallback: React.FC = () => (
  <div className="max-w-xl mx-auto px-4 pt-6 space-y-6" role="status">
    <span className="sr-only">Memuat...</span>
    <div className="space-y-2.5">
      <div className="skeleton h-7 w-3/5 rounded-lg" />
      <div className="skeleton h-4 w-2/5 rounded-md" />
    </div>
    <div className="skeleton h-60 rounded-3xl" />
  </div>
);

const HubLoadingFallback: React.FC = () => <HubSkeleton />;

type TabView = 'home' | 'history' | 'payments' | 'account';

type ViewMode =
  | TabView
  | 'setup'
  | 'members'
  | 'add_receipt'
  | 'review_receipt'
  | 'allocate'
  | 'multi_receipts'
  | 'consolidated_billing';

/** Urutan layar, untuk menentukan arah geser: maju ke kiri, mundur ke kanan */
const VIEW_ORDER: ViewMode[] = [
  'home',
  'history',
  'payments',
  'account',
  'add_receipt',
  'members',
  'review_receipt',
  'allocate',
  'multi_receipts',
  'consolidated_billing',
  'setup',
];

const TABS: { key: TabView; label: string; icon: typeof House }[] = [
  { key: 'home', label: 'Beranda', icon: House },
  { key: 'history', label: 'Riwayat', icon: History },
  { key: 'payments', label: 'Rekening', icon: WalletCards },
  { key: 'account', label: 'Akun', icon: CircleUserRound },
];

const STEPS: Partial<Record<ViewMode, { title: string; progress: number }>> = {
  add_receipt: { title: 'Struk', progress: 0.2 },
  members: { title: 'Teman', progress: 0.4 },
  review_receipt: { title: 'Cek struk', progress: 0.65 },
  multi_receipts: { title: 'Semua struk', progress: 0.75 },
  allocate: { title: 'Bagi pesanan', progress: 0.85 },
  consolidated_billing: { title: 'Tagihan', progress: 1 },
  setup: { title: 'Detail tagihan', progress: 1 },
};

const isSplit = (session: BillSession) =>
  session.receipts.some((r) => r.items.some((item) => (item.allocations || []).length > 0));

/** Rekening dan QRIS yang ikut tersimpan di tagihan. Tanpa pilihan khusus, semuanya ikut. */
const withPaymentMethods = (session: BillSession, defaultQrisPayload: string): BillSession => {
  const banks = StorageService.getBankAccounts();
  const wallets = StorageService.getEWallets();
  const bankIds = session.selectedBankAccountIds;
  const walletIds = session.selectedEWalletIds;
  const bankAccounts = bankIds ? banks.filter((b) => bankIds.includes(b.id)) : session.bankAccounts || banks;
  const eWallets = walletIds ? wallets.filter((w) => walletIds.includes(w.id)) : session.eWallets || wallets;
  const merchantQrisPayload = session.merchantQrisPayload ?? defaultQrisPayload;
  return {
    ...session,
    bankAccounts,
    eWallets,
    bankPaymentInfo: StorageService.formatPaymentSummary(bankAccounts, eWallets),
    merchantQrisPayload,
    includeQris: session.includeQris ?? Boolean(merchantQrisPayload || StorageService.getDefaultQris()),
  };
};

export default function App() {
  const [hubRoute, setHubRoute] = useState<PublicHubRouteMatch>(() => detectPublicHubRoute());
  const publicHubOnly = isPublicHubOnlyDeployment();

  useEffect(() => {
    const handlePopState = () => {
      setHubRoute(detectPublicHubRoute());
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  if (publicHubOnly) {
    if (hubRoute.isPublicHubRoute) {
      return (
        <AppErrorBoundary
          resetKey={`${hubRoute.shareToken}:${hubRoute.payerKey || ''}`}
          title="Gagal Memuat Payment Hub"
          description="Terjadi kendala saat menampilkan halaman Payment Hub. Silakan coba lagi atau buka tautan lain."
          onResetAction={() => {
            window.history.pushState({}, '', '/');
            setHubRoute({ isPublicHubRoute: false, shareToken: '', memberId: null, payerKey: null });
          }}
          resetActionLabel="Buka Portal"
        >
          <Suspense fallback={<HubLoadingFallback />}>
            <PaymentHubPage
              shareToken={hubRoute.shareToken}
              payerKey={hubRoute.payerKey}
              initialMemberId={hubRoute.memberId}
              onOpenPortal={() => {
                window.history.pushState({}, '', '/');
                setHubRoute({ isPublicHubRoute: false, shareToken: '', memberId: null, payerKey: null });
              }}
            />
          </Suspense>
        </AppErrorBoundary>
      );
    }

    return (
      <AppErrorBoundary
        title="Gagal Memuat Portal Payment Hub"
        description="Terjadi kesalahan sementara saat menampilkan halaman utama portal publik."
      >
        <Suspense fallback={<HubLoadingFallback />}>
          <PublicHubPortal
            onOpenToken={(token, payerKey, memberId) => {
              const params = new URLSearchParams();
              params.set('hub', token);
              if (payerKey) params.set('payer', payerKey);
              if (memberId) params.set('member', memberId);
              window.history.pushState({}, '', `/?${params.toString()}`);
              setHubRoute({
                isPublicHubRoute: true,
                shareToken: token,
                memberId: memberId || null,
                payerKey: payerKey || null,
              });
            }}
          />
        </Suspense>
      </AppErrorBoundary>
    );
  }

  if (hubRoute.isPublicHubRoute) {
    return (
      <AppErrorBoundary
        resetKey={`${hubRoute.shareToken}:${hubRoute.payerKey || ''}`}
        title="Gagal Memuat Payment Hub"
        description="Terjadi kendala saat menampilkan halaman Payment Hub. Silakan coba lagi atau kembali ke NanSplit."
        onResetAction={() => {
          window.history.pushState({}, '', '/');
          setHubRoute({ isPublicHubRoute: false, shareToken: '', memberId: null, payerKey: null });
        }}
        resetActionLabel="Buka NanSplit"
      >
        <Suspense fallback={<HubLoadingFallback />}>
          <PaymentHubPage
            shareToken={hubRoute.shareToken}
            payerKey={hubRoute.payerKey}
            initialMemberId={hubRoute.memberId}
            onExitToApp={() => {
              window.history.pushState({}, '', '/');
              setHubRoute({ isPublicHubRoute: false, shareToken: '', memberId: null, payerKey: null });
            }}
          />
        </Suspense>
      </AppErrorBoundary>
    );
  }

  return (
    <AppErrorBoundary
      title="Terjadi Gangguan di NanSplit"
      description="Aplikasi mengalami kendala tampilan sementara. Data tersimpan Anda tetap aman."
    >
      <OwnerSplitBillApp
        onPreviewPublicHub={(token, payerKey) => {
          const params = new URLSearchParams();
          params.set('hub', token);
          if (payerKey) params.set('payer', payerKey);
          window.history.pushState({}, '', `/?${params.toString()}`);
          setHubRoute({
            isPublicHubRoute: true,
            shareToken: token,
            memberId: null,
            payerKey: payerKey || null,
          });
        }}
      />
    </AppErrorBoundary>
  );
}

function OwnerSplitBillApp({
  onPreviewPublicHub,
}: {
  onPreviewPublicHub: (token: string, payerKey?: string | null) => void;
}) {
  PerfProfiler.recordRender('OwnerSplitBillApp');
  // Saved sessions and active state
  const [sessions, setSessions] = useState<BillSession[]>([]);
  const [activeSession, setActiveSession] = useState<BillSession | null>(null);
  const [currentView, setCurrentView] = useState<ViewMode>('home');
  const [cloudSyncStatus, setCloudSyncStatus] = useState<'synced' | 'syncing' | 'offline'>('synced');
  const [cloudSyncError, setCloudSyncError] = useState<string | null>(null);
  // Latest version of a bill this browser failed to store (usually because storage is full)
  const [unsavedBill, setUnsavedBill] = useState<BillSession | null>(null);
  const [authNeedsRelogin, setAuthNeedsRelogin] = useState<boolean>(false);

  // Currently editing receipt inside session
  const [activeReceiptId, setActiveReceiptId] = useState<string | null>(null);
  // Struk yang hasil bacanya sudah pasti cocok, jadi layar "Cek struk" dilewati
  const [trustedReceiptId, setTrustedReceiptId] = useState<string | null>(null);
  // Layar asal, supaya tombol kembali selalu ke tempat sebelumnya
  const [reviewBack, setReviewBack] = useState<ViewMode>('members');
  const [allocateBack, setAllocateBack] = useState<ViewMode>('members');

  // Host QRIS configuration (empty by default until configured by user)
  const [hostQrisPayload, setHostQrisPayload] = useState<string>('');

  // Google User & Cloud Sync
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [showGoogleAuth, setShowGoogleAuth] = useState(false);

  // Modals
  const [showQrisSettings, setShowQrisSettings] = useState(false);

  const currentViewRef = useRef<ViewMode>(currentView);
  currentViewRef.current = currentView;

  const previousViewRef = useRef<ViewMode>(currentView);
  const slideRef = useRef(0);
  if (previousViewRef.current !== currentView) {
    slideRef.current = Math.sign(VIEW_ORDER.indexOf(currentView) - VIEW_ORDER.indexOf(previousViewRef.current));
    previousViewRef.current = currentView;
  }
  const activeTab = TABS.find((tab) => tab.key === currentView)?.key ?? null;

  // Ketukan kedua yang telat tidak boleh mengenai tombol di layar yang baru muncul
  const viewChangedAtRef = useRef(-Infinity);
  const shownViewRef = useRef(currentView);
  const swallowGhostTap = (e: React.MouseEvent) => {
    if (e.detail === 0 || performance.now() - viewChangedAtRef.current > 350) return;
    e.preventDefault();
    e.stopPropagation();
  };

  // Layar baru selalu mulai dari atas
  useLayoutEffect(() => {
    if (shownViewRef.current !== currentView) viewChangedAtRef.current = performance.now();
    shownViewRef.current = currentView;
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, [currentView]);

  useEffect(() => preloadInOrder(appScreens, 1000), []);
  const activeSessionRef = useRef<BillSession | null>(activeSession);
  activeSessionRef.current = activeSession;
  const hostQrisPayloadRef = useRef<string>(hostQrisPayload);
  hostQrisPayloadRef.current = hostQrisPayload;
  const lastStartNewAtRef = useRef<number>(0);
  const accountUidRef = useRef<string | null>(StorageService.getActiveGoogleUid());
  const loadedPaymentHubRef = useRef<typeof import('./services/paymentHubService') | null>(null);

  const getReceiptImagesSig = (sess?: BillSession | null): string => {
    if (!sess?.receipts?.length) return '';
    return sess.receipts
      .map((r) => `${r.id}:${r.hasReceiptImage ? 1 : 0}:${r.imageUrl ? r.imageUrl.length : 0}`)
      .join('|');
  };

  const handleRetryCloudSync = useCallback(async () => {
    setCloudSyncStatus('syncing');
    setCloudSyncError(null);
    try {
      const { FirebaseService } = await import('./services/firebase');
      const liveUser = FirebaseService.getCurrentUser();
      if (!liveUser) {
        setCloudSyncStatus('offline');
        setAuthNeedsRelogin(true);
        setShowGoogleAuth(true);
        return;
      }
      await FirebaseService.refreshSessionTokenSilently();
      await StorageService.syncSettingsFromCloud();
      setHostQrisPayload(StorageService.getDefaultQris());
      const res = await StorageService.syncFromCloudWithResult();
      setSessions(res.sessions);
      if (res.error) {
        setCloudSyncStatus('offline');
        setCloudSyncError(res.error);
      } else {
        setCloudSyncStatus('synced');
        setAuthNeedsRelogin(false);
        setCloudSyncError(null);
      }
      // Only sync pending un-uploaded receipt photos if explicitly queued locally
      const pendingVaultIds = new Set(StorageService.getPendingVaultSyncSessionIds());
      if (pendingVaultIds.size > 0) {
        import('./services/paymentHubService')
          .then((mod) => {
            loadedPaymentHubRef.current = mod;
            const pendingSessions = res.sessions.filter((s) => pendingVaultIds.has(s.id));
            pendingSessions.forEach((sess, idx) => {
              mod.PaymentHubService.scheduleOwnerReceiptsSync(sess, 600 + idx * 450);
            });
          })
          .catch(() => {});
      }
    } catch (err: any) {
      setCloudSyncStatus('offline');
      setCloudSyncError(err?.message || 'Gagal menyinkronkan data cloud. Data lokal tetap aman.');
    }
  }, []);

  // Load initial data instantly from local cache, then sync in background when idle
  useEffect(openHubCurtain, []);

  useEffect(() => {
    // 1. Instant local render (0ms block)
    const cachedProfile = StorageService.getUserProfile();
    if (cachedProfile) {
      setCurrentUser(cachedProfile);
    }

    const loadedSessions = StorageService.getSessions();
    const storedQris = StorageService.getDefaultQris();
    if (storedQris) {
      setHostQrisPayload(storedQris);
    }
    setSessions(loadedSessions);

    // 2. Non-blocking background network synchronization (runs on idle after initial paint)
    let cancelled = false;
    let unsubscribeSessions: (() => void) | undefined;
    let unsubscribeUserSettings: (() => void) | undefined;
    let unsubscribeAuth: (() => void) | undefined;
    let pendingBackfillTimer: ReturnType<typeof setTimeout> | undefined;
    let syncSafetyTimer: ReturnType<typeof setTimeout> | undefined;
    let didPushMergedSettings = false;

    const handleSettingsUpdated = () => {
      if (cancelled) return;
      const latestDefaultQris = StorageService.getDefaultQris();
      setHostQrisPayload((prev) => (prev === latestDefaultQris ? prev : latestDefaultQris));
    };
    const handleSessionSyncResult = (ev: Event) => {
      if (cancelled) return;
      const detail = (ev as CustomEvent)?.detail;
      if (!detail?.sessionId) return;
      if (detail.ok) {
        StorageService.markSessionSyncedLocally(detail.sessionId, detail.updatedAt);
        setSessions(StorageService.getSessions());
        setCloudSyncStatus('synced');
        setCloudSyncError(null);
      } else if (detail.error) {
        setCloudSyncStatus('offline');
        setCloudSyncError(`Gagal menyimpan sesi ke Google Cloud: ${detail.error}. Data lokal tetap aman.`);
      }
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('nansplit:settings-updated', handleSettingsUpdated);
      window.addEventListener('nansplit:session-sync-result', handleSessionSyncResult);
    }

    const startBackgroundSync = () => {
      if (cancelled) return;
      import('./services/firebase')
        .then(({ FirebaseService }) => {
          if (cancelled) return;

          // Auth state listener (single real-time sessions snapshot listener — no duplicate getDocs)
          unsubscribeAuth = FirebaseService.subscribeAuth((fbUser) => {
            if (unsubscribeSessions) {
              unsubscribeSessions();
              unsubscribeSessions = undefined;
            }
            if (unsubscribeUserSettings) {
              unsubscribeUserSettings();
              unsubscribeUserSettings = undefined;
            }
            if (syncSafetyTimer) {
              clearTimeout(syncSafetyTimer);
              syncSafetyTimer = undefined;
            }
            didPushMergedSettings = false;

            const previousUid = accountUidRef.current;
            if (fbUser || !StorageService.getUserProfile()) accountUidRef.current = fbUser?.uid ?? null;
            if (previousUid && previousUid !== accountUidRef.current) {
              // Akun lain: jangan tinggalkan tagihan akun sebelumnya di layar
              activeSessionRef.current = null;
              setActiveSession(null);
              setUnsavedBill(null);
              setCurrentView('home');
            }

            if (fbUser && !fbUser.isAnonymous) {
              const profile = {
                uid: fbUser.uid,
                displayName: fbUser.displayName,
                email: fbUser.email,
                photoURL: fbUser.photoURL,
              };
              setCurrentUser(profile);
              setAuthNeedsRelogin(false);
              setCloudSyncError(null);
              setCloudSyncStatus('syncing');
              StorageService.saveUserProfile(profile);
              if (previousUid && previousUid !== profile.uid) {
                setSessions(StorageService.getSessions());
                setHostQrisPayload(StorageService.getDefaultQris());
              }

              // Safety guard so cloudSyncStatus never gets stuck animating if network drops
              syncSafetyTimer = setTimeout(() => {
                if (!cancelled) {
                  setCloudSyncStatus((prev) => (prev === 'syncing' ? 'offline' : prev));
                }
              }, 10000);

              // Sync QRIS & payment settings cleanly on login + subscribe to real-time updates across devices
              StorageService.syncSettingsFromCloud()
                .then(() => {
                  if (!cancelled) {
                    setHostQrisPayload(StorageService.getDefaultQris());
                  }
                })
                .catch(() => {});

              unsubscribeUserSettings = FirebaseService.subscribeUserSettings(
                fbUser.uid,
                (cloudSettings, meta) => {
                  if (cancelled) return;
                  if (!cloudSettings) {
                    if (!didPushMergedSettings && StorageService.hasPendingSettingsSync()) {
                      didPushMergedSettings = true;
                      StorageService.pushPendingSettingsToCloud().catch(() => {});
                    }
                    return;
                  }
                  const applied = StorageService.applyCloudSettingsSnapshot(cloudSettings, meta);
                  if (applied.changed) {
                    setHostQrisPayload(StorageService.getDefaultQris());
                  }
                  if (
                    !didPushMergedSettings &&
                    !meta?.fromCache &&
                    !meta?.hasPendingWrites &&
                    (StorageService.hasPendingSettingsSync() || applied.needsPushMerged)
                  ) {
                    didPushMergedSettings = true;
                    StorageService.syncUserSettingsToCloud({ immediate: true }).catch(() => {});
                  }
                }
              );

              let didScheduleBackfill = false;
              unsubscribeSessions = keepSubscribed((onAlive, onDead) => {
                let didPushPending = false;
                return FirebaseService.subscribeSessions(
                  (cloudSessions, meta) => {
                    // A cached copy says nothing about other devices; this browser already shows its own
                    if (cancelled || meta?.fromCache) return;
                    onAlive();
                    const cleaned = cloudSessions.filter(
                      (s) => !s.id.startsWith('session_demo_') && !s.id.startsWith('sample_session_')
                    );
                    if (syncSafetyTimer) {
                      clearTimeout(syncSafetyTimer);
                      syncSafetyTimer = undefined;
                    }
                    const merged = StorageService.mergeCloudSnapshot(cleaned, {
                      allCloudIds: meta?.allCloudIds,
                      onDeletedElsewhere: (ids) => {
                        const openId = activeSessionRef.current?.id;
                        if (!openId || !ids.includes(openId)) return;
                        activeSessionRef.current = null;
                        setActiveSession(null);
                        setCurrentView('home');
                      },
                    });
                    setSessions((prev) => (prev === merged ? prev : merged));
                    // Send unsent edits only after merging, so an old copy never replaces a newer cloud one
                    if (!didPushPending) {
                      didPushPending = true;
                      StorageService.pushPendingSessionsToCloud().then((pushRes) => {
                        if (cancelled || !pushRes?.error) return;
                        setCloudSyncError(`Sebagian sesi lokal tertunda diunggah: ${pushRes.error}`);
                      });
                    }
                    setActiveSession((prev) => {
                      if (!prev) return prev;
                      const isBlankDraft =
                        currentViewRef.current === 'home' &&
                        !prev.name?.trim() &&
                        prev.members.length === 0 &&
                        prev.receipts.length === 0;
                      if (isBlankDraft) return null;
                      const mergedMatch = merged.find((c) => c.id === prev.id);
                      if (mergedMatch && (mergedMatch.updatedAt || 0) >= (prev.updatedAt || 0)) {
                        return mergedMatch;
                      }
                      return prev;
                    });
                    setCloudSyncStatus('synced');
                    setCloudSyncError(null);
                    setAuthNeedsRelogin(false);

                    // Only backfill locally queued un-uploaded receipt images, and ONLY while idle on Home
                    if (!didScheduleBackfill) {
                      didScheduleBackfill = true;
                      const pendingVaultIds = new Set(StorageService.getPendingVaultSyncSessionIds());
                      if (pendingVaultIds.size > 0 && currentViewRef.current === 'home') {
                        pendingBackfillTimer = setTimeout(() => {
                          if (cancelled || currentViewRef.current !== 'home') return;
                          import('./services/paymentHubService')
                            .then((mod) => {
                              if (cancelled || currentViewRef.current !== 'home') return;
                              loadedPaymentHubRef.current = mod;
                              const pending = merged.filter((s) => pendingVaultIds.has(s.id));
                              pending.forEach((sess, idx) => {
                                mod.PaymentHubService.scheduleOwnerReceiptsSync(sess, 600 + idx * 500);
                              });
                            })
                            .catch(() => {});
                        }, 3500);
                      }
                    }
                  },
                  fbUser.uid,
                  (errMsg) => {
                    if (cancelled) return;
                    if (syncSafetyTimer) {
                      clearTimeout(syncSafetyTimer);
                      syncSafetyTimer = undefined;
                    }
                    setCloudSyncStatus('offline');
                    setCloudSyncError(errMsg || 'Koneksi ke Firestore terganggu. Data Bill tersimpan aman secara lokal.');
                    onDead();
                  }
                );
              });
            } else {
              const existingProfile = StorageService.getUserProfile();
              if (existingProfile) {
                setCurrentUser((prev: any) =>
                  prev?.uid === existingProfile.uid ? prev : existingProfile
                );
                setCloudSyncStatus('offline');
                setAuthNeedsRelogin(true);
                setCloudSyncError(
                  'Sesi Google Anda perlu diperbarui untuk melanjutkan sinkronisasi cloud. Data Bill lokal tetap aman tersimpan.'
                );
              } else {
                setCurrentUser(null);
                setAuthNeedsRelogin(false);
                StorageService.onUserLogout();
                const guestSessions = StorageService.getSessions();
                setSessions((prev) => (prev.length === 0 && guestSessions.length === 0 ? prev : guestSessions));
              }
            }
          });
        })
        .catch(() => {});
    };

    let bgIdleId: number | undefined;
    let bgTimer: ReturnType<typeof setTimeout> | undefined;
    const winAny = typeof window !== 'undefined' ? (window as any) : null;
    // Start auth/cloud restore promptly so cross-device logins (e.g. iOS -> Windows) show cloud sessions quickly
    const initialDelayMs = cachedProfile ? 250 : 800;
    if (winAny && typeof winAny.requestIdleCallback === 'function') {
      bgIdleId = winAny.requestIdleCallback(
        () => {
          bgTimer = setTimeout(startBackgroundSync, initialDelayMs);
        },
        { timeout: initialDelayMs + 600 }
      );
    } else {
      bgTimer = setTimeout(startBackgroundSync, initialDelayMs);
    }

    return () => {
      cancelled = true;
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('nansplit:settings-updated', handleSettingsUpdated);
        window.removeEventListener('nansplit:session-sync-result', handleSessionSyncResult);
      }
      if (bgIdleId !== undefined && winAny && typeof winAny.cancelIdleCallback === 'function') {
        winAny.cancelIdleCallback(bgIdleId);
      }
      if (bgTimer) clearTimeout(bgTimer);
      if (pendingBackfillTimer) clearTimeout(pendingBackfillTimer);
      if (syncSafetyTimer) clearTimeout(syncSafetyTimer);
      if (unsubscribeSessions) unsubscribeSessions();
      if (unsubscribeUserSettings) unsubscribeUserSettings();
      if (unsubscribeAuth) unsubscribeAuth();
    };
  }, []);

  // Update session and persist to storage (+ background Payment Hub sync if active)
  const handleUpdateActiveSession = (
    updatedSession: BillSession,
    options?: { allowReceiptRemoval?: boolean }
  ) => {
    const prevReceiptSig = getReceiptImagesSig(activeSessionRef.current);
    const nextReceiptSig = getReceiptImagesSig(updatedSession);
    const receiptsChanged = prevReceiptSig !== nextReceiptSig;

    const justSynced = isHubSyncResult(updatedSession);
    activeSessionRef.current = updatedSession;
    setActiveSession(updatedSession);
    const savedLocally = StorageService.saveSession(
      updatedSession,
      justSynced
        ? {
            skipCloudSync: true,
            syncState: 'synced',
            allowReceiptRemoval: options?.allowReceiptRemoval,
          }
        : { allowReceiptRemoval: options?.allowReceiptRemoval }
    );
    setUnsavedBill((prev) =>
      savedLocally ? (prev?.id === updatedSession.id ? null : prev) : updatedSession
    );
    setSessions(StorageService.getSessions());
    if (!justSynced && updatedSession.paymentHub?.shareToken) {
      import('./services/paymentHubService')
        .then((mod) => {
          loadedPaymentHubRef.current = mod;
          return mod.PaymentHubService.scheduleBackgroundSyncIfActive(updatedSession);
        })
        .catch(() => {});
    }
    if (
      receiptsChanged &&
      (updatedSession.receipts || []).some((r) => Boolean(r.hasReceiptImage || r.imageUrl))
    ) {
      StorageService.markSessionVaultSyncPending(updatedSession.id);
      import('./services/paymentHubService')
        .then((mod) => {
          loadedPaymentHubRef.current = mod;
          mod.PaymentHubService.scheduleOwnerReceiptsSync(updatedSession, 1200);
        })
        .catch(() => {});
    }
  };

  const handleRetryLocalSave = () => {
    if (!unsavedBill || !StorageService.saveSession(unsavedBill)) return;
    setUnsavedBill(null);
    setSessions(StorageService.getSessions());
  };

  // Navigation handlers
  const handleStartNewSplit = useCallback(() => {
    const startTs = PerfProfiler.markStartNewTap();
    const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const existingActive = activeSessionRef.current;

    // Prevent rapid double-taps on mobile Safari from re-initializing fresh sessions repeatedly
    if (
      currentViewRef.current === 'add_receipt' &&
      existingActive &&
      existingActive.members.length === 0 &&
      existingActive.receipts.length === 0 &&
      !existingActive.name &&
      nowPerf - lastStartNewAtRef.current < 1500
    ) {
      PerfProfiler.markStartNewDuplicateBlocked();
      return;
    }
    lastStartNewAtRef.current = nowPerf;

    // Cancel any already-loaded background receipt vault timers so Start New gets 100% CPU priority
    if (loadedPaymentHubRef.current) {
      loadedPaymentHubRef.current.PaymentHubService.cancelPendingOwnerReceiptSyncs();
    }

    const defQris = StorageService.getDefaultQrisAccount();
    const freshSession: BillSession = {
      id: `sess_${Date.now()}`,
      name: '',
      date: new Date().toISOString().split('T')[0],
      currency: 'IDR',
      members: [],
      receipts: [],
      merchantQrisPayload: defQris?.payload || hostQrisPayloadRef.current || StorageService.getDefaultQris(),
      merchantQrisName: defQris?.name || 'QRIS Utama',
      selectedQrisId: defQris?.id,
      bankPaymentInfo: StorageService.getBankPaymentInfo(),
      paymentStatuses: {},
      userId: currentUser?.uid,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    currentViewRef.current = 'add_receipt';
    activeSessionRef.current = freshSession;
    setActiveSession(freshSession);
    setActiveReceiptId(null);
    setCurrentView('add_receipt');
    PerfProfiler.markStartNewHandlerDone(startTs);
  }, []);

  const handleDeleteSession = async (sessionId: string): Promise<void> => {
    const target =
      sessions.find((s) => s.id === sessionId) ||
      (activeSession?.id === sessionId ? activeSession : null);

    const { PaymentHubService } = await import('./services/paymentHubService');
    await PaymentHubService.deleteSessionWithHubDeactivation(
      target ||
        ({
          id: sessionId,
          name: '',
          members: [],
          receipts: [],
          date: '',
          currency: 'IDR',
          createdAt: 0,
          updatedAt: 0,
        } as BillSession)
    );

    setSessions((prev) => prev.filter((s) => s.id !== sessionId));
    setUnsavedBill((prev) => (prev?.id === sessionId ? null : prev));
    if (activeSession?.id === sessionId) {
      setActiveSession(null);
      setCurrentView('home');
    }
  };

  // Nama, tempat, tanggal, mata uang, dan rekening, dibuka dari layar tagihan
  const handleSaveSetup = (data: {
    name: string;
    location?: string;
    date: string;
    currency: CurrencyCode;
    memberGlobalDiscounts?: Record<string, number>;
    selectedBankAccountIds?: string[];
    selectedEWalletIds?: string[];
    includeQris?: boolean;
  }) => {
    if (!activeSession) return;

    const updated: BillSession = {
      ...activeSession,
      name: data.name || activeSession.name,
      location: data.location,
      date: data.date || activeSession.date,
      currency: data.currency,
      receipts:
        data.currency === activeSession.currency
          ? activeSession.receipts
          : activeSession.receipts.map((r) => ({ ...r, currency: data.currency })),
      ...(data.memberGlobalDiscounts !== undefined
        ? { memberGlobalDiscounts: data.memberGlobalDiscounts, globalDiscount: 0 }
        : {}),
      selectedBankAccountIds: data.selectedBankAccountIds ?? activeSession.selectedBankAccountIds,
      selectedEWalletIds: data.selectedEWalletIds ?? activeSession.selectedEWalletIds,
      includeQris: data.includeQris ?? activeSession.includeQris,
      updatedAt: Date.now(),
    };
    handleUpdateActiveSession(withPaymentMethods(updated, hostQrisPayload));
    setCurrentView('consolidated_billing');
  };

  // Step 2: Save Members
  const handleUpdateMembers = (members: Member[]) => {
    const latest = activeSessionRef.current;
    if (!latest) return;
    const updated: BillSession = {
      ...latest,
      members,
      updatedAt: Date.now(),
    };
    handleUpdateActiveSession(updated);
  };

  const handleUpdatePayer = (payerMemberId: string | undefined) => {
    const latest = activeSessionRef.current;
    if (!latest) return;
    const updated: BillSession = {
      ...latest,
      payerMemberId,
      updatedAt: Date.now(),
    };
    handleUpdateActiveSession(updated);
  };

  const openReview = (receiptId: string, back: ViewMode) => {
    setActiveReceiptId(receiptId);
    setReviewBack(back);
    setCurrentView('review_receipt');
  };

  const openAllocate = (receiptId: string, back: ViewMode) => {
    setActiveReceiptId(receiptId);
    setAllocateBack(back);
    setCurrentView('allocate');
  };

  const handleFinishMembers = () => {
    const latest = activeSessionRef.current;
    if (!latest || latest.members.length === 0) {
      return;
    }

    // Ensure there is a payer assigned if not yet set
    if (!latest.payerMemberId && latest.members.length > 0) {
      handleUpdateActiveSession({
        ...latest,
        payerMemberId: latest.members[0].id,
        updatedAt: Date.now(),
      });
    }

    if (latest.receipts.length === 0) {
      setCurrentView('add_receipt');
    } else if (latest.receipts.length === 1) {
      const receipt = latest.receipts[0];
      if (isSplit(latest) || receipt.id === trustedReceiptId) openAllocate(receipt.id, 'members');
      else openReview(receipt.id, 'members');
    } else {
      setCurrentView('multi_receipts');
    }
  };

  const handleBackFromMembers = () => {
    const latest = activeSessionRef.current;
    if (!latest || latest.receipts.length === 0) setCurrentView('add_receipt');
    else setCurrentView(isSplit(latest) ? 'consolidated_billing' : 'multi_receipts');
  };

  // Step 1: Receipt Ready from Scanner / Demo / Manual
  const handleReceiptReady = (scanned: Receipt, trusted: boolean) => {
    if (!activeSession) return;
    const finalized = trusted ? finalizeReceipt(scanned) : null;
    const receipt = finalized ?? scanned;

    // Check if receipt already exists or is new
    const existingIndex = activeSession.receipts.findIndex((r) => r.id === receipt.id);
    let updatedReceipts: Receipt[];

    if (existingIndex >= 0) {
      updatedReceipts = activeSession.receipts.map((r) => (r.id === receipt.id ? receipt : r));
    } else if (activeSession.receipts.length >= MAX_RECEIPTS_PER_SESSION) {
      setCurrentView('multi_receipts');
      return;
    } else {
      updatedReceipts = [...activeSession.receipts, receipt];
    }

    // Automatically fill or update session name from this photographed bill!
    let updatedSessionName = activeSession.name?.trim() || '';
    const isAutoOrGeneric =
      !updatedSessionName ||
      updatedSessionName === 'Untitled Split Bill' ||
      updatedSessionName.toLowerCase().startsWith('untitled') ||
      activeSession.receipts.length === 0;

    const validMerchant =
      receipt.merchantName &&
      receipt.merchantName !== 'Resto / Merchant' &&
      receipt.merchantName !== 'Merchant' &&
      receipt.merchantName !== 'Resto'
        ? receipt.merchantName
        : (!receipt.name.startsWith('Struk #') ? receipt.name : '');

    if (validMerchant && isAutoOrGeneric) {
      updatedSessionName = validMerchant;
    } else if (!updatedSessionName) {
      updatedSessionName = `Split Bill ${receipt.date || new Date().toISOString().split('T')[0]}`;
    }

    const updatedLocation = activeSession.location?.trim()
      ? activeSession.location
      : (validMerchant || activeSession.location);

    const isFirstReceipt = activeSession.receipts.length === 0;
    const updatedSession: BillSession = {
      ...activeSession,
      name: updatedSessionName,
      location: updatedLocation,
      date: (isFirstReceipt && receipt.date) || activeSession.date,
      receipts: updatedReceipts,
      updatedAt: Date.now(),
    };

    setActiveReceiptId(receipt.id);
    handleUpdateActiveSession(isFirstReceipt ? withPaymentMethods(updatedSession, hostQrisPayload) : updatedSession);
    setTrustedReceiptId(finalized ? receipt.id : null);
    if (activeSession.members.length === 0) setCurrentView('members');
    else if (finalized) openAllocate(receipt.id, 'multi_receipts');
    else openReview(receipt.id, 'multi_receipts');
  };

  // Step 3: Receipt Reviewed and Confirmed
  const handleSaveReviewedReceipt = (reviewedReceipt: Receipt) => {
    if (!activeSession) return;

    const updatedReceipts = activeSession.receipts.map((r) =>
      r.id === reviewedReceipt.id ? reviewedReceipt : r
    );

    // Keep session name in sync if it matched previous receipt or was generic
    let updatedSessionName = activeSession.name?.trim() || '';
    const prevReceipt = activeSession.receipts.find((r) => r.id === reviewedReceipt.id);
    const wasAutoFromPrev = prevReceipt && (updatedSessionName === prevReceipt.merchantName || updatedSessionName === prevReceipt.name);
    const isGeneric = !updatedSessionName || updatedSessionName === 'Untitled Split Bill' || updatedSessionName.toLowerCase().startsWith('untitled');

    if ((wasAutoFromPrev || isGeneric) && reviewedReceipt.merchantName && reviewedReceipt.merchantName !== 'Resto / Merchant') {
      updatedSessionName = reviewedReceipt.merchantName;
    }

    // Tanggal tagihan ikut struk pertama selama belum diubah sendiri
    const followsReceiptDate = activeSession.receipts.length === 1 && prevReceipt?.date === activeSession.date;

    const updatedSession: BillSession = {
      ...activeSession,
      name: updatedSessionName,
      date: (followsReceiptDate && reviewedReceipt.date) || activeSession.date,
      receipts: updatedReceipts,
      updatedAt: Date.now(),
    };

    setActiveReceiptId(reviewedReceipt.id);
    handleUpdateActiveSession(updatedSession);
    setTrustedReceiptId(reviewedReceipt.id);
    if (activeSession.members.length === 0) setCurrentView('members');
    else openAllocate(reviewedReceipt.id, reviewBack === 'allocate' ? allocateBack : 'review_receipt');
  };

  // Step 4: Updating Allocations
  const handleUpdateReceiptInSession = (updatedReceipt: Receipt) => {
    if (!activeSession) return;

    const updatedReceipts = activeSession.receipts.map((r) =>
      r.id === updatedReceipt.id ? updatedReceipt : r
    );

    const updatedSession: BillSession = {
      ...activeSession,
      receipts: updatedReceipts,
      updatedAt: Date.now(),
    };

    handleUpdateActiveSession(updatedSession);
  };

  const handleAddAnotherReceipt = () => {
    setActiveReceiptId(null);
    // The overview explains the limit when the bill is full
    const isFull = (activeSession?.receipts.length || 0) >= MAX_RECEIPTS_PER_SESSION;
    setCurrentView(isFull ? 'multi_receipts' : 'add_receipt');
  };

  // Rekening atau QRIS berubah: tagihan yang terbuka ikut, tanpa mengubah pilihan di tagihan itu
  const handleCatalogChange = (before: PaymentCatalog, after: PaymentCatalog) => {
    setHostQrisPayload(StorageService.getDefaultQris());
    const open = activeSessionRef.current;
    if (!open) return;
    const updated = applyCatalogToSession(open, before, after, {
      addNew: showQrisSettings,
      inspect: inspectMerchantQris,
    });
    if (updated) handleUpdateActiveSession(updated);
  };

  const handleLogout = () => {
    StorageService.onUserLogout();
    setCurrentUser(null);
    setAuthNeedsRelogin(false);
    setCloudSyncError(null);
    setUnsavedBill(null);
    setActiveSession(null);
    setSessions(StorageService.getSessions());
    setHostQrisPayload(StorageService.getDefaultQris());
    setCurrentView('home');
    import('./services/firebase').then(({ FirebaseService }) => FirebaseService.logout()).catch(() => {});
  };

  // Find currently active receipt object
  const currentReceipt =
    activeSession?.receipts.find((r) => r.id === activeReceiptId) ||
    activeSession?.receipts[activeSession.receipts.length - 1];

  const handleOpenGoogleAuth = useCallback(() => setShowGoogleAuth(true), []);
  const handleOpenQrisSettings = useCallback(() => setShowQrisSettings(true), []);
  const handleHomeResumeSession = useCallback((session: BillSession) => {
    setActiveSession(session);
    if (session.receipts.length === 0) {
      setCurrentView('add_receipt');
    } else if (session.members.length === 0) {
      setCurrentView('members');
    } else {
      setCurrentView('consolidated_billing');
    }
  }, []);
  const handleOpenHistory = useCallback(() => setCurrentView('history'), []);
  const handleDeleteSessionStable = useCallback(
    (sessionId: string) => handleDeleteSession(sessionId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sessions, activeSession]
  );

  return (
    <div className="min-h-screen bg-base text-ink flex flex-col font-sans selection:bg-brand selection:text-white">
      {/* Top Navigation */}
      <Navbar
        step={activeTab ? null : STEPS[currentView]}
        currentUser={currentUser}
        onNavigateHome={() => setCurrentView('home')}
        onOpenAccount={() => setCurrentView('account')}
      />

      {unsavedBill && (
        <div role="alert" className="sticky top-14 z-20 bg-danger-soft border-b border-danger-line px-4 py-3">
          <div className="max-w-2xl mx-auto flex items-center justify-between gap-3">
            <div className="text-xs sm:text-sm text-danger">
              <strong className="block">
                {unsavedBill.name?.trim() || 'Tagihan ini'} belum tersimpan di browser
              </strong>
              Penyimpanan mungkin penuh. Jangan tutup halaman ini. Hapus tagihan lama di Riwayat, lalu coba lagi.
            </div>
            <button
              type="button"
              onClick={handleRetryLocalSave}
              className="px-3.5 py-2 bg-danger-strong hover:bg-danger-strong text-white font-semibold rounded-full text-xs shrink-0"
            >
              Coba Lagi
            </button>
          </div>
        </div>
      )}

      {/* Main View Router */}
      <main className="flex-1" onClickCapture={swallowGhostTap}>
        <div
          key={currentView}
          className="screen-enter"
          style={{ '--from-x': `calc(var(--slide) * ${slideRef.current})` } as React.CSSProperties}
        >
        {currentView === 'home' && (
          <HomeScreen
            sessions={sessions}
            activeSession={activeSession}
            currentUser={currentUser}
            cloudSyncStatus={cloudSyncStatus}
            cloudSyncError={cloudSyncError}
            authNeedsRelogin={authNeedsRelogin}
            onRetryCloudSync={handleRetryCloudSync}
            onLoginGoogle={handleOpenGoogleAuth}
            onResumeSession={handleHomeResumeSession}
            onDeleteSession={handleDeleteSessionStable}
            onOpenHistory={handleOpenHistory}
          />
        )}

        {currentView === 'history' && (
          <HistoryScreen sessions={sessions} onOpen={handleHomeResumeSession} onDelete={handleDeleteSession} />
        )}

        {currentView === 'account' && (
          <AccountScreen
            currentUser={currentUser}
            cloudSyncStatus={cloudSyncStatus}
            onLogin={handleOpenGoogleAuth}
            onLogout={handleLogout}
            onRetrySync={handleRetryCloudSync}
          />
        )}

        {currentView === 'setup' && activeSession && (
          <SessionSetupStep
            initialSession={activeSession}
            onSave={handleSaveSetup}
            onCancel={() => setCurrentView('consolidated_billing')}
            onOpenPaymentSettings={handleOpenQrisSettings}
          />
        )}

        <Suspense fallback={<StepLoadingFallback />}>
          {currentView === 'payments' && (
            <QrisSettingsModal
              key={currentUser?.uid || 'tamu'}
              variant="page"
              onCatalogChange={handleCatalogChange}
              onClose={() => setCurrentView('home')}
            />
          )}

          {currentView === 'members' && activeSession && (
            <MembersStep
              session={activeSession}
              onUpdateMembers={handleUpdateMembers}
              onUpdatePayer={handleUpdatePayer}
              onContinue={handleFinishMembers}
              onBack={handleBackFromMembers}
            />
          )}

          {currentView === 'add_receipt' && activeSession && (
            <ReceiptScannerStep
              session={activeSession}
              receiptNumber={activeSession.receipts.length + 1}
              onReceiptReady={handleReceiptReady}
              onBack={() => {
                if (activeSession.receipts.length > 0) {
                  setCurrentView('multi_receipts');
                } else {
                  setCurrentView('home');
                }
              }}
            />
          )}

          {currentView === 'review_receipt' && currentReceipt && (
            <ReceiptReviewStep
              initialReceipt={currentReceipt}
              members={activeSession?.members || []}
              sessionId={activeSession?.id}
              ownerUid={activeSession?.userId || currentUser?.uid}
              shareToken={activeSession?.paymentHub?.shareToken}
              receiptIndex={Math.max(
                0,
                (activeSession?.receipts || []).findIndex((r) => r.id === currentReceipt.id)
              )}
              onSaveReceipt={handleSaveReviewedReceipt}
              onUpdateReceipt={handleUpdateReceiptInSession}
              onBack={() => setCurrentView(reviewBack)}
            />
          )}

          {currentView === 'allocate' && activeSession && currentReceipt && (
            <ItemAllocationStep
              session={activeSession}
              receipt={currentReceipt}
              onUpdateReceipt={handleUpdateReceiptInSession}
              onAddAnotherReceipt={handleAddAnotherReceipt}
              onFinishAndReviewBills={() => setCurrentView('consolidated_billing')}
              onEditReceipt={() => openReview(currentReceipt.id, 'allocate')}
              onBack={() => setCurrentView(allocateBack)}
            />
          )}

          {currentView === 'multi_receipts' && activeSession && (
            <MultiReceiptOverview
              session={activeSession}
              onAddReceipt={handleAddAnotherReceipt}
              onEditReceipt={(recId) => openReview(recId, 'multi_receipts')}
              onAllocateReceipt={(recId) => {
                if (activeSession.members.length > 0) openAllocate(recId, 'multi_receipts');
                else setCurrentView('members');
              }}
              onDeleteReceipt={(recId) => {
                const updated = activeSession.receipts.filter((r) => r.id !== recId);
                handleUpdateActiveSession(
                  { ...activeSession, receipts: updated, updatedAt: Date.now() },
                  { allowReceiptRemoval: true }
                );
              }}
              onUpdateReceipt={handleUpdateReceiptInSession}
              onContinue={() => setCurrentView(activeSession.members.length > 0 ? 'consolidated_billing' : 'members')}
              onBack={() => setCurrentView(isSplit(activeSession) ? 'consolidated_billing' : 'home')}
            />
          )}

          {currentView === 'consolidated_billing' && activeSession && (
            <ConsolidatedBillingStep
              session={{
                ...activeSession,
                merchantQrisPayload: activeSession.merchantQrisPayload || hostQrisPayload,
              }}
              onUpdateSession={handleUpdateActiveSession}
              onEditDetails={() => setCurrentView('setup')}
              onEditMembers={() => setCurrentView('members')}
              onEditReceipts={() => setCurrentView('multi_receipts')}
              onNewSplit={handleStartNewSplit}
              onOpenQrisSettings={() => setShowQrisSettings(true)}
              onRequestGoogleLogin={() => setShowGoogleAuth(true)}
              onPreviewPublicHub={onPreviewPublicHub}
            />
          )}

        </Suspense>
        </div>

        <Suspense fallback={null}>
          {/* Rekening yang dibuka dari dalam tagihan */}
          {showQrisSettings && (
            <QrisSettingsModal
              variant="sheet"
              onCatalogChange={handleCatalogChange}
              onClose={() => setShowQrisSettings(false)}
            />
          )}

          {/* Google Cloud Auth Modal */}
          {showGoogleAuth && (
            <GoogleAuthModal
              currentUser={currentUser}
              isOpen={showGoogleAuth}
              onClose={() => setShowGoogleAuth(false)}
              onLoginSuccess={(user) => {
                setCurrentUser(user);
                setAuthNeedsRelogin(false);
                setCloudSyncError(null);
                setCloudSyncStatus('synced');
                setActiveSession((prev) => {
                  if (
                    prev &&
                    currentViewRef.current === 'home' &&
                    !prev.name?.trim() &&
                    prev.members.length === 0 &&
                    prev.receipts.length === 0
                  ) {
                    return null;
                  }
                  return prev;
                });
                setSessions(StorageService.getSessions());
                setHostQrisPayload(StorageService.getDefaultQris());
              }}
              onLogoutSuccess={() => {
                accountUidRef.current = null;
                setCurrentUser(null);
                setAuthNeedsRelogin(false);
                setCloudSyncError(null);
                setActiveSession(null);
                setSessions(StorageService.getSessions());
                setCurrentView('home');
              }}
            />
          )}
        </Suspense>
      </main>

      {activeTab && (
        <BottomNav
          label="Navigasi utama"
          items={TABS}
          active={activeTab}
          onSelect={(key) => {
            if (key === currentViewRef.current) window.scrollTo({ top: 0, behavior: 'smooth' });
            else setCurrentView(key);
          }}
          action={{ id: 'home-primary-new-split', label: 'Tagihan baru', icon: Plus, onClick: handleStartNewSplit }}
        />
      )}
    </div>
  );
}
