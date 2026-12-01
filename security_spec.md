# Security Specification: NanSplit 2.0 Payment Hub

## 1. Authentication & Authorization Matrix
- **Owner (`auth.uid == ownerUid`)**:
  - Reads/writes own `/sessions/{sessionId}` and `/settings/{userId}`.
  - Creates/updates own `/payment_hubs/{shareToken}` and `/payment_hubs/{shareToken}/member_details/{memberId}`.
  - Uploads/deletes receipt photos under `payment_hubs/{ownerUid}/{shareToken}/receipts/{receiptId}.jpg` (`<= 358,400` bytes, `image/jpeg`).
  - Accesses owner backend routes (`/api/payment-hub/owner/:shareToken/...`) only with a verified Firebase ID Token (`admin.auth().verifyIdToken()`), validated against `hub.ownerUid === decoded.uid`.
- **Public Visitor (Unauthenticated)**:
  - Cannot list `sessions`, `settings`, `payment_hubs`, `member_details`, or `proofs`.
  - Can `get /payment_hubs/{shareToken}` only when `isActive == true`.
  - Can `get /payment_hubs/{shareToken}/member_details/{memberId}` only when `isActive == true`.
  - Fetches receipt photos via `GET /api/payment-hub/:shareToken/receipt-image/:receiptId`, which checks `hub.isActive === true` on every request and returns `Cache-Control: private, no-store, max-age=0` (immediate revocation on deactivate/regenerate).
  - Uploads transfer proofs strictly through `POST /api/payment-hub/reserve-proof-slot` -> `POST /api/payment-hub/submit-proof` (direct Storage/Firestore client writes are denied).

- **Authorized Payer (`?hub=<shareToken>&payer=<payerKey>`)**:
  - Authenticates transparently with Firebase Auth (anonymous or current session) and proves possession of CSPRNG `payerKey` via `/payment_hubs/{shareToken}/payer_capabilities/{payerKey}`, `/payment_hubs/{shareToken}/payer_sessions/{visitorUid}`, and RTDB `/hub_payer_sessions/{ownerUid}/{shareToken}/{payerKey}/{visitorUid}` validated against server-hidden `payer_secret/credential` and `hub_payer_keys`.
  - Can update payment statuses (`membersSummary[].paymentStatus`, `member_details[].paymentStatus`), payment destinations (`bankAccounts`, `eWallets`, `hasQris`, `qrisMerchantName`, `payer_config/methods`, `member_details[].qrisPayload`), review/AI fields on `/hub_proofs`, `/hub_proof_refs` status, and session open/closed state in `/hub_registry/{ownerUid}/{shareToken}/members`.
  - CANNOT alter original Bill session data (`sessionName`, `location`, `date`, `currency`, `grandTotal`, discounts, receipt items, allocations, or member base shares `finalTotal`/`isPayer`).
- **Member Link Visitor (`?hub=<shareToken>`, or invalid/forged `?payer=`/`?role=`)**:
  - Cannot write `payer_sessions`, `payer_config`, `payment_hubs`, `member_details`, or `hub_registry`, cannot list other members' transfer proofs, and can only upload proofs into own `$visitorUid` slot while the session is open and active.

## 2. Invariants
- **Payment Approval Invariant**:
  - AI proof reading sets `proofs.status = 'pending_review'` and `aiHintStatus` only; it never approves a proof or sets `paymentStatus = 'manually_paid'`.
  - Proof review updates `proofs.status` (`approved` / `rejected`) only; marking `paymentStatus = 'manually_paid'` requires explicit Owner or verified Payer confirmation (or verified signed AI auto-LUNAS policy).
- **Capability Secret Isolation**:
  - `payer_secret/credential` (Firestore) and `hub_payer_keys` (RTDB) deny all client reads (`read: false`). Spoofed `?role=payer` or mismatched `?payer=` tokens cannot write `payer_sessions` or `hub_payer_sessions`, so all elevated permissions are denied at the Firebase Security Rules layer.
- **Nested Map Allowlists**:
  - Element-by-element validators in `firestore.rules` enforce strict allowlists and core row immutability on `membersSummary`, `receiptsMeta`, `bankAccounts`, `eWallets`, `receiptBreakdowns`, and `payer_config/methods`.
