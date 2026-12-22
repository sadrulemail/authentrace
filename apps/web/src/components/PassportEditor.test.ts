import type { ProductPassport } from '@authentrace/core';
import { describe, expect, it } from 'vitest';
import { draftProblems, draftToPassport, passportToDraft } from './PassportEditor';

const tee: ProductPassport = {
  materials: [
    { name: 'Organic cotton', share: 96, renewable: true, origin: 'IN', certification: 'OCS' },
    { name: 'Recycled polyester', share: 4, recycledShare: 100, certification: 'GRS' },
  ],
  substances: [{ name: 'Bis(2-ethylhexyl) phthalate', casNumber: '117-81-7', concentration: '< 0.1 %' }],
  packaging: [{ material: 'Paper band', weightGrams: 4, recyclable: true, recycledShare: 80 }],
  repair: { score: 8, warrantyMonths: 24, sparePartsYears: 5, guideUrl: 'https://example.com/repair' },
  recycling: { recyclableShare: 96, instructions: 'Textile collection bin.' },
};

describe('passport editor drafts', () => {
  it('round-trips a saved passport unchanged', () => {
    expect(draftToPassport(passportToDraft(tee))).toEqual(tee);
  });

  it('starts empty and saves nothing when nothing was filled in', () => {
    const draft = passportToDraft(null);
    expect(draft.materials).toEqual([]);
    expect(draftToPassport(draft)).toEqual({});
  });

  it('drops blank fields and rows instead of sending zeros', () => {
    const draft = passportToDraft(null);
    draft.materials.push(
      { name: ' Wool ', share: '100', recycledShare: '', renewable: false, origin: 'nz', certification: '' },
      { name: '  ', share: '5', recycledShare: '', renewable: true, origin: '', certification: '' },
    );
    draft.repair.warrantyMonths = '12';
    draft.recycling.instructions = '   ';
    expect(draftToPassport(draft)).toEqual({
      materials: [{ name: 'Wool', share: 100, origin: 'NZ' }],
      repair: { warrantyMonths: 12 },
    });
  });

  it('reports shares over 100 % and bad CAS numbers before saving', () => {
    const draft = passportToDraft(tee);
    draft.materials[0]!.share = '97';
    draft.substances[0]!.casNumber = '117-81-8';
    const problems = draftProblems(draft);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/101 %/);
    expect(problems[1]).toMatch(/117-81-8/);
  });
});
