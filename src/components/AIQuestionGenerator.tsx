import { useState, useEffect, useRef, useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Bot, FileText, Sparkles, Loader2, Trash2, X, ChevronRight, ChevronDown, Check } from 'lucide-react'
import { apiUrl } from '@/config'
import { aiService } from '@/services/aiService'
import FileUpload from './FileUpload'
import { getKnowledgeFolders, getKnowledgeAssets, createKnowledgeAsset } from '@/services/courseApi'
import { useAuthStore } from '@/store/authStore'

/** 考试管理/课时设置考试中用：仅向大模型传递难度、题型数量、自定义要求(可选)、上传文件内容(可选)；不传考试标题、考试描述 */
interface AIQuestionGeneratorProps {
  onQuestionsGenerated: (
    questions: any[],
    meta?: { locked?: boolean; generated?: number; total?: number; done?: boolean }
  ) => void
  initialConfig?: {
    difficulty?: 'easy' | 'medium' | 'hard'
    questionTypes?: { single?: number; multiple?: number; trueFalse?: number }
    scoresPerType?: { single?: number; multiple?: number; trueFalse?: number }
    passScore?: number
  }
  onConfigChange?: (config: {
    difficulty: 'easy' | 'medium' | 'hard'
    questionTypes: { single: number; multiple: number; trueFalse: number }
    scoresPerType: { single: number; multiple: number; trueFalse: number }
    passScore: number
  }) => void
  showScoreConfig?: boolean
}

type UploadItem =
  | { type: 'local'; file: File }
  | { type: 'knowledge'; asset: { id: string; name: string; url: string; [k: string]: any } }

