// Deutsche Zahlen lesen und schreiben. Ohne DOM, ohne Netzwerk.

/** Liest "1.000", "3,5", "1.234,5", "3.5", "2 Mio" ... Gibt eine Zahl oder null zurück. */
export function parseGerman(input) {
  if (typeof input !== 'string') return null;
  let s = input.trim().toLowerCase().replace(/[\s'’_\u00a0]/g, '').replace(/[−–]/g, '-');
  let factor = 1;
  const suffix = s.match(/(tsd|mio|mrd)\.?$/);
  if (suffix) {
    factor = { tsd: 1e3, mio: 1e6, mrd: 1e9 }[suffix[1]];
    s = s.slice(0, suffix.index);
  }
  if (!/^[+-]?[\d.,]*\d[.,]?$/.test(s)) return null;
  const sign = s[0] === '-' ? -1 : 1;
  s = s.replace(/^[+-]/, '').replace(/[.,]$/, '');
  if (!/^\d{1,3}(\.\d{3})+(,\d+)?$|^\d+([.,]\d+)?$|^[.,]\d+$/.test(s)) return null;
  // Punkt ist Tausendertrenner, sobald die Gruppen passen ("1.000"), sonst Dezimalpunkt ("3.5", "0.125").
  if (/^[1-9]\d{0,2}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, '');
  else if ((s.match(/\./g) || []).length > 1) return null;
  s = s.replace(',', '.');
  const n = Number(s) * factor * sign;
  if (!Number.isFinite(n) || Math.abs(n) > 1e18) return null;
  const clean = Number(n.toPrecision(15));
  return clean === 0 ? 0 : clean;
}

export function formatNumber(n, unit = '') {
  if (n === null || n === undefined || !Number.isFinite(n)) return '–';
  return new Intl.NumberFormat('de-DE', {
    maximumFractionDigits: 6,
    useGrouping: unit !== 'Jahr',
  }).format(n);
}

export function formatValue(n, unit = '') {
  const s = formatNumber(n, unit);
  return !unit || unit === 'Jahr' ? s : `${s}\u00a0${unit}`;
}

export function formatChips(n) {
  if (n >= 1e6) return new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 }).format(n / 1e6) + '\u00a0Mio';
  return new Intl.NumberFormat('de-DE').format(n);
}
