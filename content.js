/* ============================================================
   content.js — Flow Auto Prompter Content Script
   Injected into: https://labs.google/fx/tools/flow*
   Handles all DOM automation on the Flow page.
   ============================================================ */

let stopRequested = false;

// ─────────────────────────────────────────────────────────────
// UTILITIES
// ─────────────────────────────────────────────────────────────

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function log(msg) {
  console.log(`[FlowAutoPrompter] ${msg}`);
}

// Wait for an element matching `selector` to appear in DOM
function waitForElement(selector, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const el = document.querySelector(selector);
    if (el) return resolve(el);

    const observer = new MutationObserver(() => {
      const found = document.querySelector(selector);
      if (found) {
        observer.disconnect();
        resolve(found);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    setTimeout(() => {
      observer.disconnect();
      reject(new Error(`Timeout waiting for: ${selector}`));
    }, timeout);
  });
}

// ─────────────────────────────────────────────────────────────
// FINDING FLOW UI ELEMENTS
// ─────────────────────────────────────────────────────────────

function findPromptInput() {
  // Flow uses Slate.js — a contenteditable div with data-slate-editor="true"
  // Primary selector — most specific
  const slateEditor = document.querySelector('[data-slate-editor="true"][contenteditable="true"]');
  if (slateEditor && slateEditor.offsetParent !== null) return slateEditor;

  // Fallback: any visible contenteditable with data-slate-node
  const slateNode = document.querySelector('[data-slate-node="value"][contenteditable="true"]');
  if (slateNode && slateNode.offsetParent !== null) return slateNode;

  // Broader fallbacks
  const selectors = [
    '[contenteditable="true"][role="textbox"]',
    '[contenteditable="true"][aria-multiline="true"]',
    '[contenteditable="true"]',
    'textarea[placeholder*="prompt"]',
    'textarea[placeholder*="Describe"]',
    'textarea[placeholder*="create"]',
    'textarea',
  ];
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el && el.offsetParent !== null) return el;
  }
  return null;
}

function findGenerateButton() {
  // The submit button has an <i class="google-symbols"> with text "arrow_forward"
  // and a visually-hidden <span> with text "Create".
  // There is ALSO an "add" button with a "Create" span — we must pick the arrow_forward one.
  const buttons = [...document.querySelectorAll('button')];

  // 1. Most specific: button containing a google-symbols icon with text "arrow_forward"
  for (const btn of buttons) {
    if (btn.offsetParent === null) continue; // skip hidden
    const icons = [...btn.querySelectorAll('i')];
    for (const icon of icons) {
      if (icon.textContent.trim() === 'arrow_forward') return btn;
    }
  }

  // 2. Fallback: button whose span text is "Create" AND total text includes "arrow_forward"
  for (const btn of buttons) {
    if (btn.offsetParent === null) continue;
    const hasArrow = btn.textContent.includes('arrow_forward');
    const hasCreate = [...btn.querySelectorAll('span')].some(s => s.textContent.trim() === 'Create');
    if (hasArrow && hasCreate) return btn;
  }

  // 3. Last resort: any button with Generate/Create label
  for (const btn of buttons) {
    if (btn.offsetParent === null) continue;
    const label = (btn.getAttribute('aria-label') || '').toLowerCase();
    if (label.includes('generate') || label.includes('create')) return btn;
  }

  return null;
}

function findDownloadButtons() {
  // Look for download icon buttons on image cards
  const candidates = [
    ...document.querySelectorAll('button[aria-label*="Download"]'),
    ...document.querySelectorAll('button[aria-label*="download"]'),
    ...document.querySelectorAll('[data-testid*="download"]'),
  ];
  return candidates.filter(el => el.offsetParent !== null);
}

function findUpscaleButtons() {
  const candidates = [
    ...document.querySelectorAll('button[aria-label*="Upscale"]'),
    ...document.querySelectorAll('button[aria-label*="upscale"]'),
    ...document.querySelectorAll('[data-testid*="upscale"]'),
  ];
  // Also check menu items
  const menuItems = [...document.querySelectorAll('li, [role="menuitem"], [role="option"]')];
  for (const item of menuItems) {
    if ((item.textContent || '').toLowerCase().includes('upscal')) {
      candidates.push(item);
    }
  }
  return candidates.filter(el => el.offsetParent !== null);
}

