import get from 'lodash-es/get.js'
import each from 'lodash-es/each.js'
import map from 'lodash-es/map.js'
import filter from 'lodash-es/filter.js'
import keys from 'lodash-es/keys.js'
import size from 'lodash-es/size.js'
import sortBy from 'lodash-es/sortBy.js'
import take from 'lodash-es/take.js'
import takeRight from 'lodash-es/takeRight.js'
import isEqual from 'lodash-es/isEqual.js'
import isbol from 'wsemi/src/isbol.mjs'
import iseint from 'wsemi/src/iseint.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import cint from 'wsemi/src/cint.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import nowms2strp from 'wsemi/src/nowms2strp.mjs'
import now2str from 'wsemi/src/now2str.mjs'
import pmSeries from 'wsemi/src/pmSeries.mjs'
import fsExists from 'wsemi/src/fsExists.mjs'
import fsIsFolder from 'wsemi/src/fsIsFolder.mjs'
import fsCleanFolder from 'wsemi/src/fsCleanFolder.mjs'
import fsDeleteFile from 'wsemi/src/fsDeleteFile.mjs'
import fsDeleteFolder from 'wsemi/src/fsDeleteFolder.mjs'
import fsCopyFile from 'wsemi/src/fsCopyFile.mjs'
import fsSyncFolder from 'wsemi/src/fsSyncFolder.mjs'
import fsTreeFolder from 'wsemi/src/fsTreeFolder.mjs'
import fsWriteText from 'wsemi/src/fsWriteText.mjs'
import fsReadJson from 'wsemi/src/fsReadJson.mjs'
import fsGetFileBasicHash from 'wsemi/src/fsGetFileBasicHash.mjs'
import chkFsResult from 'wsemi/src/chkFsResult.mjs'
import { getSrLog, ensureFolder, writeJsonFile, secSince } from './_syncKit.mjs'


function fsGetFiles(fd, levelLimit = 1) {
    let vfps = []
    try {
        vfps = fsTreeFolder(fd, { levelLimit })
    }
    catch (err) {
        //列舉失敗(儲存區為連結、不存在或無法讀取)即中止本輪, 不以空清單代替; 有系統錯誤碼者設於code
        chkFsResult({ error: err }, 'failed to list fdFromStorage')
    }
    vfps = filter(vfps, { isFolder: false })
    vfps = map(vfps, (v) => {
        delete v.level
        delete v.isFolder
        return v
    })
    return vfps
}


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
    return chkFsResult(r, 'failed to read storage hash')
}


//歷史名稱長度: 17碼毫秒時間戳(YYYYMMDDHHmmssSSS)+3碼序號
let lenHistMs = 17
let lenHistSeq = 3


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
            if (name.length === lenHistMs + lenHistSeq && name.startsWith(msp)) {
                let tail = name.slice(lenHistMs)

                //序號尾碼須為整數才納入計算, 同毫秒時間戳之他名稱(如'abc'、'0x5'、'1.5'、'x12')非本函數所產生, 不使cint轉為0或進位而影響序號
                if (iseint(tail, { use: 'count' })) {
                    seq = Math.max(seq, cint(tail) + 1)
                }
            }
        })
    })

    //check
    if (seq >= 10 ** lenHistSeq) {
        throw new Error(`too many rounds within the same millisecond[${msp}]`)
    }

    return `${msp}${String(seq).padStart(lenHistSeq, '0')}`
}


