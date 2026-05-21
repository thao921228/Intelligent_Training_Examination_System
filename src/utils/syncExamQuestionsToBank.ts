import type { Question } from '@/types/exam'
import { getQuestionBankQuestions, updateQuestionBank } from '@/services/questionBankApi'

export function questionIdentityKey(q: Partial<Question>): string {
  return [
    q.type || '',
    (q.content || '').trim(),
    Array.isArray(q.options) ? q.options.map(x => (x || '').trim()).join('|') : '',
    Array.isArray(q.correctAnswer) ? q.correctAnswer.join(',') : String(q.correctAnswer || ''),
    q.difficulty || 'medium',
  ].join('::')
}

/** 将考试题目合并进题库并去重，返回带 sourceBankId / sourceBankQuestionId 的题目列表 */
export async function syncQuestionsToBankAndMapSources(bankId: string, examQuestions: Question[]): Promise<Question[]> {
  const oldQs = await getQuestionBankQuestions(bankId)
  const merged = [...oldQs, ...examQuestions]
  const dedup = new Map<string, Question>()
  for (const q of merged) dedup.set(questionIdentityKey(q), q)
  const mergedDeduped = Array.from(dedup.values())
  await updateQuestionBank(bankId, { questions: mergedDeduped as any })
  const latestBankQs = await getQuestionBankQuestions(bankId)
  const latestMap = new Map<string, Question>()
  for (const q of latestBankQs) {
    latestMap.set(questionIdentityKey(q), q)
  }
  return examQuestions.map(q => {
    const matched = latestMap.get(questionIdentityKey(q))
    if (!matched) return q
    return {
      ...q,
      sourceBankId: bankId,
      sourceBankQuestionId: matched.id,
    }
  })
}
