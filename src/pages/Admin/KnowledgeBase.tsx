import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { FileText, Trash2, FolderOpen, ChevronDown, ChevronRight, MoreVertical } from 'lucide-react'
import FileUpload from '@/components/FileUpload'
import {
  getKnowledgeFolders,
  createKnowledgeFolder,
  deleteKnowledgeFolder,
  shareKnowledgeFolder,
  getKnowledgeAssets,
  deleteKnowledgeAsset,
  downloadKnowledgeAsset,
  uploadKnowledgeAsset,
} from '@/services/courseApi'
import {
  addLocationSuffix,
  ensureUniqueName,
  confirmDuplicateName,
  type UploadLocation,
} from '@/utils/fileName'
import { useAuthStore } from '@/store/authStore'
import { authApi } from '@/services/authApi'

const KNOWLEDGE_SELECTED_FOLDER_KEY = 'admin_knowledge_selected_folder_id'

export default function KnowledgeBase() {
  const { user } = useAuthStore()
  const [folders, setFolders] = useState<any[]>([])
  const [assets, setAssets] = useState<any[]>([])
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(() => {
    try {
      const v = sessionStorage.getItem(KNOWLEDGE_SELECTED_FOLDER_KEY)
      if (v === '__ROOT__') return null
      if (!v || v === '__ALL__') return 'all'
      return v
    } catch {
      return 'all'
    }
  })
  const [expandedFolderIds, setExpandedFolderIds] = useState<Set<string>>(new Set())
  const [folderMenuOpen, setFolderMenuOpen] = useState<string | 'root' | null>(null)
  const [newFolderParentId, setNewFolderParentId] = useState<string | null | undefined>(undefined)
  const [newFolderName, setNewFolderName] = useState('')
  const [showOnlyOperableFolders, setShowOnlyOperableFolders] = useState(false)
  const [folderBatchMode, setFolderBatchMode] = useState(false)
  const [selectedFolderIds, setSelectedFolderIds] = useState<Set<string>>(new Set())
  const [allUsers, setAllUsers] = useState<{ id: string; name: string; email: string; role?: string }[]>([])
  const [sharingFolder, setSharingFolder] = useState<any | null>(null)
  const [shareTargetIds, setShareTargetIds] = useState<Set<string>>(new Set())

  const load = async () => {
    try {
      const [fs, as] = await Promise.all([getKnowledgeFolders(), getKnowledgeAssets()])
      setFolders(fs)
      setAssets(as)
      if (selectedFolderId && selectedFolderId !== 'all') {
        const exists = fs.some((f: any) => String(f.id) === String(selectedFolderId))
        if (!exists) setSelectedFolderId('all')
      }
    } catch (e: any) {
      alert(e?.message || '加载知识库数据失败')
      setFolders([])
      setAssets([])
    }
  }

  useEffect(() => {
    load().catch(() => {})
  }, [])
  useEffect(() => {
    authApi.getUsers().then(setAllUsers).catch(() => setAllUsers([]))
  }, [])

  useEffect(() => {
    try {
      if (selectedFolderId === null) {
        sessionStorage.setItem(KNOWLEDGE_SELECTED_FOLDER_KEY, '__ROOT__')
      } else if (selectedFolderId === 'all') {
        sessionStorage.setItem(KNOWLEDGE_SELECTED_FOLDER_KEY, '__ALL__')
      } else {
        sessionStorage.setItem(KNOWLEDGE_SELECTED_FOLDER_KEY, selectedFolderId)
      }
    } catch {
      // ignore
    }
  }, [selectedFolderId])

  const rootFolders = useMemo(() => folders.filter(f => !f.parentId), [folders])
  const getChildren = (parentId: string) => folders.filter(f => String(f.parentId || '') === parentId)

  const canViewFolder = (folder: any) => {
    if (!user) return false
    if (user.role === 'admin') return true
    if (String(folder?.ownerId) === String(user.id)) return true
    return (folder?.sharedWithIds || []).map(String).includes(String(user.id))
  }
  const canOperateFolder = (folder: any) => canViewFolder(folder)
  const rootFoldersToShow =
    user?.role === 'sub_admin' && showOnlyOperableFolders
      ? rootFolders.filter(canViewFolder)
      : rootFolders
  const getChildrenToShow = (parentId: string) => {
    const children = getChildren(parentId)
    if (user?.role !== 'sub_admin' || !showOnlyOperableFolders) return children
    return children.filter(canViewFolder)
  }

  const isFolderEmpty = (id: string) => {
    const children = getChildren(id)
    const assetsInFolder = assets.filter(a => String(a.folderId || '') === id)
    return children.length === 0 && assetsInFolder.length === 0
  }

  const collectAllOperableFolderIds = (): string[] => {
    const ids: string[] = []
    const visit = (list: any[]) => {
      list.forEach(f => {
        if (canOperateFolder(f)) ids.push(String(f.id))
        visit(getChildrenToShow(String(f.id)))
      })
    }
    visit(rootFoldersToShow)
    return ids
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
    for (const id of ids) {
      const folder = folders.find(f => String(f.id) === id)
      if (!folder || (user?.role === 'sub_admin' && !canOperateFolder(folder))) continue
      try {
        await deleteKnowledgeFolder(Number(id))
      } catch (_) {}
    }
    setFolderBatchMode(false)
    setSelectedFolderIds(new Set())
    if (selectedFolderId && selectedFolderIds.has(selectedFolderId)) setSelectedFolderId('all')
    await load()
  }

  const toggleExpand = (folderId: string) => {
    setExpandedFolderIds(prev => {
      const next = new Set(prev)
      if (next.has(folderId)) next.delete(folderId)
      else next.add(folderId)
      return next
    })
  }

  const visibleAssets = useMemo(
    () => {
      if (user?.role === 'sub_admin' && selectedFolderId && selectedFolderId !== 'all') {
        const sf = folders.find(f => String(f.id) === String(selectedFolderId))
        if (sf && !canViewFolder(sf)) return []
      }
      if (selectedFolderId === 'all') return assets
      if (selectedFolderId === null) return assets.filter(a => !a.folderId)
      return assets.filter(a => String(a.folderId || '') === selectedFolderId)
    },
    [assets, selectedFolderId, folders, user],
  )

  const selectedFolder = useMemo(
    () => (selectedFolderId && selectedFolderId !== 'all' ? folders.find(f => String(f.id) === selectedFolderId) : null),
    [folders, selectedFolderId],
  )
  const canOperateSelectedFolder = !selectedFolder || canOperateFolder(selectedFolder)
  const canViewSelectedFolder = !selectedFolder || canViewFolder(selectedFolder)

  const handleAddFolder = async (parentId?: string | null) => {
    const name = newFolderName.trim()
    if (!name) return
    await createKnowledgeFolder({ name, parentId: parentId ?? null })
    setNewFolderName('')
    setNewFolderParentId(undefined)
    setFolderMenuOpen(null)
    await load()
  }

  const handleUpload = async (file: File) => {
    const location: UploadLocation = 'knowledge'
    const nameWithSuffix = addLocationSuffix(file.name, location)
    const existingNames = visibleAssets.map((a: any) => a.name)
    const uniqueName = ensureUniqueName(nameWithSuffix, existingNames)
    if (uniqueName !== nameWithSuffix && !confirmDuplicateName(uniqueName)) return
    await uploadKnowledgeAsset(file, selectedFolderId === 'all' ? null : selectedFolderId, uniqueName)
    await load()
  }

  const handleDownloadAsset = async (asset: any) => {
    try {
      const blob = await downloadKnowledgeAsset(asset.id)
      const objectUrl = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = objectUrl
      a.download = asset.name || 'knowledge-file'
      a.click()
      URL.revokeObjectURL(objectUrl)
    } catch {
      alert('下载失败，请重新登录后重试')
    }
  }

  const renderFolderMenu = (id: string | 'root') => {
    if (folderMenuOpen !== id) return null
    const isRoot = id === 'root'
    const folder = isRoot ? null : folders.find(f => String(f.id) === id)
    const canManageThis = isRoot || !user ? true : (!!folder && canOperateFolder(folder))
    return (
      <div
        className="absolute right-0 top-full mt-0.5 z-10 bg-white border rounded-md shadow-lg py-1 min-w-[140px]"
        onClick={e => e.stopPropagation()}
      >
        <button
          type="button"
          className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100"
          onClick={() => {
            setNewFolderParentId(isRoot ? null : id)
            setNewFolderName('')
            setFolderMenuOpen(null)
          }}
        >
          新建分类
        </button>
        {isRoot && (
          <button
            type="button"
            className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100 text-red-600"
            onClick={() => { setFolderMenuOpen(null); setFolderBatchMode(true) }}
          >
            批量删除
          </button>
        )}
        {user?.role === 'sub_admin' && isRoot && (
          <button
            type="button"
            className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100 flex items-center justify-between"
            onClick={() => {
              setShowOnlyOperableFolders(prev => {
                const next = !prev
                if (next && selectedFolderId) {
                  const f = folders.find(fd => String(fd.id) === selectedFolderId)
                  if (f && !canViewFolder(f)) setSelectedFolderId('all')
                }
                return next
              })
              setFolderMenuOpen(null)
            }}
          >
            <span>只查看可见分类</span>
            {showOnlyOperableFolders && <span className="text-indigo-600">✓</span>}
          </button>
        )}
        {!isRoot && canManageThis && (
          <button
            type="button"
            className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100"
            onClick={() => {
              const currentFolder = folders.find(f => String(f.id) === String(id))
              if (!currentFolder) return
              setShareTargetIds(new Set((currentFolder.sharedWithIds || []).map(String)))
              setSharingFolder(currentFolder)
              setFolderMenuOpen(null)
            }}
          >
            分享
          </button>
        )}
        {!isRoot && canManageThis && (
          <button
            type="button"
            className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100 text-red-600"
            onClick={async () => {
              setFolderMenuOpen(null)
              try {
                await deleteKnowledgeFolder(Number(id))
                if (selectedFolderId === id) setSelectedFolderId('all')
                await load()
              } catch (e: any) {
                alert(e?.message || '删除失败')
              }
            }}
          >
            删除
          </button>
        )}
      </div>
    )
  }

  const renderFolderItem = (folder: any, depth: number) => {
    const children = getChildrenToShow(String(folder.id))
    const isExpanded = expandedFolderIds.has(String(folder.id))
    const isSelected = selectedFolderId === String(folder.id)
    const canManage = user && canOperateFolder(folder)
    const nameClass = user?.role === 'sub_admin' ? (canManage ? 'font-semibold text-gray-900' : 'text-gray-400') : ''
    return (
      <div key={folder.id} className="flex flex-col">
        <div
          className={`flex items-center gap-1 py-1.5 px-2 rounded cursor-pointer text-sm ${isSelected ? 'bg-indigo-100 text-indigo-800' : 'hover:bg-gray-100'}`}
          style={{ paddingLeft: 8 + depth * 16 }}
          onClick={() => { setSelectedFolderId(String(folder.id)); setFolderMenuOpen(null) }}
        >
          {folderBatchMode && canManage && (
            <input
              type="checkbox"
              checked={selectedFolderIds.has(String(folder.id))}
              onChange={e => { e.stopPropagation() }}
              onClick={e => {
                e.stopPropagation()
                setSelectedFolderIds(prev => {
                  const n = new Set(prev)
                  if (n.has(String(folder.id))) n.delete(String(folder.id))
                  else n.add(String(folder.id))
                  return n
                })
              }}
              className="h-3.5 w-3.5 rounded border-gray-300 shrink-0"
            />
          )}
          <button
            type="button"
            className="p-0 border-0 bg-transparent cursor-pointer flex items-center"
            onClick={e => {
              e.stopPropagation()
              toggleExpand(String(folder.id))
            }}
          >
            {children.length > 0 ? (isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />) : <span className="w-4 inline-block" />}
          </button>
          <FolderOpen className="h-4 w-4 text-amber-600 shrink-0" />
          <span className={`truncate flex-1 min-w-0 ${nameClass}`}>{folder.name}</span>
          <div className="relative shrink-0">
            <Button
              variant="ghost"
              size="icon"
              className={`h-6 w-6 ${canManage ? 'text-gray-400 hover:text-gray-700' : 'text-gray-300 cursor-not-allowed opacity-60'}`}
              onClick={e => {
                e.stopPropagation()
                if (!canManage) {
                  alert('无权限操作')
                  return
                }
                setFolderMenuOpen(prev => (prev === String(folder.id) ? null : String(folder.id)))
              }}
            >
              <MoreVertical className="h-4 w-4" />
            </Button>
            {renderFolderMenu(String(folder.id))}
          </div>
        </div>
        {newFolderParentId === String(folder.id) && (
          <div className="flex flex-col gap-1 pt-1" style={{ paddingLeft: 24 + depth * 16 }}>
            <Input
              placeholder="分类名称"
              value={newFolderName}
              onChange={e => setNewFolderName(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleAddFolder(newFolderParentId)}
              className="h-8 text-sm"
            />
            <div className="flex gap-1">
              <Button size="sm" className="flex-1 h-7 text-xs" onClick={() => handleAddFolder(newFolderParentId)}>
                确定
              </Button>
              <Button size="sm" variant="outline" className="flex-1 h-7 text-xs" onClick={() => { setNewFolderParentId(undefined); setNewFolderName('') }}>
                取消
              </Button>
            </div>
          </div>
        )}
        {isExpanded && children.map((f: any) => renderFolderItem(f, depth + 1))}
      </div>
    )
  }

  return (
    <div className="flex flex-col flex-1 min-h-0 space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-gray-900">知识库管理</h1>
        <p className="text-gray-600 mt-1">按分类管理 PDF/Word/Excel/TXT/视频等素材，供课时与考试复用。</p>
      </div>

      <div className="flex gap-4 flex-1 min-h-0">
        <div className="w-64 shrink-0 border rounded-lg bg-gray-50 flex flex-col min-h-0 self-stretch">
          <div className="p-2 shrink-0 space-y-1">
            <div className="relative flex items-center gap-2">
              <div
                className={`flex-1 flex items-center gap-2 py-2 px-2 rounded cursor-pointer text-sm ${selectedFolderId === 'all' ? 'bg-indigo-100 text-indigo-800' : 'hover:bg-gray-100'}`}
                onClick={() => setSelectedFolderId('all')}
              >
                <FolderOpen className="h-4 w-4 text-amber-600 shrink-0" />
                <span>全部素材</span>
              </div>
            </div>
            <div className="relative flex items-center gap-2">
              <div
                className={`flex-1 flex items-center gap-2 py-2 px-2 rounded cursor-pointer text-sm ${selectedFolderId === null ? 'bg-indigo-100 text-indigo-800' : 'hover:bg-gray-100'}`}
                onClick={() => setSelectedFolderId(null)}
              >
                <FolderOpen className="h-4 w-4 text-amber-600 shrink-0" />
                <span>根目录</span>
              </div>
              <div className="relative shrink-0">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6 text-gray-400 hover:text-gray-700"
                  onClick={e => {
                    e.stopPropagation()
                    setFolderMenuOpen(prev => (prev === 'root' ? null : 'root'))
                  }}
                >
                  <MoreVertical className="h-4 w-4" />
                </Button>
                {renderFolderMenu('root')}
              </div>
            </div>
            {newFolderParentId === null && (
              <div className="flex flex-col gap-1 pt-1 border-t">
                <Input
                  placeholder="分类名称"
                  value={newFolderName}
                  onChange={e => setNewFolderName(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && handleAddFolder(newFolderParentId)}
                  className="h-8 text-sm"
                />
                <div className="flex gap-1">
                  <Button size="sm" className="flex-1 h-7 text-xs" onClick={() => handleAddFolder(newFolderParentId)}>
                    确定
                  </Button>
                  <Button size="sm" variant="outline" className="flex-1 h-7 text-xs" onClick={() => { setNewFolderParentId(undefined); setNewFolderName('') }}>
                    取消
                  </Button>
                </div>
              </div>
            )}
            {folderBatchMode && (
              <div className="px-2 pb-2 flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setSelectedFolderIds(new Set(collectAllOperableFolderIds()))}>
                  全选
                </Button>
                <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => setSelectedFolderIds(new Set())}>
                  取消全选
                </Button>
                {selectedFolderIds.size > 0 && (
                  <Button variant="outline" size="sm" className="h-8 text-xs text-red-600 border-red-200 hover:bg-red-50" onClick={handleBatchDeleteFolders}>
                    删除选中 ({selectedFolderIds.size})
                  </Button>
                )}
                <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => { setFolderBatchMode(false); setSelectedFolderIds(new Set()) }}>
                  取消
                </Button>
              </div>
            )}
          </div>
          <div className="flex-1 overflow-y-auto overflow-x-hidden p-2 pt-0 min-h-0">
            {rootFoldersToShow.map((f: any) => renderFolderItem(f, 0))}
          </div>
        </div>

        <div className="flex-1 min-w-0 border rounded-lg bg-white flex flex-col min-h-0">
          <div className="p-4 border-b flex items-center justify-between">
            <div>
              <h2 className="text-lg font-semibold text-gray-900">
                {selectedFolderId === 'all'
                  ? '全部素材'
                  : selectedFolderId === null
                    ? '根目录素材'
                    : `${folders.find(f => String(f.id) === selectedFolderId)?.name || '分类'} · 素材`}
              </h2>
              <p className="text-xs text-gray-500 mt-1">
                {user?.role === 'sub_admin' && !canViewSelectedFolder ? '无权限查看该分类素材' : `共 ${visibleAssets.length} 个文件`}
              </p>
            </div>
            <div className="flex items-center gap-2" />
          </div>

          <div className="p-4 border-b">
            {canOperateSelectedFolder && canViewSelectedFolder ? (
              <FileUpload variant="lesson" onFileUpload={handleUpload} />
            ) : (
              user?.role === 'sub_admin' && <p className="text-sm text-gray-500">无权限在此分类下查看/上传或新建子分类</p>
            )}
          </div>

          <div className="p-4 overflow-y-auto flex-1 min-h-0">
            <div className="space-y-2">
              {visibleAssets.map((a) => (
                <div key={a.id} className="border rounded-lg p-3 flex items-center justify-between">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <FileText className="h-4 w-4 text-gray-500" />
                      <span className="font-medium text-sm truncate" title={a.name}>{a.name}</span>
                    </div>
                    <p className="text-xs text-gray-500 mt-1">{(a.type || '').toString()} · {(Number(a.size || 0) / (1024 * 1024)).toFixed(2)} MB</p>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button variant="ghost" size="sm" onClick={() => handleDownloadAsset(a)}>下载</Button>
                    {(user?.role === 'admin' || String(a.ownerId) === String(user?.id)) && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-red-600"
                        onClick={async () => {
                          await deleteKnowledgeAsset(Number(a.id))
                          await load()
                        }}
                      >
                        <Trash2 className="h-4 w-4 mr-1" />
                        删除
                      </Button>
                    )}
                  </div>
                </div>
              ))}
              {visibleAssets.length === 0 && <p className="text-sm text-gray-500">暂无素材</p>}
            </div>
          </div>
        </div>
      </div>
      {sharingFolder && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-lg shadow-xl">
            <div className="px-4 py-3 border-b flex items-center justify-between">
              <h3 className="text-base font-semibold">分享分类：{sharingFolder.name}</h3>
              <button type="button" className="text-gray-500 hover:text-gray-700" onClick={() => setSharingFolder(null)}>
                <span className="text-lg">×</span>
              </button>
            </div>
            <div className="p-4 space-y-2 max-h-[50vh] overflow-y-auto">
              {allUsers.filter(u => u.role === 'sub_admin').map(u => (
                <label key={u.id} className="flex items-center justify-between text-sm border rounded px-3 py-2">
                  <span>{u.name}（{u.email}）</span>
                  <input
                    type="checkbox"
                    checked={shareTargetIds.has(String(u.id))}
                    onChange={() => {
                      setShareTargetIds(prev => {
                        const n = new Set(prev)
                        const id = String(u.id)
                        if (n.has(id)) n.delete(id)
                        else n.add(id)
                        return n
                      })
                    }}
                  />
                </label>
              ))}
            </div>
            <div className="px-4 py-3 border-t flex justify-end gap-2">
              <Button variant="outline" onClick={() => setSharingFolder(null)}>取消</Button>
              <Button
                className="bg-indigo-600 hover:bg-indigo-700 text-white"
                onClick={async () => {
                  try {
                    await shareKnowledgeFolder(Number(sharingFolder.id), Array.from(shareTargetIds))
                    setSharingFolder(null)
                    await load()
                  } catch (e: any) {
                    alert(e?.message || '保存分享失败')
                  }
                }}
              >
                保存分享
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

