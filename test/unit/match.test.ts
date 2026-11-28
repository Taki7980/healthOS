import {describe,it,expect} from 'vitest';
import {normalizeMedicine,type Medicine} from '../../src/modules/core/domain.js';
import {seedData} from '../../src/modules/core/seed.js';
import {matchMedicine} from '../../src/modules/search/match.js';

const {medicines} = seedData();
const med = (id: string, brandName: string, aliases: string[] = []): Medicine => ({id, brandName, normalizedName: normalizeMedicine(brandName), aliases, active: true, requiresPrescription: false});

describe('matchMedicine', () => {
  it('matches exact brand names, ignoring case and punctuation', () => {
    expect(matchMedicine('Telma 40', medicines)?.id).toBe('m1');
    expect(matchMedicine('TELMA-40', medicines)?.id).toBe('m1');
  });

  it('matches aliases', () => {
    expect(matchMedicine('dolo 650', medicines)?.id).toBe('m4');
    expect(matchMedicine('crocin syrup', medicines)?.id).toBe('m4');
    expect(matchMedicine('Glycomet 500', medicines)?.id).toBe('m3');
  });

  it('matches the generic name', () => {
    expect(matchMedicine('paracetamol', medicines)?.id).toBe('m4');
    expect(matchMedicine('Telmisartan', medicines)?.id).toBe('m1');
  });

  it('strips noise words and a trailing please/pls before matching', () => {
    expect(matchMedicine('Telma-40 tab', medicines)?.id).toBe('m1');
    expect(matchMedicine('azithral500 tablets', medicines)?.id).toBe('m5');
    expect(matchMedicine('Telma 40 mg please', medicines)?.id).toBe('m1');
    expect(matchMedicine('metformin 500 pls', medicines)?.id).toBe('m3');
    expect(matchMedicine('telma 40mg', medicines)?.id).toBe('m1');
  });

  it('resolves strengthless input to the unique brand or alias with a strength', () => {
    expect(matchMedicine('telma', medicines)?.id).toBe('m1');
    expect(matchMedicine('azithral', medicines)?.id).toBe('m5');
    expect(matchMedicine('dolo', medicines)?.id).toBe('m4');
  });

  it('returns undefined for strengthless input matching several strengths', () => {
    const catalog = [med('a', 'Telma 40'), med('b', 'Telma 80')];
    expect(matchMedicine('telma', catalog)).toBeUndefined();
  });

  it('tolerates a single-letter typo in longer names', () => {
    expect(matchMedicine('metfromin 500', medicines)?.id).toBe('m3');
    expect(matchMedicine('azithrol 500', medicines)?.id).toBe('m5');
    expect(matchMedicine('ecsoprin 75', medicines)?.id).toBe('m2');
  });

  it('never changes a strength through a typo', () => {
    expect(matchMedicine('telma 80', medicines)).toBeUndefined();
    expect(matchMedicine('metformin 850', medicines)).toBeUndefined();
  });

  it('returns undefined for a short input even with a typo', () => {
    expect(matchMedicine('tlma', medicines)).toBeUndefined();
    expect(matchMedicine('dlo', medicines)).toBeUndefined();
  });

  it('returns undefined when a typo is equally close to two medicines', () => {
    const catalog = [med('a', 'Dolo 650'), med('b', 'Dole 650')];
    expect(matchMedicine('dolx 650', catalog)).toBeUndefined();
  });

  it('never matches inactive medicines', () => {
    const catalog = medicines.map(m => (m.id === 'm1' ? {...m, active: false} : m));
    expect(matchMedicine('Telma 40', catalog)).toBeUndefined();
    expect(matchMedicine('telma', catalog)).toBeUndefined();
  });

  it('returns undefined for empty, whitespace or noise-only input', () => {
    expect(matchMedicine('', medicines)).toBeUndefined();
    expect(matchMedicine('   ', medicines)).toBeUndefined();
    expect(matchMedicine('tablet', medicines)).toBeUndefined();
  });

  it('returns undefined for an unknown medicine', () => {
    expect(matchMedicine('zzzqqq 999', medicines)).toBeUndefined();
  });
});
