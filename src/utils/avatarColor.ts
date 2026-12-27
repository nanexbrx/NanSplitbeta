/** Warna orang, digelapkan seperlunya supaya inisial putih di atasnya terbaca (kontras minimal 4,5). */
export function avatarColor(color?: string | null): string {
  const match = /^#([0-9a-f]{6})$/i.exec(color || '');
  if (!match) return color || '#5b6a66';
  let rgb = [0, 2, 4].map((i) => parseInt(match[1].slice(i, i + 2), 16));
  const contrast = () => {
    const [r, g, b] = rgb.map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
  };
  while (contrast() < 4.5) rgb = rgb.map((v) => Math.floor(v * 0.94));
  return `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}
