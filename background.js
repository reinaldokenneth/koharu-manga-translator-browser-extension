// Background service worker — Koharu headless client

const DEFAULT_URL = 'http://localhost:4000';
const api = (base, path) => `${base}/api/v1${path}`;
const toLocalhost = (url) => url.replace('127.0.0.1', 'localhost');

const LANG_MAP = {
  'English': 'en-US', 'Spanish': 'es-ES', 'French': 'fr-FR',
  'German': 'de-DE', 'Portuguese': 'pt-PT', 'Italian': 'it-IT',
  'Russian': 'ru-RU', 'Korean': 'ko-KR', 'Chinese (Simplified)': 'zh-CN',
  'Chinese (Traditional)': 'zh-TW', 'Indonesian': 'id-ID', 'Thai': 'th-TH',
  'Vietnamese': 'vi-VN', 'Arabic': 'ar-SA',
};

// ── Context menus ──────────────────────────────────────────────────────────
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: 'translate-image', title: 'Translate Manga',            contexts: ['image'] });
  chrome.contextMenus.create({ id: 'translate-page',  title: 'Translate All Manga on Page', contexts: ['page']  });
  chrome.storage.sync.get(['settings'], (r) => {
    if (!r.settings) chrome.storage.sync.set({ settings: { koharuUrl: DEFAULT_URL, language: 'English' } });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'translate-image')
    chrome.tabs.sendMessage(tab.id, { action: 'translateImage', imageUrl: info.srcUrl });
  else if (info.menuItemId === 'translate-page')
    chrome.tabs.sendMessage(tab.id, { action: 'translatePage' });
});

// ── Message router ─────────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
  if (msg.action === 'detectKoharu')   { detectKoharu().then(respond);              return true; }
  if (msg.action === 'translateImage') { translateImage(msg).then(respond);         return true; }
  if (msg.action === 'getLlmCatalog')  { getLlmCatalog(msg.language).then(respond); return true; }
  if (msg.action === 'getLlmState')    { getLlmState().then(respond);               return true; }
  if (msg.action === 'loadLlm')        { loadLlm(msg.target).then(respond);         return true; }
  if (msg.action === 'unloadLlm')      { unloadLlm().then(respond);                 return true; }
  if (msg.action === 'getDownloads')         { getDownloads().then(respond);                           return true; }
  if (msg.action === 'getDownloadedModels') { getDownloadedModels().then(s => respond({ modelIds: [...s] })); return true; }
});

// ── Helpers ────────────────────────────────────────────────────────────────
async function getBase() {
  const { settings } = await chrome.storage.sync.get(['settings']);
  return toLocalhost(settings?.koharuUrl || DEFAULT_URL);
}

async function kfetch(path, opts = {}) {
  const b = await getBase();
  const headers = { 'Accept': 'application/json', 'Referer': b + '/', 'Origin': b, ...(opts.headers || {}) };
  return fetch(api(b, path), { ...opts, headers });
}

// ── Koharu detection ───────────────────────────────────────────────────────
async function detectKoharu() {
  try {
    const r = await kfetch('/meta', { signal: AbortSignal.timeout(2000) });
    if (r.ok) {
      const d = await r.json();
      return { running: true, version: d.version, device: d.device };
    }
  } catch (_) {}
  return { running: false };
}

// ── LLM catalog ────────────────────────────────────────────────────────────
async function getLlmCatalog(language = 'English') {
  try {
    const r = await kfetch(`/llm/catalog?language=${encodeURIComponent(language)}`);
    if (!r.ok) return { groups: [], error: `HTTP ${r.status}` };
    const raw = await r.json();
    return { groups: normaliseGroups(raw), raw };
  } catch (e) {
    return { groups: [], error: e.message };
  }
}

function normaliseGroups(raw) {
  if (!raw) return [];
  const groups = [];
  if (Array.isArray(raw.localModels) && raw.localModels.length)
    groups.push({ label: 'Local Models', models: raw.localModels.map(normaliseModel) });
  if (Array.isArray(raw.providers)) {
    raw.providers.forEach(p => {
      if (!p.models?.length) return;
      groups.push({
        label: p.name + (p.hasApiKey || !p.requiresApiKey ? '' : ' (API key required)'),
        configured: p.hasApiKey || !p.requiresApiKey,
        models: p.models.map(normaliseModel),
      });
    });
  }
  if (!groups.length && Array.isArray(raw))
    groups.push({ label: 'Models', models: raw.map(normaliseModel) });
  return groups;
}

function normaliseModel(m) {
  const target = m.target || { kind: 'local', modelId: m.name || '' };
  return { modelId: target.modelId || m.name || '', kind: target.kind || 'local', label: m.name || target.modelId || '', languages: m.languages || [], target };
}

// ── LLM control ────────────────────────────────────────────────────────────
async function getLlmState() {
  try {
    const r = await kfetch('/llm');
    if (r.ok) {
      const state = await r.json();
      const mid = state?.target?.modelId;
      if (mid && (state.status === 'ready' || state.status === 'loaded'))
        markModelDownloaded(mid);
      return { state };
    }
  } catch (_) {}
  return { state: null };
}

async function loadLlm(target) {
  try {
    const r = await kfetch('/llm', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target }) });
    if (r.ok) {
      if (target?.modelId) markModelDownloaded(target.modelId);
      return { ok: true, state: await r.json() };
    }
    return { ok: false, error: `${r.status}: ${await r.text()}` };
  } catch (e) { return { ok: false, error: e.message }; }
}

