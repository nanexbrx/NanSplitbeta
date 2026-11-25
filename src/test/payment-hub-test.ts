import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  MAX_JPEG_BYTES,
  sha256Hex,
  hashIpDaily,
  validateAndDecodeProofJpeg,
  evaluateReservationClaim,
  buildProofReviewUpdate,
  buildExplicitOwnerPaymentStatusUpdate,
  type ProofReservationRecord,
} from '../../server/paymentHubHelpers';
import { verifyFirebaseIdTokenWithCerts } from '../../server/firebaseJwtVerifier';
import {
  DEFAULT_PUBLIC_HUB_ORIGIN,
  detectPublicHubRoute,
  extractShareTokenFromInput,
  isAiStudioPreviewHost,
  isPublicHubOnlyDeployment,
} from '../utils/hubRoute';

// Helper to craft a minimal valid JPEG buffer (FF D8 FF E0 ... FF D9)
function makeFakeJpeg(sizeBytes = 256, fillByte = 0x42): Buffer {
  const buf = Buffer.alloc(sizeBytes, fillByte);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xe0;
  buf[sizeBytes - 2] = 0xff;
  buf[sizeBytes - 1] = 0xd9;
  return buf;
}

function toBase64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function signTestJwt(params: {
  privateKeyPem: string;
  kid: string;
  payload: Record<string, any>;
}): string {
  const headerB64 = toBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: params.kid }));
  const payloadB64 = toBase64Url(JSON.stringify(params.payload));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${headerB64}.${payloadB64}`);
  signer.end();
  const sig = signer.sign(params.privateKeyPem);
  return `${headerB64}.${payloadB64}.${toBase64Url(sig)}`;
}

function runPaymentHubSecurityTests() {
  // 1. Strict JPEG / Base64 verification (200 KB RTDB limit)
  {
    assert.equal(MAX_JPEG_BYTES, 204800);

    const validJpeg = makeFakeJpeg(512, 0x33);
    const okRes = validateAndDecodeProofJpeg({
      mimeType: 'image/jpeg',
      imageBase64: `data:image/jpeg;base64,${validJpeg.toString('base64')}`,
    });
    assert.equal(okRes.ok, true);
    if (okRes.ok) {
      assert.equal(okRes.sizeBytes, 512);
      assert.equal(okRes.sha256, sha256Hex(validJpeg));
    }

    // Spoofed PNG magic bytes disguised as JPEG
    const pngBytes = Buffer.alloc(300, 0x00);
    pngBytes[0] = 0x89;
    pngBytes[1] = 0x50;
    pngBytes[2] = 0x4e;
    const pngRes = validateAndDecodeProofJpeg({
      mimeType: 'image/jpeg',
      imageBase64: `data:image/jpeg;base64,${pngBytes.toString('base64')}`,
    });
    assert.equal(pngRes.ok, false);
    if (!pngRes.ok) assert.equal(pngRes.status, 400);

    // Non-JPEG data URI prefix
    const badPrefix = validateAndDecodeProofJpeg({
      mimeType: 'image/jpeg',
      imageBase64: `data:image/png;base64,${validJpeg.toString('base64')}`,
    });
    assert.equal(badPrefix.ok, false);

    // Oversized > 200 KB
    const tooBig = makeFakeJpeg(MAX_JPEG_BYTES + 100);
    const bigRes = validateAndDecodeProofJpeg({
      mimeType: 'image/jpeg',
      imageBase64: tooBig.toString('base64'),
    });
    assert.equal(bigRes.ok, false);
    if (!bigRes.ok) assert.equal(bigRes.status, 413);
  }

  // 2. Pure Node RSA JWT Verification (Zero IAM / Zero firebase-admin)
  {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    const projectId = 'gen-lang-client-0572992469';
    const kid = 'test_key_1';
    const certs = { [kid]: publicKey };
    const nowSec = 1_750_000_000;

    const validToken = signTestJwt({
      privateKeyPem: privateKey,
      kid,
      payload: {
        aud: projectId,
        iss: `https://securetoken.google.com/${projectId}`,
        sub: 'google_owner_uid_123',
        email: 'owner@example.com',
        iat: nowSec - 60,
        exp: nowSec + 3600,
        auth_time: nowSec - 60,
        firebase: { sign_in_provider: 'google.com' },
      },
    });
    const verified = verifyFirebaseIdTokenWithCerts(validToken, projectId, certs, nowSec);
    assert.equal(verified.uid, 'google_owner_uid_123');
    assert.equal(verified.signInProvider, 'google.com');

    // Anonymous Firebase Auth tokens MUST be rejected on owner endpoints
    const anonToken = signTestJwt({
      privateKeyPem: privateKey,
      kid,
      payload: {
        aud: projectId,
        iss: `https://securetoken.google.com/${projectId}`,
        sub: 'anon_visitor_uid_999',
        iat: nowSec - 60,
        exp: nowSec + 3600,
        firebase: { sign_in_provider: 'anonymous' },
      },
    });
    assert.throws(() => verifyFirebaseIdTokenWithCerts(anonToken, projectId, certs, nowSec));

    // Expired token MUST be rejected
    const expiredToken = signTestJwt({
      privateKeyPem: privateKey,
      kid,
      payload: {
        aud: projectId,
        iss: `https://securetoken.google.com/${projectId}`,
        sub: 'google_owner_uid_123',
        iat: nowSec - 7200,
        exp: nowSec - 10,
        firebase: { sign_in_provider: 'google.com' },
      },
    });
    assert.throws(() => verifyFirebaseIdTokenWithCerts(expiredToken, projectId, certs, nowSec));

    // Wrong project audience MUST be rejected
    const wrongAudToken = signTestJwt({
      privateKeyPem: privateKey,
      kid,
      payload: {
        aud: 'wrong-project-id',
        iss: `https://securetoken.google.com/${projectId}`,
        sub: 'google_owner_uid_123',
        iat: nowSec - 60,
        exp: nowSec + 3600,
        firebase: { sign_in_provider: 'google.com' },
      },
    });
    assert.throws(() => verifyFirebaseIdTokenWithCerts(wrongAudToken, projectId, certs, nowSec));

    // Tampered signature MUST be rejected
    const parts = validToken.split('.');
    const tampered = `${parts[0]}.${parts[1]}.${toBase64Url('tampered_sig')}`;
    assert.throws(() => verifyFirebaseIdTokenWithCerts(tampered, projectId, certs, nowSec));

    // Unknown kid throws CERT_KID_NOT_FOUND to allow cert refresh
    const unknownKidToken = signTestJwt({
      privateKeyPem: privateKey,
      kid: 'rotated_kid_2',
      payload: {
        aud: projectId,
        iss: `https://securetoken.google.com/${projectId}`,
        sub: 'google_owner_uid_123',
        iat: nowSec - 60,
        exp: nowSec + 3600,
        firebase: { sign_in_provider: 'google.com' },
      },
    });
    assert.throws(
      () => verifyFirebaseIdTokenWithCerts(unknownKidToken, projectId, certs, nowSec),
      /CERT_KID_NOT_FOUND/
    );
  }

  // 3. Daily HMAC ipHash never exposes raw IP
  {
    const ip = '203.0.113.42';
    const hashDay1 = hashIpDaily(ip, 'test-salt', '2026-11-20');
    const hashDay2 = hashIpDaily(ip, 'test-salt', '2026-11-21');
    assert.equal(hashDay1.length, 64);
    assert.equal(hashDay1.includes('203.0.113.42'), false);
    assert.notEqual(hashDay1, hashDay2);
  }

  // 4. Reservation helpers & anti-replay logic
  {
    const secret = 'a'.repeat(48);
    const jpegA = makeFakeJpeg(300, 0x11);
    const jpegB = makeFakeJpeg(300, 0x22);
    const shaA = sha256Hex(jpegA);
    const shaB = sha256Hex(jpegB);
    const shareToken = 'Tok3n_' + 'A'.repeat(30);
    const now = 1_700_000_000_000;

    const baseRes: ProofReservationRecord = {
      reservationId: 'rsv_' + '1'.repeat(32),
      proofId: 'prf_' + '2'.repeat(32),
      shareToken,
      sessionId: 'sess_1',
      ownerUid: 'owner_1',
      memberId: 'mem_1',
      memberName: 'Dika',
      secretHash: sha256Hex(secret),
      status: 'reserved',
      createdAt: now - 10_000,
      expiresAt: now + 60_000,
      leaseExpiresAt: null,
      payloadSha256: null,
      expectedStoragePath: null,
      usedAt: null,
    };

    const usedDiff = evaluateReservationClaim({
      reservation: { ...baseRes, status: 'used', payloadSha256: shaA },
      providedSecret: secret,
      shareToken,
      memberId: 'mem_1',
      incomingSha256: shaB,
      now,
      existingProofExists: true,
    });
    assert.equal(usedDiff.action, 'error');
    if (usedDiff.action === 'error') assert.equal(usedDiff.status, 409);
  }

  // 5. Payment Approval Invariant
  {
    const nonOwnerReview = buildProofReviewUpdate({
      proofOwnerUid: 'owner_real',
      callerUid: 'attacker_uid',
      decision: 'approved',
    });
    assert.equal(nonOwnerReview.ok, false);
    if (!nonOwnerReview.ok) assert.equal(nonOwnerReview.status, 403);

    const validReview = buildProofReviewUpdate({
      proofOwnerUid: 'owner_real',
      callerUid: 'owner_real',
      decision: 'approved',
      reviewNote: 'Mutasi valid',
      now: 123456,
    });
    assert.equal(validReview.ok, true);
    if (validReview.ok) {
      assert.equal(validReview.proofPatch.status, 'approved');
      assert.equal('paymentStatus' in validReview.proofPatch, false);
    }

    const noExplicitConfirm = buildExplicitOwnerPaymentStatusUpdate({
      callerUid: 'owner_real',
      hubOwnerUid: 'owner_real',
      sessionOwnerUid: 'owner_real',
      memberId: 'mem_1',
      nextStatus: 'manually_paid',
      explicitOwnerConfirmation: false,
    });
    assert.equal(noExplicitConfirm.ok, false);
    if (!noExplicitConfirm.ok) assert.equal(noExplicitConfirm.status, 400);

    const explicitConfirm = buildExplicitOwnerPaymentStatusUpdate({
      callerUid: 'owner_real',
      hubOwnerUid: 'owner_real',
      sessionOwnerUid: 'owner_real',
      memberId: 'mem_1',
      nextStatus: 'manually_paid',
      explicitOwnerConfirmation: true,
    });
    assert.equal(explicitConfirm.ok, true);
    if (explicitConfirm.ok) assert.equal(explicitConfirm.status, 'manually_paid');
  }

  console.log('ALL PAYMENT HUB SECURITY, JWT & INVARIANT TESTS PASSED.');
}

