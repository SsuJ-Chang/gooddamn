# Gooddamn Cloudflare 遷移實作計畫

## 目前基準

- 在原 repo 的 `refactor/cloudflare` 分支分階段實作。遷移開始時，該分支、`main`、`origin/main` 的本機追蹤紀錄與 `pre-cloudflare-migration` 標籤都指向 `212445f`。
- 本機已用 Node.js 24 跑過 `npm run lint`、`npm run build` 和 `npm test`。17 項單元測試、5 項整合測試皆通過。
- 正式切換前，從 Lightsail 確認實際執行的 commit、容器映像、部署設定與健康檢查。上面的 Git 標籤記錄的是程式碼基準，正式回退使用實際執行過且驗證可用的版本。

## 目標架構

```mermaid
flowchart LR
  Browser[瀏覽器 React + Zustand] -->|頁面與靜態資產| Worker[Cloudflare Worker]
  Browser -->|HTTP 建房、查房與管理操作| Worker
  Browser -->|WebSocket 加房、投票與狀態推送| Worker
  Worker -->|房間 UUID| Room[每房一個 Room Durable Object]
  Worker -->|房間索引、全域配額與管理認證| Registry[每環境一個 Registry Durable Object]
  Registry -->|查詢成員、管理操作| Room
  Room -->|關房與索引清理通知| Registry
```

| 元件 | 責任 |
| --- | --- |
| Worker | 服務 Vite 的 `dist/`、`/health`、`/api/*`、`/ws/*`。同網域使用 HTTPS / WSS。靜態資產啟用 SPA fallback，API、健康檢查和 WebSocket 路徑優先進 Worker。 |
| `RoomDurableObject` | 每個房間 UUID 對應一個物件。SQLite 持久化房間、成員、房主、投票、輪次、到期和封鎖狀態。WebSocket 附件保留重建連線關聯所需的最少資料。 |
| `RoomRegistryDurableObject` | 每個環境獨立的房間索引、名額與同名後綴分配、全域連線名額、管理登入與跨房查詢入口。索引只保存房間中繼資料，成員資料按需向房間取得。 |
| 前端 | 沿用 React、Vite、Zustand、現有頁面、`/room/:roomId` 分享格式和投票結果呈現。把 Socket.IO 相依集中替換成 HTTP 和 WebSocket 傳輸層。 |

先沿用 JavaScript、Fibonacci 選項、每房最多 10 人、全域最多 30 房、房間自建立起兩小時到期，以及既有房主和管理員能力。結果顯示沿用現行規則，例如 `3、3、5、5、8` 凸顯 `5`，全部點數只出現一次時不凸顯，`?` 不列入統計。Lightsail、Express、Socket.IO、Nginx 和 Docker 保留到觀察期結束。

## 實作階段與驗收

