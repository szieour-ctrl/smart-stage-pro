// detect-hero-shots.js — Netlify Function
// Call 2 of the Cinematic Asset Generator workflow. Reads the APPROVED staged
// image and returns structured hero-shot suggestions, each grounded in one of
// the 12 fixed Photographer-Direction rules (Smart Stage PRO Hero Shot
// Photographer-Direction Rules v1) rather than freeform camera description.
//
// v2 fixes (per Sam's 1st-iteration review):
// - Vision focus was clustering bboxes toward the ceiling/upper frame, where
//   there's little to extract. Explicit instruction added: bias toward the
//   foreground/floor-level two-thirds of the frame, where furniture, fixtures,
//   and staged assets actually are.
// - Added the 12-rule catalog so each suggested shot carries a specific
//   camera_technique (angle, lens_feel, composition, depth_of_field, lighting,
//   aspect ratio), render_direction, and disallow list — not generic style
//   words, and not just a bbox.
//
// UPDATE (this session): model upgraded from claude-haiku-4-5-20251001 to
// claude-sonnet-4-6 — see the inline comment at the model string below for why.
// env var name (ANTHROPIC_API_KEY) confirmed against declutter-prompt-background.js,
// which uses the same one.

const HeroFraming = require("../../hero-framing");
const HeroDetectorInput = require("../../hero-detector-input");
const https = require("https");
const { cleanStyleAdvice } = require("./lib/hero-style");
const { verifyJWT, isPlatformAdmin } = require("./lib/admin-check");

// Embedded branding (Dec 17, 2026): reported by the SAME detection request, independently of every composition task. This text is added
// verbatim to the existing prompt; the composition and framing instructions around it are unchanged.
const HERO_BRANDING_INSTRUCTION =
  "Independently inspect the entire supplied photograph for clearly visible, digitally superimposed branding, watermarks, disclosure stamps, photographer signatures, brokerage logos or promotional text.\n\n" +
  "Examples include \u201cDigitally Enhanced\u201d and \u201cVirtually Staged.\u201d\n\n" +
  "Exclude text physically present within the photographed environment, including artwork, decorative signs, books, appliance labels and product packaging.\n\n" +
  "Report embedded branding independently of all composition detection tasks. Ignore embedded branding when identifying photographic subjects, architectural features, focal points and surrounding context.\n\n" +
  "Do not widen, reposition, resize, exclude or otherwise modify recommended compositions to accommodate or avoid embedded branding. Maintain all existing photographic composition and framing instructions.";
function normalizeEmbeddedBranding(b) {
  const o = b && typeof b === "object" ? b : {};
  const conf = ["high", "medium", "low"].includes(o.confidence) ? o.confidence : "low";
  return { detected: o.detected === true, confidence: conf, text: typeof o.text === "string" ? o.text.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 80) : "" };
}


