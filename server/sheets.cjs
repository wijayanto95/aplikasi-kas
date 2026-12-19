'use strict';

const { GoogleAuth } = require('google-auth-library');
const TABS = { Pengaturan: 3, DataAnggota: 6, TransaksiKas: 8, CatatanIuran: 8, Kategori: 4 };

function required(name) {
    const value = process.env[name];
    if (!value) throw new Error('Konfigurasi server belum lengkap: ' + name);
    return value;
}

async function sheetsRequest(path, method = 'GET', body) {
    const auth = new GoogleAuth({
        credentials: {
            client_email: required('GOOGLE_CLIENT_EMAIL'),
            private_key: required('GOOGLE_PRIVATE_KEY').replace(/\\n/g, '\n')
        },
        scopes: ['https://www.googleapis.com/auth/spreadsheets']
    });
    const client = await auth.getClient();
    const response = await client.request({
        url: 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(required('GOOGLE_SPREADSHEET_ID')) + path,
        method, data: body, timeout: 20000, retry: false
    });
    return response.data;
}

function createSnapshot(metadata, ranges) {
    const requests = [];
    const sheets = {};
    for (const [name, width] of Object.entries(TABS)) {
        const info = metadata.sheets.find(s => s.properties.title === name);
        if (!info) throw new Error('Tab ' + name + ' tidak ditemukan. Gunakan salinan spreadsheet lama yang lengkap.');
        const values = (ranges[name] || []).map(row => Array.from({ length: Math.max(width, row.length) }, (_, i) => row[i] ?? ''));
        if (!values.length) throw new Error('Header tab ' + name + ' belum tersedia.');
        const sheetId = info.properties.sheetId;
        const sheet = {
            getLastRow: () => values.length,
            getLastColumn: () => Math.max(width, ...values.map(r => r.length)),
            getRange(row, column, height = 1, length = 1) {
                const range = {
                    getDisplayValues: () => Array.from({ length: height }, (_, y) => Array.from({ length }, (_, x) => String(values[row - 1 + y]?.[column - 1 + x] ?? ''))),
                    getDisplayValue: () => range.getDisplayValues()[0][0],
                    setNumberFormat: () => range,
                    setValue: value => range.setValues([[value]]),
                    setValues(data) {
                        data.forEach((cells, y) => cells.forEach((value, x) => {
                            if (!values[row - 1 + y]) values[row - 1 + y] = [];
                            values[row - 1 + y][column - 1 + x] = value;
                        }));
                        requests.push({
                            updateCells: {
                                start: { sheetId, rowIndex: row - 1, columnIndex: column - 1 },
                                rows: data.map(cells => ({ values: cells.map(value => ({ userEnteredValue: typeof value === 'number' ? { numberValue: value } : { stringValue: String(value ?? '') } })) })),
                                fields: 'userEnteredValue'
                            }
                        });
                        return range;
                    }
                };
                return range;
            },
            appendRow(row) { sheet.getRange(values.length + 1, 1, 1, row.length).setValues([row]); },
            deleteRow(row) {
                values.splice(row - 1, 1);
                requests.push({ deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: row - 1, endIndex: row } } });
            }
        };
        sheets[name] = sheet;
    }
    return { requests, getSheetByName: name => Object.hasOwn(sheets, name) ? sheets[name] : null };
}

async function loadSnapshot() {
    const names = Object.keys(TABS);
    const query = new URLSearchParams({
        includeGridData: 'true',
        fields: 'sheets(properties(sheetId,title),data(rowData(values(formattedValue,userEnteredValue))))'
    });
    for (const name of names) query.append('ranges', "'" + name + "'!A:Z");
    const batch = await sheetsRequest('?' + query.toString());
    const metadata = { sheets: batch.sheets || [] };
    const ranges = Object.fromEntries(names.map(name => {
        const tab = metadata.sheets.find(sheet => sheet.properties.title === name);
        const rowData = tab?.data?.[0]?.rowData || [];
        const width = TABS[name];
        const values = rowData.map(row => Array.from({ length: width }, (_, i) => {
            const cell = row.values?.[i];
            const entered = cell?.userEnteredValue;
            // Read number cells as raw integer strings (not locale-formatted currency).
            if (entered?.numberValue !== undefined) return String(entered.numberValue);
            return cell?.formattedValue ?? '';
        }));
        while (values.length && values[values.length - 1].every(value => value === '')) values.pop();
        return [name, values];
    }));
    return createSnapshot(metadata, ranges);
}

async function commit(snapshot) {
    if (snapshot.requests.length) await sheetsRequest(':batchUpdate', 'POST', { requests: snapshot.requests });
}

module.exports = { loadSnapshot, commit, createSnapshot, required };
