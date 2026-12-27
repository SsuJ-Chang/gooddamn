# Gooddamn - Scrum Planning Poker

[English](./README.en.md) | **繁體中文**

---

一個即時、簡潔且美觀能讓團隊輕鬆進行敏捷估點的工具。

![Planning Poker](https://img.shields.io/badge/Planning-Poker-orange)
![React](https://img.shields.io/badge/React-19-blue)
![WebSocket](https://img.shields.io/badge/WebSocket-Real--time-green)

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
- **WebSocket** - 即時房間狀態與投票同步

### 後端
- **Cloudflare Workers** - 處理 HTTP API 與 WebSocket 連線
- **Durable Objects** + **SQLite** - 房間狀態、成員及投票資料管理
- **Node.js** + **Express** + **Socket.IO** - 保留的舊版後端與本機相容測試
- **UUID** - 房間識別碼生成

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

## 🔒 安全與資源限制

- `ADMIN_PASSWORD` 必須是獨立且高強度的密碼。未設定時不開放管理員登入。管理員登入有效期為 30 分鐘。
- 後端會檢查請求來源。舊版服務使用 `TRUST_PROXY=true` 時，僅可置於受控的反向代理後方，並由代理覆蓋 `X-Forwarded-For`。
- 預設資源上限：30 間房、每間最多 10 人、500 條總連線、同 IP 最多 50 條 Socket 連線、同 IP 每分鐘最多建立 5 間房。Socket 事件及握手另有頻率限制。
- 揭票前只傳送其他成員的已投票狀態，不傳送實際票數；揭票後鎖定該回合的投票。
- Socket API 使用回合編號與一致的 acknowledgement 格式。舊版瀏覽器分頁可能需要重新整理以載入最新介面。

## 本機開發與測試

使用 Node.js 24，從專案根目錄執行：

```powershell
npm ci
npm --prefix server ci
npm run dev:worker
```

開啟 `http://127.0.0.1:8787/` 即可透過本機 Workers 建房，再從另一個瀏覽器開啟 `/room/:roomId` 分享連結。兩個瀏覽器都透過同網域的原生 WebSocket 投票。已加入的成員斷線後，原分頁有 60 秒可恢復原有身分和投票。建房或加房後若尚未完成首次連線，保留期限為 30 秒。`/health` 應回傳 `{"status":"ok"}`。

切回房間分頁時，前端會向房間確認連線並同步最新狀態。如果 WebSocket 在 2.5 秒內沒有回覆，前端會自動重連並取回房間。測試時請保持原分頁開著，以保留目前的成員身分。

- `npm run build:worker` 更新 Worker 專用的前端資產。`npm run test:worker` 會建置並執行獨立的 Workerd 整合測試。
- `npm run dev:worker:legacy` 可在 Wrangler 預覽搭配本機 Socket.IO 後端，沿用 `.env.development`。若後端有設定 `CLIENT_ORIGIN`，請加入 `http://127.0.0.1:8787`。`npm run build` 建置舊版前端。
- Workers 管理後台沿用 `/taiwanno1111111111111`。在專案根目錄的 `.dev.vars` 設定 `ADMIN_PASSWORD` 後重新啟動 Wrangler，即可在本機登入、查看房間、踢出成員、關房、清空房間及登出。未設定密碼時管理登入停用。
- 使用 `npm run lint` 檢查程式碼，`npm test` 執行單元與整合測試。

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
- ⚠️ 最高票數平手：凸顯平手選項中數值較高者
- 📊 所有有效選項皆只有一票：不凸顯
- 👤 單一投票：不凸顯

### 房間名稱智能編號
重複的房間名稱會自動加上編號，讓團隊能輕鬆創建多個相似用途的房間：
- `Daily Standup` → `Daily Standup - 2` → `Daily Standup - 3`

## 👨‍💻 作者

RJ Chang

---

⭐ 如果這個專案對您有幫助，歡迎給個 Star！
