import assert from 'assert'
import fs from 'fs'
import crypto from 'crypto'
import syncBy1To1 from '../src/syncBy1To1.mjs'
import syncByNTo1 from '../src/syncByNTo1.mjs'
import syncByBuffer from '../src/syncByBuffer.mjs'


//sync-compat: 改前版產生之資料夾(快取、歷史、儲存區)須可由本版直接續跑, 不重新處理, 快取檔之格式與名稱不變
//  夾具(test/fixtures/compat-old)為本次修改前之版本實際跑出之內容(1to1、nto1 各1輪, buffer 2輪且 useStorageHash: true), 內容皆不含換行, 不受換行轉換影響
//  [R]快取/歷史/hash 檔之格式與名稱不變; 改前版產生之資料夾可續跑而不重新處理(R-CACHE-COMPAT-01)
describe('sync-compat', function() {

    let fdFix = './test/fixtures/compat-old'
    let fdRoot = './test/_tmp/sync-compat'

    let clean = () => {
        fs.rmSync(fdRoot, { recursive: true, force: true })
    }

    beforeEach(function() {
        clean()
        fs.mkdirSync(fdRoot, { recursive: true })
    })

    after(function() {
        clean()
    })

    let md5 = (s) => crypto.createHash('md5').update(s).digest('hex')

    //hashList, 由檔案內容獨立算出之快取內容(不經被測物), 與改前版相同為不縮排之 JSON 且 id 在前
    let hashList = (files) => {
        return JSON.stringify(Object.keys(files).sort().map((id) => ({ id, hash: md5(files[id]) })))
    }

    let list = (fd) => fs.readdirSync(fd).sort()

    let write = (fd, files) => {
        fs.mkdirSync(fd, { recursive: true })
        for (let [fn, c] of Object.entries(files)) {
            fs.writeFileSync(`${fd}/${fn}`, c, 'utf8')
        }
    }

    //sources, 來源夾內容刪改後以此重寫
    let rewrite = (fd, files) => {
        fs.rmSync(fd, { recursive: true, force: true })
        write(fd, files)
    }

    let vfpsOf = (fd) => async () => {
        return list(fd).map((name) => ({ name, path: `${fd}/${name}` }))
    }

    //-------------------------------------------------------------------------

    it('should have fixtures that the previous version really produced (the hash file lists a.txt and b.txt as compact JSON)', function() {
        //夾具自身之自檢, 防夾具被誤改或遺失而使下列續跑案全部空轉
        for (let mode of ['1to1', 'nto1']) {
            assert.strict.deepStrictEqual(fs.readFileSync(`${fdFix}/${mode}/hash/hash.json`, 'utf8'), hashList({ 'a.txt': 'A1', 'b.txt': 'B1' }))
        }
        assert.strict.deepStrictEqual(fs.readFileSync(`${fdFix}/buffer/hash/hash.json`, 'utf8'), hashList({ 'a.txt': 'A2', 'b.txt': 'B1' }))
        assert.strict.deepStrictEqual(list(`${fdFix}/buffer/hists`).length, 2)
        assert.strict.deepStrictEqual(list(`${fdFix}/buffer/histstates`), list(`${fdFix}/buffer/hists`))
    })

    describe('by-1to1', function() {

        let setup = () => {
            let fdSrc = `${fdRoot}/1to1/src`
            let fdTar = `${fdRoot}/1to1/tar`
            let fdHash = `${fdRoot}/1to1/hash`
            fs.cpSync(`${fdFix}/1to1/hash`, fdHash, { recursive: true })
            fs.cpSync(`${fdFix}/1to1/tar`, fdTar, { recursive: true })
            write(fdSrc, { 'a.txt': 'A1', 'b.txt': 'B1' })
            let calls = []
            let opt = {
                fdSrcStorage: fdSrc,
                fdFromStorageTempHash: fdHash,
                fdSelfStorage: fdTar,
                funGetVfpsSrc: vfpsOf(fdSrc),
                funProc: async ({ fn, fpSrc, fpTar }, type) => {
                    calls.push(`${type}:${fn}`)
                    fs.copyFileSync(fpSrc, fpTar)
                },
                funRemove: async ({ fn, fpTar }) => {
                    calls.push(`remove:${fn}`)
                    fs.rmSync(fpTar, { force: true })
                },
            }
            return { fdSrc, fdTar, fdHash, calls, opt }
        }

        it('should resume the folders of the previous version without reprocessing and keep the hash file as it was', async function() {
            let c = setup()
            let before = fs.readFileSync(`${c.fdHash}/hash.json`)

            let rr = await syncBy1To1(c.opt)

            assert.strict.deepStrictEqual(rr, { b: false, bErr: false })
            assert.strict.deepStrictEqual(c.calls, [])
            assert.strict.deepStrictEqual(fs.readFileSync(`${c.fdHash}/hash.json`).equals(before), true)
            assert.strict.deepStrictEqual(list(c.fdHash), ['hash.json'])
        })

        it('should process only the changed files after resuming, and write the hash file in the same format and name', async function() {
            let c = setup()
            rewrite(c.fdSrc, { 'b.txt': 'B2', 'c.txt': 'C1' })

            let rr = await syncBy1To1(c.opt)

            assert.strict.deepStrictEqual(rr.b, true)
            assert.strict.deepStrictEqual(rr.bErr, false)
            assert.strict.deepStrictEqual(c.calls, ['add:c.txt', 'modify:b.txt', 'remove:a.txt'])
            assert.strict.deepStrictEqual(fs.readFileSync(`${c.fdHash}/hash.json`, 'utf8'), hashList({ 'b.txt': 'B2', 'c.txt': 'C1' }))
            assert.strict.deepStrictEqual(list(c.fdHash), ['hash.json'])
            assert.strict.deepStrictEqual(list(c.fdTar), ['b.txt', 'c.txt'])

            //其後無異動即不再處理
            c.calls.length = 0
            assert.strict.deepStrictEqual(await syncBy1To1(c.opt), { b: false, bErr: false })
            assert.strict.deepStrictEqual(c.calls, [])
        })

    })

    describe('by-nto1', function() {

        let setup = () => {
            let fdSrc = `${fdRoot}/nto1/src`
            let fdHash = `${fdRoot}/nto1/hash`
            fs.cpSync(`${fdFix}/nto1/hash`, fdHash, { recursive: true })
            write(fdSrc, { 'a.txt': 'A1', 'b.txt': 'B1' })
            let calls = []
            let opt = {
                fdFromStorageTempHash: fdHash,
                funGetVfpsSrc: vfpsOf(fdSrc),
                funProc: async (r) => {
                    calls.push({ add: r.add.map((v) => v.id), modify: r.diff.map((v) => v.id), remove: r.del.map((v) => v.id) })
                },
            }
            return { fdSrc, fdHash, calls, opt }
        }

        it('should resume the folder of the previous version without reprocessing and keep the hash file as it was', async function() {
            let c = setup()
            let before = fs.readFileSync(`${c.fdHash}/hash.json`)

            let rr = await syncByNTo1(c.opt)

            assert.strict.deepStrictEqual(rr, { b: false, bErr: false })
            assert.strict.deepStrictEqual(c.calls, [])
            assert.strict.deepStrictEqual(fs.readFileSync(`${c.fdHash}/hash.json`).equals(before), true)
            assert.strict.deepStrictEqual(list(c.fdHash), ['hash.json'])
        })

        it('should send only the changes after resuming, and write the hash file in the same format and name', async function() {
            let c = setup()
            rewrite(c.fdSrc, { 'b.txt': 'B2', 'c.txt': 'C1' })

            let rr = await syncByNTo1(c.opt)

            assert.strict.deepStrictEqual(rr.b, true)
            assert.strict.deepStrictEqual(rr.bErr, false)
            assert.strict.deepStrictEqual(c.calls, [{ add: ['c.txt'], modify: ['b.txt'], remove: ['a.txt'] }])
            assert.strict.deepStrictEqual(fs.readFileSync(`${c.fdHash}/hash.json`, 'utf8'), hashList({ 'b.txt': 'B2', 'c.txt': 'C1' }))
            assert.strict.deepStrictEqual(list(c.fdHash), ['hash.json'])
        })

    })

    describe('by-buffer (useStorageHash)', function() {

        let setup = (extra = {}) => {
            let root = `${fdRoot}/buffer`
            fs.cpSync(`${fdFix}/buffer`, root, { recursive: true })
            let opt = {
                numKeep: 5,
                fdFromStorageTempHists: `${root}/hists`,
                fdFromStorageTempHistStates: `${root}/histstates`,
                fdFromStorageTemp: `${root}/temp`,
                fdFromStorage: `${root}/storage`,
                fdFromStorageHash: `${root}/hash`,
                useStorageHash: true,
                ...extra,
            }
            let get = (files) => async (fdDw) => {
                write(fdDw, files)
                return []
            }
            return { root, opt, get }
        }

        it('should resume the folders of the previous version, report no change when the storage is the same, and keep the hash file as it was', async function() {
            let c = setup()
            let before = fs.readFileSync(`${c.root}/hash/hash.json`)
            let namesOld = list(`${c.root}/hists`)

            let r = await syncByBuffer(c.get({ 'a.txt': 'A2' }), c.opt)

            assert.strict.deepStrictEqual(r, { b: false })
            assert.strict.deepStrictEqual(fs.readFileSync(`${c.root}/hash/hash.json`).equals(before), true)
            assert.strict.deepStrictEqual(list(`${c.root}/hash`), ['hash.json'])
            assert.strict.deepStrictEqual(list(`${c.root}/storage`), ['a.txt', 'b.txt'])

            //歷史與完成狀態檔皆新增本輪一筆, 名稱為20碼數字且排在改前版產生者之後, 改前版之各輪仍在
            let names = list(`${c.root}/hists`)
            assert.strict.deepStrictEqual(names.length, 3)
            assert.strict.deepStrictEqual(names.slice(0, 2), namesOld)
            assert.strict.deepStrictEqual(/^\d{20}$/.test(names[2]), true)
            assert.strict.deepStrictEqual(list(`${c.root}/histstates`), names)
        })

        it('should merge the rounds of the previous version into the storage, so a file kept only by an old round stays', async function() {
            let c = setup()

            //本輪只下載 a.txt, b.txt 只存在於改前版之第1輪歷史, 仍須保留於儲存區(併集)
            await syncByBuffer(c.get({ 'a.txt': 'A2' }), c.opt)

            assert.strict.deepStrictEqual(fs.readFileSync(`${c.root}/storage/b.txt`, 'utf8'), 'B1')
            assert.strict.deepStrictEqual(fs.readFileSync(`${c.root}/storage/a.txt`, 'utf8'), 'A2')
        })

        it('should report a change and write the hash file in the same format and name when the download differs', async function() {
            let c = setup()

            let r = await syncByBuffer(c.get({ 'a.txt': 'A3' }), c.opt)

            assert.strict.deepStrictEqual(r, { b: true })
            assert.strict.deepStrictEqual(fs.readFileSync(`${c.root}/hash/hash.json`, 'utf8'), hashList({ 'a.txt': 'A3', 'b.txt': 'B1' }))
            assert.strict.deepStrictEqual(list(`${c.root}/hash`), ['hash.json'])

            //其後同內容不再回報
            assert.strict.deepStrictEqual(await syncByBuffer(c.get({ 'a.txt': 'A3' }), c.opt), { b: false })
        })

    })

})
