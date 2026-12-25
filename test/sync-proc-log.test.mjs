//sync-proc-log.test.mjs: 各同步函數之proc起訖日誌與使用端回呼之呼叫形狀 (規則帳本R-SRLOG-01、R-USERFUN-01)
//  規則: 日誌事件名與欄位不變(event、msg、time、timeSpent), time為now2str()之字串, timeSpent為整秒數加's';
//        by-1to1之fdSrcStorage不存在時記錄固定訊息(不帶路徑)並回{ b: false, bErr: true, errs }; 使用端回呼之呼叫引數與等待完成之順序固定
//  以node:test之mock.timers凍結Date, 使時間欄與耗時可決定性斷言(只mock Date, setTimeout維持真實)
import assert from 'assert'
import fs from 'fs'
import { mock } from 'node:test'
import filter from 'lodash-es/filter.js'
import sortBy from 'lodash-es/sortBy.js'
import now2str from 'wsemi/src/now2str.mjs'
import fsTreeFolder from 'wsemi/src/fsTreeFolder.mjs'
import fsDeleteFolder from 'wsemi/src/fsDeleteFolder.mjs'
import syncBy1To1 from '../src/syncBy1To1.mjs'
import syncByNTo1 from '../src/syncByNTo1.mjs'
import syncByBuffer from '../src/syncByBuffer.mjs'
import { secSince } from '../src/_syncKit.mjs'


