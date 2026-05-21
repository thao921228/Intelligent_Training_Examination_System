import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Card, CardContent } from '@/components/ui/card'
import { Search } from 'lucide-react'
import type { Question } from '@/types/exam'
import { selectValueForCorrectAnswer } from '@/utils/questionNormalize'

type Mode = 'view' | 'edit'

export default function QuestionsEditorLikeBank(props: {
  mode: Mode
  questions: Question[]
  onChange: (next: Question[]) => void
  locked?: boolean
  onAddQuestion?: () => void
  hideTopBar?: boolean
}) {
  const { mode, questions, onChange, locked, onAddQuestion, hideTopBar = false } = props

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [questionTypeTab, setQuestionTypeTab] = useState<'all' | 'single' | 'multiple' | 'true_false'>('all')
  const [searchInput, setSearchInput] = useState('')
  const [searchQuery, setSearchQuery] = useState('')

  const handleQuestionUpdate = (index: number, field: keyof Question, value: unknown) => {
    const next = [...questions]
    next[index] = { ...next[index], [field]: value } as Question
    onChange(next)
  }

  const deleteByIndex = (index: number) => {
    const id = questions[index]?.id
    if (id) {
      setSelectedIds(prev => {
        const n = new Set(prev)
        n.delete(id)
        return n
      })
    }
    onChange(questions.filter((_, i) => i !== index))
  }

  const deleteSelected = () => {
    if (selectedIds.size === 0) return
    onChange(questions.filter(q => !selectedIds.has(q.id)))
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

  const passesTypeTab = (q: Question) => (questionTypeTab === 'all' ? true : q.type === questionTypeTab)

  const filteredEntries = useMemo(
    () =>
      questions
        .map((question, originalIndex) => ({ question, originalIndex }))
        .filter(({ question }) => passesTypeTab(question) && questionMatchesKeyword(question, searchQuery)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [questions, questionTypeTab, searchQuery]
  )

  const applySearch = () => setSearchQuery(searchInput)

  const selectAllVisible = () => setSelectedIds(new Set(filteredEntries.map(({ question }) => question.id)))
  const formatAnswerText = (q: Question) => {
    if (q.type === 'single') return String(q.correctAnswer || '')
    if (q.type === 'multiple') return Array.isArray(q.correctAnswer) ? q.correctAnswer.join('、') : String(q.correctAnswer || '')
    if (q.type === 'true_false') {
      const v = String(q.correctAnswer || '')
      if (v === 'A') return '正确'
      if (v === 'B') return '错误'
      return v
    }
    return String(q.correctAnswer || '')
  }

  return (
    <div className={locked ? 'opacity-60 select-none [&_input]:pointer-events-none [&_button]:pointer-events-none [&_[role="combobox"]]:pointer-events-none [&_[role="checkbox"]]:pointer-events-none' : ''}>
      <div className="space-y-3">
        {!hideTopBar && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm text-gray-600">
                题目数量：{questions.length}
                {mode === 'edit' && selectedIds.size > 0 ? ` · 已选 ${selectedIds.size} 道` : ''}
              </div>
              <div className="flex items-center gap-2">
                {mode === 'edit' && (
                  <>
                    <Button type="button" size="sm" variant="outline" onClick={selectAllVisible}>全选</Button>
                    <Button type="button" size="sm" variant="outline" disabled={selectedIds.size === 0} onClick={() => setSelectedIds(new Set())}>
                      取消选择
                    </Button>
                    <Button type="button" size="sm" variant="destructive" disabled={selectedIds.size === 0} onClick={deleteSelected}>
                      删除选中
                    </Button>
                  </>
                )}
                {mode === 'edit' && onAddQuestion && (
                  <Button type="button" size="sm" className="bg-blue-600 hover:bg-blue-700 text-white" onClick={onAddQuestion}>
                    添加题目
                  </Button>
                )}
              </div>
            </div>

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
                  if (!v.trim()) setSearchQuery('')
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
          </>
        )}
      </div>

      <div className="space-y-4 mt-4">
        {filteredEntries.length === 0 ? (
          <p className="text-center text-gray-500 py-8">暂无题目</p>
        ) : (
          filteredEntries.map(({ question, originalIndex }, index) => (
            <Card key={question.id || `q-${originalIndex}`} className="border">
              <CardContent className="p-4">
                {mode === 'edit' && (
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
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-2 md:items-end">
                        <div className="flex flex-col gap-1.5 min-w-0">
                          <Label className="text-xs text-gray-600">题型</Label>
                          <Select value={question.type} onValueChange={v => handleQuestionUpdate(originalIndex, 'type', v)}>
                            <SelectTrigger className="h-10 w-full"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="single">单选题</SelectItem>
                              <SelectItem value="multiple">多选题</SelectItem>
                              <SelectItem value="true_false">判断题</SelectItem>
                              {question.type === 'short_answer' && (
                                <SelectItem value="short_answer">简答题（请改为其它题型）</SelectItem>
                              )}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="flex flex-col gap-1.5 min-w-0">
                          <Label className="text-xs text-gray-600">难度</Label>
                          <Select value={question.difficulty || 'medium'} onValueChange={v => handleQuestionUpdate(originalIndex, 'difficulty', v)}>
                            <SelectTrigger className="h-10 w-full"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="easy">简单</SelectItem>
                              <SelectItem value="medium">中等</SelectItem>
                              <SelectItem value="hard">困难</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="flex flex-col gap-1.5 min-w-0">
                          <Label className="text-xs text-gray-600">分值</Label>
                          <Input
                            type="number"
                            min={0}
                            step={0.5}
                            className="h-10"
                            value={question.score !== undefined && question.score !== null ? String(question.score) : ''}
                            placeholder="按考试默认"
                            onChange={(e) => {
                              const raw = e.target.value.trim()
                              if (raw === '') handleQuestionUpdate(originalIndex, 'score', undefined)
                              else {
                                const n = parseFloat(raw)
                                handleQuestionUpdate(originalIndex, 'score', Number.isFinite(n) && n >= 0 ? n : undefined)
                              }
                            }}
                          />
                        </div>
                      </div>

                      {question.type !== 'true_false' && question.type !== 'short_answer' && (
                        <div className="space-y-2 mt-3">
                          {question.options.map((option, optionIndex) => (
                            <div key={optionIndex} className="flex items-center space-x-2">
                              <span className="text-sm font-medium text-gray-600 w-6">{String.fromCharCode(65 + optionIndex)}.</span>
                              <Input
                                value={option}
                                onChange={e => {
                                  const next = [...questions]
                                  const opts = [...next[originalIndex].options]
                                  opts[optionIndex] = e.target.value
                                  next[originalIndex] = { ...next[originalIndex], options: opts }
                                  onChange(next)
                                }}
                              />
                            </div>
                          ))}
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
                                {['A', 'B', 'C', 'D'].map(L => <SelectItem key={L} value={L}>{L}</SelectItem>)}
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
                )}

                {mode === 'view' && (
                  <div>
                    <div className="flex flex-wrap items-center gap-2 mb-2">
                      <h4 className="font-medium text-gray-900">第 {index + 1} 题</h4>
                      <span className="text-xs px-2 py-0.5 rounded bg-gray-100 text-gray-700">
                        难度：{question.difficulty === 'easy' ? '简单' : question.difficulty === 'hard' ? '困难' : '中等'}
                      </span>
                      {question.score != null && Number.isFinite(Number(question.score)) && (
                        <span className="text-xs px-2 py-0.5 rounded bg-indigo-50 text-indigo-800">分值：{question.score}</span>
                      )}
                    </div>
                    <p className="text-sm text-gray-800 whitespace-pre-wrap mb-3">{question.content}</p>
                    {question.type !== 'true_false' && (
                      <div className="text-sm text-gray-700 space-y-1 mb-2">
                        {(question.options || []).map((opt, i) => (
                          <div key={i}>
                            <span className="font-medium text-gray-600">{String.fromCharCode(65 + i)}.</span> {opt || '（空）'}
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="text-sm">
                      <span className="text-gray-600">正确答案：</span>
                      <span className="font-medium text-indigo-800">{formatAnswerText(question)}</span>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          ))
        )}
      </div>
    </div>
  )
}

