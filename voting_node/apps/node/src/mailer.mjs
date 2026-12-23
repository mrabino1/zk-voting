// NOT FOR PROFIT — civic public good, not a commercial product.
// Transactional email via AWS SES (SESv2) or any SMTP server (nodemailer).
// SES wins when both are configured. Tests use an in-memory capture mailer so
// OTP codes are never sent off-box.

import { createHash, randomBytes } from 'node:crypto';

import { brandName } from './branding.mjs';
import { HttpError } from './http.mjs';


export function otpEmailBodies({ code, product = brandName(), purpose } = {}) {
  const pinReset = purpose === 'pin-reset';
  const subject = pinReset ? `${brandName()} vote PIN reset code` : `${brandName()} sign-in code`;
  const lead = pinReset
    ? `Your ${product} vote PIN reset code is ${code}.`
    : `Your ${product} verification code is ${code}.`;
  const ignore = pinReset
    ? 'It expires in 10 minutes. If you did not ask to reset a vote PIN, ignore this message.'
    : 'It expires in 10 minutes. If you did not try to sign in, ignore this message.';
  const text = [
    lead,
    '',
    ignore,
    '',
    'NOT FOR PROFIT — civic public good. Not a commercial product.',
  ].join('\n');
  const html = `<!DOCTYPE html>
<html lang="en"><body style="font-family:ui-sans-serif,system-ui,sans-serif;line-height:1.5;color:#111">
<p class="nfp" style="font-weight:700;letter-spacing:0.04em">NOT FOR PROFIT</p>
<p>${pinReset ? `Your ${product} vote PIN reset code is:` : `Your ${product} verification code is:`}</p>
<p style="font-size:1.6rem;font-weight:700;letter-spacing:0.12em">${code}</p>
<p>${ignore}</p>
<p style="color:#444">Civic public good. Not a commercial product.</p>
</body></html>`;
  return { subject, text, html };
}

export function otpFromText(text) {
  const m = String(text || '').match(/\b(\d{6})\b/);
  return m ? m[1] : null;
}

/** Outbox row safe to list. Body text stays on the detail route. */
export function publicMailSummary(record) {
  if (!record) return null;
  return {
    id: record.id,
    templateId: record.templateId,
    role: record.role,
    to: record.to,
    subject: record.subject,
    status: record.status,
    createdAt: record.createdAt,
  };
}

function headerSafe(value) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim();
}

function foldBase64(value) {
  const s = String(value || '');
  const lines = [];
  for (let i = 0; i < s.length; i += 76) lines.push(s.slice(i, i + 76));
  return lines.join('\r\n');
}

function attachmentMeta(file) {
  const content = Buffer.isBuffer(file.content)
    ? file.content
    : Buffer.from(file.content || '', 'utf8');
  return {
    filename: headerSafe(file.filename || 'attachment'),
    contentType: headerSafe(file.contentType || 'application/octet-stream'),
    bytes: content.length,
    sha256: createHash('sha256').update(content).digest('hex'),
    content,
  };
}

/**
 * SES Simple content cannot carry attachments. The terms PDF is sent as a
 * raw MIME attachment on the same SES path as OTP mail.
 */
function safeReplyTo(value) {
  const cleaned = headerSafe(value);
  if (!cleaned || /\s/.test(cleaned)) return '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) return '';
  return cleaned;
}

export function buildRawMime({ from, to, subject, text, html, attachments = [], replyTo } = {}) {
  const mixed = `ZkVotingMixed_${randomBytes(12).toString('hex')}`;
  const alt = `ZkVotingAlt_${randomBytes(12).toString('hex')}`;
  const reply = safeReplyTo(replyTo);
  const lines = [
    `From: ${headerSafe(from)}`,
    `To: ${headerSafe(to)}`,
    `Subject: ${headerSafe(subject)}`,
    ...(reply ? [`Reply-To: ${reply}`] : []),
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${mixed}"`,
    '',
    `--${mixed}`,
    `Content-Type: multipart/alternative; boundary="${alt}"`,
    '',
    `--${alt}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    String(text || ''),
    `--${alt}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    String(html || ''),
    `--${alt}--`,
  ];
  for (const file of attachments) {
    const att = attachmentMeta(file);
    lines.push(
      `--${mixed}`,
      `Content-Type: ${att.contentType}; name="${att.filename}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${att.filename}"`,
      '',
      foldBase64(att.content.toString('base64')),
    );
  }
  lines.push(`--${mixed}--`, '');
  return Buffer.from(lines.join('\r\n'), 'utf8');
}

