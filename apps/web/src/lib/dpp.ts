import type { ProductCategory } from '@authentrace/core';

/**
 * Digital Product Passport templates: the structured attributes each sector is expected to
 * publish with a product. Pharmaceutical fields follow what regulators and pharmacists look
 * up; garment fields follow the EU Ecodesign (ESPR) textile passport topics: composition,
 * origin, certification, environmental footprint, care, repair and end of life; food fields
 * follow labelling basics (ingredients, allergens, storage).
 *
 * storageMinC / storageMaxC also drive the cold-chain check: a recorded temperature outside
 * the range turns a verification into a warning.
 */

/** `country` holds an ISO 3166-1 alpha-2 code and is shown as the country's name. */
export type DppFieldType = 'text' | 'longtext' | 'number' | 'boolean' | 'url' | 'country';

export interface DppField {
  key: string;
  type: DppFieldType;
  label: { en: string; bn: string };
  unit?: string;
  placeholder?: string;
  /** Shown as a group heading on the public passport. */
  group: 'identity' | 'composition' | 'sustainability' | 'handling';
}

/** A number attribute that was saved as text still counts, exactly as in the API's cold-chain check. */
function numeric(value: unknown): number | null {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : null;
}

/** The storage temperatures the cold-chain check uses. */
export function storageRange(attributes: Record<string, unknown> | undefined) {
  return { min: numeric(attributes?.storageMinC), max: numeric(attributes?.storageMaxC) };
}

const storage: DppField[] = [
  {
    key: 'storage',
    type: 'text',
    group: 'handling',
    label: { en: 'Storage', bn: 'সংরক্ষণ' },
    placeholder: 'Store below 25 °C',
  },
  {
    key: 'storageMinC',
    type: 'number',
    group: 'handling',
    unit: '°C',
    label: { en: 'Minimum storage temperature', bn: 'সর্বনিম্ন সংরক্ষণ তাপমাত্রা' },
  },
  {
    key: 'storageMaxC',
    type: 'number',
    group: 'handling',
    unit: '°C',
    label: { en: 'Maximum storage temperature', bn: 'সর্বোচ্চ সংরক্ষণ তাপমাত্রা' },
  },
];

