import React, { Suspense, lazy } from 'react'
import ReactDOM from 'react-dom/client'
import { MotionConfig } from 'framer-motion'
import './index.css'

const App = lazy(() => import('./App'))
const FileViewerWindow = lazy(() =>
  import('./components/FileViewerWindow').then((m) => ({
    default: m.FileViewerWindow
  }))
)

const isFileViewerRoute = /^#\/?file-viewer(\?|$)/.test(
  window.location.hash || ''
)

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <MotionConfig reducedMotion="user">
      <Suspense fallback={null}>
        {isFileViewerRoute ? <FileViewerWindow /> : <App />}
      </Suspense>
    </MotionConfig>
  </React.StrictMode>
)