/** "ses", "smtp" or null: which delivery path this config can use. SES wins when both are set. */
export function mailTransport(config = {}) {
  if (config.sesFromAddress && config.awsRegion) return 'ses';
  if (config.smtpHost && config.smtpFrom) return 'smtp';
  return null;
}

/** nodemailer transport options for config.smtp* (port 465 = TLS from the start, else STARTTLS). */
export function smtpTransportOptions(config = {}) {
  const port = Number(config.smtpPort) || 587;
  const secure = config.smtpSecure === undefined || config.smtpSecure === null || config.smtpSecure === ''
    ? port === 465
    : Boolean(config.smtpSecure);
  return {
    host: config.smtpHost,
    port,
    secure,
    // Never send a password over a plain connection: STARTTLS is required unless the
    // connection is TLS from the start.
    requireTLS: !secure && !config.smtpAllowPlain,
    ...(config.smtpUser ? { auth: { user: config.smtpUser, pass: config.smtpPassword || '' } } : {}),
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  };
}

async function sendViaSmtp(config, { to, subject, text, html, attachments = [], replyTo }) {
  let nodemailer;
  try {
    nodemailer = (await import('nodemailer')).default;
  } catch (err) {
    throw new HttpError(503, `SMTP support (nodemailer) is not installed: ${err.message || err}`);
  }
  const transport = nodemailer.createTransport(smtpTransportOptions(config));
  const reply = safeReplyTo(replyTo);
  try {
    await transport.sendMail({
      from: config.smtpFrom,
      to,
      subject,
      text,
      html,
      ...(reply ? { replyTo: reply } : {}),
      attachments: attachments.map((f) => ({ filename: f.filename, contentType: f.contentType, content: f.content })),
    });
  } finally {
    transport.close?.();
  }
}

async function sendViaSesv2(config, { to, subject, text, html, attachments = [], replyTo }) {
  let SESv2Client;
  let SendEmailCommand;
  try {
    ({ SESv2Client, SendEmailCommand } = await import('@aws-sdk/client-sesv2'));
  } catch (err) {
    throw new HttpError(503, `AWS SES SDK is not installed: ${err.message || err}`);
  }
  const client = new SESv2Client({
    region: config.awsRegion,
    ...(config.sesEndpoint ? { endpoint: config.sesEndpoint } : {}),
    // Only for /setup's "send test email" before the keys are saved; otherwise the SDK
    // reads AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY from the environment.
    ...(config.sesCredentials ? { credentials: config.sesCredentials } : {}),
  });
  const input = {
    FromEmailAddress: config.sesFromAddress,
    Destination: { ToAddresses: [to] },
  };
  if (attachments.length) {
    input.Content = {
      Raw: {
        Data: buildRawMime({
          from: config.sesFromAddress,
          to,
          subject,
          text,
          html,
          attachments,
        }),
      },
    };
  } else {
    input.Content = {
      Simple: {
        Subject: { Data: subject, Charset: 'UTF-8' },
        Body: {
          Text: { Data: text, Charset: 'UTF-8' },
          Html: { Data: html, Charset: 'UTF-8' },
        },
      },
    };
  }
  const reply = safeReplyTo(replyTo);
  if (reply) input.ReplyToAddresses = [reply];
  if (config.sesConfigurationSet) {
    input.ConfigurationSetName = config.sesConfigurationSet;
  }
  await client.send(new SendEmailCommand(input));
}

/**
 * @param {Record<string, unknown>} config
 */
