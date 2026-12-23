//sync-opt-read.test.mjs: opt之讀取(輸入參數之檢測機制K3: opt可省略, 給了就檢測, 非預期之輸入視為未給而改用預設) (規則帳本R-OPT-READ-01)
//  [P1] WDataSyncer之timeInterval: 無效(Infinity、超過計時器上限、'0x10'等)取預設20000, 不得使計時器溢位成每毫秒執行
//  [P6] syncByBuffer之numKeep: 以計數用整數(0~4294967295)判定, 未給取預設10, 給了而無效即拒絕該輪(決定刪除之保留數, K3例外), 有效者至少1
//  [DS2] WDataSyncer之五個wait旗標與[DS5] syncByOrm之key: 只讀opt之自有屬性, 不讀繼承鍵
//  計時以「傳給setInterval之間隔」與node:test之假時鐘驗, 不以等待毫秒驗
import assert from 'assert'
import fs from 'fs'
import { mock } from 'node:test'
import filter from 'lodash-es/filter.js'
import fsTreeFolder from 'wsemi/src/fsTreeFolder.mjs'
import fsDeleteFolder from 'wsemi/src/fsDeleteFolder.mjs'
import syncByBuffer from '../src/syncByBuffer.mjs'
import syncByOrm from '../src/syncByOrm.mjs'
import WDataSyncer from '../src/WDataSyncer.mjs'
import { createRecorder } from './tools/syncerTraceKit.mjs'


