/* ssp-api-auth.js — Phase 0a (Dec 22, 2026)
 * Sends the signed-in user's login token with every call to this site's own functions, so the server can check who is calling.
 * Calls that already set an Authorization header, and calls to any other host (S3, Railway, CDNs), are left exactly as they are.
 * Nothing is added when no one is signed in, so public pages behave as before. */
(function () {
  if (window.__sspApiAuth || !window.fetch) return;
  window.__sspApiAuth = true;
  var nativeFetch = window.fetch.bind(window);

  function storedToken() {
    try {
      var cfg = window.sspPublicConfig ? window.sspPublicConfig() : null;
      var best = null;
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!/^sb-.+-auth-token/.test(k)) continue;
        if (cfg && cfg.env !== "production" && k.indexOf("sb-" + cfg.projectRef + "-auth-token") !== 0) continue;
        var p = JSON.parse(localStorage.getItem(k) || "null");
        if (p && p.access_token && p.expires_at && p.expires_at * 1000 > Date.now() + 5000 && (!best || p.expires_at > best.expires_at)) best = p;
      }
      return best ? best.access_token : null;
    } catch (e) { return null; }
  }

  async function token() {
    var t = storedToken();
    if (t) return t;
    // Expired: let the page's own Supabase client renew it, when the page has one.
    try {
      if (typeof window.getSupabase === "function") {
        var client = window.getSupabase();
        var r = await Promise.race([client.auth.getSession(), new Promise(function (ok) { setTimeout(function () { ok(null); }, 4000); })]);
        return (r && r.data && r.data.session && r.data.session.access_token) || null;
      }
    } catch (e) { /* no session */ }
    return null;
  }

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
    return nativeFetch(input, Object.assign({}, init || {}, { headers: headers }));
  };
})();
