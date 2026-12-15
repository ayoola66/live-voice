"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerVoice = registerVoice;
const speech_process_1 = require("./speech-process");
const errors_1 = require("./errors");
function registerVoice(app) {
    // ---- Kokoro: free natural voice that runs on this computer (optional) ----
    // The model (about 90 MB) downloads once on first use, then works offline.
    const KOKORO_VOICES = ['af_heart', 'af_bella', 'af_nicole', 'af_sarah', 'af_sky', 'am_adam', 'am_michael', 'am_fenrir', 'am_puck',
        'bf_emma', 'bf_isabella', 'bf_alice', 'bf_lily', 'bm_george', 'bm_daniel', 'bm_fable', 'bm_lewis'];
    const speech = new speech_process_1.SpeechProcess();
    app.get('/api/kokoro/voices', (req, res) => res.json(KOKORO_VOICES));
    app.post('/api/tts', async (req, res) => {
        const text = String(req.body.text || '').slice(0, 300);
        const voice = KOKORO_VOICES.includes(req.body.voice) ? req.body.voice : 'af_heart';
        const speed = Math.min(1.6, Math.max(0.6, Number(req.body.speed) || 1));
        const controller = new AbortController();
        const abort = () => controller.abort();
        res.once('close', abort);
        try {
            const audio = await speech.request({ text, voice, speed }, controller.signal);
            if (!res.destroyed)
                res.type('audio/wav').send(audio);
        }
        catch (err) {
            if (res.destroyed || controller.signal.aborted)
                return;
            const kind = (0, errors_1.classifyError)(err, 'voice');
            if (kind === 'timeout')
                res.status(504).json({ error: 'Kokoro voice timed out' });
            else
                res.status(503).json({ error: 'Kokoro voice unavailable' });
        }
        finally {
            res.off('close', abort);
        }
    });
    return () => speech.request(null);
}
