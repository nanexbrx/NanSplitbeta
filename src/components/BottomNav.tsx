import React from 'react';
import type { LucideIcon } from 'lucide-react';

export interface BottomNavItem<K extends string> {
  key: K;
  label: string;
  icon: LucideIcon;
  /** Angka kecil di atas ikon */
  badge?: number;
}

interface BottomNavProps<K extends string> {
  label: string;
  items: BottomNavItem<K>[];
  active: K;
  onSelect: (key: K) => void;
  /** Tombol bulat di tengah */
  action?: { label: string; /** Tulisan kecil di bawah tombol */ text?: string; icon: LucideIcon; onClick: () => void; id?: string; busy?: boolean; disabled?: boolean };
}

/** Navigasi bawah yang selalu terlihat. Halaman pemakainya perlu kelas pb-nav. */
export function BottomNav<K extends string>({ label, items, active, onSelect, action }: BottomNavProps<K>) {
  const half = Math.ceil(items.length / 2);
  const columns = items.length + (action ? 1 : 0);
  const activeIndex = items.findIndex((item) => item.key === active);
  const slot = action && activeIndex >= half ? activeIndex + 1 : activeIndex;

  const renderItem = (item: BottomNavItem<K>) => {
    const Icon = item.icon;
    const isActive = item.key === active;
    return (
      <button
        key={item.key}
        type="button"
        aria-current={isActive ? 'page' : undefined}
        onClick={() => onSelect(item.key)}
        className={`relative h-16 min-w-0 flex flex-col items-center justify-center gap-0.5 cursor-pointer ${
          isActive ? 'text-brand-ink' : 'text-muted hover:text-ink'
        }`}
      >
        <span className="relative h-7 flex items-center">
          <Icon className="w-[22px] h-[22px]" strokeWidth={isActive ? 2.25 : 1.75} aria-hidden="true" />
          {Boolean(item.badge) && (
            <span className="absolute -top-0.5 left-3.5 min-w-[18px] h-[18px] px-1 rounded-full bg-danger-strong text-white text-[11px] leading-[18px] font-semibold text-center">
              {item.badge}
            </span>
          )}
        </span>
        <span className={`text-xs leading-4 truncate max-w-full px-0.5 ${isActive ? 'font-semibold' : 'font-medium'}`}>
          {item.label}
        </span>
      </button>
    );
  };

  return (
    <nav aria-label={label} className="bottom-nav">
      <div className="relative max-w-xl mx-auto grid" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {activeIndex >= 0 && (
          <span
            aria-hidden="true"
            className="bottom-nav-pill"
            style={{ width: `${100 / columns}%`, transform: `translateX(${slot * 100}%)` }}
          />
        )}
        {items.slice(0, action ? half : undefined).map(renderItem)}
        {action && (
          <div className="flex flex-col items-center">
            <button
              id={action.id}
              type="button"
              data-sound="tap"
              onClick={action.onClick}
              disabled={action.disabled}
              aria-label={action.label}
              aria-busy={action.busy || undefined}
              className="fab -mt-5 disabled:opacity-60"
            >
              <action.icon className={`w-6 h-6 ${action.busy ? 'animate-spin' : ''}`} strokeWidth={2.25} aria-hidden="true" />
            </button>
            {action.text && (
              <span className="mt-1 text-xs leading-4 font-semibold text-brand-ink" aria-hidden="true">
                {action.text}
              </span>
            )}
          </div>
        )}
        {action && items.slice(half).map(renderItem)}
      </div>
    </nav>
  );
}
