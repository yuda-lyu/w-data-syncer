# 規則帳本:同步之比對與提交

本檔為 `rulebook.md` 之分冊(2026-12-26 起,只搬移),總說明與〈分冊索引〉見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依〈分冊索引〉找到所在之檔.

## R-SYNC-NONARRAY-01 比對前之「舊側」資料與來源清單須為陣列,非陣列中止本輪,不視同空陣列

- 來源:wsemi `ltdtDiffByKey` 對非陣列亦非物件之輸入改回空結果(wsemi 下一版,2026-11-12);原則:自有套件不留相容路徑、品質優先,不把非陣列視同 `[]`.
- 規則:凡以 `ltdtDiffByKey` 比對之「舊側」資料,來自外部(目標端 `select()` 回傳值、磁碟快取檔)者,於比對前須確認為陣列(`isarr`,空陣列合法=尚無資料);非陣列時**記錄錯誤事件並中止本輪**,訊息為固定文字、不帶輸入值,不改寫任何持久狀態(目標端、快取檔).不得放行(放行後 `sortBy` 或舊版 `ltdtDiffByKey` 會將其當成空陣列,來源全數被當成新增;新版 `ltdtDiffByKey` 則回空結果而靜默不同步,同時快取被覆寫).
- 來源清單(2026-12-24 ds1533):`by-1to1`、`by-nto1` 之 `funGetVfpsSrc` 回傳值亦須為陣列,由 `_syncKit.mjs` 之 `chkSrcFiles` 於計算 hash 之前檢查,非陣列以 `invalid funGetVfpsSrc result: must be an array` 中止.改前 `{}` 經逐項處理函數成為空清單,已同步之檔案全數刪除.各項之檢查(陣列之洞、`null`、沒有 `path`)見 R-SRC-ITEM-01.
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

## R-SYNC-COMMIT-01 記憶體只存可比對之資料;比對(與轉換)全部成功後才提交狀態,比對失敗時狀態維持舊值,修正後之變更不遺失

- 來源:wsemi 1.9.60 起 `ltdtDiffByKey` 對壞資料拋錯;原 `WDataSourceFromCsv.readSave` 於比對前先 `memory.set` 新資料,比對拋錯時錯誤僅被 `.catch` 以 `console.log` 呈現而記憶體已是新資料 ⇒ 該次變更永遠不會送出(且下一次比對之舊側即為壞資料,再拋錯,再遺失一次).主控裁定(2026-11-14,syncer430b):不採「舊側壞時以新資料重建基準」(壞資料已先以 `insert` 送到下游而污染下游),改為從源頭維持「記憶體只存可比對之資料」.
- 規則(不變量):凡「以前次狀態為基準比對本次輸入,並於比對後提交本次輸入為新基準」者,①**進入基準之資料先驗證**:不經比對即進入基準之路徑(首次載入、舊側無資料之存檔)須先以與 `ltdtDiffByKey` 相同之規則驗證新資料,不符則不寫入基準、不 `emit`(壞資料不進記憶體、不送到下游),錯誤照現行管道;其後基準必為可比對,故比對拋錯時錯誤必在新側;②**先比對、(含送出前之轉換)全部成功後才提交新基準**,任一步拋錯時基準維持舊值(提交與送出事件之間不得再有可拋錯之步驟);③比對失敗不得靜默(經 `reportErr`,見 R-CSV-ERROR-01);④基準無該檔(首次載入失敗)為正常狀態:其後之存檔視同首次載入(驗證通過即 `insert` 送出全部),刪除該檔不報錯(無資料可送 `del`).
- 規則(2026-12-24 ds1533 增):⑤**逐檔處理者逐檔提交**:`by-1to1` 之快取於處理成功後,成功之新增與修改寫新 hash、成功之刪除移除;失敗者留有未完成之標記,使下一輪只重做失敗者(標記與寫入時點見 R-CACHE-UNDONE-01).無任何差異(只有順序不同)者照寫.順序依來源清單,刪除失敗者接在最後.`by-nto1` 為整批處理,成敗也以整批計.⑥**結果與事件只列已成功者**:`add`、`modify`、`remove` 與 `b` 依實際成功者而定.⑦**有檔案尚未載入時 `select()` 拒絕**:`WDataSourceFromCsv` 以 `fails` 記下最近一次載入失敗之檔;存在而記憶體內無可用資料者,`select()` 以 `failed to select: some csv files are not loaded` 拒絕(核對磁碟之規則見 R-CSV-SELECT-01),否則下游會把該檔之各列當成已刪除;載入成功或檔案刪除即移除,且先於送出事件.已載入過而後來內容改壞者,`select()` 照回上一份有效內容;已載入過而後來讀不到(占用、無權)者拒絕,因無從得知現況.
- 實作:首次載入共用 `load(fn, ltdtNew)`(驗證 `ltdtDiffByKey([], ltdtNew, key)`→轉換(結果須為陣列)→`memory.set`→`emit insert`),`readInsert` 與 `readSave` 之舊側無資料(含記憶體無此檔)皆呼叫之.驗證之寫法擇簡:直接以空陣列為舊側呼叫 `ltdtDiffByKey` 取其檢測(結果不用),不另抽驗證函數、不自寫與其重複之判準(判準隨 wsemi 一致);只有 `load` 一處呼叫,故不包成具名輔助.
- 站點全集與判準(盤點指令:`git grep -n "ltdtDiffByKey(" -- src`):

