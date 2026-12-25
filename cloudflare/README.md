# ImageHero 線上貼圖包服務

Cloudflare Workers + D1 + R2。v1.3 提供免邀請金鑰的自動裝置登記、濫用防護，並延續不公開列表的貼圖包連結、雲端收藏、背景上傳、跨套件 SHA-256 去重與失敗續傳。只有使用者明確同意分享、且具備分享授權的套件才進入佇列；接收者不需要帳號或邀請碼即可收藏。現有本機功能不依賴此服務。

## 1. 更新既有正式環境（v1.2 → v1.3）

既有的 Worker、D1、R2 與 PUBLISH_KEY 可直接沿用。不必建立新資源或重新上傳既有套件。先套用新增的資料庫 migration，再部署 Worker：

```sh
cd cloudflare
npm install
npm test
npx wrangler d1 migrations apply imagehero-packs --remote
npx wrangler deploy
curl https://imagehero-packs.ghostwolf90.workers.dev/health
```

Migration 0004 新增獨立容量巡檢狀態表，不修改貼圖包、圖片或裝置資料。Migration 0003 新增匿名裝置分類及發布額度紀錄，既有裝置仍屬邀請制管理裝置，已發布的套件、ID、R2 圖檔與連結保留。既有 PUBLISH_KEY 僅在 Worker 及管理 CLI 使用，另外作為每日網路來源雜湊的伺服器端金鑰，不需要重新設定或提供給一般使用者。完成 migration 與 Worker 部署後，重新載入 v1.3.0 擴充功能並閱讀新條款；第一次經授權發布時自動登記裝置。

### 新環境才需要建立資源

需要 Node.js 22+、npm，以及具備 Workers、D1、R2 建立權限的 Cloudflare 帳號。先在 Cloudflare 啟用 R2（可能要求付款資訊；請先確認方案與額度）。

在專案根目錄執行：

```sh
cd cloudflare
npm install
npx wrangler login
npx wrangler d1 create imagehero-packs
npx wrangler r2 bucket create imagehero-packs
```

將 D1 建立指令回傳的真實 `database_id` 填入 `cloudflare/wrangler.toml`（目前已填入既有正式環境 ID）。若名稱已存在，先確認資源屬於本專案，不要直接覆蓋其他服務。R2 bucket 應保持 private，**不需啟用公開 bucket**。

```sh
npx wrangler d1 migrations apply imagehero-packs --remote
npx wrangler deploy
npx wrangler secret put PUBLISH_KEY
```

在 secret 提示輸入自訂的高熵管理發布金鑰（至少 16 字元；建議以 `openssl rand -hex 32` 產生）。不要將實際金鑰寫入程式碼、Git、貼圖連結或 Chrome 發布套件。部署後以實際 Worker HTTPS origin 執行：

```sh
cd ..
node cloudflare/configure-extension.mjs https://YOUR-ACTUAL-WORKER.workers.dev
```

此指令設定擴充功能的 API origin，並僅授予該服務域名的 host permission。未配置 origin 時線上功能隱藏，本機與 Telegram 功能仍正常。可用 `curl https://YOUR-ACTUAL-WORKER.workers.dev/health` 確認服務回應。

## 2. Chrome 測試

1. 在 `chrome://extensions` 重新載入未封裝的 `gchat-stickers/`。
2. 更新後閱讀並同意新條款，再重新整理 Google Chat。
3. 建立一個測試專用貼圖資料夾，放入自行製作或已取得分享授權的 PNG 與 GIF（不要使用私人或公司資料）。
4. 選擇該分類 → 分類列旁的「⋯」→「發布貼圖包」，名稱自動帶入分類名稱（可修改），作者收進選填資訊；確認分享授權即可，不需要輸入任何 ImageHero 金鑰。
5. 確認上傳授權，套件會存入背景佇列。關閉面板、斷網後恢復，應可繼續；發布完成後應看到整包預覽、貼圖張數及關閉按鈕；發布者已擁有貼圖，無須再收藏。
6. 選擇已發布分類的一張貼圖，確認聊天室草稿只新增圖片，不新增套件網址或修改原有文字，且不自動送出。
7. 在另一個 Chrome 設定檔安裝相同 endpoint 的擴充功能，點擊圖片（若 Google Chat 保留檔名識別），確認能直接預覽整組並按一下「下載」。預覽不顯示作者、容量、授權聲明、複製連結或資料夾選擇器；既有連結仍可從「⚙️ 設定 → 線上貼圖包」匯入。
8. 未擁有套件時顯示下載按鈕；按下後自動取得 manifest、加入貼圖面板分類、切換至該分類並關閉預覽。再次開啟同一套件或發布者已擁有完整本機套件時，僅顯示關閉按鈕。本機檔案缺少或雜湊不符時可重新下載（加入雲端分類）。確認不需要選取本機資料夾、重複操作不產生新分頁、傳送時仍使用原始貼圖；網路失敗時保留預覽讓使用者重試。Google Chat 若移除檔名識別，單靠圖片無法還原來源，既有外部套件連結仍可從「⚙️ 設定 → 線上貼圖包」匯入。

