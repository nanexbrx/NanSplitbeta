export interface DemoReceiptPreset {
  id: string;
  name: string;
  merchantName: string;
  category: string;
  items: {
    name: string;
    quantity: number;
    unitPrice: number;
    totalPrice: number;
    confidence: 'high' | 'medium' | 'low';
  }[];
  subtotal: number;
  tax: number;
  serviceCharge: number;
  discount: number;
  additionalFees: number;
  grandTotal: number;
  currency: string;
}

export const DEMO_RECEIPTS: DemoReceiptPreset[] = [
  {
    id: 'demo_ramen',
    name: 'Ramen Dinner',
    merchantName: 'Ippudo Ramen',
    category: 'Japanese Cuisine',
    currency: 'IDR',
    items: [
      { name: 'Shiromaru Special Ramen', quantity: 1, unitPrice: 78000, totalPrice: 78000, confidence: 'high' },
      { name: 'Akamaru Spicy Ramen', quantity: 1, unitPrice: 82000, totalPrice: 82000, confidence: 'high' },
      { name: 'Pan-fried Pork Gyoza', quantity: 1, unitPrice: 42000, totalPrice: 42000, confidence: 'high' },
      { name: 'Ocha Cold (Free Refill)', quantity: 2, unitPrice: 15000, totalPrice: 30000, confidence: 'high' },
      { name: 'Chashu Rice Bowl', quantity: 1, unitPrice: 45000, totalPrice: 45000, confidence: 'medium' },
    ],
    subtotal: 277000,
    tax: 27700, // 10% PB1
    serviceCharge: 13850, // 5% Service
    discount: 0,
    additionalFees: 0,
    grandTotal: 318550,
  },
  {
    id: 'demo_cafe',
    name: 'Artisan Cafe & Bakery',
    merchantName: 'Seven Seeds Coffee',
    category: 'Cafe & Drinks',
    currency: 'IDR',
    items: [
      { name: 'Double Espresso Flat White', quantity: 2, unitPrice: 38000, totalPrice: 76000, confidence: 'high' },
      { name: 'Iced Spanish Latte', quantity: 1, unitPrice: 44000, totalPrice: 44000, confidence: 'high' },
      { name: 'Almond Croissant', quantity: 2, unitPrice: 32000, totalPrice: 64000, confidence: 'high' },
      { name: 'Truffle Fries (Sharing)', quantity: 1, unitPrice: 50000, totalPrice: 50000, confidence: 'high' },
    ],
    subtotal: 234000,
    tax: 23400,
    serviceCharge: 0,
    discount: 20000, // Member voucher discount
    additionalFees: 0,
    grandTotal: 237400,
  },
  {
    id: 'demo_pizza',
    name: 'Pizza Party',
    merchantName: 'Luigi Woodfire Pizzeria',
    category: 'Italian',
    currency: 'IDR',
    items: [
      { name: 'Quattro Formaggi Pizza (Large)', quantity: 1, unitPrice: 145000, totalPrice: 145000, confidence: 'high' },
      { name: 'Pepperoni & Hot Honey Pizza', quantity: 1, unitPrice: 135000, totalPrice: 135000, confidence: 'high' },
      { name: 'Caesar Salad with Grilled Chicken', quantity: 1, unitPrice: 65000, totalPrice: 65000, confidence: 'high' },
      { name: 'San Pellegrino Sparkling Water', quantity: 3, unitPrice: 28000, totalPrice: 84000, confidence: 'high' },
    ],
    subtotal: 429000,
    tax: 42900,
    serviceCharge: 21450,
    discount: 0,
    additionalFees: 2000, // Eco packaging fee
    grandTotal: 495350,
  },
];
