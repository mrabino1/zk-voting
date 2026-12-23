// NOT FOR PROFIT — civic public good, not a commercial product.
// What the mailer says when nothing is sent, and what it keeps of what is.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { errorHandler, HttpError } from '../src/http.mjs';
import { createMailer } from '../src/mailer.mjs';
import { sendGuardianInvite } from '../src/rollup/guardianInvites.mjs';

const mail = { to: 'ana@example.org', subject: 'Your code', text: '123456', html: '<p>123456</p>' };
/** As getConfig makes it outside of tests. */
const site = { captureEmail: false, includeOtpInCapture: false, allowCaptureMailer: false };

test('a site without a mail service says so, and nobody waits for a mail that does not come', async () => {
  const mailer = createMailer(site);
  await assert.rejects(mailer.send(mail), (err) => err.status === 503 && err.extra.code === 'MAIL_NOT_CONFIGURED');
  await assert.rejects(mailer.sendOtp({ to: mail.to, code: '123456', purpose: 'login', factor: 'email' }), /does not send email yet/);
  assert.deepEqual(mailer.sent, []);
  const invite = await sendGuardianInvite({
    mailer,
    config: { publicBaseUrl: 'https://vote.example.org' },
    election: { id: 'e1', title: 'Parks', rollup: {} },
    slot: { label: 'League', email: 'league@example.org' },
    token: 'secret-token',
  });
  assert.equal(invite.sent, false, 'the officer is told to pass the link on');
  assert.match(invite.path, /secret-token/);
});

test('a site keeps no copy of the mails it sends', async () => {
  const mailer = createMailer({ ...site, sesFromAddress: 'vote@example.org', awsRegion: 'eu-west-1', sesDryRun: true });
  await mailer.send(mail);
  assert.deepEqual(mailer.sent, []);
});

test('whoever tries things out can read what would have been sent', async () => {
  const mailer = createMailer({ ...site, allowCaptureMailer: true });
  await mailer.send(mail);
  assert.equal(mailer.sent[0].text, '123456');
});

test('browsers repeat a request during a handover, and not for a service that is missing', () => {
  const answer = (err) => {
    const headers = {};
    const res = { set: (k, v) => (headers[k] = v), status: () => res, json: (body) => (res.body = body) };
    errorHandler(err, { app: { locals: { quiet: true } } }, res);
    return headers['x-zk-voting-mode'];
  };
  assert.equal(answer(new HttpError(503, 'maintenance handover', { code: 'STANDBY', mode: 'standby' })), 'standby');
  assert.equal(answer(new HttpError(503, 'this site does not send email yet', { code: 'MAIL_NOT_CONFIGURED' })), undefined);
});
