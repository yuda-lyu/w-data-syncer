# 規則帳本

本檔為套件設計與開發階段之規則帳本(藍圖),為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.當前已做到哪些記於`sgud/state/state.md`.過長時依類型拆為`rulebook_<類型>.md`,本檔只留索引.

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

## R-SYNC-NONARRAY-01 比對前之「舊側」資料與來源清單須為陣列,非陣列中止本輪,不視同空陣列

- 來源:wsemi `ltdtDiffByKey` 對非陣列亦非物件之輸入改回空結果(wsemi 下一版,2026-11-12);原則:自有套件不留相容路徑、品質優先,不把非陣列視同 `[]`.
- 規則:凡以 `ltdtDiffByKey` 比對之「舊側」資料,來自外部(目標端 `select()` 回傳值、磁碟快取檔)者,於比對前須確認為陣列(`isarr`,空陣列合法=尚無資料);非陣列時**記錄錯誤事件並中止本輪**,訊息為固定文字、不帶輸入值,不改寫任何持久狀態(目標端、快取檔).不得放行(放行後 `sortBy` 或舊版 `ltdtDiffByKey` 會將其當成空陣列,來源全數被當成新增;新版 `ltdtDiffByKey` 則回空結果而靜默不同步,同時快取被覆寫).
- 來源清單(2026-12-24 ds1533):`by-1to1`、`by-nto1` 之 `funGetVfpsSrc` 回傳值亦須為陣列,由 `_syncKit.mjs` 之 `chkSrcFiles` 於計算 hash 之前檢查,非陣列以 `invalid funGetVfpsSrc result: must be an array` 中止.改前 `{}` 經逐項處理函數成為空清單,已同步之檔案全數刪除.
- 站點全集與判準(盤點指令:`git grep --untracked -nE "ltdtDiffByKey\(|chkSrcFiles\(" -- src`;2026-12-25 實跑,`ltdtDiffByKey(` 之程式站點 5 處:`WDataSourceFromCsv.mjs` 2〔皆非外部舊側,見表末〕、`_syncKit.mjs` 之 `diffHashs` 1〔`syncBy1To1.mjs`、`syncByNTo1.mjs` 共用,快取已先經下表之檢查〕、`syncByOrm.mjs` 2〔主比對,與寫入後確認單列是否相同之 `isSame`〕;`chkSrcFiles(` 呼叫 2 處;另有 JSDoc 文字 1 處與定義 1 處):

| 站點 | 舊側資料來源 | 判準 |
|---|---|---|
| `src/syncByOrm.mjs`(寫入前之 `tar.select()`) | `tar.select()` 回傳值 | 已套:`!isarr` → `srLogError({ event: 'syncByOrm-selectTar' })` 並 `throw`(固定訊息 `invalid tar.select result: must be an array`,依 dspec〈輸入參數之檢測機制〉§6 之 `invalid <名稱>: must be <種類描述>`);位於「來源無資料略過回傳 null」之後、「來源筆數少於目標」之前,故來源無資料時不讀目標、兩種情形分開.注意 `sortBy(ltdtTar, key)` 會先把非陣列轉成陣列,所以此站點修前即為「全數新增」而非靜默不同步.該 `Error` 經 `markLogged` 標記,`WDataSyncer` 不重複記錄 |
| `src/syncByOrm.mjs`(寫入後重讀之 `tar.select()`) | 同上 | 已套:非陣列視同重讀失敗(R-ORM-CONFIRM-01 規則 5) |
| `src/syncByOrm.mjs`(來源「有無資料」之判定) | `src.select()` 回傳值 | 已套:`!isarr1`(陣列且長度至少 1)才略過並記錄 `syncByOrm-selectSrc`(`no src, skip and waiting...`)回傳 `null`;`[{}]`、`[null]`、`['']` 等長度至少 1 之陣列不屬「無資料」,進入 `ltdtDiffByKey` 逐列檢測而拋錯(2026-12-22 ds1055:原用 `isearr`,把元素內容不可比對者誤判為無資料而每輪靜默略過).空陣列與非陣列之略過不變 |
| `src/syncBy1To1.mjs`(經 `_syncKit.mjs` 之 `readHashCache`) | `hash.json` 快取檔解析結果(`hashsOld`) | 已套:`readHashCache` 內 `!isarr` → `throw`(固定訊息 `invalid hash cache content: must be an array`),由既有 `catch` 記錄 `event: 'proc'` 並中止(`bErr: true`,與 JSON 解析失敗同處置,不呼叫 `funProc`/`funRemove`/`funPreEnd`),快取檔維持原樣 |
| `src/syncByNTo1.mjs`(經 `_syncKit.mjs` 之 `readHashCache`) | 同上 | 已套(同上,不呼叫 `funProc`) |
| `src/syncBy1To1.mjs`、`src/syncByNTo1.mjs`(`funGetVfpsSrc` 之後) | 來源清單 | 已套:`chkSrcFiles`,由既有 `catch` 記錄並中止;空清單之判定見 R-SYNC-EMPTY-01 |
| `src/WDataSourceFromCsv.mjs`(`readSave` 內之 `ltdtDiffByKey(ltdtOld, ltdtNew, key)`) | 記憶體 `memory` 內之 `ltdtOld`,新側 `ltdtNew` | 刻意不套(不可達):兩者皆為 `parseText` 之回傳值,`parseText` 回傳 `wdc.parseCsv` 之結果經 `filter`/`map` 後之陣列,`parseCsv` 只 resolve 陣列(`w-data-csv` `WDataCsv.mjs` `getRows` 之 `res`)或 reject;`memory.ltdt` 只由該回傳值寫入,`readSave` 取 `ltdtOld` 前已檢查 `memory.has(fn)`.若 `w-data-csv` 的 `parseCsv` 回傳契約改變,須重審本站點 |

- 測試(來源有無資料之判定,2026-12-22 ds1055):`test/sync-src-check.test.mjs`(`[{}]`、`[null]`、`['']`、`[[]]` 於 `syncByOrm` 拋 `ltdtDiffByKey` 之訊息且目標零寫入;經 `WDataSyncer` 之 `by-orm` 發 `error` 事件;空陣列與非陣列之略過維持,為釘住現行行為之案).
- 測試(來源清單):`test/sync-empty-source.test.mjs`(兩模式各以 `{}`、`{a:1}`、`undefined`、`null`、`'abc'`、`5`:訊息全文、回呼 0 次、目標檔與快取檔位元組不變).
- 測試:`test/sync-nonarray.test.mjs`(26 案):`by-orm` 之 `tar.select()` 回 `undefined`/`null`/`{}`/物件/字串/數字各一(拋錯且訊息等於固定文字、`srLog.error` 恰一筆、目標 `insert`/`save`/`del` 零呼叫)、回 `[]` 全數新增、來源無資料(`undefined`/`null`/`[]`)略過回 `null` 且不讀目標;`by-1to1`、`by-nto1` 各:快取為 `null`/`123`/`"x"`/`{}`/物件/`true`(`bErr: true`、`srLog.error` 恰一筆、`funProc`/`funRemove`/`funPreEnd` 零呼叫、目標夾無檔案、快取檔原文不變)、JSON 無法解析之對照案(形狀相同)、快取為 `[]` 全量新增且快取更新;經 `WDataSyncer` 兩案(`by-orm` 的 `tar.select` 回 `null` → `fail`/`error` 事件帶固定訊息、目標零寫入、回復為陣列後同步成功;`by-1to1` 快取 `null` → `done` 之 `bErr` 為 true).指令:`npm test`.
- 變異(`src` 副本於 `./tmp/`,2026-11-12,13 項皆擊殺):三站點各「拔除檢查」(改回舊寫法)、「改視同空陣列」、「檢查過嚴(`isearr`,空陣列也拒)」、「訊息帶輸入值」,`syncByOrm` 另「不記錄錯誤」「改回傳 null」.

## R-CSV-BLANKROW-01 CSV 解析後剔除空列

- 來源:wsemi 1.9.60 起 `ltdtDiffByKey` 遇壞列(非物件、缺主鍵)、主鍵值無效(`undefined`、`null`、`''`)、同側主鍵重複、主鍵型別混用一律拋錯(原靜默略過);裁定(主控 2026-11-14,第 430 項第二批)「若 CSV 空列被擋,於 w-data-syncer 解析時先剔除,不在本函數放寬」.
- 規則:`WDataSourceFromCsv` 之 `parseText`(`readInsert`、`readSave` 共用)於 `wdc.parseCsv` 後、換回 `heads` 欄名前,剔除「無欄位或全部欄位皆為空白字串(空字串或只有空白,以 `trim` 判)」之列;只要有任一欄位非空白即保留(不以剔除掩蓋「主鍵空而其他欄有值」之壞列,該列於比對階段拋錯屬正常).`w-data-csv` `parseCsv` 實測(2026-11-14):空行→`{}`、只有逗號之行→`{ time: '', value: '' }`、只有空白之行→`{ time: '   ' }`(缺欄)、只有空白與逗號之行→`{ time: '  ', value: ' ' }`;結尾單一換行不產生空列,多個換行產生多個 `{}`.
- 站點全集(盤點指令:`git grep -n "parseCsv\|isBlankRow" -- src`):`src/WDataSourceFromCsv.mjs` 之 `parseText`(唯一解析站點;`isBlankRow`).
- 測試:`test/sfcsv_rows.test.mjs` 之 `describe('blank rows are dropped')`(4 案:含空行/只有逗號/只有空白之 CSV 與無空列者偵測結果相同且無錯誤並驗轉換函數不見空列、部分欄位非空之列保留、只有主鍵空而他欄有值之列不剔除且該檔由 R-SYNC-COMMIT-01 之驗證拒收、全為空列之檔視為無資料).指令:`npm test`.變異(`src` 副本於 `./tmp/`,2026-11-14,皆擊殺):移除剔除、任一空欄即剔除、空白不 trim.

## R-SYNC-COMMIT-01 記憶體只存可比對之資料;比對(與轉換)全部成功後才提交狀態,比對失敗時狀態維持舊值,修正後之變更不遺失

- 來源:wsemi 1.9.60 起 `ltdtDiffByKey` 對壞資料拋錯;原 `WDataSourceFromCsv.readSave` 於比對前先 `memory.set` 新資料,比對拋錯時錯誤僅被 `.catch` 以 `console.log` 呈現而記憶體已是新資料 ⇒ 該次變更永遠不會送出(且下一次比對之舊側即為壞資料,再拋錯,再遺失一次).主控裁定(2026-11-14,syncer430b):不採「舊側壞時以新資料重建基準」(壞資料已先以 `insert` 送到下游而污染下游),改為從源頭維持「記憶體只存可比對之資料」.
- 規則(不變量):凡「以前次狀態為基準比對本次輸入,並於比對後提交本次輸入為新基準」者,①**進入基準之資料先驗證**:不經比對即進入基準之路徑(首次載入、舊側無資料之存檔)須先以與 `ltdtDiffByKey` 相同之規則驗證新資料,不符則不寫入基準、不 `emit`(壞資料不進記憶體、不送到下游),錯誤照現行管道;其後基準必為可比對,故比對拋錯時錯誤必在新側;②**先比對、(含送出前之轉換)全部成功後才提交新基準**,任一步拋錯時基準維持舊值(提交與送出事件之間不得再有可拋錯之步驟);③比對失敗不得靜默(經 `reportErr`,見 R-CSV-ERROR-01);④基準無該檔(首次載入失敗)為正常狀態:其後之存檔視同首次載入(驗證通過即 `insert` 送出全部),刪除該檔不報錯(無資料可送 `del`).
- 規則(2026-12-24 ds1533 增):⑤**逐檔處理者逐檔提交**:`by-1to1` 之快取於處理成功後,成功之新增與修改寫新 hash、成功之刪除移除;失敗者留有未完成之標記,使下一輪只重做失敗者(標記與寫入時點見 R-CACHE-UNDONE-01).無任何差異(只有順序不同)者照寫.順序依來源清單,刪除失敗者接在最後.`by-nto1` 為整批處理,成敗也以整批計.⑥**結果與事件只列已成功者**:`add`、`modify`、`remove` 與 `b` 依實際成功者而定.⑦**有檔案尚未載入時 `select()` 拒絕**:`WDataSourceFromCsv` 以 `fails` 記下最近一次載入失敗之檔;存在而記憶體內無可用資料者,`select()` 以 `failed to select: some csv files are not loaded` 拒絕(核對磁碟之規則見 R-CSV-SELECT-01),否則下游會把該檔之各列當成已刪除;載入成功或檔案刪除即移除,且先於送出事件.已載入過而後來內容改壞者,`select()` 照回上一份有效內容;已載入過而後來讀不到(占用、無權)者拒絕,因無從得知現況.
- 實作:首次載入共用 `load(fn, ltdtNew)`(驗證 `ltdtDiffByKey([], ltdtNew, key)`→轉換(結果須為陣列)→`memory.set`→`emit insert`),`readInsert` 與 `readSave` 之舊側無資料(含記憶體無此檔)皆呼叫之.驗證之寫法擇簡:直接以空陣列為舊側呼叫 `ltdtDiffByKey` 取其檢測(結果不用),不另抽驗證函數、不自寫與其重複之判準(判準隨 wsemi 一致);只有 `load` 一處呼叫,故不包成具名輔助.
- 站點全集與判準(盤點指令:`git grep -n "ltdtDiffByKey(" -- src`):

| 站點 | 持有之跨輪狀態 | 判準 |
|---|---|---|
| `src/WDataSourceFromCsv.mjs` `readSave`(有舊資料) | 記憶體 `memory`(各檔之 `ltdt`、`ltdtFmt`) | 已套:比對 → 轉換整體與 add/diff/del → `memory.set` → `emit`;比對或轉換拋錯時記憶體維持舊值並拋錯(舊值必可比對,見不變量) |
| `src/WDataSourceFromCsv.mjs` `readSave`(舊側無資料或記憶體無此檔) | 同上 | 已套:呼叫 `load`,先驗證新資料,不符則不寫入、不 `emit`、拋錯;已載入之檔原無資料列而仍無者直接返回,不 `emit`(R-CSV-READD-01) |
| `src/WDataSourceFromCsv.mjs` `readInsert` | 同上 | 已套:呼叫 `load`(同上);`parseText`、驗證、轉換皆在 `memory.set` 之前,拋錯時記憶體不變(無此檔) |
| `src/WDataSourceFromCsv.mjs` `remove` | 同上 | 已套:記憶體無此檔(未進記憶體,下游從未收到其資料)則直接返回,不報錯、不送 `del` |
| `src/syncByOrm.mjs` | 無(基準為目標端之 `tar.select()`,每輪重取) | 不適用且無遺失風險:`ltdtDiffByKey` 於 `tar.insert/save/del` 之前,拋錯時目標零寫入;下一輪重新取兩端比對.實測:`test/sync-diff-throw.test.mjs` by-orm 2 案 |
| `src/syncBy1To1.mjs` | `hash.json` 快取檔 | 已套:經 `diffHashs`;呼叫回呼前寫處理中快取,各檔回呼 resolve 後才記入 `idsDone`(不呼叫 `funRemove` 而視為完成者見 R-SYNC-CASE-01),全部處理後 `save(idsDone)`;比對拋錯進 `catch`,快取維持舊值,不呼叫 `funProc`/`funRemove`.處理後之快取寫入失敗者事件照發、記錄錯誤,已處理之檔下一輪再做一次(回呼須可重複執行) |
| `src/syncByNTo1.mjs` | 同上 | 已套:同上,`funProc` 失敗即不寫處理後之快取(留為處理中)且三清單為空 |
| `src/WDataSourceFromCsv.mjs` `check`(`select`) | `fails` | 已套:規則⑦;於 `fail` 登記,於 `save`(載入成功)、`remove`、檔案已不存在或與記憶體為同一份時移除 |

