import assert from 'node:assert/strict';
import {
  getConfiguredProvidersMap,
  isValidSafeHttpsEndpoint,
  ProviderEnvConfig,
  routeReceiptOcrRequest,
} from '../../server/aiProviderRouter';
import {
  ReceiptOcrProgressEvent,
  ReceiptQuotaCoordinator,
  validateNormalizedReceiptConsistency,
} from '../../server/receiptOcrHelper';
import {
  computeClientAutoRetryDelayMs,
  ReceiptOcrJobStore,
  ReceiptScanQueueManager,
} from '../services/receiptOcrJobStore';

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

function makeSampleReceiptPayload(merchantName: string, extraDiscount = false) {
  return {
    merchantName,
    date: '2026-12-10',
    currency: 'IDR',
    paymentMethod: 'QRIS',
    printedSubtotal: extraDiscount ? 77900 : 100000,
    printedGrandTotal: extraDiscount ? 77900 : 110000,
    items: [
      {
        name: extraDiscount ? 'MH PL LP HB 10' : 'Ramen Shoyu',
        quantity: extraDiscount ? 2 : 1,
        unitPrice: extraDiscount ? 55000 : 100000,
        ...(extraDiscount
          ? {
              grossTotalPrice: 110000,
              totalPrice: 77900,
              discountEntries: [
                { name: 'Item Promo', amount: 28000, source: 'item_promo', ocrStatus: 'identified' },
                {
                  name: 'AEON Card Discount',
                  amount: 4100,
                  percentage: 5,
                  source: 'aeon_card',
                  ocrStatus: 'identified',
                },
              ],
            }
          : { totalPrice: 100000 }),
        confidence: 'high',
      },
    ],
    charges: extraDiscount
      ? []
      : [{ name: 'PB1 10%', category: 'tax', type: 'charge', amount: 10000, confidence: 'high' }],
  };
}

function jsonResponse(status: number, body: unknown, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...(headers || {}) },
  });
}

