import assert from 'assert'
import fs from 'fs'
import path from 'path'
import { mock } from 'node:test'
import map from 'lodash-es/map.js'
import filter from 'lodash-es/filter.js'
import sortBy from 'lodash-es/sortBy.js'
import fsTreeFolder from 'wsemi/src/fsTreeFolder.mjs'
import fsDeleteFolder from 'wsemi/src/fsDeleteFolder.mjs'
import fsCopyFile from 'wsemi/src/fsCopyFile.mjs'
import syncByBuffer from '../src/syncByBuffer.mjs'
import syncBy1To1 from '../src/syncBy1To1.mjs'
import syncByNTo1 from '../src/syncByNTo1.mjs'
import WDataSyncer from '../src/WDataSyncer.mjs'
import { createRecorder } from './tools/syncerTraceKit.mjs'


//檔案操作失敗之處置: wsemi之檔案函數失敗時回傳{ error }而不拋錯, 各呼叫點須檢查
//  「失敗即中止」之站點以固定訊息拋錯(系統錯誤碼設於code); 下載歷史之清理刪除失敗只記錄錯誤事件, 本輪照常完成
//  以node:test之mock讓node之fs指定方法於指定路徑拋出帶code之系統錯誤(wsemi經同一個fs物件呼叫), 不依賴作業系統之權限或檔案占用
describe('sync-fs-result', function() {

    let fdRoot = './test/_tmp/sync-fs-result'

    //links, 本案建立之目錄連結, 清除夾具前先拆除連結本身
    let links = []

    let clean = () => {
        for (let fp of links) {
            if (fs.lstatSync(fp, { throwIfNoEntry: false })) {
                fs.rmSync(fp)
            }
        }
        links = []
        fsDeleteFolder(fdRoot)
    }

    beforeEach(function() {
        clean()
        fs.mkdirSync(fdRoot, { recursive: true })
    })

    afterEach(function() {
        mock.restoreAll()
        clean()
    })

    //norm, 路徑分隔字元一律'/'供比對
    let norm = (fp) => String(fp).replaceAll('\\', '/')

    //sysErr, 仿node之系統錯誤: 訊息帶路徑, 另有code
    let sysErr = (code, fp) => {
        return Object.assign(new Error(`${code}: operation failed, '${fp}'`), { code, path: fp })
    }

    //failOn, 令node之fs指定方法於符合match之路徑(第iArg個引數)拋錯, 其他路徑照常; code為null時拋不帶code之錯誤
    let failOn = (method, match, code, iArg = 0) => {
        let orig = fs[method]
        let hit = { n: 0 }
        mock.method(fs, method, function(...args) {
            if (match(norm(args[iArg]))) {
                hit.n++
                throw code === null ? new Error(`failed at '${args[iArg]}'`) : sysErr(code, args[iArg])
            }
            return orig.apply(this, args)
        })
        return hit
    }

    let endsWith = (s) => (fp) => fp.endsWith(s)

    //inHashFolder, hash 檔以原子寫入(同資料夾暫存檔再改名)寫出, 寫入呼叫之路徑為 hash 資料夾下之暫存檔, 故寫入以資料夾比對(讀取仍為 hash.json)
    let inHashFolder = (fp) => fp.includes('/hash/')

    //listFiles, 某夾第一層之檔案內容, 依名稱排序; 夾不存在為空字串
    let snapshot = (fd) => {
        if (!fs.existsSync(fd)) {
            return ''
        }
        let vfps = sortBy(filter(fsTreeFolder(fd, { levelLimit: 1 }), { isFolder: false }), 'name')
        return map(vfps, (v) => `${v.name}=${fs.readFileSync(v.path, 'utf8')}`).join(', ')
    }

    let listNames = (fd) => {
        return sortBy(fs.readdirSync(fd))
    }

    //assertFsError, 拋出者為Error且訊息等於固定文字(不帶路徑), code等於系統錯誤碼或wsemi所給之狀態不合代碼(兩者皆無者不設)
    let assertFsError = (err, msg, code) => {
        assert.strict.deepStrictEqual(err instanceof Error, true)
        assert.strict.deepStrictEqual(err.message, msg)
        assert.strict.deepStrictEqual(err.code, code)
    }

    let catchErr = async (pm) => {
        let err = null
        let ok = false
        await pm.then(() => {
            ok = true
        }, (e) => {
            err = e
        })
        assert.strict.deepStrictEqual(ok, false, 'expected a rejection')
        return err
    }

    let mkLog = () => {
        let errors = []
        return {
            errors,
            srLog: {
                info: () => {},
                error: (e) => {
                    errors.push(e)
                },
            },
        }
    }

    //-------------------------------------------------------------------------

    describe('by-1to1 and by-nto1: reading and writing the hash cache', function() {

        //mkCase, 來源夾(a.txt、b.txt)、hash夾、目標夾與呼叫紀錄
        let mkCase = (mode) => {
            let fdBase = `${fdRoot}/${mode}`
            let fdSrc = `${fdBase}/src`
            let fdHash = `${fdBase}/hash`
            let fdTar = `${fdBase}/tar`
            fs.mkdirSync(fdSrc, { recursive: true })
            fs.writeFileSync(`${fdSrc}/a.txt`, 'A1', 'utf8')
            fs.writeFileSync(`${fdSrc}/b.txt`, 'B1', 'utf8')
            let calls = []
            let lg = mkLog()
            let opt = {
                fdFromStorageTempHash: fdHash,
                funGetVfpsSrc: async () => {
                    return sortBy(filter(fsTreeFolder(fdSrc, { levelLimit: 1 }), { isFolder: false }), 'name')
                },
                srLog: lg.srLog,
            }
            if (mode === 'by-1to1') {
                opt = {
                    ...opt,
                    fdSrcStorage: fdSrc,
                    fdSelfStorage: fdTar,
                    funProc: async ({ fn }, type) => {
                        calls.push(`${type}:${fn}`)
                    },
                    funRemove: async ({ fn }) => {
                        calls.push(`remove:${fn}`)
                    },
                    funPreEnd: async () => {
                        calls.push('preEnd')
                    },
                }
            }
            else {
                opt = {
                    ...opt,
                    funProc: async (r) => {
                        calls.push(`add:${map(r.add, 'id').join('|')} diff:${map(r.diff, 'id').join('|')}`)
                    },
                }
            }
            let run = () => (mode === 'by-1to1' ? syncBy1To1(opt) : syncByNTo1(opt))
            return { fdSrc, fdHash, calls, errors: lg.errors, run }
        }

        for (let mode of ['by-1to1', 'by-nto1']) {

            let sentAll = mode === 'by-1to1' ? ['add:a.txt', 'add:b.txt', 'preEnd'] : ['add:a.txt|b.txt diff:']
            let sentModB = mode === 'by-1to1' ? ['modify:b.txt', 'preEnd'] : ['add: diff:b.txt']

            //Windows上名為保留裝置名或以點、空白結尾之檔: by-1to1、by-nto1不寫出檔案, 只把檔名原樣交給回呼, 由回呼決定略過或改名
            for (let name of ['CON', 'a.', 'b ']) {
                it(`${mode} should pass a source file named '${name}' to the callback by its own name and call it once on Windows`, async function() {
                    if (process.platform !== 'win32') {
                        this.skip() //其他平台為一般名稱
                    }
                    let c = mkCase(mode)
                    await c.run()
                    c.calls.length = 0

                    fs.writeFileSync(`\\\\?\\${path.resolve(c.fdSrc)}\\${name}`, 'X', 'utf8')
                    let r = await c.run()
                    assert.strict.deepStrictEqual([r.b, r.bErr, c.errors], [true, false, []])
                    assert.strict.deepStrictEqual(c.calls, mode === 'by-1to1' ? [`add:${name}`, 'preEnd'] : [`add:${name} diff:`])

                    //已完成者不再處理
                    c.calls.length = 0
                    r = await c.run()
                    assert.strict.deepStrictEqual([r.b, r.bErr], [false, false])
                    assert.strict.deepStrictEqual(c.calls, mode === 'by-1to1' ? ['preEnd'] : [])
                })
            }

            for (let code of ['EPERM', null]) {

                it(`${mode}: should log the fixed message ${code ? `with code ${code}` : 'without a code'} and send nothing when the hash cache cannot be read`, async function() {
                    let c = mkCase(mode)
                    assert.strict.deepStrictEqual((await c.run()).bErr, false)
                    let hash1 = fs.readFileSync(`${c.fdHash}/hash.json`, 'utf8')
                    fs.writeFileSync(`${c.fdSrc}/b.txt`, 'B2', 'utf8')
                    c.calls.length = 0

                    let hit = failOn('readFileSync', endsWith('/hash/hash.json'), code)
                    let rr = await c.run()
                    mock.restoreAll()

                    //讀取失敗: 本輪中止, 固定訊息, 不呼叫任何使用端回呼, 快取不變
                    assert.strict.deepStrictEqual(hit.n, 1)
                    assert.strict.deepStrictEqual(rr, { b: false, bErr: true, errs: rr.errs })
                    assert.strict.deepStrictEqual(map(rr.errs, (e) => [e.message, e.code]), [['failed to read hash cache', code || undefined]])
                    let entry = { event: 'proc', msg: 'failed to read hash cache' }
                    assert.strict.deepStrictEqual(c.errors, [code ? { ...entry, code } : entry])
                    assert.strict.deepStrictEqual(c.calls, [])
                    assert.strict.deepStrictEqual(fs.readFileSync(`${c.fdHash}/hash.json`, 'utf8'), hash1)

                    //下一輪對舊快取比對, 變更不遺失
                    assert.strict.deepStrictEqual((await c.run()).bErr, false)
                    assert.strict.deepStrictEqual(c.calls, sentModB)
                })

            }

            for (let code of ['ENOSPC', null]) {

                it(`${mode}: should log the fixed message ${code ? `with code ${code}` : 'without a code'} , call no callback and send next round when the hash cache cannot be written`, async function() {
                    let c = mkCase(mode)

                    let hit = failOn('writeFileSync', inHashFolder, code)
                    let rr = await c.run()
                    mock.restoreAll()

                    assert.strict.deepStrictEqual(hit.n, 1)
                    assert.strict.deepStrictEqual(rr.bErr, true)
                    let entry = { event: 'proc', msg: 'failed to write hash cache' }
                    assert.strict.deepStrictEqual(c.errors, [code ? { ...entry, code } : entry])
                    assert.strict.deepStrictEqual(c.calls, [])
                    assert.strict.deepStrictEqual(fs.existsSync(`${c.fdHash}/hash.json`), false)

                    //下一輪送出, 快取寫入
                    assert.strict.deepStrictEqual((await c.run()).bErr, false)
                    assert.strict.deepStrictEqual(c.calls, sentAll)
                    assert.strict.deepStrictEqual(fs.existsSync(`${c.fdHash}/hash.json`), true)
                })

            }

            it(`${mode}: should add no code to the log entry when the error of the caller carries a non-string code`, async function() {
                let c = mkCase(mode)
                let lg = mkLog()
                let opt = {
                    fdSrcStorage: c.fdSrc,
                    fdFromStorageTempHash: c.fdHash,
                    fdSelfStorage: `${fdRoot}/${mode}/tar`,
                    funGetVfpsSrc: async () => {
                        throw Object.assign(new Error('list failed'), { code: 11000 })
                    },
                    srLog: lg.srLog,
                }
                let rr = await (mode === 'by-1to1' ? syncBy1To1(opt) : syncByNTo1(opt))
                assert.strict.deepStrictEqual(rr.bErr, true)
                assert.strict.deepStrictEqual(lg.errors, [{ event: 'proc', msg: 'list failed' }])
            })

        }

    })

    //-------------------------------------------------------------------------

    //mkBuf, by-buffer之夾具: 各資料夾、log與一輪之執行
    let mkBuf = (extra = {}) => {
        let fd = {
            hists: `${fdRoot}/hists`,
            states: `${fdRoot}/states`,
            temp: `${fdRoot}/temp`,
            storage: `${fdRoot}/storage`,
            hash: `${fdRoot}/hash`,
        }
        let lg = mkLog()
        let opt = {
            fdFromStorageTempHists: fd.hists,
            fdFromStorageTempHistStates: fd.states,
            fdFromStorageTemp: fd.temp,
            fdFromStorage: fd.storage,
            fdFromStorageHash: fd.hash,
            srLog: lg.srLog,
            ...extra,
        }
        //run, 本輪下載files(檔名->內容)
        let run = (files) => {
            return syncByBuffer(async (fdDw) => {
                for (let [fn, c] of Object.entries(files)) {
                    fs.writeFileSync(`${fdDw}/${fn}`, c, 'utf8')
                }
                return []
            }, opt)
        }
        return { ...fd, errors: lg.errors, opt, run }
    }

    describe('by-buffer: a failed file operation stops the round', function() {

        for (let code of ['EPERM', null]) {

            it(`should reject with the fixed message ${code ? `and code ${code}` : 'and no code'} when the storage hash cannot be written`, async function() {
                let c = mkBuf({ useStorageHash: true })

                let hit = failOn('writeFileSync', inHashFolder, code)
                let err = await catchErr(c.run({ 'a.txt': 'A1' }))
                mock.restoreAll()

                assert.strict.deepStrictEqual(hit.n, 1)
                assertFsError(err, 'failed to write storage hash', code === null ? undefined : code)
                assert.strict.deepStrictEqual(fs.existsSync(`${c.hash}/hash.json`), false)
            })

            it(`should reject with the fixed message ${code ? `and code ${code}` : 'and no code'} when a file cannot be copied to the temporary folder`, async function() {
                let c = mkBuf()
                await c.run({ 'a.txt': 'A1' })

                let hit = failOn('copyFileSync', (fp) => fp.includes('/temp/'), code, 1)
                let err = await catchErr(c.run({ 'a.txt': 'A2' }))
                mock.restoreAll()

                //複製失敗即中止, 儲存區維持上一輪內容
                assert.strict.deepStrictEqual(hit.n, 1)
                assertFsError(err, 'failed to copy file to fdFromStorageTemp', code === null ? undefined : code)
                assert.strict.deepStrictEqual(snapshot(c.storage), 'a.txt=A1')
            })

            it(`should reject with the fixed message ${code ? `and code ${code}` : 'and no code'} when the completion state file cannot be written, keeping the storage as it was`, async function() {
                let c = mkBuf()
                await c.run({ 'a.txt': 'A1' })

                let hit = failOn('writeFileSync', (fp) => fp.includes('/states/'), code)
                let err = await catchErr(c.run({ 'a.txt': 'A2', 'b.txt': 'B1' }))
                mock.restoreAll()

                //不得續行: 否則本輪下載之資料夾被當作未完成而刪除, 並以舊資料同步且回報成功
                assert.strict.deepStrictEqual(hit.n, 1)
                assertFsError(err, 'failed to write completion state file', code === null ? undefined : code)
                assert.strict.deepStrictEqual(snapshot(c.storage), 'a.txt=A1')
                assert.strict.deepStrictEqual(listNames(c.hists).length, 2)
                assert.strict.deepStrictEqual(listNames(c.states).length, 1)

                //下一輪: 失敗輪之資料夾無完成狀態檔而清除, 正常同步
                await c.run({ 'c.txt': 'C1' })
                assert.strict.deepStrictEqual(snapshot(c.storage), 'a.txt=A1, c.txt=C1')
                assert.strict.deepStrictEqual(listNames(c.hists).length, 2)
                assert.strict.deepStrictEqual(listNames(c.hists), listNames(c.states))
                assert.strict.deepStrictEqual(c.errors, [])
            })

            it(`should reject with the fixed message ${code ? `and code ${code}` : 'and no code'} when the temporary folder cannot be cleaned, so a stale file does not reach the storage`, async function() {
                let c = mkBuf({ numKeep: 1 })
                await c.run({ 'a.txt': 'A1' })

                let hit = failOn('unlinkSync', endsWith('/temp/a.txt'), code)
                let err = await catchErr(c.run({ 'b.txt': 'B1' }))
                mock.restoreAll()

                assert.strict.deepStrictEqual(hit.n, 1)
                assertFsError(err, 'failed to clean fdFromStorageTemp', code === null ? undefined : code)
                assert.strict.deepStrictEqual(snapshot(c.storage), 'a.txt=A1')

                //下一輪清空成功, 儲存區只剩保留輪之檔
                await c.run({ 'c.txt': 'C1' })
                assert.strict.deepStrictEqual(snapshot(c.storage), 'c.txt=C1')
            })

        }

        it(`should reject at the creating step when fdFromStorageTemp is a file, even if the round downloads nothing`, async function() {
            let c = mkBuf()
            fs.writeFileSync(c.temp, 'x', 'utf8')

            let err = await catchErr(c.run({}))

            //建立資料夾之結果須檢查(R-FSRESULT-01): 路徑為檔案時於建立步驟即中止, 不續行至清空
            assertFsError(err, 'failed to create fdFromStorageTemp', 'ENOTDIR')
            assert.strict.deepStrictEqual(fs.readFileSync(c.temp, 'utf8'), 'x')
            assert.strict.deepStrictEqual(fs.existsSync(c.storage) ? fs.readdirSync(c.storage) : [], [])
        })

        //讀不到狀態不當成可用(wsemi 1.9.128起之fsCreateFolder)
        it(`should reject at the creating step with the code when the state of fdFromStorage cannot be read, and run normally once it can`, async function() {
            let c = mkBuf()
            await c.run({ 'a.txt': 'A1' })

            let hit = failOn('lstatSync', endsWith('/storage'), 'EACCES')
            let err = await catchErr(c.run({ 'a.txt': 'A2' }))
            mock.restoreAll()

            assert.strict.deepStrictEqual(hit.n >= 1, true)
            assertFsError(err, 'failed to create fdFromStorage', 'EACCES')
            assert.strict.deepStrictEqual(snapshot(c.storage), 'a.txt=A1')

            await c.run({ 'a.txt': 'A2' })
            assert.strict.deepStrictEqual(snapshot(c.storage), 'a.txt=A2')
        })

        //Windows上名為保留裝置名或以點、空白結尾之檔, 其他程式無法開啟或刪除: 該檔略過並記錄, 本輪照常完成, 不改以他名寫出
        let entrySkip = (name) => ({ event: 'proc-kpFile-fromStorageTempHists', name, msg: 'skip, the file name cannot be used on Windows' })

        for (let name of ['CON', 'a.', 'b ']) {
            it(`should leave out a downloaded file named '${name}' on Windows, log it once and synchronize the others`, async function() {
                if (process.platform !== 'win32') {
                    this.skip() //其他平台為一般名稱
                }
                let c = mkBuf({ numKeep: 2 })
                await c.run({ 'old.txt': 'O' })

                let r = await c.run({ [name]: 'X', 'n.txt': 'N1' })
                assert.strict.deepStrictEqual(r, { b: true })
                assert.strict.deepStrictEqual(fs.readdirSync(c.storage).sort(), ['n.txt', 'old.txt'])
                assert.strict.deepStrictEqual(snapshot(c.storage), 'n.txt=N1, old.txt=O')
                assert.strict.deepStrictEqual(c.errors, [entrySkip(name)])

                //保留之2輪皆有該檔, 仍只記錄一次
                c.errors.length = 0
                await c.run({ [name]: 'X2', 'n.txt': 'N2' })
                assert.strict.deepStrictEqual(snapshot(c.storage), 'n.txt=N2')
                assert.strict.deepStrictEqual(c.errors, [entrySkip(name)])

                //保留之2輪皆無該檔者不再記錄
                await c.run({ 'n.txt': 'N3' })
                c.errors.length = 0
                await c.run({ 'n.txt': 'N4' })
                assert.strict.deepStrictEqual([snapshot(c.storage), c.errors], ['n.txt=N4', []])
            })
        }

        it(`should leave the storage as it is when every downloaded file is left out on Windows`, async function() {
            if (process.platform !== 'win32') {
                this.skip() //其他平台為一般名稱
            }
            let c = mkBuf({ numKeep: 1 })
            await c.run({ 'old.txt': 'O' })

            let err = await catchErr(c.run({ 'CON': 'X' }))
            assertFsError(err, 'invalid download result: must have at least one file unless opt.allowEmptySource is true', undefined)
            assert.strict.deepStrictEqual(snapshot(c.storage), 'old.txt=O')
            assert.strict.deepStrictEqual(c.errors, [entrySkip('CON')])
        })

        //略過與否須與複製檔案之函數恰同: 多略過者漏同步, 少略過者中止本輪
        it(`should leave out exactly the names that cannot be copied on Windows`, async function() {
            if (process.platform !== 'win32') {
                this.skip() //其他平台為一般名稱
            }
            let names = ['CON', 'con', 'NUL', 'COM1', 'LPT9', 'CONIN$', 'COM\u00b9', 'a.', 'a..', 'b ', 'c. ', 'nul.txt', 'com10', 'x .txt', '.a', 'd..e', ' f', 'a', 'b', '\u4e2d\u6587.txt']
            let uniq = [...new Map(names.map((v) => [v.toLowerCase(), v])).values()]

            //bads, 逐名以複製函數實測
            let fdFrom = `${fdRoot}/from`
            let fdTo = `${fdRoot}/to`
            fs.mkdirSync(fdFrom)
            fs.mkdirSync(fdTo)
            let bads = uniq.filter((name) => {
                fs.writeFileSync(`${fdFrom}/${name}`, name, 'utf8')
                return fsCopyFile(`${fdFrom}/${name}`, `${fdTo}/${name}`).error
            })
            assert.strict.ok(bads.length >= 5 && bads.length < uniq.length, bads.join())

            let c = mkBuf()
            await c.run(Object.fromEntries(uniq.map((v) => [v, v])))
            assert.strict.deepStrictEqual(c.errors.map((v) => v.name).sort(), [...bads].sort())
            assert.strict.deepStrictEqual(fs.readdirSync(c.storage).sort(), uniq.filter((v) => !bads.includes(v)).sort())
            for (let name of fs.readdirSync(c.storage)) {
                assert.strict.deepStrictEqual(fs.readFileSync(`${c.storage}/${name}`, 'utf8'), name)
            }
        })

        it(`should reject before creating any folder when fdFromStorageTemp is a dangling link`, async function() {
            let c = mkBuf()
            let fdGone = `${fdRoot}/gone`
            fs.mkdirSync(fdGone)
            fs.symlinkSync(path.resolve(fdGone), c.temp, 'junction')
            links.push(c.temp)
            fs.rmdirSync(fdGone)

            let err = await catchErr(c.run({ 'a.txt': 'A1' }))

            //懸空連結無從判定實際位置, 於建立任何資料夾之前即拒絕(R-FD-SEPARATE-01)
            assertFsError(err, 'invalid opt.fdFromStorageTempHists, opt.fdFromStorageTempHistStates, opt.fdFromStorageTemp, opt.fdFromStorage: must be paths whose real location can be read', undefined)
            assert.strict.deepStrictEqual([fs.existsSync(fdGone), fs.existsSync(c.storage)], [false, false])
        })

    })

    //-------------------------------------------------------------------------

    //保留輪數內之歷史夾不是資料夾或無法讀取(R-BUF-HIST-02): 中止本輪而不動儲存區, 只存在於該輪之檔不得因此被移除
    describe('by-buffer: a kept history folder that is not a folder or cannot be read', function() {

        let msg = 'failed to read history folder'
        let name = '20200101000001'

        //mkHist, 已完成一輪: 該輪之歷史夾有old.txt, 儲存區亦有
        let mkHist = async (part) => {
            let c = mkBuf(part)
            fs.mkdirSync(`${c.hists}/${name}`, { recursive: true })
            fs.writeFileSync(`${c.hists}/${name}/old.txt`, 'O', 'utf8')
            fs.mkdirSync(c.states, { recursive: true })
            fs.writeFileSync(`${c.states}/${name}`, 'done', 'utf8')
            fs.mkdirSync(c.storage, { recursive: true })
            fs.writeFileSync(`${c.storage}/old.txt`, 'O', 'utf8')
            return c
        }

        //toLink, 歷史夾移到他處並換成指向該處之連結
        let toLink = (c) => {
            let fp = `${c.hists}/${name}`
            fs.renameSync(fp, `${fdRoot}/moved`)
            fs.symlinkSync(path.resolve(`${fdRoot}/moved`), fp, 'junction')
            links.push(fp)
        }

        //toFolder, 換回資料夾
        let toFolder = (c) => {
            fs.rmSync(links.pop())
            fs.renameSync(fs.existsSync(`${fdRoot}/moved`) ? `${fdRoot}/moved` : `${fdRoot}/gone`, `${c.hists}/${name}`)
        }

        let cases = [
            ['a link to a folder', toLink, toFolder, 'ENOTDIR'],
            ['a link whose target is gone', (c) => {
                toLink(c)
                fs.renameSync(`${fdRoot}/moved`, `${fdRoot}/gone`)
            }, toFolder, 'ENOTDIR'],
            ['a folder that cannot be read', () => {
                failOn('readdirSync', endsWith(`/hists/${name}`), 'EPERM')
            }, () => mock.restoreAll(), 'EPERM'],
        ]
        for (let [kind, breakIt, restore, code] of cases) {

            it(`should reject with the fixed message, leave the storage and the history as they are, and go on after it is restored (${kind})`, async function() {
                let c = await mkHist()
                breakIt(c)
                let err = await catchErr(c.run({ 'n.txt': 'N' }))
                assertFsError(err, msg, code)
                assert.strict.deepStrictEqual([snapshot(c.storage), c.errors, listNames(c.states).includes(name)], ['old.txt=O', [], true])

                restore(c)
                await c.run({ 'm.txt': 'M' })
                assert.strict.deepStrictEqual(snapshot(c.storage), 'm.txt=M, n.txt=N, old.txt=O')
            })

        }

        it(`should only log it when it is beyond numKeep`, async function() {
            let c = await mkHist({ numKeep: 1 })
            toLink(c)
            await c.run({ 'n.txt': 'N' })
            assert.strict.deepStrictEqual(c.errors, [{ event: 'proc-numKeep-fromStorageTempHists', name, msg: 'failed to delete history folder', code: 'ENOTDIR' }])
            assert.strict.deepStrictEqual([snapshot(c.storage), snapshot(`${fdRoot}/moved`)], ['n.txt=N', 'old.txt=O'])
        })

        //kinds: [名稱, 歷史夾移走後, 以何物占其名稱], 目標不存在之連結與檔案於列舉結果內不是資料夾
        let kinds = [
            ['a link to a folder', (fp) => fs.symlinkSync(path.resolve(`${fdRoot}/moved`), fp, 'junction')],
            ['a link whose target is gone', (fp) => fs.symlinkSync(path.resolve(`${fdRoot}/gone`), fp, 'junction')],
            ['a file', (fp) => fs.writeFileSync(fp, 'F', 'utf8')],
        ]
        for (let [kind, put] of kinds) {
            it(`should be tried again in every round when it is beyond numKeep, and be deleted once it is a folder (${kind})`, async function() {
                let c = mkBuf({ numKeep: 1 })
                await c.run({ 'o.txt': 'O' })
                let [nm] = listNames(c.hists)
                let fp = `${c.hists}/${nm}`
                fs.renameSync(fp, `${fdRoot}/moved`)
                put(fp)
                links.push(fp)

                //第一輪起完成狀態檔即已刪除, 其後各輪仍須再試
                for (let i = 0; i < 3; i++) {
                    c.errors.length = 0
                    await c.run({ 'n.txt': `N${i}` })
                    assert.strict.deepStrictEqual(c.errors.map(({ event, name, msg }) => [event, name, msg]), [['proc-numKeep-fromStorageTempHists', nm, 'failed to delete history folder']])
                    assert.strict.deepStrictEqual([snapshot(c.storage), snapshot(`${fdRoot}/moved`), listNames(c.states).includes(nm)], [`n.txt=N${i}`, 'o.txt=O', false])
                }

                fs.rmSync(links.pop())
                fs.renameSync(`${fdRoot}/moved`, fp)
                c.errors.length = 0
                await c.run({ 'n.txt': 'N3' })
                assert.strict.deepStrictEqual([c.errors, listNames(c.hists).includes(nm)], [[], false])
            })
        }

        it(`should leave files not named as a history alone and log nothing for them`, async function() {
            let c = mkBuf({ numKeep: 1 })
            fs.mkdirSync(c.hists, { recursive: true })
            let names = ['1234567890123456789', '123456789012345678901', '12345678901234567890.txt', 'note.txt']
            for (let name of names) {
                fs.writeFileSync(`${c.hists}/${name}`, 'keep', 'utf8')
            }
            for (let i = 0; i < 3; i++) {
                await c.run({ 'n.txt': `N${i}` })
            }
            assert.strict.deepStrictEqual(c.errors, [])
            assert.strict.deepStrictEqual(names.filter((name) => fs.readFileSync(`${c.hists}/${name}`, 'utf8') === 'keep'), names)
            assert.strict.deepStrictEqual([snapshot(c.storage), listNames(c.hists).length], ['n.txt=N2', names.length + 1])
        })

        it(`should make WDataSyncer send one error event and fail the round`, async function() {
            let c = await mkHist()
            toLink(c)
            let rec = createRecorder()
            let evs = []
            let ev = WDataSyncer('by-buffer', {
                ...c.opt,
                funGetFiles: async (fdDw) => {
                    fs.writeFileSync(`${fdDw}/n.txt`, 'N', 'utf8')
                },
                timeInterval: 20,
                onTrace: rec.onTrace,
            })
            for (let k of ['error', 'change', 'change-all']) {
                ev.on(k, (v) => evs.push([k, v.message]))
            }
            try {
                let done = await rec.next((e) => e.type === 'done', 'done')
                ev.clear()
                assert.strict.deepStrictEqual([done.ok, evs], [false, [['error', msg]]])
                assert.strict.deepStrictEqual(c.errors, [{ event: 'compareAndSync', msg, code: 'ENOTDIR' }])
                assert.strict.deepStrictEqual(snapshot(c.storage), 'old.txt=O')
            }
            finally {
                ev.clear()
            }
        })

    })

    //-------------------------------------------------------------------------

    //下載歷史之清理刪除失敗: 該項目本輪已不採用, 本輪照常完成並記錄錯誤事件, 之後各輪再清除
    describe('by-buffer: a failed clean-up of the download history is logged and does not stop the round', function() {

        let nameA = '20200101000001'
        let nameB = '20200101000002'

        let entry = (name, msg, code) => {
            let e = { event: 'proc-numKeep-fromStorageTempHists', name, msg }
            return code ? { ...e, code } : e
        }

        let msgFd = 'failed to delete history folder'
        let msgFp = 'failed to delete completion state file'

        let seedFolder = (c, name, fn, v) => {
            fs.mkdirSync(`${c.hists}/${name}`, { recursive: true })
            fs.writeFileSync(`${c.hists}/${name}/${fn}`, v, 'utf8')
        }

        let seedState = (c, name) => {
            fs.mkdirSync(c.states, { recursive: true })
            fs.writeFileSync(`${c.states}/${name}`, 'done', 'utf8')
        }

        for (let code of ['EBUSY', null]) {

            it(`pairing: should log ${code ? `code ${code}` : 'no code'} for an unfinished folder that cannot be deleted, keep its files out of the storage, and delete it later`, async function() {
                let c = mkBuf()
                seedFolder(c, nameB, 'partial.txt', 'PARTIAL')

                let hit = failOn('rmSync', endsWith(`/hists/${nameB}`), code)
                let rr = await c.run({ 'r.txt': 'R1' })
                mock.restoreAll()

                assert.strict.deepStrictEqual(hit.n, 1)
                assert.strict.deepStrictEqual(rr, { b: true })
                assert.strict.deepStrictEqual(c.errors, [entry(nameB, msgFd, code)])
                assert.strict.deepStrictEqual(snapshot(c.storage), 'r.txt=R1')
                assert.strict.deepStrictEqual(listNames(c.hists).includes(nameB), true)

                c.errors.length = 0
                await c.run({ 's.txt': 'S1' })
                assert.strict.deepStrictEqual(c.errors, [])
                assert.strict.deepStrictEqual(listNames(c.hists).includes(nameB), false)
                assert.strict.deepStrictEqual(snapshot(c.storage), 'r.txt=R1, s.txt=S1')
            })

            it(`pairing: should log ${code ? `code ${code}` : 'no code'} for an orphan state file that cannot be deleted, and delete it later`, async function() {
                let c = mkBuf()
                seedState(c, nameA)

                let hit = failOn('unlinkSync', endsWith(`/states/${nameA}`), code)
                let rr = await c.run({ 'r.txt': 'R1' })
                mock.restoreAll()

                assert.strict.deepStrictEqual(hit.n, 1)
                assert.strict.deepStrictEqual(rr, { b: true })
                assert.strict.deepStrictEqual(c.errors, [entry(nameA, msgFp, code)])
                assert.strict.deepStrictEqual(listNames(c.states).includes(nameA), true)

                c.errors.length = 0
                await c.run({ 's.txt': 'S1' })
                assert.strict.deepStrictEqual(c.errors, [])
                assert.strict.deepStrictEqual(listNames(c.states).includes(nameA), false)
            })

            it(`numKeep: should log ${code ? `code ${code}` : 'no code'} for an evicted folder that cannot be deleted, keep its files out of the storage, and delete it later`, async function() {
                let c = mkBuf({ numKeep: 1 })
                seedFolder(c, nameA, 'a.txt', 'A')
                seedState(c, nameA)

                let hit = failOn('rmSync', endsWith(`/hists/${nameA}`), code)
                let rr = await c.run({ 'r.txt': 'R1' })
                mock.restoreAll()

                assert.strict.deepStrictEqual(hit.n, 1)
                assert.strict.deepStrictEqual(rr, { b: true })
                assert.strict.deepStrictEqual(c.errors, [entry(nameA, msgFd, code)])
                assert.strict.deepStrictEqual(snapshot(c.storage), 'r.txt=R1')
                assert.strict.deepStrictEqual(listNames(c.hists).includes(nameA), true)
                assert.strict.deepStrictEqual(listNames(c.states).includes(nameA), false)

                c.errors.length = 0
                await c.run({ 's.txt': 'S1' })
                assert.strict.deepStrictEqual(c.errors, [])
                assert.strict.deepStrictEqual(listNames(c.hists).includes(nameA), false)
                assert.strict.deepStrictEqual(snapshot(c.storage), 's.txt=S1')
            })

            it(`numKeep: should log ${code ? `code ${code}` : 'no code'} for an evicted state file that cannot be deleted, and delete it later`, async function() {
                let c = mkBuf({ numKeep: 1 })
                seedFolder(c, nameA, 'a.txt', 'A')
                seedState(c, nameA)

                let hit = failOn('unlinkSync', endsWith(`/states/${nameA}`), code)
                let rr = await c.run({ 'r.txt': 'R1' })
                mock.restoreAll()

                assert.strict.deepStrictEqual(hit.n, 1)
                assert.strict.deepStrictEqual(rr, { b: true })
                assert.strict.deepStrictEqual(c.errors, [entry(nameA, msgFp, code)])
                assert.strict.deepStrictEqual(snapshot(c.storage), 'r.txt=R1')
                assert.strict.deepStrictEqual(listNames(c.states).includes(nameA), true)

                c.errors.length = 0
                await c.run({ 's.txt': 'S1' })
                assert.strict.deepStrictEqual(c.errors, [])
                assert.strict.deepStrictEqual(listNames(c.states).includes(nameA), false)
            })

        }

        it(`numKeep: should keep an evicted round out of the storage when neither its folder nor its state file can be deleted, and delete both later`, async function() {
            let c = mkBuf({ numKeep: 1 })
            seedFolder(c, nameA, 'a.txt', 'A')
            seedState(c, nameA)

            failOn('rmSync', endsWith(`/hists/${nameA}`), 'EBUSY')
            failOn('unlinkSync', endsWith(`/states/${nameA}`), 'EPERM')
            await c.run({ 'r.txt': 'R1' })
            mock.restoreAll()

            assert.strict.deepStrictEqual(c.errors, [entry(nameA, msgFd, 'EBUSY'), entry(nameA, msgFp, 'EPERM')])
            assert.strict.deepStrictEqual(snapshot(c.storage), 'r.txt=R1')

            c.errors.length = 0
            await c.run({ 's.txt': 'S1' })
            assert.strict.deepStrictEqual(c.errors, [])
            assert.strict.deepStrictEqual(listNames(c.hists).includes(nameA), false)
            assert.strict.deepStrictEqual(listNames(c.states).includes(nameA), false)
            assert.strict.deepStrictEqual(snapshot(c.storage), 's.txt=S1')
        })

        it(`should log a dangling link in the state folder that cannot be deleted as a file, in every round, and finish the round`, async function() {
            let c = mkBuf()
            let fdGone = `${fdRoot}/gone`
            let fpLink = `${c.states}/${nameA}`
            fs.mkdirSync(fdGone)
            fs.mkdirSync(c.states, { recursive: true })
            fs.symlinkSync(path.resolve(fdGone), fpLink, 'junction')
            links.push(fpLink)
            fs.rmdirSync(fdGone)

            let rr = await c.run({ 'r.txt': 'R1' })
            assert.strict.deepStrictEqual(rr, { b: true })
            assert.strict.deepStrictEqual(c.errors, [entry(nameA, msgFp, 'EINVAL')])
            assert.strict.deepStrictEqual(snapshot(c.storage), 'r.txt=R1')

            c.errors.length = 0
            await c.run({ 's.txt': 'S1' })
            assert.strict.deepStrictEqual(c.errors, [entry(nameA, msgFp, 'EINVAL')])
        })

        it(`should log an unfinished history entry that is a link to a folder, leave the link target untouched and keep its files out of the storage`, async function() {
            let c = mkBuf()
            let fdOut = `${fdRoot}/outside`
            let fpLink = `${c.hists}/${nameB}`
            fs.mkdirSync(fdOut)
            fs.writeFileSync(`${fdOut}/ext.txt`, 'EXT', 'utf8')
            fs.mkdirSync(c.hists, { recursive: true })
            fs.symlinkSync(path.resolve(fdOut), fpLink, 'junction')
            links.push(fpLink)

            let rr = await c.run({ 'r.txt': 'R1' })

            assert.strict.deepStrictEqual(rr, { b: true })
            assert.strict.deepStrictEqual(c.errors, [entry(nameB, msgFd, 'ENOTDIR')])
            assert.strict.deepStrictEqual(snapshot(fdOut), 'ext.txt=EXT')
            assert.strict.deepStrictEqual(snapshot(c.storage), 'r.txt=R1')
        })

    })

    //-------------------------------------------------------------------------

    describe('WDataSyncer by-buffer: the error of a failed file operation', function() {

        it(`should emit an error carrying the fixed message and code, and log both`, async function() {
            let c = mkBuf()
            let rec = createRecorder()
            let errs = []

            failOn('copyFileSync', (fp) => fp.includes('/temp/'), 'EBUSY', 1)
            let ev = WDataSyncer('by-buffer', {
                ...c.opt,
                funGetFiles: async (fdDw) => {
                    fs.writeFileSync(`${fdDw}/a.txt`, 'A1', 'utf8')
                    return []
                },
                timeInterval: 20,
                onTrace: rec.onTrace,
            })
            ev.on('error', (e) => errs.push(e))

            try {
                let fail = await rec.next((e) => e.type === 'fail', 'fail')
                ev.clear()
                assert.strict.deepStrictEqual(fail.msg, 'failed to copy file to fdFromStorageTemp')
                assertFsError(errs[0], 'failed to copy file to fdFromStorageTemp', 'EBUSY')
                assert.strict.deepStrictEqual(c.errors[0], { event: 'compareAndSync', msg: 'failed to copy file to fdFromStorageTemp', code: 'EBUSY' })
            }
            finally {
                ev.clear()
            }
        })

        it(`should add no code to the log entry when the error carries a non-string code`, async function() {
            let c = mkBuf()
            let rec = createRecorder()
            let ev = WDataSyncer('by-buffer', {
                ...c.opt,
                funGetFiles: async () => {
                    throw Object.assign(new Error('download failed'), { code: 11000 })
                },
                timeInterval: 20,
                onTrace: rec.onTrace,
            })
            ev.on('error', () => {})

            try {
                await rec.next((e) => e.type === 'fail', 'fail')
                ev.clear()
                assert.strict.deepStrictEqual(c.errors[0], { event: 'compareAndSync', msg: 'download failed' })
            }
            finally {
                ev.clear()
            }
        })

    })

})
