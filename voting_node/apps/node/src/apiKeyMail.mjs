// NOT FOR PROFIT — civic public good, not a commercial product.
// Transactional notice when a person mints an API key. The secret is never
// included. If the person did not create the key, they contact support.

import { brandName } from './branding.mjs';
import { randomUUID } from 'node:crypto';

import { apiKeyLevelLabel, formatApiKeyExpiry } from './apiKeys.mjs';
import { emailHint, userEmail } from './identity.mjs';
import { localeOf, renderMail } from './mails/index.mjs';
import { publicMailSummary } from './promotionMail.mjs';

export const API_KEY_CREATED_TEMPLATE_ID = 'api_key.created';

function singleLine(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim();
}

function baseUrl(config) {
  return String(config?.publicBaseUrl || '').trim().replace(/\/+$/, '');
}

function absoluteOrPath(config, path) {
  const base = baseUrl(config);
  return base ? `${base}${path}` : path;
}

export function apiKeyNoticeAddress(user) {
  if (!user) return '';
  const contact = String(user.contactEmail || '').trim();
  if (contact) return contact.toLowerCase();
  return userEmail(user) || '';
}

export function describeApiKeyTemplate() {
  return {
    id: API_KEY_CREATED_TEMPLATE_ID,
    label: 'API key created',
    headline: `An API key was created on your ${brandName()} account`,
    subject: `An API key was created on your ${brandName()} account`,
  };
}

/** Strip a personal API key if one was ever copied into a label or name. */
export function redactApiKeyMaterial(value) {
  return String(value ?? '').replace(/rk_[A-Za-z0-9_-]{8,}/g, '[redacted]');
}

/**
 * @param {object} input
 * @param {string} input.handle
 * @param {string} input.keyName
 * @param {string} input.level
 * @param {string} input.expiryLabel
 * @param {string} input.createdAt
 * @param {string} input.profileUrl
 * @param {string} input.supportUrl
 */
export function renderApiKeyCreatedEmail(input) {
  const handle = redactApiKeyMaterial(singleLine(input.handle) || 'there');
  const keyName = redactApiKeyMaterial(singleLine(input.keyName) || 'API key');
  const levelLabel = apiKeyLevelLabel(input.level);
  const expiryLabel = singleLine(input.expiryLabel) || 'never';
  const createdAt = singleLine(input.createdAt);
  const profileUrl = singleLine(input.profileUrl) || '/me';
  const supportUrl = singleLine(input.supportUrl) || '/feedback';
  const { subject, text, html } = renderMail('apiKey', {
    locale: input.locale,
    vars: { name: handle, profileUrl, supportUrl },
    blocks: { key: [['Name', keyName], ['Rights', levelLabel], ['Expires', expiryLabel], ['Made', createdAt]] },
  });

  return {
    templateId: API_KEY_CREATED_TEMPLATE_ID,
    subject,
    text: redactApiKeyMaterial(text),
    html: redactApiKeyMaterial(html),
    notificationTitle: 'API key created',
    notificationBody: redactApiKeyMaterial(
      `An API key named ${keyName} (${levelLabel}) was created on your account. If you did not create it, contact support as soon as possible.`,
    ),
  };
}

/**
 * Send the api_key.created template through the transactional mailer and
 * keep a copy on the Node outbox. Missing address skips the send. The key
 * itself is already stored; a mail failure does not roll the key back.
 */
export async function deliverApiKeyCreatedNotice(deps, { user, apiKey } = {}) {
  const { store, config, mailer } = deps;
  const to = apiKeyNoticeAddress(user);
  const rendered = renderApiKeyCreatedEmail({
    handle: user?.handle,
    keyName: apiKey?.name,
    level: apiKey?.level,
    expiryLabel: formatApiKeyExpiry(apiKey),
    createdAt: apiKey?.createdAt,
    profileUrl: absoluteOrPath(config, '/me'),
    supportUrl: absoluteOrPath(config, '/feedback'),
    locale: localeOf(user, config),
  });
  const record = {
    id: randomUUID(),
    role: null,
    templateId: rendered.templateId,
    status: 'queued',
    to: to || '',
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    createdAt: new Date().toISOString(),
  };

  await store.addNotification({
    userId: user?.id,
    type: 'api_key_created',
    title: rendered.notificationTitle,
    body: rendered.notificationBody,
  });

  if (!to) {
    record.status = 'skipped';
    record.skipReason = 'no_contact_email';
    await store.saveMail(record);
    return {
      skipped: true,
      reason: 'no_contact_email',
      mail: publicMailSummary(record),
    };
  }

  await store.saveMail(record);
  try {
    if (mailer?.send) {
      await mailer.send({
        to,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        meta: { purpose: 'api-key-created', templateId: rendered.templateId, keyId: apiKey?.id },
      });
    }
    record.status = 'sent';
  } catch (err) {
    record.status = 'failed';
    record.error = String(err?.message || err).slice(0, 300);
  }

  const webhook = String(config?.mailWebhookUrl || '').trim();
  if (webhook && record.status === 'sent') {
    try {
      const res = await fetch(webhook, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          nfp: true,
          templateId: record.templateId,
          to: record.to,
          subject: record.subject,
          text: record.text,
          html: record.html,
        }),
      });
      if (!res.ok) record.status = 'failed';
    } catch (err) {
      record.status = 'failed';
      record.error = String(err?.message || err).slice(0, 300);
    }
  }

  await store.saveMail(record);
  return {
    skipped: false,
    status: record.status,
    to,
    toHint: emailHint(to),
    mail: publicMailSummary(record),
  };
}
