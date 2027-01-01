//sfcsv_disk.test.mjs: WDataSourceFromCsv之select()核對磁碟(R-CSV-SELECT-01)、寫入中之檔(R-CSV-STABLE-01)與讀取失敗之重試(R-CSV-RETRY-01)之測試
//  規則: 呼叫期間一直在來源內之資料列(期間換到另一檔者亦然)必在select()之結果內, 不能保證時拒絕, 不取決於監看是否收到事件; 各檔於呼叫後確認過即可, 其後之異動與新檔不等待; 有檔案消失、少了列(含經converter後才少者), 或從未載入之檔於列舉取得其狀態後、首次載入前有異動而不能證明只有附加者(列舉當時結尾尚不完整之字元與尚未填入之空間不計; 列舉期間之異動於列舉結束時另核對一次)全部重新確認, 至多5次;
//  列舉範圍與監看者相同, 任一層失敗即拒絕而不移除任何檔; 近2秒內有異動之檔須再觀察到狀態連續2秒不變才讀, 單次select()等每個寫入中之檔各至多30秒; 讀取失敗之檔每隔至少1秒重試, 同一原因只通報一次
//  同步方式: 以被測物之change、error事件與監看之onTrace(tick為每次週期輪詢)為同步點; 經過時間以可停住之時鐘撥快, 不實際等待
//  each it標註之[R]為對應之規則句, 斷言為該句之翻譯, 非現狀指紋
import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import v8 from 'v8'
import vm from 'vm'
import { spawnSync } from 'child_process'
import { syncBuiltinESMExports } from 'module'
import syncByOrm from '../src/syncByOrm.mjs'
import WDataSyncer from '../src/WDataSyncer.mjs'
import { getState, isSameState, isOldState, listStates, listFiles } from '../src/_csvKit.mjs'
import { createDeferred, createGate, guard } from './tools/syncerTraceKit.mjs'
import { createTar } from './tools/syncFixture.mjs'
import { createCsvKit } from './tools/csvSource.mjs'


