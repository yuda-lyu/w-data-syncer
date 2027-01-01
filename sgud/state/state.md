# 狀態

本檔為當前已開發功能之最新狀態(現況),只記現況不寫過程(過程見 `sgud/exp/experience.md`);規則帳本(`sgud/rule/rulebook.md`)為藍圖,兩者比對即知尚未做到者.

## 功能與測試

| 功能 | 原始碼 | 測試檔 | 規則帳本 | 現況 |
|---|---|---|---|---|
| 資料單向同步(`by-orm`、`by-buffer`、`by-1to1`、`by-nto1`) | `src/WDataSyncer.mjs`、`src/syncByOrm.mjs`、`src/syncByBuffer.mjs`、`src/syncBy1To1.mjs`、`src/syncByNTo1.mjs` | `test/sync-*.test.mjs`(單輪同步,無計時器)、`test/syncer_*.test.mjs`(含計時器之整合) | R-TRACE-01、R-TIMER-TEST-01、R-SYNC-TARGET-01、R-SYNC-NONARRAY-01 | 完成;計時器(`setInterval`)已加 `opt.onTrace`;`syncer_1to1`、`syncer_orm` 已驗目標內容(夾檔案、`omTar` 資料);比對前「舊側」資料(`by-orm` 之 `tar.select()` 回傳值、`by-1to1`/`by-nto1` 之 hash 快取內容)非陣列時中止本輪並記錄錯誤,不視同空陣列(`test/sync-nonarray.test.mjs`) |
| `by-buffer` 下載歷史名稱唯一化與配對清理;名稱不是本套件所命名者不動 | `src/syncByBuffer.mjs`(`isHistName`、`genHistName`、歷史資料夾與完成狀態檔之名稱集合比對清理) | `test/sync-buffer-hist.test.mjs`(命名 11 案、配對清理 7 案)、`test/sync-buffer-hist-names.test.mjs` | R-BUF-HIST-01、R-BUF-HIST-02 | 完成;保留輪數內之歷史夾不是資料夾或無法讀取者該輪失敗而不動儲存區,逾保留輪數者每輪再試刪除(`test/sync-fs-result.test.mjs`);歷史資料夾與完成狀態檔以 20 碼(17 碼毫秒時間戳+3 碼序號)命名,同一秒/毫秒內多輪各自獨立;每輪以名稱集合逐一對應清除不完整者(無狀態檔之資料夾、無資料夾之狀態檔),`numKeep` 只計完整輪;README〈Breaking changes〉已記 |
| 檔案 CSV 來源供給器 | `src/WDataSourceFromCsv.mjs`、`src/_csvKit.mjs` | `test/sfcsv*.test.mjs` | R-TRACE-01、R-CSV-BLANKROW-01、R-CSV-HEADS-01、R-CSV-ERROR-01、R-CSV-SELECT-01、R-CSV-STABLE-01、R-CSV-RETRY-01、R-CSV-READD-01、R-SYNC-COMMIT-01 | 完成;wsemi `fsWatchFolder` 之事件原樣轉送 `opt.onTrace`;檔首 BOM 去除一個,各欄依 `heads` 順序對應,空列剔除,超出 `heads` 而整份檔案皆空之欄不輸出;記憶體只存可比對之資料,各檔以相對路徑為鍵;首次載入失敗者於檔案修正後之下一次變更視同首次載入;`select()` 列舉磁碟現況並逐檔確認,有不同者先載入、重讀或移除,各檔皆於呼叫之後確認過即回傳,其間有檔案消失、少了列(含經 `converter` 後才少者),或從未載入之檔於首次載入之前又有附加以外之異動者,全部重新確認(至多 5 次;不斷有新檔寫入時不會一直不回傳,寫入期間讀不到之新檔則仍計為重新確認),無法列舉、有檔案尚無可用資料、讀不到或仍在寫入者拒絕;`clear()` 之後一律拒絕;`converter` 回傳非陣列者視為該檔失敗;監看資料夾之名稱為監看者固定略過者,建立時拋錯;檔案已寫完(最後之時刻距今或狀態不變達 2 秒)才讀;讀取失敗自行重試,同一原因只通報一次;已載入之檔再次收到新增者只送出差異;錯誤有 `error` 監聽器者發事件,沒有者輸出至 console(遮憑證) |
| 比對拋錯時三站點之狀態安全 | `src/syncByOrm.mjs`、`src/syncBy1To1.mjs`、`src/syncByNTo1.mjs` | `test/sync-diff-throw.test.mjs`(回歸防線) | R-SYNC-COMMIT-01 | 完成;比對拋錯時目標零寫入、快取不變,下一輪對未變之狀態比對;`by-1to1`/`by-nto1` 比對拋錯時不呼叫 `funPreEnd` |
| `by-buffer` 之列舉層數(wsemi 1.9.80 起列舉函數第 2 參數為 `opt`) | `src/syncByBuffer.mjs`(4 處 `fsTreeFolder`,皆 `{ levelLimit: 1 }`) | `test/sync-buffer-levels.test.mjs`(P1~P5 共 5 案);既有 18 處測試輔助呼叫亦改為 `{ levelLimit: 1 }` | R-FSLEVEL-01 | 完成(2026-11-26);`wsemi` 下限 `^1.9.80`;變異 15 項皆擊殺;`dist/` 與 `docs/` 內為打包之舊 wsemi,待發布重新產製 |
| 檔案操作失敗之處置(wsemi `{ error }` 結果物件) | `src/syncByBuffer.mjs`、`src/syncBy1To1.mjs`、`src/syncByNTo1.mjs`、`src/WDataSyncer.mjs`(日誌 `code`) | `test/sync-fs-result.test.mjs`(54 案) | R-FSRESULT-01 | 完成(2026-11-30):讀寫 hash 快取/儲存區 hash、複製、完成狀態檔、暫存區清空失敗以固定訊息中止(系統錯誤碼在 `code`);下載歷史清理刪除失敗記 `srLog.error` 而不中止,之後各輪重試;README〈Breaking changes〉已記 |
| `by-buffer` 儲存區 hash 清單(`useStorageHash`) | `src/syncByBuffer.mjs`(`fsGetFiles`、`readStorageHash`、同步前建立與同步後比對) | `test/sync-buffer-hash.test.mjs`(25 案)、`test/sync-buffer-levels.test.mjs` P1 | R-STORAGEHASH-01 | 完成(2026-11-30):每輪比對清單與實際內容(順序不計),寫入失敗後下一輪重算並回報;儲存區無法列舉者拋固定訊息;README〈Breaking changes〉已記 |
| 取快取檔、儲存區 hash 檔之狀態失敗者該輪失敗,不視同不存在 | `src/_syncKit.mjs`(`readHashCache`)、`src/syncByBuffer.mjs` | `test/sync-cache-file.test.mjs`、`test/sync-buffer-hash.test.mjs` | R-READFAIL-01、R-CACHE-READ-01、R-STORAGEHASH-01 | 完成;判定目標檔是否為同一檔(`genSameTargets`)而取狀態失敗者,該檔之刪除記為失敗、下一輪重做 |
| 來源為空之判定(`allowEmptySource`);新增以失敗結束者不算舊資料,處理中斷者仍算 | `src/_syncKit.mjs`(`chkSrcFiles`)、`src/syncByBuffer.mjs`(`hasItem`) | `test/sync-empty-source.test.mjs` | R-SYNC-EMPTY-01、R-SYNC-NONARRAY-01 | 完成 |
| `by-orm` 寫入後重讀確認、未完成之刪除於下一輪補做 | `src/syncByOrm.mjs` | `test/sync-orm-confirm.test.mjs` | R-ORM-CONFIRM-01 | 完成 |
| `by-1to1` 逐檔提交、`by-nto1` 整批提交;結果與事件只列已成功者;呼叫回呼之前先寫處理中快取,未完成之檔下一輪必重做 | `src/syncBy1To1.mjs`、`src/syncByNTo1.mjs`、`src/_syncKit.mjs`(`diffHashs`) | `test/sync-partial.test.mjs` | R-SYNC-COMMIT-01、R-CACHE-UNDONE-01 | 完成 |
| 只改大小寫之改名:不分大小寫之檔案系統上不刪除剛寫入之檔,來源原有兩檔名而移除其一者,保留者下一輪重做一次(`by-1to1`)、以最近一輪之內容為準(`by-buffer`);`by-1to1` 保留之檔名於該輪失敗者,移除之檔名不記為完成;檔案識別碼為 0 者以實際路徑判定 | `src/_syncKit.mjs`(`genSameTargets`)、`src/syncBy1To1.mjs`、`src/syncByBuffer.mjs`(`kpFile`) | `test/sync-name-case.test.mjs` | R-SYNC-CASE-01 | 完成 |
| 路徑選項之嚴格讀取、工作資料夾不得重疊 | `src/sync*.mjs`、`src/_syncKit.mjs`(`chkFoldersSeparate`) | `test/sync-path-opt.test.mjs` | R-OPT-READ-01、R-FD-SEPARATE-01 | 完成 |
| 每筆錯誤皆發 `error` 事件、前一輪未結束發 `warn`、狀態資料夾之持有(同一行程內不得相同或互相包含)、`srLog` 隔離 | `src/WDataSyncer.mjs`、`src/_syncKit.mjs` | `test/syncer_state.test.mjs`、`test/sync-err-fields.test.mjs` | R-EVEMIT-01、R-SYNC-LOCK-01、R-FD-OWNER-01、R-SRLOG-01 | 完成 |
| `opt` 於呼叫當下讀取一次;使用端函數讀不到者該輪失敗;非一般物件之 `opt` 每輪失敗 | `src/WDataSyncer.mjs`、`src/sync*.mjs` | `test/syncer_opt_snapshot.test.mjs` | R-OPT-READ-01 規則 11～14 | 完成 |
| 於觀察回調或紀錄函數內 `clear()` 者不再開始一輪、不送 `warn` | `src/WDataSyncer.mjs` | `test/syncer_clear.test.mjs` | R-SYNCER-CLEAR-01 | 完成 |
| 來源、狀態與儲存資料夾為連結者以其實際位置全程使用 | `src/_syncKit.mjs`(`resolveFolders`) | `test/sync-link-folder.test.mjs` | R-FD-LINK-01 | 完成;CSV 來源之監看資料夾由監看者與 `select()` 於當下跟進連結(R-CSV-SELECT-01) |
| 相對路徑於呼叫當時定案,其後切換工作目錄者不受影響 | `src/_absPath.mjs`、`src/sync*.mjs`、`src/WDataSyncer.mjs`、`src/WDataSourceFromCsv.mjs`、`src/_csvKit.mjs` | `test/sync-path-at-call.test.mjs` | R-PATH-ABS-01 | 完成;記於紀錄之路徑維持使用端所給之寫法,交給回呼者亦同,只在工作目錄已切換時改為絕對路徑 |
| 交給使用端之資料為複本;使用端清單逐項檢查 | `src/_syncKit.mjs`(`copyData`、`chkItems`) | `test/sync-copies.test.mjs`、`test/sfcsv_convert.test.mjs` | R-DATA-COPY-01、R-SRC-ITEM-01 | 完成 |
| CSV 來源之 `converter` 每次載入一次、`clear()` 後不再讀檔、等待多檔 | `src/WDataSourceFromCsv.mjs`(`convert`、`getFrom`、`pickFmt`、`chkCleared`、`rests`) | `test/sfcsv_convert.test.mjs`、`test/sfcsv_convert_from.test.mjs`、`test/sfcsv_clear.test.mjs` | R-CSV-CONVERT-01、R-CSV-CLEAR-01、R-CSV-WAIT-01 | 完成 |
| 觀察回調(`opt.onTrace`)測試 | 同上 | `test/syncer_trace.test.mjs`(P1~P4:事件順序與內容、鎖、出錯、bErr、clear、五種回調)、`test/sfcsv_trace.test.mjs` | R-TRACE-01 | 完成 |
| 事件派發之監聽者隔離 | `src/WDataSyncer.mjs`(`emitWait`、`reportError`)、`src/WDataSourceFromCsv.mjs`(`emitChange`) | `test/syncer_listener.test.mjs`(15 案)、`test/sfcsv_listener.test.mjs`(6 案) | R-EVEMIT-01 | 完成(2026-12-09):對外事件皆經 wsemi `evEmit`,監聽器拋錯或 reject 不使其後事件遺失,同一事件之其餘監聽器照呼叫(等待型之同步拋錯除外);`WDataSyncer` 之監聽器出錯記 `srLog.error`、該輪 `ok=false`、發 `error` 事件;等待型事件無監聽器不等待;README〈Breaking changes〉已記;邊界見 R-EVEMIT-01 |

