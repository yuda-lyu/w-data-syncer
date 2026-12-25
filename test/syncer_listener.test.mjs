//syncer_listener.test.mjs: WDataSyncer之事件派發之監聽者隔離, 規則帳本R-EVEMIT-01之測試
//  資料事件(insert、save、del、add、modify、remove、change、change-all): 監聽器逐一呼叫, 一個監聽器出錯不使其餘監聽器與同輪其後之事件不發
//    不等待者為通知型; 等待者(waitEmitXxx, 帶pm)為回覆型: 某監聽器同步拋錯即中止該事件之其餘監聽器並使pm落定
//  監聽器之錯誤與同步流程之錯誤同一處置: srLog.error、該輪done之ok為false、trace之fail、error事件帶原始Error
//  error事件: 監聽器出錯不使其餘不被呼叫, 不成unhandledRejection, 不遞迴
//  同步方式: 以onTrace事件同步, 不以等待毫秒同步; by-orm之記憶體來源與目標只走微任務, 故正常之輪必於下一次計時觸發前結束, 以「下一次tick為locked」判定懸置
//  each it標註之spec句為對應之規則, 斷言為該句之翻譯
import assert from 'assert'
import WDataSyncer from '../src/WDataSyncer.mjs'
import { createRecorder, createDeferred, guard } from './tools/syncerTraceKit.mjs'


