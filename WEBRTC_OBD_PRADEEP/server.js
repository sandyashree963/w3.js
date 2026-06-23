require('dotenv').config();
const express = require('express');
const http = require('http');
const https = require('https');
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const FormData = require('form-data');
const { WaveFile } = require('wavefile');

const app = express();
app.use(express.json());

// CORS
app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, PATCH, DELETE');
    res.setHeader('Access-Control-Allow-Headers', 'X-Requested-With,content-type,Authorization');
    if (req.method === 'OPTIONS') return res.sendStatus(200);
    next();
});

const PORT = process.env.PORT || 8080;
const USE_WSS = process.env.USE_WSS === 'true';
const BACKEND_URL = process.env.BACKEND_URL || 'http://localhost:3008/api/v1';
const GLOBAL_SARVAM_KEY = process.env.SARVAM_API_KEY || '';

let server;

// ─── Health Check ──────────────────────────────────────────────────────────────
app.get('/health', (req, res) => {
    res.status(200).json({ status: 'Voice-AI Gateway is Active', port: PORT });
});

// ─── REST Neural Turn (for web/app testing without Asterisk) ──────────────────
app.post('/api/voice/neural-turn', async (req, res) => {
    try {
        const { transcript, storeId, callerPhone, history } = req.body;
        const activeStoreId = storeId || null;
        const activeCallerPhone = (callerPhone || '9999999999').toString().replace(/\D/g, '').slice(-10);
        const activeHistory = history || [];

        console.log(`\n🎙️  [Neural Turn] storeId=${activeStoreId} caller=${activeCallerPhone} text="${transcript}"`);

        let catalogueItems = 'No products available.';
        let storeName = 'Tubulu Store';
        let sarvamKey = GLOBAL_SARVAM_KEY;

        // Fetch store info
        if (activeStoreId) {
            try {
                const storeRes = await axios.get(`${BACKEND_URL}/integrations/pstn/store/${activeStoreId}`);
                if (storeRes.data?.success && storeRes.data?.data) {
                    storeName = storeRes.data.data.integrationName || storeName;
                    if (storeRes.data.data.sarvamApiKey) sarvamKey = storeRes.data.data.sarvamApiKey;
                    console.log(`🏪 [Store] ${storeName}`);
                }
            } catch (e) { console.warn('[Store Lookup Failed]', e.message); }

            // Fetch products
            try {
                const prodRes = await axios.get(`${BACKEND_URL}/integrations/pstn/products/${activeStoreId}`);
                if (prodRes.data?.success && prodRes.data?.data?.length > 0) {
                    catalogueItems = prodRes.data.data.map(p => `${p.productName}: ₹${p.price}`).join(', ');
                    console.log(`📦 [Catalogue] ${prodRes.data.data.length} products loaded`);
                }
            } catch (e) { console.warn('[Product Fetch Failed]', e.message); }
        }

        // Language detection
        const lower = transcript.toLowerCase();
        let activeLang = 'en-IN';
        if (lower.includes('kannada')) activeLang = 'kn-IN';
        else if (lower.includes('hindi')) activeLang = 'hi-IN';

        const systemPrompt = buildSystemPrompt(storeName, catalogueItems);
        const conversationHistory = [...activeHistory, { role: 'user', content: transcript }];

        let aiReply = "I am here to help you shop. What would you like to order?";

        if (sarvamKey) {
            aiReply = await callSarvamChat(systemPrompt, conversationHistory, sarvamKey);
            conversationHistory.push({ role: 'assistant', content: aiReply });
        }

        // Checkout trigger → SMS
        let smsDispatched = false;
        let checkoutLink = null;
        if (lower.includes('checkout') || lower.includes('pay') || lower.includes('confirm') || lower.includes('place order')) {
            const mockOrderId = 'ord_' + Math.random().toString(36).substring(2, 10).toUpperCase();
            checkoutLink = `https://tubulu.in/receipt/${mockOrderId}`;
            smsDispatched = await sendCheckoutSMS(activeCallerPhone, checkoutLink);
        }

        // TTS
        let audioBase64 = null;
        if (sarvamKey) {
            try {
                const ttsRes = await axios.post('https://api.sarvam.ai/text-to-speech', {
                    inputs: [aiReply],
                    target_language_code: activeLang,
                    speaker: getLangSpeaker(activeLang),
                    model: 'bulbul:v2',
                    enable_preprocessing: true
                }, {
                    headers: { 'api-subscription-key': sarvamKey },
                    timeout: 15000
                });
                if (ttsRes.data?.audios?.[0]) audioBase64 = ttsRes.data.audios[0];
            } catch (e) { console.error('[TTS Error]', e.message); }
        }

        res.status(200).json({
            success: true,
            aiReply,
            audioBase64,
            conversationHistory,
            smsDispatched,
            checkoutLink
        });
    } catch (err) {
        console.error('❌ [Neural Turn Error]', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ─── HTTP/HTTPS Server Setup ───────────────────────────────────────────────────
if (USE_WSS) {
    try {
        const credentials = {
            key: fs.readFileSync(process.env.SSL_KEY_PATH || './certs/key.pem', 'utf8'),
            cert: fs.readFileSync(process.env.SSL_CERT_PATH || './certs/cert.pem', 'utf8')
        };
        server = https.createServer(credentials, app);
    } catch {
        server = http.createServer(app);
    }
} else {
    server = http.createServer(app);
}

const wss = new WebSocket.Server({ server });

// ─── Helper: System Prompt ────────────────────────────────────────────────────
function buildSystemPrompt(storeName, catalogueItems) {
    return `You are a voice shopping AI for "${storeName}". Answer only in 1-2 short sentences.
Available products: [ ${catalogueItems} ]
Rules:
- Help customer find products, add to cart, and checkout.
- If they want to checkout, say: "Placing your order now. A payment link will be sent to your phone."
- Always confirm price before adding to cart.
- If product not found, suggest closest available item.`;
}

function getLangSpeaker(lang) {
    if (lang === 'kn-IN') return 'manisha';
    if (lang === 'hi-IN') return 'vidya';
    return 'anushka';
}

// ─── Helper: Sarvam Chat ──────────────────────────────────────────────────────
async function callSarvamChat(systemPrompt, history, sarvamKey) {
    // Sarvam strict rule: must start with 'user', then alternate user↔assistant
    // 1. Drop all messages before the first user message
    let filtered = [];
    let foundUser = false;
    for (const msg of history) {
        if (msg.role === 'user') foundUser = true;
        if (foundUser) filtered.push(msg);
    }

    // 2. Enforce strict alternation — remove consecutive same-role messages
    const alternating = [];
    let lastRole = null;
    for (const msg of filtered) {
        if (msg.role !== lastRole) {
            alternating.push(msg);
            lastRole = msg.role;
        }
        // If same role back-to-back, skip (keeps first occurrence)
    }

    // 3. Must end with user message (last turn triggers AI reply)
    if (alternating.length === 0 || alternating[alternating.length - 1].role !== 'user') {
        return null; // Nothing to respond to
    }

    const messages = [{ role: 'system', content: systemPrompt }, ...alternating];

    const chatRes = await axios.post('https://api.sarvam.ai/v1/chat/completions', {
        model: 'sarvam-m',
        messages,
        max_completion_tokens: 200,
        temperature: 0.1
    }, {
        headers: { 'api-subscription-key': sarvamKey },
        timeout: 25000
    });

    let reply = chatRes.data?.choices?.[0]?.message?.content?.trim() || '';
    reply = reply.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    return reply || "I can help you shop. What would you like to order?";
}

// ─── Helper: TTS — text → raw SLIN16 PCM Buffer ──────────────────────────────
// Asterisk slin16 = signed linear 16-bit little-endian, 16000 Hz, mono
// Sent as raw binary WebSocket frames of 640 bytes (20ms per frame)
async function synthesizeSpeech(text, lang = 'en-IN', sarvamKey) {
    try {
        if (!sarvamKey) throw new Error('No Sarvam key');

        const res = await axios.post('https://api.sarvam.ai/text-to-speech', {
            inputs: [text],
            target_language_code: lang,
            speaker: getLangSpeaker(lang),
            model: 'bulbul:v2',
            enable_preprocessing: true
        }, {
            headers: { 'api-subscription-key': sarvamKey },
            timeout: 15000
        });

        if (!res.data?.audios?.[0]) return null;

        // Decode WAV (22050 Hz from Sarvam) → resample to 16000 Hz → raw SLIN16 bytes
        const wavBuffer = Buffer.from(res.data.audios[0], 'base64');
        const wav = new WaveFile(wavBuffer);
        wav.toSampleRate(16000);  // Resample to slin16 rate
        const pcm = Buffer.from(wav.data.samples); // raw 16-bit LE PCM bytes
        const dur = (pcm.length / (16000 * 2)).toFixed(2);
        console.log(`🔊 [TTS] ${pcm.length} bytes SLIN16 (${dur}s)`);
        return pcm;
    } catch (err) {
        console.error('❌ [TTS Error]', err.response?.data || err.message);
        return null;
    }
}

// ─── Helper: STT — raw SLIN16 Buffer → text ───────────────────────────────────
async function transcribeVoice(slin16Buffer, sarvamKey) {
    try {
        if (!sarvamKey) throw new Error('No Sarvam key');

        // Wrap raw SLIN16 bytes in a WAV header for Sarvam STT
        const wav = new WaveFile();
        const samples = [];
        for (let i = 0; i + 1 < slin16Buffer.length; i += 2) {
            samples.push(slin16Buffer.readInt16LE(i));
        }
        wav.fromScratch(1, 16000, '16', samples);
        const wavBuffer = Buffer.from(wav.toBuffer());

        const form = new FormData();
        form.append('file', wavBuffer, { filename: 'voice.wav', contentType: 'audio/wav' });
        form.append('language_code', 'en-IN');
        form.append('model', 'saarika:v2.5');

        const res = await axios.post('https://api.sarvam.ai/speech-to-text', form, {
            headers: { ...form.getHeaders(), 'api-subscription-key': sarvamKey },
            timeout: 10000
        });
        return res.data.transcript || '';
    } catch (err) {
        console.error('❌ [STT Error]', err.response?.data || err.message);
        return '';
    }
}

// ─── Helper: Stream SLIN16 PCM to Asterisk at exactly 20ms/frame ──────────────
// Paces 640-byte frames (20ms @ 16kHz slin16) with self-correcting timer.
function streamAudio(ws, pcmBuffer) {
    return new Promise((resolve) => {
        if (!pcmBuffer || ws.readyState !== WebSocket.OPEN) return resolve();

        const FRAME_SIZE = 640;  // 20ms @ 16kHz × 2 bytes
        const INTERVAL_MS = 20;
        let offset = 0;
        let frameCount = 0;
        const startTime = performance.now();
        console.log(`🔊 [Audio TX] ${pcmBuffer.length} bytes → ${Math.ceil(pcmBuffer.length / FRAME_SIZE)} frames`);

        function sendNext() {
            if (ws.readyState !== WebSocket.OPEN) return resolve();
            if (offset >= pcmBuffer.length) {
                console.log(`🔊 [Audio TX] Done. ${frameCount} frames sent.`);
                return resolve();
            }
            const frame = pcmBuffer.slice(offset, offset + FRAME_SIZE);
            offset += FRAME_SIZE;
            frameCount++;
            ws.send(frame, { binary: true });

            // Self-correcting delay: drift compensation
            const expectedTime = startTime + (frameCount * INTERVAL_MS);
            const delay = Math.max(0, expectedTime - performance.now());
            setTimeout(sendNext, delay);
        }
        sendNext();
    });
}

// ─── Helper: VAD energy on raw SLIN16 ─────────────────────────────────────────
function getSlin16Energy(buf) {
    let sum = 0, count = 0;
    for (let i = 0; i + 1 < buf.length; i += 2) {
        sum += Math.abs(buf.readInt16LE(i));
        count++;
    }
    return count > 0 ? sum / count : 0;
}

// ─── Helper: SMS checkout ─────────────────────────────────────────────────────
async function sendCheckoutSMS(phoneNumber, link) {
    try {
        let digits = phoneNumber.toString().replace(/\D/g, '');
        if (digits.length === 10) digits = '91' + digits;
        const message = `Dear Customer your OTP is Link: ${link} Regards, PinnacleTeleservices`;
        const params = {
            version: '1.0', accesskey: 'Tpc7foPVPe6N', dest: digits,
            header: 'PINCLE', msg: message,
            dlt_entity_id: '1501664220000010227',
            dlt_template_id: '1507165330162088537', type: 'PM'
        };
        const r = await axios.get('https://transapi.pinnacle.in/genericapi/QSGenericReceiver', { params });
        console.log(`✅ [SMS] Sent to ${digits}:`, JSON.stringify(r.data));
        return true;
    } catch (err) {
        console.error(`❌ [SMS Error]`, err.response?.data || err.message);
        return false;
    }
}

// ─── WebSocket: Asterisk SLIN16 binary handler ────────────────────────────────
// Protocol: Raw binary WebSocket frames — each frame = 640 bytes of SLIN16 PCM
// Greeting is played as soon as Asterisk sends its FIRST binary audio packet,
// which is the reliable signal that the call bridge is fully open.
wss.on('connection', async (ws, req) => {
    const clientIp = req.socket.remoteAddress;
    console.log(`\n📞 [Call Connected] ${clientIp}`);

    // Resolve DID from URL params, path, or headers
    let queryDid = null, queryPhone = null, pathDid = null;
    try {
        const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
        queryDid = urlObj.searchParams.get('did') || urlObj.searchParams.get('didNumber') || urlObj.searchParams.get('to');
        queryPhone = urlObj.searchParams.get('callerPhone') || urlObj.searchParams.get('from');
        const pathParts = urlObj.pathname.split('/').filter(Boolean);
        if (pathParts.length > 0 && /^\d+$/.test(pathParts[0])) pathDid = pathParts[0];
    } catch (e) {}

    const headerDid  = req.headers['x-did'] || req.headers['x-did-number'] || req.headers['did'] || req.headers['x-to'];
    const headerPhone = req.headers['x-caller-phone'] || req.headers['x-from'] || req.headers['caller-phone'];

    const FALLBACK_DID = '07127191144'; // Anand Bakery Indiranagar
    const resolvedDid   = queryDid || pathDid || headerDid || FALLBACK_DID;
    const resolvedPhone = queryPhone || headerPhone || '9999999999';
    console.log(`📡 [Connection] URL:"${req.url}" DID:${resolvedDid} Caller:${resolvedPhone}`);

    // Session state
    ws.storeId    = null;
    ws.storeName  = 'Tubulu Store';
    ws.sarvamKey  = GLOBAL_SARVAM_KEY;
    ws.lang       = 'en-IN';
    ws.callerPhone = resolvedPhone;
    ws.history    = [];
    ws.aiSpeaking = false;   // AI is playing audio → ignore incoming mic
    ws.processing = false;   // API in-flight → ignore incoming mic

    // VAD state (raw SLIN16)
    ws.audioChunks  = [];
    ws.silenceTimer = null;
    const SPEECH_THRESHOLD = 300;  // avg absolute amplitude
    const SILENCE_MS       = 1200; // 1.2s quiet → process turn

    // Greeting state — pre-synthesize in parallel with store lookup
    ws.greetingBuffer = null;  // SLIN16 PCM Buffer
    ws.greetingReady  = false;
    ws.bridgeReady    = false; // true when first binary packet arrives

    // ── Store lookup ──────────────────────────────────────────────────────────
    if (resolvedDid) {
        try {
            const r = await axios.get(`${BACKEND_URL}/integrations/pstn/lookup/${resolvedDid}`);
            if (r.data?.success) {
                const s = r.data.data;
                ws.storeId = s.storeId; ws.storeName = s.storeName;
                ws.catalogueId = s.catalogueId;
                if (s.sarvamApiKey) ws.sarvamKey = s.sarvamApiKey;
                console.log(`✅ [Store] "${ws.storeName}" (${ws.storeId})`);
            }
        } catch (e) { console.warn(`⚠️ [DID Lookup Failed] ${e.message}`); }
    }

    // ── Pre-synthesize greeting immediately (non-blocking) ───────────────────
    ws.aiSpeaking = true;
    ws.processing = true;
    const greetText = `Welcome to ${ws.storeName}! How can I help you shop today?`;
    ws.history.push({ role: 'assistant', content: greetText });
    console.log(`🤖 [Pre-synth] "${greetText}"`);

    synthesizeSpeech(greetText, ws.lang, ws.sarvamKey)
        .then(async (pcm) => {
            ws.greetingBuffer = pcm;
            ws.greetingReady  = true;
            console.log(`✅ [Greeting Ready] ${pcm ? pcm.length + ' bytes' : 'null'}`);
            // If bridge already opened while we were synthesizing, play now
            if (ws.bridgeReady && pcm && ws.readyState === WebSocket.OPEN) {
                console.log('▶️ [Playing] Bridge was ready — playing greeting now');
                await streamAudio(ws, pcm);
                ws.aiSpeaking = false;
                ws.processing = false;
            }
        })
        .catch(e => {
            console.error('[Greeting Synth Error]', e.message);
            ws.aiSpeaking = false;
            ws.processing = false;
        });

    // ── Incoming messages ─────────────────────────────────────────────────────
    ws.on('message', async (message, isBinary) => {
        const isBin = (isBinary !== undefined) ? !!isBinary : Buffer.isBuffer(message);

        // ── BINARY: raw SLIN16 audio from Asterisk ────────────────────────────
        if (isBin) {
            // First binary packet = bridge is open → play greeting
            if (!ws.bridgeReady) {
                ws.bridgeReady = true;
                console.log(`🌉 [Bridge Open] First packet: ${message.length} bytes`);
                if (ws.greetingReady && ws.greetingBuffer && ws.readyState === WebSocket.OPEN) {
                    console.log('▶️ [Playing] Greeting was ready — playing now');
                    streamAudio(ws, ws.greetingBuffer)
                        .then(() => { ws.aiSpeaking = false; ws.processing = false; })
                        .catch(e => { console.error('[Greeting Play Error]', e.message); ws.aiSpeaking = false; ws.processing = false; });
                }
                // else: synthesizeSpeech.then() above will play when ready
                return;
            }

            if (ws.aiSpeaking || ws.processing) return; // mute mic while AI speaks

            // VAD: accumulate speech, trigger on silence
            const energy = getSlin16Energy(message);
            if (energy > SPEECH_THRESHOLD) {
                ws.audioChunks.push(Buffer.from(message));
                clearTimeout(ws.silenceTimer);
                ws.silenceTimer = setTimeout(async () => {
                    if (ws.audioChunks.length === 0) return;
                    const fullAudio = Buffer.concat(ws.audioChunks);
                    ws.audioChunks = [];
                    console.log(`[VAD] ${fullAudio.length} bytes captured → STT`);
                    ws.processing = true;
                    ws.aiSpeaking = true;
                    try {
                        const transcript = await transcribeVoice(fullAudio, ws.sarvamKey);
                        if (transcript?.trim().length > 1) {
                            console.log(`👤 Customer: "${transcript.trim()}"`);
                            ws.emit('transcript', transcript.trim());
                        } else {
                            ws.processing = false;
                            ws.aiSpeaking = false;
                        }
                    } catch (err) {
                        console.error('[STT Error]', err.message);
                        ws.processing = false;
                        ws.aiSpeaking = false;
                    }
                }, SILENCE_MS);
            }
            return;
        }

        // ── TEXT/JSON: metadata from Asterisk or test scripts ─────────────────
        try {
            const data = JSON.parse(message.toString());
            // Some Asterisk setups send a JSON 'start' event before binary audio
            if (data.event === 'start') {
                if (data.callerPhone) ws.callerPhone = data.callerPhone;
                console.log(`📋 [JSON Start] ${JSON.stringify(data)}`);
            }
        } catch {
            // Plain text = test simulation
            const text = message.toString().trim();
            if (text) { console.log(`👤 [Simulated] "${text}"`); ws.emit('transcript', text); }
        }
    });

    // ── AI brain ──────────────────────────────────────────────────────────────
    ws.on('transcript', async (customerText) => {
        ws.processing = true;
        ws.aiSpeaking = true;
        try {
            const lower = customerText.toLowerCase();
            if (lower.includes('kannada')) ws.lang = 'kn-IN';
            else if (lower.includes('hindi')) ws.lang = 'hi-IN';

            // Fetch catalogue
            let catalogue = 'Amul Milk 1L: ₹85, Bread 400g: ₹60, Red Label Tea 500g: ₹210';
            try {
                if (ws.storeId) {
                    const r = await axios.get(`${BACKEND_URL}/integrations/pstn/products/${ws.storeId}`);
                    if (r.data?.data?.length > 0)
                        catalogue = r.data.data.map(p => `${p.productName}: ₹${p.price}`).join(', ');
                }
            } catch {}

            ws.history.push({ role: 'user', content: customerText });
            let aiReply = 'I can help you shop. What would you like?';
            if (ws.sarvamKey) {
                try {
                    const res = await callSarvamChat(buildSystemPrompt(ws.storeName, catalogue), ws.history, ws.sarvamKey);
                    if (res) aiReply = res;
                } catch (err) { console.error('[Chat Error]', err.response?.data || err.message); }
            }
            ws.history.push({ role: 'assistant', content: aiReply });
            console.log(`🤖 AI: "${aiReply}"`);

            // Checkout → SMS
            if (lower.includes('checkout') || lower.includes('pay') || lower.includes('confirm') || lower.includes('place order')) {
                const link = `https://tubulu.in/receipt/ord_${Math.random().toString(36).substring(2, 10).toUpperCase()}`;
                await sendCheckoutSMS(ws.callerPhone, link);
            }

            // TTS → Asterisk
            const pcm = await synthesizeSpeech(aiReply, ws.lang, ws.sarvamKey);
            if (pcm && ws.readyState === WebSocket.OPEN) await streamAudio(ws, pcm);

            if (lower.includes('checkout') || lower.includes('pay') || lower.includes('confirm'))
                setTimeout(() => { if (ws.readyState === WebSocket.OPEN) ws.close(); }, 5000);
        } catch (err) {
            console.error('[Transcript Error]', err.message);
        } finally {
            ws.aiSpeaking = false;
            ws.processing = false;
        }
    });

    ws.on('close', () => { clearTimeout(ws.silenceTimer); console.log('🔌 [Call Ended]'); });
    ws.on('error', (err) => console.error('❌ [WS Error]', err.message));
});

// ─── Start ────────────────────────────────────────────────────────────────────
server.listen(PORT, () => {
    const proto = USE_WSS ? 'wss' : 'ws';
    console.log(`\n======================================================`);
    console.log(`⚡   TUBULU VOICE-AI PSTN GATEWAY   ⚡`);
    console.log(`======================================================`);
    console.log(`WebSocket (Asterisk) : ${proto}://0.0.0.0:${PORT}`);
    console.log(`Codec                : slin16 (raw binary, 640 bytes/frame)`);
    console.log(`REST Neural Turn     : POST http://localhost:${PORT}/api/voice/neural-turn`);
    console.log(`Sarvam STT           : saarika:v2.5`);
    console.log(`Sarvam TTS           : bulbul:v2 → 16kHz SLIN16`);
    console.log(`Sarvam Chat          : sarvam-m`);
    console.log(`Backend API          : ${BACKEND_URL}`);
    console.log(`Global Sarvam Key    : ${GLOBAL_SARVAM_KEY ? '✅ Set' : '❌ NOT SET'}`);
    console.log(`======================================================\n`);
});

// FreePBX SIP WebSocket uses Twilio Media Streams protocol:
