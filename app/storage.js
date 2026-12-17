// Synchronous, single-realm storage adapters can reenter through setItem.
// Browser tabs must supply a shared lock manager instead.
const localWriter = {
  busy:false,
  request(name, options, run) {
    if (this.busy) return run(null);
    this.busy = true;
    try { return run({name}); }
    finally { this.busy = false; }
  }
};

/* The current key is the commit point. While changing it the second slot
   holds [last good, older undo] so a stop between writes loses neither. */
function openDesk(getStorage, model, getWriter = () => localWriter) {
  const current = 'contentos-gui:v1', previous = current + ':previous';
  let storage, writer, raw, slot, backup, state, good, warning = '', pending = false;
  let blocked = false, conflict = false, interrupted = false;
  function read(text) {
    if (!text) return null;
    try { return model.validate(JSON.parse(text)); }
    catch { return null; }
  }
  try {
    storage = getStorage();
    raw = storage.getItem(current);
    slot = storage.getItem(previous);
    backup = slot;
    if (slot?.startsWith('[')) {
      let pair;
      try { pair = JSON.parse(slot); } catch { /* An incomplete pair is unusable. */ }
      if (Array.isArray(pair) && pair.length === 2 && pair.every(v=>typeof v === 'string')) {
        interrupted = raw === pair[0];
        backup = pair[interrupted ? 1 : 0];
        if (interrupted) warning = 'Save interrupted. Showing the last saved workspace. The pending change was not saved.';
      }
    }
    if (!read(backup)) backup = null;
    state = read(raw);
    good = state ? raw : null;
    if (!state && backup) {
      state = model.restored(backup);
      good = backup;
      warning = 'Recovered the previous save. The latest is missing or invalid. Verify blockers and accounts before editing. Local reviews were cleared.';
    } else if (!state && (raw !== null || slot !== null)) {
      warning = 'Saved data could not be read. Showing a temporary demo. Keep the damaged file or restore an intact backup before editing.';
      blocked = true;
    } else if (slot !== null && !backup) {
      warning = 'The previous save is invalid. The current workspace is intact. Undo is unavailable.';
    }
    writer = getWriter();
    if (!writer?.request) {
      storage = null;
      warning = 'Exclusive saving unavailable. Changes stay in this tab only. Download a backup before closing.';
    }
  } catch {
    storage = null;
    warning = 'Storage unavailable. Changes stay in this tab only. Download a backup before closing.';
  }
  state ??= model.seed();

  function matches(expected) {
    if (storage && !conflict) {
      try {
        if (storage.getItem(current) !== expected || storage.getItem(previous) !== slot) {
          conflict = true;
          warning = (expected===raw ? 'The workspace or its backup changed outside this tab.' :
            'Save could not be verified. The write may be incomplete or another tab changed it.') +
            ' Download your work and reload before editing or restoring.';
        }
      } catch {
        conflict = true;
        warning = 'Cannot verify the saved copies. Download your work and reload before editing or restoring.';
      }
    }
    return !conflict;
  }
  const sync = () => matches(raw) && !blocked;
  function checkRestore() {
    if (!storage || !matches(raw)) throw Error(warning);
    if (pending) throw Error('This tab has unsaved work. Retry save before replacing it.');
  }
  function writeBackup(text) {
    storage.setItem(previous, text);
    slot = text;
  }
  function apply(change, options) {
    if (!storage) return commit(change, options);
    // Acquire before checking either slot. Keep ownership through verification
    // and compaction, including navigation, retry and restore.
    const result = writer.request(current, {mode:'exclusive', ifAvailable:true}, lock=>{
      if (!lock) {
        warning = 'Another tab is saving. Nothing changed here. Keep your edits and try again.';
        return Error(warning);
      }
      // Return errors to the caller after release. A synchronous throw inside
      // the callback can strand the lock in Node 24.
      try { commit(change, options); }
      catch (error) { return error; }
    });
    const report = error=>{ if (error) throw error; };
    return result?.then ? result.then(report) : report(result);
  }
  function commit(change, { navigation = false, restore = false } = {}) {
    const next = model.copy(state);
    const replacement = change(next);
    const valid = model.validate(restore ? replacement : next);
    if (restore) checkRestore();
    else if (!sync() && !navigation) throw Error(warning);

    // Browsing cannot silently retry a failed edit or promote a fallback.
    if (navigation || !storage) {
      state = valid;
      if (!storage || conflict || pending || interrupted || blocked || good !== raw) return;
    }
    let serialized = JSON.stringify(valid);
    if (serialized === raw || (raw?.endsWith('\n') && serialized === raw.slice(0,-1))) {
      state = valid;
      if (pending) { pending = false; warning = ''; }
      return;
    }
    const rotate = !navigation && !blocked && raw === good;
    try {
      if (rotate) {
        if (raw && backup && backup !== raw) {
          writeBackup(JSON.stringify([raw, backup]));
          interrupted = true;
        } else {
          const base = raw ?? JSON.stringify(model.seed());
          writeBackup(base);
          backup = base;
        }
        if (!sync()) throw Error(warning);
      } else if (serialized === backup && slot !== backup) {
        // Returning to the first member of a committed pair would make
        // it look interrupted on reload. Navigation has a good primary.
        if (navigation) {
          writeBackup(backup);
          if (!sync()) return;
        } else {
          // Recovery has only the pair. Commit first, using legal JSON
          // whitespace to distinguish this write even in older readers.
          serialized += '\n';
        }
      }
      storage.setItem(current, serialized);
    } catch (e) {
      if (conflict) throw e;
      if (restore) {
        warning = 'Restore failed. The workspace was not replaced. Check available storage and try again.';
        throw Error(warning);
      }
      if (navigation) {
        warning = 'Could not save your place. The saved workspace is unchanged.';
        return;
      }
      state = valid;
      pending = true;
      warning = 'Could not save. Changes are in this tab only. Retry save or download a backup before closing.';
      return;
    }
    if (!matches(serialized)) {
      if (!navigation) throw Error(warning);
      return;
    }
    if (rotate && raw) backup = raw;
    raw = good = serialized;
    state = valid;
    blocked = interrupted = pending = false;
    warning = '';
    if (backup && slot !== backup) {
      // A thrown cleanup normally leaves the pair usable. A silent loss
      // must freeze writes and leave the in-memory Undo available to copy.
      try { writeBackup(backup); } catch { warning = 'Saved. Could not compact the backup. Check available storage.'; }
      if (!sync()) warning = 'Could not verify Undo after saving. Copy the previous save from Backups before reloading.';
    }
  }
  return {
    apply, sync, checkRestore,
    get state() { return state; },
    get warning() { return warning; },
    get pending() { return pending && !conflict; },
    get lastGood() { return good ?? null; },
    get previous() { return backup; },
    get damaged() { return raw !== good ? raw : blocked ? slot : null; }
  };
}
if (typeof module !== 'undefined') module.exports = openDesk;