async function unloadLlm() {
  try { return { ok: (await kfetch('/llm', { method: 'DELETE' })).ok }; }
  catch (_) { return { ok: false }; }
}

async function getDownloads() {
  try {
    const r = await kfetch('/downloads');
    if (r.ok) return { downloads: await r.json() };
  } catch (_) {}
  return { downloads: [] };
}

// ── Downloaded model tracking ─────────────────────────────────────────────
// Koharu's catalog has no "downloaded" field, so we track it ourselves.
// A model is marked downloaded when it loads successfully (first time = download+load).
async function getDownloadedModels() {
  const { downloadedModels } = await chrome.storage.local.get(['downloadedModels']);
  return new Set(downloadedModels || []);
}

async function markModelDownloaded(modelId) {
  if (!modelId) return;
  const set = await getDownloadedModels();
  set.add(modelId);
  await chrome.storage.local.set({ downloadedModels: [...set] });
}

// ── Translation pipeline ───────────────────────────────────────────────────
async function translateImage({ imageUrl, imageBase64 }) {
  const { settings } = await chrome.storage.sync.get(['settings']);
  const base     = toLocalhost(settings?.koharuUrl || DEFAULT_URL);
  const langCode = LANG_MAP[settings?.language] || 'en-US';
  const a        = (path) => api(base, path);
  const h        = (extra = {}) => ({ 'Accept': '*/*', 'Origin': base, 'Referer': base + '/', ...extra });

  // 1. Get image blob — service worker fetches URL directly (bypasses CORS)
  let blob;
  try {
    if (imageUrl) {
      const r = await fetch(imageUrl);
      if (r.ok) blob = await r.blob();
    }
    if ((!blob || !blob.size) && imageBase64)
      blob = await reencodeAsJpeg(imageBase64.replace(/^data:image\/\w+;base64,/, ''));
    if (!blob?.size) return { error: 'Could not capture image' };
  } catch (e) { return { error: `Image capture failed: ${e.message}` }; }

  // 2. Import — FormData triggers CORS preflight, so build multipart body manually
  let docId;
  try {
    const boundary = '----KoharuBoundary' + Date.now().toString(16);
    const enc      = new TextEncoder();
    const imgBuf   = await blob.arrayBuffer();
    const head     = enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="page.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`);
    const tail     = enc.encode(`\r\n--${boundary}--\r\n`);
    const body     = new Uint8Array(head.byteLength + imgBuf.byteLength + tail.byteLength);
    body.set(head, 0);
    body.set(new Uint8Array(imgBuf), head.byteLength);
    body.set(tail, head.byteLength + imgBuf.byteLength);

    const r = await fetch(a('/documents'), {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Accept': 'application/json', 'Referer': base + '/', 'Origin': base },
      body: body.buffer,
    });
    if (!r.ok) return { error: `Import failed (${r.status}): ${await r.text()}` };
    docId = (await r.json())?.documents?.[0]?.id;
    if (!docId) return { error: 'No document ID returned' };
  } catch (e) { return { error: `Import failed: ${e.message}` }; }

  // 3. Pipeline: detect → recognize → translate → inpaint → render
  const steps = [
    { path: 'detect',    headers: h(),    body: null },
    { path: 'recognize', headers: h(),    body: null },
    { path: 'translate', headers: h({ 'Content-Type': 'application/json' }), body: JSON.stringify({ language: langCode }) },
    { path: 'inpaint',   headers: h(),    body: null },
    { path: 'render',    headers: h({ 'Content-Type': 'application/json' }), body: JSON.stringify({ shaderEffect: { italic: false, bold: false } }) },
  ];

  for (const step of steps) {
    try {
      const r = await fetch(a(`/documents/${docId}/${step.path}`), {
        method: 'POST', headers: step.headers, ...(step.body ? { body: step.body } : {}),
      });
      if (!r.ok) {
        const txt = await r.text();
        if (txt.trim().startsWith('<')) return { error: `${step.path} failed: unexpected HTML (routing issue)` };
        return { error: `${step.path} failed (${r.status}): ${txt.slice(0, 200)}` };
      }
      await r.text().catch(() => {});
    } catch (e) { return { error: `${step.path} error: ${e.message}` }; }
  }

  // 4. Export rendered image
  let dataUrl;
  try {
    const r = await fetch(a(`/documents/${docId}/export/webp?layer=rendered`), {
      headers: h({ 'Accept': 'image/webp,image/jpeg,*/*' }),
    });
    if (!r.ok) return { error: `Export failed (${r.status})` };
    dataUrl = await blobToDataUrl(await r.blob());
  } catch (e) { return { error: `Export error: ${e.message}` }; }

  // 5. Optionally unload LLM to free VRAM
  if (settings?.unloadAfterTranslate)
    try { await kfetch('/llm', { method: 'DELETE' }); } catch (_) {}

  return { success: true, renderedImage: dataUrl };
}

// ── Image utils ────────────────────────────────────────────────────────────
async function reencodeAsJpeg(base64) {
  const bytes  = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes]));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
}

function blobToDataUrl(blob) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onloadend = () => res(fr.result);
    fr.onerror   = rej;
    fr.readAsDataURL(blob);
  });
}
