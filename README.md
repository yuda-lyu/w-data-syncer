# w-data-syncer
A tool for data detection and synchronization.

![language](https://img.shields.io/badge/language-JavaScript-orange.svg) 
[![npm version](http://img.shields.io/npm/v/w-data-syncer.svg?style=flat)](https://npmjs.org/package/w-data-syncer) 
[![license](https://img.shields.io/npm/l/w-data-syncer.svg?style=flat)](https://npmjs.org/package/w-data-syncer) 
[![npm download](https://img.shields.io/npm/dt/w-data-syncer.svg)](https://npmjs.org/package/w-data-syncer) 
[![npm download](https://img.shields.io/npm/dm/w-data-syncer.svg)](https://npmjs.org/package/w-data-syncer) 
[![jsdelivr download](https://img.shields.io/jsdelivr/npm/hm/w-data-syncer.svg)](https://www.jsdelivr.com/package/npm/w-data-syncer)

## 定位
偵測資料變動並進行單向同步之工具

## 何時用 / 不適用
- 適用:定時將來源資料單向同步至目標 ORM,依 key 算出新增、更新與刪除(`by-orm`)
- 適用:來源為檔案時,定時呼叫自訂之 `funGetFiles` 取得檔案並同步至儲存資料夾(`by-buffer`),或依檔案雜湊偵測變動後呼叫處理函數(`by-1to1`、`by-nto1`)
- 適用:監看 CSV 資料夾,取得新增、變更與刪除之資料列(`WDataSourceFromCsv`,自 `src/WDataSourceFromCsv.mjs` 匯入;CSV 檔須無表頭列、無 BOM,欄名以必要之 `opt.heads` 給定)
- 不適用:雙向同步
- 不適用:來源資料會減少且須同步刪除者(`by-orm` 於來源筆數少於目標時整輪略過,新增與更新亦不寫入)
- 不適用:伺服端與瀏覽器間之資料同步請用 w-sync-webdata 或 w-serv-webdata;FTP、SFTP 資料夾同步請用 w-ftp;只需依清單差異逐項呼叫處理函數者請用 w-data-scheduler

## API 一覽
<!-- wpt:api:start files=WDataSyncer.mjs,WDataSourceFromCsv.mjs -->

| 名稱 | 參數 | 說明 |
| --- | --- | --- |
| WDataSyncer | mode, opt, [opt.src], [opt.tar], [opt.key], [opt.funGetFiles], [opt.numKeep], [opt.useStorageHash], [opt.fdFromStorageHash], [opt.fdFromStorageTempHash], [opt.funGetVfpsSrc], [opt.funProc], [opt.funRemove], [opt.timeInterval], [opt.waitEmitInsert], [opt.waitEmitSave], [opt.waitDel], [opt.waitEmitChange], [opt.waitEmitChangeAll], [opt.srLog], [opt.onTrace] | 資料單向同步程序 |
| WDataSourceFromCsv | fd, opt, opt.heads, [opt.key], [opt.converter], [opt.onTrace] | 檔案CSV來源數據供給器 |

<!-- wpt:api:end -->

## Installation

### Using npm(ES6 module):
```alias
npm i w-data-syncer
```

#### Observing events with `opt.onTrace`:
`WDataSyncer` and `WDataSourceFromCsv` accept an optional `opt.onTrace` callback. It is called synchronously with a frozen event object `{ type, ... }` when something happens inside, so that tests (and diagnostics) can synchronize on events instead of waiting for a number of milliseconds. It is optional: when it is not given, nothing changes. A callback that throws, returns a rejected promise, or is not a function never affects the sync. No event is reported after `clear()`.

- `WDataSyncer` events (`type`): `tick` (`n`, `locked`), `begin` (`round`), `emit` (`round`, `name`, `kind`, `size`), `fail` (`round`, `msg`), `done` (`round`, `ok`, `b`, `bErr`), `clear`.
- `WDataSourceFromCsv` forwards `opt.onTrace` to the folder watcher (`fsWatchFolder` of wsemi), so its events are `tick`, `watch`, `ready`, `emit` (`kind`, `fp`, `src`), `error`, `unwatch`, `closed`, `clear`.

```alias
import WDataSyncer from 'w-data-syncer/src/WDataSyncer.mjs'

let ev = WDataSyncer('by-1to1', {
    // ...funGetVfpsSrc, funProc, funRemove, etc.
    timeInterval: 1000,
    onTrace: (e) => {
        if (e.type === 'done') {
            // one sync round has finished: e.round, e.ok, e.b(any change), e.bErr
            console.log(e)
        }
    },
})
```

#### Example for WDataSourceFromCsv:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-data-syncer/blob/master/g-sfcsv.mjs)]
```alias
import fs from 'fs'
import _ from 'lodash-es'
import w from 'wsemi'
import ot from 'dayjs'
import WDataSourceFromCsv from './src/WDataSourceFromCsv.mjs'

let cvLtdt = (ltdt) => {
    ltdt = _.cloneDeep(ltdt) //須與記憶體脫勾, 否則會連動WDataSyncer內記憶體數據, 進而影響偵測差異
    ltdt = _.map(ltdt, (dt) => {
        _.each(dt, (v, k) => {
            if (w.isnum(v)) {
                v = w.cdbl(v)
                dt[k] = v
            }
            if (w.isestr(v)) {
                v = _.trim(v)
                dt[k] = v
            }
        })
        return dt
    })
    return ltdt
}

let test = () => {
    let pm = w.genPm()

    let ms_trigger = []
    let ms_csv = []

    let fdSrc = `./_test_sfcsv`

    w.fsCleanFolder(fdSrc)

    let n = 0
    let i = -1
    let h = 0
    let timer = setInterval(() => {
        n++
        i++
        let t = ot('2020-01-01T00:00:00', 'YYYY-MM-DDTHH:mm:ss')
        let tn = t.add(i, 'minute')
        let ctn = tn.format('YYYY-MM-DDTHH:mm:ss')
        let c = `${ctn}, ${123 + (i + 1) / 1000}\n`
        fs.appendFileSync(`${fdSrc}/h${h}.csv`, c, 'utf8')
        console.log('push data', `i=${i}, n=${n}`)
        ms_trigger.push({ 'push data': `i=${i}, n=${n}` })
        if (h === 0 && n === 4) {
            let c = fs.readFileSync(`${fdSrc}/h${h}.csv`, 'utf8')
            c = c.replace(`2020-01-01T00:02:00, 123.003`, `2020-01-01T00:02:00, 234.903`)
            fs.writeFileSync(`${fdSrc}/h${h}.csv`, c, 'utf8')
            console.log('modify data', `i=${i}, n=${n}, 123.003->234.903`)
            ms_trigger.push({ 'modify data': `i=${i}, n=${n}, 123.003->234.903` })
        }
        if (n >= 5) {
            n = 0
            h++
        }
        if (h === 1 && n === 2) {
            clearInterval(timer)
            omSrc.clear()
            w.fsDeleteFolder(fdSrc)

            let ms = [
                ...ms_trigger,
                ...ms_csv,
            ]
            console.log('ms', ms)
            pm.resolve(ms)
        }
    }, 3000)
    let omSrc = WDataSourceFromCsv(fdSrc, {
        heads: ['time', 'value'],
        key: 'time',
        converter: cvLtdt,
    })
    omSrc.on('change', (msg) => {
        console.log('WDataSourceFromCsv change msg', msg)
        ms_csv.push({ 'detect data': `type[${msg.type}], data[${JSON.stringify(msg.ltdtFmt[0])}]` })
    })

    return pm
}
await test()
    .catch((err) => {
        console.log(err)
    })
// => ms [
//   { 'push data': 'i=0, n=1' },
//   { 'push data': 'i=1, n=2' },
//   { 'push data': 'i=2, n=3' },
//   { 'push data': 'i=3, n=4' },
//   { 'modify data': 'i=3, n=4, 123.003->234.903' },
//   { 'push data': 'i=4, n=5' },
//   { 'push data': 'i=5, n=1' },
//   { 'push data': 'i=6, n=2' },
//   {
//     'detect data': 'type[insert], data[{"time":"2020-01-01T00:00:00","value":123.001}]'
//   },
//   {
//     'detect data': 'type[insert], data[{"time":"2020-01-01T00:01:00","value":123.002}]'
//   },
//   {
//     'detect data': 'type[insert], data[{"time":"2020-01-01T00:02:00","value":123.003}]'
//   },
//   {
//     'detect data': 'type[insert], data[{"time":"2020-01-01T00:03:00","value":123.004}]'
//   },
//   {
//     'detect data': 'type[save], data[{"time":"2020-01-01T00:02:00","value":234.903}]'
//   },
//   {
//     'detect data': 'type[insert], data[{"time":"2020-01-01T00:04:00","value":123.005}]'
//   },
//   {
//     'detect data': 'type[insert], data[{"time":"2020-01-01T00:05:00","value":123.006}]'
//   }
// ]
```

#### Example for WDataSyncer:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-data-syncer/blob/master/g-syncer.mjs)]
```alias
import fs from 'fs'
// import _ from 'lodash-es'
import w from 'wsemi'
import ot from 'dayjs'
// import WOrm from 'w-orm-mongodb/src/WOrmMongodb.mjs' //自行選擇引用ORM
import WOrm from 'w-orm-lowdb/src/WOrmLowdb.mjs' //自行選擇引用ORM
import WDataSourceFromCsv from './src/WDataSourceFromCsv.mjs'
import WDataSyncer from './src/WDataSyncer.mjs'

let test = async () => {
    let ms_trigger = []
    let ms_csv = []
    let ms_db = []

    let fdSrcCsv = `./_test_syncer_csv`
    let fdSrcDb = `./_test_syncer_db`

    w.fsCleanFolder(fdSrcCsv)
    w.fsCleanFolder(fdSrcDb)

    let triggerData = () => {
        let pm = w.genPm()

        let n = 0
        let i = -1
        let h = 0
        let timer = setInterval(() => {
            n++
            i++
            let t = ot('2020-01-01T00:00:00', 'YYYY-MM-DDTHH:mm:ss')
            let tn = t.add(i, 'minute')
            let ctn = tn.format('YYYY-MM-DDTHH:mm:ss')
            let c = `${ctn}, ${123 + (i + 1) / 1000}\n`
            fs.appendFileSync(`${fdSrcCsv}/h${h}.csv`, c, 'utf8')
            console.log('push data', `i=${i}, n=${n}`)
            ms_trigger.push({ 'push data': `i=${i}, n=${n}` })
            if (h === 0 && n === 4) {
                let c = fs.readFileSync(`${fdSrcCsv}/h${h}.csv`, 'utf8')
                c = c.replace(`2020-01-01T00:02:00, 123.003`, `2020-01-01T00:02:00, 234.903`)
                fs.writeFileSync(`${fdSrcCsv}/h${h}.csv`, c, 'utf8')
                console.log('modify data', `i=${i}, n=${n}, 123.003->234.903`)
                ms_trigger.push({ 'modify data': `i=${i}, n=${n}, 123.003->234.903` })
            }
            if (n >= 5) {
                n = 0
                h++
            }
            if (h === 1 && n === 2) {
                clearInterval(timer)
                pm.resolve()
            }
        }, 3000)

        return pm
    }

    let omSrc = null
    if (true) {
        omSrc = WDataSourceFromCsv(fdSrcCsv, {
            heads: ['id', 'value'],
            key: 'id',
        })
        omSrc.on('change', (msg) => {
            console.log('WDataSourceFromCsv change msg', msg)
            ms_csv.push({ 'detect data': `type[${msg.type}], data[${JSON.stringify(msg.ltdtFmt[0])}]` })
        })
    }

    let omTar = null
    if (true) {
        let opt = {
            // url: 'mongodb://username:password@127.0.0.1:27017',
            url: `${fdSrcDb}/db.json`,
            db: 'wsyner',
            cl: 'sensor',
        }
        omTar = WOrm(opt)
    }

    let ev = WDataSyncer(omSrc, omTar, {
        key: 'id',
        timeInterval: 1000, //每秒同步
    })
    ev.on('change', (msg) => {
        console.log('WDataSyncer change msg', msg)
        ms_db.push({ 'sync data': JSON.stringify(msg) })
    })
    ev.on('change-all', (msg) => {
        console.log('WDataSyncer change-all msg', msg)
    })

    //triggerData
    await triggerData()

    //delay, 延遲3s等WDataSourceFromCsv內fsWatchFolder讀檔觸發, 1s等timer觸發, 1s等誤差, 共5s
    await w.delay(5000)

    //clear
    omSrc.clear()
    // omTar.clear() //WOrm自動釋放不須clear
    ev.clear()

    w.fsDeleteFolder(fdSrcCsv)
    w.fsDeleteFolder(fdSrcDb)

    let ms = [
        ...ms_trigger,
        ...ms_csv,
        ...ms_db,
    ]
    console.log('ms', ms)
    // fs.writeFileSync('./temp.json', JSON.stringify(ms), 'utf8')
    return ms
}
await test()
    .catch((err) => {
        console.log(err)
    })
// => ms [
//   { 'push data': 'i=0, n=1' },
//   { 'push data': 'i=1, n=2' },
//   { 'push data': 'i=2, n=3' },
//   { 'push data': 'i=3, n=4' },
//   { 'modify data': 'i=3, n=4, 123.003->234.903' },
//   { 'push data': 'i=4, n=5' },
//   { 'push data': 'i=5, n=1' },
//   { 'push data': 'i=6, n=2' },
//   {
//     'detect data': 'type[insert], data[{"id":"2020-01-01T00:00:00","value":" 123.001"}]'
//   },
//   {
//     'detect data': 'type[insert], data[{"id":"2020-01-01T00:01:00","value":" 123.002"}]'
//   },
//   {
//     'detect data': 'type[insert], data[{"id":"2020-01-01T00:02:00","value":" 123.003"}]'
//   },
//   {
//     'detect data': 'type[insert], data[{"id":"2020-01-01T00:03:00","value":" 123.004"}]'
//   },
//   {
//     'detect data': 'type[save], data[{"id":"2020-01-01T00:02:00","value":" 234.903"}]'
//   },
//   {
//     'detect data': 'type[insert], data[{"id":"2020-01-01T00:04:00","value":" 123.005"}]'
//   },
//   {
//     'detect data': 'type[insert], data[{"id":"2020-01-01T00:05:00","value":" 123.006"}]'
//   },
//   {
//     'detect data': 'type[insert], data[{"id":"2020-01-01T00:06:00","value":" 123.007"}]'
//   },
//   {
//     'sync data': '{"type":"insert","items":[{"id":"2020-01-01T00:00:00","value":" 123.001"}]}'
//   },
//   {
//     'sync data': '{"type":"insert","items":[{"id":"2020-01-01T00:01:00","value":" 123.002"}]}'
//   },
//   {
//     'sync data': '{"type":"insert","items":[{"id":"2020-01-01T00:02:00","value":" 123.003"}]}'
//   },
//   {
//     'sync data': '{"type":"insert","items":[{"id":"2020-01-01T00:03:00","value":" 123.004"}]}'
//   },
//   {
//     'sync data': '{"type":"save","items":[{"id":"2020-01-01T00:02:00","value":" 234.903"}]}'
//   },
//   {
//     'sync data': '{"type":"insert","items":[{"id":"2020-01-01T00:04:00","value":" 123.005"}]}'
//   },
//   {
//     'sync data': '{"type":"insert","items":[{"id":"2020-01-01T00:05:00","value":" 123.006"}]}'
//   },
//   {
//     'sync data': '{"type":"insert","items":[{"id":"2020-01-01T00:06:00","value":" 123.007"}]}'
//   }
// ]
```

## 用法
現行呼叫方式為 `WDataSyncer(mode, opt)`(上方 Example for WDataSyncer 仍為舊寫法,照寫會拋錯).下例為 `by-orm` 模式,收到第一次 `change-all` 後停止:

```alias
import WDataSyncer from 'w-data-syncer'

//by-orm: src 提供 select, tar 提供 select、insert、save、del (實務上用 w-orm 系列套件), 此處以記憶體替身示範
let rowsTar = [{ time: '2020-01-01T00:00:00', value: 1 }]
let src = {
    select: async () => [
        { time: '2020-01-01T00:00:00', value: 10 },
        { time: '2020-01-02T00:00:00', value: 2 },
    ],
}
let tar = {
    select: async () => rowsTar.map((v) => ({ ...v })),
    insert: async (rs) => {
        rowsTar.push(...rs)
    },
    save: async (rs) => {
        rowsTar = rowsTar.map((v) => rs.find((r) => r.time === v.time) || v)
    },
    del: async (rs) => {
        rowsTar = rowsTar.filter((v) => !rs.some((r) => r.time === v.time))
    },
}

let ev = WDataSyncer('by-orm', { src, tar, key: 'time', timeInterval: 200 })
ev.on('change-all', (r) => {
    console.log(`insert=${r.insert.length}, save=${r.save.length}, del=${r.del.length}`)
    // => insert=1, save=1, del=0
    console.log(rowsTar)
    // => [ { time: '2020-01-01T00:00:00', value: 10 }, { time: '2020-01-02T00:00:00', value: 2 } ]
    ev.clear() //停止定時同步
})
ev.on('error', (err) => {
    console.log(err)
    ev.clear()
})
```

## Breaking changes

### Unreleased
- `mode='by-orm'`: `tar.select()` must now return an array (an empty array when the target has no data yet). Previously any other return value (`undefined`, `null`, an object, a string, a number) was silently treated as an empty array, so every source row was inserted into the target on that round. Now such a round records an error event (`event: 'syncByOrm-selectTar'`, to `srLog.error`), throws an `Error` whose message is the fixed text `invalid tar.select result: must be an array` (the returned value is not included), and writes nothing to the target; `WDataSyncer` reports it through the `error` event and the `fail` trace, and the following rounds continue. This is separate from the existing skip when the source has no data (`src.select()` not returning a non-empty array), which still returns `null` without an error. Impact: a `tar.select` that returned a non-array value and relied on the full insert must now return `[]`.
- `mode='by-1to1'` and `mode='by-nto1'`: the content of the hash cache file (`hash.json` under `fdFromStorageTempHash`) must now be an array. Previously a cache file holding valid JSON that is not an array (`null`, a number, a string, an object, a boolean) was not rejected: it was compared as if empty, so all files were sent again (and, with wsemi versions whose `ltdtDiffByKey` returns an empty result for a non-array argument, nothing was sent at all while the cache file was overwritten with the new hashes). Now it is handled like a cache file that cannot be parsed: the round records an error event (`event: 'proc'`, to `srLog.error`, with the fixed message `invalid hash cache content: must be an array`; the content is not included), returns `bErr: true` without calling `funProc` / `funRemove` / `funPreEnd`, and leaves the cache file as it was. Impact: a damaged or hand-edited cache file now stops every round until it is corrected or deleted (a missing file, or an empty array `[]`, still means no history).
- `mode='by-buffer'`: the clean-up of the download-history folders (under `fdFromStorageTempHists`) and completion-state files (under `fdFromStorageTempHistStates`) now pairs them by name instead of by count. Previously only the two counts were compared: when the counts were equal but the names differed (for example a folder left by a failed round together with a state file whose folder was gone), nothing was cleaned and the files of the unfinished folder were copied into `fdFromStorage`; when the counts differed, only one side was cleaned, and `numKeep` was applied to the uncleaned folder count, so complete rounds could be evicted early. Now, in every round, a history folder without a state file (download not finished) and a state file without a folder are both removed, and `numKeep` counts only complete rounds (a folder that has its state file). Impact: files that exist only in an unfinished history folder are no longer copied into `fdFromStorage`, and complete rounds are no longer evicted early because of unfinished folders.
- `mode='by-1to1'` and `mode='by-nto1'`: when the hash cache file cannot be read or written, the round still returns `bErr: true` and records an error event (`event: 'proc'`, to `srLog.error`), but the message is now the fixed text `failed to read hash cache` or `failed to write hash cache` (without the path or the original error text). The system error code (for example `EPERM`, `ENOSPC`) is no longer part of the message; it is given in the `code` field of the log entry. A cache file that cannot be parsed as JSON is reported with the same fixed text `failed to read hash cache` (no `code`): previously the message was the `SyntaxError` text of `JSON.parse`, which can contain a part of the file content. A cache file that starts with a BOM is now read normally (one leading U+FEFF is removed). The round is handled as before after the failure: the error is recorded, `bErr` is `true`, no callback is called and the cache file is left as it was.
- `mode='by-1to1'`, `mode='by-nto1'` and `mode='by-buffer'`: the cache and hash files (`hash.json` under `fdFromStorageTempHash` or `fdFromStorageHash`) are now written atomically: the content is first written to a temporary file in the same folder and then renamed over `hash.json`, so a write that is interrupted halfway leaves the previous file complete (before, a partly written file could remain and was read as damaged). The file name and the content (compact JSON of the list of `{ id, hash }`) are unchanged, so folders written by earlier versions are resumed as they are, without reprocessing. When the replacement fails the round fails with `failed to write hash cache` or `failed to write storage hash`, as for any other write failure. Impact: the target folder briefly holds a temporary file, and a folder or link at the place of `hash.json` is now a write failure.
- `mode='by-1to1'`, `mode='by-nto1'` and `mode='by-buffer'`: the result of creating the working folders is now checked. When a folder cannot be created (the path is already a file, a dangling link, the parent cannot be created, no permission), the round stops before any user callback is called, with a fixed message and the system error code in `code` when there is one: `failed to create fdFromStorageTempHash` and `failed to create fdSelfStorage` (by-1to1) or `failed to create fdFromStorageTempHash` (by-nto1) are recorded as an error event (`event: 'proc'`, to `srLog.error`) with `bErr: true`; by-buffer rejects with `failed to create fdFromStorageTempHists`, `failed to create fdFromStorageTempHistStates`, `failed to create fdFromStorageTemp`, `failed to create fdFromStorage`, `failed to create fdFromStorageHash` (only with `useStorageHash`) or `failed to create download folder` (the folder of the round). A link that points to a folder is still accepted as an existing folder. Previously the failure was ignored and the round went on until a later step failed (or did not fail). Impact: a dangling link or a file at the place of `fdFromStorageTemp` now fails with `failed to create fdFromStorageTemp` instead of `failed to clean fdFromStorageTemp`, and a dangling link as `fdFromStorage` fails with `failed to create fdFromStorage` instead of `failed to list fdFromStorage`.
- `mode='by-1to1'` and `mode='by-nto1'`: the user callbacks `funProc`, `funRemove` and `funPreEnd` are now called in one way: a callback that returns a plain value, a `Promise`, a thenable, throws synchronously or rejects gets the same handling as before for an `async` callback that fails (the error is recorded at the call site, `event: 'proc-add-call-funProc'`, `'proc-modify-call-funProc'`, `'proc-remove-call-funRemove'` or `'proc-call-funPreEnd'`, `bErr` becomes `true` and the hash cache is not updated; an error of `funPreEnd` is only recorded). Previously a callback that was not `async` made the round fail with `TypeError` (`... .catch is not a function`) at the first file, and a callback that threw synchronously ended the round at that file with a generic `event: 'proc'` entry, so the remaining files were not processed. A callback that is not a function still fails the round with `<name> is not a function` (`event: 'proc'`). The returned `fpSrc` / `fpTar` of a callback is now honoured for plain and thenable returns too.
- `WDataSyncer`: `timeInterval` must be an integer from 1 to 2147483647 (a numeric string is accepted); anything else (`0`, a negative number, a fraction, `Infinity`, `NaN`, a value of 2147483648 or more, `'0x10'`) is treated as not given and the default 20000 is used. Previously `Infinity`, values of 2147483648 or more and `'0x10'` made the timer run every millisecond. The five wait flags (`waitEmitInsert`, `waitEmitSave`, `waitDel`, `waitEmitChange`, `waitEmitChangeAll`), `timeInterval`, the `key` of `mode='by-orm'`, the `key` of `WDataSourceFromCsv` and the `numKeep` of `mode='by-buffer'` are read from the own properties of `opt` only (a value placed on `Object.prototype` or inherited from a prototype is no longer used).
- `mode='by-buffer'`: `numKeep` must be an integer of 0 or more (a numeric string is accepted; 0 is treated as 1); omitting it (or giving `undefined` or `null`) uses the default 10. Any other value (a negative number such as `-5`, a fraction, `Infinity`, `'0x10'`) makes the round fail with `invalid opt.numKeep: must be a non-negative integer` before any folder is created or deleted. Previously `-5` kept 1 round, and `Infinity` or `'0x10'` kept an unlimited or arbitrary number of rounds. A name in the history folders that has the length of a round name and the same millisecond prefix but a tail that is not an integer (`abc`, `0x5`, `1.5`) is no longer counted when the sequence of a new round is computed.
- `mode='by-orm'`: a source that returns an array whose rows are not objects with the key (`[{}]`, `[null]`, `['']`) is no longer skipped as "no data": the rows are compared, the round throws the `ltdtDiffByKey` message and records an error event, and nothing is written to the target. An empty array or a non-array result is skipped as before (`event: 'syncByOrm-selectSrc'`, message `no src, skip and waiting...`).
- `WDataSourceFromCsv`: `opt.heads` is now required: a non-empty array of non-empty strings. Otherwise the call throws synchronously (no watcher is started) with the fixed message `invalid opt.heads: must be a non-empty array of non-empty strings` (the given value is not included); an `opt` that is not a plain object (an array, a string, a class instance) throws `invalid opt: must be a readable object`. Previously a missing `heads` was treated as an empty list and every row of the file became an empty object. The array is copied when the source is created, so later changes to the array do not affect it. A file that cannot be read is now reported (`console.log('readInsert catch', err)` and the like) with the fixed message `failed to read csv file` and the system error code in `code`, without the path.
- `srLog` (all modes of `WDataSyncer` and the sync functions): `srLog.info` and `srLog.error` are now called as methods of `srLog`, so a log object whose methods use `this` (for example a class instance) works. Previously the methods were detached from `srLog` and such a log object threw when it was called.
- `mode='by-buffer'`: when writing the storage hash file or copying a file into `fdFromStorageTemp` fails, the round still fails, but the `Error` message is now the fixed text `failed to write storage hash` or `failed to copy file to fdFromStorageTemp` (without the path or the original error text), and the system error code is set on `error.code`.
- `mode='by-buffer'`: a round now fails when the completion-state file cannot be written (`failed to write completion state file`) or when `fdFromStorageTemp` cannot be cleaned (`failed to clean fdFromStorageTemp`), with the system error code on `error.code` when there is one; in both cases `fdFromStorage` is not synchronized in that round. Previously both failures were ignored and the round was reported as successful: without the state file the files just downloaded were deleted as an unfinished download and the storage kept the old data, and with a temporary folder that was only partly cleaned (or not at all) stale files were synchronized into `fdFromStorage`. Impact: `fdFromStorageTemp` must be a real folder that can be cleaned (a link to a folder is refused), including when `funSyncStorage` is given.
- `mode='by-buffer'`: when a download-history folder or a completion-state file cannot be deleted during the clean-up, an error event is now recorded (`event: 'proc-numKeep-fromStorageTempHists'`, to `srLog.error`, with the message `failed to delete history folder` or `failed to delete completion state file`, the entry `name`, and `code` when there is one). As before, the round continues, the entry is not used in that round, and later rounds try to delete it again. Previously the failure was silent.
- `WDataSyncer`: the `srLog.error` entry for a failed round (`event: 'compareAndSync'`) now also carries a `code` field when the error has a string `code`.
- `mode='by-buffer'` with `useStorageHash`: a link as the storage folder `fdFromStorage` (including a link or junction that points to a folder) is not supported. When the files of `fdFromStorage` cannot be listed (it is a link, does not exist, or cannot be read), the round now fails with the fixed message `failed to list fdFromStorage` (with the system error code, if any, on `error.code`). Previously the error was ignored: the files were still synchronized into the link target, `hash.json` was written as an empty list and the round was reported as successful.
- `mode='by-buffer'` with `useStorageHash`: `b` (and therefore the `change-all` event of `WDataSyncer`) now also depends on `hash.json`. Every round computes the hashes of the files in `fdFromStorage` and compares them with `hash.json`; when they differ, `b` is `true` and `hash.json` is rewritten. So after a round that failed once the storage had changed (for example with `failed to write storage hash`), the next round reports the change and updates the file; previously the file stayed outdated and the change was not reported until the storage changed again. For the same reason, a custom `funSyncStorage` that changes the storage but returns `false` now leads to `b: true`, and so does a `hash.json` that was altered or damaged from outside (one that cannot be parsed is rewritten). When `hash.json` cannot be read in a round whose synchronization reported no change, the round fails with `failed to read storage hash`. When `hash.json` does not exist, it is now first written from the current content before the synchronization, so creating it does not by itself report a change; if that write fails, the round fails without synchronizing. The hashes were previously computed only when the synchronization reported a change or `hash.json` did not exist, so a round now takes longer for a large storage folder, and a file in `fdFromStorage` that cannot be read now fails the round even when the synchronization reported no change. `fdFromStorageHash` must not be the same folder as `fdFromStorage`.

- Requires `wsemi` 1.9.60 or later (`ltdtDiffByKey` now throws on bad rows instead of skipping them silently): a row that is not an object or lacks the key field, a key value that is `undefined`, `null` or `''` (or a non-finite number), a key that is duplicated within one side, or a number and a string of the same text (`1` and `'1'`) used as keys. Previously such rows were skipped and duplicated keys were silently overwritten (last one wins). Impact on `mode='by-orm'`: `src.select()` or `tar.select()` returning such rows makes that round throw before anything is written to the target (`error` event); the next round compares again, so a corrected source is synchronized normally. Impact on `mode='by-1to1'` and `mode='by-nto1'`: a `funGetVfpsSrc` list with an empty or duplicated `name` makes that round record an error event (`event: 'proc'`), return `bErr: true` without calling `funProc` / `funRemove`, and leave the hash cache file as it was, so after the list is corrected the next round compares against the old cache and sends every change that was waiting.
- `WDataSourceFromCsv`: blank rows are now dropped when a CSV file is parsed: a row with no fields, or whose fields are all empty or whitespace-only strings (an empty line, a line with only commas, a line with only whitespace). Previously such lines became rows with empty fields (`{}` or `{ time: '', value: '' }` after `heads` is applied) and were included in the `change` events and in `select()`. A row with at least one non-blank field is kept as before. Impact: with wsemi 1.9.60 those rows would make every comparison throw, so a CSV file with blank lines (for example extra trailing line breaks) is now read as if the blank lines were not there.
- `WDataSourceFromCsv`: when a file changes, the new content is now compared with the previous content first, and the previous content is replaced only after the comparison (and the `converter` calls for the change events) succeeded. Previously the content was replaced before the comparison, so when the comparison threw (for example the new file has a duplicated or empty key; the error is written with `console.log('readSave catch', err)`), the change of that save was lost for good and the next comparison started from the bad content. Now the previous content is kept: no `change` event is sent for the failed save, and once the file is corrected the next change is compared with the retained content, so the changes of the failed save are delivered then. The same check now also guards content that enters the memory without a comparison: the first load of a file, and a save of a file that has no data yet. The new content must pass the same rules as the comparison (every row an object with the key field, the key a non-empty string, no duplicated key within the file); otherwise it is not stored and no `insert` event is sent (the error is written with `console.log('readInsert catch', err)` or `console.log('readSave catch', err)`), so bad data neither stays in the memory nor reaches the downstream. Once the file is corrected, its next change is handled as a first load: one `insert` event with all its rows. Previously such a file was stored and sent with `insert` as it was. Deleting a file that was never stored (refused at its first load) is not an error and sends nothing. Impact: a `change` event can now arrive later (at the next successful comparison or load) and may contain the changes of several saves; a file whose first load has a duplicated or empty key is not served by `select()` until it is corrected.

- Requires `wsemi` 1.9.110 or later (events are now dispatched with `evEmit`, which calls the listeners one by one).
- `WDataSyncer`: a listener of a data event (`insert`, `save`, `del`, `add`, `modify`, `remove`, `change`, `change-all`) that throws no longer stops the rest of the round: all later events of the round are still delivered, and so are the other listeners of that event (except for a waiting event, see the next item). Each failure is reported as before (`srLog.error` with `event: 'compareAndSync'`, the `fail` trace and the `error` event with the original thrown value), once per failure, and the `done` trace of the round has `ok: false`. Previously the first throw ended the round: the later events (for example `save`, `del`, `change`, `change-all`) were never sent although the target had already been written. A rejecting `async` listener was previously not observed (an unhandled rejection, which by default terminates a Node.js process); it is now reported the same way. If the rejection arrives after its round has ended, the `fail` trace carries that round's number and comes after its `done`. Impact: later listeners and events now run after an earlier listener has failed; when neither `srLog` nor an `error` listener is given, listener failures produce no output (an `onTrace` callback still receives `fail`).
- `WDataSyncer` with `waitEmitInsert`, `waitEmitSave`, `waitDel`, `waitEmitChange` or `waitEmitChangeAll`: a waiting event that has no listener is no longer waited for. Previously such a round never finished, so every later tick was skipped (`locking...`). A listener that throws still stops the remaining listeners of that event (so that no second reply is sent to the same `pm`). A throw or a rejection now rejects the `pm` with that error, which ends the wait at once even if another listener has not replied yet; the later events of the round are then sent. Previously a rejecting `async` listener that had not replied left the round waiting for ever. A reply that was already given still counts: when a listener has already called `pm.resolve` with a promise that is still pending, the round waits for that promise (previously a later synchronous throw ended the round without waiting for it, and the later events were not sent). A listener that returns the `pm` itself (or another shared promise) is also reported as failed when that promise is rejected, either for its own purpose or because another listener threw (in the latter case the same thrown value is reported twice).
- `WDataSyncer`: a throwing or rejecting `error` listener no longer causes an unhandled rejection. The other `error` listeners are still called, and only a fixed label with the error type is written with `console.error` (`[wsemi w-data-syncer] listener threw`).
- `WDataSourceFromCsv`: a `change` listener that throws no longer stops the other listeners or the other `change` events (`insert`, `save`, `del`) of the same file change. Previously the first throw stopped them, and because the new content was already kept in memory the missing events were never sent again. Each failure is written with `console.log('readInsert catch', err)`, `console.log('readSave catch', err)` or `console.log('remove catch', err)` as before; a rejecting `async` listener, previously an unhandled rejection, is written the same way.

### 1.0.47
- `mode='by-buffer'`: each round now gets its own download-history folder (under `fdFromStorageTempHists`) and completion-state file (under `fdFromStorageTempHistStates`), even when several rounds run within the same second. Previously both were named by a 14-digit second-level timestamp (`YYYYMMDDHHmmss`), so rounds within the same second shared one folder, and files left by an earlier round (or by a failed round) could remain in the folder of the next round. The name is now a 20-digit string: 17-digit millisecond timestamp (`YYYYMMDDHHmmssSSS`) plus a 3-digit sequence that increases within the same millisecond (`000`–`999`; when all 1000 are used within one millisecond the round throws `too many rounds within the same millisecond`). Names still sort in the order the rounds ran, so `numKeep` still keeps the newest rounds. Impact: code that reads these folder names expecting 14 digits must be adjusted; a `funGetFiles` that relied on a same-second round reusing the previous round's folder (instead of cleaning or rewriting the `fdDw` it is given) no longer sees those files. Folders left by earlier versions (14 digits) sort before the new names and are removed by `numKeep` as usual.

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-data-syncer/global.html).
