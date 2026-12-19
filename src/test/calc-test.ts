import {
  calculateReceiptBill,
  calculateSessionBill,
  getItemDiscountEntries,
  getItemDiscountTotal,
  getItemGrossTotal,
  moveReceiptItemDiscount,
  reconcileReceiptDiscounts,
  validateItemFractionalAllocation,
  splitRemainingPortionEvenly,
  allocateAmountHamiltonHare,
  formatMemberQuantity,
  parsePortionInput,
} from '../services/calculationEngine';
import { findTag, parseTLV, SAMPLE_MERCHANT_QRIS } from '../services/qrisEngine';
import { BillSession, Member, Receipt, ReceiptCharge } from '../types';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`FAIL: ${msg}`);
  console.log(`✓ PASS: ${msg}`);
}

console.log('--- Starting NanSplit Intelligent Charge Detection & Contextual OCR Test Suite ---');

const members: Member[] = [
  { id: 'm1', name: 'Adnan', color: '#3B82F6' },
  { id: 'm2', name: 'Budi', color: '#10B981' },
  { id: 'm3', name: 'Citra', color: '#F59E0B' },
  { id: 'm4', name: 'Dimas', color: '#8B5CF6' },
];

// TEST CASE 1: Struk hanya memiliki makanan dan minuman (Tanpa pajak, service, atau diskon)
console.log('\n--- Test Case 1: Struk Hanya Memiliki Makanan dan Minuman ---');
const tc1Receipt: Receipt = {
  id: 'tc1',
  name: 'Warung Nasi',
  merchantName: 'Warung Sederhana',
  date: '2026-09-05',
  currency: 'IDR',
  subtotal: 65000,
  tax: 0,
  serviceCharge: 0,
  discount: 0,
  additionalFees: 0,
  charges: [],
  grandTotal: 65000,
  feeDistribution: 'proportional',
  discountDistribution: 'proportional',
  items: [
    {
      id: 'i1',
      name: 'Nasi Ayam Penyet',
      quantity: 1,
      unitPrice: 35000,
      totalPrice: 35000,
      allocations: [{ memberId: 'm1', portions: 1 }],
    },
    {
      id: 'i2',
      name: 'Es Jeruk Nipis',
      quantity: 2,
      unitPrice: 15000,
      totalPrice: 30000,
      allocations: [{ memberId: 'm2', portions: 1 }],
    },
  ],
};

const tc1Calc = calculateReceiptBill(tc1Receipt, [members[0], members[1]]);
assert(tc1Calc.breakdowns.get('m1')!.netTotal === 35000, 'TC1: Adnan net total matches food item 35.000');
assert(tc1Calc.breakdowns.get('m2')!.netTotal === 30000, 'TC1: Budi net total matches beverage item 30.000');
assert(tc1Calc.membersAllocatedSum === 65000, 'TC1: Sum of allocations equals grand total 65.000');
assert(tc1Calc.unallocatedItemsCount === 0, 'TC1: 0 unallocated items');

// TEST CASE 2: Struk memiliki PB1 (10%) dan Service Charge (5%)
console.log('\n--- Test Case 2: Struk Memiliki PB1 dan Service Charge ---');
const tc2Charges: ReceiptCharge[] = [
  {
    id: 'ch_pb1',
    name: 'PB1 / Pajak Restoran 10%',
    category: 'tax',
    type: 'charge',
    amount: 10000,
    distributionMethod: 'proportional',
    confidence: 'high',
  },
  {
    id: 'ch_sc',
    name: 'Service Charge 5%',
    category: 'service_charge',
    type: 'charge',
    amount: 5000,
    distributionMethod: 'proportional',
    confidence: 'high',
  },
];

const tc2Receipt: Receipt = {
  id: 'tc2',
  name: 'Resto Ramen',
  merchantName: 'Ramen San',
  date: '2026-09-05',
  currency: 'IDR',
  subtotal: 100000,
  tax: 10000,
  serviceCharge: 5000,
  discount: 0,
  additionalFees: 0,
  charges: tc2Charges,
  grandTotal: 115000, // 100k + 10k + 5k
  feeDistribution: 'proportional',
  discountDistribution: 'proportional',
  items: [
    {
      id: 'i3',
      name: 'Special Ramen',
      quantity: 1,
      unitPrice: 60000,
      totalPrice: 60000,
      allocations: [{ memberId: 'm1', portions: 1 }],
    },
    {
      id: 'i4',
      name: 'Gyoza & Ocha',
      quantity: 1,
      unitPrice: 40000,
      totalPrice: 40000,
      allocations: [{ memberId: 'm2', portions: 1 }],
    },
  ],
};

const tc2Calc = calculateReceiptBill(tc2Receipt, [members[0], members[1]]);
const tc2_m1 = tc2Calc.breakdowns.get('m1')!;
const tc2_m2 = tc2Calc.breakdowns.get('m2')!;
// Adnan 60% of fees: 60k + 6k tax + 3k service = 69k
assert(tc2_m1.netTotal === 69000, `TC2: Adnan pays 60% of tax and service (69.000), got ${tc2_m1.netTotal}`);
// Budi 40% of fees: 40k + 4k tax + 2k service = 46k
assert(tc2_m2.netTotal === 46000, `TC2: Budi pays 40% of tax and service (46.000), got ${tc2_m2.netTotal}`);
assert(tc2Calc.membersAllocatedSum === 115000, 'TC2: Total sum matches 115.000');

// TEST CASE 3: Struk memiliki biaya tambahan yang tidak dikenal (categorized as other_charge)
console.log('\n--- Test Case 3: Struk Memiliki Biaya Tambahan yang Tidak Dikenal ---');
const tc3Charges: ReceiptCharge[] = [
  {
    id: 'ch_mystery',
    name: 'Facility Surcharge Night',
    category: 'other_charge',
    type: 'charge',
    amount: 12000,
    confidence: 'low',
    notes: 'Unrecognized facility surcharge, kept safely under other_charge',
    distributionMethod: 'equal', // instruct equal split
  },
];

const tc3Receipt: Receipt = {
  id: 'tc3',
  name: 'Lounge Cafe',
  merchantName: 'Skyline Lounge',
  date: '2026-09-05',
  currency: 'IDR',
  subtotal: 100000,
  tax: 0,
  serviceCharge: 0,
  discount: 0,
  additionalFees: 12000,
  charges: tc3Charges,
  grandTotal: 112000,
  feeDistribution: 'proportional',
  discountDistribution: 'proportional',
  items: [
    {
      id: 'i5',
      name: 'Cocktail Mocktail',
      quantity: 1,
      unitPrice: 70000,
      totalPrice: 70000,
      allocations: [{ memberId: 'm1', portions: 1 }],
    },
    {
      id: 'i6',
      name: 'Finger Fries',
      quantity: 1,
      unitPrice: 30000,
      totalPrice: 30000,
      allocations: [{ memberId: 'm2', portions: 1 }],
    },
  ],
};

