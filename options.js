// options.js
const $ = id => document.getElementById(id);

let currentModelId = null;

async function init() {
  const { settings } = await chrome.storage.sync.get(['settings']);
  const cfg = settings || {};
  $('koharuUrl').value = cfg.koharuUrl || 'http://localhost:4000';
  $('language').value  = cfg.language  || 'English';
  $('unloadAfter').checked = !!cfg.unloadAfterTranslate;

  await checkConnection();
  setupCopyButtons();
}

async function checkConnection() {
  $('connDot').className = 'dot dot-amber';
  $('connText').textContent = 'Checking Koharu…';

  const r = await chrome.runtime.sendMessage({ action: 'detectKoharu' });

  if (r.running) {
    $('connDot').className = 'dot dot-green';
    $('connText').textContent = `Connected · Koharu ${r.version || ''} · ${r.device || 'CPU'}`;
    await loadLlmState();
    await loadCatalog();
  } else {
    $('connDot').className = 'dot dot-red';
    $('connText').textContent = 'Not running — start with: koharu.exe --headless --port 4000';
    $('catalogWrap').innerHTML = '<p style="font-size:12px;color:var(--muted)">Start Koharu to see available models.</p>';
  }
}

async function loadLlmState() {
  const { state } = await chrome.runtime.sendMessage({ action: 'getLlmState' });

  if (state && (state.status === 'ready' || state.status === 'loaded' || state.model_id || state.modelId)) {
    currentModelId = state.model_id || state.modelId || state.target?.modelId || '';
    $('llmDot').className = 'llm-dot loaded';
    $('llmCurrentName').textContent = currentModelId || 'Model loaded';
    $('llmCurrentName').className = 'llm-current-name';
    $('unloadBtn').style.display = 'block';
  } else if (state && state.status === 'loading') {
    currentModelId = state.target?.modelId || null;
    const loadingName = currentModelId ? `Downloading ${currentModelId}…` : 'Downloading model…';
    $('llmDot').className = 'llm-dot loading';
    $('llmCurrentName').textContent = loadingName;
    $('llmCurrentName').className = 'llm-current-name';
    $('unloadBtn').style.display = 'none';
    // Keep polling until done
    setTimeout(async () => { await loadLlmState(); await loadCatalog(); }, 2000);
  } else {
    currentModelId = null;
    $('llmDot').className = 'llm-dot';
    $('llmCurrentName').textContent = 'No model loaded — click Load on a model below';
    $('llmCurrentName').className = 'llm-current-name none';
    $('unloadBtn').style.display = 'none';
  }
}