async function runTests() {
  installMockLocalStorage();

  // Security check: SSRF endpoint guard & configured provider strict gating
  assert.equal(isValidSafeHttpsEndpoint('https://my-doc.cognitiveservices.azure.com'), true);
  assert.equal(isValidSafeHttpsEndpoint('http://my-doc.cognitiveservices.azure.com'), false);
  assert.equal(isValidSafeHttpsEndpoint('https://127.0.0.1/internal'), false);
  assert.equal(isValidSafeHttpsEndpoint('https://169.254.169.254/latest'), false);
  assert.equal(isValidSafeHttpsEndpoint('https://localhost:8080'), false);

  const geminiOnlyMap = getConfiguredProvidersMap({ geminiApiKey: 'AIzaTestOnly' });
  assert.equal(geminiOnlyMap.gemini, true);
  assert.equal(geminiOnlyMap.openai, false);
  assert.equal(geminiOnlyMap.anthropic, false);
  assert.equal(geminiOnlyMap.azure_doc_intel, false);
  assert.equal(geminiOnlyMap.ocr_space, false);

  // =========================================================================
  // SCENARIO 1: Gemini primary succeeds
  // =========================================================================
  {
    const coord = new ReceiptQuotaCoordinator();
    const events: ReceiptOcrProgressEvent[] = [];
    const outcome = await routeReceiptOcrRequest({
      cleanBase64: 'AAA_TEST_RECEIPT_1',
      mimeType: 'image/jpeg',
      userInstructions: '',
      envConfig: { geminiApiKey: 'AIzaTest' },
      coordinator: coord,
      onProgress: (ev) => events.push(ev),
      listGeminiModelsFn: async () => ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-4-hydrogen'],
      callGeminiFn: async ({ model }) => {
        assert.equal(model, 'gemini-3.5-flash-lite');
        return makeSampleReceiptPayload('Ramen Ichiran');
      },
      randomFn: () => 0,
    });
    assert.equal(outcome.httpStatus, 200);
    assert.equal(outcome.body.success, true);
    assert.equal(outcome.body.providerUsed, 'gemini');
    assert.equal(outcome.body.fallbackLayer, 1);
    assert.equal(outcome.body.model, 'gemini-3.5-flash-lite');
    assert.equal(outcome.body.data.merchantName, 'Ramen Ichiran');
    assert.ok(events.some((e) => e.phase === 'primary'));
    assert.ok(events.some((e) => e.phase === 'validating'));
  }

  // =========================================================================
  // SCENARIO 2: Gemini primary 503 -> Gemini alternative succeeds
  // =========================================================================
  {
    const coord = new ReceiptQuotaCoordinator();
    const events: ReceiptOcrProgressEvent[] = [];
    const calledModels: string[] = [];
    const outcome = await routeReceiptOcrRequest({
      cleanBase64: 'AAA_TEST_RECEIPT_2',
      mimeType: 'image/jpeg',
      userInstructions: '',
      envConfig: { geminiApiKey: 'AIzaTest' },
      coordinator: coord,
      onProgress: (ev) => events.push(ev),
      listGeminiModelsFn: async () => ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-4-hydrogen'],
      callGeminiFn: async ({ model }) => {
        calledModels.push(model);
        if (model === 'gemini-3.5-flash-lite') {
          throw Object.assign(new Error('This model is currently experiencing high demand'), { status: 503 });
        }
        if (model === 'gemini-3.6-flash') {
          throw Object.assign(new Error('Service unavailable'), { status: 503 });
        }
        return makeSampleReceiptPayload('AEON Mall', true);
      },
      randomFn: () => 0,
    });
    assert.equal(outcome.httpStatus, 200);
    assert.equal(outcome.body.success, true);
    assert.equal(outcome.body.providerUsed, 'gemini');
    assert.equal(outcome.body.fallbackLayer, 2);
    assert.equal(outcome.body.model, 'gemini-4-hydrogen');
    assert.equal(outcome.body.data.items[0].discountEntries?.length, 2);
    assert.ok(calledModels.includes('gemini-3.5-flash-lite'));
    assert.ok(calledModels.includes('gemini-4-hydrogen'));
    assert.ok(events.some((e) => e.phase === 'retrying_primary'));
    assert.ok(events.some((e) => e.phase === 'alternative_model'));
  }

  // =========================================================================
  // SCENARIO 3: All Gemini fail -> OpenAI succeeds (and skipped when key missing)
  // =========================================================================
  {
    const coord = new ReceiptQuotaCoordinator();
    const envWithOpenAi: ProviderEnvConfig = {
      geminiApiKey: 'AIzaTest',
      openaiApiKey: 'sk-proj-fakekey123456789012345678',
      openaiModel: 'gpt-4o-mini',
    };
    let openAiCalls = 0;
    const events: ReceiptOcrProgressEvent[] = [];

    const outcome = await routeReceiptOcrRequest({
      cleanBase64: 'AAA_TEST_RECEIPT_3',
      mimeType: 'image/jpeg',
      userInstructions: '',
      envConfig: envWithOpenAi,
      coordinator: coord,
      onProgress: (ev) => events.push(ev),
      listGeminiModelsFn: async () => [
        'gemini-4-hydrogen',
        'gemini-3.5-flash-lite',
        'gemini-3.6-flash',
        'gemini-3.5-flash',
        'gemini-3.1-flash-lite',
      ],
      callGeminiFn: async () => {
        throw Object.assign(new Error('UNAVAILABLE high demand'), { status: 503 });
      },
      fetchFn: async (url) => {
        assert.equal(String(url), 'https://api.openai.com/v1/chat/completions');
        openAiCalls += 1;
        return jsonResponse(200, {
          choices: [{ message: { content: JSON.stringify(makeSampleReceiptPayload('Kopi Tuku', true)) } }],
        });
      },
      randomFn: () => 0,
    });

    assert.equal(openAiCalls, 1);
    assert.equal(outcome.body.success, true);
    assert.equal(outcome.body.providerUsed, 'openai');
    assert.equal(outcome.body.fallbackLayer, 3);
    assert.equal(outcome.body.model, 'gpt-4o-mini');
    assert.equal(outcome.body.data.items[0].discountEntries?.length, 2);
    assert.ok(events.some((e) => e.phase === 'alternative_provider' && e.provider === 'openai'));
    assert.equal(coord.isProviderCircuitOpen('gemini'), true, 'Gemini circuit should trip fast after multi-model 503');

    // Verify OpenAI is strictly NOT called when key is missing
    const coordNoExternal = new ReceiptQuotaCoordinator();
    let externalFetchAttempted = false;
    const noExtOutcome = await routeReceiptOcrRequest({
      cleanBase64: 'AAA_TEST_RECEIPT_3B',
      mimeType: 'image/jpeg',
      userInstructions: '',
      envConfig: { geminiApiKey: 'AIzaTest' },
      coordinator: coordNoExternal,
      listGeminiModelsFn: async () => ['gemini-4-hydrogen', 'gemini-3.6-flash'],
      callGeminiFn: async () => {
        throw Object.assign(new Error('UNAVAILABLE'), { status: 503 });
      },
      fetchFn: async () => {
        externalFetchAttempted = true;
        throw new Error('Should not be called without env keys');
      },
      randomFn: () => 0,
    });
    assert.equal(externalFetchAttempted, false);
    assert.equal(noExtOutcome.body.success, false);
  }

  // =========================================================================
  // SCENARIO 4: OpenAI fails -> Next provider (Anthropic -> Layer 4 Azure Doc Intel) succeeds
  // =========================================================================
  {
    // 4A: OpenAI 429 -> Anthropic succeeds
    const coordA = new ReceiptQuotaCoordinator();
    const calledUrlsA: string[] = [];
    const outcomeA = await routeReceiptOcrRequest({
      cleanBase64: 'AAA_TEST_RECEIPT_4A',
      mimeType: 'image/jpeg',
      userInstructions: '',
      envConfig: {
        geminiApiKey: 'AIzaTest',
        openaiApiKey: 'sk-proj-fake12345678901234567890',
        anthropicApiKey: 'sk-ant-fake12345678901234567890',
      },
      coordinator: coordA,
      listGeminiModelsFn: async () => ['gemini-4-hydrogen'],
      callGeminiFn: async () => {
        throw Object.assign(new Error('fetch failed ECONNRESET'), {});
      },
      fetchFn: async (url) => {
        const u = String(url);
        calledUrlsA.push(u);
        if (u.includes('api.openai.com')) {
          return jsonResponse(429, { error: { message: 'Rate limit reached' } }, { 'retry-after': '8' });
        }
        if (u.includes('api.anthropic.com')) {
          return jsonResponse(200, {
            content: [{ type: 'text', text: JSON.stringify(makeSampleReceiptPayload('Sushi Tei')) }],
          });
        }
        throw new Error(`Unexpected URL: ${u}`);
      },
      randomFn: () => 0,
    });
    assert.equal(outcomeA.body.success, true);
    assert.equal(outcomeA.body.providerUsed, 'anthropic');
    assert.equal(outcomeA.body.fallbackLayer, 3);
    assert.equal(calledUrlsA.length, 2);

    // 4B: All Vision AI fail -> Layer 4 Azure Document Intelligence succeeds & normalizes cleanly
    const coordB = new ReceiptQuotaCoordinator();
    const eventsB: ReceiptOcrProgressEvent[] = [];
    const outcomeB = await routeReceiptOcrRequest({
      cleanBase64: 'AAA_TEST_RECEIPT_4B',
      mimeType: 'image/jpeg',
      userInstructions: '',
      envConfig: {
        geminiApiKey: 'AIzaTest',
        openaiApiKey: 'sk-proj-fake12345678901234567890',
        azureEndpoint: 'https://nansplit-doc.cognitiveservices.azure.com',
        azureKey: 'azure-secret-key-xyz',
      },
      coordinator: coordB,
      onProgress: (ev) => eventsB.push(ev),
      listGeminiModelsFn: async () => ['gemini-4-hydrogen'],
      callGeminiFn: async () => {
        throw Object.assign(new Error('UNAVAILABLE'), { status: 503 });
      },
      fetchFn: async (url) => {
        const u = String(url);
        if (u.includes('api.openai.com')) {
          return jsonResponse(503, { error: { message: 'Service unavailable' } });
        }
        if (u.includes('cognitiveservices.azure.com')) {
          return jsonResponse(200, {
            status: 'succeeded',
            analyzeResult: {
              documents: [
                {
                  fields: {
                    MerchantName: { valueString: 'Bakmi GM' },
                    TransactionDate: { valueDate: '2026-12-10' },
                    Subtotal: { valueNumber: 50000 },
                    TotalTax: { valueNumber: 5000 },
                    Total: { valueNumber: 55000 },
                    Items: {
                      valueArray: [
                        {
                          confidence: 0.92,
                          valueObject: {
                            Description: { valueString: 'Bakmi Special GM' },
                            Quantity: { valueNumber: 1 },
                            Price: { valueNumber: 50000 },
                            TotalPrice: { valueNumber: 50000 },
                          },
                        },
                      ],
                    },
                  },
                },
              ],
            },
          });
        }
        throw new Error(`Unexpected URL: ${u}`);
      },
      randomFn: () => 0,
    });
    assert.equal(outcomeB.body.success, true);
    assert.equal(outcomeB.body.providerUsed, 'azure_doc_intel');
    assert.equal(outcomeB.body.fallbackLayer, 4);
    assert.equal(outcomeB.body.data.merchantName, 'Bakmi GM');
    assert.equal(outcomeB.body.data.grandTotal, 55000);
    assert.ok(eventsB.some((e) => e.phase === 'document_ocr' && e.provider === 'azure_doc_intel'));
  }

  // =========================================================================
  // SCENARIO 5: All providers fail temporarily -> sole provider circuit NOT locked out + distinct error diagnostics
  // =========================================================================
  {
    const coord = new ReceiptQuotaCoordinator();
    let recovered = false;
    let callAttempts = 0;

    const failOutcome = await routeReceiptOcrRequest({
      cleanBase64: 'AAA_TEST_RECEIPT_5',
      mimeType: 'image/jpeg',
      userInstructions: '',
      envConfig: { geminiApiKey: 'AIzaTest' },
      coordinator: coord,
      listGeminiModelsFn: async () => ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.5-flash'],
      callGeminiFn: async () => {
        callAttempts += 1;
        if (!recovered) {
          throw Object.assign(new Error('Temporary 503 outage'), { status: 503 });
        }
        return makeSampleReceiptPayload('Sate Khas Senayan');
      },
      randomFn: () => 0,
    });
    assert.equal(failOutcome.body.success, false);
    assert.equal(failOutcome.body.retryable, true);
    assert.equal(failOutcome.body.errorCode, 'overloaded');
    assert.equal(failOutcome.body.upstreamStatus, 503);
    assert.ok(failOutcome.body.error?.includes('HTTP 503'));
    assert.ok(failOutcome.body.error?.includes('Foto struk Anda tetap aman'));
    assert.equal(
      coord.isProviderCircuitOpen('gemini'),
      false,
      'Sole configured provider circuit breaker MUST NOT trip and block client auto-retries'
    );

    // Distinct timeout diagnostics check (must report timeout, NOT 503)
    const coordTimeout = new ReceiptQuotaCoordinator();
    const timeoutOutcome = await routeReceiptOcrRequest({
      cleanBase64: 'AAA_TEST_RECEIPT_TIMEOUT',
      mimeType: 'image/jpeg',
      userInstructions: '',
      envConfig: { geminiApiKey: 'AIzaTest' },
      coordinator: coordTimeout,
      listGeminiModelsFn: async () => ['gemini-3.5-flash-lite', 'gemini-3.6-flash'],
      callGeminiFn: async () => {
        throw Object.assign(new Error('AI request timed out'), { name: 'AbortError' });
      },
      randomFn: () => 0,
    });
    assert.equal(timeoutOutcome.body.success, false);
    assert.equal(timeoutOutcome.body.errorCode, 'timeout');
    assert.ok(timeoutOutcome.body.error?.includes('Timeout batas waktu'));

    // Persist job in ReceiptOcrJobStore as client does before auto-retry
    const autoDelay = computeClientAutoRetryDelayMs(0, 0, () => 0);
    assert.equal(autoDelay, 4000);
    const autoDelay2 = computeClientAutoRetryDelayMs(1, 0, () => 0.5);
    assert.equal(autoDelay2, 8750);

    ReceiptOcrJobStore.saveJob({
      jobId: 'ocr_rec_5',
      sessionId: 'sess_5',
      receiptNumber: 1,
      draftReceiptId: 'rec_5_saved_photo',
      imageHash: 'hash_5',
      instructionsHash: 'none',
      scanMode: 'enhanced_color',
      scanImageStatus: 'enhanced',
      status: 'failed',
      retryable: true,
      autoRetryCount: 1,
      nextAutoRetryAt: Date.now() + autoDelay,
      attempts: 1,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    const saved = ReceiptOcrJobStore.getJob('sess_5', 1);
    assert.equal(saved?.draftReceiptId, 'rec_5_saved_photo');

    // Simulate auto-recovery WITHOUT needing manual clearProviderCircuit when service comes back online
    recovered = true;
    const prevCalls = callAttempts;
    const retryOutcome = await routeReceiptOcrRequest({
      cleanBase64: 'AAA_TEST_RECEIPT_5',
      mimeType: 'image/jpeg',
      userInstructions: '',
      bypassCache: false,
      envConfig: { geminiApiKey: 'AIzaTest' },
      coordinator: coord,
      listGeminiModelsFn: async () => ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.5-flash'],
      callGeminiFn: async () => {
        callAttempts += 1;
        return makeSampleReceiptPayload('Sate Khas Senayan');
      },
      randomFn: () => 0,
    });
    assert.ok(callAttempts > prevCalls, 'Auto-retry must actually call Gemini without circuit breaker lockout');
    assert.equal(retryOutcome.body.success, true);
    assert.equal(retryOutcome.body.data.merchantName, 'Sate Khas Senayan');
    ReceiptOcrJobStore.clearJob('sess_5', 1);
  }

  // =========================================================================
  // SCENARIO 6: Invalid API key (401/403) -> Auth error, no key leak, switches cleanly
  // =========================================================================
  {
    const coord = new ReceiptQuotaCoordinator();
    // 6A: Invalid Gemini key + valid Groq key -> skips Gemini cleanly & succeeds via Groq
    const outcomeSwitch = await routeReceiptOcrRequest({
      cleanBase64: 'AAA_TEST_RECEIPT_6A',
      mimeType: 'image/jpeg',
      userInstructions: '',
      envConfig: {
        geminiApiKey: 'AIzaBadKeySecret999999999999999999',
        groqApiKey: 'gsk_goodkey1234567890123456',
      },
      coordinator: coord,
      listGeminiModelsFn: async () => ['gemini-4-hydrogen', 'gemini-3.6-flash'],
      callGeminiFn: async () => {
        throw Object.assign(
          new Error('API_KEY_INVALID for AIzaBadKeySecret999999999999999999'),
          { status: 403 }
        );
      },
      fetchFn: async (url) => {
        assert.ok(String(url).includes('api.groq.com'));
        return jsonResponse(200, {
          choices: [{ message: { content: JSON.stringify(makeSampleReceiptPayload('Fore Coffee')) } }],
        });
      },
      randomFn: () => 0,
    });
    assert.equal(outcomeSwitch.body.success, true);
    assert.equal(outcomeSwitch.body.providerUsed, 'groq');
    assert.equal(coord.isProviderCircuitOpen('gemini'), true);

    // 6B: All configured providers have invalid API keys -> retryable: false, no key leaked
    const coordBad = new ReceiptQuotaCoordinator();
    const outcomeAllAuthFail = await routeReceiptOcrRequest({
      cleanBase64: 'AAA_TEST_RECEIPT_6B',
      mimeType: 'image/jpeg',
      userInstructions: '',
      envConfig: {
        geminiApiKey: 'AIzaBadKeySecret999999999999999999',
        openaiApiKey: 'sk-proj-BadOpenAiKey12345678901234',
      },
      coordinator: coordBad,
      listGeminiModelsFn: async () => ['gemini-4-hydrogen'],
      callGeminiFn: async () => {
        throw Object.assign(new Error('API_KEY_INVALID'), { status: 401 });
      },
      fetchFn: async () =>
        jsonResponse(401, {
          error: { message: 'Incorrect API key provided: sk-proj-BadOpenAiKey12345678901234' },
        }),
      randomFn: () => 0,
    });
    assert.equal(outcomeAllAuthFail.httpStatus, 500);
    assert.equal(outcomeAllAuthFail.body.errorCode, 'auth');
    assert.equal(outcomeAllAuthFail.body.retryable, false);
    const serialized = JSON.stringify(outcomeAllAuthFail.body);
    assert.ok(!serialized.includes('BadOpenAiKey'));
    assert.ok(!serialized.includes('BadKeySecret'));
  }

  // =========================================================================
  // SCENARIO 7: Quota exhausted -> immediate provider failover without endless loops
  // =========================================================================
  {
    const coord = new ReceiptQuotaCoordinator();
    let geminiCalls = 0;
    const outcome = await routeReceiptOcrRequest({
      cleanBase64: 'AAA_TEST_RECEIPT_7',
      mimeType: 'image/jpeg',
      userInstructions: '',
      envConfig: {
        geminiApiKey: 'AIzaTest',
        mistralApiKey: 'mistral-test-key',
      },
      coordinator: coord,
      listGeminiModelsFn: async () => ['gemini-4-hydrogen', 'gemini-3.6-flash'],
      callGeminiFn: async () => {
        geminiCalls += 1;
        throw Object.assign(
          new Error('Quota exceeded for metric: generate_content_free_tier_requests, limit: 0'),
          { status: 429 }
        );
      },
      fetchFn: async (url) => {
        assert.ok(String(url).includes('api.mistral.ai'));
        return jsonResponse(200, {
          choices: [{ message: { content: JSON.stringify(makeSampleReceiptPayload('Hokkaido Bake')) } }],
        });
      },
      randomFn: () => 0,
    });
    assert.equal(geminiCalls, 2, 'Primary should NOT retry on daily quota exhausted');
    assert.equal(outcome.body.success, true);
    assert.equal(outcome.body.providerUsed, 'mistral');
  }

  // =========================================================================
  // SCENARIO 8: Timeout -> clean AbortError handling & switch to next provider
  // =========================================================================
  {
    const coord = new ReceiptQuotaCoordinator();
    const outcome = await routeReceiptOcrRequest({
      cleanBase64: 'AAA_TEST_RECEIPT_8',
      mimeType: 'image/jpeg',
      userInstructions: '',
      envConfig: {
        geminiApiKey: 'AIzaTest',
        openrouterApiKey: 'sk-or-v1-testkey1234567890',
      },
      coordinator: coord,
      listGeminiModelsFn: async () => ['gemini-4-hydrogen'],
      callGeminiFn: async () => {
        throw Object.assign(new Error('AI request timed out'), { name: 'AbortError' });
      },
      fetchFn: async (url) => {
        assert.ok(String(url).includes('openrouter.ai'));
        return jsonResponse(200, {
          choices: [{ message: { content: JSON.stringify(makeSampleReceiptPayload('Marugame Udon')) } }],
        });
      },
      randomFn: () => 0,
    });
    assert.equal(outcome.body.success, true);
    assert.equal(outcome.body.providerUsed, 'openrouter');
    assert.equal(outcome.body.fallbackLayer, 3);
  }

  // =========================================================================
  // SCENARIO 9: Repeated rapid Retry clicks -> deduplicated (only 1 API call)
  // =========================================================================
  {
    const coord = new ReceiptQuotaCoordinator();
    const queue = new ReceiptScanQueueManager();
    let apiExecutions = 0;

    const triggerClick = () =>
      queue.enqueue('sess_9::1::hash_same::instr', async () =>
        routeReceiptOcrRequest({
          cleanBase64: 'AAA_TEST_RECEIPT_9',
          mimeType: 'image/jpeg',
          userInstructions: '',
          envConfig: { geminiApiKey: 'AIzaTest' },
          coordinator: coord,
          listGeminiModelsFn: async () => ['gemini-4-hydrogen'],
          callGeminiFn: async () => {
            apiExecutions += 1;
            await new Promise((r) => setTimeout(r, 30));
            return makeSampleReceiptPayload('Gokana');
          },
          randomFn: () => 0,
        })
      );

    const clicks = [triggerClick(), triggerClick(), triggerClick(), triggerClick(), triggerClick()];
    assert.equal(clicks[0].deduplicated, false);
    assert.equal(clicks[1].deduplicated, true);
    assert.equal(clicks[4].deduplicated, true);

    const results = await Promise.all(clicks.map((c) => c.promise));
    assert.equal(apiExecutions, 1, '5 rapid clicks must trigger strictly 1 API execution');
    for (const r of results) {
      assert.equal(r.body.data.merchantName, 'Gokana');
    }
  }

  // =========================================================================
  // SCENARIO 10: 2+ concurrent receipts -> serialized queue, zero collision, distinct bills
  // =========================================================================
  {
    const queue = new ReceiptScanQueueManager();
    const coord = new ReceiptQuotaCoordinator();
    const timeline: string[] = [];
    let queuedNotificationFired = false;

    const scanReceiptA = queue.enqueue(
      'sess_10::1::hash_A::none',
      async () => {
        timeline.push('A:start');
        const res = await routeReceiptOcrRequest({
          cleanBase64: 'AAA_TEST_RECEIPT_10_A',
          mimeType: 'image/jpeg',
          userInstructions: '',
          envConfig: { geminiApiKey: 'AIzaTest' },
          coordinator: coord,
          listGeminiModelsFn: async () => ['gemini-4-hydrogen'],
          callGeminiFn: async () => {
            await new Promise((r) => setTimeout(r, 25));
            return makeSampleReceiptPayload('Receipt Alpha');
          },
        });
        timeline.push('A:end');
        return res;
      }
    );

    const scanReceiptB = queue.enqueue(
      'sess_10::2::hash_B::none',
      async () => {
        timeline.push('B:start');
        const res = await routeReceiptOcrRequest({
          cleanBase64: 'AAA_TEST_RECEIPT_10_B',
          mimeType: 'image/jpeg',
          userInstructions: '',
          envConfig: { geminiApiKey: 'AIzaTest' },
          coordinator: coord,
          listGeminiModelsFn: async () => ['gemini-4-hydrogen'],
          callGeminiFn: async () => {
            await new Promise((r) => setTimeout(r, 15));
            return makeSampleReceiptPayload('Receipt Beta');
          },
        });
        timeline.push('B:end');
        return res;
      },
      (ahead) => {
        assert.equal(ahead, 1);
        queuedNotificationFired = true;
      }
    );

    const [resA, resB] = await Promise.all([scanReceiptA.promise, scanReceiptB.promise]);
    assert.equal(queuedNotificationFired, true);
    assert.deepEqual(timeline, ['A:start', 'A:end', 'B:start', 'B:end']);
    assert.equal(resA.body.data.merchantName, 'Receipt Alpha');
    assert.equal(resB.body.data.merchantName, 'Receipt Beta');
  }

  // =========================================================================
  // BONUS CHECK: Post-OCR Consistency Validation flags arithmetic discrepancies
  // =========================================================================
  {
    const mismatch = validateNormalizedReceiptConsistency({
      items: [{ name: 'Steak', quantity: 2, unitPrice: 100000, totalPrice: 120000 }],
      subtotal: 120000,
      printedSubtotal: 200000,
      grandTotal: 120000,
      printedGrandTotal: 220000,
    });
    assert.equal(mismatch.valid, false);
    assert.equal(mismatch.hasCriticalMismatch, true);
    assert.ok(mismatch.warnings.length >= 3);
  }

  // =========================================================================
  // SCENARIO 11: Primary transient 503 -> alternatives fail/cooldown -> end-of-chain primary re-probe succeeds
  // =========================================================================
  {
    const coord = new ReceiptQuotaCoordinator();
    let primaryCalls = 0;
    const outcome = await routeReceiptOcrRequest({
      cleanBase64: 'AAA_TEST_RECEIPT_11',
      mimeType: 'image/jpeg',
      userInstructions: '',
      envConfig: { geminiApiKey: 'AIzaTest' },
      coordinator: coord,
      listGeminiModelsFn: async () => [
        'gemini-3.5-flash-lite',
        'gemini-3.6-flash',
        'gemini-3.5-flash',
        'gemini-3.8-flash',
      ],
      callGeminiFn: async ({ model }) => {
        if (model === 'gemini-3.5-flash-lite') {
          primaryCalls += 1;
          if (primaryCalls <= 2) {
            throw Object.assign(new Error('This model is currently experiencing high demand'), { status: 503 });
          }
          return makeSampleReceiptPayload('AEON Re-Probe OK', true);
        }
        if (model === 'gemini-3.6-flash' || model === 'gemini-3.5-flash') {
          throw Object.assign(
            new Error('Generate content requests per day limit exceeded on Free Tier. Quota exceeded for metric: generate_content_free_tier_requests, limit: 20'),
            { status: 429 }
          );
        }
        throw Object.assign(new Error('Service unavailable'), { status: 503 });
      },
      randomFn: () => 0,
    });
    assert.equal(primaryCalls, 3, 'Primary must get end-of-chain re-probe after transient 503 spike');
    assert.equal(outcome.body.success, true);
    assert.equal(outcome.body.model, 'gemini-3.5-flash-lite');
    assert.equal(outcome.body.data.merchantName, 'AEON Re-Probe OK');
  }

  console.log('✅ All 11 multi-provider OCR simulation tests passed!');
}

runTests().catch((err) => {
  console.error('❌ multi-provider-ocr-test failed:', err);
  process.exit(1);
});
