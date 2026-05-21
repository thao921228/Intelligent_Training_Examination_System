/**
 * 课程/课时/学习进度 API（与后端 DB 对接）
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

export interface CourseListOptions {
  assignedOnly?: boolean
}

export interface KnowledgeFolder {
  id: string
  name: string
  parentId: string | null
  ownerId: string
  sharedWithIds?: string[]
  createdAt: Date
}

export interface KnowledgeAsset {
  id: string
  name: string
  type: string
  size: number
  url: string
  ossObjectKey?: string | null
  ossBucketName?: string | null
  previewPath?: string | null
  localCachePath?: string | null
  folderId: string | null
  ownerId: string
  createdAt: Date
}

/** 课程分类列表（主管理员全部，子管理员仅自己的） */
export async function getCourseFolders(): Promise<any[]> {
  const res = await fetch(`${API_BASE}/api/course-folders`, { headers: headers() })
  if (!res.ok) throw new Error(res.status === 401 ? '请重新登录' : `加载分类失败 ${res.status}`)
  const list = await res.json()
  return Array.isArray(list) ? list.map((f: any) => ({ ...f, sharedWithIds: Array.isArray(f.sharedWithIds) ? f.sharedWithIds.map((x: any) => String(x)) : [], createdAt: f.createdAt ? new Date(f.createdAt) : new Date() })) : []
}

/** 创建课程分类（返回带 DB id 的分类，新建课程可挂到其下） */
export async function createCourseFolder(data: { name: string; parentId?: string | null }): Promise<any> {
  const res = await fetch(`${API_BASE}/api/course-folders`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ name: data.name?.trim() || '未命名', parentId: data.parentId ?? null }),
  })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || `创建分类失败 ${res.status}`)
  const folder = await res.json()
  return { ...folder, createdAt: folder.createdAt ? new Date(folder.createdAt) : new Date() }
}

/** 删除课程分类（主管理员可删任意，子管理员仅可删自己创建的；非空不可删） */
export async function deleteCourseFolder(folderId: number): Promise<void> {
  const res = await fetch(`${API_BASE}/api/course-folders/${folderId}`, { method: 'DELETE', headers: headers() })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(typeof body?.detail === 'string' ? body.detail : `删除失败 ${res.status}`)
  }
}

export async function shareCourseFolder(folderId: number, sharedWithIds: string[]): Promise<any> {
  const res = await fetch(`${API_BASE}/api/course-folders/${folderId}/share`, {
    method: 'PUT',
    headers: headers(),
    body: JSON.stringify({ sharedWithIds }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(typeof body?.detail === 'string' ? body.detail : `分享失败 ${res.status}`)
  return body
}

/** 考试分类列表 */
export async function getExamFolders(): Promise<any[]> {
  const res = await fetch(`${API_BASE}/api/exam-folders`, { headers: headers() })
  if (!res.ok) throw new Error(res.status === 401 ? '请重新登录' : `加载考试分类失败 ${res.status}`)
  const list = await res.json()
  return Array.isArray(list) ? list.map((f: any) => ({ ...f, id: String(f.id), parentId: f.parentId != null ? String(f.parentId) : null, ownerId: f.ownerId != null ? String(f.ownerId) : f.ownerId, sharedWithIds: Array.isArray(f.sharedWithIds) ? f.sharedWithIds.map((x: any) => String(x)) : [], createdAt: f.createdAt ? new Date(f.createdAt) : new Date() })) : []
}

/** 新建考试分类 */
export async function createExamFolder(data: { name: string; parentId?: string | null; ownerId?: string | number }): Promise<any> {
  const res = await fetch(`${API_BASE}/api/exam-folders`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ name: (data.name || '').trim() || '未命名', parentId: data.parentId ?? null }),
  })
  const row = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(typeof row?.detail === 'string' ? row.detail : `创建考试分类失败 ${res.status}`)
  return { ...row, id: String(row.id), parentId: row.parentId != null ? String(row.parentId) : null, ownerId: String(row.ownerId), createdAt: row.createdAt ? new Date(row.createdAt) : new Date() }
}

