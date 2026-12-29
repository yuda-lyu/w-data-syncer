//sfcsv_data.test.mjs: WDataSourceFromCsv之欄位與檔案對應(R-CSV-HEADS-01)、select()之等待與拒絕(R-CSV-SELECT-01、R-SYNC-COMMIT-01)、再次收到新增之檔(R-CSV-READD-01)與錯誤出口(R-CSV-ERROR-01)之測試
//  規則: 各欄依heads之順序對應, 與欄名內容無關, 缺欄為空字串, 多餘欄保留; 檔首之BOM去除一個; 不同子資料夾之同名檔各自獨立; 大檔可讀;
//  select()等初次掃描完成並確認各檔後才回傳, 有檔案存在而尚無可用資料者拒絕, clear之後一律拒絕; 已載入之檔再次收到新增者只送出差異; 錯誤有error監聽器者發事件, 沒有者輸出至console且遮憑證;
//  converter回傳非陣列者視為該檔轉換失敗; 監看資料夾之名稱為監看者固定略過者, 建立時即拋錯
//  同步方式: 以被測物之change、error事件與監看之onTrace為同步點; [沒有事件]以其後另一檔之異動為屏障, 不以等待毫秒同步
//  each it標註之[R]為對應之規則句, 斷言為該句之翻譯, 非現狀指紋
import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import syncByOrm from '../src/syncByOrm.mjs'
import WDataSyncer from '../src/WDataSyncer.mjs'
import WDataSourceFromCsv from '../src/WDataSourceFromCsv.mjs'
import { createGate, guard } from './tools/syncerTraceKit.mjs'
import { createTar, runRounds } from './tools/syncFixture.mjs'
import { createCsvKit } from './tools/csvSource.mjs'


