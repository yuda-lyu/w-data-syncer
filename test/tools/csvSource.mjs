//csvSource.mjs: WDataSourceFromCsv測試之共用輔助(暫存夾、時鐘、來源之建立與關閉、事件記錄)
//  createCsvKit(name): 暫存夾為test/_tmp/<name>/; setup(ms)於每案之前呼叫, 時鐘撥快ms毫秒, 回傳{ fdRoot, clock }; teardown於每案之後呼叫, 還原console.log與時鐘、放行扣住之轉換、關閉來源並等其監看關閉、刪除暫存夾
import fs from 'fs'
import path from 'path'
import { syncBuiltinESMExports } from 'module'
import WDataSourceFromCsv from '../../src/WDataSourceFromCsv.mjs'
import { createRecorder, createDeferred, guard } from './syncerTraceKit.mjs'
import { createFolder, removeFolder } from './syncFixture.mjs'
import { createClock } from './shiftClock.mjs'


function createCsvKit(name) {
    let fdRoot = ''
    let clock = null
    let closes = []
    let opens = []
    let realLog = console.log
    let listing = { num: 0, inRun: 0, restores: [] }

    let setup = (ms = 0) => {
        clock = createClock(ms)
        fdRoot = createFolder(name)
        watchListing()
        return { fdRoot, clock }
    }

    //watchListing, 記錄來源對磁碟之存取, 供calm判定: 列舉資料夾所用各函數(fs.promises)之呼叫次數與進行中之個數, 取各檔狀態(fs.statSync)之次數. 監看者另行匯入同名函數, 不計入
    let watchListing = () => {
        listing = { num: 0, inRun: 0, restores: [] }
        let realStat = fs.statSync
        fs.statSync = (p, ...args) => {
            if (/\.csv/.test(String(p))) {
                listing.num++
            }
            return realStat(p, ...args)
        }
        listing.restores.push(() => {
            fs.statSync = realStat
        })
        for (let k of ['readdir', 'stat', 'lstat', 'realpath']) {
            let real = fs.promises[k]
            fs.promises[k] = async (...args) => {
                listing.num++
                listing.inRun++
                try {
                    return await real(...args)
                }
                finally {
                    listing.inRun--
                }
            }
            listing.restores.push(() => {
                fs.promises[k] = real
            })
        }
    }

    //calm, 等來源此刻能做之事皆做完: 沒有進行中之列舉, 且連續5次計時內沒有新的存取(佇列之各作業以1毫秒之計時相隔). 磁碟或CPU忙碌時列舉所需時間不定, 不可以固定之輪詢次數代替
    let calm = async () => {
        for (let n = 0, num = listing.num; n < 5; n++) {
            await new Promise((resolve) => setTimeout(resolve, 2))
            if (listing.inRun > 0 || listing.num !== num) {
                n = -1
                num = listing.num
            }
        }
    }

    let teardown = async () => {
        console.log = realLog
        for (let open of opens) {
            open()
        }
        opens = []
        for (let close of closes) {
            await close()
        }
        closes = []
        for (let restore of listing.restores) {
            restore()
        }

        //測試中曾同步內建模組之匯出者, 監看者所匯入之同名函數仍為上述包裝, 須再同步一次
        syncBuiltinESMExports()
        clock.restore()
        removeFolder(fdRoot)
    }

    //mk, 建立來源. files為先放入之檔; onError為false時不掛error監聽器, 其console輸出記為console事件; sub為監看之子資料夾, 未給即監看暫存夾
    //  rec依發生順序記錄{ type:'change', msg }、{ type:'error', err, info }、{ type:'console', args }與監看之trace事件(type前綴watch-)
    let mk = (files, opt = {}, { onError = true, sub = '' } = {}) => {
        let write = (name, text) => {
            fs.mkdirSync(path.dirname(`${fdRoot}/${name}`), { recursive: true })
            fs.writeFileSync(`${fdRoot}/${name}`, text)
        }
        for (let [name, text] of Object.entries(files)) {
            write(name, text)
        }
        let rec = createRecorder()
        let recReady = createRecorder()
        let recTick = createRecorder()
        console.log = (...args) => {
            if (/ catch$/.test(String(args[0]))) {
                rec.onTrace({ type: 'console', args })
                return
            }
            realLog(...args)
        }
        let om = WDataSourceFromCsv(path.join(fdRoot, sub), {
            heads: ['id', 'v'],
            key: 'id',
            ...opt,
            onTrace: (e) => {
                rec.onTrace({ ...e, type: `watch-${e.type}` })
                if (e.type === 'ready') {
                    recReady.onTrace(e)
                }
                if (e.type === 'tick') {
                    recTick.onTrace(e)
                }
            },
        })
        om.on('change', (msg) => {
            rec.onTrace({ type: 'change', msg })
        })
        if (onError) {
            om.on('error', (err, info) => {
                rec.onTrace({ type: 'error', err, info })
            })
        }
        closes.push(async () => {
            om.clear()

            //每個已建立之watcher皆須關閉, 測試中已關閉者與從未建立者不等
            let num = (type) => rec.events.filter((e) => e.type === type).length
            while (num('watch-closed') < num('watch-watch')) {
                await rec.next((e) => e.type === 'watch-closed', 'closed')
            }
        })

        //ready, 等監看就緒, 不論已發生或尚未發生; 就緒通常早於首次載入, 不可與載入共用同一游標
        let ready = async () => recReady.events[0] || await recReady.next(() => true, 'ready')

        //tick, 等其後之num次週期輪詢(來源之處理先於此通知), 再等來源因而能做之事皆做完
        let tick = async (num = 1) => {
            recTick.skip()
            for (let i = 0; i < num; i++) {
                await recTick.next(() => true, 'tick')
            }
            await calm()
        }

        let change = (type) => rec.next((e) => e.type === 'change' && e.msg.type === type, `change ${type}`)
        let error = () => rec.next((e) => e.type === 'error', 'error')

        //loaded, 等首列主鍵為id之insert, 不論已發生或尚未發生(各檔載入之先後不保證)
        let loaded = async (id) => {
            let pred = (e) => e.type === 'change' && e.msg.type === 'insert' && e.msg.ltdt[0]?.id === id
            return rec.events.find(pred) || await rec.next(pred, `insert ${id}`)
        }
        let changes = () => rec.events.filter((e) => e.type === 'change').map((e) => [e.msg.type, e.msg.ltdt])
        let consoles = () => rec.events.filter((e) => e.type === 'console')
        let errors = () => rec.events.filter((e) => e.type === 'error')

        //settled, 等監看回報fn之異動後, 再新增一個屏障檔並等其載入: 佇列依序處理, 屏障檔之insert送出時fn必已處理完
        let nBar = 0
        let settled = async (kind, name) => {
            await rec.next((e) => e.type === 'watch-emit' && e.kind === kind && path.basename(e.fp) === path.basename(name), `${kind} ${name}`)
            nBar++
            let id = `bar${nBar}`
            write(path.join(sub, `zz-${id}.csv`), `${id},0\n`)
            await rec.next((e) => e.type === 'change' && e.msg.type === 'insert' && e.msg.ltdt[0]?.id === id, `barrier ${id}`)
        }
        return { om, rec, write, ready, tick, change, error, loaded, changes, consoles, errors, settled }
    }

    //createHold, 可扣住轉換之converter, 使檔案停在載入或重讀之中途: arm(id)扣住首列主鍵為id之下一次轉換, started(id)等其開始, open(id)放行
    let createHold = () => {
        let rec = createRecorder()
        let gates = new Map()
        let arm = (id) => {
            let g = createDeferred()
            gates.set(id, g)
            opens.push(g.open)
        }
        return {
            arm,
            converter: async (ltdt) => {
                let id = ltdt[0]?.id
                let g = gates.get(id)
                if (g) {
                    rec.onTrace({ type: 'start', id })
                    await g.pm
                }
                return ltdt
            },
            started: async (id) => rec.events.find((e) => e.id === id) || await rec.next((e) => e.id === id, `start ${id}`),
            startedAny: async () => rec.events[0] || await rec.next(() => true, 'start'),
            open: (id) => {
                let g = gates.get(id)
                gates.delete(id)
                g.open()
            },
        }
    }

    //stateOf, 取Promise此刻之狀態, 已具備落定條件者於兩次setImmediate內必已落定
    let stateOf = async (pm) => {
        let r = 'pending'
        pm.then(() => {
            r = 'resolved'
        }, () => {
            r = 'rejected'
        })
        await new Promise((resolve) => setImmediate(resolve))
        await new Promise((resolve) => setImmediate(resolve))
        return r
    }

    //sel, 呼叫select()並以主鍵排序(各檔載入之先後不保證), 每列為id=v; 有懸置上限
    let sel = async (s) => {
        let rows = await guard(s.om.select(), 'select()')
        return rows.map((dt) => `${dt.id}=${dt.v}`).sort()
    }

    //moveAndBack, 將監看之資料夾src移走再復原, 其內之檔會再次收到新增而沒有移除; onMoved於移走期間呼叫, 可改其內之檔
    let moveAndBack = async (s, onMoved = () => {}) => {
        fs.renameSync(`${fdRoot}/src`, `${fdRoot}/moved`)
        await s.rec.next((e) => e.type === 'watch-closed', 'closed')
        onMoved()
        fs.renameSync(`${fdRoot}/moved`, `${fdRoot}/src`)
    }

    return { setup, teardown, mk, createHold, stateOf, sel, moveAndBack }
}


export { createCsvKit }
