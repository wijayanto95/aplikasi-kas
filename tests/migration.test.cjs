'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSnapshot, loadSnapshot } = require('../server/sheets.cjs');
const { GoogleAuth } = require('google-auth-library');
const { execute, READS, formatDate } = require('../server/domain.cjs');
const security = require('../server/security.cjs');

function fixture() {
    const names = ['Pengaturan', 'DataAnggota', 'TransaksiKas', 'CatatanIuran', 'Kategori'];
    const ranges = Object.fromEntries(names.map(name => [name, [['header']]]));
    ranges.Pengaturan.push(['NAMA_ORGANISASI', 'Kas Test', ''], ['NOMINAL_IURAN_DEFAULT', '20000', ''], ['TAHUN_AKTIF', '2026', '']);
    ranges.DataAnggota.push(['AGT-202601-001', "Jum'at", '0812345', 'Anggota', 'Aktif', '2026-01-01']);
    ranges.Kategori.push(['KAT-202601-001', 'Donasi', 'Pemasukan', '-'], ['KAT-202601-002', 'Iuran Anggota', 'Pemasukan', '-']);
    return createSnapshot({ sheets: names.map((title, sheetId) => ({ properties: { title, sheetId } })) }, ranges);
}
const admin = { authenticated: true };

test('snapshot memakai spreadsheets.get dan lima parameter ranges terpisah', async t => {
    const names = ['Pengaturan', 'DataAnggota', 'TransaksiKas', 'CatatanIuran', 'Kategori'];
    const variables = ['GOOGLE_SPREADSHEET_ID', 'GOOGLE_CLIENT_EMAIL', 'GOOGLE_PRIVATE_KEY'];
    const previous = variables.map(name => process.env[name]);
    for (const name of variables) process.env[name] = 'test';
    t.after(() => variables.forEach((name, i) => {
        if (previous[i] === undefined) delete process.env[name];
        else process.env[name] = previous[i];
    }));
    let calls = 0;
    t.mock.method(GoogleAuth.prototype, 'getClient', async () => ({
        request: async options => {
            calls++;
            const url = new URL(options.url);
            assert.equal(url.pathname, '/v4/spreadsheets/test');
            assert.equal(options.method, 'GET');
            assert.equal(options.retry, false);
            assert.deepEqual(url.searchParams.getAll('ranges'), names.map(name => "'" + name + "'!A:Z"));
            assert.equal(url.searchParams.get('includeGridData'), 'true');
            assert.ok(url.searchParams.get('fields').includes('userEnteredValue'));
            return {
                data: {
                    sheets: names.map((title, sheetId) => ({
                        properties: { title, sheetId },
                        data: [{
                            rowData: [
                                { values: [{ formattedValue: 'header' }] },
                                {
                                    values: [
                                        { userEnteredValue: { numberValue: 20000 }, formattedValue: 'Rp20.000' },
                                        { userEnteredValue: { stringValue: '0812345' }, formattedValue: '0812345' }
                                    ]
                                }
                            ]
                        }]
                    }))
                }
            };
        }
    }));
    const db = await loadSnapshot();
    assert.equal(calls, 1);
    assert.deepEqual(db.getSheetByName('Pengaturan').getRange(2, 1, 1, 2).getDisplayValues(), [['20000', '0812345']]);
});