describe('sync-proc-log', function() {

    let fdRoot = './test/_tmp/sync-proc-log'
    let t0 = new Date(2026, 11, 22, 3, 4, 5, 0).getTime()
    let rgTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/

    beforeEach(function() {
        fsDeleteFolder(fdRoot)
        fs.mkdirSync(fdRoot, { recursive: true })
    })

    afterEach(function() {
        mock.timers.reset()
    })

    after(function() {
        fsDeleteFolder(fdRoot)
    })

    let mkLog = (order) => {
        let info = []
        let errors = []
        return {
            info,
            errors,
            srLog: {
                info: (e) => {
                    info.push(e)
                    if (order) {
                        order.push(`info:${e.event}:${e.msg}`)
                    }
                },
                error: (e) => {
                    errors.push(e)
                },
            },
        }
    }

    let delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

    //mk1, by-1to1/by-nto1之夾具: 來源夾(a.txt、b.txt)、目標夾、hash夾
    let mk1 = (id, mode, order) => {
        let fdBase = `${fdRoot}/${id}`
        let fdSrc = `${fdBase}/src`
        let fdTar = `${fdBase}/tar`
        let fdHash = `${fdBase}/hash`
        fs.mkdirSync(fdSrc, { recursive: true })
        fs.writeFileSync(`${fdSrc}/a.txt`, 'A1', 'utf8')
        fs.writeFileSync(`${fdSrc}/b.txt`, 'B1', 'utf8')
        let lg = mkLog(order)
        let base = {
            fdFromStorageTempHash: fdHash,
            funGetVfpsSrc: async () => {
                return sortBy(filter(fsTreeFolder(fdSrc, { levelLimit: 1 }), { isFolder: false }), 'name')
            },
            srLog: lg.srLog,
        }
        if (mode === 'by-1to1') {
            base = { ...base, fdSrcStorage: fdSrc, fdSelfStorage: fdTar }
        }
        let run = (extra = {}) => {
            let opt = { ...base, ...extra }
            return mode === 'by-1to1' ? syncBy1To1(opt) : syncByNTo1(opt)
        }
        return { fdSrc, fdTar, fdHash, lg, run }
    }

    //-------------------------------------------------------------------------

    describe('secSince: the whole seconds since a start time', function() {

        it('should give 0 for no time, floor the seconds, and give 2 at exactly 2000 ms', function() {
            mock.timers.enable({ apis: ['Date'], now: t0 })
            let ts = Date.now()
            assert.strict.deepStrictEqual(secSince(ts), 0)
            mock.timers.tick(999)
            assert.strict.deepStrictEqual(secSince(ts), 0)
            mock.timers.tick(1)
            assert.strict.deepStrictEqual(secSince(ts), 1)
            mock.timers.tick(999)
            assert.strict.deepStrictEqual(secSince(ts), 1)
            mock.timers.tick(1)
            assert.strict.deepStrictEqual(secSince(ts), 2)
            mock.timers.tick(999)
            assert.strict.deepStrictEqual(secSince(ts), 2)
        })

    })

    //-------------------------------------------------------------------------

    describe('the proc start and done records', function() {

        //[R] 起: { event: 'proc', msg: 'start...', time: now2str() }; 訖: { event: 'proc', msg: 'done', time: now2str(), timeSpent: `${整秒數}s` }
        let check = (info, tStart, tEnd, sec) => {
            let starts = filter(info, { event: 'proc', msg: 'start...' })
            let dones = filter(info, { event: 'proc', msg: 'done' })
            assert.strict.deepStrictEqual(starts, [{ event: 'proc', msg: 'start...', time: tStart }])
            assert.strict.deepStrictEqual(dones, [{ event: 'proc', msg: 'done', time: tEnd, timeSpent: `${sec}s` }])
            assert.strict.deepStrictEqual(rgTime.test(tStart), true)
            assert.strict.deepStrictEqual(rgTime.test(tEnd), true)
        }

        for (let mode of ['by-1to1', 'by-nto1']) {

            it(`${mode}: should record the start and the done with the time and the whole seconds spent`, async function() {
                mock.timers.enable({ apis: ['Date'], now: t0 })
                let tStart = now2str()
                let k = mk1(mode, mode)
                let r = await k.run({
                    funGetVfpsSrc: async () => {
                        mock.timers.tick(2500)
                        return sortBy(filter(fsTreeFolder(k.fdSrc, { levelLimit: 1 }), { isFolder: false }), 'name')
                    },
                    funProc: async () => {},
                })
                let tEnd = now2str()
                assert.strict.deepStrictEqual(r.b, true)
                assert.strict.deepStrictEqual(tStart !== tEnd, true)
                check(k.lg.info, tStart, tEnd, 2)
            })

        }

        it('by-buffer: should record the start and the done with the time and the whole seconds spent', async function() {
            mock.timers.enable({ apis: ['Date'], now: t0 })
            let tStart = now2str()
            let lg = mkLog()
            let r = await syncByBuffer(async (fdDw) => {
                mock.timers.tick(2500)
                fs.writeFileSync(`${fdDw}/a.txt`, 'A1', 'utf8')
                return []
            }, {
                fdFromStorageTempHists: `${fdRoot}/hists`,
                fdFromStorageTempHistStates: `${fdRoot}/states`,
                fdFromStorageTemp: `${fdRoot}/temp`,
                fdFromStorage: `${fdRoot}/storage`,
                srLog: lg.srLog,
            })
            let tEnd = now2str()
            assert.strict.deepStrictEqual(r.b, true)
            assert.strict.deepStrictEqual(tStart !== tEnd, true)
            check(lg.info, tStart, tEnd, 2)
        })

    })

    //-------------------------------------------------------------------------

    describe('by-1to1: fdSrcStorage that is not a folder', function() {

        it('should record the fixed message without the path, return b false and bErr true with the error, and call no callback', async function() {
            let k = mk1('nosrc', 'by-1to1')
            let calls = []
            let fdNo = `${fdRoot}/nosrc/not-exist`
            let r = await k.run({
                fdSrcStorage: fdNo,
                funProc: async () => {
                    calls.push('funProc')
                },
                funRemove: async () => {
                    calls.push('funRemove')
                },
                funPreEnd: async () => {
                    calls.push('funPreEnd')
                },
            })
            let msg = 'invalid opt.fdSrcStorage: must be an existing directory'
            assert.strict.deepStrictEqual(r, { b: false, bErr: true, errs: r.errs })
            assert.strict.deepStrictEqual(r.errs.map((e) => e.message), [msg])
            assert.strict.deepStrictEqual(k.lg.errors, [{ event: 'proc', msg }])
            assert.strict.deepStrictEqual(calls, [])
        })

    })

    //-------------------------------------------------------------------------

    describe('by-1to1: the callbacks are called with fixed arguments and each call is awaited before the next record', function() {

        it('should give funProc the file object and "add" / "modify", funRemove the object with an empty fpSrc and "remove"', async function() {
            let k = mk1('args', 'by-1to1')
            let calls = []
            let rec = (name) => async (...args) => {
                calls.push({ name, args })
            }

            //第1輪: 新增a.txt、b.txt
            await k.run({ funProc: rec('funProc'), funRemove: rec('funRemove') })
            assert.strict.deepStrictEqual(calls, [
                { name: 'funProc', args: [{ fn: 'a.txt', fpSrc: `${k.fdSrc}/a.txt`, fpTar: `${k.fdTar}/a.txt` }, 'add'] },
                { name: 'funProc', args: [{ fn: 'b.txt', fpSrc: `${k.fdSrc}/b.txt`, fpTar: `${k.fdTar}/b.txt` }, 'add'] },
            ])

            //第2輪: 修改a.txt、刪除b.txt
            calls.length = 0
            fs.writeFileSync(`${k.fdSrc}/a.txt`, 'A2', 'utf8')
            fs.unlinkSync(`${k.fdSrc}/b.txt`)
            await k.run({ funProc: rec('funProc'), funRemove: rec('funRemove') })
            assert.strict.deepStrictEqual(calls, [
                { name: 'funProc', args: [{ fn: 'a.txt', fpSrc: `${k.fdSrc}/a.txt`, fpTar: `${k.fdTar}/a.txt` }, 'modify'] },
                { name: 'funRemove', args: [{ fn: 'b.txt', fpSrc: '', fpTar: `${k.fdTar}/b.txt` }, 'remove'] },
            ])
        })

        it('should wait for an async funProc (add, modify), funRemove and funPreEnd before it records their done', async function() {
            let order = []
            let k = mk1('await', 'by-1to1', order)
            let slow = (name) => async (v) => {
                await delay(30)
                order.push(`end:${name}:${v && v.fn ? v.fn : ''}`)
            }

            //第1輪: add 與 funPreEnd
            await k.run({ funProc: slow('funProc'), funRemove: slow('funRemove'), funPreEnd: slow('funPreEnd') })
            let iAddEnd = order.indexOf('end:funProc:a.txt')
            let iAddDone = order.indexOf('info:proc-add-call-funProc:done')
            assert.strict.deepStrictEqual(iAddEnd >= 0 && iAddEnd < iAddDone, true)
            let iPreEnd = order.indexOf('end:funPreEnd:')
            let iPreDone = order.indexOf('info:proc-call-funPreEnd:done')
            assert.strict.deepStrictEqual(iPreEnd >= 0 && iPreEnd < iPreDone, true)

            //第2輪: modify 與 remove
            order.length = 0
            fs.writeFileSync(`${k.fdSrc}/a.txt`, 'A2', 'utf8')
            fs.unlinkSync(`${k.fdSrc}/b.txt`)
            await k.run({ funProc: slow('funProc'), funRemove: slow('funRemove'), funPreEnd: slow('funPreEnd') })
            let iModEnd = order.indexOf('end:funProc:a.txt')
            let iModDone = order.indexOf('info:proc-modify-call-funProc:done')
            assert.strict.deepStrictEqual(iModEnd >= 0 && iModEnd < iModDone, true)
            let iRmEnd = order.indexOf('end:funRemove:b.txt')
            let iRmDone = order.indexOf('info:proc-remove-call-funRemove:done')
            assert.strict.deepStrictEqual(iRmEnd >= 0 && iRmEnd < iRmDone, true)
        })

        it('should record "funProc is not a function" for a funProc that is not a function at the modify site', async function() {
            let k = mk1('nofun', 'by-1to1')
            await k.run({ funProc: async () => {} })
            fs.writeFileSync(`${k.fdSrc}/a.txt`, 'A2', 'utf8')
            let r = await k.run({ funProc: 'x' })
            assert.strict.deepStrictEqual(r.bErr, true)
            assert.strict.deepStrictEqual(k.lg.errors, [{ event: 'proc', msg: 'funProc is not a function' }])
        })

    })

})
