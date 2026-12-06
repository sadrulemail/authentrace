import {
  EVENT_TYPES,
  ITEM_STATUSES,
  LOT_SERIAL_PATTERN,
  PRODUCT_CATEGORIES,
  PRODUCT_LINK_TYPES,
  VERDICTS,
} from '@authentrace/core';
import { z } from 'zod';

export const idParams = z.object({ id: z.uuid() });

export const countryCode = z.string().regex(/^[A-Za-z]{2}$/, 'an ISO 3166-1 alpha-2 country code, e.g. BD');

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
  name: z.string().min(1).max(120),
  country: countryCode,
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

export const pagination = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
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

export const productCategory = z.enum(PRODUCT_CATEGORIES);
export const itemStatus = z.enum(ITEM_STATUSES);
export const eventType = z.enum(EVENT_TYPES);
export const verdict = z.enum(VERDICTS);

/** Adds the bearer-token requirement to a route's OpenAPI description. */
export const secured = { security: [{ bearerAuth: [] }] };
