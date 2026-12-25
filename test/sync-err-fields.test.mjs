//sync-err-fields.test.mjs: 規則帳本R-SRLOG-01(錯誤紀錄之欄位)之測試
//  規則: 每一錯誤紀錄站點之msg與code皆遮憑證; code為非空字串者才附, 讀取拋錯者不附; error事件則交原錯誤, 不遮罩
//  each it標註之[R]為對應之規則句, 斷言為該句之翻譯, 非現狀指紋
import assert from 'assert/strict'
import fs from 'fs'
import { mock } from 'node:test'
import syncByOrm from '../src/syncByOrm.mjs'
import syncBy1To1 from '../src/syncBy1To1.mjs'
import syncByNTo1 from '../src/syncByNTo1.mjs'
import { createFolder, removeFolder, writeFiles, listFiles, createLog, createTar, runRounds } from './tools/syncFixture.mjs'


describe('sync-err-fields', function() {

    let fdRoot = ''

    beforeEach(function() {
        fdRoot = createFolder('sync-err-fields')
    })

    afterEach(function() {
        mock.restoreAll()
        removeFolder(fdRoot)
    })

    let throwIt = (err) => async () => {
        throw err
    }

    //runOrm, 令目標端指定函數拋err; select為重讀
    let runOrm = (name) => async (err) => {
        let t = createTar([{ id: 'a', v: 1 }, { id: 'x', v: 1 }])
        t.faults[name] = name === 'select' ? [null, throwIt(err)] : [throwIt(err)]
        let log = createLog()
        await syncByOrm({ select: async () => [{ id: 'a', v: 2 }, { id: 'b', v: 1 }] }, t.tar, { key: 'id', srLog: log.srLog })
        return log.errors
    }

    //runFile, 一輪內新增、修改、刪除各一檔, part覆蓋使用端函數
    let runFile = (fun, mkPart) => async (err) => {
        writeFiles(`${fdRoot}/src`, { 'a.txt': '2', 'b.txt': '1' })
        writeFiles(`${fdRoot}/hash`, { 'hash.json': JSON.stringify([{ id: 'a.txt', hash: 'old' }, { id: 'c.txt', hash: 'old' }]) })
        let log = createLog()
        await fun({
            fdSrcStorage: `${fdRoot}/src`,
            fdFromStorageTempHash: `${fdRoot}/hash`,
            fdSelfStorage: `${fdRoot}/self`,
            funGetVfpsSrc: async () => listFiles(`${fdRoot}/src`),
            funProc: async () => {},
            funRemove: async () => {},
            srLog: log.srLog,
            ...mkPart(err),
        })
        return log.errors
    }
    let onKind = (kind) => (err) => ({
        funProc: async (v, k) => {
            if (k === kind) {
                throw err
            }
        },
    })

    //runSyncer, 經WDataSyncer之站點: 同步流程拋錯(與資料事件監聽器拋錯者同一函數)
    let runSyncer = (mkOpt) => async (err) => {
        let { log, errors } = await runRounds('by-orm', { key: 'id', ...mkOpt(err) })
        assert.equal(errors[0], err)
        return log.errors
    }

    //sites, 全部帶外來錯誤之紀錄站點: [名稱, event, 執行]
    let sites = [
        ['by-orm insert', 'syncByOrm-insert', runOrm('insert')],
        ['by-orm save', 'syncByOrm-save', runOrm('save')],
        ['by-orm del', 'syncByOrm-del', runOrm('del')],
        ['by-orm confirm', 'syncByOrm-confirm', runOrm('select')],
        ['by-1to1 add', 'proc-add-call-funProc', runFile(syncBy1To1, onKind('add'))],
        ['by-1to1 modify', 'proc-modify-call-funProc', runFile(syncBy1To1, onKind('modify'))],
        ['by-1to1 remove', 'proc-remove-call-funRemove', runFile(syncBy1To1, (err) => ({ funRemove: throwIt(err) }))],
        ['by-1to1 funPreEnd', 'proc-call-funPreEnd', runFile(syncBy1To1, (err) => ({ funPreEnd: throwIt(err) }))],
        ['by-1to1 round', 'proc', runFile(syncBy1To1, (err) => ({ funGetVfpsSrc: throwIt(err) }))],
        ['by-nto1 funProc', 'proc-modify-call-funProc', runFile(syncByNTo1, (err) => ({ funProc: throwIt(err) }))],
        ['by-nto1 round', 'proc', runFile(syncByNTo1, (err) => ({ funGetVfpsSrc: throwIt(err) }))],
        ['syncer round', 'compareAndSync', runSyncer((err) => ({ src: { select: throwIt(err) }, tar: createTar([]).tar }))],
    ]

    let mkErr = (props) => Object.defineProperties(new Error('disk password=abc'), props)
    let val = (value) => ({ code: { value, enumerable: true } })

    //codes, 各種code與紀錄內應有之code欄
    let codes = [
        ['a string', val('ENOSPC'), { code: 'ENOSPC' }],
        ['a string with a secret', val('password=abc'), { code: 'password=***' }],
        ['a number', val(5), {}],
        ['an empty string', val(''), {}],
        ['a throwing getter', {
            code: {
                get: () => {
                    throw new Error('getter')
                },
            },
        }, {}],
    ]

    for (let [name, event, run] of sites) {
        it(`[R] should mask msg and code, and attach only a non-empty string code (${name})`, async function() {
            for (let [nameCode, props, part] of codes) {
                let errs = await run(mkErr(props))
                assert.equal(errs.length, 1, nameCode)
                let { event: e, msg, code, ...rest } = errs[0]
                assert.deepEqual([e, msg, 'code' in errs[0] ? { code } : {}], [event, 'disk password=***', part], nameCode)
                assert.equal(JSON.stringify(rest).includes('abc'), false, nameCode)
            }
        })
    }

    it('[R] should mask values thrown that are not errors', async function() {
        for (let v of ['disk password=abc', { message: 'disk password=abc' }]) {
            let errs = await runOrm('insert')(v)
            assert.deepEqual([errs.length, JSON.stringify(errs).includes('abc')], [1, false])
        }
        for (let v of [undefined, null]) {
            let errs = await runOrm('insert')(v)
            assert.deepEqual([errs.length, errs[0].event, 'code' in errs[0]], [1, 'syncByOrm-insert', false])
        }
    })

    it('[R] should mask the code of a history record that cannot be deleted', async function() {
        let ori = fs.rmSync
        fs.mkdirSync(`${fdRoot}/hists/00000000000000000000`, { recursive: true })
        mock.method(fs, 'rmSync', function(...args) {
            if (String(args[0]).includes('00000000000000000000')) {
                throw Object.assign(new Error('EPERM: denied'), { code: 'EPERM' })
            }
            return ori.apply(this, args)
        })
        let { log } = await runRounds('by-buffer', {
            fdFromStorageTempHists: `${fdRoot}/hists`,
            fdFromStorageTempHistStates: `${fdRoot}/states`,
            fdFromStorageTemp: `${fdRoot}/temp`,
            fdFromStorage: `${fdRoot}/storage`,
            funGetFiles: async () => {},
        })
        assert.deepEqual(log.errors, [{ event: 'proc-numKeep-fromStorageTempHists', name: '00000000000000000000', msg: 'failed to delete history folder', code: 'EPERM' }])
    })

})
