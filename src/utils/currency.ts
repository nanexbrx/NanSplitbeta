export function formatCurrency(amount: number, currency: string = 'IDR'): string {
  const numericAmount = Number(amount);
  const safeAmount = Number.isFinite(numericAmount) ? numericAmount : 0;
  const rounded = Math.round(safeAmount);
  
  if (currency === 'IDR') {
    // Indonesian format: Rp45.000 (no decimals)
    const formatted = Math.abs(rounded).toLocaleString('id-ID');
    const sign = rounded < 0 ? '-' : '';
    return `${sign}Rp${formatted}`;
  }

  if (currency === 'USD') {
    return safeAmount.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
  }

  if (currency === 'SGD') {
    return safeAmount.toLocaleString('en-SG', { style: 'currency', currency: 'SGD' });
  }

  if (currency === 'MYR') {
    return `RM${safeAmount.toLocaleString('en-MY', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
  }

  return `${currency} ${rounded.toLocaleString()}`;
}

export function parseCurrencyInput(value: string | number, currency: string = 'IDR'): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') return isNaN(value) ? 0 : value;

  const str = String(value).trim();
  if (!str) return 0;

  if (currency === 'IDR') {
    // Indonesian Rupiah has no decimal cents in standard split billing.
    // Dots and commas are thousands separators.
    const isNegative = str.includes('-');
    const digitsOnly = str.replace(/\D/g, '');
    if (!digitsOnly) return 0;
    const num = parseInt(digitsOnly, 10);
    return isNegative ? -num : num;
  }

  // Fallback for currencies with decimals (USD, SGD, etc.)
  const isNegative = str.includes('-');
  const clean = str.replace(/[^0-9.]/g, '');
  const parsed = parseFloat(clean);
  if (isNaN(parsed)) return 0;
  return isNegative ? -parsed : parsed;
}
