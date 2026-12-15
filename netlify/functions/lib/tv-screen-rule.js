// Television screen rule (Dec 13, 2026). Appended to every staging/enhancement
// prompt by stage-openai.js: new TVs are off, TVs already in the photo stay as they are.
const TV_SCREEN_RULE =
  "TELEVISION SCREENS: Any television you newly add must be powered off — a realistic dark screen with soft reflections and no picture. " +
  "Any television already visible in the source photograph must keep its screen exactly as shown (on stays on with the same picture, off stays off), " +
  "unless the instructions above explicitly ask to change that screen.";

// Hero Shots (Dec 15, 2026, Sam): the whole prompt is "duplicate this image exactly", so no television wording is added.
const withTvRule = (prompt, kind) => kind === "hero" ? prompt : `${prompt}\n\n${TV_SCREEN_RULE}`;

module.exports = { TV_SCREEN_RULE, withTvRule };
