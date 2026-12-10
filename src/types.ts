export type CurrencyCode = 'IDR' | 'USD' | 'SGD' | 'MYR' | 'EUR' | 'GBP' | 'JPY';

export interface Member {
  id: string;
  name: string;
  avatar?: string;
  color: string;
}

export interface ItemAllocation {
  memberId: string;
  portions: number; // For equal split, portions = 1; for custom split, e.g. 2, 3, etc.
}

export type ItemDiscountOcrStatus = 'identified' | 'needs_verification' | 'unclear';

export type ItemDiscountSource =
  | 'item_promo'
  | 'aeon_card'
  | 'member_card'
  | 'bank_promo'
  | 'voucher'
  | 'merchant_promo'
  | 'other'
  | string;

export interface ItemDiscountEntry {
  id: string;
  name: string;
  amount: number; // Positive discount nominal deducted from this line item
  percentage?: number | null;
  source?: ItemDiscountSource | null;
  ocrStatus: ItemDiscountOcrStatus;
}

export interface ReceiptItem {
  id: string;
  name: string;
  quantity: number;
  unitPrice: number;
  grossTotalPrice?: number; // Line item subtotal before item-level discounts
  totalPrice: number; // Net item subtotal after item-level discounts
  discountEntries?: ItemDiscountEntry[];
  allocations: ItemAllocation[];
  confidence?: 'high' | 'medium' | 'low';
}

export type FeeDistributionMethod = 'proportional' | 'equal';

export type ChargeCategory =
  | 'tax'
  | 'service_charge'
  | 'discount'
  | 'additional_fee'
  | 'rounding'
  | 'other_charge';

export type ChargeType = 'charge' | 'discount';

export interface ReceiptCharge {
  id: string;
  name: string; // Original name as printed on receipt (e.g. "PB1 10%", "Takeaway Box", "Promo Bank BCA")
  category: ChargeCategory;
  type: ChargeType; // 'charge' (+) or 'discount' (-)
  amount: number;
  confidence?: 'high' | 'medium' | 'low';
  distributionMethod: FeeDistributionMethod;
  notes?: string;
  isInclusive?: boolean; // True if price was tax-inclusive (informational / no double count)
}

export interface ReceiptAiInterpretations {
  providerUsed?: string;
  modelUsed?: string;
  fallbackLayer?: number;
  requiresUserVerification?: boolean;
  appliedInterpretations?: string[];
  unresolvedAmbiguities?: string[];
  validationWarnings?: string[];
  fieldsToVerify?: string[];
}

export interface Receipt {
  id: string;
  name: string;
  merchantName: string;
  date: string;
  currency: string;
  paymentMethod?: string;
  imageUrl?: string;
  items: ReceiptItem[];
  subtotal: number;
  // Legacy fields (kept synchronized for backwards compatibility)
  tax: number;
  serviceCharge: number;
  discount: number;
  memberDiscounts?: Record<string, number>; // Per-person discount on this receipt (memberId -> discount amount)
  additionalFees: number;
  // New dynamic charges collection
  charges?: ReceiptCharge[];
  // Contextual OCR processing info
  userContext?: string;
  aiInterpretations?: ReceiptAiInterpretations;
  printedSubtotal?: number;
  printedGrandTotal?: number;
  grandTotal: number;
  feeDistribution: FeeDistributionMethod;
  discountDistribution: FeeDistributionMethod;
  hasReceiptImage?: boolean;
  scanImageStatus?: 'enhanced' | 'original_fallback' | 'unprocessed';
  scanMode?: ReceiptScanMode;
  notes?: string;
}

export type ReceiptScanMode = 'enhanced_color' | 'document' | 'original_color';

export interface MerchantQrisInfo {
  merchantName: string;
  merchantCity: string;
  postalCode?: string;
  currencyCode?: string;
  pointOfInitiation: '11' | '12' | 'unknown'; // 11 = static, 12 = dynamic
  isValid: boolean;
  rawPayload: string;
  crc: string;
  crcValid: boolean;
  validationError?: string;
}