不安裝擴充功能的人也能透過套件 URL 開啟唯讀網頁預覽，再安裝 ImageHero。

## 3. 本機開發

```sh
cd cloudflare
npm install
cp .dev.vars.example .dev.vars
# 編輯 .dev.vars，填入測試金鑰
npx wrangler d1 migrations apply imagehero-packs --local
npm run dev
# 在另一個終端機，專案根目錄：
node cloudflare/configure-extension.mjs http://127.0.0.1:8787
```

本機 HTTP 僅接受 loopback origin；正式部署必須使用 HTTPS。Chrome 載入時請重新載入擴充功能。不要將本機測試 endpoint 放入正式商店套件。

不需 Wrangler 即可執行 API 契約及 client 端測試（Node.js 22.13+，使用 node:sqlite）：

```sh
cd cloudflare
npm test
```

測試採 SQLite 與記憶體 R2 adapter，並非實際 Cloudflare 整合驗證。正式上架前仍需在 Cloudflare 部署環境與兩個真實 Chrome 設定檔驗證。

## 4. API 契約

| 方法 / 路徑 | 認證 | 行為 |
|---|---|---|
| GET /health | 無 | 健康檢查 |
| GET /api/admin/storage | 獨立 `MONITOR_KEY`（選配） | 唯讀取得最近容量巡檢與告警狀態；未設定時拒絕存取 |
| POST /api/sync/device/auto | 無使用者金鑰；限流及 D1 額度 | 首次分享自動登記隨機裝置憑證 |
| POST /api/sync/device | 管理發布金鑰 | 相容既有邀請制管理裝置與 CLI |
| POST /api/sync/prepare | 裝置憑證 | 建立或恢復 draft，回傳尚缺少的 SHA-256 |
| PUT /api/sync/packs/:id/objects/:hash | 套件撤回金鑰 | 驗證並儲存缺少的圖檔 |
| POST /api/sync/packs/:id/finalize | 套件撤回金鑰 | 所有圖檔備妥後才正式發布 |
| GET /api/sync/packs/:id | 套件撤回金鑰 | 查詢同步狀態 |
| POST /api/packs | 發布邀請金鑰 | 相容 v1.1 的 draft 建立 |
| PUT /api/packs/:id/stickers/:position | 套件撤回金鑰 | 提交單張原始圖片；驗證大小、格式簽章與 SHA-256 |
| POST /api/packs/:id/publish | 套件撤回金鑰 | 全部檔案上傳才轉為 published |
| GET /api/packs/:id | 持有 Pack ID | 取得 published manifest；v2 準備中回傳 202 |
| GET /api/packs/:id/stickers/:position | 持有 Pack ID | 取得原始圖片；未發布不可下載 |
| GET /p/:id | 持有 Pack ID | 不索引的網頁預覽 |
| DELETE /api/packs/:id | 套件撤回金鑰 | 立即停用連結；無其他引用的圖檔由排程清理 |

每包最多 200 張、單張 5 MiB、整包 100 MiB。支援 PNG/APNG、GIF、JPEG、WebP、AVIF。保留原始位元組，不會主動上傳 SVG 或不支援格式。Chrome 透過 service worker 限定 API 路徑；雲端收藏的貼圖會於顯示或傳送時取檔，既有本機貼圖不必經過後端。發布後為不可變 snapshot；改版需重新發布為新 ID。

## 5. v1.3 資料流與容量策略

