//syncFixture.mjs: 同步函數與WDataSyncer測試之共用夾具(暫存夾、log器、記憶體目標端、逐輪執行)
//  createFolder/removeFolder: test/_tmp/<案名>/ 之建立與刪除, 刪除前先拆除其內之連結, 不動連結之目標
//  createTar: 以Map為內容之記憶體目標端, 可逐次注入寫入與讀取之故障
//  runRounds: 以WDataSyncer執行指定輪數後clear, 收集各事件、trace與log, 以onTrace之done同步, 不以時間等待
import fs from 'fs'
import path from 'path'
import cloneDeep from 'lodash-es/cloneDeep.js'
import WDataSyncer from '../../src/WDataSyncer.mjs'
import { guard } from './syncerTraceKit.mjs'


//unlinkAll, 拆除資料夾內(含下層)之連結, 遇連結不往下走
let unlinkAll = (fd) => {
    for (let d of fs.readdirSync(fd, { withFileTypes: true })) {
        let p = path.join(fd, d.name)
        if (d.isSymbolicLink()) {
            fs.rmdirSync(p)
        }
        else if (d.isDirectory()) {
            unlinkAll(p)
        }
    }
}


let removeFolder = (fd) => {
    if (!fs.existsSync(fd)) {
        return
    }
    unlinkAll(fd)
    fs.rmSync(fd, { recursive: true, force: true })
}


//createFolder, 建立空的暫存夾, 回傳絕對路徑
let createFolder = (name) => {
    let fd = path.resolve('./test/_tmp', name)
    removeFolder(fd)
    fs.mkdirSync(fd, { recursive: true })
    return fd
}


//writeFiles, 建立資料夾並寫入各檔, files為檔名對內容之物件或[檔名,內容]之陣列
let writeFiles = (fd, files) => {
    fs.mkdirSync(fd, { recursive: true })
    for (let [name, text] of Array.isArray(files) ? files : Object.entries(files)) {
        fs.writeFileSync(path.join(fd, name), text)
    }
}


//readTree, 讀取資料夾之全部內容(含下層)為[相對路徑, 內容]之陣列, 資料夾之內容為null; 資料夾不存在回null
let readTree = (fd) => {
    if (!fs.existsSync(fd)) {
        return null
    }
    let rs = []
    let walk = (sub) => {
        for (let d of fs.readdirSync(path.join(fd, sub), { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
            let rel = sub ? `${sub}/${d.name}` : d.name
            if (d.isDirectory()) {
                rs.push([rel, null])
                walk(rel)
            }
            else {
                rs.push([rel, fs.readFileSync(path.join(fd, rel), 'utf8')])
            }
        }
    }
    walk('')
    return rs
}


//listFiles, 列出第1層檔案為funGetVfpsSrc之回傳格式
let listFiles = (fd) => {
    return fs.readdirSync(fd).sort().map((name) => ({ name, path: `${fd}/${name}` }))
}


//createLog, 收集紀錄之log器
let createLog = () => {
    let infos = []
    let errors = []
    return {
        infos,
        errors,
        srLog: {
            info: (msg) => {
                infos.push(msg)
            },
            error: (msg) => {
                errors.push(msg)
            },
        },
    }
}


//createTar, 記憶體目標端. faults各鍵(select、insert、save、del)為依呼叫次序取用之函數陣列, 該次無函數(或為null)者照常執行:
//  select之函數以()呼叫並以其回傳值代替; 其餘以(rows, apply)呼叫, apply(rows)才實際寫入, 其回傳值即該次之回傳值
let createTar = (rows, key = 'id') => {
    let kp = new Map(cloneDeep(rows).map((dt) => [dt[key], dt]))
    let calls = { select: 0, insert: [], save: [], del: [] }
    let faults = { select: [], insert: [], save: [], del: [] }
    let put = (rs) => {
        for (let dt of cloneDeep(rs)) {
            kp.set(dt[key], { ...kp.get(dt[key]), ...dt })
        }
    }
    let applies = {
        insert: put,
        save: put,
        del: (rs) => {
            for (let dt of rs) {
                kp.delete(dt[key])
            }
        },
    }
    let write = (name) => async (rs) => {
        calls[name].push(rs.map((dt) => dt[key]))
        let fault = faults[name].shift()
        if (fault) {
            return fault(rs, applies[name])
        }
        applies[name](rs)
        return rs.map(() => ({ n: 1, ok: 1 }))
    }
    return {
        kp,
        calls,
        faults,
        rows: () => cloneDeep([...kp.values()]),
        keys: () => [...kp.keys()].sort(),
        tar: {
            select: async () => {
                calls.select++
                let fault = faults.select.shift()
                if (fault) {
                    return fault()
                }
                return cloneDeep([...kp.values()])
            },
            insert: write('insert'),
            save: write('save'),
            del: write('del'),
        },
    }
}


//runRounds, 執行rounds輪後於最後一輪之done當下clear, 回傳收集結果:
//  seq為各事件依發生順序之{ name, args }, traces為全部trace事件, dones為各輪之done, log為srLog之紀錄; onBegin(round)於每輪開始前呼叫
//  warn事件於一輪耗時超過觸發間隔時發出, 次數依執行快慢而定, 故不列入seq而另列於warns
let runRounds = async (mode, opt, { rounds = 1, onBegin = () => {} } = {}) => {
    let log = createLog()
    let seq = []
    let warns = []
    let traces = []
    let dones = []
    let ev = null
    let pm = new Promise((resolve) => {
        ev = WDataSyncer(mode, {
            timeInterval: 5,
            srLog: log.srLog,
            ...opt,
            onTrace: (e) => {
                traces.push(e)
                if (e.type === 'begin') {
                    onBegin(e.round)
                }
                if (e.type === 'done') {
                    dones.push(e)
                    if (dones.length === rounds) {
                        ev.clear()
                        resolve()
                    }
                }
            },
        })
        for (let name of ['error', 'insert', 'save', 'del', 'add', 'modify', 'remove', 'change', 'change-all']) {
            ev.on(name, (...args) => {
                seq.push({ name, args })
            })
        }
        ev.on('warn', (msg) => {
            warns.push(msg)
        })
    })
    try {
        await guard(pm, `${mode} ${rounds} rounds`, () => JSON.stringify(traces.slice(-5)))
    }
    finally {
        ev.clear()
    }
    return { log, seq, warns, traces, dones, errors: seq.filter((v) => v.name === 'error').map((v) => v.args[0]) }
}


export { createFolder, removeFolder, writeFiles, readTree, listFiles, createLog, createTar, runRounds }
