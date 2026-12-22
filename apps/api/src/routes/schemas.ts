import {
  EVENT_TYPES,
  ITEM_STATUSES,
  LOT_SERIAL_PATTERN,
  PASSPORT_LIMITS,
  PRODUCT_CATEGORIES,
  PRODUCT_LINK_TYPES,
  VERDICTS,
} from '@authentrace/core';
import { z } from 'zod';

export const idParams = z.object({ id: z.uuid() });

/** Upper-cased on the way in: it ends up in signed records, where `bd` and `BD` would differ. */
export const countryCode = z
  .string()
  .regex(/^[A-Za-z]{2}$/, 'an ISO 3166-1 alpha-2 country code, e.g. BD')
  .toUpperCase();

/** A name for people to read. Trimmed before its length is checked, so spaces alone do not pass. */
export const displayName = (max: number) => z.string().trim().min(2).max(max);

export const lotOrSerial = z
  .string()
  .regex(LOT_SERIAL_PATTERN, '1-20 letters, digits, ".", "_" or "-", starting with a letter or digit');

const attributeKey = z.string().min(1).max(60);

export const attributes = z
  .record(attributeKey, z.union([z.string().max(500), z.number(), z.boolean()]))
  .refine((value) => Object.keys(value).length <= 40, 'at most 40 attributes');

export const eventData = z
  .record(attributeKey, z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]))
  .refine((value) => Object.keys(value).length <= 30, 'at most 30 data fields');

export const location = z.object({
  name: z.string().trim().min(1).max(120),
  country: countryCode,
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

export const pagination = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/**
 * Paging for lists that answer with a plain array: the number of matches goes into the
 * X-Total-Count header. Without parameters they return the first 500, as they always have.
 */
export const arrayPage = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(500),
  offset: z.coerce.number().int().min(0).default(0),
});

/** An absolute http(s) URL: anything that ends up in a link or an image must not be `javascript:` or `data:`. */
export const webUrl = z.url({ protocol: /^https?$/, error: 'an http(s) URL' }).max(500);

/** A GS1 Digital Link resolver record for a product. */
export const productLink = z.object({
  type: z.enum(PRODUCT_LINK_TYPES),
  href: webUrl,
  title: z.string().trim().min(1).max(120),
  lang: z
    .string()
    .regex(/^[a-z]{2}$/, 'an ISO 639-1 language code, e.g. en')
    .optional(),
});

export const productLinks = z.array(productLink).max(30);

const percent = z.number().min(0).max(100);
const passportName = z.string().trim().min(1).max(PASSPORT_LIMITS.name);
const passportText = z.string().trim().min(1).max(PASSPORT_LIMITS.text);

/** The structured Digital Product Passport: materials, substances, packaging, repair, recycling. */
export const productPassport = z
  .object({
    materials: z
      .array(
        z.strictObject({
          name: passportName,
          share: percent,
          recycledShare: percent.optional(),
          renewable: z.boolean().optional(),
          origin: countryCode.optional(),
          certification: z.string().trim().min(1).max(60).optional(),
        }),
      )
      .max(PASSPORT_LIMITS.materials)
      .optional(),
    substances: z
      .array(
        z.strictObject({
          name: passportName,
          casNumber: z.string().trim().max(12).optional(),
          concentration: z.string().trim().min(1).max(60).optional(),
          location: z.string().trim().min(1).max(PASSPORT_LIMITS.name).optional(),
        }),
      )
      .max(PASSPORT_LIMITS.substances)
      .optional(),
    packaging: z
      .array(
        z.strictObject({
          material: passportName,
          weightGrams: z.number().positive().max(1_000_000).optional(),
          recyclable: z.boolean(),
          recycledShare: percent.optional(),
        }),
      )
      .max(PASSPORT_LIMITS.packaging)
      .optional(),
    repair: z
      .strictObject({
        score: z.number().min(0).max(10).optional(),
        sparePartsYears: z.number().int().min(0).max(50).optional(),
        warrantyMonths: z.number().int().min(0).max(600).optional(),
        guideUrl: webUrl.optional(),
        serviceUrl: webUrl.optional(),
        instructions: passportText.optional(),
      })
      .optional(),
    recycling: z
      .strictObject({
        recyclableShare: percent.optional(),
        instructions: passportText.optional(),
        takeBackUrl: webUrl.optional(),
      })
      .optional(),
  })
  .strict();

export const productCategory = z.enum(PRODUCT_CATEGORIES);
export const itemStatus = z.enum(ITEM_STATUSES);
export const eventType = z.enum(EVENT_TYPES);
export const verdict = z.enum(VERDICTS);

/** Adds the bearer-token requirement to a route's OpenAPI description. */
export const secured = { security: [{ bearerAuth: [] }] };
