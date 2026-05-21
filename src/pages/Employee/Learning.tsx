import { useState, useEffect, useLayoutEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useAuthStore } from '@/store/authStore'
import { dataService } from '@/services/dataService'
import { useNavigate, useParams, useLocation } from 'react-router-dom'
import { Clock, File, List, X, ThumbsUp, ThumbsDown, MessageSquare } from 'lucide-react'
import FilePreview from '@/components/FilePreview'
import { apiUrl } from '@/config'
import { getCourse as getCourseApi, getLessonFilePreviewUrl, getLessonFileDownloadUrl, getCourseComments, createCourseComment, setCommentReaction, getLessonReaction, setLessonReaction, getLearningProgress, setLearningProgress } from '@/services/courseApi'

/** Zustand persist 尚未 rehydrate 时，store 里 token 可能为 null，从 sessionStorage 同步读取 */
function getAuthTokenSync(storeToken: string | null | undefined): string | null {
  if (storeToken) return storeToken
  try {
    return sessionStorage.getItem('token')
  } catch {
    return null
  }
}

/** 与后端/课时 id 统一为字符串，避免 Set.has 因 number / string 不一致失效 */
function lessonProgressKey(id: string | number | undefined | null): string {
  return String(id ?? '')
}

/**
 * 持久化每课时学习秒数。
 * 核心约束：**已完成课时的持久化秒数永远不会低于应学秒数**，杜绝以下场景把进度写回小值：
 *   - 历史脏数据（lesson_durations_json 列后加，老行为 {}）
 *   - 已完成课时被再次打开、计时器从 0 计起又触发自动保存
 *   - 「允许中途退出」模式下 studyTime 回退到部分进度
 *
 * 未完成课时：
 *   - 「允许中途退出」：保留实际计时
 *   - 严格模式：一律落 0
 */
function lessonDurationsForPersistence(
  lessons: any[] | undefined,
  completedLessonKeys: Iterable<string>,
  durations: Record<string, number>,
  allowResumeExit: boolean
): Record<string, number> {
  if (!lessons?.length) return { ...durations }
  const completed = new Set(Array.from(completedLessonKeys, (k) => String(k)))
  const requiredOf = (l: any) => Math.max(0, Math.floor(Number(l?.duration || 0) * 60))
  const out: Record<string, number> = allowResumeExit ? { ...durations } : {}
  for (const l of lessons) {
    const k = lessonProgressKey(l?.id)
    const raw = Math.max(0, Number(durations[k] ?? durations[String(l?.id)] ?? 0) || 0)
    if (completed.has(k)) {
      out[k] = Math.max(raw, requiredOf(l))
    } else if (allowResumeExit) {
      out[k] = raw
    } else {
      out[k] = 0
    }
  }
  return out
}

function totalSecondsFromLessonDurations(d: Record<string, number>): number {
  return Object.values(d).reduce((sum, value) => sum + Math.max(0, Number(value) || 0), 0)
}

/**
 * 课时列表「已学习」展示秒数。
 * - 已完成课时：一律显示 lessonRequiredSeconds（满进度），不再依赖 raw，
 *   保证再次进入重学时计时器把内存 raw 改小也不会让进度条跳回部分进度。
 * - 未完成课时：
 *   - 「允许中途退出」：按 raw 截断到 lessonRequiredSeconds
 *   - 严格模式：始终 0
 */
function lessonLearnedForDisplay(
  lessonId: string | number,
  lessonRequiredSeconds: number,
  durations: Record<string, number>,
  lessonCompleted: boolean,
  allowResumeExit: boolean
): number {
  if (lessonCompleted) return lessonRequiredSeconds
  if (!allowResumeExit) return 0
  const key = lessonProgressKey(lessonId)
  const raw = Math.max(0, Number(durations[key] ?? durations[String(lessonId)] ?? 0) || 0)
  return Math.min(lessonRequiredSeconds, raw)
}

/** 课时是否包含需用原生 video 控件播放的文件（与「文档课」区分） */
function lessonHasPlayableVideo(lesson: any): boolean {
  if (!lesson) return false
  const files = lesson.files || []
  return files.some((f: any) => {
    const t = String(f?.type || '').toLowerCase()
    const n = String(f?.name || '').toLowerCase()
    const u = String(f?.url || '').toLowerCase()
    return (
      t.includes('video') ||
      t.includes('mp4') ||
      /\.(mp4|avi|mov|webm|wmv|m4v)(\?|$)/.test(n) ||
      /\.(mp4|avi|mov|webm|wmv|m4v)(\?|$)/.test(u)
    )
  })
}

/** 在 interval/ref 回调中判断考试是否通过（与页面内 hasPassedExamForLesson 逻辑一致） */
function hasPassedExamForLessonSnapshot(
  course: any,
  courseExams: any[],
  myExamResults: any[],
  lessonId: string | number,
  examResultsReady: boolean
): boolean {
  if (!course) return true
  const lk = lessonProgressKey(lessonId)
  const examForLesson = courseExams.find((exam: any) => lessonProgressKey(exam.lessonId) === lk)
  if (!examForLesson) return true
  if (!examResultsReady) return true
  return myExamResults.some((r: any) => String(r.examId) === String(examForLesson.id) && !!r.passed)
}

/** 与页内 canJumpToLesson 一致，供 loadProgress 异步结束后的快照判断 */
function canJumpToLessonSnapshot(
  course: any,
  lessonIndex: number,
  completed: Set<string>,
  courseExams: any[],
  myExamResults: any[],
  examResultsReady: boolean
): boolean {
  const lessons = course?.lessons || []
  if (!lessons.length || lessonIndex < 0 || lessonIndex >= lessons.length) return false
  if (lessonIndex === 0) return true
  const prev = lessons[lessonIndex - 1]
  if (!completed.has(lessonProgressKey(prev.id))) return false
  return hasPassedExamForLessonSnapshot(course, courseExams, myExamResults, prev.id, examResultsReady)
}

/** 通过带认证的 API 拉取文件并以 blob URL 供页内预览（外链或课时文件接口）。视频文件直接走流式 URL 以充分利用浏览器原生 Range 请求。 */
function ExternalFilePreview({
  file,
  previewApiUrl,
  downloadApiUrl,
  onLoaded,
  remainingSeconds,
  onDownload,
  onMediaPlay,
  onMediaPause,
  onMediaConverting,
  videoPauseRequestId = 0,
}: {
  file: any
  previewApiUrl?: string
  downloadApiUrl?: string
  onLoaded?: () => void
  remainingSeconds?: number
  onDownload?: () => void
  onMediaPlay?: () => void
  onMediaPause?: () => void
  onMediaConverting?: (converting: boolean) => void
  videoPauseRequestId?: number
}) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null)
  const [blobType, setBlobType] = useState<string>('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const blobUrlRef = useRef<string | null>(null)
  const token = useAuthStore((s) => s.token)

  const fileUrl = file?.url || ''
  const filePreviewPath = file?.previewPath || ''
  const fileName = file?.name || ''
  const fileTypeProp = file?.type || ''

  const isVideoFile = (() => {
    const lowerType = (fileTypeProp || '').toLowerCase()
    const lowerName = (fileName || '').toLowerCase()
    return (
      lowerType.includes('mp4') ||
      lowerType.includes('avi') ||
      lowerType.includes('mov') ||
      lowerType.includes('video') ||
      /\.(mp4|avi|mov|webm|wmv|m4v)$/.test(lowerName)
    )
  })()

  const handleDownload = () => {
    if (downloadApiUrl) {
      const headers: Record<string, string> = {}
      const auth = getAuthTokenSync(token)
      if (auth) headers['Authorization'] = `Bearer ${auth}`
      fetch(downloadApiUrl, { credentials: 'include', headers })
        .then((r) => { if (!r.ok) throw new Error('下载失败'); return r.blob() })
        .then((blob) => {
          const link = document.createElement('a')
          link.href = URL.createObjectURL(blob)
          link.download = file.name || 'download'
          link.click()
          URL.revokeObjectURL(link.href)
        })
        .catch((e) => console.error(e))
    } else {
      const link = document.createElement('a')
      link.href = blobUrlRef.current || blobUrl || ''
      link.download = file.name || 'download'
      link.click()
    }
    onDownload?.()
  }

  // 视频：流式 URL 必须在同一组件内先于/后于 useEffect 都保持 hooks 顺序一致（不可在 useEffect 之前 return）
  const authForStream = getAuthTokenSync(token)
  const streamUrl =
    isVideoFile && previewApiUrl
      ? (() => {
          let u = previewApiUrl
          if (authForStream) {
            const hasTokenInUrl = /(?:\?|&)token=/.test(previewApiUrl)
            u = hasTokenInUrl
              ? previewApiUrl
              : `${previewApiUrl}${previewApiUrl.includes('?') ? '&' : '?'}token=${encodeURIComponent(authForStream)}`
          }
          return u
        })()
      : null

  const urlToFetch = streamUrl
    ? null
    : previewApiUrl || (fileUrl && (fileUrl.startsWith('http://') || fileUrl.startsWith('https://'))
        ? `${apiUrl || ''}/api/file/preview?url=${encodeURIComponent(fileUrl)}`
        : null)

  useEffect(() => {
    if (streamUrl) {
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current)
        blobUrlRef.current = null
      }
      setBlobUrl(null)
      setBlobType('')
      setLoading(false)
      setError(null)
      return
    }
    if (!urlToFetch) {
      if (fileUrl && !fileUrl.startsWith('http')) {
        setBlobUrl(fileUrl)
      }
      setBlobType(fileTypeProp)
      setLoading(false)
      return
    }
    const auth = getAuthTokenSync(token)
    if (previewApiUrl && !auth) {
      setError('请重新登录')
      setLoading(false)
      return
    }
    setError(null)
    setLoading(true)
    const headers: Record<string, string> = {}
    if (auth) headers['Authorization'] = `Bearer ${auth}`
    fetch(urlToFetch, { credentials: 'include', headers })
      .then(async (r) => {
        if (!r.ok) {
          let detail = ''
          try {
            const t = await r.text()
            try {
              const j = JSON.parse(t)
              if (typeof j?.detail === 'string') detail = j.detail
            } catch {
              /* 非 JSON */
            }
          } catch {
            /* ignore */
          }
          throw new Error(r.status === 401 ? '请重新登录' : detail || `加载失败 ${r.status}`)
        }
        const blob = await r.blob()
        const headerCt = (r.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase()
        return { blob, headerCt }
      })
      .then(({ blob, headerCt }) => {
        if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current)
        blobUrlRef.current = URL.createObjectURL(blob)
        setBlobUrl(blobUrlRef.current)
        let mime =
          headerCt && headerCt.includes('/') ? headerCt : (blob.type || headerCt || '')
        if (!mime || mime === 'application/octet-stream') {
          if (/\.pdf(\?|$)/i.test(filePreviewPath) || /\.pdf(\?|$)/i.test(fileUrl)) mime = 'application/pdf'
        }
        if (!mime) {
          if (fileName.toLowerCase().endsWith('.pdf')) mime = 'application/pdf'
        }
        setBlobType(mime || fileTypeProp)
      })
      .catch((e) => setError(e?.message || '加载失败'))
      .finally(() => setLoading(false))
    return () => {
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current)
        blobUrlRef.current = null
      }
    }
  }, [streamUrl, urlToFetch, token, previewApiUrl, fileUrl, filePreviewPath, fileName, fileTypeProp])

  if (streamUrl) {
    return (
      <FilePreview
        fileName={fileName}
        fileType={fileTypeProp || 'video/mp4'}
        fileSize={file.size || 0}
        fileUrl={streamUrl}
        onLoaded={onLoaded}
        remainingSeconds={remainingSeconds}
        onDownload={handleDownload}
        onMediaPlay={onMediaPlay}
        onMediaPause={onMediaPause}
        onConversionChange={onMediaConverting}
        videoPauseRequestId={videoPauseRequestId}
      />
    )
  }

  if (loading) {
    const isConverting = urlToFetch && !previewApiUrl && /\.(ppt|pptx|doc|docx)(\?|$)/i.test(fileUrl)
    return (
      <div className="flex items-center justify-center py-12 text-gray-500">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600" />
        <span className="ml-3">
          {isConverting ? '正在准备课件（首次加载需转换格式，请稍候）…' : '正在加载预览…'}
        </span>
      </div>
    )
  }
  if (error) {
    return (
      <div className="bg-red-50 p-4 rounded-lg border border-red-200">
        <p className="text-red-800 text-sm">预览加载失败：{error}</p>
      </div>
    )
  }
  if (!blobUrl) return null
  return (
    <FilePreview
      fileName={file.name}
      fileType={file.type || blobType || 'application/octet-stream'}
      fileSize={file.size || 0}
      fileUrl={blobUrl}
      onLoaded={onLoaded}
      remainingSeconds={remainingSeconds}
      onDownload={handleDownload}
      onMediaPlay={onMediaPlay}
      onMediaPause={onMediaPause}
      onConversionChange={onMediaConverting}
      videoPauseRequestId={videoPauseRequestId}
    />
  )
}