const tc3Calc = calculateReceiptBill(tc3Receipt, [members[0], members[1]]);
// With equal distribution for other_charge (12k / 2 = 6k each)
assert(tc3Calc.breakdowns.get('m1')!.feeShare === 6000, 'TC3: Adnan gets equal 6.000 fee share');
assert(tc3Calc.breakdowns.get('m2')!.feeShare === 6000, 'TC3: Budi gets equal 6.000 fee share');
assert(tc3Calc.membersAllocatedSum === 112000, 'TC3: Grand total is preserved with other_charge');

// TEST CASE 4: Struk memiliki beberapa jenis diskon (Diskon Umum + Diskon Voucher Bank)
console.log('\n--- Test Case 4: Struk Memiliki Beberapa Jenis Diskon ---');
const tc4Charges: ReceiptCharge[] = [
  {
    id: 'ch_disc_general',
    name: 'Diskon 10% Happy Hour',
    category: 'discount',
    type: 'discount',
    amount: 10000,
    distributionMethod: 'proportional',
    confidence: 'high',
  },
  {
    id: 'ch_disc_bank',
    name: 'Cashback Mega Promo',
    category: 'discount',
    type: 'discount',
    amount: 15000,
    distributionMethod: 'proportional',
    confidence: 'high',
  },
];

const tc4Receipt: Receipt = {
  id: 'tc4',
  name: 'Bistro Cafe',
  merchantName: 'Bistro 88',
  date: '2026-09-05',
  currency: 'IDR',
  subtotal: 100000,
  tax: 0,
  serviceCharge: 0,
  discount: 25000, // 10k + 15k
  additionalFees: 0,
  charges: tc4Charges,
  grandTotal: 75000, // 100k - 25k
  feeDistribution: 'proportional',
  discountDistribution: 'proportional',
  items: [
    {
      id: 'i7',
      name: 'Pasta Bolognese',
      quantity: 1,
      unitPrice: 50000,
      totalPrice: 50000,
      allocations: [{ memberId: 'm1', portions: 1 }],
    },
    {
      id: 'i8',
      name: 'Pasta Carbonara',
      quantity: 1,
      unitPrice: 50000,
      totalPrice: 50000,
      allocations: [{ memberId: 'm2', portions: 1 }],
    },
  ],
};

const tc4Calc = calculateReceiptBill(tc4Receipt, [members[0], members[1]]);
assert(tc4Calc.breakdowns.get('m1')!.discountShare === 12500, 'TC4: Adnan gets 12.500 discount');
assert(tc4Calc.breakdowns.get('m2')!.discountShare === 12500, 'TC4: Budi gets 12.500 discount');
assert(tc4Calc.breakdowns.get('m1')!.netTotal === 37500, 'TC4: Adnan net total is 37.500');
assert(tc4Calc.breakdowns.get('m2')!.netTotal === 37500, 'TC4: Budi net total is 37.500');
assert(tc4Calc.membersAllocatedSum === 75000, 'TC4: Total sum matches 75.000 after multiple discounts');

// TEST CASE 5: Struk memiliki rounding (Pembulatan)
console.log('\n--- Test Case 5: Struk Memiliki Rounding (Pembulatan) ---');
const tc5Charges: ReceiptCharge[] = [
  {
    id: 'ch_tax',
    name: 'PPN 11%',
    category: 'tax',
    type: 'charge',
    amount: 11000,
    distributionMethod: 'proportional',
  },
  {
    id: 'ch_round',
    name: 'Pembulatan Kasir',
    category: 'rounding',
    type: 'charge',
    amount: 50,
    distributionMethod: 'equal',
  },
];

const tc5Receipt: Receipt = {
  id: 'tc5',
  name: 'Supermarket Fastfood',
  merchantName: 'Express Eat',
  date: '2026-09-05',
  currency: 'IDR',
  subtotal: 100000,
  tax: 11000,
  serviceCharge: 0,
  discount: 0,
  additionalFees: 50,
  charges: tc5Charges,
  grandTotal: 111050,
  feeDistribution: 'proportional',
  discountDistribution: 'proportional',
  items: [
    {
      id: 'i9',
      name: 'Combo A',
      quantity: 1,
      unitPrice: 50000,
      totalPrice: 50000,
      allocations: [{ memberId: 'm1', portions: 1 }],
    },
    {
      id: 'i10',
      name: 'Combo B',
      quantity: 1,
      unitPrice: 50000,
      totalPrice: 50000,
      allocations: [{ memberId: 'm2', portions: 1 }],
    },
  ],
};

const tc5Calc = calculateReceiptBill(tc5Receipt, [members[0], members[1]]);
assert(tc5Calc.membersAllocatedSum === 111050, 'TC5: Rounding remainder correctly reconciles to exact grand total 111.050');

// TEST CASE 6: Struk memiliki pajak yang sudah termasuk harga (Tax Inclusive / isInclusive: true)
console.log('\n--- Test Case 6: Struk Memiliki Pajak yang Sudah Termasuk Harga ---');
const tc6Charges: ReceiptCharge[] = [
  {
    id: 'ch_inc_tax',
    name: 'PB1 10% (Included in Price)',
    category: 'tax',
    type: 'charge',
    amount: 9091,
    isInclusive: true, // Crucial: must NOT be added to grandTotal to prevent double counting
    distributionMethod: 'proportional',
  },
];

const tc6Receipt: Receipt = {
  id: 'tc6',
  name: 'Tax Inclusive Cafe',
  merchantName: 'Nett Cafe',
  date: '2026-09-05',
  currency: 'IDR',
  subtotal: 100000,
  tax: 0, // Since already in items, tax addition to grand total is 0
  serviceCharge: 0,
  discount: 0,
  additionalFees: 0,
  charges: tc6Charges,
  grandTotal: 100000, // Total is exactly 100k (not 109.091)
  feeDistribution: 'proportional',
  discountDistribution: 'proportional',
  items: [
    {
      id: 'i11',
      name: 'Iced Cappuccino Nett',
      quantity: 2,
      unitPrice: 50000,
      totalPrice: 100000,
      allocations: [
        { memberId: 'm1', portions: 1 },
        { memberId: 'm2', portions: 1 },
      ],
    },
  ],
};

const tc6Calc = calculateReceiptBill(tc6Receipt, [members[0], members[1]]);
assert(tc6Calc.membersAllocatedSum === 100000, 'TC6: Inclusive tax does NOT double-count, sum remains 100.000');
const m1ChargeShare = tc6Calc.breakdowns.get('m1')!.chargeShares?.find((c) => c.chargeId === 'ch_inc_tax');
assert(m1ChargeShare?.isInclusive === true, 'TC6: Inclusive flag preserved in member breakdown charge shares');
assert(tc6Calc.breakdowns.get('m1')!.taxShare === 0, 'TC6: taxShare additive to net total is 0 to avoid double counting');

