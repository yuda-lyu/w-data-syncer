import size from 'lodash-es/size.js'
import isEqual from 'lodash-es/isEqual.js'
import isbol from 'wsemi/src/isbol.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import pmSeries from 'wsemi/src/pmSeries.mjs'
import fsGetFileBasicHash from 'wsemi/src/fsGetFileBasicHash.mjs'
import now2str from 'wsemi/src/now2str.mjs'
import { getSrLog, getErrFields, callUserFun, copyData, chkSrcFiles, ensureFolder, resolveFolders, readHashCache, diffHashs, secSince } from './_syncKit.mjs'
import { genPathFixer } from './_absPath.mjs'


//own, 內部參數, 由WDataSyncer給予之狀態資料夾登記函數, 單獨呼叫本函數者不登記
let syncByNTo1 = async (opt = {}, { own = () => {}, paths = genPathFixer() } = {}) => {

    //abs, 資料夾於呼叫當時定案
    let { abs } = paths

    //srLogInfo, srLogError
    let { srLogInfo, srLogError } = getSrLog(opt)

    //ts
    let ts = Date.now()

    srLogInfo({ event: 'proc', msg: 'start...', time: now2str() })

    //errs, 本輪已記錄之錯誤
    let errs = []

    //bDone, 是否已處理成功, funProc為整批處理, 成敗亦以整批計
    let bDone = false

    //r
    let r = null

    try {

        //rd, 讀取opt: 只讀opt自有屬性; 寫入之資料夾與決定是否刪除者, 給了而無效(含純空白)即拒絕(不改用預設), 全部檢測先於建立資料夾, 由下方catch記錄
        let rd = getOptReader('w-data-syncer syncByNTo1', opt)

        //使用端函數, 讀不到者(如存取器拋錯)拋錯而不當成未給
        let funGetVfpsSrc = rd.strictRaw('funGetVfpsSrc')
        let funProc = rd.strictRaw('funProc')

        //fdFromStorageTempHash, 來源端檔案hash暫存區
        let fdFromStorageTempHash = rd.strictPath('fdFromStorageTempHash', './_fromStorageTempHash', { nonBlank: true })

        //allowEmptySource
        let allowEmptySource = rd.strict('allowEmptySource', false, isbol, 'a boolean')

        //資料夾建立失敗(路徑為檔案、懸空連結、上層無法建立、無權限等)即以固定訊息中止本輪, 不續行呼叫使用端函數, 由下方catch記錄(系統錯誤碼設於code)
        ensureFolder(abs(fdFromStorageTempHash), 'failed to create fdFromStorageTempHash')

        //resolveFolders, 其後只用解析連結後之位置
        ;({ fdFromStorageTempHash } = resolveFolders({ fdFromStorageTempHash }, abs))

        //own, 登記狀態資料夾, 已由他同步器使用者拋錯
        own([abs(fdFromStorageTempHash)])

        //fpHash
        let fpHash = `${abs(fdFromStorageTempHash)}/hash.json`

        //hashsOld, 讀不到或內容不符者拋錯由下方catch記錄並中止本輪, 不視同首次執行
        let hashsOld = readHashCache(fpHash)

        //vfps, 各檔之相對路徑以呼叫funGetVfpsSrc當時之工作目錄為準
        let { abs: absSrc } = genPathFixer()
        let vfps = await funGetVfpsSrc()
        chkSrcFiles(vfps, hashsOld, allowEmptySource)

        //hashsNew
        let hashsNew = []
        await pmSeries(vfps, async(v) => {
            let hash = await fsGetFileBasicHash(absSrc(v.path), { type: 'md5' })
            hashsNew.push({
                id: v.name,
                hash,
            })
        })

        //check
        if (isEqual(hashsNew, hashsOld)) {
            srLogInfo({ event: `proc`, msg: `all file hashes unchanged, skip` })
            return { b: false, bErr: false }
        }

        //diffHashs
        let dh = diffHashs(fpHash, hashsOld, hashsNew)
        r = dh.r
        // console.log('ltdtDiffByKey', r)
        //   del: [ {...} ],
        //   add: [ {...} ],
        //   same: [ {...} ],
        //   diff: [ {...} ],
        let numDel = size(r.del)
        let numAdd = size(r.add)
        let numDiff = size(r.diff)
        let numSame = size(r.same)
        srLogInfo({ event: `proc-ltdtDiffByKey`, numAdd, numDiff, numDel, numSame, msg: 'done' })

        //save, 呼叫funProc前先寫入處理中快取, 寫不進去者拋錯而不呼叫: 否則funProc成功而快取未寫成時, 其檔案可能不再處理
        //  idsRedo, 只有順序不同者各檔皆標為須重做: 沒有標記者, funProc只寫出一部分即失敗或中斷而來源恢復原順序時, 會被視為沒有異動, 合併結果停在半成品
        let ids = new Set([...r.add, ...r.diff, ...r.del].map((v) => v.id))
        let idsRedo = new Set(ids.size > 0 ? [] : r.same.map((v) => v.id))
        dh.save({ idsRedo })

        srLogInfo({ event: `proc-modify-call-funProc`, msg: 'start...' })

        //funProc, 經callUserFun呼叫: 同步回傳值、Promise、thenable、同步拋錯、非同步拒絕皆同一處置(記錄錯誤事件, 各檔於快取內留為未完成而於下一輪重做)
        //  交給複本: 使用端以就地取出之方式逐一處理各清單者(如shift、splice), 其後之事件仍須列出全部檔案
        await callUserFun('funProc', funProc, copyData(r))
            .then(() => {
                bDone = true
            })
            .catch((err) => {
                srLogError({ event: `proc-modify-call-funProc`, ...getErrFields(err) })
                errs.push(err)
            })

        srLogInfo({ event: `proc-modify-call-funProc`, msg: 'done' })

        //numFail, 標為須重做之檔案數
        if (!bDone) {
            srLogInfo({ event: `proc`, numFail: ids.size + idsRedo.size, msg: 'some files failed, retry them in the next round' })
        }

        //save, 成功者寫入正式快取(不帶標記). 失敗者不寫, 快取維持呼叫funProc前之內容:
        //  整批合併於中途失敗者可能已寫出部分檔案, 留著處理中之標記使來源清單為空時不會當成從未寫出而刪除, 且不論其後之順序為何皆再呼叫funProc
        if (bDone) {
            dh.save({ idsDone: ids })
        }

    }
    catch (err) {
        srLogError({ event: `proc`, ...getErrFields(err) })
        errs.push(err)
    }

    //s
    let s = secSince(ts)

    srLogInfo({ event: 'proc', msg: 'done', time: now2str(), timeSpent: `${s}s` })

    //bErr, errs為內部欄位, 有錯誤時才附, 由WDataSyncer取出通報
    let bErr = size(errs) > 0
    let rErr = bErr ? { errs } : {}

    //check, 比對前即失敗者無各分類清單
    if (r === null) {
        return { b: false, bErr, ...rErr }
    }

    //處理失敗者各清單為空
    let add = bDone ? r.add : []
    let modify = bDone ? r.diff : []
    let remove = bDone ? r.del : []
    return {
        b: size(add) > 0 || size(modify) > 0 || size(remove) > 0,
        bErr,
        add,
        modify,
        remove,
        same: r.same,
        ...rErr,
    }
}


export default syncByNTo1
