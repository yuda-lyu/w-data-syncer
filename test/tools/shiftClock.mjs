//shiftClock.mjs: 可撥快與停住之時鐘, 供測試以檔案時刻與經過時間判定之行為(WDataSourceFromCsv之寫入中之檔、重試間隔、等待上限), 不以實際等待驗證
//  createClock(ms): 自建立起Date.now與performance.now皆為真實時間加上位移ms, advance(v)再撥快v毫秒, freeze()停住(其後只因advance而前進), restore()還原; 計時器(setTimeout、setInterval)與檔案之時刻不受影響
//  撥快後才取狀態之檔, 其時刻相對於此時鐘即為較早之時刻; 停住後才寫入之檔, 其時刻則在未來
let createClock = (ms = 0) => {
    let realDate = Date.now
    let realPerf = performance.now.bind(performance)
    let base = null
    Date.now = () => (base === null ? realDate() : base.date) + ms
    performance.now = () => (base === null ? realPerf() : base.perf) + ms
    return {
        advance: (v) => {
            ms += v
        },
        freeze: () => {
            base = { date: realDate(), perf: Math.floor(realPerf()) } //取整數, 使advance之差不受浮點誤差影響
        },
        restore: () => {
            Date.now = realDate
            delete performance.now
        },
    }
}


export { createClock }
