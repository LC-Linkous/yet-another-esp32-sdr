// The Recordings tab: what a file holds by its name, names that never collide,
// the folder's states against a stand-in for the browser, and the list.
//   node tests/recordings_test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { holds, holdsFromHead, HOLDS_TEXT, isRecording, freeName, fmtSize, recordingsFolder } from '../web/js/record/folder.js';
import { listRows, trimSession, noteMeta, SESSION_LIMIT } from '../web/js/ui/recordings.js';

// ---- what a file holds: the rule in "What to keep private", applied to the names the page gives ----
for (const n of ['ya-esp32-sdr-2026-12-29-19-29-50.sigmf', 'x.sigmf-meta', 'x.sigmf-data', 'ya-esp32-sdr-2026-12-29-19-29-50.pcap', 'ya-esp32-sdr-2026-12-29-19-29-50.json', 'ya-esp32-sdr-selftest-recordings-c5-2026.tar', 'ya-esp32-sdr-burst-12-ble.sigmf', 'ya-esp32-sdr-packet-adv_ind-3.json', 'ya-esp32-sdr-sniffer-frames-esp32c5-1.txt', 'ya-esp32-sdr-device-real-2026-12-29-10-00-00.json', 'ya-esp32-sdr-console-20261229-1010.txt', 'espsdr-web-2026-12-01-10-00-00.json'])
  assert.equal(holds(n), 'addresses', n);
for (const n of ['ya-esp32-sdr-session-2026-12-29.json', 'ya-esp32-sdr-collection-60s-2026.json', 'ya-esp32-sdr-boards-2026.json', 'ya-esp32-sdr-board-comparison-1.json', 'ya-esp32-sdr-measurement-1.json', 'ya-esp32-sdr-survey-2400-2500-2026.csv', 'ya-esp32-sdr-baseline-c5.json', 'ya-esp32-sdr-hardware-check-c5-a-1.json', 'ya-esp32-sdr-firmware-diagnostics-esp32c5-1.json', 'ya-esp32-sdr-diag-2026.json', 'ya-esp32-sdr-selftest-c5-2026.json', 'ya-esp32-sdr-sniffer-summary-esp32c5-1.json', 'ya-esp32-sdr-markers-2026.csv', 'ya-esp32-sdr-spectrum-2026.png', 'ya-esp32-sdr-settings.json', 'ya-esp32-sdr-device-2026-12-29-10-00-00.json'])
  assert.equal(holds(n), 'safe', n);
assert.equal(holds('ya-esp32-sdr-log-20261229.jsonl'), 'depends'); assert.equal(holds('notes.txt'), 'unknown'); assert.equal(holds('ya-esp32-sdr-something-new.json'), 'unknown', 'a name this list does not know is not called safe');
assert.equal(holds(''), 'unknown'); assert.equal(holds(undefined), 'unknown');
assert.equal(holdsFromHead('{"format":1,"addresses":"stand-ins","note":"…"}'), 'safe'); assert.equal(holdsFromHead('{"addresses":"real"}'), 'addresses'); assert.equal(holdsFromHead('garbage'), 'unknown');
for (const k of ['addresses', 'safe', 'depends', 'unknown']) assert.ok(HOLDS_TEXT[k]);
assert.ok(isRecording('a.sigmf') && isRecording('A.SIGMF') && !isRecording('a.sigmf-meta') && !isRecording('a.json'));
// the device report's own name carries "real" exactly when its addresses are real
assert.ok(readFileSync(new URL('../web/js/app.js', import.meta.url), 'utf8').includes("deviceReport.addresses === 'real' ? 'real-' : ''"));

// ---- names ----
assert.equal(freeName('a.sigmf', []), 'a.sigmf'); assert.equal(freeName('a.sigmf', ['a.sigmf']), 'a-2.sigmf'); assert.equal(freeName('a.sigmf', ['A.SIGMF', 'a-2.sigmf']), 'a-3.sigmf'); assert.equal(freeName('noext', ['noext']), 'noext-2');
assert.equal(fmtSize(12), '12 B'); assert.equal(fmtSize(2048), '2 kB'); assert.equal(fmtSize(3.26e6), '3.3 MB');

