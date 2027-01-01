import path from 'path'
import get from 'lodash-es/get.js'
import each from 'lodash-es/each.js'
import map from 'lodash-es/map.js'
import filter from 'lodash-es/filter.js'
import some from 'lodash-es/some.js'
import every from 'lodash-es/every.js'
import trim from 'lodash-es/trim.js'
import size from 'lodash-es/size.js'
import join from 'lodash-es/join.js'
import evem from 'wsemi/src/evem.mjs'
import evEmit from 'wsemi/src/evEmit.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import isstr from 'wsemi/src/isstr.mjs'
import isobj from 'wsemi/src/isobj.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import isarr from 'wsemi/src/isarr.mjs'
import isnum from 'wsemi/src/isnum.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import setOwnKey from 'wsemi/src/setOwnKey.mjs'
import maskDiagErr from 'wsemi/src/maskDiagErr.mjs'
import fsGetEntryKind from 'wsemi/src/fsGetEntryKind.mjs'
import fsReadText from 'wsemi/src/fsReadText.mjs'
import chkFsResult from 'wsemi/src/chkFsResult.mjs'
import pmQueue from 'wsemi/src/pmQueue.mjs'
import ltdtDiffByKey from 'wsemi/src/ltdtDiffByKey.mjs'
import fsWatchFolder from 'wsemi/src/fsWatchFolder.mjs'
import fsGetAbsPath from 'wsemi/src/fsGetAbsPath.mjs'
import wdc from 'w-data-csv/src/WDataCsv.mjs'
import { msStable, isIgnored, getState, isSameState, isOldState, listStates, listFiles } from './_csvKit.mjs'
import { getErrText, copyData } from './_syncKit.mjs'


//msLook, 尚未寫完之檔每隔此毫秒數再取一次狀態
let msLook = 500

//msRetry, 讀取失敗之檔至少隔此毫秒數才重試
let msRetry = 1000

//msReady, select()等監看之初次掃描完成之上限(毫秒), 逾時即直接核對磁碟
let msReady = 5000

//msWaitMax, 單次select()等待一個持續寫入之檔之上限(毫秒)
let msWaitMax = 30000

//numBase, 單次select()重定基準時刻之次數上限
let numBase = 5

//msgFolder, msgLoad, msgCleared, select()拒絕之固定訊息
let msgFolder = 'failed to select: the watched path is not an existing folder'
let msgLoad = 'failed to select: some csv files are not loaded'
let msgCleared = 'failed to select: the source is cleared'


