/**
 * 考试/题目/考试结果 API（与后端 DB 对接）
 */
import { apiUrl } from '@/config'

const API_BASE = apiUrl

function getToken(): string | null {
  try {
    return sessionStorage.getItem('token')
  } catch {
    return null
  }
}

function headers(): HeadersInit {
  const h: HeadersInit = { 'Content-Type': 'application/json' }
  const token = getToken()
  if (token) h['Authorization'] = `Bearer ${token}`
  return h
}

export async function getExams(courseId: number, scope: 'all' | 'lesson' | 'standalone' = 'all'): Promise<any[]> {
  const q = scope && scope !== 'all' ? `?scope=${scope}` : ''
  const res = await fetch(`${API_BASE}/api/courses/${courseId}/exams${q}`, { headers: headers() })
  if (!res.ok) throw new Error(res.status === 401 ? '请重新登录' : `加载考试列表失败 ${res.status}`)
  return res.json()
}

export async function getMyExams(scope: 'all' | 'lesson' | 'standalone' = 'standalone'): Promise<any[]> {
  const q = scope && scope !== 'all' ? `?scope=${scope}` : ''
  const res = await fetch(`${API_BASE}/api/me/exams${q}`, { headers: headers() })
  if (!res.ok) throw new Error(res.status === 401 ? '请重新登录' : `加载我的考试失败 ${res.status}`)
  return res.json()
}

export async function createExam(courseId: number, data: any): Promise<any> {
  const res = await fetch(`${API_BASE}/api/courses/${courseId}/exams`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ ...data, courseId: String(courseId) }),
  })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || `创建考试失败 ${res.status}`)
  return res.json()
}

export async function getExam(examId: number): Promise<any> {
  const res = await fetch(`${API_BASE}/api/exams/${examId}`, { headers: headers() })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`加载考试失败 ${res.status}`)
  return res.json()
}

export async function updateExam(examId: number, data: any): Promise<any> {
  const res = await fetch(`${API_BASE}/api/exams/${examId}`, {
    method: 'PUT',
    headers: headers(),
    body: JSON.stringify(data),
  })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || `更新考试失败 ${res.status}`)
  return res.json()
}

export async function deleteExam(examId: number): Promise<void> {
  const res = await fetch(`${API_BASE}/api/exams/${examId}`, { method: 'DELETE', headers: headers() })
  if (!res.ok) throw new Error(res.status === 404 ? '考试不存在' : `删除失败 ${res.status}`)
}

export async function getQuestions(examId: number): Promise<any[]> {
  const res = await fetch(`${API_BASE}/api/exams/${examId}/questions`, { headers: headers() })
  if (!res.ok) throw new Error(`加载题目失败 ${res.status}`)
  return res.json()
}

export async function setQuestions(examId: number, questions: any[]): Promise<any> {
  const res = await fetch(`${API_BASE}/api/exams/${examId}/questions`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ questions }),
  })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || `保存题目失败 ${res.status}`)
  return res.json()
}

export async function createQuestion(data: { examId: string; type: string; content: string; options: any[]; correctAnswer: any; difficulty?: string }): Promise<any> {
  const res = await fetch(`${API_BASE}/api/questions`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(data),
  })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || `创建题目失败 ${res.status}`)
  return res.json()
}

export async function updateQuestion(questionId: number, data: any): Promise<any> {
  const res = await fetch(`${API_BASE}/api/questions/${questionId}`, {
    method: 'PUT',
    headers: headers(),
    body: JSON.stringify(data),
  })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || `更新题目失败 ${res.status}`)
  return res.json()
}

export async function deleteQuestion(questionId: number): Promise<void> {
  const res = await fetch(`${API_BASE}/api/questions/${questionId}`, { method: 'DELETE', headers: headers() })
  if (!res.ok) throw new Error(res.status === 404 ? '题目不存在' : `删除失败 ${res.status}`)
}

export async function getExamResult(examId: number): Promise<any> {
  const res = await fetch(`${API_BASE}/api/exams/${examId}/result`, { headers: headers() })
  if (!res.ok) throw new Error(`加载考试结果失败 ${res.status}`)
  return res.json()
}

export async function submitExam(examId: number, data: { score: number; totalScore: number; answers: Record<string, any>; passed: boolean }): Promise<any> {
  const res = await fetch(`${API_BASE}/api/exams/${examId}/submit`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(data),
  })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || `提交失败 ${res.status}`)
  return res.json()
}

export async function getMyExamResults(): Promise<any[]> {
  const res = await fetch(`${API_BASE}/api/me/exam-results`, { headers: headers() })
  if (!res.ok) throw new Error(`加载考试结果失败 ${res.status}`)
  return res.json()
}

export async function getExamResultsByExam(examId: number): Promise<any[]> {
  const res = await fetch(`${API_BASE}/api/exams/${examId}/results`, { headers: headers() })
  if (!res.ok) throw new Error(`加载考试结果失败 ${res.status}`)
  return res.json()
}
