//syncer_opt_snapshot.test.mjs: WDataSyncer於呼叫當下讀取opt一次(只讀自有屬性), 其後只用該份 (規則帳本R-OPT-READ-01規則11、12), 與mode之檢測 (規則13)
//  規則: 呼叫後修改opt不生效; 每鍵只讀一次; 不讀原型鏈; opt給了而非一般物件者, 四種模式每輪皆以'invalid opt: must be a readable object'失敗, 不呼叫任何使用端函數、不建立資料夾
//  each it標註之[R]為對應之規則句, 斷言為該句之翻譯, 非現狀指紋
import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { mock } from 'node:test'
import WDataSyncer from '../src/WDataSyncer.mjs'
import { createFolder, removeFolder, writeFiles, readTree, listFiles, createLog, createTar } from './tools/syncFixture.mjs'
import { createRecorder } from './tools/syncerTraceKit.mjs'


describe('syncer_opt_snapshot', function() {

    let fdCwd = process.cwd()
    let fdRoot = ''
    let evs = []

    //工作目錄為暫存夾, 使預設資料夾(相對路徑)落於其內
    beforeEach(function() {
        fdRoot = createFolder('syncer_opt_snapshot')
        process.chdir(fdRoot)
    })

    afterEach(function() {
        mock.timers.reset()
        evs.forEach((ev) => ev.clear())
        evs = []
        process.chdir(fdCwd)
        removeFolder(fdRoot)
    })

    //start, 建立同步器並記錄trace與error事件; done()等下一輪結束
    let start = (mode, opt) => {
        let ev = WDataSyncer(mode, opt)
        evs.push(ev)
        let errs = []
        ev.on('error', (err) => errs.push(err.message))
        return { ev, errs }
    }

    //mkModes, 各模式之完整設定, calls記使用端函數之呼叫
    let mkModes = (calls = []) => {
        let list = async () => {
            calls.push('list')
            return listFiles('./src')
        }
        let proc = async () => calls.push('proc')
        return {
            'by-orm': {
                src: {
                    select: async () => {
                        calls.push('src')
                        return [{ id: 'a' }]
                    },
                },
                tar: createTar([]).tar,
                key: 'id',
            },
            'by-buffer': {
                fdFromStorageTempHists: './hists',
                fdFromStorageTempHistStates: './states',
                fdFromStorageTemp: './temp',
                fdFromStorage: './storage',
                fdFromStorageHash: './hash',
                useStorageHash: true,
                numKeep: 1,
                allowEmptySource: false,
                funGetFiles: async (fdDw) => {
                    calls.push('get')
                    writeFiles(fdDw, { 'a.txt': 'A' })
                },
                funProcGetFilesBefore: async () => {},
                funProcGetFilesAfter: async () => {},
                funSyncStorage: async () => true,
            },
            'by-1to1': { fdSrcStorage: './src', fdFromStorageTempHash: './hash', fdSelfStorage: './self', allowEmptySource: false, funGetVfpsSrc: list, funProc: proc, funRemove: proc, funPreEnd: async () => {} },
            'by-nto1': { fdFromStorageTempHash: './hash', allowEmptySource: false, funGetVfpsSrc: list, funProc: proc },
        }
    }

    describe('changing opt after the call', function() {

        it('[R] should keep using the folders given at the call (by-buffer)', async function() {
            let rec = createRecorder()
            let n = 0
            let opt = {
                ...mkModes()['by-buffer'],
                funSyncStorage: null,
                funProcGetFilesAfter: null,
                funProcGetFilesBefore: null,
                timeInterval: 2,
                onTrace: rec.onTrace,
                funGetFiles: async (fdDw) => {
                    n++
                    writeFiles(fdDw, { 'a.txt': `${n}` })
                },
            }
            let { ev, errs } = start('by-buffer', opt)
            await rec.next((e) => e.type === 'done', 'first round')
            Object.assign(opt, {
                fdFromStorageTempHists: './hists2',
                fdFromStorageTempHistStates: './states2',
                fdFromStorageTemp: './temp2',
                fdFromStorage: './storage2',
                fdFromStorageHash: './hash2',
                useStorageHash: false,
                numKeep: 5,
                onTrace: null,
                funGetFiles: async () => assert.fail('replaced'),
            })
            rec.skip()
            await rec.next((e) => e.type === 'done', 'next round')
            await rec.next((e) => e.type === 'done', 'next round')
            ev.clear()
            assert.deepEqual([errs, fs.readdirSync('.').filter((v) => v.endsWith('2'))], [[], []])
            assert.deepEqual([fs.readdirSync('./storage'), fs.readdirSync('./hash')], [['a.txt'], ['hash.json']])
            assert.equal(fs.readdirSync('./hists').length <= 2, true) //執行中之一輪至多再多一個
        })

        it('[R] should let another syncer use the folders written into opt later, and go on by itself (by-1to1)', async function() {
            writeFiles('./src', { 'a.txt': 'A' })
            let recA = createRecorder()
            let recB = createRecorder()
            let optA = { ...mkModes()['by-1to1'], timeInterval: 2, onTrace: recA.onTrace }
            let a = start('by-1to1', optA)
            await recA.next((e) => e.type === 'done', 'first round')
            optA.fdFromStorageTempHash = './hash2'
            await recA.next((e) => e.type === 'done', 'next round')
            let b = start('by-1to1', { ...mkModes()['by-1to1'], fdFromStorageTempHash: './hash2', timeInterval: 2, onTrace: recB.onTrace })
            let e = await recB.next((e) => e.type === 'done', 'round of the other one')
            recA.skip()
            await recA.next((e) => e.type === 'done', 'next round')
            assert.deepEqual([e.ok, a.errs, b.errs], [true, [], []])
        })

        it('[R] should not delete a row of the target because of a key written into opt later (by-orm)', async function() {
            let rec = createRecorder()
            let t = createTar([{ id: 'a', code: 'a' }, { id: 'x', code: 'b' }])
            let rows = [{ id: 'a', code: 'a' }, { id: 'n', code: 'n' }]

            //第一輪刪除x未落地而待補刪; 其後改以code為主鍵者, 會以前一欄位之值扣除目標之筆數
            t.faults.del = [() => {}, () => {}, () => {}, () => {}]
            let opt = { src: { select: async () => rows }, tar: t.tar, key: 'id', timeInterval: 2, onTrace: rec.onTrace }
            let { ev } = start('by-orm', opt)
            await rec.next((e) => e.type === 'done', 'first round')
            opt.key = 'code'
            await rec.next((e) => e.type === 'done', 'next round')
            await rec.next((e) => e.type === 'done', 'next round')
            ev.clear()
            assert.equal(t.calls.del.length >= 2, true)
            assert.deepEqual([...new Set(t.calls.del.flat())], ['x'])
        })

        it('[R] should keep using the source, target and log given at the call (by-orm)', async function() {
            let rec = createRecorder()
            let t = createTar([])
            let log = createLog()
            let v = 0
            let opt = {
                src: { select: async () => [{ id: 'a', v: ++v }] },
                tar: t.tar,
                key: 'id',
                srLog: log.srLog,
                timeInterval: 2,
                waitEmitInsert: false,
                onTrace: rec.onTrace,
            }
            let { ev, errs } = start('by-orm', opt)
            await rec.next((e) => e.type === 'done', 'first round')
            let other = createLog()
            opt.src = { select: async () => assert.fail('replaced') }
            opt.tar = {}
            opt.srLog = other.srLog
            log.infos.length = 0
            rec.skip()
            await rec.next((e) => e.type === 'begin', 'next round')
            await rec.next((e) => e.type === 'done', 'next round')
            ev.clear()
            assert.deepEqual([errs, other.infos, log.infos.length > 0], [[], [], true])
            assert.equal(t.kp.get('a').v >= 2, true)
        })

    })

    describe('reading', function() {

        for (let mode of ['by-orm', 'by-buffer', 'by-1to1', 'by-nto1']) {

            it(`[R] should read every key only once, however many rounds are run (${mode})`, async function() {
                writeFiles('./src', { 'a.txt': 'A' })
                let rec = createRecorder()
                let reads = {}
                let opt = {}
                let given = { ...mkModes()[mode], srLog: createLog().srLog, onTrace: rec.onTrace, timeInterval: 2, waitEmitInsert: false, waitEmitSave: false, waitDel: false, waitEmitChange: false, waitEmitChangeAll: false }
                for (let [k, v] of Object.entries(given)) {
                    reads[k] = 0
                    Object.defineProperty(opt, k, {
                        enumerable: true,
                        get: () => {
                            reads[k]++
                            return v
                        },
                    })
                }
                let { errs } = start(mode, opt)
                for (let i = 0; i < 3; i++) {
                    await rec.next((e) => e.type === 'done', 'done')
                }
                assert.deepEqual(errs, [])
                assert.deepEqual(reads, Object.fromEntries(Object.keys(given).map((k) => [k, 1])))
            })

            it(`[R] should not read any key from the prototype chain (${mode})`, async function() {
                writeFiles('./src', { 'a.txt': 'A' })
                let calls = []
                let rec = createRecorder()
                let given = { ...mkModes(calls)[mode], srLog: { info: () => calls.push('info'), error: () => calls.push('error') } }
                for (let [k, v] of Object.entries(given)) {
                    // eslint-disable-next-line no-extend-native
                    Object.defineProperty(Object.prototype, k, { value: v, configurable: true, writable: true, enumerable: false })
                }
                try {
                    let { errs } = start(mode, { timeInterval: 2, onTrace: rec.onTrace })
                    let e = await rec.next((e) => e.type === 'done', 'done')
                    assert.deepEqual([e.ok, errs.length > 0, calls], [false, true, []])
                }
                finally {
                    for (let k of Object.keys(given)) {
                        delete Object.prototype[k]
                    }
                }
            })

            //kinds, 不是一般物件之opt
            let kinds = {
                'an instance of a class': (opt) => {
                    class Settings {

                        constructor() {
                            Object.assign(this, opt)
                        }

                    }
                    return new Settings()
                },
                'an object created from the settings': (opt) => Object.create(opt),
                'an array': (opt) => Object.assign([], opt),
                'a revoked Proxy': (opt) => {
                    let { proxy, revoke } = Proxy.revocable(opt, {})
                    revoke()
                    return proxy
                },
            }
            for (let [name, mk] of Object.entries(kinds)) {
                it(`[R] should fail every round, calling nothing and creating no folder, when opt is ${name} (${mode})`, async function() {
                    writeFiles('./src', { 'a.txt': 'A' })
                    let before = readTree('.')
                    let calls = []
                    mock.timers.enable({ apis: ['setInterval'] })
                    let ev = WDataSyncer(mode, mk({ ...mkModes(calls)[mode], timeInterval: 2, onTrace: () => calls.push('trace'), srLog: { info: () => calls.push('info'), error: () => calls.push('error') } }))
                    evs.push(ev)
                    for (let i = 0; i < 2; i++) {
                        let pm = new Promise((resolve) => ev.once('error', resolve))
                        mock.timers.tick(20000)
                        assert.equal((await pm).message, 'invalid opt: must be a readable object')
                        await new Promise((resolve) => setImmediate(resolve))
                    }
                    assert.deepEqual([calls, readTree('.')], [[], before])
                })
            }

        }

        it('[R] should give funGetFiles the settings object of the caller itself', async function() {
            let rec = createRecorder()
            let seen = []
            let opt = {
                ...mkModes()['by-buffer'],
                timeInterval: 2,
                onTrace: rec.onTrace,
                funGetFiles: async (...args) => {
                    seen.push(args)
                },
                allowEmptySource: true,
            }
            start('by-buffer', opt)
            await rec.next((e) => e.type === 'done', 'done')
            assert.deepEqual([seen[0].length, path.dirname(seen[0][0]), seen[0][1] === opt], [2, './hists', true])
        })

        it('[R] should fail the round instead of using a default when a function that decides the synchronization cannot be read (by-buffer)', async function() {
            for (let key of ['funSyncStorage', 'funProcGetFilesBefore', 'funProcGetFilesAfter']) {
                let rec = createRecorder()
                let calls = []
                let opt = Object.defineProperty({ ...mkModes(calls)['by-buffer'], timeInterval: 2, onTrace: rec.onTrace }, key, {
                    enumerable: true,
                    get: () => {
                        throw new Error('getter')
                    },
                })
                let { ev, errs } = start('by-buffer', opt)
                await rec.next((e) => e.type === 'done', 'done')
                ev.clear()
                assert.deepEqual([errs[0], calls, readTree('.')], [`invalid opt.${key}: must be a readable value`, [], []], key)
            }
        })

    })

    describe('mode', function() {

        for (let [name, mode] of [['undefined', undefined], ['another name', 'secret-mode'], ['a name in upper case', 'BY-ORM'], ['an array', ['by-orm']], ['null', null]]) {
            it(`[R] should throw at the call with a fixed message, saying nothing of the value (${name})`, function() {
                assert.throws(() => WDataSyncer(mode, {}), { message: `invalid mode: must be one of 'by-orm', 'by-buffer', 'by-1to1', 'by-nto1'` })
            })
        }

    })

})
