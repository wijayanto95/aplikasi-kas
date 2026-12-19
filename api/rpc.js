'use strict';

const { loadSnapshot, commit, required } = require('../server/sheets.cjs');
const { execute, READS, WRITES } = require('../server/domain.cjs');
const security = require('../server/security.cjs');

module.exports = async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
        if (req.method !== 'POST') return res.status(405).json({ error: 'Gunakan POST.' });
        const origin = required('APP_ORIGIN');
        if (req.headers.origin !== origin || req.headers['sec-fetch-site'] === 'cross-site') return res.status(403).json({ error: 'Asal permintaan ditolak.' });
        if (!String(req.headers['content-type']).startsWith('application/json')) return res.status(415).json({ error: 'Gunakan JSON.' });
        const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
        if (!body || Buffer.byteLength(JSON.stringify(body)) > 32768) return res.status(400).json({ error: 'Permintaan tidak valid atau terlalu besar.' });
        const { action, payload, requestId } = body;
        const authActions = ['setupInitialPin', 'verifyBendaharaPin', 'changeBendaharaPin'];
        if (![...READS, ...WRITES, ...authActions, 'logout'].includes(action)) return res.status(404).json({ error: 'Operasi tidak tersedia.' });
        if (authActions.includes(action)) await security.rateLimit(req);
        const session = await security.getSession(req);
        const pinKey = security.key('pin');
        if (action === 'logout') {
            await security.logout(req, res);
            return res.json({ ok: true });
        }
        if (authActions.includes(action)) {
            let saved = await security.redis('GET', pinKey);
            if (action === 'verifyBendaharaPin') {
                if (!security.checkPin(payload, saved)) return res.status(401).json({ error: 'PIN Bendahara salah atau belum diatur.' });
            } else {
                await security.withWriteGate(async () => {
                    saved = await security.redis('GET', pinKey);
                    if (action === 'setupInitialPin') {
                        if (saved) throw new Error('PIN sudah diatur. Silakan login.');
                        if (!payload || payload.setupToken !== required('INITIAL_SETUP_TOKEN')) throw Object.assign(new Error('Kode pemasangan tidak sesuai.'), { status: 403 });
                        saved = security.hashPin(payload.pin);
                        await security.redis('SET', pinKey, saved, 'NX');
                    } else {
                        if (!session || session.version !== saved) throw Object.assign(new Error('Silakan login kembali.'), { status: 401 });
                        if (!security.checkPin(payload?.oldPin, saved)) throw new Error('PIN lama salah.');
                        saved = security.hashPin(payload.newPin);
                        await security.redis('SET', pinKey, saved);
                    }
                });
            }
            await security.issueSession(res, saved);
            return res.json({ ok: true, message: action === 'changeBendaharaPin' ? 'PIN berhasil diganti; sesi lain dinonaktifkan.' : 'Mode Bendahara aktif.' });
        }
        if (WRITES.includes(action)) {
            if (!session) return res.status(401).json({ error: 'Sesi berakhir. Silakan masuk kembali.' });
            if (process.env.ENABLE_WRITES !== 'true') return res.status(503).json({ error: 'Mode baca saja. Penulisan belum diaktifkan pengelola.' });
            if (!/^[a-f0-9-]{36}$/.test(String(requestId))) return res.status(400).json({ error: 'Identitas permintaan wajib disertakan.' });
            const opKey = security.key('operation:' + requestId);
            const fingerprint = security.digest(JSON.stringify({ action, payload }));
            const replay = async () => {
                const raw = await security.redis('GET', opKey);
                if (!raw) return null;
                const operation = JSON.parse(raw);
                if (operation.fingerprint !== fingerprint) throw new Error('Identitas permintaan sudah dipakai untuk data berbeda.');
                if (!operation.result) throw Object.assign(new Error('Hasil operasi belum pasti. Jangan catat ulang; minta pengelola memeriksa ID ' + requestId), { status: 409 });
                return operation.result;
            };
            const previous = await replay();
            if (previous) return res.json(previous);
            const result = await security.withWriteGate(async (uncertain, confirmed) => {
                const previousInsideGate = await replay();
                if (previousInsideGate) return previousInsideGate;
                if (session.version !== await security.redis('GET', pinKey)) throw Object.assign(new Error('Silakan login kembali.'), { status: 401 });
                const snapshot = await loadSnapshot();
                const output = execute(snapshot, action, payload, { authenticated: true });
                // Preserve the exact batch for manual reconciliation; never retry an uncertain batch.
                await security.redis('SET', opKey, JSON.stringify({ fingerprint, state: 'pending', requests: snapshot.requests, resultPreview: output }));
                uncertain();
                await commit(snapshot);
                await security.redis('SET', opKey, JSON.stringify({ fingerprint, state: 'completed', result: output }));
                confirmed();
                return output;
            });
            return res.json(result);
        }
        const snapshot = await loadSnapshot();
        const result = execute(snapshot, action, payload, { hasPin: Boolean(await security.redis('GET', pinKey)) });
        if (action === 'getAppBootstrap') result.isBendahara = Boolean(session);
        return res.json(result);
    } catch (error) {
        const status = error.status || (error.response ? 503 : 400);
        // Do not expose provider responses, private keys, tokens, or stack traces.
        return res.status(status).json({ error: error.response ? 'Google Sheets tidak tersedia. Jika sedang menyimpan, hasil belum pasti; hubungi pengelola sebelum mengulang.' : error.message || 'Operasi gagal.' });
    }
};
