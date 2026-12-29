import assert from 'assert'
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { mock } from 'node:test'
import map from 'lodash-es/map.js'
import filter from 'lodash-es/filter.js'
import sortBy from 'lodash-es/sortBy.js'
import fsTreeFolder from 'wsemi/src/fsTreeFolder.mjs'
import fsDeleteFolder from 'wsemi/src/fsDeleteFolder.mjs'
import nowms2strp from 'wsemi/src/nowms2strp.mjs'
import syncByBuffer from '../src/syncByBuffer.mjs'
import syncBy1To1 from '../src/syncBy1To1.mjs'
import syncByNTo1 from '../src/syncByNTo1.mjs'


//快取檔(hash.json)之讀寫與資料夾建立 [P4、P7、DS9、DS10、DS15] (規則帳本R-FSRESULT-01、R-CACHE-READ-01)
//  P4: 快取檔無法解析時之訊息為固定文字(JSON.parse之訊息帶有檔案內容片段), 處置不變(本輪中止、記錄於proc、bErr為true、快取不動)
//  P7: 資料夾建立失敗時以固定訊息中止本輪(1to1與nto1記錄於proc並使bErr為true, by-buffer拋錯), 不續行
//  DS9: 快取檔以原子寫入(同資料夾暫存檔再改名), 檔案內容與檔名不變, 寫入中途失敗時原檔仍完整
//  DS10: by-buffer之儲存區hash檔經同一讀取函數, 不存在或無法解析者視為與實際內容不同
//  DS15: 本輪名稱之序號只依名稱中確為整數之序號計
//  故障以node:test之mock讓node之fs指定方法於指定路徑拋錯(wsemi經同一個fs物件呼叫), 不依賴作業系統之權限或檔案占用
describe('sync-cache-file', function() {

    let fdRoot = './test/_tmp/sync-cache-file'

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
        mock.timers.reset()
        clean()
    })

    let norm = (fp) => String(fp).replaceAll('\\', '/')

    let sysErr = (code, fp) => {
        return Object.assign(new Error(`${code}: operation failed, '${fp}'`), { code, path: fp })
    }

    //failOn, 令node之fs指定方法於符合match之路徑(第0個引數)拋錯, 其他路徑照常; code為null時拋不帶code之錯誤; before於拋錯前呼叫(可先寫出半份內容)
    let failOn = (method, match, code, before = null) => {
        let orig = fs[method]
        let hit = { n: 0 }
        mock.method(fs, method, function(...args) {
            if (match(norm(args[0]))) {
                hit.n++
                if (before) {
                    before(orig, args)
                }
                throw code === null ? new Error(`failed at '${args[0]}'`) : sysErr(code, args[0])
            }
            return orig.apply(this, args)
        })
        return hit
    }

    let endsWith = (s) => (fp) => fp.endsWith(s)

    let md5 = (s) => crypto.createHash('md5').update(s).digest('hex')

    //hashJson, 由檔案內容獨立算出之快取檔原文(不經被測物): 依檔名排序之 [{ id, hash }] 之JSON.stringify(不縮排、無換行)
    let hashJson = (files) => {
        return JSON.stringify(Object.keys(files).sort().map((id) => ({ id, hash: md5(files[id]) })))
    }

    let listNames = (fd) => sortBy(fs.readdirSync(fd))

    //notFiles, hash檔之位置上不是檔案之各情形: put(hash檔路徑, 可用以放置連結目標之資料夾)放入該項目, 回傳取其現況之函數; 末項為寫入失敗之代碼(wsemi所給)
    let mkLink = (fdTar, fp) => {
        fs.symlinkSync(path.resolve(fdTar), fp, 'junction')
        links.push(fp)
    }
    let notFiles = [
        ['a folder', (fp) => {
            fs.mkdirSync(fp)
            fs.writeFileSync(`${fp}/x`, 'X', 'utf8')
            return () => [fs.lstatSync(fp).isDirectory(), listNames(fp)]
        }, 'EISDIR'],
        ['a link to a folder', (fp, fdBase) => {
            fs.mkdirSync(`${fdBase}/real`, { recursive: true })
            fs.writeFileSync(`${fdBase}/real/x`, 'X', 'utf8')
            mkLink(`${fdBase}/real`, fp)
            return () => [fs.lstatSync(fp).isSymbolicLink(), listNames(`${fdBase}/real`)]
        }, 'EINVAL'],
        ['a link whose target does not exist', (fp, fdBase) => {
            mkLink(`${fdBase}/gone`, fp)
            return () => [fs.lstatSync(fp).isSymbolicLink(), fs.existsSync(`${fdBase}/gone`)]
        }, 'EINVAL'],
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

    let assertFsError = (err, msg, code) => {
        assert.strict.deepStrictEqual(err instanceof Error, true)
        assert.strict.deepStrictEqual(err.message, msg)
        assert.strict.deepStrictEqual(err.code, code)
    }

    //-------------------------------------------------------------------------

    //mkCase, 來源夾(a.txt、b.txt)、hash夾、目標夾; opt之funProc等只記錄呼叫
    let mkCase = (id, mode) => {
        let fdBase = `${fdRoot}/${id}`
        let fdSrc = `${fdBase}/src`
        let fdTar = `${fdBase}/tar`
        let fdHash = `${fdBase}/hash`
        fs.mkdirSync(fdSrc, { recursive: true })
        fs.writeFileSync(`${fdSrc}/a.txt`, 'A1', 'utf8')
        fs.writeFileSync(`${fdSrc}/b.txt`, 'B1', 'utf8')
        let calls = []
        let lg = mkLog()
        let opt = {
            fdFromStorageTempHash: fdHash,
            funGetVfpsSrc: async () => {
                calls.push('list')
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
        let sentAll = mode === 'by-1to1' ? ['list', 'add:a.txt', 'add:b.txt'] : ['list', 'add:a.txt|b.txt diff:']
        let sentModB = mode === 'by-1to1' ? ['list', 'modify:b.txt'] : ['list', 'add: diff:b.txt']
        return { fdBase, fdSrc, fdTar, fdHash, fpHash: `${fdHash}/hash.json`, calls, info: lg.info, errors: lg.errors, opt, run, sentAll, sentModB }
    }

    for (let mode of ['by-1to1', 'by-nto1']) {

        //---------------------------------------------------------------------

        describe(`${mode}: the hash cache file`, function() {

            it('should write the list { id, hash } as compact JSON with the same bytes and name as before, and leave no other file in the folder', async function() {
                let c = mkCase(`bytes-${mode}`, mode)

                let rr = await c.run()
                assert.strict.deepStrictEqual(rr.bErr, false)
                assert.strict.deepStrictEqual(listNames(c.fdHash), ['hash.json'])
                assert.strict.deepStrictEqual(fs.readFileSync(c.fpHash).equals(Buffer.from(hashJson({ 'a.txt': 'A1', 'b.txt': 'B1' }), 'utf8')), true)

                //改寫(取代既有檔)
                fs.writeFileSync(`${c.fdSrc}/b.txt`, 'B2', 'utf8')
                rr = await c.run()
                assert.strict.deepStrictEqual(rr.bErr, false)
                assert.strict.deepStrictEqual(listNames(c.fdHash), ['hash.json'])
                assert.strict.deepStrictEqual(fs.readFileSync(c.fpHash).equals(Buffer.from(hashJson({ 'a.txt': 'A1', 'b.txt': 'B2' }), 'utf8')), true)
            })

            it('should keep the hash cache file when a round has no change, and not write it again', async function() {
                let c = mkCase(`nochange-${mode}`, mode)
                await c.run()
                let t0 = fs.statSync(c.fpHash).mtimeMs
                let hit = failOn('writeFileSync', (fp) => fp.includes('/hash/'), 'EPERM')

                let rr = await c.run()
                mock.restoreAll()

                assert.strict.deepStrictEqual(hit.n, 0)
                assert.strict.deepStrictEqual(rr.bErr, false)
                assert.strict.deepStrictEqual(fs.statSync(c.fpHash).mtimeMs, t0)
            })

            //P4: 內容無法解析時之訊息不得帶出檔案內容片段
            it('should log the fixed message without any part of the file content when the hash cache is not valid JSON', async function() {
                let c = mkCase(`bad-msg-${mode}`, mode)
                await c.run()
                fs.writeFileSync(c.fpHash, 'LEAKMARK-7c1e is not json', 'utf8')
                c.calls.length = 0
                c.errors.length = 0

                await c.run()

                assert.strict.deepStrictEqual(c.errors, [{ event: 'proc', msg: 'failed to read hash cache' }])
                assert.strict.deepStrictEqual(JSON.stringify([c.info, c.errors]).includes('LEAKMARK'), false)
            })

            //P4: 解析失敗後之流程維持(本輪中止, 不呼叫回呼, 快取不動, 修復後下一輪照常)
            it('should stop the round, call nothing and leave the cache untouched when the hash cache is not valid JSON, and recover once it is valid again', async function() {
                let c = mkCase(`bad-flow-${mode}`, mode)
                await c.run()
                let good = fs.readFileSync(c.fpHash, 'utf8')
                let bad = '[{"id":"a.txt",'
                fs.writeFileSync(c.fpHash, bad, 'utf8')
                fs.writeFileSync(`${c.fdSrc}/b.txt`, 'B2', 'utf8')
                c.calls.length = 0
                c.errors.length = 0

                let rr = await c.run()

                assert.strict.deepStrictEqual([rr.b, rr.bErr], [false, true])
                assert.strict.deepStrictEqual(c.calls, [])
                assert.strict.deepStrictEqual(map(c.errors, 'event'), ['proc'])
                assert.strict.deepStrictEqual(c.errors[0].code, undefined)
                assert.strict.deepStrictEqual(fs.readFileSync(c.fpHash, 'utf8'), bad)
                assert.strict.deepStrictEqual(listNames(c.fdHash), ['hash.json'])
                let done = filter(c.info, { event: 'proc', msg: 'done' })
                assert.strict.deepStrictEqual(done.length >= 1 && typeof done[done.length - 1].timeSpent === 'string', true)

                //修復為上一輪之內容: 下一輪對其比對, b.txt之變更不遺失
                fs.writeFileSync(c.fpHash, good, 'utf8')
                c.errors.length = 0
                rr = await c.run()
                assert.strict.deepStrictEqual([rr.b, rr.bErr, c.errors], [true, false, []])
                assert.strict.deepStrictEqual(c.calls, c.sentModB)
            })

            //取狀態失敗(占用、無權)不等於沒有快取: 視同首次執行會全量重送, 已移除之檔不再刪除, 且快取被覆寫
            for (let code of ['EPERM', 'EBUSY']) {
                it(`should stop the round, call nothing and leave the cache untouched when the state of the hash cache cannot be read (${code}), and send only the changes once it can`, async function() {
                    let c = mkCase(`state-${code}-${mode}`, mode)
                    await c.run()
                    let good = fs.readFileSync(c.fpHash, 'utf8')
                    fs.writeFileSync(`${c.fdSrc}/b.txt`, 'B2', 'utf8')
                    c.calls.length = 0
                    c.errors.length = 0

                    let hits = [failOn('lstatSync', endsWith('/hash/hash.json'), code), failOn('statSync', endsWith('/hash/hash.json'), code)]
                    let rr = await c.run()
                    mock.restoreAll()

                    assert.strict.deepStrictEqual(hits[0].n > 0, true)
                    assert.strict.deepStrictEqual([rr.b, rr.bErr, map(rr.errs, 'message'), map(rr.errs, 'code')], [false, true, ['failed to read hash cache'], [code]])
                    assert.strict.deepStrictEqual(c.errors, [{ event: 'proc', msg: 'failed to read hash cache', code }])
                    assert.strict.deepStrictEqual(c.calls, [])
                    assert.strict.deepStrictEqual([fs.readFileSync(c.fpHash, 'utf8'), listNames(c.fdHash)], [good, ['hash.json']])

                    c.errors.length = 0
                    rr = await c.run()
                    assert.strict.deepStrictEqual([rr.b, rr.bErr, c.errors], [true, false, []])
                    assert.strict.deepStrictEqual(c.calls, c.sentModB)
                })
            }

            //P4: fsReadJson移除一個檔首BOM後解析(Windows之編輯器存UTF-8時所加)
            it('should read a hash cache that starts with a BOM and send nothing when the files did not change', async function() {
                let c = mkCase(`bom-${mode}`, mode)
                await c.run()
                let bomBytes = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), fs.readFileSync(c.fpHash)])
                fs.writeFileSync(c.fpHash, bomBytes)
                c.calls.length = 0
                c.errors.length = 0

                let rr = await c.run()

                assert.strict.deepStrictEqual([rr.b, rr.bErr, c.errors], [false, false, []])
                assert.strict.deepStrictEqual(c.calls, ['list'])
                assert.strict.deepStrictEqual(fs.readFileSync(c.fpHash).equals(bomBytes), true)
            })

            //DS9: 寫到一半失敗時原檔仍完整
            it('should keep the previous hash cache complete when writing the new one fails halfway, leave no temporary file, call no callback, and send next round', async function() {
                let c = mkCase(`half-${mode}`, mode)
                await c.run()
                let good = fs.readFileSync(c.fpHash, 'utf8')
                fs.writeFileSync(`${c.fdSrc}/b.txt`, 'B2', 'utf8')
                c.calls.length = 0

                //寫入時先寫出半份內容再拋錯(如磁碟空間不足)
                let hit = failOn('writeFileSync', (fp) => fp.includes('/hash/'), 'ENOSPC', (orig, args) => orig(args[0], String(args[1]).slice(0, 7), ...args.slice(2)))
                let rr = await c.run()
                mock.restoreAll()

                assert.strict.deepStrictEqual(hit.n, 1)
                assert.strict.deepStrictEqual(rr.bErr, true)
                assert.strict.deepStrictEqual(c.errors, [{ event: 'proc', msg: 'failed to write hash cache', code: 'ENOSPC' }])
                assert.strict.deepStrictEqual(c.calls, ['list'])
                assert.strict.deepStrictEqual(fs.readFileSync(c.fpHash, 'utf8'), good)
                assert.strict.deepStrictEqual(listNames(c.fdHash), ['hash.json'])

                //下一輪送出並寫入
                c.calls.length = 0
                c.errors.length = 0
                rr = await c.run()
                assert.strict.deepStrictEqual([rr.bErr, c.errors], [false, []])
                assert.strict.deepStrictEqual(c.calls, c.sentModB)
                assert.strict.deepStrictEqual(fs.readFileSync(c.fpHash, 'utf8'), hashJson({ 'a.txt': 'A1', 'b.txt': 'B2' }))
            })

            //DS9: 改名取代失敗(如目標被他行程開著)時以固定訊息記錄, 原檔不動, 暫存檔清除
            it('should log the fixed message with the code, keep the previous cache and leave no temporary file when replacing the hash cache fails', async function() {
                let c = mkCase(`rename-${mode}`, mode)
                await c.run()
                let good = fs.readFileSync(c.fpHash, 'utf8')
                fs.writeFileSync(`${c.fdSrc}/b.txt`, 'B2', 'utf8')
                c.errors.length = 0

                let hit = failOn('renameSync', (fp) => fp.includes('/hash/'), 'EPERM')
                let rr = await c.run()
                mock.restoreAll()

                assert.strict.deepStrictEqual(hit.n >= 1, true)
                assert.strict.deepStrictEqual(rr.bErr, true)
                assert.strict.deepStrictEqual(c.errors, [{ event: 'proc', msg: 'failed to write hash cache', code: 'EPERM' }])
                assert.strict.deepStrictEqual(fs.readFileSync(c.fpHash, 'utf8'), good)
                assert.strict.deepStrictEqual(listNames(c.fdHash), ['hash.json'])
            })

            //P7之副作用檢查: 資料夾為指向既有資料夾之連結者照常使用(改前即如此), 不因檢查建立結果而新增失敗
            it('should work as before when the hash folder is a link to an existing folder', async function() {
                let c = mkCase(`link-${mode}`, mode)
                let fdReal = `${c.fdBase}/real`
                fs.mkdirSync(fdReal, { recursive: true })
                fs.symlinkSync(path.resolve(fdReal), c.fdHash, 'junction')
                links.push(c.fdHash)

                let rr = await c.run()

                assert.strict.deepStrictEqual([rr.bErr, c.errors], [false, []])
                assert.strict.deepStrictEqual(c.calls, c.sentAll)
                assert.strict.deepStrictEqual(fs.readFileSync(`${fdReal}/hash.json`, 'utf8'), hashJson({ 'a.txt': 'A1', 'b.txt': 'B1' }))
            })

            //快取檔之位置不是檔案者視同沒有快取(不當成讀取失敗), 於呼叫任何回呼之前之寫入即失敗而中止, 該項目不動
            for (let [name, put, code] of notFiles) {
                it(`should fail with the fixed message of writing before any callback, and keep what is there, when ${name} is at the place of the hash cache`, async function() {
                    let c = mkCase(`notfile-${mode}`, mode)
                    fs.mkdirSync(c.fdHash, { recursive: true })
                    let snap = put(c.fpHash, c.fdBase)
                    let before = snap()

                    let rr = await c.run()

                    assert.strict.deepStrictEqual([rr.b, rr.bErr, map(rr.errs, 'message')], [false, true, ['failed to write hash cache']])
                    assert.strict.deepStrictEqual(c.errors, [{ event: 'proc', msg: 'failed to write hash cache', code }])
                    assert.strict.deepStrictEqual(c.calls, ['list'])
                    assert.strict.deepStrictEqual([snap(), listNames(c.fdHash)], [before, ['hash.json']])
                })
            }

        })

        //---------------------------------------------------------------------

        //P7: 資料夾建立失敗即以固定訊息中止本輪(同本函數之錯誤處置: 記錄於proc, bErr為true), 不呼叫任何使用端函數
        describe(`${mode}: a folder that cannot be created stops the round`, function() {

            let folders = mode === 'by-1to1' ? [['fdFromStorageTempHash', 'hash'], ['fdSelfStorage', 'tar']] : [['fdFromStorageTempHash', 'hash']]

            for (let [optKey, name] of folders) {

                it(`should log 'failed to create ${optKey}' and send nothing when a file is at the place of the folder`, async function() {
                    let c = mkCase(`mk-file-${optKey}-${mode}`, mode)
                    fs.writeFileSync(`${c.fdBase}/${name}`, 'x', 'utf8')

                    let rr = await c.run()

                    assert.strict.deepStrictEqual([rr.b, rr.bErr], [false, true])
                    assert.strict.deepStrictEqual(c.errors, [{ event: 'proc', msg: `failed to create ${optKey}`, code: 'ENOTDIR' }])
                    assert.strict.deepStrictEqual(c.calls, [])
                    assert.strict.deepStrictEqual(fs.readFileSync(`${c.fdBase}/${name}`, 'utf8'), 'x')
                })

                for (let code of ['EPERM', null]) {

                    it(`should log 'failed to create ${optKey}' ${code ? `with code ${code}` : 'without a code'} and send nothing when the folder cannot be created`, async function() {
                        let c = mkCase(`mk-sys-${optKey}-${mode}-${code}`, mode)

                        let hit = failOn('mkdirSync', endsWith(`/${name}`), code)
                        let rr = await c.run()
                        mock.restoreAll()

                        assert.strict.deepStrictEqual(hit.n, 1)
                        assert.strict.deepStrictEqual([rr.b, rr.bErr], [false, true])
                        let entry = { event: 'proc', msg: `failed to create ${optKey}` }
                        assert.strict.deepStrictEqual(c.errors, [code ? { ...entry, code } : entry])
                        assert.strict.deepStrictEqual(c.calls, [])
                        assert.strict.deepStrictEqual(fs.existsSync(c.fpHash), false)

                        //可建立後下一輪照常
                        c.errors.length = 0
                        rr = await c.run()
                        assert.strict.deepStrictEqual([rr.bErr, c.errors], [false, []])
                        assert.strict.deepStrictEqual(c.calls, c.sentAll)
                    })

                }

            }

            it('should create the missing folders and log nothing when they can be created', async function() {
                let c = mkCase(`mk-ok-${mode}`, mode)

                let rr = await c.run()

                assert.strict.deepStrictEqual([rr.bErr, c.errors], [false, []])
                assert.strict.deepStrictEqual(fs.statSync(c.fdHash).isDirectory(), true)
                if (mode === 'by-1to1') {
                    assert.strict.deepStrictEqual(fs.statSync(c.fdTar).isDirectory(), true)
                }
            })

        })

    }

    it('by-1to1: should stop at the first folder that cannot be created, in the order of creation (hash folder before the self storage)', async function() {
        let c = mkCase('mk-order', 'by-1to1')
        fs.writeFileSync(`${c.fdBase}/hash`, 'x', 'utf8')
        fs.writeFileSync(`${c.fdBase}/tar`, 'y', 'utf8')

        let rr = await c.run()

        assert.strict.deepStrictEqual([rr.b, rr.bErr], [false, true])
        assert.strict.deepStrictEqual(c.errors, [{ event: 'proc', msg: 'failed to create fdFromStorageTempHash', code: 'ENOTDIR' }])
        assert.strict.deepStrictEqual(c.calls, [])
    })

    //-------------------------------------------------------------------------

    //mkBuf, by-buffer之夾具; run以本輪下載files(檔名->內容)
    let mkBuf = (extra = {}) => {
        let fd = {
            hists: `${fdRoot}/hists`,
            states: `${fdRoot}/states`,
            temp: `${fdRoot}/temp`,
            storage: `${fdRoot}/storage`,
            hash: `${fdRoot}/hash`,
        }
        let lg = mkLog()
        let calls = []
        let opt = {
            fdFromStorageTempHists: fd.hists,
            fdFromStorageTempHistStates: fd.states,
            fdFromStorageTemp: fd.temp,
            fdFromStorage: fd.storage,
            fdFromStorageHash: fd.hash,
            srLog: lg.srLog,
            ...extra,
        }
        let run = (files) => {
            return syncByBuffer(async (fdDw) => {
                calls.push(path.basename(fdDw))
                for (let [fn, c] of Object.entries(files)) {
                    fs.writeFileSync(`${fdDw}/${fn}`, c, 'utf8')
                }
                return []
            }, opt)
        }
        return { ...fd, calls, errors: lg.errors, info: lg.info, opt, run, fpHash: `${fd.hash}/hash.json` }
    }

    let snapshot = (fd) => {
        if (!fs.existsSync(fd)) {
            return ''
        }
        let vfps = sortBy(filter(fsTreeFolder(fd, { levelLimit: 1 }), { isFolder: false }), 'name')
        return map(vfps, (v) => `${v.name}=${fs.readFileSync(v.path, 'utf8')}`).join(', ')
    }

    describe('by-buffer: a folder that cannot be created rejects the round', function() {

        let folders = [
            ['fdFromStorageTempHists', 'hists', {}],
            ['fdFromStorageTempHistStates', 'states', {}],
            ['fdFromStorageTemp', 'temp', {}],
            ['fdFromStorage', 'storage', {}],
            ['fdFromStorageHash', 'hash', { useStorageHash: true }],
        ]

        for (let [optKey, name, extra] of folders) {

            it(`should reject with 'failed to create ${optKey}' and call funGetFiles never when a file is at the place of the folder`, async function() {
                let c = mkBuf(extra)
                fs.writeFileSync(`${fdRoot}/${name}`, 'x', 'utf8')

                let err = await catchErr(c.run({ 'a.txt': 'A1' }))

                assertFsError(err, `failed to create ${optKey}`, 'ENOTDIR')
                assert.strict.deepStrictEqual(c.calls, [])
                assert.strict.deepStrictEqual(fs.readFileSync(`${fdRoot}/${name}`, 'utf8'), 'x')
            })

            for (let code of ['EPERM', null]) {

                it(`should reject with 'failed to create ${optKey}' ${code ? `and code ${code}` : 'and no code'} when the folder cannot be created, and run normally once it can`, async function() {
                    let c = mkBuf(extra)

                    let hit = failOn('mkdirSync', endsWith(`/${name}`), code)
                    let err = await catchErr(c.run({ 'a.txt': 'A1' }))
                    mock.restoreAll()

                    assert.strict.deepStrictEqual(hit.n, 1)
                    assertFsError(err, `failed to create ${optKey}`, code === null ? undefined : code)
                    assert.strict.deepStrictEqual(c.calls, [])
                    assert.strict.deepStrictEqual(snapshot(c.storage), '')

                    let r = await c.run({ 'a.txt': 'A1' })
                    assert.strict.deepStrictEqual(r, { b: true })
                    assert.strict.deepStrictEqual(snapshot(c.storage), 'a.txt=A1')
                })

            }

        }

        it('should not need the hash folder when useStorageHash is not given, even if a file is at its place', async function() {
            let c = mkBuf()
            fs.writeFileSync(c.hash, 'x', 'utf8')

            let r = await c.run({ 'a.txt': 'A1' })

            assert.strict.deepStrictEqual(r, { b: true })
            assert.strict.deepStrictEqual(snapshot(c.storage), 'a.txt=A1')
        })

        for (let code of ['EPERM', null]) {

            it(`should reject with 'failed to create download folder' ${code ? `and code ${code}` : 'and no code'} and call funGetFiles never when the folder of this round cannot be created, leaving no state file`, async function() {
                let c = mkBuf()
                await c.run({ 'a.txt': 'A1' })
                c.calls.length = 0
                let namesBefore = listNames(c.hists)

                let hit = failOn('mkdirSync', (fp) => /\/hists\/\d{20}$/.test(fp), code)
                let err = await catchErr(c.run({ 'b.txt': 'B1' }))
                mock.restoreAll()

                assert.strict.deepStrictEqual(hit.n, 1)
                assertFsError(err, 'failed to create download folder', code === null ? undefined : code)
                assert.strict.deepStrictEqual(c.calls, [])
                assert.strict.deepStrictEqual(listNames(c.hists), namesBefore)
                assert.strict.deepStrictEqual(listNames(c.states).length, 1)
                assert.strict.deepStrictEqual(snapshot(c.storage), 'a.txt=A1')

                //下一輪照常
                let r = await c.run({ 'b.txt': 'B1' })
                assert.strict.deepStrictEqual(r, { b: true })
                assert.strict.deepStrictEqual(snapshot(c.storage), 'a.txt=A1, b.txt=B1')
            })

        }

        //(下載歷史區、歷史狀態區、暫存區與儲存區為連結者見sync-link-folder.test.mjs)
        it('should work as before when the hash folder is a link to an existing folder', async function() {
            let c = mkBuf({ useStorageHash: true })
            let fdReal = `${fdRoot}/real-hash`
            fs.mkdirSync(fdReal, { recursive: true })
            fs.symlinkSync(path.resolve(fdReal), c.hash, 'junction')
            links.push(c.hash)

            let r = await c.run({ 'a.txt': 'A1' })

            assert.strict.deepStrictEqual(r, { b: true })
            assert.strict.deepStrictEqual(snapshot(c.storage), 'a.txt=A1')
            assert.strict.deepStrictEqual(fs.readFileSync(`${fdReal}/hash.json`, 'utf8'), hashJson({ 'a.txt': 'A1' }))
        })

    })

    //-------------------------------------------------------------------------

    describe('by-buffer: the storage hash file', function() {

        let mkHashCase = () => mkBuf({ useStorageHash: true, numKeep: 1 })

        it('should write the list { id, hash } as compact JSON with the same bytes and name as before, and leave no other file in the folder', async function() {
            let c = mkHashCase()

            await c.run({ 'a.txt': 'A1' })
            assert.strict.deepStrictEqual(listNames(c.hash), ['hash.json'])
            assert.strict.deepStrictEqual(fs.readFileSync(c.fpHash).equals(Buffer.from(hashJson({ 'a.txt': 'A1' }), 'utf8')), true)

            await c.run({ 'a.txt': 'A2', 'b.txt': 'B1' })
            assert.strict.deepStrictEqual(listNames(c.hash), ['hash.json'])
            assert.strict.deepStrictEqual(fs.readFileSync(c.fpHash).equals(Buffer.from(hashJson({ 'a.txt': 'A2', 'b.txt': 'B1' }), 'utf8')), true)
        })

        it('should keep the previous storage hash file complete when writing it fails halfway, leave no temporary file, and report the change next round', async function() {
            let c = mkHashCase()
            await c.run({ 'a.txt': 'A1' })
            let good = fs.readFileSync(c.fpHash, 'utf8')

            let hit = failOn('writeFileSync', (fp) => fp.includes('/hash/'), 'ENOSPC', (orig, args) => orig(args[0], String(args[1]).slice(0, 7), ...args.slice(2)))
            let err = await catchErr(c.run({ 'a.txt': 'A2' }))
            mock.restoreAll()

            assert.strict.deepStrictEqual(hit.n, 1)
            assertFsError(err, 'failed to write storage hash', 'ENOSPC')
            assert.strict.deepStrictEqual(snapshot(c.storage), 'a.txt=A2')
            assert.strict.deepStrictEqual(fs.readFileSync(c.fpHash, 'utf8'), good)
            assert.strict.deepStrictEqual(listNames(c.hash), ['hash.json'])

            let r = await c.run({ 'a.txt': 'A2' })
            assert.strict.deepStrictEqual(r, { b: true })
            assert.strict.deepStrictEqual(fs.readFileSync(c.fpHash, 'utf8'), hashJson({ 'a.txt': 'A2' }))
            r = await c.run({ 'a.txt': 'A2' })
            assert.strict.deepStrictEqual(r, { b: false })
        })

        it('should reject with the fixed message and code and keep the previous file when replacing the storage hash file fails', async function() {
            let c = mkHashCase()
            await c.run({ 'a.txt': 'A1' })
            let good = fs.readFileSync(c.fpHash, 'utf8')

            let hit = failOn('renameSync', (fp) => fp.includes('/hash/'), 'EPERM')
            let err = await catchErr(c.run({ 'a.txt': 'A2' }))
            mock.restoreAll()

            assert.strict.deepStrictEqual(hit.n >= 1, true)
            assertFsError(err, 'failed to write storage hash', 'EPERM')
            assert.strict.deepStrictEqual(fs.readFileSync(c.fpHash, 'utf8'), good)
            assert.strict.deepStrictEqual(listNames(c.hash), ['hash.json'])
        })

        //DS10: 解析失敗(含檔案被外力截斷)視為與實際內容不同, 重寫並回報
        it('should treat a storage hash file that is not valid JSON as different from the storage, report the change and rewrite it', async function() {
            let c = mkHashCase()
            await c.run({ 'a.txt': 'A1' })
            fs.writeFileSync(c.fpHash, '[{"id":"a.txt","ha', 'utf8')

            let r = await c.run({ 'a.txt': 'A1' })

            assert.strict.deepStrictEqual(r, { b: true })
            assert.strict.deepStrictEqual(fs.readFileSync(c.fpHash, 'utf8'), hashJson({ 'a.txt': 'A1' }))
            assert.strict.deepStrictEqual(c.errors, [])
            r = await c.run({ 'a.txt': 'A1' })
            assert.strict.deepStrictEqual(r, { b: false })
        })

        //DS10: 檔首BOM移除後解析, 內容一致者不回報
        it('should read a storage hash file that starts with a BOM and report no change when it equals the storage', async function() {
            let c = mkHashCase()
            await c.run({ 'a.txt': 'A1' })
            let bomBytes = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), fs.readFileSync(c.fpHash)])
            fs.writeFileSync(c.fpHash, bomBytes)

            let r = await c.run({ 'a.txt': 'A1' })

            assert.strict.deepStrictEqual(r, { b: false })
            assert.strict.deepStrictEqual(fs.readFileSync(c.fpHash).equals(bomBytes), true)
        })

        //hash檔之位置不是檔案者, 與解析失敗不同, 以固定訊息拋錯而不覆蓋該項目; 亦不視為尚不存在而於同步前重建, 故儲存區已同步
        for (let [name, put, code] of notFiles) {
            it(`should reject with the fixed message after the synchronization, and keep what is there, when ${name} is at the place of the storage hash file`, async function() {
                let c = mkHashCase()
                fs.mkdirSync(c.hash, { recursive: true })
                let snap = put(c.fpHash, path.dirname(c.hash))
                let before = snap()

                let err = await catchErr(c.run({ 'a.txt': 'A1' }))

                assertFsError(err, 'failed to write storage hash', code)
                assert.strict.deepStrictEqual([snap(), listNames(c.hash)], [before, ['hash.json']])
                assert.strict.deepStrictEqual(snapshot(c.storage), 'a.txt=A1')
            })
        }

    })

    //-------------------------------------------------------------------------

    //DS15: 本輪名稱 = 17碼毫秒時間戳 + 3碼序號; 序號取該毫秒內已有名稱之最大序號加1, 名稱尾端非整數者不計
    describe('by-buffer: the name of a round', function() {

        let tsFrozen = new Date('2026-12-22T01:02:03.456+08:00').getTime()

        let runOnce = async (c) => {
            await syncByBuffer(async (fdDw) => {
                c.calls.push(path.basename(fdDw))
                return []
            }, c.opt)
        }

        it('should name the first round of a millisecond with the sequence 000', async function() {
            let c = mkBuf()
            mock.timers.enable({ apis: ['Date'], now: tsFrozen })
            let msp = nowms2strp()

            await runOnce(c)
            mock.timers.reset()

            assert.strict.deepStrictEqual(c.calls, [`${msp}000`])
        })

        it('should continue the sequence after the largest used one of the same millisecond', async function() {
            let c = mkBuf()
            mock.timers.enable({ apis: ['Date'], now: tsFrozen })
            let msp = nowms2strp()
            fs.mkdirSync(`${c.hists}/${msp}007`, { recursive: true })
            fs.mkdirSync(`${c.states}`, { recursive: true })
            fs.writeFileSync(`${c.states}/${msp}012`, 'done', 'utf8')

            await runOnce(c)
            mock.timers.reset()

            assert.strict.deepStrictEqual(c.calls, [`${msp}013`])
        })

        //5e9: 3字元尾碼, 為整數但超過計數之上限4294967295(iseint之count用法不收, 預設用法會收而使序號超過999拋錯); -12: 負整數(序號不納入)
        for (let tail of ['abc', '0x5', '1.5', 'x12', '5e9', '-12']) {

            it(`should ignore a name whose tail is not a sequence number (${tail}) when it computes the sequence`, async function() {
                let c = mkBuf()
                mock.timers.enable({ apis: ['Date'], now: tsFrozen })
                let msp = nowms2strp()
                fs.mkdirSync(`${c.hists}/${msp}${tail}`, { recursive: true })

                await runOnce(c)
                mock.timers.reset()

                assert.strict.deepStrictEqual(c.calls, [`${msp}000`])
            })

        }

    })

})
