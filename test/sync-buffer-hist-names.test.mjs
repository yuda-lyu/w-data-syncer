//sync-buffer-hist-names.test.mjs: by-buffer清理下載歷史區與歷史狀態區時, 只動名稱完全符合本套件歷史命名規則者 (規則帳本R-BUF-HIST-02規則4)
//  規則: 名稱為20碼(17碼毫秒時間戳+3碼序號)或較早版本之14碼(秒時間戳)且日期存在於日曆上、時刻有效者, 才是本套件之項目; 其餘不論為檔案或資料夾, 在哪一個狀態資料夾, 皆不刪除、不記錄、不計入輪數, 其檔案不進儲存區
//  each it標註之[R]為對應之規則句, 斷言為該句之翻譯, 非現狀指紋
import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import syncByBuffer from '../src/syncByBuffer.mjs'
import { createFolder, removeFolder, writeFiles, readTree, createLog } from './tools/syncFixture.mjs'


describe('sync-buffer-hist-names', function() {

    let fdRoot = ''
    let log = null

    beforeEach(function() {
        fdRoot = createFolder('sync-buffer-hist-names')
        log = createLog()
    })

    afterEach(function() {
        removeFolder(fdRoot)
    })

    let fds = (base = fdRoot) => ({ hists: `${base}/hists`, states: `${base}/states`, temp: `${base}/temp`, storage: `${base}/storage` })

    //round, 執行一輪, 下載files
    let round = (files, part = {}, base = fdRoot) => {
        let fd = fds(base)
        return syncByBuffer(async (fdDw) => {
            writeFiles(fdDw, files)
        }, {
            fdFromStorageTempHists: fd.hists,
            fdFromStorageTempHistStates: fd.states,
            fdFromStorageTemp: fd.temp,
            fdFromStorage: fd.storage,
            numKeep: 1,
            srLog: log.srLog,
            ...part,
        })
    }

    //put, 於place放入名為name之檔案或資料夾(內有一檔)
    let put = (place, name, kind) => {
        let fp = `${fds()[place]}/${name}`
        if (kind === 'file') {
            writeFiles(path.dirname(fp), { [name]: 'KEEP' })
            return
        }
        writeFiles(fp, { 'mine.txt': 'KEEP' })
    }

    //pick, 取place內名為name者之內容
    let pick = (place, name) => readTree(fds()[place]).filter(([rel]) => rel === name || rel.startsWith(`${name}/`))

    //outs, 不符命名規則之名稱
    let outs = [
        ['a hidden file name', '.gitkeep'],
        ['a word', 'backup'],
        ['19 digits', '2020010100000000000'],
        ['21 digits', '202001010000000000000'],
        ['17 digits', '20200101000000000'],
        ['8 digits', '20200101'],
        ['20 digits with a suffix', '20200101000000000000.bak'],
        ['20 digits with a prefix', 'a20200101000000000000'],
        ['20 digits of which the month is 13', '20201301000000000000'],
        ['20 digits of which the day is 0', '20200100000000000000'],
        ['20 digits of which the day is 32', '20200132000000000000'],
        ['20 digits of February 29 in a common year', '20210229000000000000'],
        ['20 digits of February 29 in the year 1900', '19000229000000000000'],
        ['20 digits of April 31', '20210431235959999001'],
        ['14 digits of February 30 in a leap year', '20200230000000'],
        ['20 digits of which the hour is 24', '20200101240000000000'],
        ['20 digits of which the minute is 60', '20200101006000000000'],
        ['20 digits of which the second is 60', '20200101000060000000'],
        ['20 zeros', '00000000000000000000'],
        ['14 digits of which the month is 0', '20200001000000'],
        ['20 full-width digits', '２０２００１０１００００００００００００'],
    ]
    for (let [label, name] of outs) {
        for (let place of ['hists', 'states']) {
            for (let kind of ['file', 'folder']) {
                it(`[R] should neither delete nor log a ${kind} not named as a history in ${place} (${label})`, async function() {
                    put(place, name, kind)
                    let before = pick(place, name)
                    for (let i = 1; i <= 3; i++) {
                        assert.deepEqual(await round({ 'a.txt': `${i}` }), { b: true })
                    }
                    assert.deepEqual([before.length > 0, pick(place, name)], [true, before])
                    assert.deepEqual(log.errors, [])
                    assert.deepEqual(readTree(fds().storage), [['a.txt', '3']])

                    //本套件自己之歷史照常只留最新一輪
                    let isOwn = (v) => /^\d{20}$/.test(v) && v !== name
                    assert.deepEqual([fs.readdirSync(fds().hists).filter(isOwn).length, fs.readdirSync(fds().states).filter(isOwn).length], [1, 1])
                })
            }
        }
    }

    it('[R] should not take a folder and a file of the same other name in both places as a round', async function() {
        put('hists', 'backup', 'folder')
        put('states', 'backup', 'file')
        await round({ 'a.txt': '1' }, { numKeep: 2 })
        await round({ 'b.txt': '1' }, { numKeep: 2 })
        assert.deepEqual(readTree(fds().storage), [['a.txt', '1'], ['b.txt', '1']])
        assert.deepEqual([pick('hists', 'backup'), pick('states', 'backup')], [[['backup', null], ['backup/mine.txt', 'KEEP']], [['backup', 'KEEP']]])
        assert.deepEqual(log.infos.filter((v) => v.event === 'proc-numKeep-fromStorageTempHists' && v.msg === 'done').map((v) => [v.numBefore, v.numAfter]), [[1, 1], [2, 2]])
        assert.deepEqual(log.errors, [])
    })

    //ins, 符合命名規則之名稱: 現行之20碼, 與較早版本之14碼
    let ins = [['20 digits', '20200229235959999007'], ['14 digits', '20201231235959']]
    for (let [label, name] of ins) {

        it(`[R] should delete an unfinished history folder without a completion state (${label})`, async function() {
            put('hists', name, 'folder')
            await round({ 'a.txt': '1' })
            assert.deepEqual([pick('hists', name), log.errors, readTree(fds().storage)], [[], [], [['a.txt', '1']]])
        })

        it(`[R] should delete a completion state file without a history folder (${label})`, async function() {
            put('states', name, 'file')
            await round({ 'a.txt': '1' })
            assert.deepEqual([pick('states', name), log.errors], [[], []])
        })

        it(`[R] should log a file named as a history in the history folder, and leave it as it is (${label})`, async function() {
            put('hists', name, 'file')
            await round({ 'a.txt': '1' })
            assert.deepEqual(pick('hists', name), [[name, 'KEEP']])
            assert.deepEqual(log.errors.map(({ event, name, msg }) => [event, name, msg]), [['proc-numKeep-fromStorageTempHists', name, 'failed to delete history folder']])
        })

        it(`[R] should leave a folder named as a history in the state folder as it is, not taking it as a completion state (${label})`, async function() {
            put('states', name, 'folder')
            put('hists', name, 'folder')
            await round({ 'a.txt': '1' }, { numKeep: 5 })
            assert.deepEqual(pick('states', name), [[name, null], [`${name}/mine.txt`, 'KEEP']])
            assert.deepEqual([pick('hists', name), log.errors, readTree(fds().storage)], [[], [], [['a.txt', '1']]])
        })

        it(`[R] should take the pair of a history folder and a completion state file as a round (${label})`, async function() {
            put('hists', name, 'folder')
            put('states', name, 'file')
            await round({ 'a.txt': '1' }, { numKeep: 2 })
            assert.deepEqual(readTree(fds().storage), [['a.txt', '1'], ['mine.txt', 'KEEP']])
            await round({ 'a.txt': '2' }, { numKeep: 2 })
            assert.deepEqual([pick('hists', name), pick('states', name), readTree(fds().storage)], [[], [], [['a.txt', '2']]])
        })

    }

    it('[R] should delete nothing outside the folders found at the start of the round, also when the folder above them is replaced by a link meanwhile', async function() {
        let name = '20200101000000000000'
        let base = `${fdRoot}/base`
        let other = `${fdRoot}/other`
        writeFiles(`${other}/hists/${name}`, { 'mine.txt': 'KEEP' })
        writeFiles(`${other}/states`, { '20200101000000000001': 'KEEP' })
        writeFiles(base, {})
        let fd = fds(base)
        await syncByBuffer(async (fdDw) => {
            writeFiles(fdDw, { 'a.txt': '1' })
            fs.renameSync(base, `${fdRoot}/moved`)
            fs.symlinkSync(path.resolve(other), base, 'junction')
        }, {
            fdFromStorageTempHists: fd.hists,
            fdFromStorageTempHistStates: fd.states,
            fdFromStorageTemp: fd.temp,
            fdFromStorage: fd.storage,
            srLog: log.srLog,
        }).catch(() => {})
        assert.deepEqual(readTree(`${other}/hists/${name}`), [['mine.txt', 'KEEP']])
        assert.equal(fs.readFileSync(`${other}/states/20200101000000000001`, 'utf8'), 'KEEP')

        //未刪除者照刪除失敗記錄, 訊息為固定字串; 末筆為本輪自己之完成狀態檔, 同在換過之資料夾內, 亦不刪除
        let errs = log.errors.filter((e) => e.event === 'proc-numKeep-fromStorageTempHists')
        let own = errs.at(-1).name
        assert.ok(/^\d{20}$/.test(own) && own > '2026', own)
        assert.deepEqual(errs, [
            { event: 'proc-numKeep-fromStorageTempHists', name, msg: 'failed to delete history folder' },
            { event: 'proc-numKeep-fromStorageTempHists', name: '20200101000000000001', msg: 'failed to delete completion state file' },
            { event: 'proc-numKeep-fromStorageTempHists', name: own, msg: 'failed to delete completion state file' },
        ])
    })

})
