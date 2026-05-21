/**
 * 与后端 questions.correct_answer_json 对齐：单选/判断应为 "A"|"B"|… 字符串，
 * 历史或导入数据可能是 ["A"] 等，需规范化后才能在 Select 中回显、判分才能命中。
 */
export function normalizeCorrectAnswer(
  type: string | undefined,
  raw: unknown
): string | string[] {
  const t = type || 'single'
  if (t === 'multiple') {
    if (Array.isArray(raw)) {
      return raw
        .map((x) => String(x).trim().toUpperCase())
        .filter((s) => s.length > 0)
        .map((s) => s.charAt(0))
    }
    if (typeof raw === 'string' && raw.trim()) {
      return raw
        .split(/[,，\s]+/)
        .map((s) => s.trim().toUpperCase())
        .filter((s) => s.length > 0)
        .map((s) => s.charAt(0))
    }
    return []
  }
  if (Array.isArray(raw)) {
    if (raw.length === 0) return ''
    const first = String(raw[0]).trim().toUpperCase()
    if (!first) return ''
    return /^[A-Z]$/.test(first) ? first : first.charAt(0)
  }
  if (raw == null || raw === '') return ''
  const s = String(raw).trim().toUpperCase()
  if (!s) return ''
  return /^[A-Z]$/.test(s) ? s : s.charAt(0)
}

export function normalizeQuestionFromApi(q: any): any {
  if (!q || typeof q !== 'object') return q
  const type = q.type || 'single'
  return {
    ...q,
    options: Array.isArray(q.options) ? q.options : [],
    correctAnswer: normalizeCorrectAnswer(type, q.correctAnswer),
  }
}

/** Select 的 value 必须是 string；空串用 undefined 避免 Radix 警告 */
export function selectValueForCorrectAnswer(type: string | undefined, raw: unknown): string | undefined {
  const ca = normalizeCorrectAnswer(type || 'single', raw)
  if (type === 'multiple') return undefined
  const s = typeof ca === 'string' ? ca : ''
  return s || undefined
}
