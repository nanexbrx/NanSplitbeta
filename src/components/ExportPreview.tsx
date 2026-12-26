import React, { useLayoutEffect, useRef, useState } from 'react';

interface ExportPreviewProps {
  /** Lebar asli kartu dalam px */
  cardWidth: number;
  children: React.ReactNode;
}

/** Mengecilkan pratinjau kartu supaya pas layar. Kartunya tetap berukuran asli, jadi hasil PNG tidak berubah. */
export const ExportPreview: React.FC<ExportPreviewProps> = ({ cardWidth, children }) => {
  const frameRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ scale: 1, height: 0 });

  useLayoutEffect(() => {
    const frame = frameRef.current;
    const card = cardRef.current;
    if (!frame || !card) return;
    const measure = () => {
      const scale = Math.min(1, frame.clientWidth / cardWidth);
      setSize({ scale, height: card.offsetHeight * scale });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    observer.observe(card);
    return () => observer.disconnect();
  }, [cardWidth]);

  return (
    <div className="bg-raised p-3 rounded-2xl max-h-[55vh] overflow-y-auto">
      <div ref={frameRef} className="overflow-hidden" style={{ height: size.height || undefined }}>
        <div
          ref={cardRef}
          className="origin-top-left mx-auto"
          style={{ width: cardWidth, transform: size.scale < 1 ? `scale(${size.scale})` : undefined }}
        >
          {children}
        </div>
      </div>
    </div>
  );
};
