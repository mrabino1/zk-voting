// NOT FOR PROFIT — civic public good, not a commercial product.
// Role-promotion mail is a Node operator notice. It is never a vote receipt
// and must never be written on chain.

import { brandName } from './branding.mjs';
import { mailWords, renderMail } from './mails/index.mjs';
import { ROLE_LABELS } from './roles.mjs';

export const PROMOTION_ROLES = Object.freeze([
  'platform_super_admin',
  'platform_admin',
  'election_staff',
  'clerk',
  'registrar',
  'disqualification_officer',
  'tally_operator',
]);

export function isPromotionRole(role) {
  return PROMOTION_ROLES.includes(String(role || ''));
}

export function templateIdForRole(role) {
  return `role_promoted.${role}`;
}

export function roleFromTemplateId(id) {
  const raw = String(id || '');
  const prefix = 'role_promoted.';
  if (!raw.startsWith(prefix)) return '';
  return raw.slice(prefix.length);
}

/** Where somebody with that office works. */
const PLACE = { platform_super_admin: '/admin', platform_admin: '/admin' };
const placeOf = (role) => PLACE[role] || '/back-office';

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function samplePromotionVars(role, extras = {}) {
  const baseUrl = String(extras.publicBaseUrl || 'http://localhost:3000').replace(/\/+$/, '');
  const sample = extras.sample === true;
  return {
    handle: extras.handle || (sample ? 'officer' : ''),
    role,
    roleLabel: ROLE_LABELS[role] || role,
    jurisdictionId: extras.jurisdictionId || (sample ? 'demo' : ''),
    jurisdictionName: extras.jurisdictionName || (sample ? 'Demo jurisdiction' : ''),
    electionId: extras.electionId || (sample ? 'preview' : ''),
    electionTitle: extras.electionTitle || (sample ? 'County general' : ''),
    grantedByHandle: extras.grantedByHandle || (sample ? 'admin' : ''),
    officeUrl: extras.officeUrl || `${baseUrl}${placeOf(role)}`,
    product: brandName(),
  };
}

export function describeTemplate(role) {
  if (!isPromotionRole(role)) return null;
  const label = ROLE_LABELS[role] || role;
  return { id: templateIdForRole(role), role, label, ctaPath: placeOf(role), subject: renderPromotionEmail(role).subject };
}

export function listPromotionTemplates() {
  return PROMOTION_ROLES.map((role) => describeTemplate(role)).filter(Boolean);
}

export function renderPromotionEmail(role, varsInput = {}) {
  if (!isPromotionRole(role)) return null;
  const vars = samplePromotionVars(role, varsInput);
  const { locale } = varsInput;
  const scope = [
    vars.jurisdictionName || vars.jurisdictionId ? `Jurisdiction: ${vars.jurisdictionName || vars.jurisdictionId}` : '',
    vars.electionTitle || vars.electionId ? `Election: ${vars.electionTitle || vars.electionId}` : '',
  ].filter(Boolean).join('\n');
  const place = vars.electionTitle || vars.jurisdictionName;
  return {
    templateId: templateIdForRole(role),
    role,
    label: vars.roleLabel,
    ...renderMail('role', {
      locale,
      vars: { name: vars.handle, role: vars.roleLabel, scope, duties: mailWords(locale, `mail.role.${role}`), url: vars.officeUrl, grantedBy: vars.grantedByHandle },
    }),
    notificationTitle: `You are now ${vars.roleLabel}`,
    notificationBody: `You were given this office${place ? ` for ${place}` : ''}. This is not a vote receipt.`,
    vars,
  };
}

export function renderPromotionTemplate(templateId, varsInput = {}) {
  const role = roleFromTemplateId(templateId) || (isPromotionRole(templateId) ? templateId : '');
  return renderPromotionEmail(role, varsInput);
}
