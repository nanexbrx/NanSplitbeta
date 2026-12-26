import React, { useRef, useState } from 'react';

/** Deretan kartu yang digeser ke samping dan berhenti pas di tiap kartu. */
export const SnapRow: React.FC<{
  label: string;
  children: React.ReactNode;
  /** Lebar tiap kartu */
  itemClassName?: string;
  dots?: boolean;
}> = ({ label, children, itemClassName = 'w-[86%] sm:w-[70%]', dots = true }) => {
  const rowRef = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(0);
  const items = React.Children.toArray(children).filter(Boolean);
  const single = items.length === 1;

  const handleScroll = () => {
    const row = rowRef.current;
    if (!row) return;
    const atEnd = row.scrollLeft + row.clientWidth >= row.scrollWidth - 4;
    const step = ((row.children[1] as HTMLElement | undefined)?.offsetLeft ?? 0) - (row.children[0] as HTMLElement).offsetLeft;
    setCurrent(atEnd ? items.length - 1 : step > 0 ? Math.round(row.scrollLeft / step) : 0);
  };

  return (
    <div className="space-y-3">
      <div
        ref={rowRef}
        role="group"
        aria-label={label}
        data-no-drag=""
        onScroll={single ? undefined : handleScroll}
        className="snap-row"
      >
        {items.map((child, i) => (
          <div key={(child as React.ReactElement).key ?? i} className={`snap-start shrink-0 ${single ? 'w-full' : itemClassName}`}>
            {child}
          </div>
        ))}
      </div>
      {dots && !single && (
        <div className="flex justify-center gap-1.5" aria-hidden="true">
          {items.map((_, i) => (
            <span key={i} className="snap-dot" data-on={i === Math.min(current, items.length - 1)} />
          ))}
        </div>
      )}
    </div>
  );
};
