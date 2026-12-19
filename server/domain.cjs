'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'code.gs'), 'utf8');
const READS = ['getAppBootstrap', 'getDashboardSummary', 'getAnggotaList', 'getActiveAnggotaOptions', 'getKasList', 'getIuranMatrix', 'getKategoriList', 'getLaporanRentang', 'getLaporanRekapitulasi'];
const WRITES = ['savePengaturan', 'saveAnggota', 'saveTransaksiKas', 'deleteTransaksiKas', 'savePembayaranIuran', 'saveKategori', 'deleteKategori'];

function formatDate(date, zone, pattern) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(date).map(p => [p.type, p.value]));
    return pattern.replace(/yyyy|MM|dd|HH|mm|ss/g, token => parts[{ yyyy: 'year', MM: 'month', dd: 'day', HH: 'hour', mm: 'minute', ss: 'second' }[token]]);
}

// Trusted, version-controlled domain functions run on a per-request snapshot.
// No GAS service or remotely supplied source is executed.
function execute(snapshot, action, payload, { authenticated = false, hasPin = true } = {}) {
    if (![...READS, ...WRITES].includes(action)) throw new Error('Operasi tidak tersedia.');
    const context = vm.createContext({
        SpreadsheetApp: { getActiveSpreadsheet: () => snapshot, flush() { } },
        Utilities: { formatDate },
        LockService: { getScriptLock: () => ({ waitLock() { }, releaseLock() { } }) }
    }, { codeGeneration: { strings: false, wasm: false } });
    vm.runInContext(source, context, { timeout: 1000 });
    context.ensureDatabaseInitialized_ = () => { };
    context.hasBendaharaPin_ = () => hasPin;
    context.assertValidPin_ = () => { if (!authenticated) throw new Error('Sesi Bendahara diperlukan.'); };
    // Reject impossible calendar dates and unsafe amounts before inherited domain logic.
    if (WRITES.includes(action) && payload) {
        for (const field of ['tanggal', 'tanggalBayar', 'tanggalGabung']) {
            const value = payload[field];
            if (value && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) !== value)) {
                throw new Error('Tanggal tidak valid.');
            }
        }
        for (const field of ['nominal', 'nominalPerBulan', 'nominalIuranDefault']) {
            if (payload[field] !== undefined && (!Number.isSafeInteger(payload[field]) || payload[field] <= 0 || payload[field] > 1000000000000)) {
                throw new Error('Nominal harus bilangan bulat positif maksimal Rp 1 triliun.');
            }
        }
        if (action === 'savePembayaranIuran') {
            if (!Array.isArray(payload.bulanList) || payload.bulanList.length > 12) throw new Error('Maksimal 12 bulan per pembayaran.');
            const member = context.readAllDataRows_(context.DB_TABS.ANGGOTA).find(row => row[0] === payload.idAnggota);
            if (!member || member[4] !== 'Aktif') throw new Error('Anggota harus aktif untuk menerima pembayaran baru.');
        }
        if (action === 'saveTransaksiKas') {
            const expected = payload.jenis === 'Masuk' ? 'Pemasukan' : 'Pengeluaran';
            const categories = context.readAllDataRows_(context.DB_TABS.KATEGORI);
            if (!categories.some(row => row[1] === payload.kategori && row[2] === expected)) throw new Error('Kategori tidak sesuai jenis transaksi.');
        }
        if (action === 'saveKategori' && payload.isEdit) {
            const existing = context.readAllDataRows_(context.DB_TABS.KATEGORI).find(row => row[0] === payload.id);
            if (existing && existing[2] !== payload.tipe) {
                const jenis = existing[2] === 'Pemasukan' ? 'Masuk' : 'Keluar';
                if (context.readAllDataRows_(context.DB_TABS.KAS).some(row => row[2] === jenis && row[3] === existing[1])) throw new Error('Tipe kategori yang sudah digunakan tidak dapat diubah.');
            }
        }
    }
    context.input = payload;
    context.action = action;
    const result = vm.runInContext('this[action](input)', context, { timeout: 3000 });
    return JSON.parse(JSON.stringify(result));
}

module.exports = { execute, READS, WRITES, formatDate };
