# 累積經驗

本檔為執行工作時特有之累積經驗,留給後續之嘗試、執行與判斷,由agent自行編列、擴充與維護.過長時抽出舊者為`experience_<年月日>.md`,並於本檔註明何時抽出.

## 計時器相關測試改為事件同步(2026-10-29,tm-datasyncer 第 1 輪)

- **同步點選 `done` 事件,改動來源檔案在 `await` 它之後立即同步寫入**:`WDataSyncer` 之輪在 `finally` 內先 `lock = false` 再通知 `done`;`await` 其事件之續行是微任務,先於下一次計時器回調執行,故此時寫入檔案不會與任何進行中之輪重疊(無「寫到一半被讀」之競態).若改在別處(例如事件之外另起計時器)寫入,短間隔(測試用 50ms)下會與下一輪重疊.
- **否定觀察窗改以輪數計**:原以固定等待(3000ms)觀察「之後不再發送事件」,改為再等兩個 `done` 且 `b` 為 false 之輪.注意這只覆蓋同步器自身之重複發送;`fsWatchFolder` 的 chokidar `awaitWriteFinish`(預設 2000ms 穩定才報告)之遲到重複事件無對應事件可等,改由逐筆「寫一筆、等其偵測與同步完成再寫下一筆」之交握與最後之 `deepStrictEqual`(多出的事件會使期望值不符)承擔.
- **逐筆交握是 `syncer_orm` 的必要條件**:兩筆資料若在同一輪同步內被看到,`insert` 會合併成一個事件(items 兩筆),與期望不符;故每筆寫入後須等「來源偵測事件數」與「同步器 change 事件數」都達累計值才寫下一筆.第 4 筆(含修改第 3 筆)預期 2 個事件(insert、save).
- **chokidar 的 `ready` 是首筆寫入的前提**:`fsWatchFolder` 在 `ignoreInitial` 預設下,watcher 就緒前新增之檔案若落在初始掃描之後會被漏掉;原測試靠「首筆延後 3 秒」隱含等待,改為等 `ready`(`WDataSourceFromCsv` 之 `opt.onTrace` 原樣轉交 `fsWatchFolder`).
- **`sfcsv` 末筆寫入後立即 clear 不等偵測**:原測試期望值不含末筆(i=6)之偵測(寫入後同一回合即 `clear`,chokidar 尚未報告),事件同步版維持此語意,期望值不改.
- **`syncByBuffer` 歷史資料夾以 `now2strp()`(秒級)命名**:同一秒內多輪共用同名資料夾,因 `funGetFiles` 先清空而結果正確;事件同步版輪與輪間隔縮短(測試 50ms),此情形必然出現,測試仍綠.當時未改產品,僅記錄(已於 2026-10-31 改為毫秒加序號,見下節).
- **用 `process.getActiveResourcesInfo()` 的 `'Timeout'` 數驗證「clear 釋放計時器」**,同步比較前後數量,不需任何等待;trace 在 clear 後本來就靜默,單看 trace 驗不到計時器是否真的被 `clearInterval`.
- **改造前實測**:5 檔(含 `syncer_orm`、`sfcsv`)在 CPU 壓力 8 行程下 30 案次 0 失敗(同規格 P7 所述,CPU 壓力不一定觸發);事件迴圈阻塞 400:1000 時一次全敗(該次最大延遲 11.2 秒,疑含外部停頓,不能全歸因於注入之負載);重度阻塞 1500:3000 時 `sfcsv`、`syncer_orm` 6/6 敗(失敗內容:數筆資料併成一次偵測、末筆未偵測到——3 秒配速小於 chokidar 穩定等待加延遲).改造後三種負載皆 0 失敗,單案耗時 `syncer_1to1` 等三檔由約 8.5 秒降至約 0.3~0.7 秒、`syncer_orm` 由約 26 秒降至約 16 秒(受 chokidar `awaitWriteFinish` 2 秒穩定下限限制,不可再縮).
- **變異結果**:舊測試擊殺 12/23、新測試 22/23.新測試多擊殺者皆為舊測試無從觀察之行為(鎖、`clear` 釋放計時器、`clear` 後靜默、`fail`/`ok`、事件欄位、`change-all` 於 `by-orm`、回調拋錯隔離、轉交 `onTrace`).仍存活之 S2(`by-1to1` 不執行 `funRemove`):`syncer_1to1` 只驗事件內容、不驗目標資料夾檔案,屬既有盲點(已於 2026-10-31 補驗,見下節).
- **平行模式下回調拋錯不隔離之變異(W9)使 mocha worker 崩潰而無 JSON 報告**(離開碼 0),判讀時不可只看 `failures`;改 `--no-parallel` 重跑可得斷言層級之失敗訊息.
- **`quiet-run --lock` 在他套件有獨佔等待時取不到槽**(獨佔者登記後不再發新槽),且他套件連續排獨佔會使共用鎖長時間餓死;開發期檢查、全套測試、變異一併排入同一個 `--lock-exclusive` 段落(約 15 分)比等共用鎖實際。本輪獨佔排隊等待約 20、36、64 分鐘.
- **測試鎖排隊**:本機多套件同時排隊 `--lock-exclusive`,新取共用鎖也被「獨佔等待中」擋住.改造前基準以動工前快照(`git archive HEAD` 的 `src`/`test`/`package.json` 加舊版 `wsemi`、`w-data-csv`、`w-orm-lowdb` 複製進 `base/node_modules`,其餘相依由上層 `node_modules` 解析)在單一獨佔鎖內跑,不必等它跑完才能開始實作;實作期間不得做 CPU 密集作業.

