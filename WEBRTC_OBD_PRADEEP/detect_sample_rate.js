/**
 * DIAGNOSTIC v2: Capture 5 seconds of audio AFTER call connects, then save WAV.
 * Waits 1 second before starting capture to skip ring/connect noise.
 */
require('dotenv').config();
const http = require('http');
const WebSocket = require('ws');
const { WaveFile } = require('wavefile');
const fs = require('fs');
const axios = require('axios');
const FormData = require('form-data');

const PORT = process.env.PORT || 8080;
const SARVAM_KEY = process.env.SARVAM_API_KEY;
const server = http.createServer();
const wss = new WebSocket.Server({ server });

console.log(`\n🔬 SAMPLE RATE DETECTOR v2 — listening on port ${PORT}`);
console.log(`   ➡  Dial → stay silent 1s → SPEAK a few words → stay silent 1s`);
console.log(`   Will capture 5s of audio and test STT on it.\n`);

wss.on('connection', (ws, req) => {
    console.log(`📞 Connected! Starting in 1s... SPEAK now!`);
    const rawFrames = [];

    // Start capturing after 1s delay (skip connect noise)
    setTimeout(() => {
        console.log(`🎙️ CAPTURING NOW... (5 seconds)`);
        ws.on('message', (message, isBinary) => {
            if (!isBinary) return;
            rawFrames.push(message);
        });
    }, 1000);

    // After 6 seconds total, process
    setTimeout(async () => {
        console.log(`\n📊 Captured ${rawFrames.length} frames`);
        if (rawFrames.length === 0) {
            console.log('❌ No frames captured!');
            process.exit(1);
        }

        const allPcm = Buffer.concat(rawFrames);
        const frameSize = rawFrames[0].length;
        console.log(`📦 Frame size: ${frameSize} bytes`);
        console.log(`🔢 Sample rate detected: ${frameSize === 320 ? '8000 Hz (8kHz)' : frameSize === 640 ? '16000 Hz (16kHz)' : `Unknown — ${frameSize} bytes/frame`}`);

        // Save as 16kHz WAV (what it likely is)
        const wav16 = new WaveFile();
        const samples16 = [];
        for (let i = 0; i < allPcm.length; i += 2) {
            if (i + 1 < allPcm.length) samples16.push(allPcm.readInt16LE(i));
        }
        wav16.fromScratch(1, 16000, '16', samples16);
        const wavBuf16 = Buffer.from(wav16.toBuffer());
        fs.writeFileSync('./captured_speech.wav', wavBuf16);
        console.log(`✅ Saved captured_speech.wav`);

        // Now test STT
        console.log(`\n🧠 Testing Sarvam STT on captured audio...`);
        try {
            const form = new FormData();
            form.append('file', wavBuf16, { filename: 'voice.wav', contentType: 'audio/wav' });
            form.append('language_code', 'en-IN');
            form.append('model', 'saarika:v2.5');
            const r = await axios.post('https://api.sarvam.ai/speech-to-text', form, {
                headers: { ...form.getHeaders(), 'api-subscription-key': SARVAM_KEY },
                timeout: 15000
            });
            console.log(`\n✅ STT RESULT: "${r.data.transcript}"`);
            if (r.data.transcript) {
                console.log(`\n🎉 SUCCESS! STT is working. Sample rate = 16kHz.`);
            } else {
                console.log(`\n⚠️ Empty transcript. Either silent audio or wrong sample rate.`);
                console.log(`   Try running again and speak louder.`);
            }
        } catch (e) {
            console.error(`❌ STT Error:`, e.response?.data || e.message);
        }
        process.exit(0);
    }, 6000);

    ws.on('close', () => console.log(`🔌 Disconnected`));
});

server.listen(PORT, () => {
    console.log(`✅ Ready on ws://0.0.0.0:${PORT}\n`);
});
