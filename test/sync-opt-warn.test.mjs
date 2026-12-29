//sync-opt-warn.test.mjs: 選項無效而改用預設時之警告(opt.debug為true時經opt.funLog輸出) (規則帳本R-OPT-READ-01)
//  規則: 具有型別或範圍限制之純量選項以wsemi getOptReader讀取, 無效者取預設; 警告訊息之格式為
//        '[w-data-syncer <函數名>] invalid opt.<鍵>: must be <種類描述>, using default <預設描述>',
//        各站點之前綴(函數名)、種類描述、預設描述固定, 以本檔逐站點釘住(同一前綴與鍵於同一行程只警告一次, 故每站點每鍵一案)
import assert from 'assert'
import fs from 'fs'
import fsDeleteFolder from 'wsemi/src/fsDeleteFolder.mjs'
import syncByOrm from '../src/syncByOrm.mjs'
import syncByBuffer from '../src/syncByBuffer.mjs'
import WDataSyncer from '../src/WDataSyncer.mjs'
import WDataSourceFromCsv from '../src/WDataSourceFromCsv.mjs'


describe('sync-opt-warn', function() {

    let fdRoot = './test/_tmp/sync-opt-warn'

    beforeEach(function() {
        fsDeleteFolder(fdRoot)
        fs.mkdirSync(fdRoot, { recursive: true })
    })

    after(function() {
        fsDeleteFolder(fdRoot)
    })

    //mkLog, 收集funLog之警告訊息(只留本套件之警告)
    let mkLog = () => {
        let msgs = []
        return {
            msgs,
            funLog: (msg) => {
                if (typeof msg === 'string' && msg.startsWith('[w-data-syncer ')) {
                    msgs.push(msg)
                }
            },
        }
    }

    it('WDataSyncer: should warn for timeInterval and for each of the five wait flags that are not valid, then use the defaults', async function() {
        let lg = mkLog()
        let ev = WDataSyncer('by-orm', {
            src: { select: async () => [] },
            tar: { select: async () => [] },
            timeInterval: 'abc',
            waitEmitInsert: 'x',
            waitEmitSave: 'x',
            waitDel: 'x',
            waitEmitChange: 'x',
            waitEmitChangeAll: 'x',
            debug: true,
            funLog: lg.funLog,
        })
        ev.clear()
        assert.strict.deepStrictEqual(lg.msgs, [
            '[w-data-syncer WDataSyncer] invalid opt.timeInterval: must be an integer from 1 to 2147483647, using default 20000',
            '[w-data-syncer WDataSyncer] invalid opt.waitEmitInsert: must be a boolean, using default false',
            '[w-data-syncer WDataSyncer] invalid opt.waitEmitSave: must be a boolean, using default false',
            '[w-data-syncer WDataSyncer] invalid opt.waitDel: must be a boolean, using default false',
            '[w-data-syncer WDataSyncer] invalid opt.waitEmitChange: must be a boolean, using default false',
            '[w-data-syncer WDataSyncer] invalid opt.waitEmitChangeAll: must be a boolean, using default false',
        ])
    })

    it('syncByOrm: should warn when key is not a non-empty string, then use "time"', async function() {
        let lg = mkLog()
        let r = await syncByOrm({ select: async () => [] }, { select: async () => [] }, { key: 5, debug: true, funLog: lg.funLog })
        assert.strict.deepStrictEqual(r, null)
        assert.strict.deepStrictEqual(lg.msgs, [
            `[w-data-syncer syncByOrm] invalid opt.key: must be a non-empty string, using default 'time'`,
        ])
    })

    it('syncByBuffer: should not warn but reject when numKeep is not a non-negative integer (it decides what is deleted, so no default is used)', async function() {
        let lg = mkLog()
        let r = await syncByBuffer(async (fdDw) => {
            fs.writeFileSync(`${fdDw}/a.txt`, 'A1', 'utf8')
            return []
        }, {
            fdFromStorageTempHists: `${fdRoot}/hists`,
            fdFromStorageTempHistStates: `${fdRoot}/states`,
            fdFromStorageTemp: `${fdRoot}/temp`,
            fdFromStorage: `${fdRoot}/storage`,
            numKeep: 'abc',
            debug: true,
            funLog: lg.funLog,
        }).then(() => null, (e) => e)
        assert.strict.deepStrictEqual(r instanceof Error ? r.message : r, 'invalid opt.numKeep: must be a non-negative integer')
        assert.strict.deepStrictEqual(lg.msgs, [])
    })

    it('syncByBuffer: should warn when useStorageHash is not a boolean, then use false', async function() {
        let lg = mkLog()
        let r = await syncByBuffer(async (fdDw) => {
            fs.writeFileSync(`${fdDw}/a.txt`, 'A1', 'utf8')
            return []
        }, {
            fdFromStorageTempHists: `${fdRoot}/hists`,
            fdFromStorageTempHistStates: `${fdRoot}/states`,
            fdFromStorageTemp: `${fdRoot}/temp`,
            fdFromStorage: `${fdRoot}/storage`,
            fdFromStorageHash: `${fdRoot}/hash`,
            useStorageHash: 'x',
            debug: true,
            funLog: lg.funLog,
        })
        assert.strict.deepStrictEqual([r, fs.existsSync(`${fdRoot}/hash`)], [{ b: true }, false])
        assert.strict.deepStrictEqual(lg.msgs, [
            '[w-data-syncer syncByBuffer] invalid opt.useStorageHash: must be a boolean, using default false',
        ])
    })

    it('WDataSourceFromCsv: should warn when key is not a non-empty string, then use "time"', async function() {
        let lg = mkLog()
        let fd = `${fdRoot}/csv`
        fs.mkdirSync(fd, { recursive: true })
        let wsrc = WDataSourceFromCsv(fd, { heads: ['time', 'value'], key: 5, debug: true, funLog: lg.funLog })
        wsrc.clear()
        assert.strict.deepStrictEqual(lg.msgs, [
            `[w-data-syncer WDataSourceFromCsv] invalid opt.key: must be a non-empty string, using default 'time'`,
        ])
    })

    it('WDataSourceFromCsv: should warn when converter is not a function, then use the rows as they are', async function() {
        let lg = mkLog()
        let fd = `${fdRoot}/csv`
        fs.mkdirSync(fd, { recursive: true })
        fs.writeFileSync(`${fd}/a.csv`, 't1,1\n')
        let wsrc = WDataSourceFromCsv(fd, { heads: ['time', 'value'], converter: 'x', debug: true, funLog: lg.funLog })
        try {
            assert.strict.deepStrictEqual((await wsrc.select()).map((v) => [v.time, String(v.value)]), [['t1', '1']])
        }
        finally {
            wsrc.clear()
        }
        assert.strict.deepStrictEqual(lg.msgs, [
            '[w-data-syncer WDataSourceFromCsv] invalid opt.converter: must be a function, using default a function returning the rows as they are',
        ])
    })

})