let syncByBuffer = async (funGetFiles, opt = {}) => {

    //funGetFiles
    if (!isfun(funGetFiles)) {
        throw new Error(`funGetFiles must be a function`)
    }

    //numKeep, 保留輪數: 決定歷史資料夾之刪除, 屬規格〈輸入參數之檢測機制〉§11 之決定刪除時機之 opt(K3 例外): 未給(undefined、null)取預設10;
    //給了須為整數且不小於0(整數字串亦可), 否則拒絕, 先於建立與刪除任何資料夾 —— 改用預設會在使用端欲多保留而寫錯時以較少之保留數刪掉歷史; 0視為1(至少保留最新一輪)
    let rd = getOptReader('w-data-syncer syncByBuffer', opt)
    let numKeep = rd.strictInt('numKeep', 10, { use: 'count' }, 'a non-negative integer')
    numKeep = Math.max(1, cint(numKeep))

    //fdFromStorageTempHists, 來源端檔案下載歷史區
    let fdFromStorageTempHists = get(opt, 'fdFromStorageTempHists')
    if (!isestr(fdFromStorageTempHists)) {
        fdFromStorageTempHists = `./_fromStorageTempHists`
    }
    ensureFolder(fdFromStorageTempHists, 'failed to create fdFromStorageTempHists')

    //fdFromStorageTempHistStates, 來源端檔案下載歷史狀態區
    let fdFromStorageTempHistStates = get(opt, 'fdFromStorageTempHistStates')
    if (!isestr(fdFromStorageTempHistStates)) {
        fdFromStorageTempHistStates = `./_fromStorageTempHistStates`
    }
    ensureFolder(fdFromStorageTempHistStates, 'failed to create fdFromStorageTempHistStates')

    //fdFromStorageTemp, 來源端檔案暫存區
    let fdFromStorageTemp = get(opt, 'fdFromStorageTemp')
    if (!isestr(fdFromStorageTemp)) {
        fdFromStorageTemp = `./_fromStorageTemp`
    }
    ensureFolder(fdFromStorageTemp, 'failed to create fdFromStorageTemp')

    //fdFromStorage, 來源端檔案儲存區
    let fdFromStorage = get(opt, 'fdFromStorage')
    if (!isestr(fdFromStorage)) {
        fdFromStorage = `./_fromStorage`
    }
    ensureFolder(fdFromStorage, 'failed to create fdFromStorage')

    //funProcGetFilesBefore
    let funProcGetFilesBefore = get(opt, 'funProcGetFilesBefore', null)

    //funProcGetFilesAfter
    let funProcGetFilesAfter = get(opt, 'funProcGetFilesAfter', null)

    //funSyncStorage
    let funSyncStorage = get(opt, 'funSyncStorage', null)

    //useStorageHash
    let useStorageHash = get(opt, 'useStorageHash')
    if (!isbol(useStorageHash)) {
        useStorageHash = false
    }

    //fdFromStorageHash, 來源端檔案Hash區
    let fdFromStorageHash = get(opt, 'fdFromStorageHash')
    if (!isestr(fdFromStorageHash)) {
        fdFromStorageHash = `./_fromStorageHash`
    }
    if (useStorageHash) {
        ensureFolder(fdFromStorageHash, 'failed to create fdFromStorageHash')
    }

    //srLogInfo, srLogError
    let { srLogInfo, srLogError } = getSrLog(opt)

    //ts
    let ts = Date.now()

    srLogInfo({ event: 'proc', msg: 'start...', time: now2str() })

    //fdn, 本輪下載歷史之唯一名稱, 不撞名故各輪歷史資料夾與完成狀態檔彼此獨立
    let fdn = genHistName(fdFromStorageTempHists, fdFromStorageTempHistStates)
    // console.log('fdn', fdn)

    //fdDw
    let fdDw = `${fdFromStorageTempHists}/${fdn}` //此為資料夾
    ensureFolder(fdDw, 'failed to create download folder')

    //vfpsDw
    let vfpsDw = []
    if (true) {
        srLogInfo({ event: `proc-getFiles`, msg: 'start...' })

        //funProcGetFilesBefore
        if (isfun(funProcGetFilesBefore)) {
            srLogInfo({ event: `proc-funProcGetFilesBefore`, msg: 'start...' })
            await funProcGetFilesBefore(fdDw)
            srLogInfo({ event: `proc-funProcGetFilesBefore`, msg: 'done' })
        }

        //funGetFiles
        srLogInfo({ event: `proc-funGetFiles`, msg: 'start...' })
        vfpsDw = await funGetFiles(fdDw, opt)
        srLogInfo({ event: `proc-funGetFiles`, msg: 'done' })

        //funProcGetFilesAfter
        if (isfun(funProcGetFilesAfter)) {
            srLogInfo({ event: `proc-funProcGetFilesAfter`, msg: 'start...' })
            vfpsDw = await funProcGetFilesAfter(fdDw, vfpsDw)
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

        //vfds
        vfds = fsTreeFolder(fdFromStorageTempHists, { levelLimit: 1 })
        vfds = filter(vfds, { isFolder: true })
        vfds = sortBy(vfds, 'name') //明確依時間戳資料夾名升序, 確保takeRight取到最新numKeep筆與同名檔取最新版, 不依賴readdir平台順序
        // console.log('vfds', vfds, size(vfds))

        //vfpsState
        vfpsState = fsTreeFolder(fdFromStorageTempHistStates, { levelLimit: 1 })
        vfpsState = filter(vfpsState, { isFolder: false })
        vfpsState = sortBy(vfpsState, 'name') //與vfds同基準升序, 保持兩者對應一致
        // console.log('vfpsState', vfpsState, size(vfpsState))

        //delHist, 刪除下載歷史區之資料夾或完成狀態檔, 失敗時記錄錯誤事件而不中止本輪: 該項目本輪不論刪除成敗皆不採用, 仍存在者由之後各輪之同一比對與numKeep再次刪除
        let delHist = (funDel, v, msg) => {
            try {
                chkFsResult(funDel(v.path), msg)
            }
            catch (err) {
                srLogError({ event: `proc-numKeep-fromStorageTempHists`, name: v.name, msg: err.message, ...(isestr(err.code) ? { code: err.code } : {}) })
            }
        }

        //以名稱集合逐一對應, 清除下載未完成之時間資料夾(無完成狀態檔)與無時間資料夾之完成狀態檔, 不以兩者數量差判斷(數量相同而集合不同時亦須清除)
        if (true) {

            //kpFd, 時間資料夾名稱之集合
            let kpFd = new Set(map(vfds, 'name'))

            //kpState, 完成狀態檔名稱之集合
            let kpState = new Set(map(vfpsState, 'name'))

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
                if (kpFd.has(v.name)) {
                    return true
                }
                delHist(fsDeleteFile, v, 'failed to delete completion state file')
                return false
            })

        }

        //n, 清除不完整者後之完整輪數, vfds與vfpsState此時名稱一一對應
        let n = size(vfds)

        //m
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

        srLogInfo({ event: `proc-numKeep-fromStorageTempHists`, numBefore: n, numAfter: m, numKeep, msg: 'done' })
    }

    //kpFile, 儲存指定n筆紀錄內聯集存在之檔案, 且有重複時僅儲存最新版
    let kpFile = {}
    if (true) {
        srLogInfo({ event: `proc-kpFile-fromStorageTempHists`, msg: 'start...' })

        each(vfds, (vfd) => {

            //check
            if (!fsIsFolder(vfd.path)) {
                srLogError({ event: `proc-kpFile-fromStorageTempHists`, msg: `fdp[${vfd.path}] does not exist` })
                return true //跳出換下一個
            }

            //vfpsHash
            let vfpsHash = fsTreeFolder(vfd.path, { levelLimit: 1 })
            vfpsHash = filter(vfpsHash, { isFolder: false })
            // console.log('vfpsHash', vfpsHash)

            //update kpFile
            each(vfpsHash, (vfpHash) => {
                kpFile[vfpHash.name] = vfpHash.path
            })

        })
        // console.log('kpFile', kpFile)

        //num
        let num = size(keys(kpFile))

        srLogInfo({ event: `proc-kpFile-fromStorageTempHists`, num, msg: 'done' })
    }

    if (true) {
        srLogInfo({ event: `proc-copyFile-fromStorageTempHists-to-fromStorageTemp`, msg: 'start...' })

        //fsCleanFolder, 清空失敗即中止本輪, 否則暫存區殘留之舊檔會被同步至儲存區
        chkFsResult(fsCleanFolder(fdFromStorageTemp), 'failed to clean fdFromStorageTemp')

        //fsCopyFile
        each(kpFile, (fpSrc, name) => {
            let fpTar = `${fdFromStorageTemp}/${name}`
            chkFsResult(fsCopyFile(fpSrc, fpTar), 'failed to copy file to fdFromStorageTemp')
        })

        srLogInfo({ event: `proc-copyFile-fromStorageTempHists-to-fromStorageTemp`, msg: 'done' })
    }

    //calcHashs
    let calcHashs = async() => {

        //fsGetFiles
        let vfps = fsGetFiles(fdFromStorage, 1)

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

    //hash檔尚不存在者, 於同步前以儲存區現況建立, 作為同步後比對之基準: 本輪同步後寫入失敗時, 下一輪仍比得出差異
    if (useStorageHash && !fsExists(fpHash)) {
        writeJsonFile(fpHash, await calcHashs(), 'failed to write storage hash')
    }

    //bChange
    let bChange = false
    if (isfun(funSyncStorage)) {
        srLogInfo({ event: `proc-funSyncStorage-fromStorageTemp-to-fromStorage`, msg: 'start...' })

        //fsSyncFolder
        bChange = await funSyncStorage(fdFromStorageTemp, fdFromStorage, vfpsDw)

        //check
        if (!isbol(bChange)) {
            throw new Error(`funSyncStorage return value must be boolean`)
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
        bChange = bChange || !isEqual(readStorageHash(fpHash), hashs)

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