| 階段 | 實作內容 | 完成條件 |
| --- | --- | --- |
| 0．基準 | 登記已驗證的分支、標籤和測試。列出現有房間及管理流程作為回歸清單。 | 遷移計畫可用來審查。切換前另補 Lightsail 實際部署版本。 |
| 1．Cloudflare 骨架 | 新增 `worker/index.js`、`wrangler.jsonc` 和本機開發指令。鎖定 Wrangler 版本與 `compatibility_date`。設定 SQLite Durable Object 類別、靜態資產和本機／測試／正式環境的獨立資源。 | Wrangler 本機可開首頁、直接開啟或重整 `/room/:roomId`。`/health` 回 JSON，未知 API 路徑回 404，WebSocket 請求正確抵達 Worker。 |
| 2．共用規則 | 從 `server/roomHandlers.js`、`roomService.js`、`socketProtocol.js` 和 `security.js` 抽出可共用的規則，例如選項、欄位驗證、房主權限、輪次和依成員產生的房間畫面。用小型 CommonJS／ESM 介面沿用同一份規則。 | 舊版測試維持通過，並能獨立測試房間狀態轉換與投票遮蔽。 |
| 3．核心房間流程 | 實作建房、查房、加房、離開、投票、揭曉、重置。建立前端傳輸層並銜接 `createClientStore.js`。實作短暫斷線恢復、過期清理與狀態持久化。 | 本機兩個獨立瀏覽器工作階段能完整投票。斷線重連取回同一成員與本輪狀態，過期房間回到原有的找不到房間畫面。 |
| 4．管理、限制與回歸 | 接上管理登入、登出、房間列表、踢人、關房和清空。移植防護與日誌。補 Workerd 整合測試及完整回歸。 | 所有既有授權、隱藏票數、容量、隔離及封鎖案例都通過，另驗證跨物件失敗回收、休眠與到期。 |
| 5．Cloudflare 測試環境 | 在獨立的 `workers.dev` 或測試子網域部署，測試資料和 Secrets 與正式環境分開。把 Cloudflare 測試接進 CI，測試部署由明確指定的已驗證 commit 觸發。 | 兩個瀏覽器在雲端做完投票與重連。另驗證房間隔離、部署後重連、手機分享連結、用量和回退演練。 |
| 6．正式切換與清理 | 關閉 Lightsail 自動部署、部署 Cloudflare 正式版本並預驗、排空舊房、切換正式網域、觀察。 | 確認首頁、深層連結、WebSocket、管理和回退入口。建議穩定觀察至少七天，再分開處理舊程式、部署金鑰與 AWS 資源。 |

第一個可操作的里程碑是 Phase 3 的雙視窗投票。打開 A 視窗建房，從 B 視窗用分享連結加入。兩人各自投票時只看到自己的點數，房主揭曉後兩邊才看到全票。B 短暫斷線後重新連線，畫面應取回同一輪及自己的票。

