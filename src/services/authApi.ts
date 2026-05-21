/**
 * 统一账号相关 API（登录、当前用户、用户列表与创建）
 * 后端地址从 src/config.ts 读取（.env 中 VITE_API_URL）
 */
import type { User } from '@/types/auth'
import { apiUrl } from '@/config'

const API_BASE = apiUrl

function getToken(): string | null {
  try {
    return sessionStorage.getItem('token')
  } catch {
    return null
  }
}

function getHeaders(includeAuth = false): HeadersInit {
  const headers: HeadersInit = { 'Content-Type': 'application/json' }
  if (includeAuth) {
    const token = getToken()
    if (token) headers['Authorization'] = `Bearer ${token}`
  }
  return headers
}

export interface LoginResponse {
  user: User
  token: string
}

export interface SsoSettings {
  enabled: boolean
  algorithm: 'HS256'
  issuer: string
  audience: string
  employeeIdClaim: string
  maxSkewSeconds: number
  autoCreateUser: boolean
  autoUserRole: 'employee' | 'sub_admin'
  devTicketEnabled: boolean
  hasSecret: boolean
  sharedSecret: string
}

/** 登录：工号/邮箱 + 密码，返回 user（无 password）与 token */
export async function login(loginStr: string, password: string): Promise<LoginResponse> {
  const res = await fetch(`${API_BASE}/api/auth/login`, {
    method: 'POST',
    headers: getHeaders(false),
    body: JSON.stringify({ email: loginStr.trim(), password }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data.detail || data.error || '登录失败')
  }
  return data
}

/** 获取当前登录用户，需已存 token */
export async function getMe(): Promise<User | null> {
  const token = getToken()
  if (!token) return null
  const res = await fetch(`${API_BASE}/api/auth/me`, {
    headers: getHeaders(true),
  })
  if (res.status === 401) return null
  const data = await res.json().catch(() => null)
  return data || null
}

/** 用户列表（需登录） */
export async function getUsers(): Promise<User[]> {
  const res = await fetch(`${API_BASE}/api/users`, {
    headers: getHeaders(true),
  })
  if (res.status === 401) return []
  const data = await res.json().catch(() => [])
  return Array.isArray(data) ? data : []
}

/** 创建用户（仅主管理员），返回创建的用户（无 password） */
export async function createUser(params: {
  name: string
  email: string
  password: string
  role: 'admin' | 'sub_admin' | 'employee'
  employeeId?: string
  center?: string
  department?: string
  subDepartment?: string
  jobTitle?: string
}): Promise<User> {
  const res = await fetch(`${API_BASE}/api/users`, {
    method: 'POST',
    headers: getHeaders(true),
    body: JSON.stringify(params),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data.detail || data.error || '创建用户失败')
  }
  return data
}

/** 自助注册（默认员工角色） */
export async function register(params: {
  name: string
  email: string
  password: string
  role?: 'admin' | 'sub_admin' | 'employee'
}): Promise<User> {
  const res = await fetch(`${API_BASE}/api/auth/register`, {
    method: 'POST',
    headers: getHeaders(false),
    body: JSON.stringify(params),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data.error || '注册失败')
  }
  return data
}

/** 获取系统配置（仅主管理员） */
export async function getSystemConfig(): Promise<Record<string, string>> {
  const res = await fetch(`${API_BASE}/api/admin/config`, {
    headers: getHeaders(true),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    const detail = data.detail || (res.status === 404 ? '接口不存在(404)，请确认后端已启动且代理或 API 地址正确' : '获取配置失败')
    throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail))
  }
  return res.json()
}

/** 保存系统配置（仅主管理员） */
export async function saveSystemConfig(config: Record<string, string>): Promise<void> {
  const res = await fetch(`${API_BASE}/api/admin/config`, {
    method: 'POST',
    headers: getHeaders(true),
    body: JSON.stringify(config),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.detail || '保存配置失败')
  }
}

/** 重启服务（仅主管理员） */
export async function restartService(): Promise<void> {
  const res = await fetch(`${API_BASE}/api/admin/restart`, {
    method: 'POST',
    headers: getHeaders(true),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.detail || '重启失败')
  }
}

