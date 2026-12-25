//exitInRound.mjs: 由測試以子行程執行, 於一輪同步之處理途中結束行程(模擬行程中斷)
//  引數: <模式 by-1to1 | by-nto1> <根資料夾>, 其下之src為來源、self為目標、hash為快取; 以離開碼9結束於:
//  by-1to1 第2個檔案寫出之後、其回呼返回之前; by-nto1 全部檔案寫出之後、funProc返回之前
import fs from 'fs'
import syncBy1To1 from '../../src/syncBy1To1.mjs'
import syncByNTo1 from '../../src/syncByNTo1.mjs'
import { listFiles } from './syncFixture.mjs'


let [, , mode, fdRoot] = process.argv
let n = 0
let copy = (name) => fs.copyFileSync(`${fdRoot}/src/${name}`, `${fdRoot}/self/${name}`)

fs.mkdirSync(`${fdRoot}/self`, { recursive: true })
let run = mode === 'by-1to1' ? syncBy1To1 : syncByNTo1
await run({
    fdSrcStorage: `${fdRoot}/src`,
    fdSelfStorage: `${fdRoot}/self`,
    fdFromStorageTempHash: `${fdRoot}/hash`,
    funGetVfpsSrc: async () => listFiles(`${fdRoot}/src`),
    funProc: async (v) => {
        if (mode === 'by-1to1') {
            copy(v.fn)
            n++
            if (n < 2) {
                return
            }
        }
        else {
            v.add.forEach((u) => copy(u.id))
        }
        process.exit(9)
    },
})
