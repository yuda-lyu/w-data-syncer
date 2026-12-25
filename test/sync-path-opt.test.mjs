//sync-path-opt.test.mjs: 規則帳本R-OPT-READ-01規則6(寫入或刪除目標之路徑選項)、R-FD-SEPARATE-01(工作資料夾不得重疊)與R-BUF-HIST-01(紀錄欄位、檔名為鍵)之測試
//  規則: 路徑選項給了而無效(含純空白、含純空白之一段)即拒絕, 不改用預設; 同一同步器所用之各資料夾相同、互相包含或無從判定者拒絕; 兩者皆先於建立、寫入與刪除任何資料夾, 訊息不帶路徑
//  each it標註之[R]為對應之規則句, 斷言為該句之翻譯, 非現狀指紋
import assert from 'assert/strict'
import fs from 'fs'
import syncBy1To1 from '../src/syncBy1To1.mjs'
import syncByNTo1 from '../src/syncByNTo1.mjs'
import syncByBuffer from '../src/syncByBuffer.mjs'
import { createFolder, removeFolder, writeFiles, readTree, listFiles, createLog } from './tools/syncFixture.mjs'


describe('sync-path-opt', function() {

    let fdCwd = process.cwd()
    let fdRoot = ''

    //各案之工作目錄為自己之暫存夾, 使預設資料夾(相對路徑)落於其內
    beforeEach(function() {
        fdRoot = createFolder('sync-path-opt')
        process.chdir(fdRoot)
    })

    afterEach(function() {
        process.chdir(fdCwd)
        removeFolder(fdRoot)
    })

    //defs, 各選項之預設資料夾
    let defs = {
        fdFromStorageTempHash: '_fromStorageTempHash',
        fdSelfStorage: '_selfStorage',
        fdFromStorageTempHists: '_fromStorageTempHists',
        fdFromStorageTempHistStates: '_fromStorageTempHistStates',
        fdFromStorageTemp: '_fromStorageTemp',
        fdFromStorage: '_fromStorage',
        fdFromStorageHash: '_fromStorageHash',
    }

    //modes, 各模式之執行函數: 回傳{ msg, nCall }, msg為該輪之錯誤訊息(無錯誤為null), nCall為使用端函數被呼叫之次數
    let modes = {
        'by-1to1': {
            keys: ['fdFromStorageTempHash', 'fdSelfStorage'],
            run: async (part) => {
                let nCall = 0
                let log = createLog()
                let opt = Object.defineProperties({
                    fdSrcStorage: './src',
                    funGetVfpsSrc: async () => {
                        nCall++
                        return listFiles('./src')
                    },
                    funProc: async () => {
                        nCall++
                    },
                    srLog: log.srLog,
                }, Object.getOwnPropertyDescriptors(part))
                let r = await syncBy1To1(opt)
                assert.equal(log.errors.length, r.bErr ? 1 : 0)
                return { msg: r.bErr ? log.errors[0].msg : null, nCall }
            },
        },
        'by-nto1': {
            keys: ['fdFromStorageTempHash'],
            run: async (part) => {
                let nCall = 0
                let log = createLog()
                let opt = Object.defineProperties({
                    funGetVfpsSrc: async () => {
                        nCall++
                        return listFiles('./src')
                    },
                    funProc: async () => {
                        nCall++
                    },
                    srLog: log.srLog,
                }, Object.getOwnPropertyDescriptors(part))
                let r = await syncByNTo1(opt)
                assert.equal(log.errors.length, r.bErr ? 1 : 0)
                return { msg: r.bErr ? log.errors[0].msg : null, nCall }
            },
        },
        'by-buffer': {
            keys: ['fdFromStorageTempHists', 'fdFromStorageTempHistStates', 'fdFromStorageTemp', 'fdFromStorage', 'fdFromStorageHash'],
            run: async (part) => {
                let nCall = 0
                let opt = Object.defineProperties({ useStorageHash: true }, Object.getOwnPropertyDescriptors(part))
                let msg = null
                try {
                    await syncByBuffer(async (fdDw) => {
                        nCall++
                        writeFiles(fdDw, { 'n.txt': 'N' })
                    }, opt)
                }
                catch (err) {
                    msg = err.message
                }
                return { msg, nCall }
            },
        },
    }

    //setAll, 建立來源與全部預設資料夾, 各放一個他人之檔案
    let setAll = () => {
        writeFiles('./src', { 'a.txt': 'A' })
        for (let fd of Object.values(defs)) {
            writeFiles(`./${fd}`, { 'keep.txt': 'KEEP' })
        }
    }

    describe('invalid path options', function() {

        let invalids = [
            [`''`, (k) => ({ [k]: '' })],
            ['123', (k) => ({ [k]: 123 })],
            ['{}', (k) => ({ [k]: {} })],
            ['a string with NUL', (k) => ({ [k]: 'secret\u0000x' }), 'must not contain a NUL character'],
            ['a space', (k) => ({ [k]: ' ' }), 'must be a non-blank string'],
            ['full-width spaces', (k) => ({ [k]: '\u3000\u3000' }), 'must be a non-blank string'],
            ['a blank folder at the end', (k) => ({ [k]: './ ' }), 'must not contain a blank path segment'],
            ['a blank folder in the middle', (k) => ({ [k]: './ /x' }), 'must not contain a blank path segment'],
            ['a throwing getter', (k) => Object.defineProperty({}, k, {
                enumerable: true,
                get: () => {
                    throw new Error('getter')
                },
            })],
        ]

        for (let [mode, { keys, run }] of Object.entries(modes)) {
            for (let key of keys) {

                it(`[R] should refuse an invalid ${key} without touching any folder (${mode})`, async function() {
                    setAll()
                    let before = readTree('.')
                    for (let [name, mkPart, desc = 'must be a non-empty string'] of invalids) {
                        assert.deepEqual(await run(mkPart(key)), { msg: `invalid opt.${key}: ${desc}`, nCall: 0 }, name)
                        assert.deepEqual(readTree('.'), before, name)
                    }
                })

                it(`[R] should not create any folder when ${key} is invalid (${mode})`, async function() {
                    writeFiles('./src', { 'a.txt': 'A' })
                    let before = readTree('.')
                    assert.deepEqual(await run({ [key]: '' }), { msg: `invalid opt.${key}: must be a non-empty string`, nCall: 0 })
                    assert.deepEqual(readTree('.'), before)
                })

                it(`[R] should use the default folder when ${key} is undefined or null (${mode})`, async function() {
                    for (let v of [undefined, null]) {
                        writeFiles('./src', { 'a.txt': 'A' })
                        let r = await run({ [key]: v })
                        assert.equal(r.msg, null)
                        assert.equal(fs.statSync(`./${defs[key]}`).isDirectory(), true)
                        for (let fd of fs.readdirSync('.')) {
                            removeFolder(fd)
                        }
                    }
                })

            }
        }

        it('[R] should neither read nor create fdFromStorageHash unless useStorageHash is true', async function() {
            for (let v of [undefined, false, 'true', 1]) {
                assert.deepEqual(await modes['by-buffer'].run({ useStorageHash: v, fdFromStorageHash: 123 }), { msg: null, nCall: 1 })
            }
            assert.equal(fs.existsSync(`./${defs.fdFromStorageHash}`), false)
        })

        it('[R] should refuse an opt that is not a plain object', async function() {
            let r = await syncBy1To1([])
            assert.deepEqual([r.b, r.bErr, r.errs.map((e) => e.message)], [false, true, ['invalid opt: must be a readable object']])
            r = await syncByNTo1([])
            assert.deepEqual([r.b, r.bErr, r.errs.map((e) => e.message)], [false, true, ['invalid opt: must be a readable object']])
            assert.deepEqual(readTree('.'), [])
        })

    })

    describe('opt.fdSrcStorage', function() {

        let msg = 'invalid opt.fdSrcStorage: must be an existing directory'

        for (let [name, v] of [['a missing folder', './secret-none'], ['a file', './file.txt'], ['undefined', undefined], ['123', 123], ['a space', ' ']]) {
            it(`[R] should refuse ${name} with a fixed message, creating no folder`, async function() {
                fs.writeFileSync('./file.txt', 'F')
                assert.deepEqual(await modes['by-1to1'].run({ fdSrcStorage: v }), { msg, nCall: 0 })
                assert.deepEqual(readTree('.'), [['file.txt', 'F']])
            })
        }

    })

    describe('overlapping folders', function() {

        let nm = (keys) => keys.map((k) => `opt.${k}`).join(', ')
        let ks1 = ['fdSrcStorage', 'fdFromStorageTempHash', 'fdSelfStorage']
        let ksB = modes['by-buffer'].keys
        let msgOverlap = (keys) => `invalid ${nm(keys)}: must not be the same or contain one another`
        let msgReal = (keys) => `invalid ${nm(keys)}: must be paths whose real location can be read`

        //cases, 各案之資料夾x內已有他人檔案; link為指向x之目錄連結
        let cases = [
            ['the same folder (storage and hists)', 'by-buffer', { fdFromStorage: './x', fdFromStorageTempHists: './x' }, msgOverlap(ksB)],
            ['the same folder (storage and temp)', 'by-buffer', { fdFromStorage: './x', fdFromStorageTemp: './x/' }, msgOverlap(ksB)],
            ['the same folder (states and hash)', 'by-buffer', { fdFromStorageTempHistStates: './x', fdFromStorageHash: './x' }, msgOverlap(ksB)],
            ['one inside another', 'by-buffer', { fdFromStorage: './x', fdFromStorageTemp: './x/sub' }, msgOverlap(ksB)],
            ['one containing another', 'by-buffer', { fdFromStorage: './x/sub', fdFromStorageTemp: './x' }, msgOverlap(ksB)],
            ['a link to the same folder', 'by-buffer', { fdFromStorage: './x', fdFromStorageTemp: './link' }, msgOverlap(ksB)],
            ['a given folder equal to a default one', 'by-buffer', { fdFromStorage: './_fromStorageTemp' }, msgOverlap(ksB)],
            ['four folders without useStorageHash', 'by-buffer', { useStorageHash: false, fdFromStorage: './x', fdFromStorageTemp: './x' }, msgOverlap(ksB.slice(0, 4))],
            ['a dangling link', 'by-buffer', { fdFromStorage: './x', fdFromStorageTemp: './dangling' }, msgReal(ksB)],
            ['source and self', 'by-1to1', { fdSrcStorage: './x', fdSelfStorage: './x' }, msgOverlap(ks1)],
            ['self inside the source', 'by-1to1', { fdSrcStorage: './x', fdSelfStorage: './x/self' }, msgOverlap(ks1)],
            ['source and hash', 'by-1to1', { fdSrcStorage: './x', fdFromStorageTempHash: './x' }, msgOverlap(ks1)],
            ['hash and self through a link', 'by-1to1', { fdSelfStorage: './x', fdFromStorageTempHash: './link' }, msgOverlap(ks1)],
            ['a source equal to the default self', 'by-1to1', { fdSrcStorage: './_selfStorage' }, msgOverlap(ks1)],
            ['a dangling link', 'by-1to1', { fdSelfStorage: './dangling' }, msgReal(ks1)],
        ]

        for (let [name, mode, part, msg] of cases) {
            it(`[R] should refuse ${name} and keep existing files (${mode})`, async function() {
                writeFiles('./src', { 'a.txt': 'A' })
                writeFiles('./x', { 'keep.txt': 'KEEP' })
                writeFiles('./_fromStorageTemp', { 'keep.txt': 'KEEP' })
                writeFiles('./_selfStorage', { 'keep.txt': 'KEEP' })
                fs.symlinkSync(fs.realpathSync('./x'), './link', 'junction')
                fs.mkdirSync('./gone')
                fs.symlinkSync(fs.realpathSync('./gone'), './dangling', 'junction')
                fs.rmdirSync('./gone')
                let snap = () => [fs.readdirSync('.').sort(), readTree('./src'), readTree('./x'), readTree('./_fromStorageTemp'), readTree('./_selfStorage')]
                let before = snap()
                assert.deepEqual(await modes[mode].run(part), { msg, nCall: 0 })
                assert.deepEqual(snap(), before)
            })
        }

        it('[R] should accept folders side by side, including names sharing a prefix', async function() {
            writeFiles('./src', { 'a.txt': 'A' })
            assert.equal((await modes['by-1to1'].run({ fdSelfStorage: './w/self', fdFromStorageTempHash: './w/self2' })).msg, null)
            assert.equal((await modes['by-buffer'].run({ fdFromStorage: './w/s', fdFromStorageTemp: './w/s2', fdFromStorageHash: './w/s3' })).msg, null)
        })

    })

    describe('by-buffer history', function() {

        let opt = (add) => ({ fdFromStorageTempHists: './hists', fdFromStorageTempHistStates: './states', fdFromStorageTemp: './temp', fdFromStorage: './storage', ...add })

        it('[R] should sync files whose names are Object.prototype keys', async function() {
            let files = [['__proto__', 'P'], ['a.txt', 'A'], ['constructor', 'C'], ['length', 'L']]
            let log = createLog()
            let r = await syncByBuffer(async (fdDw) => {
                writeFiles(fdDw, files)
            }, opt({ srLog: log.srLog }))
            assert.deepEqual(r, { b: true })
            assert.deepEqual(new Map(readTree('./storage')), new Map(files))
            assert.deepEqual(log.infos.filter((v) => v.event === 'proc-kpFile-fromStorageTempHists' && v.msg === 'done').map((v) => v.num), [4])
        })

        it('[R] should log the numbers of rounds before, evicted and after', async function() {
            let log = createLog()
            let seen = []
            for (let i = 1; i <= 3; i++) {
                log.infos.length = 0
                await syncByBuffer(async (fdDw) => {
                    writeFiles(fdDw, { 'a.txt': `${i}` })
                }, opt({ numKeep: 2, srLog: log.srLog }))
                seen.push(...log.infos.filter((v) => v.event === 'proc-numKeep-fromStorageTempHists' && v.msg === 'done'))
            }
            let common = { event: 'proc-numKeep-fromStorageTempHists', numKeep: 2, msg: 'done' }
            assert.deepEqual(seen, [
                { ...common, numBefore: 1, numEvicted: 0, numAfter: 1 },
                { ...common, numBefore: 2, numEvicted: 0, numAfter: 2 },
                { ...common, numBefore: 3, numEvicted: 1, numAfter: 2 },
            ])
            assert.equal(fs.readdirSync('./hists').length, 2)
        })

    })

})
