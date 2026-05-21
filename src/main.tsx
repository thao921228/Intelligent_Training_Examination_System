import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { Toaster } from '@/components/ui/toaster'
import App from './App'
import { dataService } from './services/dataService'
import './styles/globals.css'

// 初始化数据服务
dataService.initializeData()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <App />
      <Toaster />
    </BrowserRouter>
  </React.StrictMode>,
)
