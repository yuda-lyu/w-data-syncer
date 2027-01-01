//chdirCase.mjs: 由sync-path-at-call以子行程執行, 在甲夾呼叫後切到乙夾, 結果以一行JSON印出. 工作目錄為整個行程共用, 於測試行程內切換會影響其他案
//  引數: <案名> <甲夾> <乙夾, 空字串者不切換> <rel | abs>; 甲、乙兩夾由測試檔先備好
import fs from 'fs'
import path from 'path'
import WDataSourceFromCsv from '../../src/WDataSourceFromCsv.mjs'
import WDataSyncer from '../../src/WDataSyncer.mjs'
import syncBy1To1 from '../../src/syncBy1To1.mjs'
import syncByNTo1 from '../../src/syncByNTo1.mjs'
import syncByBuffer from '../../src/syncByBuffer.mjs'
import { guard } from './syncerTraceKit.mjs'


let [name, A, B, form] = process.argv.slice(2)

//at, 甲夾內之路徑, 依form給相對或絕對寫法; move, 切到乙夾
let at = (p) => form === 'abs' ? path.join(A, p) : `./${p}`
let move = () => {
    if (B) {
        process.chdir(B)
    }
}

//given, 交給使用端函數之路徑: 原字串、被呼叫當下所指之位置、當下是否已切換工作目錄
let given = []
let give = (kind, ...ps) => {
    for (let p of ps) {
        given.push({ kind, p, at: path.resolve(p), moved: process.cwd() !== A })
    }
}

//logs, 紀錄內之路徑; errs, 錯誤紀錄
let logs = []
let errs = []
let srLog = {
    info: (m) => {
        if (m.fpTar) {
            logs.push([m.fpSrc, m.fpTar])
        }
    },
    error: (m) => {
        errs.push(m)
    },
}

//list, 來源清單, 各檔之路徑依form; listAbs, 各檔一律為絕對路徑, 供切換後才被呼叫者
let names = () => fs.readdirSync(path.join(A, 'src')).sort()
let list = () => names().map((n) => ({ name: n, path: at(`src/${n}`) }))
let listAbs = async () => names().map((n) => ({ name: n, path: path.join(A, 'src', n) }))

//opt1, optN, optB, 各模式之選項; 使用端函數依所給之路徑讀寫
let opt1 = () => ({
    srLog,
    fdSrcStorage: at('src'),
    fdSelfStorage: at('self'),
    fdFromStorageTempHash: at('hash'),
    funProc: async ({ fpSrc, fpTar }, type) => {
        give(type, fpSrc, fpTar)
        fs.copyFileSync(fpSrc, fpTar)
    },
    funRemove: async ({ fpTar }) => {
        give('remove', fpTar)
        fs.unlinkSync(fpTar)
    },
})
let picks = []
let optN = () => ({
    srLog,
    fdFromStorageTempHash: at('hash'),
    funProc: async (r) => {
        picks.push([r.add, r.diff, r.del].map((vs) => vs.map((v) => v.id).join()))
    },
})
let files = { 'a.txt': 'A1' }
let optB = () => ({
    srLog,
    numKeep: 1,
    useStorageHash: true,
    fdFromStorageTempHists: at('hists'),
    fdFromStorageTempHistStates: at('states'),
    fdFromStorageTemp: at('temp'),
    fdFromStorage: at('store'),
    fdFromStorageHash: at('shash'),
    funProcGetFilesBefore: async (fdDw) => {
        give('before', fdDw)
    },
    funProcGetFilesAfter: async (fdDw, vfps) => {
        give('after', fdDw)
        return vfps
    },
})
let download = async (fdDw) => {
    give('get', fdDw)
    for (let [n, text] of Object.entries(files)) {
        fs.writeFileSync(path.join(fdDw, n), text)
    }
    return []
}

//change, 第一輪之後來源之異動: 修改a, 移除b, c只改大小寫(不分大小寫之檔案系統上, 舊檔名之目標檔即新檔名者)
let change = () => {
    fs.writeFileSync(path.join(A, 'src/a.txt'), 'A2')
    fs.unlinkSync(path.join(A, 'src/b.txt'))
    fs.renameSync(path.join(A, 'src/c.txt'), path.join(A, 'src/C.txt'))
}

