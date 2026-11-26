export interface PaymentMethodVisualSpec {
  id: string;
  category: 'bank' | 'ewallet';
  displayName: string;
  logoSrc: string | null;
  aspectHint: 'wide' | 'square';
}

const OFFICIAL_BANK_LOGOS: Array<{ match: RegExp; spec: Omit<PaymentMethodVisualSpec, 'category'> }> = [
  {
    match: /\b(blu|bca\s*digital)\b/i,
    spec: {
      id: 'blu',
      displayName: 'blu by BCA Digital',
      logoSrc: '/payment-logos/blu.svg',
      aspectHint: 'wide',
    },
  },
  {
    match: /\bbca\b/i,
    spec: {
      id: 'bca',
      displayName: 'BCA',
      logoSrc: '/payment-logos/bca.svg',
      aspectHint: 'wide',
    },
  },
  {
    match: /\b(mandiri|livin)\b/i,
    spec: {
      id: 'mandiri',
      displayName: 'Bank Mandiri',
      logoSrc: '/payment-logos/mandiri.svg',
      aspectHint: 'wide',
    },
  },
  {
    match: /\b(bri|brimo)\b/i,
    spec: {
      id: 'bri',
      displayName: 'BRI',
      logoSrc: '/payment-logos/bri.svg',
      aspectHint: 'wide',
    },
  },
  {
    match: /\b(bni|wondr)\b/i,
    spec: {
      id: 'bni',
      displayName: 'BNI',
      logoSrc: '/payment-logos/bni.svg',
      aspectHint: 'wide',
    },
  },
  {
    match: /\b(bsi|bank\s*syariah)\b/i,
    spec: {
      id: 'bsi',
      displayName: 'BSI',
      logoSrc: '/payment-logos/bsi.svg',
      aspectHint: 'wide',
    },
  },
  {
    match: /\b(cimb|niaga|octo)\b/i,
    spec: {
      id: 'cimb',
      displayName: 'CIMB Niaga',
      logoSrc: '/payment-logos/cimb.svg',
      aspectHint: 'wide',
    },
  },
  {
    match: /\bpermata\b/i,
    spec: {
      id: 'permata',
      displayName: 'Permata Bank',
      logoSrc: '/payment-logos/permata.svg',
      aspectHint: 'wide',
    },
  },
  {
    match: /\bjago\b/i,
    spec: {
      id: 'jago',
      displayName: 'Bank Jago',
      logoSrc: '/payment-logos/jago.svg',
      aspectHint: 'wide',
    },
  },
  {
    match: /\bseabank\b/i,
    spec: {
      id: 'seabank',
      displayName: 'SeaBank',
      logoSrc: '/payment-logos/seabank.svg',
      aspectHint: 'wide',
    },
  },
  {
    match: /\bjenius\b/i,
    spec: {
      id: 'jenius',
      displayName: 'Jenius',
      logoSrc: '/payment-logos/jenius.svg',
      aspectHint: 'wide',
    },
  },
];

const OFFICIAL_EWALLET_LOGOS: Array<{ match: RegExp; spec: Omit<PaymentMethodVisualSpec, 'category'> }> = [
  {
    match: /\b(gopay|go-pay)\b/i,
    spec: {
      id: 'gopay',
      displayName: 'GoPay',
      logoSrc: '/payment-logos/gopay.svg',
      aspectHint: 'wide',
    },
  },
  {
    match: /\bovo\b/i,
    spec: {
      id: 'ovo',
      displayName: 'OVO',
      logoSrc: '/payment-logos/ovo.svg',
      aspectHint: 'wide',
    },
  },
  {
    match: /\bdana\b/i,
    spec: {
      id: 'dana',
      displayName: 'DANA',
      logoSrc: '/payment-logos/dana.svg',
      aspectHint: 'wide',
    },
  },
  {
    match: /\b(shopeepay|spay)\b/i,
    spec: {
      id: 'shopeepay',
      displayName: 'ShopeePay',
      logoSrc: '/payment-logos/shopeepay.svg',
      aspectHint: 'wide',
    },
  },
  {
    match: /\blinkaja\b/i,
    spec: {
      id: 'linkaja',
      displayName: 'LinkAja',
      logoSrc: '/payment-logos/linkaja.svg',
      aspectHint: 'square',
    },
  },
];

export function resolvePaymentMethodVisual(
  rawName: string,
  category: 'bank' | 'ewallet'
): PaymentMethodVisualSpec {
  const cleanName = String(rawName || '').trim();
  const primaryList = category === 'bank' ? OFFICIAL_BANK_LOGOS : OFFICIAL_EWALLET_LOGOS;

  for (const item of primaryList) {
    if (item.match.test(cleanName)) {
      return {
        ...item.spec,
        category,
      };
    }
  }

  const secondaryList = category === 'bank' ? OFFICIAL_EWALLET_LOGOS : OFFICIAL_BANK_LOGOS;
  for (const item of secondaryList) {
    if (item.match.test(cleanName)) {
      return {
        ...item.spec,
        category,
      };
    }
  }

  return {
    id: category === 'bank' ? 'text_fallback_bank' : 'text_fallback_ewallet',
    category,
    displayName: cleanName || (category === 'bank' ? 'Bank' : 'E-Wallet'),
    logoSrc: null,
    aspectHint: 'wide',
  };
}
