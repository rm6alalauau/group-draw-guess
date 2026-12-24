# 公開網址中繼（選用）

主機沒有對外入口時（例如只能往外連線的雲端主機），用一個 Cloudflare Worker 當門口：

```
瀏覽器 ⇄ WebSocket／HTTPS ⇄ Worker（worker.js）⇄ HTTPS 長輪詢 ⇄ bridge.js ⇄ 本機遊戲伺服器
```

主機本身就有公開 IP 或 Cloudflare Tunnel 的話不需要這個資料夾，直接連遊戲伺服器延遲最低。

## 部署

1. `node relay/build.mjs`：把 `public/` 內嵌進 Worker，輸出單一檔案 `relay/dist/worker.js`。前端有改就要重跑並重新上傳。
2. 上傳 `relay/dist/worker.js`（ES module，主模組名稱 `worker.js`），並設定：
   - Durable Object 綁定 `RELAY`，類別 `Relay`
   - 密鑰 `RELAY_KEY`：自訂的長亂數
3. 遊戲主機上執行：

```
RELAY_URL=https://你的worker.workers.dev RELAY_KEY_FILE=/path/to/.relay-key node relay/bridge.js
```

`worker.js` 和 `bridge.js` 是一組的，請一起更新。

## 遇到斷線時會怎樣

- **Cloudflare 重啟中繼**：Worker 記憶體歸零，每次重啟會換一個 `epoch`，bridge 看到就從新佇列的開頭拿，不會漏掉訊息。
- **bridge 重啟**：Worker 請所有瀏覽器立刻重連，並丟掉舊的連線事件，不會重播出早就離開的玩家。
- **回應半路遺失**：bridge 用同一個批次編號重送，Worker 認得就不會重複發給玩家。
- **遊戲伺服器斷線**：會通知瀏覽器，畫面立刻自動重連。
- **房間沒開**：超過 40 秒沒有 bridge 連上時，網頁會顯示「房間目前沒有開」。

圖檔等二進位內容以 base64 轉送，`/api/canvas.png` 經公開網址也能正常下載。
