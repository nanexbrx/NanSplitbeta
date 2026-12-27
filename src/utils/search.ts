import { useMemo, useRef, useState } from 'react';
import type { BillSession } from '../types';
import { formatDateId } from './date';

/** Kolom cari baru muncul kalau isi daftarnya sebanyak ini */
export const SEARCH_FROM = 6;

/** Huruf kecil, tanpa aksen dan tanda baca: "Nasi Goréng (Pedas)" jadi "nasi goreng pedas" */
export const normalizeSearch = (text: string): string =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Semua kata harus ada. Kata pendek dicocokkan dari awal kata, supaya "an" tidak memunculkan semua orang. */
const hasWords = (index: string, words: string[]) =>
  words.every((word) => ` ${index}`.includes(word.length < 3 ? ` ${word}` : word));

export const matchesSearch = (text: string, query: string): boolean => {
  const words = normalizeSearch(query).split(' ').filter(Boolean);
  return hasWords(normalizeSearch(text), words);
};

const billParts = (s: BillSession) => [
  ...(s.members ?? []).map((m) => m.name),
  ...(s.receipts ?? []).flatMap((r) => [r.merchantName, r.name, ...(r.items ?? []).map((i) => i.name)]),
].filter(Boolean);

const billTitle = (s: BillSession) => [s.name, s.location, formatDateId(s.date)].filter(Boolean).join(' ');

const billIndex = new WeakMap<BillSession, { sig: string; text: string }>();

/** Isi tagihan yang bisa dicari: nama, tempat, tanggal, orang, toko, dan menu */
export const billSearchText = (s: BillSession): string => {
  const sig = `${s.updatedAt || 0}:${s.receipts?.length || 0}:${s.members?.length || 0}`;
  const cached = billIndex.get(s);
  if (cached?.sig === sig) return cached.text;
  const text = [billTitle(s), ...billParts(s)].join(' ');
  billIndex.set(s, { sig, text });
  return text;
};

/** Orang atau menu yang membuat tagihan ini ketemu, kalau tidak terlihat dari judulnya */
export const billMatchHint = (s: BillSession, query: string): string | undefined => {
  const title = normalizeSearch(billTitle(s));
  const words = normalizeSearch(query).split(' ').filter((w) => w && !hasWords(title, [w]));
  if (words.length === 0) return undefined;
  const parts = [...new Set(billParts(s))];
  const whole = parts.find((p) => hasWords(normalizeSearch(p), words));
  const found = whole
    ? [whole]
    : words.map((w) => parts.find((p) => hasWords(normalizeSearch(p), [w])));
  return [...new Set(found.filter(Boolean))].join(', ') || undefined;
};

/**
 * Menyaring daftar. Hasilnya hanya dihitung ulang saat kata kuncinya atau isi daftarnya berubah,
 * jadi baris yang sedang diubah tidak menghilang di tengah jalan.
 */
export function useSearch<T>(items: T[], idOf: (item: T) => string, textOf: (item: T) => string) {
  const [query, setQuery] = useState('');
  const words = normalizeSearch(query);
  const ids = items.map(idOf).join('\n');
  const last = useRef<{ words: string; known: Set<string>; found: Set<string> } | null>(null);

  const found = useMemo(() => {
    if (!words) return (last.current = null);
    const before = last.current?.words === words ? last.current : null;
    const next = new Set<string>();
    for (const item of items) {
      const id = idOf(item);
      // Yang baru ditambahkan tetap terlihat walau tidak cocok
      const keep = before && (before.found.has(id) || !before.known.has(id));
      if (keep || matchesSearch(textOf(item), words)) next.add(id);
    }
    last.current = { words, known: new Set(items.map(idOf)), found: next };
    return last.current;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [words, ids]);

  return {
    query,
    setQuery,
    searching: words !== '',
    shown: found ? items.filter((item) => found.found.has(idOf(item))) : items,
  };
}
