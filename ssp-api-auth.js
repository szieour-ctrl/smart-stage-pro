/* ssp-api-auth.js — keeps the one Supabase sign-in alive on every page (Dec 22, 2026).
 * Not a second login: it reads the session the app already stores, renews it with that session's own refresh token, and
 * sends it with calls to this site's own functions. Calls to any other host (S3, Railway, CDNs) are left exactly as they are.
 * Nothing is added or renewed when no one is signed in, so public pages behave as before. */
(function () {
  if (window.__sspApiAuth || !window.fetch) return;
  window.__sspApiAuth = true;
  var nativeFetch = window.fetch.bind(window);
  var IDLE_LIMIT_MS = 3 * 60 * 60 * 1000;   // same 3-hour rule as index.html: an idle sign-in is never revived

  var cfg = function () { return window.sspPublicConfig ? window.sspPublicConfig() : null; };

  // The newest stored session, expired or not, as { key, s }.
  function stored() {
    var best = null;
    try {
      var c = cfg();
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!/^sb-.+-auth-token(-r\d+)?$/.test(k)) continue;
        if (c && c.env !== "production" && k.indexOf("sb-" + c.projectRef + "-auth-token") !== 0) continue;
        var s = JSON.parse(localStorage.getItem(k) || "null");
        if (s && s.access_token && s.expires_at && (!best || s.expires_at > best.s.expires_at)) best = { key: k, s: s };
      }
    } catch (e) { /* storage blocked or unreadable */ }
    return best;
  }
  function validFor(x, ms) { return !!x && x.s.expires_at * 1000 > Date.now() + ms; }
  function idleTooLong() {
    try { var t = Number(localStorage.getItem("ssp_last_activity")); return t > 0 && Date.now() - t > IDLE_LIMIT_MS; } catch (e) { return false; }
  }
  function within(p, ms) { return Promise.race([p, new Promise(function (ok) { setTimeout(function () { ok(null); }, ms); })]); }

  // Refresh-token grant for pages that have no Supabase client of their own; writes back to the same key the app reads.
  async function grant(x) {
    var c = cfg();
    if (!c || !x.s.refresh_token) return;
    var res = await nativeFetch(c.supabaseUrl + "/auth/v1/token?grant_type=refresh_token", { method: "POST",
      headers: { apikey: c.supabaseAnonKey, "Content-Type": "application/json" }, body: JSON.stringify({ refresh_token: x.s.refresh_token }) });
    if (!res.ok) return;
    var j = await res.json();
    if (!j || !j.access_token) return;
    var next = Object.assign({}, x.s, { access_token: j.access_token, refresh_token: j.refresh_token || x.s.refresh_token, expires_in: j.expires_in,
      expires_at: j.expires_at || Math.floor(Date.now() / 1000) + (j.expires_in || 3600) });
    if (j.user) next.user = j.user;
    localStorage.setItem(x.key, JSON.stringify(next));
  }

  var inFlight = null;
  // One renewal at a time, across tabs. Resolves to a usable access token, or null. `stale` is a token the server just refused.
  function renew(marginMs, stale) {
    if (inFlight) return inFlight;
    var usable = function (x) { return validFor(x, marginMs) && x.s.access_token !== stale; };
    var run = async function () {
      var x = stored();
      if (usable(x)) return;   // another tab already renewed it
      if (!x || idleTooLong()) return;
      if (typeof window.getSupabase === "function") {
        try { await within(window.getSupabase().auth.refreshSession(), 8000); } catch (e) { /* fall through to the grant */ }
        if (usable(stored())) return;
        x = stored() || x;
      }
      await within(grant(x), 8000);
    };
    inFlight = (async function () {
      try {
        if (window.navigator && navigator.locks && navigator.locks.request) await navigator.locks.request("ssp-session-renew", run);
        else await run();
      } catch (e) { console.warn("sign-in renewal failed:", e.message); }
      var y = stored();
      return validFor(y, 5000) && y.s.access_token !== stale ? y.s.access_token : null;
    })().finally(function () { inFlight = null; });
    return inFlight;
  }
  async function token() {
    var x = stored();
    if (!x) return null;
    if (validFor(x, 60000)) return x.s.access_token;
    return (await renew(60000)) || (validFor(x, 5000) ? x.s.access_token : null);
  }
  window.sspAuth = { stored: stored, renew: renew, token: token };

  // Work on any page counts as activity for the shared 3-hour clock; it never revives a sign-in that is already idle too long.
  var lastStamp = 0;
  function stamp() {
    var n = Date.now();
    if (n - lastStamp < 5000 || idleTooLong()) return;
    lastStamp = n;
    try { localStorage.setItem("ssp_last_activity", String(n)); } catch (e) { /* storage blocked */ }
  }
  if (window.addEventListener) ["pointerdown", "mousemove", "wheel", "keydown", "touchstart"].forEach(function (e) { window.addEventListener(e, stamp, { passive: true, capture: true }); });

  function isOwnFunction(url) {
    try {
      var u = new URL(url, window.location.href);
      return u.origin === window.location.origin && u.pathname.indexOf("/.netlify/functions/") === 0;
    } catch (e) { return false; }
  }

  window.fetch = async function (input, init) {
    var url = typeof input === "string" ? input : (input && (input.url || input.href));
    if (!url || !isOwnFunction(url)) return nativeFetch(input, init);
    var headers = new Headers((init && init.headers) || (input && input.headers) || undefined);
    if (!headers.has("Authorization")) {
      var t = await token();
      if (t) headers.set("Authorization", "Bearer " + t);
    }
    var res = await nativeFetch(input, Object.assign({}, init || {}, { headers: headers }));
    // A refused token: renew once and repeat. A 401 means the server did nothing, so repeating cannot charge or render twice.
    var sent = headers.get("Authorization");
    if (res && res.status === 401 && typeof input === "string" && stored()) {
      var fresh = await renew(60000, sent ? sent.replace(/^Bearer /, "") : undefined);
      if (fresh) {
        headers.set("Authorization", "Bearer " + fresh);
        res = await nativeFetch(input, Object.assign({}, init || {}, { headers: headers }));
      }
      if (res.status === 401 && typeof window.showSessionBanner === "function") window.showSessionBanner();
    }
    return res;
  };
})();