| 站點 | 持有之跨輪狀態 | 判準 |
|---|---|---|
| `src/WDataSourceFromCsv.mjs` `readSave`(有舊資料) | 記憶體 `memory`(各檔之 `ltdt`、`ltdtFmt`) | 已套:比對 → 轉換(只一次,R-CSV-CONVERT-01)→ `memory.set` → `emit`;比對或轉換拋錯時記憶體維持舊值並拋錯(舊值必可比對,見不變量) |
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
  3. 已落地之條件:`insert` 為重讀結果有該主鍵;`del` 為沒有該主鍵;`save` 為有該主鍵,且該列與寫入前不同,或來源列之每個欄位(值非 `undefined`)都已在目標列.寫入前之列須於寫入前以 wsemi `cloneData` 複製(目標可能回傳其內部物件之參照;其中之位元組值與型別陣列亦須為複本);主鍵以自有欄位字面取值,不以路徑語法.
  4. 結果與事件只列已落地者;未拒絕而有列未落地者,該步驟記一則錯誤(固定訊息 `failed to insert: some rows are not in the target`、`failed to save: some rows in the target are unchanged`、`failed to delete: some rows are still in the target`,附 `keys`、`num`、`numFail`,目標回傳值內有 `err` 者另附).因前面步驟 reject 而沒有執行之步驟,其各列不列入結果,也不另記錯誤.
  5. 重讀失敗(reject 或非陣列)記 `syncByOrm-confirm`;已 resolve 之步驟視為已落地而照發事件(寧可下一輪重發,不可遺失),reject 之步驟視為未落地.
  6. **未完成之刪除**:`ksDelWait`(`Set`,`WDataSyncer` 每個同步器各持一份,經 `syncByOrm` 之內部參數傳入)記下已決定刪除而尚未刪掉之主鍵.筆數檢查為:來源筆數 <(目標筆數 − 目標內屬 `ksDelWait` 且不在來源之列數)才整輪略過;這些列於決定刪除之當輪已通過筆數檢查.完成比對之輪重設為本輪應刪除而未落地者(重讀失敗者全部列入;無異動之輪即為清空);整輪略過或寫入前失敗之輪不動它.
  7. 限制:`ksDelWait` 只在記憶體內,行程於新增之後、刪除之前結束者,重啟後可能每輪略過;目標之 `save` 為合併式而來源移除欄位者,目標保留舊值而該列每輪重寫,不報錯(README 列為限制).
- 不採:逐筆解讀 `ok`、`nInserted` 等(攔不到未命中與無回傳值);改為先刪除再新增(更換主鍵之列會有一段時間兩者都不在目標).
- 站點全集(盤點指令:`git grep --untracked -nE "tar\.(select|insert|save|del)\(|ksDelWait" -- src`):`src/syncByOrm.mjs` 為唯一寫入站點,`tar.select()` 2 處(寫入前、寫入後),`tar.insert`、`tar.save`、`tar.del` 各 1 處(`steps`);`src/WDataSyncer.mjs` 建立並傳入 `ksDelWait`.
- 測試:`test/sync-orm-confirm.test.mjs`.指令:`npm test`.
- 附記(原 DS7):`syncByOrm` 之 `kp`/`haskey` 為未被讀取之區域變數,本輪改寫該段時一併移除,無行為變更.

## R-SYNC-LOCK-01 前一輪未結束之觸發一律略過並發 `warn`;收尾先解鎖

- 來源:2026-12-24 ds1533.
- 規則:
  1. 前一輪未結束時,每次觸發以同一物件呼叫 `srLog.info` 並發 `warn` 事件:`{ event: 'compareAndSync', msg: 'previous round is still running, skip', round, numSkip, timeRun }`(`round` 為執行中之輪;`numSkip` 為該輪起已略過之次數,下一輪由 1 起算;`timeRun` 為已執行之毫秒數).trace 之 `tick`(`locked: true`)照發.
  2. 不設逾時、不自動釋放鎖:使用端函數仍在執行時放行下一輪,等於兩輪同時寫同一目標.使用端函數與等待型事件之回覆須自帶時限(JSDoc、README).
  3. 收尾(`finally`)先解鎖與釋放狀態資料夾,再寫完成紀錄與 trace.
  4. 於觀察回調或紀錄之函數內呼叫 `clear()` 者之處置見 R-SYNCER-CLEAR-01.
- 站點:`src/WDataSyncer.mjs` 之 `setInterval` 回呼(盤點指令:`git grep --untracked -nE "\block\b" -- src`,程式行皆在該檔).
- 測試:`test/syncer_state.test.mjs`(`describe('a round still running')`、`should unlock before writing the done record`).指令:`npm test`.