// Condensed from Smart Stage PRO™ Hero Shot Photographer-Direction Rules v1.
// Full purpose/eligibility prose trimmed to what Claude needs to SELECT a rule
// and populate camera_technique — this is reference data for the model, not
// user-facing text.
const HERO_SHOT_RULES = [
  { rule_id: "R01_ROOM_MASTER_HERO", name: "Room Master Hero", use_when: "full room or dominant zone clearly readable, layout/scale understandable",
    camera_technique: { camera_angle: "eye-level architectural interior perspective", lens_feel: "22-28mm architectural interior lens feel", composition: "wide balanced composition, straight verticals, full-room context", depth_of_field: "deep focus", lighting: "natural daylight balanced with interior lighting", recommended_aspect_ratios: ["16:9","4:3"] },
    disallow: ["do not over-tighten into a detail crop", "do not move architectural features", "do not invent additional room width, height, windows, doors, furniture, fixtures, or built-ins"] },
  { rule_id: "R02_OPEN_PLAN_LIFESTYLE_HERO", name: "Open Plan Lifestyle Hero", use_when: "two or more connected zones visible (kitchen+dining, kitchen+living, living+dining, etc)",
    camera_technique: { camera_angle: "3/4 lifestyle perspective across connected zones", lens_feel: "24-35mm interior lifestyle lens feel", composition: "foreground/midground/background layering showing zone relationship", depth_of_field: "medium to deep focus", lighting: "natural daylight, warm interior balance", recommended_aspect_ratios: ["16:9","4:3"] },
    disallow: ["do not invent missing zones", "do not crowd furniture into circulation paths", "do not block sliders, doors, halls, fireplaces, islands, or major openings"] },
  { rule_id: "R03_FOREGROUND_DEPTH_HERO", name: "Foreground Depth Hero", use_when: "strong visible leading lines: runner, island edge, cabinet run, sofa line, hallway edge, flooring direction",
    camera_technique: { camera_angle: "low-to-eye-level perspective aligned with visible leading lines", lens_feel: "24-28mm interior perspective lens feel", composition: "strong foreground anchor with midground/background rhythm", depth_of_field: "medium to deep focus", lighting: "balanced natural light with crisp depth cues", recommended_aspect_ratios: ["16:9","4:3"] },
    disallow: ["do not create an ultra-wide distorted look", "do not stretch the room", "do not add new space, openings, rugs, furniture, or architectural depth"] },
  { rule_id: "R04_ISLAND_HERO", name: "Island Hero", use_when: "kitchen island visible and readable — countertop, cabinet face, sink, faucet, seating face, or styling",
    camera_technique: { camera_angle: "counter-height or slightly low 3/4 angle along the island edge", lens_feel: "28-35mm editorial interior lens feel", composition: "island as foreground subject, kitchen context behind", depth_of_field: "moderate", lighting: "natural daylight with controlled countertop highlights", recommended_aspect_ratios: ["4:3","16:9","4:5"] },
    disallow: ["do not change island size, shape, color, material, sink position, faucet position, or cabinet layout", "do not add stools unless already present in the approved staged image", "do not move the island or alter its seating face"] },
  { rule_id: "R05_RANGE_HOOD_HERO", name: "Range / Hood Hero", use_when: "range, cooktop, hood, or cooking wall clearly visible",
    camera_technique: { camera_angle: "clean 3/4 or centered feature perspective facing the cooking wall", lens_feel: "35-50mm interior feature lens feel", composition: "range and hood as subject, framed by cabinetry/backsplash/counters", depth_of_field: "moderate", lighting: "natural daylight with subtle under-hood/under-cabinet glow", recommended_aspect_ratios: ["4:3","16:9","1:1"] },
    disallow: ["do not change appliance type, burner count, finish, hood style, backsplash, or cabinet layout", "do not add pot fillers, new lighting, new tile, or new appliances unless visible"] },
  { rule_id: "R06_SINK_HERO", name: "Sink Hero", use_when: "sink is clearly readable, whether wall-mounted or island-mounted, with or without a background view",
    camera_technique: { camera_angle: "balanced eye-level composition centered or slightly angled toward the sink face", lens_feel: "35mm interior feature lens feel", composition: "sink framed by cabinetry and counter surfaces, with whatever background is actually present as context", depth_of_field: "medium to deep focus", lighting: "bright natural daylight", recommended_aspect_ratios: ["4:3","16:9","1:1"] },
    disallow: ["do not change sink location, faucet type, or cabinet layout", "do not change or add a background view, window, or exterior scenery not actually visible in the approved staged image", "do not invent a window if none is present in this crop"] },
  { rule_id: "R07_APPLIANCE_DETAIL_HERO", name: "Appliance Detail Hero", use_when: "premium appliance visible: double ovens, built-in fridge, wine fridge, coffee station, laundry machines",
    camera_technique: { camera_angle: "tight 3/4 or front-biased feature composition", lens_feel: "50-70mm detail lens feel", composition: "appliance as subject with surrounding cabinetry for context", depth_of_field: "moderate shallow", lighting: "controlled natural light with realistic reflections", recommended_aspect_ratios: ["4:5","1:1","4:3"] },
    disallow: ["do not invent appliances", "do not change appliance finish, display panel, handle style, cabinet integration, or location", "do not add readable brand logos or fake display text"] },
  { rule_id: "R08_FURNITURE_GROUPING_HERO", name: "Furniture Grouping Hero", use_when: "staged seating group, bedroom group, office setup, reading nook, or flex-space grouping visible",
    camera_technique: { camera_angle: "eye-level or slightly low lifestyle composition facing the furniture grouping", lens_feel: "28-40mm interior lifestyle lens feel", composition: "furniture grouping as subject, room boundaries/anchors preserved", depth_of_field: "medium", lighting: "natural daylight balanced with room lighting", recommended_aspect_ratios: ["4:3","16:9","4:5"] },
    disallow: ["do not move the furniture grouping outside its approved zone", "do not block fireplace, doors, windows, sliders, hallways, built-ins, or circulation", "do not add major furniture pieces not present in the approved staged image"] },
  { rule_id: "R09_DINING_TABLE_HERO", name: "Dining Table Hero", use_when: "dining table and chairs clearly visible, table itself is the subject (not just open-plan relationship)",
    camera_technique: { camera_angle: "warm 3/4 lifestyle perspective at seated or standing height", lens_feel: "35-50mm lifestyle lens feel", composition: "dining table as subject with chairs, centerpiece, and adjacent zone context", depth_of_field: "moderate", lighting: "soft natural daylight with warm lifestyle balance", recommended_aspect_ratios: ["4:3","16:9","4:5"] },
    disallow: ["do not move the dining table under a different fixture", "do not invent chandeliers, pendants, sconces, additional chairs, or table settings", "do not block sliders, doors, walkways, or kitchen circulation"] },
  { rule_id: "R10_MATERIAL_FINISH_DETAIL", name: "Material / Finish Detail", use_when: "distinctive visible material/finish/hardware/millwork/flooring/backsplash/countertop edge/built-in worth a close-up",
    camera_technique: { camera_angle: "tight low or side-angle editorial detail composition", lens_feel: "50-70mm detail lens feel", composition: "surface, edge, grain, hardware, or finish as main subject", depth_of_field: "shallow", lighting: "soft directional light highlighting texture without exaggeration", recommended_aspect_ratios: ["4:5","1:1","4:3"] },
    disallow: ["do not change material type, color, pattern, veining, hardware, cabinet profile, tile layout, flooring species, or finish level", "do not exaggerate luxury beyond what is visible"] },
  { rule_id: "R11_FIXTURE_DETAIL", name: "Fixture Detail", use_when: "visible fixture: faucet, pendant, chandelier, sconce, fireplace, ceiling fan, or specialty lighting",
    camera_technique: { camera_angle: "close-up or medium feature composition aligned to the fixture", lens_feel: "50-85mm fixture/detail lens feel", composition: "fixture as subject with soft room context", depth_of_field: "shallow to moderate shallow", lighting: "controlled highlights preserving realistic fixture finish", recommended_aspect_ratios: ["4:5","1:1","4:3"] },
    disallow: ["do not invent fixtures", "do not change fixture type, count, location, finish, shape, scale, or mounting point", "do not add a chandelier, pendant, sconce, faucet, fireplace, or fan not visible in the approved image"] },
  { rule_id: "R12_INDOOR_OUTDOOR_CONNECTION_HERO", name: "Indoor / Outdoor Connection Hero", use_when: "slider, patio door, balcony door, large window, or outdoor view visible and connected to the interior",
    camera_technique: { camera_angle: "lifestyle composition angled across interior space toward the exterior opening", lens_feel: "24-35mm interior lifestyle lens feel", composition: "interior foreground with visible exterior connection in midground/background", depth_of_field: "medium to deep focus", lighting: "balanced exposure between interior and exterior daylight", recommended_aspect_ratios: ["16:9","4:3"] },
    disallow: ["do not change the exterior view", "do not add landscaping, pools, patio furniture, decks, balconies, skyline, water, or outdoor features not visible", "do not alter slider, door, window, or opening location"] },
];

