import path from 'path'
import get from 'lodash-es/get.js'
import each from 'lodash-es/each.js'
import map from 'lodash-es/map.js'
import filter from 'lodash-es/filter.js'
import every from 'lodash-es/every.js'
import trim from 'lodash-es/trim.js'
import keys from 'lodash-es/keys.js'
import size from 'lodash-es/size.js'
import join from 'lodash-es/join.js'
import evem from 'wsemi/src/evem.mjs'
import evEmit from 'wsemi/src/evEmit.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import isstr from 'wsemi/src/isstr.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import fsIsFile from 'wsemi/src/fsIsFile.mjs'
import fsReadText from 'wsemi/src/fsReadText.mjs'
import chkFsResult from 'wsemi/src/chkFsResult.mjs'
import pmQueue from 'wsemi/src/pmQueue.mjs'
import ltdtDiffByKey from 'wsemi/src/ltdtDiffByKey.mjs'
import fsWatchFolder from 'wsemi/src/fsWatchFolder.mjs'
import wdc from 'w-data-csv/src/WDataCsv.mjs'


/**
 * 檔案CSV來源數據供給器
 *
 * 事件監聽器出錯：change 事件之監聽器逐一呼叫(wsemi evEmit)，某監聽器同步拋錯或其回傳之原生 Promise 被 reject 時，其餘監聽器照呼叫、同次改檔之其後事件照發；每個出錯各以該次作業之 console.log('readInsert catch'、'readSave catch' 或 'remove catch', err) 呈現。
 *
 * 資料列處理：解析CSV後先剔除空列(無欄位，或全部欄位皆為空白字串，如空行、只有逗號之行、只有空白之行；只要有任一欄位非空白即保留)，其餘列不動。記憶體只存可比對之資料：首次載入(及舊側無資料之存檔)時，新資料須先通過與 wsemi ltdtDiffByKey 相同之檢測(各列須為物件且有key欄位，key值須為非空字串或有限數字，同一檔內key不得重複)，不符則不寫入記憶體、不送出insert(壞資料不進記憶體，亦不送到下游)，錯誤以console.log記錄，檔案修正後之下一次變更視同首次載入，以insert送出全部。檔案內容變更時以key對記憶體內該檔之舊資料比對(同上檢測，不符即拋錯)，比對與轉換(converter)皆成功後才更新記憶體並送出change事件；任一步拋錯時記憶體維持舊資料(錯誤以console.log記錄，不送出change事件)，檔案修正後之下一次變更會對舊資料比對，不遺失。
 * @param {string} fd - 要監控的資料夾路徑
 * @param {Object} opt - 設定物件，須為一般物件(給了非一般物件，如陣列、字串、類別實例者，拋 Error('invalid opt: must be a readable object'))，只讀其自有屬性
 * @param {Array} opt.heads - 必要，CSV 檔案之欄位名稱陣列(非空陣列，各項為非空字串；CSV 檔不含標題列，以此命名各欄)；未給或不符者於呼叫當下同步拋 Error('invalid opt.heads: must be a non-empty array of non-empty strings')(訊息不含輸入值)，不建立監看。建立當下取其副本，其後改寫原陣列不影響本供給器
 * @param {String} [opt.key='time'] - 用於比對新舊數據的 key，其值於同一檔內須為非空字串且不得重複；非非空字串者視為未給(取預設)
 * @param {Function} [opt.converter] - 轉換函數，輸入 ltdt 回傳轉換後之 ltdt(可為 async；回傳值含非原生 thenable 皆以 await 取值)
 * @param {Function} [opt.onTrace=null] - 觀察回調函數，原樣轉交給監看資料夾之 wsemi fsWatchFolder 的 opt.onTrace，故事件與其相同：於內部事件發生當下同步呼叫，傳入一個凍結之事件物件 { type, ... }，供測試以事件(而非等待時間)同步與診斷。type 為 'tick' 時為每次週期輪詢(含 watching 為是否已有 watcher、exists 為監看路徑目前是否為資料夾)；'watch' 時為 chokidar 之 watcher 剛建立；'ready' 時為 chokidar 初始掃描完成(此後新增之檔案才會被偵測)；'emit' 時為偵測到一個檔案事件(含 kind 為 add、change、unlink、addDir、unlinkDir，fp 為路徑，src 為 'watcher' 或 'timer')；'error' 時為 watcher 自身出錯；'unwatch' 時為開始關閉 watcher；'closed' 時為 watcher 已關閉；'clear' 時為 clear 被呼叫(僅首次)。回調不帶接收者呼叫，其拋錯與回傳值(含回傳 Promise 之 rejection)皆忽略，不影響偵測，預設 null
 * @returns {EventEmitter} - 具有 select 方法的事件發射器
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

    //chead
    let chead = join(heads, ',')

    //key
    let key = rd('key', 'time', isestr, 'a non-empty string', `'time'`)

    //converter
    let converter = get(opt, 'converter')
    if (!isfun(converter)) {
        converter = (ltdt) => {
            return ltdt
        }
    }

    //getLtdtFmt, converter之回傳值(同步值、Promise、非原生thenable)一律以await取值
    let getLtdtFmt = async(ltdt) => {
        return await converter(ltdt)
    }

    //ev
    let ev = evem()

    //emitChange, 送出change事件. 監聽器由evEmit逐一呼叫, 監聽器出錯(含回傳之Promise被reject)不使其餘監聽器與同次改檔之其後事件不發,
    //  以該次作業(op)之既有管道呈現. 記憶體已於送出前更新, 送出中斷即該筆異動永不再送
    let emitChange = (op, msg) => {
        evEmit(ev, 'change', [msg], {
            funError: (err) => {
                console.log(`${op} catch`, err)
            },
            tag: 'w-data-syncer',
        })
    }

    //memory
    let memory = new Map()

    //isBlankRow, 是否為空列: 無欄位, 或全部欄位皆為空白字串(空字串或只有空白), 如CSV之空行({})、只有逗號之行({ id: '', v: '' })、只有空白之行({ id: '   ' })
    let isBlankRow = (dt) => {
        return every(dt, (v) => {
            return isstr(v) && trim(v) === ''
        })
    }

    //readCsv
    let readCsv = async (fp) => {

        //c, 讀取失敗以固定訊息拋錯(不含路徑, 系統錯誤碼設於code), 由呼叫端之.catch記錄
        let c = chkFsResult(fsReadText(fp), 'failed to read csv file')
        c = chead + '\n' + c
        // console.log('c', c)

        //ltdt
        let ltdt = await wdc.parseCsv(c)
        // console.log('ltdt', ltdt)

        //剔除空列, ltdtDiffByKey遇主鍵值為空或缺少之列會拋錯, 空行等不是資料, 須於解析時先剔除, 不由比對函數放寬
        ltdt = filter(ltdt, (dt) => {
            return !isBlankRow(dt)
        })

        //偵測是否有無head欄位
        if (true) {
            let ks = keys(get(ltdt, 0))
            if (size(ks) !== size(heads)) {
                ltdt = map(ltdt, (dt) => {
                    let _dt = {}
                    each(heads, (k) => {
                        _dt[k] = get(dt, k, '')
                    })
                    return _dt
                })
            }
        }

        return ltdt
    }

    //load, 首次載入(該檔於記憶體尚無資料): 驗證新資料→轉換→更新記憶體→emit insert, readInsert與readSave(舊側無資料, 或該檔尚未載入成功)共用, op為呼叫之作業名
    let load = async (op, fn, ltdtNew) => {

        //驗證, 記憶體只存可比對之資料: 新資料須先通過與ltdtDiffByKey相同之檢測(列須為物件且有key欄位, key值須為非空字串或有限數字, 同一檔內key不得重複), 不符即拋錯, 不更新記憶體也不emit insert(壞資料不進記憶體, 亦不以insert送到下游), 由呼叫端之.catch記錄錯誤.
        //以空陣列為舊側呼叫ltdtDiffByKey, 只取其檢測, 不使用其結果
        ltdtDiffByKey([], ltdtNew, key, { withInfor: false })

        //ltdtFmt
        let ltdtFmt = await getLtdtFmt(ltdtNew)

        //set, 要先set才能emit
        memory.set(fn, {
            ltdt: ltdtNew,
            ltdtFmt,
        })

        //emit
        emitChange(op, { type: 'insert', ltdt: ltdtNew, ltdtFmt })

    }

    //readInsert
    let readInsert = async (fp) => {

        //check
        if (!fsIsFile(fp)) {
            return
        }

        //fn
        let fn = path.basename(fp)
        // console.log('fn', fn)

        //check
        if (memory.has(fn)) {
            throw new Error(`fn[${fn}] existed`)
        }

        //ltdtNew
        let ltdtNew = await readCsv(fp)
        // console.log('ltdtNew', ltdtNew)

        //load
        await load('readInsert', fn, ltdtNew)

        // return ltdtNew
    }

    //readSave
    let readSave = async (fp) => {

        //check
        if (!fsIsFile(fp)) {
            return
        }

        //fn
        let fn = path.basename(fp)
        // console.log('fn', fn)

        //ltdtNew
        let ltdtNew = await readCsv(fp)
        // console.log('ltdtNew', ltdtNew)

        //ltdtOld, 記憶體無此檔(首次載入失敗, 如資料不可比對或轉換拋錯, 未進記憶體)時為undefined
        let ltdtOld = get(memory.get(fn), 'ltdt')
        // console.log('ltdtOld', ltdtOld)

        //check, 舊側無資料(含該檔尚未載入成功)視同首次載入, 先驗證新資料, 通過才更新記憶體並以insert送出全部
        if (size(ltdtOld) === 0) {
            await load('readSave', fn, ltdtNew)
            return
        }

        //ltdtDiffByKey, 須先比對, 比對成功後才更新記憶體, 否則比對拋錯(如新資料含重複主鍵)時記憶體已是新資料, 該次變更永遠不會送出; 比對拋錯時記憶體維持舊資料(舊資料必可比對: 進記憶體者皆已通過比對或load之驗證), 待檔案修正後之下一次變更再與舊資料比對
        let r = ltdtDiffByKey(ltdtOld, ltdtNew, key)
        // console.log('ltdtOld', ltdtOld)
        // console.log('ltdtNew', ltdtNew)
        // console.log('r', r)

        //ltdtFmt
        let ltdtFmt = await getLtdtFmt(ltdtNew)
        // console.log('ltdtFmt', ltdtFmt)

        //轉換, 須於更新記憶體前全部完成, 轉換拋錯時記憶體同樣維持舊資料
        let ltdtAddFmt = null
        let ltdtDiffFmt = null
        let ltdtDelFmt = null
        if (size(r.add) > 0) {
            ltdtAddFmt = await getLtdtFmt(r.add)
        }
        if (size(r.diff) > 0) {
            ltdtDiffFmt = await getLtdtFmt(r.diff)
        }
        if (size(r.del) > 0) {
            ltdtDelFmt = await getLtdtFmt(r.del)
        }

        //set, 比對與轉換皆成功後才更新記憶體, 且要先set才能emit
        memory.set(fn, {
            ltdt: ltdtNew,
            ltdtFmt,
        })

        //emit, 此處要針對不同種類數據emit, 不能用else-if
        if (size(r.add) > 0) {
            emitChange('readSave', { type: 'insert', ltdt: r.add, ltdtFmt: ltdtAddFmt })
        }
        if (size(r.diff) > 0) {
            emitChange('readSave', { type: 'save', ltdt: r.diff, ltdtFmt: ltdtDiffFmt })
        }
        if (size(r.del) > 0) {
            emitChange('readSave', { type: 'del', ltdt: r.del, ltdtFmt: ltdtDelFmt })
        }

        // return ltdtNew
    }

    //remove
    let remove = async (fp) => {

        //fn
        let fn = path.basename(fp)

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
        emitChange('remove', { type: 'del', ltdt: ltdtOld, ltdtFmt })

        // return ltdtOld
    }

    //pmq
    let pmq = pmQueue(1) //同時處理1個

    //watcher
    let watcher = fsWatchFolder(fd, { onTrace: get(opt, 'onTrace') })
    watcher.on('change', async(msg) => {
        // console.log(msg.type, msg.fp)
        if (msg.type === 'add') {
            // console.log('push q readInsert')
            pmq(readInsert, msg.fp)
                // .then(function(res) {
                //     console.log('readInsert then', res)
                // })
                .catch(function(err) {
                    console.log('readInsert catch', err)
                })
        }
        else if (msg.type === 'change') {
            // console.log('push q readSave')
            pmq(readSave, msg.fp)
                // .then(function(res) {
                //     console.log('readSave then', res)
                // })
                .catch(function(err) {
                    console.log('readSave catch', err)
                })
        }
        else if (msg.type === 'unlink') {
            // console.log('push q remove')
            pmq(remove, msg.fp)
                // .then(function(res) {
                //     console.log('remove then', res)
                // })
                .catch(function(err) {
                    console.log('remove catch', err)
                })
        }
    })

    //select
    let select = async () => {
        let allData = []
        for (let [, r] of memory.entries()) {
            allData.push(...r.ltdtFmt)
        }
        // console.log('select', allData)
        return allData
    }

    //clear
    let clear = () => {
        watcher.clear()
    }

    //save
    ev.select = select
    ev.clear = clear

    return ev
}


export default WDataSourceFromCsv
