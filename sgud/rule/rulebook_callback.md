# 規則帳本:選項、事件、回呼與日誌

本檔為 `rulebook.md` 之分冊(2026-12-26 起,只搬移),總說明與〈分冊索引〉見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依〈分冊索引〉找到所在之檔.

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
  10. `WDataSourceFromCsv` 之 `converter`、`onTrace` 以 `rd(…, isfun, …)` 讀取(2026-12-25),只讀自有屬性,不是函數者取預設(原樣回傳;無回調).其餘見規則 12.
  11. **`WDataSyncer` 於呼叫當下讀取 `opt` 一次**(`rd.rest()`,自有鍵之快照;2026-12-29 dy1783,外審 A4、D5),各輪只用此份:其後修改 `opt` 不生效.改前各輪重讀,一輪之中或各輪之間之資料夾、主鍵可能不一致.`src`、`tar`、`srLog` 仍為使用端之物件,其函數於使用時才取.交給 `funGetFiles` 之第 2 引數仍為使用端自己之 `opt`,套件不再讀取.
  12. **使用端函數與物件型選項**(`funGetFiles`、`funProcGetFilesBefore`、`funProcGetFilesAfter`、`funSyncStorage`、`funGetVfpsSrc`、`funProc`、`funRemove`、`funPreEnd`、`src`、`tar`)以 `rd.strictRaw(鍵)` 讀取(2026-12-29 dy1783):只讀自有屬性;讀取拋錯者以 `invalid opt.<鍵>: must be a readable value` 使該輪失敗,不當成未給(當成未給會改用預設之同步方式).種類不符者之處置不變(R-USERFUN-01).`srLog`、`onTrace` 以 `rd.read` 讀取,讀不到者視為未給(`onTrace` 之例外註明於 README 與 JSDoc:觀察回調不影響同步,不因其讀不到而使每輪失敗).
  13. **`opt` 給了而不是一般物件者,四種模式一律每輪失敗**(2026-12-29 dy1783,外審 B4;dspec〈輸入參數之檢測機制〉V4 丙):`WDataSyncer` 於每輪開始時 `rd.assertOpt()`,以 `invalid opt: must be a readable object` 發 `error` 事件,不呼叫任何回呼、不建立資料夾.改前 `by-orm` 照常以其 `src`、`tar` 執行而 `key` 為預設.
  14. **拒絕之訊息**依 V19(2026-12-29 dy1783,外審 B6):`invalid mode: must be one of 'by-orm', 'by-buffer', 'by-1to1', 'by-nto1'`、`invalid opt.funGetFiles: must be a function`、`invalid funSyncStorage result: must be a boolean`.盤點:`git grep --untracked -nE "new (Type)?Error\(" -- src`,各則為 `invalid <名稱>: must …` 或固定之 `failed to …`;刻意不改者三則:`<回呼名> is not a function`(同直接呼叫之訊息,R-USERFUN-01 規則 2)、`too many rounds within the same millisecond`、`state folders are in use by another syncer in this process`(皆為執行時之狀態,不是輸入不符).
- 站點全集(盤點指令:`git grep --untracked -nE "\brd(\.[a-zA-Z]+)?\(" -- src`;2026-12-29 實跑命中 39 處:`WDataSyncer.mjs` 11、`WDataSourceFromCsv.mjs` 4、`syncByOrm.mjs` 1、`syncBy1To1.mjs` 8、`syncByNTo1.mjs` 4、`syncByBuffer.mjs` 11,與下表相符〔另有 `rd.rest()`、`rd.assertOpt()` 各 1〕;`getOptReader(` 取得讀取器於 7 檔各一次.`git grep --untracked -nE "\bget\(opt\b" -- src` 為 0:不經讀取器而讀 `opt` 者沒有):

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
| `src`、`tar`、`funGetFiles` | `WDataSyncer.mjs` | `rd.strictRaw` | 讀不到者該輪失敗(規則 12) |
| `onTrace` | `WDataSyncer.mjs` | `rd.read` 後經 wsemi `getTrace` | 無回調 |
| `funGetVfpsSrc`、`funProc`、`funRemove`、`funPreEnd` | `syncBy1To1.mjs`(4)、`syncByNTo1.mjs`(前 2) | `rd.strictRaw` | 同上 |
| `funProcGetFilesBefore`、`funProcGetFilesAfter`、`funSyncStorage` | `syncByBuffer.mjs` | `rd.strictRaw` | 同上;不是函數者視為未給 |
| `srLog` | `_syncKit.mjs` 之 `getSrLog`(另一讀取器) | `getOptReader(…).read` | 不記錄 |

