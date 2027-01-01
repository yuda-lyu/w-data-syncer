# 規則帳本:儲存區、快取與狀態資料夾

本檔為 `rulebook.md` 之分冊(2026-12-26 起,只搬移),總說明與〈分冊索引〉見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依〈分冊索引〉找到所在之檔.

## R-BUF-HIST-01 `by-buffer` 之下載歷史名稱每輪唯一,且字典序等於輪序

- 規則:`syncByBuffer` 每輪之歷史資料夾(`fdFromStorageTempHists/<名>`)與完成狀態檔(`fdFromStorageTempHistStates/<名>`)共用一個名稱,名稱須①每輪唯一(不因同一秒或同一毫秒內多輪而撞名、共用資料夾);②依字典序排序恆等於產生順序(`numKeep` 淘汰最舊者、同名檔取最新版皆依 `sortBy(name)`);③不沿用任何現存之歷史資料夾名或完成狀態檔名.實作:`src/syncByBuffer.mjs` 之 `genHistName`——20 碼數字,17 碼毫秒時間戳(wsemi `nowms2strp`)+3 碼序號;序號取「同一毫秒內已用最大序號(取自歷史資料夾與完成狀態檔兩處之名稱)加 1」,不回收已刪除者;同一毫秒內用盡 1000 個序號時該輪拋錯 `too many rounds within the same millisecond`,不沿用名稱.對外行為變化記於 README〈Breaking changes〉.
- 配對清理(2026-10-31 改為名稱集合比對;2026-12-29 起只計名稱為歷史名稱者,R-BUF-HIST-02 規則 4):每輪完成後,以名稱集合逐一對應歷史資料夾與完成狀態檔——無完成狀態檔之資料夾(下載未完成)與無資料夾之完成狀態檔皆刪除,不依兩者數量差判斷(舊制以 `n < nn`、`n > nn` 判斷,數量相同而集合不同時不清理,未完成資料夾之檔案進入儲存區;數量不同時只清一側,且 `numKeep` 以清理前之資料夾數計,完整之輪被提早淘汰);其後 `numKeep` 只計完整之輪(`n` 取清理後).對外行為變化記於 README〈Breaking changes〉.
- 紀錄(2026-12-24 ds1533):`proc-numKeep-fromStorageTempHists` 之完成紀錄,`numBefore` 為清理後之完整輪數,`numEvicted` 為淘汰輪數,`numAfter` 為保留輪數(`numBefore - numEvicted`).改前 `numAfter` 誤為淘汰輪數.測試:`test/sync-path-opt.test.mjs`(`should log the numbers of rounds before, evicted and after`).
- 檔名對照(2026-12-24 ds1533):保留各輪之檔案以 `Map`(`kpFile`)依檔名合併,不用一般物件,否則名為 `__proto__` 之檔遺漏.測試同檔(`should sync files whose names are Object.prototype keys`).
- 已知限制:系統時鐘倒退(新毫秒時間戳小於現存名稱)時不補償,新名稱會排在較舊位置.
- 序號取值(2026-12-29 dy1783 起):只有名稱為歷史名稱(`isHistName`,R-BUF-HIST-02 規則 4)且以該毫秒起首者,其第 18 碼起參與「最大序號加 1」;其他尾碼(`abc`、`0x5`、`1.5`、`x12`、`-12`、科學記號超過上限之 `5e9` 等)不參與,不使序號變成 `NaN` 或超過 1000 而誤拋 `too many rounds`;測試見 `test/sync-cache-file.test.mjs`(`should ignore a name whose tail is not a sequence number`,6 種尾碼).
- 站點全集(盤點指令:`git grep -n "now2strp\|nowms2strp\|genHistName" -- src`):`src/syncByBuffer.mjs` 之 `fdn`(唯一站點;`WDataSyncer.mjs` 之 `by-buffer` 只轉呼叫).
- 測試:`test/sync-buffer-hist.test.mjs`(同一毫秒多輪各有獨立資料夾與狀態檔、命名格式與序號遞增、`numKeep` 保留最新而非最舊、換毫秒序號歸零且跨秒名稱序等於輪序、第 10 輪起序號補零不亂序、同一毫秒超過 1000 輪拋錯、失敗輪之半成品不混入後續輪、不沿用殘存狀態檔名、升版前 14 碼舊名稱先被淘汰、真實時鐘連跑 5 輪).以 `node:test` 之 `mock.timers`(只 mock `Date`)凍結時鐘以決定性製造同一毫秒.變異(`src` 副本,2026-10-31):M1 退回秒級命名、M2 只有毫秒無序號、M3 序號取首個空位、M4 序號忽略完成狀態檔、M5 序號不補零、M6 無溢位防護、M7 序號不比對毫秒前綴、M8 序號取最後者而非最大者——皆被擊殺.指令:`npm test`.
- 測試(配對清理):`test/sync-buffer-hist.test.mjs` 之 `describe('pairing cleanup by name set')`(7 案:數量相等而集合不同、保留完整舊輪只清不完整者、資料夾多於狀態檔、狀態檔多於資料夾、不完整夾不得使完整輪被提早淘汰、混入不完整者時 `numKeep` 保留最新完整輪、完整配對不受影響;每案另斷言 `srLog.error` 無紀錄,即沿用含已刪者之舊清單不會走到不存在之資料夾).seed 以 14 碼舊名稱預先建立資料夾與狀態檔,排序上早於新名稱.變異與結果見該輪報告(2026-10-31,變異副本與工具為暫存、用畢即清;新測試全擊殺,動工前測試對還原整檔、`numKeep` 取清理前、清理後不更新清單、數量差閘門四項存活):還原整檔、不刪未完成資料夾、不刪孤立狀態檔、`numKeep` 取清理前資料夾數、清理後不更新清單、數量差閘門、資料夾比對錯用自身集合.

