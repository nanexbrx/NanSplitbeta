# Desain Merah Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Apply the approved red "C Fokus" design to the owner app and the public Payment Hub (Vercel).

**Architecture:** Colours, weights and focus styles become semantic tokens in `src/index.css`; components only use those tokens. Then the main screens are re-laid out around one big red card and one bottom bar. Handlers, services and calculations are untouched.

**Tech Stack:** React 19, Tailwind 4, Vite 6.

**Spec:** https://claude.ai/artifact/FyeG1ZEt1Usa5rEqP7AsG9 (rows C, C Payment Hub, C Langkah baru, C Membuat Payment Hub)

## Global Constraints

- UI only: no change in `src/services`, `server`, `api`, rules, or any handler body.
- Tokens: base #120d0e, surface #1d1516, raised #2b2021, ink #f7f3f3, muted #b3a6a7, card #b0101a, on-card #ffdcdc, brand #d61f2b, success #6fcf97, warn #f5bd4f.
- Text contrast >= 4.5:1. No text under 12px. Primary buttons >= 44px high. No emoji in new copy.
- QR codes, receipts, proof photos and exported PNG bills stay on white.
- Copy is short Indonesian. The QRIS button keeps its share-to-bank behaviour.
- Nothing is pushed.

## Review Focus

- QR on a dark background: must keep a white quiet zone, or bank apps cannot scan it.
- Exported PNG bill: must stay readable on white in WhatsApp.
- 20 members or long names at 375px: no sideways scroll, no hidden amount.
- Closed bill or rejected proof: the message must still be visible without opening anything.
- No payment method active: the friend still sees whom to contact.

## Tasks

- [ ] 1. Tokens in `src/index.css`, class migration in all components, `index.html` splash. Check: no slate/indigo classes left outside `BillExportCards.tsx`; all tests and tsc pass.
- [ ] 2. Friend view in `PaymentHubPage.tsx`, `PublicHubPortal.tsx`. Check: hub tests pass; screenshots at 375 and 1280.
- [ ] 3. `Navbar.tsx`, `HomeScreen.tsx`, `ConsolidatedBillingStep.tsx`, `QrisModal.tsx`.
- [ ] 4. `PaymentHubManageModal.tsx` (create, progress, two links), `PayerPaymentDashboard.tsx`.
- [ ] 5. `SessionSetupStep`, `MembersStep`, `ReceiptScannerStep`, `ReceiptReviewStep`, `ItemAllocationStep`, `MultiReceiptOverview`.
- [ ] 6. Full tests, tsc, build, contrast and touch-target audit, before/after images, code review.
