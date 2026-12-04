import json, os, sys
P = sys.argv[1]
C = os.path.join(P, "compositions")

FONTS = """
    @font-face { font-family: "DM Sans"; font-weight: 100 1000; font-style: normal; src: url("assets/fonts/DMSans.woff2") format("woff2"); }
    @font-face { font-family: "Cormorant Garamond"; font-weight: 500; font-style: normal; src: url("assets/fonts/CormorantGaramond-500.woff2") format("woff2"); }
    @font-face { font-family: "Cormorant Garamond"; font-weight: 500; font-style: italic; src: url("assets/fonts/CormorantGaramond-500i.woff2") format("woff2"); }"""

BASE = """
    #root { position: absolute; inset: 0; overflow: hidden; }
    .eyebrow { position: absolute; left: 192px; width: 696px; top: 300px; height: 52px; display: flex; align-items: center; justify-content: center; gap: 14px;
      font-family: "DM Sans", sans-serif; font-weight: 700; font-size: 30px; letter-spacing: 0.14em; text-transform: uppercase; color: #d4b87a; text-align: center; white-space: nowrap; }
    .eyebrow .rule { display: inline-block; width: 34px; height: 2px; background: #b8975a; }
    .card { position: absolute; left: 197px; top: 600px; width: 686px; height: 1220px; object-fit: cover; border-radius: 30px;
      border: 2px solid rgba(212, 184, 122, 0.55); box-shadow: 0 30px 80px rgba(0, 0, 0, 0.55); background: #0e0c0a; }
    .chip { position: absolute; left: 225px; top: 626px; padding: 9px 16px; border-radius: 4px; font-family: "DM Sans", sans-serif; font-weight: 700;
      font-size: 28px; letter-spacing: 0.06em; text-transform: uppercase; background: rgba(26, 23, 20, 0.86); color: #f7f4ef; border: 1px solid rgba(212, 184, 122, 0.6); }
    .chip.gold { background: #b8975a; color: #1a1714; border-color: #b8975a; }"""

def scene(cid, css, body, js, extra_root_attrs=""):
    return f"""<template>
  <style>{FONTS}{BASE}
{css}
  </style>
  <div id="root" data-composition-id="{cid}" data-width="1080" data-height="1920"{extra_root_attrs}>
{body}
  </div>
  <script>
    const tl = gsap.timeline({{ paused: true }});
{js}
    window.__timelines["{cid}"] = tl;
  </script>
</template>
"""

def vid(id_, src, start, dur, media, z, audio=False, vol=0.19, track=1):
    a = f'data-has-audio="true" data-volume="{vol}"' if audio else 'muted'
    return (f'    <video id="{id_}" class="clip card" src="{src}" data-start="{start}" data-duration="{dur}" '
            f'data-media-start="{media}" data-track-index="{track}" {a} playsinline style="z-index: {z}"></video>')

def fade_in(sel, t, d=0.22):
    return f'    tl.fromTo("{sel}", {{ opacity: 0 }}, {{ opacity: 1, duration: {d}, ease: "power2.out" }}, {t});'

def eyebrow(id_, text, start, dur, track=2):
    return (f'    <div id="{id_}" class="clip eyebrow" data-start="{start}" data-duration="{dur}" data-track-index="{track}" style="z-index: 10">'
            f'<span class="rule"></span><span>{text}</span><span class="rule"></span></div>')

# ---------------- hook (0-6) ----------------
css = """    #hk-q { position: absolute; left: 150px; width: 780px; top: 286px; height: 80px; text-align: center; font-family: "Cormorant Garamond", serif;
      font-style: italic; font-weight: 500; font-size: 62px; line-height: 80px; color: #d4b87a; white-space: nowrap; z-index: 10; }"""