## R-BUF-HIST-02 保留輪數內之歷史夾不是資料夾或無法讀取者中止該輪,儲存區不動

- 來源:2026-12-25.原略過該輪而只記錄,只存在於該輪之檔即自儲存區被移除.
- 規則:
  1. 合併保留各輪之檔案時,各歷史夾以 `fsGetFiles(路徑, 'failed to read history folder')` 列舉;不是資料夾(已換成連結、懸空連結等)或無法讀取者以該固定訊息拋錯(不含路徑,系統錯誤碼設於 `code`),先於清空暫存區與同步儲存區,故儲存區不變.
  2. 歷史區內之項目不是資料夾而有同名完成狀態檔者,視為該輪仍在(列入配對與 `numKeep`),不當成「無資料夾之完成狀態檔」而刪除其狀態檔:否則該輪靜默消失,結果同上.
  3. 逾保留輪數者照配對清理之規則刪除(刪除失敗只記錄),不使該輪失敗;故長期無法恢復者於保留輪數用盡後自行解除.其完成狀態檔於該輪即已刪除,故名稱為歷史名稱(`isHistName`)而不是資料夾者一律列入,使其後每輪再試刪除,與資料夾者相同.
  4. **歷史區與完成狀態區內,名稱不是歷史名稱者不屬本套件**(2026-12-29 dy1783,外審 E2),不論檔案或資料夾皆不計入輪數、不刪除、不記錄.改前沒有完成狀態檔之資料夾與沒有資料夾之完成狀態檔不看名稱即刪除.判定只有一個函數 `isHistName`,供取序號、列舉兩區共用:日曆上存在之日期(wsemi `isday`:月 01～12,日不超過該月之天數,2 月 29 日只限閏年;js1982)與有效之時刻(時 00～23、分秒 00～59)共 14 碼,其後無字元(較早版本,只到秒)或接 6 碼(3 碼毫秒、3 碼序號).
     - 名稱符合而非本套件所建者分不出來,照本套件之項目處置:JSDoc、README 註明這兩個資料夾不放其他東西.
     - 完成狀態區內名稱符合而為資料夾者不當成完成狀態檔,亦不刪除.
  5. **刪除前確認所在之資料夾**(2026-12-29 dy1783):項目之上層之實際位置須為該輪開始時兩區之一,否則不刪而記錄錯誤.一輪之中上層換成連結者,其內可能為他人之檔案.
