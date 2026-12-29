import React, { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { SEARCH_FROM, useSearch } from '../utils/search';

/** Pencarian yang mulai sebagai ikon lalu memanjang jadi kolom saat diketuk (icon to search bar). */
export const ExpandingSearch: React.FC<{
  value: string;
  onChange: (value: string) => void;
  label: string;
  count?: number;
}> = ({ value, onChange, label, count }) => {
  const [open, setOpen] = useState(Boolean(value));
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);
  const expanded = open || Boolean(value);
  return (
    <div role="search" className="flex justify-end">
      <div
        className="search-grow relative h-12 overflow-hidden"
        style={{ width: expanded ? '100%' : '3rem' }}
      >
        <button
          type="button"
          aria-label={label}
          aria-expanded={expanded}
          onClick={() => setOpen(true)}
          tabIndex={expanded ? -1 : 0}
          className="absolute left-0 top-0 w-12 h-12 flex items-center justify-center rounded-full bg-surface border border-line text-muted press-squish cursor-pointer"
          style={{ opacity: expanded ? 0 : 1, pointerEvents: expanded ? 'none' : 'auto' }}
        >
          <Search className="w-5 h-5" aria-hidden="true" />
        </button>
        <div className="absolute inset-0" style={{ opacity: expanded ? 1 : 0 }}>
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-muted pointer-events-none" aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            aria-label={label}
            placeholder={label}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onBlur={() => { if (!value) setOpen(false); }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
              else if (e.key === 'Escape') { e.preventDefault(); onChange(''); e.currentTarget.blur(); }
            }}
            enterKeyHint="search"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            className="appearance-none w-full h-12 pl-12 pr-12 bg-surface border border-line rounded-full text-base text-ink placeholder:text-muted focus:outline-hidden focus:ring-2 focus:ring-brand focus:border-brand [&::-webkit-search-cancel-button]:hidden"
          />
          {value && (
            <button
              type="button"
              aria-label="Kosongkan pencarian"
              onClick={() => { onChange(''); inputRef.current?.focus(); }}
              className="absolute right-0.5 top-0.5 w-11 h-11 rounded-full text-muted hover:text-ink flex items-center justify-center cursor-pointer"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          )}
        </div>
        <span className="sr-only" role="status">{value && count !== undefined ? `${count} hasil` : ''}</span>
      </div>
    </div>
  );
};

export const SearchField: React.FC<{
  value: string;
  onChange: (value: string) => void;
  /** Dipakai sebagai placeholder dan nama untuk pembaca layar */
  label: string;
  /** Jumlah hasil, dibacakan pembaca layar */
  count?: number;
}> = ({ value, onChange, label, count }) => {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div role="search" className="relative">
      <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-muted pointer-events-none" aria-hidden="true" />
      <input
        ref={inputRef}
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            // Tutup keyboard saja, jangan ikut mengirim formulir di sekitarnya
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === 'Escape' && value) {
            e.preventDefault();
            e.nativeEvent.stopPropagation();
            onChange('');
          }
        }}
        enterKeyHint="search"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        className="appearance-none w-full h-12 pl-12 pr-12 bg-surface border border-line rounded-full text-base text-ink placeholder:text-muted focus:outline-hidden focus:ring-2 focus:ring-brand focus:border-brand [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button
          type="button"
          aria-label="Kosongkan pencarian"
          onClick={() => {
            onChange('');
            inputRef.current?.focus();
          }}
          className="absolute right-0.5 top-0.5 w-11 h-11 rounded-full text-muted hover:text-ink flex items-center justify-center cursor-pointer"
        >
          <X className="w-5 h-5" aria-hidden="true" />
        </button>
      )}
      <span className="sr-only" role="status">
        {value && count !== undefined ? `${count} hasil` : ''}
      </span>
    </div>
  );
};

export const NoResults: React.FC = () => <p className="py-8 text-center text-base text-muted">Tidak ketemu.</p>;

/** Daftar dengan kolom cari di atasnya. Kolomnya hanya muncul kalau daftarnya panjang. */
export function SearchList<T>({
  items,
  idOf,
  textOf,
  label = 'Cari nama',
  total = items.length,
  pinned,
  className,
  children,
}: {
  items: T[];
  idOf: (item: T) => string;
  textOf: (item: T) => string;
  label?: string;
  /** Panjang daftar sebelum disaring yang lain, supaya kolomnya tidak hilang-timbul */
  total?: number;
  /** Yang selalu tampil walau tidak cocok, misalnya karena perlu diperbaiki */
  pinned?: (item: T) => boolean;
  className?: string;
  children: (shown: T[], searching: boolean) => React.ReactNode;
}) {
  const { query, setQuery, searching, shown: found } = useSearch(items, idOf, textOf);
  const shown = pinned && searching ? items.filter((item) => found.includes(item) || pinned(item)) : found;
  const listRef = useRef<HTMLDivElement>(null);
  // Tinggi daftar ditahan selama mencari, supaya kolomnya tidak loncat saat hasilnya menyusut
  const [height, setHeight] = useState<number>();

  const change = (value: string) => {
    if (!query && value) setHeight(listRef.current?.offsetHeight);
    if (!value) setHeight(undefined);
    setQuery(value);
  };

  const open = total >= SEARCH_FROM || query !== '';
  return (
    <div className={open ? 'space-y-3' : undefined}>
      {open && <SearchField value={query} onChange={change} label={label} count={shown.length} />}
      <div ref={listRef} className={className} style={height ? { minHeight: height } : undefined}>
        {searching && items.length > 0 && shown.length === 0 ? <NoResults /> : children(shown, searching)}
      </div>
    </div>
  );
}
