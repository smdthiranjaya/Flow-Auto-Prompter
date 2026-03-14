/* ============================================================
   sidepanel.js — Flow Auto Prompter Side Panel Logic
   ============================================================ */

// ── State ──────────────────────────────────────────────────── //
let isRunning = false;
let shouldStop = false;

// ── DOM References ─────────────────────────────────────────── //
const promptInput    = document.getElementById('prompt-input');
const promptCount    = document.getElementById('prompt-count');
const clearBtn       = document.getElementById('clear-btn');
const startBtn       = document.getElementById('start-btn');
const stopBtn        = document.getElementById('stop-btn');
const statusDot      = document.getElementById('status-dot');
const connBanner     = document.getElementById('connection-banner');
const connText       = document.getElementById('conn-text');
const logOutput      = document.getElementById('log-output');
const clearLogBtn    = document.getElementById('clear-log-btn');
const progressSection= document.getElementById('progress-section');
const progressLabel  = document.getElementById('progress-label');
const progressBar    = document.getElementById('progress-bar');
const progressPct    = document.getElementById('progress-pct');
const delaySlider    = document.getElementById('opt-delay');
const delayValue     = document.getElementById('delay-value');
const genWaitSlider  = document.getElementById('opt-gen-wait');
const genWaitValue   = document.getElementById('gen-wait-value');

// ── Logging ────────────────────────────────────────────────── //
function addLog(message, type = 'info') {
  const entry = document.createElement('div');
  entry.className = `log-entry log-${type}`;
  entry.textContent = `${getTime()} ${message}`;
  logOutput.appendChild(entry);
  logOutput.scrollTop = logOutput.scrollHeight;

  // Cap log entries at 200
  while (logOutput.children.length > 200) {
    logOutput.removeChild(logOutput.firstChild);
  }
}

function getTime() {
  const d = new Date();
  return `[${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:${String(d.getSeconds()).padStart(2,'0')}]`;
}

// ── Connection Checking ────────────────────────────────────── //
let isConnected = false;

async function checkConnection() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) { setDisconnected('No active tab found'); return; }

    const url = tab.url || '';
    if (!url.includes('labs.google/fx/tools/flow')) {
      setDisconnected('Navigate to a Flow project page to begin');
      return;
    }

    // Ping the content script
    chrome.tabs.sendMessage(tab.id, { action: 'checkReady' }, (response) => {
      if (chrome.runtime.lastError || !response) {
        setDisconnected('Connecting to Flow page...');
        // Inject the content script if it\'s not loaded yet
        chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['content.js']
        }).then(() => {
          setTimeout(checkConnection, 1500);
        }).catch(() => {
          setDisconnected('Could not inject into Flow page. Try refreshing.');
        });
        return;
      }

      if (response.ready) {
        setConnected('Connected to Flow ✓');
      } else if (response.hasInput && response.hasButton) {
        // Both found — button is disabled until text is entered, which is normal
        setConnected('Connected to Flow ✓ (type a prompt to begin)');
      } else {
        const promptStatus = response.hasInput ? '✓' : '✗';
        const btnStatus = response.hasButton ? '✓' : '✗';
        setDisconnected(`Flow page found — prompt: ${promptStatus}, create btn: ${btnStatus}`);
      }
    });
  } catch (err) {
    setDisconnected('Error checking connection: ' + err.message);
  }
}

function setConnected(msg) {
  isConnected = true;
  connBanner.className = 'connection-banner connected';
  connBanner.querySelector('.conn-icon').textContent = '✅';
  connText.textContent = msg;
  statusDot.className = 'status-dot ready';
  updateStartButton();
}

function setDisconnected(msg) {
  isConnected = false;
  connBanner.className = 'connection-banner disconnected';
  connBanner.querySelector('.conn-icon').textContent = '⚠️';
  connText.textContent = msg;
  statusDot.className = 'status-dot idle';
  updateStartButton();
}

// ── Prompt Parsing ─────────────────────────────────────────── //
function getPrompts() {
  return promptInput.value
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0);
}

function updatePromptCount() {
  const prompts = getPrompts();
  promptCount.textContent = prompts.length === 1 ? '1 prompt' : `${prompts.length} prompts`;
}

function updateStartButton() {
  const prompts = getPrompts();
  startBtn.disabled = !isConnected || prompts.length === 0 || isRunning;
}

// ── Options ────────────────────────────────────────────────── //
function getOptions() {
  return {
    upscale:           document.getElementById('opt-upscale').checked,
    autoDownload:      document.getElementById('opt-download').checked,
    delayMs:           parseInt(delaySlider.value, 10) * 1000,
    generationWaitMs:  parseInt(genWaitSlider.value, 10) * 1000,
    imgCount:          document.getElementById('opt-img-count').value,
  };
}

