const http = require('http');
const fs = require('fs');
const path = require('path');

function backboardMessagesUrl() {
  const base = (
    process.env.EXPO_PUBLIC_BACKBOARD_API_BASE ||
    'https://app.backboard.io/api'
  ).replace(/\/$/, '');
  return `${base}/threads/messages`;
}

function loadEnvFile() {
  const envPath = path.join(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const idx = trimmed.indexOf('=');
    const key = trimmed.slice(0, idx).trim();
    const value = trimmed.slice(idx + 1).trim();
    if (!process.env[key]) process.env[key] = value;
  }
}

loadEnvFile();

/** Match the Expo app: same port as EXPO_PUBLIC_BACKBOARD_PROXY_URL unless BACKBOARD_PROXY_PORT is set. */
function resolveListenPort() {
  if (process.env.BACKBOARD_PROXY_PORT) {
    return parseInt(process.env.BACKBOARD_PROXY_PORT, 10);
  }
  const url = process.env.EXPO_PUBLIC_BACKBOARD_PROXY_URL;
  if (url) {
    try {
      const port = new URL(url).port;
      if (port) return parseInt(port, 10);
    } catch (_) {
      /* ignore */
    }
  }
  return 8788;
}

const PORT = resolveListenPort();

const API_KEY = process.env.EXPO_PUBLIC_BACKBOARD_API_KEY || process.env.BACKBOARD_API_KEY;
const MAX_LOG_VALUE_LEN = 300;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Accept, X-Requested-With, X-API-Key, Authorization',
  'Access-Control-Max-Age': '86400',
};

