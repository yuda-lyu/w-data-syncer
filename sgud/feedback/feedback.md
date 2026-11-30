# 回饋

本檔記任務中發現之自有套件、全域技能、全域設定之調整與抽提提案(只增不改;處置結果另記一列並註明承接哪一列).回饋是紀錄與提案,實際修改走各自的通報管道.

| 日期 | 類別 | 對象 | 內容 | 依據 |
|---|---|---|---|---|
| 2026-11-30 | 自有套件 | wsemi `fsSyncFolder` 與 `fsTreeFolder` | 對「根為指向資料夾之目錄連結」處置不一:`fsSyncFolder` 允許目標根為連結而寫入指向處,`fsTreeFolder`(及 `fsIsFolder`)對同一路徑拋 `invalid fd: must be an existing folder`;使用端「同步後列舉同一資料夾」即寫得進、列不出.建議兩者擇一一致(列舉函數對使用者指定之根跟進連結,或同步亦拒收),或於 JSDoc 明載 | 實測:目錄連結作 `fdFromStorage` 時同步寫入指向處,其後 `fsTreeFolder` 拋錯(本套件 `useStorageHash` 之 `hash.json` 因而為 `[]`);`sgud/state/state.md`〈已知缺口與待辦〉 |
| 2026-11-30 | 全域技能 | `role-coder-for-test` | 建議加一則「結果物件型 API 之失敗注入」:`node:test` `mock.method(fs, 方法, …)` 只對指定路徑拋帶 `code` 之系統錯誤,可決定性測各呼叫點「失敗時中止／記錄」,不依賴權限或檔案占用;盤點時一併查「丟棄回傳值之呼叫」,不只查 `throw new Error(r.error)` | `test/sync-fs-result.test.mjs` 之 `failOn`;本套件規則帳本 R-FSRESULT-01 |
| 2026-11-30 | 自有套件 | wsemi `chkFsResult` | 以拋錯回報之函數(如 `fsTreeFolder`)要轉成固定訊息並保留系統錯誤碼時,使用端寫成 `chkFsResult({ error: err }, msg)`(借用結果物件形);建議 wsemi 於其 JSDoc 明載此用法,或提供對拋出值之版本,免各使用端自寫取 `code` | `src/syncByBuffer.mjs` 之 `fsGetFiles`;規則帳本 R-FSRESULT-01 |
| 2026-11-14 | 自有套件 | wsemi `ltdtDiffByKey` | 遇壞資料改拋錯後,使用端若要判斷「某側資料能否作為比對基準」(如本套件 `WDataSourceFromCsv.isDiffable`),只能以 `ltdtDiffByKey(ltdt, [], key)` 單側呼叫並 try/catch 取代;建議 wsemi 提供單側驗證函數(回傳布林或錯誤訊息,與 `ltdtDiffByKey` 同一份檢測規則,避免使用端各自重寫判準而與其分歧) | `src/WDataSourceFromCsv.mjs` 之 `isDiffable`;`sgud/rule/rulebook.md` R-SYNC-COMMIT-01 |
| 2026-11-14 | 自有套件 | wsemi `ltdtDiffByKey`(承接上列,syncer430b) | 上列所述 `isDiffable` 已移除,改為首次載入時 `ltdtDiffByKey([], ltdtNew, key, { withInfor: false })` 取其檢測(`src/WDataSourceFromCsv.mjs` 之 `load`);仍是以「空陣列為舊側、丟棄結果」借用比對函數作單側驗證,建議不變:wsemi 提供單側驗證函數(同一份檢測規則),使用端可明確表達意圖 | `src/WDataSourceFromCsv.mjs` 之 `load`;`sgud/rule/rulebook.md` R-SYNC-COMMIT-01 |
| 2026-11-14 | 自有套件 | w-data-csv `parseCsv` | 空行解析為 `{}`、只有逗號之行為各欄空字串、只有空白之行僅帶第一欄(缺欄),使用端須自行剔除;建議提供選項(如 `skipEmptyRows`)於解析時剔除全空列,免各使用端重複實作空列判準 | 實測 `./tmp/syncer430/probe-csv.mjs` 輸出(空行→`{}`、`,`→`{"time":"","value":""}`、空白行→`{"time":"   "}`);`sgud/rule/rulebook.md` R-CSV-BLANKROW-01 |
| 2026-11-14 | 自有套件 | w-data-syncer 本身(`WDataSourceFromCsv` 錯誤呈現) | `readInsert`/`readSave`/`remove` 之 `.catch` 僅 `console.log`,使用端與上層 `WDataSyncer` 收不到比對錯誤;測試亦須暫時攔截 `console.log` 才有同步點.建議改為發送 `error` 事件(對外呈現方式變更,須裁示) | `src/WDataSourceFromCsv.mjs` 之 watcher `.catch`;`test/sfcsv_rows.test.mjs` 之 `console.log` 攔截 |
| 2026-11-12 | 全域技能 | 新增「變異驗證」技能(暫名 `role-coder-for-mutation`) | 「把每個呼叫點改回舊寫法/過嚴/回顯值,確認新測試轉紅」已是 `role-coder-for-test` §1 第 6 條與完成判準之要求,各套件每輪都重寫同樣的變異腳本(複製 `src`+`test` 到 `./tmp/…/<id>/`、恰好出現一次之字串取代、以絕對路徑 mocha 在副本 cwd 跑、`--exit`、彙整擊殺/存活),且「取代不到即判無效」「被殺者須看是哪個斷言殺的」「被殺之變異讓 mocha 不結束」等陷阱反覆踩。建議抽提為含可複用腳本範本之技能 | 本套件 `sgud/exp/experience.md`〈非陣列舊側資料中止本輪〉末條與〈`syncByBuffer` 配對清理…〉變異副本條:兩輪各自重寫 |
