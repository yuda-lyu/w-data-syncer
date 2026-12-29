//sync-userfun.test.mjs: 使用端回呼之安全呼叫 [P3] (規則帳本R-USERFUN-01)
//  規則: 套件呼叫使用端回呼(funProc、funRemove、funPreEnd等)時, 回呼回傳非Promise之值(同步函數)、回傳Promise、回傳非原生thenable、
//  同步拋錯、非同步拒絕、非原生thenable拒絕, 皆得到該站既定之處置(記錄錯誤事件、設定錯誤旗標等), 不得因回傳值無.catch而拋TypeError使整輪失敗,
//  同步拋錯亦不得繞過該站之錯誤處置
//  站點表(各站以六種回呼寫法逐一測):
//    by-1to1: funProc(add)、funProc(modify)、funRemove、funPreEnd(有異動與無異動兩條路徑)
//    by-nto1: funProc
//    其餘以await呼叫之站點(funGetVfpsSrc、funGetFiles、funProcGetFilesBefore、funProcGetFilesAfter、funSyncStorage、src.select、tar.select、tar.insert、tar.save、tar.del)
//    本即由await吸收六種寫法, 以本檔釘住(修前亦綠)
import assert from 'assert'
import fs from 'fs'
import filter from 'lodash-es/filter.js'
import map from 'lodash-es/map.js'
import sortBy from 'lodash-es/sortBy.js'
import fsTreeFolder from 'wsemi/src/fsTreeFolder.mjs'
import fsDeleteFolder from 'wsemi/src/fsDeleteFolder.mjs'
import syncBy1To1 from '../src/syncBy1To1.mjs'
import syncByNTo1 from '../src/syncByNTo1.mjs'
import syncByBuffer from '../src/syncByBuffer.mjs'
import syncByOrm from '../src/syncByOrm.mjs'


