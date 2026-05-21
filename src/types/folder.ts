export interface Folder {
  id: string
  name: string
  parentId: string | null
  ownerId: string
  sharedWithIds?: string[]
  createdAt: Date
}
