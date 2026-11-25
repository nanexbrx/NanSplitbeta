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

## 2. Invariants
- **Payment Approval Invariant**:
  - AI proof reading sets `proofs.status = 'pending_review'` and `aiHintStatus` only; it never approves a proof or sets `paymentStatus = 'manually_paid'`.
  - Owner proof review (`POST .../proofs/:proofId/review`) updates `proofs.status` (`approved` / `rejected`) only; it never sets `paymentStatus = 'manually_paid'`.
  - Changing `paymentStatus` to `manually_paid` requires explicit owner confirmation (`PATCH .../members/:memberId/status` with `explicitOwnerConfirmation: true` or explicit owner toggle in app).
- **Reservation, Anti-Replay, Idempotency & Crash Recovery**:
  - `POST /api/payment-hub/reserve-proof-slot`: verifies active hub + unpaid member + atomic persistent rate limits (`_server_rate_limits` / Upstash Redis), issues single-use `reservationId` + `reservationSecret` (stored only as SHA-256 `secretHash`).
  - `POST /api/payment-hub/submit-proof`: validates strict JPEG payload (`<= 358,400` bytes, magic bytes `FF D8 FF`), claims lease via Firestore transaction (`reserved -> processing`), binds `payloadSha256`, verifies GCS custom metadata `sha256` during crash recovery, commits proof metadata (`ownerUid` sourced from verified `payment_hubs/{shareToken}`) + `used` state in one transaction, and logs any failed rollback deletion to `_storage_orphans`.
- **Nested Map Allowlists**:
  - Unrolled element-by-element validators in `firestore.rules` enforce strict `keys().hasAll` + `keys().hasOnly` on `membersSummary`, `receiptsMeta` (no Storage path or URL fields), `bankAccounts`, `eWallets`, and `receiptBreakdowns`.
