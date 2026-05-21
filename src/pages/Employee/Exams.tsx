import { useState, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useAuthStore } from '@/store/authStore'
import { dataService } from '@/services/dataService'
import { useNavigate } from 'react-router-dom'

export default function ExamParticipation() {
  const { user } = useAuthStore()
  const navigate = useNavigate()
  const [exams, setExams] = useState<any[]>([])
  const [myResults, setMyResults] = useState<any[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    loadExams()
  }, [user])

  const loadExams = async () => {
    setLoading(true)
    try {
      const myExams = await dataService.getMyExamsAsync('standalone')
      setExams((myExams || []).map((exam: any) => ({
        ...exam,
        courseTitle: exam.courseTitle || '',
        courseDescription: exam.courseDescription || '',
        courseExpiresAt: exam.courseExpiresAt ?? null,
        status: 'available',
        score: null,
        duration: exam.duration ?? 60,
      })))
      const results = await dataService.getMyExamResultsAsync()
      setMyResults(Array.isArray(results) ? results : [])
    } catch (error) {
      console.error('加载考试失败:', error)
    } finally {
      setLoading(false)
    }
  }

  if (!user) {
    return (
      <div className="text-center py-12">
        <h2 className="text-2xl font-bold text-gray-900 mb-4">请先登录</h2>
        <p className="text-gray-600">您需要登录才能查看可参加的考试</p>
      </div>
    )
  }

  const isExamExpired = (exam: any) => {
    const exp = exam?.courseExpiresAt
    if (!exp) return false
    const d = new Date(exp)
    d.setHours(23, 59, 59, 999)
    return d < new Date()
  }
  const isAtRetakeLimit = (exam: any) => {
    if (!exam || !user) return false
    const max = exam.maxRetakes
    if (max == null || max <= 0) return false
    return myResults.filter((r: any) => String(r.userId) === String(user.id) && String(r.examId) === String(exam.id)).length >= max
  }

  const getLatestResult = (examId: string) =>
    myResults
      .filter((r: any) => String(r.examId) === String(examId))
      .sort((a: any, b: any) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime())[0]
  const hasPassedExam = (examId: string) => myResults.some((r: any) => String(r.examId) === String(examId) && !!r.passed)

  const pendingExams = exams.filter(exam => {
    const latestResult = getLatestResult(exam.id)
    return !latestResult && !isExamExpired(exam)
  })
  const failedExams = exams.filter(exam => {
    const latestResult = getLatestResult(exam.id)
    return latestResult && !hasPassedExam(exam.id) && !isExamExpired(exam)
  })
  const passedExams = exams.filter(exam => hasPassedExam(exam.id))
  const expiredExams = exams.filter(exam => isExamExpired(exam))

  if (loading) {
    return (
      <div className="text-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600 mx-auto"></div>
        <p className="text-gray-600 mt-4">加载考试中...</p>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">考试参与</h1>
          <p className="text-gray-600 mt-1">查看和参加考试</p>
        </div>
      </div>

      {/* 待考试区域 */}
      {pendingExams.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-blue-600">待考试</CardTitle>
            <CardDescription>您尚未参加的考试</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {pendingExams.map((exam) => (
                <Card key={exam.id}>
                  <CardHeader>
                    <CardTitle>{exam.title}</CardTitle>
                    <CardDescription>{exam.courseTitle}</CardDescription>
                  </CardHeader>
                  <CardContent>
                    <div className="space-y-3">
                      <div className="flex justify-between text-sm">
                        <span className="text-gray-600">难度:</span>
                        <span className="font-medium">{exam.difficulty === 'easy' ? '简单' : exam.difficulty === 'hard' ? '困难' : '中等'}</span>
                      </div>
                      <div className="flex justify-between text-sm">
                        <span className="text-gray-600">题目类型:</span>
                        <span className="font-medium">
                          单选 {exam.questionTypes.single} | 
                          多选 {exam.questionTypes.multiple} | 
                          判断 {exam.questionTypes.trueFalse}
                        </span>
                      </div>
                      <div className="flex justify-between text-sm">
                        <span className="text-gray-600">考试时长:</span>
                        <span className="font-medium">{exam.duration} 分钟</span>
                      </div>
                      <div className="flex justify-between text-sm">
                        <span className="text-gray-600">状态:</span>
                        <span className="text-blue-600 font-medium">待考试</span>
                      </div>
                      <div className="flex gap-2 mt-4">
                        <Button 
                          className="w-full bg-blue-600 hover:bg-blue-700 text-white"
                          onClick={() => navigate(`/employee/exams/${exam.id}`)}
                        >
                          开始考试
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* 未通过的考试：参加过但从未通过（多次参加只要有一次通过则归入已通过） */}
      {failedExams.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-red-600">未通过的考试</CardTitle>
            <CardDescription>您需要重新参加这些考试（曾通过过的考试会显示在「已通过」）</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              {failedExams.map((exam, index) => {
                const latestResult = getLatestResult(exam.id)
                const atLimit = isAtRetakeLimit(exam)
                return (
                  <div key={index} className="flex justify-between items-center p-4 border border-red-200 rounded-lg bg-red-50">
                    <div>
                      <h3 className="font-semibold text-red-800">{exam.title}</h3>
                      <p className="text-sm text-red-600 mt-1">
                        {exam.courseTitle} | 成绩: {latestResult?.score || '未评分'} 分 (未通过)
                        {atLimit && <span className="block text-amber-700 mt-1">已达重考次数上限，无法再考</span>}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <Button 
                        className="bg-red-600 hover:bg-red-700 text-white"
                        onClick={() => navigate(`/employee/exams/${exam.id}`)}
                        disabled={atLimit}
                      >
                        重新考试
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {/* 已通过的考试：同一考试多次参加只要有一次通过即显示为通过，可查看答案 */}
      {passedExams.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-green-600">已通过的考试</CardTitle>
            <CardDescription>您已成功通过的考试（可查看答题详情与答案）</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              {passedExams.map((exam, index) => {
                const latestResult = getLatestResult(exam.id)
                const atLimit = isAtRetakeLimit(exam)
                const expired = isExamExpired(exam)
                return (
                  <div key={index} className="flex justify-between items-center p-4 border border-green-200 rounded-lg bg-green-50">
                    <div>
                      <h3 className="font-semibold text-green-800">{exam.title}</h3>
                      <p className="text-sm text-green-600 mt-1">
                        {exam.courseTitle} | 成绩: {latestResult?.score || '未评分'} 分 (已通过)
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <Button 
                        variant="outline" 
                        size="sm"
                        onClick={() => navigate(`/employee/exams/result/${exam.id}`)}
                      >
                        查看结果
                      </Button>
                      {(!atLimit && !expired) && (
                        <Button 
                          variant="outline" 
                          size="sm"
                          onClick={() => navigate(`/employee/exams/${exam.id}`)}
                        >
                          重新考试
                        </Button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {/* 已过期的考试（所属课程已过期） */}
      {expiredExams.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-gray-500">已过期</CardTitle>
            <CardDescription>以下考试所属课程已过学习截止时间，无法再参加</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              {expiredExams.map((exam) => (
                <div key={exam.id} className="flex justify-between items-center p-3 border border-gray-200 rounded-lg bg-gray-50">
                  <div>
                    <h3 className="font-medium text-gray-700">{exam.title}</h3>
                    <p className="text-sm text-gray-500">{exam.courseTitle}</p>
                  </div>
                  <span className="text-sm text-gray-500">已过期</span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* 无考试时的提示 */}
      {pendingExams.length === 0 && failedExams.length === 0 && passedExams.length === 0 && expiredExams.length === 0 && (
        <div className="text-center py-12">
          <p className="text-gray-600">暂无可参加的考试。请联系管理员为您分配考试。</p>
        </div>
      )}
    </div>
  )
}
