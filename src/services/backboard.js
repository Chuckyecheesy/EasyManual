import axios from 'axios';
import * as FileSystem from 'expo-file-system';
import { CONFIG } from '../config';

const BACKBOARD_API_KEY = CONFIG.BACKBOARD_API_KEY;
const IS_WEB = typeof window !== 'undefined' && typeof document !== 'undefined';
/** Full message URL (native): https://app.backboard.io/api/threads/messages — web uses local proxy same path. */
const BASE_URL = IS_WEB ? CONFIG.BACKBOARD_PROXY_URL : CONFIG.BACKBOARD_API_BASE;

const defaultHeaders = {
  'Content-Type': 'application/json',
  'Accept': 'application/json',
};

if (!IS_WEB) {
  defaultHeaders['X-API-Key'] = BACKBOARD_API_KEY;
}

const backboardClient = axios.create({
  baseURL: BASE_URL,
  headers: defaultHeaders,
});

const MESSAGES_PATH = '/threads/messages';

let sessionThreadId = null;
/** When Backboard returns "model not supported" for `${provider}/${model}`, skip repeating that call. */
let backboardImageModelBlockedTag = null;

function backboardImageConfigTag() {
  return `${CONFIG.BACKBOARD_IMAGE_PROVIDER}/${CONFIG.BACKBOARD_IMAGE_MODEL}`;
}

function proxyOriginFromConfig() {
  let u = (CONFIG.BACKBOARD_PROXY_URL || 'http://localhost:8788/api').replace(/\/$/, '');
  if (u.endsWith('/api')) return u.slice(0, -4);
  return u;
}

/** Cloudflare AI Flux image generation via local proxy (model defaults to @cf/black-forest-labs/flux-2-klein-9b). */
async function cloudflareComicImageViaProxy(prompt) {
  const origin = proxyOriginFromConfig();
  const url = `${origin}/api/cf/image`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: String(prompt).slice(0, 4000),
        model: '@cf/black-forest-labs/flux-2-klein-9b',
        width: 1024,
        height: 1024,
      }),
    });
    const raw = await res.text();
    let data = {};
    try {
      data = raw ? JSON.parse(raw) : {};
    } catch (_) {
      data = { error: raw };
    }
    if (!res.ok) {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn('[backboard] Cloudflare image proxy:', res.status, data?.error || String(raw).slice(0, 200));
      }
      return null;
    }
    if (typeof data.url === 'string' && (data.url.startsWith('data:image') || /^https?:\/\//.test(data.url))) {
      return data.url;
    }
    return null;
  } catch (e) {
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      console.warn('[backboard] Cloudflare image proxy fetch failed:', e?.message);
    }
    return null;
  }
}

function base64ToBlob(base64, mime = 'image/jpeg') {
  if (typeof atob === 'undefined') return null;
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/** Append vision multipart fields. Always memory off with files — Backboard often 500s with memory Auto + attachments. */
function appendVisionFormFields(formData, payload) {
  if (payload.thread_id) formData.append('thread_id', String(payload.thread_id));
  formData.append('content', String(payload.content));
  formData.append('llm_provider', String(payload.llm_provider));
  formData.append('model_name', String(payload.model_name));
  formData.append('stream', payload.stream ? 'true' : 'false');
  formData.append('memory', 'off');
  if (payload.json_output) formData.append('json_output', 'true');
}

function visionAxiosError(status, data) {
  const err = new Error(`Request failed with status ${status}`);
  err.response = { status, data };
  return err;
}

async function maybeDownscaleWebBase64(imageBase64, imageMime = 'image/jpeg') {
  if (!IS_WEB || !imageBase64 || String(imageBase64).length < 200000) return imageBase64;
  if (typeof Image === 'undefined' || typeof document === 'undefined') return imageBase64;

  try {
    const sourceMime = imageMime === 'image/png' ? 'image/jpeg' : (imageMime || 'image/jpeg');
    const dataUrl = `data:${sourceMime};base64,${imageBase64}`;
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = dataUrl;
    });

    const maxDim = 1400;
    const w = img.width || 0;
    const h = img.height || 0;
    if (!w || !h) return imageBase64;
    const scale = Math.min(1, maxDim / Math.max(w, h));
    if (scale >= 1) return imageBase64;

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return imageBase64;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const outUrl = canvas.toDataURL('image/jpeg', 0.75);
    const outBase64 = outUrl.split(',')[1];
    return outBase64 || imageBase64;
  } catch (_) {
    return imageBase64;
  }
}

