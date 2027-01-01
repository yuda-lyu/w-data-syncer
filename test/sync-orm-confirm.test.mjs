//sync-orm-confirm.test.mjs: 規則帳本R-ORM-CONFIRM-01(by-orm寫入以重讀目標確認)與其未完成刪除之記錄(ksDelWait)之測試
//  規則: 有寫入之輪寫完再讀一次目標, 結果只列已落地之列, 不解讀寫入函數之回傳值; 未落地者報錯並於下一輪補齊, 包含未完成之刪除
//  each it標註之[R]為對應之規則句, 斷言為該句之翻譯, 非現狀指紋
import assert from 'assert/strict'
import fs from 'fs'
import cloneDeep from 'lodash-es/cloneDeep.js'
import wo from 'w-orm-lowdb/src/WOrmLowdb.mjs'
import syncByOrm from '../src/syncByOrm.mjs'
import { createFolder, removeFolder, createLog, createTar, runRounds } from './tools/syncFixture.mjs'


let msgInsert = 'failed to insert: some rows are not in the target'
let msgSave = 'failed to save: some rows in the target are unchanged'
let msgDel = 'failed to delete: some rows are still in the target'
let msgArray = 'invalid tar.select result: must be an array'


describe('sync-orm-confirm', function() {

    let ids = (rows) => rows.map((v) => v.id)

    //mk, 來源st.rows與記憶體目標端, 各輪共用同一份ksDelWait(同WDataSyncer之用法)
    let mk = (rowsSrc, rowsTar, key = 'id') => {
        let st = { rows: rowsSrc }
        let t = createTar(rowsTar, key)
        let log = createLog()
        let ksDelWait = new Set()
        //round, 執行一輪; 未給引數者沿用同一個同步器之ksDelWait, 有給者(含undefined)原樣傳入
        let round = async (...inner) => {
            log.infos.length = 0
            log.errors.length = 0
            return await syncByOrm({ select: async () => cloneDeep(st.rows) }, t.tar, { key, srLog: log.srLog }, inner.length > 0 ? inner[0] : { ksDelWait })
        }
        return { st, t, log, round }
    }

    describe('rows not written', function() {

        //來源: a不變, b修改, c、d新增; e、f刪除, g、h修改
        let rowsSrc = [{ id: 'a', v: 1 }, { id: 'b', v: 2 }, { id: 'c', v: 3 }, { id: 'd', v: 4 }, { id: 'g', v: 7 }]
        let rowsTar = [{ id: 'a', v: 1 }, { id: 'b', v: 0 }, { id: 'e', v: 5 }, { id: 'f', v: 6 }, { id: 'g', v: 0 }]

        //kinds, 部分未寫入時之三種回傳形態, 結果須相同(不解讀回傳值)
        let kinds = [
            ['ok:0 with err', () => [{ n: 1, ok: 1 }, { n: 1, ok: 0, err: 'refused password=abc' }], { err: 'refused password=***' }],
            ['n:0, ok:1', () => [{ n: 1, ok: 1 }, { n: 0, ok: 1 }], {}],
            ['undefined', () => undefined, {}],
        ]

        //steps, 各步驟只寫第1列
        let steps = [
            { name: 'insert', key: 'd', msg: msgInsert, landed: { insert: ['c'], save: ['b', 'g'], del: ['e', 'f'] } },
            { name: 'save', key: 'g', msg: msgSave, landed: { insert: ['c', 'd'], save: ['b'], del: ['e', 'f'] } },
            { name: 'del', key: 'f', msg: msgDel, landed: { insert: ['c', 'd'], save: ['b', 'g'], del: ['e'] } },
        ]

        for (let step of steps) {
            for (let [name, ret, errAdd] of kinds) {
                it(`[R] should list only written rows and report the rest when ${step.name} writes partially and returns ${name}`, async function() {
                    let { t, log, round } = mk(rowsSrc, rowsTar)
                    t.faults[step.name] = [(rows, apply) => {
                        apply(rows.slice(0, 1))
                        return ret()
                    }]
                    let r = await round()
                    assert.deepEqual({ insert: ids(r.insert), save: ids(r.save), del: ids(r.del) }, step.landed)
                    assert.deepEqual([r.b, r.bErr, ids(r.same)], [true, true, ['a']])
                    assert.deepEqual(r.errs.map((e) => e.message), [step.msg])
                    assert.deepEqual(log.errors, [{ event: `syncByOrm-${step.name}`, keys: [step.key], num: 2, numFail: 1, msg: step.msg, ...errAdd }])

                    //下一輪只重做未落地者
                    t.calls.insert = []
                    t.calls.save = []
                    t.calls.del = []
                    let r2 = await round()
                    assert.deepEqual([r2.b, r2.bErr, 'errs' in r2], [true, false, false])
                    assert.deepEqual({ insert: t.calls.insert, save: t.calls.save, del: t.calls.del }, { insert: [], save: [], del: [], [step.name]: [[step.key]] })
                    assert.deepEqual(t.keys(), ['a', 'b', 'c', 'd', 'g'])
                    let r3 = await round()
                    assert.deepEqual([r3.b, r3.bErr], [false, false])
                })
            }
        }

        it('[R] should report one error for each step and b:false when nothing is written', async function() {
            let { t, log, round } = mk(rowsSrc, rowsTar)
            for (let k of ['insert', 'save', 'del']) {
                t.faults[k] = [() => ({ nInserted: 0, ok: 0 })]
            }
            let r = await round()
            assert.deepEqual([r.b, r.bErr, r.insert, r.save, r.del], [false, true, [], [], []])
            assert.deepEqual(r.errs.map((e) => e.message), [msgInsert, msgSave, msgDel])
            assert.deepEqual(log.errors.map((v) => [v.event, v.keys, v.num, v.numFail]), [
                ['syncByOrm-insert', ['c', 'd'], 2, 2],
                ['syncByOrm-save', ['b', 'g'], 2, 2],
                ['syncByOrm-del', ['e', 'f'], 2, 2],
            ])
        })

        it('[R] should not fail when reading err from a write result throws', async function() {
            let { t, log, round } = mk(rowsSrc, rowsTar)
            t.faults.insert = [() => [Object.defineProperty({}, 'err', {
                get: () => {
                    throw new Error('getter')
                },
            })]]
            let r = await round()
            assert.deepEqual(r.errs.map((e) => e.message), [msgInsert])
            assert.equal('err' in log.errors[0], false)
        })

    })

    describe('a write step rejects', function() {

        let boom = new Error('disk password=abc')
        let reject = (n) => (rows, apply) => {
            apply(rows.slice(0, n))
            throw boom
        }

        it('[R] should list the rows written before insert rejected and not run later steps', async function() {
            let { t, log, round } = mk([{ id: 'a', v: 2 }, { id: 'b', v: 1 }, { id: 'c', v: 1 }], [{ id: 'a', v: 1 }, { id: 'x', v: 1 }])
            t.faults.insert = [reject(1)]
            let r = await round()
            assert.deepEqual([r.b, r.bErr, ids(r.insert), r.save, r.del], [true, true, ['b'], [], []])
            assert.equal(r.errs.length, 1)
            assert.equal(r.errs[0], boom)
            assert.deepEqual([t.calls.save, t.calls.del], [[], []])
            assert.deepEqual(log.errors, [{ event: 'syncByOrm-insert', msg: 'disk password=***' }])
        })

        it('[R] should list inserted rows when save rejects, and redo only the save in the next round', async function() {
            let { t, round } = mk([{ id: 'a', v: 2 }, { id: 'b', v: 1 }], [{ id: 'a', v: 1 }])
            t.faults.save = [reject(0)]
            let r = await round()
            assert.deepEqual([r.b, r.bErr, ids(r.insert), r.save, r.errs[0] === boom], [true, true, ['b'], [], true])
            let r2 = await round()
            assert.deepEqual([r2.b, r2.bErr, r2.insert, ids(r2.save)], [true, false, [], ['a']])
        })

        it('[R] should list rows of earlier steps when del rejects', async function() {
            let { t, round } = mk([{ id: 'a', v: 2 }, { id: 'b', v: 1 }], [{ id: 'a', v: 1 }, { id: 'x', v: 1 }])
            t.faults.del = [reject(0)]
            let r = await round()
            assert.deepEqual([r.b, r.bErr, ids(r.insert), ids(r.save), r.del, r.errs], [true, true, ['b'], ['a'], [], [boom]])
        })

        it('[R] should not list rows of steps never run even if the target already matches', async function() {
            let { t, log, round } = mk([{ id: 'a', v: 2 }, { id: 'b', v: 1 }], [{ id: 'a', v: 1 }, { id: 'x', v: 1 }])
            t.faults.insert = [() => {
                //他方於本輪期間改好a並刪除x
                t.kp.set('a', { id: 'a', v: 2 })
                t.kp.delete('x')
                throw boom
            }]
            let r = await round()
            assert.deepEqual([r.b, r.bErr, r.insert, r.save, r.del], [false, true, [], [], []])
            assert.equal(log.errors.length, 1)
        })

    })

    describe('reading the target again fails', function() {

        let boom = new Error('offline')

        for (let [name, fault, msg] of [
            ['rejects', () => {
                throw boom
            }, 'offline'],
            ['returns undefined', () => undefined, msgArray],
            ['returns an object', () => ({}), msgArray],
        ]) {

            it(`[R] should list the rows of every resolved step when the second tar.select ${name}`, async function() {
                let { t, log, round } = mk([{ id: 'a', v: 2 }, { id: 'b', v: 1 }], [{ id: 'a', v: 1 }, { id: 'x', v: 1 }])
                t.faults.select = [null, fault]
                let r = await round()
                assert.deepEqual([r.b, r.bErr, ids(r.insert), ids(r.save), ids(r.del)], [true, true, ['b'], ['a'], ['x']])
                assert.deepEqual(r.errs.map((e) => e.message), [msg])
                assert.deepEqual(log.errors, [{ event: 'syncByOrm-confirm', msg }])
            })

            it(`[R] should not list the rows of a rejected step when the second tar.select ${name}`, async function() {
                let { t, round } = mk([{ id: 'a', v: 2 }, { id: 'b', v: 1 }], [{ id: 'a', v: 1 }, { id: 'x', v: 1 }])
                t.faults.select = [null, fault]
                t.faults.save = [(rows, apply) => {
                    apply(rows)
                    throw new Error('save failed')
                }]
                let r = await round()
                assert.deepEqual([ids(r.insert), r.save, r.del], [['b'], [], []])
                assert.deepEqual(r.errs.map((e) => e.message), ['save failed', msg])
            })

        }

        it('[R] should pass on the original error', async function() {
            let { t, round } = mk([{ id: 'a', v: 2 }], [{ id: 'a', v: 1 }])
            t.faults.select = [null, () => {
                throw boom
            }]
            let r = await round()
            assert.equal(r.errs[0], boom)
        })

    })

    describe('unfinished deletes', function() {

        let once = (...fs) => fs
        let rejectAll = () => {
            throw new Error('failed once')
        }

        //variants, 使x未被刪除之各種失敗, 來源a、b, 目標a、x
        let variants = [
            ['del rejects', 1, { del: once(rejectAll) }],
            ['del does not delete', 1, { del: once(() => undefined) }],
            ['save rejects', 2, { save: once(rejectAll) }],
            ['insert rejects after writing', 1, {
                insert: once((rows, apply) => {
                    apply(rows)
                    throw new Error('failed once')
                }),
            }],
            ['del does not delete and the second tar.select rejects', 1, { del: once(() => undefined), select: [null, rejectAll] }],
        ]

        for (let [name, va, faults] of variants) {
            it(`[R] should finish the delete in the next round when ${name}`, async function() {
                let { t, round } = mk([{ id: 'a', v: va }, { id: 'b', v: 1 }], [{ id: 'a', v: 1 }, { id: 'x', v: 1 }])
                Object.assign(t.faults, { ...faults, del: [...(faults.del || [])], save: [...(faults.save || [])], insert: [...(faults.insert || [])], select: [...(faults.select || [])] })
                let r1 = await round()
                assert.equal(r1.bErr, true)
                assert.deepEqual(t.keys(), ['a', 'b', 'x'])
                let r2 = await round()
                assert.notEqual(r2, null)
                assert.deepEqual([r2.b, r2.bErr, ids(r2.del)], [true, false, ['x']])
                assert.deepEqual(t.rows(), [{ id: 'a', v: va }, { id: 'b', v: 1 }])
                let r3 = await round()
                assert.deepEqual([r3.b, r3.bErr, r3.insert, r3.save, r3.del], [false, false, [], [], []])
            })
        }

        it('[R] should send del exactly once through the syncer', async function() {
            let t = createTar([{ id: 'a', v: 1 }, { id: 'x', v: 1 }])
            t.faults.del = [rejectAll]
            let src = { select: async () => [{ id: 'a', v: 1 }, { id: 'b', v: 1 }] }
            let { seq, dones } = await runRounds('by-orm', { src, tar: t.tar, key: 'id' }, { rounds: 3 })
            assert.deepEqual(dones.map((v) => [v.ok, v.b, v.bErr]), [[false, true, true], [true, true, false], [true, false, false]])
            assert.deepEqual(seq.filter((v) => v.name === 'del').map((v) => ids(v.args[0])), [['x']])
            assert.deepEqual(t.keys(), ['a', 'b'])
        })

        it('[R] should still skip an incomplete source, and finish after the source recovers', async function() {
            let { st, t, log, round } = mk([{ id: 'a', v: 1 }, { id: 'b', v: 1 }], [{ id: 'a', v: 1 }, { id: 'x', v: 1 }])
            t.faults.del = [rejectAll]
            await round()
            st.rows = [{ id: 'a', v: 1 }]
            assert.equal(await round(), null)
            assert.deepEqual(log.infos.at(-1), { event: 'syncByOrm-check', msg: 'numSrc[1] < numTar[3], skip and waiting...' })
            assert.deepEqual(t.keys(), ['a', 'b', 'x'])
            st.rows = [{ id: 'a', v: 1 }, { id: 'b', v: 1 }]
            let r = await round()
            assert.deepEqual([r.bErr, ids(r.del)], [false, ['x']])
        })

        it('[R] should not delete a row the source has again, and forget it', async function() {
            let { st, t, round } = mk([{ id: 'a', v: 1 }, { id: 'b', v: 1 }], [{ id: 'a', v: 1 }, { id: 'x', v: 1 }])
            t.faults.del = [rejectAll]
            await round()
            st.rows = [{ id: 'a', v: 1 }, { id: 'b', v: 1 }, { id: 'x', v: 1 }]
            let r = await round()
            assert.deepEqual([r.b, r.bErr], [false, false])

            //之後來源只讀到一部分而缺x: 不得沿用先前之記錄而放行
            st.rows = [{ id: 'a', v: 1 }, { id: 'b', v: 1 }]
            assert.equal(await round(), null)
            assert.deepEqual(t.keys(), ['a', 'b', 'x'])
        })

        it('[R] should forget a finished delete at once', async function() {
            let { t, round } = mk([{ id: 'a', v: 1 }, { id: 'b', v: 1 }], [{ id: 'a', v: 1 }, { id: 'x', v: 1 }])
            let r = await round()
            assert.deepEqual([r.bErr, ids(r.del), t.keys()], [false, ['x'], ['a', 'b']])

            //他方放回x: 來源2筆少於目標3筆, 須略過; 若仍記得x為待刪除, 會自目標筆數扣除而放行, x被刪
            await t.tar.insert([{ id: 'x', v: 1 }])
            assert.equal(await round(), null)
            assert.deepEqual(t.keys(), ['a', 'b', 'x'])
        })

        it('[R] should count a waiting row the source has again as a normal target row', async function() {
            let { st, t, round } = mk([{ id: 'a', v: 1 }, { id: 'b', v: 1 }], [{ id: 'a', v: 1 }, { id: 'x', v: 1 }])
            t.faults.del = [rejectAll]
            await round()

            //來源2筆(b、x), 目標3筆(a、b、x), x不再屬待刪除: 2 < 3, 略過而不刪除a
            st.rows = [{ id: 'b', v: 1 }, { id: 'x', v: 1 }]
            assert.equal(await round(), null)
            assert.deepEqual(t.keys(), ['a', 'b', 'x'])
        })

        it('[R] should skip in a new syncer, since the record is kept in memory only', async function() {
            let { t, round } = mk([{ id: 'a', v: 1 }, { id: 'b', v: 1 }], [{ id: 'a', v: 1 }, { id: 'x', v: 1 }])
            t.faults.del = [rejectAll]
            await round()
            assert.equal(await round({}), null)
            assert.equal(await round(undefined), null)
            assert.deepEqual(t.keys(), ['a', 'b', 'x'])
        })

        it('[R] should skip when the source has fewer rows and nothing failed before', async function() {
            let { t, log, round } = mk([{ id: 'a', v: 1 }], [{ id: 'a', v: 1 }, { id: 'x', v: 1 }])
            assert.equal(await round(), null)
            assert.deepEqual(log.errors, [])
            assert.deepEqual([t.calls.insert, t.calls.save, t.calls.del, t.keys()], [[], [], [], ['a', 'x']])
        })

        it('[R] should keep the record through a round failed before writing', async function() {
            let { t, round } = mk([{ id: 'a', v: 1 }, { id: 'b', v: 1 }], [{ id: 'a', v: 1 }, { id: 'x', v: 1 }])
            t.faults.del = [rejectAll]
            await round()
            t.faults.select = [rejectAll]
            await assert.rejects(round(), { message: 'failed once' })
            let r = await round()
            assert.deepEqual([r.bErr, ids(r.del)], [false, ['x']])
        })

        it('[R] should leave uncomparable rows to the comparison, not fail while counting', async function() {
            let { st, round } = mk([{ id: 'a', v: 1 }], [{ id: 'a', v: 1 }])
            st.rows = [null, { id: 'a', v: 1 }]
            await assert.rejects(round(), /ltdtNew/)
        })

    })

    describe('how a saved row is recognized', function() {

        it('[R] should accept extra fields in the target, and save the row every round when a field is removed from the source', async function() {
            let { t, round } = mk([{ id: 'a', v: 1 }], [{ id: 'a', v: 1, old: 'x' }])
            for (let i = 0; i < 2; i++) {
                let r = await round()
                assert.deepEqual([r.b, r.bErr, ids(r.save)], [true, false, ['a']])
            }
            assert.deepEqual(t.rows(), [{ id: 'a', v: 1, old: 'x' }])
        })

        it('[R] should not require a source field whose value is undefined', async function() {
            let { t, round } = mk([{ id: 'a', v: 1, w: undefined }], [{ id: 'a', v: 1, w: 'x' }])
            //目標不存undefined(如以JSON存放者), 該欄保留原值, 該列寫入前後相同
            t.faults.save = [(rows, apply) => apply(JSON.parse(JSON.stringify(rows)))]
            let r = await round()
            assert.deepEqual([r.bErr, ids(r.save), t.rows()], [false, ['a'], [{ id: 'a', v: 1, w: 'x' }]])
        })

        it('[R] should accept a value converted by the target once, then report it when the row no longer changes', async function() {
            let { t, round } = mk([{ id: 'a', v: 1.234 }], [{ id: 'a', v: 1 }])
            let conv = (rows, apply) => apply(rows.map((dt) => ({ ...dt, v: Math.round(dt.v * 100) / 100 })))
            t.faults.save = [conv, conv]
            let r1 = await round()
            assert.deepEqual([r1.b, r1.bErr, ids(r1.save)], [true, false, ['a']])
            let r2 = await round()
            assert.deepEqual([r2.b, r2.bErr, r2.save, r2.errs.map((e) => e.message)], [false, true, [], [msgSave]])
        })

        it('[R] should recognize a row the target modified in place', async function() {
            let row = { id: 'a', v: 1 }
            let tar = {
                select: async () => [row],
                insert: async () => {},
                save: async (rows) => {
                    row.v = Math.round(rows[0].v)
                },
                del: async () => {},
            }
            let r = await syncByOrm({ select: async () => [{ id: 'a', v: 2.4 }] }, tar, { key: 'id' })
            assert.deepEqual([r.b, r.bErr, ids(r.save)], [true, false, ['a']])
        })

        //規格: R-ORM-CONFIRM-01第3點: 寫入前之列須於寫入前複製, 其中之位元組值與型別陣列亦不得與目標之物件共用記憶體
        for (let [name, mkV] of [['Uint8Array', (n) => new Uint8Array([n])], ['Float16Array', (n) => new globalThis.Float16Array([n])]]) {
            it(`[R] should recognize a row whose ${name} the target modified in place`, async function() {
                let row = { id: 'a', v: mkV(1), ver: 1 }
                let tar = {
                    select: async () => [row],
                    insert: async () => {},
                    save: async () => { //就地改寫為第三種內容(如目標自行轉換), 只有與寫入前之複本比對才看得出已寫入
                        new Uint8Array(row.v.buffer)[0] = 7
                    },
                    del: async () => {},
                }
                let r = await syncByOrm({ select: async () => [{ id: 'a', v: mkV(2), ver: 1 }] }, tar, { key: 'id' })
                assert.deepEqual([r.b, r.bErr, ids(r.save)], [true, false, ['a']])
            })
        }

        it('[R] should report a saved row missing from the target', async function() {
            let { t, round } = mk([{ id: 'a', v: 2 }], [{ id: 'a', v: 1 }])
            t.faults.save = [() => {
                t.kp.delete('a')
            }]
            let r = await round()
            assert.deepEqual([r.bErr, r.save, r.errs.map((e) => e.message)], [true, [], [msgSave]])
        })

        it('[R] should take the key literally when its name has a dot', async function() {
            let { t, round } = mk([{ 'a.b': 'k1', 'v': 2 }, { 'a.b': 'k2', 'v': 1 }], [{ 'a.b': 'k1', 'v': 1 }, { 'a.b': 'k3', 'v': 1 }], 'a.b')
            let r = await round()
            assert.deepEqual([r.bErr, r.insert, r.save, r.del], [false, [{ 'a.b': 'k2', 'v': 1 }], [{ 'a.b': 'k1', 'v': 2 }], [{ 'a.b': 'k3', 'v': 1 }]])
            assert.deepEqual(t.keys(), ['k1', 'k2'])
        })

    })

    describe('reads of the target', function() {

        it('[R] should read the target once when nothing changed, and twice when something was written', async function() {
            let { st, t, round } = mk([{ id: 'a', v: 1 }], [{ id: 'a', v: 1 }])
            let r = await round()
            assert.deepEqual([r.b, r.bErr, t.calls.select], [false, false, 1])
            st.rows = [{ id: 'a', v: 2 }]
            t.calls.select = 0
            await round()
            assert.equal(t.calls.select, 2)
        })

        it('[R] should log each step in order, with the keys and the number of rows of every write', async function() {
            let { log, round } = mk([{ id: 'a', v: 2 }, { id: 'b', v: 3 }, { id: 'c', v: 4 }], [{ id: 'a', v: 1 }, { id: 'x', v: 1 }])
            await round()
            let pair = (name, add = {}) => [{ event: `syncByOrm-${name}`, ...add, msg: 'start...' }, { event: `syncByOrm-${name}`, msg: 'done' }]
            assert.deepEqual(log.infos, [
                ...pair('selectSrc'),
                ...pair('selectTar'),
                { event: 'syncByOrm-check', numSrc: 3, numTar: 2, msg: 'done' },
                ...pair('sortBy'),
                ...pair('ltdtDiffByKey'),
                ...pair('insert', { keys: ['b', 'c'], num: 2 }),
                ...pair('save', { keys: ['a'], num: 1 }),
                ...pair('del', { keys: ['x'], num: 1 }),
                ...pair('confirm'),
            ])
            assert.deepEqual(log.errors, [])
        })

        it('[R] should report bErr:false for insert, save and del on w-orm-lowdb', async function() {
            let fdRoot = createFolder('sync-orm-confirm')
            try {
                let om = wo({ url: `${fdRoot}/db.json`, db: 'd', cl: 'c' })
                await om.insert([{ id: 'a', v: 1 }, { id: 'x', v: 1 }])
                let r = await syncByOrm({ select: async () => [{ id: 'a', v: 2 }, { id: 'b', v: 3 }] }, om, { key: 'id' })
                assert.deepEqual([r.b, r.bErr, ids(r.insert), ids(r.save), ids(r.del)], [true, false, ['b'], ['a'], ['x']])
                let rows = await om.select()
                assert.deepEqual(rows.map((v) => [v.id, v.v]).sort(), [['a', 2], ['b', 3]])
            }
            finally {
                removeFolder(fdRoot)
            }
            assert.equal(fs.existsSync(fdRoot), false)
        })

    })

})
