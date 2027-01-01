# 規則帳本

本檔為套件設計與開發階段之規則帳本(藍圖),為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.當前已做到哪些記於`sgud/state/state.md`.過長時依類型拆為`rulebook_<類型>.md`,本檔只留索引.

## 分冊索引

2026-12-26 起依類型分冊(只搬移,條號、節號、標題與內容不變).他處所引之「rulebook.md 之某條」依下表找到所在之檔.新增規則時編號續用、寫入所屬分冊,並更新本表.

| 檔 | 內容 | 條號或節 |
|---|---|---|
| `rulebook.md`(本檔) | 總說明、分冊索引、觀察回調與測試之同步 | R-TRACE-01、R-TIMER-TEST-01、R-SYNC-TARGET-01 |
| `rulebook_sync.md` | 舊側非陣列、提交時點、只改大小寫、來源為空、by-orm 確認、輪次鎖 | R-SYNC-NONARRAY-01、R-SYNC-COMMIT-01、R-SYNC-CASE-01、R-SYNC-EMPTY-01、R-ORM-CONFIRM-01、R-SYNC-LOCK-01 |
| `rulebook_storage.md` | 下載歷史名稱、檔案函數之結果、儲存區 hash、列舉層數、快取讀取與相容、處理中快取、資料夾互斥 | R-BUF-HIST-01、R-BUF-HIST-02、R-BUF-WINNAME-01、R-FSRESULT-01、R-STORAGEHASH-01、R-FSLEVEL-01、R-CACHE-READ-01、R-READFAIL-01、R-CACHE-COMPAT-01、R-CACHE-UNDONE-01、R-FD-SEPARATE-01、R-FD-OWNER-01 |
| `rulebook_csv.md` | 空列、`opt.heads`、錯誤出口、`select()` 逐檔確認、讀取穩定與重試 | R-CSV-BLANKROW-01、R-CSV-HEADS-01、R-CSV-ERROR-01、R-CSV-SELECT-01、R-CSV-STABLE-01、R-CSV-RETRY-01、R-CSV-READD-01 |
| `rulebook_callback.md` | 對外事件派發、使用端回呼、opt 讀取、srLog | R-EVEMIT-01、R-USERFUN-01、R-OPT-READ-01、R-SRLOG-01 |
| `rulebook_data.md` | 連結資料夾之解析、清除後不再執行、交給使用端之複本、清單各項之檢查、相對路徑之定案 | R-FD-LINK-01、R-SYNCER-CLEAR-01、R-DATA-COPY-01、R-SRC-ITEM-01、R-PATH-ABS-01 |
| `rulebook_csv_convert.md` | CSV 來源之 `converter` 只呼叫一次、清除、等待多檔 | R-CSV-CONVERT-01、R-CSV-CLEAR-01、R-CSV-WAIT-01 |

## R-TRACE-01 計時器相關函數提供觀察回調 `opt.onTrace`

- 來源規格:主控 dspec「計時器相關函數之觀察回調與測試」(P1~P7;2026-10-28 定稿).本節只記摘要與本套件之站點全集.
- 規則:凡含計時器(輪詢、重試、節流、防抖、排程、逾時)之函數,提供選用之 `opt.onTrace`,於內部有意義之事件**同步**呼叫,傳入凍結物件 `{ type, ... }`(`type` 於 JSDoc 列舉,其餘欄位為原始值快照,欄位名不得為 `type`,不放 Error 物件);未傳時行為與原版相同、不組事件物件;回調拋錯與回傳之 rejection 一律忽略;函數釋放(`clear`)後不再通知.取得回調一律 `import getTrace from 'wsemi/src/getTrace.mjs'`(單一擁有者在 wsemi,不自寫).
- 站點全集與判準(盤點指令:`git grep -n "setInterval\|setTimeout" -- src`;`git grep -n "fsWatchFolder" -- src`):

| 站點 | 判準 | 事件 |
|---|---|---|
| `src/WDataSyncer.mjs` `setInterval(timeInterval)` | 已套 | `tick`、`begin`、`emit`、`fail`、`done`、`clear`(JSDoc `opt.onTrace`);同步函數已記錄之每筆錯誤亦各發一則 `fail`,該輪 `done` 之 `ok` 為 `false`(R-EVEMIT-01 規則 6) |
| `src/WDataSourceFromCsv.mjs` `fsWatchFolder(fd, …)`(計時器在 wsemi) | 已套(套件自身先由 `ready` 與 `tick` 得知初次掃描狀態,並於 `tick` 處理觀察中與待重試之檔〔R-CSV-STABLE-01、R-CSV-RETRY-01〕,再把同一事件物件原樣轉送並交還回傳值,事件同 wsemi `fsWatchFolder`;使用端拋錯不影響套件自身之判定;使用端未給 `opt.onTrace` 時事件物件仍會產生而只供套件自身使用,對外無任何差異) | `tick`、`watch`、`ready`、`emit`、`error`、`unwatch`、`closed`、`clear` |
| `src/sync*.mjs` | 無計時器,不套 | — |

- 測試:`test/syncer_trace.test.mjs`、`test/sfcsv_trace.test.mjs`(語意:事件順序與內容、鎖跳過、出錯、`bErr`、`clear` 後不通知、釋放計時器;P3/P4:未傳、紀錄器、拋錯、回傳 rejection、非函數五種回調結果相同).指令:`npm test`.

