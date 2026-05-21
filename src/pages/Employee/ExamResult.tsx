import { useState, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useAuthStore } from '@/store/authStore'
import { dataService } from '@/services/dataService'
import { useNavigate, useParams, useLocation } from 'react-router-dom'
import { CheckCircle, XCircle, AlertTriangle } from 'lucide-react'
import { getExam as getExamApi, getQuestions as getQuestionsApi } from '@/services/examApi'
import { getCourse as getCourseApi } from '@/services/courseApi'
import { normalizeCorrectAnswer, normalizeQuestionFromApi } from '@/utils/questionNormalize'

function readCourseLearningFromResultState(state: unknown): string | null {
  if (!state || typeof state !== 'object') return null
  const s = state as Record<string, unknown>
  if (s.fromCourseLearning !== true) return null
  const cid = String(s.courseId || '').trim()
  return cid || null
}

/** 按得分比例选出最高的一次；同分取较新完成时间 */
function pickBestAttempt(results: any[]): any | null {
  if (!Array.isArray(results) || results.length === 0) return null
  return results.reduce((best, r) => {
    const br = (Number(best.score) || 0) / (Number(best.totalScore) || 1)
    const rr = (Number(r.score) || 0) / (Number(r.totalScore) || 1)
    if (rr > br) return r
    if (rr < br) return best
    const ts = (x: any) => new Date(x.completedAt).getTime()
    return ts(r) >= ts(best) ? r : best
  })
}

/** 本场是否达到及格线：按得分率与「满分参考」上的及格线比较，避免各次 totalScore 与当前试卷不一致时误判 */
function attemptMeetsPass(attempt: any, passScore: number, referenceFullScore: number): boolean {
  const sc = Number(attempt?.score) || 0
  const ts = Number(attempt?.totalScore) || 0
  const ref = Math.max(1e-9, Number(referenceFullScore) || 0)
  const line = Number(passScore) || 0
  if (ts > 0 && ref > 0) {
    return sc / ts >= line / ref
  }
  return sc >= line
}

