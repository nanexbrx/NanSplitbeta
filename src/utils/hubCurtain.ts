/** Membuka tirai animasi pembuka di index.html. Aman dipanggil berkali-kali. */
export const openHubCurtain = (): void => {
  if (typeof window === 'undefined') return;
  (window as Window & { __openHubCurtain?: () => void }).__openHubCurtain?.();
};
