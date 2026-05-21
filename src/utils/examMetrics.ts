import type { Question } from '@/types/exam'

/** 从题目列表推导题型数量、题型默认分值（未写分值的题 fallback）、试卷总分 */
export function deriveExamMetricsFromQuestions(
  qs: Question[],
  fallbackScores: { single: number; multiple: number; trueFalse: number }
) {
  const questionTypes = { single: 0, multiple: 0, trueFalse: 0 }
  const maxScoreByType = { single: 0, multiple: 0, trueFalse: 0 }
  let totalPoints = 0
  for (const q of qs) {
    const t = q.type
    if (t === 'single') questionTypes.single++
    else if (t === 'multiple') questionTypes.multiple++
    else if (t === 'true_false') questionTypes.trueFalse++
    else continue
    const def = t === 'single' ? fallbackScores.single : t === 'multiple' ? fallbackScores.multiple : fallbackScores.trueFalse
    const pts = typeof q.score === 'number' && Number.isFinite(q.score) && q.score >= 0 ? q.score : def
    totalPoints += pts
    if (t === 'single') maxScoreByType.single = Math.max(maxScoreByType.single, pts)
    if (t === 'multiple') maxScoreByType.multiple = Math.max(maxScoreByType.multiple, pts)
    if (t === 'true_false') maxScoreByType.trueFalse = Math.max(maxScoreByType.trueFalse, pts)
  }
  const scoresPerType = {
    single: questionTypes.single > 0 ? Math.max(fallbackScores.single, maxScoreByType.single) : fallbackScores.single,
    multiple: questionTypes.multiple > 0 ? Math.max(fallbackScores.multiple, maxScoreByType.multiple) : fallbackScores.multiple,
    trueFalse: questionTypes.trueFalse > 0 ? Math.max(fallbackScores.trueFalse, maxScoreByType.trueFalse) : fallbackScores.trueFalse,
  }
  return { questionTypes, scoresPerType, totalPoints }
}

export function getDefaultPassScoreFromTotal(total: number) {
  if (total <= 0) return 0
  return Math.min(total, Math.max(1, Math.round(total * 0.6)))
}
