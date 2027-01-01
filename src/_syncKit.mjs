import fs from 'fs'
import path from 'path'
import cloneDeepWith from 'lodash-es/cloneDeepWith.js'
import get from 'lodash-es/get.js'
import size from 'lodash-es/size.js'
import isEqual from 'lodash-es/isEqual.js'
import groupBy from 'lodash-es/groupBy.js'
import isarr from 'wsemi/src/isarr.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import isobj from 'wsemi/src/isobj.mjs'
import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import getErrorMessage from 'wsemi/src/getErrorMessage.mjs'
import maskDiagText from 'wsemi/src/maskDiagText.mjs'
import fsRealPath from 'wsemi/src/fsRealPath.mjs'
import fsIsPathOverlap from 'wsemi/src/fsIsPathOverlap.mjs'
import isPathInside from 'wsemi/src/isPathInside.mjs'
import fsCreateFolder from 'wsemi/src/fsCreateFolder.mjs'
import fsReadJson from 'wsemi/src/fsReadJson.mjs'
import fsGetEntryKind from 'wsemi/src/fsGetEntryKind.mjs'
import fsWriteTextAtomic from 'wsemi/src/fsWriteTextAtomic.mjs'
import ltdtDiffByKey from 'wsemi/src/ltdtDiffByKey.mjs'
import chkFsResult from 'wsemi/src/chkFsResult.mjs'


//本檔為套件內部共用(不對外匯出, 不屬公開函數): 各同步函數之日誌包裝與錯誤紀錄欄位、使用端回呼之安全呼叫、交給使用端之資料之複製、來源清單與工作資料夾之檢查、連結之解析、狀態資料夾之持有、資料夾建立與JSON檔讀寫、hash快取之讀取、比對與寫入之單一實作


/**
 * 取得log器之info與error函數
 * srLog只讀opt之自有屬性; 其info、error於每次使用時才取得並判斷, 故取得log器之後才設定或更換者照樣採用, 當下不是函數者該次不記錄
 * 以srLog為接收者呼叫(方法內可用this). 取得時拋錯、同步拋錯與回傳之Promise被reject皆忽略: 紀錄失敗不得中斷同步, 亦不得使同步器之鎖留住
 * @private
 * @param {Object} opt - 設定物件，讀取其srLog(需提供info、error函數)
 * @returns {Object} 回傳{ srLogInfo, srLogError }
 */
function getSrLog(opt) {
    let srLog = getOptReader('w-data-syncer', opt).read('srLog')
    let pick = (name) => (...args) => {
        callUserFun(name, () => {
            let fun = get(srLog, name)
            return isfun(fun) ? Reflect.apply(fun, srLog, args) : undefined
        })
            .catch(() => {})
    }
    return {
        srLogInfo: pick('info'),
        srLogError: pick('error'),
    }
}


/**
 * 安全呼叫使用端回呼，回傳恆為原生Promise
 * 回呼回傳值(非Promise之同步回傳值)、回傳Promise或thenable、同步拋錯、非同步拒絕皆經Promise落定，呼叫端以.catch取得錯誤，各站之錯誤處置因而一致(同步函數不再因其回傳值無.catch而拋TypeError，同步拋錯亦不繞過.catch)；回呼本身不是函數時於呼叫當下同步拋TypeError(訊息為`${name} is not a function`，同直接呼叫之訊息)，不經.catch
 * @private
 * @param {String} name - 回呼名稱(opt之鍵名)，供非函數時之訊息
 * @param {Function} fun - 使用端回呼
 * @param {...*} args - 傳給回呼之引數
 * @returns {Promise} 回傳原生Promise，以回呼之回傳值resolve，或以其拋出值(同步拋錯、非同步拒絕)reject
 */
function callUserFun(name, fun, ...args) {
    if (!isfun(fun)) {
        throw new TypeError(`${name} is not a function`)
    }
    return new Promise((resolve) => {
        resolve(fun(...args))
    })
}


