/* NOT FOR PROFIT — civic public good, not a commercial product.
 * Language and direction of the page before anything is drawn, so that nobody sees it turn round.
 * A file of its own, because the site's security rule (nginx.conf) runs no script inside a page.
 * The same list as in i18n.js. A saved choice wins; else the first language of the browser that the
 * site has; else English. Arabic is the only one that is written from right to left.
 */
(function () {
  var tags = { en: "en", es: "es", zh: "zh-Hans", fil: "fil", vi: "vi", ar: "ar", fr: "fr", ko: "ko", pt: "pt-BR", hi: "hi" };
  var prefixes = { en: ["en"], es: ["es"], zh: ["zh"], fil: ["fil", "tl"], vi: ["vi"], ar: ["ar"], fr: ["fr"], ko: ["ko"], pt: ["pt"], hi: ["hi"] };
  function match(list) {
    var langs = list || [];
    for (var i = 0; i < langs.length; i++) {
      var base = String(langs[i] || "").toLowerCase().replace(/_/g, "-").split("-")[0];
      if (!base) continue;
      for (var code in prefixes) {
        if (prefixes[code].indexOf(base) !== -1) return code;
      }
    }
    return "en";
  }
  var stored = null;
  try {
    stored = window.localStorage.getItem("site_lang");
  } catch (err) {
    /* private mode: no choice is saved */
  }
  var code = Object.keys(tags).indexOf(stored) >= 0 ? stored : match(navigator.languages || [navigator.language || "en"]);
  document.documentElement.lang = tags[code];
  document.documentElement.dir = code === "ar" ? "rtl" : "ltr";
})();
