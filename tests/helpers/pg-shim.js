// A tiny stand-in for Supabase (auth + users + rpc) backed by a REAL local Postgres, so tests exercise the real order functions.
"use strict";
const http = require("http"), { execFileSync } = require("child_process");
function startShim({ db, users }) {
  const q = (sql) => execFileSync("psql", ["-q", "-t", "-A", "-d", db, "-v", "ON_ERROR_STOP=1", "-c", sql], { encoding: "utf8" }).trim();
  const lit = (v) => "'" + String(Array.isArray(v) && v.every(x => typeof x === "string") ? "{" + v.join(",") + "}" : typeof v === "object" ? JSON.stringify(v) : v).replace(/'/g, "''") + "'";
  const server = http.createServer((req, res) => {
    let body = ""; req.on("data", c => body += c); req.on("end", () => {
      const send = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
      try {
        if (req.url.startsWith("/auth/v1/user")) { const tok = (req.headers.authorization || "").replace("Bearer ", ""); return users[tok] ? send(200, { id: users[tok].id }) : send(401, {}); }
        if (req.url.startsWith("/rest/v1/users")) { const id = /id=eq\.([^&]+)/.exec(req.url)[1]; const u = Object.values(users).find(x => x.id === id); return send(200, u ? [u.row || { role: "individual_agent", subscription_status: "active" }] : []); }
        const m = /^\/rest\/v1\/rpc\/(\w+)/.exec(req.url);
        if (m) {
          if (server.failRpc && server.failRpc(m[1])) return send(503, { message: "down" });
          const args = JSON.parse(body || "{}");
          const named = Object.entries(args).map(([k, v]) => `${k} => ${v === null ? "null" : lit(v)}`).join(", ");
          const out = q(`select ${m[1]}(${named})`);
          return send(200, JSON.parse(out || "null"));
        }
        send(404, {});
      } catch (e) { send(500, { message: String(e.message).slice(0, 300) }); }
    });
  });
  return new Promise(r => server.listen(0, "127.0.0.1", () => r({ server, url: "http://127.0.0.1:" + server.address().port, q })));
}
module.exports = { startShim };