/** 删除考试分类（非空不可删） */
export async function deleteExamFolder(folderId: number): Promise<void> {
  const res = await fetch(`${API_BASE}/api/exam-folders/${folderId}`, { method: 'DELETE', headers: headers() })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(typeof body?.detail === 'string' ? body.detail : `删除失败 ${res.status}`)
  }
}

export async function shareExamFolder(folderId: number, sharedWithIds: string[]): Promise<any> {
  const res = await fetch(`${API_BASE}/api/exam-folders/${folderId}/share`, {
    method: 'PUT',
    headers: headers(),
    body: JSON.stringify({ sharedWithIds }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(typeof body?.detail === 'string' ? body.detail : `分享失败 ${res.status}`)
  return body
}

/** 知识库分类列表 */
export async function getKnowledgeFolders(): Promise<KnowledgeFolder[]> {
  const res = await fetch(`${API_BASE}/api/knowledge/folders`, { headers: headers() })
  if (!res.ok) throw new Error(res.status === 401 ? '请重新登录' : `加载知识库分类失败 ${res.status}`)
  const list = await res.json()
  return Array.isArray(list) ? list.map((f: any) => ({ ...f, sharedWithIds: Array.isArray(f.sharedWithIds) ? f.sharedWithIds.map((x: any) => String(x)) : [], createdAt: f.createdAt ? new Date(f.createdAt) : new Date() })) : []
}

/** 新建知识库分类 */
export async function createKnowledgeFolder(data: { name: string; parentId?: string | null }): Promise<KnowledgeFolder> {
  const res = await fetch(`${API_BASE}/api/knowledge/folders`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ name: data.name?.trim() || '未命名', parentId: data.parentId ?? null }),
  })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || `创建知识库分类失败 ${res.status}`)
  const row = await res.json()
  return { ...row, createdAt: row.createdAt ? new Date(row.createdAt) : new Date() }
}

/** 删除知识库分类（非空不可删） */
export async function deleteKnowledgeFolder(folderId: number): Promise<void> {
  const res = await fetch(`${API_BASE}/api/knowledge/folders/${folderId}`, { method: 'DELETE', headers: headers() })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(typeof body?.detail === 'string' ? body.detail : `删除失败 ${res.status}`)
  }
}

