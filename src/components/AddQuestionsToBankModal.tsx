import { useState, useCallback, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { X, Bot, Upload, Edit3, FileText } from 'lucide-react'
import { getQuestionBankQuestions, updateQuestionBank } from '@/services/questionBankApi'
import type { Question } from '@/types/exam'
import AIQuestionGenerator from './AIQuestionGenerator'
import CSVFileUpload from './CSVFileUpload'
import { selectValueForCorrectAnswer } from '@/utils/questionNormalize'

interface AddQuestionsToBankModalProps {
  isOpen: boolean
  onClose: () => void
  bankId: string
  bankTitle: string
  onSaved: () => void
}

export default function AddQuestionsToBankModal({ isOpen, onClose, bankId, bankTitle, onSaved }: AddQuestionsToBankModalProps) {
  const [activeTab, setActiveTab] = useState<'ai' | 'upload' | 'manual'>('ai')
  const [questions, setQuestions] = useState<Question[]>([])
  const [aiQuestionsLocked, setAiQuestionsLocked] = useState(false)
  const [aiProgress, setAiProgress] = useState({ generated: 0, total: 0 })
  const [questionTypeTab, setQuestionTypeTab] = useState<'all' | 'single' | 'multiple' | 'true_false'>('all')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!isOpen) {
      setQuestions([])
      setActiveTab('ai')
      setAiQuestionsLocked(false)
      setAiProgress({ generated: 0, total: 0 })
      setQuestionTypeTab('all')
    }
  }, [isOpen])

  const handleAiConfigChange = useCallback(
    (_cfg: {
      difficulty: 'easy' | 'medium' | 'hard'
      questionTypes: { single: number; multiple: number; trueFalse: number }
      scoresPerType: { single: number; multiple: number; trueFalse: number }
      passScore: number
    }) => {},
    []
  )

  const handleQuestionsGenerated = (
    generatedQuestions: Question[],
    meta?: { locked?: boolean; generated?: number; total?: number }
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

  const handleManualQuestionAdd = () => {
    const newQuestion: Question = {
      id: Date.now().toString(),
      type: 'single',
      content: '',
      options: ['', '', '', ''],
      correctAnswer: '',
      difficulty: 'medium',
      createdAt: new Date(),
    }
    setQuestions(prev => [...prev, newQuestion])
  }

  const handleQuestionUpdate = (index: number, field: keyof Question, value: unknown) => {
    setQuestions(prev => {
      const next = [...prev]
      next[index] = { ...next[index], [field]: value } as Question
      return next
    })
  }

  const handleQuestionDelete = (index: number) => {
    setQuestions(prev => prev.filter((_, i) => i !== index))
  }

  const handleSave = async () => {
    if (questions.length === 0) {
      alert('请至少添加一道题目')
      return
    }
    if (aiQuestionsLocked) {
      alert('请等待 AI 出题完成后再保存')
      return
    }
    setSaving(true)
    try {
      const existing = await getQuestionBankQuestions(bankId)
      const incoming: Question[] = questions.map(q => ({
        ...q,
        id: String(Date.now()) + Math.random().toString(36).slice(2),
      }))
      const merged: Question[] = [
        ...existing.map(q => ({ ...q })),
        ...incoming,
      ]
      // 去重：题型+题干+选项+答案 相同视为重复，保留“最新”（即后出现的题）
      const keyOf = (q: Question) => [
        q.type,
        (q.content || '').trim(),
        (q.options || []).map(x => (x || '').trim()).join('|'),
        Array.isArray(q.correctAnswer) ? q.correctAnswer.join(',') : String(q.correctAnswer || ''),
      ].join('::')
      const dedupMap = new Map<string, Question>()
      for (const q of merged) {
        dedupMap.set(keyOf(q), q)
      }
      const deduped = Array.from(dedupMap.values())
      await updateQuestionBank(bankId, { questions: deduped })
      onSaved()
      onClose()
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  if (!isOpen) return null

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-lg shadow-xl max-w-6xl w-full max-h-[90vh] overflow-y-auto">
        <div className="flex justify-between items-center p-6 border-b">
          <div>
            <h2 className="text-2xl font-bold text-gray-900">新增题目</h2>
            <p className="text-gray-600 mt-1">将追加到题库「{bankTitle}」 · 出题方式与创建题库时相同</p>
          </div>
          <Button variant="ghost" size="sm" onClick={onClose}>
            <X className="h-5 w-5" />
          </Button>
        </div>

        <div className="p-6 space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>出题方式</CardTitle>
              <CardDescription>选择 AI、批量上传或人工编辑，再在下方题目列表中确认后保存</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
                <Button
                  type="button"
                  variant={activeTab === 'ai' ? 'default' : 'outline'}
                  className={`h-20 ${activeTab === 'ai' ? 'bg-purple-600 hover:bg-purple-700' : ''}`}
                  onClick={() => setActiveTab('ai')}
                >
                  <Bot className="h-5 w-5 mr-2" />
                  AI自助出题
                </Button>
                <Button
                  type="button"
                  variant={activeTab === 'upload' ? 'default' : 'outline'}
                  className={`h-20 ${activeTab === 'upload' ? 'bg-green-600 hover:bg-green-700' : ''}`}
                  onClick={() => setActiveTab('upload')}
                >
                  <Upload className="h-5 w-5 mr-2" />
                  批量上传
                </Button>
                <Button
                  type="button"
                  variant={activeTab === 'manual' ? 'default' : 'outline'}
                  className={`h-20 ${activeTab === 'manual' ? 'bg-blue-600 hover:bg-blue-700 text-white' : ''}`}
                  onClick={() => setActiveTab('manual')}
                >
                  <Edit3 className="h-5 w-5 mr-2" />
                  人工在线编辑
                </Button>
              </div>

              {activeTab === 'ai' && (
                <AIQuestionGenerator
                  key="add-bank"
                  onQuestionsGenerated={handleQuestionsGenerated}
                  onConfigChange={handleAiConfigChange}
                  showScoreConfig={false}
                />
              )}
              {activeTab === 'upload' && <CSVFileUpload onCSVUpload={handleCSVUpload} includeScoreColumn={false} />}
              {activeTab === 'manual' && (
                <div className="space-y-4">
                  <div className="flex justify-between items-center">
                    <h3 className="text-lg font-semibold">人工在线编辑</h3>
                    <Button onClick={handleManualQuestionAdd} className="bg-blue-600 hover:bg-blue-700 text-white">
                      <Edit3 className="h-4 w-4 mr-2" />
                      添加题目
                    </Button>
                  </div>
                  {questions.length === 0 && (
                    <div className="text-center py-8 text-gray-500 border-2 border-dashed border-gray-300 rounded-lg">
                      <FileText className="h-12 w-12 mx-auto text-gray-400 mb-4" />
                      <p>暂无题目，请点击「添加题目」</p>
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          {questions.length > 0 && (
            <Card>
              <CardHeader>
                <div className="flex justify-between items-center flex-wrap gap-2">
                  <div>
                    <CardTitle>新题目列表</CardTitle>
                    <CardDescription>
                      共 {questions.length} 道，保存后将合并到原题库
                      {aiQuestionsLocked ? `（AI 生成中 ${aiProgress.generated}/${aiProgress.total}）` : ''}
                    </CardDescription>
                  </div>
                  <Button onClick={handleManualQuestionAdd} disabled={aiQuestionsLocked} className="bg-blue-600 hover:bg-blue-700">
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
              <CardContent className={aiQuestionsLocked ? 'opacity-60 pointer-events-none' : ''}>
                <div className="space-y-4 max-h-96 overflow-y-auto">
                  {questions
                    .map((question, originalIndex) => ({ question, originalIndex }))
                    .filter(({ question }) => (questionTypeTab === 'all' ? true : question.type === questionTypeTab))
                    .map(({ question, originalIndex }, index) => (
                      <Card key={question.id || `q-${originalIndex}`} className="border">
                        <CardContent className="p-4">
                          <div className="flex justify-between items-start mb-3">
                            <div className="flex-1 min-w-0">
                              <h4 className="font-medium text-gray-900 mb-2">新题 {index + 1}</h4>
                              <Input
                                placeholder="题目内容"
                                value={question.content}
                                onChange={e => handleQuestionUpdate(originalIndex, 'content', e.target.value)}
                                className="mb-2"
                              />
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                <Select value={question.type} onValueChange={v => handleQuestionUpdate(originalIndex, 'type', v)}>
                                  <SelectTrigger><SelectValue placeholder="题目类型" /></SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="single">单选题</SelectItem>
                                    <SelectItem value="multiple">多选题</SelectItem>
                                    <SelectItem value="true_false">判断题</SelectItem>
                                  </SelectContent>
                                </Select>
                                <Select value={question.difficulty} onValueChange={v => handleQuestionUpdate(originalIndex, 'difficulty', v)}>
                                  <SelectTrigger><SelectValue placeholder="难度" /></SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="easy">简单</SelectItem>
                                    <SelectItem value="medium">中等</SelectItem>
                                    <SelectItem value="hard">困难</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                              {question.type !== 'true_false' && (
                                <div className="space-y-2 mt-3">
                                  {question.options.map((option, optionIndex) => (
                                    <div key={optionIndex} className="flex items-center space-x-2">
                                      <span className="text-sm font-medium text-gray-600 w-6">{String.fromCharCode(65 + optionIndex)}.</span>
                                      <Input
                                        value={option}
                                        onChange={e => {
                                          const updated = [...questions]
                                          const opts = [...updated[originalIndex].options]
                                          opts[optionIndex] = e.target.value
                                          updated[originalIndex] = { ...updated[originalIndex], options: opts }
                                          setQuestions(updated)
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
                                    onValueChange={v => handleQuestionUpdate(originalIndex, 'correctAnswer', v)}
                                  >
                                    <SelectTrigger><SelectValue placeholder="选择正确答案" /></SelectTrigger>
                                    <SelectContent>
                                      {['A', 'B', 'C', 'D'].map(L => (
                                        <SelectItem key={L} value={L}>{L}</SelectItem>
                                      ))}
                                    </SelectContent>
                                  </Select>
                                )}
                                {question.type === 'multiple' && (
                                  <div className="space-y-2 mt-1">
                                    {['A', 'B', 'C', 'D'].map(option => (
                                      <label key={option} className="flex items-center space-x-2">
                                        <input
                                          type="checkbox"
                                          checked={Array.isArray(question.correctAnswer) && question.correctAnswer.includes(option)}
                                          onChange={e => {
                                            const cur = Array.isArray(question.correctAnswer) ? question.correctAnswer : []
                                            const next = e.target.checked ? [...cur, option] : cur.filter(a => a !== option)
                                            handleQuestionUpdate(originalIndex, 'correctAnswer', next)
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
                                    onValueChange={v => handleQuestionUpdate(originalIndex, 'correctAnswer', v)}
                                  >
                                    <SelectTrigger><SelectValue placeholder="选择正确答案" /></SelectTrigger>
                                    <SelectContent>
                                      <SelectItem value="A">正确</SelectItem>
                                      <SelectItem value="B">错误</SelectItem>
                                    </SelectContent>
                                  </Select>
                                )}
                              </div>
                            </div>
                            <Button type="button" variant="outline" size="sm" className="text-red-600 border-red-600 shrink-0" onClick={() => handleQuestionDelete(originalIndex)}>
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

          <div className="flex justify-between pt-2 border-t">
            <Button variant="outline" onClick={onClose}>取消</Button>
            <Button className="bg-indigo-600 hover:bg-indigo-700 text-white" onClick={handleSave} disabled={saving || questions.length === 0 || aiQuestionsLocked}>
              {saving ? '保存中…' : '保存到题库'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
