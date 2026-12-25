//syncer_state.test.mjs: WDataSyncer之錯誤通報(R-EVEMIT-01)、一輪未結束之略過與鎖(R-SYNC-LOCK-01)、狀態資料夾之持有(R-FD-OWNER-01)與srLog之隔離(R-SRLOG-01)之測試
//  規則: 同步函數已記錄之每一筆錯誤各發一則error事件(原錯誤)與trace之fail, 先於資料事件; 前一輪未結束之觸發發warn事件而不執行; 鎖之解除不受紀錄函數影響;
//  同一行程內各同步器之狀態資料夾不得相同或互相包含, 持有至clear且執行中之輪結束
//  同步方式: 以onTrace之事件與可手動放行之閘門為同步點, 不以等待毫秒同步
//  each it標註之[R]為對應之規則句, 斷言為該句之翻譯, 非現狀指紋
import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { mock } from 'node:test'
import WDataSyncer from '../src/WDataSyncer.mjs'
import * as kit from '../src/_syncKit.mjs'
import { createRecorder, createDeferred } from './tools/syncerTraceKit.mjs'
import { createFolder, removeFolder, writeFiles, readTree, listFiles, createLog, createTar, runRounds } from './tools/syncFixture.mjs'


describe('syncer_state', function() {

    let fdCwd = process.cwd()
    let fdRoot = ''
    let evs = []
    let idles = []

    //start, 建立同步器並登記, 於該案結束時一律clear
    let start = (...args) => {
        let ev = WDataSyncer(...args)
        evs.push(ev)
        return ev
    }

    beforeEach(function() {
        fdRoot = createFolder('syncer_state')
        process.chdir(fdRoot)
    })

    afterEach(async function() {
        for (let ev of evs) {
            ev.clear()
        }
        evs = []

        //clear不中止執行中之一輪, 其後續寫入以相對路徑進行, 故等其結束才切回工作目錄, 否則會寫到套件根
        for (let idle of idles) {
            await idle()
        }
        idles = []

        mock.restoreAll()
        process.chdir(fdCwd)
        removeFolder(fdRoot)
    })

    let throwIt = (err) => () => {
        throw err
    }

    //mkOrm, 目標a、x, 來源a(已修改)、b: 一輪內有insert、save、del各一列
    let mkOrm = () => {
        let t = createTar([{ id: 'a', v: 1 }, { id: 'x', v: 1 }])
        let src = { select: async () => [{ id: 'a', v: 2 }, { id: 'b', v: 1 }] }
        return { t, src, opt: { src, tar: t.tar, key: 'id' } }
    }

    //mkFile, 來源a(已修改)、b(新增), 快取內有a與c(來源已移除): 一輪內新增、修改、刪除各一檔
    let mkFile = () => {
        writeFiles('./src', { 'a.txt': '2', 'b.txt': '1' })
        writeFiles('./hash', { 'hash.json': JSON.stringify([{ id: 'a.txt', hash: 'old' }, { id: 'c.txt', hash: 'old' }]) })
        return {
            opt: {
                fdSrcStorage: './src',
                fdFromStorageTempHash: './hash',
                fdSelfStorage: './self',
                funGetVfpsSrc: async () => listFiles('./src'),
                funProc: async () => {},
                funRemove: async () => {},
            },
        }
    }

    //mkBuffer, 每輪下載1檔
    let mkBuffer = () => ({
        opt: {
            fdFromStorageTempHists: './hists',
            fdFromStorageTempHistStates: './states',
            fdFromStorageTemp: './temp',
            fdFromStorage: './storage',
            funGetFiles: async (fdDw) => {
                writeFiles(fdDw, { 'a.txt': '1' })
            },
        },
    })

    describe('every recorded error is sent as an error event', function() {

        let boom = new Error('boom')
        let boom2 = new Error('boom2')
        let tarArray = 'invalid tar.select result: must be an array'
        let nm1 = 'opt.fdSrcStorage, opt.fdFromStorageTempHash, opt.fdSelfStorage'

        //evOrm, evFile, 各資料事件之順序(每種之後各有一則change)
        let evs1 = (names) => names.length === 0 ? [] : [...names.flatMap((v) => [v, 'change']), 'change-all']

        //cases: [模式, 名稱, 建立(回傳opt), 錯誤訊息, 資料事件, 是否為原錯誤物件, bErr]
        let cases = [
            ['by-orm', 'src.select rejects', () => {
                let m = mkOrm()
                m.src.select = async () => throwIt(boom)()
                return m.opt
            }, ['boom'], [], [boom], false],
            ['by-orm', 'tar.select rejects', () => {
                let m = mkOrm()
                m.t.faults.select = [throwIt(boom)]
                return m.opt
            }, ['boom'], [], [boom], false],
            ['by-orm', 'tar.select returns an object', () => {
                let m = mkOrm()
                m.t.faults.select = [() => ({})]
                return m.opt
            }, [tarArray], [], [], false],
            ['by-orm', 'insert rejects', () => {
                let m = mkOrm()
                m.t.faults.insert = [throwIt(boom)]
                return m.opt
            }, ['boom'], [], [boom], true],
            ['by-orm', 'save rejects', () => {
                let m = mkOrm()
                m.t.faults.save = [throwIt(boom)]
                return m.opt
            }, ['boom'], ['insert'], [boom], true],
            ['by-orm', 'del rejects', () => {
                let m = mkOrm()
                m.t.faults.del = [throwIt(boom)]
                return m.opt
            }, ['boom'], ['insert', 'save'], [boom], true],
            ['by-orm', 'nothing is written', () => {
                let m = mkOrm()
                m.t.faults.insert = [() => undefined]
                m.t.faults.save = [() => undefined]
                m.t.faults.del = [() => undefined]
                return m.opt
            }, ['failed to insert: some rows are not in the target', 'failed to save: some rows in the target are unchanged', 'failed to delete: some rows are still in the target'], [], [], true],
            ['by-orm', 'save rejects and the target cannot be read again', () => {
                let m = mkOrm()
                m.t.faults.save = [throwIt(boom)]
                m.t.faults.select = [null, throwIt(boom2)]
                return m.opt
            }, ['boom', 'boom2'], ['insert'], [boom, boom2], true],
            ...['by-1to1', 'by-nto1'].flatMap((mode) => [
                [mode, 'a path option is invalid', () => ({ ...mkFile().opt, fdFromStorageTempHash: 5 }), ['invalid opt.fdFromStorageTempHash: must be a non-empty string'], [], [], true],
                [mode, 'the hash folder cannot be created', () => {
                    fs.writeFileSync('./file', 'F')
                    return { ...mkFile().opt, fdFromStorageTempHash: './file' }
                }, ['failed to create fdFromStorageTempHash'], [], [], true],
                [mode, 'the hash cache is not JSON', () => {
                    let m = mkFile()
                    fs.writeFileSync('./hash/hash.json', '{')
                    return m.opt
                }, ['failed to read hash cache'], [], [], true],
                [mode, 'the hash cache is not an array', () => {
                    let m = mkFile()
                    fs.writeFileSync('./hash/hash.json', '{}')
                    return m.opt
                }, ['invalid hash cache content: must be an array'], [], [], true],
                [mode, 'funGetVfpsSrc rejects', () => ({ ...mkFile().opt, funGetVfpsSrc: async () => throwIt(boom)() }), ['boom'], [], [boom], true],
                [mode, 'funGetVfpsSrc returns an empty list', () => ({ ...mkFile().opt, funGetVfpsSrc: async () => [] }), ['invalid funGetVfpsSrc result: must have at least one file unless opt.allowEmptySource is true'], [], [], true],
                [mode, 'two files have the same name', () => ({ ...mkFile().opt, funGetVfpsSrc: async () => [...listFiles('./src'), ...listFiles('./src')] }), [/ltdtNew/], [], [], true],
            ]),
            ['by-1to1', 'fdSrcStorage does not exist', () => ({ ...mkFile().opt, fdSrcStorage: './none' }), ['invalid opt.fdSrcStorage: must be an existing directory'], [], [], true],
            ['by-1to1', 'folders overlap', () => ({ ...mkFile().opt, fdSelfStorage: './src' }), [`invalid ${nm1}: must not be the same or contain one another`], [], [], true],
            ['by-1to1', 'adding fails', () => ({
                ...mkFile().opt,
                funProc: async (v, kind) => {
                    if (kind === 'add') {
                        throw boom
                    }
                },
            }), ['boom'], ['modify', 'remove'], [boom], true],
            ['by-1to1', 'modifying and removing fail', () => ({
                ...mkFile().opt,
                funProc: async (v, kind) => {
                    if (kind === 'modify') {
                        throw boom
                    }
                },
                funRemove: async () => throwIt(boom2)(),
            }), ['boom', 'boom2'], ['add'], [boom, boom2], true],
            ['by-1to1', 'funRemove is not a function', () => ({ ...mkFile().opt, funRemove: null }), ['funRemove is not a function'], ['add', 'modify'], [], true],
            ['by-nto1', 'funProc rejects', () => ({ ...mkFile().opt, funProc: async () => throwIt(boom)() }), ['boom'], [], [boom], true],
            ['by-buffer', 'a path option is invalid', () => ({ ...mkBuffer().opt, fdFromStorage: 5 }), ['invalid opt.fdFromStorage: must be a non-empty string'], [], [], false],
            ['by-buffer', 'funGetFiles rejects', () => ({ ...mkBuffer().opt, funGetFiles: async () => throwIt(boom)() }), ['boom'], [], [boom], false],
            ['by-buffer', 'no file is downloaded', () => {
                writeFiles('./storage', { 'a.txt': '1' })
                return { ...mkBuffer().opt, funGetFiles: async () => {} }
            }, ['invalid download result: must have at least one file unless opt.allowEmptySource is true'], [], [], false],
            ['by-buffer', 'funSyncStorage rejects', () => ({ ...mkBuffer().opt, funSyncStorage: async () => throwIt(boom)() }), ['boom'], [], [boom], false],
        ]

        for (let [mode, name, mk, msgs, names, origs, bErr] of cases) {
            it(`[R] ${mode}: ${name}`, async function() {
                let { log, seq, traces, dones, errors } = await runRounds(mode, mk())
                let eq = (m, p) => p instanceof RegExp ? assert.match(m, p) : assert.equal(m, p)

                //每筆錯誤恰一則紀錄、一則trace之fail與一則error事件, 事件為原錯誤物件
                let fails = traces.filter((v) => v.type === 'fail')
                assert.deepEqual([log.errors.length, fails.length, errors.length], [msgs.length, msgs.length, msgs.length])
                msgs.forEach((p, i) => {
                    eq(errors[i].message, p)
                    eq(log.errors[i].msg, p)
                    eq(fails[i].msg, p)
                    assert.equal(errors[i] instanceof Error, true)
                })
                origs.forEach((err, i) => assert.equal(errors[i], err))

                //先通報錯誤, 再發資料事件, 只列成功者
                assert.deepEqual(seq.map((v) => v.name), [...msgs.map(() => 'error'), ...evs1(names)])
                assert.deepEqual([dones[0].ok, dones[0].bErr], [false, bErr])

                //errs為內部欄位, 不得出現於事件資料
                for (let v of seq.filter((v) => v.name !== 'error')) {
                    assert.equal('errs' in v.args[0], false)
                }
            })
        }

        it('[R] should only log a failed funPreEnd', async function() {
            let { log, errors, dones } = await runRounds('by-1to1', { ...mkFile().opt, funPreEnd: async () => throwIt(boom)() })
            assert.deepEqual([log.errors.map((v) => v.event), errors, dones[0].ok, dones[0].bErr], [['proc-call-funPreEnd'], [], true, false])
        })

        it('[R] should only log a history folder that cannot be deleted', async function() {
            let ori = fs.rmSync
            let hit = 0
            fs.mkdirSync('./hists/00000000000000000000', { recursive: true })
            mock.method(fs, 'rmSync', function(...args) {
                if (String(args[0]).includes('00000000000000000000')) {
                    hit++
                    throw Object.assign(new Error('EPERM: denied'), { code: 'EPERM' })
                }
                return ori.apply(this, args)
            })
            let { log, errors, dones } = await runRounds('by-buffer', mkBuffer().opt)
            assert.equal(hit > 0, true)
            assert.deepEqual(log.errors, [{ event: 'proc-numKeep-fromStorageTempHists', name: '00000000000000000000', msg: 'failed to delete history folder', code: 'EPERM' }])
            assert.deepEqual([errors, dones[0].ok], [[], true])
        })

    })

    describe('a round still running', function() {

        //mkStuck, 第1、2輪之src.select由gates放行
        let mkStuck = (onWarn) => {
            let gates = [createDeferred(), createDeferred()]
            let n = 0
            let log = createLog()
            let rec = createRecorder()
            let times = []
            let warns = []
            let errors = []
            let ev = start('by-orm', {
                src: {
                    select: async () => {
                        let gate = gates[n]
                        n++
                        await (gate ? gate.pm : null)
                        return []
                    },
                },
                tar: createTar([]).tar,
                key: 'id',
                timeInterval: 5,
                srLog: log.srLog,
                onTrace: (e) => {
                    times.push({ type: e.type, locked: e.locked, t: Date.now() })
                    rec.onTrace(e)
                },
            })
            ev.on('warn', (msg) => {
                warns.push({ msg, t: Date.now(), times: [...times] })
                if (onWarn) {
                    return onWarn(msg)
                }
            })
            ev.on('error', (err) => {
                errors.push(err)
            })
            return { gates, log, rec, warns, errors, ev, nSelect: () => n }
        }
        let isLocked = (e) => e.type === 'tick' && e.locked

        it('[R] should send one warn event for each skipped trigger, and count again from 1 in the next round', async function() {
            let { gates, log, rec, warns, errors, nSelect } = mkStuck()
            for (let i = 0; i < 3; i++) {
                await rec.next(isLocked, 'locked tick')
            }
            assert.deepEqual(warns.map((v) => v.msg.numSkip), [1, 2, 3])
            assert.equal(nSelect(), 1)

            gates[0].open()
            await rec.next((e) => e.type === 'done', 'done')
            let num = warns.length
            await rec.next(isLocked, 'locked tick in round 2')
            assert.equal(nSelect(), 2)
            gates[1].open()
            await rec.next((e) => e.type === 'done' && e.round === 2, 'done 2')
            await rec.next((e) => e.type === 'done' && e.round === 3, 'done 3')

            assert.deepEqual([warns[num].msg.round, warns[num].msg.numSkip], [2, 1])
            assert.deepEqual(errors, [])
            for (let { msg, t, times } of warns) {
                assert.deepEqual(msg, { event: 'compareAndSync', msg: 'previous round is still running, skip', round: msg.round, numSkip: msg.numSkip, timeRun: msg.timeRun })

                //timeRun, 該輪開始至此次觸發之毫秒數: 介於[開始後至觸發]與[開始該輪之觸發至收到事件]之間
                let iBegin = times.findLastIndex((v) => v.type === 'begin')
                assert.equal(msg.timeRun >= times.at(-1).t - times[iBegin].t, true)
                assert.equal(msg.timeRun <= t - times[iBegin - 1].t, true)

                //以同一物件交srLog.info
                assert.equal(log.infos.filter((v) => v === msg).length, 1)
            }
        })

        for (let [name, fun] of [
            ['throws', (err) => {
                throw err
            }],
            ['rejects', async (err) => {
                throw err
            }],
        ]) {
            it(`[R] should report a warn listener that ${name}, without failing the running round`, async function() {
                let boom = new Error('listener password=abc')
                let { gates, log, rec, errors } = mkStuck((msg) => msg.round === 1 && msg.numSkip === 1 ? fun(boom) : null)
                await rec.next(isLocked, 'locked tick')
                await rec.next(isLocked, 'locked tick')
                assert.equal(errors.length, 1)
                assert.equal(errors[0], boom)
                assert.deepEqual(log.errors, [{ event: 'compareAndSync', msg: 'listener password=***' }])
                gates[0].open()
                let done = await rec.next((e) => e.type === 'done', 'done')
                assert.equal(done.ok, true)
                assert.equal(rec.events.some((e) => e.type === 'fail'), false)
            })
        }

        it('[R] should report an error listener that throws on such an error by a fixed label only', async function() {
            let realError = console.error
            let outs = []
            console.error = (...args) => {
                outs.push(args)
            }
            try {
                let fail = () => {
                    throw new Error('listener password=abc')
                }
                let { gates, rec, ev } = mkStuck((msg) => msg.round === 1 && msg.numSkip === 1 ? fail() : null)
                ev.on('error', fail)
                await rec.next(isLocked, 'locked tick')
                await rec.next(isLocked, 'locked tick')
                gates[0].open()
                await rec.next((e) => e.type === 'done', 'done')
                assert.deepEqual(outs, [['[wsemi w-data-syncer] listener threw', { errType: 'Error' }]])
            }
            finally {
                console.error = realError
            }
        })

    })

    describe('srLog that fails', function() {

        let kinds = {
            'throws': (name) => {
                throw new Error(`srLog.${name}`)
            },
            'rejects': async (name) => {
                throw new Error(`srLog.${name}`)
            },
        }

        //modes, 各模式之opt, 每輪皆有一筆錯誤紀錄(使srLog.error亦被呼叫)
        let modes = {
            'by-orm': () => {
                let m = mkOrm()
                m.t.faults.del = [1, 2, 3].map(() => () => undefined)
                return m.opt
            },
            'by-1to1': () => ({ ...mkFile().opt, funRemove: async () => throwIt(new Error('boom'))() }),
            'by-nto1': () => ({ ...mkFile().opt, funProc: async () => throwIt(new Error('boom'))() }),
            'by-buffer': () => ({ ...mkBuffer().opt, funSyncStorage: async () => throwIt(new Error('boom'))() }),
        }

        for (let [kind, fail] of Object.entries(kinds)) {
            for (let [mode, mk] of Object.entries(modes)) {
                it(`[R] should keep syncing when every srLog call ${kind} (${mode})`, async function() {
                    let nInfo = 0
                    let nError = 0
                    let srLog = {
                        info: () => {
                            nInfo++
                            return fail('info')
                        },
                        error: () => {
                            nError++
                            return fail('error')
                        },
                    }
                    let unhandled = []
                    let onUnhandled = (err) => unhandled.push(err)
                    process.on('unhandledRejection', onUnhandled)
                    try {
                        let { errors, dones } = await runRounds(mode, { ...mk(), srLog }, { rounds: 3 })
                        await new Promise((resolve) => setImmediate(resolve))
                        assert.deepEqual([errors.length, dones.map((v) => v.ok)], [3, [false, false, false]])
                        assert.equal(errors.some((err) => err.message.startsWith('srLog')), false)
                        assert.deepEqual([nError, nInfo > 9], [3, true])
                        assert.deepEqual(unhandled, [])
                    }
                    finally {
                        process.off('unhandledRejection', onUnhandled)
                    }
                })
            }
        }

        it('[R] should unlock before writing the done record', async function() {
            let rec = createRecorder()
            let n = 0
            start('by-orm', {
                src: { select: async () => [] },
                tar: createTar([]).tar,
                key: 'id',
                timeInterval: 5,
                srLog: {
                    info: (msg) => {
                        if (msg.msg === 'done' && msg.event === 'compareAndSync') {
                            n++
                            throw new Error('log')
                        }
                    },
                    error: () => {},
                },
                onTrace: rec.onTrace,
            })
            await rec.next((e) => e.type === 'done' && e.round === 3, 'round 3')
            assert.equal(n, 3)
            assert.equal(rec.events.some((e) => e.type === 'tick' && e.locked), false)
        })

    })

    describe('state folders belong to one syncer', function() {

        let msgOwn = 'state folders are in use by another syncer in this process'

        //mkSyncer, 建立同步器並收集其各輪結果; 每輪結束時之錯誤數記於done
        let mkSyncer = (mode, opt) => {
            let rec = createRecorder()
            let errors = []

            //running, 執行中之一輪, 由srLog之紀錄得知(onTrace於clear後不再通知, 紀錄照常)
            let running = null
            let srLog = {
                info: (m) => {
                    if (m.event === 'compareAndSync' && m.msg === 'start...') {
                        running = createDeferred()
                    }
                    if (m.event === 'compareAndSync' && m.msg === 'done') {
                        running.open()
                        running = null
                    }
                },
                error: () => {},
            }
            idles.push(() => running ? running.pm : null)

            let ev = start(mode, { timeInterval: 5, srLog, ...opt, onTrace: rec.onTrace })
            ev.on('error', (err) => {
                errors.push(err.message)
            })
            let done = (ok) => rec.next((e) => e.type === 'done' && e.ok === ok, `${mode} done ok:${ok}`)
            return { ev, rec, errors, done }
        }

        //mkSide, by-1to1之一方: 來源為name檔一個, 記錄其使用端函數之呼叫
        let mkSide = (name, part = {}) => {
            writeFiles(`./src${name}`, { [`${name}.txt`]: name })
            let calls = []
            let opt = {
                fdSrcStorage: `./src${name}`,
                funGetVfpsSrc: async () => {
                    calls.push('list')
                    return listFiles(`./src${name}`)
                },
                funProc: async ({ fn, fpSrc, fpTar }, kind) => {
                    calls.push(`${kind}:${fn}`)
                    fs.copyFileSync(fpSrc, fpTar)
                },
                funRemove: async ({ fn, fpTar }, kind) => {
                    calls.push(`${kind}:${fn}`)
                    fs.rmSync(fpTar, { force: true })
                },
                ...part,
            }
            return { calls, opt }
        }

        it('[R] should fail every round of the later syncer when both use the default folders, and start it after the first is cleared', async function() {
            let a = mkSide('A')
            let b = mkSide('B')
            let sa = mkSyncer('by-1to1', a.opt)
            await sa.done(true)
            let sb = mkSyncer('by-1to1', b.opt)
            await sb.done(false)
            await sb.done(false)
            await sa.done(true)
            assert.deepEqual([sb.errors.length >= 2, new Set(sb.errors), b.calls], [true, new Set([msgOwn]), []])
            assert.deepEqual([sa.errors, readTree('./_selfStorage')], [[], [['A.txt', 'A']]])
            assert.equal(a.calls.some((v) => v.startsWith('remove')), false)

            //先到者於閒置中clear即釋放
            await sa.done(true)
            sa.ev.clear()
            sb.rec.skip()
            let r = await sb.rec.next((e) => e.type === 'done', 'next round')
            assert.equal(r.ok, true)
            assert.equal(b.calls[0], 'list')
        })

        it('[R] should release only after the running round ends when cleared in the middle of a round', async function() {
            let gate = createDeferred()
            let inside = createDeferred()
            let a = mkSide('A')
            let bRunning = true
            let sa = mkSyncer('by-1to1', {
                ...a.opt,
                funGetVfpsSrc: async () => {
                    inside.open()
                    await gate.pm
                    bRunning = false
                    return listFiles('./srcA')
                },
            })
            await inside.pm
            sa.ev.clear()
            let b = mkSide('B')
            let seen = []
            let sb = mkSyncer('by-1to1', {
                ...b.opt,
                funGetVfpsSrc: async () => {
                    seen.push(bRunning)
                    return listFiles('./srcB')
                },
            })
            try {
                await sb.done(false)
                await sb.done(false)
                assert.deepEqual([seen, sb.errors.length >= 2], [[], true])
            }
            finally {
                gate.open()
            }
            await sb.done(true)
            assert.deepEqual([seen[0], new Set(sb.errors)], [false, new Set([msgOwn])])
        })

        for (let [name, mk] of [
            ['a relative path', () => './hash'],
            ['another relative path', () => './srcA/../hash'],
            ['an absolute path', () => path.resolve('./hash')],
            ['a trailing separator', () => './hash/'],
            ['a link', () => {
                fs.symlinkSync(path.resolve('./hash'), './link', 'junction')
                return './link'
            }],
        ]) {
            for (let mode of ['by-1to1', 'by-nto1']) {
                it(`[R] should recognize the same folder given as ${name} (${mode})`, async function() {
                    fs.mkdirSync('./hash')
                    let sa = mkSyncer('by-1to1', mkSide('A', { fdFromStorageTempHash: './hash', fdSelfStorage: './selfA' }).opt)
                    await sa.done(true)
                    let b = mkSide('B', { fdFromStorageTempHash: mk(), fdSelfStorage: './selfB' })
                    let sb = mkSyncer(mode, b.opt)
                    await sb.done(false)
                    assert.deepEqual([sb.errors, b.calls], [[msgOwn], []])
                })
            }
        }

        it('[R] should compare absolute paths when the real path cannot be read', function() {
            let owners = [kit.genFolderOwner(), kit.genFolderOwner(), kit.genFolderOwner()]
            let m = mock.method(fs.realpathSync, 'native', () => {
                throw Object.assign(new Error('no permission'), { code: 'EACCES' })
            })
            try {
                owners[0].own(['./hashA'])
                owners[1].own(['./hashB'])
                assert.throws(() => owners[2].own([path.resolve('./hashA')]), { message: msgOwn })
            }
            finally {
                m.mock.restore()
                owners.forEach((v) => v.release())
            }
        })

        for (let [name, fdB] of [
            ['inside the temporary folder of another one', './A/temp/B/storage'],
            ['containing the folders of another one', './A'],
            ['inside the storage of another one through a link', './link/B'],
        ]) {
            it(`[R] should fail the later by-buffer whose storage is ${name}, and keep the files of both`, async function() {
                writeFiles('./A', { 'keep.txt': 'K' })
                fs.mkdirSync('./A/storage')
                fs.symlinkSync(path.resolve('./A/storage'), './link', 'junction')
                let sa = mkSyncer('by-buffer', {
                    ...mkBuffer().opt,
                    fdFromStorageTempHists: './A/hists',
                    fdFromStorageTempHistStates: './A/states',
                    fdFromStorageTemp: './A/temp',
                    fdFromStorage: './A/storage',
                })
                await sa.done(true)
                let calls = []
                let sb = mkSyncer('by-buffer', { ...mkBuffer().opt, fdFromStorage: fdB, funGetFiles: async () => calls.push('get') })
                await sb.done(false)
                await sa.done(true)
                await sb.done(false)
                assert.deepEqual([new Set(sb.errors), calls, sa.errors], [new Set([msgOwn]), [], []])
                assert.deepEqual([fs.readFileSync('./A/keep.txt', 'utf8'), fs.readFileSync('./A/storage/a.txt', 'utf8')], ['K', '1'])
                fs.rmSync('./link')
            })
        }

        it('[R] should allow folders side by side whose names start alike', function() {
            let owners = [kit.genFolderOwner(), kit.genFolderOwner()]
            try {
                owners[0].own(['./data', './x/hash'])
                owners[1].own(['./data2', './dat', './x/hash.old'])
            }
            finally {
                owners.forEach((v) => v.release())
            }
        })

        it('[R] should compare absolute paths for containing as well when the real path cannot be read, without refusing folders side by side', function() {
            let owners = [kit.genFolderOwner(), kit.genFolderOwner(), kit.genFolderOwner()]
            mock.method(fs.realpathSync, 'native', () => {
                throw Object.assign(new Error('no permission'), { code: 'EACCES' })
            })
            try {
                owners[0].own(['./data/hash'])
                owners[1].own(['./data/hash2'])
                assert.throws(() => owners[2].own(['./data/hash/sub']), { message: msgOwn })
                assert.throws(() => owners[2].own(['./data']), { message: msgOwn })
            }
            finally {
                owners.forEach((v) => v.release())
            }
        })

        it('[R] should not release the folders of others', async function() {
            let sa = mkSyncer('by-1to1', mkSide('A', { fdFromStorageTempHash: './hashA', fdSelfStorage: './self' }).opt)
            let sb = mkSyncer('by-1to1', mkSide('B', { fdFromStorageTempHash: './hashB', fdSelfStorage: './self' }).opt)
            await sa.done(true)
            await sb.done(true)
            sb.ev.clear()
            let sc = mkSyncer('by-1to1', mkSide('C', { fdFromStorageTempHash: './hashA', fdSelfStorage: './self' }).opt)
            await sc.done(false)
            assert.deepEqual(sc.errors, [msgOwn])
        })

        it('[R] should compare absolute paths when the real path cannot be read, and register nothing when any folder is refused', function() {
            let a = kit.genFolderOwner()
            let b = kit.genFolderOwner()
            try {
                a.own(['./not-exist-1'])
                assert.throws(() => b.own(['./not-exist-2', path.resolve('./not-exist-1')]), { message: msgOwn })
                a.own(['./not-exist-1', './not-exist-2']) //乙被拒時未登記任何一個, 甲可登記; 甲自己已登記者可重複登記
                a.release()
                b.own(['./not-exist-1', './not-exist-2'])
            }
            finally {
                a.release()
                b.release()
            }
        })

        it('[R] should allow sharing fdSelfStorage only', async function() {
            let sa = mkSyncer('by-1to1', mkSide('A', { fdFromStorageTempHash: './hashA', fdSelfStorage: './self' }).opt)
            let sb = mkSyncer('by-1to1', mkSide('B', { fdFromStorageTempHash: './hashB', fdSelfStorage: './self' }).opt)
            for (let i = 0; i < 2; i++) {
                await sa.done(true)
                await sb.done(true)
            }
            assert.deepEqual([sa.errors, sb.errors, readTree('./self')], [[], [], [['A.txt', 'A'], ['B.txt', 'B']]])
        })

        it('[R] should allow a by-1to1 to read the storage of a by-buffer', async function() {
            let sa = mkSyncer('by-buffer', mkBuffer().opt)
            await sa.done(true)
            let calls = []
            let sb = mkSyncer('by-1to1', {
                fdSrcStorage: './storage',
                fdFromStorageTempHash: './hash',
                fdSelfStorage: './self',
                funGetVfpsSrc: async () => listFiles('./storage'),
                funProc: async ({ fn }) => {
                    calls.push(fn)
                },
                funRemove: async () => {},
            })
            await sb.done(true)
            await sa.done(true)
            assert.deepEqual([sa.errors, sb.errors, calls], [[], [], ['a.txt']])
        })

        for (let key of ['fdFromStorageTempHists', 'fdFromStorageTempHistStates', 'fdFromStorageTemp', 'fdFromStorage', 'fdFromStorageHash']) {
            it(`[R] should fail the later by-buffer whose ${key} is used by another one, registering none of its other folders`, async function() {
                let fds = (s) => ({
                    fdFromStorageTempHists: `./${s}/hists`,
                    fdFromStorageTempHistStates: `./${s}/states`,
                    fdFromStorageTemp: `./${s}/temp`,
                    fdFromStorage: `./${s}/storage`,
                    fdFromStorageHash: `./${s}/hash`,
                    useStorageHash: true,
                })
                let mkOpt = (s, part, calls = []) => ({
                    ...fds(s),
                    funGetFiles: async (fdDw) => {
                        calls.push(s)
                        writeFiles(fdDw, { [`${s}.txt`]: s })
                    },
                    ...part,
                })

                //以另一種用途之鍵交叉使用甲之儲存區
                let sa = mkSyncer('by-buffer', mkOpt('A'))
                await sa.done(true)
                let calls = []
                let sb = mkSyncer('by-buffer', mkOpt('B', { [key]: './A/storage' }, calls))
                await sb.done(false)
                await sb.done(false)
                assert.deepEqual([new Set(sb.errors), calls], [new Set([msgOwn]), []])
                assert.deepEqual(readTree('./A/storage'), [['A.txt', 'A']])

                //甲之各資料夾皆已登記
                let sc = mkSyncer('by-buffer', mkOpt('C', { [key]: fds('A')[key] }, calls))
                await sc.done(false)
                assert.deepEqual([new Set(sc.errors), calls], [new Set([msgOwn]), []])

                //乙未登記任何資料夾, 仍可由他者使用
                sb.ev.clear()
                sc.ev.clear()
                let sd = mkSyncer('by-buffer', mkOpt('D', { ...fds('B') }))
                await sd.done(true)
                assert.deepEqual([sa.errors, sd.errors], [[], []])
            })
        }

    })

})
