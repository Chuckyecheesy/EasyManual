# EasyManual

**EasyManual** is an Expo (React Native) app that turns confusing instruction-manual steps into easier-to-follow stories. You choose a language, upload a photo of the relevant manual page, describe where you are stuck, and the app uses AI to produce structured guidance. In **storyline** mode it is built as a **two-panel comic storyboard** (a “stuck” beat and a “fix” beat grounded in what the manual shows), then **refined** into step-by-step narrator copy and a deeper **“why this thought process works”** section so the logic behind the strip is easy to follow—not just the punchline.

## What you do in the app

1. **Pick a language**  
   Tap one of the language chips (English, Spanish, French, or Japanese). All generated text—titles, captions, walkthrough lines, and “why this works” explanations—is produced in that language.

2. **Choose a mode** (header toggle)  
   - **Comic / storyline** — Builds a **stuck → unstuck** storyline from your manual image and query.  
   - **Stuck solver** — Focuses on a **targeted fix** for the exact problem you describe.

3. **Start a run**  
   Tap **CREATE STORYLINE** or **SOLVE PROBLEM**, then in the modal:  
   - **Upload a photo** of the manual (the part that matters for your question).  
   - **Type a short query**—e.g. which step confuses you, what part is unclear, or a specific “how do I…?” question.

4. **Read the result**  
   - **Storyline mode** shows a **caption** for the strip, your **uploaded manual photo** as the main visual anchor, and:  
     - **Step-by-step narrator lines** — what happens in the comic in order (stuck beat, then fix), in your language, tied to the model’s panel scenes and dialogue.  
     - **Why this thought process works** — an in-depth explanation of the reasoning so you understand *why* the “stuck → action” sequence matches the manual.  
     - If refinement does not return usable copy, you may see the raw **two-panel storyboard** text (scene + dialogue) instead.  
   - **Stuck mode** shows **concrete instructions** plus an optional **“Why should I do this?”** explanation per item.

Without an uploaded image, you can still try the bundled demo images by mentioning **Step 1** or **Step 2** in your query (see project images `step1stuck.jpeg` / `step2.jpeg`).

## How it works (under the hood)

- The app opens a **Backboard** conversation thread and sends your manual image plus prompt to **vision-capable models** (configured in `src/config.js`, e.g. Gemini / GPT‑4o for understanding the page).
- Returned content is parsed as structured JSON (panels / steps). A second pass **refines copy** for clarity in your selected language (Bedrock / Claude and fallback Gemini paths in config).
- **Web builds** call a **local proxy** (`proxy-server.js`) so the browser can reach Backboard with the API key safely; native builds can talk to Backboard directly.

## Running on localhost

### Prerequisites

- **Node.js** (LTS recommended) and npm  
- A **Backboard** account and API key ([Backboard](https://app.backboard.io/))

### 1. Install dependencies

From the project root (`instructionmanual/`):

```bash
npm install
```

### 2. Environment variables

Create a **`.env`** file in the project root (same folder as `package.json`). The **proxy** and **Expo** both read it: `proxy-server.js` loads `.env` on startup; Expo embeds `EXPO_PUBLIC_*` variables when you run the dev server.

**Required for any run that talks to Backboard**

| Variable | Purpose |
|----------|---------|
| `EXPO_PUBLIC_BACKBOARD_API_KEY` | Sent to Backboard as `X-API-Key` (via the proxy on web, or directly on native). |

**Required for Expo web**

| Variable | Purpose |
|----------|---------|
| `EXPO_PUBLIC_BACKBOARD_PROXY_URL` | Base URL of the local proxy **including `/api`**, e.g. `http://localhost:8788/api`. The web app posts to `${this}/threads/messages`. |

**Optional**

| Variable | Purpose |
|----------|---------|
| `EXPO_PUBLIC_BACKBOARD_API_BASE` | Backboard REST root (default `https://app.backboard.io/api`). |
| `BACKBOARD_PROXY_PORT` | If set, the proxy listens on this port (overrides parsing `EXPO_PUBLIC_BACKBOARD_PROXY_URL`). |
| Vision / Bedrock / image model overrides | See `src/config.js`. |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | Only if you use `POST /api/cf/image` on the proxy for Cloudflare-generated images. |

Example **shape** (use your real key; do not commit `.env`):

```env
EXPO_PUBLIC_BACKBOARD_API_KEY=your_backboard_key_here
EXPO_PUBLIC_BACKBOARD_PROXY_URL=http://localhost:8788/api
```

Keep **`EXPO_PUBLIC_BACKBOARD_PROXY_URL`** in sync with the port the proxy actually uses (default **8788**). If you change the port, update both the URL and optionally `BACKBOARD_PROXY_PORT`.

### 3. Start the local proxy server (Expo **web**)

On **web**, the browser cannot safely embed your API key in client code the same way native does, so the app talks to **`proxy-server.js`** on your machine. That server adds CORS headers and forwards requests to Backboard.

**Terminal 1 — proxy**

```bash
npm run proxy
```

You should see logs like:

- `[Proxy] Listening on http://localhost:8788`
- `[Proxy] Health check: GET http://localhost:8788/api/health`
- `[Proxy] Forwarding POST /api/threads/messages → Backboard`

Quick check:

```bash
curl -s http://localhost:8788/api/health
```

Expect JSON with `"ok": true`. If the port is busy, stop the other process or set a free port in `.env` (see table above) and restart the proxy.

**Native (iOS / Android simulators or devices)** — the app uses `EXPO_PUBLIC_BACKBOARD_API_BASE` and sends `X-API-Key` from the client. You can still run the proxy for debugging, but it is not required for native unless you point the app at the proxy URL.

### 4. Start the Expo app on localhost

**Terminal 2 — Expo**

```bash
npm start
```

Then:

- **Web** — press `w` in the terminal, or open the URL Expo prints (often `http://localhost:8081` or similar). **Start the proxy first** so API calls from the browser succeed.  
- **iOS** — press `i` (Simulator) or scan the QR code in Expo Go.  
- **Android** — press `a` or use Expo Go.

If the UI says it cannot reach the Backboard proxy, confirm **`npm run proxy`** is running, **`EXPO_PUBLIC_BACKBOARD_PROXY_URL`** matches the proxy host and port, and restart **`npm start`** after editing `.env` so Expo picks up new `EXPO_PUBLIC_*` values.

### 5. Typical local workflow (web)

1. `npm run proxy` — leave running.  
2. `npm start` — press `w` for web.  
3. Use the app (language → upload → query → submit).

Scripts reference:

| Script | Command |
|--------|---------|
| Dev server | `npm start` (Expo) |
| Proxy | `npm run proxy` (`node proxy-server.js`) |
| Platform shortcuts | `npm run web`, `npm run ios`, `npm run android` |

## Project layout (high level)

| Path | Role |
|------|------|
| `App.js` | UI: language, modes, upload/query modal, results |
| `src/services/backboard.js` | Backboard API client, vision uploads, story/refine calls |
| `src/config.js` | Env-driven endpoints and model names |
| `proxy-server.js` | Local CORS + API-key forwarding for web |

---

*EasyManual is built to make dense manuals feel like a short, explained comic-style narrative—so the **logic** behind each step is as clear as the **words** on the page.*
