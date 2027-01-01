import fs from 'fs'
import path from 'path'
import get from 'lodash-es/get.js'
import each from 'lodash-es/each.js'
import map from 'lodash-es/map.js'
import mapValues from 'lodash-es/mapValues.js'
import filter from 'lodash-es/filter.js'
import size from 'lodash-es/size.js'
import sortBy from 'lodash-es/sortBy.js'
import take from 'lodash-es/take.js'
import takeRight from 'lodash-es/takeRight.js'
import isEqual from 'lodash-es/isEqual.js'
import isarr from 'wsemi/src/isarr.mjs'
import isbol from 'wsemi/src/isbol.mjs'
import isday from 'wsemi/src/isday.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import cint from 'wsemi/src/cint.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import nowms2strp from 'wsemi/src/nowms2strp.mjs'
import now2str from 'wsemi/src/now2str.mjs'
import pmSeries from 'wsemi/src/pmSeries.mjs'
import fsGetEntryKind from 'wsemi/src/fsGetEntryKind.mjs'
import fsCleanFolder from 'wsemi/src/fsCleanFolder.mjs'
import fsDeleteFile from 'wsemi/src/fsDeleteFile.mjs'
import fsDeleteFolder from 'wsemi/src/fsDeleteFolder.mjs'
import fsCopyFile from 'wsemi/src/fsCopyFile.mjs'
import fsSyncFolder from 'wsemi/src/fsSyncFolder.mjs'
import fsTreeFolder from 'wsemi/src/fsTreeFolder.mjs'
import fsWriteText from 'wsemi/src/fsWriteText.mjs'
import fsReadJson from 'wsemi/src/fsReadJson.mjs'
import fsGetFileBasicHash from 'wsemi/src/fsGetFileBasicHash.mjs'
import fsRealPath from 'wsemi/src/fsRealPath.mjs'
import chkFsResult from 'wsemi/src/chkFsResult.mjs'
import chkPath from 'wsemi/src/chkPath.mjs'
import { getSrLog, getErrFields, chkFoldersSeparate, ensureFolder, resolveFolders, writeJsonFile, secSince } from './_syncKit.mjs'
import { genPathFixer } from './_absPath.mjs'


function fsGetFiles(fd, msg) {
    let vfps = []
    try {
        vfps = fsTreeFolder(fd, { levelLimit: 1 })
    }
    catch (err) {
        //列舉失敗(資料夾為連結、不存在或無法讀取)即以固定訊息中止本輪, 不以空清單代替; 有系統錯誤碼者設於code
        chkFsResult({ error: err }, msg)
    }
    vfps = filter(vfps, { isFolder: false })
    vfps = map(vfps, (v) => {
        delete v.level
        delete v.isFolder
        return v
    })
    return vfps
}


//hasItem, 資料夾內是否有任何項目; 跟進連結(儲存區可為連結), 列舉失敗即拋錯, 不視為空
function hasItem(fd) {
    let names = []
    try {
        names = fs.readdirSync(fd)
    }
    catch (err) {
        chkFsResult({ error: err }, 'failed to list fdFromStorage')
    }
    return size(names) > 0
}


//msgReadHash, 讀不到儲存區hash檔(含取其狀態失敗)之固定訊息
let msgReadHash = 'failed to read storage hash'


//readStorageHash, 讀取儲存區hash檔所載清單: 檔案不存在或內容無法解析(如他程式寫入中斷之殘缺檔)回null, 即視為與實際內容不同; 其他讀取失敗拋固定訊息
function readStorageHash(fp) {
    let r = fsReadJson(fp)
    let err = get(r, 'error')
    if (get(err, 'code') === 'ENOENT') {
        return null
    }
    if (err instanceof SyntaxError) {
        return null
    }
    return chkFsResult(r, msgReadHash)
}