- 測試(規則⑤⑥⑦,2026-12-24):`test/sync-partial.test.mjs`(部分失敗之結果、快取內容、下一輪之呼叫清單;失敗一次後第 2 輪完成、第 3 輪無呼叫;全部失敗;回呼不是函數;只有順序不同;快取寫入失敗;`by-nto1` 整批失敗);`test/sfcsv_data.test.mjs` 之 `describe('select() while a file is not loaded')`.
- 測試:`test/sfcsv_rows.test.mjs`——`describe('memory is updated only after the comparison succeeds')`(3 案:重複主鍵、主鍵空各一——壞檔後舊資料不變、修正後新增與修改皆送出;轉換拋錯後舊資料不變、下次變更補送);`describe('only comparable data enters the memory')`(5 案:首次載入含重複主鍵、含空主鍵各一——不 `insert`、記憶體維持空、修正後以 `insert` 送出全部、其後一般比對;空檔首次載入後寫入重複主鍵(舊側無資料分支)——不 `insert`、修正後送出;首次載入轉換拋錯後下次變更視同首次載入;未進記憶體之檔被刪除不報錯);`test/sync-diff-throw.test.mjs`(三站點之回歸防線,修前修後皆綠).同步點為被測物自身之 `change` 事件與作業失敗時之 `console.log('readSave catch')`/`('readInsert catch')` 攔截(`console.log` 為現行之錯誤呈現方式,攔截僅供測試同步;`until(nChange, nErr)` 於錯誤數或事件數超過預期時立即拒絕,故修前紅不必等防懸置上限).指令:`npm test`.
- 變異(`src` 副本於 `./tmp/`,2026-11-14,皆擊殺).第一輪(syncer430,12 項):CSV 之「比對前先 set」「轉換前先 set」「無重建」「一律重建」「舊側壞即重建(不看新側)」「重建不 emit」及空列 3 項;`syncBy1To1`/`syncByNTo1` 之「比對前先寫快取」;`syncByOrm` 之「吞掉比對拋錯回 null」.第二輪(syncer430b,12 項;重建基準之 4 項隨設計移除):`load` 之「無驗證」「先 set 再驗證」「空資料也拒收」,`readInsert` 單點略過驗證、`readSave` 舊側無資料單點略過驗證,「記憶體無此檔時 readSave 仍拋 does not exist」,「remove 不檢查記憶體有無此檔」,及「比對前先 set」「轉換前先 set」與空列 3 項重跑.

## R-BUF-HIST-01 `by-buffer` 之下載歷史名稱每輪唯一,且字典序等於輪序

- 規則:`syncByBuffer` 每輪之歷史資料夾(`fdFromStorageTempHists/<名>`)與完成狀態檔(`fdFromStorageTempHistStates/<名>`)共用一個名稱,名稱須①每輪唯一(不因同一秒或同一毫秒內多輪而撞名、共用資料夾);②依字典序排序恆等於產生順序(`numKeep` 淘汰最舊者、同名檔取最新版皆依 `sortBy(name)`);③不沿用任何現存之歷史資料夾名或完成狀態檔名.實作:`src/syncByBuffer.mjs` 之 `genHistName`——20 碼數字,17 碼毫秒時間戳(wsemi `nowms2strp`)+3 碼序號;序號取「同一毫秒內已用最大序號(取自歷史資料夾與完成狀態檔兩處之名稱)加 1」,不回收已刪除者;同一毫秒內用盡 1000 個序號時該輪拋錯 `too many rounds within the same millisecond`,不沿用名稱.對外行為變化記於 README〈Breaking changes〉.
- 配對清理(2026-10-31 改為名稱集合比對):每輪完成後,以名稱集合逐一對應歷史資料夾與完成狀態檔——無完成狀態檔之資料夾(下載未完成)與無資料夾之完成狀態檔皆刪除,不依兩者數量差判斷(舊制以 `n < nn`、`n > nn` 判斷,數量相同而集合不同時不清理,未完成資料夾之檔案進入儲存區;數量不同時只清一側,且 `numKeep` 以清理前之資料夾數計,完整之輪被提早淘汰);其後 `numKeep` 只計完整之輪(`n` 取清理後).對外行為變化記於 README〈Breaking changes〉.
- 紀錄(2026-12-24 ds1533):`proc-numKeep-fromStorageTempHists` 之完成紀錄,`numBefore` 為清理後之完整輪數,`numEvicted` 為淘汰輪數,`numAfter` 為保留輪數(`numBefore - numEvicted`).改前 `numAfter` 誤為淘汰輪數.測試:`test/sync-path-opt.test.mjs`(`should log the numbers of rounds before, evicted and after`).
- 檔名對照(2026-12-24 ds1533):保留各輪之檔案以 `Map`(`kpFile`)依檔名合併,不用一般物件,否則名為 `__proto__` 之檔遺漏.測試同檔(`should sync files whose names are Object.prototype keys`).
- 已知限制:系統時鐘倒退(新毫秒時間戳小於現存名稱)時不補償,新名稱會排在較舊位置.
- 序號取值(2026-12-22 ds1055 DS15):名稱之序號部分(第 18 碼起)先以 `iseint(tail, { use: 'count' })` 判定為計數(0 至 4294967295 之整數)才轉數值參與「最大序號加 1」,非序號之尾碼(`abc`、`0x5`、`1.5`、`x12`、`-12`、科學記號超過上限之 `5e9` 等)不參與,不使序號變成 `NaN` 或超過 1000 而誤拋 `too many rounds`;測試見 `test/sync-cache-file.test.mjs`(`should ignore a name whose tail is not a sequence number`,6 種尾碼).
- 站點全集(盤點指令:`git grep -n "now2strp\|nowms2strp\|genHistName" -- src`):`src/syncByBuffer.mjs` 之 `fdn`(唯一站點;`WDataSyncer.mjs` 之 `by-buffer` 只轉呼叫).
- 測試:`test/sync-buffer-hist.test.mjs`(同一毫秒多輪各有獨立資料夾與狀態檔、命名格式與序號遞增、`numKeep` 保留最新而非最舊、換毫秒序號歸零且跨秒名稱序等於輪序、第 10 輪起序號補零不亂序、同一毫秒超過 1000 輪拋錯、失敗輪之半成品不混入後續輪、不沿用殘存狀態檔名、升版前 14 碼舊名稱先被淘汰、真實時鐘連跑 5 輪).以 `node:test` 之 `mock.timers`(只 mock `Date`)凍結時鐘以決定性製造同一毫秒.變異(`src` 副本,2026-10-31):M1 退回秒級命名、M2 只有毫秒無序號、M3 序號取首個空位、M4 序號忽略完成狀態檔、M5 序號不補零、M6 無溢位防護、M7 序號不比對毫秒前綴、M8 序號取最後者而非最大者——皆被擊殺.指令:`npm test`.
- 測試(配對清理):`test/sync-buffer-hist.test.mjs` 之 `describe('pairing cleanup by name set')`(7 案:數量相等而集合不同、保留完整舊輪只清不完整者、資料夾多於狀態檔、狀態檔多於資料夾、不完整夾不得使完整輪被提早淘汰、混入不完整者時 `numKeep` 保留最新完整輪、完整配對不受影響;每案另斷言 `srLog.error` 無紀錄,即沿用含已刪者之舊清單不會走到不存在之資料夾).seed 以 14 碼舊名稱預先建立資料夾與狀態檔,排序上早於新名稱.變異與結果見該輪報告(2026-10-31,變異副本與工具為暫存、用畢即清;新測試全擊殺,動工前測試對還原整檔、`numKeep` 取清理前、清理後不更新清單、數量差閘門四項存活):還原整檔、不刪未完成資料夾、不刪孤立狀態檔、`numKeep` 取清理前資料夾數、清理後不更新清單、數量差閘門、資料夾比對錯用自身集合.

## R-BUF-HIST-02 保留輪數內之歷史夾不是資料夾或無法讀取者中止該輪,儲存區不動

- 來源:2026-12-25.原略過該輪而只記錄,只存在於該輪之檔即自儲存區被移除.
- 規則:
  1. 合併保留各輪之檔案時,各歷史夾以 `fsGetFiles(路徑, 'failed to read history folder')` 列舉;不是資料夾(已換成連結、懸空連結等)或無法讀取者以該固定訊息拋錯(不含路徑,系統錯誤碼設於 `code`),先於清空暫存區與同步儲存區,故儲存區不變.
  2. 歷史區內之項目不是資料夾而有同名完成狀態檔者,視為該輪仍在(列入配對與 `numKeep`),不當成「無資料夾之完成狀態檔」而刪除其狀態檔:否則該輪靜默消失,結果同上.
  3. 逾保留輪數者照配對清理之規則刪除(刪除失敗只記錄),不使該輪失敗;故長期無法恢復者於保留輪數用盡後自行解除.其完成狀態檔於該輪即已刪除,故名稱符合歷史名稱之格式(`reHist`,20 碼數字)而不是資料夾者一律列入,使其後每輪再試刪除,與資料夾者相同.
  4. 歷史區內其他名稱之檔案不屬本套件,不刪除也不記錄.
- 站點:`src/syncByBuffer.mjs`(盤點指令:`git grep --untracked -nE "fsGetFiles\(|kpState" -- src`).
- 測試:`test/sync-fs-result.test.mjs`(`describe('by-buffer: a kept history folder that is not a folder or cannot be read')`:連結、目標不存在之連結、無法讀取;恢復後照常;逾保留輪數者只記錄,每輪再試而換回資料夾後即刪除;無關之檔案不動;`WDataSyncer` 恰一則 `error`).指令:`npm test`.

## R-FSRESULT-01 wsemi 檔案函數之結果物件須檢查

- 規則:wsemi 之檔案函數失敗時回傳 `{ error }` 而不拋錯,呼叫點依該步之性質二擇一,不丟棄結果,不自寫 `if (r.error) throw`:
  - ①**失敗即中止**(其後步驟以該操作成功為前提):`chkFsResult(r, 固定訊息)`(wsemi 1.9.86 起;`package.json` 下限 `^1.9.87`).訊息為固定文字 `failed to <動作> <對象>`,不帶路徑與原錯誤訊息;系統錯誤碼在拋出之 `error.code`.
  - ②**清理性刪除**(該項目本輪不論刪除成敗皆不採用,之後各輪重做):`chkFsResult` 後 catch 並記 `srLog.error`(固定訊息、`name`、有系統錯誤碼時 `code`),不中止本輪.
  - 以 catch 記錄錯誤事件之處(`syncByBuffer` 之 `delHist`、`syncBy1To1`、`syncByNTo1`、`WDataSyncer`)以 `getErrFields` 取 `msg` 與字串 `code`(R-SRLOG-01 規則 3);非字串之 `code` 不記.
- 盤點指令:`git grep --untracked -nE "fs(ReadText|ReadJson|WriteText|WriteTextAtomic|CleanFolder|CopyFile|DeleteFile|DeleteFolder|CreateFolder)\(" -- src`(只命中直接呼叫;以函數值傳給 `delHist` 者另以 `git grep --untracked -n "delHist(fs" -- src` 取得);判準:各呼叫包於 `chkFsResult` 或經 `delHist` 為已套,其餘裸呼叫為未套(`syncByBuffer.mjs` 之 `readStorageHash` 為先取 `error` 判別 `ENOENT` 與解析失敗再 `chkFsResult`,屬已套).2026-12-24 實跑:直接呼叫 8 處(`WDataSourceFromCsv.mjs` 1〔`fsReadText`〕、`_syncKit.mjs` 3〔`fsCreateFolder`、`fsReadJson`、`fsWriteTextAtomic`〕、`syncByBuffer.mjs` 4〔`fsReadJson`、`fsWriteText`、`fsCleanFolder`、`fsCopyFile`〕),經 `delHist` 4 處,與下表相符.
- 站點之共用實作在 `src/_syncKit.mjs`(套件內部,不對外):`ensureFolder`(`chkFsResult(fsCreateFolder(fd, { followLink: true }), msg)`)、`readJsonFile`(`chkFsResult(fsReadJson(fp), msg)`)、`writeJsonFile`(`chkFsResult(fsWriteTextAtomic(fp, JSON.stringify(obj)), msg)`)——單一擁有者,各 `sync*.mjs` 不自寫.
- 原子寫入(2026-12-22 ds1055):快取檔與儲存區 hash 檔一律 `writeJsonFile`(同夾暫存檔再改名,中途中止時原檔完整);檔名與內容(`JSON.stringify` 不縮排)不變,改前版產生之資料夾可直接續跑(R-CACHE-COMPAT-01).

| 站點(檔:函數) | 呼叫 | 判準 | 固定訊息 |
|---|---|---|---|
| `syncBy1To1.mjs`(`readHashCache`/`writeJsonFile`) | `fsGetEntryKind`、`fsReadJson`、`fsWriteTextAtomic`(經 `_syncKit.mjs`) | 已套①(取狀態失敗、讀取失敗與 JSON 解析失敗同一固定訊息,見 R-CACHE-READ-01) | `failed to read hash cache`、`failed to write hash cache` |
| `syncByNTo1.mjs`(`readHashCache`/`writeJsonFile`) | 同上 | 已套① | 同上 |
| `syncByBuffer.mjs` `writeJsonFile`(同步前建立與同步後寫入 2 處) | `fsWriteTextAtomic`(儲存區 hash) | 已套① | `failed to write storage hash` |
| `syncByBuffer.mjs` 儲存區 hash 是否已存在 | `fsGetEntryKind` | 已套①(`none` 才於同步前建立,見 R-READFAIL-01) | `failed to read storage hash` |
| `syncByBuffer.mjs` `readStorageHash` | `fsReadJson` | 已套①(錯誤碼 `ENOENT` 與內容無法解析〔`SyntaxError`〕回 `null`,見 R-STORAGEHASH-01) | `failed to read storage hash` |
| `WDataSourceFromCsv.mjs` `take` | `fsReadText`、取檔案狀態(拋錯型,以 `chkFsResult({ error: err }, …)` 轉拋) | 已套①(訊息不含路徑,錯誤碼設於 `code`,由 `reportErr` 呈現,見 R-CSV-ERROR-01;重試見 R-CSV-RETRY-01) | `failed to read csv file` |
| `WDataSourceFromCsv.mjs` `check` | `fsGetEntryKind`、`listStates`、`listFiles`(後二者為拋錯型,同上轉拋) | 已套①(`select()` 拒絕,見 R-CSV-SELECT-01) | `failed to select: some csv files are not loaded` |
| `syncByBuffer.mjs` `fsGetFiles`(儲存區;各歷史夾) | `fsTreeFolder`(拋錯型,同上轉拋) | 已套① | `failed to list fdFromStorage`;`failed to read history folder`(R-BUF-HIST-02) |
| `syncByBuffer.mjs` `hasItem`(來源為空時查儲存區有無項目) | `fs.readdirSync`(拋錯型,同上轉拋;跟進連結,儲存區可為連結) | 已套① | `failed to list fdFromStorage` |
| `syncByBuffer.mjs` 完成狀態檔 | `fsWriteText` | 已套①(無狀態檔之資料夾視為未完成,續行會刪除本輪下載檔並以舊資料同步) | `failed to write completion state file` |
| `syncByBuffer.mjs` 暫存區清空 | `fsCleanFolder` | 已套①(殘留舊檔會進儲存區) | `failed to clean fdFromStorageTemp` |
| `syncByBuffer.mjs` 暫存區複製 | `fsCopyFile` | 已套① | `failed to copy file to fdFromStorageTemp` |
| `syncByBuffer.mjs` 配對清理與 `numKeep` 清理(共 4 處) | `fsDeleteFolder`、`fsDeleteFile` | 已套②(`delHist`;懸空連結自 wsemi 1.9.86 起回 error;指向資料夾之連結亦回 error,不跟進) | `failed to delete history folder`、`failed to delete completion state file` |
| `sync*.mjs` 各資料夾之建立(盤點 `git grep --untracked -n "ensureFolder(" -- src`:`syncBy1To1.mjs` 2 處、`syncByNTo1.mjs` 1 處、`syncByBuffer.mjs` 2 處〔各選項夾共用一個迴圈;本輪下載夾〕) | `ensureFolder`(`fsCreateFolder` 加 `followLink: true`) | 已套①(2026-12-22 ds1055,原為「刻意不套」):以 `followLink: true` 使指向資料夾之連結視為已存在(原不套之理由:hash 區為目錄連結時建立回 error 而讀寫可用,加檢查會拒收該配置——以 `followLink` 解決,配置不被拒收);路徑為檔案、懸空連結、上層無法建立或無權限者失敗.`by-1to1`/`by-nto1` 置於既有 `try` 內(失敗記 `event: 'proc'`、`bErr: true`,不呼叫任何使用端函數);`by-buffer` 拋錯(reject) | `failed to create fdFromStorageTempHash`、`failed to create fdSelfStorage`、`failed to create fdFromStorageTempHists`、`failed to create fdFromStorageTempHistStates`、`failed to create fdFromStorageTemp`、`failed to create fdFromStorage`、`failed to create fdFromStorageHash`、`failed to create download folder` |

