import { useState, useEffect, useMemo } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useAuthStore } from '@/store/authStore'
import { dataService } from '@/services/dataService'
import { authApi } from '@/services/authApi'
import { getCourses as getCoursesApi, getExamFolders, listCourseLearningProgress as listCourseLearningProgressApi } from '@/services/courseApi'
import { getExamResultsByExam as getExamResultsByExamApi } from '@/services/examApi'
import { loadAdminCoursesList } from '@/utils/adminCourseList'
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer
} from 'recharts'
import { BarChart3, Table2 } from 'lucide-react'

export default function AdminDashboard() {
  const { user, isAuthenticated, authCheckDone } = useAuthStore()
  const [courses, setCourses] = useState<any[]>([])
  const [standaloneExams, setStandaloneExams] = useState<{ id: string; courseId: string; title: string; courseTitle: string; assignedEmployees: string[] }[]>([])
  /** 每个课程的课时绑定考试列表，key = courseId */
  const [lessonExamsByCourseId, setLessonExamsByCourseId] = useState<Record<string, any[]>>({})
  const [loading, setLoading] = useState(true)
  const [lessonProgressByUserCourse, setLessonProgressByUserCourse] = useState<Record<string, Set<string>>>({})
  const [latestExamResultByExamUser, setLatestExamResultByExamUser] = useState<Record<string, any>>({})
  const [passedExamByExamUser, setPassedExamByExamUser] = useState<Record<string, boolean>>({})
  /** 有权查看的课程中，选中的课程 ID（默认全选） */
  const [selectedCourseIds, setSelectedCourseIds] = useState<Set<string>>(new Set())
  /** 有权查看的考试中，选中的考试 ID（默认全选） */
  const [selectedExamIds, setSelectedExamIds] = useState<Set<string>>(new Set())
  /** 课程统计展示：图表 / 表格 */
  const [courseViewMode, setCourseViewMode] = useState<'chart' | 'table'>('chart')
  /** 考试统计展示：图表 / 表格 */
  const [examViewMode, setExamViewMode] = useState<'chart' | 'table'>('chart')

  useEffect(() => {
    if (authCheckDone && isAuthenticated && user) loadData()
    else if (authCheckDone) setLoading(false)
  }, [authCheckDone, isAuthenticated, user])

  const loadData = async () => {
    setLoading(true)
    try {
      const visibleCourses = await loadAdminCoursesList(user)
      const examFolders = await getExamFolders().catch(() => [])
      const allCourses = await getCoursesApi().catch(() => [])
      const canViewExamFolder = (folder: any) => {
        if (!user) return false
        if (user.role === 'admin') return true
        if (String(folder?.ownerId) === String(user.id)) return true
        return (folder?.sharedWithIds || []).map(String).includes(String(user.id))
      }

      const standaloneExamList: { id: string; courseId: string; title: string; courseTitle: string; assignedEmployees: string[] }[] = []
      const lessonExamMap: Record<string, any[]> = {}
      const learningMap: Record<string, Set<string>> = {}
      for (const c of allCourses) {
        const cid = String(c.id)
        // 独立考试（考试管理中的考试）
        const standaloneList = await dataService.getExamsAsync(cid, 'standalone')
        standaloneList.forEach((exam: any) => {
          if (user?.role === 'sub_admin') {
            const folder = examFolders.find((f: any) => String(f.id) === String(exam.folderId ?? ''))
            if (!folder || !canViewExamFolder(folder)) return
          }
          standaloneExamList.push({
            id: exam.id,
            courseId: cid,
            title: exam.title,
            courseTitle: c.title,
            assignedEmployees: exam.assignedEmployees || []
          })
        })
        // 课时绑定考试（课时管理中的考试）
        const lessonList = await dataService.getExamsAsync(cid, 'lesson')
        lessonExamMap[cid] = lessonList
      }
      const relatedCourseIds = new Set<string>(standaloneExamList.map((e) => String(e.courseId)))
      const coursesForDashboard = allCourses.filter((c: any) =>
        relatedCourseIds.has(String(c.id)) || visibleCourses.some((vc: any) => String(vc.id) === String(c.id))
      )
      setCourses(coursesForDashboard)
      setStandaloneExams(standaloneExamList)
      setLessonExamsByCourseId(lessonExamMap)
      for (const c of coursesForDashboard) {
        const cid = String(c.id)
        try {
          const progressRows = await listCourseLearningProgressApi(Number(cid))
          ;(progressRows || []).forEach((r: any) => {
            learningMap[`${String(r.userId)}_${cid}`] = new Set<string>((r.completedLessons || []).map((x: any) => String(x)))
          })
        } catch {
          // ignore
        }
      }
      setLessonProgressByUserCourse(learningMap)

      const latestMap: Record<string, any> = {}
      const passedMap: Record<string, boolean> = {}
      const allExams = [...standaloneExamList, ...Object.values(lessonExamMap).flat()]
      await Promise.all(
        allExams.map(async (e) => {
          try {
            const rows = await getExamResultsByExamApi(Number(e.id))
            const grouped: Record<string, any[]> = {}
            ;(rows || []).forEach((r: any) => {
              const uid = String(r.userId)
              if (!grouped[uid]) grouped[uid] = []
              grouped[uid].push(r)
            })
            Object.entries(grouped).forEach(([uid, arr]) => {
              const sorted = (arr as any[]).sort((a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime())
              latestMap[`${e.id}_${uid}`] = sorted[0]
              passedMap[`${e.id}_${uid}`] = sorted.some((r: any) => !!r.passed)
            })
          } catch {
            // ignore
          }
        })
      )
      setLatestExamResultByExamUser(latestMap)
      setPassedExamByExamUser(passedMap)

      await authApi.getUsers()

      if (selectedCourseIds.size === 0 && coursesForDashboard.length > 0) {
        setSelectedCourseIds(new Set(coursesForDashboard.map((c: any) => c.id)))
      }
      if (selectedExamIds.size === 0 && standaloneExamList.length > 0) {
        setSelectedExamIds(new Set(standaloneExamList.map((e: any) => e.id)))
      }
    } catch (error) {
      console.error('加载仪表板数据失败:', error)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (courses.length > 0 && selectedCourseIds.size === 0) {
      setSelectedCourseIds(new Set(courses.map((c: any) => c.id)))
    }
  }, [courses.length])
  useEffect(() => {
    if (standaloneExams.length > 0 && selectedExamIds.size === 0) {
      setSelectedExamIds(new Set(standaloneExams.map((e: any) => e.id)))
    }
  }, [standaloneExams.length])

  const toggleCourse = (id: string) => {
    setSelectedCourseIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const toggleExam = (id: string) => {
    setSelectedExamIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const selectAllCourses = () => setSelectedCourseIds(new Set(courses.map((c: any) => c.id)))
  const clearAllCourses = () => setSelectedCourseIds(new Set())
  const selectAllExams = () => setSelectedExamIds(new Set(standaloneExams.map((e: any) => e.id)))
  const clearAllExams = () => setSelectedExamIds(new Set())

  const selectedCourses = useMemo(() => courses.filter(c => selectedCourseIds.has(c.id)), [courses, selectedCourseIds])
  const selectedExams = useMemo(() => standaloneExams.filter(e => selectedExamIds.has(e.id)), [standaloneExams, selectedExamIds])

  const courseStats = useMemo(() => {
    return selectedCourses.map(course => {
      const assigned = course.assignedEmployees || []
      const total = assigned.length
      const lessonIds = (course.lessons || []).map((l: any) => l.id)
      const completedCount = total === 0 ? 0 : assigned.filter((uid: string) => {
        const key = `${uid}_${course.id}`
        const completed = lessonProgressByUserCourse[key]
        if (!completed) return false
        return lessonIds.length > 0 && lessonIds.every((lid: string) => completed.has(lid))
      }).length
      // 课时绑定考试（来自课时管理）
      const courseExams = lessonExamsByCourseId[String(course.id)] || []
      const examCount = courseExams.length
      // 考试场数为 0 时，需考试人数为 0；否则为分配人数
      const requiredExamCount = examCount > 0 ? total : 0
      const passedAllExamsCount = total === 0 ? 0 : assigned.filter((uid: string) => {
        return courseExams.every((exam: any) => !!passedExamByExamUser[`${String(exam.id)}_${String(uid)}`])
      }).length
      return {
        id: course.id,
        title: course.title,
        assigned: total,
        learningCompleted: completedCount,
        learningRate: total ? Math.round((completedCount / total) * 100) : 0,
        passedAllExams: passedAllExamsCount,
        examPassRate: total && examCount ? Math.round((passedAllExamsCount / total) * 100) : (examCount ? 0 : null),
        lessonCount: lessonIds.length,
        examCount,
        requiredExamCount
      }
    })
  }, [selectedCourses, lessonProgressByUserCourse, lessonExamsByCourseId, passedExamByExamUser])

  const examStats = useMemo(() => {
    return selectedExams.map(exam => {
      const assigned = exam.assignedEmployees || []
      const total = assigned.length
      const taken = total === 0 ? 0 : assigned.filter((uid: string) => {
        const latest = latestExamResultByExamUser[`${String(exam.id)}_${String(uid)}`]
        return !!latest
      }).length
      const passed = total === 0 ? 0 : assigned.filter((uid: string) => !!passedExamByExamUser[`${String(exam.id)}_${String(uid)}`]).length
      let sumScore = 0
      let countScore = 0
      assigned.forEach((uid: string) => {
        const latest = latestExamResultByExamUser[`${String(exam.id)}_${String(uid)}`]
        if (latest) {
          sumScore += latest.score
          countScore += 1
        }
      })
      const avgScore = countScore > 0 ? (sumScore / countScore).toFixed(1) : '-'
      return {
        id: exam.id,
        title: exam.title,
        courseTitle: exam.courseTitle,
        assigned: total,
        taken,
        takenRate: total ? Math.round((taken / total) * 100) : 0,
        passed,
        passRate: total ? Math.round((passed / total) * 100) : 0,
        avgScore
      }
    })
  }, [selectedExams, latestExamResultByExamUser, passedExamByExamUser])

  const courseChartData = useMemo(() =>
    courseStats.map(s => ({
      name: s.title.length > 12 ? s.title.slice(0, 12) + '…' : s.title,
      fullName: s.title,
      学习完成率: s.learningRate,
      考试通过率: s.examPassRate,
      分配人数: s.assigned,
      学习完成人数: s.learningCompleted,
      全部考试通过人数: s.passedAllExams,
      需考试人数: s.requiredExamCount
    })),
    [courseStats]
  )

  const examChartData = useMemo(() =>
    examStats.map(s => ({
      name: s.title.length > 10 ? s.title.slice(0, 10) + '…' : s.title,
      fullName: s.title,
      参加率: s.takenRate,
      通过率: s.passRate,
      分配人数: s.assigned,
      参加人数: s.taken,
      通过人数: s.passed,
      平均分: s.avgScore
    })),
    [examStats]
  )

  const CHART_COLORS = { learning: '#6366f1', exam: '#10b981', taken: '#3b82f6', passed: '#22c55e' }

  if (!user) {
    return (
      <div className="text-center py-12">
        <h2 className="text-2xl font-bold text-gray-900 mb-4">请先登录</h2>
        <p className="text-gray-600">您需要登录才能查看仪表板</p>
      </div>
    )
  }

  if (loading) {
    return (
      <div className="text-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600 mx-auto"></div>
        <p className="text-gray-600 mt-4">加载数据中...</p>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-gray-900">管理员仪表板</h1>
        <p className="text-gray-600 mt-1">欢迎回来，{user?.name}。选择要统计的课程与考试，下方将显示完成情况。</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>选择统计范围</CardTitle>
          <CardDescription>勾选您要查看的课程与考试，下方统计将根据选择动态更新。主管理员可查看全部，子管理员仅能选择有权限的项。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="font-medium text-gray-700">课程</span>
              <div className="flex gap-2">
                <button type="button" className="text-xs text-indigo-600 hover:underline" onClick={selectAllCourses}>全选</button>
                <button type="button" className="text-xs text-gray-500 hover:underline" onClick={clearAllCourses}>取消全选</button>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {courses.map(c => (
                <label key={c.id} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-gray-200 hover:bg-gray-50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selectedCourseIds.has(c.id)}
                    onChange={() => toggleCourse(c.id)}
                    className="rounded text-indigo-600"
                  />
                  <span className="text-sm">{c.title}</span>
                </label>
              ))}
              {courses.length === 0 && <p className="text-sm text-gray-500">暂无有权限查看的课程</p>}
            </div>
          </div>
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="font-medium text-gray-700">考试</span>
              <div className="flex gap-2">
                <button type="button" className="text-xs text-indigo-600 hover:underline" onClick={selectAllExams}>全选</button>
                <button type="button" className="text-xs text-gray-500 hover:underline" onClick={clearAllExams}>取消全选</button>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {standaloneExams.map(e => (
                <label key={e.id} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-gray-200 hover:bg-gray-50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selectedExamIds.has(e.id)}
                    onChange={() => toggleExam(e.id)}
                    className="rounded text-indigo-600"
                  />
                  <span className="text-sm">{e.title}</span>
                  <span className="text-xs text-gray-500">（{e.courseTitle}）</span>
                </label>
              ))}
              {standaloneExams.length === 0 && <p className="text-sm text-gray-500">暂无有权限查看的考试</p>}
            </div>
          </div>
        </CardContent>
      </Card>

      {selectedCourses.length > 0 && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <div>
              <CardTitle>课程学习完成情况</CardTitle>
              <CardDescription>学习完成率与考试通过率，可根据选择动态更新</CardDescription>
            </div>
            <div className="flex rounded-lg border border-gray-200 p-0.5 bg-gray-50">
              <button
                type="button"
                onClick={() => setCourseViewMode('chart')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition ${courseViewMode === 'chart' ? 'bg-white text-indigo-600 shadow' : 'text-gray-600 hover:text-gray-900'}`}
              >
                <BarChart3 className="h-4 w-4" />
                图表
              </button>
              <button
                type="button"
                onClick={() => setCourseViewMode('table')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition ${courseViewMode === 'table' ? 'bg-white text-indigo-600 shadow' : 'text-gray-600 hover:text-gray-900'}`}
              >
                <Table2 className="h-4 w-4" />
                表格
              </button>
            </div>
          </CardHeader>
          <CardContent>
            {courseViewMode === 'chart' ? (
              <div className="h-80 w-full">
                {courseChartData.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={courseChartData}
                      layout="vertical"
                      margin={{ top: 8, right: 24, left: 80, bottom: 8 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                      <XAxis type="number" domain={[0, 100]} unit="%" tick={{ fontSize: 12 }} />
                      <YAxis type="category" dataKey="name" width={76} tick={{ fontSize: 11 }} />
                      <Tooltip
                        content={({ active, payload }) => {
                          if (!active || !payload?.length) return null
                          const d = payload[0].payload
                          return (
                            <div className="rounded-lg border bg-white p-3 shadow-lg">
                              <p className="font-medium text-gray-900 mb-2">{d.fullName}</p>
                              <p className="text-sm text-gray-600">分配人数：{d.分配人数}</p>
                              <p className="text-sm text-indigo-600">学习完成率：{d.学习完成率}%（{d.学习完成人数} 人）</p>
                              <p className="text-sm text-green-600">考试通过率：{typeof d.考试通过率 === 'number' ? `${d.考试通过率}%` : '—'}（{d.全部考试通过人数} 人）</p>
                            </div>
                          )
                        }}
                      />
                      <Legend />
                      <Bar dataKey="学习完成率" fill={CHART_COLORS.learning} radius={[0, 4, 4, 0]} name="学习完成率(%)" />
                      <Bar dataKey="考试通过率" fill={CHART_COLORS.exam} radius={[0, 4, 4, 0]} name="考试通过率(%)" />
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="flex h-full items-center justify-center text-gray-500">暂无数据</div>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full text-sm border">
                  <thead>
                    <tr className="bg-gray-50">
                      <th className="border px-3 py-2 text-left">课程</th>
                      <th className="border px-3 py-2 text-center">分配人数</th>
                      <th className="border px-3 py-2 text-center">课时数</th>
                      <th className="border px-3 py-2 text-center">学习完成人数</th>
                      <th className="border px-3 py-2 text-center">学习完成率</th>
                      <th className="border px-3 py-2 text-center">考试场数</th>
                      <th className="border px-3 py-2 text-center">需考试人数</th>
                      <th className="border px-3 py-2 text-center">全部考试通过人数</th>
                      <th className="border px-3 py-2 text-center">考试通过率</th>
                    </tr>
                  </thead>
                  <tbody>
                    {courseStats.map(s => (
                      <tr key={s.id}>
                        <td className="border px-3 py-2 font-medium">{s.title}</td>
                        <td className="border px-3 py-2 text-center">{s.assigned}</td>
                        <td className="border px-3 py-2 text-center">{s.lessonCount}</td>
                        <td className="border px-3 py-2 text-center">{s.learningCompleted}</td>
                        <td className="border px-3 py-2 text-center">{s.learningRate}%</td>
                        <td className="border px-3 py-2 text-center">{s.examCount}</td>
                        <td className="border px-3 py-2 text-center">{s.requiredExamCount}</td>
                        <td className="border px-3 py-2 text-center">{s.passedAllExams}</td>
                        <td className="border px-3 py-2 text-center">{typeof s.examPassRate === 'number' ? `${s.examPassRate}%` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {selectedExams.length > 0 && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <div>
              <CardTitle>考试完成情况</CardTitle>
              <CardDescription>参加率与通过率，可根据选择动态更新</CardDescription>
            </div>
            <div className="flex rounded-lg border border-gray-200 p-0.5 bg-gray-50">
              <button
                type="button"
                onClick={() => setExamViewMode('chart')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition ${examViewMode === 'chart' ? 'bg-white text-indigo-600 shadow' : 'text-gray-600 hover:text-gray-900'}`}
              >
                <BarChart3 className="h-4 w-4" />
                图表
              </button>
              <button
                type="button"
                onClick={() => setExamViewMode('table')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition ${examViewMode === 'table' ? 'bg-white text-indigo-600 shadow' : 'text-gray-600 hover:text-gray-900'}`}
              >
                <Table2 className="h-4 w-4" />
                表格
              </button>
            </div>
          </CardHeader>
          <CardContent>
            {examViewMode === 'chart' ? (
              <div className="h-80 w-full">
                {examChartData.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={examChartData}
                      layout="vertical"
                      margin={{ top: 8, right: 24, left: 80, bottom: 8 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                      <XAxis type="number" domain={[0, 100]} unit="%" tick={{ fontSize: 12 }} />
                      <YAxis type="category" dataKey="name" width={76} tick={{ fontSize: 11 }} />
                      <Tooltip
                        content={({ active, payload }) => {
                          if (!active || !payload?.length) return null
                          const d = payload[0].payload
                          const stat = examStats.find(e => e.title === d.fullName)
                          return (
                            <div className="rounded-lg border bg-white p-3 shadow-lg">
                              <p className="font-medium text-gray-900 mb-2">{d.fullName}</p>
                              <p className="text-sm text-gray-600">分配人数：{d.分配人数}</p>
                              <p className="text-sm text-blue-600">参加率：{d.参加率}%（{d.参加人数} 人）</p>
                              <p className="text-sm text-green-600">通过率：{d.通过率}%（{d.通过人数} 人）</p>
                              {stat && stat.avgScore !== '-' && <p className="text-sm text-gray-700">平均分：{stat.avgScore}</p>}
                            </div>
                          )
                        }}
                      />
                      <Legend />
                      <Bar dataKey="参加率" fill={CHART_COLORS.taken} radius={[0, 4, 4, 0]} name="参加率(%)" />
                      <Bar dataKey="通过率" fill={CHART_COLORS.passed} radius={[0, 4, 4, 0]} name="通过率(%)" />
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="flex h-full items-center justify-center text-gray-500">暂无数据</div>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full text-sm border">
                  <thead>
                    <tr className="bg-gray-50">
                      <th className="border px-3 py-2 text-left">考试</th>
                      <th className="border px-3 py-2 text-left">所属课程</th>
                      <th className="border px-3 py-2 text-center">分配人数</th>
                      <th className="border px-3 py-2 text-center">参加人数</th>
                      <th className="border px-3 py-2 text-center">参加率</th>
                      <th className="border px-3 py-2 text-center">通过人数</th>
                      <th className="border px-3 py-2 text-center">通过率</th>
                      <th className="border px-3 py-2 text-center">平均分</th>
                    </tr>
                  </thead>
                  <tbody>
                    {examStats.map(s => (
                      <tr key={s.id}>
                        <td className="border px-3 py-2 font-medium">{s.title}</td>
                        <td className="border px-3 py-2 text-gray-600">{s.courseTitle}</td>
                        <td className="border px-3 py-2 text-center">{s.assigned}</td>
                        <td className="border px-3 py-2 text-center">{s.taken}</td>
                        <td className="border px-3 py-2 text-center">{s.takenRate}%</td>
                        <td className="border px-3 py-2 text-center">{s.passed}</td>
                        <td className="border px-3 py-2 text-center">{s.passRate}%</td>
                        <td className="border px-3 py-2 text-center">{s.avgScore}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {selectedCourses.length === 0 && selectedExams.length === 0 && (
        <Card>
          <CardContent className="py-12 text-center text-gray-500">
            请在上方至少选择一门课程或一场考试，以查看统计。
          </CardContent>
        </Card>
      )}
    </div>
  )
}
