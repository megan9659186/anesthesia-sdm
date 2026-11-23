# 麻醉部 醫病共享決策（SDM）互動平台

給病人/家屬使用的互動式 SDM 網頁，加上可蒐集、統計、匯出資料的後台。
**一個主題 = 一個資料夾**，之後要做新的 SDM，只要新增資料夾、寫好 `config.json`，不需要改程式。

## 快速啟動

需要 Node.js 22.5 以上（使用內建 SQLite，**不需要 `npm install`**、不需要連外網）。

```bash
ADMIN_PASSWORD=請改成強密碼 npm start
```

| 網址 | 用途 |
|---|---|
| `http://伺服器:3000/` | 主題列表 |
| `http://伺服器:3000/sdm/remimazolam` | Remimazolam SDM（病人端） |
| `http://伺服器:3000/sdm/remimazolam?src=opd` | 加上 `src` 可追蹤來源（例如 opd 門診、ward 病房、qr 海報 QR code） |
| `http://伺服器:3000/admin` | 後台（帳號 `admin`，密碼為 `ADMIN_PASSWORD`） |

環境變數：`PORT`（預設 3000）、`ADMIN_USER`（預設 admin）、`ADMIN_PASSWORD`（預設 changeme，**上線前務必修改**）。

## 資料夾結構

```
sdm-platform/
├── server.js                 ← 伺服器（共用，不用改）
├── public/                   ← 病人端引擎 + 後台（共用，不用改）
├── data/sdm.db               ← 所有填寫資料（SQLite，自動建立，請定期備份）
└── modules/
    ├── remimazolam/          ← 目前的主題
    │   ├── config.json       ← 所有內容都在這裡
    │   └── assets/           ← 圖片、影片、logo
    └── _template/            ← 新主題範本（底線開頭的資料夾不會上線）
```

## 新增一個 SDM 主題

1. 複製 `modules/_template` → 改名為 `modules/新主題英文代號`（例如 `modules/pca`）
2. 編輯 `config.json` 的內容
3. 存檔後重新整理網頁即生效（不用重啟），網址為 `/sdm/新主題代號`

要讓某主題下架：把 `config.json` 的 `"enabled"` 改成 `false`（資料保留在後台）。
內容審核完成後：把 `"draft"` 改成 `false`，病人端的「草稿」提示就會消失。
內容有修改時：請更新 `"version"`，後台與匯出資料會記錄每份填寫是哪個版本。

## config.json 頁面類型

每個 `steps` 項目就是一頁，依序呈現：

| type | 用途 | 後台自動統計 |
|---|---|---|
| `content` | 衛教內容（文字、清單、提醒框、表格、流程、圖片、影片、文獻） | — |
| `form` | 填答欄位：`text` `tel` `number` `date` `textarea` `radio` `checkbox` `scale`（1–5 分） | 單選/複選分布、量表平均 |
| `checklist` | 勾選清單，可設門檻 `threshold`（例如 ≥3 項為高風險） | 各項勾選率、達門檻比例 |
| `options` | 選項介紹卡（內容取自最上方 `options`） | — |
| `compare` | 選項比較表（`better` 標出較佳者，手機上自動變卡片） | — |
| `quiz` | 認知測驗，作答後立即顯示正解與解說 | 各題答對率、平均答對 |
| `preference` | 價值偏好（在意程度）；`leansTo` 設定各答案傾向哪個選項 | 各題答案分布 |
| `decision` | 最後決定＋決策準備度 | 決定分布、準備度 |
| `summary` | 確認送出，產生回條編號（可列印） | — |

文字中可用 `**粗體**`；欄位加 `"sensitive": true` 會標示為個資。

## 後台功能

- 依主題、日期篩選
- 填寫份數、平均填寫時間、平均答對題數、各決定比例、高風險比例
- 依設定自動產生各題統計圖
- 每筆資料可查看詳細內容、刪除
- 匯出 CSV（Excel 可直接開啟，中文不亂碼），欄位依 config 自動產生

## 上線前注意（個資）

本工具會蒐集身分證字號、姓名、電話等個資：
- 建議只架在**院內網路**，或經資訊室設定 **HTTPS**（可放在院內反向代理 nginx 之後）
- 一定要設定強的 `ADMIN_PASSWORD`
- `data/sdm.db` 請納入備份，並限制檔案存取權限
- 平板共用時：病人端進度只存在瀏覽器分頁內（關閉分頁即清除），送出後畫面有「重新填寫（換下一位）」
- 若不需要某些個資欄位，直接從 config.json 刪除該欄位即可
