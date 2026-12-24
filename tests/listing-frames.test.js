// Which photographs SSPP videos and Listing Reels can select: Camera Ready (incl. approved Smart Correct), uploaded photos, and
// finished images with their original. Floor plans and other references never.
"use strict";
const test = require("node:test"), assert = require("node:assert");
const { stagedFramesFrom, inventoryFramesFrom } = require("../netlify/functions/lib/listing-frames");

const signed = (ids) => Object.fromEntries(ids.map((id) => [id, { processingUrl: "p/" + id, nativeUrl: "n/" + id, thumbUrl: "t/" + id }]));

test("Camera Ready, approved corrections and uploaded photos are offered; references are not", () => {
  const assets = [
    { asset_id: "ready", kind: "camera_ready" }, { asset_id: "corrected", kind: "camera_ready" },
    { asset_id: "upload", kind: "source_original" }, { asset_id: "plan", kind: "source_original", role: "reference" },
  ];
  assert.deepEqual(inventoryFramesFrom(assets, signed(assets.map((a) => a.asset_id))).map((f) => f.assetId), ["ready", "corrected", "upload"]);
});

test("a finished image keeps its original and finished pair; an image with no original is not given one", () => {
  const rows = [
    { id: "s1", cloudinary_original_url: "o1", cloudinary_staged_url: "s1", mode: "vacant_stage", room_type: "Living" },
    { id: "h1", cloudinary_original_url: "o1", cloudinary_staged_url: "h1", mode: "vacant_stage", room_type: "Detail", is_hero_shot: true },
    { id: "n1", cloudinary_original_url: null, cloudinary_staged_url: "s2", mode: "photo_enhancement", room_type: "Kitchen" },
  ];
  for (const legacy of [false, true]) {
    const f = stagedFramesFrom(rows, new Set(["s1"]), { legacy });
    assert.deepEqual(f.map((x) => [x.originalUrl, x.stagedUrl]), [["o1", "s1"], ["o1", "h1"], [null, "s2"]]);
    assert.deepEqual(f.map((x) => x.isHeroShot), [false, true, false]);
    assert.deepEqual(f.map((x) => x.nativeVerticalReady), [true, false, false]);
  }
});