export async function shareKnowledgeFolder(folderId: number, sharedWithIds: string[]): Promise<any> {
  const res = await fetch(`${API_BASE}/api/knowledge/folders/${folderId}/share`, {
    method: 'PUT',
    headers: headers(),
    body: JSON.stringify({ sharedWithIds }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(typeof body?.detail === 'string' ? body.detail : `分享失败 ${res.status}`)
  return body
}

/** 知识库素材列表 */
export async function getKnowledgeAssets(folderId?: number): Promise<KnowledgeAsset[]> {
  const q = Number.isInteger(folderId) ? `?folder_id=${folderId}` : ''
  const res = await fetch(`${API_BASE}/api/knowledge/assets${q}`, { headers: headers() })
  if (!res.ok) throw new Error(res.status === 401 ? '请重新登录' : `加载知识库素材失败 ${res.status}`)
  const list = await res.json()
  return Array.isArray(list) ? list.map((a: any) => ({ ...a, createdAt: a.createdAt ? new Date(a.createdAt) : new Date() })) : []
}

/** 写入知识库素材元数据（文件已由 /api/upload 上传） */
export async function createKnowledgeAsset(data: {
  name: string
  type: string
  size: number
  url: string
  ossObjectKey?: string | null
  ossBucketName?: string | null
  ossRegion?: string | null
  previewPath?: string | null
  localCachePath?: string | null
  folderId?: string | null
}): Promise<KnowledgeAsset> {
  const res = await fetch(`${API_BASE}/api/knowledge/assets`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(data),
  })
  const text = await res.text()
  let body: any = {}
  try { body = text ? JSON.parse(text) : {} } catch { }
  if (!res.ok) throw new Error(body?.detail || text || `保存知识库素材失败 ${res.status}`)
  return { ...body, createdAt: body.createdAt ? new Date(body.createdAt) : new Date() }
}

/** 删除知识库素材 */
export async function deleteKnowledgeAsset(assetId: number): Promise<void> {
  const res = await fetch(`${API_BASE}/api/knowledge/assets/${assetId}`, { method: 'DELETE', headers: headers() })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(typeof body?.detail === 'string' ? body.detail : `删除失败 ${res.status}`)
  }
}

export function getKnowledgeAssetDownloadUrl(assetId: string | number): string {
  return `${API_BASE}/api/knowledge/assets/${assetId}/download`
}

export async function downloadKnowledgeAsset(assetId: string | number): Promise<Blob> {
  const res = await fetch(getKnowledgeAssetDownloadUrl(assetId), { headers: headers() })
  if (!res.ok) throw new Error(res.status === 401 ? '请重新登录' : `下载失败 ${res.status}`)
  return res.blob()
}

/** 知识库文件上传（后端负责：上传存储 + 写入 DB）。可选 customName 用于带后缀/去重后的显示名 */
export async function uploadKnowledgeAsset(
  file: File,
  folderId?: string | null,
  customName?: string | null
): Promise<KnowledgeAsset> {
  const form = new FormData()
  form.append('file', file)
  if (folderId != null && folderId !== '' && folderId !== 'none') form.append('folderId', String(folderId))
  if (customName != null && customName !== '') form.append('name', customName)
  const h: HeadersInit = {}
  const token = getToken()
  if (token) h['Authorization'] = `Bearer ${token}`
  const res = await fetch(`${API_BASE}/api/knowledge/upload`, {
    method: 'POST',
    headers: h,
    body: form,
  })
  const text = await res.text()
  let body: any = {}
  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    body = {}
  }
  if (!res.ok) throw new Error((body as any)?.detail || text || `上传失败 ${res.status}`)
  const row = body as any
  return { ...row, createdAt: row.createdAt ? new Date(row.createdAt) : new Date() }
}

/** 课程列表：管理员全部，员工仅已分配 */
export async function getCourses(options: CourseListOptions = {}): Promise<any[]> {
  const q = options.assignedOnly ? '?assigned_only=true' : ''
  const res = await fetch(`${API_BASE}/api/courses${q}`, { headers: headers() })
  if (!res.ok) throw new Error(res.status === 401 ? '请重新登录' : `加载失败 ${res.status}`)
  return res.json()
}

/** 课程详情（含课时） */
export async function getCourse(courseId: number): Promise<any | null> {
  const res = await fetch(`${API_BASE}/api/courses/${courseId}`, { headers: headers() })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(res.status === 401 ? '请重新登录' : `加载失败 ${res.status}`)
  return res.json()
}

export async function createCourse(data: {
  title: string
  description?: string
  folderId?: string | null
  published?: boolean
  allowResumeExit?: boolean
  assignedEmployees?: string[]
  category?: string
}): Promise<any> {
  const res = await fetch(`${API_BASE}/api/courses`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(data),
  })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || `创建失败 ${res.status}`)
  return res.json()
}

export async function updateCourse(
  courseId: number,
  data: Partial<{ title: string; description: string; folderId: string | null; ownerId: string; published: boolean; publishedAt: string | null; scheduledPublishAt: string | null; allowResumeExit: boolean; assignedEmployees: string[]; category: string; expectedUpdatedAt: string | null }>
): Promise<any> {
  const res = await fetch(`${API_BASE}/api/courses/${courseId}`, {
    method: 'PUT',
    headers: headers(),
    body: JSON.stringify(data),
  })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || `更新失败 ${res.status}`)
  return res.json()
}

