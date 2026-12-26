# Safari 睇片手勢神器 ＋ 防亂跳廣告頁護盾

專為 **iPhone / iPad Safari（Userscripts）** 設計的兩個獨立腳本，可以分開開關，互不衝突！

---

## 兩個獨立腳本（Safari 一鍵安裝網址）

### 1. 睇片手勢神器（`userscript/hold-2x-speed.user.js`）
- **右邊中間單指長按 0.35 秒**：2× 加速播放，放手即時恢復原速（不誤停、不彈選單）
- **影片中間單指左右滑動**：精準拉進度條（顯示快轉秒數與目標時間，放手才跳轉不卡頓）
- **左邊／右邊篤兩下**：倒退 10 秒 ／ 快轉 10 秒（連篤可累加 20 秒、30 秒）
- **影片右上角小按鈕 `⤢`**：一鍵強制切換 **iPhone / iPad 蘋果原生全螢幕**
- 一鍵安裝連結：`https://raw.githubusercontent.com/thlll8888/hold-2x-speed/main/userscript/hold-2x-speed.user.js`

### 2. 防亂跳廣告頁護盾（`userscript/popup-shield.user.js`）
- 睇片點擊播放／暫停／全螢幕時，攔截偷偷彈出的**陌生廣告分頁**（含 `about:blank` 兩段式跳轉與隱藏連結跳轉）
- 自動令蓋在影片上的**透明隱形偷點擊層**失效（不刪 DOM、不擋廣告網路請求，**不觸發網站「請關閉 AdBlock」封鎖**）
- 攔截時底部會閃出「`🛡️ 已攔截跳轉｜仍要開啟`」提示，不怕誤殺正常連結
- 一鍵安裝連結：`https://raw.githubusercontent.com/thlll8888/hold-2x-speed/main/userscript/popup-shield.user.js`
