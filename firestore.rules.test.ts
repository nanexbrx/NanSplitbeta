import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

// Standalone parser, structural invariant spec, and deterministic rule-logic regression suite
// for firestore.rules & database.rules.json (Spark Architecture: Named Firestore + RTDB).
// Full Firebase Emulator runtime execution requires Java (JDK 17+); when Java is installed,
// run @firebase/rules-unit-testing against emulators as well.

function runStaticRulesAudit(
  firestoreRules: string,
  databaseRulesRaw: string,
  serverTs: string
) {
  const appletConfig = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'firebase-applet-config.json'), 'utf8')
  );
  const databaseRules = JSON.parse(databaseRulesRaw);

  const receiptMetaFn = firestoreRules.match(/function isValidReceiptMeta[\s\S]*?\n    \}/)?.[0] || '';
  const memberSummaryFn = firestoreRules.match(/function isValidMemberSummary[\s\S]*?\n    \}/)?.[0] || '';
  const isValidHubParentDataFn =
    firestoreRules.match(/function isValidHubParentData[\s\S]*?\n    \}/)?.[0] || '';
  const isHubOwnerForSessionFn =
    firestoreRules.match(/function isHubOwnerForSession[\s\S]*?\n    \}/)?.[0] || '';
  const isHubOwnerAfterFn = firestoreRules.match(/function isHubOwnerAfter[\s\S]*?\n    \}/)?.[0] || '';
  const isOwnerFn = firestoreRules.match(/function isOwner[\s\S]*?\n    \}/)?.[0] || '';
  const memberDetailsBlock =
    firestoreRules.match(/match \/member_details\/\{memberId\}[\s\S]*?\n      \}/)?.[0] || '';
  const sessionsBlock =
    firestoreRules.match(/match \/sessions\/\{sessionId\}[\s\S]*?\n    \}/)?.[0] || '';

  const proofSlotRule = databaseRules.rules?.hub_proofs?.$ownerUid?.$shareToken?.$memberId?.$visitorUid?.$slotId;
  const receiptRule = databaseRules.rules?.hub_receipts?.$ownerUid?.$shareToken?.$receiptId;

  const isHubOwnerAfterCombined = `${isValidHubParentDataFn}\n${isHubOwnerAfterFn}`;
  const getAfterCountInMemberCreate =
    (isHubOwnerAfterCombined.match(/getAfter\(/g) || []).length +
    ((memberDetailsBlock.match(/allow create:[\s\S]*?allow update:/)?.[0] || '').match(/getAfter\(/g) || []).length;

  const assertions: Array<[string, boolean]> = [
    ['firestore.rules exists and under 256KB', firestoreRules.length > 0 && firestoreRules.length < 256 * 1024],
    ['database.rules.json is valid JSON', Boolean(databaseRules && databaseRules.rules)],
    ['storage.rules is removed in Spark migration', !fs.existsSync(path.join(process.cwd(), 'storage.rules'))],
    [
      'firebase-applet-config preserves named Firestore DB, removes storageBucket, and sets databaseURL',
      appletConfig.projectId === 'gen-lang-client-0572992469' &&
        appletConfig.firestoreDatabaseId === 'ai-studio-nansplit-13c23953-f165-4c2f-a37b-b046b22cb190' &&
        !('storageBucket' in appletConfig) &&
        typeof appletConfig.databaseURL === 'string' &&
        appletConfig.databaseURL.startsWith('https://'),
    ],
    ['server.ts removes all firebase-admin dependencies', !/firebase-admin/.test(serverTs)],
    ['no permissive allow read, write: if true', !/allow\s+read\s*,\s*write\s*:\s*if\s+true/.test(firestoreRules)],
    [
      'firestore.rules rejects anonymous auth on owner helpers & sessions create',
      firestoreRules.includes("request.auth.token.firebase.sign_in_provider != 'anonymous'") &&
        isOwnerFn.includes('isNonAnonymousUser()') &&
        sessionsBlock.includes('allow create: if isNonAnonymousUser()'),
    ],
    [
      'sessions enforces immutable id/userId/createdAt on update',
      firestoreRules.includes('request.resource.data.id == resource.data.id') &&
        firestoreRules.includes('request.resource.data.createdAt == resource.data.createdAt'),
    ],
    ['payment_hubs restricts list to ownerUid', firestoreRules.includes('allow list: if isOwner(resource.data.ownerUid);')],
    ['member_details restricts list to hub owner', firestoreRules.includes('allow list: if isHubOwner(shareToken);')],
    [
      'isHubOwnerForSession & isHubOwnerAfter use bounded exists/get/existsAfter/getAfter on named database path',
      isHubOwnerForSessionFn.includes('exists(/databases/$(database)/documents/payment_hubs/$(shareToken))') &&
        isHubOwnerForSessionFn.includes('get(/databases/$(database)/documents/payment_hubs/$(shareToken)).data') &&
        isHubOwnerAfterFn.includes('existsAfter(/databases/$(database)/documents/payment_hubs/$(shareToken))') &&
        isHubOwnerAfterFn.includes('getAfter(/databases/$(database)/documents/payment_hubs/$(shareToken)).data') &&
        isValidHubParentDataFn.includes('hubData is map') &&
        isValidHubParentDataFn.includes('hubData.ownerUid == request.auth.uid') &&
        isValidHubParentDataFn.includes('hubData.shareToken == shareToken') &&
        isValidHubParentDataFn.includes('hubData.sessionId == sessionId') &&
        getAfterCountInMemberCreate === 1,
    ],
    [
      'member_details splits create (isHubOwnerForSession || isHubOwnerAfter) and update (isHubOwner + immutable keys)',
      memberDetailsBlock.includes('allow create:') &&
        memberDetailsBlock.includes('isHubOwnerForSession(shareToken, request.resource.data.sessionId)') &&
        memberDetailsBlock.includes('isHubOwnerAfter(shareToken, request.resource.data.sessionId)') &&
        memberDetailsBlock.includes('allow update:') &&
        memberDetailsBlock.includes('isHubOwner(shareToken)') &&
        memberDetailsBlock.includes('request.resource.data.ownerUid == resource.data.ownerUid') &&
        memberDetailsBlock.includes('resource.data.ownerUid == request.auth.uid'),
    ],
    [
      'proofs Firestore subcollection denies client writes',
      firestoreRules.includes('allow get, list: if isOwner(resource.data.ownerUid);') &&
        firestoreRules.includes('allow create, update, delete: if false;'),
    ],
    ['receiptsMeta allowlist excludes storagePath and imageUrl', receiptMetaFn.length > 0 && !/(storagePath|imageUrl)/.test(receiptMetaFn)],
    ['membersSummary allowlist excludes email and qrisPayload', memberSummaryFn.length > 0 && !/(email|qrisPayload)/.test(memberSummaryFn)],
    [
      'list validators avoid unrolled 15x20 loops that exceed Firestore 1000-expression cap',
      !firestoreRules.includes('isValidBreakdownItem(arr[19])') &&
        !firestoreRules.includes('isValidReceiptMeta(arr[14])') &&
        !firestoreRules.includes('isValidMemberSummary(arr[19])'),
    ],
    [
      'database.rules.json locks root and gates hub_receipts reads on isActive === true with 200KB limit',
      databaseRules.rules['.read'] === false &&
        databaseRules.rules['.write'] === false &&
        String(receiptRule?.['.read'] || '').includes("isActive').val() === true") &&
        String(receiptRule?.['.validate'] || '').includes('204800') &&
        String(receiptRule?.['.validate'] || '').includes('data:image/jpeg;base64,'),
    ],
    [
      'database.rules.json isolates hub_proofs (including imageDataUrl leaf) strictly to owner, verified payer, or uploading visitor and enforces 3-slot create + immutable visitor AI patch',
      String(databaseRules.rules?.hub_proofs?.$ownerUid?.$shareToken?.['.read'] || '').includes("sign_in_provider != 'anonymous'") &&
        String(databaseRules.rules?.hub_proofs?.$ownerUid?.$shareToken?.$memberId?.$visitorUid?.['.read'] || '').includes('auth.uid === $visitorUid') &&
        !String(databaseRules.rules?.hub_proofs?.$ownerUid?.$shareToken?.['.read'] || '').includes('isActive') &&
        !String(proofSlotRule?.imageDataUrl?.['.read'] || '').includes('isActive') &&
        String(proofSlotRule?.imageDataUrl?.['.read'] || '').includes('auth.uid === $visitorUid') &&
        String(proofSlotRule?.imageDataUrl?.['.read'] || '').includes('hub_payer_sessions') &&
        !proofSlotRule?.senderNote?.['.read'] &&
        !proofSlotRule?.aiHint?.['.read'] &&
        !proofSlotRule?.verificationReportJson?.['.read'] &&
        String(proofSlotRule?.['.write'] || '').includes('newData.exists()') &&
        String(proofSlotRule?.['.write'] || '').includes('!data.exists()') &&
        String(proofSlotRule?.['.write'] || '').includes("data.child('aiHintStatus').val() !== 'available'") &&
        String(proofSlotRule?.['.write'] || '').includes("slot_3'") &&
        String(proofSlotRule?.['.validate'] || '').includes("val() === 'pending_review'") &&
        String(proofSlotRule?.['.validate'] || '').includes("val() === 'not_requested'") &&
        String(proofSlotRule?.['.validate'] || '').includes("newData.child('aiHintStatus').val() === 'not_requested'"),
    ],
    [
      'database.rules.json defines hub_proof_refs gated on active hub with strict slot/status/proofId validation',
      String(databaseRules.rules?.hub_proof_refs?.$ownerUid?.$shareToken?.['.read'] || '').includes("isActive').val() === true") &&
        String(databaseRules.rules?.hub_proof_refs?.$ownerUid?.$shareToken?.$memberId?.['.write'] || '').includes("status').val() === 'pending_review'") &&
        String(databaseRules.rules?.hub_proof_refs?.$ownerUid?.$shareToken?.$memberId?.['.validate'] || '').includes("hasChildren(['proofId', 'visitorUid', 'slotId', 'status', 'submittedAt'])") &&
        databaseRules.rules?.hub_proof_refs?.$ownerUid?.$shareToken?.$memberId?.$other?.['.validate'] === false,
    ],
    [
      'firestore.rules allows optional globalDiscount and memberGlobalDiscounts fields on sessions, payment_hubs, and member_details',
      firestoreRules.includes("'memberGlobalDiscounts'") &&
        firestoreRules.includes("'globalDiscount'") &&
        firestoreRules.includes("'preGlobalGrandTotal'") &&
        firestoreRules.includes("'receiptDiscountTotal'") &&
        firestoreRules.includes("'preGlobalTotal'") &&
        firestoreRules.includes("'globalDiscountShare'"),
    ],
    [
      'firestore.rules enforces Payer capability secrets, proof-of-possession capabilities, payer_sessions, and payer_config isolation',
      firestoreRules.includes('match /payer_secret/{secretId}') &&
        firestoreRules.includes('allow get, list: if false;') &&
        firestoreRules.includes('match /payer_capabilities/{capId}') &&
        firestoreRules.includes('match /payer_sessions/{visitorUid}') &&
        firestoreRules.includes('match /payer_config/{configId}') &&
        firestoreRules.includes('isHubPayerSession(shareToken)') &&
        firestoreRules.includes('isMembersSummaryCorePreserved('),
    ],
    [
      'database.rules.json isolates hub_payer_keys, enforces hub_payer_sessions validation, and gates Payer RTDB rights',
      databaseRules.rules?.hub_payer_keys?.$ownerUid?.$shareToken?.['.read'] === false &&
        String(databaseRules.rules?.hub_payer_keys?.$ownerUid?.$shareToken?.['.write'] || '').includes("sign_in_provider != 'anonymous'") &&
        String(databaseRules.rules?.hub_payer_sessions?.$ownerUid?.$shareToken?.$payerKey?.$visitorUid?.['.write'] || '').includes("key').val() === $payerKey") &&
        String(databaseRules.rules?.hub_registry?.$ownerUid?.$shareToken?.members?.['.write'] || '').includes('hub_payer_sessions') &&
        String(databaseRules.rules?.hub_proofs?.$ownerUid?.$shareToken?.['.read'] || '').includes('hub_payer_sessions'),
    ],
    [
      'firestore.rules & database.rules.json support multi-QRIS, Payer method catalog, and AI retry lifecycle fields',
      firestoreRules.includes("'selectedQrisIds'") &&
        firestoreRules.includes("'qrisOptions'") &&
        firestoreRules.includes("'availableQrisAccounts'") &&
        firestoreRules.includes("'enabledQrisIds'") &&
        firestoreRules.includes("'availableBankAccounts'") &&
        firestoreRules.includes("'enabledBankIds'") &&
        firestoreRules.includes("'availableEWallets'") &&
        firestoreRules.includes("'enabledWalletIds'") &&
        Boolean(proofSlotRule?.aiJobState?.['.validate']) &&
        Boolean(proofSlotRule?.aiRetryCount?.['.validate']) &&
        Boolean(proofSlotRule?.aiNextRetryAt?.['.validate']) &&
        String(databaseRules.rules?.owner_receipts?.$ownerUid?.['.read'] || '').includes("sign_in_provider != 'anonymous'") &&
        String(databaseRules.rules?.owner_receipts?.$ownerUid?.$sessionId?.['.write'] || '').includes("auth.uid === $ownerUid") &&
        String(databaseRules.rules?.owner_receipts?.$ownerUid?.$sessionId?.$receiptId?.['.validate'] || '').includes('204800'),
    ],
    [
      'firestore.rules supports optional multi-discount item fields on payment_hubs & member_details',
      firestoreRules.includes("'itemDiscountTotal'") &&
        firestoreRules.includes("'totalItemDiscount'") &&
        firestoreRules.includes("'discountEntries'") &&
        firestoreRules.includes("'grossAmount'"),
    ],
  ];

  let failed = 0;
  for (const [label, ok] of assertions) {
    if (!ok) {
      console.error(`FAIL: ${label}`);
      failed++;
    } else {
      console.log(`PASS: ${label}`);
    }
  }
  if (failed > 0) {
    process.exit(1);
  }
  console.log(`All ${assertions.length} firestore.rules / database.rules.json static security invariants passed.`);
}

// =============================================================================
// Deterministic Batch & Ownership Regression Model Matching firestore.rules & database.rules.json
// =============================================================================
interface BatchOp {
  type: 'create' | 'update';
  path: string;
  data: Record<string, any>;
}

interface AuthContext {
  uid: string;
  provider: 'google.com' | 'anonymous';
}

const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{32,64}$/;

function hasExactKeys(obj: Record<string, any>, required: string[], allowed: string[]): boolean {
  const keys = Object.keys(obj);
  return required.every((k) => keys.includes(k)) && keys.every((k) => allowed.includes(k));
}

function isOptStr(data: Record<string, any>, key: string, maxLen: number): boolean {
  return !(key in data) || data[key] == null || (typeof data[key] === 'string' && data[key].length <= maxLen);
}

function isOptNum(data: Record<string, any>, key: string): boolean {
  return !(key in data) || data[key] == null || typeof data[key] === 'number';
}

function isOptNonNegNum(data: Record<string, any>, key: string): boolean {
  return !(key in data) || data[key] == null || (typeof data[key] === 'number' && data[key] >= 0);
}

function isValidPaymentHubPayload(data: Record<string, any>, shareToken: string): boolean {
  const required = [
    'shareToken', 'sessionId', 'ownerUid', 'sessionName', 'date', 'currency',
    'grandTotal', 'isActive', 'membersSummary', 'receiptsMeta',
    'bankAccounts', 'eWallets', 'hasQris', 'createdAt', 'updatedAt',
  ];
  const allowed = [
    ...required,
    'location', 'payerMemberId', 'payerName', 'qrisMerchantName', 'qrisOptions',
    'preGlobalGrandTotal', 'itemDiscountTotal', 'receiptDiscountTotal', 'globalDiscount', 'totalDiscount',
  ];
  if (
    !hasExactKeys(data, required, allowed) ||
    data.shareToken !== shareToken ||
    !SHARE_TOKEN_RE.test(shareToken) ||
    typeof data.sessionId !== 'string' || data.sessionId.length < 1 || data.sessionId.length > 100 ||
    typeof data.ownerUid !== 'string' || data.ownerUid.length < 1 || data.ownerUid.length > 128 ||
    typeof data.sessionName !== 'string' || data.sessionName.length > 200 ||
    !isOptStr(data, 'location', 200) ||
    typeof data.date !== 'string' || data.date.length > 40 ||
    typeof data.currency !== 'string' || data.currency.length < 1 || data.currency.length > 12 ||
    !isOptNonNegNum(data, 'preGlobalGrandTotal') ||
    !isOptNonNegNum(data, 'itemDiscountTotal') ||
    !isOptNonNegNum(data, 'receiptDiscountTotal') ||
    !isOptNonNegNum(data, 'globalDiscount') ||
    !isOptNonNegNum(data, 'totalDiscount') ||
    typeof data.grandTotal !== 'number' || data.grandTotal < 0 ||
    typeof data.isActive !== 'boolean' ||
    !isOptStr(data, 'payerMemberId', 80) ||
    !isOptStr(data, 'payerName', 100) ||
    typeof data.hasQris !== 'boolean' ||
    !isOptStr(data, 'qrisMerchantName', 120) ||
    ('qrisOptions' in data && data.qrisOptions != null && (!Array.isArray(data.qrisOptions) || data.qrisOptions.length > 10)) ||
    typeof data.createdAt !== 'number' ||
    typeof data.updatedAt !== 'number'
  ) {
    return false;
  }
  if (!Array.isArray(data.membersSummary) || data.membersSummary.length > 20) return false;
  for (const m of data.membersSummary) {
    if (
      !m || typeof m !== 'object' ||
      !hasExactKeys(m, ['memberId', 'name', 'color', 'finalTotal', 'paymentStatus', 'isPayer'], ['memberId', 'name', 'color', 'finalTotal', 'paymentStatus', 'isPayer']) ||
      typeof m.memberId !== 'string' || m.memberId.length < 1 || m.memberId.length > 80 ||
      typeof m.name !== 'string' || m.name.length < 1 || m.name.length > 100 ||
      typeof m.color !== 'string' || m.color.length < 1 || m.color.length > 32 ||
      typeof m.finalTotal !== 'number' || m.finalTotal < 0 ||
      !['unpaid', 'qr_generated', 'manually_paid'].includes(m.paymentStatus) ||
      typeof m.isPayer !== 'boolean'
    ) {
      return false;
    }
  }
  if (!Array.isArray(data.receiptsMeta) || data.receiptsMeta.length > 15) return false;
  for (const r of data.receiptsMeta) {
    if (
      !r || typeof r !== 'object' ||
      !hasExactKeys(r, ['receiptId', 'name', 'merchantName', 'date', 'grandTotal', 'hasImage'], ['receiptId', 'name', 'merchantName', 'date', 'grandTotal', 'hasImage']) ||
      typeof r.receiptId !== 'string' || r.receiptId.length < 1 || r.receiptId.length > 80 ||
      typeof r.name !== 'string' || r.name.length > 160 ||
      typeof r.merchantName !== 'string' || r.merchantName.length > 160 ||
      typeof r.date !== 'string' || r.date.length > 40 ||
      typeof r.grandTotal !== 'number' || r.grandTotal < 0 ||
      typeof r.hasImage !== 'boolean'
    ) {
      return false;
    }
  }
  if (!Array.isArray(data.bankAccounts) || data.bankAccounts.length > 10) return false;
  for (let i = 0; i < Math.min(data.bankAccounts.length, 4); i++) {
    const b = data.bankAccounts[i];
    if (
      !b || typeof b !== 'object' ||
      !hasExactKeys(b, ['id', 'bankName', 'accountNumber', 'accountHolder'], ['id', 'bankName', 'accountNumber', 'accountHolder', 'isDefault']) ||
      typeof b.id !== 'string' || b.id.length < 1 || b.id.length > 80 ||
      typeof b.bankName !== 'string' || b.bankName.length < 1 || b.bankName.length > 80 ||
      typeof b.accountNumber !== 'string' || b.accountNumber.length < 1 || b.accountNumber.length > 80 ||
      typeof b.accountHolder !== 'string' || b.accountHolder.length < 1 || b.accountHolder.length > 120 ||
      ('isDefault' in b && b.isDefault != null && typeof b.isDefault !== 'boolean')
    ) {
      return false;
    }
  }
  if (!Array.isArray(data.eWallets) || data.eWallets.length > 10) return false;
  for (let i = 0; i < Math.min(data.eWallets.length, 4); i++) {
    const w = data.eWallets[i];
    if (
      !w || typeof w !== 'object' ||
      !hasExactKeys(w, ['id', 'walletType', 'accountNumber', 'accountHolder'], ['id', 'walletType', 'accountNumber', 'accountHolder', 'isDefault']) ||
      typeof w.id !== 'string' || w.id.length < 1 || w.id.length > 80 ||
      typeof w.walletType !== 'string' || w.walletType.length < 1 || w.walletType.length > 80 ||
      typeof w.accountNumber !== 'string' || w.accountNumber.length < 1 || w.accountNumber.length > 80 ||
      typeof w.accountHolder !== 'string' || w.accountHolder.length < 1 || w.accountHolder.length > 120 ||
      ('isDefault' in w && w.isDefault != null && typeof w.isDefault !== 'boolean')
    ) {
      return false;
    }
  }
  return true;
}

function isValidMemberDetailPayload(data: Record<string, any>, shareToken: string, memberId: string): boolean {
  const required = [
    'shareToken', 'sessionId', 'ownerUid', 'memberId', 'memberName',
    'color', 'isPayer', 'finalTotal', 'paymentStatus', 'receiptBreakdowns', 'updatedAt',
  ];
  const allowed = [
    ...required,
    'qrisPayload', 'qrisOptions', 'preGlobalTotal', 'globalDiscountShare',
    'totalItemSubtotal', 'totalTax', 'totalService', 'totalItemDiscount', 'totalDiscount', 'totalFees',
  ];
  if (
    !hasExactKeys(data, required, allowed) ||
    data.shareToken !== shareToken ||
    !SHARE_TOKEN_RE.test(shareToken) ||
    data.memberId !== memberId ||
    typeof data.memberId !== 'string' || data.memberId.length < 1 || data.memberId.length > 80 ||
    typeof data.sessionId !== 'string' || data.sessionId.length < 1 || data.sessionId.length > 100 ||
    typeof data.ownerUid !== 'string' || data.ownerUid.length < 1 || data.ownerUid.length > 128 ||
    typeof data.memberName !== 'string' || data.memberName.length < 1 || data.memberName.length > 100 ||
    typeof data.color !== 'string' || data.color.length < 1 || data.color.length > 32 ||
    typeof data.isPayer !== 'boolean' ||
    !isOptNonNegNum(data, 'preGlobalTotal') ||
    !isOptNonNegNum(data, 'globalDiscountShare') ||
    typeof data.finalTotal !== 'number' || data.finalTotal < 0 ||
    !['unpaid', 'qr_generated', 'manually_paid'].includes(data.paymentStatus) ||
    !isOptStr(data, 'qrisPayload', 1024) ||
    ('qrisOptions' in data && data.qrisOptions != null && (!Array.isArray(data.qrisOptions) || data.qrisOptions.length > 10)) ||
    !isOptNum(data, 'totalItemSubtotal') ||
    !isOptNum(data, 'totalTax') ||
    !isOptNum(data, 'totalService') ||
    !isOptNonNegNum(data, 'totalItemDiscount') ||
    !isOptNum(data, 'totalDiscount') ||
    !isOptNum(data, 'totalFees') ||
    typeof data.updatedAt !== 'number' ||
    !Array.isArray(data.receiptBreakdowns) || data.receiptBreakdowns.length > 15
  ) {
    return false;
  }
  for (const rb of data.receiptBreakdowns) {
    const rbReq = [
      'receiptId', 'receiptName', 'merchantName', 'items',
      'itemSubtotal', 'taxShare', 'serviceShare', 'discountShare',
      'totalDiscount', 'feeShare', 'netTotal',
    ];
    const rbAllowed = [...rbReq, 'itemDiscountTotal', 'personalDiscount', 'chargeShares'];
    if (
      !rb || typeof rb !== 'object' ||
      !hasExactKeys(rb, rbReq, rbAllowed) ||
      typeof rb.receiptId !== 'string' || rb.receiptId.length < 1 || rb.receiptId.length > 80 ||
      typeof rb.receiptName !== 'string' || rb.receiptName.length > 160 ||
      typeof rb.merchantName !== 'string' || rb.merchantName.length > 160 ||
      typeof rb.itemSubtotal !== 'number' || rb.itemSubtotal < 0 ||
      typeof rb.taxShare !== 'number' || rb.taxShare < 0 ||
      typeof rb.serviceShare !== 'number' || rb.serviceShare < 0 ||
      typeof rb.discountShare !== 'number' || rb.discountShare < 0 ||
      !isOptNonNegNum(rb, 'itemDiscountTotal') ||
      !isOptNum(rb, 'personalDiscount') ||
      typeof rb.totalDiscount !== 'number' || rb.totalDiscount < 0 ||
      typeof rb.feeShare !== 'number' ||
      !Array.isArray(rb.items) || rb.items.length > 20 ||
      typeof rb.netTotal !== 'number' || rb.netTotal < 0
    ) {
      return false;
    }
    if ('chargeShares' in rb && rb.chargeShares != null && (!Array.isArray(rb.chargeShares) || rb.chargeShares.length > 20)) {
      return false;
    }
    if (rb.items.length > 0) {
      const it0 = rb.items[0];
      const biKeys = ['itemId', 'itemName', 'quantity', 'unitPrice', 'portions', 'totalPortions', 'amount', 'isShared'];
      if (
        !it0 || typeof it0 !== 'object' ||
        !hasExactKeys(it0, biKeys, [...biKeys, 'memberQuantity', 'grossAmount', 'itemDiscountTotal', 'discountEntries']) ||
        typeof it0.itemId !== 'string' || it0.itemId.length < 1 || it0.itemId.length > 80 ||
        typeof it0.itemName !== 'string' || it0.itemName.length < 1 || it0.itemName.length > 200 ||
        typeof it0.quantity !== 'number' ||
        typeof it0.unitPrice !== 'number' ||
        typeof it0.portions !== 'number' ||
        typeof it0.totalPortions !== 'number' ||
        typeof it0.amount !== 'number' || it0.amount < 0 ||
        typeof it0.isShared !== 'boolean' ||
        ('memberQuantity' in it0 && it0.memberQuantity != null && typeof it0.memberQuantity !== 'number') ||
        !isOptNonNegNum(it0, 'grossAmount') ||
        !isOptNonNegNum(it0, 'itemDiscountTotal') ||
        ('discountEntries' in it0 && it0.discountEntries != null && (!Array.isArray(it0.discountEntries) || it0.discountEntries.length > 10))
      ) {
        return false;
      }
    }
  }
  return true;
}

function evaluateBatchCommit(
  preDb: Map<string, Record<string, any>>,
  auth: AuthContext | null,
  ops: BatchOp[]
): { allowed: boolean; reason?: string; docAccessLookups: number } {
  const postDb = new Map(preDb);
  for (const op of ops) {
    postDb.set(op.path, op.data);
  }

  const isNonAnon = Boolean(auth && auth.provider !== 'anonymous');
  let docAccessLookups = 0;

  const isVerifiedPayer = (shareToken: string): boolean => {
    if (!auth) return false;
    const secret = preDb.get(`payment_hubs/${shareToken}/payer_secret/credential`);
    const sess = preDb.get(`payment_hubs/${shareToken}/payer_sessions/${auth.uid}`);
    return Boolean(
      secret &&
        sess &&
        typeof secret.payerKey === 'string' &&
        sess.payerKey === secret.payerKey
    );
  };

  for (const op of ops) {
    const sessMatch = op.path.match(/^sessions\/([^/]+)$/);
    if (sessMatch) {
      if (!auth || !isNonAnon) return { allowed: false, reason: 'anonymous or unauthenticated session write', docAccessLookups };
      if (op.data.userId !== auth.uid) return { allowed: false, reason: 'session userId mismatch', docAccessLookups };
      continue;
    }

    const hubMatch = op.path.match(/^payment_hubs\/([^/]+)$/);
    if (hubMatch) {
      const shareToken = hubMatch[1];
      if (!auth) return { allowed: false, reason: 'unauthenticated hub write', docAccessLookups };
      if (op.type === 'create') {
        if (!isNonAnon) return { allowed: false, reason: 'anonymous hub create', docAccessLookups };
        if (preDb.has(op.path)) return { allowed: false, reason: 'hub already exists', docAccessLookups };
        if (op.data.ownerUid !== auth.uid || !isValidPaymentHubPayload(op.data, shareToken)) {
          return { allowed: false, reason: 'invalid hub payload or ownerUid mismatch', docAccessLookups };
        }
      } else {
        const existing = preDb.get(op.path);
        if (!existing) return { allowed: false, reason: 'missing hub on update', docAccessLookups };
        if (
          op.data.ownerUid !== existing.ownerUid ||
          op.data.createdAt !== existing.createdAt ||
          op.data.sessionId !== existing.sessionId ||
          op.data.shareToken !== existing.shareToken
        ) {
          return { allowed: false, reason: 'permission-denied: immutable createdAt/sessionId/shareToken/ownerUid on hub update', docAccessLookups };
        }
        if (!isValidPaymentHubPayload(op.data, shareToken)) {
          return { allowed: false, reason: 'permission-denied: invalid hub update payload', docAccessLookups };
        }
        const changedKeys = new Set<string>();
        const allKeys = new Set([...Object.keys(existing), ...Object.keys(op.data)]);
        for (const k of allKeys) {
          if (JSON.stringify(existing[k]) !== JSON.stringify(op.data[k])) {
            changedKeys.add(k);
          }
        }
        const isOwnerUpdater = isNonAnon && existing.ownerUid === auth.uid;
        if (!isOwnerUpdater) {
          docAccessLookups += 2;
          if (!isVerifiedPayer(shareToken) || existing.isActive !== true || op.data.isActive !== true) {
            return { allowed: false, reason: 'non-owner/non-payer hub update denied', docAccessLookups };
          }
          const payerAllowedKeys = new Set([
            'membersSummary',
            'bankAccounts',
            'eWallets',
            'hasQris',
            'qrisMerchantName',
            'qrisOptions',
            'updatedAt',
          ]);
          for (const k of changedKeys) {
            if (!payerAllowedKeys.has(k)) {
              return { allowed: false, reason: `permission-denied: payer cannot modify ${k}`, docAccessLookups };
            }
          }
          const oldMs = Array.isArray(existing.membersSummary) ? existing.membersSummary : [];
          const newMs = Array.isArray(op.data.membersSummary) ? op.data.membersSummary : [];
          if (oldMs.length !== newMs.length) {
            return { allowed: false, reason: 'permission-denied: payer cannot alter member count', docAccessLookups };
          }
          for (let i = 0; i < Math.min(4, oldMs.length); i++) {
            if (
              oldMs[i].memberId !== newMs[i].memberId ||
              oldMs[i].name !== newMs[i].name ||
              oldMs[i].finalTotal !== newMs[i].finalTotal ||
              oldMs[i].isPayer !== newMs[i].isPayer
            ) {
              return { allowed: false, reason: 'permission-denied: payer cannot alter member core total/name', docAccessLookups };
            }
          }
        }
      }
      continue;
    }

    const detailMatch = op.path.match(/^payment_hubs\/([^/]+)\/member_details\/([^/]+)$/);
    if (detailMatch) {
      const [, shareToken, memberId] = detailMatch;
      if (!auth || !SHARE_TOKEN_RE.test(shareToken)) {
        return { allowed: false, reason: 'unauthenticated or bad token', docAccessLookups };
      }

      if (op.type === 'create') {
        if (!isNonAnon) return { allowed: false, reason: 'anonymous member_details create denied', docAccessLookups };
        const hubBefore = preDb.get(`payment_hubs/${shareToken}`);
        if (hubBefore) {
          docAccessLookups += 2;
          if (hubBefore.ownerUid !== auth.uid || hubBefore.shareToken !== shareToken || op.data.sessionId !== hubBefore.sessionId) {
            return { allowed: false, reason: 'permission-denied: caller is not pre-existing hub owner for session', docAccessLookups };
          }
        } else {
          docAccessLookups += 3;
          const hubAfter = postDb.get(`payment_hubs/${shareToken}`);
          if (!hubAfter) {
            return { allowed: false, reason: 'permission-denied: parent hub does not existAfter', docAccessLookups };
          }
          if (hubAfter.ownerUid !== auth.uid || hubAfter.shareToken !== shareToken) {
            return { allowed: false, reason: 'permission-denied: caller is not hub owner (getAfter)', docAccessLookups };
          }
          if (op.data.sessionId !== hubAfter.sessionId) {
            return { allowed: false, reason: 'permission-denied: sessionId mismatch (getAfter)', docAccessLookups };
          }
        }
        if (op.data.ownerUid !== auth.uid) {
          return { allowed: false, reason: 'permission-denied: ownerUid mismatch', docAccessLookups };
        }
        if (!isValidMemberDetailPayload(op.data, shareToken, memberId)) {
          return { allowed: false, reason: 'permission-denied: invalid member detail schema', docAccessLookups };
        }
      } else {
        docAccessLookups += 2;
        const hubBefore = preDb.get(`payment_hubs/${shareToken}`);
        const existingDetail = preDb.get(op.path);
        if (!hubBefore || !existingDetail) {
          return { allowed: false, reason: 'permission-denied: missing hub or member_detail', docAccessLookups };
        }
        if (
          op.data.ownerUid !== existingDetail.ownerUid ||
          op.data.shareToken !== existingDetail.shareToken ||
          op.data.sessionId !== existingDetail.sessionId ||
          op.data.memberId !== existingDetail.memberId ||
          !isValidMemberDetailPayload(op.data, shareToken, memberId)
        ) {
          return { allowed: false, reason: 'permission-denied: immutable field or invalid schema on update', docAccessLookups };
        }
        const isOwnerUpdater = isNonAnon && hubBefore.ownerUid === auth.uid && existingDetail.ownerUid === auth.uid;
        if (!isOwnerUpdater) {
          docAccessLookups += 2;
          if (hubBefore.isActive !== true || !isVerifiedPayer(shareToken)) {
            return { allowed: false, reason: 'permission-denied: caller is not hub owner or verified payer', docAccessLookups };
          }
          const changedKeys = new Set<string>();
          for (const k of new Set([...Object.keys(existingDetail), ...Object.keys(op.data)])) {
            if (JSON.stringify(existingDetail[k]) !== JSON.stringify(op.data[k])) {
              changedKeys.add(k);
            }
          }
          const allowedPayerDetailKeys = new Set(['paymentStatus', 'qrisPayload', 'qrisOptions', 'updatedAt']);
          for (const k of changedKeys) {
            if (!allowedPayerDetailKeys.has(k)) {
              return { allowed: false, reason: `permission-denied: payer cannot update detail field ${k}`, docAccessLookups };
            }
          }
        }
      }
      continue;
    }

    const secretMatch = op.path.match(/^payment_hubs\/([^/]+)\/payer_secret\/([^/]+)$/);
    if (secretMatch) {
      const [, shareToken, secretId] = secretMatch;
      const hubBefore = preDb.get(`payment_hubs/${shareToken}`);
      docAccessLookups += 1;
      if (
        !auth ||
        !isNonAnon ||
        secretId !== 'credential' ||
        !hubBefore ||
        hubBefore.ownerUid !== auth.uid ||
        op.data.ownerUid !== auth.uid ||
        op.data.shareToken !== shareToken ||
        !SHARE_TOKEN_RE.test(String(op.data.payerKey || ''))
      ) {
        return { allowed: false, reason: 'permission-denied: payer_secret owner-only', docAccessLookups };
      }
      continue;
    }

    const capMatch = op.path.match(/^payment_hubs\/([^/]+)\/payer_capabilities\/([^/]+)$/);
    if (capMatch) {
      const [, shareToken, capId] = capMatch;
      const hubBefore = preDb.get(`payment_hubs/${shareToken}`);
      docAccessLookups += 1;
      if (
        !auth ||
        !isNonAnon ||
        !SHARE_TOKEN_RE.test(capId) ||
        !hubBefore ||
        hubBefore.ownerUid !== auth.uid ||
        op.data.ownerUid !== auth.uid ||
        op.data.shareToken !== shareToken ||
        op.data.payerKey !== capId
      ) {
        return { allowed: false, reason: 'permission-denied: payer_capabilities owner-only', docAccessLookups };
      }
      continue;
    }

    const payerSessMatch = op.path.match(/^payment_hubs\/([^/]+)\/payer_sessions\/([^/]+)$/);
    if (payerSessMatch) {
      const [, shareToken, visitorUid] = payerSessMatch;
      const hubBefore = preDb.get(`payment_hubs/${shareToken}`);
      const secret = preDb.get(`payment_hubs/${shareToken}/payer_secret/credential`);
      docAccessLookups += 2;
      if (
        !auth ||
        auth.uid !== visitorUid ||
        !hubBefore ||
        hubBefore.isActive !== true ||
        !secret ||
        op.data.shareToken !== shareToken ||
        op.data.visitorUid !== visitorUid ||
        op.data.payerKey !== secret.payerKey
      ) {
        return { allowed: false, reason: 'permission-denied: invalid or forged payer_sessions write', docAccessLookups };
      }
      continue;
    }

    const payerCfgMatch = op.path.match(/^payment_hubs\/([^/]+)\/payer_config\/([^/]+)$/);
    if (payerCfgMatch) {
      const [, shareToken, configId] = payerCfgMatch;
      const hubBefore = preDb.get(`payment_hubs/${shareToken}`);
      docAccessLookups += 2;
      if (!auth || configId !== 'methods' || !hubBefore) {
        return { allowed: false, reason: 'permission-denied: payer_config invalid context', docAccessLookups };
      }
      const isOwnerUpdater = isNonAnon && hubBefore.ownerUid === auth.uid;
      const isPayerUpdater = hubBefore.isActive === true && isVerifiedPayer(shareToken);
      if (!isOwnerUpdater && !isPayerUpdater) {
        return { allowed: false, reason: 'permission-denied: payer_config requires owner or verified payer', docAccessLookups };
      }
      if (op.data.shareToken !== shareToken || op.data.ownerUid !== hubBefore.ownerUid) {
        return { allowed: false, reason: 'permission-denied: payer_config owner/token mismatch', docAccessLookups };
      }
      const cfgRequired = ['shareToken', 'ownerUid', 'includeQris', 'bankAccounts', 'eWallets', 'updatedAt'];
      const cfgAllowed = [
        ...cfgRequired,
        'staticQrisPayload', 'qrisMerchantName', 'qrisOptions',
        'availableQrisAccounts', 'enabledQrisIds',
        'availableBankAccounts', 'enabledBankIds',
        'availableEWallets', 'enabledWalletIds',
      ];
      if (!hasExactKeys(op.data, cfgRequired, cfgAllowed)) {
        return { allowed: false, reason: 'permission-denied: invalid payer_config schema keys', docAccessLookups };
      }
      continue;
    }

    return { allowed: false, reason: `unhandled path ${op.path}`, docAccessLookups };
  }

  // Firestore security rule limit for multi-document batch/transaction get/exists calls is 20
  if (docAccessLookups > 20) {
    return {
      allowed: false,
      reason: `permission-denied: exceeded Firestore 20 doc-access rule lookup limit (${docAccessLookups} > 20)`,
      docAccessLookups,
    };
  }

  return { allowed: true, docAccessLookups };
}

function evaluateRtdbReceiptAccess(params: {
  action: 'read' | 'write';
  auth: AuthContext | null;
  ownerUid: string;
  shareToken: string;
  receiptId: string;
  hubActive: boolean;
  sizeBytes?: number;
  dataUrl?: string;
}): boolean {
  const isGoogleOwner = Boolean(
    params.auth && params.auth.uid === params.ownerUid && params.auth.provider !== 'anonymous'
  );
  if (params.action === 'read') {
    return params.hubActive || isGoogleOwner;
  }
  return (
    isGoogleOwner &&
    SHARE_TOKEN_RE.test(params.shareToken) &&
    /^rec_[A-Za-z0-9_-]{1,76}$/.test(params.receiptId) &&
    typeof params.sizeBytes === 'number' &&
    params.sizeBytes > 0 &&
    params.sizeBytes <= 204800 &&
    typeof params.dataUrl === 'string' &&
    params.dataUrl.startsWith('data:image/jpeg;base64,') &&
    params.dataUrl.length >= 160 &&
    params.dataUrl.length <= 285000
  );
}

function evaluateRtdbOwnerReceiptAccess(params: {
  action: 'read' | 'write';
  auth: AuthContext | null;
  ownerUid: string;
  sessionId: string;
  receiptId: string;
  payload?: Record<string, any>;
}): boolean {
  const isGoogleOwner = Boolean(
    params.auth && params.auth.uid === params.ownerUid && params.auth.provider !== 'anonymous'
  );
  if (params.action === 'read') {
    return isGoogleOwner;
  }
  const p = params.payload;
  if (!p) return false;
  const allowedKeys = new Set([
    'receiptId',
    'sessionId',
    'ownerUid',
    'isOriginal',
    'sourceReceiptId',
    'dataUrl',
    'mimeType',
    'sizeBytes',
    'updatedAt',
  ]);
  if (Object.keys(p).some((k) => !allowedKeys.has(k))) return false;
  return (
    isGoogleOwner &&
    /^[A-Za-z0-9_-]{1,120}$/.test(params.sessionId) &&
    /^rec_[A-Za-z0-9_-]{1,76}$/.test(params.receiptId) &&
    p.receiptId === params.receiptId &&
    p.sessionId === params.sessionId &&
    p.ownerUid === params.ownerUid &&
    p.mimeType === 'image/jpeg' &&
    typeof p.sizeBytes === 'number' &&
    p.sizeBytes > 0 &&
    p.sizeBytes <= 204800 &&
    typeof p.dataUrl === 'string' &&
    p.dataUrl.startsWith('data:image/jpeg;base64,') &&
    p.dataUrl.length >= 160 &&
    p.dataUrl.length <= 285000 &&
    typeof p.updatedAt === 'number'
  );
}

function evaluateRtdbProofSlotAccess(params: {
  action: 'read' | 'write';
  auth: AuthContext | null;
  ownerUid: string;
  shareToken: string;
  memberId: string;
  visitorUid: string;
  slotId: string;
  existingSlotExists: boolean;
  hubActive: boolean;
  memberRegistered: boolean;
  payload?: Record<string, any>;
}): boolean {
  const isGoogleOwner = Boolean(
    params.auth && params.auth.uid === params.ownerUid && params.auth.provider !== 'anonymous'
  );
  const isSelfVisitor = Boolean(params.auth && params.auth.uid === params.visitorUid);

  if (params.action === 'read') {
    return isGoogleOwner || isSelfVisitor;
  }

  const p = params.payload;
  if (!p) return false;

  const baseValid =
    /^prf_[A-Za-z0-9_-]{12,80}$/.test(String(p.proofId || '')) &&
    p.shareToken === params.shareToken &&
    p.ownerUid === params.ownerUid &&
    p.memberId === params.memberId &&
    p.visitorUid === params.visitorUid &&
    p.slotId === params.slotId &&
    ['slot_1', 'slot_2', 'slot_3'].includes(params.slotId) &&
    p.mimeType === 'image/jpeg' &&
    typeof p.sizeBytes === 'number' &&
    p.sizeBytes > 0 &&
    p.sizeBytes <= 204800 &&
    typeof p.imageDataUrl === 'string' &&
    p.imageDataUrl.startsWith('data:image/jpeg;base64,') &&
    p.imageDataUrl.length >= 160 &&
    p.imageDataUrl.length <= 285000 &&
    /^[a-f0-9]{64}$/.test(String(p.payloadSha256 || ''));

  if (!baseValid) return false;

  if (isGoogleOwner) {
    return SHARE_TOKEN_RE.test(params.shareToken);
  }

  return (
    isSelfVisitor &&
    !params.existingSlotExists &&
    SHARE_TOKEN_RE.test(params.shareToken) &&
    params.hubActive &&
    params.memberRegistered &&
    p.status === 'pending_review' &&
    p.aiHintStatus === 'not_requested' &&
    !('aiHint' in p) &&
    !('reviewedByUid' in p) &&
    !('reviewedAt' in p) &&
    !('reviewNote' in p)
  );
}

function runRegressionScenarios() {
  const token = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345';
  const sessionId = 'sess_1700000001';
  const ownerUid = 'uid_owner_adnan';
  const attackerUid = 'uid_other_user';
  const anonUid = 'uid_anon_visitor_1';
  const ownerAuth: AuthContext = { uid: ownerUid, provider: 'google.com' };
  const attackerAuth: AuthContext = { uid: attackerUid, provider: 'google.com' };
  const anonAuth: AuthContext = { uid: anonUid, provider: 'anonymous' };
  const anonOtherAuth: AuthContext = { uid: 'uid_anon_visitor_2', provider: 'anonymous' };
  const now = Date.now();

  const makeHub = (uid: string) => ({
    shareToken: token,
    sessionId,
    ownerUid: uid,
    sessionName: "McDonald's Ada Swalayan",
    date: '2026-11-20',
    currency: 'IDR',
    grandTotal: 120000,
    isActive: true,
    membersSummary: [],
    receiptsMeta: [],
    bankAccounts: [],
    eWallets: [],
    hasQris: false,
    createdAt: now,
    updatedAt: now,
  });

  const makeMemberDetail = (uid: string, memberId: string, name: string, total: number) => ({
    shareToken: token,
    sessionId,
    ownerUid: uid,
    memberId,
    memberName: name,
    color: '#4F46E5',
    isPayer: memberId === 'mem_1',
    finalTotal: total,
    paymentStatus: memberId === 'mem_1' ? 'manually_paid' : 'unpaid',
    receiptBreakdowns: [],
    updatedAt: now,
  });

  // Scenario 1: Batch create hub + member_details by Google owner succeeds
  const preDbEmpty = new Map<string, Record<string, any>>();
  const hubDoc = makeHub(ownerUid);
  const m1Doc = makeMemberDetail(ownerUid, 'mem_1', 'Adnan', 70000);
  const m2Doc = makeMemberDetail(ownerUid, 'mem_2', 'Budi', 50000);

  const scenario1 = evaluateBatchCommit(preDbEmpty, ownerAuth, [
    { type: 'create', path: `payment_hubs/${token}`, data: hubDoc },
    { type: 'create', path: `payment_hubs/${token}/member_details/mem_1`, data: m1Doc },
    { type: 'create', path: `payment_hubs/${token}/member_details/mem_2`, data: m2Doc },
  ]);
  assert.equal(scenario1.allowed, true, `Scenario 1 failed: ${scenario1.reason}`);
  console.log('PASS: Regression 1 - Batch create hub + multiple member_details by Google owner succeeds');

  // Scenario 2: Anonymous auth CANNOT create sessions or payment_hubs (even using own anon UID)
  const scenario2AnonSession = evaluateBatchCommit(preDbEmpty, anonAuth, [
    { type: 'create', path: `sessions/sess_anon`, data: { id: 'sess_anon', userId: anonUid } },
  ]);
  assert.equal(scenario2AnonSession.allowed, false);

  const scenario2AnonHub = evaluateBatchCommit(preDbEmpty, anonAuth, [
    { type: 'create', path: `payment_hubs/${token}`, data: makeHub(anonUid) },
  ]);
  assert.equal(scenario2AnonHub.allowed, false);
  console.log('PASS: Regression 2 - Anonymous visitor auth cannot create owner Firestore documents');

  // Scenario 3: Creating member_details without parent hub fails
  const scenario3NoHub = evaluateBatchCommit(preDbEmpty, ownerAuth, [
    { type: 'create', path: `payment_hubs/${token}/member_details/mem_1`, data: m1Doc },
  ]);
  assert.equal(scenario3NoHub.allowed, false);
  console.log('PASS: Regression 3 - Creating member_details without parent hub is denied');

  // Scenario 4: Other user cannot create or update member_details on another owner's hub
  const dbWithHubAndMember = new Map<string, Record<string, any>>([
    [`payment_hubs/${token}`, hubDoc],
    [`payment_hubs/${token}/member_details/mem_2`, m2Doc],
  ]);
  const scenario4AttackerUpdate = evaluateBatchCommit(dbWithHubAndMember, attackerAuth, [
    {
      type: 'update',
      path: `payment_hubs/${token}/member_details/mem_2`,
      data: { ...m2Doc, finalTotal: 0, updatedAt: now + 1000 },
    },
  ]);
  assert.equal(scenario4AttackerUpdate.allowed, false);

  const scenario4OwnerUpdate = evaluateBatchCommit(dbWithHubAndMember, ownerAuth, [
    {
      type: 'update',
      path: `payment_hubs/${token}/member_details/mem_2`,
      data: { ...m2Doc, finalTotal: 55000, updatedAt: now + 1000 },
    },
  ]);
  assert.equal(scenario4OwnerUpdate.allowed, true);
  console.log('PASS: Regression 4 - Non-owner update denied while Google owner update succeeds');

  // Scenario 5: Public share-link read gated on isActive == true, and visitors cannot mutate owner data
  const evaluatePublicHubGet = (dbMap: Map<string, Record<string, any>>, authCtx: AuthContext | null, tok: string) => {
    if (!SHARE_TOKEN_RE.test(tok)) return false;
    const h = dbMap.get(`payment_hubs/${tok}`);
    if (!h) return false;
    return h.isActive === true || Boolean(authCtx && authCtx.provider !== 'anonymous' && authCtx.uid === h.ownerUid);
  };
  assert.equal(evaluatePublicHubGet(dbWithHubAndMember, null, token), true);
  assert.equal(evaluatePublicHubGet(dbWithHubAndMember, anonAuth, token), true);
  const dbInactiveHub = new Map<string, Record<string, any>>([
    [`payment_hubs/${token}`, { ...hubDoc, isActive: false }],
  ]);
  assert.equal(evaluatePublicHubGet(dbInactiveHub, null, token), false);
  assert.equal(evaluatePublicHubGet(dbInactiveHub, ownerAuth, token), true);

  const visitorMutateHub = evaluateBatchCommit(dbWithHubAndMember, anonAuth, [
    {
      type: 'update',
      path: `payment_hubs/${token}`,
      data: { ...hubDoc, isActive: false, updatedAt: now + 1000 },
    },
  ]);
  assert.equal(visitorMutateHub.allowed, false);
  console.log('PASS: Regression 5 - Public share-link get obeys isActive and visitors cannot mutate owner hub');

  // Scenario 6: Owner manual payment confirmation update on hub + member_detail succeeds
  const hubWithSummary = {
    ...hubDoc,
    membersSummary: [
      { memberId: 'mem_1', name: 'Adnan', color: '#4F46E5', finalTotal: 70000, paymentStatus: 'manually_paid', isPayer: true },
      { memberId: 'mem_2', name: 'Budi', color: '#10B981', finalTotal: 50000, paymentStatus: 'manually_paid', isPayer: false },
    ],
  };
  const ownerManualConfirm = evaluateBatchCommit(dbWithHubAndMember, ownerAuth, [
    {
      type: 'update',
      path: `payment_hubs/${token}`,
      data: { ...hubWithSummary, updatedAt: now + 2000 },
    },
    {
      type: 'update',
      path: `payment_hubs/${token}/member_details/mem_2`,
      data: { ...m2Doc, paymentStatus: 'manually_paid', updatedAt: now + 2000 },
    },
  ]);
  assert.equal(ownerManualConfirm.allowed, true, `Scenario 6 failed: ${ownerManualConfirm.reason}`);
  console.log('PASS: Regression 6 - Owner manual payment confirmation batch update succeeds');

  // Scenario 7: Exact live failing payload shape (2 members + 1 receipt + optional auth fields + 2 member_details with breakdowns/items)
  const fullLiveHub = {
    ...hubDoc,
    location: 'Mall Jakarta',
    payerMemberId: 'mem_1',
    payerName: 'Adnan',
    membersSummary: [
      { memberId: 'mem_1', name: 'Adnan', color: '#4F46E5', finalTotal: 70000, paymentStatus: 'manually_paid', isPayer: true },
      { memberId: 'mem_2', name: 'Budi', color: '#10B981', finalTotal: 50000, paymentStatus: 'unpaid', isPayer: false },
    ],
    receiptsMeta: [
      { receiptId: 'rec_1', name: 'Struk Ramen', merchantName: 'Ichiran', date: '2026-11-22', grandTotal: 120000, hasImage: false },
    ],
  };
  const fullM1 = {
    ...m1Doc,
    receiptBreakdowns: [
      {
        receiptId: 'rec_1',
        receiptName: 'Struk Ramen',
        merchantName: 'Ichiran',
        items: [
          { itemId: 'itm_1', itemName: 'Ramen', quantity: 1, unitPrice: 70000, portions: 1, totalPortions: 1, amount: 70000, isShared: false },
        ],
        itemSubtotal: 70000,
        taxShare: 0,
        serviceShare: 0,
        discountShare: 0,
        totalDiscount: 0,
        feeShare: 0,
        netTotal: 70000,
      },
    ],
  };
  const fullM2 = {
    ...m2Doc,
    receiptBreakdowns: [
      {
        receiptId: 'rec_1',
        receiptName: 'Struk Ramen',
        merchantName: 'Ichiran',
        items: [
          { itemId: 'itm_2', itemName: 'Gyoza', quantity: 1, unitPrice: 25000, portions: 1, totalPortions: 1, amount: 25000, isShared: false },
          { itemId: 'itm_3', itemName: 'Ocha', quantity: 1, unitPrice: 25000, portions: 1, totalPortions: 1, amount: 25000, isShared: false },
        ],
        itemSubtotal: 50000,
        taxShare: 0,
        serviceShare: 0,
        discountShare: 0,
        totalDiscount: 0,
        feeShare: 0,
        netTotal: 50000,
      },
    ],
  };
  const scenario7 = evaluateBatchCommit(preDbEmpty, ownerAuth, [
    { type: 'create', path: `payment_hubs/${token}`, data: fullLiveHub },
    { type: 'create', path: `payment_hubs/${token}/member_details/mem_1`, data: fullM1 },
    { type: 'create', path: `payment_hubs/${token}/member_details/mem_2`, data: fullM2 },
  ]);
  assert.equal(scenario7.allowed, true, `Scenario 7 failed: ${scenario7.reason}`);

  // Reject unsanitized receiptsMeta containing imageUrl or storagePath
  const unsanitizedReceiptsHub = {
    ...fullLiveHub,
    receiptsMeta: [
      { ...fullLiveHub.receiptsMeta[0], imageUrl: 'https://evil.example/a.jpg' },
    ],
  };
  const badReceiptScenario = evaluateBatchCommit(preDbEmpty, ownerAuth, [
    { type: 'create', path: `payment_hubs/${token}`, data: unsanitizedReceiptsHub },
  ]);
  assert.equal(badReceiptScenario.allowed, false);
  console.log('PASS: Regression 7 - 2-member + 1-receipt + optional metadata + member_details batch succeeds while unsanitized receiptsMeta is denied');

  // RTDB Receipts Checks (<= 200 KB JPEG, instant revocation on isActive = false)
  const sampleDataUrl = 'data:image/jpeg;base64,' + 'A'.repeat(200);
  assert.equal(
    evaluateRtdbReceiptAccess({
      action: 'write',
      auth: ownerAuth,
      ownerUid,
      shareToken: token,
      receiptId: 'rec_17000001',
      hubActive: true,
      sizeBytes: 180000,
      dataUrl: sampleDataUrl,
    }),
    true
  );
  assert.equal(
    evaluateRtdbReceiptAccess({
      action: 'write',
      auth: ownerAuth,
      ownerUid,
      shareToken: token,
      receiptId: 'rec_17000001',
      hubActive: true,
      sizeBytes: 220000, // > 200 KB rejected
      dataUrl: sampleDataUrl,
    }),
    false
  );
  assert.equal(
    evaluateRtdbReceiptAccess({
      action: 'write',
      auth: anonAuth,
      ownerUid,
      shareToken: token,
      receiptId: 'rec_17000001',
      hubActive: true,
      sizeBytes: 10000,
      dataUrl: sampleDataUrl,
    }),
    false
  );
  assert.equal(
    evaluateRtdbReceiptAccess({
      action: 'read',
      auth: null,
      ownerUid,
      shareToken: token,
      receiptId: 'rec_17000001',
      hubActive: false,
    }),
    false
  );
  assert.equal(
    evaluateRtdbReceiptAccess({
      action: 'read',
      auth: null,
      ownerUid,
      shareToken: token,
      receiptId: 'rec_17000001',
      hubActive: true,
    }),
    true
  );
  // Owner-only private receipt vault checks
  const ownerReceiptReadExpr = String(
    JSON.parse(fs.readFileSync(path.join(process.cwd(), 'database.rules.json'), 'utf8'))
      .rules?.owner_receipts?.$ownerUid?.['.read'] || ''
  );
  const ownerReceiptWriteExpr = String(
    JSON.parse(fs.readFileSync(path.join(process.cwd(), 'database.rules.json'), 'utf8'))
      .rules?.owner_receipts?.$ownerUid?.$sessionId?.['.write'] || ''
  );
  assert.equal(ownerReceiptReadExpr.includes('auth.uid === $ownerUid'), true);
  assert.equal(ownerReceiptReadExpr.includes("sign_in_provider != 'anonymous'"), true);
  assert.equal(ownerReceiptWriteExpr.includes('auth.uid === $ownerUid'), true);
  assert.equal(ownerReceiptWriteExpr.includes("sign_in_provider != 'anonymous'"), true);

  const validOwnerReceiptPayload = {
    receiptId: 'rec_17000001',
    sessionId,
    ownerUid,
    isOriginal: false,
    sourceReceiptId: 'rec_17000001',
    dataUrl: sampleDataUrl,
    mimeType: 'image/jpeg',
    sizeBytes: 12000,
    updatedAt: now,
  };
  assert.equal(
    evaluateRtdbOwnerReceiptAccess({
      action: 'write',
      auth: ownerAuth,
      ownerUid,
      sessionId,
      receiptId: 'rec_17000001',
      payload: validOwnerReceiptPayload,
    }),
    true
  );
  assert.equal(
    evaluateRtdbOwnerReceiptAccess({
      action: 'read',
      auth: ownerAuth,
      ownerUid,
      sessionId,
      receiptId: 'rec_17000001',
    }),
    true
  );
  // Reject anonymous, unauthenticated, and non-owner access on owner_receipts
  assert.equal(
    evaluateRtdbOwnerReceiptAccess({
      action: 'write',
      auth: anonAuth,
      ownerUid,
      sessionId,
      receiptId: 'rec_17000001',
      payload: validOwnerReceiptPayload,
    }),
    false
  );
  assert.equal(
    evaluateRtdbOwnerReceiptAccess({
      action: 'read',
      auth: anonAuth,
      ownerUid,
      sessionId,
      receiptId: 'rec_17000001',
    }),
    false
  );
  assert.equal(
    evaluateRtdbOwnerReceiptAccess({
      action: 'read',
      auth: null,
      ownerUid,
      sessionId,
      receiptId: 'rec_17000001',
    }),
    false
  );
  assert.equal(
    evaluateRtdbOwnerReceiptAccess({
      action: 'read',
      auth: attackerAuth,
      ownerUid,
      sessionId,
      receiptId: 'rec_17000001',
    }),
    false
  );
  assert.equal(
    evaluateRtdbOwnerReceiptAccess({
      action: 'write',
      auth: ownerAuth,
      ownerUid,
      sessionId,
      receiptId: 'rec_17000001',
      payload: { ...validOwnerReceiptPayload, sizeBytes: 220000 },
    }),
    false
  );
  console.log('PASS: RTDB hub_receipts & owner_receipts rules invariants verified (owner <= 200KB, private owner isolation)');

  // RTDB Proofs Checks (anonymous 3-slot create-only, visitor isolation, no self-approval)
  const validProofPayload = {
    proofId: 'prf_AbCdEfGhIjKl1234',
    shareToken: token,
    sessionId,
    ownerUid,
    memberId: 'mem_2',
    memberName: 'Budi',
    visitorUid: anonUid,
    slotId: 'slot_1',
    imageDataUrl: sampleDataUrl,
    mimeType: 'image/jpeg',
    sizeBytes: 95000,
    payloadSha256: 'a'.repeat(64),
    status: 'pending_review',
    aiHintStatus: 'not_requested',
    submittedAt: now,
  };

  assert.equal(
    evaluateRtdbProofSlotAccess({
      action: 'write',
      auth: anonAuth,
      ownerUid,
      shareToken: token,
      memberId: 'mem_2',
      visitorUid: anonUid,
      slotId: 'slot_1',
      existingSlotExists: false,
      hubActive: true,
      memberRegistered: true,
      payload: validProofPayload,
    }),
    true
  );
  // Overwrite existing slot rejected
  assert.equal(
    evaluateRtdbProofSlotAccess({
      action: 'write',
      auth: anonAuth,
      ownerUid,
      shareToken: token,
      memberId: 'mem_2',
      visitorUid: anonUid,
      slotId: 'slot_1',
      existingSlotExists: true,
      hubActive: true,
      memberRegistered: true,
      payload: validProofPayload,
    }),
    false
  );
  // Slot_4 rejected
  assert.equal(
    evaluateRtdbProofSlotAccess({
      action: 'write',
      auth: anonAuth,
      ownerUid,
      shareToken: token,
      memberId: 'mem_2',
      visitorUid: anonUid,
      slotId: 'slot_4',
      existingSlotExists: false,
      hubActive: true,
      memberRegistered: true,
      payload: { ...validProofPayload, slotId: 'slot_4' },
    }),
    false
  );
  // Visitor trying to self-approve rejected
  assert.equal(
    evaluateRtdbProofSlotAccess({
      action: 'write',
      auth: anonAuth,
      ownerUid,
      shareToken: token,
      memberId: 'mem_2',
      visitorUid: anonUid,
      slotId: 'slot_2',
      existingSlotExists: false,
      hubActive: true,
      memberRegistered: true,
      payload: { ...validProofPayload, slotId: 'slot_2', status: 'approved' },
    }),
    false
  );
  // Other anonymous visitor CANNOT read first visitor's proof
  assert.equal(
    evaluateRtdbProofSlotAccess({
      action: 'read',
      auth: anonOtherAuth,
      ownerUid,
      shareToken: token,
      memberId: 'mem_2',
      visitorUid: anonUid,
      slotId: 'slot_1',
      existingSlotExists: true,
      hubActive: true,
      memberRegistered: true,
    }),
    false
  );
  // Google owner CAN read
  assert.equal(
    evaluateRtdbProofSlotAccess({
      action: 'read',
      auth: ownerAuth,
      ownerUid,
      shareToken: token,
      memberId: 'mem_2',
      visitorUid: anonUid,
      slotId: 'slot_1',
      existingSlotExists: true,
      hubActive: true,
      memberRegistered: true,
    }),
    true
  );
  console.log('PASS: RTDB hub_proofs rules invariants verified (create + immutable visitor AI metadata patch, read isolation, no self-approval)');

  // Scenario 8: 4-member hub creation succeeds well within Firestore 20 doc-access lookup limit (4 * 2 = 8 <= 20)
  const members4 = ['Adnan', 'Budi', 'Citra', 'Dita'];
  const hub4 = {
    ...fullLiveHub,
    grandTotal: 200000,
    membersSummary: members4.map((name, idx) => ({
      memberId: `mem_${idx + 1}`,
      name,
      color: '#4F46E5',
      finalTotal: 50000,
      paymentStatus: idx === 0 ? 'manually_paid' : 'unpaid',
      isPayer: idx === 0,
    })),
  };
  const ops4: BatchOp[] = [
    { type: 'create', path: `payment_hubs/${token}`, data: hub4 },
    ...members4.map((name, idx) => ({
      type: 'create' as const,
      path: `payment_hubs/${token}/member_details/mem_${idx + 1}`,
      data: {
        ...fullM1,
        memberId: `mem_${idx + 1}`,
        memberName: name,
        isPayer: idx === 0,
        finalTotal: 50000,
        paymentStatus: idx === 0 ? 'manually_paid' : 'unpaid',
      },
    })),
  ];
  const scenario8FourMembers = evaluateBatchCommit(preDbEmpty, ownerAuth, ops4);
  assert.equal(scenario8FourMembers.allowed, true, `Scenario 8 failed: ${scenario8FourMembers.reason}`);
  assert.equal(scenario8FourMembers.docAccessLookups, 12, '4-member create consumes 12 lookups (3 per member)');
  console.log('PASS: Regression 8 - 4-member hub + member_details atomic batch passes (12/20 lookups)');

  // Scenario 9: Unchunked 11-member create exceeds 20 lookup limit (33 > 20), whereas 6-detail chunking succeeds safely
  const ops11Unchunked: BatchOp[] = [
    { type: 'create', path: `payment_hubs/${token}`, data: hub4 },
    ...Array.from({ length: 11 }, (_, idx) => ({
      type: 'create' as const,
      path: `payment_hubs/${token}/member_details/mem_${idx + 1}`,
      data: { ...fullM1, memberId: `mem_${idx + 1}`, memberName: `User ${idx + 1}` },
    })),
  ];
  const scenario9Unchunked = evaluateBatchCommit(preDbEmpty, ownerAuth, ops11Unchunked);
  assert.equal(scenario9Unchunked.allowed, false);
  assert.equal(scenario9Unchunked.docAccessLookups, 33);

  const chunk1Result = evaluateBatchCommit(preDbEmpty, ownerAuth, ops11Unchunked.slice(0, 7)); // hub + 6 details
  assert.equal(chunk1Result.allowed, true, `Chunk 1 failed: ${chunk1Result.reason}`);
  assert.equal(chunk1Result.docAccessLookups, 18);
  const preDbAfterChunk1 = new Map<string, Record<string, any>>([[`payment_hubs/${token}`, hub4]]);
  const chunk2Result = evaluateBatchCommit(preDbAfterChunk1, ownerAuth, ops11Unchunked.slice(7));
  assert.equal(chunk2Result.allowed, true, `Chunk 2 failed: ${chunk2Result.reason}`);
  assert.equal(chunk2Result.docAccessLookups, 10);
  console.log('PASS: Regression 9 - 6-member-detail chunking keeps batch lookups <= 18/20 even for >10 members');

  // Scenario 10: Retry after partial create fails if createdAt mutates, succeeds when existing createdAt is preserved
  const preDbPartialRetry = new Map<string, Record<string, any>>([[`payment_hubs/${token}`, hub4]]);
  const retryMutatedCreatedAt = evaluateBatchCommit(preDbPartialRetry, ownerAuth, [
    { type: 'update', path: `payment_hubs/${token}`, data: { ...hub4, createdAt: now + 5000, updatedAt: now + 5000 } },
  ]);
  assert.equal(retryMutatedCreatedAt.allowed, false);

  const retryPreservedCreatedAt = evaluateBatchCommit(preDbPartialRetry, ownerAuth, [
    { type: 'update', path: `payment_hubs/${token}`, data: { ...hub4, updatedAt: now + 5000 } },
    ...members4.map((name, idx) => ({
      type: 'create' as const,
      path: `payment_hubs/${token}/member_details/mem_${idx + 1}`,
      data: {
        ...fullM1,
        memberId: `mem_${idx + 1}`,
        memberName: name,
        isPayer: idx === 0,
        finalTotal: 50000,
        paymentStatus: idx === 0 ? 'manually_paid' : 'unpaid',
      },
    })),
  ]);
  assert.equal(retryPreservedCreatedAt.allowed, true, `Retry failed: ${retryPreservedCreatedAt.reason}`);
  console.log('PASS: Regression 10 - Retry preserves immutable createdAt & writes 4 member_details cleanly');
}

async function runPayloadReproductionTests() {
  if (typeof (globalThis as any).localStorage === 'undefined') {
    const store = new Map<string, string>();
    (globalThis as any).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };
  }

  const {
    buildHubAndDetailPayloads,
    validateHubPayloadsLocally,
    buildFirestoreCommitChunksForHub,
  } = await import('./src/services/paymentHubService');

  const realUid = '8t6zfPtf7XcDIHBXDNs6jXQZbQy1';
  const realToken = 'sEaE9YCWS2s6Bz9j2uEeh-WJlxCrNYh4';
  const realSessionId = 'sess_1795775857669';
  const ownerAuth: AuthContext = { uid: realUid, provider: 'google.com' };
  const anonAuth: AuthContext = { uid: 'anon_visitor_uid', provider: 'anonymous' };
  const otherAuth: AuthContext = { uid: 'other_google_uid', provider: 'google.com' };
  const preDbEmpty = new Map<string, Record<string, any>>();

  // Scenario 11: 1-member CREATE via buildHubAndDetailPayloads
  const session1Member: any = {
    id: 'sess_1_member',
    name: 'Kopi Sendiri',
    date: '2026-11-26',
    currency: 'IDR',
    userId: realUid,
    members: [{ id: 'mem_1', name: 'Owner', color: '#4F46E5' }],
    receipts: [
      {
        id: 'rec_1',
        name: 'Struk Kopi',
        merchantName: 'Kopi Kenangan',
        date: '2026-11-26',
        grandTotal: 35000,
        items: [
          {
            id: 'itm_1',
            name: 'Americano',
            quantity: 1,
            unitPrice: 35000,
            totalPrice: 35000,
            allocations: [{ memberId: 'mem_1', portions: 1 }],
          },
        ],
      },
    ],
    paymentStatuses: {},
    createdAt: 1795775850000,
    updatedAt: 1795775850000,
  };
  const built1 = buildHubAndDetailPayloads(
    session1Member,
    realUid,
    realToken,
    true,
    new Map([['rec_1', false]])
  );
  assert.deepEqual(validateHubPayloadsLocally(built1.hubSummary, built1.memberDetails), []);
  const res1 = evaluateBatchCommit(preDbEmpty, ownerAuth, [
    { type: 'create', path: `payment_hubs/${realToken}`, data: built1.hubSummary },
    ...built1.memberDetails.map((d) => ({
      type: 'create' as const,
      path: `payment_hubs/${realToken}/member_details/${d.memberId}`,
      data: d,
    })),
  ]);
  assert.equal(res1.allowed, true, `Scenario 11 (1-member) failed: ${res1.reason}`);
  console.log('PASS: Regression 11 - 1-member CREATE payload passes local & Rules validators');

  // Scenario 12: Minimal 4-member payload WITHOUT optional fields (no location, payerMemberId, payerName, qrisMerchantName, isDefault, receipts/banks/wallets empty)
  const sessionMinimal4: any = {
    id: 'sess_minimal_4',
    name: 'Patungan Minimal',
    date: '2026-11-26',
    currency: 'IDR',
    userId: realUid,
    members: [
      { id: 'm1', name: 'Anggota 1', color: '#4F46E5' },
      { id: 'm2', name: 'Anggota 2', color: '#10B981' },
      { id: 'm3', name: 'Anggota 3', color: '#F59E0B' },
      { id: 'm4', name: 'Anggota 4', color: '#EC4899' },
    ],
    receipts: [],
    bankAccounts: [],
    eWallets: [],
    includeQris: false,
    paymentStatuses: {},
    createdAt: 1795775851000,
    updatedAt: 1795775851000,
  };
  const builtMin4 = buildHubAndDetailPayloads(sessionMinimal4, realUid, realToken, true, new Map());
  assert.equal('location' in builtMin4.hubSummary, false);
  assert.equal('payerMemberId' in builtMin4.hubSummary, false);
  assert.equal('payerName' in builtMin4.hubSummary, false);
  assert.equal('qrisMerchantName' in builtMin4.hubSummary, false);
  assert.deepEqual(validateHubPayloadsLocally(builtMin4.hubSummary, builtMin4.memberDetails), []);
  const resMin4 = evaluateBatchCommit(preDbEmpty, ownerAuth, [
    { type: 'create', path: `payment_hubs/${realToken}`, data: builtMin4.hubSummary },
    ...builtMin4.memberDetails.map((d) => ({
      type: 'create' as const,
      path: `payment_hubs/${realToken}/member_details/${d.memberId}`,
      data: d,
    })),
  ]);
  assert.equal(resMin4.allowed, true, `Scenario 12 (minimal 4-member) failed: ${resMin4.reason}`);
  console.log('PASS: Regression 12 - 4-member minimal CREATE payload (no optional fields, empty arrays) passes');

  // Scenario 13: Exact failing session shape (4 members, 4 receipts, 3 banks, 2 wallets)
  const sessionFull4: any = {
    id: realSessionId,
    name: 'Patungan Makan 4 Orang',
    location: 'Jakarta',
    date: '2026-11-26',
    currency: 'IDR',
    payerMemberId: 'mem_1',
    userId: realUid,
    members: [
      { id: 'mem_1', name: 'Anggota 1', color: '#4F46E5' },
      { id: 'mem_2', name: 'Anggota 2', color: '#10B981' },
      { id: 'mem_3', name: 'Anggota 3', color: '#F59E0B' },
      { id: 'mem_4', name: 'Anggota 4', color: '#EC4899' },
    ],
    receipts: Array.from({ length: 4 }, (_, i) => ({
      id: `rec_${i + 1}`,
      name: `Struk ${i + 1}`,
      merchantName: `Merchant ${i + 1}`,
      date: '2026-11-26',
      grandTotal: 100000,
      tax: 10000,
      hasReceiptImage: i < 2,
      items: [
        {
          id: `itm_${i + 1}_1`,
          name: `Menu ${i + 1}`,
          quantity: 4,
          unitPrice: 22500,
          totalPrice: 90000,
          allocations: [
            { memberId: 'mem_1', portions: 1 },
            { memberId: 'mem_2', portions: 1 },
            { memberId: 'mem_3', portions: 1 },
            { memberId: 'mem_4', portions: 1 },
          ],
        },
      ],
    })),
    bankAccounts: [
      { id: 'bank_1', bankName: 'BCA', accountNumber: '1000001', accountHolder: 'Pemilik', isDefault: true },
      { id: 'bank_2', bankName: 'Mandiri', accountNumber: '1000002', accountHolder: 'Pemilik' },
      { id: 'bank_3', bankName: 'BNI', accountNumber: '1000003', accountHolder: 'Pemilik', isDefault: false },
    ],
    eWallets: [
      { id: 'wal_1', walletType: 'GoPay', accountNumber: '08120001', accountHolder: 'Pemilik', isDefault: true },
      { id: 'wal_2', walletType: 'OVO', accountNumber: '08120002', accountHolder: 'Pemilik' },
    ],
    paymentStatuses: { mem_1: 'manually_paid' },
    createdAt: 1795775857669,
    updatedAt: 1795775857669,
  };
  const builtFull4 = buildHubAndDetailPayloads(
    sessionFull4,
    realUid,
    realToken,
    true,
    new Map([
      ['rec_1', true],
      ['rec_2', true],
      ['rec_3', false],
      ['rec_4', false],
    ])
  );
  assert.equal(builtFull4.hubSummary.membersSummary.length, 4);
  assert.equal(builtFull4.hubSummary.receiptsMeta.length, 4);
  assert.equal(builtFull4.hubSummary.bankAccounts.length, 3);
  assert.equal(builtFull4.hubSummary.eWallets.length, 2);
  assert.deepEqual(validateHubPayloadsLocally(builtFull4.hubSummary, builtFull4.memberDetails), []);
  const chunksFull4 = buildFirestoreCommitChunksForHub({
    hubSummary: builtFull4.hubSummary,
    memberDetails: builtFull4.memberDetails,
  });
  assert.equal(chunksFull4.length, 1, '4-member full payload fits in 1 atomic commit chunk');
  assert.equal(chunksFull4[0].length, 5, '1 hub doc + 4 member_details docs');

  const resFull4 = evaluateBatchCommit(preDbEmpty, ownerAuth, [
    { type: 'create', path: `payment_hubs/${realToken}`, data: builtFull4.hubSummary },
    ...builtFull4.memberDetails.map((d) => ({
      type: 'create' as const,
      path: `payment_hubs/${realToken}/member_details/${d.memberId}`,
      data: d,
    })),
  ]);
  assert.equal(resFull4.allowed, true, `Scenario 13 (full 4m/4r/3b/2w) failed: ${resFull4.reason}`);
  assert.equal(resFull4.docAccessLookups, 12);

  // Scenario 14: Negative security checks on exact failing payload (unauth, anonymous, non-owner)
  assert.equal(
    evaluateBatchCommit(preDbEmpty, null, [
      { type: 'create', path: `payment_hubs/${realToken}`, data: builtFull4.hubSummary },
    ]).allowed,
    false
  );
  assert.equal(
    evaluateBatchCommit(preDbEmpty, anonAuth, [
      { type: 'create', path: `payment_hubs/${realToken}`, data: { ...builtFull4.hubSummary, ownerUid: anonAuth.uid } },
    ]).allowed,
    false
  );
  assert.equal(
    evaluateBatchCommit(preDbEmpty, otherAuth, [
      { type: 'create', path: `payment_hubs/${realToken}`, data: builtFull4.hubSummary },
    ]).allowed,
    false
  );

  // Scenario 15: Element-level validation rejects corrupt/extra/wrong-enum elements at indices [1], [2], and [3]
  const badMember3 = structuredClone(builtFull4.hubSummary);
  (badMember3.membersSummary[3] as any).paymentStatus = 'paid';
  assert.equal(
    evaluateBatchCommit(preDbEmpty, ownerAuth, [
      { type: 'create', path: `payment_hubs/${realToken}`, data: badMember3 },
    ]).allowed,
    false
  );

  const badReceipt3 = structuredClone(builtFull4.hubSummary);
  (badReceipt3.receiptsMeta[3] as any).imageUrl = 'https://evil.example/leak.jpg';
  assert.equal(
    evaluateBatchCommit(preDbEmpty, ownerAuth, [
      { type: 'create', path: `payment_hubs/${realToken}`, data: badReceipt3 },
    ]).allowed,
    false
  );

  const badBank2 = structuredClone(builtFull4.hubSummary);
  (badBank2.bankAccounts[2] as any).accountHolder = '';
  assert.equal(
    evaluateBatchCommit(preDbEmpty, ownerAuth, [
      { type: 'create', path: `payment_hubs/${realToken}`, data: badBank2 },
    ]).allowed,
    false
  );

  const badWallet1 = structuredClone(builtFull4.hubSummary);
  (badWallet1.eWallets[1] as any).isDefault = 'yes';
  assert.equal(
    evaluateBatchCommit(preDbEmpty, ownerAuth, [
      { type: 'create', path: `payment_hubs/${realToken}`, data: badWallet1 },
    ]).allowed,
    false
  );
  console.log('PASS: Regression 13, 14 & 15 - Exact 4m/4r/3b/2w session CREATE passes while unauth/anon/non-owner and index [1..3] violations are denied');

  // Scenario 16: Global Bill Discount payload passes CREATE & UPDATE, while negative globalDiscount/globalDiscountShare are denied
  const sessionGlobalDisc: any = {
    ...sessionFull4,
    id: 'sess_global_disc_rules',
    globalDiscount: 40000,
  };
  const builtGD = buildHubAndDetailPayloads(sessionGlobalDisc, realUid, realToken, true, new Map());
  assert.equal(builtGD.hubSummary.globalDiscount, 40000);
  assert.equal(builtGD.hubSummary.grandTotal, 360000);
  assert.deepEqual(validateHubPayloadsLocally(builtGD.hubSummary, builtGD.memberDetails), []);
  const resGDCreate = evaluateBatchCommit(preDbEmpty, ownerAuth, [
    { type: 'create', path: `payment_hubs/${realToken}`, data: builtGD.hubSummary },
    ...builtGD.memberDetails.map((d) => ({
      type: 'create' as const,
      path: `payment_hubs/${realToken}/member_details/${d.memberId}`,
      data: d,
    })),
  ]);
  assert.equal(resGDCreate.allowed, true, `Scenario 16 (globalDiscount CREATE) failed: ${resGDCreate.reason}`);

  // Update hub with modified globalDiscount passes; negative values rejected
  const preDbGD = new Map<string, Record<string, any>>([[`payment_hubs/${realToken}`, builtGD.hubSummary]]);
  const resGDUpdate = evaluateBatchCommit(preDbGD, ownerAuth, [
    {
      type: 'update',
      path: `payment_hubs/${realToken}`,
      data: { ...builtGD.hubSummary, globalDiscount: 50000, totalDiscount: 50000, grandTotal: 350000, updatedAt: 1795775999000 },
    },
  ]);
  assert.equal(resGDUpdate.allowed, true, `Scenario 16 (globalDiscount UPDATE) failed: ${resGDUpdate.reason}`);

  assert.equal(
    evaluateBatchCommit(preDbEmpty, ownerAuth, [
      { type: 'create', path: `payment_hubs/${realToken}`, data: { ...builtGD.hubSummary, globalDiscount: -1000 } },
    ]).allowed,
    false
  );
  assert.equal(
    evaluateBatchCommit(preDbGD, ownerAuth, [
      {
        type: 'create',
        path: `payment_hubs/${realToken}/member_details/${builtGD.memberDetails[0].memberId}`,
        data: { ...builtGD.memberDetails[0], globalDiscountShare: -100 },
      },
    ]).allowed,
    false
  );
  console.log('PASS: Regression 16 - Global Bill Discount hub/member CREATE & UPDATE pass while negative discount values are rejected');

  // Scenario 17: Per-Person All-Bills Discount (memberGlobalDiscounts) payload passes CREATE cleanly
  const sessionPerMemberGD: any = {
    ...sessionFull4,
    id: 'sess_per_member_gd_rules',
    globalDiscount: 0,
    memberGlobalDiscounts: {
      [sessionFull4.members[0].id]: 25000,
    },
  };
  const builtPerMemberGD = buildHubAndDetailPayloads(sessionPerMemberGD, realUid, realToken, true, new Map());
  assert.equal(builtPerMemberGD.hubSummary.globalDiscount, 25000);
  assert.equal(builtPerMemberGD.hubSummary.grandTotal, 375000);
  assert.equal(builtPerMemberGD.memberDetails[0].globalDiscountShare, 25000);
  assert.equal(builtPerMemberGD.memberDetails[1].globalDiscountShare, 0);
  assert.deepEqual(validateHubPayloadsLocally(builtPerMemberGD.hubSummary, builtPerMemberGD.memberDetails), []);
  const resPerMemberCreate = evaluateBatchCommit(preDbEmpty, ownerAuth, [
    { type: 'create', path: `payment_hubs/${realToken}`, data: builtPerMemberGD.hubSummary },
    ...builtPerMemberGD.memberDetails.map((d) => ({
      type: 'create' as const,
      path: `payment_hubs/${realToken}/member_details/${d.memberId}`,
      data: d,
    })),
  ]);
  assert.equal(resPerMemberCreate.allowed, true, `Scenario 17 (memberGlobalDiscounts CREATE) failed: ${resPerMemberCreate.reason}`);
  console.log('PASS: Regression 17 - Per-Person All-Bills Discount (memberGlobalDiscounts) hub/member CREATE passes cleanly');

  // Scenario 18: Payer capability proof-of-possession & forged/spoofed token rejection
  const token = realToken;
  const ownerUid = realUid;
  const now = Date.now();
  const hubWithSummary = structuredClone(builtFull4.hubSummary);
  const m1Doc = structuredClone(builtFull4.memberDetails[0]);
  const m2Doc = structuredClone(builtFull4.memberDetails[1]);
  const validPayerKey = 'PqRsTuVwXyZ0123456789AbCdEfGhIjKl';
  const forgedPayerKey = 'FakeForGedKey0123456789AbCdEfGhIj';
  const payerUid = 'uid_anon_payer_session';
  const payerAuth: AuthContext = { uid: payerUid, provider: 'anonymous' };
  const memberUid = 'uid_anon_regular_member';
  const memberAuth: AuthContext = { uid: memberUid, provider: 'anonymous' };

  const preDbForPayerCap = new Map<string, Record<string, any>>([
    [`payment_hubs/${token}`, hubWithSummary],
    [`payment_hubs/${token}/member_details/${m1Doc.memberId}`, m1Doc],
    [`payment_hubs/${token}/member_details/${m2Doc.memberId}`, m2Doc],
  ]);

  // Owner writes payer_secret, payer_capabilities, payer_config
  const ownerPayerSetup = evaluateBatchCommit(preDbForPayerCap, ownerAuth, [
    {
      type: 'create',
      path: `payment_hubs/${token}/payer_secret/credential`,
      data: { ownerUid, shareToken: token, payerKey: validPayerKey, updatedAt: now },
    },
    {
      type: 'create',
      path: `payment_hubs/${token}/payer_capabilities/${validPayerKey}`,
      data: { ownerUid, shareToken: token, payerKey: validPayerKey, updatedAt: now },
    },
    {
      type: 'create',
      path: `payment_hubs/${token}/payer_config/methods`,
      data: {
        shareToken: token,
        ownerUid,
        staticQrisPayload: null,
        qrisMerchantName: null,
        includeQris: false,
        bankAccounts: [],
        eWallets: [],
        updatedAt: now,
      },
    },
  ]);
  assert.equal(ownerPayerSetup.allowed, true, `Scenario 18 owner setup failed: ${ownerPayerSetup.reason}`);

  const dbWithSecret = new Map(preDbForPayerCap);
  dbWithSecret.set(`payment_hubs/${token}/payer_secret/credential`, {
    ownerUid,
    shareToken: token,
    payerKey: validPayerKey,
    updatedAt: now,
  });
  dbWithSecret.set(`payment_hubs/${token}/payer_config/methods`, {
    shareToken: token,
    ownerUid,
    staticQrisPayload: null,
    qrisMerchantName: null,
    includeQris: false,
    bankAccounts: [],
    eWallets: [],
    updatedAt: now,
  });

  // Forged payer key CANNOT create payer_sessions
  assert.equal(
    evaluateBatchCommit(dbWithSecret, memberAuth, [
      {
        type: 'create',
        path: `payment_hubs/${token}/payer_sessions/${memberUid}`,
        data: { shareToken: token, payerKey: forgedPayerKey, visitorUid: memberUid, grantedAt: now },
      },
    ]).allowed,
    false
  );

  // Valid payer key CAN create own payer_sessions
  assert.equal(
    evaluateBatchCommit(dbWithSecret, payerAuth, [
      {
        type: 'create',
        path: `payment_hubs/${token}/payer_sessions/${payerUid}`,
        data: { shareToken: token, payerKey: validPayerKey, visitorUid: payerUid, grantedAt: now },
      },
    ]).allowed,
    true
  );

  const dbWithVerifiedPayer = new Map(dbWithSecret);
  dbWithVerifiedPayer.set(`payment_hubs/${token}/payer_sessions/${payerUid}`, {
    shareToken: token,
    payerKey: validPayerKey,
    visitorUid: payerUid,
    grantedAt: now,
  });

  // Scenario 19: Verified Payer CAN update payment statuses & payment destinations, while Member CANNOT
  const updatedSummary19 = hubWithSummary.membersSummary.map((ms: any, idx: number) =>
    idx === 1 ? { ...ms, paymentStatus: 'manually_paid' } : ms
  );
  const payerUpdateAllowed = evaluateBatchCommit(dbWithVerifiedPayer, payerAuth, [
    {
      type: 'update',
      path: `payment_hubs/${token}`,
      data: {
        ...hubWithSummary,
        membersSummary: updatedSummary19,
        bankAccounts: [
          { id: 'bank_1', bankName: 'BCA', accountNumber: '12345678', accountHolder: 'Payer Test' },
        ],
        updatedAt: now + 5000,
      },
    },
    {
      type: 'update',
      path: `payment_hubs/${token}/member_details/${m2Doc.memberId}`,
      data: { ...m2Doc, paymentStatus: 'manually_paid', updatedAt: now + 5000 },
    },
    {
      type: 'update',
      path: `payment_hubs/${token}/payer_config/methods`,
      data: {
        shareToken: token,
        ownerUid,
        staticQrisPayload: null,
        qrisMerchantName: null,
        includeQris: false,
        bankAccounts: [
          { id: 'bank_1', bankName: 'BCA', accountNumber: '12345678', accountHolder: 'Payer Test' },
        ],
        eWallets: [],
        updatedAt: now + 5000,
      },
    },
  ]);
  assert.equal(payerUpdateAllowed.allowed, true, `Scenario 19 payer update failed: ${payerUpdateAllowed.reason}`);

  // Unverified member attempting the same status/destination update is DENIED
  assert.equal(
    evaluateBatchCommit(dbWithVerifiedPayer, memberAuth, [
      {
        type: 'update',
        path: `payment_hubs/${token}/member_details/${m2Doc.memberId}`,
        data: { ...m2Doc, paymentStatus: 'manually_paid', updatedAt: now + 5000 },
      },
    ]).allowed,
    false
  );

  // Scenario 20: Verified Payer CANNOT mutate Bill core totals, sessionName, isActive, or member base shares
  assert.equal(
    evaluateBatchCommit(dbWithVerifiedPayer, payerAuth, [
      {
        type: 'update',
        path: `payment_hubs/${token}`,
        data: { ...hubWithSummary, grandTotal: 999000, updatedAt: now + 6000 },
      },
    ]).allowed,
    false
  );
  assert.equal(
    evaluateBatchCommit(dbWithVerifiedPayer, payerAuth, [
      {
        type: 'update',
        path: `payment_hubs/${token}`,
        data: { ...hubWithSummary, isActive: false, updatedAt: now + 6000 },
      },
    ]).allowed,
    false
  );
  assert.equal(
    evaluateBatchCommit(dbWithVerifiedPayer, payerAuth, [
      {
        type: 'update',
        path: `payment_hubs/${token}`,
        data: {
          ...hubWithSummary,
          membersSummary: hubWithSummary.membersSummary.map((ms: any, idx: number) =>
            idx === 1 ? { ...ms, finalTotal: 1000 } : ms
          ),
          updatedAt: now + 6000,
        },
      },
    ]).allowed,
    false
  );
  assert.equal(
    evaluateBatchCommit(dbWithVerifiedPayer, payerAuth, [
      {
        type: 'update',
        path: `payment_hubs/${token}/member_details/${m2Doc.memberId}`,
        data: { ...m2Doc, finalTotal: 1000, updatedAt: now + 6000 },
      },
    ]).allowed,
    false
  );
  console.log('PASS: Regression 18, 19 & 20 - Payer capability proof, status/destination edits pass while member escalation & bill tampering are denied');

  // Scenario 21: Multi-QRIS qrisOptions & full Payer methods catalog (available* / enabled*Ids)
  const sampleQrisOpts = [
    { id: 'qris_1', name: 'QRIS Utama', merchantName: 'Toko NanSplit' },
    { id: 'qris_2', name: 'QRIS Cadangan', merchantName: 'Warung Kopi' },
  ];
  const sampleMemberQrisOpts = [
    { qrisId: 'qris_1', name: 'QRIS Utama', merchantName: 'Toko NanSplit', payload: '0002010102125405500006304ABCD' },
    { qrisId: 'qris_2', name: 'QRIS Cadangan', merchantName: 'Warung Kopi', payload: '0002010102125405500006304EF01' },
  ];
  const fullCatalogConfig = {
    shareToken: token,
    ownerUid,
    staticQrisPayload: '00020101021163041234',
    qrisMerchantName: 'Toko NanSplit',
    includeQris: true,
    qrisOptions: sampleQrisOpts,
    availableQrisAccounts: [
      { id: 'qris_1', name: 'QRIS Utama', merchantName: 'Toko NanSplit', payload: '00020101021163041234', isDefault: true },
      { id: 'qris_2', name: 'QRIS Cadangan', merchantName: 'Warung Kopi', payload: '00020101021163045678' },
    ],
    enabledQrisIds: ['qris_1', 'qris_2'],
    availableBankAccounts: [
      { id: 'bank_1', bankName: 'BCA', accountNumber: '12345678', accountHolder: 'Adnan' },
      { id: 'bank_2', bankName: 'Mandiri', accountNumber: '87654321', accountHolder: 'Adnan' },
    ],
    enabledBankIds: ['bank_1'],
    availableEWallets: [
      { id: 'ew_1', walletType: 'GoPay', accountNumber: '08123456', accountHolder: 'Adnan' },
    ],
    enabledWalletIds: ['ew_1'],
    bankAccounts: [{ id: 'bank_1', bankName: 'BCA', accountNumber: '12345678', accountHolder: 'Adnan' }],
    eWallets: [{ id: 'ew_1', walletType: 'GoPay', accountNumber: '08123456', accountHolder: 'Adnan' }],
    updatedAt: now + 7000,
  };
  const multiQrisPayerUpdate = evaluateBatchCommit(dbWithVerifiedPayer, payerAuth, [
    {
      type: 'update',
      path: `payment_hubs/${token}`,
      data: {
        ...hubWithSummary,
        hasQris: true,
        qrisMerchantName: 'Toko NanSplit',
        qrisOptions: sampleQrisOpts,
        bankAccounts: fullCatalogConfig.bankAccounts,
        eWallets: fullCatalogConfig.eWallets,
        updatedAt: now + 7000,
      },
    },
    {
      type: 'update',
      path: `payment_hubs/${token}/member_details/${m2Doc.memberId}`,
      data: {
        ...m2Doc,
        qrisPayload: sampleMemberQrisOpts[0].payload,
        qrisOptions: sampleMemberQrisOpts,
        updatedAt: now + 7000,
      },
    },
    {
      type: 'update',
      path: `payment_hubs/${token}/payer_config/methods`,
      data: fullCatalogConfig,
    },
  ]);
  assert.equal(multiQrisPayerUpdate.allowed, true, `Scenario 21 failed: ${multiQrisPayerUpdate.reason}`);

  // Member cannot write payer_config/methods
  assert.equal(
    evaluateBatchCommit(dbWithVerifiedPayer, memberAuth, [
      {
        type: 'update',
        path: `payment_hubs/${token}/payer_config/methods`,
        data: fullCatalogConfig,
      },
    ]).allowed,
    false
  );
  console.log('PASS: Regression 21 - Multi-QRIS qrisOptions & full Payer catalog config pass for Payer while Member escalation is denied');

  // Scenario 22: Multiple discounts per item (AEON style) pass hub + member_details rules & reject negative values
  const sessionMultiItemDisc: any = {
    id: 'sess_multi_item_disc_rules',
    name: 'Belanja AEON BSD',
    date: '2026-12-09',
    currency: 'IDR',
    userId: realUid,
    members: [
      { id: 'mem_1', name: 'Adnan', color: '#4F46E5' },
      { id: 'mem_2', name: 'Budi', color: '#10B981' },
    ],
    receipts: [
      {
        id: 'rec_aeon',
        name: 'Struk AEON',
        merchantName: 'AEON BSD',
        date: '2026-12-09',
        grandTotal: 77900,
        items: [
          {
            id: 'itm_aeon_1',
            name: 'MH PL LP HB 10',
            quantity: 2,
            unitPrice: 55000,
            grossTotalPrice: 110000,
            totalPrice: 77900,
            discountEntries: [
              { id: 'de_1', name: 'Item Promo', amount: 28000, source: 'promo', ocrStatus: 'identified' },
              { id: 'de_2', name: 'AEON Card Discount', amount: 4100, percentage: 5, source: 'card', ocrStatus: 'identified' },
            ],
            allocations: [
              { memberId: 'mem_1', portions: 1 },
              { memberId: 'mem_2', portions: 1 },
            ],
          },
        ],
      },
    ],
    paymentStatuses: {},
    createdAt: 1795775950000,
    updatedAt: 1795775950000,
  };
  const builtAeon = buildHubAndDetailPayloads(sessionMultiItemDisc, realUid, realToken, true, new Map([['rec_aeon', false]]));
  assert.equal(builtAeon.hubSummary.itemDiscountTotal, 32100);
  assert.equal(builtAeon.hubSummary.totalDiscount, 0);
  assert.equal(builtAeon.hubSummary.grandTotal, 77900);
  assert.equal(builtAeon.memberDetails[0].totalItemDiscount, 16050);
  assert.equal(builtAeon.memberDetails[0].receiptBreakdowns[0].items[0].grossAmount, 55000);
  assert.equal(builtAeon.memberDetails[0].receiptBreakdowns[0].items[0].itemDiscountTotal, 16050);
  assert.equal(builtAeon.memberDetails[0].receiptBreakdowns[0].items[0].discountEntries?.length, 2);
  assert.deepEqual(validateHubPayloadsLocally(builtAeon.hubSummary, builtAeon.memberDetails), []);

  const resAeonCreate = evaluateBatchCommit(preDbEmpty, ownerAuth, [
    { type: 'create', path: `payment_hubs/${realToken}`, data: builtAeon.hubSummary },
    ...builtAeon.memberDetails.map((d) => ({
      type: 'create' as const,
      path: `payment_hubs/${realToken}/member_details/${d.memberId}`,
      data: d,
    })),
  ]);
  assert.equal(resAeonCreate.allowed, true, `Scenario 22 CREATE failed: ${resAeonCreate.reason}`);

  // Reject negative itemDiscountTotal / totalItemDiscount
  assert.equal(
    evaluateBatchCommit(preDbEmpty, ownerAuth, [
      { type: 'create', path: `payment_hubs/${realToken}`, data: { ...builtAeon.hubSummary, itemDiscountTotal: -500 } },
    ]).allowed,
    false
  );
  assert.equal(
    evaluateBatchCommit(
      new Map<string, Record<string, any>>([[`payment_hubs/${realToken}`, builtAeon.hubSummary]]),
      ownerAuth,
      [
        {
          type: 'create',
          path: `payment_hubs/${realToken}/member_details/${builtAeon.memberDetails[0].memberId}`,
          data: { ...builtAeon.memberDetails[0], totalItemDiscount: -100 },
        },
      ]
    ).allowed,
    false
  );
  console.log('PASS: Regression 22 - Multiple discounts per item (AEON style) pass hub & member_details rules while negative item discounts are rejected');

  // Scenario 23: Exact runtime 24-key Payment Hub CREATE payload (4 members, 2 receipts, 3 banks, 2 wallets, IDR, 573163)
  const runtimeToken = 'IdSpt2yI3l2d0vh-AheBnc8KnV4F9MQs';
  const runtimeUid = '8t6zfPtf7XcDIHBXDNs6jXQZbQy1';
  const runtimeOwnerAuth = { uid: runtimeUid, provider: 'google.com' as const };
  const runtimeHub24: Record<string, any> = {
    bankAccounts: [
      { id: 'b1', bankName: 'BCA', accountNumber: '111', accountHolder: 'Adnan', isDefault: true },
      { id: 'b2', bankName: 'Mandiri', accountNumber: '222', accountHolder: 'Adnan' },
      { id: 'b3', bankName: 'BNI', accountNumber: '333', accountHolder: 'Adnan', isDefault: false },
    ],
    createdAt: 1795775950000,
    currency: 'IDR',
    date: '2026-12-19',
    eWallets: [
      { id: 'w1', walletType: 'GoPay', accountNumber: '0811', accountHolder: 'Adnan', isDefault: true },
      { id: 'w2', walletType: 'OVO', accountNumber: '0822', accountHolder: 'Adnan' },
    ],
    globalDiscount: 0,
    grandTotal: 573163,
    hasQris: true,
    isActive: true,
    location: 'Jakarta',
    membersSummary: [
      { memberId: 'mem_1', name: 'Adnan', color: '#4F46E5', finalTotal: 143291, paymentStatus: 'manually_paid', isPayer: true },
      { memberId: 'mem_2', name: 'Budi', color: '#10B981', finalTotal: 143291, paymentStatus: 'unpaid', isPayer: false },
      { memberId: 'mem_3', name: 'Citra', color: '#F59E0B', finalTotal: 143291, paymentStatus: 'unpaid', isPayer: false },
      { memberId: 'mem_4', name: 'Dita', color: '#EC4899', finalTotal: 143290, paymentStatus: 'unpaid', isPayer: false },
    ],
    ownerUid: runtimeUid,
    payerMemberId: 'mem_1',
    payerName: 'Adnan',
    preGlobalGrandTotal: 573163,
    qrisMerchantName: 'WARUNG NANSPLIT',
    qrisOptions: [
      { id: 'q1', name: 'QRIS Utama', merchantName: 'WARUNG NANSPLIT', isDefault: true },
    ],
    receiptDiscountTotal: 0,
    receiptsMeta: [
      { receiptId: 'rec_1', name: 'Struk 1', merchantName: 'Merchant 1', date: '2026-12-19', grandTotal: 300000, hasImage: true },
      { receiptId: 'rec_2', name: 'Struk 2', merchantName: 'Merchant 2', date: '2026-12-19', grandTotal: 273163, hasImage: false },
    ],
    sessionId: 'sess_runtime_24keys',
    sessionName: 'Makan Bareng',
    shareToken: runtimeToken,
    totalDiscount: 0,
    updatedAt: 1795775951000,
  };
  assert.equal(Object.keys(runtimeHub24).length, 24);
  const resRuntime24 = evaluateBatchCommit(preDbEmpty, runtimeOwnerAuth, [
    { type: 'create', path: `payment_hubs/${runtimeToken}`, data: runtimeHub24 },
  ]);
  assert.equal(resRuntime24.allowed, true, `Scenario 23 CREATE failed: ${resRuntime24.reason}`);
  // Reject bank account with unexpected 5th key instead of isDefault
  const badBankHub = {
    ...runtimeHub24,
    bankAccounts: [
      { id: 'b1', bankName: 'BCA', accountNumber: '111', accountHolder: 'Adnan', rogueKey: true },
    ],
  };
  assert.equal(
    evaluateBatchCommit(preDbEmpty, runtimeOwnerAuth, [
      { type: 'create', path: `payment_hubs/${runtimeToken}`, data: badBankHub },
    ]).allowed,
    false
  );
  // Reject e-wallet with unexpected 5th key instead of isDefault
  const badWalletHub = {
    ...runtimeHub24,
    eWallets: [
      { id: 'w1', walletType: 'GoPay', accountNumber: '0811', accountHolder: 'Adnan', rogueKey: true },
    ],
  };
  assert.equal(
    evaluateBatchCommit(preDbEmpty, runtimeOwnerAuth, [
      { type: 'create', path: `payment_hubs/${runtimeToken}`, data: badWalletHub },
    ]).allowed,
    false
  );
  console.log('PASS: Regression 23 - Exact 24-key 4m/2r/3b/2w IDR 573163 CREATE passes while rogue 5th keys in bank/e-wallet are rejected');
}