/**
 * 檔案CSV來源數據供給器
 *
 * 事件監聽器出錯：change 事件之監聽器逐一呼叫(wsemi evEmit)，某監聽器同步拋錯或其回傳之原生 Promise 被 reject 時，其餘監聽器照呼叫、同次改檔之其後事件照發；每個出錯各依下述〈錯誤〉呈現。
 *
 * 錯誤：載入、檢測、比對、轉換與 change 監聽器之錯誤，有 error 監聽器者發 error 事件，引數為 (err, { op, fn })，err 為原錯誤，op 為 'readInsert'、'readSave' 或 'remove'，fn 為該檔相對於監看資料夾之路徑；沒有 error 監聽器者以 console.log('<op> catch', err) 輸出，其中之憑證經遮罩。同一檔因同一原因再次載入失敗者不重複通報：讀取失敗(占用、無權等)者至原因改變或成功後再失敗才再通報，檢測、比對與轉換失敗者於檔案再有異動時亦再通報。監看器自身之錯誤不在此列。
 *
 * 讀取失敗之重試：因占用、無權等而讀取失敗之檔，監看期間以至少 1 秒之間隔自行重試，成功後照常送出 change 事件，不需呼叫 select()；檢測、比對與轉換失敗者不自行重試，於檔案異動或下一次 select() 時再試。
 *
 * 檔案與欄位：檔首之 BOM(U+FEFF)去除一個。各欄依 heads 之順序對應，與欄名之內容無關(可含逗號、點等)；該列缺少之欄為空字串；超出 heads 之欄，整份檔案內皆為空字串或只有空白者(列尾之逗號)不輸出，任一列有值者以 '_<序號>' 為名保留。以本供給器為 by-orm 之來源而目標端不儲存該欄者，每輪皆會被視為有差異而以 'some rows in the target are unchanged' 報錯，須將欄名補進 heads 或以 converter 去除該欄。不同子資料夾之同名檔各自獨立。
 *
 * 監看範圍：監看資料夾內(含下層)之全部檔案，不分副檔名，皆視為 CSV；其內之連結跟進(連結成環者不重複走入)；檔名以 '~' 結尾者與編輯器之暫存檔(如 .swp)固定略過。
 *
 * 寫入中之檔：檔案之修改、變更、建立三個時刻之最大者距今不足 2 秒(或在未來)者，須再觀察到大小與各時刻連續 2 秒不變才讀，較舊者立即讀；讀取前後狀態不同者重讀。寫入停頓超過 2 秒者無法分辨，會讀得未完成之內容，故產出端請先寫暫存檔再改名：暫存檔須置於監看資料夾之外(同一磁碟)，或以 '~' 結尾命名。
 *
 * select：回傳全部檔案之資料列，建立後直接呼叫 select() 即可。呼叫期間一直在來源內之資料列必在結果內，期間換到另一個檔者亦然，不能保證時拒絕(見〈select 之拒絕〉)，例外只有〈select 之限制〉所列三項。先等監看之初次掃描完成，至多 5 秒，再核對磁碟：列舉監看範圍內之全部檔案，逐檔確認記憶體內者與磁碟相同(大小與三個時刻同載入當時)，磁碟有而記憶體沒有者與狀態不同者排入載入或重讀，磁碟已無者移除(事件皆照常送出)，每一檔皆於呼叫之後確認過即回傳；故不取決於監看是否收到事件。核對期間有檔案消失、重讀後少了原有之資料列(以主鍵判定，經 converter 濾掉或改寫主鍵者亦是)，或從未載入之檔於首次載入之前又有異動而不能證明只有附加者(列舉當時之內容仍完整留在檔首即為只有附加；當時結尾尚不完整之字元、已配置而尚未填入之空間不計)，資料列可能已移到先前確認過之檔，故重新列舉全部檔案並全部重新確認，至多 5 次。確認之後才有之異動與其後才出現之檔不等待，故多個檔案輪流附加、不斷有新檔寫入時不會使呼叫一直不回傳；仍會等列舉到而剛寫過之檔各有 2 秒不變。寫入期間讀不到之新檔(以複製放入者通常如此)無從證明只有附加，仍計為重新確認：連續放入者請先寫暫存檔再改名(見〈寫入中之檔〉)。結果不是所有檔案同一瞬間之內容。剛寫過而從未載入之檔於列舉時因此多讀一次，列舉期間又有異動者於列舉結束時再讀一次；其內容由同時進行之各次呼叫共用，於該檔載入或最後一個持有之呼叫結束時釋放。以本供給器為來源之 WDataSyncer 之 by-orm 於等待期間照常每次觸發發出 warn 事件，不報錯。曾載入成功而後來內容改壞(檢測、比對或轉換失敗)之檔不拒絕，回傳其上一份有效內容。不同檔案間之主鍵重複不在此檢查，由 WDataSyncer 之 by-orm 於比對時報錯。
 *
 * select 之拒絕：不以部分檔案之資料列代替，否則下游會把缺少之資料列當成已移除而刪除；原因排除後之呼叫即恢復。①以 'failed to select: some csv files are not loaded' 拒絕：有檔案存在而尚無可用資料(檢測或轉換失敗，且先前未曾載入成功)；有檔案因占用、無權等而讀不到現況；監看範圍內任一層列舉或取狀態失敗(無權之子資料夾、目標不存在之連結等；有系統錯誤碼者設於 code)，此時不移除任何檔；某一檔案持續寫入，單次呼叫已等待其 30 秒(逐檔計算，自呼叫起算，其他檔案之載入與 converter 之時間不計)；重新確認 5 次後仍不斷有檔案消失、減少資料列，或於首次載入之前又有附加以外之異動。②以 'failed to select: the watched path is not an existing folder' 拒絕：fd 不是既有資料夾(不存在、為檔案，或為指向檔案或懸空之連結)，含初次掃描完成後才消失(移走、離線)者；fd 成為資料夾後監看自動開始或恢復。既有而沒有檔案之資料夾回傳空陣列。③以 'failed to select: the source is cleared' 拒絕：clear 之後，等待中與其後之呼叫皆是；需要最後之資料者，於 clear 之前呼叫 select() 取得。
 *
 * clear：停止監看。已排隊而尚未開始之載入與移除不執行；進行中之那一個檔讀完或轉換完即停，不更新資料，不送 change 與 error 事件。change 監聽器於呼叫 clear 之後才出錯者，錯誤改輸出至 console。
 *
 * select 之限制：保證之例外只有三項。①一列於某檔兩次載入之間搬入又搬走，或於一次列舉期間在檔案間移動，而其原檔從未載入亦未被該次列舉看到(隨即刪除，或連續移動)者，查不出；剛寫過而從未載入之檔於首次載入之前只有附加，而原有之列因所附加之內容不再有效(converter 依其後之列濾掉，或最後一列尚無換行而被接續成另一列)，同時移到先前確認過之檔者，亦查不出；該類檔之最後一列沒有換行，其主鍵在列尾而以無效字元(不是 UTF-8 者，如 Big5 之檔，或 U+FFFD)或 NUL 結尾，並被改寫成另一列者亦同。該次結果可能缺少該列，下一次呼叫即有。②一列移到曾載入而現內容不合格之檔(如主鍵重複)者，該檔以其最後之有效內容計，故結果缺少該列，至該檔修正為止；不因此拒絕，否則一檔長期不合格會使全部同步停擺。③同一檔持續以不到 2 秒之間隔寫入，或多個檔案持續消失、減少資料列者(含 converter 只留部分列者，見〈select 與 converter〉)，拒絕，不是缺列。以本供給器為來源之 by-orm 遇①②，而來源筆數不少於目標者(少於者整輪略過)，會刪除目標端之該列，待結果再有該列時重新新增，目標端另記之欄位因此遺失。另，資料列由一檔移到另一檔時，先加入再移除者兩檔可能同時有該列，結果內亦可能重複，by-orm 該輪以主鍵重複報錯而不寫入，移除後即恢復；先移除再加入者，其間來源沒有該列，by-orm 可能刪除後再新增。
 *
 * select 與 converter：converter 內不可等待同一供給器之 select()，該檔之載入或重讀等 converter 結束，而 select() 等該檔處理完，兩者互等而不落定；此情形不偵測。converter 只留部分資料列(如最後 N 列、最近一段時間)而使舊列隨附加退出者，每次附加都算減少資料列，多個檔案頻繁附加時 select() 會一直拒絕：這類篩選請放在 select() 之後。
 *
 * 再次收到新增：已載入之檔再次收到新增(如監看之資料夾移走再復原)視同該檔變更：檔案狀態與載入當時相同者不重讀，不同者重讀並與記憶體內之資料比對，只送出差異；內容未變者不送出事件。原無資料列而重讀後仍無資料列之檔亦不送出事件。
 *
 * 交給使用端之資料：change 事件之資料、select() 之結果與 converter 所收之列皆為複本，就地修改不影響本供給器其後之比對與結果；同一事件之各監聽器收到同一份。
 *
 * 轉換：給了 converter 者，每次載入或重讀一個檔只呼叫一次，傳入該檔全部之列；change 事件之 ltdtFmt 與 select() 皆取自同一次之結果，事件內之 ltdt 為轉換前之列，比對亦只用轉換前之列。首次載入之 insert 與檔案移除之 del，其 ltdtFmt 為該檔全部轉換後之列；其餘之事件只含來自該事件各列者，新增與修改取自該次之結果，刪除取自上一次之結果，依 converter 所回傳之順序。轉換後之列來自哪一列，依序以下列認定：為所收之同一物件(就地修改)；其餘以 key 之值(數字與同值之數字字串視為相同)，須各列皆對得上且互不相同；否則筆數相同者依位置；再否則只取 key 對得上者。皆對不上者(如合計列)不列入該事件，只在 select() 內。
 *
 * 資料列處理：解析CSV後先剔除空列(無欄位，或全部欄位皆為空白字串，如空行、只有逗號之行、只有空白之行；只要有任一欄位非空白即保留)，其餘列不動。記憶體只存可比對之資料：首次載入(及舊側無資料之存檔)時，新資料須先通過與 wsemi ltdtDiffByKey 相同之檢測(各列須為物件且有key欄位，key值須為非空字串或有限數字，同一檔內key不得重複)，不符則不寫入記憶體、不送出insert(壞資料不進記憶體，亦不送到下游)，檔案修正後之下一次變更視同首次載入，以insert送出全部。檔案內容變更時以key對記憶體內該檔之舊資料比對(同上檢測，不符即拋錯)，比對與轉換(converter)皆成功後才更新記憶體並送出change事件；任一步拋錯時記憶體維持舊資料(不送出change事件)，檔案修正後之下一次變更會對舊資料比對，不遺失。
 * @param {string} fd - 要監控的資料夾路徑，本身為指向資料夾之連結者監看其所指之資料夾；可尚未存在，出現後自動開始監看。路徑符合監看者固定略過之樣式者(以 '~' 結尾、'.x.swp' 等，見〈監看範圍〉)不會有任何事件，於呼叫當下同步拋 Error('invalid fd: the folder name is ignored by the watcher')
 * @param {Object} opt - 設定物件，須為一般物件(給了非一般物件，如陣列、字串、類別實例者，拋 Error('invalid opt: must be a readable object'))，只讀其自有屬性
 * @param {Array} opt.heads - 必要，CSV 檔案之欄位名稱陣列(非空陣列，各項為非空字串；CSV 檔不含標題列，以此命名各欄)；未給或不符者於呼叫當下同步拋 Error('invalid opt.heads: must be a non-empty array of non-empty strings')，有重複之名稱者拋 Error('invalid opt.heads: must not have duplicate names')(訊息皆不含輸入值)，不建立監看。建立當下取其副本，其後改寫原陣列不影響本供給器
 * @param {String} [opt.key='time'] - 用於比對新舊數據的 key，其值於同一檔內須為非空字串且不得重複；非非空字串者視為未給(取預設)
 * @param {Function} [opt.converter] - 轉換函數，輸入一個檔之全部列 ltdt 回傳轉換後之 ltdt，每次載入只呼叫一次(見〈轉換〉)(可為 async；回傳值含非原生 thenable 皆以 await 取值)，須為陣列，否則該檔視為轉換失敗，錯誤為 Error('invalid result of converter: must be an array')
 * @param {Function} [opt.onTrace=null] - 觀察回調函數，監看資料夾之 wsemi fsWatchFolder 之各事件物件原樣轉送，故事件與其 opt.onTrace 相同：於內部事件發生當下同步呼叫，傳入一個凍結之事件物件 { type, ... }，供測試以事件(而非等待時間)同步與診斷。type 為 'tick' 時為每次週期輪詢(含 watching 為是否已有 watcher、exists 為監看路徑目前是否為資料夾)；'watch' 時為 chokidar 之 watcher 剛建立；'ready' 時為 chokidar 初始掃描完成(此時各檔通常尚未載入，需要資料者直接呼叫 select())；'emit' 時為偵測到一個檔案事件(含 kind 為 add、change、unlink、addDir、unlinkDir，fp 為路徑，src 為 'watcher' 或 'timer')；'error' 時為 watcher 自身出錯；'unwatch' 時為開始關閉 watcher；'closed' 時為 watcher 已關閉；'clear' 時為 clear 被呼叫(僅首次)。回調不帶接收者呼叫，其拋錯與回傳值(含回傳 Promise 之 rejection)皆忽略，不影響偵測，預設 null
 * @returns {EventEmitter} - 具有 select 方法(async，見〈select〉)與 clear 方法的事件發射器，可監聽 change 與 error 事件
 */
