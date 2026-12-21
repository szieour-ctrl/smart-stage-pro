// listing-asset.js — Camera Ready Save to Listing, persistent inventory retrieval, Hero source registration (GAP-001, Dec 21, 2026).
//   POST { action:"status", listingId }                                            -> { active } (false for inactive and frozen listings)
//   POST { action:"init",     listingId, kind, sha256, bytes, filename?, room? }  -> signed upload links, or { duplicate:true } with the photo linked
//   POST { action:"complete", listingId, kind, sha256, bytes, filename?, room?, width?, height? }  verifies the three objects, records the asset
//   POST { action:"list",     listingId }                                          -> the listing's photos, signed for the owner only
//   POST { action:"link",     listingId, assetId, room? }                          -> the same stored photo in another listing of the same owner
//   POST { action:"hero_source", stagedId, assetId }                               -> records which Camera Ready photo a Hero Shot came from
//   POST { action:"disclosure_ready", listingId }                                    -> { ready, unresolved:[{stagedId,reason,attempts,...}] }; retry any with publish_disclosure_original
//   POST { action:"publish_disclosure_original", stagedId }                        -> publishes (or reuses) the registry disclosure copy of the verified original behind a Hero Shot
// The user comes from the signed-in token, never the body. Never reads or writes credits. A listing must be activated first
// (registry_activation), which is a separate, approved operator step and independent of any historical backfill.
"use strict";
const crypto = require("crypto");
const { rpc } = require("./lib/hero-orders-db");
const { authUser, getJson } = require("./lib/hero-auth");
const store = require("./lib/hero-store");
const inv = require("./lib/private-inventory");
const { classifyInventoryAsset } = require("./lib/frame-classification");
const { inventoryFramesFrom } = require("./lib/listing-frames");
const disclosure = require("./lib/disclosure-original");

const reply = (statusCode, obj) => ({ statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(obj) });
const KINDS = new Set(["camera_ready", "source_original"]);
const STATUS = { NOT_OWNER: 403, REGISTRY_NOT_ACTIVE: 409, FROZEN: 409, SOURCE_CONFLICT: 409, SOURCE_NOT_IN_LISTING: 409, NOT_FOUND: 404 };
const fail = (d) => reply(STATUS[d && d.error] || 400, { error: (d && d.error) || "FAILED", code: (d && d.error) || "FAILED" });
const down = () => reply(503, { error: "Your photo library is temporarily unavailable. Nothing was changed.", code: "UNAVAILABLE" });
const clean = (s, n) => (typeof s === "string" ? s.replace(/[\u0000-\u001f]/g, "").slice(0, n) : null) || null;
const int = (v) => (Number.isFinite(+v) && +v > 0 && +v < 100000 ? Math.floor(+v) : null);          // pixel dimensions
const size = (v, max) => (Number.isInteger(+v) && +v > 0 && +v <= max ? +v : null);                  // byte counts: whole numbers up to the stated limit (60 MB native, 12 MB copies)
const b64 = (hex) => Buffer.from(hex, "hex").toString("base64");
const ID_NAME = /^[0-9a-f]{32}$/;

