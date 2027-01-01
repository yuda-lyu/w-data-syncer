# 規則帳本:連結資料夾、清除、資料複本與清單檢查

本檔為 `rulebook.md` 之分冊(2026-12-29 起),總說明與〈分冊索引〉見該檔.

## R-FD-LINK-01 來源與狀態資料夾為連結者,於每輪入口解析成實際位置後全程使用

- 來源:2026-12-29 dy1783(四份外審之 A3、B1、B2).改前同一輪之中,有的步驟跟進連結,有的不跟進:儲存區為連結時只複製而不刪除多出之檔,來源已移除之檔一直留著;暫存區、歷史區、快取夾為連結者該輪失敗;來源夾為連結者被當成不是資料夾.
- 規則:
  1. 給連結(符號連結、目錄連結)者之結果,與直接給其所指之資料夾者相同,含刪除來源已沒有之檔.
  2. 順序固定:`chkFoldersSeparate`(判定重疊,懸空連結於此拒絕)→ `ensureFolder`(不存在者建立)→ `resolveFolders`(換成實際位置)→ 登記持有者.其後只用解析後之位置,故一輪之中連結改指他處者不影響該輪.
  3. 不是連結者維持使用端所給之寫法(相對路徑仍為相對路徑;存取檔案時另轉絕對路徑,見 R-PATH-ABS-01),交給回呼之 `fpSrc`、`fpTar`、`fdDw` 因而不變;是連結者交給回呼之路徑為實際位置之下者(JSDoc、README 註明).
  4. 懸空連結於建立、刪除任何東西之前拒絕;實際位置取不到者以 `invalid opt.<鍵>: must be a path whose real location can be read` 拒絕.訊息不帶路徑.
  5. 儲存區可由使用端設為連結,指向之資料夾內多出之檔會刪除:README〈何時用〉與〈Breaking changes〉註明.
  6. `by-buffer` 刪除歷史前另確認所在之資料夾仍為該輪開始時者(R-BUF-HIST-02 規則 5).
- 站點全集與判準(盤點指令:`git grep --untracked -nE "resolveFolders\(|followLink: true" -- src`;2027-01-01 去註解列後命中 7 處,其中 `resolveFolders(` 為定義 1、呼叫 3;`followLink: true` 為 `ensureFolder`、`fdSrcStorage` 之檢查與 CSV 來源之 `getKind`):

| 站點 | 資料夾 | 判準 |
|---|---|---|
| `src/syncBy1To1.mjs` | `fdSrcStorage`、`fdFromStorageTempHash`、`fdSelfStorage` | 已套 |
| `src/syncByNTo1.mjs` | `fdFromStorageTempHash` | 已套 |
| `src/syncByBuffer.mjs` | R-FD-SEPARATE-01 表列之全部 | 已套 |
| `src/WDataSourceFromCsv.mjs` 之 `fd` | 監看之資料夾 | 刻意不套:不解析成實際位置,由監看者與 `select()` 各於當下跟進連結(R-CSV-SELECT-01),監看期間連結改指他處者才得以跟上 |

- 測試:`test/sync-link-folder.test.mjs`(三種模式 × 全部為連結／逐一為連結,與實際資料夾之結果相同;懸空連結;不是連結者路徑寫法不變;一輪之中改指他處;實際位置取不到)、`test/sync-buffer-hash.test.mjs`(儲存區為連結).指令:`npm test`.

## R-PATH-ABS-01 相對路徑於呼叫當時轉成絕對路徑,其後切換工作目錄者不受影響

