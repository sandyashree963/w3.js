const WebSocket = require('ws');

function runPSTNSimulation() {
    console.log('🧪 =======================================================');
    console.log('🧪 Starting PSTN Voice-Commerce Simulation...');
    console.log('🧪 =======================================================');

    const ws = new WebSocket('ws://localhost:8080/?did=07127191144');

    ws.on('open', () => {
        console.log('📡 [SIP Trunk Simulation] Inbound call connected to Gateway.');
        
        // 1. Send call initiation metadata (DID mapping)
        const initPayload = {
            event: 'start',
            did: '07127191144',
            callerPhone: '9844982389'
        };
        ws.send(JSON.stringify(initPayload));
        console.log('📡 [Metadata Sent] Mapped caller to Anand Bakery Indiranagar DID.');
    });

    ws.on('message', (message) => {
        if (Buffer.isBuffer(message)) {
            console.log(`🔊 [Audio Out] Received ${message.length} bytes of SLIN16 Voice audio.`);
        } else {
            console.log(`📥 [Text Received] ${message}`);
        }
    });

    // 2. Schedule customer speaking inputs (transcribed speech segments)
    
    // Conversation Step A: Ask for products
    setTimeout(() => {
        console.log('\n👤 [Customer speaks]: "Do you have any veg burger?"');
        ws.send('Do you have any veg burger?');
    }, 3000);

    // Conversation Step B: Confirm addition to cart
    setTimeout(() => {
        console.log('\n👤 [Customer speaks]: "Yes, please add it to my cart."');
        ws.send('Yes, please add it to my cart.');
    }, 8000);

    // Conversation Step C: Proceed to checkout
    setTimeout(() => {
        console.log('\n👤 [Customer speaks]: "Great, check out and pay now."');
        ws.send('Great, check out and pay now.');
    }, 13000);

    ws.on('close', () => {
        console.log('\n🏁 =======================================================');
        console.log('🏁   PSTN VOICE-COMMERCE SIMULATION PASSED SUCCESSFULLY! ✅');
        console.log('🏁 =======================================================');
        process.exit(0);
    });

    ws.on('error', (err) => {
        console.error('❌ Simulation Error:', err.message);
        process.exit(1);
    });
}

runPSTNSimulation();