- 回傳 Promise 之 `fsSyncFolder`、`fsGetFileBasicHash` 以 reject 呈現,不屬本規則.
- 路徑內外與重疊判定:重疊一律經 `chkFoldersSeparate`(R-FD-SEPARATE-01),不自寫分段或字串前綴比對.盤點:`git grep --untracked -nE "startsWith\(|path\.relative\(|isAbsolute\(" -- src` 命中 3 處,皆非路徑判定(`genHistName` 之名稱前綴比對;`parseHash` 之標記;`WDataSourceFromCsv` 以相對路徑為各檔之鍵).不同同步器間之重疊見 R-FD-OWNER-01.
- 測試:`test/sync-fs-result.test.mjs`(各站點之固定訊息與 `code`、無系統錯誤碼時不設 `code`、中止時儲存區與快取不變、之後各輪回復;清理刪除之記錄與重試、目錄連結與懸空連結;原子寫入之故障改於 hash 資料夾下之暫存檔寫入呼叫注入).故障以 `node:test` 之 `mock.method(fs, …)` 於指定路徑拋出(wsemi 經同一個 `fs` 物件呼叫).`test/sync-cache-file.test.mjs`(2026-12-22 ds1055:資料夾建立失敗各站〔1to1/nto1 檔占位與 `mkdirSync` EPERM/無 code、順序、buffer 5 個選項夾與本輪下載夾〕、指向資料夾之連結視為已存在、原子寫入〔不縮排之同位元組、無暫存殘留、中途失敗原檔完整、改名失敗〕、BOM、解析失敗之固定訊息與流程).指令:`npm test`.

## R-STORAGEHASH-01 `by-buffer` 之儲存區 hash 清單與儲存區實際內容一致,清單改變必回報

- 規則(`useStorageHash` 為 true):
  1. `hash.json` 列儲存區第 1 層各檔案之 `{ id, hash(md5) }`.
  2. 每輪同步後計算實際內容並與 `hash.json` 所載比對:`b` 為「同步回傳值」或「兩者不同」,`b` 為真即重寫.故同步改動儲存區後任一步失敗(寫入、列舉、雜湊、行程中斷)者,下一輪由差異回報(`WDataSyncer` 發 `change-all`).寫入失敗之該輪仍拋錯.
  3. `hash.json` 不存在者(`fsGetEntryKind` 為 `none`;取不到狀態者不算,該輪於同步前以 `failed to read storage hash` 失敗,否則以現況重建會使之前之輪尚未回報之異動不再回報)於**同步前**以儲存區現況建立,作為比對基準(首次寫入失敗亦比得出;僅啟用本選項或清單被移除時不因此回報);建立失敗即中止本輪而不同步.
  4. `hash.json` 內容無法解析(寫入中斷)視為不同而重寫;讀取失敗(`ENOENT` 除外)拋 `failed to read storage hash`;同步已回報有異動之輪不讀.
  5. 儲存區無法列舉(連結根、懸空連結、不存在、讀取失敗)拋 `failed to list fdFromStorage`,不輸出空清單;儲存區不支援連結根.
  6. `fdFromStorageHash` 不得與 `fdFromStorage` 或其他資料夾相同或互相包含(清單檔會列入自身),由 R-FD-SEPARATE-01 之檢查拒絕;`useStorageHash` 非 `true` 者不讀該選項.
- 站點全集(盤點指令:`git grep -nE "fpHash|fsGetFiles|readStorageHash|calcHashs" -- src`):`src/syncByBuffer.mjs` 之 `fsGetFiles`、`writeJsonFile`(`_syncKit.mjs`,原子寫入)、`readStorageHash`(`fsReadJson`:`ENOENT` 或 `SyntaxError` 回 `null`,其餘 `failed to read storage hash`)、`calcHashs`、同步前建立、同步後比對與寫入.
- 測試:`test/sync-buffer-hash.test.mjs`(連結根、懸空連結、列舉失敗;寫入失敗後下一輪回報且不重複、首次寫入失敗、同步前建立失敗、寫到一半、清單內容被改、自訂同步回傳 false、清單於同步中消失、讀取失敗;無故障各輪之回報;`WDataSyncer` 之 `change-all` 輪次)、`test/sync-buffer-levels.test.mjs` P1(只列第 1 層).指令:`npm test`.

## R-FSLEVEL-01 呼叫 wsemi 列舉函數須明給層數,不依賴預設

- 規則:`fsTreeFolder`、`fsTreeFolderWithHash`、`fsGetFilesInFolder`、`fsGetFilesWithHashInFolder`、`fsGetFoldersInFolder`(含各 `*Core`)之第 2 參數為 `opt` 物件;wsemi 1.9.80 起 `opt.levelLimit` 為有效正整數才限層,**未給即窮舉全部層級**(舊版預設 1 層),第 2 參數給了而非物件(如舊寫法之數字)拋 `invalid opt: must be an object`.本套件之呼叫點一律明給 `{ levelLimit: n }`,不省略第 2 參數;`package.json` 之 `wsemi` 下限為 `^1.9.80`.
- 語意:`syncByBuffer` 之列舉皆為第 1 層(歷史資料夾、完成狀態檔、各歷史資料夾內之檔案、儲存區之 hash 計算、歷史名稱序號),不進入子資料夾.
- 盤點指令:`git grep -nE "\b(fsTreeFolder|fsTreeFolderWithHash|fsGetFilesInFolder|fsGetFilesWithHashInFolder|fsGetFoldersInFolder)(Core)?\s*\(" -- . ':!dist' ':!docs'`;站點全集(2026-12-25 實跑,未追蹤檔加 `--untracked`):`src/syncByBuffer.mjs` 4 處(`fsGetFiles` 供 P1 與 P5,P2~P4 各 1,見下表)、`test/*.test.mjs` 31 處(測試內以 `fsTreeFolder` 讀取輔助;皆為第 1 層).判準:皆含 `{ levelLimit: 1 }` 為已套,省略或數字為未套.

| 站點 | 位置 | 層數 | 以何者驗證層數 |
|---|---|---|---|
| P1 | `fsGetFiles`(儲存區 hash 計算,`useStorageHash`) | 第 1 層 | `hash.json` 只含儲存區第 1 層之檔案 |
| P2 | `genHistName` 之序號 | 第 1 層 | 子層內含同時間戳前綴之名稱不影響序號(新名稱序號為 000) |
| P3 | `vfds`(歷史資料夾清單) | 第 1 層,只取資料夾 | 歷史資料夾內之子資料夾與其檔案不被當成不完整歷史而刪除 |
| P4 | `vfpsState`(完成狀態檔清單) | 第 1 層,只取檔案 | 完成狀態區子資料夾內之檔案不被當成孤立狀態檔而刪除 |
| P5 | `fsGetFiles`(`vfpsHash`,各歷史資料夾內之檔案) | 第 1 層,只取檔案 | 子層之檔案不併入暫存區與儲存區 |

- 測試:`test/sync-buffer-levels.test.mjs`(P1~P5 各 1 案;合成資料之各層檔名互異,序號用 005 與 003 使窮舉時為 006、第 1 層時為 000).變異(鏡像根,2026-11-26,見經驗 R-FSLEVEL-01 一節):5 站點各改為省略第 2 參數、舊寫法數字、`{ levelLimit: 2 }` 共 15 項皆擊殺,對照(不變異)全綠.

## R-EVEMIT-01 對外事件經 wsemi `evEmit` 派發,監聽者出錯不使其後事件遺失(通知型之同一事件其餘監聽者亦照呼叫)

- 來源:事件派發之監聽者隔離(跨套件修正);wsemi 1.9.110 起 `evEmit` 對 eventemitter3 逐一呼叫監聽器(`package.json` 下限 `^1.9.110`;行為表與契約見 wsemi `evEmit` 之 JSDoc).
- 規則:
  1. 本套件回傳之事件物件(`evem()`)一律以 `wsemi/src/evEmit.mjs` 派發,不直接 `ev.emit(`.原因:派發在狀態已提交之後(目標端已寫入、記憶體已更新),且位於 timer/佇列之回呼內,直接派發時一個監聽器拋錯即使其後之監聽器與事件永久遺失,或成 unhandledRejection.
  2. 不帶回覆通道者為通知型:不給 `funSettle`;給 `funError` 以保留該站點既有之錯誤呈現.
  3. 帶 `pm` 者為回覆型:給 `funSettle`(reject 該 pm);派發前查 `listenerCount`,為 0 即不建 pm、不等待.
  4. `error` 事件之派發不給 `funError`(其監聽器出錯時再走同一通報即遞迴).
  5. `funError` 用到之「所屬那一輪」資訊須於派發時捕捉,不讀當下之輪(監聽器之 reject 可能晚於該輪結束).
  6. **同步函數已記錄之錯誤一律發 `error` 事件**(2026-12-24 ds1533):`syncByOrm`、`syncBy1To1`、`syncByNTo1` 於回傳物件附內部欄位 `errs`(原錯誤之陣列,無錯誤時不附);`WDataSyncer` 取出並刪除該欄位後,先逐一通報(trace `fail`、`error` 事件帶原值,不重複寫 `srLog.error`),再發資料事件,故 `errs` 不出現在任何事件資料.每筆錯誤恰一則 `srLog.error` 與一則 `error` 事件,該輪 `done` 之 `ok` 為 `false`.例外:`funPreEnd` 之失敗與下載歷史之刪除失敗只記錄,不使該輪失敗(R-USERFUN-01、R-FSRESULT-01②).
  7. `error` 事件交原錯誤(不遮罩,屬程式化通道);寫入 `srLog` 或 console 者遮憑證(R-SRLOG-01、R-CSV-ERROR-01).
- 盤點指令:`git grep --untracked -nE "\.emit\(|evEmit\(" -- src`;判準:`.emit(` 直接派發 0 處,`evEmit(` 站點皆列於下表(2026-12-24 實跑:`WDataSyncer.mjs` 5 處、`WDataSourceFromCsv.mjs` 2 處).
- 站點全集:

| 站點(檔:函數) | 事件 | 型 | 出錯之呈現 |
|---|---|---|---|
| `src/WDataSyncer.mjs` `emitWait` 之不等待分支 | `insert`、`save`、`del`、`add`、`modify`、`remove`、`change`、`change-all` | 通知型 | `reportError`:`srLog.error`、該輪 `ok=false`、trace `fail`、`error` 事件帶原始拋出值 |
| `src/WDataSyncer.mjs` `emitWait` 之等待分支 | 同上(第 2 參數 `pm`) | 回覆型(`funSettle` reject pm;無監聽器不等) | 同上 |
| `src/WDataSyncer.mjs` `reportError` | `error` | 通知型,不給 `funError` | wsemi 診斷出口(`[wsemi w-data-syncer] listener threw`) |
| `src/WDataSyncer.mjs` `emitWarn`(觸發被略過,R-SYNC-LOCK-01) | `warn` | 通知型 | `srLog.error` 與 `error` 事件;屬略過之通知而非執行中那一輪,故不改該輪之 `ok`,不發 trace `fail` |
| `src/WDataSyncer.mjs` `emitWarn` 之 `funError` 內 | `error` | 通知型,不給 `funError` | 同 `reportError` |
| `src/WDataSourceFromCsv.mjs` `emitChange`(呼叫者:`load`〔`readInsert`、`readSave`〕、`readSave` 之 insert/save/del、`remove`) | `change` | 通知型 | `reportErr`(R-CSV-ERROR-01) |
| `src/WDataSourceFromCsv.mjs` `reportErr` | `error`(`(原錯誤, { op, fn })`) | 通知型,不給 `funError` | wsemi 診斷出口 |

- 不屬本規則:`WDataSourceFromCsv` 之 `watcher.on('change', …)` 為本套件監聽 wsemi 之事件,非派發站點.
- 邊界(行為如此,不另處置):
  - 回覆型之監聽器已先回覆者(`pm` 已 resolve,含以未落定之 Promise 回覆)以其回覆為準,`funSettle` 之 reject 對其無作用,該輪等該回覆落定.
  - 監聽器回傳 `pm`(或其他共用之 Promise)者,該 Promise 被 reject 即視同其出錯(`evEmit` 之契約),同一拋出值可能通報兩次.
  - 使用端覆寫回傳物件之 `emit` 者,`evEmit` 改為整次一個 try(其 JSDoc 明文):首個同步拋錯即中止該事件之其餘監聽器,回傳之 Promise 不觀察;其後事件仍照發.
  - 通報管道自身出錯:`srLog` 之函數拋錯或回傳被 reject 之 Promise 一律忽略,其後之 trace `fail` 與 `error` 事件照發(R-SRLOG-01 規則 2;2026-12-24 ds1533).改前列為不另防護,而 `srLog.info` 於該輪收尾時拋錯會使鎖不解除,其後各輪全部略過.
- 測試:`test/syncer_listener.test.mjs`(通知型、回覆型、已回覆後他者拋錯、回傳 `pm`、無監聽器、`once` 移除後、async reject、晚到之 reject、未給 `onTrace`、`clear` 後、`srLog.error` 拋錯、`error` 監聽器出錯)、`test/syncer_state.test.mjs`(規則 6:四種模式各失敗點之 `error` 事件與 `srLog.error` 同則數且為原錯誤物件、先於資料事件、`change-all` 無 `errs`;`warn` 監聽器出錯)、`test/sfcsv_listener.test.mjs`(各派發站點之首個監聽器拋錯、通報管道拋錯、async reject).指令:`npm test`.
- 測試之同步:`by-orm` 記憶體來源與目標只走微任務,正常之輪必於下一次計時觸發前結束,故「下一次 `tick` 之 `locked` 為 true」即該輪懸置,不必等防懸置上限.

## R-USERFUN-01 使用端回呼(`funProc`/`funRemove`/`funPreEnd`)一律經內部 `callUserFun` 呼叫,各種回傳形態處置一致

- 來源:2026-12-22 ds1055 修正輪 P3(原各站點自寫 `await fun(...).catch(...)`,回呼為同步函數而回傳非 Promise 時,`.catch` 不存在而拋 `TypeError`,錯誤處置因回呼寫法而異).
- 規則:
  1. 使用端回呼(`by-1to1` 之 `funProc`〔add、modify〕、`funRemove`、`funPreEnd`,`by-nto1` 之 `funProc`)只經 `src/_syncKit.mjs` 之 `callUserFun(name, fun, ...args)` 呼叫,各站點不自寫 `await fun(...).catch(...)`.`callUserFun` 回傳恆為原生 Promise:同步回傳值、Promise、thenable、同步拋錯、非同步拒絕五種形態皆落入 `.catch`,各站點之處置(記 `srLogError`、`bError`、是否中止)因而一致.
  2. 回呼不是函數者,`callUserFun` 於呼叫當下同步拋 `TypeError(`${name} is not a function`)`(與直接呼叫之訊息同),由站點既有之 `try`/`catch` 記錄為 `event: 'proc'`;不經 `.catch`.此行為為改前現況,測試以釘住案保留.
  3. 不新增對外函數(`_syncKit.mjs` 不對外匯出,JSDoc 皆標 `@private`).
  4. 各站點之處置(事件名、`bError`、是否續行)維持改前:`funProc`(add)`proc-add-call-funProc`、(modify)`proc-modify-call-funProc`、`funRemove` `proc-remove-call-funRemove`,皆 `srLogError` 並放入 `errs`(該輪 `bErr: true`),續處理其餘檔案,快取只提交成功者,失敗者留為未完成(R-CACHE-UNDONE-01);`funPreEnd` `proc-call-funPreEnd`,只記 `srLogError`,不影響 `bErr`;`by-nto1` 之 `funProc` `proc-modify-call-funProc` 放入 `errs`,各異動檔留為未完成.
  5. 回呼須可重複執行,且須自帶時限:行程於處理中結束,或處理後之快取寫入失敗者,已完成之檔案下一輪會再做一次;新增失敗而來源隨後移除者會呼叫 `funRemove`,其檔案可能不存在;未結束前其後各次觸發都略過(R-SYNC-LOCK-01).寫入 JSDoc 與 README.
- 站點全集(盤點指令:`git grep --untracked -nE "callUserFun\(" -- src`,2026-12-24 命中 7 處:`_syncKit.mjs` 2 處〔定義;`getSrLog` 內隔離日誌函數,R-SRLOG-01〕,其餘 5 個站點如下;`git grep --untracked -nE "^\s*[^ */].*\b(funProc|funRemove|funPreEnd)\(" -- src` 為 0,無直接呼叫):

| 站點 | 回呼 | 呼叫 | 處置(失敗時) |
|---|---|---|---|
| `src/syncBy1To1.mjs` | `funPreEnd` | `await callUserFun('funPreEnd', funPreEnd)`(由 `callFunPreEnd` 呼叫,於「hash 無變動」提早結束與收尾兩處) | `proc-call-funPreEnd` 只記錄 |
| `src/syncBy1To1.mjs` | `funProc`(add) | `callUserFun('funProc', funProc, {…}, 'add')` | `proc-add-call-funProc`,`errs` |
| `src/syncBy1To1.mjs` | `funProc`(modify) | 同上,`'modify'` | `proc-modify-call-funProc`,`errs` |
| `src/syncBy1To1.mjs` | `funRemove` | `callUserFun('funRemove', funRemove, {…}, 'remove')` | `proc-remove-call-funRemove`,`errs` |
| `src/syncByNTo1.mjs` | `funProc` | `callUserFun('funProc', funProc, r)` | `proc-modify-call-funProc`,`errs` |

- 其他以 `await` 呼叫之使用端函數(不屬 `callUserFun`,`await` 已吸收同步回傳值、thenable、同步拋錯與非同步拒絕,錯誤由所在函數之 `try`/`catch` 或呼叫端處置;以釘住現況之案保留):`syncBy1To1.mjs`、`syncByNTo1.mjs` 之 `funGetVfpsSrc`;`syncByBuffer.mjs` 之 `funProcGetFilesBefore`、`funGetFiles`、`funProcGetFilesAfter`、`funSyncStorage`;`syncByOrm.mjs` 之 `src.select`、`tar.select`(寫入前、寫入後各一)、`tar.insert`、`tar.save`、`tar.del`(後三者之失敗見 R-ORM-CONFIRM-01);`WDataSourceFromCsv.mjs` 之 `converter`(`await converter(ltdt)`).
- 測試:`test/sync-userfun.test.mjs`(90 案:5 個站點各以同步回傳值、Promise、thenable、同步拋錯、非同步拒絕〔另含回傳 `undefined`、拋非 Error 值〕之處置與改前一致;回呼非函數保留現有處置;`await` 站點六種寫法皆被吸收之釘住案);`test/sync-proc-log.test.mjs`(回呼之引數 `({ fn, fpSrc, fpTar }, 'add'|'modify')`、`({ fn, fpSrc: '', fpTar }, 'remove')`、`funProc`〔add、modify〕、`funRemove`、`funPreEnd` 皆於其後之 `done` 紀錄前被 `await` 完成之先後案、modify 站點回呼非函數記 `funProc is not a function`).指令:`npm test`.
- 變異:2026-12-22 ds1055 以機械變異工具對本輪全部改動行逐一變異(`src` 7 檔,首輪 322 項,移除無效引數後該二行再跑 17 項,共 339 次,無抽樣;含 `callUserFun` 之 `new Promise` 包裝、非函數檢查、各站點之 `await`、事件名、回呼引數):首輪存活 89 項,其中 74 項補案後重跑轉為被殺(補在 `sync-proc-log`、`sync-opt-warn`、`sfcsv_heads`),13 項為等價(各附可重跑證據,例如受 `isfun(funPreEnd)` 保護之站點其名稱引數不可達),2 項為 `rd.int` 多傳之無效第 5 引數(wsemi 只收 4 引數,已自 `src` 移除,改動後之該兩行另跑 17 項變異全被殺);逐項處置見該輪報告之存活清單.

## R-OPT-READ-01 選項(`opt`)之讀取經 wsemi `getOptReader`:只讀自身屬性,無效值改用預設

- 來源:dspec〈輸入參數之檢測機制〉K3(「opt 可省略,給了就檢測;非預期之輸入視為未給,改用預設」)與 V19(`invalid <名稱>: must be <種類描述>`);2026-12-22 ds1055 修正輪 P1、P5、P6、DS2、DS5、DS18.
- 規則:
  1. 具有型別或範圍限制之純量選項以 `getOptReader(tag, opt)` 之讀取器讀取:寬鬆讀取 `rd(key, def, check, desc, defDesc)`(無效即用預設)、整數 `rd.int(key, def, spec, desc, defDesc)`、必要之選項 `rd.strict(key, def, check, desc)`(無效或未給即拋錯,訊息 `invalid opt.<key>: must be <desc>`).只讀 `opt` 之**自身屬性**,不讀原型鏈(`Object.prototype` 被污染或以繼承提供之值視為未給).
  2. `timeInterval`:`rd.int('timeInterval', 20000, { use: 'timer', min: 1 }, …)`;1 至 2147483647 之整數(含數字字串)有效,其餘(`Infinity`、`0`、負數、小數、`'0x10'`、超過 2147483647 者〔`setInterval` 會改為 1 ms〕)改用預設 20000.
  3. `numKeep`(`by-buffer`):決定歷史資料夾之刪除,屬 dspec〈輸入參數之檢測機制〉§11 之 K3 例外(主控 2026-12-22 裁定,ds1055 回報之衝突):`rd.strictInt('numKeep', 10, { use: 'count' }, …)` 後取 `Math.max(1, …)`;未給取 10;非負整數有效而 0 取 1;給了而無效(`Infinity`、`NaN`、負數、小數、`'0x10'`、空字串、物件、超過計數上限 4294967295 者)即以 `invalid opt.numKeep: must be a non-negative integer` 拒絕該輪,先於建立與刪除任何資料夾;opt 非一般物件者 `invalid opt: must be a readable object`.見 README 改版須知.
  4. `WDataSyncer` 之五個等待旗標(`waitEmitInsert`、`waitEmitSave`、`waitDel`、`waitEmitChange`、`waitEmitChangeAll`)與 `syncByOrm`、`WDataSourceFromCsv` 之 `key`(非空字串,預設 `'time'`)皆以 `rd` 讀取.
  5. `WDataSourceFromCsv` 之 `opt.heads` 見 R-CSV-HEADS-01.
  6. **寫入或刪除目標之路徑選項**以 `rd.strictPath(鍵, 預設, { nonBlank: true })` 讀取(2026-12-24 ds1533;依 dspec〈輸入參數之檢測機制〉§11):未給(`undefined`、`null`)取預設;給了而無效(非字串、空字串、純空白、含純空白之一段〔如 `./ /x`〕、含 NUL、讀取拋錯)即拒絕該輪,不改用預設夾(改前靜默改用預設夾並清除其內容).快取夾亦屬寫入目標.訊息如 `invalid opt.fdFromStorage: must be a non-empty string`、`… must be a non-blank string`、`… must not contain a blank path segment`,不回顯輸入值.拒絕純空白者,因 Windows 建得出純空白名稱之資料夾而檔案總管開不了也刪不掉.`fdFromStorageHash` 只在 `useStorageHash` 為 `true` 時讀.
  7. `fdSrcStorage`(`by-1to1`,只讀)以 `rd.read` 取值,非既存資料夾者以 `invalid opt.fdSrcStorage: must be an existing directory` 拒絕該輪;不用 `nonBlank`(只讀,不建立).
  8. `allowEmptySource` 決定是否刪除,以 `rd.strict('allowEmptySource', false, isbol, 'a boolean')` 讀取,給了而非布林即拒絕(R-SYNC-EMPTY-01);`useStorageHash` 只決定是否輸出清單,以 `rd` 寬鬆讀取.
  9. **全部檢測先於任何副作用**:`by-buffer` 之 `numKeep`、`allowEmptySource` 與全部路徑先讀完,再判定重疊(R-FD-SEPARATE-01),才建立資料夾;`by-1to1`、`by-nto1` 之讀取置於 `try` 內,拒絕時記 `event: 'proc'` 並回 `bErr: true`.
  10. `WDataSourceFromCsv` 之 `converter`、`onTrace` 以 `rd(…, isfun, …)` 讀取(2026-12-25),只讀自有屬性,不是函數者取預設(原樣回傳;無回調).其餘函數型選項與物件型選項(`src`、`tar`、`srLog`)仍以 `get(opt, …)` 讀取,其檢測不屬本規則(各站點自有檢查,或交由後續呼叫拋錯).
- 站點全集(盤點指令:`git grep --untracked -nE "\brd(\.[a-zA-Z]+)?\(" -- src`;2026-12-25 實跑命中 25 處:`WDataSyncer.mjs` 6、`WDataSourceFromCsv.mjs` 4、`syncByOrm.mjs` 1、`syncBy1To1.mjs` 4、`syncByNTo1.mjs` 2、`syncByBuffer.mjs` 8,與下表相符;`getOptReader(` 取得讀取器於 6 檔各一次):

| 選項 | 站點 | 讀取 | 無效值之處置 |
|---|---|---|---|
| `timeInterval` | `WDataSyncer.mjs` | `rd.int`(`use: 'timer'`,`min: 1`) | 預設 20000 |
| 五個等待旗標 | `WDataSyncer.mjs` | `rd(…, isbol)` | 預設 `false` |
| `key` | `syncByOrm.mjs` | `rd(…, isestr)` | 預設 `'time'` |
| `key` | `WDataSourceFromCsv.mjs` | `rd(…, isestr)` | 預設 `'time'` |
| `converter`、`onTrace` | `WDataSourceFromCsv.mjs` | `rd(…, isfun)` | 原樣回傳資料列;無回調 |
| `numKeep` | `syncByBuffer.mjs` | `rd.strictInt`(`use: 'count'`)後取 `Math.max(1, …)` | 未給取 10;給了而無效即拒絕該輪 |
| `heads` | `WDataSourceFromCsv.mjs` | `rd.strict` | 同步拋錯(R-CSV-HEADS-01) |
| `fdFromStorageTempHash`、`fdSelfStorage` | `syncBy1To1.mjs` | `rd.strictPath`(`nonBlank`) | 拒絕該輪 |
| `fdFromStorageTempHash` | `syncByNTo1.mjs` | `rd.strictPath`(`nonBlank`) | 拒絕該輪 |
| `fdFromStorageTempHists`、`fdFromStorageTempHistStates`、`fdFromStorageTemp`、`fdFromStorage`、`fdFromStorageHash` | `syncByBuffer.mjs` | `rd.strictPath`(`nonBlank`) | 拒絕該輪 |
| `fdSrcStorage` | `syncBy1To1.mjs` | `rd.read` 後查是否為既存資料夾 | 拒絕該輪 |
| `allowEmptySource` | `syncBy1To1.mjs`、`syncByNTo1.mjs`、`syncByBuffer.mjs` | `rd.strict(…, isbol)` | 拒絕該輪 |
| `useStorageHash` | `syncByBuffer.mjs` | `rd(…, isbol)` | 預設 `false` |

- `nonBlank` 之盤點指令:`git grep --untracked -nE "strictPath\(" -- src`;2026-12-24 命中 8 處,皆帶 `{ nonBlank: true }`.
- `opt` 須為一般物件:給了類別實例、`Object.create(設定)`、陣列者,以 `rd.strict` 系列讀取之站點拒絕(`invalid opt: must be a readable object`),只用寬鬆讀取之站點(`WDataSyncer` 之執行參數、`by-orm` 之 `key`)取預設.JSDoc 與 README 註明.
- 測試(規則 10):`test/sfcsv_heads.test.mjs`(`describe('converter and onTrace read only the own property of opt')`).
- 測試(規則 6~9,2026-12-24):`test/sync-path-opt.test.mjs`(各路徑鍵之無效值〔含純空白、全形空白、含純空白之一段〕、未建立任何夾、既有內容不變、預設值、`useStorageHash` 非 `true` 時不讀、`fdSrcStorage` 不存在)、`test/sync-empty-source.test.mjs`(`describe('opt.allowEmptySource')`).
- 測試:`test/sync-opt-read.test.mjs`(`timeInterval` 以假時鐘/計數驗預設值之採用,不實際等待;`numKeep` 之有效與無效值;五個旗標與 `key` 之原型鏈污染案,污染後以 `delete` 還原)、`test/sfcsv_heads.test.mjs` DS18(`key` 只讀自身屬性;未給或無效時以預設 `time` 檢查同檔內重複之鍵);`test/sync-opt-warn.test.mjs`(`opt.debug: true` 時無效值之警告文字逐字釘住,含 tag `w-data-syncer <函數名>`、`must be <描述>`、`using default <預設>`:`timeInterval`、五個旗標、`syncByOrm` 與 `WDataSourceFromCsv` 之 `key`、`numKeep`、`useStorageHash`).指令:`npm test`.

## R-CSV-HEADS-01 `WDataSourceFromCsv` 之 `opt.heads` 為必要之非空陣列,各項為非空字串

- 來源:2026-12-22 ds1055 修正輪 P5;dspec〈輸入參數之檢測機制〉V19/V20.
- 規則:`opt.heads` 決定 CSV 檔之欄位口徑(CSV 檔不含標題列),未給或不符(非陣列、空陣列、含非字串、含空字串、含孔洞之稀疏陣列、`opt` 非可讀之物件)者,於呼叫當下**同步**拋 `Error('invalid opt.heads: must be a non-empty array of non-empty strings')`(`opt` 非可讀物件時為 wsemi 之 `invalid opt: must be a readable object`),訊息不帶輸入值,不建立監看;建立當下取其副本,其後改寫原陣列不影響本供給器.
- 規則(各欄之對應,2026-12-24 ds1533):解析時不以 `heads` 為標題列,改用中性欄名 `c0,c1,…`(`cs`、`chead`),解析後由 `toHeads` 對**每一列**依序換回:每個 `heads[i]` 取自有欄位 `c<i>`,該列缺少者為空字串,以 `setOwnKey` 寫入.原因:欄名含逗號者直接組成標題列會使各欄錯置,名為 `__proto__` 者會被解析器丟棄,以 lodash 路徑取值者會把含點之欄名解讀成路徑,只看第 1 列之欄數者其餘列缺欄.
- 規則(超出 `heads` 之欄,2026-12-25):解析器命名為 `_<序號>`;**以整份檔案判定**,各列(空列剔除後)該欄皆為空字串或只有空白者(列尾之逗號)不輸出,任一列有值者照留(`extras`),不丟棄資料.照留之欄若目標端不儲存,`by-orm` 每輪判為有差異而以 `failed to save: some rows in the target are unchanged` 報錯,處置為補進 `heads` 或以 `converter` 去除(JSDoc、README 註明).某欄由整份空白變為有值或相反時,該檔全部之列皆判為有異動而送出一次(README 註明).
- 規則(檔首 BOM,2026-12-24 ds1533):接上標題列之前去除檔首恰一個 U+FEFF(內文者不動),否則成為第一列第一欄(通常為主鍵)之一部分.
- 規則(各檔之鍵,2026-12-24 ds1533):記憶體與 `error` 事件之 `fn` 以相對於監看資料夾之路徑為鍵,不用檔名,否則不同子資料夾之同名檔互相頂替,刪除後者時前者之資料被移除.`select()` 以迴圈逐列加入,不以展開引數合併(單檔十餘萬列時超過引數上限).
- 站點:`src/WDataSourceFromCsv.mjs`(`rd.strict('heads', …)` 與其後取不到時之拋錯;`cs`、`chead`、`parseText`、`toHeads`);盤點指令:`git grep --untracked -nE "heads|chead" -- src/WDataSourceFromCsv.mjs`(判準:`heads` 不出現於自組之標題列).
- 測試(各欄之對應、多餘欄、BOM、同名檔):`test/sfcsv_data.test.mjs`.
- 測試:`test/sfcsv_heads.test.mjs`(`describe('heads must be a non-empty array of non-empty strings (P5)')`:25 種無效值各一案、未建立監看、副本不受原陣列改寫影響;有效 `heads` 之既有行為由 `sfcsv.test.mjs` 等全數沿用).指令:`npm test`.