/**
 * 複製交給使用端之資料：陣列與一般物件逐層複製，其餘之值(Date、類別實例、函數等)沿用原參照；使用端就地改動所收之陣列或列時，套件自己之判斷、其後之事件與記憶體內之資料皆不受影響
 * @private
 * @param {*} data - 要交給使用端之資料
 * @returns {*} 回傳複本
 */
function copyData(data) {
    return cloneDeepWith(data, (v) => {
        return isarr(v) || isPlainObj(v) ? undefined : v
    })
}


/**
 * 取得錯誤之訊息與系統錯誤碼，任何拋出值(讀取code即拋錯、已撤銷之Proxy、Symbol等)皆不拋錯
 * @private
 * @param {*} err - 拋出值(檔案操作失敗、使用端函數所拋者等)
 * @returns {Object} 回傳{ msg, code }，err.code非字串、空字串或讀取拋錯者code為空字串；未遮憑證
 */
function getErrText(err) {
    let code = null
    try {
        code = err.code
    }
    catch (e) {}
    return { msg: getErrorMessage(err), code: isestr(code) ? code : '' }
}


/**
 * 取得錯誤紀錄之msg與code欄位，供srLog.error使用：皆遮憑證(wsemi maskDiagText)
 * @private
 * @param {*} err - 拋出值(檔案操作失敗、使用端函數所拋者等)
 * @returns {Object} 回傳{ msg }，err.code為非空字串者另附code(非字串、空字串或讀取拋錯者不附)
 */
function getErrFields(err) {
    let { msg, code } = getErrText(err)
    return {
        msg: maskDiagText(msg),
        ...(code ? { code: maskDiagText(code) } : {}),
    }
}


//errsLogged, 已由同步函數以srLog.error記錄而仍須拋出之錯誤, 供WDataSyncer不重複記錄
let errsLogged = new WeakSet()


/**
 * 標記錯誤已由同步函數記錄，供拋出：WDataSyncer收到後只通知trace與發error事件，不再記一次
 * @private
 * @param {Error} err - 錯誤物件
 * @returns {Error} 回傳原錯誤物件
 */
function markLogged(err) {
    errsLogged.add(err)
    return err
}


/**
 * 錯誤是否已由同步函數記錄(經markLogged標記)
 * @private
 * @param {*} err - 拋出值
 * @returns {Boolean} 回傳是否已記錄
 */
function isLogged(err) {
    return errsLogged.has(err)
}


/**
 * 檢查清單之各項須為物件，以索引逐一檢查：陣列之洞(稀疏陣列之空位)會被逐項處理之函數跳過，使該清單被當成較短或空的，故與null同樣拋錯
 * @private
 * @param {Array} rows - 使用端所給之清單
 * @param {String} name - 訊息內該清單之名稱
 */
function chkItems(rows, name) {
    for (let i = 0; i < rows.length; i++) {
        if (!isobj(rows[i])) {
            throw new Error(`invalid ${name}[${i}]: must be an object`)
        }
    }
}


/**
 * 檢查來源檔案清單：須為陣列，各項須為物件且有path；清單為空而目標端已有舊資料者，未明確允許即拋錯
 * 未掛載之掛載點、離線之網路磁碟機、寫錯之資料夾都會列出空清單，與來源真的清空無法分辨，故預設不依空清單刪除
 * 新增之回呼確實以失敗結束者(只有逐檔處理之by-1to1記為此種)不算舊資料，其刪除只為清除可能已寫出之部分；處理中斷、處理後快取未寫成或整批處理失敗(by-nto1)者，其檔案可能已完整寫出，仍算舊資料
 * @private
 * @param {*} vfps - funGetVfpsSrc之回傳值
 * @param {Array} hashsOld - 快取內容，各項為{ id, hash }
 * @param {Boolean} allowEmptySource - 是否允許以空清單刪除
 */