## 事件派發之監聽者隔離(2026-12-09,R-EVEMIT-01)

- **等待型事件之懸置以事件判定,不靠逾時**:`by-orm` 記憶體來源與目標只走微任務,正常之輪必於下一次 `setInterval` 回呼前結束;等「該輪 `done` 或下一個 `locked` 之 `tick`」,後者即懸置.修前紅與變異(拿掉 `funSettle`、拿掉無監聽器之略過)數毫秒內現形,不必等 90 秒防懸置上限.
- **CSV 端之同步點選錯誤呈現,不選「第二個監聽器收到」**:修前第二個監聽器根本收不到,以它同步會等滿防懸置上限;改等該次作業之首筆 `console.log('<作業> catch')` 再讓出事件迴圈(同一次作業之各事件於同一段同步執行內派發完).async 監聽器反之:修前沒有該輸出,以第二個監聽器同步.
- **晚到之 reject 要算在它所屬之輪**:`info`、`round` 為每輪重設之外層變數,`funError` 須於派發時捕捉;測法為第 2 輪停在 `src.select` 時才讓第 1 輪監聽器之 Promise reject,斷言 `fail` 之 `round` 為 1 且第 2 輪 `ok` 為 true.
- **mocha 不因 `unhandledRejection` 判失敗**:斷言「不成未處理之拒絕」之案須自行掛 `process.on('unhandledRejection')` 收集,讓出事件迴圈後再斷言.
- **等監聽器交出之 Promise 一律包防懸置上限**:直接 `await` 測試自建之閘門,在修前版(監聽器不被呼叫)永不落定,`setInterval` 使行程存活、mocha 不結束.用 `syncerTraceKit` 之 `guard`.
- **變異檢查中途被終止會留下 `test/_tmp`**:`sfcsv_trace` 只在 `after` 清自己的夾,殘留使下一次基準紅 1 案;重跑前先確認 `test/_tmp` 為空.本套件之測試為 `--parallel`,變異須加 `--test-timeout` 與 `--bail`,否則使測試掛起之變異拖到工具逾時.
- **回覆型之「已回覆」包含以未落定 Promise 回覆**:`pm.resolve(promise)` 之後 `pm.reject` 無作用,故 `funSettle` 不能結束這種等待;文件寫「出錯即結束等待」時要帶這個前提(外審指出,已有案固定).

## `syncer_1to1` 補驗目標夾與 `syncByBuffer` 歷史名稱唯一化(2026-10-31)

