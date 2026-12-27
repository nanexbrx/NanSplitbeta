export interface PastedItem {
  name: string;
  quantity: number;
  unitPrice: number;
}

const toInt = (raw: string) => parseInt(raw.replace(/[.,]/g, ''), 10) || 0;

/** Baca satu baris pesanan: "Nasi Goreng 35000", "Es Teh 8000 x 2", atau "Es Teh 2x 8.000". */
export function parsePastedItem(line: string): PastedItem | null {
  const clean = line.replace(/\brp\.?\s*/gi, '').trim();

  const pair = clean.match(/^(.*?)\s*\b(\d[\d.,]*)\s*[x×]\s*(\d[\d.,]*)$/i);
  if (pair) {
    const [a, b] = [toInt(pair[2]), toInt(pair[3])];
    const [quantity, unitPrice] = a < b ? [a, b] : [b, a];
    return quantity > 0 ? { name: pair[1].trim(), quantity, unitPrice } : null;
  }

  const single = clean.match(/^(.*?)\s+(\d[\d.,]*)$/);
  if (!single) return null;
  const unitPrice = toInt(single[2]);
  return unitPrice > 0 ? { name: single[1].trim(), quantity: 1, unitPrice } : null;
}