function findImageCards() {
  // Find all generated image containers
  const selectors = [
    'img[src*="googleapis"]',
    'img[src*="generativeai"]',
    'img[src*="ais.google"]',
    '[aria-label*="generated image"]',
    '[data-testid*="image-card"]',
    '[class*="imageCard"]',
    '[class*="ImageCard"]',
    '[class*="image-card"]',
  ];
  let found = [];
  for (const sel of selectors) {
    const els = [...document.querySelectorAll(sel)];
    if (els.length > 0) {
      found = [...found, ...els];
    }
  }
  // Deduplicate
  return [...new Set(found)].filter(el => el.offsetParent !== null);
}

// ─────────────────────────────────────────────────────────────
// PROMPT INJECTION
// ─────────────────────────────────────────────────────────────

// Simulate pressing a single key through the full browser event chain
function dispatchKey(el, key, opts = {}) {
  const base = { key, bubbles: true, cancelable: true, ...opts };
  el.dispatchEvent(new KeyboardEvent('keydown', base));
  el.dispatchEvent(new KeyboardEvent('keypress', { ...base, charCode: key.charCodeAt(0) || 0 }));
  el.dispatchEvent(new KeyboardEvent('keyup', base));
}

// Simulate typing a single printable character (fires the beforeinput + input that Slate watches)
function typeChar(el, char) {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: char, bubbles: true, cancelable: true }));
  // beforeinput is the key event Slate uses to insert text
  el.dispatchEvent(new InputEvent('beforeinput', {
    inputType: 'insertText',
    data: char,
    bubbles: true,
    cancelable: true,
  }));
  // execCommand fires the actual DOM insertion that browsers handle
  document.execCommand('insertText', false, char);
  el.dispatchEvent(new InputEvent('input', {
    inputType: 'insertText',
    data: char,
    bubbles: true,
  }));
  el.dispatchEvent(new KeyboardEvent('keyup', { key: char, bubbles: true }));
}

async function injectPrompt(text) {
  const input = findPromptInput();
  if (!input) throw new Error('Could not find prompt input field on the Flow page.');

  input.focus();
  await sleep(300);

  if (input.tagName === 'TEXTAREA' || input.tagName === 'INPUT') {
    // Standard textarea/input — use native setter for React compatibility
    const nativeInputValueSetter =
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set ||
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    if (nativeInputValueSetter) {
      nativeInputValueSetter.call(input, text);
    } else {
      input.value = text;
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  } else {
    // Slate.js: simulate human typing character by character.
    // Each character fires the full event chain Slate listens to.

    input.focus();
    await sleep(200);

    // ── Step 1: Clear existing text ──
    // Select all with Ctrl+A (Slate handles this keyboard shortcut itself)
    input.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'a', code: 'KeyA', keyCode: 65,
      ctrlKey: true, bubbles: true, cancelable: true
    }));
    await sleep(80);

    // Delete the selection with a Delete key event
    input.dispatchEvent(new InputEvent('beforeinput', {
      inputType: 'deleteContentBackward',
      bubbles: true, cancelable: true
    }));
    document.execCommand('delete', false);
    input.dispatchEvent(new InputEvent('input', {
      inputType: 'deleteContentBackward',
      bubbles: true
    }));
    await sleep(100);

    // ── Step 2: Type each character ──
    for (const char of text) {
      typeChar(input, char);
      // Small delay between characters to be realistic (5ms is imperceptible but reliable)
      await sleep(5);
    }
  }

  await sleep(500);
  log(`Injected prompt: "${text.substring(0, 50)}..."`);
}

// ─────────────────────────────────────────────────────────────
// CLICK GENERATE
// ─────────────────────────────────────────────────────────────

async function clickGenerate() {
  const btn = findGenerateButton();
  if (!btn) throw new Error('Could not find the Create/Generate button.');

  // Wait up to 5s for the button to become enabled (Slate needs to propagate the text)
  const maxWaitMs = 5000;
  const pollMs = 200;
  let waited = 0;
  while (btn.disabled && waited < maxWaitMs) {
    await sleep(pollMs);
    waited += pollMs;
  }

  if (btn.disabled) {
    log('Warning: button still disabled after waiting — attempting click anyway');
  }

  // Dispatch pointer events first (some React apps require these)
  btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
  btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }));
  btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
  btn.click();

  log(`Clicked Create/Generate button (waited ${waited}ms for enable)`);
  await sleep(500);
}

