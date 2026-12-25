//sync-name-case.test.mjs: 規則帳本R-SYNC-CASE-01(只改大小寫之改名)之測試
//  規則: 不分大小寫之檔案系統上, 來源之檔只改大小寫之改名為新增一個檔名並刪除另一個, 兩者之目標檔為同一個, 不得於寫入後刪除;
//  by-1to1以檔案系統判定(dev與ino相同, 不提供ino者改比實際路徑)而不呼叫funRemove, 視為完成, 保留之檔名於本輪沒有新增或修改者於下一輪重做一次; 保留之檔名於本輪失敗者, 原檔名留為未完成;
//  取目標檔之狀態失敗(不是不存在)者不呼叫funRemove而記為失敗, 於下一輪重做; by-buffer以最近一輪之內容為準; by-nto1照樣交出兩者, 由funProc處理
//  分大小寫之檔案系統上兩者為不同檔案, 照常新增與刪除; 期望值依執行環境之檔案系統而定
//  each it標註之[R]為對應之規則句, 斷言為該句之翻譯, 非現狀指紋
import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { mock } from 'node:test'
import syncBy1To1 from '../src/syncBy1To1.mjs'
import syncByNTo1 from '../src/syncByNTo1.mjs'
import syncByBuffer from '../src/syncByBuffer.mjs'
import { createFolder, removeFolder, writeFiles, readTree, createLog } from './tools/syncFixture.mjs'


