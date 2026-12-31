//sync-src-check.test.mjs: by-orm來源資料之「有無資料」判定 [P2] (規則帳本R-SYNC-NONARRAY-01)
//  規則: 來源(src.select()回傳值)為空陣列或非陣列時視為尚無資料, 略過本輪並記錄(維持現行);
//  為至少一筆之陣列時一律進入逐筆檢核(wsemi ltdtDiffByKey), 壞資料([{}]、[null]、['']等)與多筆含壞資料者同一處置: 拋錯中止本輪(目標端不寫入),
//  不得因「元素內容」被誤判為無資料而每輪靜默略過(wsemi isearr另判元素, 非「長度至少1」之判定)
import assert from 'assert'
import { mock } from 'node:test'
import syncByOrm from '../src/syncByOrm.mjs'
import WDataSyncer from '../src/WDataSyncer.mjs'
import { createRecorder } from './tools/syncerTraceKit.mjs'


describe('sync-src-check', function() {

    afterEach(function() {
        mock.restoreAll()
        mock.timers.reset()
    })

    //mkOrm, 回傳來源與目標之替身及各函數之呼叫紀錄; insert反映於其後之select
    let mkOrm = (ltdtSrc, ltdtTar = []) => {
        let calls = { selectTar: 0, insert: 0, save: 0, del: 0 }
        let logs = { info: [], error: [] }
        let src = {
            select: async () => ltdtSrc,
        }
        let tar = {
            select: async () => {
                calls.selectTar++
                return ltdtTar
            },
            insert: async (rows) => {
                calls.insert++
                ltdtTar = [...ltdtTar, ...rows]
            },
            save: async () => {
                calls.save++
            },
            del: async () => {
                calls.del++
            },
        }
        let srLog = {
            info: (e) => {
                logs.info.push(e)
            },
            error: (e) => {
                logs.error.push(e)
            },
        }
        return { src, tar, srLog, calls, logs }
    }

    let msgNoSrc = { event: 'syncByOrm-selectSrc', msg: 'no src, skip and waiting...' }

    //-------------------------------------------------------------------------

    describe('syncByOrm: a source of at least one element goes into the check', function() {

        //[R] 至少一筆之陣列, 不論元素內容, 進入逐筆檢核: 壞資料拋出檢核之訊息(固定詞彙, 不帶值), 目標端不寫入, 且不記為「無來源」
        let bads = [
            ['[{}] (an empty object)', [{}], 'invalid ltdtNew[0]: must have the primary key as an own field'],
            ['[null]', [null], 'invalid ltdtNew[0]: must be an object'],
            ['[\'\'] (an empty string)', [''], 'invalid ltdtNew[0]: must be an object'],
            ['[[]] (an empty array)', [[]], 'invalid ltdtNew[0]: must be an object'],
            ['[0]', [0], 'invalid ltdtNew[0]: must be an object'],
            ['[{ time: \'1\' }, {}] (several elements, one without the key)', [{ time: '1' }, {}], 'invalid ltdtNew[1]: must have the primary key as an own field'],
            ['[{ time: \'\' }] (an empty key)', [{ time: '' }], 'invalid ltdtNew[0]: must have a primary key of a non-empty string or a finite number'],
        ]
        for (let [label, ltdtSrc, msg] of bads) {
            it(`should throw the check message and write nothing when the source is ${label}`, async function() {
                let m = mkOrm(ltdtSrc)
                await assert.rejects(syncByOrm(m.src, m.tar, { srLog: m.srLog }), (err) => {
                    assert.strict.deepStrictEqual(err instanceof Error, true)
                    assert.strict.deepStrictEqual(err.message, msg)
                    return true
                })
                assert.strict.deepStrictEqual(m.calls.insert + m.calls.save + m.calls.del, 0)
                assert.strict.deepStrictEqual(m.logs.info.some((e) => e.msg === msgNoSrc.msg), false)
            })
        }

        it(`should insert the rows when the source is [{ time: '1' }]`, async function() {
            let m = mkOrm([{ time: '1' }])
            let r = await syncByOrm(m.src, m.tar, {})
            assert.strict.deepStrictEqual(r.b, true)
            assert.strict.deepStrictEqual(r.insert, [{ time: '1' }])
            assert.strict.deepStrictEqual(m.calls.insert, 1)
        })

    })

    //-------------------------------------------------------------------------

    //規則(R-SRC-ITEM-01規則2): 各列須為物件之檢查先於依筆數、主鍵所作之計算, 故來源筆數少於目標者亦拒絕而不略過; 訊息之序號為該列於所取得清單內之位置
    describe('syncByOrm: the rows are checked before anything is counted', function() {

        for (let [label, ltdtSrc, ltdtTar, msg] of [
            ['a hole in a source that has fewer rows than the target', new Array(1), [{ time: '1' }, { time: '2' }], 'invalid ltdtNew[0]: must be an object'],
            ['null in a source that has fewer rows than the target', [null], [{ time: '1' }, { time: '2' }], 'invalid ltdtNew[0]: must be an object'],
            ['null in a target that has more rows than the source', [{ time: '1' }], [{ time: '1' }, null], 'invalid ltdtOld[1]: must be an object'],
            ['a hole in a target that has more rows than the source', [{ time: '1' }], Object.assign(new Array(2), { 1: { time: '1' } }), 'invalid ltdtOld[0]: must be an object'],
            ['null before a row of the source', [null, { time: '1' }], [], 'invalid ltdtNew[0]: must be an object'],
            ['null before a row of the target', [{ time: '1' }, { time: '2' }], [null, { time: '1' }], 'invalid ltdtOld[0]: must be an object'],
            ['null in both lists', [null], [{ time: '1' }, null], 'invalid ltdtOld[1]: must be an object'],
        ]) {
            it(`[R] should throw and write nothing: ${label}`, async function() {
                let m = mkOrm(ltdtSrc, ltdtTar)
                await assert.rejects(syncByOrm(m.src, m.tar, { srLog: m.srLog }), (err) => {
                    assert.strict.deepStrictEqual(err.message, msg)
                    return true
                })
                assert.strict.deepStrictEqual(m.calls.insert + m.calls.save + m.calls.del, 0)
                assert.strict.deepStrictEqual(m.logs.info.filter((e) => e.event === 'syncByOrm-check'), [])
            })
        }

    })

    //-------------------------------------------------------------------------

    describe('syncByOrm: a source without data (an empty array or a non-array) is skipped and recorded', function() {

        let empties = [
            ['[] (an empty array)', []],
            ['undefined', undefined],
            ['null', null],
            ['an object', { time: '1' }],
            ['a string', 'abc'],
            ['a number', 5],
        ]
        for (let [label, ltdtSrc] of empties) {
            it(`should skip the round, record the info and not select the target when the source is ${label}`, async function() {
                let m = mkOrm(ltdtSrc)
                let r = await syncByOrm(m.src, m.tar, { srLog: m.srLog })
                assert.strict.deepStrictEqual(r, null)
                assert.strict.deepStrictEqual(m.logs.info.filter((e) => e.msg === msgNoSrc.msg), [msgNoSrc])
                assert.strict.deepStrictEqual(m.logs.error, [])
                assert.strict.deepStrictEqual(m.calls.selectTar, 0)
            })
        }

        it(`should still skip when the source has fewer rows than the target (kept as before)`, async function() {
            let m = mkOrm([{}], [{ time: '1' }, { time: '2' }])
            let r = await syncByOrm(m.src, m.tar, { srLog: m.srLog })
            assert.strict.deepStrictEqual(r, null)
            assert.strict.deepStrictEqual(m.calls.insert + m.calls.save + m.calls.del, 0)
        })

    })

    //-------------------------------------------------------------------------

    describe('WDataSyncer by-orm: a bad source row fails the round instead of being skipped silently', function() {

        //runRound, 以假時鐘跑一輪, 回傳done事件與收到之error事件
        let runRound = async (ltdtSrc) => {
            mock.timers.enable({ apis: ['setInterval'] })
            let m = mkOrm(ltdtSrc)
            let tr = createRecorder()
            let ev = WDataSyncer('by-orm', { src: m.src, tar: m.tar, srLog: m.srLog, onTrace: tr.onTrace })
            let errors = []
            ev.on('error', (err) => {
                errors.push(err)
            })
            let done = null
            try {
                mock.timers.tick(20000)
                done = await tr.next((e) => e.type === 'done', 'done')
            }
            finally {
                ev.clear()
            }
            return { done, errors, m }
        }

        it(`should send an error event, record the error and set ok false when the source is [{}]`, async function() {
            let { done, errors, m } = await runRound([{}])
            assert.strict.deepStrictEqual(done.ok, false)
            assert.strict.deepStrictEqual(errors.length, 1)
            assert.strict.deepStrictEqual(errors[0].message, 'invalid ltdtNew[0]: must have the primary key as an own field')
            assert.strict.deepStrictEqual(m.logs.error, [{ event: 'compareAndSync', msg: 'invalid ltdtNew[0]: must have the primary key as an own field' }])
            assert.strict.deepStrictEqual(m.calls.insert, 0)
        })

        it(`should send an error event when the source is [null]`, async function() {
            let { done, errors } = await runRound([null])
            assert.strict.deepStrictEqual(done.ok, false)
            assert.strict.deepStrictEqual(errors.map((e) => e.message), ['invalid ltdtNew[0]: must be an object'])
        })

        it(`should not report an error when the source is [] (no data, skipped)`, async function() {
            let { done, errors, m } = await runRound([])
            assert.strict.deepStrictEqual(done.ok, true)
            assert.strict.deepStrictEqual(errors, [])
            assert.strict.deepStrictEqual(m.logs.error, [])
        })

    })

})