- 站點:`src/syncByBuffer.mjs`(盤點指令:`git grep --untracked -nE "isHistName\(|fsGetFiles\(|kpState" -- src`;2026-12-29 命中程式 9 處:`isHistName(` 為定義 1、取序號 1、兩區之列舉各 1;凡刪除皆經 `delHist`,盤點 `git grep --untracked -n "delHist(fs" -- src` 命中 4 處).
- 測試:`test/sync-fs-result.test.mjs`(`describe('by-buffer: a kept history folder that is not a folder or cannot be read')`:連結、目標不存在之連結、無法讀取;恢復後照常;逾保留輪數者只記錄,每輪再試而換回資料夾後即刪除;無關之檔案不動;`WDataSyncer` 恰一則 `error`)、`test/sync-buffer-hist-names.test.mjs`(規則 4、5:各種不符之名稱〔含日曆上不存在之日期〕 × 檔案與資料夾 × 兩區,皆不刪不記;14 碼與 20 碼者照常配對與淘汰;上層於該輪中換成連結者不刪).指令:`npm test`.

## R-BUF-WINNAME-01 Windows 上無法使用之檔名,略過並記錄,不中止本輪

- 來源:2027-01-01 dp2096.檔名為保留裝置名(不帶副檔名,如 `CON`)或以點、空白結尾者,其他程式無法開啟或刪除,`fsCopyFile` 拒絕寫出.改前該輪與其後各輪皆失敗,直到該輪逾 `numKeep`,其間同一來源之其他檔都不同步.
- 規則:
  1. `by-buffer` 於列入 `kpFile` 之前以 wsemi `chkPath(name, 'name', { winName: true })` 判定,不合者略過,其餘照常同步;不改以他名寫出.判定與 `fsCopyFile` 之拒收須恰同(多略過者漏同步,少略過者中止本輪),測試以逐名實測比對.非 Windows 不判定.
  2. 每輪每個檔名記一次 `srLog.error`:`{ event: 'proc-kpFile-fromStorageTempHists', name, msg: 'skip, the file name cannot be used on Windows' }`,不發 `error` 事件,該輪之 `ok` 不變.
  3. 略過後已無其他檔者,視同下載結果為空(R-SYNC-EMPTY-01):儲存區已有檔而未給 `allowEmptySource: true` 者該輪失敗,儲存區不變.
  4. 儲存區內既有之同名檔(舊版所寫)視為來源已沒有而刪除.
- 站點全集:`src/syncByBuffer.mjs` 組 `kpFile` 之處(盤點:`git grep --untracked -n "winName" -- src` 命中 1 處).`by-1to1`、`by-nto1` 刻意不套:不寫出檔案,檔名原樣交給回呼,由回呼略過或改名.檔名含冒號者在 Windows 上成為另一檔之資料流,資料夾列舉不出,不在本規則.
- 測試:`test/sync-fs-result.test.mjs`(三種檔名、略過後無檔、與 `fsCopyFile` 逐名比對).

## R-FSRESULT-01 wsemi 檔案函數之結果物件須檢查

- 規則:wsemi 之檔案函數失敗時回傳 `{ error }` 而不拋錯,呼叫點依該步之性質二擇一,不丟棄結果,不自寫 `if (r.error) throw`:
  - ①**失敗即中止**(其後步驟以該操作成功為前提):`chkFsResult(r, 固定訊息)`(wsemi 1.9.86 起;`package.json` 下限 `^1.9.87`).訊息為固定文字 `failed to <動作> <對象>`,不帶路徑與原錯誤訊息;系統錯誤碼在拋出之 `error.code`(wsemi 1.9.128 起「狀態不合」者亦有 `code`〔`ENOTDIR`、`EISDIR`、`EINVAL`、`ENOENT`〕,只有引數無效之說明字串沒有).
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
| `syncByBuffer.mjs` 暫存區複製 | `fsCopyFile` | 已套①(Windows 上無法使用之檔名於列入前即略過,不到此處;R-BUF-WINNAME-01) | `failed to copy file to fdFromStorageTemp` |
| `syncByBuffer.mjs` 配對清理與 `numKeep` 清理(共 4 處) | `fsDeleteFolder`、`fsDeleteFile` | 已套②(`delHist`;懸空連結自 wsemi 1.9.86 起回 error;指向資料夾之連結亦回 error,不跟進) | `failed to delete history folder`、`failed to delete completion state file` |
| `sync*.mjs` 各資料夾之建立(盤點 `git grep --untracked -n "ensureFolder(" -- src`:`syncBy1To1.mjs` 2 處、`syncByNTo1.mjs` 1 處、`syncByBuffer.mjs` 2 處〔各選項夾共用一個迴圈;本輪下載夾〕) | `ensureFolder`(`fsCreateFolder` 加 `followLink: true`) | 已套①(2026-12-22 ds1055,原為「刻意不套」):以 `followLink: true` 使指向資料夾之連結視為已存在(原不套之理由:hash 區為目錄連結時建立回 error 而讀寫可用,加檢查會拒收該配置——以 `followLink` 解決,配置不被拒收);路徑為檔案、懸空連結、上層無法建立、無權限或讀不到狀態(wsemi 1.9.128 起)者失敗.`by-1to1`/`by-nto1` 置於既有 `try` 內(失敗記 `event: 'proc'`、`bErr: true`,不呼叫任何使用端函數);`by-buffer` 拋錯(reject) | `failed to create fdFromStorageTempHash`、`failed to create fdSelfStorage`、`failed to create fdFromStorageTempHists`、`failed to create fdFromStorageTempHistStates`、`failed to create fdFromStorageTemp`、`failed to create fdFromStorage`、`failed to create fdFromStorageHash`、`failed to create download folder` |
| `_syncKit.mjs` `resolveFolders`(各 `sync*.mjs` 建立資料夾之後各呼叫一次) | `fsGetEntryKind`、`fsRealPath` | 已套①(R-FD-LINK-01;實際位置取不到者以 V19 之訊息拒絕) | `failed to create <選項鍵名>` |

