importScripts('i18n.js', 'terms-policy.js', 'hero.js', 'pack-config.js', 'pack-core.js', 'local-library-bg.js', 'pack-image-cache.js', 'pack-network.js', 'pack-sync-bg.js');

// Google Chat 桌面版是獨立視窗，開啟匯入頁時必須切換到前景。
let openingImporter = null;
async function showExtensionPage(page) {
  const url = chrome.runtime.getURL(page);
  const contexts = await chrome.runtime.getContexts({ documentUrls: [url] });
  for (const context of contexts) {
    if (context.tabId < 0 || context.windowId < 0) continue;
    try {
      await chrome.tabs.update(context.tabId, { active: true });
      const win = await chrome.windows.get(context.windowId);
      await chrome.windows.update(context.windowId, {
        ...(win.state === 'minimized' ? { state: 'normal' } : {}),
        focused: true
      });
      return;
    } catch (error) {
      // 分頁可能在查詢之後被關閉，繼續尋找其他匯入分頁。
    }
  }
  await chrome.windows.create({ url, type: 'popup', focused: true, width: 720, height: 760 });
}

function openTelegramImporter() {
  if (!openingImporter) {
    openingImporter = GcsTerms.hasConsent().then(accepted =>
      showExtensionPage(accepted ? 'telegram.html' : 'terms.html?next=telegram')
    ).finally(() => { openingImporter = null; });
  }
  return openingImporter;
}

chrome.action.onClicked.addListener(() => {
  openTelegramImporter().catch(error => console.error(GcsI18n.t('open_tg_failed'), error));
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'gcs-backup' && sender.id === chrome.runtime.id && sender.url?.startsWith('https://chat.google.com/') && sender.tab) {
    GcsTerms.hasConsent().then(ok => {
      if (!ok) throw new Error('consent_required');
      return showExtensionPage('backup.html?tab=' + sender.tab.id);
    }).then(() => sendResponse(true), () => sendResponse(false));
    return true;
  }
  if(msg?.type==='gcs-local-library' && sender.id===chrome.runtime.id && sender.url?.startsWith('https://chat.google.com/')){
    GcsTerms.hasConsent().then(ok=>{if(!ok)throw new Error('consent_required');return GcsLocalStore.handle(msg);})
      .then(data=>sendResponse({ok:true,data}),error=>sendResponse({ok:false,error:String(error.message||error)}));
    return true;
  }
  if(msg?.type==='gcs-pack-sync' && sender.id===chrome.runtime.id &&
    (sender.url?.startsWith('https://chat.google.com/') || sender.url===chrome.runtime.getURL('telegram.html') || sender.url?.startsWith(chrome.runtime.getURL('backup.html?')))){
    GcsTerms.hasConsent().then(ok=>{if(!ok)throw new Error('consent_required');return GcsSync.handle(msg);})
      .then(data=>sendResponse({ok:true,data}),error=>sendResponse({ok:false,error:String(error.message||error)}));
    return true;
  }
  if (msg?.type === 'gcs-pack' && sender.id === chrome.runtime.id && sender.url?.startsWith('https://chat.google.com/')) {
    GcsTerms.hasConsent().then(accepted => {
      if (!accepted) throw new Error('consent_required');
      return GcsPackNetwork.run(msg);
    }).then(data => sendResponse({ ok: true, data }), error => sendResponse({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (msg?.type === 'gcs-hero' && (sender.url?.startsWith('https://chat.google.com/') ||
      sender.url === chrome.runtime.getURL('telegram.html'))) {
    updateHero(msg).then(state => sendResponse({ ok: true, state }),
      () => sendResponse({ ok: false }));
    return true;
  }
  if (msg?.type === 'gcs-open-terms' &&
      sender.url?.startsWith('https://chat.google.com/')) {
    showExtensionPage('terms.html').then(
      () => sendResponse({ ok: true }),
      () => sendResponse({ ok: false })
    );
    return true;
  }
  if (msg?.type !== 'gcs-open-telegram' || !sender.url?.startsWith('https://chat.google.com/')) return;
  openTelegramImporter().then(
    () => sendResponse({ ok: true }),
    () => sendResponse({ ok: false })
  );
  return true;
});

// 安裝或版本更新後，引導尚未同意目前條款的使用者完成閱讀。
chrome.runtime.onInstalled.addListener(() => {
  GcsTerms.hasConsent().then(accepted => {
    if (!accepted) return showExtensionPage('terms.html');
  }).catch(error => console.error(GcsI18n.t('terms_open_failed'), error));
});
