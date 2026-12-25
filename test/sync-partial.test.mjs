//sync-partial.test.mjs: 規則帳本R-SYNC-COMMIT-01(逐檔提交)與R-CACHE-UNDONE-01(處理中快取)之測試
//  規則: by-1to1成功之檔更新快取並列入結果, 失敗之檔於快取內標為未完成、不列入結果而於下一輪重做; by-nto1整批計;
//  新增之處理中與處理中斷者標為undone-add(可能已寫出), by-1to1之回呼以失敗結束者標為failed-add, by-nto1為整批處理而分不出故失敗後仍為undone-add且不再寫快取;
//  呼叫回呼前先寫入處理中快取(各異動檔標為未完成; by-nto1只有順序不同者各檔皆標), 寫不進去者不呼叫回呼; 正式快取未寫成者該輪仍回報已處理之檔, 下一輪重做, 來源恢復成原內容或原順序者亦然
//  each it標註之[R]為對應之規則句, 斷言為該句之翻譯, 非現狀指紋
import assert from 'assert/strict'
import crypto from 'crypto'
import fs from 'fs'
import { mock } from 'node:test'
import syncBy1To1 from '../src/syncBy1To1.mjs'
import syncByNTo1 from '../src/syncByNTo1.mjs'
import { createDeferred, guard } from './tools/syncerTraceKit.mjs'
import { createFolder, removeFolder, writeFiles, readTree, listFiles, createLog, runRounds } from './tools/syncFixture.mjs'


