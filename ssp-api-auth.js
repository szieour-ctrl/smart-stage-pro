/* ssp-api-auth.js — keeps the one Supabase sign-in alive on every page (Dec 22, 2026).
 * Not a second login: it reads the session the app already stores, renews it with that session's own refresh token, and
 * sends it with calls to this site's own functions. Calls to any other host (S3, Railway, CDNs) are left exactly as they are.
 * Nothing is added or renewed when no one is signed in, so public pages behave as before.
 * Identity rule: a page belongs to the account it was opened or signed in with. A request made for one account is never sent,
 * repeated or answered with another account's token, and a late refresh can never restore a signed-out or replaced sign-in. */
(function () {
  if (window.__sspApiAuth || !window.fetch) return;
  window.__sspApiAuth = true;
  var nativeFetch = window.fetch.bind(window);
  var IDLE_LIMIT_MS = 3 * 60 * 60 * 1000;   // same 3-hour rule as index.html: an idle sign-in is never revived

  var cfg = function () { return window.sspPublicConfig ? window.sspPublicConfig() : null; };

  // Read-only GETs that are safe to repeat after a 401. Nothing else is re-sent automatically: the server has no shared
  // guarantee that a 401 came before a charge or a render, and these requests carry no idempotency key.
  var SAFE_TO_REPEAT = ["get-user-listings", "media-gallery", "export-account-status", "reel-quota", "reel-recent", "listing-details", "marketing-profile", "smart-correct-usage"];

  var SESSION_KEY = /^sb-.+-auth-token(-r\d+)?$/;
  var ENDED_KEY = "ssp_ended_sessions";   // sign-ins that were signed out or replaced; shared by every tab

  function claims(token) {
    try { var p = String(token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/"); return JSON.parse(atob(p + "===".slice((p.length + 3) % 4))); } catch (e) { return {}; }
  }
  function parse(v) { try { var s = JSON.parse(v || "null"); return s && s.access_token ? s : null; } catch (e) { return null; } }
  function sessionId(s) { return (s && claims(s.access_token).session_id) || null; }
  function userOf(s) { return (s && ((s.user && s.user.id) || claims(s.access_token).sub)) || null; }
  function endedList() { try { return JSON.parse(localStorage.getItem(ENDED_KEY) || "[]"); } catch (e) { return []; } }
  function isEnded(s) { var id = sessionId(s); return !!id && endedList().indexOf(id) >= 0; }
  function end(s) {
    var id = sessionId(s);
    if (!id) return;
    try { var list = endedList(); if (list.indexOf(id) < 0) localStorage.setItem(ENDED_KEY, JSON.stringify(list.concat(id).slice(-40))); } catch (e) { /* storage blocked */ }
  }
  function sessionKeys() {
    var keys = [];
    try { for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (SESSION_KEY.test(k)) keys.push(k); } } catch (e) { /* storage blocked */ }
    return keys;
  }
  function endStored() { sessionKeys().forEach(function (k) { end(parse(localStorage.getItem(k))); }); }

  // Every write of a session goes through here (the Supabase client is given this as its storage).
  var storage = {
    getItem: function (k) { return localStorage.getItem(k); },
    setItem: function (k, v) {
      var s = parse(v);
      if (s) {
        if (isEnded(s)) return;   // a delayed refresh for a sign-in that is over: drop it
        var id = sessionId(s);
        if (id) sessionKeys().forEach(function (other) { var o = parse(localStorage.getItem(other)); if (o && sessionId(o) !== id) end(o); });
      }
      localStorage.setItem(k, v);
      if (s && owner && userOf(s) !== owner) accountChanged();
    },
    removeItem: function (k) { if (SESSION_KEY.test(k)) end(parse(localStorage.getItem(k))); localStorage.removeItem(k); }
  };

  // The newest stored session, expired or not, as { key, s }.
  function stored() {
    var best = null;
    try {
      var c = cfg();
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!SESSION_KEY.test(k)) continue;
        if (c && c.env !== "production" && k.indexOf("sb-" + c.projectRef + "-auth-token") !== 0) continue;
        var s = JSON.parse(localStorage.getItem(k) || "null");
        if (s && s.access_token && s.expires_at && !isEnded(s) && (!best || s.expires_at > best.s.expires_at)) best = { key: k, s: s };
      }
    } catch (e) { /* storage blocked or unreadable */ }
    return best;
  }
  function validFor(x, ms) { return !!x && x.s.expires_at * 1000 > Date.now() + ms; }
  function idleTooLong() {
    try { var t = Number(localStorage.getItem("ssp_last_activity")); return t > 0 && Date.now() - t > IDLE_LIMIT_MS; } catch (e) { return false; }
  }
  function within(p, ms) { return Promise.race([p, new Promise(function (ok) { setTimeout(function () { ok(null); }, ms); })]); }

  // ── Which account this page belongs to ──
  var owner = userOf((stored() || {}).s);
  var epoch = 0;          // bumps whenever the account changes or signs out; anything started earlier is void
  var live = new Set();   // requests still waiting for an answer
  var frozen = false;     // another account took over: this page sends nothing more until it reloads

  function cancel() { epoch++; live.forEach(function (c) { c.abort(); }); live.clear(); inFlight = {}; }
  function release() { cancel(); owner = null; }
  function accountChanged() {
    if (frozen) return;
    frozen = true;
    cancel();
    setTimeout(function () { window.location.reload(); }, 0);   // start clean; never mix two accounts' work
  }
  function stopped() {
    var e = new Error("The signed-in account changed, so this request was stopped.");
    e.name = "AbortError";
    return e;
  }
  // The page's account, or null. Throws if a different account is now signed in.
  function bind() {
    var now = userOf((stored() || {}).s);
    if (!owner) owner = now;
    else if (now && now !== owner) accountChanged();
    if (frozen) throw stopped();
    return owner;
  }

  // Refresh-token grant for pages that have no Supabase client of their own; writes back to the same key the app reads.
  async function grant(x, started) {
    var c = cfg();
    if (!c || !x.s.refresh_token) return;
    var res = await nativeFetch(c.supabaseUrl + "/auth/v1/token?grant_type=refresh_token", { method: "POST",
      headers: { apikey: c.supabaseAnonKey, "Content-Type": "application/json" }, body: JSON.stringify({ refresh_token: x.s.refresh_token }) });
    if (!res.ok) return;
    var j = await res.json();
    if (!j || !j.access_token) return;
    // The answer may be late: only write if the very sign-in it was asked for is still the stored one.
    var cur = parse(localStorage.getItem(x.key));
    if (epoch !== started || !cur || cur.refresh_token !== x.s.refresh_token) return;
    var next = Object.assign({}, cur, { access_token: j.access_token, refresh_token: j.refresh_token || cur.refresh_token, expires_in: j.expires_in,
      expires_at: j.expires_at || Math.floor(Date.now() / 1000) + (j.expires_in || 3600) });
    if (j.user) next.user = j.user;
    storage.setItem(x.key, JSON.stringify(next));
  }

  var inFlight = {};   // one renewal at a time per account
  // Resolves to a usable access token for `who` (this page's account), or null. `stale` is a token the server just refused.
  function renew(marginMs, stale, who) {
    var want = who || owner || userOf((stored() || {}).s);
    if (!want || frozen || (owner && want !== owner)) return Promise.resolve(null);
    if (inFlight[want]) return inFlight[want];
    var started = epoch;
    var mine = function (x) { return !!x && userOf(x.s) === want; };
    var usable = function (x) { return mine(x) && validFor(x, marginMs) && x.s.access_token !== stale; };
    var run = async function () {
      var x = stored();
      if (epoch !== started || !mine(x) || usable(x) || idleTooLong()) return;   // usable: another tab already renewed it
      if (typeof window.getSupabase === "function") {
        try { await within(window.getSupabase().auth.refreshSession(), 8000); } catch (e) { /* fall through to the grant */ }
        x = stored();
        if (epoch !== started || !mine(x) || usable(x)) return;
      }
      await within(grant(x, started), 8000);
    };
    var p = (async function () {
      try {
        if (window.navigator && navigator.locks && navigator.locks.request) await navigator.locks.request("ssp-session-renew", run);
        else await run();
      } catch (e) { console.warn("sign-in renewal failed:", e.message); }
      var y = stored();
      return epoch === started && mine(y) && validFor(y, 5000) && y.s.access_token !== stale ? y.s.access_token : null;
    })().finally(function () { if (inFlight[want] === p) delete inFlight[want]; });
    inFlight[want] = p;
    return p;
  }
  async function token(who) {
    var x = stored();
    if (!x || (who && userOf(x.s) !== who)) return null;
    if (validFor(x, 60000)) return x.s.access_token;
    var t = await renew(60000, undefined, who);
    if (t) return t;
    x = stored();
    return x && (!who || userOf(x.s) === who) && validFor(x, 5000) ? x.s.access_token : null;
  }
  window.sspAuth = { stored: stored, renew: renew, token: token, storage: storage, isEnded: isEnded, endStored: endStored,
    cancel: cancel, release: release, owner: function () { return owner; } };

  // Another tab signed in, out or renewed.
  if (window.addEventListener) window.addEventListener("storage", function (e) {
    if (e.key !== null && !SESSION_KEY.test(e.key)) return;
    var s = parse(e.newValue);
    if (!s) { end(parse(e.oldValue)); if (!stored()) cancel(); return; }
    if (owner && !isEnded(s) && userOf(s) !== owner) accountChanged();
  });

  // Work on any page counts as activity for the shared 3-hour clock; it never revives a sign-in that is already idle too long.
  var lastStamp = 0;
  function stamp() {
    var n = Date.now();
    if (n - lastStamp < 5000 || idleTooLong()) return;
    lastStamp = n;
    try { localStorage.setItem("ssp_last_activity", String(n)); } catch (e) { /* storage blocked */ }
  }
  if (window.addEventListener) ["pointerdown", "mousemove", "wheel", "keydown", "touchstart"].forEach(function (e) { window.addEventListener(e, stamp, { passive: true, capture: true }); });

  function ownFunction(url) {
    try {
      var u = new URL(url, window.location.href);
      return u.origin === window.location.origin && u.pathname.indexOf("/.netlify/functions/") === 0 ? u.pathname.split("/")[3] : null;
    } catch (e) { return null; }
  }

  window.fetch = async function (input, init) {
    var url = typeof input === "string" ? input : (input && (input.url || input.href));
    var name = url && ownFunction(url);
    if (!name) return nativeFetch(input, init);
    var who = bind();
    if (!who) return nativeFetch(input, init);   // no one signed in: public pages as before
    var started = epoch;
    var check = function () { if (epoch !== started || frozen) throw stopped(); bind(); };

    var headers = new Headers((init && init.headers) || (input && input.headers) || undefined);
    var given = (headers.get("Authorization") || "").replace(/^Bearer /, "");
    var c = given ? claims(given) : {};
    if (c.sub && c.sub !== who) throw stopped();   // built for a different account: never send it
    if (!given || (c.sub && c.exp && c.exp * 1000 < Date.now() + 5000)) {   // none, or already lapsed: use a current one
      var t = await token(who);
      check();
      if (t) headers.set("Authorization", "Bearer " + t);
    }

    var controller = new AbortController();
    var outer = (init && init.signal) || (input && input.signal);
    if (outer) { if (outer.aborted) controller.abort(); else outer.addEventListener("abort", function () { controller.abort(); }, { once: true }); }
    var send = async function () {
      check();
      live.add(controller);
      try { return await nativeFetch(input, Object.assign({}, init || {}, { headers: headers, signal: controller.signal })); }
      finally { live.delete(controller); }
    };

    var res = await send();
    check();
    if (res && res.status === 401 && stored()) {
      var method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
      var sent = (headers.get("Authorization") || "").replace(/^Bearer /, "");
      var fresh = await renew(60000, sent || undefined, who);
      check();
      if (fresh && method === "GET" && typeof input === "string" && SAFE_TO_REPEAT.indexOf(name) >= 0) {
        headers.set("Authorization", "Bearer " + fresh);
        res = await send();
        check();
      } else if (fresh) {
        if (typeof window.showToast === "function") window.showToast("Your sign-in was renewed. Please try that again.", "error");
        return res;
      }
      if (res.status === 401 && typeof window.showSessionBanner === "function") window.showSessionBanner();
    }
    return res;
  };
})();