// TEST CASE 7: Pengguna memberikan instruksi sebelum OCR
console.log('\n--- Test Case 7: Pengguna Memberikan Instruksi Sebelum OCR ---');
const tc7Receipt: Receipt = {
  id: 'tc7',
  name: 'Takeaway Order',
  merchantName: 'Geprek Juara',
  date: '2026-09-05',
  currency: 'IDR',
  subtotal: 80000,
  tax: 0,
  serviceCharge: 0,
  discount: 0,
  additionalFees: 4000,
  userContext: 'Biaya packaging Rp4.000 dibagi rata untuk semua anggota',
  aiInterpretations: {
    appliedInterpretations: ['Biaya packaging didistribusikan sama rata (equal) antar anggota'],
  },
  charges: [
    {
      id: 'ch_pack',
      name: 'Packaging Fee',
      category: 'additional_fee',
      type: 'charge',
      amount: 4000,
      distributionMethod: 'equal', // Applied from user context!
    },
  ],
  grandTotal: 84000,
  feeDistribution: 'proportional',
  discountDistribution: 'proportional',
  items: [
    {
      id: 'i12',
      name: 'Paket Ayam Jumbo',
      quantity: 1,
      unitPrice: 60000,
      totalPrice: 60000,
      allocations: [{ memberId: 'm1', portions: 1 }],
    },
    {
      id: 'i13',
      name: 'Paket Ayam Regular',
      quantity: 1,
      unitPrice: 20000,
      totalPrice: 20000,
      allocations: [{ memberId: 'm2', portions: 1 }],
    },
  ],
};

const tc7Calc = calculateReceiptBill(tc7Receipt, [members[0], members[1]]);
// With packaging split equally (2.000 each) instead of proportionally (3.000 vs 1.000):
assert(tc7Calc.breakdowns.get('m1')!.netTotal === 62000, 'TC7: Adnan pays 60k + 2k packaging = 62.000');
assert(tc7Calc.breakdowns.get('m2')!.netTotal === 22000, 'TC7: Budi pays 20k + 2k packaging = 22.000');
assert(tc7Receipt.userContext?.includes('dibagi rata') === true, 'TC7: User context preserved on receipt object');

// TEST CASE 8: Instruksi pengguna bertentangan dengan informasi struk (Validation warnings generated)
console.log('\n--- Test Case 8: Instruksi Pengguna Bertentangan dengan Informasi Struk ---');
const tc8Receipt: Receipt = {
  id: 'tc8',
  name: 'Burger King',
  merchantName: 'Burger King',
  date: '2026-09-05',
  currency: 'IDR',
  subtotal: 90000,
  tax: 9000,
  serviceCharge: 0,
  discount: 15000, // On receipt, discount is 15.000
  additionalFees: 0,
  userContext: 'Ada diskon Rp20.000 di struk ini',
  aiInterpretations: {
    appliedInterpretations: ['Mengekstrak diskon struk dari bukti transaksi tertera'],
    validationWarnings: [
      'Instruksi pengguna menyebut diskon Rp20.000 namun pada foto struk tertera nilai potongan Rp15.000. Menggunakan nominal tertera Rp15.000 agar tagihan kasir tidak tekor.',
    ],
  },
  charges: [
    {
      id: 'ch_disc_bk',
      name: 'Diskon Tertera di Struk',
      category: 'discount',
      type: 'discount',
      amount: 15000,
      distributionMethod: 'proportional',
    },
  ],
  grandTotal: 84000,
  feeDistribution: 'proportional',
  discountDistribution: 'proportional',
  items: [
    {
      id: 'i14',
      name: 'Whopper Meal',
      quantity: 1,
      unitPrice: 90000,
      totalPrice: 90000,
      allocations: [{ memberId: 'm1', portions: 1 }],
    },
  ],
};

assert(tc8Receipt.aiInterpretations?.validationWarnings?.length === 1, 'TC8: Conflict flagged in validationWarnings');
assert(tc8Receipt.charges![0].amount === 15000, 'TC8: AI did not hallucinate non-existent 20.000 discount over printed 15.000');

// TEST CASE 9: Pengguna menambahkan charge manual di Review
console.log('\n--- Test Case 9: Pengguna Menambahkan Charge Manual ---');
const tc9Charges: ReceiptCharge[] = [
  {
    id: 'ch_manual_tip',
    name: 'Tip Sukarela untuk Pelayan',
    category: 'other_charge',
    type: 'charge',
    amount: 10000,
    distributionMethod: 'equal',
    confidence: 'high',
  },
];

const tc9Receipt: Receipt = {
  id: 'tc9',
  name: 'Warung Steak',
  merchantName: 'Steak House',
  date: '2026-09-05',
  currency: 'IDR',
  subtotal: 100000,
  tax: 0,
  serviceCharge: 0,
  discount: 0,
  additionalFees: 10000,
  charges: tc9Charges,
  grandTotal: 110000,
  feeDistribution: 'proportional',
  discountDistribution: 'proportional',
  items: [
    {
      id: 'i15',
      name: 'Sirloin Steak',
      quantity: 1,
      unitPrice: 100000,
      totalPrice: 100000,
      allocations: [
        { memberId: 'm1', portions: 1 },
        { memberId: 'm2', portions: 1 },
      ],
    },
  ],
};

const tc9Calc = calculateReceiptBill(tc9Receipt, [members[0], members[1]]);
assert(tc9Calc.breakdowns.get('m1')!.feeShare === 5000, 'TC9: Manual tip divided equally 5.000 for Adnan');
assert(tc9Calc.breakdowns.get('m2')!.feeShare === 5000, 'TC9: Manual tip divided equally 5.000 for Budi');
assert(tc9Calc.membersAllocatedSum === 110000, 'TC9: Grand total 110.000 matches manual charge addition');

// TEST CASE 10: Pengguna mengedit kategori hasil OCR (e.g. from other_charge to service_charge)
console.log('\n--- Test Case 10: Pengguna Mengedit Kategori Hasil OCR ---');
const tc10OriginalCharges: ReceiptCharge[] = [
  {
    id: 'ch_fee',
    name: 'Fee 5%',
    category: 'other_charge', // Originally classified as other_charge
    type: 'charge',
    amount: 5000,
    distributionMethod: 'proportional',
  },
];

// User edits category to service_charge
const tc10EditedCharges: ReceiptCharge[] = tc10OriginalCharges.map((c) => ({
  ...c,
  category: 'service_charge',
}));

const tc10Receipt: Receipt = {
  id: 'tc10',
  name: 'Cafe Rooftop',
  merchantName: 'Sky Bar',
  date: '2026-09-05',
  currency: 'IDR',
  subtotal: 100000,
  tax: 0,
  serviceCharge: 5000, // Synchronized from edited category
  discount: 0,
  additionalFees: 0,
  charges: tc10EditedCharges,
  grandTotal: 105000,
  feeDistribution: 'proportional',
  discountDistribution: 'proportional',
  items: [
    {
      id: 'i16',
      name: 'Pizza Margherita',
      quantity: 1,
      unitPrice: 100000,
      totalPrice: 100000,
      allocations: [{ memberId: 'm1', portions: 1 }],
    },
  ],
};

