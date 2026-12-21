<div align="center">
  <img src="gchat-stickers/icons/icon-128.png" width="112" alt="貼圖英雄圖示">
  <h1>貼圖英雄 · ImageHero</h1>
  <p>讓 Google Chat 的每一句話，多一點表情。<br>把喜歡的貼圖整理好，想用的時候隨手就找得到。</p>
  <p><strong>Chrome 123+ · Manifest V3 · 繁體中文 / English / 日本語</strong></p>
  <p><a href="https://chromewebstore.google.com/detail/giabdmiaplhplbngilbdilanifkcbceb?utm_source=item-share-cb"><strong>✨ 前往 Chrome 線上應用程式商店下載 · Get Sticker Hero</strong></a></p>
  <img src="上架準備/通用螢幕截圖-01-1280x800.jpg" width="720" alt="貼圖英雄功能介紹">
</div>

## 關於貼圖英雄

貼圖英雄（Sticker Hero）是一款專為 Google Chat 網頁設計的 Chrome 擴充功能。無論是工作上的一句「收到！」，還是日常聊天時想分享的 GIF，都可以從自己的本機貼圖庫快速找到合適的圖片，直接放進訊息輸入框。

你可以使用現有的圖片資料夾、收藏最常用的貼圖，甚至把已取得使用授權的 Telegram 貼圖包帶進 Google Chat。

## 主要功能

| 功能 | 說明 |
| --- | --- |
| 📂 貼圖分類 | 依本機資料夾自動分類，支援多個貼圖資料夾。 |
| 🔍 快速搜尋 | 在聊天輸入框輸入 `;關鍵字`，即可搜尋貼圖檔名與分類。 |
| 📌 常用貼圖 | 釘選喜愛的貼圖，並快速查看最近使用的貼圖。 |
| 🖼️ 圖片與動畫 | 支援常見圖片格式及 GIF 動畫，可調整送出尺寸。 |
| 📥 彈性匯入 | 支援拖曳本機圖片及透過 Telegram 官方 API 匯入貼圖包。 |
| 🎨 個人化設定 | 自訂浮動按鈕、圖案、大小，以及淺色與深色主題。 |
| 🏆 英雄任務 | 完成每日任務、累積經驗值、提升等級並解鎖成就徽章。 |

![貼圖面板操作示意](上架準備/貼圖面板-操作示意-1280x800.png)

<sub>貼圖面板操作示意，使用自建圖庫與測試聊天室。</sub>

## 快速開始

### 安裝擴充功能

歡迎到 [Chrome 線上應用程式商店](https://chromewebstore.google.com/detail/giabdmiaplhplbngilbdilanifkcbceb?utm_source=item-share-cb) 安裝貼圖英雄，點選「加到 Chrome」，就可以開始享受更有趣的聊天體驗！

### 從原始碼安裝（開發與測試）

1. 確認使用 Chrome 123 或以上版本。
2. 下載 [ImageHero 專案](https://github.com/ghostwolf90/ImageHero)（點選 Code → Download ZIP），並解壓縮。
3. 在 Chrome 網址列開啟 `chrome://extensions`，啟用「開發人員模式」。
4. 點選「載入未封裝項目」，選擇解壓縮後的 `gchat-stickers` 資料夾。
5. 開啟 [Google Chat](https://chat.google.com/)，閱讀並同意使用條款後即可開始使用。若已開啟聊天頁面，請重新整理。

### 使用自己的貼圖

1. 準備一個專用貼圖資料夾，放入喜歡且具有使用權的圖片。
2. 開啟貼圖面板，從「＋匯入」選擇「加入資料夾」，並授予存取權限。
3. 點選聊天輸入框，再選擇貼圖即可插入圖片。確認內容後，按 Enter 送出。

試試在聊天輸入框輸入 `;開心`，就能直接搜尋相關貼圖，使用方向鍵瀏覽結果，按 Enter 或 Tab 選取。按 Esc 可以關閉搜尋。

### 匯入 Telegram 貼圖包（選用）

使用 Telegram 官方 [@BotFather](https://t.me/BotFather) 建立自己的 Bot，並取得 Bot Token。在貼圖面板選擇「＋匯入 → Telegram 貼圖包」，填入 Token、貼圖包連結，並選擇要儲存的本機資料夾，即可匯入具有使用授權的貼圖。

靜態貼圖會轉為 PNG，支援的動態 TGS 和 WebM 貼圖會轉為 GIF，方便在 Google Chat 使用。

更多設定、快捷鍵及詳細匯入步驟，請參閱 [完整使用手冊](gchat-stickers/README.md)。

## 隱私與相容性

- 貼圖管理、圖片轉換與縮放在本機進行，個人設定及英雄任務進度保存在 Chrome 設定檔。
- Telegram 匯入僅在使用者主動操作時連線至其官方 API。Bot Token 預設只保留於目前 Chrome 工作階段，也可自行選擇記住或清除。
- 此版本沒有開發者營運的資料接收伺服器、分析或廣告程式。插入的圖片由 Google Chat 處理。
- 目前支援獨立的 Google Chat 網頁，Gmail 內嵌的 Chat 尚未支援。

完整資訊請參閱 [隱私政策](上架準備/隱私政策.html) 與 [使用手冊](gchat-stickers/README.md)。使用貼圖時，請尊重原作者的素材授權及所在組織的使用規範。

## 給開發者

專案採用 Chrome Manifest V3、JavaScript、HTML 與 CSS，圖片處理使用隨擴充功能提供的本機轉檔元件。

| 目錄 | 內容 |
| --- | --- |
| [`gchat-stickers/`](gchat-stickers/) | Chrome 擴充功能與多語系介面 |
| [`上架準備/轉檔原始碼/`](上架準備/轉檔原始碼/) | 圖片轉檔原始碼及重新建置方式 |
| [`上架準備/`](上架準備/) | 商店素材、隱私政策及發布文件 |

可直接載入 `gchat-stickers` 進行開發測試。第三方元件及其授權請見 [Third-party notices](gchat-stickers/vendor/THIRD-PARTY-NOTICES.md)。

## 歡迎交流

如果你也喜歡用貼圖讓工作或聊天更有趣，歡迎試試 ImageHero！遇到問題、有功能建議，或想到更好玩的使用方式，都歡迎透過 [GitHub Issues](https://github.com/ghostwolf90/ImageHero/issues) 分享。

如果這個小工具讓你的日常多了一點樂趣，也歡迎給專案一顆 ⭐。

---

**English overview** — ImageHero (Sticker Hero) is an independent Chrome extension for managing and inserting your own stickers in Google Chat. It supports local libraries, GIFs, quick search, favorites, authorized Telegram sticker pack imports and daily Hero quests. The interface is available in Traditional Chinese, English and Japanese. Get started by installing Sticker Hero from the [Chrome Web Store](https://chromewebstore.google.com/detail/giabdmiaplhplbngilbdilanifkcbceb?utm_source=item-share-cb).

貼圖英雄為獨立開發的非官方工具，與 Google 或 Telegram 無隸屬或背書關係。
