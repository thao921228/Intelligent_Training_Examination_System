export interface Course {
  id: string
  title: string
  description: string
  createdAt: Date
  published: boolean
  publishedAt?: Date
  assignedEmployees: string[] // 已分配的员工ID列表
  lessons: Lesson[]
  category?: string           // 课程分类（如：营销、人资等）
  ownerId?: string            // 创建该课程的管理员ID
  folderId?: string | null    // 所属文件夹ID，null/undefined 表示根目录
  /** 过期时间（ISO 日期字符串），空表示永不过期 */
  expiresAt?: string | null
}

export interface Lesson {
  id: string
  courseId: string
  title: string
  content: string
  duration: number; // 学习时长（分钟）
  files: FileMetadata[]
  quiz?: Quiz
  createdAt: Date
  /** 是否启用切屏检测，默认 true */
  tabSwitchCheckEnabled?: boolean
  /** 切屏检测次数上限，达到后退出当前课时，默认 3 */
  tabSwitchLimit?: number
}

export interface FileMetadata {
  id: string
  name: string
  type: string
  url: string
  size: number
  createdAt: Date
  /** 本地存储时由后端上传接口返回的 PDF 预览路径（PPT/Word 已转 PDF） */
  previewPath?: string
}

export interface Quiz {
  id: string
  lessonId: string
  questions: Question[]
  createdAt: Date
}

export interface Question {
  id: string
  type: 'single' | 'multiple' | 'true_false' | 'short_answer'
  content: string
  options: string[]
  correctAnswer: string | string[]
  difficulty: 'easy' | 'medium' | 'hard'
  createdAt: Date
}

export interface CourseFormData {
  title: string
  description: string
  published: boolean
  lessons: LessonFormData[]
}

export interface LessonFormData {
  title: string
  content: string
  duration: number
  files: File[]
  quiz?: QuizFormData
}

export interface QuizFormData {
  questions: QuestionFormData[]
}

export interface QuestionFormData {
  type: 'single' | 'multiple' | 'true_false'
  content: string
  options: string[]
  correctAnswer: string | string[]
  difficulty: 'easy' | 'medium' | 'hard'
}