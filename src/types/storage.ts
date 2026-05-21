export interface UploadResult {
  url: string
  previewPath?: string
  originalName?: string
  type?: string
  size?: number
  localCachePath?: string
  autoConvertVideo?: boolean
}

export interface UploadOptions {
  autoConvertVideo?: boolean
}

export interface StorageService {
  upload(file: File, path: string, options?: UploadOptions): Promise<UploadResult>
  download(url: string): Promise<Blob>
  delete(url: string): Promise<void>
  getPresignedUrl(url: string, expiresIn?: number): Promise<string>
  listFiles(path: string): Promise<StorageFile[]>
}

export interface StorageConfig {
  type: 'local' | 'oss'
  local?: {
    basePath: string
    maxFileSize?: number
  }
  /** 前端仅作类型占位；实际上传由后端按系统配置处理 */
  oss?: {
    bucket: string
    region: string
    accessKeyId: string
    secretAccessKey: string
  }
}

export interface StorageFile {
  id: string
  name: string
  path: string
  size: number
  type: 'pdf' | 'docx' | 'pptx' | 'video' | 'image'
  createdAt: Date
  url: string
}