- 來源:2027-01-01 dp2096.改前各步驟直接以相對路徑存取檔案,使用端於等待期間呼叫 `process.chdir` 者,同一輪之後段與其後各輪改用另一個工作目錄下之同名資料夾,可能改寫或刪除該處之檔.
- 規則:
  1. 收路徑之對外函數,於該路徑檢測通過之後、任何等待之前,以呼叫當時之工作目錄轉成絕對路徑(wsemi `fsGetAbsPath`;須分「自己存取」與「交給使用端函數」者經 `src/_absPath.mjs` 之 `genPathFixer`).檢測在前:`path.resolve('')` 即工作目錄,先轉換會使空字串通過.單輪函數以 `genPathFixer()` 為參數預設值,於函數進入時記下工作目錄;`WDataSyncer` 於建立時記下一次,各輪共用.
  2. 存取檔案一律用 `abs(…)`.回傳值、`srLog` 之紀錄、錯誤訊息維持使用端所給之寫法.
  3. 交給使用端函數之路徑(`fpSrc`、`fpTar`、`fdDw` 等)以 `given(…)` 取得:工作目錄未變者維持原寫法,已切換者改給絕對路徑,否則使用端會讀寫到他處.
  4. `funGetVfpsSrc` 回傳之相對 `path` 由該函數當下決定,故以呼叫它當時之工作目錄為準,不用建立時者:函數內自行切換過工作目錄而給出當時之相對路徑者,改前即可用.
  5. `..` 之處置依平台:Windows 以 `path.resolve`(系統本就先消去 `..`);其他平台只接上工作目錄、不消去,連結之後之 `..` 仍由系統以連結目標之上層解讀.工作目錄取不到者(已被刪除)維持原字串.
- 站點全集與判準(盤點指令:`git grep --untracked -nE "fsGetAbsPath\(|genPathFixer\(" -- src`;2027-01-01 命中 11 處,其中 `_absPath.mjs` 4 處為定義與內部呼叫):

| 站點 | 路徑 | 判準 |
|---|---|---|
| `src/WDataSyncer.mjs` | 各模式之全部資料夾選項 | 已套:建立時記下一次,傳給每輪之同步函數 |
| `src/syncBy1To1.mjs` | `fdSrcStorage`、`fdFromStorageTempHash`、`fdSelfStorage`;`funGetVfpsSrc` 之 `path` | 已套(2 處) |
| `src/syncByNTo1.mjs` | `fdFromStorageTempHash`;`funGetVfpsSrc` 之 `path` | 已套(2 處) |
| `src/syncByBuffer.mjs` | R-FD-SEPARATE-01 表列之全部,含本輪下載夾 | 已套;`funGetFiles` 之下載夾以 `given` 交付 |
| `src/WDataSourceFromCsv.mjs` | 監看資料夾 `fd` | 已套:列舉、取狀態、讀檔皆用絕對路徑 |
| `src/WDataSourceFromCsv.mjs` 之 `isIgnored` 與 `fsWatchFolder(fd)` | 同上 | 刻意不套:前者判定規則以使用端所給之寫法為準(R-CSV-SELECT-01 規則 11),後者由 wsemi 於呼叫當時自行轉換 |
| `src/syncByOrm.mjs` | 無 | 不適用:不收路徑 |

- 測試:`test/sync-path-at-call.test.mjs`(子行程 `test/tools/chdirCase.mjs`:各入口於呼叫後立即切換到有同名資料夾之處,結果皆在原處而他處逐位不變;建立後才切換之次輪;交給回呼之路徑;連結;絕對路徑者切換與否相同;`genPathFixer` 於切換前後與工作目錄取不到時之結果;各平台之轉換規則由 wsemi 之測試負責).

## R-SYNCER-CLEAR-01 控制權交還使用端之後,先查是否已 `clear()` 才往下做

- 來源:2026-12-29 dy1783(A1、B3、D1).`opt.onTrace`、`srLog` 之函數內呼叫 `clear()` 者,狀態資料夾已釋放而該輪仍執行,另一個同步器可同時使用同一組資料夾.
- 規則:
  1. `WDataSyncer` 之計時器內,凡呼叫使用端函數(`trace(…)`、`srLogInfo(…)`)之後,其後有[開始一輪]或[送事件]者,先查 `cleared`.
  2. 於 `tick` 內清除者不開始;於 `begin` 或開始之紀錄內清除者(其時已上鎖,`clear()` 未釋放)該輪不執行,於該處解鎖並釋放狀態資料夾.
  3. 觸發被略過者,於 `tick` 或略過之紀錄內清除,不送 `warn`;執行中之那一輪照常做完,結束時才釋放(R-FD-OWNER-01 規則 4).
  4. `clear` 之通知只送一次:先標記再通知,於該通知內再呼叫 `clear()` 者不重複.
  5. 執行中之一輪不因 `clear()` 中斷,其資料事件照送(中斷會使已寫入者不通報).