export type PaymentStatus = 'unpaid' | 'qr_generated' | 'manually_paid';

export type SyncState = 'local_only' | 'pending_sync' | 'synced';

export interface PaymentHubConfig {
  shareToken: string;
  payerKey?: string;
  isActive: boolean;
  isClosed?: boolean;
  closedAt?: number;
  publishedAt: number;
  updatedAt: number;
  lastSyncedAt?: number;
}

export interface PublicQrisOption {
  id: string;
  name: string;
  merchantName?: string | null;
}

export interface PublicMemberQrisOption {
  qrisId: string;
  name: string;
  merchantName?: string | null;
  payload: string;
}

export interface PayerQrisCatalogEntry {
  id: string;
  name: string;
  merchantName?: string | null;
  payload: string;
  isDefault?: boolean;
}

export interface PayerHubMethodsConfig {
  shareToken: string;
  ownerUid: string;
  staticQrisPayload?: string | null;
  qrisMerchantName?: string | null;
  includeQris: boolean;
  qrisOptions?: PublicQrisOption[];
  availableQrisAccounts?: PayerQrisCatalogEntry[];
  enabledQrisIds?: string[];
  availableBankAccounts?: BankAccount[];
  enabledBankIds?: string[];
  availableEWallets?: EWalletAccount[];
  enabledWalletIds?: string[];
  bankAccounts: BankAccount[];
  eWallets: EWalletAccount[];
  updatedAt: number;
}

export interface PayerAccessState {
  status: 'none' | 'verifying' | 'authorized' | 'rejected' | 'error';
  payerKey?: string | null;
  reason?: string | null;
  warning?: string | null;
}

export interface PublicHubMemberSummary {
  memberId: string;
  name: string;
  color: string;
  finalTotal: number;
  paymentStatus: PaymentStatus;
  isPayer: boolean;
}

export interface PublicHubReceiptMeta {
  receiptId: string;
  name: string;
  merchantName: string;
  date: string;
  grandTotal: number;
  hasImage: boolean;
}

export interface PublicPaymentHubSummary {
  shareToken: string;
  sessionId: string;
  ownerUid: string;
  sessionName: string;
  location?: string | null;
  date: string;
  currency: string;
  preGlobalGrandTotal?: number;
  itemDiscountTotal?: number;
  receiptDiscountTotal?: number;
  globalDiscount?: number;
  totalDiscount?: number;
  grandTotal: number;
  isActive: boolean;
  payerMemberId?: string | null;
  payerName?: string | null;
  membersSummary: PublicHubMemberSummary[];
  receiptsMeta: PublicHubReceiptMeta[];
  bankAccounts: BankAccount[];
  eWallets: EWalletAccount[];
  hasQris: boolean;
  qrisMerchantName?: string | null;
  qrisOptions?: PublicQrisOption[];
  createdAt: number;
  updatedAt: number;
}

export interface PublicMemberPaymentDetail {
  shareToken: string;
  sessionId: string;
  ownerUid: string;
  memberId: string;
  memberName: string;
  color: string;
  isPayer: boolean;
  preGlobalTotal?: number;
  globalDiscountShare?: number;
  finalTotal: number;
  paymentStatus: PaymentStatus;
  qrisPayload?: string | null;
  qrisOptions?: PublicMemberQrisOption[];
  receiptBreakdowns: MemberReceiptBreakdown[];
  totalItemSubtotal: number;
  totalItemDiscount?: number;
  totalTax: number;
  totalService: number;
  totalDiscount: number;
  totalFees: number;
  updatedAt: number;
}

export interface PublicProofRef {
  proofId: string;
  visitorUid: string;
  slotId: string;
  status: ProofReviewStatus;
  submittedAt: number;
}

export interface TransferProofAiHint {
  detectedAmount?: number | null;
  detectedSender?: string | null;
  detectedBankOrWallet?: string | null;
  detectedTimestamp?: string | null;
  confidence?: 'high' | 'medium' | 'low';
  notes?: string | null;
}