describe('sync-partial', function() {

    let fdRoot = ''
    let md5 = (s) => crypto.createHash('md5').update(s).digest('hex')
    let ids = (rows) => rows.map((v) => v.id)

    //undone, undoneAdd, failedAdd, 快取內未完成之檔之hash: 修改或刪除未完成者帶原hash; 新增處理中或處理中斷者、新增之回呼以失敗結束者帶該次之hash
    let undone = (s) => `undone:${md5(s)}`
    let undoneAdd = (s) => `undone-add:${md5(s)}`
    let failedAdd = (s) => `failed-add:${md5(s)}`
    let msgPartial = 'some files failed, retry them in the next round'

    beforeEach(function() {
        fdRoot = createFolder('sync-partial')
    })

    afterEach(function() {
        mock.restoreAll()
        removeFolder(fdRoot)
    })

    //readCache, 快取檔內容為{檔名:hash}, 檔案不存在回null
    let readCache = () => {
        let fp = `${fdRoot}/hash/hash.json`
        if (!fs.existsSync(fp)) {
            return null
        }
        return Object.fromEntries(JSON.parse(fs.readFileSync(fp, 'utf8')).map((v) => [v.id, v.hash]))
    }

    //mk1, by-1to1; fails為本輪須失敗之檔名集合, calls為各回呼之`<種類>:<檔名>`
    let mk1 = (files, optAdd = {}) => {
        let st = { fails: new Set(), calls: [], boom: new Error('disk') }
        let log = createLog()
        writeFiles(`${fdRoot}/src`, files)
        let act = (kind, fn, fun) => {
            st.calls.push(`${kind}:${fn}`)
            if (st.fails.has(fn)) {
                throw st.boom
            }
            fun()
        }
        let opt = {
            fdSrcStorage: `${fdRoot}/src`,
            fdFromStorageTempHash: `${fdRoot}/hash`,
            fdSelfStorage: `${fdRoot}/self`,
            funGetVfpsSrc: async () => listFiles(`${fdRoot}/src`),
            funProc: async ({ fn, fpSrc, fpTar }, kind) => act(kind, fn, () => fs.copyFileSync(fpSrc, fpTar)),
            funRemove: async ({ fn, fpTar }, kind) => act(kind, fn, () => fs.unlinkSync(fpTar)),
            srLog: log.srLog,
            ...optAdd,
        }
        let round = async () => {
            st.calls = []
            log.infos.length = 0
            log.errors.length = 0
            return await syncBy1To1(opt)
        }
        return { st, log, opt, round }
    }

    //countWrite, 計快取檔之寫入次數; nFail有給者該次(自1起)拋錯
    let countWrite = (nFail = 0) => {
        let st = { n: 0 }
        let ori = fs.renameSync
        mock.method(fs, 'renameSync', function(...args) {
            if (String(args[1]).replaceAll('\\', '/').endsWith('/hash/hash.json')) {
                st.n++
                if (st.n === nFail) {
                    throw Object.assign(new Error('ENOSPC: no space'), { code: 'ENOSPC' })
                }
            }
            return ori.apply(this, args)
        })
        return st
    }

    //change, 使原已同步a～d之來源成為: a、b修改, c刪除, d不變, e、f新增
    let change = () => {
        writeFiles(`${fdRoot}/src`, { 'a.txt': '2', 'b.txt': '2', 'e.txt': '1', 'f.txt': '1' })
        fs.rmSync(`${fdRoot}/src/c.txt`)
    }
    let files4 = { 'a.txt': '1', 'b.txt': '1', 'c.txt': '1', 'd.txt': '1' }

    describe('by-1to1', function() {

        it('[R] should commit and list only succeeded files, and redo only failed files in the next round', async function() {
            let { st, log, round } = mk1(files4)
            await round()
            change()
            st.fails = new Set(['a.txt', 'c.txt', 'e.txt'])

            let r = await round()
            assert.deepEqual([r.b, r.bErr, ids(r.add), ids(r.modify), r.remove, ids(r.same)], [true, true, ['f.txt'], ['b.txt'], [], ['d.txt']])
            assert.deepEqual(st.calls, ['add:e.txt', 'add:f.txt', 'modify:a.txt', 'modify:b.txt', 'remove:c.txt'])
            assert.deepEqual(r.errs, [st.boom, st.boom, st.boom])
            assert.deepEqual(log.errors.map((v) => [v.event, v.fnTar, v.msg]), [
                ['proc-add-call-funProc', 'e.txt', 'disk'],
                ['proc-modify-call-funProc', 'a.txt', 'disk'],
                ['proc-remove-call-funRemove', 'c.txt', 'disk'],
            ])
            assert.deepEqual(log.infos.filter((v) => v.msg === msgPartial), [{ event: 'proc', numFail: 3, msg: msgPartial }])
            assert.deepEqual(readCache(), { 'a.txt': undone('1'), 'b.txt': md5('2'), 'c.txt': undone('1'), 'd.txt': md5('1'), 'e.txt': failedAdd('1'), 'f.txt': md5('1') })

            st.fails = new Set()
            let r2 = await round()
            assert.deepEqual([r2.b, r2.bErr, 'errs' in r2, ids(r2.add), ids(r2.modify), ids(r2.remove)], [true, false, false, ['e.txt'], ['a.txt'], ['c.txt']])
            assert.deepEqual(st.calls, ['add:e.txt', 'modify:a.txt', 'remove:c.txt'])
            assert.deepEqual(log.infos.filter((v) => v.msg === msgPartial), [])
            assert.deepEqual(readTree(`${fdRoot}/self`), [['a.txt', '2'], ['b.txt', '2'], ['d.txt', '1'], ['e.txt', '1'], ['f.txt', '1']])

            assert.deepEqual(await round(), { b: false, bErr: false })
            assert.deepEqual(st.calls, [])
        })

        it('[R] should settle after one failure even if funRemove cannot be repeated', async function() {
            let { st, round } = mk1(files4)
            await round()
            change()
            st.fails = new Set(['a.txt'])
            let r1 = await round()
            assert.deepEqual([r1.bErr, ids(r1.remove)], [true, ['c.txt']])
            st.fails = new Set()
            let r2 = await round()
            assert.deepEqual([r2.bErr, st.calls], [false, ['modify:a.txt']])
            assert.deepEqual(await round(), { b: false, bErr: false })
            assert.deepEqual(st.calls, [])
        })

        it('[R] should mark every file as undone when every file failed, and write the cache only when a mark changes', async function() {
            let { st, log, round } = mk1({ 'a.txt': '1' })
            st.fails = new Set(['a.txt'])
            let r = await round()
            assert.deepEqual([r.b, r.bErr, r.add, r.modify, r.remove, r.same], [false, true, [], [], [], []])
            assert.deepEqual(readCache(), { 'a.txt': failedAdd('1') })
            assert.deepEqual(log.infos.filter((v) => v.msg === msgPartial).map((v) => v.numFail), [1])

            st.fails = new Set()
            await round()
            let writes = countWrite()
            writeFiles(`${fdRoot}/src`, { 'a.txt': '2' })
            st.fails = new Set(['a.txt', 'b.txt'])
            await round()
            assert.deepEqual([writes.n, readCache()], [1, { 'a.txt': undone('1') }])
            await round()
            assert.deepEqual([writes.n, st.calls], [1, ['modify:a.txt']])

            //新增者每輪於處理前標為處理中, 處理後標為失敗, 各寫一次
            writeFiles(`${fdRoot}/src`, { 'b.txt': '1' })
            await round()
            assert.deepEqual([writes.n, readCache()], [3, { 'a.txt': undone('1'), 'b.txt': failedAdd('1') }])
            await round()
            assert.deepEqual([writes.n, st.calls, readCache()], [5, ['add:b.txt', 'modify:a.txt'], { 'a.txt': undone('1'), 'b.txt': failedAdd('1') }])
            st.fails = new Set(['a.txt'])
            await round()
            assert.deepEqual([writes.n, readCache()], [7, { 'a.txt': undone('1'), 'b.txt': md5('1') }])
        })

        it('[R] should write the cache twice in a round with changes, and not at all in a round without changes', async function() {
            let { round } = mk1(files4)
            let writes = countWrite()
            await round()
            assert.equal(writes.n, 2)
            await round()
            assert.equal(writes.n, 2)
        })

        it('[R] should mark the changed files as undone before the first callback', async function() {
            let { st, opt, round } = mk1(files4)
            await round()
            change()
            let seen = []
            let { funProc, funRemove } = opt
            opt.funProc = async (...args) => {
                seen.push(readCache())
                return await funProc(...args)
            }
            opt.funRemove = async (...args) => {
                seen.push(readCache())
                return await funRemove(...args)
            }
            await round()
            let r = { 'a.txt': undone('1'), 'b.txt': undone('1'), 'c.txt': undone('1'), 'd.txt': md5('1'), 'e.txt': undoneAdd('1'), 'f.txt': undoneAdd('1') }
            assert.deepEqual(seen, st.calls.map(() => r))

            //於此中止者(如行程被結束), 下一輪全部重做
            fs.writeFileSync(`${fdRoot}/hash/hash.json`, JSON.stringify(Object.entries(r).map(([id, hash]) => ({ id, hash }))))
            opt.funProc = async ({ fn }, kind) => {
                st.calls.push(`${kind}:${fn}`)
            }
            opt.funRemove = opt.funProc
            await round()
            assert.deepEqual(st.calls, ['add:e.txt', 'add:f.txt', 'modify:a.txt', 'modify:b.txt', 'remove:c.txt'])
            assert.deepEqual(await round(), { b: false, bErr: false })
        })

        it('[R] should redo a failed change after the source is back to its previous content', async function() {
            let { st, round } = mk1(files4)
            await round()
            change()

            //回呼已動到目標檔才失敗
            st.fails = new Set(['a.txt', 'c.txt'])
            fs.writeFileSync(`${fdRoot}/self/a.txt`, 'half')
            fs.rmSync(`${fdRoot}/self/c.txt`)
            await round()
            writeFiles(`${fdRoot}/src`, { 'a.txt': '1', 'c.txt': '1' })
            st.fails = new Set()
            let r = await round()
            assert.deepEqual([st.calls, r.modify], [['modify:a.txt', 'modify:c.txt'], [{ id: 'a.txt', hash: md5('1') }, { id: 'c.txt', hash: md5('1') }]])
            assert.deepEqual(readTree(`${fdRoot}/self`), readTree(`${fdRoot}/src`))
        })

        it('[R] should call funRemove for a file whose adding failed and whose source is then removed', async function() {
            let { st, opt, round } = mk1(files4)
            await round()
            writeFiles(`${fdRoot}/src`, { 'e.txt': '1' })

            //新增之回呼已寫出檔案才失敗
            let { funProc } = opt
            opt.funProc = async ({ fpTar }) => {
                fs.writeFileSync(fpTar, 'half')
                throw st.boom
            }
            await round()
            opt.funProc = funProc
            fs.rmSync(`${fdRoot}/src/e.txt`)
            let r = await round()
            assert.deepEqual([r.bErr, st.calls, r.remove], [false, ['remove:e.txt'], [{ id: 'e.txt', hash: md5('1') }]])
            assert.deepEqual([readTree(`${fdRoot}/self`), Object.keys(readCache())], [readTree(`${fdRoot}/src`), Object.keys(files4)])
        })

        it('[R] should send a file whose adding and then removal failed as added when its source is back', async function() {
            let { st, round } = mk1({ 'a.txt': '1', 'e.txt': '1' })
            st.fails = new Set(['e.txt'])
            await round()
            fs.rmSync(`${fdRoot}/src/e.txt`)
            await round()
            assert.deepEqual([st.calls, readCache()], [['remove:e.txt'], { 'a.txt': md5('1'), 'e.txt': failedAdd('1') }])
            writeFiles(`${fdRoot}/src`, { 'e.txt': '2' })
            st.fails = new Set()
            await round()
            assert.deepEqual([st.calls, readCache()], [['add:e.txt'], { 'a.txt': md5('1'), 'e.txt': md5('2') }])
        })

        it('[R] should record the hash of the latest content when an adding fails again after the content is changed', async function() {
            let { st, round } = mk1({ 'a.txt': '1', 'e.txt': '1' })
            st.fails = new Set(['e.txt'])
            await round()
            assert.deepEqual(readCache(), { 'a.txt': md5('1'), 'e.txt': failedAdd('1') })
            writeFiles(`${fdRoot}/src`, { 'e.txt': '2' })
            await round()
            assert.deepEqual([st.calls, readCache()], [['add:e.txt'], { 'a.txt': md5('1'), 'e.txt': failedAdd('2') }])
        })

        it('[R] should mark a failed adding as being processed again before it is redone', async function() {
            let { st, opt, round } = mk1({ 'a.txt': '1', 'e.txt': '1' })
            st.fails = new Set(['e.txt'])
            await round()
            let seen = null
            opt.funProc = async () => {
                seen = readCache()
            }
            await round()
            assert.deepEqual(seen, { 'a.txt': md5('1'), 'e.txt': undoneAdd('1') })
        })

        it('[R] should keep the mark of an interrupted adding when redoing it, or removing it, fails', async function() {
            let { st, round } = mk1({ 'a.txt': '1', 'e.txt': '1', 'f.txt': '1' })
            await round()
            fs.writeFileSync(`${fdRoot}/hash/hash.json`, JSON.stringify([{ id: 'a.txt', hash: md5('1') }, { id: 'e.txt', hash: undoneAdd('1') }, { id: 'f.txt', hash: undoneAdd('1') }]))
            fs.rmSync(`${fdRoot}/src/f.txt`)
            st.fails = new Set(['e.txt', 'f.txt'])
            let r = await round()
            assert.deepEqual([r.bErr, st.calls], [true, ['add:e.txt', 'remove:f.txt']])
            assert.deepEqual(readCache(), { 'a.txt': md5('1'), 'e.txt': undoneAdd('1'), 'f.txt': undoneAdd('1') })
        })

        it('[R] should stop the round and list succeeded files only when a callback is not a function', async function() {
            let { st, log, opt, round } = mk1(files4)
            await round()
            change()
            opt.funRemove = undefined
            let r = await round()
            assert.deepEqual([r.b, r.bErr, ids(r.add), ids(r.modify), r.remove], [true, true, ['e.txt', 'f.txt'], ['a.txt', 'b.txt'], []])
            assert.deepEqual(log.errors, [{ event: 'proc', msg: 'funRemove is not a function' }])
            assert.deepEqual(readCache(), { 'a.txt': undone('1'), 'b.txt': undone('1'), 'c.txt': undone('1'), 'd.txt': md5('1'), 'e.txt': undoneAdd('1'), 'f.txt': undoneAdd('1') })
            assert.equal(st.calls.length, 4)
        })

        it('[R] should rewrite the cache and report b:false when only the order changed', async function() {
            let { st, opt, round } = mk1(files4)
            await round()
            opt.funGetVfpsSrc = async () => listFiles(`${fdRoot}/src`).reverse()
            let r = await round()
            assert.deepEqual([r.b, r.bErr, r.add, r.modify, r.remove, r.same.length, st.calls], [false, false, [], [], [], 4, []])
            assert.deepEqual(ids(JSON.parse(fs.readFileSync(`${fdRoot}/hash/hash.json`, 'utf8'))), ['d.txt', 'c.txt', 'b.txt', 'a.txt'])
        })

        it('[R] should not fail the round when funPreEnd fails, and still commit', async function() {
            let { log, round } = mk1({ 'a.txt': '1' }, {
                funPreEnd: async () => {
                    throw new Error('pre end')
                },
            })
            let r = await round()
            assert.deepEqual([r.b, r.bErr, 'errs' in r], [true, false, false])
            assert.deepEqual(log.errors, [{ event: 'proc-call-funPreEnd', msg: 'pre end' }])
            assert.deepEqual(readCache(), { 'a.txt': md5('1') })
        })

        it('[R] should still have the undone marks in the cache when funPreEnd is called, and commit after it', async function() {
            let seen = null
            let { round } = mk1(files4, {
                funPreEnd: async () => {
                    seen = readCache()
                },
            })
            await round()
            assert.deepEqual([seen, readCache()], ['a', 'b', 'c', 'd'].reduce(([us, ds], k) => {
                return [{ ...us, [`${k}.txt`]: undoneAdd('1') }, { ...ds, [`${k}.txt`]: md5('1') }]
            }, [{}, {}]))
            change()
            await round()
            assert.deepEqual(seen, { 'a.txt': undone('1'), 'b.txt': undone('1'), 'c.txt': undone('1'), 'd.txt': md5('1'), 'e.txt': undoneAdd('1'), 'f.txt': undoneAdd('1') })
            assert.deepEqual(readCache(), { 'a.txt': md5('2'), 'b.txt': md5('2'), 'd.txt': md5('1'), 'e.txt': md5('1'), 'f.txt': md5('1') })
        })

    })

    //failWrite, 使快取檔寫入失敗
    let failWrite = () => {
        let ori = fs.writeFileSync
        let hit = { n: 0 }
        let isCache = (p) => String(p).replaceAll('\\', '/').includes('/hash/')
        mock.method(fs, 'writeFileSync', function(...args) {
            if (isCache(args[0])) {
                hit.n++
                throw Object.assign(new Error('ENOSPC: no space'), { code: 'ENOSPC' })
            }
            return ori.apply(this, args)
        })
        let oriOpen = fs.openSync
        mock.method(fs, 'openSync', function(...args) {
            if (isCache(args[0]) && args[1] !== 'r') {
                hit.n++
                throw Object.assign(new Error('ENOSPC: no space'), { code: 'ENOSPC' })
            }
            return oriOpen.apply(this, args)
        })
        return hit
    }

    describe('by-nto1', function() {

        let mkN = () => {
            let st = { fail: false, calls: [], boom: new Error('merge') }
            let log = createLog()
            writeFiles(`${fdRoot}/src`, files4)
            let opt = {
                fdFromStorageTempHash: `${fdRoot}/hash`,
                funGetVfpsSrc: async () => listFiles(`${fdRoot}/src`),
                funProc: async (r) => {
                    st.calls.push({ add: ids(r.add), diff: ids(r.diff), del: ids(r.del), same: ids(r.same) })
                    if (st.fail) {
                        throw st.boom
                    }
                },
                srLog: log.srLog,
            }
            let round = async () => {
                st.calls = []
                log.infos.length = 0
                log.errors.length = 0
                return await syncByNTo1(opt)
            }
            return { st, log, opt, round }
        }

        it('[R] should list nothing, mark the changed files as undone and redo all when funProc fails', async function() {
            let { st, log, round } = mkN()
            await round()
            change()
            st.fail = true
            let r = await round()
            let call = { add: ['e.txt', 'f.txt'], diff: ['a.txt', 'b.txt'], del: ['c.txt'], same: ['d.txt'] }
            assert.deepEqual([r.b, r.bErr, r.add, r.modify, r.remove, ids(r.same), r.errs], [false, true, [], [], [], ['d.txt'], [st.boom]])
            assert.deepEqual(log.errors, [{ event: 'proc-modify-call-funProc', msg: 'merge' }])
            assert.deepEqual(log.infos.filter((v) => v.msg === msgPartial), [{ event: 'proc', numFail: 5, msg: msgPartial }])
            assert.deepEqual([st.calls, readCache()], [[call], {
                'a.txt': undone('1'), 'b.txt': undone('1'), 'c.txt': undone('1'), 'd.txt': md5('1'), 'e.txt': undoneAdd('1'), 'f.txt': undoneAdd('1'),
            }])

            st.fail = false
            let r2 = await round()
            assert.deepEqual([r2.b, r2.bErr, 'errs' in r2, ids(r2.add), ids(r2.modify), ids(r2.remove)], [true, false, false, ['e.txt', 'f.txt'], ['a.txt', 'b.txt'], ['c.txt']])
            assert.deepEqual(st.calls, [call])
            assert.deepEqual(log.infos.filter((v) => v.msg === msgPartial), [])
            assert.deepEqual(await round(), { b: false, bErr: false })
        })

        it('[R] should report b:true for each single kind of change', async function() {
            let { round } = mkN()
            await round()
            writeFiles(`${fdRoot}/src`, { 'a.txt': '2' })
            assert.deepEqual([(await round()).b], [true])
            writeFiles(`${fdRoot}/src`, { 'e.txt': '1' })
            assert.deepEqual([(await round()).b], [true])
            fs.rmSync(`${fdRoot}/src/e.txt`)
            assert.deepEqual([(await round()).b], [true])
        })

        it('[R] should send every file as added again when the first round failed', async function() {
            let { st, round } = mkN()
            st.fail = true
            await round()
            assert.deepEqual(readCache(), Object.fromEntries(Object.keys(files4).map((id) => [id, undoneAdd('1')])))
            await round()
            assert.deepEqual(st.calls, [{ add: Object.keys(files4), diff: [], del: [], same: [] }])
        })

        it('[R] should write the cache only before funProc in a round in which it fails, and not at all when it fails again', async function() {
            let { st, round } = mkN()
            let writes = countWrite()
            st.fail = true
            await round()
            assert.equal(writes.n, 1)
            await round()
            assert.equal(writes.n, 1)
            st.fail = false
            await round()
            assert.equal(writes.n, 2)
        })

        let ups = ['a.txt', 'b.txt', 'c.txt', 'd.txt']
        let downs = [...ups].reverse()

        //mkMerge, funProc依當時來源清單之順序逐檔寫出合併結果: st.merged為合併結果內各檔之次序, st.isReversed為來源清單是否反序, st.onHalf於寫出第一檔之後呼叫
        let mkMerge = () => {
            let { st, log, opt, round } = mkN()
            Object.assign(st, { merged: [], isReversed: false, onHalf: async () => {} })
            let list = () => {
                let vs = listFiles(`${fdRoot}/src`)
                return st.isReversed ? vs.reverse() : vs
            }
            opt.funGetVfpsSrc = async () => list()
            opt.funProc = async () => {
                st.calls.push('merge')
                st.merged = []
                for (let { name } of list()) {
                    st.merged.push(name)
                    if (st.merged.length === 1) {
                        await st.onHalf()
                    }
                }
            }
            return { st, log, opt, round }
        }
        let rowsOf = (names, make) => names.map((name) => [name, make('1')])

        //sorted, 各清單內檔名之先後不屬規則
        let sorted = (rows) => ids(rows).sort()

        it('[R] should mark every file as undone before funProc in a round in which only the order changed, and call funProc again in the next round when it fails, until the result has the new order', async function() {
            let { st, log, round } = mkMerge()
            await round()
            assert.deepEqual([st.merged, Object.entries(readCache())], [ups, rowsOf(ups, md5)])

            st.isReversed = true
            let seen = []
            st.onHalf = async () => {
                seen.push(Object.entries(readCache()))
                throw st.boom
            }
            for (let i = 0; i < 2; i++) {
                let r = await round()
                assert.deepEqual([r.b, r.bErr, r.errs, r.modify, st.calls, st.merged], [false, true, [st.boom], [], ['merge'], ['d.txt']])
                assert.deepEqual([seen[i], Object.entries(readCache())], [rowsOf(downs, undone), rowsOf(downs, undone)])

                //numFail為標為須重做之檔數
                assert.deepEqual(log.infos.filter((v) => v.msg === msgPartial), [{ event: 'proc', numFail: 4, msg: msgPartial }])
            }

            st.onHalf = async () => {}
            let r = await round()
            assert.deepEqual([r.b, r.bErr, sorted(r.modify), st.calls, st.merged], [true, false, ups, ['merge'], downs])
            assert.deepEqual(Object.entries(readCache()), rowsOf(downs, md5))
            assert.deepEqual([await round(), st.calls], [{ b: false, bErr: false }, []])
        })

        //breaks: [名稱, 只有順序不同之輪於寫出一部分之後所遇者], 回傳該輪之呼叫(中斷者不落定)
        let breaks = [
            ['funProc fails', async (st, round) => {
                st.onHalf = async () => {
                    throw st.boom
                }
                assert.deepEqual([(await round()).errs, st.merged], [[st.boom], ['d.txt']])
            }],
            ['the process ends during funProc', async (st, round) => {
                let half = createDeferred()
                st.onHalf = async () => {
                    half.open()
                    await new Promise(() => {})
                }
                round()
                await guard(half.pm, 'half')
                assert.deepEqual(st.merged, ['d.txt'])
            }],
            ['the cache cannot be written after funProc', async (st, round) => {
                countWrite(2)
                assert.deepEqual([(await round()).errs.map((e) => [e.message, e.code]), st.merged], [[['failed to write hash cache', 'ENOSPC']], downs])
                mock.restoreAll()
            }],
        ]
        for (let [name, act] of breaks) {
            it(`[R] should call funProc again, and settle after it, when ${name} in a round in which only the order changed, although the former order is back`, async function() {
                let { st, round } = mkMerge()
                await round()
                st.isReversed = true
                await act(st, round)
                assert.deepEqual(Object.entries(readCache()), rowsOf(downs, undone))

                st.isReversed = false
                st.onHalf = async () => {}
                let r = await round()
                assert.deepEqual([r.b, r.bErr, r.add, sorted(r.modify), r.remove, st.calls, st.merged], [true, false, [], ups, [], ['merge'], ups])
                assert.deepEqual(Object.entries(readCache()), rowsOf(ups, md5))
                assert.deepEqual([await round(), st.calls], [{ b: false, bErr: false }, []])
            })
        }

        it('[R] should send no event of files in a round in which only the order changed, and a modify event with every file in the round which redoes it', async function() {
            let { st, opt } = mkMerge()
            let { seq, dones } = await runRounds('by-nto1', opt, {
                rounds: 5,
                onBegin: (n) => {
                    st.isReversed = n === 2
                    if (n === 3) {
                        st.onHalf = async () => {
                            st.onHalf = async () => {}
                            throw st.boom
                        }
                    }
                },
            })
            assert.deepEqual(dones.map((v) => [v.b, v.bErr]), [[true, false], [false, false], [false, true], [true, false], [false, false]])
            let names = ['add', 'modify', 'remove', 'error']
            assert.deepEqual(seq.filter((v) => names.includes(v.name)).map((v) => [v.name, v.name === 'error' ? v.args[0] : sorted(v.args[0])]), [['add', ups], ['error', st.boom], ['modify', ups]])
        })

        it('[R] should write the cache of the files, no matter what funProc does to the lists it is given', async function() {
            let { opt, round } = mkN()
            await round()
            change()
            opt.funProc = async (r) => {
                for (let v of [...r.add, ...r.diff, ...r.del, ...r.same]) {
                    v.id = `x-${v.id}`
                    v.hash = 'x'
                }
                r.add.push({ id: 'y', hash: 'y' })
            }
            await round()
            let cache = Object.fromEntries(listFiles(`${fdRoot}/src`).map((v) => [v.name, md5(fs.readFileSync(v.path, 'utf8'))]))
            assert.deepEqual(readCache(), cache)
        })

        it('[R] should pass hashes without the undone mark to funProc, also when it changes the lists it is given', async function() {
            let { opt, round } = mkN()
            await round()
            fs.rmSync(`${fdRoot}/src/c.txt`)
            let dels = []
            opt.funProc = async (r) => {
                dels.push(r.del.splice(0))
                throw new Error('merge')
            }
            await round()
            await round()
            let del = [{ id: 'c.txt', hash: md5('1') }]
            assert.deepEqual([dels, readCache()['c.txt']], [[del, del], undone('1')])
        })

        it('[R] should call funProc, write the cache before and after it and report b:false when only the order changed', async function() {
            let { st, opt, round } = mkN()
            await round()
            opt.funGetVfpsSrc = async () => listFiles(`${fdRoot}/src`).reverse()
            let writes = countWrite()
            let r = await round()
            assert.deepEqual([r.b, r.bErr, r.add, r.modify, r.remove, sorted(r.same), writes.n], [false, false, [], [], [], ups, 2])
            assert.deepEqual(st.calls.map((v) => [v.add, v.diff, v.del, [...v.same].sort()]), [[[], [], [], ups]])
            assert.deepEqual(Object.entries(readCache()), rowsOf(downs, md5))
            assert.deepEqual([await round(), writes.n], [{ b: false, bErr: false }, 2])
        })

        it('[R] should not call funProc when the cache cannot be written before it in a round in which only the order changed', async function() {
            let { st, round } = mkMerge()
            await round()
            st.isReversed = true
            countWrite(1)
            let r = await round()
            assert.deepEqual([r.errs.map((e) => e.message), st.calls, st.merged, Object.entries(readCache())], [['failed to write hash cache'], [], ups, rowsOf(ups, md5)])
        })

        it('[R] should fail the round when funProc is not a function', async function() {
            let { log, opt, round } = mkN()
            opt.funProc = 5
            let r = await round()
            assert.deepEqual([r.b, r.bErr, r.add, r.modify, r.remove], [false, true, [], [], []])
            assert.deepEqual(log.errors, [{ event: 'proc', msg: 'funProc is not a function' }])
            assert.deepEqual(readCache(), Object.fromEntries(Object.keys(files4).map((id) => [id, undoneAdd('1')])))
        })

    })

    describe('the cache cannot be written', function() {

        for (let mode of ['by-1to1', 'by-nto1']) {
            it(`[R] should call no callback and report one error when the cache cannot be written before them (${mode})`, async function() {
                writeFiles(`${fdRoot}/src`, { 'a.txt': '1' })
                let nProc = 0
                let opt = {
                    fdSrcStorage: `${fdRoot}/src`,
                    fdFromStorageTempHash: `${fdRoot}/hash`,
                    fdSelfStorage: `${fdRoot}/self`,
                    funGetVfpsSrc: async () => listFiles(`${fdRoot}/src`),
                    funProc: async () => {
                        nProc++
                    },
                }
                let hit = failWrite()
                let { seq, dones, errors } = await runRounds(mode, opt, {
                    rounds: 2,
                    onBegin: (n) => {
                        if (n === 2) {
                            mock.restoreAll()
                        }
                    },
                })
                assert.equal(hit.n > 0, true)
                assert.equal(nProc, 1)
                assert.deepEqual(errors.map((e) => [e.message, e.code]), [['failed to write hash cache', 'ENOSPC']])
                assert.deepEqual(dones.map((v) => [v.ok, v.b, v.bErr]), [[false, false, true], [true, true, false]])
                assert.deepEqual(seq.map((v) => v.name), ['error', 'add', 'change', 'change-all'])
                assert.deepEqual(readCache(), { 'a.txt': md5('1') })
            })

            it(`[R] should send the events of processed files, report the error, and redo them although the source is back to its previous content, when the cache cannot be written after them (${mode})`, async function() {
                writeFiles(`${fdRoot}/src`, files4)
                fs.mkdirSync(`${fdRoot}/self`)
                let copy = ({ fpSrc, fpTar }) => fs.copyFileSync(fpSrc, fpTar)
                let remove = ({ fpTar }) => fs.rmSync(fpTar, { force: true })
                let opt = {
                    fdSrcStorage: `${fdRoot}/src`,
                    fdFromStorageTempHash: `${fdRoot}/hash`,
                    fdSelfStorage: `${fdRoot}/self`,
                    funGetVfpsSrc: async () => listFiles(`${fdRoot}/src`),
                    funProc: async (v) => {
                        if (mode === 'by-1to1') {
                            copy(v)
                            return
                        }
                        let toPaths = ({ id }) => ({ fpSrc: `${fdRoot}/src/${id}`, fpTar: `${fdRoot}/self/${id}` })
                        v.add.concat(v.diff).map(toPaths).forEach(copy)
                        v.del.map(toPaths).forEach(remove)
                    },
                    funRemove: async (v) => remove(v),
                }
                let { dones, errors } = await runRounds(mode, opt, {
                    rounds: 4,
                    onBegin: (n) => {
                        if (n === 2) {
                            change()
                            countWrite(2)
                        }
                        if (n === 3) {
                            mock.restoreAll()
                            writeFiles(`${fdRoot}/src`, files4)
                            fs.rmSync(`${fdRoot}/src/e.txt`)
                            fs.rmSync(`${fdRoot}/src/f.txt`)
                        }
                    },
                })
                assert.deepEqual(errors.map((e) => [e.message, e.code]), [['failed to write hash cache', 'ENOSPC']])
                assert.deepEqual(dones.map((v) => [v.ok, v.b, v.bErr]), [[true, true, false], [false, true, true], [true, true, false], [true, false, false]])
                assert.deepEqual(readTree(`${fdRoot}/self`), readTree(`${fdRoot}/src`))
                assert.deepEqual(readCache(), Object.fromEntries(Object.keys(files4).map((id) => [id, md5('1')])))
            })
        }

    })

})