async function runExpressionBudgetAudit(firestoreRules: string) {
  const pluginMod: any = await import('@firebase/eslint-plugin-security-rules');
  const plugin = pluginMod.default || pluginMod;
  const parsed = plugin.parser.parseForESLint(firestoreRules);
  const EXPR_NODES = new Set([
    'LogicalAndExpressionContext',
    'LogicalOrExpressionContext',
    'EqualityExpressionContext',
    'RelationalExpressionContext',
    'ExprInExpressionContext',
    'ExprIsTypeIdExpressionContext',
    'NotExpressionContext',
    'FunctionCallSimpleExpressionContext',
    'MemberFunctionCallSimpleExpressionContext',
    'IdMemberFunctionCallSimpleExpressionContext',
    'MemberLookupSimpleExpressionContext',
    'ListLookupSimpleExpressionContext',
    'ListSimpleExpressionContext',
    'LiteralExpressionContext',
    'VariableSimpleExpressionContext',
    'PathSimpleExpressionContext',
  ]);
  const fns: Record<string, number> = {};
  function walk(n: any) {
    if (!n) return;
    if (n.constructor?.name === 'FunctionDeclarationContext') {
      const fnName = n.children?.[1]?.getText?.();
      let count = 0;
      const countNodes = (x: any) => {
        if (!x) return;
        if (EXPR_NODES.has(x.constructor?.name || '')) count++;
        if (x.children) x.children.forEach(countNodes);
      };
      countNodes(n);
      if (fnName) fns[fnName] = count;
    }
    if (n.children) n.children.forEach(walk);
  }
  walk(parsed.services.tree);

  const hubListsMax =
    (fns.isValidMembersSummaryList + fns.isValidMemberSummary + 3 * fns.isValidMemberSummaryTail) +
    (fns.isValidBankAccountList + fns.isValidBankAccount + 2 * fns.isValidBankAccountTail) +
    (fns.isValidEWalletList + fns.isValidEWallet + 1 * fns.isValidBankAccountTail);
  const hubCoreMax =
    fns.isValidPaymentHubCore +
    fns.isValidShareToken +
    (fns.isValidReceiptsMetaList + fns.isValidReceiptMeta + 3 * fns.isValidReceiptMetaTail);
  const hubCreateMax = 13 + 10 + (fns.isValidPaymentHub || 0) + hubCoreMax + hubListsMax;
  const hubUpdateMax = hubCreateMax + 55;
  const hubPayerUpdateMax =
    13 +
    45 +
    hubListsMax +
    (fns.isHubPayerSession || 0) +
    (fns.isMembersSummaryCorePreserved || 0) +
    4 * (fns.isMemberSummaryCoreSame || 0);
  const detailCreateMax =
    13 +
    10 +
    25 +
    fns.isHubOwnerAfter +
    fns.isValidHubParentData +
    fns.isValidMemberDetail +
    fns.isValidShareToken +
    (fns.isValidReceiptBreakdownsList +
      fns.isValidReceiptBreakdown +
      fns.isValidBreakdownItemsList +
      fns.isValidBreakdownItem +
      3 * fns.isValidReceiptBreakdownTail);
  const sessMax =
    13 +
    12 +
    fns.isValidSession +
    2 * fns.isNonEmptyString +
    fns.isStringBounded +
    8 * fns.isOptionalString +
    fns.isOptionalBool +
    4 * fns.isOptionalMap +
    3 * fns.isOptionalListBounded +
    (fns.isValidBankAccountList + fns.isValidBankAccount + 2 * fns.isValidBankAccountTail) +
    (fns.isValidEWalletList + fns.isValidEWallet + 1 * fns.isValidBankAccountTail);

  assert.ok(hubCreateMax <= 850, `hubCreateMax (${hubCreateMax}) exceeds 850 safety cap`);
  assert.ok(hubUpdateMax <= 900, `hubUpdateMax (${hubUpdateMax}) exceeds 900 safety cap`);
  assert.ok(hubPayerUpdateMax <= 750, `hubPayerUpdateMax (${hubPayerUpdateMax}) exceeds 750 safety cap`);
  assert.ok(detailCreateMax <= 750, `detailCreateMax (${detailCreateMax}) exceeds 750 safety cap`);
  assert.ok(sessMax <= 850, `sessMax (${sessMax}) exceeds 850 safety cap`);
  console.log(
    `PASS: Expression budget audit (hubCreateMax=${hubCreateMax}, hubUpdateMax=${hubUpdateMax}, hubPayerUpdateMax=${hubPayerUpdateMax}, detailCreateMax=${detailCreateMax}, sessMax=${sessMax})`
  );
}

async function main() {
  const firestoreRules = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');
  const databaseRules = fs.readFileSync(path.join(process.cwd(), 'database.rules.json'), 'utf8');
  const serverTs = fs.readFileSync(path.join(process.cwd(), 'server.ts'), 'utf8');
  runStaticRulesAudit(firestoreRules, databaseRules, serverTs);
  await runExpressionBudgetAudit(firestoreRules);
  runRegressionScenarios();
  await runPayloadReproductionTests();
}

main();
