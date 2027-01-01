import filter from 'lodash-es/filter.js'
import get from 'lodash-es/get.js'
import mapValues from 'lodash-es/mapValues.js'
import size from 'lodash-es/size.js'
import isEqual from 'lodash-es/isEqual.js'
import isbol from 'wsemi/src/isbol.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import fsIsFolder from 'wsemi/src/fsIsFolder.mjs'
import pmSeries from 'wsemi/src/pmSeries.mjs'
import fsGetFileBasicHash from 'wsemi/src/fsGetFileBasicHash.mjs'
import getFileName from 'wsemi/src/getFileName.mjs'
import now2str from 'wsemi/src/now2str.mjs'
import { getSrLog, getErrFields, callUserFun, chkSrcFiles, chkFoldersSeparate, ensureFolder, resolveFolders, readHashCache, diffHashs, genSameTargets, secSince } from './_syncKit.mjs'
import { genPathFixer } from './_absPath.mjs'


//own, 內部參數, 由WDataSyncer給予之狀態資料夾登記函數, 單獨呼叫本函數者不登記
let syncBy1To1 = async (opt = {}, { own = () => {}, paths = genPathFixer() } = {}) => {

    //abs, given, 各資料夾於呼叫當時定案: 存取檔案用abs, 交給使用端函數用given, 紀錄維持使用端所給之寫法
    let { abs, given } = paths

    //srLogInfo, srLogError
    let { srLogInfo, srLogError } = getSrLog(opt)

    //ts
    let ts = Date.now()

    srLogInfo({ event: 'proc', msg: 'start...', time: now2str() })

    //errs, 本輪已記錄之錯誤(funPreEnd之錯誤只記錄, 不列入)
    let errs = []

    //idsDone, 處理成功之檔名; idsFail, 新增或修改之回呼以失敗結束之檔名; idsRedo, 本輪無異動而下一輪須重做之檔名
    let idsDone = new Set()
    let idsFail = new Set()
    let idsRedo = new Set()

    //r
    let r = null

    try {

        //rd, 讀取opt: 只讀opt自有屬性; 寫入或刪除之資料夾與決定是否刪除者, 給了而無效(含純空白)即拒絕(不改用預設), 全部檢測先於建立任何資料夾, 由下方catch記錄
        let rd = getOptReader('w-data-syncer syncBy1To1', opt)

        //使用端函數, 讀不到者(如存取器拋錯)拋錯而不當成未給
        let funGetVfpsSrc = rd.strictRaw('funGetVfpsSrc')
        let funProc = rd.strictRaw('funProc')
        let funRemove = rd.strictRaw('funRemove')
        let funPreEnd = rd.strictRaw('funPreEnd')

        //fdFromStorageTempHash, 來源端檔案hash暫存區
        let fdFromStorageTempHash = rd.strictPath('fdFromStorageTempHash', './_fromStorageTempHash', { nonBlank: true })

        //fdSelfStorage, 本地端檔案儲存區
        let fdSelfStorage = rd.strictPath('fdSelfStorage', './_selfStorage', { nonBlank: true })

        //allowEmptySource
        let allowEmptySource = rd.strict('allowEmptySource', false, isbol, 'a boolean')

        //fdSrcStorage, 來源端檔案儲存區, 須已存在, 可為指向資料夾之連結
        let fdSrcStorage = rd.read('fdSrcStorage')
        if (!isestr(fdSrcStorage) || !fsIsFolder(abs(fdSrcStorage), { followLink: true })) {
            throw new Error('invalid opt.fdSrcStorage: must be an existing directory')
        }

        //check, 各資料夾重疊時, 刪除或寫入其一會動到另一個之檔案
        chkFoldersSeparate(mapValues({ fdSrcStorage, fdFromStorageTempHash, fdSelfStorage }, abs))

        //資料夾建立失敗(路徑為檔案、上層無法建立、無權限等)即以固定訊息中止本輪, 不續行呼叫使用端函數, 由下方catch記錄(系統錯誤碼設於code)
        ensureFolder(abs(fdFromStorageTempHash), 'failed to create fdFromStorageTempHash')
        ensureFolder(abs(fdSelfStorage), 'failed to create fdSelfStorage')

        //resolveFolders, 其後只用解析連結後之位置
        ;({ fdSrcStorage, fdFromStorageTempHash, fdSelfStorage } = resolveFolders({ fdSrcStorage, fdFromStorageTempHash, fdSelfStorage }, abs))

        //own, 登記狀態資料夾, 已由他同步器使用者拋錯; fdSrcStorage只讀, fdSelfStorage只刪自己快取內之檔, 皆可共用而不登記
        own([abs(fdFromStorageTempHash)])

        //callFunPreEnd
        let callFunPreEnd = async() => {

            //funPreEnd
            if (isfun(funPreEnd)) {
                srLogInfo({ event: `proc-call-funPreEnd`, msg: 'start...' })

                //funPreEnd, 經callUserFun呼叫: 同步回傳值、Promise、thenable、同步拋錯、非同步拒絕皆同一處置(記錄錯誤事件, 不使本輪失敗)
                await callUserFun('funPreEnd', funPreEnd)
                    .catch((err) => {
                        srLogError({ event: `proc-call-funPreEnd`, ...getErrFields(err) })
                    })

                srLogInfo({ event: `proc-call-funPreEnd`, msg: 'done' })
            }

        }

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

            //callFunPreEnd
            await callFunPreEnd()
                .catch(() => {})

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

        //save, 呼叫回呼前先寫入處理中快取, 寫不進去者拋錯而不呼叫任何回呼: 否則回呼成功而快取未寫成時, 其檔案可能不再處理. 無任何差異(只有順序不同)者不需要
        let num = numAdd + numDiff + numDel
        if (num > 0) {
            dh.save()
        }

        //相同數據不處理
        // await pmSeries(r.same, async(v) => {
        // })

        await pmSeries(r.add, async(v) => {

            let fn = v.id
            let fpSrc = `${fdSrcStorage}/${fn}`
            let fpTar = `${fdSelfStorage}/${fn}`

            srLogInfo({ event: `proc-add-call-funProc`, fnSrc: fn, fpSrc, fnTar: fn, fpTar, msg: 'start...' })

            //funProc, 經callUserFun呼叫: 同步回傳值、Promise、thenable、同步拋錯、非同步拒絕皆同一處置(記錄錯誤事件, 該檔於快取內留為未完成而於下一輪重做)
            let rp = await callUserFun('funProc', funProc, { fn, fpSrc: given(fpSrc), fpTar: given(fpTar) }, 'add')
                .then((v) => {
                    idsDone.add(fn)
                    return v
                })
                .catch((err) => {
                    srLogError({ event: `proc-add-call-funProc`, fnSrc: fn, fpSrc, fnTar: fn, fpTar, ...getErrFields(err) })
                    errs.push(err)
                    idsFail.add(fn)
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
            let rp = await callUserFun('funProc', funProc, { fn, fpSrc: given(fpSrc), fpTar: given(fpTar) }, 'modify')
                .then((v) => {
                    idsDone.add(fn)
                    return v
                })
                .catch((err) => {
                    srLogError({ event: `proc-modify-call-funProc`, fnSrc: fn, fpSrc, fnTar: fn, fpTar, ...getErrFields(err) })
                    errs.push(err)
                    idsFail.add(fn)
                })

            if (isestr(get(rp, 'fpSrc'))) {
                fpSrc = get(rp, 'fpSrc')
            }
            if (isestr(get(rp, 'fpTar'))) {
                fpTar = get(rp, 'fpTar')
            }

            srLogInfo({ event: `proc-modify-call-funProc`, fnSrc: getFileName(fpSrc), fpSrc, fnTar: getFileName(fpTar), fpTar, msg: 'done' })

        })

        //getSameTargets, 取得與某檔名之目標檔為同一個之仍在來源之各檔名
        let getSameTargets = genSameTargets(abs(fdSelfStorage), hashsNew.map((v) => v.id))

        await pmSeries(r.del, async(v) => {

            let fn = v.id
            // let fpSrc = `${fdSrcStorage}/${fn}`
            let fpTar = `${fdSelfStorage}/${fn}`

            //fnsKeep, 目標檔與本檔為同一個之仍在來源之各檔名. 取狀態失敗者無從得知刪除是否會動到它們, 不呼叫funRemove而留為未完成, 於下一輪重做
            let fnsKeep = []
            try {
                fnsKeep = getSameTargets(fn)
            }
            catch (err) {
                srLogError({ event: `proc-remove-call-funRemove`, fnSrc: '', fpSrc: '', fnTar: fn, fpTar, ...getErrFields(err) })
                errs.push(err)
                return
            }

            //check, 只改大小寫之改名於不分大小寫之檔案系統上, 舊檔名之目標檔即新檔名者, 刪除會使新檔缺少, 不呼叫funRemove
            if (size(fnsKeep) > 0) {

                //保留之檔於本輪失敗者, 目標檔仍為舊檔名之內容, 舊檔名留為未完成: 視為完成時快取內只剩從未新增成功者, 其後來源清單為空即會刪掉目標檔
                if (fnsKeep.some((v) => idsFail.has(v))) {
                    srLogInfo({ event: `proc-remove-call-funRemove`, fnSrc: '', fpSrc: '', fnTar: fn, fpTar, msg: 'skip, the target file belongs to another file of the source that failed, retry it in the next round' })
                    return
                }

                //視為完成. 來源原即同時有兩者時, 目標檔可能為已移除者之內容, 故保留之檔於下一輪重做一次(本輪已新增或修改者不需要)
                idsDone.add(fn)
                fnsKeep.forEach((v) => idsRedo.add(v))
                srLogInfo({ event: `proc-remove-call-funRemove`, fnSrc: '', fpSrc: '', fnTar: fn, fpTar, msg: 'skip, the target file belongs to another file of the source' })
                return
            }

            srLogInfo({ event: `proc-remove-call-funRemove`, fnSrc: '', fpSrc: '', fnTar: fn, fpTar, msg: 'start...' })

            //funRemove
            let rp = await callUserFun('funRemove', funRemove, { fn, fpSrc: '', fpTar: given(fpTar) }, 'remove')
                .then((v) => {
                    idsDone.add(fn)
                    return v
                })
                .catch((err) => {
                    srLogError({ event: `proc-remove-call-funRemove`, fnSrc: '', fpSrc: '', fnTar: fn, fpTar, ...getErrFields(err) })
                    errs.push(err)
                })

            if (isestr(get(rp, 'fpTar'))) {
                fpTar = get(rp, 'fpTar')
            }

            srLogInfo({ event: `proc-remove-call-funRemove`, fnSrc: '', fpSrc: '', fnTar: getFileName(fpTar), fpTar, msg: 'done' })

        })

        //callFunPreEnd
        await callFunPreEnd()
            .catch(() => {})

        //numFail, 處理失敗之檔案數
        let numFail = num - idsDone.size
        if (numFail > 0) {
            srLogInfo({ event: `proc`, numFail, msg: 'some files failed, retry them in the next round' })
        }

        //save, 寫入正式快取: 成功者用新內容, 失敗者留為未完成, 使下一輪只重做失敗者
        dh.save({ idsDone, idsFail, idsRedo })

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

    //只列處理成功者
    let pickDone = (rows) => {
        return filter(rows, (v) => idsDone.has(v.id))
    }
    return {
        b: idsDone.size > 0,
        bErr,
        add: pickDone(r.add),
        modify: pickDone(r.diff),
        remove: pickDone(r.del),
        same: r.same,
        ...rErr,
    }
}


export default syncBy1To1
