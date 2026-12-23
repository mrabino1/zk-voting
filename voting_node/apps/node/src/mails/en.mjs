// NOT FOR PROFIT — civic public good, not a commercial product.
// The words of the emails, in English. The other languages are next to this file, with the same
// keys; what is missing there is sent in English. A site rewords them in Site admin > Emails.
//
// A line that is only [label](address) becomes a button, one that is only {code} is shown large.
// A paragraph whose {placeholders} are all empty is left out.

export default {
  'mail.signInCode.subject': '{brand}: your sign-in code',
  'mail.signInCode.body': `Your code for {brand}:

{code}

It works for {minutes} minutes. If you did not try to sign in, ignore this message.`,

  'mail.pinReset.subject': '{brand}: code for a new vote PIN',
  'mail.pinReset.body': `Your code to set a new vote PIN:

{code}

It works for {minutes} minutes. If you did not ask for it, ignore this message.`,

  'mail.lostDevice.subject': '{brand}: code to replace a lost device',
  'mail.lostDevice.body': `Your code to replace a lost device for \u201c{election}\u201d:

{code}

It works for {minutes} minutes. An officer still has to approve the change.

If you did not ask for this, ignore this message and tell the election office.`,

  'mail.termsCopy.subject': '{brand}: the Terms of Use that you accepted',
  'mail.termsCopy.body': `The Terms of Use that you accepted are attached as a PDF: version {version}, of {date}. Keep this message if you want to be able to show later what you agreed to.

[Read them on the site]({url})

If you did not accept them, ignore this message.`,

  'mail.termsUpdated.subject': '{brand}: the Terms of Use have changed',
  'mail.termsUpdated.body': `The Terms of Use of {brand} have changed. The new text is attached as a PDF: version {version}, of {date}.

{changes}

[Read the new Terms]({url})

You get this message once for each change.`,

  'mail.receipt.subject': '{brand}: your vote receipt',
  'mail.receipt.body': `You asked for a copy of your vote receipt for \u201c{election}\u201d. It shows that you voted, not how.

{receipt}

Paste it on the page below to see that the ballot was accepted, or to get the receipt as a PDF.

[Check the receipt]({url})

Whoever has this receipt can do the same. Delete this message if you do not need it.`,

  'mail.outcome.subject': '{brand}: the result of \u201c{election}\u201d',
  'mail.outcome.body': `Voting in \u201c{election}\u201d has ended. The official result is attached as a PDF.

It started on {opened} and ended on {closed}. Ballots accepted: {ballots}.

[Check that the PDF is authentic]({url})

You get this because you asked for the result of this vote. Under My desk you can stop it.`,

  'mail.rollInvitation.subject': '{brand}: register for \u201c{election}\u201d',
  'mail.rollInvitation.body': `You are on the list of people who may vote in \u201c{election}\u201d.

Sign in with this email address and ask to be registered. Because you are on the list, nobody has to approve it.

[Register]({url})

Registration closes on {closes}.`,

  'mail.guardianInvitation.subject': '{brand}: will you be a guardian of \u201c{election}\u201d?',
  'mail.guardianInvitation.body': `You are invited to be a guardian of the vote \u201c{election}\u201d ({seat}).

Guardians hold the key that opens the total at the end. No guardian can open it alone, and nobody can see a single ballot. Each step takes you a few minutes in your browser.

[Accept the invitation]({url})

{deadlines}

The invitation works for {days} days. If you did not expect it, ignore this message.`,

  'mail.apiKey.subject': '{brand}: a new API key on your account',
  'mail.apiKey.body': `Hello {name},

an API key was made on your {brand} account. The key itself is not in this message, and it cannot be shown again.

{key}

[Look at your keys]({profileUrl})

If you did not make this key, somebody else can act as you. Sign in, revoke it, and contact support as soon as possible.

[Contact support]({supportUrl})`,

  'mail.role.subject': '{brand}: you are now {role}',
  'mail.role.body': `Hello {name},

you are now {role} on {brand}.

{scope}

{duties}

[Open your workplace]({url})

Granted by {grantedBy}.`,
  'mail.role.platform_super_admin': 'You run this site: its settings, its looks, and who may administer it. Treat it as a public trust.',
  'mail.role.platform_admin': 'You approve election staff, create jurisdictions, and grant offices such as clerk and registrar.',
  'mail.role.election_staff': 'You add outside registers to an election that may object to a voter, for example because of age or death. What they say is checked and never stored with a ballot or a receipt.',
  'mail.role.clerk': 'You create votes and polls for your jurisdiction, and close their lists of voters.',
  'mail.role.registrar': 'You approve who may vote, and put them on the list of voters.',
  'mail.role.disqualification_officer': 'You take people off the list of voters, always with a public reason. Nothing is deleted in silence.',
  'mail.role.tally_operator': 'You publish the counts when voting is over.',
};
