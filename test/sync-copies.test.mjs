//sync-copies.test.mjs: 交給使用端之資料為複本, 套件之判斷只用自己之那一份 (規則帳本R-DATA-COPY-01); 清單逐一檢查 (R-SRC-ITEM-01); 儲存區hash檔之比對與順序無關 (R-STORAGEHASH-01)
//  each it標註之[R]為對應之規則句, 斷言為該句之翻譯, 非現狀指紋
import assert from 'assert/strict'
import fs from 'fs'
import syncByOrm from '../src/syncByOrm.mjs'
import syncBy1To1 from '../src/syncBy1To1.mjs'
import syncByNTo1 from '../src/syncByNTo1.mjs'
import syncByBuffer from '../src/syncByBuffer.mjs'
import { createFolder, removeFolder, writeFiles, readTree, listFiles, createLog, createTar, runRounds } from './tools/syncFixture.mjs'


describe('sync-copies', function() {

    let fdRoot = ''

    beforeEach(function() {
        fdRoot = createFolder('sync-copies')
    })

    afterEach(function() {
        removeFolder(fdRoot)
    })

    //spoils, 使用端對收到之資料所做之就地改動
    let spoils = {
        'empties every list': (r) => Object.values(r).forEach((vs) => vs.splice(0)),
        'changes every row': (r) => Object.values(r).forEach((vs) => vs.forEach((v) => {
            v.id = 'changed'
            delete v.hash
        })),
        'removes every key': (r) => Object.keys(r).forEach((k) => {
            delete r[k]
        }),
    }

    describe('by-nto1: the lists given to funProc', function() {

        for (let [name, spoil] of Object.entries(spoils)) {
            it(`[R] should give the events and the cache of the files processed when funProc ${name}`, async function() {
                let fdSrc = `${fdRoot}/src`
                let given = []
                let opt = {
                    fdFromStorageTempHash: `${fdRoot}/hash`,
                    funGetVfpsSrc: async () => listFiles(fdSrc),
                    funProc: async (r) => {
                        given.push(Object.fromEntries(Object.entries(r).map(([k, vs]) => [k, vs.map((v) => v.id)])))
                        spoil(r)
                    },
                }
                let ids = (r) => [r.b, r.bErr, r.add.map((v) => v.id), r.modify.map((v) => v.id), r.remove.map((v) => v.id), r.same.map((v) => v.id)]
                writeFiles(fdSrc, { 'a.txt': '1', 'b.txt': '1', 'c.txt': '1' })
                assert.deepEqual(ids(await syncByNTo1(opt)), [true, false, ['a.txt', 'b.txt', 'c.txt'], [], [], []])
                writeFiles(fdSrc, { 'a.txt': '2', 'd.txt': '1' })
                fs.rmSync(`${fdSrc}/b.txt`)
                assert.deepEqual(ids(await syncByNTo1(opt)), [true, false, ['d.txt'], ['a.txt'], ['b.txt'], ['c.txt']])
                assert.deepEqual(given[1], { add: ['d.txt'], diff: ['a.txt'], del: ['b.txt'], same: ['c.txt'] })
                assert.deepEqual(ids({ add: [], modify: [], remove: [], same: [], ...await syncByNTo1(opt) }), [false, false, [], [], [], []])
            })
        }

    })

    describe('by-orm: the rows given to the target', function() {

        let src = () => ({ select: async () => [{ id: 'a', v: 1, sub: { n: 1 } }, { id: 'b', v: 1, sub: { n: 1 } }] })

        it('[R] should send the rows of the source in the events, and change nothing of the source, when the target changes the rows it is given', async function() {
            let rows = [{ id: 'a', v: 1, sub: { n: 1 } }, { id: 'n', v: 1, sub: { n: 1 } }]
            let t = createTar([{ id: 'a', v: 0, sub: { n: 0 } }, { id: 'x', v: 0 }])
            let spoil = (rs, apply) => {
                apply(rs)
                rs.forEach((dt) => {
                    dt.v = 'changed'
                    if (dt.sub) {
                        dt.sub.n = 'changed'
                    }
                })
                rs.splice(0)
            }
            t.faults.insert = [spoil]
            t.faults.save = [spoil]
            t.faults.del = [spoil]
            let r = await syncByOrm({ select: async () => rows }, t.tar, { key: 'id' })
            assert.deepEqual([r.b, r.bErr, r.insert, r.save, r.del], [true, false, [{ id: 'n', v: 1, sub: { n: 1 } }], [{ id: 'a', v: 1, sub: { n: 1 } }], [{ id: 'x', v: 0 }]])
            assert.deepEqual(rows, [{ id: 'a', v: 1, sub: { n: 1 } }, { id: 'n', v: 1, sub: { n: 1 } }])
        })

        it('[R] should report the rows not written also when the target changes the rows it is given into what it holds', async function() {
            let t = createTar([{ id: 'a', v: 0, sub: { n: 0 } }, { id: 'b', v: 1, sub: { n: 1 } }])
            t.faults.save = [(rs) => rs.forEach((dt) => Object.assign(dt, { v: 0, sub: { n: 0 } }))]
            let r = await syncByOrm(src(), t.tar, { key: 'id' })
            assert.deepEqual([r.b, r.bErr, r.save, r.errs.map((e) => e.message)], [false, true, [], ['failed to save: some rows in the target are unchanged']])
        })

        it('[R] should keep the values which are not plain objects as they are (a Date, an instance of a class with private fields)', async function() {
            class Id {

                #v = 0

                constructor(v) {
                    this.#v = v
                }

                toString() {
                    return `id-${this.#v}`
                }

            }
            let id = new Id(7)
            let d = new Date(0)
            let got = null
            let tar = {
                select: async () => got === null ? [] : got,
                insert: async (rows) => {
                    got = rows
                },
            }
            let r = await syncByOrm({ select: async () => [{ id: 'a', ref: id, d }] }, tar, { key: 'id' })
            assert.deepEqual([r.bErr, String(got[0].ref), got[0].ref === id, got[0].d === d], [false, 'id-7', true, true])
        })

    })

    describe('WDataSyncer: the data given to the listeners', function() {

        it('[R] should give each event its own data, whatever the listeners of the former events did to theirs', async function() {
            let t = createTar([{ id: 'a', v: 0 }, { id: 's', v: 1 }, { id: 'x', v: 0 }])
            let rows = [{ id: 'a', v: 1 }, { id: 'n', v: 1 }, { id: 's', v: 1 }]
            let seen = await runRoundsSpoiled('by-orm', { src: { select: async () => rows }, tar: t.tar, key: 'id' })
            let ins = [{ id: 'n', v: 1 }]
            let save = [{ id: 'a', v: 1 }]
            let del = [{ id: 'x', v: 0 }]
            assert.deepEqual(seen, [
                ['insert', ins],
                ['change', { type: 'insert', items: ins }],
                ['save', save],
                ['change', { type: 'save', items: save }],
                ['del', del],
                ['change', { type: 'del', items: del }],
                ['change-all', { b: true, bErr: false, del, insert: ins, same: [{ id: 's', v: 1 }], save }],
            ])
            assert.deepEqual(rows, [{ id: 'a', v: 1 }, { id: 'n', v: 1 }, { id: 's', v: 1 }])
        })

        it('[R] should do so for the files as well (by-1to1)', async function() {
            writeFiles(`${fdRoot}/src`, { 'a.txt': 'A' })
            let seen = await runRoundsSpoiled('by-1to1', {
                fdSrcStorage: `${fdRoot}/src`,
                fdFromStorageTempHash: `${fdRoot}/hash`,
                fdSelfStorage: `${fdRoot}/self`,
                funGetVfpsSrc: async () => listFiles(`${fdRoot}/src`),
                funProc: async () => {},
            })
            let pick = (vs) => vs.map((v) => v.id)
            assert.deepEqual(seen.map(([name, v]) => [name, pick(name === 'change' ? v.items : name === 'change-all' ? v.add : v)]), [['add', ['a.txt']], ['change', ['a.txt']], ['change-all', ['a.txt']]])
        })

        //runRoundsSpoiled, 執行一輪, 各監聽器先記錄收到之資料, 再就地清空
        let runRoundsSpoiled = async (mode, opt) => {
            let seen = []
            let copy = (v) => JSON.parse(JSON.stringify(v))
            let clean = (v) => {
                if (Array.isArray(v)) {
                    v.forEach((dt) => Object.keys(dt).forEach((k) => {
                        delete dt[k]
                    }))
                    v.splice(0)
                    return
                }
                Object.values(v).filter((u) => Array.isArray(u)).forEach(clean)
            }
            let { default: WDataSyncer } = await import('../src/WDataSyncer.mjs')
            await new Promise((resolve) => {
                let ev = WDataSyncer(mode, {
                    timeInterval: 5,
                    ...opt,
                    onTrace: (e) => {
                        if (e.type === 'done') {
                            ev.clear()
                            resolve()
                        }
                    },
                })
                for (let name of ['insert', 'save', 'del', 'add', 'modify', 'remove', 'change', 'change-all']) {
                    ev.on(name, (v) => {
                        seen.push([name, copy(v)])
                        clean(v)
                    })
                }
            })
            return seen
        }

    })

    describe('a list whose items are not all objects', function() {

        //lists: [名稱, 清單, 訊息], 陣列之洞與null、{}同一處置
        let hole = (n, rows = {}) => {
            let r = Array.from({ length: 0 })
            r.length = n
            return Object.assign(r, rows)
        }
        let msgItem = (i) => `invalid funGetVfpsSrc result[${i}]: must be an object`
        let msgPath = (i) => `invalid funGetVfpsSrc result[${i}].path: must be a non-empty string`
        let ok = () => ({ name: 'a.txt', path: `${fdRoot}/src/a.txt` })
        let lists = [
            ['only a hole', () => hole(1), msgItem(0)],
            ['many holes', () => hole(1000), msgItem(0)],
            ['a hole after a file', () => hole(2, { 0: ok() }), msgItem(1)],
            ['a hole before a file', () => hole(2, { 1: ok() }), msgItem(0)],
            ['null', () => [null], msgItem(0)],
            ['undefined after a file', () => [ok(), undefined], msgItem(1)],
            ['a string', () => [`${fdRoot}/src/a.txt`], msgItem(0)],
            ['{}', () => [{}], msgPath(0)],
            ['an object without path', () => [ok(), { name: 'b.txt' }], msgPath(1)],
            ['an object whose path is empty', () => [{ name: 'b.txt', path: '' }], msgPath(0)],
        ]

        for (let mode of ['by-1to1', 'by-nto1']) {
            for (let [name, mk, msg] of lists) {
                for (let allowEmptySource of [false, true]) {
                    it(`[R] should fail the round, call no callback and leave the cache as it is (${mode}, ${name}, allowEmptySource: ${allowEmptySource})`, async function() {
                        writeFiles(`${fdRoot}/src`, { 'a.txt': 'A', 'b.txt': 'B' })
                        let calls = []
                        let isBad = false
                        let opt = {
                            fdSrcStorage: `${fdRoot}/src`,
                            fdFromStorageTempHash: `${fdRoot}/hash`,
                            fdSelfStorage: `${fdRoot}/self`,
                            allowEmptySource,
                            funGetVfpsSrc: async () => isBad ? mk() : listFiles(`${fdRoot}/src`),
                            funProc: async () => calls.push('proc'),
                            funRemove: async () => calls.push('remove'),
                            funPreEnd: async () => calls.push('end'),
                        }
                        let run = mode === 'by-1to1' ? syncBy1To1 : syncByNTo1
                        assert.equal((await run(opt)).b, true)
                        let before = readTree(`${fdRoot}/hash`)
                        calls.length = 0
                        isBad = true
                        let r = await run(opt)
                        assert.deepEqual([r.b, r.bErr, r.errs.map((e) => e.message), calls, readTree(`${fdRoot}/hash`)], [false, true, [msg], [], before])
                    })
                }
            }
        }

        for (let side of ['src', 'tar']) {
            for (let [name, mk] of [['only a hole', () => hole(1)], ['a hole after a row', () => hole(2, { 0: { id: 'a' } })], ['null', () => [null]]]) {
                it(`[R] should fail the round and write nothing when the ${side} gives such a list (by-orm, ${name})`, async function() {
                    let t = createTar([{ id: 'a' }])
                    let src = { select: async () => [{ id: 'a' }, { id: 'b' }] }
                    if (side === 'src') {
                        src.select = async () => mk()
                    }
                    else {
                        t.faults.select = [() => mk()]
                    }
                    await assert.rejects(syncByOrm(src, t.tar, { key: 'id' }), { message: new RegExp(`^invalid ${side === 'src' ? 'ltdtNew' : 'ltdtOld'}\\[\\d\\]: must be an object$`) })
                    assert.deepEqual([t.calls.insert, t.calls.save, t.calls.del], [[], [], []])
                })
            }
        }

        //兩邊皆無效時, 先檢查目標再檢查來源, 皆先於主鍵之檢查
        for (let [name, mkSrc, mkTar, msg] of [
            ['both have a non-object: the target is named', () => hole(1), () => [null], 'invalid ltdtOld[0]: must be an object'],
            ['a hole in the source and a target row without the key: the source is named', () => hole(1), () => [{ name: 'x' }], 'invalid ltdtNew[0]: must be an object'],
        ]) {
            it(`[R] should name one side in a fixed order when both lists are invalid (by-orm, ${name})`, async function() {
                let t = createTar([{ id: 'a' }])
                t.faults.select = [mkTar]
                await assert.rejects(syncByOrm({ select: async () => mkSrc() }, t.tar, { key: 'id' }), { message: msg })
                assert.deepEqual([t.calls.insert, t.calls.save, t.calls.del], [[], [], []])
            })
        }

    })

    describe('by-buffer: hash.json in another order', function() {

        let run = (files) => syncByBuffer(async (fdDw) => {
            writeFiles(fdDw, files)
        }, {
            fdFromStorageTempHists: `${fdRoot}/hists`,
            fdFromStorageTempHistStates: `${fdRoot}/states`,
            fdFromStorageTemp: `${fdRoot}/temp`,
            fdFromStorage: `${fdRoot}/storage`,
            fdFromStorageHash: `${fdRoot}/hash`,
            useStorageHash: true,
            numKeep: 1,
        })
        let fpHash = () => `${fdRoot}/hash/hash.json`
        let read = () => JSON.parse(fs.readFileSync(fpHash(), 'utf8'))

        //依碼元順序: 大寫先於小寫, 'Z' < 'a' < 'ä'
        let files = { 'a.txt': '1', 'Z.txt': '2', 'b10.txt': '3', 'b9.txt': '4', 'ä.txt': '5' }

        it('[R] should be no change when only the order of the items differs, and be a change when a hash or a name differs', async function() {
            assert.deepEqual(await run(files), { b: true })
            let rows = read()
            assert.equal(rows.length, 5)
            for (let shown of [[...rows].reverse(), [rows[2], rows[0], rows[4], rows[1], rows[3]]]) {
                fs.writeFileSync(fpHash(), JSON.stringify(shown))
                assert.deepEqual(await run(files), { b: false })
                assert.deepEqual(read(), shown)
            }
            for (let shown of [
                rows.map((v, i) => i === 0 ? { ...v, hash: 'x' } : v).reverse(),
                rows.slice(1),
                [...rows, rows[0]],
                rows.map((v, i) => i === 0 ? { ...v, id: 'other' } : v),
            ]) {
                fs.writeFileSync(fpHash(), JSON.stringify(shown))
                assert.deepEqual(await run(files), { b: true })
                assert.deepEqual(new Map(read().map((v) => [v.id, v.hash])), new Map(rows.map((v) => [v.id, v.hash])))
            }
        })

        it('[R] should take a content which is not a list of items as different, write it again and go on', async function() {
            await run(files)
            let rows = read()
            for (let text of ['null', '{}', '5', '"x"', '[null]', '[1,"a"]', '[[]]', '[{}]', '[]']) {
                fs.writeFileSync(fpHash(), text)
                assert.deepEqual(await run(files), { b: true }, text)
                assert.deepEqual(read(), rows, text)
            }
        })

    })

    it('[R] should run a whole round with rows given as frozen objects', async function() {
        let rows = Object.freeze([Object.freeze({ id: 'a', v: 1 }), Object.freeze({ id: 'b', v: 1 })])
        let t = createTar([{ id: 'a', v: 0 }])
        let r = await runRounds('by-orm', { src: { select: async () => rows }, tar: t.tar, key: 'id' })
        assert.deepEqual([r.errors, t.rows()], [[], [{ id: 'a', v: 1 }, { id: 'b', v: 1 }]])
        assert.deepEqual(createLog().errors, [])
    })

})