export type ProofVerificationVerdict = 'likely_valid' | 'needs_review' | 'high_fraud_risk';

export type ProofIndicatorCategory =
  | 'image_manipulation'
  | 'transaction_mismatch'
  | 'ocr_inconsistency'
  | 'duplicate_reuse'
  | 'prompt_injection'
  | 'incomplete_evidence';

export type FieldMatchState = 'MATCH' | 'MISMATCH' | 'NOT AVAILABLE';

export type ProofRiskLevel = 'low' | 'medium' | 'high';

export type ProofAutoDecision = 'auto_approved_lunas' | 'manual_review';

export interface ProofFieldComparison {
  field: string;
  label: string;
  state?: FieldMatchState;
  expected?: string;
  observed: string;
  severity?: 'low' | 'medium' | 'high';
  matchConfidence?: 'exact_or_strong' | 'contextual_partial' | 'none';
  detail: string;
}

export interface ProofSuspiciousIndicator {
  category: ProofIndicatorCategory;
  title: string;
  severity: 'low' | 'medium' | 'high';
  explanation: string;
}

export interface ProofDuplicateCheckResult {
  isDuplicateImage: boolean;
  isDuplicateReference: boolean;
  matchedProofIds: string[];
  detail: string | null;
}

export interface ProofVerificationExtractedDetails {
  detectedAmount: number | null;
  currency: string | null;
  recipientName: string | null;
  destinationAccount: string | null;
  senderName: string | null;
  paymentMethod: string | null;
  transactionStatus: string | null;
  transactionTimestamp: string | null;
  transactionReference: string | null;
  // Extended multi-field extraction
  payerFullName?: string | null;
  payerShortName?: string | null;
  panOrMaskedPan?: string | null;
  qrisMerchantName?: string | null;
  merchantDetail?: string | null;
  transactionAmount?: number | null;
  adminFee?: number | null;
  totalAmount?: number | null;
  transactionDate?: string | null;
  transactionTime?: string | null;
  referenceNumber?: string | null;
  transactionId?: string | null;
  transactionCode?: string | null;
  transactionNote?: string | null;
  rawExtractedText?: string | null;
  additionalMetadata?: Record<string, string> | null;
}

export interface ProofAnalysisHistoryEntry {
  analyzedAt: number;
  verdict: ProofVerificationVerdict;
  riskLevel: ProofRiskLevel;
  riskScore: number;
  confidenceScore: number;
  decision: ProofAutoDecision;
  decisionReason: string;
  trigger: 'auto' | 'manual_retry' | 'auto_sync';
  autoApprovedLunas?: boolean;
}

export interface ProofVerificationBillSummary {
  expectedAmount: number;
  currency: string;
  memberName?: string;
  merchantOrRecipientExpected?: string[];
  billDates?: string[];
  billCreatedDate?: string;
  receiptDates?: string[];
  dueDate?: string;
  sessionName?: string;
}

export interface ProofVerificationReport {
  verdict: ProofVerificationVerdict;
  riskLevel?: ProofRiskLevel;
  decision?: ProofAutoDecision;
  decisionReason?: string;
  confidenceScore: number; // 0..100
  riskScore: number; // 0..100
  extracted: ProofVerificationExtractedDetails;
  matchedFields: ProofFieldComparison[];
  mismatchedFields: ProofFieldComparison[];
  notAvailableFields?: ProofFieldComparison[];
  fieldEvaluations?: ProofFieldComparison[];
  suspiciousIndicators: ProofSuspiciousIndicator[];
  missingOrUnverifiable: string[];
  duplicateCheck: ProofDuplicateCheckResult;
  billComparisonSummary?: ProofVerificationBillSummary;
  recommendedAction: string;
  advisoryDisclaimer: string;
  analyzedAt: number;
  payloadSha256?: string;
  autoApprovedApplied?: boolean;
  analysisHistory?: ProofAnalysisHistoryEntry[];
}

