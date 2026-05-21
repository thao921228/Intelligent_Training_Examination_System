import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { Upload, FileText, X, AlertCircle, CheckCircle } from 'lucide-react'
import { aiService } from '@/services/aiService'
import { downloadCsvGbk, readCsvFileAsUtf8 } from '@/utils/csvGbk'

interface CSVFileUploadProps {
  onCSVUpload: (questions: any[]) => void
  includeScoreColumn?: boolean
}

export default function CSVFileUpload({ onCSVUpload, includeScoreColumn = true }: CSVFileUploadProps) {
  const [isDragging, setIsDragging] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [uploading, setUploading] = useState(false)
  const [progress, setProgress] = useState(0)
  const [validationErrors, setValidationErrors] = useState<string[]>([])
  const [isValidating, setIsValidating] = useState(false)

  const handleFileSelect = async (selectedFile: File) => {
    // 验证文件类型
    const fileExtension = '.' + selectedFile.name.split('.').pop()?.toLowerCase()
    
    if (fileExtension !== '.csv') {
      return
    }

    setFile(selectedFile)
    
    // 验证CSV格式
    await validateCSVFile(selectedFile)
  }

  const validateCSVFile = async (file: File) => {
    setIsValidating(true)
    setValidationErrors([])
    
    try {
      const content = await readCsvFileAsUtf8(file)
      const validation = aiService.validateCSVTemplate(content, { includeScoreColumn })
      
      if (!validation.isValid) {
        setValidationErrors(validation.errors)
      } else {
        setValidationErrors([])
      }
    } catch (error: any) {
      console.error('CSV验证失败:', error)
      setValidationErrors(['CSV文件读取失败，请检查文件格式'])
    } finally {
      setIsValidating(false)
    }
  }

  const handleUpload = async () => {
    if (!file) return
    if (validationErrors.length > 0) {
      alert('CSV文件格式不正确，请修复错误后再上传')
      return
    }

    setUploading(true)
    setProgress(0)

    try {
      // 读取CSV内容
      const content = await readCsvFileAsUtf8(file)

      // 解析CSV题目
      const questions = await aiService.parseCSVQuestions(content, { includeScoreColumn })
      
      onCSVUpload(questions)
      
      // 完成上传
      setTimeout(() => {
        setProgress(100)
        setUploading(false)
        setFile(null)
        setValidationErrors([])
      }, 1000)

    } catch (error: any) {
      console.error('CSV解析失败:', error)
      alert(error.message || 'CSV文件解析失败')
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

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
    
    const files = e.dataTransfer.files
    if (files && files.length > 0) {
      handleFileSelect(files[0])
    }
  }

  const handleFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files
    if (files && files.length > 0) {
      await handleFileSelect(files[0])
    }
  }

  const downloadTemplate = () => {
    const templateContent = includeScoreColumn
      ? `题目类型,题目内容,选项A,选项B,选项C,选项D,选项E,选项F,难度,正确答案,分值
单选题,什么是React Hooks?,useState,useEffect,useContext,useReducer,,,简单,A,10
多选题,以下哪些是React Hooks?,useState,useEffect,useContext,useReducer,,,中等,"A,C",15
判断题,useState是React内置Hook,正确,错误,,,,,困难,A,5`
      : `题目类型,题目内容,选项A,选项B,选项C,选项D,选项E,选项F,难度,正确答案
单选题,什么是React Hooks?,useState,useEffect,useContext,useReducer,,,简单,A
多选题,以下哪些是React Hooks?,useState,useEffect,useContext,useReducer,,,中等,"A,C"
判断题,useState是React内置Hook,正确,错误,,,,,困难,A`
    downloadCsvGbk('题目模板.csv', templateContent)
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>CSV文件上传</CardTitle>
        <CardDescription>
          只支持 CSV；模板包含「难度」列（简单/中等/困难），正确答案仅填字母（如 A 或 A,C）；亦兼容旧版「选项」竖线分隔。
        </CardDescription>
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
            拖拽CSV文件到此处或
            <label className="text-blue-600 cursor-pointer ml-1">
              选择文件
              <input
                type="file"
                className="hidden"
                accept=".csv"
                onChange={handleFileInputChange}
              />
            </label>
          </p>
          <p className="text-xs text-gray-500 mb-4">
            支持的格式: CSV (最大 10MB)
          </p>
          <Button variant="outline" size="sm" onClick={downloadTemplate}>
            下载模板文件
          </Button>
        </div>

        {file && (
          <div className="mt-4 space-y-3">
            <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
              <div className="flex items-center space-x-3">
                <FileText className="h-5 w-5 text-gray-500" />
                <div>
                  <div className="font-medium">{file.name}</div>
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

            {isValidating && (
              <div className="flex items-center space-x-2 text-yellow-600">
                <AlertCircle className="h-4 w-4" />
                <span className="text-sm">正在验证CSV格式...</span>
              </div>
            )}

            {validationErrors.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center space-x-2 text-red-600">
                  <AlertCircle className="h-4 w-4" />
                  <span className="text-sm font-medium">验证错误</span>
                </div>
                <ul className="text-sm text-red-600 space-y-1">
                  {validationErrors.map((error, index) => (
                    <li key={index} className="flex items-start space-x-2">
                      <AlertCircle className="h-3 w-3 mt-0.5 flex-shrink-0" />
                      <span>{error}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {validationErrors.length === 0 && !isValidating && file && (
              <div className="flex items-center space-x-2 text-green-600">
                <CheckCircle className="h-4 w-4" />
                <span className="text-sm">CSV格式验证通过</span>
              </div>
            )}

            {uploading && (
              <div className="space-y-2">
                <div className="flex justify-between text-sm">
                  <span>解析中...</span>
                  <span>{progress}%</span>
                </div>
                <Progress value={progress} className="w-full" />
              </div>
            )}

            <div className="flex gap-3">
              <Button 
                className="flex-1 bg-green-600 hover:bg-green-700 text-white"
                onClick={handleUpload}
                disabled={uploading || validationErrors.length > 0 || isValidating}
              >
                <Upload className="h-4 w-4 mr-2" />
                上传并解析题目
              </Button>
              <Button variant="outline" className="flex-1" onClick={() => setFile(null)}>
                重置
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}