- 回傳 Promise 之 `fsSyncFolder`、`fsGetFileBasicHash` 以 reject 呈現,不屬本規則.
- 路徑內外與重疊判定:重疊一律經 `chkFoldersSeparate`(R-FD-SEPARATE-01),不自寫分段或字串前綴比對.盤點:`git grep --untracked -nE "startsWith\(|path\.relative\(|isAbsolute\(" -- src` 命中 5 處(2027-01-01),皆非路徑內外之判定(`genHistName` 之名稱前綴比對;`parseHash` 之標記;`WDataSourceFromCsv` 以相對路徑為各檔之鍵 1、比對檔案內容 2).不同同步器間之重疊見 R-FD-OWNER-01.
- 測試:`test/sync-fs-result.test.mjs`(各站點之固定訊息與 `code`、無系統錯誤碼時不設 `code`、中止時儲存區與快取不變、之後各輪回復;清理刪除之記錄與重試、目錄連結與懸空連結;原子寫入之故障改於 hash 資料夾下之暫存檔寫入呼叫注入).故障以 `node:test` 之 `mock.method(fs, …)` 於指定路徑拋出(wsemi 經同一個 `fs` 物件呼叫).`test/sync-cache-file.test.mjs`(2026-12-22 ds1055:資料夾建立失敗各站〔1to1/nto1 檔占位與 `mkdirSync` EPERM/無 code、順序、buffer 5 個選項夾與本輪下載夾〕、指向資料夾之連結視為已存在、原子寫入〔不縮排之同位元組、無暫存殘留、中途失敗原檔完整、改名失敗〕、BOM、解析失敗之固定訊息與流程).指令:`npm test`.

## R-STORAGEHASH-01 `by-buffer` 之儲存區 hash 清單與儲存區實際內容一致,清單改變必回報

- 規則(`useStorageHash` 為 true):
  1. `hash.json` 列儲存區第 1 層各檔案之 `{ id, hash(md5) }`.
  2. 每輪同步後計算實際內容並與 `hash.json` 所載比對(2026-12-29 起兩邊先依 `id` 之碼元順序排序,`isSameHashs`:列舉之順序不算異動;所載不是清單者為不同;寫出之順序不變,既有檔照常讀得):`b` 為「同步回傳值」或「兩者不同」,`b` 為真即重寫.故同步改動儲存區後任一步失敗(寫入、列舉、雜湊、行程中斷)者,下一輪由差異回報(`WDataSyncer` 發 `change-all`).寫入失敗之該輪仍拋錯.
  3. `hash.json` 不存在者(`fsGetEntryKind` 為 `none`;取不到狀態者不算,該輪於同步前以 `failed to read storage hash` 失敗,否則以現況重建會使之前之輪尚未回報之異動不再回報)於**同步前**以儲存區現況建立,作為比對基準(首次寫入失敗亦比得出;僅啟用本選項或清單被移除時不因此回報);建立失敗即中止本輪而不同步.
  4. `hash.json` 內容無法解析(寫入中斷)視為不同而重寫;讀取失敗(`ENOENT` 除外)拋 `failed to read storage hash`;同步已回報有異動之輪不讀.
  5. 儲存區無法列舉(不存在、讀取失敗)拋 `failed to list fdFromStorage`,不輸出空清單.儲存區本身為連結者以其實際位置照常同步(2026-12-29 起,R-FD-LINK-01;改前拒絕),懸空連結於入口拒絕.
  6. `fdFromStorageHash` 不得與 `fdFromStorage` 或其他資料夾相同或互相包含(清單檔會列入自身),由 R-FD-SEPARATE-01 之檢查拒絕;`useStorageHash` 非 `true` 者不讀該選項.