- **「新舊測試皆存活」要分清是哪個測試**:`by-1to1` 不執行 `funRemove` 之變異,只有 `syncer_1to1`(計時器整合版)存活;單輪版 `sync-1to1.test.mjs` 本來就驗目標夾快照,同變異當場被擊殺.上一輪變異只跑計時器整合那幾檔,故看似全套都擋不住;判斷「測試盲點」前,先對同一變異跑全部可能擋住它之測試檔.同類盲點尚有 `syncer_orm`(只驗事件,未驗 `omTar`),列入待辦.
- **補驗目標夾之寫法**:在 `await tr.next(done && b)` 之後、改動來源檔案之前,同一回合內取 `snapshot(fdTar)`,與事件分開兩個 `it`(共用 `before` 跑一次)以分別歸因;變異以 `src` 副本(`./tmp/syncer/mut/src`)上植入,測試檔從原位置以絕對路徑跑,測試之相對路徑(`./_test_*`、`./test/_tmp/…`)仍落在套件根,不須複製整個專案.
- **同一毫秒多輪用 `node:test` 之 `mock.timers.enable({ apis: ['Date'], now })` 凍結時鐘**,只 mock `Date`(`setTimeout` 等維持真實),dayjs 之 `ot()`、wsemi `nowms2strp` 皆受其影響,故可決定性地製造「同一毫秒」;`mock.timers.tick(1)` 前進 1ms;每案 `afterEach` 須 `mock.timers.reset()`.mocha `--parallel` 下各檔獨立行程,不互相影響.只靠真實時鐘連跑多輪驗不穩(是否跨秒取決於執行速度),故另留一案真實時鐘作煙霧.
- **`funGetFiles` 不清空 `fdDw` 才看得出共用同名資料夾之害**:既有測試之 `funGetFiles` 先 `fsCleanFolder(fdDw)`,掩蓋共用;新測試各輪只寫 `r<n>.txt` 不清空,同名時各輪之檔案疊在同一資料夾.失敗輪(寫入部分檔案後拋錯)尤其明顯:舊制同一秒內後續輪共用該資料夾,且前一輪之完成狀態檔仍在,半成品被當成已完成.
- **序號取「已用最大值加 1」不可取「首個空位」**:`numKeep` 淘汰最舊者後其序號空出,取首個空位會讓同一毫秒之新輪排到較舊者之前,被當成最舊而遭淘汰(`numKeep` 為 1 時新輪資料反被刪、舊輪留下).變異 M3 即此.序號亦須補零至固定寬度,否則第 10 輪之 `010` 排在第 2 輪之 `001` 之前(M5).
- **名稱要同時查歷史資料夾與完成狀態檔兩處**:殘存狀態檔(無資料夾)之名稱若被沿用,新輪於下載途中失敗時其未完成資料夾會被舊狀態檔誤判為已完成(M4).
- **`syncByBuffer` 之清理以兩處數量差判斷**(`n < nn`、`n > nn`):殘存狀態檔加未完成資料夾使兩數相等時完全不清理,未完成資料夾之檔案進儲存區(`tmp` 探測腳本實測);與命名無關之既有行為,測試時避開此組合(殘存狀態檔案例不接失敗輪),另記於 state 之已知缺口,未改.
- **1000 輪溢位防護之測試約 5 秒**(`numKeep` 為 1,每輪一次真實檔案 I/O);序號不回收,故每輪遞增;防護拋錯發生於建立資料夾之前,不留半成品.
- **`npm i` 自有相依升級**:`ncu --filter "/^(wsemi|w-.*)$/" -u` 後 `npm i`,`wsemi` 1.9.29→1.9.33(含 `nowms2strp`)、`w-orm-lowdb` 1.0.39→1.0.40;升版後以 `git archive HEAD` 副本跑動工前之既有 25 案皆綠(確認升版本身未弄壞),修正完成後全套 37 案(新增 12 案)皆綠.

## `syncByBuffer` 配對清理改名稱集合與 `syncer_orm` 補驗 `omTar` 資料(2026-10-31,第二輪)

