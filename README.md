# 長按 2× 加速 (Hold 2x Speed)

在 iPhone / iPad Safari 任何播放中的影片上，只要用**一隻手指按住影片「右邊中間」的位置**約 0.35 秒，就會自動以 **2 倍速** 播放並顯示 `2× ▸▸` 提示；**放手就會立刻恢復原本速度**，而且不會誤按暫停或跳出選單。

---

## 檔案位置

- **iPhone / iPad 免電腦直接安裝版（Userscript）**：`userscript/hold-2x-speed.user.js`
- **Safari 延伸功能原檔（含彈出開關，可用 Mac Xcode 打包）**：`safari-extension/`

---

## 方法一：免電腦！直接裝到 iPhone / iPad Safari（推薦最簡單）

你只需要先在 App Store 下載任一個免費的 Safari 腳本工具：
- **Userscripts**（免費開源）或 **Stay**

### 安裝步驟（以 Userscripts 為例）
1. 在 App Store 下載 **Userscripts**。
2. 打開 iPhone / iPad 的 **設定 → Safari → 延伸功能 → Userscripts**，開啟它並把網站權限設成「所有網站（允許）」。
3. 把 `userscript/hold-2x-speed.user.js` 這個檔案存到手機的「檔案」App，放到 Userscripts 指定的資料夾（或在 Userscripts App 內點「＋」新增腳本，把檔案內容貼進去並儲存）。
4. 回到 Safari 播放任何影片，用一隻手指按住影片**右邊中間**即可 2 倍速播放！

### 如何關閉特定網站？
在 Safari 網址列點「擴充功能圖示（拼圖 / 大小）」→ 點 **Userscripts / Stay** → 點選「停用此網站的長按 2×」即可一鍵關閉（隨時可以再點一次重新開啟）。

---

## 方法二：用 Mac + Xcode 裝成 Safari 延伸功能（有專屬開關介面）

1. 在 Mac 上打開終端機，進入 `safari-extension` 資料夾，執行：
   ```bash
   ./convert-to-xcode.sh
   ```
2. 會自動產生 `xcode-project` 並用 Xcode 打開。
3. 把 iPhone / iPad 接上 Mac，在 Xcode 上方選取你的裝置並按 **▶（Run）**。
4. 在手機打開 **設定 → Safari → 延伸功能 → 長按 2× 加速**，開啟並允許「所有網站」。
5. 之後只要在 Safari 點擴充功能圖示，就能看到專屬開關介面，一鍵開關目前網站。

---

## 小提醒（iOS Safari 原生全螢幕限制）

- 在**網頁內播放**、**網頁自訂全螢幕**（例如很多動畫網、YouTube 網頁版、iPad Safari）都可以正常使用。
- 如果網站切換成**蘋果系統內建的全螢幕播放器**，iOS 系統會鎖住所有網頁腳本與觸控偵測，這是蘋果系統的限制，任何 Safari 延伸功能都無法在系統全螢幕內攔截手指操作。