export default function Learning() {
  const { courseId } = useParams<{ courseId: string }>()
  const { user } = useAuthStore()
  const navigate = useNavigate()
  const location = useLocation()
  const reviewMode = !!((location.state as any)?.reviewMode)
  const [course, setCourse] = useState<any>(null)
  const [currentLessonIndex, setCurrentLessonIndex] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [timeLeft, setTimeLeft] = useState(0)
  const timeLeftRef = useRef(0)
  useEffect(() => {
    timeLeftRef.current = timeLeft
  }, [timeLeft])
  const [completedLessons, setCompletedLessons] = useState<Set<string>>(new Set())
  const completedLessonsRef = useRef(completedLessons)
  useEffect(() => {
    completedLessonsRef.current = completedLessons
  }, [completedLessons])
  const [studyTime, setStudyTime] = useState(0) // 实际学习时间（秒）
  const [lessonDurations, setLessonDurations] = useState<Record<string, number>>({})
  /** 与 lessonDurations 同步更新，供卸载保存使用，避免仅用 state 快照时落后一帧覆盖掉刚完成的课时 */
  const lessonDurationsRef = useRef<Record<string, number>>({})
  /** 丢弃过期的 loadProgress 响应（StrictMode 双调、快速重进课程等），避免旧包把课时索引或完成状态改乱 */
  const loadProgressGenerationRef = useRef(0)
  /** 课程列表「全部课时」抽屉传入，在 loadProgress 合并服务端进度后再跳转对应课时 */
  const pendingOpenLessonIdRef = useRef<string | null>(null)
  const [myExamResults, setMyExamResults] = useState<any[]>([])
  const [hasStartedLesson, setHasStartedLesson] = useState(false) // 是否点击开始学习
  const [isFileReady, setIsFileReady] = useState(false) // 文件是否已加载完成
  const [showLessonList, setShowLessonList] = useState(false) // 是否显示「查看所有课时」面板
  const tabSwitchCountRef = useRef(0) // 切屏次数，用于课时学习中的检测
  const tabSwitchLeftRef = useRef(false) // 是否已离开（合并 visibility+blur 避免重复计次）
  const exitingRef = useRef(false) // 允许中途退出时，主动退出课程不计为切屏
  const fileLoadedRef = useRef(false) // 课件文件是否已加载（解决 onCanPlay 先于 "开始学习" 点击的竞态）
  const [showResumeModal, setShowResumeModal] = useState(false) // 切屏后提示（视频课需手动点播放；文档课确定后继续计时）
  /** 学习时长达标后的流程弹窗：下一课时 / 全部完成 / 需先考试 */
  const [lessonFlowModal, setLessonFlowModal] = useState<null | 'confirm_next' | 'all_done' | 'need_exam'>(null)
  const lessonCompletionModalLessonKeyRef = useRef<string | null>(null)
  /** 传给 FilePreview：切屏等场景强制暂停原生 video（与 isPlaying 状态对齐） */
  const [videoPauseRequestId, setVideoPauseRequestId] = useState(0)
  const [prewarmStatus, setPrewarmStatus] = useState<'idle' | 'prewarming' | 'done'>('idle')
  const [courseComments, setCourseComments] = useState<any[]>([])
  const [newCommentText, setNewCommentText] = useState('')
  const [commentsLoading, setCommentsLoading] = useState(false)
  const [lessonReaction, setLessonReactionState] = useState<{ likeCount: number; dislikeCount: number; myReaction: string | null }>({ likeCount: 0, dislikeCount: 0, myReaction: null })
  const [isMediaConverting, setIsMediaConverting] = useState(false)
  const token = useAuthStore((s) => s.token)

  useEffect(() => {
    setIsMediaConverting(false)
    setVideoPauseRequestId((n) => n + 1)
  }, [currentLessonIndex, course?.id])

  useEffect(() => {
    if (courseId && user) {
      loadCourse()
    }
  }, [courseId, user])

  useEffect(() => {
    lessonCompletionModalLessonKeyRef.current = null
    setLessonFlowModal(null)
  }, [courseId])

  useEffect(() => {
    if (course?.id && user?.id) {
      loadProgress()
    }
  }, [course?.id, user?.id])

  useEffect(() => {
    const c = course
    return () => {
      if (!c?.id) return
      const allow = !!(c as any)?.allowResumeExit
      const lessons = c.lessons || []
      const completedSnap = Array.from(completedLessonsRef.current)
      const rawDurations = lessonDurationsRef.current
      const d = lessonDurationsForPersistence(lessons, completedSnap, rawDurations, allow)
      void setLearningProgress(Number(c.id), {
        completedLessons: completedSnap,
        totalDurationSeconds: totalSecondsFromLessonDurations(d),
        lessonDurations: d,
      })
    }
  }, [course])

  const formatSeconds = (seconds: number) => {
    const safe = Math.max(0, Number(seconds) || 0)
    const hh = Math.floor(safe / 3600)
    const mm = Math.floor((safe % 3600) / 60)
    const ss = safe % 60
    if (hh > 0) return `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
    return `${mm}:${String(ss).padStart(2, '0')}`
  }

  // 从课时考试页返回：回到课程学习；合格则自动进入下一课时，否则留在本课时
  useEffect(() => {
    const st = location.state as { afterLessonExam?: boolean; lessonId?: string; examPassed?: boolean } | undefined
    if (!st?.afterLessonExam || !courseId) return
    if (!course?.lessons?.length) return

    const { lessonId, examPassed } = st
    navigate(`/employee/learning/${courseId}`, { replace: true, state: {} })

    void dataService.getMyExamResultsAsync().then((rows) => {
      setMyExamResults(Array.isArray(rows) ? rows : [])
    })

    const idx = course.lessons.findIndex((l: any) => lessonProgressKey(l.id) === lessonProgressKey(lessonId))
    if (idx < 0) return

    const resetToLesson = (lessonIndex: number) => {
      const les = course.lessons[lessonIndex]
      const lessonRequiredSeconds = Math.max(0, Number(les.duration || 0) * 60)
      const completed = completedLessons.has(lessonProgressKey(les.id))
      const allowResume = !!(course as any)?.allowResumeExit
      const lessonLearnedSeconds = lessonLearnedForDisplay(les.id, lessonRequiredSeconds, lessonDurations, completed, allowResume)
      setVideoPauseRequestId((n) => n + 1)
      setCurrentLessonIndex(lessonIndex)
      setTimeLeft(Math.max(0, lessonRequiredSeconds - lessonLearnedSeconds))
      setHasStartedLesson(false)
      setIsFileReady(false)
      fileLoadedRef.current = false
      setStudyTime(allowResume ? lessonLearnedSeconds : 0)
      setIsPlaying(false)
    }

    if (examPassed === true && idx < course.lessons.length - 1) {
      resetToLesson(idx + 1)
    } else if (examPassed === true && idx === course.lessons.length - 1) {
      resetToLesson(idx)
      setLessonFlowModal('all_done')
    } else {
      resetToLesson(idx)
    }
  }, [location.state, course, courseId, navigate, lessonDurations, completedLessons])

  // 本地课程（非 API）：进入学习页时预拉取所有外链 PPT/Word，后端转换并缓存，后续切换课时直接命中缓存，首次即快
  useEffect(() => {
    if (!course || (course as any).fromApi) {
      setPrewarmStatus('done')
      return
    }
    const lessons = course.lessons || []
    const urls: string[] = []
    for (const lesson of lessons) {
      const files = lesson.files || []
      for (const f of files) {
        const u = (f.url || '').trim()
        if (u.startsWith('http://') || u.startsWith('https://')) {
          const lower = u.toLowerCase()
          if (/\.(ppt|pptx|doc|docx)(\?|$)/.test(lower)) urls.push(u)
        }
      }
    }
    if (urls.length === 0) {
      setPrewarmStatus('done')
      return
    }
    setPrewarmStatus('prewarming')
    const base = apiUrl || ''
    const headers: Record<string, string> = {}
    if (token) headers['Authorization'] = `Bearer ${token}`
    Promise.all(
      urls.map((url) =>
        fetch(`${base}/api/file/preview?url=${encodeURIComponent(url)}`, { credentials: 'include', headers })
      )
    )
      .then(() => setPrewarmStatus('done'))
      .catch(() => setPrewarmStatus('done'))
  }, [course, token])

  // 检查是否可以学习当前课时：上一课时学习完成且考试通过（如有考试）
  const canStudyCurrentLesson = () => {
    if (!course || !course.lessons || course.lessons.length === 0) return false
    if (currentLessonIndex === 0) return true // 第一课时可以直接学习

    const prevLessonId = lessonProgressKey(course.lessons[currentLessonIndex - 1].id)
    const prevCompleted = completedLessons.has(prevLessonId)
    const prevExamOk = hasPassedExamForLesson(course.lessons[currentLessonIndex - 1].id)
    return prevCompleted && prevExamOk
  }

  // 检查当前课时是否被锁定
  const isCurrentLessonLocked = () => {
    if (currentLessonIndex === 0) return false // 第一课时不锁定
    return !canStudyCurrentLesson()
  }

  // 检查是否可跳转到指定课时：上一课时学习完成且考试通过
  const canJumpToLesson = (lessonIndex: number) => {
    if (!course || !course.lessons || lessonIndex < 0 || lessonIndex >= course.lessons.length) return false
    if (lessonIndex === 0) return true
    const prevLesson = course.lessons[lessonIndex - 1]
    return completedLessons.has(lessonProgressKey(prevLesson.id)) && hasPassedExamForLesson(prevLesson.id)
  }

  // 检查是否可以参加考试：已完成学习则直接允许，否则按时长判断
  const canTakeExam = () => {
    const lesson = course?.lessons?.[currentLessonIndex]
    if (!lesson) return false
    if (completedLessons.has(lessonProgressKey(lesson.id))) return true
    const requiredTime = lesson.duration * 60 // 所需学习时间（秒）
    return studyTime >= requiredTime
  }

  /** 「全部课时」侧栏：某课时是否已达参加该课考试的时长（当前课用实时 studyTime，其它课用已持久化学时） */
  const canTakeExamForLesson = (lesson: any, lessonIndex: number) => {
    if (!lesson) return false
    const lk = lessonProgressKey(lesson.id)
    if (completedLessons.has(lk)) return true
    const requiredTime = Math.max(0, Number(lesson.duration || 0) * 60)
    if (lessonIndex === currentLessonIndex) {
      return studyTime >= requiredTime
    }
    const allowResume = !!(course as any)?.allowResumeExit
    const learned = lessonLearnedForDisplay(lesson.id, requiredTime, lessonDurations, completedLessons.has(lk), allowResume)
    return learned >= requiredTime
  }

  // 当前课程下的考试列表（DB 时异步加载）
  const [courseExams, setCourseExams] = useState<any[]>([])
  /** 我的考试记录是否已从服务端拉完；未完成前不因「考试未通过」锁下一课时，避免误判 */
  const [examResultsLoadState, setExamResultsLoadState] = useState<'idle' | 'loading' | 'done'>('idle')
  useEffect(() => {
    if (!course?.id) {
      setCourseExams([])
      return
    }
    const cid = String(course.id)
    const load = async () => {
      const list = await dataService.getExamsAsync(cid, 'lesson')
      // 课程学习页处于“已分配课程”上下文，只要课时绑定了考试就应显示参加考试按钮，
      // 不再额外要求考试单独发布/分配，避免课程已发布但课时考试按钮消失。
      setCourseExams(Array.isArray(list) ? list : [])
    }
    load()
  }, [course?.id])

  useEffect(() => {
    if (!user?.id) {
      setMyExamResults([])
      setExamResultsLoadState('done')
      return
    }
    setExamResultsLoadState('loading')
    dataService.getMyExamResultsAsync()
      .then((rows) => setMyExamResults(Array.isArray(rows) ? rows : []))
      .catch(() => setMyExamResults([]))
      .finally(() => setExamResultsLoadState('done'))
  }, [user?.id, courseExams.length])

  const courseRef = useRef(course)
  const currentLessonIndexRef = useRef(currentLessonIndex)
  const reviewModeRef = useRef(reviewMode)
  const courseExamsRef = useRef(courseExams)
  const myExamResultsRef = useRef(myExamResults)
  const userRef = useRef(user)
  const examResultsLoadStateRef = useRef(examResultsLoadState)
  courseRef.current = course
  currentLessonIndexRef.current = currentLessonIndex
  reviewModeRef.current = reviewMode
  courseExamsRef.current = courseExams
  myExamResultsRef.current = myExamResults
  userRef.current = user
  examResultsLoadStateRef.current = examResultsLoadState

  useLayoutEffect(() => {
    const raw = (location.state as { openLessonId?: string } | undefined)?.openLessonId
    if (raw != null && String(raw).trim()) pendingOpenLessonIdRef.current = String(raw).trim()
  }, [location.state])

  // 课程评论（仅后端课程）
  const loadComments = async () => {
    if (!course?.id || !(course as any).fromApi) return
    const cid = Number(course.id)
    if (!Number.isInteger(cid)) return
    setCommentsLoading(true)
    try {
      const list = await getCourseComments(cid)
      setCourseComments(Array.isArray(list) ? list : [])
    } catch (_) {
      setCourseComments([])
    } finally {
      setCommentsLoading(false)
    }
  }
  useEffect(() => {
    loadComments()
  }, [course?.id, (course as any)?.fromApi])

  // 课时点赞/点踩（与评论无关）：用 course + currentLessonIndex 推导，避免在 currentLesson 声明前使用
  useEffect(() => {
    const lesson = course?.lessons?.[currentLessonIndex]
    if (!lesson?.id || !(course as any)?.fromApi) {
      setLessonReactionState({ likeCount: 0, dislikeCount: 0, myReaction: null })
      return
    }
    const lid = Number(lesson.id)
    if (!Number.isInteger(lid)) return
    getLessonReaction(lid)
      .then(r => setLessonReactionState({ likeCount: r.likeCount ?? 0, dislikeCount: r.dislikeCount ?? 0, myReaction: r.myReaction ?? null }))
      .catch(() => setLessonReactionState({ likeCount: 0, dislikeCount: 0, myReaction: null }))
  }, [course?.id, course?.lessons, currentLessonIndex, (course as any)?.fromApi])

  // 获取当前课时的考试
  const getCurrentExam = () => {
    if (!course || !course.lessons?.length) return null
    const lesson = course.lessons[currentLessonIndex]
    if (!lesson) return null
    return courseExams.find((exam: any) => String(exam.lessonId) === String(lesson.id)) || null
  }

  // 处理学习时间更新（仅在点击开始学习且文件加载完成后计时）
  // 注意：不要把 timeLeft 放进依赖数组。每秒 timeLeft 变化会整段 effect 重跑、clearInterval 再 setInterval，
  // 容易造成倒计时“偶尔不走”或丢秒。用函数式 setState 读上一秒即可。
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined
    if (!reviewMode && hasStartedLesson && isFileReady && isPlaying && course && course.lessons && course.lessons.length > 0) {
      const currentLesson = course.lessons[currentLessonIndex]
      if (!currentLesson) return

      const requiredTime = currentLesson.duration * 60
      const lessonKey = lessonProgressKey(currentLesson.id)
      const courseIdNum = Number(course.id)

      interval = setInterval(() => {
        if (timeLeftRef.current <= 0) {
          setIsPlaying(false)
          return
        }
        setTimeLeft(prev => {
          if (prev <= 0) return prev
          if (prev <= 1) {
            setIsPlaying(false)
            return 0
          }
          return prev - 1
        })
        setStudyTime(prev => {
          const newTime = prev + 1
          setLessonDurations((prevDurations) => {
            const nextLessonDurations = {
              ...prevDurations,
              [lessonKey]: newTime,
            }
            lessonDurationsRef.current = nextLessonDurations
            const completedSnap = completedLessonsRef.current
            const allowResume = !!(course as any)?.allowResumeExit
            const lessons = course.lessons || []
            const nextForSave = lessonDurationsForPersistence(lessons, completedSnap, nextLessonDurations, allowResume)
            const totalLearned = totalSecondsFromLessonDurations(nextForSave)
            // 学习中每 10 秒落库一次，避免直接离开页面导致进度丢失
            if (newTime > 0 && newTime % 10 === 0) {
              void setLearningProgress(courseIdNum, {
                completedLessons: Array.from(completedSnap),
                totalDurationSeconds: totalLearned,
                lessonDurations: nextForSave,
              })
            }
            // 达到学习时长要求时，标记课时已完成（不在这里切换课时）
            const currentLessonKey = lessonProgressKey(currentLesson.id)
            if (newTime >= requiredTime && !completedSnap.has(currentLessonKey)) {
              const newCompletedLessons = new Set(completedSnap)
              newCompletedLessons.add(currentLessonKey)
              setCompletedLessons(newCompletedLessons)
              completedLessonsRef.current = newCompletedLessons
              const nextForSaveDone = lessonDurationsForPersistence(
                lessons,
                newCompletedLessons,
                nextLessonDurations,
                allowResume
              )
              void setLearningProgress(courseIdNum, {
                completedLessons: Array.from(newCompletedLessons),
                totalDurationSeconds: totalSecondsFromLessonDurations(nextForSaveDone),
                lessonDurations: nextForSaveDone,
              })
              // 达标瞬间已 setLearningProgress；微任务再落库一次 + 弹引导（弹窗仅提示，完成状态不依赖点击）
              queueMicrotask(() => {
                if (reviewModeRef.current || !userRef.current) return
                const c = courseRef.current
                if (!c?.id || Number(c.id) !== courseIdNum) return
                const lesList = c.lessons || []
                const allowR = !!(c as any)?.allowResumeExit
                const doneSet = completedLessonsRef.current
                const d2 = lessonDurationsForPersistence(lesList, doneSet, lessonDurationsRef.current, allowR)
                void setLearningProgress(courseIdNum, {
                  completedLessons: Array.from(doneSet),
                  totalDurationSeconds: totalSecondsFromLessonDurations(d2),
                  lessonDurations: d2,
                })
                const idx = currentLessonIndexRef.current
                const les = c?.lessons?.[idx]
                if (!les) return
                const lk = lessonProgressKey(les.id)
                if (lessonCompletionModalLessonKeyRef.current === lk) return
                lessonCompletionModalLessonKeyRef.current = lk
                const examOk = hasPassedExamForLessonSnapshot(
                  c,
                  courseExamsRef.current,
                  myExamResultsRef.current,
                  les.id,
                  examResultsLoadStateRef.current === 'done'
                )
                if (!examOk) {
                  setLessonFlowModal('need_exam')
                  return
                }
                if (idx < c.lessons.length - 1) {
                  setLessonFlowModal('confirm_next')
                } else {
                  setLessonFlowModal('all_done')
                }
              })
            }
            return nextLessonDurations
          })
          return newTime
        })
      }, 1000)
    }
    return () => {
      if (interval) clearInterval(interval)
    }
  }, [reviewMode, hasStartedLesson, isFileReady, isPlaying, course, currentLessonIndex])

  const loadCourse = async () => {
    try {
      const cId = courseId
      if (cId && dataService.isDbId(cId)) {
        const numId = Number(cId)
        const apiCourse = await getCourseApi(numId)
        if (apiCourse && apiCourse.lessons && apiCourse.lessons.length > 0) {
          setCourse({ ...apiCourse, fromApi: true })
          setCurrentLessonIndex(0)
          setTimeLeft(apiCourse.lessons[0].duration * 60)
          return
        }
      }
      setCourse(null)
      alert('课程不存在')
      navigate('/employee/courses')
    } catch (error) {
      console.error('加载课程失败:', error)
      setCourse(null)
      navigate('/employee/courses')
    }
  }

  const loadProgress = async () => {
    try {
      if (!course?.id) return
      const cid = Number(course.id)
      const myGen = ++loadProgressGenerationRef.current
      const progress = await getLearningProgress(cid)
      if (myGen !== loadProgressGenerationRef.current) return
      if (Number(course?.id) !== cid) return
      // 请求发出后用户可能已学完课时并点「下一课」；若仍用旧服务端列表覆盖，会误判锁定。与本地 ref 取并集再应用。
      const serverCompleted = new Set((progress.completedLessons || []).map((x: any) => String(x)))
      const mergedCompleted = new Set([...serverCompleted, ...completedLessonsRef.current])
      completedLessonsRef.current = mergedCompleted
      setCompletedLessons(mergedCompleted)
      const progressLessonDurations = Object.fromEntries(
        Object.entries(progress.lessonDurations || {}).map(([lessonId, seconds]) => [String(lessonId), Math.max(0, Number(seconds) || 0)])
      )
      const refDur = lessonDurationsRef.current
      const mergedRawDurations: Record<string, number> = { ...progressLessonDurations }
      for (const [k, v] of Object.entries(refDur)) {
        const sec = Math.max(0, Number(v) || 0)
        mergedRawDurations[String(k)] = Math.max(mergedRawDurations[String(k)] || 0, sec)
      }
      const lessons = course?.lessons || []
      const allowResumeExit = !!(course as any)?.allowResumeExit
      const persistedDurations = lessonDurationsForPersistence(
        lessons,
        mergedCompleted,
        mergedRawDurations,
        allowResumeExit
      )
      setLessonDurations(persistedDurations)
      lessonDurationsRef.current = persistedDurations
      const hadStrayPartial =
        !allowResumeExit &&
        lessons.length > 0 &&
        lessons.some((l: any) => {
          const k = lessonProgressKey(l.id)
          if (mergedCompleted.has(k)) return false
          return Math.max(0, Number(mergedRawDurations[k] ?? mergedRawDurations[String(l.id)] ?? 0) || 0) > 0
        })
      if (hadStrayPartial) {
        void setLearningProgress(cid, {
          completedLessons: Array.from(mergedCompleted),
          totalDurationSeconds: totalSecondsFromLessonDurations(persistedDurations),
          lessonDurations: persistedDurations,
        })
      }
      if (lessons.length > 0) {
        const firstIncomplete = lessons.findIndex((l: any) => !mergedCompleted.has(lessonProgressKey(l.id)))
        const idx = firstIncomplete >= 0 ? firstIncomplete : 0
        if (idx !== currentLessonIndex) setCurrentLessonIndex(idx)
        const targetLesson = lessons[idx]
        const required = Number(targetLesson?.duration || 0) * 60
        const restored = Math.min(
          required,
          Math.max(0, Number(persistedDurations[lessonProgressKey(targetLesson?.id)] || 0))
        )
        setStudyTime(allowResumeExit ? restored : 0)
        setTimeLeft(allowResumeExit ? Math.max(0, required - restored) : required)
      }

      const openKey = pendingOpenLessonIdRef.current
      if (openKey && courseId) {
        if (lessons.length > 0) {
          const wantIdx = lessons.findIndex((l: any) => lessonProgressKey(l.id) === lessonProgressKey(openKey))
          const examReady = examResultsLoadStateRef.current === 'done'
          const canOpen =
            wantIdx >= 0 &&
            canJumpToLessonSnapshot(
              course,
              wantIdx,
              mergedCompleted,
              courseExamsRef.current,
              myExamResultsRef.current,
              examReady
            )
          if (canOpen) {
            const targetLesson = lessons[wantIdx]
            const required = Number(targetLesson?.duration || 0) * 60
            const lk = lessonProgressKey(targetLesson?.id)
            const completed = mergedCompleted.has(lk)
            const learned = lessonLearnedForDisplay(
              targetLesson.id,
              required,
              persistedDurations,
              completed,
              allowResumeExit
            )
            setVideoPauseRequestId((n) => n + 1)
            setCurrentLessonIndex(wantIdx)
            setStudyTime(allowResumeExit ? learned : 0)
            setTimeLeft(allowResumeExit ? Math.max(0, required - learned) : required)
            setHasStartedLesson(false)
            setIsFileReady(false)
            fileLoadedRef.current = false
            setIsPlaying(false)
          }
        }
        pendingOpenLessonIdRef.current = null
        if ((location.state as { openLessonId?: string } | undefined)?.openLessonId) {
          navigate(`/employee/learning/${courseId}`, { replace: true, state: {} })
        }
      }
    } catch (error) {
      console.error('加载学习进度失败:', error)
    }
  }

  const saveProgress = async () => {
    try {
      if (!course?.id) return
      const allow = !!(course as any)?.allowResumeExit
      const lessons = course.lessons || []
      const completedSnap = completedLessonsRef.current
      const d = lessonDurationsForPersistence(lessons, completedSnap, lessonDurationsRef.current, allow)
      await setLearningProgress(Number(course.id), {
        completedLessons: Array.from(completedSnap),
        totalDurationSeconds: totalSecondsFromLessonDurations(d),
        lessonDurations: d,
      })
    } catch (error) {
      console.error('保存学习进度失败:', error)
    }
  }

  /** 弹窗出现即表示该课时时长已达标：强制记为完成并写满应学秒数，避免计时/ref 与后端不一致 */
  const forceMarkLessonStudyCompleted = (lessonIndex: number) => {
    const c = courseRef.current
    const les = c?.lessons?.[lessonIndex]
    if (!les) return
    const fk = lessonProgressKey(les.id)
    const reqSec = Math.max(0, Math.floor(Number(les.duration || 0) * 60))
    const prevSec = Math.max(
      0,
      Number(lessonDurationsRef.current[fk] ?? lessonDurationsRef.current[String(les.id)] ?? 0) || 0
    )
    const nextDur = { ...lessonDurationsRef.current }
    nextDur[fk] = reqSec > 0 ? Math.max(prevSec, reqSec) : Math.max(prevSec, 0)
    lessonDurationsRef.current = nextDur
    setLessonDurations(nextDur)
    const nextDone = new Set(completedLessonsRef.current)
    nextDone.add(fk)
    completedLessonsRef.current = nextDone
    setCompletedLessons(nextDone)
    if (lessonIndex === currentLessonIndexRef.current && reqSec > 0) {
      setStudyTime((st) => Math.max(st, reqSec))
    }
  }

  /** 弹窗仅引导下一步；完成状态已在达标时已落库。此处仅同步修正本机展示（幂等）后执行 after */
  const closeLessonFlowModalThen = (after: () => void) => {
    forceMarkLessonStudyCompleted(currentLessonIndexRef.current)
    after()
  }

  const handleNextLesson = () => {
    setLessonFlowModal(null)
    if (!course || currentLessonIndex >= course.lessons.length - 1) return
    const c = course
    const fromIndex = currentLessonIndex
    const newLessonIndex = fromIndex + 1
    const nextLesson = c.lessons[newLessonIndex]
    forceMarkLessonStudyCompleted(fromIndex)
    void (async () => {
      try {
        await saveProgress()
      } catch (_) {
        /* saveProgress 已内部打日志 */
      }
      setCurrentLessonIndex(newLessonIndex)
      setIsPlaying(false)
      setHasStartedLesson(false)
      setIsFileReady(false)
      fileLoadedRef.current = false
      if (nextLesson) {
        const required = Number(nextLesson.duration || 0) * 60
        const restored = Math.min(
          required,
          Math.max(0, Number(lessonDurationsRef.current[lessonProgressKey(nextLesson.id)] || 0))
        )
        if ((c as any)?.allowResumeExit) {
          setStudyTime(restored)
          setTimeLeft(Math.max(0, required - restored))
        } else {
          setStudyTime(0)
          setTimeLeft(required)
        }
      }
    })()
  }

  // 处理重新学习
  const handleRelearn = () => {
    try {
      if (course?.id) {
        void setLearningProgress(Number(course.id), { completedLessons: [], totalDurationSeconds: 0, lessonDurations: {} })
      }
      setCompletedLessons(new Set())
      setLessonDurations({})
      lessonDurationsRef.current = {}
      setStudyTime(0)
      setCurrentLessonIndex(0)
      if (course && course.lessons.length > 0) {
        setTimeLeft(course.lessons[0].duration * 60)
      }
      setIsPlaying(false)
      setHasStartedLesson(false)
      setIsFileReady(false)
      fileLoadedRef.current = false
      lessonCompletionModalLessonKeyRef.current = null
      setLessonFlowModal(null)
    } catch (error) {
      console.error('重新学习失败:', error)
      alert('重新学习失败，请刷新页面重试')
    }
  }

  // 检查当前课时对应考试是否已通过（同一考试多次参加只要有一次通过即视为通过）
  const hasPassedExamForLesson = (lessonId: string | number) => {
    if (!course) return true
    const lk = lessonProgressKey(lessonId)
    const examForLesson = courseExams.find((exam: any) => lessonProgressKey(exam.lessonId) === lk)
    if (!examForLesson) return true
    // 成绩未拉取完时不按「未通过」锁课，否则学完点下一课会误进锁定页
    if (examResultsLoadState !== 'done') return true
    return myExamResults.some((r: any) => String(r.examId) === String(examForLesson.id) && !!r.passed)
  }

  const getExamForLessonId = (lessonId: string | number) =>
    courseExams.find((exam: any) => lessonProgressKey(exam.lessonId) === lessonProgressKey(lessonId)) || null

  /** 仅当成绩已加载且存在「通过」记录时为 true（用于按钮文案，避免加载中误判为已通过） */
  const isLessonExamPassedStrict = (lessonId: string | number) => {
    const ex = getExamForLessonId(lessonId)
    if (!ex?.id) return false
    if (examResultsLoadState !== 'done') return false
    return myExamResults.some((r: any) => String(r.examId) === String(ex.id) && !!r.passed)
  }

  const buildCourseExamNavState = (lessonId: string | number) =>
    courseId
      ? ({ fromCourseLearning: true as const, courseId: String(courseId), lessonId: lessonProgressKey(lessonId) })
      : undefined

  const currentLessonContainsVideo = () => lessonHasPlayableVideo(course?.lessons?.[currentLessonIndex])

  /** 打开「全部课时」：视频课先强制暂停原生播放器，避免返回后仍在播但计时已停 */
  const openAllLessonsPanel = () => {
    if (currentLessonContainsVideo()) {
      setVideoPauseRequestId((n) => n + 1)
      setIsPlaying(false)
    }
    setShowLessonList(true)
  }

  // 课件文件加载完成回调：在已点击开始学习时标记就绪
  // 视频：计时仅在实际播放时进行（isPlaying），但「课件就绪」不能与 onCanPlay 强绑定——
  // 预缓冲阶段可能在点击「开始学习」之前就触发过 canplay，之后浏览器不再触发，导致一直卡在「加载中」。
  const handleLessonFileLoaded = () => {
    fileLoadedRef.current = true
    if (!hasStartedLesson) return
    if (currentLessonContainsVideo()) {
      setIsFileReady(true)
      return
    }
    if (!isFileReady) {
      setIsFileReady(true)
      setIsPlaying(true)
    }
  }

  const handleMediaPlay = () => { setIsPlaying(true) }
  const handleMediaPause = () => { setIsPlaying(false) }

  // 课时切屏检测：除“媒体转换中”外均计次；允许中途退出时，主动退出课程不计切屏。
  useEffect(() => {
    if (!hasStartedLesson || !course?.lessons?.length) return
    const lesson = course.lessons[currentLessonIndex] as any
    if (lesson?.tabSwitchCheckEnabled === false) return
    const limit = typeof lesson?.tabSwitchLimit === 'number' ? lesson.tabSwitchLimit : 3
    if (limit <= 0) return
    const requiredTime = (lesson?.duration ?? 0) * 60

    const onLeave = () => {
      if (isMediaConverting) return // 转换中允许切屏
      if ((course as any)?.allowResumeExit && exitingRef.current) return // 主动退出课程不计切屏
      if (tabSwitchLeftRef.current) return
      tabSwitchLeftRef.current = true
      tabSwitchCountRef.current += 1
      setIsPlaying(false) // 暂停计时（仅播放中计时）
      setVideoPauseRequestId((n) => n + 1) // 同步暂停原生 video，并弹出切屏提示
      const count = tabSwitchCountRef.current
      if (count >= limit) {
        tabSwitchCountRef.current = 0
        tabSwitchLeftRef.current = false
        setShowResumeModal(false)
        setHasStartedLesson(false)
        setStudyTime(0)
        setTimeLeft(requiredTime)
        setIsFileReady(false)
        fileLoadedRef.current = false
        alert('因切屏次数达到上限，已退出当前课时学习。')
        return
      }
      setShowResumeModal(true)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') onLeave()
      // 回到页面时不自动清除 leftRef，等用户点击切屏弹窗「确定」
    }
    const onBlur = () => {
      // 点击学习区域内的预览容器（如 iframe/embed/object）会触发 blur，
      // 这不应算作切屏；仅在确实离开当前学习上下文时计次。
      window.setTimeout(() => {
        if (document.visibilityState === 'hidden') {
          onLeave()
          return
        }
        const activeTag = (document.activeElement?.tagName || '').toUpperCase()
        // 操作视频/音频控件时浏览器可能触发 blur，这不应计为切屏
        const isPreviewFocusOnly =
          activeTag === 'IFRAME' ||
          activeTag === 'EMBED' ||
          activeTag === 'OBJECT' ||
          activeTag === 'VIDEO' ||
          activeTag === 'AUDIO'
        if (isPreviewFocusOnly && document.hasFocus()) return
        onLeave()
      }, 0)
    }
    const onFocus = () => {}
    const onPageHide = () => { onLeave() }
    const onBeforeUnload = () => {
      if ((course as any)?.allowResumeExit) exitingRef.current = true
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('blur', onBlur)
    window.addEventListener('focus', onFocus)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('beforeunload', onBeforeUnload)
      exitingRef.current = false
    }
  }, [hasStartedLesson, course, currentLessonIndex, isMediaConverting])

  // 课程来自后端 API 时，用「课时+文件索引」接口预览/下载（本地或 S3 均由后端统一处理）
  const fromApi = !!(course && (course as any).fromApi)
  const currentLesson = course?.lessons?.[currentLessonIndex]
  const currentLessonTabSwitchLimit = Number((currentLesson as any)?.tabSwitchLimit ?? 3)
  const currentLessonTabSwitchEnabled =
    (currentLesson as any)?.tabSwitchCheckEnabled !== false && currentLessonTabSwitchLimit > 0

  // 渲染文件预览（fileIndex 用于 API 模式下的 lesson file 接口）
  const renderFilePreview = (file: any, fileIndex: number = 0) => {
    try {
      let fileUrl = file.url
      if (!fileUrl && file.content) {
        try {
          const base64Content = file.content
          const mimeType = file.type || 'application/octet-stream'
          fileUrl = `data:${mimeType};base64,${base64Content}`
        } catch (parseError) {
          console.warn('无法解析文件内容:', parseError)
        }
      }

      if (fromApi && currentLesson && (fileUrl || file.name)) {
        const previewApiUrl = getLessonFilePreviewUrl(currentLesson.id, fileIndex)
        const downloadApiUrl = getLessonFileDownloadUrl(currentLesson.id, fileIndex)
        return (
          <ExternalFilePreview
            key={`lesson-${currentLesson.id}-file-${fileIndex}`}
            file={{ ...file, url: fileUrl || previewApiUrl }}
            previewApiUrl={previewApiUrl}
            downloadApiUrl={downloadApiUrl}
            onLoaded={handleLessonFileLoaded}
            remainingSeconds={timeLeft}
            onDownload={() => {}}
            onMediaPlay={handleMediaPlay}
            onMediaPause={handleMediaPause}
            onMediaConverting={setIsMediaConverting}
            videoPauseRequestId={videoPauseRequestId}
          />
        )
      }

      const isExternal = fileUrl && (fileUrl.startsWith('http://') || fileUrl.startsWith('https://'))

      if (!fileUrl) {
        return (
          <div className="bg-red-50 p-4 rounded-lg border border-red-200">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-3">
                <File className="h-6 w-6 text-red-500" />
                <div>
                  <h4 className="font-semibold text-red-900">{file.name}</h4>
                  <p className="text-red-800 text-sm">文件预览不可用</p>
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  const content = file.content || '文件内容不可用'
                  const blob = new Blob([content], { type: 'text/plain' })
                  const url = URL.createObjectURL(blob)
                  const link = document.createElement('a')
                  link.href = url
                  link.download = file.name || 'unknown_file.txt'
                  link.click()
                  URL.revokeObjectURL(url)
                }}
                className="text-red-600 border-red-600 hover:bg-red-50"
              >
                下载文件
              </Button>
            </div>
          </div>
        )
      }

      if (isExternal) {
        return (
          <ExternalFilePreview
            key={`lesson-${currentLesson?.id ?? 'x'}-ext-${fileIndex}-${(file.url || '').slice(0, 48)}`}
            file={file}
            onLoaded={handleLessonFileLoaded}
            remainingSeconds={timeLeft}
            onDownload={() => {}}
            onMediaPlay={handleMediaPlay}
            onMediaPause={handleMediaPause}
            onMediaConverting={setIsMediaConverting}
            videoPauseRequestId={videoPauseRequestId}
          />
        )
      }

      return (
        <FilePreview
          fileName={file.name}
          fileType={file.type || 'application/octet-stream'}
          fileSize={file.size || 0}
          fileUrl={fileUrl}
          onLoaded={handleLessonFileLoaded}
          remainingSeconds={timeLeft}
          onDownload={() => {
            const link = document.createElement('a')
            link.href = fileUrl
            link.download = file.name
            link.click()
          }}
          onMediaPlay={handleMediaPlay}
          onMediaPause={handleMediaPause}
          onConversionChange={setIsMediaConverting}
          videoPauseRequestId={videoPauseRequestId}
        />
      )
    } catch (error) {
      console.error('渲染文件预览失败:', error)
      return (
        <div className="bg-red-50 p-4 rounded-lg border border-red-200">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-3">
              <File className="h-6 w-6 text-red-500" />
              <div>
                <h4 className="font-semibold text-red-900">{file.name}</h4>
                <p className="text-red-800 text-sm">文件预览失败</p>
              </div>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                // 尝试创建一个简单的文本文件下载
                const content = file.content || '文件内容不可用'
                const blob = new Blob([content], { type: 'text/plain' })
                const url = URL.createObjectURL(blob)
                const link = document.createElement('a')
                link.href = url
                link.download = file.name || 'unknown_file.txt'
                link.click()
                URL.revokeObjectURL(url)
              }}
              className="text-red-600 border-red-600 hover:bg-red-50"
            >
              下载文件
            </Button>
          </div>
        </div>
      )
    }
  }

  if (!course) {
    return (
      <div className="text-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600 mx-auto"></div>
        <p className="text-gray-600 mt-4">加载课程中...</p>
        <p className="text-sm text-gray-500 mt-2">如果长时间显示此页面，请检查课程是否存在</p>
      </div>
    )
  }

  // 仅当课程非来自 API（如本地/外链数据）且含外链 PPT/Word 时才会 prewarming；正式发布课程在发布时已完成转换，此处不会进入
  if (prewarmStatus === 'prewarming') {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] text-gray-600">
        <div className="animate-spin rounded-full h-10 w-10 border-2 border-indigo-600 border-t-transparent" />
        <p className="mt-4 font-medium">正在准备课件</p>
        <p className="mt-2 text-sm text-gray-500">首次加载需转换格式并缓存，请稍候（约 10–30 秒）</p>
        <p className="mt-1 text-xs text-gray-400">完成后切换课时将直接打开，无需再等</p>
      </div>
    )
  }

  // 计算当前课时和相关数据（currentLesson 已在前面声明）
  if (!currentLesson) {
    return (
      <div className="text-center py-12 text-gray-600">
        <p>当前课时不存在，请返回课程列表重试。</p>
      </div>
    )
  }
  const currentProgress = ((currentLessonIndex + 1) / course.lessons.length) * 100
  const requiredTime = currentLesson.duration * 60
  const exam = getCurrentExam()

  // 检查当前课时是否被锁定
  if (isCurrentLessonLocked()) {
    const lockPrev = course.lessons[currentLessonIndex - 1]
    const lockPrevKey = lockPrev ? lessonProgressKey(lockPrev.id) : ''
    const lockPrevNum = currentLessonIndex
    const lockLearnedOk = !!(lockPrevKey && completedLessons.has(lockPrevKey))
    const lockExamForPrev = lockPrevKey
      ? courseExams.find((ex: any) => lessonProgressKey(ex.lessonId) === lockPrevKey) || null
      : null
    const lockExamResultsReady = examResultsLoadState === 'done'
    const lockExamPassed =
      !!lockExamForPrev &&
      lockExamResultsReady &&
      myExamResults.some((r: any) => String(r.examId) === String(lockExamForPrev.id) && !!r.passed)

    return (
      <div className="space-y-6">
        {/* 课程信息 */}
        <Card>
          <CardHeader>
            <div className="flex justify-between items-center">
              <div>
                <CardTitle className="text-2xl">{course.title}</CardTitle>
                <CardDescription>{course.description}</CardDescription>
              </div>
              <div className="text-right">
                <div className="text-sm text-gray-600">当前课时</div>
                <div className="font-semibold">
                  {currentLessonIndex + 1}/{course.lessons.length}
                </div>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <div className="w-full bg-gray-200 rounded-full h-2 mb-4">
              <div 
                className="bg-indigo-600 h-2 rounded-full" 
                style={{ width: `${currentProgress}%` }}
              ></div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="bg-blue-50 p-4 rounded-lg text-blue-900">
                <h4 className="font-semibold text-blue-900">当前课时</h4>
                <p className="text-blue-800">{currentLesson.title}</p>
              </div>
              <div className="bg-green-50 p-4 rounded-lg">
                <h4 className="font-semibold text-green-900">课时进度</h4>
                <p className="text-green-800">
                  {currentLessonIndex + 1}/{course.lessons.length}
                </p>
              </div>
              <div className="bg-purple-50 p-4 rounded-lg">
                <h4 className="font-semibold text-purple-900">总时长</h4>
                <p className="text-purple-800">
                  {course.lessons.reduce((total: number, lesson: any) => total + lesson.duration, 0)} 分钟
                </p>
              </div>
              <div className="bg-orange-50 p-4 rounded-lg">
                <h4 className="font-semibold text-orange-900">学习要求</h4>
                <p className="text-orange-800">
                  {requiredTime} 秒
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* 课时锁定提示 */}
        <Card className="border-l-4 border-red-400">
          <CardHeader>
            <CardTitle className="text-red-600">课时锁定</CardTitle>
            <CardDescription>
              {lockExamForPrev
                ? '您需要完成上一课时的学习时长，并通过绑定的课时考试后，才能学习当前课时'
                : '您需要完成上一课时的学习时长后，才能学习当前课时'}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              {lockPrev && (
                <>
                  <div className="bg-red-50 p-4 rounded-lg">
                    <h4 className="font-semibold text-red-900">锁定原因</h4>
                    <p className="text-red-800">
                      上一课时为第 {lockPrevNum} 课时，需满足「学习时长已满并已记为完成」
                      {lockExamForPrev ? '以及「课时考试通过」' : ''}。当前尚未全部满足。
                    </p>
                  </div>
                  <div className="bg-yellow-50 p-4 rounded-lg">
                    <h4 className="font-semibold text-yellow-900">上一课时（第 {lockPrevNum} 课时）条件</h4>
                    <ul className="text-yellow-800 space-y-2 mt-2">
                      <li>
                        {lockLearnedOk ? (
                          <>✅ 学习时长已满，进度已记为完成</>
                        ) : (
                          <>
                            ❌ 学习时长未满，或进度尚未保存；请先点击「前往第 {lockPrevNum} 课时」完成学习
                          </>
                        )}
                      </li>
                      {lockExamForPrev ? (
                        <li>
                          {!lockExamResultsReady ? (
                            <>⏳ 正在核对考试成绩…</>
                          ) : lockExamPassed ? (
                            <>✅ 课时考试已通过</>
                          ) : (
                            <>❌ 课时考试尚未通过</>
                          )}
                        </li>
                      ) : (
                        <li className="text-yellow-700">— 本课时未绑定考试，通过上一课时学习后即可进入当前课时</li>
                      )}
                    </ul>
                  </div>
                </>
              )}

              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  onClick={() => openAllLessonsPanel()}
                >
                  <List className="h-4 w-4 mr-2" />
                  查看所有课时
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    const prevLessonIndex = currentLessonIndex - 1
                    if (prevLessonIndex >= 0) {
                      setCurrentLessonIndex(prevLessonIndex)
                      const prevLesson = course.lessons[prevLessonIndex]
                      if (prevLesson) setTimeLeft(prevLesson.duration * 60)
                      setIsPlaying(false)
                      setHasStartedLesson(false)
                      setIsFileReady(false)
                      fileLoadedRef.current = false
                      setStudyTime(0)
                    }
                  }}
                  className="bg-blue-600 hover:bg-blue-700 text-white"
                >
                  前往第 {currentLessonIndex} 课时
                </Button>
                {lockExamForPrev && lockExamResultsReady && !lockExamPassed && lockExamForPrev.id && lockPrev && (
                  <Button
                    className="bg-amber-600 hover:bg-amber-700 text-white"
                    onClick={() =>
                      navigate(`/employee/exams/${lockExamForPrev.id}`, { state: buildCourseExamNavState(lockPrev.id) })
                    }
                  >
                    去参加考试
                  </Button>
                )}
                <Button
                  variant="outline"
                  onClick={() => {
                    if ((course as any)?.allowResumeExit) exitingRef.current = true
                    navigate('/employee/courses')
                  }}
                  className="bg-gray-600 hover:bg-gray-700 text-white"
                >
                  返回课程列表
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* 查看所有课时面板（锁定页也可用） */}
        {showLessonList && (
          <div className="fixed inset-0 z-50 flex">
            <div className="absolute inset-0 bg-black/40" onClick={() => setShowLessonList(false)} aria-hidden />
            <div className="relative ml-auto w-full max-w-sm bg-white shadow-xl flex flex-col max-h-full">
              <div className="flex items-center justify-between p-4 border-b">
                <h3 className="font-semibold text-gray-900">全部课时</h3>
                <Button variant="ghost" size="icon" onClick={() => setShowLessonList(false)}>
                  <X className="h-5 w-5" />
                </Button>
              </div>
              <div className="flex-1 overflow-y-auto p-4 space-y-2">
                {course.lessons.map((lesson: any, index: number) => {
                  const canJump = canJumpToLesson(index)
                  const completed = completedLessons.has(lessonProgressKey(lesson.id))
                  const passedExam = hasPassedExamForLesson(lesson.id)
                  const isCurrent = index === currentLessonIndex
                  const lessonRequiredSeconds = Math.max(0, Number(lesson.duration || 0) * 60)
                  const allowResume = !!(course as any)?.allowResumeExit
                  const lessonLearnedSeconds = lessonLearnedForDisplay(
                    lesson.id,
                    lessonRequiredSeconds,
                    lessonDurations,
                    completed,
                    allowResume
                  )
                  return (
                    <div
                      key={lesson.id}
                      className={`rounded-lg border p-3 ${
                        canJump ? 'border-gray-200 bg-white hover:bg-gray-50 cursor-pointer' : 'border-gray-100 bg-gray-50 cursor-not-allowed opacity-75'
                      } ${isCurrent ? 'ring-2 ring-indigo-500' : ''}`}
                      onClick={() => {
                        if (!canJump) return
                        setVideoPauseRequestId((n) => n + 1)
                        setCurrentLessonIndex(index)
                        setTimeLeft(Math.max(0, lessonRequiredSeconds - lessonLearnedSeconds))
                        setHasStartedLesson(false)
                        setIsFileReady(false)
                        fileLoadedRef.current = false
                        setStudyTime(allowResume ? lessonLearnedSeconds : 0)
                        setIsPlaying(false)
                        saveProgress()
                        setShowLessonList(false)
                      }}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-gray-900">第 {index + 1} 课时</span>
                        {completed && <span className="text-xs bg-green-100 text-green-800 px-2 py-0.5 rounded">学习已完成</span>}
                        {completed && !passedExam && <span className="text-xs bg-amber-100 text-amber-800 px-2 py-0.5 rounded">考试未通过</span>}
                        {!canJump && <span className="text-xs text-gray-500">未解锁</span>}
                      </div>
                      <p className="text-sm text-gray-600 mt-1 truncate">{lesson.title}</p>
                      <div className="mt-2">
                        <div className="text-xs text-gray-600 mb-1">
                          已学习 {formatSeconds(lessonLearnedSeconds)} / {formatSeconds(lessonRequiredSeconds)}
                        </div>
                        <div className="h-1.5 w-full bg-gray-200 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-indigo-600 rounded-full"
                            style={{ width: `${Math.min(100, Math.round((lessonLearnedSeconds / Math.max(1, lessonRequiredSeconds)) * 100))}%` }}
                          />
                        </div>
                      </div>
                      {(() => {
                        const ex = getExamForLessonId(lesson.id)
                        if (!ex?.id) return null
                        const passed = isLessonExamPassedStrict(lesson.id)
                        const examDisabled = !canJump
                        const takeDisabled = examDisabled || !canTakeExamForLesson(lesson, index)
                        return (
                          <div className="mt-2 flex flex-wrap gap-2" onClick={(e) => e.stopPropagation()}>
                            {passed ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-8 text-xs shrink-0"
                                disabled={examDisabled}
                                title={examDisabled ? '请先完成上一课时学习与考试，解锁本课时后再查看' : undefined}
                                onClick={() => {
                                  if (examDisabled) return
                                  navigate(`/employee/exams/result/${ex.id}`, {
                                    state: courseId ? { fromCourseLearning: true, courseId: String(courseId) } : undefined,
                                  })
                                  setShowLessonList(false)
                                }}
                              >
                                查看考试详情
                              </Button>
                            ) : (
                              <Button
                                type="button"
                                size="sm"
                                className="h-8 text-xs shrink-0 bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50 disabled:pointer-events-none"
                                disabled={takeDisabled}
                                title={
                                  examDisabled
                                    ? '请先完成上一课时学习与考试，解锁本课时后再参加考试'
                                    : !canTakeExamForLesson(lesson, index)
                                      ? '请先完成本课时学习时长要求'
                                      : undefined
                                }
                                onClick={() => {
                                  if (takeDisabled) return
                                  navigate(`/employee/exams/${ex.id}`, { state: buildCourseExamNavState(lesson.id) })
                                  setShowLessonList(false)
                                }}
                              >
                                参加考试
                              </Button>
                            )}
                          </div>
                        )
                      })()}
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* 切屏：视频课需在播放器内手动恢复播放；文档课点击「确定」即恢复计时 */}
      {showResumeModal && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-xl max-w-md w-full p-6 text-center">
            <p className="text-lg font-medium text-gray-800 mb-2">您已切屏</p>
            <p className="text-sm text-gray-600 mb-1">
              已切屏 {tabSwitchCountRef.current} 次，共 {currentLessonTabSwitchLimit} 次后将关闭课程学习。
            </p>
            <p className="text-sm text-gray-600 mb-4">
              {currentLessonContainsVideo()
                ? '已暂停播放与计时。请点击「确定」关闭本提示，然后在课件播放器中手动点击「播放」，才会继续播放并计时。'
                : '已暂停计时。请点击「确定」继续学习并恢复倒计时。'}
            </p>
            <Button
              className="bg-indigo-600 hover:bg-indigo-700 text-white w-full"
              onClick={() => {
                tabSwitchLeftRef.current = false
                setShowResumeModal(false)
                if (hasStartedLesson && isFileReady && !currentLessonContainsVideo()) {
                  setIsPlaying(true)
                }
              }}
            >
              确定
            </Button>
          </div>
        </div>
      )}
      {lessonFlowModal && (
        <div className="fixed inset-0 z-[210] flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-xl max-w-md w-full p-6">
            {lessonFlowModal === 'confirm_next' && (
              <>
                <p className="text-lg font-medium text-gray-900 mb-2">课时学习完成</p>
                <p className="text-sm text-gray-600 mb-6">
                  本课时未绑定考试，学习进度已自动保存。您可进入下一课时继续学习，或留在本课时复习。
                </p>
                <div className="flex gap-3 justify-end">
                  <Button
                    variant="outline"
                    onClick={() => closeLessonFlowModalThen(() => setLessonFlowModal(null))}
                  >
                    留在本课时
                  </Button>
                  <Button className="bg-indigo-600 hover:bg-indigo-700 text-white" onClick={() => handleNextLesson()}>
                    进入下一课时
                  </Button>
                </div>
              </>
            )}
            {lessonFlowModal === 'all_done' && (
              <>
                <p className="text-lg font-medium text-gray-900 mb-2">恭喜您完成全部课时学习</p>
                <p className="text-sm text-gray-600 mb-6">您已完成本课程全部课时的学习时长要求。</p>
                <div className="flex justify-end">
                  <Button
                    className="bg-indigo-600 hover:bg-indigo-700 text-white"
                    onClick={() => closeLessonFlowModalThen(() => setLessonFlowModal(null))}
                  >
                    确定
                  </Button>
                </div>
              </>
            )}
            {lessonFlowModal === 'need_exam' && (
              <>
                <p className="text-lg font-medium text-gray-900 mb-2">课时学习完成</p>
                <p className="text-sm text-gray-600 mb-6">
                  本课时已满足学习时长要求，且绑定了课时考试。请先通过考试后再进入下一课时。是否现在前往参加考试？
                </p>
                <div className="flex gap-3 justify-end">
                  <Button
                    variant="outline"
                    onClick={() => closeLessonFlowModalThen(() => setLessonFlowModal(null))}
                  >
                    稍后
                  </Button>
                  <Button
                    className="bg-indigo-600 hover:bg-indigo-700 text-white"
                    onClick={() => {
                      const ex = getCurrentExam()
                      const les = course?.lessons?.[currentLessonIndex]
                      closeLessonFlowModalThen(() => {
                        setLessonFlowModal(null)
                        if (ex?.id && les) navigate(`/employee/exams/${ex.id}`, { state: buildCourseExamNavState(les.id) })
                      })
                    }}
                  >
                    进入考试
                  </Button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {/* 课程信息 */}
      <Card>
        <CardHeader>
          <div className="flex justify-between items-center">
            <div>
              <CardTitle className="text-2xl">{course.title}</CardTitle>
              <CardDescription>{course.description}</CardDescription>
            </div>
            <div className="text-right">
              <div className="text-sm text-gray-600">当前课时</div>
              <div className="font-semibold">
                {currentLessonIndex + 1}/{course.lessons.length}
              </div>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="w-full bg-gray-200 rounded-full h-2 mb-4">
            <div 
              className="bg-indigo-600 h-2 rounded-full" 
              style={{ width: `${currentProgress}%` }}
            ></div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="bg-blue-50 p-4 rounded-lg text-blue-900">
              <h4 className="font-semibold text-blue-900">当前课时</h4>
              <p className="text-blue-800">{currentLesson.title}</p>
            </div>
            <div className="bg-green-50 p-4 rounded-lg">
              <h4 className="font-semibold text-green-900">课时进度</h4>
              <p className="text-green-800">
                {currentLessonIndex + 1}/{course.lessons.length}
              </p>
            </div>
            <div className="bg-purple-50 p-4 rounded-lg">
              <h4 className="font-semibold text-purple-900">总时长</h4>
              <p className="text-purple-800">
                {course.lessons.reduce((total: number, lesson: any) => total + lesson.duration, 0)} 分钟
              </p>
            </div>
            <div className="bg-orange-50 p-4 rounded-lg">
              <h4 className="font-semibold text-orange-900">学习要求</h4>
              <p className="text-orange-800">
                {requiredTime} 秒
              </p>
            </div>
          </div>
          {currentLessonTabSwitchEnabled && (
            <p className="mt-3 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              学习须知：本课时启用切屏检测，请勿切换窗口、标签页或操作其他显示器，达到 {currentLessonTabSwitchLimit} 次将自动退出当前课时；切屏时会暂停计时
              {currentLessonContainsVideo()
                ? '，关闭提示后请在播放器中手动点击「播放」继续。'
                : '，关闭提示后将自动继续倒计时。'}
            </p>
          )}
        </CardContent>
      </Card>

      {/* 学习内容 */}
      <Card>
        <CardHeader>
          <CardTitle>{currentLesson.title}</CardTitle>
          <CardDescription>课时内容</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-4">
            <div className="bg-gray-50 p-4 rounded-lg">
              <h4 className="font-semibold mb-2">学习内容</h4>
              <p className="text-gray-700">{currentLesson.content}</p>
            </div>

            {/* 对本课时的点赞/点踩（与评论无关） */}
            {fromApi && currentLesson?.id && Number.isInteger(Number(currentLesson.id)) && (
              <div className="flex items-center gap-4 py-2">
                <span className="text-sm text-gray-600">对本课时的评价：</span>
                <button
                  type="button"
                  className={`flex items-center gap-1 text-sm ${lessonReaction.myReaction === 'like' ? 'text-indigo-600 font-medium' : 'text-gray-500 hover:text-indigo-600'}`}
                  onClick={async () => {
                    try {
                      const next = lessonReaction.myReaction === 'like' ? null : 'like'
                      const r = await setLessonReaction(Number(currentLesson.id), next)
                      setLessonReactionState({ likeCount: r.likeCount ?? 0, dislikeCount: r.dislikeCount ?? 0, myReaction: r.myReaction ?? null })
                    } catch (_) {}
                  }}
                >
                  <ThumbsUp className="h-4 w-4" />
                  {lessonReaction.likeCount}
                </button>
                <button
                  type="button"
                  className={`flex items-center gap-1 text-sm ${lessonReaction.myReaction === 'dislike' ? 'text-red-600 font-medium' : 'text-gray-500 hover:text-red-600'}`}
                  onClick={async () => {
                    try {
                      const next = lessonReaction.myReaction === 'dislike' ? null : 'dislike'
                      const r = await setLessonReaction(Number(currentLesson.id), next)
                      setLessonReactionState({ likeCount: r.likeCount ?? 0, dislikeCount: r.dislikeCount ?? 0, myReaction: r.myReaction ?? null })
                    } catch (_) {}
                  }}
                >
                  <ThumbsDown className="h-4 w-4" />
                  {lessonReaction.dislikeCount}
                </button>
              </div>
            )}

            {/* 课件文件预览 */}
            {currentLesson.files && currentLesson.files.length > 0 && (
              <div className="bg-gray-50 p-4 rounded-lg">
                <h4 className="font-semibold mb-2">课件文件</h4>
                <div className="relative">
                  {/* 视频始终挂载（可见/不可见），进入页面即通过 Range 请求开始流式缓冲 */}
                  <div className={!hasStartedLesson && !completedLessons.has(lessonProgressKey(currentLesson.id)) ? 'invisible' : ''}>
                    <div className="space-y-4">
                      {currentLesson.files.map((file: any, index: number) => (
                        <div key={index}>
                          {renderFilePreview(file, index)}
                        </div>
                      ))}
                    </div>
                  </div>
                  {/* 开始学习按钮覆盖在预缓冲视频上方 */}
                  {!hasStartedLesson && !completedLessons.has(lessonProgressKey(currentLesson.id)) && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center bg-gray-50 z-10">
                      <p className="text-gray-700 font-medium mb-4">点击开始学习</p>
                      <Button
                        className="bg-indigo-600 hover:bg-indigo-700 text-white"
                        onClick={() => {
                          tabSwitchCountRef.current = 0
                          tabSwitchLeftRef.current = false
                          setShowResumeModal(false)
                          setHasStartedLesson(true)
                          if (!reviewMode && !((course as any)?.allowResumeExit)) setStudyTime(0)
                          // 视频：强制暂停原生 video，课件就绪但须用户点播放器「播放」后才计时；文档：点击即视为可查看并计时
                          if (currentLessonContainsVideo()) {
                            setVideoPauseRequestId((n) => n + 1)
                            setIsFileReady(true)
                            setIsPlaying(false)
                          } else {
                            setIsFileReady(true)
                            setIsPlaying(true)
                          }
                        }}
                      >
                        开始学习
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* 学习计时器（复习模式不显示） */}
            {!reviewMode && (
              <div className="bg-gray-50 p-4 rounded-lg">
                <h4 className="font-semibold mb-2">学习计时</h4>
                <div className="flex items-center">
                  <div className="flex items-center space-x-4">
                    <Clock className="h-6 w-6 text-indigo-600" />
                    <span className="text-2xl font-mono font-bold">
                      {Math.floor(timeLeft / 60).toString().padStart(2, '0')}:
                      {(timeLeft % 60).toString().padStart(2, '0')}
                    </span>
                  </div>
                </div>
                <div className="mt-2 text-sm text-gray-600">
                  已学习: {Math.floor(studyTime / 60)}:{(studyTime % 60).toString().padStart(2, '0')} / 
                  需要: {Math.floor(requiredTime / 60)}:{(requiredTime % 60).toString().padStart(2, '0')}
                  {!hasStartedLesson && !completedLessons.has(lessonProgressKey(currentLesson.id)) && '（请先点击上方“开始学习”）'}
                  {hasStartedLesson &&
                    !isFileReady &&
                    !currentLessonContainsVideo() &&
                    '（课件加载中，计时尚未开始）'}
                  {completedLessons.has(lessonProgressKey(currentLesson.id)) && '（本课时学习已完成）'}
                </div>
              </div>
            )}

            {/* 考试信息 */}
            {exam && (
              <div className="bg-yellow-50 p-4 rounded-lg border-l-4 border-yellow-400">
                <h4 className="font-semibold mb-2">课时考试</h4>
                <p className="text-sm text-yellow-800 mb-2">考试名称: {exam.title}</p>
                <p className="text-sm text-yellow-800 mb-2">考试时长: {exam.duration} 分钟</p>
                <div className="flex gap-2 flex-wrap">
                  {isLessonExamPassedStrict(currentLesson.id) ? (
                    <Button
                      variant="outline"
                      onClick={() =>
                        navigate(`/employee/exams/result/${exam.id}`, {
                          state: courseId ? { fromCourseLearning: true, courseId: String(courseId) } : undefined,
                        })
                      }
                      className="bg-white border-yellow-600 text-yellow-900 hover:bg-yellow-100"
                    >
                      查看考试详情
                    </Button>
                  ) : (
                    <Button
                      variant="outline"
                      disabled={!canTakeExam()}
                      onClick={() => navigate(`/employee/exams/${exam.id}`, { state: buildCourseExamNavState(currentLesson.id) })}
                      className="bg-yellow-600 hover:bg-yellow-700 text-white"
                    >
                      {canTakeExam() ? '参加考试' : '未达到学习时长要求'}
                    </Button>
                  )}
                </div>
              </div>
            )}

            {/* 课时导航：进入学习后左侧改为「查看所有课时」 */}
            <div className="flex justify-between">
              <Button
                variant="outline"
                onClick={() => openAllLessonsPanel()}
              >
                <List className="h-4 w-4 mr-2" />
                查看所有课时
              </Button>
              {/* 学习时长达标后通过弹窗选择是否进入下一课时 */}
              <div />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 课程评论：发布与查看，点赞/点踩（仅后端课程） */}
      {fromApi && course?.id && Number.isInteger(Number(course.id)) && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <MessageSquare className="h-5 w-5" />
              课程评论
            </CardTitle>
            <CardDescription>发布后其他用户可看到，并且可以点赞和点踩</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex gap-2">
              <textarea
                className="flex-1 min-h-[80px] rounded-md border border-gray-300 px-3 py-2 text-sm placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                placeholder="写下你的评论..."
                value={newCommentText}
                onChange={(e) => setNewCommentText(e.target.value)}
                maxLength={2000}
              />
              <Button
                className="self-end"
                disabled={!newCommentText.trim() || commentsLoading}
                onClick={async () => {
                  const content = newCommentText.trim()
                  if (!content) return
                  try {
                    await createCourseComment(Number(course.id), content)
                    setNewCommentText('')
                    loadComments()
                  } catch (e: any) {
                    alert(e?.message || '发布失败')
                  }
                }}
              >
                发布评论
              </Button>
            </div>
            <div className="border-t pt-4">
              <h4 className="font-medium text-gray-900 mb-2">查看评论</h4>
              {commentsLoading ? (
                <p className="text-sm text-gray-500">加载中...</p>
              ) : courseComments.length === 0 ? (
                <p className="text-sm text-gray-500">暂无评论，快来抢沙发～</p>
              ) : (
                <ul className="space-y-3">
                  {courseComments.map((c: any) => (
                    <li key={c.id} className="bg-gray-50 rounded-lg p-3 border border-gray-100">
                      <div className="flex justify-between items-start">
                        <span className="font-medium text-gray-900">{c.userName || '用户'}</span>
                        <span className="text-xs text-gray-500">{c.createdAt ? new Date(c.createdAt).toLocaleString() : ''}</span>
                      </div>
                      <p className="text-sm text-gray-700 mt-1 whitespace-pre-wrap">{c.content}</p>
                      <div className="flex items-center gap-3 mt-2">
                        <button
                          type="button"
                          className={`flex items-center gap-1 text-sm ${c.myReaction === 'like' ? 'text-indigo-600 font-medium' : 'text-gray-500 hover:text-indigo-600'}`}
                          onClick={async () => {
                            try {
                              const next = c.myReaction === 'like' ? null : 'like'
                              await setCommentReaction(Number(course.id), Number(c.id), next)
                              loadComments()
                            } catch (_) {}
                          }}
                        >
                          <ThumbsUp className="h-4 w-4" />
                          {c.likeCount ?? 0}
                        </button>
                        <button
                          type="button"
                          className={`flex items-center gap-1 text-sm ${c.myReaction === 'dislike' ? 'text-red-600 font-medium' : 'text-gray-500 hover:text-red-600'}`}
                          onClick={async () => {
                            try {
                              const next = c.myReaction === 'dislike' ? null : 'dislike'
                              await setCommentReaction(Number(course.id), Number(c.id), next)
                              loadComments()
                            } catch (_) {}
                          }}
                        >
                          <ThumbsDown className="h-4 w-4" />
                          {c.dislikeCount ?? 0}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* 重新学习按钮 */}
      <div className="flex justify-end">
        <Button
          variant="outline"
          onClick={handleRelearn}
          className="bg-orange-600 hover:bg-orange-700 text-white"
        >
          重新学习
        </Button>
      </div>

      {/* 查看所有课时：侧边面板，上一课时学习完成且考试通过后解锁 */}
      {showLessonList && course && (
        <div className="fixed inset-0 z-50 flex">
          <div className="absolute inset-0 bg-black/40" onClick={() => setShowLessonList(false)} aria-hidden />
          <div className="relative ml-auto w-full max-w-sm bg-white shadow-xl flex flex-col max-h-full">
            <div className="flex items-center justify-between p-4 border-b">
              <h3 className="font-semibold text-gray-900">全部课时</h3>
              <Button variant="ghost" size="icon" onClick={() => setShowLessonList(false)}>
                <X className="h-5 w-5" />
              </Button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              {course.lessons.map((lesson: any, index: number) => {
                const canJump = canJumpToLesson(index)
                const completed = completedLessons.has(lessonProgressKey(lesson.id))
                const passedExam = hasPassedExamForLesson(lesson.id)
                const isCurrent = index === currentLessonIndex
                const lessonRequiredSeconds = Math.max(0, Number(lesson.duration || 0) * 60)
                const allowResume = !!(course as any)?.allowResumeExit
                const lessonLearnedSeconds = lessonLearnedForDisplay(
                  lesson.id,
                  lessonRequiredSeconds,
                  lessonDurations,
                  completed,
                  allowResume
                )
                return (
                  <div
                    key={lesson.id}
                    className={`rounded-lg border p-3 ${
                      canJump
                        ? 'border-gray-200 bg-white hover:bg-gray-50 cursor-pointer'
                        : 'border-gray-100 bg-gray-50 cursor-not-allowed opacity-75'
                    } ${isCurrent ? 'ring-2 ring-indigo-500' : ''}`}
                    onClick={() => {
                      if (!canJump) return
                      setVideoPauseRequestId((n) => n + 1)
                      setCurrentLessonIndex(index)
                      setTimeLeft(Math.max(0, lessonRequiredSeconds - lessonLearnedSeconds))
                      setHasStartedLesson(false)
                      setIsFileReady(false)
                      fileLoadedRef.current = false
                      setStudyTime(allowResume ? lessonLearnedSeconds : 0)
                      setIsPlaying(false)
                      saveProgress()
                      setShowLessonList(false)
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-gray-900">第 {index + 1} 课时</span>
                      {completed && (
                        <>
                          <span className="text-xs bg-green-100 text-green-800 px-2 py-0.5 rounded">学习已完成</span>
                          {!passedExam && <span className="text-xs bg-amber-100 text-amber-800 px-2 py-0.5 rounded">考试未通过</span>}
                        </>
                      )}
                      {!canJump && (
                        <span className="text-xs text-gray-500">未解锁</span>
                      )}
                    </div>
                    <p className="text-sm text-gray-600 mt-1 truncate">{lesson.title}</p>
                    <div className="mt-2">
                      <div className="text-xs text-gray-600 mb-1">
                        已学习 {formatSeconds(lessonLearnedSeconds)} / {formatSeconds(lessonRequiredSeconds)}
                      </div>
                      <div className="h-1.5 w-full bg-gray-200 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-indigo-600 rounded-full"
                          style={{ width: `${Math.min(100, Math.round((lessonLearnedSeconds / Math.max(1, lessonRequiredSeconds)) * 100))}%` }}
                        />
                      </div>
                    </div>
                    {(() => {
                      const ex = getExamForLessonId(lesson.id)
                      if (!ex?.id) return null
                      const passed = isLessonExamPassedStrict(lesson.id)
                      const examDisabled = !canJump
                      const takeDisabled = examDisabled || !canTakeExamForLesson(lesson, index)
                      return (
                        <div className="mt-2 flex flex-wrap gap-2" onClick={(e) => e.stopPropagation()}>
                          {passed ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-8 text-xs shrink-0"
                              disabled={examDisabled}
                              title={examDisabled ? '请先完成上一课时学习与考试，解锁本课时后再查看' : undefined}
                              onClick={() => {
                                if (examDisabled) return
                                navigate(`/employee/exams/result/${ex.id}`, {
                                  state: courseId ? { fromCourseLearning: true, courseId: String(courseId) } : undefined,
                                })
                                setShowLessonList(false)
                              }}
                            >
                              查看考试详情
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              className="h-8 text-xs shrink-0 bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50 disabled:pointer-events-none"
                              disabled={takeDisabled}
                              title={
                                examDisabled
                                  ? '请先完成上一课时学习与考试，解锁本课时后再参加考试'
                                  : !canTakeExamForLesson(lesson, index)
                                    ? '请先完成本课时学习时长要求'
                                    : undefined
                              }
                              onClick={() => {
                                if (takeDisabled) return
                                navigate(`/employee/exams/${ex.id}`, { state: buildCourseExamNavState(lesson.id) })
                                setShowLessonList(false)
                              }}
                            >
                              参加考试
                            </Button>
                          )}
                        </div>
                      )
                    })()}
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}