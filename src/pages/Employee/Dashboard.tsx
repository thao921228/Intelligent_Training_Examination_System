import { useState, useEffect } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { useAuthStore } from '@/store/authStore'
import { dataService } from '@/services/dataService'
import { getCourses as getCoursesApi } from '@/services/courseApi'
import { useNavigate } from 'react-router-dom'

export default function EmployeeDashboard() {
  const { user } = useAuthStore()
  const [courses, setCourses] = useState<any[]>([])
  const [exams, setExams] = useState<any[]>([])
  const [myResults, setMyResults] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const navigate = useNavigate()

  useEffect(() => {
    loadDashboardData()
  }, [user])

  // 导航到课程学习页面
  const handleStartLearning = (courseId: string) => {
    navigate(`/employee/learning/${courseId}`)
  }

  // 导航到考试页面
  const handleStartExam = (examId: string) => {
    navigate(`/employee/exams/${examId}`)
  }

  // 查看推荐课程
  const handleViewRecommendations = () => {
    navigate('/employee/courses')
  }

  // 查看新课程
  const handleViewNewCourses = () => {
    navigate('/employee/courses')
  }

  // 查看热门考试
  const handleViewPopularExams = () => {
    navigate('/employee/exams')
  }

  const loadDashboardData = async () => {
    setLoading(true)
    try {
      const userId = user?.id != null ? String(user.id) : ''
      const allCourses = await getCoursesApi({ assignedOnly: true })
      const userCourses = Array.isArray(allCourses) ? allCourses : []
      setCourses(userCourses)

      const userExams: any[] = []
      for (const course of userCourses) {
        const courseIdStr = String(course.id)
        const courseExams = await dataService.getExamsAsync(courseIdStr, 'standalone')
        courseExams.forEach((exam: any) => {
          const assigned = exam.assignedEmployees || []
          const isAssignedToUser = assigned.some((id: string) => String(id) === userId)
          if (exam.published && isAssignedToUser) {
            userExams.push({
              ...exam,
              courseTitle: course.title
            })
          }
        })
      }
      setExams(userExams)
      const rows = await dataService.getMyExamResultsAsync()
      setMyResults(Array.isArray(rows) ? rows : [])
    } catch (error) {
      console.error('加载仪表板数据失败:', error)
    } finally {
      setLoading(false)
    }
  }

  // 获取用户的真实考试状态
  const getUserExamStatus = () => {
    if (!user) return { pending: [], completed: [], failed: [] }
    
    const allUserExams = exams
    const userResults = myResults.filter((r: any) => String(r.userId) === String(user.id))
    
    const pending: any[] = []
    const completed: any[] = []
    const failed: any[] = []
    
    allUserExams.forEach(exam => {
      const examResults = userResults.filter(result => result.examId === exam.id)
      if (examResults.length === 0) {
        pending.push(exam)
      } else if (userResults.some((r: any) => String(r.examId) === String(exam.id) && !!r.passed)) {
        completed.push(exam)
      } else {
        failed.push(exam)
      }
    })
    
    return { pending, completed, failed }
  }

  const examStatus = getUserExamStatus()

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
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">学习仪表板</h1>
          <p className="text-gray-600 mt-1">欢迎回来, {user?.name}</p>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>快捷入口</CardTitle>
          <CardDescription>统计卡片已隐藏，可直接进入学习与考试页面</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-3">
            <Button onClick={() => navigate('/employee/courses')} className="bg-indigo-600 hover:bg-indigo-700 text-white">
              进入课程学习
            </Button>
            <Button variant="outline" onClick={() => navigate('/employee/exams')}>
              进入考试参与
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>推荐学习</CardTitle>
          <CardDescription>根据您的角色推荐的学习内容</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <div className="p-4 border rounded-lg hover:shadow-md transition-shadow">
              <h3 className="font-semibold">技能提升</h3>
              <p className="text-sm text-gray-600 mt-1">根据您的岗位推荐相关课程</p>
              <Button 
                variant="outline" 
                size="sm" 
                className="mt-2"
                onClick={handleViewRecommendations}
              >
                查看推荐
              </Button>
            </div>
            <div className="p-4 border rounded-lg hover:shadow-md transition-shadow">
              <h3 className="font-semibold">最新课程</h3>
              <p className="text-sm text-gray-600 mt-1">系统最新发布的课程</p>
              <Button 
                variant="outline" 
                size="sm" 
                className="mt-2"
                onClick={handleViewNewCourses}
              >
                查看新课
              </Button>
            </div>
            <div className="p-4 border rounded-lg hover:shadow-md transition-shadow">
              <h3 className="font-semibold">热门考试</h3>
              <p className="text-sm text-gray-600 mt-1">其他员工常参加的考试</p>
              <Button 
                variant="outline" 
                size="sm" 
                className="mt-2"
                onClick={handleViewPopularExams}
              >
                查看热门
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
