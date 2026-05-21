import { Question } from '@/types/exam'
import { apiUrl } from '@/config'

/** AI 出题请求：仅传自定义要求、参考内容（或 filePaths）、题型数量、难度 */
export interface QuestionGenerationRequest {
  difficulty: 'easy' | 'medium' | 'hard'
  questionTypes: {
    single: number
    multiple: number
    trueFalse: number
  }
  customInstructions?: string
  /** 参考内容（考试管理：上传文件的文本；课时：课时文档内容或可选上传的文本） */
  content?: string
  /** 课时文档在 uploads 下的文件名，后端从磁盘读取并提取文本（含 PDF） */
  filePaths?: string[]
  /** 知识库等外链文件 URL，后端下载后提取文本 */
  fileUrls?: string[]
  /** 本地存储的绝对磁盘路径，后端直接读取（无需 HTTP 下载） */
  localCachePaths?: string[]
}

export interface CSVUploadRequest {
  content: string
  fileName: string
}

function getToken(): string | null {
  try {
    return sessionStorage.getItem('token')
  } catch {
    return null
  }
}

/** 是否为新模板（分列选项 A～F） */
function isNewCsvFormat(headerLine: string): boolean {
  const h = headerLine.replace(/^\ufeff/, '')
  return h.includes('选项A') && h.includes('选项B')
}

function normalizeQuestionType(typeCell: string): 'single' | 'multiple' | 'true_false' {
  const raw = typeCell.toLowerCase()
  if (raw.includes('单选') || raw.includes('single')) return 'single'
  if (raw.includes('多选') || raw.includes('multiple')) return 'multiple'
  return 'true_false'
}

function parseDifficultyCell(raw: string, rowLabel: string): 'easy' | 'medium' | 'hard' {
  const v = (raw || '').trim().toLowerCase()
  if (!v) {
    throw new Error(`${rowLabel}：难度不能为空（仅支持：简单/中等/困难）`)
  }
  if (v === '简单' || v === 'easy') return 'easy'
  if (v === '中等' || v === 'medium') return 'medium'
  if (v === '困难' || v === 'hard') return 'hard'
  throw new Error(`${rowLabel}：难度填写错误（${raw}），仅支持：简单/中等/困难`)
}

/** 正确答案仅允许字母（A～当前选项数对应的字母），多选为逗号分隔；禁止中文如「正确」 */
function parseAnswerLettersOnly(
  raw: string,
  qtype: 'single' | 'multiple' | 'true_false',
  numOptions: number,
  rowLabel: string
): string | string[] {
  const s0 = raw.trim()
  if (!s0) throw new Error(`${rowLabel}：正确答案不能为空`)

  if (/[\u4e00-\u9fff]/.test(s0)) {
    throw new Error(
      `${rowLabel}：正确答案不能使用中文（如「正确」「错误」），请只填写选项字母，例如 A 或 A,C`
    )
  }

  const maxCode = 'A'.charCodeAt(0) + numOptions - 1
  const allowed = new Set<string>()
  for (let c = 'A'.charCodeAt(0); c <= maxCode; c++) {
    allowed.add(String.fromCharCode(c))
  }

  const normalized = s0.replace(/\s/g, '').replace(/，/g, ',').toUpperCase()
  const parts = normalized.split(',').filter(Boolean)

  if (qtype === 'multiple') {
    if (parts.length < 2) {
      throw new Error(`${rowLabel}：多选题正确答案至少包含两个选项字母，如 A,C`)
    }
  } else {
    if (parts.length !== 1) {
      throw new Error(`${rowLabel}：单选题/判断题正确答案只能填一个选项字母`)
    }
  }

  for (const p of parts) {
    if (p.length !== 1 || !/[A-F]/.test(p)) {
      throw new Error(`${rowLabel}：正确答案格式无效，仅支持 A～F 字母`)
    }
    if (!allowed.has(p)) {
      throw new Error(`${rowLabel}：选项字母 ${p} 超出本题有效选项范围（本题共 ${numOptions} 项）`)
    }
  }

  if (qtype === 'multiple') return parts
  return parts[0]
}

class AIService {
  /** 通过后端代理调用大模型生成题目（API Key 仅存后端，不暴露给前端） */
  async generateQuestions(request: QuestionGenerationRequest): Promise<Question[]> {
    const base = apiUrl || ''
    const token = getToken()
    const res = await fetch(`${base}/api/ai/generate-questions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(request),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      throw new Error(data.detail || 'AI 服务暂时不可用，请稍后重试')
    }
    const list = Array.isArray(data.questions) ? data.questions : []
    return list.map((q: { id: string; type: string; content: string; options: string[]; correctAnswer: string | string[]; difficulty: string; createdAt?: string }) => ({
      id: q.id,
      type: q.type as Question['type'],
      content: q.content,
      options: q.options || [],
      correctAnswer: q.correctAnswer,
      difficulty: (q.difficulty || 'medium') as Question['difficulty'],
      createdAt: q.createdAt ? new Date(q.createdAt) : new Date(),
    }))
  }

  async startGenerateQuestionsJob(request: QuestionGenerationRequest): Promise<string> {
    const base = apiUrl || ''
    const token = getToken()
    const res = await fetch(`${base}/api/ai/generate-questions/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(request),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data?.jobId) {
      throw new Error(data.detail || '启动AI任务失败')
    }
    return String(data.jobId)
  }

