import * as examApi from './examApi'
import type { Question } from '@/types/exam'

export interface Exam {
  id: string
  courseId: string
  lessonId?: string
  title: string
  description: string
  difficulty: 'easy' | 'medium' | 'hard'
  questionTypes: { single: number; multiple: number; trueFalse: number }
  scoresPerType?: { single: number; multiple: number; trueFalse: number }
  passScore?: number
  duration: number
  createdAt: Date
  published: boolean
  publishedAt?: Date
  assignedEmployees: string[]
  category?: string
  examKind?: 'exam' | 'question_bank'
  ownerId?: string
  folderId?: string | null
  tabSwitchCheckEnabled?: boolean
  tabSwitchLimit?: number
  maxRetakes?: number
}

export interface ExamResult {
  id: string
  examId: string
  userId: string
  score: number
  totalScore: number
  answers: Record<string, any>
  completedAt: Date
  passed: boolean
  timeTakenSeconds?: number
}

class DataService {

  /** 是否为 DB 侧 ID（数字或数字字符串） */
  /** 后端 DB 的 id 为小整数（如 1,2,3）；前端时间戳 id（如 1773741004220）不算 DB id */
  private _isDbId(id: string | number | undefined): boolean {
    if (id == null) return false
    const n = Number(id)
    return Number.isInteger(n) && n >= 1 && n <= 2147483647
  }

  /** 是否为由后端分配的数据库 ID（用于前端判断是否走 API） */
  isDbId(id: string | number | undefined): boolean {
    return this._isDbId(id)
  }

  async getExamsAsync(courseId: string, scope: 'all' | 'lesson' | 'standalone' = 'all'): Promise<Exam[]> {
    if (!this._isDbId(courseId)) return []
    try {
      return (await examApi.getExams(Number(courseId), scope)) as Exam[]
    } catch {
      return []
    }
  }

  async getMyExamsAsync(scope: 'all' | 'lesson' | 'standalone' = 'standalone'): Promise<Exam[]> {
    try {
      return (await examApi.getMyExams(scope)) as Exam[]
    } catch {
      return []
    }
  }

  async createExam(courseId: string, exam: Omit<Exam, 'id' | 'createdAt'>): Promise<Exam> {
    if (!this._isDbId(courseId)) throw new Error('无效课程ID')
    const created = (await examApi.createExam(Number(courseId), exam)) as Exam
    created.createdAt = created.createdAt ? new Date(created.createdAt) : new Date()
    return created
  }

  async updateExam(courseId: string, examId: string, updates: Partial<Exam>): Promise<Exam | null> {
    void courseId
    if (!this._isDbId(examId)) return null
    try {
      return (await examApi.updateExam(Number(examId), updates)) as Exam
    } catch {
      return null
    }
  }

  async deleteExam(courseId: string, examId: string): Promise<boolean> {
    void courseId
    if (!this._isDbId(examId)) return false
    try {
      await examApi.deleteExam(Number(examId))
      return true
    } catch {
      return false
    }
  }

  async getExamsInFolderAsync(courseIds: string[], scope: 'all' | 'lesson' | 'standalone' = 'all'): Promise<Exam[]> {
    const list: Exam[] = []
    for (const cid of courseIds) {
      const exams = await this.getExamsAsync(cid, scope)
      list.push(...exams)
    }
    return list
  }

  async getQuestionsAsync(examId: string): Promise<Question[]> {
    if (!this._isDbId(examId)) return []
    try {
      return (await examApi.getQuestions(Number(examId))) as Question[]
    } catch {
      return []
    }
  }

  async saveQuestionsAsync(examId: string, questions: Question[]): Promise<void> {
    if (!this._isDbId(examId)) throw new Error('无效考试ID')
    await examApi.setQuestions(Number(examId), questions)
  }

  // 兼容入口：保留初始化调用，但纯 API 模式无需处理本地数据
  initializeData(): void {
    // no-op
  }

  async submitExamResultAsync(result: Omit<ExamResult, 'id'>): Promise<void> {
    if (!this._isDbId(result.examId)) throw new Error('无效考试ID')
    await examApi.submitExam(Number(result.examId), {
      score: result.score,
      totalScore: result.totalScore,
      answers: result.answers || {},
      passed: result.passed,
    })
  }

  async getMyExamResultsAsync(): Promise<ExamResult[]> {
    try {
      const rows = await examApi.getMyExamResults()
      return (rows || []).map((r: any) => ({
        id: String(
          r.id != null && r.id !== ''
            ? r.id
            : `${r.examId}-${r.completedAt != null ? new Date(r.completedAt).getTime() : Math.random()}`,
        ),
        examId: String(r.examId),
        userId: String(r.userId),
        score: Number(r.score ?? 0),
        totalScore: Number(r.totalScore ?? 0),
        answers: r.answers || {},
        completedAt: r.completedAt ? new Date(r.completedAt) : new Date(),
        passed: Boolean(r.passed),
        timeTakenSeconds: r.timeTakenSeconds
      }))
    } catch {
      return []
    }
  }

  async getExamResultsByExamAsync(examId: string): Promise<ExamResult[]> {
    if (!this._isDbId(examId)) return []
    try {
      const rows = await examApi.getExamResultsByExam(Number(examId))
      return (rows || []).map((r: any) => ({
        id: String(r.id ?? `${r.userId}-${r.examId}`),
        examId: String(r.examId),
        userId: String(r.userId),
        score: Number(r.score ?? 0),
        totalScore: Number(r.totalScore ?? 0),
        answers: r.answers || {},
        completedAt: r.completedAt ? new Date(r.completedAt) : new Date(),
        passed: Boolean(r.passed),
        timeTakenSeconds: r.timeTakenSeconds,
      }))
    } catch {
      return []
    }
  }
}

export const dataService = new DataService()