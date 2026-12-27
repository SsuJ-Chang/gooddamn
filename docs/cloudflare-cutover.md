# 第六階段 Cloudflare 正式切換手冊

PR #3 已合併，staging 已驗證房間、投票、重連、手機分享與回滾。正式 Worker 已部署至獨立預驗網址，功能預驗已由使用者回報完成。正式 DNS 代管已移至 Cloudflare，Gooddamn 目前透過 Cloudflare 代理連到 Lightsail。正式網域切換及 Lightsail 回退點核對仍待執行。

## 已完成的 DNS 移轉與代理驗收

| 項目 | 驗收結果 |
| --- | --- |
| DNS 紀錄比對 | 逐筆比對 GoDaddy 匯出檔、GoDaddy 權威 DNS 及兩台 Cloudflare 權威 DNS。5 筆 A、5 筆 CNAME 和 Google 網域驗證 TXT 共 11 筆紀錄內容一致。 |
| 正式 DNS 委派 | GoDaddy 的 `ns27.domaincontrol.com` 與 `ns28.domaincontrol.com` 已換成 `anastasia.ns.cloudflare.com` 和 `corey.ns.cloudflare.com`。Cloudflare 控制台顯示 Active，.com 註冊局和 `8.8.8.8` 已回傳新委派。`1.1.1.1` 清除 `rj-tw.com` 的 NS 快取後，一般 DNS 和 DNS over HTTPS 均回傳新委派。 |
| Gooddamn 代理與 HTTPS | 只有 `gooddamn.rj-tw.com` 的 A 紀錄開啟 Proxied（橘雲），來源仍為 Lightsail 固定 IP `3.113.51.58`。正式首頁回 HTTP 200，帶有 Cloudflare 的 `CF-RAY`。 |
| Lightsail 房間流程 | 兩個獨立的 Edge 工作階段經由正式網域連上既有 Socket.IO 的 WSS。房主建房，訪客從分享網址加入，兩人分別投 3 與 5，揭曉後雙方看到相同票數。兩個驗收帳號均已離房。 |
| 其他網站 | `rj-tw.com`、`blog`、`civic-record`、`jp50`、`jp-resorts` 維持 DNS only（灰雲），HTTPS 首頁均回 HTTP 200。 |

目前的正式流量經 Cloudflare 代理到 Lightsail。日後切換應用程式時，優先評估保留現有 A 紀錄並新增精確的 Worker Route。若在新增 Route 前需要回退代理，將 Gooddamn 單筆 A 紀錄改回 DNS only，並驗證 HTTPS 與 Socket.IO 可直連 Lightsail。

## 一、準備回退點與部署流程

### Lightsail 回退點紀錄

使用者提供的 SSH 畫面顯示，專案 Git HEAD 為 `212445fd10403fcb0694090e72a5dbe6d86bbeed`。以 `docker-compose.prod.yml` 查詢時，後端容器運作中且健康，前端容器運作中。後端映像 ID 為 `4547fd2743ae`，前端為 `6eec3d69ea89`，兩者標籤皆為 `latest`。容器已運作約兩週。Git HEAD 與映像 ID 分別記錄，畫面無法單獨證明映像的建置來源 SHA。切換前保留容器及映像，並再次確認房間數為零。

### 正式部署與預驗紀錄