## R-CACHE-READ-01 快取檔與儲存區 hash 檔之讀取失敗與內容無法解析以單一固定訊息處置,流程不變

- 來源:2026-12-22 ds1055 修正輪 P4、DS10.
- 規則:
  1. `by-1to1`/`by-nto1` 之 `hash.json` 快取檔以 `readHashCache(fpHash)`(`src/_syncKit.mjs`)讀取:先以 wsemi `fsGetEntryKind` 取種類,**取不到狀態者以 `failed to read hash cache` 失敗,不視同首次執行**(2026-12-25;`code` 為系統錯誤碼),種類不是檔案(不存在、資料夾、連結)者為空陣列;其餘以 `readJsonFile(fp, 'failed to read hash cache')`(`chkFsResult(fsReadJson(fp), 訊息)`)讀取;讀取失敗(`ENOENT` 以外之錯誤碼設於 `error.code`)與 JSON 無法解析(`SyntaxError`,無 `code`)同一固定訊息,不帶路徑與檔案內容.檔首一個 BOM 容許.解析失敗後之流程不變(進既有 `catch` 記錄 `event: 'proc'`、`bErr: true` 並中止,不呼叫使用端函數,快取維持原樣);檔案不存在時沿用「首輪」之處置(視為尚無快取).
  2. `by-buffer` 之儲存區 hash 檔(R-STORAGEHASH-01)同步前以 `fsGetEntryKind` 判定是否存在,取不到狀態者以 `failed to read storage hash` 失敗;讀取以 `fsReadJson`:`ENOENT` 與 `SyntaxError`(內容無法解析)回 `null`(視為不同而重寫),其餘讀取失敗拋 `failed to read storage hash`.
  3. `WDataSourceFromCsv` 之 CSV 檔讀取改 `fsReadText` 加 `chkFsResult(…, 'failed to read csv file')`(R-FSRESULT-01).
  4. 不經 `readJson` 之舊自寫實作(已移除);讀寫 JSON 一律經 `_syncKit.mjs` 之 `readJsonFile`/`writeJsonFile`.
- 站點全集(盤點指令:`git grep --untracked -nE "readJsonFile\(|fsReadJson\(" -- src`;2026-12-25 實跑命中 4 處:`_syncKit.mjs` 3〔`readJsonFile` 之定義、其內之 `fsReadJson`、`readHashCache` 之呼叫〕、`syncByBuffer.mjs` 1〔`readStorageHash` 之 `fsReadJson`〕):
  - `syncBy1To1.mjs`、`syncByNTo1.mjs`:只經 `readHashCache(fpHash)`;其內之 `isarr` 檢查見 R-SYNC-NONARRAY-01.
  - `syncByBuffer.mjs`:見上第 2 點.
- 測試:`test/sync-cache-file.test.mjs`(`describe('<mode>: the hash cache file')`:讀取失敗與解析失敗之固定訊息與 `code`、BOM、檔不存在、取狀態失敗〔`EPERM`、`EBUSY`,移除後下一輪補做〕、截斷之 JSON、讀取失敗時不呼叫使用端函數且快取維持原樣;`describe('by-buffer: the storage hash file')`:`ENOENT`/`SyntaxError` 回 `null`、其餘讀取失敗拋固定訊息、BOM).指令:`npm test`.

## R-READFAIL-01 取狀態或讀取失敗,不得當成「沒有」

- 來源:2026-12-25.以「是否存在」之布林函數(wsemi `fsIsFile`、`fsExists` 等)判定時,占用、無權等取不到狀態者與不存在者同為 `false`.快取檔因此被當成首次執行:全部檔案重送,已移除之檔不再刪除,快取被覆寫.
- 規則:結果會影響刪除、全量重送或覆寫狀態檔者,以 wsemi `fsGetEntryKind`(分出 `none` 與 `{ error }`)或拋錯型之讀取判定;取不到者該輪以固定訊息失敗(R-FSRESULT-01),下一輪再試.
- 站點全集(盤點指令:`git grep --untracked -nE "fsGetEntryKind\(|fsRealPath\(|fsIsFolder\(|fsIsPathOverlap\(|fsTreeFolder\(|(readdir|lstat|stat)Sync\(|fs\.promises\.|fsReadJson\(|fsReadText\(" -- src`;2026-12-25 去註解列後命中 26 處;`fsIsFile(`、`fsExists(` 於 `src` 內為 0 處):

| 站點 | 取不到時 | 判準 |
|---|---|---|
| `_syncKit.mjs` `readHashCache`(`fsGetEntryKind`、`fsReadJson`) | 該輪以 `failed to read hash cache` 失敗 | 已套 |
| `syncByBuffer.mjs` 同步前判定 `hash.json` 是否存在(`fsGetEntryKind`) | 該輪以 `failed to read storage hash` 失敗 | 已套 |
| `syncByBuffer.mjs` `readStorageHash` | 同上;`ENOENT`(判定存在後才消失)與內容無法解析者視為不同而重寫並回報 | 已套;不會漏報 |
| `syncByBuffer.mjs` `fsGetFiles`、`hasItem`、`genHistName`、歷史夾與完成狀態檔之列舉(`fsTreeFolder`、`readdirSync`) | 皆拋錯,該輪失敗;項目本身取不到狀態者仍列出 | 已套 |
| `syncBy1To1.mjs` `fsIsFolder(fdSrcStorage)` | 視為不是資料夾而拒絕該輪 | 不需要(偏向拒絕) |
| `_syncKit.mjs` `chkFoldersSeparate` | 拒絕該輪 | 已套 |
| `_syncKit.mjs` `genFolderOwner`、`isOverlap`(`fsRealPath`、`fsIsPathOverlap`) | 改以絕對路徑比對 | 刻意不套(R-FD-OWNER-01 規則 1) |
| `_syncKit.mjs` `genSameTargets` 之 `look`(`lstatSync`) | 該檔之刪除以 `failed to read the state of the target file` 記為失敗而不呼叫 `funRemove`,下一輪重做 | 已套(R-SYNC-CASE-01 規則 7) |
| `_syncKit.mjs` `genSameTargets` 之 `fsRealPath`(有多個硬連結者) | 兩者皆取不到時視為同一檔,不刪除 | 刻意不套(偏向保留) |
| `_syncKit.mjs` `genSameTargets` 之 `fsRealPath`(`ino` 為 0 者) | 無從判定,照常呼叫 `funRemove` | 刻意不套:一律當成失敗者,不提供識別之檔案系統上永遠無法刪除;列為限制 |
| `WDataSourceFromCsv.mjs` `check`(`fsGetEntryKind`)、`_csvKit.mjs` 之列舉 | `select()` 拒絕,不移除任何檔 | 已套(R-CSV-SELECT-01 規則 7) |
| `WDataSourceFromCsv.mjs` `take`(取狀態、`fsReadText`) | 記為讀取類失敗並重試 | 已套(R-CSV-RETRY-01) |
| `WDataSourceFromCsv.mjs` `take`(`fsGetEntryKind(fd)`,檔案不存在時判定監看之資料夾是否仍在) | 視為資料夾不在,該檔維持未載入 | 已套(R-CSV-RETRY-01 規則 4) |
| `WDataSourceFromCsv.mjs` `onTick`(`getState`) | 交由作業再取一次而得同一失敗 | 已套 |
| `WDataSourceFromCsv.mjs` `lookNew`(`getState`)、`keepText`(`fsReadText`) | 不留內容,並以列舉取得之狀態(列舉結束後再取者,以先前之狀態)為準,該檔其後有異動即無從證明只有附加而重新確認 | 已套(R-CSV-SELECT-01;偏向重新確認),不通報:其後之載入會得同一失敗 |

- 測試:`test/sync-cache-file.test.mjs`、`test/sync-buffer-hash.test.mjs`(取狀態擲出 `EPERM`、`EBUSY`:該輪失敗、不呼叫回呼或不同步儲存區、檔案不變,移除後下一輪正確補做或回報;`hash.json` 之位置為資料夾或目錄連結者〔不是取不到狀態〕:`by-1to1`、`by-nto1` 於呼叫任何回呼之前、`by-buffer` 於同步儲存區之後,以寫入失敗之固定訊息結束,該項目不動)、`test/sync-name-case.test.mjs`(取目標檔之狀態失敗).指令:`npm test`.

## R-CACHE-COMPAT-01 快取、hash、保留檔之檔名與格式不變,改前版產生之資料夾可直接續跑

- 來源:2026-12-22 ds1055 修正輪(規則:改前後之持久狀態檔格式不得改變,既有部署之資料夾升版後不得重做全量).
- 規則:
  1. `by-1to1`/`by-nto1` 之 `hash.json`(`JSON.stringify` 不縮排之 `[{"id","hash"}]`)、`by-buffer` 之 `hists`/`histstates`/`storage`/`temp`/`hash` 各資料夾與檔名(歷史名稱 20 碼〔`YYYYMMDDHHmmssSSS` 加 3 碼序號〕、完成狀態檔)、儲存區 `hash.json` 之檔名與內容格式,不隨實作更動(寫入改為原子寫入,見 R-FSRESULT-01,檔名與位元組內容相同).
     `by-1to1`/`by-nto1` 之 `hash.json` 自 2026-12-25 起,`hash` 可帶未完成之標記(R-CACHE-UNDONE-01,破壞性變更已記於 README);檔名、結構與已完成者之內容不變,無標記之舊快取照常讀得.
  2. 以**改前版產生**之資料夾(夾具)續跑:無變動之輪不重新處理(不呼叫 `funProc`/`funRemove`),有變動之輪只處理差異,且寫回之檔位元組內容與改前版一致;`by-buffer` 沿用既有歷史與完成狀態檔,序號接續,保留數(`numKeep`)依舊.
  3. 夾具由改前版(HEAD 之 `src`)實際產生並入版控:`test/fixtures/compat-old/{1to1/{hash,tar},nto1/hash,buffer/{hash,hists,histstates,storage,temp}}`;日後格式有意變動時須同批更新夾具與本規則並註記破壞性變更(README 改版須知).
- 測試:`test/sync-compat.test.mjs`(8 案:`by-1to1`、`by-nto1`、`by-buffer`〔`useStorageHash`〕各以夾具複本續跑,斷言各輪之呼叫、目標夾與 hash 檔之位元組內容、歷史夾保留).此檔於改前版(HEAD `src`)與修改後皆綠,屬釘住現行行為之案,不具先紅後綠;夾具改寫為斷言基準,不得為遷就實作而重產.指令:`npm test`.

## R-CACHE-UNDONE-01 `by-1to1`、`by-nto1` 於呼叫回呼之前先寫入處理中快取,未完成之檔必重做

- 來源:2026-12-25.只在全部處理後寫快取者,回呼成功而快取未寫成、或回呼動到目標檔才失敗時,來源其後恢復成原內容即判為沒有異動,目標永遠停在錯誤內容;新增失敗而來源隨後移除者,已寫出之檔成為孤兒.
- 規則:
  1. 快取各項為 `{ id, hash }`;已完成者 `hash` 為檔案內容之 md5,未完成者帶前綴而必不等於任何 md5:修改或刪除未完成者 `undone:<原 md5>`;從未新增成功者為 `undone-add:<該次之 md5>`(處理中、處理中斷、處理後之寫入失敗,**可能已寫出**)或 `failed-add:<該次之 md5>`(回呼確實以失敗結束,2026-12-25).再次失敗者不重複加前綴.
     - 處理前寫入者一律 `undone-add:`,含重做 `failed-add:` 者;`failed-add:` 只於 `by-1to1` 全部處理後之寫入時改記.
     - `by-nto1` 不記 `failed-add:`:整批交由一個回呼處理,失敗時分不出哪些檔案已完整寫出(2026-12-25).
     - 先前為 `undone-add:`(曾中斷)者重做失敗,維持 `undone-add:`:其先前可能已完整寫出,一次失敗不能證明沒有.
     - 從未新增成功而來源已移除、其刪除失敗者,維持原標記.
     - 較早版本只有 `undone-add:`,一律視為可能已寫出.
     - 兩者只於來源清單為空時之處置不同(R-SYNC-EMPTY-01),其餘皆同(仍在來源為新增,已移除為刪除).
  2. 有異動之輪(新增、修改、刪除任一不為 0)於呼叫任何回呼之前,先原子寫入一份快取,各異動檔皆標為未完成;寫不進去者該輪以 `failed to write hash cache` 記錄一則錯誤(`error` 事件一則)而**不呼叫任何回呼**(含 `funPreEnd`).
  3. 全部處理後再寫入結果:完成者改為新 hash 或移除,未完成者保留標記(`by-1to1` 新增失敗者改記 `failed-add:`);本輪無異動而須重做者(R-SYNC-CASE-01 規則 5)標為 `undone:`.與已寫入者相同時不重寫.沒有異動之輪不寫;`by-1to1` 只有順序不同者不呼叫回呼,只寫一次.
     `by-nto1` 失敗之輪不寫第二次,快取維持處理前所寫者(2026-12-25).
     失敗之輪於日誌記 `numFail`,為標為須重做之檔數;`by-nto1` 只有順序不同者為全部檔案(2026-12-25).
     **`by-nto1` 只有順序不同之輪亦寫兩次**(2026-12-25):呼叫 `funProc` 之前各檔皆標為 `undone:`,成功後以新順序寫回而不帶標記.`funProc` 仍會被呼叫而重新合併;沒有標記者,其只寫出一部分即失敗或中斷、或其後之快取未寫成,而來源恢復原順序時,判為沒有異動,合併結果停在半成品或錯誤之順序.未完成者下一輪以全部檔案列於 `diff` 再呼叫,並發一則含全部檔案之 `modify` 事件(內容未變者亦然,README 註明),至成功為止.
  4. 比對時,`undone-add:`、`failed-add:` 之檔仍在來源者視為新增,已不在來源者視為刪除(呼叫 `funRemove` 或列入 `del`,由使用端清除可能已寫出之檔);來源清單因此變空者亦同(R-SYNC-EMPTY-01).再次失敗而內容已改者,標記帶新內容之 md5.
  5. 傳給使用端之 `del` 不帶標記;寫入所用之清單先取副本,使用端改動所收到之物件不影響快取.
  6. 傳給 `by-nto1` 之 `funProc` 之各清單,其先後不是來源之順序(wsemi `ltdtDiffByKey` 之 `same`、`diff` 依快取內之順序);合併須依順序者由使用端以 `funGetVfpsSrc` 所得之清單為準,JSDoc、README 註明,程式不重排(2026-12-25).
