//sfcsv_clear.test.mjs: WDataSourceFromCsv於clear()後不再讀檔、不呼叫converter、不送事件 (規則帳本R-CSV-CLEAR-01); 等待各檔載入之成本隨檔數線性成長 (R-CSV-WAIT-01)
//  規則: 已排隊而尚未開始之載入與移除不執行; 進行中之那一個結束後不更新記憶體、不送change與error事件; change監聽器於清除後才出錯者, 錯誤輸出至console
//  each it標註之[R]為對應之規則句, 斷言為該句之翻譯, 非現狀指紋
import assert from 'assert/strict'
import fs from 'fs'
import { mock } from 'node:test'
import { createCsvKit } from './tools/csvSource.mjs'


describe('sfcsv_clear', function() {

    let { setup, teardown, mk, createHold } = createCsvKit('sfcsv_clear')
    let fdRoot = ''
    let clock = null

    beforeEach(function() {
        ({ fdRoot, clock } = setup(5000))
    })

    afterEach(async function() {
        mock.restoreAll()
        await teardown()
    })

    //idle, 供否定斷言之短暫觀察窗: 佇列之各作業以1毫秒之計時相隔, 其間若未停止, 排隊中之數個作業早已執行完
    let idle = () => new Promise((resolve) => setTimeout(resolve, 200))

    //seen, 使用端可見之事件
    let seen = (s) => s.rec.events.filter((e) => ['change', 'error', 'console'].includes(e.type)).map((e) => e.type)

    //spyRead, 記錄被讀取內容之檔名
    let spyRead = () => {
        let names = []
        let ori = fs.readFileSync
        mock.method(fs, 'readFileSync', function(...args) {
            let name = String(args[0]).replaceAll('\\', '/').split('/').at(-1)
            if (name.endsWith('.csv')) {
                names.push(name)
            }
            return ori.apply(this, args)
        })
        return names
    }

    let files = { 'a.csv': 'a1,1\n', 'b.csv': 'b1,1\n', 'c.csv': 'c1,1\n', 'd.csv': 'd1,1\n' }

    for (let [name, end] of [
        ['gives the rows', (ltdt) => ltdt],
        ['throws', () => {
            throw new Error('boom')
        }],
        ['gives no array', () => null],
    ]) {
        for (let onError of [true, false]) {
            it(`[R] should run none of the waiting loadings, and send nothing for the running one, when cleared during a conversion that ${name} (${onError ? 'an' : 'no'} error listener)`, async function() {
                let hold = createHold()
                Object.keys(files).forEach((fn) => hold.arm(`${fn[0]}1`))
                let calls = []
                let names = spyRead()
                let s = mk(files, {
                    converter: async (ltdt) => {
                        calls.push(ltdt[0].id)
                        await hold.converter(ltdt)
                        return end(ltdt)
                    },
                }, { onError })
                await s.ready()
                await hold.startedAny()
                assert.equal(names.length, 1)
                s.om.clear()
                Object.keys(files).forEach((fn) => hold.open(`${fn[0]}1`))
                await idle()
                assert.deepEqual([calls.length, names.length, seen(s)], [1, 1, []])
                await assert.rejects(s.om.select(), { message: 'failed to select: the source is cleared' })
            })
        }
    }

    it('[R] should send nothing for a changed file and run no waiting removal when cleared during the conversion of the change', async function() {
        let hold = createHold()
        let s = mk({ 'a.csv': 'a1,1\n', 'b.csv': 'b1,1\n' }, { converter: hold.converter })
        await s.loaded('a1')
        await s.loaded('b1')
        await s.ready()
        hold.arm('a2')
        s.write('a.csv', 'a2,1\n')
        await hold.started('a2')
        fs.rmSync(`${fdRoot}/b.csv`)
        await s.rec.next((e) => e.type === 'watch-emit' && e.kind === 'unlink', 'unlink')
        let before = seen(s)
        s.om.clear()
        hold.open('a2')
        await idle()
        assert.deepEqual([before, seen(s)], [['change', 'change'], ['change', 'change']])
    })

    it('[R] should send no further event of the same file when cleared by a listener of its first event', async function() {
        let s = mk({ 'a.csv': 'a1,1\na2,1\n' })
        await s.loaded('a1')
        await s.ready()
        s.om.on('change', () => {
            s.om.clear()
        })
        s.write('a.csv', 'a1,2\na3,1\n')
        await s.change('insert')
        await idle()
        assert.deepEqual(s.changes(), [['insert', [{ id: 'a1', v: '1' }, { id: 'a2', v: '1' }]], ['insert', [{ id: 'a3', v: '1' }]]])
    })

    for (let [label, end] of [
        ['throws', () => {
            throw new Error('boom')
        }],
        ['gives a rejected promise', () => Promise.reject(new Error('boom'))],
    ]) {
        for (let onError of [true, false]) {
            it(`[R] should write the error to the console and send no error event when a change listener clears the source and then ${label} (${onError ? 'an' : 'no'} error listener)`, async function() {
                let s = mk({ 'a.csv': 'a1,1\n' }, {}, { onError })
                s.om.on('change', () => {
                    s.om.clear()
                    return end()
                })
                let e = await s.rec.next((e) => ['error', 'console'].includes(e.type), 'the error')
                await idle()
                assert.deepEqual([e.type, e.args?.[0], String(e.args?.[1]?.message)], ['console', 'readInsert catch', 'boom'])
                assert.deepEqual(seen(s), ['change', 'console'])
            })
        }
    }

    it('[R] should not convert a file read before the clearing', async function() {
        let calls = []
        let s = null
        let ori = fs.readFileSync
        mock.method(fs, 'readFileSync', function(...args) {
            let c = ori.apply(this, args)
            if (/a\.csv$/.test(String(args[0]))) {
                s.om.clear()
            }
            return c
        })
        s = mk({ 'a.csv': 'a1,1\n' }, { converter: (ltdt) => calls.push(ltdt) })
        await s.rec.next((e) => e.type === 'watch-clear', 'clear')
        await idle()
        assert.deepEqual([calls, seen(s)], [[], []])
    })

    it('[R] should not convert a changed file read before the clearing', async function() {
        let calls = []
        let s = mk({ 'a.csv': 'a1,1\n' }, {
            converter: (ltdt) => {
                calls.push(ltdt.map((dt) => dt.id))
                return ltdt
            },
        })
        await s.loaded('a1')
        await s.ready()
        let ori = fs.readFileSync
        let isRead = false
        mock.method(fs, 'readFileSync', function(...args) {
            let c = ori.apply(this, args)
            if (/a\.csv$/.test(String(args[0]))) {
                isRead = true
                s.om.clear()
            }
            return c
        })
        s.write('a.csv', 'a2,1\n')
        await s.rec.next((e) => e.type === 'watch-clear', 'clear')
        await idle()
        assert.deepEqual([isRead, calls, seen(s)], [true, [['a1']], ['change']])
    })

    describe('waiting for many files', function() {

        //時鐘不撥快: 剛寫入之檔須先觀察其是否寫完, select()才會走到等待迴圈; 撥快者於初次掃描時即載入完畢
        beforeEach(function() {
            clock.advance(-5000)
        })

        //count, 載入num個檔之select()期間查詢讀檔作業之次數: 以作業物件為引數之Set.prototype.has, 與以檔名為鍵之Map.prototype.get
        //  週期輪詢(每100毫秒)本即逐一檢查未結束之作業, 其次數取決於機器快慢, 故不計: 同一段同步執行內之查詢於微任務時才累加, 該段有輪詢之通知者捨去
        let count = async (num) => {
            let fns = Array.from({ length: num }, (v, i) => `m${num}-${i}`)
            let s = mk(Object.fromEntries(fns.map((v) => [`${num}/${v}.csv`, `${v},1\n`])), {}, { sub: String(num) })
            let n = 0
            let part = 0
            let add = () => {
                if (part === 0) {
                    queueMicrotask(() => {
                        n += part
                        part = 0
                    })
                }
                part++
            }
            let oriTrace = s.rec.onTrace
            s.rec.onTrace = (e) => {
                if (e.type === 'watch-tick') {
                    part = 0
                }
                return oriTrace(e)
            }
            let oriHas = Set.prototype.has
            let oriGet = Map.prototype.get
            // eslint-disable-next-line no-extend-native
            Set.prototype.has = function(v) {
                if (v !== null && typeof v === 'object' && Object.hasOwn(v, 'fn') && Object.hasOwn(v, 'inq')) {
                    add()
                }
                return oriHas.call(this, v)
            }
            // eslint-disable-next-line no-extend-native
            Map.prototype.get = function(k) {
                if (typeof k === 'string' && k.endsWith('.csv')) {
                    add()
                }
                return oriGet.call(this, k)
            }
            try {
                let rows = await s.om.select()
                assert.equal(rows.length, num)
            }
            finally {
                // eslint-disable-next-line no-extend-native
                Set.prototype.has = oriHas
                // eslint-disable-next-line no-extend-native
                Map.prototype.get = oriGet
            }
            return n
        }

        it('[R] should ask for the state of the loadings in proportion to the number of files', async function() {
            let n1 = await count(40)
            let n2 = await count(160)
            assert.equal(n1 > 0, true)
            assert.equal(n2 / 160 < n1 / 40 * 1.5, true, `40 files: ${n1}, 160 files: ${n2}`)
        })

        it('[R] should not go through the calls of select() which have ended when a loading ends', async function() {
            //nums, 一個作業結束時自各集合移除之次數: 作業之集合, 與等待中之那一次select(); 已結束之呼叫若仍留著則逐次增加
            let nums = new Map()
            let oriDelete = Set.prototype.delete
            // eslint-disable-next-line no-extend-native
            Set.prototype.delete = function(v) {
                if (v !== null && typeof v === 'object' && Object.hasOwn(v, 'fn') && Object.hasOwn(v, 'inq')) {
                    nums.set(v, (nums.get(v) || 0) + 1)
                }
                return oriDelete.call(this, v)
            }
            let rs = []
            try {
                let s = mk({ 'a.csv': 'a1,0\n' })
                for (let i = 0; i < 4; i++) {
                    if (i > 0) {
                        s.write('a.csv', `a1,${i}\n`)
                    }
                    nums.clear()
                    let pm = s.om.select()
                    await s.tick(2)
                    clock.advance(3000)
                    let rows = await pm
                    rs.push([rows[0].v, Math.max(...nums.values())])
                }
            }
            finally {
                // eslint-disable-next-line no-extend-native
                Set.prototype.delete = oriDelete
            }
            assert.deepEqual(rs, [['0', 2], ['1', 2], ['2', 2], ['3', 2]])
        })

    })

})
