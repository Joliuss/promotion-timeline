// Data layer for the public site: gives the page the same db / room / user / downloads services it had on claude.ai, on Firebase.
import { initializeApp } from 'firebase/app';
import { initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, inMemoryPersistence, signInAnonymously, onAuthStateChanged } from 'firebase/auth';
import { getDatabase, ref, onValue, get, set, update, push, remove, onDisconnect, query, orderByChild, limitToLast, goOffline, goOnline } from 'firebase/database';

const CFG = window.PROMO_FIREBASE, ROOT = window.PROMO_ROOT || 'promo';
const app = initializeApp(CFG);
const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence, inMemoryPersistence] });
const rdb = getDatabase(app);

// Realtime Database drops null, [] and {} and forbids . # $ [ ] / in keys, so both are written as marks and turned back on reading.
const NUL = '~null', ARR = '~[]', OBJ = '~{}';
const plain = v => v && typeof v === 'object' && !Array.isArray(v);
const ek = k => String(k).replace(/[%.#$\[\]\/\x00-\x1f\x7f]/g, c => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'));
const dk = k => k.replace(/%([0-9a-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
const enc = v => {
  if (v === null || v === undefined) return NUL;
  if (Array.isArray(v)) return v.length ? v.map(enc) : ARR;
  if (plain(v)) { const ks = Object.keys(v); if (!ks.length) return OBJ; const o = {}; ks.forEach(k => { o[ek(k)] = enc(v[k]); }); return o; }
  return v;
};
const dec = v => {
  if (v === NUL) return null; if (v === ARR) return []; if (v === OBJ) return {};
  if (Array.isArray(v)) return Array.from(v, x => (x === undefined ? null : dec(x)));
  if (plain(v)) { const o = {}; Object.keys(v).forEach(k => { o[dk(k)] = dec(v[k]); }); return o; }
  return v;
};
const flat = (o, p, out) => { Object.keys(o).forEach(k => { const v = o[k], q = p + ek(k); if (plain(v)) flat(v, q + '/', out); else out[q] = enc(v); }); return out; };
const cp = p => p.split('/').map(ek).join('/');
const at = p => ref(rdb, ROOT + '/' + p);
const GONE = '_gone'; // nothing is ever erased: a deleted document keeps its data and is only hidden
const live = v => plain(v) && !v[GONE];
const known = {}; // ids present in the collections this page is watching

const snapOf = (docs) => ({ metadata: { fromCache: false }, docs });
const docOf = (id, raw) => ({ id: dk(id), data: () => dec(raw) });
const errOf = e => { const x = new Error((e && e.message) || 'write failed'); x.code = /permission/i.test(String((e && (e.code || e.message)) || '')) ? 'permission_denied' : 'unavailable'; return x; };

function docRef(col, id) {
  const path = cp(col) + '/' + ek(id);
  const exists = async () => { if (known[col]) return known[col].has(id); const s = await get(at(path)); return live(s.val()); };
  return {
    id, path: col + '/' + id,
    async get() { const s = await get(at(path)); const v = s.val(); return { exists: live(v), data: () => (live(v) ? dec(v) : undefined) }; },
    async set(d) { try { await set(at(path), enc(d)); } catch (e) { throw errOf(e); } },
    async update(d) { if (!(await exists())) { const e = new Error('missing document'); e.code = 'not_found'; throw e; } try { await update(at(path), flat(d, '', {})); } catch (e) { throw errOf(e); } },
    async delete() { try { await update(at(path), { [GONE]: true }); } catch (e) { throw errOf(e); } }
  };
}
function colRef(col, o) {
  o = o || {};
  return {
    doc: id => docRef(col, id),
    orderBy: (f, dir) => colRef(col, Object.assign({}, o, { f, dir })),
    limit: n => colRef(col, Object.assign({}, o, { n })),
    onSnapshot(cb, onErr) {
      const base = at(cp(col)); const parts = [];
      if (o.f) parts.push(orderByChild(ek(o.f))); if (o.n) parts.push(limitToLast(o.n));
      return onValue(parts.length ? query(base, ...parts) : base, s => {
        const docs = []; s.forEach(c => { const v = c.val(); if (live(v)) docs.push(docOf(c.key, v)); });
        if (o.f && o.dir === 'desc') docs.reverse();
        if (!parts.length) known[col] = new Set(docs.map(d => d.id));
        cb(snapOf(docs));
      }, e => onErr && onErr(errOf(e)));
    }
  };
}
const db = { collection: p => colRef(p), doc: p => { const i = p.lastIndexOf('/'); return docRef(p.slice(0, i), p.slice(i + 1)); } };

let uid = null;
const say = (state) => { window.PROMO_NET = state; window.dispatchEvent(new CustomEvent('promo:net', { detail: state })); };
const signedIn = new Promise(done => {
  let tries = 0;
  const go = () => signInAnonymously(auth).catch(e => { console.warn('sign-in', e && e.code); if (++tries > 1) say('off'); setTimeout(go, Math.min(15000, 1500 * tries)); });
  onAuthStateChanged(auth, u => { if (u) { uid = u.uid; done(u); } else go(); });
});

// connection state: warn only after it has been gone for a few seconds while the page is in view
let conn = false, offT = null, rested = false;
onValue(ref(rdb, '.info/connected'), s => {
  conn = s.val() === true; clearTimeout(offT);
  if (conn) { say('on'); if (room) room.again(); }
  else offT = setTimeout(() => { if (!conn && !rested) say('off'); }, 6000);
});
// a tab left in the background gives its connection back after 10 minutes and reconnects when it is looked at again
let restT = null;
document.addEventListener('visibilitychange', () => {
  clearTimeout(restT);
  if (document.visibilityState === 'hidden') restT = setTimeout(() => { rested = true; goOffline(rdb); }, 10 * 60000);
  else if (rested) { rested = false; goOnline(rdb); }
});

let room = null;
function makeRoom() {
  const me = push(at('online')); let mine = { };
  const write = () => { const v = enc({ uid, presence: mine, updatedAt: Date.now() }); return onDisconnect(me).remove().then(() => set(me, v)); };
  return {
    again() { write().catch(() => {}); },
    presence(p) { mine = Object.assign({}, mine, p); return conn ? write() : Promise.resolve(); },
    onPeers(cb, onErr) {
      return onValue(at('online'), s => {
        const peers = []; s.forEach(c => { const v = dec(c.val()); if (plain(v)) peers.push({ peer: c.key, by: v.uid || null, isMe: c.key === me.key, sameTab: c.key === me.key, kind: 'viewer', guest: false, presence: v.presence || {}, updatedAt: v.updatedAt }); });
        cb({ peers, joined: [], left: [], updated: [] });
      }, e => onErr && onErr(errOf(e)));
    },
    leave() { return remove(me); }
  };
}
const user = { can: async () => true, id: async () => uid, profiles: async () => ({}) };
const downloads = { async save({ filename, data }) {
  const url = URL.createObjectURL(new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 20000);
} };
window.claude = { use: async n => { if (n === 'downloads') return downloads; await signedIn; if (n === 'db') return db; if (n === 'user') return user; if (n === 'room') { room = room || makeRoom(); return room; } return null; } };