- **已在雲端的套件**：收藏只將 manifest（ID、名稱、雜湊、圖片索引）存入擴充功能 IndexedDB，不重新上傳、不建立本機圖片資料夾。需要顯示或傳送時取檔並驗證雜湊；面板以最多 16 MiB / 24 張的記憶體 LRU 快取減少重複下載。預覽的「下載」會自動完成收藏並開啟新分類，不提供額外的離線下載選項。已收藏同一 ID 或本機關聯資料與實際檔案雜湊完全相符時，預覽仍可開啟，但不顯示下載按鈕。
- **新本機／Telegram 套件**：使用者明確勾選分享並確認再散布授權後，建立不可變 snapshot（首次上傳自動登記 256-bit 隨機裝置憑證），暫存至 IndexedDB。背景 service worker 使用 Chrome alarms 連線續傳，無須讓面板或匯入頁保持開啟；Chrome 關閉時暫停，下次啟動恢復。佇列上限 256 MiB；發布完成或取消後清理暫存。
- **跨套件去重**：D1 以 SHA-256 唯一索引記錄內容，Worker 只要求缺少的物件，R2 以條件寫入防止重複存放。同一來源 ID 收藏與再分享不新增套件；不同來源若有完全相同的檔案可共用儲存，但保有自己的套件名稱、作者、授權及撤回權限。不同轉檔結果不視為同一檔案。
- **分享連結**：遠端 draft 建立後即可提供等待發布的連結；發布前不可取得圖檔。一旦完成，同一個 ID 自動可供收藏。尚未連線建立 draft 的本機貼圖仍可正常傳送，暫時無整包連結。
- **網路與快取**：雲端收藏不是永久離線備份。尚未快取的圖檔需要網路，擴充功能不會刪除使用者既有本機圖片。

## 6. 上線檢查／限制

### 免金鑰發布與濫用防護

`PUBLIC_ENROLLMENT = "true"` 開放自動登記及新匿名套件；改為 `"false"` 並部署可暫停新登記與新的匿名套件，既有發布／收藏連結與已準備的同步仍可使用。如遇濫用或緊急容量問題，可改 `PUBLIC_UPLOADS_PAUSED = "true"` 並部署，暫停所有匿名登記、建立與既有 draft 圖片上傳／完成發布（回傳 503，Retry-After 3600 秒）；已發布貼圖讀取、查詢同步狀態、撤回及邀請制管理裝置仍可使用。恢復時改回 `"false"`。匿名裝置首次分享時在 Chrome 本機產生高熵隨機裝置憑證，Worker 只保存雜湊；網路回應遺失會重用同一憑證，不會產生新裝置。原本邀請制裝置及管理 CLI 維持相容，管理金鑰不會送入一般擴充功能。

| 防護 | 預設值 |
|---|---|
| 全站實際及預留物件容量 | 1 GiB |
| 新匿名套件可使用的全站實際／預留容量總量 | 768 MiB（留管理用途空間） |
| 全站／匿名套件數量 | 200／150 組 |
| 全站／匿名活躍發布裝置 | 100／90 |
| 新匿名裝置每日 | 同網路來源 5、全站 25 |
| 單匿名裝置使用中套件／邏輯容量 | 10 組／150 MiB |
| 匿名新套件每日 | 每裝置 3 組、同網路來源 10 組、全站 25 組 |
| 所有匿名新套件每日邏輯容量 | 256 MiB |
| 邊緣請求限制 | 讀取每 IP／IPv6 /64 每分鐘 600；寫入每來源與經驗證裝置每分鐘各 180；裝置登記每來源每分鐘 10 |

D1 單一交易檢查新套件、容量及每日發布額度；刪除套件不會退回當日額度，逾期 draft 僅允許相同 ID、內容與擁有權恢復（每日額度紀錄保留約 7 天）。撤回會留下短期標記阻止重播。讀寫超限回傳 429；擴充功能遵循 Retry-After，容量額度等候至少一小時再重試。IP 採 Cloudflare 管理的 CF-Connecting-IP，不採 X-Forwarded-For；IPv6 以 /64 聚合，D1 只保存伺服器金鑰與 UTC 日期衍生的 HMAC，不保存明文 IP。每日以 UTC 00:00 重置。排程清除過期紀錄及沒有套件或近期發布歷史的閒置匿名裝置，已撤銷的憑證雜湊保留防止重登。

