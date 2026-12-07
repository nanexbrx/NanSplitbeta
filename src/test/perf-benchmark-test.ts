import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import type { BillSession, Member, Receipt } from '../types';
import { calculateSessionBill } from '../services/calculationEngine';
import {
  enhanceReceiptRgba,
  warpPerspectiveRgba,
  type ReceiptQuad,
} from '../services/receiptScannerEnhancer';
import { PerfProfiler } from '../utils/perfInstrumentation';
import { isTouchOrIosDevice } from '../utils/safeAutoFocus';

// Mock localStorage for Node benchmark before importing StorageService
const lsStore = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (lsStore.has(k) ? lsStore.get(k)! : null),
  setItem: (k: string, v: string) => {
    lsStore.set(k, String(v));
  },
  removeItem: (k: string) => {
    lsStore.delete(k);
  },
  clear: () => lsStore.clear(),
};

async function runBenchmarks() {
  const { StorageService } = await import('../services/storage');

  // Seed realistic storage
  StorageService.saveBankAccounts([
    { id: 'b1', bankName: 'BCA', accountNumber: '1234567890', accountHolder: 'Adnan' },
    { id: 'b2', bankName: 'Mandiri', accountNumber: '9876543210', accountHolder: 'Adnan' },
    { id: 'b3', bankName: 'BRI', accountNumber: '1122334455', accountHolder: 'Adnan' },
  ]);
  StorageService.saveEWallets([
    { id: 'w1', walletType: 'GoPay', accountNumber: '08123456789', accountHolder: 'Adnan' },
    { id: 'w2', walletType: 'OVO', accountNumber: '08123456789', accountHolder: 'Adnan' },
  ]);

  const sampleSession: BillSession = {
    id: 'sess_bench_1',
    name: 'Bench Dinner',
    date: '2026-11-29',
    currency: 'IDR',
    members: Array.from({ length: 10 }, (_, i): Member => ({
      id: `m_${i}`,
      name: `Member ${i + 1}`,
      color: '#4F46E5',
    })),
    receipts: Array.from({ length: 4 }, (_, rIdx): Receipt => ({
      id: `rec_${rIdx}`,
      name: `Struk #${rIdx + 1}`,
      merchantName: `Resto ${rIdx + 1}`,
      date: '2026-11-29',
      currency: 'IDR',
      items: Array.from({ length: 10 }, (__, iIdx) => ({
        id: `it_${rIdx}_${iIdx}`,
        name: `Menu ${iIdx + 1}`,
        quantity: 1,
        unitPrice: 45000,
        totalPrice: 45000,
        allocations: [
          { memberId: `m_${iIdx % 10}`, portions: 1 },
          { memberId: `m_${(iIdx + 1) % 10}`, portions: 1 },
        ],
      })),
      subtotal: 450000,
      tax: 45000,
      serviceCharge: 22500,
      additionalFees: 0,
      discount: 10000,
      grandTotal: 507500,
      feeDistribution: 'proportional',
      discountDistribution: 'proportional',
    })),
    paymentStatuses: {},
    selectedBankAccountIds: ['b1', 'b2'],
    selectedEWalletIds: ['w1'],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  StorageService.saveSessions(Array.from({ length: 20 }, (_, i) => ({ ...sampleSession, id: `sess_${i}` })));

  // 1. StorageService repeated read + resolveSessionPaymentMethods (500x)
  const t0 = performance.now();
  for (let i = 0; i < 500; i++) {
    StorageService.resolveSessionPaymentMethods(sampleSession);
    StorageService.getSessions();
  }
  const storageMs = performance.now() - t0;

  // 2. Calculation engine (500x)
  const t1 = performance.now();
  for (let i = 0; i < 500; i++) {
    calculateSessionBill(sampleSession, { skipQris: true });
  }
  const calcMs = performance.now() - t1;

  // 3. Receipt scanner warpPerspectiveRgba + enhanceReceiptRgba at 960x1280
  const W = 960;
  const H = 1280;
  const srcBuf = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = (y * W + x) * 4;
      const isInk = x > 140 && x < 820 && y % 48 < 14 && (x + y) % 19 < 10;
      const v = isInk ? 62 : 218 - Math.round((y / H) * 35);
      srcBuf[idx] = v;
      srcBuf[idx + 1] = v - 2;
      srcBuf[idx + 2] = v - 5;
      srcBuf[idx + 3] = 255;
    }
  }
  const quad: ReceiptQuad = {
    tl: { x: 40, y: 30 },
    tr: { x: 920, y: 45 },
    br: { x: 910, y: 1250 },
    bl: { x: 30, y: 1240 },
  };

  const t2 = performance.now();
  const warped = warpPerspectiveRgba(srcBuf, W, H, W, H, quad);
  const warpMs = performance.now() - t2;

  const t3 = performance.now();
  const ok = enhanceReceiptRgba(warped, W, H, 'enhanced_color');
  const enhanceMs = performance.now() - t3;

  // 4. Verify backup-write deduplication & PerfProfiler invariants
  const beforeBackupWrites = PerfProfiler.getSnapshot().counters['ls_backup_writes'] || 0;
  const dupList = Array.from({ length: 5 }, (_, i) => ({ ...sampleSession, id: `sess_dup_${i}` }));
  StorageService.saveSessions(dupList);
  const afterFirstSave = PerfProfiler.getSnapshot().counters['ls_backup_writes'] || 0;
  StorageService.saveSessions(dupList);
  const afterSecondSave = PerfProfiler.getSnapshot().counters['ls_backup_writes'] || 0;
  assert.equal(afterFirstSave, beforeBackupWrites + 1, 'First populated save should write backup once');
  assert.equal(afterSecondSave, afterFirstSave, 'Identical consecutive save must skip redundant backup write');

  // 5. Verify iOS/touch detection guard for safeAutoFocus
  assert.equal(isTouchOrIosDevice(), false, 'Node non-browser environment should not falsely report iOS');
  const prevWin = (globalThis as any).window;
  const prevNav = (globalThis as any).navigator;
  try {
    (globalThis as any).window = {};
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5,
      },
    });
    assert.equal(isTouchOrIosDevice(), true, 'iPhone Safari UA must skip blocking autoFocus');
  } finally {
    if (prevWin === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWin;
    if (prevNav === undefined) delete (globalThis as any).navigator;
    else Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
  }

  console.log(
    JSON.stringify({
      storageResolveAndGet500xMs: Math.round(storageMs * 100) / 100,
      calcSession500xMs: Math.round(calcMs * 100) / 100,
      warp960x1280Ms: Math.round(warpMs * 100) / 100,
      enhance960x1280Ms: Math.round(enhanceMs * 100) / 100,
      enhanceOk: ok,
      backupDedupVerified: true,
      iosAutoFocusGuardVerified: true,
    })
  );
}

runBenchmarks();
