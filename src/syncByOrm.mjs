import filter from 'lodash-es/filter.js'
import get from 'lodash-es/get.js'
import keys from 'lodash-es/keys.js'
import map from 'lodash-es/map.js'
import size from 'lodash-es/size.js'
import sortBy from 'lodash-es/sortBy.js'
import isestr from 'wsemi/src/isestr.mjs'
import isarr from 'wsemi/src/isarr.mjs'
import isarr1 from 'wsemi/src/isarr1.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import ltdtDiffByKey from 'wsemi/src/ltdtDiffByKey.mjs'
import cloneData from 'wsemi/src/cloneData.mjs'
import setOwnKey from 'wsemi/src/setOwnKey.mjs'
import { getSrLog, getErrFields, markLogged, copyData, chkItems } from './_syncKit.mjs'


//hasOwn, 是否有自有欄位, 非物件(null、undefined等)一律為無
let hasOwn = (dt, k) => {
    return Object.prototype.hasOwnProperty.call(Object(dt), k)
}


//pickOwn, 取列內指定欄位為新物件, 欄名依字面取值(不以路徑語法解讀)
let pickOwn = (dt, ks) => {
    let o = {}
    for (let k of ks) {
        if (hasOwn(dt, k)) {
            setOwnKey(o, k, dt[k])
        }
    }
    return o
}


//getResErr, 取寫入函數回傳值(單一結果或各列結果之陣列)內第一個有值之err, 供錯誤紀錄; 無或讀取拋錯時為undefined
let getResErr = (res) => {
    try {
        for (let v of isarr(res) ? res : [res]) {
            let e = get(v, 'err')
            if (e) {
                return e
            }
        }
    }
    catch (err) {}
    return undefined
}


/**
 * 資料單向同步一次
 *
 * 寫入後之確認：有執行任何寫入(insert、save、del)者，寫完再呼叫一次 tar.select，以重讀之實況判定各列是否已落地，不解讀寫入函數之回傳值(各目標之回傳形狀與語意不同，自寫之目標可能不回傳)。insert 之列須已在目標；del 之列須已不在目標；save 之列須在目標，且該列與寫入前不同，或來源列之每個欄位值都已在目標列(目標多出之欄位不算失敗)。回傳之 insert、save、del 只列已落地者；某步驟未拒絕而有列未落地者記錄一則錯誤事件，其後步驟照做；某步驟拒絕者記錄錯誤事件且不執行其後步驟，該步驟已落地之列仍列入。重讀失敗者(拒絕或回傳非陣列)記錄錯誤事件(event 為 syncByOrm-confirm)，未拒絕之步驟視為已落地(寧可下一輪重做，不遺失)。
 *
 * 未完成之刪除：已決定刪除而尚未刪掉之列會使目標筆數多於來源，故由呼叫端跨輪持有其主鍵(內部參數 ksDelWait)，筆數檢查時自目標筆數扣除，使下一輪能補刪；未給者該次呼叫自建空集合。該集合只在記憶體內，行程於新增之後、刪除之前結束者，重啟後目標筆數仍可能多於來源而每輪略過，須人工刪除多出之列，或等來源筆數追上。
 * @param {Object} src - 資料來源，需提供 select 函數 (async)，讀取失敗時須拋錯(不得回傳空陣列或不完整之資料)
 * @param {Object} tar - 資料目標，需提供 select、insert、save、del 函數 (async)，其中 select 須回傳陣列(目標尚無資料時為空陣列)且讀得到剛寫入之資料，回傳非陣列(undefined、null、物件、字串、數字等)不視同空陣列，記錄錯誤事件(event 為 syncByOrm-selectTar)並拋錯中止本輪，目標端不寫入
 * @param {Object} opt - 設定物件
 * @param {String} [opt.key='time'] - 用於排序與比對的 key，須為非空字串，非預期之輸入視為未給(取預設)，只讀 opt 自有屬性(不讀 Object.prototype 上之同名鍵)
 * @param {Object} [opt.srLog=null] - log 器，需提供 info、error 函數(以方法呼叫，保留接收者 this；未給或不是函數者該項不輸出；其拋錯與回傳之 Promise 被 reject 皆忽略)
 * @returns {Promise} 回傳分類結果物件 { b, bErr, insert, save, del, same }，b 代表是否有已落地之異動，bErr 代表寫入或確認是否出錯，出錯時另有內部欄位 errs(原錯誤之陣列)；來源非陣列或為空陣列(無資料)，或筆數少於目標(扣除尚未刪掉之列)時跳過並回傳 null(來源為至少 1 筆之陣列，其元素為 {}、null、空字串等不可比對者不屬無資料，進入逐列檢測而拋錯，不靜默略過；來源為空一律跳過，故不讀 opt.allowEmptySource)；tar.select 回傳非陣列時拋錯(Error 訊息為固定文字，不帶回傳值)，與來源無資料之略過分開；來源或目標有不是物件之列(含陣列之洞)時，於比較筆數之前拋錯，訊息之序號為該列於 select 所回傳清單內之位置；其餘不符 wsemi ltdtDiffByKey(1.9.60 起)之檢測者(缺 key 欄位、key 值為 undefined/null/空字串、同側 key 重複、key 值型別混用)於比對處拋錯。拋錯時 insert、save、del 皆尚未呼叫(目標端不寫入)，修正資料後之下一輪重新與目標比對；開始寫入後之失敗一律不拋錯，以 bErr 與 errs 回報
 */