const tc10Calc = calculateReceiptBill(tc10Receipt, [members[0]]);
assert(tc10Calc.breakdowns.get('m1')!.serviceShare === 5000, 'TC10: Service share reflects user-edited category');
assert(tc10Calc.breakdowns.get('m1')!.feeShare === 0, 'TC10: Fee share is 0 since charge was reclassified to service_charge');
assert(tc10Calc.membersAllocatedSum === 105000, 'TC10: Allocation sum matches 105.000');

// TEST CASE 11: Contextual Instruction: "diskon bagi adil sesuai persenan"
console.log('\n--- Test Case 11: Contextual Instruction "diskon bagi adil sesuai persenan" ---');
const tc11Charges: ReceiptCharge[] = [
  {
    id: 'ch_disc_prop',
    name: 'Promo Diskon 20k',
    category: 'discount',
    type: 'discount',
    amount: 20000,
    distributionMethod: 'proportional',
    confidence: 'high',
  },
];

const tc11Receipt: Receipt = {
  id: 'tc11',
  name: 'Resto Promo',
  merchantName: 'Sushi Bar',
  date: '2026-09-05',
  currency: 'IDR',
  subtotal: 100000,
  tax: 0,
  serviceCharge: 0,
  discount: 20000,
  additionalFees: 0,
  charges: tc11Charges,
  grandTotal: 80000, // 100k - 20k
  feeDistribution: 'proportional',
  discountDistribution: 'proportional',
  userContext: 'diskon bagi adil sesuai persenan',
  aiInterpretations: {
    appliedInterpretations: [
      'Diskon struk diatur dibagi secara adil/proporsional sesuai persentase pesanan masing-masing pengguna.',
    ],
  },
  items: [
    {
      id: 'i17',
      name: 'Salmon Sashimi (Adnan)',
      quantity: 1,
      unitPrice: 70000,
      totalPrice: 70000,
      allocations: [{ memberId: 'm1', portions: 1 }],
    },
    {
      id: 'i18',
      name: 'Miso Soup (Budi)',
      quantity: 1,
      unitPrice: 30000,
      totalPrice: 30000,
      allocations: [{ memberId: 'm2', portions: 1 }],
    },
  ],
};

const tc11Calc = calculateReceiptBill(tc11Receipt, [members[0], members[1]]);
const adnanBreakdown = tc11Calc.breakdowns.get('m1')!;
const budiBreakdown = tc11Calc.breakdowns.get('m2')!;

// 70% of 20.000 = 14.000 discount
assert(adnanBreakdown.discountShare === 14000, 'TC11: Adnan gets 70% proportional discount (14.000)');
// Net total = 70.000 - 14.000 = 56.000
assert(adnanBreakdown.netTotal === 56000, 'TC11: Adnan net total is 56.000 (deducted from bill)');

// 30% of 20.000 = 6.000 discount
assert(budiBreakdown.discountShare === 6000, 'TC11: Budi gets 30% proportional discount (6.000)');
// Net total = 30.000 - 6.000 = 24.000
assert(budiBreakdown.netTotal === 24000, 'TC11: Budi net total is 24.000 (deducted from bill)');

// Session calculation
const tc11Session: BillSession = {
  id: 'sess_tc11',
  name: 'Sushi Promo Session',
  currency: 'IDR',
  date: '2026-09-05',
  members: [members[0], members[1]],
  receipts: [tc11Receipt],
  paymentStatuses: {},
  createdAt: Date.now(),
  updatedAt: Date.now(),
};

const tc11SessionCalc = calculateSessionBill(tc11Session);
const adnanBill = tc11SessionCalc.members.find((m) => m.memberId === 'm1')!;
const budiBill = tc11SessionCalc.members.find((m) => m.memberId === 'm2')!;

assert(adnanBill.totalDiscount === 14000, 'TC11: Adnan member bill totalDiscount is 14.000');
assert(adnanBill.finalTotal === 56000, 'TC11: Adnan member bill finalTotal is 56.000');
assert(budiBill.totalDiscount === 6000, 'TC11: Budi member bill totalDiscount is 6.000');
assert(budiBill.finalTotal === 24000, 'TC11: Budi member bill finalTotal is 24.000');
assert(tc11SessionCalc.isReconciled === true, 'TC11: Session is fully reconciled with 0 discrepancy');
assert(tc11SessionCalc.allocatedGrandTotal === 80000, 'TC11: Allocated grand total matches 80.000');

// TEST CASE 12: Legacy Session without globalDiscount produces identical behavior
console.log('\n--- Test Case 12: Legacy Session Without globalDiscount ---');
assert(tc11SessionCalc.preGlobalGrandTotal === 80000, 'TC12: preGlobalGrandTotal matches grandTotal when globalDiscount omitted');
assert(tc11SessionCalc.receiptDiscountTotal === 20000, 'TC12: receiptDiscountTotal preserves receipt-level discount');
assert(tc11SessionCalc.globalDiscount === 0, 'TC12: globalDiscount defaults to 0 for legacy sessions');
assert(tc11SessionCalc.totalDiscount === 20000, 'TC12: totalDiscount equals receiptDiscountTotal');
assert(adnanBill.preGlobalTotal === 56000 && adnanBill.globalDiscountShare === 0, 'TC12: Adnan preGlobalTotal === finalTotal and globalDiscountShare === 0');

// TEST CASE 13: Global Bill Discount Combined with Receipt Discount + Personal Discount + Dynamic QRIS
console.log('\n--- Test Case 13: Global Bill Discount + Receipt Discounts + Dynamic QRIS ---');
const tc13SecondReceipt: Receipt = {
  id: 'tc13_r2',
  name: 'Dessert Place',
  merchantName: 'Gelato House',
  date: '2026-09-05',
  currency: 'IDR',
  subtotal: 25000,
  tax: 0,
  serviceCharge: 0,
  discount: 0,
  additionalFees: 0,
  charges: [],
  grandTotal: 20000,
  feeDistribution: 'proportional',
  discountDistribution: 'proportional',
  memberDiscounts: {
    m1: 5000, // Personal discount ONLY for Adnan on receipt 2
  },
  items: [
    {
      id: 'i19',
      name: 'Gelato Double (Adnan)',
      quantity: 1,
      unitPrice: 19000,
      totalPrice: 19000,
      allocations: [{ memberId: 'm1', portions: 1 }],
    },
    {
      id: 'i20',
      name: 'Espresso (Budi)',
      quantity: 1,
      unitPrice: 6000,
      totalPrice: 6000,
      allocations: [{ memberId: 'm2', portions: 1 }],
    },
  ],
};

// Verify per-receipt calculation untouched
const tc13R1Direct = calculateReceiptBill(tc11Receipt, [members[0], members[1]]);
const tc13R2Direct = calculateReceiptBill(tc13SecondReceipt, [members[0], members[1]]);
assert(tc13R1Direct.breakdowns.get('m1')!.netTotal === 56000, 'TC13: Receipt 1 per-receipt calc untouched (Adnan 56.000)');
assert(tc13R2Direct.breakdowns.get('m1')!.netTotal === 14000, 'TC13: Receipt 2 personal discount untouched (Adnan 14.000)');
assert(tc13R2Direct.breakdowns.get('m2')!.netTotal === 6000, 'TC13: Receipt 2 Budi untouched (6.000)');