// ---- the list ----
{
  const rows = listRows([{ name: 'b.sigmf', size: 10, modified: 2 }, { name: 'ya-esp32-sdr-log-1.jsonl', size: 5, modified: 1, holds: 'safe' }], [{ name: 'c.sigmf', bytes: new Uint8Array(7), when: 3 }]);
  assert.deepEqual(rows.map(r => [r.name, r.where, r.holds, r.replay, r.size]), [['b.sigmf', 'folder', 'addresses', true, 10], ['ya-esp32-sdr-log-1.jsonl', 'folder', 'safe', false, 5], ['c.sigmf', 'tab', 'addresses', true, 7]]);
  const kept = [1, 2, 3].map(i => ({ name: 'r' + i, bytes: new Uint8Array(100), when: i }));
  assert.deepEqual(trimSession(kept, 250), ['r1']); assert.deepEqual(kept.map(s => s.name), ['r2', 'r3']);
  const one = [{ name: 'big', bytes: new Uint8Array(500), when: 1 }]; assert.deepEqual(trimSession(one, 100), [], 'the newest is never dropped'); assert.ok(SESSION_LIMIT >= 100e6);
  assert.deepEqual(noteMeta('  kitchen  '), { 'espsdr:note': 'kitchen' }); assert.deepEqual(noteMeta(''), {}); assert.equal(noteMeta('x'.repeat(500))['espsdr:note'].length, 200);
}

// ---- the folder, against a stand-in for the browser ----
function fakeDir(name, { permission = 'granted', onAsk = () => 'granted' } = {}) {
  const files = new Map(); let perm = permission;
  return { name, kind: 'directory', files,
    async queryPermission() { return perm; }, async requestPermission() { perm = onAsk(); return perm; },
    async *entries() { for (const [n, f] of files) yield [n, { kind: f.kind || 'file', getFile: async () => ({ size: f.bytes.length, lastModified: f.modified, arrayBuffer: async () => f.bytes.buffer, slice: (a, b) => ({ arrayBuffer: async () => f.bytes.slice(a, b).buffer }) }) }]; },
    async getFileHandle(n, opt = {}) { if (!files.has(n)) { if (!opt.create) throw new Error('not found'); files.set(n, { bytes: new Uint8Array(0), modified: files.size + 1 }); } const f = files.get(n);
      return { getFile: async () => ({ size: f.bytes.length, lastModified: f.modified, arrayBuffer: async () => f.bytes.buffer, slice: (a, b) => ({ arrayBuffer: async () => f.bytes.slice(a, b).buffer }) }), createWritable: async () => ({ write: async b => { f.bytes = new Uint8Array(b); }, close: async () => {} }) }; } };
}
{
  assert.equal(recordingsFolder({}).state, 'unsupported');
  const none = recordingsFolder({}); assert.equal(await none.choose(), 'unsupported'); assert.deepEqual(await none.list(), []); await assert.rejects(none.write('a', new Uint8Array(1)));
  const dir = fakeDir('rec');
  const folder = recordingsFolder({ showDirectoryPicker: async () => dir });
  assert.equal(folder.state, 'none'); assert.equal(await folder.restore(), 'none');
  assert.equal(await folder.choose(), 'ready'); assert.equal(folder.name, 'rec');
  assert.equal(await folder.write('a.sigmf', new Uint8Array([1, 2, 3])), 'a.sigmf');
  assert.equal(await folder.write('a.sigmf', new Uint8Array([9])), 'a-2.sigmf', 'never writes over a file');
  dir.files.set('inner', { kind: 'directory', bytes: new Uint8Array(0), modified: 9 });
  const list = await folder.list();
  assert.deepEqual(list.map(f => [f.name, f.size]), [['a-2.sigmf', 1], ['a.sigmf', 3]], 'newest first, folders left out');
  assert.deepEqual([...await folder.read('a.sigmf')], [1, 2, 3]); assert.deepEqual([...await folder.read('a.sigmf', 2)], [1, 2]);
  await folder.forget(); assert.equal(folder.state, 'none'); assert.equal(folder.name, ''); assert.equal(dir.files.size, 3, 'the files are not touched');
  // the user closes the dialog: nothing changes, nothing thrown
  const closed = recordingsFolder({ showDirectoryPicker: async () => { const e = new Error('closed'); e.name = 'AbortError'; throw e; } });
  assert.equal(await closed.choose(), 'none');
  // the user refuses write access
  const refused = recordingsFolder({ showDirectoryPicker: async () => fakeDir('x', { permission: 'prompt', onAsk: () => 'denied' }) });
  assert.equal(await refused.choose(), 'none');
}
// ---- the page has the controls the tab uses, and the recorder hands a stopped recording over ----
{
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  for (const id of ['recFolderState', 'recFolderPick', 'recFolderAllow', 'recFolderForget', 'recFolderRefresh', 'recAutoSave', 'recNote', 'recList', 'recListBody', 'recListEmpty']) assert.ok(html.includes(`id="${id}"`), id);
  const rec = readFileSync(new URL('../web/js/ui/recorder.js', import.meta.url), 'utf8');
  assert.ok(rec.includes('onStopped(() => recorder.toArchive(null, extraMeta()))') && rec.includes('recorder.toArchive(null, extraMeta())'), 'the note goes into saved and downloaded recordings alike');
}
console.log('recordings ok: file labels, free names, the folder (choose, write without overwriting, list, read, forget, refusals), the list and the note');
