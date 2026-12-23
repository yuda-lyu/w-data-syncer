import get from 'lodash-es/get.js'
import size from 'lodash-es/size.js'
import isEqual from 'lodash-es/isEqual.js'
import isarr from 'wsemi/src/isarr.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import iseobj from 'wsemi/src/iseobj.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import fsIsFile from 'wsemi/src/fsIsFile.mjs'
import fsIsFolder from 'wsemi/src/fsIsFolder.mjs'
import pmSeries from 'wsemi/src/pmSeries.mjs'
import fsGetFileBasicHash from 'wsemi/src/fsGetFileBasicHash.mjs'
import ltdtDiffByKey from 'wsemi/src/ltdtDiffByKey.mjs'
import getErrorMessage from 'wsemi/src/getErrorMessage.mjs'
import getFileName from 'wsemi/src/getFileName.mjs'
import now2str from 'wsemi/src/now2str.mjs'
import { getSrLog, callUserFun, ensureFolder, readJsonFile, writeJsonFile, secSince } from './_syncKit.mjs'


let syncBy1To1 = async (opt = {}) => {

    //fdSrcStorage, 來源端檔案儲存區
    let fdSrcStorage = get(opt, 'fdSrcStorage')

    //fdFromStorageTempHash, 來源端檔案hash暫存區
    let fdFromStorageTempHash = get(opt, 'fdFromStorageTempHash')
    if (!isestr(fdFromStorageTempHash)) {
        fdFromStorageTempHash = `./_fromStorageTempHash`
    }

    //fdSelfStorage, 本地端檔案儲存區
    let fdSelfStorage = get(opt, 'fdSelfStorage')
    if (!isestr(fdSelfStorage)) {
        fdSelfStorage = `./_selfStorage`
    }

    //params
    let funGetVfpsSrc = get(opt, 'funGetVfpsSrc')
    let funProc = get(opt, 'funProc')
    let funRemove = get(opt, 'funRemove')
    let funPreEnd = get(opt, 'funPreEnd')

    //srLogInfo, srLogError
    let { srLogInfo, srLogError } = getSrLog(opt)

    //ts
    let ts = Date.now()

    srLogInfo({ event: 'proc', msg: 'start...', time: now2str() })

    //rr
    let rr = {
        b: false,
        bErr: false,
    }

    //bChange
    let bChange = false

    //bError
    let bError = false

    //r
    let r = null

    try {

        //資料夾建立失敗(路徑為檔案、懸空連結、上層無法建立、無權限等)即以固定訊息中止本輪, 不續行呼叫使用端函數, 由下方catch記錄(系統錯誤碼設於code)
        ensureFolder(fdFromStorageTempHash, 'failed to create fdFromStorageTempHash')
        ensureFolder(fdSelfStorage, 'failed to create fdSelfStorage')

        //check
        if (!fsIsFolder(fdSrcStorage)) {
            srLogError({ event: `proc`, msg: `fdSrcStorage[${fdSrcStorage}] does not exist` })
            return {
                ...rr,
                bErr: true,
            }
        }

        //callFunPreEnd
        let callFunPreEnd = async() => {

            //funPreEnd
            if (isfun(funPreEnd)) {
                srLogInfo({ event: `proc-call-funPreEnd`, msg: 'start...' })

                //funPreEnd, 經callUserFun呼叫: 同步回傳值、Promise、thenable、同步拋錯、非同步拒絕皆同一處置(記錄錯誤事件, 不使本輪失敗)
                await callUserFun('funPreEnd', funPreEnd)
                    .catch((err) => {
                        srLogError({ event: `proc-call-funPreEnd`, msg: getErrorMessage(err) })
                    })

                srLogInfo({ event: `proc-call-funPreEnd`, msg: 'done' })
            }

        }

        //fpHash
        let fpHash = `${fdFromStorageTempHash}/hash.json`

        //hashsOld
        let hashsOld = []

        //check
        if (fsIsFile(fpHash)) {
            hashsOld = readJsonFile(fpHash, 'failed to read hash cache')

            //check, 快取內容須為陣列, 與解析失敗同處置(拋錯由下方catch記錄並中止本輪), 非陣列不視同無快取, 否則來源會全量重送, 或靜默不同步且快取被覆寫
            if (!isarr(hashsOld)) {
                throw new Error(`invalid hash cache content: must be an array`)
            }
        }

        //vfps
        let vfps = await funGetVfpsSrc()

        //hashsNew
        let hashsNew = []
        await pmSeries(vfps, async(v) => {
            let hash = await fsGetFileBasicHash(v.path, { type: 'md5' })
            hashsNew.push({
                id: v.name,
                hash,
            })
        })

        //check
        if (isEqual(hashsNew, hashsOld)) {
            srLogInfo({ event: `proc`, msg: `all file hashes unchanged, skip` })

            //callFunPreEnd
            await callFunPreEnd()
                .catch(() => {})

            return rr
        }

        //ltdtDiffByKey
        r = ltdtDiffByKey(hashsOld, hashsNew, 'id', { withInfor: false })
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

        //bChange
        bChange = numAdd > 0 || numDiff > 0 || numDel > 0

        //相同數據不處理
        // await pmSeries(r.same, async(v) => {
        // })

        await pmSeries(r.add, async(v) => {

            let fn = v.id
            let fpSrc = `${fdSrcStorage}/${fn}`
            let fpTar = `${fdSelfStorage}/${fn}`

            srLogInfo({ event: `proc-add-call-funProc`, fnSrc: fn, fpSrc, fnTar: fn, fpTar, msg: 'start...' })

            //funProc, 經callUserFun呼叫: 同步回傳值、Promise、thenable、同步拋錯、非同步拒絕皆同一處置(記錄錯誤事件並使本輪不更新hash)
            let rp = await callUserFun('funProc', funProc, { fn, fpSrc, fpTar }, 'add')
                .catch((err) => {
                    srLogError({ event: `proc-add-call-funProc`, fnSrc: fn, fpSrc, fnTar: fn, fpTar, msg: getErrorMessage(err) })
                    bError = true
                })

            if (isestr(get(rp, 'fpSrc'))) {
                fpSrc = get(rp, 'fpSrc')
            }
            if (isestr(get(rp, 'fpTar'))) {
                fpTar = get(rp, 'fpTar')
            }

            srLogInfo({ event: `proc-add-call-funProc`, fnSrc: getFileName(fpSrc), fpSrc, fnTar: getFileName(fpTar), fpTar, msg: 'done' })

        })

        await pmSeries(r.diff, async(v) => {

            let fn = v.id
            let fpSrc = `${fdSrcStorage}/${fn}`
            let fpTar = `${fdSelfStorage}/${fn}`
            // let fpTarOld = `${fdSelfStorageOld}/${fn}`

            srLogInfo({ event: `proc-modify-call-funProc`, fnSrc: fn, fpSrc, fnTar: fn, fpTar, msg: 'start...' })

            //不複製舊檔 fpTar 至 fpTarOld, 因 fpTar 會有改名問題, 若 modify 須提供變更前後檔案, 由呼叫處自行處理

            //funProc
            let rp = await callUserFun('funProc', funProc, { fn, fpSrc, fpTar }, 'modify')
                .catch((err) => {
                    srLogError({ event: `proc-modify-call-funProc`, fnSrc: fn, fpSrc, fnTar: fn, fpTar, msg: getErrorMessage(err) })
                    bError = true
                })

            if (isestr(get(rp, 'fpSrc'))) {
                fpSrc = get(rp, 'fpSrc')
            }
            if (isestr(get(rp, 'fpTar'))) {
                fpTar = get(rp, 'fpTar')
            }

            srLogInfo({ event: `proc-modify-call-funProc`, fnSrc: getFileName(fpSrc), fpSrc, fnTar: getFileName(fpTar), fpTar, msg: 'done' })

        })

        await pmSeries(r.del, async(v) => {

            let fn = v.id
            // let fpSrc = `${fdSrcStorage}/${fn}`
            let fpTar = `${fdSelfStorage}/${fn}`

            srLogInfo({ event: `proc-remove-call-funRemove`, fnSrc: '', fpSrc: '', fnTar: fn, fpTar, msg: 'start...' })

            //funRemove
            let rp = await callUserFun('funRemove', funRemove, { fn, fpSrc: '', fpTar }, 'remove')
                .catch((err) => {
                    srLogError({ event: `proc-remove-call-funRemove`, fnSrc: '', fpSrc: '', fnTar: fn, fpTar, msg: getErrorMessage(err) })
                    bError = true
                })

            if (isestr(get(rp, 'fpTar'))) {
                fpTar = get(rp, 'fpTar')
            }

            srLogInfo({ event: `proc-remove-call-funRemove`, fnSrc: '', fpSrc: '', fnTar: getFileName(fpTar), fpTar, msg: 'done' })

        })

        //callFunPreEnd
        await callFunPreEnd()
            .catch(() => {})

        //check
        if (bError) {
            srLogInfo({ event: `proc`, msg: `an error occurred, skip updating hash` })
        }
        else {

            //writeJsonFile, 原子寫入(同資料夾暫存檔再改名), 寫入中途失敗時原快取仍完整
            writeJsonFile(fpHash, hashsNew, 'failed to write hash cache')

        }

    }
    catch (err) {
        //code, 檔案操作失敗之訊息為固定文字而不含系統錯誤碼, 錯誤帶字串code者併記
        let code = get(err, 'code')
        srLogError({ event: `proc`, msg: getErrorMessage(err), ...(isestr(code) ? { code } : {}) })
        bError = true
    }

    //s
    let s = secSince(ts)

    srLogInfo({ event: 'proc', msg: 'done', time: now2str(), timeSpent: `${s}s` })

    //rr
    rr = {
        b: bChange,
        bErr: bError,
    }
    if (iseobj(r)) {
        rr = {
            ...rr,
            add: r.add,
            modify: r.diff,
            remove: r.del,
            same: r.same,
        }
    }

    return rr
}


export default syncBy1To1
