export interface Exam {
  id: string
  courseId: string
  title: string
  description: string
  difficulty: 'easy' | 'medium' | 'hard'
  questionTypes: {
    single: number
    multiple: number
    trueFalse: number
  }
  duration: number; // 考试时长（分钟）
  questions: Question[]
  createdAt: Date
  published: boolean
  publishedAt?: Date
  assignedEmployees: string[]
  results?: ExamResult[]
  /** 最大重考次数，不设或 0 表示无限次 */
  maxRetakes?: number
  examKind?: 'exam' | 'question_bank'
}

export interface Question {
  id: string
  type: 'single' | 'multiple' | 'true_false' | 'short_answer'
  content: string
  options: string[]
  correctAnswer: string | string[]
  difficulty: 'easy' | 'medium' | 'hard'
  createdAt: Date
  sourceBankId?: string | null
  sourceBankQuestionId?: string | null
  /** CSV 模板中的每题分值（可选；未设置时沿用考试题型默认分值） */
  score?: number
}

export interface ExamResult {
  id: string
  examId: string
  userId: string
  score: number
  totalQuestions: number
  correctAnswers: number
  startTime: Date
  endTime: Date
  answers: UserAnswer[]
  createdAt: Date
}

export interface UserAnswer {
  questionId: string
  answer: string | string[]
  isCorrect: boolean
}

export interface ExamFormData {
  title: string
  description: string
  duration: number
  published: boolean
  questions: QuestionFormData[]
}

export interface QuestionFormData {
  type: 'single' | 'multiple' | 'true_false'
  content: string
  options: string[]
  correctAnswer: string | string[]
  difficulty: 'easy' | 'medium' | 'hard'
}

export interface AIQuestionParams {
  prompt: string
  questionTypes: {
    single: number
    multiple: number
    trueFalse: number
  }
  difficulty: 'easy' | 'medium' | 'hard'
  context?: string; // 文件内容或课程内容
}

export interface CSVTemplate {
  type: 'single' | 'multiple' | 'true_false'
  content: string
  options: string[]
  correctAnswer: string | string[]
  difficulty: 'easy' | 'medium' | 'hard'
}