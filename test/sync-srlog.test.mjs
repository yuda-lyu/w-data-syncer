//sync-srlog.test.mjs: srLog(log器)之呼叫 [DS3] (規則帳本R-SRLOG-01)
//  規則: 以srLog.info(...)、srLog.error(...)方法呼叫(保留接收者this), 使以類別實作、方法內用this之log器可用; srLog未給, 或info、error不是函數者該次不記錄, 不拋錯
//  規則: info、error於每次使用時才取得, 故呼叫同步函數之後才設定者照樣採用; 取得時拋錯者不影響同步
//  五個同步函數(WDataSyncer、syncByOrm、syncBy1To1、syncByNTo1、syncByBuffer)共用同一實作, 以本檔逐一釘住
import assert from 'assert'
import fs from 'fs'
import filter from 'lodash-es/filter.js'
import sortBy from 'lodash-es/sortBy.js'
import fsTreeFolder from 'wsemi/src/fsTreeFolder.mjs'
import fsDeleteFolder from 'wsemi/src/fsDeleteFolder.mjs'
import syncByOrm from '../src/syncByOrm.mjs'
import syncBy1To1 from '../src/syncBy1To1.mjs'
import syncByNTo1 from '../src/syncByNTo1.mjs'
import syncByBuffer from '../src/syncByBuffer.mjs'
import WDataSyncer from '../src/WDataSyncer.mjs'
import { createRecorder } from './tools/syncerTraceKit.mjs'


