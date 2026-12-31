# 規則帳本:CSV 來源之轉換、清除與等待

本檔為 `rulebook.md` 之分冊(2026-12-29 起),總說明與〈分冊索引〉見該檔;CSV 來源之其餘各條在 `rulebook_csv.md`.

## R-CSV-CONVERT-01 `converter` 每次載入只呼叫一次,記憶體、`select()` 與事件皆取自同一次結果

- 來源:2026-12-29 dy1783(D4).改前一個檔有變更時,全部列轉換一次,新增、修改、刪除之列又各轉換一次,且皆為記憶體內之同一物件:就地修改之 `converter`(如單位換算)使同一列換算兩次以上,事件與 `select()` 之值不一致,並改到其後比對所用之原列.
- 規則:
  1. 一次載入(首次、變更)以該檔全部之列呼叫 `converter` 恰一次(`convert`);交給它者為複本,比對一律用轉換前之列.其回傳值亦存為複本,事後再改寫所回傳之列者不影響.
  2. 首次載入與檔案移除之事件,`ltdtFmt` 為該檔全部轉換後之列.變更之事件只取來自 `ltdt` 各列者(`pickFmt`),依 `converter` 所回傳之順序;刪除之列取自前一次載入之結果.
  3. 轉換後之列來自哪一原列(`getFrom`),依序採第一個成立者:
     1. 與所交給之列為同一物件(就地修改).
     2. 主鍵:每一列之主鍵各自對上不同之原列(數字與同值之數字字串視為相同;同一檔內有兩列之數值相同〔`'01'`、`'1'`〕者,該數值不採用).
     3. 位置:筆數與原列相同,且由第 1 點得知者皆在原位.主鍵被改寫成另一列之主鍵者因此仍對得上.
     4. 只取主鍵對得上者;其餘(如合計列)視為不來自任何一列.
  4. 不來自任何一列者不在變更之事件內,仍在 `select()` 之結果內(JSDoc、README 註明).
  5. 沒有給 `converter` 者不複製、不對應.
- 不採「事件只送原列」或「變更時送全部轉換後之列」:前者改變既有之事件形狀,後者使下游把沒有變更之列再處理一次.
- 站點(盤點指令:`git grep --untracked -nE "\b(convert|pickFmt|getFrom|converter)\(" -- src`;2026-12-29 去註解列後命中 7 處,`converter(` 之呼叫只有 `convert` 內一處).
- 限制:一對多(一列展開成數列)且主鍵全為新值者,變更之事件內沒有轉換後之列,須由 `select()` 取得.
- 測試:`test/sfcsv_convert.test.mjs`(十餘種 `converter` × 同步／非同步:每列只換算一次、事件與 `select()` 一致;主鍵互換、反轉順序、合計列、數值相同之主鍵、事後改寫、轉換失敗後重來)、`test/sfcsv_convert_from.test.mjs`(規則 3 之次序:就地改寫主鍵並改順序、原物件移動過、原物件未動而其餘主鍵為新值、不是物件或沒有主鍵者).指令:`npm test`.

## R-CSV-CLEAR-01 `clear()` 之後不再讀檔、不更新記憶體、不送事件

- 來源:2026-12-29 dy1783(D2).改前已排隊之檔照常讀取、轉換並送出事件.
- 規則:
  1. 已排隊而未開始之讀檔與移除不執行(`runRead`、`remove` 開頭先查 `cleared`).
  2. 進行中之一個,於每次等待(解析、轉換)結束後以 `chkCleared()` 中斷,不更新記憶體.因此中斷者不算失敗:`fail` 於 `cleared` 時不記錄、不通報.
  3. 同一次變更之各事件,於監聽器內清除者,其後之事件不送(`emitChange` 先查 `cleared`).
  4. `select()` 之處置見 R-CSV-SELECT-01 規則 10.
  5. `change` 監聽器於清除之後才出錯者(監聽器內 `clear()` 後拋錯,或所回傳之 Promise 被拒),不發 `error` 事件,由 `reportErr` 改以主控台輸出(已遮憑證),不得靜默(js1982).
- 規則 1 之 `remove` 與規則 2 於轉換後之 `chkCleared()` 單獨拿掉時對外結果不變(`emitChange` 亦查 `cleared`,而清除後之記憶體取不到);兩者仍須保留,`emitChange` 為第二道.規則 2 於解析後之 `chkCleared()` 不是冗餘:拿掉即於清除後仍呼叫 `converter`.
- 站點全集(盤點指令:`git grep --untracked -nE "\bcleared\b|chkCleared\(" -- src/WDataSourceFromCsv.mjs`;2026-12-31 去註解列後命中 20 處;判準:`memory.set`、`evEmit` 之前,自最近一次等待之後必查過).
- 測試:`test/sfcsv_clear.test.mjs`、`test/sfcsv_data.test.mjs`、`test/sfcsv_disk.test.mjs`(清除於轉換中〔成功、失敗〕、讀檔後〔首次載入、變更〕、第一個事件之監聽器內;排隊之移除;監聽器清除後同步拋錯、非同步被拒 × 有無 `error` 監聽器).指令:`npm test`.

## R-CSV-WAIT-01 等待多檔載入時,每一檔結束只更新剩餘筆數,不重查全部

- 來源:2026-12-29 dy1783(D3).改前每一檔結束即重查全部作業,成本隨檔數之平方成長.
- 規則:
  1. 等待中之 `select()` 各持有一個尚未結束之作業之 `Set`(`rest`,登記於 `rests`),作業結束時逐一移除,歸零即醒來.
  2. 逐檔計算等待寫完之時間(`isOver`)只於監看之週期輪詢(每 100 毫秒)時做,不於每一檔結束時做.
  3. 等待結束(含 `clear()`)即自 `rests` 移除.
- 站點(盤點指令:`git grep --untracked -nE "\brests?\.|\brests\b|\buntil\(|\bwake\(" -- src/WDataSourceFromCsv.mjs`;2026-12-29 去註解列後命中 12 處).
- 量測(每檔 1 列,首次載入):5,000 檔之處理器時間由 6.8 秒降為 2.5 秒;總時間不變(約 77 秒),為佇列逐檔之間隔(Windows 計時器約 15 毫秒),屬 wsemi `pmQueue`,見回饋 #23.
- 測試:`test/sfcsv_clear.test.mjs`(`describe('waiting for many files')`:40 檔與 160 檔,週期輪詢以外之查詢次數與檔數成正比;已結束之各次 `select()` 不留在 `rests`)、`test/sfcsv_disk.test.mjs`(等待上限:單檔、每次讀取期間又有異動、多檔各自計算).指令:`npm test`.
