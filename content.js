// Content script — captures images and displays Koharu-rendered results

const activeOverlays = new Map(); // imgEl → { canvas, controls }

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (msg.action === 'translateImage') { translateImage(findImg(msg.imageUrl)); respond({ ok: true }); }
  if (msg.action === 'translatePage')  { translatePage(); respond({ ok: true }); }
  if (msg.action === 'clearOverlays')  { clearAll(); respond({ ok: true }); }
});

function findImg(url) {
  return [...document.images].find(i => i.src === url || i.currentSrc === url);
}

async function translatePage() {
  const imgs = [...document.images].filter(i => {
    const w = i.naturalWidth || i.width;
    const h = i.naturalHeight || i.height;
    return w > 200 && h > 200 && i.complete;
  });
  for (const img of imgs) {
    await translateImage(img);
    await sleep(300);
  }
}

async function translateImage(imgEl) {
  if (!imgEl || activeOverlays.has(imgEl)) return;

  const loading = showLoading(imgEl);

  try {
    // Capture image as base64 (try canvas first, fall back to URL)
    let base64 = null;
    try {
      const canvas = document.createElement('canvas');
      canvas.width  = imgEl.naturalWidth  || imgEl.width;
      canvas.height = imgEl.naturalHeight || imgEl.height;
      canvas.getContext('2d').drawImage(imgEl, 0, 0);
      base64 = canvas.toDataURL('image/jpeg', 0.92);
    } catch (_) {}

    const result = await chrome.runtime.sendMessage({
      action: 'translateImage',
      imageBase64: base64,
      // Always send URL — background service worker can fetch it directly
      // bypassing CORS, useful when canvas capture fails on cross-origin images
      imageUrl: imgEl.src || imgEl.currentSrc,
    });

    loading.remove();

    if (result.error) {
      showError(imgEl, result.error);
    } else if (result.renderedImage) {
      showResult(imgEl, result.renderedImage);
    }
  } catch (e) {
    loading.remove();
    showError(imgEl, e.message);
  }
}

// ── Show Koharu's rendered image as an overlay ────────────────────────────
function showResult(imgEl, dataUrl) {
  removeOverlay(imgEl);

  const rect = imgEl.getBoundingClientRect();
  const sy   = window.scrollY;
  const sx   = window.scrollX;

  // Rendered image — replaces the original visually
  const img = document.createElement('img');
  img.src = dataUrl;
  img.style.cssText = `
    position: absolute;
    top: ${rect.top + sy}px; left: ${rect.left + sx}px;
    width: ${rect.width}px; height: ${rect.height}px;
    z-index: 2147483646;
    pointer-events: none;
  `;
  document.body.appendChild(img);

  // Controls bar
  const controls = makeControls(imgEl, img);
  document.body.appendChild(controls);

  const reposition = () => {
    const r = imgEl.getBoundingClientRect();
    const top  = `${r.top + window.scrollY}px`;
    const left = `${r.left + window.scrollX}px`;
    const w    = `${r.width}px`;
    const h    = `${r.height}px`;
    img.style.top  = top;  img.style.left = left;
    img.style.width = w;   img.style.height = h;
    controls.style.top = top; controls.style.left = left;
    controls.style.width = w; controls.style.height = h;
  };
  window.addEventListener('scroll', reposition, { passive: true });
  window.addEventListener('resize', reposition, { passive: true });

  activeOverlays.set(imgEl, {
    elements: [img, controls],
    cleanup: () => {
      window.removeEventListener('scroll', reposition);
      window.removeEventListener('resize', reposition);
    }
  });
}

function makeControls(imgEl, renderedImg) {
  const rect = imgEl.getBoundingClientRect();
  const div  = document.createElement('div');
  div.style.cssText = `
    position: absolute;
    top: ${rect.top + window.scrollY}px; left: ${rect.left + window.scrollX}px;
    width: ${rect.width}px; height: ${rect.height}px;
    z-index: 2147483647; pointer-events: none;
  `;

  let visible = true;

  const toggle = document.createElement('button');
  toggle.className = 'mt-toggle-btn';
  toggle.textContent = 'あ→A';
  toggle.style.pointerEvents = 'auto';
  toggle.addEventListener('click', e => {
    e.stopPropagation();
    visible = !visible;
    renderedImg.style.display = visible ? 'block' : 'none';
    toggle.classList.toggle('mt-hidden-state', !visible);
  });

  const close = document.createElement('button');
  close.className = 'mt-close-btn';
  close.textContent = '✕';
  close.style.pointerEvents = 'auto';
  close.addEventListener('click', e => {
    e.stopPropagation();
    removeOverlay(imgEl);
  });

  // Retranslate button
  const retry = document.createElement('button');
  retry.className = 'mt-retry-btn';
  retry.textContent = '↺';
  retry.title = 'Retranslate';
  retry.style.pointerEvents = 'auto';
  retry.addEventListener('click', e => {
    e.stopPropagation();
    removeOverlay(imgEl);
    translateImage(imgEl);
  });

  div.appendChild(toggle);
  div.appendChild(retry);
  div.appendChild(close);
  return div;
}

// ── Loading indicator ─────────────────────────────────────────────────────
function showLoading(imgEl) {
  const rect = imgEl.getBoundingClientRect();
  const div  = document.createElement('div');
  div.className = 'mt-loading';
  div.style.cssText = `
    position: absolute;
    top: ${rect.top + window.scrollY}px; left: ${rect.left + window.scrollX}px;
    width: ${rect.width}px; height: ${rect.height}px;
    z-index: 2147483647;
  `;
  div.innerHTML = `
    <div class="mt-loading-inner">
      <div class="mt-spinner"></div>
      <span>Translating with Koharu…</span>
    </div>`;
  document.body.appendChild(div);
  return div;
}

// ── Error display ─────────────────────────────────────────────────────────
function showError(imgEl, msg) {
  const rect = imgEl.getBoundingClientRect();
  const div  = document.createElement('div');
  div.className = 'mt-error-wrap';
  div.style.cssText = `
    position: absolute;
    top: ${rect.top + window.scrollY}px; left: ${rect.left + window.scrollX}px;
    width: ${rect.width}px; z-index: 2147483647; padding: 8px;
  `;
  div.innerHTML = `
    <div class="mt-error">
      <span class="mt-error-icon">⚠</span>
      <span>${escHtml(msg)}</span>
      <button class="mt-error-close">✕</button>
    </div>`;
  div.querySelector('.mt-error-close').addEventListener('click', () => div.remove());
  document.body.appendChild(div);
  setTimeout(() => div.remove(), 8000);
}

// ── Cleanup ───────────────────────────────────────────────────────────────
function removeOverlay(imgEl) {
  const o = activeOverlays.get(imgEl);
  if (!o) return;
  o.elements.forEach(el => el.remove());
  o.cleanup?.();
  activeOverlays.delete(imgEl);
}

function clearAll() {
  activeOverlays.forEach((_, img) => removeOverlay(img));
}

// ── Helpers ───────────────────────────────────────────────────────────────
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function escHtml(s) {
  return (s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
