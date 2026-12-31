import React from 'react'
import ReactDOM from 'react-dom/client'
import { MotionConfig } from 'framer-motion'
import App from './App'
import './index.css'

const params = new URLSearchParams(window.location.search)
const standaloneMode = params.get('standalone')
const standaloneBotId = params.get('botId') ?? ''
const standaloneFilePath = params.get('filePath') ?? ''
const isStandaloneFile =
  standaloneMode === 'file' && Boolean(standaloneBotId) && Boolean(standaloneFilePath)

const StandaloneFileWindow = React.lazy(() =>
  import('./components/StandaloneFileWindow').then((m) => ({
    default: m.StandaloneFileWindow
  }))
)

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <MotionConfig reducedMotion="user">
      {isStandaloneFile ? (
        <React.Suspense fallback={<div className="h-screen w-screen bg-white dark:bg-[#09090B]" />}>
          <StandaloneFileWindow
            botId={standaloneBotId}
            filePath={standaloneFilePath}
            botName={params.get('botName') || undefined}
            initialTheme={
              params.get('theme') === 'dark'
                ? 'dark'
                : params.get('theme') === 'light'
                  ? 'light'
                  : undefined
            }
            nodeId={params.get('nodeId') || undefined}
          />
        </React.Suspense>
      ) : (
        <App />
      )}
    </MotionConfig>
  </React.StrictMode>
)