async function runPaymentHubResilienceTests() {
  const {
    withTimeout,
    formatPaymentHubError,
    buildPublicHubUrl,
    getConfiguredPublicHubOrigin,
    getOrCreatePendingShareToken,
    clearPendingShareToken,
    generateProofId,
    validateHubPayloadsLocally,
    buildHubAndDetailPayloads,
  } = await import('../services/paymentHubService');

  // 6. Pending shareToken & proofId formatting & deduplication
  const token1 = getOrCreatePendingShareToken('sess_dedup_1');
  const token2 = getOrCreatePendingShareToken('sess_dedup_1');
  assert.equal(token1, token2, 'Repeated attempts must reuse same pending shareToken');
  assert.match(token1, /^[A-Za-z0-9_-]{32,64}$/);
  clearPendingShareToken('sess_dedup_1');
  const token3 = getOrCreatePendingShareToken('sess_dedup_1');
  assert.notEqual(token1, token3, 'New token generated only after clearPendingShareToken');
  clearPendingShareToken('sess_dedup_1');

  const proofId = generateProofId();
  assert.match(proofId, /^prf_[A-Za-z0-9_-]{12,80}$/);

  // 7. Promise timeout guard rejects with deadline-exceeded instead of hanging forever
  await assert.rejects(
    withTimeout(new Promise(() => {}), 35, 'test pending promise'),
    (err: any) => err?.code === 'deadline-exceeded' && String(err?.message).includes('test pending promise')
  );

  // 8. Error formatting preserves Firestore / RTDB / Anonymous Auth codes
  const permErr = formatPaymentHubError(
    { code: 'permission-denied', message: 'Missing or insufficient permissions.' },
    'Menyimpan Payment Hub ke Firestore'
  );
  assert.equal(permErr.includes('permission-denied'), true);
  assert.equal(permErr.includes('Missing or insufficient permissions.'), true);

  const rtdbErr = formatPaymentHubError(
    { code: 'PERMISSION_DENIED', message: 'Permission denied at /hub_receipts' },
    'Realtime Database'
  );
  assert.equal(rtdbErr.includes('PERMISSION_DENIED'), true);

  const anonErr = formatPaymentHubError(
    { code: 'auth/operation-not-allowed', message: 'Anonymous sign-in disabled' },
    'Autentikasi pengunjung'
  );
  assert.equal(anonErr.includes('Anonymous Auth'), true);

  const rtdbNotFoundErr = formatPaymentHubError(
    {
      code: 'rtdb/not-found',
      message:
        'Firebase Realtime Database belum dibuat atau diaktifkan untuk project "gen-lang-client-0572992469" (HTTP 404 Not Found). Aktifkan di https://console.firebase.google.com/project/gen-lang-client-0572992469/database',
    },
    'Realtime Database'
  );
  assert.equal(rtdbNotFoundErr.includes('rtdb/not-found'), true);
  assert.equal(rtdbNotFoundErr.includes('console.firebase.google.com/project/gen-lang-client-0572992469/database'), true);
  assert.equal(rtdbNotFoundErr.startsWith('Realtime Database: '), true);

  // Avoid duplicate prefix when wrapping an already formatted error
  const noDupPrefix = formatPaymentHubError({ message: rtdbNotFoundErr }, 'Realtime Database');
  assert.equal(noDupPrefix.startsWith('Realtime Database: Realtime Database:'), false);

  // 9. Local Firestore payload pre-validator catches invalid fields and passes valid payloads
  const validShareToken = 'Tok3n_' + 'A'.repeat(30);
  const sampleHub: any = {
    shareToken: validShareToken,
    sessionId: 'sess_1',
    ownerUid: 'owner_1',
    sessionName: 'Makan Siang',
    date: '2026-11-21',
    currency: 'IDR',
    grandTotal: 100000,
    isActive: true,
    payerMemberId: 'mem_1',
    payerName: 'Adnan',
    membersSummary: [
      {
        memberId: 'mem_1',
        name: 'Adnan',
        color: '#4F46E5',
        finalTotal: 100000,
        paymentStatus: 'manually_paid',
        isPayer: true,
      },
    ],
    receiptsMeta: [
      {
        receiptId: 'rec_1',
        name: 'Struk 1',
        merchantName: 'Warung',
        date: '2026-11-21',
        grandTotal: 100000,
        hasImage: false,
      },
    ],
    bankAccounts: [
      {
        id: 'bank_1',
        bankName: 'BCA',
        accountNumber: '123456',
        accountHolder: 'Adnan',
      },
    ],
    eWallets: [],
    hasQris: false,
    createdAt: 1000,
    updatedAt: 2000,
  };
  const sampleDetails: any[] = [
    {
      shareToken: validShareToken,
      sessionId: 'sess_1',
      ownerUid: 'owner_1',
      memberId: 'mem_1',
      memberName: 'Adnan',
      color: '#4F46E5',
      isPayer: true,
      finalTotal: 100000,
      paymentStatus: 'manually_paid',
      receiptBreakdowns: [
        {
          receiptId: 'rec_1',
          receiptName: 'Struk 1',
          merchantName: 'Warung',
          items: [
            {
              itemId: 'itm_1',
              itemName: 'Nasi Goreng',
              quantity: 1,
              unitPrice: 100000,
              portions: 1,
              totalPortions: 1,
              amount: 100000,
              isShared: false,
              memberQuantity: 1,
            },
          ],
          itemSubtotal: 100000,
          taxShare: 0,
          serviceShare: 0,
          discountShare: 0,
          personalDiscount: 0,
          totalDiscount: 0,
          feeShare: 0,
          chargeShares: [],
          netTotal: 100000,
        },
      ],
      totalItemSubtotal: 100000,
      totalTax: 0,
      totalService: 0,
      totalDiscount: 0,
      totalFees: 0,
      updatedAt: 2000,
    },
  ];
  assert.deepEqual(validateHubPayloadsLocally(sampleHub, sampleDetails), []);
  const badHub = {
    ...sampleHub,
    bankAccounts: [{ id: 'b1', bankName: 'BCA', accountNumber: '123', accountHolder: '' }],
  };
  assert.equal(validateHubPayloadsLocally(badHub, sampleDetails).length > 0, true);
  const badDetail = [
    {
      ...sampleDetails[0],
      receiptBreakdowns: [
        {
          ...sampleDetails[0].receiptBreakdowns[0],
          items: [
            {
              ...sampleDetails[0].receiptBreakdowns[0].items[0],
              extraForbiddenField: true,
            },
          ],
        },
      ],
    },
  ];
  assert.equal(validateHubPayloadsLocally(sampleHub, badDetail).length > 0, true);

  // 10. Real buildHubAndDetailPayloads with 2 members, 1 receipt (including inline imageUrl on source session), banks=0, wallets=0, unset optional fields, -0 & UTF-8
  const twoMemberSession: any = {
    id: 'sess/real_2026',
    name: 'Makan Malam 🍜 ' + 'A'.repeat(210),
    location: '   ',
    date: '',
    currency: 'IDR',
    includeQris: false,
    bankAccounts: [],
    eWallets: [],
    selectedBankAccountIds: [],
    selectedEWalletIds: [],
    paymentStatuses: {},
    members: [
      { id: 'mem/1', name: 'Adnan 👑', color: '#4F46E5' },
      { id: 'mem_2', name: 'Budi', color: '#10B981' },
    ],
    receipts: [
      {
        id: 'rec_1',
        name: 'Struk Ramen',
        merchantName: 'Ichiran Ramen',
        date: '2026-11-22',
        grandTotal: 120000,
        imageUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
        hasReceiptImage: true,
        tax: 0,
        serviceCharge: 0,
        additionalFees: -0,
        discount: 0,
        items: [
          {
            id: 'itm_1',
            name: 'Ramen Special',
            quantity: 1,
            unitPrice: 70000,
            totalPrice: 70000,
            allocations: [{ memberId: 'mem/1', portions: 1 }],
          },
          {
            id: 'itm_2',
            name: 'Gyoza + Ocha',
            quantity: 2,
            unitPrice: 25000,
            totalPrice: 50000,
            allocations: [
              { memberId: 'mem/1', portions: 1 },
              { memberId: 'mem_2', portions: 1 },
            ],
          },
        ],
      },
    ],
    createdAt: 1700000000000,
    updatedAt: 1700000005000,
  };

  const built = buildHubAndDetailPayloads(
    twoMemberSession,
    'google_owner_uid_real',
    validShareToken,
    true,
    new Map([['rec_1', true]])
  );

  assert.deepEqual(validateHubPayloadsLocally(built.hubSummary, built.memberDetails), []);
  assert.equal(built.hubSummary.membersSummary.length, 2);
  assert.equal(built.memberDetails.length, 2);
  assert.equal(built.hubSummary.receiptsMeta.length, 1);
  assert.deepEqual(Object.keys(built.hubSummary.receiptsMeta[0]).sort(), [
    'date',
    'grandTotal',
    'hasImage',
    'merchantName',
    'name',
    'receiptId',
  ]);
  assert.equal(built.hubSummary.receiptsMeta[0].hasImage, true);
  assert.deepEqual(built.hubSummary.bankAccounts, []);
  assert.deepEqual(built.hubSummary.eWallets, []);
  // Unset optional keys MUST be omitted cleanly (never sent as explicit null)
  assert.equal('location' in built.hubSummary, false);
  assert.equal('payerMemberId' in built.hubSummary, false);
  assert.equal('payerName' in built.hubSummary, false);
  assert.equal('qrisMerchantName' in built.hubSummary, false);
  assert.equal('qrisPayload' in built.memberDetails[0], false);
  assert.equal('qrisPayload' in built.memberDetails[1], false);
  // IDs sanitized (no '/')
  assert.equal(built.hubSummary.sessionId.includes('/'), false);
  assert.equal(built.memberDetails[0].memberId.includes('/'), false);
  assert.equal(built.hubSummary.membersSummary[0].memberId, built.memberDetails[0].memberId);
  assert.equal(built.memberDetails[0].sessionId, built.hubSummary.sessionId);
  assert.equal(built.memberDetails[1].sessionId, built.hubSummary.sessionId);
  assert.equal(built.memberDetails[0].receiptBreakdowns.length, 1);
  assert.equal(built.memberDetails[0].receiptBreakdowns[0].items.length, 2);
  assert.equal(built.memberDetails[1].receiptBreakdowns.length, 1);
  assert.equal(built.memberDetails[1].receiptBreakdowns[0].items.length, 1);
  // No -0 anywhere
  assert.equal(Object.is(built.memberDetails[0].totalFees, -0), false);
  assert.equal(built.hubSummary.sessionName.length <= 200, true);
  assert.equal(built.hubSummary.date.length > 0 && built.hubSummary.date.length <= 40, true);

  // 11. Full session with optional metadata (location, payerMemberId, payerName, banks, wallets) passes local schema check
  const richSession: any = {
    ...twoMemberSession,
    id: 'sess_rich_2026',
    location: 'Senopati, Jakarta',
    payerMemberId: 'mem/1',
    bankAccounts: [
      { id: 'bank_1', bankName: 'BCA', accountNumber: '1234567890', accountHolder: 'Adnan', isDefault: true },
    ],
    eWallets: [
      { id: 'wal_1', walletType: 'GoPay', accountNumber: '08123456789', accountHolder: 'Adnan' },
    ],
    selectedBankAccountIds: ['bank_1'],
    selectedEWalletIds: ['wal_1'],
  };
  const builtRich = buildHubAndDetailPayloads(
    richSession,
    'google_owner_uid_real',
    validShareToken,
    true,
    new Map([['rec_1', false]])
  );
  assert.deepEqual(validateHubPayloadsLocally(builtRich.hubSummary, builtRich.memberDetails), []);
  assert.equal(builtRich.hubSummary.location, 'Senopati, Jakarta');
  assert.equal(builtRich.hubSummary.payerMemberId, 'mem_1');
  assert.equal(builtRich.hubSummary.payerName, 'Adnan 👑');
  assert.equal(builtRich.hubSummary.bankAccounts.length, 1);
  assert.equal(builtRich.hubSummary.eWallets.length, 1);

  // 12. Public Payment Hub routing & origin URL override checks (unauthenticated visitor isolation)
  const validRoute = detectPublicHubRoute(
    `https://example.run.app/?hub=${validShareToken}&member=mem_1`
  );
  assert.deepEqual(validRoute, {
    isPublicHubRoute: true,
    shareToken: validShareToken,
    memberId: 'mem_1',
  });
  // Even malformed or empty ?hub= MUST stay isolated in public hub route (never fall back to owner login)
  const malformedRoute = detectPublicHubRoute('https://example.run.app/?hub=bad_short');
  assert.equal(malformedRoute.isPublicHubRoute, true);
  assert.equal(malformedRoute.shareToken, 'bad_short');
  const emptyHubRoute = detectPublicHubRoute('https://example.run.app/?hub=');
  assert.equal(emptyHubRoute.isPublicHubRoute, true);
  assert.equal(emptyHubRoute.shareToken, '');
  const pathHubRoute = detectPublicHubRoute(`https://example.run.app/hub/${validShareToken}`);
  assert.equal(pathHubRoute.isPublicHubRoute, true);
  assert.equal(pathHubRoute.shareToken, validShareToken);
  const normalRoute = detectPublicHubRoute('https://example.run.app/');
  assert.equal(normalRoute.isPublicHubRoute, false);

  assert.equal(
    buildPublicHubUrl(validShareToken, 'https://ais-pre-abc.asia-southeast1.run.app/'),
    `https://ais-pre-abc.asia-southeast1.run.app/?hub=${validShareToken}`
  );

  // 13. Dual-role deployment helpers (AI Studio Owner vs Vercel Public Payment Hub)
  assert.equal(isAiStudioPreviewHost('ais-dev-abc123.asia-southeast1.run.app'), true);
  assert.equal(isAiStudioPreviewHost('ais-pre-abc123.asia-southeast1.run.app'), true);
  assert.equal(isAiStudioPreviewHost('nansplitbeta.vercel.app'), false);
  assert.equal(isAiStudioPreviewHost('localhost'), false);

  assert.equal(isPublicHubOnlyDeployment('nansplitbeta.vercel.app', ''), true);
  assert.equal(isPublicHubOnlyDeployment('custom-hub.example.com', 'true'), true);
  assert.equal(isPublicHubOnlyDeployment('ais-dev-abc123.asia-southeast1.run.app', ''), false);
  assert.equal(isPublicHubOnlyDeployment('localhost', ''), false);

  assert.equal(
    getConfiguredPublicHubOrigin('ais-dev-abc123.asia-southeast1.run.app', ''),
    DEFAULT_PUBLIC_HUB_ORIGIN
  );
  assert.equal(
    getConfiguredPublicHubOrigin('ais-pre-abc123.asia-southeast1.run.app', 'https://hub.example.com/'),
    'https://hub.example.com'
  );
  assert.equal(getConfiguredPublicHubOrigin('localhost', ''), null);

  assert.equal(
    extractShareTokenFromInput(`https://nansplitbeta.vercel.app/?hub=${validShareToken}&member=mem_1`),
    validShareToken
  );
  assert.equal(
    extractShareTokenFromInput(`https://nansplitbeta.vercel.app/hub/${validShareToken}`),
    validShareToken
  );
  assert.equal(extractShareTokenFromInput(validShareToken), validShareToken);

  console.log('ALL PAYMENT HUB RESILIENCE & DEDUP TESTS PASSED.');
}

runPaymentHubSecurityTests();
runPaymentHubResilienceTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
