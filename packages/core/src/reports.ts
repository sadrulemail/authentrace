/**
 * Problems consumers report from the verification page, and how a brand owner works through them.
 * Shared by the API (validation) and the web app (forms, labels).
 */

export const REPORT_CATEGORIES = [
  'suspected_counterfeit',
  'damaged_packaging',
  'quality_defect',
  'adverse_reaction',
  'expired',
  'other',
] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

export const REPORT_STATUSES = ['new', 'investigating', 'resolved', 'dismissed'] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

/** Statuses that still need someone's attention. */
export const OPEN_REPORT_STATUSES: readonly ReportStatus[] = ['new', 'investigating'];

export const REPORT_DESCRIPTION_MIN = 10;
export const REPORT_DESCRIPTION_MAX = 2000;