Cloudflare Rate Limiting binding 的 namespace_id 以本專案專用值設定（90174101–90174103）；若同帳號其他 Worker 使用相同 ID，請改成未使用的值。Rate Limiting 是每個邊緣位置的近似限流，並非全站嚴格計數；嚴格的全站發布/容量限制由 D1 負責。不保證完全阻擋多來源機器人、流量攻擊、侵權或費用超額。正式大規模公開前需設定 Cloudflare 帳號級帳務用量警示/WAF，並評估 Turnstile、個人帳號、檢舉及管理撤回流程。
- R2 保持 private，圖片只透過 Worker 讀取。D1 儲存套件金鑰的 SHA-256，管理金鑰留在發布者本機 Chrome 設定檔，未額外加密。勿分享 Chrome 設定檔或遺失管理金鑰；管理員可透過 Cloudflare 後台處理遺失金鑰的套件。
- 管理裝置每個最多 50 組；全站容量及套件計數包含草稿及等待清理的物件，不是流量或費用硬上限。圖片 URL 持有人可再次分享；撤回不會刪除先前下載的副本。
- 24 小時未發布的草稿及撤回未完全清除的物件由每小時排程逐批重試；不自動刪除正常 published 套件。
- Google Chat 不提供原生的 ImageHero Pack ID。本擴充功能在已發布/收藏且未改動的圖檔上加註附件檔名識別，不修改聊天草稿的文字或自動附加網址。因此一張貼圖點選整包的體驗取決於 Google Chat 是否保留檔名識別；預覽不提供複製分享連結的操作，既有外部連結仍可匯入。**未透過 ImageHero 發布的普通聊天圖片沒有可找回的整包來源。**
- 舊版下載的本機分類仍能辨識既有完整的關聯資料；未完成或檔案雜湊不符的分類不視為已擁有，不會覆蓋或移除使用者原有檔案。
- 正式上架前重新檢查 Chrome Web Store 資料揭露、隱私政策、權限、智慧財產權及侵權處理機制。此版本並未替任何第三方貼圖取得散布授權。

### 每 15 分鐘容量巡檢（不影響使用者介面）

- `*/15 * * * *` 獨立巡檢；原有 `15 * * * *` 仍每小時清除過期草稿及垃圾物件。Cloudflare Cron 依 UTC 執行。
- D1 每次按入場配額使用的相同三個項目計算：舊版套件保留容量 + CAS 物件（含 reserved / ready / deleting）+ 舊版待清除物件；不把共用物件或已保留的上傳重複計數。
- R2 另用 `list` 查核 bucket 實際物件大小（包含未被 D1 記錄的物件）。每次最多 4 頁、每頁最多 1,000 個物件，未完成的 cursor 存在 D1，下次接著掃；不下載圖片、不自動移除任何物件。物件很多時，完整盤點可能跨多次排程；R2 的結果是非原子盤點，不是即時帳單用量。
- 以 D1 帳列容量、最近完整 R2 盤點及目前部分盤點的最大值判斷兩條容量線。各是在全站 1 GiB 和匿名發布上限 768 MiB 的 80%（警戒）、90%（危急）、100%（額度已滿）。原本 D1 原子配額拒絕仍生效，不會由巡檢自動提高上限或刪除已發布套件。
- 每次巡檢更新 `storage_monitor` 單筆快照並寫入 Workers Logs；等級變化、恢復、R2 查核失敗或盤點逾 4 小時未完成時寫入告警，未恢復的相同狀態每 24 小時提醒一次。查詢時若最新巡檢距現在超過 45 分鐘，標示 `stale`，不可視為正常。巡檢完全無法執行時 Cron 會回報失敗。
- 目前**不啟用 Email 或其他外部通知**；告警先保留在 Workers Logs。Cloudflare Dashboard → Workers & Pages → imagehero-packs → Observability → Logs，可過濾 `ImageHero storage alert`、`ImageHero storage patrol` 或 `ImageHero storage patrol failed`。不需在 Chrome 擴充功能中提供管理設定。

部署前先套用 migration，避免巡檢找不到資料表：

```sh
cd cloudflare
npm test
npx wrangler d1 migrations apply imagehero-packs --remote
npx wrangler deploy
```

也可以透過 D1（需要登入 Cloudflare）讀取最新狀態：