/** 发布课程：发布前批量缓冲/转换课时文件（后端执行），成功后才会真正 published=true */
export async function publishCourse(courseId: number, data: { assignedEmployees: string[]; expectedUpdatedAt?: string | null; scheduledPublishAt?: string | null }): Promise<any> {
  const res = await fetch(`${API_BASE}/api/courses/${courseId}/publish`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      assignedEmployees: data.assignedEmployees || [],
      expectedUpdatedAt: data.expectedUpdatedAt ?? null,
      scheduledPublishAt: data.scheduledPublishAt ?? null,
    }),
  })
  const payload = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error((payload as any)?.detail?.msg || (payload as any)?.detail || `发布失败 ${res.status}`)
  }
  return payload
}

export async function deleteCourse(courseId: number): Promise<void> {
  const res = await fetch(`${API_BASE}/api/courses/${courseId}`, { method: 'DELETE', headers: headers() })
  if (!res.ok) throw new Error(res.status === 404 ? '课程不存在' : `删除失败 ${res.status}`)
}

export async function getLessons(courseId: number): Promise<any[]> {
  const res = await fetch(`${API_BASE}/api/courses/${courseId}/lessons`, { headers: headers() })
  if (!res.ok) throw new Error(`加载课时失败 ${res.status}`)
  return res.json()
}

export async function createLesson(courseId: number, data: {
  title: string
  content?: string
  duration: number
  tabSwitchCheckEnabled?: boolean
  tabSwitchLimit?: number
  files?: any[]
}): Promise<any> {
  const res = await fetch(`${API_BASE}/api/courses/${courseId}/lessons`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(data),
  })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || `创建课时失败 ${res.status}`)
  return res.json()
}

export async function updateLesson(lessonId: number, data: Partial<{
  title: string
  content: string
  duration: number
  tabSwitchCheckEnabled: boolean
  tabSwitchLimit: number
  files: any[]
  expectedUpdatedAt: string | null
}>): Promise<any> {
  const res = await fetch(`${API_BASE}/api/lessons/${lessonId}`, {
    method: 'PUT',
    headers: headers(),
    body: JSON.stringify(data),
  })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || `更新课时失败 ${res.status}`)
  return res.json()
}

export async function deleteLesson(lessonId: number): Promise<void> {
  const res = await fetch(`${API_BASE}/api/lessons/${lessonId}`, { method: 'DELETE', headers: headers() })
  if (!res.ok) throw new Error(res.status === 404 ? '课时不存在' : `删除失败 ${res.status}`)
}

/** 课时文件预览 URL（需带 Cookie/Authorization 请求） */
export function getLessonFilePreviewUrl(lessonId: string | number, fileIndex: number): string {
  const token = getToken()
  const q = token ? `?token=${encodeURIComponent(token)}` : ''
  return `${API_BASE || ''}/api/lesson/${lessonId}/file/${fileIndex}/preview${q}`
}

/** 课时文件下载 URL */
export function getLessonFileDownloadUrl(lessonId: string | number, fileIndex: number): string {
  const token = getToken()
  const q = token ? `?token=${encodeURIComponent(token)}` : ''
  return `${API_BASE || ''}/api/lesson/${lessonId}/file/${fileIndex}/download${q}`
}

export async function getLearningProgress(courseId: number): Promise<{ completedLessons: string[]; lessonDurations: Record<string, number>; lastStudyAt: string | null; totalDurationSeconds: number }> {
  const res = await fetch(`${API_BASE}/api/learning-progress/${courseId}`, { headers: headers() })
  if (!res.ok) throw new Error(`加载进度失败 ${res.status}`)
  return res.json()
}

export async function setLearningProgress(
  courseId: number,
  data: { completedLessons: string[]; totalDurationSeconds?: number; lessonDurations?: Record<string, number> }
): Promise<void> {
  const res = await fetch(`${API_BASE}/api/learning-progress/${courseId}`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      completedLessons: data.completedLessons,
      totalDurationSeconds: data.totalDurationSeconds ?? 0,
      lessonDurations: data.lessonDurations ?? {},
    }),
  })
  if (!res.ok) throw new Error(`保存进度失败 ${res.status}`)
}