export type ProofReviewStatus = 'pending_review' | 'approved' | 'rejected';

export type ProofVerificationLifecycleStatus =
  | 'PENDING'
  | 'ANALYZING'
  | 'AUTO_PAID'
  | 'PENDING_OWNER_REVIEW'
  | 'FAILED';

export interface ProofVerificationLifecycleState {
  status: ProofVerificationLifecycleStatus;
  isFinal: boolean;
  isAnalyzing: boolean;
  isAutoPaid: boolean;
  isFailed: boolean;
  needsManualReview: boolean;
  shouldWaitForVisitorPipeline: boolean;
}

export interface TransferProofSubmission {
  proofId: string;
  reservationId?: string;
  shareToken: string;
  sessionId: string;
  ownerUid: string;
  memberId: string;
  memberName: string;
  visitorUid: string;
  slotId: string;
  imageDataUrl?: string;
  storagePath?: string;
  mimeType: 'image/jpeg';
  sizeBytes: number;
  payloadSha256: string;
  status: ProofReviewStatus;
  senderNote?: string | null;
  aiHint?: TransferProofAiHint | null;
  verificationReport?: ProofVerificationReport | null;
  verificationReportJson?: string | null;
  reportSignature?: string | null;
  aiHintStatus: 'not_requested' | 'available' | 'unavailable' | 'rate_limited';
  aiLastError?: string | null;
  aiInProgress?: boolean;
  aiJobState?: 'analyzing' | 'retrying_auto' | 'pending_reanalysis' | 'completed' | null;
  aiRetryCount?: number | null;
  aiNextRetryAt?: number | null;
  submittedAt: number;
  reviewedByUid?: string | null;
  reviewedAt?: number | null;
  reviewNote?: string | null;
}

export interface BankAccount {
  id: string;
  bankName: string; // e.g. BCA, Mandiri, BRI, BNI, Jago, SeaBank, dll
  accountNumber: string;
  accountHolder: string;
  isDefault?: boolean;
}

export interface EWalletAccount {
  id: string;
  walletType: string; // e.g. GoPay, OVO, DANA, ShopeePay, LinkAja
  accountNumber: string; // phone number / user ID
  accountHolder: string;
  isDefault?: boolean;
}

export interface SavedQrisAccount {
  id: string;
  name: string; // User-assigned custom name / label (e.g. "QRIS GoPay Pribadi", "QRIS Toko BCA")
  payload: string; // Raw EMVCo payload string
  merchantName: string; // Decoded merchant name from tag 59
  merchantCity?: string; // Decoded merchant city from tag 60
  isDefault?: boolean;
  isActive?: boolean; // Whether QRIS is active for new sessions (default true)
  createdAt: number;
  updatedAt?: number;
  revision?: number;
  isDeleted?: boolean;
  deletedAt?: number;
  updatedByDevice?: string;
}

export interface UserPaymentSettings {
  bankAccounts: BankAccount[];
  eWallets: EWalletAccount[];
  qrisAccounts?: SavedQrisAccount[]; // Multiple saved QRIS accounts with user-assigned names
  bankPaymentInfo?: string;
  defaultQrisPayload?: string;
  defaultQrisMerchantName?: string;
  defaultQrisId?: string;
  updatedAt?: number;
}

