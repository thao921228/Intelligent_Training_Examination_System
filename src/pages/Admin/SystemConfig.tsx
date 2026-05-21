import { useState, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useAuthStore } from '@/store/authStore'
import { getSystemConfig, saveSystemConfig, restartService, getSsoSettings, saveSsoSettings, getSsoSecret, type SsoSettings } from '@/services/authApi'
import { useNavigate } from 'react-router-dom'
import { Eye, EyeOff, Pencil, X } from 'lucide-react'

const CONFIG_KEYS = [
  'PORT',
  'HOST',
  'JWT_SECRET',
  'CORS_ORIGINS',
  'DB_HOST',
  'DB_PORT',
  'DB_NAME',
  'DB_USER',
  'DB_PASSWORD',
  'LLM_API_KEY',
  'LLM_BASE_URL',
  'LLM_MODEL',
  'STORAGE_TYPE',
  'UPLOAD_DIR',
  'OSS_ACCESS_KEY_ID',
  'OSS_ACCESS_KEY_SECRET',
  'OSS_REGION',
  'OSS_BUCKET_NAME',
  'OSS_OBJECT_PREFIX',
  'FILE_CACHE_EXPIRY_SECONDS',
] as const

type ConfigKey = (typeof CONFIG_KEYS)[number]

const SECTIONS: { title: string; description: string; keys: ConfigKey[]; passwordKeys?: ConfigKey[] }[] = [
  { title: '服务', description: '后端服务端口与监听地址，修改后需重启生效。', keys: ['PORT', 'HOST'] },
  { title: '认证', description: 'JWT 密钥用于签发与校验登录态，修改后所有用户需重新登录。', keys: ['JWT_SECRET'], passwordKeys: ['JWT_SECRET'] },
  { title: 'CORS', description: '允许访问后端 API 的前端页面地址（跨域白名单）。填 * 表示允许任何网站；填具体地址如 https://training.company.com 则只允许该地址；多个用英文逗号分隔。修改后需重启生效。', keys: ['CORS_ORIGINS'] },
  { title: '数据库', description: 'PostgreSQL 连接信息，修改后需重启生效。', keys: ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD'], passwordKeys: ['DB_PASSWORD'] },
  { title: '大模型', description: 'AI 出题所用接口（如阿里云 DashScope），API Key 仅存于后端。', keys: ['LLM_API_KEY', 'LLM_BASE_URL', 'LLM_MODEL'], passwordKeys: ['LLM_API_KEY'] },
  { title: '上传与存储', description: '选择「本地」则文件保存在服务器目录；选择「阿里云 OSS」则使用下方 AccessKey 与 Bucket 上传。可配置 OSS 第一层目录前缀（默认 trainexam）和课程文件本地缓冲过期时间（秒）。依赖：pip3 install alibabacloud-oss-v2 -i https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple。', keys: ['STORAGE_TYPE', 'UPLOAD_DIR', 'OSS_ACCESS_KEY_ID', 'OSS_ACCESS_KEY_SECRET', 'OSS_REGION', 'OSS_BUCKET_NAME', 'OSS_OBJECT_PREFIX', 'FILE_CACHE_EXPIRY_SECONDS'], passwordKeys: ['OSS_ACCESS_KEY_SECRET'] },
]

const LABELS: Record<string, string> = {
  PORT: '服务端口', HOST: '监听地址', JWT_SECRET: 'JWT 密钥', CORS_ORIGINS: '允许的前端来源（跨域白名单）',
  DB_HOST: '数据库主机', DB_PORT: '数据库端口', DB_NAME: '数据库名', DB_USER: '数据库用户', DB_PASSWORD: '数据库密码',
  LLM_API_KEY: '大模型 API Key', LLM_BASE_URL: '大模型 API 地址', LLM_MODEL: '大模型名称',
  STORAGE_TYPE: '上传存储方式', UPLOAD_DIR: '本地上传目录（相对 server）',
  OSS_ACCESS_KEY_ID: 'OSS AccessKey ID', OSS_ACCESS_KEY_SECRET: 'OSS AccessKey Secret', OSS_REGION: 'OSS Region（如 cn-beijing）', OSS_BUCKET_NAME: 'OSS Bucket 名称（如 ai-development）',
  OSS_OBJECT_PREFIX: 'OSS 第一层目录前缀（默认 trainexam）',
  FILE_CACHE_EXPIRY_SECONDS: '课程文件本地缓冲过期时间（秒）',
}

const PASSWORD_MASK = '••••••••'

const DEFAULT_SSO_SETTINGS: SsoSettings = {
  enabled: false,
  algorithm: 'HS256',
  issuer: 'external-system',
  audience: 'training-exam',
  employeeIdClaim: 'employeeId',
  maxSkewSeconds: 120,
  autoCreateUser: false,
  autoUserRole: 'employee',
  devTicketEnabled: false,
  hasSecret: false,
  sharedSecret: '',
}

function ConfigValueDisplay({
  value,
  isPassword,
  visible,
  onToggleVisible,
}: { keyName?: string; value: string; isPassword: boolean; visible: boolean; onToggleVisible: () => void }) {
  const display = isPassword ? (visible ? value : (value ? PASSWORD_MASK : '—')) : (value || '—')
  return (
    <div className="flex items-center gap-2">
      <span className="text-gray-800 font-mono text-sm break-all">{display}</span>
      {isPassword && (
        <Button type="button" variant="ghost" size="sm" className="shrink-0 text-gray-500" onClick={onToggleVisible}>
          {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          <span className="ml-1">{visible ? '隐藏' : '显示'}</span>
        </Button>
      )}
    </div>
  )
}

export default function SystemConfig() {
  const { user } = useAuthStore()
  const navigate = useNavigate()
  const [config, setConfig] = useState<Record<string, string>>({})
  const [editing, setEditing] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const [visiblePasswords, setVisiblePasswords] = useState<Set<string>>(new Set())
  const [showRestartModal, setShowRestartModal] = useState(false)
  const [pendingAfterSave, setPendingAfterSave] = useState(false)
  const [ssoConfig, setSsoConfig] = useState<SsoSettings>(DEFAULT_SSO_SETTINGS)
  const [ssoSecretInput, setSsoSecretInput] = useState('')
  const [ssoSecretVisible, setSsoSecretVisible] = useState(false)
  const [ssoSaveMsg, setSsoSaveMsg] = useState<string>('')

  useEffect(() => {
    if (user?.role !== 'admin') {
      navigate('/admin')
      return
    }
    load()
  }, [user?.role, navigate])

  const load = async () => {
    setLoading(true)
    setMessage(null)
    setEditing(false)
    try {
      const [data, sso] = await Promise.all([getSystemConfig(), getSsoSettings()])
      const next: Record<string, string> = {}
      CONFIG_KEYS.forEach((k) => { next[k] = data[k] ?? '' })
      if (next.STORAGE_TYPE === 's3') next.STORAGE_TYPE = 'oss'
      setConfig(next)
      setSsoConfig(sso)
      setSsoSecretInput('')
      setSsoSecretVisible(false)
      setSsoSaveMsg('')
    } catch (e: any) {
      setMessage({ type: 'error', text: e?.message || '加载配置失败，请确认后端已启动且当前为主管理员账号。' })
    } finally {
      setLoading(false)
    }
  }

  const handleSave = async () => {
    setSaving(true)
    setMessage(null)
    try {
      await saveSystemConfig(config)
      setSaving(false)
      setShowRestartModal(true)
      setPendingAfterSave(true)
    } catch (e: any) {
      setMessage({ type: 'error', text: e?.message || '保存失败' })
      setSaving(false)
    }
  }

  const handleConfirmRestart = async () => {
    setShowRestartModal(false)
    setRestarting(true)
    setMessage(null)
    setEditing(false)
    try {
      await restartService()
      setMessage({ type: 'success', text: '后端已退出。若未配置进程管理器自动拉起，请到服务器上手动启动后端后再刷新页面登录。' })
    } catch (e: any) {
      setMessage({ type: 'error', text: e?.message || '重启请求失败' })
    } finally {
      setRestarting(false)
      setPendingAfterSave(false)
    }
  }

  const handleCancelRestart = (wasAfterSave: boolean) => {
    setShowRestartModal(false)
    setPendingAfterSave(false)
    if (wasAfterSave) {
      setMessage({ type: 'success', text: '配置已保存。部分项需重启服务后生效，可稍后点击「重启服务」。' })
      setEditing(false)
      load()
    }
  }

  const setConfigKey = (key: string, value: string) => {
    setConfig((c) => ({ ...c, [key]: value }))
  }

  const genRandomSecret = () => {
    const bytes = new Uint8Array(32)
    window.crypto.getRandomValues(bytes)
    const hex = Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('')
    setSsoSecretInput(hex)
  }

  const saveSso = async () => {
    setSsoSaveMsg('')
    try {
      const payload: Partial<SsoSettings> & { sharedSecret?: string } = {
        enabled: !!ssoConfig.enabled,
        algorithm: 'HS256',
        issuer: (ssoConfig.issuer || '').trim(),
        audience: (ssoConfig.audience || '').trim(),
        employeeIdClaim: (ssoConfig.employeeIdClaim || 'employeeId').trim() || 'employeeId',
        maxSkewSeconds: Number.isFinite(Number(ssoConfig.maxSkewSeconds)) ? Number(ssoConfig.maxSkewSeconds) : 120,
        autoCreateUser: !!ssoConfig.autoCreateUser,
        autoUserRole: ssoConfig.autoUserRole === 'sub_admin' ? 'sub_admin' : 'employee',
        devTicketEnabled: !!ssoConfig.devTicketEnabled,
      }
      const secret = ssoSecretInput.trim()
      if (secret) payload.sharedSecret = secret
      const updated = await saveSsoSettings(payload)
      setSsoConfig(updated)
      setSsoSecretInput('')
      setSsoSecretVisible(false)
      setSsoSaveMsg('SSO 配置已保存')
    } catch (e: any) {
      setSsoSaveMsg(e?.message || 'SSO 配置保存失败')
    }
  }

  const loadSsoSavedSecret = async () => {
    try {
      const data = await getSsoSecret()
      if (!data.hasSecret) {
        setSsoSaveMsg('当前尚未保存共享密钥')
        return
      }
      setSsoSecretInput(data.sharedSecret)
      setSsoSaveMsg('已加载服务器保存的共享密钥')
    } catch (e: any) {
      setSsoSaveMsg(e?.message || '读取共享密钥失败')
    }
  }

  const togglePasswordVisible = (key: string) => {
    setVisiblePasswords((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  if (user?.role !== 'admin') return null

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600" />
        <span className="ml-3 text-gray-600">加载配置中...</span>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-start">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">系统配置管理</h1>
          <p className="text-gray-600 mt-1">主管理员可在此查看并修改全部系统配置，保存后可选择是否重启服务使配置生效。</p>
        </div>
        {!editing ? (
          <Button onClick={() => setEditing(true)}>
            <Pencil className="h-4 w-4 mr-2" />
            编辑
          </Button>
        ) : (
          <Button variant="outline" onClick={() => { setEditing(false); load(); }}>
            <X className="h-4 w-4 mr-2" />
            取消
          </Button>
        )}
      </div>

      {message && (
        <div className={`rounded-lg px-4 py-3 ${message.type === 'success' ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-800'}`}>
          {message.text}
        </div>
      )}

      {SECTIONS.map((section) => (
        <Card key={section.title}>
          <CardHeader>
            <CardTitle>{section.title}</CardTitle>
            <CardDescription>{section.description}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {section.title === '上传与存储' ? (
              <>
                <div className="grid gap-2">
                  <Label>{LABELS.STORAGE_TYPE}</Label>
                  {editing ? (
                    <Select value={config.STORAGE_TYPE === 's3' ? 'oss' : (config.STORAGE_TYPE || 'local')} onValueChange={(v) => setConfigKey('STORAGE_TYPE', v)}>
                      <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="local">本地</SelectItem>
                        <SelectItem value="oss">阿里云 OSS</SelectItem>
                      </SelectContent>
                    </Select>
                  ) : (
                    <p className="text-gray-800 font-mono text-sm">{config.STORAGE_TYPE === 's3' ? 'oss' : (config.STORAGE_TYPE || 'local')}</p>
                  )}
                </div>
                {(config.STORAGE_TYPE || 'local') === 'local' && (
                  <div className="grid gap-2">
                    <Label>{LABELS.UPLOAD_DIR}</Label>
                    {editing ? (
                      <Input value={config.UPLOAD_DIR ?? ''} onChange={(e) => setConfigKey('UPLOAD_DIR', e.target.value)} placeholder="uploads" />
                    ) : (
                      <p className="text-gray-800 font-mono text-sm">{config.UPLOAD_DIR || '—'}</p>
                    )}
                  </div>
                )}
                {((config.STORAGE_TYPE || 'local') === 'oss' || config.STORAGE_TYPE === 's3') &&
                  (['OSS_ACCESS_KEY_ID', 'OSS_ACCESS_KEY_SECRET', 'OSS_REGION', 'OSS_BUCKET_NAME', 'OSS_OBJECT_PREFIX', 'FILE_CACHE_EXPIRY_SECONDS'] as const).map((key) => (
                    <div key={key} className="grid gap-2">
                      <Label>{LABELS[key]}</Label>
                      {editing ? (
                        <div className="flex gap-2">
                          <Input
                            type={key === 'FILE_CACHE_EXPIRY_SECONDS' ? 'number' : (key === 'OSS_ACCESS_KEY_SECRET' && !visiblePasswords.has(key) ? 'password' : 'text')}
                            min={key === 'FILE_CACHE_EXPIRY_SECONDS' ? 60 : undefined}
                            value={config[key] ?? ''}
                            onChange={(e) => setConfigKey(key, e.target.value)}
                            placeholder={
                              key === 'OSS_REGION' ? 'cn-beijing'
                                : key === 'OSS_BUCKET_NAME' ? 'ai-development'
                                  : key === 'OSS_OBJECT_PREFIX' ? 'trainexam'
                                    : key === 'FILE_CACHE_EXPIRY_SECONDS' ? '86400'
                                      : ''
                            }
                            className="flex-1"
                          />
                          {key === 'OSS_ACCESS_KEY_SECRET' && (
                            <Button type="button" variant="outline" size="sm" onClick={() => togglePasswordVisible(key)}>
                              {visiblePasswords.has(key) ? '隐藏' : '显示'}
                            </Button>
                          )}
                        </div>
                      ) : (
                        <ConfigValueDisplay
                          keyName={key}
                          value={config[key] ?? ''}
                          isPassword={key === 'OSS_ACCESS_KEY_SECRET'}
                          visible={visiblePasswords.has(key)}
                          onToggleVisible={() => togglePasswordVisible(key)}
                        />
                      )}
                    </div>
                  ))}
                
              </>
            ) : (
              section.keys.map((key) => (
                <div key={key} className="grid gap-2">
                  <Label>{LABELS[key] ?? key}</Label>
                  {editing ? (
                    <div className="flex gap-2">
                      <Input
                        type={section.passwordKeys?.includes(key) && !visiblePasswords.has(key) ? 'password' : 'text'}
                        value={config[key] ?? ''}
                        onChange={(e) => setConfigKey(key, e.target.value)}
                        placeholder={key}
                        className="flex-1"
                      />
                      {section.passwordKeys?.includes(key) && (
                        <Button type="button" variant="outline" size="sm" onClick={() => togglePasswordVisible(key)}>
                          {visiblePasswords.has(key) ? '隐藏' : '显示'}
                        </Button>
                      )}
                    </div>
                  ) : (
                    <ConfigValueDisplay
                      keyName={key}
                      value={config[key] ?? ''}
                      isPassword={!!section.passwordKeys?.includes(key)}
                      visible={visiblePasswords.has(key)}
                      onToggleVisible={() => togglePasswordVisible(key)}
                    />
                  )}
                </div>
              ))
            )}
          </CardContent>
        </Card>
      ))}

      <Card>
        <CardHeader>
          <CardTitle>SSO 单点登录（JWT / 工号）</CardTitle>
          <CardDescription>方式与 p2m-responder 一致：外系统传 `sso_ticket` 到登录页，平台验签后自动登录。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              checked={!!ssoConfig.enabled}
              onChange={(e) => setSsoConfig(prev => ({ ...prev, enabled: e.target.checked }))}
            />
            启用 SSO 免密登录
          </label>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Issuer</Label>
              <Input value={ssoConfig.issuer || ''} onChange={(e) => setSsoConfig(prev => ({ ...prev, issuer: e.target.value }))} />
            </div>
            <div className="space-y-2">
              <Label>Audience</Label>
              <Input value={ssoConfig.audience || ''} onChange={(e) => setSsoConfig(prev => ({ ...prev, audience: e.target.value }))} />
            </div>
            <div className="space-y-2">
              <Label>工号 Claim 名</Label>
              <Input value={ssoConfig.employeeIdClaim || 'employeeId'} onChange={(e) => setSsoConfig(prev => ({ ...prev, employeeIdClaim: e.target.value }))} />
            </div>
            <div className="space-y-2">
              <Label>时钟容差（秒）</Label>
              <Input type="number" min={0} max={600} value={String(ssoConfig.maxSkewSeconds ?? 120)} onChange={(e) => setSsoConfig(prev => ({ ...prev, maxSkewSeconds: Number(e.target.value || 0) }))} />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={!!ssoConfig.autoCreateUser}
                onChange={(e) => setSsoConfig(prev => ({ ...prev, autoCreateUser: e.target.checked }))}
              />
              自动创建用户
            </label>
            <Select
              value={ssoConfig.autoUserRole === 'sub_admin' ? 'sub_admin' : 'employee'}
              onValueChange={(v) => setSsoConfig(prev => ({ ...prev, autoUserRole: v as 'employee' | 'sub_admin' }))}
            >
              <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="employee">employee</SelectItem>
                <SelectItem value="sub_admin">sub_admin</SelectItem>
              </SelectContent>
            </Select>
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={!!ssoConfig.devTicketEnabled}
                onChange={(e) => setSsoConfig(prev => ({ ...prev, devTicketEnabled: e.target.checked }))}
              />
              启用联调 dev-ticket
            </label>
          </div>
          <div className="space-y-2">
            <Label>共享密钥（HS256）{ssoConfig.hasSecret ? '（已配置）' : '（未配置）'}</Label>
            <div className="flex gap-2">
              <Input
                type={ssoSecretVisible ? 'text' : 'password'}
                value={ssoSecretInput}
                onChange={(e) => setSsoSecretInput(e.target.value)}
                placeholder="留空表示不修改已保存密钥"
              />
              <Button type="button" variant="outline" onClick={genRandomSecret}>生成</Button>
              <Button type="button" variant="outline" onClick={loadSsoSavedSecret}>查看</Button>
              <Button type="button" variant="outline" onClick={() => setSsoSecretVisible(v => !v)}>{ssoSecretVisible ? '隐藏' : '显示'}</Button>
            </div>
          </div>
          <p className="text-xs text-gray-500">跳转地址示例：`{window.location.origin}/auth/login?sso_ticket=&lt;JWT&gt;`</p>
          <div className="flex items-center gap-3">
            <Button type="button" className="bg-indigo-600 hover:bg-indigo-700 text-white" onClick={saveSso}>保存 SSO 配置</Button>
            {ssoSaveMsg && <span className="text-sm text-gray-600">{ssoSaveMsg}</span>}
          </div>
          <p className="text-xs text-amber-700">SSO 配置为独立保存，点击“保存 SSO 配置”后无需再点击下方“保存配置并应用”。</p>
        </CardContent>
      </Card>

      {editing && (
        <div className="flex gap-3">
          <Button onClick={handleSave} disabled={saving}>
            {saving ? '保存中...' : '保存配置并应用'}
          </Button>
          <Button variant="outline" onClick={() => { setEditing(false); load(); }}>
            取消
          </Button>
        </div>
      )}

      {!editing && (
        <div className="flex gap-3">
          <Button variant="outline" onClick={() => { setShowRestartModal(true); setPendingAfterSave(false); }} disabled={restarting}>
            {restarting ? '请求中...' : '重启服务'}
          </Button>
        </div>
      )}

      {showRestartModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-xl max-w-md w-full p-6">
            <h3 className="text-lg font-semibold text-gray-900 mb-2">重启服务</h3>
            <p className="text-gray-600 mb-2">
              {pendingAfterSave
                ? '配置已保存。部分配置需重启服务后生效，是否立即重启？'
                : '是否立即重启后端服务？'}
            </p>
            <p className="text-amber-700 text-sm mb-4 bg-amber-50 rounded-lg px-3 py-2">
              重启后后端进程会退出。若未使用进程管理器（如 systemd、pm2），需在服务器上手动重新启动后端，否则将无法登录和访问接口。
            </p>
            <div className="flex gap-3 justify-end">
              <Button variant="outline" onClick={() => handleCancelRestart(pendingAfterSave)}>
                {pendingAfterSave ? '暂不重启' : '取消'}
              </Button>
              <Button onClick={handleConfirmRestart} disabled={restarting}>
                {restarting ? '请求中...' : '确认重启'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}