- **數量差判斷之缺陷不只「數量相同不清理」**:舊制 `n < nn` 只清狀態檔、`n > nn` 只清資料夾,各留另一側之孤兒(例:資料夾比狀態檔多時,孤兒狀態檔永遠不清;狀態檔較多時,未完成資料夾不清);且 `n` 取清理前之資料夾數,`numKeep` 淘汰數 `m = n - numKeep` 偏大——完整輪數未超過 `numKeep` 時仍會多刪最舊之完整輪,清單又沿用含已刪者之舊清單(使 `proc-kpFile-…` 回報 `does not exist`:修前紅測試先敗於資料夾斷言,未見該紀錄,以變異 Q5〔清理後不更新清單〕實測可見).改為兩側各自對名稱集合清除,並以清理後之完整輪數為 `n`.盤查同類站點時要連「清理後之清單是否更新」「計數是否取清理後」一併看,不只看比較條件.
- **測試之 seed 用 14 碼舊名稱預建資料夾與狀態檔**(`20200101000001…`),排序上早於新名稱,不必凍結時鐘;每案另斷言 `srLog.error` 無紀錄,能擋「清理後沿用含已刪者之舊清單」(變異 Q5 有 4 案由此斷言擊殺,其紀錄為 `proc-kpFile-fromStorageTempHists … does not exist`,另 2 案因 `numKeep` 淘汰數算錯而敗).
- **by-orm 之「刪除」只能以 replace 達成**:`syncByOrm` 於來源筆數少於目標時整輪跳過(不同步刪除),要走到 `tar.del` 須使來源筆數不減——同一來源檔刪一列加一列(`readSave` 先後發 `insert`、`del` 共 2 事件,目標 `insert`、`del` 共 2 個 `change`).另補「來源筆數少於目標」一階段:來源偵測到 `del`(1 事件)但同步不發事件、目標不變,以其後 2 個 `done` 且 `b` 為 false 之輪觀察(第 1 個 `done` 可能是進行中者,第 2 個必在來源縮減之後開始).
- **「寫入被略過」之變異不一定由資料斷言擊殺**:`syncByOrm` 無狀態(每輪由 `tar.select()` 重算差異),略過 `tar.insert`/`tar.save` 使目標永不收斂,每輪皆 `b` 為 true,舊測試與新測試皆因「等不到無異動之輪」逾時而敗(在 `before` 內,資料斷言根本沒跑到).真正只有資料斷言能擊殺者是 `tar.del` 略過(目標比來源多一列,落入跳過規則而安靜)——事件測試綠、目標資料測試紅;`tar.del` 刪錯列、移除跳過規則亦只有新測試擊殺.判讀變異結果時要看是被哪個斷言殺的,不只看「有被殺」.
- **變異副本之執行**:`./tmp/syncer/mut/<id>/{src,test_new,test_old}`(`test_old` 取 `git archive HEAD`),`./tmp` 在套件內故 `lodash-es`、`wsemi` 等由套件根 `node_modules` 解析;測試以套件根為 cwd 跑(`./_test_*`、`./test/_tmp/…` 落套件根).被殺之變異會因 `ev.clear()` 未執行而讓 mocha 不結束,須加 `--exit`;副本之 `syncerTraceKit.mjs` 將防懸置上限由 90 秒縮為 30 秒(只改副本)以縮短被殺變異之耗時;單趟 14 變異約 8 分鐘,須在一個 `--lock` 內合併跑.
- **背景指令與 `quiet-run` 之輸出**:`quiet-run` 結束前不輸出,背景執行時其輸出檔為空;以 `tmp/syncer/mut/*/result_*.json` 是否出現追蹤進度.中斷 `quiet-run` 後其持有之測試鎖須以 `quiet-run --release-stale --cwd <套件根>` 回收(只回收本套件且持有者已結束者),並清掉被中斷之測試遺留於套件根之 `_test_*` 資料夾.

## 非陣列舊側資料中止本輪(R-SYNC-NONARRAY-01,2026-11-12)

- **先看被呼叫函數之上游有沒有已把輸入正規化**:盤點稿稱 `syncByOrm` 之 `tar.select()` 回非陣列時,wsemi `ltdtDiffByKey` 新版會「靜默不同步」;實測並非如此——`syncByOrm.mjs` 在呼叫前以 `sortBy(ltdtTar, key)` 先轉成陣列(`undefined`/`null`/數字→`[]`、字串→字元陣列、物件→值陣列),修前即「來源全數新增」,wsemi 之改變在此站點碰不到.真正會「靜默不同步」的是 `by-1to1`/`by-nto1` 之 hash 快取:`hashsOld` 為 `null` 等直接進 `ltdtDiffByKey`,新版回空結果,`funProc` 不呼叫,卻照常 `writeJson` 把快取覆寫成最新 hash——該輪之新增檔案永遠不會再被送出(修前紅測試實測 `b: false`、`add: []`、`bErr: false`).判讀「某函數行為改變會影響哪些站點」時,以修前紅測試實跑為準,不只讀呼叫端.
- **檢查用 `isarr`(空陣列合法)不用 `isearr`**:空陣列表示尚無資料(目標端空表、快取為 `[]`),照常全量新增;`isearr` 會把它當錯誤(變異 M02/M08/M12 即此,由「空陣列全量新增」案擊殺).
- **訊息以固定文字、測試斷言「等於常數」**:比斷言「不含輸入值」更強,也不必為每種輸入值各造一個獨特標記;變異 M04/M09/M13(訊息帶輸入值)由此擊殺.
- **快取檔非陣列與 JSON 解析失敗走同一條 `catch`**:`readJson` 後檢查即可,不必動 `readJson`;兩者皆不呼叫 `funPreEnd`(解析失敗原本即如此),測試以「JSON 無法解析」對照案鎖住兩者形狀一致.
- **變異腳本**:`./tmp/ds-syncer/mutate.mjs`(暫存、用畢即清)對每項變異複製 `src`、`test` 到 `./tmp/ds-syncer/mut/<id>/`,在副本上做「恰好出現一次」之字串取代(取代不到即判無效,避免假存活),以 `node <套件根>/node_modules/mocha/bin/mocha.js --no-parallel --exit` 在副本目錄為 cwd 跑新測試檔(測試之相對路徑 `./test/_tmp/…` 落在副本內,不污染套件根);`lodash-es`、`wsemi` 由上層 `node_modules` 解析,不複製.整趟包在一個 `quiet-run --lock` 內(13 項約 100 秒,其中「拔除檢查」類因 `WDataSyncer` 整合案等不到 `fail` 事件而各耗 30 秒 mocha 逾時).

