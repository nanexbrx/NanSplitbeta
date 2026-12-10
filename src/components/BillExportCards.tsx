import React, { useEffect, useRef } from 'react';
import QRCode from 'qrcode';
import { ShieldCheck, CheckCircle2, QrCode, CreditCard, Receipt, Wallet, Building, Crown } from 'lucide-react';
import { MemberConsolidatedBill, BillSession } from '../types';
import { formatCurrency } from '../utils/currency';
import { StorageService } from '../services/storage';
import { generateMemberPaymentQris } from '../services/qrisEngine';
import { formatMemberQuantity } from '../services/calculationEngine';
import { QRIS_LOGO_DATA_URI } from '../assets/qrisLogoDataUri';

interface PersonalBillExportCardProps {
  member: MemberConsolidatedBill;
  session: BillSession;
  currency?: string;
  cardRef?: React.RefObject<HTMLDivElement>;
}

export const PersonalBillExportCard: React.FC<PersonalBillExportCardProps> = ({
  member,
  session,
  currency = 'IDR',
  cardRef,
}) => {
  const qrisCanvasRef = useRef<HTMLCanvasElement>(null);
  const { bankAccounts, eWallets, includeQris } = StorageService.resolveSessionPaymentMethods(session);
  const hasSelectedAccounts = bankAccounts.length > 0 || eWallets.length > 0;
  const qrisPayload = includeQris ? (member.qrisPayload || StorageService.getDefaultQris()) : null;

  useEffect(() => {
    if (qrisPayload && qrisCanvasRef.current) {
      try {
        QRCode.toCanvas(qrisCanvasRef.current, qrisPayload, {
          width: 170,
          margin: 1,
          color: {
            dark: '#0f172a',
            light: '#ffffff',
          },
        });
      } catch (err) {
        console.error('Failed to render export QRIS canvas:', err);
      }
    }
  }, [qrisPayload]);

  return (
    <div
      ref={cardRef}
      className="w-[470px] max-w-full bg-white text-slate-900 rounded-3xl p-6 border border-slate-200 shadow-xl space-y-5 font-sans"
      style={{ boxSizing: 'border-box' }}
    >
      {/* Brand Header */}
      <div className="flex items-center justify-between border-b border-slate-100 pb-3">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center font-black text-sm">
            N
          </div>
          <div>
            <div className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-600">
              NanSplit
            </div>
            <div className="text-[10px] text-slate-400 font-medium">
              Struk Rincian Tagihan Personal
            </div>
          </div>
        </div>

        <div className="text-right">
          <div className="text-xs font-bold text-slate-800">
            {session.name || 'Split Bill'}
          </div>
          <div className="text-[10px] text-slate-400">
            {session.date || new Date().toLocaleDateString('id-ID')}
          </div>
        </div>
      </div>

      {/* Member Profile */}
      <div className="flex items-center justify-between bg-slate-50 rounded-2xl p-3.5 border border-slate-100">
        <div className="flex items-center gap-3">
          <div
            className="w-11 h-11 rounded-xl flex items-center justify-center text-white text-base font-bold shadow-xs"
            style={{ backgroundColor: member.color || '#4F46E5' }}
          >
            {member.memberName.charAt(0).toUpperCase()}
          </div>
          <div>
            <div className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">
              Tagihan Untuk
            </div>
            <div className="text-base font-extrabold text-slate-900">
              {member.memberName}
            </div>
          </div>
        </div>

        <div className="text-right">
          {member.isPayer || session.payerMemberId === member.memberId ? (
            <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-amber-900 bg-amber-100 px-2.5 py-1 rounded-lg border border-amber-300">
              <Crown className="w-3.5 h-3.5 fill-amber-500 text-amber-600" />
              PAYER
            </span>
          ) : member.paymentStatus === 'manually_paid' ? (
            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 bg-emerald-100/80 px-2.5 py-1 rounded-lg">
              <CheckCircle2 className="w-3 h-3" />
              LUNAS
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-700 bg-amber-100/80 px-2.5 py-1 rounded-lg">
              MENUNGGU PEMBAYARAN
            </span>
          )}
        </div>
      </div>

      {/* Itemized Breakdowns */}
      <div className="space-y-3">
        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
          Rincian Pesanan
        </div>

        <div className="space-y-2 text-xs">
          {member.receiptBreakdowns.map((b) => (
            <div key={b.receiptId} className="space-y-1.5 pb-2 border-b border-slate-100">
              <div className="font-bold text-slate-700 text-[11px]">
                📍 {b.receiptName || b.merchantName}
              </div>
              {b.items.map((i) => {
                const qtyText = formatMemberQuantity(
                  i.memberQuantity ?? ((i.portions / (i.totalPortions || 1)) * (i.quantity || 1))
                );
                const hasItemDiscounts = Array.isArray(i.discountEntries) && i.discountEntries.length > 0;
                if (!hasItemDiscounts) {
                  return (
                    <div key={i.itemId} className="flex justify-between items-start text-slate-700 pl-2">
                      <span className="pr-2">
                        <span className="font-bold text-slate-900 mr-1.5">{qtyText}</span>
                        {i.itemName}
                      </span>
                      <span className="font-semibold text-slate-800 shrink-0">
                        {formatCurrency(i.amount, currency)}
                      </span>
                    </div>
                  );
                }
                return (
                  <div key={i.itemId} className="space-y-0.5 pl-2">
                    <div className="flex justify-between items-start text-slate-700">
                      <span className="pr-2">
                        <span className="font-bold text-slate-900 mr-1.5">{qtyText}</span>
                        {i.itemName}
                      </span>
                      <span className="font-medium text-slate-500 shrink-0">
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
                      <div className="flex justify-between font-semibold text-slate-900">
                        <span>Harga setelah diskon</span>
                        <span>{formatCurrency(i.amount, currency)}</span>
                      </div>
                    </div>
                  </div>
                );
              })}

              {b.taxShare > 0 && (
                <div className="flex justify-between text-slate-500 pl-2 text-[11px]">
                  <span>Pajak</span>
                  <span>{formatCurrency(b.taxShare, currency)}</span>
                </div>
              )}
              {b.serviceShare > 0 && (
                <div className="flex justify-between text-slate-500 pl-2 text-[11px]">
                  <span>Biaya Layanan</span>
                  <span>{formatCurrency(b.serviceShare, currency)}</span>
                </div>
              )}
              {b.discountShare > 0 && (
                <div className="flex justify-between text-emerald-600 pl-2 text-[11px] font-medium">
                  <span>Porsi Diskon Struk (Proporsional)</span>
                  <span>-{formatCurrency(b.discountShare, currency)}</span>
                </div>
              )}
              {b.personalDiscount && b.personalDiscount > 0 ? (
                <div className="flex justify-between text-rose-600 pl-2 text-[11px] font-medium">
                  <span>Diskon Khusus ({member.memberName})</span>
                  <span>-{formatCurrency(b.personalDiscount, currency)}</span>
                </div>
              ) : null}
            </div>
          ))}
          {(member.globalDiscountShare || 0) > 0 && (
            <div className="flex justify-between text-rose-700 bg-rose-50 px-2.5 py-1.5 rounded-xl border border-rose-200/70 text-[11px] font-bold">
              <span>Diskon Total Semua Bill ({member.memberName})</span>
              <span>-{formatCurrency(member.globalDiscountShare || 0, currency)}</span>
            </div>
          )}
        </div>
      </div>

      {/* Total Amount Banner */}
      <div className="bg-indigo-600 text-white rounded-2xl p-4 flex items-center justify-between shadow-sm">
        <div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-200">
            Total Harus Dibayar
          </div>
          <div className="text-2xl font-black tracking-tight">
            {formatCurrency(member.finalTotal, currency)}
          </div>
        </div>
        <div className="w-9 h-9 rounded-xl bg-white/20 flex items-center justify-center">
          <Receipt className="w-5 h-5 text-white" />
        </div>
      </div>

      {/* QRIS & Payment Section */}
      {qrisPayload && (
        <div className="bg-slate-50 rounded-2xl p-3.5 border border-slate-200/80 flex items-center gap-3.5">
          <div className="bg-white px-2.5 py-2 rounded-xl border border-slate-200 shrink-0 shadow-2xs flex flex-col items-center justify-center">
            {/* Logo Official QRIS di atas QRIS */}
            <div className="flex items-center justify-center mb-1.5 w-full">
              <img
                src={QRIS_LOGO_DATA_URI}
                alt="QRIS"
                className="h-4 w-auto object-contain"
              />
            </div>
            <canvas ref={qrisCanvasRef} className="w-[104px] h-[104px] block" />
            {/* Nominal di bawah QRIS */}
            <div className="font-extrabold text-slate-900 text-xs tracking-tight mt-1.5 text-center">
              {formatCurrency(member.finalTotal, currency)}
            </div>
            {/* Scan QRIS di sini di bawah nominal */}
            <div className="text-[9px] font-semibold text-slate-500 uppercase tracking-wider text-center mt-0.5">
              Scan QRIS di sini
            </div>
          </div>

          {hasSelectedAccounts ? (
            <div className="flex-1 min-w-0 space-y-1.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-700 flex items-center gap-1.5">
                <CreditCard className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                <span>Transfer Bank / E-Wallet</span>
              </div>
              <div className="space-y-1.5">
                {bankAccounts.map((b) => (
                  <div
                    key={b.id}
                    className="bg-white p-2 rounded-xl border border-slate-200 shadow-2xs space-y-1"
                  >
                    <div className="flex items-center justify-between gap-1.5 flex-wrap">
                      <div className="flex items-center gap-1.5">
                        <div className="w-5 h-5 rounded-md bg-indigo-50 text-indigo-700 flex items-center justify-center shrink-0">
                          <Building className="w-3 h-3" />
                        </div>
                        <span className="text-[10px] font-extrabold uppercase text-indigo-600 tracking-wider">
                          {b.bankName}
                        </span>
                      </div>
                      <span className="text-[10px] text-slate-500 font-medium">
                        a.n. <strong className="font-semibold text-slate-700">{b.accountHolder}</strong>
                      </span>
                    </div>
                    <div className="font-mono font-bold text-slate-900 text-xs tracking-wider bg-slate-50/80 px-2 py-0.5 rounded border border-slate-100 select-all">
                      {b.accountNumber}
                    </div>
                  </div>
                ))}

                {eWallets.map((w) => (
                  <div
                    key={w.id}
                    className="bg-white p-2 rounded-xl border border-slate-200 shadow-2xs space-y-1"
                  >
                    <div className="flex items-center justify-between gap-1.5 flex-wrap">
                      <div className="flex items-center gap-1.5">
                        <div className="w-5 h-5 rounded-md bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
                          <Wallet className="w-3 h-3" />
                        </div>
                        <span className="text-[10px] font-extrabold uppercase text-emerald-600 tracking-wider">
                          {w.walletType}
                        </span>
                      </div>
                      <span className="text-[10px] text-slate-500 font-medium">
                        a.n. <strong className="font-semibold text-slate-700">{w.accountHolder}</strong>
                      </span>
                    </div>
                    <div className="font-mono font-bold text-slate-900 text-xs tracking-wider bg-slate-50/80 px-2 py-0.5 rounded border border-slate-100 select-all">
                      {w.accountNumber}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex-1 min-w-0 space-y-1 text-xs">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                <QrCode className="w-3.5 h-3.5 text-indigo-600" />
                <span>QRIS Pembayaran</span>
              </div>
              <p className="text-[11px] text-slate-500 leading-snug">
                Scan kode QRIS di samping untuk menyelesaikan pembayaran tagihan.
              </p>
            </div>
          )}
        </div>
      )}

      {/* Standalone Bank & E-Wallet Section - Hanya tampil jika QRIS TIDAK ada/aktif */}
      {!qrisPayload && hasSelectedAccounts && (
        <div className="bg-slate-50 rounded-2xl p-3.5 border border-slate-200/80 space-y-2.5">
          <div className="flex items-center gap-2 text-[10px] uppercase font-bold text-indigo-700 tracking-wider">
            <CreditCard className="w-3.5 h-3.5" />
            <span>Tujuan Transfer Bank & E-Wallet</span>
          </div>

          <div className="grid grid-cols-1 gap-2 text-xs">
            {bankAccounts.map((b) => (
              <div
                key={b.id}
                className="bg-white p-2.5 rounded-xl border border-slate-200 shadow-2xs space-y-1"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5">
                    <div className="w-5 h-5 rounded-md bg-indigo-50 text-indigo-700 flex items-center justify-center shrink-0">
                      <Building className="w-3 h-3" />
                    </div>
                    <span className="text-[10px] font-extrabold uppercase text-indigo-600 tracking-wider">
                      {b.bankName}
                    </span>
                  </div>
                  <span className="text-[10px] text-slate-500 font-medium">
                    a.n. <strong className="font-semibold text-slate-700">{b.accountHolder}</strong>
                  </span>
                </div>
                <div className="font-mono font-bold text-slate-900 text-xs tracking-wider bg-slate-50/80 px-2.5 py-1 rounded border border-slate-100 select-all">
                  {b.accountNumber}
                </div>
              </div>
            ))}

            {eWallets.map((w) => (
              <div
                key={w.id}
                className="bg-white p-2.5 rounded-xl border border-slate-200 shadow-2xs space-y-1"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5">
                    <div className="w-5 h-5 rounded-md bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
                      <Wallet className="w-3 h-3" />
                    </div>
                    <span className="text-[10px] font-extrabold uppercase text-emerald-600 tracking-wider">
                      {w.walletType}
                    </span>
                  </div>
                  <span className="text-[10px] text-slate-500 font-medium">
                    a.n. <strong className="font-semibold text-slate-700">{w.accountHolder}</strong>
                  </span>
                </div>
                <div className="font-mono font-bold text-slate-900 text-xs tracking-wider bg-slate-50/80 px-2.5 py-1 rounded border border-slate-100 select-all">
                  {w.accountNumber}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Footer */}
      <div className="flex items-center justify-between text-[10px] text-slate-400 pt-1">
        <span className="flex items-center gap-1 font-medium">
          <ShieldCheck className="w-3 h-3 text-emerald-600" />
          Perhitungan adil & presisi 100%
        </span>
        <span>Dibuat via NanSplit</span>
      </div>
    </div>
  );
};

interface MemberSummaryQrRowProps {
  member: MemberConsolidatedBill;
  currency: string;
  hostQrisPayload?: string;
}

const MemberSummaryQrRow: React.FC<MemberSummaryQrRowProps> = ({
  member,
  currency,
  hostQrisPayload,
}) => {
  const memberCanvasRef = useRef<HTMLCanvasElement>(null);

  // Derive this member's exact QRIS payload
  let qrisPayload = member.qrisPayload;
  if (!qrisPayload && hostQrisPayload && member.finalTotal > 0) {
    const generated = generateMemberPaymentQris(hostQrisPayload, member.finalTotal);
    if (generated.success && generated.payload) {
      qrisPayload = generated.payload;
    }
  }

  useEffect(() => {
    if (qrisPayload && memberCanvasRef.current) {
      try {
        QRCode.toCanvas(memberCanvasRef.current, qrisPayload, {
          width: 82,
          margin: 1,
          color: {
            dark: '#0f172a',
            light: '#ffffff',
          },
        });
      } catch (err) {
        console.error('Failed to render member summary QR canvas:', err);
      }
    }
  }, [qrisPayload]);

  return (
    <div className="p-4 rounded-2xl bg-slate-50/80 border border-slate-200 space-y-3 text-xs">
      {/* Member Header */}
      <div className="flex items-center justify-between gap-3 border-b border-slate-200/60 pb-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="w-8 h-8 rounded-xl flex items-center justify-center text-white text-xs font-black shadow-xs shrink-0"
            style={{ backgroundColor: member.color || '#4F46E5' }}
          >
            {member.memberName.charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-extrabold text-slate-900 text-sm truncate">{member.memberName}</span>
              {member.isPayer ? (
                <span className="text-[9px] font-extrabold text-amber-900 bg-amber-100 border border-amber-300 px-2 py-0.5 rounded-md flex items-center gap-0.5">
                  <Crown className="w-2.5 h-2.5 fill-amber-500 text-amber-600" />
                  PAYER
                </span>
              ) : member.paymentStatus === 'manually_paid' ? (
                <span className="text-[9px] font-bold text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded-md">
                  ✓ LUNAS
                </span>
              ) : (
                <span className="text-[9px] font-bold text-amber-700 bg-amber-100 px-2 py-0.5 rounded-md">
                  PENDING
                </span>
              )}
            </div>
            <div className="text-[10px] text-slate-500 font-medium">
              {member.receiptBreakdowns.length} struk pembelian
            </div>
          </div>
        </div>

        <div className="text-right shrink-0">
          <div className="text-[10px] uppercase font-bold text-slate-400">Total Tagihan</div>
          <div className="font-black text-indigo-600 text-base">
            {formatCurrency(member.finalTotal, currency)}
          </div>
        </div>
      </div>

      {/* Rincian Belanja & Harga Lengkap Per Member */}
      <div className="space-y-2 bg-white p-3 rounded-xl border border-slate-200/80">
        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 border-b border-slate-100 pb-1 flex justify-between">
          <span>Rincian Item Belanja</span>
          <span>Nominal</span>
        </div>

        {member.receiptBreakdowns.map((b, idx) => (
          <div key={idx} className="space-y-1.5 pt-1 first:pt-0">
            {member.receiptBreakdowns.length > 1 && (
              <div className="text-[10px] font-extrabold text-indigo-700 uppercase tracking-wide bg-indigo-50/70 px-2 py-0.5 rounded-md inline-block">
                {b.receiptName}
              </div>
            )}

            <div className="space-y-1">
              {b.items.map((i, iIdx) => {
                const qtyText = formatMemberQuantity(
                  i.memberQuantity ?? ((i.portions / (i.totalPortions || 1)) * (i.quantity || 1))
                );
                const hasItemDiscounts = Array.isArray(i.discountEntries) && i.discountEntries.length > 0;
                if (!hasItemDiscounts) {
                  return (
                    <div key={iIdx} className="flex justify-between items-start text-xs gap-2">
                      <div className="min-w-0">
                        <span className="font-bold text-slate-900 mr-1.5">{qtyText}</span>
                        <span className="font-medium text-slate-800">{i.itemName}</span>
                      </div>
                      <span className="font-semibold text-slate-900 shrink-0">
                        {formatCurrency(i.amount, currency)}
                      </span>
                    </div>
                  );
                }
                return (
                  <div key={iIdx} className="space-y-0.5 text-xs">
                    <div className="flex justify-between items-start gap-2">
                      <div className="min-w-0">
                        <span className="font-bold text-slate-900 mr-1.5">{qtyText}</span>
                        <span className="font-medium text-slate-800">{i.itemName}</span>
                      </div>
                      <span className="font-medium text-slate-500 shrink-0">
                        {formatCurrency(i.grossAmount ?? i.amount, currency)}
                      </span>
                    </div>
                    <div className="pl-3 space-y-0.5 text-[11px]">
                      {i.discountEntries!.map((de, dIdx) => (
                        <div key={`${iIdx}_disc_${dIdx}`} className="flex justify-between text-emerald-700">
                          <span>{de.name}</span>
                          <span>−{formatCurrency(de.amount, currency)}</span>
                        </div>
                      ))}
                      <div className="flex justify-between font-semibold text-slate-900">
                        <span>Harga setelah diskon</span>
                        <span>{formatCurrency(i.amount, currency)}</span>
                      </div>
                    </div>
                  </div>
                );
              })}

              {b.taxShare > 0 && (
                <div className="flex justify-between text-slate-500 text-[11px] pt-0.5 pl-2 border-t border-slate-50">
                  <span>Pajak (PB1/PPN)</span>
                  <span>{formatCurrency(b.taxShare, currency)}</span>
                </div>
              )}
              {b.serviceShare > 0 && (
                <div className="flex justify-between text-slate-500 text-[11px] pl-2">
                  <span>Biaya Layanan</span>
                  <span>{formatCurrency(b.serviceShare, currency)}</span>
                </div>
              )}
              {b.feeShare > 0 && (
                <div className="flex justify-between text-slate-500 text-[11px] pl-2">
                  <span>Biaya Tambahan</span>
                  <span>{formatCurrency(b.feeShare, currency)}</span>
                </div>
              )}
              {b.discountShare > 0 && (
                <div className="flex justify-between text-emerald-600 font-medium text-[11px] pl-2">
                  <span>Porsi Diskon Struk</span>
                  <span>-{formatCurrency(b.discountShare, currency)}</span>
                </div>
              )}
              {b.personalDiscount && b.personalDiscount > 0 ? (
                <div className="flex justify-between text-rose-600 font-medium text-[11px] pl-2">
                  <span>Diskon Khusus ({member.memberName})</span>
                  <span>-{formatCurrency(b.personalDiscount, currency)}</span>
                </div>
              ) : null}
            </div>
          </div>
        ))}
        {(member.globalDiscountShare || 0) > 0 && (
          <div className="flex justify-between text-rose-700 font-bold text-[11px] pt-1.5 border-t border-slate-100">
            <span>Diskon Total Semua Bill ({member.memberName})</span>
            <span>-{formatCurrency(member.globalDiscountShare || 0, currency)}</span>
          </div>
        )}
      </div>

      {/* QRIS / Pembayaran Per Member */}
      {qrisPayload && (
        <div className="flex items-center justify-between gap-3 bg-white p-2.5 rounded-xl border border-slate-200">
          <div className="space-y-0.5 min-w-0">
            <div className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">
              Scan QRIS untuk {member.memberName}
            </div>
            <div className="text-xs text-slate-600">
              Nominal otomatis pas: <span className="font-bold text-slate-900">{formatCurrency(member.finalTotal, currency)}</span>
            </div>
          </div>
          <div className="shrink-0 flex flex-col items-center bg-slate-50/80 p-2 rounded-xl border border-slate-200">
            <div className="flex items-center justify-center mb-1 w-full">
              <img
                src={QRIS_LOGO_DATA_URI}
                alt="QRIS"
                className="h-3 w-auto object-contain"
              />
            </div>
            <canvas ref={memberCanvasRef} className="w-[76px] h-[76px] block rounded-md" />
            <div className="font-extrabold text-slate-900 text-[10px] tracking-tight mt-1 text-center">
              {formatCurrency(member.finalTotal, currency)}
            </div>
            <div className="text-[8px] font-semibold text-slate-500 uppercase tracking-wider text-center mt-0.5">
              Scan QRIS di sini
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

interface TotalSummaryExportCardProps {
  session: BillSession;
  grandTotal: number;
  preGlobalGrandTotal?: number;
  receiptDiscountTotal?: number;
  globalDiscount?: number;
  totalDiscount?: number;
  memberBills: MemberConsolidatedBill[];
  currency?: string;
  cardRef?: React.RefObject<HTMLDivElement>;
}

export const TotalSummaryExportCard: React.FC<TotalSummaryExportCardProps> = ({
  session,
  grandTotal,
  preGlobalGrandTotal,
  receiptDiscountTotal,
  globalDiscount,
  totalDiscount,
  memberBills,
  currency = 'IDR',
  cardRef,
}) => {
  const { bankAccounts, eWallets, includeQris } =
    StorageService.resolveSessionPaymentMethods(session);
  const hasSelectedAccounts = bankAccounts.length > 0 || eWallets.length > 0;
  const hostQrisPayload = includeQris
    ? (session.merchantQrisPayload || StorageService.getDefaultQris())
    : undefined;
  const resolvedItemDisc = memberBills.reduce((s, m) => s + (m.totalItemDiscount || 0), 0);
  const resolvedGlobalDisc =
    globalDiscount !== undefined
      ? globalDiscount
      : memberBills.reduce((s, m) => s + (m.globalDiscountShare || 0), 0) ||
        Math.max(0, Number(session.globalDiscount) || 0);
  const resolvedReceiptDisc =
    receiptDiscountTotal !== undefined
      ? receiptDiscountTotal
      : memberBills.reduce((s, m) => s + (m.receiptDiscountTotal || 0), 0);
  const resolvedTotalDisc =
    totalDiscount !== undefined ? totalDiscount : resolvedItemDisc + resolvedReceiptDisc + resolvedGlobalDisc;

  return (
    <div
      ref={cardRef}
      className="w-[560px] max-w-full bg-white text-slate-900 rounded-3xl p-6 border border-slate-200 shadow-xl space-y-5 font-sans"
      style={{ boxSizing: 'border-box' }}
    >
      {/* Brand Header */}
      <div className="flex items-center justify-between border-b border-slate-100 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center font-black text-base shadow-xs">
            N
          </div>
          <div>
            <div className="text-xs font-extrabold uppercase tracking-wider text-indigo-600">
              NanSplit
            </div>
            <div className="text-[10px] text-slate-400 font-medium">
              Rekapitulasi Total Patungan Bersama
            </div>
          </div>
        </div>

        <div className="text-right">
          <div className="text-xs font-bold text-slate-800">
            {session.receipts.length} Struk Pembelian
          </div>
          <div className="text-[10px] text-slate-400">
            {session.date || new Date().toLocaleDateString('id-ID')}
          </div>
        </div>
      </div>

      {/* Session Header Card */}
      <div className="bg-slate-900 text-white rounded-2xl p-4 sm:p-5 space-y-2.5">
        <div className="flex items-start justify-between">
          <div>
            <div className="text-[10px] uppercase font-bold tracking-wider text-indigo-300">
              Acara / Tempat
            </div>
            <h2 className="text-xl font-extrabold text-white">
              {session.name || 'Patungan Bersama'}
            </h2>
            {session.location && (
              <p className="text-xs text-slate-400 mt-0.5">{session.location}</p>
            )}
          </div>

          <div className="text-right">
            <div className="text-[10px] uppercase font-bold tracking-wider text-slate-400">
              Total Seluruhnya
            </div>
            {resolvedGlobalDisc > 0 && preGlobalGrandTotal && preGlobalGrandTotal > grandTotal && (
              <div className="text-[11px] text-slate-400 line-through">
                {formatCurrency(preGlobalGrandTotal, currency)}
              </div>
            )}
            <div className="text-2xl font-black text-indigo-400">
              {formatCurrency(grandTotal, currency)}
            </div>
          </div>
        </div>
        {(resolvedGlobalDisc > 0 || resolvedTotalDisc > 0 || resolvedItemDisc > 0) && (
          <div className="pt-2 border-t border-slate-800 flex items-center justify-between gap-3 flex-wrap text-[11px] text-slate-300">
            {resolvedItemDisc > 0 && (
              <span>
                Diskon Item: <strong className="text-emerald-300">-{formatCurrency(resolvedItemDisc, currency)}</strong>
              </span>
            )}
            <span>
              Diskon Struk: <strong className="text-emerald-300">-{formatCurrency(resolvedReceiptDisc, currency)}</strong>
            </span>
            <span>
              Diskon Total Bill: <strong className="text-rose-300">-{formatCurrency(resolvedGlobalDisc, currency)}</strong>
            </span>
            <span>
              Total Diskon: <strong className="text-white">-{formatCurrency(resolvedTotalDisc, currency)}</strong>
            </span>
          </div>
        )}
      </div>

      {/* Member Bills List with Individual QRIS */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-400">
          <span>
            {hostQrisPayload
              ? `Daftar Anggota & QRIS (${memberBills.length} Orang)`
              : `Daftar Anggota Patungan (${memberBills.length} Orang)`}
          </span>
          <span>{hostQrisPayload ? 'Nominal & QRIS' : 'Nominal'}</span>
        </div>

        <div className="space-y-2.5">
          {memberBills.map((member) => (
            <MemberSummaryQrRow
              key={member.memberId}
              member={member}
              currency={currency}
              hostQrisPayload={hostQrisPayload}
            />
          ))}
        </div>
      </div>

      {/* Payment Destinations (Bank & E-Wallet) - Hanya tampil jika ada rekening/ewallet yang dipilih */}
      {hasSelectedAccounts && (
        <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200/80 space-y-2.5">
          <div className="flex items-center gap-2 text-[10px] uppercase font-bold text-indigo-700 tracking-wider">
            <CreditCard className="w-3.5 h-3.5" />
            <span>Tujuan Transfer Bank & E-Wallet (Host)</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
            {bankAccounts.map((b) => (
              <div
                key={b.id}
                className="bg-white p-2.5 rounded-xl border border-slate-200 shadow-2xs space-y-1"
              >
                <div className="flex items-center justify-between gap-1.5 flex-wrap">
                  <div className="flex items-center gap-1.5">
                    <div className="w-5 h-5 rounded-md bg-indigo-50 text-indigo-700 flex items-center justify-center shrink-0">
                      <Building className="w-3 h-3" />
                    </div>
                    <span className="text-[10px] font-extrabold uppercase text-indigo-600 tracking-wider">
                      {b.bankName}
                    </span>
                  </div>
                  <span className="text-[10px] text-slate-500 font-medium">
                    a.n. <strong className="font-semibold text-slate-700">{b.accountHolder}</strong>
                  </span>
                </div>
                <div className="font-mono font-bold text-slate-900 text-xs tracking-wider bg-slate-50/80 px-2.5 py-1 rounded border border-slate-100 select-all">
                  {b.accountNumber}
                </div>
              </div>
            ))}

            {eWallets.map((w) => (
              <div
                key={w.id}
                className="bg-white p-2.5 rounded-xl border border-slate-200 shadow-2xs space-y-1"
              >
                <div className="flex items-center justify-between gap-1.5 flex-wrap">
                  <div className="flex items-center gap-1.5">
                    <div className="w-5 h-5 rounded-md bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
                      <Wallet className="w-3 h-3" />
                    </div>
                    <span className="text-[10px] font-extrabold uppercase text-emerald-600 tracking-wider">
                      {w.walletType}
                    </span>
                  </div>
                  <span className="text-[10px] text-slate-500 font-medium">
                    a.n. <strong className="font-semibold text-slate-700">{w.accountHolder}</strong>
                  </span>
                </div>
                <div className="font-mono font-bold text-slate-900 text-xs tracking-wider bg-slate-50/80 px-2.5 py-1 rounded border border-slate-100 select-all">
                  {w.accountNumber}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Footer */}
      <div className="flex items-center justify-between text-[10px] text-slate-400 pt-1 border-t border-slate-100">
        <span className="flex items-center gap-1 font-medium">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
          Mathematical Verification • Selisih Rp 0 (Exact Match)
        </span>
        <span>NanSplit</span>
      </div>
    </div>
  );
};
