/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * `?safe_mode=1` shows the site as shipped, in this browser tab, until `?safe_mode=0`: no custom
 * CSS or HTML, no Appearance colours, menu changes or widgets, and no plugins. It is the way
 * back in after a change that made the site unusable, so it also works in Site admin.
 */

const KEY = "zkv_safe_mode";
let on = null;

/** Read `?safe_mode` once per page load; it sticks for the tab. */
export function isSafeMode() {
  if (on != null) return on;
  const params = new URLSearchParams(globalThis.location?.search || "");
  const asked = params.get("safe_mode") ?? params.get("safeMode");
  try {
    if (asked == null) on = sessionStorage.getItem(KEY) === "1";
    else {
      on = /^(1|true|yes|on)$/i.test(asked);
      if (on) sessionStorage.setItem(KEY, "1");
      else sessionStorage.removeItem(KEY);
    }
  } catch {
    // No storage: it holds for this page only.
    on = /^(1|true|yes|on)$/i.test(asked || "");
  }
  return on;
}
