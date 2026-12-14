// Television screen rule (Dec 13, 2026). Appended to every staging/enhancement
// prompt by stage-openai.js: new TVs are off, TVs already in the photo stay as they are.
const TV_SCREEN_RULE =
  "TELEVISION SCREENS: Any television you newly add must be powered off — a realistic dark screen with soft reflections and no picture. " +
  "Any television already visible in the source photograph must keep its screen exactly as shown (on stays on with the same picture, off stays off), " +
  "unless the instructions above explicitly ask to change that screen.";

// Hero Shots add nothing to the room, so their wording never mentions adding a television.
const HERO_TV_RULE =
  "TELEVISION SCREENS: Keep every television screen exactly as shown in the source photograph (on stays on with the same picture, off stays off).";

const withTvRule = (prompt, kind) => `${prompt}\n\n${kind === "hero" ? HERO_TV_RULE : TV_SCREEN_RULE}`;

module.exports = { TV_SCREEN_RULE, HERO_TV_RULE, withTvRule };
