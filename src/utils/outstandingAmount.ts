import type { TransferProofSubmission } from '../types';

const UNFINISHED_STATUS = /gagal|fail|pending|proses|process|menunggu|batal|cancel|expired|kedaluwarsa/i;

function readTransfer(proof: TransferProofSubmission): { amount: number; reference: string } | null {
  if (proof.status === 'rejected') return null;
  const report = proof.verificationReport;
  if (report?.verdict === 'high_fraud_risk') return null;
  const extracted = report?.extracted;
  if (extracted?.transactionStatus && UNFINISHED_STATUS.test(extracted.transactionStatus)) return null;
  const amount = Math.round(
    extracted?.transactionAmount ?? extracted?.detectedAmount ?? proof.aiHint?.detectedAmount ?? 0
  );
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const reference = (extracted?.referenceNumber || extracted?.transactionReference || extracted?.transactionId || '')
    .replace(/\s+/g, '')
    .toLowerCase();
  return { amount, reference };
}

/**
 * What is still owed after a transfer that was too small, going by the member's own uploaded proofs.
 * Returns null when there is no shortfall. This only sets the amount to pay next: marking a member
 * as paid stays with the payer. The same transfer sent twice is counted once.
 */
export function getShortfall(
  total: number,
  proofs: TransferProofSubmission[]
): { paid: number; remaining: number } | null {
  const bill = Math.round(total);
  const counted: Array<{ amount: number; reference: string }> = [];
  for (const proof of proofs) {
    const transfer = readTransfer(proof);
    if (!transfer) continue;
    const isRepeat = counted.some((c) =>
      c.reference && transfer.reference
        ? c.reference === transfer.reference
        : c.amount === transfer.amount
    );
    if (!isRepeat) counted.push(transfer);
  }
  const paid = counted.reduce((sum, c) => sum + c.amount, 0);
  return paid > 0 && paid < bill ? { paid, remaining: bill - paid } : null;
}
