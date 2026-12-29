//sfcsv_convert.test.mjs: WDataSourceFromCsv之converter每次載入只呼叫一次, 收到全部列之複本 (規則帳本R-CSV-CONVERT-01); 交給使用端之資料為複本 (R-DATA-COPY-01)
//  規則: 比對只用轉換前之資料; change事件之ltdtFmt與select()為同一次轉換之結果: 新增與修改者取自該次轉換, 刪除者取自上一次轉換, 皆依converter所回傳之順序; 就地修改收到之列者, 結果與不就地修改者相同
//  each it標註之[R]為對應之規則句, 斷言為該句之翻譯, 非現狀指紋
import assert from 'assert/strict'
import fs from 'fs'
import { createCsvKit } from './tools/csvSource.mjs'


describe('sfcsv_convert', function() {

    let { setup, teardown, mk } = createCsvKit('sfcsv_convert')

    let fdRoot = ''

    //時鐘撥快, 使剛寫入之檔皆視為已寫完
    beforeEach(function() {
        ({ fdRoot } = setup(5000))
    })

    afterEach(async function() {
        await teardown()
    })

    //steps, 檔案之各次內容: 首次載入, 新增與修改與刪除, 只有刪除, 清空後再有
    let steps = [
        '1,10\n2,20\n3,30\n',
        '1,10\n2,21\n4,40\n',
        '1,10\n4,40\n',
        '1,11\n4,40\n5,50\n6,60\n',
    ]

    //run, 依序寫入各次內容, 每次以select()為同步點, 回傳各次之事件與select()之結果
    let run = async (converter) => {
        let calls = []
        let opt = {}
        if (converter) {
            opt.converter = async (ltdt) => {
                calls.push(ltdt.map((dt) => `${dt.id}=${dt.v}`))
                return converter(ltdt)
            }
        }
        let s = mk({ 'a.csv': steps[0] }, opt)
        let rs = []
        for (let i = 0; i < steps.length; i++) {
            if (i > 0) {
                s.write('a.csv', steps[i])
            }
            let n = s.rec.events.length
            let rows = await s.om.select()
            rs.push({ rows, msgs: s.rec.events.slice(n).filter((e) => e.type === 'change').map((e) => e.msg) })
        }
        assert.deepEqual(s.errors(), [])
        return { rs, calls }
    }

    //raws, 各次事件之型別與轉換前之列, 與converter無關
    let r = (id, v) => ({ id, v })
    let raws = [
        [['insert', [r('1', '10'), r('2', '20'), r('3', '30')]]],
        [['insert', [r('4', '40')]], ['save', [r('2', '21')]], ['del', [r('3', '30')]]],
        [['del', [r('2', '21')]]],
        [['insert', [r('5', '50'), r('6', '60')]], ['save', [r('1', '11')]]],
    ]

    //kinds: [名稱, 不就地修改之寫法, 就地修改之寫法, 一列之預期結果]
    let kinds = [
        ['adds a prefix', (ltdt) => ltdt.map((dt) => ({ ...dt, v: `p-${dt.v}` })), (ltdt) => {
            ltdt.forEach((dt) => {
                dt.v = `p-${dt.v}`
            })
            return ltdt
        }, ({ id, v }) => [{ id, v: `p-${v}` }]],
        ['scales the value', (ltdt) => ltdt.map((dt) => ({ ...dt, v: Number(dt.v) * 10 })), (ltdt) => {
            for (let dt of ltdt) {
                dt.v = dt.v * 10
            }
            return ltdt
        }, ({ id, v }) => [{ id, v: Number(v) * 10 }]],
        ['turns the key into a number', (ltdt) => ltdt.map((dt) => ({ ...dt, id: Number(dt.id) })), (ltdt) => {
            for (let dt of ltdt) {
                dt.id = Number(dt.id)
            }
            return ltdt
        }, ({ id, v }) => [{ id: Number(id), v }]],
        ['changes the key', (ltdt) => ltdt.map((dt) => ({ id: `k${dt.id}`, v: dt.v })), (ltdt) => {
            for (let dt of ltdt) {
                dt.id = `k${dt.id}`
            }
            return ltdt
        }, ({ id, v }) => [{ id: `k${id}`, v }]],
        ['renames the key field', (ltdt) => ltdt.map((dt) => ({ code: dt.id, v: dt.v })), (ltdt) => {
            for (let dt of ltdt) {
                dt.code = dt.id
                let { v } = dt
                delete dt.id
                delete dt.v
                dt.v = v
            }
            return ltdt
        }, ({ id, v }) => [{ code: id, v }]],
        ['drops some rows', (ltdt) => ltdt.filter((dt) => dt.id !== '4' && dt.id !== '3').map((dt) => ({ ...dt })), (ltdt) => {
            for (let i = ltdt.length - 1; i >= 0; i--) {
                if (ltdt[i].id === '4' || ltdt[i].id === '3') {
                    ltdt.splice(i, 1)
                }
            }
            return ltdt
        }, ({ id, v }) => id === '4' || id === '3' ? [] : [{ id, v }]],
        ['turns the order round', (ltdt) => ltdt.map((dt) => ({ ...dt })).reverse(), (ltdt) => ltdt.reverse(), ({ id, v }) => [{ id, v }], true],
        ['splits each row into two', (ltdt) => ltdt.flatMap((dt) => [{ ...dt, part: 1 }, { ...dt, part: 2 }]), (ltdt) => {
            ltdt.splice(0, ltdt.length, ...ltdt.flatMap((dt) => [Object.assign(dt, { part: 1 }), { ...dt, part: 2 }]))
            return ltdt
        }, ({ id, v }) => [{ id, v, part: 1 }, { id, v, part: 2 }]],
    ]

    //contents, 各次內容之全部列
    let contents = steps.map((c) => c.trim().split('\n').map((line) => r(...line.split(','))))

    for (let [name, pure, inPlace, each, isReversed = false] of kinds) {
        for (let [way, converter] of [['returning new rows', pure], ['changing the given rows in place', inPlace]]) {
            it(`[R] should convert each row once, and give the same converted rows in the events and in select(), when the converter ${name} (${way})`, async function() {
                let { rs, calls } = await run(converter)
                let conv = (ltdt) => isReversed ? ltdt.flatMap(each).reverse() : ltdt.flatMap(each)
                for (let i = 0; i < steps.length; i++) {
                    assert.deepEqual(rs[i].rows, conv(contents[i]), `select ${i}`)
                    assert.deepEqual(rs[i].msgs, raws[i].map(([type, ltdt]) => ({ type, ltdt, ltdtFmt: conv(ltdt) })), `events ${i}`)
                }

                //每次載入只呼叫一次, 收到全部列
                assert.deepEqual(calls, contents.map((rows) => rows.map((dt) => `${dt.id}=${dt.v}`)))
            })
        }
    }

    it('[R] should give the rows as they are without a converter', async function() {
        let { rs } = await run(null)
        for (let i = 0; i < steps.length; i++) {
            assert.deepEqual(rs[i].rows, contents[i])
            assert.deepEqual(rs[i].msgs, raws[i].map(([type, ltdt]) => ({ type, ltdt, ltdtFmt: ltdt })))
        }
    })

    it('[R] should tell the rows by the place when the keys are changed into those of other rows', async function() {
        //主鍵各加1: 新主鍵可能恰為另一列之原主鍵
        let converter = (ltdt) => ltdt.map((dt) => ({ id: String(Number(dt.id) + 1), v: dt.v }))
        let s = mk({ 'a.csv': '1,10\n2,20\n3,30\n' }, { converter })
        await s.om.select()
        s.write('a.csv', '1,10\n2,21\n3,30\n')
        let n = s.rec.events.length
        await s.om.select()
        assert.deepEqual(s.rec.events.slice(n).filter((e) => e.type === 'change').map((e) => e.msg), [{ type: 'save', ltdt: [r('2', '21')], ltdtFmt: [{ id: '3', v: '21' }] }])
    })

    it('[R] should tell the rows by the key when new rows are given in another order', async function() {
        let converter = (ltdt) => ltdt.map((dt) => ({ id: Number(dt.id), v: dt.v })).sort((a, b) => b.id - a.id)
        let s = mk({ 'a.csv': '01,10\n02,20\n03,30\n' }, { converter })
        await s.om.select()
        s.write('a.csv', '01,10\n03,31\n')
        let n = s.rec.events.length
        await s.om.select()
        assert.deepEqual(s.rec.events.slice(n).filter((e) => e.type === 'change').map((e) => [e.msg.type, e.msg.ltdtFmt]), [['save', [{ id: 3, v: '31' }]], ['del', [{ id: 2, v: '20' }]]])
    })

    it('[R] should give a row that belongs to no row of the file when the file is loaded or removed, but not with the rows changed later', async function() {
        let converter = (ltdt) => [{ id: 'sum', v: ltdt.reduce((s, dt) => s + Number(dt.v), 0) }]
        let s = mk({ 'a.csv': '1,10\n2,20\n' }, { converter })
        assert.deepEqual(await s.om.select(), [{ id: 'sum', v: 30 }])
        s.write('a.csv', '1,10\n2,25\n')
        assert.deepEqual(await s.om.select(), [{ id: 'sum', v: 35 }])
        fs.rmSync(`${fdRoot}/a.csv`)
        assert.deepEqual(await s.om.select(), [])
        assert.deepEqual(s.rec.events.filter((e) => e.type === 'change').map((e) => e.msg), [
            { type: 'insert', ltdt: [r('1', '10'), r('2', '20')], ltdtFmt: [{ id: 'sum', v: 30 }] },
            { type: 'save', ltdt: [r('2', '25')], ltdtFmt: [] },
            { type: 'del', ltdt: [r('1', '10'), r('2', '25')], ltdtFmt: [{ id: 'sum', v: 35 }] },
        ])
    })

    it('[R] should not take a key as the row it came from when two rows of the file have the same number as the key', async function() {
        //'01'與'1'之數值相同, 無從得知轉成數字之1來自何者, 筆數亦不同
        let converter = (ltdt) => ltdt.filter((dt) => dt.id !== '9').map((dt) => ({ id: Number(dt.id), v: dt.v }))
        let s = mk({ 'a.csv': '01,10\n1,20\n9,90\n5,50\n' }, { converter })
        await s.om.select()
        s.write('a.csv', '01,11\n1,21\n9,90\n5,55\n')
        let n = s.rec.events.length
        await s.om.select()
        assert.deepEqual(s.rec.events.slice(n).filter((e) => e.type === 'change').map((e) => [e.msg.ltdt, e.msg.ltdtFmt]), [[[r('01', '11'), r('1', '21'), r('5', '55')], [{ id: 5, v: '55' }]]])
    })

    it('[R] should not let the converter change the rows it gave before', async function() {
        let kept = []
        let converter = (ltdt) => {
            kept.forEach((dt) => {
                dt.v = 'changed'
            })
            kept = ltdt.map((dt) => ({ ...dt }))
            return kept
        }
        let s = mk({ 'a.csv': '1,10\n', 'b.csv': '2,20\n' }, { converter })
        assert.deepEqual((await s.om.select()).sort((a, b) => a.id - b.id), [r('1', '10'), r('2', '20')])
    })

    it('[R] should keep the former rows and convert them again with the next content when the converter fails', async function() {
        let isBad = false
        let converter = (ltdt) => {
            for (let dt of ltdt) {
                dt.v = `p-${dt.v}`
            }
            if (isBad) {
                throw new Error('boom')
            }
            return ltdt
        }
        let s = mk({ 'a.csv': '1,10\n2,20\n' }, { converter })
        await s.om.select()
        isBad = true
        s.write('a.csv', '1,11\n2,20\n')
        assert.deepEqual(await s.om.select(), [r('1', 'p-10'), r('2', 'p-20')])
        isBad = false
        let n = s.rec.events.length
        assert.deepEqual(await s.om.select(), [r('1', 'p-11'), r('2', 'p-20')])
        assert.deepEqual(s.rec.events.slice(n).filter((e) => e.type === 'change').map((e) => e.msg), [{ type: 'save', ltdt: [r('1', '11')], ltdtFmt: [r('1', 'p-11')] }])
    })

    describe('the data given to the user', function() {

        for (let [name, opt] of [['without a converter', {}], ['with a converter', { converter: (ltdt) => ltdt.map((dt) => ({ ...dt, sub: { n: 1 } })) }]]) {

            it(`[R] should not let a listener change what the next comparison uses and what select() gives (${name})`, async function() {
                let s = mk({ 'a.csv': '1,10\n2,20\n3,30\n' }, opt)
                let msgs = []
                s.om.on('change', (msg) => {
                    msgs.push([msg.type, msg.ltdt.map((dt) => `${dt.id}=${dt.v}`)])
                    for (let rows of [msg.ltdt, msg.ltdtFmt]) {
                        rows.forEach((dt) => {
                            dt.v = 'changed'
                            if (dt.sub) {
                                dt.sub.n = 'changed'
                            }
                        })
                        rows.splice(0)
                    }
                })
                let more = opt.converter ? { sub: { n: 1 } } : {}
                let rows = [['1', '10'], ['2', '20'], ['3', '30']].map(([id, v]) => ({ id, v, ...more }))
                assert.deepEqual(await s.om.select(), rows)
                s.write('a.csv', '1,10\n2,21\n3,30\n')
                assert.deepEqual(await s.om.select(), [rows[0], { ...rows[1], v: '21' }, rows[2]])
                assert.deepEqual(msgs, [['insert', ['1=10', '2=20', '3=30']], ['save', ['2=21']]])
            })

            it(`[R] should not let the caller of select() change what the next call gives (${name})`, async function() {
                let s = mk({ 'a.csv': '1,10\n2,20\n' }, opt)
                let rows = await s.om.select()
                let before = JSON.stringify(rows)
                rows.forEach((dt) => {
                    dt.v = 'changed'
                    dt.id = 'x'
                    if (dt.sub) {
                        dt.sub.n = 'changed'
                    }
                })
                rows.splice(0)
                assert.equal(JSON.stringify(await s.om.select()), before)
            })

        }

    })

})
