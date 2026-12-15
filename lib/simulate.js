"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerSimulation = registerSimulation;
const flow_1 = require("./flow");
const sessions_1 = require("./sessions");
function registerSimulation(app, storage, emit, log) {
    // Fake events so you can test voices without being live.
    app.post('/api/simulate', (req, res) => {
        const names = ['Ada', 'Tunde 🔥', 'Maria_92', 'xX_Sam_Xx', 'Chidi', 'Lena', 'user68465466'];
        const user = req.body.user ? String(req.body.user).slice(0, 60) : names[Math.floor(Math.random() * names.length)];
        const kind = req.body.kind;
        const platform = req.body.platform === 'youtube' ? 'youtube' : 'tiktok';
        const owner = (0, sessions_1.ownerToken)(req.body.owner);
        const receivedAt = Date.now();
        const send = (kind, user, extra) => emit(platform, kind, user, { ...extra, receivedAt, simulated: true, owner });
        const flow = new flow_1.EventFlow({ emit: send, log, opts: () => ({ ...storage.burstSettings(), host: storage.config.tiktokUsername }) });
        // These go through the same waiting rules as a real live (lib/flow.js), so you hear the real delays.
        const simName = String(req.body.user || '').slice(0, 60) || 'Ada'; // body.user lets a test send a fancy-font name
        const simUser = { nickname: simName, userId: 'sim-' + simName, uniqueId: simName.toLowerCase() };
        const nameOf = () => simName;
        if (platform === 'tiktok' && kind === 'gift-chat') {
            // A fan sends a gift and, a moment later, a comment. The gift must be thanked first, then the comment read.
            flow.gift({ user: simUser, giftId: '5655', gift: { name: 'Rose', type: 0, diamondCount: 1 }, repeatCount: 3, repeatEnd: 0 }, nameOf);
            setTimeout(() => flow.chat({ user: simUser }, nameOf, String(req.body.text || 'Love what you are doing, coach!').slice(0, 200)), 400);
            return res.json({ ok: true });
        }
        if (kind === 'gift-streak') {
            // Acts like a real fan tapping Rose three times. noEnd: TikTok never sends the end signal.
            const gift = (n, end) => ({ user: simUser, giftId: '5655', gift: { name: String(req.body.giftName || 'Rose'), type: 1, diamondCount: 1 }, repeatCount: n, repeatEnd: end ? 1 : 0 });
            [1, 2, 3].forEach((n, i) => setTimeout(() => flow.gift(gift(n, false), nameOf), i * 600));
            if (!req.body.noEnd)
                setTimeout(() => flow.gift(gift(3, true), nameOf), 1200 + 3000);
            return res.json({ ok: true });
        }
        if (platform === 'tiktok' && (kind === 'share' || kind === 'powershare')) {
            // A power share: the fan holds the host's face and taps Send on a long list of followers.
            const n = kind === 'powershare' ? Math.min(200, Math.max(1, Number(req.body.count) || 14)) : 1;
            for (let i = 0; i < n; i++)
                setTimeout(() => flow.share({ user: simUser }, nameOf), i * 120);
            return res.json({ ok: true });
        }
        if (platform === 'tiktok' && kind === 'rush') {
            // One fan sends a 1-diamond gift to the host and to several guests in the boxes, a quarter of a second apart.
            const guests = ['Maria', 'Chidi', 'Lena', 'Tunde', 'Sam', 'Zoe', 'Kemi', 'Leo', 'Ife'].slice(0, Math.min(9, Math.max(1, Number(req.body.recipients) || 4) - 1));
            const to = [null, ...guests.map((g) => ({ nickname: g, userId: 'sim-' + g.toLowerCase(), uniqueId: g.toLowerCase() }))];
            to.forEach((t, i) => setTimeout(() => flow.gift({ user: simUser, giftId: '5655', gift: { name: 'Rose', type: 0, diamondCount: 1 }, repeatCount: 1, repeatEnd: 0, ...(t ? { toUser: t } : {}) }, nameOf), i * 250));
            return res.json({ ok: true });
        }
        const total = Number(req.body.total) || 0; // the Test button on a big-gift tier asks for a gift worth exactly this much
        const gifts = platform === 'youtube'
            ? { giftName: `a £${total || 5}.00 Super Chat`, count: 1, total: total || 5 }
            : { giftName: String(req.body.giftName || 'Rose').slice(0, 60), count: total || 5, diamonds: 1, total: total || 5 };
        const extra = kind === 'gift' ? gifts
            : kind === 'chat' ? { text: String(req.body.text || 'Hello coach, great stream!').slice(0, 200) }
                : kind === 'like' ? { count: 15 } : {};
        send(kind, kind === 'subscribe' ? '' : user, kind === 'subscribe' ? { count: 1 } : extra); // subscribers have no name
        res.json({ ok: true });
    });
}
