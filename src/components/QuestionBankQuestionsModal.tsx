import { useState, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Card, CardContent } from '@/components/ui/card'
import { X, Search } from 'lucide-react'
import { getQuestionBankQuestions, updateQuestionBank } from '@/services/questionBankApi'
import type { Question } from '@/types/exam'
import { selectValueForCorrectAnswer } from '@/utils/questionNormalize'
import { formatAnswerLine, questionTypeLabel } from '@/components/questionBankDisplay'

interface QuestionBankQuestionsModalProps {
  isOpen: boolean
  onClose: () => void
  bankId: string | null
  bankTitle: string
  mode: 'view' | 'edit'
  onSaved?: () => void
}

export default function QuestionBankQuestionsModal({
  isOpen,
  onClose,
  bankId,
  bankTitle,
  mode,
  onSaved,
}: QuestionBankQuestionsModalProps) {
  const [questions, setQuestions] = useState<Question[]>([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [questionTypeTab, setQuestionTypeTab] = useState<'all' | 'single' | 'multiple' | 'true_false'>('all')
  const [searchInput, setSearchInput] = useState('')
  const [searchQuery, setSearchQuery] = useState('')

  useEffect(() => {
    if (!isOpen || !bankId) return
    let cancelled = false
    setLoading(true)
    setSelectedIds(new Set())
    setSearchInput('')
    setSearchQuery('')
    ;(async () => {
      try {
        const qs = await getQuestionBankQuestions(bankId)
        if (!cancelled) setQuestions(qs)
      } catch {
        if (!cancelled) setQuestions([])
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [isOpen, bankId])

  const handleQuestionUpdate = (index: number, field: keyof Question, value: unknown) => {
    setQuestions(prev => {
      const next = [...prev]
      next[index] = { ...next[index], [field]: value } as Question
      return next
    })
  }

  const deleteByIndex = (index: number) => {
    setQuestions(prev => {
      const id = prev[index]?.id
      if (id) {
        setSelectedIds(s => {
          const n = new Set(s)
          n.delete(id)
          return n
        })
      }
      return prev.filter((_, i) => i !== index)
    })
  }

  const deleteSelected = () => {
    if (selectedIds.size === 0) return
    setQuestions(prev => prev.filter(q => !selectedIds.has(q.id)))
    setSelectedIds(new Set())
  }

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => {
      const n = new Set(prev)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  }

  const questionMatchesKeyword = (q: Question, kw: string) => {
    if (!kw.trim()) return true
    const k = kw.trim().toLowerCase()
    const hay = [q.content, ...(q.options || [])].join('\u0000').toLowerCase()
    return hay.includes(k)
  }

  const passesTypeTab = (q: Question) =>
    questionTypeTab === 'all' ? true : q.type === questionTypeTab

  const filteredEntries = questions
    .map((question, originalIndex) => ({ question, originalIndex }))
    .filter(({ question }) => passesTypeTab(question) && questionMatchesKeyword(question, searchQuery))

  const applySearch = () => setSearchQuery(searchInput)

  const selectAllVisible = () => {
    setSelectedIds(new Set(filteredEntries.map(({ question }) => question.id)))
  }

  const handleSave = async () => {
    if (!bankId) return
    setSaving(true)
    try {
      await updateQuestionBank(bankId, { questions })
      onSaved?.()
      onClose()
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  if (!isOpen || !bankId) return null

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-lg shadow-xl max-w-4xl w-full max-h-[90vh] flex flex-col">
        <div className="flex justify-between items-center p-6 border-b shrink-0">
          <div>
            <h2 className="text-2xl font-bold text-gray-900">{mode === 'view' ? '查看题目' : '修改题目'}</h2>
            <p className="text-gray-600 mt-1">题库：{bankTitle}</p>
            <p className="text-gray-600 text-sm mt-1">
              题目数量：{questions.length}
              {mode === 'edit' && selectedIds.size > 0 ? ` · 已选 ${selectedIds.size} 道` : ''}
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={onClose}>
            <X className="h-5 w-5" />
          </Button>
        </div>

        <div className="px-6 pt-4 border-b shrink-0 space-y-3 pb-4">
          {mode === 'edit' && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button type="button" size="sm" variant="outline" onClick={selectAllVisible}>全选</Button>
              <Button type="button" size="sm" variant="outline" disabled={selectedIds.size === 0} onClick={() => setSelectedIds(new Set())}>
                取消选择
              </Button>
              <Button type="button" size="sm" variant="destructive" disabled={selectedIds.size === 0} onClick={deleteSelected}>
                删除选中
              </Button>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={questionTypeTab === 'all' ? 'default' : 'outline'}
              className={questionTypeTab === 'all' ? 'bg-indigo-600 text-white hover:bg-indigo-700' : ''}
              onClick={() => setQuestionTypeTab('all')}
            >
              全部
            </Button>
            <Button
              type="button"
              size="sm"
              variant={questionTypeTab === 'single' ? 'default' : 'outline'}
              className={questionTypeTab === 'single' ? 'bg-indigo-600 text-white hover:bg-indigo-700' : ''}
              onClick={() => setQuestionTypeTab('single')}
            >
              单选题
            </Button>
            <Button
              type="button"
              size="sm"
              variant={questionTypeTab === 'multiple' ? 'default' : 'outline'}
              className={questionTypeTab === 'multiple' ? 'bg-indigo-600 text-white hover:bg-indigo-700' : ''}
              onClick={() => setQuestionTypeTab('multiple')}
            >
              多选题
            </Button>
            <Button
              type="button"
              size="sm"
              variant={questionTypeTab === 'true_false' ? 'default' : 'outline'}
              className={questionTypeTab === 'true_false' ? 'bg-indigo-600 text-white hover:bg-indigo-700' : ''}
              onClick={() => setQuestionTypeTab('true_false')}
            >
              判断题
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              placeholder="关键字搜索（题干或选项，回车搜索）"
              value={searchInput}
              onChange={e => {
                const v = e.target.value
                setSearchInput(v)
                if (!v.trim()) {
                  setSearchQuery('')
                }
              }}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  applySearch()
                }
              }}
              className="max-w-md flex-1 min-w-[200px]"
            />
            <Button type="button" size="sm" variant="secondary" onClick={applySearch}>
              <Search className="h-4 w-4 mr-1" />
              搜索
            </Button>
          </div>
        </div>

        <div className="p-6 overflow-y-auto flex-1 min-h-0 space-y-4">
          {loading ? (
            <p className="text-center text-gray-500 py-8">加载中…</p>
          ) : filteredEntries.length === 0 ? (
            <p className="text-center text-gray-500 py-8">暂无题目</p>
          ) : mode === 'view' ? (
            filteredEntries.map(({ question }, index) => (
              <Card key={question.id || index} className="border">
                <CardContent className="p-4">
                  <h4 className="font-medium text-gray-900 mb-2">
                    第 {index + 1} 题 · {questionTypeLabel(question.type)}
                  </h4>
                  <p className="text-sm text-gray-800 mb-3 whitespace-pre-wrap">{question.content}</p>
                  {question.type !== 'true_false' && question.type !== 'short_answer' && (
                    <div className="text-sm text-gray-700 space-y-1 mb-2">
                      {question.options.map((opt, i) => (
                        <div key={i}>
                          <span className="font-medium text-gray-600">{String.fromCharCode(65 + i)}.</span> {opt || '（空）'}
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="text-sm">
                    <span className="text-gray-600">正确答案：</span>
                    <span className="font-medium text-indigo-800">{formatAnswerLine(question)}</span>
                  </div>
                  <div className="text-xs text-gray-500 mt-2">
                    难度：{question.difficulty === 'easy' ? '简单' : question.difficulty === 'hard' ? '困难' : '中等'}
                  </div>
                </CardContent>
              </Card>
            ))
          ) : (
            filteredEntries.map(({ question, originalIndex }, index) => (
              <Card key={question.id || `e-${originalIndex}`} className="border">
                <CardContent className="p-4">
                  <div className="flex gap-3">
                    <input
                      type="checkbox"
                      className="mt-1 h-4 w-4 rounded border-gray-300 shrink-0"
                      checked={selectedIds.has(question.id)}
                      onChange={() => toggleSelect(question.id)}
                    />
                    <div className="flex-1 min-w-0">
                      <h4 className="font-medium text-gray-900 mb-2">第 {index + 1} 题</h4>
                      <Input
                        placeholder="题目内容"
                        value={question.content}
                        onChange={e => handleQuestionUpdate(originalIndex, 'content', e.target.value)}
                        className="mb-2"
                      />
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        <Select value={question.type} onValueChange={v => handleQuestionUpdate(originalIndex, 'type', v)}>
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="single">单选题</SelectItem>
                            <SelectItem value="multiple">多选题</SelectItem>
                            <SelectItem value="true_false">判断题</SelectItem>
                            {question.type === 'short_answer' && (
                              <SelectItem value="short_answer">简答题（请改为其它题型）</SelectItem>
                            )}
                          </SelectContent>
                        </Select>
                        <Select value={question.difficulty} onValueChange={v => handleQuestionUpdate(originalIndex, 'difficulty', v)}>
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="easy">简单</SelectItem>
                            <SelectItem value="medium">中等</SelectItem>
                            <SelectItem value="hard">困难</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      {question.type !== 'true_false' && question.type !== 'short_answer' && (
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
                              />
                            </div>
                          ))}
                        </div>
                      )}
                      {question.type === 'short_answer' && (
                        <div className="mt-3">
                          <Label>参考答案</Label>
                          <Input
                            value={typeof question.correctAnswer === 'string' ? question.correctAnswer : ''}
                            onChange={e => handleQuestionUpdate(originalIndex, 'correctAnswer', e.target.value)}
                            placeholder="参考答案文本"
                          />
                        </div>
                      )}
                      {question.type !== 'short_answer' && (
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
                            <SelectTrigger><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="A">正确</SelectItem>
                              <SelectItem value="B">错误</SelectItem>
                            </SelectContent>
                          </Select>
                        )}
                      </div>
                      )}
                    </div>
                    <Button type="button" variant="outline" size="sm" className="text-red-600 shrink-0 self-start" onClick={() => deleteByIndex(originalIndex)}>
                      删本题
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))
          )}
        </div>

        <div className="p-6 border-t flex justify-end gap-2 shrink-0">
          {mode === 'edit' ? (
            <>
              <Button variant="outline" onClick={onClose}>取消</Button>
              <Button className="bg-indigo-600 hover:bg-indigo-700 text-white" onClick={handleSave} disabled={saving}>
                {saving ? '保存中…' : '保存修改'}
              </Button>
            </>
          ) : (
            <Button className="bg-indigo-600 hover:bg-indigo-700 text-white" onClick={onClose}>关闭</Button>
          )}
        </div>
      </div>
    </div>
  )
}
