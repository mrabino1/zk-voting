// NOT FOR PROFIT — civic public good, not a commercial product.
//
// /setup, "Email": how this site sends sign-in codes, receipts and notices.
//
//   ses    Amazon SES (the original path; src/mailer.mjs).
//   smtp   Any SMTP server: the organisation's own mail provider, Postmark, Mailgun, ...
//   none   No email. Sign-in codes cannot be sent; passkeys still work.
//
// Saved in INSTALL_DIR/mail.json (packages/chain-client/install.js), owner-readable only,
// like the node and operator keys next to it. At start-up the node fills the matching
// environment variables that are still empty, so a variable set in the hosting
// environment always wins and is shown here as fixed. Passwords and secret keys are
// never sent back to the browser: the page only learns whether one is saved.

import { createRequire } from 'node:module';

import { brandName } from './branding.mjs';
import { HttpError } from './http.mjs';
import { createMailer } from './mailer.mjs';
import { settingSource } from './platformEnv.mjs';

const install = createRequire(import.meta.url)('@zk-voting/chain-client/install');

export const MAIL_TRANSPORTS = Object.freeze(['ses', 'smtp', 'none']);

/** Variables that decide how mail is sent. If the operator typed any, setup leaves mail alone. */
export const MAIL_ENV = Object.freeze([
  'SES_FROM_ADDRESS',
  'AWS_SES_FROM',
  'AWS_REGION',
  'SES_REGION',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_SECURE',
  'SMTP_USER',
  'SMTP_PASSWORD',
  'SMTP_FROM',
]);

