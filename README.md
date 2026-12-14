# 百家樂練習連線版（Render 部署版）

虛擬籌碼練習遊戲：開房邀請朋友同桌，每位玩家籌碼可自行調整，含檢查本局與覆盤。
零外部依賴（Node.js 內建 http + 短輪詢同步），適合 Render 免費版。

## 功能
- 房主開房產生 6 位邀請碼，朋友輸入邀請碼＋暱稱加入（不用註冊），最多 5 位真人
- 0–4 位電腦玩家補位（真人＋電腦總席 ≤ 5）
- 每位玩家各自餘額，可無限加／減／設定籌碼（房主可關閉隊友加碼，預設允許）
- 伺服器權威 8 副靴發牌結算、燒牌、切牌換靴；14 下注區（莊閒和、莊對閒對、超級六、任意對子、完美對子、龍寶閒／莊、小、大、幸運 7、超級幸運 7）
- 和 8:1；抽水／免水檯切換（免水莊贏 6 半賠）
- 下注即時同步、放第一注才倒數、房主發牌、未翻牌遮罩、揭完才入帳
- 路單（珠盤路＋計數＋連莊閒）、檢查本局（前端依剩餘牌靴精確枚舉機率／EV＋路單派觀點）、覆盤（結算明細）
- 同桌聊天、斷線重連回座位、房主踢人／轉房主／重置局數
- 橫式牌桌（直式自動強制橫式）、餘額右上、籌碼點選下注

## 本機執行
```bash
node server.js        # 預設 http://localhost:3000
PORT=3210 node server.js & node test.mjs   # 雙玩家模擬驗證
```

## 部署到 Render（免費版）
前置：一個 GitHub 帳號、一個 Render 帳號（可用 GitHub 登入，免費版不用信用卡）。

1. **把程式放上 GitHub**
   - 在 GitHub 建立一個新 repository（例如 `baccarat-practice`，可設 Private）
   - 把本資料夾全部檔案上傳（網頁拖放即可，或用 git push）
2. **在 Render 建立服務**
   - 登入 render.com → New → **Blueprint**，選擇剛才的 repo（會自動讀 `render.yaml`）
   - 或 New → Web Service → 連結 repo，Runtime 選 Node，Build Command 留空，
     Start Command 填 `node server.js`，Instance Type 選 **Free**
3. **完成**：Render 會給一個網址（例如 `https://baccarat-practice.onrender.com`），
   把連結傳給朋友，朋友用手機瀏覽器打開、輸入邀請碼即可加入，也可加入主畫面。

## 免費版限制（重要）
- **休眠**：15 分鐘沒人使用會休眠，下一個人打開要等約 1 分鐘喚醒；遊戲進行中不會休眠。
- **資料不持久**：房間、座位、餘額存在伺服器記憶體，休眠／重啟後消失，朋友隔天回來需重新開房。
  適合朋友即時同樂；想要長期固定進度，之後可改 Cloudflare 或加外部資料庫。
- 邀請碼是進房門檻；網址本身公開，任何人打開都能開自己的房間（不含個人資料）。

## 檔案
- `server.js` — 伺服器（房間、發牌、結算、同步 API）
- `public/index.html` — 前端（牌桌、檢查本局精確機率、覆盤、聊天）
- `render.yaml` — Render Blueprint 設定（free web service）
- `package.json` — 啟動指令
- `test.mjs` — 雙玩家同房完整一局自動驗證