## wsemi 1.9.60 `ltdtDiffByKey` 改拋錯之下游調整(R-CSV-BLANKROW-01、R-SYNC-COMMIT-01,2026-11-14)

- **「先提交新狀態再比對」+「比對改拋錯」= 變更遺失,且舊側壞資料使後續全卡**:`readSave` 修前於比對前 `memory.set` 新資料;新版比對拋錯時 `.catch` 只 `console.log`,記憶體已是新資料,該次變更永遠不送出,且壞資料成了下一次比對之舊側,再拋錯(修前實測:v1 好→v2 重複主鍵→v3 修正+新增,v3 之比對錯誤為 `invalid ltdtOld[1]`,v3 之變更全遺失).改為先比對、轉換,全成功後才 `memory.set` 與 `emit`.
- **只調換順序會產生新的永久卡死**:`readInsert`(與 `size(ltdtOld) === 0` 之 `readSave`)不經比對,含重複主鍵之首次載入資料會進記憶體;調換順序後,檔案修正時舊側壞 ⇒ 每次比對都拋錯、記憶體永遠停在壞資料(修前反而下一輪自癒).故比對拋錯時以 `isDiffable(舊)`、`isDiffable(新)` 分辨:舊壞新好則以新資料重建基準並 `insert` 全部;新壞則維持舊值並拋錯.`isDiffable` 以 `ltdtDiffByKey(ltdt, [], key)` 之單側檢測實現(wsemi 無單側驗證函數,已列回饋).〔此作法於同日第二輪(syncer430b)被主控否決並移除:重建基準雖解卡死,壞資料卻已先以 `insert` 送到下游;改為源頭驗證,見下節.〕
- **空列於解析時剔除**:`parseCsv` 把空行解析為 `{}`、只有逗號之行為 `{ time: '', value: '' }`、只有空白之行為 `{ time: '   ' }`(缺欄);補 `heads` 後 `{}` 變成 `{ time: '', value: '' }`,主鍵空 ⇒ 新版比對拋錯.判準為「無欄位或全部欄位皆為空白字串」,有任一欄非空白即保留(主鍵空而他欄有值屬壞列,讓比對拋錯,不以剔除掩蓋).
- **沒有事件可同步之失敗案**:比對拋錯時不送任何 `change` 事件,測試沒有被測物自身之事件可等;現行錯誤呈現為 `.catch` 內之 `console.log('readSave catch', err)`,測試暫時攔截 `console.log` 作同步點與錯誤訊息來源(`before`/`after` 還原,其餘輸出照常).錯誤若改為事件(如 `error`)可免此攔截,已於報告建議.等待改為 `until(nChange, nErr)`:錯誤數超過預期即立刻拒絕,故修前紅測試十數秒內失敗,不必等 90 秒防懸置上限.
- **三站點盤點之依據**:`syncByOrm` 無本地狀態(基準為目標端,每輪重取,比對在 `tar.insert/save/del` 之前);`syncBy1To1`/`syncByNTo1` 之 `writeJson(fpHash, …)` 在全部處理成功之分支末,比對拋錯進 `catch` 不寫快取;皆以真實三輪(正常→壞清單→修正清單)之測試實證(`test/sync-diff-throw.test.mjs`),修前修後皆綠,為回歸防線(變異「比對前先寫快取」「吞掉比對拋錯」皆擊殺).
- **變異腳本之 CRLF**:`src` 為 CRLF 時,跨行之「恰好出現一次」字串取代須先把檔案內容 `\r\n` 轉 `\n`(副本可存 LF),否則多行樣式全判「出現 0 次」而無效.整趟分兩批各包一個 `--lock`(12 項,含被殺後等防懸置上限者約 15 分鐘);背景執行之 `quiet-run` 輸出檔為空,以 `tmp/syncer430/mut-result-*.json` 追蹤.

## 記憶體只存可比對之資料:源頭驗證取代重建基準(R-SYNC-COMMIT-01,2026-11-14 第二輪,syncer430b)