describe('sync-opt-read', function() {

    let fdRoot = './test/_tmp/sync-opt-read'

    beforeEach(function() {
        fsDeleteFolder(fdRoot)
        fs.mkdirSync(fdRoot, { recursive: true })
    })

    afterEach(function() {
        mock.restoreAll()
        mock.timers.reset()
        fsDeleteFolder(fdRoot)
    })

    //-------------------------------------------------------------------------

    describe('WDataSyncer: timeInterval (P1)', function() {

        //mkOpt, by-orm最小設定(來源無資料, 每輪略過)
        let mkOpt = (extra = {}) => {
            return {
                src: { select: async () => [] },
                tar: { select: async () => [] },
                ...extra,
            }
        }

        //delayOf, 傳給setInterval之間隔(不啟動真實計時器: 以長間隔且unref之計時器代替, 被測物之clear照常可清除)
        let delayOf = (v, given = true) => {
            let delays = []
            let real = globalThis.setInterval
            mock.method(globalThis, 'setInterval', (fn, ms) => {
                delays.push(ms)
                let t = real(() => {}, 2147483647)
                t.unref()
                return t
            })
            let ev = WDataSyncer('by-orm', mkOpt(given ? { timeInterval: v } : {}))
            ev.clear()
            mock.restoreAll()
            assert.strict.deepStrictEqual(delays.length, 1)
            return delays[0]
        }

        //[R] timeInterval為計時毫秒(1~2147483647之整數, 數字或數字字串), 無效(含溢位之值)取預設20000, 未給取預設20000
        let invalid = [
            ['Infinity', Infinity],
            ['-Infinity', -Infinity],
            ['2147483648 (one above the timer limit)', 2147483648],
            ['4294967296', 4294967296],
            ['1e21', 1e21],
            ['the string 0x10', '0x10'],
            ['the string 2147483648', '2147483648'],
            ['the string Infinity', 'Infinity'],
            ['NaN', NaN],
            ['0', 0],
            ['-5', -5],
            ['1.5', 1.5],
            ['an empty string', ''],
            ['a non-numeric string', 'abc'],
            ['true', true],
            ['an object', {}],
            ['an array', [1500]],
            ['null', null],
        ]
        for (let [label, v] of invalid) {
            it(`should use the default 20000 when timeInterval is ${label}`, function() {
                assert.strict.deepStrictEqual(delayOf(v), 20000)
            })
        }

        it(`should use the default 20000 when timeInterval is not given`, function() {
            assert.strict.deepStrictEqual(delayOf(undefined, false), 20000)
        })

        let valid = [
            ['1', 1, 1],
            ['1500', 1500, 1500],
            ['the string 1500', '1500', 1500],
            ['the string with spaces " 300 "', ' 300 ', 300],
            ['2147483647 (the timer limit)', 2147483647, 2147483647],
        ]
        for (let [label, v, expected] of valid) {
            it(`should use ${expected} when timeInterval is ${label}`, function() {
                assert.strict.deepStrictEqual(delayOf(v), expected)
            })
        }

        //[R] 以假時鐘驗: 無效間隔時, 第一輪於預設間隔(20000)到時才開始, 之前不會有任何一次觸發(不會每毫秒執行)
        for (let [label, v] of [['Infinity', Infinity], ['2147483648', 2147483648], ['the string 0x10', '0x10']]) {
            it(`should fire no tick before 20000ms and one tick at 20000ms (fake clock) when timeInterval is ${label}`, async function() {
                mock.timers.enable({ apis: ['setInterval'] })
                let tr = createRecorder()
                let ev = WDataSyncer('by-orm', mkOpt({ timeInterval: v, onTrace: tr.onTrace }))
                let ticks = () => tr.events.filter((e) => e.type === 'tick').length
                try {
                    mock.timers.tick(19999)
                    assert.strict.deepStrictEqual(ticks(), 0)
                    mock.timers.tick(1)
                    assert.strict.deepStrictEqual(ticks(), 1)
                    await tr.next((e) => e.type === 'done', 'done of the first round')
                    mock.timers.tick(20000)
                    assert.strict.deepStrictEqual(ticks(), 2)
                    await tr.next((e) => e.type === 'done', 'done of the second round')
                }
                finally {
                    ev.clear()
                }
            })
        }

        it(`should fire a tick every 1500ms (fake clock) when timeInterval is 1500`, async function() {
            mock.timers.enable({ apis: ['setInterval'] })
            let tr = createRecorder()
            let ev = WDataSyncer('by-orm', mkOpt({ timeInterval: 1500, onTrace: tr.onTrace }))
            let ticks = () => tr.events.filter((e) => e.type === 'tick').length
            try {
                mock.timers.tick(1499)
                assert.strict.deepStrictEqual(ticks(), 0)
                mock.timers.tick(1)
                assert.strict.deepStrictEqual(ticks(), 1)
                await tr.next((e) => e.type === 'done', 'done of the first round')
                mock.timers.tick(1500)
                assert.strict.deepStrictEqual(ticks(), 2)
                await tr.next((e) => e.type === 'done', 'done of the second round')
            }
            finally {
                ev.clear()
            }
        })

    })

    //-------------------------------------------------------------------------

    describe('syncByBuffer: numKeep (P6)', function() {

        let nRounds = 12

        //keptAfter, 跑nRounds輪後保留之下載歷史資料夾數(完整輪)
        let keptAfter = async (numKeepGiven, numKeep) => {
            let fd = {
                hists: `${fdRoot}/hists`,
                states: `${fdRoot}/states`,
                temp: `${fdRoot}/temp`,
                storage: `${fdRoot}/storage`,
            }
            let opt = {
                fdFromStorageTempHists: fd.hists,
                fdFromStorageTempHistStates: fd.states,
                fdFromStorageTemp: fd.temp,
                fdFromStorage: fd.storage,
            }
            if (numKeepGiven) {
                opt.numKeep = numKeep
            }
            for (let n = 1; n <= nRounds; n++) {
                await syncByBuffer(async (fdDw) => {
                    fs.writeFileSync(`${fdDw}/r${n}.txt`, `R${n}`, 'utf8')
                    return [{ name: `r${n}.txt`, path: `${fdDw}/r${n}.txt` }]
                }, opt)
            }
            let folders = filter(fsTreeFolder(fd.hists, { levelLimit: 1 }), { isFolder: true })
            let states = filter(fsTreeFolder(fd.states, { levelLimit: 1 }), { isFolder: false })
            assert.strict.deepStrictEqual(states.length, folders.length) //歷史資料夾與完成狀態檔一一對應
            return folders.length
        }

        //[R] numKeep為保留之完整輪數(計數用整數0~4294967295, 數字或數字字串), 至少1; 未給取預設10
        let cases = [
            ['not given', false, undefined, 10],
            ['undefined', true, undefined, 10],
            ['null', true, null, 10],
            ['3', true, 3, 3],
            ['the string 3', true, '3', 3],
            ['1', true, 1, 1],
            ['0 (raised to the least 1)', true, 0, 1],
            ['11', true, 11, 11],
            ['4294967295 (the count limit)', true, 4294967295, nRounds],
        ]
        for (let [label, given, v, expected] of cases) {
            it(`should keep ${expected} of ${nRounds} rounds when numKeep is ${label}`, async function() {
                assert.strict.deepStrictEqual(await keptAfter(given, v), expected)
            })
        }

        //[R] 給了而無效即拒絕該輪(決定刪除之保留數, 規格§11之K3例外), 先於建立與刪除任何資料夾: Infinity不得使保留數無上限, '0x10'不得解為16, 負數不得改用預設或1
        let bads = [
            ['a non-numeric string', 'abc'],
            ['an empty string', ''],
            ['1.5', 1.5],
            ['Infinity', Infinity],
            ['-Infinity', -Infinity],
            ['NaN', NaN],
            ['the string 0x10', '0x10'],
            ['4294967296 (above the count limit)', 4294967296],
            ['-5 (below zero)', -5],
            ['an object', {}],
        ]
        for (let [label, v] of bads) {
            it(`should reject the round, create no folder and call funGetFiles never when numKeep is ${label}`, async function() {
                let n = 0
                let fdHists = `${fdRoot}/bad-hists`
                fsDeleteFolder(fdHists)
                let err = await syncByBuffer(async () => {
                    n++
                    return []
                }, {
                    fdFromStorageTempHists: fdHists,
                    fdFromStorageTempHistStates: `${fdRoot}/bad-states`,
                    fdFromStorageTemp: `${fdRoot}/bad-temp`,
                    fdFromStorage: `${fdRoot}/bad-storage`,
                    numKeep: v,
                }).then(() => null, (e) => e)
                assert.strict.deepStrictEqual(err instanceof Error ? err.message : err, 'invalid opt.numKeep: must be a non-negative integer')
                assert.strict.deepStrictEqual([n, fs.existsSync(fdHists)], [0, false])
            })
        }

        it('should keep every existing history folder when a later round gives an invalid numKeep', async function() {
            assert.strict.deepStrictEqual(await keptAfter(true, 11), 11)
            let fdHists = `${fdRoot}/hists`
            let err = await syncByBuffer(async () => [], {
                fdFromStorageTempHists: fdHists,
                fdFromStorageTempHistStates: `${fdRoot}/states`,
                fdFromStorageTemp: `${fdRoot}/temp`,
                fdFromStorage: `${fdRoot}/storage`,
                numKeep: -5,
            }).then(() => null, (e) => e)
            assert.strict.deepStrictEqual(err instanceof Error ? err.message : err, 'invalid opt.numKeep: must be a non-negative integer')
            assert.strict.deepStrictEqual(filter(fsTreeFolder(fdHists, { levelLimit: 1 }), { isFolder: true }).length, 11)
        })

    })

    //-------------------------------------------------------------------------

    describe('WDataSyncer: the five wait flags read only own properties (DS2)', function() {

        //rows: 一輪產生insert(時間3,4)、save(時間1)、del(時間9)
        let mkOpt = (extra) => {
            return {
                src: {
                    select: async () => [{ time: '1', v: 1 }, { time: '3', v: 3 }, { time: '4', v: 4 }, { time: '9', v: 9 }],
                },
                tar: {
                    select: async () => [{ time: '1', v: 0 }, { time: '9', v: 9 }, { time: '10', v: 10 }],
                    insert: async () => {},
                    save: async () => {},
                    del: async () => {},
                },
                timeInterval: 20000,
                ...extra,
            }
        }

        //runRound, 跑一輪並回傳各事件之監聽器是否收到pm(等待型為有pm); 有pm者即時resolve
        let runRound = async (extra) => {
            mock.timers.enable({ apis: ['setInterval'] })
            let tr = createRecorder()
            let ev = WDataSyncer('by-orm', mkOpt({ ...extra, onTrace: tr.onTrace }))
            let kp = {}
            for (let name of ['insert', 'save', 'del', 'change', 'change-all']) {
                ev.on(name, (data, pm) => {
                    kp[name] = pm !== undefined
                    if (pm) {
                        pm.resolve()
                    }
                })
            }
            try {
                mock.timers.tick(20000)
                let e = await tr.next((x) => x.type === 'done', 'done')
                assert.strict.deepStrictEqual(e.ok, true)
            }
            finally {
                ev.clear()
                mock.timers.reset()
            }
            return kp
        }

        let flags = [
            ['waitEmitInsert', 'insert'],
            ['waitEmitSave', 'save'],
            ['waitDel', 'del'],
            ['waitEmitChange', 'change'],
            ['waitEmitChangeAll', 'change-all'],
        ]
        let none = { 'insert': false, 'save': false, 'del': false, 'change': false, 'change-all': false }

        it(`should not wait for any listener when no wait flag is given`, async function() {
            assert.strict.deepStrictEqual(await runRound({}), none)
        })

        for (let [flag, name] of flags) {

            it(`should wait for the listeners of '${name}' only when ${flag} is true`, async function() {
                assert.strict.deepStrictEqual(await runRound({ [flag]: true }), { ...none, [name]: true })
            })

            it(`should not wait when ${flag} is not a boolean (the string true, 1, null)`, async function() {
                for (let v of ['true', 1, null, {}]) {
                    assert.strict.deepStrictEqual(await runRound({ [flag]: v }), none)
                }
            })

            it(`should not read ${flag} from the prototype chain`, async function() {
                //於原型鏈放入同名鍵, 驗證只讀自有屬性
                // eslint-disable-next-line no-extend-native
                Object.prototype[flag] = true
                try {
                    assert.strict.deepStrictEqual(await runRound({}), none)
                }
                finally {
                    delete Object.prototype[flag]
                }
            })

        }

    })

    //-------------------------------------------------------------------------

    describe('syncByOrm: key reads only an own property (DS5)', function() {

        let mkTar = () => {
            let inserted = []
            return {
                inserted,
                tar: {
                    select: async () => [],
                    insert: async (items) => {
                        inserted.push(...items)
                    },
                    save: async () => {},
                    del: async () => {},
                },
            }
        }

        let src = {
            select: async () => [{ time: 't1', id: 'b', v: 1 }, { time: 't2', id: 'a', v: 2 }],
        }

        it(`should use the default key 'time' when key is not given`, async function() {
            let { tar, inserted } = mkTar()
            let r = await syncByOrm(src, tar, {})
            assert.strict.deepStrictEqual(r.b, true)
            assert.strict.deepStrictEqual(inserted.map((v) => v.time), ['t1', 't2']) //依time排序
        })

        it(`should use the given key`, async function() {
            let { tar, inserted } = mkTar()
            await syncByOrm(src, tar, { key: 'id' })
            assert.strict.deepStrictEqual(inserted.map((v) => v.id), ['a', 'b']) //依id排序
        })

        it(`should use the default key 'time' when key is not a non-empty string (empty string, number, null)`, async function() {
            for (let v of ['', 5, null, {}]) {
                let { tar, inserted } = mkTar()
                await syncByOrm(src, tar, { key: v })
                assert.strict.deepStrictEqual(inserted.map((x) => x.time), ['t1', 't2'])
            }
        })

        it(`should not read key from the prototype chain`, async function() {
            //於原型鏈放入同名鍵, 驗證只讀自有屬性
            // eslint-disable-next-line no-extend-native
            Object.prototype.key = 'id'
            let r = null
            let inserted = null
            try {
                let m = mkTar()
                inserted = m.inserted
                r = await syncByOrm(src, m.tar, {})
            }
            finally {
                delete Object.prototype.key
            }
            assert.strict.deepStrictEqual(r.b, true)
            assert.strict.deepStrictEqual(inserted.map((x) => x.time), ['t1', 't2'])
        })

    })

})