body = "\n".join([
  '    <div id="hk-q" class="clip" data-start="0" data-duration="6" data-track-index="2">What will you share this week?</div>',
  vid("hk-lmi", "assets/video/lmi-lincoln.mp4", 0, 3.0, 0, 2),
  vid("hk-wlwm", "assets/video/why-list-with-me.mp4", 3.0, 3.0, 13.5, 3),
])
js = "\n".join(["    // hard cut"])
open(os.path.join(C, "hook.html"), "w").write(scene("hook", css, body, js))

# ---------------- market (6-14) ----------------
body = "\n".join([
  eyebrow("mk-eyebrow", "Local Market Insider", 0, 8),
  vid("mk-stat", "assets/video/lmi-lincoln.mp4", 0, 6.3, 22.3, 2),
  vid("mk-take", "assets/video/lmi-lincoln.mp4", 6.3, 1.7, 50.2, 3),
])
js = "\n".join([fade_in("#mk-eyebrow", 0, 0.3), "    // hard cut"])
open(os.path.join(C, "market.html"), "w").write(scene("market", "", body, js))

# ---------------- branding (14-21.6) ----------------
body = "\n".join([
  eyebrow("br-eyebrow", "Agent Marketing &amp; Branding Reels", 0, 7.6),
  vid("br-how", "assets/video/meet-your-agent-how.mp4", 0, 4.2, 13.9, 2),
  vid("br-wlwm", "assets/video/why-list-with-me.mp4", 4.2, 3.4, 23.5, 3),
])
js = "\n".join([fade_in("#br-eyebrow", 0, 0.3), "    // hard cut"])
css = "    #br-eyebrow { font-size: 28px; letter-spacing: 0.06em; gap: 10px; } #br-eyebrow .rule { width: 18px; }"
open(os.path.join(C, "branding.html"), "w").write(scene("branding", css, body, js))

# ---------------- listing (21.6-30.6) ----------------
css = """    #ls-eyebrow .on { color: #d4b87a; } #ls-eyebrow .off { color: rgba(212, 184, 122, 0.38); }
    #ls-eyebrow .arrow { color: #b8975a; }
    .photo { position: absolute; left: 197px; width: 686px; height: 600px; overflow: hidden; border-radius: 22px;
      border: 2px solid rgba(212, 184, 122, 0.55); box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5); background: #0e0c0a; }
    .photo img { position: absolute; left: 0; top: 0; width: 100%; height: 100%; object-fit: cover; }
    #ls-ph1 { top: 600px; } #ls-ph2 { top: 1220px; }
    #ls-ph1 .chip, #ls-ph2 .chip { left: 24px; top: 24px; }"""
body = "\n".join([
  '    <div id="ls-eyebrow" class="clip eyebrow" data-start="0" data-duration="9" data-track-index="2" style="z-index: 10; font-size: 28px; letter-spacing: 0.06em;">'
  '<span id="ls-a">Listing Reels</span><span class="arrow">&#8594;</span><span id="ls-b">PRO Plus Video</span></div>',
  '    <div id="ls-ph1" class="clip photo" data-start="0" data-duration="3" data-track-index="1" style="z-index: 2"><img id="ls-ph1-img" src="assets/img/photo-porch.jpg" alt="" /><div class="chip">Listing photos</div></div>',
  '    <div id="ls-ph2" class="clip photo" data-start="0.7" data-duration="2.3" data-track-index="3" style="z-index: 3"><img id="ls-ph2-img" src="assets/img/photo-kitchen.jpg" alt="" /></div>',
  vid("ls-reel", "assets/video/open-house-reel.mp4", 3.0, 3.0, 3.9, 4),
  '    <div id="ls-reel-chip" class="clip chip" data-start="3" data-duration="3" data-track-index="2" style="z-index: 6">Listing Reel</div>',
  vid("ls-pp", "assets/video/pro-plus-201-bent-tree.mp4", 6.0, 3.0, 1.6, 5),
  '    <div id="ls-pp-chip" class="clip chip gold" data-start="6" data-duration="3" data-track-index="2" style="z-index: 6">PRO Plus Video</div>',
])
js = "\n".join([
  fade_in("#ls-eyebrow", 0, 0.3),
  '    tl.set("#ls-a", { color: "#d4b87a" }, 0); tl.set("#ls-b", { color: "rgba(212,184,122,0.38)" }, 0);',
  '    tl.to("#ls-a", { color: "rgba(212,184,122,0.38)", duration: 0.3 }, 6.0); tl.to("#ls-b", { color: "#d4b87a", duration: 0.3 }, 6.0);',
  '    tl.fromTo("#ls-ph1-img", { scale: 1.0 }, { scale: 1.08, duration: 3, ease: "none" }, 0);',
  '    tl.fromTo("#ls-ph2-img", { scale: 1.08, yPercent: 0 }, { scale: 1.0, yPercent: 0, duration: 2.3, ease: "none" }, 0.7);',
  fade_in("#ls-ph2", 0.7, 0.25),
  "    // hard cut",
  "    // hard cut",
])
open(os.path.join(C, "listing.html"), "w").write(scene("listing", css, body, js))