export async function getSsoStatus(): Promise<{ enabled: boolean }> {
  const res = await fetch(`${API_BASE}/api/auth/sso-status`)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || '获取 SSO 状态失败')
  return { enabled: !!data.enabled }
}

export async function ssoLogin(ticket: string): Promise<LoginResponse> {
  const res = await fetch(`${API_BASE}/api/auth/sso-login`, {
    method: 'POST',
    headers: getHeaders(false),
    body: JSON.stringify({ ticket }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || data.error || 'SSO 登录失败')
  return data
}

export async function getSsoSettings(): Promise<SsoSettings> {
  const res = await fetch(`${API_BASE}/api/admin/sso-settings`, {
    headers: getHeaders(true),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || '获取 SSO 配置失败')
  return data as SsoSettings
}

export async function saveSsoSettings(body: Partial<SsoSettings> & { sharedSecret?: string }): Promise<SsoSettings> {
  const res = await fetch(`${API_BASE}/api/admin/sso-settings`, {
    method: 'PUT',
    headers: getHeaders(true),
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || '保存 SSO 配置失败')
  return data as SsoSettings
}

export async function getSsoSecret(): Promise<{ hasSecret: boolean; sharedSecret: string }> {
  const res = await fetch(`${API_BASE}/api/admin/sso-settings/secret`, {
    headers: getHeaders(true),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || '获取密钥失败')
  return { hasSecret: !!data.hasSecret, sharedSecret: String(data.sharedSecret || '') }
}

/** 批量导入用户（新模板：工号,姓名,邮箱,职位,中心,部门,子部门；旧模板：工号,邮箱,中心,部门） */
export async function importUsers(users: {
  employeeId: string
  name: string
  email: string
  jobTitle?: string
  center?: string
  department?: string
  subDepartment?: string
}[]): Promise<{ created: number; skipped: any[] }> {
  const res = await fetch(`${API_BASE}/api/users/import`, {
    method: 'POST',
    headers: getHeaders(true),
    body: JSON.stringify({ users }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || '导入失败')
  return data
}

/** 批量修改用户角色 */
export async function batchUpdateRole(userIds: string[], role: string): Promise<{ updated: number }> {
  const res = await fetch(`${API_BASE}/api/users/batch-role`, {
    method: 'POST',
    headers: getHeaders(true),
    body: JSON.stringify({ userIds, role }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || '操作失败')
  return data
}

/** 删除用户 */
export async function deleteUser(userId: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/users/${userId}`, {
    method: 'DELETE',
    headers: getHeaders(true),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.detail || '删除失败')
  }
}

/** 更新用户（管理员） */
export async function updateUser(
  userId: string,
  updates: Partial<{
    name: string
    email: string
    role: 'admin' | 'sub_admin' | 'employee'
    employeeId: string
    center: string
    department: string
    subDepartment: string
    jobTitle: string
    showWatermark: boolean
  }>
): Promise<User> {
  const res = await fetch(`${API_BASE}/api/users/${userId}`, {
    method: 'PUT',
    headers: getHeaders(true),
    body: JSON.stringify(updates),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || '更新失败')
  return data as User
}

/** 修改密码 */
export async function changePassword(newPassword: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/auth/change-password`, {
    method: 'POST',
    headers: getHeaders(true),
    body: JSON.stringify({ newPassword }),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.detail || '修改失败')
  }
}

/** 跳过修改密码提示 */
export async function dismissPasswordPrompt(): Promise<void> {
  const res = await fetch(`${API_BASE}/api/auth/dismiss-password-prompt`, {
    method: 'POST',
    headers: getHeaders(true),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.detail || '操作失败')
  }
}

/** 统一导出，供 import { authApi } 使用 */
export const authApi = {
  login,
  getMe,
  getUsers,
  createUser,
  register,
  importUsers,
  batchUpdateRole,
  deleteUser,
  updateUser,
  changePassword,
  dismissPasswordPrompt,
  getSystemConfig,
  saveSystemConfig,
  restartService,
  getSsoStatus,
  ssoLogin,
  getSsoSettings,
  saveSsoSettings,
  getSsoSecret,
}