describe('sfcsv_disk', function() {

    let { setup, teardown, mk, createHold, stateOf, sel } = createCsvKit('sfcsv_disk')
    let fdRoot = ''
    let clock = null
    let restores = []
    let isWin = process.platform === 'win32'
    let msgSelect = 'failed to select: some csv files are not loaded'
    let msgFolder = 'failed to select: the watched path is not an existing folder'
    let msgCleared = 'failed to select: the source is cleared'

    beforeEach(function() {
        let r = setup()
        fdRoot = r.fdRoot
        clock = r.clock
    })

    afterEach(async function() {
        for (let restore of restores) {
            restore()
        }
        restores = []
        await teardown()
    })

    //aged, 將時鐘撥快, 使已寫入與其後寫入之檔皆視為早已寫完
    let aged = () => {
        clock.advance(3600000)
    }

    //patch, 以make(原函數)取代obj之函數, 測試結束或呼叫回傳值時還原
    let patch = (obj, name, make) => {
        let real = obj[name]
        obj[name] = make(real)
        let restore = () => {
            obj[name] = real
        }
        restores.push(restore)
        return restore
    }

    //patchFsPromises, 同patch, 對象為fs.promises之函數, 使監看者自fs/promises匯入者亦為取代後者
    let patchFsPromises = (name, make) => {
        let restore = patch(fs.promises, name, make)
        syncBuiltinESMExports()
        restores.push(syncBuiltinESMExports)
        return () => {
            restore()
            syncBuiltinESMExports()
        }
    }

    let mkErr = (code) => Object.assign(new Error(`${code}: injected`), { code })
    let isAt = (p, name) => path.resolve(String(p)) === path.resolve(fdRoot, name)
    let file = (name, text) => {
        fs.mkdirSync(path.dirname(`${fdRoot}/${name}`), { recursive: true })
        fs.writeFileSync(`${fdRoot}/${name}`, text)
    }
    let link = (target, name) => {
        fs.mkdirSync(path.dirname(`${fdRoot}/${name}`), { recursive: true })
        fs.symlinkSync(`${fdRoot}/${target}`, `${fdRoot}/${name}`, 'junction')
    }
    let move = (a, b) => fs.renameSync(`${fdRoot}/${a}`, `${fdRoot}/${b}`)
    let types = (s) => s.changes().map(([type]) => type)

    //mute, 扣住監看者對監看資料夾之初次取狀態, 使其ready與檔案事件皆不會到; 測試結束時放行, 使監看得以關閉
    let mute = () => {
        let hold = createDeferred()
        restores.push(hold.open)
        patchFsPromises('lstat', (real) => async (p, ...args) => {
            if (isAt(p, 'src')) {
                await hold.pm
            }
            return real(p, ...args)
        })
    }

    let away = async (s) => {
        move('src', 'moved')
        await s.rec.next((e) => e.type === 'watch-closed', 'closed')
    }

    describe('state of a file', function() {

        it('[R] should be the same only when the size and the three times are all the same', function() {
            file('a.csv', 'a1,1\n')
            let st = getState(`${fdRoot}/a.csv`)
            assert.deepEqual(Object.keys(st).sort(), ['birthtimeNs', 'ctimeNs', 'mtimeNs', 'size'])
            assert.equal(isSameState(st, { ...st }), true)
            for (let k of Object.keys(st)) {
                assert.equal(isSameState(st, { ...st, [k]: 9n }), false, k)
            }
            assert.deepEqual([isSameState(undefined, st), isSameState(st, null), isSameState(null, null)], [false, false, false])
        })

        it('[R] should be old when the latest of its three times is at least 2 seconds ago', function() {
            clock.freeze()
            let ns = (ms) => BigInt(Date.now() - ms) * 1000000n
            let old = { size: 1n, mtimeNs: ns(9000), ctimeNs: ns(9000), birthtimeNs: ns(9000) }
            for (let k of ['mtimeNs', 'ctimeNs', 'birthtimeNs']) {
                assert.deepEqual([2000, 1999, -5000].map((ms) => isOldState({ ...old, [k]: ns(ms) })), [true, false, false], k)
            }
        })

        it('[R] should be null for a folder and for a path that does not exist, and other failures should be thrown', function() {
            file('a.csv', 'a1,1\n')
            assert.deepEqual([getState(fdRoot), getState(`${fdRoot}/none`), getState(`${fdRoot}/a.csv/b`)], [null, null, null])
            assert.equal(getState(`${fdRoot}/a.csv`).size, 5n)
            patch(fs, 'statSync', () => () => {
                throw mkErr('EPERM')
            })
            assert.throws(() => getState(`${fdRoot}/a.csv`), { code: 'EPERM' })
        })

    })

    describe('files compared with the disk', function() {

        it('[R] should be the same files as those reported by the watcher', async function() {
            aged()
            let names = ['a.csv', '.h.csv', 'x.csv~', '.y.csv.swp', 'y.swp', 'z.tmp', 'no-ext', 'a b.csv', '\u4e2d\u6587.csv', 'sub/b.csv', 'sub/.git/c.csv', 'sub/d~/x.csv', 'v1.0/y.swp', 'sub/deep/d.csv']
            names.forEach((name, i) => file(`src/${name}`, `k${i},1\n`))
            file('ext/e1.csv', 'e1,1\n')
            file('ext/in/e2.csv', 'e2,1\n')
            file('ext2/f1.csv', 'f1,1\n')
            link('ext2', 'ext/j2')
            link('ext', 'src/j1')
            link('src', 'src/sub/toRoot')
            if (isWin) {
                link('src/sub', 'src/sub/deep/toSub')
            }
            let s = mk({}, {}, { sub: 'src' })
            await s.ready()
            let seen = s.rec.events.filter((e) => e.type === 'watch-emit' && e.kind === 'add').map((e) => path.relative(`${fdRoot}/src`, e.fp)).sort()
            let { files, isBroken } = await listStates(`${fdRoot}/src`, `${fdRoot}/src`)
            assert.deepEqual([[...files.keys()].sort(), isBroken], [seen, false])
            assert.deepEqual(await listFiles(`${fdRoot}/src`, `${fdRoot}/src`), { files, isBroken: false, isLost: false })
            let has = (name) => files.has(path.normalize(name))
            assert.deepEqual(['z.tmp', 'no-ext', '.h.csv', 'y.swp', 'j1/in/e2.csv', 'j1/j2/f1.csv'].map(has), [true, true, true, true, true, true])
            assert.deepEqual(['x.csv~', '.y.csv.swp', 'sub/d~/x.csv', 'v1.0/y.swp', 'sub/toRoot/a.csv'].map(has), [false, false, false, false, false])
            if (isWin) {
                assert.deepEqual(['sub/deep/toSub/b.csv', 'sub/deep/toSub/deep/toSub/b.csv'].map(has), [true, false])
            }
            assert.equal((await sel(s)).length, seen.length)
        })

        it('[R] should have their states by the first pass, and none for a file that only the second pass finds', async function() {
            aged()
            file('src/a.csv', 'a1,1\n')
            file('src/sub/b.csv', 'b1,1\n')
            let fd = `${fdRoot}/src`
            let b = path.normalize('sub/b.csv')
            let sorted = ({ files }) => [...files].sort(([p], [q]) => p < q ? -1 : 1)
            let sts = ['a.csv', b].map((fn) => [fn, getState(path.join(fd, fn))])
            assert.deepEqual(sorted(await listStates(fd, fd)), sts)

            //取得a.csv之狀態時, 監看資料夾本層已列完, 此時才新增者只見於第二趟
            let r = await listFiles(fd, fd, (fn, st) => {
                if (fn === 'a.csv') {
                    file('src/n.csv', 'n1,1\n')
                }
                return st
            })
            assert.deepEqual([sorted(r), r.isBroken, r.isLost], [[sts[0], ['n.csv', null], sts[1]], false, false])
        })

        //goes: [名稱, 第一趟時得知其不在之函數, 位置], 第二趟時已恢復
        for (let [name, fun, at] of [['a folder in it', 'readdir', 'src/sub'], ['the watched folder', 'realpath', 'src']]) {
            it(`[R] should be all found, but not be taken as complete, when ${name} is away at the first pass only`, async function() {
                aged()
                file('src/a.csv', 'a1,1\n')
                file('src/sub/b.csv', 'b1,1\n')
                let num = 0
                patch(fs.promises, fun, (real) => async (p, ...args) => {
                    if (isAt(p, at) && num === 0) {
                        num++
                        throw mkErr('ENOENT')
                    }
                    return real(p, ...args)
                })
                let r = await listFiles(`${fdRoot}/src`, `${fdRoot}/src`)
                assert.deepEqual([num, [...r.files.keys()].sort(), r.isBroken, r.isLost], [1, ['a.csv', path.normalize('sub/b.csv')], true, false])
            })
        }

        it('[R] should be given after the whole folder is replaced by another one, although no event is sent for it', async function() {
            aged()
            let s = mk({ 'src/a.csv': 'a1,1\n', 'src/b.csv': 'b1,1\n', 'new/a.csv': 'a1,2\na2,2\n', 'new/c.csv': 'c1,2\n' }, {}, { sub: 'src' })
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])

            //同一段程式內換完, 監看不會察覺, 仍監看著原資料夾
            move('src', 'old')
            move('new', 'src')
            assert.deepEqual(await sel(s), ['a1=2', 'a2=2', 'c1=2'])
            s.write('src/c.csv', 'c1,3\n')
            assert.deepEqual(await sel(s), ['a1=2', 'a2=2', 'c1=3'])
            assert.deepEqual(s.changes().slice(2).sort(([a, x], [b, y]) => `${a}${x[0].id}` < `${b}${y[0].id}` ? -1 : 1), [
                ['del', [{ id: 'b1', v: '1' }]],
                ['insert', [{ id: 'a2', v: '2' }]],
                ['insert', [{ id: 'c1', v: '2' }]],
                ['save', [{ id: 'a1', v: '2' }]],
                ['save', [{ id: 'c1', v: '3' }]],
            ])
            assert.deepEqual(s.errors(), [])
        })

        it('[R] should include a new file right after the folder is moved away and back', async function() {
            aged()
            let s = mk({ 'src/a.csv': 'a1,1\n' }, {}, { sub: 'src' })
            assert.deepEqual(await sel(s), ['a1=1'])
            s.write('src/b.csv', 'b1,1\n')
            move('src', 'moved')
            move('moved', 'src')
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
        })

        it('[R] should not lose a file whose first load meets the folder being away', async function() {
            aged()
            let hold = createHold()
            hold.arm('a1')
            hold.arm('b1')
            let s = mk({ 'src/a.csv': 'a1,1\n', 'src/b.csv': 'b1,1\n' }, { converter: hold.converter }, { sub: 'src' })
            await s.ready()
            let { id } = await hold.startedAny()
            let other = id === 'a1' ? 'b1' : 'a1'
            let pm = sel(s)
            await away(s)
            hold.open(id)
            await assert.rejects(pm, { message: msgFolder })

            //不以已載入者代替: 下游不刪除另一檔之列
            let t = createTar([{ id: other, v: '1' }])
            await assert.rejects(syncByOrm(s.om, t.tar, { key: 'id' }), { message: msgFolder })
            assert.deepEqual([t.keys(), t.calls.del], [[other], []])

            move('moved', 'src')
            hold.open(other)
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            assert.deepEqual([types(s), s.errors()], [['insert', 'insert'], []])
        })

        it('[R] should reject by the message of clear() after it, although the first load met the folder being away', async function() {
            aged()
            let hold = createHold()
            hold.arm('a1')
            hold.arm('b1')
            let s = mk({ 'src/a.csv': 'a1,1\n', 'src/b.csv': 'b1,1\n' }, { converter: hold.converter }, { sub: 'src' })
            await s.ready()
            let { id } = await hold.startedAny()
            await away(s)
            hold.open(id)
            await assert.rejects(sel(s), { message: msgFolder })
            s.om.clear()
            await assert.rejects(sel(s), { message: msgCleared })
        })

        it('[R] should not include files deleted while the folder is away, loaded or not', async function() {
            aged()
            let s = mk({ 'src/a.csv': 'a1,1\na1,2\n', 'src/b.csv': 'b1,1\n', 'src/c.csv': 'c1,1\n' }, {}, { sub: 'src' })
            await assert.rejects(sel(s), { message: msgSelect })
            await away(s)
            fs.rmSync(`${fdRoot}/moved/a.csv`)
            fs.rmSync(`${fdRoot}/moved/b.csv`)
            move('moved', 'src')
            assert.deepEqual(await sel(s), ['c1=1'])
            assert.deepEqual(s.changes().slice(2), [['del', [{ id: 'b1', v: '1' }]]])
            assert.equal(s.errors().length, 1)
        })

        it('[R] should not depend on the ino, which some network drives give differently every time', async function() {
            aged()
            let ino = 1n
            let shift = (st) => {
                if (st && typeof st.ino === 'bigint') {
                    ino += 1n
                    st.ino = ino
                }
                return st
            }
            patch(fs, 'statSync', (real) => (...args) => shift(real(...args)))
            patch(fs.promises, 'stat', (real) => async (...args) => shift(await real(...args)))
            let s = mk({ 'a.csv': 'a1,1\n', 'b.csv': 'b1,1\n' })
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            assert.deepEqual([types(s), s.errors(), ino > 1n], [['insert', 'insert'], [], true])
        })

        it('[R] should be listed again when a file is renamed during the listing', async function() {
            aged()
            let s = mk({ 'c.csv': 'c1,1\n' })
            assert.deepEqual(await sel(s), ['c1=1'])
            s.write('a.csv', 'a1,1\n')
            let num = 0
            patch(fs.promises, 'readdir', (real) => async (...args) => {
                let r = await real(...args)
                num++
                if (num === 1) {
                    move('a.csv', 'b.csv')
                }
                return r
            })
            assert.deepEqual(await sel(s), ['a1=1', 'c1=1'])
            assert.deepEqual(types(s), ['insert', 'insert'])
        })

        it('[R] should be given once every file was confirmed after the call, although each is changed again after its reading', async function() {
            aged()
            let ids = ['a1', 'b1', 'c1']
            let s = mk({ 'a.csv': 'a1,0\n', 'b.csv': 'b1,0\n', 'c.csv': 'c1,0\n' })
            assert.deepEqual(await sel(s), ids.map((id) => `${id}=0`))
            let nums = []
            s.om.on('change', ({ ltdt: [{ id }] }) => {
                nums.push(id)
                s.write(`${id[0]}.csv`, `${id},${nums.length + 1}\n`)
            })
            ids.forEach((id) => s.write(`${id[0]}.csv`, `${id},1\n`))
            assert.deepEqual(await sel(s), ids.map((id) => `${id}=1`))
            assert.deepEqual([nums.sort(), s.errors()], [ids, []])
        })

        it('[R] should be confirmed again 5 times at most while rows are gone after every reading', async function() {
            aged()
            let s = mk({ 'a.csv': 'k0,1\n', 'b.csv': 'b1,1\n' })
            assert.deepEqual(await sel(s), ['b1=1', 'k0=1'])
            let num = 0
            let isOn = true
            s.write('a.csv', 'k1,1\n')
            s.om.on('change', ({ type }) => {
                if (isOn && type === 'del') {
                    num++
                    s.write('a.csv', `k${num + 1},1\n`)
                }
            })
            await assert.rejects(sel(s), { message: msgSelect })

            //第一次確認加上重新確認5次, 各讀一次
            assert.equal(num, 6)
            isOn = false
            assert.deepEqual(await sel(s), ['b1=1', `k${num + 1}=1`])
        })

        it('[R] should be confirmed again 5 times at most while a file is gone at every reading', async function() {
            aged()
            let s = mk({ 'b.csv': 'b1,1\n' })
            assert.deepEqual(await sel(s), ['b1=1'])
            let num = 0
            let restore = patch(fs, 'statSync', (real) => (p, ...args) => {
                if (isAt(p, 'a.csv')) {
                    num++
                    throw mkErr('ENOENT')
                }
                return real(p, ...args)
            })
            s.write('a.csv', 'a1,1\n')
            await assert.rejects(sel(s), { message: msgSelect })
            assert.equal(num, 6)
            restore()
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
        })

        it('[R] should have no event when a file is renamed in the case of letters only, and be the same rows', async function() {
            aged()
            let s = mk({ 'report.csv': 'a1,1\n', 'b.csv': 'b1,1\n' })
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            move('report.csv', 'Report.csv')
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            assert.deepEqual(s.changes().slice(2).map(([type, ltdt]) => [type, ltdt[0].id]).sort(), [['del', 'a1'], ['insert', 'a1']])
        })

    })

    describe('rows moved to another file during select()', function() {

        //busy, 使一檔於select()期間為寫入中: 其修改時刻為停住之時鐘之此刻, 其後時鐘撥快2秒才讀; ms為修改時刻再往後之毫秒數, 使其不論何時取得皆須觀察2秒
        let busy = (name, text, ms = 0) => {
            file(name, text)
            let t = new Date(Date.now() + ms)
            fs.utimesSync(`${fdRoot}/${name}`, t, t)
        }

        //moves: [名稱, 於等待a.csv寫完期間搬移]. a.csv於呼叫時尚未確認, 其餘已確認. 沒有監看事件, 否則異動之檔可能因事件而恰好已重讀
        let moves = [
            ['from the file being waited for to a confirmed one', () => {
                file('src/b.csv', 'b1,1\na2,1\n')
                file('src/a.csv', 'a1,2\n')
            }],
            ['from a confirmed file to another confirmed one', () => {
                file('src/b.csv', 'b1,1\nc1,1\n')
                file('src/c.csv', '')
            }],
            ['with the whole file into a sub folder', () => {
                fs.mkdirSync(`${fdRoot}/src/sub`)
                move('src/c.csv', 'src/sub/c.csv')
            }],
            ['to a new file', () => {
                file('src/new.csv', 'c1,1\n')
                fs.rmSync(`${fdRoot}/src/c.csv`)
            }],
        ]
        for (let [name, act] of moves) {
            it(`[R] should be in the result (${name})`, async function() {
                aged()
                clock.freeze()
                mute()
                let s = mk({ 'src/a.csv': 'a1,1\na2,1\n', 'src/b.csv': 'b1,1\n', 'src/c.csv': 'c1,1\n' }, {}, { sub: 'src' })
                let pmFirst = sel(s)
                clock.advance(5000)
                assert.deepEqual(await pmFirst, ['a1=1', 'a2=1', 'b1=1', 'c1=1'])
                busy('src/a.csv', 'a1,2\na2,1\n')
                let pm = sel(s)
                await s.tick(2)
                assert.equal(await stateOf(pm), 'pending')
                act()

                //a.csv於等待期間又有異動者須重新觀察2秒
                clock.advance(2000)
                await s.tick(2)
                clock.advance(2000)
                assert.deepEqual(await pm, ['a1=2', 'a2=1', 'b1=1', 'c1=1'])
                assert.deepEqual(s.errors(), [])
            })
        }

        //names: 其列搬到已確認之b.csv後被刪除, 又以同名建立而內容不同之檔: 其後核對時檔名仍在, 由清單看不出曾消失
        for (let [name, fn] of [['loaded', 'c.csv'], ['still being written', 'n.csv']]) {
            it(`[R] should be in the result when the file they were in is deleted and created again (${name})`, async function() {
                aged()
                clock.freeze()

                //須於建立來源之前寫入, 使其皆於初次掃描內: 其後才出現之檔, 監看者等其寫完才算新增, 時鐘停住時刪除之不發事件
                busy('a.csv', 'a1,1\n')
                busy('n.csv', 'n1,1\n')
                let s = mk({ 'b.csv': 'b1,1\n', 'c.csv': 'c1,1\n' })
                let pm = sel(s)
                await s.ready()
                await s.tick(2)
                assert.equal(await stateOf(pm), 'pending')
                busy('b.csv', `b1,1\n${fn[0]}1,1\n`, 3600000)
                fs.rmSync(`${fdRoot}/${fn}`)

                //初次掃描時尚在寫入之檔, 監看者未通知過其新增, 故移除亦不通知: 由來源於輪詢時取其狀態而得知
                if (fn === 'c.csv') {
                    await s.rec.next((e) => e.type === 'watch-emit' && e.kind === 'unlink', 'unlink')
                }
                await s.tick(2)
                assert.equal(await stateOf(pm), 'pending')
                file(fn, `${fn[0]}2,1\n`)
                clock.advance(2000)
                await s.tick(2)

                //a.csv已讀, 因有檔案消失而重新確認b.csv
                assert.equal(await stateOf(pm), 'pending')
                clock.advance(2000)
                let ids = ['a1', 'b1', 'c1', 'n1', `${fn[0]}2`].sort()
                assert.deepEqual(await pm, ids.map((id) => `${id}=1`))
            })
        }

        it('[R] should be in the result when the file they were in is deleted and created again (still being written, without an event)', async function() {
            aged()
            clock.freeze()
            mute()
            let s = mk({ 'src/b.csv': 'b1,1\n' }, {}, { sub: 'src' })
            let pmFirst = sel(s)
            clock.advance(5000)
            assert.deepEqual(await pmFirst, ['b1=1'])
            busy('src/a.csv', 'a1,1\n')
            busy('src/n.csv', 'n1,1\n')
            let pm = sel(s)
            await s.tick(2)
            assert.equal(await stateOf(pm), 'pending')
            file('src/b.csv', 'b1,1\nn1,1\n')
            fs.rmSync(`${fdRoot}/src/n.csv`)
            clock.advance(500)
            await s.tick(2)
            assert.equal(await stateOf(pm), 'pending')
            file('src/n.csv', 'n2,1\n')
            clock.advance(1500)
            assert.deepEqual(await pm, ['a1=1', 'b1=1', 'n1=1', 'n2=1'])
        })

        it('[R] should be in the result when they move, during the listing, from a file still being written to a file already compared', async function() {
            aged()
            clock.freeze()
            mute()
            let s = mk({ 'src/d1/b.csv': 'b1,1\n' }, {}, { sub: 'src' })
            let pmFirst = sel(s)
            clock.advance(5000)
            assert.deepEqual(await pmFirst, ['b1=1'])
            busy('src/d2/n.csv', 'n1,1\n')
            let pm = sel(s)
            await s.tick(2)
            assert.equal(await stateOf(pm), 'pending')

            //另一次呼叫取得b.csv之狀態後、列d2之前搬移
            let compared = createDeferred()
            let isMoved = false
            patch(fs.promises, 'stat', (real) => async (p, ...args) => {
                let r = await real(p, ...args)
                if (isAt(p, 'src/d1/b.csv')) {
                    compared.open()
                }
                return r
            })
            patch(fs.promises, 'readdir', (real) => async (p, ...args) => {
                if (isAt(p, 'src/d2') && !isMoved) {
                    await compared.pm
                    isMoved = true
                    file('src/d1/b.csv', 'b1,1\nn1,1\n')
                    fs.rmSync(`${fdRoot}/src/d2/n.csv`)
                }
                return real(p, ...args)
            })
            assert.deepEqual([await sel(s), await pm, isMoved], [['b1=1', 'n1=1'], ['b1=1', 'n1=1'], true])
        })

        //mkLoaded, 沒有監看事件而時鐘停住之來源, 已載入files
        let mkLoaded = async (files, opt = {}) => {
            aged()
            clock.freeze()
            mute()
            let s = mk(files, opt, { sub: 'src' })
            let pmFirst = sel(s)
            clock.advance(5000)
            await pmFirst
            return s
        }

        //leaveBeforeLoad, b.csv於呼叫後先寫完而確認, 其後n.csv(從未載入)之一列(id)搬到b.csv, n.csv才寫完而首次載入; call為所量之呼叫
        let leaveBeforeLoad = async (s, call, id = 'n1') => {
            busy('src/b.csv', 'b1,2\n')
            busy('src/n.csv', 'n1,1\nn2,1\n')
            let pm = call()
            await s.tick(2)
            clock.advance(1000)
            busy('src/n.csv', 'n1,1\nn2,1\n')
            await s.tick(2)
            clock.advance(1000)
            await s.change('save')
            await s.tick(2)
            assert.equal(await stateOf(pm), 'pending')
            busy('src/b.csv', `b1,2\n${id},1\n`)
            busy('src/n.csv', id === 'n1' ? 'n2,1\n' : 'n1,1\n')
            clock.advance(500)
            await s.tick(2)
            clock.advance(2000)
            return await pm
        }

        for (let isSecond of [false, true]) {
            it(`[R] should be in the result when they leave a file before it is first loaded, to a file confirmed before (${isSecond ? 'the file is seen by the second listing only' : 'the file is seen by both listings'})`, async function() {
                let s = await mkLoaded({ 'src/b.csv': 'b1,1\n' })
                if (isSecond) {
                    let num = 0
                    patch(fs.promises, 'readdir', (real) => async (...args) => {
                        let ds = await real(...args)
                        num++
                        return num === 1 ? ds.filter((d) => d.name !== 'n.csv') : ds
                    })
                }
                assert.deepEqual(await leaveBeforeLoad(s, () => sel(s)), ['b1=2', 'n1=1', 'n2=1'])
            })
        }

        it('[R] should be in the result when the last one leaves a file before it is first loaded, so that the rest is the beginning of the former content', async function() {
            let s = await mkLoaded({ 'src/b.csv': 'b1,1\n' })
            assert.deepEqual(await leaveBeforeLoad(s, () => sel(s), 'n2'), ['b1=2', 'n1=1', 'n2=1'])
        })

        //slows: [名稱, 列舉取得n.csv之狀態後至一列搬入之前所經過之毫秒數]; 逾2秒者, 列舉結束時該狀態已算早已寫完
        for (let [name, ms] of [['', 0], [', which takes longer than 2 seconds', 3000]]) {
            it(`[R] should be in the result when they move, during the listing${name}, into a file whose state it already has, and leave that file before it is first loaded`, async function() {
                let s = await mkLoaded({ 'src/b.csv': 'b1,1\n' })
                busy('src/b.csv', 'b1,2\n')
                busy('src/d1/n.csv', 'n1,1\n')
                busy('src/d2/m.csv', 'm1,1\nk1,1\n')

                //k1於列舉讀過n.csv之後、取m.csv之狀態之前, 由m.csv搬到n.csv
                let isRead = createDeferred()
                let isMoved = false
                patch(fs, 'readFileSync', (real) => (p, ...args) => {
                    let r = real(p, ...args)
                    if (isAt(p, 'src/d1/n.csv')) {
                        isRead.open()
                    }
                    return r
                })
                patch(fs.promises, 'stat', (real) => async (p, ...args) => {
                    if (isAt(p, 'src/d2/m.csv') && !isMoved) {
                        await guard(isRead.pm, 'n.csv is read')
                        isMoved = true
                        clock.advance(ms)
                        busy('src/d1/n.csv', 'n1,1\nk1,1\n')
                        busy('src/d2/m.csv', 'm1,1\n')
                    }
                    return real(p, ...args)
                })
                let pm = sel(s)
                await s.tick(2)

                //n.csv再寫一次, 使b.csv先寫完而確認; 其後k1由n.csv搬到b.csv, n.csv才寫完而首次載入
                clock.advance(1000)
                busy('src/d1/n.csv', 'n1,1\nk1,1\n')
                await s.tick(2)
                clock.advance(1000)
                await s.change('save')
                await s.tick(2)
                assert.deepEqual([isMoved, await stateOf(pm)], [true, 'pending'])
                busy('src/b.csv', 'b1,2\nk1,1\n')
                busy('src/d1/n.csv', 'n1,1\n')
                clock.advance(500)
                await s.tick(2)
                clock.advance(2000)
                assert.deepEqual(await pm, ['b1=2', 'k1=1', 'm1=1', 'n1=1'])
            })
        }

        it('[R] should be given without comparing all files again when a new file is only appended to during a listing that takes longer than 2 seconds', async function() {
            let s = await mkLoaded({ 'src/b.csv': 'b1,1\n' })
            busy('src/n.csv', 'n1,1\n')
            let num = 0
            patch(fs.promises, 'readdir', (real) => async (...args) => {
                num++
                if (num === 2) {
                    busy('src/n.csv', 'n1,1\nn2,1\n')
                    clock.advance(3000)
                }
                return await real(...args)
            })

            //載入後再附加一列: 重新確認者須再等其寫完
            s.om.on('change', () => busy('src/n.csv', 'n1,1\nn2,1\nn3,1\n'))
            let pm = sel(s)
            await s.change('insert')
            await s.tick(2)
            assert.equal(await stateOf(pm), 'resolved')
            assert.deepEqual(await pm, ['b1=1', 'n1=1', 'n2=1'])
        })

        it('[R] should be in the result of a call when they were appended to a file not loaded yet after an earlier call listed it, and then leave it before it is first loaded', async function() {
            let s = await mkLoaded({ 'src/b.csv': 'b1,1\n' })
            busy('src/n.csv', 'n1,1\n')
            let pmEarlier = sel(s)
            await s.tick(2)
            assert.equal(await stateOf(pmEarlier), 'pending')
            clock.advance(500)
            assert.deepEqual(await leaveBeforeLoad(s, () => sel(s), 'n2'), ['b1=2', 'n1=1', 'n2=1'])

            //先前之呼叫不保證其後才加入之列, 惟須落定
            assert.deepEqual((await pmEarlier).filter((v) => v !== 'n2=1'), ['b1=2', 'n1=1'])
        })

        it('[R] should be given while new files are written one after another, each appended to for 5 seconds before the next one begins', async function() {
            let s = await mkLoaded({ 'src/b.csv': 'b1,1\n' })
            let texts = {}
            let n = 0
            let append = (i) => {
                n++
                texts[i] = `${texts[i] || ''}n${n},1\n`
                busy(`src/n${i}.csv`, texts[i])
            }
            append(1)
            let pm = sel(s)
            pm.catch(() => {})
            for (let i = 1; i <= 7; i++) {
                for (let j = 1; j <= 5; j++) {
                    await s.tick()
                    clock.advance(1000)
                    append(j < 5 ? i : i + 1)
                }
            }

            //第一個新檔載入後即回傳, 其餘於呼叫後才出現者不等待
            assert.equal(await stateOf(pm), 'resolved')
            assert.deepEqual(await pm, ['b1=1', 'n1=1', 'n2=1', 'n3=1', 'n4=1', 'n5=1'])
        })

        //genHeap, 建立取得仍被引用之字串與物件之記憶體量(位元組)之函數. 較大之檔讀成字串者置於heap之外, 故另計external; 其中之arrayBuffers為測試自己之Buffer, 予以扣除. 回收分多次完成, 且正則比對會留著最後一次比對之字串, 故先換掉該字串再重複回收數次
        let genHeap = () => {
            v8.setFlagsFromString('--expose-gc')
            let gc = vm.runInNewContext('gc')
            return async () => {
                for (let i = 0; i < 5; i++) {
                    /x/.test('x')
                    gc()
                    await new Promise((resolve) => setImmediate(resolve))
                }
                let { heapUsed, external, arrayBuffers } = process.memoryUsage()
                return heapUsed + external - arrayBuffers
            }
        }

        it('[R] should not make the content of a file not loaded yet be kept after the call', async function() {
            let heap = genHeap()
            let s = await mkLoaded({ 'src/b.csv': 'b1,1\n' })
            let size = 8000000

            //內容先備妥為Buffer: 以字串者於寫檔時才展開, 使量得之值固定多出一份內容
            let text = Buffer.from(`n1,1\n${'\n'.repeat(size)}`)
            let textNext = Buffer.concat([text, Buffer.from('\n')])
            let base = await heap()
            for (let i = 0; i < 4; i++) {

                //列舉後內容再有異動, 且已等待30秒, 故拒絕而該檔仍未載入
                busy('src/n.csv', text)
                let pm = sel(s)
                pm.catch(() => {})
                await s.tick(2)
                assert.equal(await stateOf(pm), 'pending')
                busy('src/n.csv', textNext)
                clock.advance(30000)
                await assert.rejects(pm, { message: msgSelect })
            }
            assert.equal(await heap() - base < size / 2, true)
        })

        it('[R] should not make the content of a file be kept once it is loaded, although the call still waits for another file', async function() {
            let heap = genHeap()
            let s = await mkLoaded({ 'src/b.csv': 'b1,1\n' })
            let size = 8000000
            let text = Buffer.from(`n1,1\n${'\n'.repeat(size)}`)
            let base = await heap()
            busy('src/n.csv', text)
            busy('src/x.csv', 'x1,1\n')
            let pm = sel(s)
            await s.tick(2)
            assert.equal(await heap() - base > size / 2, true)
            clock.advance(1000)
            busy('src/x.csv', 'x1,1\nx2,1\n')
            await s.tick(2)
            clock.advance(1000)
            await s.change('insert')
            await s.tick(2)
            assert.equal(await stateOf(pm), 'pending')
            assert.equal(await heap() - base < size / 2, true)
            clock.advance(2000)
            assert.deepEqual(await pm, ['b1=1', 'n1=1', 'x1=1', 'x2=1'])
        })

        it('[R] should not be deleted from the target of by-orm when they leave a file before it is first loaded', async function() {
            let s = await mkLoaded({ 'src/b.csv': 'b1,1\n' })
            let t = createTar([{ id: 'b1', v: '1' }, { id: 'n1', v: '1', note: 'x' }])
            await leaveBeforeLoad(s, () => syncByOrm(s.om, t.tar, { key: 'id' }))
            assert.deepEqual([t.calls.del, t.keys(), t.kp.get('n1')], [[], ['b1', 'n1', 'n2'], { id: 'n1', v: '1', note: 'x' }])
        })

        for (let isBefore of [false, true]) {
            it(`[R] should be in the result when they leave a file whose first reading failed ${isBefore ? 'before' : 'after'} the call, before it is loaded`, async function() {
                let s = await mkLoaded({ 'src/b.csv': 'b1,1\n', 'src/q.csv': 'q1,0\n' })
                file('src/n.csv', 'n1,1\nn2,1\nn2,1\n')
                if (isBefore) {
                    await assert.rejects(sel(s), { message: msgSelect })
                }
                busy('src/b.csv', 'b1,2\n')
                busy('src/q.csv', 'q1,1\n')
                let pm = sel(s)
                pm.catch(() => {})
                await s.error()
                await s.tick(2)
                clock.advance(1000)
                busy('src/q.csv', 'q1,2\n')
                await s.tick(2)
                clock.advance(1000)
                await s.change('save')
                await s.tick(2)
                assert.equal(await stateOf(pm), 'pending')

                //b.csv已確認; n.csv修正時n1已搬到b.csv, 由另一次呼叫載入
                busy('src/b.csv', 'b1,2\nn1,1\n')
                file('src/n.csv', 'n2,1\n')
                let pmNext = sel(s)
                await s.loaded('n2')
                await s.tick(2)
                assert.equal(await stateOf(pm), 'pending')
                clock.advance(1000)
                await s.change('save')
                await s.tick(2)
                assert.equal(await stateOf(pm), 'pending')
                clock.advance(1000)
                let rows = ['b1=2', 'n1=1', 'n2=1', 'q1=2']
                assert.deepEqual([await pm, await pmNext], [rows, rows])
            })
        }

        it('[R] should be in the result when they move, during the listing, from a file not loaded yet to a file already compared', async function() {
            let s = await mkLoaded({ 'src/b.csv': 'b1,1\n' })
            file('src/n.csv', 'n1,1\nn2,1\n')
            let compared = createDeferred()
            let isMoved = false
            patch(fs.promises, 'stat', (real) => async (p, ...args) => {
                if (isAt(p, 'src/n.csv') && !isMoved) {
                    await compared.pm
                    isMoved = true
                    file('src/b.csv', 'b1,1\nn1,1\n')
                    file('src/n.csv', 'n2,1\n')
                }
                let r = await real(p, ...args)
                if (isAt(p, 'src/b.csv')) {
                    compared.open()
                }
                return r
            })
            assert.deepEqual([await sel(s), isMoved], [['b1=1', 'n1=1', 'n2=1'], true])
        })

        it('[R] should be in the result when they move, during the second listing, from a file seen by the first one and then deleted', async function() {
            let s = await mkLoaded({ 'src/d1/b.csv': 'b1,1\n', 'src/c.csv': 'c1,1\n' })

            //c.csv已刪除, 故第一次列舉後重新列舉; n.csv為第一次列舉所見而從未載入
            fs.rmSync(`${fdRoot}/src/c.csv`)
            file('src/d2/n.csv', 'n1,1\n')
            let compared = createDeferred()
            let nums = { b: 0, d2: 0 }
            patch(fs.promises, 'stat', (real) => async (p, ...args) => {
                let r = await real(p, ...args)
                if (isAt(p, 'src/d1/b.csv')) {
                    nums.b++
                    if (nums.b === 2) {
                        compared.open()
                    }
                }
                return r
            })
            patch(fs.promises, 'readdir', (real) => async (p, ...args) => {
                if (isAt(p, 'src/d2')) {
                    nums.d2++
                    if (nums.d2 === 3) {
                        await compared.pm
                        file('src/d1/b.csv', 'b1,1\nn1,1\n')
                        fs.rmSync(`${fdRoot}/src/d2/n.csv`)
                    }
                }
                return real(p, ...args)
            })
            assert.deepEqual([await sel(s), nums.d2 > 3], [['b1=1', 'n1=1'], true])
        })

        it('[R] should be in the result when they move, after the call and before the listing, from a file not loaded yet to a file already loaded', async function() {
            aged()
            clock.freeze()
            mute()

            //order, 各檔轉換之先後; 前兩個停在轉換中, 至放行為止
            let order = []
            let gates = [createDeferred(), createDeferred()]
            let starts = [createDeferred(), createDeferred()]
            restores.push(() => gates.forEach((g) => g.open()))
            let converter = async (ltdt) => {
                let i = order.push(ltdt[0].id[0]) - 1
                if (i < 2) {
                    starts[i].open()
                    await gates[i].pm
                }
                return ltdt
            }
            let names = ['a', 'b', 'c']
            let s = mk(Object.fromEntries(names.map((v) => [`src/${v}.csv`, `${v}1,1\n${v}2,1\n`])), { converter }, { sub: 'src' })
            let pmFirst = sel(s)
            clock.advance(5000)
            await guard(starts[0].pm, 'the first file')

            //此次呼叫之核對排於其餘兩檔之載入之後, 其時各檔皆已載入
            let pm = sel(s)
            gates[0].open()
            await guard(starts[1].pm, 'the second file')
            let to = order[1]
            let from = names.find((v) => !order.includes(v))
            file(`src/${to}.csv`, `${to}1,1\n${to}2,1\n${from}2,1\n`)
            file(`src/${from}.csv`, `${from}1,1\n`)
            gates[1].open()
            let rows = names.flatMap((v) => [`${v}1=1`, `${v}2=1`])
            assert.deepEqual([await pm, await pmFirst], [rows, rows])
        })

        //drops: [名稱, c.csv原內容, c.csv新內容, c.csv之其餘有效列, c.csv之事件]. 前三者x1不再是c.csv之有效列, 而原始列皆未刪除; 末者原始列刪除, 而x1原就不是有效列
        let drops = [
            ['is filtered out', 'x1,1\nx2,1\n', 'x1,off\nx2,1\n', ['x2=1']],
            ['is filtered out while another row is added', 'x1,1\nx2,1\n', 'x1,off\nx2,1\nx3,1\n', ['x2=1', 'x3=1']],
            ['is given another key', 'k1,as:x1\nx2,1\n', 'k1,as:z1\nx2,1\n', ['x2=1', 'z1=1']],
            ['is deleted, which was filtered out', 'x1,off\nx2,1\n', 'x2,1\n', ['x2=1'], 'del'],
        ]
        for (let [name, before, after, rest, type = 'save'] of drops) {
            it(`[R] should be in the result when the row in the former file ${name} by the converter`, async function() {
                let converter = (ltdt) => {
                    return ltdt.filter(({ v }) => v !== 'off').map((dt) => dt.v.startsWith('as:') ? { id: dt.v.slice(3), v: '1' } : dt)
                }
                let s = await mkLoaded({ 'src/a.csv': 'a1,1\n', 'src/b.csv': 'b1,1\n', 'src/c.csv': before }, { converter })
                busy('src/a.csv', 'a1,2\n')
                let pm = sel(s)
                await s.tick(2)
                assert.equal(await stateOf(pm), 'pending')

                //b.csv、c.csv已確認; 其後x1加入b.csv(寫入中), c.csv隨即由另一次呼叫重讀
                clock.advance(1000)
                busy('src/b.csv', 'b1,1\nx1,1\n')
                file('src/c.csv', after)
                let pmNext = sel(s)
                await s.change(type)
                await s.tick(2)
                clock.advance(1000)
                await s.change('save')
                await s.tick(2)
                assert.equal(await stateOf(pm), 'pending')
                clock.advance(1000)
                let rows = ['a1=2', 'b1=1', 'x1=1', ...rest]
                assert.deepEqual([await pm, await pmNext], [rows, rows])
            })
        }

        it('[R] should be confirmed again 5 times at most while files are changed before their first loading', async function() {
            let s = await mkLoaded({ 'src/b.csv': 'b1,1\n' })

            //各新檔於列舉之後、首次讀取之前改寫(不是附加), 載入後又有下一個新檔
            let num = 0
            let isOn = true
            let isTouched = new Set()
            let next = () => {
                num++
                file(`src/n${num}.csv`, `n${num},1\n`)
            }
            patch(fs, 'statSync', (real) => (p, ...args) => {
                let fn = path.basename(String(p))
                if (isOn && fn.startsWith('n') && !isTouched.has(fn)) {
                    isTouched.add(fn)
                    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(',1', ',22'))
                }
                return real(p, ...args)
            })
            s.om.on('change', () => {
                if (isOn) {
                    next()
                }
            })
            next()
            await assert.rejects(sel(s), { message: msgSelect })

            //第一次確認加上重新確認5次, 各載入一檔
            assert.deepEqual([isTouched.size, num], [6, 7])
            isOn = false
            assert.deepEqual(await sel(s), ['b1=1', ...Array.from({ length: num }, (_, i) => `n${i + 1}=${isTouched.has(`n${i + 1}.csv`) ? 22 : 1}`)])
        })

        it('[R] should not be confirmed again when a file first loaded as it was listed is then changed without losing rows', async function() {
            let s = await mkLoaded({ 'src/b.csv': 'b1,1\n' })
            busy('src/b.csv', 'b1,2\n')
            file('src/n.csv', 'n1,1\n')

            //b.csv每次讀取後即再改寫, 故重新確認者須再等其寫完
            let v = 2
            s.om.on('change', (msg) => {
                if (msg.type === 'save') {
                    v++
                    busy('src/b.csv', `b1,${v}\n`)
                }
            })
            let pm = sel(s)
            await s.loaded('n1')
            await s.tick(2)
            clock.advance(1000)
            file('src/n.csv', 'n1,1\nn2,1\n')
            let pmNext = sel(s)
            await s.loaded('n2')
            await s.tick(2)
            assert.equal(await stateOf(pm), 'pending')
            clock.advance(1000)
            await s.change('save')
            await s.tick(2)
            assert.deepEqual([await stateOf(pm), await stateOf(pmNext)], ['resolved', 'resolved'])
            let rows = ['b1=2', 'n1=1', 'n2=1']
            assert.deepEqual([await pm, await pmNext, v], [rows, rows, 3])
        })

        it('[R] should be in the result when a file not loaded yet moves into a folder already listed', async function() {
            aged()
            let s = mk({ 'd1/a.csv': 'a1,1\n', 'd2/b.csv': 'b1,1\n' })
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            s.write('d2/x.csv', 'x1,1\n')

            //先列完d1才移動, 再列d2, 第一趟兩處皆看不到
            let isMoved = false
            let listed = createDeferred()
            patch(fs.promises, 'readdir', (real) => async (p, ...args) => {
                if (isAt(p, 'd2') && !isMoved) {
                    await listed.pm
                    isMoved = true
                    move('d2/x.csv', 'd1/x.csv')
                }
                let r = await real(p, ...args)
                if (isAt(p, 'd1')) {
                    listed.open()
                }
                return r
            })
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1', 'x1=1'])
            assert.equal(isMoved, true)
        })

        it('[R] should be in the result when a file not loaded yet moves to another folder and back during the listing', async function() {
            aged()
            let s = mk({ 'd1/a.csv': 'a1,1\n', 'd2/b.csv': 'b1,1\n' })
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            s.write('d2/x.csv', 'x1,1\n')

            //第一趟於列出x.csv後、取其狀態前移到已列完之d1, 第二趟於d2列完後、列d1之前移回, 兩趟皆未取得其狀態亦不見於第二趟
            let nums = { d1: 0, d2: 0 }
            let gates = { d1: createDeferred(), d2: createDeferred() }
            patch(fs.promises, 'readdir', (real) => async (p, ...args) => {
                let d = ['d1', 'd2'].find((v) => isAt(p, v))
                if (!d) {
                    return real(p, ...args)
                }
                nums[d]++
                if (d === 'd1' && nums.d1 === 2) {
                    await gates.d2.pm
                    move('d1/x.csv', 'd2/x.csv')
                }
                if (d === 'd2' && nums.d2 === 1) {
                    await gates.d1.pm
                }
                let r = await real(p, ...args)
                if (d === 'd2' && nums.d2 === 1) {
                    move('d2/x.csv', 'd1/x.csv')
                }
                if (d === 'd1' && nums.d1 === 1) {
                    gates.d1.open()
                }
                if (d === 'd2' && nums.d2 === 2) {
                    gates.d2.open()
                }
                return r
            })
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1', 'x1=1'])
            assert.deepEqual([nums.d1 > 2, nums.d2 > 2], [true, true])
        })

        it('[R] should be in the result when a file is renamed between the two listings', async function() {
            aged()
            let s = mk({ 'b.csv': 'b1,1\n' })
            assert.deepEqual(await sel(s), ['b1=1'])
            s.write('x.csv', 'x1,1\n')
            let num = 0
            patch(fs.promises, 'readdir', (real) => async (...args) => {
                num++
                if (num === 2) {
                    move('x.csv', 'y.csv')
                }
                return real(...args)
            })
            assert.deepEqual(await sel(s), ['b1=1', 'x1=1'])
        })

        it('[R] should not be removed when the whole folder is away during a part of the listing', async function() {
            aged()
            clock.freeze()
            mute()
            let s = mk({ 'src/a.csv': 'a1,1\n', 'src/b.csv': 'b1,1\n' }, {}, { sub: 'src' })
            let pmFirst = sel(s)
            clock.advance(5000)
            assert.deepEqual(await pmFirst, ['a1=1', 'b1=1'])

            //第一趟列完名稱即移走, 第二趟列舉失敗後移回
            let codes = []
            patch(fs.promises, 'readdir', (real) => async (...args) => {
                if (codes.length === 1) {
                    try {
                        return await real(...args)
                    }
                    catch (err) {
                        codes.push(err.code)
                        move('moved', 'src')
                        throw err
                    }
                }
                let r = await real(...args)
                if (codes.length === 0) {
                    codes.push('')
                    move('src', 'moved')
                }
                return r
            })
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            assert.deepEqual([codes, types(s)], [['', 'ENOENT'], ['insert', 'insert']])
        })

    })

    describe('the first scan', function() {

        it('[R] should be waited for 5 seconds at most, once for all calls', async function() {
            aged()
            clock.freeze()
            mute()
            let s = mk({ 'src/a.csv': 'a1,1\n' }, {}, { sub: 'src' })
            let pm = sel(s)
            clock.advance(4999)
            await s.tick(2)
            assert.equal(await stateOf(pm), 'pending')
            clock.advance(1)
            assert.deepEqual(await pm, ['a1=1'])
            s.write('src/a.csv', 'a1,2\n')
            assert.deepEqual(await sel(s), ['a1=2'])
            assert.equal(s.rec.events.some((e) => e.type === 'watch-ready'), false)
        })

    })

    describe('select() after clear()', function() {

        it('[R] should reject although every file is loaded', async function() {
            aged()
            let s = mk({ 'a.csv': 'a1,1\n' })
            assert.deepEqual(await sel(s), ['a1=1'])
            s.om.clear()
            await assert.rejects(sel(s), { message: msgCleared })
        })

        it('[R] should reject, not give a part of the rows, when it is cleared during the listing', async function() {
            aged()
            let s = mk({ 'a.csv': 'a1,1\n', 'b.csv': 'b1,1\n' })
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            patch(fs.promises, 'readdir', (real) => async (...args) => {
                let r = await real(...args)
                s.om.clear()
                return r
            })
            await assert.rejects(sel(s), { message: msgCleared })
        })

        for (let isCleared of [false, true]) {
            it(`[R] should ${isCleared ? 'not read' : 'read'} the files not loaded yet during the listing when it is ${isCleared ? '' : 'not '}cleared as the listing gets the state of the first one`, async function() {
                clock.freeze()
                let s = mk({ 'a.csv': 'a1,1\n', 'b.csv': 'b1,1\n', 'c.csv': 'c1,1\n' })
                await s.ready()
                let numRead = 0
                patch(fs, 'readFileSync', (real) => (p, ...args) => {
                    if (/\.csv$/.test(String(p))) {
                        numRead++
                    }
                    return real(p, ...args)
                })
                patch(fs.promises, 'stat', (real) => async (...args) => {
                    let r = await real(...args)
                    if (isCleared) {
                        s.om.clear()
                    }
                    return r
                })

                //第二趟列舉開始時, 第一趟已取得各檔之狀態
                let listed = createDeferred()
                let numDir = 0
                patch(fs.promises, 'readdir', (real) => async (...args) => {
                    numDir++
                    if (numDir === 2) {
                        listed.open()
                    }
                    return await real(...args)
                })
                let pm = sel(s)
                pm.catch(() => {})
                await guard(listed.pm, 'the second listing')
                assert.deepEqual([numRead, await stateOf(pm)], isCleared ? [0, 'rejected'] : [3, 'pending'])
            })
        }

        it('[R] should leave the target of by-orm as is when the syncer is cleared first and the source next', async function() {
            aged()
            let hold = createHold()
            hold.arm('b1')
            let s = mk({ 'a.csv': 'a1,1\n', 'b.csv': 'b1,1\n' }, { converter: hold.converter })
            let t = createTar([{ id: 'a1', v: '1' }, { id: 'b1', v: '1' }, { id: 'c1', v: '1' }])
            let gateCall = createGate()
            let pms = []
            let unhandled = []
            let onUnhandled = (err) => {
                unhandled.push(err)
            }
            process.on('unhandledRejection', onUnhandled)
            restores.push(() => process.off('unhandledRejection', onUnhandled))
            let ev = WDataSyncer('by-orm', {
                src: {
                    select: () => {
                        let pm = s.om.select()
                        pms.push(pm)
                        gateCall.hit()
                        return pm
                    },
                },
                tar: t.tar,
                key: 'id',
                timeInterval: 5,
            })
            ev.on('error', () => {})
            await gateCall.until(1, 'select')
            await hold.started('b1')
            ev.clear()
            s.om.clear()
            for (let pm of pms) {
                await assert.rejects(guard(pm, 'select()'), { message: msgCleared })
            }

            //其後該檔之轉換結束亦不寫入
            hold.open('b1')
            await new Promise((resolve) => setImmediate(resolve))
            assert.deepEqual([t.keys(), t.calls, unhandled], [['a1', 'b1', 'c1'], { select: 0, insert: [], save: [], del: [] }, []])
        })

    })

    describe('a listing that fails', function() {

        it('[R] should reject and remove nothing when a sub folder can not be listed, already at the first scan', async function() {
            aged()
            file('src/a.csv', 'a1,1\n')
            file('src/sub/b.csv', 'b1,1\n')
            let restore = patch(fs.promises, 'readdir', (real) => async (p, ...args) => {
                if (isAt(p, 'src/sub')) {
                    throw mkErr('EBUSY')
                }
                return real(p, ...args)
            })
            syncBuiltinESMExports()
            restores.push(syncBuiltinESMExports)
            let s = mk({}, {}, { sub: 'src' })
            await assert.rejects(sel(s), { message: msgSelect, code: 'EBUSY' })
            restore()
            syncBuiltinESMExports()
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
        })

        it('[R] should reject and remove nothing when the state of a file can not be read', async function() {
            aged()
            let s = mk({ 'a.csv': 'a1,1\n', 'b.csv': 'b1,1\n' })
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            let restore = patch(fs.promises, 'stat', (real) => async (p, ...args) => {
                if (isAt(p, 'b.csv')) {
                    throw mkErr('EACCES')
                }
                return real(p, ...args)
            })
            await assert.rejects(sel(s), { message: msgSelect, code: 'EACCES' })
            restore()
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            assert.deepEqual(types(s), ['insert', 'insert'])
        })

        it('[R] should reject when it is not known what the watched path is', async function() {
            aged()
            let s = mk({ 'src/a.csv': 'a1,1\n' }, {}, { sub: 'src' })
            assert.deepEqual(await sel(s), ['a1=1'])
            let restore = patch(fs, 'statSync', (real) => (p, ...args) => {
                if (isAt(p, 'src')) {
                    throw mkErr('EPERM')
                }
                return real(p, ...args)
            })
            await assert.rejects(sel(s), { message: msgSelect, code: 'EPERM' })
            restore()
            assert.deepEqual(await sel(s), ['a1=1'])
            assert.deepEqual(types(s), ['insert'])
        })

        it('[R] should reject and remove nothing while a sub folder has no permission', async function() {
            if (!isWin) {
                this.skip()
            }
            aged()
            let s = mk({ 'src/a.csv': 'a1,1\n', 'src/np/b.csv': 'b1,1\n' }, {}, { sub: 'src' })
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            let icacls = (...args) => {
                assert.equal(spawnSync('icacls', [path.resolve(fdRoot, 'src/np'), ...args], { windowsHide: true, stdio: 'ignore' }).status, 0)
            }
            icacls('/deny', `${process.env.USERNAME}:(RX)`)
            let restore = () => icacls('/remove:d', process.env.USERNAME)
            restores.push(restore)
            await assert.rejects(sel(s), { message: msgSelect, code: 'EPERM' })
            restore()
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            assert.deepEqual(types(s), ['insert', 'insert'])
        })

        it('[R] should reject and remove nothing while the target of a link is away', async function() {
            aged()
            file('src/a.csv', 'a1,1\n')
            file('real/b.csv', 'b1,1\n')
            link('real', 'src/lk')
            let s = mk({}, {}, { sub: 'src' })
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            move('real', 'off')
            await assert.rejects(sel(s), { message: msgSelect, code: 'ENOENT' })
            move('off', 'real')
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            assert.deepEqual(types(s), ['insert', 'insert'])
        })

    })

    describe('a file being written', function() {

        //appender, append為附加一列, insert為於檔首加入一列而改寫整份, 其修改時刻為時鐘之此刻(時鐘撥快後, 檔案系統所記者會成為較早之時刻); rows為期望之列
        let appender = (name) => {
            let n = 1
            let fp = `${fdRoot}/${name}`
            let put = (write) => {
                n++
                write(`a${n},1\n`)
                fs.utimesSync(fp, new Date(Date.now()), new Date(Date.now()))
            }
            return {
                append: () => put((line) => fs.appendFileSync(fp, line)),
                insert: () => put((line) => fs.writeFileSync(fp, line + fs.readFileSync(fp, 'utf8'))),
                rows: () => Array.from({ length: n }, (_, i) => `a${i + 1}=1`).sort(),
            }
        }

        it('[R] should be read at once when it was not changed lately', async function() {

            //時鐘停住, 若須觀察則永不讀取
            aged()
            clock.freeze()
            let s = mk({ 'a.csv': 'a1,1\n' })
            await s.change('insert')
            assert.deepEqual(await sel(s), ['a1=1'])
        })

        it('[R] should be read once by select() for its first loading when it was not changed lately', async function() {
            aged()
            clock.freeze()
            let num = 0
            patch(fs, 'readFileSync', (real) => (p, ...args) => {
                if (isAt(p, 'src/a.csv')) {
                    num++
                }
                return real(p, ...args)
            })

            //監看沒有開始(監看之初次取狀態扣住), 由select()首次載入
            file('src/b.csv', 'b1,1\n')
            mute()
            let s = mk({}, {}, { sub: 'src' })
            clock.advance(5000)
            file('src/a.csv', 'a1,1\n')
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            assert.equal(num, 1)
        })

        it('[R] should be read only after it has not changed for 2 seconds', async function() {
            clock.freeze()
            let s = mk({ 'a.csv': 'a1,1\n', 'b.csv': 'b1,1\n' })
            let w = appender('a.csv')
            let pm = sel(s)
            await s.ready()
            await s.tick(2)
            for (let i = 0; i < 3; i++) {
                clock.advance(1999)
                w.append()
                await s.tick(2)
                assert.deepEqual(s.changes().filter(([, ltdt]) => ltdt[0].id === 'a1'), [])
            }
            clock.advance(1999)
            await s.tick(2)
            assert.equal(await stateOf(pm), 'pending')
            assert.deepEqual(types(s), ['insert'])
            clock.advance(1)
            clock.advance(500)
            assert.deepEqual(await pm, [...w.rows(), 'b1=1'])
            assert.deepEqual([types(s), s.errors()], [['insert', 'insert'], []])
        })

        it('[R] should not be read while its content is still filled in without a change of size', async function() {
            clock.freeze()
            let s = mk({ 'a.csv': `a1,1\n${'\n'.repeat(5)}` })
            let pm = sel(s)
            await s.ready()
            await s.tick(2)
            clock.advance(1500)
            fs.writeFileSync(`${fdRoot}/a.csv`, 'a1,1\na2,1\n')
            await s.tick(2)
            clock.advance(1500)
            await s.tick(2)
            assert.deepEqual(s.changes(), [])
            clock.advance(500)
            assert.deepEqual(await pm, ['a1=1', 'a2=1'])
        })

        it('[R] should be watched for 2 seconds when its time is in the future', async function() {
            aged()
            clock.freeze()
            file('a.csv', 'a1,1\n')
            fs.utimesSync(`${fdRoot}/a.csv`, new Date(), new Date(Date.now() + 3600000))
            let s = mk({})
            let pm = sel(s)
            await s.ready()
            await s.tick(3)
            assert.deepEqual(s.changes(), [])
            clock.advance(2000)
            assert.deepEqual(await pm, ['a1=1'])
        })

        it('[R] should be waited for by select() when it was loaded before', async function() {
            clock.freeze()
            let s = mk({ 'a.csv': 'a1,1\n' })
            await s.ready()

            //初次掃描時剛寫入之檔, 監看者等其寫完才通知, 故由select()開始觀察, 其後才撥快時鐘
            let pmFirst = sel(s)
            await s.tick(2)
            clock.advance(2000)
            assert.deepEqual(await pmFirst, ['a1=1'])
            let w = appender('a.csv')
            w.append()
            let pm = sel(s)
            await s.tick(2)
            clock.advance(1000)
            w.append()
            await s.tick(2)
            assert.equal(await stateOf(pm), 'pending')
            clock.advance(2000)
            assert.deepEqual(await pm, w.rows())
            assert.deepEqual(s.changes(), [['insert', [{ id: 'a1', v: '1' }]], ['insert', [{ id: 'a2', v: '1' }, { id: 'a3', v: '1' }]]])
        })

        it('[R] should be read again when it is changed during the reading', async function() {
            aged()
            clock.freeze()
            let num = 0
            patch(fs, 'readFileSync', (real) => (p, ...args) => {
                let r = real(p, ...args)
                if (isAt(p, 'a.csv')) {
                    num++
                    if (num === 1) {
                        fs.appendFileSync(p, 'a2,1\n')
                    }
                }
                return r
            })
            let s = mk({ 'a.csv': 'a1,1\n' })
            let pm = sel(s)
            await s.ready()
            await s.tick(3)
            assert.deepEqual([num, s.changes()], [1, []])
            clock.advance(2000)
            assert.deepEqual(await pm, ['a1=1', 'a2=1'])
            assert.deepEqual([num, types(s)], [2, ['insert']])
        })

        it('[R] should be waited for 30 seconds at most by one call, and be served after the writing ends', async function() {
            clock.freeze()
            let s = mk({ 'a.csv': 'a1,1\n' })
            let w = appender('a.csv')
            let pm = sel(s)
            pm.catch(() => {})
            await s.ready()
            await s.tick(2)
            for (let i = 0; i < 29; i++) {
                clock.advance(1000)
                w.append()
                await s.tick()
            }
            await s.tick()
            assert.equal(await stateOf(pm), 'pending')
            clock.advance(1000)
            w.append()
            await assert.rejects(pm, { message: msgSelect })
            assert.deepEqual([s.changes(), s.errors()], [[], []])

            //其後之呼叫另計30秒, 不因該檔先前已寫入多時而隨即拒絕
            let pmNext = sel(s)
            await s.tick(2)
            assert.equal(await stateOf(pmNext), 'pending')
            clock.advance(2000)
            assert.deepEqual(await pmNext, w.rows())
        })

        it('[R] should be waited for 30 seconds at most by one call also when it is changed during every reading', async function() {
            aged()
            clock.freeze()
            let num = 0
            patch(fs, 'readFileSync', (real) => (p, ...args) => {
                let r = real(p, ...args)
                if (isAt(p, 'a.csv')) {
                    num++
                    fs.appendFileSync(p, `a${num + 1},1\n`)
                }
                return r
            })
            let s = mk({ 'a.csv': 'a1,1\n' })
            let pm = sel(s)
            pm.catch(() => {})
            await s.ready()
            await s.tick(3)
            for (let i = 0; i < 14; i++) {
                clock.advance(2000)
                await s.tick(3)
            }
            assert.deepEqual([num, await stateOf(pm)], [15, 'pending'])
            clock.advance(2000)
            await s.tick(3)
            assert.equal(await stateOf(pm), 'rejected')
            await assert.rejects(pm, { message: msgSelect })
        })

        it('[R] should not be waited for again when it is written again after being read', async function() {
            aged()
            let s = mk({ 'a.csv': 'a1,1\n' })
            assert.deepEqual(await sel(s), ['a1=1'])
            await s.ready()
            clock.freeze()
            let w = appender('a.csv')
            let rows = null
            s.om.on('change', () => {
                rows = w.rows()
                w.append()
            })
            w.append()
            let pm = sel(s)
            await s.tick(2)
            for (let i = 0; i < 4; i++) {
                clock.advance(5000)
                w.append()
                await s.tick()
            }
            clock.advance(5000)
            assert.deepEqual(await pm, ['a1=1', 'a2=1', 'a3=1', 'a4=1', 'a5=1', 'a6=1'])
            assert.deepEqual([rows.length, w.rows().length], [6, 7])
        })

        //firsts: [名稱, 是否須再確認一次, 首次載入前之異動, 對列舉時取內容之干擾]; 其內容於首次載入及其後每次載入後皆再附加一列
        //  onRead為第nth次讀取其內容時之干擾, onSecond為第二趟列舉開始時(第一趟已取得其狀態與內容)之異動
        let onRead = (act, nth = 1) => (w) => {
            let num = 0
            patch(fs, 'readFileSync', (real) => (p, ...args) => {
                if (isAt(p, 'a.csv')) {
                    num++
                    if (num === nth) {
                        return act(w, () => real(p, ...args))
                    }
                }
                return real(p, ...args)
            })
        }
        let onSecond = (act) => (w) => {
            let num = 0
            patch(fs.promises, 'readdir', (real) => async (...args) => {
                num++
                if (num === 2) {
                    act(w)
                }
                return await real(...args)
            })
        }
        let firsts = [
            ['not be confirmed again when it was only appended to before its first loading', false, (w) => w.append()],
            ['not be confirmed again when it was only appended to before its first loading, also if only the second listing has it', false, (w) => w.append(), () => {
                let num = 0
                patch(fs.promises, 'readdir', (real) => async (...args) => {
                    let ds = await real(...args)
                    num++
                    return num === 1 ? ds.filter((d) => d.name !== 'a.csv') : ds
                })
            }],
            ['not be confirmed again when it was only appended to before its first loading, also between the two listings, as the listing may take longer than the time between two writings', false, (w) => w.append(), onSecond((w) => w.append())],
            ['not be confirmed again when it was only appended to before its first loading, also right after the listing got its state', false, (w) => w.append(), (w) => {
                let num = 0
                patch(fs.promises, 'stat', (real) => async (...args) => {
                    let r = await real(...args)
                    num++
                    if (num === 1) {
                        w.append()
                    }
                    return r
                })
            }],
            ['be confirmed once more, not at every writing, when it was rewritten before its first loading', true, (w) => w.insert()],
            ['be confirmed once more, not at every writing, when it was rewritten between the two listings, although not after them', true, () => {}, onSecond((w) => w.insert())],
            ['be confirmed once more, not at every writing, when it was appended to between the two listings but could not be read after them', true, () => {}, (w) => {
                onSecond(() => w.append())(w)
                onRead(() => {
                    throw mkErr('EBUSY')
                }, 2)(w)
            }],
            ['be confirmed once more, not at every writing, when it was appended to before its first loading but could not be read at the listing', true, (w) => w.append(), onRead(() => {
                throw mkErr('EBUSY')
            })],
            ['be confirmed once more, not at every writing, when it was appended to before its first loading and also while it was read at the listing', true, (w) => w.append(), onRead((w, read) => {
                let r = read()
                w.append()
                return r
            })],
        ]
        for (let [name, isAgain, act, disturb = () => {}] of firsts) {
            it(`[R] should ${name}`, async function() {
                clock.freeze()
                let s = mk({ 'a.csv': 'a1,1\n' })
                let w = appender('a.csv')
                let loads = []
                s.om.on('change', () => {
                    loads.push(w.rows())
                    w.append()
                })
                disturb(w)
                let pm = sel(s)
                await s.ready()
                await s.tick(2)
                assert.deepEqual([loads, await stateOf(pm)], [[], 'pending'])
                clock.advance(1000)
                act(w)
                await s.tick(2)
                clock.advance(2000)
                await s.change('insert')
                await s.tick(2)
                assert.equal(await stateOf(pm), isAgain ? 'pending' : 'resolved')
                clock.advance(2000)
                assert.deepEqual(await pm, loads[isAgain ? 1 : 0])
            })
        }

        //parts: [名稱, 是否須再確認一次, 列舉當時之內容(位元組), 首次載入前寫成之內容]; 寫出器以緩衝分段寫出者, 段尾可在一個字元之中間
        let full = Buffer.from('a1,1\na2,水😀\na3,1\n')
        let half = full.subarray(0, full.indexOf('水') + 1)
        let half4 = full.subarray(0, full.indexOf('😀') + 3)
        let filled = (b) => Buffer.concat([b, Buffer.alloc(full.length - b.length)])
        let parts = [
            ['not be confirmed again when it ended in the middle of a character at the listing', false, half, full],
            ['not be confirmed again when it ended in the middle of a character of 4 bytes at the listing', false, half4, full],
            ['not be confirmed again when it had its full size at the listing and the rest of it is then filled in', false, filled(full.subarray(0, full.indexOf('a2'))), full],
            ['not be confirmed again when it had its full size at the listing, filled in up to the middle of a character', false, filled(half), full],
            ['not be confirmed again when it had its full size but nothing filled in at the listing', false, filled(full.subarray(0, 0)), full],
            ['be confirmed once more when it is changed in another way than by appending, and it ended in several bytes that are not of any character at the listing', true, Buffer.concat([Buffer.from('a1,1\na2,'), Buffer.from([0xFF, 0xFF])]), Buffer.from('a1,1\na2,2\n')],
            ['be confirmed once more when a row is gone before its first loading, and it ended in the middle of a character at the listing', true, half, full.subarray(full.indexOf('a2'))],
            ['be confirmed once more when a row is gone before its first loading, and it had its full size at the listing', true, filled(half), full.subarray(full.indexOf('a2'))],
            ['be confirmed once more when the last row is gone before its first loading, and it had its full size at the listing', true, filled(half), full.subarray(0, full.indexOf('a2'))],
        ]
        for (let [name, isAgain, before, after] of parts) {
            it(`[R] should ${name}`, async function() {
                clock.freeze()
                let s = mk({ 'a.csv': before })
                let put = (b) => {
                    file('a.csv', b)
                    fs.utimesSync(`${fdRoot}/a.csv`, new Date(Date.now()), new Date(Date.now()))
                }

                //每次載入後皆再附加一列, 故再確認者須再等其寫完
                let text = after
                let loads = []
                s.om.on('change', () => {
                    loads.push(text.toString().trimEnd().split('\n').map((line) => line.replace(',', '=')).sort())
                    text = Buffer.concat([text, Buffer.from(`z${loads.length},1\n`)])
                    put(text)
                })
                let pm = sel(s)
                await s.ready()
                await s.tick(2)
                assert.deepEqual([loads, await stateOf(pm)], [[], 'pending'])
                clock.advance(1000)
                put(after)
                await s.tick(2)
                clock.advance(2000)
                await s.change('insert')
                await s.tick(2)
                assert.equal(await stateOf(pm), isAgain ? 'pending' : 'resolved')
                clock.advance(2000)
                assert.deepEqual(await pm, loads[isAgain ? 1 : 0])
            })
        }

        for (let isChanged of [false, true]) {
            it(`[R] should not be confirmed again by either of two calls at the same time when it was only appended to before its first loading, and be read ${isChanged ? 'for each call as it was changed between them' : 'once for both calls'} at the listing`, async function() {
                clock.freeze()
                let num = 0
                patch(fs, 'readFileSync', (real) => (p, ...args) => {
                    if (isAt(p, 'a.csv')) {
                        num++
                    }
                    return real(p, ...args)
                })
                let s = mk({ 'a.csv': 'a1,1\n' })
                let w = appender('a.csv')
                let loads = []
                s.om.on('change', () => {
                    loads.push(w.rows())
                    w.append()
                })
                let pm = sel(s)
                await s.ready()
                await s.tick(2)
                if (isChanged) {
                    w.append()
                }
                let pmNext = sel(s)
                await s.tick(2)
                assert.deepEqual([num, loads, await stateOf(pm), await stateOf(pmNext)], [isChanged ? 2 : 1, [], 'pending', 'pending'])
                clock.advance(1000)
                w.append()
                await s.tick(2)
                clock.advance(2000)
                await s.change('insert')
                await s.tick(2)
                assert.deepEqual([await stateOf(pm), await stateOf(pmNext)], ['resolved', 'resolved'])
                assert.deepEqual([await pm, await pmNext], [loads[0], loads[0]])
            })
        }

        it('[R] should be waited for together with another file, each written for 20 seconds at the same time', async function() {
            aged()
            let s = mk({ 'a.csv': 'a1,1\n', 'b.csv': 'b1,1\n' })
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            await s.ready()
            clock.freeze()
            let texts = { 'a.csv': 'a1,1\n', 'b.csv': 'b1,1\n' }
            let n = 1
            let append = () => {
                n++
                for (let name of Object.keys(texts)) {
                    texts[name] += `${name[0]}${n},1\n`
                    file(name, texts[name])
                    fs.utimesSync(`${fdRoot}/${name}`, new Date(Date.now()), new Date(Date.now()))
                }
            }
            append()
            let pm = sel(s)
            pm.catch(() => {})
            for (let i = 0; i < 20; i++) {
                await s.tick()
                clock.advance(1000)
                append()
            }
            await s.tick(2)
            assert.equal(await stateOf(pm), 'pending')
            clock.advance(2000)
            assert.deepEqual(await pm, ['a', 'b'].flatMap((k) => Array.from({ length: n }, (_, i) => `${k}${i + 1}=1`)).sort())
        })

        it('[R] should be waited for 30 seconds at most for each file, not in total', async function() {
            aged()
            let s = mk({ 'a.csv': 'a1,1\na2,1\n', 'b.csv': 'b1,1\n' })
            assert.deepEqual(await sel(s), ['a1=1', 'a2=1', 'b1=1'])
            await s.ready()
            clock.freeze()
            let put = (name, text) => {
                file(name, text)
                fs.utimesSync(`${fdRoot}/${name}`, new Date(Date.now()), new Date(Date.now()))
            }

            //a.csv寫入20秒後少一列, 使已確認之b.csv須重新確認, 其時b.csv開始寫入20秒
            put('a.csv', 'a1,2\n')
            let pm = sel(s)
            pm.catch(() => {})
            for (let i = 0; i < 20; i++) {
                await s.tick()
                clock.advance(1000)
                put('a.csv', 'a1,2\n')
            }
            await s.tick()
            clock.advance(1000)
            put('b.csv', 'b1,2\n')
            await s.tick()
            clock.advance(1000)
            put('b.csv', 'b1,2\n')
            await s.change('del')
            for (let i = 0; i < 20; i++) {
                await s.tick()
                clock.advance(1000)
                put('b.csv', 'b1,2\n')
            }
            await s.tick(2)
            assert.equal(await stateOf(pm), 'pending')
            clock.advance(2000)
            assert.deepEqual(await pm, ['a1=2', 'b1=2'])
        })

        it('[R] should not make the time of a slow converter count when it is written again meanwhile', async function() {
            aged()
            let hold = createHold()
            let s = mk({ 'a.csv': 'a1,1\n', 'b.csv': 'b1,1\n' }, { converter: hold.converter })
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            await s.ready()
            clock.freeze()
            let w = appender('a.csv')
            w.append()
            let pm = sel(s)
            pm.catch(() => {})
            await s.tick(2)
            assert.equal(await stateOf(pm), 'pending')

            //a.csv觀察中時, b.csv之轉換開始(由另一次呼叫核對得知其異動)而占用佇列60秒, 其間a.csv寫完後又短暫寫入一次
            hold.arm('b1')
            s.write('b.csv', 'b1,2\n')
            let pmNext = sel(s)
            pmNext.catch(() => {})
            await hold.started('b1')
            clock.advance(2000)
            await s.tick(2)
            clock.advance(58000)
            w.append()
            await s.tick(2)
            hold.open('b1')
            await s.change('save')
            await s.tick(2)
            assert.equal(await stateOf(pm), 'pending')
            clock.advance(2000)
            assert.deepEqual([await pm, await pmNext], [1, 2].map(() => [...w.rows(), 'b1=2']))
        })

        it('[R] should still be watched while a slow converter of another file runs, and be read right after it when 2 seconds have passed since the last change', async function() {
            aged()
            let hold = createHold()
            let s = mk({ 'a.csv': 'a1,1\n', 'b.csv': 'b1,1\n' }, { converter: hold.converter })
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            await s.ready()
            clock.freeze()
            let w = appender('a.csv')
            w.append()
            let pm = sel(s)
            pm.catch(() => {})
            await s.tick(2)
            assert.equal(await stateOf(pm), 'pending')

            //b.csv之轉換占用佇列期間, a.csv又寫入一次, 其後滿2秒沒有異動
            hold.arm('b1')
            s.write('b.csv', 'b1,2\n')
            let pmNext = sel(s)
            pmNext.catch(() => {})
            await hold.started('b1')
            clock.advance(1000)
            w.append()
            await s.tick(2)
            clock.advance(2000)
            await s.tick(2)
            hold.open('b1')

            //時鐘停住, 若於輪到時才開始觀察則永不讀取
            assert.deepEqual([await pm, await pmNext], [1, 2].map(() => [...w.rows(), 'b1=2']))
        })

        it('[R] should not wait for a file that appears after the listing', async function() {
            aged()
            let s = mk({ 'a.csv': 'a1,1\n' })
            assert.deepEqual(await sel(s), ['a1=1'])
            await s.ready()
            clock.freeze()
            let w = appender('a.csv')
            w.append()
            let pm = sel(s)
            await s.tick(2)
            clock.advance(1999)
            file('n.csv', 'n1,1\n')
            fs.utimesSync(`${fdRoot}/n.csv`, new Date(Date.now()), new Date(Date.now()))
            await s.tick(2)
            assert.equal(await stateOf(pm), 'pending')

            //a.csv於此時已滿2秒而讀, n.csv尚未滿2秒
            clock.advance(500)
            assert.deepEqual(await pm, w.rows())
        })

        it('[R] should not make a slow converter count as writing', async function() {
            clock.freeze()
            let hold = createHold()
            hold.arm('a1')
            hold.arm('b1')
            let s = mk({ 'a.csv': 'a1,1\n', 'b.csv': 'b1,1\n' }, { converter: hold.converter })
            let pm = sel(s)
            pm.catch(() => {})
            await s.ready()
            await s.tick(2)
            clock.advance(2000)
            let { id } = await hold.startedAny()

            //一檔停在轉換, 另一檔已寫完而於佇列內等候
            clock.advance(60000)
            await s.tick(3)
            assert.equal(await stateOf(pm), 'pending')
            hold.open(id)
            hold.open(id === 'a1' ? 'b1' : 'a1')
            assert.deepEqual(await pm, ['a1=1', 'b1=1'])
        })

        it('[R] should be watched once, no matter how many calls wait for it', async function() {
            clock.freeze()
            let s = mk({ 'a.csv': 'a1,1\n' })
            let pms = Array.from({ length: 20 }, () => sel(s))
            await s.ready()
            await s.tick(2)
            let num = 0
            patch(fs, 'statSync', (real) => (p, ...args) => {
                if (isAt(p, 'a.csv')) {
                    num++
                }
                return real(p, ...args)
            })
            clock.advance(499)
            await s.tick(2)
            assert.equal(num, 0)
            clock.advance(1)
            await s.tick(2)
            assert.equal(num, 1)
            clock.advance(1500)
            assert.deepEqual(await Promise.all(pms), pms.map(() => ['a1=1']))
            assert.deepEqual(types(s), ['insert'])
        })

        it('[R] should be skipped under a name ending in ~, and be loaded once it is renamed', async function() {
            aged()
            let s = mk({ 'a.csv~': 'a1,1\n' })
            assert.deepEqual(await sel(s), [])
            fs.appendFileSync(`${fdRoot}/a.csv~`, 'a2,1\n')
            assert.deepEqual(await sel(s), [])
            move('a.csv~', 'a.csv')
            assert.deepEqual(await sel(s), ['a1=1', 'a2=1'])
            assert.deepEqual([types(s), s.errors()], [['insert'], []])
        })

        it('[R] should be loaded when it is added, deleted and added again before its turn', async function() {
            aged()
            let hold = createHold()
            let s = mk({ 'h.csv': 'h1,1\n' }, { converter: hold.converter })
            await s.change('insert')
            await s.ready()
            hold.arm('h1')
            s.write('h.csv', 'h1,2\n')
            await hold.started('h1')
            let emit = (kind) => s.rec.next((e) => e.type === 'watch-emit' && e.kind === kind && path.basename(e.fp) === 'a.csv', `${kind} a.csv`)
            s.write('a.csv', 'a1,1\n')
            await emit('add')
            fs.rmSync(`${fdRoot}/a.csv`)
            await emit('unlink')
            s.write('a.csv', 'a1,2\n')
            await emit('add')
            hold.open('h1')
            await s.loaded('a1')
            s.write('z.csv', 'z1,1\n')
            await s.loaded('z1')
            assert.deepEqual(s.changes().filter(([, ltdt]) => ltdt[0].id === 'a1'), [['insert', [{ id: 'a1', v: '2' }]]])
        })

    })

    describe('a file that can not be read', function() {

        //deny, 使讀取name失敗, 錯誤碼依code()而定, 為null者照常讀取; 回傳各次嘗試之時刻
        let deny = (name, code) => {
            let ts = []
            patch(fs, 'readFileSync', (real) => (p, ...args) => {
                if (isAt(p, name)) {
                    ts.push(performance.now())
                    if (code()) {
                        throw mkErr(code())
                    }
                }
                return real(p, ...args)
            })
            return ts
        }

        it('[R] should be tried again at intervals of 1 second at least, and be reported once for the same reason', async function() {
            aged()
            clock.freeze()
            let code = 'EBUSY'
            let ts = deny('a.csv', () => code)
            let s = mk({ 'a.csv': 'a1,1\n' })
            let { err, info } = await s.error()
            assert.deepEqual([err.message, err.code, info], ['failed to read csv file', 'EBUSY', { op: 'readInsert', fn: 'a.csv' }])
            await s.tick(3)
            assert.equal(ts.length, 1)
            for (let i = 0; i < 3; i++) {
                clock.advance(999)
                await s.tick(2)
                assert.equal(ts.length, i + 1)
                clock.advance(1)
                await s.tick(2)
                assert.equal(ts.length, i + 2)
            }
            assert.equal(s.errors().length, 1)

            //原因改變者再通報
            code = 'EACCES'
            clock.advance(1000)
            assert.equal((await s.error()).err.code, 'EACCES')

            //放開後不需呼叫select()即收斂, 成功後再失敗者再通報
            code = null
            clock.advance(1000)
            assert.deepEqual((await s.change('insert')).msg.ltdt, [{ id: 'a1', v: '1' }])
            code = 'EACCES'
            s.write('a.csv', 'a1,2\n')
            await assert.rejects(sel(s), { message: msgSelect })
            assert.deepEqual(s.errors().map((e) => [e.err.code, e.info.op]), [['EBUSY', 'readInsert'], ['EACCES', 'readInsert'], ['EACCES', 'readSave']])
            code = null
            clock.advance(1000)
            assert.deepEqual((await s.change('save')).msg.ltdt, [{ id: 'a1', v: '2' }])
        })

        it('[R] should make select() reject at once, and be tried again by the next call', async function() {
            aged()
            clock.freeze()
            let code = 'EBUSY'
            let ts = deny('a.csv', () => code)
            let s = mk({ 'a.csv': 'a1,1\n', 'b.csv': 'b1,1\n' })
            await s.error()
            await assert.rejects(sel(s), { message: msgSelect })
            assert.equal(ts.length, 2)
            code = null
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            assert.equal(s.errors().length, 1)
        })

        it('[R] should be tried again when the state of it can not be read', async function() {
            aged()
            let restore = patch(fs, 'statSync', (real) => (p, ...args) => {
                if (isAt(p, 'a.csv')) {
                    throw mkErr('EPERM')
                }
                return real(p, ...args)
            })
            let s = mk({ 'a.csv': 'a1,1\n' })
            let { err } = await s.error()
            assert.deepEqual([err.message, err.code], ['failed to read csv file', 'EPERM'])
            restore()
            clock.advance(1000)
            assert.deepEqual((await s.change('insert')).msg.ltdt, [{ id: 'a1', v: '1' }])
        })

        it('[R] should be loaded after another program lets go of it, without calling select()', async function() {
            if (!isWin) {
                this.skip()
            }
            aged()
            file('a.csv', 'a1,1\n')
            let fd = fs.openSync(`${fdRoot}/a.csv`, fs.constants.O_RDONLY | 0x10000000)
            let close = () => {
                if (fd !== null) {
                    fs.closeSync(fd)
                    fd = null
                }
            }
            restores.push(close)
            let s = mk({})
            assert.equal((await s.error()).err.message, 'failed to read csv file')
            await assert.rejects(sel(s), { message: msgSelect })
            clock.advance(1000)
            await s.tick(2)
            close()
            clock.advance(1000)
            assert.deepEqual((await s.change('insert')).msg.ltdt, [{ id: 'a1', v: '1' }])
            assert.equal(s.errors().length, 1)
        })

        it('[R] should not be tried again by itself when its content is bad, and be reported again only after it changes', async function() {
            aged()
            let ts = deny('a.csv', () => null)
            let s = mk({ 'a.csv': 'a1,1\na1,2\n' })
            await s.error()
            clock.advance(5000)
            await s.tick(3)
            assert.equal(ts.length, 1)
            await assert.rejects(sel(s), { message: msgSelect })
            await assert.rejects(sel(s), { message: msgSelect })
            assert.deepEqual([ts.length, s.errors().length], [3, 1])
            s.write('a.csv', 'a1,3\na1,4\n')
            await assert.rejects(sel(s), { message: msgSelect })
            assert.equal(s.errors().length, 2)
        })

        it('[R] should be read once by one call when its content is bad and is changed to another bad one after every reading', async function() {
            aged()
            let ts = deny('a.csv', () => null)
            let s = mk({ 'a.csv': 'a1,1\n', 'b.csv': 'b1,1\n' })
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            s.om.on('error', (e, { fn }) => {
                s.write(fn, `k1,${s.errors().length}\nk1,x\n`)
            })
            let num = ts.length
            s.write('a.csv', 'k1,0\nk1,x\n')

            //曾載入成功者回上一份有效內容, 未曾載入成功者拒絕
            assert.deepEqual(await sel(s), ['a1=1', 'b1=1'])
            assert.deepEqual([ts.length - num, s.errors().length], [1, 1])
            s.write('c.csv', 'k1,0\nk1,x\n')
            await assert.rejects(sel(s), { message: msgSelect })
            assert.deepEqual([ts.length - num, s.errors().length], [2, 3])
        })

    })

})
