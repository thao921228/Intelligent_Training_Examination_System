import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { X, Bot, Upload, Edit3, FileText, ChevronDown, ChevronRight, Check, Database } from 'lucide-react'
import { dataService } from '@/services/dataService'
import { createCourse as createCourseApi } from '@/services/courseApi'
import {
  createQuestionBank as createQuestionBankApi,
  updateQuestionBank as updateQuestionBankApi,
  getQuestionBank,
  getQuestionBankQuestions,
  getQuestionBankFolders,
  listQuestionBanks,
} from '@/services/questionBankApi'
import { Question } from '@/types/exam'
import type { Course } from '@/types/course'
import AIQuestionGenerator from './AIQuestionGenerator'
import CSVFileUpload from './CSVFileUpload'
import QuestionsEditorLikeBank from '@/components/QuestionsEditorLikeBank'
import { useAuthStore } from '@/store/authStore'
import { deriveExamMetricsFromQuestions, getDefaultPassScoreFromTotal } from '@/utils/examMetrics'
import { syncQuestionsToBankAndMapSources } from '@/utils/syncExamQuestionsToBank'
// selectValueForCorrectAnswer 已在题库式编辑器中使用

interface CreateExamModalProps {
  isOpen: boolean
  onClose: () => void
  onExamCreated: () => void
  initialExam?: {
    examId: string
    courseId: string
  } | null
  /** 当前选中的考试文件夹ID，新建考试时会写入 exam.folderId */
  selectedFolderId?: string | null
  /** 当前选中的分类名称，新建考试时会写入 exam.category，不可编辑 */
  selectedFolderName?: string
  /** 与课程 API 一致的管理员课程列表，用于落库到正确 course_id */
  coursesForDefault: Course[]
  /** exam: 考试管理；question_bank: 题库管理 */
  mode?: 'exam' | 'question_bank'
  /** 编辑题库（独立表） */
  initialQuestionBank?: { bankId: string } | null
  /** 只读查看（用于“查看考题”） */
  readOnly?: boolean
}

async function examsInFolderFromCourses(
  folderId: string | null | undefined,
  courses: Course[],
  kind: 'exam' | 'question_bank' = 'exam'
): Promise<Array<{ title: string }>> {
  const fid = folderId ?? null
  const list: Array<{ title: string }> = []
  for (const c of courses) {
    const cid = String(c.id)
    const exams = await dataService.getExamsAsync(cid, 'standalone')
    for (const e of exams) {
      if ((e.folderId ?? null) !== fid) continue
      const ek = (e as { examKind?: string }).examKind || 'exam'
      if (kind === 'question_bank' && ek !== 'question_bank') continue
      if (kind === 'exam' && ek === 'question_bank') continue
      list.push({ title: e.title })
    }
  }
  return list
}