test('semua endpoint baca kompatibel dengan snapshot tanpa runtime GAS', () => {
    for (const action of READS) assert.doesNotThrow(() => execute(fixture(), action, {}), action);
});
test('mutasi tanpa sesi ditolak', () => {
    assert.throws(() => execute(fixture(), 'saveAnggota', { nama: 'Test' }), /Sesi/);
});
test('pembayaran multi-bulan satu batch dan anti-duplikat', () => {
    const db = fixture();
    const payload = { idAnggota: 'AGT-202601-001', bulanList: ['2026-01', '2026-02'], nominalPerBulan: 20000, tanggalBayar: '2026-01-03' };
    const result = execute(db, 'savePembayaranIuran', payload, admin);
    assert.equal(result.totalNominal, 40000);
    assert.equal(db.getSheetByName('TransaksiKas').getLastRow(), 2);
    assert.equal(db.getSheetByName('CatatanIuran').getLastRow(), 3);
    assert.throws(() => execute(db, 'savePembayaranIuran', payload, admin), /sudah tercatat/);
    const removed = execute(db, 'deleteTransaksiKas', { idTransaksi: result.idKas }, admin);
    assert.equal(removed.removedIuranCount, 2);
    assert.equal(db.getSheetByName('CatatanIuran').getLastRow(), 1);
});
test('nominal, filter, pagination, dan string formula aman', () => {
    const db = fixture();
    execute(db, 'saveTransaksiKas', { jenis: 'Masuk', kategori: 'Donasi', nominal: 10000, keterangan: '=1+1', tanggal: '2026-01-02' }, admin);
    const list = execute(db, 'getKasList', { search: 'donasi', limit: 1 });
    assert.equal(list.total, 1);
    assert.equal(list.saldoAll, 10000);
    assert.equal(list.items[0].keterangan, "'=1+1");
    assert.ok(db.requests.every(r => !r.updateCells || r.updateCells.rows.every(row => row.values.every(cell => !cell.userEnteredValue.formulaValue))));
});
test('kategori sistem tidak dapat dihapus', () => {
    assert.throws(() => execute(fixture(), 'deleteKategori', { idKategori: 'KAT-202601-002' }, admin), /tidak boleh dihapus/);
});
test('ID memakai MAX+1, bukan jumlah baris', () => {
    const db = fixture();
    const ym = formatDate(new Date(), 'Asia/Jakarta', 'yyyyMM');
    db.getSheetByName('DataAnggota').appendRow(['AGT-' + ym + '-009', 'Sembilan', '', '', 'Aktif', '2026-01-01']);
    const result = execute(db, 'saveAnggota', { nama: 'Berikutnya' }, admin);
    assert.equal(result.item.id, 'AGT-' + ym + '-010');
});
test('tanggal WIB tidak bergeser saat melewati UTC tengah malam', () => {
    assert.equal(formatDate(new Date('2026-01-01T18:30:00Z'), 'Asia/Jakarta', 'yyyy-MM-dd HH:mm:ss'), '2026-01-02 01:30:00');
});
test('PIN memakai scrypt dengan salt unik', () => {
    const first = security.hashPin('12345678');
    assert.notEqual(first, security.hashPin('12345678'));
    assert.equal(security.checkPin('12345678', first), true);
    assert.equal(security.checkPin('00000000', first), false);
});
test('gate persisten menolak konkurensi dan tetap tertutup jika hasil tidak pasti', async () => {
    process.env.GOOGLE_SPREADSHEET_ID = 'test';
    process.env.UPSTASH_REDIS_REST_URL = 'https://redis.invalid';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'test';
    const original = global.fetch;
    let owner = null;
    global.fetch = async (url, options) => {
        const cmd = JSON.parse(options.body);
        let result;
        if (cmd[0] === 'SET') { result = owner ? null : 'OK'; if (result) owner = cmd[2]; }
        else if (cmd[0] === 'EVAL') { result = owner === cmd[4] ? 1 : 0; if (result) owner = null; }
        return { ok: true, json: async () => ({ result }) };
    };
    try {
        await security.withWriteGate(async () => {
            await assert.rejects(security.withWriteGate(async () => { }), /terkunci/);
        });
        assert.equal(owner, null);
        await assert.rejects(security.withWriteGate(async uncertain => { uncertain(); throw new Error('timeout'); }), /timeout/);
        assert.ok(owner);
        await assert.rejects(security.withWriteGate(async () => { }), /terkunci/);
    } finally { global.fetch = original; }
});