async function loadCatalog() {
  const { settings } = await chrome.storage.sync.get(['settings']);
  const lang = settings?.language || 'English';
  const [resp, dlResp, dldResp] = await Promise.all([
    chrome.runtime.sendMessage({ action: 'getLlmCatalog', language: lang }),
    chrome.runtime.sendMessage({ action: 'getDownloads' }),
    chrome.runtime.sendMessage({ action: 'getDownloadedModels' }),
  ]);
  const { groups, raw, error } = resp;
  const downloading = new Set((dlResp.downloads || []).map(d => d.model_id || d.modelId || d.id || ''));
  const downloaded  = new Set(dldResp.modelIds || []);

  const wrap = $('catalogWrap');

  if (!groups?.some(g => g.models?.length)) {
    wrap.innerHTML = `
      <p style="font-size:12px;color:var(--amber);margin-bottom:10px">
        ⚠ Model catalog not available (requires Koharu 0.42+).<br>
        <a href="https://github.com/mayocream/koharu/releases/latest" target="_blank" style="color:var(--accent-l)">Update Koharu to the latest version</a> to see the model list here.
      </p>
      <p style="font-size:12px;color:var(--muted);margin-bottom:8px">Or enter a model ID manually and load it:</p>
      <div style="display:flex;gap:8px;margin-bottom:6px">
        <input id="manualModelId" class="ctrl" type="text" placeholder="e.g. vntl-llama3-8b-v2" style="flex:1">
        <button id="manualLoadBtn" class="load-btn">Load</button>
      </div>
      <p style="font-size:11px;color:var(--muted)">
        Available models: <code style="cursor:default">vntl-llama3-8b-v2</code> · <code style="cursor:default">lfm2-350m-enjp-mt</code> · <code style="cursor:default">sakura-galtransl-7b-v3.7</code>
      </p>
    `;
    $('manualLoadBtn').addEventListener('click', async () => {
      const modelId = $('manualModelId').value.trim();
      if (!modelId) return;
      const btn = $('manualLoadBtn');
      btn.textContent = 'Loading…';
      btn.disabled = true;
      const result = await chrome.runtime.sendMessage({ action: 'loadLlm', target: { kind: 'local', modelId } });
      if (result.ok) {
        await loadLlmState();
        btn.textContent = '✓ Loaded';
      } else {
        btn.textContent = 'Failed';
        btn.style.color = 'var(--red)';
        setTimeout(() => { btn.textContent = 'Load'; btn.disabled = false; btn.style.color = ''; }, 3000);
      }
    });
    return;
  }

  wrap.innerHTML = '';

  groups.forEach(group => {
    if (!group.models?.length) return;

    const labelEl = document.createElement('div');
    labelEl.className = 'group-label';
    labelEl.textContent = group.label || 'Models';
    wrap.appendChild(labelEl);

    group.models.forEach(model => {
      const isActive      = model.modelId === currentModelId;
      const notConfigured = group.configured === false;
      const isDownloading = downloading.has(model.modelId);
      const isDownloaded  = downloaded.has(model.modelId) || isActive;
      const row = document.createElement('div');
      row.className = `model-row${isActive ? ' active' : ''}${notConfigured ? ' dimmed' : ''}`;
      if (notConfigured) row.style.opacity = '0.5';

      const badge = model.kind === 'provider'
        ? `<span class="badge badge-provider">cloud</span>`
        : `<span class="badge badge-local">local</span>`;

      const diskBadge = isDownloaded && !isActive
        ? `<span class="badge badge-disk" title="Downloaded on disk">on disk</span>`
        : '';
      const btnLabel = isActive       ? '✓ Loaded'
                     : isDownloading  ? '⬇ Downloading…'
                     : notConfigured  ? 'No key'
                     : isDownloaded   ? 'Load'
                     :                  'Download & Load';
      row.innerHTML = `
        <div class="model-info">
          <div class="model-name">${model.modelId}</div>
          ${model.label !== model.modelId ? `<div class="model-meta">${model.label}</div>` : ''}
        </div>
        ${diskBadge}${badge}
        <button class="load-btn${isActive ? ' is-active' : ''}" ${notConfigured || isDownloading ? 'disabled' : ''} title="${notConfigured ? 'Configure API key in Koharu settings first' : ''}">
          ${btnLabel}
        </button>
      `;

      if (!isActive && !notConfigured) {
        row.querySelector('.load-btn').addEventListener('click', async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          btn.textContent = 'Starting…';

          const result = await chrome.runtime.sendMessage({ action: 'loadLlm', target: model.target });
          if (!result.ok) {
            btn.textContent = `Failed: ${result.error || 'unknown'}`;
            btn.style.color = 'var(--red)';
            btn.style.borderColor = 'var(--red)';
            setTimeout(async () => { await loadCatalog(); }, 3000);
            return;
          }

          // Poll until loaded (handles download + load time)
          let dots = 0;
          const dotLabels = ['Downloading.', 'Downloading..', 'Downloading...', 'Loading model.', 'Loading model..', 'Loading model...'];
          const poll = setInterval(async () => {
            const { state } = await chrome.runtime.sendMessage({ action: 'getLlmState' });
            if (state?.status === 'ready' || state?.status === 'loaded' || state?.model_id || state?.modelId) {
              clearInterval(poll);
              await loadLlmState();
              await loadCatalog();
            } else if (state?.status === 'loading') {
              btn.textContent = dotLabels[dots % dotLabels.length];
              dots++;
            } else {
              // May have finished between calls
              clearInterval(poll);
              await loadLlmState();
              await loadCatalog();
            }
          }, 1500);
        });
      }

      wrap.appendChild(row);
    });
  });
}

$('unloadBtn').addEventListener('click', async () => {
  $('unloadBtn').textContent = 'Unloading…';
  await chrome.runtime.sendMessage({ action: 'unloadLlm' });
  await loadLlmState();
  await loadCatalog();
});

$('recheckBtn').addEventListener('click', checkConnection);

$('saveBtn').addEventListener('click', async () => {
  const { settings } = await chrome.storage.sync.get(['settings']);
  await chrome.storage.sync.set({
    settings: { ...settings, koharuUrl: $('koharuUrl').value.trim(), language: $('language').value, unloadAfterTranslate: $('unloadAfter').checked }
  });
  const ok = $('saveOk');
  ok.classList.add('show');
  setTimeout(() => ok.classList.remove('show'), 2500);
});

function setupCopyButtons() {
  document.querySelectorAll('code[data-copy]').forEach(el => {
    el.addEventListener('click', () => {
      navigator.clipboard.writeText(el.dataset.copy).then(() => {
        const t = $('toast');
        t.classList.add('show');
        setTimeout(() => t.classList.remove('show'), 2000);
      });
    });
  });
}

init();
