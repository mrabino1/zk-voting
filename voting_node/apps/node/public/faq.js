/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * Questions and answers for voters. Short, in words that need no explanation, and true: what is not
 * finished or not possible is said. A site can reword each (Site admin > Texts) or write a FAQ page
 * of its own.
 */

import { t } from "./i18n.js";

/** Asked for anew each time: the language can change while the page is open. */
const entry = (id, topic, question, ...answers) => ({
  id,
  topic,
  get q() {
    return question();
  },
  get a() {
    return answers.map((answer) => answer());
  },
});

export const FAQ_ENTRIES = [
  entry(
    "what-is-zk",
    "zk-voting",
    () => t("faq.care.whatIsZkQuestion", "What is special about voting here?"),
    () => t("faq.care.whatIsZkAnswer1", "Nobody can find out how you voted, and still everybody can check that the result is right. Your device closes your ballot before it leaves it, and adds a mathematical proof that it is a valid one. Such a proof is called zero-knowledge: it shows that something is true, and nothing else."),
    () => t("faq.care.whatIsZkAnswer2", "In a civic vote the ballots are added up while they are closed. When the vote has ended, several guardians together open only the total, and Ethereum checks it. Nobody ever opens a single ballot."),
  ),
  entry(
    "privacy-vs-transparency",
    "privacy-transparency",
    () => t("faq.care.privacyVsTransparencyQuestion", "How can my vote be secret when everybody can check the result?"),
    () => t("faq.care.privacyVsTransparencyAnswer1", "Public are: the roll as a list of numbers without names, how many have voted, the closed ballots, the rules, and the result with its proofs. Not public are: who is behind a number, and what a ballot says."),
    () => t("faq.care.privacyVsTransparencyAnswer2", "Your ballot goes without your name and without your account."),
  ),
  entry(
    "who-sees-my-vote",
    "security-limits",
    () => t("faq.care.whoSeesQuestion", "Can the people who run this site see how I vote?"),
    () => t("faq.care.whoSeesAnswer1", "In a civic vote they cannot. The key is shared among guardians, whom you can see on the page of the vote. As many of them as that page says would have to break their word together, and even then the ballots carry no names."),
    () => t("faq.care.whoSeesAnswer2", "In a poll the site itself holds the key. Whoever runs it could open a ballot, but it does not say whose it is. The page of each vote says which kind it is."),
  ),
  entry(
    "guardians",
    "guardians",
    () => t("faq.guardiansQuestion", "What are guardians?"),
    () => t("faq.guardiansAnswer1", "People or organisations that keep the key of a civic vote together. Before the vote they read the questions and the times and sign them; after that nobody can change them any more. When the vote has ended, they open the total."),
    () => t("faq.guardiansAnswer2", "Good guardians do not depend on each other or on the election office: a court, a newspaper, the parties, a university."),
  ),
  entry(
    "how-to-register",
    "how-to-register",
    () => t("faq.howToRegisterQuestion", "How do I register?"),
    () => t("faq.howToRegisterAnswer1", "Make an account with a passkey under Register, choose the vote, and ask for your place on the roll. The election office checks who you are and admits you, and you get a message."),
    () => t("faq.howToRegisterAnswer2", "You register for each vote on its own, before registration closes. For a civic vote your device makes a new number each time, so nobody can tell from two rolls that you are on both."),
  ),
  entry(
    "passkey",
    "passkey-wallet",
    () => t("faq.passkeyQuestion", "What is a passkey?"),
    () => t("faq.passkeyAnswer1", "Your phone or computer keeps a key for this site, and uses it when you show your fingerprint, your face or the lock of the device. There is no password that somebody could guess or steal."),
    () => t("faq.passkeyAnswer2", "For civic votes your passkey also makes the secret of your ballot. So vote with the device that you registered with, or with one that has the same passkeys."),
  ),
  entry(
    "lost-device",
    "lost-device",
    () => t("faq.lostDeviceQuestion", "I have lost my phone. Can I still vote?"),
    () => t("faq.lostDeviceAnswer1", "If your passkey is also on another device of yours, use that one. If not, sign in another way, and ask under Register for a new place on the roll. The election office then takes the old one off."),
    () => t("faq.lostDeviceAnswer2", "That works only until registration closes. So add a passkey on a second device in good time."),
  ),
  entry(
    "one-vote",
    "one-vote",
    () => t("faq.care.oneVoteQuestion", "Can I vote twice, or change my vote?"),
    () => t("faq.care.oneVoteAnswer1", "No. Everybody on the roll can hand in one ballot in a vote. A second one is refused, without anybody learning whose it was."),
    () => t("faq.care.oneVoteAnswer2", "Some sites let people change their ballot in a poll until it ends. The page of the poll says so."),
  ),
  entry(
    "disqualification",
    "disqualification",
    () => t("faq.disqualificationQuestion", "Why can somebody be refused?"),
    () => t("faq.disqualificationAnswer1", "The election office checks who may vote. Somebody can be too young, live somewhere else, or be on the roll already. The office has to give one of the public reasons, and how many were refused for each reason is public, so that nobody can quietly shut out many people."),
    () => t("faq.disqualificationAnswer2", "If you think that a refusal is wrong, write to the election office. It can be taken back before voting starts."),
  ),
  entry(
    "documents",
    "civic-id",
    () => t("faq.documentsQuestion", "Why does the election office ask for a document?"),
    () => t("faq.documentsAnswer1", "Because only people can check who you are, and that you are here only once. The site keeps a fingerprint of the document’s number, never the number itself and never a picture."),
  ),
  entry(
    "vote-pin",
    "vote-pin",
    () => t("faq.votePinQuestion", "What is the vote PIN?"),
    () => t("faq.votePinAnswer1", "Some polls ask for a PIN of 4 to 8 digits when you hand in your ballot, so that nobody can vote for you on your open computer. The digits change places each time, so that nobody who looks on can copy where you tap. If you forget the PIN, you get a code by email and set a new one."),
    () => t("faq.votePinAnswer2", "In a civic vote your passkey does this, and you need no PIN."),
  ),
  entry(
    "email-codes",
    "email-mfa",
    () => t("faq.emailCodesQuestion", "Why do I get a code by email when I sign in?"),
    () => t("faq.emailCodesAnswer1", "So that somebody who has got hold of your device still cannot get in. A site that cannot send email asks for no codes."),
  ),
  entry(
    "receipts",
    "receipts",
    () => t("faq.care.receiptsQuestion", "Does my receipt show how I voted?"),
    () => t("faq.care.receiptsAnswer1", "No. It shows that your ballot counts, and nobody can read from it what you chose. So it is of no use to somebody who wants to buy or force your vote."),
    () => t("faq.care.receiptsAnswer2", "It does not help against somebody who stands beside you while you vote. Vote where nobody looks on."),
  ),
  entry(
    "receipt-check",
    "receipt-check",
    () => t("faq.receiptCheckQuestion", "How do I check that my ballot counts?"),
    () => t("faq.receiptCheckAnswer1", "Keep the receipt that you get after voting, and paste it at /receipt. For a civic vote your own browser then looks for the ballot on Ethereum, without asking this site."),
  ),
  entry(
    "hourly-disclosure",
    "hourly-disclosure",
    () => t("faq.care.hourlyQuestion", "Why does a poll show new numbers only once an hour?"),
    () => t("faq.care.hourlyAnswer1", "So that nobody who sees you vote can tell from the numbers which ballot is yours. Ballots become public when the hour is over and enough have come in. The election office sees no more than you do."),
    () => t("faq.care.hourlyAnswer2", "A civic vote does not show how it stands before it has ended."),
  ),
  entry(
    "results",
    "results",
    () => t("faq.resultsQuestion", "Where do I see the result?"),
    () => t("faq.resultsAnswer1", "On the page of the vote, as soon as it is counted. Under My desk you can ask for the official result by email."),
    () => t("faq.resultsAnswer2", "When fewer people have voted in a civic vote than its rules ask for, there is no result: a total of so few ballots could show how somebody voted."),
  ),
  entry(
    "check-a-result",
    "outcomes",
    () => t("faq.checkResultQuestion", "How can I check a result myself?"),
    () => t("faq.checkResultAnswer1", "The page /outcomes shows for every vote what a check of its public files says. You can load the same files and check them on your own computer, without trusting this site."),
  ),
  entry(
    "official-pdf",
    "outcome-reports",
    () => t("faq.officialPdfQuestion", "What is the official result as a PDF?"),
    () => t("faq.officialPdfAnswer1", "When a vote is counted, the site makes a PDF with the numbers, the times and a seal. At /outcomes/verify you can see whether a copy is genuine."),
  ),
  entry(
    "ranked-choice",
    "ranked-choice",
    () => t("faq.rankedChoiceQuestion", "Can I put the choices in order?"),
    () => t("faq.rankedChoiceAnswer1", "In a poll, when the election office has set it up that way. Then, as long as nobody has more than half of the votes, the last one is taken out, and those votes go to each voter’s next choice."),
    () => t("faq.rankedChoiceAnswer2", "In a civic vote you choose one answer to each question."),
  ),
  entry(
    "who-runs-a-vote",
    "admins",
    () => t("faq.whoRunsVoteQuestion", "What can the election office do?"),
    () => t("faq.whoRunsVoteAnswer1", "It makes the vote, decides who is on the roll, and can call the vote off. It cannot see a ballot or change one, and when registration has closed it cannot add anybody. How many people are on the roll is public."),
  ),
  entry(
    "observers",
    "observers",
    () => t("faq.observersQuestion", "I am a candidate or an observer. What can I see?"),
    () => t("faq.observersAnswer1", "Without an account you see the questions, how many are registered, how many were refused and why, how many have voted when that is published, and the result with its proofs. You never see what somebody has chosen."),
  ),
  entry(
    "who-can-run",
    "who-runs",
    () => t("faq.whoCanRunQuestion", "Who can run a site like this?"),
    () => t("faq.whoCanRunAnswer1", "Everybody who needs a roll, a ballot and a result: a town, a union, a cooperative, a club, a company. The software is free and runs on a small server."),
    () => t("faq.whoCanRunAnswer2", "Whether a vote that is held here is binding is a question for the law where you are."),
  ),
  entry(
    "fees",
    "fees-gas",
    () => t("faq.feesQuestion", "Does voting cost anything?"),
    () => t("faq.feesAnswer1", "No. You need no wallet and no ETH. Whoever runs the site pays the fees of Ethereum for civic votes."),
  ),
  entry(
    "not-for-profit",
    "not-for-profit",
    () => t("faq.notForProfitQuestion", "Does somebody earn money with this?"),
    () => t("faq.notForProfitAnswer1", "No. The software is a public good and not for profit. There is no token and no paid version, and data of voters is not for sale."),
  ),
  entry(
    "open-source",
    "open-source",
    () => t("faq.openSourceQuestion", "Can I see the program?"),
    () => t("faq.openSourceAnswer1", "Yes. It is free software under the licence AGPL-3.0-or-later. The link to its source code is at the bottom of the page. Whoever changes it and runs a site with it has to show the changes."),
  ),
  entry(
    "terms",
    "terms",
    () => t("faq.termsQuestion", "What do I agree to when I register?"),
    () => t("faq.termsAnswer1", "To the Terms of Use at /terms. Every version there has been stays readable. When something important in them changes, you are asked again; nobody is kept from voting by that."),
  ),
  entry(
    "will-not",
    "will-not",
    () => t("faq.willNotQuestion", "What can this not do?"),
    () => t("faq.willNotAnswer1", "It cannot know by itself who may vote: people have to check that. It cannot help somebody who is watched or threatened while voting. And it cannot make a government accept a result."),
    () => t("faq.willNotAnswer2", "The software has not been audited yet. On a practice chain or a test network, a vote is only for trying it out, and its page says so."),
  ),
];

export const FAQ_REQUIRED_TOPICS = [
  "zk-voting",
  "privacy-transparency",
  "security-limits",
  "guardians",
  "how-to-register",
  "passkey-wallet",
  "lost-device",
  "one-vote",
  "disqualification",
  "civic-id",
  "vote-pin",
  "email-mfa",
  "receipts",
  "receipt-check",
  "hourly-disclosure",
  "results",
  "outcomes",
  "outcome-reports",
  "ranked-choice",
  "admins",
  "observers",
  "who-runs",
  "fees-gas",
  "not-for-profit",
  "open-source",
  "terms",
  "will-not",
];

export function faqAnswerText(entry) {
  const parts = Array.isArray(entry.a) ? entry.a : [entry.a];
  return parts.filter(Boolean).join("\n");
}

export function faqCorpus() {
  return FAQ_ENTRIES.map((entry) => `${entry.q}\n${faqAnswerText(entry)}`).join("\n\n");
}
