import { useState, useEffect, useMemo, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Plus, Edit, Trash2, Eye, FileText, Video, FileEdit, Clock, Upload, Download, Send, Users, Bot, Edit3, X, ChevronRight, ChevronDown, FolderOpen, MoreVertical, MessageSquare, Check, Database } from 'lucide-react'
import FileUpload from '@/components/FileUpload'
import CSVFileUpload from '@/components/CSVFileUpload'
import EmployeeSelector from '@/components/EmployeeSelector'
import { dataService } from '@/services/dataService'
import { authApi } from '@/services/authApi'
import {
  getCourseFolders as getCourseFoldersApi,
  createCourseFolder as createCourseFolderApi,
  deleteCourseFolder as deleteCourseFolderApi,
  shareCourseFolder as shareCourseFolderApi,
  createCourse as createCourseApi,
  updateCourse as updateCourseApi,
  deleteCourse as deleteCourseApi,
  createLesson as createLessonApi,
  updateLesson as updateLessonApi,
  deleteLesson as deleteLessonApi,
  publishCourse as publishCourseApi,
  getCourseComments as getCourseCommentsApi,
  exportCourseComments as exportCourseCommentsApi,
  getCourseLessonReactions as getCourseLessonReactionsApi,
  exportCourseLessonReactions as exportCourseLessonReactionsApi,
  listCourseLearningProgress as listCourseLearningProgressApi,
  getKnowledgeFolders as getKnowledgeFoldersApi,
  getKnowledgeAssets as getKnowledgeAssetsApi,
  createKnowledgeAsset as createKnowledgeAssetApi,
  getLessonFilePreviewUrl,
  getLessonFileDownloadUrl,
} from '@/services/courseApi'
import { storageService } from '@/services/storage'
import { aiService } from '@/services/aiService'
import { getQuestionBankFolders, listQuestionBanks, getQuestionBankQuestions, createQuestionBank } from '@/services/questionBankApi'
import QuestionsEditorLikeBank from '@/components/QuestionsEditorLikeBank'
import CreateExamModal from '@/components/CreateExamModal'
import FilePreview from '@/components/FilePreview'
import { getExamResultsByExam as getExamResultsByExamApi } from '@/services/examApi'
import { apiUrl } from '@/config'
import { downloadCsvGbk } from '@/utils/csvGbk'
import { normalizeQuestionFromApi, selectValueForCorrectAnswer } from '@/utils/questionNormalize'
import { deriveExamMetricsFromQuestions, getDefaultPassScoreFromTotal } from '@/utils/examMetrics'
import { syncQuestionsToBankAndMapSources } from '@/utils/syncExamQuestionsToBank'
import { Course } from '@/types/course'
import { Folder } from '@/types/folder'
import { useAuthStore } from '@/store/authStore'
import {
  addLocationSuffix,
  type UploadLocation,
} from '@/utils/fileName'
import { loadAdminCoursesList } from '@/utils/adminCourseList'

const COURSES_SELECTED_FOLDER_KEY = 'admin_courses_selected_folder_id'

// 将输入框字符串解析为数字，空或非法时返回默认值（避免删除后无法清空再输入）
function parseNum(s: string | number, def: number): number {
  if (typeof s === 'number') return s
  if (s === '') return def
  const n = parseInt(s, 10)
  return Number.isNaN(n) ? def : n
}

function resolveLessonExamFileRef(
  rawUrl: string,
  baseApiUrl: string
): { filePath?: string; fileUrl?: string } | null {
  const url = (rawUrl || '').trim()
  if (!url) return null
  const base = baseApiUrl.replace(/\/$/, '')

  if (url.startsWith('http://') || url.startsWith('https://')) {
    return { fileUrl: url }
  }

  const clean = url.split('?')[0].split('#')[0]
  const uploadsMarker = '/uploads/'
  const uploadsIdx = clean.indexOf(uploadsMarker)
  if (uploadsIdx >= 0) {
    const fname = clean.slice(uploadsIdx + uploadsMarker.length).split('/').pop() || ''
    if (fname) return { filePath: decodeURIComponent(fname) }
  }

  const normalizedRelative = url.startsWith('/') ? url : `/${url}`
  return { fileUrl: `${base}${normalizedRelative}` }
}

function isLikelyUploadsPath(value: string): boolean {
  const v = (value || '').trim()
  if (!v) return false
  if (v.startsWith('/uploads/') || v.startsWith('uploads/')) return true
  return false
}

function isPlainFilename(value: string): boolean {
  const v = (value || '').trim().split('?')[0].split('#')[0]
  return !!v && !v.includes('/')
}

// 辅助函数：根据文件扩展名确定文件类型
const getFileType = (filename: string): 'pdf' | 'docx' | 'pptx' | 'video' | 'image' => {
  const ext = filename.toLowerCase().split('.').pop() || ''
  switch (ext) {
    case 'pdf':
      return 'pdf'
    case 'doc':
    case 'docx':
      return 'docx'
    case 'ppt':
    case 'pptx':
      return 'pptx'
    case 'mp4':
    case 'avi':
    case 'mov':
    case 'wmv':
    case 'flv':
    case 'webm':
      return 'video'
    case 'jpg':
    case 'jpeg':
    case 'png':
    case 'gif':
    case 'bmp':
    case 'svg':
      return 'image'
    default:
      return 'pdf' // 默认类型
  }
}

