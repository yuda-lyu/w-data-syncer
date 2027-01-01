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
- 適用:監看 CSV 資料夾,取得新增、變更與刪除之資料列(`WDataSourceFromCsv`,自 `src/WDataSourceFromCsv.mjs` 匯入;CSV 檔須無表頭列,欄名以必要之 `opt.heads` 給定;檔首之 BOM 會去除;監看之路徑為指向資料夾之連結者,監看其所指之資料夾;名稱不可以 `~` 結尾;夾內全部檔案皆視為 CSV)
- 使用條件:寫入 CSV 之程式宜先寫暫存檔再改名,暫存檔置於監看資料夾之外(同一磁碟),或以 `~` 結尾命名:寫入停頓超過 2 秒者,無從分辨是否已寫完
- 使用條件:一個目標、一組狀態資料夾只能由一個同步器使用.同一行程內之狀態資料夾相同或互相包含者,後到之同步器每輪報錯;不同行程之間,以及同一行程載入兩份本套件(不同版本,或原始碼與打包檔並用)者不偵測,須由外部避免
- 使用條件:設定於呼叫 `WDataSyncer` 當下讀取一次,其後修改 `opt` 不生效,要改設定須 `clear()` 後重新建立
- 使用條件:狀態資料夾與儲存資料夾為連結者,以其指向之資料夾同步,該處多出之檔案同樣會刪除
- 使用條件:使用端函數(`select`、`insert`、`save`、`del`、`funGetFiles`、`funGetVfpsSrc`、`funProc`、`funRemove`、`funPreEnd`、`funSyncStorage`,及 `WDataSourceFromCsv` 之 `converter`)與等待型事件之 `pm` 回覆須自帶時限:未結束前其後各次觸發都略過,本套件不設逾時
- 使用條件:`funProc`、`funRemove` 須可重複執行,中斷或失敗後同一檔案會再處理一次
- 使用條件:來源讀取失敗時,`src.select`、`funGetFiles`、`funGetVfpsSrc` 須拋錯,不可回傳空清單(見下方〈When the source cannot be read〉)
- 不適用:雙向同步
- 不適用:來源資料會減少且須同步刪除者(`by-orm` 於來源筆數少於目標時整輪略過,新增與更新亦不寫入)
- 不適用:伺服端與瀏覽器間之資料同步請用 w-sync-webdata 或 w-serv-webdata;FTP、SFTP 資料夾同步請用 w-ftp;只需依清單差異逐項呼叫處理函數者請用 w-data-scheduler

## API 一覽
<!-- wpt:api:start files=WDataSyncer.mjs,WDataSourceFromCsv.mjs -->

| 名稱 | 參數 | 說明 |
| --- | --- | --- |
| WDataSyncer | mode, opt, [opt.src], [opt.tar], [opt.key], [opt.funGetFiles], [opt.funProcGetFilesBefore], [opt.funProcGetFilesAfter], [opt.funSyncStorage], [opt.allowEmptySource], [opt.fdFromStorageTempHists], [opt.fdFromStorageTempHistStates], [opt.fdFromStorageTemp], [opt.fdFromStorage], [opt.numKeep], [opt.useStorageHash], [opt.fdFromStorageHash], [opt.fdSrcStorage], [opt.fdSelfStorage], [opt.fdFromStorageTempHash], [opt.funGetVfpsSrc], [opt.funProc], [opt.funRemove], [opt.funPreEnd], [opt.timeInterval], [opt.waitEmitInsert], [opt.waitEmitSave], [opt.waitDel], [opt.waitEmitChange], [opt.waitEmitChangeAll], [opt.srLog], [opt.onTrace] | 資料單向同步程序 |
| WDataSourceFromCsv | fd, opt, opt.heads, [opt.key], [opt.converter], [opt.onTrace] | 檔案CSV來源數據供給器 |

<!-- wpt:api:end -->

## Installation

### Using npm(ES6 module):
```alias
npm i w-data-syncer
```

#### Observing events with `opt.onTrace`:
`WDataSyncer` and `WDataSourceFromCsv` accept an optional `opt.onTrace` callback. It is called synchronously with a frozen event object `{ type, ... }` when something happens inside, so that tests (and diagnostics) can synchronize on events instead of waiting for a number of milliseconds. It is optional: when it is not given, nothing changes. A callback that throws, returns a rejected promise, or is not a function never affects the sync.

- `WDataSyncer` events (`type`): `tick` (`n`, `locked`), `begin` (`round`), `emit` (`round`, `name`, `kind`, `size`), `fail` (`round`, `msg`), `done` (`round`, `ok`, `b`, `bErr`), `clear`. No event is reported after `clear()`.
- `WDataSourceFromCsv` forwards the events of the folder watcher (`fsWatchFolder` of wsemi) as they are, so its events are `tick`, `watch`, `ready`, `emit` (`kind`, `fp`, `src`), `error`, `unwatch`, `closed`, `clear`. After `clear()`, `clear` and `unwatch` are followed by `closed` when the watcher has really been closed.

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

#### When the source cannot be read:
Inside this package, "the source really has no files" and "the source cannot be read" can only be told apart by how the user function returns:

| What happened at the source | What the user function should do | What this package does |
| --- | --- | --- |
| Reading failed, connection lost, unauthorized, wrong settings | throw or reject | the round fails, nothing is deleted |
| Forgot to return, or returned the wrong type | (not an array) | the round fails with `invalid funGetVfpsSrc result: must be an array` |
| Listing succeeded, there are no files, and there is no earlier data either | `[]`, or leave the download folder empty | normal, no change |
| Listing succeeded, there are no files, but there is earlier data | `[]`, or leave the download folder empty | **the round fails by default**, nothing is deleted |
| Same as above, and the source is known to be allowed to become empty | `[]`, or leave the download folder empty, with `opt.allowEmptySource: true` | everything is deleted according to the empty list |

