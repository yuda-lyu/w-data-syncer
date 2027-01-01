import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { spawnSync } from 'child_process'
import { genPathFixer } from '../src/_absPath.mjs'
import { readTree } from './tools/syncFixture.mjs'


//相對路徑於呼叫當時定案(R-PATH-ABS-01, README〈相對路徑〉): 呼叫或建立之後切換工作目錄者, 讀寫仍在甲夾, 乙夾之同名項目逐位不變
//  工作目錄為整個行程共用, 故各案以子行程(tools/chdirCase.mjs)執行
describe('sync-path-at-call', function() {

    let fdRoot = path.resolve('./test/_tmp/sync-path-at-call')
    let fpCase = path.resolve('./test/tools/chdirCase.mjs')
    let isWin = process.platform === 'win32'

    //links, 各案建立之目錄連結, 清除夾具前先拆除連結本身
    let links = []
    let clean = () => {
        for (let fp of links) {
            fs.rmSync(fp, { force: true })
        }
        links = []
        fs.rmSync(fdRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }
    beforeEach(clean)
    afterEach(clean)

    //mk, 建立甲、乙兩夾: 子資料夾與檔名相同而內容不同
    let mk = (sub = 'x') => {
        let A = path.join(fdRoot, sub, 'A')
        let B = path.join(fdRoot, sub, 'B')
        let put = (fd, kp) => {
            for (let [fn, text] of Object.entries(kp)) {
                fs.mkdirSync(path.dirname(path.join(fd, fn)), { recursive: true })
                fs.writeFileSync(path.join(fd, fn), text)
            }
        }
        put(A, { 'src/a.txt': 'A1', 'src/b.txt': 'B1', 'src/c.txt': 'C1', 'csv/a.csv': '1,A\n' })
        put(B, {
            'src/a.txt': 'XA',
            'src/b.txt': 'XB',
            'src/c.txt': 'XC',
            'csv/a.csv': '2,B\n',
            'self/a.txt': 'XA',
            'self/b.txt': 'XB',
            'hash/hash.json': '[]',
            'hists/20000101000000/a.txt': 'XA',
            'states/20000101000000': '',
            'temp/a.txt': 'XA',
            'store/keep.txt': 'XK',
            'shash/hash.json': '[]',
        })
        return { A, B }
    }

    //run, 執行一案: 乙夾須逐位不變; 切換與否、相對或絕對皆得同一結果者由各案比對. 一案約1至2秒, 子行程逾30秒者(如不斷重讀而停不下來)即終止並失敗
    let run = (name, { A, B }, { form = 'rel', move = true } = {}) => {
        let pre = readTree(B)
        let c = spawnSync(process.execPath, [fpCase, name, A, move ? B : '', form], { cwd: fdRoot, encoding: 'utf8', windowsHide: true, timeout: 30000 })
        assert.equal(c.status, 0, c.stderr)
        let out = JSON.parse(c.stdout.trim().split('\n').pop())
        if (!name.startsWith('syncer-two')) {
            assert.deepEqual(readTree(B), pre)
        }
        return out
    }

    //chkGiven, 交給使用端函數之路徑: 皆指向甲夾; 工作目錄未變時為使用端所給之寫法, 已切換者為絕對路徑
    let chkGiven = ({ given }, A, form = 'rel') => {
        for (let { kind, p, at, moved } of given) {
            assert.ok(at.startsWith(A + path.sep), `${kind}: ${at}`)
            if (moved || form === 'abs') {
                assert.ok(path.isAbsolute(p), `${kind}: ${p}`)
            }
            else {
                assert.ok(p.startsWith('./'), `${kind}: ${p}`)
            }
        }
    }

    //text, 某夾第一層之檔名(不分大小寫)與內容; 只改大小寫者, 目標檔之名稱依檔案系統而異
    let text = (fd) => fs.readdirSync(fd).sort().map((n) => `${n.toLowerCase()}=${fs.readFileSync(path.join(fd, n), 'utf8')}`).join()

    describe('the path functions', function() {

        it('should fix the working directory at the call, and give back the given path only while it is unchanged', function() {
            let orig = process.cwd()
            let other = path.join(fdRoot, 'other')
            fs.mkdirSync(other, { recursive: true })
            process.chdir(fdRoot)
            try {
                let at = path.join(process.cwd(), 'd')
                let { abs, given } = genPathFixer()
                assert.deepEqual([path.normalize(abs('./d')), given('./d')], [at, './d'])
                process.chdir(other)
                assert.deepEqual([path.normalize(abs('./d')), path.normalize(given('./d')), given(at)], [at, at, at])
                process.chdir(fdRoot)
                assert.equal(given('./d'), './d')
            }
            finally {
                process.chdir(orig)
            }
        })

        it('should keep the path as it is when the working directory cannot be read at the call, even if it can be read later', function() {
            let orig = process.cwd()
            let gone = path.join(fdRoot, 'gone')
            let cwdOf = process.cwd
            let fixer
            fs.mkdirSync(gone, { recursive: true })
            try {
                if (isWin) { //使用中之工作目錄刪不掉, 以替身使其取不到
                    process.cwd = () => {
                        throw new Error('ENOENT')
                    }
                }
                else {
                    process.chdir(gone)
                    fs.rmdirSync(gone)
                }
                fixer = genPathFixer()
                assert.deepEqual([fixer.abs('./d'), fixer.given('./d')], ['./d', './d'])
            }
            finally {
                process.cwd = cwdOf
                process.chdir(orig)
            }
            assert.deepEqual([fixer.abs('./d'), fixer.given('./d'), fixer.abs(orig)], ['./d', './d', orig])
        })

    })

    //ways, 對照: 不切換、給絕對路徑者, 結果皆與切換者相同
    let ways = [
        ['a relative path and another working directory afterwards', { form: 'rel', move: true }],
        ['a relative path and the same working directory', { form: 'rel', move: false }],
        ['an absolute path and another working directory afterwards', { form: 'abs', move: true }],
    ]

    for (let [label, way] of ways) {

        describe(label, function() {

            it('syncBy1To1: should finish the round in the folders given at the call', function() {
                let c = mk()
                let out = run('1to1', c, way)
                assert.equal(out.r, false)
                assert.deepEqual(out.errs, [])
                assert.equal(text(path.join(c.A, 'self')), 'a.txt=A2,c.txt=C1')
                assert.deepEqual(JSON.parse(fs.readFileSync(path.join(c.A, 'hash/hash.json'), 'utf8')).map((v) => v.id).sort(), ['C.txt', 'a.txt'])
                chkGiven(out, c.A, way.form)
                assert.deepEqual([...new Set(out.given.map((v) => v.kind))].sort(), ['add', 'modify', 'remove'])

                //紀錄維持使用端所給之寫法, 不因切換而改變
                let at = (p) => way.form === 'abs' ? path.join(c.A, p) : `./${p}`
                let norm = (fp) => way.form === 'abs' ? path.normalize(fp) : fp
                assert.ok(out.logs.length > 0)
                for (let fp of out.logs.flat().filter((v) => v !== '')) {
                    assert.ok(['src', 'self'].some((fd) => norm(fp).startsWith(at(fd))), fp)
                }
            })

            it('syncByNTo1: should finish the round in the folders given at the call', function() {
                let c = mk()
                let out = run('nto1', c, way)
                assert.equal(out.r, false)
                assert.deepEqual(out.errs, [])
                assert.deepEqual(out.picks, [['C.txt', 'a.txt', 'b.txt,c.txt']])
                assert.deepEqual(JSON.parse(fs.readFileSync(path.join(c.A, 'hash/hash.json'), 'utf8')).map((v) => v.id).sort(), ['C.txt', 'a.txt'])
            })

            it('syncByBuffer: should finish the round in the folders given at the call', function() {
                let c = mk()
                let out = run('buffer', c, way)
                assert.deepEqual([out.r, out.errs], [true, []])
                assert.equal(text(path.join(c.A, 'store')), 'a.txt=A2')
                assert.equal(text(path.join(c.A, 'temp')), 'a.txt=A2')
                assert.deepEqual([fs.readdirSync(path.join(c.A, 'hists')).length, fs.readdirSync(path.join(c.A, 'shash')).length], [1, 1])
                chkGiven(out, c.A, way.form)
                assert.deepEqual(out.given.map((v) => v.kind), ['before', 'get', 'after', 'sync', 'sync'])
            })

            it('WDataSyncer: should run every round in the folders given at creation', function() {
                let c = mk('1to1')
                let out = run('syncer-1to1', c, way)
                assert.deepEqual([out.r, out.errs], [[], []])
                assert.equal(text(path.join(c.A, 'self')), 'a.txt=A2,c.txt=C1')
                chkGiven(out, c.A, way.form)

                c = mk('nto1')
                out = run('syncer-nto1', c, way)
                assert.deepEqual([out.r, out.errs], [[], []])
                assert.deepEqual(out.picks, [['a.txt,b.txt,c.txt', '', ''], ['C.txt', 'a.txt', 'b.txt,c.txt']])

                c = mk('buffer')
                out = run('syncer-buffer', c, way)
                assert.deepEqual([out.r, out.errs], [[], []])
                assert.equal(text(path.join(c.A, 'store')), 'a.txt=A2')
                chkGiven(out, c.A, way.form)
            })

        })

    }

    describe('linked folders and state folders', function() {

        it('WDataSyncer: should resolve a linked folder from the working directory at creation', function() {
            let c = mk()
            fs.mkdirSync(path.join(c.A, 'real'))
            fs.symlinkSync(path.join(c.A, 'real'), path.join(c.A, 'self'), 'junction')
            links.push(path.join(c.A, 'self'))
            let out = run('syncer-link', c)
            assert.deepEqual([out.r, out.errs], [[], []])
            assert.equal(text(path.join(c.A, 'real')), 'a.txt=A1,b.txt=B1,c.txt=C1')
            chkGiven(out, c.A)
        })

        it('WDataSyncer: should find folders overlapping through a link after the working directory changed', function() {
            let c = mk()
            fs.mkdirSync(path.join(c.A, 'hash'))
            fs.symlinkSync(path.join(c.A, 'hash'), path.join(c.A, 'self'), 'junction')
            links.push(path.join(c.A, 'self'))
            let out = run('syncer-link', c)
            assert.equal(out.r.length, 1)
            assert.ok(out.r[0].startsWith('invalid opt.fdSrcStorage, opt.fdFromStorageTempHash, opt.fdSelfStorage: '), out.r[0])
            assert.deepEqual([out.given, fs.readdirSync(path.join(c.A, 'hash'))], [[], []])
        })

        it('WDataSyncer: should find the folders of by-buffer overlapping through a link, and leave the storage as is, after the working directory changed', function() {
            let c = mk()
            fs.mkdirSync(path.join(c.A, 'store'))
            fs.writeFileSync(path.join(c.A, 'store/keep.txt'), 'K')
            fs.symlinkSync(path.join(c.A, 'store'), path.join(c.A, 'temp'), 'junction')
            links.push(path.join(c.A, 'temp'))
            let out = run('syncer-link-buffer', c)
            assert.equal(out.r.length, 1)
            assert.ok(/^invalid opt\..*opt\.fdFromStorageTemp, opt\.fdFromStorage, .*: must not be the same or contain one another$/.test(out.r[0]), out.r[0])
            assert.deepEqual([out.given, text(path.join(c.A, 'store'))], [[], 'keep.txt=K'])
        })

        it('WDataSyncer: should let two syncers use state folders of the same spelling in different working directories', function() {
            let c = mk()
            let out = run('syncer-two', c)
            assert.deepEqual([out.r, out.errs], [[[], []], []])
            for (let fd of [c.A, c.B]) {
                assert.deepEqual(JSON.parse(fs.readFileSync(path.join(fd, 'hash/hash.json'), 'utf8')).map((v) => v.id).sort(), ['a.txt', 'b.txt', 'c.txt'])
            }
        })

        it('WDataSyncer: should let two syncers of by-buffer use folders of the same spelling in different working directories', function() {
            let c = mk()
            let out = run('syncer-two-buffer', c)
            assert.deepEqual([out.r, out.errs], [[[], []], []])
            assert.deepEqual([c.A, c.B].map((fd) => text(path.join(fd, 'store'))), ['a.txt=A1', 'a.txt=A1'])
        })

    })

    //CSV之各案須等檔案停止變動, 一案約5秒, 排在最後
    describe('WDataSourceFromCsv should keep reading the folder given at creation', function() {
        for (let [label, way] of ways) {
            it(`with ${label}`, function() {
                let c = mk()
                assert.deepEqual(run('csv', c, way).r, ['1:A', '1:A2'])
            })
        }
    })

})
