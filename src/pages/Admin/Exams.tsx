import { useState, useEffect, Fragment } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Edit, Trash2, Eye, X, Send, Users, ChevronRight, ChevronDown, FolderOpen, MoreVertical, Download } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { dataService } from '@/services/dataService'
import { authApi } from '@/services/authApi'
import { getCourses as getCoursesApi, getExamFolders, createExamFolder, deleteExamFolder, shareExamFolder } from '@/services/courseApi'
import { Question } from '@/types/exam'
import { Folder } from '@/types/folder'
import CreateExamModal from '@/components/CreateExamModal'
import EmployeeSelector from '@/components/EmployeeSelector'
import { useAuthStore } from '@/store/authStore'
import { downloadCsvGbk } from '@/utils/csvGbk'
import type { Course } from '@/types/course'

const EXAMS_SELECTED_FOLDER_KEY = 'admin_exams_selected_folder_id'

function buildFolderTree(folders: Folder[]) {
  const root = folders.filter(f => !f.parentId)
  const getChildren = (id: string) => folders.filter(f => f.parentId === id)
  return { root, getChildren }
}

export default function ExamManagement() {
  const { user } = useAuthStore()
  const [exams, setExams] = useState<any[]>([])
  const [examFolders, setExamFolders] = useState<Folder[]>([])
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(() => {
    try {
      const v = sessionStorage.getItem(EXAMS_SELECTED_FOLDER_KEY)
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
  const [loading, setLoading] = useState(true)
  /** 与课程 API 对齐，供考试列表与创建考试选课程使用，避免与数据库脱节 */
  const [coursesForExams, setCoursesForExams] = useState<Course[]>([])
  /** 子管理员专用：只显示有权操作的分类（主管理员不显示此选项） */
  const [showOnlyOperableFolders, setShowOnlyOperableFolders] = useState(false)
  /** 多选：分类 / 考试，用于批量删除；仅在此模式下显示复选框 */
  const [folderBatchMode, setFolderBatchMode] = useState(false)
  const [examBatchMode, setExamBatchMode] = useState(false)
  const [selectedFolderIds, setSelectedFolderIds] = useState<Set<string>>(() => new Set())
  const [selectedExamIds, setSelectedExamIds] = useState<Set<string>>(() => new Set())

  useEffect(() => {
    authApi.getUsers().then(setAllUsers).catch(() => setAllUsers([]))
  }, [])
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [editExamContext, setEditExamContext] = useState<{ examId: string; courseId: string } | null>(null)

  useEffect(() => {
    loadExamFolders()
  }, [user])

  useEffect(() => {
    loadExams()
  }, [user, examFolders])

  const loadExamFolders = async () => {
    try {
      const list = await getExamFolders()
      setExamFolders(list)
      if (selectedFolderId !== null && !list.some(f => String(f.id) === String(selectedFolderId))) {
        setSelectedFolderId(null)
      }
    } catch (err: any) {
      console.error('加载考试分类失败:', err)
      setExamFolders([])
    }
  }

  const loadExams = async () => {
    setLoading(true)
    try {
      const courses = await getCoursesApi()
      setCoursesForExams(courses)
      const allExams: any[] = []
      for (const course of courses) {
        const courseIdStr = String(course.id)
        if (!dataService.isDbId(courseIdStr)) continue
        const courseExams = await dataService.getExamsAsync(courseIdStr, 'standalone')
        courseExams
          .filter((exam: any) => (exam.examKind || 'exam') !== 'question_bank')
          .forEach((exam: any) => {
          allExams.push({
            ...exam,
            courseId: course.id,
            courseTitle: course.title
          })
          })
      }

      const visibleExams = user?.role === 'sub_admin'
        ? allExams.filter((exam: any) => {
          const folder = examFolders.find(f => String(f.id) === String(exam.folderId ?? ''))
          return !!folder && canViewFolder(folder)
        })
        : allExams
      setExams(visibleExams)
      const resultEntries = await Promise.all(
        visibleExams.map(async (exam: any) => [String(exam.id), await dataService.getExamResultsByExamAsync(String(exam.id))] as const)
      )
      setExamResultsByExam(Object.fromEntries(resultEntries))
    } catch (error) {
      console.error('加载考试失败:', error)
      setExamResultsByExam({})
    } finally {
      setLoading(false)
    }
  }

  const selectedFolder = selectedFolderId ? examFolders.find(f => String(f.id) === String(selectedFolderId)) : null
  useEffect(() => {
    try {
      sessionStorage.setItem(EXAMS_SELECTED_FOLDER_KEY, selectedFolderId ?? '__ROOT__')
    } catch {
      // ignore
    }
  }, [selectedFolderId])

  const canViewFolder = (folder: Folder) => {
    if (!user) return false
    if (user.role === 'admin') return true
    if (String(folder.ownerId) === String(user.id)) return true
    return (folder.sharedWithIds || []).map(String).includes(String(user.id))
  }
  const canOperateFolder = (folder: Folder) => canViewFolder(folder)
  const canOperateSelectedFolder = !selectedFolderId || !user ? false : (!!selectedFolder && canOperateFolder(selectedFolder))

  const examsInFolder = (() => {
    if (user?.role === 'sub_admin' && selectedFolderId && selectedFolder && !canViewFolder(selectedFolder)) return []
    return exams.filter(e => String(e.folderId ?? '') === String(selectedFolderId ?? ''))
  })()

  const toggleExpand = (id: string) => {
    setExpandedFolderIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleAddExamFolder = async (parentId: string | null) => {
    const name = newFolderName.trim()
    if (!name || !user) return
    try {
      await createExamFolder({ name, parentId, ownerId: user.id })
      setNewFolderName('')
      setNewFolderParentId(undefined)
      setFolderMenuOpen(null)
      await loadExamFolders()
      if (parentId) setExpandedFolderIds(prev => new Set(prev).add(parentId))
    } catch (err: any) {
      alert(err?.message || '创建考试分类失败')
    }
  }

  const isExamFolderEmpty = (id: string) => {
    const children = examFolders.filter(f => f.parentId === id)
    const examsInThisFolder = exams.filter(e => String(e.folderId ?? '') === String(id))
    return children.length === 0 && examsInThisFolder.length === 0
  }

  const handleDeleteExamFolder = async (id: string) => {
    const folder = examFolders.find(f => f.id === id)
    if (!folder) return
    if (user?.role === 'sub_admin' && !canOperateFolder(folder)) return
    try {
      await deleteExamFolder(Number(id))
      await loadExamFolders()
      await loadExams()
      setSelectedFolderIds(prev => { const n = new Set(prev); n.delete(id); return n })
      if (selectedFolderId === id) setSelectedFolderId(null)
    } catch (err: any) {
      alert(err?.message || '删除失败')
    }
  }

  const handleBatchDeleteExamFolders = async () => {
    const ids = Array.from(selectedFolderIds)
    if (ids.length === 0) return
    const nonEmpty = ids.filter(id => !isExamFolderEmpty(id))
    if (nonEmpty.length > 0) {
      alert(`所选分类中有 ${nonEmpty.length} 个非空，无法删除。请先清空或取消勾选。`)
      return
    }
    if (!confirm(`确定要删除选中的 ${ids.length} 个分类吗？`)) return
    const toDelete = ids.filter(id => {
      const folder = examFolders.find(f => f.id === id)
      return !!(folder && canOperateFolder(folder))
    })
    for (const id of toDelete) {
      try {
        await deleteExamFolder(Number(id))
      } catch (err: any) {
        alert(`删除分类 ${id} 失败：${err?.message || '未知错误'}`)
      }
    }
    setSelectedFolderIds(new Set())
    setFolderBatchMode(false)
    await loadExamFolders()
    await loadExams()
    if (ids.includes(selectedFolderId ?? '')) setSelectedFolderId(null)
  }

  const handleBatchDeleteExams = async () => {
    const ids = Array.from(selectedExamIds)
    if (ids.length === 0) return
    if (!confirm(`确定要删除选中的 ${ids.length} 场考试吗？`)) return
    for (const examId of ids) {
      const exam = exams.find((e: any) => e.id === examId)
      const courseId = exam?.courseId
      if (courseId) {
        try {
          await dataService.deleteExam(String(courseId), examId)
        } catch (_) {}
      }
    }
    setSelectedExamIds(new Set())
    setExamBatchMode(false)
    loadExams()
  }

  const handleCreateExam = () => {
    if (selectedFolderId === null) {
      alert('只有在子目录中可以新建考试')
      return
    }
    if (!canOperateSelectedFolder) {
      alert('无权限操作')
      return
    }
    setEditExamContext(null)
    setShowCreateModal(true)
  }

  const handleExamCreated = () => {
    loadExams() // 重新加载考试列表
  }

  const [showPublishModal, setShowPublishModal] = useState(false)
  const [currentExamId, setCurrentExamId] = useState<string | null>(null)
  const [publishData, setPublishData] = useState({
    selectedEmployees: [] as string[],
    publishMessage: '',
    scheduledPublishAt: '',
  })
  const [showViewQuestionsModal, setShowViewQuestionsModal] = useState(false)
  const [currentExamQuestions, setCurrentExamQuestions] = useState<Question[]>([])
  const [viewQuestionTypeTab, setViewQuestionTypeTab] = useState<'all' | 'single' | 'multiple' | 'true_false'>('all')
  const [showManageEmployeesModal, setShowManageEmployeesModal] = useState(false)
  const [manageEmployeesExamId, setManageEmployeesExamId] = useState<string | null>(null)
  const [manageEmployeesSelection, setManageEmployeesSelection] = useState<string[]>([])
  const [manageEmployeesSaving, setManageEmployeesSaving] = useState(false)
  const [showExamStatsModal, setShowExamStatsModal] = useState(false)
  const [expandedStatsUserId, setExpandedStatsUserId] = useState<string | null>(null)
  const [examStatsExportOpen, setExamStatsExportOpen] = useState(false)
  const [examResultsByExam, setExamResultsByExam] = useState<Record<string, any[]>>({})

  const formatDurationForExport = (seconds: number | undefined) => {
    if (seconds == null || seconds < 0) return '-'
    const m = Math.floor(seconds / 60)
    const s = seconds % 60
    return `${m}分${s}秒`
  }

  const handleExamStatsExport = async (mode: 'all' | 'latest' | 'best') => {
    if (!currentExamId) return
    const examMeta = exams.find((e: any) => e.id === currentExamId)
    if (!examMeta) return
    const assignedUsers = allUsers.filter((u: { id: string }) => examMeta.assignedEmployees?.includes(u.id))
    const examTitle = exams.find(e => e.id === currentExamId)?.title || examMeta.title || ''

    type Attempt = { userId: string; userName: string; userEmail: string; score: number; totalScore: number; passed: boolean; completedAt: Date; timeTakenSeconds?: number }
    const rows: Attempt[] = []
    const allResults = examResultsByExam[String(currentExamId)] || await dataService.getExamResultsByExamAsync(String(currentExamId))
    assignedUsers.forEach((u: { id: string; name: string; email: string }) => {
      const attempts = allResults
        .filter((r: { userId: string }) => String(r.userId) === String(u.id))
        .filter((r: { examId: string }) => r.examId === currentExamId)
        .sort((a: { completedAt: Date }, b: { completedAt: Date }) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime())
      if (mode === 'all') {
        attempts.forEach((a: any) => {
          rows.push({
            userId: u.id,
            userName: u.name,
            userEmail: u.email || '',
            score: a.score,
            totalScore: a.totalScore,
            passed: a.passed,
            completedAt: a.completedAt,
            timeTakenSeconds: a.timeTakenSeconds
          })
        })
        if (attempts.length === 0) rows.push({ userId: u.id, userName: u.name, userEmail: u.email || '', score: 0, totalScore: examMeta.passScore ?? 0, passed: false, completedAt: new Date(0), timeTakenSeconds: undefined })
      } else if (mode === 'latest') {
        const a = attempts[0]
        if (a) rows.push({ userId: u.id, userName: u.name, userEmail: u.email || '', score: a.score, totalScore: a.totalScore, passed: a.passed, completedAt: a.completedAt, timeTakenSeconds: a.timeTakenSeconds })
        else rows.push({ userId: u.id, userName: u.name, userEmail: u.email || '', score: 0, totalScore: examMeta.passScore ?? 0, passed: false, completedAt: new Date(0), timeTakenSeconds: undefined })
      } else {
        const best = attempts.length ? attempts.reduce((prev: any, cur: any) => (cur.score > prev.score ? cur : prev)) : null
        if (best) rows.push({ userId: u.id, userName: u.name, userEmail: u.email || '', score: best.score, totalScore: best.totalScore, passed: best.passed, completedAt: best.completedAt, timeTakenSeconds: best.timeTakenSeconds })
        else rows.push({ userId: u.id, userName: u.name, userEmail: u.email || '', score: 0, totalScore: examMeta.passScore ?? 0, passed: false, completedAt: new Date(0), timeTakenSeconds: undefined })
      }
    })

    const header = ['员工姓名', '员工邮箱', '得分', '总分', '是否通过', '用时', '完成时间']
    const escape = (v: string | number) => {
      const s = String(v)
      return /[,"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    }
    const csvRows = [header.map(escape).join(',')]
    rows.forEach(r => {
      csvRows.push([
        escape(r.userName),
        escape(r.userEmail),
        r.score,
        r.totalScore,
        r.passed ? '通过' : '未通过',
        formatDurationForExport(r.timeTakenSeconds),
        r.completedAt && new Date(r.completedAt).getTime() ? new Date(r.completedAt).toLocaleString('zh-CN') : '-'
      ].map(escape).join(','))
    })
    const name = `考试完成情况_${examTitle}_${mode === 'all' ? '全部历史' : mode === 'latest' ? '最近一次' : '最高分'}_${new Date().toISOString().slice(0, 10)}.csv`
    downloadCsvGbk(name, csvRows.join('\n'))
  }

  const [examCardMenuOpen, setExamCardMenuOpen] = useState<string | null>(null)

  const handleEditExam = (examId: string) => {
    const exam = exams.find((e: any) => e.id === examId)
    const courseId = exam?.courseId ?? ''
    if (!courseId) return
    setEditExamContext({ examId, courseId: String(courseId) })
    setShowCreateModal(true)
  }

  const handlePublishExam = (examId: string) => {
    setCurrentExamId(examId)
    setShowPublishModal(true)
    // 重置发布数据
    setPublishData({
      selectedEmployees: [],
      publishMessage: '',
      scheduledPublishAt: '',
    })
  }

  const handleUnpublishExam = async (examId: string) => {
    const exam = exams.find((e: any) => e.id === examId)
    const courseId = exam?.courseId
    if (!courseId) return
    try {
      const updated = await dataService.updateExam(String(courseId), examId, {
        published: false,
        publishedAt: undefined,
        assignedEmployees: []
      })
      if (updated) {
        alert('考试已取消发布')
        loadExams()
      } else {
        alert('取消发布失败，请重试')
      }
    } catch (error) {
      console.error('取消发布考试失败:', error)
      alert('取消发布失败，请重试')
    }
  }

  const handleConfirmPublish = async () => {
    if (publishData.selectedEmployees.length === 0) {
      alert('请选择要发布的员工')
      return
    }
    if (!currentExamId) return
    const exam = exams.find((e: any) => e.id === currentExamId)
    const courseId = exam?.courseId
    if (!courseId) return
    try {
      const updated = await dataService.updateExam(String(courseId), currentExamId, {
        published: !publishData.scheduledPublishAt,
        publishedAt: publishData.scheduledPublishAt ? undefined : new Date(),
        scheduledPublishAt: publishData.scheduledPublishAt ? new Date(publishData.scheduledPublishAt).toISOString() : undefined,
        assignedEmployees: publishData.selectedEmployees
      })
      if (updated) {
        setShowPublishModal(false)
        loadExams()
      } else {
        alert('发布失败，请重试')
      }
    } catch (error) {
      console.error('发布考试失败:', error)
      alert('发布失败，请重试')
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

  const handleManageEmployees = (examId: string) => {
    const exam = exams.find((e: any) => e.id === examId)
    if (!exam) return
    setManageEmployeesExamId(examId)
    setManageEmployeesSelection([...(exam.assignedEmployees || [])])
    setShowManageEmployeesModal(true)
  }

  const handleSaveManageEmployees = async () => {
    if (!manageEmployeesExamId) return
    const exam = exams.find((e: any) => e.id === manageEmployeesExamId)
    const courseId = exam?.courseId
    if (!courseId) return
    setManageEmployeesSaving(true)
    try {
      await dataService.updateExam(String(courseId), manageEmployeesExamId, {
        assignedEmployees: manageEmployeesSelection,
      })
      await loadExams()
      setShowManageEmployeesModal(false)
      alert('参加人员已更新')
    } catch (e: any) {
      alert(e?.message || '保存失败')
    } finally {
      setManageEmployeesSaving(false)
    }
  }

  const handleViewQuestions = async (examId: string) => {
    try {
      const questions = await dataService.getQuestionsAsync(examId)
      setCurrentExamQuestions(questions)
      setCurrentExamId(examId)
      setViewQuestionTypeTab('all')
      setShowViewQuestionsModal(true)
    } catch (error) {
      console.error('查看考试题目失败:', error)
      alert('查看考试题目失败')
    }
  }

  const handleViewResults = (examId: string) => {
    setCurrentExamId(examId)
    setShowExamStatsModal(true)
  }

  const handleDeleteExam = async (examId: string) => {
    if (!confirm('确定要删除这个考试吗？')) return
    const exam = exams.find((e: any) => e.id === examId)
    const courseIdToDeleteFrom = exam?.courseId
    if (!courseIdToDeleteFrom) return
    try {
      const success = await dataService.deleteExam(String(courseIdToDeleteFrom), examId)
      if (success) {
        loadExams()
      } else {
        alert('删除考试失败，请重试')
      }
    } catch (error) {
      console.error('删除考试失败:', error)
      alert('删除考试失败，请重试')
    }
  }

  const { root: rootFolders, getChildren } = buildFolderTree(examFolders)

  const rootFoldersToShow = user?.role === 'sub_admin' && showOnlyOperableFolders
    ? rootFolders.filter(canViewFolder)
    : rootFolders
  const getChildrenToShow = (parentId: string) => {
    const children = getChildren(parentId)
    if (user?.role !== 'sub_admin' || !showOnlyOperableFolders) return children
    return children.filter(canViewFolder)
  }

  const collectAllOperableExamFolderIds = (): string[] => {
    const ids: string[] = []
    const visit = (list: Folder[]) => {
      list.forEach(f => {
        if (canOperateFolder(f)) ids.push(f.id)
        visit(getChildrenToShow(f.id))
      })
    }
    visit(rootFoldersToShow)
    return ids
  }

  const renderFolderMenu = (id: string | 'root') => {
    if (folderMenuOpen !== id) return null
    const isRoot = id === 'root'
    const folder = isRoot ? null : examFolders.find(f => f.id === id)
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
                  const f = examFolders.find(x => x.id === selectedFolderId)
                  if (f && !canViewFolder(f)) setSelectedFolderId(null)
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
              const currentFolder = examFolders.find(f => String(f.id) === String(id))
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
            onClick={() => { setFolderMenuOpen(null); handleDeleteExamFolder(id) }}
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
              onChange={() => {}}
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
                setFolderMenuOpen(prev => prev === folderId ? null : folderId)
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
              onKeyDown={e => e.key === 'Enter' && handleAddExamFolder(newFolderParentId)}
              className="h-8 text-sm"
            />
            <div className="flex gap-1">
              <Button size="sm" className="flex-1 h-7 text-xs" onClick={() => handleAddExamFolder(newFolderParentId)}>确定</Button>
              <Button size="sm" variant="outline" className="flex-1 h-7 text-xs" onClick={() => { setNewFolderParentId(undefined); setNewFolderName('') }}>取消</Button>
            </div>
          </div>
        )}
        {isExpanded && children.map((f: Folder) => renderFolderItem(f, depth + 1))}
      </div>
    )
  }

  if (loading) {
    return (
      <div className="text-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600 mx-auto"></div>
        <p className="text-gray-600 mt-4">加载考试中...</p>
      </div>
    )
  }

  return (
    <div className="flex flex-col flex-1 min-h-0 space-y-6">
      <div className="flex justify-between items-center shrink-0">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">考试管理</h1>
          <p className="text-gray-600 mt-1">创建和管理在线考试</p>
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
                  onKeyDown={e => e.key === 'Enter' && handleAddExamFolder(newFolderParentId)}
                  className="h-8 text-sm"
                />
                <div className="flex gap-1">
                  <Button size="sm" className="flex-1 h-7 text-xs" onClick={() => handleAddExamFolder(newFolderParentId)}>确定</Button>
                  <Button size="sm" variant="outline" className="flex-1 h-7 text-xs" onClick={() => { setNewFolderParentId(undefined); setNewFolderName('') }}>取消</Button>
                </div>
              </div>
            )}
          </div>
          {folderBatchMode && (
            <div className="px-2 pb-2 flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setSelectedFolderIds(new Set(collectAllOperableExamFolderIds()))}>
                全选
              </Button>
              <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => setSelectedFolderIds(new Set())}>取消全选</Button>
              {selectedFolderIds.size > 0 && (
                <Button variant="outline" size="sm" className="h-8 text-xs text-red-600 border-red-200 hover:bg-red-50" onClick={handleBatchDeleteExamFolders}>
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

        {/* 右侧考试列表 */}
        <div className="flex-1 min-w-0 flex flex-col">
          <div className="flex justify-between items-center mb-4 flex-wrap gap-2">
            <p className="text-gray-600 text-sm">
              {selectedFolderId === null ? '根目录' : examFolders.find(f => String(f.id) === String(selectedFolderId))?.name || '未命名'}
              {user?.role === 'sub_admin' && selectedFolder && !canViewFolder(selectedFolder)
                ? ' · 无权限查看'
                : ` · 共 ${examsInFolder.length} 个考试`}
            </p>
            <div className="flex items-center gap-2">
              {examBatchMode ? (
                <>
                  <Button variant="outline" size="sm" onClick={() => setSelectedExamIds(new Set(examsInFolder.map((e: any) => e.id)))}>
                    全选
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setSelectedExamIds(new Set())}>取消全选</Button>
                  {selectedExamIds.size > 0 && (
                    <Button variant="outline" size="sm" className="text-red-600 border-red-200 hover:bg-red-50" onClick={handleBatchDeleteExams}>
                      删除选中 ({selectedExamIds.size})
                    </Button>
                  )}
                  <Button variant="ghost" size="sm" onClick={() => { setExamBatchMode(false); setSelectedExamIds(new Set()) }}>取消</Button>
                </>
              ) : (
                <Button variant="outline" size="sm" onClick={() => setExamBatchMode(true)} disabled={!canOperateSelectedFolder}>
                  批量删除
                </Button>
              )}
              <div
                className={!canOperateSelectedFolder ? 'inline-block opacity-60 cursor-not-allowed' : ''}
                onClick={() => {
                  if (selectedFolderId === null) {
                    alert('只有在子目录中可以新建考试')
                    return
                  }
                  if (!canOperateSelectedFolder) {
                    alert('无权限操作')
                    return
                  }
                  handleCreateExam()
                }}
              >
                <Button
                  className="bg-indigo-600 hover:bg-indigo-700 text-white"
                  disabled={selectedFolderId === null || !canOperateSelectedFolder}
                >
                  创建新考试
                </Button>
              </div>
            </div>
          </div>

      {user?.role === 'sub_admin' && selectedFolderId && selectedFolder && !canViewFolder(selectedFolder) ? (
        <div className="flex items-center justify-center py-12 text-gray-500 bg-gray-50 rounded-lg border border-dashed">
          无权限查看该分类下的考试
        </div>
      ) : examsInFolder.length === 0 ? (
        <div className="text-center py-12">
          <p className="text-gray-600">该文件夹下暂无考试。请先创建考试或选择其他文件夹。</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {examsInFolder.map((exam) => (
            <Card key={exam.id} className="relative">
              {examBatchMode && canOperateSelectedFolder && (
                <div className="absolute left-3 top-3 z-10" onClick={e => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    checked={selectedExamIds.has(exam.id)}
                    onChange={() => {}}
                    onClick={e => { e.stopPropagation(); setSelectedExamIds(prev => { const n = new Set(prev); if (n.has(exam.id)) n.delete(exam.id); else n.add(exam.id); return n }) }}
                    className="h-4 w-4 rounded border-gray-300"
                  />
                </div>
              )}
              <CardHeader>
                <div className="flex justify-between items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <CardTitle>{exam.title}</CardTitle>
                    <CardDescription>{exam.courseTitle}</CardDescription>
                  </div>
                  <div className="relative shrink-0">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8"
                      onClick={(e) => {
                        e.stopPropagation()
                        setExamCardMenuOpen(prev => prev === exam.id ? null : exam.id)
                      }}
                    >
                      <MoreVertical className="h-4 w-4" />
                    </Button>
                    {examCardMenuOpen === exam.id && (
                      <>
                        <div className="fixed inset-0 z-10" onClick={() => setExamCardMenuOpen(null)} aria-hidden="true" />
                        <div className="absolute right-0 top-full mt-1 py-1 bg-white border border-gray-200 rounded-lg shadow-lg z-20 min-w-[120px]">
                          <button
                            type="button"
                            className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 flex items-center gap-2 rounded-t-lg"
                            onClick={() => { handleEditExam(exam.id); setExamCardMenuOpen(null) }}
                          >
                            <Edit className="h-4 w-4" /> 修改
                          </button>
                          <button
                            type="button"
                            className="w-full px-3 py-2 text-left text-sm text-red-600 hover:bg-red-50 flex items-center gap-2 rounded-b-lg"
                            onClick={() => { handleDeleteExam(exam.id); setExamCardMenuOpen(null) }}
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
                    <span className="text-gray-600">难度:</span>
                    <span className="font-medium">
                      {exam.difficulty === 'easy' ? '简单' : exam.difficulty === 'hard' ? '困难' : '中等'}
                    </span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-600">题目类型:</span>
                    <span className="font-medium">
                      单选 {exam.questionTypes.single} | 
                      多选 {exam.questionTypes.multiple} | 
                      判断 {exam.questionTypes.trueFalse}
                    </span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-600">创建时间:</span>
                    <span className="font-medium">{new Date(exam.createdAt).toLocaleDateString('zh-CN')}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-600">状态:</span>
                    <span className={exam.published ? 'text-green-600 font-medium' : 'text-yellow-600 font-medium'}>
                      {exam.published ? '已发布' : '草稿'}
                    </span>
                  </div>
                  {!!(exam as any).scheduledPublishAt && !exam.published && (
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-600">定时发布:</span>
                      <span className="text-indigo-600 font-medium">
                        {new Date((exam as any).scheduledPublishAt).toLocaleString('zh-CN', { hour12: false })}
                      </span>
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2 mt-4">
                    <Button variant="outline" size="sm" onClick={() => handleViewResults(exam.id)}>
                      <Users className="h-4 w-4 mr-1" />
                      查看完成情况
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => handleViewQuestions(exam.id)}>
                      <Eye className="h-4 w-4 mr-1" />
                      查看题目
                    </Button>
                    {!exam.published && (
                      <Button 
                        variant="outline" 
                        size="sm" 
                        className="text-blue-600 border-blue-600 hover:bg-blue-50"
                        onClick={() => handlePublishExam(exam.id)}
                      >
                        <Send className="h-4 w-4 mr-1" />
                        发布
                      </Button>
                    )}
                    {exam.published && (
                      <>
                        <Button 
                          variant="outline" 
                          size="sm" 
                          className="text-indigo-600 border-indigo-600 hover:bg-indigo-50"
                          onClick={() => handleManageEmployees(exam.id)}
                        >
                          <Users className="h-4 w-4 mr-1" />
                          管理人员 ({(exam.assignedEmployees || []).length})
                        </Button>
                        <Button 
                          variant="outline" 
                          size="sm" 
                          className="text-orange-600 border-orange-600 hover:bg-orange-50"
                          onClick={() => handleUnpublishExam(exam.id)}
                        >
                          <Send className="h-4 w-4 mr-1" />
                          取消发布
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
        </div>
      </div>

      {/* 创建考试弹窗 */}
      <CreateExamModal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        onExamCreated={handleExamCreated}
        initialExam={editExamContext}
        selectedFolderId={selectedFolderId}
        selectedFolderName={selectedFolderId !== null ? examFolders.find(f => String(f.id) === String(selectedFolderId))?.name : undefined}
        coursesForDefault={coursesForExams}
      />

      {/* 发布考试模态框 */}
      {showPublishModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg max-w-6xl w-full max-h-[92vh] overflow-y-auto">
            <div className="p-6">
              <div className="flex justify-between items-center mb-4">
                <div>
                  <h2 className="text-lg font-semibold">发布考试</h2>
                  <p className="text-gray-600 text-sm mt-1">
                    考试: {exams.find(e => e.id === currentExamId)?.title}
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
                  title="选择考试人员"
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
                  <Label htmlFor="exam-publish-scheduled-at">发布时间（可选）</Label>
                  <Input
                    id="exam-publish-scheduled-at"
                    type="datetime-local"
                    value={publishData.scheduledPublishAt}
                    onChange={(e) => setPublishData({ ...publishData, scheduledPublishAt: e.target.value })}
                  />
                  <p className="text-xs text-gray-500">不填则立即发布；填写则到点自动发布。</p>
                </div>
                
                {/* 发布信息预览 */}
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 text-blue-900">
                  <h4 className="font-medium text-blue-900 mb-2">发布信息预览</h4>
                  <div className="space-y-1 text-sm text-blue-800">
                    <div>发布状态: {publishData.scheduledPublishAt ? '定时发布' : '即将发布'}</div>
                    <div>选择人员: {publishData.selectedEmployees.length} 人</div>
                    <div>发布时间: {publishData.scheduledPublishAt || '立即'}</div>
                  </div>
                </div>
                
                {/* 底部操作按钮 */}
                <div className="flex gap-3">
                  <Button 
                    className="flex-1 bg-blue-600 hover:bg-blue-700 text-white"
                    onClick={handleConfirmPublish}
                    disabled={publishData.selectedEmployees.length === 0}
                  >
                    <Send className="h-4 w-4 mr-2" />
                    确认发布给 {publishData.selectedEmployees.length} 名员工
                  </Button>
                  <Button variant="outline" className="flex-1" onClick={handleCancelPublish}>
                    取消
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 管理参加人员模态框 */}
      {showManageEmployeesModal && manageEmployeesExamId && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg max-w-6xl w-full max-h-[92vh] overflow-y-auto">
            <div className="p-6">
              <div className="flex justify-between items-center mb-4">
                <div>
                  <h2 className="text-lg font-semibold">管理参加人员</h2>
                  <p className="text-gray-600 text-sm mt-1">
                    考试: {exams.find((e: any) => e.id === manageEmployeesExamId)?.title}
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
                  title="选择可考试人员"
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

      {/* 查看题目模态框 */}
      {showViewQuestionsModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg shadow-xl max-w-4xl w-full max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center p-6 border-b">
              <div>
                <h2 className="text-2xl font-bold text-gray-900">查看考试题目</h2>
                <p className="text-gray-600 mt-1">
                  考试: {exams.find(e => e.id === currentExamId)?.title}
                </p>
                <p className="text-gray-600 text-sm mt-1">
                  题目数量: {currentExamQuestions.length}
                </p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setShowViewQuestionsModal(false)}>
                <X className="h-5 w-5" />
              </Button>
            </div>

            <div className="p-6">
              {currentExamQuestions.length === 0 ? (
                <div className="text-center py-8 text-gray-500">
                  <Eye className="h-12 w-12 mx-auto text-gray-400 mb-4" />
                  <p>暂无题目</p>
                </div>
              ) : (
                <div className="space-y-6">
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant={viewQuestionTypeTab === 'all' ? 'default' : 'outline'} onClick={() => setViewQuestionTypeTab('all')}>全部</Button>
                    <Button type="button" size="sm" variant={viewQuestionTypeTab === 'single' ? 'default' : 'outline'} onClick={() => setViewQuestionTypeTab('single')}>单选题</Button>
                    <Button type="button" size="sm" variant={viewQuestionTypeTab === 'multiple' ? 'default' : 'outline'} onClick={() => setViewQuestionTypeTab('multiple')}>多选题</Button>
                    <Button type="button" size="sm" variant={viewQuestionTypeTab === 'true_false' ? 'default' : 'outline'} onClick={() => setViewQuestionTypeTab('true_false')}>判断题</Button>
                  </div>
                  {currentExamQuestions
                    .map((question, originalIndex) => ({ question, originalIndex }))
                    .filter(({ question }) => viewQuestionTypeTab === 'all' ? true : question.type === viewQuestionTypeTab)
                    .map(({ question, originalIndex }) => {
                      const examMeta = exams.find(e => e.id === currentExamId)
                      const scoresPerType = (examMeta as any)?.scoresPerType || { single: 10, multiple: 10, trueFalse: 10 }
                      const scoreFromType =
                        question.type === 'single' ? Number(scoresPerType.single || 10) :
                        question.type === 'multiple' ? Number(scoresPerType.multiple || 10) :
                        Number(scoresPerType.trueFalse || 10)
                      const displayScore = typeof (question as any).score === 'number' ? (question as any).score : scoreFromType
                      return (
                    <Card key={question.id || `${originalIndex}`} className="border">
                      <CardContent className="p-4">
                        <div className="flex justify-between items-start mb-3">
                          <div className="flex-1">
                            <h4 className="font-medium text-gray-900 mb-2">
                              第 {originalIndex + 1} 题 - {question.type === 'single' ? '单选题' : 
                                                       question.type === 'multiple' ? '多选题' : '判断题'}
                            </h4>
                            <p className="text-sm text-gray-800 mb-3">{question.content}</p>
                            
                            {/* 选项显示（单选 / 多选，高亮正确答案） */}
                            {question.type !== 'true_false' && (
                              <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-2">
                                {question.options.map((option, optionIndex) => {
                                  const optionKey = String.fromCharCode(65 + optionIndex)
                                  const correctAnswer = question.correctAnswer
                                  const isCorrectOption = Array.isArray(correctAnswer)
                                    ? correctAnswer.includes(optionKey)
                                    : correctAnswer === optionKey

                                  return (
                                    <div
                                      key={optionIndex}
                                      className={`p-2 rounded border ${
                                        isCorrectOption
                                          ? 'border-green-500 bg-green-50'
                                          : 'border-gray-200'
                                      }`}
                                    >
                                      <span className="font-mono text-sm">{optionKey}.</span>
                                      <span className="ml-2 text-sm">{option}</span>
                                      {isCorrectOption && (
                                        <span className="ml-2 text-xs text-green-600">✓ 正确答案</span>
                                      )}
                                    </div>
                                  )
                                })}
                              </div>
                            )}
                            
                            {/* 判断题显示 */}
                            {question.type === 'true_false' && (
                              <div className="space-y-2 mb-3">
                                <div className="flex items-center space-x-2">
                                  <span className="text-sm font-medium text-gray-600">A.</span>
                                  <span className="text-sm text-gray-700">正确</span>
                                  {question.correctAnswer === 'A' && (
                                    <span className="text-xs text-green-600 font-medium bg-green-100 px-2 py-1 rounded">
                                      正确答案
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center space-x-2">
                                  <span className="text-sm font-medium text-gray-600">B.</span>
                                  <span className="text-sm text-gray-700">错误</span>
                                  {question.correctAnswer === 'B' && (
                                    <span className="text-xs text-green-600 font-medium bg-green-100 px-2 py-1 rounded">
                                      正确答案
                                    </span>
                                  )}
                                </div>
                              </div>
                            )}
                            
                            {/* 正确答案说明 */}
                            <div className="mt-3 p-2 bg-blue-50 border border-blue-200 rounded-lg">
                              <span className="text-sm font-medium text-blue-800">
                                正确答案: 
                              </span>
                              {question.type === 'single' && (
                                <span className="text-sm text-blue-600">
                                  {question.correctAnswer || '未设置'}
                                </span>
                              )}
                              {question.type === 'multiple' && (
                                <span className="text-sm text-blue-600">
                                  {Array.isArray(question.correctAnswer) ? question.correctAnswer.join(', ') : (question.correctAnswer || '未设置')}
                                </span>
                              )}
                              {question.type === 'true_false' && (
                                <span className="text-sm text-blue-600">
                                  {question.correctAnswer === 'A' ? '正确' : question.correctAnswer === 'B' ? '错误' : '未设置'}
                                </span>
                              )}
                            </div>
                            
                            <div className="flex justify-between items-center text-xs text-gray-500 mt-2">
                              <span>难度: {question.difficulty === 'easy' ? '简单' : question.difficulty === 'hard' ? '困难' : '中等'}</span>
                              <span>分值: {displayScore} 分</span>
                            </div>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                    )})}
                </div>
              )}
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
                    await shareExamFolder(Number(sharingFolder.id), Array.from(shareTargetIds))
                    setSharingFolder(null)
                    await loadExamFolders()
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

      {/* 考试完成情况统计 */}
      {showExamStatsModal && currentExamId && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg max-w-4xl w-full max-h-[90vh] overflow-y-auto">
            <div className="p-6 border-b flex items-center justify-between">
              <div>
                <h2 className="text-xl font-semibold">考试完成情况</h2>
                <p className="text-gray-600 text-sm mt-1">
                  考试：{exams.find(e => e.id === currentExamId)?.title}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Button variant="outline" size="sm" onClick={() => setExamStatsExportOpen(prev => !prev)}>
                    <Download className="h-4 w-4 mr-1" />
                    导出
                  </Button>
                  {examStatsExportOpen && (
                    <div className="absolute right-0 top-full mt-1 py-1 bg-white border rounded-md shadow-lg z-10 min-w-[140px]">
                      <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100" onClick={() => { handleExamStatsExport('all'); setExamStatsExportOpen(false) }}>全部历史记录</button>
                      <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100" onClick={() => { handleExamStatsExport('latest'); setExamStatsExportOpen(false) }}>最近一次</button>
                      <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100" onClick={() => { handleExamStatsExport('best'); setExamStatsExportOpen(false) }}>最高分</button>
                    </div>
                  )}
                </div>
                <Button variant="ghost" size="icon" onClick={() => { setShowExamStatsModal(false); setExpandedStatsUserId(null); setExamStatsExportOpen(false) }}>
                  <span className="text-xl">×</span>
                </Button>
              </div>
            </div>
            <div className="p-6">
              {(() => {
                const examMeta = exams.find((e: any) => e.id === currentExamId)
                if (!examMeta) {
                  return <p className="text-sm text-gray-600">未找到考试信息。</p>
                }
                const assignedUsers = allUsers.filter((u: { id: string }) => examMeta.assignedEmployees?.includes(u.id))
                if (assignedUsers.length === 0) {
                  return <p className="text-sm text-gray-600">该考试尚未发布给任何员工。</p>
                }
                const formatDuration = (seconds: number | undefined) => {
                  if (seconds == null || seconds < 0) return '-'
                  const m = Math.floor(seconds / 60)
                  const s = seconds % 60
                  return `${m}分${s}秒`
                }
                const rows = assignedUsers.map(u => {
                  const allExamResults = examResultsByExam[String(currentExamId)] || []
                  const latest = allExamResults
                    .filter((r: { userId: string; examId: string }) => String(r.userId) === String(u.id) && String(r.examId) === String(currentExamId))
                    .sort((a: { completedAt: Date }, b: { completedAt: Date }) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime())[0]
                  return {
                    id: latest?.id || `${u.id}-none`,
                    userId: u.id,
                    userName: u.name,
                    userEmail: u.email,
                    score: latest?.score ?? 0,
                    totalScore: latest?.totalScore ?? (examMeta.passScore ?? 0),
                    passed: latest?.passed ?? false,
                    hasTaken: !!latest,
                    completedAt: latest?.completedAt ?? null,
                    timeTakenSeconds: (latest as { timeTakenSeconds?: number })?.timeTakenSeconds
                  }
                })
                const getAllAttempts = (userId: string) => {
                  return (examResultsByExam[String(currentExamId)] || [])
                    .filter((r: { userId: string; examId: string }) => String(r.userId) === String(userId) && r.examId === currentExamId)
                    .sort((a: { completedAt: Date }, b: { completedAt: Date }) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime())
                }
                return (
                  <div className="space-y-3">
                    <p className="text-xs text-gray-500">
                      说明：得分列可点击展开，查看该员工全部历史得分与完成时间。
                    </p>
                    <div className="overflow-x-auto">
                      <table className="min-w-full text-xs border">
                        <thead>
                          <tr className="bg-gray-50">
                            <th className="border px-2 py-1 text-left w-8"></th>
                            <th className="border px-2 py-1 text-left">员工</th>
                            <th className="border px-2 py-1 text-center">得分</th>
                            <th className="border px-2 py-1 text-center">状态</th>
                            <th className="border px-2 py-1 text-center">用时</th>
                            <th className="border px-2 py-1 text-center">完成时间</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map(r => {
                            const attempts = getAllAttempts(r.userId)
                            const isExpanded = expandedStatsUserId === r.userId
                            return (
                              <Fragment key={r.id}>
                                <tr className={isExpanded ? 'bg-gray-50' : ''}>
                                  <td className="border px-1 py-1 text-center align-middle">
                                    {attempts.length > 0 ? (
                                      <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-6 w-6"
                                        onClick={() => setExpandedStatsUserId(prev => prev === r.userId ? null : r.userId)}
                                      >
                                        {isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                                      </Button>
                                    ) : null}
                                  </td>
                                  <td className="border px-2 py-1 text-left">
                                    <div className="font-medium text-gray-900">{r.userName}</div>
                                    {r.userEmail && <div className="text-gray-500">{r.userEmail}</div>}
                                  </td>
                                  <td className="border px-2 py-1 text-center">
                                    {r.hasTaken ? `${r.score}/${r.totalScore}` : '-'}
                                  </td>
                                  <td className="border px-2 py-1 text-center">
                                    {r.hasTaken ? (
                                      <span
                                        className={
                                          r.passed
                                            ? 'inline-flex items-center px-2 py-0.5 rounded text-xs bg-green-100 text-green-800'
                                            : 'inline-flex items-center px-2 py-0.5 rounded text-xs bg-red-100 text-red-800'
                                        }
                                      >
                                        {r.passed ? '通过' : '未通过'}
                                      </span>
                                    ) : (
                                      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs bg-gray-100 text-gray-700">
                                        未参加
                                      </span>
                                    )}
                                  </td>
                                  <td className="border px-2 py-1 text-center">
                                    {formatDuration(r.timeTakenSeconds)}
                                  </td>
                                  <td className="border px-2 py-1 text-center">
                                    {r.completedAt ? new Date(r.completedAt).toLocaleString('zh-CN') : '-'}
                                  </td>
                                </tr>
                                {isExpanded && attempts.length > 0 && (
                                  <tr>
                                    <td colSpan={6} className="border px-2 py-2 bg-gray-50">
                                      <div className="text-xs font-medium text-gray-700 mb-1">历史记录（共 {attempts.length} 次）</div>
                                      <table className="min-w-full text-xs border border-gray-200 rounded">
                                        <thead>
                                          <tr className="bg-gray-100">
                                            <th className="border border-gray-200 px-2 py-1 text-center">得分</th>
                                            <th className="border border-gray-200 px-2 py-1 text-center">状态</th>
                                            <th className="border border-gray-200 px-2 py-1 text-center">用时</th>
                                            <th className="border border-gray-200 px-2 py-1 text-left">完成时间</th>
                                          </tr>
                                        </thead>
                                        <tbody>
                                          {attempts.map((a: { id: string; score: number; totalScore: number; passed: boolean; completedAt: Date; timeTakenSeconds?: number }) => (
                                            <tr key={a.id}>
                                              <td className="border border-gray-200 px-2 py-1 text-center">{a.score}/{a.totalScore}</td>
                                              <td className="border border-gray-200 px-2 py-1 text-center">
                                                <span className={a.passed ? 'text-green-700' : 'text-red-700'}>{a.passed ? '通过' : '未通过'}</span>
                                              </td>
                                              <td className="border border-gray-200 px-2 py-1 text-center">{formatDuration(a.timeTakenSeconds)}</td>
                                              <td className="border border-gray-200 px-2 py-1">{new Date(a.completedAt).toLocaleString('zh-CN')}</td>
                                            </tr>
                                          ))}
                                        </tbody>
                                      </table>
                                    </td>
                                  </tr>
                                )}
                              </Fragment>
                            )
                          })}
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

      {/* 原来的“修改考试”模态框已由创建/编辑统一页面替代 */}
    </div>
  )
}
