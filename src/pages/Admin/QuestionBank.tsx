import { useState, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Edit, Trash2, Eye, X, ChevronRight, ChevronDown, FolderOpen, MoreVertical, Plus } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { authApi } from '@/services/authApi'
import {
  getQuestionBankFolders,
  createQuestionBankFolder,
  deleteQuestionBankFolder,
  shareQuestionBankFolder,
  listQuestionBanks,
  deleteQuestionBank,
  type QuestionBankSummary,
} from '@/services/questionBankApi'
import { Folder } from '@/types/folder'
import CreateExamModal from '@/components/CreateExamModal'
import QuestionBankQuestionsModal from '@/components/QuestionBankQuestionsModal'
import AddQuestionsToBankModal from '@/components/AddQuestionsToBankModal'
import { useAuthStore } from '@/store/authStore'

const QUESTION_SELECTED_FOLDER_KEY = 'admin_question_bank_selected_folder_id'

function buildFolderTree(folders: Folder[]) {
  const root = folders.filter(f => !f.parentId)
  const getChildren = (id: string) => folders.filter(f => f.parentId === id)
  return { root, getChildren }
}

export default function QuestionBankManagement() {
  const { user } = useAuthStore()
  const [items, setItems] = useState<QuestionBankSummary[]>([])
  const [qbFolders, setQbFolders] = useState<Folder[]>([])
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(() => {
    try {
      const v = sessionStorage.getItem(QUESTION_SELECTED_FOLDER_KEY)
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
  const [showOnlyOperableFolders, setShowOnlyOperableFolders] = useState(false)
  const [folderBatchMode, setFolderBatchMode] = useState(false)
  const [itemBatchMode, setItemBatchMode] = useState(false)
  const [selectedFolderIds, setSelectedFolderIds] = useState<Set<string>>(() => new Set())
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(() => new Set())
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [questionsModal, setQuestionsModal] = useState<{ bankId: string; title: string; mode: 'view' | 'edit' } | null>(null)
  const [addQuestionsModal, setAddQuestionsModal] = useState<{ bankId: string; title: string } | null>(null)

  useEffect(() => {
    authApi.getUsers().then(setAllUsers).catch(() => setAllUsers([]))
  }, [])

  useEffect(() => {
    loadQuestionBankFolders()
  }, [user])

  useEffect(() => {
    loadItems()
  }, [user, qbFolders])

  useEffect(() => {
    try {
      sessionStorage.setItem(QUESTION_SELECTED_FOLDER_KEY, selectedFolderId ?? '__ROOT__')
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
  const selectedFolder = selectedFolderId ? qbFolders.find(f => String(f.id) === String(selectedFolderId)) : null
  const canOperateSelectedFolder = !user
    ? false
    : selectedFolderId === null
      ? user.role === 'admin' || user.role === 'sub_admin'
      : !!(selectedFolder && canOperateFolder(selectedFolder))

  const canOperateBank = (b: QuestionBankSummary) => {
    if (!user) return false
    if (user.role === 'admin') return true
    if (String(b.ownerId) === String(user.id)) return true
    if (b.folderId) {
      const f = qbFolders.find(x => String(x.id) === String(b.folderId))
      return !!(f && canOperateFolder(f as Folder))
    }
    return false
  }

  const loadQuestionBankFolders = async () => {
    try {
      const list = await getQuestionBankFolders()
      setQbFolders(list as Folder[])
      if (selectedFolderId !== null && !list.some(f => String(f.id) === String(selectedFolderId))) {
        setSelectedFolderId(null)
      }
    } catch {
      setQbFolders([])
    }
  }

  const loadItems = async () => {
    setLoading(true)
    try {
      const banks = await listQuestionBanks()
      const visible =
        user?.role === 'sub_admin'
          ? banks.filter(b => {
              const fid = b.folderId
              if (!fid) return String(b.ownerId) === String(user.id)
              const folder = qbFolders.find(f => String(f.id) === String(fid))
              return !!folder && canViewFolder(folder as Folder)
            })
          : banks
      setItems(visible)
    } finally {
      setLoading(false)
    }
  }

  const itemsInFolder = (() => {
    if (user?.role === 'sub_admin' && selectedFolderId && selectedFolder && !canViewFolder(selectedFolder)) return []
    return items.filter(e => String(e.folderId ?? '') === String(selectedFolderId ?? ''))
  })()

  const toggleExpand = (id: string) => {
    setExpandedFolderIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleAddFolder = async (parentId: string | null) => {
    const name = newFolderName.trim()
    if (!name || !user) return
    try {
      await createQuestionBankFolder({ name, parentId })
      setNewFolderName('')
      setNewFolderParentId(undefined)
      setFolderMenuOpen(null)
      await loadQuestionBankFolders()
      if (parentId) setExpandedFolderIds(prev => new Set(prev).add(parentId))
    } catch (err: any) {
      alert(err?.message || '创建分类失败')
    }
  }

  const isFolderEmpty = (id: string) => {
    const children = qbFolders.filter(f => f.parentId === id)
    const inThisFolder = items.filter(e => String(e.folderId ?? '') === String(id))
    return children.length === 0 && inThisFolder.length === 0
  }

  const handleDeleteFolder = async (id: string) => {
    const folder = qbFolders.find(f => f.id === id)
    if (!folder) return
    if (user?.role === 'sub_admin' && !canOperateFolder(folder)) return
    try {
      await deleteQuestionBankFolder(Number(id))
      await loadQuestionBankFolders()
      await loadItems()
      setSelectedFolderIds(prev => { const n = new Set(prev); n.delete(id); return n })
      if (selectedFolderId === id) setSelectedFolderId(null)
    } catch (err: any) {
      alert(err?.message || '删除失败')
    }
  }

  const handleBatchDeleteFolders = async () => {
    const ids = Array.from(selectedFolderIds)
    if (ids.length === 0) return
    const nonEmpty = ids.filter(id => !isFolderEmpty(id))
    if (nonEmpty.length > 0) {
      alert(`所选分类中有 ${nonEmpty.length} 个非空，无法删除。请先清空或取消勾选。`)
      return
    }
    if (!confirm(`确定要删除选中的 ${ids.length} 个分类吗？`)) return
    const toDelete = ids.filter(id => {
      const folder = qbFolders.find(f => f.id === id)
      return !!(folder && canOperateFolder(folder))
    })
    for (const id of toDelete) {
      await deleteQuestionBankFolder(Number(id))
    }
    setSelectedFolderIds(new Set())
    setFolderBatchMode(false)
    await loadQuestionBankFolders()
    await loadItems()
    if (ids.includes(selectedFolderId ?? '')) setSelectedFolderId(null)
  }

  const handleBatchDeleteItems = async () => {
    const ids = Array.from(selectedItemIds)
    if (ids.length === 0) return
    if (!confirm(`确定要删除选中的 ${ids.length} 个题库吗？`)) return
    for (const bankId of ids) {
      try {
        await deleteQuestionBank(bankId)
      } catch {
        /* 下一条 */
      }
    }
    setSelectedItemIds(new Set())
    setItemBatchMode(false)
    loadItems()
  }

  const handleCreate = () => {
    if (!canOperateSelectedFolder) {
      alert('无权限操作')
      return
    }
    setShowCreateModal(true)
  }

  const handleDeleteBank = async (bankId: string) => {
    if (!confirm('确定要删除整个题库吗？此操作不可恢复。')) return
    try {
      await deleteQuestionBank(bankId)
      loadItems()
    } catch (err: any) {
      alert(err?.message || '删除失败')
    }
  }

  const { root: rootFolders, getChildren } = buildFolderTree(qbFolders)
  const rootFoldersToShow = user?.role === 'sub_admin' && showOnlyOperableFolders ? rootFolders.filter(canViewFolder) : rootFolders
  const getChildrenToShow = (parentId: string) => {
    const children = getChildren(parentId)
    if (user?.role !== 'sub_admin' || !showOnlyOperableFolders) return children
    return children.filter(canViewFolder)
  }

  const collectAllOperableFolderIds = (): string[] => {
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
    const folder = isRoot ? null : qbFolders.find(f => f.id === id)
    const canManageThis = isRoot || !user ? true : (!!folder && canOperateFolder(folder))
    return (
      <div className="absolute right-0 top-full mt-0.5 z-10 bg-white border rounded-md shadow-lg py-1 min-w-[140px]" onClick={e => e.stopPropagation()}>
        <button type="button" className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100" onClick={() => { setNewFolderParentId(isRoot ? null : id); setNewFolderName(''); setFolderMenuOpen(null) }}>新建分类</button>
        {isRoot && <button type="button" className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100 text-red-600" onClick={() => { setFolderMenuOpen(null); setFolderBatchMode(true) }}>批量删除</button>}
        {user?.role === 'sub_admin' && isRoot && (
          <button type="button" className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100 flex items-center justify-between" onClick={() => { setShowOnlyOperableFolders(prev => !prev); setFolderMenuOpen(null) }}>
            <span>只查看可见分类</span>
            {showOnlyOperableFolders && <span className="text-indigo-600">✓</span>}
          </button>
        )}
        {!isRoot && canManageThis && <button type="button" className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100" onClick={() => { const f = qbFolders.find(x => String(x.id) === String(id)); if (!f) return; setShareTargetIds(new Set((f.sharedWithIds || []).map(String))); setSharingFolder(f); setFolderMenuOpen(null) }}>分享</button>}
        {!isRoot && canManageThis && <button type="button" className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100 text-red-600" onClick={() => { setFolderMenuOpen(null); handleDeleteFolder(id) }}>删除</button>}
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
        <div className={`flex items-center gap-1 py-1.5 px-2 rounded cursor-pointer text-sm ${isSelected ? 'bg-indigo-100 text-indigo-800' : 'hover:bg-gray-100'}`} style={{ paddingLeft: 8 + depth * 16 }} onClick={() => { setSelectedFolderId(folderId); setFolderMenuOpen(null) }}>
          {folderBatchMode && canManage && <input type="checkbox" checked={selectedFolderIds.has(folderId)} onChange={() => {}} onClick={e => { e.stopPropagation(); setSelectedFolderIds(prev => { const n = new Set(prev); if (n.has(folderId)) n.delete(folderId); else n.add(folderId); return n }) }} className="h-3.5 w-3.5 rounded border-gray-300 shrink-0" />}
          <button type="button" className="p-0 border-0 bg-transparent cursor-pointer flex items-center" onClick={e => { e.stopPropagation(); toggleExpand(folderId) }}>
            {children.length > 0 ? (isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />) : <span className="w-4 inline-block" />}
          </button>
          <FolderOpen className="h-4 w-4 text-amber-600 shrink-0" />
          <span className={`truncate flex-1 min-w-0 ${nameClass}`}>{folder.name}</span>
          <div className="relative shrink-0">
            <Button variant="ghost" size="icon" className={`h-6 w-6 ${canManage ? 'text-gray-400 hover:text-gray-700' : 'text-gray-300 cursor-not-allowed opacity-60'}`} onClick={e => { e.stopPropagation(); if (!canManage) return; setFolderMenuOpen(prev => prev === folderId ? null : folderId) }}>
              <MoreVertical className="h-4 w-4" />
            </Button>
            {renderFolderMenu(folderId)}
          </div>
        </div>
        {newFolderParentId === folderId && (
          <div className="flex flex-col gap-1 pt-1" style={{ paddingLeft: 24 + depth * 16 }}>
            <Input placeholder="分类名称" value={newFolderName} onChange={e => setNewFolderName(e.target.value)} onKeyDown={e => e.key === 'Enter' && handleAddFolder(newFolderParentId)} className="h-8 text-sm" />
            <div className="flex gap-1">
              <Button size="sm" className="flex-1 h-7 text-xs" onClick={() => handleAddFolder(newFolderParentId)}>确定</Button>
              <Button size="sm" variant="outline" className="flex-1 h-7 text-xs" onClick={() => { setNewFolderParentId(undefined); setNewFolderName('') }}>取消</Button>
            </div>
          </div>
        )}
        {isExpanded && children.map((f: Folder) => renderFolderItem(f, depth + 1))}
      </div>
    )
  }

  if (loading) {
    return <div className="text-center py-12"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600 mx-auto"></div><p className="text-gray-600 mt-4">加载题库中...</p></div>
  }

  return (
    <div className="flex flex-col flex-1 min-h-0 space-y-6">
      <div className="flex justify-between items-center shrink-0">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">题库管理</h1>
          <p className="text-gray-600 mt-1">创建和管理可复用题库</p>
        </div>
      </div>
      <div className="flex gap-4 flex-1 min-h-0">
        <div className="w-56 shrink-0 border rounded-lg bg-gray-50 flex flex-col min-h-0 self-stretch">
          <div className="p-2 shrink-0 space-y-1">
            <div className="relative flex items-center gap-2">
              <div className={`flex-1 flex items-center gap-2 py-2 px-2 rounded cursor-pointer text-sm ${selectedFolderId === null ? 'bg-indigo-100 text-indigo-800' : 'hover:bg-gray-100'}`} onClick={() => { setSelectedFolderId(null); setFolderMenuOpen(null) }}>
                <FolderOpen className="h-4 w-4 text-amber-600 shrink-0" />
                <span>全部 / 根目录</span>
              </div>
              <div className="relative shrink-0">
                <Button variant="ghost" size="icon" className="h-6 w-6 text-gray-400 hover:text-gray-700" onClick={e => { e.stopPropagation(); setFolderMenuOpen(prev => prev === 'root' ? null : 'root') }}>
                  <MoreVertical className="h-4 w-4" />
                </Button>
                {renderFolderMenu('root')}
              </div>
            </div>
            {newFolderParentId === null && (
              <div className="flex flex-col gap-1 pt-1 border-t">
                <Input placeholder="分类名称" value={newFolderName} onChange={e => setNewFolderName(e.target.value)} onKeyDown={e => e.key === 'Enter' && handleAddFolder(newFolderParentId)} className="h-8 text-sm" />
                <div className="flex gap-1">
                  <Button size="sm" className="flex-1 h-7 text-xs" onClick={() => handleAddFolder(newFolderParentId)}>确定</Button>
                  <Button size="sm" variant="outline" className="flex-1 h-7 text-xs" onClick={() => { setNewFolderParentId(undefined); setNewFolderName('') }}>取消</Button>
                </div>
              </div>
            )}
          </div>
          {folderBatchMode && (
            <div className="px-2 pb-2 flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setSelectedFolderIds(new Set(collectAllOperableFolderIds()))}>全选</Button>
              <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => setSelectedFolderIds(new Set())}>取消全选</Button>
              {selectedFolderIds.size > 0 && <Button variant="outline" size="sm" className="h-8 text-xs text-red-600 border-red-200 hover:bg-red-50" onClick={handleBatchDeleteFolders}>删除选中 ({selectedFolderIds.size})</Button>}
              <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => { setFolderBatchMode(false); setSelectedFolderIds(new Set()) }}>取消</Button>
            </div>
          )}
          <div className="flex-1 overflow-y-auto overflow-x-hidden p-2 pt-0 min-h-0">{rootFoldersToShow.map(f => renderFolderItem(f, 0))}</div>
        </div>

        <div className="flex-1 min-w-0 flex flex-col">
          <div className="flex justify-between items-center mb-4 flex-wrap gap-2">
            <p className="text-gray-600 text-sm">
              {selectedFolderId === null ? '根目录' : qbFolders.find(f => String(f.id) === String(selectedFolderId))?.name || '未命名'}
              {user?.role === 'sub_admin' && selectedFolder && !canViewFolder(selectedFolder) ? ' · 无权限查看' : ` · 共 ${itemsInFolder.length} 个题库`}
            </p>
            <div className="flex items-center gap-2">
              {itemBatchMode ? (
                <>
                  <Button variant="outline" size="sm" onClick={() => setSelectedItemIds(new Set(itemsInFolder.map((e: any) => e.id)))}>全选</Button>
                  <Button variant="ghost" size="sm" onClick={() => setSelectedItemIds(new Set())}>取消全选</Button>
                  {selectedItemIds.size > 0 && <Button variant="outline" size="sm" className="text-red-600 border-red-200 hover:bg-red-50" onClick={handleBatchDeleteItems}>删除选中 ({selectedItemIds.size})</Button>}
                  <Button variant="ghost" size="sm" onClick={() => { setItemBatchMode(false); setSelectedItemIds(new Set()) }}>取消</Button>
                </>
              ) : <Button variant="outline" size="sm" onClick={() => setItemBatchMode(true)} disabled={!canOperateSelectedFolder}>批量删除</Button>}
              <Button className="bg-indigo-600 hover:bg-indigo-700 text-white" disabled={!canOperateSelectedFolder} onClick={handleCreate}>创建新题库</Button>
            </div>
          </div>
          {itemsInFolder.length === 0 ? (
            <div className="text-center py-12"><p className="text-gray-600">该文件夹下暂无题库。请先创建题库或选择其他文件夹。</p></div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {itemsInFolder.map((item) => (
                <Card key={item.id} className="relative">
                  {itemBatchMode && canOperateSelectedFolder && (
                    <div className="absolute left-3 top-3 z-10" onClick={e => e.stopPropagation()}>
                      <input type="checkbox" checked={selectedItemIds.has(item.id)} onChange={() => {}} onClick={e => { e.stopPropagation(); setSelectedItemIds(prev => { const n = new Set(prev); if (n.has(item.id)) n.delete(item.id); else n.add(item.id); return n }) }} className="h-4 w-4 rounded border-gray-300" />
                    </div>
                  )}
                  <CardHeader className="pb-2">
                    <div className="min-w-0">
                      <CardTitle>{item.title}</CardTitle>
                      <CardDescription className="line-clamp-2">{item.description?.trim() || '（无描述）'}</CardDescription>
                    </div>
                  </CardHeader>
                  <CardContent>
                    <div className="space-y-2">
                      <div className="flex justify-between text-sm"><span className="text-gray-600">题目类型</span><span className="font-medium">单选 {item.questionTypes.single} | 多选 {item.questionTypes.multiple} | 判断 {item.questionTypes.trueFalse}</span></div>
                      <div className="flex justify-between text-sm"><span className="text-gray-600">创建时间</span><span className="font-medium">{new Date(item.createdAt).toLocaleDateString('zh-CN')}</span></div>
                      <div className="flex flex-nowrap gap-2 mt-4">
                        <Button variant="outline" size="sm" className="flex-1 min-w-0 px-2" onClick={() => setQuestionsModal({ bankId: item.id, title: item.title, mode: 'view' })}><Eye className="h-4 w-4 mr-0.5 shrink-0" /> 查看</Button>
                        <Button variant="outline" size="sm" className="flex-1 min-w-0 px-2" disabled={!canOperateBank(item)} onClick={() => setQuestionsModal({ bankId: item.id, title: item.title, mode: 'edit' })}><Edit className="h-4 w-4 mr-0.5 shrink-0" /> 修改</Button>
                        <Button variant="outline" size="sm" className="flex-1 min-w-0 px-2" disabled={!canOperateBank(item)} onClick={() => setAddQuestionsModal({ bankId: item.id, title: item.title })}><Plus className="h-4 w-4 mr-0.5 shrink-0" /> 新增</Button>
                        <Button variant="outline" size="sm" className="flex-1 min-w-0 px-2 text-red-600 border-red-200 hover:bg-red-50" disabled={!canOperateBank(item)} onClick={() => handleDeleteBank(item.id)}><Trash2 className="h-4 w-4 mr-0.5 shrink-0" /> 删除</Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </div>
      </div>

      <CreateExamModal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        onExamCreated={() => { loadItems(); loadQuestionBankFolders() }}
        selectedFolderId={selectedFolderId}
        selectedFolderName={selectedFolderId !== null ? qbFolders.find(f => String(f.id) === String(selectedFolderId))?.name : undefined}
        coursesForDefault={[]}
        mode="question_bank"
      />

      {questionsModal && (
        <QuestionBankQuestionsModal
          isOpen
          onClose={() => setQuestionsModal(null)}
          bankId={questionsModal.bankId}
          bankTitle={questionsModal.title}
          mode={questionsModal.mode}
          onSaved={() => {
            loadItems()
            setQuestionsModal(null)
          }}
        />
      )}

      {addQuestionsModal && (
        <AddQuestionsToBankModal
          isOpen
          bankId={addQuestionsModal.bankId}
          bankTitle={addQuestionsModal.title}
          onClose={() => setAddQuestionsModal(null)}
          onSaved={() => {
            loadItems()
            setAddQuestionsModal(null)
          }}
        />
      )}

      {sharingFolder && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-lg shadow-xl">
            <div className="px-4 py-3 border-b flex items-center justify-between">
              <h3 className="text-base font-semibold">分享分类：{sharingFolder.name}</h3>
              <button type="button" className="text-gray-500 hover:text-gray-700" onClick={() => setSharingFolder(null)}><X className="h-4 w-4" /></button>
            </div>
            <div className="p-4 space-y-2 max-h-[50vh] overflow-y-auto">
              {allUsers.filter(u => u.role === 'sub_admin').map(u => (
                <label key={u.id} className="flex items-center justify-between text-sm border rounded px-3 py-2">
                  <span>{u.name}（{u.email}）</span>
                  <input type="checkbox" checked={shareTargetIds.has(String(u.id))} onChange={() => { setShareTargetIds(prev => { const n = new Set(prev); const id = String(u.id); if (n.has(id)) n.delete(id); else n.add(id); return n }) }} />
                </label>
              ))}
            </div>
            <div className="px-4 py-3 border-t flex justify-end gap-2">
              <Button variant="outline" onClick={() => setSharingFolder(null)}>取消</Button>
              <Button className="bg-indigo-600 hover:bg-indigo-700 text-white" onClick={async () => { await shareQuestionBankFolder(Number(sharingFolder.id), Array.from(shareTargetIds)); setSharingFolder(null); await loadQuestionBankFolders() }}>保存分享</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
