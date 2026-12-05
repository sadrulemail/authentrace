import {
  EVENT_TYPES,
  ITEM_STATUSES,
  LOT_SERIAL_PATTERN,
  PRODUCT_CATEGORIES,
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

export const productCategory = z.enum(PRODUCT_CATEGORIES);
export const itemStatus = z.enum(ITEM_STATUSES);
export const eventType = z.enum(EVENT_TYPES);
export const verdict = z.enum(VERDICTS);

/** Adds the bearer-token requirement to a route's OpenAPI description. */
export const secured = { security: [{ bearerAuth: [] }] };
