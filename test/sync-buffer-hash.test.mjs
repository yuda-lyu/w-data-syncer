import assert from 'assert'
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { mock } from 'node:test'
import syncByBuffer from '../src/syncByBuffer.mjs'
import WDataSyncer from '../src/WDataSyncer.mjs'
import { createRecorder } from './tools/syncerTraceKit.mjs'


//by-buffer 之儲存區 hash 清單(useStorageHash): 清單須與儲存區實際內容一致, 每次清單改變須回報(b 為 true, WDataSyncer 發 change-all)
//  同步後寫入失敗者, 下一輪以清單與實際內容之差異重算並補發; 儲存區無法列舉(連結、不存在、讀取失敗)者該輪拋固定訊息, 不輸出空清單
//  故障以 node:test 之 mock 讓 node 之 fs 指定方法於指定路徑拋錯(wsemi 經同一個 fs 物件呼叫)
describe('sync-buffer-hash', function() {

    let fdRoot = './test/_tmp/sync-buffer-hash'
    let fdHists = `${fdRoot}/hists`
    let fdHistStates = `${fdRoot}/histstates`
    let fdTemp = `${fdRoot}/temp`
    let fdStorage = `${fdRoot}/storage`
    let fdHash = `${fdRoot}/hash`
    let fpHash = `${fdHash}/hash.json`

    //links, 本案建立之目錄連結, 清除夾具前先拆除連結本身(不跟進)
    let links = []

    let unlinkAll = () => {
        for (let fp of links) {
            if (fs.lstatSync(fp, { throwIfNoEntry: false })) {
                fs.rmSync(fp)
            }
        }
        links = []
    }

    let clean = () => {
        unlinkAll()
        fs.rmSync(fdRoot, { recursive: true, force: true })
    }

    beforeEach(function() {
        clean()
        fs.mkdirSync(fdRoot, { recursive: true })
    })

    afterEach(function() {
        mock.restoreAll()
        clean()
    })

    let norm = (fp) => String(fp).replaceAll('\\', '/')

    //failOn, 令 fs 指定方法對符合 match 之路徑拋錯, 從第 nFrom 次符合起、共 nTimes 次; code 為 null 時拋不帶 code 之錯誤
    let failOn = (method, match, code, { nFrom = 1, nTimes = Infinity, before = null } = {}) => {
        let orig = fs[method]
        let hit = { n: 0, thrown: 0 }
        mock.method(fs, method, function(...args) {
            if (match(norm(args[0]))) {
                hit.n++
                if (hit.n >= nFrom && hit.thrown < nTimes) {
                    hit.thrown++
                    if (before) {
                        before(orig, args)
                    }
                    let msg = `${code}: operation failed, '${args[0]}'`
                    throw code === null ? new Error(msg) : Object.assign(new Error(msg), { code, path: args[0] })
                }
            }
            return orig.apply(this, args)
        })
        return hit
    }

    let isHash = (fp) => fp.endsWith('/hash/hash.json')

    //isHashWrite, hash 檔以原子寫入(同資料夾暫存檔再改名)寫出, 寫入呼叫之路徑為 hash 資料夾下之暫存檔, 故以資料夾比對
    let isHashWrite = (fp) => fp.includes('/sync-buffer-hash/hash/')

    //md5Of, 由檔案內容獨立算出之清單(不經被測物): 第1層各檔之 { id, hash }
    let md5Of = (files) => {
        return Object.keys(files).sort().map((id) => ({ id, hash: crypto.createHash('md5').update(files[id]).digest('hex') }))
    }

    let readHash = () => JSON.parse(fs.readFileSync(fpHash, 'utf8'))

    let storageFiles = () => {
        let kp = {}
        for (let name of fs.readdirSync(fdStorage)) {
            if (fs.statSync(`${fdStorage}/${name}`).isFile()) {
                kp[name] = fs.readFileSync(`${fdStorage}/${name}`, 'utf8')
            }
        }
        return kp
    }

    let mkOpt = (extra = {}) => {
        return {
            numKeep: 1,
            fdFromStorageTempHists: fdHists,
            fdFromStorageTempHistStates: fdHistStates,
            fdFromStorageTemp: fdTemp,
            fdFromStorage: fdStorage,
            fdFromStorageHash: fdHash,
            useStorageHash: true,
            ...extra,
        }
    }

    let put = (files) => async (fdDw) => {
        for (let [fn, c] of Object.entries(files)) {
            fs.writeFileSync(`${fdDw}/${fn}`, c, 'utf8')
        }
        return []
    }

    let run = (files, opt) => syncByBuffer(put(files), opt)

    //copySync, 自訂同步: 暫存區第1層檔案複製至儲存區, 回傳指定值
    let copySync = (ret) => async (fdSrc, fdTar) => {
        for (let name of fs.readdirSync(fdSrc)) {
            fs.copyFileSync(`${fdSrc}/${name}`, `${fdTar}/${name}`)
        }
        return ret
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

    describe('the storage folder cannot be listed', function() {

        //mkLink, 以 fdStorage 為指向 fdReal 之目錄連結
        let mkLink = (fdReal, files = {}) => {
            fs.mkdirSync(fdReal, { recursive: true })
            for (let [fn, c] of Object.entries(files)) {
                fs.writeFileSync(`${fdReal}/${fn}`, c, 'utf8')
            }
            fs.symlinkSync(path.resolve(fdReal), fdStorage, 'junction')
            links.push(fdStorage)
        }

        it('should reject with the fixed message when fdFromStorage is a link to a folder, writing nothing into its target', async function() {
            let fdReal = `${fdRoot}/real`
            mkLink(fdReal, { 'keep.txt': 'KEEP' })

            let err = await catchErr(run({ 'a.txt': 'A1' }, mkOpt()))

            assertFsError(err, 'failed to list fdFromStorage', undefined)
            assert.strict.deepStrictEqual(fs.existsSync(fpHash), false)
            //拆除連結後指向處完好
            unlinkAll()
            assert.strict.deepStrictEqual(fs.readdirSync(fdReal), ['keep.txt'])
            assert.strict.deepStrictEqual(fs.readFileSync(`${fdReal}/keep.txt`, 'utf8'), 'KEEP')
        })

        it('should reject with the fixed message after the synchronization when a hash file already exists and fdFromStorage is a link, keeping the hash file as it was', async function() {
            await run({ 'a.txt': 'A1' }, mkOpt())
            let before = fs.readFileSync(fpHash, 'utf8')
            fs.rmSync(fdStorage, { recursive: true, force: true })
            let fdReal = `${fdRoot}/real`
            mkLink(fdReal)

            let err = await catchErr(run({ 'a.txt': 'A2' }, mkOpt()))

            assertFsError(err, 'failed to list fdFromStorage', undefined)
            assert.strict.deepStrictEqual(fs.readFileSync(fpHash, 'utf8'), before)
            unlinkAll()
            assert.strict.deepStrictEqual(fs.statSync(fdReal).isDirectory(), true)
        })

        it('should reject with the fixed message when fdFromStorage is a dangling link', async function() {
            let fdReal = `${fdRoot}/real`
            mkLink(fdReal)
            fs.rmdirSync(fdReal)

            let err = await catchErr(run({ 'a.txt': 'A1' }, mkOpt()))

            //懸空連結無從判定實際位置, 於建立任何資料夾之前即以固定訊息拒絕(R-FD-SEPARATE-01), 不續行至列舉
            assertFsError(err, 'invalid opt.fdFromStorageTempHists, opt.fdFromStorageTempHistStates, opt.fdFromStorageTemp, opt.fdFromStorage, opt.fdFromStorageHash: must be paths whose real location can be read', undefined)
            assert.strict.deepStrictEqual(fs.existsSync(fpHash), false)
            assert.strict.deepStrictEqual(fs.existsSync(fdReal), false)
        })

        for (let code of ['EPERM', null]) {

            it(`should reject with the fixed message ${code ? `and code ${code}` : 'and no code'} when listing fdFromStorage fails, and report the change in the next round`, async function() {
                let opt = mkOpt({ funSyncStorage: copySync(false) })
                await run({ 'a.txt': 'A1' }, opt)
                let before = fs.readFileSync(fpHash, 'utf8')

                let hit = failOn('readdirSync', (fp) => fp.endsWith('/sync-buffer-hash/storage'), code)
                let err = await catchErr(run({ 'a.txt': 'A2' }, opt))
                mock.restoreAll()

                assert.strict.deepStrictEqual(hit.thrown, 1)
                assertFsError(err, 'failed to list fdFromStorage', code === null ? undefined : code)
                assert.strict.deepStrictEqual(fs.readFileSync(fpHash, 'utf8'), before)

                assert.strict.deepStrictEqual(await run({ 'a.txt': 'A2' }, opt), { b: true })
                assert.strict.deepStrictEqual(readHash(), md5Of({ 'a.txt': 'A2' }))
            })

        }

        it('should keep synchronizing into a linked storage folder when useStorageHash is not given', async function() {
            let fdReal = `${fdRoot}/real`
            mkLink(fdReal)

            let r = await run({ 'a.txt': 'A1' }, mkOpt({ useStorageHash: false }))

            assert.strict.deepStrictEqual(r, { b: true })
            assert.strict.deepStrictEqual(fs.readFileSync(`${fdReal}/a.txt`, 'utf8'), 'A1')
            assert.strict.deepStrictEqual(fs.existsSync(fpHash), false)
        })

    })

    //-------------------------------------------------------------------------

    describe('the hash file could not be updated', function() {

        for (let code of ['ENOSPC', null]) {

            it(`should report the change in the next round ${code ? `after a write failure with code ${code}` : 'after a write failure without a code'}, then not again`, async function() {
                let opt = mkOpt()
                assert.strict.deepStrictEqual(await run({ 'a.txt': 'A1' }, opt), { b: true })

                //同步後寫入失敗: 該輪拋錯, 儲存區已更新而清單停在舊內容
                let hit = failOn('writeFileSync', isHashWrite, code)
                let err = await catchErr(run({ 'a.txt': 'A2' }, opt))
                mock.restoreAll()
                assert.strict.deepStrictEqual(hit.thrown, 1)
                assertFsError(err, 'failed to write storage hash', code === null ? undefined : code)
                assert.strict.deepStrictEqual(storageFiles(), { 'a.txt': 'A2' })
                assert.strict.deepStrictEqual(readHash(), md5Of({ 'a.txt': 'A1' }))

                //下一輪儲存區無異動, 仍重算並回報
                assert.strict.deepStrictEqual(await run({ 'a.txt': 'A2' }, opt), { b: true })
                assert.strict.deepStrictEqual(readHash(), md5Of({ 'a.txt': 'A2' }))

                //其後不重複回報
                assert.strict.deepStrictEqual(await run({ 'a.txt': 'A2' }, opt), { b: false })
            })

        }

        it('should report the change in the next round after the very first write following the synchronization failed', async function() {
            let opt = mkOpt()

            //hash.json 尚不存在: 同步前之建立(第1次寫入)成功, 同步後之寫入(第2次)失敗
            let hit = failOn('writeFileSync', isHashWrite, 'EPERM', { nFrom: 2 })
            let err = await catchErr(run({ 'a.txt': 'A1' }, opt))
            mock.restoreAll()
            assert.strict.deepStrictEqual(hit.n, 2)
            assertFsError(err, 'failed to write storage hash', 'EPERM')
            assert.strict.deepStrictEqual(storageFiles(), { 'a.txt': 'A1' })
            assert.strict.deepStrictEqual(readHash(), [])

            assert.strict.deepStrictEqual(await run({ 'a.txt': 'A1' }, opt), { b: true })
            assert.strict.deepStrictEqual(readHash(), md5Of({ 'a.txt': 'A1' }))
        })

        it('should not synchronize when the hash file cannot be created before the first synchronization, and report the change once it can', async function() {
            let opt = mkOpt()

            let hit = failOn('writeFileSync', isHashWrite, 'ENOSPC')
            let err = await catchErr(run({ 'a.txt': 'A1' }, opt))
            mock.restoreAll()
            assert.strict.deepStrictEqual(hit.n, 1)
            assertFsError(err, 'failed to write storage hash', 'ENOSPC')
            assert.strict.deepStrictEqual(storageFiles(), {})

            assert.strict.deepStrictEqual(await run({ 'a.txt': 'A1' }, opt), { b: true })
            assert.strict.deepStrictEqual(readHash(), md5Of({ 'a.txt': 'A1' }))
        })

        it('should rewrite a partly written hash file and report the change', async function() {
            let opt = mkOpt()
            await run({ 'a.txt': 'A1' }, opt)

            //hash 檔被外力寫到一半(如他程式寫入時磁碟空間不足): 檔案內容為無法解析之殘缺內容(本套件之原子寫入不會留下此狀態, 故直接建立)
            fs.writeFileSync(fpHash, JSON.stringify(readHash()).slice(0, 7), 'utf8')
            assert.throws(() => readHash(), SyntaxError)

            assert.strict.deepStrictEqual(await run({ 'a.txt': 'A2' }, opt), { b: true })
            assert.strict.deepStrictEqual(readHash(), md5Of({ 'a.txt': 'A2' }))
            assert.strict.deepStrictEqual(await run({ 'a.txt': 'A2' }, opt), { b: false })
        })

        for (let [label, content] of [['an empty list', '[]'], ['not a list', '{}']]) {

            it(`should report a change and rewrite when the hash file holds ${label} that differs from the storage`, async function() {
                let opt = mkOpt()
                await run({ 'a.txt': 'A1' }, opt)
                fs.writeFileSync(fpHash, content, 'utf8')

                assert.strict.deepStrictEqual(await run({ 'a.txt': 'A1' }, opt), { b: true })
                assert.strict.deepStrictEqual(readHash(), md5Of({ 'a.txt': 'A1' }))
            })

        }

        it('should report a change when a custom funSyncStorage changed the storage but returned false', async function() {
            let opt = mkOpt({ funSyncStorage: copySync(false) })
            //第1輪: 清單於同步前建立(空), 同步寫入 a.txt 而回傳 false, 清單與實際內容不同即回報
            assert.strict.deepStrictEqual(await run({ 'a.txt': 'A1' }, opt), { b: true })
            assert.strict.deepStrictEqual(await run({ 'a.txt': 'A1' }, opt), { b: false })
            assert.strict.deepStrictEqual(await run({ 'a.txt': 'A2' }, opt), { b: true })
            assert.strict.deepStrictEqual(readHash(), md5Of({ 'a.txt': 'A2' }))
        })

        it('should write the hash file again and report a change when it disappeared during the synchronization', async function() {
            await run({ 'a.txt': 'A1' }, mkOpt())
            let opt = mkOpt({
                funSyncStorage: async () => {
                    fs.rmSync(fpHash)
                    return false
                },
            })

            assert.strict.deepStrictEqual(await run({ 'a.txt': 'A1' }, opt), { b: true })
            assert.strict.deepStrictEqual(readHash(), md5Of({ 'a.txt': 'A1' }))
        })

        for (let code of ['EBUSY', null]) {

            it(`should reject with the fixed message ${code ? `and code ${code}` : 'and no code'} when the hash file cannot be read in a round without changes`, async function() {
                let opt = mkOpt()
                await run({ 'a.txt': 'A1' }, opt)

                let hit = failOn('readFileSync', isHash, code)
                let err = await catchErr(run({ 'a.txt': 'A1' }, opt))
                mock.restoreAll()

                assert.strict.deepStrictEqual(hit.thrown, 1)
                assertFsError(err, 'failed to read storage hash', code === null ? undefined : code)
                assert.strict.deepStrictEqual(await run({ 'a.txt': 'A1' }, opt), { b: false })
            })

        }

        for (let code of ['EPERM', 'EBUSY']) {

            it(`should reject with the fixed message and code ${code}, not synchronizing nor rebuilding the hash file, when its state cannot be read, and still report the earlier change once it can`, async function() {
                let opt = mkOpt()
                await run({ 'a.txt': 'A1' }, opt)

                //前一輪已同步而hash檔未寫成, 其異動尚未回報
                failOn('writeFileSync', isHashWrite, 'ENOSPC')
                await catchErr(run({ 'a.txt': 'A2' }, opt))
                mock.restoreAll()

                let hit = failOn('lstatSync', isHash, code)
                failOn('statSync', isHash, code)
                let err = await catchErr(run({ 'a.txt': 'A3' }, opt))
                mock.restoreAll()

                assert.strict.deepStrictEqual(hit.thrown > 0, true)
                assertFsError(err, 'failed to read storage hash', code)
                assert.strict.deepStrictEqual([storageFiles(), readHash()], [{ 'a.txt': 'A2' }, md5Of({ 'a.txt': 'A1' })])

                assert.strict.deepStrictEqual(await run({ 'a.txt': 'A2' }, opt), { b: true })
                assert.strict.deepStrictEqual(readHash(), md5Of({ 'a.txt': 'A2' }))
                assert.strict.deepStrictEqual(await run({ 'a.txt': 'A2' }, opt), { b: false })
            })

        }

        it('should not need to read the hash file in a round whose synchronization changed the storage', async function() {
            let opt = mkOpt()
            await run({ 'a.txt': 'A1' }, opt)

            let hit = failOn('readFileSync', isHash, 'EBUSY')
            let r = await run({ 'a.txt': 'A2' }, opt)
            mock.restoreAll()

            assert.strict.deepStrictEqual(hit.n, 0)
            assert.strict.deepStrictEqual(r, { b: true })
            assert.strict.deepStrictEqual(readHash(), md5Of({ 'a.txt': 'A2' }))
        })

    })

    //-------------------------------------------------------------------------

    //正常路徑: 回報次數與時機同改前(改前亦成立之守住案)
    describe('rounds without failures', function() {

        it('should report exactly the rounds that changed the storage and keep the hash file equal to the storage', async function() {
            let opt = mkOpt({ allowEmptySource: true }) //含儲存區有檔而下載為空之輪
            let steps = [
                [{}, false],
                [{}, false],
                [{ 'a.txt': 'A1' }, true],
                [{ 'a.txt': 'A1' }, false],
                [{ 'a.txt': 'A2', 'b.txt': 'B1' }, true],
                [{ 'a.txt': 'A2', 'b.txt': 'B1' }, false],
                [{ 'b.txt': 'B1' }, true],
                [{}, true],
                [{}, false],
            ]
            for (let [files, b] of steps) {
                assert.strict.deepStrictEqual(await run(files, opt), { b })
                assert.strict.deepStrictEqual(readHash(), md5Of(files))
            }
        })

        it('should not report a change when useStorageHash is first enabled on a storage that does not change', async function() {
            await run({ 'a.txt': 'A1' }, mkOpt({ useStorageHash: false }))

            assert.strict.deepStrictEqual(await run({ 'a.txt': 'A1' }, mkOpt()), { b: false })
            assert.strict.deepStrictEqual(readHash(), md5Of({ 'a.txt': 'A1' }))
        })

        it('should not report a change when the hash file was removed between rounds and the storage does not change', async function() {
            let opt = mkOpt()
            await run({ 'a.txt': 'A1' }, opt)
            fs.rmSync(fpHash)

            assert.strict.deepStrictEqual(await run({ 'a.txt': 'A1' }, opt), { b: false })
            assert.strict.deepStrictEqual(readHash(), md5Of({ 'a.txt': 'A1' }))
        })

        it('should report what a custom funSyncStorage returns when the storage and the hash file agree', async function() {
            let opt = mkOpt({ funSyncStorage: copySync(true) })
            assert.strict.deepStrictEqual(await run({ 'a.txt': 'A1' }, opt), { b: true })
            //回傳 true 而內容未變者照舊回報
            assert.strict.deepStrictEqual(await run({ 'a.txt': 'A1' }, opt), { b: true })
        })

    })

    //-------------------------------------------------------------------------

    describe('WDataSyncer by-buffer with useStorageHash', function() {

        it('should send change-all in the round after the one that failed to write the hash file, and not afterwards', async function() {
            let rec = createRecorder()
            let n = 0
            let changes = []
            let errs = []

            //第1輪寫入 A1; 第2輪起寫入 A2, 第2輪之 hash 寫入失敗
            let ev = WDataSyncer('by-buffer', {
                ...mkOpt(),
                funGetFiles: async (fdDw) => {
                    n++
                    if (n === 2) {
                        failOn('writeFileSync', isHashWrite, 'ENOSPC')
                    }
                    else {
                        mock.restoreAll()
                    }
                    fs.writeFileSync(`${fdDw}/a.txt`, n === 1 ? 'A1' : 'A2', 'utf8')
                    return []
                },
                timeInterval: 20,
                onTrace: rec.onTrace,
            })
            ev.on('change-all', (r) => changes.push({ n, r }))
            ev.on('error', (e) => errs.push({ n, msg: e.message, code: e.code }))

            try {
                await rec.next((e) => e.type === 'done' && e.round === 4, 'done of round 4')
                ev.clear()
                assert.strict.deepStrictEqual(errs, [{ n: 2, msg: 'failed to write storage hash', code: 'ENOSPC' }])
                assert.strict.deepStrictEqual(changes, [{ n: 1, r: { b: true } }, { n: 3, r: { b: true } }])
                assert.strict.deepStrictEqual(readHash(), md5Of({ 'a.txt': 'A2' }))
            }
            finally {
                ev.clear()
            }
        })

    })

})
