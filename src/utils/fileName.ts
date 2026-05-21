/**
 * 按上传位置为文件名添加后缀（在扩展名前）
 * 知识库、课时、考试使用不同后缀，便于区分来源
 */
export const UPLOAD_LOCATION_SUFFIX = {
  knowledge: '知识库',
  lesson: '课时',
  exam: '考试',
} as const

export type UploadLocation = keyof typeof UPLOAD_LOCATION_SUFFIX

/** 为文件名添加位置后缀，如 报告.pdf -> 报告_知识库.pdf */
export function addLocationSuffix(filename: string, location: UploadLocation): string {
  const suffix = '_' + UPLOAD_LOCATION_SUFFIX[location]
  const lastDot = filename.lastIndexOf('.')
  if (lastDot <= 0) return filename + suffix
  const base = filename.slice(0, lastDot)
  const ext = filename.slice(lastDot)
  return base + suffix + ext
}

/**
 * 在已有名称列表中确保唯一：若重名则追加 (1)、(2)...
 * 比较时忽略大小写
 */
export function ensureUniqueName(nameWithSuffix: string, existingNames: string[]): string {
  const lowerSet = new Set(existingNames.map((n) => n.toLowerCase()))
  if (!lowerSet.has(nameWithSuffix.toLowerCase())) return nameWithSuffix
  const lastDot = nameWithSuffix.lastIndexOf('.')
  const base = lastDot > 0 ? nameWithSuffix.slice(0, lastDot) : nameWithSuffix
  const ext = lastDot > 0 ? nameWithSuffix.slice(lastDot) : ''
  let n = 1
  while (lowerSet.has((base + `(${n})` + ext).toLowerCase())) n++
  return base + `(${n})` + ext
}

/** 提示重名并让用户确认，返回是否继续上传（继续则使用 uniqueName） */
export function confirmDuplicateName(uniqueName: string): boolean {
  return window.confirm(`存在重名文件。是否继续上传？继续将保存为：${uniqueName}`)
}
