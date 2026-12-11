import {normalizeMedicine,type Medicine} from '../core/domain.js';

// Units and dosage-form words customers add ("Telma 40 tab", "crocin syrup", "500mg"). Stripped before normalizing.
const NOISE = /(?<![a-z])(tablets?|tabs?|capsules?|caps?|syrup|injection|inj|strip|mg|ml)(?![a-z])/g;
const PREFIX_FORM = /^([a-z]+)\d*$/;

// Reusable rolling rows for bounded Optimal String Alignment distance (Levenshtein + adjacent transposition).
let rowPrev2 = new Int32Array(64);
let rowPrev = new Int32Array(64);
let rowCurr = new Int32Array(64);

const ensureBuffers = (size: number) => {
  if (rowCurr.length >= size) return;
  const next = Math.max(size, rowCurr.length * 2);
  rowPrev2 = new Int32Array(next);
  rowPrev = new Int32Array(next);
  rowCurr = new Int32Array(next);
};

// Returns OSA distance if <= max, otherwise returns max + 1 (early exit).
const osaBounded = (a: string, b: string, max: number): number => {
  const alen = a.length;
  const blen = b.length;
  if (Math.abs(alen - blen) > max) return max + 1;
  if (alen === 0) return blen;
  if (blen === 0) return alen;
  ensureBuffers(blen + 1);
  let p2 = rowPrev2;
  let p1 = rowPrev;
  let cur = rowCurr;
  for (let j = 0; j <= blen; j++) p1[j] = j;
  for (let i = 1; i <= alen; i++) {
    cur[0] = i;
    let rowMin = i;
    const ai = a.charCodeAt(i - 1);
    const aiPrev = i > 1 ? a.charCodeAt(i - 2) : -1;
    for (let j = 1; j <= blen; j++) {
      const bj = b.charCodeAt(j - 1);
      let cost = p1[j] + 1;
      const ins = cur[j - 1] + 1;
      if (ins < cost) cost = ins;
      const sub = p1[j - 1] + (ai === bj ? 0 : 1);
      if (sub < cost) cost = sub;
      if (i > 1 && j > 1 && ai === b.charCodeAt(j - 2) && aiPrev === bj) {
        const trans = p2[j - 2] + 1;
        if (trans < cost) cost = trans;
      }
      cur[j] = cost;
      if (cost < rowMin) rowMin = cost;
    }
    if (rowMin > max) return max + 1;
    const tmp = p2;
    p2 = p1;
    p1 = cur;
    cur = tmp;
  }
  return p1[blen];
};

const AMBIGUOUS = Symbol('AMBIGUOUS');
type LookupEntry = Medicine | typeof AMBIGUOUS;
type TypoEntry = { m: Medicine; letters: string };

export interface MedicineMatcher {
  match(input: string): Medicine | undefined;
}

const addUnique = (map: Map<string, LookupEntry>, key: string, medicine: Medicine) => {
  if (!key) return;
  const existing = map.get(key);
  if (existing === undefined) map.set(key, medicine);
  else if (existing !== medicine) map.set(key, AMBIGUOUS);
};

// Precomputed index over a catalog snapshot: O(1) exact/prefix lookups and lazy digit-bucketed fuzzy search.
export function createMedicineMatcher(catalog: Medicine[]): MedicineMatcher {
  const exactMap = new Map<string, LookupEntry>();
  const prefixMap = new Map<string, LookupEntry>();
  const activeForms: { m: Medicine; forms: string[] }[] = [];
  let typoBuckets: Map<string, TypoEntry[]> | undefined;

  for (const m of catalog) {
    if (!m.active) continue;
    const forms: string[] = [];
    const brand = m.normalizedName || normalizeMedicine(m.brandName);
    if (brand) {
      addUnique(exactMap, brand, m);
      const pm = PREFIX_FORM.exec(brand);
      if (pm) addUnique(prefixMap, pm[1], m);
      forms.push(brand);
    }
    for (const raw of m.aliases) {
      const f = normalizeMedicine(raw);
      if (!f) continue;
      addUnique(exactMap, f, m);
      const pm = PREFIX_FORM.exec(f);
      if (pm) addUnique(prefixMap, pm[1], m);
      forms.push(f);
    }
    if (m.genericName) {
      const generic = normalizeMedicine(m.genericName);
      if (generic) {
        addUnique(exactMap, generic, m);
        forms.push(generic);
        if (m.strength) {
          const genStrength = generic + normalizeMedicine(m.strength);
          addUnique(exactMap, genStrength, m);
          forms.push(genStrength);
        }
      }
    }
    activeForms.push({ m, forms });
  }

  const getTypoBuckets = () => {
    if (typoBuckets) return typoBuckets;
    typoBuckets = new Map();
    for (const { m, forms } of activeForms) {
      const seen = forms.length > 1 ? new Set<string>() : undefined;
      for (const f of forms) {
        if (seen) {
          if (seen.has(f)) continue;
          seen.add(f);
        }
        const d = f.replace(/\D/g, '');
        const l = f.replace(/\d/g, '');
        let bucket = typoBuckets.get(d);
        if (!bucket) {
          bucket = [];
          typoBuckets.set(d, bucket);
        }
        bucket.push({ m, letters: l });
      }
    }
    return typoBuckets;
  };

  return {
    match(input: string): Medicine | undefined {
      const n = normalizeMedicine(input.toLowerCase().replace(/\b(please|pls)\s*$/, '').replace(NOISE, ''));
      if (!n) return undefined;

      const exact = exactMap.get(n);
      if (exact !== undefined) return exact === AMBIGUOUS ? undefined : exact;

      // Strengthless input ("telma", "azithral"): only a brand/alias that differs by digits (the strength) counts.
      if (!/\d/.test(n)) {
        const prefixed = prefixMap.get(n);
        if (prefixed !== undefined) return prefixed === AMBIGUOUS ? undefined : prefixed;
      }

      // Typo tolerance: the strength digits must match exactly, so a typo can never change the dose.
      const max = n.length >= 9 ? 2 : n.length >= 5 ? 1 : 0;
      if (max === 0) return undefined;
      const nDigits = n.replace(/\D/g, '');
      const bucket = getTypoBuckets().get(nDigits);
      if (!bucket) return undefined;
      const nLetters = n.replace(/\d/g, '');

      let best = max + 1;
      let winner: Medicine | undefined;
      let ambiguous = false;
      for (const entry of bucket) {
        const dist = osaBounded(nLetters, entry.letters, best);
        if (dist < best) {
          best = dist;
          winner = entry.m;
          ambiguous = false;
        } else if (dist === best && winner !== entry.m) {
          ambiguous = true;
        }
      }
      if (best > max || ambiguous) return undefined;
      return winner;
    },
  };
}

const matcherCache = new WeakMap<Medicine[], MedicineMatcher>();

export function getMedicineMatcher(catalog: Medicine[]): MedicineMatcher {
  let matcher = matcherCache.get(catalog);
  if (!matcher) {
    matcher = createMedicineMatcher(catalog);
    matcherCache.set(catalog, matcher);
  }
  return matcher;
}

// Resolve free text a customer typed to a catalog medicine. Undefined when unknown or ambiguous: never guess a dose.
export function matchMedicine(input: string, catalog: Medicine[]): Medicine | undefined {
  return getMedicineMatcher(catalog).match(input);
}