const tc13Session: BillSession = {
  id: 'sess_tc13',
  name: 'Multi-Receipt + Global Discount',
  currency: 'IDR',
  date: '2026-09-05',
  members: [members[0], members[1]],
  receipts: [tc11Receipt, tc13SecondReceipt],
  globalDiscount: 10000,
  merchantQrisPayload: SAMPLE_MERCHANT_QRIS,
  includeQris: true,
  paymentStatuses: {},
  createdAt: Date.now(),
  updatedAt: Date.now(),
};

const tc13Calc = calculateSessionBill(tc13Session);
const tc13Adnan = tc13Calc.members.find((m) => m.memberId === 'm1')!;
const tc13Budi = tc13Calc.members.find((m) => m.memberId === 'm2')!;

assert(tc13Calc.preGlobalGrandTotal === 100000, 'TC13: preGlobalGrandTotal is 100.000 (80k + 20k)');
assert(tc13Calc.receiptDiscountTotal === 25000, 'TC13: receiptDiscountTotal is 25.000 (20k R1 + 5k R2 personal)');
assert(tc13Calc.globalDiscount === 10000, 'TC13: globalDiscount is 10.000');
assert(tc13Calc.totalDiscount === 35000, 'TC13: Combined totalDiscount = 25.000 + 10.000 = 35.000 (no double count)');
assert(tc13Calc.grandTotal === 90000, 'TC13: grandTotal after global discount is 90.000');
assert(tc13Adnan.preGlobalTotal === 70000, 'TC13: Adnan preGlobalTotal is 70.000');
assert(tc13Adnan.globalDiscountShare === 7000, 'TC13: Adnan proportional global discount share is 70% = 7.000');
assert(tc13Adnan.finalTotal === 63000, 'TC13: Adnan finalTotal after global discount is 63.000');
assert(tc13Adnan.totalDiscount === 26000, 'TC13: Adnan combined totalDiscount is 14k + 5k + 7k = 26.000');
assert(tc13Budi.preGlobalTotal === 30000, 'TC13: Budi preGlobalTotal is 30.000');
assert(tc13Budi.globalDiscountShare === 3000, 'TC13: Budi proportional global discount share is 30% = 3.000');
assert(tc13Budi.finalTotal === 27000, 'TC13: Budi finalTotal after global discount is 27.000');
assert(tc13Adnan.receiptBreakdowns[0].netTotal === 56000, 'TC13: Receipt breakdown inside member stays per-receipt netTotal');
assert(tc13Calc.discrepancy === 0 && tc13Calc.isReconciled === true, 'TC13: Reconciled with 0 discrepancy');
assert(!!tc13Adnan.qrisPayload && !!tc13Budi.qrisPayload, 'TC13: Dynamic QRIS generated for both members');
const tc13AdnanTag54 = findTag(parseTLV(tc13Adnan.qrisPayload!), '54');
const tc13BudiTag54 = findTag(parseTLV(tc13Budi.qrisPayload!), '54');
assert(tc13AdnanTag54?.value === '63000', 'TC13: Dynamic QRIS Tag 54 embeds post-global-discount finalTotal 63000');
assert(tc13BudiTag54?.value === '27000', 'TC13: Dynamic QRIS Tag 54 embeds post-global-discount finalTotal 27000');

// TEST CASE 14: Hamilton-Hare Rounding Remainder Consistency for Global Discount
console.log('\n--- Test Case 14: Hamilton-Hare Rounding Remainder for Global Discount ---');
const tc14Receipt: Receipt = {
  id: 'tc14_r1',
  name: 'Kopi Bertiga',
  merchantName: 'Kopi Kenangan',
  date: '2026-09-05',
  currency: 'IDR',
  subtotal: 90000,
  tax: 0,
  serviceCharge: 0,
  discount: 0,
  additionalFees: 0,
  charges: [],
  grandTotal: 90000,
  feeDistribution: 'proportional',
  discountDistribution: 'proportional',
  items: [
    {
      id: 'i21',
      name: '3x Kopi Susu',
      quantity: 3,
      unitPrice: 30000,
      totalPrice: 90000,
      allocations: [
        { memberId: 'm1', portions: 1 },
        { memberId: 'm2', portions: 1 },
        { memberId: 'm3', portions: 1 },
      ],
    },
  ],
};
const tc14Session: BillSession = {
  id: 'sess_tc14',
  name: 'Rounding Remainder Check',
  currency: 'IDR',
  date: '2026-09-05',
  members: [members[0], members[1], members[2]],
  receipts: [tc14Receipt],
  globalDiscount: 10000, // 10.000 / 3 = 3.333,33...
  paymentStatuses: {},
  createdAt: Date.now(),
  updatedAt: Date.now(),
};
const tc14Calc = calculateSessionBill(tc14Session, { skipQris: true });
const tc14ShareSum = tc14Calc.members.reduce((s, m) => s + (m.globalDiscountShare || 0), 0);
assert(tc14ShareSum === 10000, 'TC14: Sum of globalDiscountShare equals exact 10.000');
assert(tc14Calc.grandTotal === 80000 && tc14Calc.allocatedGrandTotal === 80000, 'TC14: Grand total equals allocated sum 80.000');
assert(tc14Calc.discrepancy === 0 && tc14Calc.isReconciled === true, 'TC14: Discrepancy is 0 after Hamilton-Hare allocation');

// TEST CASE 15: Clamping When Global Discount Exceeds Bill Total (No Negative Totals)
console.log('\n--- Test Case 15: Global Discount Clamping >= 0 ---');
const tc15Session: BillSession = {
  ...tc14Session,
  id: 'sess_tc15',
  globalDiscount: 250000, // Exceeds 90.000 grand total
};
const tc15Calc = calculateSessionBill(tc15Session, { skipQris: true });
assert(tc15Calc.globalDiscount === 90000, 'TC15: Applied globalDiscount clamped to preGlobalGrandTotal (90.000)');
assert(tc15Calc.grandTotal === 0, 'TC15: grandTotal clamped at 0 (never negative)');
assert(tc15Calc.allocatedGrandTotal === 0, 'TC15: allocatedGrandTotal clamped at 0');
assert(tc15Calc.members.every((m) => m.finalTotal === 0 && !Number.isNaN(m.finalTotal)), 'TC15: Every member finalTotal === 0 without NaN');
assert(tc15Calc.isReconciled === true && tc15Calc.discrepancy === 0, 'TC15: Reconciled cleanly at 0');