- 站點全集與判準(盤點指令:`git grep --untracked -nE "\bcleared\b" -- src/WDataSyncer.mjs`;2026-12-29 去註解列後命中 13 處):

| 控制權交還之處 | 其後之動作 | 判準 |
|---|---|---|
| `trace('tick')` | 略過之紀錄與 `warn`、上鎖並開始一輪 | 已套 |
| 略過之 `srLogInfo` | `warn` 事件 | 已套 |
| `trace('begin')` | 開始之紀錄、`compareAndSync()` | 已套(紀錄與執行各查一次) |
| 開始之 `srLogInfo` | `compareAndSync()` | 已套 |
| 完成之 `srLogInfo` | `trace('done')` | 已套(原即有;解鎖與釋放先於紀錄) |
| `trace('emit')`、`trace('fail')`、資料事件之監聽器 | 同輪其後之事件 | 刻意不套(規則 5) |
| `trace('clear')` | 釋放狀態資料夾 | 不需要(已標記) |
| `src/WDataSourceFromCsv.mjs` | 讀檔、轉換、送事件 | 見 R-CSV-CLEAR-01 |

- 測試:`test/syncer_clear.test.mjs`(`tick`、`begin`、開始之紀錄 × 四種模式:不執行、不呼叫回呼、不送事件、不建立資料夾;狀態資料夾可由另一個同步器使用;略過時不送 `warn` 而執行中之那一輪做完;通知只一次).指令:`npm test`.

## R-DATA-COPY-01 交給使用端之資料為複本,套件之判斷只用自己之那一份

- 來源:2026-12-29 dy1783(A2、D6).監聽器或寫入函數就地改動所收之陣列或列者,會改到同輪其後之事件、是否落地之判定,或供給器用以比對之記憶體.
- 規則:
  1. 使用端會收到而套件其後仍要用之陣列、物件,一律經 `copyData`(`src/_syncKit.mjs`,單一實作)複製:陣列與一般物件逐層複製,其餘之值(`Date`、類別實例、函數)沿用原參照.一般物件以其可列舉之自有欄位為準(與各 `w-orm-*` 相同),不可列舉者不在複本內:資料列之欄位即可列舉者(README 註明).不用 wsemi `cloneData`:它連類別實例一併複製,帶私有欄位者(部分資料庫套件之識別碼、數值類別)複製後呼叫其方法即拋錯(2026-12-29 實測).
  2. 同一事件之各監聽器共用一份;沒有監聽器者不複製.
  3. 純文字、數字之引數與套件其後不再使用之物件不必複製.
  4. 方向相反者(使用端交給套件之資料)不複製:`src.select()`、`tar.select()` 之回傳列只讀,套件不寫入.
- 站點全集與判準(盤點指令:`git grep --untracked -nE "copyData\(" -- src`;2026-12-29 命中 8 處,含定義 1):

| 交給使用端者 | 站點 | 判準 |
|---|---|---|
| `WDataSyncer` 之資料事件 | `emitWait` | 已套 |
| `by-orm` 之 `tar.insert`、`tar.save`、`tar.del` | `src/syncByOrm.mjs` 之寫入步驟 | 已套 |
| `by-nto1` 之 `funProc` | `src/syncByNTo1.mjs` | 已套 |
| `WDataSourceFromCsv` 之 `change` 事件、`select()`、`converter` 之引數與其回傳值 | `emitChange`、`getRows`、`convert` | 已套(4 處) |
| `by-1to1` 之 `funProc`、`funRemove`(每次新建之 `{ fn, fpSrc, fpTar }`) | `src/syncBy1To1.mjs` | 不需要(規則 3) |
| `by-buffer` 之 `funProcGetFilesAfter`、`funSyncStorage` 所收之 `vfpsDw` | `src/syncByBuffer.mjs` | 不需要:為使用端自己之 `funGetFiles` 所回,套件只轉交 |
| `funGetFiles` 之第 2 引數 `opt` | `src/WDataSyncer.mjs` | 刻意不套:交還使用端自己之物件,套件用快照(R-OPT-READ-01 規則 11) |
| `srLog`、`onTrace`、`warn`、`error` 之引數 | 各檔 | 不需要(每次新建之物件,或原錯誤物件) |