- **為何不「重建基準」**:第一輪以 `isDiffable`(舊壞新好則以新資料重建基準並 `insert` 全部)解「首次載入含壞資料 ⇒ 之後永遠比對失敗」,但壞資料在首次載入時已先以 `insert` 送到下游,重建只是事後補救,下游已被污染.改為不讓壞資料進記憶體:`load` 於 `memory.set` 與 `emit` 前先驗證,不符即拋錯(現行 `.catch` 之 `console.log`),其後記憶體內必為可比對之資料,比對拋錯時錯誤必在新側,不需分辨新舊.
- **驗證之寫法**:直接 `ltdtDiffByKey([], ltdtNew, key, { withInfor: false })`(空陣列為舊側,只取其檢測、不用結果),不自寫與其重複之判準,故判準隨 wsemi 一致;只有 `load` 一處呼叫,不另包函數.驗證在轉換(`converter`)之前,壞資料不會被轉換、也不會觸發其副作用.
- **「不寫入記憶體」之必然後果須一併處理**:首次載入失敗後記憶體無此檔,而檔案修正後只會有 `change` 事件(chokidar 對同一檔之 `add` 只一次),原 `readSave` 對「記憶體無此檔」拋 `does not exist`,會使該檔永遠載不進來(與資料壞與否無關,首次載入時轉換函數拋錯亦同).故 `readSave` 改為「記憶體無此檔或舊側無資料」皆視同首次載入(呼叫 `load`);`remove` 對記憶體無此檔直接返回(未進記憶體者,下游從未收到其資料,無 `del` 可送,亦非錯誤,否則刪除一個曾被拒收之檔會多一筆 `TypeError`).備選之「失敗時寫入空資料之項目」違反「不 `memory.set`」之裁定,未採.
- **測試同步與錯誤預期之收緊**:失敗案沒有被測物事件可等,仍以 `console.log` 攔截為同步點;`until(nChange, nErr)` 除「錯誤數超過預期」外,新增「change 事件數超過預期」即拒絕,修前紅(壞資料被 `insert` 送出)因此在事件發生當下即失敗,不必等 90 秒防懸置上限.原「保留非全空列」案之內容含空主鍵列,於新驗證下整檔被拒收,改為主鍵非空(`t0,`、`  ,5`)之保留案,另增「只有主鍵空而他欄有值之列不剔除,整檔由驗證拒收」案(不以剔除掩蓋).
- **「舊側無資料」分支之測試**:以空檔(`''`)首次載入(合法,`insert` 空陣列、記憶體有此檔而 `ltdt` 為空),其後寫入重複主鍵之內容,走 `readSave` 之 `size(ltdtOld) === 0` 分支;與「記憶體無此檔」(首次載入被拒)是兩條不同路徑,皆經 `load`,以單點變異(`readInsert` 略過驗證、`readSave` 舊側無資料略過驗證)分別證明各有測試擊殺.
- **變異腳本**:沿用第一輪作法(`./tmp/syncer430b/mutate.mjs`,用畢即清);跨行取代前先轉 LF;分兩批各包一個 `--lock`(批 A 7 項約 3.5 分鐘、批 B 5 項約 7 分鐘,其中「任一空欄即剔除」被殺前會等到 119 秒才失敗).

## wsemi 1.9.70 `ltdtDiffByKey` 訊息格式改為 `invalid <名稱>: must …`(2026-11-19,dsy492j)

- **只有「比對訊息全文後綴」之斷言會紅**:1.9.69 之主鍵為空訊息為 `invalid ltdtNew[0]: primary key must be a non-empty string or a finite number`,1.9.70 改為 `invalid ltdtNew[0]: must have a primary key of a non-empty string or a finite number`(名稱 `ltdtNew[i]`/`ltdtOld[i]` 與前綴 `invalid ` 不變,不帶輸入值).本庫斷言多為只比對前綴 `^invalid ltdtNew\[`/`^invalid ltdtOld\[`(`sfcsv_rows`、`sync-diff-throw`),升版後仍綠;唯一帶後綴者為 `test/sfcsv_rows.test.mjs` 之「只有主鍵空之列」案,升版後紅(86 passing、1 failing),改為依實測訊息之新字面.其餘訊息(缺主鍵欄位、同側主鍵重複)之字面亦已改版,本庫無斷言其後綴.
- **實測方式**:升版後以暫存腳本呼叫 `wsemi/src/ltdtDiffByKey.mjs` 取各情境之實際 `err.message`,不憑 wsemi 之規格文字推測;`dist/` 與 `docs/dist/` 內之舊字面為打包之 wsemi 舊碼,於發布時重新產製,不手改.

## wsemi 1.9.80 列舉函數第 2 參數由 `levelLimit` 改為 `opt`(2026-11-26,R-FSLEVEL-01)

