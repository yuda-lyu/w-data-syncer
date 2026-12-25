//sync-empty-source.test.mjs: 規則帳本R-SYNC-EMPTY-01(來源為空之判定)與R-SYNC-NONARRAY-01(funGetVfpsSrc須回傳陣列)之測試
//  規則: 來源沒有任何檔案而目標端已有舊資料者, 預設該輪失敗而不刪除; opt.allowEmptySource為true才依空清單刪除; 該選項給了而非布林即拒絕; by-1to1新增之回呼以失敗結束者不算舊資料; 新增之處理中斷或處理後快取未寫成者, 與by-nto1整批處理失敗者, 可能已寫出而仍算
//  each it標註之[R]為對應之規則句, 斷言為該句之翻譯, 非現狀指紋
import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { spawnSync } from 'child_process'
import { mock } from 'node:test'
import fsSyncFolder from 'wsemi/src/fsSyncFolder.mjs'
import syncBy1To1 from '../src/syncBy1To1.mjs'
import syncByNTo1 from '../src/syncByNTo1.mjs'
import syncByBuffer from '../src/syncByBuffer.mjs'
import { createFolder, removeFolder, writeFiles, readTree, listFiles, createLog } from './tools/syncFixture.mjs'


let msgArray = 'invalid funGetVfpsSrc result: must be an array'
let msgEmpty = 'invalid funGetVfpsSrc result: must have at least one file unless opt.allowEmptySource is true'
let msgOpt = 'invalid opt.allowEmptySource: must be a boolean'
let msgBuffer = 'invalid download result: must have at least one file unless opt.allowEmptySource is true'


