/**
 * System-to-system integration: organisation API keys with scopes, and the webhook events the
 * platform sends. Shared by the API (validation, enforcement) and the web app (forms, labels).
 */

/** What an API key may do. Keys never reach account, team or integration settings. */
export const API_KEY_SCOPES = [
  'read',
  'labels:read',
  'products:write',
  'lots:write',
  'events:write',
  'recalls:write',
  'reports:write',
] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export const API_KEY_SCOPE_LABELS: Record<ApiKeyScope, { label: string; description: string }> = {
  read: {
    label: 'Read',
    description: 'Products, lots, units, events, EPCIS, integrity, alerts, reports, dashboard figures',
  },
  'labels:read': {
    label: 'Print labels',
    description: 'Label sheets, including each unit’s scratch-off PIN',
  },
  'products:write': {
    label: 'Manage products',
    description: 'Register products, edit their passport and links',
  },
  'lots:write': { label: 'Create lots', description: 'Create production lots and their serialised units' },
  'events:write': {
    label: 'Record events',
    description: 'Ship, receive, store, inspect, sell and the other custody events',
  },
  'recalls:write': { label: 'Recall lots', description: 'Recall a lot (manufacturers and regulators)' },
  'reports:write': { label: 'Handle reports', description: 'Change the status of consumer reports' },
};

/** Scopes that only read; a key with nothing else is read-only. */
export const READ_ONLY_SCOPES: readonly ApiKeyScope[] = ['read', 'labels:read'];

/** Events an endpoint can subscribe to (Standard Webhooks style: dot-delimited). */
export const WEBHOOK_EVENTS = ['scan.flagged', 'report.created', 'report.updated', 'lot.recalled'] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** Sent only on request, to check an endpoint; it cannot be subscribed to. */
export const WEBHOOK_TEST_EVENT = 'webhook.test';

export const WEBHOOK_EVENT_LABELS: Record<WebhookEvent, { label: string; description: string }> = {
  'scan.flagged': {
    label: 'Flagged scan',
    description: 'A consumer scan was judged suspicious or counterfeit',
  },
  'report.created': { label: 'New consumer report', description: 'A consumer reported a problem' },
  'report.updated': {
    label: 'Report updated',
    description: 'A consumer report changed status or got a note',
  },
  'lot.recalled': { label: 'Lot recalled', description: 'A lot you make, hold or handled was recalled' },
};

export const WEBHOOK_DELIVERY_STATUSES = ['pending', 'delivered', 'failed'] as const;
export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];