新 Worker 優先採用 Wrangler 的 `exports` 宣告 SQLite Durable Object 類別，Phase 1 用鎖定的 Wrangler 版本驗證。`run_worker_first` 明確涵蓋 `/health`、`/api/*` 和 `/ws/*`，正式與測試各自綁定資料。 [Durable Object 類別設定](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/)、[Static Assets 設定](https://developers.cloudflare.com/workers/static-assets/binding/)

### 第一階段本機驗收

- `npm run dev:worker` 會使用 `.env.development` 建置前端並啟動既有的本機 Socket.IO 後端。Wrangler 4.176.0 在 loopback 啟動 Worker，掛載 Vite `dist/` 與兩個本機 Durable Object 綁定。操作方式見 [README](../README.md#cloudflare-workers-本機開發)。
- HTTP 驗證首頁與 JavaScript 資產、房間直連、`GET` 與 `HEAD /health`、未知 API 的 `404`，以及預留 WebSocket 路徑的 `426` 和 `501` 回應。
- Edge 實測首頁建立房間、第二個分頁開啟分享連結並加入，以及重新整理房間網址後再次顯示正確的加入表單。本次房間操作連到既有的本機 Socket.IO 後端，Worker 的原生 WebSocket 和房間持久化於後續階段實作。
- `staging` 與 `production` 已通過 Wrangler 部署試跑（`--dry-run`），實際雲端部署安排於後續階段。

### 第二階段共用規則

- `server/domain/roomRules.js` 負責房間容量、到期、房主轉移、管理權限和依觀看者產生的房間資料。
- `server/domain/votingRules.js` 負責投票、揭曉、重置與輪次檢查。Socket.IO 仍負責連線、確認回覆和廣播。
- `server/domain/roomValidation.js` 定義房號、名稱與指令欄位格式。Socket.IO 與 Worker 的 WebSocket 入口已共用房號驗證。Worker 的建房、投票與持久化會在第三階段接上這些規則。

### 第三階段本機驗收

- `npm run dev:worker` 現在啟動原生 Workers 房間流程。本機前端使用同源 HTTP 建房、查房與取得加入憑證，房間 Durable Object 使用 WebSocket 處理投票、揭曉、重置、離開和房主踢人。Registry Durable Object 負責建房去重、房名與名額。
- 成員憑證保留在原分頁的記憶體中。已加入的成員斷線後有 60 秒可恢復原身分，重連後會取回儲存中的房間快照。重新整理分頁可透過分享連結重新加入。
- 使用兩個獨立 Edge 程序驗證建房、分享連結加入、亮票前遮蔽、揭曉、重連保留同一成員與投票、房主權限和新回合。另可用 `npm run test:worker` 重跑建房與加入去重、實際 Workerd 休眠恢復和最後離房清理。

### 第四階段本機驗收

- 現有管理頁面以同源 HTTP 存取 Workers。管理登入最多保留 30 分鐘，使用 Secure、HttpOnly 與 SameSite=Strict 的 cookie。登出會撤銷 Registry 中的工作階段。管理員清空房間時會回報個別關閉失敗的房號，並保留失敗房間供重試。
- 管理登入失敗以同一個 Registry 計數，連續 5 次會暫停登入 5 分鐘。非本機預覽需設定 `CLIENT_ORIGIN`。連線限額以 Registry 分配為準，滿額時會向房間確認哪些連線仍存在，再回收遺留名額。每 IP 的訊息配額以小批次領取，分頁在背景時暫停管理列表輪詢。
- `npm test` 驗證舊後端回歸與配額、來源、批次失敗等規則。`npm run test:worker` 驗證 Worker 中的房間回歸、真實 WebSocket 名額回收、管理認證、登入鎖定、投票遮蔽、踢人、關房、清空與登出。跨地區實際用量與行為留待 Cloudflare 測試環境驗證。

### 第五階段測試環境操作

- 測試 Worker 名為 `gooddamn-staging`，使用帳號自己的 `workers.dev` 子網域、獨立房間資料與管理密碼。測試環境不綁定正式網域。 [Workers 環境](https://developers.cloudflare.com/workers/wrangler/environments/)、[workers.dev 路由](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)
- 確認 Wrangler 已授權到預定帳號，將 `CLOUDFLARE_STAGING_URL` 設成完整的測試網址，通過 `npm run lint`、`npm test`、`npm run test:worker` 後，執行 `npm run deploy:staging`。`npm run test:worker` 會先產生 Workers 專用前端。若獨立建置，使用 `npm run build:worker`。初次部署可用 `CLOUDFLARE_STAGING_SECRETS_FILE` 指向 Git 未追蹤的 JSON 檔來設定測試用 `ADMIN_PASSWORD`，之後部署會保留已存在的 Secret。
- `.github/workflows/cloudflare-staging.yml` 先跑驗證。部署須從 `refactor/cloudflare` 手動觸發並使用 `cloudflare-staging` GitHub Environment。該環境使用 `CLOUDFLARE_API_TOKEN` Secret 與 `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_STAGING_URL` 變數。新 workflow 需先出現在 GitHub 的預設分支，GitHub 才能接受 `workflow_dispatch`。 [Cloudflare GitHub Actions](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/)、[GitHub 手動觸發條件](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)

### 第五階段雲端驗收

- [Cloudflare 測試站](https://gooddamn-staging.gooddamn.workers.dev) 已部署應用程式 commit `9a61f68`，作用中的 Worker 版本為 `4439ddf8-e108-470c-ac9c-8499e8cdc452`。首頁可開啟，[健康檢查](https://gooddamn-staging.gooddamn.workers.dev/health) 回 HTTP 200 與 `{"status":"ok"}`。
- 兩個獨立的 Edge 工作階段完成建房及從分享網址加房，其中一個模擬手機畫面。另開一房確認成員資料隔離。亮票前只能看到自己的點數，訪客斷線 36.1 秒後恢復同一身分與原票，揭曉後雙方都看到 3 和 5。
- 手機實機驗收通過。使用者從手機開啟 staging 房間的分享連結，成功加入房間，並確認投票與揭曉正常。
- 管理頁驗證登入、房間列表、關閉本次測試房與登出。列表未回傳成員票數，未登入和登出後呼叫管理 API 都回 HTTP 401。
- 重新部署至 `dd0f1deb-ba46-484e-8ed1-323d5fa18b19`，再回滾至 `4439ddf8-e108-470c-ac9c-8499e8cdc452`。兩次都從原分頁重新建立 WebSocket，確認房號、房主身分和原票 8 保留。演練完已清理測試房，並確認原版本接回 100% 測試流量。
- 測試站由本機部署。GitHub 草稿 PR #3 的 CI 與 Cloudflare Staging 驗證工作在 commit `ba2a0b0` 通過，涵蓋 lint、建置、既有測試與 Worker 測試。PR 事件不執行部署工作，手動部署工作仍待 GitHub 預設分支具備該 workflow 後驗證。
- 2026-12-21 查詢 Cloudflare 用量報表，Worker 最近 7 天有 29 次請求，CPU 時間 P50 為 0.756 ms、P99 為 3.5 ms。Durable Objects 的 12 月 21 日用量為 81 次請求、0.256 GB-s、SQL 讀取 111 列及寫入 71 列，SQLite 儲存量為 61.44 kB。這是少量測試的觀察值，請求數與 SQL 讀寫不等於可直接換算的每房成本。

## 房間與通訊細節

- **建房與查房**。HTTP 建房以操作識別碼做有限期去重。Registry 先保留名額與房名，再以同一 UUID 初始化房間並標記可用。初始化失敗或建立者未完成連線時，使用期限回收保留名額與未啟用房間。查房只公開存在與否、房號與名稱。關閉的 UUID 不可透過 join 或重送復活。
- **連線與身分**。每個房間使用自己的 WebSocket。伺服器核發短效的建立者憑證及可恢復的成員憑證，由前端隨第一則連線訊息傳送。成員 ID 與連線 ID 分開，憑證限該房間和該成員，重連只接受目前有效的連線世代。建立、加入逾時時先同步結果或走去重流程。重連採退避，先取完整快照，再恢復操作。
- **指令與回應**。第一版 JSON 協定用 `version`、`type`、`requestId`、`payload` 區分指令，用對應 `requestId` 回應成功或錯誤，伺服器推送 `roomStateUpdated`、`roomExpired` 和 `kicked`。保留既有錯誤碼的對應與前端逾時取消。舊連線的回應、舊輪次的指令和舊快照都應被丟棄。
- **寫入與投票**。Room 遵循先驗證、再寫入、再回覆／推送。投票、揭曉與重置核對 `roundId`，寫入時維護房間狀態版本。逐成員產生快照，揭曉前只附上自己的點數與其他人的投票狀態。逾時的投票、揭曉、重置、踢人和管理操作不自動重送，先取得目前狀態。
- **短暫斷線**。已加入成員斷線後有 60 秒的寬限期，期間保留席位和房主權限，讓同一成員與投票恢復。建房及加房後尚未完成首次連線時只保留 30 秒。明確離開或遭踢時會立即清除成員並撤銷恢復憑證，斷線成員則在寬限期結束後移除、轉移房主或關閉空房。
- **休眠與到期**。用 Hibernation WebSocket API 和連線附件重建連線對應，業務狀態從 SQLite 讀回。每房 Alarm 安排下一個最早的時點，處理房間到期、待清理成員和封鎖期限。清理可重複執行，並在處理指令、查房和名額檢查時比對到期時間。 [WebSocket Hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)、[Durable Object Alarms](https://developers.cloudflare.com/durable-objects/api/alarms/)
- **跨物件一致性**。Registry 的索引以 Room 狀態為準，對關房重試與過期索引做校正。管理清空以批次對現有房間下達可重複執行的關閉，保留失敗房號供重試。避免 Registry 正在等 Room 而 Room 同步反向等待 Registry，清理通知可在回應後送出並可補償。

## 管理與防護

- 管理員功能改為同源 HTTP。沿用現有管理頁、列表輪詢及操作，使用 Secure、HttpOnly 的短效 cookie 和服務端工作階段，登出即作廢。管理寫入驗證 Origin 與管理員工作階段。管理密碼由 Worker Secret 注入。列表只回傳房間與成員必要資料，票數只走房間的成員視圖。
- 延續正式環境 Origin 白名單、嚴格欄位驗證、每則 WebSocket 訊息 16 KiB 限制及每連線事件限速。先保留原本的門檻，包括每 IP 每分鐘 5 次建房、50 條同時連線、全域 500 條同時連線。以 Registry 核發連線名額、關閉時回收並校正遺留名額。用實測確認跨地區登入失敗計數及每 IP 的限制。Cloudflare 的區域 Rate Limiting 可以做入口節流，全域硬上限和管理員鎖定由 Durable Object 的持久狀態負責。 [Workers Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
- 日誌記錄錯誤碼、建房失敗、連線與重連失敗、到期、管理操作和用量，不寫入密碼、憑證、票數或訊息原文。測試跨區限制、同時搶最後一個名額、舊連線晚到的關閉事件、房主重連、揭曉與重置同時進行等情境。

## 驗證與部署

| 驗證場合 | 項目 |
| --- | --- |
| 本機 CI | `npm run lint`、`npm run build`、`npm test`。補 Worker 執行環境測試，涵蓋 SQLite、Alarms、WebSocket、SPA 路由、權限和隱藏票數。 [Cloudflare Vitest 整合](https://developers.cloudflare.com/workers/testing/vitest-integration/) |
| Cloudflare 測試環境 | 建房和分享、投票和揭曉、短斷線與部署後重連、休眠喚醒、房間到期、管理關房、實際 DNS/TLS 與路由。觀察 Worker/DO 請求、執行時間、SQLite 用量與配額，按量測估算方案。 [Workers 定價](https://developers.cloudflare.com/workers/platform/pricing/) |
| 正式環境 | 為部署記錄 Git SHA、Worker 版本和舊版回退點。預驗正式 Worker，正式環境部署由指定的已驗證 SHA 觸發。切換後立即驗證首頁、分享連結、兩人投票與重連、管理登入和關房。 |

## 正式切換與回退

第六階段的部署順序、DNS 條件、驗收時程與回滾操作見[正式切換手冊](cloudflare-cutover.md)。

1. 記錄 Lightsail 實際執行的 SHA、健康狀態和當下 DNS／路由設定。確認 `gooddamn.rj-tw.com` 的 Cloudflare Zone、現有紀錄、TLS 和可回切路徑。合併會改變部署目標的變更前，先處理 `.github/workflows/deploy.yml` 目前在 `main` 的 CI 成功後自動部署 Lightsail 的行為，避免覆蓋回退版本。 [Workers Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
2. 正式 Worker 先在獨立入口預驗，再選低流量時段安排舊房排空。現行舊版沒有暫停建房的開關，優先在管理頁確認房間歸零再切。如果確實需要停建房，先在另一個維護時段部署可動態切換的開關，讓正式切換當下可以暫停建房並等既有房間完成或到期。Lightsail 房間與投票只在舊程序記憶體，重啟會清掉房間，舊房 UUID 也無法在新服務續用。
3. 正式網域一次切至 Cloudflare，讓前端與 WebSocket 一起轉移，已開啟舊頁面的使用者需重新整理。切換後先跑正式冒煙測試，並觀察請求錯誤、連線和管理功能。若核心流程失效、票數提前曝光、跨房資料外洩，或出現持續性建房／重連錯誤，依影響立即回退。
4. 已有穩定 Cloudflare 版本時，可回到與現行 Durable Object 類別及資料格式相容的版本。Worker 版本回退不會把房間資料還原到先前版本。首次上線或整個 Worker 無法使用時，解除／回復網域綁定到保留的 Lightsail 路徑。回切後 Cloudflare 上新建的房間也無法在 Lightsail 續用。 [Workers Rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)
5. 建議保留舊站至少七天。正式狀態穩定並確認回退需求後，再更新 README、AGENTS.md、部署說明及清理舊資源。