export async function listCourseLearningProgress(
  courseId: number
): Promise<Array<{ userId: string; completedLessons: string[]; lessonDurations?: Record<string, number>; lastStudyAt: string | null; totalDurationSeconds: number }>> {
  const res = await fetch(`${API_BASE}/api/courses/${courseId}/learning-progress`, { headers: headers() })
  if (!res.ok) throw new Error(`加载课程学习进度失败 ${res.status}`)
  const data = await res.json().catch(() => [])
  return Array.isArray(data) ? data : []
}

/** 课程评论列表 */
export async function getCourseComments(courseId: number): Promise<any[]> {
  const res = await fetch(`${API_BASE}/api/courses/${courseId}/comments`, { headers: headers() })
  if (!res.ok) throw new Error(res.status === 403 ? '无权限' : `加载评论失败 ${res.status}`)
  return res.json()
}

/** 发布课程评论 */
export async function createCourseComment(courseId: number, content: string): Promise<any> {
  const res = await fetch(`${API_BASE}/api/courses/${courseId}/comments`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ content }),
  })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || `发布失败 ${res.status}`)
  return res.json()
}

/** 点赞/点踩评论，reaction: 'like' | 'dislike' | null（取消） */
export async function setCommentReaction(courseId: number, commentId: number, reaction: 'like' | 'dislike' | null): Promise<any> {
  const res = await fetch(`${API_BASE}/api/courses/${courseId}/comments/${commentId}/reaction`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ reaction }),
  })
  if (!res.ok) throw new Error(`操作失败 ${res.status}`)
  return res.json()
}

/** 课时点赞/点踩（与评论无关）：获取当前课时的点赞/点踩数与当前用户反应 */
export async function getLessonReaction(lessonId: number): Promise<{ likeCount: number; dislikeCount: number; myReaction: string | null }> {
  const res = await fetch(`${API_BASE}/api/lessons/${lessonId}/reaction`, { headers: headers() })
  if (!res.ok) throw new Error(`加载失败 ${res.status}`)
  return res.json()
}

/** 课时点赞/点踩：reaction 为 'like' | 'dislike' | null（取消） */
export async function setLessonReaction(lessonId: number, reaction: 'like' | 'dislike' | null): Promise<{ likeCount: number; dislikeCount: number; myReaction: string | null }> {
  const res = await fetch(`${API_BASE}/api/lessons/${lessonId}/reaction`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ reaction }),
  })
  if (!res.ok) throw new Error(`操作失败 ${res.status}`)
  return res.json()
}

/** 导出课程评论（管理员，触发 JSON 文件下载） */
export async function exportCourseComments(courseId: number): Promise<void> {
  const res = await fetch(`${API_BASE}/api/courses/${courseId}/comments/export`, { headers: headers() })
  if (!res.ok) throw new Error(`导出失败 ${res.status}`)
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `course-${courseId}-comments.json`
  a.click()
  URL.revokeObjectURL(url)
}

/** 课程下各课时点赞/点踩汇总（管理员） */
export async function getCourseLessonReactions(courseId: number): Promise<{ lessonId: string; lessonTitle: string; likeCount: number; dislikeCount: number }[]> {
  const res = await fetch(`${API_BASE}/api/courses/${courseId}/lesson-reactions`, { headers: headers() })
  if (!res.ok) throw new Error(`加载失败 ${res.status}`)
  const list = await res.json()
  return Array.isArray(list) ? list : []
}

/** 导出课程课时评价（管理员，触发 JSON 文件下载） */
export async function exportCourseLessonReactions(courseId: number): Promise<void> {
  const res = await fetch(`${API_BASE}/api/courses/${courseId}/lesson-reactions/export`, { headers: headers() })
  if (!res.ok) throw new Error(`导出失败 ${res.status}`)
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `course-${courseId}-lesson-reactions.json`
  a.click()
  URL.revokeObjectURL(url)
}
