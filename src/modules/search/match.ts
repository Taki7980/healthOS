import {normalizeMedicine,type Medicine} from '../core/domain.js';

// Units and dosage-form words customers add ("Telma 40 tab", "crocin syrup", "500mg"). Stripped before normalizing.
const NOISE = /(?<![a-z])(tablets?|tabs?|capsules?|caps?|syrup|injection|inj|strip|mg|ml)(?![a-z])/g;

// Optimal string alignment distance: Levenshtein plus adjacent transposition.
const osa = (a: string, b: string): number => {
  const d = Array.from({length: a.length+1}, (_, i) => Array.from({length: b.length+1}, (_, j) => (i===0 ? j : j===0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i-1][j]+1, d[i][j-1]+1, d[i-1][j-1]+(a[i-1]===b[j-1]?0:1));
    if (i>1 && j>1 && a[i-1]===b[j-2] && a[i-2]===b[j-1]) d[i][j] = Math.min(d[i][j], d[i-2][j-2]+1);
  }
  return d[a.length][b.length];
};

const brandAndAliases = (m: Medicine) => [m.brandName, ...m.aliases].map(normalizeMedicine);
// Generic name alone matches strengthless input; generic+strength only when the catalog gives a strength.
const names = (m: Medicine) => {
  if (!m.genericName) return brandAndAliases(m);
  const generic = normalizeMedicine(m.genericName);
  return [...brandAndAliases(m), generic, ...(m.strength ? [generic+normalizeMedicine(m.strength)] : [])];
};
const only = (xs: Medicine[]) => (xs.length === 1 ? xs[0] : undefined);

// Resolve free text a customer typed to a catalog medicine. Undefined when unknown or ambiguous: never guess a dose.
export function matchMedicine(input: string, catalog: Medicine[]): Medicine|undefined {
  const n = normalizeMedicine(input.toLowerCase().replace(/\b(please|pls)\s*$/, '').replace(NOISE, ''));
  if (!n) return undefined;
  const active = catalog.filter(m => m.active);

  const exact = active.filter(m => names(m).includes(n));
  if (exact.length) return only(exact);

  // Strengthless input ("telma", "azithral"): only a brand/alias that differs by digits (the strength) counts.
  if (!/\d/.test(n)) {
    const prefixed = active.filter(m => brandAndAliases(m).some(f => f.startsWith(n) && /^\d*$/.test(f.slice(n.length))));
    if (prefixed.length) return only(prefixed);
  }

  // Typo tolerance: the strength digits must match exactly, so a typo can never change the dose.
  const max = n.length >= 9 ? 2 : n.length >= 5 ? 1 : 0;
  if (max === 0) return undefined;
  const digits = (s: string) => s.replace(/\D/g, '');
  const letters = (s: string) => s.replace(/\d/g, '');
  const scored = active.flatMap(m => names(m).filter(f => digits(f) === digits(n)).map(f => ({m, d: osa(letters(n), letters(f))})));
  if (!scored.length) return undefined;
  const best = Math.min(...scored.map(s => s.d));
  if (best > max) return undefined;
  return only([...new Set(scored.filter(s => s.d === best).map(s => s.m))]);
}