```sh
npx wrangler d1 execute imagehero-packs --remote --command "SELECT checked_at, snapshot_json, alert_key, last_alert_at FROM storage_monitor WHERE id=1"
```

選配遠端唯讀查詢：使用獨立、至少 32 字元的隨機 `MONITOR_KEY`，切勿沿用發布金鑰或放在 Chrome 擴充套件、URL、Git。未設定時 API 回傳 403，且不會查詢資料庫。可在自己已登入 Wrangler 的終端機設定：

```sh
openssl rand -hex 32 | npx wrangler secret put MONITOR_KEY
```

如需留存金鑰，改以密碼管理器產生、儲存後在 `npx wrangler secret put MONITOR_KEY` 提示中貼上。查詢時以 `Authorization: Bearer` header 傳送，端點 `/api/admin/storage`，尚未巡檢會得到 `pending`。不需要此端點可不設定 secret。

#### 安全及成本邊界

現有保護包括不公開 ID、管理與擁有者金鑰雜湊、圖片大小/格式簽章/SHA-256 驗證、D1 原子配額，以及 IP/裝置限流。匿名登記並不等同真實身分驗證，分散式濫用仍可能消耗 Workers/D1/R2 請求次數；圖片格式簽章不是完整的影像解碼或惡意內容掃描。R2 bucket 必須保持 private，敏感圖片不可發布。這次巡檢針對單一 bucket 的容量與 D1 配額，不是全 Cloudflare 帳號費用監控；另建 Cloudflare Budget Alert 追蹤帳號級支出，並按需要部署 WAF/Turnstile。若發布金鑰曾貼到聊天、日誌或其他不安全管道且之後沒有旋轉，應立即旋轉；已登記的管理裝置與套件擁有者金鑰不需重新發布。

## 7. 批次發布既有 `stickers/` 分類

`publish-local-packs.mjs` 會逐一讀取 `stickers/` 的第一層分類、檢查大小與雜湊，一個分類建立一組貼圖包。預設僅檢查，不連線：

```zsh
node cloudflare/publish-local-packs.mjs --dry-run
```

若要一次發布既有 TGS1～TGS5，且已確認全部具有再散布授權，可在專案根目錄執行：

```sh
bash cloudflare/sync-tgs-to-r2.sh --confirm-rights
```

此管理用工具限定五個分類，先檢查檔案。首次無管理裝置憑證時會旋轉 Cloudflare 的 `PUBLISH_KEY`（原金鑰失效），新金鑰僅暫存在該次 shell 記憶體，不回顯或寫入檔案；後續重跑沿用本機管理裝置憑證與發布紀錄。命令需在已登入 Wrangler、可連線 Cloudflare 的終端機執行。`--confirm-rights` 表示操作者已確認五組素材的分享授權與不公開列表發布。

其他分類或不希望旋轉金鑰時，可使用原批次工具：

確定整組素材具有再散布授權後，在自己的 zsh 終端機輸入發布金鑰（不回顯、不寫入命令歷史）：

```zsh
read -s "PUBLISH_KEY?發布邀請金鑰："
echo
PUBLISH_KEY="$PUBLISH_KEY" node cloudflare/publish-local-packs.mjs --publish
unset PUBLISH_KEY
```

工具會詢問授權來源說明及明確的分享確認；若各組授權不同，使用 `--folder TGS1` 等參數逐組操作；可重複指定 `--folder` 來限定要發布的分類。發布成功後在該分類寫入 `.imagehero-pack.json`，讓擴充功能辨識來源 ID；重新整理貼圖面板即可生效。原始圖檔不會改動。

管理憑證保存在本機 `cloudflare/.local-pack-publish.json`（Git 忽略，Unix 檔案權限 0600），而不是 Chrome 設定檔。請妥善保管：

```sh
node cloudflare/publish-local-packs.mjs --list
node cloudflare/publish-local-packs.mjs --revoke PACK_ID
```

批次工具遇到暫時性網路失敗、服務錯誤或邊緣限流會自動退避後重試；永久額度或授權錯誤會停下，不會反覆請求。上傳中斷時可使用相同分類和相同授權文字重跑，以原 draft 繼續上傳；v2 draft 逾期後可用同一份本機紀錄重新準備並補傳缺少的物件。請勿將管理憑證貼入聊天或提交 Git。