- An unmounted mount point, an offline network drive or a mistyped folder also gives an empty list, which cannot be told apart from a source that was really emptied. This is why an empty source is refused by default.
- `opt.allowEmptySource` (boolean, default `false`) applies to `by-1to1`, `by-nto1` and `by-buffer`. Any other type (including `'true'` and `1`) fails the round with `invalid opt.allowEmptySource: must be a boolean`. Before setting it to `true`, make sure that the listing function throws when the source is offline instead of returning an empty list.
- `by-orm` does not read this option: a round whose source is empty, or has fewer rows than the target, is skipped as a whole.
- Limitation: only "everything is gone" is refused. When the list lacks just some of the files, those files are regarded as removed; this package cannot tell the difference.
- With `by-buffer`, the check is made on the files of all kept download rounds (`numKeep`), and only when `fdFromStorage` already has something in it.
- With `by-1to1` and `by-nto1`, "earlier data" means the files in the hash cache. The only exception is a file of `by-1to1` whose adding ended in a failure of `funProc`: when only such files are left, an empty list is accepted and they are passed on as deleted. A file whose adding was interrupted (the process ended, or the cache could not be written after it) does count, because it may have been written completely. So does every file of a `by-nto1` round in which `funProc` failed, because the batch may have written some of them: when the source is really emptied after that, give `opt.allowEmptySource: true` to have them deleted.

