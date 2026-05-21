import React from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useAuthStore } from '@/store/authStore'
import { useNavigate } from 'react-router-dom'
import { authApi } from '@/services/authApi'

export default function Login() {
  const { login, loginBySsoTicket, isLoading, error, isAuthenticated, clearError } = useAuthStore()
  const navigate = useNavigate()
  const [formData, setFormData] = React.useState({ login: '', password: '' })
  const [showChangePwd, setShowChangePwd] = React.useState(false)
  const [newPassword, setNewPassword] = React.useState('')
  const [confirmPassword, setConfirmPassword] = React.useState('')
  const [changePwdError, setChangePwdError] = React.useState('')
  const [changePwdLoading, setChangePwdLoading] = React.useState(false)
  const ssoTriedRef = React.useRef(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    await login(formData.login, formData.password)
  }

  React.useEffect(() => {
    if (ssoTriedRef.current) return
    ssoTriedRef.current = true
    const q = new URLSearchParams(window.location.search)
    const ticket = (q.get('sso_ticket') || '').trim()
    if (!ticket) return
    ;(async () => {
      try {
        const st = await authApi.getSsoStatus()
        if (!st.enabled) throw new Error('SSO 未启用')
        clearError()
        await loginBySsoTicket(ticket)
      } catch (e: any) {
        useAuthStore.setState({ error: e?.message || 'SSO 登录失败' })
      } finally {
        q.delete('sso_ticket')
        const qs = q.toString()
        const next = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash || ''}`
        window.history.replaceState(null, '', next)
      }
    })()
  }, [loginBySsoTicket, clearError])

  React.useEffect(() => {
    if (isAuthenticated) {
      const user = useAuthStore.getState().user
      if (user?.mustChangePassword) {
        setShowChangePwd(true)
        return
      }
      if (user?.role === 'admin' || user?.role === 'sub_admin') {
        navigate('/admin')
      } else {
        navigate('/employee')
      }
    }
  }, [isAuthenticated, navigate])

  const handleChangePassword = async () => {
    setChangePwdError('')
    if (newPassword.length < 6) {
      setChangePwdError('密码长度不能少于6位')
      return
    }
    if (newPassword !== confirmPassword) {
      setChangePwdError('两次输入密码不一致')
      return
    }
    setChangePwdLoading(true)
    try {
      await authApi.changePassword(newPassword)
      const user = useAuthStore.getState().user
      if (user) useAuthStore.setState({ user: { ...user, mustChangePassword: false } })
      goToDashboard()
    } catch (e: any) {
      setChangePwdError(e?.message || '修改失败')
    } finally {
      setChangePwdLoading(false)
    }
  }

  const handleSkipChangePwd = async () => {
    try {
      await authApi.dismissPasswordPrompt()
      const user = useAuthStore.getState().user
      if (user) useAuthStore.setState({ user: { ...user, mustChangePassword: false } })
    } catch {}
    goToDashboard()
  }

  const goToDashboard = () => {
    const user = useAuthStore.getState().user
    if (user?.role === 'admin' || user?.role === 'sub_admin') {
      navigate('/admin')
    } else {
      navigate('/employee')
    }
  }

  if (showChangePwd) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 py-12 px-4">
        <div className="max-w-md w-full space-y-6">
          <div>
            <h2 className="text-center text-2xl font-bold text-gray-900">修改初始密码</h2>
            <p className="mt-2 text-center text-sm text-gray-600">
              您的账号使用默认密码，建议修改后继续使用
            </p>
          </div>
          <div className="space-y-4">
            <div>
              <Label>新密码</Label>
              <Input type="password" placeholder="请输入新密码（至少6位）" value={newPassword}
                onChange={e => setNewPassword(e.target.value)} className="mt-1" />
            </div>
            <div>
              <Label>确认密码</Label>
              <Input type="password" placeholder="请再次输入新密码" value={confirmPassword}
                onChange={e => setConfirmPassword(e.target.value)} className="mt-1" />
            </div>
            {changePwdError && (
              <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded text-sm">{changePwdError}</div>
            )}
            <Button className="w-full bg-indigo-600 hover:bg-indigo-700 text-white"
              onClick={handleChangePassword} disabled={changePwdLoading}>
              {changePwdLoading ? '修改中...' : '确认修改'}
            </Button>
            <Button variant="ghost" className="w-full text-gray-500" onClick={handleSkipChangePwd}>
              暂不修改，直接进入
            </Button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-md w-full space-y-8">
        <div>
          <h2 className="mt-6 text-center text-3xl font-extrabold text-gray-900">
            新华都培训考试平台
          </h2>
          <p className="mt-2 text-center text-sm text-gray-600">
            请使用工号或邮箱登录
          </p>
        </div>
        <form className="mt-8 space-y-6" onSubmit={handleSubmit}>
          <div className="space-y-4">
            <div>
              <Label htmlFor="login">工号 / 邮箱</Label>
              <Input
                id="login"
                name="login"
                autoComplete="username"
                required
                placeholder="请输入工号或邮箱"
                value={formData.login}
                onChange={(e) => setFormData({ ...formData, login: e.target.value })}
                className="mt-1"
              />
            </div>
            <div>
              <Label htmlFor="password">密码</Label>
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                required
                value={formData.password}
                onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                className="mt-1"
              />
            </div>
          </div>

          {error && (
            <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded">
              {error}
            </div>
          )}

          <Button
            type="submit"
            className="w-full bg-indigo-600 hover:bg-indigo-700 text-white"
            disabled={isLoading}
          >
            {isLoading ? '登录中...' : '登录'}
          </Button>
        </form>
      </div>
    </div>
  )
}