//isSameHashs, 儲存區hash檔所載清單與實際清單是否相同: 兩者皆依id以碼元順序排序後比對(檔案系統列舉之順序、他程式改寫之順序不算異動); 所載不是清單者為不同
function isSameHashs(rows, hashs) {
    let sort = (vs) => {
        return [...vs].sort((a, b) => {
            let [ka, kb] = [get(a, 'id'), get(b, 'id')]
            return ka < kb ? -1 : (ka > kb ? 1 : 0)
        })
    }
    return isarr(rows) && isEqual(sort(rows), sort(hashs))
}


//歷史名稱長度: 17碼毫秒時間戳(YYYYMMDDHHmmssSSS)+3碼序號
let lenHistMs = 17
let lenHistSeq = 3


//reHist, 歷史名稱之格式: 年月日與有效之時刻(YYYYMMDDHHmmss), 現行者其後接3碼毫秒與3碼序號, 較早版本者只到秒. 日期是否存在於日曆上由isday判定
let reHist = /^(\d{4})(\d{2})(\d{2})([01]\d|2[0-3])([0-5]\d){2}(\d{6})?$/


/**
 * 判定名稱是否為本套件所產生之下載歷史名稱，為列舉、記錄與刪除下載歷史時之唯一判準：不符者不是本套件之項目，一律不碰
 * @private
 * @param {String} name - 下載歷史區或歷史狀態區內之項目名稱
 * @returns {Boolean} 回傳是否為歷史名稱
 */
function isHistName(name) {
    let m = reHist.exec(name)
    return m !== null && isday(`${m[1]}-${m[2]}-${m[3]}`)
}


/**
 * 產生本輪下載歷史之唯一名稱, 此名稱同時為歷史資料夾名與完成狀態檔名
 * 格式為20碼數字: 17碼毫秒時間戳+3碼序號. 同一毫秒內已有名稱(歷史資料夾或完成狀態檔)時, 序號取該毫秒內已用最大序號加1,
 * 使各輪名稱不重複, 且名稱依字典序排序恆等於產生順序(歷史保留數量之淘汰與同名檔取最新版皆依此排序), 序號不回收已刪除者
 * @param {String} fdHists - 下載歷史資料夾所在之資料夾
 * @param {String} fdHistStates - 完成狀態檔所在之資料夾
 * @returns {String} 回傳20碼數字名稱
 */
function genHistName(fdHists, fdHistStates) {

    //msp
    let msp = nowms2strp()

    //seq, 同一毫秒內已用最大序號加1
    let seq = 0
    each([fdHists, fdHistStates], (fd) => {
        each(fsTreeFolder(fd, { levelLimit: 1 }), (v) => {
            let name = v.name

            //同毫秒時間戳之他名稱(如尾碼為'abc'、'0x5'、'1.5')非本函數所產生, 不影響序號; 較早版本之名稱只到秒, 不會以毫秒時間戳起首
            if (isHistName(name) && name.startsWith(msp)) {
                seq = Math.max(seq, cint(name.slice(lenHistMs)) + 1)
            }
        })
    })

    //check
    if (seq >= 10 ** lenHistSeq) {
        throw new Error(`too many rounds within the same millisecond[${msp}]`)
    }

    return `${msp}${String(seq).padStart(lenHistSeq, '0')}`
}