#### Failures and events:
- Every failure of a round is written once to `srLog.error` and sent once through the `error` event with the original error; the `done` trace of that round has `ok: false`. Three kinds of failure are only recorded and do not make the round fail: a failure of `funPreEnd`, a failure to delete an old or incomplete download round of `by-buffer` (it is tried again in the next round), and a downloaded file of `by-buffer` that is left out because of its name on Windows (see below).
- Data events list only what was really done. `by-orm` reads the target once more (`tar.select()`) after a round that wrote something, and only the rows found to be written are listed; `by-1to1` lists only the files whose callback succeeded, and the failed files are processed again in the next round; `by-nto1` counts the whole batch as done or failed.
- `by-1to1` and `by-nto1` write `hash.json` twice in a round with changes: before the first callback, with every changed file marked as not finished, and after the last one, with the result. The second write is left out when `funProc` of `by-nto1` fails: the marks stay as they are. When only the order of the files has changed, `by-nto1` marks every file, because `funProc` may stop halfway: when that round is not finished, `funProc` is called again in the next round with every file in `diff`, and there is a `modify` event with all of them although their content is the same. When the first write fails, no callback is called and one `error` event is sent. When the process ends in between, a callback fails or the second write fails, the files that are still marked are processed in the next round, even if the source is back to its previous content by then. A file whose adding failed is sent as `add` again, or passed to `funRemove` when it has left the source.
- The files in the lists passed to `funProc` of `by-nto1` (`add`, `diff`, `del` and `same`) do not come in the order of the source: `diff` and `same` follow the order recorded in `hash.json`. When the files have to be merged in order, follow the list that `funGetVfpsSrc` gives.
- When it cannot be found out whether `hash.json` exists (it is in use, no permission), the round fails with `failed to read hash cache` (`by-1to1`, `by-nto1`) or `failed to read storage hash` (`by-buffer` with `useStorageHash`), with the system error code in `code`. This is not taken as a first run: `by-1to1` and `by-nto1` call no callback, `by-buffer` leaves `fdFromStorage` as it is, `hash.json` is not written, and the next round after the cause is gone goes on from it.
- A source file whose name changes only in the case of letters is an added file and a deleted one. Where the file system ignores the case of names, both are the same file in the target. `by-1to1` notices this from the file system: it does not call `funRemove` for the former name and lists it as removed. When processing the file under the name that is kept fails in the same round, the former name is not listed, and both are done in the next round. When the source had both names and one of them is removed, the target file may hold the content of the removed one, so the file that is kept is processed once more in the next round. When the state of the target file cannot be read (it is in use, no permission), `funRemove` is not called: the removal fails with `failed to read the state of the target file` and is done in the next round. Only `<fdSelfStorage>/<name>` is looked at: when `funProc` writes to a name of its own, `funRemove` itself has to make sure that the file was not written for another name of the source. On a file system that gives no identity of a file and whose real paths do not tell either, `funRemove` is called as for any other file. `by-nto1` passes both names to `funProc` (`add` and `del`): process `del` before `add` there, or the file just written is deleted.
- `by-buffer` fails the round with `failed to read history folder` when the folder of a kept download round is not a folder (for example it was replaced by a link) or cannot be read; `fdFromStorage` is left as it is. Beyond `numKeep` such an entry does not fail the round: deleting it is tried again in every round, and each failure is recorded.
- `by-buffer` counts, logs and deletes only the entries of `fdFromStorageTempHists` and `fdFromStorageTempHistStates` that have a name it makes itself: 20 digits (the time to the millisecond and a number), or 14 digits (the time to the second) from earlier versions, with a date that exists in the calendar and a valid time. Any other file or folder there is left alone.
- A working folder that is a link to a folder is replaced by its real location at the beginning of each round, and that location is used for the whole round: the result is the same as when the real folder is given, and files that are no longer in the source are deleted there. The paths given to the user functions are those of the real location.
- The data given to listeners and to `tar.insert`, `tar.save`, `tar.del`, `funProc` of `by-nto1` and `converter`, and the rows given by `select()` of `WDataSourceFromCsv`, are copies (arrays and plain objects at every level; a `Date` or an instance of a class is passed as it is). The fields of a row are its own enumerable properties, as in the `w-orm-*` packages: any other property is not in the copies. Changing them in place does not affect the package. The listeners of one event share one copy.
- On Windows, some names are not kept as written: a reserved device name without an extension such as `CON`, or a name ending with a dot or a space. `by-buffer` leaves out a downloaded file with such a name and synchronizes the others; it is not written under another name. Every round that still has it in a kept download round records it once in `srLog.error`: `{ event: 'proc-kpFile-fromStorageTempHists', name, msg: 'skip, the file name cannot be used on Windows' }`. When nothing else is left, the download counts as empty (see `opt.allowEmptySource`). `by-1to1` and `by-nto1` write no files themselves: they pass the name to the callbacks as it is, so the callback has to skip or rename such a file.
- A relative folder is taken from the working directory at the call of `WDataSyncer` or `WDataSourceFromCsv`; calling `process.chdir` later does not change it. A relative `path` in the list of `funGetVfpsSrc` is taken from the working directory at the time that function is called. The paths given to the user functions and to `srLog` are written as you gave them; only when the working directory has changed in the meantime do the user functions get absolute paths.
- When a trigger comes while the previous round is still running, it is skipped and a `warn` event is sent: `{ event: 'compareAndSync', msg: 'previous round is still running, skip', round, numSkip, timeRun }`.
- `WDataSourceFromCsv` sends an `error` event `(err, { op, fn })` when a file cannot be loaded, compared or converted, or when a `change` listener fails; without an `error` listener the error is written to the console. The same failure of the same file is reported once. A file that cannot be read (in use, no permission) is tried again by itself at intervals of at least 1 second.
- `select()` of `WDataSourceFromCsv` can be called right after creation. It waits for the first scan (5 seconds at most), lists the files on the disk, loads what is new or different, removes what is gone, and gives the rows once every listed file was found to agree with the memory at some time after the call. This does not depend on events, so it also holds when the folder was moved away, replaced by another one or changed without an event. While it waits, `by-orm` sends `warn` events, not `error` events. The cost grows with the number of files, because every call reads the state of each of them.
- A row that is in the source during the whole call is in the result of `select()`, also when it is moved to another file meanwhile, with the three exceptions below. For this, all files are listed and compared again, 5 times at most, when a file is gone, when a file no longer has a key it had before (also when `converter` leaves the row out or changes its key), or when a file never loaded before is changed between the listing and its first loading in another way than by appending (it counts as appended when everything it had when it was listed is still at its beginning, leaving out a last character that was not complete yet and reserved space at the end that was not filled yet; for this, a file that was just written and never loaded is read once more while the files are listed, and again at the end of the listing when it was changed meanwhile). What changes after a file was compared, and files that appear after the listing, are not waited for: files that are appended to in turns do not keep the call from returning, nor do new files that keep coming and are each written for some seconds. The call still waits until each listed file that was just written has not changed for 2 seconds. A new file that cannot be read while it is being written, which is usual when it is put in by copying, cannot be checked for this, so all files are compared again, and `select()` can reject when such files are put in one after another: use a temporary file and rename it, as described below. The result is not the content of all files at one instant.
- The three exceptions are:
  1. A row that is moved into a file and out of it again between two loadings of that file, or that is moved while the files are being listed out of a file that was never loaded and is not seen by that listing (it is deleted at once, or moved several times), can be missing from one result. So can a row of a file that was just written and never loaded, when what is appended before the first loading makes that row invalid (`converter` leaves it out because of a later row, or the last row had no line break yet and is continued into another row) and the row is moved to a file that was already compared. The same holds when the last row of such a file has no line break, its key stands at the end of the row and ends in a character that is not valid UTF-8 (as in a Big5 file), in U+FFFD or in a NUL, and that row is rewritten into another one. The next call has it.
  2. A row that is moved to a file that was loaded before and whose content is bad now (for example a repeated key) is missing until that file is corrected, because the last valid content of the file is given. `select()` does not reject then: one file that stays bad would stop the whole synchronization.
  3. When a file keeps being written at intervals of less than 2 seconds, or files keep disappearing or losing rows, `select()` rejects. No row is missing in this case. A `converter` that keeps only a part of the rows (the last N rows, or the last few minutes), so that old rows drop out as new ones are appended, makes every append count as losing rows: with several files that are appended to often, `select()` rejects all the time. Do such filtering on the result of `select()` instead.
