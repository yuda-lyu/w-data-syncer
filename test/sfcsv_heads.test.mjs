//sfcsv_heads.test.mjs: WDataSourceFromCsv之輸入檢測與讀取 [P5、DS18、DS19、DS22] (規則帳本R-OPT-READ-01、R-CSV-HEADS-01)
//  P5: opt.heads為必要, 須為非空陣列且各項為非空字串; 不符時於呼叫當下同步拋錯, 訊息為 invalid <名稱>: must be <種類描述>(不含輸入值)
//  DS18: opt.key只讀opt自有屬性, 不讀原型鏈
//  DS19: converter之回傳值(含非原生thenable)一律以await取值
//  DS22: 讀取CSV檔失敗時以固定訊息記錄(不含路徑), 系統錯誤碼設於錯誤之code
//  同步方式: 以watcher之onTrace(closed)與被測物自身之change事件、作業失敗時之console.log('readInsert catch')為同步點, 不以等待毫秒同步
import assert from 'assert'
import fs from 'fs'
import get from 'lodash-es/get.js'
import map from 'lodash-es/map.js'
import { mock } from 'node:test'
import fsCreateFolder from 'wsemi/src/fsCreateFolder.mjs'
import fsDeleteFolder from 'wsemi/src/fsDeleteFolder.mjs'
import WDataSourceFromCsv from '../src/WDataSourceFromCsv.mjs'
import { createRecorder, guard } from './tools/syncerTraceKit.mjs'


