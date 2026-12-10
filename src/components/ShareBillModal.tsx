import React, { useRef, useState } from 'react';
import { X, Copy, Check, Share2, MessageCircle, Download, Image as ImageIcon, FileText, Loader2, Crown } from 'lucide-react';
import { MemberConsolidatedBill, BillSession } from '../types';
import { formatCurrency } from '../utils/currency';
import { formatMemberQuantity } from '../services/calculationEngine';
import { PersonalBillExportCard } from './BillExportCards';
import { shareOrDownloadPng, downloadFile, captureElementToPng } from '../services/imageExporter';
import { StorageService } from '../services/storage';

interface ShareBillModalProps {
  member: MemberConsolidatedBill;
  session: BillSession;
  currency?: string;
  onClose: () => void;
}

export const ShareBillModal: React.FC<ShareBillModalProps> = ({
  member,
  session,
  currency = 'IDR',
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<'image' | 'text'>('image');
  const [copied, setCopied] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<string | null>(null);

  const isPayer = member.isPayer || session.payerMemberId === member.memberId;
  const payerMember = session.members.find((m) => m.id === session.payerMemberId);
  const cardRef = useRef<HTMLDivElement>(null);

  // Generate clean WhatsApp/Text formatted summary
  const generateShareText = (): string => {
    let text = `🧾 *${session.name || 'Split Bill'}*\n`;
    text += `👤 *Tagihan untuk ${member.memberName}* ${isPayer ? '(👑 Payer)' : ''}\n`;
    text += `──────────────────\n`;

    for (const breakdown of member.receiptBreakdowns) {
      text += `📍 *${breakdown.receiptName || breakdown.merchantName}*\n`;
      for (const item of breakdown.items) {
        const qtyText = formatMemberQuantity(
          item.memberQuantity ?? ((item.portions / (item.totalPortions || 1)) * (item.quantity || 1))
        );
        if (Array.isArray(item.discountEntries) && item.discountEntries.length > 0) {
          text += `• ${qtyText} ${item.itemName} — ${formatCurrency(item.grossAmount ?? item.amount, currency)}\n`;
          for (const de of item.discountEntries) {
            text += `  ${de.name} −${formatCurrency(de.amount, currency)}\n`;
          }
          text += `  Harga setelah diskon ${formatCurrency(item.amount, currency)}\n`;
        } else {
          text += `• ${qtyText} ${item.itemName}: ${formatCurrency(item.amount, currency)}\n`;
        }
      }
      if (breakdown.taxShare > 0) {
        text += `• Pajak: ${formatCurrency(breakdown.taxShare, currency)}\n`;
      }
      if (breakdown.serviceShare > 0) {
        text += `• Layanan: ${formatCurrency(breakdown.serviceShare, currency)}\n`;
      }
      if (breakdown.discountShare > 0) {
        text += `• Porsi Diskon Struk: -${formatCurrency(breakdown.discountShare, currency)}\n`;
      }
      if (breakdown.personalDiscount && breakdown.personalDiscount > 0) {
        text += `• Diskon Khusus (${member.memberName}): -${formatCurrency(breakdown.personalDiscount, currency)}\n`;
      }
      text += `\n`;
    }

    if ((member.globalDiscountShare || 0) > 0) {
      text += `🎟️ Diskon Total Semua Bill (${member.memberName}): -${formatCurrency(member.globalDiscountShare || 0, currency)}\n`;
    }
    text += `──────────────────\n`;
    text += `💰 *TOTAL: ${formatCurrency(member.finalTotal, currency)}*\n`;
    if (isPayer) {
      text += `👑 *Status*: Lunas (Payer)\n`;
    } else {
      const isPaid = member.paymentStatus === 'manually_paid';
      text += `📌 *Status*: ${isPaid ? '✅ LUNAS' : '⏳ BELUM BAYAR'}\n`;
      if (payerMember) {
        text += `💸 *Mohon transfer ke*: ${payerMember.name}\n`;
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
        text += `\n💳 ${sessionPaymentInfo}\n`;
      }
      if (includeQris) {
        text += `📱 *QRIS*: Scan QR pada gambar struk terlampir\n`;
      }
    }

    return text;
  };

  const handleCopyText = () => {
    const text = generateShareText();
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleShareWhatsApp = () => {
    const text = encodeURIComponent(generateShareText());
    const waUrl = `https://wa.me/?text=${text}`;
    const link = document.createElement('a');
    link.href = waUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleSharePng = async () => {
    if (!cardRef.current || isExporting) return;
    setIsExporting(true);
    setExportFeedback('Memproses gambar PNG...');

    const fileName = `tagihan-${member.memberName.toLowerCase().replace(/\s+/g, '-')}-${Math.round(
      member.finalTotal
    )}.png`;

    try {
      const res = await shareOrDownloadPng(
        cardRef.current,
        fileName,
        `Tagihan Split Bill ${member.memberName} - ${formatCurrency(member.finalTotal, currency)}`,
        `Rincian tagihan split bill untuk ${member.memberName}: ${formatCurrency(member.finalTotal, currency)}`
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

    const fileName = `tagihan-${member.memberName.toLowerCase().replace(/\s+/g, '-')}.png`;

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

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/65 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-3xl max-w-lg w-full p-5 sm:p-6 shadow-2xl border border-slate-200 space-y-4 my-auto">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2.5">
            <div
              className="w-10 h-10 rounded-xl flex items-center justify-center text-white text-sm font-bold shrink-0 shadow-xs"
              style={{ backgroundColor: member.color || '#4F46E5' }}
            >
              {member.memberName.charAt(0).toUpperCase()}
            </div>
            <div>
              <div className="text-[10px] uppercase font-bold tracking-wider text-slate-400 flex items-center gap-1.5">
                <span>Kirim Tagihan Personal</span>
                {isPayer && (
                  <span className="bg-amber-100 text-amber-900 border border-amber-300 px-1.5 py-0.2 rounded font-extrabold flex items-center gap-0.5 text-[9px]">
                    <Crown className="w-2.5 h-2.5 fill-amber-500 text-amber-600" />
                    Payer
                  </span>
                )}
              </div>
              <h3 className="font-bold text-slate-900 text-lg leading-tight">
                {member.memberName}
              </h3>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Toggle: PNG Image vs WhatsApp Text */}
        <div className="flex bg-slate-100 p-1 rounded-xl gap-1 text-xs font-semibold">
          <button
            type="button"
            onClick={() => setActiveTab('image')}
            className={`flex-1 py-2 px-3 rounded-lg transition-all flex items-center justify-center gap-1.5 ${
              activeTab === 'image'
                ? 'bg-white text-slate-900 shadow-xs font-bold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ImageIcon className="w-4 h-4 text-indigo-600" />
            <span>Kartu Struk PNG (Include QRIS)</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('text')}
            className={`flex-1 py-2 px-3 rounded-lg transition-all flex items-center justify-center gap-1.5 ${
              activeTab === 'text'
                ? 'bg-white text-slate-900 shadow-xs font-bold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileText className="w-4 h-4 text-emerald-600" />
            <span>Teks WhatsApp</span>
          </button>
        </div>

        {/* TAB 1: PNG Preview & Actions */}
        {activeTab === 'image' && (
          <div className="space-y-4">
            {/* Scrollable Card Container */}
            <div className="bg-slate-100/70 p-3 rounded-2xl flex justify-center overflow-x-auto max-h-[380px] overflow-y-auto border border-slate-200/60">
              <div className="scale-90 sm:scale-95 origin-top transition-transform">
                <PersonalBillExportCard
                  member={member}
                  session={session}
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

            {/* PNG Actions */}
            <div className="grid grid-cols-2 gap-2 pt-1">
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
                <span>Share PNG Langsung</span>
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
          </div>
        )}

        {/* TAB 2: Text Breakdown & Actions */}
        {activeTab === 'text' && (
          <div className="space-y-4">
            {/* Formatted Bill Card Preview */}
            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3 font-mono text-xs text-slate-800 max-h-64 overflow-y-auto">
              <div className="border-b border-slate-200 pb-2">
                <div className="font-bold text-slate-900">{session.name || 'Split Bill'}</div>
                <div className="text-slate-500">Rincian tagihan untuk {member.memberName}</div>
              </div>

              {member.receiptBreakdowns.map((b) => (
                <div key={b.receiptId} className="space-y-1">
                  <div className="font-bold text-slate-700">{b.receiptName || b.merchantName}</div>
                  {b.items.map((i) => {
                    const qtyText = formatMemberQuantity(
                      i.memberQuantity ?? ((i.portions / (i.totalPortions || 1)) * (i.quantity || 1))
                    );
                    const hasItemDiscounts = Array.isArray(i.discountEntries) && i.discountEntries.length > 0;
                    if (!hasItemDiscounts) {
                      return (
                        <div key={i.itemId} className="flex justify-between gap-2">
                          <span className="truncate text-slate-700">
                            <span className="font-bold text-slate-900 mr-1.5">{qtyText}</span>
                            {i.itemName}
                          </span>
                          <span className="font-bold shrink-0">{formatCurrency(i.amount, currency)}</span>
                        </div>
                      );
                    }
                    return (
                      <div key={i.itemId} className="space-y-0.5">
                        <div className="flex justify-between gap-2">
                          <span className="truncate text-slate-700">
                            <span className="font-bold text-slate-900 mr-1.5">{qtyText}</span>
                            {i.itemName}
                          </span>
                          <span className="text-slate-500 shrink-0">
                            {formatCurrency(i.grossAmount ?? i.amount, currency)}
                          </span>
                        </div>
                        <div className="pl-3 space-y-0.5 text-[11px]">
                          {i.discountEntries!.map((de, dIdx) => (
                            <div key={`${i.itemId}_disc_${dIdx}`} className="flex justify-between text-emerald-700">
                              <span>{de.name}</span>
                              <span>−{formatCurrency(de.amount, currency)}</span>
                            </div>
                          ))}
                          <div className="flex justify-between font-bold text-slate-900">
                            <span>Harga setelah diskon</span>
                            <span>{formatCurrency(i.amount, currency)}</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  {b.taxShare > 0 && (
                    <div className="flex justify-between text-slate-500">
                      <span>Pajak</span>
                      <span>{formatCurrency(b.taxShare, currency)}</span>
                    </div>
                  )}
                  {b.serviceShare > 0 && (
                    <div className="flex justify-between text-slate-500">
                      <span>Layanan</span>
                      <span>{formatCurrency(b.serviceShare, currency)}</span>
                    </div>
                  )}
                  {b.discountShare > 0 && (
                    <div className="flex justify-between text-rose-600">
                      <span>Diskon Struk</span>
                      <span>-{formatCurrency(b.discountShare, currency)}</span>
                    </div>
                  )}
                  {b.personalDiscount && b.personalDiscount > 0 ? (
                    <div className="flex justify-between text-rose-600 font-medium">
                      <span>Diskon Khusus ({member.memberName})</span>
                      <span>-{formatCurrency(b.personalDiscount, currency)}</span>
                    </div>
                  ) : null}
                </div>
              ))}

              {(member.globalDiscountShare || 0) > 0 && (
                <div className="flex justify-between text-rose-600 font-bold border-t border-slate-200 pt-2">
                  <span>Diskon Global Bill (Proporsional)</span>
                  <span>-{formatCurrency(member.globalDiscountShare || 0, currency)}</span>
                </div>
              )}

              <div className="border-t-2 border-slate-300 pt-2 flex justify-between items-center text-sm font-bold text-slate-900">
                <span>TOTAL HARUS DIBAYAR</span>
                <span className="text-indigo-600 font-extrabold">
                  {formatCurrency(member.finalTotal, currency)}
                </span>
              </div>
            </div>

            {/* Share buttons */}
            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={handleShareWhatsApp}
                className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white text-xs font-semibold rounded-xl transition-all flex items-center justify-center gap-2 shadow-xs"
              >
                <MessageCircle className="w-4 h-4" />
                <span>Kirim via WhatsApp (Teks)</span>
              </button>

              <button
                type="button"
                onClick={handleCopyText}
                className="w-full py-2.5 bg-white border border-slate-200 hover:bg-slate-50 active:bg-slate-100 text-slate-700 text-xs font-semibold rounded-xl transition-colors flex items-center justify-center gap-2 shadow-xs"
              >
                {copied ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                <span>{copied ? 'Tersalin ke Clipboard!' : 'Salin Ringkasan Teks'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

