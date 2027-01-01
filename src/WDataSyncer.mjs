import get from 'lodash-es/get.js'
import size from 'lodash-es/size.js'
import each from 'lodash-es/each.js'
import evem from 'wsemi/src/evem.mjs'
import evEmit from 'wsemi/src/evEmit.mjs'
import genPm from 'wsemi/src/genPm.mjs'
import isbol from 'wsemi/src/isbol.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import getErrorMessage from 'wsemi/src/getErrorMessage.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import getTrace from 'wsemi/src/getTrace.mjs'
import syncByOrm from './syncByOrm.mjs'
import syncByBuffer from './syncByBuffer.mjs'
import syncBy1To1 from './syncBy1To1.mjs'
import syncByNTo1 from './syncByNTo1.mjs'
import { getSrLog, getErrFields, isLogged, copyData, genFolderOwner } from './_syncKit.mjs'
import { genPathFixer } from './_absPath.mjs'


/**
 * 資料單向同步程序
 *
 * 來源讀取失敗與沒有資料須分開回報：來源端函數(src.select、funGetVfpsSrc、funGetFiles)讀取失敗時須拋錯，不得回傳空陣列或只回傳一部分。來源清單(或 by-buffer 所保留之各輪)沒有任何檔案而目標端已有舊資料時，預設該輪失敗而不刪除(見 opt.allowEmptySource)；清單只缺一部分檔案時仍視為那幾個檔案已移除，本套件無從分辨
 *
 * 同步出錯：同步函數所記錄之每一筆錯誤(srLog.error)各通知一次 trace 之 'fail' 並發一則 error 事件(帶原錯誤，不遮罩)，先於該輪之資料事件，該輪 done 之 ok 為 false；只有 funPreEnd 之失敗，與 by-buffer 清理下載歷史時之刪除失敗只記錄。資料事件只列已處理成功者，失敗者於下一輪重做；by-1to1 與 by-nto1 處理中斷(行程結束)或快取寫入失敗者，該輪各異動檔亦於下一輪重做(見 opt.fdFromStorageTempHash)。紀錄(srLog)之 msg 與 code 皆遮憑證；srLog 之函數拋錯或回傳之 Promise 被 reject 皆忽略，不影響同步
 *
 * 交給使用端之資料：各事件之資料、tar.insert、tar.save、tar.del 所收之列與 mode='by-nto1' 之 funProc 所收之清單皆為複本(陣列與一般物件逐層複製，其餘之值如 Date、類別實例、函數沿用原參照)，就地修改不影響該輪其後之判定、快取與事件；同一事件之各監聽器收到同一份
 *
 * 前一輪未結束：觸發時前一輪仍在執行者略過本次，以同一物件 { event: 'compareAndSync', msg: 'previous round is still running, skip', round, numSkip, timeRun } 呼叫 srLog.info 並發 warn 事件(round 為執行中之輪，numSkip 為該輪起已略過之次數，timeRun 為該輪已執行之毫秒數)。不設逾時，亦不自動放行下一輪，否則兩輪會同時寫同一目標；故全部使用端函數(select、insert、save、del、funGetFiles、funGetVfpsSrc、funProc、funRemove、funPreEnd、funSyncStorage 等)與等待型事件之 pm 回覆須自帶時限，不落定者同步即停在該輪。warn 事件之監聽器出錯時記錄錯誤事件並發 error 事件，不改變執行中那一輪之結果
 *
 * 狀態資料夾：同一行程內各同步器之狀態資料夾不得相同或互相包含(依實際位置判定，跟進連結；實際位置無從取得者比對絕對路徑)，by-1to1 與 by-nto1 為 fdFromStorageTempHash，by-buffer 為其全部資料夾。與他同步器所使用者重疊者每輪以 'state folders are in use by another syncer in this process' 失敗，不呼叫任何使用端函數，對方 clear 後(仍有一輪執行中者，於該輪結束後)自動開始。只在同一份套件內偵測：不同行程之間，以及同一行程載入兩份本套件(不同版本，或原始碼與打包檔並用)者，彼此不知，須由使用端避免。by-orm 之一個目標亦只能有一個來源，不偵測
 *
 * 事件監聽器出錯：資料事件(insert、save、del、add、modify、remove、change、change-all)之監聽器逐一呼叫(wsemi evEmit)，某監聽器同步拋錯或其回傳之原生 Promise 被 reject 時，同輪其後之事件照發，同一事件之其餘監聽器亦照呼叫(等待型事件之同步拋錯除外，見下)；每個出錯各記一次錯誤事件(srLog.error，event 為 compareAndSync)、通知 trace 之 'fail' 並發送 error 事件(帶原始拋出值)，該輪 done 之 ok 為 false(reject 於該輪結束後才發生者不改該輪已回報之結果，亦不影響其後之輪)。等待監聽器之事件(waitEmitInsert 等為 true，監聽器第 2 參數為 pm)為回覆型：某監聽器同步拋錯即不再呼叫該事件之其餘監聽器；拋錯或 reject 即以該錯誤 reject pm 而結束等待，惟監聽器已先回覆者以其回覆為準(以尚未落定之 Promise 回覆者，仍等它落定)。監聽器回傳 pm 本身者，pm 被 reject 亦視同其出錯(同一拋出值因而可能通報兩次)。該事件無監聽器時不等待。error 事件之監聽器出錯時其餘照呼叫，不再發 error 事件，只由 wsemi 以 console.error 輸出固定詞彙與錯誤類型。未給 srLog 且無 error 監聽器時，監聽器之出錯不會有任何輸出(給 onTrace 者仍有 'fail' 通知)
 * @param {String} mode - 同步模式，可選 'by-orm'、'by-buffer'、'by-1to1'、'by-nto1'，其餘於呼叫當下同步拋 Error("invalid mode: must be one of 'by-orm', 'by-buffer', 'by-1to1', 'by-nto1'")
 * @param {Object} opt - 設定物件，須為一般物件(以 {} 或 Object.create(null) 建立)，只讀其自有屬性；除下列參數外，其餘設定會傳遞給對應模式的同步函數。給了類別實例、以 Object.create(設定) 建立之物件或陣列等者，其內之設定視為未給：timeInterval 等取預設，各模式每輪皆以 'invalid opt: must be a readable object' 失敗。各設定於呼叫當下讀取一次，其後修改 opt 不生效，須 clear 後重新建立；src、tar、srLog 沿用使用端之物件，其內之函數於每次使用時才取用。使用端函數、src 或 tar 讀取即拋錯者(如存取器拋錯)，各輪以 'invalid opt.<選項名>: must be a readable value' 失敗，不當成未給；onTrace 除外，讀取失敗者視為未給
 * @param {Object} [opt.src] - mode='by-orm' 時之資料來源，需提供 select 函數 (async)，讀取失敗時須拋錯；回傳非陣列、空陣列，或筆數少於目標(扣除已決定刪除而尚未刪掉之列)時該輪略過，不視為錯誤
 * @param {Object} [opt.tar] - mode='by-orm' 時之資料目標，需提供 select、insert、save、del 函數 (async)，其中 select 須回傳陣列(目標尚無資料時為空陣列)，回傳非陣列(undefined、null、物件、字串、數字等)不視同空陣列，該輪記錄錯誤事件並拋錯中止(發送 error 事件，目標端不寫入)，與來源無資料之略過分開。有寫入之輪於寫完後再呼叫一次 select，以重讀之實況判定各列是否已寫入(不解讀 insert、save、del 之回傳值)，故須讀得到剛寫入之資料；未寫入之列不列入事件並發送 error 事件。各步驟依 insert、save、del 之順序，某步驟拒絕即不執行其後步驟；未完成之刪除於下一輪補做，惟該記錄只在記憶體內，行程於新增之後、刪除之前結束者，重啟後目標筆數仍多於來源時每輪略過，須人工刪除多出之列。save 為合併式之目標，來源移除之欄位於目標保留舊值，該列每輪重寫
 * @param {String} [opt.key='time'] - mode='by-orm' 時用於排序與比對的 key，來源與目標各自之各列須為物件(陣列之洞與 null 亦不可)，key 值須為非空字串或有限數字且不得重複，不符(wsemi ltdtDiffByKey 1.9.60 起)時該輪於比對處拋錯(發送 error 事件，目標端不寫入)，修正資料後下一輪重新與目標比對
 * @param {Function} [opt.funGetFiles] - mode='by-buffer' 時取得來源檔案的函數 (async)，不是函數者該輪以 'invalid opt.funGetFiles: must be a function' 失敗；呼叫時傳入 (fdDw, opt)，opt 為使用端所給之同一物件，回傳值不檢查，交給 funProcGetFilesAfter 與 funSyncStorage；fdDw 為本輪專屬之下載歷史資料夾路徑，其名稱為20碼數字(17碼毫秒時間戳+3碼序號，同一毫秒內序號遞增)，各輪互異不共用，依名稱排序即為各輪順序；同一毫秒內超過1000輪時該輪拋錯。下載歷史區與歷史狀態區內，只有名稱為此格式且日期時刻有效者(含較早版本之14碼，只到秒)才計入、記錄與刪除，其餘之檔案與資料夾(含隱藏者)一律不動。本輪 funGetFiles 拋錯時其 fdDw 為下載未完成之資料夾(無完成狀態檔)，於其後之輪起依名稱與完成狀態檔逐一比對清除，其檔案不會進入儲存區；歷史保留數量 numKeep 只計下載完成之輪(資料夾與完成狀態檔同名皆在)。各資料夾(fdFromStorageTempHists、fdFromStorageTempHistStates、fdFromStorageTemp、fdFromStorage，useStorageHash 為 true 時另含 fdFromStorageHash)與本輪下載資料夾建立失敗(路徑已是檔案、上層無法建立或無權限等；指向資料夾之連結視為已存在)時該輪拋錯，不續行，訊息為固定文字 'failed to create <選項名>'(本輪下載資料夾為 'failed to create download folder')。完成狀態檔寫入失敗、來源端檔案暫存區清空失敗、檔案複製至暫存區失敗或儲存區Hash寫入失敗時該輪拋錯(發送 error 事件)，訊息依序為固定文字 'failed to write completion state file'、'failed to clean fdFromStorageTemp'、'failed to copy file to fdFromStorageTemp'、'failed to write storage hash'(不帶路徑)，系統錯誤碼(如 EPERM、EBUSY、ENOSPC)設於 Error 之 code，前三者發生時儲存區尚未同步(儲存區Hash檔尚不存在而於同步前建立失敗者亦同)。保留輪數內之歷史資料夾不是資料夾(如已換成連結)或無法讀取時，該輪拋錯 'failed to read history folder'(有系統錯誤碼者設於 code)，儲存區不動，否則只存在於該輪之檔案會自儲存區被移除；恢復後或該輪逾保留輪數後之各輪照常。清理下載歷史時刪除歷史資料夾或完成狀態檔失敗者，只記錄錯誤事件(event 為 proc-numKeep-fromStorageTempHists，msg 為 'failed to delete history folder' 或 'failed to delete completion state file'，另有 name 與有系統錯誤碼時之 code)，不中止該輪，該項目該輪不採用，之後各輪再刪除
 * @param {Function} [opt.funProcGetFilesBefore=null] - mode='by-buffer' 時於 funGetFiles 之前呼叫的函數 (async)，傳入 (fdDw)，其時該資料夾已建立而為空；不是函數者視為未給，拋錯或拒絕者該輪失敗
 * @param {Function} [opt.funProcGetFilesAfter=null] - mode='by-buffer' 時於 funGetFiles 之後呼叫的函數 (async)，傳入 (fdDw, funGetFiles 之回傳值)，可於 fdDw 內改名、增減檔案；其回傳值取代 funGetFiles 之回傳值而交給 funSyncStorage(未回傳者為 undefined)；不是函數者視為未給，拋錯或拒絕者該輪失敗而不採用本輪下載之檔案
 * @param {Function} [opt.funSyncStorage=null] - mode='by-buffer' 時自訂由暫存區同步至儲存區的函數 (async)，取代預設之同步(複製有異動者並刪除多出者)，傳入 (fdFromStorageTemp, fdFromStorage, funGetFiles 或 funProcGetFilesAfter 之回傳值)，須回傳布林值，為儲存區是否有異動(有則發送 change-all)；回傳非布林者該輪以 'invalid funSyncStorage result: must be a boolean' 失敗；不是函數者視為未給，採預設之同步，拋錯或拒絕者該輪失敗
 * @param {Boolean} [opt.allowEmptySource=false] - mode='by-buffer'、'by-1to1' 或 'by-nto1' 時，來源沒有任何檔案是否視為來源已清空而刪除目標端之資料。預設 false：funGetVfpsSrc 回傳空陣列而快取內有檔案(mode='by-1to1' 時新增之 funProc 以失敗結束者不計；處理中斷者，與 mode='by-nto1' 時 funProc 失敗之輪內者，可能已寫出故仍計)，或 by-buffer 保留之各輪皆無檔案而 fdFromStorage 內有項目時，該輪失敗而不刪除(未掛載之掛載點、離線之網路磁碟機、寫錯之資料夾都會列出空清單，無從分辨)。設為 true 前，須先確認列舉函數於來源離線時會拋錯，而不是回傳空清單。給了而非布林(含 'true'、1)者該輪以 'invalid opt.allowEmptySource: must be a boolean' 失敗。mode='by-orm' 不讀此選項(來源為空一律略過該輪)
 * @param {String} [opt.fdFromStorageTempHists='./_fromStorageTempHists'] - mode='by-buffer' 時來源端檔案下載歷史區資料夾。本參數與下列各資料夾選項之共同規則：給了而無效(非字串、空字串)者該輪以 'invalid opt.<選項名>: must be a non-empty string' 失敗(含 NUL 者為 'must not contain a NUL character'，純空白者為 'must be a non-blank string'，路徑中有一段為純空白者為 'must not contain a blank path segment')，不改用預設；同一同步器所用之各資料夾不得相同或互相包含(依實際位置判定，跟進連結)，重疊者該輪以 'invalid opt.<選項名>, …: must not be the same or contain one another' 失敗，實際位置無從判定者(如懸空連結)以 '…: must be paths whose real location can be read' 失敗；兩者皆先於建立、寫入與刪除任何資料夾。資料夾本身為連結(符號連結、目錄連結)者，每輪開始時換成其實際位置而於該輪全程使用，行為與直接給該位置者相同(含刪除該處多出之檔案)，傳給各函數與紀錄之路徑亦為該位置
 * @param {String} [opt.fdFromStorageTempHistStates='./_fromStorageTempHistStates'] - mode='by-buffer' 時來源端檔案下載歷史狀態區資料夾，規則同 fdFromStorageTempHists
 * @param {String} [opt.fdFromStorageTemp='./_fromStorageTemp'] - mode='by-buffer' 時來源端檔案暫存區資料夾(每輪清空)，規則同 fdFromStorageTempHists
 * @param {String} [opt.fdFromStorage='./_fromStorage'] - mode='by-buffer' 時來源端檔案儲存區資料夾(內容與保留各輪之檔案一致，多出者刪除)，規則同 fdFromStorageTempHists
 * @param {Number} [opt.numKeep=10] - mode='by-buffer' 時保留之下載歷史輪數(只計下載完成之輪)，須為 0 以上之整數(數字字串亦可)，0 視為 1(至少保留最新一輪)；未給(undefined、null)取預設 10；給了而無效(負數、小數、Infinity、'0x10' 等)者該輪以 'invalid opt.numKeep: must be a non-negative integer' 失敗(記錄錯誤事件)，不建立亦不刪除任何資料夾(決定刪除之保留數不改用預設，免以較少之保留數刪掉歷史)；opt 只讀自有屬性，opt 非一般物件者該輪以 'invalid opt: must be a readable object' 失敗
 * @param {Boolean} [opt.useStorageHash=false] - mode='by-buffer' 時是否於 fdFromStorageHash 內輸出 hash.json(儲存區第1層各檔案之 id 與 md5 清單)。為 true 時每輪計算儲存區實際內容並與 hash.json 比對，本輪同步有異動或兩者不同(如之前之輪寫入 hash.json 失敗)皆視為有異動(發送 change-all)並重寫 hash.json；hash.json 以原子寫入(先寫同資料夾暫存檔再改名，寫入中途失敗時原檔仍完整)；hash.json 尚不存在時於同步前先以儲存區現況建立；比對時兩者皆依 id 排序，只有順序不同者不算異動；內容無法解析(檔首之 BOM 不影響解析)者重寫並視為有異動，讀取失敗(含取其狀態失敗，不視為尚不存在)時該輪拋錯 'failed to read storage hash'(系統錯誤碼設於 Error 之 code)。儲存區 fdFromStorage 之檔案無法列舉(不存在或無法讀取)時該輪拋錯 'failed to list fdFromStorage'(系統錯誤碼設於 Error 之 code)
 * @param {String} [opt.fdFromStorageHash='./_fromStorageHash'] - mode='by-buffer' 且 useStorageHash 為 true 時 hash.json 所在資料夾，規則同 fdFromStorageTempHists；useStorageHash 非 true 時不讀取
 * @param {String} [opt.fdSrcStorage] - mode='by-1to1' 時之來源端檔案儲存區資料夾，須已存在(可為指向資料夾之連結)，否則該輪以 'invalid opt.fdSrcStorage: must be an existing directory' 失敗；只讀取，故可與他同步器共用(如 by-buffer 之 fdFromStorage)，惟不得與 fdFromStorageTempHash、fdSelfStorage 相同或互相包含
 * @param {String} [opt.fdSelfStorage='./_selfStorage'] - mode='by-1to1' 時之本地端檔案儲存區資料夾，規則同 fdFromStorageTempHists。各同步器只處理自己快取內之檔案，故可共用，惟兩個來源有同名檔者後寫者覆蓋前者，不偵測
 * @param {String} [opt.fdFromStorageTempHash='./_fromStorageTempHash'] - mode='by-1to1' 或 'by-nto1' 時來源端檔案hash暫存區資料夾，規則同 fdFromStorageTempHists，其內 hash.json 為各檔案hash快取，內容須為陣列(檔首之 BOM 不影響解析)，各項為 { id, hash }，hash 為已處理成功之檔案內容 md5；尚未處理成功者 hash 帶有標記而必不等於任何檔案之 md5：修改或刪除未完成者為 'undone:<原 md5>'，從未新增成功者為 'undone-add:<該次之 md5>'(處理中、處理中斷、處理後之寫入失敗，或 mode='by-nto1' 時 funProc 失敗，可能已寫出)或 'failed-add:<該次之 md5>'(mode='by-1to1' 時該檔之 funProc 以失敗結束)，兩者只於來源清單為空時之處置不同(見 opt.allowEmptySource)。有異動之輪於呼叫任何回呼之前先將本輪各異動檔標為未完成並寫入，全部處理後再寫入結果(mode='by-nto1' 而 funProc 失敗者不寫入結果，維持呼叫前之內容；只有檔案順序不同之輪，各檔於呼叫前皆標為 'undone:<原 md5>'，未完成者下一輪以全部檔案列於 diff 再呼叫，並有含全部檔案之 modify 事件，內容未變者亦然)，故行程中斷、回呼失敗或第二次寫入失敗者，下一輪必重做(來源已恢復成原內容者亦然)；第一次即寫入失敗者該輪不呼叫任何回呼。沒有異動之輪不寫入。較早版本所寫之快取照常使用；快取檔無法解析或解析後非陣列(null、數字、字串、物件等)時，不視同無快取，該輪記錄錯誤事件(event 為 proc)並中止(回傳 bErr 為 true，不呼叫 funProc 與 funRemove，快取檔維持原樣)，須由使用端修正或刪除該快取檔。快取檔讀取(含取其狀態失敗，不視同首次執行；含無法解析)或寫入失敗時該輪同樣記錄錯誤事件並回傳 bErr 為 true，msg 為固定文字 'failed to read hash cache' 或 'failed to write hash cache'(不含檔案內容與路徑)，系統錯誤碼設於該紀錄之 code；快取檔以原子寫入(先寫同資料夾暫存檔再改名)，寫入中途失敗時原檔仍完整。hash暫存區與 mode='by-1to1' 之本地端檔案儲存區 fdSelfStorage 建立失敗(路徑已是檔案等)時該輪同樣記錄錯誤事件並回傳 bErr 為 true，msg 為固定文字 'failed to create fdFromStorageTempHash' 或 'failed to create fdSelfStorage'，不呼叫 funGetVfpsSrc、funProc 與 funRemove
 * @param {Function} [opt.funGetVfpsSrc] - mode='by-1to1' 或 'by-nto1' 時取得來源檔案清單的函數 (async)，須回傳陣列，回傳非陣列者該輪以 'invalid funGetVfpsSrc result: must be an array' 失敗，讀取失敗時須拋錯，空陣列之處置見 opt.allowEmptySource；各項須為物件而含 name(檔名)與 path(檔案路徑，由套件讀取其內容計算 hash)：不是物件者(含陣列之洞與 null)以 'invalid funGetVfpsSrc result[<序號>]: must be an object' 失敗，path 不是非空字串者以 'invalid funGetVfpsSrc result[<序號>].path: must be a non-empty string' 失敗；各項以 name 為主鍵與快取比對，name 須為非空字串且清單內不得重複；不符(wsemi ltdtDiffByKey 1.9.60 起)時該輪記錄錯誤事件(event 為 proc)並中止(回傳 bErr 為 true，不呼叫 funProc 與 funRemove，快取檔維持原樣)，清單修正後之下一輪對舊快取比對，不遺失
 * @param {Function} [opt.funProc] - mode='by-1to1' 或 'by-nto1' 時處理檔案的函數 (async)。mode='by-1to1' 時逐檔以 ({ fn, fpSrc, fpTar }, type) 呼叫，fn 為檔名，fpSrc 為 '<fdSrcStorage>/<檔名>'，fpTar 為 '<fdSelfStorage>/<檔名>'，type 為 'add' 或 'modify'，寫至他處者可回傳 { fpTar } 供紀錄；mode='by-nto1' 時每輪以 ({ add, diff, del, same }) 呼叫一次，各為 { id, hash } 之陣列，id 為檔名。回傳值、Promise、thenable、同步拋錯、非同步拒絕皆同一處置：拋錯或拒絕時記錄錯誤事件(event 為 proc-add-call-funProc、proc-modify-call-funProc)，bErr 為 true。mode='by-1to1' 時逐檔計：成功之檔更新快取並列入事件，失敗之檔於快取內留為未完成、不列入事件，於下一輪重做；mode='by-nto1' 時整批計：失敗者該輪各異動檔皆留為未完成、不發資料事件，全部於下一輪重做；失敗前可能已寫出部分檔案，故其後來源清單為空時該輪仍失敗而不刪除，來源確已清空者須給 opt.allowEmptySource 為 true；所收各清單(add、diff、del、same)之先後不是來源之順序(diff、same 依快取內之順序)，合併須依順序者以 funGetVfpsSrc 所得之清單為準。須可重複執行：行程於處理中結束，或處理後之快取寫入失敗，已處理之檔案下一輪會再做一次。從未新增成功之檔於重做時仍以 'add'(by-nto1 為 add 清單)送出。mode='by-1to1' 而來源同時有只差大小寫之兩檔名，於不分大小寫之檔案系統上移除其一者，另一檔於下一輪以 'modify' 再處理一次(見 opt.funRemove)
 * @param {Function} [opt.funRemove] - mode='by-1to1' 時移除檔案的函數 (async)，逐檔以 ({ fn, fpSrc, fpTar }, 'remove') 呼叫，fpSrc 為空字串，其餘同 funProc；回傳值與拋錯之處置同 funProc(event 為 proc-remove-call-funRemove)，亦須可重複執行，檔案已不存在也應視為成功(如 fs.rmSync(fp, { force: true }))：新增失敗之檔其來源隨後移除者亦呼叫本函數，以清除新增時可能已寫出之檔案。待刪檔名之目標檔即來源另一檔之目標檔者(只改大小寫之改名，於不分大小寫之檔案系統上)不呼叫而視為已移除，惟該另一檔於同一輪處理失敗者留為未完成、不列入事件，於下一輪一併重做。其判定只看 '<fdSelfStorage>/<檔名>'：取其狀態失敗(占用、無權等)者不呼叫本函數而記為失敗，msg 為固定文字 'failed to read the state of the target file'(系統錯誤碼設於該紀錄之 code)，於下一輪重做；檔案系統不提供檔案識別且實際路徑亦分不出者無從判定，照常呼叫；funProc 自訂目標檔名者，本函數須自行確認該檔未由來源之另一檔名寫入
 * @param {Function} [opt.funPreEnd] - mode='by-1to1' 時於該輪各檔處理後、寫入處理結果之快取前呼叫的函數 (async)，無異動之輪亦呼叫，於此之前即中止之輪(選項或清單無效、快取讀不到、呼叫回呼前之快取寫入失敗等)不呼叫；失敗時只記錄錯誤事件，不使該輪失敗
 * @param {Number} [opt.timeInterval=20000] - 同步觸發間隔時間（毫秒），須為 1 至 2147483647 之整數（數字字串亦可），預設每 20 秒執行一次（1 分鐘 3 次）；非預期之輸入（0、負數、小數、Infinity、NaN、超過 2147483647 者〔setInterval 會將之當成 1 毫秒〕、'0x10' 等）視為未給，改用預設 20000，不拋錯；opt 只讀自有屬性
 * @param {boolean} [opt.waitEmitInsert=false] - 發送 insert（或 add）事件時是否等待監聽器 resolve，須為原始布林值，非預期之輸入視為未給（取預設），只讀 opt 自有屬性（不讀 Object.prototype 上之同名鍵）
 * @param {boolean} [opt.waitEmitSave=false] - 發送 save（或 modify）事件時是否等待監聽器 resolve，輸入規則同 waitEmitInsert
 * @param {boolean} [opt.waitDel=false] - 發送 del（或 remove）事件時是否等待監聽器 resolve，輸入規則同 waitEmitInsert
 * @param {boolean} [opt.waitEmitChange=false] - 發送 change 事件時是否等待監聽器 resolve，輸入規則同 waitEmitInsert
 * @param {boolean} [opt.waitEmitChangeAll=false] - 發送 change-all 事件時是否等待監聽器 resolve，輸入規則同 waitEmitInsert
 * @param {Object} [opt.srLog=null] - log 器，需提供 info、error 函數(以方法呼叫，保留接收者 this，故以類別實作之 log 器可用；未給或不是函數者該項不輸出)；錯誤紀錄之錯誤帶字串 code 者(如系統錯誤碼)併記於 code 欄，msg 與 code 皆遮憑證；其函數拋錯或回傳之 Promise 被 reject 皆忽略
 * @param {Function} [opt.onTrace=null] - 觀察回調函數，於內部事件發生當下同步呼叫，傳入一個凍結之事件物件 { type, ... }，供測試以事件(而非等待時間)同步與診斷。type 為 'tick' 時為每次計時觸發(含 n 為累計第幾次觸發自 1 起，locked 為上一輪尚未結束而跳過本輪，為 true 時不會有後續 begin)；'begin' 時為一輪同步開始(含 round 為第幾輪自 1 起，只計實際執行之輪，跳過者不計)；'emit' 時為即將發送一個事件(含 round，name 為事件名稱 'insert'、'save'、'del'、'add'、'modify'、'remove'、'change'、'change-all'，kind 為 name 是 'change' 時之 type 否則為 null，size 為該事件 items 筆數，name 是 'change-all' 時為 null)；'fail' 時為一輪同步出錯(含同步函數已記錄之各筆錯誤與資料事件監聽器出錯)且即將發送 error 事件(含 round，msg 為錯誤訊息字串，不傳出 Error 物件，請由 error 事件取得；一輪內可能有多個，監聽器之 reject 亦可能晚於該輪之 done)；'done' 時為一輪同步結束且鎖已釋放(含 round，ok 為是否未出錯，b 為該輪是否有異動，bErr 為同步函數是否回報錯誤旗標)；'clear' 時為 clear 被呼叫(僅首次)。clear 後不再通知任何事件，進行中之輪的後續事件亦然。回調不帶接收者呼叫，其拋錯與回傳值(含回傳 Promise 之 rejection)皆忽略，不影響同步，預設 null
 * @returns {EventEmitter} 回傳事件發送器並提供 clear 函數停止同步。mode='by-orm' 可監聽 insert、save、del、change、change-all 事件；mode='by-buffer' 可監聽 change-all 事件；mode='by-1to1' 或 'by-nto1' 可監聽 add、modify、remove、change、change-all 事件；各模式皆可監聽 error 與 warn 事件。clear 後不再觸發新的一輪，於 opt.onTrace 或 srLog.info 之函數內呼叫者，該次觸發亦不開始且不發 warn 事件；執行中之輪仍會做完(含其事件)，其狀態資料夾於該輪結束後才釋放
 */