# ---------------- staging (30.6-36.8) ----------------
css = """    .pair { position: absolute; left: 120px; width: 840px; height: 560px; overflow: hidden; border-radius: 22px;
      border: 2px solid rgba(212, 184, 122, 0.55); box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5); background: #0e0c0a; }
    .pair img { position: absolute; left: 0; top: 0; width: 100%; height: 100%; object-fit: cover; }
    #st-orig { top: 600px; } #st-staged { top: 1176px; }
    .pair .chip { left: 22px; top: 20px; }"""
body = "\n".join([
  eyebrow("st-eyebrow", "Original &#183; Virtually Staged", 0, 6.2),
  '    <div id="st-orig" class="clip pair" data-start="0" data-duration="6.2" data-track-index="1" style="z-index: 2"><img id="st-orig-img" src="assets/img/suite-original.jpg" alt="Original" /><div class="chip">Original</div></div>',
  '    <div id="st-staged" class="clip pair" data-start="0.9" data-duration="5.3" data-track-index="3" style="z-index: 3"><div id="st-wipe" style="position:absolute;inset:0"><img id="st-staged-img" src="assets/img/suite-staged.jpg" alt="Virtually Staged" /></div><div id="st-staged-chip" class="chip gold">Virtually Staged</div></div>',
])
js = "\n".join([
  fade_in("#st-eyebrow", 0, 0.3),
  '    tl.fromTo("#st-orig-img", { scale: 1.0 }, { scale: 1.04, duration: 6.2, ease: "none" }, 0);',
  '    tl.fromTo("#st-wipe", { clipPath: "inset(0% 100% 0% 0%)" }, { clipPath: "inset(0% 0% 0% 0%)", duration: 0.9, ease: "power3.inOut" }, 0.9);',
  '    tl.fromTo("#st-staged-img", { scale: 1.04 }, { scale: 1.0, duration: 5.3, ease: "none" }, 0.9);',
  '    tl.fromTo("#st-staged-chip", { opacity: 0 }, { opacity: 1, duration: 0.25 }, 1.6);',
])
open(os.path.join(C, "staging.html"), "w").write(scene("staging", css, body, js))