- In the first two cases `by-orm` deletes the row from the target (unless the source has fewer rows than the target, then the round is skipped) and inserts it again in a later round. Fields that only the target keeps for that row are lost.
- When rows are moved to another file, a row added there before it is removed here can be in the result twice (`by-orm` then reports the repeated key and writes nothing in that round), and a row removed here before it is added there is not in the source in between (`by-orm` can delete it and insert it again). Moving a whole file by renaming it has neither problem.
- A file whose times are less than 2 seconds old is read after its size and times have not changed for 2 seconds; an older one is read at once. A writer that pauses for more than 2 seconds cannot be told apart from one that has finished: write to a temporary file and rename it. Keep the temporary file outside the watched folder (on the same disk), or end its name with `~`: every other file in the folder, whatever its extension, is read as CSV.
- `select()` rejects with `failed to select: some csv files are not loaded` instead of leaving rows out, so a sync that uses it as the source writes nothing in that round. It does so when a file has never been loaded successfully; when a file cannot be read now; when a folder inside cannot be listed or the state of a file cannot be read (no permission, a link whose target is gone); when a file is still being written after 30 seconds of waiting (counted for each file; the time taken by other files and by `converter` does not count); and when files are still disappearing, losing rows, or changing before their first loading in another way than by appending, after all files were compared again 5 times. It works again once the cause is gone. A file that was loaded before and whose content is bad now gives its last valid content.
- When the watched path of `WDataSourceFromCsv` is not an existing folder (it does not exist, it was moved away, it is a file, or it is a link to a file or to nothing), `select()` rejects with `failed to select: the watched path is not an existing folder` instead of giving no rows or old ones. Watching starts by itself once the folder is there. An existing folder without files gives `[]`.
- The watcher ignores some names (ending with `~`, or like `.name.swp`). A watched path of such a name would never have an event, so `WDataSourceFromCsv` throws `invalid fd: the folder name is ignored by the watcher` at the call.
- The `converter` of `WDataSourceFromCsv` must return an array, or a promise of one. Otherwise the file counts as failed, with the error `invalid result of converter: must be an array`.
- The `converter` is called once each time a file is loaded, with all rows of the file. `select()` and `ltdtFmt` of the `change` events give the rows of that one result. When a file is loaded for the first time or removed, `ltdtFmt` has all converted rows of the file. When a file is changed, it has those that come from the rows in `ltdt` (for deleted rows, from the result of the previous loading), in the order the converter returned them. Where a converted row comes from is told by the first of these that applies: it is the same object as a given row (changed in place); its `key` has the value of a given row, where every row must match a different one (a number matches a string of the same number); its place, when there are as many rows as were given and every row that is the same object as a given row is still at its place; its `key` alone. A row that comes from none of them, such as a sum, is not in the event of a changed file, but is in the result of `select()`.
- Fields beyond `heads` are kept as `_<index>` when any row of the file has a value there; a field that is blank in the whole file (a comma at the end of each row) is dropped. When such a field changes from blank in the whole file to having a value, or the other way round, the rows that have that column, also a blank one, get or lose the field and are sent once; a row that ends before that column is not changed by this and is not sent. When the target of `by-orm` does not store such a field, every round reports `failed to save: some rows in the target are unchanged`: add its name to `heads`, or drop it in `converter`.
- After `clear()` of `WDataSourceFromCsv`, every `select()` rejects with `failed to select: the source is cleared`, also one that is waiting. Call `select()` before `clear()` when the last data is needed. Files that are waiting to be loaded are not loaded any more, and the file that is being loaded at that moment sends no `change` or `error` event. When a `change` listener fails after `clear()` was called, the error is written to the console. To stop a synchronizer that uses it as the source, clear the synchronizer first and the source next; a round that is running at that moment can still send one more `error` event.
- Do not wait for `select()` of a `WDataSourceFromCsv` inside its own `converter`: loading waits for the converter and `select()` waits for the loading, so neither ends. This is not detected.

```alias
let ev = WDataSyncer('by-1to1', {
    // ...funGetVfpsSrc, funProc, etc.
    funRemove: async (v) => {
        fs.rmSync(v.fpTar, { force: true }) // a file that does not exist also counts as removed
    },
})
ev.on('error', (err) => {
    console.log('error', err)
})
ev.on('warn', (m) => {
    console.log('warn', m.msg, m.numSkip, m.timeRun)
})
```