export interface BillSession {
  id: string;
  name: string;
  location?: string;
  date: string;
  currency: string;
  members: Member[];
  receipts: Receipt[];
  memberGlobalDiscounts?: Record<string, number>; // Per-person nominal discount applied to consolidated total across all bills
  globalDiscount?: number; // Legacy bill-level discount fallback (or computed sum)
  payerMemberId?: string; // Member who fronted/paid the bill (auto lunas)
  merchantQrisPayload?: string;
  merchantQrisInfo?: MerchantQrisInfo;
  merchantQrisName?: string; // Custom label / name of the chosen QRIS for this session
  selectedQrisId?: string; // ID of the saved QRIS selected for this session
  selectedQrisIds?: string[]; // Multiple active QRIS IDs enabled for this session / Payment Hub
  includeQris?: boolean; // Option to include or exclude QRIS in this bill session
  paymentStatuses: Record<string, PaymentStatus>; // memberId -> status
  bankPaymentInfo?: string; // e.g. BCA 123456789 a.n. Nama
  bankAccounts?: BankAccount[];
  eWallets?: EWalletAccount[];
  selectedBankAccountIds?: string[]; // Custom selected bank accounts for this session
  selectedEWalletIds?: string[]; // Custom selected e-wallets for this session
  paymentHub?: PaymentHubConfig;
  syncState?: SyncState;
  userId?: string;
  userEmail?: string;
  createdAt: number;
  updatedAt: number;
}

export interface SavedPerson {
  id: string;
  name: string;
  color: string;
  phoneNumber?: string;
  bankAccount?: string;
  bankInfo?: string; // e.g. "BCA 827192831 a/n Budi"
  createdAt: number;
}

export interface SavedCircle {
  id: string;
  name: string;
  emoji?: string;
  color?: string;
  members: Member[];
  createdAt: number;
}

export interface MemberChargeShare {
  chargeId: string;
  name: string;
  category: ChargeCategory;
  type: ChargeType;
  amount: number;
  isInclusive?: boolean;
}

export interface MemberItemDiscountShare {
  id?: string;
  name: string;
  amount: number;
  percentage?: number | null;
  source?: ItemDiscountSource | null;
  ocrStatus?: ItemDiscountOcrStatus;
}

export interface MemberReceiptBreakdown {
  receiptId: string;
  receiptName: string;
  merchantName: string;
  items: {
    itemId: string;
    itemName: string;
    quantity: number;
    unitPrice: number;
    grossAmount?: number;
    itemDiscountTotal?: number;
    discountEntries?: MemberItemDiscountShare[];
    portions: number;
    totalPortions: number;
    amount: number;
    isShared: boolean;
    memberQuantity?: number;
  }[];
  itemSubtotal: number;
  itemDiscountTotal?: number;
  taxShare: number;
  serviceShare: number;
  discountShare: number;
  personalDiscount?: number;
  totalDiscount: number;
  feeShare: number;
  chargeShares?: MemberChargeShare[];
  netTotal: number;
}

export interface MemberConsolidatedBill {
  memberId: string;
  memberName: string;
  avatar?: string;
  color: string;
  isPayer?: boolean;
  receiptBreakdowns: MemberReceiptBreakdown[];
  totalItemSubtotal: number;
  totalItemDiscount?: number;
  totalTax: number;
  totalService: number;
  totalDiscount: number;
  receiptDiscountTotal?: number;
  globalDiscountShare?: number;
  preGlobalTotal?: number;
  totalPersonalDiscount?: number;
  totalFees: number;
  finalTotal: number;
  paymentStatus: PaymentStatus;
  qrisPayload?: string;
  qrisError?: string;
}

export interface ReceiptCalculationResult {
  receiptId: string;
  merchantName: string;
  receiptGrandTotal: number;
  membersAllocatedSum: number;
  unallocatedItemsCount: number;
  isReceiptReconciled: boolean;
  discrepancy: number;
}

export interface SessionCalculationResult {
  totalReceipts: number;
  preGlobalGrandTotal?: number;
  itemDiscountTotal?: number;
  receiptDiscountTotal?: number;
  globalDiscount?: number;
  totalDiscount?: number;
  grandTotal: number;
  allocatedGrandTotal: number;
  isReconciled: boolean;
  discrepancy: number;
  members: MemberConsolidatedBill[];
  receiptCalculations: ReceiptCalculationResult[];
  unallocatedItemsTotal: number;
}

// TLV types for EMVCo / QRIS
export interface TLVNode {
  tag: string;
  length: number;
  value: string;
}
