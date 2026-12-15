// The server owns the connection. Only the tab whose token matches the
// connected session can play live events. Previews have a separate lifetime.
export class LiveSession {
    owner;
    state = 'idle';
    platform = null;
    pulse = null;
    events = 0;
    lastEventAt = 0;
    remoteOwner = null;
    constructor(owner = null) {
        this.owner = owner;
    }
    get audible() {
        return this.state === 'connected' && !!this.owner && this.owner === this.remoteOwner;
    }
    transition(next) {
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
    receive(event) {
        if (this.state !== 'connected' || event.platform !== this.platform || event.owner !== this.remoteOwner)
            return false;
        this.events++;
        this.lastEventAt = Date.now();
        return this.audible;
    }
}
