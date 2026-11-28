// Kitty shows money with Intl en-ZA (packages/money formatMoney): "R 150,00", where the gap is a no-break space and
// the decimal mark can be a comma or a point depending on the runtime's ICU data. This matches any of those.
export function zar(minor: number): RegExp {
  const rands = Math.floor(Math.abs(minor) / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, "[\s\u00a0,]?");
  const cents = String(Math.abs(minor) % 100).padStart(2, "0");
  return new RegExp(`R[\s\u00a0]?${rands}[.,]${cents}`);
}