function parseNum(s: string, def: number): number {
  if (s === '') return def
  const n = parseInt(s, 10)
  return Number.isNaN(n) ? def : n
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 合格分默认值：总分 60% 四舍五入为整数，限制在 1～总分（总分>0） */
function getDefaultPassScore(total: number): number {
  if (total <= 0) return 0
  const v = Math.round(total * 0.6)
  return Math.min(total, Math.max(1, v))
}

function serializeInitialConfig(c: NonNullable<AIQuestionGeneratorProps['initialConfig']>): string {
  return JSON.stringify({
    d: c.difficulty ?? null,
    s: c.questionTypes?.single ?? null,
    m: c.questionTypes?.multiple ?? null,
    t: c.questionTypes?.trueFalse ?? null,
    ss: c.scoresPerType?.single ?? null,
    sm: c.scoresPerType?.multiple ?? null,
    st: c.scoresPerType?.trueFalse ?? null,
    p: c.passScore ?? null,
  })
}

export default function AIQuestionGenerator({ onQuestionsGenerated, initialConfig, onConfigChange, showScoreConfig = true }: AIQuestionGeneratorProps) {
  const { user } = useAuthStore()
  const onConfigChangeRef = useRef(onConfigChange)
  onConfigChangeRef.current = onConfigChange

  const [difficulty, setDifficulty] = useState('medium')
  const [singleCount, setSingleCount] = useState('3')
  const [multipleCount, setMultipleCount] = useState('2')
  const [trueFalseCount, setTrueFalseCount] = useState('2')
  const [singleScore, setSingleScore] = useState('10')
  const [multipleScore, setMultipleScore] = useState('10')
  const [trueFalseScore, setTrueFalseScore] = useState('10')
  const [customInstructions, setCustomInstructions] = useState('')
  const [uploadedFiles, setUploadedFiles] = useState<UploadItem[]>([])
  const [uploadSource, setUploadSource] = useState<'local' | 'knowledge'>('local')
  const [syncToKnowledge, setSyncToKnowledge] = useState(false)
  const [syncKnowledgeFolderId, setSyncKnowledgeFolderId] = useState<string>('none')
  const [knowledgeFolders, setKnowledgeFolders] = useState<any[]>([])
  const [knowledgeAssets, setKnowledgeAssets] = useState<any[]>([])
  const [showKnowledgePicker, setShowKnowledgePicker] = useState(false)
  const [selectedKnowledgeIds, setSelectedKnowledgeIds] = useState<Set<string>>(new Set())
  const [syncFolderSelectOpen, setSyncFolderSelectOpen] = useState(false)
  const [expandedSyncFolderIds, setExpandedSyncFolderIds] = useState<Set<string>>(new Set())
  const [isGenerating, setIsGenerating] = useState(false)
  const [progressGenerated, setProgressGenerated] = useState(0)
  const [progressTotal, setProgressTotal] = useState(0)
  const [autoPassScore, setAutoPassScore] = useState(true)
  const lastInitialConfigKey = useRef('')

  const totalScore = showScoreConfig
    ? (
      parseNum(singleCount, 0) * parseNum(singleScore, 10) +
      parseNum(multipleCount, 0) * parseNum(multipleScore, 10) +
      parseNum(trueFalseCount, 0) * parseNum(trueFalseScore, 10)
    )
    : 0
  const defaultPassScore = getDefaultPassScore(totalScore)
  const [passScore, setPassScore] = useState(String(defaultPassScore))

  useEffect(() => {
    if (!autoPassScore) return
    setPassScore(String(getDefaultPassScore(totalScore)))
  }, [totalScore, autoPassScore])

  useEffect(() => {
    if (!initialConfig) {
      setAutoPassScore(true)
      lastInitialConfigKey.current = ''
      return
    }
    const key = serializeInitialConfig(initialConfig)
    if (key === lastInitialConfigKey.current) return
    lastInitialConfigKey.current = key

    if (initialConfig.difficulty) setDifficulty(initialConfig.difficulty)
    if (initialConfig.questionTypes) {
      if (typeof initialConfig.questionTypes.single === 'number') setSingleCount(String(initialConfig.questionTypes.single))
      if (typeof initialConfig.questionTypes.multiple === 'number') setMultipleCount(String(initialConfig.questionTypes.multiple))
      if (typeof initialConfig.questionTypes.trueFalse === 'number') setTrueFalseCount(String(initialConfig.questionTypes.trueFalse))
    }
    if (initialConfig.scoresPerType) {
      if (typeof initialConfig.scoresPerType.single === 'number') setSingleScore(String(initialConfig.scoresPerType.single))
      if (typeof initialConfig.scoresPerType.multiple === 'number') setMultipleScore(String(initialConfig.scoresPerType.multiple))
      if (typeof initialConfig.scoresPerType.trueFalse === 'number') setTrueFalseScore(String(initialConfig.scoresPerType.trueFalse))
    }
    if (typeof initialConfig.passScore === 'number') {
      setPassScore(String(initialConfig.passScore))
      setAutoPassScore(false)
    } else {
      setAutoPassScore(true)
    }
  }, [initialConfig])

  useEffect(() => {
    // 目录/素材需要在三种场景可用：
    // 1) 打开知识库选择弹窗
    // 2) 切到“知识库选择”上传源
    // 3) 本地上传时勾选“同步到知识库”（需要目录下拉）
    if (showKnowledgePicker || uploadSource === 'knowledge' || syncToKnowledge) {
      Promise.all([getKnowledgeFolders(), getKnowledgeAssets()]).then(([folders, assets]) => {
        setKnowledgeFolders(folders)
        setKnowledgeAssets(assets)
      }).catch(() => {})
    }
  }, [showKnowledgePicker, uploadSource, syncToKnowledge])

  const passScoreNum = parseNum(passScore, 0)
  const passScoreInvalid = totalScore > 0
    ? passScoreNum > totalScore || passScoreNum <= 0
    : passScoreNum < 0

  const operableKnowledgeFolders = useMemo(() => {
    const isAdmin = user?.role === 'admin'
    const owned = (f: any) => isAdmin || String(f?.ownerId || '') === String(user?.id || '')
    return (knowledgeFolders || []).filter(owned)
  }, [knowledgeFolders, user?.id, user?.role])

  const syncFolderTree = useMemo(() => {
    const byParent = new Map<string | null, any[]>()
    for (const f of operableKnowledgeFolders) {
      const pid = f?.parentId ? String(f.parentId) : null
      const arr = byParent.get(pid) || []
      arr.push(f)
      byParent.set(pid, arr)
    }
    for (const [, arr] of byParent) {
      arr.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
    }
    const rows: Array<{ id: string; name: string; depth: number; hasChildren: boolean }> = []
    const walk = (pid: string | null, depth: number) => {
      for (const node of (byParent.get(pid) || [])) {
        const id = String(node.id)
        const hasChildren = (byParent.get(id) || []).length > 0
        rows.push({ id, name: String(node.name || '未命名'), depth, hasChildren })
        if (hasChildren && expandedSyncFolderIds.has(id)) walk(id, depth + 1)
      }
    }
    walk(null, 0)
    return rows
  }, [operableKnowledgeFolders, expandedSyncFolderIds])

  const syncFolderLabelMap = useMemo(() => {
    const byParent = new Map<string | null, any[]>()
    for (const f of operableKnowledgeFolders) {
      const pid = f?.parentId ? String(f.parentId) : null
      const arr = byParent.get(pid) || []
      arr.push(f)
      byParent.set(pid, arr)
    }
    for (const [, arr] of byParent) {
      arr.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
    }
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

  const selectedSyncFolderLabel = syncKnowledgeFolderId === 'none'
    ? '根目录'
    : (syncFolderLabelMap.get(syncKnowledgeFolderId) || '选择同步目录（可为空）')

  useEffect(() => {
    const cb = onConfigChangeRef.current
    if (!cb) return
    cb({
      difficulty: (difficulty === 'easy' || difficulty === 'hard' ? difficulty : 'medium'),
      questionTypes: {
        single: parseNum(singleCount, 0),
        multiple: parseNum(multipleCount, 0),
        trueFalse: parseNum(trueFalseCount, 0),
      },
      scoresPerType: {
        single: showScoreConfig ? parseNum(singleScore, 10) : 0,
        multiple: showScoreConfig ? parseNum(multipleScore, 10) : 0,
        trueFalse: showScoreConfig ? parseNum(trueFalseScore, 10) : 0,
      },
      passScore: showScoreConfig ? parseNum(passScore, 0) : 0,
    })
  }, [
    difficulty,
    singleCount,
    multipleCount,
    trueFalseCount,
    singleScore,
    multipleScore,
    trueFalseScore,
    passScore,
    showScoreConfig,
  ])

  const handleGenerateQuestions = async () => {
    if (uploadedFiles.length === 0 && !(customInstructions || '').trim()) {
      alert('自定义要求与文件至少需要填写一项，请填写自定义要求或选择/上传文件后再生成题目。')
      return
    }
    setIsGenerating(true)

    try {
      const filePaths: string[] = []
      const fileUrls: string[] = []
      const localCachePaths: string[] = []
      const base = apiUrl || ''

      for (const item of uploadedFiles) {
        if (item.type === 'knowledge') {
          // 本地存储：优先使用绝对磁盘路径（localCachePath），避免 HTTP 下载
          const localPath = item.asset.localCachePath || ''
          if (localPath && localPath.startsWith('/')) {
            localCachePaths.push(localPath)
          } else if (item.asset.url) {
            const url = item.asset.url.startsWith('http') ? item.asset.url : `${base.replace(/\/$/, '')}${item.asset.url}`
            fileUrls.push(url)
          }
          continue
        }
        const formData = new FormData()
        formData.append('file', item.file)
        const uploadRes = await fetch(`${base}/api/upload`, { method: 'POST', body: formData })
        if (!uploadRes.ok) {
          const err = await uploadRes.json().catch(() => ({}))
          throw new Error(err.detail || '文件上传失败')
        }
        const uploadData = await uploadRes.json()
        // 本地存储：用 localCachePath（绝对路径）或 filePaths（文件名）；S3 等外链：用 fileUrls
        if (uploadData?.localCachePath && String(uploadData.localCachePath).startsWith('/')) {
          localCachePaths.push(uploadData.localCachePath)
        } else if (uploadData?.url && String(uploadData.url).startsWith('http')) {
          fileUrls.push(uploadData.url)
        } else if (uploadData?.id) {
          filePaths.push(uploadData.id)
        }
        if (syncToKnowledge && uploadData?.url) {
          try {
            await createKnowledgeAsset({
              name: item.file.name,
              type: (item.file.type || 'application/octet-stream').slice(0, 64),
              size: Number(uploadData.size ?? item.file.size ?? 0),
              url: uploadData.url,
              previewPath: uploadData.previewPath || null,
              localCachePath: uploadData.localCachePath || null,
              folderId: syncKnowledgeFolderId !== 'none' ? syncKnowledgeFolderId : null,
            })
          } catch {
            /* ignore per-file upload errors */
          }
        }
      }

      const request = {
        difficulty: difficulty as 'easy' | 'medium' | 'hard',
        questionTypes: {
          single: parseNum(singleCount, 0),
          multiple: parseNum(multipleCount, 0),
          trueFalse: parseNum(trueFalseCount, 0)
        },
        customInstructions: customInstructions.trim() || undefined,
        ...(filePaths.length ? { filePaths } : {}),
        ...(fileUrls.length ? { fileUrls } : {}),
        ...(localCachePaths.length ? { localCachePaths } : {}),
      }
      const totalRequested = parseNum(singleCount, 0) + parseNum(multipleCount, 0) + parseNum(trueFalseCount, 0)
      setProgressGenerated(0)
      setProgressTotal(totalRequested)

      const jobId = await aiService.startGenerateQuestionsJob(request)
      let rounds = 0
      while (true) {
        rounds += 1
        const job = await aiService.getGenerateQuestionsJob(jobId)
        setProgressGenerated(job.generated || job.questions.length || 0)
        setProgressTotal(job.total || totalRequested)
        onQuestionsGenerated(job.questions, {
          locked: job.status === 'running',
          generated: job.generated || job.questions.length || 0,
          total: job.total || totalRequested,
          done: job.status === 'done',
        })
        if (job.status === 'done') {
          alert(`AI 已完成全部生成（${job.questions.length}/${job.total || totalRequested} 题），现在可以编辑。`)
          break
        }
        if (job.status === 'error') {
          throw new Error(job.error || 'AI生成任务失败')
        }
        await sleep(Math.min(1200 + rounds * 100, 3000))
      }
    } catch (error: any) {
      console.error('AI生成题目失败:', error)
      const message = error?.message || 'AI生成题目失败，请检查网络连接和API配置'
      alert(message)
    } finally {
      setIsGenerating(false)
    }
  }

  const handleFileUpload = async (file: File) => {
    setUploadedFiles(prev => [...prev, { type: 'local', file }])
  }

  const removeUploadItem = (index: number) => {
    setUploadedFiles(prev => prev.filter((_, i) => i !== index))
  }

  const confirmKnowledgeSelection = () => {
    const toAdd = knowledgeAssets.filter(a => selectedKnowledgeIds.has(String(a.id)))
    setUploadedFiles(prev => [...prev, ...toAdd.map(a => ({ type: 'knowledge' as const, asset: { id: String(a.id), name: a.name, url: a.url, ...a } }))])
    setSelectedKnowledgeIds(new Set())
    setShowKnowledgePicker(false)
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center space-x-3">
          <Sparkles className="h-6 w-6 text-purple-600" />
          <span>AI 智能出题</span>
          <Bot className="h-5 w-5 text-blue-600" />
        </CardTitle>
        <CardDescription>
          使用 AI 技术快速生成高质量的考试题目
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <Label htmlFor="difficulty">难度级别</Label>
            <Select value={difficulty} onValueChange={setDifficulty}>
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
              value={customInstructions}
              onChange={(e) => setCustomInstructions(e.target.value)}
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
              value={singleCount}
              onChange={(e) => setSingleCount(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="multipleCount">多选题数量</Label>
            <Input
              id="multipleCount"
              type="number"
              min="0"
              value={multipleCount}
              onChange={(e) => setMultipleCount(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="trueFalseCount">判断题数量</Label>
            <Input
              id="trueFalseCount"
              type="number"
              min="0"
              value={trueFalseCount}
              onChange={(e) => setTrueFalseCount(e.target.value)}
            />
          </div>
        </div>

        {showScoreConfig && (
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div>
            <Label htmlFor="singleScore">单选题每题分值</Label>
            <Input
              id="singleScore"
              type="number"
              min={1}
              value={singleScore}
              onChange={(e) => setSingleScore(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="multipleScore">多选题每题分值</Label>
            <Input
              id="multipleScore"
              type="number"
              min={1}
              value={multipleScore}
              onChange={(e) => setMultipleScore(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="trueFalseScore">判断题每题分值</Label>
            <Input
              id="trueFalseScore"
              type="number"
              min={1}
              value={trueFalseScore}
              onChange={(e) => setTrueFalseScore(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="passScore">合格分数</Label>
            <Input
              id="passScore"
              type="number"
              min={0}
              value={passScore}
              onChange={(e) => {
                setAutoPassScore(false)
                setPassScore(e.target.value)
              }}
              className={passScoreInvalid ? 'border-red-500 text-red-600' : undefined}
            />
            {passScoreInvalid ? (
              <p className="text-sm text-red-600 mt-1">
                {totalScore > 0 ? `范围: 1-${totalScore}` : '范围: >=0'}
              </p>
            ) : (
              <p className="text-sm text-muted-foreground mt-1">
                默认约为总分 60%（四舍五入取整）；可在范围内修改：{totalScore > 0 ? `1～${totalScore}` : '>=0'}
              </p>
            )}
          </div>
          </div>
        )}

        <div className="space-y-3">
          <Label>文档上传</Label>
          <div className="rounded-lg border p-3 bg-gray-50 space-y-3">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant={uploadSource === 'local' ? 'default' : 'outline'}
                onClick={() => setUploadSource('local')}
              >
                本地上传
              </Button>
              <Button
                type="button"
                size="sm"
                variant={uploadSource === 'knowledge' ? 'default' : 'outline'}
                onClick={() => setUploadSource('knowledge')}
              >
                知识库选择
              </Button>
            </div>
            {uploadSource === 'local' ? (
              <>
                <FileUpload variant="exam" onFileUpload={handleFileUpload} />
                <label className="inline-flex items-center gap-2 text-xs text-gray-700">
                  <input
                    type="checkbox"
                    checked={syncToKnowledge}
                    onChange={(e) => setSyncToKnowledge(e.target.checked)}
                  />
                  本地上传后同步到知识库
                </label>
                {syncToKnowledge && (
                  <>
                    <Select
                      open={syncFolderSelectOpen}
                      onOpenChange={setSyncFolderSelectOpen}
                      value={syncKnowledgeFolderId}
                      onValueChange={setSyncKnowledgeFolderId}
                    >
                      <SelectTrigger className="h-8 w-48">
                        <span className="truncate text-left">{selectedSyncFolderLabel}</span>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">根目录</SelectItem>
                        {syncFolderTree.map((f) => (
                          <div key={f.id} className="flex items-center gap-1 px-2 py-1.5 text-sm">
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
                              className="flex-1 text-left truncate hover:text-blue-700"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => {
                                setSyncKnowledgeFolderId(f.id)
                                setSyncFolderSelectOpen(false)
                              }}
                              title={f.name}
                            >
                              {f.name}
                            </button>
                            {syncKnowledgeFolderId === f.id && <Check className="h-3.5 w-3.5 text-blue-600" />}
                          </div>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-[11px] text-gray-500">只展示有权限操作的目录</p>
                  </>
                )}
              </>
            ) : (
              <Button type="button" variant="outline" size="sm" onClick={() => setShowKnowledgePicker(true)}>
                从知识库选择文件（可多选）
              </Button>
            )}
          </div>
          {uploadedFiles.length > 0 && (
            <div>
              <Label className="text-xs font-medium text-gray-700 mb-2 block">已选文件（可删除）</Label>
              <div className="space-y-2">
                {uploadedFiles.map((item, index) => (
                  <div key={`${item.type}-${index}`} className="flex items-center justify-between gap-2 bg-white border rounded-lg p-2 overflow-hidden">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <FileText className="h-4 w-4 text-gray-500 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium truncate" title={item.type === 'local' ? item.file.name : item.asset.name}>
                          {item.type === 'local' ? item.file.name : item.asset.name}
                        </div>
                        {item.type === 'local' && (
                          <div className="text-xs text-gray-500">
                            {(item.file.size / (1024 * 1024)).toFixed(2)} MB
                          </div>
                        )}
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-red-600 hover:text-red-700 hover:bg-red-50 shrink-0"
                      onClick={() => removeUploadItem(index)}
                    >
                      <Trash2 className="h-4 w-4 mr-1" />
                      删除
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div>
          <Label>生成预览</Label>
          <div className="bg-gray-50 p-4 rounded-lg">
            <p className="text-sm text-gray-600 mb-2">
              难度: {difficulty === 'easy' ? '简单' : difficulty === 'hard' ? '困难' : '中等'}
            </p>
            <p className="text-sm text-gray-600 mb-1">
              单选题: {singleCount} 题
            </p>
            <p className="text-sm text-gray-600 mb-1">
              多选题: {multipleCount} 题
            </p>
            <p className="text-sm text-gray-600 mb-1">
              判断题: {trueFalseCount} 题
            </p>
            <p className="text-sm text-gray-600">
              总计: {parseNum(singleCount, 0) + parseNum(multipleCount, 0) + parseNum(trueFalseCount, 0)} 题
            </p>
            {showScoreConfig && (
              <>
                <p className="text-sm text-gray-600">总分: {totalScore} 分</p>
                <p className="text-sm text-gray-600 mt-2">
                  单选题每题 {singleScore} 分，多选题每题 {multipleScore} 分，判断题每题 {trueFalseScore} 分
                </p>
                <p className="text-sm text-gray-600">
                  合格分数: {passScore} 分
                </p>
              </>
            )}
            {uploadedFiles.length > 0 && (
              <p className="text-sm text-green-600 mt-2">
                ✓ 已选 {uploadedFiles.length} 个文件
              </p>
            )}
            {isGenerating && (
              <p className="text-sm text-purple-700 mt-2">
                生成进度：已生成 {progressGenerated} / {progressTotal} 题（生成中，题目列表暂不可编辑）
              </p>
            )}
          </div>
        </div>

        <div className="flex gap-3">
          <Button
            onClick={handleGenerateQuestions}
            disabled={isGenerating}
            className="bg-purple-600 hover:bg-purple-700 flex-1"
          >
            {isGenerating ? (
              <>
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                生成中...
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4 mr-2" />
                生成题目
              </>
            )}
          </Button>
          <Button variant="outline">
            清空设置
          </Button>
        </div>

        <div className="text-xs text-gray-500 text-center">
          💡 提示: AI 生成的题目仅供参考，建议根据实际情况进行调整和优化
        </div>

        {showKnowledgePicker && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
            <div className="bg-white rounded-lg w-full max-w-3xl max-h-[80vh] overflow-hidden flex flex-col">
              <div className="p-4 border-b flex items-center justify-between">
                <h3 className="font-semibold">从知识库选择文件（可多选）</h3>
                <Button variant="ghost" size="icon" onClick={() => { setShowKnowledgePicker(false); setSelectedKnowledgeIds(new Set()) }}>
                  <X className="h-4 w-4" />
                </Button>
              </div>
              <div className="p-4 overflow-y-auto space-y-2">
                {knowledgeAssets.map((a: any) => {
                  const checked = selectedKnowledgeIds.has(String(a.id))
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
                          setSelectedKnowledgeIds(prev => {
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
              <div className="p-3 border-t flex justify-end gap-2">
                <Button variant="outline" onClick={() => { setShowKnowledgePicker(false); setSelectedKnowledgeIds(new Set()) }}>取消</Button>
                <Button onClick={confirmKnowledgeSelection}>确定</Button>
              </div>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}