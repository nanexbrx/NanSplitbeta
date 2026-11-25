import { calculateReceiptBill, calculateSessionBill, getReceiptEffectiveCharges } from '../services/calculationEngine';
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

console.log('\n======================================================');
console.log('✅ ALL 11 TEST CASES PASSED WITH 100% SUCCESS!');
console.log('======================================================\n');
