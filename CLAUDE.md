# 專案工作規則

## 溝通
- **一律使用繁體中文回覆**（說明、問題、摘要都用繁體中文；程式碼與指令本身除外）。

## 每次修改後
- 修改完成、測試通過後，**一定要在右側欄打開成品網頁預覽**給使用者看（用 Artifact 工具發布或 `action: "open"` 開啟）：
  - 病人端預覽：https://claude.ai/artifact/UdM8UzjJWkFxBmy8oGHD9A （`python3 tools/build-preview.py remimazolam` 後轉成預覽檔發布）
  - 試用版（**所有主題**的病人端，資料會儲存）：https://claude.ai/artifact/F1jLEm28mhYfw4aBsTexqr （`python3 tools/build-trial.py all <輸出檔>`，再包上 `<!doctype html><html><head>…</head><body>` 外殼；病人端用 `#p-<主題>` 切換；新增主題後也要重新發布這一個；重新發布時不要改動 capabilities，以保留資料庫設定與資料）
  - QR Code 海報（試用，QR 連到病人端預覽）：https://claude.ai/artifact/XutS23zSvMcK1SmKuqsfcb （`python3 tools/build-poster.py remimazolam <QR 網址> <輸出檔>`）
  - 滿意度問卷獨立預覽：https://claude.ai/artifact/2J4XUGxfGxS5qjNzDZZwSK （`python3 tools/build-preview.py remimazolam --survey` 產生 `preview-remimazolam-survey.html`，同時複製到 `docs/survey.html`）；改到問卷時要一起更新
  - GitHub Pages 病人試填頁：`docs/index.html`（`python3 tools/build-preview.py remimazolam` 後複製過去），網址 https://megan9659186.github.io/anesthesia-sdm/
- 依修改內容更新對應的預覽；主要打開「試用版」，修改只涉及某一端時打開該端的預覽。
- 修改完要 commit 並推送到 GitHub（`main` 分支）。

## 專案重點
- 每個 SDM 主題的內容都在 `modules/<主題>/config.json`；`server.js` 與 `public/` 為共用引擎，換主題不改程式。
- 已不再有醫護討論頁（`/staff`、`staff.js`、`build-staff-preview.py` 都已移除）。
- 個資：後台與匯出顯示遮罩姓名（陳Ｏ明）；只收身分證後四碼。
