//syncer_clear.test.mjs: 於觀察回調或log器之函數內呼叫clear()者, 其後不開始新的一輪、不送事件、不碰已釋放之狀態資料夾 (規則帳本R-SYNCER-CLEAR-01)
//  規則: 把控制權交給使用端(opt.onTrace、opt.srLog)之後, 開始一輪或發送事件之前須再查一次是否已清除; 執行中之輪仍做完
//  each it標註之[R]為對應之規則句, 斷言為該句之翻譯, 非現狀指紋
import assert from 'assert/strict'
import fs from 'fs'
import WDataSyncer from '../src/WDataSyncer.mjs'
import { createFolder, removeFolder, writeFiles, readTree, listFiles } from './tools/syncFixture.mjs'
import { createRecorder, createDeferred, guard } from './tools/syncerTraceKit.mjs'


describe('syncer_clear', function() {

    let fdRoot = ''
    let evs = []

    beforeEach(function() {
        fdRoot = createFolder('syncer_clear')
    })

    afterEach(function() {
        evs.forEach((ev) => ev.clear())
        evs = []
        removeFolder(fdRoot)
    })

    let names = ['error', 'warn', 'insert', 'save', 'del', 'add', 'modify', 'remove', 'change', 'change-all']

    //modes, 各模式: 使用端函數被呼叫即記於calls
    let modes = {
        'by-orm': (calls) => ({
            src: {
                select: async () => {
                    calls.push('src')
                    return [{ time: '1' }]
                },
            },
            tar: {
                select: async () => {
                    calls.push('tar')
                    return []
                },
                insert: async () => calls.push('insert'),
            },
        }),
        'by-buffer': (calls) => ({
            fdFromStorageTempHists: `${fdRoot}/hists`,
            fdFromStorageTempHistStates: `${fdRoot}/states`,
            fdFromStorageTemp: `${fdRoot}/temp`,
            fdFromStorage: `${fdRoot}/storage`,
            funGetFiles: async (fdDw) => {
                calls.push('get')
                writeFiles(fdDw, { 'a.txt': 'A' })
            },
        }),
        'by-1to1': (calls) => ({
            fdSrcStorage: `${fdRoot}/src`,
            fdFromStorageTempHash: `${fdRoot}/hash`,
            fdSelfStorage: `${fdRoot}/self`,
            funGetVfpsSrc: async () => {
                calls.push('list')
                return listFiles(`${fdRoot}/src`)
            },
            funProc: async () => calls.push('proc'),
            funRemove: async () => calls.push('remove'),
        }),
        'by-nto1': (calls) => ({
            fdFromStorageTempHash: `${fdRoot}/hash`,
            funGetVfpsSrc: async () => {
                calls.push('list')
                return listFiles(`${fdRoot}/src`)
            },
            funProc: async () => calls.push('proc'),
        }),
    }

    //idle, 供否定斷言之短暫觀察窗: 觸發間隔為2毫秒, 其間若未停止已觸發多次
    let idle = () => new Promise((resolve) => setTimeout(resolve, 60))

    //points, 尚未開始一輪之各時點
    let points = {
        'the tick notice': { trace: (e) => e.type === 'tick' },
        'the begin notice': { trace: (e) => e.type === 'begin' },
        'the start record': { info: (msg) => msg.event === 'compareAndSync' && msg.msg === 'start...' },
    }

    for (let [mode, mk] of Object.entries(modes)) {
        for (let [name, point] of Object.entries(points)) {
            it(`[R] should start no round, call no callback, send no event and touch no folder when cleared in ${name} (${mode})`, async function() {
                writeFiles(`${fdRoot}/src`, { 'a.txt': 'A' })
                let before = readTree(fdRoot)
                let calls = []
                let seen = []
                let types = []
                let infos = []
                let hit = createDeferred()
                let ev = null
                let stop = () => {
                    ev.clear()
                    hit.open()
                }
                ev = WDataSyncer(mode, {
                    timeInterval: 2,
                    ...mk(calls),
                    srLog: {
                        info: (msg) => {
                            infos.push(msg)
                            if (point.info && point.info(msg)) {
                                stop()
                            }
                        },
                        error: () => {},
                    },
                    onTrace: (e) => {
                        types.push(e.type)
                        if (point.trace && point.trace(e)) {
                            stop()
                        }
                    },
                })
                evs.push(ev)
                names.forEach((k) => ev.on(k, () => seen.push(k)))
                await guard(hit.pm, name)
                await idle()
                assert.deepEqual([calls, seen, readTree(fdRoot)], [[], [], before])
                assert.deepEqual(types.at(-1), 'clear')
                assert.deepEqual(types.filter((v) => v === 'clear').length, 1)

                //已清除後不再記錄, 於紀錄內清除者該筆即最後一筆
                assert.equal(infos.length, point.info ? 1 : 0)
            })
        }
    }

    for (let name of Object.keys(points)) {
        it(`[R] should give the state folders back when cleared in ${name}, so that another syncer can use them`, async function() {
            writeFiles(`${fdRoot}/src`, { 'a.txt': 'A' })
            let point = points[name]
            let rec = createRecorder()
            let num = 0
            let isOn = false
            let hit = createDeferred()
            let ev = null
            let stop = () => {
                ev.clear()
                hit.open()
            }

            //第一輪照常(已登記狀態資料夾), 其後才清除
            ev = WDataSyncer('by-1to1', {
                timeInterval: 2,
                ...modes['by-1to1']([]),
                srLog: {
                    info: (msg) => {
                        if (isOn && point.info && point.info(msg)) {
                            stop()
                        }
                    },
                },
                onTrace: (e) => {
                    if (e.type === 'done') {
                        num++
                        isOn = true
                        return
                    }
                    if (isOn && point.trace && point.trace(e)) {
                        stop()
                    }
                },
            })
            evs.push(ev)
            await guard(hit.pm, name)
            let errs = []
            let evNext = WDataSyncer('by-nto1', { timeInterval: 2, ...modes['by-nto1']([]), onTrace: rec.onTrace })
            evs.push(evNext)
            evNext.on('error', (err) => errs.push(err.message))
            let e = await rec.next((e) => e.type === 'done', 'done')
            assert.deepEqual([num, e.ok, errs], [1, true, []])
        })
    }

    //skips, 前一輪仍在執行而略過之各時點
    let skips = {
        'the tick notice': { trace: (e) => e.type === 'tick' && e.locked === true, info: () => false, numInfo: 0 },
        'the skip record': { trace: () => false, info: (msg) => Object.hasOwn(msg, 'numSkip'), numInfo: 1 },
    }
    for (let [name, point] of Object.entries(skips)) {
        it(`[R] should send no warn event when cleared in ${name} while a round is running, and finish that round`, async function() {
            let gate = createDeferred()
            let hit = createDeferred()
            let ended = createDeferred()
            let seen = []
            let infos = []
            let ev = null
            let stop = () => {
                ev.clear()
                hit.open()
            }
            ev = WDataSyncer('by-orm', {
                timeInterval: 2,
                src: {
                    select: async () => {
                        await gate.pm
                        return [{ time: '1' }]
                    },
                },
                tar: { select: async () => [], insert: async () => {} },
                srLog: {
                    info: (msg) => {
                        if (msg.event !== 'compareAndSync') {
                            return
                        }
                        infos.push(msg)
                        if (msg.msg === 'done') {
                            ended.open()
                        }
                        if (point.info(msg)) {
                            stop()
                        }
                    },
                },
                onTrace: (e) => {
                    if (point.trace(e)) {
                        stop()
                    }
                },
            })
            evs.push(ev)
            names.forEach((k) => ev.on(k, () => seen.push(k)))
            await guard(hit.pm, name)
            await idle()
            assert.deepEqual([seen, infos.filter((v) => Object.hasOwn(v, 'numSkip')).length], [[], point.numInfo])
            gate.open()
            await guard(ended.pm, 'the running round')
            assert.deepEqual(seen.slice(0, 1), ['error']) //重讀目標為空而無所新增之列, 執行中之輪仍通報
        })
    }

    it('[R] should notify the clearing only once also when cleared again in that notice', async function() {
        let types = []
        let ev = null
        ev = WDataSyncer('by-orm', {
            timeInterval: 20000,
            src: { select: async () => [] },
            tar: { select: async () => [] },
            onTrace: (e) => {
                types.push(e.type)
                ev.clear()
            },
        })
        ev.clear()
        ev.clear()
        assert.deepEqual(types, ['clear'])
        assert.equal(fs.existsSync(fdRoot), true)
    })

})
