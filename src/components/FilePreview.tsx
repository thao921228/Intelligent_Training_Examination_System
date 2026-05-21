import { useEffect, useRef, useState } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { FileText, Video, File, Download, Eye } from 'lucide-react'

interface FilePreviewProps {
  fileName: string
  fileType: string
  fileSize: number
  fileUrl: string
  onDownload?: () => void
  onDelete?: () => void
  onLoaded?: () => void
  remainingSeconds?: number
  onMediaPlay?: () => void
  onMediaPause?: () => void
  onConversionChange?: (converting: boolean) => void
  /** 递增时强制暂停内联/全屏 video（用于切屏等：与页面 isPlaying 解耦，避免仅停计时器而视频仍在播） */
  videoPauseRequestId?: number
}

export default function FilePreview({ fileName, fileType, fileSize, fileUrl, onDownload, onDelete, onLoaded, remainingSeconds, onMediaPlay, onMediaPause, onConversionChange, videoPauseRequestId = 0 }: FilePreviewProps) {
  const lowerName = (fileName || '').toLowerCase()
  const getFileIcon = (type: string) => {
    const lowerT = type.toLowerCase()
    if (lowerT.includes('pdf') || lowerName.endsWith('.pdf')) return <FileText className="h-8 w-8 text-red-500" />
    if (
      lowerT.includes('powerpoint') ||
      lowerT.includes('presentationml') ||
      /\.(ppt|pptx)$/i.test(lowerName)
    )
      return <FileText className="h-8 w-8 text-orange-500" />
    if (lowerT.includes('doc') || lowerT.includes('word') || /\.(doc|docx)$/.test(lowerName)) return <FileText className="h-8 w-8 text-blue-500" />
    if (lowerT.includes('mp4') || lowerT.includes('avi') || lowerT.includes('mov') || lowerT.includes('video') || /\.(mp4|avi|mov|webm|wmv|m4v)$/.test(lowerName)) return <Video className="h-8 w-8 text-green-500" />
    if (lowerT.includes('jpg') || lowerT.includes('jpeg') || lowerT.includes('png') || lowerT.includes('gif') || lowerT.includes('image') || /\.(jpg|jpeg|png|gif|webp)$/.test(lowerName)) return <File className="h-8 w-8 text-purple-500" />
    return <File className="h-8 w-8 text-gray-500" />
  }

  const formatFileSize = (bytes: number) => {
    if (bytes === 0) return '0 Bytes'
    const k = 1024
    const sizes = ['Bytes', 'KB', 'MB', 'GB']
    const i = Math.floor(Math.log(bytes) / Math.log(k))
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
  }

  const lowerType = (fileType || '').toLowerCase()
  // 勿用 includes('ppt')：字符串 "pptx" 会误匹配成 PPT，导致 PDF blob 仍走 PPT 分支显示异常
  const isPdf =
    lowerType.includes('pdf') ||
    lowerName.endsWith('.pdf') ||
    (lowerType.includes('octet-stream') && lowerName.endsWith('.pdf'))
  const isPpt =
    !isPdf &&
    (lowerType.includes('powerpoint') ||
      lowerType.includes('mspowerpoint') ||
      lowerType.includes('presentationml') ||
      /\.(ppt|pptx)$/i.test(lowerName))
  const isVideo =
    lowerType.includes('mp4') ||
    lowerType.includes('avi') ||
    lowerType.includes('mov') ||
    lowerType.includes('video') ||
    /\.(mp4|avi|mov|webm|wmv|m4v)$/.test(lowerName)
  const isImage =
    lowerType.includes('jpg') ||
    lowerType.includes('jpeg') ||
    lowerType.includes('png') ||
    lowerType.includes('gif') ||
    lowerType.includes('image') ||
    /\.(jpg|jpeg|png|gif|webp)$/.test(lowerName)

  const [isFullscreen, setIsFullscreen] = useState(false)
  const [videoState, setVideoState] = useState<'checking' | 'converting' | 'ready' | 'error'>('checking')
  const [videoHint, setVideoHint] = useState('正在检测视频可播放状态…')
  const [videoUrl, setVideoUrl] = useState(fileUrl)
  const [convertRequested, setConvertRequested] = useState(false)
  const [videoPlayError, setVideoPlayError] = useState('')
  const [convertedReady, setConvertedReady] = useState(false)
  const [conversionPercent, setConversionPercent] = useState(0)
  const [sharedConverting, setSharedConverting] = useState(false)
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false)
  const inlineVideoRef = useRef<HTMLVideoElement | null>(null)
  const fullscreenVideoRef = useRef<HTMLVideoElement | null>(null)
  const fullscreenLayerRef = useRef<HTMLDivElement | null>(null)
  const nativeFullscreenFromCustomRef = useRef(false)
  const [restorePlayback, setRestorePlayback] = useState<{ time: number; shouldPlay: boolean } | null>(null)

  useEffect(() => {
    onConversionChange?.(convertRequested && videoState === 'converting')
  }, [convertRequested, videoState, onConversionChange])

  useEffect(() => {
    if (!videoPauseRequestId) return
    try {
      inlineVideoRef.current?.pause()
      fullscreenVideoRef.current?.pause()
    } catch {
      /* ignore */
    }
  }, [videoPauseRequestId])

  useEffect(() => {
    const onFullscreenChange = () => {
      const fsEl = (document.fullscreenElement ||
        (document as any).webkitFullscreenElement ||
        (document as any).mozFullScreenElement ||
        (document as any).msFullscreenElement) as Element | null
      const currentInline = inlineVideoRef.current
      const currentFullscreen = fullscreenVideoRef.current
      const inInlineVideo = !!(fsEl && currentInline && (fsEl === currentInline || currentInline.contains(fsEl) || fsEl.contains(currentInline)))
      const inFullscreenVideo = !!(fsEl && currentFullscreen && (fsEl === currentFullscreen || currentFullscreen.contains(fsEl) || fsEl.contains(currentFullscreen)))
      const isVideoFs = inInlineVideo || inFullscreenVideo
      setIsNativeFullscreen(isVideoFs)
      // 在自定义全屏层内，若用户点击原生全屏按钮进入/退出原生全屏，
      // 退出时应直接回到普通窗口，而不是停留在自定义全屏层。
      const inCustomLayer = !!(fsEl && fullscreenLayerRef.current && (fsEl === fullscreenLayerRef.current || fullscreenLayerRef.current.contains(fsEl) || fsEl.contains(fullscreenLayerRef.current)))
      if (inCustomLayer) {
        nativeFullscreenFromCustomRef.current = true
      } else if (!fsEl && nativeFullscreenFromCustomRef.current) {
        nativeFullscreenFromCustomRef.current = false
        setIsFullscreen(false)
        return
      }
      if (fsEl && currentInline && fsEl === currentInline && !isFullscreen) {
        const t = Number(currentInline.currentTime || 0)
        const shouldPlay = !currentInline.paused
        const exitFs = (document.exitFullscreen ||
          (document as any).webkitExitFullscreen ||
          (document as any).mozCancelFullScreen ||
          (document as any).msExitFullscreen)
        if (typeof exitFs === 'function') {
          Promise.resolve(exitFs.call(document)).catch(() => undefined).finally(() => {
            setRestorePlayback({ time: t, shouldPlay })
            setIsFullscreen(true)
          })
        } else {
          setRestorePlayback({ time: t, shouldPlay })
          setIsFullscreen(true)
        }
      }
    }
    document.addEventListener('fullscreenchange', onFullscreenChange)
    document.addEventListener('webkitfullscreenchange', onFullscreenChange as EventListener)
    document.addEventListener('mozfullscreenchange', onFullscreenChange as EventListener)
    document.addEventListener('MSFullscreenChange', onFullscreenChange as EventListener)
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange)
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange as EventListener)
      document.removeEventListener('mozfullscreenchange', onFullscreenChange as EventListener)
      document.removeEventListener('MSFullscreenChange', onFullscreenChange as EventListener)
    }
  }, [])

  useEffect(() => {
    if (!isFullscreen || !restorePlayback) return
    const target = fullscreenVideoRef.current
    if (!target) return
    const t = restorePlayback.time
    try {
      target.currentTime = t
    } catch {
      // ignore
    }
    if (restorePlayback.shouldPlay) {
      void target.play().catch(() => undefined)
    }
    setRestorePlayback(null)
  }, [isFullscreen, restorePlayback])

  const formatTime = (seconds?: number) => {
    if (seconds == null) return ''
    const mins = Math.floor(seconds / 60)
    const secs = seconds % 60
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`
  }

  const previewHeightClass = 'h-[640px]' // 进一步放大预览高度，便于阅读整页文档

  useEffect(() => {
    setVideoUrl(fileUrl)
    setConvertRequested(/([?&])force_aac_fix=1(?:&|$)/.test(fileUrl))
    setVideoPlayError('')
    setConvertedReady(false)
    setConversionPercent(0)
    setSharedConverting(false)
  }, [fileUrl])

  useEffect(() => {
    if (!isVideo || !fileUrl || !/\/api\/lesson\/\d+\/file\/\d+\/preview/.test(fileUrl)) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = async () => {
      try {
        const u = new URL(fileUrl, window.location.origin)
        u.searchParams.set('conversion_status_only', '1')
        const res = await fetch(u.toString(), { method: 'GET', credentials: 'include' })
        if (!res.ok || cancelled) return
        const j = await res.json().catch(() => ({}))
        if (cancelled) return
        const isConverted = !!j?.converted
        const isConverting = !!j?.converting
        const percent = Number(j?.progressPercent || 0)
        setConvertedReady(isConverted)
        setSharedConverting(isConverting)
        setConversionPercent(Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0)
        if (isConverted) {
          setVideoState('ready')
          setVideoHint('')
        } else if (isConverting) {
          setVideoState('converting')
          setVideoHint(`视频正在生成兼容播放版本（Chrome 预览），进度 ${Math.floor(Math.max(0, Math.min(99, percent)))}%`)
        }
      } catch {
        // ignore
      } finally {
        if (!cancelled) timer = setTimeout(check, 3000)
      }
    }
    check()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [isVideo, fileUrl])

  useEffect(() => {
    if (!isVideo || !videoUrl) return
    if (!convertRequested) {
      setVideoState('ready')
      setVideoHint('')
      return
    }
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const probe = async () => {
      try {
        setVideoState((prev) => (prev === 'converting' ? prev : 'checking'))
        setVideoHint('正在检测视频转换状态…')
        // 某些服务链路对 HEAD 不稳定，使用 0-1 字节的 Range GET 更接近真实视频请求，
        // 也可避免一次性全量下载。
        const res = await fetch(videoUrl, {
          method: 'GET',
          credentials: 'include',
          headers: { Range: 'bytes=0-1' },
        })
        if (cancelled) return
        if (res.ok || res.status === 206) {
          setVideoState('ready')
          return
        }
        if (res.status === 409) {
          setVideoState('converting')
          setVideoHint(
            '视频正在生成兼容播放版本（Chrome 预览），大文件可能需要数分钟；页面将自动重试，请勿关闭窗口'
          )
          timer = setTimeout(probe, 3000)
          return
        }
        setVideoState('error')
        setVideoHint(`视频加载失败（${res.status}）`)
      } catch {
        if (cancelled) return
        setVideoState('error')
        setVideoHint('视频加载失败，请稍后重试')
      }
    }

    probe()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [isVideo, videoUrl, convertRequested])

  const startConvertVideo = () => {
    try {
      const u = new URL(videoUrl, window.location.origin)
      u.searchParams.set('force_aac_fix', '1')
      setConvertRequested(true)
      setVideoState('converting')
      setVideoHint('视频正在生成兼容播放版本（Chrome 预览），请稍候…')
      setVideoUrl(u.toString())
    } catch {
      const sep = videoUrl.includes('?') ? '&' : '?'
      setConvertRequested(true)
      setVideoState('converting')
      setVideoHint('视频正在生成兼容播放版本（Chrome 预览），请稍候…')
      setVideoUrl(`${videoUrl}${sep}force_aac_fix=1`)
    }
  }

  const renderPreview = () => (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center space-x-3">
          {getFileIcon(fileType)}
          <span>{fileName}</span>
        </CardTitle>
        <CardDescription>
          {fileType} • {formatFileSize(fileSize)}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex space-x-2">
          <Button variant="outline" onClick={onDownload} className="flex items-center space-x-2">
            <Download className="h-4 w-4" />
            <span>下载</span>
          </Button>
          {onDelete && (
            <Button variant="outline" onClick={onDelete} className="flex items-center space-x-2 text-red-600 border-red-600 hover:bg-red-50">
              <span>删除</span>
            </Button>
          )}
        </div>

        {/* 文件预览区域 */}
        <div className="border rounded-lg p-4">
          {isPdf && (
            <div className="space-y-4">
              <div className="flex justify-between items-center">
                <h4 className="font-semibold">PDF 预览</h4>
                <Button variant="outline" size="sm" onClick={() => setIsFullscreen(true)}>
                  <Eye className="h-4 w-4 mr-2" />
                  全屏查看
                </Button>
              </div>
              <div className="border rounded">
                <iframe
                  src={fileUrl}
                  className={`w-full ${previewHeightClass} border-0`}
                  title="PDF Preview"
                  onLoad={onLoaded}
                />
              </div>
              <p className="text-xs text-gray-500 text-center">PDF 文件预览 - 点击全屏查看完整内容</p>
            </div>
          )}

          {!isPdf && isPpt && (
            <div className="space-y-4">
              <div className="flex justify-between items-center">
                <h4 className="font-semibold">PPT 预览</h4>
                <Button variant="outline" size="sm" onClick={() => setIsFullscreen(true)}>
                  <Eye className="h-4 w-4 mr-2" />
                  全屏查看
                </Button>
              </div>
              <div className="border rounded">
                <iframe
                  src={fileUrl}
                  className={`w-full ${previewHeightClass} border-0`}
                  title="PPT Preview"
                  onLoad={onLoaded}
                />
              </div>
              <p className="text-xs text-gray-500 text-center">
                PPT 文件预览 - 如果浏览器不支持，将自动触发下载
              </p>
            </div>
          )}

          {!isPdf && !isPpt && isVideo && (
            <div className="space-y-3 relative">
              {remainingSeconds !== undefined && isNativeFullscreen && (
                <div className="fixed top-4 right-4 z-[9999] rounded-md bg-black/65 text-white px-3 py-1.5 text-sm pointer-events-none">
                  剩余时长：{formatTime(remainingSeconds)}
                </div>
              )}
              <div className="flex items-center justify-end gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setIsFullscreen(true)}
                >
                  <Eye className="h-4 w-4 mr-2" />
                  全屏查看
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={startConvertVideo}
                  disabled={convertedReady || convertRequested || sharedConverting}
                >
                  {convertedReady
                    ? '已转换为兼容版'
                    : (convertRequested || sharedConverting)
                      ? `转换中 ${Math.floor(conversionPercent)}%`
                      : '转换兼容版'}
                </Button>
              </div>
              {(convertRequested || sharedConverting) && videoState !== 'ready' ? (
                <div className="flex items-center justify-center py-10 text-gray-600">
                  <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-indigo-600" />
                  <span className="ml-3 text-sm">{videoHint || `视频正在生成兼容播放版本（Chrome 预览），进度 ${Math.floor(conversionPercent)}%`}</span>
                </div>
              ) : (
                <video
                  ref={inlineVideoRef}
                  src={videoUrl}
                  controls
                  controlsList="nofullscreen nodownload noremoteplayback"
                  disablePictureInPicture
                  preload="metadata"
                  className="w-full max-h-[480px] mx-auto rounded"
                  onCanPlay={onLoaded}
                  onPlay={onMediaPlay}
                  onPause={onMediaPause}
                  onError={() => {
                    // 未触发转换时仍保留原播放器，避免“只看到错误占位无法播放”
                    setVideoPlayError('视频播放失败，请稍后重试或手动点击“转换兼容版”')
                  }}
                >
                  您的浏览器不支持视频播放。
                </video>
              )}
              {videoPlayError && !convertRequested && (
                <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">
                  {videoPlayError}
                </p>
              )}
            </div>
          )}

          {!isPdf && !isPpt && !isVideo && isImage && (
            <img
              src={fileUrl}
              alt={fileName}
              className="w-full max-h-[480px] mx-auto rounded"
              onLoad={onLoaded}
            />
          )}

          {!isPdf && !isPpt && !isVideo && !isImage && (
            <div className="text-center text-gray-500 py-8">
              {getFileIcon(fileType)}
              <p className="mt-2">文件预览</p>
              <p className="text-sm">点击下载查看完整内容</p>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  )

  if (isFullscreen) {
    return (
      <div ref={fullscreenLayerRef} className="fixed inset-0 z-50 bg-black bg-opacity-80 flex flex-col">
        <div className="flex items-center justify-between px-6 py-3 bg-gray-900 text-white">
          <div className="flex items-center gap-4">
            <span className="font-semibold">{fileName}</span>
            {remainingSeconds !== undefined && (
              <span className="text-sm text-gray-300">
                剩余时长：{formatTime(remainingSeconds)}
              </span>
            )}
          </div>
          <Button
            variant="outline"
            size="sm"
            className="text-white border-white hover:bg-white hover:text-black"
            onClick={() => setIsFullscreen(false)}
          >
            还原
          </Button>
        </div>
        <div className="flex-1 min-h-0 bg-black flex items-center justify-center overflow-hidden">
          {isPdf || isPpt ? (
            <iframe
              src={fileUrl}
              className="w-full h-full border-0 rounded-lg bg-white"
              title="Fullscreen Preview"
            />
          ) : isVideo ? (
            videoState !== 'ready' ? (
              <div className="text-white text-center">
                {videoHint}
              </div>
            ) : (
              <video
                ref={fullscreenVideoRef}
                src={videoUrl}
                controls
                controlsList="nofullscreen nodownload noremoteplayback"
                disablePictureInPicture
                preload="metadata"
                playsInline
                className="w-full h-full object-contain bg-black"
                onLoadedMetadata={() => {
                  const restoring = restorePlayback
                  if (!restoring) return
                  try {
                    if (fullscreenVideoRef.current) fullscreenVideoRef.current.currentTime = restoring.time
                  } catch {
                    // ignore
                  }
                }}
                onCanPlay={onLoaded}
                onPlay={onMediaPlay}
                onPause={onMediaPause}
              />
            )
          ) : isImage ? (
            <img src={fileUrl} alt={fileName} className="max-w-full max-h-full rounded-lg" />
          ) : (
            <div className="text-white text-center">
              当前文件类型不支持全屏预览，请下载后查看。
            </div>
          )}
        </div>
      </div>
    )
  }

  return renderPreview()
}