// ─────────────────────────────────────────────────────────────
// WAIT FOR IMAGE GENERATION
// ─────────────────────────────────────────────────────────────

async function waitForGenerationComplete(previousCount, timeout = 90000) {
  log(`Waiting for image generation (previous count: ${previousCount})...`);
  const startTime = Date.now();

  return new Promise((resolve) => {
    let stableTimer = null;

    const checkDone = () => {
      // Check if there's a loading indicator (spinning/generating state)
      const loadingIndicators = [
        ...document.querySelectorAll('[aria-label*="loading"]'),
        ...document.querySelectorAll('[aria-label*="generating"]'),
        ...document.querySelectorAll('[class*="spinner"]'),
        ...document.querySelectorAll('[class*="loading"]'),
        ...document.querySelectorAll('[class*="Generating"]'),
        ...document.querySelectorAll('[class*="generating"]'),
      ].filter(el => el.offsetParent !== null);

      const cards = findImageCards();
      const hasNewImages = cards.length > previousCount;

      if (loadingIndicators.length === 0 && hasNewImages) {
        // Stable — no spinner and new images present
        if (!stableTimer) {
          stableTimer = setTimeout(() => {
            observer.disconnect();
            log(`Generation complete. Found ${cards.length} images.`);
            resolve(cards.length);
          }, 2000); // wait 2s to confirm stability
        }
      } else if (loadingIndicators.length > 0 && stableTimer) {
        // Still loading
        clearTimeout(stableTimer);
        stableTimer = null;
      }

      if (Date.now() - startTime > timeout) {
        observer.disconnect();
        resolve(cards.length);
      }
    };

    const observer = new MutationObserver(checkDone);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-label'] });

    // Poll backup
    const pollInterval = setInterval(() => {
      checkDone();
      if (Date.now() - startTime > timeout) {
        clearInterval(pollInterval);
        observer.disconnect();
        resolve(findImageCards().length);
      }
    }, 1500);

    // Start checking immediately
    setTimeout(checkDone, 1000);
  });
}

// ─────────────────────────────────────────────────────────────
// HOVER OVER IMAGE CARD TO REVEAL ACTION BUTTONS
// ─────────────────────────────────────────────────────────────

async function hoverImageCard(card) {
  const hoverEl = card.closest('[class*="card"], [class*="Card"], article, [role="listitem"]') || card.parentElement?.parentElement || card.parentElement;
  if (hoverEl) {
    hoverEl.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    hoverEl.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
  }
  card.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  await sleep(500);
}

// ─────────────────────────────────────────────────────────────
// DOWNLOAD IMAGE (direct approach — fetch the src URL)
// ─────────────────────────────────────────────────────────────

async function downloadImageByElement(imgEl, promptText, index) {
  try {
    // Try clicking the download button first by hovering the card
    await hoverImageCard(imgEl);
    await sleep(300);

    let dlButtons = findDownloadButtons();
    if (dlButtons.length > 0) {
      dlButtons[index % dlButtons.length]?.click();
      log(`Clicked download button for image ${index}`);
      await sleep(1500);
      return true;
    }

    // Fallback: fetch the image src and use chrome.downloads
    const src = imgEl.src || imgEl.getAttribute('src');
    if (!src) return false;

    // Send fetch+download request to content script context
    const response = await fetch(src);
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);

    const link = document.createElement('a');
    const safeName = promptText.replace(/[^a-zA-Z0-9 ]/g, '').substring(0, 40).trim().replace(/ /g, '_');
    link.download = `flow_${safeName}_${index + 1}.png`;
    link.href = url;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    log(`Downloaded image ${index} via fetch`);
    await sleep(800);
    return true;
  } catch (err) {
    log(`Download error for image ${index}: ${err.message}`);
    return false;
  }
}

// ─────────────────────────────────────────────────────────────
// CLICK MORE MENU & LOOK FOR UPSCALE / DOWNLOAD
// ─────────────────────────────────────────────────────────────

async function openImageContextMenu(imgEl) {
  await hoverImageCard(imgEl);
  await sleep(300);

  // Look for a ⋮ / more options button
  const moreButtons = [
    ...document.querySelectorAll('button[aria-label*="more"]'),
    ...document.querySelectorAll('button[aria-label*="More"]'),
    ...document.querySelectorAll('button[aria-label*="options"]'),
    ...document.querySelectorAll('button[aria-label*="Options"]'),
    ...document.querySelectorAll('button[aria-label*="menu"]'),
    ...document.querySelectorAll('[class*="moreButton"]'),
    ...document.querySelectorAll('[class*="contextMenu"]'),
  ].filter(el => el.offsetParent !== null);

  if (moreButtons.length > 0) {
    moreButtons[0].click();
    await sleep(500);
    log('Opened image context menu');
    return true;
  }
  return false;
}

