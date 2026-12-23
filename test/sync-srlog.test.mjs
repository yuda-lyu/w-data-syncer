//sync-srlog.test.mjs: srLog(log器)之呼叫 [DS3] (規則帳本R-SRLOG-01)
//  規則: 以srLog.info(...)、srLog.error(...)方法呼叫(保留接收者this), 使以類別實作、方法內用this之log器可用; srLog未給, 或info、error不是函數者該項為空函數, 不拋錯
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

})