function sanitizeForLog(value) {
  if (typeof value === 'string') {
    if (value.length > MAX_LOG_VALUE_LEN) {
      return `${value.slice(0, MAX_LOG_VALUE_LEN)}... [truncated ${value.length - MAX_LOG_VALUE_LEN} chars]`;
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(sanitizeForLog);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = sanitizeForLog(v);
    return out;
  }
  return value;
}

function forwardToBackboard(contentType, bodyBuffer) {
  return fetch(backboardMessagesUrl(), {
    method: 'POST',
    headers: {
      'X-API-Key': API_KEY,
      Accept: 'application/json',
      ...(contentType ? { 'Content-Type': contentType } : {}),
    },
    body: bodyBuffer,
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function jsonResponse(res, status, payload) {
  res.writeHead(status, { ...corsHeaders, 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

/** One retry helps transient nginx 502/503 from Backboard. */
async function forwardToBackboardWithRetry(contentType, bodyBuffer) {
  let res = await forwardToBackboard(contentType, bodyBuffer);
  if ([502, 503, 504].includes(res.status)) {
    console.warn('[Proxy] Upstream', res.status, '- retrying once after delay');
    await sleep(600);
    res = await forwardToBackboard(contentType, bodyBuffer);
  }
  return res;
}

/** Cloudflare Workers AI image generation (Flux). Returns a data URI for web/native use. */
function handleCloudflareImage(req, res) {
  const accountId =
    process.env.CLOUDFLARE_ACCOUNT_ID ||
    process.env.CLOUDFARE_ACCOUNT_ID ||
    process.env.CF_ACCOUNT_ID;
  const apiToken = process.env.CLOUDFLARE_API_TOKEN || process.env.CF_API_TOKEN;
  if (!accountId || !apiToken) {
    return jsonResponse(res, 503, {
      error: 'CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required for /api/cf/image',
    });
  }

  let body = '';
  req.on('data', (chunk) => {
    body += chunk.toString();
  });
  req.on('end', async () => {
    try {
      let json;
      try {
        json = JSON.parse(body || '{}');
      } catch (_) {
        return jsonResponse(res, 400, { error: 'Invalid JSON body' });
      }

      const prompt = String(json.prompt || '').trim();
      if (!prompt) return jsonResponse(res, 400, { error: 'Missing prompt' });
      const model =
        typeof json.model === 'string' && json.model.trim()
          ? json.model.trim()
          : '@cf/black-forest-labs/flux-2-klein-9b';
      const width = Number.isFinite(Number(json.width)) ? Number(json.width) : 1024;
      const height = Number.isFinite(Number(json.height)) ? Number(json.height) : 1024;

      console.log('\n[Proxy] Cloudflare image:', model, 'prompt chars:', prompt.length);

      const upstream = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ prompt: prompt.slice(0, 4000), width, height }),
        },
      );

      const text = await upstream.text();
      let data = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch (_) {
        data = { raw: text };
      }
      if (!upstream.ok || data?.success === false) {
        const msg =
          data?.errors?.[0]?.message ||
          data?.result?.error ||
          data?.error ||
          text?.slice(0, 300) ||
          upstream.statusText;
        console.error('[Proxy] Cloudflare image failed:', upstream.status, msg);
        return jsonResponse(
          res,
          upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502,
          { error: msg },
        );
      }

      const image =
        data?.result?.image ||
        data?.result?.b64_json ||
        data?.image ||
        data?.b64_json ||
        data?.result;
      if (typeof image === 'string' && image.trim()) {
        const cleaned = image.trim();
        const url = cleaned.startsWith('data:image')
          ? cleaned
          : `data:image/png;base64,${cleaned.replace(/\s/g, '')}`;
        return jsonResponse(res, 200, { url });
      }
      return jsonResponse(res, 502, { error: 'Cloudflare returned no image payload' });
    } catch (error) {
      console.error('[Proxy] Cloudflare image exception:', error.message);
      return jsonResponse(res, 502, { error: error.message || 'Cloudflare proxy failed' });
    }
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders);
    return res.end();
  }

  if (req.method === 'GET' && req.url === '/api/health') {
    res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, service: 'backboard-proxy', port: PORT }));
  }

  if (req.method === 'POST' && req.url === '/api/cf/image') {
    return handleCloudflareImage(req, res);
  }

  if (req.method !== 'POST' || req.url !== '/api/threads/messages') {
    res.writeHead(404, { ...corsHeaders, 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'Not found' }));
  }

  if (!API_KEY) {
    res.writeHead(500, { ...corsHeaders, 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'Missing EXPO_PUBLIC_BACKBOARD_API_KEY in .env' }));
  }

  const contentType = req.headers['content-type'] || '';

  if (contentType.includes('multipart/form-data')) {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
      try {
        const buf = Buffer.concat(chunks);
        console.log('\n[Proxy] Forwarding multipart to Backboard (bytes:', buf.length, ')');
        const upstream = await forwardToBackboardWithRetry(contentType, buf);
        const text = await upstream.text();
        console.log('[Proxy] Upstream status:', upstream.status);
        console.log(
          '[Proxy] Upstream response:',
          text.length > MAX_LOG_VALUE_LEN
            ? `${text.slice(0, MAX_LOG_VALUE_LEN)}... [truncated ${text.length - MAX_LOG_VALUE_LEN} chars]`
            : text
        );
        res.writeHead(upstream.status, { ...corsHeaders, 'Content-Type': 'application/json' });
        res.end(text);
      } catch (error) {
        console.error('[Proxy] Upstream error:', error.message);
        res.writeHead(502, { ...corsHeaders, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Proxy upstream failed: ${error.message}` }));
      }
    });
    return;
  }

  let body = '';
  req.on('data', (chunk) => {
    body += chunk.toString();
  });

  req.on('end', async () => {
    try {
      let parsedBody = null;
      try {
        parsedBody = JSON.parse(body);
      } catch (_) {
        parsedBody = { raw: body };
      }

      console.log('\n[Proxy] Forwarding JSON to Backboard');
      console.log('[Proxy] URL:', backboardMessagesUrl());
      console.log('[Proxy] Payload:', JSON.stringify(sanitizeForLog(parsedBody), null, 2));

      const upstream = await forwardToBackboardWithRetry('application/json', body);
      const text = await upstream.text();
      console.log('[Proxy] Upstream status:', upstream.status);
      console.log(
        '[Proxy] Upstream response:',
        text.length > MAX_LOG_VALUE_LEN
          ? `${text.slice(0, MAX_LOG_VALUE_LEN)}... [truncated ${text.length - MAX_LOG_VALUE_LEN} chars]`
          : text
      );
      res.writeHead(upstream.status, { ...corsHeaders, 'Content-Type': 'application/json' });
      res.end(text);
    } catch (error) {
      console.error('[Proxy] Upstream error:', error.message);
      res.writeHead(502, { ...corsHeaders, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Proxy upstream failed: ${error.message}` }));
    }
  });
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(
      `\n[Proxy] Port ${PORT} is already in use (another proxy or process).\n` +
        `  Fix: kill it (e.g. lsof -i :${PORT}) or set a free port in .env:\n` +
        `  EXPO_PUBLIC_BACKBOARD_PROXY_URL=http://localhost:<free>/api\n` +
        `  BACKBOARD_PROXY_PORT=<free> npm run proxy\n`,
    );
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, () => {
  const appUrl =
    process.env.EXPO_PUBLIC_BACKBOARD_PROXY_URL || `http://localhost:${PORT}/api`;
  console.log(`[Proxy] Listening on http://localhost:${PORT}`);
  console.log(`[Proxy] Health check: GET http://localhost:${PORT}/api/health`);
  console.log(`[Proxy] Cloudflare comic generation: POST /api/cf/image`);
  console.log(`[Proxy] Forwarding POST /api/threads/messages → Backboard`);
  console.log(`[Proxy] Expo web should use EXPO_PUBLIC_BACKBOARD_PROXY_URL=${appUrl.replace(/\/$/, '')} (same host:port)`);
});
