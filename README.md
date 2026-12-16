# 麻醉部 醫病共享決策（SDM）互動平台

給病人/家屬使用的互動式 SDM 網頁，加上可蒐集、統計、匯出資料的後台。
**一個主題 = 一個資料夾**，之後要做新的 SDM，只要新增資料夾、寫好 `config.json`，不需要改程式。

## 快速啟動

需要 Node.js 22.5 以上（使用內建 SQLite，**不需要 `npm install`**、不需要連外網）。

```bash
ADMIN_ACCOUNTS="megan:強密碼1,director:強密碼2" npm start
```

| 網址 | 用途 |
|---|---|
| `http://伺服器:3000/` | 主題列表 |
| `http://伺服器:3000/sdm/remimazolam` | Remimazolam SDM（病人端） |
| `http://伺服器:3000/sdm/remimazolam?src=opd` | 加上 `src` 可追蹤來源（例如 opd 門診、ward 病房、qr 海報 QR code） |
| `http://伺服器:3000/admin` | 後台（只有 `ADMIN_ACCOUNTS` 裡的帳號能登入） |

環境變數：
- `PORT`：埠號，預設 3000
- `ADMIN_ACCOUNTS`：後台帳號，格式 `帳號:密碼`，多組用逗號分隔，例如 `megan:密碼1,director:密碼2`。**上線前務必設定，密碼至少 8 碼。**
  （舊寫法 `ADMIN_USER` / `ADMIN_PASSWORD` 仍可用，只能設一組）
- `INTERNAL_IPS`：只有這些來源能開啟**後台**（病人端不受影響）。逗號分隔，可寫單一 IP 或網段，
  例如 `10.0.0.0/8,172.16.0.0/12,192.168.0.0/16`（請向資訊室確認院內網段）。院外連線會看到「此頁面僅限院內網路使用」
- `PUBLIC_URL`：病人端**對外的正式網址**（https），QR Code 會用這個網址產生，例如 `https://sdm.example.org.tw`
- `TRUST_PROXY=1`：伺服器放在 nginx 等反向代理後面時才設定，會改用 `X-Forwarded-For` 判斷真實來源 IP。
  **沒有反向代理時不要設定**，否則院外的人可以偽造來源

## 誰可以看到什麼

| | 病人端 | 後台 |
|---|---|---|
| 病人、家屬、任何人 | ✅ 打開網址即可填寫，不用登入 | ❌ |
| `ADMIN_ACCOUNTS`（本人、主管） | ✅ | ✅ |

要新增或移除後台人員：修改 `ADMIN_ACCOUNTS` 後重新啟動伺服器。

## 資料夾結構

```
sdm-platform/
├── server.js                 ← 伺服器（共用，不用改）
├── public/                   ← 病人端引擎 + 後台（共用，不用改）
├── data/sdm.db               ← 所有填寫資料（SQLite，自動建立，請定期備份）
└── modules/
    ├── remimazolam/          ← 鎮靜藥物選擇（Remimazolam vs 傳統）
    ├── sglt2i/               ← 手術前 SGLT2 抑制劑要不要停（規則表結果，草稿）
    │   ├── config.json       ← 所有內容都在這裡
    │   └── assets/           ← 圖片、影片、logo
    └── _template/            ← 新主題範本（底線開頭的資料夾不會上線）
```

## 醫病共享決策流程

1. **病人／家屬**打開病人端：同意個資 → 填 4 個基本欄位 → **一次一題**回答「是／不是／不知道」（點了自動跳下一題，已填年齡就不再問 65 歲）
   → 畫面直接顯示結果「適合新一代藥物」或「傳統藥物就可以」→ 送出，得到回條編號
2. 送出後畫面顯示初步結果、病人填的基本資料與病史回答，請病人**把這個畫面出示給麻醉醫師看**
3. 填寫資料存在伺服器，由後台 `/admin` 查看、統計、匯出