- **預設由 1 層變為窮舉**:`syncByBuffer` 5 處 `fsTreeFolder` 原皆為第 2 參數 `1`,1.9.80 起數字拋 `invalid opt: must be an object`.唯一之特殊處是 `fsGetFiles` 以 `try { ... } catch (err) {}` 包住 `fsTreeFolder` 並吞掉錯誤:若漏改該處,舊寫法之拋錯被靜默吞掉,回空清單,`hash.json` 變成 `[]` 而不報錯(變異 P1b 實測),故 P1 須有測試而不能只靠「不拋錯」.
- **測試資料設計**:歷史資料夾內放子層之檔(`deep.txt`、`deeper.txt`)與名稱為「新時間戳+序號」之子資料夾(005),完成狀態區放子資料夾內之檔(名稱為新時間戳+序號 003):窮舉時,序號變 006(P2)、子層資料夾被當不完整歷史而刪(P3)、子層檔被當孤立狀態檔而刪(P4)、子層檔併入儲存區(P5);儲存區另放第 2、3 層之檔,以自訂 `funSyncStorage` 保留之,驗 `hash.json` 只含第 1 層(P1).P2~P5 共用一輪之結果,每個站點之變異各紅其專屬案(P2 變異另紅 P4,因序號改變使狀態檔名稱之配對亦變).
- **變異做法**:鏡像根(`./tmp/` 下只複製變異版 `src/syncByBuffer.mjs` 與測試檔,不建目錄連結;裸名匯入向上解析至本套件之 `node_modules`);各站點之錨點為「函數名加現行之第 1、第 2 引數」之完整呼叫文字,須恰出現一次,否則整批中止;每站點三種變異(省略第 2 參數、舊寫法數字、`{ levelLimit: 2 }`)加 1 個對照,共 16 次執行皆符合預期.
- **`dist/` 與 `docs/` 內為發布時打包之舊 wsemi,不手改**,下次發布重新產製.

## 修正輪 ds1055(2026-12-22):選項讀取、使用端回呼、快取檔讀寫、資料夾建立之統一處置