export default function CreateExamModal({
  isOpen,
  onClose,
  onExamCreated,
  initialExam,
  initialQuestionBank,
  selectedFolderId,
  selectedFolderName,
  coursesForDefault,
  mode = 'exam',
  readOnly = false,
}: CreateExamModalProps) {
  const isQuestionBank = mode === 'question_bank'
  const entityName = isQuestionBank ? '题库' : '考试'
  const getDefaultPassScore = getDefaultPassScoreFromTotal
  const [activeTab, setActiveTab] = useState<'ai' | 'upload' | 'manual' | 'bank_extract'>('ai')
  const [examTitle, setExamTitle] = useState('')
  const [examDescription, setExamDescription] = useState('')
  const [difficulty, setDifficulty] = useState('medium')
  const [examDuration, setExamDuration] = useState(60)
  const [questions, setQuestions] = useState<Question[]>([])
  const [aiQuestionsLocked, setAiQuestionsLocked] = useState(false)
  const [aiProgress, setAiProgress] = useState<{ generated: number; total: number }>({ generated: 0, total: 0 })
  // questionTypeTab 已由题库式编辑器内部管理
  const [isCreating, setIsCreating] = useState(false)
  const [qbFolders, setQbFolders] = useState<Array<{ id: string; name: string; parentId: string | null; ownerId?: string | null; sharedWithIds?: string[] }>>([])
  const [qbList, setQbList] = useState<Array<{ id: string; folderId: string | null; title: string }>>([])
  const [extractBankFolderId, setExtractBankFolderId] = useState<string>('')
  const [extractBankId, setExtractBankId] = useState<string>('')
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
  const [isExtractPassScoreAuto, setIsExtractPassScoreAuto] = useState(true)
  const [extractPassScore, setExtractPassScore] = useState<string>('') // 允许手动编辑；空则走默认
  const [extractFolderSelectOpen, setExtractFolderSelectOpen] = useState(false)
  const [expandedExtractFolderIds, setExpandedExtractFolderIds] = useState<Set<string>>(new Set())
  const [syncToBankEnabled, setSyncToBankEnabled] = useState(false)
  const [syncBankFolderId, setSyncBankFolderId] = useState<string>('')
  const [syncBankId, setSyncBankId] = useState<string>('')
  const [syncNewBankTitle, setSyncNewBankTitle] = useState('')
  const [syncFolderSelectOpen, setSyncFolderSelectOpen] = useState(false)
  const [expandedSyncFolderIds, setExpandedSyncFolderIds] = useState<Set<string>>(new Set())
  /** 考试：及格分数草稿；未手动改过则随总分 60% 自动刷新 */
  const [examPassScoreDraft, setExamPassScoreDraft] = useState('')
  const examPassScoreTouchedRef = useRef(false)
  const [tabSwitchCheckEnabled, setTabSwitchCheckEnabled] = useState(true)
  const [tabSwitchLimit, setTabSwitchLimit] = useState(3)
  const [maxRetakes, setMaxRetakes] = useState<string>('') // 空或 0 表示无限次
  const [generatorConfig, setGeneratorConfig] = useState<{
    difficulty: 'easy' | 'medium' | 'hard'
    questionTypes: { single: number; multiple: number; trueFalse: number }
    scoresPerType: { single: number; multiple: number; trueFalse: number }
    passScore: number
  } | null>(null)
  /**
   * 仅「编辑考试」且接口加载完成后写入一次，作为 AI 面板的 initialConfig。
   * 不要用实时变化的 generatorConfig 作 initialConfig，否则子组件会反复 apply、并把子组件回传的 passScore 再塞回去导致闪烁/合格分锁死。
   */
  const [aiSeedConfig, setAiSeedConfig] = useState<{
    difficulty: 'easy' | 'medium' | 'hard'
    questionTypes: { single: number; multiple: number; trueFalse: number }
    scoresPerType: { single: number; multiple: number; trueFalse: number }
    passScore: number
  } | null>(null)
  /** 编辑考试：等接口拉回配置后再挂载 AI 面板，避免子组件用默认值先覆盖 generatorConfig */
  const [examEditLoading, setExamEditLoading] = useState(false)
  const { user } = useAuthStore()

  const handleAiConfigChange = useCallback(
    (cfg: {
      difficulty: 'easy' | 'medium' | 'hard'
      questionTypes: { single: number; multiple: number; trueFalse: number }
      scoresPerType: { single: number; multiple: number; trueFalse: number }
      passScore: number
    }) => {
      setGeneratorConfig(cfg)
    },
    []
  )

  const handleQuestionsGenerated = (
    generatedQuestions: Question[],
    meta?: { locked?: boolean; generated?: number; total?: number; done?: boolean }
  ) => {
    setQuestions(generatedQuestions)
    if (meta) {
      setAiQuestionsLocked(!!meta.locked)
      setAiProgress({
        generated: meta.generated ?? generatedQuestions.length,
        total: meta.total ?? generatedQuestions.length,
      })
    }
  }

  const handleCSVUpload = (uploadedQuestions: Question[]) => {
    setQuestions(prev => [...prev, ...uploadedQuestions])
  }

  const keyOfExtract = (type: 'single' | 'multiple' | 'true_false', d: 'easy' | 'medium' | 'hard') => `${type}_${d}`
  const setExtractCount = (type: 'single' | 'multiple' | 'true_false', d: 'easy' | 'medium' | 'hard', v: number) => {
    setExtractMatrix(prev => ({ ...prev, [keyOfExtract(type, d)]: Math.max(0, Number.isFinite(v) ? v : 0) }))
  }

  const canViewQbFolder = (folderId: string) => {
    if (!user) return false
    if (user.role === 'admin') return true
    const f = qbFolders.find(x => String(x.id) === String(folderId))
    if (!f) return false
    if (String(f.ownerId || '') === String(user.id)) return true
    return Array.isArray(f.sharedWithIds) && f.sharedWithIds.map(String).includes(String(user.id))
  }

  const extractFolderTree = (() => {
    const all = qbFolders
    const roots = all.filter(f => !f.parentId)
    const childrenOf = (pid: string) => all.filter(f => String(f.parentId) === String(pid))
    const out: Array<{ id: string; name: string; depth: number; hasChildren: boolean; disabled: boolean }> = []
    const walk = (list: typeof roots, depth: number) => {
      for (const f of list) {
        const children = childrenOf(String(f.id))
        const hasChildren = children.length > 0
        const disabled = user?.role === 'sub_admin' ? !canViewQbFolder(String(f.id)) : false
        out.push({ id: String(f.id), name: String(f.name || ''), depth, hasChildren, disabled })
        if (hasChildren && expandedExtractFolderIds.has(String(f.id))) {
          walk(children, depth + 1)
        }
      }
    }
    walk(roots, 0)
    return out
  })()

  const extractFolderLabelMap = (() => {
    const m = new Map<string, string>()
    for (const f of qbFolders || []) m.set(String((f as any).id), String((f as any).name || ''))
    return m
  })()

  const selectedExtractFolderLabel =
    !extractBankFolderId ? '全部目录' : (extractFolderLabelMap.get(String(extractBankFolderId)) || '选择目录')

  const syncFolderTree = (() => {
    const all = qbFolders
    const roots = all.filter(f => !f.parentId)
    const childrenOf = (pid: string) => all.filter(f => String(f.parentId) === String(pid))
    const out: Array<{ id: string; name: string; depth: number; hasChildren: boolean; disabled: boolean }> = []
    const walk = (list: typeof roots, depth: number) => {
      for (const f of list) {
        const children = childrenOf(String(f.id))
        const hasChildren = children.length > 0
        const disabled = user?.role === 'sub_admin' ? !canViewQbFolder(String(f.id)) : false
        out.push({ id: String(f.id), name: String(f.name || ''), depth, hasChildren, disabled })
        if (hasChildren && expandedSyncFolderIds.has(String(f.id))) walk(children, depth + 1)
      }
    }
    walk(roots, 0)
    return out
  })()

  const selectedSyncFolderLabel =
    !syncBankFolderId ? '全部目录' : (extractFolderLabelMap.get(String(syncBankFolderId)) || '选择目录')

  const availableBanksForExtract = qbList.filter(b => (extractBankFolderId ? String(b.folderId || '') === String(extractBankFolderId) : true))
  const availableBanksForSync = qbList.filter(b => (syncBankFolderId ? String(b.folderId || '') === String(syncBankFolderId) : true))

  const totalExtractCountsByType = {
    single: (extractMatrix.single_easy || 0) + (extractMatrix.single_medium || 0) + (extractMatrix.single_hard || 0),
    multiple: (extractMatrix.multiple_easy || 0) + (extractMatrix.multiple_medium || 0) + (extractMatrix.multiple_hard || 0),
    trueFalse: (extractMatrix.true_false_easy || 0) + (extractMatrix.true_false_medium || 0) + (extractMatrix.true_false_hard || 0),
  }
  const totalExtractPoints =
    totalExtractCountsByType.single * (extractScoresPerType.single || 0) +
    totalExtractCountsByType.multiple * (extractScoresPerType.multiple || 0) +
    totalExtractCountsByType.trueFalse * (extractScoresPerType.trueFalse || 0)
  const defaultExtractPassScore = getDefaultPassScore(totalExtractPoints)

  useEffect(() => {
    if (!isOpen || isQuestionBank) return
    if (activeTab !== 'bank_extract') return
    if (!isExtractPassScoreAuto) return
    // 题库抽取默认按总分 60% 实时联动
    setExtractPassScore(String(defaultExtractPassScore))
  }, [isOpen, isQuestionBank, activeTab, defaultExtractPassScore, isExtractPassScoreAuto])

  const buildQuestionsFromBankExtract = async (): Promise<Question[]> => {
    if (!extractBankId) throw new Error('请选择题库')
    const source = await getQuestionBankQuestions(extractBankId)
    const grouped: Record<string, Question[]> = {
      single_easy: [], single_medium: [], single_hard: [],
      multiple_easy: [], multiple_medium: [], multiple_hard: [],
      true_false_easy: [], true_false_medium: [], true_false_hard: [],
    }
    for (const q of source) {
      const t = q.type as 'single' | 'multiple' | 'true_false'
      if (!['single', 'multiple', 'true_false'].includes(t)) continue
      const d = (q.difficulty || 'medium') as 'easy' | 'medium' | 'hard'
      const k = keyOfExtract(t, d)
      if (grouped[k]) grouped[k].push(q)
    }
    const deficits: string[] = []
    const out: Question[] = []
    ;(['single', 'multiple', 'true_false'] as const).forEach(t => {
      ;(['easy', 'medium', 'hard'] as const).forEach(d => {
        const k = keyOfExtract(t, d)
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
      throw new Error(`题库题量不足：\n${deficits.join('\n')}`)
    }
    return out
  }

  const handleManualQuestionAdd = () => {
    const newQuestion: Question = {
      id: Date.now().toString(),
      type: 'single',
      content: '',
      options: ['', '', '', ''],
      correctAnswer: '',
      difficulty: 'medium',
      score: isQuestionBank ? undefined : 10,
      createdAt: new Date()
    }
    setQuestions(prev => [...prev, newQuestion])
  }

  // handleQuestionUpdate / handleQuestionDelete 已由题库式编辑器内部处理

  // 初始化 / 重置表单（考试走 initialExam；题库走 initialQuestionBank + 独立 API）
  useEffect(() => {
    if (!isOpen) {
      setExamEditLoading(false)
      return
    }

    const resetForm = () => {
      setExamTitle('')
      setExamDescription('')
      setDifficulty('medium')
      setExamDuration(60)
      setTabSwitchCheckEnabled(true)
      setTabSwitchLimit(3)
      setMaxRetakes('')
      setQuestions([])
      setGeneratorConfig(null)
      setAiSeedConfig(null)
      setExamEditLoading(false)
      setAiQuestionsLocked(false)
      setAiProgress({ generated: 0, total: 0 })
      setActiveTab('ai')
      setExtractBankFolderId('')
      setExtractBankId('')
      setExtractMatrix({
        single_easy: 0, single_medium: 0, single_hard: 0,
        multiple_easy: 0, multiple_medium: 0, multiple_hard: 0,
        true_false_easy: 0, true_false_medium: 0, true_false_hard: 0,
      })
      setExtractScoresPerType({ single: 10, multiple: 10, trueFalse: 10 })
      setIsExtractPassScoreAuto(true)
      setExtractPassScore('')
      setExtractFolderSelectOpen(false)
      setExpandedExtractFolderIds(new Set())
      setSyncToBankEnabled(false)
      setSyncBankFolderId('')
      setSyncBankId('')
      setSyncNewBankTitle('')
      setSyncFolderSelectOpen(false)
      setExpandedSyncFolderIds(new Set())
      setExamPassScoreDraft('')
      examPassScoreTouchedRef.current = false
    }

    if (isQuestionBank) {
      if (initialQuestionBank) {
        let cancelled = false
        setExamEditLoading(true)
        setGeneratorConfig(null)
        setAiSeedConfig(null)
        const load = async () => {
          try {
            const [bank, existingQuestions] = await Promise.all([
              getQuestionBank(initialQuestionBank.bankId),
              getQuestionBankQuestions(initialQuestionBank.bankId),
            ])
            if (cancelled) return
            setExamTitle(bank.title)
            setExamDescription(bank.description)
            setDifficulty(bank.difficulty || 'medium')
            setQuestions(existingQuestions)
            const qt = {
              single: Number(bank.questionTypes?.single ?? 0),
              multiple: Number(bank.questionTypes?.multiple ?? 0),
              trueFalse: Number(bank.questionTypes?.trueFalse ?? 0),
            }
            const loadedCfg = {
              difficulty: (bank.difficulty || 'medium') as 'easy' | 'medium' | 'hard',
              questionTypes: qt,
              scoresPerType: { single: 0, multiple: 0, trueFalse: 0 },
              passScore: 0,
            }
            setGeneratorConfig(loadedCfg)
            setAiSeedConfig(loadedCfg)
            setActiveTab('ai')
          } catch (error) {
            if (!cancelled) console.error('加载题库失败:', error)
          } finally {
            if (!cancelled) setExamEditLoading(false)
          }
        }
        load()
        return () => {
          cancelled = true
          setExamEditLoading(false)
        }
      }
      resetForm()
      return
    }

    if (initialExam) {
      let cancelled = false
      setExamEditLoading(true)
      setGeneratorConfig(null)
      setAiSeedConfig(null)
      const load = async () => {
        try {
          const [standaloneExams, lessonExams] = await Promise.all([
            dataService.getExamsAsync(initialExam.courseId, 'standalone'),
            dataService.getExamsAsync(initialExam.courseId, 'lesson'),
          ])
          if (cancelled) return
          const exams = [...standaloneExams, ...lessonExams]
          const exam = exams.find(e => e.id === initialExam.examId)
          if (!exam) return
          setExamTitle(exam.title)
          setExamDescription(exam.description)
          setDifficulty(exam.difficulty || 'medium')
          setExamDuration(typeof (exam as any).duration === 'number' && (exam as any).duration > 0 ? Number((exam as any).duration) : 60)
          setTabSwitchCheckEnabled(exam.tabSwitchCheckEnabled !== false)
          setTabSwitchLimit(typeof exam.tabSwitchLimit === 'number' ? exam.tabSwitchLimit : 3)
          setMaxRetakes((exam as any).maxRetakes != null && (exam as any).maxRetakes > 0 ? String((exam as any).maxRetakes) : '')
          const existingQuestions = await dataService.getQuestionsAsync(initialExam.examId)
          if (cancelled) return
          const normalizedQs = (existingQuestions || []).map((q: any) => ({
            ...q,
            difficulty: ['easy', 'medium', 'hard'].includes(q.difficulty) ? q.difficulty : 'medium',
          })) as Question[]
          setQuestions(normalizedQs)
          const qt = {
            single: Number(exam.questionTypes?.single ?? 0),
            multiple: Number(exam.questionTypes?.multiple ?? 0),
            trueFalse: Number(exam.questionTypes?.trueFalse ?? 0),
          }
          const spt = {
            single: Number(exam.scoresPerType?.single ?? 10),
            multiple: Number(exam.scoresPerType?.multiple ?? 10),
            trueFalse: Number(exam.scoresPerType?.trueFalse ?? 10),
          }
          const derivedLoad = deriveExamMetricsFromQuestions(normalizedQs, spt)
          const totalPts = derivedLoad.totalPoints > 0 ? derivedLoad.totalPoints : qt.single * spt.single + qt.multiple * spt.multiple + qt.trueFalse * spt.trueFalse
          const savedPass = exam.passScore
          const passNum =
            savedPass != null && !Number.isNaN(Number(savedPass))
              ? Number(savedPass)
              : getDefaultPassScore(totalPts)
          setExamPassScoreDraft(String(Math.min(totalPts, Math.max(0, Math.round(passNum)))))
          examPassScoreTouchedRef.current = true
          const loadedCfg = {
            difficulty: (exam.difficulty || 'medium') as 'easy' | 'medium' | 'hard',
            questionTypes: qt,
            scoresPerType: spt,
            passScore: passNum,
          }
          setGeneratorConfig(loadedCfg)
          setAiSeedConfig(loadedCfg)
          // 编辑考试时默认进入“人工在线编辑”，展示/修改题目与题目管理更一致
          setActiveTab('manual')
        } catch (error) {
          if (!cancelled) console.error('加载考试信息失败:', error)
        } finally {
          if (!cancelled) setExamEditLoading(false)
        }
      }
      load()
      return () => {
        cancelled = true
        setExamEditLoading(false)
      }
    }
    resetForm()
  }, [isOpen, initialExam, initialQuestionBank, isQuestionBank])

  useEffect(() => {
    if (!isOpen || isQuestionBank) return
    Promise.all([getQuestionBankFolders(), listQuestionBanks()])
      .then(([folders, banks]) => {
        setQbFolders((folders || []).map((f: any) => ({
          id: String(f.id),
          name: String(f.name || ''),
          parentId: f.parentId != null ? String(f.parentId) : null,
          ownerId: f.ownerId != null ? String(f.ownerId) : null,
          sharedWithIds: Array.isArray(f.sharedWithIds) ? f.sharedWithIds.map((x: any) => String(x)) : [],
        })))
        setQbList((banks || []).map((b: any) => ({ id: String(b.id), folderId: b.folderId ? String(b.folderId) : null, title: String(b.title || '') })))
      })
      .catch(() => {
        setQbFolders([])
        setQbList([])
      })
  }, [isOpen, isQuestionBank])

  const examScoreFallback = useMemo(
    () => ({
      single: generatorConfig?.scoresPerType?.single ?? 10,
      multiple: generatorConfig?.scoresPerType?.multiple ?? 10,
      trueFalse: generatorConfig?.scoresPerType?.trueFalse ?? 10,
    }),
    [generatorConfig?.scoresPerType?.single, generatorConfig?.scoresPerType?.multiple, generatorConfig?.scoresPerType?.trueFalse]
  )

  const derivedPaperMetrics = useMemo(
    () => deriveExamMetricsFromQuestions(questions, examScoreFallback),
    [questions, examScoreFallback]
  )

  const editExamLikeBankPrecalc = !!initialExam && !isQuestionBank

  const extractPassScoreInvalid = useMemo(() => {
    if (isQuestionBank || activeTab !== 'bank_extract') return false
    const cap = Math.max(0, totalExtractPoints)
    const t = extractPassScore.trim()
    if (t === '') return false
    const n = Number(t)
    return !Number.isFinite(n) || n < 0 || n > cap
  }, [isQuestionBank, activeTab, totalExtractPoints, extractPassScore])

  const paperPassScoreInvalid = useMemo(() => {
    if (isQuestionBank || activeTab === 'bank_extract') return false
    if (!(editExamLikeBankPrecalc || questions.length > 0)) return false
    const cap = Math.max(0, derivedPaperMetrics.totalPoints)
    const t = examPassScoreDraft.trim()
    if (t === '') return false
    const n = Number(t)
    return !Number.isFinite(n) || n < 0 || n > cap
  }, [isQuestionBank, activeTab, editExamLikeBankPrecalc, questions.length, derivedPaperMetrics.totalPoints, examPassScoreDraft])

  useEffect(() => {
    if (!isOpen || isQuestionBank) return
    if (examPassScoreTouchedRef.current) return
    const t = derivedPaperMetrics.totalPoints
    if (t <= 0) return
    setExamPassScoreDraft(String(getDefaultPassScore(t)))
  }, [isOpen, isQuestionBank, derivedPaperMetrics.totalPoints])

  const handleCreateExam = async () => {
    if (!examTitle.trim()) {
      alert(`请填写${entityName}标题`)
      return
    }

    if (!isQuestionBank) {
      if (activeTab === 'bank_extract') {
        if (extractPassScoreInvalid) {
          alert(`及格分数须在 0～${Math.max(0, totalExtractPoints)} 分之间（含边界），且不可超过试卷总分`)
          return
        }
      } else if (paperPassScoreInvalid) {
        alert(`及格分数须在 0～${Math.max(0, derivedPaperMetrics.totalPoints)} 分之间（含边界），且不可超过试卷总分`)
        return
      }
    }

    setIsCreating(true)

    try {
      if (isQuestionBank) {
        const folderId = selectedFolderId ?? null
        if (initialQuestionBank) {
          await updateQuestionBankApi(initialQuestionBank.bankId, {
            folderId,
            title: examTitle.trim(),
            description: examDescription,
            difficulty,
            questions,
          })
        } else {
          await createQuestionBankApi({
            folderId,
            title: examTitle.trim(),
            description: examDescription,
            difficulty,
            questions,
          })
        }
        onExamCreated()
        onClose()
        return
      }

      let questionsForSave = [...questions]
      if (activeTab === 'bank_extract') {
        questionsForSave = await buildQuestionsFromBankExtract()
        if (questionsForSave.length === 0) {
          throw new Error('请先配置抽取数量')
        }
      } else if (questionsForSave.length === 0) {
        alert('请至少添加一个题目')
        setIsCreating(false)
        return
      }

      const countedQuestionTypes = {
        single: questionsForSave.filter(q => q.type === 'single').length,
        multiple: questionsForSave.filter(q => q.type === 'multiple').length,
        trueFalse: questionsForSave.filter(q => q.type === 'true_false').length
      }

      let questionTypes: { single: number; multiple: number; trueFalse: number }
      let scoresPerType: { single: number; multiple: number; trueFalse: number }
      let passScore: number

      if (activeTab === 'bank_extract') {
        questionTypes = {
          single: generatorConfig?.questionTypes?.single ?? countedQuestionTypes.single,
          multiple: generatorConfig?.questionTypes?.multiple ?? countedQuestionTypes.multiple,
          trueFalse: generatorConfig?.questionTypes?.trueFalse ?? countedQuestionTypes.trueFalse,
        }
        scoresPerType = {
          single: extractScoresPerType.single || 0,
          multiple: extractScoresPerType.multiple || 0,
          trueFalse: extractScoresPerType.trueFalse || 0,
        }
        const raw = extractPassScore.trim()
        const n = raw === '' ? defaultExtractPassScore : Math.max(0, Math.round(Number(raw) || 0))
        passScore = Math.min(totalExtractPoints, n)
      } else {
        const fb = {
          single: generatorConfig?.scoresPerType?.single ?? 10,
          multiple: generatorConfig?.scoresPerType?.multiple ?? 10,
          trueFalse: generatorConfig?.scoresPerType?.trueFalse ?? 10,
        }
        const derived = deriveExamMetricsFromQuestions(questionsForSave, fb)
        questionTypes = derived.questionTypes
        scoresPerType = derived.scoresPerType
        const totalPts = derived.totalPoints
        const rawPass = examPassScoreDraft.trim()
        passScore =
          rawPass === ''
            ? getDefaultPassScore(Math.max(0, totalPts))
            : Math.min(Math.max(0, totalPts), Math.max(0, Math.round(Number(rawPass) || 0)))
      }

      let effectiveSyncBankId = ''
      if (syncToBankEnabled) {
        if (syncBankId === '__NEW__') {
          const title = syncNewBankTitle.trim()
          if (!title) throw new Error('请填写新建题库名称')
          const createdBank = await createQuestionBankApi({
            folderId: syncBankFolderId || null,
            title,
            description: `由考试「${examTitle}」同步创建`,
            difficulty: difficulty as any,
            questions: [],
          })
          effectiveSyncBankId = String((createdBank as any).id)
        } else {
          effectiveSyncBankId = syncBankId
        }
      }

      if (initialExam) {
        const updated = await dataService.updateExam(initialExam.courseId, initialExam.examId, {
          title: examTitle,
          description: examDescription,
          difficulty: difficulty as 'easy' | 'medium' | 'hard',
          questionTypes,
          scoresPerType,
          passScore,
          duration: Math.max(1, Number(examDuration || 60)),
          tabSwitchCheckEnabled: tabSwitchCheckEnabled && Number(tabSwitchLimit) > 0,
          tabSwitchLimit: Math.max(0, Number(tabSwitchLimit) || 0),
          maxRetakes: maxRetakes.trim() ? Math.max(0, parseInt(maxRetakes, 10) || 0) : undefined,
        })

        if (!updated) {
          throw new Error('更新考试失败')
        }

        let finalQuestionsForExam = [...questionsForSave]
        if (syncToBankEnabled && effectiveSyncBankId) {
          finalQuestionsForExam = await syncQuestionsToBankAndMapSources(effectiveSyncBankId, finalQuestionsForExam)
        }

        await dataService.saveQuestionsAsync(initialExam.examId, finalQuestionsForExam as any)

        const touchedBankIds = Array.from(new Set(finalQuestionsForExam.map((q: any) => q.sourceBankId).filter(Boolean)))
        if (touchedBankIds.length > 0 && !syncToBankEnabled) {
          const shouldSync = confirm('检测到本考试题目关联题库，是否同步更新对应题库中的题目？')
          if (shouldSync) {
            for (const bid of touchedBankIds) {
              const bankQuestions = await getQuestionBankQuestions(String(bid))
              const mapById = new Map(bankQuestions.map(q => [String(q.id), q]))
              for (const q of finalQuestionsForExam as any[]) {
                if (String(q.sourceBankId || '') !== String(bid) || !q.sourceBankQuestionId) continue
                if (mapById.has(String(q.sourceBankQuestionId))) {
                  mapById.set(String(q.sourceBankQuestionId), {
                    ...mapById.get(String(q.sourceBankQuestionId))!,
                    type: q.type,
                    content: q.content,
                    options: q.options,
                    correctAnswer: q.correctAnswer,
                    difficulty: q.difficulty,
                    score: (q as any).score,
                  })
                }
              }
              await updateQuestionBankApi(String(bid), { questions: Array.from(mapById.values()) as any })
            }
          }
        }
      } else {
        if (selectedFolderId) {
          const inFolder = await examsInFolderFromCourses(selectedFolderId, coursesForDefault, 'exam')
          if (inFolder.some(e => e.title.trim() === examTitle.trim())) {
            alert('该分类下已存在同名考试')
            setIsCreating(false)
            return
          }
        }

        let courseId = ''
        if (coursesForDefault.length > 0) {
          courseId = String(coursesForDefault[0].id)
        } else {
          const created = await createCourseApi({
            title: '通用考试',
            description: '系统自动生成的通用考试课程',
            published: false,
          })
          courseId = String(created.id)
        }

        const exam = await dataService.createExam(courseId, {
          courseId,
          title: examTitle,
          description: examDescription,
          difficulty: difficulty as 'easy' | 'medium' | 'hard',
          questionTypes,
          scoresPerType,
          passScore,
          duration: Math.max(1, Number(examDuration || 60)),
          published: false,
          assignedEmployees: [],
          ownerId: user?.id || '',
          folderId: selectedFolderId ?? undefined,
          category: selectedFolderName ?? undefined,
          examKind: 'exam',
          tabSwitchCheckEnabled: tabSwitchCheckEnabled && Number(tabSwitchLimit) > 0,
          tabSwitchLimit: Math.max(0, Number(tabSwitchLimit) || 0),
          maxRetakes: maxRetakes.trim() ? Math.max(0, parseInt(maxRetakes, 10) || 0) : undefined,
        })

        let finalQuestionsForExam = [...questionsForSave]

        if (syncToBankEnabled && effectiveSyncBankId) {
          finalQuestionsForExam = await syncQuestionsToBankAndMapSources(effectiveSyncBankId, finalQuestionsForExam)
        }
        await dataService.saveQuestionsAsync(exam.id, finalQuestionsForExam as any)
      }

      onExamCreated()
      onClose()
    } catch (error: unknown) {
      console.error(`保存${entityName}失败:`, error)
      const msg = error instanceof Error ? error.message : ''
      alert(msg || `${initialExam || initialQuestionBank ? '保存' : '创建'}${entityName}失败，请稍后重试`)
    } finally {
      setIsCreating(false)
    }
  }

  if (!isOpen) return null
  const totalExtractRequested = Object.values(extractMatrix).reduce((sum, n) => sum + Number(n || 0), 0)
  const editExamLikeBank = !!initialExam && !isQuestionBank
  const viewExamLikeBank = readOnly && editExamLikeBank

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-lg shadow-xl max-w-6xl w-full max-h-[90vh] overflow-y-auto">
        <div className="flex justify-between items-center p-6 border-b">
          <div>
            <h2 className="text-2xl font-bold text-gray-900">
              {viewExamLikeBank ? '查看考题' : (initialExam || initialQuestionBank ? `编辑${entityName}` : `创建新${entityName}`)}
            </h2>
            {!viewExamLikeBank && (
              <p className="text-gray-600 mt-1">
                {editExamLikeBank ? '按题库管理的修改方式直接编辑题目并保存' : `选择出题方式并设置${entityName}信息`}
              </p>
            )}
          </div>
          <Button variant="ghost" size="sm" onClick={onClose}>
            <X className="h-5 w-5" />
          </Button>
        </div>

        <div className="p-6 space-y-6">
          {/* 基本信息 */}
          {!viewExamLikeBank && <Card>
            <CardHeader>
              <CardTitle>{`${entityName}基本信息`}</CardTitle>
              <CardDescription>{`设置${entityName}标题和描述`}</CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <Label htmlFor="examTitle" className="flex items-center gap-1">
                  {`${entityName}标题`} <span className="text-red-500">*</span>
                </Label>
                <Input
                  id="examTitle"
                  placeholder="例如：React基础知识测试"
                  value={examTitle}
                  onChange={(e) => setExamTitle(e.target.value)}
                />
              </div>
              {!isQuestionBank && (
                <div>
                  <Label htmlFor="examDuration" className="text-gray-600">考试时间（分钟）</Label>
                  <Input
                    id="examDuration"
                    type="number"
                    min={1}
                    value={examDuration}
                    onChange={(e) => setExamDuration(Math.max(1, parseInt(e.target.value, 10) || 60))}
                  />
                </div>
              )}
              <div className="md:col-span-2">
                <Label htmlFor="examDescription" className="text-gray-600">{`${entityName}描述（选填）`}</Label>
                <Textarea
                  id="examDescription"
                  placeholder={isQuestionBank ? '描述该题库的用途与内容范围…' : '描述这个考试的目的和内容…'}
                  value={examDescription}
                  onChange={(e) => setExamDescription(e.target.value)}
                  rows={3}
                />
              </div>
              {!isQuestionBank && (
                <>
                  <div className="md:col-span-2 flex flex-wrap items-center gap-4 pt-2 border-t">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={tabSwitchCheckEnabled}
                        onChange={(e) => setTabSwitchCheckEnabled(e.target.checked)}
                        className="rounded text-indigo-600"
                      />
                      <span className="text-sm font-medium">切屏检测</span>
                    </label>
                    {tabSwitchCheckEnabled && (
                      <div className="flex items-center gap-2">
                        <Label htmlFor="tabSwitchLimit" className="text-sm text-gray-600">检测次数</Label>
                        <Input
                          id="tabSwitchLimit"
                          type="number"
                          min={0}
                          max={20}
                          value={tabSwitchLimit}
                          onChange={(e) => setTabSwitchLimit(Math.max(0, parseInt(e.target.value, 10) || 0))}
                          className="w-20"
                        />
                        <span className="text-xs text-gray-500">0 表示关闭；大于 0 时达到次数自动提交{entityName}</span>
                      </div>
                    )}
                    <p className="text-xs text-gray-500 w-full">开启后，员工答题时切屏将计次，达到次数将自动提交并退出；不勾选则不检测。</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 mt-3">
                    <div className="flex items-center gap-2">
                      <Label htmlFor="maxRetakes" className="text-sm text-gray-700">最大重考次数</Label>
                      <Input
                        id="maxRetakes"
                        type="number"
                        min={0}
                        placeholder="不填为无限次"
                        value={maxRetakes}
                        onChange={(e) => setMaxRetakes(e.target.value.replace(/\D/g, '').slice(0, 4))}
                        className="w-28"
                      />
                      <span className="text-xs text-gray-500">达到后无法再参与</span>
                    </div>
                  </div>
                </>
              )}
            </CardContent>
          </Card>}

          {/* 出题方式选择 */}
          {!editExamLikeBank && <Card>
            <CardHeader>
              <CardTitle>出题方式</CardTitle>
              <CardDescription>选择您想要的出题方式</CardDescription>
            </CardHeader>
            <CardContent>
              <div className={`grid grid-cols-1 ${isQuestionBank ? 'md:grid-cols-3' : 'md:grid-cols-4'} gap-4 mb-6`}>
                <Button
                  variant={activeTab === 'ai' ? 'default' : 'outline'}
                  className={`h-20 ${activeTab === 'ai' ? 'bg-purple-600 hover:bg-purple-700' : ''}`}
                  onClick={() => setActiveTab('ai')}
                >
                  <Bot className="h-5 w-5 mr-2" />
                  AI自助出题
                </Button>
                <Button
                  variant={activeTab === 'upload' ? 'default' : 'outline'}
                  className={`h-20 ${activeTab === 'upload' ? 'bg-green-600 hover:bg-green-700' : ''}`}
                  onClick={() => setActiveTab('upload')}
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
                {!isQuestionBank && (
                  <Button
                    variant={activeTab === 'bank_extract' ? 'default' : 'outline'}
                    className={`h-20 ${activeTab === 'bank_extract' ? 'bg-indigo-600 hover:bg-indigo-700 text-white' : ''}`}
                    onClick={() => setActiveTab('bank_extract')}
                  >
                    <Database className="h-5 w-5 mr-2" />
                    题库抽取
                  </Button>
                )}
              </div>

              {/* AI自助出题：编辑时等 generatorConfig 加载完成再挂载，避免默认值回写父状态 */}
              {activeTab === 'ai' && (
                (initialExam || initialQuestionBank) && examEditLoading ? (
                  <p className="text-sm text-muted-foreground py-8 text-center">正在加载出题配置…</p>
                ) : (
                  <AIQuestionGenerator
                    key={
                      initialExam
                        ? `edit-exam-${initialExam.examId}`
                        : initialQuestionBank
                          ? `edit-bank-${initialQuestionBank.bankId}`
                          : 'create'
                    }
                    onQuestionsGenerated={handleQuestionsGenerated}
                    initialConfig={initialExam || initialQuestionBank ? aiSeedConfig ?? undefined : undefined}
                    onConfigChange={handleAiConfigChange}
                    showScoreConfig={!isQuestionBank}
                  />
                )
              )}

              {/* 批量上传 */}
              {activeTab === 'upload' && (
                <div className="space-y-2">
                  <CSVFileUpload onCSVUpload={handleCSVUpload} includeScoreColumn={!isQuestionBank} />
                  {!isQuestionBank && (
                    <p className="text-sm text-gray-600">
                      考试 CSV 须含「难度」「分值」列；上传后可在下方「题目列表」中逐题修改。试卷总分与及格线见「试卷分值与及格」；保存时可勾选同步到题库。
                    </p>
                  )}
                </div>
              )}

              {/* 人工在线编辑 */}
              {activeTab === 'manual' && (
                <div className="space-y-4">
                  <div className="flex justify-between items-center">
                    <h3 className="text-lg font-semibold">人工在线编辑</h3>
                    <Button
                      onClick={handleManualQuestionAdd}
                      disabled={!isQuestionBank && aiQuestionsLocked}
                      className="bg-blue-600 hover:bg-blue-700 text-white"
                    >
                      <Edit3 className="h-4 w-4 mr-2" />
                      添加题目
                    </Button>
                  </div>
                  {questions.length === 0 && (
                    <div className="text-center py-8 text-gray-500 border-2 border-dashed border-gray-300 rounded-lg">
                      <FileText className="h-12 w-12 mx-auto text-gray-400 mb-4" />
                      <p>暂无题目，请点击"添加题目"开始创建</p>
                    </div>
                  )}
                </div>
              )}

              {!isQuestionBank && activeTab === 'bank_extract' && (
                <div className="space-y-4 border rounded-md p-4 bg-indigo-50/30">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <Label>题库目录</Label>
                      <Select
                        open={extractFolderSelectOpen}
                        onOpenChange={setExtractFolderSelectOpen}
                        value={extractBankFolderId || '__NONE__'}
                        onValueChange={(v) => {
                          setExtractBankFolderId(v === '__NONE__' ? '' : v)
                          setExtractBankId('')
                        }}
                      >
                        <SelectTrigger className="h-9">
                          <span className="truncate text-left">{selectedExtractFolderLabel}</span>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__NONE__">全部目录</SelectItem>
                          {extractFolderTree.map((f) => (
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
                                  setExpandedExtractFolderIds(prev => {
                                    const n = new Set(prev)
                                    if (n.has(f.id)) n.delete(f.id)
                                    else n.add(f.id)
                                    return n
                                  })
                                }}
                                aria-label={f.hasChildren ? '展开或收起子目录' : '无子目录'}
                              >
                                {f.hasChildren ? (expandedExtractFolderIds.has(f.id) ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />) : <span>•</span>}
                              </button>
                              <button
                                type="button"
                                className={`flex-1 text-left truncate ${f.disabled ? 'text-gray-400' : 'hover:text-blue-700'}`}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => {
                                  if (f.disabled) return
                                  setExtractBankFolderId(f.id)
                                  setExtractBankId('')
                                  setExtractFolderSelectOpen(false)
                                }}
                                title={f.name}
                              >
                                {f.name}
                              </button>
                              {extractBankFolderId === f.id && <Check className="h-3.5 w-3.5 text-blue-600" />}
                            </div>
                          ))}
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
                          {availableBanksForExtract.map(b => <SelectItem key={b.id} value={b.id}>{b.title}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <div className="text-sm text-gray-600">配置每种题型/难度的抽取数量：</div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {(['single', 'multiple', 'true_false'] as const).map(t => (
                      <div key={t} className="border rounded p-3 bg-white">
                        <div className="flex items-center justify-between gap-2 mb-2">
                          <div className="font-medium">{t === 'single' ? '单选题' : t === 'multiple' ? '多选题' : '判断题'}</div>
                          <div className="flex items-center gap-2">
                            <span className="text-xs text-gray-500">分值</span>
                            <Input
                              type="number"
                              min={0}
                              className="w-20 h-8"
                              value={String(
                                t === 'single'
                                  ? extractScoresPerType.single
                                  : t === 'multiple'
                                    ? extractScoresPerType.multiple
                                    : extractScoresPerType.trueFalse
                              )}
                              onChange={e => {
                                const v = Math.max(0, parseFloat(e.target.value || '0') || 0)
                                setExtractScoresPerType(prev => ({
                                  ...prev,
                                  ...(t === 'single'
                                    ? { single: v }
                                    : t === 'multiple'
                                      ? { multiple: v }
                                      : { trueFalse: v }),
                                }))
                              }}
                            />
                          </div>
                        </div>
                        {(['easy', 'medium', 'hard'] as const).map(d => (
                          <div key={d} className="flex items-center justify-between gap-2 mb-2">
                            <span className="text-sm">{d === 'easy' ? '简单' : d === 'hard' ? '困难' : '中等'}</span>
                            <Input
                              type="number"
                              min={0}
                              className="w-24 h-8"
                              value={String(extractMatrix[keyOfExtract(t, d)] ?? 0)}
                              onChange={e => setExtractCount(t, d, parseInt(e.target.value || '0', 10))}
                            />
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <p className="text-xs text-gray-500">点击右下角创建考试时将先校验题库余量，不足会提示具体缺口。</p>
                    <div className="flex items-center gap-2 text-sm font-medium text-indigo-700">
                      <span>总分 {totalExtractPoints}</span>
                      <span className="text-gray-400">|</span>
                      <span className="whitespace-nowrap">及格分</span>
                      <Input
                        type="number"
                        min={0}
                        className={`w-24 h-8 bg-white ${extractPassScoreInvalid ? 'border-red-500 text-red-600' : ''}`}
                        value={extractPassScore}
                        onChange={(e) => {
                          setIsExtractPassScoreAuto(false)
                          setExtractPassScore(e.target.value)
                        }}
                      />
                      <span className="text-xs text-gray-500 whitespace-nowrap">默认约 60%</span>
                    </div>
                  </div>
                  {extractPassScoreInvalid && (
                    <p className="text-xs text-red-600 mt-1">及格分数须在 0～{Math.max(0, totalExtractPoints)} 分之间（含边界）。</p>
                  )}
                </div>
              )}
            </CardContent>
          </Card>}

          {!isQuestionBank && (
            <Card>
              <CardHeader>
                <CardTitle>同步到题库（可选）</CardTitle>
                <CardDescription>将当前生成题目同步到指定题库；重复题会自动去重并保留最新</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <label className="inline-flex items-center gap-2">
                  <input type="checkbox" checked={syncToBankEnabled} onChange={e => setSyncToBankEnabled(e.target.checked)} />
                  <span className="text-sm">创建/保存后同步到题库</span>
                </label>
                {syncToBankEnabled && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <Label>题库目录</Label>
                      <Select
                        open={syncFolderSelectOpen}
                        onOpenChange={setSyncFolderSelectOpen}
                        value={syncBankFolderId || '__NONE__'}
                        onValueChange={(v) => {
                          setSyncBankFolderId(v === '__NONE__' ? '' : v)
                          setSyncBankId('')
                        }}
                      >
                        <SelectTrigger className="h-9">
                          <span className="truncate text-left">{selectedSyncFolderLabel}</span>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__NONE__">全部目录</SelectItem>
                          {syncFolderTree.map((f) => (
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
                                  setExpandedSyncFolderIds(prev => {
                                    const n = new Set(prev)
                                    if (n.has(f.id)) n.delete(f.id)
                                    else n.add(f.id)
                                    return n
                                  })
                                }}
                                aria-label={f.hasChildren ? '展开或收起子目录' : '无子目录'}
                              >
                                {f.hasChildren ? (expandedSyncFolderIds.has(f.id) ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />) : <span>•</span>}
                              </button>
                              <button
                                type="button"
                                className={`flex-1 text-left truncate ${f.disabled ? 'text-gray-400' : 'hover:text-blue-700'}`}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => {
                                  if (f.disabled) return
                                  setSyncBankFolderId(f.id)
                                  setSyncBankId('')
                                  setSyncFolderSelectOpen(false)
                                }}
                                title={f.name}
                              >
                                {f.name}
                              </button>
                              {syncBankFolderId === f.id && <Check className="h-3.5 w-3.5 text-blue-600" />}
                            </div>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label>题库</Label>
                      <Select value={syncBankId || '__NONE__'} onValueChange={(v) => setSyncBankId(v === '__NONE__' ? '' : v)}>
                        <SelectTrigger><SelectValue placeholder="选择题库" /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__NONE__">请选择</SelectItem>
                          <SelectItem value="__NEW__">+ 新建题库</SelectItem>
                          {availableBanksForSync.map(b => <SelectItem key={b.id} value={b.id}>{b.title}</SelectItem>)}
                        </SelectContent>
                      </Select>
                      {syncBankId === '__NEW__' && (
                        <Input
                          className="mt-2"
                          placeholder="输入新题库名称"
                          value={syncNewBankTitle}
                          onChange={(e) => setSyncNewBankTitle(e.target.value)}
                        />
                      )}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {/* 题目列表：编辑考试时固定显示题库管理同款编辑区 */}
          {(editExamLikeBank || questions.length > 0) && (
            <Card>
              <CardHeader>
                <div className="flex justify-between items-center">
                  <div>
                    <CardTitle>题目列表</CardTitle>
                    <CardDescription>
                      已配置 {questions.length} 道题目
                      {aiQuestionsLocked
                        ? `，生成中（${aiProgress.generated}/${aiProgress.total}），当前不可编辑`
                        : viewExamLikeBank
                          ? ''
                          : editExamLikeBank
                            ? '，可按题库管理样式直接编辑'
                            : '，可编辑或继续添加'}
                    </CardDescription>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <QuestionsEditorLikeBank
                  mode={viewExamLikeBank ? 'view' : 'edit'}
                  locked={aiQuestionsLocked}
                  questions={questions}
                  onChange={setQuestions}
                  onAddQuestion={viewExamLikeBank ? undefined : handleManualQuestionAdd}
                  hideTopBar={false}
                />
              </CardContent>
            </Card>
          )}

          {!isQuestionBank && !viewExamLikeBank && (editExamLikeBank || questions.length > 0) && (
            <Card>
              <CardHeader>
                <CardTitle>试卷分值与及格</CardTitle>
                <CardDescription>
                  总分由各题「分值」相加；未填分值的题按题型默认（单选 {examScoreFallback.single} / 多选 {examScoreFallback.multiple} / 判断{' '}
                  {examScoreFallback.trueFalse}）计入。及格分默认约为总分的 60%，未手动修改时会随总分变化自动更新；可随时改写。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap gap-6 text-sm">
                  <div>
                    <span className="text-gray-600">试卷总分：</span>
                    <span className="font-semibold text-indigo-700">{derivedPaperMetrics.totalPoints}</span> 分
                  </div>
                  <div>
                    <span className="text-gray-600">题型数量：</span>
                    <span className="font-medium">
                      单选 {derivedPaperMetrics.questionTypes.single} · 多选 {derivedPaperMetrics.questionTypes.multiple} · 判断{' '}
                      {derivedPaperMetrics.questionTypes.trueFalse}
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap items-end gap-3">
                  <div>
                    <Label htmlFor="examPassScore">及格分数</Label>
                    <Input
                      id="examPassScore"
                      type="number"
                      min={0}
                      max={derivedPaperMetrics.totalPoints}
                      className={`w-32 mt-1 ${paperPassScoreInvalid ? 'border-red-500 text-red-600' : ''}`}
                      value={examPassScoreDraft}
                      onChange={(e) => {
                        examPassScoreTouchedRef.current = true
                        setExamPassScoreDraft(e.target.value)
                      }}
                    />
                  </div>
                  <p className="text-xs text-gray-500 pb-1">默认约为总分的 60%，可修改；须在 0～试卷总分之间；与员工端「是否合格」判定一致。</p>
                  {paperPassScoreInvalid && (
                    <p className="text-xs text-red-600 pb-1">
                      及格分数须在 0～{Math.max(0, derivedPaperMetrics.totalPoints)} 分之间（含边界）。
                    </p>
                  )}
                </div>
              </CardContent>
            </Card>
          )}

          {/* 操作按钮 */}
          {viewExamLikeBank ? (
            <div className="flex justify-end">
              <Button variant="outline" onClick={onClose}>关闭</Button>
            </div>
          ) : (
            <div className="flex justify-between">
              <Button variant="outline" onClick={onClose}>
                取消
              </Button>
              <Button
                className="bg-indigo-600 hover:bg-indigo-700 text-white"
                onClick={handleCreateExam}
                disabled={
                  isCreating ||
                  (!isQuestionBank && aiQuestionsLocked) ||
                  extractPassScoreInvalid ||
                  paperPassScoreInvalid ||
                  (editExamLikeBank
                    ? questions.length === 0
                    : activeTab === 'bank_extract'
                    ? (!extractBankId || totalExtractRequested <= 0)
                    : questions.length === 0) ||
                  (!isQuestionBank && syncToBankEnabled && (!syncBankId || (syncBankId === '__NEW__' && !syncNewBankTitle.trim())))
                }
              >
                {isCreating ? (
                  <>
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                    保存中...
                  </>
                ) : (
                  `${initialExam || initialQuestionBank ? '保存' : '创建'}${entityName}`
                )}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}