//reset, 清掉第一輪(切換之前)之紀錄, 只留切換後那一輪者
let reset = () => {
    given.length = 0
    logs.length = 0
    picks.length = 0
}

//rounds, 建立同步器後切換工作目錄, 執行至第n輪結束即清除, 回傳各輪之錯誤訊息; 各輪之間呼叫between
let rounds = (mode, opt, { n = 1, between = () => {}, stay = false } = {}) => {
    let i = 0
    let msgs = []
    return guard(new Promise((resolve) => {
        let ev = WDataSyncer(mode, {
            timeInterval: 20,
            ...opt,
            onTrace: (e) => {
                if (e.type !== 'done') {
                    return
                }
                i++
                if (i === n) {
                    ev.clear()
                    resolve(msgs)
                    return
                }
                between()
            },
        })
        ev.on('error', (err) => {
            msgs.push(err.message)
        })
        if (!stay) {
            move()
        }
    }), mode)
}

let cases = {

    //建立後切換才select, 其後甲夾之檔異動者仍讀甲夾
    'csv': async () => {
        let om = WDataSourceFromCsv(at('csv'), { heads: ['id', 'v'], key: 'id' })
        move()
        let first = await om.select()
        let pm = new Promise((resolve) => {
            om.on('change', (msg) => {
                if (msg.type === 'save') {
                    resolve()
                }
            })
        })
        fs.writeFileSync(path.join(A, 'csv/a.csv'), '1,A2\n')
        await guard(pm, 'change')
        let second = await om.select()
        om.clear()
        return [first, second].map((rows) => rows.map((v) => `${v.id}:${v.v}`).sort().join())
    },

    '1to1': async () => {
        let opt = { ...opt1(), funGetVfpsSrc: async () => list() }
        await syncBy1To1(opt)
        change()
        reset()
        let pm = syncBy1To1(opt)
        move()
        return (await pm).bErr
    },

    'nto1': async () => {
        let opt = { ...optN(), funGetVfpsSrc: async () => list() }
        await syncByNTo1(opt)
        change()
        reset()
        let pm = syncByNTo1(opt)
        move()
        return (await pm).bErr
    },

    'buffer': async () => {
        let opt = {
            ...optB(),
            funSyncStorage: async (fdTemp, fdStore) => {
                give('sync', fdTemp, fdStore)
                fs.cpSync(fdTemp, fdStore, { recursive: true })
                return true
            },
        }
        await syncByBuffer(download, opt)
        reset()
        files = { 'a.txt': 'A2' }
        let pm = syncByBuffer(download, opt)
        move()
        return (await pm).b
    },

    'syncer-1to1': () => rounds('by-1to1', { ...opt1(), funGetVfpsSrc: listAbs }, { n: 2, between: change }),

    'syncer-nto1': () => rounds('by-nto1', { ...optN(), funGetVfpsSrc: listAbs }, { n: 2, between: change }),

    'syncer-buffer': () => rounds('by-buffer', { ...optB(), funGetFiles: download }, {
        n: 2,
        between: () => {
            files = { 'a.txt': 'A2' }
        },
    }),

    //甲夾之self為連結, 乙夾者為一般資料夾
    'syncer-link': () => rounds('by-1to1', { ...opt1(), funGetVfpsSrc: listAbs }),

    //甲夾之temp為連結而指向store, 乙夾者為兩個資料夾
    'syncer-link-buffer': () => rounds('by-buffer', { ...optB(), funGetFiles: download }),

    //兩個同步器之狀態資料夾字面相同而位置不同
    'syncer-two': async () => {
        let opt = { ...optN(), funGetVfpsSrc: listAbs }
        return Promise.all([
            rounds('by-nto1', opt),
            rounds('by-nto1', opt, { stay: true }),
        ])
    },

    //同上, by-buffer之各資料夾皆為狀態資料夾
    'syncer-two-buffer': async () => {
        let opt = { ...optB(), funGetFiles: download }
        return Promise.all([
            rounds('by-buffer', opt),
            rounds('by-buffer', opt, { stay: true }),
        ])
    },

}

process.chdir(A)
let r = await cases[name]()
console.log(JSON.stringify({ r, given, logs, errs, picks }))
process.exit(0)
