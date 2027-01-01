import fs from 'fs'
import path from 'path'
import isobj from 'wsemi/src/isobj.mjs'


//本檔為套件內部共用(不對外匯出, 不屬公開函數): WDataSourceFromCsv核對磁碟所用之檔案狀態與資料夾列舉
//  不用wsemi之fsTreeFolder: 其不走入連結, 且子資料夾取狀態失敗時靜默當成空的, 而此處之範圍須與監看者(fsWatchFolder所用之chokidar)相同, 且任何一層失敗皆須拋錯


//msStable, 檔案最後之時刻距今達此毫秒數, 或觀察到狀態連續此毫秒數不變, 才視為已寫完
let msStable = 2000


//reIgnore, 監看者固定略過之路徑(編輯器之暫存檔), 同chokidar之DOT_RE, 以(未轉絕對路徑之)整個路徑判定
let reIgnore = /\..*\.(sw[px])$|~$|\.subl.*\.tmp/


/**
 * 判定監看者是否固定略過該路徑，路徑之整理方式同監看者(chokidar之normalizePath)：不轉為絕對路徑，保留結尾之斜線
 * @private
 * @param {String} fp - 檔案或資料夾路徑
 * @returns {Boolean} 回傳是否略過
 */
function isIgnored(fp) {
    return reIgnore.test(path.normalize(fp.replaceAll('\\', '/')))
}


/**
 * 判定錯誤是否為路徑不存在(含上層不是資料夾)
 * @private
 * @param {*} err - 錯誤
 * @returns {Boolean} 回傳是否為路徑不存在
 */
function isMissing(err) {
    return err?.code === 'ENOENT' || err?.code === 'ENOTDIR'
}


/**
 * 由fs.Stats(bigint)取檔案狀態
 * @private
 * @param {Object} s - fs.Stats(bigint)
 * @returns {Object} 回傳{ size, mtimeNs, ctimeNs, birthtimeNs }，各值皆為bigint；不含ino，部分網路磁碟每次取得者不同
 */
function pickState({ size, mtimeNs, ctimeNs, birthtimeNs }) {
    return { size, mtimeNs, ctimeNs, birthtimeNs }
}


/**
 * 取檔案之狀態，跟進連結
 * @private
 * @param {String} fp - 檔案路徑
 * @returns {Object|null} 回傳狀態物件，不存在或為資料夾者回傳null；其他取狀態之失敗拋出原錯誤
 */
function getState(fp) {
    let s = null
    try {
        s = fs.statSync(fp, { bigint: true })
    }
    catch (err) {
        if (isMissing(err)) {
            return null
        }
        throw err
    }
    return s.isDirectory() ? null : pickState(s)
}


/**
 * 判定兩個檔案狀態是否相同
 * @private
 * @param {Object|null|undefined} a - 狀態物件
 * @param {Object|null|undefined} b - 狀態物件
 * @returns {Boolean} 兩者皆為狀態物件且大小與三個時刻皆相同者為true
 */
function isSameState(a, b) {
    return isobj(a) && isobj(b) && Object.keys(a).every((k) => a[k] === b[k])
}


/**
 * 判定檔案是否已有一段時間沒有異動
 * @private
 * @param {Object} st - 狀態物件
 * @returns {Boolean} mtime、ctime、建立時刻之最大者距今達msStable者為true，時刻在未來者為false
 */
function isOldState(st) {
    let ns = [st.mtimeNs, st.ctimeNs, st.birthtimeNs].reduce((a, b) => a > b ? a : b)
    return Date.now() - Number(ns / 1000000n) >= msStable
}


/**
 * 走訪資料夾內(含下層)各檔，範圍與監看者相同：不分副檔名，跟進其內之連結，略過編輯器之暫存檔
 * 連結成環者，同監看者於Windows之作法停止：連結之實際位置為監看資料夾、或為其外層已走入之連結(含連結下之各層資料夾)之實際位置者不走入
 * 任何一層列舉或取狀態失敗(無權、連結之目標不存在等)即拋出原錯誤；走訪期間消失之檔或資料夾不算失敗，記於gone
 * @private
 * @param {String} fd - 資料夾路徑，使用端所給之寫法，只供判定是否略過：絕對路徑之上層含點者會被誤判為編輯器之暫存檔
 * @param {String} fdAbs - 資料夾之絕對路徑，存取檔案皆用此
 * @param {Boolean} isNameOnly - 是否只列名稱，是者不取一般檔案之狀態
 * @param {Function} [onFile=(fn, st) => st] - 每取得一個檔案之狀態時同步呼叫，傳入其相對路徑與狀態，回傳所要記下之狀態；只列名稱者不呼叫
 * @returns {Promise} resolve為{ files, fds, gone }，files為相對路徑對狀態之Map(只列名稱者狀態為null)，fds為已列舉之各資料夾之Set，gone為走訪期間消失者之Set，監看資料夾本身為空字串；失敗時reject原錯誤
 */