# ---------------- close (36.8-45) ----------------
vars_ = ' data-composition-variables=\'[{"id":"ctaText","type":"string","label":"CTA (smartstagepro.com hero button)","default":"Start Creating Now"},{"id":"ctaUrl","type":"string","label":"URL","default":"smartstagepro.com"},{"id":"brandLine","type":"string","label":"Brand line","default":"SSP PRO Plus"},{"id":"brandSub","type":"string","label":"Sub line","default":"Marketing for agents, brokers, and teams"}]\''
css = """    #cl-still { position: absolute; left: 197px; top: 600px; width: 686px; height: 1220px; overflow: hidden; border-radius: 30px;
      border: 2px solid rgba(212, 184, 122, 0.55); background: #0e0c0a; }
    #cl-still img { position: absolute; left: 0; top: 0; width: 100%; height: 100%; object-fit: cover; }
    #cl-end { position: absolute; inset: 0; background: #1a1714; }
    #cl-glow { position: absolute; inset: 0; background: radial-gradient(ellipse 760px 620px at 50% 46%, rgba(184, 151, 90, 0.20), rgba(26, 23, 20, 0) 70%); }
    #cl-logo { position: absolute; left: 307px; top: 590px; width: 466px; height: 311px; object-fit: contain; }
    #cl-brand { position: absolute; left: 120px; width: 840px; top: 912px; height: 92px; text-align: center; font-family: "Cormorant Garamond", serif;
      font-weight: 500; font-size: 84px; line-height: 92px; color: #fdfbf7; }
    #cl-brand em { font-style: italic; color: #d4b87a; }
    #cl-sub { position: absolute; left: 120px; width: 840px; top: 1010px; height: 40px; text-align: center; font-family: "DM Sans", sans-serif;
      font-weight: 400; font-size: 30px; line-height: 40px; color: #c8bfb0; }
    #cl-btn { position: absolute; left: 330px; width: 420px; top: 1076px; height: 88px; border-radius: 4px; background: #b8975a; color: #1a1714;
      font-family: "DM Sans", sans-serif; font-weight: 700; font-size: 36px; line-height: 88px; text-align: center; }
    #cl-url { position: absolute; left: 120px; width: 840px; top: 1180px; height: 40px; text-align: center; font-family: "DM Sans", sans-serif;
      font-weight: 700; font-size: 28px; letter-spacing: 0.08em; line-height: 40px; color: #d4b87a; }"""
body = "\n".join([
  eyebrow("cl-eyebrow", "Market &#183; Branding &#183; Listings", 0, 5.2),
  vid("cl-f1", "assets/video/lmi-lincoln.mp4", 0, 1.3, 24.0, 2, audio=False),
  vid("cl-f2", "assets/video/meet-your-agent-how.mp4", 1.3, 1.3, 14.6, 3, audio=False),
  vid("cl-f3", "assets/video/open-house-reel.mp4", 2.6, 1.3, 9.5, 4, audio=False),
  '    <div id="cl-still" class="clip" data-start="3.9" data-duration="1.3" data-track-index="1" style="z-index: 5"><img id="cl-still-img" src="assets/img/suite-staged.jpg" alt="" /><div class="chip gold" style="left: 26px; top: 26px;">Virtually Staged</div></div>',
  '    <div id="cl-end" class="clip" data-start="4.9" data-duration="3.3" data-track-index="3" style="z-index: 8">',
  '      <div id="cl-glow"></div>',
  '      <img id="cl-logo" src="assets/img/ssp-logo.png" alt="Smart Stage PRO" />',
  '      <div id="cl-brand" data-var-text="brandLine">SSP PRO Plus</div>',
  '      <div id="cl-sub" data-var-text="brandSub">Marketing for agents, brokers, and teams</div>',
  '      <div id="cl-btn" data-var-text="ctaText">Start Creating Now</div>',
  '      <div id="cl-url" data-var-text="ctaUrl">smartstagepro.com</div>',
  '    </div>',
])
js = "\n".join([
  fade_in("#cl-eyebrow", 0, 0.25),
  '    tl.fromTo("#cl-still-img", { scale: 1.12 }, { scale: 1.0, duration: 1.3, ease: "power2.out" }, 3.9);',
  '    tl.fromTo("#cl-end", { opacity: 0 }, { opacity: 1, duration: 0.3, ease: "power2.out" }, 4.9);',
  '    tl.fromTo("#cl-logo", { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.45, ease: "power3.out" }, 4.95);',
  '    tl.fromTo("#cl-brand", { opacity: 0, y: 18 }, { opacity: 1, y: 0, duration: 0.4, ease: "power3.out" }, 5.05);',
  '    tl.fromTo("#cl-sub", { opacity: 0 }, { opacity: 1, duration: 0.35 }, 5.12);',
  '    tl.fromTo("#cl-btn", { opacity: 0, scale: 0.94 }, { opacity: 1, scale: 1, duration: 0.35, ease: "back.out(1.6)" }, 5.15);',
  '    tl.fromTo("#cl-url", { opacity: 0 }, { opacity: 1, duration: 0.3 }, 5.18);',
  '    tl.set({}, {}, 8.2);',
])
open(os.path.join(C, "close.html"), "w").write(scene("close", css, body, js, vars_))