export default function ExamResult() {
  const { examId } = useParams<{ examId: string }>()
  const { user } = useAuthStore()
  const navigate = useNavigate()
  const location = useLocation()
  const courseLearningCourseId = readCourseLearningFromResultState(location.state)
  const returnToCourseList =
    (location.state as { returnToCourseList?: boolean } | undefined)?.returnToCourseList === true

  const navigateBackFromResult = () => {
    if (returnToCourseList) {
      navigate('/employee/courses', { replace: true, state: {} })
      return
    }
    if (courseLearningCourseId) {
      navigate(`/employee/learning/${courseLearningCourseId}`, { replace: true, state: {} })
    } else {
      navigate('/employee/exams')
    }
  }
  const [exam, setExam] = useState<any>(null)
  const [questions, setQuestions] = useState<any[]>([])
  const [myResults, setMyResults] = useState<any[]>([])
  /** 答题详情与上方统计所依据的场次；合格时默认最高分场次，可点击记录切换 */
  const [selectedResultId, setSelectedResultId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (examId && user?.id) {
      void loadExamData()
    }
    // location.key：从考试页返回结果页、重新考试后回到本页时重新拉取全部历史记录
  }, [examId, user?.id, location.key])

  const loadExamData = async () => {
    setLoading(true)
    try {
      const eid = Number(examId)
      if (!Number.isInteger(eid) || eid < 1) {
        alert('考试不存在或暂无题目')
        navigateBackFromResult()
        return
      }
      const foundExam = await getExamApi(eid)
      const foundQuestions = await getQuestionsApi(eid)

      if (foundExam && foundQuestions.length > 0) {
        let courseTitle = foundExam.courseTitle
        const courseIdNum = Number(foundExam.courseId)
        if (Number.isInteger(courseIdNum) && courseIdNum >= 1) {
          const c = await getCourseApi(courseIdNum)
          courseTitle = c?.title || courseTitle
        }
        setExam({ ...foundExam, courseTitle })
        setQuestions((foundQuestions || []).map((q: any) => normalizeQuestionFromApi(q)))

        const userResults = (await dataService.getMyExamResultsAsync()).filter(r => String(r.examId) === String(examId))
        const ordered = [...userResults].sort(
          (a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime(),
        )
        setMyResults(ordered)
        if (ordered.length > 0) {
          const defaultTotal = (foundQuestions?.length || 0) * 10
          const ps = foundExam.passScore ?? defaultTotal * 0.6
          const best = pickBestAttempt(ordered)
          const qualifiedByBest = best != null && attemptMeetsPass(best, ps, defaultTotal)
          const initial = qualifiedByBest ? best : ordered[0]
          setSelectedResultId(String(initial.id))
        } else {
          setSelectedResultId(null)
        }
      } else {
        alert('考试不存在或暂无题目')
        navigateBackFromResult()
      }
    } catch (error) {
      console.error('加载考试数据失败:', error)
      alert('加载考试数据失败')
      navigateBackFromResult()
    } finally {
      setLoading(false)
    }
  }

  if (loading) {
    return (
      <div className="text-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600 mx-auto"></div>
        <p className="text-gray-600 mt-4">加载考试结果中...</p>
      </div>
    )
  }

  if (!exam || myResults.length === 0 || selectedResultId == null) {
    return (
      <div className="text-center py-12">
        <AlertTriangle className="h-12 w-12 text-yellow-500 mx-auto mb-4" />
        <h2 className="text-2xl font-bold text-gray-900 mb-2">暂无考试结果</h2>
        <p className="text-gray-600">您还没有参加过这个考试</p>
        <div className="mt-6">
          <Button onClick={() => navigateBackFromResult()}>
            {returnToCourseList ? '返回课程列表' : courseLearningCourseId ? '返回课时列表' : '返回考试列表'}
          </Button>
        </div>
      </div>
    )
  }

  const totalQuestions = questions.length
  const referenceTotalScore = totalQuestions * 10
  const passScore = exam.passScore ?? referenceTotalScore * 0.6
  const selectedResult =
    myResults.find((r) => String(r.id) === String(selectedResultId)) ?? myResults[0]
  const bestAttempt = pickBestAttempt(myResults)
  const qualifiedByBestScore =
    bestAttempt != null && attemptMeetsPass(bestAttempt, passScore, referenceTotalScore)
  const latestAttempt = myResults[0]
  const selectedTotal = Number(selectedResult.totalScore) || referenceTotalScore || 1
  const selectedScore = Number(selectedResult.score) || 0
  const selectedIdx = myResults.findIndex((x) => String(x.id) === String(selectedResultId))
  const selectedNth = selectedIdx >= 0 ? myResults.length - selectedIdx : null

  return (
    <div className="space-y-6">
      {/* 考试结果概览 */}
      <Card>
        <CardHeader>
          <div className="flex justify-between items-center gap-4 flex-wrap">
            <div>
              <CardTitle className="flex items-center gap-3">
                {qualifiedByBestScore ? (
                  <CheckCircle className="h-8 w-8 text-green-600" />
                ) : (
                  <XCircle className="h-8 w-8 text-red-600" />
                )}
                {exam.title}
              </CardTitle>
              <CardDescription>{exam.courseTitle}</CardDescription>
              <p className="text-sm text-gray-600 mt-2">
                合格判定以<strong>历史最高分</strong>为准（≥ {passScore} 分）
                {bestAttempt && (
                  <>
                    ：最高 {Number(bestAttempt.score) || 0}/{Number(bestAttempt.totalScore) || selectedTotal}
                  </>
                )}
              </p>
            </div>
            <div className="text-right">
              <div className="text-3xl font-bold text-indigo-600">
                {bestAttempt ? `${Number(bestAttempt.score) || 0}/${Number(bestAttempt.totalScore) || selectedTotal}` : '—'}
              </div>
              <div className="text-sm text-gray-600">
                {qualifiedByBestScore ? '考试通过（按最高分）' : '考试未通过（按最高分）'}
              </div>
              {latestAttempt && bestAttempt && String(latestAttempt.id) !== String(bestAttempt.id) && (
                <div className="text-xs text-gray-500 mt-1">
                  最近一次：{Number(latestAttempt.score) || 0}/{Number(latestAttempt.totalScore) || selectedTotal}
                </div>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-gray-600 mb-3">
            下方统计为当前选中的考试场次（点击「考试记录」中的某一行可切换）。
          </p>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="bg-blue-50 p-4 rounded-lg text-blue-900">
              <h4 className="font-semibold">正确题数</h4>
              <p className="text-2xl">
                {totalQuestions === 0 ? 0 : Math.round((selectedScore / selectedTotal) * totalQuestions)}/{totalQuestions}
              </p>
            </div>
            <div className="bg-green-50 p-4 rounded-lg">
              <h4 className="font-semibold text-green-900">正确率</h4>
              <p className="text-green-800 text-2xl">
                {((selectedScore / selectedTotal) * 100).toFixed(1)}%
              </p>
            </div>
            <div className="bg-purple-50 p-4 rounded-lg">
              <h4 className="font-semibold text-purple-900">考试时间</h4>
              <p className="text-purple-800">
                {new Date(selectedResult.completedAt).toLocaleString()}
              </p>
            </div>
            <div className="bg-orange-50 p-4 rounded-lg">
              <h4 className="font-semibold text-orange-900">及格分数</h4>
              <p className="text-orange-800">
                {passScore} 分
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 历次考试记录 */}
      <Card>
        <CardHeader>
          <CardTitle>考试记录</CardTitle>
          <CardDescription>每次得分与是否达到及格线；合格判定以列表中的最高分为准。</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto rounded-lg border border-gray-200">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-gray-50 text-left text-gray-700">
                  <th className="px-3 py-2 font-medium">场次</th>
                  <th className="px-3 py-2 font-medium">完成时间</th>
                  <th className="px-3 py-2 font-medium">得分</th>
                  <th className="px-3 py-2 font-medium">满分</th>
                  <th className="px-3 py-2 font-medium">本场是否合格</th>
                </tr>
              </thead>
              <tbody>
                {myResults.map((r, idx) => {
                  const nth = myResults.length - idx
                  const rowTotal = Number(r.totalScore) || referenceTotalScore || 1
                  const rowScore = Number(r.score) || 0
                  const rowOk = attemptMeetsPass(r, passScore, referenceTotalScore)
                  const isBest = bestAttempt != null && String(r.id) === String(bestAttempt.id)
                  const selected = String(r.id) === String(selectedResultId)
                  return (
                    <tr
                      key={String(r.id)}
                      onClick={() => setSelectedResultId(String(r.id))}
                      className={`border-t border-gray-100 cursor-pointer transition-colors ${
                        selected ? 'bg-indigo-50' : 'hover:bg-gray-50'
                      }`}
                    >
                      <td className="px-3 py-2">
                        第 {nth} 次
                        {isBest && (
                          <span className="ml-2 text-xs font-medium text-indigo-600">（最高分）</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-gray-700">{new Date(r.completedAt).toLocaleString()}</td>
                      <td className="px-3 py-2 font-medium">{rowScore}</td>
                      <td className="px-3 py-2 text-gray-600">{rowTotal}</td>
                      <td className="px-3 py-2">
                        {rowOk ? (
                          <span className="text-green-700 font-medium">合格</span>
                        ) : (
                          <span className="text-red-700 font-medium">不合格</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* 答题详情：历史最高分达到及格线后可查看；可切换场次 */}
      <Card>
        <CardHeader>
          <CardTitle>答题详情</CardTitle>
          <CardDescription>
            {qualifiedByBestScore
              ? selectedNth != null
                ? `展示第 ${selectedNth} 次考试的作答（点击上表切换场次）。`
                : '展示当前选中场次的作答（点击上表切换场次）。'
              : '您的历史最高分尚未达到及格线，无法查看答案。达到后可查看各场答题详情。'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!qualifiedByBestScore ? (
            <div className="text-center py-8 text-amber-700 bg-amber-50 rounded-lg border border-amber-200">
              <AlertTriangle className="h-10 w-10 mx-auto mb-2 text-amber-600" />
              <p className="font-medium">历史最高分未达及格线，无法查看答案。</p>
              <p className="text-sm mt-1">请重新考试，使最高分达到 {passScore} 分及以上后再查看。</p>
            </div>
          ) : (
            <div className="space-y-6">
              {questions.map((question, index) => {
                const userAnswer = selectedResult.answers?.[question.id]
                const correctAnswer = question.correctAnswer
                const isCorrect = checkAnswer(question, userAnswer, correctAnswer)

                return (
                  <div key={question.id} className="border rounded-lg p-4">
                    <div className="flex justify-between items-start mb-3">
                      <div className="flex-1">
                        <h4 className="font-semibold">
                          {index + 1}. {question.content}
                        </h4>
                        <p className="text-sm text-gray-600 mt-1">
                          {question.type === 'single' ? '单选题' : 
                           question.type === 'multiple' ? '多选题' : '判断题'}
                        </p>
                      </div>
                      <div className="flex items-center space-x-2">
                        {isCorrect ? (
                          <CheckCircle className="h-5 w-5 text-green-600" />
                        ) : (
                          <XCircle className="h-5 w-5 text-red-600" />
                        )}
                        <span className="text-sm font-medium">
                          {isCorrect ? '正确' : '错误'}
                        </span>
                      </div>
                    </div>

                    {/* 用户答案 */}
                    <div className="mb-3">
                      <p className="text-sm font-medium text-gray-700 mb-2">您的答案:</p>
                      <div className="bg-gray-50 p-3 rounded">
                        {formatAnswer(question, userAnswer)}
                      </div>
                    </div>

                    {/* 正确答案 */}
                    <div>
                      <p className="text-sm font-medium text-gray-700 mb-2">正确答案:</p>
                      <div className="bg-green-50 p-3 rounded">
                        {formatAnswer(question, correctAnswer)}
                      </div>
                    </div>

                    {/* 选项列表 */}
                    {question.type !== 'true_false' && (
                      <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-2">
                        {question.options.map((option: string, optionIndex: number) => {
                          const optionKey = String.fromCharCode(65 + optionIndex)
                          const isCorrectOption = Array.isArray(correctAnswer) 
                            ? correctAnswer.includes(optionKey)
                            : correctAnswer === optionKey
                          const isUserOption = Array.isArray(userAnswer)
                            ? userAnswer.includes(optionKey)
                            : userAnswer === optionKey

                          return (
                            <div 
                              key={optionIndex}
                              className={`p-2 rounded border ${
                                isCorrectOption 
                                  ? 'border-green-500 bg-green-50' 
                                  : isUserOption 
                                  ? 'border-red-500 bg-red-50' 
                                  : 'border-gray-200'
                              }`}
                            >
                              <span className="font-mono text-sm">{optionKey}.</span>
                              <span className="ml-2 text-sm">{option}</span>
                              {isCorrectOption && (
                                <span className="ml-2 text-xs text-green-600">✓</span>
                              )}
                              {isUserOption && !isCorrectOption && (
                                <span className="ml-2 text-xs text-red-600">✗</span>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <div className={`flex ${courseLearningCourseId || returnToCourseList ? 'justify-start' : 'justify-between'}`}>
        <Button variant="outline" onClick={() => navigateBackFromResult()}>
          {returnToCourseList ? '返回课程列表' : courseLearningCourseId ? '返回课时列表' : '返回考试列表'}
        </Button>
        <div className="flex gap-2">
          <Button
            className="bg-orange-600 hover:bg-orange-700"
            onClick={() =>
              navigate(`/employee/exams/${examId}`, {
                state:
                  courseLearningCourseId && exam?.lessonId != null && String(exam.lessonId).trim()
                    ? {
                        fromCourseLearning: true as const,
                        courseId: courseLearningCourseId,
                        lessonId: String(exam.lessonId),
                        ...(returnToCourseList ? { returnToCourseList: true as const } : {}),
                      }
                    : undefined,
              })
            }
          >
            重新考试
          </Button>
        </div>
      </div>
    </div>
  )
}

// 辅助函数：检查答案是否正确
function checkAnswer(question: any, userAnswer: any, correctAnswer: any): boolean {
  const norm = (v: unknown) => String(v ?? '').trim().toUpperCase().charAt(0)
  const ca = normalizeCorrectAnswer(question.type, correctAnswer)
  if (question.type === 'single') {
    return norm(userAnswer) !== '' && norm(userAnswer) === norm(ca)
  }
  if (question.type === 'multiple') {
    const ua = (Array.isArray(userAnswer) ? userAnswer : []).map(norm).filter(Boolean)
    const cArr = Array.isArray(ca) ? ca : []
    const cs = new Set(cArr.map(norm).filter(Boolean))
    const us = new Set(ua)
    return cs.size > 0 && us.size === cs.size && [...cs].every((c) => us.has(c))
  }
  if (question.type === 'true_false') {
    return norm(userAnswer) !== '' && norm(userAnswer) === norm(ca)
  }
  return false
}

// 辅助函数：格式化答案显示
function formatAnswer(question: any, answer: any): string {
  if (question.type === 'single') {
    return answer || '未作答'
  } else if (question.type === 'multiple') {
    if (!Array.isArray(answer) || answer.length === 0) return '未作答'
    return answer.join(', ')
  } else if (question.type === 'true_false') {
    return answer === 'A' ? '正确' : answer === 'B' ? '错误' : '未作答'
  }
  return '未知题型'
}