- 單一實作:`src/_syncKit.mjs` 之 `diffHashs(fpHash, hashsOld, hashsNew)`,回傳 `{ r, save }`,`save({ idsDone, idsFail, idsRedo })`;前綴之解析只在 `parseHash`(盤點:`git grep --untracked -nE "undone|failed-add" -- src/*.mjs`,去註解列後命中 3 處,皆為常數定義);盤點指令:`git grep --untracked -nE "diffHashs\(|dh\.save\(" -- src`(2026-12-25 命中 7 處:定義 1,`syncBy1To1.mjs`、`syncByNTo1.mjs` 各為取得 1、`save` 2;判準:第一個 `save` 先於所有 `callUserFun`).
- 測試:`test/sync-partial.test.mjs`(三種標記、中斷者重做或移除失敗維持標記、寫入次數、`by-nto1` 失敗之輪只寫一次、只有順序不同之輪之兩次寫入與失敗時之 `numFail`、該輪失敗／中斷／第二次寫入失敗而其後恢復原順序者皆重做而收斂、第一次寫入失敗者不呼叫 `funProc`、重做之輪之事件、第一個回呼之前之快取內容、只有處理中快取時全部重做、來源恢復原內容、新增失敗後移除、兩次寫入各自失敗、使用端改動清單)、`test/sync-cache-file.test.mjs`、`test/sync-fs-result.test.mjs`、`test/sync-userfun.test.mjs`.指令:`npm test`.

## R-SRLOG-01 日誌函數之取得經單一實作 `getSrLog`,呼叫時保留 `srLog` 為接收者,其失敗不影響同步

- 來源:2026-12-22 ds1055 修正輪 DS3(原五處各自複製 `srLogInfo`/`srLogError` 包裝).
- 規則:
  1. `WDataSyncer`、`syncByOrm`、`syncBy1To1`、`syncByNTo1`、`syncByBuffer` 以 `getSrLog(opt)`(`src/_syncKit.mjs`)取得 `{ srLogInfo, srLogError }`,不自寫包裝.`srLog` 未給或其 `info`/`error` 非函數者該項為空函數;呼叫時才經 `srLog[name](...args)` 取用(保留 `this`,使 `srLog` 為類別實例或依賴 `this` 之物件時可用,不於建立時取出後脫離呼叫).
  2. **隔離**(2026-12-24 ds1533):呼叫以 `callUserFun` 包覆,同步拋錯與回傳之 Promise 被 reject 皆忽略.改前 `srLog.info` 於該輪收尾時拋錯會使鎖不解除,其後不再同步.
  3. **錯誤紀錄之欄位**(2026-12-24 ds1533):帶外來錯誤者一律展開 `getErrFields(err)`,得 `msg`(經 `getErrorMessage` 與 `maskDiagText`)與 `code`(為非空字串者,亦遮憑證;讀取拋錯者不附).盤點:`git grep --untracked -nE "srLogError\(" -- src`,2026-12-25 命中 15 處,其中 13 處展開 `getErrFields`(其與 `WDataSourceFromCsv` 之 `fail` 共用 `getErrText`),其餘 2 處為固定文字(`syncByOrm` 之 `tar.select` 非陣列、未落地者〔另附之 `err` 亦經 `getErrFields`〕).
- 站點全集(盤點指令:`git grep --untracked -nE "getSrLog\(" -- src`;2026-12-24 命中 6 處:`_syncKit.mjs` 之定義與 5 個呼叫站點〔`WDataSyncer.mjs`、`syncByOrm.mjs`、`syncBy1To1.mjs`、`syncByNTo1.mjs`、`syncByBuffer.mjs` 各 1〕;`git grep --untracked -nE "get\(srLog|srLog\[" -- src` 只命中 `_syncKit.mjs`,其餘檔不自行取用 `srLog`).
- 測試:`test/sync-srlog.test.mjs`(四個同步函數各 2 案:以類別實作之 log 器〔方法內用 `this`〕可用且無 error 紀錄、`srLog` 未給/`info` 與 `error` 非函數/只給 `error` 時不拋錯;另 `WDataSyncer` 1 案驗 `info` 與 `error` 皆以方法呼叫);`test/sync-proc-log.test.mjs`(三個同步函數各輪之 `proc` 開始紀錄 `{ event: 'proc', msg: 'start...', time }` 與完成紀錄 `{ event: 'proc', msg: 'done', time, timeSpent: '<整秒>s' }` 之欄位與值〔以假時鐘凍結,`timeSpent` 為整秒捨去〕、`secSince` 之 0/999/1000/1999/2000/2999 ms 邊界、`by-1to1` 之 `fdSrcStorage` 非資料夾者之紀錄).指令:`npm test`.
- 測試(規則 2、3):`test/syncer_state.test.mjs`(`describe('srLog that fails')`:四種模式 × 同步拋錯與回傳被拒之 Promise,同步照常、無 unhandledRejection、先解鎖再寫完成紀錄)、`test/sync-err-fields.test.mjs`(每一錯誤紀錄站點 × 訊息與 `code` 含憑證、數字、空字串、讀取拋錯).

## R-SYNC-CASE-01 來源之檔只改大小寫之改名,不得使目標缺檔或停在舊內容

- 來源:2026-12-25.比對以檔名字串為鍵,只改大小寫之改名得到「新增新檔名」與「刪除舊檔名」;先新增後刪除,在不分大小寫之檔案系統上兩者之目標為同一檔,剛寫入者隨即被刪,快取記為完成,不再補回.
- 規則:
  1. `by-1to1` 呼叫 `funRemove` 之前,以 `genSameTargets`(`src/_syncKit.mjs`)判定待刪檔名之目標檔,是否同時為本輪來源清單內某檔之目標檔;是者不呼叫 `funRemove`,視為完成(列入 `remove`,自快取移除),`srLog.info` 記一則 `skip, …`.先新增後刪除之次序不變.
  2. 以**檔案系統**判定(`lstat` 之 `dev`、`ino` 相同),不以大小寫轉換比對檔名:各檔案系統之大小寫規則不一.檔案系統不提供 `ino`(為 0)者改比實際路徑(`fsRealPath`,還原檔名之實際大小寫,2026-12-25);實際路徑取不到、為連結(實際路徑是其所指者)或作業系統不還原大小寫者無從判定,照常刪除.
  3. 兩個檔名為同一檔之多個硬連結者 `dev`、`ino` 亦相同,但屬兩個檔案,仍須刪除;故硬連結數大於 1 者另須實際路徑(wsemi `fsRealPath`)相同.
  4. 分大小寫之檔案系統上兩者為不同檔案,照常刪除.
  5. 來源原即同時有只差大小寫之兩檔名(來源分大小寫而目標不分)而移除其一者,目標檔可能為已移除者之內容:保留之檔本輪沒有新增或修改者標為未完成(`idsRedo`),下一輪以修改重做一次即完成,不反覆(2026-12-25).保留者有多個時各重做一次.
  6. 只看 `<fdSelfStorage>/<檔名>`.`funProc` 自訂目標檔名者本套件無從得知,由 `funRemove` 自行確認該檔未由來源之另一檔名寫入(JSDoc、README 註明).
  7. 取待刪檔名之目標檔狀態失敗者,無從得知刪除是否會動到另一檔:不呼叫 `funRemove`,記為失敗(`failed to read the state of the target file`,`code` 為系統錯誤碼),下一輪重做(2026-12-25).不存在(`ENOENT`、`ENOTDIR`)與該檔名不可能有檔案(`ENAMETOOLONG`、`ERR_INVALID_ARG_VALUE`,`funProc` 自訂目標檔名者可能遇到)不算失敗,照常呼叫.保留檔名取狀態失敗者,只擋下與其只差大小寫之檔名之刪除,其他刪除照常:否則一個長期讀不到之檔會使全部刪除停擺.
  8. 保留之檔名於本輪失敗(新增或修改之回呼失敗)者,目標檔仍為待刪檔名之內容:不呼叫 `funRemove`,亦不視為完成(快取留 `undone:`,不列入 `remove`),下一輪與保留者一併重做.視為完成者,快取內只剩 `failed-add:`,其後來源清單為空即刪掉目標檔(2026-12-25).
- 四種模式(以 Windows NTFS 實測):

| 模式 | 情形 | 判準 |
|---|---|---|
| `by-1to1` | 先新增後刪除,目標缺檔 | 已套規則 1 |
| `by-buffer` | 儲存區由各保留輪合併後之暫存區同步,不逐檔刪除;但各保留輪內大小寫不同之同名檔依次複製到同一檔,須以最近一輪者為最後 | 已套:`kpFile` 重複之檔名先移除再加入,使次序依最近之輪 |
| `by-nto1` | 增刪清單整批交給 `funProc`,本套件不知其目標 | 不套;README 註明先處理 `del` 再處理 `add` |
| `by-orm` | 目標為資料列,不涉檔名;CSV 來源之檔改名時先移除舊檔名再載入新檔名,`select()` 之結果不變(R-CSV-SELECT-01) | 不受影響 |

- 站點全集(盤點指令:`git grep --untracked -nE "enSameTargets\(|etSameTargets\(|funRemove, \{" -- src`;2026-12-25 命中 4 處:定義 1,`syncBy1To1.mjs` 之建立、判定、呼叫 `funRemove` 各 1;判準:呼叫之前必經判定).
- 測試:`test/sync-name-case.test.mjs`(改名、真正移除、硬連結、`ino` 為 0〔實際路徑可得、取不到、為連結〕、兩檔名或三檔名移除其一並各重做一次、保留者失敗〔含三檔名中只有一個保留者失敗而另一個未變〕、取狀態失敗〔占用、無權等〕)、`test/sfcsv_disk.test.mjs`(CSV 檔只改大小寫).指令:`npm test`.

## R-SYNC-EMPTY-01 來源沒有任何檔案而目標端已有舊資料者,預設中止本輪而不刪除

- 來源:2026-12-24 ds1533.未掛載之掛載點、離線之網路磁碟機、寫錯之資料夾都會列出空清單,與「來源真的清空」無法分辨;改前依空清單刪除全部已同步之檔案.
- 規則:
  1. 來源端函數讀取失敗時須拋錯,不得回傳空清單;本套件自己之來源供給器亦遵守(R-SYNC-COMMIT-01 規則⑦).寫入 JSDoc 與 README 之分辨表.
  2. `by-1to1`、`by-nto1`:清單為空而快取內有 `failed-add:` 以外之檔(R-CACHE-UNDONE-01),且 `opt.allowEmptySource` 非 `true` 者,於計算 hash 之前以 `invalid funGetVfpsSrc result: must have at least one file unless opt.allowEmptySource is true` 中止.
     快取內只有 `failed-add:` 者不算舊資料,照常交出其刪除:其新增確實以失敗結束,刪除只為清除可能已寫出之部分;只有 `by-1to1` 會記此標記.`undone-add:` 者仍算:行程於處理中結束、處理後之快取未寫成,或 `by-nto1` 之 `funProc` 失敗者,其檔案可能已完整寫出,當成沒有舊資料即依空清單刪除(2026-12-25).故 `by-nto1` 新增皆失敗後來源真的清空者亦拒絕,要清空者給 `allowEmptySource`(README 註明).
  3. `by-buffer`:保留各輪皆無檔案(`kpFile` 為空)、未允許、且 `fdFromStorage` 內有任何項目(含子資料夾)者,於清空暫存區之前以 `invalid download result: must have at least one file unless opt.allowEmptySource is true` 中止;使用 `funSyncStorage` 者同樣受此判定.
  4. `allowEmptySource` 決定是否刪除,給了而非布林即拒絕該輪,先於建立任何資料夾.
  5. `by-orm` 不讀此選項:來源為空本就整輪略過.
  6. 只防「全部變空」;清單只缺一部分者視為那幾個檔案已移除,本套件無從分辨(README 列為限制).
- 站點全集與判準(盤點指令:`git grep --untracked -nE "chkSrcFiles\(|hasItem\(" -- src`;2026-12-24 命中 5 處:`chkSrcFiles` 定義 1、呼叫 2,`hasItem` 定義 1、呼叫 1):

| 站點 | 判準 |
|---|---|
| `src/syncBy1To1.mjs`、`src/syncByNTo1.mjs`(`funGetVfpsSrc` 之後) | 已套 `chkSrcFiles` |
| `src/syncByBuffer.mjs`(`kpFile` 之後、清空暫存區之前) | 已套 `hasItem` |
| `src/syncByOrm.mjs` | 刻意不套(規則 5) |

- 測試:`test/sync-empty-source.test.mjs`.指令:`npm test`.

## R-ORM-CONFIRM-01 `by-orm` 寫入後重讀目標,以實況判定各列是否已落地;未完成之刪除於下一輪補做

- 來源:2026-12-24 ds1533.各目標之寫入函數回傳形狀與語意不同(已存在之主鍵略過而不報錯、未命中仍回成功、不回傳任何值),故不解讀回傳值.
- 規則:
  1. 依序 `insert`、`save`、`del`;某步驟 reject 即記錄且不執行其後步驟,逐列未落地者其後步驟照做.寫入前之失敗(`src.select`、`tar.select`、比對)維持 reject;開始寫入後之失敗一律 resolve,以 `bErr` 與 `errs` 回報(R-EVEMIT-01 規則 6).
  2. 有執行任何寫入者,寫完再呼叫一次 `tar.select()`;無異動之輪不重讀.
  3. 已落地之條件:`insert` 為重讀結果有該主鍵;`del` 為沒有該主鍵;`save` 為有該主鍵,且該列與寫入前不同,或來源列之每個欄位(值非 `undefined`)都已在目標列.寫入前之列須於寫入前複製(目標可能回傳其內部物件之參照);主鍵以自有欄位字面取值,不以路徑語法.
  4. 結果與事件只列已落地者;未拒絕而有列未落地者,該步驟記一則錯誤(固定訊息 `failed to insert: some rows are not in the target`、`failed to save: some rows in the target are unchanged`、`failed to delete: some rows are still in the target`,附 `keys`、`num`、`numFail`,目標回傳值內有 `err` 者另附).因前面步驟 reject 而沒有執行之步驟,其各列不列入結果,也不另記錯誤.
  5. 重讀失敗(reject 或非陣列)記 `syncByOrm-confirm`;已 resolve 之步驟視為已落地而照發事件(寧可下一輪重發,不可遺失),reject 之步驟視為未落地.
  6. **未完成之刪除**:`ksDelWait`(`Set`,`WDataSyncer` 每個同步器各持一份,經 `syncByOrm` 之內部參數傳入)記下已決定刪除而尚未刪掉之主鍵.筆數檢查為:來源筆數 <(目標筆數 − 目標內屬 `ksDelWait` 且不在來源之列數)才整輪略過;這些列於決定刪除之當輪已通過筆數檢查.完成比對之輪重設為本輪應刪除而未落地者(重讀失敗者全部列入;無異動之輪即為清空);整輪略過或寫入前失敗之輪不動它.
  7. 限制:`ksDelWait` 只在記憶體內,行程於新增之後、刪除之前結束者,重啟後可能每輪略過;目標之 `save` 為合併式而來源移除欄位者,目標保留舊值而該列每輪重寫,不報錯(README 列為限制).
- 不採:逐筆解讀 `ok`、`nInserted` 等(攔不到未命中與無回傳值);改為先刪除再新增(更換主鍵之列會有一段時間兩者都不在目標).
- 站點全集(盤點指令:`git grep --untracked -nE "tar\.(select|insert|save|del)\(|ksDelWait" -- src`):`src/syncByOrm.mjs` 為唯一寫入站點,`tar.select()` 2 處(寫入前、寫入後),`tar.insert`、`tar.save`、`tar.del` 各 1 處(`steps`);`src/WDataSyncer.mjs` 建立並傳入 `ksDelWait`.
- 測試:`test/sync-orm-confirm.test.mjs`.指令:`npm test`.
- 附記(原 DS7):`syncByOrm` 之 `kp`/`haskey` 為未被讀取之區域變數,本輪改寫該段時一併移除,無行為變更.