async function syncByOrm(src, tar, opt = {}, { ksDelWait = new Set() } = {}) {

    //rd, 讀取opt之執行參數: 只讀opt自有屬性, 給了而無效者取預設
    let rd = getOptReader('w-data-syncer syncByOrm', opt)

    //key
    let key = rd('key', 'time', isestr, 'a non-empty string', `'time'`)

    //srLogInfo, srLogError
    let { srLogInfo, srLogError } = getSrLog(opt)

    //getKey, 取列之主鍵值, 列非物件或無該欄位者為undefined(不拋錯, 由ltdtDiffByKey之逐列檢測拋錯)
    let getKey = (dt) => {
        return hasOwn(dt, key) ? dt[key] : undefined
    }

    //isSame, 兩列是否相同, 與決定是否save者用同一比對函數
    let isSame = (dt1, dt2) => {
        return size(ltdtDiffByKey([dt1], [dt2], key, { withInfor: false }).same) === 1
    }

    //ltdtSrc
    srLogInfo({ event: `syncByOrm-selectSrc`, msg: 'start...' })
    let ltdtSrc = await src.select()
    srLogInfo({ event: `syncByOrm-selectSrc`, msg: 'done' })
    // console.log('ltdtSrc', ltdtSrc)

    //check, 來源須為至少1筆之陣列, 否則視為無資料而略過; 元素是否可比對(空物件、null、空字串等)不在此判定, 由其後之chkItems與ltdtDiffByKey之逐列檢測拋錯(不得因元素為空而靜默略過)
    if (!isarr1(ltdtSrc)) {
        srLogInfo({ event: `syncByOrm-selectSrc`, msg: 'no src, skip and waiting...' })
        return null
    }

    //ltdtTar
    srLogInfo({ event: `syncByOrm-selectTar`, msg: 'start...' })
    let ltdtTar = await tar.select()
    srLogInfo({ event: `syncByOrm-selectTar`, msg: 'done' })
    // console.log('ltdtTar', ltdtTar)

    //check, 目標資料須為陣列(尚無資料時為空陣列), 非陣列不視同空陣列, 否則來源會全數被當成新增, 故記錄錯誤事件並中止本輪, 與上方來源無資料之略過分開
    if (!isarr(ltdtTar)) {
        srLogError({ event: `syncByOrm-selectTar`, msg: `invalid tar.select result: must be an array` })
        throw markLogged(new Error(`invalid tar.select result: must be an array`))
    }

    //check, 各列須為物件(含陣列之洞, 與by-1to1、by-nto1之來源清單同一檢查), 先於依筆數與主鍵所作之計算, 故訊息之序號為該列於所取得清單內之位置
    chkItems(ltdtTar, 'ltdtOld')
    chkItems(ltdtSrc, 'ltdtNew')

    //numWait, 目標內已決定刪除而尚未刪掉之列數(來源重新含有者不計), 這些列於決定刪除之當輪已通過下方筆數檢查
    let ksSrc = new Set(map(ltdtSrc, getKey))
    let numWait = size(filter(ltdtTar, (dt) => {
        let k = getKey(dt)
        return ksDelWait.has(k) && !ksSrc.has(k)
    }))

    //check, 來源筆數少於目標(以刪除已完成之筆數計)視為來源尚未備齊而略過
    if (size(ltdtSrc) < size(ltdtTar) - numWait) {
        srLogInfo({ event: `syncByOrm-check`, msg: `numSrc[${size(ltdtSrc)}] < numTar[${size(ltdtTar)}], skip and waiting...` })
        return null
    }
    srLogInfo({ event: `syncByOrm-check`, numSrc: size(ltdtSrc), numTar: size(ltdtTar), msg: 'done' })

    //sortBy
    srLogInfo({ event: `syncByOrm-sortBy`, msg: 'start...' })
    ltdtSrc = sortBy(ltdtSrc, key)
    ltdtTar = sortBy(ltdtTar, key)
    srLogInfo({ event: `syncByOrm-sortBy`, msg: 'done' })

    //排序與建立map比對
    srLogInfo({ event: `syncByOrm-ltdtDiffByKey`, msg: 'start...' })
    let r = ltdtDiffByKey(ltdtTar, ltdtSrc, key, { withInfor: false })
    srLogInfo({ event: `syncByOrm-ltdtDiffByKey`, msg: 'done' })
    // console.log('r', r)

    //kpOld, 將被修改之列於寫入前之內容, 須複製: 目標可能回傳其內部物件之參照, 寫入後即為新內容
    let ksDiff = new Set(map(r.diff, getKey))
    let kpOld = new Map()
    for (let dt of ltdtTar) {
        if (ksDiff.has(getKey(dt))) {
            kpOld.set(getKey(dt), cloneData(dt)) //位元組值與型別陣列亦不與目標之物件共用記憶體
        }
    }

    //isSaved, 修改之列是否已落地: 目標會轉換值(如小數位數)者, 與來源不同但寫入確已生效, 故與寫入前不同即算
    let isSaved = (dtNow, k, dtSrc) => {
        if (!isSame(kpOld.get(k), dtNow)) {
            return true
        }
        let ks = filter(keys(dtSrc), (kh) => dtSrc[kh] !== undefined)
        return isSame(pickOwn(dtNow, ks), pickOwn(dtSrc, ks))
    }

    //steps, 依序執行之寫入步驟. 寫入函數所收者為複本, 就地改動其陣列或列者, 不影響是否落地之判定、事件資料與來源
    let genStep = (name, rows, write, isLanded, msgFail) => {
        return { name, rows, write, isLanded, msgFail, items: map(rows, (dt) => ({ k: getKey(dt), dt })), state: 'none', res: undefined, landed: [] }
    }
    let steps = [
        genStep('insert', r.add, (rows) => tar.insert(rows), (kpNow, k) => kpNow.has(k), 'failed to insert: some rows are not in the target'),
        genStep('save', r.diff, (rows) => tar.save(rows), (kpNow, k, dt) => kpNow.has(k) && isSaved(kpNow.get(k), k, dt), 'failed to save: some rows in the target are unchanged'),
        genStep('del', r.del, (rows) => tar.del(rows), (kpNow, k) => !kpNow.has(k), 'failed to delete: some rows are still in the target'),
    ]
    let stepsRun = filter(steps, (v) => size(v.items) > 0)

    //errs, 本輪開始寫入後已記錄之錯誤
    let errs = []

    //依序寫入, 某步驟拒絕即不執行其後步驟
    for (let v of stepsRun) {
        srLogInfo({ event: `syncByOrm-${v.name}`, keys: map(v.items, 'k'), num: size(v.items), msg: 'start...' })
        try {
            v.res = await v.write(copyData(v.rows))
            v.state = 'resolve'
        }
        catch (err) {
            v.state = 'reject'
            srLogError({ event: `syncByOrm-${v.name}`, ...getErrFields(err) })
            errs.push(err)
            break
        }
        srLogInfo({ event: `syncByOrm-${v.name}`, msg: 'done' })
    }

    //重讀目標以確認各列是否已落地, 無寫入者不重讀
    let bConfirm = true
    if (size(stepsRun) > 0) {
        srLogInfo({ event: `syncByOrm-confirm`, msg: 'start...' })
        try {
            let ltdtNow = await tar.select()
            if (!isarr(ltdtNow)) {
                throw new Error(`invalid tar.select result: must be an array`)
            }
            let kpNow = new Map(map(ltdtNow, (dt) => [getKey(dt), dt]))
            for (let v of stepsRun) {
                //未執行之步驟, 重讀時恰已符合者屬他方所為, 不列入
                if (v.state !== 'none') {
                    v.landed = filter(v.items, ({ k, dt }) => v.isLanded(kpNow, k, dt))
                }
            }
            srLogInfo({ event: `syncByOrm-confirm`, msg: 'done' })
        }
        catch (err) {
            bConfirm = false
            srLogError({ event: `syncByOrm-confirm`, ...getErrFields(err) })
            errs.push(err)
            for (let v of stepsRun) {
                v.landed = v.state === 'resolve' ? v.items : []
            }
        }
    }

    //未拒絕而有列未落地者, 各步驟記錄一則錯誤事件
    for (let v of stepsRun) {
        let ksLanded = new Set(map(v.landed, 'k'))
        let ksFail = filter(map(v.items, 'k'), (k) => !ksLanded.has(k))
        if (v.state === 'resolve' && size(ksFail) > 0) {
            let e = getResErr(v.res)
            srLogError({ event: `syncByOrm-${v.name}`, keys: ksFail, num: size(v.items), numFail: size(ksFail), msg: v.msgFail, ...(e === undefined ? {} : { err: getErrFields(e).msg }) })
            errs.push(new Error(v.msgFail))
        }
    }

    //ksDelWait, 重設為本輪應刪除而未落地者(含因前面步驟拒絕而未執行者); 重讀失敗者無從確認, 全部列入. 比對後無異動之輪即為清空: 原待刪除者已不在目標或來源重新含有
    let [insert, save, del] = map(steps, (v) => map(v.landed, 'dt'))
    let ksDeled = new Set(bConfirm ? map(steps[2].landed, 'k') : [])
    ksDelWait.clear()
    for (let { k } of steps[2].items) {
        if (!ksDeled.has(k)) {
            ksDelWait.add(k)
        }
    }

    return {
        b: size(insert) > 0 || size(save) > 0 || size(del) > 0,
        bErr: size(errs) > 0,
        del,
        insert,
        same: r.same,
        save,
        ...(size(errs) > 0 ? { errs } : {}),
    }
}


export default syncByOrm