export const DPP_TEMPLATES: Record<ProductCategory, DppField[]> = {
  pharmaceutical: [
    {
      key: 'genericName',
      type: 'text',
      group: 'identity',
      label: { en: 'Generic name (INN)', bn: 'জেনেরিক নাম' },
      placeholder: 'Paracetamol',
    },
    {
      key: 'strength',
      type: 'text',
      group: 'identity',
      label: { en: 'Strength', bn: 'শক্তিমাত্রা' },
      placeholder: '500 mg',
    },
    {
      key: 'dosageForm',
      type: 'text',
      group: 'identity',
      label: { en: 'Dosage form', bn: 'ডোজের ধরন' },
      placeholder: 'Film-coated tablet',
    },
    {
      key: 'packSize',
      type: 'text',
      group: 'identity',
      label: { en: 'Pack size', bn: 'প্যাকের আকার' },
      placeholder: '10 × 10',
    },
    {
      key: 'registrationNo',
      type: 'text',
      group: 'identity',
      label: { en: 'Marketing authorisation no.', bn: 'নিবন্ধন নম্বর' },
    },
    {
      key: 'prescriptionOnly',
      type: 'boolean',
      group: 'identity',
      label: { en: 'Prescription only', bn: 'শুধু প্রেসক্রিপশনে বিক্রয়যোগ্য' },
    },
    {
      key: 'leafletUrl',
      type: 'url',
      group: 'handling',
      label: { en: 'Patient information leaflet', bn: 'রোগীর তথ্যপত্র' },
      placeholder: 'https://',
    },
    ...storage,
  ],
  garment: [
    {
      key: 'fibreComposition',
      type: 'text',
      group: 'composition',
      label: { en: 'Fibre composition', bn: 'তন্তুর গঠন' },
      placeholder: '100% organic cotton',
    },
    {
      key: 'fabricWeightGsm',
      type: 'number',
      group: 'composition',
      unit: 'gsm',
      label: { en: 'Fabric weight', bn: 'কাপড়ের ওজন' },
    },
    {
      key: 'countryOfManufacture',
      type: 'country',
      group: 'identity',
      label: { en: 'Country of manufacture', bn: 'উৎপাদনের দেশ' },
      placeholder: 'BD',
    },
    { key: 'factory', type: 'text', group: 'identity', label: { en: 'Factory', bn: 'কারখানা' } },
    { key: 'certification', type: 'text', group: 'identity', label: { en: 'Certifications', bn: 'সনদ' } },
    {
      key: 'recycledContentPct',
      type: 'number',
      group: 'sustainability',
      unit: '%',
      label: { en: 'Recycled content', bn: 'পুনর্ব্যবহৃত উপাদান' },
    },
    {
      key: 'carbonFootprintKgCO2e',
      type: 'number',
      group: 'sustainability',
      unit: 'kg CO₂e',
      label: { en: 'Carbon footprint', bn: 'কার্বন ফুটপ্রিন্ট' },
    },
    {
      key: 'waterUseLitres',
      type: 'number',
      group: 'sustainability',
      unit: 'L',
      label: { en: 'Water use', bn: 'পানির ব্যবহার' },
    },
    {
      key: 'careInstructions',
      type: 'text',
      group: 'handling',
      label: { en: 'Care instructions', bn: 'যত্নের নির্দেশনা' },
    },
    { key: 'repairability', type: 'text', group: 'sustainability', label: { en: 'Repair', bn: 'মেরামত' } },
    {
      key: 'endOfLife',
      type: 'text',
      group: 'sustainability',
      label: { en: 'End of life', bn: 'ব্যবহার শেষে' },
    },
  ],
  food: [
    {
      key: 'ingredients',
      type: 'longtext',
      group: 'composition',
      label: { en: 'Ingredients', bn: 'উপকরণ' },
    },
    { key: 'allergens', type: 'text', group: 'composition', label: { en: 'Allergens', bn: 'অ্যালার্জেন' } },
    {
      key: 'netWeight',
      type: 'text',
      group: 'identity',
      label: { en: 'Net weight', bn: 'নিট ওজন' },
      placeholder: '500 g',
    },
    { key: 'origin', type: 'text', group: 'identity', label: { en: 'Origin', bn: 'উৎস' } },
    {
      key: 'halal',
      type: 'boolean',
      group: 'identity',
      label: { en: 'Halal certified', bn: 'হালাল সনদপ্রাপ্ত' },
    },
    {
      key: 'energyKcalPer100g',
      type: 'number',
      group: 'composition',
      unit: 'kcal / 100 g',
      label: { en: 'Energy', bn: 'শক্তি' },
    },
    ...storage,
  ],
  other: [],
};

export const DPP_GROUPS: Record<DppField['group'], { en: string; bn: string }> = {
  identity: { en: 'Identity', bn: 'পরিচিতি' },
  composition: { en: 'Composition', bn: 'গঠন' },
  sustainability: { en: 'Sustainability', bn: 'টেকসইতা' },
  handling: { en: 'Storage and use', bn: 'সংরক্ষণ ও ব্যবহার' },
};

export function dppField(category: ProductCategory, key: string): DppField | undefined {
  return DPP_TEMPLATES[category].find((field) => field.key === key);
}

/** Converts form strings to typed attribute values, dropping empty fields. */
export function toAttributes(
  category: ProductCategory,
  values: Record<string, string | boolean>,
): Record<string, string | number | boolean> {
  const attributes: Record<string, string | number | boolean> = {};
  for (const [key, raw] of Object.entries(values)) {
    const field = dppField(category, key);
    if (typeof raw === 'boolean') {
      if (raw) attributes[key] = true;
      continue;
    }
    const value = raw.trim();
    if (!value) continue;
    attributes[key] = field?.type === 'number' && Number.isFinite(Number(value)) ? Number(value) : value;
  }
  return attributes;
}