## 修正輪 dp2096(2027-01-01)現況

- 晚於 1.0.127(`package.json` 之 `version` 未動);對外行為變更記於 README〈Breaking changes〉.
- 內容:相對路徑於呼叫或建立當時定案(R-PATH-ABS-01);`by-buffer` 於 Windows 略過無法使用之檔名並記錄(R-BUF-WINNAME-01).
- 測試:新增 `sync-path-at-call`(22 案),`sync-fs-result` 現為 54 案;對改前之 `src`,前者 10 案、後者 5 案轉紅(其餘為對照).`sfcsv_disk` 增 4 案(兩趟列舉之狀態與途中恢復、他檔轉換期間仍持續觀察),為變異檢查所補,釘住既有行為,非本輪之行為改變.
- 最近一次驗證:2027-01-02(晚於 1.0.128;資料庫同步寫入前之複本改用 wsemi `cloneData`,位元組值與型別陣列不與目標之物件共用記憶體;wsemi 1.9.137)全套 `npm test` 1356 passing、0 failing、0 pending.
- 驗證:wsemi 1.9.136 全套 `npm test` 1354 passing、0 failing、0 pending;eslint(`src`、`test`)0 錯誤;改動行之機械變異 295 項(未抽樣)首輪殺 266,存活 29 項以既有測試重跑與補 6 案後 26 項轉被殺、3 項等價附證據.