export function createMailer(config = {}) {
  const sent = [];
  let sendCount = 0;
  let failureCount = 0;
  const transport = mailTransport(config);
  const sesReady = transport === 'ses';
  const smtpReady = transport === 'smtp';
  const captureCodes = config.includeOtpInCapture !== false && (config.captureEmail || !transport);
  // Tests read what was sent, and so can whoever tries things out with ALLOW_CAPTURE_MAILER. A
  // site keeps nothing: mails hold addresses and codes, and would fill the memory in time.
  const capture = Boolean(config.captureEmail || config.allowCaptureMailer !== false);

  async function send(input = {}) {
    try {
      const record = await deliver(input);
      sendCount += 1;
      return record;
    } catch (err) {
      failureCount += 1;
      throw err;
    }
  }

  async function deliver({ to, subject, text, html, attachments = [], meta = {}, replyTo } = {}) {
    const files = Array.isArray(attachments) ? attachments.map(attachmentMeta) : [];
    const reply = safeReplyTo(replyTo);
    const record = {
      to,
      subject: headerSafe(subject),
      text,
      html,
      replyTo: reply || null,
      attachments: files.map((f) => ({
        filename: f.filename,
        contentType: f.contentType,
        bytes: f.bytes,
        sha256: f.sha256,
        content: f.content,
      })),
      meta: captureCodes ? { ...meta } : { ...meta, code: undefined },
      at: Date.now(),
    };
    if (!transport && !capture) {
      // Whoever sees this must not wait for a mail that nobody sends.
      throw new HttpError(503, 'this site does not send email yet; an administrator can set that up on /setup', { code: 'MAIL_NOT_CONFIGURED' });
    }
    // Vote receipts hold a holder token; outside the test capture mailer, do
    // not keep them in process memory after delivery.
    if (capture && (meta?.purpose !== 'vote-receipt' || config.captureEmail)) sent.push(record);

    if (sesReady && !config.sesDryRun) {
      await sendViaSesv2(config, {
        to,
        subject: record.subject,
        text,
        html,
        attachments: files,
        replyTo: reply || undefined,
      });
      return record;
    }

    if (smtpReady) {
      await sendViaSmtp(config, {
        to,
        subject: record.subject,
        text,
        html,
        attachments: files,
        replyTo: reply || undefined,
      });
      return record;
    }

    return record;
  }

  async function sendOtp({ to, code, purpose, factor }) {
    const bodies = otpEmailBodies({ code, product: config.product || brandName(), purpose });
    return send({
      to,
      ...bodies,
      meta: { purpose, factor, code },
    });
  }

  function lastOtp() {
    for (let i = sent.length - 1; i >= 0; i -= 1) {
      const code = sent[i]?.meta?.code || otpFromText(sent[i]?.text);
      if (code) return { code, message: sent[i] };
    }
    return null;
  }

  return {
    send,
    sendOtp,
    sent,
    lastOtp,
    lastTermsPdf() {
      for (let i = sent.length - 1; i >= 0; i -= 1) {
        if (sent[i]?.meta?.purpose === 'terms-pdf') return sent[i];
      }
      return null;
    },
    lastTermsUpdated() {
      for (let i = sent.length - 1; i >= 0; i -= 1) {
        if (sent[i]?.meta?.purpose === 'terms-updated') return sent[i];
      }
      return null;
    },
    lastVoteReceipt() {
      for (let i = sent.length - 1; i >= 0; i -= 1) {
        if (sent[i]?.meta?.purpose === 'vote-receipt') return sent[i];
      }
      return null;
    },
    lastOutcomeReport() {
      for (let i = sent.length - 1; i >= 0; i -= 1) {
        if (sent[i]?.meta?.purpose === 'outcome-report') return sent[i];
      }
      return null;
    },
    lastFeedback() {
      for (let i = sent.length - 1; i >= 0; i -= 1) {
        if (sent[i]?.meta?.purpose === 'feedback') return sent[i];
      }
      return null;
    },
    sesReady,
    smtpReady,
    vendor: transport || 'ses',
    get sendCount() {
      return sendCount;
    },
    get failureCount() {
      return failureCount;
    },
  };
}