// Dec 15, 2026 (Sam): "fix the detector so its boxes land on the right objects". Admin-only comparison
// (?heroDetect=pixels). The model is told the exact pixel size of the image it is looking at and answers with
// pixel corners (x1,y1,x2,y2); they are converted to fractions here, so everything downstream is unchanged.
function pixelBoxToFraction(b, w, h) {
  if (!b || ![b.x1, b.y1, b.x2, b.y2].every(Number.isFinite)) return null;
  const x1 = Math.min(b.x1, b.x2), x2 = Math.max(b.x1, b.x2), y1 = Math.min(b.y1, b.y2), y2 = Math.max(b.y1, b.y2);
  return { x: x1 / w, y: y1 / h, w: (x2 - x1) / w, h: (y2 - y1) / h };
}
function pixelPointToFraction(p, w, h) {
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
  return { x: p.x / w, y: p.y / h };
}
// If the model still answered with fractions (all values <= 1.5) they are left alone.
function pixelsToFractions(heroShots, w, h) {
  if (!(w > 0 && h > 0)) return heroShots;
  return heroShots.map(s => {
    const out = { ...s };
    if (s.subject_bbox && "x1" in s.subject_bbox) out.subject_bbox = pixelBoxToFraction(s.subject_bbox, w, h);
    if (s.context_bbox && "x1" in s.context_bbox) out.context_bbox = pixelBoxToFraction(s.context_bbox, w, h);
    if (s.focal_point && Number.isFinite(s.focal_point.x) && Math.max(s.focal_point.x, s.focal_point.y) > 1.5) out.focal_point = pixelPointToFraction(s.focal_point, w, h);
    return out;
  });
}