## R-TIMER-TEST-01 計時器相關測試以事件同步,不以時間同步

- 規則:測試對計時器相關函數,同步點為被測物事件(`opt.onTrace` 或其自身事件),不用 `delay`/`setTimeout`/固定等待後檢查;否定觀察窗(「之後不再發送」)改以「N 輪」計(例:兩個 `done` 且 `b` 為 false 之輪).改動來源檔案須在 `done` 事件之同一事件迴圈回合內(`await` 該事件後立即同步寫入),使其不與進行中之輪重疊.防懸置上限用模組載入時保存之真實 `setTimeout`/`clearTimeout`(見 `test/tools/syncerTraceKit.mjs`).
- 站點全集與判準(盤點指令:`git grep -n "delay(\|setInterval(\|setTimeout(" -- test`):

| 站點 | 判準 |
|---|---|
| `test/syncer_1to1.test.mjs`、`syncer_buffer.test.mjs`、`syncer_nto1.test.mjs` 之 `delay(2500/3000)` | 已改(以 `done` 事件同步) |
| `test/syncer_orm.test.mjs` 之 `setInterval(3000)` 配速與 `delay(5000)` | 已改(逐筆等來源 `change` 與同步 `change` 事件;`ready` 事件為首筆之前提) |
| `test/sfcsv.test.mjs` 之 `setInterval(3000)` 配速 | 已改(逐筆等來源 `change` 事件;末筆寫入後不等偵測,同原期望) |
| `test/tools/syncerTraceKit.mjs` 之 `setTimeout` | 刻意保留(防懸置上限,真實計時器) |

- 負載試驗:`test/tools/loadTrial.mjs`、`loadPreload.mjs`(CPU 壓力 8 行程、事件迴圈阻塞 400:1000、重度阻塞 1500:3000;須 `quiet-run --lock-exclusive`).

## R-SYNC-TARGET-01 同步測試須驗目標之落地結果,不只驗事件

- 規則:凡同步有落地目標(目標資料夾之檔案、目標資料庫)者,其測試於新增、修改、刪除各階段後,須斷言**目標之實際內容**(例:目標夾各檔名與檔案內容),不得只斷言事件或回傳值.原因:事件與回傳值來自差異比對,與「回呼是否真的把檔案寫入或刪除目標」無關,只驗事件時,「不執行 `funProc`/`funRemove`」之變異全部存活(`syncer_1to1` 於 2026-10-29 變異 S2 即如此).含計時器之整合測試於某輪 `done` 事件後同一事件迴圈回合內取目標快照(見 R-TIMER-TEST-01),不與下一輪重疊.
- 站點全集與判準(盤點指令:`git grep -n "fdSelfStorage\|fdFromStorage:\|tar:" -- test`):

| 站點 | 目標 | 判準 |
|---|---|---|
| `test/sync-1to1.test.mjs` | `fdSelfStorage` 檔案內容(`snapshot`) | 已套(原即有) |
| `test/syncer_1to1.test.mjs` | `fdSelfStorage` 檔案內容(`snapshot`;新增、修改、刪除、無異動各階段) | 已套(2026-10-31 補) |
| `test/sync-buffer.test.mjs`、`test/syncer_buffer.test.mjs` | `fdFromStorage` 檔案內容 | 已套(原即有) |
| `test/sync-orm.test.mjs` | `tar` 資料 | 已套(原即有) |
| `test/syncer_orm.test.mjs` | `omTar`(lowdb)資料(`snapshotTar`:新增、修改、刪除(replace)、無異動、來源筆數少於目標各階段) | 已套(2026-10-31 補) |
| `test/sync-nto1.test.mjs`、`test/syncer_nto1.test.mjs` | 無落地目標(`funProc` 只收差異) | 不適用(以 `funProc` 收到之差異為結果) |

- 測試:`test/syncer_1to1.test.mjs`(`should leave target folder as …`).變異(`src` 副本,2026-10-31):S2 不執行 `funRemove`、S2b 不執行 modify 之 `funProc`、S2c 不執行 add 之 `funProc`——動工前版 `syncer_1to1` 三者皆存活,新版皆擊殺.
- 測試:`test/syncer_orm.test.mjs`(`should leave target data as …`;每階段於來源偵測到且同步至目標之事件後、下一筆寫入來源前,以 `omTar.select()` 取快照,每列 `id=value` 依 `id` 排序).階段:逐筆新增、第 4 筆時修改第 3 筆、replace(同一來源檔刪一列加一列,來源筆數不變,故目標 `del`+`insert`)、無異動兩輪、來源筆數少於目標(依 `syncByOrm` 規則跳過,目標不隨來源刪除).變異(`src` 副本,2026-10-31,變異副本與工具為暫存、用畢即清,結果見該輪報告):不執行 `tar.insert`/`tar.save`/`tar.del`、`tar.del` 刪成 `r.same`、移除「來源筆數少於目標時跳過」——新測試皆擊殺;動工前版對 `tar.del` 略過、刪錯列、移除跳過規則三項存活;略過 `tar.insert`/`tar.save` 者新舊測試皆因目標不收斂(等不到無異動之輪)逾時而敗,非資料斷言之功.
