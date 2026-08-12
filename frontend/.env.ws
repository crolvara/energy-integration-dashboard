# Loaded by `npm run dev:ws` (vite --mode ws): point the frontend at the
# FastAPI + PostgreSQL backend instead of the in-browser simulator.
VITE_TRANSPORT=ws
VITE_WS_URL=ws://localhost:8000/ws
VITE_API_URL=http://localhost:8000
