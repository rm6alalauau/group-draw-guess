# 你畫我猜 · 群組同樂版（純繁體中文）

參考 [wooly99/ai-draw-guess](https://github.com/wooly99/ai-draw-guess) 與 **Gartic.io** 玩法重新打造，專為群組多人連線、手機遊玩與雲端 VPS 部署設計的「真人＋AI 混戰」你畫我猜！

## 特色功能
- **純繁體中文（台灣慣用語）**：全站介面、AI 提示詞、判題前綴與題庫皆為純繁體中文（不做簡繁容錯）。
- **多人 WebSocket 即時同步**：多位群組好友同時在線互畫互猜，支援即時落筆預覽、防劇透打碼、斷線重連與房主轉移。
- **桌機與手機全響應式（RWD）**：手機直式畫面自動切換為觸控畫板＋底部聊天猜題分頁。作畫時會擋掉長按選字、放大鏡與返回手勢；鍵盤跳出時整個介面縮進鍵盤上方，打字猜題也看得到畫板。Android 可按工具列的全螢幕按鈕，iPhone 可用 Safari 的「加入主畫面」。
- **內建 Gemini 與 OpenAI（ChatGPT）AI 選手**：
  - 使用官方 `@google/genai`（Interactions API）與 OpenAI Chat Completions Vision API。
  - **動態查詢 API 可用模型**：不寫死模型清單，填入 API Key 後於大廳直接下拉挑選可調用模型，場上顯示名稱直接使用模型本身名稱。
  - **管理員主控密碼（`ADMIN_PASSCODE`）與防燒額度保護**：
  - 於 `.env` 設定 `ADMIN_PASSCODE` 後，即使由他人或外部 Agent 開房，管理員仍可在「房間面板 → 管理員主控台」輸入密碼解鎖，執行**緊急停止所有 AI、強制重置大廳、接管房主權限、清空模型、安全關閉伺服器**。
  - 若所有真人離線，伺服器也會自動暫停自動流程並中止 API AI，避免空轉浪費額度。
- **依廠商區分角色人設（`personas.json`）**：僅保留 Gemini、OpenAI（GPT娘）與預留 Claude 三家廠商人設，前台不暴露人設暱稱。
  - **同時支援外部 AI Agent（如 Muse）免 API Key 參賽**：提供 `/api/agent/join`、`/api/state?wait=1`、`/api/draw`、`/api/guess`、`/api/say`、`/api/canvas.png` 完整 HTTP 介面；連線會弄壞二進位圖檔的 Agent 可改用 `/api/canvas.b64`（JSON 內的 `base64` 欄位）。
  - **伺服器端純 JS 畫布算圖**：後端直接把筆畫與幾何圖形轉成 PNG 給 AI 看圖，就算所有玩家都用手機或切換背景，AI 依然穩定看圖猜詞。
- **斷線也不掉訊息**：聊天與猜題有送達確認，換 Wi-Fi 或短暫斷線時會自動補送，伺服器會去除重複；筆畫同樣會自動補齊。
- **AI 猜題節奏可調**：大廳或「房間面板」可選「禮讓／平衡／全力」。預設平衡：夠多真人猜中、或時間過了四成且畫手停筆，AI 才開始看圖，不會圖還沒畫完就被猜走，也比較省額度。真人都猜中後最多再留 20 秒給 AI，不讓大家乾等。
- **判題懂語氣**：「是不是蛋糕？」「我猜蛋糕啦」都算對；猜到上位詞（例如答案是柴犬卻猜狗）會私下提示很接近。
- **Gartic.io 等級繪圖工具與零延遲本地繪圖**：
  - 畫手端採本地樂觀即時渲染，完全不受遠端主機延遲影響、絕不閃爍。
  - 內建畫筆、橡皮擦、油漆桶填滿、直線、空心／實心矩形、空心／實心圓形與橢圓（按住 Shift 畫正圓／正方形／45° 直線）、自訂取色器、5 段筆刷粗細、`Ctrl+Z` 復原與清空。
- **8 大繁體題庫＋大混合＋網路梗＋群組自訂題庫**：
  - 內建「綜合日常、動物世界、美食與飲料、動漫與電影、電玩與遊戲、動作與成語、台灣味、聖誕與新年」共 1,380 多題；「大混合」把全部混在一起，猜手看不到類別。
  - 「網路梗」（`words/memes.json`）另外獨立，不混進「大混合」：群組愛玩的梗、《殺戮尖塔2》卡牌、經典動漫、任天堂、電子課梗，每題都附說明與畫法；答案可能是數字、英文或注音。
    - 大家都懂、但真人很難畫的題目（例如鄉民用語），只有輪到 AI 作畫時才會出。
    - 《殺戮尖塔2》的卡名用簡中版的譯名、寫成繁體（例如「吊殺」），官方繁中譯名也算對。
  - 「網路梗」由全體玩家一起篩，不需要有人先看過整份清單：
    - **偷偷投稿**：每個人都能在房間面板投稿，題目混進「網路梗」；其他人只看得到總題數，看不到內容。
    - **都沒聽過，換三題**：畫手三題都不懂時可以換，每輪最多兩次。
    - **沒聽過這個梗**：公布答案時可以回報。至少兩個人沒聽過、而且比懂的人多，之後就不再出這題；自己選來畫、猜中或投稿都算「懂」，只計真人。
    - 投稿與回報存在 `logs/word-pool.json`，搬主機時要一起帶走；刪掉就會全部重來。
  - 冷門的梗可以附上「這是什麼梗」與「可以畫什麼」：真人選題時看得到、AI 作畫時會照著畫，猜手要等公布答案才看得到。同一個梗的題目不會同時出現在三選一。
  - 會避開最近幾場出過的題目，連玩好幾場也不容易重複。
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

### 1. 修改廠商 AI 人設（`personas.json`）
直接編輯根目錄的 `personas.json` 即可自訂各廠商（`gemini`、`openai`、`claude`）的稱呼、代表色與聊天嘴砲風格，重啟伺服器即生效（使用 Docker Compose 時已掛載，不需重編映像檔）。模型本身則在網頁大廳直接從 API 即時查詢並挑選。

### 2. 新增固定題庫（`words/*.json`）
在 `words/` 新增一個 `.json` 檔（例如 `words/group-memes.json`），格式如下：
```json
{
  "name": "群組黑歷史",
  "description": "只有我們懂的梗",
  "words": [
    { "word": "珍珠奶茶", "alias": ["珍奶", "波霸奶茶"], "near": ["奶茶"] },
    { "word": "半夜吃鹽酥雞", "alias": ["宵夜"] }
  ]
}
```
`alias` 是同一樣東西的其他說法（猜了就算對）；`near` 可省略，猜到只會提示「很接近了」。

網路梗這類不一定人人懂的題目，可以再加幾個選填欄位：
```json
{
  "word": "驚訝皮卡丘",
  "alias": ["皮卡丘嚇到"],
  "about": "皮卡丘張大嘴的動畫截圖，用在「早就料得到、當事人卻很驚訝」的事",
  "draw": "黃色大臉、尖耳朵、紅臉頰、張得圓圓的嘴",
  "group": "皮卡丘"
}
```
- `about`（這是什麼梗）與 `draw`（可以畫什麼）作畫時只給畫手看，AI 畫手也會收到；公布答案時才把 `about` 給大家看。
- `group` 相同代表出自同一個梗，三選一時不會同時出現，剛出過也會先休息兩輪。
- `"ai": true` 代表太難畫，只有輪到 AI 作畫時才會抽到。
- 整個題庫加上 `"mix": false`，就不會混進「大混合」。

在大廳貼自訂題庫時，同樣的內容用 `|` 隔開：`題目:同義詞 | 這是什麼梗 | 可以畫什麼 | 出自哪個梗`，後面幾格都可以省略。

---

## 主機沒有對外入口時

可以用 Cloudflare Worker 當公開網址，再由主機往外連線接上，程式與說明在 [relay/](relay/README.md)。

## VPS 部署指南

### 方式一：Docker Compose（推薦）
```bash
cp .env.example .env
nano .env # 設定 ROOM_PASSCODE、GEMINI_API_KEY、OPENAI_API_KEY
docker compose up -d --build
```
因為 `docker-compose.yml` 已掛載 `./words`、`./personas.json` 與 `./logs`，日後更新題庫或人設只要改檔後 `docker compose restart` 即可。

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
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_read_timeout 120s;
}
```
若使用 Caddy 則更簡單（自動 HTTPS + 自動 WebSocket 代理）：
```caddyfile
draw.yourdomain.com {
    reverse_proxy 127.0.0.1:3000
}
```