（已不再有醫護討論頁 `/staff`。原本「醫護儲存討論結果後才能填」的滿意度調查，因此目前不會出現。）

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
| `form` | 填答欄位：`text` `tel` `number` `ymd`（年／月／日選單，存成 YYYY-MM-DD）`calendar`（月曆點選，只顯示今天以後的日期，`maxMonths` 可往後翻幾個月，預設 6；存成 YYYY-MM-DD）`monthday`（月／日選單）`date` `textarea` `radio` `checkbox` `scale`（1–5 分） | 單選/複選分布、量表平均 |
| `checklist` | 勾選清單，可設門檻 `threshold`（例如 ≥3 項為高風險） | 各項勾選率、達門檻比例 |
| `options` | 選項介紹卡（內容取自最上方 `options`） | — |
| `compare` | 選項比較表（`better` 標出較佳者，手機上自動變卡片） | — |
| `quiz` | 認知測驗，作答後立即顯示正解與解說 | 各題答對率、平均答對 |
| `preference` | 價值偏好（在意程度）；`leansTo` 設定各答案傾向哪個選項 | 各題答案分布 |
| `decision` | 最後決定＋決策準備度 | 決定分布、準備度 |
| `guide` | **一次一題**的大按鈕問答（適合長者）；題目可設 `risk`（身體狀況）、`prefer`（在意的事）、`auto`（例如依年齡自動回答）、各題自訂 `choices`（數字值會算平均分數） | 各題「是」比例或平均分數 |
| `guide` 的拉條題 | 題目加 `"type": "slider"`、`left`／`right`（各一個理由與 `option`）：左右各一個理由，點數字或拖動（放開後自動跳下一題），值 -2～+2（負數同意左邊、正數同意右邊）；+1、+2 視同「是」，`preferUnless` 可寫 `{ "cost": { "lte": -1 } }` | 各格人數、拉條平均 |
| `result` | 依 `from` 指定的 guide 回答給出建議：`risk` 符合 `riskAtLeast` 項以上，或 `prefer` 符合 `preferAtLeast` 項以上且沒有 `preferUnless` 的回答 → `suitable`，否則 `other`；伺服器送出時會重算一次存起來；`more` 可列出 reference 頁放在「想多了解」 | 結果分布 |
| `result` 的規則表 | 有 `rules` 時不用分數，改成**逐條比對**：`rules` 由上往下，第一條 `when` 成立的規則決定結果 `outcome`，結果的畫面寫在 `outcomes`（`title`、`text`、`list`、`next`、`speak`、`chip` 後台標籤、`flag: true` 列為需要討論）；沒有規則成立時用 `default`。`when` 寫法：`{ "題號": 值 或 [值…] }` 全部符合才成立，`{ "any": [條件, 條件] }` 其中一個成立即可；規則裡可再放 `rules` 細分；`why` 為「因為您提到」列出的題號。範例見 `modules/sglt2i` | 各結果人數與比例 |
| `summary` | 確認送出，產生回條編號（可列印）；`afterSubmitTips` 送出後的提醒、`surveyCta` 滿意度按鈕文字 | — |

`guide` 題目的其他設定：
- `"onlyIf": { "when": { "dm": ["t2"] } }`：前面的回答符合才問這一題（有這種題目時，不顯示總題數）
- `"auto": { "daysUntil": "basic.examDate", "gte": 3 }`：依手術日期自動回答「距離手術 3 天以上」（以病人填寫當天計算）
- 選項可設 `short`（結果頁與醫護端顯示的短標籤）；是／不是題可設 `short`、`shortNo`、`shortUnknown`
- 最上層 `"dateWord": "手術"`：醫護清單的日期稱呼（預設「檢查」）

表單欄位的其他設定：
- `"type": "consent"`：個資告知＋同意勾選，`notice` 為告知內容（陣列，一段一項），`required: true` 時不勾選就不能往下（伺服器也會檢查）
- `"mask": "name"`：後台、CSV、每月報表顯示遮罩姓名（陳曉明 → 陳Ｏ明）
- `"pattern"`、`"patternMsg"`：格式檢查（例如身分證後四碼 `^[0-9]{4}$`），網頁與伺服器都會檢查
- `"inputmode": "numeric"`、`"maxlength"`：手機跳出數字鍵盤、限制字數

