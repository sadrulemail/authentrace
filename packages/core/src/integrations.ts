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
export const WEBHOOK_EVENTS = [
  'scan.flagged',
  'report.created',
  'report.updated',
  'lot.recalled',
  'shipment.sent',
  'shipment.received',
  'shipment.cancelled',
] as const;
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
  'shipment.sent': { label: 'Shipment on its way', description: 'A partner shipped goods to you' },
  'shipment.received': { label: 'Shipment received', description: 'A partner received goods you shipped' },
  'shipment.cancelled': {
    label: 'Shipment cancelled',
    description: 'A partner cancelled a shipment that was on its way to you',
  },
};

/** What people can get by email. Each topic covers one or more platform events. */
export const EMAIL_TOPICS = ['recalls', 'shipments', 'reports', 'flagged_scans'] as const;
export type EmailTopic = (typeof EMAIL_TOPICS)[number];

export const EMAIL_TOPIC_LABELS: Record<EmailTopic, { label: string; description: string }> = {
  recalls: { label: 'Recalls', description: 'A lot you make, hold or handled was recalled' },
  shipments: {
    label: 'Incoming shipments',
    description: 'Goods were shipped to you, or the shipment was cancelled',
  },
  reports: { label: 'Consumer reports', description: 'A consumer reported a problem with a product' },
  flagged_scans: {
    label: 'Flagged scans',
    description: 'A scan was judged suspicious or counterfeit: at most one email an hour per product',
  },
};

/** The topic an event belongs to, for the events people can get by email. */
export const EMAIL_TOPIC_OF: Partial<Record<WebhookEvent, EmailTopic>> = {
  'lot.recalled': 'recalls',
  'shipment.sent': 'shipments',
  'shipment.cancelled': 'shipments',
  'report.created': 'reports',
  'scan.flagged': 'flagged_scans',
};

export const WEBHOOK_DELIVERY_STATUSES = ['pending', 'delivered', 'failed'] as const;
export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];