//own, 內部參數, 由WDataSyncer給予之狀態資料夾登記函數, 單獨呼叫本函數者不登記
let syncByBuffer = async (funGetFiles, opt = {}, { own = () => {}, paths = genPathFixer() } = {}) => {

    //abs, given, 各資料夾於呼叫當時定案: 存取檔案用abs, 交給使用端函數用given
    let { abs, given } = paths

    //funGetFiles
    if (!isfun(funGetFiles)) {
        throw new Error('invalid opt.funGetFiles: must be a function')
    }

    //numKeep, 保留輪數: 決定歷史資料夾之刪除, 屬規格〈輸入參數之檢測機制〉§11 之決定刪除時機之 opt(K3 例外): 未給(undefined、null)取預設10;
    //給了須為整數且不小於0(整數字串亦可), 否則拒絕, 先於建立與刪除任何資料夾 —— 改用預設會在使用端欲多保留而寫錯時以較少之保留數刪掉歷史; 0視為1(至少保留最新一輪)
    let rd = getOptReader('w-data-syncer syncByBuffer', opt)
    let numKeep = rd.strictInt('numKeep', 10, { use: 'count' }, 'a non-negative integer')
    numKeep = Math.max(1, cint(numKeep))

    //allowEmptySource, 決定是否刪除, 給了而非布林即拒絕
    let allowEmptySource = rd.strict('allowEmptySource', false, isbol, 'a boolean')

    //useStorageHash, 只決定是否輸出清單, 無效者取預設
    let useStorageHash = rd('useStorageHash', false, isbol, 'a boolean', 'false')

    //其餘使用端函數, 不是函數者視為未給; 讀不到者(如存取器拋錯)拋錯而不當成未給, 否則會改用預設之同步
    let funProcGetFilesBefore = rd.strictRaw('funProcGetFilesBefore')
    let funProcGetFilesAfter = rd.strictRaw('funProcGetFilesAfter')
    let funSyncStorage = rd.strictRaw('funSyncStorage')

    //kpFd, 各資料夾: 皆為寫入或刪除之目標, 給了而無效(含純空白: Windows上建得出來而檔案總管開不了也刪不掉)即拒絕(不改用預設), 全部讀完才開始建立
    let kpFd = {

        //fdFromStorageTempHists, 來源端檔案下載歷史區
        fdFromStorageTempHists: rd.strictPath('fdFromStorageTempHists', './_fromStorageTempHists', { nonBlank: true }),

        //fdFromStorageTempHistStates, 來源端檔案下載歷史狀態區
        fdFromStorageTempHistStates: rd.strictPath('fdFromStorageTempHistStates', './_fromStorageTempHistStates', { nonBlank: true }),

        //fdFromStorageTemp, 來源端檔案暫存區
        fdFromStorageTemp: rd.strictPath('fdFromStorageTemp', './_fromStorageTemp', { nonBlank: true }),

        //fdFromStorage, 來源端檔案儲存區
        fdFromStorage: rd.strictPath('fdFromStorage', './_fromStorage', { nonBlank: true }),

    }
    if (useStorageHash) {

        //fdFromStorageHash, 來源端檔案Hash區
        kpFd.fdFromStorageHash = rd.strictPath('fdFromStorageHash', './_fromStorageHash', { nonBlank: true })

    }

    //check, 各資料夾重疊時, 清空或刪除其一會刪掉另一個之檔案
    chkFoldersSeparate(mapValues(kpFd, abs))

    //ensureFolder
    each(kpFd, (fd, name) => {
        ensureFolder(abs(fd), `failed to create ${name}`)
    })

    //resolveFolders, 其後只用解析連結後之位置; kpFd維持使用端所給之寫法, 只供交給使用端函數, 其餘皆用絕對路徑
    kpFd = resolveFolders(kpFd, abs)
    let { fdFromStorageTempHists, fdFromStorageTempHistStates, fdFromStorageTemp, fdFromStorage, fdFromStorageHash } = mapValues(kpFd, abs)

    //own, 登記狀態資料夾, 已由他同步器使用者拋錯
    own(Object.values(mapValues(kpFd, abs)))

    //fdsReal, 下載歷史區與歷史狀態區於本輪開始時之實際位置, 供刪除前確認; 實際位置取不到者, 其後之列舉(fsTreeFolder)亦失敗而走不到刪除
    let fdsReal = map([fdFromStorageTempHists, fdFromStorageTempHistStates], fsRealPath)

    //srLogInfo, srLogError
    let { srLogInfo, srLogError } = getSrLog(opt)

    //ts
    let ts = Date.now()

    srLogInfo({ event: 'proc', msg: 'start...', time: now2str() })

    //fdn, 本輪下載歷史之唯一名稱, 不撞名故各輪歷史資料夾與完成狀態檔彼此獨立
    let fdn = genHistName(fdFromStorageTempHists, fdFromStorageTempHistStates)
    // console.log('fdn', fdn)

    //fdDw
    let fdDw = `${kpFd.fdFromStorageTempHists}/${fdn}` //此為資料夾
    ensureFolder(abs(fdDw), 'failed to create download folder')

    //vfpsDw
    let vfpsDw = []
    if (true) {
        srLogInfo({ event: `proc-getFiles`, msg: 'start...' })

        //funProcGetFilesBefore
        if (isfun(funProcGetFilesBefore)) {
            srLogInfo({ event: `proc-funProcGetFilesBefore`, msg: 'start...' })
            await funProcGetFilesBefore(given(fdDw))
            srLogInfo({ event: `proc-funProcGetFilesBefore`, msg: 'done' })
        }

        //funGetFiles
        srLogInfo({ event: `proc-funGetFiles`, msg: 'start...' })
        vfpsDw = await funGetFiles(given(fdDw), opt)
        srLogInfo({ event: `proc-funGetFiles`, msg: 'done' })

        //funProcGetFilesAfter
        if (isfun(funProcGetFilesAfter)) {
            srLogInfo({ event: `proc-funProcGetFilesAfter`, msg: 'start...' })
            vfpsDw = await funProcGetFilesAfter(given(fdDw), vfpsDw)
            srLogInfo({ event: `proc-funProcGetFilesAfter`, msg: 'done' })
        }

        srLogInfo({ event: `proc-getFiles`, msg: 'done' })
    }

    //已完成下載時儲存狀態, 寫入失敗即中止本輪: 無完成狀態檔之資料夾視為未完成, 續行會刪除本輪下載之檔案並以舊資料同步
    if (true) {
        let fp = `${fdFromStorageTempHistStates}/${fdn}` //此為檔案
        chkFsResult(fsWriteText(fp, 'done'), 'failed to write completion state file')
    }

    //vfds, vfpsState
    let vfds = []
    let vfpsState = []
    if (true) {
        srLogInfo({ event: `proc-numKeep-fromStorageTempHists`, msg: 'start...' })

        //vfpsState, 只取名稱為歷史名稱之檔案, 其餘不屬本套件, 不動
        vfpsState = fsTreeFolder(fdFromStorageTempHistStates, { levelLimit: 1 })
        vfpsState = filter(vfpsState, (v) => !v.isFolder && isHistName(v.name))
        vfpsState = sortBy(vfpsState, 'name') //與vfds同基準升序, 保持兩者對應一致
        // console.log('vfpsState', vfpsState, size(vfpsState))

        //kpState, 完成狀態檔名稱之集合
        let kpState = new Set(map(vfpsState, 'name'))

        //vfds, 只取名稱為歷史名稱者, 其餘不論檔案或資料夾皆不屬本套件, 不動. 項目不是資料夾者(如指向之目標不存在之連結)亦列入, 不當成該輪不存在: 仍於保留輪數內者由kpFile之列舉中止本輪, 其餘每輪再試刪除
        vfds = fsTreeFolder(fdFromStorageTempHists, { levelLimit: 1 })
        vfds = filter(vfds, (v) => isHistName(v.name))
        vfds = sortBy(vfds, 'name') //明確依時間戳資料夾名升序, 確保takeRight取到最新numKeep筆與同名檔取最新版, 不依賴readdir平台順序
        // console.log('vfds', vfds, size(vfds))

        //delHist, 刪除下載歷史區之資料夾或完成狀態檔, 失敗時記錄錯誤事件而不中止本輪: 該項目本輪不論刪除成敗皆不採用, 仍存在者由之後各輪之同一比對與numKeep再次刪除
        let delHist = (funDel, v, msg) => {
            try {

                //check, 其所在之資料夾須仍於本輪開始時之實際位置, 上層於本輪中換成連結者, 其內者可能為他人之檔案
                if (!fdsReal.includes(fsRealPath(path.dirname(v.path)))) {
                    throw new Error(msg)
                }

                chkFsResult(funDel(v.path), msg)
            }
            catch (err) {
                srLogError({ event: `proc-numKeep-fromStorageTempHists`, name: v.name, ...getErrFields(err) })
            }
        }

        //以名稱集合逐一對應, 清除下載未完成之時間資料夾(無完成狀態檔)與無時間資料夾之完成狀態檔, 不以兩者數量差判斷(數量相同而集合不同時亦須清除)
        if (true) {

            //kpHist, 時間資料夾名稱之集合
            let kpHist = new Set(map(vfds, 'name'))

            //vfds, 僅保留有完成狀態之時間資料夾
            vfds = filter(vfds, (v) => {
                if (kpState.has(v.name)) {
                    return true
                }
                delHist(fsDeleteFolder, v, 'failed to delete history folder')
                return false
            })

            //vfpsState, 僅保留有時間資料夾之完成狀態檔案
            vfpsState = filter(vfpsState, (v) => {
                if (kpHist.has(v.name)) {
                    return true
                }
                delHist(fsDeleteFile, v, 'failed to delete completion state file')
                return false
            })

        }

        //n, 清除不完整者後之完整輪數, vfds與vfpsState此時名稱一一對應
        let n = size(vfds)

        //m, 淘汰輪數
        let m = 0

        //check
        if (n > numKeep) {

            //m
            m = n - numKeep

            //vfdsDel, vfpsStateDel
            let vfdsDel = take(vfds, m)
            let vfpsStateDel = take(vfpsState, m)
            // console.log('vfdsDel', vfdsDel)
            // console.log('vfpsStateDel', vfpsStateDel)

            //fsDeleteFolder, fsDeleteFile
            each(vfdsDel, (vfdDel) => {
                delHist(fsDeleteFolder, vfdDel, 'failed to delete history folder')
            })
            each(vfpsStateDel, (vfpStateDel) => {
                delHist(fsDeleteFile, vfpStateDel, 'failed to delete completion state file')
            })

            //更新為最近n次下載時間資料夾與完成狀態檔案
            vfds = takeRight(vfds, numKeep)
            vfpsState = takeRight(vfpsState, numKeep)

        }

        srLogInfo({ event: `proc-numKeep-fromStorageTempHists`, numBefore: n, numEvicted: m, numAfter: n - m, numKeep, msg: 'done' })
    }

    //kpFile, 儲存指定n筆紀錄內聯集存在之檔案, 且有重複時僅儲存最新版; 以檔名為鍵, 用Map使名為__proto__等之檔不遺漏
    let kpFile = new Map()
    if (true) {
        srLogInfo({ event: `proc-kpFile-fromStorageTempHists`, msg: 'start...' })

        //namesSkip, 因檔名而略過者, 同一檔名於各輪皆有者只記錄一次
        let namesSkip = new Set()

        each(vfds, (vfd) => {

            //vfpsHash, 歷史夾不是資料夾(如已換成連結)或無法讀取者中止本輪而不動儲存區: 略過者, 只存在於該輪之檔會自儲存區被移除
            let vfpsHash = fsGetFiles(vfd.path, 'failed to read history folder')
            // console.log('vfpsHash', vfpsHash)

            //update kpFile
            //  先移除再加入使次序依最近之輪, 其後依此次序複製: 不分大小寫之檔案系統上, 只差大小寫之檔名為同一檔, 須由最近一輪者最後寫入
            each(vfpsHash, (vfpHash) => {

                //check, 執行於Windows而檔名為其他程式無法開啟或刪除者(保留裝置名, 以點或空白結尾), 複製必遭拒: 略過而不中止本輪, 亦不改以他名寫出
                if (chkPath(vfpHash.name, 'name', { winName: true }) !== '') {
                    namesSkip.add(vfpHash.name)
                    return
                }

                kpFile.delete(vfpHash.name)
                kpFile.set(vfpHash.name, vfpHash.path)
            })

        })
        // console.log('kpFile', kpFile)

        namesSkip.forEach((name) => {
            srLogError({ event: `proc-kpFile-fromStorageTempHists`, name, msg: 'skip, the file name cannot be used on Windows' })
        })

        //num
        let num = kpFile.size

        srLogInfo({ event: `proc-kpFile-fromStorageTempHists`, num, msg: 'done' })
    }

    //check, 保留之各輪皆無檔案而儲存區已有檔案: 來源離線與來源真的清空無法分辨, 未明確允許即中止, 否則儲存區會被清空
    if (kpFile.size === 0 && !allowEmptySource && hasItem(fdFromStorage)) {
        throw new Error('invalid download result: must have at least one file unless opt.allowEmptySource is true')
    }

    if (true) {
        srLogInfo({ event: `proc-copyFile-fromStorageTempHists-to-fromStorageTemp`, msg: 'start...' })

        //fsCleanFolder, 清空失敗即中止本輪, 否則暫存區殘留之舊檔會被同步至儲存區
        chkFsResult(fsCleanFolder(fdFromStorageTemp), 'failed to clean fdFromStorageTemp')

        //fsCopyFile
        kpFile.forEach((fpSrc, name) => {
            let fpTar = `${fdFromStorageTemp}/${name}`
            chkFsResult(fsCopyFile(fpSrc, fpTar), 'failed to copy file to fdFromStorageTemp')
        })

        srLogInfo({ event: `proc-copyFile-fromStorageTempHists-to-fromStorageTemp`, msg: 'done' })
    }

    //calcHashs
    let calcHashs = async() => {

        //fsGetFiles
        let vfps = fsGetFiles(fdFromStorage, 'failed to list fdFromStorage')

        //hashs
        let hashs = []
        await pmSeries(vfps, async(v) => {
            let hash = await fsGetFileBasicHash(v.path, { type: 'md5' })
            hashs.push({
                id: v.name,
                hash,
            })
        })

        return hashs
    }

    //fpHash, 儲存區hash檔
    let fpHash = `${fdFromStorageHash}/hash.json`

    //hash檔尚不存在者, 於同步前以儲存區現況建立, 作為同步後比對之基準: 本輪同步後寫入失敗時, 下一輪仍比得出差異.
    //  取狀態失敗者不視為不存在而中止本輪: 以現況重建會使之前之輪尚未回報之異動不再回報
    if (useStorageHash && chkFsResult(fsGetEntryKind(fpHash), msgReadHash) === 'none') {
        writeJsonFile(fpHash, await calcHashs(), 'failed to write storage hash')
    }

    //bChange
    let bChange = false
    if (isfun(funSyncStorage)) {
        srLogInfo({ event: `proc-funSyncStorage-fromStorageTemp-to-fromStorage`, msg: 'start...' })

        //fsSyncFolder
        bChange = await funSyncStorage(given(kpFd.fdFromStorageTemp), given(kpFd.fdFromStorage), vfpsDw)

        //check
        if (!isbol(bChange)) {
            throw new Error('invalid funSyncStorage result: must be a boolean')
        }

        srLogInfo({ event: `proc-funSyncStorage-fromStorageTemp-to-fromStorage`, msg: 'done' })
    }
    else {
        srLogInfo({ event: `proc-syncFolder-fromStorageTemp-to-fromStorage`, msg: 'start...' })

        //fsSyncFolder
        bChange = await fsSyncFolder(fdFromStorageTemp, fdFromStorage)

        srLogInfo({ event: `proc-syncFolder-fromStorageTemp-to-fromStorage`, msg: 'done' })
    }

    //寫出hash
    if (useStorageHash) {
        srLogInfo({ event: `proc-calcHash-fromStorage-to-fromStorageHash`, msg: 'start...' })

        //hashs, 儲存區實際內容
        let hashs = await calcHashs()

        //bChange, 本輪同步有異動, 或實際內容與hash檔所載不同(之前之輪同步後寫入失敗, 其異動尚未回報)
        bChange = bChange || !isSameHashs(readStorageHash(fpHash), hashs)

        //check
        if (bChange) {

            //writeJsonFile, 原子寫入(同資料夾暫存檔再改名), 寫入中途失敗時原hash檔仍完整
            writeJsonFile(fpHash, hashs, 'failed to write storage hash')

        }

        srLogInfo({ event: `proc-calcHash-fromStorage-to-fromStorageHash`, msg: 'done' })
    }

    //s
    let s = secSince(ts)

    srLogInfo({ event: 'proc', msg: 'done', time: now2str(), timeSpent: `${s}s` })

    let r = {
        b: bChange,
    }

    return r
}


export default syncByBuffer