function callClaudeVision(imageBase64, mimeType, apiKey, size, pixels, styleAdvice, v2, strictImage) {
  // In pixel mode the model must be told the size of the copy it is actually sent (the upload copy is smaller than the
  // original), or the prompt contradicts itself: "this photo is 3000×2000" and, further down, "exactly 1536 wide".
  const dims = pixels && pixels.w > 0 && pixels.h > 0 ? pixels : size;
  const shape = dims && dims.w > 0 && dims.h > 0 ? `This photo is ${Math.round(dims.w)}×${Math.round(dims.h)} pixels. ` : "";
  // Only send rule_id + use_when to the model — not full camera_technique/disallow
  // text — so Claude's job is just "pick the right rule," not "transcribe a large
  // object verbatim." This is what was causing truncated/invalid JSON: asking for
  // the full camera_technique + disallow copied per shot blew past max_tokens
  // once more than a couple of shots were suggested.
  const ruleSummaries = HERO_SHOT_RULES.map(r => ({ rule_id: r.rule_id, name: r.name, use_when: r.use_when }));
  const rulesJson = JSON.stringify(ruleSummaries);

  const body = JSON.stringify({
    model: HeroDetectorInput.MODEL, // "claude-sonnet-4-6" (hero-detector-input.js, same string as before). Upgraded from claude-haiku-4-5-20251001 (this session) —
    // this file confirmed a second hallucination incident on real production images
    // (invented mountain view + hardwood flooring, repeated across 4 separate fields
    // including the top-level room_type summary), following an earlier incident
    // (invented window/sink) already mitigated with the window_visible gate below.
    // Same escalation reasoning as declutter-prompt-background.js: real product-
    // quality stakes since this drives what GPT Image 2 actually renders.
    max_tokens: styleAdvice ? 4000 : 3000, // Dec 14, 2026: the photographic-style fields (administrator test only) need more room
    messages: [{
      role: "user",
      content: [
        { type: "image", source: { type: "base64", media_type: mimeType, data: imageBase64 }, ...(strictImage ? { oversized_image: "error" } : {}) },
        { type: "text", text:
          "You are analyzing an already-staged real estate interior photo to suggest premium hero/detail shots for a real estate marketing tool, using a FIXED catalog of photographer-direction rules. Look ONLY at what is actually visible in this specific photo.\n\n" +
          "CRITICAL — DO NOT INFER TYPICAL LAYOUTS: every specific fixture, feature, or element you mention in 'reason' must be something you can point to directly and unambiguously in THIS exact photo. Do not assume a feature is present because it's commonly found near another feature (for example: do not assume a sink is near a window just because sinks are often placed near windows — many sinks, including island sinks, have no window nearby at all). If you are not certain a feature is actually visible in the frame, leave it out of 'reason' entirely rather than guessing or describing a typical/expected layout.\n\n" +
          "IMPORTANT FRAMING NOTE — read carefully, this depends on shot type:\n" +
          "For WIDE/ROOM shots (R01 Room Master, R02 Open Plan Lifestyle, R03 Foreground Depth): do not cluster your suggested crops toward the ceiling or upper portion of the frame — there is rarely anything worth featuring on blank ceiling. Bias these bboxes toward the foreground and floor-level two-thirds of the image, where furniture, fixtures, cabinetry, and staged assets actually are.\n" +
          "For FIXTURE/DETAIL shots where the fixture itself is mounted at or near the ceiling or extends toward the top of the frame — R11 Fixture Detail (chandeliers, pendant lights, ceiling fans, sconces mounted high), and any shot of a tall or arched window (R12, R01) — the OPPOSITE applies: the bbox MUST fully contain the entire fixture or window, including its topmost point, even if that means a y-origin near 0. A cropped-off chandelier, a pendant light cut off above the shade, or an arched window with the arch cut off is a failed shot, not a well-composed one. Never sacrifice showing the complete subject to satisfy a 'avoid the ceiling' bias — that bias only applies to wide/room shots, never to a shot whose entire purpose is that specific fixture.\n\n" +
          (v2 ?
          "SUBJECT AND FOCAL POINT — you are only locating things; the application decides the surrounding composition and builds the 3:2 photograph itself:\n" +
          "- subject_bbox: the SMALLEST complete box around the primary subject and nothing else (for a fireplace, the mantel and firebox, not the wall it sits on; for a kitchen island, the island itself; for a faucet, the faucet). Every part of the subject is inside it and nothing that is not the subject. Never cut through the subject. Do not add margin, surrounding architecture or context.\n" +
          "- focal_point: the single point inside the subject a viewer's eye should land on.\n" +
          "- subject_fill: your honest estimate (0 to 1) of how much of subject_bbox the subject itself occupies, counting only the furniture, fixture or architectural element and not the floor, rug, wall or empty space inside the box. A dining set boxed with the floor and rug around it might be 0.4; a fireplace boxed tightly might be 0.8.\n" +
          "FEATURE IDENTIFICATION — find the individual architectural features, not the whole installation:\n" +
          "- Choose the smallest COMPLETE architectural component that makes a strong photograph on its own. A kitchen run is several features: the range and hood, the sink and faucet, the island, a waterfall edge, a cabinet wall. A fireplace wall is the firebox and its surround (and, separately, the TV wall if it is worth a photo). A window wall is the window or door, not the whole wall. Suggest one shot per distinct feature rather than one shot of the entire installation.\n" +
          "- Do not box the entire cabinet run, the whole wall, or the whole island plus everything around it when a smaller complete component is the stronger photograph. A box taller than about 40% of the photo for a single feature usually means you boxed too much.\n" +
          "- Never cut through a component. The component must be complete, with its edges inside the box.\n" +
          shape + "Do NOT widen a box to make a nicer photograph, and do NOT box a whole wall, a whole room or a whole side of the photo for a single feature. A tall or very wide subject_bbox is a sign you boxed too much; box the part that identifies the subject.\n\n"
          :
          "SUBJECT, CONTEXT AND FOCAL POINT — report these separately; you are locating things, not choosing the final photo frame (the application composes the 3:2 photograph itself):\n" +
          "- subject_bbox: tight around the COMPLETE primary subject only (for a fireplace, the mantel and firebox, not the whole wall it sits on). Never cut through the subject.\n" +
          "- context_bbox: the subject plus the nearby architecture that makes it read well (built-ins, window frame, ceiling detail). Same as subject_bbox if nothing adds to it.\n" +
          "- focal_point: the single point inside the subject a viewer's eye should land on.\n" +
          shape + "The application frames each shot as a 3:2 LANDSCAPE photograph around subject_bbox, from the same viewpoint. A tall or very wide subject_bbox forces a wide frame in which the subject looks small, so box the part that identifies the subject (for a sliding door to a yard, the glass and the view through it, not floor-to-ceiling wall around it).\n\n") +
          (styleAdvice ? (
          "PHOTOGRAPHIC STYLE ADVICE — judge from the actual photo and how its areas relate in depth, not from the room type:\n" +
          '- recommended_style: one of "standard", "editorial_dof" or "fixture_macro". These are guidelines; the actual subject, its visibility, the composition and the spatial separation in the photo decide.\n' +
          "  Open-plan overview, window wall, built-in cabinetry: standard.\n" +
          "  Living room seating arrangement, dining table and chairs, kitchen island: editorial_dof (only when the featured area separates naturally from what lies beyond it).\n" +
          "  Individual pendant light, faucet and hardware, ceiling fan, chandelier, fireplace surround detail, appliance detail, decorative centerpiece: fixture_macro.\n" +
          "- primary_focal_area: the complete featured area to keep sharp, in a few words. For fixture_macro it must name the complete fixture including its visible components (for a ceiling fan: the fan, its blades, light bowl and pull chain; for a fireplace surround: the surround, firebox and mantel).\n" +
          "- secondary_background: what lies beyond it that could be gently soft, in a few words.\n" +
          "- recommendation_reason: one short sentence.\n" +
          "Keep primary_focal_area and secondary_background short, factual and limited to objects already visible in the photograph.\n\n"
          ) : "") +
          HERO_BRANDING_INSTRUCTION + "\n\n" +
          "SHOT QUALITY — the subscriber will usually accept your suggestions without adjusting them:\n" +
          "- Each shot must stand on its own as a professionally composed photograph with a clear subject.\n" +
          "- Each shot must be meaningfully different from the others. Do not offer the same subject twice unless one is a wide view and the other a true close-up.\n" +
          '- Use confidence "high" only when the automatic 3:2 frame would be a strong photograph as it stands. A subject that is small, partly hidden, cut by the photo edge or indistinct is "medium" or "low".\n' +
          "- subject_key: a short lowercase noun for the physical thing featured (\"fireplace\", \"sliding-door\", \"kitchen-island\"). Two shots featuring the same thing must use the same subject_key.\n\n" +
          "RULE CATALOG (select the single best-fitting rule_id for each suggested shot by name/use_when; do not invent new rule_ids):\n" + rulesJson + "\n\n" +
          "Return ONLY valid JSON, no other text, no markdown fences, no explanation. Keep each field SHORT — reason must be one short sentence, not a paragraph. Exact shape:\n" +
          "{\n" +
          '  "room_type": "<short description of the room type as shown>",\n' +
          '  "hero_shots": [\n' +
          "    {\n" +
          '      "id": <integer, 1-indexed>,\n' +
          '      "rule_id": "<one rule_id from the catalog above>",\n' +
          '      "name": "<short user-facing shot name>",\n' +
          '      "confidence": "high" | "medium" | "low",\n' +
          '      "subject_key": "<short lowercase noun>",\n' +
          (pixels
            ? '      "subject_bbox": { "x1": <px>, "y1": <px>, "x2": <px>, "y2": <px> },\n' +
              (v2 ? "" : '      "context_bbox": { "x1": <px>, "y1": <px>, "x2": <px>, "y2": <px> },\n') +
              '      "focal_point": { "x": <px>, "y": <px> },\n'
            : '      "subject_bbox": { "x": <0-1>, "y": <0-1>, "w": <0-1>, "h": <0-1> },\n' +
              (v2 ? "" : '      "context_bbox": { "x": <0-1>, "y": <0-1>, "w": <0-1>, "h": <0-1> },\n') +
              '      "focal_point": { "x": <0-1>, "y": <0-1> },\n') +
          (v2 ? '      "subject_fill": <0-1>,\n' : "") +
          (styleAdvice ? (
          '      "recommended_style": "standard" | "editorial_dof" | "fixture_macro",\n' +
          '      "primary_focal_area": "<few words>",\n' +
          '      "secondary_background": "<few words>",\n' +
          '      "recommendation_reason": "<one short sentence>",\n'
          ) : "") +
          '      "window_visible": <true if a window is actually visible within this specific shot, false otherwise — a forced explicit judgment, do not default to true>,\n' +
          '      "reason": "<one short sentence: what specific materials/colors/objects are visible in this crop>"\n' +
          "    }\n" +
          "  ],\n" +
          '  "embedded_branding": { "detected": <true|false>, "confidence": "high" | "medium" | "low", "text": "<the visible branding text, or an empty string>" }\n' +
          "}\n\n" +
          (pixels
            ? `All coordinates are PIXELS in the image you were sent, which is exactly ${pixels.w} wide by ${pixels.h} tall: x from 0 to ${pixels.w}, y from 0 to ${pixels.h}, origin at the top-left. A box is its top-left corner (x1,y1) and bottom-right corner (x2,y2). Before you answer, find each subject in the image and read its left, top, right and bottom edges, so the box sits on that object and not on a neighbor. `
            : "All coordinates are fractions of the image width/height (0-1), x/y is the top-left corner. ") +
          "Only suggest a shot where its rule's use_when condition is clearly satisfied by what is actually visible. " +
          (v2
            ? "Suggest only worthwhile, clearly distinct compositions: as few as none and no more than 8. There is NO minimum — a photo with two strong features gets two shots. Do not suggest a full-room or whole-view shot that substantially repeats the photograph you were given, because the original already is that photograph; suggest a wide shot only when it is a genuinely different composition, such as one distinct zone of the room. Prefer tightly composed feature photographs of individual features that make a meaningful additional marketing image."
            : "Suggest between 3 and 8 hero shots — fewer, well-chosen shots are better than many marginal ones.")
        }
      ]
    }]
  });

  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: "api.anthropic.com",
      path: "/v1/messages",
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
      }
    }, (res) => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end", () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (res.statusCode !== 200) {
            reject(new Error(`Claude API error ${res.statusCode}: ${JSON.stringify(parsed).slice(0,300)}`));
          } else {
            resolve(parsed);
          }
        } catch (e) { reject(new Error("Claude API parse error")); }
      });
    });
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