function chkSrcFiles(vfps, hashsOld, allowEmptySource) {
    if (!isarr(vfps)) {
        throw new Error('invalid funGetVfpsSrc result: must be an array')
    }
    chkItems(vfps, 'funGetVfpsSrc result')
    vfps.forEach((v, i) => {
        if (!isestr(v.path)) {
            throw new Error(`invalid funGetVfpsSrc result[${i}].path: must be a non-empty string`)
        }
    })
    let hasOld = hashsOld.some((v) => {
        return parseHash(get(v, 'hash')).mark !== markFail
    })
    if (size(vfps) === 0 && hasOld && !allowEmptySource) {
        throw new Error('invalid funGetVfpsSrc result: must have at least one file unless opt.allowEmptySource is true')
    }
}


/**
 * 檢查同一同步器所用之各資料夾須互不相同且互不包含，否則拋錯；須先於建立、清空任何資料夾
 * 依實際位置判定(wsemi fsIsPathOverlap，跟進連結)，實際位置無從判定者(如懸空連結)同樣拋錯；訊息只列選項鍵名，不帶路徑
 * @private
 * @param {Object} kpFd - 選項鍵名對資料夾路徑之物件
 */
function chkFoldersSeparate(kpFd) {
    let names = Object.keys(kpFd).map((k) => `opt.${k}`).join(', ')
    let b = false
    try {
        b = fsIsPathOverlap(Object.values(kpFd))
    }
    catch (err) {
        throw new Error(`invalid ${names}: must be paths whose real location can be read`)
    }
    if (b) {
        throw new Error(`invalid ${names}: must not be the same or contain one another`)
    }
}


//kpOwner, 本行程內各狀態資料夾(實際路徑)之持有者; 為模組內之變數, 同一行程載入兩份本套件(如src與dist)者各有一份, 彼此不知
let kpOwner = new Map()


//isOverlap, 兩資料夾(絕對路徑)是否相同或互相包含: 依實際位置判定(跟進連結); 任一方之實際位置無從取得者改比路徑, 使一方讀不到時不擋下不相干之同步器
let isOverlap = (a, b) => {
    try {
        return fsIsPathOverlap([a, b])
    }
    catch (err) {
        return isPathInside(a, b, { includeSelf: true }) || isPathInside(b, a, { includeSelf: true })
    }
}


/**
 * 建立一個狀態資料夾之持有者(每個同步器一個)：同一行程內之狀態資料夾，不得與其他同步器所持有者相同或互相包含，否則彼此把對方之檔案當成來源已移除而刪除，或清空時一併刪掉對方之資料夾
 * @private
 * @returns {Object} 回傳{ own, release }，own(fds)登記各資料夾(須已存在)，任一與他者持有者重疊即拋錯且全部不登記，已由自己持有者可重複登記；release()釋放自己所登記者
 */
function genFolderOwner() {
    let me = {}
    let own = (fds) => {

        //ks, 以實際路徑為鍵, 使同一資料夾之不同寫法(相對、絕對、連結)視為同一個; 取不到實際路徑時用絕對路徑
        let ks = fds.map((fd) => fsRealPath(fd) || path.resolve(fd))

        //others, 他者所持有者; 自己已持有者於登記時已比過, 不再比
        let others = [...kpOwner.keys()].filter((k) => kpOwner.get(k) !== me)
        let news = ks.filter((k) => kpOwner.get(k) !== me)

        //check
        if (news.some((k) => others.some((o) => isOverlap(k, o)))) {
            throw new Error('state folders are in use by another syncer in this process')
        }

        for (let k of ks) {
            kpOwner.set(k, me)
        }
    }
    let release = () => {
        for (let [k, v] of kpOwner) {
            if (v === me) {
                kpOwner.delete(k)
            }
        }
    }
    return { own, release }
}


/**
 * 確保資料夾存在，不存在則建立；建立失敗即以固定訊息拋錯(系統錯誤碼設於Error之code)
 * 指向資料夾之連結(符號連結、junction)視為已存在而不動(followLink: true)，與改前「資料夾不存在才建立」時經連結照常使用之行為一致，不因檢查建立結果而新增失敗；路徑為檔案、懸空連結、上層無法建立或無權限者建立失敗
 * @private
 * @param {String} fd - 資料夾路徑
 * @param {String} msg - 失敗時之固定訊息(勿帶路徑或輸入值)
 */