describe('sync-srlog', function() {

    let fdRoot = './test/_tmp/sync-srlog'

    beforeEach(function() {
        fsDeleteFolder(fdRoot)
        fs.mkdirSync(fdRoot, { recursive: true })
    })

    after(function() {
        fsDeleteFolder(fdRoot)
    })

    //Log, 以類別實作之log器: 方法內以this取用自身之紀錄(脫離接收者呼叫即拋TypeError)
    class Log {
        constructor() {
            this.events = []
        }

        info(e) {
            this.events.push({ level: 'info', ...e })
        }

        error(e) {
            this.events.push({ level: 'error', ...e })
        }
    }

    let ofLevel = (log, level) => filter(log.events, { level })

    //runners, 各同步函數之一輪(來源有資料, 目標為空); 回傳該輪之結果
    let mkSrc = () => {
        let fd = `${fdRoot}/src`
        fs.mkdirSync(fd, { recursive: true })
        fs.writeFileSync(`${fd}/a.txt`, 'A1', 'utf8')
        return fd
    }

    let runners = {
        'syncByOrm': (srLog) => {
            let tar = []
            return syncByOrm({ select: async () => [{ time: '1', v: 1 }] }, {
                select: async () => tar,
                insert: async (rows) => {
                    tar.push(...rows)
                },
                save: async () => {},
                del: async () => {},
            }, { srLog })
        },
        'syncBy1To1': (srLog) => {
            let fd = mkSrc()
            return syncBy1To1({
                fdSrcStorage: fd,
                fdSelfStorage: `${fdRoot}/tar`,
                fdFromStorageTempHash: `${fdRoot}/hash`,
                funGetVfpsSrc: async () => sortBy(filter(fsTreeFolder(fd, { levelLimit: 1 }), { isFolder: false }), 'name'),
                funProc: async () => {},
                srLog,
            })
        },
        'syncByNTo1': (srLog) => {
            let fd = mkSrc()
            return syncByNTo1({
                fdFromStorageTempHash: `${fdRoot}/hash`,
                funGetVfpsSrc: async () => sortBy(filter(fsTreeFolder(fd, { levelLimit: 1 }), { isFolder: false }), 'name'),
                funProc: async () => {},
                srLog,
            })
        },
        'syncByBuffer': (srLog) => {
            return syncByBuffer(async (fdDw) => {
                fs.writeFileSync(`${fdDw}/a.txt`, 'A1', 'utf8')
                return []
            }, {
                fdFromStorageTempHists: `${fdRoot}/hists`,
                fdFromStorageTempHistStates: `${fdRoot}/states`,
                fdFromStorageTemp: `${fdRoot}/temp`,
                fdFromStorage: `${fdRoot}/storage`,
                srLog,
            })
        },
    }

    for (let [name, run] of Object.entries(runners)) {

        it(`${name}: should call srLog.info as a method of srLog, so a log器 written as a class using this works`, async function() {
            let log = new Log()

            let r = await run(log)

            assert.strict.deepStrictEqual(r.b, true)
            assert.strict.deepStrictEqual(ofLevel(log, 'info').length > 0, true)
            assert.strict.deepStrictEqual(ofLevel(log, 'error'), [])
        })

        it(`${name}: should run without srLog, with srLog that has no functions, and with srLog that has only error`, async function() {
            let r1 = await run(undefined)
            assert.strict.deepStrictEqual(r1.b, true)

            fsDeleteFolder(fdRoot)
            fs.mkdirSync(fdRoot, { recursive: true })
            let r2 = await run({ info: 'x', error: 5 })
            assert.strict.deepStrictEqual(r2.b, true)

            fsDeleteFolder(fdRoot)
            fs.mkdirSync(fdRoot, { recursive: true })
            let errors = []
            let r3 = await run({ error: (e) => errors.push(e) })
            assert.strict.deepStrictEqual(r3.b, true)
            assert.strict.deepStrictEqual(errors, [])
        })

        //函數執行至其第一個await之後才設定, 故只收得到其後之紀錄
        it(`${name}: should use srLog.info that is set after the call`, async function() {
            let events = []
            let srLog = {}

            let pm = run(srLog)
            srLog.info = (e) => events.push(e)
            let r = await pm

            assert.strict.deepStrictEqual([r.b, events.length > 0], [true, true])
        })

        it(`${name}: should run with srLog whose functions can not be read`, async function() {
            let nums = { info: 0, error: 0 }
            let srLog = {
                get info() {
                    nums.info++
                    throw new Error('boom')
                },
                get error() {
                    nums.error++
                    throw new Error('boom')
                },
            }

            let r = await run(srLog)

            assert.strict.deepStrictEqual([r.b, r.bErr === true, nums.info > 0, nums.error], [true, false, true, 0])
        })

    }

    it('WDataSyncer: should call srLog.info and srLog.error as methods of srLog', async function() {
        let log = new Log()
        let rec = createRecorder()
        let ev = WDataSyncer('by-buffer', {
            fdFromStorageTempHists: `${fdRoot}/hists`,
            fdFromStorageTempHistStates: `${fdRoot}/states`,
            fdFromStorageTemp: `${fdRoot}/temp`,
            fdFromStorage: `${fdRoot}/storage`,
            funGetFiles: async () => {
                throw new Error('boom')
            },
            srLog: log,
            timeInterval: 20,
            onTrace: rec.onTrace,
        })
        ev.on('error', () => {})
        try {
            await rec.next((e) => e.type === 'done', 'done')
        }
        finally {
            ev.clear()
        }

        assert.strict.deepStrictEqual(ofLevel(log, 'info').some((e) => e.event === 'compareAndSync' && e.msg === 'start...'), true)
        assert.strict.deepStrictEqual(ofLevel(log, 'error')[0], { level: 'error', event: 'compareAndSync', msg: 'boom' })
    })

    for (let [label, first] of [
        ['are missing', {}],
        ['are not functions', { info: 'x', error: 5 }],
        ['are other functions', { info: () => {}, error: () => {} }],
    ]) {
        it(`WDataSyncer: should use srLog.info and srLog.error that are set after the call (at the call they ${label})`, async function() {
            let events = []
            let srLog = { ...first }
            let rec = createRecorder()
            let ev = WDataSyncer('by-orm', {
                src: {
                    select: async () => {
                        throw new Error('boom')
                    },
                },
                tar: { select: async () => [] },
                srLog,
                timeInterval: 20,
                onTrace: rec.onTrace,
            })
            srLog.info = (e) => events.push(['info', e.event, e.msg])
            srLog.error = (e) => events.push(['error', e.event, e.msg])
            ev.on('error', () => {})
            try {
                await rec.next((e) => e.type === 'done', 'done')
            }
            finally {
                ev.clear()
            }

            //[R] WDataSyncer自身之紀錄(compareAndSync)與同步函數之紀錄皆交給後來設定之函數
            assert.strict.deepStrictEqual(events.slice(0, 3), [
                ['info', 'compareAndSync', 'start...'],
                ['info', 'syncByOrm-selectSrc', 'start...'],
                ['error', 'compareAndSync', 'boom'],
            ])
        })
    }

})