## 修正輪 js1982(2026-12-31)現況

- 晚於 1.0.126(`package.json` 之 `version` 未動);對外行為變更記於 README〈Breaking changes〉.
- 內容(兩份外審):歷史名稱之日期須存在於日曆(R-BUF-HIST-02);`srLog.info`、`srLog.error` 於每次使用時才取得(R-SRLOG-01);`by-orm` 之清單先驗各列再比較筆數(R-SRC-ITEM-01);`change` 監聽器於 `clear()` 後才出錯者改由主控台輸出(R-CSV-CLEAR-01).只改文件者四項:`onTrace` 讀取失敗視為未給、轉換後各列來源之「位置」規則、超出 `heads` 之欄、資料列之不可列舉欄位.
- 測試:`sync-buffer-hist-names`、`sync-srlog`、`sync-src-check`、`sfcsv_clear` 增 38 案,對改前之 `src` 31 案轉紅(其餘為對照);4 項修正逐項改回皆轉紅.
- 驗證:2026-12-31(wsemi 1.9.132)全套 `npm test` 1326 passing、0 failing、0 pending;eslint(`src`、`test`)0 錯誤;改動行之機械變異 43 項(未抽樣)殺 36,存活 7 項以既有之另兩檔重跑後 6 項轉被殺、1 項等價附證據.

