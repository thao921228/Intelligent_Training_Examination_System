/** 解析一行 CSV（支持双引号转义） */
export function parseCsvLine(line: string): string[] {
  const result: string[] = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"'
        i++
        continue
      }
      inQuotes = !inQuotes
      continue
    }
    if (c === ',' && !inQuotes) {
      result.push(cur.trim())
      cur = ''
      continue
    }
    cur += c
  }
  result.push(cur.trim())
  return result
}