// bbox stays in the response as the subject box, so anything reading the old
// shape keeps working. Shots with no usable subject area are dropped.
function normalizeGeometry(heroShots) {
  return heroShots.map(shot => {
    const subject = HeroFraming.cleanBox(shot.subject_bbox) || HeroFraming.cleanBox(shot.bbox);
    if (!subject) return null;
    const context = HeroFraming.cleanBox(shot.context_bbox);
    return { ...shot, ...cleanStyleAdvice(shot), bbox: subject, subject_bbox: subject, context_bbox: context };
  }).filter(Boolean).map((shot, i) => ({ ...shot, id: i + 1 }));
}

// Attaches the full camera_technique/disallow from the matched rule — done
// programmatically, not by asking Claude to transcribe it, so it's always
// exactly correct and never truncated.
function enrichWithRuleData(heroShots) {
  return heroShots.map(shot => {
    const rule = HERO_SHOT_RULES.find(r => r.rule_id === shot.rule_id);
    if (!rule) {
      console.warn(`detect-hero-shots: unknown rule_id "${shot.rule_id}" for shot ${shot.id}, dropping camera_technique`);
      return { ...shot, camera_technique: {}, render_constraints: ["preserve architecture", "do not invent new fixtures"], disallow: [] };
    }
    return {
      ...shot,
      camera_technique: rule.camera_technique,
      render_constraints: ["preserve architecture", "do not invent new fixtures", "do not move visible furniture, fixtures, or built-ins"],
      disallow: rule.disallow,
    };
  });
}

