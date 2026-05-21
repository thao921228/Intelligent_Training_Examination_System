/**
 * 题库分类与题库（独立分表，与课程/考试/知识库无关）
 */
import { apiUrl } from '@/config'
import type { Question } from '@/types/exam'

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

function mapFolder(f: Record<string, unknown>) {
  return {
    ...f,
    id: String(f.id),
    parentId: f.parentId != null ? String(f.parentId) : null,
    ownerId: f.ownerId != null ? String(f.ownerId) : f.ownerId,
    sharedWithIds: Array.isArray(f.sharedWithIds) ? f.sharedWithIds.map((x: unknown) => String(x)) : [],
    createdAt: f.createdAt ? new Date(String(f.createdAt)) : new Date(),
  }
}

export async function getQuestionBankFolders(): Promise<ReturnType<typeof mapFolder>[]> {
  const res = await fetch(`${API_BASE}/api/question-bank-folders`, { headers: headers() })
  if (!res.ok) throw new Error(res.status === 401 ? '请重新登录' : `加载题库分类失败 ${res.status}`)
  const list = await res.json()
  return Array.isArray(list) ? list.map((f: Record<string, unknown>) => mapFolder(f)) : []
}

export async function createQuestionBankFolder(data: { name: string; parentId?: string | null }): Promise<ReturnType<typeof mapFolder>> {
  const res = await fetch(`${API_BASE}/api/question-bank-folders`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ name: (data.name || '').trim() || '未命名', parentId: data.parentId ?? null }),
  })
  const row = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(typeof row?.detail === 'string' ? row.detail : `创建题库分类失败 ${res.status}`)
  return mapFolder(row as Record<string, unknown>)
}

export async function deleteQuestionBankFolder(folderId: number): Promise<void> {
  const res = await fetch(`${API_BASE}/api/question-bank-folders/${folderId}`, { method: 'DELETE', headers: headers() })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(typeof body?.detail === 'string' ? body.detail : `删除失败 ${res.status}`)
  }
}

export async function shareQuestionBankFolder(folderId: number, sharedWithIds: string[]): Promise<ReturnType<typeof mapFolder>> {
  const res = await fetch(`${API_BASE}/api/question-bank-folders/${folderId}/share`, {
    method: 'PUT',
    headers: headers(),
    body: JSON.stringify({ sharedWithIds }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(typeof body?.detail === 'string' ? body.detail : `分享失败 ${res.status}`)
  return mapFolder(body as Record<string, unknown>)
}

export interface QuestionBankSummary {
  id: string
  folderId: string | null
  ownerId: string | null
  title: string
  description: string
  difficulty: string
  questionTypes: { single: number; multiple: number; trueFalse: number }
  createdAt: Date
  updatedAt?: Date | null
}

function mapBank(b: Record<string, unknown>): QuestionBankSummary {
  const qt = b.questionTypes as QuestionBankSummary['questionTypes'] | undefined
  return {
    id: String(b.id),
    folderId: b.folderId != null && String(b.folderId) !== '' ? String(b.folderId) : null,
    ownerId: b.ownerId != null ? String(b.ownerId) : null,
    title: String(b.title ?? ''),
    description: String(b.description ?? ''),
    difficulty: String(b.difficulty ?? 'medium'),
    questionTypes: qt && typeof qt === 'object' ? qt : { single: 0, multiple: 0, trueFalse: 0 },
    createdAt: b.createdAt ? new Date(String(b.createdAt)) : new Date(),
    updatedAt: b.updatedAt ? new Date(String(b.updatedAt)) : null,
  }
}

export async function listQuestionBanks(): Promise<QuestionBankSummary[]> {
  const res = await fetch(`${API_BASE}/api/question-banks`, { headers: headers() })
  if (!res.ok) throw new Error(res.status === 401 ? '请重新登录' : `加载题库列表失败 ${res.status}`)
  const list = await res.json()
  return Array.isArray(list) ? list.map((x: Record<string, unknown>) => mapBank(x)) : []
}

export async function getQuestionBank(bankId: string): Promise<QuestionBankSummary> {
  const res = await fetch(`${API_BASE}/api/question-banks/${encodeURIComponent(bankId)}`, { headers: headers() })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(typeof body?.detail === 'string' ? body.detail : `加载题库失败 ${res.status}`)
  return mapBank(body as Record<string, unknown>)
}

export async function getQuestionBankQuestions(bankId: string): Promise<Question[]> {
  const res = await fetch(`${API_BASE}/api/question-banks/${encodeURIComponent(bankId)}/questions`, { headers: headers() })
  const body = await res.json().catch(() => [])
  if (!res.ok) throw new Error(`加载题目失败 ${res.status}`)
  const list = Array.isArray(body) ? body : []
  return list.map((q: Record<string, unknown>) => ({
    id: String(q.id),
    type: q.type as Question['type'],
    content: String(q.content ?? ''),
    options: Array.isArray(q.options) ? (q.options as string[]) : [],
    correctAnswer: q.correctAnswer as Question['correctAnswer'],
    difficulty: (q.difficulty || 'medium') as Question['difficulty'],
    score: q.score != null ? Number(q.score) : undefined,
    createdAt: q.createdAt ? new Date(String(q.createdAt)) : new Date(),
  }))
}

export async function createQuestionBank(payload: {
  folderId?: string | null
  title: string
  description?: string
  difficulty: string
  questions: Question[]
}): Promise<QuestionBankSummary> {
  const res = await fetch(`${API_BASE}/api/question-banks`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      folderId: payload.folderId ?? null,
      title: payload.title,
      description: payload.description ?? '',
      difficulty: payload.difficulty,
      questions: payload.questions,
    }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(typeof body?.detail === 'string' ? body.detail : `创建题库失败 ${res.status}`)
  return mapBank(body as Record<string, unknown>)
}

export async function updateQuestionBank(
  bankId: string,
  payload: {
    folderId?: string | null
    title?: string
    description?: string
    difficulty?: string
    questions?: Question[]
  }
): Promise<QuestionBankSummary> {
  const res = await fetch(`${API_BASE}/api/question-banks/${encodeURIComponent(bankId)}`, {
    method: 'PUT',
    headers: headers(),
    body: JSON.stringify(payload),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(typeof body?.detail === 'string' ? body.detail : `更新题库失败 ${res.status}`)
  return mapBank(body as Record<string, unknown>)
}

export async function deleteQuestionBank(bankId: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/question-banks/${encodeURIComponent(bankId)}`, {
    method: 'DELETE',
    headers: headers(),
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(typeof body?.detail === 'string' ? body.detail : `删除失败 ${res.status}`)
  }
}
