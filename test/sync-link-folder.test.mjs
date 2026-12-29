//sync-link-folder.test.mjs: 來源與狀態資料夾給目錄連結者, 於入口解析成實際位置後全程使用, 行為與直接給實際位置者相同 (規則帳本R-FD-LINK-01)
//  規則: 資料夾本身為連結者改用其實際位置(刪除多出之舊檔、傳給使用端之路徑、清空與列舉皆同); 不是連結者照所給之寫法使用; 懸空連結於入口拒絕, 不呼叫任何使用端函數; 一輪之中連結改指他處者不影響該輪
//  each it標註之[R]為對應之規則句, 斷言為該句之翻譯, 非現狀指紋
import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import syncBy1To1 from '../src/syncBy1To1.mjs'
import syncByNTo1 from '../src/syncByNTo1.mjs'
import syncByBuffer from '../src/syncByBuffer.mjs'
import { createFolder, removeFolder, writeFiles, readTree, listFiles, createLog } from './tools/syncFixture.mjs'


describe('sync-link-folder', function() {

    let fdRoot = ''

    beforeEach(function() {
        fdRoot = createFolder('sync-link-folder')
    })

    afterEach(function() {
        removeFolder(fdRoot)
    })

    let link = (target, fp) => {
        fs.mkdirSync(path.dirname(fp), { recursive: true })
        fs.symlinkSync(path.resolve(target), fp, 'junction')
    }

    //contents, 各輪來源之檔案: 第2輪移除old.txt並修改a.txt, 第3輪無異動, 第4輪新增
    let contents = [
        { 'a.txt': 'A1', 'old.txt': 'O' },
        { 'a.txt': 'A2', 'b.txt': 'B' },
        { 'a.txt': 'A2', 'b.txt': 'B' },
        { 'a.txt': 'A2', 'b.txt': 'B', 'c.txt': 'C' },
    ]

    //modes, 各模式: keys為資料夾選項, run(opt, files, seen)執行一輪, 使用端所收之路徑記於seen
    let modes = {
        'by-buffer': {
            keys: ['fdFromStorageTempHists', 'fdFromStorageTempHistStates', 'fdFromStorageTemp', 'fdFromStorage', 'fdFromStorageHash'],
            run: async (opt, files, seen) => {
                return await syncByBuffer(async (fdDw) => {
                    seen.push(path.dirname(fdDw))
                    writeFiles(fdDw, files)
                }, { useStorageHash: true, numKeep: 1, ...opt })
            },
        },
        'by-1to1': {
            keys: ['fdSrcStorage', 'fdFromStorageTempHash', 'fdSelfStorage'],
            run: async (opt, files, seen) => {
                for (let name of fs.readdirSync(opt.fdSrcStorage)) {
                    fs.rmSync(`${opt.fdSrcStorage}/${name}`)
                }
                writeFiles(opt.fdSrcStorage, files)
                return await syncBy1To1({
                    funGetVfpsSrc: async () => listFiles(opt.fdSrcStorage),
                    funProc: async ({ fpSrc, fpTar }) => {
                        seen.push(path.dirname(fpSrc), path.dirname(fpTar))
                        fs.copyFileSync(fpSrc, fpTar)
                    },
                    funRemove: async ({ fpTar }) => {
                        seen.push(path.dirname(fpTar))
                        fs.rmSync(fpTar, { force: true })
                    },
                    ...opt,
                })
            },
        },
        'by-nto1': {
            keys: ['fdFromStorageTempHash'],
            run: async (opt, files) => {
                writeFiles(`${fdRoot}/list`, {})
                for (let name of fs.readdirSync(`${fdRoot}/list`)) {
                    fs.rmSync(`${fdRoot}/list/${name}`)
                }
                writeFiles(`${fdRoot}/list`, files)
                return await syncByNTo1({
                    funGetVfpsSrc: async () => listFiles(`${fdRoot}/list`),
                    funProc: async () => {},
                    ...opt,
                })
            },
        },
    }

    //pickNames, 歷史名稱含時刻, 比對時只留個數
    let pickTree = (key, fd) => /Hist/.test(key) ? readTree(fd).map(([rel, text]) => [rel.replace(/\d{20}/, 'HIST'), text]) : readTree(fd)

    //runAll, 於base之下以各選項之資料夾執行全部各輪, linked內之選項給連結而實際位置在他處
    let runAll = async (mode, base, linked) => {
        let { keys, run } = modes[mode]
        let log = createLog()
        let opt = { srLog: log.srLog }
        let reals = {}
        for (let key of keys) {
            reals[key] = `${base}/real/${key}`
            fs.mkdirSync(reals[key], { recursive: true })
            opt[key] = reals[key]
            if (linked.includes(key)) {
                opt[key] = `${base}/link/${key}`
                link(reals[key], opt[key])
            }
        }
        let seen = []
        let rs = []
        for (let files of contents) {
            rs.push(await run(opt, files, seen))
            for (let key of keys) {
                rs.push(pickTree(key, reals[key]))
            }
        }
        for (let key of linked) {
            assert.equal(fs.lstatSync(opt[key]).isSymbolicLink(), true)
        }
        return { rs, errors: log.errors, seen: seen.map((fd) => path.relative(path.resolve(base), path.resolve(fd))) }
    }

    for (let [mode, { keys }] of Object.entries(modes)) {
        for (let linked of [...keys.map((key) => [key]), ...(keys.length > 1 ? [keys] : [])]) {
            it(`[R] should give the same results as the real folder, removing the files the source no longer has, when a link is given (${mode}, ${linked.length > 1 ? 'all folders' : linked[0]})`, async function() {
                let direct = await runAll(mode, `${fdRoot}/direct`, [])
                let viaLink = await runAll(mode, `${fdRoot}/via`, linked)
                assert.deepEqual(direct.errors, [])
                assert.deepEqual(direct.rs.filter((v) => v.b === true).length, 3)
                assert.deepEqual(viaLink, direct)
            })
        }
    }

    it('[R] should keep the storage as given in what the callbacks receive when it is not a link', async function() {
        let fd = path.relative(process.cwd(), fdRoot).replaceAll('\\', '/')
        writeFiles(`./${fd}/src`, { 'a.txt': 'A' })
        let seen = []
        let r = await syncBy1To1({
            fdSrcStorage: `./${fd}/src`,
            fdFromStorageTempHash: `./${fd}/hash`,
            fdSelfStorage: `./${fd}/self`,
            funGetVfpsSrc: async () => listFiles(`./${fd}/src`),
            funProc: async (msg) => {
                seen.push(msg)
            },
        })
        assert.equal(r.bErr, false)
        assert.deepEqual(seen, [{ fn: 'a.txt', fpSrc: `./${fd}/src/a.txt`, fpTar: `./${fd}/self/a.txt` }])
        await syncByBuffer(async (fdDw) => {
            seen.push(path.posix.dirname(fdDw))
            writeFiles(fdDw, { 'a.txt': 'A' })
        }, {
            fdFromStorageTempHists: `./${fd}/hists`,
            fdFromStorageTempHistStates: `./${fd}/states`,
            fdFromStorageTemp: `./${fd}/temp`,
            fdFromStorage: `./${fd}/storage`,
            funSyncStorage: async (...args) => {
                seen.push(args.slice(0, 2))
                return false
            },
        })
        assert.deepEqual(seen.slice(1), [`${fd}/hists`, [`./${fd}/temp`, `./${fd}/storage`]].map((v) => Array.isArray(v) ? v : `./${v}`))
    })

    for (let [mode, { keys, run }] of Object.entries(modes)) {
        for (let key of keys) {
            it(`[R] should refuse a link whose target is gone before any callback, creating nothing at its target (${mode}, ${key})`, async function() {
                let log = createLog()
                let opt = { srLog: log.srLog }
                for (let k of keys) {
                    opt[k] = `${fdRoot}/${k}`
                }
                writeFiles(`${fdRoot}/src0`, { 'a.txt': 'A' })
                if (mode === 'by-1to1') {
                    opt.fdSrcStorage = `${fdRoot}/src0`
                }
                fs.mkdirSync(`${fdRoot}/gone`)
                link(`${fdRoot}/gone`, `${fdRoot}/lk`)
                fs.rmdirSync(`${fdRoot}/gone`)
                opt[key] = `${fdRoot}/lk`

                //by-1to1之run會先改寫來源夾, 故另行直接呼叫
                let nCall = 0
                let call = async () => {
                    nCall++
                    return []
                }
                let r = null
                if (mode === 'by-1to1') {
                    r = await syncBy1To1({ funGetVfpsSrc: call, funProc: call, funRemove: call, ...opt })
                }
                else if (mode === 'by-nto1') {
                    r = await syncByNTo1({ funGetVfpsSrc: call, funProc: call, ...opt })
                }
                else {
                    r = await syncByBuffer(call, { useStorageHash: true, ...opt }).catch((err) => ({ bErr: true, errs: [err] }))
                }
                assert.equal(typeof run, 'function')
                assert.deepEqual([r.bErr, r.errs.length, nCall, fs.existsSync(`${fdRoot}/gone`)], [true, 1, 0, false])
                assert.match(r.errs[0].message, /^(invalid opt\.|failed to create fdFromStorageTempHash$)/)
            })
        }
    }

    it('[R] should finish the round in the folder found at its start when the link is changed to another folder meanwhile (by-buffer)', async function() {
        writeFiles(`${fdRoot}/real`, { 'old.txt': 'O' })
        writeFiles(`${fdRoot}/other`, { 'mine.txt': 'KEEP' })
        link(`${fdRoot}/real`, `${fdRoot}/storage`)
        let r = await syncByBuffer(async (fdDw) => {
            writeFiles(fdDw, { 'a.txt': 'A' })
            fs.rmdirSync(`${fdRoot}/storage`)
            link(`${fdRoot}/other`, `${fdRoot}/storage`)
        }, {
            fdFromStorageTempHists: `${fdRoot}/hists`,
            fdFromStorageTempHistStates: `${fdRoot}/states`,
            fdFromStorageTemp: `${fdRoot}/temp`,
            fdFromStorage: `${fdRoot}/storage`,
        })
        assert.deepEqual([r, readTree(`${fdRoot}/other`), readTree(`${fdRoot}/real`)], [{ b: true }, [['mine.txt', 'KEEP']], [['a.txt', 'A']]])
    })

    it('[R] should fail with a fixed message when the real place of a link cannot be read (by-nto1)', async function() {
        fs.mkdirSync(`${fdRoot}/real`)
        link(`${fdRoot}/real`, `${fdRoot}/hash`)
        let ori = fs.realpathSync.native
        let nCall = 0
        fs.realpathSync.native = () => {
            throw Object.assign(new Error('no permission'), { code: 'EACCES' })
        }
        try {
            let r = await syncByNTo1({
                fdFromStorageTempHash: `${fdRoot}/hash`,
                funGetVfpsSrc: async () => {
                    nCall++
                    return []
                },
            })
            assert.deepEqual([r.bErr, r.errs.map((e) => e.message), nCall], [true, ['invalid opt.fdFromStorageTempHash: must be a path whose real location can be read'], 0])
        }
        finally {
            fs.realpathSync.native = ori
        }
    })

    it('[R] should fail with a fixed message when it cannot be read whether an existing folder is a link (by-nto1)', async function() {
        let fdHash = path.resolve(fdRoot, 'hash')
        fs.mkdirSync(fdHash)
        let ori = fs.lstatSync
        let n = 0 //對該資料夾取狀態之次數
        let nFail = 0 //自第幾次起失敗
        fs.lstatSync = (p, ...args) => {
            if (path.resolve(String(p)) === fdHash) {
                n++
                if (nFail > 0 && n >= nFail) {
                    throw Object.assign(new Error('no permission'), { code: 'EACCES' })
                }
            }
            return ori(p, ...args)
        }
        let round = async () => {
            let nCall = 0
            let r = await syncByNTo1({
                fdFromStorageTempHash: `${fdRoot}/hash`,
                funGetVfpsSrc: async () => {
                    nCall++
                    nFail = nFail || n //列舉來源之前之最後一次, 即判定是否為連結者(建立資料夾之檢查在其前)
                    return []
                },
            })
            return [r.bErr, (r.errs || []).map((e) => [e.message, e.code]), nCall]
        }
        try {
            assert.deepEqual(await round(), [false, [], 1])
            assert.equal(nFail > 1, true)
            n = 0
            assert.deepEqual(await round(), [true, [['failed to create fdFromStorageTempHash', 'EACCES']], 0])
        }
        finally {
            fs.lstatSync = ori
        }
    })

})
