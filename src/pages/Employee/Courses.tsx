import { useState, useEffect } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useAuthStore } from '@/store/authStore'
import { getCourses as getCoursesApi } from '@/services/courseApi'
import { getLearningProgress } from '@/services/courseApi'
import { Course } from '@/types/course'
import { useNavigate, useLocation } from 'react-router-dom'
import { dataService } from '@/services/dataService'

function lessonProgressKey(id: string | number | undefined | null): string {
  return String(id ?? '')
}

export default function CourseLearning() {
  const { user } = useAuthStore()
  const navigate = useNavigate()
  const location = useLocation()
  const [courses, setCourses] = useState<Course[]>([])
  const [progressByCourse, setProgressByCourse] = useState<Record<string, Set<string>>>({})
  const [durationByCourse, setDurationByCourse] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true)
  /** 课程列表页右侧「全部课时」抽屉，不跳转学习页 */
  const [lessonPanelCourse, setLessonPanelCourse] = useState<Course | null>(null)
  const [panelCourseExams, setPanelCourseExams] = useState<any[]>([])
  const [panelExamResults, setPanelExamResults] = useState<any[]>([])
  const [panelLessonDurations, setPanelLessonDurations] = useState<Record<string, number>>({})
  const [panelExamsLoadState, setPanelExamsLoadState] = useState<'idle' | 'loading' | 'done'>('idle')

  useEffect(() => {
    if (!lessonPanelCourse?.id) {
      setPanelCourseExams([])
      setPanelExamResults([])
      setPanelLessonDurations({})
      setPanelExamsLoadState('idle')
      return
    }
    let cancelled = false
    setPanelExamsLoadState('loading')
    const cid = Number(lessonPanelCourse.id)
    Promise.all([
      dataService.getExamsAsync(String(lessonPanelCourse.id), 'lesson'),
      dataService.getMyExamResultsAsync(),
      getLearningProgress(cid).catch(() => null),
    ])
      .then(([exams, results, prog]) => {
        if (cancelled) return
        setPanelCourseExams(Array.isArray(exams) ? exams : [])
        setPanelExamResults(Array.isArray(results) ? results : [])
        const raw = (prog as any)?.lessonDurations || {}
        setPanelLessonDurations(
          Object.fromEntries(
            Object.entries(raw).map(([k, v]) => [String(k), Math.max(0, Number(v) || 0)])
          )
        )
        setPanelExamsLoadState('done')
      })
      .catch(() => {
        if (!cancelled) {
          setPanelCourseExams([])
          setPanelExamResults([])
          setPanelExamsLoadState('done')
        }
      })
    return () => {
      cancelled = true
    }
  }, [lessonPanelCourse?.id])

  const formatSeconds = (seconds: number) => {
    const safe = Math.max(0, Number(seconds) || 0)
    const hh = Math.floor(safe / 3600)
    const mm = Math.floor((safe % 3600) / 60)
    const ss = safe % 60
    if (hh > 0) return `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
    return `${mm}:${String(ss).padStart(2, '0')}`
  }

  /** 列表展示用：取 total 与各课时分秒之和的较大值，避免 total 字段未及时写入时进度条一直为 0 */
  const learnedSecondsFromProgress = (prog: {
    totalDurationSeconds?: number
    lessonDurations?: Record<string, number>
  }) => {
    const total = Math.max(0, Number(prog.totalDurationSeconds || 0))
    const dur = prog.lessonDurations || {}
    const summed = Object.values(dur).reduce((s, v) => s + Math.max(0, Number(v) || 0), 0)
    return Math.max(total, summed)
  }

  useEffect(() => {
    const loadCourses = async () => {
      setLoading(true)
      try {
        const apiCourses = await getCoursesApi({ assignedOnly: true })
        const list = Array.isArray(apiCourses) ? apiCourses : []
        setCourses(list)
        const pairs = await Promise.all(
          list.map(async (course: any) => {
            try {
              const prog = await getLearningProgress(Number(course.id))
              return [
                String(course.id),
                new Set<string>((prog.completedLessons || []).map((x: any) => String(x))),
                learnedSecondsFromProgress(prog),
              ] as const
            } catch {
              return [String(course.id), new Set<string>(), 0] as const
            }
          })
        )
        setProgressByCourse(Object.fromEntries(pairs.map(([cid, set]) => [cid, set])))
        setDurationByCourse(Object.fromEntries(pairs.map(([cid, _set, seconds]) => [cid, seconds])))
      } catch (error) {
        console.error('加载课程失败:', error)
        setCourses([])
        setProgressByCourse({})
        setDurationByCourse({})
      } finally {
        setLoading(false)
      }
    }
    if (user) loadCourses()
    // location.key：从学习页返回同一路由时也会变化，避免列表进度仍显示旧数据
  }, [user, location.key])

  // 检查课程是否已完成
  const isCourseCompleted = (courseId: string): boolean => {
    const completedLessons = progressByCourse[String(courseId)] || new Set<string>()
    const course = courses.find(c => String(c.id) === String(courseId))
    if (!course) return false
    return course.lessons.every((lesson: any) => completedLessons.has(String(lesson.id)))
  }

  const isCourseExpired = (c: Course) => {
    const exp = (c as any).expiresAt
    if (!exp) return false
    const d = new Date(exp)
    d.setHours(23, 59, 59, 999)
    return d < new Date()
  }

  const getCourseTotalSeconds = (course: Course) =>
    Math.max(0, Math.floor((course.lessons || []).reduce((total, lesson: any) => total + Number(lesson.duration || 0), 0) * 60))

  // 获取已完成 / 待学习 / 已过期课程（已过期不参与待学习、已完成）
  const getPendingCourses = () => courses.filter(course => !isCourseCompleted(course.id) && !isCourseExpired(course))
  const getCompletedCourses = () => courses.filter(course => isCourseCompleted(course.id) && !isCourseExpired(course))
  const getExpiredCourses = () => courses.filter(course => isCourseExpired(course))

  // 重新学习课程（复习模式：不清空已完成状态）
  const handleRelearnCourse = (courseId: string) => {
    navigate(`/employee/learning/${courseId}`, { state: { reviewMode: true } })
  }

  if (!user) {
    return (
      <div className="text-center py-12">
        <h2 className="text-2xl font-bold text-gray-900 mb-4">请先登录</h2>
        <p className="text-gray-600">您需要登录才能查看可学习的课程</p>
      </div>
    )
  }

  if (loading) {
    return (
      <div className="text-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600 mx-auto"></div>
        <p className="text-gray-600 mt-4">加载课程中...</p>
      </div>
    )
  }

  const getPanelExamForLesson = (lessonId: string | number) =>
    panelCourseExams.find((ex: any) => lessonProgressKey(ex.lessonId) === lessonProgressKey(lessonId)) ?? null

  const isPanelExamPassed = (examId: string | undefined) =>
    !!examId &&
    panelExamsLoadState === 'done' &&
    panelExamResults.some((r: any) => String(r.examId) === String(examId) && !!r.passed)

  const canTakePanelLessonExam = (lesson: any, course: Course) => {
    const completed = (progressByCourse[String(course.id)] || new Set()).has(lessonProgressKey(lesson.id))
    const requiredSec = Math.max(0, Number(lesson.duration || 0) * 60)
    const allowResume = !!(course as any)?.allowResumeExit
    const k = lessonProgressKey(lesson.id)
    const raw = Math.max(0, Number(panelLessonDurations[k] ?? panelLessonDurations[String(lesson.id)] ?? 0) || 0)
    const learned = allowResume || completed ? Math.min(requiredSec, raw) : 0
    return completed || learned >= requiredSec
  }

  /** 与课程学习页一致：上一课学习完成且其课时考试通过后才解锁本课 */
  const canJumpToLessonInPanel = (course: Course, lessonIndex: number) => {
    const lessons = course.lessons || []
    if (!lessons.length || lessonIndex < 0 || lessonIndex >= lessons.length) return false
    if (lessonIndex === 0) return true
    const prev = lessons[lessonIndex - 1]
    const prog = progressByCourse[String(course.id)] || new Set<string>()
    if (!prog.has(lessonProgressKey(prev.id))) return false
    const prevEx = getPanelExamForLesson(prev.id)
    if (!prevEx?.id) return true
    if (panelExamsLoadState !== 'done') return true
    return isPanelExamPassed(String(prevEx.id))
  }

  /** 从课程总列表抽屉进入考试：返回时应回到 /employee/courses，不进入学习页、不触发下一课时 */
  const navExamState = (course: Course, lessonId: string | number) => ({
    fromCourseLearning: true as const,
    courseId: String(course.id),
    lessonId: lessonProgressKey(lessonId),
    returnToCourseList: true as const,
  })

  const navResultState = (course: Course) => ({
    fromCourseLearning: true as const,
    courseId: String(course.id),
    returnToCourseList: true as const,
  })

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">课程学习</h1>
          <p className="text-gray-600 mt-1">选择课程开始学习</p>
        </div>
      </div>

      {courses.length === 0 ? (
        <div className="text-center py-12">
          <p className="text-gray-600">暂无可学习的课程。请联系管理员分配课程。</p>
        </div>
      ) : (
        <>
          {/* 待学习课程 */}
          <Card>
            <CardHeader>
              <CardTitle>待学习课程</CardTitle>
              <CardDescription>您尚未完成的课程</CardDescription>
            </CardHeader>
            <CardContent>
              {getPendingCourses().length === 0 ? (
                <p className="text-sm text-gray-600">暂无待学习课程。</p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                  {getPendingCourses().map((course) => (
                    <Card key={course.id}>
                      <CardHeader>
                        <CardTitle>{course.title}</CardTitle>
                        <CardDescription>{course.description}</CardDescription>
                      </CardHeader>
                      <CardContent>
                        <div className="space-y-3">
                          <div className="flex justify-between text-sm">
                            <span className="text-gray-600">课时数:</span>
                            <span className="font-medium">{course.lessons.length}</span>
                          </div>
                          <div className="flex justify-between text-sm">
                            <span className="text-gray-600">总时长:</span>
                            <span className="font-medium">
                              {course.lessons.reduce((total, lesson) => total + lesson.duration, 0)} 分钟
                            </span>
                          </div>
                          <div className="flex justify-between text-sm">
                            <span className="text-gray-600">状态:</span>
                            <span
                              className={
                                (durationByCourse[String(course.id)] || 0) > 0 ||
                                (progressByCourse[String(course.id)]?.size ?? 0) > 0
                                  ? 'text-indigo-600 font-medium'
                                  : 'text-green-600 font-medium'
                              }
                            >
                              {(durationByCourse[String(course.id)] || 0) > 0 ||
                              (progressByCourse[String(course.id)]?.size ?? 0) > 0
                                ? '学习中'
                                : '待学习'}
                            </span>
                          </div>
                          <div className="space-y-1">
                            <div className="flex justify-between text-sm">
                              <span className="text-gray-600">已学习进度:</span>
                              <span className="font-medium">
                                {formatSeconds(durationByCourse[String(course.id)] || 0)} / {formatSeconds(getCourseTotalSeconds(course))}
                              </span>
                            </div>
                            <div className="w-full h-2 bg-gray-200 rounded-full overflow-hidden">
                              <div
                                className="h-full bg-indigo-600 rounded-full"
                                style={{
                                  width: `${Math.min(
                                    100,
                                    Math.round(
                                      ((durationByCourse[String(course.id)] || 0) / Math.max(1, getCourseTotalSeconds(course))) * 100
                                    )
                                  )}%`,
                                }}
                              />
                            </div>
                          </div>
                          <div className="flex gap-2 mt-4">
                            <Button
                              variant="outline"
                              className="flex-1"
                              onClick={() => setLessonPanelCourse(course)}
                            >
                              查看所有课时
                            </Button>
                            <Button
                              className="flex-1 bg-indigo-600 hover:bg-indigo-700 text-white"
                              onClick={() => navigate(`/employee/learning/${course.id}`)}
                            >
                              {(durationByCourse[String(course.id)] || 0) > 0 ||
                              (progressByCourse[String(course.id)]?.size ?? 0) > 0
                                ? '继续学习'
                                : '开始学习'}
                            </Button>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}

      {getExpiredCourses().length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-gray-500">已过期</CardTitle>
            <CardDescription>以下课程已过学习截止时间，无法再学习</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {getExpiredCourses().map((course) => (
                <Card key={course.id} className="opacity-80">
                  <CardHeader>
                    <CardTitle>{course.title}</CardTitle>
                    <CardDescription>{course.description}</CardDescription>
                  </CardHeader>
                  <CardContent>
                    <div className="flex justify-between text-sm text-gray-500">
                      <span>课时数: {course.lessons.length}</span>
                      <span className="font-medium text-gray-500">已过期</span>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {getCompletedCourses().length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-green-600">已完成课程</CardTitle>
            <CardDescription>您已经完成的课程</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {getCompletedCourses().map((course) => (
                <div key={course.id} className="p-4 border border-green-200 rounded-lg bg-green-50">
                  <h3 className="font-semibold text-green-800">{course.title}</h3>
                  <p className="text-sm text-green-600 mt-1">已完成</p>
                  <div className="flex gap-2 mt-2">
                    <Button 
                      variant="outline" 
                      size="sm"
                      onClick={() => handleRelearnCourse(course.id)}
                      className="bg-orange-600 hover:bg-orange-700 text-white"
                    >
                      重新学习
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {lessonPanelCourse && (
        <div className="fixed inset-0 z-50 flex">
          <div className="absolute inset-0 bg-black/40" onClick={() => setLessonPanelCourse(null)} aria-hidden />
          <div className="relative ml-auto w-full max-w-md bg-white shadow-xl flex flex-col max-h-full border-l border-gray-200">
            <div className="flex items-center justify-between p-4 border-b shrink-0">
              <div className="min-w-0 pr-2">
                <h3 className="font-semibold text-gray-900">全部课时</h3>
                <p className="text-sm text-gray-500 mt-0.5 truncate" title={lessonPanelCourse.title}>
                  {lessonPanelCourse.title}
                </p>
              </div>
              <Button variant="ghost" size="icon" onClick={() => setLessonPanelCourse(null)} aria-label="关闭">
                <X className="h-5 w-5" />
              </Button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              {(lessonPanelCourse.lessons || []).map((lesson: any, index: number) => {
                const done = progressByCourse[String(lessonPanelCourse.id)]?.has(lessonProgressKey(lesson.id))
                const sec = Math.max(0, Number(lesson.duration || 0) * 60)
                const ex = getPanelExamForLesson(lesson.id)
                const passed = ex?.id ? isPanelExamPassed(String(ex.id)) : false
                const canTake = canTakePanelLessonExam(lesson, lessonPanelCourse)
                const canJump = canJumpToLessonInPanel(lessonPanelCourse, index)
                const takeDisabled = !canJump || !canTake
                return (
                  <div
                    key={String(lesson.id)}
                    role={canJump ? 'button' : undefined}
                    tabIndex={canJump ? 0 : undefined}
                    onKeyDown={
                      canJump
                        ? (e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              navigate(`/employee/learning/${lessonPanelCourse.id}`, {
                                state: { openLessonId: lessonProgressKey(lesson.id) },
                              })
                              setLessonPanelCourse(null)
                            }
                          }
                        : undefined
                    }
                    className={`rounded-lg border border-gray-200 bg-white p-3 ${
                      canJump ? 'cursor-pointer hover:border-indigo-300 hover:bg-indigo-50/40' : ''
                    }`}
                    onClick={() => {
                      if (!canJump) return
                      navigate(`/employee/learning/${lessonPanelCourse.id}`, {
                        state: { openLessonId: lessonProgressKey(lesson.id) },
                      })
                      setLessonPanelCourse(null)
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-gray-900">第 {index + 1} 课时</span>
                      <div className="flex items-center gap-1 shrink-0">
                        {done ? (
                          <span className="text-xs bg-green-100 text-green-800 px-2 py-0.5 rounded">已完成</span>
                        ) : (
                          <span className="text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded">未完成</span>
                        )}
                        {!canJump && <span className="text-xs text-gray-500">未解锁</span>}
                      </div>
                    </div>
                    <p className="text-sm text-gray-600 mt-1 truncate" title={lesson.title}>
                      {lesson.title}
                    </p>
                    <p className="text-xs text-gray-500 mt-2">要求学习时长 {formatSeconds(sec)}</p>
                    {ex?.id && (
                      <div className="mt-2 flex flex-wrap gap-2" onClick={(e) => e.stopPropagation()}>
                        {panelExamsLoadState === 'loading' ? (
                          <span className="text-xs text-gray-500">考试信息加载中…</span>
                        ) : passed ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8 text-xs disabled:opacity-50 disabled:pointer-events-none"
                            disabled={!canJump}
                            title={!canJump ? '请先完成上一课时学习与考试，解锁本课时后再查看' : undefined}
                            onClick={() => {
                              if (!canJump) return
                              navigate(`/employee/exams/result/${ex.id}`, { state: navResultState(lessonPanelCourse) })
                              setLessonPanelCourse(null)
                            }}
                          >
                            查看考试详情
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            className="h-8 text-xs bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50 disabled:pointer-events-none"
                            disabled={takeDisabled}
                            title={
                              !canJump
                                ? '请先完成上一课时学习与考试，解锁本课时后再参加考试'
                                : !canTake
                                  ? '请先完成本课时学习时长要求后再参加考试'
                                  : undefined
                            }
                            onClick={() => {
                              if (takeDisabled) return
                              navigate(`/employee/exams/${ex.id}`, { state: navExamState(lessonPanelCourse, lesson.id) })
                              setLessonPanelCourse(null)
                            }}
                          >
                            参加考试
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            <div className="p-4 border-t shrink-0">
              <Button className="w-full bg-indigo-600 hover:bg-indigo-700 text-white" onClick={() => setLessonPanelCourse(null)}>
                关闭
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}