function isAutoCarryExamFile(filename: string): boolean {
  const ext = (filename || '').toLowerCase().split('.').pop() || ''
  return ['pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'txt'].includes(ext)
}

// 将扁平文件夹列表转为树形（仅一层：根 + 子）
function buildFolderTree(folders: Folder[]) {
  const root = folders.filter(f => !f.parentId)
  const getChildren = (id: string) => folders.filter(f => f.parentId === id)
  return { root, getChildren }
}

export default function CourseManagement() {
  const { user } = useAuthStore()
  const [courses, setCourses] = useState<Course[]>([])
  const [courseFolders, setCourseFolders] = useState<Folder[]>([])
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(() => {
    try {
      const v = sessionStorage.getItem(COURSES_SELECTED_FOLDER_KEY)
      return v && v !== '__ROOT__' ? v : null
    } catch {
      return null
    }
  })
  const [expandedFolderIds, setExpandedFolderIds] = useState<Set<string>>(new Set())
  const [newFolderName, setNewFolderName] = useState('')
  const [folderMenuOpen, setFolderMenuOpen] = useState<string | 'root' | null>(null)
  const [newFolderParentId, setNewFolderParentId] = useState<string | null | undefined>(undefined)
  const [allUsers, setAllUsers] = useState<{ id: string; name: string; email: string; role?: string }[]>([])
  const [sharingFolder, setSharingFolder] = useState<Folder | null>(null)
  const [shareTargetIds, setShareTargetIds] = useState<Set<string>>(new Set())
  /** 子管理员专用：只显示有权操作的分类（主管理员不显示此选项） */
  const [showOnlyOperableFolders, setShowOnlyOperableFolders] = useState(false)
  /** 多选：分类 / 课程，用于批量删除；仅在此模式下显示复选框 */
  const [folderBatchMode, setFolderBatchMode] = useState(false)
  const [courseBatchMode, setCourseBatchMode] = useState(false)
  const [selectedFolderIds, setSelectedFolderIds] = useState<Set<string>>(() => new Set())
  const [selectedCourseIds, setSelectedCourseIds] = useState<Set<string>>(() => new Set())

  useEffect(() => {
    authApi.getUsers().then(setAllUsers).catch(() => setAllUsers([]))
  }, [])

  const loadCourses = async () => {
    const filtered = await loadAdminCoursesList(user)
    setCourses(filtered)
  }

  const loadCourseFolders = async () => {
    try {
      const list = await getCourseFoldersApi()
      setCourseFolders(list)
      if (selectedFolderId !== null && !list.some(f => String(f.id) === String(selectedFolderId))) {
        setSelectedFolderId(null)
      }
    } catch (e: any) {
      console.error('加载课程分类失败:', e)
      setCourseFolders([])
    }
  }

  useEffect(() => {
    loadCourses()
    loadCourseFolders()
  }, [user])

  const selectedFolder = selectedFolderId ? courseFolders.find(f => String(f.id) === String(selectedFolderId)) : null
  useEffect(() => {
    try {
      sessionStorage.setItem(COURSES_SELECTED_FOLDER_KEY, selectedFolderId ?? '__ROOT__')
    } catch {
      // ignore
    }
  }, [selectedFolderId])

  const canViewFolder = (folder: Folder) => {
    if (!user) return false
    if (user.role === 'admin') return true
    if (String(folder.ownerId) === String(user.id)) return true
    const shared = (folder.sharedWithIds || []).map(String)
    return shared.includes(String(user.id))
  }
  const canOperateFolder = (folder: Folder) => canViewFolder(folder)
  const canOperateSelectedFolder = !selectedFolderId || !user ? false : (!!selectedFolder && canOperateFolder(selectedFolder))

  // 当前选中文件夹下的课程；子管理员在他人分类下不显示课程
  const coursesInFolder = (() => {
    if (user?.role === 'sub_admin' && selectedFolderId && selectedFolder && !canViewFolder(selectedFolder)) return []
    return courses.filter(c => (c.folderId ?? null) === selectedFolderId)
  })()

  const toggleExpand = (id: string) => {
    setExpandedFolderIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleAddFolder = async (parentId: string | null) => {
    const name = newFolderName.trim()
    if (!name || !user) return
    try {
      await createCourseFolderApi({ name, parentId: parentId ?? null })
      setNewFolderName('')
      setNewFolderParentId(undefined)
      setFolderMenuOpen(null)
      await loadCourseFolders()
      if (parentId) setExpandedFolderIds(prev => new Set(prev).add(parentId))
    } catch (e: any) {
      alert(e?.message || '创建分类失败')
    }
  }

  const isFolderEmpty = (id: string) => {
    const children = courseFolders.filter(f => f.parentId === id)
    const coursesInThisFolder = courses.filter(c => (c.folderId ?? null) === id)
    return children.length === 0 && coursesInThisFolder.length === 0
  }

  const handleDeleteFolder = async (id: string) => {
    const folder = courseFolders.find(f => f.id === id)
    if (!folder) return
    if (user?.role === 'sub_admin' && !canOperateFolder(folder)) {
      alert('无权限删除该分类')
      return
    }
    const children = courseFolders.filter(f => f.parentId === id)
    const coursesInThisFolder = courses.filter(c => (c.folderId ?? null) === id)
    const totalItems = children.length + coursesInThisFolder.length
    if (totalItems > 0) {
      const parts: string[] = []
      if (coursesInThisFolder.length > 0) parts.push(`${coursesInThisFolder.length} 门课程`)
      if (children.length > 0) parts.push(`${children.length} 个子分类`)
      alert(`该分类下还有 ${parts.join('、')}，无法删除。请先删除或移出后再删除分类。`)
      return
    }
    try {
      await deleteCourseFolderApi(Number(id))
    } catch (e: any) {
      alert(e?.message || '删除失败')
      return
    }
    await loadCourseFolders()
    loadCourses()
    setSelectedFolderIds(prev => { const n = new Set(prev); n.delete(id); return n })
    if (selectedFolderId === id) setSelectedFolderId(null)
  }

  const handleBatchDeleteFolders = async () => {
    const ids = Array.from(selectedFolderIds)
    if (ids.length === 0) return
    const nonEmpty = ids.filter(id => !isFolderEmpty(id))
    if (nonEmpty.length > 0) {
      alert(`所选分类中有 ${nonEmpty.length} 个非空，无法删除。请先清空或取消勾选。`)
      return
    }
    if (!confirm(`确定要删除选中的 ${ids.length} 个分类吗？`)) return
    for (const id of ids) {
      const folder = courseFolders.find(f => f.id === id)
      if (!folder || (user?.role === 'sub_admin' && !canOperateFolder(folder))) continue
      try {
        await deleteCourseFolderApi(Number(id))
      } catch {
        // 单条失败继续
      }
    }
    setSelectedFolderIds(new Set())
    setFolderBatchMode(false)
    await loadCourseFolders()
    loadCourses()
    if (ids.includes(selectedFolderId ?? '')) setSelectedFolderId(null)
  }

  const handleBatchDeleteCourses = async () => {
    const ids = Array.from(selectedCourseIds)
    if (ids.length === 0) return
    if (!confirm(`确定要删除选中的 ${ids.length} 门课程吗？`)) return
    for (const cidStr of ids) {
      const courseId = Number(cidStr)
      if (!Number.isInteger(courseId)) continue
      try {
        await deleteCourseApi(courseId)
      } catch {
        // 单条失败继续
      }
    }
    setSelectedCourseIds(new Set())
    setCourseBatchMode(false)
    loadCourses()
  }

  const [showCreateModal, setShowCreateModal] = useState(false)
  const [showLessonModal, setShowLessonModal] = useState(false)
  const [showExamModal, setShowExamModal] = useState(false)
  const [showPublishModal, setShowPublishModal] = useState(false)
  const [currentCourseId, setCurrentCourseId] = useState<string | null>(null)
  const [currentLessonId, setCurrentLessonId] = useState<string | null>(null)
  const [currentExamId, setCurrentExamId] = useState<string | null>(null)
  const [editExamContext, setEditExamContext] = useState<{ examId: string; courseId: string; readOnly?: boolean } | null>(null)
  const [lessonExamMetaByLessonId, setLessonExamMetaByLessonId] = useState<Record<string, { examId: string; hasQuestions: boolean }>>({})
  const [showLessonContentModal, setShowLessonContentModal] = useState(false)
  const [lessonContentTitle, setLessonContentTitle] = useState('')
  const [lessonContentMeta, setLessonContentMeta] = useState<{
    title: string
    description: string
    duration: number
    tabSwitchCheckEnabled: boolean
    tabSwitchLimit: number
  } | null>(null)
  const [lessonContentFiles, setLessonContentFiles] = useState<Array<{ name: string; type: string; size: number; previewUrl: string; downloadUrl: string }>>([])
  const [lessonContentIndex, setLessonContentIndex] = useState(0)
  const [editingCourseId, setEditingCourseId] = useState<string | null>(null)
  
  const [newCourse, setNewCourse] = useState({
    title: '',
    description: '',
    category: '',
    files: [] as any[],
    expiresAt: '' as string,
    allowResumeExit: false,
  })

  const [newLesson, setNewLesson] = useState({
    title: '',
    description: '',
    duration: 30,
    files: [] as any[],
    tabSwitchCheckEnabled: true,
    tabSwitchLimit: 3
  })

  const [editingLessonId, setEditingLessonId] = useState<string | null>(null)
  const [editingLessonFiles, setEditingLessonFiles] = useState<any[]>([])
  const [courseCardMenuOpen, setCourseCardMenuOpen] = useState<string | null>(null)
  const [lessonMenuOpen, setLessonMenuOpen] = useState<string | null>(null)

  const handleLessonFileUpload = async (file: File, options?: { autoConvertVideo?: boolean }) => {
    const location: UploadLocation = 'lesson'
    const nameWithSuffix = addLocationSuffix(file.name, location)
    const finalName = nameWithSuffix

    try {
      const res = await storageService.upload(
        file,
        `lessons/${currentCourseId || 'temp'}/${currentLessonId || 'temp'}`,
        { autoConvertVideo: !!options?.autoConvertVideo }
      )
      const fileUrl = typeof res === 'object' && res.url ? res.url : (res as any)
      console.log('课时文件上传成功:', fileUrl)
      const urlExt = (fileUrl || '').split('?')[0].toLowerCase().split('.').pop() || ''
      let detectedType = getFileType(file.name)
      if (urlExt === 'pdf') detectedType = 'pdf'
      const fileMetadata = {
        id: (Date.now() + Math.random()).toString(),
        name: finalName,
        type: detectedType,
        url: fileUrl,
        size: (typeof res === 'object' && res.size != null) ? res.size : file.size,
        createdAt: new Date(),
        ...(typeof res === 'object' && res.previewPath && { previewPath: res.previewPath }),
        ...(typeof res === 'object' && (res as any).ossObjectKey && { ossObjectKey: (res as any).ossObjectKey }),
        ...(typeof res === 'object' && (res as any).ossBucketName && { ossBucketName: (res as any).ossBucketName }),
        ...(typeof res === 'object' && (res as any).ossRegion && { ossRegion: (res as any).ossRegion }),
        ...(typeof res === 'object' && (res as any).localCachePath && { localCachePath: (res as any).localCachePath }),
        autoConvertVideo: !!options?.autoConvertVideo,
      }
      setNewLesson(prev => ({ ...prev, files: [...prev.files, fileMetadata] }))

      // 编辑已有 DB 课时：上传后立即写入数据库，避免只上传未点「保存修改」导致学习页 /preview 404
      if (
        dataService.isDbId(currentCourseId ?? undefined) &&
        editingLessonId &&
        dataService.isDbId(editingLessonId)
      ) {
        const mergedFiles = [...editingLessonFiles, ...newLesson.files, fileMetadata]
        try {
          const currentCourse = courses.find(c => String(c.id) === String(currentCourseId))
          const currentLesson = currentCourse?.lessons?.find((l: any) => String(l.id) === String(editingLessonId))
          await updateLessonApi(Number(editingLessonId), {
            title: newLesson.title,
            content: newLesson.description,
            duration: newLesson.duration,
            files: mergedFiles,
            expectedUpdatedAt: (currentLesson as any)?.updatedAt ?? null,
          })
          await loadCourses()
          setEditingLessonFiles(mergedFiles)
          setNewLesson(prev => ({ ...prev, files: [] }))
        } catch (syncErr: any) {
          console.error('课时文件已上传但自动保存失败:', syncErr)
          alert(
            `文件已上传到服务器，但写入课时失败：${syncErr?.message || '未知错误'}。请点击「保存修改」重试。`,
          )
        }
      }

      if (syncLessonToKnowledge) {
        try {
          await createKnowledgeAssetApi({
            name: finalName,
            type: (file.type || 'application/octet-stream').slice(0, 64),
            size: Number(fileMetadata.size || 0),
            url: fileMetadata.url,
            ossObjectKey: (fileMetadata as any).ossObjectKey || null,
            ossBucketName: (fileMetadata as any).ossBucketName || null,
            ossRegion: (fileMetadata as any).ossRegion || null,
            previewPath: (fileMetadata as any).previewPath || null,
            localCachePath: (typeof res === 'object' && (res as any).localCachePath) ? (res as any).localCachePath : null,
            folderId: syncLessonKnowledgeFolderId !== 'none' ? syncLessonKnowledgeFolderId : null,
          })
          await loadKnowledge()
        } catch (syncErr: any) {
          console.error('同步到知识库失败:', syncErr)
          alert(`文件已加入课时，但同步到知识库失败：${syncErr?.message || '请稍后重试'}`)
        }
      }
    } catch (error) {
      console.error('课时文件上传失败:', error)
      alert('文件上传失败，请重试')
    }
  }

  const handleLessonFileDelete = (fileIndex: number) => {
    setNewLesson(prev => ({
      ...prev,
      files: prev.files.filter((_, index) => index !== fileIndex)
    }))
  }

  const [newExam, setNewExam] = useState({
    title: '',
    description: '',
    duration: '60',
    difficulty: 'medium',
    customInstructions: '',
    questionTypes: {
      single: '5',
      multiple: '3',
      trueFalse: '2'
    },
    scoresPerType: {
      single: '10',
      multiple: '10',
      trueFalse: '10'
    },
    passScore: '60',
    questions: [] as any[],
    uploadMethod: 'ai' as 'ai' | 'template' | 'manual',
    tabSwitchCheckEnabled: true,
    tabSwitchLimit: 3,
    maxRetakes: '' as string
  })

  const [publishData, setPublishData] = useState({
    selectedEmployees: [] as string[],
    publishMessage: '',
    scheduledPublishAt: '',
  })
  const [publishInProgress, setPublishInProgress] = useState(false)
  const [showManageEmployeesModal, setShowManageEmployeesModal] = useState(false)
  const [manageEmployeesCourseId, setManageEmployeesCourseId] = useState<string | null>(null)
  const [manageEmployeesSelection, setManageEmployeesSelection] = useState<string[]>([])
  const [manageEmployeesSaving, setManageEmployeesSaving] = useState(false)

  const [activeTab, setActiveTab] = useState<'ai' | 'template' | 'manual' | 'bank_extract'>('ai')
  const [isGeneratingQuestions, setIsGeneratingQuestions] = useState(false)
  const [aiGeneratedCount, setAiGeneratedCount] = useState(0)
  const [aiTargetCount, setAiTargetCount] = useState(0)
  const [questionTypeTab, setQuestionTypeTab] = useState<'all' | 'single' | 'multiple' | 'true_false'>('all')
  const [knowledgeFolders, setKnowledgeFolders] = useState<any[]>([])
  const [knowledgeAssets, setKnowledgeAssets] = useState<any[]>([])
  const [lessonUploadSource, setLessonUploadSource] = useState<'local' | 'knowledge'>('local')
  const [syncLessonToKnowledge, setSyncLessonToKnowledge] = useState(false)
  const [syncLessonKnowledgeFolderId, setSyncLessonKnowledgeFolderId] = useState<string>('none')
  const [syncLessonFolderSelectOpen, setSyncLessonFolderSelectOpen] = useState(false)
  const [expandedSyncLessonFolderIds, setExpandedSyncLessonFolderIds] = useState<Set<string>>(new Set())
  const [showLessonKnowledgePicker, setShowLessonKnowledgePicker] = useState(false)
  const [showExamKnowledgePicker, setShowExamKnowledgePicker] = useState(false)
  const [selectedExamKnowledgeAssetIds, setSelectedExamKnowledgeAssetIds] = useState<Set<string>>(new Set())
  /** 课时设置考试：出题参考文件列表（默认课时非视频文件，可删可增；与考试管理一致） */
  type LessonExamFileItem =
    | {
        type: 'lesson'
        name: string
        url: string
        previewPath?: string
        localPathOriginal?: string
      }
    | { type: 'local'; file: File }
    | { type: 'knowledge'; asset: { id: string; name: string; url: string; [k: string]: any } }
  const [lessonExamFileList, setLessonExamFileList] = useState<LessonExamFileItem[]>([])
  /** 合格分：未编辑过时随总分按约 60% 自动刷新 */
  const passScoreUserTouchedRef = useRef(false)
  const [examLessonSyncToBank, setExamLessonSyncToBank] = useState(false)
  const [examLessonSyncFolderId, setExamLessonSyncFolderId] = useState('')
  const [examLessonSyncBankId, setExamLessonSyncBankId] = useState('')
  const [examLessonSyncNewTitle, setExamLessonSyncNewTitle] = useState('')
  const [qbFoldersForExam, setQbFoldersForExam] = useState<any[]>([])
  const [qbBanksForExam, setQbBanksForExam] = useState<any[]>([])
  const [extractBankFolderId, setExtractBankFolderId] = useState<string>('') // ''=全部
  const [extractBankId, setExtractBankId] = useState<string>('')
  const [extractQbFolderSelectOpen, setExtractQbFolderSelectOpen] = useState(false)
  const [expandedExtractQbFolderIds, setExpandedExtractQbFolderIds] = useState<Set<string>>(new Set())

  const extractQbFolderLabelMap = useMemo(() => {
    const m = new Map<string, string>()
    for (const f of qbFoldersForExam || []) m.set(String((f as any).id), String((f as any).name || ''))
    return m
  }, [qbFoldersForExam])

  const selectedExtractQbFolderLabel =
    !extractBankFolderId ? '全部目录' : (extractQbFolderLabelMap.get(String(extractBankFolderId)) || '选择目录')

  const [extractMatrix, setExtractMatrix] = useState<Record<string, number>>({
    single_easy: 0, single_medium: 0, single_hard: 0,
    multiple_easy: 0, multiple_medium: 0, multiple_hard: 0,
    true_false_easy: 0, true_false_medium: 0, true_false_hard: 0,
  })
  const [extractScoresPerType, setExtractScoresPerType] = useState<{ single: number; multiple: number; trueFalse: number }>({
    single: 10,
    multiple: 10,
    trueFalse: 10,
  })

  const totalExtractCountsByTypeForLesson = {
    single: (extractMatrix.single_easy || 0) + (extractMatrix.single_medium || 0) + (extractMatrix.single_hard || 0),
    multiple: (extractMatrix.multiple_easy || 0) + (extractMatrix.multiple_medium || 0) + (extractMatrix.multiple_hard || 0),
    trueFalse: (extractMatrix.true_false_easy || 0) + (extractMatrix.true_false_medium || 0) + (extractMatrix.true_false_hard || 0),
  }
  const totalExtractPointsForLesson =
    totalExtractCountsByTypeForLesson.single * (extractScoresPerType.single || 0) +
    totalExtractCountsByTypeForLesson.multiple * (extractScoresPerType.multiple || 0) +
    totalExtractCountsByTypeForLesson.trueFalse * (extractScoresPerType.trueFalse || 0)
  const [showCourseStatsModal, setShowCourseStatsModal] = useState(false)
  const [statsCourseId, setStatsCourseId] = useState<string | null>(null)
  const [showCommentsModal, setShowCommentsModal] = useState(false)
  const [commentsCourseId, setCommentsCourseId] = useState<string | null>(null)
  const [commentsList, setCommentsList] = useState<any[]>([])
  const [commentsLoading, setCommentsLoading] = useState(false)
  const [lessonReactionsList, setLessonReactionsList] = useState<any[]>([])
  const [lessonReactionsLoading, setLessonReactionsLoading] = useState(false)
  const [courseStatsExportOpen, setCourseStatsExportOpen] = useState(false)
  const [statsCourseExams, setStatsCourseExams] = useState<any[] | null>(null)
  const [statsCourseExamsLoading, setStatsCourseExamsLoading] = useState(false)
  const [statsCourseLearningProgressByUser, setStatsCourseLearningProgressByUser] = useState<Record<string, Set<string>>>({})
  const [statsCourseLatestResultByExamUser, setStatsCourseLatestResultByExamUser] = useState<Record<string, any>>({})

  const operableKnowledgeFolders = useMemo(() => {
    const isAdmin = user?.role === 'admin'
    const owned = (f: any) => isAdmin || String(f?.ownerId || '') === String(user?.id || '')
    return (knowledgeFolders || []).filter(owned)
  }, [knowledgeFolders, user?.id, user?.role])

  const syncLessonFolderTree = useMemo(() => {
    const byParent = new Map<string | null, any[]>()
    for (const f of operableKnowledgeFolders) {
      const pid = f?.parentId ? String(f.parentId) : null
      const arr = byParent.get(pid) || []
      arr.push(f)
      byParent.set(pid, arr)
    }
    for (const [, arr] of byParent) arr.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
    const rows: Array<{ id: string; name: string; depth: number; hasChildren: boolean }> = []
    const walk = (pid: string | null, depth: number) => {
      for (const node of (byParent.get(pid) || [])) {
        const id = String(node.id)
        const hasChildren = (byParent.get(id) || []).length > 0
        rows.push({ id, name: String(node.name || '未命名'), depth, hasChildren })
        if (hasChildren && expandedSyncLessonFolderIds.has(id)) walk(id, depth + 1)
      }
    }
    walk(null, 0)
    return rows
  }, [operableKnowledgeFolders, expandedSyncLessonFolderIds])

  const syncLessonFolderLabelMap = useMemo(() => {
    const byParent = new Map<string | null, any[]>()
    for (const f of operableKnowledgeFolders) {
      const pid = f?.parentId ? String(f.parentId) : null
      const arr = byParent.get(pid) || []
      arr.push(f)
      byParent.set(pid, arr)
    }
    for (const [, arr] of byParent) arr.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
    const map = new Map<string, string>()
    const walk = (pid: string | null, prefix: string) => {
      for (const node of (byParent.get(pid) || [])) {
        const id = String(node.id)
        const name = String(node.name || '未命名')
        const label = prefix ? `${prefix} / ${name}` : name
        map.set(id, label)
        walk(id, label)
      }
    }
    walk(null, '')
    return map
  }, [operableKnowledgeFolders])

  const selectedSyncLessonFolderLabel = syncLessonKnowledgeFolderId === 'none'
    ? '根目录'
    : (syncLessonFolderLabelMap.get(syncLessonKnowledgeFolderId) || '选择同步目录（可为空）')

  const loadKnowledge = async () => {
    try {
      const [folders, assets] = await Promise.all([getKnowledgeFoldersApi(), getKnowledgeAssetsApi()])
      setKnowledgeFolders(Array.isArray(folders) ? folders : [])
      setKnowledgeAssets(Array.isArray(assets) ? assets : [])
    } catch {
      setKnowledgeFolders([])
      setKnowledgeAssets([])
    }
  }

  useEffect(() => {
    if (!showCourseStatsModal || !statsCourseId) {
      setStatsCourseExams(null)
      setStatsCourseExamsLoading(false)
      setStatsCourseLearningProgressByUser({})
      setStatsCourseLatestResultByExamUser({})
      return
    }
    setStatsCourseExamsLoading(true)
    const cid = String(statsCourseId)
    const load = async () => {
      const [list, progRows] = await Promise.all([
        dataService.getExamsAsync(cid, 'lesson'),
        listCourseLearningProgressApi(Number(cid)).catch(() => [] as any[]),
      ])
      setStatsCourseExams(list)
      const byUser: Record<string, Set<string>> = {}
      ;(progRows || []).forEach((r: any) => {
        byUser[String(r.userId)] = new Set<string>((r.completedLessons || []).map((x: any) => String(x)))
      })
      const latestByExamUser: Record<string, any> = {}
      await Promise.all(
        (list || []).map(async (e: any) => {
          try {
            const rows = await getExamResultsByExamApi(Number(e.id))
            const byUserRows: Record<string, any[]> = {}
            ;(rows || []).forEach((r: any) => {
              const uid = String(r.userId)
              if (!byUserRows[uid]) byUserRows[uid] = []
              byUserRows[uid].push(r)
            })
            Object.entries(byUserRows).forEach(([uid, arr]) => {
              const latest = (arr as any[]).sort((a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime())[0]
              latestByExamUser[`${String(e.id)}_${uid}`] = latest
            })
          } catch {
            // ignore
          }
        })
      )
      setStatsCourseLearningProgressByUser(byUser)
      setStatsCourseLatestResultByExamUser(latestByExamUser)
      setStatsCourseExamsLoading(false)
    }
    load()
  }, [showCourseStatsModal, statsCourseId])

  useEffect(() => {
    if (!showCommentsModal || !commentsCourseId || !dataService.isDbId(commentsCourseId)) {
      setCommentsList([])
      setLessonReactionsList([])
      return
    }
    setCommentsLoading(true)
    setLessonReactionsLoading(true)
    getCourseCommentsApi(parseInt(commentsCourseId))
      .then(list => setCommentsList(Array.isArray(list) ? list : []))
      .catch(() => setCommentsList([]))
      .finally(() => setCommentsLoading(false))
    getCourseLessonReactionsApi(parseInt(commentsCourseId))
      .then(list => setLessonReactionsList(Array.isArray(list) ? list : []))
      .catch(() => setLessonReactionsList([]))
      .finally(() => setLessonReactionsLoading(false))
  }, [showCommentsModal, commentsCourseId])

  useEffect(() => {
    loadKnowledge()
  }, [])

  useEffect(() => {
    // 保证以下场景目录下拉可用：
    // 1) 课时本地上传勾选“同步到知识库”
    // 2) 切到知识库选择模式
    // 3) 打开知识库选择弹窗（课时/考试）
    if (syncLessonToKnowledge || lessonUploadSource === 'knowledge' || showLessonKnowledgePicker || showExamKnowledgePicker) {
      loadKnowledge()
    }
  }, [syncLessonToKnowledge, lessonUploadSource, showLessonKnowledgePicker, showExamKnowledgePicker])

  // 课时设置考试：切换课时时，默认出题参考文件为该课时的非视频文件
  useEffect(() => {
    if (!currentLessonId || !currentCourseId) {
      setLessonExamFileList([])
      return
    }
    const course = courses.find(c => c.id.toString() === currentCourseId)
    const lesson = course?.lessons?.find((l: any) => String(l.id) === String(currentLessonId))
    if (!lesson?.files?.length) {
      setLessonExamFileList([])
      return
    }
    const examEligible = lesson.files.filter((f: any) => isAutoCarryExamFile(f.name || ''))
    setLessonExamFileList(examEligible.map((f: any) => ({
      type: 'lesson' as const,
      name: f.name || '未命名',
      url: f.url || '',
      previewPath: f.previewPath || '',
      localPathOriginal: f.localPathOriginal || '',
    })))
  }, [currentLessonId, currentCourseId, courses])

  const formatDurationCourseExport = (seconds: number | undefined) => {
    if (seconds == null || seconds < 0) return '-'
    const m = Math.floor(seconds / 60)
    const s = seconds % 60
    return `${m}分${s}秒`
  }

  const handleCourseStatsExport = async (mode: 'all' | 'latest' | 'best') => {
    if (!statsCourseId) return
    const course = courses.find(c => c.id === statsCourseId)
    if (!course) return
    const employees = allUsers.filter(u => course.assignedEmployees.includes(u.id))
    if (employees.length === 0) return
    const courseIdStr = String(course.id)
    const exams = await dataService.getExamsAsync(courseIdStr, 'lesson')
    const examResultsByExam = new Map<string, any[]>()
    await Promise.all(
      exams.map(async (e: any) => {
        try {
          const rows = await getExamResultsByExamApi(Number(e.id))
          examResultsByExam.set(String(e.id), Array.isArray(rows) ? rows : [])
        } catch {
          examResultsByExam.set(String(e.id), [])
        }
      })
    )
    const progressRows = await listCourseLearningProgressApi(Number(course.id)).catch(() => [] as any[])
    const lessonProgressByUser: Record<string, Set<string>> = {}
    ;(progressRows || []).forEach((r: any) => {
      lessonProgressByUser[String(r.userId)] = new Set<string>((r.completedLessons || []).map((x: any) => String(x)))
    })

    type Row = { userName: string; userEmail: string; courseTitle: string; lessonTitle: string; lessonIndex: number; learned: string; examTitle: string; score: number; totalScore: number; passed: string; timeTaken: string; completedAt: string }
    const rows: Row[] = []
    const escape = (v: string | number) => {
      const s = String(v)
      return /[,"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    }

    employees.forEach(emp => {
      course.lessons.forEach((lesson, idx) => {
        const learned = (lessonProgressByUser[emp.id] || new Set()).has(lesson.id)
        const examForLesson = exams.find((e: any) => e.lessonId === lesson.id)
        if (!examForLesson) {
          rows.push({
            userName: emp.name,
            userEmail: emp.email || '',
            courseTitle: course.title,
            lessonTitle: lesson.title,
            lessonIndex: idx + 1,
            learned: learned ? '是' : '否',
            examTitle: '无考试',
            score: 0,
            totalScore: 0,
            passed: '-',
            timeTaken: '-',
            completedAt: '-'
          })
          return
        }
        const attempts = (examResultsByExam.get(String(examForLesson.id)) || [])
          .filter((r: any) => String(r.userId) === String(emp.id))
          .sort((a: any, b: any) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime())
        if (mode === 'all') {
          if (attempts.length === 0) {
            rows.push({
              userName: emp.name,
              userEmail: emp.email || '',
              courseTitle: course.title,
              lessonTitle: lesson.title,
              lessonIndex: idx + 1,
              learned: learned ? '是' : '否',
              examTitle: examForLesson.title,
              score: 0,
              totalScore: 0,
              passed: '未参加',
              timeTaken: '-',
              completedAt: '-'
            })
          } else {
            attempts.forEach((a: any) => {
              rows.push({
                userName: emp.name,
                userEmail: emp.email || '',
                courseTitle: course.title,
                lessonTitle: lesson.title,
                lessonIndex: idx + 1,
                learned: learned ? '是' : '否',
                examTitle: examForLesson.title,
                score: a.score,
                totalScore: a.totalScore,
                passed: a.passed ? '通过' : '未通过',
                timeTaken: formatDurationCourseExport(a.timeTakenSeconds),
                completedAt: new Date(a.completedAt).toLocaleString('zh-CN')
              })
            })
          }
        } else if (mode === 'latest') {
          const a = attempts[0]
          rows.push({
            userName: emp.name,
            userEmail: emp.email || '',
            courseTitle: course.title,
            lessonTitle: lesson.title,
            lessonIndex: idx + 1,
            learned: learned ? '是' : '否',
            examTitle: examForLesson.title,
            score: a ? a.score : 0,
            totalScore: a ? a.totalScore : 0,
            passed: a ? (a.passed ? '通过' : '未通过') : '未参加',
            timeTaken: a ? formatDurationCourseExport(a.timeTakenSeconds) : '-',
            completedAt: a ? new Date(a.completedAt).toLocaleString('zh-CN') : '-'
          })
        } else {
          const best = attempts.length ? attempts.reduce((prev: any, cur: any) => (cur.score > prev.score ? cur : prev)) : null
          rows.push({
            userName: emp.name,
            userEmail: emp.email || '',
            courseTitle: course.title,
            lessonTitle: lesson.title,
            lessonIndex: idx + 1,
            learned: learned ? '是' : '否',
            examTitle: examForLesson.title,
            score: best ? best.score : 0,
            totalScore: best ? best.totalScore : 0,
            passed: best ? (best.passed ? '通过' : '未通过') : '未参加',
            timeTaken: best ? formatDurationCourseExport(best.timeTakenSeconds) : '-',
            completedAt: best ? new Date(best.completedAt).toLocaleString('zh-CN') : '-'
          })
        }
      })
    })

    const header = ['员工姓名', '员工邮箱', '课程', '课时序号', '课时名称', '学习完成', '考试名称', '得分', '总分', '是否通过', '用时', '完成时间']
    const csvRows = [header.map(escape).join(',')]
    rows.forEach(r => {
      csvRows.push([
        escape(r.userName),
        escape(r.userEmail),
        escape(r.courseTitle),
        r.lessonIndex,
        escape(r.lessonTitle),
        escape(r.learned),
        escape(r.examTitle),
        r.score,
        r.totalScore,
        escape(r.passed),
        escape(r.timeTaken),
        escape(r.completedAt)
      ].map(escape).join(','))
    })
    const name = `课程完成情况_${course.title}_${mode === 'all' ? '全部历史' : mode === 'latest' ? '最近一次' : '最高分'}_${new Date().toISOString().slice(0, 10)}.csv`
    downloadCsvGbk(name, csvRows.join('\n'))
  }

  const computeTotalScore = () => {
    if (activeTab === 'bank_extract') {
      return totalExtractPointsForLesson
    }
    const fb = {
      single: parseNum(newExam.scoresPerType.single, 10),
      multiple: parseNum(newExam.scoresPerType.multiple, 10),
      trueFalse: parseNum(newExam.scoresPerType.trueFalse, 10),
    }
    if (newExam.questions && newExam.questions.length > 0) {
      return deriveExamMetricsFromQuestions(newExam.questions as any, fb).totalPoints
    }
    return (
      parseNum(newExam.questionTypes.single, 0) * parseNum(newExam.scoresPerType.single, 10) +
      parseNum(newExam.questionTypes.multiple, 0) * parseNum(newExam.scoresPerType.multiple, 10) +
      parseNum(newExam.questionTypes.trueFalse, 0) * parseNum(newExam.scoresPerType.trueFalse, 10)
    )
  }

  /** 合格分数：有输入时须在 [0, 当前试卷总分]；空则走默认不标红 */
  const lessonExamPassScoreInvalid =
    showExamModal &&
    (() => {
      const cap = computeTotalScore()
      const raw = String(newExam.passScore ?? '').trim()
      if (raw === '') return false
      const n = Number(raw)
      return !Number.isFinite(n) || n < 0 || n > cap
    })()

  // 与考试管理保持一致：默认合格分=总分的 60%，并限制在 [1, total]
  const getDefaultPassScore = getDefaultPassScoreFromTotal

  // 未手动改过合格分时，随试卷总分（含题库抽取）按约 60% 自动刷新
  useEffect(() => {
    if (!showExamModal) return
    if (passScoreUserTouchedRef.current) return
    const totalScore = computeTotalScore()
    if (totalScore <= 0) return
    const defaultPass = getDefaultPassScore(totalScore)
    setNewExam(prev => ({
      ...prev,
      passScore: String(defaultPass)
    }))
  }, [showExamModal, activeTab, newExam.questionTypes, newExam.scoresPerType, newExam.questions, extractMatrix, extractScoresPerType])

  const handleCreateCourse = () => {
    if (selectedFolderId === null) {
      alert('只有在子目录中可以新建课程')
      return
    }
    const folderName = courseFolders.find(f => String(f.id) === String(selectedFolderId))?.name || ''
    setEditingCourseId(null)
    setNewCourse({ title: '', description: '', category: folderName, files: [], expiresAt: '', allowResumeExit: false })
    setShowCreateModal(true)
  }

  const handleSaveCourse = async () => {
    const title = newCourse.title.trim()
    if (!title) return

    const folder = courseFolders.find(f => String(f.id) === String(selectedFolderId))
    const categoryName = folder?.name || ''
    try {
      await createCourseApi({
        title,
        description: newCourse.description || '',
        // 分类来自 API 时为小整数 id，传入选中的 folderId 课程即归入该分类
        folderId: selectedFolderId ?? null,
        published: false,
        allowResumeExit: !!newCourse.allowResumeExit,
        assignedEmployees: [],
        category: categoryName,
      })
      loadCourses()
      setShowCreateModal(false)
      setNewCourse({ title: '', description: '', category: '', files: [], expiresAt: '', allowResumeExit: false })
    } catch (e: any) {
      console.error(e)
      alert(e?.message || '创建课程失败')
    }
  }

  const handleEditCourse = (courseId: string) => {
    setEditingCourseId(courseId)
    const course = courses.find(c => c.id === courseId)
    if (course) {
      const c = course as any
      setNewCourse({
        title: course.title,
        description: course.description || '',
        category: course.category || '',
        files: [],
        expiresAt: c.expiresAt ? String(c.expiresAt).slice(0, 10) : '',
        allowResumeExit: !!c.allowResumeExit,
      })
    }
  }

  const handleViewCourseStats = (courseId: string) => {
    setStatsCourseId(courseId)
    setShowCourseStatsModal(true)
  }

  const handleSaveCourseEdit = async (courseId: string) => {
    const course = courses.find(c => c.id === courseId)
    if (!course) return

    try {
      await updateCourseApi(Number(courseId), {
        title: newCourse.title,
        description: newCourse.description,
        allowResumeExit: !!newCourse.allowResumeExit,
        expectedUpdatedAt: (course as any)?.updatedAt || null,
      })
      loadCourses()
      setEditingCourseId(null)
      setNewCourse({ title: '', description: '', category: '', files: [], expiresAt: '', allowResumeExit: false })
    } catch (e: any) {
      alert(e?.message || '更新课程失败')
    }
  }

  const handleCancelCourseEdit = () => {
    setEditingCourseId(null)
    setNewCourse({ title: '', description: '', category: '', files: [], expiresAt: '', allowResumeExit: false })
  }

  const handleManageLessons = (courseId: number) => {
    setCurrentCourseId(courseId.toString())
    setShowLessonModal(true)
  }

  const loadLessonExamMeta = async (courseIdStr: string) => {
    try {
      const exams = await dataService.getExamsAsync(courseIdStr, 'lesson')
      const meta: Record<string, { examId: string; hasQuestions: boolean }> = {}
      ;(exams || []).forEach((exam: any) => {
        const lessonId = String(exam.lessonId || '')
        if (!lessonId) return
        const qt = exam.questionTypes || {}
        const hasQuestions = Number(qt.single || 0) + Number(qt.multiple || 0) + Number(qt.trueFalse || 0) > 0
        meta[lessonId] = { examId: String(exam.id), hasQuestions }
      })
      setLessonExamMetaByLessonId(meta)
    } catch {
      setLessonExamMetaByLessonId({})
    }
  }

  const handleModifyLessonExamQuestions = async (courseId: number, lessonId: string) => {
    const courseIdStr = String(courseId)
    const lessonIdStr = String(lessonId)
    const cached = lessonExamMetaByLessonId[lessonIdStr]
    if (cached?.examId) {
      setEditExamContext({ examId: cached.examId, courseId: courseIdStr, readOnly: false })
      return
    }
    try {
      const exams = await dataService.getExamsAsync(courseIdStr, 'lesson')
      const exam = (exams || []).find((e: any) => String(e.lessonId || '') === lessonIdStr)
      if (!exam) {
        alert('该课时还没有考试，请先点击“设置考试”。')
        return
      }
      setEditExamContext({ examId: String(exam.id), courseId: courseIdStr, readOnly: false })
    } catch {
      alert('加载考试失败，请稍后重试')
    }
  }

  const handleViewLessonExamQuestions = async (courseId: number, lessonId: string) => {
    const courseIdStr = String(courseId)
    const lessonIdStr = String(lessonId)
    const cached = lessonExamMetaByLessonId[lessonIdStr]
    if (cached?.examId) {
      setEditExamContext({ examId: cached.examId, courseId: courseIdStr, readOnly: true })
      return
    }
    try {
      const exams = await dataService.getExamsAsync(courseIdStr, 'lesson')
      const exam = (exams || []).find((e: any) => String(e.lessonId || '') === lessonIdStr)
      if (!exam) {
        alert('该课时还没有考试，请先点击“设置考试”。')
        return
      }
      setEditExamContext({ examId: String(exam.id), courseId: courseIdStr, readOnly: true })
    } catch {
      alert('加载考试失败，请稍后重试')
    }
  }

  const handleSetExam = async (courseId: number, lessonId?: number, resetFromScratch = false) => {
    setLessonExamFileList([])
    setExamLessonSyncToBank(false)
    setExamLessonSyncFolderId('')
    setExamLessonSyncBankId('')
    setExamLessonSyncNewTitle('')
    const courseIdStr = courseId.toString()
    const lessonIdStr = lessonId ? lessonId.toString() : null

    setCurrentCourseId(courseIdStr)
    setCurrentLessonId(lessonIdStr)

    const exams = await dataService.getExamsAsync(courseIdStr, 'lesson')
    const existingExam = lessonIdStr
      ? exams.find(exam => exam.lessonId === lessonIdStr)
      : undefined

    if (resetFromScratch) {
      // 重设考试：界面与首次设置一致，不回写旧题到编辑区
      passScoreUserTouchedRef.current = false
      setCurrentExamId(existingExam?.id || null) // 保存时仍覆盖原课时考试
      setActiveTab('ai')
      setNewExam({
        title: '',
        description: '',
        duration: '60',
        difficulty: 'medium',
        customInstructions: '',
        questionTypes: { single: '5', multiple: '3', trueFalse: '2' },
        scoresPerType: { single: '10', multiple: '10', trueFalse: '10' },
        passScore: '60',
        questions: [],
        uploadMethod: 'ai',
        tabSwitchCheckEnabled: true,
        tabSwitchLimit: 3,
        maxRetakes: ''
      })
      setShowExamModal(true)
      return
    }

    if (existingExam && !resetFromScratch) {
      passScoreUserTouchedRef.current = true
      setCurrentExamId(existingExam.id)
      // 编辑已有考试时，默认进入“人工在线编辑”更符合题目管理的修改方式
      setActiveTab('manual')
      const rawQuestions = await dataService.getQuestionsAsync(existingExam.id)
      const questions = (rawQuestions || []).map((q: any) => normalizeQuestionFromApi(q))

      const qt = existingExam.questionTypes
      const st = existingExam.scoresPerType || { single: 10, multiple: 10, trueFalse: 10 }
      setNewExam({
        title: existingExam.title,
        description: existingExam.description,
        duration: String((existingExam as any).duration ?? 60),
        difficulty: existingExam.difficulty,
        customInstructions: '',
        questionTypes: {
          single: String(qt?.single ?? 5),
          multiple: String(qt?.multiple ?? 3),
          trueFalse: String(qt?.trueFalse ?? 2)
        },
        scoresPerType: {
          single: String(st.single ?? 10),
          multiple: String(st.multiple ?? 10),
          trueFalse: String(st.trueFalse ?? 10)
        },
        passScore: String(existingExam.passScore ?? 60),
        questions,
        uploadMethod: 'ai',
        tabSwitchCheckEnabled: existingExam.tabSwitchCheckEnabled !== false,
        tabSwitchLimit: typeof existingExam.tabSwitchLimit === 'number' ? existingExam.tabSwitchLimit : 3,
        maxRetakes: (existingExam as any).maxRetakes != null && (existingExam as any).maxRetakes > 0 ? String((existingExam as any).maxRetakes) : ''
      })
    } else {
      passScoreUserTouchedRef.current = false
      setCurrentExamId(existingExam?.id || null)
      setActiveTab('ai')
      setNewExam({
        title: '',
        description: '',
        duration: '60',
        difficulty: 'medium',
        customInstructions: '',
        questionTypes: { single: '5', multiple: '3', trueFalse: '2' },
        scoresPerType: { single: '10', multiple: '10', trueFalse: '10' },
        passScore: '60',
        questions: [],
        uploadMethod: 'ai',
        tabSwitchCheckEnabled: true,
        tabSwitchLimit: 3,
        maxRetakes: ''
      })
    }

    setShowExamModal(true)
  }

  const handleViewLessonCourse = (lesson: any) => {
    const files = Array.isArray(lesson?.files) ? lesson.files : []
    if (files.length === 0) {
      alert('该课时暂无文件')
      return
    }
    const mapped = files.map((f: any, idx: number) => {
      // 管理端“查看课程”与员工学习页统一走课时文件预览接口，
      // 由后端决定是否返回转换后的 PDF、以及视频 AAC 兼容文件。
      const previewUrl = getLessonFilePreviewUrl(String(lesson.id), idx)
      return {
        name: String(f?.name || `文件${idx + 1}`),
        type: String(f?.type || ''),
        size: Number(f?.size || 0),
        previewUrl,
        downloadUrl: getLessonFileDownloadUrl(String(lesson.id), idx),
      }
    })
    setLessonContentTitle(String(lesson?.title || '课时文件'))
    setLessonContentMeta({
      title: String(lesson?.title || ''),
      description: String(lesson?.content || ''),
      duration: Number(lesson?.duration || 0),
      tabSwitchCheckEnabled: (lesson?.tabSwitchCheckEnabled !== false) && Number(lesson?.tabSwitchLimit ?? 3) > 0,
      tabSwitchLimit: typeof lesson?.tabSwitchLimit === 'number' ? lesson.tabSwitchLimit : 3,
    })
    setLessonContentFiles(mapped)
    setLessonContentIndex(0)
    setShowLessonContentModal(true)
  }

  useEffect(() => {
    if (!showExamModal) return
    Promise.all([getQuestionBankFolders(), listQuestionBanks()])
      .then(([folders, banks]) => {
        const list = Array.isArray(folders) ? folders : []
        const all = list.map((f: any) => ({
          id: String(f.id),
          name: String(f.name || ''),
          parentId: f.parentId != null ? String(f.parentId) : null,
          ownerId: f.ownerId != null ? String(f.ownerId) : null,
          sharedWithIds: Array.isArray(f.sharedWithIds) ? f.sharedWithIds.map((x: any) => String(x)) : [],
        }))
        const roots = all.filter((f: any) => !f.parentId)
        const childrenOf = (pid: string) => all.filter((f: any) => String(f.parentId) === String(pid))
        const out: any[] = []
        const walk = (arr: any[], depth: number) => {
          for (const f of arr) {
            out.push({ ...f, _indent: '— '.repeat(depth) })
            walk(childrenOf(f.id), depth + 1)
          }
        }
        walk(roots, 0)
        setQbFoldersForExam(out)
        setQbBanksForExam(Array.isArray(banks) ? banks : [])
      })
      .catch(() => {
        setQbFoldersForExam([])
        setQbBanksForExam([])
      })
  }, [showExamModal])

  useEffect(() => {
    if (!showLessonModal || !currentCourseId) return
    loadLessonExamMeta(currentCourseId)
  }, [showLessonModal, currentCourseId])

  const handleDeleteLesson = async (_courseId: string, lessonId: string) => {
    void _courseId
    if (!confirm('确定要删除这个课时吗？')) return
    try {
      await deleteLessonApi(Number(lessonId))
      loadCourses()
    } catch (e: any) {
      alert(e?.message || '删除课时失败')
    }
  }

  const handleDeleteCourse = async (courseId: number) => {
    if (!confirm('确定要删除这个课程吗？')) return
    try {
      await deleteCourseApi(Number(courseId))
      loadCourses()
    } catch (e: any) {
      alert(e?.message || '删除课程失败')
    }
  }

  const handleUnpublishCourse = async (courseId: number) => {
    if (!confirm('确定要取消发布这个课程吗？')) return
    const cidStr = String(courseId)
    try {
      const c = courses.find((co) => String(co.id) === cidStr)
      await updateCourseApi(Number(courseId), {
        published: false,
        scheduledPublishAt: null,
        publishedAt: null,
        assignedEmployees: [],
        expectedUpdatedAt: (c as any)?.updatedAt ?? null,
      })
      await loadCourses()
      alert('课程已取消发布')
    } catch (e: any) {
      alert(e?.message || '取消发布失败')
    }
  }

  const handlePublishCourse = (courseId: number) => {
    setCurrentCourseId(courseId.toString())
    setPublishInProgress(false)
    setShowPublishModal(true)
    setPublishData({
      selectedEmployees: [],
      publishMessage: '',
      scheduledPublishAt: '',
    })
  }

  const handleConfirmPublish = async () => {
    if (publishData.selectedEmployees.length === 0) {
      alert('请选择要发布的员工')
      return
    }

    // 优先走后端发布：后端会先批量将 PPT/Word 转为 PDF 并写入数据库，再设为已发布；员工学习时直接加载 PDF
    const cid = Number(currentCourseId)
    setPublishInProgress(true)
    try {
      const currentCourse = courses.find(c => String(c.id) === String(currentCourseId))
      await publishCourseApi(cid, {
        assignedEmployees: publishData.selectedEmployees,
        expectedUpdatedAt: (currentCourse as any)?.updatedAt || null,
        scheduledPublishAt: publishData.scheduledPublishAt ? new Date(publishData.scheduledPublishAt).toISOString() : null,
      })
      loadCourses()
      setShowPublishModal(false)
      setPublishData({ selectedEmployees: [], publishMessage: '', scheduledPublishAt: '' })
    } catch (e: any) {
      console.error(e)
      alert(e?.message || '发布失败，请重试')
    } finally {
      setPublishInProgress(false)
    }
  }

  const handleCancelPublish = () => {
    setShowPublishModal(false)
    setPublishData({
      selectedEmployees: [],
      publishMessage: '',
      scheduledPublishAt: '',
    })
  }

  const handleManageEmployees = (courseId: string) => {
    const course = courses.find(c => String(c.id) === String(courseId))
    if (!course) return
    setManageEmployeesCourseId(courseId)
    setManageEmployeesSelection([...(course.assignedEmployees || [])])
    setShowManageEmployeesModal(true)
  }

  const handleSaveManageEmployees = async () => {
    if (!manageEmployeesCourseId) return
    setManageEmployeesSaving(true)
    try {
      const cid = Number(manageEmployeesCourseId)
      const currentCourse = courses.find(c => String(c.id) === String(manageEmployeesCourseId))
      await updateCourseApi(cid, {
        assignedEmployees: manageEmployeesSelection,
        expectedUpdatedAt: (currentCourse as any)?.updatedAt || null,
      })
      await loadCourses()
      setShowManageEmployeesModal(false)
      alert('参加人员已更新')
    } catch (e: any) {
      alert(e?.message || '保存失败')
    } finally {
      setManageEmployeesSaving(false)
    }
  }

  const handleAddLesson = async () => {
    if (!newLesson.title.trim()) {
      alert('请输入课时标题')
      return
    }
    if (!currentCourseId) return

    try {
      await createLessonApi(Number(currentCourseId), {
        title: newLesson.title,
        content: newLesson.description,
        duration: newLesson.duration,
        tabSwitchCheckEnabled: newLesson.tabSwitchCheckEnabled && Number(newLesson.tabSwitchLimit) > 0,
        tabSwitchLimit: Math.max(0, Number(newLesson.tabSwitchLimit) || 0),
        files: newLesson.files || [],
      })
      loadCourses()
      setNewLesson({ title: '', description: '', duration: 30, files: [], tabSwitchCheckEnabled: true, tabSwitchLimit: 3 })
    } catch (e: any) {
      alert(e?.message || '添加课时失败')
    }
  }

  const handleEditLesson = (courseId: string, lessonId: string) => {
    const course = courses.find(c => c.id.toString() === courseId)
    if (!course) return
    
    const lesson = course.lessons.find(l => l.id === lessonId)
    if (!lesson) return
    
    // 设置编辑状态，保留原有文件
    setEditingLessonId(lessonId)
    setEditingLessonFiles(lesson.files)
    setNewLesson({
      title: lesson.title,
      description: lesson.content,
      duration: lesson.duration,
      files: [],
      tabSwitchCheckEnabled: ((lesson as any).tabSwitchCheckEnabled !== false) && Number((lesson as any).tabSwitchLimit ?? 3) > 0,
      tabSwitchLimit: typeof (lesson as any).tabSwitchLimit === 'number' ? (lesson as any).tabSwitchLimit : 3
    })
  }

  const handleUpdateLesson = async () => {
    if (!newLesson.title.trim()) {
      alert('请输入课时标题')
      return
    }
    if (!editingLessonId || !currentCourseId) return

    const files = [...editingLessonFiles, ...(newLesson.files || [])]
    try {
      const currentCourse = courses.find(c => String(c.id) === String(currentCourseId))
      const currentLesson = currentCourse?.lessons?.find((l: any) => String(l.id) === String(editingLessonId))
      await updateLessonApi(Number(editingLessonId), {
        title: newLesson.title,
        content: newLesson.description,
        duration: newLesson.duration,
        tabSwitchCheckEnabled: newLesson.tabSwitchCheckEnabled && Number(newLesson.tabSwitchLimit) > 0,
        tabSwitchLimit: Math.max(0, Number(newLesson.tabSwitchLimit) || 0),
        files,
        expectedUpdatedAt: (currentLesson as any)?.updatedAt || null,
      })
      loadCourses()
      setEditingLessonId(null)
      setEditingLessonFiles([])
      setNewLesson({ title: '', description: '', duration: 30, files: [], tabSwitchCheckEnabled: true, tabSwitchLimit: 3 })
    } catch (e: any) {
      alert(e?.message || '更新课时失败')
    }
  }

  const handleSaveExam = async () => {
    if (!newExam.title.trim()) {
      alert('请输入考试标题')
      return
    }

    if (!currentCourseId) {
      alert('未找到关联课程，无法保存考试')
      return
    }

    const keyOfExtract = (type: 'single' | 'multiple' | 'true_false', d: 'easy' | 'medium' | 'hard') => `${type}_${d}`
    void keyOfExtract

    const fbFallback = {
      single: parseNum(newExam.scoresPerType.single, 10),
      multiple: parseNum(newExam.scoresPerType.multiple, 10),
      trueFalse: parseNum(newExam.scoresPerType.trueFalse, 10),
    }

    const extractTotalPoints =
      ((extractMatrix.single_easy || 0) + (extractMatrix.single_medium || 0) + (extractMatrix.single_hard || 0)) * (extractScoresPerType.single || 0) +
      ((extractMatrix.multiple_easy || 0) + (extractMatrix.multiple_medium || 0) + (extractMatrix.multiple_hard || 0)) * (extractScoresPerType.multiple || 0) +
      ((extractMatrix.true_false_easy || 0) + (extractMatrix.true_false_medium || 0) + (extractMatrix.true_false_hard || 0)) * (extractScoresPerType.trueFalse || 0)

    try {
      // 题库抽取：生成题目并写入 questionsForSave（同时校验库存不足）
      let questionsForSave = [...newExam.questions]
      if (activeTab === 'bank_extract') {
        if (!extractBankId) {
          alert('请选择题库')
          return
        }
        const source = await getQuestionBankQuestions(extractBankId)
        const grouped: Record<string, any[]> = {
          single_easy: [], single_medium: [], single_hard: [],
          multiple_easy: [], multiple_medium: [], multiple_hard: [],
          true_false_easy: [], true_false_medium: [], true_false_hard: [],
        }
        for (const q of source as any[]) {
          const t = q.type
          const d = q.difficulty || 'medium'
          const k = `${t}_${d}`
          if (grouped[k]) grouped[k].push(q)
        }
        const deficits: string[] = []
        const out: any[] = []
        ;(['single', 'multiple', 'true_false'] as const).forEach(t => {
          ;(['easy', 'medium', 'hard'] as const).forEach(d => {
            const k = `${t}_${d}`
            const need = Number(extractMatrix[k] || 0)
            if (need <= 0) return
            const pool = grouped[k] || []
            if (pool.length < need) {
              deficits.push(`${t === 'single' ? '单选' : t === 'multiple' ? '多选' : '判断'}-${d === 'easy' ? '简单' : d === 'hard' ? '困难' : '中等'} 需要 ${need}，题库仅 ${pool.length}`)
              return
            }
            for (let i = 0; i < need; i++) {
              const q = pool[i]
              out.push({
                ...q,
                id: `${Date.now()}-${t}-${d}-${i}`,
                sourceBankId: extractBankId,
                sourceBankQuestionId: q.id,
              })
            }
          })
        })
        if (deficits.length) {
          alert(`题库题量不足：\n${deficits.join('\n')}`)
          return
        }
        questionsForSave = out
      }

      const totalScore =
        activeTab === 'bank_extract'
          ? extractTotalPoints
          : questionsForSave.length > 0
            ? deriveExamMetricsFromQuestions(questionsForSave as any, fbFallback).totalPoints
            : parseNum(newExam.questionTypes.single, 0) * fbFallback.single +
              parseNum(newExam.questionTypes.multiple, 0) * fbFallback.multiple +
              parseNum(newExam.questionTypes.trueFalse, 0) * fbFallback.trueFalse

      const passRaw = String(newExam.passScore ?? '').trim()
      if (passRaw !== '') {
        const pn = Number(passRaw)
        if (!Number.isFinite(pn) || pn < 0 || pn > totalScore) {
          alert(`合格分数须在 0～${totalScore} 分之间（含 0 与满分）`)
          return
        }
      }

      const questionTypesNum =
        activeTab === 'bank_extract'
          ? {
              single: (extractMatrix.single_easy || 0) + (extractMatrix.single_medium || 0) + (extractMatrix.single_hard || 0),
              multiple: (extractMatrix.multiple_easy || 0) + (extractMatrix.multiple_medium || 0) + (extractMatrix.multiple_hard || 0),
              trueFalse: (extractMatrix.true_false_easy || 0) + (extractMatrix.true_false_medium || 0) + (extractMatrix.true_false_hard || 0),
            }
          : questionsForSave.length > 0
            ? deriveExamMetricsFromQuestions(questionsForSave as any, fbFallback).questionTypes
            : {
                single: parseNum(newExam.questionTypes.single, 0),
                multiple: parseNum(newExam.questionTypes.multiple, 0),
                trueFalse: parseNum(newExam.questionTypes.trueFalse, 0),
              }

      const scoresPerTypeNum =
        activeTab === 'bank_extract'
          ? {
              single: Number(extractScoresPerType.single || 0),
              multiple: Number(extractScoresPerType.multiple || 0),
              trueFalse: Number(extractScoresPerType.trueFalse || 0),
            }
          : questionsForSave.length > 0
            ? deriveExamMetricsFromQuestions(questionsForSave as any, fbFallback).scoresPerType
            : {
                single: fbFallback.single,
                multiple: fbFallback.multiple,
                trueFalse: fbFallback.trueFalse,
              }

      const passScoreNum = (() => {
        const raw = String(newExam.passScore ?? '').trim()
        if (raw === '') return Math.min(totalScore, Math.max(0, getDefaultPassScoreFromTotal(totalScore)))
        const pn = Number(raw)
        return Math.min(totalScore, Math.max(0, Number.isFinite(pn) ? pn : getDefaultPassScoreFromTotal(totalScore)))
      })()

      let effectiveLessonSyncBankId = ''
      if (examLessonSyncToBank) {
        if (!examLessonSyncBankId) {
          alert('已勾选同步到题库，请选择题库或选择「新建题库」并填写名称')
          return
        }
        if (examLessonSyncBankId === '__NEW__') {
          const nt = examLessonSyncNewTitle.trim()
          if (!nt) {
            alert('请填写新建题库名称')
            return
          }
          const created = await createQuestionBank({
            folderId: examLessonSyncFolderId || null,
            title: nt,
            description: `由课时考试「${newExam.title.trim()}」同步创建`,
            difficulty: newExam.difficulty || 'medium',
            questions: [],
          })
          effectiveLessonSyncBankId = String((created as any).id || '')
        } else {
          effectiveLessonSyncBankId = examLessonSyncBankId
        }
      }

      if (currentExamId) {
        const updated = await dataService.updateExam(currentCourseId, currentExamId, {
          title: newExam.title,
          description: newExam.description,
          duration: Math.max(1, parseInt(newExam.duration || '60', 10) || 60),
          difficulty: newExam.difficulty as 'easy' | 'medium' | 'hard',
          questionTypes: questionTypesNum,
          scoresPerType: scoresPerTypeNum,
          passScore: passScoreNum,
          tabSwitchCheckEnabled: newExam.tabSwitchCheckEnabled && Number(newExam.tabSwitchLimit) > 0,
          tabSwitchLimit: Math.max(0, Number(newExam.tabSwitchLimit) || 0),
          maxRetakes: newExam.maxRetakes?.trim() ? Math.max(0, parseInt(newExam.maxRetakes, 10) || 0) : undefined
        })

        if (!updated) {
          alert('更新考试失败，请稍后重试')
          return
        }

        let finalQs = questionsForSave
        if (examLessonSyncToBank && effectiveLessonSyncBankId) {
          finalQs = await syncQuestionsToBankAndMapSources(effectiveLessonSyncBankId, finalQs as any)
        }
        await dataService.saveQuestionsAsync(currentExamId, finalQs)
      } else {
        const exam = await dataService.createExam(currentCourseId, {
          courseId: currentCourseId,
          lessonId: currentLessonId || undefined,
          title: newExam.title,
          description: newExam.description,
          duration: Math.max(1, parseInt(newExam.duration || '60', 10) || 60),
          difficulty: newExam.difficulty as 'easy' | 'medium' | 'hard',
          questionTypes: questionTypesNum,
          scoresPerType: scoresPerTypeNum,
          passScore: passScoreNum,
          published: false,
          assignedEmployees: [],
          tabSwitchCheckEnabled: newExam.tabSwitchCheckEnabled && Number(newExam.tabSwitchLimit) > 0,
          tabSwitchLimit: Math.max(0, Number(newExam.tabSwitchLimit) || 0),
          maxRetakes: newExam.maxRetakes?.trim() ? Math.max(0, parseInt(newExam.maxRetakes, 10) || 0) : undefined
        })

        let finalQs = questionsForSave
        if (examLessonSyncToBank && effectiveLessonSyncBankId) {
          finalQs = await syncQuestionsToBankAndMapSources(effectiveLessonSyncBankId, finalQs as any)
        }
        await dataService.saveQuestionsAsync(exam.id, finalQs)
      }

      setShowExamModal(false)
      setCurrentExamId(null)
      passScoreUserTouchedRef.current = false
      setExamLessonSyncToBank(false)
      setExamLessonSyncFolderId('')
      setExamLessonSyncBankId('')
      setExamLessonSyncNewTitle('')
      if (currentCourseId) await loadLessonExamMeta(currentCourseId)
      setNewExam({ 
        title: '', 
        description: '',
        duration: '60',
        difficulty: 'medium', 
        customInstructions: '',
        questionTypes: { single: '5', multiple: '3', trueFalse: '2' },
        scoresPerType: { single: '10', multiple: '10', trueFalse: '10' },
        passScore: '60',
        questions: [],
        uploadMethod: 'ai',
        tabSwitchCheckEnabled: true,
        tabSwitchLimit: 3,
        maxRetakes: ''
      })
    } catch (error) {
      console.error('保存考试设置失败:', error)
      alert('保存考试设置失败，请稍后重试')
    }
  }

  const handleCancelExam = () => {
    setShowExamModal(false)
    passScoreUserTouchedRef.current = false
    setExamLessonSyncToBank(false)
    setExamLessonSyncFolderId('')
    setExamLessonSyncBankId('')
    setExamLessonSyncNewTitle('')
    setNewExam({ 
      title: '', 
      description: '',
      duration: '60',
      difficulty: 'medium', 
      customInstructions: '',
      questionTypes: { single: '5', multiple: '3', trueFalse: '2' },
      scoresPerType: { single: '10', multiple: '10', trueFalse: '10' },
      passScore: '60',
      questions: [],
      uploadMethod: 'ai',
      tabSwitchCheckEnabled: true,
      tabSwitchLimit: 3,
      maxRetakes: ''
    })
  }

  const { root: rootFolders, getChildren } = buildFolderTree(courseFolders)

  const rootFoldersToShow = user?.role === 'sub_admin' && showOnlyOperableFolders
    ? rootFolders.filter(canViewFolder)
    : rootFolders
  const getChildrenToShow = (parentId: string) => {
    const children = getChildren(parentId)
    if (user?.role !== 'sub_admin' || !showOnlyOperableFolders) return children
    return children.filter(canViewFolder)
  }

  const collectAllOperableFolderIds = (): string[] => {
    const ids: string[] = []
    const visit = (list: Folder[]) => {
      list.forEach(f => {
        if (canOperateFolder(f)) ids.push(String(f.id))
        visit(getChildrenToShow(String(f.id)))
      })
    }
    visit(rootFoldersToShow)
    return ids
  }

  const renderFolderMenu = (id: string | 'root') => {
    if (folderMenuOpen !== id) return null
    const isRoot = id === 'root'
    const folder = isRoot ? null : courseFolders.find(f => f.id === id)
    const canManageThis = isRoot || !user ? true : (!!folder && canOperateFolder(folder))
    return (
      <div
        className="absolute right-0 top-full mt-0.5 z-10 bg-white border rounded-md shadow-lg py-1 min-w-[140px]"
        onClick={e => e.stopPropagation()}
      >
        <button
          type="button"
          className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100"
          onClick={() => {
            setNewFolderParentId(isRoot ? null : id)
            setNewFolderName('')
            setFolderMenuOpen(null)
          }}
        >
          新建分类
        </button>
        {isRoot && (
          <button
            type="button"
            className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100 text-red-600"
            onClick={() => { setFolderMenuOpen(null); setFolderBatchMode(true) }}
          >
            批量删除
          </button>
        )}
        {user?.role === 'sub_admin' && isRoot && (
          <button
            type="button"
            className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100 flex items-center justify-between"
            onClick={() => {
              setShowOnlyOperableFolders(prev => {
                const next = !prev
                if (next && selectedFolderId) {
                  const folder = courseFolders.find(f => String(f.id) === String(selectedFolderId))
                  if (folder && !canViewFolder(folder)) setSelectedFolderId(null)
                }
                return next
              })
              setFolderMenuOpen(null)
            }}
          >
            <span>只查看可见分类</span>
            {showOnlyOperableFolders && <span className="text-indigo-600">✓</span>}
          </button>
        )}
        {!isRoot && canManageThis && (
          <button
            type="button"
            className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100"
            onClick={() => {
              const currentFolder = courseFolders.find(f => String(f.id) === String(id))
              if (!currentFolder) return
              setShareTargetIds(new Set((currentFolder.sharedWithIds || []).map(String)))
              setSharingFolder(currentFolder)
              setFolderMenuOpen(null)
            }}
          >
            分享
          </button>
        )}
        {!isRoot && canManageThis && (
          <button
            type="button"
            className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100 text-red-600"
            onClick={() => { setFolderMenuOpen(null); handleDeleteFolder(id) }}
          >
            删除
          </button>
        )}
      </div>
    )
  }

  const renderFolderItem = (folder: Folder, depth: number) => {
    const children = getChildrenToShow(folder.id)
    const folderId = String(folder.id)
    const isExpanded = expandedFolderIds.has(folderId)
    const isSelected = selectedFolderId === folderId
    const canManage = user && canOperateFolder(folder)
    const nameClass = user?.role === 'sub_admin' ? (canManage ? 'font-semibold text-gray-900' : 'text-gray-400') : ''
    return (
      <div key={folder.id} className="flex flex-col">
        <div
          className={`flex items-center gap-1 py-1.5 px-2 rounded cursor-pointer text-sm ${isSelected ? 'bg-indigo-100 text-indigo-800' : 'hover:bg-gray-100'}`}
          style={{ paddingLeft: 8 + depth * 16 }}
          onClick={() => { setSelectedFolderId(folderId); setFolderMenuOpen(null) }}
        >
          {folderBatchMode && canManage && (
            <input
              type="checkbox"
              checked={selectedFolderIds.has(folderId)}
              onChange={e => { e.stopPropagation() }}
              onClick={e => { e.stopPropagation(); setSelectedFolderIds(prev => { const n = new Set(prev); if (n.has(folderId)) n.delete(folderId); else n.add(folderId); return n }) }}
              className="h-3.5 w-3.5 rounded border-gray-300 shrink-0"
            />
          )}
          <button
            type="button"
            className="p-0 border-0 bg-transparent cursor-pointer flex items-center"
            onClick={e => { e.stopPropagation(); toggleExpand(folderId) }}
          >
            {children.length > 0 ? (
              isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />
            ) : (
              <span className="w-4 inline-block" />
            )}
          </button>
          <FolderOpen className="h-4 w-4 text-amber-600 shrink-0" />
          <span className={`truncate flex-1 min-w-0 ${nameClass}`}>{folder.name}</span>
          <div className="relative shrink-0">
            <Button
              variant="ghost"
              size="icon"
              className={`h-6 w-6 ${canManage ? 'text-gray-400 hover:text-gray-700' : 'text-gray-300 cursor-not-allowed opacity-60'}`}
              onClick={e => {
                e.stopPropagation()
                if (!canManage) {
                  alert('无权限操作')
                  return
                }
                setFolderMenuOpen(prev => prev === folder.id ? null : folder.id)
              }}
            >
              <MoreVertical className="h-4 w-4" />
            </Button>
            {renderFolderMenu(folderId)}
          </div>
        </div>
        {newFolderParentId === folderId && (
          <div className="flex flex-col gap-1 pt-1" style={{ paddingLeft: 24 + depth * 16 }}>
            <Input
              placeholder="分类名称"
              value={newFolderName}
              onChange={e => setNewFolderName(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleAddFolder(newFolderParentId)}
              className="h-8 text-sm"
            />
            <div className="flex gap-1">
              <Button size="sm" className="flex-1 h-7 text-xs" onClick={() => handleAddFolder(newFolderParentId)}>确定</Button>
              <Button size="sm" variant="outline" className="flex-1 h-7 text-xs" onClick={() => { setNewFolderParentId(undefined); setNewFolderName('') }}>取消</Button>
            </div>
          </div>
        )}
        {isExpanded && children.map((f: Folder) => renderFolderItem(f, depth + 1))}
      </div>
    )
  }

  return (
    <div className="flex flex-col flex-1 min-h-0 space-y-6">
      <div className="flex justify-between items-center shrink-0">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">课程管理</h1>
          <p className="text-gray-600 mt-1">管理所有培训课程和课时</p>
        </div>
      </div>

      <div className="flex gap-4 flex-1 min-h-0">
        {/* 左侧树状目录：铺满左侧高度，内容可滚动 */}
        <div className="w-56 shrink-0 border rounded-lg bg-gray-50 flex flex-col min-h-0 self-stretch">
          <div className="p-2 shrink-0 space-y-1">
            <div className="relative flex items-center gap-2">
              <div
                className={`flex-1 flex items-center gap-2 py-2 px-2 rounded cursor-pointer text-sm ${selectedFolderId === null ? 'bg-indigo-100 text-indigo-800' : 'hover:bg-gray-100'}`}
                onClick={() => { setSelectedFolderId(null); setFolderMenuOpen(null) }}
              >
                <FolderOpen className="h-4 w-4 text-amber-600 shrink-0" />
                <span>全部 / 根目录</span>
              </div>
              <div className="relative shrink-0">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6 text-gray-400 hover:text-gray-700"
                  onClick={e => { e.stopPropagation(); setFolderMenuOpen(prev => prev === 'root' ? null : 'root') }}
                >
                  <MoreVertical className="h-4 w-4" />
                </Button>
                {renderFolderMenu('root')}
              </div>
            </div>
            {newFolderParentId === null && (
              <div className="flex flex-col gap-1 pt-1 border-t">
                <Input
                  placeholder="分类名称"
                  value={newFolderName}
                  onChange={e => setNewFolderName(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && handleAddFolder(newFolderParentId)}
                  className="h-8 text-sm"
                />
                <div className="flex gap-1">
                  <Button size="sm" className="flex-1 h-7 text-xs" onClick={() => handleAddFolder(newFolderParentId)}>确定</Button>
                  <Button size="sm" variant="outline" className="flex-1 h-7 text-xs" onClick={() => { setNewFolderParentId(undefined); setNewFolderName('') }}>取消</Button>
                </div>
              </div>
            )}
          </div>
          {folderBatchMode && (
            <div className="px-2 pb-2 flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setSelectedFolderIds(new Set(collectAllOperableFolderIds()))}>
                全选
              </Button>
              <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => setSelectedFolderIds(new Set())}>取消全选</Button>
              {selectedFolderIds.size > 0 && (
                <Button variant="outline" size="sm" className="h-8 text-xs text-red-600 border-red-200 hover:bg-red-50" onClick={handleBatchDeleteFolders}>
                  删除选中 ({selectedFolderIds.size})
                </Button>
              )}
              <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => { setFolderBatchMode(false); setSelectedFolderIds(new Set()) }}>取消</Button>
            </div>
          )}
          <div className="flex-1 overflow-y-auto overflow-x-hidden p-2 pt-0 min-h-0">
            {rootFoldersToShow.map(f => renderFolderItem(f, 0))}
          </div>
        </div>

        {/* 右侧课程列表 */}
        <div className="flex-1 min-w-0 flex flex-col">
          <div className="flex justify-between items-center mb-4 flex-wrap gap-2">
            <p className="text-gray-600 text-sm">
              {selectedFolderId === null ? '根目录' : courseFolders.find(f => String(f.id) === String(selectedFolderId))?.name || '未命名'}
              {user?.role === 'sub_admin' && selectedFolder && !canViewFolder(selectedFolder)
                ? ' · 无权限查看'
                : ` · 共 ${coursesInFolder.length} 门课程`}
            </p>
            <div className="flex items-center gap-2">
              {courseBatchMode ? (
                <>
                  <Button variant="outline" size="sm" onClick={() => setSelectedCourseIds(new Set(coursesInFolder.map(c => String(c.id))))}>
                    全选
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setSelectedCourseIds(new Set())}>取消全选</Button>
                  {selectedCourseIds.size > 0 && (
                    <Button variant="outline" size="sm" className="text-red-600 border-red-200 hover:bg-red-50" onClick={handleBatchDeleteCourses}>
                      删除选中 ({selectedCourseIds.size})
                    </Button>
                  )}
                  <Button variant="ghost" size="sm" onClick={() => { setCourseBatchMode(false); setSelectedCourseIds(new Set()) }}>取消</Button>
                </>
              ) : (
                <Button variant="outline" size="sm" onClick={() => setCourseBatchMode(true)} disabled={!canOperateSelectedFolder}>
                  批量删除
                </Button>
              )}
              <div
                className={!canOperateSelectedFolder ? 'inline-block opacity-60 cursor-not-allowed' : ''}
                onClick={() => {
                  if (selectedFolderId === null) {
                    alert('只有在子目录中可以新建课程')
                    return
                  }
                  if (!canOperateSelectedFolder) {
                    alert('无权限操作')
                    return
                  }
                  handleCreateCourse()
                }}
              >
                <Button
                  className="bg-indigo-600 hover:bg-indigo-700 text-white"
                  disabled={selectedFolderId === null || !canOperateSelectedFolder}
                >
                  创建新课程
                </Button>
              </div>
            </div>
          </div>
          {user?.role === 'sub_admin' && selectedFolderId && selectedFolder && !canViewFolder(selectedFolder) ? (
            <div className="flex items-center justify-center py-12 text-gray-500 bg-gray-50 rounded-lg border border-dashed">
              无权限查看该分类下的课程
            </div>
          ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {coursesInFolder.map((course) => (
          <Card key={course.id} className="relative">
            {courseBatchMode && editingCourseId !== course.id && canOperateSelectedFolder && (
              <div className="absolute left-3 top-3 z-10" onClick={e => e.stopPropagation()}>
                <input
                  type="checkbox"
                  checked={selectedCourseIds.has(String(course.id))}
                  onChange={() => {}}
                  onClick={e => { e.stopPropagation(); setSelectedCourseIds(prev => { const n = new Set(prev); const id = String(course.id); if (n.has(id)) n.delete(id); else n.add(id); return n }) }}
                  className="h-4 w-4 rounded border-gray-300"
                />
              </div>
            )}
            {editingCourseId === course.id ? (
              // 编辑模式
              <>
                <CardHeader>
                  <div className="space-y-2">
                    <Input
                      value={newCourse.title}
                      onChange={(e) => setNewCourse({...newCourse, title: e.target.value})}
                      placeholder="课程标题"
                      className="text-lg font-bold"
                    />
                    <Textarea
                      value={newCourse.description}
                      onChange={(e) => setNewCourse({...newCourse, description: e.target.value})}
                      placeholder="课程描述"
                      rows={2}
                    />
                    <Input
                      value={courseFolders.find(f => f.id === course.folderId)?.name ?? course.category ?? ''}
                      readOnly
                      disabled
                      className="bg-gray-100 cursor-not-allowed"
                      placeholder="分类"
                    />
                    <div className="flex items-center gap-2">
                      <Label className="text-sm text-gray-600">过期时间</Label>
                      <Input
                        type="date"
                        value={newCourse.expiresAt}
                        onChange={(e) => setNewCourse({ ...newCourse, expiresAt: e.target.value })}
                        className="w-40"
                      />
                      <span className="text-xs text-gray-500">不选为永不过期</span>
                    </div>
                    <label className="inline-flex items-center gap-2 text-sm text-gray-700">
                      <input
                        type="checkbox"
                        checked={!!newCourse.allowResumeExit}
                        onChange={(e) => setNewCourse({ ...newCourse, allowResumeExit: e.target.checked })}
                      />
                      允许中途退出后继续上次倒计时（不勾选则退出后重进从头计时）
                    </label>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="space-y-2">
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-600">课时数:</span>
                      <span className="font-medium">{course.lessons.length}</span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-600">学习人数:</span>
                      <span className="font-medium">0</span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-600">状态:</span>
                      <span className={
                        course.published
                          ? 'text-green-600 font-medium'
                          : ((course as any).scheduledPublishAt ? 'text-indigo-600 font-medium' : 'text-yellow-600 font-medium')
                      }>
                        {course.published ? '已发布' : ((course as any).scheduledPublishAt ? '定时发布' : '草稿')}
                      </span>
                    </div>
                    {!!(course as any).scheduledPublishAt && !course.published && (
                      <div className="flex justify-between text-sm">
                        <span className="text-gray-600">定时发布:</span>
                        <span className="text-indigo-600 font-medium">
                          {new Date((course as any).scheduledPublishAt).toLocaleString('zh-CN', { hour12: false })}
                        </span>
                      </div>
                    )}
                    <div className="flex gap-2 mt-4">
                      <Button 
                        variant="outline" 
                        size="sm" 
                        className="text-green-600 border-green-600 hover:bg-green-50"
                        onClick={() => handleSaveCourseEdit(course.id)}
                      >
                        <FileEdit className="h-4 w-4 mr-1" />
                        保存修改
                      </Button>
                      <Button 
                        variant="outline" 
                        size="sm" 
                        onClick={handleCancelCourseEdit}
                      >
                        取消
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </>
            ) : (
              // 显示模式
              <>
                <CardHeader>
                  <div className="flex justify-between items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <CardTitle>{course.title}</CardTitle>
                      <CardDescription>{course.description}</CardDescription>
                      {course.category && (
                        <p className="mt-1 text-xs text-gray-500">分类：{course.category}</p>
                      )}
                    </div>
                    <div className="relative shrink-0">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        onClick={(e) => {
                          e.stopPropagation()
                          setCourseCardMenuOpen(prev => prev === course.id ? null : course.id)
                        }}
                      >
                        <MoreVertical className="h-4 w-4" />
                      </Button>
                      {courseCardMenuOpen === course.id && (
                        <>
                          <div className="fixed inset-0 z-10" onClick={() => setCourseCardMenuOpen(null)} aria-hidden="true" />
                          <div className="absolute right-0 top-full mt-1 py-1 bg-white border border-gray-200 rounded-lg shadow-lg z-20 min-w-[120px]">
                            <button
                              type="button"
                              className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 flex items-center gap-2 rounded-t-lg"
                              onClick={() => { handleEditCourse(course.id); setCourseCardMenuOpen(null) }}
                            >
                              <Edit className="h-4 w-4" /> 修改
                            </button>
                            {dataService.isDbId(course.id) && (
                              <button
                                type="button"
                                className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 flex items-center gap-2"
                                onClick={() => {
                                  setCommentsCourseId(course.id)
                                  setShowCommentsModal(true)
                                  setCourseCardMenuOpen(null)
                                }}
                              >
                                <MessageSquare className="h-4 w-4" /> 查看评论
                              </button>
                            )}
                            <button
                              type="button"
                              className="w-full px-3 py-2 text-left text-sm text-red-600 hover:bg-red-50 flex items-center gap-2 rounded-b-lg"
                              onClick={() => { handleDeleteCourse(parseInt(course.id)); setCourseCardMenuOpen(null) }}
                            >
                              <Trash2 className="h-4 w-4" /> 删除
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="space-y-2">
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-600">课时数:</span>
                      <span className="font-medium">{course.lessons.length}</span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-600">学习人数:</span>
                      <span className="font-medium">0</span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-600">状态:</span>
                      <span className={
                        course.published
                          ? 'text-green-600 font-medium'
                          : ((course as any).scheduledPublishAt ? 'text-indigo-600 font-medium' : 'text-yellow-600 font-medium')
                      }>
                        {course.published ? '已发布' : ((course as any).scheduledPublishAt ? '定时发布' : '草稿')}
                      </span>
                    </div>
                    {!!(course as any).scheduledPublishAt && !course.published && (
                      <div className="flex justify-between text-sm">
                        <span className="text-gray-600">定时发布:</span>
                        <span className="text-indigo-600 font-medium">
                          {new Date((course as any).scheduledPublishAt).toLocaleString('zh-CN', { hour12: false })}
                        </span>
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2 mt-4">
                      <Button variant="outline" size="sm" onClick={() => handleViewCourseStats(course.id)}>
                        <Users className="h-4 w-4 mr-1" />
                        查看学习情况
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => handleManageLessons(parseInt(course.id))}>
                        <Eye className="h-4 w-4 mr-1" />
                        管理课时
                      </Button>
                      {!course.published && !(course as any).scheduledPublishAt && (
                        <Button 
                          variant="outline" 
                          size="sm" 
                          className="text-blue-600 border-blue-600 hover:bg-blue-50"
                          onClick={() => handlePublishCourse(parseInt(course.id))}
                        >
                          <Send className="h-4 w-4 mr-1" />
                          发布
                        </Button>
                      )}
                      {(course.published || (course as any).scheduledPublishAt) && (
                        <>
                          <Button 
                            variant="outline" 
                            size="sm" 
                            className="text-indigo-600 border-indigo-600 hover:bg-indigo-50"
                            onClick={() => handleManageEmployees(course.id)}
                          >
                            <Users className="h-4 w-4 mr-1" />
                            管理人员 ({(course.assignedEmployees || []).length})
                          </Button>
                          <Button 
                            variant="outline" 
                            size="sm" 
                            className="text-orange-600 border-orange-600 hover:bg-orange-50"
                            onClick={() => handleUnpublishCourse(parseInt(course.id))}
                          >
                            <Send className="h-4 w-4 mr-1" />
                            取消发布
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                </CardContent>
              </>
            )}
          </Card>
        ))}
          </div>
          )}
        </div>
      </div>

      {/* 创建课程模态框 */}
      {showCreateModal && (
            <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
              <div className="bg-white rounded-lg max-w-md w-full">
            <div className="p-6">
              <div className="flex justify-between items-center mb-4">
                <h2 className="text-lg font-semibold">创建新课程</h2>
                <Button variant="ghost" size="icon" onClick={() => setShowCreateModal(false)}>
                  <span className="text-xl">×</span>
                </Button>
              </div>
              
              <div className="space-y-4">
                <div>
                  <Label htmlFor="course-title" className="flex items-center gap-1">
                    课程标题 <span className="text-red-500">*</span>
                  </Label>
                  <Input
                    id="course-title"
                    placeholder="请输入课程标题"
                    value={newCourse.title}
                    onChange={(e) => setNewCourse({...newCourse, title: e.target.value})}
                  />
                </div>
                
                <div>
                  <Label htmlFor="course-category">课程分类</Label>
                  <Input
                    id="course-category"
                    value={newCourse.category}
                    readOnly
                    disabled
                    className="bg-gray-100 cursor-not-allowed"
                  />
                </div>
                
                <div>
                  <Label htmlFor="course-description" className="text-gray-600">课程描述（选填）</Label>
                  <Textarea
                    id="course-description"
                    placeholder="请输入课程描述"
                    value={newCourse.description}
                    onChange={(e) => setNewCourse({...newCourse, description: e.target.value})}
                    rows={4}
                  />
                </div>
                <div className="flex items-center gap-2">
                  <Label htmlFor="course-expiresAt" className="text-gray-600">过期时间</Label>
                  <Input
                    id="course-expiresAt"
                    type="date"
                    value={newCourse.expiresAt}
                    onChange={(e) => setNewCourse({ ...newCourse, expiresAt: e.target.value })}
                    className="w-40"
                  />
                  <span className="text-xs text-gray-500">不选为永不过期</span>
                </div>
                <label className="inline-flex items-center gap-2 text-sm text-gray-700">
                  <input
                    type="checkbox"
                    checked={!!newCourse.allowResumeExit}
                    onChange={(e) => setNewCourse({ ...newCourse, allowResumeExit: e.target.checked })}
                  />
                  允许中途退出后继续上次倒计时（不勾选则退出后重进从头计时）
                </label>
              </div>
              
              <div className="flex gap-3 mt-6">
                <Button className="flex-1 bg-indigo-600 hover:bg-indigo-700 text-white" onClick={handleSaveCourse}>
                  创建课程
                </Button>
                <Button variant="outline" className="flex-1" onClick={() => setShowCreateModal(false)}>
                  取消
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 课时管理模态框 */}
      {showLessonModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-xl shadow-2xl max-w-5xl w-full max-h-[90vh] overflow-hidden flex flex-col">
            <div className="shrink-0 flex justify-between items-center px-6 py-4 border-b bg-gradient-to-r from-slate-50 to-white">
              <div>
                <h2 className="text-xl font-bold text-gray-900">课时管理</h2>
                <p className="text-gray-500 text-sm mt-0.5">
                  课程：<span className="font-medium text-gray-700">{courses.find(c => c.id.toString() === currentCourseId)?.title}</span>
                </p>
              </div>
              <Button variant="ghost" size="icon" className="rounded-full h-9 w-9 hover:bg-gray-200" onClick={() => setShowLessonModal(false)}>
                <X className="h-5 w-5" />
              </Button>
            </div>
            <div className="flex-1 overflow-y-auto p-6">
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* 添加课时表单 */}
                <div className="lg:col-span-1">
                  <Card className="border border-gray-200 shadow-sm">
                    <CardHeader className="pb-3">
                      <CardTitle className="text-base flex items-center gap-2">
                        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-green-100 text-green-600">
                          <Plus className="h-4 w-4" />
                        </span>
                        添加新课时
                      </CardTitle>
                      <CardDescription>填写下方信息并上传资料，保存后即可加入课程</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <div>
                        <Label htmlFor="lesson-title" className="text-xs font-medium text-gray-700 flex items-center gap-1">
                          课时标题 <span className="text-red-500">*</span>
                        </Label>
                        <Input
                          id="lesson-title"
                          placeholder="请输入课时标题"
                          value={newLesson.title}
                          onChange={(e) => setNewLesson({...newLesson, title: e.target.value})}
                          className="mt-1"
                        />
                      </div>
                      
                      <div>
                        <Label htmlFor="lesson-description" className="text-xs font-medium text-gray-700">课时描述（选填）</Label>
                        <Textarea
                          id="lesson-description"
                          placeholder="请输入课时描述"
                          value={newLesson.description}
                          onChange={(e) => setNewLesson({...newLesson, description: e.target.value})}
                          rows={3}
                          className="mt-1"
                        />
                      </div>
                      
                      <div>
                        <Label htmlFor="lesson-duration" className="text-xs font-medium text-gray-700">学习时长（分钟）</Label>
                        <Input
                          id="lesson-duration"
                          type="number"
                          min="1"
                          value={newLesson.duration}
                          onChange={(e) => setNewLesson({...newLesson, duration: parseInt(e.target.value)})}
                          className="mt-1"
                        />
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            id="lesson-tab-switch"
                            checked={newLesson.tabSwitchCheckEnabled}
                            onChange={(e) => setNewLesson({ ...newLesson, tabSwitchCheckEnabled: e.target.checked })}
                            className="rounded border-gray-300"
                          />
                          <Label htmlFor="lesson-tab-switch" className="text-xs font-medium text-gray-700 cursor-pointer">启用切屏检测</Label>
                        </div>
                        {newLesson.tabSwitchCheckEnabled && (
                          <div className="flex items-center gap-2">
                            <Label htmlFor="lesson-tab-switch-limit" className="text-xs font-medium text-gray-700 whitespace-nowrap">检测次数上限</Label>
                            <Input
                              id="lesson-tab-switch-limit"
                              type="number"
                              min={0}
                              value={newLesson.tabSwitchLimit}
                              onChange={(e) => setNewLesson({ ...newLesson, tabSwitchLimit: Math.max(0, parseInt(e.target.value, 10) || 0) })}
                              className="w-20"
                            />
                            <span className="text-xs text-gray-500">0 表示关闭检测；大于 0 时达到次数将自动退出当前课时</span>
                          </div>
                        )}
                      </div>
                      
                      <div className="rounded-lg border p-3 bg-gray-50 space-y-3">
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant={lessonUploadSource === 'local' ? 'default' : 'outline'}
                            onClick={() => setLessonUploadSource('local')}
                          >
                            本地上传
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant={lessonUploadSource === 'knowledge' ? 'default' : 'outline'}
                            onClick={() => setLessonUploadSource('knowledge')}
                          >
                            知识库选择
                          </Button>
                        </div>
                        {lessonUploadSource === 'local' ? (
                          <>
                            <FileUpload variant="lesson" onFileUpload={handleLessonFileUpload} />
                            <label className="inline-flex items-center gap-2 text-xs text-gray-700">
                              <input
                                type="checkbox"
                                checked={syncLessonToKnowledge}
                                onChange={(e) => setSyncLessonToKnowledge(e.target.checked)}
                              />
                              本地上传后同步到知识库
                            </label>
                            {syncLessonToKnowledge && (
                              <div className="mt-1 space-y-1">
                                <Select
                                  open={syncLessonFolderSelectOpen}
                                  onOpenChange={setSyncLessonFolderSelectOpen}
                                  value={syncLessonKnowledgeFolderId}
                                  onValueChange={setSyncLessonKnowledgeFolderId}
                                >
                                  <SelectTrigger className="h-8">
                                    <span className="truncate text-left">{selectedSyncLessonFolderLabel}</span>
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="none">根目录</SelectItem>
                                    {syncLessonFolderTree.map((f) => (
                                      <div key={f.id} className="flex items-center gap-1 px-2 py-1.5 text-sm">
                                        <button
                                          type="button"
                                          className={`h-4 w-4 inline-flex items-center justify-center ${f.hasChildren ? 'text-gray-600' : 'text-transparent'}`}
                                          style={{ marginLeft: `${f.depth * 14}px` }}
                                          onMouseDown={(e) => e.preventDefault()}
                                          onClick={() => {
                                            if (!f.hasChildren) return
                                            setExpandedSyncLessonFolderIds(prev => {
                                              const n = new Set(prev)
                                              if (n.has(f.id)) n.delete(f.id)
                                              else n.add(f.id)
                                              return n
                                            })
                                          }}
                                          aria-label={f.hasChildren ? '展开或收起子目录' : '无子目录'}
                                        >
                                          {f.hasChildren ? (expandedSyncLessonFolderIds.has(f.id) ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />) : <span>•</span>}
                                        </button>
                                        <button
                                          type="button"
                                          className="flex-1 text-left truncate hover:text-blue-700"
                                          onMouseDown={(e) => e.preventDefault()}
                                          onClick={() => {
                                            setSyncLessonKnowledgeFolderId(f.id)
                                            setSyncLessonFolderSelectOpen(false)
                                          }}
                                          title={f.name}
                                        >
                                          {f.name}
                                        </button>
                                        {syncLessonKnowledgeFolderId === f.id && <Check className="h-3.5 w-3.5 text-blue-600" />}
                                      </div>
                                    ))}
                                  </SelectContent>
                                </Select>
                                <p className="text-[11px] text-gray-500">只展示有权限操作的目录</p>
                              </div>
                            )}
                          </>
                        ) : (
                          <Button type="button" variant="outline" size="sm" onClick={() => setShowLessonKnowledgePicker(true)}>
                            从知识库选择文件（单选）
                          </Button>
                        )}
                      </div>

                      <p className="mt-2 text-[11px] text-gray-500 leading-relaxed">
                        提示：上传的 PPT 和 Word 文件会在后台自动转换为 PDF，转换过程可能需要一定时间。<br />
                        为提升上传速度和预览效果，建议您在本地先转换为 PDF 再上传。
                      </p>
                      
                      {/* 已上传文件列表 */}
                      {(newLesson.files.length > 0 || editingLessonFiles.length > 0) && (
                        <div className="mt-3">
                          <Label className="text-xs font-medium text-gray-700 mb-2 block">已上传文件</Label>
                          <div className="space-y-2">
                            {/* 显示新上传的文件 */}
                            {newLesson.files.map((file, index) => (
                              <div key={`new-${index}`} className="flex items-center justify-between gap-2 bg-white border rounded-lg p-2 overflow-hidden">
                                <div className="flex items-center gap-2 min-w-0 flex-1">
                                  <FileText className="h-4 w-4 text-gray-500" />
                                  <div className="min-w-0 flex-1">
                                    <div className="text-sm font-medium truncate" title={file.name}>{file.name}</div>
                                    <div className="text-xs text-gray-500">
                                      {file.size ? `${(file.size / (1024 * 1024)).toFixed(1)}MB` : '大小未知'}
                                    </div>
                                  </div>
                                </div>
                                <Button 
                                  variant="ghost" 
                                  size="sm" 
                                  className="text-red-600 hover:text-red-700 hover:bg-red-50"
                                  onClick={() => handleLessonFileDelete(index)}
                                >
                                  删除
                                </Button>
                              </div>
                            ))}
                            {/* 显示编辑时的原有文件 */}
                            {editingLessonFiles.map((file, index) => (
                              <div key={`existing-${index}`} className="flex items-center justify-between gap-2 bg-white border rounded-lg p-2 overflow-hidden">
                                <div className="flex items-center gap-2 min-w-0 flex-1">
                                  <FileText className="h-4 w-4 text-gray-500" />
                                  <div className="min-w-0 flex-1">
                                    <div className="text-sm font-medium truncate" title={file.name}>{file.name}</div>
                                    <div className="text-xs text-gray-500">
                                      {file.size ? `${(file.size / (1024 * 1024)).toFixed(1)}MB` : '大小未知'}
                                    </div>
                                  </div>
                                </div>
                                <Button 
                                  variant="ghost" 
                                  size="sm" 
                                  className="text-red-600 hover:text-red-700 hover:bg-red-50"
                                  onClick={() => {
                                    const updatedFiles = editingLessonFiles.filter((_, i) => i !== index)
                                    setEditingLessonFiles(updatedFiles)
                                  }}
                                >
                                  删除
                                </Button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                      
                      <div className="flex gap-2 pt-2">
                        {editingLessonId ? (
                          <>
                            <Button className="flex-1 bg-blue-600 hover:bg-blue-700 text-white" onClick={handleUpdateLesson}>
                              <FileEdit className="h-4 w-4 mr-2" />
                              保存修改
                            </Button>
                            <Button variant="outline" className="flex-1" onClick={() => {
                              setEditingLessonId(null)
                              setEditingLessonFiles([])
                              setNewLesson({ title: '', description: '', duration: 30, files: [], tabSwitchCheckEnabled: true, tabSwitchLimit: 3 })
                            }}>
                              取消
                            </Button>
                          </>
                        ) : (
                          <>
                            <Button className="flex-1 bg-green-600 hover:bg-green-700 text-white" onClick={handleAddLesson}>
                              <Plus className="h-4 w-4 mr-2" />
                              保存
                            </Button>
                            <Button variant="outline" className="flex-1" onClick={() => setNewLesson({ title: '', description: '', duration: 30, files: [], tabSwitchCheckEnabled: true, tabSwitchLimit: 3 })}>
                              重置
                            </Button>
                          </>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                </div>

                {/* 已有课时列表 */}
                <div className="lg:col-span-2">
                  <Card className="border border-gray-200 shadow-sm h-full flex flex-col">
                    <CardHeader className="shrink-0">
                      <div className="flex justify-between items-center">
                        <CardTitle className="text-base">已有课时</CardTitle>
                        <span className="text-sm text-gray-500">
                          共 {courses.find(c => c.id.toString() === currentCourseId)?.lessons.length || 0} 个课时
                        </span>
                      </div>
                    </CardHeader>
                    <CardContent className="flex-1 overflow-y-auto min-h-0">
                    <div className="space-y-3">
                      {courses.find(c => c.id.toString() === currentCourseId)?.lessons.map((lesson, index) => (
                        <Card key={lesson.id} className={`transition-all border-gray-200 ${editingLessonId === lesson.id ? 'ring-2 ring-blue-400 shadow-md' : 'hover:shadow hover:border-gray-300'}`}>
                          <CardContent className="p-4">
                            <div className="flex justify-between items-start">
                              <div className="flex-1">
                                <div className="flex items-center gap-2 mb-2">
                                  <span className="bg-blue-100 text-blue-800 text-xs font-medium px-2 py-1 rounded">
                                    第 {index + 1} 课时
                                  </span>
                                  <span className="text-xs text-gray-500">时长: {lesson.duration} 分钟</span>
                                  {editingLessonId === lesson.id && (
                                    <span className="text-xs bg-yellow-100 text-yellow-800 font-medium px-2 py-1 rounded">
                                      正在修改
                                    </span>
                                  )}
                                </div>
                                <h4 className="font-medium text-gray-900 mb-1">
                                  {editingLessonId === lesson.id ? newLesson.title : lesson.title}
                                </h4>
                                <p className="text-sm text-gray-600">
                                  {editingLessonId === lesson.id ? newLesson.description : lesson.content}
                                </p>
                                {lesson.files.length > 0 && (
                                  <div className="mt-2 flex items-center gap-2">
                                    <FileText className="h-4 w-4 text-gray-500" />
                                    <span className="text-xs text-gray-500">
                                      {editingLessonId === lesson.id 
                                        ? (editingLessonFiles.length + newLesson.files.length) 
                                        : lesson.files.length
                                      } 个文件
                                    </span>
                                  </div>
                                )}
                              </div>
                              <div className="flex items-center gap-2 ml-4 shrink-0">
                                {(() => {
                                  const examMeta = lessonExamMetaByLessonId[String(lesson.id)]
                                  const hasExam = !!examMeta?.examId
                                  return (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="h-8"
                                  disabled={!hasExam}
                                  onClick={() => handleViewLessonExamQuestions(parseInt(currentCourseId!), String(lesson.id))}
                                >
                                  查看考题
                                </Button>
                                  )
                                })()}
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="h-8"
                                  onClick={() => handleViewLessonCourse(lesson)}
                                >
                                  查看课程
                                </Button>
                                {(() => {
                                  const examMeta = lessonExamMetaByLessonId[String(lesson.id)]
                                  const examBtnLabel = examMeta?.hasQuestions ? '重设考试' : '设置考试'
                                  return (
                                <Button variant="outline" size="sm" className="h-8" onClick={() => handleSetExam(parseInt(currentCourseId!), parseInt(lesson.id), true)}>
                                  <Clock className="h-3 w-3 mr-1" />
                                  {examBtnLabel}
                                </Button>
                                  )
                                })()}
                                <div className="relative">
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-8 w-8"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      setLessonMenuOpen(prev => prev === lesson.id ? null : lesson.id)
                                    }}
                                  >
                                    <MoreVertical className="h-4 w-4" />
                                  </Button>
                                  {lessonMenuOpen === lesson.id && (
                                    <>
                                      <div className="fixed inset-0 z-10" onClick={() => setLessonMenuOpen(null)} aria-hidden="true" />
                                      <div className="absolute right-0 top-full mt-1 py-1 bg-white border border-gray-200 rounded-lg shadow-lg z-20 min-w-[132px]">
                                        <button
                                          type="button"
                                          className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 flex items-center gap-2 rounded-t-lg whitespace-nowrap"
                                          onClick={() => { handleEditLesson(currentCourseId!, lesson.id); setLessonMenuOpen(null) }}
                                        >
                                          <FileEdit className="h-3 w-3" /> 修改课程
                                        </button>
                                        <button
                                          type="button"
                                          className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 flex items-center gap-2 whitespace-nowrap"
                                          onClick={() => { handleModifyLessonExamQuestions(parseInt(currentCourseId!), String(lesson.id)); setLessonMenuOpen(null) }}
                                        >
                                          <Clock className="h-3 w-3" /> 修改考题
                                        </button>
                                        <button
                                          type="button"
                                          className="w-full px-3 py-2 text-left text-sm text-red-600 hover:bg-red-50 flex items-center gap-2 rounded-b-lg whitespace-nowrap"
                                          onClick={() => { handleDeleteLesson(currentCourseId!, lesson.id); setLessonMenuOpen(null) }}
                                        >
                                          <Trash2 className="h-3 w-3" /> 删除
                                        </button>
                                      </div>
                                    </>
                                  )}
                                </div>
                              </div>
                            </div>
                          </CardContent>
                        </Card>
                      ))}
                      {courses.find(c => c.id.toString() === currentCourseId)?.lessons.length === 0 && (
                        <div className="text-center py-12 rounded-lg border-2 border-dashed border-gray-200 bg-gray-50/50">
                          <Video className="h-12 w-12 mx-auto text-gray-300 mb-3" />
                          <p className="text-gray-500 text-sm font-medium">暂无课时</p>
                          <p className="text-gray-400 text-xs mt-1">在左侧填写信息并点击「添加课时」</p>
                        </div>
                      )}
                    </div>
                    </CardContent>
                  </Card>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 考试管理模态框 */}
      {showExamModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg shadow-xl max-w-6xl w-full max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center p-6 border-b">
              <div>
                <h2 className="text-2xl font-bold text-gray-900">设置考试</h2>
                <p className="text-gray-600 mt-1">课程: {courses.find(c => c.id.toString() === currentCourseId)?.title}</p>
                {currentLessonId && (
                  <p className="text-gray-600 text-sm mt-1">
                    课时: {courses.find(c => c.id.toString() === currentCourseId)?.lessons.find(l => l.id === currentLessonId)?.title}
                  </p>
                )}
              </div>
              <Button variant="ghost" size="sm" onClick={() => setShowExamModal(false)}>
                <span className="text-xl">×</span>
              </Button>
            </div>

            <div className="p-6 space-y-6">
              {/* 考试基本信息 */}
              <Card>
                <CardHeader>
                  <CardTitle>考试基本信息</CardTitle>
                  <CardDescription>设置考试标题和描述</CardDescription>
                </CardHeader>
                <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <Label htmlFor="examTitle" className="flex items-center gap-1">
                      考试标题 <span className="text-red-500">*</span>
                    </Label>
                    <Input
                      id="examTitle"
                      placeholder="例如：React基础知识测试"
                      value={newExam.title}
                      onChange={(e) => setNewExam({...newExam, title: e.target.value})}
                    />
                  </div>
                  <div className="md:col-span-2">
                    <Label htmlFor="examDescription" className="text-gray-600">考试描述（选填）</Label>
                    <Textarea
                      id="examDescription"
                      placeholder="描述这个考试的目的和内容..."
                      value={newExam.description || ''}
                      onChange={(e) => setNewExam({...newExam, description: e.target.value})}
                      rows={3}
                    />
                  </div>
                  <div>
                    <Label htmlFor="examDuration" className="text-gray-600">考试时间（分钟）</Label>
                    <Input
                      id="examDuration"
                      type="number"
                      min={1}
                      value={newExam.duration}
                      onChange={(e) => setNewExam({ ...newExam, duration: e.target.value.replace(/\D/g, '') || '60' })}
                    />
                  </div>
                  <div className="md:col-span-2 flex flex-wrap items-center gap-4 pt-2 border-t">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newExam.tabSwitchCheckEnabled}
                        onChange={(e) => setNewExam({ ...newExam, tabSwitchCheckEnabled: e.target.checked })}
                        className="rounded text-indigo-600"
                      />
                      <span className="text-sm font-medium">切屏检测</span>
                    </label>
                    {newExam.tabSwitchCheckEnabled && (
                      <>
                        <Label htmlFor="tabSwitchLimit" className="text-sm text-gray-600">检测次数</Label>
                        <Input
                          id="tabSwitchLimit"
                          type="number"
                          min={0}
                          max={20}
                          value={newExam.tabSwitchLimit}
                          onChange={(e) => setNewExam({ ...newExam, tabSwitchLimit: Math.max(0, parseInt(e.target.value, 10) || 0) })}
                          className="w-20"
                        />
                        <span className="text-xs text-gray-500">0 表示关闭；大于 0 时达到次数自动提交考试</span>
                      </>
                    )}
                    <p className="text-xs text-gray-500 w-full">开启后，员工答题时切屏将计次，达到次数将自动提交并退出；不勾选则不检测。</p>
                  </div>
                  <div className="md:col-span-2 flex flex-wrap items-center gap-4">
                    <div className="flex items-center gap-2">
                      <Label className="text-sm text-gray-600">最大重考次数</Label>
                      <Input
                        type="number"
                        min={0}
                        placeholder="不填为无限次"
                        value={newExam.maxRetakes}
                        onChange={(e) => setNewExam({ ...newExam, maxRetakes: e.target.value.replace(/\D/g, '').slice(0, 4) })}
                        className="w-28"
                      />
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* 出题方式选择 */}
              <Card>
                <CardHeader>
                  <CardTitle>出题方式</CardTitle>
                  <CardDescription>选择您想要的出题方式</CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
                    <Button
                      variant={activeTab === 'ai' ? 'default' : 'outline'}
                      className={`h-20 ${activeTab === 'ai' ? 'bg-purple-600 hover:bg-purple-700' : ''}`}
                      onClick={() => setActiveTab('ai')}
                    >
                      <Bot className="h-5 w-5 mr-2" />
                      AI自助出题
                    </Button>
                    <Button
                      variant={activeTab === 'template' ? 'default' : 'outline'}
                      className={`h-20 ${activeTab === 'template' ? 'bg-green-600 hover:bg-green-700' : ''}`}
                      onClick={() => setActiveTab('template')}
                    >
                      <Upload className="h-5 w-5 mr-2" />
                      批量上传
                    </Button>
                    <Button
                      variant={activeTab === 'manual' ? 'default' : 'outline'}
                      className={`h-20 ${activeTab === 'manual' ? 'bg-blue-600 hover:bg-blue-700 text-white' : ''}`}
                      onClick={() => setActiveTab('manual')}
                    >
                      <Edit3 className="h-5 w-5 mr-2" />
                      人工在线编辑
                    </Button>
                    <Button
                      variant={activeTab === 'bank_extract' ? 'default' : 'outline'}
                      className={`h-20 ${activeTab === 'bank_extract' ? 'bg-indigo-600 hover:bg-indigo-700 text-white' : ''}`}
                      onClick={() => setActiveTab('bank_extract')}
                    >
                      <Database className="h-5 w-5 mr-2" />
                      题库抽取
                    </Button>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-3 pt-4 border-t border-gray-100">
                    <label className="inline-flex items-center gap-2 cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        checked={examLessonSyncToBank}
                        onChange={(e) => setExamLessonSyncToBank(e.target.checked)}
                        className="rounded text-indigo-600"
                      />
                      <span className="text-sm font-medium">同步到题库</span>
                    </label>
                    {examLessonSyncToBank && (
                      <>
                        <div className="flex items-center gap-2 min-w-[140px]">
                          <Label className="text-xs text-gray-600 whitespace-nowrap shrink-0">目录</Label>
                          <Select
                            value={examLessonSyncFolderId || '__NONE__'}
                            onValueChange={(v) => {
                              setExamLessonSyncFolderId(v === '__NONE__' ? '' : v)
                              setExamLessonSyncBankId('')
                            }}
                          >
                            <SelectTrigger className="h-9 w-[180px]">
                              <SelectValue placeholder="全部目录" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__NONE__">全部目录</SelectItem>
                              {(qbFoldersForExam || []).map((f: any) => (
                                <SelectItem key={String(f.id)} value={String(f.id)}>
                                  {f._indent || ''}{f.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="flex items-center gap-2 min-w-[160px]">
                          <Label className="text-xs text-gray-600 whitespace-nowrap shrink-0">题库</Label>
                          <Select
                            value={examLessonSyncBankId || '__NONE__'}
                            onValueChange={(v) => setExamLessonSyncBankId(v === '__NONE__' ? '' : v)}
                          >
                            <SelectTrigger className="h-9 w-[200px]">
                              <SelectValue placeholder="选择题库" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__NONE__">请选择</SelectItem>
                              <SelectItem value="__NEW__">新建题库…</SelectItem>
                              {(qbBanksForExam || [])
                                .filter((b: any) => (examLessonSyncFolderId ? String(b.folderId || '') === String(examLessonSyncFolderId) : true))
                                .map((b: any) => (
                                  <SelectItem key={String(b.id)} value={String(b.id)}>
                                    {b.title}
                                  </SelectItem>
                                ))}
                            </SelectContent>
                          </Select>
                        </div>
                        {examLessonSyncBankId === '__NEW__' && (
                          <Input
                            placeholder="新建题库名称"
                            value={examLessonSyncNewTitle}
                            onChange={(e) => setExamLessonSyncNewTitle(e.target.value)}
                            className="h-9 max-w-xs"
                          />
                        )}
                      </>
                    )}
                    <div className="text-sm shrink-0">
                      <span className="text-gray-600">试卷总分</span>
                      <span className="ml-1.5 font-semibold text-indigo-700 tabular-nums">{computeTotalScore()}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Label htmlFor="lessonExamPassGlobal" className="text-sm text-gray-600 whitespace-nowrap">
                        合格分数
                      </Label>
                      <Input
                        id="lessonExamPassGlobal"
                        type="number"
                        min={0}
                        className={`h-9 w-24 ${lessonExamPassScoreInvalid ? 'border-red-500 text-red-600' : ''}`}
                        value={newExam.passScore}
                        onChange={(e) => {
                          passScoreUserTouchedRef.current = true
                          setNewExam({ ...newExam, passScore: e.target.value })
                        }}
                      />
                    </div>
                  </div>
                  {lessonExamPassScoreInvalid && (
                    <p className="text-xs text-red-600 -mt-2 mb-2">
                      合格分数须在 0～{computeTotalScore()} 分之间（含边界），且不能超过试卷总分。
                    </p>
                  )}

                  {/* AI自助出题 */}
                  {activeTab === 'ai' && (
                    <div className="space-y-4">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                          <Label htmlFor="difficulty">难度级别</Label>
                          <Select
                            value={newExam.difficulty}
                            onValueChange={(value) => setNewExam({...newExam, difficulty: value})}
                          >
                            <SelectTrigger>
                              <SelectValue placeholder="选择难度" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="easy">简单</SelectItem>
                              <SelectItem value="medium">中等</SelectItem>
                              <SelectItem value="hard">困难</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div>
                          <Label htmlFor="instructions">自定义要求</Label>
                          <Input
                            id="instructions"
                            placeholder="例如：需要包含实际案例、重点考察某个知识点等"
                            value={newExam.customInstructions || ''}
                            onChange={(e) => setNewExam({...newExam, customInstructions: e.target.value})}
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div>
                          <Label htmlFor="singleCount">单选题数量</Label>
                          <Input
                            id="singleCount"
                            type="number"
                            min="0"
                            value={newExam.questionTypes.single}
                            onChange={(e) => setNewExam({...newExam, questionTypes: {...newExam.questionTypes, single: e.target.value}})}
                          />
                        </div>
                        <div>
                          <Label htmlFor="multipleCount">多选题数量</Label>
                          <Input
                            id="multipleCount"
                            type="number"
                            min="0"
                            value={newExam.questionTypes.multiple}
                            onChange={(e) => setNewExam({...newExam, questionTypes: {...newExam.questionTypes, multiple: e.target.value}})}
                          />
                        </div>
                        <div>
                          <Label htmlFor="trueFalseCount">判断题数量</Label>
                          <Input
                            id="trueFalseCount"
                            type="number"
                            min="0"
                            value={newExam.questionTypes.trueFalse}
                            onChange={(e) => setNewExam({...newExam, questionTypes: {...newExam.questionTypes, trueFalse: e.target.value}})}
                          />
                        </div>
                      </div>

                      {/* 各题型默认分值（未逐题指定分值时使用） */}
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div>
                          <Label htmlFor="singleScore">单选题每题分值</Label>
                          <Input
                            id="singleScore"
                            type="number"
                            min="1"
                            value={newExam.scoresPerType.single}
                            onChange={(e) => setNewExam({
                              ...newExam,
                              scoresPerType: {
                                ...newExam.scoresPerType,
                                single: e.target.value
                              }
                            })}
                          />
                        </div>
                        <div>
                          <Label htmlFor="multipleScore">多选题每题分值</Label>
                          <Input
                            id="multipleScore"
                            type="number"
                            min="1"
                            value={newExam.scoresPerType.multiple}
                            onChange={(e) => setNewExam({
                              ...newExam,
                              scoresPerType: {
                                ...newExam.scoresPerType,
                                multiple: e.target.value
                              }
                            })}
                          />
                        </div>
                        <div>
                          <Label htmlFor="trueFalseScore">判断题每题分值</Label>
                          <Input
                            id="trueFalseScore"
                            type="number"
                            min="1"
                            value={newExam.scoresPerType.trueFalse}
                            onChange={(e) => setNewExam({
                              ...newExam,
                              scoresPerType: {
                                ...newExam.scoresPerType,
                                trueFalse: e.target.value
                              }
                            })}
                          />
                        </div>
                      </div>

                      <div>
                        <Label>生成预览</Label>
                        <div className="bg-gray-50 p-4 rounded-lg">
                          <p className="text-sm text-gray-600 mb-2">
                            难度: {newExam.difficulty === 'easy' ? '简单' : newExam.difficulty === 'hard' ? '困难' : '中等'}
                          </p>
                          <p className="text-sm text-gray-600 mb-1">
                            单选题: {newExam.questionTypes.single} 题
                          </p>
                          <p className="text-sm text-gray-600 mb-1">
                            多选题: {newExam.questionTypes.multiple} 题
                          </p>
                          <p className="text-sm text-gray-600 mb-1">
                            判断题: {newExam.questionTypes.trueFalse} 题
                          </p>
                          <p className="text-sm text-gray-600">
                            总计: {parseNum(newExam.questionTypes.single, 0) + parseNum(newExam.questionTypes.multiple, 0) + parseNum(newExam.questionTypes.trueFalse, 0)} 题
                          </p>
                          <p className="text-sm text-gray-600">总分: {computeTotalScore()} 分</p>
                          <p className="text-sm text-blue-600 mt-2">
                            {currentLessonId ? '已选择课时，下方默认带入该课时的文档（视频除外）；可删除、可本地上传或从知识库选择，也可不选文件仅填自定义要求。' : '请选择要设置考试的课时'}
                          </p>
                          {currentLessonId && (
                            <div className="mt-3 space-y-2">
                              <div className="flex items-center gap-2 flex-wrap">
                                <Button type="button" variant="outline" size="sm" onClick={() => {
                                  const input = document.createElement('input')
                                  input.type = 'file'
                                  input.accept = '.pdf,.ppt,.pptx,.doc,.docx,.xls,.xlsx,.txt'
                                  input.onchange = (e: Event) => {
                                    const file = (e.target as HTMLInputElement).files?.[0]
                                    if (file) setLessonExamFileList(prev => [...prev, { type: 'local', file }])
                                  }
                                  input.click()
                                }}>
                                  本地上传
                                </Button>
                                <Button type="button" variant="outline" size="sm" onClick={() => setShowExamKnowledgePicker(true)}>从知识库选择</Button>
                              </div>
                              {lessonExamFileList.length > 0 && (
                                <div className="rounded-lg border bg-white p-2 space-y-1">
                                  <p className="text-xs font-medium text-gray-700 mb-1">出题参考文件（可删除）</p>
                                  {lessonExamFileList.map((item, index) => (
                                    <div key={`${item.type}-${index}`} className="flex items-center justify-between gap-2 py-1.5 px-2 rounded bg-gray-50">
                                      <span className="text-sm truncate flex-1 min-w-0" title={item.type === 'lesson' ? item.name : item.type === 'local' ? item.file.name : item.asset.name}>
                                        {item.type === 'lesson' ? item.name : item.type === 'local' ? item.file.name : item.asset.name}
                                        {item.type === 'lesson' && <span className="text-xs text-gray-500 ml-1">(课时)</span>}
                                      </span>
                                      <Button type="button" variant="ghost" size="sm" className="text-red-600 hover:bg-red-50 shrink-0" onClick={() => setLessonExamFileList(prev => prev.filter((_, i) => i !== index))}>删除</Button>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex gap-3 items-center">
                        <Button
                          className="bg-purple-600 hover:bg-purple-700 text-white disabled:opacity-70"
                          disabled={isGeneratingQuestions}
                          onClick={async () => {
                            if (!currentLessonId) {
                              alert('请先选择要设置考试的课时')
                              return
                            }
                            const hasFiles = lessonExamFileList.length > 0
                            const hasCustom = !!(newExam.customInstructions || '').trim()
                            if (!hasFiles && !hasCustom) {
                              alert('自定义要求与文件至少需要填写一项，请填写自定义要求或选择/上传文件后再生成题目。')
                              return
                            }

                            try {
                              setIsGeneratingQuestions(true)
                              const filePaths: string[] = []
                              const fileUrls: string[] = []
                              const localCachePaths: string[] = []
                              const base = apiUrl || ''
                              for (const item of lessonExamFileList) {
                                if (item.type === 'lesson') {
                                  const lessonUrl = (item.url || '').trim()
                                  const localOriginal = (item.localPathOriginal || '').trim()
                                  const previewPath = (item.previewPath || '').trim()
                                  const urlIsRemote = /^https?:\/\//i.test(lessonUrl)

                                  // 优先使用明确可判定的本地 uploads 路径，避免把 S3 缓存文件名误当 uploads 文件。
                                  const localCandidates = [previewPath, localOriginal, lessonUrl].filter(isLikelyUploadsPath)
                                  const firstLocal = localCandidates[0] || ''
                                  if (firstLocal) {
                                    const resolvedRef = resolveLessonExamFileRef(firstLocal, base)
                                    if (resolvedRef?.filePath) filePaths.push(resolvedRef.filePath)
                                    else if (resolvedRef?.fileUrl) fileUrls.push(resolvedRef.fileUrl)
                                    continue
                                  }

                                  // 历史数据中可能直接存纯文件名；仅当 url 不是远端链接时，才按本地 uploads 文件名处理。
                                  const nameCandidates = [previewPath, localOriginal, lessonUrl].filter(isPlainFilename)
                                  if (!urlIsRemote && nameCandidates.length > 0) {
                                    filePaths.push(decodeURIComponent(nameCandidates[0]))
                                    continue
                                  }

                                  // 其余统一按可访问 URL 处理（S3/外链/相对 API 路径）。
                                  const remoteCandidate = lessonUrl || previewPath || localOriginal
                                  const resolvedRef = resolveLessonExamFileRef(remoteCandidate, base)
                                  if (resolvedRef?.filePath) filePaths.push(resolvedRef.filePath)
                                  else if (resolvedRef?.fileUrl) fileUrls.push(resolvedRef.fileUrl)
                                } else if (item.type === 'knowledge') {
                                  // 本地存储：优先使用绝对磁盘路径
                                  const localPath = item.asset.localCachePath || ''
                                  if (localPath && localPath.startsWith('/')) {
                                    localCachePaths.push(localPath)
                                  } else {
                                    const url = item.asset.url?.startsWith('http') ? item.asset.url : `${base.replace(/\/$/, '')}${item.asset.url || ''}`
                                    if (url) fileUrls.push(url)
                                  }
                                } else {
                                  const formData = new FormData()
                                  formData.append('file', item.file)
                                  const uploadRes = await fetch(`${base}/api/upload`, { method: 'POST', body: formData })
                                  if (!uploadRes.ok) {
                                    const err = await uploadRes.json().catch(() => ({}))
                                    throw new Error(err.detail || '文件上传失败')
                                  }
                                  const uploadData = await uploadRes.json()
                                  if (uploadData?.localCachePath && String(uploadData.localCachePath).startsWith('/')) {
                                    localCachePaths.push(uploadData.localCachePath)
                                  } else if (uploadData?.url && String(uploadData.url).startsWith('http')) {
                                    fileUrls.push(uploadData.url)
                                  } else if (uploadData?.id) {
                                    filePaths.push(uploadData.id)
                                  }
                                }
                              }

                              const request = {
                                difficulty: newExam.difficulty as 'easy' | 'medium' | 'hard',
                                questionTypes: {
                                  single: parseNum(newExam.questionTypes.single, 0),
                                  multiple: parseNum(newExam.questionTypes.multiple, 0),
                                  trueFalse: parseNum(newExam.questionTypes.trueFalse, 0)
                                },
                                customInstructions: (newExam.customInstructions || '').trim() || undefined,
                                ...(filePaths.length ? { filePaths } : {}),
                                ...(fileUrls.length ? { fileUrls } : {}),
                                ...(localCachePaths.length ? { localCachePaths } : {}),
                              }
                              const totalRequested = parseNum(newExam.questionTypes.single, 0) + parseNum(newExam.questionTypes.multiple, 0) + parseNum(newExam.questionTypes.trueFalse, 0)
                              setAiGeneratedCount(0)
                              setAiTargetCount(totalRequested)

                              const jobId = await aiService.startGenerateQuestionsJob(request)
                              let rounds = 0
                              while (true) {
                                rounds += 1
                                const job = await aiService.getGenerateQuestionsJob(jobId)
                                setAiGeneratedCount(job.generated || job.questions.length || 0)
                                setAiTargetCount(job.total || totalRequested)
                                setNewExam((prev: any) => ({ ...prev, questions: job.questions }))
                                if (job.status === 'done') {
                                  alert(`AI 已完成全部生成（${job.questions.length}/${job.total || totalRequested} 题），现在可以编辑。`)
                                  break
                                }
                                if (job.status === 'error') {
                                  throw new Error(job.error || 'AI生成任务失败')
                                }
                                await new Promise((resolve) => setTimeout(resolve, Math.min(1200 + rounds * 100, 3000)))
                              }
                            } catch (error: any) {
                              console.error('AI生成题目失败:', error)
                              alert(`AI生成题目失败: ${error.message || '请检查网络连接和API配置'}`)
                            } finally {
                              setIsGeneratingQuestions(false)
                            }
                          }}
                        >
                          <Bot className="h-4 w-4 mr-2" />
                          {isGeneratingQuestions ? '生成中...' : '生成题目'}
                        </Button>
                        <Button 
                          variant="outline"
                          onClick={() => setNewExam({...newExam, questions: []})}
                        >
                          清空设置
                        </Button>
                        {isGeneratingQuestions && (
                          <span className="text-sm text-gray-600">
                            AI 正在根据课时文档生成题目，请稍候...（已生成 {aiGeneratedCount}/{aiTargetCount || parseNum(newExam.questionTypes.single, 0) + parseNum(newExam.questionTypes.multiple, 0) + parseNum(newExam.questionTypes.trueFalse, 0)}，当前题目灰色且不可编辑）
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {/* 批量上传 */}
                  {activeTab === 'template' && (
                    <div className="space-y-2">
                      <CSVFileUpload
                        includeScoreColumn
                        onCSVUpload={(questions) => {
                          setNewExam({ ...newExam, questions: [...newExam.questions, ...questions] })
                          alert(`成功导入 ${questions.length} 道题目`)
                        }}
                      />
                      <p className="text-sm text-gray-600">
                        模板须含「难度」「分值」列；导入后可在题目卡片中修改。试卷总分与合格分数使用上方「出题方式」区域内的统一设置（未改合格分时默认约为总分的 60%）。
                      </p>
                    </div>
                  )}

                  {/* 人工在线编辑 */}
                  {activeTab === 'manual' && (
                    <div className={`space-y-4 ${isGeneratingQuestions ? 'opacity-60 select-none [&_input]:pointer-events-none [&_button]:pointer-events-none [&_[role="combobox"]]:pointer-events-none [&_[role="checkbox"]]:pointer-events-none' : ''}`}>
                      <div className="flex justify-between items-center">
                        <h3 className="text-lg font-semibold">题目列表</h3>
                        <Button 
                          disabled={isGeneratingQuestions}
                          onClick={() => {
                            const newQuestion = {
                              id: Date.now().toString(),
                              type: 'single' as const,
                              content: '',
                              options: ['', '', '', ''],
                              correctAnswer: '',
                              difficulty: newExam.difficulty,
                              score: 10,
                              createdAt: new Date()
                            }
                            setNewExam({...newExam, questions: [...newExam.questions, newQuestion]})
                          }}
                          className="bg-blue-600 hover:bg-blue-700 text-white"
                        >
                          <Edit3 className="h-4 w-4 mr-2" />
                          添加题目
                        </Button>
                      </div>
                      
                      {newExam.questions.length === 0 ? (
                        <div className="text-center py-8 text-gray-500 border-2 border-dashed border-gray-300 rounded-lg">
                          <FileText className="h-12 w-12 mx-auto text-gray-400 mb-4" />
                          <p>暂无题目，请点击"添加题目"开始创建</p>
                        </div>
                      ) : (
                        <QuestionsEditorLikeBank
                          mode="edit"
                          locked={isGeneratingQuestions}
                          questions={newExam.questions as any}
                          onChange={(next) => setNewExam({ ...newExam, questions: next as any })}
                          onAddQuestion={() => {
                            const newQuestion = {
                              id: Date.now().toString(),
                              type: 'single' as const,
                              content: '',
                              options: ['', '', '', ''],
                              correctAnswer: '',
                              difficulty: newExam.difficulty,
                              score: 10,
                              createdAt: new Date()
                            }
                            setNewExam({ ...newExam, questions: [...newExam.questions, newQuestion] })
                          }}
                          hideTopBar
                        />
                      )}
                    </div>
                  )}

                  {/* 题库抽取 */}
                  {activeTab === 'bank_extract' && (
                    <div className="space-y-4 border rounded-md p-4 bg-indigo-50/30">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                          <Label>题库目录</Label>
                          <Select
                            open={extractQbFolderSelectOpen}
                            onOpenChange={setExtractQbFolderSelectOpen}
                            value={extractBankFolderId || '__NONE__'}
                            onValueChange={(v) => { setExtractBankFolderId(v === '__NONE__' ? '' : v); setExtractBankId('') }}
                          >
                            <SelectTrigger className="h-9">
                              <span className="truncate text-left">{selectedExtractQbFolderLabel}</span>
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__NONE__">全部目录</SelectItem>
                              {(() => {
                                const all = qbFoldersForExam || []
                                const roots = all.filter((f: any) => !f.parentId)
                                const childrenOf = (pid: string) => all.filter((f: any) => String(f.parentId || '') === String(pid))
                                const canUse = (f: any) => {
                                  if (user?.role !== 'sub_admin') return true
                                  return (
                                    String(f.ownerId || '') === String(user.id) ||
                                    (Array.isArray(f.sharedWithIds) && f.sharedWithIds.map(String).includes(String(user.id)))
                                  )
                                }
                                const out: Array<{ id: string; name: string; depth: number; hasChildren: boolean; disabled: boolean }> = []
                                const walk = (list: any[], depth: number) => {
                                  for (const f of list) {
                                    const id = String(f.id)
                                    const children = childrenOf(id)
                                    const hasChildren = children.length > 0
                                    const disabled = !canUse(f)
                                    out.push({ id, name: String(f.name || ''), depth, hasChildren, disabled })
                                    if (hasChildren && expandedExtractQbFolderIds.has(id)) walk(children, depth + 1)
                                  }
                                }
                                walk(roots, 0)
                                return out.map((f) => (
                                  <div
                                    key={f.id}
                                    className={`flex items-center gap-1 px-2 py-1.5 text-sm ${f.disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                                  >
                                    <button
                                      type="button"
                                      className={`h-4 w-4 inline-flex items-center justify-center ${f.hasChildren ? 'text-gray-600' : 'text-transparent'}`}
                                      style={{ marginLeft: `${f.depth * 14}px` }}
                                      onMouseDown={(e) => e.preventDefault()}
                                      onClick={() => {
                                        if (!f.hasChildren) return
                                        setExpandedExtractQbFolderIds(prev => {
                                          const n = new Set(prev)
                                          if (n.has(f.id)) n.delete(f.id)
                                          else n.add(f.id)
                                          return n
                                        })
                                      }}
                                      aria-label={f.hasChildren ? '展开或收起子目录' : '无子目录'}
                                    >
                                      {f.hasChildren ? (expandedExtractQbFolderIds.has(f.id) ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />) : <span>•</span>}
                                    </button>
                                    <button
                                      type="button"
                                      className={`flex-1 text-left truncate ${f.disabled ? 'text-gray-400' : 'hover:text-blue-700'}`}
                                      onMouseDown={(e) => e.preventDefault()}
                                      onClick={() => {
                                        if (f.disabled) return
                                        setExtractBankFolderId(f.id)
                                        setExtractBankId('')
                                        setExtractQbFolderSelectOpen(false)
                                      }}
                                      title={f.name}
                                    >
                                      {f.name}
                                    </button>
                                    {extractBankFolderId === f.id && <Check className="h-3.5 w-3.5 text-blue-600" />}
                                  </div>
                                ))
                              })()}
                            </SelectContent>
                          </Select>
                          <p className="text-xs text-gray-500 mt-1">无权限的目录会置灰不可选</p>
                        </div>
                        <div>
                          <Label>题库</Label>
                          <Select value={extractBankId || '__NONE__'} onValueChange={(v) => setExtractBankId(v === '__NONE__' ? '' : v)}>
                            <SelectTrigger><SelectValue placeholder="选择题库" /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__NONE__">请选择</SelectItem>
                              {(qbBanksForExam || []).filter((b: any) => (extractBankFolderId ? String(b.folderId || '') === String(extractBankFolderId) : true)).map((b: any) => (
                                <SelectItem key={String(b.id)} value={String(b.id)}>{b.title}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </div>

                      <div className="text-sm text-gray-600">配置每种题型/难度的抽取数量（每题分值在题型标题右侧设置）：</div>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        {(['single', 'multiple', 'true_false'] as const).map((t) => (
                          <div key={t} className="border rounded p-3 bg-white">
                            <div className="flex items-center justify-between gap-2 mb-2">
                              <div className="font-medium">{t === 'single' ? '单选题' : t === 'multiple' ? '多选题' : '判断题'}</div>
                              <div className="flex items-center gap-2">
                                <span className="text-xs text-gray-500">分值</span>
                                <Input
                                  type="number"
                                  min={0}
                                  className="w-20 h-8"
                                  value={String(t === 'single' ? extractScoresPerType.single : t === 'multiple' ? extractScoresPerType.multiple : extractScoresPerType.trueFalse)}
                                  onChange={(e) => {
                                    const v = Math.max(0, parseFloat(e.target.value || '0') || 0)
                                    setExtractScoresPerType((prev) => ({
                                      ...prev,
                                      ...(t === 'single' ? { single: v } : t === 'multiple' ? { multiple: v } : { trueFalse: v }),
                                    }))
                                  }}
                                />
                              </div>
                            </div>
                            {(['easy', 'medium', 'hard'] as const).map((d) => (
                              <div key={d} className="flex items-center justify-between gap-2 mb-2">
                                <span className="text-sm">{d === 'easy' ? '简单' : d === 'hard' ? '困难' : '中等'}</span>
                                <Input
                                  type="number"
                                  min={0}
                                  className="w-24 h-8"
                                  value={String(extractMatrix[`${t}_${d}`] ?? 0)}
                                  onChange={(e) => setExtractMatrix(prev => ({ ...prev, [`${t}_${d}`]: Math.max(0, parseInt(e.target.value || '0', 10) || 0) }))}
                                />
                              </div>
                            ))}
                          </div>
                        ))}
                      </div>

                      <p className="text-xs text-gray-500">提示：保存时会先校验题库余量，不足会提示具体缺口。试卷总分与合格分数请使用上方统一设置。</p>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* 题目列表：AI/模板模式下显示统一编辑区；manual 模式使用上方专属编辑区，避免重复“添加题目” */}
              {activeTab !== 'manual' && newExam.questions.length > 0 && (
                <Card>
                  <CardHeader>
                    <div className="flex justify-between items-center">
                      <div>
                        <CardTitle>题目列表</CardTitle>
                        <CardDescription>
                          已配置 {newExam.questions.length} 道题目
                          {isGeneratingQuestions ? `，生成中（${aiGeneratedCount}/${aiTargetCount || newExam.questions.length}），当前不可编辑` : '，可编辑或继续添加'}
                        </CardDescription>
                      </div>
                      <Button
                        disabled={isGeneratingQuestions}
                        onClick={() => {
                          const newQuestion = {
                            id: Date.now().toString(),
                            type: 'single' as const,
                            content: '',
                            options: ['', '', '', ''],
                            correctAnswer: '',
                            difficulty: newExam.difficulty,
                            score: 10,
                            createdAt: new Date()
                          }
                          setNewExam({ ...newExam, questions: [...newExam.questions, newQuestion] })
                        }}
                        className="bg-blue-600 hover:bg-blue-700 text-white"
                      >
                        <Edit3 className="h-4 w-4 mr-2" />
                        添加题目
                      </Button>
                    </div>
                    <div className="flex flex-wrap gap-2 pt-2">
                      <Button type="button" size="sm" variant={questionTypeTab === 'all' ? 'default' : 'outline'} onClick={() => setQuestionTypeTab('all')}>全部</Button>
                      <Button type="button" size="sm" variant={questionTypeTab === 'single' ? 'default' : 'outline'} onClick={() => setQuestionTypeTab('single')}>单选题</Button>
                      <Button type="button" size="sm" variant={questionTypeTab === 'multiple' ? 'default' : 'outline'} onClick={() => setQuestionTypeTab('multiple')}>多选题</Button>
                      <Button type="button" size="sm" variant={questionTypeTab === 'true_false' ? 'default' : 'outline'} onClick={() => setQuestionTypeTab('true_false')}>判断题</Button>
                    </div>
                  </CardHeader>
                  <CardContent className={isGeneratingQuestions ? 'opacity-60 select-none [&_input]:pointer-events-none [&_button]:pointer-events-none [&_[role="combobox"]]:pointer-events-none [&_[role="checkbox"]]:pointer-events-none' : ''}>
                    <div className="space-y-4 max-h-96 overflow-y-auto">
                      {newExam.questions
                        .map((question, originalIndex) => ({ question, originalIndex }))
                        .filter(({ question }) => questionTypeTab === 'all' ? true : question.type === questionTypeTab)
                        .map(({ question, originalIndex }, index) => (
                        <Card key={question.id} className="border">
                          <CardContent className="p-4">
                            <div className="flex justify-between items-start mb-3">
                              <div className="flex-1">
                                <h4 className="font-medium text-gray-900 mb-2">第 {index + 1} 题</h4>
                                <Input
                                  placeholder="题目内容"
                                  value={question.content}
                                  onChange={(e) => {
                                    const updatedQuestions = [...newExam.questions]
                                    updatedQuestions[originalIndex] = { ...updatedQuestions[originalIndex], content: e.target.value }
                                    setNewExam({ ...newExam, questions: updatedQuestions })
                                  }}
                                  className="mb-2"
                                />
                                <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                                  <Select
                                    value={question.type}
                                    onValueChange={(value) => {
                                      const updatedQuestions = [...newExam.questions]
                                      updatedQuestions[originalIndex] = { ...updatedQuestions[originalIndex], type: value as any }
                                      setNewExam({ ...newExam, questions: updatedQuestions })
                                    }}
                                  >
                                    <SelectTrigger>
                                      <SelectValue placeholder="题目类型" />
                                    </SelectTrigger>
                                    <SelectContent>
                                      <SelectItem value="single">单选题</SelectItem>
                                      <SelectItem value="multiple">多选题</SelectItem>
                                      <SelectItem value="true_false">判断题</SelectItem>
                                    </SelectContent>
                                  </Select>
                                  <Select
                                    value={question.difficulty}
                                    onValueChange={(value) => {
                                      const updatedQuestions = [...newExam.questions]
                                      updatedQuestions[originalIndex] = { ...updatedQuestions[originalIndex], difficulty: value as any }
                                      setNewExam({ ...newExam, questions: updatedQuestions })
                                    }}
                                  >
                                    <SelectTrigger>
                                      <SelectValue placeholder="难度" />
                                    </SelectTrigger>
                                    <SelectContent>
                                      <SelectItem value="easy">简单</SelectItem>
                                      <SelectItem value="medium">中等</SelectItem>
                                      <SelectItem value="hard">困难</SelectItem>
                                    </SelectContent>
                                  </Select>
                                  <Input
                                    type="number"
                                    min="0"
                                    placeholder="分值"
                                    value={typeof (question as any).score === 'number' ? String((question as any).score) : ''}
                                    onChange={(e) => {
                                      const updatedQuestions = [...newExam.questions]
                                      updatedQuestions[originalIndex] = { ...updatedQuestions[originalIndex], score: e.target.value === '' ? undefined : Number(e.target.value) }
                                      setNewExam({ ...newExam, questions: updatedQuestions })
                                    }}
                                  />
                                </div>
                                {question.type !== 'true_false' && (
                                  <div className="space-y-2 mt-3">
                                    {question.options.map((option: any, optionIndex: number) => (
                                      <div key={optionIndex} className="flex items-center space-x-2">
                                        <span className="text-sm font-medium text-gray-600">
                                          {String.fromCharCode(65 + optionIndex)}.
                                        </span>
                                        <Input
                                          value={option}
                                          onChange={(e) => {
                                            const updatedQuestions = [...newExam.questions]
                                            const updatedOptions = [...updatedQuestions[originalIndex].options]
                                            updatedOptions[optionIndex] = e.target.value
                                            updatedQuestions[originalIndex] = { ...updatedQuestions[originalIndex], options: updatedOptions }
                                            setNewExam({ ...newExam, questions: updatedQuestions })
                                          }}
                                          placeholder={`选项 ${String.fromCharCode(65 + optionIndex)}`}
                                        />
                                      </div>
                                    ))}
                                  </div>
                                )}
                                <div className="mt-3">
                                  <Label>正确答案</Label>
                                  {question.type === 'single' && (
                                    <Select
                                      value={selectValueForCorrectAnswer(question.type, question.correctAnswer)}
                                      onValueChange={(value) => {
                                        const updatedQuestions = [...newExam.questions]
                                        updatedQuestions[originalIndex] = { ...updatedQuestions[originalIndex], correctAnswer: value }
                                        setNewExam({ ...newExam, questions: updatedQuestions })
                                      }}
                                    >
                                      <SelectTrigger>
                                        <SelectValue placeholder="选择正确答案" />
                                      </SelectTrigger>
                                      <SelectContent>
                                        <SelectItem value="A">A</SelectItem>
                                        <SelectItem value="B">B</SelectItem>
                                        <SelectItem value="C">C</SelectItem>
                                        <SelectItem value="D">D</SelectItem>
                                      </SelectContent>
                                    </Select>
                                  )}
                                  {question.type === 'multiple' && (
                                    <div className="space-y-2">
                                      {['A', 'B', 'C', 'D'].map((option: string) => (
                                        <label key={option} className="flex items-center space-x-2">
                                          <input
                                            type="checkbox"
                                            checked={Array.isArray(question.correctAnswer) && question.correctAnswer.includes(option)}
                                            onChange={(e) => {
                                              const updatedQuestions = [...newExam.questions]
                                              const currentAnswers = Array.isArray(question.correctAnswer) ? question.correctAnswer : []
                                              const newAnswers = e.target.checked
                                                ? [...currentAnswers, option]
                                                : currentAnswers.filter((a: string) => a !== option)
                                              updatedQuestions[originalIndex] = { ...updatedQuestions[originalIndex], correctAnswer: newAnswers }
                                              setNewExam({ ...newExam, questions: updatedQuestions })
                                            }}
                                          />
                                          <span>{option}</span>
                                        </label>
                                      ))}
                                    </div>
                                  )}
                                  {question.type === 'true_false' && (
                                    <Select
                                      value={selectValueForCorrectAnswer(question.type, question.correctAnswer)}
                                      onValueChange={(value) => {
                                        const updatedQuestions = [...newExam.questions]
                                        updatedQuestions[originalIndex] = { ...updatedQuestions[originalIndex], correctAnswer: value }
                                        setNewExam({ ...newExam, questions: updatedQuestions })
                                      }}
                                    >
                                      <SelectTrigger>
                                        <SelectValue placeholder="选择正确答案" />
                                      </SelectTrigger>
                                      <SelectContent>
                                        <SelectItem value="A">正确</SelectItem>
                                        <SelectItem value="B">错误</SelectItem>
                                      </SelectContent>
                                    </Select>
                                  )}
                                </div>
                              </div>
                              <Button
                                variant="outline"
                                size="sm"
                                className="text-red-600 border-red-600 hover:bg-red-50"
                                onClick={() => {
                                  const updatedQuestions = newExam.questions.filter((_, i) => i !== originalIndex)
                                  setNewExam({ ...newExam, questions: updatedQuestions })
                                }}
                              >
                                <X className="h-4 w-4" />
                              </Button>
                            </div>
                          </CardContent>
                        </Card>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              )}

              {/* 底部操作按钮 */}
              <div className="flex gap-3">
                <Button variant="outline" onClick={handleCancelExam}>
                  取消
                </Button>
                <Button 
                  className="flex-1 bg-purple-600 hover:bg-purple-700 text-white" 
                  onClick={handleSaveExam}
                  disabled={
                    lessonExamPassScoreInvalid ||
                    (examLessonSyncToBank &&
                      (!examLessonSyncBankId ||
                        (examLessonSyncBankId === '__NEW__' && !examLessonSyncNewTitle.trim())))
                  }
                >
                  <FileEdit className="h-4 w-4 mr-2" />
                  保存考试设置
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showLessonContentModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg shadow-xl max-w-5xl w-full max-h-[90vh] flex flex-col">
            <div className="flex justify-between items-center p-4 border-b">
              <div>
                <h3 className="text-lg font-semibold">查看课程</h3>
                <p className="text-sm text-gray-600">{lessonContentTitle}</p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setShowLessonContentModal(false)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="p-4 grid grid-cols-1 md:grid-cols-4 gap-4 min-h-0 flex-1">
              <div className="md:col-span-1 border rounded p-2 overflow-y-auto">
                {lessonContentMeta && (
                  <div className="mb-3 p-2 rounded border bg-gray-50 text-xs text-gray-700 space-y-1">
                    <div><span className="text-gray-500">课时标题：</span>{lessonContentMeta.title || '-'}</div>
                    <div><span className="text-gray-500">课时描述：</span>{lessonContentMeta.description || '-'}</div>
                    <div><span className="text-gray-500">学习时长：</span>{lessonContentMeta.duration} 分钟</div>
                    <div><span className="text-gray-500">切屏检测：</span>{lessonContentMeta.tabSwitchCheckEnabled && lessonContentMeta.tabSwitchLimit > 0 ? `启用（上限 ${lessonContentMeta.tabSwitchLimit} 次）` : '关闭'}</div>
                  </div>
                )}
                <div className="space-y-1">
                  {lessonContentFiles.map((f, idx) => (
                    <button
                      key={`${f.name}-${idx}`}
                      type="button"
                      className={`w-full text-left px-2 py-1.5 rounded text-sm truncate ${lessonContentIndex === idx ? 'bg-indigo-100 text-indigo-700' : 'hover:bg-gray-100'}`}
                      onClick={() => setLessonContentIndex(idx)}
                      title={f.name}
                    >
                      {f.name}
                    </button>
                  ))}
                </div>
              </div>
              <div className="md:col-span-3 min-h-0 overflow-auto">
                {lessonContentFiles[lessonContentIndex]?.previewUrl ? (
                  <FilePreview
                    fileName={lessonContentFiles[lessonContentIndex]?.name || '文件'}
                    fileType={lessonContentFiles[lessonContentIndex]?.type || 'application/octet-stream'}
                    fileSize={lessonContentFiles[lessonContentIndex]?.size || 0}
                    fileUrl={lessonContentFiles[lessonContentIndex]?.previewUrl}
                    onDownload={() => {
                      const durl = lessonContentFiles[lessonContentIndex]?.downloadUrl
                      if (!durl) return
                      window.open(durl, '_blank')
                    }}
                  />
                ) : (
                  <div className="text-sm text-gray-500 py-12 text-center">暂无可预览文件</div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {editExamContext && (
        <CreateExamModal
          isOpen={!!editExamContext}
          onClose={() => setEditExamContext(null)}
          onExamCreated={async () => {
            await loadCourses()
            if (editExamContext?.courseId) await loadLessonExamMeta(editExamContext.courseId)
            setEditExamContext(null)
          }}
          initialExam={editExamContext}
          readOnly={!!editExamContext?.readOnly}
          coursesForDefault={courses as any}
        />
      )}

      {/* 发布课程模态框 */}
      {showPublishModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg max-w-6xl w-full max-h-[92vh] overflow-y-auto">
            <div className="p-6">
              <div className="flex justify-between items-center mb-4">
                <div>
                  <h2 className="text-lg font-semibold">发布课程</h2>
                  <p className="text-gray-600 text-sm mt-1">
                    课程: {courses.find(c => c.id.toString() === currentCourseId)?.title}
                  </p>
                </div>
                <Button variant="ghost" size="icon" onClick={handleCancelPublish}>
                  <span className="text-xl">×</span>
                </Button>
              </div>
              
              <div className="space-y-6">
                {/* 员工选择 */}
                <EmployeeSelector
                  selectedEmployees={publishData.selectedEmployees}
                  onSelectionChange={(employeeIds) => setPublishData({...publishData, selectedEmployees: employeeIds})}
                  title="选择学习人员"
                />
                
                {/* 发布消息 */}
                <div className="space-y-2">
                  <Label htmlFor="publish-message">发布消息（可选）</Label>
                  <Textarea
                    id="publish-message"
                    placeholder="为员工发送一条发布消息..."
                    value={publishData.publishMessage}
                    onChange={(e) => setPublishData({...publishData, publishMessage: e.target.value})}
                    rows={3}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="publish-scheduled-at">发布时间（可选）</Label>
                  <Input
                    id="publish-scheduled-at"
                    type="datetime-local"
                    value={publishData.scheduledPublishAt}
                    onChange={(e) => setPublishData({ ...publishData, scheduledPublishAt: e.target.value })}
                  />
                  <p className="text-xs text-gray-500">不填则立即发布；填写则到点自动发布。</p>
                </div>
                
                {/* 发布信息预览 / 发布中状态 */}
                <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 text-blue-900">
                  <h4 className="font-medium mb-2">发布信息预览</h4>
                  <div className="space-y-1 text-sm text-blue-800">
                    {publishInProgress ? (
                      <>
                        <div className="flex items-center gap-2 font-medium">
                          <div className="h-4 w-4 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
                          发布中，正在转换课件为 PDF 并写入数据库，请稍候…
                        </div>
                        <div className="text-blue-700 mt-1">完成后员工学习时将直接加载 PDF，首次打开即可快速显示。</div>
                      </>
                    ) : (
                      <>
                        <div>发布状态: {publishData.scheduledPublishAt ? '定时发布' : '即将发布'}</div>
                        <div>选择人员: {publishData.selectedEmployees.length} 人</div>
                        <div>
                          发布时间: {publishData.scheduledPublishAt || '立即'}
                        </div>
                      </>
                    )}
                  </div>
                </div>
                
                {/* 底部操作按钮 */}
                <div className="flex gap-3">
                  <Button 
                    className="flex-1 bg-blue-600 hover:bg-blue-700 text-white"
                    onClick={handleConfirmPublish}
                    disabled={publishData.selectedEmployees.length === 0 || publishInProgress}
                  >
                    {publishInProgress ? (
                      <>
                        <div className="h-4 w-4 border-2 border-white border-t-transparent rounded-full animate-spin mr-2" />
                        发布中…
                      </>
                    ) : (
                      <>
                        <Send className="h-4 w-4 mr-2" />
                        确认发布给 {publishData.selectedEmployees.length} 名员工
                      </>
                    )}
                  </Button>
                  <Button variant="outline" className="flex-1" onClick={handleCancelPublish} disabled={publishInProgress}>
                    取消
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 管理参加人员模态框 */}
      {showManageEmployeesModal && manageEmployeesCourseId && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg max-w-6xl w-full max-h-[92vh] overflow-y-auto">
            <div className="p-6">
              <div className="flex justify-between items-center mb-4">
                <div>
                  <h2 className="text-lg font-semibold">管理参加人员</h2>
                  <p className="text-gray-600 text-sm mt-1">
                    课程: {courses.find(c => String(c.id) === manageEmployeesCourseId)?.title}
                  </p>
                </div>
                <Button variant="ghost" size="icon" onClick={() => setShowManageEmployeesModal(false)}>
                  <span className="text-xl">×</span>
                </Button>
              </div>
              <div className="space-y-4">
                <EmployeeSelector
                  selectedEmployees={manageEmployeesSelection}
                  onSelectionChange={setManageEmployeesSelection}
                  title="选择可学习人员"
                />
                <div className="flex gap-3">
                  <Button
                    className="flex-1 bg-indigo-600 hover:bg-indigo-700 text-white"
                    onClick={handleSaveManageEmployees}
                    disabled={manageEmployeesSaving}
                  >
                    {manageEmployeesSaving ? '保存中...' : `保存 (${manageEmployeesSelection.length} 人)`}
                  </Button>
                  <Button variant="outline" className="flex-1" onClick={() => setShowManageEmployeesModal(false)} disabled={manageEmployeesSaving}>
                    取消
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 课程学习与考试完成情况统计 */}
      {showCourseStatsModal && statsCourseId && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg max-w-5xl w-full max-h-[90vh] overflow-y-auto">
            <div className="p-6 border-b flex items-center justify-between">
              <div>
                <h2 className="text-xl font-semibold">课程学习与考试完成情况</h2>
                <p className="text-gray-600 text-sm mt-1">
                  课程：{courses.find(c => c.id === statsCourseId)?.title}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Button variant="outline" size="sm" onClick={() => setCourseStatsExportOpen(prev => !prev)}>
                    <Download className="h-4 w-4 mr-1" />
                    导出
                  </Button>
                  {courseStatsExportOpen && (
                    <div className="absolute right-0 top-full mt-1 py-1 bg-white border rounded-md shadow-lg z-10 min-w-[140px]">
                      <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100" onClick={() => { handleCourseStatsExport('all'); setCourseStatsExportOpen(false) }}>全部历史记录</button>
                      <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100" onClick={() => { handleCourseStatsExport('latest'); setCourseStatsExportOpen(false) }}>最近一次</button>
                      <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100" onClick={() => { handleCourseStatsExport('best'); setCourseStatsExportOpen(false) }}>最高分</button>
                    </div>
                  )}
                </div>
                <Button variant="ghost" size="icon" onClick={() => { setShowCourseStatsModal(false); setCourseStatsExportOpen(false) }}>
                  <span className="text-xl">×</span>
                </Button>
              </div>
            </div>
            <div className="p-6 space-y-4">
              {(() => {
                const course = courses.find(c => c.id === statsCourseId)
                if (!course) {
                  return <p className="text-sm text-gray-600">未找到课程信息。</p>
                }
                if (statsCourseExamsLoading) {
                  return <p className="text-sm text-gray-600">加载考试列表中...</p>
                }
                const employees = allUsers.filter(u => course.assignedEmployees.includes(u.id))
                const exams = statsCourseExams ?? []

                const lessonProgressByUser = statsCourseLearningProgressByUser

                if (employees.length === 0) {
                  return <p className="text-sm text-gray-600">该课程尚未发布给任何员工。</p>
                }

                return (
                  <div className="space-y-4">
                    <p className="text-xs text-gray-500">
                      说明：绿色表示该课时学习完成且对应考试通过；黄色表示已学习但考试未通过或未参加；灰色表示尚未开始。
                    </p>
                    <div className="overflow-x-auto">
                      <table className="min-w-[900px] text-xs border">
                        <thead>
                          <tr className="bg-gray-50">
                            <th className="border px-2 py-1 text-left">员工</th>
                            {course.lessons.map((lesson, idx) => (
                              <th key={lesson.id} className="border px-2 py-1 text-center">
                                第 {idx + 1} 课<br />{lesson.title}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {employees.map(emp => (
                            <tr key={emp.id}>
                              <td className="border px-2 py-1 whitespace-nowrap">
                                <div className="font-medium text-gray-900">{emp.name}</div>
                                <div className="text-gray-500">{emp.email}</div>
                              </td>
                              {course.lessons.map(lesson => {
                                const completedSet = lessonProgressByUser[emp.id] || new Set<string>()
                                const learned = completedSet.has(lesson.id)
                                const examForLesson = exams.find(e => e.lessonId === lesson.id)
                                let cellClass = 'bg-gray-50 text-gray-700'
                                let label = learned ? '已学习' : '未开始'
                                let examLabel = '无考试'
                                if (examForLesson) {
                                  const latestResult = statsCourseLatestResultByExamUser[`${String(examForLesson.id)}_${String(emp.id)}`]
                                  if (latestResult) {
                                    examLabel = `${latestResult.score}/${latestResult.totalScore} 分 ` + (latestResult.passed ? '（合格）' : '（未合格）')
                                    if (latestResult.passed && learned) {
                                      cellClass = 'bg-green-50 text-green-800'
                                      label = '学习+考试合格'
                                    } else if (learned) {
                                      cellClass = 'bg-yellow-50 text-yellow-800'
                                      label = '已学习'
                                    }
                                  } else if (learned) {
                                    cellClass = 'bg-yellow-50 text-yellow-800'
                                    examLabel = '未参加考试'
                                  } else {
                                    examLabel = '未参加考试'
                                  }
                                } else if (learned) {
                                  cellClass = 'bg-green-50 text-green-800'
                                  label = '学习完成'
                                }
                                return (
                                  <td key={lesson.id} className={`border px-2 py-1 align-top ${cellClass}`}>
                                    <div className="font-medium">{label}</div>
                                    <div className="text-[11px]">{examLabel}</div>
                                  </td>
                                )
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )
              })()}
            </div>
          </div>
        </div>
      )}

      {showLessonKnowledgePicker && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg w-full max-w-2xl max-h-[80vh] overflow-hidden flex flex-col">
            <div className="p-4 border-b flex items-center justify-between">
              <h3 className="font-semibold">从知识库选择课时文件（单选）</h3>
              <Button variant="ghost" size="icon" onClick={() => setShowLessonKnowledgePicker(false)}><X className="h-4 w-4" /></Button>
            </div>
            <div className="p-4 overflow-y-auto space-y-2">
              {knowledgeAssets.map((a: any) => (
                <div key={a.id} className="border rounded-lg p-3 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate" title={a.name}>{a.name}</p>
                    <p className="text-xs text-gray-500">{a.type}</p>
                  </div>
                  <Button
                    size="sm"
                    onClick={() => {
                      const f = {
                        id: `kb-${a.id}`,
                        name: a.name,
                        type: getFileType(a.name),
                        url: a.url,
                        size: a.size,
                        createdAt: new Date(),
                        ...(a.previewPath ? { previewPath: a.previewPath } : {}),
                        ...(a.localCachePath ? { localCachePath: a.localCachePath } : {}),
                        ...(a.ossObjectKey ? { ossObjectKey: a.ossObjectKey } : {}),
                        ...(a.ossBucketName ? { ossBucketName: a.ossBucketName } : {}),
                        ...(a.ossRegion ? { ossRegion: a.ossRegion } : {}),
                      }
                      setNewLesson(prev => ({ ...prev, files: [f] }))
                      setShowLessonKnowledgePicker(false)
                    }}
                  >
                    选择
                  </Button>
                </div>
              ))}
              {knowledgeAssets.length === 0 && <p className="text-sm text-gray-500">暂无素材</p>}
            </div>
          </div>
        </div>
      )}

      {showExamKnowledgePicker && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg w-full max-w-3xl max-h-[80vh] overflow-hidden flex flex-col">
            <div className="p-4 border-b flex items-center justify-between">
              <h3 className="font-semibold">选择考试参考素材（多选）</h3>
              <Button variant="ghost" size="icon" onClick={() => setShowExamKnowledgePicker(false)}><X className="h-4 w-4" /></Button>
            </div>
            <div className="p-4 overflow-y-auto space-y-2">
              {knowledgeAssets.map((a: any) => {
                const checked = selectedExamKnowledgeAssetIds.has(String(a.id))
                return (
                  <label key={a.id} className="border rounded-lg p-3 flex items-center justify-between gap-2 cursor-pointer">
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate" title={a.name}>{a.name}</p>
                      <p className="text-xs text-gray-500">{a.type}</p>
                    </div>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        setSelectedExamKnowledgeAssetIds(prev => {
                          const n = new Set(prev)
                          if (e.target.checked) n.add(String(a.id))
                          else n.delete(String(a.id))
                          return n
                        })
                      }}
                    />
                  </label>
                )
              })}
              {knowledgeAssets.length === 0 && <p className="text-sm text-gray-500">暂无素材</p>}
            </div>
            <div className="p-3 border-t flex justify-end">
              <Button onClick={() => {
                const toAdd = knowledgeAssets.filter((a: any) => selectedExamKnowledgeAssetIds.has(String(a.id))).map((a: any) => ({ type: 'knowledge' as const, asset: { id: String(a.id), name: a.name, url: a.url, ...a } }))
                setLessonExamFileList(prev => [...prev, ...toAdd])
                setSelectedExamKnowledgeAssetIds(new Set())
                setShowExamKnowledgePicker(false)
              }}>确定</Button>
            </div>
          </div>
        </div>
      )}

      {/* 课程评论查看（管理员） */}
      {showCommentsModal && commentsCourseId && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg max-w-2xl w-full max-h-[85vh] overflow-hidden flex flex-col">
            <div className="p-4 border-b flex items-center justify-between shrink-0">
              <h2 className="text-lg font-semibold">
                课程评论 — {courses.find(c => c.id === commentsCourseId)?.title}
              </h2>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={async () => {
                    try {
                      await exportCourseCommentsApi(parseInt(commentsCourseId))
                    } catch (e: any) {
                      alert(e?.message || '导出失败')
                    }
                  }}
                >
                  <Download className="h-4 w-4 mr-1" /> 导出评论
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={async () => {
                    try {
                      await exportCourseLessonReactionsApi(parseInt(commentsCourseId))
                    } catch (e: any) {
                      alert(e?.message || '导出失败')
                    }
                  }}
                >
                  <Download className="h-4 w-4 mr-1" /> 导出课时评价
                </Button>
                <Button variant="ghost" size="icon" onClick={() => { setShowCommentsModal(false); setCommentsCourseId(null) }}>
                  <X className="h-5 w-5" />
                </Button>
              </div>
            </div>
            <div className="p-4 overflow-y-auto flex-1 min-h-0 space-y-6">
              <div>
                <h3 className="font-medium text-gray-900 mb-2">课程评论</h3>
                {commentsLoading ? (
                  <p className="text-sm text-gray-500">加载中...</p>
                ) : commentsList.length === 0 ? (
                  <p className="text-sm text-gray-500">暂无评论</p>
                ) : (
                  <ul className="space-y-3">
                    {commentsList.map((c: any) => (
                      <li key={c.id} className="bg-gray-50 rounded-lg p-3 border border-gray-100">
                        <div className="flex justify-between items-start text-sm">
                          <span className="font-medium text-gray-900">{c.userName || '用户'}</span>
                          <span className="text-xs text-gray-500">{c.createdAt ? new Date(c.createdAt).toLocaleString() : ''}</span>
                        </div>
                        <p className="text-gray-700 mt-1 whitespace-pre-wrap">{c.content}</p>
                        <div className="flex items-center gap-4 mt-2 text-xs text-gray-500">
                          <span>👍 {c.likeCount ?? 0}</span>
                          <span>👎 {c.dislikeCount ?? 0}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="border-t pt-4">
                <h3 className="font-medium text-gray-900 mb-2">课时评价（点赞/点踩）</h3>
                {lessonReactionsLoading ? (
                  <p className="text-sm text-gray-500">加载中...</p>
                ) : lessonReactionsList.length === 0 ? (
                  <p className="text-sm text-gray-500">暂无课时评价数据</p>
                ) : (
                  <div className="border rounded-lg overflow-hidden">
                    <table className="w-full text-sm">
                      <thead className="bg-gray-50">
                        <tr>
                          <th className="text-left px-3 py-2 font-medium text-gray-700">课时</th>
                          <th className="text-right px-3 py-2 font-medium text-gray-700">👍 点赞</th>
                          <th className="text-right px-3 py-2 font-medium text-gray-700">👎 点踩</th>
                        </tr>
                      </thead>
                      <tbody>
                        {lessonReactionsList.map((r: any) => (
                          <tr key={r.lessonId} className="border-t border-gray-100">
                            <td className="px-3 py-2 text-gray-900">{r.lessonTitle || r.lessonId}</td>
                            <td className="px-3 py-2 text-right">{r.likeCount ?? 0}</td>
                            <td className="px-3 py-2 text-right">{r.dislikeCount ?? 0}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      {sharingFolder && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-lg shadow-xl">
            <div className="px-4 py-3 border-b flex items-center justify-between">
              <h3 className="text-base font-semibold">分享分类：{sharingFolder.name}</h3>
              <button type="button" className="text-gray-500 hover:text-gray-700" onClick={() => setSharingFolder(null)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 space-y-2 max-h-[50vh] overflow-y-auto">
              {allUsers.filter(u => u.role === 'sub_admin').map(u => (
                <label key={u.id} className="flex items-center justify-between text-sm border rounded px-3 py-2">
                  <span>{u.name}（{u.email}）</span>
                  <input
                    type="checkbox"
                    checked={shareTargetIds.has(String(u.id))}
                    onChange={() => {
                      setShareTargetIds(prev => {
                        const n = new Set(prev)
                        const id = String(u.id)
                        if (n.has(id)) n.delete(id)
                        else n.add(id)
                        return n
                      })
                    }}
                  />
                </label>
              ))}
            </div>
            <div className="px-4 py-3 border-t flex justify-end gap-2">
              <Button variant="outline" onClick={() => setSharingFolder(null)}>取消</Button>
              <Button
                className="bg-indigo-600 hover:bg-indigo-700 text-white"
                onClick={async () => {
                  try {
                    await shareCourseFolderApi(Number(sharingFolder.id), Array.from(shareTargetIds))
                    setSharingFolder(null)
                    await loadCourseFolders()
                  } catch (e: any) {
                    alert(e?.message || '保存分享失败')
                  }
                }}
              >
                保存分享
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
