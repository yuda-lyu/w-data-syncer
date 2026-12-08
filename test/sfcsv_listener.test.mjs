//sfcsv_listener.test.mjs: WDataSourceFromCsv之change事件派發之監聽者隔離, 規則帳本R-EVEMIT-01之測試
//  change事件之監聽器逐一呼叫, 一個監聽器出錯(同步拋錯或回傳之Promise被reject)不使其餘監聽器與同次改檔之其後事件不發
//  出錯以該次作業之既有管道呈現: console.log('<readInsert|readSave|remove> catch', 原始Error)
//  同步方式: 以錯誤呈現(console.log)或監聽器收到事件、watcher之onTrace(closed)為同步點, 不以等待毫秒同步;
//    同一次作業之各事件於同一段同步執行內派發完畢, 故看到該次作業之首筆錯誤呈現後, 讓出事件迴圈即全部派發完成(監聽器未被呼叫者亦於此時顯現)
import assert from 'assert'
import fs from 'fs'
import map from 'lodash-es/map.js'
import fsCreateFolder from 'wsemi/src/fsCreateFolder.mjs'
import fsDeleteFolder from 'wsemi/src/fsDeleteFolder.mjs'
import WDataSourceFromCsv from '../src/WDataSourceFromCsv.mjs'
import { createRecorder, createGate } from './tools/syncerTraceKit.mjs'


