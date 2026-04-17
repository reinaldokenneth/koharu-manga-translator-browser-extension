// popup.js
const $ = id => document.getElementById(id);

function log(msg, cls = '') {
  $('log').innerHTML = `<span class="${cls}">${msg}</span>`;
}

async function init() {
  $('dot').className = 'dot dot-checking';
  $('statusText').textContent = 'Checking Koharu…';
  $('offlineHint').style.display = 'none';
  $('llmWarn').style.display = 'none';

  const r = await chrome.runtime.sendMessage({ action: 'detectKoharu' });

  if (!r.running) {
    $('dot').className = 'dot dot-offline';
    $('statusText').textContent = 'Koharu not found';
    $('offlineHint').style.display = 'block';
    $('translateBtn').disabled = true;
    $('clearBtn').disabled = true;
    log('Start Koharu in headless mode first.', 'err');
    return;
  }

  $('dot').className = 'dot dot-online';
  $('statusText').textContent = `Koharu ${r.version || ''} · ${r.device || 'CPU'}`;
  $('translateBtn').disabled = false;
  $('clearBtn').disabled = false;
  log('Koharu ready.', 'ok');

  await refreshLlmState();
  await initVramToggle();
}

async function initVramToggle() {
  const { settings } = await chrome.storage.sync.get(['settings']);
  const checked = !!settings?.unloadAfterTranslate;
  $('vramToggle').checked = checked;
  $('vramToggleLabel').textContent = checked ? 'On' : 'Off';
  $('vramSection').style.display = 'block';

  $('vramToggle').addEventListener('change', async () => {
    const { settings } = await chrome.storage.sync.get(['settings']);
    const val = $('vramToggle').checked;
    await chrome.storage.sync.set({ settings: { ...settings, unloadAfterTranslate: val } });
    $('vramToggleLabel').textContent = val ? 'On' : 'Off';
  });
}

async function refreshLlmState() {
  const { state } = await chrome.runtime.sendMessage({ action: 'getLlmState' });

  if (state && (state.status === 'ready' || state.status === 'loaded' || state.model_id)) {
    const name = state.model_id || state.target?.modelId || state.modelId || 'Model loaded';
    $('llmDot').className = 'llm-dot loaded';
    $('llmName').textContent = name;
    $('llmName').className = 'llm-name';
    $('llmWarn').style.display = 'none';
    log(`Ready — ${name}`, 'ok');
  } else if (state && state.status === 'loading') {
    $('llmDot').className = 'llm-dot loading';
    $('llmName').textContent = 'Loading model…';
    $('llmName').className = 'llm-name';
    log('LLM loading…', 'info');
    setTimeout(refreshLlmState, 2000);
  } else {
    $('llmDot').className = 'llm-dot';
    $('llmName').textContent = 'No model loaded';
    $('llmName').className = 'llm-name none';
    $('llmWarn').style.display = 'block';
  }
}

$('translateBtn').addEventListener('click', async () => {
  $('translateBtn').disabled = true;
  $('translateBtn').querySelector('.btn-label').textContent = 'Translating…';
  log('Running Koharu pipeline…', 'info');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  chrome.tabs.sendMessage(tab.id, { action: 'translatePage' });
  setTimeout(() => {
    $('translateBtn').disabled = false;
    $('translateBtn').querySelector('.btn-label').textContent = 'Translate page images';
    log('Done — check the page.', 'ok');
  }, 2000);
});

$('clearBtn').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  chrome.tabs.sendMessage(tab.id, { action: 'clearOverlays' });
  log('Cleared.');
});

$('recheckBtn').addEventListener('click', init);
$('settingsBtn').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('openSettings').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('helpBtn').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('loadLlmBtn').addEventListener('click', () => chrome.runtime.openOptionsPage());

init();
