// background.js — Service Worker for Flow Auto Prompter

// Open side panel when the extension icon is clicked
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) return;

  // Only open on labs.google Flow pages
  const url = tab.url || '';
  if (!url.includes('labs.google/fx/tools/flow') && !url.includes('labs.google')) {
    // Still open the panel — user may want to navigate there
  }

  await chrome.sidePanel.open({ tabId: tab.id });
});

// Set the side panel to be available on all tabs (user must navigate to Flow)
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setOptions({
    enabled: true
  });
});

// Relay messages between the side panel and the content script
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target === 'content') {
    // Forward message from side panel → content script
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (!tabs[0]?.id) {
        sendResponse({ success: false, error: 'No active tab found' });
        return;
      }
      chrome.tabs.sendMessage(tabs[0].id, message, (response) => {
        if (chrome.runtime.lastError) {
          sendResponse({ success: false, error: chrome.runtime.lastError.message });
        } else {
          sendResponse(response);
        }
      });
    });
    return true; // keep the message channel open for async response
  }

  if (message.target === 'sidepanel') {
    // Forward message from content script → side panel
    chrome.runtime.sendMessage(message);
  }
});
