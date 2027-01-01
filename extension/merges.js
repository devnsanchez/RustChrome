// Le document partagé et le cache local utilisent les mêmes empreintes. Les
// retraits ne contiennent ni le titre ni l'URL. Une empreinte n'est pas un
// chiffrement : elle reste une donnée privée, limitée à ce profil et ce compte.
const encoder = new TextEncoder();
const hex = Array.from({length: 256}, (_, n) => n.toString(16).padStart(2, "0"));

async function digest(category, row) {
  const identity = category === "bookmarks" ? [row.path, row.url ?? null, row.title] : [row.url];
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(identity)));
  return Array.from(new Uint8Array(bytes), byte => hex[byte]).join("");
}

export async function indexed(category, rows) {
  const result = new Map();
  // Borner les opérations simultanées, en particulier pour un historique long.
  for (let offset = 0; offset < rows.length; offset += 128) {
    const batch = rows.slice(offset, offset + 128);
    const keys = await Promise.all(batch.map(row => digest(category, row)));
    keys.forEach((key, index) => result.set(key, batch[index]));
  }
  return result;
}

function hashes(value) {
  if (!Array.isArray(value) || !value.every(id => typeof id === "string" && /^[0-9a-f]{64}$/.test(id))) {
    throw new Error("Liste des retraits illisible.");
  }
  return new Set(value);
}

function storageKey(category, provider) {
  return "sillage.revisions." + category + "." + provider;
}

function peerName(provider, paired) {
  if (paired === true && provider === "google") return "microsoft";
  if (paired === true && provider === "microsoft") return "google";
  if (typeof paired === "string" && (
    (provider.startsWith("google_") && paired === "microsoft") ||
    (provider === "microsoft" && paired.startsWith("google_")) ||
    (provider.startsWith("folder_") && paired.startsWith("folder2_")) ||
    (provider.startsWith("folder2_") && paired.startsWith("folder_"))
  )) return paired;
  return "";
}

async function read(key) {
  const value = (await chrome.storage.local.get(key))[key];
  if (value === undefined) return {
    seen: new Set(), removed: new Set(), pending: new Set(), restored: new Set(), lifted: new Set(), partner: "",
  };
  return {
    seen: hashes(value.seen), removed: hashes(value.removed),
    pending: hashes(value.pending), restored: hashes(value.restored),
    lifted: hashes(value.lifted ?? []), partner: value.partner ?? "",
    stored: value,
  };
}

// Comparer les clés sans construire de tableau intermédiaire. Les deux
// sauvegardes de l'import restent distinctes si un ajout ou un retrait a eu lieu.
function sameKeys(items, saved) {
  if (items.size !== saved?.length) return false;
  let i = 0;
  for (const id of items.keys()) if (id !== saved[i++]) return false;
  return true;
}

async function persist(key, state, current) {
  const previous = state.stored;
  if (previous && state.partner === previous.partner && sameKeys(current, previous.seen) &&
      ["removed", "pending", "restored", "lifted"].every(k => sameKeys(state[k], previous[k]))) return;
  const next = {
    seen: [...current.keys()], removed: [...state.removed],
    pending: [...state.pending], restored: [...state.restored],
    lifted: [...state.lifted], partner: state.partner,
  };
  await chrome.storage.local.set({[key]: next});
  state.stored = next;
}

// Un retrait local ne doit pas dépendre de la réussite du prochain échange.
// Les retraits et restaurations en attente survivent à la fermeture du worker.
function observe(state, current) {
  for (const id of state.seen) {
    if (current.has(id)) continue;
    // Une restauration a pu atteindre le fournisseur juste avant une rupture
    // de liaison. Si l'élément disparaît encore, réaffirmer le dernier retrait.
    const interrupted = state.restored.delete(id);
    if (interrupted || !state.removed.has(id)) state.pending.add(id);
  }
  for (const id of current.keys()) {
    if (state.seen.has(id)) continue;
    // Une ancienne copie encore présente sur un PC hors ligne ne constitue
    // pas un nouvel ajout. Exiger une transition locale absent -> présent.
    if (state.pending.delete(id) || state.removed.has(id)) state.restored.add(id);
  }
}

function blocked(state, id) {
  return !state.restored.has(id) && (state.pending.has(id) || state.removed.has(id));
}

export async function outgoing(data, category, provider, paired, rows) {
  const key = storageKey(category, provider);
  const state = await read(key);
  const current = await indexed(category, rows);
  observe(state, current);
  const partner = peerName(provider, paired);
  const retire = new Set(state.pending);
  const restore = new Set(state.restored);
  // Ne pas placer les changements reçus dans la file permanente de l'autre
  // compte. Si l'association s'arrête avant le second envoi, le relais cesse.
  if (partner) {
    const other = await read(storageKey(category, partner));
    for (const id of other.removed) {
      if (state.partner === partner && state.lifted.has(id)) continue;
      if (!state.removed.has(id) && !restore.has(id)) retire.add(id);
    }
    if (other.partner === provider) {
      for (const id of other.lifted) {
        if (state.removed.has(id) && current.has(id) && !retire.has(id)) restore.add(id);
      }
    }
  }
  await persist(key, state, current);
  const rowsToSend = [];
  for (const [id, row] of current) {
    if (!retire.has(id) && (!state.removed.has(id) || restore.has(id))) rowsToSend.push(row);
  }
  data[category] = rowsToSend;
  if (retire.size) (data.changes ??= {})[category] = [...retire];
  if (restore.size) (data.restored ??= {})[category] = [...restore];
}

export async function incoming(category, provider, paired, rows, changes) {
  const key = storageKey(category, provider);
  const state = await read(key);
  const current = await indexed(category, rows);
  const known = state.seen;
  observe(state, current);
  if (changes !== undefined) {
    const remote = hashes(changes);
    const partner = peerName(provider, paired);
    // Une restauration confirmée sur le premier fournisseur reste prioritaire
    // sur l'ancien retrait du second jusqu'à son prochain acquittement.
    if (!partner || partner !== state.partner) state.lifted.clear();
    if (partner) {
      const other = await read(storageKey(category, partner));
      for (const id of state.removed) if (!remote.has(id)) state.lifted.add(id);
      for (const id of state.lifted) if (remote.has(id) || !other.removed.has(id)) state.lifted.delete(id);
    }
    state.partner = partner;
    for (const id of state.pending) if (remote.has(id)) state.pending.delete(id);
    for (const id of state.restored) if (!remote.has(id)) state.restored.delete(id);
    state.removed = remote;
  }
  const save = () => persist(key, state, current);
  // Enregistrer le refus de réimport avant toute écriture dans le navigateur.
  await save();
  return {current, known, blocked: id => blocked(state, id), save};
}