describe('sync-empty-source', function() {

    let fdRoot = ''

    beforeEach(function() {
        fdRoot = createFolder('sync-empty-source')
    })

    afterEach(function() {
        mock.restoreAll()
        removeFolder(fdRoot)
    })

    //modes, 以檔案清單為來源之兩種模式; 處理函數皆把來源檔同步至fdSelf, 使[目標檔不變]可觀察
    let modes = [
        {
            name: 'by-1to1',
            run: syncBy1To1,
            mkOpt: (st) => ({
                fdSrcStorage: `${fdRoot}/src`,
                fdSelfStorage: `${fdRoot}/self`,
                funProc: async ({ fpSrc, fpTar }) => {
                    st.nCall++
                    fs.copyFileSync(fpSrc, fpTar)
                },
                funRemove: async ({ fpTar }) => {
                    st.nCall++
                    fs.rmSync(fpTar, { force: true })
                },
            }),
        },
        {
            name: 'by-nto1',
            run: syncByNTo1,
            mkOpt: (st) => ({
                funProc: async (r) => {
                    st.nCall++
                    fs.mkdirSync(`${fdRoot}/self`, { recursive: true })
                    for (let v of [...r.add, ...r.diff]) {
                        fs.copyFileSync(`${fdRoot}/src/${v.id}`, `${fdRoot}/self/${v.id}`)
                    }
                    for (let v of r.del) {
                        fs.rmSync(`${fdRoot}/self/${v.id}`, { force: true })
                    }
                },
            }),
        },
    ]

    //mk, 建立來源2檔並先同步一輪, 其後由st.list決定清單
    let mk = async (mode, optAdd = {}) => {
        let st = { nCall: 0, list: () => listFiles(`${fdRoot}/src`) }
        let log = createLog()
        writeFiles(`${fdRoot}/src`, { 'a.txt': 'A', 'b.txt': 'B' })
        let opt = {
            fdFromStorageTempHash: `${fdRoot}/hash`,
            funGetVfpsSrc: async () => st.list(),
            srLog: log.srLog,
            ...mode.mkOpt(st),
        }
        let r = await mode.run(opt)
        assert.deepEqual([r.b, r.bErr, r.add.map((v) => v.id)], [true, false, ['a.txt', 'b.txt']])
        st.nCall = 0
        return { st, log, opt: { ...opt, ...optAdd }, snap: () => [readTree(`${fdRoot}/self`), readTree(`${fdRoot}/hash`)] }
    }

    for (let mode of modes) {

        describe(mode.name, function() {

            it('[R] should fail the round and delete nothing when the source list is empty while files were synced before', async function() {
                let { st, log, opt, snap } = await mk(mode)
                let before = snap()
                st.list = () => []
                let r = await mode.run(opt)
                assert.deepEqual([r.b, r.bErr, r.errs.map((e) => e.message)], [false, true, [msgEmpty]])
                assert.deepEqual(log.errors, [{ event: 'proc', msg: msgEmpty }])
                assert.equal(st.nCall, 0)
                assert.deepEqual(snap(), before)

                //來源恢復後照常
                st.list = () => listFiles(`${fdRoot}/src`)
                assert.deepEqual(await mode.run(opt), { b: false, bErr: false })
            })

            it('[R] should fail in the same way when only one file was synced before', async function() {
                let { st, opt, snap } = await mk(mode)
                fs.rmSync(`${fdRoot}/src/b.txt`)
                let r1 = await mode.run(opt)
                assert.deepEqual([r1.bErr, r1.remove.map((v) => v.id)], [false, ['b.txt']])
                let before = snap()
                st.list = () => []
                let r2 = await mode.run(opt)
                assert.deepEqual([r2.b, r2.bErr, r2.errs.map((e) => e.message)], [false, true, [msgEmpty]])
                assert.deepEqual(snap(), before)
            })

            for (let [name, v] of [['{}', {}], ['{ a: 1 }', { a: 1 }], ['undefined', undefined], ['null', null], [`'abc'`, 'abc'], ['5', 5]]) {
                it(`[R] should fail the round and delete nothing when funGetVfpsSrc returns ${name}`, async function() {
                    let { st, log, opt, snap } = await mk(mode, { allowEmptySource: true })
                    let before = snap()
                    st.list = () => v
                    let r = await mode.run(opt)
                    assert.deepEqual([r.b, r.bErr, r.errs.map((e) => e.message)], [false, true, [msgArray]])
                    assert.deepEqual(log.errors, [{ event: 'proc', msg: msgArray }])
                    assert.equal(st.nCall, 0)
                    assert.deepEqual(snap(), before)
                })
            }

            it('[R] should accept an empty source list when nothing was synced before', async function() {
                let { st, log, opt } = await mk(mode)
                st.list = () => []
                fs.rmSync(`${fdRoot}/hash/hash.json`)
                assert.deepEqual(await mode.run(opt), { b: false, bErr: false })
                fs.writeFileSync(`${fdRoot}/hash/hash.json`, '[]')
                assert.deepEqual(await mode.run(opt), { b: false, bErr: false })
                assert.deepEqual(log.errors, [])
                assert.equal(st.nCall, 0)
            })

            //mkUndone, 先放入files並同步一輪, 其中新增a.txt時已寫出部分內容才失敗; 其後之回呼照常
            let mkUndone = async (files) => {
                let st = { nCall: 0 }
                let isBad = true
                let c = mode.mkOpt(st)
                writeFiles(`${fdRoot}/src`, files)
                let opt = {
                    fdFromStorageTempHash: `${fdRoot}/hash`,
                    funGetVfpsSrc: async () => listFiles(`${fdRoot}/src`),
                    ...c,
                    funProc: async (...args) => {
                        if (isBad && (mode.name === 'by-nto1' || args[0].fn === 'a.txt')) {
                            writeFiles(`${fdRoot}/self`, { 'a.txt': 'half' })
                            throw new Error('disk')
                        }
                        return await c.funProc(...args)
                    },
                }
                let r = await mode.run(opt)
                assert.equal(r.bErr, true)
                isBad = false
                return opt
            }

            //assertKept, 來源清單為空時該輪以固定訊息失敗, 目標檔與快取皆不變
            let assertKept = async (opt, names) => {
                let before = [readTree(`${fdRoot}/self`), readTree(`${fdRoot}/hash`)]
                assert.deepEqual(before[0].map(([name]) => name), names)
                let nCall = 0
                let count = async () => {
                    nCall++
                }
                let r = await mode.run({ ...opt, funGetVfpsSrc: async () => [], funProc: count, funRemove: count })
                assert.deepEqual([r.b, r.bErr, r.errs.map((e) => e.message), nCall], [false, true, [msgEmpty], 0])
                assert.deepEqual([readTree(`${fdRoot}/self`), readTree(`${fdRoot}/hash`)], before)
            }

            //逐檔處理者(by-1to1)分得出新增確實以失敗結束, 其檔案不算舊資料
            if (mode.name === 'by-1to1') {

                it('[R] should handle the deletion as usual when the source list is empty and adding every file ended in a failure', async function() {
                    let opt = await mkUndone({ 'a.txt': 'A' })
                    assert.deepEqual(readTree(`${fdRoot}/self`), [['a.txt', 'half']])
                    fs.rmSync(`${fdRoot}/src/a.txt`)
                    let r = await mode.run(opt)
                    assert.deepEqual([r.bErr, 'errs' in r, r.remove.map((v) => v.id)], [false, false, ['a.txt']])
                    assert.deepEqual([readTree(`${fdRoot}/self`), readTree(`${fdRoot}/hash`)], [[], [['hash.json', '[]']]])
                })

                it('[R] should still handle the deletion with an empty source list after removing such a file failed', async function() {
                    let opt = await mkUndone({ 'a.txt': 'A' })
                    fs.rmSync(`${fdRoot}/src/a.txt`)
                    let { funProc, funRemove } = opt
                    let fail = async () => {
                        throw new Error('disk')
                    }
                    Object.assign(opt, { funProc: fail, funRemove: fail })
                    let r1 = await mode.run(opt)
                    assert.deepEqual([r1.bErr, r1.errs.map((e) => e.message), readTree(`${fdRoot}/self`)], [true, ['disk'], [['a.txt', 'half']]])
                    Object.assign(opt, { funProc, funRemove })
                    let r2 = await mode.run(opt)
                    assert.deepEqual([r2.bErr, r2.remove.map((v) => v.id), readTree(`${fdRoot}/self`)], [false, ['a.txt'], []])
                })

            }

            //整批處理者(by-nto1)失敗時分不出哪些檔案已寫出, 一律算舊資料
            if (mode.name === 'by-nto1') {

                it('[R] should fail the round and keep the files already written when funProc failed after writing them and the source list is then empty', async function() {
                    writeFiles(`${fdRoot}/src`, { 'a.txt': 'A', 'b.txt': 'B', 'c.txt': 'C', 'd.txt': 'D', 'e.txt': 'E' })
                    let opt = {
                        fdFromStorageTempHash: `${fdRoot}/hash`,
                        funGetVfpsSrc: async () => listFiles(`${fdRoot}/src`),
                        ...mode.mkOpt({ nCall: 0 }),
                    }

                    //寫完4檔後來源離線
                    let r = await mode.run({
                        ...opt,
                        funProc: async ({ add }) => {
                            for (let { id } of add.slice(0, 4)) {
                                writeFiles(`${fdRoot}/self`, { [id]: fs.readFileSync(`${fdRoot}/src/${id}`, 'utf8') })
                            }
                            throw new Error('offline')
                        },
                    })
                    assert.deepEqual([r.bErr, r.errs.map((e) => e.message)], [true, ['offline']])
                    await assertKept(opt, ['a.txt', 'b.txt', 'c.txt', 'd.txt'])

                    //來源恢復後全部重做
                    let r2 = await mode.run(opt)
                    assert.deepEqual([r2.bErr, r2.add.map((v) => v.id)], [false, ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt']])
                    assert.deepEqual(readTree(`${fdRoot}/self`), readTree(`${fdRoot}/src`))
                })

                it('[R] should fail the round when the source is really emptied after every adding failed, and clean up only when opt.allowEmptySource is true', async function() {
                    let opt = await mkUndone({ 'a.txt': 'A' })
                    fs.rmSync(`${fdRoot}/src/a.txt`)
                    await assertKept(opt, ['a.txt'])
                    let r = await mode.run({ ...opt, allowEmptySource: true })
                    assert.deepEqual([r.bErr, r.remove.map((v) => v.id)], [false, ['a.txt']])
                    assert.deepEqual([readTree(`${fdRoot}/self`), readTree(`${fdRoot}/hash`)], [[], [['hash.json', '[]']]])
                })

            }

            //mkNew, 尚未同步過之來源3檔
            let mkNew = () => {
                writeFiles(`${fdRoot}/src`, { 'a.txt': 'A', 'b.txt': 'B', 'c.txt': 'C' })
                return {
                    fdFromStorageTempHash: `${fdRoot}/hash`,
                    funGetVfpsSrc: async () => listFiles(`${fdRoot}/src`),
                    ...mode.mkOpt({ nCall: 0 }),
                }
            }

            it('[R] should fail the round and keep the files already written when the process ended during the first round and the source list is then empty', async function() {
                let opt = mkNew()
                let r = spawnSync(process.execPath, [path.resolve('./test/tools/exitInRound.mjs'), mode.name, fdRoot], { windowsHide: true, encoding: 'utf8' })
                assert.deepEqual([r.status, r.stderr], [9, ''])
                await assertKept(opt, mode.name === 'by-1to1' ? ['a.txt', 'b.txt'] : ['a.txt', 'b.txt', 'c.txt'])

                //來源恢復後全部重做
                let r2 = await mode.run(opt)
                assert.deepEqual([r2.bErr, r2.add.map((v) => v.id)], [false, ['a.txt', 'b.txt', 'c.txt']])
                assert.deepEqual(readTree(`${fdRoot}/self`), readTree(`${fdRoot}/src`))
            })

            it('[R] should fail the round and keep the files already written when the cache could not be written after the first round and the source list is then empty', async function() {
                let opt = mkNew()
                let n = 0
                let ori = fs.renameSync
                mock.method(fs, 'renameSync', function(...args) {
                    if (path.basename(String(args[1])) === 'hash.json') {
                        n++
                        if (n === 2) {
                            throw Object.assign(new Error('ENOSPC: no space'), { code: 'ENOSPC' })
                        }
                    }
                    return ori.apply(this, args)
                })
                let r = await mode.run(opt)
                mock.restoreAll()
                assert.deepEqual([n, r.bErr, r.errs.map((e) => [e.message, e.code])], [2, true, [['failed to write hash cache', 'ENOSPC']]])
                await assertKept(opt, ['a.txt', 'b.txt', 'c.txt'])
            })

            it('[R] should fail the round when a file of an interrupted round was redone without success and the source list is then empty', async function() {
                let opt = mkNew()
                await mode.run(opt)
                let fp = `${fdRoot}/hash/hash.json`
                fs.writeFileSync(fp, JSON.stringify(JSON.parse(fs.readFileSync(fp, 'utf8')).map((v) => ({ ...v, hash: `undone-add:${v.hash}` }))))
                let r = await mode.run({
                    ...opt,
                    funProc: async () => {
                        throw new Error('disk')
                    },
                })
                assert.equal(r.bErr, true)
                await assertKept(opt, ['a.txt', 'b.txt', 'c.txt'])
            })

            it('[R] should fail the round when the source list is empty and a file synced before was changed or removed without success', async function() {
                let { st, opt, snap } = await mk(mode)
                let { funProc } = opt
                writeFiles(`${fdRoot}/src`, { 'a.txt': 'A2', 'b.txt': 'B2' })
                opt.funProc = async () => {
                    throw new Error('disk')
                }
                assert.equal((await mode.run(opt)).bErr, true)
                opt.funProc = funProc
                let before = snap()
                st.list = () => []
                let r = await mode.run(opt)
                assert.deepEqual([r.b, r.bErr, r.errs.map((e) => e.message), st.nCall], [false, true, [msgEmpty], 0])
                assert.deepEqual(snap(), before)
            })

            it('[R] should still delete a file missing from a non-empty list', async function() {
                let { st, opt, snap } = await mk(mode)
                st.list = () => listFiles(`${fdRoot}/src`).slice(0, 1)
                let r = await mode.run(opt)
                assert.deepEqual([r.b, r.bErr, r.remove.map((v) => v.id)], [true, false, ['b.txt']])
                assert.deepEqual(snap()[0], [['a.txt', 'A']])
            })

            it('[R] should delete by an empty list when opt.allowEmptySource is true, and settle in the next round', async function() {
                let { st, opt, snap } = await mk(mode, { allowEmptySource: true })
                st.list = () => []
                let r = await mode.run(opt)
                assert.deepEqual([r.b, r.bErr, r.remove.map((v) => v.id)], [true, false, ['a.txt', 'b.txt']])
                assert.deepEqual(snap(), [[], [['hash.json', '[]']]])
                assert.deepEqual(await mode.run(opt), { b: false, bErr: false })
            })

        })

    }

    describe('opt.allowEmptySource', function() {

        let getThrow = () => Object.defineProperty({}, 'allowEmptySource', {
            enumerable: true,
            get: () => {
                throw new Error('getter')
            },
        })

        //invalids, 給了而非布林; mkOpt產生只含該鍵之opt片段(以描述子併入, 不觸發getter)
        let invalids = [
            [`'true'`, () => ({ allowEmptySource: 'true' })],
            ['1', () => ({ allowEmptySource: 1 })],
            ['{}', () => ({ allowEmptySource: {} })],
            ['a throwing getter', getThrow],
        ]
        let merge = (opt, part) => Object.defineProperties({ ...opt }, Object.getOwnPropertyDescriptors(part))

        for (let mode of modes) {
            for (let [name, mkPart] of invalids) {
                it(`[R] should refuse ${name} before creating any folder (${mode.name})`, async function() {
                    let st = { nCall: 0 }
                    let nList = 0
                    writeFiles(`${fdRoot}/src`, { 'a.txt': 'A' })
                    let opt = merge({
                        ...mode.mkOpt(st),
                        fdFromStorageTempHash: `${fdRoot}/hash`,
                        funGetVfpsSrc: async () => {
                            nList++
                            return []
                        },
                    }, mkPart())
                    let r = await mode.run(opt)
                    assert.deepEqual([r.b, r.bErr, r.errs.map((e) => e.message)], [false, true, [msgOpt]])
                    assert.deepEqual([nList, st.nCall], [0, 0])
                    assert.deepEqual(readTree(fdRoot), [['src', null], ['src/a.txt', 'A']])
                })
            }

            for (let [name, mkPart] of [['undefined', () => ({ allowEmptySource: undefined })], ['null', () => ({ allowEmptySource: null })], ['false', () => ({ allowEmptySource: false })]]) {
                it(`[R] should treat ${name} as not allowed (${mode.name})`, async function() {
                    let { st, opt } = await mk(mode, mkPart())
                    st.list = () => []
                    let r = await mode.run(opt)
                    assert.deepEqual([r.b, r.errs.map((e) => e.message), st.nCall], [false, [msgEmpty], 0])
                })
            }

            it(`[R] should not read the option from Object.prototype (${mode.name})`, async function() {
                let { st, opt } = await mk(mode)
                st.list = () => []
                // eslint-disable-next-line no-extend-native
                Object.prototype.allowEmptySource = true
                try {
                    let r = await mode.run(opt)
                    assert.deepEqual([r.b, r.errs.map((e) => e.message), st.nCall], [false, [msgEmpty], 0])
                }
                finally {
                    delete Object.prototype.allowEmptySource
                }
            })
        }

        for (let [name, mkPart] of invalids) {
            it(`[R] should refuse ${name} before creating any folder (by-buffer)`, async function() {
                let nDw = 0
                let opt = merge({
                    fdFromStorageTempHists: `${fdRoot}/hists`,
                    fdFromStorageTempHistStates: `${fdRoot}/states`,
                    fdFromStorageTemp: `${fdRoot}/temp`,
                    fdFromStorage: `${fdRoot}/storage`,
                }, mkPart())
                await assert.rejects(syncByBuffer(async () => {
                    nDw++
                }, opt), { message: msgOpt })
                assert.equal(nDw, 0)
                assert.deepEqual(readTree(fdRoot), [])
            })
        }

    })

    describe('by-buffer', function() {

        //mkBuffer, 每輪下載內容由files決定(null代表該輪下載不到檔案); useFun為是否使用funSyncStorage
        let mkBuffer = (optAdd = {}, useFun = false) => {
            let st = { files: null, nSync: 0 }
            let opt = {
                fdFromStorageTempHists: `${fdRoot}/hists`,
                fdFromStorageTempHistStates: `${fdRoot}/states`,
                fdFromStorageTemp: `${fdRoot}/temp`,
                fdFromStorage: `${fdRoot}/storage`,
                ...optAdd,
            }
            if (useFun) {
                opt.funSyncStorage = async (fdTemp, fdStorage) => {
                    st.nSync++
                    return await fsSyncFolder(fdTemp, fdStorage)
                }
            }
            let round = async (files) => {
                return await syncByBuffer(async (fdDw) => {
                    if (files) {
                        writeFiles(fdDw, files)
                    }
                }, opt)
            }
            return { st, opt, round, storage: () => readTree(`${fdRoot}/storage`) }
        }
        let files = { 'a.txt': 'A', 'b.txt': 'B' }
        let kept = [['a.txt', 'A'], ['b.txt', 'B']]

        for (let useFun of [false, true]) {

            let tag = useFun ? 'with funSyncStorage' : 'without funSyncStorage'

            it(`[R] should keep the storage and fail every round once all kept rounds are empty (numKeep 1, ${tag})`, async function() {
                let { st, round, storage } = mkBuffer({ numKeep: 1 }, useFun)
                assert.deepEqual(await round(files), { b: true })
                for (let i = 0; i < 3; i++) {
                    await assert.rejects(round(null), { message: msgBuffer })
                    assert.deepEqual(storage(), kept)
                }
                assert.equal(st.nSync, useFun ? 1 : 0)

                //之後下載到檔案即恢復
                assert.deepEqual(await round({ 'a.txt': 'A2' }), { b: true })
                assert.deepEqual(storage(), [['a.txt', 'A2']])
            })

            it(`[R] should keep the storage while an earlier kept round still has files, then fail (numKeep 2, ${tag})`, async function() {
                let { round, storage } = mkBuffer({ numKeep: 2 }, useFun)
                assert.deepEqual(await round(files), { b: true })
                assert.deepEqual(await round(null), { b: false })
                assert.deepEqual(storage(), kept)
                await assert.rejects(round(null), { message: msgBuffer })
                assert.deepEqual(storage(), kept)
            })

        }

        it('[R] should accept rounds without files when the storage is empty', async function() {
            let { round, storage } = mkBuffer()
            assert.deepEqual(await round(null), { b: false })
            assert.deepEqual(await round(null), { b: false })
            assert.deepEqual(storage(), [])
        })

        it('[R] should clear the storage when opt.allowEmptySource is true', async function() {
            let { round, storage } = mkBuffer({ numKeep: 1, allowEmptySource: true })
            await round(files)
            assert.deepEqual(await round(null), { b: true })
            assert.deepEqual(storage(), [])
        })

        it('[R] should count a sub folder in the storage as an item', async function() {
            let { round, storage } = mkBuffer({ numKeep: 1 })
            fs.mkdirSync(`${fdRoot}/storage/sub`, { recursive: true })
            await assert.rejects(round(null), { message: msgBuffer })
            assert.deepEqual(storage(), [['sub', null]])
        })

        it('[R] should fail with a fixed message and the system code when the storage cannot be listed', async function() {
            let { round, storage } = mkBuffer({ numKeep: 1 })
            await round(files)
            let ori = fs.readdirSync
            let nHit = 0
            mock.method(fs, 'readdirSync', function(...args) {
                if (path.resolve(String(args[0])) === path.resolve(`${fdRoot}/storage`)) {
                    nHit++
                    throw Object.assign(new Error('EACCES: denied, scandir'), { code: 'EACCES' })
                }
                return ori.apply(this, args)
            })
            await assert.rejects(round(null), { message: 'failed to list fdFromStorage', code: 'EACCES' })
            assert.equal(nHit, 1)
            mock.restoreAll()
            assert.deepEqual(storage(), kept)
        })

        it('[R] should follow a link used as the storage', async function() {
            let fdReal = `${fdRoot}/real`
            writeFiles(fdReal, { 'x.txt': 'X' })
            fs.symlinkSync(fdReal, `${fdRoot}/storage`, 'junction')
            let { round } = mkBuffer({ numKeep: 1 })
            await assert.rejects(round(null), { message: msgBuffer })
            assert.deepEqual(readTree(fdReal), [['x.txt', 'X']])
        })

    })

})