describe('sfcsv_data', function() {

    let { setup, teardown, mk, createHold, stateOf, sel, moveAndBack } = createCsvKit('sfcsv_data')
    let fdRoot = ''
    let bom = '\uFEFF'
    let msgSelect = 'failed to select: some csv files are not loaded'
    let msgFolder = 'failed to select: the watched path is not an existing folder'
    let msgCleared = 'failed to select: the source is cleared'

    //時鐘一律撥快, 使剛寫入之檔視為早已寫完而立即讀取; 寫入中之檔另於sfcsv_disk測試
    beforeEach(function() {
        fdRoot = setup(3600000).fdRoot
    })

    afterEach(async function() {
        await teardown()
    })

    describe('fields follow the order of heads', function() {

        //cases: [名稱, heads, 內容, 期望之列]
        let own = (kvs) => {
            let o = {}
            for (let [k, v] of kvs) {
                Object.defineProperty(o, k, { value: v, enumerable: true, configurable: true, writable: true })
            }
            return o
        }
        let cases = [
            ['a name with a comma', ['id', 'a,b', 'v'], 'k1,1,2\n', [own([['id', 'k1'], ['a,b', '1'], ['v', '2']])]],
            ['a name with a quote', ['id', 'a"b', 'v'], 'k1,1,2\n', [own([['id', 'k1'], ['a"b', '1'], ['v', '2']])]],
            ['a name with a line break', ['id', 'a\nb', 'v'], 'k1,1,2\n', [own([['id', 'k1'], ['a\nb', '1'], ['v', '2']])]],
            ['names on Object.prototype', ['id', 'constructor', '__proto__'], 'k1,1,2\n', [own([['id', 'k1'], ['constructor', '1'], ['__proto__', '2']])]],
            ['a missing field named as a path', ['id', 'id.length'], 'k1\n', [own([['id', 'k1'], ['id.length', '']])]],
            ['a missing field named constructor', ['id', 'constructor'], 'k1\n', [own([['id', 'k1'], ['constructor', '']])]],
            ['a later row shorter than the first', ['id', 'v'], 'k1,1\nk2\n', [{ id: 'k1', v: '1' }, { id: 'k2', v: '' }]],
            ['a later row longer than the first', ['id', 'v'], 'k1\nk2,2,9\n', [{ id: 'k1', v: '' }, { id: 'k2', v: '2', _2: '9' }]],
            ['a comma at the end of every row', ['id', 'v'], 'k1,1,\nk2,2,\n', [{ id: 'k1', v: '1' }, { id: 'k2', v: '2' }]],
            ['extra fields of spaces only', ['id', 'v'], 'k1,1, ,\nk2,2,\t,\u3000\n', [{ id: 'k1', v: '1' }, { id: 'k2', v: '2' }]],
            ['an extra field having a value in one row only, next to a blank one', ['id', 'v'], 'k1,1,,\nk2,2,, 9\nk3,3\n', [{ id: 'k1', v: '1', _3: '' }, { id: 'k2', v: '2', _3: ' 9' }, { id: 'k3', v: '3' }]],
            ['a head whose fields are all blank', ['id', 'v', 'w'], 'k1,1,\nk2,2, \n', [{ id: 'k1', v: '1', w: '' }, { id: 'k2', v: '2', w: ' ' }]],
            ['a head equal to the name of an extra field', ['_2', 'id'], 'x,k1,9\n', [{ _2: 'x', id: 'k1' }]],
            ['ordinary names with quoted values', ['id', 'v'], 'k1,"1,5"\nk2,"a ""b"" c"\n', [{ id: 'k1', v: '1,5' }, { id: 'k2', v: 'a "b" c' }]],
            ['neutral names used as heads in another order', ['c1', 'c0', 'id'], 'x,y,k1\n', [{ c1: 'x', c0: 'y', id: 'k1' }]],
        ]

        for (let [name, heads, text, rows] of cases) {
            it(`[R] should map ${name}`, async function() {
                let s = mk({ 'a.csv': text }, { heads })
                let e = await s.change('insert')
                assert.deepEqual(e.msg.ltdt, rows)
                let sel = await s.om.select()
                assert.deepEqual(sel, rows)
                sel.forEach((dt, i) => {
                    assert.deepEqual(Object.getOwnPropertyDescriptors(dt), Object.getOwnPropertyDescriptors(rows[i]))
                    assert.deepEqual(Object.keys(dt), Object.keys(rows[i]))
                })
                assert.deepEqual(s.errors(), [])
            })
        }

        it('[R] should read a file of 130000 rows', async function() {
            let num = 130000
            let rows = []
            for (let i = 0; i < num; i++) {
                rows.push(`k${i},${i}`)
            }
            let s = mk({ 'a.csv': rows.join('\n') })
            await s.change('insert')
            let sel = await s.om.select()
            assert.deepEqual([sel.length, sel[0], sel[num - 1]], [num, { id: 'k0', v: '0' }, { id: `k${num - 1}`, v: `${num - 1}` }])
        })

    })

    describe('commas at the end of rows', function() {

        it('[R] should cause no change when added or removed', async function() {
            let s = mk({ 'a.csv': 'k1,1\nk2,2\n' })
            await s.change('insert')
            await s.ready()
            for (let text of ['k1,1,\nk2,2,\n', 'k1,1\nk2,2\n']) {
                s.write('a.csv', text)
                await s.settled('change', 'a.csv')
            }
            let rows = [{ id: 'k1', v: '1' }, { id: 'k2', v: '2' }]
            assert.deepEqual(s.changes().filter(([, ltdt]) => ltdt[0].id === 'k1'), [['insert', rows]])
            assert.deepEqual([s.errors(), (await s.om.select()).slice(0, 2)], [[], rows])
        })

    })

    describe('a BOM at the start of the file', function() {

        it('[R] should not be part of the first key', async function() {
            let s = mk({ 'a.csv': `${bom}k1,1\nk2,2\n` })
            let e = await s.change('insert')
            assert.deepEqual(e.msg.ltdt, [{ id: 'k1', v: '1' }, { id: 'k2', v: '2' }])
        })

        it('[R] should be removed once only, leaving others as data', async function() {
            let s = mk({ 'a.csv': `${bom}${bom}k1,1${bom}\n${bom}k2,2\n` })
            let e = await s.change('insert')
            assert.deepEqual(e.msg.ltdt, [{ id: `${bom}k1`, v: `1${bom}` }, { id: `${bom}k2`, v: '2' }])
        })

        it('[R] should cause no change when added or removed', async function() {
            let s = mk({ 'a.csv': `${bom}k1,1\n` })
            await s.change('insert')
            await s.ready()
            for (let text of ['k1,1\n', `${bom}k1,1\n`]) {
                s.write('a.csv', text)
                await s.settled('change', 'a.csv')
            }
            assert.deepEqual(s.changes().filter(([, ltdt]) => ltdt[0].id === 'k1'), [['insert', [{ id: 'k1', v: '1' }]]])
            assert.deepEqual(s.errors(), [])
        })

    })

    describe('files of the same name in different sub folders', function() {

        it('[R] should be loaded, changed and removed separately', async function() {
            let s = mk({ 's1/a.csv': 'p1,1\n', 's2/a.csv': 'q1,1\n' })
            await s.change('insert')
            await s.change('insert')
            let sorted = async () => (await s.om.select()).map((v) => `${v.id}=${v.v}`).sort()
            assert.deepEqual(await sorted(), ['p1=1', 'q1=1'])

            s.write('s2/a.csv', 'q1,2\n')
            assert.deepEqual((await s.change('save')).msg.ltdt, [{ id: 'q1', v: '2' }])
            assert.deepEqual(await sorted(), ['p1=1', 'q1=2'])

            fs.rmSync(`${fdRoot}/s2/a.csv`)
            assert.deepEqual((await s.change('del')).msg.ltdt, [{ id: 'q1', v: '2' }])
            assert.deepEqual(await sorted(), ['p1=1'])
            assert.deepEqual(s.errors(), [])
        })

    })

    describe('select() while a file is not loaded', function() {

        let good = 'a1,1\na2,2\n'
        let dup = 'a1,1\na1,2\n'
        let rowsB = 'b1,1\nb2,2\nb3,3\nb4,4\n'

        it('[R] should reject, so that by-orm does not delete the rows of that file', async function() {
            let s = mk({ 'a.csv': dup, 'b.csv': rowsB })
            await s.loaded('b1')
            if (s.errors().length === 0) {
                await s.error()
            }
            await assert.rejects(s.om.select(), { message: msgSelect })

            let t = createTar(['a1', 'a2', 'b1', 'b2'].map((id) => ({ id, v: '1' })))
            await assert.rejects(syncByOrm(s.om, t.tar, { key: 'id' }), { message: msgSelect })
            assert.deepEqual([t.keys(), t.calls], [['a1', 'a2', 'b1', 'b2'], { select: 0, insert: [], save: [], del: [] }])
        })

        it('[R] should recover after the file is corrected, already when its insert event is sent', async function() {
            let s = mk({ 'a.csv': dup })
            await s.error()
            await s.ready()
            let seen = []
            s.om.on('change', () => {
                seen.push(s.om.select())
            })
            s.write('a.csv', good)
            await s.change('insert')
            let rows = [{ id: 'a1', v: '1' }, { id: 'a2', v: '2' }]
            assert.deepEqual(await s.om.select(), rows)
            assert.deepEqual(await seen[0], rows)
        })

        it('[R] should recover after the file is deleted', async function() {
            let s = mk({ 'a.csv': dup })
            await s.error()
            await s.ready()
            await assert.rejects(s.om.select(), { message: msgSelect })
            fs.rmSync(`${fdRoot}/a.csv`)
            await s.settled('unlink', 'a.csv')
            assert.deepEqual(await s.om.select(), [{ id: 'bar1', v: '0' }])
            assert.deepEqual(s.changes().map(([type]) => type), ['insert'])
        })

        it('[R] should recover after the file is emptied', async function() {
            let s = mk({ 'a.csv': dup })
            await s.error()
            await s.ready()
            await assert.rejects(s.om.select(), { message: msgSelect })
            s.write('a.csv', '\n')
            await s.settled('change', 'a.csv')
            assert.deepEqual(await sel(s), ['bar1=0'])
        })

        //gone, 於監看回報name之kind異動當下刪除該檔, 使其作業執行時檔案已不存在; 等select()可用後回傳當時監看是否已回報移除
        //  監看之移除通知至少晚100ms, 故此時可用須由該作業本身解除, 不是由移除通知解除
        let gone = async (s, kind, name) => {
            let isEv = (e, k) => e.type === 'watch-emit' && e.kind === k && path.basename(e.fp) === path.basename(name)
            await s.rec.next((e) => {
                if (isEv(e, kind)) {
                    fs.rmSync(`${fdRoot}/${name}`)
                    return true
                }
                return false
            }, `${kind} ${name}`)
            while (await s.om.select().then(() => false, () => true)) {
                await new Promise((resolve) => setImmediate(resolve))
            }
            return s.rec.events.some((e) => isEv(e, 'unlink'))
        }

        it('[R] should recover when the changed file is already gone at the time of reading', async function() {
            let s = mk({ 'a.csv': dup })
            await s.error()
            await s.ready()
            s.write('a.csv', good)
            assert.equal(await gone(s, 'change', 'a.csv'), false)
            assert.deepEqual([s.changes(), await s.om.select()], [[], []])
        })

        it('[R] should recover when the added file is already gone at the time of reading', async function() {
            let s = mk({ 'src/a.csv': dup }, {}, { sub: 'src' })
            await s.error()
            await s.ready()
            await moveAndBack(s)
            assert.equal(await gone(s, 'add', 'src/a.csv'), false)
            assert.deepEqual([s.changes(), await s.om.select()], [[], []])
        })

        it('[R] should reject when the converter failed, and recover when it works', async function() {
            let bFail = true
            let s = mk({ 'a.csv': good }, {
                converter: async (ltdt) => {
                    if (bFail) {
                        throw new Error('convert')
                    }
                    return ltdt.map((dt) => ({ ...dt, w: 1 }))
                },
            })
            await s.error()
            await s.ready()
            await assert.rejects(s.om.select(), { message: msgSelect })
            bFail = false
            s.write('a.csv', 'a1,5\n')
            await s.change('insert')
            assert.deepEqual(await s.om.select(), [{ id: 'a1', v: '5', w: 1 }])
        })

        it('[R] should return the last valid content of a file loaded before and broken later', async function() {
            let s = mk({ 'a.csv': good })
            await s.change('insert')
            await s.ready()
            s.write('a.csv', dup)
            await s.error()
            assert.deepEqual(await s.om.select(), [{ id: 'a1', v: '1' }, { id: 'a2', v: '2' }])
        })

        it('[R] should reject already when the error event is sent', async function() {
            let seen = []
            let s = mk({ 'a.csv': dup })
            s.om.on('error', () => {
                seen.push(s.om.select().then(() => 'resolved', (err) => err.message))
            })
            await s.error()
            assert.deepEqual(await Promise.all(seen), [msgSelect])
        })

    })

    describe('select() before the files are loaded', function() {

        let rowsA = 'a1,1\na2,2\n'

        it('[R] should wait for the first scan and every file found by it, for each call made right after creation', async function() {
            let s = mk({ 'a.csv': rowsA, 'b.csv': 'b1,1\n', 'sub/c.csv': 'c1,1\n' })
            let rs = await Promise.all([sel(s), sel(s)])
            let r = ['a1=1', 'a2=2', 'b1=1', 'c1=1']
            assert.deepEqual(rs, [r, r])
        })

        it('[R] should return no rows for an empty folder', async function() {
            let s = mk({})
            assert.deepEqual(await sel(s), [])
        })

        it('[R] should not settle until the file being loaded is loaded', async function() {
            let hold = createHold()
            hold.arm('b1')
            let s = mk({ 'a.csv': rowsA, 'b.csv': 'b1,1\n' }, { converter: hold.converter })
            let pm = sel(s)
            await s.ready()
            await hold.started('b1')
            assert.equal(await stateOf(pm), 'pending')
            hold.open('b1')
            assert.deepEqual(await pm, ['a1=1', 'a2=2', 'b1=1'])
        })

        it('[R] should reject when a file waited for can not be loaded', async function() {
            let s = mk({ 'a.csv': 'a1,1\na1,2\n', 'b.csv': 'b1,1\n' })
            await assert.rejects(sel(s), { message: msgSelect })
            assert.deepEqual([s.errors().map((e) => e.info), s.changes().map(([type]) => type)], [[{ op: 'readInsert', fn: 'a.csv' }], ['insert']])
        })

        it('[R] should return the other rows when a file waited for is already gone', async function() {
            let hold = createHold()
            hold.arm('a1')
            hold.arm('b1')
            let s = mk({ 'a.csv': 'a1,1\n', 'b.csv': 'b1,1\n' }, { converter: hold.converter })
            await s.ready()

            //兩檔皆已收到新增, 先處理者停在轉換, 另一檔仍在佇列, 此時刪除後者
            let { id } = await hold.startedAny()
            let pm = sel(s)
            fs.rmSync(`${fdRoot}/${id === 'a1' ? 'b' : 'a'}.csv`)
            hold.open(id)
            assert.deepEqual(await pm, [`${id}=1`])
            assert.deepEqual(s.errors(), [])
        })

        it('[R] should wait for a file added while waiting', async function() {
            let hold = createHold()
            hold.arm('a1')
            hold.arm('c1')
            let s = mk({ 'a.csv': rowsA }, { converter: hold.converter })
            await s.ready()
            await hold.started('a1')
            let pm = sel(s)
            s.write('c.csv', 'c1,1\n')
            hold.open('a1')
            await hold.started('c1')
            assert.equal(await stateOf(pm), 'pending')
            hold.open('c1')
            assert.deepEqual(await pm, ['a1=1', 'a2=2', 'c1=1'])
        })

        //rereads: [名稱, 使已載入之src/a.csv被重讀]
        let rereads = [
            ['changed', async (s) => s.write('src/a.csv', 'a1,5\n')],
            ['added again', async (s) => moveAndBack(s, () => fs.writeFileSync(`${fdRoot}/moved/a.csv`, 'a1,5\n'))],
        ]
        for (let [name, act] of rereads) {
            it(`[R] should wait for a loaded file that is read again (${name})`, async function() {
                let hold = createHold()
                let s = mk({ 'src/a.csv': rowsA }, { converter: hold.converter }, { sub: 'src' })
                await s.change('insert')
                await s.ready()
                hold.arm('a1')
                await act(s)
                await hold.started('a1')
                let pm = sel(s)
                assert.equal(await stateOf(pm), 'pending')
                hold.open('a1')
                assert.deepEqual(await pm, ['a1=5'])
            })
        }

        it('[R] should reject after clear() when the first scan is not completed, for the waiting call and later ones', async function() {
            let s = mk({ 'a.csv': rowsA })
            let pm = sel(s)
            assert.equal(await stateOf(pm), 'pending')
            s.om.clear()
            await assert.rejects(pm, { message: msgCleared })
            await assert.rejects(sel(s), { message: msgCleared })
        })

        it('[R] should reject after clear() when a file is still being loaded, and also once that loading has ended', async function() {
            let hold = createHold()
            hold.arm('b1')
            let s = mk({ 'a.csv': rowsA, 'b.csv': 'b1,1\n' }, { converter: hold.converter })
            await s.ready()
            await hold.started('b1')
            let pm = sel(s)
            assert.equal(await stateOf(pm), 'pending')
            s.om.clear()
            await assert.rejects(pm, { message: msgCleared })
            await assert.rejects(sel(s), { message: msgCleared })

            //其後該檔之轉換結束, 不更新資料亦不送事件(R-CSV-CLEAR-01)
            hold.open('b1')
            await new Promise((resolve) => setImmediate(resolve))
            await assert.rejects(sel(s), { message: msgCleared })
            assert.deepEqual([s.changes().filter(([, ltdt]) => ltdt[0].id === 'b1'), s.errors()], [[], []])
        })

        it('[R] should reject after clear() when all files are loaded, already in the insert listener of the last one', async function() {
            let hold = createHold()
            hold.arm('a1')
            let s = mk({ 'a.csv': rowsA }, { converter: hold.converter })
            s.om.on('change', () => {
                s.om.clear()
            })
            await s.ready()
            let pm = sel(s)
            assert.equal(await stateOf(pm), 'pending')
            hold.open('a1')
            await assert.rejects(pm, { message: msgCleared })
            await assert.rejects(sel(s), { message: msgCleared })
        })

        //paths: [名稱, 於建立來源前準備監看之路徑src], 皆不是既有資料夾, 監看不會開始
        let link = (name) => fs.symlinkSync(`${fdRoot}/${name}`, `${fdRoot}/src`, 'junction')
        let paths = [
            ['does not exist', () => {}],
            ['is a file', () => fs.writeFileSync(`${fdRoot}/src`, rowsA)],
            ['is a link to nothing', () => link('none')],
        ]
        for (let [name, prepare] of paths) {
            it(`[R] should reject when the watched path ${name}`, async function() {
                prepare()
                let s = mk({}, {}, { sub: 'src' })
                await assert.rejects(sel(s), { message: msgFolder })
                await assert.rejects(sel(s), { message: msgFolder })
                assert.deepEqual([s.changes(), s.errors()], [[], []])
                s.om.clear()
                await assert.rejects(sel(s), { message: msgCleared })
            })
        }

        it('[R] should watch the folder a link points to, reject while the link is gone, and follow the link to another folder', async function() {
            let s = mk({ 'real/a.csv': rowsA, 'other/c.csv': 'c1,1\n' }, {}, { sub: 'none' })
            link('real')
            let k = mk({}, {}, { sub: 'src' })
            assert.deepEqual(await sel(k), ['a1=1', 'a2=2'])
            s.write('real/b.csv', 'b1,1\n') //經實際位置寫入者, 監看連結者亦收到
            await k.loaded('b1')
            assert.deepEqual(await sel(k), ['a1=1', 'a2=2', 'b1=1'])

            fs.unlinkSync(`${fdRoot}/src`)
            await k.rec.next((e) => e.type === 'watch-tick' && !e.watching && !e.exists, 'tick')
            await assert.rejects(sel(k), { message: msgFolder })
            assert.deepEqual(fs.readdirSync(`${fdRoot}/real`).sort(), ['a.csv', 'b.csv'])

            link('other')
            assert.deepEqual(await sel(k), ['c1=1'])
            assert.deepEqual([k.errors(), s.changes()], [[], []])
        })

        it('[R] should return the rows once the watched folder is created', async function() {
            let s = mk({ 'made/a.csv': rowsA }, {}, { sub: 'src' })
            await assert.rejects(sel(s), { message: msgFolder })
            fs.renameSync(`${fdRoot}/made`, `${fdRoot}/src`)
            await s.rec.next((e) => e.type === 'watch-watch', 'watch')
            assert.deepEqual(await sel(s), ['a1=1', 'a2=2'])
        })

        it('[R] should reject while the watched folder is away after the first scan, keep the data, and return the rows once it is back', async function() {
            let s = mk({ 'src/a.csv': rowsA }, {}, { sub: 'src' })
            await s.change('insert')
            await s.ready()
            fs.renameSync(`${fdRoot}/src`, `${fdRoot}/moved`)
            await s.rec.next((e) => e.type === 'watch-closed', 'closed')
            await assert.rejects(sel(s), { message: msgFolder })
            await s.rec.next((e) => e.type === 'watch-tick' && !e.watching && !e.exists, 'tick')
            await assert.rejects(sel(s), { message: msgFolder })
            fs.renameSync(`${fdRoot}/moved`, `${fdRoot}/src`)
            assert.deepEqual(await sel(s), ['a1=1', 'a2=2'])
            assert.deepEqual([s.changes().map(([type]) => type), s.errors()], [['insert'], []])
        })

        it('[R] should keep by-orm from deleting the rows of a file that is not loaded yet', async function() {
            let hold = createHold()
            hold.arm('b1')
            let s = mk({ 'a.csv': rowsA, 'b.csv': 'b1,1\n' }, { converter: hold.converter })
            let t = createTar([{ id: 'b1', v: '1' }])
            let pm = guard(syncByOrm(s.om, t.tar, { key: 'id' }), 'syncByOrm')
            await s.ready()
            await hold.started('b1')
            assert.equal(await stateOf(pm), 'pending')
            hold.open('b1')
            await pm
            assert.deepEqual([t.keys(), t.calls.insert, t.calls.save, t.calls.del], [['a1', 'a2', 'b1'], [['a1', 'a2']], [], []])
        })

        it('[R] should let WDataSyncer warn, not fail, while the first load takes longer than its interval', async function() {
            let hold = createHold()
            hold.arm('b1')
            let s = mk({ 'a.csv': rowsA, 'b.csv': 'b1,1\n' }, { converter: hold.converter })
            let t = createTar([{ id: 'b1', v: '1' }])
            let gateWarn = createGate()
            let gateDone = createGate()
            let errs = []
            let ev = WDataSyncer('by-orm', {
                src: s.om,
                tar: t.tar,
                key: 'id',
                timeInterval: 5,
                onTrace: (e) => {
                    if (e.type === 'done') {
                        gateDone.hit()
                    }
                },
            })
            try {
                ev.on('warn', gateWarn.hit)
                ev.on('error', (err) => {
                    errs.push(err)
                })
                await hold.started('b1')
                await gateWarn.until(1, 'warn')
                assert.equal(gateDone.count(), 0)
                hold.open('b1')
                await gateDone.until(1, 'done')
            }
            finally {
                ev.clear()
            }
            assert.deepEqual([t.keys(), t.calls.del, errs], [['a1', 'a2', 'b1'], [], []])
        })

        it('[R] should make WDataSyncer send an error event on every round, leaving the target as is, while the watched folder does not exist', async function() {
            let s = mk({}, {}, { sub: 'src' })
            let t = createTar([{ id: 'b1', v: '1' }])
            let r = await runRounds('by-orm', { src: s.om, tar: t.tar, key: 'id' }, { rounds: 2 })
            assert.deepEqual(r.errors.map((err) => err.message), [msgFolder, msgFolder])
            assert.deepEqual([t.keys(), t.calls], [['b1'], { select: 0, insert: [], save: [], del: [] }])
        })

    })

    describe('a loaded file added again', function() {

        let rows = [{ id: 'a1', v: '1' }, { id: 'a2', v: '2' }]

        it('[R] should send nothing when its content is the same', async function() {
            let s = mk({ 'src/a.csv': 'a1,1\na2,2\n' }, {}, { sub: 'src' })
            await s.change('insert')
            await s.ready()
            await moveAndBack(s)
            await s.settled('add', 'src/a.csv')
            assert.deepEqual([s.changes(), s.errors()], [[['insert', rows], ['insert', [{ id: 'bar1', v: '0' }]]], []])
            assert.deepEqual(await sel(s), ['a1=1', 'a2=2', 'bar1=0'])
        })

        it('[R] should send only the differences when its content is changed', async function() {
            let s = mk({ 'src/a.csv': 'a1,1\na2,2\n' }, {}, { sub: 'src' })
            await s.change('insert')
            await s.ready()
            await moveAndBack(s, () => fs.writeFileSync(`${fdRoot}/moved/a.csv`, 'a2,5\na3,3\n'))
            await s.settled('add', 'src/a.csv')
            assert.deepEqual([s.changes(), s.errors()], [[
                ['insert', rows],
                ['insert', [{ id: 'a3', v: '3' }]],
                ['save', [{ id: 'a2', v: '5' }]],
                ['del', [{ id: 'a1', v: '1' }]],
                ['insert', [{ id: 'bar1', v: '0' }]],
            ], []])
            assert.deepEqual(await sel(s), ['a2=5', 'a3=3', 'bar1=0'])
        })

        it('[R] should be reported as a failed change when its content is broken, keeping the last valid content', async function() {
            let s = mk({ 'src/a.csv': 'a1,1\na2,2\n' }, {}, { sub: 'src' })
            await s.change('insert')
            await s.ready()
            await moveAndBack(s, () => fs.writeFileSync(`${fdRoot}/moved/a.csv`, 'a1,1\na1,2\n'))
            await s.error()
            assert.deepEqual([s.errors().map((e) => e.info), s.changes()], [[{ op: 'readSave', fn: 'a.csv' }], [['insert', rows]]])
            assert.deepEqual(await sel(s), ['a1=1', 'a2=2'])
        })

        it('[R] should be compared with the content loaded meanwhile when it was still being loaded', async function() {
            let hold = createHold()
            hold.arm('a1')
            let s = mk({ 'src/a.csv': 'a1,1\na2,2\n' }, { converter: hold.converter }, { sub: 'src' })
            await s.ready()
            await hold.started('a1')
            await moveAndBack(s)
            await s.rec.next((e) => e.type === 'watch-emit' && e.kind === 'add', 'add')
            let pm = sel(s)
            assert.equal(await stateOf(pm), 'pending')
            hold.open('a1')
            assert.deepEqual(await pm, ['a1=1', 'a2=2'])
            s.write('src/zz.csv', 'z1,1\n')
            await s.loaded('z1')
            assert.deepEqual([s.changes(), s.errors()], [[['insert', rows], ['insert', [{ id: 'z1', v: '1' }]]], []])
        })

        it('[R] should be loaded as new when it could not be loaded before', async function() {
            let s = mk({ 'src/a.csv': 'a1,1\na1,2\n' }, {}, { sub: 'src' })
            await s.error()
            await s.ready()
            await moveAndBack(s, () => fs.writeFileSync(`${fdRoot}/moved/a.csv`, 'a1,1\na2,2\n'))
            await s.change('insert')
            assert.deepEqual([s.changes(), s.errors().length], [[['insert', rows]], 1])
            assert.deepEqual(await sel(s), ['a1=1', 'a2=2'])
        })

        //empties: [名稱, 監看回報之種類, 使空檔被重讀而仍無資料]
        let empties = [
            ['added again', 'add', async (s) => moveAndBack(s)],
            ['changed', 'change', async (s) => s.write('src/a.csv', '\n,\n')],
        ]
        for (let [name, kind, act] of empties) {
            it(`[R] should send nothing when it had no rows and still has none (${name})`, async function() {
                let s = mk({ 'src/a.csv': '' }, {}, { sub: 'src' })
                await s.change('insert')
                await s.ready()
                await act(s)
                await s.settled(kind, 'src/a.csv')
                assert.deepEqual([s.changes(), s.errors()], [[['insert', []], ['insert', [{ id: 'bar1', v: '0' }]]], []])
            })
        }

        it('[R] should leave the rows of other files in select() and send nothing when an empty file is changed to another empty content', async function() {
            let s = mk({ 'a.csv': '', 'b.csv': 'b1,1\n' })
            assert.deepEqual(await sel(s), ['b1=1'])
            let n = s.changes().length
            s.write('a.csv', ' ,\t\n\n')
            assert.deepEqual(await sel(s), ['b1=1'])
            assert.deepEqual([s.changes().length, s.errors()], [n, []])

            //已重讀而未再異動者, 其後之呼叫不再讀
            let real = fs.readFileSync
            let reads = []
            fs.readFileSync = (p, ...args) => {
                reads.push(path.basename(String(p)))
                return real(p, ...args)
            }
            try {
                assert.deepEqual(await sel(s), ['b1=1'])
            }
            finally {
                fs.readFileSync = real
            }
            assert.deepEqual(reads.filter((v) => v.endsWith('.csv')), [])
        })

    })

    describe('a converter not returning an array', function() {

        let msg = 'invalid result of converter: must be an array'
        let bads = [
            ['undefined', undefined],
            ['null', null],
            ['an object', { 0: { id: 'a1', v: '1' }, length: 1 }],
            ['a string', 'a1,1'],
            ['a Set', new Set([{ id: 'a1', v: '1' }])],
            ['a promise of undefined', Promise.resolve(undefined)],
        ]
        for (let [name, bad] of bads) {
            it(`[R] should be a file that failed to load (${name})`, async function() {
                let isBad = true
                let s = mk({ 'a.csv': 'a1,1\n', 'b.csv': 'b1,1\n' }, { converter: (ltdt) => isBad && ltdt[0].id === 'a1' ? bad : ltdt })
                await assert.rejects(sel(s), { message: msgSelect })
                assert.deepEqual(s.errors().map((e) => [e.err.message, e.info]), [[msg, { op: 'readInsert', fn: 'a.csv' }]])
                assert.deepEqual(s.changes().map(([type, ltdt]) => [type, ltdt[0].id]), [['insert', 'b1']])
                isBad = false
                assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            })
        }

        it('[R] should keep the last valid content and send nothing when a loaded file is changed', async function() {
            let isBad = false
            let s = mk({ 'a.csv': 'a1,1\na2,1\n' }, { converter: (ltdt) => isBad ? null : ltdt })
            assert.deepEqual(await sel(s), ['a1=1', 'a2=1'])
            isBad = true
            s.write('a.csv', 'a1,2\na3,1\n')
            assert.deepEqual(await sel(s), ['a1=1', 'a2=1'])
            assert.deepEqual(s.errors().map((e) => [e.err.message, e.info]), [[msg, { op: 'readSave', fn: 'a.csv' }]])
            assert.equal(s.changes().length, 1)
            isBad = false
            assert.deepEqual(await sel(s), ['a1=2', 'a3=1'])
            assert.deepEqual(s.changes().slice(1), [['insert', [{ id: 'a3', v: '1' }]], ['save', [{ id: 'a1', v: '2' }]], ['del', [{ id: 'a2', v: '1' }]]])
        })

    })

    describe('a watched path ignored by the watcher', function() {

        //names, 相對於暫存夾之路徑; 前者監看者不會有任何事件, 後者照常監看
        let bads = ['data~', './data~', 'in/data~', 'data~/.', '.data.swp', 'v1.0/b.swp', '.a.b.swx']
        let goods = ['data', '~data', 'data~/', 'data~/sub', 'data.swp', 'v1.0/b', 'data~/../data']

        it('[R] should throw at creation, saying nothing of the path', function() {
            for (let name of bads) {
                fs.mkdirSync(`${fdRoot}/${name}`, { recursive: true })
                assert.throws(() => WDataSourceFromCsv(`${fdRoot}/${name}`, { heads: ['id'] }), { message: 'invalid fd: the folder name is ignored by the watcher' }, name)
            }
        })

        it('[R] should not concern other names, of which the files are loaded', async function() {
            for (let name of goods) {
                fs.mkdirSync(`${fdRoot}/${name}`, { recursive: true })
                fs.writeFileSync(`${fdRoot}/${name}/a.csv`, 'a1,1\n')
                let s = mk({}, {}, { sub: name })
                assert.equal((await s.change('insert')).msg.ltdt[0].id, 'a1', name)
            }
        })

    })

    describe('errors', function() {

        let secret = new Error('connect password=abc')
        let fail = () => {
            throw secret
        }

        //kinds, 四種錯誤: run使該錯誤發生恰一次, 回傳期望之{ op, fn }與錯誤(null代表非使用端所拋者)
        let kinds = [
            ['loading', async (s) => {}, { 'sub/a.csv': 'a1,1\na1,2\n' }, {}, 'readInsert', null],
            ['comparing', async (s) => {
                await s.change('insert')
                await s.ready()
                s.write('sub/a.csv', 'a1,1\na1,2\n')
            }, { 'sub/a.csv': 'a1,1\n' }, {}, 'readSave', null],
            ['converting', async (s) => {}, { 'sub/a.csv': 'a1,1\n' }, { converter: fail }, 'readInsert', secret],
            ['a listener on insert', async (s) => {
                s.om.on('change', fail)
            }, { 'sub/a.csv': 'a1,1\n' }, {}, 'readInsert', secret],
            ['a listener on save', async (s) => {
                await s.change('insert')
                await s.ready()
                s.om.on('change', fail)
                s.write('sub/a.csv', 'a1,2\n')
            }, { 'sub/a.csv': 'a1,1\n' }, {}, 'readSave', secret],
            ['a listener on del', async (s) => {
                await s.change('insert')
                await s.ready()
                s.om.on('change', async () => fail())
                fs.rmSync(`${fdRoot}/sub/a.csv`)
            }, { 'sub/a.csv': 'a1,1\n' }, {}, 'remove', secret],
        ]

        for (let [name, act, files, opt, op, orig] of kinds) {

            it(`[R] should be sent once as an error event and not printed when there is an error listener (${name})`, async function() {
                let s = mk(files, opt)
                await act(s)
                let e = await s.error()
                assert.deepEqual(e.info, { op, fn: path.join('sub', 'a.csv') })
                if (orig) {
                    assert.equal(e.err, orig)
                }
                assert.equal(e.err instanceof Error, true)
                assert.deepEqual([s.errors().length, s.consoles().length], [1, 0])
            })

            it(`[R] should be printed once with secrets masked when there is no error listener (${name})`, async function() {
                let s = mk(files, opt, { onError: false })
                await act(s)
                let e = await s.rec.next((e) => e.type === 'console', 'console')
                assert.equal(e.args[0], `${op} catch`)
                assert.equal(e.args[1] instanceof Error, true)
                if (orig) {
                    assert.equal(e.args[1].message, 'connect password=***')
                }
                assert.equal(s.consoles().length, 1)
            })

        }

        //throwns: [名稱, 產生拋出值], 讀取其屬性即拋錯或無從轉為文字者
        let throwns = [
            ['an object whose code throws when read', () => Object.defineProperty({}, 'code', { get: fail })],
            ['a Symbol', () => Symbol('x')],
            ['a revoked Proxy', () => {
                let { proxy, revoke } = Proxy.revocable({}, {})
                revoke()
                return proxy
            }],
        ]
        for (let [name, make] of throwns) {
            for (let onError of [true, false]) {
                it(`[R] should be recorded and not stop select() or other files (${name}, ${onError ? 'an' : 'no'} error listener)`, async function() {
                    let v = make()
                    let isBad = true
                    let s = mk({ 'a.csv': 'a1,1\n', 'b.csv': 'b1,1\n' }, {
                        converter: (ltdt) => {
                            if (isBad && ltdt[0].id === 'a1') {
                                throw v
                            }
                            return ltdt
                        }
                    }, { onError })
                    await assert.rejects(sel(s), { message: msgSelect })
                    await s.loaded('b1')
                    if (onError) {
                        assert.deepEqual(s.errors().map((e) => [Object.is(e.err, v), e.info]), [[true, { op: 'readInsert', fn: 'a.csv' }]])
                    }
                    else {
                        assert.deepEqual(s.consoles().map((e) => e.args[0]), ['readInsert catch'])
                    }
                    isBad = false
                    assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
                })
            }
        }

        it('[R] should settle select() also when the error can not be printed', async function() {
            let unhandled = new Set()
            let onUnhandled = (err) => {
                unhandled.add(err.message)
            }
            process.on('unhandledRejection', onUnhandled)
            try {
                let s = mk({ 'a.csv': 'a1,1\na1,2\n' }, {}, { onError: false })
                console.log = () => {
                    throw new Error('output closed')
                }
                await assert.rejects(sel(s), { message: msgSelect })

                //其後之呼叫於檔案異動後重讀而再次失敗, 並等該次作業結束
                s.write('a.csv', 'a1,1\na1,3\n')
                await assert.rejects(sel(s), { message: msgSelect })
                s.write('a.csv', 'a1,1\n')
                assert.deepEqual(await sel(s), ['a1=1'])
                assert.deepEqual([...unhandled], ['output closed'])
            }
            finally {
                process.off('unhandledRejection', onUnhandled)
            }
        })

        it('[R] should report an error listener that throws by a fixed label only, and keep loading other files', async function() {
            let realError = console.error
            let outs = []
            console.error = (...args) => {
                outs.push(args)
            }
            try {
                let s = mk({ 'a.csv': 'a1,1\na1,2\n' })
                s.om.on('error', fail)
                await s.error()
                await s.ready()
                s.write('b.csv', 'b1,1\n')
                await s.loaded('b1')
                assert.deepEqual(outs, [['[wsemi w-data-syncer] listener threw', { errType: 'Error' }]])
            }
            finally {
                console.error = realError
            }
        })

        it('[R] should report every save and insert listener error of one file change with its own path', async function() {
            let s = mk({ 'a.csv': 'a1,1\na2,1\n' })
            await s.change('insert')
            await s.ready()
            s.om.on('change', fail)
            s.write('a.csv', 'a1,2\na3,1\n')
            await s.error()
            await s.error()
            await s.error()
            assert.deepEqual(s.errors().map((e) => e.info), [1, 2, 3].map(() => ({ op: 'readSave', fn: 'a.csv' })))
            assert.deepEqual(s.changes().map(([type]) => type), ['insert', 'insert', 'save', 'del'])
        })

    })

})