- **修前基準之取法**:把 HEAD 之 `src` 複製到 `./tmp/<案名>/base/src`,新測試與夾具複製到 `base/test/`(夾具、新增之測試檔皆不在 HEAD),以該複本之根為工作目錄、`--no-parallel` 跑單檔,取得「改前紅」案名單;`src` 複本以 `git archive`/`git show` 取 HEAD 時注意 `core.autocrlf=true` 下之換行(本輪夾具不含 LF,不受影響).新增之內部檔 `_syncKit.mjs` 為未追蹤檔,`git grep` 預設不搜,盤點指令一律加 `--untracked`.
- **相容夾具由改前版實際產生**:以 HEAD 之 `src` 跑真實輪次產生 `1to1`/`nto1` 之 `hash.json`、`by-buffer` 之歷史/完成狀態/儲存區/hash 資料夾,入版控為 `test/fixtures/compat-old/`;相容案(`sync-compat`)於改前版與修改後皆綠(釘住現行行為,不具先紅後綠),其鑑別力由「原子寫入後位元組內容不變」「無變動輪不重處理」等斷言與變異提供.夾具含 `hash.json` 不縮排之原文,斷言以位元組比對.
- **原子寫入使既有測試之故障注入點改變**:`fsWriteTextAtomic` 先寫同夾暫存檔再改名,原以 `mock.method(fs, 'writeFileSync', …)` 比對 `hash.json` 路徑注入故障者(`sync-fs-result`、`sync-buffer-hash`)須改比對「hash 資料夾內之寫入」(`fp.includes('/hash/')`);「寫到一半」案不能再靠中斷之 `writeFileSync` 製造半截檔(原子寫入不會留下),改直接以 `writeFileSync` 寫入截斷內容代表外力損毀.
- **資料夾建立之結果必須檢查,但連結根要保留**:`fsCreateFolder` 回 `{ error }` 而不拋錯,原各站點丟棄結果(靜默);改 `chkFsResult` 後,指向資料夾之連結(junction/symlink)會被 `fsCreateFolder` 判為建立失敗(原不檢查時,後續讀寫經連結照常可用),故一律傳 `{ followLink: true }`(連結指向資料夾視為已存在).路徑為檔案、懸空連結、上層無法建立者才失敗;`by-1to1`/`by-nto1` 之建立放進既有 `try`(失敗記 `event: 'proc'` 與 `bErr`,不呼叫任何使用端函數),`by-buffer` 拋錯(reject).
- **`callUserFun` 之寫法**:`new Promise((resolve) => resolve(fun(...args)))` 一次涵蓋同步回傳值、Promise、thenable、同步拋錯(進 `reject`)與非同步拒絕;回呼不是函數時於呼叫當下同步拋 `TypeError`(而非進 `.catch`),保持改前「非函數」之處置(由站點既有 `try`/`catch` 記 `event: 'proc'`),測試以釘住案保留.
- **`getOptReader` 之行為**(wsemi 1.9.121):只讀 `opt` 自身屬性;`rd(key, def, check, desc, defDesc)` 無效回預設,`rd.int` 回「轉換後之數字」(數字字串亦接受,`'0x10'`、`'Infinity'`、小數、超過上限者視為無效)、`rd.strict` 無效即拋 `invalid opt.<key>: must be <desc>`,且陣列以參考回傳——須在檢查函數內取副本,否則呼叫後改寫原陣列會影響已建立之供給器(`heads` 即如此);`opt` 非可讀物件時 `rd.strict` 拋 `invalid opt: must be a readable object`.測試以暫時污染 `Object.prototype` 驗「只讀自身屬性」,每案 `finally` 還原,並在該行加 `// eslint-disable-next-line no-extend-native`.
- **`timeInterval` 之測試不等待**:以 `mock.timers` 假時鐘或攔截 `setInterval` 取得實際傳入之間隔值,斷言預設 20000 之採用;不以真實時鐘等待一輪.
- **JSDoc 與內部檔**:`_syncKit.mjs` 不對外匯出,但其 JSDoc 區塊若無 `@private` 會被 jsdoc 收進文件(`global.html`);全部標 `@private` 並以暫存輸出夾重建驗證(不動 `docs/`).
- **刪除或搬移功能前先對照規則帳本**:`syncByOrm` 之 `kp`/`haskey` 疑為死碼(DS7),帳本與狀態未列,依規則只提出不刪.
- **機械變異(mutcheck)之跑法與存活者**:改動行近 330 項變異,整批並行預估逾 3 小時;改分四組(依檔)、`--bail --test-timeout 20000`、測試檔依相關度排序,每組 9~20 分鐘,存活者一個要 60 餘秒(串行且逐個跑完整套),殺掉者約 1 秒;補案後以 `--rerun <首輪夾> --ids … --out <新夾> --test-files <新測試>` 只重跑存活者,結果由工具回寫首輪 `survivors.md`,處置欄再以腳本補「補案:<killedBy>」或「等價:<可重跑之證據>」.跑期間 `src` 與所選測試檔不得編輯(`src` 為變異後內容,原檔讀 `<out>/orig/`).
- **機械變異發現之死引數**:`rd.int(key, def, spec, desc)` 只收 4 個引數(`rd.int.length` 為 4,預設值之說明由 wsemi 自 `def` 推得),先前多傳之第 5 個引數(`'20000'`、`'10'`)無作用,被 `arg-undef` 變異判為存活後才發現;`rd(key, def, check, desc, defDesc)` 才收 5 個.呼叫 wsemi 函式前先以 `fn.length` 或原始碼核對簽章,不憑印象照搬同族函式之引數個數.
- **`getOptReader` 之警告每行程每 tag 與 key 只出一次**(`warnOnce`):驗警告文字之測試(`sync-opt-warn`)每個 tag 與 key 只放一案,同一鍵之多種無效值不能各驗一次警告;警告只在 `opt.debug === true` 且給 `funLog` 時由 `funLog(msg)` 輸出,以 `[w-data-syncer ` 開頭篩出本套件之訊息.
- **等價變異之辨認**:①`rd.strict` 之檢查函數誤回 true 後,仍有 `heads === null` 之同訊息後備拋錯(兩條路徑訊息逐字相同);②async 函式內 `return await x` 與 `return x`;③旗標只經 `if (flag)` 判真假,預設 `false` 與 `undefined` 同;④`get(x, k, null)` 與 `get(x, k, undefined)` 經 `isfun` 同為 false;⑤受 `isfun(fn)` 保護之站點,其傳給 `callUserFun` 之名稱引數不可達.各附可重跑之指令於 `survivors.md` 處置欄,不寫「看起來等價」.
- **用 `sfcsv_heads` 之預設鍵案殺掉 `key` 預設值變異**:`key` 預設 `'time'` 只在「同檔內主鍵重複」之檢查才有可觀察差異(`key` 為 undefined 時 `ltdtDiffByKey` 回空結果而不檢查),故案例須讓重複主鍵之檔經預設 `key` 被拒;只驗首次載入內容之案殺不掉.