function WDataSyncer(mode, opt = {}) {

    //check
    if (mode !== 'by-orm' && mode !== 'by-buffer' && mode !== 'by-1to1' && mode !== 'by-nto1') {
        throw new Error(`invalid mode: must be one of 'by-orm', 'by-buffer', 'by-1to1', 'by-nto1'`)
    }

    //rd, 讀取opt之執行參數: 只讀opt自有屬性, 給了而無效者取預設(寬鬆, K3)
    let rd = getOptReader('w-data-syncer WDataSyncer', opt)

    //optSnap, opt於呼叫當下之快照(每鍵只讀一次), 其後各輪只用此份: 呼叫後修改opt不生效, 否則一輪之中或各輪之間之資料夾、主鍵等會不一致
    let optSnap = rd.rest()

    //timeInterval, 1至2147483647之整數(毫秒, 數字字串亦可), 超出setInterval之上限者會被當成1毫秒, 故無效者取預設
    let timeInterval = rd.int('timeInterval', 20000, { use: 'timer', min: 1 }, 'an integer from 1 to 2147483647')

    //waitEmitInsert
    let waitEmitInsert = rd('waitEmitInsert', false, isbol, 'a boolean', 'false')

    //waitEmitSave
    let waitEmitSave = rd('waitEmitSave', false, isbol, 'a boolean', 'false')

    //waitDel
    let waitDel = rd('waitDel', false, isbol, 'a boolean', 'false')

    //waitEmitChange
    let waitEmitChange = rd('waitEmitChange', false, isbol, 'a boolean', 'false')

    //waitEmitChangeAll
    let waitEmitChangeAll = rd('waitEmitChangeAll', false, isbol, 'a boolean', 'false')

    //srLogInfo, srLogError
    let { srLogInfo, srLogError } = getSrLog(optSnap)

    //trace, 觀察回調(opt.onTrace), 未給時為null
    let trace = getTrace({ onTrace: rd.read('onTrace') })

    //cleared, 是否已clear, 供trace於clear後不再通知
    let cleared = false

    //round, info, 目前這一輪之序號與結果, 因有lock故同時只會有一輪, 供trace使用
    let round = 0
    let info = { ok: true, b: false, bErr: false }

    //own, release, 本同步器所用狀態資料夾之登記與釋放
    let { own, release } = genFolderOwner()

    //paths, 各輪之相對路徑皆以建立當時之工作目錄為準
    let paths = genPathFixer()

    //ksDelWait, by-orm已決定刪除而尚未刪掉之主鍵, 由syncByOrm讀寫, 只在記憶體內
    let ksDelWait = new Set()

    //ev
    let ev = evem()

    //reportError, 一輪同步之錯誤(同步流程拋錯, 或資料事件監聽器之同步拋錯與回傳之Promise被reject): 該輪記為失敗, 記錄錯誤事件, 通知trace並發送error事件.
    //  inf與rd為出錯者所屬那一輪之結果物件與序號(監聽器之reject可能於該輪結束後才發生, 不得算到其後之輪).
    //  logged為是否已由同步函數記錄, 已記錄者不重複記錄
    let reportError = (err, inf, rd, logged = false) => {
        inf.ok = false
        if (!logged) {
            srLogError({ event: 'compareAndSync', ...getErrFields(err) })
        }
        if (trace && !cleared) {
            trace('fail', { round: rd, msg: getErrorMessage(err) })
        }
        //error事件之派發不帶funError(其監聽器出錯時若再走本函數即遞迴), 由evEmit隔離並以診斷出口呈現
        evEmit(ev, 'error', [err], { tag: 'w-data-syncer' })
    }

    //emitWarn, 發送warn事件(通知型), 屬觸發被略過之通知而非執行中那一輪, 故其監聽器出錯不改該輪之結果, 只記錄並發error事件
    let emitWarn = (msg) => {
        evEmit(ev, 'warn', [msg], {
            funError: (err) => {
                srLogError({ event: 'compareAndSync', ...getErrFields(err) })
                evEmit(ev, 'error', [err], { tag: 'w-data-syncer' })
            },
            tag: 'w-data-syncer',
        })
    }

    //emitWait, 發送資料事件. 監聽器由evEmit逐一呼叫, 監聽器出錯交reportError, 同輪其後之事件照發:
    //  不等待者為通知型, 某監聽器出錯其餘照呼叫; 等待者(帶pm)為回覆型, 某監聽器同步拋錯即中止其餘監聽器(避免其後者對同一pm回覆)並使pm落定
    let emitWait = async (name, data, useWait) => {
        if (trace && !cleared) {
            let isChange = name === 'change'
            let items = isChange ? get(data, 'items') : data
            trace('emit', {
                round,
                name,
                kind: isChange ? get(data, 'type', null) : null,
                size: name === 'change-all' ? null : size(items),
            })
        }

        //d, 交給監聽器者為複本, 監聽器就地改動者不影響同輪其後之事件; 無監聽器者不複製
        let d = ev.listenerCount(name) > 0 ? copyData(data) : data

        //funError, 帶本事件所屬那一輪
        let inf = info
        let rd = round
        let funError = (err) => {
            reportError(err, inf, rd)
        }
        if (useWait) {
            //無監聽器時無人能回覆pm, 不建pm也不等待, 否則該輪永不結束而lock不解除
            if (ev.listenerCount(name) === 0) {
                return
            }
            let pm = genPm()
            evEmit(ev, name, [d, pm], {
                funSettle: (err) => {
                    pm.reject(err)
                },
                funError,
                tag: 'w-data-syncer',
            })
            await pm
                .catch(() => {})
        }
        else {
            evEmit(ev, name, [d], { funError, tag: 'w-data-syncer' })
        }
    }

    //compareAndSync
    let compareAndSync = async () => {

        //check, opt給了而非一般物件者, 寫入之目標與資料夾等無從得知, 每輪皆失敗(不改用預設)
        rd.assertOpt()

        //r
        let r = null
        if (mode === 'by-orm') {
            r = await syncByOrm(rd.strictRaw('src'), rd.strictRaw('tar'), optSnap, { ksDelWait })
        }
        else if (mode === 'by-buffer') {

            //funGetFiles, 第2引數為使用端自己之opt, 套件不再讀取
            let funGetFiles = rd.strictRaw('funGetFiles')
            r = await syncByBuffer(isfun(funGetFiles) ? (fdDw) => funGetFiles(fdDw, opt) : funGetFiles, optSnap, { own, paths })
        }
        else if (mode === 'by-1to1') {
            r = await syncBy1To1(optSnap, { own, paths })
        }
        else if (mode === 'by-nto1') {
            r = await syncByNTo1(optSnap, { own, paths })
        }

        //info
        info.b = get(r, 'b') === true
        info.bErr = get(r, 'bErr') === true

        //errs, 同步函數已記錄之錯誤, 取出後先逐一通報, 再發資料事件; 為內部欄位, 不得留在事件資料內
        let errs = get(r, 'errs')
        if (size(errs) > 0) {
            delete r.errs
            each(errs, (err) => {
                reportError(err, info, round, true)
            })
        }

        //check, 跳過同步或無異動時不發送事件
        if (!get(r, 'b')) {
            return
        }

        if (mode === 'by-orm') {
            let nInsert = size(r.insert)
            let nSave = size(r.save)
            let nDel = size(r.del)
            if (nInsert > 0) {
                await emitWait('insert', r.insert, waitEmitInsert)
                await emitWait('change', { type: 'insert', items: r.insert }, waitEmitChange)
            }
            if (nSave > 0) {
                await emitWait('save', r.save, waitEmitSave)
                await emitWait('change', { type: 'save', items: r.save }, waitEmitChange)
            }
            if (nDel > 0) {
                await emitWait('del', r.del, waitDel)
                await emitWait('change', { type: 'del', items: r.del }, waitEmitChange)
            }
            await emitWait('change-all', r, waitEmitChangeAll)
        }
        else if (mode === 'by-buffer') {
            await emitWait('change-all', r, waitEmitChangeAll)
        }
        else if (mode === 'by-1to1' || mode === 'by-nto1') {
            let nAdd = size(r.add)
            let nModify = size(r.modify)
            let nRemove = size(r.remove)
            if (nAdd > 0) {
                await emitWait('add', r.add, waitEmitInsert)
                await emitWait('change', { type: 'add', items: r.add }, waitEmitChange)
            }
            if (nModify > 0) {
                await emitWait('modify', r.modify, waitEmitSave)
                await emitWait('change', { type: 'modify', items: r.modify }, waitEmitChange)
            }
            if (nRemove > 0) {
                await emitWait('remove', r.remove, waitDel)
                await emitWait('change', { type: 'remove', items: r.remove }, waitEmitChange)
            }
            await emitWait('change-all', r, waitEmitChangeAll)
        }

    }

    //timer
    let lock = false
    let nTick = 0
    let numSkip = 0
    let tsRound = 0
    let timer = setInterval(() => {

        //trace
        nTick++
        if (trace && !cleared) {
            trace('tick', { n: nTick, locked: lock })
        }

        //check, 使用端可能於觀察回調或log器之函數內呼叫clear, 每次交還控制權後須再查: 已清除者狀態資料夾可能已釋放, 不得再開始一輪或送事件
        if (cleared) {
            return
        }

        //check
        if (lock) {
            numSkip++
            let msg = { event: 'compareAndSync', msg: 'previous round is still running, skip', round, numSkip, timeRun: Date.now() - tsRound }
            srLogInfo(msg)
            if (!cleared) {
                emitWarn(msg)
            }
            return
        }
        lock = true
        numSkip = 0
        tsRound = Date.now()

        //round, info
        round++
        info = { ok: true, b: false, bErr: false }
        if (trace && !cleared) {
            trace('begin', { round })
        }
        if (!cleared) {
            srLogInfo({ event: 'compareAndSync', msg: 'start...' })
        }

        //check, 於上列通知或紀錄內清除者, 本輪不執行; 其時已上鎖故clear未釋放狀態資料夾, 於此釋放
        if (cleared) {
            lock = false
            release()
            return
        }

        //compareAndSync
        compareAndSync()
            .catch((err) => {
                reportError(err, info, round, isLogged(err))
            })
            .finally(() => {

                //解鎖與釋放狀態資料夾須先於紀錄與通知
                lock = false
                if (cleared) {
                    release()
                }

                srLogInfo({ event: 'compareAndSync', msg: 'done' })
                if (trace && !cleared) {
                    trace('done', { round, ok: info.ok, b: info.b, bErr: info.bErr })
                }
            })

    }, timeInterval)

    //clear
    let clear = () => {

        //先標記再通知: 使用端於此通知內再呼叫clear者不重複通知
        let isFirst = !cleared
        cleared = true
        clearInterval(timer)
        if (trace && isFirst) {
            trace('clear', {})
        }

        //release, 仍有一輪執行中者, 於該輪結束後才釋放
        if (!lock) {
            release()
        }

    }

    //save
    ev.clear = clear

    return ev
}


export default WDataSyncer
