import type { Question } from '@/types/exam'
import { normalizeCorrectAnswer } from '@/utils/questionNormalize'

export function questionTypeLabel(t: string): string {
  switch (t) {
    case 'single':
      return '单选题'
    case 'multiple':
      return '多选题'
    case 'true_false':
      return '判断题'
    case 'short_answer':
      return '简答题'
    default:
      return t
  }
}

/** 展示用：正确答案（单选/多选仅显示选项字母；题干下已列出选项文本） */
export function formatAnswerLine(q: Question): string {
  const ca = normalizeCorrectAnswer(q.type, q.correctAnswer)
  if (q.type === 'short_answer') {
    return typeof ca === 'string' ? ca : Array.isArray(ca) ? String(ca[0] ?? '') : String(ca)
  }
  if (q.type === 'true_false') {
    const v = typeof ca === 'string' ? ca : ''
    if (v === 'A') return '正确'
    if (v === 'B') return '错误'
    return v || '—'
  }
  if (q.type === 'multiple' && Array.isArray(ca)) {
    return ca.map(letter => String(letter).trim().toUpperCase().charAt(0)).filter(Boolean).join('、')
  }
  if (typeof ca === 'string' && ca && /^[A-Z]$/i.test(ca.trim())) {
    return ca.trim().toUpperCase().charAt(0)
  }
  return typeof ca === 'string' ? ca : Array.isArray(ca) ? ca.join('、') : '—'
}