## 修正輪 dy1783(2026-12-29)現況

- 晚於 1.0.124(`package.json` 之 `version` 未動);對外行為變更記於 README〈Breaking changes〉.較早各輪之紀錄見 `state_rounds_20261225.md`.
- 內容(四份外審):`WDataSyncer` 之 `opt` 只在呼叫當下讀一次;於觀察回調或紀錄函數內 `clear()` 者不再開始一輪;連結資料夾解析成實際位置後使用;歷史區與完成狀態區只動本套件命名之項目;來源清單之洞與 `null` 同樣拒絕;交給使用端之資料為複本;CSV 之 `converter` 每次載入只呼叫一次、`clear()` 後不再讀檔與送事件、欄名不得重複、等待多檔之成本與檔數成正比;儲存區清單之順序不算異動.
- 新增測試檔 8 個:`sync-buffer-hist-names`、`sync-link-folder`、`sync-copies`、`syncer_clear`、`syncer_opt_snapshot`、`sfcsv_convert`、`sfcsv_convert_from`、`sfcsv_clear`.
- 最近一次驗證:2026-12-30(晚於 1.0.125,wsemi 1.9.130;監看之資料夾本身為連結者照常監看與讀取)全套 `npm test` 1288 passing、0 failing、0 pending;以 wsemi 1.9.130 跑改前之測試,`sfcsv_disk` 3 案轉紅,皆為測試之同步點.
- 驗證:2026-12-29 全套 `npm test` 1288 passing、0 failing、0 pending;eslint(`src`、`test` 全部)0 錯誤;改動行之機械變異首輪 440 項殺 375,存活 65 項經補案後 48 項轉被殺、17 項等價附證據(`WDataSourceFromCsv.mjs` 第 191 行以後為抽樣 80／156,涵蓋全部改動行);新舊對拍 128 情境 0 處不同.