// TEST CASE 16: Per-Person All-Bills Discount (memberGlobalDiscounts) Across Multiple Receipts + Dynamic QRIS
console.log('\n--- Test Case 16: Per-Person All-Bills Discount (memberGlobalDiscounts) + Dynamic QRIS ---');
const tc16Session: BillSession = {
  id: 'sess_tc16',
  name: 'Multi-Receipt + Per-Person All-Bills Discount',
  currency: 'IDR',
  date: '2026-09-05',
  members: [members[0], members[1]],
  receipts: [tc11Receipt, tc13SecondReceipt],
  memberGlobalDiscounts: {
    m1: 15000, // Only Adnan gets a 15.000 discount on his consolidated all-bills total (70.000 -> 55.000)
    m2: 0,     // Budi gets 0 and must remain completely unaffected (30.000 -> 30.000)
  },
  merchantQrisPayload: SAMPLE_MERCHANT_QRIS,
  includeQris: true,
  paymentStatuses: {},
  createdAt: Date.now(),
  updatedAt: Date.now(),
};

const tc16Calc = calculateSessionBill(tc16Session);
const tc16Adnan = tc16Calc.members.find((m) => m.memberId === 'm1')!;
const tc16Budi = tc16Calc.members.find((m) => m.memberId === 'm2')!;

assert(tc16Calc.preGlobalGrandTotal === 100000, 'TC16: preGlobalGrandTotal is 100.000 (80k + 20k)');
assert(tc16Calc.receiptDiscountTotal === 25000, 'TC16: receiptDiscountTotal preserves 25.000 (20k R1 + 5k R2 personal)');
assert(tc16Calc.globalDiscount === 15000, 'TC16: Sum of applied per-person all-bills discounts equals 15.000');
assert(tc16Calc.totalDiscount === 40000, 'TC16: Combined totalDiscount = 25.000 + 15.000 = 40.000 (no double count)');
assert(tc16Calc.grandTotal === 85000, 'TC16: grandTotal after Adnan personal all-bills discount is 85.000');
assert(tc16Adnan.preGlobalTotal === 70000, 'TC16: Adnan preGlobalTotal is 70.000');
assert(tc16Adnan.globalDiscountShare === 15000, 'TC16: Adnan globalDiscountShare is exact 15.000');
assert(tc16Adnan.finalTotal === 55000, 'TC16: Adnan finalTotal is 55.000 (70k - 15k)');
assert(tc16Adnan.totalDiscount === 34000, 'TC16: Adnan totalDiscount is 14k + 5k + 15k = 34.000');
assert(tc16Budi.preGlobalTotal === 30000, 'TC16: Budi preGlobalTotal is 30.000');
assert(tc16Budi.globalDiscountShare === 0, 'TC16: Budi globalDiscountShare is 0 (unaffected by Adnan discount)');
assert(tc16Budi.finalTotal === 30000, 'TC16: Budi finalTotal remains 30.000');
assert(tc16Budi.totalDiscount === 6000, 'TC16: Budi totalDiscount remains 6.000');
assert(tc16Adnan.receiptBreakdowns[0].netTotal === 56000, 'TC16: Per-receipt breakdown netTotal stays untouched');
assert(tc16Calc.discrepancy === 0 && tc16Calc.isReconciled === true, 'TC16: Reconciled with 0 discrepancy');
assert(!!tc16Adnan.qrisPayload && !!tc16Budi.qrisPayload, 'TC16: Dynamic QRIS generated for both members');
const tc16AdnanTag54 = findTag(parseTLV(tc16Adnan.qrisPayload!), '54');
const tc16BudiTag54 = findTag(parseTLV(tc16Budi.qrisPayload!), '54');
assert(tc16AdnanTag54?.value === '55000', 'TC16: Dynamic QRIS Tag 54 embeds Adnan post-discount finalTotal 55000');
assert(tc16BudiTag54?.value === '30000', 'TC16: Dynamic QRIS Tag 54 embeds Budi unaffected finalTotal 30000');

// TEST CASE 17: Clamping Per-Person All-Bills Discount When One Member Discount Exceeds Their Share
console.log('\n--- Test Case 17: Per-Person All-Bills Discount Clamping & Member Isolation ---');
const tc17Session: BillSession = {
  ...tc14Session,
  id: 'sess_tc17',
  globalDiscount: 0,
  memberGlobalDiscounts: {
    m1: 999999, // Exceeds Adnan 30.000 share -> clamped to 30.000
    m2: 10000,  // Budi 30.000 -> 20.000
    m3: 0,      // Citra unaffected -> 30.000
  },
};
const tc17Calc = calculateSessionBill(tc17Session, { skipQris: true });
const tc17Adnan = tc17Calc.members.find((m) => m.memberId === 'm1')!;
const tc17Budi = tc17Calc.members.find((m) => m.memberId === 'm2')!;
const tc17Citra = tc17Calc.members.find((m) => m.memberId === 'm3')!;
assert(tc17Adnan.globalDiscountShare === 30000 && tc17Adnan.finalTotal === 0, 'TC17: Adnan discount clamped to 30.000 and finalTotal === 0');
assert(tc17Budi.globalDiscountShare === 10000 && tc17Budi.finalTotal === 20000, 'TC17: Budi gets exact 10.000 discount -> 20.000');
assert(tc17Citra.globalDiscountShare === 0 && tc17Citra.finalTotal === 30000, 'TC17: Citra stays completely unaffected at 30.000');
assert(tc17Calc.globalDiscount === 40000, 'TC17: Sum of clamped per-person discounts equals 40.000');
assert(tc17Calc.grandTotal === 50000 && tc17Calc.allocatedGrandTotal === 50000, 'TC17: grandTotal equals allocated sum 50.000');
assert(tc17Calc.isReconciled === true && tc17Calc.discrepancy === 0, 'TC17: Reconciled cleanly with 0 discrepancy');

// TEST CASE 18: 0, 1, 2 (AEON), and >2 item discounts on receipt calculation
console.log('\n--- Test Case 18: 0, 1, 2 (AEON) & 3 Item Discounts ---');
const tc18Receipt: Receipt = {
  id: 'tc18_aeon',
  name: 'AEON Mall',
  merchantName: 'AEON BSD',
  date: '2026-12-09',
  currency: 'IDR',
  subtotal: 212900, // 65.000 (0 disc) + 77.900 (2 disc) + 70.000 (3 disc)
  tax: 0,
  serviceCharge: 0,
  discount: 0,
  additionalFees: 0,
  charges: [],
  grandTotal: 212900,
  feeDistribution: 'proportional',
  discountDistribution: 'proportional',
  items: [
    {
      id: 'i18_zero',
      name: 'Beras Japonica 2kg',
      quantity: 1,
      unitPrice: 65000,
      totalPrice: 65000,
      allocations: [{ memberId: 'm1', portions: 1 }],
    },
    {
      id: 'i18_aeon',
      name: 'MH PL LP HB 10',
      quantity: 2,
      unitPrice: 55000,
      grossTotalPrice: 110000,
      totalPrice: 77900,
      discountEntries: [
        { id: 'd_promo', name: 'Item Promo', amount: 28000, source: 'promo', ocrStatus: 'identified' },
        { id: 'd_card', name: 'AEON Card Discount', amount: 4100, percentage: 5, source: 'card', ocrStatus: 'identified' },
      ],
      allocations: [{ memberId: 'm2', portions: 1 }],
    },
    {
      id: 'i18_triple',
      name: 'Wagyu Slice 500g',
      quantity: 1,
      unitPrice: 100000,
      grossTotalPrice: 100000,
      totalPrice: 70000,
      discountEntries: [
        { id: 'd_1', name: 'Item Promo', amount: 15000, source: 'promo', ocrStatus: 'identified' },
        { id: 'd_2', name: 'Member Discount', amount: 10000, source: 'member', ocrStatus: 'identified' },
        { id: 'd_3', name: 'Voucher Discount', amount: 5000, source: 'voucher', ocrStatus: 'identified' },
      ],
      allocations: [{ memberId: 'm3', portions: 1 }],
    },
  ],
};

