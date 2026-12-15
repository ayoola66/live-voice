"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SpeechProcess = void 0;
const node_child_process_1 = require("node:child_process");
const node_path_1 = require("node:path");
// Native inference has no AbortSignal support. A single local child keeps the
// model warm between lines, and can be replaced if an active line is cancelled.
class SpeechProcess {
    script;
    child;
    tail = Promise.resolve();
    constructor(script = (0, node_path_1.join)(__dirname, 'speech-child.js')) {
        this.script = script;
    }
    request(line, signal) {
        const job = this.tail.then(() => this.run(line, signal));
        this.tail = job.then(() => { }, () => { });
        return job;
    }
    close() {
        this.child?.kill();
        this.child = undefined;
    }
    run(line, signal) {
        signal?.throwIfAborted();
        if (!this.child?.connected)
            this.child = this.spawn();
        const child = this.child;
        return this.generate(child, line, signal);
    }
    spawn() {
        const child = (0, node_child_process_1.fork)(this.script, [], {
            serialization: 'advanced', execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
        });
        child.once('exit', () => {
            if (this.child === child)
                this.child = undefined;
        });
        return child;
    }
    generate(child, line, signal) {
        return new Promise((resolve, reject) => {
            let settled = false;
            const finish = (err, audio) => {
                if (settled)
                    return;
                settled = true;
                clearTimeout(deadline);
                signal?.removeEventListener('abort', abort);
                child.off('message', receive);
                child.off('exit', exited);
                child.off('error', finish);
                if (err || !audio) {
                    if (this.child === child)
                        this.close();
                    reject(err ?? new Error('No voice data'));
                }
                else
                    resolve(audio);
            };
            const receive = (result) => {
                if ('error' in result)
                    finish(new Error(result.error));
                else
                    finish(undefined, result.audio);
            };
            const abort = () => finish(new Error('Speech cancelled'));
            const exited = () => finish(new Error('Voice process stopped'));
            const deadline = setTimeout(() => finish(new Error('Voice timed out')), line ? 30_000 : 180_000);
            child.once('message', receive);
            child.once('error', finish);
            child.once('exit', exited);
            signal?.addEventListener('abort', abort, { once: true });
            child.send({ line }, err => { if (err)
                finish(err); });
        });
    }
}
exports.SpeechProcess = SpeechProcess;