// Same-owner duplicate lookup by content hash (PostgREST read, service role, scoped by owner in the filter).
async function existingByHash(user, sha) {
  const r = await getJson(`/rest/v1/media_assets?owner_user_id=eq.${user}&content_sha256=eq.${sha}&asset_kind=in.(source_original,camera_ready)&select=id,s3_key,thumbnail_key,processing_key&limit=1`);
  return r.status === 200 && Array.isArray(r.body) ? (r.body[0] || null) : undefined;   // undefined = lookup failed
}
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
// Declared optional part ({bytes,sha256}) -> validated part or null (absent) or false (invalid)
function part(p, maxBytes) {
  if (p === undefined || p === null) return null;
  const bytes = size(p.bytes, maxBytes);
  return bytes && inv.SHA.test(p.sha256 || "") ? { bytes, sha256: p.sha256, type: "image/jpeg" } : false;
}
// An uploaded scratch object must be exactly the declared size and content (S3 enforces both at upload when the signed headers are sent;
// this re-checks server-side so nothing unverified is ever registered).
async function verifyIncoming(key, p, expectType) {
  const h = await store.head(key);
  if (!h || h.size !== p.bytes) return "SIZE";
  if (h.sha256hex && h.sha256hex !== p.sha256) return "HASH";
  const head = await store.getRange(key, 0, 15);
  if (inv.sniff(head) !== expectType) return "TYPE";
  if (!h.sha256hex) { const all = await store.get(key); if (all.length !== p.bytes || sha256(all) !== p.sha256) return "HASH"; }   // backends that cannot report a checksum
  return null;
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return reply(405, { error: "Method not allowed" });
  let body; try { body = JSON.parse(event.body || "{}"); } catch { return reply(400, { error: "Invalid JSON" }); }
  const user = await authUser(event);
  if (!user) return reply(401, { error: "Unauthorized", code: "UNAUTHORIZED" });
  const { action, listingId } = body;
  const idOk = (v) => typeof v === "string" && inv.UUID.test(v);

  if (action === "status") {   // is this listing activated for the photo library? (the page shows nothing about the library otherwise)
    if (!idOk(listingId)) return reply(400, { error: "Missing listingId", code: "BAD_LISTING" });
    const r = await rpc("listing_assets_for", { p_user: user.id, p_listing: listingId });
    if (!r.ok) return down();
    if (!r.data.ok) return fail(r.data);
    const frozen = await rpc("listing_is_frozen", { p_listing: listingId });
    return reply(200, { ok: true, active: !!r.data.active && !(frozen.ok && frozen.data === true) });
  }

  if (action === "init" || action === "complete") {
    if (!idOk(listingId)) return reply(400, { error: "Missing listingId", code: "BAD_LISTING" });
    if (!KINDS.has(body.kind)) return reply(400, { error: "BAD_KIND", code: "BAD_KIND" });
    if (!inv.SHA.test(body.sha256 || "")) return reply(400, { error: "BAD_HASH", code: "BAD_HASH" });
    const mime = body.mime || "image/jpeg";
    if (!inv.TYPES[mime]) return reply(415, { error: "That photo format can't be saved to the listing. JPEG, PNG and WEBP are supported.", code: "UNSUPPORTED_TYPE" });
    const bytes = size(body.bytes, inv.MAX_NATIVE_BYTES);
    if (!bytes) return reply(413, { error: "That photo is too large to save at original resolution (limit 60 MB).", code: "TOO_LARGE" });
    const proc = part(body.processing, inv.MAX_COPY_BYTES), thumb = part(body.thumb, inv.MAX_COPY_BYTES);
    if (proc === false || thumb === false) return reply(400, { error: "BAD_PART", code: "BAD_PART" });
    const k = inv.keys(user.id, body.sha256, mime);

    // The owner and the activated registry are checked before anything is signed or stored.
    const gate = await rpc("listing_assets_for", { p_user: user.id, p_listing: listingId });
    if (!gate.ok) return down();
    if (!gate.data.ok) return fail(gate.data);
    if (!gate.data.active) return reply(409, { error: "REGISTRY_NOT_ACTIVE", code: "REGISTRY_NOT_ACTIVE" });
    const fz = await rpc("listing_is_frozen", { p_listing: listingId });
    if (!fz.ok) return down();
    if (fz.data === true) return reply(409, { error: "FROZEN", code: "FROZEN" });

    if (action === "init") {
      const dup = await existingByHash(user.id, body.sha256);
      if (dup === undefined) return down();
      if (dup) {   // identical bytes already stored for this owner: link, never upload twice
        const r = await rpc("listing_asset_save", { p_user: user.id, p_listing: listingId, p_s3_key: dup.s3_key, p_sha256: body.sha256, p_kind: body.kind,
          p_room: clean(body.room, 80), p_filename: clean(body.filename, 200), p_width: null, p_height: null, p_bytes: bytes, p_thumb: dup.thumbnail_key, p_processing: dup.processing_key });
        if (!r.ok) return down();
        if (!r.data.ok) return fail(r.data);
        return reply(200, { ok: true, duplicate: true, assetId: r.data.asset_id, linked: r.data.linked });
      }
      const uploadId = crypto.randomBytes(16).toString("hex");
      const uploads = await inv.signedUploads(user.id, uploadId, { native: { bytes, sha256: body.sha256, type: mime }, processing: proc, thumb });
      // The client must send exactly these headers; S3 rejects any other length or content.
      for (const [n, u] of Object.entries(uploads)) { const p = n === "native" ? { type: mime, sha256: body.sha256 } : n === "processing" ? proc : thumb;
        u.headers = { "Content-Type": p.type, "x-amz-checksum-sha256": b64(p.sha256) }; }
      return reply(200, { ok: true, duplicate: false, uploadId, uploads });
    }

    // complete: the scratch objects of THIS owner's upload must be exactly what was declared; only then are they copied to the registered keys.
    if (!ID_NAME.test(body.uploadId || "")) return reply(400, { error: "BAD_UPLOAD", code: "BAD_UPLOAD" });
    const inc = inv.incomingPrefix(user.id, body.uploadId);
    const names = [["native", { bytes, sha256: body.sha256 }, mime, k.native], ["processing", proc, "image/jpeg", k.processing], ["thumb", thumb, "image/jpeg", k.thumb]].filter((n) => n[1]);
    const scratch = names.map((n) => inc + n[0]);
    try {
      for (const [name, p, type] of names) {
        if (!(await store.head(inc + name))) return reply(409, { error: "UPLOAD_INCOMPLETE", code: "UPLOAD_INCOMPLETE" });
        const bad = await verifyIncoming(inc + name, p, type);
        if (bad) { await store.del(scratch).catch(() => {}); return reply(422, { error: bad === "TYPE" ? "That file is not a valid image of the declared type." : "The uploaded photo does not match what was declared.", code: bad === "TYPE" ? "BAD_IMAGE" : "HASH_MISMATCH" }); }
      }
      // Registered keys are written only here, by the server. A key that already exists holds identical (hash-addressed, previously verified) bytes.
      for (const [name, , type, dst] of names) if (!(await store.exists(dst))) await store.copy(inc + name, dst, type);
    } catch { return down(); }
    finally { await store.del(scratch).catch(() => {}); }
    const r = await rpc("listing_asset_save", { p_user: user.id, p_listing: listingId, p_s3_key: k.native, p_sha256: body.sha256, p_kind: body.kind,
      p_room: clean(body.room, 80), p_filename: clean(body.filename, 200), p_width: int(body.width), p_height: int(body.height), p_bytes: bytes,
      p_thumb: thumb ? k.thumb : null, p_processing: proc ? k.processing : null });
    if (!r.ok) return down();
    if (!r.data.ok) return fail(r.data);
    return reply(200, { ok: true, assetId: r.data.asset_id, created: r.data.created, linked: r.data.linked });
  }

  if (action === "list") {
    if (!idOk(listingId)) return reply(400, { error: "Missing listingId", code: "BAD_LISTING" });
    const r = await rpc("listing_assets_for", { p_user: user.id, p_listing: listingId });
    if (!r.ok) return down();
    if (!r.data.ok) return fail(r.data);
    const fz = await rpc("listing_is_frozen", { p_listing: listingId });
    if (!fz.ok) return down();
    if (fz.data === true || !r.data.active) return reply(200, { ok: true, active: false, assets: [], frames: [] });   // inactive and frozen listings serve nothing
    const assets = [];
    for (const a of r.data.assets) {
      const s = await inv.signAsset(user.id, a);
      assets.push({ assetId: a.asset_id, room: a.room, kind: a.kind, width: a.width, height: a.height, filename: a.filename,
        lineageStatus: a.lineage_status, ...classifyInventoryAsset(a), ...s });
    }
    const frames = inventoryFramesFrom(r.data.assets.map((x) => ({ ...x })), Object.fromEntries(assets.map((x) => [x.assetId, { processingUrl: x.processingUrl, nativeUrl: x.nativeUrl, thumbUrl: x.thumbUrl }])));
    return reply(200, { ok: true, active: r.data.active, assets, frames });
  }

  if (action === "link") {
    if (!idOk(listingId) || !idOk(body.assetId)) return reply(400, { error: "BAD_ID", code: "BAD_ID" });
    const r = await rpc("listing_asset_link", { p_user: user.id, p_listing: listingId, p_asset: body.assetId, p_room: clean(body.room, 80) });
    if (!r.ok) return down();
    return r.data.ok ? reply(200, r.data) : fail(r.data);
  }

  if (action === "hero_source") {
    if (!idOk(body.stagedId) || !(idOk(body.assetId) || inv.SHA.test(body.sha256 || ""))) return reply(400, { error: "BAD_ID", code: "BAD_ID" });
    const r = idOk(body.assetId) ? await rpc("hero_register_source", { p_user: user.id, p_staged: body.stagedId, p_asset: body.assetId })
                                 : await rpc("hero_register_source_hash", { p_user: user.id, p_staged: body.stagedId, p_sha: body.sha256 });
    if (!r.ok) return down();
    return r.data.ok ? reply(200, r.data) : fail(r.data);
  }
  if (action === "publish_disclosure_original") {   // GAP-001B: the verified original behind a Hero Shot, shown on the Compliance Page by registry reference
    if (!idOk(body.stagedId)) return reply(400, { error: "BAD_ID", code: "BAD_ID" });
    const r = await disclosure.publishDisclosureOriginal(user.id, body.stagedId);
    if (!r.ok) return r.error === "UNAVAILABLE" ? down() : reply(STATUS[r.error] || 409, { error: r.error, code: r.error, pending: !!r.pending, message: r.pending ? "The Hero Shot is kept. Its original disclosure is pending; retry this action to complete it." : undefined });
    return reply(200, { ok: true, reused: r.reused, assetId: r.assetId, url: r.url });
  }
  if (action === "disclosure_ready") {   // which required disclosures of this listing are still unresolved (the recovery list; empty = ready)
    if (!idOk(listingId)) return reply(400, { error: "BAD_LISTING", code: "BAD_LISTING" });
    const d = await disclosure.readiness(user.id, listingId);
    return d.ok ? reply(200, d) : d.error === "NOT_OWNER" ? fail(d) : down();
  }
  return reply(400, { error: "Unknown action", code: "BAD_ACTION" });
};
