// NOT FOR PROFIT — civic public good, not a commercial product.
// What whoever runs this site should know at a glance: what is still to do before it is open to
// people, and whether everything runs. Shown at the end of /setup and as the first page of Site
// admin. It tells nothing about voters.

import { createRequire } from 'node:module';

import { insecurePublicUrl } from './platformEnv.mjs';
import { brandDefaults } from './branding.mjs';
import { isClaimedPerson } from './identity.mjs';
import { resolveSiteIdentity } from './siteIdentity.mjs';
import { votingSetupStatus } from './votingSetup.mjs';

const { readProvers } = createRequire(import.meta.url)('@zk-voting/chain-client/install');

/** One line: done, or what to do and where. `ok: null`: nothing to do, but good to know. */
const line = (id, ok, text, href = null) => ({ id, ok, text, href });

export function siteOverview(deps) {
  const { config, store, layoutService, mailer, rollup, alerts } = deps;
  const local = !config.voteFqdn;
  const mail = Boolean(mailer?.ready);
  const branding = layoutService?.effective().layout.branding || {};
  const identity = resolveSiteIdentity({ saved: store.data.siteIdentity });
  const admins = store.data.users.filter((u) => u && u.is_deleted !== true && u.role === 'platform_super_admin' && !u.suspendedAt && isClaimedPerson(u)).length;
  const voting = votingSetupStatus(deps);
  const network = voting.networks.find((n) => n.id === voting.network);

  const todo = [
    local
      ? line('address', false, 'This site can only be used on this computer. For others it needs an address of its own: run ./setup.sh again on the server.')
      : insecurePublicUrl(config.publicBaseUrl, config.voteFqdn)
        ? line('address', false, `${config.voteFqdn} is not served over https, so nobody can sign in with a passkey.`)
        : line('address', true, `People reach this site at https://${config.voteFqdn}.`),
    mail
      ? line('mail', true, 'This site can send email.', '/site-admin/email')
      : line('mail', false, 'This site cannot send email yet: no receipts, no notices, no sign-in codes.', '/site-admin/email'),
    branding.productName && branding.productName !== brandDefaults().name
      ? line('name', true, `It is called ${branding.productName}.`, '/site-admin/layout')
      : line('name', false, `It is still called ${brandDefaults().name}. Give it a name, a logo and colours.`, '/site-admin/layout'),
    identity.contactEmail
      ? line('contact', true, `Visitors can write to ${identity.contactEmail}.`, '/site-admin/identity')
      : line('contact', false, 'Nobody can see who runs this site. Name an address for questions.', '/site-admin/identity'),
    admins > 1
      ? line('admins', true, `${admins} people can administer this site.`, '/site-admin/roles')
      : line('admins', false, 'Only you can administer this site. If your passkey is lost, nobody can: make a second super admin, or register a second passkey under Profile.', '/site-admin/roles'),
  ];
  const terms = deps.termsVersions;
  if (terms) {
    const gaps = terms.own() ? 0 : terms.admin().blanks.length;
    todo.push(terms.own() ? line('terms', true, `Your own Terms of Use count: version ${terms.document().version}.`, '/site-admin/terms') : line('terms', false, `The Terms of Use are still the template that comes with the software${gaps ? `, with ${gaps} gaps` : ''}. Everybody who registers agrees to them.`, '/site-admin/terms'));
  }
  if (voting.next) todo.push(line('voting', false, `Your L2 on ${voting.networks.find((n) => n.id === voting.next.network)?.name || 'a public network'} is not started yet.`, '/site-admin/network'));
  else if (voting.mode === 'shared') todo.push(line('voting', true, `Civic votes are counted on ${network?.name || 'a public network'}${voting.practice ? ', for practice: the contract there takes this server\u2019s word for the count' : ''}.`, '/site-admin/network'));
  else if (voting.mode === 'local-test') todo.push(line('voting', null, 'Civic votes run on this server\u2019s practice chain. That is for trying them out, not for a vote that matters.', '/site-admin/network'));
  else if (voting.mode === 'environment') todo.push(line('voting', null, 'Civic votes: the settings are in the server\u2019s environment.', '/site-admin/network'));
  else todo.push(line('voting', null, 'Civic votes are off: this site holds polls only.', '/site-admin/network'));
  if (voting.mode === 'shared' && !voting.practice && deps.installDir) {
    const { here, machines } = readProvers(deps.installDir);
    const { memoryGb, proofsNeedGb } = voting.machine;
    if (!machines.length && !here) todo.push(line('proofs', false, 'Nobody makes the proofs that Ethereum wants, so no civic vote can be counted. Add a machine, or let this server do it.', '/site-admin/proofs'));
    else if (!machines.length && memoryGb < proofsNeedGb) todo.push(line('proofs', false, `This server has too little memory to make the proofs that Ethereum wants (${memoryGb} GB of about ${proofsNeedGb}). Add another machine for them.`, '/site-admin/proofs'));
  }

  const { version, found } = deps.updates?.view() || {};
  if (found?.changes) {
    todo.push(line('update', false, `There is a newer version of the software, with ${found.changes} change${found.changes === 1 ? '' : 's'}. On the server: ./update.sh \u2014 in Coolify: Redeploy. What is new is on GitHub.`, found.url));
  } else if (found?.changes === 0) todo.push(line('update', true, 'This is the newest version of the software.'));

  return {
    version: version || null,
    todo,
    civicVotes: Boolean(rollup?.enabled),
    alerts: typeof alerts?.visible === 'function' ? alerts.visible().filter((a) => !a.resolvedAt).length : 0,
  };
}
