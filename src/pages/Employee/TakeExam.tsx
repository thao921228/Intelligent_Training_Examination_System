import { useState, useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useAuthStore } from '@/store/authStore'
import { dataService } from '@/services/dataService'
import { useNavigate, useParams, useLocation } from 'react-router-dom'
import { Clock, CheckCircle, XCircle, Bookmark } from 'lucide-react'
import { getExam as getExamApi, getQuestions as getQuestionsApi } from '@/services/examApi'
import { getCourse as getCourseApi } from '@/services/courseApi'
import { normalizeCorrectAnswer, normalizeQuestionFromApi } from '@/utils/questionNormalize'

/** 提交后展示的分数与是否合格 */
type SubmitResult = { score: number; totalScore: number; passed: boolean }

function readCourseLearningReturn(state: unknown): { courseId: string; lessonId: string } | null {
  if (!state || typeof state !== 'object') return null
  const s = state as Record<string, unknown>
  if (s.fromCourseLearning !== true) return null
  const courseId = String(s.courseId || '').trim()
  const lessonId = String(s.lessonId || '').trim()
  if (!courseId || !lessonId) return null
  return { courseId, lessonId }
}

export default function TakeExam() {
  const { examId } = useParams<{ examId: string }>()
  const { user } = useAuthStore()
  const navigate = useNavigate()
  const location = useLocation()
  const rawNavState =
    location.state && typeof location.state === 'object' ? (location.state as Record<string, unknown>) : null
  const returnToCourseList = rawNavState?.returnToCourseList === true
  const courseLearningReturn = readCourseLearningReturn(location.state)

  const navigateToEmployeeExamsList = () => {
    navigate('/employee/exams')
  }

  /** 交卷/退出：课程列表抽屉来的回总列表；学习页来的回学习页并可触发下一课时 */
  const navigateBackToCourseLearning = (opts?: { examPassed?: boolean }) => {
    if (returnToCourseList) {
      navigate('/employee/courses', { replace: true, state: {} })
      return
    }
    if (!courseLearningReturn) {
      navigateToEmployeeExamsList()
      return
    }
    navigate(`/employee/learning/${courseLearningReturn.courseId}`, {
      replace: true,
      state: {
        afterLessonExam: true,
        lessonId: courseLearningReturn.lessonId,
        examPassed: opts?.examPassed === true,
      },
    })
  }
  const [exam, setExam] = useState<any>(null)
  const [questions, setQuestions] = useState<any[]>([])
  const [myResults, setMyResults] = useState<any[]>([])
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0)
  const [answers, setAnswers] = useState<Record<string, any>>({})
  const [timeLeft, setTimeLeft] = useState(0)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [hasStarted, setHasStarted] = useState(false)
  /** 提交成功后显示的结果弹窗（分数、是否合格），不再用 alert */
  const [submitResult, setSubmitResult] = useState<SubmitResult | null>(null)
  const hasSubmittedRef = useRef(false)
  const startedAtRef = useRef<number>(0)
  /** 标注的题目 id 集合，用于右侧「仅标注」筛选 */
  const [markedQuestionIds, setMarkedQuestionIds] = useState<Set<string>>(new Set())
  /** 右侧答题情况：是否只显示已标注的题目 */
  const [showOnlyMarked, setShowOnlyMarked] = useState(false)
  /** 提交时若有未答题则弹窗：未答题数量，0 表示不显示 */
  const [unansweredConfirmCount, setUnansweredConfirmCount] = useState(0)
  /** 切屏次数（仅考试进行中且启用检测时累计） */
  const tabSwitchCountRef = useRef(0)
  /** 是否因切屏超限被自动提交（用于结果弹窗提示） */
  const [submittedDueToTabSwitch, setSubmittedDueToTabSwitch] = useState(false)
  /** 因切屏触发一次提交（由 visibility 回调置 true，effect 中执行提交后置 false） */
  const [triggerSubmitDueToTabSwitch, setTriggerSubmitDueToTabSwitch] = useState(false)
  /** 是否已离开窗口（用于合并 visibility + blur 避免重复计次） */
  const tabSwitchLeftRef = useRef(false)

  useEffect(() => {
    if (examId) {
      loadExam()
    }
  }, [examId])

  const loadExam = async () => {
    try {
      const eid = Number(examId)
      if (!Number.isInteger(eid) || eid < 1) {
        alert('考试不存在或暂无题目')
        navigateBackToCourseLearning()
        return
      }
      const foundExam = await getExamApi(eid)
      const foundQuestions = await getQuestionsApi(eid)
      const results = await dataService.getMyExamResultsAsync()
      setMyResults(Array.isArray(results) ? results : [])

      if (foundExam && foundQuestions.length > 0) {
        // 考试无单独过期时间，以所属课程过期时间为准
        let courseForExpiry: any = null
        const courseIdNum = Number(foundExam.courseId)
        if (Number.isInteger(courseIdNum) && courseIdNum >= 1) {
          courseForExpiry = await getCourseApi(courseIdNum)
        }
        const exp = (courseForExpiry as any)?.expiresAt
        if (exp) {
          const d = new Date(exp)
          d.setHours(23, 59, 59, 999)
          if (d < new Date()) {
            alert('该考试所属课程已过期，无法参加。')
            navigateBackToCourseLearning()
            return
          }
        }
        setExam({
          ...foundExam,
          courseTitle: (courseForExpiry as any)?.title || foundExam.courseTitle,
        })
        setQuestions((foundQuestions || []).map((q: any) => normalizeQuestionFromApi(q)))
        setTimeLeft(foundExam.duration * 60) // 转换为秒
      } else {
        alert('考试不存在或暂无题目')
        navigateBackToCourseLearning()
      }
    } catch (error) {
      console.error('加载考试失败:', error)
      alert('加载考试失败')
      navigateBackToCourseLearning()
    }
  }

  useEffect(() => {
    if (timeLeft > 0 && hasStarted && !hasSubmittedRef.current) {
      const timer = setInterval(() => {
        setTimeLeft(prev => {
          if (prev <= 1) {
            handleSubmitExam()
            return 0
          }
          return prev - 1
        })
      }, 1000)
      return () => clearInterval(timer)
    }
  }, [timeLeft, hasStarted])

  useEffect(() => {
    if (!exam || !hasStarted || hasSubmittedRef.current) return
    const limit = typeof exam.tabSwitchLimit === 'number' ? exam.tabSwitchLimit : 3
    const enabled = exam.tabSwitchCheckEnabled !== false && limit > 0
    if (!enabled) return

    const onLeave = () => {
      if (hasSubmittedRef.current) return
      if (tabSwitchLeftRef.current) return
      tabSwitchLeftRef.current = true
      tabSwitchCountRef.current += 1
      const count = tabSwitchCountRef.current
      if (count >= limit) {
        setSubmittedDueToTabSwitch(true)
        setTriggerSubmitDueToTabSwitch(true)
        return
      }
      alert(`检测到切屏（切换标签页或操作其他窗口/显示器均计次），请勿离开考试页面。当前第 ${count} 次，达到 ${limit} 次将自动提交并退出考试。`)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') onLeave()
      else tabSwitchLeftRef.current = false
    }
    const onBlur = () => onLeave()
    const onFocus = () => { tabSwitchLeftRef.current = false }
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('blur', onBlur)
    window.addEventListener('focus', onFocus)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
    }
  }, [exam?.id, exam?.tabSwitchCheckEnabled, exam?.tabSwitchLimit, hasStarted])

  useEffect(() => {
    if (!triggerSubmitDueToTabSwitch || hasSubmittedRef.current) return
    setTriggerSubmitDueToTabSwitch(false)
    handleSubmitExam()
  }, [triggerSubmitDueToTabSwitch])

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60)
    const secs = seconds % 60
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`
  }

  const handleStartExam = () => {
    if (!exam || !user) return
    const maxRetakes = exam.maxRetakes
    if (maxRetakes != null && maxRetakes > 0) {
      const attempts = myResults.filter((r: any) => String(r.userId) === String(user.id) && String(r.examId) === String(exam.id)).length
      if (attempts >= maxRetakes) {
        alert(`您已达到该考试的重考次数上限（${maxRetakes} 次），无法继续参加。`)
        return
      }
    }
    startedAtRef.current = Date.now()
    setHasStarted(true)
  }

  const isAtRetakeLimit = (e: any) => {
    if (!e || !user) return false
    const max = e.maxRetakes
    if (max == null || max <= 0) return false
    return myResults.filter((r: any) => String(r.userId) === String(user.id) && String(r.examId) === String(e.id)).length >= max
  }

  const handleAnswerChange = (questionId: string, answer: any) => {
    setAnswers(prev => ({
      ...prev,
      [questionId]: answer
    }))
  }

  const handleNextQuestion = () => {
    if (currentQuestionIndex < questions.length - 1) {
      setCurrentQuestionIndex(prev => prev + 1)
    }
  }

  const handlePrevQuestion = () => {
    if (currentQuestionIndex > 0) {
      setCurrentQuestionIndex(prev => prev - 1)
    }
  }

  const isAnswered = (q: { id: string; type: string }) => {
    const a = answers[q.id]
    if (q.type === 'multiple') return Array.isArray(a) && a.length > 0
    return a !== undefined && a !== ''
  }

  const toggleMark = (questionId: string) => {
    setMarkedQuestionIds(prev => {
      const next = new Set(prev)
      if (next.has(questionId)) next.delete(questionId)
      else next.add(questionId)
      return next
    })
  }

  const questionListToShow = showOnlyMarked
    ? questions.filter(q => markedQuestionIds.has(q.id))
    : questions

  const unansweredCount = questions.filter(q => !isAnswered(q)).length

  const onConfirmSubmit = () => {
    setUnansweredConfirmCount(0)
    handleSubmitExam()
  }

  const handleSubmitExam = async () => {
    if (!hasStarted || !exam) return
    if (hasSubmittedRef.current) return
    hasSubmittedRef.current = true
    setIsSubmitting(true)
    try {
      const spt = exam.scoresPerType || {}
      const defaultSingle = Number(spt.single ?? 10)
      const defaultMulti = Number(spt.multiple ?? 10)
      const defaultTf = Number(spt.trueFalse ?? spt.true_false ?? 10)

      let score = 0
      let totalScore = 0

      const normLetter = (v: unknown) => String(v ?? '').trim().toUpperCase().charAt(0)

      questions.forEach(question => {
        const userAnswer = answers[question.id]
        const correctAnswer = normalizeCorrectAnswer(question.type, question.correctAnswer)

        const perQ = question.score
        let weight =
          typeof perQ === 'number' && Number.isFinite(perQ) && perQ >= 0
            ? perQ
            : question.type === 'single'
              ? defaultSingle
              : question.type === 'multiple'
                ? defaultMulti
                : defaultTf
        if (!Number.isFinite(weight) || weight < 0) weight = 10

        totalScore += weight

        if (question.type === 'single') {
          if (normLetter(userAnswer) && normLetter(userAnswer) === String(correctAnswer).trim().toUpperCase().charAt(0)) {
            score += weight
          }
        } else if (question.type === 'multiple') {
          const ua = (Array.isArray(userAnswer) ? userAnswer : []).map((a: string) => normLetter(a)).filter(Boolean)
          const ca = (Array.isArray(correctAnswer) ? correctAnswer : []).map((a: string) => normLetter(a)).filter(Boolean)
          const us = new Set(ua)
          const cs = new Set(ca)
          if (cs.size > 0 && us.size === cs.size && [...cs].every((c) => us.has(c))) {
            score += weight
          }
        } else if (question.type === 'true_false') {
          if (normLetter(userAnswer) && normLetter(userAnswer) === String(correctAnswer).trim().toUpperCase().charAt(0)) {
            score += weight
          }
        }
      })

      const passNum = Number(exam.passScore)
      const passScore = Number.isFinite(passNum) ? passNum : Math.max(0, Math.floor(totalScore * 0.6))
      const passed = totalScore > 0 && Number.isFinite(totalScore) ? score >= passScore : false

      const timeTakenSeconds = Math.round((Date.now() - startedAtRef.current) / 1000)
      const result = {
        examId: examId!,
        userId: user?.id || 'anonymous',
        score,
        totalScore,
        answers,
        completedAt: new Date(),
        passed,
        timeTakenSeconds
      }
      await dataService.submitExamResultAsync(result)

      setSubmitResult({ score, totalScore, passed })
    } catch (error) {
      console.error('提交考试失败:', error)
      hasSubmittedRef.current = false
      alert('提交考试失败，请重试')
    } finally {
      setIsSubmitting(false)
    }
  }

  if (!exam || questions.length === 0) {
    return (
      <div className="text-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600 mx-auto"></div>
        <p className="text-gray-600 mt-4">加载考试中...</p>
      </div>
    )
  }

  const currentQuestion = questions[currentQuestionIndex]
  const progress = ((currentQuestionIndex + 1) / questions.length) * 100
  const examTabSwitchLimit = typeof exam.tabSwitchLimit === 'number' ? exam.tabSwitchLimit : 3
  const examTabSwitchEnabled = exam.tabSwitchCheckEnabled !== false && examTabSwitchLimit > 0

  const getDifficultyLabel = (difficulty: string) =>
    difficulty === 'easy' ? '简单' : difficulty === 'hard' ? '困难' : '中等'

  return (
    <div className="space-y-6">
      {!hasStarted ? (
        // 考试开始页面
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between">
              <span>{exam.title}</span>
              <span className="text-sm text-gray-600">考试说明</span>
            </CardTitle>
            <CardDescription>
              {exam.courseTitle} - {getDifficultyLabel(exam.difficulty)}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="bg-blue-50 p-4 rounded-lg text-blue-900">
                <h4 className="font-semibold">考试时长</h4>
                <p>{exam.duration} 分钟</p>
              </div>
              <div className="bg-green-50 p-4 rounded-lg">
                <h4 className="font-semibold text-green-900">题目数量</h4>
                <p className="text-green-800">{questions.length} 题</p>
              </div>
              <div className="bg-purple-50 p-4 rounded-lg">
                <h4 className="font-semibold text-purple-900">总分</h4>
                <p className="text-purple-800">
                  {questions.reduce((total: number, q: any) => {
                    const scoresPerType = exam?.scoresPerType || {
                      single: 10,
                      multiple: 10,
                      trueFalse: 10
                    }
                    if (q.type === 'single') return total + scoresPerType.single
                    if (q.type === 'multiple') return total + scoresPerType.multiple
                    return total + scoresPerType.trueFalse
                  }, 0)} 分
                </p>
              </div>
            </div>

            <div className="space-y-4">
              <h4 className="font-semibold">考试规则</h4>
              <ul className="list-disc list-inside space-y-2 text-gray-700">
                <li>考试开始后将开始计时</li>
                <li>每题10分，满分{questions.length * 10}分</li>
                <li>单选题选择一个答案</li>
                <li>多选题选择所有正确答案</li>
                <li>判断题选择正确或错误</li>
                <li>时间结束将自动提交</li>
                {examTabSwitchEnabled && (
                  <li>请勿切换窗口、标签页或操作其他显示器，达到 {examTabSwitchLimit} 次将自动提交考试</li>
                )}
              </ul>
            </div>

            {isAtRetakeLimit(exam) && (
              <p className="text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-sm">
                您已达到该考试的重考次数上限（{exam.maxRetakes} 次），无法继续参加。
              </p>
            )}
            <div className="flex gap-4">
              <Button 
                className="bg-indigo-600 hover:bg-indigo-700 flex-1 text-white"
                onClick={handleStartExam}
                disabled={isAtRetakeLimit(exam)}
              >
                开始考试
              </Button>
              <Button 
                variant="outline"
                onClick={() => navigateBackToCourseLearning()}
              >
                返回
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        // 考试进行中：左侧主内容 + 右侧答题情况
        <div className="flex gap-4">
          <div className="flex-1 min-w-0 space-y-4">
          <Card>
            <CardHeader>
              <div className="flex justify-between items-center">
                <div>
                  <CardTitle>{exam.title}</CardTitle>
                  <CardDescription>{exam.courseTitle}</CardDescription>
                </div>
                <div className="flex items-center space-x-4">
                  <div className="flex items-center space-x-2 text-orange-600">
                    <Clock className="h-5 w-5" />
                    <span className="font-mono text-lg font-bold">
                      {formatTime(timeLeft)}
                    </span>
                  </div>
                  <div className="text-sm text-gray-600">
                    第 {currentQuestionIndex + 1}/{questions.length} 题
                  </div>
                </div>
              </div>
              {examTabSwitchEnabled && (
                <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-2">
                  请勿切屏或操作其他窗口/显示器（达 {examTabSwitchLimit} 次将自动提交）
                </p>
              )}
            </CardHeader>
            <CardContent>
              <div className="w-full bg-gray-200 rounded-full h-2 mb-6">
                <div 
                  className="bg-indigo-600 h-2 rounded-full" 
                  style={{ width: `${progress}%` }}
                ></div>
              </div>
            </CardContent>
          </Card>

          <Card className="relative">
            {markedQuestionIds.has(currentQuestion.id) && (
              <span className="absolute top-3 left-3 w-2.5 h-2.5 rounded-full bg-red-500" title="已标注" />
            )}
            <CardHeader>
              <CardTitle>
                {currentQuestionIndex + 1}. {currentQuestion.content}
              </CardTitle>
              <CardDescription>
                {currentQuestion.type === 'single' ? '单选题' : 
                 currentQuestion.type === 'multiple' ? '多选题' : '判断题'}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {currentQuestion.type !== 'true_false' && (
                <div className="space-y-3">
                  {currentQuestion.options.map((option: string, optionIndex: number) => {
                    const optionKey = String.fromCharCode(65 + optionIndex)
                    const isSelected = currentQuestion.type === 'single' 
                      ? answers[currentQuestion.id] === optionKey
                      : Array.isArray(answers[currentQuestion.id]) && answers[currentQuestion.id].includes(optionKey)

                    return (
                      <label key={optionIndex} className="flex items-center space-x-3 cursor-pointer">
                        <input
                          type={currentQuestion.type === 'single' ? 'radio' : 'checkbox'}
                          name={`question-${currentQuestion.id}`}
                          value={optionKey}
                          checked={isSelected}
                          onChange={(e) => {
                            if (currentQuestion.type === 'single') {
                              handleAnswerChange(currentQuestion.id, optionKey)
                            } else {
                              const currentAnswers = Array.isArray(answers[currentQuestion.id]) ? answers[currentQuestion.id] : []
                              const newAnswers = e.target.checked 
                                ? [...currentAnswers, optionKey]
                                : currentAnswers.filter((a: string) => a !== optionKey)
                              handleAnswerChange(currentQuestion.id, newAnswers)
                            }
                          }}
                          className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300"
                        />
                        <span className="text-gray-700">
                          {option}
                        </span>
                      </label>
                    )
                  })}
                </div>
              )}

              {currentQuestion.type === 'true_false' && (
                <div className="space-y-3">
                  <label className="flex items-center space-x-3 cursor-pointer">
                    <input
                      type="radio"
                      name={`question-${currentQuestion.id}`}
                      value="A"
                      checked={answers[currentQuestion.id] === 'A'}
                      onChange={(e) => handleAnswerChange(currentQuestion.id, e.target.value)}
                      className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300"
                    />
                    <span className="text-gray-700">A. 正确</span>
                  </label>
                  <label className="flex items-center space-x-3 cursor-pointer">
                    <input
                      type="radio"
                      name={`question-${currentQuestion.id}`}
                      value="B"
                      checked={answers[currentQuestion.id] === 'B'}
                      onChange={(e) => handleAnswerChange(currentQuestion.id, e.target.value)}
                      className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300"
                    />
                    <span className="text-gray-700">B. 错误</span>
                  </label>
                </div>
              )}
            </CardContent>
          </Card>

          <div className="flex justify-between">
            <div className="flex gap-2">
              <Button 
                variant="outline"
                onClick={handlePrevQuestion}
                disabled={currentQuestionIndex === 0}
              >
                上一题
              </Button>
              <Button 
                variant="outline"
                onClick={handleNextQuestion}
                disabled={currentQuestionIndex === questions.length - 1}
              >
                下一题
              </Button>
              <Button
                variant="outline"
                size="icon"
                className={markedQuestionIds.has(currentQuestion.id) ? 'text-amber-600 bg-amber-50' : ''}
                onClick={() => toggleMark(currentQuestion.id)}
                title={markedQuestionIds.has(currentQuestion.id) ? '取消标注' : '标注本题'}
              >
                <Bookmark className="h-4 w-4" fill={markedQuestionIds.has(currentQuestion.id) ? 'currentColor' : 'none'} />
              </Button>
            </div>
            
            <div className="flex gap-2">
              <Button 
                variant="outline"
                onClick={() => navigateBackToCourseLearning()}
              >
                退出考试
              </Button>
              <Button 
                className="bg-green-600 hover:bg-green-700 text-white"
                onClick={() => {
                  if (unansweredCount > 0) {
                    setUnansweredConfirmCount(unansweredCount)
                    return
                  }
                  handleSubmitExam()
                }}
                disabled={isSubmitting}
              >
                {isSubmitting ? '提交中...' : '提交考试'}
              </Button>
            </div>
          </div>
          </div>

          {/* 右侧：答题情况 + 标注筛选 */}
          <Card className="w-52 shrink-0 self-start">
            <CardHeader className="py-3">
              <CardTitle className="text-sm">答题情况</CardTitle>
            </CardHeader>
            <CardContent className="py-0 space-y-2">
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => setShowOnlyMarked(false)}
                  className={`flex-1 text-xs py-1.5 px-2 rounded ${!showOnlyMarked ? 'bg-indigo-100 text-indigo-800 font-medium' : 'hover:bg-gray-100'}`}
                >
                  全部
                </button>
                <button
                  type="button"
                  onClick={() => setShowOnlyMarked(true)}
                  className={`flex-1 text-xs py-1.5 px-2 rounded ${showOnlyMarked ? 'bg-amber-100 text-amber-800 font-medium' : 'hover:bg-gray-100'}`}
                >
                  仅标注
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {questionListToShow.map((q) => {
                  const idx = questions.findIndex(qq => qq.id === q.id)
                  const answered = isAnswered(q)
                  const marked = markedQuestionIds.has(q.id)
                  return (
                    <div key={q.id} className="relative">
                      <button
                        type="button"
                        onClick={() => setCurrentQuestionIndex(idx)}
                        className={`w-7 h-7 rounded border flex items-center justify-center text-xs font-medium transition ${answered ? 'bg-green-500 text-white border-green-600' : 'bg-white border-gray-300 text-gray-600 hover:border-indigo-400'}`}
                        title={`第 ${idx + 1} 题${answered ? ' 已作答' : ''}${marked ? ' 已标注' : ''}`}
                      >
                        {idx + 1}
                      </button>
                      {marked && (
                        <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-red-500" />
                      )}
                    </div>
                  )
                })}
              </div>
              {showOnlyMarked && questionListToShow.length === 0 && (
                <p className="text-xs text-gray-500 py-2">暂无标注题目，在题目下方点击「标注」按钮可标注</p>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* 未答题提交确认弹窗 */}
      {unansweredConfirmCount > 0 && (
        <div className="fixed inset-0 bg-gray-900 flex items-center justify-center z-50 p-4">
          <Card className="w-full max-w-sm shadow-xl bg-white border border-gray-200" onClick={e => e.stopPropagation()}>
            <CardHeader className="text-center pb-2">
              <CardTitle className="text-lg">提示</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-gray-700 text-center">
                还有 <span className="font-semibold text-red-600">{unansweredConfirmCount}</span> 道题未作答，确定要提交吗？
              </p>
              <div className="flex flex-col gap-2 pt-2">
                <Button
                  variant="outline"
                  className="w-full"
                  onClick={() => setUnansweredConfirmCount(0)}
                >
                  返回继续作答
                </Button>
                <Button
                  className="w-full bg-green-600 hover:bg-green-700 text-white"
                  onClick={onConfirmSubmit}
                >
                  继续提交
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* 提交结果弹窗：不透明蒙层，仅员工点击确定后关闭，不自动关闭 */}
      {submitResult && (
        <div className="fixed inset-0 bg-gray-900 flex items-center justify-center z-50 p-4">
          <Card className="w-full max-w-sm shadow-xl bg-white border border-gray-200" onClick={e => e.stopPropagation()}>
            <CardHeader className="text-center pb-2">
              <CardTitle className="text-xl">考试完成</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="text-center">
                {submittedDueToTabSwitch && (
                  <p className="text-sm text-amber-700 bg-amber-50 rounded-lg px-3 py-2 mb-3">
                    因切屏次数达到上限，考试已自动提交。
                  </p>
                )}
                <p className="text-2xl font-bold text-gray-900">
                  得分：{submitResult.score} / {submitResult.totalScore}
                </p>
                <div className={`mt-3 inline-flex items-center gap-2 px-4 py-2 rounded-lg ${submitResult.passed ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}>
                  {submitResult.passed ? <CheckCircle className="h-5 w-5" /> : <XCircle className="h-5 w-5" />}
                  <span className="font-medium">{submitResult.passed ? '合格' : '不合格'}</span>
                </div>
              </div>
              <div className="flex flex-col gap-2 pt-2">
                <Button
                  className="w-full bg-indigo-600 hover:bg-indigo-700 text-white"
                  onClick={() => {
                    setSubmitResult(null)
                    navigateBackToCourseLearning({ examPassed: submitResult.passed })
                  }}
                >
                  确定
                </Button>
                <Button
                  variant="outline"
                  className="w-full"
                  onClick={() => {
                    setSubmitResult(null)
                    navigate(`/employee/exams/result/${examId}`, {
                      state: courseLearningReturn
                        ? {
                            fromCourseLearning: true as const,
                            courseId: courseLearningReturn.courseId,
                            ...(returnToCourseList ? { returnToCourseList: true as const } : {}),
                          }
                        : undefined,
                    })
                  }}
                >
                  查看答题详情
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  )
}