const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const HOST_RE = /^[a-zA-Z0-9]([a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$/;
const REGION_RE = /^[a-z]{2}(-[a-z]+)+-\d$/;

export function envLockedMailSettings(env = process.env) {
  return MAIL_ENV.filter((name) => settingSource(name, env) === 'environment');
}

function readSaved(dir) {
  return dir ? install.readJsonFile(dir, install.INSTALL_FILES.mail) : null;
}

/** What /setup shows. Never a password or a secret key. */
export function mailSetupStatus(deps, env = process.env) {
  const dir = deps.installDir || '';
  const saved = readSaved(dir);
  const config = deps.config || {};
  const live = config.sesFromAddress && config.awsRegion ? 'ses' : config.smtpHost && config.smtpFrom ? 'smtp' : null;
  return {
    available: Boolean(dir),
    lockedByEnvironment: envLockedMailSettings(env),
    restartsAutomatically: typeof deps.requestRestart === 'function',
    // What the running site uses now (environment or an earlier save, after restart).
    active: live,
    saved: saved
      ? {
          transport: MAIL_TRANSPORTS.includes(saved.transport) ? saved.transport : 'none',
          from: saved.from || '',
          ses: {
            region: saved.ses?.region || '',
            accessKeyId: saved.ses?.accessKeyId || '',
            secretSet: Boolean(saved.ses?.secretAccessKey),
          },
          smtp: {
            host: saved.smtp?.host || '',
            port: saved.smtp?.port || 587,
            secure: Boolean(saved.smtp?.secure),
            user: saved.smtp?.user || '',
            passwordSet: Boolean(saved.smtp?.password),
          },
          savedAt: saved.savedAt || null,
        }
      : null,
    superAdminEmail: config.superAdminEmail || '',
  };
}

function bad(message, code = 'SETUP_BAD_MAIL') {
  return new HttpError(400, message, { code });
}

/**
 * Turn the form into settings, keeping a saved password or secret key when the field
 * was left empty (the page never has it).
 */
export function parseMailSettings(body, saved = null) {
  const transport = String(body?.transport || '');
  if (!MAIL_TRANSPORTS.includes(transport)) throw bad('Choose Amazon SES, an SMTP server, or no email.');
  if (transport === 'none') return { transport };
  const from = String(body?.from || '').trim();
  if (!EMAIL_RE.test(from) || from.length > 254) {
    throw bad('Type the address mail is sent from, for example no-reply@vote.example.org.');
  }
  if (transport === 'ses') {
    const region = String(body?.ses?.region || '').trim();
    if (!REGION_RE.test(region)) throw bad('Type the AWS region your SES account is in, for example eu-west-1.');
    const accessKeyId = String(body?.ses?.accessKeyId || '').trim();
    let secretAccessKey = String(body?.ses?.secretAccessKey || '').trim();
    if (!secretAccessKey && saved?.transport === 'ses' && saved.ses?.accessKeyId === accessKeyId) {
      secretAccessKey = saved.ses.secretAccessKey || '';
    }
    if (accessKeyId && !/^[A-Z0-9]{16,128}$/.test(accessKeyId)) throw bad('That AWS access key id does not look right (letters and digits, like AKIA…).');
    if (Boolean(accessKeyId) !== Boolean(secretAccessKey)) {
      throw bad('Give both the AWS access key id and its secret, or neither (to use the server’s own AWS role).');
    }
    return { transport, from, ses: { region, ...(accessKeyId ? { accessKeyId, secretAccessKey } : {}) } };
  }
  const host = String(body?.smtp?.host || '').trim();
  if (!HOST_RE.test(host)) throw bad('Type the SMTP server name, for example smtp.example.org.');
  const port = Number(body?.smtp?.port || 587);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw bad('The SMTP port is a number, usually 587 or 465.');
  const secure = body?.smtp?.secure === undefined ? port === 465 : Boolean(body.smtp.secure);
  const user = String(body?.smtp?.user || '').trim();
  let password = String(body?.smtp?.password || '');
  if (!password && saved?.transport === 'smtp' && saved.smtp?.host === host && saved.smtp?.user === user) {
    password = saved.smtp.password || '';
  }
  if (user.length > 254 || password.length > 1024) throw bad('The SMTP user name or password is too long.');
  return { transport, from, smtp: { host, port, secure, ...(user ? { user, password } : {}) } };
}

/** Mailer config for these settings (for a test email before they are saved). */
export function mailerConfigFor(settings) {
  if (settings.transport === 'ses') {
    return {
      sesFromAddress: settings.from,
      awsRegion: settings.ses.region,
      ...(settings.ses.accessKeyId
        ? { sesCredentials: { accessKeyId: settings.ses.accessKeyId, secretAccessKey: settings.ses.secretAccessKey } }
        : {}),
    };
  }
  if (settings.transport === 'smtp') {
    return {
      smtpHost: settings.smtp.host,
      smtpPort: settings.smtp.port,
      smtpSecure: settings.smtp.secure,
      smtpUser: settings.smtp.user || '',
      smtpPassword: settings.smtp.password || '',
      smtpFrom: settings.from,
    };
  }
  return {};
}

function refuseIfUnsaveable(deps, env) {
  if (!deps.installDir) {
    throw new HttpError(409, 'This deployment has no shared settings volume, so setup cannot save email settings. Set SES_FROM_ADDRESS and AWS_REGION, or SMTP_HOST and SMTP_FROM, in the environment.', {
      code: 'SETUP_NO_INSTALL_DIR',
    });
  }
  const locked = envLockedMailSettings(env);
  if (locked.length) {
    throw new HttpError(409, `Email is set by environment variables (${locked.join(', ')}), so setup leaves it alone. Remove them there to choose here instead.`, {
      code: 'SETUP_MAIL_FIXED_BY_ENV',
      locked,
    });
  }
}

/** Save. Returns the saved settings without secrets. */
export function saveMailSetup(deps, body, { env = process.env } = {}) {
  refuseIfUnsaveable(deps, env);
  const settings = parseMailSettings(body, readSaved(deps.installDir));
  install.writeJsonFile(deps.installDir, install.INSTALL_FILES.mail, settings);
  return { transport: settings.transport, from: settings.from || '' };
}

/**
 * Send one test email with the settings on the form (saved secrets fill empty fields).
 * Errors come back in words the installer can act on; the server's reply text is kept
 * short and never includes the password.
 */
export async function sendSetupTestMail(deps, body, { createMailerImpl = createMailer } = {}) {
  const to = String(body?.to || '').trim();
  if (!EMAIL_RE.test(to)) throw bad('Type the address the test email should go to.', 'SETUP_BAD_TEST_ADDRESS');
  const settings = parseMailSettings(body, readSaved(deps.installDir || ''));
  if (settings.transport === 'none') throw bad('Choose Amazon SES or an SMTP server first.');
  const mailer = createMailerImpl({ ...mailerConfigFor(settings), captureEmail: false, includeOtpInCapture: false });
  const name = brandName();
  try {
    await mailer.send({
      to,
      subject: `${name}: test email from setup`,
      text: `This is a test email from the setup page of ${name}.\n\nIf you can read this, email delivery works.\n\nNOT FOR PROFIT — civic public good.\n`,
      html: `<p>This is a test email from the setup page of ${name}.</p><p>If you can read this, email delivery works.</p><p>NOT FOR PROFIT — civic public good.</p>`,
      meta: { purpose: 'setup-test' },
    });
  } catch (err) {
    const raw = String(err?.message || err || 'error');
    const pass = settings.smtp?.password || settings.ses?.secretAccessKey || '';
    const msg = (pass ? raw.split(pass).join('***') : raw).replace(/\s+/g, ' ').slice(0, 300);
    throw new HttpError(502, `The test email could not be sent: ${msg}`, { code: 'SETUP_MAIL_TEST_FAILED' });
  }
  return { ok: true, to, transport: settings.transport };
}
