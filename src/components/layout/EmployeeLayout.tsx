import { Outlet, Link, useNavigate, Navigate, useLocation } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Icons } from '@/components/icons'
import { useAuthStore } from '@/store/authStore'
import { GraduationCap, FileCheck2, ArrowLeftRight } from 'lucide-react'

export default function EmployeeLayout() {
  const { user, isAuthenticated, logout } = useAuthStore()
  const navigate = useNavigate()
  const location = useLocation()

  if (!isAuthenticated || !user) {
    return <Navigate to="/auth/login" replace state={{ from: location.pathname }} />
  }

  const isAdmin = user?.role === 'admin' || user?.role === 'sub_admin'
  const navigation = [
    { name: '课程学习', href: '/employee/courses', icon: GraduationCap },
    { name: '考试参与', href: '/employee/exams', icon: FileCheck2 },
    ...(isAdmin ? [{ name: '← 返回管理端', href: '/admin', icon: ArrowLeftRight }] : []),
  ]

  /** 从课程学习进入的课时考试/结果页：仍视为「课程学习」场景，不高亮「考试参与」 */
  const fromCourseLearningExam =
    (location.state as { fromCourseLearning?: boolean } | undefined)?.fromCourseLearning === true &&
    location.pathname.startsWith('/employee/exams/')

  const isActiveNav = (href: string) => {
    if (!href) return false
    if (href === '/employee') return location.pathname === '/employee'
    if (href === '/employee/courses') {
      if (location.pathname === href || location.pathname.startsWith('/employee/learning/')) return true
      if (fromCourseLearningExam) return true
      return false
    }
    if (href === '/employee/exams') {
      if (fromCourseLearningExam) return false
      return location.pathname === href || location.pathname.startsWith(`${href}/`)
    }
    return location.pathname === href || location.pathname.startsWith(`${href}/`)
  }

  return (
    <div className="min-h-screen bg-gray-50">
      {/* 侧边栏 */}
      <div className="fixed inset-y-0 left-0 w-64 bg-white shadow-lg">
        <div className="flex h-16 items-center justify-center border-b">
          <h1 className="text-xl font-bold text-gray-800">新华都培训考试平台</h1>
        </div>
        
        <nav className="mt-6 space-y-1">
          {navigation.map((item) => (
            <Link
              key={item.name}
              to={item.href}
              className={`flex items-center px-4 py-2 border-r-2 ${
                isActiveNav(item.href)
                  ? 'bg-indigo-50 text-indigo-700 border-indigo-600 font-medium'
                  : 'text-gray-600 border-transparent hover:bg-gray-100 hover:text-gray-900'
              }`}
            >
              <item.icon className="h-5 w-5 mr-3" />
              {item.name}
            </Link>
          ))}
        </nav>
      </div>

      {/* 主内容区域 */}
      <div className="ml-64">
        {/* 顶部导航栏 */}
        <header className="bg-white shadow-sm border-b">
          <div className="flex h-16 items-center justify-between px-6">
            <div className="flex items-center">
              <Button variant="ghost" size="icon" className="mr-4">
                <Icons name="menu" className="h-6 w-6" />
              </Button>
              <h2 className="text-lg font-semibold text-gray-900">
                员工学习平台
              </h2>
            </div>

            <div className="flex items-center space-x-4">
              <span className="text-sm text-gray-600">
                欢迎, {user?.name}
              </span>
              <Button
                variant="outline"
                onClick={() => {
                  logout()
                  navigate('/auth/login')
                }}
              >
                退出登录
              </Button>
            </div>
          </div>
        </header>

        {/* 页面内容 */}
        <main className="p-6">
          <Outlet />
        </main>
      </div>
    </div>
  )
}