- 站點全集(盤點指令:`git grep -nE "fpHash|fsGetFiles|readStorageHash|calcHashs" -- src`):`src/syncByBuffer.mjs` 之 `fsGetFiles`、`writeJsonFile`(`_syncKit.mjs`,原子寫入)、`readStorageHash`(`fsReadJson`:`ENOENT` 或 `SyntaxError` 回 `null`,其餘 `failed to read storage hash`)、`calcHashs`、同步前建立、同步後比對與寫入.
- 測試(規則 2 之順序):`test/sync-copies.test.mjs`(`describe('by-buffer: hash.json in another order')`).
- 測試:`test/sync-buffer-hash.test.mjs`(儲存區為連結、懸空連結、列舉失敗;寫入失敗後下一輪回報且不重複、首次寫入失敗、同步前建立失敗、寫到一半、清單內容被改、自訂同步回傳 false、清單於同步中消失、讀取失敗;無故障各輪之回報;`WDataSyncer` 之 `change-all` 輪次)、`test/sync-buffer-levels.test.mjs` P1(只列第 1 層).指令:`npm test`.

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
- 站點全集(盤點指令:`git grep --untracked -nE "fsGetEntryKind\(|fsRealPath\(|fsIsFolder\(|fsIsPathOverlap\(|fsTreeFolder\(|(readdir|lstat|stat)Sync\(|fs\.promises\.|fsReadJson\(|fsReadText\(" -- src`;2027-01-01 去註解列後命中 28 處;`fsIsFile(`、`fsExists(` 於 `src` 內為 0 處):

| 站點 | 取不到時 | 判準 |
|---|---|---|
| `_syncKit.mjs` `readHashCache`(`fsGetEntryKind`、`fsReadJson`) | 該輪以 `failed to read hash cache` 失敗 | 已套 |
| `syncByBuffer.mjs` 同步前判定 `hash.json` 是否存在(`fsGetEntryKind`) | 該輪以 `failed to read storage hash` 失敗 | 已套 |
| `syncByBuffer.mjs` `readStorageHash` | 同上;`ENOENT`(判定存在後才消失)與內容無法解析者視為不同而重寫並回報 | 已套;不會漏報 |
| `syncByBuffer.mjs` `fsGetFiles`、`hasItem`、`genHistName`、歷史夾與完成狀態檔之列舉(`fsTreeFolder`、`readdirSync`) | 皆拋錯,該輪失敗;項目本身取不到狀態者仍列出 | 已套 |
| `syncBy1To1.mjs` `fsIsFolder(fdSrcStorage)` | 視為不是資料夾而拒絕該輪 | 不需要(偏向拒絕) |
| `_syncKit.mjs` `chkFoldersSeparate` | 拒絕該輪 | 已套 |
| `_syncKit.mjs` `resolveFolders`(`fsGetEntryKind`、`fsRealPath`) | 拒絕該輪 | 已套(R-FD-LINK-01) |
| `syncByBuffer.mjs` `delHist`(`fsRealPath`,刪除前確認所在之資料夾) | 不刪該項而記錄錯誤,之後各輪再試 | 已套(偏向保留,R-BUF-HIST-02 規則 5) |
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

- 限制:不同行程使用同一組資料夾者不偵測,由外部排程避免.同一行程載入兩份本套件(不同版本,或原始碼與打包檔並用)者亦不偵測(2026-12-29,D7):`kpOwner` 為模組內之變數,各份各有一個;JSDoc、README 註明.不改放於全域物件:兩份之版本不同時,其登記內容之格式須永久相容.
- 測試:`test/syncer_state.test.mjs`(`describe('state folders belong to one syncer')`).指令:`npm test`.
