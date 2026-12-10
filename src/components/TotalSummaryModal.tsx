import React, { useRef, useState } from 'react';
import { X, Download, Share2, Loader2, Copy, Check, MessageCircle, ShieldCheck } from 'lucide-react';
import { BillSession, MemberConsolidatedBill } from '../types';
import { TotalSummaryExportCard } from './BillExportCards';
import { shareOrDownloadPng, captureElementToPng, downloadFile } from '../services/imageExporter';
import { formatCurrency } from '../utils/currency';
import { StorageService } from '../services/storage';

interface TotalSummaryModalProps {
  session: BillSession;
  grandTotal: number;
  preGlobalGrandTotal?: number;
  receiptDiscountTotal?: number;
  globalDiscount?: number;
  totalDiscount?: number;
  memberBills: MemberConsolidatedBill[];
  currency?: string;
  onClose: () => void;
}

export const TotalSummaryModal: React.FC<TotalSummaryModalProps> = ({
  session,
  grandTotal,
  preGlobalGrandTotal,
  receiptDiscountTotal,
  globalDiscount,
  totalDiscount,
  memberBills,
  currency = 'IDR',
  onClose,
}) => {
  const cardRef = useRef<HTMLDivElement>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const resolvedItemDiscount = memberBills.reduce((s, m) => s + (m.totalItemDiscount || 0), 0);
  const resolvedGlobalDiscount =
    globalDiscount !== undefined
      ? globalDiscount
      : memberBills.reduce((s, m) => s + (m.globalDiscountShare || 0), 0) ||
        Math.max(0, Number(session.globalDiscount) || 0);
  const resolvedReceiptDiscount =
    receiptDiscountTotal !== undefined
      ? receiptDiscountTotal
      : memberBills.reduce((s, m) => s + (m.receiptDiscountTotal || 0), 0);
  const resolvedTotalDiscount =
    totalDiscount !== undefined ? totalDiscount : resolvedItemDiscount + resolvedReceiptDiscount + resolvedGlobalDiscount;

  const generateFullSummaryText = (): string => {
    const payerMember = memberBills.find((m) => m.isPayer || session.payerMemberId === m.memberId);
    let text = `🧾 *REKAPITULASI TOTAL SPLIT BILL*\n`;
    text += `📌 *${session.name || 'Patungan Bersama'}*\n`;
    text += `📅 ${session.date || new Date().toLocaleDateString('id-ID')}\n`;
    if (session.location) text += `📍 ${session.location}\n`;
    if (payerMember) {
      text += `👑 *Payer*: ${payerMember.memberName}\n`;
    }
    text += `──────────────────\n`;
    if (resolvedTotalDiscount > 0 || resolvedGlobalDiscount > 0 || resolvedItemDiscount > 0) {
      if (preGlobalGrandTotal && preGlobalGrandTotal > grandTotal) {
        text += `Subtotal Sebelum Diskon Total: ${formatCurrency(preGlobalGrandTotal, currency)}\n`;
      }
      if (resolvedItemDiscount > 0) {
        text += `🏷️ Diskon Item: -${formatCurrency(resolvedItemDiscount, currency)}\n`;
      }
      if (resolvedReceiptDiscount > 0) {
        text += `🏷️ Diskon Per Struk: -${formatCurrency(resolvedReceiptDiscount, currency)}\n`;
      }
      if (resolvedGlobalDiscount > 0) {
        text += `🎟️ Diskon Total Semua Bill (Per Orang): -${formatCurrency(resolvedGlobalDiscount, currency)}\n`;
      }
      text += `💚 *Total Diskon*: -${formatCurrency(resolvedTotalDiscount, currency)}\n`;
    }
    text += `💵 *TOTAL SEMUA: ${formatCurrency(grandTotal, currency)}*\n`;
    text += `👥 *${memberBills.length} Anggota:*\n\n`;

    memberBills.forEach((m) => {
      const isPayer = m.isPayer || session.payerMemberId === m.memberId;
      const status = isPayer
        ? '👑 Payer'
        : m.paymentStatus === 'manually_paid'
        ? '✅ Lunas'
        : '⏳ Belum Bayar';
      const discInfo =
        m.totalDiscount && m.totalDiscount > 0
          ? ` [Diskon: -${formatCurrency(m.totalDiscount, currency)}]`
          : '';
      text += `• *${m.memberName}*: ${formatCurrency(m.finalTotal, currency)}${discInfo} (${status})\n`;
    });

    text += `──────────────────\n`;
    if (payerMember) {
      text += `💸 Mohon transfer ke: ${payerMember.memberName}\n`;
    }
    const { bankAccounts, eWallets, formattedInfo: sessionPaymentInfo, includeQris, isCustomSelection } = StorageService.resolveSessionPaymentMethods(session);
    if (bankAccounts.length > 0 || eWallets.length > 0) {
      text += `\n💳 *Tujuan Transfer*:\n`;
      bankAccounts.forEach((b) => {
        text += `• ${b.bankName}: ${b.accountNumber} (a.n. ${b.accountHolder})\n`;
      });
      eWallets.forEach((w) => {
        text += `• ${w.walletType}: ${w.accountNumber} (a.n. ${w.accountHolder})\n`;
      });
    } else if (sessionPaymentInfo && !isCustomSelection) {
      text += `💳 ${sessionPaymentInfo}\n`;
    }
    if (includeQris) {
      text += `📱 *QRIS*: QR dinamis tersedia pada gambar rekap terlampir\n`;
    }
    text += `Dihitung dengan presisi via NanSplit (Selisih Rp 0)\n`;

    return text;
  };

  const handleSharePng = async () => {
    if (!cardRef.current || isExporting) return;
    setIsExporting(true);
    setExportFeedback('Memproses gambar PNG...');

    const fileName = `rekap-total-${(session.name || 'split-bill')
      .toLowerCase()
      .replace(/\s+/g, '-')}.png`;

    try {
      const res = await shareOrDownloadPng(
        cardRef.current,
        fileName,
        `Rekap Split Bill: ${session.name || 'Total'} - ${formatCurrency(grandTotal, currency)}`,
        `Ringkasan lengkap split bill semua member (${memberBills.length} orang): ${formatCurrency(
          grandTotal,
          currency
        )}`
      );

      if (res.shared) {
        setExportFeedback('Berhasil dibagikan!');
      } else if (res.downloaded) {
        setExportFeedback('Gambar PNG berhasil diunduh!');
      }
    } catch (err) {
      console.error('PNG export error:', err);
      setExportFeedback('Gagal membuat gambar PNG');
    } finally {
      setIsExporting(false);
      setTimeout(() => setExportFeedback(null), 3000);
    }
  };

  const handleDownloadPngOnly = async () => {
    if (!cardRef.current || isExporting) return;
    setIsExporting(true);
    setExportFeedback('Mengunduh gambar...');

    const fileName = `rekap-total-${(session.name || 'split-bill')
      .toLowerCase()
      .replace(/\s+/g, '-')}.png`;

    try {
      const { dataUrl } = await captureElementToPng(cardRef.current, 2);
      downloadFile(dataUrl, fileName);
      setExportFeedback('Gambar tersimpan di perangkat!');
    } catch (err) {
      console.error('Direct download error:', err);
      setExportFeedback('Gagal mengunduh');
    } finally {
      setIsExporting(false);
      setTimeout(() => setExportFeedback(null), 3000);
    }
  };

  const handleCopySummaryText = () => {
    const text = generateFullSummaryText();
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleShareWhatsAppText = () => {
    const text = encodeURIComponent(generateFullSummaryText());
    const waUrl = `https://wa.me/?text=${text}`;
    try {
      const a = document.createElement('a');
      a.href = waUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch {
      window.location.href = waUrl;
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/65 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-3xl max-w-2xl w-full p-5 sm:p-6 shadow-2xl border border-slate-200 space-y-4 my-auto">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-slate-100 pb-3">
          <div>
            <div className="text-[10px] uppercase font-bold tracking-wider text-indigo-600">
              Rekapitulasi Total
            </div>
            <h3 className="font-bold text-slate-900 text-lg leading-tight">
              Ringkasan Split Bill Semua Member
            </h3>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Card Container */}
        <div className="bg-slate-100/70 p-3 rounded-2xl flex justify-center overflow-x-auto max-h-[480px] overflow-y-auto border border-slate-200/60">
          <div className="scale-90 sm:scale-95 origin-top transition-transform">
            <TotalSummaryExportCard
              session={session}
              grandTotal={grandTotal}
              preGlobalGrandTotal={preGlobalGrandTotal}
              receiptDiscountTotal={resolvedReceiptDiscount}
              globalDiscount={resolvedGlobalDiscount}
              totalDiscount={resolvedTotalDiscount}
              memberBills={memberBills}
              currency={currency}
              cardRef={cardRef}
            />
          </div>
        </div>

        {exportFeedback && (
          <div className="p-2.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-800 text-xs text-center font-semibold animate-in fade-in">
            {exportFeedback}
          </div>
        )}

        {/* Actions */}
        <div className="space-y-2 pt-1">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={handleSharePng}
              disabled={isExporting}
              className="py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 disabled:opacity-50 text-white text-xs font-bold rounded-xl shadow-xs transition-all flex items-center justify-center gap-1.5"
            >
              {isExporting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Share2 className="w-4 h-4" />
              )}
              <span>Share PNG Total</span>
            </button>

            <button
              type="button"
              onClick={handleDownloadPngOnly}
              disabled={isExporting}
              className="py-2.5 px-4 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-xl shadow-xs transition-colors flex items-center justify-center gap-1.5"
            >
              <Download className="w-4 h-4 text-slate-600" />
              <span>Unduh File PNG</span>
            </button>
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleShareWhatsAppText}
              className="flex-1 py-2 px-3 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-xs font-semibold rounded-xl transition-colors flex items-center justify-center gap-1.5"
            >
              <MessageCircle className="w-3.5 h-3.5 text-emerald-600" />
              <span>Share Teks ke WhatsApp Grup</span>
            </button>

            <button
              type="button"
              onClick={handleCopySummaryText}
              className="py-2 px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl transition-colors flex items-center justify-center gap-1.5"
              title="Salin rekap teks"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Tersalin!' : 'Salin Teks'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
