import type { ConnectionState, LiveEvent, LiveStatus, Platform, StreamPayloads } from '../contracts.js';

// The server owns the connection. Only the tab whose token matches the
// connected session can play live events. Previews have a separate lifetime.
export class LiveSession {
  state: ConnectionState = 'idle';
  platform: Platform | null = null;
  pulse: StreamPayloads['pulse'] | null = null;
  events = 0;
  lastEventAt = 0;
  private remoteOwner: string | null = null;
  constructor(public owner: string | null = null) {}

  get audible() {
    return this.state === 'connected' && !!this.owner && this.owner === this.remoteOwner;
  }

  transition(next: Pick<LiveStatus, 'state' | 'platform' | 'owner'>) {
    const wasAudible = this.audible;
    const changed = this.state !== next.state || this.platform !== next.platform || this.remoteOwner !== next.owner;
    this.state = next.state;
    this.platform = next.platform;
    this.remoteOwner = next.owner;
    if (changed || this.state !== 'connected') {
      this.events = 0;
      this.lastEventAt = 0;
      this.pulse = null;
    }
    return { stop: wasAudible && !this.audible, announce: changed && this.audible };
  }

  receive(event: LiveEvent) {
    if (this.state !== 'connected' || event.platform !== this.platform || event.owner !== this.remoteOwner) return false;
    this.events++;
    this.lastEventAt = Date.now();
    return this.audible;
  }
}