describe('sync-name-case', function() {

    let fdRoot = ''
    let isFold = false
    let ids = (rows) => rows.map((v) => v.id)
    let md5 = (s) => crypto.createHash('md5').update(s).digest('hex')
    let msgState = 'failed to read the state of the target file'

    beforeEach(function() {
        fdRoot = createFolder('sync-name-case')
        fs.writeFileSync(`${fdRoot}/probe`, '')
        isFold = fs.existsSync(`${fdRoot}/PROBE`)
    })

    afterEach(function() {
        mock.restoreAll()
        removeFolder(fdRoot)
    })

    //contents, 目標端各檔之內容(已排序), 檔名不分大小寫者一律轉為小寫比對
    let contents = (fd) => {
        return readTree(fd).filter(([, c]) => c !== null).map(([name, c]) => `${isFold ? name.toLowerCase() : name}=${c}`).sort()
    }

    //readCache, 快取檔內容為{檔名:hash}
    let readCache = () => {
        return Object.fromEntries(JSON.parse(fs.readFileSync(`${fdRoot}/hash/hash.json`, 'utf8')).map((v) => [v.id, v.hash]))
    }

    //mockState, 取目標檔之狀態時先以其檔名呼叫fun(可拋錯), 再以其回傳之屬性改寫狀態; 回傳各次所取之檔名
    let mockState = (fun) => {
        let ori = fs.lstatSync
        let fns = []
        mock.method(fs, 'lstatSync', function(...args) {
            let [, fn] = String(args[0]).replaceAll('\\', '/').split('/self/')
            if (!args[1]?.bigint || fn === undefined) {
                return ori.apply(this, args)
            }
            fns.push(fn)
            let kp = fun(fn)
            return Object.assign(ori.apply(this, args), kp)
        })
        return fns
    }
    let failAt = (name, code) => mockState((fn) => {
        if (fn === name) {
            throw Object.assign(new Error(`${code}: operation failed, lstat '${fn}'`), { code })
        }
        return {}
    })

    describe('by-1to1', function() {

        //mk, 來源清單由st.files(檔名對內容)決定, 不經磁碟之來源資料夾, 使檔名含子資料夾者亦可測
        let mk = (files) => {
            let st = { files, calls: [], bad: '' }
            let log = createLog()
            let round = async () => {
                st.calls = []
                log.infos.length = 0
                removeFolder(`${fdRoot}/src`)
                fs.mkdirSync(`${fdRoot}/src`)
                let vfps = Object.entries(st.files).map(([name, text]) => {
                    let fp = `${fdRoot}/src/${name}`
                    fs.mkdirSync(path.dirname(fp), { recursive: true })
                    fs.writeFileSync(fp, text)
                    return { name, path: fp }
                })
                return await syncBy1To1({
                    fdSrcStorage: `${fdRoot}/src`,
                    fdFromStorageTempHash: `${fdRoot}/hash`,
                    fdSelfStorage: `${fdRoot}/self`,
                    funGetVfpsSrc: async () => vfps,
                    funProc: async ({ fn, fpSrc, fpTar }, kind) => {
                        st.calls.push(`${kind}:${fn}`)
                        if (fn === st.bad) {
                            throw new Error('disk')
                        }
                        fs.mkdirSync(path.dirname(fpTar), { recursive: true })
                        fs.copyFileSync(fpSrc, fpTar)
                    },
                    funRemove: async ({ fn, fpTar }, kind) => {
                        st.calls.push(`${kind}:${fn}`)
                        fs.rmSync(fpTar, { force: true })
                    },
                    srLog: log.srLog,
                })
            }
            return { st, log, round }
        }

        //renames: [名稱, 原檔名, 新檔名, 新內容]
        let renames = [
            ['the same content', 'report.txt', 'Report.txt', '1'],
            ['another content', 'report.txt', 'REPORT.TXT', '2'],
            ['a sub folder', 'sub/a.txt', 'Sub/a.txt', '2'],
            ['a letter outside ASCII', '\u00e9.txt', '\u00c9.txt', '2'],
        ]
        for (let [name, a, b, text] of renames) {
            it(`[R] should keep the file in the target when only the case of its name is changed (${name})`, async function() {
                let { st, log, round } = mk({ [a]: '1', 'x.txt': 'X' })
                await round()
                st.files = { [b]: text, 'x.txt': 'X' }
                let r = await round()
                assert.deepEqual([r.b, r.bErr, ids(r.add), ids(r.remove), ids(r.same)], [true, false, [b], [a], ['x.txt']])
                assert.deepEqual(st.calls, isFold ? [`add:${b}`] : [`add:${b}`, `remove:${a}`])
                assert.equal(log.infos.filter((v) => v.msg === 'skip, the target file belongs to another file of the source').length, isFold ? 1 : 0)
                assert.deepEqual(contents(`${fdRoot}/self`), [isFold ? `${b.toLowerCase()}=${text}` : `${b}=${text}`, 'x.txt=X'].sort())

                //已視為完成, 其後無差異; 改回原名者亦同
                assert.deepEqual(await round(), { b: false, bErr: false })
                st.files = { [a]: '3', 'x.txt': 'X' }
                await round()
                assert.deepEqual(contents(`${fdRoot}/self`), [`${isFold ? a.toLowerCase() : a}=3`, 'x.txt=X'].sort())
            })
        }

        it('[R] should add the file again in the next round when adding it under the new name failed', async function() {
            let { st, round } = mk({ 'report.txt': '1' })
            await round()
            st.files = { 'Report.txt': '2' }
            st.bad = 'Report.txt'
            assert.equal((await round()).bErr, true)
            st.bad = ''
            let r = await round()
            assert.deepEqual([r.bErr, st.calls], [false, ['add:Report.txt']])
            assert.deepEqual(contents(`${fdRoot}/self`), [isFold ? 'report.txt=2' : 'Report.txt=2'])
        })

        it('[R] should not take the former name as removed when adding the file under the new name failed, so that an empty list is refused, and settle after one redo', async function() {
            if (!isFold) {
                this.skip()
            }
            let { st, log, round } = mk({ 'report.txt': '1' })
            await round()
            st.files = { 'Report.txt': '2' }
            st.bad = 'Report.txt'
            let r = await round()
            assert.deepEqual([r.b, r.bErr, r.add, r.remove, st.calls], [false, true, [], [], ['add:Report.txt']])
            assert.deepEqual(readCache(), { 'Report.txt': `failed-add:${md5('2')}`, 'report.txt': `undone:${md5('1')}` })
            assert.deepEqual(log.infos.filter((v) => v.numFail !== undefined).map((v) => v.numFail), [2])

            //目標檔仍為舊檔名之內容, 其後之空清單不得刪掉它
            st.files = {}
            let r2 = await round()
            assert.deepEqual([r2.b, r2.bErr, r2.errs.map((e) => e.message), st.calls], [false, true, ['invalid funGetVfpsSrc result: must have at least one file unless opt.allowEmptySource is true'], []])
            assert.deepEqual(contents(`${fdRoot}/self`), ['report.txt=1'])

            st.files = { 'Report.txt': '2' }
            st.bad = ''
            let r3 = await round()
            assert.deepEqual([r3.bErr, ids(r3.add), ids(r3.remove), st.calls], [false, ['Report.txt'], ['report.txt'], ['add:Report.txt']])
            assert.deepEqual([contents(`${fdRoot}/self`), readCache()], [['report.txt=2'], { 'Report.txt': md5('2') }])
            assert.deepEqual([await round(), st.calls], [{ b: false, bErr: false }, []])
        })

        it('[R] should still remove a file really gone, also when the case of another name is changed in the same round', async function() {
            let { st, round } = mk({ 'a.txt': '1', 'b.txt': '1' })
            await round()
            st.files = { 'A.txt': '1' }
            await round()
            assert.deepEqual(st.calls, isFold ? ['add:A.txt', 'remove:b.txt'] : ['add:A.txt', 'remove:a.txt', 'remove:b.txt'])
            assert.deepEqual(contents(`${fdRoot}/self`), [isFold ? 'a.txt=1' : 'A.txt=1'])
        })

        it('[R] should still remove a file whose name is the same only by the case rules of the language, not of the file system', async function() {

            //大寫皆為SS.TXT, 於檔案系統上為兩個檔案
            let { st, round } = mk({ 'ss.txt': '1' })
            await round()
            st.files = { '\u00df.txt': '1' }
            await round()
            assert.deepEqual([st.calls, contents(`${fdRoot}/self`)], [['add:\u00df.txt', 'remove:ss.txt'], ['\u00df.txt=1']])
        })

        it('[R] should still remove a file which is a hard link of a file kept, as they are two files', async function() {
            let { st, round } = mk({ 'a.txt': '1', 'b.txt': '1' })
            await round()
            fs.rmSync(`${fdRoot}/self/a.txt`)
            fs.linkSync(`${fdRoot}/self/b.txt`, `${fdRoot}/self/a.txt`)
            st.files = { 'b.txt': '1' }
            await round()
            assert.deepEqual([st.calls, contents(`${fdRoot}/self`)], [['remove:a.txt'], ['b.txt=1']])
        })

        it('[R] should keep the file when only the case of its name is changed, also if the target file has another hard link', async function() {
            let { st, round } = mk({ 'report.txt': '1' })
            await round()
            fs.linkSync(`${fdRoot}/self/report.txt`, `${fdRoot}/other`)
            st.files = { 'Report.txt': '1' }
            await round()
            assert.deepEqual(st.calls, isFold ? ['add:Report.txt'] : ['add:Report.txt', 'remove:report.txt'])
            assert.deepEqual([contents(`${fdRoot}/self`), fs.readFileSync(`${fdRoot}/other`, 'utf8')], [[isFold ? 'report.txt=1' : 'Report.txt=1'], '1'])
        })

        for (let isKnown of [true, false]) {
            it(`[R] should still remove a file really gone when the file system gives no file identity${isKnown ? '' : ' and the real path cannot be read'}`, async function() {
                let { st, round } = mk({ 'a.txt': '1', 'b.txt': '1' })
                await round()
                st.files = { 'b.txt': '1' }
                let fns = mockState(() => ({ ino: 0n }))
                let nBad = 0
                if (!isKnown) {
                    let ori = fs.realpathSync.native
                    mock.method(fs.realpathSync, 'native', (fp, ...args) => {
                        if (path.basename(path.dirname(String(fp))) === 'self') {
                            nBad++
                            throw Object.assign(new Error('EPERM: operation failed'), { code: 'EPERM' })
                        }
                        return ori(fp, ...args)
                    })
                }
                let r = await round()
                assert.deepEqual([fns.length > 0, nBad > 0, r.bErr, st.calls], [true, !isKnown, false, ['remove:a.txt']])
                assert.deepEqual(contents(`${fdRoot}/self`), ['b.txt=1'])
            })
        }

        it('[R] should keep the file when only the case of its name is changed, also when the file system gives no file identity', async function() {
            let { st, round } = mk({ 'report.txt': '1', 'x.txt': 'X' })
            await round()
            st.files = { 'Report.txt': '2', 'x.txt': 'X' }
            let fns = mockState(() => ({ ino: 0n }))
            let r = await round()
            assert.deepEqual([fns.length > 0, r.bErr, ids(r.remove)], [true, false, ['report.txt']])
            assert.deepEqual(st.calls, isFold ? ['add:Report.txt'] : ['add:Report.txt', 'remove:report.txt'])
            assert.deepEqual(contents(`${fdRoot}/self`), [isFold ? 'report.txt=2' : 'Report.txt=2', 'x.txt=X'].sort())
        })

        it('[R] should still remove a target which is a link to the same place as a link kept, when the file system gives no file identity', async function() {
            let { st, round } = mk({ 'a.txt': '1', 'b.txt': '1' })
            await round()
            writeFiles(`${fdRoot}/real`, { 'x': '1' })
            let fps = ['a.txt', 'b.txt'].map((name) => `${fdRoot}/self/${name}`)
            for (let fp of fps) {
                fs.rmSync(fp)
                fs.symlinkSync(path.resolve(`${fdRoot}/real`), fp, 'junction')
            }
            try {
                st.files = { 'b.txt': '1' }
                mockState(() => ({ ino: 0n }))
                let r = await round()
                assert.deepEqual([r.bErr, st.calls], [false, ['remove:a.txt']])
                assert.deepEqual(readTree(`${fdRoot}/real`), [['x', '1']])
            }
            finally {
                fps.forEach((fp) => fs.rmSync(fp, { force: true }))
            }
        })

        //取狀態失敗者為待刪之檔名, 或只差大小寫之保留檔名
        for (let [name, code] of [['report.txt', 'EPERM'], ['report.txt', 'EACCES'], ['report.txt', 'EBUSY'], ['Report.txt', 'EBUSY'], ['Report.txt', 'EACCES']]) {
            it(`[R] should not call funRemove but fail the removal, and do it in the next round, when the state of the target file cannot be read (${name}, ${code})`, async function() {
                let { st, log, round } = mk({ 'report.txt': '1', 'x.txt': 'X' })
                await round()
                st.files = { 'Report.txt': '1', 'x.txt': 'X' }
                failAt(name, code)
                let r = await round()
                mock.restoreAll()
                assert.deepEqual([r.b, r.bErr, r.errs.map((e) => [e.message, e.code])], [true, true, [[msgState, code]]])
                assert.deepEqual([ids(r.add), r.remove, st.calls], [['Report.txt'], [], ['add:Report.txt']])
                assert.deepEqual(log.errors, [{ event: 'proc-remove-call-funRemove', fnSrc: '', fpSrc: '', fnTar: 'report.txt', fpTar: `${fdRoot}/self/report.txt`, msg: msgState, code }])
                assert.deepEqual(readCache(), { 'Report.txt': md5('1'), 'report.txt': `undone:${md5('1')}`, 'x.txt': md5('X') })

                let r2 = await round()
                assert.deepEqual([r2.bErr, ids(r2.remove), st.calls], [false, ['report.txt'], isFold ? [] : ['remove:report.txt']])
                assert.deepEqual(contents(`${fdRoot}/self`), [isFold ? 'report.txt=1' : 'Report.txt=1', 'x.txt=X'].sort())
                assert.equal('report.txt' in readCache(), false)
            })
        }

        it('[R] should still remove a file when only the state of another file kept cannot be read', async function() {
            let { st, round } = mk({ 'a.txt': '1', 'b.txt': '1', 'c.txt': '1' })
            await round()
            st.files = { 'b.txt': '1', 'c.txt': '1' }
            let fns = failAt('b.txt', 'EBUSY')
            let r = await round()
            assert.deepEqual([fns.includes('b.txt'), r.bErr, st.calls], [true, false, ['remove:a.txt']])
        })

        //使用端自訂目標檔名者, 來源之檔名未必能作為檔案名稱
        for (let code of ['ENOTDIR', 'ENAMETOOLONG', 'ERR_INVALID_ARG_VALUE']) {
            it(`[R] should call funRemove as before when there can be no file of the name (${code})`, async function() {
                let { st, round } = mk({ 'a.txt': '1', 'b.txt': '1' })
                await round()
                st.files = { 'b.txt': '1' }
                let fns = failAt('a.txt', code)
                let r = await round()
                assert.deepEqual([fns.includes('a.txt'), r.bErr, st.calls], [true, false, ['remove:a.txt']])
            })
        }

        //mk2, 來源(分大小寫)可同時有只差大小寫之檔名: 內容由st.files取得, 不以檔名寫至磁碟
        let mk2 = (files) => {
            let st = { files, calls: [], bad: '' }
            let round = async () => {
                st.calls = []
                let vfps = Object.entries(st.files).map(([name, text], i) => {
                    writeFiles(`${fdRoot}/src`, { [`${i}`]: text })
                    return { name, path: `${fdRoot}/src/${i}` }
                })
                return await syncBy1To1({
                    fdSrcStorage: `${fdRoot}/src`,
                    fdFromStorageTempHash: `${fdRoot}/hash`,
                    fdSelfStorage: `${fdRoot}/self`,
                    funGetVfpsSrc: async () => vfps,
                    funProc: async ({ fn, fpTar }, kind) => {
                        st.calls.push(`${kind}:${fn}`)
                        if (fn === st.bad) {
                            throw new Error('disk')
                        }
                        fs.writeFileSync(fpTar, st.files[fn])
                    },
                    funRemove: async ({ fn, fpTar }, kind) => {
                        st.calls.push(`${kind}:${fn}`)
                        fs.rmSync(fpTar, { force: true })
                    },
                })
            }
            return { st, round }
        }

        it('[R] should keep the target file when one of two names differing only in case is removed from the source, and redo the name kept once', async function() {
            let { st, round } = mk2({ 'report.txt': '1', 'Report.txt': '2' })
            await round()

            //後寫入者之內容留在目標, 而其來源被移除
            st.files = { 'report.txt': '1' }
            let r = await round()
            assert.deepEqual([r.bErr, ids(r.remove), ids(r.same)], [false, ['Report.txt'], ['report.txt']])
            assert.deepEqual([st.calls, contents(`${fdRoot}/self`)], isFold ? [[], ['report.txt=2']] : [['remove:Report.txt'], ['report.txt=1']])

            //下一輪重做保留者(重做失敗者再下一輪仍重做), 完成後不再重做
            if (isFold) {
                st.bad = 'report.txt'
                assert.deepEqual([(await round()).bErr, st.calls], [true, ['modify:report.txt']])
                st.bad = ''
                let r2 = await round()
                assert.deepEqual([r2.bErr, ids(r2.modify), st.calls], [false, ['report.txt'], ['modify:report.txt']])
            }
            assert.deepEqual(contents(`${fdRoot}/self`), ['report.txt=1'])
            assert.deepEqual([await round(), st.calls], [{ b: false, bErr: false }, []])
        })

        it('[R] should not redo the name kept when it was changed in the same round', async function() {
            let { st, round } = mk2({ 'report.txt': '1', 'Report.txt': '2' })
            await round()
            st.files = { 'report.txt': '3' }
            await round()
            assert.deepEqual([st.calls, contents(`${fdRoot}/self`)], [isFold ? ['modify:report.txt'] : ['modify:report.txt', 'remove:Report.txt'], ['report.txt=3']])
            assert.deepEqual([await round(), st.calls], [{ b: false, bErr: false }, []])
        })

        it('[R] should redo each name kept once when one of three names differing only in case is removed from the source', async function() {
            let { st, round } = mk2({ 'abc.txt': '1', 'Abc.txt': '2', 'ABC.txt': '3' })
            await round()
            st.files = { 'abc.txt': '1', 'Abc.txt': '2' }
            let r = await round()
            assert.deepEqual([r.bErr, ids(r.remove), st.calls], [false, ['ABC.txt'], isFold ? [] : ['remove:ABC.txt']])
            if (isFold) {
                let r2 = await round()
                assert.deepEqual([r2.bErr, ids(r2.modify), st.calls], [false, ['abc.txt', 'Abc.txt'], ['modify:abc.txt', 'modify:Abc.txt']])
            }
            assert.deepEqual(contents(`${fdRoot}/self`), isFold ? ['abc.txt=2'] : ['Abc.txt=2', 'abc.txt=1'])
            assert.deepEqual([await round(), st.calls], [{ b: false, bErr: false }, []])
        })

        it('[R] should not take the other name as removed when changing the name kept failed in the same round, and settle after one redo', async function() {
            if (!isFold) {
                this.skip()
            }
            let { st, round } = mk2({ 'report.txt': '1', 'Report.txt': '2' })
            await round()
            st.files = { 'report.txt': '3' }
            st.bad = 'report.txt'
            let r = await round()
            assert.deepEqual([r.b, r.bErr, r.modify, r.remove, st.calls], [false, true, [], [], ['modify:report.txt']])
            assert.deepEqual(readCache(), { 'report.txt': `undone:${md5('1')}`, 'Report.txt': `undone:${md5('2')}` })
            st.bad = ''
            let r2 = await round()
            assert.deepEqual([r2.bErr, ids(r2.modify), ids(r2.remove), st.calls], [false, ['report.txt'], ['Report.txt'], ['modify:report.txt']])
            assert.deepEqual([contents(`${fdRoot}/self`), readCache()], [['report.txt=3'], { 'report.txt': md5('3') }])
            assert.deepEqual([await round(), st.calls], [{ b: false, bErr: false }, []])
        })

        //bads: [失敗之保留者, 未變之保留者], 失敗者於來源清單內不論先後皆須計
        for (let [bad, other] of [['abc.txt', 'Abc.txt'], ['Abc.txt', 'abc.txt']]) {
            it(`[R] should not take one of three names differing only in case as removed when changing one name kept failed and the other one is unchanged, and settle after it is redone (${bad})`, async function() {
                if (!isFold) {
                    this.skip()
                }
                let olds = { 'abc.txt': '1', 'Abc.txt': '2' }
                let { st, round } = mk2({ ...olds, 'ABC.txt': '3' })
                await round()
                st.files = { ...olds, [bad]: '4' }
                st.bad = bad
                let r = await round()
                assert.deepEqual([r.b, r.bErr, r.modify, r.remove, ids(r.same), st.calls], [false, true, [], [], [other], [`modify:${bad}`]])
                assert.deepEqual(readCache(), { [bad]: `undone:${md5(olds[bad])}`, [other]: md5(olds[other]), 'ABC.txt': `undone:${md5('3')}` })

                st.bad = ''
                let r2 = await round()
                assert.deepEqual([r2.bErr, ids(r2.modify), ids(r2.remove), st.calls], [false, [bad], ['ABC.txt'], [`modify:${bad}`]])

                //未變之保留者依既有規則重做一次, 其後無差異
                let r3 = await round()
                assert.deepEqual([r3.bErr, ids(r3.modify), st.calls], [false, [other], [`modify:${other}`]])
                assert.deepEqual([contents(`${fdRoot}/self`), readCache()], [[`abc.txt=${olds[other]}`], { [bad]: md5('4'), [other]: md5(olds[other]) }])
                assert.deepEqual([await round(), st.calls], [{ b: false, bErr: false }, []])
            })
        }

        it('[R] should call funRemove as before when the target file does not exist', async function() {
            let { st, round } = mk({ 'a.txt': '1', 'b.txt': '1' })
            await round()
            fs.rmSync(`${fdRoot}/self/a.txt`)
            st.files = { 'b.txt': '1' }
            let r = await round()
            assert.deepEqual([r.bErr, st.calls], [false, ['remove:a.txt']])
        })

    })

    describe('by-buffer', function() {

        for (let numKeep of [1, 2, 3]) {
            it(`[R] should have the content of the latest round whatever the case of the name was in each round (numKeep ${numKeep})`, async function() {
                let names = ['report.txt', 'Report.txt', 'report.txt', 'REPORT.txt', 'Report.txt']
                for (let [i, name] of names.entries()) {
                    await syncByBuffer(async (fdDw) => {
                        writeFiles(fdDw, { [name]: `${i}`, 'x.txt': 'X' })
                    }, {
                        fdFromStorageTempHists: `${fdRoot}/hists`,
                        fdFromStorageTempHistStates: `${fdRoot}/states`,
                        fdFromStorageTemp: `${fdRoot}/temp`,
                        fdFromStorage: `${fdRoot}/storage`,
                        numKeep,
                    })
                    if (isFold) {
                        assert.deepEqual(contents(`${fdRoot}/storage`), [`report.txt=${i}`, 'x.txt=X'])
                    }
                    else {
                        assert.equal(fs.readFileSync(`${fdRoot}/storage/${name}`, 'utf8'), `${i}`)
                    }
                }
            })
        }

    })

    describe('by-nto1', function() {

        it('[R] should give both names to funProc, the new one as added and the former one as deleted', async function() {
            let name = 'report.txt'
            let seen = null
            writeFiles(`${fdRoot}/src`, { 'f.txt': '1' })
            let round = async () => await syncByNTo1({
                fdFromStorageTempHash: `${fdRoot}/hash`,
                funGetVfpsSrc: async () => [{ name, path: `${fdRoot}/src/f.txt` }],
                funProc: async (r) => {
                    seen = [ids(r.add), ids(r.diff), ids(r.del)]
                },
            })
            await round()
            name = 'Report.txt'
            await round()
            assert.deepEqual(seen, [['Report.txt'], [], ['report.txt']])
        })

    })

})
