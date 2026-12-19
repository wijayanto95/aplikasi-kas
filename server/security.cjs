'use strict';

const { randomBytes, scryptSync, timingSafeEqual, createHash } = require('node:crypto');
const { required } = require('./sheets.cjs');
const namespace = () => 'kasmuda:' + required('GOOGLE_SPREADSHEET_ID') + ':';

async function redis(...command) {
    const response = await fetch(required('UPSTASH_REDIS_REST_URL'), {
        method: 'POST', headers: { Authorization: 'Bearer ' + required('UPSTASH_REDIS_REST_TOKEN'), 'Content-Type': 'application/json' },
        body: JSON.stringify(command), signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error('Layanan sesi tidak tersedia.');
    const data = await response.json();
    if (data.error) throw new Error('Layanan sesi menolak operasi.');
    return data.result;
}
const key = value => namespace() + value;
const digest = value => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('hex');
function hashPin(pin) {
    if (!/^\d{4,8}$/.test(String(pin))) throw new Error('PIN harus 4–8 digit angka.');
    const salt = randomBytes(16).toString('hex');
    return salt + ':' + scryptSync(String(pin), salt, 64).toString('hex');
}
function checkPin(pin, saved) {
    if (!/^\d{4,8}$/.test(String(pin)) || !saved) return false;
    const [salt, hash] = saved.split(':');
    const expected = Buffer.from(hash || '', 'hex');
    const actual = scryptSync(String(pin), salt, 64);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
}
async function rateLimit(req) {
    // Global limit also prevents bypass through spoofed or rotating addresses.
    const bucket = Math.floor(Date.now() / 900000);
    for (const scope of ['global', 'ip:' + digest(String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown'))]) {
        const count = await redis('EVAL', "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],1800) end; return n", 1, key('login:' + scope + ':' + bucket));
        if (count > (scope === 'global' ? 30 : 8)) throw Object.assign(new Error('Terlalu banyak percobaan. Tunggu 15 menit.'), { status: 429 });
    }
}
async function getSession(req) {
    const raw = /(?:^|;\s*)__Host-kasmuda=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
    if (!raw) return null;
    const saved = await redis('GET', key('session:' + digest(raw)));
    if (!saved) return null;
    const session = JSON.parse(saved);
    if (session.version !== await redis('GET', key('pin'))) return null;
    return { ...session, raw };
}
async function issueSession(res, version) {
    const raw = token();
    await redis('SET', key('session:' + digest(raw)), JSON.stringify({ version }), 'EX', 14400);
    res.setHeader('Set-Cookie', '__Host-kasmuda=' + raw + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=14400');
}
async function logout(req, res) {
    const session = await getSession(req);
    if (session) await redis('DEL', key('session:' + digest(session.raw)));
    res.setHeader('Set-Cookie', '__Host-kasmuda=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0');
}

// Deliberately no TTL: an expired lease cannot fence a delayed Sheets request.
// On timeout/crash the durable gate stays closed until an operator reconciles it.
async function withWriteGate(operation) {
    const owner = token();
    const lockKey = key('writegate');
    if (!await redis('SET', lockKey, owner, 'NX')) throw Object.assign(new Error('Penulisan terkunci oleh proses lain atau operasi yang perlu diperiksa pengelola.'), { status: 409 });
    let uncertain = false;
    try {
        return await operation(() => { uncertain = true; }, () => { uncertain = false; });
    } finally {
        if (!uncertain) await redis('EVAL', "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0", 1, lockKey, owner);
    }
}
module.exports = { redis, key, digest, hashPin, checkPin, rateLimit, getSession, issueSession, logout, withWriteGate, token };
