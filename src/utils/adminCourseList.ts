import { getCourses as getCoursesApi, getCourseFolders as getCourseFoldersApi } from '@/services/courseApi'
import type { Course } from '@/types/course'

type UserLike = { id?: string; role?: string } | null | undefined

function filterCoursesForAdmin(
  courses: Course[],
  user: UserLike,
  folders: Array<{ id: string; ownerId?: string; sharedWithIds?: string[] }>
): Course[] {
  const folderOwnerById = new Map<string, string>()
  const folderSharedById = new Map<string, string[]>()
  folders.forEach(f => {
    if (f?.id && (f as { ownerId?: string }).ownerId) {
      folderOwnerById.set(String(f.id), String((f as { ownerId?: string }).ownerId))
    }
    folderSharedById.set(String(f.id), Array.isArray((f as { sharedWithIds?: string[] }).sharedWithIds) ? (f as { sharedWithIds?: string[] }).sharedWithIds!.map(String) : [])
  })
  return courses.filter((course: Course & { ownerId?: string; folderId?: string | null }) => {
    if (user?.role === 'admin') return true
    if (!user) return false
    // 子管理员不再放行 owner 缺失的历史脏数据，避免后续触发无权限接口调用
    if (!course.ownerId) return false
    if (String(course.ownerId) === String(user.id)) return true
    if (user.role === 'sub_admin') {
      const folderOwner = course.folderId ? folderOwnerById.get(String(course.folderId)) : undefined
      if (folderOwner && String(folderOwner) === String(user.id)) return true
      const folderShared = course.folderId ? folderSharedById.get(String(course.folderId)) || [] : []
      if (folderShared.includes(String(user.id))) return true
    }
    return false
  })
}

/**
 * 管理员侧课程列表：仅使用 API（失败时返回空数组，避免与数据库脱节）。
 */
export async function loadAdminCoursesList(
  user: UserLike,
  options: { allowLocalFallback?: boolean } = {}
): Promise<Course[]> {
  void options
  let folders: Array<{ id: string; ownerId?: string; sharedWithIds?: string[] }> = []
  try {
    const apiFolders = await getCourseFoldersApi()
    if (Array.isArray(apiFolders)) folders = apiFolders as any
  } catch {
    // keep empty
  }
  try {
    const apiCourses = await getCoursesApi()
    if (Array.isArray(apiCourses)) {
      return filterCoursesForAdmin(apiCourses as Course[], user, folders)
    }
  } catch {
    return []
  }
  return []
}
