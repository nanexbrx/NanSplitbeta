const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

/** "2026-12-26" jadi "26 Des 2026". Teks yang bukan tanggal ISO dikembalikan apa adanya. */
export function formatDateId(value?: string | null): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
  const month = match && MONTHS[Number(match[2]) - 1];
  return match && month ? `${Number(match[3])} ${month} ${match[1]}` : value || '';
}
