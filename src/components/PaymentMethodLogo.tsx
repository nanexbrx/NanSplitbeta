import React, { useState, useEffect } from 'react';
import { resolvePaymentMethodVisual } from '../utils/paymentMethodVisuals';

interface PaymentMethodLogoProps {
  name: string;
  category: 'bank' | 'ewallet';
  size?: 'sm' | 'md';
  className?: string;
}

export const PaymentMethodLogo: React.FC<PaymentMethodLogoProps> = ({
  name,
  category,
  size = 'md',
  className = '',
}) => {
  const spec = resolvePaymentMethodVisual(name, category);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [spec.logoSrc]);

  if (!spec.logoSrc || imgFailed) {
    return (
      <span
        className={`inline-flex items-center px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[11px] font-extrabold tracking-tight text-slate-900 shrink-0 ${className}`}
      >
        {name || spec.displayName}
      </span>
    );
  }

  const frameSizeClass =
    size === 'sm'
      ? 'h-6 max-w-[78px] px-1.5 py-0.5 rounded-md'
      : 'h-8 max-w-[104px] px-2 py-1 rounded-lg';

  const imgSizeClass =
    spec.aspectHint === 'square'
      ? size === 'sm'
        ? 'h-4 w-4'
        : 'h-6 w-6'
      : size === 'sm'
        ? 'h-4 max-w-[66px]'
        : 'h-5 max-w-[88px]';

  return (
    <span
      className={`inline-flex items-center justify-center bg-white border border-slate-200/90 shadow-2xs shrink-0 ${frameSizeClass} ${className}`}
    >
      <img
        src={spec.logoSrc}
        alt={spec.displayName}
        loading="lazy"
        onError={() => setImgFailed(true)}
        className={`${imgSizeClass} w-auto object-contain select-none`}
      />
    </span>
  );
};
