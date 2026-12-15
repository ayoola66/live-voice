"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ProviderError = void 0;
exports.classifyError = classifyError;
exports.retryDelay = retryDelay;
// Provider text may include query parameters, usernames or local file paths.
// Classify by structured metadata and keep raw errors out of client messages.
class ProviderError extends Error {
    status;
    reason;
    retryAfter;
    constructor(status, reason, retryAfter = null) {
        super('Provider request failed');
        this.status = status;
        this.reason = reason;
        this.retryAfter = retryAfter;
    }
}
exports.ProviderError = ProviderError;
function classifyError(err, source) {
    const name = err instanceof Error ? err.name : '';
    const code = err && typeof err === 'object' && 'code' in err ? err.code : '';
    if (name === 'AbortError' || code === 'ABORT_ERR')
        return 'cancelled';
    if (source === 'storage') {
        if (code === 'ENOENT')
            return 'missing';
        if (code === 'EACCES' || code === 'EPERM')
            return 'permission';
        if (code === 'ENOSPC' || code === 'EDQUOT')
            return 'capacity';
        if (err instanceof SyntaxError)
            return 'invalid';
        return 'storage';
    }
    if (name === 'TimeoutError' || code === 'ETIMEDOUT')
        return 'timeout';
    if (source === 'voice') {
        if (err instanceof Error && err.message === 'Speech timed out')
            return 'timeout';
        if (err instanceof Error && err.message === 'Speech cancelled')
            return 'cancelled';
        return 'voice';
    }
    if (err instanceof ProviderError) {
        const { status, reason } = err;
        if (reason === 'liveChatEnded')
            return 'ended';
        if (['quotaExceeded', 'dailyLimitExceeded'].includes(reason))
            return 'quota';
        if (['keyInvalid', 'accessNotConfigured', 'authError'].includes(reason) || status === 401)
            return 'credentials';
        if (status === 429 || ['rateLimitExceeded', 'userRateLimitExceeded'].includes(reason))
            return 'rate';
        if (status === 408 || status >= 500)
            return 'transient';
        if (status === 403)
            return 'permission';
        return 'provider';
    }
    if (source === 'tiktok') {
        if (/Offline/i.test(name))
            return 'offline';
        if (/RateLimit/i.test(name))
            return 'rate';
        if (/Business plan|PremiumFeature/i.test(name + ' ' + (err instanceof Error ? err.message : '')))
            return 'plan';
    }
    if (err instanceof TypeError || code === 'ECONNRESET' || code === 'EAI_AGAIN')
        return 'transient';
    return 'unknown';
}
// Three retries per request. Never retry earlier than instructed or sleep
// indefinitely if the provider asks for a delay outside our recovery budget.
function retryDelay(err, attempt, now = Date.now()) {
    const kind = classifyError(err, 'youtube');
    if (attempt >= 3 || !['timeout', 'transient', 'rate'].includes(kind))
        return null;
    const backoff = 2000 * 2 ** attempt;
    const hint = err instanceof ProviderError && err.retryAfter?.trim();
    if (!hint)
        return backoff;
    const ms = /^\d+$/.test(hint) ? Number(hint) * 1000 : Date.parse(hint) - now;
    if (ms > 60_000)
        return null;
    return Number.isFinite(ms) ? Math.max(ms, backoff) : backoff;
}