function ensureFolder(fd, msg) {
    chkFsResult(fsCreateFolder(fd, { followLink: true }), msg)
}


/**
 * 將本身為連結(符號連結、junction)之資料夾換成其實際位置，供該輪全程使用：部分檔案函數不接受連結，或對連結只複製而不刪除多出之檔；一輪之中連結改指他處者亦不影響該輪。須於各資料夾皆已存在之後呼叫
 * @private
 * @param {Object} kpFd - 選項鍵名對資料夾路徑之物件
 * @param {Function} abs - 轉為絕對路徑之函數，見genPathFixer
 * @returns {Object} 回傳新物件，不是連結者維持原寫法(傳給使用端之路徑因而與所給者一致)；連結之實際位置取不到者拋錯，訊息不帶路徑
 */
function resolveFolders(kpFd, abs) {
    let r = {}
    for (let [name, fd] of Object.entries(kpFd)) {
        r[name] = fd
        if (chkFsResult(fsGetEntryKind(abs(fd)), `failed to create ${name}`) === 'link') {
            r[name] = fsRealPath(abs(fd))
            if (r[name] === null) {
                throw new Error(`invalid opt.${name}: must be a path whose real location can be read`)
            }
        }
    }
    return r
}


/**
 * 讀取JSON檔，讀取失敗或內容不是合法JSON皆以固定訊息拋錯(訊息不含檔案內容與路徑，系統錯誤碼設於Error之code)；檔首BOM(U+FEFF)移除一個後解析
 * @private
 * @param {String} fp - 檔案路徑
 * @param {String} msg - 失敗時之固定訊息
 * @returns {*} 回傳解析後之值
 */
function readJsonFile(fp, msg) {
    return chkFsResult(fsReadJson(fp), msg)
}


/**
 * 原子寫入JSON檔(先寫同資料夾暫存檔再改名取代，寫入中途中止時目標檔仍為原內容或完整新內容)；內容為JSON.stringify(obj)(不縮排)，失敗以固定訊息拋錯(系統錯誤碼設於Error之code)
 * @private
 * @param {String} fp - 檔案路徑
 * @param {*} obj - 要寫入之值
 * @param {String} msg - 失敗時之固定訊息
 */
function writeJsonFile(fp, obj, msg) {
    chkFsResult(fsWriteTextAtomic(fp, JSON.stringify(obj)), msg)
}


//markAdd, markFail, markOld, 快取內未完成之檔其hash之前綴, 使其必不等於來源之hash:
//  markAdd為新增之處理中、處理中斷、處理後快取未寫成、整批處理失敗者(可能已寫出), markFail為新增之回呼確實以失敗結束者(逐檔處理者才分得出, 只有by-1to1), 其後皆接該次之hash; markOld為修改或刪除未完成者, 其後接原hash
let markAdd = 'undone-add:'
let markFail = 'failed-add:'
let markOld = 'undone:'


/**
 * 讀取hash快取：檔案不存在者為空陣列(首次執行)；取其狀態或讀取失敗、內容無法解析或不是陣列者拋錯，不視同首次執行，否則來源會全量重送、已移除之檔不再刪除，且快取被覆寫
 * @private
 * @param {String} fpHash - 快取檔案路徑
 * @returns {Array} 回傳快取內容，各項為{ id, hash }；該路徑為資料夾、連結等不是檔案者視同不存在
 */
function readHashCache(fpHash) {
    let msg = 'failed to read hash cache'
    if (chkFsResult(fsGetEntryKind(fpHash), msg) !== 'file') {
        return []
    }
    let hashs = readJsonFile(fpHash, msg)
    if (!isarr(hashs)) {
        throw new Error('invalid hash cache content: must be an array')
    }
    return hashs
}


/**
 * 解析快取內一檔之hash
 * @private
 * @param {*} hash - 快取內之hash
 * @returns {Object} 回傳{ mark, hash }，mark為其前綴(無前綴為空字串)，hash為去除前綴後之值
 */
