import React, { useState } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { Upload, FileText, X } from 'lucide-react'

interface FileUploadProps {
  onFileUpload: (file: File, options?: { autoConvertVideo?: boolean }) => Promise<void>
  acceptedTypes?: string
  validateCSV?: boolean // 是否需要CSV验证
  /** 课时管理用：支持 PDF、Word、PPT、视频；不传则按考试出题（不支持视频） */
  variant?: 'exam' | 'lesson'
}

/** 考试出题用：仅支持 PPT、Word、Excel、PDF、TXT，不支持音视频 */
const DEFAULT_EXAM_ACCEPT = ".pdf,.ppt,.pptx,.doc,.docx,.xls,.xlsx,.txt"
/** 课时管理用：支持 PDF、Word、PPT、Excel、TXT、视频 */
const LESSON_ACCEPT = ".pdf,.ppt,.pptx,.doc,.docx,.xls,.xlsx,.txt,.mp4,.avi,.mov,.webm,.wmv,.m4v"
export default function FileUpload({ onFileUpload, acceptedTypes, variant = 'exam' }: FileUploadProps) {
  const types = acceptedTypes ?? (variant === 'lesson' ? LESSON_ACCEPT : DEFAULT_EXAM_ACCEPT)
  const isLesson = variant === 'lesson'
  const description = isLesson ? '支持 PDF、Word、PPT、Excel、TXT、视频' : '支持 PPT、Word、Excel、PDF、TXT，不支持音视频'
  const formatText = isLesson ? 'PDF, PPT, Word, Excel, TXT, 视频' : 'PDF, PPT, Word, Excel, TXT'
  const [isDragging, setIsDragging] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [uploading, setUploading] = useState(false)
  const [progress, setProgress] = useState(0)
  const [autoConvertVideo, setAutoConvertVideo] = useState(false)

  const validateFile = (selectedFile: File): boolean => {
    // 验证文件类型
    const allowedTypes = types.split(',').map(type => type.trim())
    const fileExtension = '.' + selectedFile.name.split('.').pop()?.toLowerCase()
    
    if (!allowedTypes.includes(fileExtension)) {
      return false
    }

    return true
  }

  const handleFileSelect = (selectedFile: File) => {
    if (!validateFile(selectedFile)) return false
    setFile(selectedFile)
    return true
  }

  const handleUpload = async (selectedFile?: File) => {
    const fileToUpload = selectedFile || file
    if (!fileToUpload) return

    setUploading(true)
    setProgress(0)

    try {
      // 模拟上传进度
      const interval = setInterval(() => {
        setProgress(prev => {
          if (prev >= 95) {
            clearInterval(interval)
            return 95
          }
          return prev + 5
        })
      }, 100)

      await onFileUpload(fileToUpload, { autoConvertVideo: isLesson ? autoConvertVideo : false })
      
      // 完成上传
      setTimeout(() => {
        setProgress(100)
        setUploading(false)
        setFile(null)
      }, 1000)

    } catch (error) {
      console.error('上传失败:', error)
      setUploading(false)
      setProgress(0)
    }
  }

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(true)
  }

  const handleDragLeave = () => {
    setIsDragging(false)
  }

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
    
    const files = e.dataTransfer.files
    if (files && files.length > 0) {
      const selected = files[0]
      if (!handleFileSelect(selected)) return
      // 拖拽后也应立即上传并显示进度
      await handleUpload(selected)
    }
  }

  const handleFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files
    if (files && files.length > 0) {
      const selected = files[0]
      if (!handleFileSelect(selected)) return
      // 直接开始上传
      await handleUpload(selected)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>文件上传</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <div
          className={`border-2 border-dashed rounded-lg p-8 text-center transition-colors ${
            isDragging ? 'border-blue-500 bg-blue-50' : 'border-gray-300 hover:border-gray-400'
          }`}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <Upload className="mx-auto h-12 w-12 text-gray-400 mb-4" />
          <p className="text-sm text-gray-600 mb-4">
            拖拽文件到此处或
            <label className="text-blue-600 cursor-pointer ml-1">
              选择文件
              <input
                type="file"
                className="hidden"
                accept={types}
                onChange={handleFileInputChange}
              />
            </label>
          </p>
          <p className="text-xs text-gray-500">支持的格式: {formatText}</p>
          {isLesson && (
            <label className="mt-3 inline-flex items-center gap-2 text-xs text-gray-700">
              <input
                type="checkbox"
                checked={autoConvertVideo}
                onChange={(e) => setAutoConvertVideo(e.target.checked)}
              />
              上传后自动转换为兼容播放版本（默认关闭）
            </label>
          )}
        </div>

        {file && (
          <div className="mt-4 space-y-3">
            <div className="flex items-center justify-between gap-2 p-3 bg-gray-50 rounded-lg overflow-hidden">
              <div className="flex items-center space-x-3 min-w-0 flex-1">
                <FileText className="h-5 w-5 text-gray-500" />
                <div className="min-w-0 flex-1">
                  <div className="font-medium truncate" title={file.name}>{file.name}</div>
                  <div className="text-sm text-gray-600">
                    {(file.size / (1024 * 1024)).toFixed(2)} MB
                  </div>
                </div>
              </div>
              <button
                onClick={() => setFile(null)}
                className="text-red-500 hover:text-red-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {uploading && (
              <div className="space-y-2">
                <div className="flex justify-between text-sm">
                  <span>上传中...</span>
                  <span>{progress}%</span>
                </div>
                <Progress value={progress} className="w-full" />
              </div>
            )}

          </div>
        )}
      </CardContent>
    </Card>
  )
}