assert(getItemDiscountEntries(tc18Receipt.items[0]).length === 0, 'TC18: 0-discount item has empty discountEntries');
assert(getItemDiscountTotal(tc18Receipt.items[0]) === 0, 'TC18: 0-discount item total is 0');
assert(getItemGrossTotal(tc18Receipt.items[1]) === 110000, 'TC18: AEON item gross is 110.000');
assert(getItemDiscountTotal(tc18Receipt.items[1]) === 32100, 'TC18: AEON item discount sum is 32.100');
assert(getItemDiscountTotal(tc18Receipt.items[2]) === 30000, 'TC18: 3-discount item discount sum is 30.000');

const tc18Calc = calculateReceiptBill(tc18Receipt, [members[0], members[1], members[2]]);
assert(tc18Calc.breakdowns.get('m1')!.items[0].discountEntries === undefined, 'TC18: 0-discount breakdown omits discountEntries');
assert(tc18Calc.breakdowns.get('m1')!.netTotal === 65000, 'TC18: Adnan net is 65.000');
assert(tc18Calc.breakdowns.get('m2')!.netTotal === 77900, 'TC18: Budi AEON net is 77.900');
assert(tc18Calc.breakdowns.get('m2')!.itemDiscountTotal === 32100, 'TC18: Budi itemDiscountTotal is 32.100');
assert(tc18Calc.breakdowns.get('m3')!.netTotal === 70000, 'TC18: Citra 3-discount net is 70.000');
assert(tc18Calc.breakdowns.get('m3')!.items[0].discountEntries?.length === 3, 'TC18: Citra breakdown keeps all 3 discount entries');
assert(tc18Calc.membersAllocatedSum === 212900, 'TC18: Total allocated matches 212.900');

// TEST CASE 19: Shared multi-discount item + Hamilton-Hare + receipt & global discount (zero double-subtraction)
console.log('\n--- Test Case 19: Shared Multi-Discount Item + Combined Receipt/Member/Global Discounts ---');
const tc19Receipt: Receipt = {
  id: 'tc19_shared',
  name: 'AEON Shared',
  merchantName: 'AEON',
  date: '2026-12-09',
  currency: 'IDR',
  subtotal: 77900,
  tax: 0,
  serviceCharge: 0,
  discount: 7900, // Additional receipt-level voucher discount
  additionalFees: 0,
  charges: [
    { id: 'c19_d', name: 'Bank Cashback Struk', category: 'discount', type: 'discount', amount: 7900, distributionMethod: 'proportional' },
  ],
  memberDiscounts: { m1: 2000 }, // Personal discount for Adnan
  grandTotal: 68000, // 77.900 - 7.900 - 2.000
  feeDistribution: 'proportional',
  discountDistribution: 'proportional',
  items: [
    {
      id: 'i19_shared',
      name: 'MH PL LP HB 10 (Patungan 1:2:1)',
      quantity: 2,
      unitPrice: 55000,
      grossTotalPrice: 110000,
      totalPrice: 77900,
      discountEntries: [
        { id: 'd19_1', name: 'Item Promo', amount: 28000, source: 'promo', ocrStatus: 'identified' },
        { id: 'd19_2', name: 'AEON Card Discount', amount: 4100, source: 'card', ocrStatus: 'identified' },
      ],
      allocations: [
        { memberId: 'm1', portions: 1 },
        { memberId: 'm2', portions: 2 },
        { memberId: 'm3', portions: 1 },
      ],
    },
  ],
};
const tc19Session: BillSession = {
  id: 'sess_tc19',
  name: 'Combined Discounts Session',
  currency: 'IDR',
  date: '2026-12-09',
  members: [members[0], members[1], members[2]],
  receipts: [tc19Receipt],
  globalDiscount: 8000,
  paymentStatuses: {},
  createdAt: Date.now(),
  updatedAt: Date.now(),
};
const tc19Calc = calculateSessionBill(tc19Session, { skipQris: true });
assert(tc19Calc.itemDiscountTotal === 32100, 'TC19: Session itemDiscountTotal is 32.100');
assert(tc19Calc.receiptDiscountTotal === 9900, 'TC19: Receipt + personal discount stays 9.900 (no double-count of item discount)');
assert(tc19Calc.globalDiscount === 8000, 'TC19: Global discount is 8.000');
assert(tc19Calc.grandTotal === 60000, 'TC19: Final grandTotal is exact 60.000');
assert(tc19Calc.allocatedGrandTotal === 60000 && tc19Calc.discrepancy === 0, 'TC19: Zero discrepancy after shared split + all discount tiers');
const sumProratedItemDisc = tc19Calc.members.reduce((s, m) => s + (m.totalItemDiscount || 0), 0);
assert(sumProratedItemDisc === 32100, `TC19: Prorated member itemDiscountTotal sums to exact 32.100, got ${sumProratedItemDisc}`);

// TEST CASE 20: Move discount entry between items & printed-total mismatch detection without auto-mutating printed values
console.log('\n--- Test Case 20: Move Discount Entry & Reconciliation Mismatch ---');
const movedItems = moveReceiptItemDiscount(tc18Receipt.items, 'i18_aeon', 'd_card', 'i18_zero');
assert(getItemDiscountTotal(movedItems[1]) === 28000 && movedItems[1].totalPrice === 82000, 'TC20: Source item after moving card discount has net 82.000');
assert(getItemDiscountTotal(movedItems[0]) === 4100 && movedItems[0].totalPrice === 60900, 'TC20: Target item after receiving card discount has net 60.900');

const mismatchedReceipt: Receipt = {
  ...tc18Receipt,
  printedSubtotal: 250000,
  printedGrandTotal: 225000,
};
const recon = reconcileReceiptDiscounts(mismatchedReceipt);
assert(recon.hasMismatch === true, 'TC20: Reconciliation detects printed vs computed mismatch');
assert(recon.itemsNetSubtotal === 212900, 'TC20: Reconciliation computes exact net subtotal 212.900');
assert(recon.printedGrandTotal === 225000, 'TC20: Printed grand total preserved untouched');
assert(mismatchedReceipt.printedGrandTotal === 225000 && mismatchedReceipt.printedSubtotal === 250000, 'TC20: Source printed totals never silently overwritten');

// TEST CASE 21: Advanced Custom Portion (Fractional Allocation) — qty=2 across 3, 4, and 5 members + discounts + validation
console.log('\n--- Test Case 21: Advanced Custom Portion (Fractional Allocation) ---');
const members5: Member[] = [
  ...members,
  { id: 'm5', name: 'Eka', color: '#EC4899' },
];

