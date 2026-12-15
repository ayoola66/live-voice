import type { Express } from 'express';
import { connectTikTok, closeTikTok, type TikTokConnection } from './tiktok';
import { connectYouTube } from './youtube';
import type { EventFlow } from './flow';
import type { Storage } from './storage';
import type { Emit, Log, Push, SetStatus, Send } from './runtime';
import type { Platform } from '../contracts';

export interface Session {
  owner: string | null;
  platform: Platform;
  cutoff: number;
  ready: boolean;
  abort: AbortController;
  connection?: TikTokConnection;
  flow?: EventFlow;
}
export interface ProviderContext {
  storage: Storage;
  send: Send;
  log: Log;
  push: Push;
  setStatus: SetStatus;
  markConnected: (session: Session, message: string) => void;
  endSession: (session: Session, state: 'idle' | 'error', message: string, closeConnection?: boolean) => void;
}

export function ownerToken(value: unknown) {
  return typeof value === 'string' && value.length <= 128 ? value || null : null;
}

export function registerSessions(app: Express, storage: Storage, emit: Emit, push: Push, log: Log, setStatus: SetStatus) {
  // The waiting-and-grouping rules (tapped-gift streaks, power shares, gift rushes, gift-before-comment order)
  // live in lib/flow.js, where they are tested. It calls emit() when something is ready to be spoken.
  const HISTORY_WINDOW_MS = 30_000;
  let currentSession: Session | null = null;

  function stopSession(closeConnection = true) {
    const session = currentSession;
    currentSession = null;
    if (!session) return;
    session.abort.abort();
    session.flow?.clear();
    if (closeConnection && session.connection?.isConnected) closeTikTok(session.connection);
  }

  function endSession(session: Session, state: 'idle' | 'error', message: string, closeConnection = true) {
    if (currentSession !== session) return;
    stopSession(closeConnection);
    setStatus(state, session.platform, message, session.owner);
  }

  function markConnected(session: Session, message: string) {
    setStatus('connected', session.platform, message, session.owner);
    session.ready = true;
  }

  app.post('/api/connect', (req, res) => {
    const receivedAt = Date.now();
    const requestedAt = req.body.startedAt;
    const startedAt = Number.isFinite(requestedAt) && requestedAt > 0 ? Math.min(receivedAt, requestedAt) : receivedAt;
    const platform = req.body.platform === 'youtube' ? 'youtube' : 'tiktok';
    if (storage.config.platform !== platform) {
      try { storage.saveConfig({ ...storage.config, platform }); }
      catch {
        log('error', 'app', 'Could not save accounts');
        return res.status(500).json({ error: 'Cannot save the platform. Check config.json before restarting.' });
      }
    }
    stopSession();
    const session: Session = currentSession = { platform, owner: ownerToken(req.body.owner), cutoff: startedAt - HISTORY_WINDOW_MS, ready: false, abort: new AbortController() };
    res.set('X-Config-Revision', storage.configRevision).json({ ok: true });
    const send: Send = (kind, user, extra) => {
      if (currentSession === session && session.ready) emit(session.platform, kind, user, { ...extra, owner: session.owner });
    };
    const context = { storage, setStatus, push, log, send, markConnected, endSession };
    if (platform === 'youtube') void connectYouTube(session, context);
    else void connectTikTok(session, context);
  });
  app.post('/api/disconnect', (req, res) => {
    stopSession();
    setStatus('idle', null, 'Not connected');
    res.json({ ok: true });
  });
}