async function walkFiles(fd, fdAbs, isNameOnly, onFile = (fn, st) => st) {
    let files = new Map()
    let fds = new Set()
    let gone = new Set()

    //miss, 不存在者記為走訪期間消失, 其他錯誤拋出
    let miss = (fn) => (err) => {
        if (!isMissing(err)) {
            throw err
        }
        gone.add(fn)
        return null
    }

    let walk = async (rel, outers, inLink) => {
        let ds = await fs.promises.readdir(path.join(fdAbs, rel), { withFileTypes: true }).catch(miss(rel))
        if (!ds) {
            return
        }
        fds.add(rel)
        await Promise.all(ds.map(async (d) => {
            let fn = path.join(rel, d.name)
            let fp = path.join(fdAbs, fn)
            if (isIgnored(path.join(fd, fn))) {
                return
            }
            let isLink = d.isSymbolicLink()

            //s, 目標不存在之連結屬失敗: 其下之檔無從得知; 只列名稱者, 連結仍須取狀態才知是否為資料夾
            let s = d
            if (!isNameOnly || isLink) {
                s = await fs.promises.stat(fp, { bigint: true })
                    .catch(async (err) => {
                        let l = isLink ? await fs.promises.lstat(fp).catch(miss(fn)) : null
                        if (l && l.isSymbolicLink()) {
                            throw err
                        }
                        return miss(fn)(err)
                    })
            }
            if (!s) {
                return
            }

            if (!s.isDirectory()) {
                files.set(fn, isNameOnly ? null : onFile(fn, pickState(s)))
                return
            }

            //real, 只有連結與其下之資料夾須記實際位置, 其餘不會成環
            let os = outers
            if (isLink || inLink) {
                let real = await fs.promises.realpath(fp).catch(miss(fn))
                if (!real || (isLink && outers.includes(real))) {
                    return
                }
                os = [...outers, real]
            }
            await walk(fn, os, isLink || inLink)
        }))
    }

    let root = await fs.promises.realpath(fdAbs).catch(miss(''))
    await walk('', [root], false)
    return { files, fds, gone }
}


/**
 * 列舉一趟各檔之狀態
 * 走訪需要時間，途中由尚未列舉處移到已列舉處之檔看不到，故只可用於確認已知之檔，不可據以認定全部檔案
 * @private
 * @param {String} fd - 資料夾路徑，使用端所給之寫法，見walkFiles
 * @param {String} fdAbs - 資料夾之絕對路徑
 * @returns {Promise} resolve為{ files, isBroken }，files為相對路徑對狀態之Map，isBroken為途中是否有項目消失(其下之檔可能未列到)；失敗時reject原錯誤
 */
async function listStates(fd, fdAbs) {
    let { files, gone } = await walkFiles(fd, fdAbs, false)
    return { files, isBroken: gone.size > 0 }
}


/**
 * 列舉全部檔案：先列舉並取狀態，再列一次名稱，第二趟才出現者納入，使途中移動之檔不遺漏
 * @private
 * @param {String} fd - 資料夾路徑，使用端所給之寫法，見walkFiles
 * @param {String} fdAbs - 資料夾之絕對路徑
 * @param {Function} [onFile=(fn, st) => st] - 第一趟每取得一個檔案之狀態時同步呼叫，見walkFiles
 * @returns {Promise} resolve為{ files, isBroken, isLost }，files為相對路徑對狀態之Map(第二趟才出現者狀態為null)，isBroken同listStates，isLost為第一趟之檔案或途中消失者是否有未見於第二趟者；失敗時reject原錯誤
 */
async function listFiles(fd, fdAbs, onFile) {
    let a = await walkFiles(fd, fdAbs, false, onFile)
    let b = await walkFiles(fd, fdAbs, true)
    let isLost = [...a.files.keys(), ...a.gone].some((fn) => {
        return !b.files.has(fn) && !b.fds.has(fn)
    })
    let files = new Map([...b.files, ...a.files])
    return { files, isBroken: a.gone.size + b.gone.size > 0, isLost }
}


export {
    msStable,
    isIgnored,
    getState,
    isSameState,
    isOldState,
    listStates,
    listFiles
}