- `Deploy to Lightsail` 已停用，合併前後查詢均無未完成的部署。PR #3 已合併，`main` CI 通過。
- [Cloudflare Production Actions](https://github.com/SsuJ-Chang/gooddamn/actions/runs/52067853110) 首次執行因 `ADMIN_PASSWORD` 存在 Variables 而失敗，修正至 Environment secrets 後重跑成功。
- 部署來源 `e845b1c`，Worker 版本 `54917aed-a33b-49c8-954d-d808947aa944`。外部查詢 [預驗健康檢查](https://gooddamn-production.gooddamn.workers.dev/health) 回 HTTP 200 與 `{"status":"ok"}`。
- 使用者回報已完成獨立預驗站的建房、分享加房、兩人投票、揭曉、斷線重連保留原票，以及管理頁登入、關房與登出。此項為使用者手動驗收回報。

- `.github/workflows/cloudflare-production.yml` 僅支援手動觸發，限制 `main`，先跑 lint、既有測試與 Worker 測試，部署前核對遠端 `main` SHA。正式部署使用獨立的 `cloudflare-production` Environment 並序列化執行。
- Environment Secrets 需設定 `CLOUDFLARE_API_TOKEN` 和 `ADMIN_PASSWORD`。Variables 需設定 `CLOUDFLARE_ACCOUNT_ID` 和 `CLOUDFLARE_PRODUCTION_URL`。URL 須為 `https://gooddamn-production.<account-subdomain>.workers.dev`。
- `npm run deploy:production` 僅允許 GitHub Actions 在 `main` 的已檢查 SHA 執行。管理員密碼透過暫存 Secret 檔上傳，結束後刪除。可用 `npm run deploy:production -- --dry-run` 在設定上述 URL 後進行本機試跑。
- 正式 Worker 啟用獨立 `workers.dev` 預驗入口，並暫時允許該來源及正式網域。此入口公開可連線，驗收後應另行調整設定關閉入口並移除該來源。部署不建立正式網域 Route 或 Custom Domain。
- 首次部署前確認 Worker 已存在且部署 Token 有權限。若帳戶無法對尚未建立的 Worker 授權，需另外核准首次建立所需權限，完成後收回額外權限。
- `deploy.yml` 原會在 `main` 的 CI 成功後部署 Lightsail，目前已停用。回切前保留 Lightsail 既有服務。

| 工作 | 執行方式與通過條件 |
| --- | --- |
| 記錄 Lightsail 回退點 | 記錄實際執行的 Git SHA、前後端容器映像 ID、Docker Compose 服務狀態、健康檢查與可用的管理入口。確認既有站能建房、加房、投票與揭曉。保留執行中的容器與可用映像。 |
| 記錄正式網域 | Zone、Gooddamn A 紀錄與代理狀態已驗收。切換前再確認 TTL、TLS 模式、既有 Worker Routes 或 Custom Domain，並把可供還原的紀錄放在維護人員可存取的位置。 |
| 凍結 Lightsail 自動部署 | 經核准後，先在 GitHub 停用 `Deploy to Lightsail`，並確認排隊和執行中的部署已結束。停用 workflow 不會取消已存在的執行。確認這一步完成後，才安排草稿 PR #3 的後續合併。 |
| 確認切換權限 | 分別確認 GitHub workflow 操作、Cloudflare Worker 部署、Zone 路由和 DNS 回退的操作者與權限。現有 Wrangler 授權曾用於 Workers 部署，Zone 操作權限須另行確認。 |

GitHub 的 `workflow_dispatch` 要求 workflow 檔案先存在於預設分支。正式執行時，先完成上表的凍結與核對，再合併經核准的變更。保留原本的 PR 驗證，並由 GitHub Actions 執行以下兩次部署。[GitHub 手動執行條件](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)、[停用 GitHub workflow](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows)

1. **先驗證 staging 部署工作。** 從允許的 `refactor/cloudflare` ref 手動觸發，核對執行的完整 Git SHA。由 workflow 跑 lint、既有測試、Workers 測試，再建置和部署。確認目的地是 `gooddamn-staging`、`/health` 回 HTTP 200 且 JSON 的 `status` 為 `ok`。記錄 GitHub run URL、Git SHA 與 Worker 版本，並再次以兩個瀏覽器完成一輪投票。
2. **補正式部署工作。** 用獨立的 `cloudflare-production` GitHub Environment、部署憑證及 `ADMIN_PASSWORD` Secret。限制 workflow 只能部署已驗證的正式分支 SHA，串接測試與建置，序列化正式部署，將部署目標固定為 `--env production`。若採用 environment 審核功能，先確認 GitHub 方案與設定可用。部署工作需要輸出 Git SHA、Worker 版本與健康檢查結果。正式 DNS 或路由切換保留為獨立操作。
3. **預驗正式 Worker。** 將候選版本部署到 `gooddamn-production`，使用獨立的臨時 HTTPS 入口做驗收。若臨時入口需要同源建房及 WebSocket，讓 `CLIENT_ORIGIN` 在預驗期間接受該來源，並確認正式來源也在允許清單。驗證 TLS、首頁、重整房間連結、兩人投票與揭曉、30 秒以上且 60 秒內重連保留原票，以及管理登入與關房。清理驗收房並記錄版本。完成正式網域驗收後，移除臨時入口及其來源；若需再發布版本，記錄新的版本 ID 並重跑正式冒煙測試。

## 二、正式網域切換

以同一網域切換所有路徑，讓首頁、靜態資產、API 與 WebSocket 一起到達正式 Worker。Gooddamn 目前已符合下表第一列的 DNS 條件。正式切換前，使用獨立測試主機名演練新增和移除 Route。

| 發現的 DNS 條件 | 切換方式與回退點 |
| --- | --- |
| 正式主機名已透過 Cloudflare 代理，原 DNS 指向 Lightsail | 可在搬遷觀察期使用精確的 Worker Route `gooddamn.rj-tw.com/*` 指向 `gooddamn-production`，保留既有 DNS 作為回退。先排除更精確的既有 Route 或例外，並在測試主機名確認移除 Route 後會回到原站。 |
| 正式主機名尚未透過 Cloudflare 代理，或採用 Worker 作為長期 origin | 預先確認 Zone 正常及憑證簽發條件，採用 Worker Custom Domain。Cloudflare 會建立 DNS 和簽發憑證；既有 CNAME 須先處理衝突。排定窗口，準備還原原 DNS、代理狀態與 TLS 路徑，並實測可從外網回到 Lightsail。 |

[Cloudflare Worker Routes](https://developers.cloudflare.com/workers/configuration/routing/routes/)、[Cloudflare Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)

| 時點 | 操作與判定 |
| --- | --- |
| 切換前 | 選低流量時段，先通知使用者完成投票。舊版房間存在程序記憶體，須由管理頁確認房間歸零並於切換前再查一次。若仍有房間則延期。若營運要求保證切換前不能新建房，另行規劃暫停建房功能。 |
| 切換當下 | 套用已演練的 Route 或 Custom Domain 操作，記錄時間和正式 Worker 版本。由電腦和手機行動網路確認 DNS、TLS、首頁及已核對的正式 Worker 版本。提醒仍開著舊站頁面的使用者重新整理。 |
| 切換後 15 分鐘內 | 驗證 `/health`、首頁與房間深層連結。用兩個使用者測建房、分享加入、各自投票、揭曉與 30–60 秒內重連。確認管理登入、關閉驗收房及登出。只清理本次建立的正式站驗收房。 |
| 切換後 1 小時與首日 | 查看 Worker 錯誤、建房及重連失敗率、Durable Objects 錯誤與每日配額。使用手機及另一個網路抽驗；記錄可用性與用量。 |
| 觀察期至少 7 天 | 保留 Lightsail 執行中的服務、映像與回切資訊。觀察結束後再決定舊資源、部署金鑰和臨時路由的清理時程。 |

## 三、回滾

票數提前曝光、房間資料外洩或管理授權異常時立即回滾。TLS、首頁、建房、投票或重連若無法在兩個獨立連線完成，立即檢查部署與網域設定；若 15 分鐘內仍未通過核心驗收，啟動回滾。切換前任一部署、回退點或空房核對未通過，就延後切換。

1. **首版正式 Worker 或網域有問題時，回切 Lightsail。** 暫停新的正式部署。使用 Worker Route 的情況下，移除本次新增的精確 Route 並確認舊 DNS 仍指向 Lightsail。使用 Custom Domain 的情況下，解除綁定並依紀錄還原原 DNS、代理狀態和所需的 TLS 設定。在兩個網路確認 HTTPS 及 Lightsail 的建房、加房、投票與揭曉，並通知使用者重新整理及視需要重建房間。確認已恢復使用後再整理事故時間與版本。
2. **日後正式 Worker 改版有問題時，可回滾 Worker 版本。** 如果同一個 `gooddamn-production` 有已驗證且資料格式相容的版本，使用 Cloudflare Deployments 的 Rollback 或 `wrangler rollback <版本 ID> --env production`，確認前一版取得 100% 流量，再做正式冒煙測試。版本回滾保留 Durable Objects 現有資料；類別生命週期變更可能阻擋回滾。若版本不可用，執行回切 Lightsail。
3. **確認房間狀態與恢復時間。** Lightsail 和 Cloudflare 的房間沒有互通。切換或回切後，另一端新建的房間與本輪投票無法續用。記錄切換時間、回滾原因、操作方式、驗收結果、實際恢復時間，以及後續修正責任人。

[Cloudflare Worker 版本回滾](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)