describe('sfcsv_heads', function() {

    let fdTmp = './test/_tmp/sfcsv_heads'
    let heads = ['time', 'value']

    //current, 目前案例之探針(測試依序執行, 同時只有一個)
    let current = null

    //被測物於佇列作業失敗時以console.log(`xxx catch`, err)呈現錯誤, 攔截之作為「該次作業已結束且失敗」之同步點與錯誤來源; 其餘console.log照常輸出
    let realLog = console.log

    before(function() {
        fsDeleteFolder(fdTmp)
        fsCreateFolder(fdTmp)
        console.log = (...args) => {
            let tag = args[0]
            if (current && (tag === 'readInsert catch' || tag === 'readSave catch' || tag === 'remove catch')) {
                current.errs.push({ tag, message: String(get(args[1], 'message', args[1])), code: get(args[1], 'code') })
                current.poke()
                return
            }
            realLog(...args)
        }
    })

    after(function() {
        console.log = realLog
        fsDeleteFolder(fdTmp)
    })

    afterEach(function() {
        mock.restoreAll()
    })

    let mkProbe = () => {
        let msgs = []
        let errs = []
        let waiters = []
        let poke = () => {
            waiters = waiters.filter((w) => !w.check())
        }
        let until = (nChange, nErr, label) => {
            let pm = new Promise((resolve, reject) => {
                let w = {
                    check: () => {
                        if (errs.length > nErr) {
                            reject(new Error(`unexpected error(s) [${label}]: ${JSON.stringify(errs.slice(nErr))}, changes: ${JSON.stringify(map(msgs, 'type'))}`))
                            return true
                        }
                        if (msgs.length > nChange) {
                            reject(new Error(`unexpected change event(s) [${label}]: ${JSON.stringify(map(msgs.slice(nChange), (m) => ({ type: m.type, ltdt: m.ltdt })))}`))
                            return true
                        }
                        if (msgs.length >= nChange && errs.length >= nErr) {
                            resolve()
                            return true
                        }
                        return false
                    },
                }
                if (!w.check()) {
                    waiters.push(w)
                }
            })
            return guard(pm, `until changes ${nChange}, errors ${nErr} [${label}]`, () => `changes ${msgs.length} ${JSON.stringify(map(msgs, 'type'))}, errors ${JSON.stringify(errs)}`)
        }
        return { msgs, errs, poke, until }
    }

    //mkSource, 資料夾內先放h0.csv再建立來源(既有檔案於初始掃描時以insert送出)
    let mkSource = (name, csv, opt, afterCreate = null) => {
        let fd = `${fdTmp}/${name}`
        fsCreateFolder(fd)
        fs.writeFileSync(`${fd}/h0.csv`, csv, 'utf8')
        let tr = createRecorder()
        let pb = mkProbe()
        current = pb
        let om = WDataSourceFromCsv(fd, { onTrace: tr.onTrace, ...opt })
        if (afterCreate) {
            afterCreate()
        }
        om.on('change', (msg) => {
            pb.msgs.push({ type: msg.type, ltdt: msg.ltdt, ltdtFmt: msg.ltdtFmt })
            pb.poke()
        })
        let write = (c) => {
            fs.writeFileSync(`${fd}/h0.csv`, c, 'utf8')
        }
        let close = async () => {
            om.clear()
            await tr.next((e) => e.type === 'closed', 'closed')
            current = null
        }
        return { om, pb, tr, fd, write, close }
    }

    let r1 = { time: 't1', value: '1' }
    let r2 = { time: 't2', value: '2' }

    //-------------------------------------------------------------------------

    describe('heads must be a non-empty array of non-empty strings (P5)', function() {

        let H = 'invalid opt.heads: must be a non-empty array of non-empty strings'
        let O = 'invalid opt: must be a readable object'

        //D, 同名之欄後者會蓋掉前者之值, 故建立時即拒絕
        let D = 'invalid opt.heads: must not have duplicate names'

        let sparse = new Array(2)
        sparse[1] = 'time'

        let revoked = (() => {
            let r = Proxy.revocable([], {})
            r.revoke()
            return r.proxy
        })()

        //[名稱, 取得opt之函數, 訊息]; 無opt者以名稱'no opt'特別處理
        let table = [
            ['no opt', null, H],
            ['null opt', () => null, H],
            ['empty opt', () => ({}), H],
            ['heads undefined', () => ({ heads: undefined }), H],
            ['heads null', () => ({ heads: null }), H],
            ['heads an empty array', () => ({ heads: [] }), H],
            ['heads an empty string', () => ({ heads: '' }), H],
            ['heads a string', () => ({ heads: 'time,value' }), H],
            ['heads a number', () => ({ heads: 123 }), H],
            ['heads true', () => ({ heads: true }), H],
            ['heads an object', () => ({ heads: { 0: 'time', length: 1 } }), H],
            ['heads with an empty string', () => ({ heads: ['time', ''] }), H],
            ['heads with a number', () => ({ heads: ['time', 1] }), H],
            ['heads with null', () => ({ heads: [null] }), H],
            ['heads with undefined', () => ({ heads: [undefined] }), H],
            ['heads with a nested array', () => ({ heads: [['time']] }), H],
            ['heads with an object', () => ({ heads: [{}] }), H],
            ['heads with a hole', () => ({ heads: sparse }), H],
            ['heads with the same name twice', () => ({ heads: ['time', 'value', 'time'] }), D],
            ['heads with the name __proto__ twice', () => ({ heads: ['__proto__', '__proto__'] }), D],
            ['heads with the same name twice and an empty string', () => ({ heads: ['time', 'time', ''] }), H],
            ['heads whose getter throws', () => {
                return {
                    get heads() {
                        throw new Error('SECRET-getter')
                    },
                }
            }, H],
            ['heads a revoked proxy', () => ({ heads: revoked }), H],
            ['opt a number', () => 5, O],
            ['opt an array', () => [], O],
            ['opt a string', () => 'abc', O],
            ['opt a Map', () => new Map(), O],
            ['opt that inherits heads', () => Object.create({ heads: ['time', 'value'] }), O],
        ]

        for (let [name, mk, msg] of table) {

            it(`should throw '${msg}' synchronously when ${name}`, async function() {
                let fd = `${fdTmp}/invalid`
                fsCreateFolder(fd)
                let om = null
                let err = null
                try {
                    om = mk === null ? WDataSourceFromCsv(fd) : WDataSourceFromCsv(fd, mk())
                }
                catch (e) {
                    err = e
                }
                if (om) {
                    om.clear()
                }
                assert.strict.deepStrictEqual(err instanceof Error, true)
                assert.strict.deepStrictEqual(err.message, msg)
            })

        }

        it('should not start watching the folder when heads is invalid', async function() {
            let fd = `${fdTmp}/invalid-nowatch`
            fsCreateFolder(fd)
            let tr = createRecorder()
            let om = null
            let err = null
            try {
                om = WDataSourceFromCsv(fd, { heads: [], onTrace: tr.onTrace })
            }
            catch (e) {
                err = e
            }
            if (om) {
                om.clear()
            }
            assert.strict.deepStrictEqual(err instanceof Error, true)
            assert.strict.deepStrictEqual(tr.events.length, 0)
        })

        it('should accept heads of one string and read the rows with it', async function() {
            let s = mkSource('valid-one', 't1\nt2\n', { heads: ['time'], key: 'time' })
            try {
                await s.pb.until(1, 0, 'insert')
                assert.strict.deepStrictEqual(s.pb.msgs[0].ltdt, [{ time: 't1' }, { time: 't2' }])
            }
            finally {
                await s.close()
            }
        })

        it('should read the rows with the heads and select them', async function() {
            let s = mkSource('valid-two', 't1,1\nt2,2\n', { heads, key: 'time' })
            try {
                await s.pb.until(1, 0, 'insert')
                assert.strict.deepStrictEqual([s.pb.msgs[0].type, s.pb.msgs[0].ltdt], ['insert', [r1, r2]])
                assert.strict.deepStrictEqual(await s.om.select(), [r1, r2])
            }
            finally {
                await s.close()
            }
        })

        it('should keep reading with the heads given at creation when the array is changed afterwards', async function() {
            let hs = ['time', 'value']
            let s = mkSource('heads-copy', 't1,1\nt2,2\n', { heads: hs, key: 'time' }, () => {
                hs.push('extra')
                hs[0] = 'zzz'
            })
            try {
                await s.pb.until(1, 0, 'insert')
                assert.strict.deepStrictEqual(s.pb.msgs[0].ltdt, [r1, r2])
            }
            finally {
                await s.close()
            }
        })

    })

    //-------------------------------------------------------------------------

    describe('key reads only the own property of opt (DS18)', function() {

        it('should use the default key time and ignore a key inherited from the prototype chain', async function() {
            //於原型鏈放入同名鍵, 驗證只讀自有屬性
            // eslint-disable-next-line no-extend-native
            Object.prototype.key = 'id'
            let s = null
            try {
                s = mkSource('key-proto', 't1,1\nt2,2\n', { heads, converter: (ltdt) => ltdt })
                await s.pb.until(1, 0, 'insert')
                assert.strict.deepStrictEqual(s.pb.msgs[0].ltdt, [r1, r2])
            }
            finally {
                delete Object.prototype.key
                if (s) {
                    await s.close()
                }
            }
        })

        it('should use the own key of opt', async function() {
            let s = mkSource('key-own', 'a1,x\na2,y\n', { heads: ['id', 'value'], key: 'id' })
            try {
                await s.pb.until(1, 0, 'insert')
                assert.strict.deepStrictEqual(s.pb.msgs[0].ltdt, [{ id: 'a1', value: 'x' }, { id: 'a2', value: 'y' }])
            }
            finally {
                await s.close()
            }
        })

        it('should use the default key time when the key is not a non-empty string', async function() {
            let s = mkSource('key-invalid', 't1,1\nt2,2\n', { heads, key: 5 })
            try {
                await s.pb.until(1, 0, 'insert')
                assert.strict.deepStrictEqual(s.pb.msgs[0].ltdt, [r1, r2])
            }
            finally {
                await s.close()
            }
        })

        //預設key為time時, 同一檔內time重複會被鍵檢查拒絕; 若key實為未給(undefined), 鍵檢查直接略過而照常送出
        for (let [name, optKey] of [['not given', {}], ['not a non-empty string', { key: '' }]]) {

            it(`should refuse a file with a duplicated time by the default key time when the key is ${name}`, async function() {
                let s = mkSource(`key-default-dup-${name.replaceAll(' ', '-')}`, 't1,1\nt1,9\nt2,2\n', { heads, ...optKey })
                try {
                    await s.pb.until(0, 1, 'insert error')
                    assert.strict.deepStrictEqual(s.pb.errs.length, 1)
                    assert.strict.deepStrictEqual(s.pb.errs[0].tag, 'readInsert catch')
                    assert.strict.deepStrictEqual(/^invalid ltdtNew\[1\]: must have a unique primary key \(duplicated with ltdtNew\[0\]\)/.test(s.pb.errs[0].message), true)
                    await assert.rejects(s.om.select(), { message: 'failed to select: some csv files are not loaded' })
                }
                finally {
                    await s.close()
                }
            })

        }

    })

    //-------------------------------------------------------------------------

    describe('converter and onTrace read only the own property of opt', function() {

        it('should ignore a converter and an onTrace inherited from the prototype chain', async function() {
            let calls = []
            // eslint-disable-next-line no-extend-native
            Object.prototype.converter = () => {
                calls.push('converter')
                return []
            }
            //只計監看之事件: 相依套件內部之佇列另有同名選項, 不屬本套件
            // eslint-disable-next-line no-extend-native
            Object.prototype.onTrace = (e) => {
                if (e.type === 'ready' || e.type === 'emit') {
                    calls.push(e.type)
                }
            }
            let om = null
            let rows = null
            try {
                let fd = `${fdTmp}/fun-proto`
                fsCreateFolder(fd)
                fs.writeFileSync(`${fd}/h0.csv`, 't1,1\nt2,2\n', 'utf8')
                om = WDataSourceFromCsv(fd, { heads })
                rows = await om.select()
            }
            finally {
                delete Object.prototype.converter
                delete Object.prototype.onTrace
                if (om) {
                    om.clear()
                }
            }
            assert.strict.deepStrictEqual([rows, calls], [[r1, r2], []])
        })

        it('should return the rows as they are and keep reading when the converter or onTrace is not a function', async function() {
            let fd = `${fdTmp}/fun-invalid`
            fsCreateFolder(fd)
            fs.writeFileSync(`${fd}/h0.csv`, 't1,1\nt2,2\n', 'utf8')
            let om = WDataSourceFromCsv(fd, { heads, converter: 'x', onTrace: 5 })
            try {
                assert.strict.deepStrictEqual(await om.select(), [r1, r2])
            }
            finally {
                om.clear()
            }
        })

    })

    //-------------------------------------------------------------------------

    describe('converter result is awaited (DS19)', function() {

        let mark = (ltdt) => ltdt.map((dt) => ({ ...dt, fmt: `f-${dt.time}` }))

        let kinds = [
            ['a sync function', (ltdt) => mark(ltdt)],
            ['an async function', async (ltdt) => mark(ltdt)],
            ['a function returning a non-native thenable', (ltdt) => ({ then: (res) => res(mark(ltdt)) })],
        ]

        for (let [name, converter] of kinds) {

            it(`should send ltdtFmt converted by ${name}, and select it`, async function() {
                let s = mkSource(`conv-${name.replaceAll(' ', '-')}`, 't1,1\nt2,2\n', { heads, key: 'time', converter })
                try {
                    await s.pb.until(1, 0, 'insert')
                    let fmt = [{ ...r1, fmt: 'f-t1' }, { ...r2, fmt: 'f-t2' }]
                    assert.strict.deepStrictEqual([s.pb.msgs[0].ltdt, s.pb.msgs[0].ltdtFmt], [[r1, r2], fmt])
                    assert.strict.deepStrictEqual(await s.om.select(), fmt)
                }
                finally {
                    await s.close()
                }
            })

        }

        let failKinds = [
            ['an async function that rejects', async () => {
                throw new Error('conv-boom')
            }],
            ['a function that throws', () => {
                throw new Error('conv-boom')
            }],
            ['a function returning a non-native thenable that rejects', () => ({ then: (res, rej) => rej(new Error('conv-boom')) })],
        ]

        for (let [name, converter] of failKinds) {

            it(`should log the error, send nothing and keep the memory empty when the converter is ${name}`, async function() {
                let s = mkSource(`convfail-${name.replaceAll(' ', '-')}`, 't1,1\n', { heads, key: 'time', converter })
                try {
                    await s.pb.until(0, 1, 'insert error')
                    assert.strict.deepStrictEqual(s.pb.errs, [{ tag: 'readInsert catch', message: 'conv-boom', code: undefined }])
                    await assert.rejects(s.om.select(), { message: 'failed to select: some csv files are not loaded' })
                }
                finally {
                    await s.close()
                }
            })

        }

    })

    //-------------------------------------------------------------------------

    describe('a CSV file that cannot be read is logged with a fixed message (DS22)', function() {

        for (let code of ['EACCES', null]) {

            it(`should log 'failed to read csv file' ${code ? `with code ${code}` : 'without a code'} and no part of the path, and load it by itself once it can be read`, async function() {
                let orig = fs.readFileSync
                let hit = { n: 0 }
                mock.method(fs, 'readFileSync', function(...args) {
                    if (String(args[0]).replaceAll('\\', '/').endsWith('/h0.csv')) {
                        hit.n++
                        throw code === null ? new Error(`failed at '${args[0]}'`) : Object.assign(new Error(`${code}: operation failed, '${args[0]}'`), { code, path: args[0] })
                    }
                    return orig.apply(this, args)
                })

                let s = mkSource(`read-${code}`, 't1,1\n', { heads, key: 'time' })
                try {
                    await s.pb.until(0, 1, 'read error')
                    assert.strict.deepStrictEqual(hit.n >= 1, true)
                    assert.strict.deepStrictEqual(s.pb.errs[0].tag, 'readInsert catch')
                    assert.strict.deepStrictEqual(s.pb.errs[0].message, 'failed to read csv file')
                    assert.strict.deepStrictEqual(s.pb.errs[0].code, code === null ? undefined : code)
                    await assert.rejects(s.om.select(), { message: 'failed to select: some csv files are not loaded' })

                    //可讀取後自行重試, 視同首次載入, 以insert送出; 重試期間同一原因不重複記錄
                    mock.restoreAll()
                    await s.pb.until(1, 1, 'insert after recovery')
                    assert.strict.deepStrictEqual([s.pb.msgs[0].type, s.pb.msgs[0].ltdt], ['insert', [r1]])
                    assert.strict.deepStrictEqual(await s.om.select(), [r1])
                }
                finally {
                    mock.restoreAll()
                    await s.close()
                }
            })

        }

    })

})
