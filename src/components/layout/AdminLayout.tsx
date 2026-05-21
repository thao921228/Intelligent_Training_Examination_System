import { Outlet, Link, useNavigate, Navigate, useLocation } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Icons } from '@/components/icons'
import { useAuthStore } from '@/store/authStore'
import { LayoutDashboard, BookOpen, FileCheck2, Database, FolderOpen, Users, Settings, GraduationCap } from 'lucide-react'

export default function AdminLayout() {
  const { user, isAuthenticated, logout } = useAuthStore()
  const navigate = useNavigate()
  const location = useLocation()

  const navigation = [
    { name: '仪表板', href: '/admin', icon: LayoutDashboard },
    { name: '课程管理', href: '/admin/courses', icon: BookOpen },
    { name: '考试管理', href: '/admin/exams', icon: FileCheck2 },
    { name: '题库管理', href: '/admin/questions', icon: Database },
    { name: '知识库管理', href: '/admin/knowledge', icon: FolderOpen },
    { name: '用户管理', href: '/admin/users', icon: Users },
    ...(user?.role === 'admin' ? [{ name: '系统配置', href: '/admin/config', icon: Settings }] : []),
    { name: '——— 学员功能 ———', href: '', icon: LayoutDashboard, separator: true },
    { name: '我的课程', href: '/employee/courses', icon: GraduationCap },
    { name: '我的考试', href: '/employee/exams', icon: FileCheck2 },
  ] as { name: string; href: string; icon: any; separator?: boolean }[]

  const isActiveNav = (href: string) => {
    if (!href) return false
    if (href === '/admin') return location.pathname === '/admin'
    if (location.pathname === href) return true
    if (!location.pathname.startsWith(`${href}/`)) return false
    const moreSpecific = navigation.some(
      n =>
        n.href &&
        n.href !== href &&
        n.href.length > href.length &&
        (location.pathname === n.href || location.pathname.startsWith(`${n.href}/`))
    )
    return !moreSpecific
  }

  // 未登录或非管理员（主管理员/子管理员）角色时，统一跳转到登录页
  if (
    !isAuthenticated ||
    !user ||
    (user.role !== 'admin' && user.role !== 'sub_admin')
  ) {
    return <Navigate to="/auth/login" replace state={{ from: location.pathname }} />
  }

  return (
    <div className="min-h-screen bg-gray-50">
      {/* 侧边栏 */}
      <div className="fixed inset-y-0 left-0 w-64 bg-white shadow-lg">
        <div className="flex h-16 items-center justify-center border-b">
          <h1 className="text-xl font-bold text-gray-800">新华都培训考试平台</h1>
        </div>
        
        <nav className="mt-6 space-y-1">
          {navigation.map((item) =>
            item.separator ? (
              <div key={item.name} className="px-4 py-2 text-xs text-gray-400 font-medium mt-4">{item.name}</div>
            ) : (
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
            )
          )}
        </nav>
      </div>

      {/* 主内容区域 */}
      <div className="ml-64 bg-gray-50 min-h-screen flex flex-col">
        {/* 顶部导航栏 */}
        <header className="bg-white shadow-sm border-b shrink-0">
          <div className="flex h-16 items-center justify-between px-6">
            <div className="flex items-center">
              <Button variant="ghost" size="icon" className="mr-4">
                <Icons name="menu" className="h-6 w-6" />
              </Button>
              <h2 className="text-lg font-semibold text-gray-900">
                管理员控制台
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
        <main className="flex-1 flex flex-col min-h-0 p-6 bg-gray-50">
          <Outlet />
        </main>
      </div>
    </div>
  )
}