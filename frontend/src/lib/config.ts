/** Build-time configuration, resolved once from Vite env vars. */

export const TRANSPORT: 'ws' | 'mock' =
  import.meta.env.VITE_TRANSPORT === 'ws' ? 'ws' : 'mock'

export const WS_URL = import.meta.env.VITE_WS_URL ?? 'ws://localhost:8000/ws'
export const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:8000'