describe('sync-userfun', function() {

    let fdRoot = './test/_tmp/sync-userfun'
    let boom = new Error('boom')

    beforeEach(function() {
        fsDeleteFolder(fdRoot)
        fs.mkdirSync(fdRoot, { recursive: true })
    })

    after(function() {
        fsDeleteFolder(fdRoot)
    })

    //kinds, 回呼之六種寫法: make(v)回傳回呼, 成功者以v為其結果, 失敗者以boom為其錯誤
    let kinds = [
        { name: 'a sync function returning the value', ok: true, make: (v) => () => v },
        { name: 'an async function', ok: true, make: (v) => async () => v },
        { name: 'a function returning a non-native thenable', ok: true, make: (v) => () => ({ then: (res) => res(v) }) },
        {
            name: 'a function throwing synchronously',
            ok: false,
            make: () => () => {
                throw boom
            },
        },
        {
            name: 'an async function rejecting',
            ok: false,
            make: () => async () => {
                throw boom
            },
        },
        { name: 'a function returning a rejecting non-native thenable', ok: false, make: () => () => ({ then: (res, rej) => rej(boom) }) },
    ]

    let mkLog = () => {
        let info = []
        let errors = []
        return {
            info,
            errors,
            srLog: {
                info: (e) => {
                    info.push(e)
                },
                error: (e) => {
                    errors.push(e)
                },
            },
        }
    }

    //-------------------------------------------------------------------------

    //mk1, by-1to1/by-nto1之夾具: 來源夾(a.txt、b.txt)、目標夾、hash夾
    let mk1 = (id, mode) => {
        let fdBase = `${fdRoot}/${id}`
        let fdSrc = `${fdBase}/src`
        let fdTar = `${fdBase}/tar`
        let fdHash = `${fdBase}/hash`
        fs.mkdirSync(fdSrc, { recursive: true })
        fs.writeFileSync(`${fdSrc}/a.txt`, 'A1', 'utf8')
        fs.writeFileSync(`${fdSrc}/b.txt`, 'B1', 'utf8')
        let lg = mkLog()
        let calls = []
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
        //wrap, 紀錄呼叫後再以指定寫法回傳/拋錯
        let wrap = (name, impl) => {
            return (...args) => {
                calls.push(`${name}:${args[0] && args[0].fn !== undefined ? args[0].fn : ''}`)
                return impl(...args)
            }
        }
        let plain = async () => {}
        return { fdSrc, fdTar, fdHash, lg, calls, run, wrap, plain, fpHash: `${fdHash}/hash.json` }
    }

    //marks, 快取內未完成之檔與其標記(完成者之hash無冒號)
    let marks = (c) => {
        return map(filter(JSON.parse(fs.readFileSync(c.fpHash, 'utf8')), (v) => v.hash.includes(':')), (v) => [v.id, v.hash.split(':')[0]])
    }

    let evProc = (event, fn, fdSrc, fdTar, msg) => {
        return { event, fnSrc: fn, fpSrc: `${fdSrc}/${fn}`, fnTar: fn, fpTar: `${fdTar}/${fn}`, msg }
    }

    //-------------------------------------------------------------------------

    describe('by-1to1: funProc (add)', function() {

        for (let k of kinds) {
            if (k.ok) {
                it(`should treat ${k.name} as done: call funProc for each file, update the hash cache and record no error`, async function() {
                    let c = mk1('add-ok', 'by-1to1')
                    let rr = await c.run({ funProc: c.wrap('proc', k.make(undefined)) })
                    assert.strict.deepStrictEqual(c.calls, ['proc:a.txt', 'proc:b.txt'])
                    assert.strict.deepStrictEqual(c.lg.errors, [])
                    assert.strict.deepStrictEqual([rr.b, rr.bErr, map(rr.add, 'id')], [true, false, ['a.txt', 'b.txt']])
                    assert.strict.deepStrictEqual(fs.existsSync(c.fpHash), true)
                })

                it(`should use the fpTar returned by ${k.name} in the log of the done entry`, async function() {
                    let c = mk1('add-rp', 'by-1to1')
                    await c.run({ funProc: c.wrap('proc', k.make({ fpTar: 'custom/over.txt', fpSrc: 'custom/from.txt' })) })
                    let dones = filter(c.lg.info, { event: 'proc-add-call-funProc', msg: 'done' })
                    assert.strict.deepStrictEqual(map(dones, (e) => [e.fnSrc, e.fpSrc, e.fnTar, e.fpTar]), [
                        ['from.txt', 'custom/from.txt', 'over.txt', 'custom/over.txt'],
                        ['from.txt', 'custom/from.txt', 'over.txt', 'custom/over.txt'],
                    ])
                })
            }
            else {
                it(`should handle ${k.name} as the error of funProc: record the error per file, continue with the other file, set bErr and mark the files as undone in the hash cache`, async function() {
                    let c = mk1('add-fail', 'by-1to1')
                    let rr = await c.run({ funProc: c.wrap('proc', k.make()) })
                    assert.strict.deepStrictEqual(c.calls, ['proc:a.txt', 'proc:b.txt'])
                    assert.strict.deepStrictEqual(c.lg.errors, [
                        evProc('proc-add-call-funProc', 'a.txt', c.fdSrc, c.fdTar, 'boom'),
                        evProc('proc-add-call-funProc', 'b.txt', c.fdSrc, c.fdTar, 'boom'),
                    ])
                    assert.strict.deepStrictEqual([rr.b, rr.bErr, rr.add, rr.errs], [false, true, [], [boom, boom]]) //失敗者不列為已處理
                    assert.strict.deepStrictEqual(marks(c), [['a.txt', 'failed-add'], ['b.txt', 'failed-add']]) //新增之回呼確實以失敗結束

                    //下一輪回呼正常, 兩檔重送
                    c.calls.length = 0
                    c.lg.errors.length = 0
                    let rr2 = await c.run({ funProc: c.wrap('proc', c.plain) })
                    assert.strict.deepStrictEqual(c.calls, ['proc:a.txt', 'proc:b.txt'])
                    assert.strict.deepStrictEqual([rr2.b, rr2.bErr, c.lg.errors], [true, false, []])
                    assert.strict.deepStrictEqual(marks(c), [])
                })
            }
        }

    })

    //-------------------------------------------------------------------------

    describe('by-1to1: funProc (modify)', function() {

        for (let k of kinds) {
            //首輪正常, 改a.txt後第二輪以k之寫法回呼
            let setup = async (id) => {
                let c = mk1(id, 'by-1to1')
                await c.run({ funProc: c.plain })
                fs.writeFileSync(`${c.fdSrc}/a.txt`, 'A2', 'utf8')
                c.calls.length = 0
                return c
            }
            if (k.ok) {
                it(`should treat ${k.name} as done and update the hash cache`, async function() {
                    let c = await setup('mod-ok')
                    let rr = await c.run({ funProc: c.wrap('proc', k.make(undefined)) })
                    assert.strict.deepStrictEqual(c.calls, ['proc:a.txt'])
                    assert.strict.deepStrictEqual([rr.b, rr.bErr, c.lg.errors], [true, false, []])
                    assert.strict.deepStrictEqual(map(rr.modify, 'id'), ['a.txt'])
                    let again = await c.run({ funProc: c.wrap('proc', c.plain) })
                    assert.strict.deepStrictEqual([again.b, c.calls], [false, ['proc:a.txt']]) //無異動, 未再呼叫
                })
            }
            else {
                it(`should handle ${k.name} as the error of funProc: record it, set bErr and send the file again next round`, async function() {
                    let c = await setup('mod-fail')
                    let rr = await c.run({ funProc: c.wrap('proc', k.make()) })
                    assert.strict.deepStrictEqual(c.calls, ['proc:a.txt'])
                    assert.strict.deepStrictEqual(c.lg.errors, [evProc('proc-modify-call-funProc', 'a.txt', c.fdSrc, c.fdTar, 'boom')])
                    assert.strict.deepStrictEqual([rr.b, rr.bErr, rr.modify, rr.errs], [false, true, [], [boom]])
                    c.calls.length = 0
                    let rr2 = await c.run({ funProc: c.wrap('proc', c.plain) })
                    assert.strict.deepStrictEqual(c.calls, ['proc:a.txt'])
                    assert.strict.deepStrictEqual([rr2.b, rr2.bErr], [true, false])
                })
            }
        }

    })

    //-------------------------------------------------------------------------

    describe('by-1to1: funRemove', function() {

        for (let k of kinds) {
            //首輪正常, 刪b.txt後第二輪以k之寫法回呼
            let setup = async (id) => {
                let c = mk1(id, 'by-1to1')
                await c.run({ funProc: c.plain, funRemove: c.plain })
                fs.rmSync(`${c.fdSrc}/b.txt`)
                c.calls.length = 0
                return c
            }
            if (k.ok) {
                it(`should treat ${k.name} as done, use the fpTar it returns in the log and update the hash cache`, async function() {
                    let c = await setup('rm-ok')
                    let rr = await c.run({ funProc: c.plain, funRemove: c.wrap('remove', k.make({ fpTar: 'custom/gone.txt' })) })
                    assert.strict.deepStrictEqual(c.calls, ['remove:b.txt'])
                    assert.strict.deepStrictEqual([rr.b, rr.bErr, c.lg.errors], [true, false, []])
                    let dones = filter(c.lg.info, { event: 'proc-remove-call-funRemove', msg: 'done' })
                    assert.strict.deepStrictEqual(map(dones.slice(-1), (e) => [e.fnTar, e.fpTar]), [['gone.txt', 'custom/gone.txt']])
                    let again = await c.run({ funProc: c.plain, funRemove: c.wrap('remove', c.plain) })
                    assert.strict.deepStrictEqual([again.b, c.calls], [false, ['remove:b.txt']])
                })
            }
            else {
                it(`should handle ${k.name} as the error of funRemove: record it, set bErr and send the removal again next round`, async function() {
                    let c = await setup('rm-fail')
                    let rr = await c.run({ funProc: c.plain, funRemove: c.wrap('remove', k.make()) })
                    assert.strict.deepStrictEqual(c.calls, ['remove:b.txt'])
                    assert.strict.deepStrictEqual(c.lg.errors, [{ event: 'proc-remove-call-funRemove', fnSrc: '', fpSrc: '', fnTar: 'b.txt', fpTar: `${c.fdTar}/b.txt`, msg: 'boom' }])
                    assert.strict.deepStrictEqual([rr.b, rr.bErr, rr.remove, rr.errs], [false, true, [], [boom]])
                    c.calls.length = 0
                    let rr2 = await c.run({ funProc: c.plain, funRemove: c.wrap('remove', c.plain) })
                    assert.strict.deepStrictEqual(c.calls, ['remove:b.txt'])
                    assert.strict.deepStrictEqual([rr2.b, rr2.bErr], [true, false])
                })
            }
        }

    })

    //-------------------------------------------------------------------------

    describe('by-1to1: funPreEnd', function() {

        let preEndInfo = (c) => map(filter(c.lg.info, { event: 'proc-call-funPreEnd' }), 'msg')

        //path, 有異動(收尾呼叫)與無異動(雜湊相同, 提前結束前呼叫)兩條路徑
        let paths = [
            ['changed files', async (c, extra) => c.run({ funProc: c.plain, ...extra }), async () => {}],
            ['unchanged files', async (c, extra) => c.run({ funProc: c.plain, ...extra }), async (c) => {
                await c.run({ funProc: c.plain })
            }],
        ]

        for (let [pathName, run, prepare] of paths) {
            for (let k of kinds) {
                if (k.ok) {
                    it(`should call funPreEnd once and log it as done when it is ${k.name} (${pathName})`, async function() {
                        let c = mk1('pre-ok', 'by-1to1')
                        await prepare(c)
                        c.lg.info.length = 0
                        let rr = await run(c, { funPreEnd: c.wrap('preEnd', k.make(undefined)) })
                        assert.strict.deepStrictEqual(c.calls, ['preEnd:'])
                        assert.strict.deepStrictEqual(preEndInfo(c), ['start...', 'done'])
                        assert.strict.deepStrictEqual([rr.bErr, c.lg.errors], [false, []])
                    })
                }
                else {
                    it(`should record the error of funPreEnd without failing the round when it is ${k.name} (${pathName})`, async function() {
                        let c = mk1('pre-fail', 'by-1to1')
                        await prepare(c)
                        c.lg.info.length = 0
                        let rr = await run(c, { funPreEnd: c.wrap('preEnd', k.make()) })
                        assert.strict.deepStrictEqual(c.calls, ['preEnd:'])
                        assert.strict.deepStrictEqual(c.lg.errors, [{ event: 'proc-call-funPreEnd', msg: 'boom' }])
                        assert.strict.deepStrictEqual(preEndInfo(c), ['start...', 'done'])
                        assert.strict.deepStrictEqual(rr.bErr, false) //funPreEnd之錯誤不使本輪失敗(既有處置)
                        assert.strict.deepStrictEqual(fs.existsSync(c.fpHash), true) //雜湊照常更新
                    })
                }
            }
        }

    })

    //-------------------------------------------------------------------------

    describe('by-nto1: funProc', function() {

        for (let k of kinds) {
            if (k.ok) {
                it(`should treat ${k.name} as done: pass the diff result once, update the hash cache and record no error`, async function() {
                    let c = mk1('n-ok', 'by-nto1')
                    let got = []
                    let rr = await c.run({
                        funProc: (r) => {
                            got.push(map(r.add, 'id'))
                            return k.make(undefined)(r)
                        },
                    })
                    assert.strict.deepStrictEqual(got, [['a.txt', 'b.txt']])
                    assert.strict.deepStrictEqual([rr.b, rr.bErr, c.lg.errors], [true, false, []])
                    assert.strict.deepStrictEqual(fs.existsSync(c.fpHash), true)
                })
            }
            else {
                it(`should handle ${k.name} as the error of funProc: record it, set bErr and send again next round`, async function() {
                    let c = mk1('n-fail', 'by-nto1')
                    let rr = await c.run({ funProc: k.make() })
                    assert.strict.deepStrictEqual(c.lg.errors, [{ event: 'proc-modify-call-funProc', msg: 'boom' }])
                    assert.strict.deepStrictEqual([rr.b, rr.bErr, rr.add, rr.modify, rr.remove, rr.errs], [false, true, [], [], [], [boom]])
                    assert.strict.deepStrictEqual(marks(c), [['a.txt', 'undone-add'], ['b.txt', 'undone-add']]) //整批處理者失敗時分不出哪些已寫出
                    let got = []
                    let rr2 = await c.run({
                        funProc: async (r) => {
                            got.push(map(r.add, 'id'))
                        },
                    })
                    assert.strict.deepStrictEqual(got, [['a.txt', 'b.txt']])
                    assert.strict.deepStrictEqual([rr2.b, rr2.bErr], [true, false])
                })
            }
        }

    })

    //-------------------------------------------------------------------------

    describe('a callback that is not a function keeps the existing handling', function() {

        it(`by-1to1: should record 'funProc is not a function' under the event proc and set bErr when funProc is not given`, async function() {
            let c = mk1('nofn-proc', 'by-1to1')
            let rr = await c.run({})
            assert.strict.deepStrictEqual(c.lg.errors, [{ event: 'proc', msg: 'funProc is not a function' }])
            assert.strict.deepStrictEqual([rr.b, rr.bErr, rr.add, map(rr.errs, 'message')], [false, true, [], ['funProc is not a function']])
            assert.strict.deepStrictEqual(marks(c), [['a.txt', 'undone-add'], ['b.txt', 'undone-add']])
        })

        it(`by-1to1: should record 'funRemove is not a function' under the event proc and set bErr when funRemove is not given and a file is removed`, async function() {
            let c = mk1('nofn-remove', 'by-1to1')
            await c.run({ funProc: c.plain })
            fs.rmSync(`${c.fdSrc}/b.txt`)
            let rr = await c.run({ funProc: c.plain })
            assert.strict.deepStrictEqual(c.lg.errors, [{ event: 'proc', msg: 'funRemove is not a function' }])
            assert.strict.deepStrictEqual([rr.b, rr.bErr, rr.remove, map(rr.errs, 'message')], [false, true, [], ['funRemove is not a function']])
        })

        it(`by-nto1: should record 'funProc is not a function' under the event proc and set bErr when funProc is not given`, async function() {
            let c = mk1('nofn-n', 'by-nto1')
            let rr = await c.run({})
            assert.strict.deepStrictEqual(c.lg.errors, [{ event: 'proc', msg: 'funProc is not a function' }])
            assert.strict.deepStrictEqual([rr.b, rr.bErr, rr.add, map(rr.errs, 'message')], [false, true, [], ['funProc is not a function']])
        })

    })

    //-------------------------------------------------------------------------

    describe('sites called with await (pinned): the six styles are absorbed by await', function() {

        let vfpsOf = (c) => {
            return sortBy(filter(fsTreeFolder(c.fdSrc, { levelLimit: 1 }), { isFolder: false }), 'name')
        }

        for (let mode of ['by-1to1', 'by-nto1']) {
            for (let k of kinds) {
                if (k.ok) {
                    it(`${mode}: should use the list returned by funGetVfpsSrc when it is ${k.name}`, async function() {
                        let c = mk1(`vfps-ok-${mode}`, mode)
                        let seen = []
                        //funProc 寫成 async: 本案只釘 funGetVfpsSrc 之寫法, 不混入 funProc 同步回傳之結果
                        let funProc = async (a) => {
                            if (mode === 'by-1to1') {
                                seen.push(a.fn)
                            }
                            else {
                                seen.push(...map(a.add, 'id'))
                            }
                        }
                        let rr = await c.run({ funGetVfpsSrc: k.make(vfpsOf(c)), funProc })
                        assert.strict.deepStrictEqual(seen, ['a.txt', 'b.txt'])
                        assert.strict.deepStrictEqual([rr.b, rr.bErr, c.lg.errors], [true, false, []])
                    })
                }
                else {
                    it(`${mode}: should record the error under the event proc, set bErr and call no callback when funGetVfpsSrc is ${k.name}`, async function() {
                        let c = mk1(`vfps-fail-${mode}`, mode)
                        let seen = []
                        let funProc = () => {
                            seen.push('proc')
                        }
                        let rr = await c.run({ funGetVfpsSrc: k.make(), funProc })
                        assert.strict.deepStrictEqual(c.lg.errors, [{ event: 'proc', msg: 'boom' }])
                        assert.strict.deepStrictEqual([rr.b, rr.bErr, seen], [false, true, []])
                        assert.strict.deepStrictEqual(fs.existsSync(c.fpHash), false)
                    })
                }
            }
        }

    })

    //-------------------------------------------------------------------------

    describe('by-buffer (pinned): funGetFiles, funProcGetFilesBefore, funProcGetFilesAfter and funSyncStorage', function() {

        let mkBuf = (id) => {
            let fd = `${fdRoot}/${id}`
            let lg = mkLog()
            let opt = {
                fdFromStorageTempHists: `${fd}/hists`,
                fdFromStorageTempHistStates: `${fd}/states`,
                fdFromStorageTemp: `${fd}/temp`,
                fdFromStorage: `${fd}/storage`,
                srLog: lg.srLog,
            }
            let getFiles = async (fdDw) => {
                fs.writeFileSync(`${fdDw}/r.txt`, 'R', 'utf8')
                return [{ name: 'r.txt', path: `${fdDw}/r.txt` }]
            }
            return { fd, lg, opt, getFiles }
        }

        for (let k of kinds) {
            if (k.ok) {
                it(`should call ${k.name} given as funGetFiles once with the empty folder of this round and the settings, wait for it, put the files it wrote into the storage and pass on its return value`, async function() {
                    let m = mkBuf('gf-ok')
                    let list = [{ name: 'x.txt', path: 'x' }]
                    let fun = k.make(list)
                    let calls = []
                    let after = []
                    let opt = {
                        ...m.opt,
                        funProcGetFilesAfter: (...args) => {
                            after.push(args)
                            return args[1]
                        },
                    }
                    let r = await syncByBuffer((...args) => {
                        calls.push({ args, names: fs.readdirSync(args[0]) })
                        fs.writeFileSync(`${args[0]}/x.txt`, 'X', 'utf8')
                        return fun(...args)
                    }, opt)
                    assert.strict.deepStrictEqual(r, { b: true })
                    assert.strict.deepStrictEqual([calls.length, calls[0].args.length, calls[0].args[1] === opt, calls[0].names], [1, 2, true, []])

                    //本輪之資料夾在下載歷史區之內, 名稱為20碼數字, 且為唯一之一輪
                    let [fdDw] = calls[0].args
                    let hists = fs.readdirSync(m.opt.fdFromStorageTempHists)
                    assert.strict.deepStrictEqual([hists.length, /^\d{20}$/.test(hists[0]), fdDw], [1, true, `${m.opt.fdFromStorageTempHists}/${hists[0]}`])
                    assert.strict.deepStrictEqual(after, [[fdDw, list]])
                    assert.strict.deepStrictEqual(fs.readdirSync(m.opt.fdFromStorage).map((name) => [name, fs.readFileSync(`${m.opt.fdFromStorage}/${name}`, 'utf8')]), [['x.txt', 'X']])
                    assert.strict.deepStrictEqual(m.lg.errors, [])
                })

                it(`should accept ${k.name} as funProcGetFilesBefore and funProcGetFilesAfter (the value returned by After is used as the file list)`, async function() {
                    let m = mkBuf('gb-ok')
                    let seen = []
                    let list = [{ name: 'after.txt', path: 'p' }]
                    let r = await syncByBuffer(m.getFiles, {
                        ...m.opt,
                        funProcGetFilesBefore: k.make(undefined),
                        funProcGetFilesAfter: (fdDw, vfps) => {
                            seen.push(vfps)
                            return k.make(list)()
                        },
                        funSyncStorage: (fdTemp, fdStorage, vfpsDw) => {
                            seen.push(vfpsDw)
                            return k.make(true)()
                        },
                    })
                    assert.strict.deepStrictEqual([seen[0].length, seen[1]], [1, list])
                    assert.strict.deepStrictEqual(r, { b: true })
                })
            }
            else {
                it(`should reject with the error when funGetFiles is ${k.name}`, async function() {
                    let m = mkBuf('gf-fail')
                    await assert.rejects(syncByBuffer(k.make(), m.opt), (err) => err === boom)
                })

                it(`should reject with the error when funProcGetFilesBefore is ${k.name}`, async function() {
                    let m = mkBuf('gb-fail')
                    await assert.rejects(syncByBuffer(m.getFiles, { ...m.opt, funProcGetFilesBefore: k.make() }), (err) => err === boom)
                })

                it(`should reject with the error when funProcGetFilesAfter is ${k.name}`, async function() {
                    let m = mkBuf('ga-fail')
                    await assert.rejects(syncByBuffer(m.getFiles, { ...m.opt, funProcGetFilesAfter: k.make() }), (err) => err === boom)
                })

                it(`should reject with the error when funSyncStorage is ${k.name}`, async function() {
                    let m = mkBuf('ss-fail')
                    await assert.rejects(syncByBuffer(m.getFiles, { ...m.opt, funSyncStorage: k.make() }), (err) => err === boom)
                })
            }
        }

        for (let [name, v] of [['undefined', undefined], ['null', null], ['a string', 'fun'], ['an object', {}]]) {
            it(`should reject with a fixed message, creating no folder, when funGetFiles is ${name}`, async function() {
                let m = mkBuf('gf-type')
                await assert.rejects(syncByBuffer(v, m.opt), { message: 'invalid opt.funGetFiles: must be a function' })
                assert.strict.deepStrictEqual(fs.existsSync(m.fd), false)
            })
        }

        for (let [name, v] of [['undefined', undefined], ['null', null], ['1', 1], [`'true'`, 'true']]) {
            it(`should reject with a fixed message when funSyncStorage gives ${name} instead of a boolean`, async function() {
                let m = mkBuf('ss-type')
                await assert.rejects(syncByBuffer(m.getFiles, { ...m.opt, funSyncStorage: () => v }), { message: 'invalid funSyncStorage result: must be a boolean' })
            })
        }

    })

    //-------------------------------------------------------------------------

    describe('by-orm (pinned): src.select, tar.select, tar.insert, tar.save and tar.del', function() {

        //rows: 來源1、2, 目標1(內容不同)、9 => insert 2, save 1, del 9
        let rowsSrc = [{ time: '1', v: 1 }, { time: '2', v: 2 }]
        let rowsTar = [{ time: '1', v: 0 }, { time: '9', v: 9 }]

        //mkStore, 反映寫入之目標資料: 寫入後會重讀目標確認各列是否已落地
        let mkStore = () => {
            let store = { rows: rowsTar }
            store.insert = (x) => {
                store.rows = store.rows.concat(x)
            }
            store.save = (x) => {
                store.rows = store.rows.map((v) => x.find((t) => t.time === v.time) || v)
            }
            store.del = (x) => {
                store.rows = store.rows.filter((v) => !x.some((t) => t.time === v.time))
            }
            return store
        }

        let mkOrm = (over = {}) => {
            let calls = []
            let store = mkStore()
            let src = { select: async () => rowsSrc, ...over.src }
            let tar = {
                select: async () => store.rows,
                insert: async (x) => {
                    calls.push('insert')
                    store.insert(x)
                },
                save: async (x) => {
                    calls.push('save')
                    store.save(x)
                },
                del: async (x) => {
                    calls.push('del')
                    store.del(x)
                },
                ...over.tar,
            }
            return { src, tar, calls, store }
        }

        for (let k of kinds) {
            if (k.ok) {
                it(`should use the rows returned by src.select and tar.select, and accept the return of insert, save and del, when they are ${k.name}`, async function() {
                    let calls = []
                    let store = mkStore()
                    let write = (name) => (x) => {
                        calls.push([name, x])
                        store[name](x)
                        return k.make(undefined)()
                    }
                    let m = mkOrm({
                        src: { select: k.make(rowsSrc) },
                        tar: {
                            select: () => k.make(store.rows)(),
                            insert: write('insert'),
                            save: write('save'),
                            del: write('del'),
                        },
                    })
                    let r = await syncByOrm(m.src, m.tar, {})
                    assert.strict.deepStrictEqual([r.b, r.bErr], [true, false])
                    assert.strict.deepStrictEqual(calls, [['insert', [{ time: '2', v: 2 }]], ['save', [{ time: '1', v: 1 }]], ['del', [{ time: '9', v: 9 }]]])
                })
            }
            else {
                for (let [site, over] of [
                    ['src.select', { src: { select: k.make() } }],
                    ['tar.select', { tar: { select: k.make() } }],
                ]) {
                    it(`should reject with the error when ${site} is ${k.name}`, async function() {
                        let m = mkOrm(over)
                        await assert.rejects(syncByOrm(m.src, m.tar, {}), (err) => err === boom)
                    })
                }

                //寫入函數失敗: 不拒絕, 錯誤恰一則列於errs, 其前之步驟已落地而列入回傳, 其後之步驟不執行
                for (let [site, before] of [['insert', []], ['save', ['insert']], ['del', ['insert', 'save']]]) {
                    it(`should return bErr true with the error once and skip the later steps when tar.${site} is ${k.name}`, async function() {
                        let m = mkOrm({ tar: { [site]: k.make() } })
                        let r = await syncByOrm(m.src, m.tar, {})
                        assert.strict.deepStrictEqual([r.b, r.bErr, r.errs], [before.length > 0, true, [boom]])
                        assert.strict.deepStrictEqual(m.calls, before)
                        assert.strict.deepStrictEqual([map(r.insert, 'time'), map(r.save, 'time'), r.del], [before.includes('insert') ? ['2'] : [], before.includes('save') ? ['1'] : [], []])
                    })
                }
            }
        }

    })

})
