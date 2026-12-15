import type { Utterance, SpeechResult } from './speech-process';
import { errorMessage } from './runtime';

interface SpeechModel {
  generate(text: string, options: { voice: string; speed: number }): Promise<{ toWav(): Uint8Array }>;
}
let model: SpeechModel | undefined;
const optionalPackage = 'kokoro-js';
process.once('disconnect', () => process.exit(0));
process.on('message', async ({ line }: { line: Utterance | null }) => {
  let result: SpeechResult;
  try {
    if (!model) {
      const { KokoroTTS } = await import(optionalPackage);
      model = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype: 'q8', device: 'cpu' }) as SpeechModel;
    }
    const wave = line && await model.generate(line.text, { voice: line.voice, speed: line.speed });
    result = { audio: wave ? Buffer.from(wave.toWav()) : Buffer.alloc(0) };
  } catch (err) {
    result = { error: errorMessage(err) };
  }
  if (process.connected) process.send?.(result);
});