  async getGenerateQuestionsJob(jobId: string): Promise<{
    status: 'running' | 'done' | 'error'
    generated: number
    total: number
    questions: Question[]
    missing?: Record<string, number>
    error?: string | null
  }> {
    const base = apiUrl || ''
    const token = getToken()
    const res = await fetch(`${base}/api/ai/generate-questions/jobs/${jobId}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      throw new Error(data.detail || '查询AI任务失败')
    }
    const list = Array.isArray(data.questions) ? data.questions : []
    return {
      status: data.status || 'running',
      generated: Number(data.generated || 0),
      total: Number(data.total || 0),
      questions: list.map((q: any) => ({
        id: q.id,
        type: q.type as Question['type'],
        content: q.content,
        options: q.options || [],
        correctAnswer: q.correctAnswer,
        difficulty: (q.difficulty || 'medium') as Question['difficulty'],
        createdAt: q.createdAt ? new Date(q.createdAt) : new Date(),
        score: typeof q.score === 'number' ? q.score : undefined,
      })),
      missing: data.missing || {},
      error: data.error || null,
    }
  }

  async parseCSVQuestions(csvContent: string, options?: { includeScoreColumn?: boolean }): Promise<Question[]> {
    const includeScoreColumn = options?.includeScoreColumn !== false
    try {
      const lines = csvContent.split(/\r?\n/).filter((line) => line.trim())
      if (lines.length < 2) {
        throw new Error('CSV 至少需要标题行与一行数据')
      }

      const header = lines[0]
      const newFmt = isNewCsvFormat(header)

      const questions: Question[] = []
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i].trim()
        if (!line) continue

        const fields = this.parseCSVLine(line)
        const rowLabel = `第 ${i + 1} 行`

        if (newFmt) {
          if (fields.length < (includeScoreColumn ? 11 : 10)) {
            throw new Error(`${rowLabel}：新模板列数不足`)
          }
          const typeCell = fields[0]
          const content = fields[1]
          const optCells = fields.slice(2, 8)
          const difficultyCell = fields[8]
          const answerRaw = fields[9]
          const scoreStr = includeScoreColumn ? fields[10] : ''

          const options = optCells.map((o) => o.trim()).filter((o) => o.length > 0)
          if (options.length < 2) {
            throw new Error(`${rowLabel}：至少填写 2 个选项（选项A～选项F 中有内容的列）`)
          }

          const qtype = normalizeQuestionType(typeCell)
          const difficulty = parseDifficultyCell(difficultyCell, rowLabel)
          const correctAnswer = parseAnswerLettersOnly(answerRaw, qtype, options.length, rowLabel)

          const score = parseFloat(scoreStr)
          const q: Question = {
            id: `csv-${Date.now()}-${i}`,
            type: qtype,
            content,
            options,
            correctAnswer,
            difficulty,
            createdAt: new Date(),
          }
          if (includeScoreColumn && !Number.isNaN(score) && score > 0) {
            q.score = score
          }
          questions.push(q)
        } else {
          if (fields.length < (includeScoreColumn ? 6 : 5)) continue

          const [type, content, optionsStr, difficultyCell, correctAnswerRaw, scoreStr = ''] = fields
          const qtype = normalizeQuestionType(type)
          const difficulty = parseDifficultyCell(difficultyCell, rowLabel)
          const options = optionsStr.split('|').map((opt) => opt.trim())
          if (options.length < 2) {
            throw new Error(`${rowLabel}：旧模板选项用 | 分隔，至少需要 2 个选项`)
          }

          const correctAnswer = this.parseCorrectAnswerLegacy(correctAnswerRaw, qtype)
          const score = parseFloat(scoreStr)
          const q: Question = {
            id: `csv-${Date.now()}-${i}`,
            type: qtype,
            content,
            options,
            correctAnswer,
            difficulty,
            createdAt: new Date(),
          }
          if (includeScoreColumn && !Number.isNaN(score) && score > 0) {
            q.score = score
          }
          questions.push(q)
        }
      }

      if (questions.length === 0) {
        throw new Error('未解析到任何有效题目')
      }
      return questions
    } catch (error) {
      console.error('解析CSV失败:', error)
      if (error instanceof Error) throw error
      throw new Error('CSV文件格式不正确，请检查模板格式')
    }
  }

  private parseCSVLine(line: string): string[] {
    const fields: string[] = []
    let current = ''
    let inQuotes = false

    for (let i = 0; i < line.length; i++) {
      const char = line[i]

      if (char === '"') {
        inQuotes = !inQuotes
      } else if (char === ',' && !inQuotes) {
        fields.push(current.trim())
        current = ''
      } else {
        current += char
      }
    }

    fields.push(current.trim())
    return fields
  }

  /** 旧模板：允许 正确/错误，并映射为 A/B */
  private parseCorrectAnswerLegacy(answer: string, qtype: 'single' | 'multiple' | 'true_false'): string | string[] {
    const lower = answer.toLowerCase().trim()
    if (qtype === 'true_false') {
      if (lower === '正确' || lower === 'true' || lower === 'y' || lower === 'a') return 'A'
      if (lower === '错误' || lower === 'false' || lower === 'n' || lower === 'b') return 'B'
    }
    if (answer.includes(',') || answer.includes('，')) {
      return answer.split(/[,，]/).map((a) => a.trim())
    }
    return answer.trim()
  }

  validateCSVTemplate(content: string, options?: { includeScoreColumn?: boolean }): { isValid: boolean; errors: string[] } {
    const includeScoreColumn = options?.includeScoreColumn !== false
    const errors: string[] = []
    const lines = content.split(/\r?\n/).filter((line) => line.trim())

    if (lines.length < 2) {
      errors.push('CSV文件不能为空')
      return { isValid: false, errors }
    }

    const header = lines[0].replace(/^\ufeff/, '')
    const newFmt = isNewCsvFormat(header)

    if (newFmt) {
      const need = includeScoreColumn
        ? ['题目类型', '题目内容', '选项A', '选项B', '难度', '正确答案', '分值']
        : ['题目类型', '题目内容', '选项A', '选项B', '难度', '正确答案']
      if (!need.every((h) => header.includes(h))) {
        errors.push(includeScoreColumn
          ? '新模板缺少必要列：题目类型、题目内容、选项A、选项B、…、难度、正确答案、分值'
          : '新模板缺少必要列：题目类型、题目内容、选项A、选项B、…、难度、正确答案')
      }
    } else {
      const expectedHeaders = includeScoreColumn
        ? ['题目类型', '题目内容', '选项', '难度', '正确答案', '分值']
        : ['题目类型', '题目内容', '选项', '难度', '正确答案']
      const hasAll = expectedHeaders.every((h) => header.includes(h))
      if (!hasAll) {
        errors.push('CSV 缺少必要列：请使用新模板（含选项A～选项F）或旧模板（含「选项」列）')
      }
    }

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim()
      if (!line) continue

      const fields = this.parseCSVLine(line)
      const rowLabel = `第 ${i + 1} 行`

      if (newFmt) {
        if (fields.length < (includeScoreColumn ? 11 : 10)) {
          errors.push(`${rowLabel}：列数不足（新模板需 ${includeScoreColumn ? 11 : 10} 列）`)
          continue
        }
        const [type, content, ...rest] = fields
        const optCells = rest.slice(0, 6)
        const difficultyCell = rest[6]
        const answerRaw = rest[7]
        const options = optCells.map((o) => o.trim()).filter((o) => o.length > 0)

        if (!['单选题', '多选题', '判断题'].includes(type)) {
          errors.push(`${rowLabel}：题目类型应为：单选题、多选题或判断题`)
        }
        if (!content || content.length < 2) {
          errors.push(`${rowLabel}：题目内容过短`)
        }
        if (options.length < 2) {
          errors.push(`${rowLabel}：至少 2 个非空选项（选项A～F）`)
        }
        try {
          parseDifficultyCell(difficultyCell, rowLabel)
        } catch (e: any) {
          errors.push(e?.message || `${rowLabel}：难度格式无效`)
        }
        if (!answerRaw || !answerRaw.trim()) {
          errors.push(`${rowLabel}：正确答案不能为空`)
        } else {
          try {
            const qtype = normalizeQuestionType(type)
            parseAnswerLettersOnly(answerRaw, qtype, options.length, rowLabel)
          } catch (e: any) {
            errors.push(e?.message || `${rowLabel}：正确答案格式无效`)
          }
        }
      } else {
        if (fields.length < (includeScoreColumn ? 6 : 5)) {
          errors.push(`${rowLabel}：数据列不足`)
          continue
        }
        const [type, content, options, difficultyCell, correctAnswer] = fields

        if (!['单选题', '多选题', '判断题'].includes(type)) {
          errors.push(`${rowLabel}：题目类型不正确，应为：单选题、多选题或判断题`)
        }
        if (!content || content.length < 2) {
          errors.push(`${rowLabel}：题目内容过短`)
        }
        if (!options || options.split('|').filter((x) => x.trim()).length < 2) {
          errors.push(`${rowLabel}：选项数量不足（旧模板用 | 分隔至少 2 项）`)
        }
        try {
          parseDifficultyCell(difficultyCell, rowLabel)
        } catch (e: any) {
          errors.push(e?.message || `${rowLabel}：难度格式无效`)
        }
        if (!correctAnswer) {
          errors.push(`${rowLabel}：正确答案不能为空`)
        }
      }
    }

    return {
      isValid: errors.length === 0,
      errors,
    }
  }
}

export const aiService = new AIService()
