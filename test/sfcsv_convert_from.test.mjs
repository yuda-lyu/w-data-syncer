//sfcsv_convert_from.test.mjs: converter回傳之各列來自哪一原列之判定次序: 同一物件、主鍵、位置 (規則帳本R-CSV-CONVERT-01)
//  規則: 就地修改後回傳之同一物件即為原列, 不論其主鍵與次序是否已改; 其餘以主鍵認; 位置只在沒有任何一列為移動過之原物件時採用; 不是物件或沒有主鍵者不來自任何原列
//  each it標註之[R]為對應之規則句, 斷言為該句之翻譯, 非現狀指紋
import assert from 'assert/strict'
import { createCsvKit } from './tools/csvSource.mjs'


describe('sfcsv_convert_from', function() {

    let { setup, teardown, mk } = createCsvKit('sfcsv_convert_from')

    beforeEach(function() {
        setup(5000)
    })

    afterEach(async function() {
        await teardown()
    })

    //change, 載入before後改為after, 回傳第二次載入之各change事件[型別, 原列, 轉換後之列]
    let change = async (converter, before, after) => {
        let s = mk({ 'a.csv': before }, { converter })
        await s.om.select()
        let n = s.rec.events.length
        s.write('a.csv', after)
        let rows = await s.om.select()
        assert.deepEqual(s.errors(), [])
        return { rows, msgs: s.rec.events.slice(n).filter((e) => e.type === 'change').map((e) => [e.msg.type, e.msg.ltdt, e.msg.ltdtFmt]) }
    }

    it('[R] should take the same object as the row it was, although its key is changed into that of another row and the order is changed', async function() {
        //主鍵1與2互換後依新主鍵排列: 以主鍵或位置認者皆會取到另一列
        let converter = (ltdt) => {
            ltdt.forEach((dt) => {
                dt.id = dt.id === '1' ? '2' : '1'
            })
            return ltdt.sort((a, b) => a.id - b.id)
        }
        let { rows, msgs } = await change(converter, '1,10\n2,20\n', '1,10\n2,21\n')
        assert.deepEqual(rows, [{ id: '1', v: '21' }, { id: '2', v: '10' }])
        assert.deepEqual(msgs, [['save', [{ id: '2', v: '21' }], [{ id: '1', v: '21' }]]])
    })

    it('[R] should not tell the rows by the place when one of them is an object moved to another place', async function() {
        //第1列換成新物件而主鍵為新值, 第2列為原物件但移至最前
        let converter = (ltdt) => [ltdt[1], { id: `new-${ltdt[0].id}`, v: ltdt[0].v }, ltdt[2]]
        let { rows, msgs } = await change(converter, '1,10\n2,20\n3,30\n', '1,10\n2,21\n3,30\n')
        assert.deepEqual(rows, [{ id: '2', v: '21' }, { id: 'new-1', v: '10' }, { id: '3', v: '30' }])
        assert.deepEqual(msgs, [['save', [{ id: '2', v: '21' }], [{ id: '2', v: '21' }]]])
    })

    it('[R] should tell the rows by the place when the same objects are where they were and the others have new keys', async function() {
        let converter = (ltdt) => [ltdt[0], { id: `new-${ltdt[1].id}`, v: ltdt[1].v }, ltdt[2]]
        let { rows, msgs } = await change(converter, '1,10\n2,20\n3,30\n', '1,10\n2,21\n3,30\n')
        assert.deepEqual(rows, [{ id: '1', v: '10' }, { id: 'new-2', v: '21' }, { id: '3', v: '30' }])
        assert.deepEqual(msgs, [['save', [{ id: '2', v: '21' }], [{ id: 'new-2', v: '21' }]]])
    })

    it('[R] should take what is not an object, or has no key, as belonging to no row', async function() {
        let converter = (ltdt) => [null, ...ltdt.map((dt) => ({ ...dt })), 5, { v: 'no key' }]
        let { rows, msgs } = await change(converter, '1,10\n2,20\n', '1,10\n2,21\n')
        assert.deepEqual(rows, [null, { id: '1', v: '10' }, { id: '2', v: '21' }, 5, { v: 'no key' }])
        assert.deepEqual(msgs, [['save', [{ id: '2', v: '21' }], [{ id: '2', v: '21' }]]])
    })

})