// GATE (July 2026 — rule-mismatch investigation): Claude's structured
// window_visible boolean is a forced explicit judgment, harder to hallucinate
// past than free-text. If window_visible === false but 'reason' still mentions
// a window (the model contradicting its own structured field — exactly what we
// saw in production logs), strip the window claim from reason server-side
// rather than trusting the free text. Always logged so we can see how often
// this actually fires.
function gateWindowClaims(heroShots) {
  return heroShots.map(shot => {
    const mentionsWindow = typeof shot.reason === "string" && /window/i.test(shot.reason);
    if (shot.window_visible === false && mentionsWindow) {
      console.warn(`detect-hero-shots: shot ${shot.id} (${shot.rule_id}) claimed window_visible:false but reason mentioned a window — stripping window claim. Original reason: "${shot.reason}"`);
      const cleanedReason = shot.reason
        .replace(/[,;]?\s*(?:with|near|at|by|next to)?\s*[^,.;]*\bwindow[^,.;]*/gi, "")
        .replace(/\s{2,}/g, " ")
        .replace(/^\s*[,;]\s*/, "")
        .trim() || "Fixture and surrounding cabinetry are clearly visible.";
      return { ...shot, reason: cleanedReason };
    }
    return shot;
  });
}

// The whole detection: one Claude Vision call, then geometry, window gate and rule data. Used by the synchronous
// path (every subscriber) and by the administrator's background path.
async function detectCore({ imageBase64, mimeType, width, height, pixelBoxes, composition, originalWidth, originalHeight, sourceType, preset, strictImage }, apiKey, admin, opts) {
  // Dec 17, 2026: every signed-in subscriber gets the calibrated detector (pixel coordinates, Composition V2, photographic-style advice).
  // `admin` keeps only the diagnostics and the comparison switches. Called without `opts`, the engine follows `admin`, as before.
  const engine = !!((opts && opts.engine !== undefined) ? opts.engine : admin);
  console.log(`detect-hero-shots: image ${Math.round(imageBase64.length/1024)}KB, calling Claude Vision`);
  // Administrator-only experiments: pixel boxes and the photographic-style advice. Subscribers get the detector as before.
  let pixels = null;
  if (pixelBoxes && engine) {
    try {
      const m = await require("sharp")(Buffer.from(imageBase64, "base64")).metadata();
      if (m.width > 0 && m.height > 0) pixels = { w: m.width, h: m.height };
    } catch (e) { console.warn("detect-hero-shots: could not read image size for pixel mode:", e.message); }
  }
  // The size of the image actually sent to Vision, recorded for the administrator's comparison export (normalized mode too).
  let sentSize = pixels;
  if (!sentSize && engine) {
    try {
      const m = await require("sharp")(Buffer.from(imageBase64, "base64")).metadata();
      if (m.width > 0 && m.height > 0) sentSize = { w: m.width, h: m.height };
    } catch (e) { console.warn("detect-hero-shots: could not read image size:", e.message); }
  }
  // Phase 1 composition experiment: administrator only, and only when asked for.
  const v2 = !!(engine && composition === "v2");
  // Administrator: the size stated in the prompt comes from the bytes actually encoded, never from what the browser reported.
  const promptSize = engine && sentSize ? sentSize : { w: width, h: height };
  const result = await callClaudeVision(imageBase64, mimeType || "image/jpeg", apiKey, promptSize, pixels, engine, v2, !!(admin && strictImage));

  const textBlock = result?.content?.find(b => b.type === "text");
  if (!textBlock) throw new Error("No text content in Claude response");

  const cleaned = textBlock.text.trim().replace(/^```json\s*/i, "").replace(/```\s*$/,"");
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (e) {
    throw new Error("Claude did not return valid JSON: " + cleaned.slice(0, 200));
  }

  if (!Array.isArray(parsed.hero_shots)) {
    throw new Error("Response missing hero_shots array");
  }

  // TEMP DEBUG (July 2026 — rule-mismatch investigation, remove once resolved):
  // logs Claude's raw pre-enrichment picks so we can see exactly which rule_id
  // it matched each shot to, alongside its own reason text and window_visible
  // judgment, before the fixed catalog's composition/camera_technique gets
  // bolted on and before the window-claim gate runs.
  console.log("detect-hero-shots: RAW pre-enrichment picks:", JSON.stringify(
    parsed.hero_shots.map(s => ({ id: s.id, rule_id: s.rule_id, subject_key: s.subject_key, subject_bbox: s.subject_bbox, context_bbox: s.context_bbox, focal_point: s.focal_point, name: s.name, reason: s.reason, window_visible: s.window_visible, confidence: s.confidence }))
  ));

  // What the model actually answered with, counted before the conversion (administrator comparison record).
  // Phase 1d: exactly what Vision returned, before any conversion (administrator export).
  const rawReturned = admin ? parsed.hero_shots.map(s => ({ id: s.id, name: s.name, subject_bbox: s.subject_bbox || null, context_bbox: s.context_bbox || null, focal_point: s.focal_point || null })) : null;
  const answeredInPixels = pixels ? parsed.hero_shots.filter(s => s && s.subject_bbox && "x1" in s.subject_bbox).length : 0;
  if (pixels) parsed.hero_shots = pixelsToFractions(parsed.hero_shots, pixels.w, pixels.h);
  parsed.hero_shots = gateWindowClaims(normalizeGeometry(parsed.hero_shots));
  parsed.hero_shots = enrichWithRuleData(parsed.hero_shots);

  // The framing category comes from the rule Vision matched (see hero-framing.js), never from Vision itself.
  parsed.hero_shots = parsed.hero_shots.map(sh => {
    const out = { ...sh, category: HeroFraming.categoryFor(sh) };
    if (v2) { const f = Number(sh.subject_fill); out.subject_fill = isFinite(f) && f > 0 ? Math.min(1, Math.max(0.05, f)) : undefined; } else delete out.subject_fill;
    return out;
  });
  parsed.composition = v2 ? "v2" : "v1";
  // Administrator only: which coordinate system this detection really used, so a comparison export can prove it.
  if (admin) {
    const n = parsed.hero_shots.length;
    const used = pixels && answeredInPixels > 0 ? "pixels" : "normalized";
    parsed.detector = {
      requested: pixelBoxes ? "pixels" : "normalized",
      used,
      prompt: v2 ? "v2" : "v1",
      imageSent: sentSize,
      promptDimensions: promptSize,
      originalDimensions: Number(originalWidth) > 0 && Number(originalHeight) > 0 ? { w: Number(originalWidth), h: Number(originalHeight) } : null,
      sourceType: sourceType || null,
      preset: preset || null,
      rawCoordinates: rawReturned,
      // Resolution rules in force for the image actually encoded (Vision resizes when either the long edge or the visual-token budget is exceeded).
      resolution: sentSize ? { ...HeroDetectorInput.describe(sentSize.w, sentSize.h, HeroDetectorInput.MODEL), modelReturned: result.model || null, oversizedImage: strictImage ? "error" : "default (silent resize)" } : null,
      boxesAnsweredInPixels: answeredInPixels,
      boxesAnsweredInFractions: pixels ? n - answeredInPixels : n,
      note: pixelBoxes && !pixels ? "Pixel mode was requested but the image size could not be read, so normalized coordinates were used."
        : pixels && answeredInPixels === 0 && n > 0 ? "Pixel mode was requested but the model answered in fractions."
        : pixels && answeredInPixels < n ? `${n - answeredInPixels} of ${n} boxes came back as fractions.`
        : sentSize && !HeroDetectorInput.describe(sentSize.w, sentSize.h).withinLimits ? `The image sent is ${sentSize.w}×${sentSize.h} (${HeroDetectorInput.visualTokens(sentSize.w, sentSize.h)} visual tokens); it exceeds the Vision size limits, so the API downsizes it and coordinates may not be in the stated space.` : "",
    };
  }
  parsed.embedded_branding = normalizeEmbeddedBranding(parsed.embedded_branding);   // reported alongside the shots; never read by composition
  parsed.usage = result.usage || null;
  console.log(`HERO_DETECT_USAGE ${JSON.stringify(parsed.usage)}`);
  console.log(`detect-hero-shots: ${parsed.hero_shots.length} shots suggested for ${parsed.room_type}`);
  return parsed;
}

