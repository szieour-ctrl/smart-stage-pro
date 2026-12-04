#!/usr/bin/env node
// Narration for HyperFrames videos in your own ElevenLabs voice (IVC or PVC), on the model in voice.json (Eleven v4).
//
//   npm run narrate -- --id intro-1 --text "Your listing, staged before the first showing."
//   npm run narrate -- --script narration.json        # [{ "id": "intro-1", "text": "..." }, ...]
//   options: --voice <name in voice.json "voices", e.g. ivc, or a voice_id>  --model <model_id>  --project <dir>  --force
//
// For each line it writes:
//   assets/voice/<id>.mp3          the narration
//   assets/voice/<id>.words.json   { text, model_id, voice_id, duration_s, words: [{ text, start, end }] }  (for captions and ducking)
// A line whose files already exist with the same text, voice and model is skipped (no credits spent) unless --force.
//
// The key: $ELEVENLABS_API_KEY. In a Claude cloud session the key is saved on the environment and the network proxy adds it
// to every request to api.elevenlabs.io, so no variable is needed there.
//
// Uses POST /v1/text-to-speech/{voice_id}/with-timestamps, the same call the Agent Marketing narration makes, and the same
// word-timing code (netlify/functions/lib/agent-marketing-timing-lib.js). [audio tags] in a line are performed, not spoken.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Node's built-in fetch ignores HTTPS_PROXY unless NODE_USE_ENV_PROXY is set at startup (Node >= 22.21): restart with it.
if ((process.env.HTTPS_PROXY || process.env.https_proxy) && !process.env.NODE_USE_ENV_PROXY) {
  const r = spawnSync(process.execPath, process.argv.slice(1), { stdio: "inherit", env: { ...process.env, NODE_USE_ENV_PROXY: "1" } });
  process.exit(r.status ?? 1);
}

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const timing = require(join(here, "../../netlify/functions/lib/agent-marketing-timing-lib.js"));

function args(argv) {
  const out = { force: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--force") out.force = true;
    else if (a.startsWith("--")) out[a.slice(2)] = argv[++i];
    else throw new Error(`Unexpected argument: ${a}`);
  }
  return out;
}

function fail(msg) {
  console.error(`narrate: ${msg}`);
  process.exit(1);
}

const opt = args(process.argv.slice(2));
const project = resolve(opt.project || join(here, ".."));
const configPath = join(project, "voice.json");
if (!existsSync(configPath)) fail(`no voice.json in ${project}`);
const config = JSON.parse(readFileSync(configPath, "utf8"));
const voiceId = (config.voices && config.voices[opt.voice]) || opt.voice || config.voice_id;
const modelId = opt.model || config.model_id || "eleven_v4";
if (!voiceId) fail("voice.json has no voice_id. Put your ElevenLabs voice ID there (Voices → My Voices → the voice → copy ID).");

const remote = process.env.CLAUDE_CODE_REMOTE === "true";
const apiKey = process.env.ELEVENLABS_API_KEY || (remote ? "proxy-injected" : "");
if (!apiKey) fail("set ELEVENLABS_API_KEY (export it in your shell profile).");

let lines;
if (opt.script) lines = JSON.parse(readFileSync(resolve(opt.script), "utf8"));
else if (opt.text) lines = [{ id: opt.id || "narration", text: opt.text }];
else fail('give --text "..." (with --id) or --script lines.json');
if (!Array.isArray(lines) || !lines.length) fail("no lines to narrate");

const outDir = join(project, "assets/voice");
mkdirSync(outDir, { recursive: true });

function mp3Duration(file) {
  const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf8" });
  const d = parseFloat(r.stdout);
  return Number.isFinite(d) ? Math.round(d * 1000) / 1000 : null;
}

let failed = 0;
for (const line of lines) {
  const id = String(line.id || "");
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) { console.error(`✗ "${id}": an id is letters, digits, - and _ only`); failed++; continue; }
  const text = String(line.text || "").trim();
  if (!text) { console.error(`✗ ${id}: no text`); failed++; continue; }
  const mp3 = join(outDir, `${id}.mp3`), meta = join(outDir, `${id}.words.json`);

  if (!opt.force && existsSync(mp3) && existsSync(meta)) {
    const prev = JSON.parse(readFileSync(meta, "utf8"));
    if (prev.text === text && prev.voice_id === voiceId && prev.model_id === modelId) { console.log(`= ${id}: unchanged, kept`); continue; }
  }

  const body = timing.buildRequest(text, { modelId, speed: line.speed ?? config.speed });
  if (config.voice_settings) body.voice_settings = { ...config.voice_settings, ...(body.voice_settings || {}) };
  if (config.language_code) body.language_code = config.language_code;
  const fmt = config.output_format || "mp3_44100_128";

  const res = await fetch(`https://api.elevenlabs.io${timing.endpointPath(voiceId)}?output_format=${encodeURIComponent(fmt)}`, {
    method: "POST",
    headers: { "xi-api-key": apiKey, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
  });
  const raw = await res.text();
  if (!res.ok) {
    let why = raw.slice(0, 400);
    try { const j = JSON.parse(raw); why = j.detail?.message || j.detail || why; } catch {}
    console.error(`✗ ${id}: ElevenLabs answered ${res.status}: ${typeof why === "string" ? why : JSON.stringify(why)}`);
    failed++;
    continue;
  }
  const data = JSON.parse(raw);
  writeFileSync(mp3, Buffer.from(data.audio_base64, "base64"));
  const duration = mp3Duration(mp3);
  const check = timing.checkAlignment(data.alignment, text, duration);
  const words = timing.wordsFromAlignment(data.alignment).map((w) => ({ text: w.text, start: +w.start.toFixed(3), end: +w.end.toFixed(3) }));
  writeFileSync(meta, JSON.stringify({ text, model_id: modelId, voice_id: voiceId, duration_s: duration, words }, null, 2) + "\n");
  console.log(`✓ ${id}: assets/voice/${id}.mp3 (${duration ?? "?"} s, ${words.length} words)${check.ok ? "" : ` — timing warnings: ${check.problems.join("; ")}`}`);
}
process.exit(failed ? 1 : 0);