async function clickMenuItemByText(text) {
  const items = [
    ...document.querySelectorAll('[role="menuitem"]'),
    ...document.querySelectorAll('[role="option"]'),
    ...document.querySelectorAll('li'),
    ...document.querySelectorAll('button'),
  ];
  for (const item of items) {
    if ((item.textContent || '').toLowerCase().includes(text.toLowerCase()) && item.offsetParent !== null) {
      item.click();
      await sleep(500);
      log(`Clicked menu item: "${text}"`);
      return true;
    }
  }
  return false;
}

// ─────────────────────────────────────────────────────────────
// MAIN AUTOMATION FLOW
// ─────────────────────────────────────────────────────────────

async function processPrompt({ prompt, upscale, autoDownload, delayMs, generationWaitMs }) {
  log(`\n=== Processing prompt: "${prompt.substring(0, 60)}" ===`);

  const waitSec = Math.round((generationWaitMs || 60000) / 1000);

  // 1. Inject the prompt text
  await injectPrompt(prompt);
  await sleep(500);

  // 2. Click generate
  await clickGenerate();

  // 3. Wait a fixed amount — Flow generates in the background, no DOM detection needed
  sendStatusUpdate(`⏳ Generating (wait ${waitSec}s): "${prompt.substring(0, 35)}..."`);
  log(`Waiting ${waitSec}s for generation...`);

  // Count down in 5-second increments so the user sees progress
  const step = 5000;
  let remaining = generationWaitMs || 60000;
  while (remaining > 0 && !stopRequested) {
    await sleep(Math.min(step, remaining));
    remaining -= step;
    if (remaining > 0 && !stopRequested) {
      sendStatusUpdate(`⏳ ${Math.round(remaining / 1000)}s left: "${prompt.substring(0, 35)}..."`);
    }
  }

  if (stopRequested) {
    return { success: false, error: 'Stopped by user' };
  }

  sendStatusUpdate(`✅ Done: "${prompt.substring(0, 40)}"`);
  log(`Generation wait complete for: "${prompt.substring(0, 60)}"`);

  // 4. Auto-download — click all visible download buttons on the page
  if (autoDownload) {
    await sleep(1000);
    sendStatusUpdate(`💾 Downloading images...`);
    const dlBtns = findDownloadButtons();
    log(`Found ${dlBtns.length} download button(s)`);
    for (let i = 0; i < dlBtns.length; i++) {
      if (stopRequested) break;
      dlBtns[i].click();
      log(`Clicked download button ${i + 1}`);
      await sleep(1200);
    }
    if (dlBtns.length === 0) {
      log('No download buttons found — images may need to be downloaded manually');
    }
  }

  return { success: true };
}


function sendStatusUpdate(message) {
  chrome.runtime.sendMessage({
    target: 'sidepanel',
    action: 'statusUpdate',
    message
  });
}

// ─────────────────────────────────────────────────────────────
// MESSAGE LISTENER
// ─────────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'ping') {
    sendResponse({ alive: true });
    return;
  }

  if (message.action === 'stop') {
    stopRequested = true;
    sendResponse({ ok: true });
    return;
  }

  if (message.action === 'runPrompt') {
    stopRequested = false;
    const { prompt, upscale, autoDownload, delayMs, generationWaitMs } = message;

    processPrompt({ prompt, upscale, autoDownload, delayMs: delayMs || 3000, generationWaitMs: generationWaitMs || 60000 })
      .then(result => sendResponse(result))
      .catch(err => sendResponse({ success: false, error: err.message }));

    return true; // async
  }

  if (message.action === 'checkReady') {
    const input = findPromptInput();
    const btn = findGenerateButton();
    // Button can be found but disabled (until text is typed) — that's still OK
    sendResponse({
      ready: !!(input && btn),
      hasInput: !!input,
      hasButton: !!btn,
      buttonDisabled: btn ? btn.disabled : null,
      url: window.location.href
    });
    return;
  }
});

log('Content script loaded on Flow page ✅');
