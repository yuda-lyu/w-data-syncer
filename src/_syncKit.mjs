import get from 'lodash-es/get.js'
import isfun from 'wsemi/src/isfun.mjs'
import fsCreateFolder from 'wsemi/src/fsCreateFolder.mjs'
import fsReadJson from 'wsemi/src/fsReadJson.mjs'
import fsWriteTextAtomic from 'wsemi/src/fsWriteTextAtomic.mjs'
import chkFsResult from 'wsemi/src/chkFsResult.mjs'


//本檔為套件內部共用(不對外匯出, 不屬公開函數): 各同步函數之日誌包裝、使用端回呼之安全呼叫、資料夾建立與JSON檔讀寫之單一實作


/**
 * 取得log器之info與error函數
 * srLog未給或其info、error非函數者該項為空函數; 呼叫時才經srLog取用(保留接收者, 不於本函數取出後脫離srLog呼叫)
 * @private
 * @param {Object} opt - 設定物件，讀取其srLog(需提供info、error函數)
 * @returns {Object} 回傳{ srLogInfo, srLogError }
 */
function getSrLog(opt) {
    let srLog = get(opt, 'srLog', null)
    let pick = (name) => {
        if (isfun(get(srLog, name, null))) {
            return (...args) => {
                return srLog[name](...args)
            }
        }
        return () => {}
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


/**
 * 取自起始時刻至今經過之整秒數(捨去小數)
 * @private
 * @param {Number} ts - 起始時刻(Date.now()之毫秒值)
 * @returns {Number} 回傳整秒數
 */
function secSince(ts) {
    return Math.floor((Date.now() - ts) / 1000)
}


export { getSrLog, callUserFun, ensureFolder, readJsonFile, writeJsonFile, secSince }
