// Holds an ephemeral preview-mode Bearer token with tab-scoped sessionStorage persistence and in-memory fallback.
export interface PreviewUser {
  id: string;
  email: string;
}

export interface PreviewSession {
  access_token: string;
  user: PreviewUser;
  isSyntheticDemo: true;
}

type Listener = (session: PreviewSession | null) => void;

const STORAGE_KEY = "byte_forge_preview_session";
let currentPreviewSession: PreviewSession | null = null;
const listeners = new Set<Listener>();

function readSessionFromStorage(): PreviewSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage?.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PreviewSession;
    if (parsed && typeof parsed.access_token === "string" && parsed.user?.id) {
      return parsed;
    }
  } catch {
    // sessionStorage unavailable or blocked
  }
  return null;
}

function writeSessionToStorage(session: PreviewSession | null): void {
  if (typeof window === "undefined") return;
  try {
    if (session) {
      window.sessionStorage?.setItem(STORAGE_KEY, JSON.stringify(session));
    } else {
      window.sessionStorage?.removeItem(STORAGE_KEY);
    }
  } catch {
    // sessionStorage unavailable or blocked
  }
}

export function getPreviewSession(): PreviewSession | null {
  if (!currentPreviewSession) {
    currentPreviewSession = readSessionFromStorage();
  }
  return currentPreviewSession;
}

export function setPreviewSession(session: PreviewSession | null): void {
  currentPreviewSession = session;
  writeSessionToStorage(session);
  for (const listener of listeners) {
    listener(session);
  }
}

export function subscribePreviewSession(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
