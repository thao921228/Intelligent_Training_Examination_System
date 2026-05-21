import React, { useState, useEffect, useRef, useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { UserX, X, Upload, Shield, Download } from 'lucide-react'
import { authApi } from '@/services/authApi'
import { User } from '@/types/auth'
import { useAuthStore } from '@/store/authStore'
import { downloadCsvGbk, readCsvFileAsUtf8 } from '@/utils/csvGbk'
import { parseUserImportCsv, type UserImportRow } from '@/utils/userImportCsv'

const ROLE_LABELS: Record<string, string> = {
  admin: '主管理员',
  sub_admin: '子管理员',
  employee: '员工',
}

export default function UserManagement() {
  const { user: currentUser } = useAuthStore()
  const [users, setUsers] = useState<User[]>([])
  const [loading, setLoading] = useState(true)
  const [showAddModal, setShowAddModal] = useState(false)
  const [showImportModal, setShowImportModal] = useState(false)
  const [newUser, setNewUser] = useState({
    name: '', email: '', password: '', role: 'employee' as 'admin' | 'sub_admin' | 'employee',
    employeeId: '', center: '', department: '', jobTitle: '', subDepartment: '',
  })
  const [batchMode, setBatchMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [importData, setImportData] = useState<UserImportRow[]>([])
  const [importResult, setImportResult] = useState<{ created: number; skipped: any[] } | null>(null)
  const [importing, setImporting] = useState(false)
  const [searchTerm, setSearchTerm] = useState('')
  const [filterCenter, setFilterCenter] = useState('')
  const [filterDepartment, setFilterDepartment] = useState('')
  const [filterRole, setFilterRole] = useState<'' | 'admin' | 'sub_admin' | 'employee'>('')
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => { loadUsers() }, [])

  const loadUsers = async () => {
    setLoading(true)
    try {
      setUsers(await authApi.getUsers())
    } catch {
      setUsers([])
    } finally {
      setLoading(false)
    }
  }

  const centerOptions = useMemo(() => {
    const set = new Set<string>()
    users.forEach(u => { if (u.center) set.add(u.center) })
    return Array.from(set).sort()
  }, [users])

  const departmentOptions = useMemo(() => {
    const set = new Set<string>()
    const fc = filterCenter
    users.forEach(u => {
      if (u.department && (!fc || u.center === fc)) set.add(u.department)
    })
    return Array.from(set).sort()
  }, [users, filterCenter])

  if (!currentUser || currentUser.role !== 'admin') {
    return (
      <div className="text-center py-12">
        <h2 className="text-2xl font-bold text-gray-900 mb-4">无权限访问</h2>
        <p className="text-gray-600">只有主管理员可以管理用户。</p>
      </div>
    )
  }

  const handleSaveUser = async () => {
    if (!newUser.name.trim()) return alert('请输入姓名')
    if (!newUser.email.trim()) return alert('请输入邮箱')
    if (!newUser.password || newUser.password.length < 6) return alert('密码长度不能少于6位')
    try {
      await authApi.createUser({
        name: newUser.name.trim(), email: newUser.email.trim(),
        password: newUser.password, role: newUser.role,
        employeeId: newUser.employeeId.trim() || undefined,
        center: newUser.center.trim() || undefined,
        department: newUser.department.trim() || undefined,
        jobTitle: newUser.jobTitle.trim() || undefined,
        subDepartment: newUser.subDepartment.trim() || undefined,
      })
      setShowAddModal(false)
      setNewUser({ name: '', email: '', password: '', role: 'employee', employeeId: '', center: '', department: '', jobTitle: '', subDepartment: '' })
      loadUsers()
    } catch (e: any) {
      alert(e?.message || '创建失败')
    }
  }

  const handleDeleteUser = async (userId: string) => {
    if (!confirm('确定要删除这个用户吗？')) return
    try {
      await authApi.deleteUser(userId)
      setSelectedIds(prev => { const n = new Set(prev); n.delete(userId); return n })
      loadUsers()
    } catch (e: any) {
      alert(e?.message || '删除失败')
    }
  }

  const handleToggleWatermark = async (u: User) => {
    const next = !(u.showWatermark !== false)
    try {
      await authApi.updateUser(u.id, { showWatermark: next })
      setUsers(prev => prev.map(it => (it.id === u.id ? { ...it, showWatermark: next } : it)))
      if (currentUser?.id === u.id) {
        useAuthStore.setState((s) => ({ user: s.user ? { ...s.user, showWatermark: next } : s.user }))
      }
    } catch (e: any) {
      alert(e?.message || '更新水印配置失败')
    }
  }

  const handleBatchDelete = async () => {
    const ids = Array.from(selectedIds)
    if (!ids.length || !confirm(`确定删除选中的 ${ids.length} 个用户？`)) return
    let ok = 0
    for (const id of ids) {
      try { await authApi.deleteUser(id); ok++ } catch {}
    }
    setSelectedIds(new Set())
    setBatchMode(false)
    loadUsers()
    if (ok > 0) alert(`已删除 ${ok} 个用户`)
  }

  const handleBatchSetRole = async (role: string) => {
    const ids = Array.from(selectedIds)
    if (!ids.length) return
    const label = ROLE_LABELS[role] || role
    if (!confirm(`确定将选中的 ${ids.length} 个用户设为「${label}」？`)) return
    try {
      const { updated } = await authApi.batchUpdateRole(ids, role)
      alert(`已更新 ${updated} 个用户`)
      setSelectedIds(new Set())
      setBatchMode(false)
      loadUsers()
    } catch (e: any) {
      alert(e?.message || '操作失败')
    }
  }

  const handleCSVFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const text = await readCsvFileAsUtf8(file)
      setImportData(parseUserImportCsv(text))
      setImportResult(null)
    } catch {
      alert('无法读取 CSV，请确认文件为 UTF-8 或 GBK 编码')
    }
    e.target.value = ''
  }

  const handleImport = async () => {
    if (!importData.length) return
    setImporting(true)
    try {
      const result = await authApi.importUsers(importData)
      setImportResult(result)
      if (result.created > 0) loadUsers()
    } catch (e: any) {
      alert(e?.message || '导入失败')
    } finally {
      setImporting(false)
    }
  }

  const downloadTemplate = () => {
    const csv = '工号,姓名,邮箱,职位,中心,部门,子部门\nN00263,张三,zhangsan@company.com,工程师,技术中心,研发部,\nN00264,李四,lisi@company.com,,,,\nN00265,王五,wangwu@company.com,,运营中心,市场部,'
    downloadCsvGbk('用户导入模板.csv', csv)
  }

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n })
  }

  const filtered = users.filter(u => {
    if (filterRole && u.role !== filterRole) return false
    if (filterCenter === '__empty__' && (u.center || '')) return false
    else if (filterCenter && filterCenter !== '__empty__' && (u.center || '') !== filterCenter) return false
    if (filterDepartment === '__empty__' && (u.department || '')) return false
    else if (filterDepartment && filterDepartment !== '__empty__' && (u.department || '') !== filterDepartment) return false
    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase()
      return u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.employeeId || '').toLowerCase().includes(q) ||
        (u.jobTitle || '').toLowerCase().includes(q) ||
        (u.subDepartment || '').toLowerCase().includes(q)
    }
    return true
  })

  if (loading) {
    return (
      <div className="text-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600 mx-auto" />
        <p className="text-gray-600 mt-4">加载用户中...</p>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center flex-wrap gap-2">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">用户管理</h1>
          <p className="text-gray-600 mt-1">共 {users.length} 个用户</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {batchMode ? (
            <>
              <Button variant="outline" size="sm" onClick={() => setSelectedIds(new Set(filtered.map(u => u.id)))}>全选</Button>
              <Button variant="ghost" size="sm" onClick={() => setSelectedIds(new Set())}>取消全选</Button>
              {selectedIds.size > 0 && (
                <>
                  <Button variant="outline" size="sm" onClick={() => handleBatchSetRole('admin')}>
                    <Shield className="h-4 w-4 mr-1" /> 设为主管理员 ({selectedIds.size})
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => handleBatchSetRole('sub_admin')}>
                    设为子管理员
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => handleBatchSetRole('employee')}>
                    设为员工
                  </Button>
                  <Button variant="outline" size="sm" className="text-red-600 border-red-200 hover:bg-red-50" onClick={handleBatchDelete}>
                    删除选中 ({selectedIds.size})
                  </Button>
                </>
              )}
              <Button variant="ghost" size="sm" onClick={() => { setBatchMode(false); setSelectedIds(new Set()) }}>退出批量</Button>
            </>
          ) : (
            <>
              <Button variant="outline" size="sm" onClick={() => setBatchMode(true)}>批量操作</Button>
              <Button variant="outline" size="sm" onClick={() => { setShowImportModal(true); setImportData([]); setImportResult(null) }}>
                <Upload className="h-4 w-4 mr-1" /> CSV 导入
              </Button>
              <Button className="bg-indigo-600 hover:bg-indigo-700 text-white" size="sm" onClick={() => setShowAddModal(true)}>
                添加用户
              </Button>
            </>
          )}
        </div>
      </div>

      {/* 搜索 + 筛选 */}
      <div className="flex items-center gap-3 flex-wrap">
        <Input placeholder="搜索工号、姓名或邮箱..." value={searchTerm}
          onChange={e => setSearchTerm(e.target.value)} className="max-w-xs" />
        <Select
          value={filterRole || '__all__'}
          onValueChange={(v) => {
            if (v === '__all__') setFilterRole('')
            else if (v === 'admin' || v === 'sub_admin' || v === 'employee') setFilterRole(v)
          }}
        >
          <SelectTrigger className="w-[140px]">
            <SelectValue placeholder="全部角色" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">全部角色</SelectItem>
            <SelectItem value="admin">主管理员</SelectItem>
            <SelectItem value="sub_admin">子管理员</SelectItem>
            <SelectItem value="employee">员工</SelectItem>
          </SelectContent>
        </Select>
        <Select value={filterCenter || '__all__'} onValueChange={v => { setFilterCenter(v === '__all__' ? '' : v); setFilterDepartment('') }}>
          <SelectTrigger className="w-[160px]">
            <SelectValue placeholder="全部中心" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">全部中心</SelectItem>
            <SelectItem value="__empty__">（未设置）</SelectItem>
            {centerOptions.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={filterDepartment || '__all__'} onValueChange={v => setFilterDepartment(v === '__all__' ? '' : v)}>
          <SelectTrigger className="w-[160px]">
            <SelectValue placeholder="全部部门" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">全部部门</SelectItem>
            <SelectItem value="__empty__">（未设置）</SelectItem>
            {departmentOptions.map(d => <SelectItem key={d} value={d}>{d}</SelectItem>)}
          </SelectContent>
        </Select>
        {(filterRole || filterCenter || filterDepartment) && (
          <Button variant="ghost" size="sm" onClick={() => { setFilterRole(''); setFilterCenter(''); setFilterDepartment('') }}>
            清除筛选
          </Button>
        )}
      </div>

      {filtered.length === 0 ? (
        <div className="text-center py-12 text-gray-600">暂无匹配的用户</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-gray-500">
                {batchMode && <th className="p-3 w-8"><input type="checkbox"
                  checked={selectedIds.size === filtered.length && filtered.length > 0}
                  onChange={() => selectedIds.size === filtered.length
                    ? setSelectedIds(new Set())
                    : setSelectedIds(new Set(filtered.map(u => u.id)))}
                /></th>}
                <th className="p-3">工号</th>
                <th className="p-3">姓名</th>
                <th className="p-3">邮箱</th>
                <th className="p-3">职位</th>
                <th className="p-3">中心</th>
                <th className="p-3">部门</th>
                <th className="p-3">子部门</th>
                <th className="p-3">角色</th>
                <th className="p-3">水印</th>
                <th className="p-3">注册时间</th>
                <th className="p-3">操作</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(u => (
                <tr key={u.id} className="border-b hover:bg-gray-50">
                  {batchMode && <td className="p-3"><input type="checkbox" checked={selectedIds.has(u.id)}
                    onChange={() => toggleSelect(u.id)} /></td>}
                  <td className="p-3 font-mono">{u.employeeId || '—'}</td>
                  <td className="p-3 font-medium">{u.name}</td>
                  <td className="p-3">{u.email}</td>
                  <td className="p-3 text-gray-600">{u.jobTitle || '—'}</td>
                  <td className="p-3 text-gray-600">{u.center || '—'}</td>
                  <td className="p-3 text-gray-600">{u.department || '—'}</td>
                  <td className="p-3 text-gray-600">{u.subDepartment || '—'}</td>
                  <td className="p-3">
                    <span className={
                      u.role === 'admin' ? 'text-purple-600 font-medium'
                        : u.role === 'sub_admin' ? 'text-indigo-600 font-medium'
                        : 'text-gray-600'
                    }>{ROLE_LABELS[u.role] || u.role}</span>
                  </td>
                  <td className="p-3">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={u.showWatermark !== false}
                        onChange={() => handleToggleWatermark(u)}
                      />
                      <span className="text-xs text-gray-600">{u.showWatermark !== false ? '显示' : '关闭'}</span>
                    </label>
                  </td>
                  <td className="p-3 text-gray-500">{new Date(u.createdAt).toLocaleDateString()}</td>
                  <td className="p-3">
                    <Button variant="ghost" size="sm" className="text-red-500 hover:text-red-700"
                      onClick={() => handleDeleteUser(u.id)}>
                      <UserX className="h-4 w-4" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* 添加用户 */}
      {showAddModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg max-w-md w-full p-6 max-h-[85vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h2 className="text-lg font-semibold">添加新用户</h2>
              <Button variant="ghost" size="icon" onClick={() => setShowAddModal(false)}><X className="h-4 w-4" /></Button>
            </div>
            <div className="space-y-4">
              <div><Label>姓名 *</Label><Input placeholder="姓名" value={newUser.name} onChange={e => setNewUser({ ...newUser, name: e.target.value })} /></div>
              <div><Label>邮箱 *</Label><Input placeholder="邮箱" value={newUser.email} onChange={e => setNewUser({ ...newUser, email: e.target.value })} /></div>
              <div><Label>工号</Label><Input placeholder="如 N00263（可选）" value={newUser.employeeId} onChange={e => setNewUser({ ...newUser, employeeId: e.target.value })} /></div>
              <div><Label>密码 *</Label><Input type="password" placeholder="至少6位" value={newUser.password} onChange={e => setNewUser({ ...newUser, password: e.target.value })} /></div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>职位</Label><Input placeholder="可选" value={newUser.jobTitle} onChange={e => setNewUser({ ...newUser, jobTitle: e.target.value })} /></div>
                <div><Label>子部门</Label><Input placeholder="可选" value={newUser.subDepartment} onChange={e => setNewUser({ ...newUser, subDepartment: e.target.value })} /></div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>中心</Label><Input placeholder="如 技术中心（可选）" value={newUser.center} onChange={e => setNewUser({ ...newUser, center: e.target.value })} /></div>
                <div><Label>部门</Label><Input placeholder="如 研发部（可选）" value={newUser.department} onChange={e => setNewUser({ ...newUser, department: e.target.value })} /></div>
              </div>
              <div><Label>角色</Label>
                <Select value={newUser.role} onValueChange={v => setNewUser({ ...newUser, role: v as any })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="employee">员工</SelectItem>
                    <SelectItem value="sub_admin">子管理员</SelectItem>
                    <SelectItem value="admin">主管理员</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="flex gap-3 mt-6">
              <Button className="flex-1 bg-indigo-600 hover:bg-indigo-700 text-white" onClick={handleSaveUser}>保存</Button>
              <Button variant="outline" className="flex-1" onClick={() => setShowAddModal(false)}>取消</Button>
            </div>
          </div>
        </div>
      )}

      {/* CSV 导入 */}
      {showImportModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg max-w-lg w-full p-6 max-h-[80vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h2 className="text-lg font-semibold">CSV 批量导入用户</h2>
              <Button variant="ghost" size="icon" onClick={() => setShowImportModal(false)}><X className="h-4 w-4" /></Button>
            </div>
            <div className="space-y-4">
              <div className="bg-gray-50 p-4 rounded-lg text-sm text-gray-600 space-y-1">
                <p>CSV 格式：<code className="bg-gray-200 px-1 rounded">工号,姓名,邮箱,职位,中心,部门,子部门</code>（每行一条，首行标题可选）</p>
                <p>亦兼容旧版 <code className="bg-gray-200 px-1 rounded">工号,邮箱,中心,部门</code>（姓名为工号）。</p>
                <p>除工号、姓名、邮箱外其余列可留空。导入角色均为<strong>员工</strong>，可在列表中批量调整为主管理员/子管理员。</p>
                <p>导入后默认密码为<strong>工号</strong>（区分大小写），用户首次登录会提示修改密码。</p>
                <Button variant="link" size="sm" className="p-0 h-auto text-indigo-600" onClick={downloadTemplate}>
                  <Download className="h-3 w-3 mr-1" /> 下载模板
                </Button>
              </div>
              <div>
                <input ref={fileInputRef} type="file" accept=".csv,.txt" className="hidden" onChange={handleCSVFile} />
                <Button variant="outline" onClick={() => fileInputRef.current?.click()}>
                  <Upload className="h-4 w-4 mr-2" /> 选择 CSV 文件
                </Button>
              </div>
              {importData.length > 0 && !importResult && (
                <div>
                  <p className="text-sm text-gray-600 mb-2">已解析 {importData.length} 条记录：</p>
                  <div className="max-h-40 overflow-y-auto border rounded text-xs">
                    <table className="w-full">
                      <thead><tr className="bg-gray-50">
                        <th className="p-2 text-left">工号</th>
                        <th className="p-2 text-left">姓名</th>
                        <th className="p-2 text-left">邮箱</th>
                        <th className="p-2 text-left">职位</th>
                        <th className="p-2 text-left">中心</th>
                        <th className="p-2 text-left">部门</th>
                        <th className="p-2 text-left">子部门</th>
                      </tr></thead>
                      <tbody>
                        {importData.slice(0, 50).map((r, i) => (
                          <tr key={i} className="border-t">
                            <td className="p-2 font-mono">{r.employeeId}</td>
                            <td className="p-2">{r.name}</td>
                            <td className="p-2">{r.email}</td>
                            <td className="p-2 text-gray-500">{r.jobTitle || '—'}</td>
                            <td className="p-2 text-gray-500">{r.center || '—'}</td>
                            <td className="p-2 text-gray-500">{r.department || '—'}</td>
                            <td className="p-2 text-gray-500">{r.subDepartment || '—'}</td>
                          </tr>
                        ))}
                        {importData.length > 50 && <tr><td colSpan={7} className="p-2 text-center text-gray-400">...还有 {importData.length - 50} 条</td></tr>}
                      </tbody>
                    </table>
                  </div>
                  <Button className="mt-3 bg-indigo-600 hover:bg-indigo-700 text-white" onClick={handleImport} disabled={importing}>
                    {importing ? '导入中...' : `确认导入 ${importData.length} 个用户`}
                  </Button>
                </div>
              )}
              {importResult && (
                <div className="space-y-2">
                  <div className="bg-green-50 border border-green-200 text-green-700 p-3 rounded">
                    成功导入 {importResult.created} 个用户
                  </div>
                  {importResult.skipped.length > 0 && (
                    <div className="bg-yellow-50 border border-yellow-200 p-3 rounded text-sm">
                      <p className="font-medium text-yellow-700 mb-1">跳过 {importResult.skipped.length} 条：</p>
                      <div className="max-h-32 overflow-y-auto text-xs">
                        {importResult.skipped.map((s: any, i: number) => (
                          <div key={i} className="text-yellow-600">{s.employeeId} / {s.email} — {s.reason}</div>
                        ))}
                      </div>
                    </div>
                  )}
                  <Button variant="outline" onClick={() => setShowImportModal(false)}>关闭</Button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