- `nonBlank` 之盤點指令:`git grep --untracked -nE "strictPath\(" -- src`;2026-12-24 命中 8 處,皆帶 `{ nonBlank: true }`.
- `opt` 須為一般物件:給了類別實例、`Object.create(設定)`、陣列者,每輪皆拒絕(`invalid opt: must be a readable object`,規則 13);其 `timeInterval`、等待旗標取預設.JSDoc 與 README 註明.
- 測試(規則 11～14):`test/syncer_opt_snapshot.test.mjs`(呼叫後修改資料夾、主鍵、`src`、`srLog` 等不生效;各鍵只讀一次;不讀原型鏈;類別實例、`Object.create`、陣列、已撤銷之 Proxy × 四種模式;讀不到之函數;`mode` 之訊息不帶輸入值).
- 測試(規則 10):`test/sfcsv_heads.test.mjs`(`describe('converter and onTrace read only the own property of opt')`).
- 測試(規則 6~9,2026-12-24):`test/sync-path-opt.test.mjs`(各路徑鍵之無效值〔含純空白、全形空白、含純空白之一段〕、未建立任何夾、既有內容不變、預設值、`useStorageHash` 非 `true` 時不讀、`fdSrcStorage` 不存在)、`test/sync-empty-source.test.mjs`(`describe('opt.allowEmptySource')`).
- 測試:`test/sync-opt-read.test.mjs`(`timeInterval` 以假時鐘/計數驗預設值之採用,不實際等待;`numKeep` 之有效與無效值;五個旗標與 `key` 之原型鏈污染案,污染後以 `delete` 還原)、`test/sfcsv_heads.test.mjs` DS18(`key` 只讀自身屬性;未給或無效時以預設 `time` 檢查同檔內重複之鍵);`test/sync-opt-warn.test.mjs`(`opt.debug: true` 時無效值之警告文字逐字釘住,含 tag `w-data-syncer <函數名>`、`must be <描述>`、`using default <預設>`:`timeInterval`、五個旗標、`syncByOrm` 與 `WDataSourceFromCsv` 之 `key`、`numKeep`、`useStorageHash`).指令:`npm test`.

## R-SRLOG-01 日誌函數之取得經單一實作 `getSrLog`,呼叫時保留 `srLog` 為接收者,其失敗不影響同步

- 來源:2026-12-22 ds1055 修正輪 DS3(原五處各自複製 `srLogInfo`/`srLogError` 包裝).
- 規則:
  1. `WDataSyncer`、`syncByOrm`、`syncBy1To1`、`syncByNTo1`、`syncByBuffer` 以 `getSrLog(opt)`(`src/_syncKit.mjs`;只讀 `opt` 之自有屬性,2026-12-29)取得 `{ srLogInfo, srLogError }`,不自寫包裝.`info`、`error` 於**每次使用時才取得並判斷**(js1982),以 `srLog` 為接收者呼叫(使 `srLog` 為類別實例或依賴 `this` 之物件時可用);不於建立時判斷或取出,故呼叫同步函數之後才設定、更換者照樣採用,`WDataSyncer` 自身與各同步函數之紀錄一致.`srLog` 未給,或當下不是函數者,該次不記錄.
  2. **隔離**(2026-12-24 ds1533):取得函數與呼叫以 `callUserFun` 包覆,取得時拋錯(存取器)、同步拋錯與回傳之 Promise 被 reject 皆忽略.改前 `srLog.info` 於該輪收尾時拋錯會使鎖不解除,其後不再同步.
  3. **錯誤紀錄之欄位**(2026-12-24 ds1533):帶外來錯誤者一律展開 `getErrFields(err)`,得 `msg`(經 `getErrorMessage` 與 `maskDiagText`)與 `code`(為非空字串者,亦遮憑證;讀取拋錯者不附).盤點:`git grep --untracked -nE "srLogError\(" -- src`,2026-12-25 命中 15 處,其中 13 處展開 `getErrFields`(其與 `WDataSourceFromCsv` 之 `fail` 共用 `getErrText`),其餘 2 處為固定文字(`syncByOrm` 之 `tar.select` 非陣列、未落地者〔另附之 `err` 亦經 `getErrFields`〕).
- 站點全集(盤點指令:`git grep --untracked -nE "getSrLog\(" -- src`;2026-12-24 命中 6 處:`_syncKit.mjs` 之定義與 5 個呼叫站點〔`WDataSyncer.mjs`、`syncByOrm.mjs`、`syncBy1To1.mjs`、`syncByNTo1.mjs`、`syncByBuffer.mjs` 各 1〕;`git grep --untracked -nE "get\(srLog|srLog\[" -- src` 只命中 `_syncKit.mjs` 1 處,其餘檔不自行取用 `srLog`).
- 測試:`test/sync-srlog.test.mjs`(四個同步函數各 2 案:以類別實作之 log 器〔方法內用 `this`〕可用且無 error 紀錄、`srLog` 未給/`info` 與 `error` 非函數/只給 `error` 時不拋錯,呼叫之後才設定 `info` 者照收,函數讀取即拋錯者不影響同步;另 `WDataSyncer` 驗 `info` 與 `error` 皆以方法呼叫,與呼叫之後才設定、更換者 3 案);`test/sync-proc-log.test.mjs`(三個同步函數各輪之 `proc` 開始紀錄 `{ event: 'proc', msg: 'start...', time }` 與完成紀錄 `{ event: 'proc', msg: 'done', time, timeSpent: '<整秒>s' }` 之欄位與值〔以假時鐘凍結,`timeSpent` 為整秒捨去〕、`secSince` 之 0/999/1000/1999/2000/2999 ms 邊界、`by-1to1` 之 `fdSrcStorage` 非資料夾者之紀錄).指令:`npm test`.
- 測試(規則 2、3):`test/syncer_state.test.mjs`(`describe('srLog that fails')`:四種模式 × 同步拋錯與回傳被拒之 Promise,同步照常、無 unhandledRejection、先解鎖再寫完成紀錄)、`test/sync-err-fields.test.mjs`(每一錯誤紀錄站點 × 訊息與 `code` 含憑證、數字、空字串、讀取拋錯).
