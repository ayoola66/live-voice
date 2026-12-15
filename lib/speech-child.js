"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const runtime_1 = require("./runtime");
let model;
const optionalPackage = 'kokoro-js';
process.once('disconnect', () => process.exit(0));
process.on('message', async ({ line }) => {
    let result;
    try {
        if (!model) {
            const { KokoroTTS } = await import(optionalPackage);
            model = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype: 'q8', device: 'cpu' });
        }
        const wave = line && await model.generate(line.text, { voice: line.voice, speed: line.speed });
        result = { audio: wave ? Buffer.from(wave.toWav()) : Buffer.alloc(0) };
    }
    catch (err) {
        result = { error: (0, runtime_1.errorMessage)(err) };
    }
    if (process.connected)
        process.send?.(result);
});