/** Web: use fetch so multipart boundary/body matches browser expectations (axios + RN-web can confuse some proxies). */
async function postMessagesWithVisionWebFetch(payload, imageBase64, imageMime = 'image/jpeg') {
  const formData = new FormData();
  appendVisionFormFields(formData, payload);
  const fileName = visionUploadFilename(imageMime || 'image/jpeg');
  const blob = base64ToBlob(imageBase64, imageMime);
  if (!blob) throw new Error('Could not build image data for upload');
  formData.append('files', blob, fileName);

  const url = `${BASE_URL.replace(/\/$/, '')}${MESSAGES_PATH}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { Accept: 'application/json' },
    body: formData,
  });
  const rawText = await res.text();
  let data;
  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch {
    data = { message: rawText };
  }
  if (!res.ok) throw visionAxiosError(res.status, data);
  return { data, status: res.status };
}

/** Backboard accepts manual scans via multipart `files` (vision). Web: fetch + Blob; native: axios + temp file. */
async function postMessagesWithVision(payload, imageBase64, imageMime = 'image/jpeg') {
  if (IS_WEB) {
    return postMessagesWithVisionWebFetch(payload, imageBase64, imageMime);
  }

  const formData = new FormData();
  appendVisionFormFields(formData, payload);

  let tempPath = null;
  try {
    const fileName = visionUploadFilename(imageMime || 'image/jpeg');
    const ext = fileName.replace(/^manual\./, '');
    tempPath = `${FileSystem.cacheDirectory}bb-manual-${Date.now()}.${ext}`;
    await FileSystem.writeAsStringAsync(tempPath, imageBase64, {
      encoding: FileSystem.EncodingType.Base64,
    });
    formData.append('files', {
      uri: tempPath,
      name: fileName,
      type: imageMime || 'image/jpeg',
    });

    const headers = {
      Accept: 'application/json',
      ...(BACKBOARD_API_KEY ? { 'X-API-Key': BACKBOARD_API_KEY } : {}),
    };

    return axios.post(`${BASE_URL.replace(/\/$/, '')}${MESSAGES_PATH}`, formData, {
      headers,
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
    });
  } finally {
    if (tempPath) {
      try {
        await FileSystem.deleteAsync(tempPath, { idempotent: true });
      } catch (_) {
        /* ignore */
      }
    }
  }
}

async function postMessagesJsonOrVision(payload, imageBase64, imageMime = 'image/jpeg') {
  if (imageBase64 && String(imageBase64).length > 200) {
    let preparedImageBase64 = await maybeDownscaleWebBase64(imageBase64, imageMime);
    const runVision = (p, b64 = preparedImageBase64) => postMessagesWithVision(p, b64, imageMime);
    try {
      return await runVision(payload);
    } catch (err) {
      const status = err?.response?.status;
      if (status === 413) {
        console.warn('Vision payload too large; retrying text-only story extraction');
        return backboardClient.post(MESSAGES_PATH, payload);
      }
      if (status === 500 && payload.thread_id) {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn('[backboard] Vision HTTP 500 with thread_id; retrying without thread');
        }
        return runVision({ ...payload, thread_id: undefined });
      }
      if (
        status === 500 &&
        IS_WEB &&
        preparedImageBase64 === imageBase64 &&
        String(imageBase64).length > 120000
      ) {
        // One extra recovery path: reduce image payload and retry once.
        preparedImageBase64 = await maybeDownscaleWebBase64(imageBase64, imageMime);
        if (preparedImageBase64 !== imageBase64) {
          return runVision(payload, preparedImageBase64);
        }
      }
      throw err;
    }
  }
  return backboardClient.post(MESSAGES_PATH, payload);
}

/** Imagen / comic panel: visual style, lead character, and no on-image typography. */
const COMIC_STYLE_BLOCK = `Create a comic-style illustration.

Style: clean cartoon look, bold outlines, flat colors, minimal or no gradients — consistent character design across panels.

Character (match previous panels in the same strip): Alex, college student, hoodie, messy hair — keep the same face, outfit, and proportions unless the storyboard JSON specifies different named characters.

Hard rules: no speech bubbles, no captions, no words, letters, numbers, labels, packaging text, logos, watermarks, or any readable typography in the image.`;

const extractErrorMessage = (error) => {
  const status = error?.response?.status;
  const data = error?.response?.data;

  if (typeof data === 'string' && data.trim()) {
    let msg = data.trim();
    if (/^<\s*!DOCTYPE/i.test(msg) || /<\s*html[\s>]/i.test(msg)) {
      msg =
        status === 502 || status === 503 || status === 504
          ? 'Backboard API gateway error (temporary). Wait a moment and retry.'
          : 'API returned an HTML error page instead of JSON.';
    }
    return status ? `HTTP ${status}: ${msg}` : msg;
  }

  if (typeof data?.error === 'string' && data.error.trim()) {
    const msg = data.error.trim();
    return status ? `HTTP ${status}: ${msg}` : msg;
  }

  let detail =
    (typeof data?.detail === 'string' ? data.detail : null) ||
    (typeof data?.error?.message === 'string' ? data.error.message : null) ||
    (typeof data?.message === 'string' ? data.message : null);

  if (!detail && data != null && typeof data === 'object') {
    try {
      const s = JSON.stringify(data);
      if (s.length > 2 && s.length <= 800) detail = s;
    } catch (_) {
      /* ignore */
    }
  }

  const base = detail || error?.message || 'Unknown API error';
  if (!status) return base;
  return base.includes(`HTTP ${status}`) ? base : `HTTP ${status}: ${base}`;
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isRetryableStatus(status) {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

async function requestVisionWithRetries(payload, imageBase64, imageMime, label = 'vision') {
  let lastError = null;
  const attempts = 3;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await postMessagesJsonOrVision(payload, imageBase64, imageMime);
      if (!hasUsableAssistantContent(response?.data)) {
        throw new Error('Model returned no usable content');
      }
      return response;
    } catch (error) {
      lastError = error;
      const status = error?.response?.status;
      const retryable = isRetryableStatus(status) || !status;
      if (!retryable || attempt === attempts) break;
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn(
          `[backboard] ${label} attempt ${attempt}/${attempts} failed, retrying:`,
          extractErrorMessage(error),
        );
      }
      await wait(350 * attempt);
    }
  }
  throw lastError || new Error(`${label} failed`);
}

function fallbackStoryboardJson(targetLanguage = 'English', userHint = '') {
  const focus = userHint?.trim() || 'the key step shown in the manual';
  return JSON.stringify({
    panels: [
      {
        panel: 1,
        scene_description: `Alex tries ${focus} too quickly and misses the exact alignment shown in the manual.`,
        characters: [{ name: 'Alex', appearance: 'college student, hoodie, messy hair' }],
        dialogue: `Wait, this feels wrong.`,
        camera_angle: 'medium shot',
      },
      {
        panel: 2,
        scene_description: `Alex follows the manual step slowly, checks alignment, and completes the action cleanly.`,
        characters: [{ name: 'Alex', appearance: 'college student, hoodie, messy hair' }],
        dialogue: `Slow and careful works better.`,
        camera_angle: 'medium shot',
      },
    ],
    caption: `Retry-safe guide (${targetLanguage})`,
    successCheck: 'You can complete one step cleanly without forcing parts.',
  });
}

function fallbackSolverJson(targetLanguage = 'English') {
  return JSON.stringify([
    {
      step: 1,
      visualAction: 'Place the manual and part on a flat table with good light.',
      instruction: `In ${targetLanguage}, re-check the matching step number and part orientation before moving.`,
      why: 'Small alignment mistakes are the most common source of getting stuck.',
    },
    {
      step: 2,
      visualAction: 'Test-fit gently once, then do the same motion slowly.',
      instruction: `Move slowly and stop if you feel force is needed.`,
      why: 'Manual steps usually work with light pressure when orientation is correct.',
    },
  ]);
}

function visionUploadFilename(imageMime = 'image/jpeg') {
  if (imageMime === 'image/png') return 'manual.png';
  if (imageMime === 'image/webp') return 'manual.webp';
  return 'manual.jpg';
}

const extractThreadIdFromResponse = (payload) => {
  return payload?.thread_id || payload?.threadId || payload?.id || null;
};

const extractMessageText = (payload) => {
  if (!payload) return '';
  if (typeof payload?.content === 'string') return payload.content;
  if (Array.isArray(payload?.content)) {
    const textItem = payload.content.find((item) => typeof item?.text === 'string');
    if (textItem?.text) return textItem.text;
  }
  if (typeof payload?.message === 'string') return payload.message;
  return '';
};

const hasUsableAssistantContent = (payload) => {
  const text = extractMessageText(payload);
  return typeof text === 'string' && text.trim().length > 0;
};

const looksLikeJsonArray = (text) => {
  if (!text || typeof text !== 'string') return false;
  const trimmed = text.trim();
  return trimmed.startsWith('[') || /```json[\s\S]*\]/i.test(trimmed);
};

