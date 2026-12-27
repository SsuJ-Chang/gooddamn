# Gooddamn - Scrum Planning Poker

[English](./README.en.md) | **繁體中文**

---

一個即時、簡潔且美觀能讓團隊輕鬆進行敏捷估點的工具。

![Planning Poker](https://img.shields.io/badge/Planning-Poker-orange)
![React](https://img.shields.io/badge/React-19-blue)
![Socket.IO](https://img.shields.io/badge/Socket.IO-4-green)

## ✨ 功能特色

### 核心功能
- 🎯 **即時投票系統** - 所有投票狀態即時同步，溝通零延遲。
- 🔗 **網址直接分享** - 支援通過房間連結直接加入，隨點隨到，無需手動搜尋房間。
- 📱 **QR Code 快速接入** - 內建 QR Code 生成器，手機掃描即可秒速加入會議。
- 🎨 **自訂房間名稱** - 重複名稱自動編號（Room - 2, Room - 3...），組織更清晰。
- 🧹 **過期自動清理** - 閒置或過期房間自動偵測刪除，確保系統輕量、高效率。

### 房主專屬權限 (Host Controls)
- 👁️ **結果揭示 (Reveal)** - 房主掌控開票時機，確保估點過程公正不被干預。
- 🔄 **開啟新回合 (New Round)** - 一鍵重置所有成員投票，快速開始下一項任務估點。
- 🛡️ **成員管理 (Kick)** - 房主擁有最高權限，可將誤入或干擾的人員移出房間。
- 🚫 **智慧封鎖 (Ban)** - 被踢除者短時間內無法再次潛入原房間，維持會議秩序。

### UI/UX 優化
- ⏳ **平滑載入視覺** - 整合全域 Loading 動畫，操作反饋優化。
- 🌟 **金色 consensus** - 投票揭示後，系統會自動標記並凸顯最具共識的數值。
- 🌑 **專業深色模式** - 護眼且高品質的視覺介面。
- 📱 **完美響應式** - 手機、平板、桌面端一致的極致體驗。

## 🛠️ 技術棧

### 前端
- **React 19** + **React Router** - 現代化導航與 UI 框架
- **Zustand** - 高效狀態管理
- **Tailwind CSS 4.0** - 預設深色系優化樣式方案
- **Socket.IO Client** - 極速即時通訊

### 後端
- **Node.js** + **Express** - 輕量化後端支撐
- **Socket.IO** - 雙向 WebSocket 通訊
- **UUID** - 高安全性的唯一識別碼生成

## 📖 使用說明

### 1. 建立房間
進入首頁輸入您的名字與房間名稱，點擊「Create Room」即可成為房主。

### 2. 邀請成員
您可以透過兩種方式邀請夥伴：
*   **複製連結**：點擊上方導航列的「連結圖示」即可複製。
*   **QRCode**：點擊「QR Code 圖示」開啟視窗供現場掃描。

### 3. 主持會議
*   成員陸續加入並完成投票。
*   點擊 **Reveal Votes** 顯示結果。
*   討論結束後，點擊 **New Round** 清空票數開始下一輪。
*   若有人員誤入，點擊成員卡片右上角的 **X** 即可將其移出。

## 🔒 安全設定與部署

- 本機開發建議使用 Node.js 24 LTS。執行 `npm ci`、`npm --prefix server ci` 安裝依賴。
- 參考 `server/.env.example` 建立 `server/.env`。正式環境必須設定實際網站的 `CLIENT_ORIGIN`（含協定，例如 `https://example.com`）；缺少設定時後端會拒絕啟動。
- `ADMIN_PASSWORD` 必須是獨立且高強度的密碼。未設定時不開放管理員登入。管理員登入有效期為 30 分鐘。
- `TRUST_PROXY=true` 只可用於受控的反向代理環境。正式 Compose 將 3001、8080 綁定至 localhost，且 Nginx 要以真實來源 IP 覆蓋 `X-Forwarded-For`。
- 預設資源上限：30 間房、每間最多 10 人、500 條總連線、同 IP 最多 50 條 Socket 連線、同 IP 每分鐘最多建立 5 間房。Socket 事件及握手另有頻率限制。
- 揭票前只傳送其他成員的已投票狀態，不傳送實際票數；揭票後鎖定該回合的投票。
- 使用 `npm test` 驗證資安及多人投票流程。自動部署只會在 main 的 CI 成功後執行；若需手動觸發部署，請從 main 分支手動執行 CI workflow。
- Socket API 已加入回合編號與一致的 acknowledgement 格式；前後端必須一起部署，舊版瀏覽器分頁需要重新整理。

## Cloudflare Workers 本機開發

使用 Node.js 24，從專案根目錄執行：

```powershell
npm ci
npm --prefix server ci
npm run dev:worker
```

開啟 `http://127.0.0.1:8787/` 即可透過本機 Workers 建房，再從另一個瀏覽器開啟 `/room/:roomId` 分享連結。兩個瀏覽器都透過同網域的原生 WebSocket 投票。已加入的成員斷線後，原分頁有 60 秒可恢復原有身分和投票。建房或加房後若尚未完成首次連線，保留期限為 30 秒。`/health` 應回傳 `{"status":"ok"}`。

切回房間分頁時，前端會向房間確認連線並同步最新狀態。如果 WebSocket 在 2.5 秒內沒有回覆，前端會自動重連並取回房間。測試時請保持原分頁開著，以保留目前的成員身分。

- `npm run build:worker` 更新 Worker 專用的前端資產。`npm run test:worker` 會建置並執行獨立的 Workerd 整合測試。
- `npm run dev:worker:legacy` 可在 Wrangler 預覽搭配本機 Socket.IO 後端，沿用 `.env.development`。若後端有設定 `CLIENT_ORIGIN`，請加入 `http://127.0.0.1:8787`。原有 `npm run build` 與 Lightsail 部署仍使用 Socket.IO。
- Workers 管理後台沿用 `/taiwanno1111111111111`。在專案根目錄的 `.dev.vars` 設定 `ADMIN_PASSWORD` 後重新啟動 Wrangler，即可在本機登入、查看房間、踢出成員、關房、清空房間及登出。未設定密碼時管理登入停用。
- 測試與正式環境使用各自的 `ADMIN_PASSWORD` Worker Secret，`CLIENT_ORIGIN` 須填該環境實際的 HTTPS 站點來源。部署與切換安排見 [Cloudflare 遷移計畫](docs/cloudflare-migration.md)。
- 測試部署使用 `npm run build:worker` 和 `npm run deploy:staging`。後者會要求 `CLOUDFLARE_STAGING_URL` 為獨立的 `gooddamn-staging.<帳號子網域>.workers.dev` 網址，並將它設成測試站的 `CLIENT_ORIGIN`。

## 🎯 專案結構

```
gooddamn/
├── src/                    # 前端原始碼
│   ├── components/         # 互動組件 (Modal, Toast, Header...)
│   ├── pages/             # 頁面路由與存取權限控制
│   └── store/             # 狀態邏輯與 Socket 事件中心
├── server/                # 後端 Node.js 程式碼
└── public/                # 靜態資源
```

## 🎨 特色功能展示

### 金色凸顯最多票
當 Reveal 投票結果時，得票最多的選項會自動以金色漸層凸顯，幫助團隊快速達成共識。

**凸顯規則：**
- ✅ 明確多數：凸顯金色並震動
- ⚠️ 票數平手：不凸顯（避免誤導）
- 📊 全部相同：不凸顯
- 👤 單一投票：不凸顯

### 房間名稱智能編號
重複的房間名稱會自動加上編號，讓團隊能輕鬆創建多個相似用途的房間：
- `Daily Standup` → `Daily Standup - 2` → `Daily Standup - 3`

## 👨‍💻 作者

RJ Chang

---

⭐ 如果這個專案對您有幫助，歡迎給個 Star！