function WDataSourceFromCsv(fd, opt = {}) {

    //rd
    let rd = getOptReader('w-data-syncer WDataSourceFromCsv', opt)

    //heads, 必要(決定資料口徑): 非空陣列且各項為非空字串, 不符即同步拋錯, 不建立監看; 取副本(rd.strict所回傳之陣列為opt內原陣列, 其後被改寫不應影響本供給器), 孔洞(稀疏陣列之空位)視為無效
    let heads = null
    rd.strict('heads', null, (v) => {
        if (!Array.isArray(v) || v.length === 0) {
            return false
        }
        let cp = []
        for (let i = 0; i < v.length; i++) {
            if (!isestr(v[i])) {
                return false
            }
            cp.push(v[i])
        }
        heads = cp
        return true
    }, 'a non-empty array of non-empty strings')
    if (heads === null) {
        throw new Error('invalid opt.heads: must be a non-empty array of non-empty strings')
    }

    //check, 重複之欄名只留得住其中一欄之值, 其餘各欄無聲消失
    if (new Set(heads).size !== heads.length) {
        throw new Error('invalid opt.heads: must not have duplicate names')
    }

    //cs, chead, 各欄之中性欄名c0,c1,…與自組之標題列, 不直接用heads: 欄名含逗號、引號者會使各欄錯置, 名為__proto__等者會被解析器丟棄; 解析後才依序換回heads
    let cs = map(heads, (v, i) => {
        return `c${i}`
    })
    let chead = join(cs, ',')

    //key
    let key = rd('key', 'time', isestr, 'a non-empty string', `'time'`)

    //converter, 未給者為null
    let converter = rd('converter', null, isfun, 'a function', 'a function returning the rows as they are')

    //getFrom, 求轉換後各列(rows)來自哪一原列之序號, 無從得知者為-1. cps為交給converter之各列, 依序同ltdt
    //  就地修改者為同一物件; 其餘以主鍵認(數字與同值之數字字串視為相同), 須每一列各自對上不同之原列; 否則筆數相同者依位置(converter改寫主鍵者, 新主鍵可能恰為另一列之原主鍵); 再否則只取主鍵對得上者
    let getFrom = (ltdt, cps, rows) => {
        let kpRow = new Map(map(cps, (dt, i) => [dt, i]))
        let byRow = map(rows, (dt) => kpRow.has(dt) ? kpRow.get(dt) : -1)
        if (!byRow.includes(-1)) {
            return byRow
        }

        //kpKey, kpNum, 原列之主鍵(同一檔內不重複)與其數值對序號, 數值相同者不只一列時不採用
        let kpKey = new Map()
        let kpNum = new Map()
        each(ltdt, (dt, i) => {
            kpKey.set(dt[key], i)
            if (isnum(dt[key])) {
                let n = Number(dt[key])
                kpNum.set(n, kpNum.has(n) ? -1 : i)
            }
        })
        let find = (dt) => {
            let k = isobj(dt) && Object.hasOwn(dt, key) ? dt[key] : undefined
            return (typeof k === 'number' ? kpNum : kpKey).get(k) ?? -1
        }
        let byKey = map(byRow, (i, j) => i === -1 ? find(rows[j]) : i)

        let isOneToOne = !byKey.includes(-1) && new Set(byKey).size === byKey.length
        let isInPlace = rows.length === ltdt.length && every(byRow, (i, j) => i === -1 || i === j)
        if (!isOneToOne && isInPlace) {
            return map(rows, (dt, j) => j)
        }
        return byKey
    }

    //convert, 轉換一個檔之全部列, 回傳{ ltdt, ltdtFmt, from }: 每次載入只呼叫converter一次, 對外送出與記憶體所存者皆取自此一結果; 交給converter者為複本, 其就地修改不影響比對. from見getFrom, 未給converter者為null
    //  converter之回傳值(同步值、Promise、非原生thenable)一律以await取值, 不是陣列者視為該檔轉換失敗; 所存者亦為複本, converter其後再改寫所回傳之列者不影響
    let convert = async(ltdt) => {
        if (converter === null) {
            return { ltdt, ltdtFmt: ltdt, from: null }
        }
        let cps = copyData(ltdt)
        let givens = [...cps]
        let rows = await converter(cps)
        if (!isarr(rows)) {
            throw new Error('invalid result of converter: must be an array')
        }
        return { ltdt, ltdtFmt: copyData(rows), from: getFrom(ltdt, givens, rows) }
    }

    //pickFmt, 自一次轉換之結果v取出部分原列(rows)之轉換後之列, 依converter所回傳之順序; 不來自任何原列者(如合計列)不取
    let pickFmt = (v, rows) => {
        if (v.from === null) {
            return rows
        }
        let ks = new Set(map(rows, (dt) => dt[key]))
        return filter(v.ltdtFmt, (dt, j) => v.from[j] !== -1 && ks.has(v.ltdt[v.from[j]][key]))
    }

    //cleared, 是否已clear: 其後之select()一律拒絕, 已排隊之讀檔與移除不執行, 進行中之那一個於其等待結束時中斷, 不更新記憶體亦不送事件
    let cleared = false
    let chkCleared = () => {
        if (cleared) {
            throw new Error(msgCleared)
        }
    }

    //ev
    let ev = evem()

    //reportErr, 錯誤之唯一出口(載入、比對、轉換、監聽器): 有error監聽器者發error事件(原錯誤), 沒有者與已clear者(監聽器於clear之後才出錯)輸出至console(遮憑證)
    let reportErr = (op, fn, err) => {
        if (!cleared && ev.listenerCount('error') > 0) {
            evEmit(ev, 'error', [err, { op, fn }], { tag: 'w-data-syncer' })
            return
        }
        console.log(`${op} catch`, maskDiagErr(err))
    }

    //emitChange, 送出change事件. 監聽器由evEmit逐一呼叫, 監聽器出錯(含回傳之Promise被reject)不使其餘監聽器與同次改檔之其後事件不發,
    //  以該次作業(op)之既有管道呈現. 記憶體已於送出前更新, 送出中斷即該筆異動永不再送. 送出者為複本, 監聽器改動之不影響記憶體; 監聽器於同次改檔之前一事件內clear者不再送
    let emitChange = (op, fn, msg) => {
        if (cleared || ev.listenerCount('change') === 0) {
            return
        }
        evEmit(ev, 'change', [copyData(msg)], {
            funError: (err) => {
                reportErr(op, fn, err)
            },
            tag: 'w-data-syncer',
        })
    }

    //stamp, 取下一個時刻: 只供比較先後, 故用遞增之序號, 不受系統時鐘調整與精度影響
    let nStamp = 0
    let stamp = () => {
        nStamp += 1
        return nStamp
    }

    //less, 記錄減列: 一個已知之檔自磁碟消失, 或重讀後少了原有之列(含經converter後才少者). 少掉之列可能已搬到select()已確認過之檔, 故須重新確認; tLess為最近一次之時刻
    let tLess = 0
    let less = () => {
        tLess = stamp()
    }

    //memory, 各檔已載入之資料{ ltdt, ltdtFmt, from, st, t, stFirst }, 鍵為相對於監看資料夾之路徑(不同子資料夾之同名檔各自獨立), 前三者見convert, st為載入當時之檔案狀態, t為最近一次證實與磁碟相同之時刻, stFirst為首次載入時之檔案狀態
    let memory = new Map()

    //fails, 最近一次載入失敗之檔{ op, isRead, reason, st, t, ms, n }, 不在memory者即尚無可用資料, 在memory者停在上一份有效內容:
    //  isRead為是否為讀取類失敗(占用、無權等, 會重試), reason與st供不重複通報, t為讀取之時刻, ms為失敗之時間(供間隔重試), n為失敗之序號(供select()得知是否為其呼叫後所發生)
    let fails = new Map()
    let nFail = 0

    //isBlank, 是否為空字串或只有空白之字串
    let isBlank = (v) => {
        return isstr(v) && trim(v) === ''
    }

    //isBlankRow, 是否為空列: 無欄位, 或全部欄位皆為空白字串(空字串或只有空白), 如CSV之空行({})、只有逗號之行({ id: '', v: '' })、只有空白之行({ id: '   ' })
    let isBlankRow = (dt) => {
        return every(dt, isBlank)
    }

    //parseText, 解析檔案內容為資料列
    let parseText = async (c) => {

        //去除檔首恰一個BOM, 否則會成為第一列第一欄(通常為主鍵)之一部分
        if (c.charCodeAt(0) === 0xFEFF) {
            c = c.slice(1)
        }

        c = chead + '\n' + c
        // console.log('c', c)

        //ltdt
        let ltdt = await wdc.parseCsv(c)
        // console.log('ltdt', ltdt)

        //剔除空列, ltdtDiffByKey遇主鍵值為空或缺少之列會拋錯, 空行等不是資料, 須於解析時先剔除, 不由比對函數放寬
        ltdt = filter(ltdt, (dt) => {
            return !isBlankRow(dt)
        })

        //extras, 超出heads之欄(解析器命名為_<序號>)中有任一列有值者; 整份檔案皆為空白者只是列尾之逗號, 不是資料
        let extras = new Set()
        each(ltdt, (dt) => {
            each(Object.keys(dt), (k) => {
                if (!cs.includes(k) && !isBlank(dt[k])) {
                    extras.add(k)
                }
            })
        })

        return map(ltdt, (dt) => {
            return toHeads(dt, extras)
        })
    }

    //toHeads, 將一列之中性欄名依序換回heads, 該列缺少之欄為空字串; extras之欄照留, 與heads同名者以heads為準
    let toHeads = (dt, extras) => {
        let r = {}
        each(heads, (k, i) => {
            let c = cs[i]
            setOwnKey(r, k, Object.hasOwn(dt, c) ? dt[c] : '')
        })
        each(Object.keys(dt), (k) => {
            if (extras.has(k) && !Object.hasOwn(r, k)) {
                r[k] = dt[k]
            }
        })
        return r
    }

    //getKeys, 取一檔經converter後之有效列之主鍵集合; converter之回傳列不檢測, 沒有自有之key欄位者以undefined計
    let getKeys = (rows) => {
        return new Set(map(rows, (dt) => {
            return isobj(dt) && Object.hasOwn(dt, key) ? dt[key] : undefined
        }))
    }

    //save, 更新記憶體, 該檔自此不再視為失敗. 有效列少了原有之主鍵者為減列: converter可濾掉列或改寫主鍵, 原始列沒有刪除者亦可能如此; 一增一減時筆數不變, 故以主鍵比對
    let save = (fn, v) => {
        let m = memory.get(fn)
        memory.set(fn, { ...v, stFirst: m === undefined ? v.st : m.stFirst })
        fails.delete(fn)
        let ks = getKeys(v.ltdtFmt)
        if (m !== undefined && some([...getKeys(m.ltdtFmt)], (k) => !ks.has(k))) {
            less()
        }
    }

    //load, 首次載入(該檔於記憶體尚無資料): 驗證新資料→轉換→更新記憶體→emit insert, readInsert與readSave(舊側無資料, 或該檔尚未載入成功)共用, op為呼叫之作業名
    let load = async (op, fn, ltdtNew, { st, t }) => {

        //驗證, 記憶體只存可比對之資料: 新資料須先通過與ltdtDiffByKey相同之檢測(列須為物件且有key欄位, key值須為非空字串或有限數字, 同一檔內key不得重複), 不符即拋錯, 不更新記憶體也不emit insert(壞資料不進記憶體, 亦不以insert送到下游), 由呼叫端之.catch記錄錯誤.
        //以空陣列為舊側呼叫ltdtDiffByKey, 只取其檢測, 不使用其結果
        ltdtDiffByKey([], ltdtNew, key, { withInfor: false })

        //v
        let v = await convert(ltdtNew)
        chkCleared()

        //set, 要先set才能emit
        save(fn, { ...v, st, t })

        //emit
        emitChange(op, fn, { type: 'insert', ltdt: v.ltdt, ltdtFmt: v.ltdtFmt })

    }

    //readInsert, file為讀得之檔案{ c, st, t }, 各為內容、狀態與讀取之時刻
    let readInsert = async (fn, file) => {

        //ltdtNew
        let ltdtNew = await parseText(file.c)
        chkCleared()
        // console.log('ltdtNew', ltdtNew)

        //load
        await load('readInsert', fn, ltdtNew, file)

        // return ltdtNew
    }

    //readSave, file同readInsert
    let readSave = async (fn, file) => {
        let { st, t } = file

        //ltdtNew
        let ltdtNew = await parseText(file.c)
        chkCleared()
        // console.log('ltdtNew', ltdtNew)

        //m, ltdtOld, 記憶體無此檔(首次載入失敗, 如資料不可比對或轉換拋錯, 未進記憶體)時為undefined
        let m = memory.get(fn)
        let ltdtOld = get(m, 'ltdt')
        // console.log('ltdtOld', ltdtOld)

        //check, 舊側無資料(含該檔尚未載入成功)視同首次載入, 先驗證新資料, 通過才更新記憶體並以insert送出全部
        if (size(ltdtOld) === 0) {

            //check, 已載入之檔原無資料而仍無資料者沒有差異, 不送出事件
            if (m !== undefined && size(ltdtNew) === 0) {
                save(fn, { ...m, st, t })
                return
            }

            await load('readSave', fn, ltdtNew, file)
            return
        }

        //ltdtDiffByKey, 須先比對, 比對成功後才更新記憶體, 否則比對拋錯(如新資料含重複主鍵)時記憶體已是新資料, 該次變更永遠不會送出; 比對拋錯時記憶體維持舊資料(舊資料必可比對: 進記憶體者皆已通過比對或load之驗證), 待檔案修正後之下一次變更再與舊資料比對
        let r = ltdtDiffByKey(ltdtOld, ltdtNew, key)
        // console.log('ltdtOld', ltdtOld)
        // console.log('ltdtNew', ltdtNew)
        // console.log('r', r)

        //v, 轉換拋錯時記憶體同樣維持舊資料
        let v = await convert(ltdtNew)
        chkCleared()

        //set, 比對與轉換皆成功後才更新記憶體, 且要先set才能emit
        save(fn, { ...v, st, t })
        if (size(r.del) > 0) {
            less()
        }

        //emit, 此處要針對不同種類數據emit, 不能用else-if; 刪除之列已不在新資料內, 取其上一次轉換之結果
        if (size(r.add) > 0) {
            emitChange('readSave', fn, { type: 'insert', ltdt: r.add, ltdtFmt: pickFmt(v, r.add) })
        }
        if (size(r.diff) > 0) {
            emitChange('readSave', fn, { type: 'save', ltdt: r.diff, ltdtFmt: pickFmt(v, r.diff) })
        }
        if (size(r.del) > 0) {
            emitChange('readSave', fn, { type: 'del', ltdt: r.del, ltdtFmt: pickFmt(m, r.del) })
        }

        // return ltdtNew
    }

    //remove
    let remove = async (fn) => {

        //check, 排隊期間已clear
        if (cleared) {
            return
        }

        //檔案已刪除, 不再視為未載入
        if (memory.has(fn) || fails.has(fn)) {
            less()
        }
        fails.delete(fn)

        //check, 該檔未進記憶體(首次載入失敗, 如資料不可比對, 下游從未收到其資料)則無資料可送出del
        if (!memory.has(fn)) {
            return
        }

        //ltdtOld
        let { ltdt: ltdtOld, ltdtFmt } = memory.get(fn)
        // console.log('ltdtOld', ltdtOld)

        //delete
        memory.delete(fn)

        //emit
        emitChange('remove', fn, { type: 'del', ltdt: ltdtOld, ltdtFmt })

        // return ltdtOld
    }

    //fdAbs, 監看資料夾於建立當時定案之絕對路徑, 其後存取檔案皆用此: 之後才呼叫之select與各次重讀, 其時工作目錄可能已切換. 無效之fd由下方fsWatchFolder拒絕
    let fdAbs = fsGetAbsPath(fd)

    //getKind, 監看路徑目前之種類: 本身為連結者以其所指判定, 須與監看者相同(wsemi fsWatchFolder), 否則會有事件而select()拒絕, 或相反
    let getKind = () => fsGetEntryKind(fdAbs, { followLink: true })

    //getFn, 取檔案相對於監看資料夾之路徑
    let getFn = (fp) => {
        return path.relative(fdAbs, path.resolve(fp))
    }

    //fail, 記錄一個檔案之載入失敗並通報, 須先記錄再通報, st為其狀態(讀取類失敗者為null), t為讀取之時刻; 與該檔前一次失敗之原因相同者不重複通報, 內容類之失敗(檢測、比對、轉換)另須檔案未變; clear之後者(含因clear而中斷者)不通報
    let fail = (op, fn, err, st, t) => {
        if (cleared) {
            return
        }
        let isRead = st === null
        let { msg, code } = getErrText(err)
        let reason = `${msg}|${code}`
        let f = fails.get(fn)
        let isSame = f !== undefined && f.isRead === isRead && f.reason === reason && (isRead || isSameState(f.st, st))
        nFail += 1
        fails.set(fn, { op, isRead, reason, st, t, ms: performance.now(), n: nFail })
        if (!isSame) {
            reportErr(op, fn, err)
        }
    }

    //pmq
    let pmq = pmQueue(1) //同時處理1個

    //waiters, 等待中之select()之檢查函數, 所等之狀態可能改變時由wake逐一重新檢查, isTick為是否由週期輪詢而來(見until)
    let waiters = new Set()
    let wake = (isTick = false) => {
        for (let chk of waiters) {
            chk(isTick)
        }
    }

    //rests, 等待中之各次select()尚未結束之讀檔作業, 作業結束時逐一移除: 等待者只看剩餘筆數, 不於每一筆結束時重查全部, 否則其成本隨檔數之平方成長
    let rests = new Set()

    //selects, 進行中之各次select()之狀態(見check)
    let selects = new Set()

    //dropPart, 去掉內容結尾尚未寫完之部分: 尚未填入之NUL(先配置全長再填入者), 與寫到一半之字元(解碼為一個U+FFFD); 寫完後兩者皆已改變, 留著則只有附加者亦不以其起首
    //  不用lodash之trimEnd: 其先將整份內容拆成逐字之陣列
    let dropPart = (c) => {
        let n = c.length
        while (n > 0 && c.charCodeAt(n - 1) === 0) {
            n--
        }
        if (n > 0 && c.charCodeAt(n - 1) === 0xFFFD) {
            n--
        }
        return c.slice(0, n)
    }

    //lookNew, 取一檔此刻之狀態, 不存在與取不到者皆為null
    let lookNew = (fn) => {
        try {
            return getState(path.join(fdAbs, fn))
        }
        catch (err) {
            return null
        }
    }

    //keepText, 留下一個從未載入之檔於狀態st時之內容, 回傳{ st, snap, isKept }: snap為其內容, 讀取前後之狀態相同才採用, 不同者與取不到內容者為null(其後有異動即無從證明只有附加); isKept為其後之首次載入是否只比snap多出附加(由cmpSnaps填入)
    //  同一檔於同一狀態時, 由同時進行之各次select()共用同一份: 內容為整份檔案, 各存一份者記憶體隨呼叫數倍增
    let keepText = (fn, st) => {
        for (let { news } of selects) {
            let v = news.get(fn)
            if (v !== undefined && v.snap !== null && isSameState(v.st, st)) {
                return v
            }
        }
        let c = get(fsReadText(path.join(fdAbs, fn)), 'success', null)
        return { st, snap: c !== null && isSameState(lookNew(fn), st) ? dropPart(c) : null, isKept: false }
    }

    //snapNew, 取一個從未載入之檔此刻之{ st, snap, isKept }(見keepText), st為其狀態(取不到者為傳入之st, 即列舉剛取得者)
    //  剛寫過者須等其寫完才載入, 其間仍可能再異動, 故先留內容; 已有一段時間沒有異動者立即可讀, 不留內容
    let snapNew = (fn, st = null) => {
        if (st === null || !isOldState(st)) {
            st = lookNew(fn) || st
        }
        if (st === null || isOldState(st)) {
            return { st, snap: null, isKept: false }
        }
        return keepText(fn, st)
    }

    //snapAgain, 列舉結束後, 將列舉途中所留之v換成此刻者: 列舉途中搬入該檔之列不在v內, 其於首次載入之前又搬走時, 只與v比對仍像是只有附加
    //  一律再取狀態, 未變者沿用v; 已變者不論距今多久皆再留一次(列舉耗時長者, 其時可能已算早已寫完), 內容須以v所留者起首. 否則為不能證明: 維持v之狀態而不留內容, 首次載入時之狀態即與之不同
    let snapAgain = (fn, v) => {
        let st = lookNew(fn)
        if (isSameState(st, v.st)) {
            return v
        }
        let u = keepText(fn, st)
        return u.snap !== null && u.snap.startsWith(v.snap) ? u : { st: v.st, snap: null, isKept: false }
    }

    //cmpSnaps, 一檔載入後, 與各次select()所留之內容比對並釋放之(只有首次載入者有留; 共用同一份者只比對一次): 載入之內容以其起首者, 原有之資料列皆仍在該檔
    let cmpSnaps = (fn, c) => {
        for (let { news } of selects) {
            let v = news.get(fn)
            if (v !== undefined && v.snap !== null) {
                v.isKept = c.startsWith(v.snap)
                v.snap = null
            }
        }
    }

    //jobs, 未結束之讀檔作業, 各為{ fn, op, at, inq, ob, t, ms, tOb }: at為最近一次被要求之時刻, inq為是否於佇列中, ob為檔案尚未寫完而觀察中之{ st, t }, t為最近一次取狀態之時間, ms為已觀察之毫秒數(不含於佇列中者), tOb為本段觀察之開始時間
    //waits, 其中尚未開始讀者, 鍵為fn, 同一檔只留一個: 其後對該檔之要求併入, 否則持續寫入之檔會使作業不斷累積
    let jobs = new Set()
    let waits = new Map()

    //isWatched, 作業是否於觀察中: 已開始讀者(載入與轉換中)不在waits內
    let isWatched = (v) => {
        return waits.get(v.fn) === v && !v.inq && v.ob !== null
    }

    //getMs, 取作業至今已觀察之毫秒數, 只計等檔案寫完之時間: 於佇列中等其他檔之載入與轉換者不計
    let getMs = (v) => {
        return v.ms + (isWatched(v) ? performance.now() - v.tOb : 0)
    }

    //ask, 要求讀一個檔案(收到新增或變更、核對時發現不同、重試), 回傳其作業
    let ask = (op, fn) => {
        let v = waits.get(fn)
        if (v === undefined) {
            v = { fn, op, at: 0, inq: false, ob: null, t: 0, ms: 0, tOb: 0 }
            waits.set(fn, v)
            jobs.add(v)
            push(v)
        }
        v.at = stamp()
        return v
    }

    //push, 將作業排入佇列
    let push = (v) => {
        v.ms = getMs(v)
        v.inq = true
        pmq(runRead, v)
    }

    //done, 作業結束或取消
    let done = (v) => {
        if (waits.get(v.fn) === v) {
            waits.delete(v.fn)
        }
        jobs.delete(v)
        for (let rest of rests) {
            rest.delete(v)
        }
        wake()
    }

    //isWritten, 檔案是否已寫完, st為其此刻之狀態: 首次取狀態時已有一段時間沒有異動者即是, 其餘須觀察到狀態連續msStable不變, 有變者重新起算
    let isWritten = (v, st) => {
        let t = performance.now()
        v.t = t
        if (v.ob === null && isOldState(st)) {
            return true
        }
        if (v.ob !== null && isSameState(v.ob.st, st)) {
            return t - v.ob.t >= msStable
        }
        v.ob = { st, t }
        return false
    }

    //take, 取檔案內容{ c, st, t }, t為此次讀取之時刻; 不須讀者回傳null, 尚未寫完者回傳{ isWait: true }; 讀前讀後狀態不同者視為尚未寫完; 讀取類失敗拋出固定訊息之錯誤(不含路徑, 系統錯誤碼設於code)
    let take = (v, t) => {
        let { fn } = v
        let fp = path.join(fdAbs, fn)
        let msgRead = 'failed to read csv file'
        let look = () => {
            try {
                return getState(fp)
            }
            catch (err) {
                return chkFsResult({ error: err }, msgRead)
            }
        }
        let m = memory.get(fn)

        //check, 檔案已不存在者不再視為未載入; 若為監看之資料夾不在(移走、離線)則無從得知該檔是否仍在, 維持未載入, 資料夾恢復後重試
        let st = look()
        if (st === null) {
            less()
            if (m !== undefined || getKind().success === 'folder') {
                fails.delete(fn)
            }
            else {
                fails.set(fn, { op: v.op, isRead: true, reason: '', st, t, ms: performance.now(), n: nFail })
            }
            return null
        }

        //check, 與記憶體內者為同一份檔案(監看之資料夾移走再復原等)則不須重讀
        if (isSameState(get(m, 'st'), st)) {
            m.t = t
            fails.delete(fn)
            return null
        }

        if (!isWritten(v, st)) {
            return { isWait: true }
        }

        let c = chkFsResult(fsReadText(fp), msgRead)

        //check, 讀取期間有異動者重新起算
        let stNew = look()
        if (!isSameState(stNew, st)) {
            v.ob = { st: stNew, t: v.t }
            return { isWait: true }
        }
        return { c, st, t }
    }

    //runRead, 執行一個讀檔作業, 錯誤於此記錄與通報而不外拋; 尚未寫完者留於waits, 由週期輪詢再取狀態, 其餘不論成敗皆須結束作業, 否則等待中之select()不落定
    let runRead = async (v) => {
        v.inq = false

        //check, 等待期間該檔已移除而取消, 或已clear
        if (cleared || !jobs.has(v)) {
            return
        }

        let { fn } = v
        let t = stamp()

        //op, 已載入之檔再次收到新增(監看之資料夾移走再復原等)視同該檔變更, 輪到執行時才判定: 佇列內其前之作業可能為該檔之載入或移除
        let op = v.op === 'readInsert' && memory.has(fn) ? 'readSave' : v.op

        let file = null
        try {
            file = take(v, t)
            if (file === null || file.isWait) {
                return
            }

            //已讀取, 其後對該檔之要求另立作業
            waits.delete(fn)
            await (op === 'readInsert' ? readInsert : readSave)(fn, file)
            cmpSnaps(fn, file.c)
        }
        catch (err) {
            fail(op, fn, err, get(file, 'st', null), t)
        }
        finally {
            if (get(file, 'isWait')) {
                v.tOb = performance.now()
            }
            else {
                done(v)
            }
        }
    }

    //onTick, 監看之週期輪詢: 再取觀察中各檔之狀態, 已寫完、不存在或失敗者排入佇列; 重試讀取失敗之檔
    let onTick = (exists) => {
        let t = performance.now()
        for (let v of waits.values()) {
            if (v.inq || t - v.t < msLook) {
                continue
            }
            let b = true
            try {
                let st = getState(path.join(fdAbs, v.fn))
                b = st === null || isWritten(v, st)
            }
            catch (err) {} //由作業取得同一失敗並通報
            if (b) {
                push(v)
            }
        }
        if (exists) {
            for (let [fn, f] of fails) {
                if (f.isRead && t - f.ms >= msRetry) {
                    ask(f.op, fn)
                }
            }
        }
    }

    //scan, 監看之初次掃描狀態: 'wait'為未完成, 'missing'為監看之路徑不是既有資料夾而未能開始, 'ready'為已完成(其後不再改變); tScan為進入該狀態之時間
    let scan = 'wait'
    let tScan = performance.now()

    //until, 等isDone(isTick)成立或clear, isTick為是否由週期輪詢(每100毫秒)而來, 供耗時之檢查只於其時才做
    let until = (isDone) => {
        return new Promise((resolve) => {
            let chk = (isTick) => {
                if (cleared || isDone(isTick)) {
                    waiters.delete(chk)
                    resolve()
                }
            }
            waiters.add(chk)
            chk(false)
        })
    }

    //onTrace, 監看之觀察回調: 先由週期輪詢與ready得知初次掃描狀態並處理觀察中與待重試之檔(先於使用端, 其拋錯不得使狀態漏記), 再將同一事件物件原樣轉送使用端之opt.onTrace並交還其回傳值, 其拋錯與回傳值由fsWatchFolder隔離
    let funTrace = rd('onTrace', null, isfun, 'a function', 'null')
    let onTrace = (e) => {
        if (scan !== 'ready') {
            if (e.type === 'ready') {
                scan = 'ready'
            }
            else if (e.type === 'tick' && e.exists !== (scan === 'wait')) {
                scan = e.exists ? 'wait' : 'missing'
                tScan = performance.now()
            }
        }
        if (e.type === 'tick') {
            onTick(e.exists)
        }
        wake(e.type === 'tick')
        return funTrace !== null ? funTrace(e) : undefined
    }

    //check, 監看資料夾本身之名稱符合監看者固定略過之樣式者不會有任何事件; 須先於fsWatchFolder(由其檢測fd之型別)
    if (isestr(fd) && isIgnored(fd)) {
        throw new Error('invalid fd: the folder name is ignored by the watcher')
    }

    //watcher
    let watcher = fsWatchFolder(fd, { onTrace })
    watcher.on('change', (msg) => {
        // console.log(msg.type, msg.fp)
        let fn = getFn(msg.fp)
        if (msg.type === 'add') {
            ask('readInsert', fn)
        }
        else if (msg.type === 'change') {
            ask('readSave', fn)
        }
        else if (msg.type === 'unlink') {

            //取消該檔尚未開始讀之作業, 其後再新增者另立作業而排於移除之後
            let v = waits.get(fn)
            if (v !== undefined) {
                less()
                done(v)
            }
            pmq(remove, fn)
        }
    })

    //getRows, 取全部檔案之資料列之複本, 使用端改動之不影響記憶體. 逐列加入, 不以展開傳入(列數過多時超出引數上限)
    let getRows = () => {
        let allData = []
        for (let [, r] of memory.entries()) {
            for (let dt of r.ltdtFmt) {
                allData.push(dt)
            }
        }
        // console.log('select', allData)
        return copyData(allData)
    }

    //forget, 移除不在列舉結果內之已知檔, t為列舉開始之時刻: 其尚未開始讀之作業一併取消, 列舉開始後才又被要求者除外(可能為列舉之後再新增者)
    //  不以取其狀態判定是否仍在: 不分大小寫之檔案系統上, 只改大小寫之改名後以原檔名仍取得到
    let forget = async (fn, t) => {
        let v = waits.get(fn)
        if (v !== undefined && v.at < t) {
            done(v)
        }
        await remove(fn)
    }

    //check, 核對一次磁碟與記憶體, 於佇列內執行故期間記憶體不變: 須確認之檔皆已確認者回傳{ rows }, 否則回傳{ vs }為所要求之讀檔作業(可為空), 等其結束後再核對; 無法得知磁碟內容或有檔案沒有可用資料者拋錯
    //  c為該次select()之{ n0, tBase, nBase, need, news, seen, kpMs }: tBase為基準時刻, 檔案於其後證實與磁碟相同(m.t)者為已確認, nBase為已重定之次數; need為須確認之檔, 為重定基準後第一次完整列舉所得, 其後才出現之檔不納入;
    //  news為need內當時從未載入之檔與其列舉當時之狀態及內容(列舉期間逐檔填入, 見snapNew; 其間又有異動者於列舉結束後更新, 見snapAgain), seen為最近一次列舉所得之檔名; n0為呼叫當時之失敗序號, 其後已試過而失敗之檔不於同一次呼叫內再試
    //  保證: 呼叫期間一直在來源之資料列必在結果內(例外見〈select 之限制〉). 已確認之檔其列已在記憶體, 只有減列時才會自記憶體移除, 而移除之列可能已搬到較早確認之檔, 故有減列者重定基準而全部重新確認
    //  從未載入之檔沒有舊資料, 比不出減列: 列舉結束之前就搬出者, 以列舉結束為基準使各檔皆於其後確認; 列舉之後、首次載入之前搬出者, 其首次載入時之狀態與列舉所得不同, 除非內容可證明只有附加, 否則視同減列
    let check = async (c) => {
        if (cleared) {
            return { vs: [] }
        }

        //isMoved, 從未載入之檔, 其首次載入時之狀態是否與列舉當時不同, 且不能證明其間只有附加: 其資料列可能已搬到較早確認之檔. 只有附加者不計, 否則不斷有新檔於寫入數秒後才停者, 重定次數用盡而一直拒絕
        let isMoved = some([...c.news], ([fn, { st, isKept }]) => {
            let m = memory.get(fn)
            return m !== undefined && !isKept && !isSameState(m.stFirst, st)
        })

        //check, 前次核對後有減列者重定基準, 至多numBase次
        if (isMoved || tLess > c.tBase) {
            if (c.nBase >= numBase) {
                throw new Error(msgLoad)
            }
            c.nBase += 1
            c.tBase = stamp()
            c.need = null
            c.news = new Map()
        }

        //check, 監看之路徑須為既有資料夾
        if (chkFsResult(getKind(), msgLoad) !== 'folder') {
            throw new Error(msgFolder)
        }

        //fns, 已知之檔, 須於列舉之前取得: 列舉期間才收到新增者可能不在列舉結果內
        let fns = new Set([...memory.keys(), ...fails.keys(), ...waits.keys(), ...(c.need || [])])

        //onFile, 從未載入之檔, 於取得其狀態之當下即留內容, 並以留內容時之狀態為列舉所得: 列舉需要時間, 待列完才留者, 以更短之間隔附加之檔其狀態必已不同而留不到. clear後之列舉結果不使用, 不再讀取其餘檔之內容
        let onFile = (fn, st) => {
            if (cleared || memory.has(fn)) {
                return st
            }
            let v = snapNew(fn, st)
            c.news.set(fn, v)
            return v.st
        }

        //r, 任何一層失敗即不可用, 不移除任何檔: 列舉不到不等於已刪除
        let t = stamp()
        let r = await (c.need === null ? listFiles(fd, fdAbs, onFile) : listStates(fd, fdAbs))
            .catch((err) => {
                return chkFsResult({ error: err }, msgLoad)
            })
        if (cleared) {
            return { vs: [] }
        }

        //isGone, 前次列舉所得之檔是否有不在此次列舉結果內者(其中曾載入者另計為減列)
        let isGone = some(c.seen, (fn) => {
            return !r.files.has(fn)
        })
        c.seen = [...r.files.keys()]

        //已載入而狀態相同者為已確認
        for (let [fn, st] of r.files) {
            let m = memory.get(fn)
            if (m !== undefined && isSameState(m.st, st)) {
                m.t = t
            }
        }

        //已知之檔不在列舉結果內者為減列; 列舉途中有項目消失者, 可能是整個資料夾被移走, 不移除任何檔而重新核對
        let fnsGone = filter([...fns], (fn) => {
            return !r.files.has(fn)
        })
        if (r.isLost || size(fnsGone) > 0) {
            less()
        }
        if (!r.isBroken) {
            for (let fn of fnsGone) {
                await forget(fn, t)
            }
        }
        if (tLess > c.tBase) {
            return { vs: [] }
        }

        //need, news, 各檔須於此次列舉或其後確認; 有從未載入之檔, 或前次列舉所得而從未載入之檔已消失者, 其列可能於列舉期間搬到已看過之檔, 須於列舉結束後才確認
        if (c.need === null) {
            c.need = c.seen
            for (let fn of c.need) {
                if (memory.has(fn)) {
                    continue
                }

                //列舉之第二趟才出現者於此補取, 列舉途中已留內容者於此更新
                let v = c.news.get(fn)
                if (v === undefined) {
                    c.news.set(fn, snapNew(fn))
                }
                else if (v.snap !== null) {
                    c.news.set(fn, snapAgain(fn, v))
                }
            }
            c.tBase = c.news.size > 0 || isGone ? stamp() : t
        }

        //讀取. isRest, 是否有檔案於此次列舉時相同但早於基準: 不逐檔要求讀取, 由下一次列舉一併確認
        let vs = []
        let isFail = false
        let isRest = false
        for (let fn of c.need) {
            let m = memory.get(fn)
            if (m !== undefined && m.t >= c.tBase) {
                continue
            }
            if (m !== undefined && m.t === t) {
                isRest = true
                continue
            }
            let f = fails.get(fn)
            if (f !== undefined && f.n > c.n0 && (f.isRead || f.t >= c.tBase || isSameState(f.st, r.files.get(fn)))) {
                isFail = isFail || f.isRead || m === undefined
                continue
            }
            vs.push(ask(m === undefined ? 'readInsert' : 'readSave', fn))
        }

        if (size(vs) > 0) {
            return { vs }
        }
        if (isFail) {
            throw new Error(msgLoad)
        }
        if (isRest) {
            return { vs: [] }
        }
        return { rows: getRows() }
    }

    //select, 等初次掃描完成後核對磁碟, 須確認之檔皆已確認才回傳; 不能保證完整時拒絕: 只回部分之列會使下游把缺少之列當成已移除而刪除
    let select = async () => {
        let c = { n0: 0, tBase: stamp(), nBase: 0, need: null, news: new Map(), seen: [], kpMs: new Map() }

        //kpMs, 呼叫前已在觀察中之檔至此刻已觀察之毫秒數, 等待上限自呼叫起算
        for (let v of waits.values()) {
            c.kpMs.set(v, getMs(v))
        }

        //selects, 不論回傳或拒絕皆須移除, 否則所留之檔案內容不釋放
        selects.add(c)
        try {
            return await getAll(c)
        }
        finally {
            selects.delete(c)
        }
    }

    //getAll, 執行一次select(), c為其狀態
    let getAll = async (c) => {

        //等初次掃描完成, 逾時者直接核對磁碟(掃描期間資料夾被刪除重建者可能不會完成); 監看之路徑不是既有資料夾者不會開始掃描, 不等待
        await until(() => scan !== 'wait' || performance.now() - tScan >= msReady)
        chkCleared()
        if (scan === 'missing') {
            throw new Error(msgFolder)
        }
        c.n0 = nFail

        //核對磁碟, 有未確認者等其讀完再核對. 必會結束: 基準不變時每次核對之間各檔必成為已確認(狀態相同而早於基準者, 由下一次核對確認)、失敗(拒絕)、消失(減列)或逾時(拒絕); 重定基準(減列, 或從未載入之檔於首次載入之前又有異動而不能證明只有附加)之次數有上限
        for (;;) {

            //r, 核對結果, 另等clear故不直接await
            let r = null
            pmq(check, c)
                .then((v) => {
                    r = v
                }, (err) => {
                    r = { err }
                })
                .finally(wake)
            await until(() => r !== null)
            chkCleared()
            if (Object.hasOwn(r, 'err')) {
                throw r.err
            }
            if (Object.hasOwn(r, 'rows')) {
                return r.rows
            }

            //rest, 尚未結束之作業, 結束者由done移除
            let rest = new Set(filter(r.vs, (v) => jobs.has(v)))

            //等各檔讀完, 逐檔計算等其寫完之時間, 只於週期輪詢時計算
            let isOver = () => {
                return some([...rest], (v) => {
                    return isWatched(v) && getMs(v) - (c.kpMs.get(v) || 0) >= msWaitMax
                })
            }
            rests.add(rest)
            await until((isTick) => rest.size === 0 || (isTick && isOver()))
            rests.delete(rest)
            chkCleared()
            if (rest.size > 0) {
                throw new Error(msgLoad)
            }

        }
    }

    //clear, 等待中與其後之select()一律拒絕: 其時之核對未必完成, 回傳即可能缺列; 已排隊之作業與進行中之作業見cleared
    let clear = () => {
        cleared = true
        watcher.clear()
        wake()
    }

    //save
    ev.select = select
    ev.clear = clear

    return ev
}


export default WDataSourceFromCsv
