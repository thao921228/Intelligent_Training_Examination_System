import { Suspense, lazy, useEffect } from 'react'
import { Routes, Route, Navigate } from 'react-router-dom'
import { Toaster } from '@/components/ui/toaster'
import { useAuthStore } from '@/store/authStore'
import Watermark from '@/components/Watermark'

import AdminLayout from '@/components/layout/AdminLayout'
import EmployeeLayout from '@/components/layout/EmployeeLayout'
import AuthLayout from '@/components/layout/AuthLayout'

const Login = lazy(() => import('@/pages/Auth/Login'))
const Register = lazy(() => import('@/pages/Auth/Register'))
const AdminDashboard = lazy(() => import('@/pages/Admin/Dashboard'))
const CourseManagement = lazy(() => import('@/pages/Admin/Courses'))
const ExamManagement = lazy(() => import('@/pages/Admin/Exams'))
const QuestionBankManagement = lazy(() => import('@/pages/Admin/QuestionBank'))
const KnowledgeBase = lazy(() => import('@/pages/Admin/KnowledgeBase'))
const UserManagement = lazy(() => import('@/pages/Admin/Users'))
const SystemConfig = lazy(() => import('@/pages/Admin/SystemConfig'))
const EmployeeDashboard = lazy(() => import('@/pages/Employee/Dashboard'))
const CourseLearning = lazy(() => import('@/pages/Employee/Courses'))
const ExamParticipation = lazy(() => import('@/pages/Employee/Exams'))
const TakeExam = lazy(() => import('@/pages/Employee/TakeExam'))
const ExamResult = lazy(() => import('@/pages/Employee/ExamResult'))
const Learning = lazy(() => import('@/pages/Employee/Learning'))

const Spinner = () => (
  <div className="flex min-h-screen items-center justify-center">
    <div className="h-8 w-8 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
  </div>
)

function App() {
  const { checkAuth, authCheckDone, isAuthenticated, user } = useAuthStore()

  useEffect(() => {
    checkAuth()
  }, [checkAuth])

  if (!authCheckDone) {
    return <Spinner />
  }

  return (
    <div className="min-h-screen bg-background">
      {isAuthenticated && user && user.showWatermark !== false && (
        <Watermark text={`${user.name} ${user.employeeId || ''}`.trim()} />
      )}
      <Suspense fallback={<Spinner />}>
      <Routes>
        <Route path="/auth" element={<AuthLayout />}>
          <Route path="login" element={<Login />} />
          <Route path="register" element={<Register />} />
        </Route>

        <Route path="/admin" element={<AdminLayout />}>
          <Route index element={<AdminDashboard />} />
          <Route path="courses" element={<CourseManagement />} />
          <Route path="exams" element={<ExamManagement />} />
          <Route path="questions" element={<QuestionBankManagement />} />
          <Route path="knowledge" element={<KnowledgeBase />} />
          <Route path="users" element={<UserManagement />} />
          <Route path="config" element={<SystemConfig />} />
        </Route>

        <Route path="/employee" element={<EmployeeLayout />}>
          <Route index element={<EmployeeDashboard />} />
          <Route path="courses" element={<CourseLearning />} />
          <Route path="learning/:courseId" element={<Learning />} />
          <Route path="exams" element={<ExamParticipation />} />
          <Route path="exams/:examId" element={<TakeExam />} />
          <Route path="exams/result/:examId" element={<ExamResult />} />
        </Route>

        <Route path="/" element={<Login />} />
        {/* 未知路径重定向到登录页 */}
        <Route path="*" element={<Navigate to="/auth/login" replace />} />
      </Routes>
      </Suspense>
      <Toaster />
    </div>
  )
}

export default App