- 成本:10 萬列 × 8 欄約 0.1 秒.
- 測試:`test/sync-copies.test.mjs`(各事件、寫入函數、`funProc` 就地改動;`Date` 與帶私有欄位之類別實例原樣;凍結之列)、`test/sfcsv_convert.test.mjs`(`describe('the data given to the user')`).指令:`npm test`.

## R-SRC-ITEM-01 使用端所給清單之各項逐一檢查,陣列之洞與 `null` 同樣拒絕

- 來源:2026-12-29 dy1783(E1、B5).陣列之洞會被逐項處理之函數跳過:`new Array(1)` 長度為 1 而不算空清單,比對時卻沒有任何檔,已同步之檔全數刪除.
- 規則:
  1. 清單以索引逐一檢查(`chkItems`,`src/_syncKit.mjs`,單一實作),不以 `forEach`、`map`、`every` 等會跳過洞之函數檢查.不是物件者拋 `invalid <清單名稱>[<序號>]: must be an object`.
  2. 先於任何依清單所作之比對、計算、寫入.筆數之比較亦屬計算:`by-orm` 於取得兩清單並確認為陣列之後立即檢查,先於「來源筆數少於目標即略過」與排序,故無效之列不因筆數而靜默略過,訊息之序號為該列於所取得清單內之位置(js1982).
  3. 檔案清單(`funGetVfpsSrc`)之各項另須有 `path`:`invalid funGetVfpsSrc result[<序號>].path: must be a non-empty string`.`name` 由比對之主鍵檢測拒絕.
  4. 訊息不帶該項之內容.
- 站點全集與判準(盤點指令:`git grep --untracked -nE "chkItems\(" -- src`;2026-12-29 命中 4 處,含定義 1):

| 清單 | 站點 | 判準 |
|---|---|---|
| `by-1to1`、`by-nto1` 之 `funGetVfpsSrc` | `_syncKit.mjs` 之 `chkSrcFiles` | 已套 |
| `by-orm` 之 `src.select()`、`tar.select()` | `src/syncByOrm.mjs`,清單名稱 `ltdtNew`、`ltdtOld`(與比對函數之訊息一致) | 已套,先目標後來源,皆先於筆數之比較、排序與主鍵之檢查.筆數檢查通過者比對函數亦會拒絕(其前之 `sortBy` 把洞補成 `undefined`),惟序號為排序後之位置;兩邊皆無效時所指之清單與項目亦不同(以 324 組清單組合比對,拿掉目標之檢查有 109 組、拿掉來源之檢查有 40 組訊息不同,皆仍拒絕而不寫入),測試 `test/sync-copies.test.mjs` 之 `should name one side in a fixed order when both lists are invalid` |
| `by-orm` 寫入後重讀之 `tar.select()` | `src/syncByOrm.mjs` | 不需要:以主鍵建立對照,洞只會使該列視為未落地而報錯 |
| `by-buffer` 之 `funGetFiles`、`funProcGetFilesAfter` | `src/syncByBuffer.mjs` | 不適用:回傳值只轉交,檔案由列舉下載夾取得 |
| `opt.heads` | `src/WDataSourceFromCsv.mjs` | 已套(R-CSV-HEADS-01) |
| `converter` 之回傳值 | `src/WDataSourceFromCsv.mjs` | 刻意不套:各列不檢查(原即如此),由下游之比對拒絕 |

- 測試:`test/sync-copies.test.mjs`(`describe('a list whose items are not all objects')`:洞、`null`、`{}`、混有正常項 × 模式 × `allowEmptySource`,回呼 0 次、快取不變)、`test/sync-src-check.test.mjs`(`describe('syncByOrm: the rows are checked before anything is counted')`:來源筆數少於目標,序號).指令:`npm test`.
