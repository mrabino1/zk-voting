// NOT FOR PROFIT — civic public good, not a commercial product.
// Website locale: English default; ACS US home-language ranks 2–10 optional.
// Docs/contracts stay English.

import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

import { getConfig } from '../src/config.mjs';
import {
  DEFAULT_LOCALE,
  HTML_LANG,
  RTL_LOCALES,
  STORAGE_KEY,
  SUPPORTED_LOCALES,
  catalogs,
  flattenKeys,
  getLocale,
  localeTag,
  receiptHelpKey,
  resetLocaleForTests,
  setLocale,
  t,
} from '../public/i18n.js';

describe('website i18n', () => {
  beforeEach(() => {
    resetLocaleForTests(DEFAULT_LOCALE);
  });

  test('defaults to English and lists ACS top US home languages', () => {
    assert.equal(DEFAULT_LOCALE, 'en');
    assert.deepEqual(SUPPORTED_LOCALES, [
      'en',
      'es',
      'zh',
      'fil',
      'vi',
      'ar',
      'fr',
      'ko',
      'pt',
      'hi',
    ]);
    assert.deepEqual(RTL_LOCALES, ['ar']);
    assert.equal(STORAGE_KEY, 'zk_voting_lang');
    assert.equal(getLocale(), 'en');
    assert.equal(localeTag(), 'en');
    assert.equal(t('chrome.navElections'), 'Elections');
    assert.equal(t('lang.spanish'), 'Spanish');
    assert.equal(t('lang.chinese'), 'Chinese');
    assert.equal(t('lang.tagalog'), 'Tagalog');
    assert.equal(t('lang.vietnamese'), 'Vietnamese');
    assert.equal(t('lang.arabic'), 'Arabic');
    assert.equal(t('lang.french'), 'French');
    assert.equal(t('lang.korean'), 'Korean');
    assert.equal(t('lang.portuguese'), 'Portuguese');
    assert.equal(t('lang.hindi'), 'Hindi');
    assert.equal(t('lang.choose'), 'Choose language');
  });

  test('looks up each optional locale and falls back to English', () => {
    resetLocaleForTests('es');
    assert.equal(getLocale(), 'es');
    assert.equal(localeTag(), 'es');
    assert.equal(t('chrome.navElections'), 'Elecciones');

    resetLocaleForTests('zh');
    assert.equal(getLocale(), 'zh');
    assert.equal(localeTag(), 'zh-Hans');
    assert.equal(t('chrome.navElections'), '选举');

    resetLocaleForTests('fil');
    assert.equal(getLocale(), 'fil');
    assert.equal(localeTag(), 'fil');
    assert.equal(t('chrome.navElections'), 'Mga halalan');

    resetLocaleForTests('vi');
    assert.equal(getLocale(), 'vi');
    assert.equal(localeTag(), 'vi');
    assert.equal(t('chrome.navElections'), 'Bầu cử');

    resetLocaleForTests('ar');
    assert.equal(getLocale(), 'ar');
    assert.equal(localeTag(), 'ar');
    assert.equal(t('chrome.navElections'), 'الانتخابات');

    resetLocaleForTests('fr');
    assert.equal(getLocale(), 'fr');
    assert.equal(localeTag(), 'fr');
    assert.equal(t('chrome.navElections'), 'Élections');

    resetLocaleForTests('ko');
    assert.equal(getLocale(), 'ko');
    assert.equal(localeTag(), 'ko');
    assert.equal(t('chrome.navElections'), '선거');

    resetLocaleForTests('pt');
    assert.equal(getLocale(), 'pt');
    assert.equal(localeTag(), 'pt-BR');
    assert.equal(t('chrome.navElections'), 'Eleições');

    resetLocaleForTests('hi');
    assert.equal(getLocale(), 'hi');
    assert.equal(localeTag(), 'hi');
    assert.equal(t('chrome.navElections'), 'चुनाव');

    assert.equal(t('this.key.does.not.exist'), 'this.key.does.not.exist');
  });

  test('all locale catalogs have the same keys', () => {
    const dicts = catalogs();
    const enKeys = flattenKeys(dicts.en).sort();
    assert.ok(enKeys.length > 200);
    for (const code of SUPPORTED_LOCALES) {
      const keys = flattenKeys(dicts[code]).sort();
      const missing = enKeys.filter((key) => !keys.includes(key));
      const extra = keys.filter((key) => !enKeys.includes(key));
      assert.deepEqual(missing, [], `${code} missing English keys`);
      assert.deepEqual(extra, [], `${code} has extra keys`);
    }
  });

  test('interpolates vars and uses _one for count 1', () => {
    resetLocaleForTests('en');
    assert.equal(t('vote.officialBallot', { count: 1 }), 'Official ballot · 1 question');
    assert.equal(t('vote.officialBallot', { count: 2 }), 'Official ballot · 2 questions');
    resetLocaleForTests('es');
    assert.equal(t('vote.officialBallot', { count: 1 }), 'Boleta oficial · 1 pregunta');
    assert.equal(t('vote.officialBallot', { count: 2 }), 'Boleta oficial · 2 preguntas');
    resetLocaleForTests('zh');
    assert.equal(t('vote.officialBallot', { count: 1 }), '正式选票 · 1 题');
    assert.equal(t('vote.officialBallot', { count: 2 }), '正式选票 · 2 题');
    resetLocaleForTests('fil');
    assert.equal(t('vote.officialBallot', { count: 1 }), 'Opisyal na balota · 1 tanong');
    assert.equal(t('vote.officialBallot', { count: 2 }), 'Opisyal na balota · 2 tanong');
    resetLocaleForTests('vi');
    assert.equal(t('vote.officialBallot', { count: 1 }), 'Phiếu chính thức · 1 câu');
    assert.equal(t('vote.officialBallot', { count: 2 }), 'Phiếu chính thức · 2 câu');
    resetLocaleForTests('ar');
    assert.equal(t('vote.officialBallot', { count: 1 }), 'ورقة اقتراع رسمية · 1 سؤال');
    assert.equal(t('vote.officialBallot', { count: 2 }), 'ورقة اقتراع رسمية · 2 أسئلة');
    resetLocaleForTests('fr');
    assert.equal(t('vote.officialBallot', { count: 1 }), 'Bulletin officiel · 1 question');
    assert.equal(t('vote.officialBallot', { count: 2 }), 'Bulletin officiel · 2 questions');
    resetLocaleForTests('ko');
    assert.equal(t('vote.officialBallot', { count: 1 }), '공식 투표용지 · 1문항');
    assert.equal(t('vote.officialBallot', { count: 2 }), '공식 투표용지 · 2문항');
    resetLocaleForTests('pt');
    assert.equal(t('vote.officialBallot', { count: 1 }), 'Cédula oficial · 1 pergunta');
    assert.equal(t('vote.officialBallot', { count: 2 }), 'Cédula oficial · 2 perguntas');
    resetLocaleForTests('hi');
    assert.equal(t('vote.officialBallot', { count: 1 }), 'आधिकारिक मतपत्र · 1 प्रश्न');
    assert.equal(t('vote.officialBallot', { count: 2 }), 'आधिकारिक मतपत्र · 2 प्रश्न');
  });

  test('receipt help follows ALLOW_REVOTE in every locale', () => {
    const once = {
      en: 'You can vote only once; a second ballot from you is refused.',
      es: 'Solo puede votar una vez; una segunda boleta suya se rechaza.',
      zh: '您只能投票一次；您提交的第二张选票会被拒绝。',
      fil: 'Isang beses ka lang makakaboto; tinatanggihan ang pangalawang balota mula sa iyo.',
      vi: 'Bạn chỉ có thể bỏ phiếu một lần; lá phiếu thứ hai của bạn sẽ bị từ chối.',
      ar: 'يمكنك التصويت مرة واحدة فقط، وأي ورقة ثانية منك تُرفض.',
      fr: 'Vous ne pouvez voter qu’une fois ; un second bulletin de votre part est refusé.',
      ko: '투표는 한 번만 할 수 있고, 두 번째 투표지는 거부됩니다.',
      pt: 'Você só pode votar uma vez; uma segunda cédula sua é recusada.',
      hi: 'आप केवल एक बार वोट दे सकते हैं; आपका दूसरा मतपत्र अस्वीकार कर दिया जाता है।',
    };
    const revote = {
      en: 'Until the poll ends you can vote again; only your last ballot counts.',
      es: 'Hasta que termine la encuesta puede votar de nuevo; solo cuenta su última boleta.',
      zh: '民意调查结束之前，您可以重新投票；只有您的最后一张选票会被计入。',
      fil: 'Hanggang matapos ang poll, maaari kang bumoto ulit; ang huling balota mo lang ang binibilang.',
      vi: 'Cho đến khi cuộc thăm dò kết thúc, bạn có thể bỏ phiếu lại; chỉ lá phiếu cuối cùng của bạn được tính.',
      ar: 'حتى نهاية الاستطلاع يمكنك التصويت مرة أخرى، ولا تُحتسب إلا ورقتك الأخيرة.',
      fr: 'Jusqu’à la fin du sondage, vous pouvez voter à nouveau ; seul votre dernier bulletin compte.',
      ko: '여론조사가 끝날 때까지 다시 투표할 수 있으며, 마지막 투표지만 집계됩니다.',
      pt: 'Até a enquete terminar, você pode votar de novo; só vale a sua última cédula.',
      hi: 'पोल समाप्त होने तक आप फिर से वोट दे सकते हैं; केवल आपका आखिरी मतपत्र गिना जाता है।',
    };
    assert.equal(receiptHelpKey(false), 'vote.receiptHelp');
    assert.equal(receiptHelpKey(undefined), 'vote.receiptHelp');
    assert.equal(receiptHelpKey(true), 'vote.receiptHelpRevote');
    assert.equal(getConfig({}).allowRevote, false);
    assert.equal(receiptHelpKey(getConfig({}).allowRevote), 'vote.receiptHelp');
    assert.equal(receiptHelpKey(getConfig({ allowRevote: true }).allowRevote), 'vote.receiptHelpRevote');
    const dicts = catalogs();
    for (const code of SUPPORTED_LOCALES) {
      resetLocaleForTests(code);
      const single = dicts[code].vote.receiptHelp;
      const again = dicts[code].vote.receiptHelpRevote;
      assert.equal(t(receiptHelpKey(false)), single);
      assert.equal(t(receiptHelpKey(true)), again);
      assert.equal(single.includes(once[code]), true, code);
      assert.equal(again.includes(revote[code]), true, code);
      assert.equal(single.includes(revote[code]), false, code);
      assert.equal(again.includes(once[code]), false, code);
    }
  });

  test('unsupported locale stays English', () => {
    assert.equal(setLocale('ja'), 'en');
    assert.equal(getLocale(), 'en');
    assert.equal(t('chrome.navRegister'), 'Register');
  });

  test('html lang tags match BCP-47 website locales', () => {
    assert.deepEqual(HTML_LANG, {
      en: 'en',
      es: 'es',
      zh: 'zh-Hans',
      fil: 'fil',
      vi: 'vi',
      ar: 'ar',
      fr: 'fr',
      ko: 'ko',
      pt: 'pt-BR',
      hi: 'hi',
    });
  });
});
