import {describe,it,expect} from 'vitest'; import {normalizeMedicine,distanceKm} from '../../src/modules/core/domain.js';
describe('medicine finder primitives',()=>{it('normalizes separators',()=>expect(normalizeMedicine('TELMA-40')).toBe('telma40'));it('calculates distance',()=>expect(distanceKm(0,0,0,1)).toBeGreaterThan(100));});