## 計時器相關測試(第 1 輪,規格見規則帳本 R-TIMER-TEST-01)

- `test/syncer_1to1.test.mjs`、`syncer_buffer.test.mjs`、`syncer_nto1.test.mjs`、`syncer_orm.test.mjs`、`sfcsv.test.mjs` 已由固定等待(`delay(2500~5000)`、`setInterval(3000)` 配速)改為事件同步,期望值未改.
- 輔助:`test/tools/syncerTraceKit.mjs`(紀錄器、計數閘門、手動閘門;防懸置上限用真實計時器)、`test/tools/loadTrial.mjs`/`loadPreload.mjs`(負載試驗,複製自 wsemi,不跨套件引用).
- 效能時限類(d)與輪詢上限類(B):本套件無.

## 已知缺口與待辦

- 系統時鐘倒退時新名稱排在較舊位置,不補償(R-BUF-HIST-01);多行程共用同一歷史夾之名稱競態不處理(同一套件同時只有一輪).
- `WDataSyncer` 未給 `srLog` 且無 `error` 監聽器時,任何失敗皆無輸出(給 `onTrace` 者仍有 `fail`)(R-EVEMIT-01).
- 使用端函數或等待型事件之監聽器一直不落定時,該輪持續等待、鎖不解除,其後各次觸發略過並發 `warn`;不設逾時(R-SYNC-LOCK-01).
- `by-buffer` `useStorageHash`:儲存區內非檔案之變動(如外來子資料夾被刪)不在清單內,該輪寫入失敗者下一輪不因此回報.
- `by-buffer` `useStorageHash`:每輪對儲存區各檔計算 md5(大型儲存區之耗時隨之增加;任一檔無法讀取時該輪失敗,同步回報無異動之輪亦然).
- `WDataSourceFromCsv` 之 `ltdtDiffByKey(ltdtOld, ltdtNew)` 不可達非陣列輸入(依據見 R-SYNC-NONARRAY-01 站點表),未加檢查;`w-data-csv` 之 `parseCsv` 回傳契約若改變須重審.
- `by-buffer` 於 Windows 下載到名為保留裝置名(不含副檔名)或以點、空白結尾之檔者:晚於 1.0.127 起略過該檔並記錄,其餘照常同步(R-BUF-WINNAME-01).`by-1to1`、`by-nto1` 不寫出檔案,把檔名原樣交給回呼,由回呼略過或改名.測試:`test/sync-fs-result.test.mjs`.
- 監看資料夾之上層名稱含點者(如 `v1.0/csv`),名為 `b.swp` 一類之檔異動時沒有事件,而 `select()` 照常列出:wsemi 1.9.135 起監看者以絕對路徑判定略過與否,本套件仍以使用端所給之寫法判定(回饋 #27).
- 測試期望依 wsemi 1.9.128 寫定(狀態不合之錯誤帶 `code`、讀不到資料夾狀態即失敗);以較舊之 wsemi 執行時 `sync-cache-file` 18 案、`sync-fs-result` 11 案、`sync-buffer-hash` 2 案為紅.
- 來源清單只缺一部分者,視為那幾個檔案已移除,無從分辨(R-SYNC-EMPTY-01).
- `by-orm` 之 `ksDelWait` 只在記憶體內:行程於新增之後、刪除之前結束,且目標筆數因此多於來源者,重啟後每輪略過,只有 `srLog.info` 之紀錄;須人工刪除多出之列,或等來源筆數追上(R-ORM-CONFIRM-01).
- `by-orm` 目標之 `save` 為合併式者,來源移除欄位時目標保留舊值,該列每輪重寫而不報錯.
- 行程於寫入之後、發事件之前中斷者,該批事件不再發出(資料正確);`by-1to1`、`by-nto1` 於處理中中斷或處理後之快取寫入失敗者,該輪各異動檔下一輪再做一次(R-CACHE-UNDONE-01).
- `by-buffer` 更新儲存區中途失敗者可能只完成一部分,下一輪補齊;他同步器正在讀同一儲存區時,可能讀到未完成之檔.
- 一個目標只能有一個來源:兩個 `by-orm` 以不同來源寫同一目標者互刪,不偵測;來源相同者資料正確而事件可能重複.寫入期間他程式改同一列者,可能把已寫入者報為未落地.
- 兩個 `by-1to1` 共用 `fdSelfStorage` 而來源有同名檔者,後寫者覆蓋前者,不偵測;不同行程使用同一組狀態資料夾者,以及同一行程載入兩份本套件者不偵測,由外部避免(R-FD-OWNER-01).
- `by-buffer` 之歷史區與完成狀態區內,名稱恰為有效日期時刻之 14 碼或 20 碼而非本套件所建者,分不出來而照本套件之項目處置(R-BUF-HIST-02).
- `WDataSourceFromCsv` 首次載入大量小檔時,總時間約為每檔 15 毫秒(Windows),為佇列逐檔之間隔,不是處理器時間;屬 wsemi `pmQueue`(回饋 #23).
- `WDataSourceFromCsv` 之 `converter` 把一列展開成數列而主鍵全為新值者,變更之事件內沒有轉換後之列,須由 `select()` 取得(R-CSV-CONVERT-01).
- `WDataSourceFromCsv` 之 `select()` 每次取全部檔案之狀態,耗時隨檔數增加(2,000 檔約多 0.1 秒);剛寫過而從未載入之檔另多讀一次內容,列舉期間又有異動者再讀一次;同一檔持續以不到 2 秒之間隔寫入者 30 秒後拒絕,多檔持續改寫且每次都少了列而重新確認達 5 次者拒絕(含 `converter` 只留部分列而使舊列隨附加退出者,這類篩選須放在 `select()` 之後).結果不是所有檔案同一瞬間之內容(R-CSV-SELECT-01).
- `WDataSourceFromCsv` 之 `select()` 可能缺列之兩種情形:①一列於某檔兩次載入之間搬入又搬走,或於一次列舉期間在檔案間移動而其原檔從未載入亦未被該次列舉看到,或剛寫過而從未載入之檔於首次載入之前因附加而使原有之列失效(`converter` 依其後之列濾掉,或最後一列尚無換行而被接續)且該列同時搬到先前確認過之檔,或該類檔之最後一列沒有換行、其主鍵在列尾而以無效字元或 NUL 結尾並被改寫成另一列,下一次呼叫即有;②一列搬到曾載入而現內容不合格之檔,至該檔修正為止.以它為 `by-orm` 之來源而來源筆數不少於目標者,該輪會刪除該列而於其後再新增,目標端另記之欄遺失(R-CSV-SELECT-01〈限制〉).
- `by-1to1`:只改大小寫之改名,而檔案系統不提供檔案識別碼(`ino` 為 0)且實際路徑亦分不出為同一檔(含目標檔為連結、取不到實際路徑)者,仍呼叫 `funRemove` 而刪掉剛寫入之檔,快取記為完成而不再補回(R-SYNC-CASE-01).
- `by-nto1`:`funProc` 失敗之輪,該批新增之檔皆視為可能已寫出;其後來源真的清空者亦拒絕,須給 `allowEmptySource` 才刪除(R-SYNC-EMPTY-01).
- `WDataSourceFromCsv`:寫入停頓超過 2 秒之檔無法與已寫完者分辨;剛寫入之檔約 2 秒後才載入(R-CSV-STABLE-01).
- `WDataSourceFromCsv` 之列舉比對已於 Windows 實測;其他平台、網路磁碟、檔案符號連結未實測(檔案識別碼不列入比對,每次不同者以替身驗過).
- `WDataSourceFromCsv` 監看之資料夾被刪除並重建,而檔案系統重用同一識別碼者(部分 Linux 檔案系統),監看者得知不了,其後之異動可能不發事件;`select()` 不受影響(底層 wsemi `fsWatchFolder`,R-WATCH-ROOT-REPLACE-01).
- `by-nto1` 之來源檔只改大小寫之改名,於不分大小寫之檔案系統上須由 `funProc` 先處理 `del` 再處理 `add`,本套件不知其目標而無從代為避免(R-SYNC-CASE-01).
- `WDataSourceFromCsv` 監看之資料夾內有無權列舉之子資料夾或目標不存在之連結者,`select()` 拒絕,以它為來源之同步停止,直到處理;只聽事件而不呼叫 `select()` 者不會得知.
- `WDataSourceFromCsv` 監看之資料夾本身被移走再復原者,期間刪除之檔於下一次 `select()` 才移除並送出 `del`;只聽事件而不呼叫 `select()` 者不會得知(R-CSV-READD-01).
- 一個 CSV 檔首次載入即失敗時 `select()` 拒絕,以它為來源之同步整批停止,直到該檔修正或移除(R-SYNC-COMMIT-01 規則⑦).
- 多個 CSV 檔之主鍵互相重複(跨檔)者,`by-orm` 之比對拋錯而發 `error` 事件,該輪不寫入;供給器不另檢查(R-CSV-ERROR-01).
- 較早之驗證:2026-12-09(事件派發之監聽者隔離,R-EVEMIT-01:`wsemi` ^1.9.110;全套 `npm test` 169 passing、0 failing、0 pending(修前基準 148,新增 `syncer_listener` 15 案、`sfcsv_listener` 6 案);新增之 21 案對修前版 19 案紅、2 案綠(正常等待與錯誤碼併記之行為保持案);ESLint 0 error;未發布、未提交,`package.json` 之 `version` 未動).前一次(2026-11-30,R-FSRESULT-01、R-STORAGEHASH-01:全套 `npm test` 148 passing、0 failing、0 pending,含 `test/sync-fs-result.test.mjs` 33 案、`test/sync-buffer-hash.test.mjs` 23 案;ESLint 0 error;未發布、未提交).前一次(2026-11-26,wsemi 1.9.80 列舉函數第 2 參數遷移,R-FSLEVEL-01:全套 `npm test` 92 passing、0 failing、0 pending(前一次 87,新增 `sync-buffer-levels` 5 案);變異 15 項(5 站點×3 種)皆擊殺、對照全綠;ESLint 0 error;未發布、未提交,`package.json` 之 `version` 未動).前一次(2026-11-19,dsy492j:`wsemi` 升至 1.9.70(`ltdtDiffByKey` 訊息改為 `invalid <名稱>: must …`,不帶輸入值),`package.json` 依賴下限改為 ^1.9.70;全套 `npm test` 升版後改期望前 86 passing、1 failing(`sfcsv_rows` 之「只有主鍵空之列」案,`test/sfcsv_rows.test.mjs:191` 以舊字面比對),依實測訊息改期望後 87 passing、0 failing、0 pending;`src` 無舊字面;未發布、未提交).前一次(2026-11-14,syncer430b:記憶體只存可比對之資料,取代 syncer430 之「重建基準」):全套 `npm test` 87 passing、0 failing、0 pending(約 38 秒;前一輪 83,`sfcsv_rows` 由 8 案增為 12 案);以 syncer430 之工作樹為修前,改寫後之 `sfcsv_rows` 12 案中 6 案紅(首次載入含重複主鍵/空主鍵各 1、舊側無資料之存檔含重複主鍵 1、只有主鍵空之列須由驗證拒收 1、首次載入轉換拋錯後之存檔 1〔修前報 `does not exist`〕、未進記憶體之檔被刪除 1)、6 案綠(含 syncer430 已有之空列與比對失敗 6 案),修後 12 案全綠;變異 12 項皆擊殺(見 R-SYNC-COMMIT-01);事件迴圈阻塞 400:1000 三次、1500:3000 兩次(`sfcsv_rows`+`sync-diff-throw` 共 16 案×5)0 失敗;ESLint 0 error;未發布、未提交.前一次(2026-11-14,syncer430,wsemi 1.9.60 `ltdtDiffByKey` 改拋錯之下游調整):`wsemi` 升至 1.9.60(`npm i wsemi@1.9.60`,`package.json` 依賴下限隨之改為 ^1.9.60);新增 `sfcsv_rows` 8 案、`sync-diff-throw` 4 案;全套 83 passing;修前(僅升 wsemi、`src` 為 HEAD)`sfcsv_rows` 7 案紅;變異 12 項皆擊殺.前一次(2026-11-12,非陣列舊側資料修正):以 wsemi 下一版工作樹打包檔(`--no-save` 安裝,檔名版號仍為 1.9.57)實測;全套 `npm test` 71 passing、0 failing(約 22 秒;修前既有 45 案全綠,新增 `sync-nonarray` 26 案);新檔對未改程式 26 案中 20 案紅(6 案為正常路徑守住/對照案,修前亦綠);變異 13 項新測試皆擊殺;ESLint 0 error;`package.json` 之 `version`(1.0.60)與 `wsemi` 依賴下限(^1.9.57)未動,本輪修正僅用 wsemi 既有之 `isarr`,與 wsemi 新舊版行為無關;未發布.前一次(2026-10-31,第二輪修正):全套 `npm test` 45 passing、0 failing(約 21 秒;`sync-buffer-hist` 18 案、`syncer_orm` 2 案);修前紅:`sync-buffer-hist` 配對清理 6 案(含 1 案回歸對照綠);變異 12 項(`syncByOrm` 5 項、`syncByBuffer` 7 項)新測試皆擊殺、無存活,動工前(HEAD)測試對其中 7 項存活(`syncByOrm`:`tar.del` 略過、刪錯列、移除跳過規則;`syncByBuffer`:還原修正、`numKeep` 取清理前、清理後不更新清單、數量差閘門);`syncer_orm` 重跑 5 次(無負載)、5 次(事件迴圈阻塞 400:1000)、3 次(重度阻塞 1500:3000)皆 0 失敗(未跑 CPU 壓力行程);ESLint 0 error;未發布(`package.json` 之 `version` 未動,現為已發布之 1.0.47).前一輪(2026-10-31,第一輪修正):全套 37 passing、0 failing(約 17 秒);變異 11 項新測試皆擊殺,動工前版 `syncer_1to1` 對 3 項 `syncBy1To1` 變異皆存活.再前一輪(2026-10-29,tm-datasyncer 第 1 輪):全套 25 passing、0 failing;負載試驗(8 壓力行程／事件迴圈阻塞 400:1000／重度阻塞 1500:3000 各 6 次,5 檔共 5 案)案次(5 檔×6 次=30)失敗數:改造前 CPU 壓力 0、事件迴圈阻塞 5(全在同一次含 11 秒外部停頓之行程)、重度阻塞 12(`sfcsv`、`syncer_orm` 各 6/6)→ 改造後 0／0／0;變異 23 項,舊測試擊殺 12、新測試擊殺 22(存活 S2:`syncer_1to1` 不驗目標夾,已於 2026-10-31 補驗並擊殺).
- 依賴:`wsemi` ^1.9.132(2026-12-31 起另用 `isday`;2026-12-30 起監看路徑本身為連結者須 1.9.130;2026-12-25 起另用 `fsGetEntryKind`、`isPathInside`;2026-12-24 起另用 `getOptReader` 之 `rd.strictPath`〔含 `nonBlank`〕、`rd.read`,`fsIsPathOverlap`、`fsRealPath`、`maskDiagText`、`maskDiagErr`、`setOwnKey`;2026-12-22 起另用 `getOptReader`〔`rd`、`rd.int`、`rd.strict`〕、`fsReadJson`、`fsWriteTextAtomic`、`now2str`、`fsCreateFolder` 之 `followLink`;其中 `evEmit` 逐一派發與 `funError`,1.9.110 起;`chkFsResult`,1.9.86 起;列舉函數第 2 參數為 `opt`,1.9.80 起;`ltdtDiffByKey` 壞資料拋錯,1.9.60 起;訊息格式 1.9.70 起;另 `getTrace`、`fsWatchFolder` 之 `onTrace`、`nowms2strp`)、devDependency `w-orm-lowdb` ^1.0.121.