// Netlify caps a synchronous function at 26 s, and a detection that also asks for the photographic-style fields can
// run past it (HTTP 504, Dec 15, 2026). The administrator's detection therefore runs in the background:
// POST {async:true} stores the photo and starts detect-hero-shots-background.js, GET ?jobId= polls for the result.
const blobStore = () => {
  const { getStore } = require("@netlify/blobs");
  const siteID = process.env.SZREG_SITE_ID || process.env.NETLIFY_SITE_ID, token = process.env.NETLIFY_ACCESS_TOKEN;
  if (!siteID || !token) throw new Error("Storage not configured");
  return getStore({ name: "hero-detect-jobs", siteID, token });
};

function triggerDetectBackground(payload, siteUrl) {
  const body = Buffer.from(JSON.stringify(payload));
  const url = new URL(`${siteUrl}/.netlify/functions/detect-hero-shots-background`);
  const headers = { "Content-Type": "application/json", "Content-Length": body.length };
  if (process.env.INTERNAL_API_KEY) headers["x-internal-key"] = process.env.INTERNAL_API_KEY;
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname: url.hostname, path: url.pathname, method: "POST", headers }, (res) => {
      res.on("data", () => {}); res.on("end", () => resolve(res.statusCode));
    });
    req.on("error", reject); req.write(body); req.end();
  });
}