// ── Main Processing Loop ───────────────────────────────────── //
async function startProcessing() {
  const prompts = getPrompts();
  if (prompts.length === 0) { addLog('No prompts to process.', 'warning'); return; }

  const opts = getOptions();

  // Get active tab
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) { addLog('No active tab found.', 'error'); return; }

  isRunning = true;
  shouldStop = false;
  setRunningState(true);

  addLog(`🚀 Starting batch: ${prompts.length} prompt(s)`, 'accent');
  addLog(`Options: upscale=${opts.upscale} | download=${opts.autoDownload} | delay=${opts.delayMs/1000}s`, 'info');

  // Show progress
  progressSection.style.display = 'block';

  for (let i = 0; i < prompts.length; i++) {
    if (shouldStop) {
      addLog('⏹ Stopped by user.', 'warning');
      break;
    }

    const prompt = prompts[i];
    const pct = Math.round((i / prompts.length) * 100);
    updateProgress(i, prompts.length, pct);

    addLog(`▶ [${i + 1}/${prompts.length}] "${prompt.substring(0, 55)}${prompt.length > 55 ? '...' : ''}"`, 'accent');

    try {
      const result = await sendToContentScript(tab.id, {
        action: 'runPrompt',
        prompt,
        upscale: opts.upscale,
        autoDownload: opts.autoDownload,
        delayMs: opts.delayMs,
        generationWaitMs: opts.generationWaitMs,
      });

      if (result?.success) {
        addLog(`✅ Done: ${result.imageCount ?? '?'} image(s) processed`, 'success');
      } else {
        addLog(`⚠️ Issue: ${result?.error || 'Unknown error'}`, 'warning');
      }
    } catch (err) {
      addLog(`❌ Error: ${err.message}`, 'error');
      if (err.message.includes('Could not establish')) {
        addLog('Content script disconnected. Stopping.', 'error');
        break;
      }
    }

    // Delay between prompts (unless last one)
    if (i < prompts.length - 1 && !shouldStop) {
      addLog(`⏳ Waiting ${opts.delayMs / 1000}s before next prompt...`, 'info');
      await sleep(opts.delayMs);
    }
  }

  updateProgress(prompts.length, prompts.length, 100);
  addLog(`🎉 Batch complete! Processed ${prompts.length} prompt(s).`, 'success');

  isRunning = false;
  shouldStop = false;
  setRunningState(false);
}

function sendToContentScript(tabId, message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(response);
      }
    });
  });
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ── UI State ───────────────────────────────────────────────── //
function setRunningState(running) {
  startBtn.disabled = running;
  stopBtn.disabled = !running;
  promptInput.disabled = running;
  statusDot.className = running ? 'status-dot running' : 'status-dot ready';
  startBtn.querySelector('span:last-child').textContent = running ? 'Running...' : 'Start Processing';
}

function updateProgress(current, total, pct) {
  progressLabel.textContent = `Processing ${current} / ${total}`;
  progressBar.style.width = `${pct}%`;
  progressPct.textContent = `${pct}%`;
}

// ── Event Listeners ────────────────────────────────────────── //
promptInput.addEventListener('input', () => {
  updatePromptCount();
  updateStartButton();
});

clearBtn.addEventListener('click', () => {
  if (isRunning) return;
  promptInput.value = '';
  updatePromptCount();
  updateStartButton();
});

startBtn.addEventListener('click', () => {
  if (!isRunning) startProcessing();
});

stopBtn.addEventListener('click', async () => {
  shouldStop = true;
  addLog('🛑 Stop requested — finishing current prompt...', 'warning');
  stopBtn.disabled = true;

  // Also tell content script to stop
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab) {
    chrome.tabs.sendMessage(tab.id, { action: 'stop' });
  }
});

clearLogBtn.addEventListener('click', () => {
  logOutput.innerHTML = '<div class="log-entry log-info">Log cleared.</div>';
});

delaySlider.addEventListener('input', () => {
  delayValue.textContent = `${delaySlider.value} sec`;
});

genWaitSlider.addEventListener('input', () => {
  genWaitValue.textContent = `${genWaitSlider.value} sec`;
});

// ── Listen for status updates from content script ─────────── //
chrome.runtime.onMessage.addListener((message) => {
  if (message.action === 'statusUpdate' && message.message) {
    // Replace last accent log entry or add new one
    const entries = logOutput.querySelectorAll('.log-entry');
    if (entries.length > 0) {
      const last = entries[entries.length - 1];
      // Only replace if it's a status-type update (not a milestone)
      if (last.textContent.startsWith('[') && last.classList.contains('log-info')) {
        last.textContent = `${getTime()} ${message.message}`;
        return;
      }
    }
    addLog(message.message, 'info');
  }
});

// ── Listen for tab changes to recheck connection ───────────── //
chrome.tabs.onActivated.addListener(() => setTimeout(checkConnection, 500));
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'complete') setTimeout(checkConnection, 1000);
});

// ── Init ───────────────────────────────────────────────────── //
updatePromptCount();
updateStartButton();
delayValue.textContent = `${delaySlider.value} sec`;
genWaitValue.textContent = `${genWaitSlider.value} sec`;
checkConnection();

// Periodically recheck connection
setInterval(checkConnection, 8000);

addLog('Panel loaded. Checking connection to Flow...', 'info');