Limitations of `by-orm`:
- A deletion that did not finish is remembered in memory only. When the process ends after the insertion and before the deletion, and the target therefore has more rows than the source, every later round is skipped (only `srLog.info` tells so): delete the extra rows by hand, or wait until the source has as many rows.
- When `save` of the target merges fields and the source drops a field, the target keeps the old value and that row is saved again in every round.
- When the process ends after the writes and before the events, the events of that round are not sent again; the data itself is correct.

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

    let ev = WDataSyncer('by-orm', {
        src: omSrc,
        tar: omTar,
        key: 'id',
        timeInterval: 1000, //每秒同步
    })
    ev.on('error', (err) => {
        console.log('WDataSyncer error', err)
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

    //clear, 先停止同步器再停止來源, 次序相反時同步器會因來源已停止而報錯
    ev.clear()
    omSrc.clear()
    // omTar.clear() //WOrm自動釋放不須clear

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
呼叫方式為 `WDataSyncer(mode, opt)`.下例為 `by-orm` 模式,收到第一次 `change-all` 後停止:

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

### Relative folders are those of the call, and files that Windows cannot name are left out
Applies to the release after 1.0.127.

- Relative folder options and the watched path of `WDataSourceFromCsv`, when the working directory is changed with `process.chdir` after the call
  - Before: the rest of the round, every later round and `select()` used the folders of the same name under the new working directory, so files there could be changed or deleted.
  - Now: the folders under the working directory at the call are used. Without `process.chdir` nothing changes.
  - What to do: nothing. To use folders elsewhere, call `clear()` and create a new synchronizer.
- On Windows, a downloaded file whose name is a reserved device name without an extension such as `CON`, or ends with a dot or a space (`by-buffer`)
  - Before: the round failed with `failed to copy file to fdFromStorageTemp`, and so did the following rounds, until that round was beyond `numKeep`.
  - Now: the file is left out and recorded in `srLog.error`, and the other files are synchronized (see [Failures and events](#failures-and-events)).
  - What to do: let `funGetFiles` rename such files when their content is needed.

### A name with a date that does not exist is left alone, and rows are checked before they are counted
Applies to the release after 1.0.126.

- Entries of `fdFromStorageTempHists` and `fdFromStorageTempHistStates` whose name has 20 or 14 digits with a date that does not exist, e.g. `20210229000000000000` (`by-buffer`)
  - Before: taken as a download round of this package, so they were counted, logged and deleted.
  - Now: left alone, like any other name that this package does not make.
  - What to do: nothing. Delete by hand what you put there and no longer need.
- `srLog.info` and `srLog.error` that are set after `WDataSyncer` was called
  - Before: they received the entries of the synchronization, but not those of `WDataSyncer` itself (`compareAndSync`).
  - Now: they receive all entries, because the functions are looked up each time they are used. A `srLog` whose functions throw when they are looked up no longer makes the call or the round fail; those entries are dropped.
  - What to do: nothing.
- A row that is not an object (`null`, a hole in the array) when the source has fewer rows than the target (`by-orm`)
  - Before: the round was skipped and there was no error.
  - Now: the round fails with `invalid ltdtNew[0]: must be an object` (`ltdtOld` for the target), as with any other number of rows. The number is the position in the array that `select()` gave.
  - What to do: let `select()` give an object for every row.
- A `change` listener of `WDataSourceFromCsv` that calls `clear()` and then throws or returns a promise that is rejected
  - Before: there was an `error` event after `clear()`.
  - Now: there is no event; the error is written to the console, as when there is no `error` listener.
  - What to do: nothing.

### A watched path that is a link to a folder is accepted
Applies to the release after 1.0.125 (requires `wsemi` 1.9.130 or later).

- Watched path of `WDataSourceFromCsv` that is itself a link to a folder
  - Before: nothing was watched, there was no event, and `select()` rejected with `failed to select: the watched path is not an existing folder`.
  - Now: the folder that the link points to is watched, and `select()` gives its rows. When the link is changed to point to another folder, the files of that folder replace the former ones.
  - What to do: nothing. A synchronizer that uses such a source starts to work, so check that its target is the intended one.
- Watched folder of `WDataSourceFromCsv` that is replaced by another folder with the same name in a very short time
  - Before: the former folder was still watched, so later changes gave no events until the next restart; `select()` was right.
  - Now: the new folder is watched.
  - What to do: nothing.

### Settings are read once, links to folders are followed, and rows are converted once
Applies to the release after 1.0.124.

- Changing `opt` after `WDataSyncer` was called (all modes)
  - Before: folders, functions and `key` were read again in every round, so a change took effect in a later round, or in the middle of one.
  - Now: every setting is read once at the call; a later change has no effect. `src`, `tar` and `srLog` stay the objects of the caller, and their functions are looked up each time they are used.
  - What to do: call `clear()` and create a new synchronizer with the new settings.
- `opt` that is not a plain object (`by-orm`)
  - Before: `src` and `tar` were read from it, while `key` was the default `time`.
  - Now: every round fails with `invalid opt: must be a readable object`, as in the other modes.
  - What to do: pass a plain object, e.g. `{ ...settings }`.
- Function options, `src` or `tar` that throw when they are read (all modes)
  - Before: the round failed with the thrown error.
  - Now: every round fails with `invalid opt.<name>: must be a readable value`. `onTrace` is the exception: when it cannot be read, it is taken as not given.
  - What to do: give them as ordinary properties.
- Messages of three checks
  - Before: `mode must be 'by-orm', 'by-buffer', 'by-1to1' or 'by-nto1'`, `funGetFiles must be a function`, `funSyncStorage return value must be boolean`.
  - Now: `invalid mode: must be one of 'by-orm', 'by-buffer', 'by-1to1', 'by-nto1'`, `invalid opt.funGetFiles: must be a function`, `invalid funSyncStorage result: must be a boolean`.
  - What to do: adjust code that compares the messages.
- A working folder that is a link to a folder (`by-buffer`, `by-1to1`)
  - Before: with `fdFromStorage` as a link, files that were no longer in the source stayed there, or the round failed with `failed to list fdFromStorage` when `useStorageHash` was `true`; other folders of `by-buffer` failed the round; `fdSrcStorage` was refused.
  - Now: the same as giving the folder it points to, so files that are no longer in the source are deleted there.
  - What to do: make sure that the folder a link points to holds nothing else.
- Entries of `fdFromStorageTempHists` and `fdFromStorageTempHistStates` that this package did not make (`by-buffer`)
  - Before: a folder without a state file, and a state file without a folder, were deleted whatever their names were.
  - Now: only names made by this package are counted and deleted; others are left alone.
  - What to do: nothing. Delete by hand what you put there and no longer need.
- `hash.json` of `fdFromStorageHash` whose files are in another order (`by-buffer`)
  - Before: a `change-all` event was sent and the file was written again.
  - Now: the order does not count as a change.
  - What to do: nothing. Existing files are read as before.
- Items of the list of `funGetVfpsSrc` (`by-1to1`, `by-nto1`)
  - Before: a hole in the array was skipped, so a list with nothing but holes deleted every file; `null` and an item without `path` failed with a message of an internal function.
  - Now: the round fails with `invalid funGetVfpsSrc result[0]: must be an object` or `invalid funGetVfpsSrc result[0].path: must be a non-empty string`; no callback is called and the cache stays as it is.
  - What to do: give an object with `name` and `path` for every file.
- Changing the received data in place
  - Before: a listener, `tar.insert`, `tar.save`, `tar.del`, `funProc` of `by-nto1` or `converter` that changed what it received also changed later events of the round, or what `WDataSourceFromCsv` compared and gave next.
  - Now: they receive copies.
  - What to do: nothing, unless a listener relied on seeing the changes made by another step.
- `clear()` called inside `opt.onTrace` or `srLog.info` of `WDataSyncer`
  - Before: the round that was about to start was still run, or a `warn` event was still sent.
  - Now: neither happens.
  - What to do: nothing.
- `opt.heads` of `WDataSourceFromCsv` with the same name twice
  - Before: accepted; only the value of the last column of that name was kept.
  - Now: throws `invalid opt.heads: must not have duplicate names` at the call.
  - What to do: give each column its own name.
- Calls of `converter` of `WDataSourceFromCsv`
  - Before: called again for the added, the changed and the deleted rows of a changed file, so a converter that changes the rows in place converted them more than once.
  - Now: called once for each loading with all rows of the file; the events take their rows from that result (see [Failures and events](#failures-and-events)).
  - What to do: do not rely on being called with only the changed rows. Take rows that belong to no row of the file, such as a sum, from `select()`.
- `clear()` of `WDataSourceFromCsv`
  - Before: files waiting to be loaded were still loaded and sent.
  - Now: they are not, and the file being loaded sends no event.
  - What to do: call `select()` before `clear()` when the last data is needed.

### More failures carry a `code`, and folders that cannot be read stop the round
Applies to the release after 1.0.122 (requires `wsemi` 1.9.128 or later). The messages are unchanged.

- `code` of the errors and of the log entries (`by-1to1`, `by-nto1`, `by-buffer`)
  - Before: a failure that is not reported by the operating system itself had no `code`.
  - Now: it has one, e.g. `ENOTDIR` when a file or a link is where a folder is needed (`failed to create <option>`, `failed to list fdFromStorage`, `failed to read history folder`, `failed to delete history folder`), `EISDIR` or `EINVAL` when a folder or a link is where a file is needed (`failed to write hash cache`, `failed to write storage hash`, `failed to delete completion state file`).
  - What to do: code that treats a missing `code` as a special case has to accept these.
- A working folder whose state cannot be read (`lstat` refused, e.g. `EACCES`)
  - Before: the round went on, and could fail later or update `fdFromStorage` first.
  - Now: the round fails at once with `failed to create <option>` and that `code`; no callback is called.
  - What to do: nothing; the next round starts again.
- On Windows, a downloaded file whose name Windows does not keep as written: a reserved device name without an extension such as `CON`, or a name ending with a dot or a space (`by-buffer`)
  - Before: it was synchronized into `fdFromStorage`, where most programs cannot open or delete it.
  - Now: the round fails with `failed to copy file to fdFromStorageTemp` and `fdFromStorage` stays as it is; so do the following rounds, until that round is beyond `numKeep`.
  - What to do: let `funGetFiles` skip or rename such files; to go on at once, delete the file from its folder in `fdFromStorageTempHists`. After 1.0.127 the file is left out instead (see above).

### Unreleased
Applies to the release after 1.0.121.

- `opt` that is not a plain object (a class instance, `Object.create(settings)`, an array) (`by-1to1`, `by-nto1`)
  - Before: its folder options and functions were read, while `timeInterval` and the wait flags already took their defaults.
  - Now: every round fails with `invalid opt: must be a readable object`. The other modes are as before.
  - What to do: pass a plain object, e.g. `{ ...settings }`.
- `converter` and `onTrace` of `WDataSourceFromCsv`
  - Before: also read from the prototype chain of `opt`.
  - Now: only the own properties of `opt` are read.
  - What to do: give them as own properties.
- Empty source (`by-1to1`, `by-nto1`, `by-buffer`)
  - Before: an empty list from `funGetVfpsSrc`, or kept download rounds without any file, deleted every file that had been synchronized.
  - Now: the round fails and nothing is deleted (`invalid funGetVfpsSrc result: must have at least one file unless opt.allowEmptySource is true`, or `invalid download result: …` for `by-buffer`).
  - What to do: set `allowEmptySource: true` when the source can really become empty. This is also needed when the source is emptied after a `by-nto1` round in which `funProc` failed, even if no file was ever added successfully.
- `funGetVfpsSrc` returning something that is not an array (`by-1to1`, `by-nto1`)
  - Before: `{}` was treated as an empty list; other values failed with a message of an internal function.
  - Now: the round fails with `invalid funGetVfpsSrc result: must be an array`.
  - What to do: always return an array, and throw when the list cannot be read.
- Writes of `by-orm`
  - Before: the results of `insert`, `save` and `del` were not checked; every row was listed in the events, and a rejection dropped the events of the steps that had already finished.
  - Now: after a round that wrote something, the target is read once more. The events list only the rows that were written, the result has `bErr`, and the rest is reported through the `error` event (`failed to insert: some rows are not in the target`, `failed to save: some rows in the target are unchanged`, `failed to delete: some rows are still in the target`).
  - What to do: `tar.select()` must be able to read what was just written; listen to `error` to learn about failures. A round with changes costs one more `tar.select()`.
- Unfinished deletion of `by-orm`
  - Before: when the target had more rows than the source because of it, every later round was skipped and the row stayed for ever.
  - Now: it is deleted in the next round.
  - What to do: nothing. If rounds are still skipped after the process was restarted, delete the extra rows by hand.
- Some files failed (`by-1to1`, `by-nto1`)
  - Before: the failed files were also listed in the events, and all files of the round were processed again in the next round.
  - Now: only the files that succeeded are listed (`by-nto1`: none when `funProc` fails), and only the failed ones are processed again. The text of the log entry is `some files failed, retry them in the next round` (with `numFail`, the number of files that are marked to be processed again; this is every file when only the order of the files changed in a `by-nto1` round).
  - What to do: events can be taken as done. The callbacks must still be repeatable. Use the new text when filtering the log.
- Hash cache (`hash.json` under `fdFromStorageTempHash`, `by-1to1`, `by-nto1`)
  - Before: written once, after all callbacks. When that write failed or the process ended before it, and the source then went back to its previous content, the changed file was never corrected; a file whose adding failed and whose source was then removed stayed in the target.
  - Now: written before the first callback as well, with `undone:<previous md5>` or `undone-add:<md5>` as the `hash` of every changed file. A failed file keeps a mark until it is done; the mark is `failed-add:<md5>` when `funProc` of `by-1to1` failed to add it. When `funProc` of `by-nto1` fails, the file is not written a second time. When only the order of the files has changed, `by-nto1` marks every file as well, so that a round that failed or was interrupted is done again even if the former order is back by then; the round that does it again has a `modify` event with all files. When the first write fails, no callback is called. `funRemove` may be called for a file whose adding failed.
  - What to do: nothing; the cache of earlier versions is read as it is. Code that reads `hash.json` must expect the marks, and `funRemove` must accept a file that does not exist.
- State of `hash.json` cannot be read, e.g. it is in use or there is no permission (`by-1to1`, `by-nto1`, `by-buffer` with `useStorageHash`)
  - Before: taken as a file that does not exist. `by-1to1` and `by-nto1` sent every file as added again and never passed on the files removed meanwhile; `by-buffer` wrote the file again from the current content, so an earlier change that had not been reported yet was not reported.
  - Now: the round fails with `failed to read hash cache` or `failed to read storage hash`. `by-1to1` and `by-nto1` call no callback, `by-buffer` does not synchronize `fdFromStorage`, and the file is left as it is.
  - What to do: nothing. The next round after the cause is gone goes on from the file.
- Source file renamed only in the case of letters (`by-1to1`, `by-buffer`)
  - Before: where the file system ignores the case of names, `by-1to1` copied the file and then deleted it from the target under the former name, and it was not copied again. `by-buffer` could put back the content of an earlier round while names of both cases were in the kept rounds.
  - Now: `by-1to1` does not call `funRemove` when the file to delete is, in the file system, the target of another file of the source; the name is still listed in `remove`, unless processing the other file failed in the same round (both are then done in the next round). When the state of the file to delete cannot be read, `funRemove` is not called, the round has an `error` event (`failed to read the state of the target file`) and the removal is done in the next round. When the source had both names and one is removed, the other one is sent as `modify` once in the next round. `by-buffer` uses the content of the latest round.
  - What to do: a file lost this way is not copied again by itself. Delete `hash.json` once to have all files processed again. When `funProc` writes to a name of its own instead of `<fdSelfStorage>/<name>`, let `funRemove` check that the file was not written for another name of the source.
- `error` event
  - Before: failures of `by-1to1` and `by-nto1` were not sent as events.
  - Now: each failure is sent once, before the data events of the round, and the `done` trace has `ok: false`.
  - What to do: add an `error` listener; adjust code that compares `ok`.
- A trigger while the previous round is running
  - Before: `srLog.info` recorded `locking...`.
  - Now: the text is `previous round is still running, skip` (with `round`, `numSkip` and `timeRun`), and a `warn` event is sent.
  - What to do: use the new text when filtering the log.
- Two synchronizers sharing state folders in one process
  - Before: both ran, and deleted files of each other.
  - Now: when their folders are the same or contain one another (also through links), the later one fails every round with `state folders are in use by another syncer in this process` until the first one is stopped by `clear()`.
  - What to do: give each synchronizer its own folders, and call `clear()` on the ones no longer used. `fdSelfStorage` may still be shared.
- Overlapping working folders of one synchronizer (`by-1to1`, `by-buffer`)
  - Before: accepted; for example the same folder as `fdFromStorage` and `fdFromStorageTempHists` lost the files it held while the round was reported as successful.
  - Now: folders that are the same or contain one another (also through links) fail the round before any folder is created or cleaned, e.g. `invalid opt.fdSrcStorage, opt.fdFromStorageTempHash, opt.fdSelfStorage: must not be the same or contain one another` (the message lists all folder options of that mode). A folder whose real location cannot be read, such as a dangling link, is refused as well.
  - What to do: use separate folders. `fdSrcStorage` counts as well.
- Invalid folder options
  - Before: a value that is not a non-empty string was ignored, and the default folder was used.
  - Now: the round fails, e.g. `invalid opt.fdFromStorage: must be a non-empty string`, before any folder is created. A string of white space only (`must be a non-blank string`) and a path with such a segment (`must not contain a blank path segment`) are refused as well; before, a folder with a blank name was created.
  - What to do: give a path without blank names, or do not give the option.
- `fdSrcStorage` does not exist (`by-1to1`)
  - Before: the message contained the path.
  - Now: `invalid opt.fdSrcStorage: must be an existing directory`.
  - What to do: adjust code that compares the message.
- `srLog` that throws or rejects
  - Before: the sync was interrupted, and in some cases never ran again.
  - Now: ignored.
  - What to do: nothing.
- `msg` and `code` of the log entries
  - Before: the original text; some entries had no `code`.
  - Now: credentials are masked, and every entry of an error with a string `code` has it.
  - What to do: nothing. The `error` event still carries the original error.
- Log entry `proc-numKeep-fromStorageTempHists` (`by-buffer`)
  - Before: `numAfter` was the number of evicted rounds.
  - Now: `numAfter` is the number of rounds kept, and `numEvicted` is the number of evicted rounds.
  - What to do: read `numEvicted` instead of `numAfter`.
- Kept download round whose folder is not a folder or cannot be read (`by-buffer`)
  - Before: the round was left out, and the files that only it had were removed from `fdFromStorage`.
  - Now: the round fails with `failed to read history folder`, and `fdFromStorage` is left as it is. Beyond `numKeep`, deleting an entry that is not a folder is tried again in every round.
  - What to do: put the folder back, or delete both it and its state file when the files of that round are no longer needed.
- Fields of `WDataSourceFromCsv`
  - Before: a name in `heads` that contains a comma shifted the values of the following fields; a row with fewer fields lacked those fields.
  - Now: values are assigned in the order of `heads`, and a missing field is an empty string.
  - What to do: if `heads` was adjusted because of the shift, change it back.
- Fields beyond `heads` of `WDataSourceFromCsv`
  - Before: decided by the first row. When its number of fields was not that of `heads`, the fields beyond `heads` were dropped in the whole file; only when it was the same, those of the other rows were kept as `_<index>`, blank or not.
  - Now: decided by the whole file. A field that is blank in every row (a comma at the end of each row) is dropped; a field that has a value in any row is kept as `_<index>`, so rows can have such fields now that did not have them before. When such a field changes from blank in the whole file to having a value, or the other way round, the rows that have that column, also a blank one, get or lose the field and are sent once; a row that ends before that column is not changed by this and is not sent.
  - What to do: when the target of `by-orm` does not store a kept field, every round reports `failed to save: some rows in the target are unchanged`. Add its name to `heads`, or drop it in `converter`.
- CSV file that starts with a BOM
  - Before: the BOM became a part of the first field of the first row (usually the key).
  - Now: one leading BOM is removed.
  - What to do: nothing. If a target already has a row with such a key, the first sync after the upgrade deletes it and inserts the row with the correct key.
- `select()` of `WDataSourceFromCsv`
  - Before: gave the files loaded at that moment, usually none right after creation; a file that failed to load was left out. In both cases a sync could delete the missing rows from the target.
  - Now: compares the files on the disk with the loaded ones at every call and gives the rows once every file agreed after the call; a row that is in the source during the whole call is not left out, with the three exceptions described above. It rejects with `failed to select: some csv files are not loaded` when a file has never been loaded, cannot be read or is being written for more than 30 seconds, when files keep disappearing, losing rows, or changing before their first loading in another way than by appending, or when a folder inside cannot be listed (no permission, a link whose target is gone). A file that was loaded before and whose content is bad now still gives its last valid content.
  - What to do: call it directly; code that waits for the first load is no longer needed. Correct or remove a file that cannot be loaded, and remove links whose target is gone. Give a user function that wraps it a time limit of more than 30 seconds. Move a filter that keeps only the latest rows from `converter` to the result of `select()`.
- `clear()` of `WDataSourceFromCsv`
  - Before: `select()` still gave the data loaded by then.
  - Now: every `select()` after it, or waiting at that time, rejects with `failed to select: the source is cleared`.
  - What to do: call `select()` before `clear()` when the last data is needed.
- `converter` of `WDataSourceFromCsv` that returns something other than an array
  - Before: the value was sent in the event, and `select()` failed or gave wrong rows.
  - Now: the file counts as failed (`invalid result of converter: must be an array`): no event is sent, and the last valid content is kept.
  - What to do: return an array.
- Watched path of `WDataSourceFromCsv` with a name the watcher ignores (ending with `~`, or like `.name.swp`)
  - Before: accepted, but no file was ever loaded.
  - Now: the call throws `invalid fd: the folder name is ignored by the watcher`.
  - What to do: use another folder name.
- CSV file that is being written
  - Before: could be read halfway, so rows were missing until the next change, or for good when the end of the writing was not noticed.
  - Now: read after its size and times have not changed for 2 seconds, and read again when it changes during the reading.
  - What to do: write to a temporary file outside the watched folder, or one whose name ends with `~`, and rename it. New data appears about 2 seconds later when the file was just written.
- CSV file that cannot be read
  - Before: tried again only when the file changed.
  - Now: tried again at intervals of at least 1 second, and by every `select()`. The same failure of a file is reported once instead of every time.
  - What to do: nothing. Do not count the `error` events to learn whether a file is still unreadable; call `select()`.
- Watched path of `WDataSourceFromCsv` that is not an existing folder
  - Before: `select()` gave `[]`, or the last data when the folder was moved away later.
  - Now: rejects with `failed to select: the watched path is not an existing folder` until the folder is there. Up to 1.0.125 this includes a path that is itself a link, which was never watched.
  - What to do: create the folder first.
- CSV file that is added again after it was loaded (e.g. the watched folder is moved away and back)
  - Before: refused with an error, so changes made in the meantime were not noticed.
  - Now: handled as a change of the file: only the differences are sent, and nothing is sent when the content is the same.
  - What to do: nothing.
- CSV file without rows that is changed and still has no rows
  - Before: an `insert` event with an empty list was sent.
  - Now: nothing is sent. The first load of such a file still sends that event.
  - What to do: nothing.
- Errors of `WDataSourceFromCsv`
  - Before: written to the console only.
  - Now: sent as an `error` event when there is an `error` listener.
  - What to do: write them in the listener if the console output is needed.
- CSV files with the same name in different subfolders
  - Before: the later one was refused, and deleting it removed the rows of the first one.
  - Now: they are independent.
  - What to do: nothing.

### 1.0.48 to 1.0.121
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