describe('syncer_listener', function() {

    //mkOrm, 記憶體內之來源與目標(by-orm)
    let mkOrm = () => {
        let st = {
            ltdtSrc: [{ id: 'a', value: 1 }, { id: 'b', value: 2 }],
            ltdtTar: [],
            gateSrc: null, //給Promise時src.select會等它落定才回傳
            failSrc: null, //給值時src.select拋出該值
        }
        let src = {
            select: async () => {
                if (st.failSrc) {
                    throw st.failSrc
                }
                if (st.gateSrc) {
                    await st.gateSrc
                }
                return st.ltdtSrc
            },
        }
        let tar = {
            select: async () => st.ltdtTar,
            insert: async (items) => {
                items.forEach((v) => st.ltdtTar.push(v))
            },
            save: async (items) => {
                items.forEach((v) => {
                    let i = st.ltdtTar.findIndex((t) => t.id === v.id)
                    st.ltdtTar[i] = v
                })
            },
            del: async (items) => {
                items.forEach((v) => {
                    let i = st.ltdtTar.findIndex((t) => t.id === v.id)
                    st.ltdtTar.splice(i, 1)
                })
            },
        }
        return { st, src, tar }
    }

    //change2, 第2輪之來源: a修改、b刪除、c新增(同筆數), 使insert、save、del三者皆發
    let change2 = (st) => {
        st.ltdtSrc = [{ id: 'a', value: 1.5 }, { id: 'c', value: 3 }]
    }

    //mkRun, 建立同步器: trace紀錄器、srLog.error紀錄
    let mkRun = (opt = {}) => {
        let o = mkOrm()
        let tr = createRecorder()
        let logs = []
        let srLog = { info: () => {}, error: (m) => logs.push(m) }
        let ev = WDataSyncer('by-orm', { src: o.src, tar: o.tar, key: 'id', timeInterval: 5, onTrace: tr.onTrace, srLog, ...opt })
        return { ...o, ev, tr, logs }
    }

    //roundEnd, 等第n輪結束; 若其結束前計時器已再次觸發且鎖未解除(tick之locked為true), 代表該輪懸置
    let roundEnd = async (tr, n) => {
        let e = await tr.next((e) => (e.type === 'done' && e.round === n) || (e.type === 'tick' && e.locked), `round ${n} end`)
        assert.ok(e.type === 'done', `round ${n} did not finish before the next tick (lock held)`)
        return e
    }

    //catchUnhandled, 收集unhandledRejection(mocha不因之判失敗, 須自行收集); flush後讀got
    let catchUnhandled = () => {
        let got = []
        let fn = (err) => {
            got.push(err)
        }
        process.on('unhandledRejection', fn)
        let flush = async () => {
            await new Promise((resolve) => setImmediate(resolve))
            await new Promise((resolve) => setImmediate(resolve))
        }
        let stop = () => {
            process.off('unhandledRejection', fn)
        }
        return { got, flush, stop }
    }

    //-------------------------------------------------------------------------
    //通知型資料事件(不等待), 站點: WDataSyncer.emitWait之非等待分支

    it(`should call the second listener and send every later event (insert, change, save, del, change-all) when the first listener of each throws`, async function() {
        let u = catchUnhandled()
        let r = mkRun()
        try {
            let thrown = []
            let got = []
            let errs = []
            let names = ['insert', 'save', 'del', 'change', 'change-all']
            names.forEach((name) => {
                r.ev.on(name, () => {
                    let err = new Error(`boom-${name}`)
                    thrown.push(err)
                    throw err
                })
                r.ev.on(name, (data) => {
                    got.push({ name, kind: name === 'change' ? data.type : null })
                })
            })
            r.ev.on('error', (err) => errs.push(err))

            let e1 = await roundEnd(r.tr, 1)
            change2(r.st)
            let e2 = await roundEnd(r.tr, 2)
            let e3 = await roundEnd(r.tr, 3)
            r.ev.clear()
            await u.flush()

            //spec: 第二個監聽器照收, 同輪其後之事件照發, 順序不變
            assert.strict.deepStrictEqual(got, [
                { name: 'insert', kind: null },
                { name: 'change', kind: 'insert' },
                { name: 'change-all', kind: null },
                { name: 'insert', kind: null },
                { name: 'change', kind: 'insert' },
                { name: 'save', kind: null },
                { name: 'change', kind: 'save' },
                { name: 'del', kind: null },
                { name: 'change', kind: 'del' },
                { name: 'change-all', kind: null },
            ])
            //spec: 目標端已寫入(事件派發在寫入之後), 監聽器出錯不影響
            assert.strict.deepStrictEqual(r.st.ltdtTar, [{ id: 'a', value: 1.5 }, { id: 'c', value: 3 }])
            //spec: 每個拋出值各通報一次, error事件帶原始Error物件
            assert.strict.equal(thrown.length, 10)
            assert.strict.equal(errs.length, thrown.length)
            errs.forEach((err, k) => assert.strict.equal(err, thrown[k]))
            //spec: 通報為srLog.error(event為compareAndSync)與trace之fail(該輪序號與訊息)
            assert.strict.deepStrictEqual(r.logs, thrown.map((err) => ({ event: 'compareAndSync', msg: err.message })))
            assert.strict.deepStrictEqual(
                r.tr.events.filter((e) => e.type === 'fail').map((e) => e.round),
                [1, 1, 1, 2, 2, 2, 2, 2, 2, 2],
            )
            assert.strict.deepStrictEqual(r.tr.events.filter((e) => e.type === 'fail')[0].msg, 'boom-insert')
            //spec: 該輪done之ok為false; 其後無異動之輪不受影響(ok為true), 鎖已解除
            assert.strict.deepStrictEqual(e1, { type: 'done', round: 1, ok: false, b: true, bErr: false })
            assert.strict.deepStrictEqual(e2, { type: 'done', round: 2, ok: false, b: true, bErr: false })
            assert.strict.deepStrictEqual(e3, { type: 'done', round: 3, ok: true, b: false, bErr: false })
            assert.strict.deepStrictEqual(u.got, [])
        }
        finally {
            r.ev.clear()
            u.stop()
        }
    })

    it(`should record the string code of a listener error in the srLog entry`, async function() {
        let r = mkRun()
        try {
            r.ev.on('insert', () => {
                let err = new Error('boom-code')
                err.code = 'EXCODE'
                throw err
            })
            let e1 = await roundEnd(r.tr, 1)
            r.ev.clear()

            assert.strict.deepStrictEqual(r.logs, [{ event: 'compareAndSync', msg: 'boom-code', code: 'EXCODE' }])
            assert.strict.deepStrictEqual(e1.ok, false)
        }
        finally {
            r.ev.clear()
        }
    })

    it(`should report a rejecting async listener the same way, without unhandled rejection`, async function() {
        let u = catchUnhandled()
        let r = mkRun()
        try {
            let err1 = new Error('boom-async')
            let got = []
            let errs = []
            r.ev.on('insert', async () => {
                throw err1
            })
            r.ev.on('insert', () => got.push('insert'))
            r.ev.on('change-all', () => got.push('change-all'))
            r.ev.on('error', (err) => errs.push(err))

            let e1 = await roundEnd(r.tr, 1)
            r.ev.clear()
            await u.flush()

            assert.strict.deepStrictEqual(got, ['insert', 'change-all'])
            assert.strict.deepStrictEqual(errs.length, 1)
            assert.strict.equal(errs[0], err1)
            assert.strict.deepStrictEqual(r.logs, [{ event: 'compareAndSync', msg: 'boom-async' }])
            assert.strict.deepStrictEqual(e1, { type: 'done', round: 1, ok: false, b: true, bErr: false })
            assert.strict.deepStrictEqual(u.got, [])
        }
        finally {
            r.ev.clear()
            u.stop()
        }
    })

    it(`should attribute a rejection arriving after its round has ended to that round, leaving the running round unaffected`, async function() {
        let r = mkRun()
        try {
            let rejectLater = null
            let errs = []
            let err1 = new Error('boom-late')
            r.ev.on('insert', () => new Promise((resolve, reject) => {
                rejectLater = () => reject(err1)
            }))
            r.ev.on('error', (err) => errs.push(err))

            //第1輪結束時監聽器尚未reject
            let e1 = await roundEnd(r.tr, 1)
            assert.strict.deepStrictEqual(e1, { type: 'done', round: 1, ok: true, b: true, bErr: false })

            //第2輪卡在src.select時, 第1輪之監聽器才reject
            let gate = createDeferred()
            r.st.gateSrc = gate.pm
            await r.tr.next((e) => e.type === 'begin' && e.round === 2, 'round 2 begin')
            rejectLater()
            await new Promise((resolve) => setImmediate(resolve))
            let eFail = r.tr.events.find((e) => e.type === 'fail')
            gate.open()
            let e2 = await r.tr.next((e) => e.type === 'done' && e.round === 2, 'round 2 done')
            r.ev.clear()

            //spec: 錯誤算在該事件所屬之第1輪, 進行中之第2輪仍為成功
            assert.strict.deepStrictEqual(eFail, { type: 'fail', round: 1, msg: 'boom-late' })
            assert.strict.deepStrictEqual(e2, { type: 'done', round: 2, ok: true, b: false, bErr: false })
            assert.strict.deepStrictEqual(errs.length, 1)
            assert.strict.equal(errs[0], err1)
            assert.strict.deepStrictEqual(r.logs, [{ event: 'compareAndSync', msg: 'boom-late' }])
        }
        finally {
            r.ev.clear()
        }
    })

    //-------------------------------------------------------------------------
    //回覆型(等待, 帶pm), 站點: WDataSyncer.emitWait之等待分支

    let optWaitAll = { waitEmitInsert: true, waitEmitSave: true, waitDel: true, waitEmitChange: true, waitEmitChangeAll: true }

    it(`should keep waiting for each reply before sending the next event when the listeners are normal`, async function() {
        let r = mkRun({ waitEmitInsert: true })
        try {
            let got = []
            let reply = null
            let nArgs = null
            let self = null
            r.ev.on('insert', function(data, pm) {
                nArgs = arguments.length
                self = this
                reply = pm
                got.push('insert')
            })
            r.ev.on('change', () => got.push('change'))
            r.ev.on('change-all', () => got.push('change-all'))

            //spec: 未回覆前該輪不往下, 鎖持有中
            await r.tr.next((e) => e.type === 'tick' && e.locked, 'locked tick 1')
            await r.tr.next((e) => e.type === 'tick' && e.locked, 'locked tick 2')
            assert.strict.deepStrictEqual(got, ['insert'])

            reply.resolve()
            let e1 = await r.tr.next((e) => e.type === 'done' && e.round === 1, 'round 1 done')
            r.ev.clear()

            assert.strict.deepStrictEqual(got, ['insert', 'change', 'change-all'])
            assert.strict.deepStrictEqual(nArgs, 2)
            assert.strict.equal(self, r.ev)
            assert.strict.deepStrictEqual(e1, { type: 'done', round: 1, ok: true, b: true, bErr: false })
            assert.strict.deepStrictEqual(r.logs, [])
        }
        finally {
            r.ev.clear()
        }
    })

    it(`should end the wait and send every later event when a waiting listener throws, without calling the remaining listeners of that event`, async function() {
        let u = catchUnhandled()
        let r = mkRun(optWaitAll)
        try {
            let thrown = []
            let got = []
            let rest = []
            let errs = []
            let reasons = []
            let names = ['insert', 'save', 'del', 'change', 'change-all']
            names.forEach((name) => {
                r.ev.on(name, (data, pm) => {
                    let err = new Error(`boom-${name}`)
                    thrown.push(err)
                    got.push(name)
                    pm.catch((reason) => reasons.push(reason))
                    throw err
                })
                //回覆型: 同一事件之其餘監聽器不得再被呼叫(避免對同一pm再回覆)
                r.ev.on(name, (data, pm) => {
                    rest.push(name)
                    pm.resolve()
                })
            })
            r.ev.on('error', (err) => errs.push(err))

            let e1 = await roundEnd(r.tr, 1)
            change2(r.st)
            let e2 = await roundEnd(r.tr, 2)
            let e3 = await roundEnd(r.tr, 3)
            r.ev.clear()
            await u.flush()

            //spec: funSettle使pm落定, 同輪其後之事件照發; 該事件之第二個監聽器不被呼叫
            assert.strict.deepStrictEqual(got, ['insert', 'change', 'change-all', 'insert', 'change', 'save', 'change', 'del', 'change', 'change-all'])
            assert.strict.deepStrictEqual(rest, [])
            //spec: 該次之pm以拋出值reject
            assert.strict.equal(reasons.length, thrown.length)
            reasons.forEach((reason, k) => assert.strict.equal(reason, thrown[k]))
            //spec: 每個拋出值通報一次, error帶原始Error, 該輪ok為false, 鎖解除
            assert.strict.equal(errs.length, thrown.length)
            errs.forEach((err, k) => assert.strict.equal(err, thrown[k]))
            assert.strict.deepStrictEqual(r.logs, thrown.map((err) => ({ event: 'compareAndSync', msg: err.message })))
            assert.strict.deepStrictEqual(e1, { type: 'done', round: 1, ok: false, b: true, bErr: false })
            assert.strict.deepStrictEqual(e2, { type: 'done', round: 2, ok: false, b: true, bErr: false })
            assert.strict.deepStrictEqual(e3, { type: 'done', round: 3, ok: true, b: false, bErr: false })
            assert.strict.deepStrictEqual(u.got, [])
        }
        finally {
            r.ev.clear()
            u.stop()
        }
    })

    it(`should end the wait when a waiting listener rejects asynchronously without replying`, async function() {
        let u = catchUnhandled()
        let r = mkRun({ waitEmitInsert: true })
        try {
            let err1 = new Error('boom-async-wait')
            let got = []
            let errs = []
            r.ev.on('insert', async () => {
                throw err1
            })
            r.ev.on('change-all', () => got.push('change-all'))
            r.ev.on('error', (err) => errs.push(err))

            let e1 = await roundEnd(r.tr, 1)
            r.ev.clear()
            await u.flush()

            assert.strict.deepStrictEqual(got, ['change-all'])
            assert.strict.deepStrictEqual(errs.length, 1)
            assert.strict.equal(errs[0], err1)
            assert.strict.deepStrictEqual(e1, { type: 'done', round: 1, ok: false, b: true, bErr: false })
            assert.strict.deepStrictEqual(u.got, [])
        }
        finally {
            r.ev.clear()
            u.stop()
        }
    })

    it(`should still wait for a reply already given as a pending promise when another waiting listener throws, then send the later events`, async function() {
        let u = catchUnhandled()
        let r = mkRun({ waitEmitInsert: true })
        try {
            let got = []
            let errs = []
            let err1 = new Error('boom-after-reply')
            let reply = createDeferred()
            r.ev.on('insert', (data, pm) => {
                pm.resolve(reply.pm)
            })
            r.ev.on('insert', () => {
                throw err1
            })
            r.ev.on('change-all', () => got.push('change-all'))
            r.ev.on('error', (err) => errs.push(err))

            //spec: 已回覆者以該回覆為準, 其落定前該輪不往下, 鎖持有中; 拋錯已通報
            let eFirst = await r.tr.next((e) => (e.type === 'done' && e.round === 1) || (e.type === 'tick' && e.locked), 'locked tick 1')
            assert.strict.deepStrictEqual(eFirst.type, 'tick')
            await r.tr.next((e) => e.type === 'tick' && e.locked, 'locked tick 2')
            assert.strict.deepStrictEqual(got, [])
            assert.strict.deepStrictEqual(errs.length, 1)
            assert.strict.equal(errs[0], err1)

            reply.open()
            let e1 = await r.tr.next((e) => e.type === 'done' && e.round === 1, 'round 1 done')
            r.ev.clear()
            await u.flush()

            assert.strict.deepStrictEqual(got, ['change-all'])
            assert.strict.deepStrictEqual(e1, { type: 'done', round: 1, ok: false, b: true, bErr: false })
            assert.strict.deepStrictEqual(u.got, [])
        }
        finally {
            r.ev.clear()
            u.stop()
        }
    })

    it(`should report a listener that returns the pm as failed too when another waiting listener throws`, async function() {
        let u = catchUnhandled()
        let r = mkRun({ waitEmitInsert: true })
        try {
            let got = []
            let errs = []
            let err1 = new Error('boom-shared-pm')
            r.ev.on('insert', (data, pm) => pm)
            r.ev.on('insert', () => {
                throw err1
            })
            r.ev.on('change-all', () => got.push('change-all'))
            r.ev.on('error', (err) => errs.push(err))

            let e1 = await roundEnd(r.tr, 1)
            r.ev.clear()
            await u.flush()

            //spec: 回傳pm之監聽器於pm被reject時亦視同出錯, 故同一拋出值通報兩次(拋錯者一次, 回傳pm者一次)
            assert.strict.deepStrictEqual(errs.length, 2)
            assert.strict.equal(errs[0], err1)
            assert.strict.equal(errs[1], err1)
            assert.strict.deepStrictEqual(got, ['change-all'])
            assert.strict.deepStrictEqual(e1, { type: 'done', round: 1, ok: false, b: true, bErr: false })
            assert.strict.deepStrictEqual(u.got, [])
        }
        finally {
            r.ev.clear()
            u.stop()
        }
    })

    it(`should not wait for a reply when the event has no listener, so the round ends and the lock is released`, async function() {
        let r = mkRun(optWaitAll)
        try {
            let e1 = await roundEnd(r.tr, 1)
            change2(r.st)
            let e2 = await roundEnd(r.tr, 2)
            let e3 = await roundEnd(r.tr, 3)
            r.ev.clear()

            //spec: 無監聽器者不建pm不等待, 各輪照常結束且成功
            assert.strict.deepStrictEqual(e1, { type: 'done', round: 1, ok: true, b: true, bErr: false })
            assert.strict.deepStrictEqual(e2, { type: 'done', round: 2, ok: true, b: true, bErr: false })
            assert.strict.deepStrictEqual(e3, { type: 'done', round: 3, ok: true, b: false, bErr: false })
            //spec: trace之emit照舊通知
            assert.strict.deepStrictEqual(r.tr.events.filter((e) => e.type === 'emit' && e.round === 1).map((e) => e.name), ['insert', 'change', 'change-all'])
            assert.strict.deepStrictEqual(r.logs, [])
            assert.strict.deepStrictEqual(r.st.ltdtTar, [{ id: 'a', value: 1.5 }, { id: 'c', value: 3 }])
        }
        finally {
            r.ev.clear()
        }
    })

    it(`should not hang on the next round after a once listener has been removed`, async function() {
        let r = mkRun({ waitEmitInsert: true })
        try {
            let n = 0
            r.ev.once('insert', (data, pm) => {
                n++
                pm.resolve()
            })

            let e1 = await roundEnd(r.tr, 1)
            change2(r.st)
            let e2 = await roundEnd(r.tr, 2)
            r.ev.clear()

            assert.strict.deepStrictEqual(n, 1)
            assert.strict.deepStrictEqual(e1.ok, true)
            assert.strict.deepStrictEqual(e2, { type: 'done', round: 2, ok: true, b: true, bErr: false })
        }
        finally {
            r.ev.clear()
        }
    })

    //-------------------------------------------------------------------------
    //無onTrace, clear之後

    //同步點為error事件(錯誤發生時之必經), 再讓出事件迴圈使該輪(只走微任務)走完

    it(`should report a listener error to srLog and the error event when onTrace is not given`, async function() {
        let { src, tar } = mkOrm()
        let logs = []
        let errs = []
        let got = []
        let err1 = new Error('boom-notrace')
        let seen = createDeferred()
        let ev = WDataSyncer('by-orm', { src, tar, key: 'id', timeInterval: 5, srLog: { info: () => {}, error: (m) => logs.push(m) } })
        try {
            ev.on('insert', () => {
                throw err1
            })
            ev.on('error', (err) => {
                errs.push(err)
                seen.open()
            })
            ev.on('change-all', () => got.push('change-all'))
            await guard(seen.pm, 'error event')
            await new Promise((resolve) => setImmediate(resolve))
            ev.clear()

            assert.strict.deepStrictEqual(got, ['change-all'])
            assert.strict.deepStrictEqual(errs.length, 1)
            assert.strict.equal(errs[0], err1)
            assert.strict.deepStrictEqual(logs, [{ event: 'compareAndSync', msg: 'boom-notrace' }])
        }
        finally {
            ev.clear()
        }
    })

    it(`should still send the error event for a listener error after clear, but notify no more trace`, async function() {
        let r = mkRun()
        try {
            let errs = []
            let got = []
            let err1 = new Error('boom-cleared')
            let seen = createDeferred()
            r.ev.on('insert', () => {
                r.ev.clear()
                throw err1
            })
            r.ev.on('error', (err) => {
                errs.push(err)
                seen.open()
            })
            r.ev.on('change-all', () => got.push('change-all'))
            await guard(seen.pm, 'error event')
            await new Promise((resolve) => setImmediate(resolve))

            assert.strict.deepStrictEqual(got, ['change-all'])
            assert.strict.deepStrictEqual(errs.length, 1)
            assert.strict.equal(errs[0], err1)
            assert.strict.deepStrictEqual(r.logs, [{ event: 'compareAndSync', msg: 'boom-cleared' }])
            assert.strict.deepStrictEqual(r.tr.events.map((e) => e.type), ['tick', 'begin', 'emit', 'clear'])
        }
        finally {
            r.ev.clear()
        }
    })

    //-------------------------------------------------------------------------
    //通報管道自身拋錯

    it(`should keep the round going when srLog.error itself throws while reporting a listener error, and still report it by the error event and the trace`, async function() {
        let u = catchUnhandled()
        let realError = console.error
        let outs = []
        console.error = (...args) => {
            outs.push(args)
        }
        let r = null
        try {
            let srLog = {
                info: () => {},
                error: () => {
                    throw new Error('logger broken')
                },
            }
            r = mkRun({ waitEmitInsert: true, srLog })
            let got = []
            let errs = []
            r.ev.on('error', (err) => errs.push(err.message))
            r.ev.on('insert', () => {
                throw new Error('boom-insert')
            })
            r.ev.on('change', () => {
                throw new Error('boom-change')
            })
            r.ev.on('change', () => got.push('change'))
            r.ev.on('change-all', () => got.push('change-all'))

            let e1 = await roundEnd(r.tr, 1)
            r.ev.clear()
            await u.flush()

            //spec: 等待型之pm仍落定、其餘監聽器與其後事件照發、鎖解除
            assert.strict.deepStrictEqual(got, ['change', 'change-all'])
            assert.strict.deepStrictEqual(e1, { type: 'done', round: 1, ok: false, b: true, bErr: false })
            assert.strict.deepStrictEqual(u.got, [])
            //spec: 日誌函數拋錯不影響其他通報: 每個錯誤之error事件與trace之fail照發, 亦不落到診斷出口
            assert.strict.deepStrictEqual(errs, ['boom-insert', 'boom-change'])
            assert.strict.deepStrictEqual(r.tr.events.filter((e) => e.type === 'fail'), [
                { type: 'fail', round: 1, msg: 'boom-insert' },
                { type: 'fail', round: 1, msg: 'boom-change' },
            ])
            assert.strict.deepStrictEqual(outs, [])
        }
        finally {
            console.error = realError
            if (r) {
                r.ev.clear()
            }
            u.stop()
        }
    })

    //-------------------------------------------------------------------------
    //error事件, 站點: reportError之error派發

    it(`should not raise an unhandled rejection when an error listener throws or rejects, and keep calling the other error listeners`, async function() {
        let u = catchUnhandled()
        let realError = console.error
        let outs = []
        console.error = (...args) => {
            outs.push(args)
        }
        let r = null
        try {
            r = mkRun()
            let errBoom = new Error('boom-src')
            r.st.failSrc = errBoom
            let got = []
            let nThrow = 0
            r.ev.on('error', () => {
                nThrow++
                throw new Error('error listener throws')
            })
            r.ev.on('error', async () => {
                throw new Error('error listener rejects')
            })
            r.ev.on('error', (err) => got.push(err))

            let e1 = await roundEnd(r.tr, 1)
            let e2 = await roundEnd(r.tr, 2)
            r.ev.clear()
            await u.flush()

            //spec: 其餘error監聽器照呼叫, 收到原始Error; 不遞迴(每輪error監聽器恰呼叫一次)
            assert.strict.deepStrictEqual(got.length, 2)
            assert.strict.equal(got[0], errBoom)
            assert.strict.deepStrictEqual(nThrow, 2)
            //spec: 不成unhandledRejection, 鎖照常解除
            assert.strict.deepStrictEqual(u.got, [])
            assert.strict.deepStrictEqual(e1, { type: 'done', round: 1, ok: false, b: false, bErr: false })
            assert.strict.deepStrictEqual(e2, { type: 'done', round: 2, ok: false, b: false, bErr: false })
            //spec: error監聽器之錯誤經診斷出口呈現(固定詞彙label與安全摘要), 不寫拋出值
            assert.strict.deepStrictEqual(outs.length, 4)
            outs.forEach((a) => {
                assert.strict.deepStrictEqual(a, ['[wsemi w-data-syncer] listener threw', { errType: 'Error' }])
            })
        }
        finally {
            console.error = realError
            if (r) {
                r.ev.clear()
            }
            u.stop()
        }
    })

})
