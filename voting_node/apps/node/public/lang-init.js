/* NOT FOR PROFIT — civic public good, not a commercial product.
 * The first script of a page, before anything is drawn: its language and direction, and the texts of
 * that language ahead of all other scripts. Same rule as readStoredLocale() in i18n.js: what the
 * reader chose, if the site has it, else the site's first language, which the server wrote into
 * <html lang>. Default remains English. Docs and contracts stay English.
 */
(function () {
  var root = document.documentElement;
  var tags = {
    en: "en",
    es: "es",
    zh: "zh-Hans",
    fil: "fil",
    vi: "vi",
    ar: "ar",
    fr: "fr",
    ko: "ko",
    pt: "pt-BR",
    hi: "hi",
  };
  var codes = Object.keys(tags);
  var stored = null;
  try {
    stored = window.localStorage.getItem("zk_voting_lang");
  } catch (_err) {
    /* private mode / blocked storage: the site's first language */
  }
  var offered = (root.getAttribute("data-languages") || "").split(" ").filter(function (c) {
    return codes.indexOf(c) >= 0;
  });
  if (!offered.length) offered = codes;
  var first = codes.filter(function (c) {
    return tags[c] === root.lang;
  })[0];
  // One of the ten, whatever is stored: it goes into the page below.
  var code = [stored, first, "en", offered[0]].filter(function (c) {
    return offered.indexOf(c) >= 0;
  })[0];
  root.lang = tags[code];
  root.dir = code === "ar" ? "rtl" : "ltr";
  if (code === "en") return;
  // Written into the page and not added to it: only so it keeps its place in the queue, and the
  // scripts that come after it find its texts.
  var version = /\?v=[\w.%-]+$/.exec((document.currentScript && document.currentScript.src) || "");
  document.write('<script type="module" src="/locales/' + code + ".js" + (version ? version[0] : "") + '"><\/script>');
})();
