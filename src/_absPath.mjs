import fsGetAbsPath from 'wsemi/src/fsGetAbsPath.mjs'


//本檔為套件內部共用(不對外匯出, 不屬公開函數): 使用端所給之相對路徑於呼叫當時定案, 其後切換工作目錄者不影響結果(R-PATH-ABS-01)


/**
 * 記下呼叫當時之工作目錄，供其後轉換同一批路徑。轉換經wsemi之fsGetAbsPath，工作目錄取不到者(如已被刪除)一律交回原字串
 * @private
 * @returns {Object} 回傳{ abs, given }，abs(fp)為絕對路徑，供套件自己存取檔案；given(fp)為交給使用端函數之路徑，工作目錄未變者維持原寫法，已切換者改為絕對路徑(原寫法已指到他處)
 */
function genPathFixer() {
    let cwd = fsGetAbsPath('.') //取不到者得'.'
    let abs = (fp) => cwd === '.' ? fp : fsGetAbsPath(fp, { cwd })
    let given = (fp) => fsGetAbsPath('.') === cwd ? fp : abs(fp)
    return { abs, given }
}


export { genPathFixer }