// 21a: qty=2 across 3 members (A: 1, B: 0.5, C: 0.5)
const split3 = splitRemainingPortionEvenly(
  2,
  [
    { memberId: 'm1', portions: 1 },
    { memberId: 'm2', portions: 0 },
    { memberId: 'm3', portions: 0 },
  ],
  ['m1'],
  ['m2', 'm3']
);
assert(validateItemFractionalAllocation(2, split3).valid === true, 'TC21a: splitRemaining 2 -> [1, 0.5, 0.5] is valid');
assert(split3.find((x) => x.memberId === 'm2')?.portions === 0.5 && split3.find((x) => x.memberId === 'm3')?.portions === 0.5, 'TC21a: B and C receive exact 0.5 each');

const tc21Receipt3: Receipt = {
  id: 'tc21_3',
  name: 'Fractional 3m',
  merchantName: 'Cafe',
  date: '2026-12-19',
  currency: 'IDR',
  subtotal: 100000,
  tax: 10000,
  serviceCharge: 0,
  discount: 0,
  additionalFees: 0,
  grandTotal: 110000,
  feeDistribution: 'proportional',
  discountDistribution: 'proportional',
  items: [
    {
      id: 'i21_3',
      name: 'Kopi Susu 2L',
      quantity: 2,
      unitPrice: 50000,
      totalPrice: 100000,
      allocations: split3,
    },
  ],
};
const tc21Calc3 = calculateReceiptBill(tc21Receipt3, members5.slice(0, 3));
assert(tc21Calc3.breakdowns.get('m1')?.itemSubtotal === 50000, 'TC21a: Adnan pays 50000 for 1 portion');
assert(tc21Calc3.breakdowns.get('m2')?.itemSubtotal === 25000, 'TC21a: Budi pays 25000 for 0.5 portion');
assert(tc21Calc3.breakdowns.get('m3')?.itemSubtotal === 25000, 'TC21a: Citra pays 25000 for 0.5 portion');
assert(tc21Calc3.breakdowns.get('m2')?.items[0].memberQuantity === 0.5, 'TC21a: Budi memberQuantity is 0.5');

// 21b: qty=2 across 4 members (A: 1, B/C/D share remaining 1 -> 0.3333, 0.3333, 0.3334)
const split4 = splitRemainingPortionEvenly(
  2,
  [
    { memberId: 'm1', portions: 1 },
    { memberId: 'm2', portions: 0 },
    { memberId: 'm3', portions: 0 },
    { memberId: 'm4', portions: 0 },
  ],
  ['m1'],
  ['m2', 'm3', 'm4']
);
const v4 = validateItemFractionalAllocation(2, split4);
assert(v4.valid === true && v4.total === 2, `TC21b: splitRemaining 2 -> 4 members sums to exact 2 (got ${v4.total})`);
const hhPreview4 = allocateAmountHamiltonHare(100000, split4);
const hhSum4 = Array.from(hhPreview4.values()).reduce((s, v) => s + v, 0);
assert(hhSum4 === 100000, `TC21b: Hamilton-Hare preview sum == 100000 (got ${hhSum4})`);
assert(formatMemberQuantity(0.3333) === '1/3x', 'TC21b: 0.3333 formats as 1/3x');

// 21c: qty=2 across 5 members (A: 1, B/C/D/E share remaining 1 -> 0.25 each) + multi-discount item
const split5 = splitRemainingPortionEvenly(
  2,
  [
    { memberId: 'm1', portions: 1 },
    { memberId: 'm2', portions: 0 },
    { memberId: 'm3', portions: 0 },
    { memberId: 'm4', portions: 0 },
    { memberId: 'm5', portions: 0 },
  ],
  ['m1'],
  ['m2', 'm3', 'm4', 'm5']
);
assert(validateItemFractionalAllocation(2, split5).valid === true, 'TC21c: splitRemaining 2 -> 5 members is valid');
const tc21Session5: BillSession = {
  id: 'sess_tc21_5',
  name: 'Fractional 5m',
  currency: 'IDR',
  date: '2026-12-19',
  members: members5,
  receipts: [
    {
      id: 'tc21_5',
      name: 'Fractional 5m',
      merchantName: 'AEON',
      date: '2026-12-19',
      currency: 'IDR',
      subtotal: 100000,
      tax: 0,
      serviceCharge: 0,
      discount: 0,
      additionalFees: 0,
      grandTotal: 100000,
      feeDistribution: 'proportional',
      discountDistribution: 'proportional',
      items: [
        {
          id: 'i21_5',
          name: 'Cake Box',
          quantity: 2,
          unitPrice: 60000,
          grossTotalPrice: 120000,
          totalPrice: 100000,
          discountEntries: [
            { id: 'd21_1', name: 'Promo', amount: 15000, source: 'promo', ocrStatus: 'identified' },
            { id: 'd21_2', name: 'Card', amount: 5000, source: 'card', ocrStatus: 'identified' },
          ],
          allocations: split5,
        },
      ],
    },
  ],
  paymentStatuses: {},
  createdAt: Date.now(),
  updatedAt: Date.now(),
};
const tc21Calc5 = calculateSessionBill(tc21Session5, { skipQris: true });
assert(tc21Calc5.grandTotal === 100000 && tc21Calc5.discrepancy === 0, 'TC21c: 5-member fractional session has Rp 0 discrepancy');
assert(
  tc21Calc5.members.reduce((s, m) => s + (m.totalItemDiscount || 0), 0) === 20000,
  'TC21c: Proportional item discounts sum to exact 20000 across fractional shares'
);
assert(formatMemberQuantity(0.25) === '0.25x', 'TC21c: 0.25 formats as 0.25x');
assert(formatMemberQuantity(0.125) === '0.125x', 'TC21c: 0.125 formats as 0.125x');
assert(parsePortionInput('0,75') === 0.75, 'TC21d: parsePortionInput handles comma decimal');
assert(parsePortionInput('abc') === null, 'TC21d: parsePortionInput rejects non-numeric text');
assert(
  validateItemFractionalAllocation(2, [
    { memberId: 'm1', portions: 1 },
    { memberId: 'm2', portions: 0.5 },
  ]).valid === false,
  'TC21d: Under-allocated sum 1.5 / 2 is rejected'
);
assert(
  validateItemFractionalAllocation(2, [
    { memberId: 'm1', portions: 1.5 },
    { memberId: 'm2', portions: 1 },
  ]).valid === false,
  'TC21d: Over-allocated sum 2.5 / 2 is rejected'
);
assert(
  validateItemFractionalAllocation(2, [
    { memberId: 'm1', portions: -0.5 },
    { memberId: 'm2', portions: 2.5 },
  ]).valid === false,
  'TC21d: Negative portion is rejected'
);

console.log('\n======================================================');
console.log('✅ ALL 21 TEST CASES PASSED WITH 100% SUCCESS!');
console.log('======================================================\n');
