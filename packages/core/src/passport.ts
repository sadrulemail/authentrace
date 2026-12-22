/**
 * The structured part of a Digital Product Passport: what a product is made of, what it contains
 * that people should know about, how it is packed, how to keep it working and what to do with it
 * at the end. The topics follow the EU Ecodesign for Sustainable Products Regulation (ESPR)
 * passport requirements: material composition and recycled content, substances of concern,
 * repairability and spare parts, and end-of-life handling.
 *
 * Sector-specific facts (strength of a medicine, allergens in food) stay in the product's
 * attributes; this covers what every physical product has.
 */

export interface PassportMaterial {
  /** e.g. "Organic cotton", "Recycled polyester", "PET". */
  name: string;
  /** Percent of the product's weight, 0-100. */
  share: number;
  /** Percent of this material that is recycled, 0-100. */
  recycledShare?: number;
  /** Grown or renewable (cotton, wood) rather than fossil or mined. */
  renewable?: boolean;
  /** ISO 3166-1 alpha-2 country the material comes from. */
  origin?: string;
  /** Certification of this material, e.g. "GOTS", "GRS". */
  certification?: string;
}

/** A substance of concern (for example on the EU REACH candidate list) the product contains. */
export interface PassportSubstance {
  name: string;
  /** Chemical Abstracts Service registry number, e.g. 117-81-7. */
  casNumber?: string;
  /** As declared, e.g. "< 0.1 % w/w". */
  concentration?: string;
  /** Where it is used in the product. */
  location?: string;
}

export interface PassportPackaging {
  /** e.g. "Cardboard box", "Aluminium blister". */
  material: string;
  weightGrams?: number;
  recyclable: boolean;
  /** Percent of recycled material in this packaging component, 0-100. */
  recycledShare?: number;
}

export interface PassportRepair {
  /** Repairability index 0-10, as in the French repairability index (higher is easier). */
  score?: number;
  /** Years the maker keeps spare parts available after the last unit is sold. */
  sparePartsYears?: number;
  /** Manufacturer warranty in months. */
  warrantyMonths?: number;
  guideUrl?: string;
  /** Where to get it repaired: service network, booking page. */
  serviceUrl?: string;
  instructions?: string;
}

export interface PassportRecycling {
  /** Percent of the product's weight that can be recycled, 0-100. */
  recyclableShare?: number;
  /** How to dispose of it: separate parts, which bin, where to drop it off. */
  instructions?: string;
  /** The maker's take-back or collection programme. */
  takeBackUrl?: string;
}

export interface ProductPassport {
  materials?: PassportMaterial[];
  substances?: PassportSubstance[];
  packaging?: PassportPackaging[];
  repair?: PassportRepair;
  recycling?: PassportRecycling;
}

export const PASSPORT_LIMITS = {
  materials: 30,
  substances: 30,
  packaging: 15,
  /** Longest free text (instructions). */
  text: 1000,
  /** Longest name or label. */
  name: 120,
} as const;

/** CAS registry number with a valid check digit: the last digit is a weighted sum of the others. */
export function isValidCasNumber(value: string): boolean {
  const match = /^(\d{2,7})-(\d{2})-(\d)$/.exec(value.trim());
  if (!match) return false;
  const digits = `${match[1]}${match[2]}`;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) sum += Number(digits[digits.length - 1 - i]) * (i + 1);
  return sum % 10 === Number(match[3]);
}

const round1 = (value: number) => Math.round(value * 10) / 10;

export interface PassportSummary {
  /** Sum of the material shares: 100 when the composition is complete. */
  materialsTotal: number;
  /** Recycled content of the whole product, percent by weight; null without materials. */
  recycledContent: number | null;
  /** Renewable content of the whole product, percent by weight; null without materials. */
  renewableContent: number | null;
  /** Share of the packaging that can be recycled: by weight when every part has one, else by count. */
  recyclablePackaging: number | null;
  substancesOfConcern: number;
  empty: boolean;
}

export function summarizePassport(passport: ProductPassport | null | undefined): PassportSummary {
  const materials = passport?.materials ?? [];
  const packaging = passport?.packaging ?? [];
  const total = materials.reduce((sum, material) => sum + material.share, 0);
  const weighted = (pick: (material: PassportMaterial) => number) =>
    total > 0
      ? round1(materials.reduce((sum, material) => sum + material.share * pick(material), 0) / total)
      : null;

  let recyclablePackaging: number | null = null;
  if (packaging.length > 0) {
    const weighed = packaging.every((part) => typeof part.weightGrams === 'number' && part.weightGrams > 0);
    if (weighed) {
      const all = packaging.reduce((sum, part) => sum + part.weightGrams!, 0);
      const recyclable = packaging
        .filter((part) => part.recyclable)
        .reduce((sum, part) => sum + part.weightGrams!, 0);
      recyclablePackaging = round1((recyclable / all) * 100);
    } else {
      recyclablePackaging = round1(
        (packaging.filter((part) => part.recyclable).length / packaging.length) * 100,
      );
    }
  }

  const filled = (section: object | undefined) =>
    Object.values(section ?? {}).some((value) => value !== undefined && value !== '');
  return {
    materialsTotal: round1(total),
    recycledContent: weighted((material) => material.recycledShare ?? 0),
    renewableContent: weighted((material) => (material.renewable ? 100 : 0)),
    recyclablePackaging,
    substancesOfConcern: passport?.substances?.length ?? 0,
    empty:
      materials.length === 0 &&
      packaging.length === 0 &&
      (passport?.substances?.length ?? 0) === 0 &&
      !filled(passport?.repair) &&
      !filled(passport?.recycling),
  };
}

/**
 * Problems a person must fix before a passport is published. Shapes and lengths are checked where
 * the passport comes in; these are the rules that span fields.
 */
export function passportProblems(passport: ProductPassport): string[] {
  const problems: string[] = [];
  const materials = passport.materials ?? [];
  const total = materials.reduce((sum, material) => sum + material.share, 0);
  // Rounded shares of a complete composition may add up to slightly more than 100.
  if (total > 100.5) {
    problems.push(`The material shares add up to ${round1(total)} %: they cannot exceed 100 %.`);
  }
  const names = materials.map((material) => material.name.trim().toLowerCase());
  const repeated = names.findIndex((name, index) => names.indexOf(name) !== index);
  if (repeated !== -1) {
    problems.push(`"${materials[repeated]!.name}" is listed more than once: merge its shares.`);
  }
  for (const substance of passport.substances ?? []) {
    if (substance.casNumber && !isValidCasNumber(substance.casNumber)) {
      problems.push(
        `"${substance.casNumber}" (${substance.name}) is not a valid CAS number: check the digits.`,
      );
    }
  }
  return problems;
}
