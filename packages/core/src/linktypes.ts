/**
 * GS1 Digital Link resolver vocabulary: the link types (GS1 Web Vocabulary) that the platform
 * publishes for a product, a lot or a serialised unit. Names and labels follow the GS1 Web
 * Vocabulary; terms live under https://ref.gs1.org/voc/ and are written `gs1:<name>` for short.
 */

export const GS1_VOCABULARY = 'https://ref.gs1.org/voc/';

/** Older spellings of the vocabulary namespace that clients still send. */
const LEGACY_VOCABULARIES = ['https://gs1.org/voc/', 'http://gs1.org/voc/', 'http://ref.gs1.org/voc/'];

/** Link types a manufacturer can attach to a product (a URL each, optionally per language). */
export const PRODUCT_LINK_TYPES = [
  'pip',
  'instructions',
  'epil',
  'smpc',
  'safetyInfo',
  'sustainabilityInfo',
  'certificationInfo',
  'allergenInfo',
  'nutritionalInfo',
  'recipeInfo',
  'consumerHandlingStorageInfo',
  'relatedVideo',
  'faqs',
  'support',
  'registerProduct',
  'review',
  'whatsInTheBox',
  'quickStartGuide',
  'brandHomepagePatient',
  'brandHomepageClinical',
] as const;
export type ProductLinkType = (typeof PRODUCT_LINK_TYPES)[number];

/** Link types the platform itself publishes for every identifier. */
export const PLATFORM_LINK_TYPES = ['defaultLink', 'verificationService'] as const;
export type PlatformLinkType = (typeof PLATFORM_LINK_TYPES)[number];

export type LinkType = ProductLinkType | PlatformLinkType;

/** The GS1 Web Vocabulary label of each link type. */
export const LINK_TYPE_LABELS: Record<LinkType, string> = {
  defaultLink: 'Default link',
  verificationService: 'Verification service',
  pip: 'Product information page',
  instructions: 'Instructions',
  epil: 'Electronic patient information leaflet',
  smpc: 'Summary of product characteristics (SmPC)',
  safetyInfo: 'Safety information',
  sustainabilityInfo: 'Sustainability and recycling',
  certificationInfo: 'Certification information',
  allergenInfo: 'Allergen information',
  nutritionalInfo: 'Nutritional information',
  recipeInfo: 'Recipe website',
  consumerHandlingStorageInfo: 'Consumer handling and storage information',
  relatedVideo: 'Related video',
  faqs: 'Frequently asked questions',
  support: 'Support',
  registerProduct: 'Register purchase',
  review: 'Reviews',
  whatsInTheBox: "What's in the box?",
  quickStartGuide: 'Quick start guide',
  brandHomepagePatient: 'Information for patients about this brand',
  brandHomepageClinical: 'Information for professionals about this brand',
};

/** A link a manufacturer published for one of its products. */
export interface ProductLink {
  type: ProductLinkType;
  href: string;
  title: string;
  /** ISO 639-1 language of the target, when it is in one language only. */
  lang?: string | undefined;
}

/** Full IRI of a link type: `pip` → `https://ref.gs1.org/voc/pip`. */
export function linkTypeIri(type: LinkType): string {
  return `${GS1_VOCABULARY}${type}`;
}

/**
 * Reads the `linkType` a client asked for: `gs1:pip`, a full IRI in the current or a legacy
 * namespace, or a bare name. Returns the bare name, or null when it is not a GS1 link type the
 * platform knows. (`linkset` and `all`, which ask for every link, are handled by the caller.)
 */
export function parseLinkType(value: string): LinkType | null {
  const trimmed = value.trim();
  let name = trimmed;
  if (trimmed.startsWith('gs1:')) name = trimmed.slice(4);
  else {
    const namespace = [GS1_VOCABULARY, ...LEGACY_VOCABULARIES].find((prefix) => trimmed.startsWith(prefix));
    if (namespace) name = trimmed.slice(namespace.length);
  }
  return Object.hasOwn(LINK_TYPE_LABELS, name) ? (name as LinkType) : null;
}
