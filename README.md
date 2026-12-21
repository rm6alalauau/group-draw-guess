# 你畫我猜 · 群組同樂版（純繁體中文）

參考 [wooly99/ai-draw-guess](https://github.com/wooly99/ai-draw-guess) 與 **Gartic.io** 玩法重新打造，專為群組多人連線、手機遊玩與雲端 VPS 部署設計的「真人＋AI 混戰」你畫我猜！

## 特色功能
- **純繁體中文（台灣慣用語）**：全站介面、AI 提示詞、判題前綴與題庫皆為純繁體中文（不做簡繁容錯）。
- **多人 WebSocket 即時同步**：多位群組好友同時在線互畫互猜，支援即時落筆預覽、防劇透打碼、斷線重連與房主轉移。
- **桌機與手機全響應式（RWD）**：手機直式畫面自動切換為觸控畫板＋底部聊天猜題分頁，鎖定畫布捲動防誤觸。
- **內建 Gemini 與 OpenAI（ChatGPT）AI 選手**：
  - 使用官方 `@google/genai`（Interactions API）與 OpenAI Chat Completions Vision API。
  - 保留活潑的二創角色人設，可在 `bots.json` 自由新增、修改角色個性與模型。
  - **伺服器端純 JS 畫布算圖**：後端直接把筆畫轉成 PNG 給 AI 看圖，就算所有玩家都用手機或切換背景，AI 依然穩定看圖猜詞。
- **Gartic.io 風格 6 大繁體題庫＋群組自訂題庫**：
  - 內建「綜合日常、動物世界、美食與飲料、動漫與電影、電玩與遊戲、動作與成語」共 420+ 題。
  - 房主可在大廳直接切換題庫，或切到「群組自訂題庫」即時貼上群組內部梗開局。
- **完整回合紀錄與倍速回放**：每輪自動儲存至 `logs/<比賽>/round-NN.json`，可於房間面板點開回放（支援 `1x / 2x / 4x` 與顯示／隱藏答案）。

---

## 本機快速啟動

需要 **Node.js 20+**（建議 Node 22）：

```bash
npm install
cp .env.example .env
# 編輯 .env 填入 GEMINI_API_KEY / OPENAI_API_KEY 與可選的 ROOM_PASSCODE
npm start
```

啟動後打開 `http://localhost:3000` 即可遊玩。

> 沒有填 API Key 也可以純真人開局；只填其中一家（例如只填 `GEMINI_API_KEY`），大廳就會自動啟用對應的 AI 選手。

---

## 自訂 AI 角色與題庫

### 1. 修改或新增 AI 角色（`bots.json`）
直接編輯根目錄的 `bots.json`，重啟伺服器即生效（使用 Docker Compose 時已掛載，不需重編映像檔）：
- `provider`：填入 `"gemini"` 或 `"openai"`
- `model`：
  - Gemini 建議：`gemini-4-hydrogen`（快速平衡）或 `gemini-4-neon`（創意與理解更強）
  - OpenAI 建議：`gpt-4o-mini` 或 `gpt-4o`
- `nickname` / `style`：角色的稱呼與聊天嘴砲風格

### 2. 新增固定題庫（`words/*.json`）
在 `words/` 新增一個 `.json` 檔（例如 `words/group-memes.json`），格式如下：
```json
{
  "name": "群組黑歷史",
  "description": "只有我們懂的梗",
  "words": [
    { "word": "珍珠奶茶", "alias": ["珍奶", "波霸奶茶"] },
    { "word": "半夜吃鹽酥雞", "alias": ["宵夜"] }
  ]
}
```

---

## VPS 部署指南

### 方式一：Docker Compose（推薦）
```bash
cp .env.example .env
nano .env # 設定 ROOM_PASSCODE、GEMINI_API_KEY、OPENAI_API_KEY
docker compose up -d --build
```
因為 `docker-compose.yml` 已掛載 `./words`、`./bots.json` 與 `./logs`，日後更新題庫或角色只要改檔後 `docker compose restart` 即可。

### 方式二：直接用 Node.js + systemd
```bash
npm ci --omit=dev
cp .env.example .env
nano .env
```
搭配 Nginx / Caddy 反向代理（**務必啟用 WebSocket Upgrade 轉發 `/ws`**）：
```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
}
```
若使用 Caddy 則更簡單（自動 HTTPS + 自動 WebSocket 代理）：
```caddyfile
draw.yourdomain.com {
    reverse_proxy 127.0.0.1:3000
}
```
