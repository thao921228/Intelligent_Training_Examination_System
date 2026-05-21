import { useState, useEffect, useMemo } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import { User, Search, Users } from 'lucide-react'
import { authApi } from '@/services/authApi'
import type { User as UserType } from '@/types/auth'

const ROLE_LABELS: Record<string, string> = {
  admin: '主管理员',
  sub_admin: '子管理员',
  employee: '员工',
}

interface EmployeeSelectorProps {
  selectedEmployees: string[]
  onSelectionChange: (employeeIds: string[]) => void
  title?: string
}

export default function EmployeeSelector({
  selectedEmployees,
  onSelectionChange,
  title = '选择人员'
}: EmployeeSelectorProps) {
  const [searchTerm, setSearchTerm] = useState('')
  const [filterRole, setFilterRole] = useState<'' | 'admin' | 'sub_admin' | 'employee'>('')
  const [filterCenter, setFilterCenter] = useState('')
  const [filterDepartment, setFilterDepartment] = useState('')
  const [availableEmployees, setAvailableEmployees] = useState<UserType[]>([])

  useEffect(() => {
    authApi.getUsers().then(list => {
      setAvailableEmployees(list)
    })
  }, [])

  const centerOptions = useMemo(() => {
    const set = new Set<string>()
    availableEmployees.forEach(u => { if (u.center) set.add(u.center) })
    return Array.from(set).sort()
  }, [availableEmployees])

  const departmentOptions = useMemo(() => {
    const set = new Set<string>()
    const fc = filterCenter
    availableEmployees.forEach(u => {
      if (u.department && (!fc || u.center === fc)) set.add(u.department)
    })
    return Array.from(set).sort()
  }, [availableEmployees, filterCenter])

  const filteredEmployees = useMemo(() => {
    return availableEmployees.filter(employee => {
      if (filterRole && employee.role !== filterRole) return false
      if (filterCenter === '__empty__' && (employee.center || '')) return false
      if (filterCenter && filterCenter !== '__empty__' && (employee.center || '') !== filterCenter) return false
      if (filterDepartment === '__empty__' && (employee.department || '')) return false
      if (filterDepartment && filterDepartment !== '__empty__' && (employee.department || '') !== filterDepartment) return false
      if (searchTerm.trim()) {
        const q = searchTerm.toLowerCase()
        return employee.name.toLowerCase().includes(q) ||
          employee.email.toLowerCase().includes(q) ||
          (employee.employeeId || '').toLowerCase().includes(q) ||
          (employee.jobTitle || '').toLowerCase().includes(q) ||
          (employee.subDepartment || '').toLowerCase().includes(q)
      }
      return true
    })
  }, [availableEmployees, searchTerm, filterRole, filterCenter, filterDepartment])

  const allFilteredSelected = filteredEmployees.length > 0 &&
    filteredEmployees.every(emp => selectedEmployees.includes(emp.id))

  const handleSelectAllFiltered = (checked: boolean) => {
    if (checked) {
      const newIds = new Set(selectedEmployees)
      filteredEmployees.forEach(emp => newIds.add(emp.id))
      onSelectionChange(Array.from(newIds))
    } else {
      const filteredIds = new Set(filteredEmployees.map(emp => emp.id))
      onSelectionChange(selectedEmployees.filter(id => !filteredIds.has(id)))
    }
  }

  const handleEmployeeToggle = (employeeId: string) => {
    if (selectedEmployees.includes(employeeId)) {
      onSelectionChange(selectedEmployees.filter(id => id !== employeeId))
    } else {
      onSelectionChange([...selectedEmployees, employeeId])
    }
  }

  const hasFilters = !!(filterRole || filterCenter || filterDepartment)

  return (
    <div className="space-y-3">
      <div className="flex justify-between items-center flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <Users className="h-5 w-5 text-gray-600" />
          <h3 className="font-medium text-gray-900">{title}</h3>
          <span className="text-sm text-gray-500">
            已选 {selectedEmployees.length} / 共 {availableEmployees.length} 人
          </span>
        </div>
      </div>

      {/* 搜索 + 筛选（与用户管理一致） */}
      <div className="flex items-center gap-2 flex-wrap">
        <div className="relative min-w-[200px] max-w-xs flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none" />
          <Input
            placeholder="搜索工号、姓名、邮箱、职位…"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="pl-9 h-9 text-sm"
          />
        </div>
        <Select
          value={filterRole || '__all__'}
          onValueChange={(v) => {
            if (v === '__all__') setFilterRole('')
            else if (v === 'admin' || v === 'sub_admin' || v === 'employee') setFilterRole(v)
          }}
        >
          <SelectTrigger className="w-[130px] h-9 text-xs">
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
          <SelectTrigger className="w-[140px] h-9 text-xs">
            <SelectValue placeholder="全部中心" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">全部中心</SelectItem>
            <SelectItem value="__empty__">（未设置）</SelectItem>
            {centerOptions.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={filterDepartment || '__all__'} onValueChange={v => setFilterDepartment(v === '__all__' ? '' : v)}>
          <SelectTrigger className="w-[140px] h-9 text-xs">
            <SelectValue placeholder="全部部门" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">全部部门</SelectItem>
            <SelectItem value="__empty__">（未设置）</SelectItem>
            {departmentOptions.map(d => <SelectItem key={d} value={d}>{d}</SelectItem>)}
          </SelectContent>
        </Select>
        {hasFilters && (
          <Button type="button" variant="ghost" size="sm" className="h-9 text-xs" onClick={() => { setFilterRole(''); setFilterCenter(''); setFilterDepartment('') }}>
            清除筛选
          </Button>
        )}
      </div>

      {/* 全选当前筛选结果 */}
      <div className="flex items-center gap-2 border-b pb-2">
        <input
          type="checkbox"
          id="select-all-filtered"
          checked={allFilteredSelected}
          onChange={(e) => handleSelectAllFiltered(e.target.checked)}
          className="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
        />
        <Label htmlFor="select-all-filtered" className="text-sm text-gray-700 cursor-pointer">
          全选当前列表（{filteredEmployees.length} 人）
        </Label>
      </div>

      {/* 人员表格 */}
      <div className="border rounded-lg overflow-hidden">
        <div className="max-h-[min(420px,50vh)] overflow-auto">
          <table className="w-full text-sm text-left">
            <thead>
              <tr className="border-b bg-gray-50 text-gray-600 sticky top-0 z-[1]">
                <th className="p-2 w-10" />
                <th className="p-2 whitespace-nowrap">工号</th>
                <th className="p-2 whitespace-nowrap">姓名</th>
                <th className="p-2 min-w-[140px]">邮箱</th>
                <th className="p-2 whitespace-nowrap">职位</th>
                <th className="p-2 whitespace-nowrap">中心</th>
                <th className="p-2 whitespace-nowrap">部门</th>
                <th className="p-2 whitespace-nowrap">子部门</th>
                <th className="p-2 whitespace-nowrap">角色</th>
              </tr>
            </thead>
            <tbody>
              {filteredEmployees.length === 0 ? (
                <tr>
                  <td colSpan={9} className="p-8 text-center text-gray-500">
                    没有找到匹配的人员
                  </td>
                </tr>
              ) : (
                filteredEmployees.map((employee) => (
                  <tr
                    key={employee.id}
                    className="border-b border-gray-100 hover:bg-gray-50/80 cursor-pointer"
                    onClick={() => handleEmployeeToggle(employee.id)}
                  >
                    <td className="p-2 align-middle" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={selectedEmployees.includes(employee.id)}
                        onChange={() => handleEmployeeToggle(employee.id)}
                        className="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                      />
                    </td>
                    <td className="p-2 font-mono text-gray-700 whitespace-nowrap">{employee.employeeId || '—'}</td>
                    <td className="p-2 font-medium text-gray-900 whitespace-nowrap">{employee.name}</td>
                    <td className="p-2 text-gray-600 break-all max-w-[200px]">{employee.email}</td>
                    <td className="p-2 text-gray-600">{employee.jobTitle || '—'}</td>
                    <td className="p-2 text-gray-600">{employee.center || '—'}</td>
                    <td className="p-2 text-gray-600">{employee.department || '—'}</td>
                    <td className="p-2 text-gray-600">{employee.subDepartment || '—'}</td>
                    <td className="p-2">
                      <span className={
                        employee.role === 'admin' ? 'text-purple-600 font-medium'
                          : employee.role === 'sub_admin' ? 'text-indigo-600 font-medium'
                          : 'text-gray-600'
                      }>
                        {ROLE_LABELS[employee.role] || employee.role}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 已选择的人员 */}
      {selectedEmployees.length > 0 && (
        <div className="space-y-2">
          <Label className="text-sm font-medium">已选择的人员</Label>
          <div className="flex flex-wrap gap-2 max-h-28 overflow-y-auto p-2 bg-gray-50 rounded-lg border border-gray-100">
            {selectedEmployees.map((employeeId) => {
              const employee = availableEmployees.find(emp => emp.id === employeeId)
              if (!employee) return null
              return (
                <div
                  key={employeeId}
                  className="flex items-center gap-1 bg-white border border-gray-200 text-gray-800 px-2 py-1 rounded-md text-xs shadow-sm"
                >
                  <User className="h-3 w-3 text-gray-400 shrink-0" />
                  <span className="max-w-[160px] truncate">{employee.name}</span>
                  {employee.employeeId && (
                    <span className="text-gray-400 font-mono">{employee.employeeId}</span>
                  )}
                  <button
                    type="button"
                    onClick={() => handleEmployeeToggle(employeeId)}
                    className="text-gray-400 hover:text-red-600 ml-0.5"
                    aria-label="移除"
                  >
                    ×
                  </button>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