exports.HERO_BRANDING_INSTRUCTION = HERO_BRANDING_INSTRUCTION; exports.normalizeEmbeddedBranding = normalizeEmbeddedBranding;
exports.handler = async (event) => {
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Content-Type": "application/json",
  };
  // Polling for an administrator's background detection.
  if (event.httpMethod === "GET") {
    const jobId = event.queryStringParameters?.jobId;
    if (!jobId || !/^hd-[a-z0-9-]+$/.test(jobId)) return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing jobId" }) };
    try {
      const r = await blobStore().get(jobId, { type: "json" });
      return { statusCode: 200, headers, body: JSON.stringify(r && r.status !== "processing" ? r : { status: "pending" }) };
    } catch (err) {
      return { statusCode: 200, headers, body: JSON.stringify({ status: "pending" }) };
    }
  }
  if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method Not Allowed" };

  try {
    const input = JSON.parse(event.body);
    const { imageBase64 } = input;
    if (!imageBase64) return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing imageBase64" }) };

    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) return { statusCode: 500, headers, body: JSON.stringify({ error: "ANTHROPIC_API_KEY not configured" }) };

    // Signed-in subscribers only; the engine is the same for everyone and only an administrator gets diagnostics.
    const caller = await verifyJWT(event.headers?.authorization || event.headers?.Authorization);
    if (!caller) return { statusCode: 401, headers, body: JSON.stringify({ error: "Please sign in again to continue.", code: "UNAUTHORIZED" }) };
    const admin = isPlatformAdmin(caller.id);
    if (input.async) {
      const { selfBase } = require("./lib/self-dispatch-lib");
      const siteUrl = selfBase(event, process.env.NETLIFY_URL || "https://smart-stage-pro.netlify.app");
      const jobId = "hd-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
      const store = blobStore();
      await store.setJSON("in-" + jobId, { imageBase64, mimeType: input.mimeType, width: input.width, height: input.height, originalWidth: input.originalWidth, originalHeight: input.originalHeight, strictImage: admin && !!input.strictImage, sourceType: input.sourceType, preset: input.preset, pixelBoxes: !!input.pixelBoxes, composition: input.composition === "v2" ? "v2" : undefined, admin });
      const status = await triggerDetectBackground({ jobId }, siteUrl);
      if (status !== 202) return { statusCode: 500, headers, body: JSON.stringify({ error: `Detection could not start (${status})` }) };
      return { statusCode: 200, headers, body: JSON.stringify({ jobId }) };
    }

    const parsed = await detectCore(input, apiKey, admin, { engine: true });
    return { statusCode: 200, headers, body: JSON.stringify(parsed) };

  } catch (err) {
    console.error("detect-hero-shots error:", err.message);
    return { statusCode: 500, headers, body: JSON.stringify({ error: err.message }) };
  }
};

exports._pixelsToFractions = pixelsToFractions; // tests
exports._detectCore = detectCore;
exports._blobStore = blobStore;

// Phase 0a (Dec 22, 2026): sign-in and ownership are checked before the handler runs. See lib/guard.js.
exports.handler = require("./lib/guard").protect(exports.handler);