## R-FD-SEPARATE-01 同一同步器所用之各資料夾須互不相同且互不包含

- 來源:2026-12-24 ds1533.`by-buffer` 之儲存區與歷史區給同一夾時,該夾原有之檔被刪光而該輪仍回報成功.
- 規則:以 `chkFoldersSeparate`(`src/_syncKit.mjs`,經 wsemi `fsIsPathOverlap`,依實際位置判定而跟進連結)於建立、清空任何資料夾之前判定;重疊即以 `invalid opt.<鍵>, …: must not be the same or contain one another` 拒絕該輪,實際位置無從判定者(如懸空連結)以 `…: must be paths whose real location can be read` 拒絕.訊息列出該模式全部資料夾之選項鍵名,不含路徑.預設值亦計入.
- 站點全集與判準(盤點指令:`git grep --untracked -nE "chkFoldersSeparate\(" -- src`;2026-12-24 命中 3 處,含定義 1 處):

| 模式 | 資料夾清單 | 判準 |
|---|---|---|
| `by-1to1` | `fdSrcStorage`(來源)、`fdFromStorageTempHash`、`fdSelfStorage` | 已套 |
| `by-buffer` | `fdFromStorageTempHists`、`fdFromStorageTempHistStates`、`fdFromStorageTemp`、`fdFromStorage`,`useStorageHash` 時另含 `fdFromStorageHash` | 已套 |
| `by-nto1` | `fdFromStorageTempHash` 一個 | 不適用(來源由 `funGetVfpsSrc` 給檔案路徑,本套件不知其資料夾) |
| `by-orm` | 無 | 不適用 |
| `WDataSourceFromCsv` | 監看資料夾一個(只讀) | 不適用 |

- 測試:`test/sync-path-opt.test.mjs`(`describe('overlapping folders')`:相同、互相包含、經 junction 指向同一處、預設值與所給者重疊,各斷言原有之檔完好;名稱前綴相同之並列夾照常).指令:`npm test`.

## R-FD-OWNER-01 同一行程內,各同步器之狀態資料夾不得相同或互相包含

- 來源:2026-12-24 ds1533.兩個同步器共用快取或儲存區者,會把對方之檔案當成來源已移除而刪除,即使不重疊執行亦然.一方之資料夾位於另一方之暫存區或儲存區內者,另一方清空或同步時會把它一併刪除,而同步仍回報成功.
- 規則:
  1. `_syncKit.mjs` 之模組層級 `Map`(`kpOwner`)以實際路徑(`fsRealPath`,取不到時用絕對路徑)為鍵,值為持有之同步器;`genFolderOwner()` 每個同步器一份.尚未由自己持有者與他者所持有之每一個以 wsemi `fsIsPathOverlap` 比對(`isOverlap`,2026-12-25 由相等改為重疊);任一方之實際位置無從取得而拋錯者,改比絕對路徑之包含關係(wsemi `isPathInside`,兩個方向),使一方讀不到時不擋下不相干之同步器.
  2. 登記於資料夾建立之後、任何讀取狀態或刪除之前;全有或全無.單獨呼叫同步函數(未給內部參數 `own`)者不登記.
  3. 與他者所持有者重疊者以 `state folders are in use by another syncer in this process` 中止該輪,不呼叫任何使用端函數;下一次觸發重試.
  4. 持有至 `clear()`;`clear()` 時仍在執行者,於該輪結束後才釋放.
- 站點全集與判準(盤點指令:`git grep --untracked -nE "\bown\(\S*\[|\bown\(Object" -- src`;2026-12-24 命中 3 處):

| 模式 | 登記 | 刻意不登記(可共用) |
|---|---|---|
| `by-1to1` | `fdFromStorageTempHash` | `fdSrcStorage`(只讀)、`fdSelfStorage`(各同步器只處理自己快取內之檔;兩個來源有同名檔者後寫者覆蓋前者,不偵測) |
| `by-nto1` | `fdFromStorageTempHash` | — |
| `by-buffer` | R-FD-SEPARATE-01 表列之全部資料夾 | — |

- 限制:不同行程使用同一組資料夾者不偵測,由外部排程避免.
- 測試:`test/syncer_state.test.mjs`(`describe('state folders belong to one syncer')`).指令:`npm test`.

## R-SYNC-LOCK-01 前一輪未結束之觸發一律略過並發 `warn`;收尾先解鎖

- 來源:2026-12-24 ds1533.
- 規則:
  1. 前一輪未結束時,每次觸發以同一物件呼叫 `srLog.info` 並發 `warn` 事件:`{ event: 'compareAndSync', msg: 'previous round is still running, skip', round, numSkip, timeRun }`(`round` 為執行中之輪;`numSkip` 為該輪起已略過之次數,下一輪由 1 起算;`timeRun` 為已執行之毫秒數).trace 之 `tick`(`locked: true`)照發.
  2. 不設逾時、不自動釋放鎖:使用端函數仍在執行時放行下一輪,等於兩輪同時寫同一目標.使用端函數與等待型事件之回覆須自帶時限(JSDoc、README).
  3. 收尾(`finally`)先解鎖與釋放狀態資料夾,再寫完成紀錄與 trace.
- 站點:`src/WDataSyncer.mjs` 之 `setInterval` 回呼(盤點指令:`git grep --untracked -nE "\block\b" -- src`,程式行皆在該檔).
- 測試:`test/syncer_state.test.mjs`(`describe('a round still running')`、`should unlock before writing the done record`).指令:`npm test`.

## R-CSV-ERROR-01 `WDataSourceFromCsv` 之錯誤經單一出口 `reportErr`,有 `error` 監聽器者發事件

- 來源:2026-12-24 ds1533(原只輸出至 console,上層收不到).
- 規則:載入、檢測、比對、轉換之失敗與 `change` 監聽器出錯皆走 `reportErr(op, fn, err)`:有 `error` 監聽器者經 `evEmit` 發 `error`,引數為 `(原錯誤, { op, fn })`(`op` 為 `readInsert`、`readSave`、`remove`;`fn` 為相對於監看資料夾之路徑);沒有監聽器者 `console.log('<op> catch', …)`,錯誤經 `maskDiagErr`.失敗之登記先於通報.**同一檔同一原因不重複通報**(2026-12-25,`fail`):訊息與 `code` 皆與該檔前一次失敗相同者不再通報,內容類之失敗(檢測、比對、轉換)另須檔案狀態未變;載入成功後再失敗者照常通報.監看器自身之錯誤不在此列(見 `opt.onTrace` 之 `error`).
- 規則(拋出值不可信,2026-12-25):使用端之 `converter` 可拋出任何值(讀取 `code` 即拋錯之物件、`Symbol`、已撤銷之 Proxy).`fail` 取訊息與 `code` 一律經 `getErrText`(`src/_syncKit.mjs`,與 `getErrFields` 共用),不自行讀取;`runRead` 以 `finally` 結束作業.否則記錄失敗時自己拋錯,作業不結束,等待中之 `select()` 永不落定.盤點:`git grep --untracked -nE "\.code\b|err\.message|String\(err" -- src`,去註解列後命中 2 處(`getErrText`;`_csvKit.mjs` 之 `isMissing`,只收檔案系統之錯誤).
- 規則(`converter` 之回傳值,2026-12-25):須為陣列,由 `getLtdtFmt` 檢查(載入與變更時之全部列、新增、修改、刪除之列各次皆經之),否則該檔以 `invalid result of converter: must be an array` 視為轉換失敗(內容類),不進記憶體、不送事件.
- 跨檔主鍵重複不另檢查,由 `by-orm` 之比對拋錯而可見(JSDoc 註明).
- 站點全集(盤點指令:`git grep --untracked -nE "reportErr\(|console\." -- src/WDataSourceFromCsv.mjs`;去註解列後):`reportErr` 呼叫 2 處(`emitChange` 之 `funError`、`fail`;後者由 `runRead` 之 `catch` 呼叫),`console.log` 只在 `reportErr` 內.
- 測試:`test/sfcsv_data.test.mjs`(`describe('errors')`:有／無監聽器 × 載入、比對、轉換、監聽器、三種不可信之拋出值;`describe('a converter not returning an array')`)、`test/sfcsv_listener.test.mjs`.指令:`npm test`.

## R-CSV-SELECT-01 `WDataSourceFromCsv` 之 `select()` 逐檔確認:呼叫期間一直在來源內之資料列必在結果內,不能保證時拒絕

- 來源:2026-12-24 起等初次掃描與首次載入;2026-12-25 改由核對磁碟保證.監看事件不足以證明完整:資料夾移走再復原、整個換成另一份、列舉失敗、改名極短暫者都可能沒有事件,以它為來源之同步會刪除或漏掉資料列.同日判準由「全部檔案同時與磁碟一致」改為逐檔確認:前者是充分而非必要之條件,多個檔案輪流寫入時永遠達不到而一直拒絕;單趟列舉亦看不到途中由尚未列舉處移到已列舉處之檔.
- **保證**:呼叫期間一直在來源內之資料列(期間換到另一個檔者亦然)必在結果內;不能保證時拒絕.例外只有〈限制〉所列三項.
- 理由:已確認之檔其列已在記憶體,只有減列時才會自記憶體移除;移除之列可能已搬到較早確認之檔,故有減列即全部重新確認.沒有減列,其後才出現之檔與已確認之檔其後之異動都不會少掉既有之列,不必等待.
- 理由(從未載入之檔):沒有舊資料,比不出減列,故依其列搬出之時機各以時刻或狀態補足:
  - 呼叫之後、列舉之前搬出:基準取列舉開始(不是呼叫開始),使各檔皆於其後確認.列舉時全部皆已載入者亦然:該檔可能於呼叫之後才首次載入,列舉時已看不出曾是從未載入者.
  - 列舉期間搬出:該次列舉所見之狀態不足以證明其前沒有列搬出,故列舉內有從未載入之檔者,基準取列舉**結束**;前次列舉所見而此次不見之檔可能於此次列舉中途才刪除,亦同.
  - 列舉之後、首次載入之前搬出:首次載入時之狀態與列舉所得不同,且不能證明只有附加者,計為減列.只有附加者原有之列皆仍在該檔,不計(2026-12-25):一律計者,不斷有新檔而各寫數秒時,每次呼叫都把次數上限用盡而一直拒絕.列舉所得之狀態記於該次呼叫(`news`),首次載入時之狀態記於記憶體(`stFirst`),不記於讀檔作業:首次讀取失敗後,由重試或另一次呼叫載入者亦比得出.
- 定義:
  - `t`(記憶體各檔):內容最近一次被證實等於磁碟之時刻.載入時為讀取之時刻;核對時狀態相同者為該次列舉開始之時刻.時刻一律為遞增序號(`stamp`),不用系統時鐘.
  - **減列**(`less`、`tLess`):任一已知之檔(已載入、等待讀取、曾失敗)自磁碟消失,或重讀後少了原有之列,不論由核對或監看事件得知.「少了原有之列」為下列之一:原始列有刪除;經 `converter` 後之有效列少了原有之主鍵(`getKeys`,2026-12-25).後者以主鍵集合比對,不以筆數相減:一增一減時筆數不變;主鍵被 `converter` 改寫者以改寫後者計.
  - 從未載入之檔於首次載入時,狀態與列舉所得不同,且不能證明只有附加者(`isMoved`),處置同減列.
  - **只有附加**(`isKept`):首次載入之內容以列舉當時之內容起首.列舉當時之內容由 `snapNew`、`snapAgain` 經 `keepText` 讀取:只讀從未載入而剛寫過之檔(其餘立即可讀,其間不會再等),依下列各點(2026-12-25):
    - **於列舉取得該檔狀態之當下即讀**(`listFiles` 之 `onFile`),不待列舉結束:列舉耗時大於寫入間隔者,列完才讀時狀態必已不同而留不到,每次皆重新確認.
    - 取狀態、讀內容、再取狀態,兩次狀態相同才採用,並以此狀態作為列舉所得.不得改為「讀取前後不同亦採用」:其間改寫者內容與狀態不相符.列舉之第二趟才出現而沒有狀態者於列舉後補取一次.
    - **列舉結束後,對已留內容之檔再取一次狀態**(`snapAgain`):狀態未變者沿用;已變者再留一次,並以此時之狀態為列舉所得.新內容須以先前所留者起首;不然,或取不到狀態、內容者,即「不能證明」:維持先前之狀態而不留內容,其首次載入時之狀態必與之不同.沒有這一步時,一列於列舉途中搬入已取過狀態之檔,又於其首次載入之前搬走者,與先前所留者比對仍為只有附加,該次即缺列.
      - 不因先前之狀態已達 2 秒而略過再取:列舉耗時逾 2 秒者,先前之狀態於列舉結束時必已算早已寫完,略過即又缺列.
      - 已變者不因新狀態已達 2 秒而不讀:只有附加者會因此計為重新確認.
    - 比對前去掉結尾尚未寫完之部分(`dropPart`):先去掉結尾之 NUL(先配置全長再填入者),再去掉至多一個 U+FFFD(寫到一半之 UTF-8 字元,不論缺幾個位元組皆解碼為一個).只去結尾,中間者不動.
    - 同一檔同一狀態之內容由同時進行之各次 `select()` 共用一份,只比對一次;狀態不同者各留各的.
    - 不採用、讀取失敗者即「不能證明」.寫入期間讀不到者(以複製放入者通常如此)屬之,連續放入時仍可能達次數上限而拒絕,README 註明先寫暫存檔再改名.
    - 內容於該檔首次載入時由 `cmpSnaps` 比對並釋放,未載入者於最後一個持有之呼叫結束時隨 `selects` 移除而釋放,不留到呼叫之外.
  - 基準時刻 `tBase`:起初為呼叫開始;核對之開頭發現其後有減列或 `isMoved` 者,改為當下並清除 `need`(**重定**;`news` 隨 `need` 一併重新產生),至多 `numBase`(5)次.產生 `need` 之該次核對,將 `tBase` 定為列舉開始;其中有從未載入之檔,或前次列舉所見之檔已不見(`isGone`)者,定為列舉結束(在補取與更新從未載入之檔之內容以後).此一調整不計次.
  - 須確認之檔 `need`:基準時刻之後第一次完整列舉所得之全部檔案;其後才出現之檔不納入.