function parseHash(hash) {
    let mark = [markAdd, markFail, markOld].find((v) => isestr(hash) && hash.startsWith(v)) || ''
    return { mark, hash: mark ? hash.slice(mark.length) : hash }
}


/**
 * 比對來源各檔之hash與快取，並提供快取之寫入
 * 呼叫使用端回呼之前須先寫入處理中快取(save()，本輪各異動檔皆標為未完成)，處理後再寫正式快取(save({ idsDone, idsFail, idsRedo })，只有仍未完成者留有標記；整批處理而失敗者不寫)：中斷、回呼失敗或快取未寫成者下一輪必重做，來源恢復成原內容者亦然
 * 從未新增成功者(markAdd、markFail)仍在來源時視為新增，來源已移除時視為刪除(回呼可能已留下檔案)
 * @private
 * @param {String} fpHash - 快取檔案路徑
 * @param {Array} hashsOld - 快取內容，各項為{ id, hash }，快取不存在時為空陣列
 * @param {Array} hashsNew - 來源各檔，各項為{ id, hash }
 * @returns {Object} 回傳{ r, save }，r為ltdtDiffByKey之結果{ del, add, same, diff }(其中之hash皆不帶標記)；save({ idsDone, idsFail, idsRedo })依檔名集合原子寫入快取，idsDone為已完成者，idsFail為新增或修改之回呼以失敗結束者(只影響從未新增成功者之標記)，idsRedo為本輪無異動而下一輪須重做者(標為markOld)，與已寫入者相同時不重寫，寫入失敗以固定訊息拋錯
 */
function diffHashs(fpHash, hashsOld, hashsNew) {

    //isAdd, 是否為從未新增成功者
    let isAdd = (mark) => mark === markAdd || mark === markFail

    //r, 從未新增成功而仍在來源者, 自舊側剔除而成為新增
    let idsNew = new Set(hashsNew.map((v) => v.id))
    let r = ltdtDiffByKey(hashsOld.filter((v) => {
        return !(isAdd(parseHash(get(v, 'hash')).mark) && idsNew.has(get(v, 'id')))
    }), hashsNew, 'id', { withInfor: false })
    r.del = r.del.map((v) => ({ ...v, hash: parseHash(v.hash).hash }))

    let kpOld = new Map(hashsOld.map((v) => [v.id, parseHash(v.hash)]))

    //markNew, 將仍在來源之檔標為未完成: 已新增成功過者以原hash標記, 其餘以該次之hash標為新增; 回呼以失敗結束者(isFail)標為失敗, 惟先前之處理曾中斷者可能已完整寫出, 不因重做失敗而改標
    let markNew = ({ id, hash }, isFail) => {
        let { mark, hash: hashOld } = kpOld.get(id) || { mark: markFail }
        if (!isAdd(mark)) {
            return { id, hash: `${markOld}${hashOld}` }
        }
        return { id, hash: `${isFail && mark === markFail ? markFail : markAdd}${hash}` }
    }

    //markDel, 將來源已移除之檔標為未完成: 從未新增成功者維持原標記, 其餘以原hash標記
    let markDel = ({ id }) => {
        let { mark, hash } = kpOld.get(id)
        return { id, hash: `${mark || markOld}${hash}` }
    }

    //save, 所用之清單先取副本: r(其內之項目與hashsNew為同一物件)會傳給使用端
    let idsSame = new Set(r.same.map((v) => v.id))
    let news = hashsNew.map((v) => ({ ...v }))
    let dels = r.del.map((v) => ({ ...v }))
    let saved = hashsOld
    let save = ({ idsDone = new Set(), idsFail = new Set(), idsRedo = new Set() } = {}) => {
        let rows = [
            ...news.map((v) => idsDone.has(v.id) || (idsSame.has(v.id) && !idsRedo.has(v.id)) ? v : markNew(v, idsFail.has(v.id))),
            ...dels.filter((v) => !idsDone.has(v.id)).map(markDel),
        ]
        if (!isEqual(rows, saved)) {
            writeJsonFile(fpHash, rows, 'failed to write hash cache')
            saved = rows
        }
    }

    return { r, save }
}


