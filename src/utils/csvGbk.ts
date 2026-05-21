/**
 * 浏览器端导出 CSV。
 * 说明：为避免打包 Node 依赖（iconv-lite/stream），统一改为 UTF-8 BOM 导出，
 * Windows Excel 可直接识别。函数名保持不变以兼容现有调用。
 */

export function downloadCsvGbk(filename: string, contentUtf8: string): void {
  const contentWithBom = '\uFEFF' + contentUtf8
  const blob = new Blob([contentWithBom], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

/** 读取用户上传的 CSV（UTF-8 / UTF-8 BOM / GBK） */
export async function readCsvFileAsUtf8(file: File): Promise<string> {
  const buf = await file.arrayBuffer()
  const u8 = new Uint8Array(buf)
  if (u8.length >= 3 && u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(u8.slice(3))
  }
  const asUtf8 = new TextDecoder('utf-8').decode(u8)
  const first = (asUtf8.split(/\r?\n/).find((l) => l.trim()) || '').trim()
  if (/工号/.test(first) && /姓名/.test(first) && /邮箱/.test(first)) {
    return asUtf8
  }
  // 浏览器支持 gb18030/gbk 时，优先按中文编码解码；失败则回退 utf-8
  try {
    return new TextDecoder('gb18030').decode(u8)
  } catch {
    return asUtf8
  }
}
