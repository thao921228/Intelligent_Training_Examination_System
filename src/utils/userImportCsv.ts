import { parseCsvLine } from '@/utils/csvParse'

export interface UserImportRow {
  employeeId: string
  name: string
  email: string
  jobTitle: string
  center: string
  department: string
  subDepartment: string
}

/**
 * 解析用户导入 CSV：
 * - 新模板：工号,姓名,邮箱,职位,中心,部门,子部门
 * - 旧模板：工号,邮箱,中心,部门（姓名为工号）
 */
export function parseUserImportCsv(text: string): UserImportRow[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim())
  const out: UserImportRow[] = []
  for (const line of lines) {
    const parts = parseCsvLine(line)
    if (parts.length < 2) continue
    const c0 = parts[0].replace(/^\ufeff/, '').trim()
    const p1 = parts[1] || ''
    const p2 = parts[2] || ''
    // 跳过标题行
    if (c0 === '工号' && (p1 === '姓名' || p1 === '邮箱')) continue


    // 旧版：工号,邮箱,中心,部门 — 第二列为邮箱
    if (p1.includes('@') && parts.length <= 4) {
      out.push({
        employeeId: parts[0],
        name: parts[0],
        email: p1,
        jobTitle: '',
        center: parts[2] || '',
        department: parts[3] || '',
        subDepartment: '',
      })
      continue
    }

    // 新版：第二列为姓名，第三列为邮箱
    if (p2.includes('@')) {
      while (parts.length < 7) parts.push('')
      out.push({
        employeeId: parts[0],
        name: p1,
        email: p2,
        jobTitle: parts[3] || '',
        center: parts[4] || '',
        department: parts[5] || '',
        subDepartment: parts[6] || '',
      })
    }
  }
  return out
}