//codesNoFile, 取狀態時代表該路徑沒有檔案之錯誤碼: 不存在, 上層不是資料夾, 檔名過長或含NUL而不可能有該檔案(使用端自訂目標檔名者, 檔名未必能作為檔案名稱)
let codesNoFile = ['ENOENT', 'ENOTDIR', 'ENAMETOOLONG', 'ERR_INVALID_ARG_VALUE']


/**
 * 建立查詢函數：取得刪除某檔名之目標檔時，會一併刪掉其目標檔之仍在來源之各檔名
 * 不分大小寫之檔案系統上，只改大小寫之改名為新增一個檔名並刪除另一個，兩者之目標檔為同一個
 * 以檔案系統判定(dev、ino相同)，不以大小寫轉換比對檔名；有多個硬連結者另須實際路徑相同，否則為內容相同之不同檔案；檔案系統不提供ino(為0)者改比實際路徑(實際路徑還原檔名之實際大小寫)，實際路徑亦取不到或為連結者無從判定。只看<fd>/<檔名>，使用端寫至他處者無從得知
 * @private
 * @param {String} fd - 目標檔所在之資料夾
 * @param {Array} fns - 仍在來源之各檔名
 * @returns {Function} 回傳(fn) => {Array}，目標檔不存在或無從判定者為空陣列；取其狀態失敗，或與其只差大小寫之仍在來源者取狀態失敗時，以固定訊息拋錯(系統錯誤碼設於Error之code)；仍在來源之各檔狀態於第一次需要時取一次
 */
function genSameTargets(fd, fns) {

    //look, 取目標檔之識別, 不跟進連結(刪除者為連結本身); 沒有該檔或無從判定者為null
    let look = (fn) => {
        let fp = `${fd}/${fn}`
        let st = null
        try {
            st = fs.lstatSync(fp, { bigint: true })
        }
        catch (err) {
            if (codesNoFile.includes(get(err, 'code'))) {
                return null
            }
            chkFsResult({ error: err }, 'failed to read the state of the target file')
        }
        if (st.ino) {
            return { key: `${st.dev}:${st.ino}`, isMulti: st.nlink > 1n, fn, fp }
        }

        //檔案系統不提供ino, 改比實際路徑; 連結之實際路徑為其所指者, 不可用以比對連結本身
        let key = st.isSymbolicLink() ? null : fsRealPath(fp)
        return key === null ? null : { key, isMulti: false, fn, fp }
    }

    //lookNews, 取仍在來源之各檔; 取狀態失敗者以小寫檔名記其錯誤: 只有刪除只差大小寫之檔名時才可能動到它, 其餘刪除不受影響
    let lookNews = () => {
        let rows = []
        let kpErr = new Map()
        for (let fn of fns) {
            try {
                rows.push(look(fn))
            }
            catch (err) {
                kpErr.set(fn.toLowerCase(), err)
            }
        }
        return { kpFn: groupBy(rows.filter((u) => u !== null), 'key'), kpErr }
    }

    let news = null
    return (fn) => {
        let v = look(fn)
        if (v === null) {
            return []
        }
        if (news === null) {
            news = lookNews()
        }
        if (news.kpErr.has(fn.toLowerCase())) {
            throw news.kpErr.get(fn.toLowerCase())
        }
        return (news.kpFn[v.key] || []).filter((u) => {
            return !v.isMulti || fsRealPath(u.fp) === fsRealPath(v.fp)
        }).map((u) => u.fn)
    }
}


/**
 * 取自起始時刻至今經過之整秒數(捨去小數)
 * @private
 * @param {Number} ts - 起始時刻(Date.now()之毫秒值)
 * @returns {Number} 回傳整秒數
 */
function secSince(ts) {
    return Math.floor((Date.now() - ts) / 1000)
}


export { getSrLog, getErrText, getErrFields, markLogged, isLogged, callUserFun, copyData, chkItems, chkSrcFiles, chkFoldersSeparate, genFolderOwner, ensureFolder, resolveFolders, readHashCache, writeJsonFile, diffHashs, genSameTargets, secSince }
