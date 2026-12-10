import assert from 'node:assert/strict';
import {
  buildOcrRequestSignature,
  classifyReceiptOcrError,
  computeReceiptRetryDelayMs,
  normalizeScannedReceiptPayload,
  ReceiptOcrProgressEvent,
  ReceiptQuotaCoordinator,
  selectAvailableReceiptAiModels,
} from '../../server/receiptOcrHelper';
import {
  computeFastContentHash,
  ReceiptOcrJobStore,
} from '../services/receiptOcrJobStore';

// Polyfill minimal localStorage for Node unit tests
function installMockLocalStorage() {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
  };
  return store;
}

async function runTests() {
  installMockLocalStorage();

  // 1. Error Classification: Daily Quota Exhausted vs Per-Minute 429 vs 503 vs Auth vs Invalid Request vs Timeout vs Network
  {
    const daily429 = classifyReceiptOcrError({
      status: 429,
      message:
        'Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-3.1-flash-lite with key AIzaSyFakeSecretKey1234567890abcdef',
    });
    assert.equal(daily429.code, 'quota_exhausted');
    assert.equal(daily429.upstreamStatus, 429);
    assert.equal(daily429.retryable, false);
    assert.equal(daily429.isDailyQuotaExhausted, true);
    assert.equal(daily429.quotaScope, 'daily_or_project');
    assert.equal(daily429.quotaLimitValue, 0);
    assert.ok(!daily429.userMessage.includes('AIzaSyFakeSecretKey'));
    assert.ok(!/ocr\s*lokal/i.test(daily429.userMessage));

    const rpm429 = classifyReceiptOcrError({
      status: 429,
      headers: { 'retry-after': '4' },
      message: 'RESOURCE_EXHAUSTED: Too many requests per minute',
    });
    assert.equal(rpm429.code, 'rate_limited');
    assert.equal(rpm429.retryable, true);
    assert.equal(rpm429.isDailyQuotaExhausted, false);
    assert.equal(rpm429.quotaScope, 'per_minute');
    assert.equal(rpm429.retryAfterMs, 4000);

    const err503 = classifyReceiptOcrError({ status: 503, message: 'Service UNAVAILABLE overloaded high demand' });
    assert.equal(err503.code, 'overloaded');
    assert.equal(err503.upstreamStatus, 503);
    assert.equal(err503.retryable, true);
    assert.ok(!/ocr\s*lokal/i.test(err503.userMessage));

    const err500 = classifyReceiptOcrError({ status: 502, message: 'Bad gateway' });
    assert.equal(err500.code, 'server_error');
    assert.equal(err500.upstreamStatus, 502);
    assert.equal(err500.retryable, true);

    const errAuth = classifyReceiptOcrError({ status: 403, message: 'PERMISSION_DENIED API_KEY_INVALID AIzaSyAbcdefghijklmnop123456' });
    assert.equal(errAuth.code, 'auth');
    assert.equal(errAuth.retryable, false);
    assert.ok(!errAuth.userMessage.includes('AIza'));

    const err400 = classifyReceiptOcrError({ status: 400, message: 'INVALID_ARGUMENT unable to process input image' });
    assert.equal(err400.code, 'invalid_request');
    assert.equal(err400.retryable, false);

    const err404 = classifyReceiptOcrError({ status: 404, message: 'NOT_FOUND models/gemini-xyz is not found' });
    assert.equal(err404.code, 'model_unavailable');
    assert.equal(err404.retryable, false);

    const errTimeout = classifyReceiptOcrError(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    assert.equal(errTimeout.code, 'timeout');
    assert.equal(errTimeout.retryable, true);

    const errNet = classifyReceiptOcrError(new Error('fetch failed ECONNRESET'));
    assert.equal(errNet.code, 'network_error');
    assert.equal(errNet.retryable, true);

    const errJson = classifyReceiptOcrError(new SyntaxError('Unexpected token in JSON'));
    assert.equal(errJson.code, 'invalid_json');
    assert.equal(errJson.retryable, true);
  }

  // 2. Bounded Retry Delay Honors Retry-After and Budget
  {
    const d1 = computeReceiptRetryDelayMs(1, undefined, 20000, () => 0);
    assert.equal(d1, 1000);
    const d2 = computeReceiptRetryDelayMs(1, 5000, 20000, () => 0);
    assert.equal(d2, 5000);
    const dBounded = computeReceiptRetryDelayMs(3, 12000, 9000, () => 0.9);
    assert.ok(dBounded <= 4000, `Expected delay <= 4000 for 9000ms budget, got ${dBounded}`);
  }

  // 3. AI Model Fallback Chain Selection (Verified Available & Non-Paid Only)
  {
    const listedSet = new Set([
      'gemini-4-hydrogen',
      'gemini-4-carbon',
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
      'gemini-3.7-flash',
      'gemini-2.0-flash',
    ]);
    const selected = selectAvailableReceiptAiModels(listedSet);
    assert.deepEqual(
      selected.map((m) => m.name),
      ['gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.7-flash']
    );
    assert.equal(selected[0].tier, 'primary');
    assert.equal(selected[0].maxAttempts, 2);
    assert.equal(selected[1].tier, 'alternative');

    // If gemini-3.1-flash-lite is not listed, it is excluded automatically
    const partial = selectAvailableReceiptAiModels(
      new Set(['gemini-4-hydrogen', 'gemini-3.5-flash-lite'])
    );
    assert.deepEqual(
      partial.map((m) => m.name),
      ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']
    );
  }

  // 4. ReceiptQuotaCoordinator Single-Flight + Progress Listener Fan-Out + Cache + Cooldown
  {
    const coord = new ReceiptQuotaCoordinator({ cacheTtlMs: 60_000, maxCacheEntries: 10 });
    const sig1 = buildOcrRequestSignature('AAAA_BASE64_IMAGE', 'diskon rata');
    const sig2 = buildOcrRequestSignature('AAAA_BASE64_IMAGE', 'DISKON RATA');
    assert.equal(sig1, sig2, 'Normalized instructions must yield identical cache signature');

    let executions = 0;
    const events1: ReceiptOcrProgressEvent[] = [];
    const events2: ReceiptOcrProgressEvent[] = [];

    const p1 = coord.runSingleFlight(
      sig1,
      async (emitProgress) => {
        executions += 1;
        await new Promise((r) => setTimeout(r, 15));
        emitProgress({
          phase: 'retrying_primary',
          model: 'gemini-4-hydrogen',
          attempt: 2,
          message: 'Membaca struk dengan AI',
        });
        emitProgress({
          phase: 'alternative_model',
          model: 'gemini-3.5-flash-lite',
          attempt: 1,
          message: 'Mencoba model AI alternatif',
        });
        return { ok: true, id: executions };
      },
      (ev) => events1.push(ev)
    );
    const p2 = coord.runSingleFlight(
      sig1,
      async () => ({ ok: false, id: 999 }),
      (ev) => events2.push(ev)
    );

    assert.equal(p1.deduplicated, false);
    assert.equal(p2.deduplicated, true);
    const [r1, r2] = await Promise.all([p1.promise, p2.promise]);
    assert.equal(executions, 1);
    assert.deepEqual(r1, r2);
    assert.equal(events1.length, 2);
    assert.equal(events2.length, 2);
    assert.equal(events2[1].phase, 'alternative_model');
    assert.equal(events2[1].model, 'gemini-3.5-flash-lite');

    coord.setCachedResult(sig1, { merchantName: 'Cold N Brew', items: [] });
    assert.equal(coord.getCachedResult(sig1)?.merchantName, 'Cold N Brew');

    const dailyErr = classifyReceiptOcrError({ status: 429, message: 'limit: 0 free_tier' });
    const now = 1_700_000_000_000;
    coord.recordModelFailure('gemini-4-hydrogen', dailyErr, now);
    const cooldown = coord.getActiveCooldown('gemini-4-hydrogen', now + 1000);
    assert.ok(cooldown);
    assert.equal(cooldown?.isDaily, true);
    assert.equal(coord.getActiveCooldown('gemini-4-hydrogen', now + 4 * 60_000), null);
  }

  // 5. Server Payload Normalization Sanity (Payment Method + Anti-Fabrication FieldsToVerify)
  {
    const normalized = normalizeScannedReceiptPayload(
      {
        merchantName: 'Cold N Brew',
        date: '2026-08-14',
        paymentMethod: 'QRIS BCA',
        items: [
          { name: 'Ice Americano', quantity: 2, unitPrice: 28000, totalPrice: 56000, confidence: 'high' },
          { name: 'Croissant', quantity: 1, unitPrice: 0, totalPrice: 0, confidence: 'low' },
        ],
        tax: 5600,
        serviceCharge: 2800,
        discount: 5000,
        fieldsToVerify: ['Tanggal kurang jelas'],
      },
      'diskon bagi rata'
    );
    assert.equal(normalized.paymentMethod, 'QRIS BCA');
    assert.equal(normalized.subtotal, 56000);
    assert.equal(normalized.tax, 5600);
    assert.equal(normalized.serviceCharge, 2800);
    assert.equal(normalized.discount, 5000);
    assert.equal(normalized.grandTotal, 56000 + 5600 + 2800 - 5000);
    assert.ok(normalized.fieldsToVerify.some((msg: string) => msg.includes('Croissant')));
    assert.ok(normalized.validationWarnings.some((msg: string) => msg.includes('Tanggal kurang jelas')));
    const discCharge = normalized.charges.find((c: any) => c.type === 'discount');
    assert.equal(discCharge?.distributionMethod, 'equal');
  }

  // 6. Persistent ReceiptOcrJobStore Reload Recovery (Including switching_model) & Hash Cache
  {
    const sessionId = 'sess_test_1';
    const receiptNum = 2;
    ReceiptOcrJobStore.saveJob({
      jobId: 'ocr_rec_1',
      sessionId,
      receiptNumber: receiptNum,
      draftReceiptId: 'rec_draft_99',
      imageHash: 'hash_img_1',
      instructionsHash: 'hash_instr_1',
      scanMode: 'enhanced_color',
      scanImageStatus: 'enhanced',
      status: 'switching_model',
      activeModel: 'gemini-3.5-flash-lite',
      attempts: 2,
      createdAt: Date.now() - 5000,
      updatedAt: Date.now(),
    });

    const recovered = ReceiptOcrJobStore.recoverAfterReload(sessionId, receiptNum);
    assert.ok(recovered);
    assert.equal(recovered?.status, 'failed');
    assert.equal(recovered?.errorCode, 'interrupted_by_reload');
    assert.equal(recovered?.draftReceiptId, 'rec_draft_99');
    assert.equal(recovered?.retryable, true);
    assert.ok(!/ocr\s*lokal/i.test(recovered?.errorMessage || ''));

    ReceiptOcrJobStore.clearJob(sessionId, receiptNum);
    assert.equal(ReceiptOcrJobStore.getJob(sessionId, receiptNum), null);

    const imgHash = computeFastContentHash('sample_jpeg_data');
    ReceiptOcrJobStore.saveCachedOcrResult(imgHash, 'Bagi Rata', {
      merchantName: 'Oharang',
      paymentMethod: 'QRIS',
      items: [{ id: 'i1', name: 'Beef', quantity: 1, unitPrice: 99000, totalPrice: 99000, allocations: [] }],
      grandTotal: 99000,
    });
    const cached = ReceiptOcrJobStore.getCachedOcrResult(imgHash, ' bagi rata ');
    assert.equal(cached?.merchantName, 'Oharang');
    assert.equal(cached?.paymentMethod, 'QRIS');
    assert.equal(cached?.items.length, 1);
  }

  // 7. Multiple Item-Level Discounts OCR Normalization (0, 1, 2 AEON, >2, Ambiguous & Deduplication)
  {
    const aeonNormalized = normalizeScannedReceiptPayload({
      merchantName: 'AEON BSD',
      date: '2026-12-09',
      printedSubtotal: 177900,
      printedGrandTotal: 177900,
      items: [
        {
          name: 'Air Mineral',
          quantity: 1,
          unitPrice: 10000,
          totalPrice: 10000,
        },
        {
          name: 'MH PL LP HB 10',
          quantity: 2,
          unitPrice: 55000,
          grossTotalPrice: 110000,
          totalPrice: 77900,
          discountEntries: [
            { name: 'Item Promo', amount: 28000, source: 'promo', ocrStatus: 'identified' },
            { name: 'AEON Card Discount', amount: 4100, percentage: 5, source: 'card', ocrStatus: 'identified' },
          ],
        },
        {
          name: 'Salmon Fillet',
          quantity: 1,
          unitPrice: 120000,
          grossTotalPrice: 120000,
          totalPrice: 90000,
          discountEntries: [
            { name: 'Fresh Promo', amount: 15000, source: 'promo', ocrStatus: 'identified' },
            { name: 'Member Tier', amount: 10000, source: 'member', ocrStatus: 'identified' },
            { name: 'Bank Voucher', amount: 5000, source: 'voucher', ocrStatus: 'identified' },
          ],
        },
      ],
      // Duplicate receipt-level discount charge mirroring total item discounts (62.100) must be stripped so it is NOT double-subtracted
      discount: 62100,
      charges: [
        { name: 'Total Potongan Item', category: 'discount', type: 'discount', amount: 62100 },
      ],
    });

    assert.equal(aeonNormalized.items[0].discountEntries, undefined);
    assert.equal(aeonNormalized.items[1].grossTotalPrice, 110000);
    assert.equal(aeonNormalized.items[1].totalPrice, 77900);
    assert.equal(aeonNormalized.items[1].discountEntries?.length, 2);
    assert.equal(aeonNormalized.items[2].discountEntries?.length, 3);
    assert.equal(aeonNormalized.subtotal, 177900);
    assert.equal(aeonNormalized.discount, 0, 'Duplicate receipt-level discount matching item discounts must not double-subtract');
    assert.equal(aeonNormalized.grandTotal, 177900);

    // Ambiguous / zero-amount discount must be flagged for manual verification without fabricating numbers
    const ambiguousNormalized = normalizeScannedReceiptPayload({
      merchantName: 'AEON Mall',
      printedGrandTotal: 95000,
      items: [
        {
          name: 'Produk Ambigu',
          quantity: 1,
          unitPrice: 100000,
          grossTotalPrice: 100000,
          totalPrice: 100000,
          discountEntries: [
            { name: 'Diskon Member Ambigu', amount: 0, source: 'member', ocrStatus: 'unclear' },
          ],
        },
      ],
    });
    assert.equal(ambiguousNormalized.items[0].discountEntries?.[0].ocrStatus, 'unclear');
    assert.equal(ambiguousNormalized.items[0].discountEntries?.[0].amount, 0);
    assert.equal(ambiguousNormalized.printedGrandTotal, 95000, 'Printed grand total must remain intact');
    assert.ok(ambiguousNormalized.fieldsToVerify.some((msg: string) => /Produk Ambigu|Diskon/i.test(msg)));
    assert.ok(ambiguousNormalized.validationWarnings.some((msg: string) => /Selisih total/i.test(msg)));
  }

  console.log('✅ All ocr-reliability-test assertions passed!');
}

runTests().catch((err) => {
  console.error('❌ ocr-reliability-test failed:', err);
  process.exit(1);
});
