import { describe, expect, it } from 'vitest';
import { isValidCasNumber, passportProblems, summarizePassport } from '../src/index.js';

describe('CAS registry numbers', () => {
  it('accepts numbers with a correct check digit', () => {
    expect(isValidCasNumber('7439-92-1')).toBe(true); // lead
    expect(isValidCasNumber('117-81-7')).toBe(true); // DEHP
    expect(isValidCasNumber('7732-18-5')).toBe(true); // water
    expect(isValidCasNumber(' 50-00-0 ')).toBe(true); // formaldehyde
  });

  it('rejects wrong check digits and shapes', () => {
    expect(isValidCasNumber('7439-92-2')).toBe(false);
    expect(isValidCasNumber('7439921')).toBe(false);
    expect(isValidCasNumber('1-00-0')).toBe(false);
    expect(isValidCasNumber('lead')).toBe(false);
  });
});

describe('summarizePassport', () => {
  it('weighs recycled and renewable content by material share', () => {
    const summary = summarizePassport({
      materials: [
        { name: 'Organic cotton', share: 60, renewable: true },
        { name: 'Recycled polyester', share: 40, recycledShare: 75 },
      ],
      packaging: [
        { material: 'Paper tag', weightGrams: 4, recyclable: true },
        { material: 'Polybag', weightGrams: 12, recyclable: false },
      ],
      substances: [{ name: 'Antimony trioxide', casNumber: '1309-64-4' }],
    });
    expect(summary).toEqual({
      materialsTotal: 100,
      recycledContent: 30,
      renewableContent: 60,
      recyclablePackaging: 25,
      substancesOfConcern: 1,
      empty: false,
    });
  });

  it('counts packaging parts when not every part is weighed', () => {
    const summary = summarizePassport({
      packaging: [
        { material: 'Box', recyclable: true },
        { material: 'Insert', weightGrams: 3, recyclable: true },
        { material: 'Film', recyclable: false },
      ],
    });
    expect(summary.recyclablePackaging).toBe(66.7);
    expect(summary.recycledContent).toBeNull();
  });

  it('knows an empty passport', () => {
    expect(summarizePassport({}).empty).toBe(true);
    expect(summarizePassport(null).empty).toBe(true);
    expect(summarizePassport({ repair: {} }).empty).toBe(true);
    expect(summarizePassport({ repair: { warrantyMonths: 24 } }).empty).toBe(false);
  });
});

describe('passportProblems', () => {
  it('accepts a sound passport, with rounding slack', () => {
    expect(
      passportProblems({
        materials: [
          { name: 'Wool', share: 33.4 },
          { name: 'Cotton', share: 33.3 },
          { name: 'Silk', share: 33.4 },
        ],
        substances: [{ name: 'Lead', casNumber: '7439-92-1' }],
      }),
    ).toEqual([]);
  });

  it('reports shares over 100 %, repeated materials and bad CAS numbers', () => {
    const problems = passportProblems({
      materials: [
        { name: 'Cotton', share: 70 },
        { name: 'cotton ', share: 40 },
      ],
      substances: [{ name: 'Lead', casNumber: '7439-92-2' }],
    });
    expect(problems).toHaveLength(3);
    expect(problems[0]).toContain('110 %');
    expect(problems[1]).toContain('more than once');
    expect(problems[2]).toContain('7439-92-2');
  });
});