/** Storyboard root object `{ panels, caption, successCheck }` or a JSON array. */
const looksLikeJsonStoryboardOrArray = (text) => {
  if (!text || typeof text !== 'string') return false;
  const trimmed = text.trim();
  return (
    trimmed.startsWith('[') ||
    trimmed.startsWith('{') ||
    /```json/i.test(trimmed)
  );
};

const toDataUriIfNeeded = (value) => {
  if (!value || typeof value !== 'string') return null;
  if (value.startsWith('data:image') || value.startsWith('http://') || value.startsWith('https://')) return value;
  const cleaned = value.trim();
  if (/^[A-Za-z0-9+/=\s]+$/.test(cleaned) && cleaned.length > 100) {
    return `data:image/png;base64,${cleaned.replace(/\s/g, '')}`;
  }
  return null;
};

/** Walk parsed JSON / objects from Bedrock, OpenAI image responses, etc. */
const extractImageFromUnknown = (value, depth = 4) => {
  if (depth < 0 || value == null) return null;
  if (typeof value === 'string') {
    return toDataUriIfNeeded(value);
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = extractImageFromUnknown(item, depth - 1);
      if (found) return found;
    }
    return null;
  }
  if (typeof value !== 'object') return null;

  if (value.image_url && typeof value.image_url === 'object' && typeof value.image_url.url === 'string') {
    const u = toDataUriIfNeeded(value.image_url.url);
    if (u) return u;
  }

  if (Array.isArray(value.images) && value.images.length) {
    const first = value.images[0];
    if (typeof first === 'string') {
      const u = toDataUriIfNeeded(first);
      if (u) return u;
    }
    if (first && typeof first === 'object') {
      const u =
        toDataUriIfNeeded(first.base64 || first.bytes || first.b64_json) ||
        (typeof first.url === 'string' ? toDataUriIfNeeded(first.url) : null);
      if (u) return u;
    }
  }

  const tryKeys = [
    value.images?.[0],
    value.image,
    typeof value.image_url === 'string' ? value.image_url : null,
    value.imageUrl,
    value.url,
    value.base64,
    value.b64_json,
    value.bytes,
    value.data,
    value.output?.images?.[0],
    value.result?.images?.[0],
    value.artifacts?.[0]?.base64,
    value.artifacts?.[0]?.bytes,
  ];
  for (const candidate of tryKeys) {
    const uri = toDataUriIfNeeded(typeof candidate === 'string' ? candidate : null);
    if (uri) return uri;
    if (candidate && typeof candidate === 'object') {
      const nested =
        toDataUriIfNeeded(candidate.url || candidate.base64 || candidate.bytes || candidate.b64_json);
      if (nested) return nested;
    }
  }

  for (const v of Object.values(value)) {
    if (v && typeof v === 'object') {
      const found = extractImageFromUnknown(v, depth - 1);
      if (found) return found;
    }
    if (typeof v === 'string' && v.length > 80) {
      const found = extractImageFromUnknown(v, depth - 1);
      if (found) return found;
    }
  }
  return null;
};

/** Backboard often returns assistant payloads with `content` or `message` as a STRING (not an array). */
const extractImageFromStringField = (raw) => {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const direct = toDataUriIfNeeded(trimmed);
  if (direct) return direct;
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  if (unfenced.startsWith('{') || unfenced.startsWith('[')) {
    try {
      return extractImageFromUnknown(JSON.parse(unfenced));
    } catch (_) {
      /* not JSON */
    }
  }
  return null;
};

const extractImageFromResponse = (payload) => {
  if (!payload) return null;

  const directImage = toDataUriIfNeeded(payload?.images?.[0]);
  if (directImage) return directImage;

  if (typeof payload?.content === 'string') {
    const fromContent = extractImageFromStringField(payload.content);
    if (fromContent) return fromContent;
  }
  if (typeof payload?.message === 'string') {
    const fromMessage = extractImageFromStringField(payload.message);
    if (fromMessage) return fromMessage;
  }

  if (Array.isArray(payload?.content)) {
    for (const item of payload.content) {
      const imageValue =
        item?.image_url?.url ||
        item?.image_url ||
        item?.image ||
        item?.base64 ||
        item?.b64_json;
      const contentImage = toDataUriIfNeeded(imageValue);
      if (contentImage) return contentImage;
      if (item && typeof item === 'object') {
        const nested = extractImageFromUnknown(item);
        if (nested) return nested;
      }
    }
  }

  const flat = toDataUriIfNeeded(payload?.image || payload?.image_url || payload?.base64 || payload?.b64_json);
  if (flat) return flat;

  return extractImageFromUnknown(payload);
};

const extractImageModelError = (payload) => {
  const textCandidates = [
    typeof payload?.content === 'string' ? payload.content : '',
    typeof payload?.message === 'string' ? payload.message : '',
    typeof payload?.detail === 'string' ? payload.detail : '',
  ].filter(Boolean);
  const joined = textCandidates.join(' ');
  if (!joined) return null;
  if (/LLM Error:/i.test(joined) || /not supported/i.test(joined)) return joined.trim();
  return null;
};

const parseJsonObjectFromAssistant = (raw) => {
  if (!raw || typeof raw !== 'string') return null;
  const clean = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  const tryParse = (s) => {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  };
  let o = tryParse(clean);
  if (o && typeof o === 'object' && !Array.isArray(o)) return o;
  const m = raw.match(/\{[\s\S]*\}/);
  if (m) {
    o = tryParse(m[0]);
    if (o && typeof o === 'object' && !Array.isArray(o)) return o;
  }
  return null;
};

function normalizeNarratorStepsFromModel(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      if (item && typeof item === 'object') {
        if (typeof item.text === 'string') return item.text.trim();
        if (typeof item.step === 'string') return item.step.trim();
        if (typeof item.beat === 'string') return item.beat.trim();
      }
      return '';
    })
    .filter(Boolean);
}

function comicRefinementPrompt(draft, targetLanguage) {
  return `You simplify instructional comic copy for kids (about grade 4-5 reading level). Write in ${targetLanguage}.

Draft (JSON):
${JSON.stringify({
  panels: draft.panels,
  caption: draft.caption,
  successCheck: draft.successCheck,
  stuckAction: draft.stuckAction,
  unstuckAction: draft.unstuckAction,
})}

Return ONLY a JSON object with exactly these keys:
- "caption": very short, friendly line for the panel title.
- "successCheck": one sentence the user can use to verify they did the step right.
- "narratorSteps": array of 6-12 short strings in ${targetLanguage}, in strict time order. Each string is one narrator beat: what the main character does, thinks, or tries in the comic. Cover Panel 1 (stuck/wrong beat) first in order, then Panel 2 (correct beat). Ground every line in the draft "panels" scene_description, dialogue, camera_angle, and props—no generic filler.
- "why": 2-4 short sentences in plain language explaining why this thought process works FROM THE COMIC IMAGE itself:
  - explicitly reference visible cues in the image (part orientation, hand position, tool angle, alignment marks, step labels, arrows, or warnings if present),
  - explain how those cues support the correct action,
  - explain what mistake the stuck version makes when it ignores those cues.
No jargon, no generic advice.

JSON only, no markdown.`;
}

function mergeComicRefinementParsed(obj, draft) {
  const out = {};
  if (obj && typeof obj === 'object') {
    if (typeof obj.caption === 'string') out.caption = obj.caption.trim();
    if (typeof obj.successCheck === 'string') out.successCheck = obj.successCheck.trim();
    if (typeof obj.why === 'string') out.why = obj.why.trim();
    const narratorSteps = normalizeNarratorStepsFromModel(obj.narratorSteps);
    if (narratorSteps.length) out.narratorSteps = narratorSteps;
  }
  if (!out.narratorSteps?.length && Array.isArray(draft.panels) && draft.panels.length) {
    out.narratorSteps = draft.panels.slice(0, 2).flatMap((p, i) => {
      const n = i + 1;
      const lines = [];
      if (typeof p?.scene_description === 'string' && p.scene_description.trim()) {
        lines.push(`Panel ${n}: ${p.scene_description.trim()}`);
      }
      if (typeof p?.dialogue === 'string' && p.dialogue.trim()) {
        lines.push(`Panel ${n} (what they say): ${p.dialogue.trim()}`);
      }
      return lines;
    });
  }
  return out;
}

function comicRefinementJsonLooksUsable(obj) {
  if (!obj || typeof obj !== 'object') return false;
  if (typeof obj.caption === 'string' && obj.caption.trim()) return true;
  if (typeof obj.why === 'string' && obj.why.trim()) return true;
  if (Array.isArray(obj.narratorSteps) && obj.narratorSteps.length > 0) return true;
  return false;
}

/** Browser + Metro: always on so you can trace Bedrock → Gemini → fallback in DevTools. */
function logComicRefine(phase, payload) {
  try {
    if (payload !== undefined) {
      console.log(`[EasyManual comic-refine] ${phase}`, payload);
    } else {
      console.log(`[EasyManual comic-refine] ${phase}`);
    }
  } catch (_) {
    /* ignore */
  }
}

export const backboardService = {
  hasKey() {
    return IS_WEB ? true : !!BACKBOARD_API_KEY;
  },

  async getOrCreateThread(threadId = null) {
    if (threadId) {
      sessionThreadId = threadId;
      return { id: threadId, thread_id: threadId };
    }
    if (sessionThreadId) {
      return { id: sessionThreadId, thread_id: sessionThreadId };
    }

    let lastError = null;
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const response = await backboardClient.post('/threads/messages', {
          content: 'Initialize conversation thread.',
          llm_provider: 'openai',
          model_name: 'gpt-4o-mini',
          stream: false,
          memory: 'off',
        });
        const createdThreadId = extractThreadIdFromResponse(response.data);
        if (!createdThreadId) throw new Error('Thread ID not returned');
        sessionThreadId = createdThreadId;
        return { id: createdThreadId, thread_id: createdThreadId };
      } catch (error) {
        lastError = error;
        const st = error?.response?.status;
        const retryable = st === 502 || st === 503 || st === 504;
        if (!retryable || attempt === maxAttempts) break;
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn(`[backboard] Thread init attempt ${attempt}/${maxAttempts} failed, retrying:`, extractErrorMessage(error));
        }
        await wait(450 * attempt);
      }
    }
    throw new Error(`Backboard thread init failed: ${extractErrorMessage(lastError)}`);
  },

  async extractStuckToUnstuckStory(
    threadId,
    imageBase64,
    targetLanguage = 'English',
    userHint = '',
    imageMime = 'image/jpeg',
  ) {
    const buildPrompt = (hint) => {
      const focus = hint?.trim()
        ? `User focus — prioritize this section/step if it appears in the manual: "${hint.trim()}".`
        : `No user focus: choose the most important numbered how-to step visible (prefer Step 1 under the main procedure, e.g. "Cutting Parts" → Step 1).`;
      return `You are a comic storyboard generator. An instruction manual page image is attached — you MUST read it (text, diagrams, step numbers, section headers).

${focus}

How to read the page:
- Locate section titles (e.g. "Cutting Parts", "READ BEFORE ASSEMBLING") and numbered steps ("Step 1", "Step 2", circled numbers).
- For model kits: sprue/runner, gate, nippers, "cut a little bit away from the parts", etc. Ground the comic in what the manual literally shows for that step.

Story:
- Pick ONE specific physical step from the manual (the user's focus, or Step 1 of the best-matching section).
- Panel 1 = stuck: wrong/clumsy/unsafe way to do that same step.
- Panel 2 = unstuck: correct way matching the manual.

Output STRICT JSON only (no markdown).

Rules:
- Exactly 2 panels.
- Visually simple scenes. Same character(s) in both panels — identical names and appearance text.
- Default lead: name "Alex", appearance "college student, hoodie, messy hair" unless the manual clearly needs another role (still one consistent design).
- Dialogue: short, natural, in ${targetLanguage}, grade 4–5 (reference only for artists — no text in images).
- camera_angle: "close-up", "medium shot", "wide shot", or "over-the-shoulder".

Return ONLY this JSON shape:
{
  "panels": [
    {
      "panel": 1,
      "scene_description": "Concrete visual details tied to the manual step (props: sprue, nippers, table, etc.).",
      "characters": [ { "name": "Alex", "appearance": "college student, hoodie, messy hair" } ],
      "dialogue": "Short line.",
      "camera_angle": "medium shot"
    },
    {
      "panel": 2,
      "scene_description": "...",
      "characters": [ { "name": "Alex", "appearance": "college student, hoodie, messy hair" } ],
      "dialogue": "Short line.",
      "camera_angle": "..."
    }
  ],
  "caption": "Very short strip title naming the step (e.g. cutting safely from the sprue)",
  "successCheck": "One sentence the user can verify they followed the manual"
}`;
    };

    try {
      let response;
      try {
        response = await requestVisionWithRetries(
          {
            thread_id: threadId || sessionThreadId || undefined,
            llm_provider: 'aws',
            model_name: CONFIG.BACKBOARD_BEDROCK_TEXT_MODEL,
            stream: false,
            json_output: false,
            content: buildPrompt(userHint),
          },
          imageBase64,
          imageMime,
          'bedrock vision story extraction',
        );
      } catch (bedrockError) {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn('[backboard] Bedrock vision failed, retrying with Google:', extractErrorMessage(bedrockError));
        }
        try {
          response = await requestVisionWithRetries(
            {
              thread_id: threadId || sessionThreadId || undefined,
              llm_provider: 'google',
              model_name: CONFIG.BACKBOARD_STORY_VISION_MODEL_GOOGLE,
              stream: false,
              json_output: false,
              content: buildPrompt(userHint),
            },
            imageBase64,
            imageMime,
            'google vision story extraction',
          );
        } catch (primaryError) {
          if (typeof __DEV__ !== 'undefined' && __DEV__) {
            console.warn('[backboard] Google vision failed, retrying with OpenAI:', extractErrorMessage(primaryError));
          }
          response = await requestVisionWithRetries(
            {
              thread_id: threadId || sessionThreadId || undefined,
              llm_provider: 'openai',
              model_name: CONFIG.BACKBOARD_STORY_VISION_MODEL_OPENAI,
              stream: false,
              json_output: false,
              content: buildPrompt(userHint),
            },
            imageBase64,
            imageMime,
            'openai vision story extraction',
          );
        }
      }

      const returnedThreadId = extractThreadIdFromResponse(response.data);
      if (returnedThreadId) sessionThreadId = returnedThreadId;
      let text = extractMessageText(response.data);

      if (!looksLikeJsonStoryboardOrArray(text)) {
        const normalize = await backboardClient.post(MESSAGES_PATH, {
          thread_id: returnedThreadId || threadId || sessionThreadId || undefined,
          llm_provider: 'openai',
          model_name: 'gpt-4o-mini',
          stream: false,
          memory: 'Auto',
          json_output: true,
          content: `Convert the previous assistant response into ONLY strict JSON (one object, no markdown):
{
  "panels": [
    { "panel": 1, "scene_description": "...", "characters": [{"name":"...","appearance":"..."}], "dialogue": "...", "camera_angle": "..." },
    { "panel": 2, "scene_description": "...", "characters": [{"name":"...","appearance":"..."}], "dialogue": "...", "camera_angle": "..." }
  ],
  "caption": "...",
  "successCheck": "..."
}
Panel 1 = stuck/problem, panel 2 = fix. Ground scenes in the manual step (e.g. Cutting Parts Step 1). Prefer Alex, "college student, hoodie, messy hair". Dialogue in ${targetLanguage}.`,
        });
        const normalizedThreadId = extractThreadIdFromResponse(normalize.data);
        if (normalizedThreadId) sessionThreadId = normalizedThreadId;
        text = extractMessageText(normalize.data) || text;
      }

      return { ...response.data, content: [{ text }] };
    } catch (error) {
      const status = error?.response?.status;
      if (isRetryableStatus(status)) {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn('[backboard] Story extraction fallback engaged:', extractErrorMessage(error));
        }
        return { content: [{ text: fallbackStoryboardJson(targetLanguage, userHint) }] };
      }
      throw new Error(`Story extraction failed: ${extractErrorMessage(error)}`);
    }
  },

  async solveStuckPoint(threadId, imageBase64, stuckQuery, targetLanguage = 'English', imageMime = 'image/jpeg') {
    const buildPrompt = () => `You are an instruction helper for beginners (grade 4-5 reading level).
The manual page image is attached — read section titles, Step 1 / Step 2, and diagrams.
The user is stuck on: "${stuckQuery}".

Find the part of the manual that matches their question. Create a comic-style guidance sequence with 2 to 3 panels.
Each panel: one visible person doing one clear physical action grounded in what the manual shows.
Use simple language in ${targetLanguage}.

Return ONLY JSON array:
[{"step":1,"visualAction":"A visible person performs one clear action","instruction":"Short friendly instruction","why":"Simple reason this action helps"}]`;

    try {
      let response;
      try {
        response = await requestVisionWithRetries(
          {
            thread_id: threadId || sessionThreadId || undefined,
            llm_provider: 'aws',
            model_name: CONFIG.BACKBOARD_BEDROCK_TEXT_MODEL,
            stream: false,
            json_output: false,
            content: buildPrompt(),
          },
          imageBase64,
          imageMime,
          'bedrock vision stuck-point',
        );
      } catch (bedrockError) {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn('[backboard] Bedrock vision failed, retrying with Google:', extractErrorMessage(bedrockError));
        }
        try {
          response = await requestVisionWithRetries(
            {
              thread_id: threadId || sessionThreadId || undefined,
              llm_provider: 'google',
              model_name: CONFIG.BACKBOARD_STORY_VISION_MODEL_GOOGLE,
              stream: false,
              json_output: false,
              content: buildPrompt(),
            },
            imageBase64,
            imageMime,
            'google vision stuck-point',
          );
        } catch (primaryError) {
          if (typeof __DEV__ !== 'undefined' && __DEV__) {
            console.warn('[backboard] Google vision failed, retrying with OpenAI:', extractErrorMessage(primaryError));
          }
          response = await requestVisionWithRetries(
            {
              thread_id: threadId || sessionThreadId || undefined,
              llm_provider: 'openai',
              model_name: CONFIG.BACKBOARD_STORY_VISION_MODEL_OPENAI,
              stream: false,
              json_output: false,
              content: buildPrompt(),
            },
            imageBase64,
            imageMime,
            'openai vision stuck-point',
          );
        }
      }

      const returnedThreadId = extractThreadIdFromResponse(response.data);
      if (returnedThreadId) sessionThreadId = returnedThreadId;
      let text = extractMessageText(response.data);

      if (!looksLikeJsonArray(text)) {
        const normalize = await backboardClient.post(MESSAGES_PATH, {
          thread_id: returnedThreadId || threadId || sessionThreadId || undefined,
          llm_provider: 'openai',
          model_name: 'gpt-4o-mini',
          stream: false,
          memory: 'Auto',
          json_output: true,
          content: `Convert the previous assistant response into ONLY a JSON array with 2-3 items using this schema:
[{"step":1,"visualAction":"A visible person performs one clear action","instruction":"Short friendly instruction in ${targetLanguage}","why":"Simple reason this action helps"}]
Return JSON only.`,
        });
        const normalizedThreadId = extractThreadIdFromResponse(normalize.data);
        if (normalizedThreadId) sessionThreadId = normalizedThreadId;
        text = extractMessageText(normalize.data) || text;
      }

      return { ...response.data, content: [{ text }] };
    } catch (error) {
      const status = error?.response?.status;
      if (isRetryableStatus(status)) {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn('[backboard] Solver fallback engaged:', extractErrorMessage(error));
        }
        return { content: [{ text: fallbackSolverJson(targetLanguage) }] };
      }
      throw new Error(`Solver request failed: ${extractErrorMessage(error)}`);
    }
  },

  /**
   * Comic explanations: Bedrock (Backboard `aws`) first; fallback Gemini 2.5 Flash Lite (Backboard `google`);
   * last resort: panel text only.
   */
  async refineComicStoryCopy(threadId, draft, targetLanguage = 'English') {
    const prompt = comicRefinementPrompt(draft, targetLanguage);
    const postRefine = (llm_provider, model_name) =>
      backboardClient.post(MESSAGES_PATH, {
        thread_id: threadId || sessionThreadId || undefined,
        llm_provider,
        model_name,
        stream: false,
        memory: 'Auto',
        json_output: true,
        content: prompt,
      });

    logComicRefine('start', {
      targetLanguage,
      panelsCount: Array.isArray(draft?.panels) ? draft.panels.length : 0,
      bedrockModel: CONFIG.BACKBOARD_BEDROCK_TEXT_MODEL,
      geminiFallbackModel: CONFIG.BACKBOARD_GEMINI_COMIC_REFINE_MODEL,
    });

    let obj = null;
    let rawAssistant = '';
    try {
      const response = await postRefine('aws', CONFIG.BACKBOARD_BEDROCK_TEXT_MODEL);
      const returnedThreadId = extractThreadIdFromResponse(response.data);
      if (returnedThreadId) sessionThreadId = returnedThreadId;
      rawAssistant = extractMessageText(response.data) || '';
      obj = parseJsonObjectFromAssistant(rawAssistant);
      logComicRefine('bedrock response', {
        httpOk: true,
        assistantChars: rawAssistant.length,
        assistantPreview: rawAssistant.slice(0, 400),
        parsedKeys: obj ? Object.keys(obj) : null,
        looksUsable: comicRefinementJsonLooksUsable(obj),
      });
    } catch (error) {
      logComicRefine('bedrock error', {
        message: extractErrorMessage(error),
        status: error?.response?.status,
      });
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn('[backboard] Bedrock comic refine failed:', extractErrorMessage(error));
      }
    }

    if (comicRefinementJsonLooksUsable(obj)) {
      const merged = mergeComicRefinementParsed(obj, draft);
      logComicRefine('result source=bedrock', {
        caption: !!merged.caption,
        why: !!merged.why,
        narratorStepsCount: merged.narratorSteps?.length ?? 0,
        successCheck: !!merged.successCheck,
      });
      return merged;
    }

    logComicRefine('trying gemini fallback', { model: CONFIG.BACKBOARD_GEMINI_COMIC_REFINE_MODEL });

    try {
      const response = await postRefine('google', CONFIG.BACKBOARD_GEMINI_COMIC_REFINE_MODEL);
      const returnedThreadId = extractThreadIdFromResponse(response.data);
      if (returnedThreadId) sessionThreadId = returnedThreadId;
      rawAssistant = extractMessageText(response.data) || '';
      obj = parseJsonObjectFromAssistant(rawAssistant);
      logComicRefine('gemini response', {
        httpOk: true,
        assistantChars: rawAssistant.length,
        assistantPreview: rawAssistant.slice(0, 400),
        parsedKeys: obj ? Object.keys(obj) : null,
        looksUsable: comicRefinementJsonLooksUsable(obj),
      });
    } catch (error) {
      logComicRefine('gemini error', {
        message: extractErrorMessage(error),
        status: error?.response?.status,
      });
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn(
          '[backboard] Gemini comic refine failed:',
          CONFIG.BACKBOARD_GEMINI_COMIC_REFINE_MODEL,
          extractErrorMessage(error),
        );
      }
    }

    if (comicRefinementJsonLooksUsable(obj)) {
      const merged = mergeComicRefinementParsed(obj, draft);
      logComicRefine('result source=gemini', {
        caption: !!merged.caption,
        why: !!merged.why,
        narratorStepsCount: merged.narratorSteps?.length ?? 0,
        successCheck: !!merged.successCheck,
      });
      return merged;
    }

    logComicRefine('no usable LLM JSON — panel text fallback only', {
      draftHasPanels: Array.isArray(draft?.panels) && draft.panels.length > 0,
    });
    const merged = mergeComicRefinementParsed(null, draft);
    logComicRefine('result source=panels-only', {
      caption: !!merged.caption,
      why: !!merged.why,
      narratorStepsCount: merged.narratorSteps?.length ?? 0,
      successCheck: !!merged.successCheck,
    });
    return merged;
  },

  /**
   * Bedrock (via Backboard): simplify stuck-solver instruction and why.
   */
  async refineStuckStepCopy(threadId, draft, targetLanguage = 'English') {
    try {
      const response = await backboardClient.post('/threads/messages', {
        thread_id: threadId || sessionThreadId || undefined,
        llm_provider: 'aws',
        model_name: CONFIG.BACKBOARD_BEDROCK_TEXT_MODEL,
        stream: false,
        memory: 'Auto',
        json_output: true,
        content: `You simplify DIY / manual instructions for kids (about grade 4–5) in ${targetLanguage}.

Draft (JSON):
${JSON.stringify({
  instruction: draft.instruction,
  why: draft.why,
  visualAction: draft.visualAction,
})}

Return ONLY a JSON object with keys "instruction" and "why".
- instruction: one or two short imperative sentences.
- why: 2–3 sentences explaining why this step matters.

JSON only, no markdown.`,
      });
      const returnedThreadId = extractThreadIdFromResponse(response.data);
      if (returnedThreadId) sessionThreadId = returnedThreadId;
      const obj = parseJsonObjectFromAssistant(extractMessageText(response.data));
      if (!obj) return {};
      const out = {};
      if (typeof obj.instruction === 'string') out.instruction = obj.instruction.trim();
      if (typeof obj.why === 'string') out.why = obj.why.trim();
      return out;
    } catch (error) {
      console.warn('Bedrock stuck copy refine failed:', extractErrorMessage(error));
      return {};
    }
  },

  /**
   * Build Imagen prompt from a storyboard panel. `beat`: stuck | unstuck | neutral.
   */
  storyboardPanelToImagePrompt(panel, beat = 'neutral') {
    if (!panel || typeof panel !== 'object') return '';
    const beatHint =
      beat === 'stuck'
        ? 'Story beat: WRONG / stuck moment — hesitant body language, frustration or unsafe pose, clearly before the fix.'
        : beat === 'unstuck'
          ? 'Story beat: RIGHT / fixed moment — calm confidence, smooth correct motion, clearly after the fix.'
          : 'Story beat: clear instructional moment.';
    const chars = Array.isArray(panel.characters)
      ? panel.characters.map((c) => `${c.name}: ${c.appearance}`).join(' | ')
      : '';
    const camera = panel.camera_angle || 'medium shot';
    const scene = panel.scene_description || '';
    const mood = panel.dialogue
      ? `Acting / emotion only from this line — do not draw any words: ${panel.dialogue}`
      : '';
    return `${COMIC_STYLE_BLOCK}

${beatHint}

Camera: ${camera}
Scene: ${scene}
Characters (match storyboard exactly; same look as other panels in this strip): ${chars || 'Alex: college student, hoodie, messy hair'}
${mood}

Figure large in frame (head to feet when possible). One clear focal scene, visually simple background.`;
  },

  /** Comic panels: generate with Cloudflare Flux (@cf/black-forest-labs/flux-2-klein-9b) via local proxy. */
  async generateComicPanelImage(threadId, promptInput, beat = 'neutral') {
    const beatHint =
      beat === 'stuck'
        ? 'This is the WRONG moment: hesitant body language, confused or strained face, awkward or unsafe pose — clearly the mistake.'
        : beat === 'unstuck'
          ? 'This is the RIGHT moment: calm focus or a small smile, smooth confident motion, correct posture — clearly the successful fix.'
          : 'Clear, confident instructional moment.';

    const prompt =
      beat === null || beat === undefined
        ? promptInput
        : `${COMIC_STYLE_BLOCK}

Camera: medium shot unless the action needs otherwise.
${beatHint}

Action to depict: ${promptInput}

One person in scene unless the action requires a prop only; Alex, college student, hoodie, messy hair when a person appears.`;

    const cfImage = await cloudflareComicImageViaProxy(prompt);
    if (cfImage) return cfImage;
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      console.warn(
        '[Comic] Cloudflare Flux image generation failed; OpenAI fallback is disabled by configuration.',
      );
    }
    return null;
  },

  clearSession() {
    sessionThreadId = null;
    backboardImageModelBlockedTag = null;
  },
};
