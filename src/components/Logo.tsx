import React from 'react';

/** Logo NanSplit: huruf N yang terbelah jadi dua bagian sama besar. Bentuknya sama dengan public/favicon.svg. */
export const Logo: React.FC<{ className?: string }> = ({ className = 'w-8 h-8' }) => (
  <svg viewBox="0 0 48 48" className={`shrink-0 ${className}`} aria-hidden="true">
    <rect width="48" height="48" rx="13" fill="#1f4a44" />
    <path
      d="M11.4 11.4 L19.4 11.4 L25.49 20.32 L20.03 24.05 L19.4 23.12 L19.4 36.6 L11.4 36.6 Z"
      fill="#ffffff"
      stroke="#ffffff"
      strokeWidth="2"
      strokeLinejoin="round"
    />
    <path
      d="M36.6 36.6 L28.6 36.6 L22.51 27.68 L27.97 23.95 L28.6 24.88 L28.6 11.4 L36.6 11.4 Z"
      fill="#8fd6c6"
      stroke="#8fd6c6"
      strokeWidth="2"
      strokeLinejoin="round"
    />
  </svg>
);