文字中可用 `**粗體**`；欄位加 `"sensitive": true` 會標示為個資；頁面的 `audience`：
- 不寫：病人端
- `"survey"`：滿意度調查（`/survey/<填寫ID>`，討論後由病人填寫；每份只能填一次，讀不到個資）
- `"reference"`：不單獨成頁，只在 result 頁的「想多了解」裡展開


`speak` 是按「朗讀」時念的內容。

## 後台功能

- **QR Code 海報**（`/admin/qr`）：選主題與放置地點（門診、病房、衛教單、檢查室櫃台），產生 A4 海報直接列印，
  或下載高解析 QR Code 圖片自行排版。網址會帶 `?src=地點`，每月報表的「掃碼來源」工作表會統計病人從哪裡掃碼進來。
  地點清單在 `server.js` 的 `SOURCES` 修改

- 依主題、日期篩選
- 填寫份數、平均填寫時間、平均答對題數、各決定比例、高風險比例
- 依設定自動產生各題統計圖
- 每筆資料可查看詳細內容、刪除
- **操作紀錄**：誰在什麼時間查看、匯出、刪除了資料，都會記錄下來（個資稽核用）
- 畫面右上角顯示目前登入的帳號
- **下載每月報表 (Excel)**：一鍵產生 .xlsx，可用上方日期篩選期間。內含三個工作表：
  - 「每月摘要」：每月一列＋全部合計。指標包括填寫份數、平均填寫時間、各決定人數與比例、高風險人數與比例、認知平均答對與全對比例、決策準備度、成效評估各題平均（含 SDM 前後焦慮）、焦慮下降
  - 「原始資料（不含個資）」：每份填寫一列，已排除標示 `sensitive` 的欄位
  - 「說明」：資料期間、產出時間、產出帳號與各指標定義
- 匯出原始資料 CSV（含個資，Excel 可直接開啟，中文不亂碼），欄位依 config 自動產生

報表指標依 config 自動產生，新主題不用改程式。成效評估欄位可加 `reportLabel` 設定報表上的短名稱；
`report.compare` 可設定「前後差值」指標（例如焦慮下降）。

## 預覽與試用工具

| 指令 | 產生 |
|---|---|
| `python3 tools/build-preview.py remimazolam` | 病人端單檔預覽（送出不存檔） |
| `python3 tools/build-trial.py all` | 試用版：所有主題的病人端（網址 `#p-<主題>`）。也可指定主題，例如 `remimazolam,sglt2i`。登入且有權限時存在 claude.ai 共享資料庫；沒有帳號或沒有寫入權限時改為本機示範模式（資料只存在該裝置的瀏覽器）。只供試用流程，請用假資料 |


## 上線前注意（個資）

本工具會蒐集姓名、身分證字號後四碼、電話等個資（已不收完整身分證字號）：
- 病人用自己的手機（4G/5G）掃 QR Code 填寫，所以**病人端必須對外開放**；務必經資訊室設定 **HTTPS**（可放在院內反向代理 nginx 之後），並設定 `INTERNAL_IPS` 讓後台只限院內
- 基本資料頁有個資告知與同意勾選；告知內容目前為草稿，正式使用前請本院個資窗口確認
- 一定要用 `ADMIN_ACCOUNTS` 設定強密碼，每人一組帳號，不要共用
- `data/sdm.db` 請納入備份，並限制檔案存取權限
- 平板共用時：病人端進度只存在瀏覽器分頁內（關閉分頁即清除），送出後畫面有「重新填寫」
- 若不需要某些個資欄位，直接從 config.json 刪除該欄位即可

## GitHub Pages（病人試填網址）
`docs/index.html` 是病人端預覽（送出不會存檔），開啟 GitHub Pages 後網址為 https://megan9659186.github.io/anesthesia-sdm/ 。
- 開啟方式：專案設為公開 → Settings → Pages → Source 選 **Deploy from a branch**，Branch 選 `main`、資料夾選 `/docs` → Save。
- 修改內容後更新：`python3 tools/build-preview.py remimazolam && cp preview-remimazolam.html docs/index.html`，再 commit 推送。
