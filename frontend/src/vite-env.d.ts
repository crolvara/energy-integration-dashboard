/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Data source: 'ws' talks to the FastAPI backend; anything else = mock. */
  readonly VITE_TRANSPORT?: 'ws' | 'mock'
  /** WebSocket endpoint of the backend live stream. */
  readonly VITE_WS_URL?: string
  /** Base URL of the backend REST API. */
  readonly VITE_API_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