- 規則:
  1. **先等初次掃描**(`fsWatchFolder` 之 `ready`),上限 `msReady`(5000 毫秒,自監看之資料夾存在起算,各次呼叫共用),到期照常往下:核對本身即為完整列舉,不需要 `ready`.監看之路徑不是既有資料夾者 `ready` 不會到,由 `tick` 之 `exists` 得知並拒絕,不等待.
  2. **完整列舉為兩趟**(`listFiles`):先列舉並取狀態,再只列名稱;第二趟才出現者納入,第一趟有而第二趟沒有者為減列(`isLost`).只在需要產生 `need` 時做,其餘核對一趟即可(`listStates`),單趟之結果不得用來認定全部檔案.
  3. **核對**(`check`)於佇列內執行,故期間記憶體不變.狀態(大小、mtime、ctime、建立時刻)與載入當時相同者更新 `t`;已知之檔不在列舉結果內者移除;`need` 內 `t` 早於 `tBase` 者排入佇列載入或重讀,不在 `need` 者留給監看;事件皆照常送出.作業結束後再核對.其中於該次列舉時狀態相同、只因基準取列舉結束而早於基準者(`isRest`)不逐檔讀取,由下一次列舉一併確認(檔數多時,逐檔取狀態遠慢於列舉).
  4. `need` 內每一檔皆已載入且 `t` 不早於 `tBase`,而該次列舉沒有新的減列,即回傳.
  5. **必會結束**(以兩次重定之間為一段):
     - 段數有上限:重定只在核對之開頭,每次計一次,第 6 次即拒絕.減列與 `isMoved` 共用此上限;`news` 於每次重定時清空、每次產生 `need` 時重建,只含當時從未載入者,故同一次首次載入至多計一次;只有附加者不計,只會使段數減少;重定之後、產生 `need` 之前又須重定者,必因減列,同為一次.
     - 留下從未載入之檔之內容(`keepText`)為同步讀取,每段每檔至多二次(列舉取得其狀態時,與列舉結束後狀態已變者),失敗亦不拋錯,不增加等待;不斷有新檔者不會使呼叫一直不回傳,仍會等列舉到而剛寫過之檔各有 2 秒不變.
     - 每段之核對次數有限:段內 `need` 固定,每次核對後各檔為下列之一.①已確認:`t` 只增不減,同段內不再改變(自記憶體移除即為減列,該段結束).②狀態相同而早於基準:只出現於產生 `need` 之該次核對,其後各次列舉之時刻皆晚於基準,故下一次核對即成為①或④.③此次呼叫內已試過而失敗:讀取類與尚無可用資料者拒絕,曾載入者視為已確認;內容類失敗之檔其後又有異動者,於該段內至多再讀一次.④其餘:排入讀取.
     - 排入讀取者必結束:讀得即成為①或③;已不存在即為減列;一直未寫完者,逐檔等待達 30 秒即拒絕(R-CSV-STABLE-01).故首次載入前持續被寫入之檔,由此時限或段數上限其一拒絕.
     - 前提:`converter` 會落定(README 之使用條件);`clear()` 後一律拒絕.
  6. **列舉途中有項目消失者**(`isBroken`)可能是整個資料夾被移走,不移除任何檔,計為減列而重新核對.
  7. **任何一層列舉或取狀態失敗即拒絕,不移除任何檔**:列舉不到不等於已刪除.含無權之子資料夾、目標不存在之連結、占用.
  8. **拒絕之固定訊息**(不含路徑;有系統錯誤碼者設於 `code`):路徑不是既有資料夾者(含初次掃描後才消失)`failed to select: the watched path is not an existing folder`;`clear()` 之後 `failed to select: the source is cleared`;其餘 `failed to select: some csv files are not loaded`(有檔案尚無可用資料、讀不到現況、規則 5、7、寫入中逾時〔R-CSV-STABLE-01〕).
  9. 一次呼叫內,其後已試過而失敗之檔不再試(以呼叫當時之失敗序號 `n0` 判定):讀取類失敗與尚無可用資料者拒絕;曾載入成功而內容改壞者視為已確認,回其上一份有效內容.
  10. **`clear()`**:等待中與其後之呼叫一律拒絕,不回傳最後之資料.關閉途中之核對未必完成,回傳即可能缺列而使下游刪除;需要最後之資料者於其前呼叫.列舉途中呼叫者,其餘檔案之內容不再讀取(`onFile` 先判 `cleared`,2026-12-25):讀取為同步,檔多或檔大時會占住事件迴圈,而其結果不使用.
  11. **監看資料夾之名稱**符合監看者固定略過之樣式者,建立時同步拋 `invalid fd: the folder name is ignored by the watcher`(`isIgnored`,於 `fsWatchFolder` 之前):監看者對它不發任何檔案事件.判定與監看者相同:未轉為絕對路徑之整個路徑,保留結尾之斜線(故 `data~/` 不在此列).
  12. `ino` 不列入狀態比對:三個時刻已足以分辨(改名搬入者 ctime 為搬入當下),而部分網路磁碟之 `ino` 每次不同,列入即永遠拒絕.
  13. 等待期間以它為來源之 `by-orm` 只發 `warn`(R-SYNC-LOCK-01),不發 `error`.
  14. `converter` 內等待同一供給器之 `select()` 者互等而不落定:JSDoc、README 註明,不偵測.
- **限制**(保證之例外只有三項,JSDoc、README 逐一註明):
  1. 一列於某檔兩次載入之間搬入又搬走者,查不出;一列於一次列舉期間在檔案間移動,而其原檔從未載入亦未被該次列舉看到(隨即刪除,或連續移動)者,亦查不出(以每 20 毫秒來回移動一次之檔實測,單趟約 7～32%、兩趟 0～1.5% 看不到而未察覺;已載入之檔看不到時計為減列而重新確認,不受影響);「只有附加」只比檔案內容,不看其後之內容是否使原有之列失效,故剛寫過而從未載入之檔,於首次載入之前因附加而使原有之列不再有效(`converter` 依其後之列濾掉,或最後一列尚無換行而被接續成另一列),該列同時搬到先前確認過之檔者,亦查不出;該類檔之最後一列沒有換行,其主鍵在列尾而以無效字元(不是 UTF-8 者,如 Big5 之檔,或 U+FFFD)或 NUL 結尾,並被改寫成另一列者亦同:比對前去掉之結尾(`dropPart`)是主鍵之一部分,改寫後仍以其餘部分起首.該次結果可能缺列,下一次呼叫即有.
  2. 一列搬到曾載入而現內容不合格之檔(如主鍵重複)者,該檔以最後之有效內容計,結果缺該列至該檔修正為止.刻意不拒絕:一檔長期不合格會使以它為來源之同步全部停擺.
  3. 同一檔持續以不到 2 秒之間隔寫入,或多檔持續減列達上限者,拒絕(不是缺列).`converter` 只留部分列而使舊列隨附加退出者,每次附加都是減列,多檔頻繁附加時一直拒絕:JSDoc、README 註明這類篩選放在 `select()` 之後.
  - 後果:`by-orm` 遇第 1、2 項而來源筆數不少於目標者(少於者整輪略過),刪除目標之該列,待結果再有該列時重新新增,目標端另記之欄位遺失.
  - 另:結果不是所有檔案同一瞬間之內容.先加後刪之搬移,結果內同一列可能重複,`by-orm` 該輪以主鍵重複報錯而不寫入;先刪後加者,其間來源沒有該列.
- **列舉範圍與監看者相同**(`src/_csvKit.mjs` 之 `walkFiles`,`listStates`、`listFiles` 共用):不分副檔名;跟進其內之連結;略過監看者固定略過之檔名(`isIgnored`,以未轉絕對之整個路徑判定,故上層路徑名稱符合者亦同).連結成環者以「連結之實際位置為監看資料夾,或為其外層已走入之連結〔含連結下之各層資料夾〕之實際位置」停止;每層皆記實際位置者會少列檔案.不用 wsemi `fsTreeFolder`:其不走入連結,且子資料夾取狀態失敗時靜默當成空的.
- 監看路徑各狀態之實測(wsemi 1.9.126):

| 監看之路徑 | `ready` | `select()` |
|---|---|---|
| 資料夾,有檔案 | 到;各檔之 `add` 皆先於 `ready`,載入多在其後 | 各檔皆確認後回傳 |
| 資料夾,沒有檔案 | 到 | `[]` |
| 資料夾,內有指向他處之連結子資料夾 | 到;連結內之檔照常收到 `add` | 含連結內之檔 |
| 資料夾,內有無權列舉之子資料夾或目標不存在之連結 | 到;監看者靜默略過 | 拒絕(規則 7) |
| 不存在、為檔案、本身為連結(指向資料夾或懸空) | 不到,`tick` 之 `watching`、`exists` 恆為 `false` | 拒絕(規則 1) |
| 先不存在,其後建立 | 建立後到 | 建立前拒絕,建立後照常 |
| 資料夾,初次掃描期間被刪除並重建 | 可能不到 | 至多等 5 秒,其後照常(規則 1) |
| 名稱符合監看者固定略過之樣式(`~` 結尾、`.x.swp` 等) | 到,但沒有任何檔案事件 | 建立時即拋錯(規則 11) |
| 初次掃描後移走或離線 | 曾到過 | 拒絕(規則 8),復原後照常 |

- 站點:`src/WDataSourceFromCsv.mjs` 之 `stamp`、`less`、`scan`、`until`、`wake`、`onTrace`、`forget`、`selects`、`keepText`、`snapNew`、`snapAgain`、`cmpSnaps`、`check`、`select`、`getAll`、`clear`,`src/_csvKit.mjs`(盤點指令:`git grep --untracked -nE "\bscan\b|\bwake\(|\buntil\(|listStates\(|listFiles\(" -- src`,只命中該兩檔;判準:`scan` 改變、作業結束、`cleared` 設定之後皆有 `wake()`.`git grep --untracked -nE "\bless\(\)" -- src` 命中 6 處呼叫:`save` 有效列少了主鍵、`readSave` 有刪除之列、`remove` 已知之檔、`take` 檔案已不存在、監看之 `unlink` 取消未開始之作業、`check` 有已知之檔不在列舉結果內;判準:凡自 `memory`、`fails`、`waits` 移除而非載入成功者皆計.`git grep --untracked -nE "selects\.|snapNew\(|snapAgain\(|cmpSnaps\(" -- src` 命中 6 處:加入與移除各 1、留內容 3(列舉當下、第二趟才出現者、列舉結束後更新)、比對 1;判準:加入之後不論回傳或拒絕皆移除,比對於載入成功之後).
- 成本:每次呼叫至少取一次全部檔案之狀態並另列一次名稱;有從未載入之檔時再取一次,其中剛寫過者於列舉時各多讀一次內容(列舉期間又有異動者於列舉結束時再讀一次)並保留至首次載入(記憶體約為該檔大小,同時進行之各次呼叫共用一份).
- 未實測:連結成環之停止規則依 Windows 之實測,其他平台未實測;網路磁碟未實測(`ino` 每次不同者以替身驗過).
- 測試:`test/sfcsv_disk.test.mjs`(`describe('files compared with the disk')`、`describe('rows moved to another file during select()')`、`describe('the first scan')`、`describe('select() after clear()')`、`describe('a listing that fails')`、`describe('a file being written')` 內只有附加、結尾未寫完與兩個同時之呼叫各案)、`test/sfcsv_data.test.mjs`(`describe('select() before the files are loaded')`、`describe('select() while a file is not loaded')`、`describe('a watched path ignored by the watcher')`)、`test/sfcsv_trace.test.mjs`(各種 `onTrace` 下建立後立即 `select()`).指令:`npm test`.

## R-CSV-STABLE-01 CSV 檔已寫完才讀,讀取期間有異動者重讀

- 來源:2026-12-25.寫入中之檔內容仍可解析而缺列,以它為來源之同步會刪除缺少之資料列.
- 規則(載入、重讀、重試與核對所觸發者一體適用,`isWritten`、`take`):
  1. mtime、ctime、建立時刻三者之最大者距今達 `msStable`(2000 毫秒)者立即讀;不足或在未來者,須觀察到大小與各時刻連續 2000 毫秒不變才讀,有變即重新起算.
  2. 讀完再取一次狀態,與讀前不同者視為未寫完,重新觀察.
  3. 觀察中之檔由監看之 `tick` 每隔 `msLook`(500 毫秒)以上再取狀態;同一檔只留一個尚未開始讀之作業(`waits`),其後之要求併入.
  4. 單次 `select()` 等待**同一個**寫入中之檔達 `msWaitMax`(30 秒)即拒絕:逐檔計算,自該檔開始觀察與呼叫開始之較晚者起算,只在觀察中而未排入佇列時計(`getMs`、`kpMs`);其他檔案之載入與 `converter` 之時間不計入.讀到即確認,其後再寫入者不再等.
  5. 寫入停頓超過 2 秒者無法分辨:JSDoc、README 註明產出端先寫暫存檔再改名,暫存檔置於監看資料夾之外或以 `~` 結尾命名(夾內其他名稱之檔皆視為 CSV).
  6. 數值皆為模組常數,不開選項.
- 前提之實測(Windows,NTFS):另一行程開著檔案持續附加時,大小與 mtime 即時更新(落後 15 毫秒以內);保留原時刻之複製工具,目標一出現大小即為全長,寫入期間 mtime、ctime 隨寫入更新,完成時才設回來源之時刻;檔案總管與一般複製,建立時刻為複製當下;改名搬入者 ctime 為搬入當下;讀檔不改變三個時刻.故須看三個時刻,只看大小或 mtime 者會誤判.
- 站點:`src/WDataSourceFromCsv.mjs` 之 `isWritten`、`take`、`onTick`、`select`,`src/_csvKit.mjs` 之 `isOldState`、`isSameState`(盤點指令:`git grep --untracked -nE "fsReadText\(|isWritten\(|msStable" -- src`;判準:載入所用之內容只由 `take` 讀取,其前必經 `isWritten`;另一處 `keepText` 所讀者只供比對是否只有附加,不載入,R-CSV-SELECT-01).
- 測試:`test/sfcsv_disk.test.mjs`(`describe('state of a file')`、`describe('a file being written')`,時間以 `test/tools/shiftClock.mjs` 之可控時鐘推進).指令:`npm test`.

## R-CSV-RETRY-01 CSV 檔讀取失敗者自行重試,同一原因不重複通報

- 來源:2026-12-25.占用解除時檔案沒有異動,監看不發事件;原本停在未載入或舊內容,只聽事件而不呼叫 `select()` 者永遠不會恢復.
- 規則:
  1. **讀取類失敗**(取狀態或讀檔失敗)由監看之 `tick` 以至少 `msRetry`(1000 毫秒)之間隔重試,監看之資料夾不在時不重試;每次 `select()` 之核對亦各試一次.
  2. **內容類失敗**(檢測、比對、轉換)不自行重試,於檔案異動或下一次 `select()` 時再試.
  3. 通報之去重見 R-CSV-ERROR-01.
  4. 首次載入前檔案已不在者,只有監看之資料夾仍在時才視為已刪除;資料夾不在者維持未載入,資料夾恢復後重試.
- 站點:`src/WDataSourceFromCsv.mjs` 之 `fails`、`fail`、`onTick`、`take`(盤點指令:`git grep --untracked -nE "\bfails\.|\bfail\(" -- src`;2026-12-25 命中 11 處,呼叫 `fail` 只有 `runRead` 一處).
- 測試:`test/sfcsv_disk.test.mjs`(`describe('a file that can not be read')`,含以另一行程實際占用者)、`test/sfcsv_heads.test.mjs`(`describe('a CSV file that cannot be read is logged with a fixed message (DS22)')`).指令:`npm test`.

## R-CSV-READD-01 已載入之檔再次收到新增視同該檔變更,只送出差異

- 來源:2026-12-24.監看之資料夾移走再復原時,各檔再次收到 `add` 而沒有 `unlink`;原一律報錯而不重讀,期間之改動要到該檔下一次變更才發現.
- 規則:
  1. `runRead` 於**輪到執行時**(不是收到事件時)判定:作業為 `readInsert` 而記憶體已有該檔者改走 `readSave`,失敗時 `error` 事件之 `op` 亦為 `readSave`.佇列內其前之作業可能正是該檔之載入或移除,收到當下判定會判錯.
  2. 檔案狀態與載入當時相同者不重讀(`take`);不同者重讀並比對,內容未變者不送任何事件、不報錯;原無資料列而仍無者同(`readSave` 於舊側無資料時不經比對,須另行判定,否則送出空的 `insert`).首次載入之空檔照送一次.
  3. 移走期間被刪除之檔沒有 `unlink`,由下一次 `select()` 之核對移除並送出 `del`(R-CSV-SELECT-01);只聽事件者不會得知.
- 站點:`src/WDataSourceFromCsv.mjs` 之 `runRead`、`take`、`readSave`(盤點指令:`git grep --untracked -nE "memory\.has\(" -- src`;2026-12-25 命中 5 處:`readSave`、`runRead` 各 1,`remove` 2,`check` 1〔取從未載入之檔,與本條無關〕).
- 測試:`test/sfcsv_data.test.mjs`(`describe('a loaded file added again')`)、`test/sfcsv_disk.test.mjs`.指令:`npm test`.
