// 條款版本獨立於擴充功能版本；文字有實質變更時須更新此版本並重新取得同意。
globalThis.GcsTerms = (() => {
  const version = '1.6';
  const key = 'gcsTermsAcceptance';

  function isAccepted(value) {
    return value?.version === version &&
      typeof value.acceptedAt === 'string' &&
      Number.isFinite(Date.parse(value.acceptedAt));
  }

  async function hasConsent() {
    try {
      const stored = await chrome.storage.local.get(key);
      return isAccepted(stored[key]);
    } catch (error) {
      return false;
    }
  }

  async function accept() {
    await chrome.storage.local.set({ [key]: { version, acceptedAt: new Date().toISOString() } });
  }

  // Chrome 重新載入/停用擴充功能時，舊分頁的 content script 仍可能留在頁面。
  // 遇到失效連線時停止舊工具，等待使用者自行重新整理（避免重載未送出的聊天）。
  function createPageLifecycle() {
    const controller = new AbortController();
    function showReloadNotice(reason) {
      if (document.querySelector('[data-gcs-reload-notice]')) return;
      const host = document.createElement('div');
      host.dataset.gcsReloadNotice = '';
      host.style.cssText = 'all:initial;position:fixed;right:18px;bottom:96px;z-index:2147483647;';
      const root = host.attachShadow({ mode: 'closed' });
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = GcsI18n.t(reason === 'consent_required' ? 'consent_reload_notice' : 'reload_notice');
      button.style.cssText = 'font:13px system-ui,sans-serif;border:0;border-radius:8px;background:#1967d2;color:white;padding:10px 14px;cursor:pointer;box-shadow:0 2px 8px #0004';
      button.addEventListener('click', () => location.reload());
      root.append(button);
      document.documentElement.append(host);
    }

    document.querySelector('[data-gcs-reload-notice]')?.remove();

    function stop(reason) {
      if (controller.signal.aborted) return;
      clearInterval(timer);
      controller.abort();
      try { showReloadNotice(reason); } catch (error) { /* 網頁可能已關閉 */ }
    }

    function check() {
      if (controller.signal.aborted) return false;
      try {
        if (chrome.runtime?.id) return true;
      } catch (error) { /* 擴充連線已失效 */ }
      stop();
      return false;
    }

    function failure(error) {
      const message = String(error?.message || error);
      // Consent denial is a normal gate, not a failed operation. A running
      // tab may belong to an old extension/terms version; do not keep using it.
      if (message === 'consent_required') { stop('consent_required'); return; }
      if (/Extension context invalidated/i.test(message)) stop();
      else if (check()) console.warn(GcsI18n.t('operation_failed'), error);
    }

    // 使用回呼模式接收 Chrome API 的 lastError；停止時同步結束所有未完成請求。
    function call(operation, fallback) {
      return new Promise(resolve => {
        if (!check()) { resolve(fallback); return; }
        function cancel() { settle(fallback); }
        function settle(value) {
          controller.signal.removeEventListener('abort', cancel);
          resolve(value);
        }
        controller.signal.addEventListener('abort', cancel, { once: true });
        try {
          operation(result => {
            try {
              const error = chrome.runtime?.lastError;
              if (error) { failure(error); settle(fallback); return; }
              if (result?.ok === false && result.error === 'consent_required') {
                settle(result);
                stop('consent_required');
                return;
              }
              settle(check() ? result : fallback);
            } catch (error) {
              failure(error);
              settle(fallback);
            }
          });
        } catch (error) {
          failure(error);
          settle(fallback);
        }
      });
    }

    function onStop(cleanup) {
      if (controller.signal.aborted) cleanup();
      else controller.signal.addEventListener('abort', cleanup, { once: true });
    }

    const timer = setInterval(check, 1000);
    return { signal: controller.signal, check, stop, failure, call, onStop };
  }

  // 資料夾 handle 的讀寫可能跨越擴充功能重新載入的時間點。
  function createFolderStore(lifecycle, database, store) {
    async function transact(key, value, write, remove = false) {
      if (!lifecycle.check()) return;
      let db;
      try {
        db = await new Promise((resolve, reject) => {
          const request = indexedDB.open(database, 1);
          request.onupgradeneeded = () => {
            try { request.result.createObjectStore(store); } catch (error) { reject(error); }
          };
          request.onsuccess = () => {
            try { resolve(request.result); } catch (error) { reject(error); }
          };
          request.onerror = () => reject(request.error);
        });
        if (!lifecycle.check()) return;
        const result = await new Promise((resolve, reject) => {
          const tx = db.transaction(store, write ? 'readwrite' : 'readonly');
          const objectStore = tx.objectStore(store);
          const request = remove ? objectStore.delete(key) : write ? objectStore.put(value, key) : objectStore.get(key);
          tx.oncomplete = () => {
            try { resolve(write ? true : request.result); } catch (error) { reject(error); }
          };
          tx.onerror = () => reject(tx.error || request.error);
          tx.onabort = () => reject(tx.error || new Error(GcsI18n.t('folder_setting_cancel')));
        });
        return lifecycle.check() ? result : undefined;
      } catch (error) {
        if (/Extension context invalidated/i.test(String(error?.message || error))) {
          lifecycle.stop();
          return;
        }
        if (lifecycle.check()) throw error;
      } finally {
        // 已失效的執行環境也可能在關閉資料庫時拋錯。
        try { db?.close(); } catch (error) { lifecycle.failure(error); }
      }
    }
    return {
      get: key => transact(key, undefined, false),
      set: (key, value) => transact(key, value, true),
      remove: key => transact(key, undefined, true, true),
    };
  }

  // 只顯示條款入口。未同意前不建立貼圖面板、索引資料夾或下載貼圖。
  function consentNotice(lifecycle) {
    const host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;right:18px;bottom:96px;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `
      .notice { font: 13px/1.5 system-ui,sans-serif; color: #e8eaed; background: #27313d;
        border: 1px solid #536170; padding: 12px; border-radius: 10px; max-width: 238px;
        box-shadow: 0 4px 16px #0004; }
      p { margin: 0 0 8px; } button { font: inherit; color: white; background: #1967d2;
        border: 0; border-radius: 6px; padding: 7px 12px; cursor: pointer; }
    `;
    const notice = document.createElement('div');
    notice.className = 'notice';
    const message = document.createElement('p');
    message.textContent = GcsI18n.t('consent_required');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = GcsI18n.t('read_terms');
    button.addEventListener('click', async () => {
      try {
        const response = await lifecycle.call(done => chrome.runtime.sendMessage({ type: 'gcs-open-terms' }, done));
        if (!response?.ok) message.textContent = GcsI18n.t('open_terms_toolbar');
      } catch (error) {
        message.textContent = GcsI18n.t('open_terms_refresh');
      }
    });
    notice.append(message, button);
    root.append(style, notice);
    document.documentElement.append(host);
    return host;
  }

  function waitForConsent(lifecycle) {
    return new Promise(resolve => {
      let notice = null, settled = false, accepted = false, observed = false;
      function removeListener() {
        try { chrome.storage.onChanged.removeListener(onChange); } catch (_) {}
      }
      function finish(value) {
        if (settled) return;
        settled = true;
        accepted = value;
        notice?.remove();
        notice = null;
        // Keep watching after acceptance; another tab may remove or replace it.
        if (!value) removeListener();
        resolve(value);
      }
      function apply(value) {
        if (!lifecycle.check()) return;
        if (isAccepted(value)) { finish(true); return; }
        if (accepted) { lifecycle.stop('consent_required'); return; }
        if (!settled && !notice) notice = consentNotice(lifecycle);
      }
      function onChange(changes, area) {
        if (area !== 'local' || !Object.hasOwn(changes, key)) return;
        observed = true;
        apply(changes[key]?.newValue);
      }

      lifecycle.onStop(() => {
        removeListener();
        finish(false);
      });
      if (!lifecycle.check()) return;
      try {
        chrome.storage.onChanged.addListener(onChange);
      } catch (error) {
        lifecycle.failure(error);
        finish(false);
        return;
      }
      lifecycle.call(done => chrome.storage.local.get(key, done), {}).then(stored => {
        // A storage event delivered while the initial read was in flight is
        // authoritative; never activate using an older accepted snapshot.
        if (!observed && lifecycle.check()) apply(stored?.[key]);
      }).catch(error => { lifecycle.failure(error); finish(false); });
    });
  }

  return Object.freeze({ version, key, isAccepted, hasConsent, accept, createPageLifecycle, createFolderStore, waitForConsent });
})();
