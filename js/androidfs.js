// アプリ版（Android）用の同期先: 端末に入っている OneDrive アプリのフォルダを、ほかのアプリと同じように直接読み書きする。
// フォルダは Android の「フォルダを選ぶ」画面で一度選ぶだけ。以後はアプリが許可を覚えている（トークンも Microsoft の登録も要らない）。
// 読み書きはアプリ側（PomnoteNative）が行い、ここは同期の規則（sync.js の3方向比較）に合わせて橋渡しをする。
import * as db from './db.js';
import { blobSha } from './sync.js';

const SECRET_MARK = '【要保管】';
export const DEFAULT_EXCLUDE = ['Personal Vault', 'Microsoft Copilot Chat ファイル', 'アプリ', 'Desktop', '画像', '動画', 'music', '重要'];
const native = () => window.PomnoteNative || null;
export const supported = () => !!native()?.folderPick;

// アプリ側の処理は時間がかかるので、終わったら window.__nativeDone(id, ok, 結果) で知らせてもらう
let seq = 0;
const waiting = new Map();
window.__nativeDone = (id, ok, payload) => {
  const w = waiting.get(id);
  if (!w) return;
  waiting.delete(id);
  if (ok) w.resolve(payload);
  else w.reject(Object.assign(new Error(payload || '端末のフォルダを読み書きできませんでした'), { native: true }));
};
function call(fn, ...args) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject });
    setTimeout(() => { if (waiting.delete(id)) reject(new Error('時間がかかりすぎました（OneDrive が応答しません）')); }, 120000);
    try { native()[fn](id, ...args); } catch (e) { waiting.delete(id); reject(e); }
  });
}

export function info() {
  try { return JSON.parse(native()?.folderInfo() || '{}'); } catch { return {}; }
}

// フォルダを選ぶ（OneDrive アプリの中のフォルダも選べる）
export async function pick() {
  const r = JSON.parse(await call('folderPick'));
  await db.kvSet('deviceMeta', {}); // 別のフォルダかもしれないので、覚えていた更新日時は捨てる
  return r;
}

export async function unlink() {
  native()?.folderUnlink();
  await db.kvSet('deviceMeta', {});
}

export async function backend(cfg) {
  if (!supported()) throw new Error('この機能はアプリ版（APK）だけで使えます');
  if (!info().linked) {
    const e = new Error('フォルダが選ばれていません（⚙ →「同期」で選んでください）');
    e.needPermission = true;
    throw e;
  }
  const exclude = cfg.exclude?.length ? cfg.exclude : DEFAULT_EXCLUDE;
  let meta = await db.kvGet('deviceMeta', {}); // パス → { d: 文書ID, m: 更新日時, s: 大きさ, sha }
  const texts = new Map();
  const changedError = (path) => new Error(`「${path}」が同期の途中で書き換えられました。もう一度同期してください`);

  const readSha = async (path, m) => {
    let text = null;
    try { text = await call('folderRead', m.d); } catch (e) { if (!/not utf-8|too large/i.test(e.message)) throw e; }
    if (text !== null) texts.set(path, text);
    return text === null ? null : blobSha(text);
  };

  return {
    label: 'OneDrive版',
    async tree(state) {
      const list = JSON.parse(await call('folderList', JSON.stringify({ exclude, secret: SECRET_MARK })));
      const map = new Map();
      const next = {};
      for (const f of list) { // f = { p: パス, d: 文書ID, s: 大きさ, m: 更新日時 }
        const old = meta[f.p];
        const m = { d: f.d, m: f.m, s: f.s, sha: old && old.m === f.m && old.s === f.s && old.d === f.d ? old.sha : undefined };
        if (m.sha === undefined) m.sha = f.s > 5 * 1024 * 1024 ? null : await readSha(f.p, m);
        next[f.p] = m;
        if (m.sha) map.set(f.p, m.sha);
        else state?.skipped?.add(f.p); // 大きすぎる・UTF-8 でないファイルは、どちら側も変更しない
      }
      meta = next;
      await db.kvSet('deviceMeta', meta);
      return map;
    },
    async read(path) {
      if (texts.has(path)) return texts.get(path);
      const m = meta[path];
      if (!m) throw changedError(path);
      return call('folderRead', m.d);
    },
    // 前回見た内容（prevSha）のままのときだけ書き込む。null は「まだ無いはず」
    async write(state, path, content, prevSha) {
      const m = meta[path];
      if ((m?.sha || null) !== (prevSha || null)) throw changedError(path);
      if (m) {
        const st = JSON.parse(await call('folderStat', m.d) || 'null');
        if (!st || st.m !== m.m || st.s !== m.s) throw changedError(path);
      }
      const r = JSON.parse(await call('folderWrite', path, m ? m.d : '', content)); // { d, m, s, p }
      const sha = await blobSha(content);
      delete meta[path];
      meta[r.p || path] = { d: r.d, m: r.m, s: r.s, sha };
      await db.kvSet('deviceMeta', meta);
      return sha;
    },
    // OneDrive では削除したファイルは OneDrive の「ごみ箱」に入る
    async remove(path, sha) {
      const m = meta[path];
      if (!m) return;
      if (m.sha !== sha) throw changedError(path);
      await call('folderDelete', m.d);
      delete meta[path];
      await db.kvSet('deviceMeta', meta);
    },
  };
}

export async function test(cfg) {
  const i = info();
  if (!i.linked) return { ok: false, warn: 'フォルダが選ばれていません。「フォルダを選ぶ」を押してください。' };
  const n = (await (await backend(cfg)).tree()).size;
  return { ok: true, info: `「${i.name}」を読み書きできます（.md・.txt ${n}件）。` };
}