# ---------------- captions ----------------
offs = {"s1": 0.15, "s2": 6.2, "s3": 14.1, "s4": 21.9, "s5": 30.9, "s6": 36.9}
GROUPS = {
 "s1": ["What do you share", "when you don't have a new listing?", "Start with what your clients", "are already asking."],
 "s2": ["With Local Market Insider,", "turn local market data", "into a short video", "that explains what's happening", "and why it matters."],
 "s3": ["Create branding reels", "that introduce your team,", "answer common questions,", "and show sellers", "what it's like to work with you."],
 "s4": ["When you have a property to promote,", "turn your listing photos", "into a social reel", "or give buyers a closer look", "with PRO Plus Video."],
 "s5": ["And when a room needs help", "telling the story,", "virtual staging is built in."],
 "s6": ["SSP PRO Plus.", "One marketing platform", "for agents, brokers, and teams.", "See what you can create this week."],
}
groups = []
for s, off in offs.items():
    words = json.load(open(os.path.join(P, f"assets/voice/{s}.words.json")))["words"]
    i = 0
    for g in GROUPS[s]:
        n = len(g.split())
        seg = words[i:i+n]
        assert " ".join(w["text"] for w in seg) == g, (g, [w["text"] for w in seg])
        groups.append((off + seg[0]["start"], off + seg[-1]["end"], g)); i += n
    assert i == len(words), s
# merge single-word groups into the previous when tight
out = []
for g in groups:
    if out and len(g[2].split()) == 1 and g[0] - out[-1][1] < 0.3:
        out[-1] = (out[-1][0], g[1], out[-1][2] + " " + g[2])
    else:
        out.append(g)
els, js = [], []
for i, (a, b, t) in enumerate(out):
    a0 = max(0.15, round(a - 0.05, 2))
    nxt_start = out[i + 1][0] - 0.05 if i + 1 < len(out) else 45
    b1 = round(min(b + 0.35, nxt_start, 44.95), 2)
    els.append(f'    <div id="cap-{i}" class="cap"><span>{t}</span></div>')
    js.append(f'    tl.fromTo("#cap-{i}", {{ opacity: 0, y: 10 }}, {{ opacity: 1, y: 0, duration: 0.14, ease: "power2.out" }}, {a0});')
    js.append(f'    tl.to("#cap-{i}", {{ opacity: 0, duration: 0.1, ease: "power2.in" }}, {round(b1 - 0.1, 2)});')
    js.append(f'    tl.set("#cap-{i}", {{ opacity: 0, visibility: "hidden" }}, {b1});')
css = """    .cap { position: absolute; left: 192px; width: 696px; top: 372px; height: 196px; display: flex; align-items: center; justify-content: center;
      text-align: center; font-family: "DM Sans", sans-serif; font-weight: 700; font-size: 50px; line-height: 62px; color: #fdfbf7; opacity: 0; overflow: visible; }
    .cap span { text-wrap: balance; max-width: 696px; }"""
cap = f"""<template>
  <style>{FONTS}
    #root {{ position: absolute; inset: 0; pointer-events: none; }}
{css}
  </style>
  <div id="root" data-composition-id="captions" data-width="1080" data-height="1920">
{chr(10).join(els)}
  </div>
  <script>
    const tl = gsap.timeline({{ paused: true }});
{chr(10).join(js)}
    tl.set({{}}, {{}}, 45);
    window.__timelines["captions"] = tl;
  </script>
</template>
"""
open(os.path.join(C, "captions.html"), "w").write(cap)
for a, b, t in out: print(f"{a:6.2f}-{b:6.2f} {t}")