describe('sfcsv_listener', function() {

    let fdTmp = './test/_tmp/sfcsv_listener'
    let heads = ['time', 'value']

    //logs, 被測物以console.log(`xxx catch`, err)呈現之錯誤; 其餘console.log照常輸出
    let logs = []
    let gateLog = null
    let realLog = console.log

    before(function() {
        fsDeleteFolder(fdTmp)
        fsCreateFolder(fdTmp)
        console.log = (...args) => {
            if (args[0] === 'readInsert catch' || args[0] === 'readSave catch' || args[0] === 'remove catch') {
                logs.push(args)
                gateLog.hit()
                return
            }
            realLog(...args)
        }
    })

    after(function() {
        console.log = realLog
        fsDeleteFolder(fdTmp)
    })

    beforeEach(function() {
        logs.length = 0
        gateLog = createGate()
    })

    //flush, 讓出事件迴圈
    let flush = async () => {
        await new Promise((resolve) => setImmediate(resolve))
        await new Promise((resolve) => setImmediate(resolve))
    }

    //seen, 等第n筆錯誤呈現(該次作業已派發), 再讓出事件迴圈使該次作業之派發全部完成
    let seen = async (n, label) => {
        await gateLog.until(n, label)
        await flush()
    }

    //mkSource, 建立來源: 第1個監聽器每次拋錯, 第2個監聽器紀錄收到之事件
    //  v0為null時資料夾先為空(待ready後寫檔), 否則先放h0.csv(內容v0)
    let mkSource = (name, v0, opt = {}) => {
        let fd = `${fdTmp}/${name}`
        fsCreateFolder(fd)
        if (v0 !== null) {
            fs.writeFileSync(`${fd}/h0.csv`, v0, 'utf8')
        }
        let tr = createRecorder()
        //converter, 加一欄使ltdtFmt與ltdt可分辨
        let converter = (ltdt) => map(ltdt, (dt) => ({ ...dt, fmt: 'y' }))
        let om = WDataSourceFromCsv(fd, { heads, key: 'time', onTrace: tr.onTrace, converter })
        let thrown = []
        let got = []
        let gate = createGate()
        let bAsync = opt.bAsync === true
        om.on('change', (msg) => {
            let err = new Error(`boom-${msg.type}`)
            thrown.push(err)
            if (bAsync) {
                return Promise.reject(err)
            }
            throw err
        })
        om.on('change', (msg) => {
            got.push({ type: msg.type, ltdt: msg.ltdt, ltdtFmt: msg.ltdtFmt })
            gate.hit()
        })
        let write = (c) => {
            fs.writeFileSync(`${fd}/h0.csv`, c, 'utf8')
        }
        let close = async () => {
            om.clear()
            await tr.next((e) => e.type === 'closed', 'closed')
        }
        return { om, tr, fd, got, thrown, gate, write, close }
    }

    let r1 = { time: 't1', value: '1' }
    let r2 = { time: 't2', value: '2' }
    let r2b = { time: 't2', value: '22' }
    let r3 = { time: 't3', value: '3' }

    //f, converter轉換後之列
    let f = (...rows) => map(rows, (dt) => ({ ...dt, fmt: 'y' }))

    //assertLogs, 每個拋出值於其作業管道呈現一次, 帶原始Error物件
    let assertLogs = (op, thrown) => {
        assert.strict.deepStrictEqual(map(logs, (a) => a[0]), map(thrown, () => `${op} catch`))
        logs.forEach((a, k) => {
            assert.strict.equal(a[1], thrown[k])
        })
    }

    it(`should call the second listener with the first-load insert of a new file (readInsert) when the first listener throws`, async function() {
        let s = mkSource('insert', 't1,1\n')
        try {
            await seen(1, 'insert')
        }
        finally {
            await s.close()
        }
        assert.strict.deepStrictEqual(s.got, [{ type: 'insert', ltdt: [r1], ltdtFmt: f(r1) }])
        assert.strict.deepStrictEqual(s.thrown.length, 1)
        assertLogs('readInsert', s.thrown)
    })

    it(`should call the second listener with the insert of a first load done by readSave (a file that had no data) when the first listener throws`, async function() {
        let s = mkSource('save-empty', '')
        try {
            //空檔之首次載入即送出insert(無資料列), 寫入資料後由readSave以首次載入處理
            await seen(1, 'insert of the empty file')
            s.write('t1,1\n')
            await seen(2, 'insert of the written data')
            //該檔已進記憶體, 其後之變更以差異送出
            s.write('t1,1\nt2,2\n')
            await seen(3, 'insert of the added row')
        }
        finally {
            await s.close()
        }
        assert.strict.deepStrictEqual(s.got, [
            { type: 'insert', ltdt: [], ltdtFmt: [] },
            { type: 'insert', ltdt: [r1], ltdtFmt: f(r1) },
            { type: 'insert', ltdt: [r2], ltdtFmt: f(r2) },
        ])
        assert.strict.deepStrictEqual(map(logs, (a) => a[0]), ['readInsert catch', 'readSave catch', 'readSave catch'])
        assert.strict.equal(logs[1][1], s.thrown[1])
    })

    it(`should send insert, save and del of one save to the second listener when the first listener throws on each, and the select data stays updated`, async function() {
        let s = mkSource('diff', 't1,1\nt2,2\n')
        let sel = null
        try {
            await seen(1, 'initial insert')
            logs.length = 0
            s.thrown.length = 0
            s.write('t2,22\nt3,3\n')
            await seen(2, 'insert+save+del')
            sel = await s.om.select()
        }
        finally {
            await s.close()
        }
        assert.strict.deepStrictEqual(s.got.slice(1), [
            { type: 'insert', ltdt: [r3], ltdtFmt: f(r3) },
            { type: 'save', ltdt: [r2b], ltdtFmt: f(r2b) },
            { type: 'del', ltdt: [r1], ltdtFmt: f(r1) },
        ])
        assert.strict.deepStrictEqual(sel, f(r2b, r3))
        assert.strict.deepStrictEqual(map(s.thrown, 'message'), ['boom-insert', 'boom-save', 'boom-del'])
        assertLogs('readSave', s.thrown)
    })

    it(`should send del of a removed file to the second listener when the first listener throws`, async function() {
        let s = mkSource('remove', 't1,1\nt2,2\n')
        try {
            await seen(1, 'initial insert')
            logs.length = 0
            s.thrown.length = 0
            fs.rmSync(`${s.fd}/h0.csv`)
            await seen(2, 'del')
        }
        finally {
            await s.close()
        }
        assert.strict.deepStrictEqual(s.got, [
            { type: 'insert', ltdt: [r1, r2], ltdtFmt: f(r1, r2) },
            { type: 'del', ltdt: [r1, r2], ltdtFmt: f(r1, r2) },
        ])
        assert.strict.deepStrictEqual(s.thrown.length, 1)
        assertLogs('remove', s.thrown)
    })

    it(`should still call the other listeners when the console.log that reports the error throws, and write a fixed label`, async function() {
        let logSpy = console.log
        let realError = console.error
        let outs = []
        let s = null
        try {
            console.error = (...args) => {
                outs.push(args)
            }
            console.log = (...args) => {
                if (args[0] === 'readInsert catch') {
                    gateLog.hit()
                    throw new Error('logger broken')
                }
                logSpy(...args)
            }
            s = mkSource('logger', 't1,1\n')
            await seen(1, 'insert')
        }
        finally {
            console.log = logSpy
            console.error = realError
            if (s) {
                await s.close()
            }
        }
        assert.strict.deepStrictEqual(s.got, [{ type: 'insert', ltdt: [r1], ltdtFmt: f(r1) }])
        assert.strict.deepStrictEqual(map(outs, (a) => a[0]), ['[wsemi w-data-syncer] listener threw, and reporting it also threw'])
    })

    it(`should report a rejecting async listener through the same channel, without unhandled rejection`, async function() {
        let errs = []
        let fn = (err) => {
            errs.push(err)
        }
        process.on('unhandledRejection', fn)
        let s = null
        try {
            s = mkSource('async', 't1,1\n', { bAsync: true })
            await s.gate.until(1, 'insert')
            await flush()
            assert.strict.deepStrictEqual(map(s.got, 'type'), ['insert'])
            assert.strict.deepStrictEqual(s.thrown.length, 1)
            assertLogs('readInsert', s.thrown)
            assert.strict.deepStrictEqual(errs, [])
        }
        finally {
            if (s) {
                await s.close()
            }
            process.off('unhandledRejection', fn)
        }
    })

})
