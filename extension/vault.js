import {sheet, panel, el, btn, native, heading, note, flash, promptBox} from './ui.js';

import {generate} from './generate.js';
const kinds = {passwords: 'Identifiants', autofill: 'Coordonnées'};
const contactFields = [
  ['firstName', 'Prénom'], ['lastName', 'Nom'], ['email', 'Adresse e-mail', 'email'],
  ['phone', 'Téléphone', 'tel'], ['address', 'Adresse', 'textarea', 2048],
  ['postcode', 'Code postal'], ['city', 'Ville'], ['country', 'Pays'],
];

function origin(value) {
  const text = value.trim();
  if (!/^https:\/\//i.test(text) || /[\s\\]/.test(text) || text.slice(8).split(/[/?#]/)[0].includes('@')) return '';
  try {
    const url = new URL(text);
    return url.protocol === 'https:' && !url.username && !url.password ? url.origin : '';
  } catch { return ''; }
}

export async function vault() {
  if (!document.getElementById('vault-style')) {
    const style = el('link');
    style.id = 'vault-style';
    style.rel = 'stylesheet';
    style.href = new URL('./vault.css', import.meta.url).href;
    document.head.append(style);
  }
  const root = sheet('Coffre RustChrome');
  const body = el('section', 'vault');
  root.append(body);
  let generation = 0;
  let kind = 'passwords';
  let hideSecret = () => {};
  const lifetime = new AbortController();
  const events = {signal: lifetime.signal};
  const active = token => token === generation && panel.open && body.isConnected;

  function clear() {
    generation++;
    hideSecret();
    hideSecret = () => {};
    const message = panel.querySelector('#toast');
    if (message) message.hidden = true;
    for (const input of body.querySelectorAll('input,textarea')) input.value = '';
    body.replaceChildren();
    root.scrollTop = 0;
    return generation;
  }
  function close() {
    clear();
    observer.disconnect();
    lifetime.abort();
    body.remove();
  }
  const observer = new MutationObserver(() => { if (!body.isConnected) close(); });
  observer.observe(root, {childList: true});
  panel.addEventListener('close', close, events);
  window.addEventListener('pagehide', close, events);
  window.addEventListener('blur', () => hideSecret(), events);
  document.addEventListener('visibilitychange', () => { if (document.hidden) hideSecret(); }, events);

  function back(action) {
    const button = btn('Retour', 'arrow-left', action, 'vault-back');
    body.append(button);
    button.focus({preventScroll: true});
  }

  async function list(nextKind = kind, saved) {
    const token = clear();
    kind = nextKind;
    const nav = el('div', 'vault-kinds');
    nav.setAttribute('role', 'group');
    nav.setAttribute('aria-label', 'Type de fiche');
    for (const [id, label] of Object.entries(kinds)) {
      const tab = btn(label, id === 'passwords' ? 'key-round' : 'user-round', () => list(id));
      tab.setAttribute('aria-pressed', String(id === kind));
      nav.append(tab);
    }
    const tools = el('div', 'row');
    const add = btn(kind === 'passwords' ? 'Ajouter un identifiant' : 'Ajouter des coordonnées',
      'plus', () => edit(), 'primary');
    const refresh = btn('Actualiser', 'refresh-cw', () => list(), '', true);
    tools.append(add, refresh);
    const entries = el('div', 'vault-items');
    const pending = note('Ouverture du coffre…');
    entries.append(pending);
    body.append(nav, tools, entries, heading('Protection des données'),
      note('Windows chiffre ce coffre local avec votre compte utilisateur (DPAPI). Toute personne utilisant votre session ouverte peut y accéder.'),
      note('Seules les fiches saisies ou importées dans RustChrome sont concernées. Le coffre est séparé du gestionnaire de mots de passe intégré et ne remplit aucun site automatiquement.'),
      note('Vous pouvez choisir les catégories à synchroniser dans « Mon profil » avec un dossier ou un compte connecté.'));
    if(kind==='passwords')tools.after(btn('Importer des mots de passe','folder-open',
      ()=>import('./password-import.js').then(m=>m.passwordImport()),'wide'));
    try {
      const rows = Array.isArray(saved) ? saved : await native('vaultList', {kind});
      if (!active(token)) return;
      if (!Array.isArray(rows)) throw Error();
      pending.remove();
      if (!rows.length) {
        entries.append(note(kind === 'passwords' ? 'Aucun identifiant enregistré.' : 'Aucune fiche de coordonnées.'));
        return;
      }
      const search = el('input');
      search.type = 'search';
      search.placeholder = kind === 'passwords' ? 'Rechercher par titre ou site' : 'Rechercher par titre';
      search.setAttribute('aria-label', search.placeholder);
      search.autocomplete = 'off';
      search.spellcheck = false;
      const items = el('div', 'box');
      const empty = note('Aucune fiche trouvée.');
      entries.append(search, items, empty);
      const buttons = [];
      for (const entry of rows) {
        const button = btn(entry.title, kind === 'passwords' ? 'globe' : 'user-round', () => details(entry), 'wide');
        if (kind === 'passwords') button.querySelector('span').append(el('small', '', entry.url));
        buttons.push(button);
        items.append(button);
      }
      search.oninput = () => {
        const filter = search.value.toLocaleLowerCase('fr').trim();
        for (const b of buttons) b.hidden = !b.textContent.toLocaleLowerCase('fr').includes(filter);
        items.hidden = buttons.every(b => b.hidden);
        empty.hidden = !items.hidden;
      };
      search.oninput();
    } catch {
      if (active(token)) {
        pending.textContent = 'Coffre inaccessible. Ouvrez RustChrome.exe dans une fenêtre normale puis actualisez la liste.';
        add.disabled = true;
      }
    }
  }

  function details(entry) {
    const token = clear();
    back(() => list());
    body.append(heading(entry.title));
    const box = el('div', 'box');
    body.append(box);
    async function copy(value) {
      try {
        await navigator.clipboard.writeText(value);
        if (active(token)) flash('Copié dans le presse-papiers Windows.');
      } catch {
        if (active(token)) flash('Copie impossible. Vérifiez les autorisations du presse-papiers.');
      }
    }
    function line(label, value) {
      if (!value) return;
      const row = el('div', 'row');
      const text = el('span', 'vault-value');
      text.append(el('small', '', label), document.createTextNode(value));
      const button = btn('Copier', null, () => copy(value), 'secondary');
      button.setAttribute('aria-label', 'Copier le champ « ' + label + ' »');
      row.append(text, button);
      box.append(row);
    }
    if (kind === 'passwords') {
      line('Site', entry.url);
      line('Identifiant', entry.username);
      const buttons = el('div', 'row');
      const show = btn('Afficher', null, () => reveal(false), 'secondary');
      const copyButton = btn('Copier', null, () => reveal(true), 'secondary');
      copyButton.setAttribute('aria-label', 'Copier le mot de passe');
      buttons.append(show, copyButton);
      const secret = el('input');
      secret.readOnly = true;
      secret.hidden = true;
      secret.spellcheck = false;
      secret.autocomplete = 'off';
      secret.setAttribute('aria-label', 'Mot de passe');
      box.append(heading('Mot de passe'), secret, buttons, note('Masquage automatique après 20 secondes.'));
      let timeout, request = 0;
      hideSecret = () => {
        request++;
        clearTimeout(timeout);
        secret.value = '';
        secret.hidden = true;
        show.textContent = 'Afficher';
        show.title = 'Afficher le mot de passe';
        show.setAttribute('aria-label', show.title);
      };
      hideSecret();
      async function reveal(copyOnly) {
        if (!copyOnly && !secret.hidden) return hideSecret();
        hideSecret();
        const current = request;
        show.disabled = copyButton.disabled = true;
        let response;
        try {
          response = await native('vaultRead', {kind, id: entry.id});
          if (!active(token) || current !== request || document.hidden || !document.hasFocus()) return;
          if (response?.id !== entry.id || typeof response?.password !== 'string' || !response.password) throw Error();
          if (copyOnly) {
            await copy(response.password);
          } else {
            secret.value = response.password;
            secret.hidden = false;
            show.textContent = 'Masquer';
            show.title = 'Masquer le mot de passe';
            show.setAttribute('aria-label', show.title);
            timeout = setTimeout(hideSecret, 20000);
          }
        } catch {
          if (active(token)) flash('Lecture impossible. Actualisez le coffre.');
        } finally {
          if (response && typeof response === 'object') response.password = '';
          show.disabled = copyButton.disabled = false;
        }
      }
    } else {
      for (const [name, label] of contactFields) line(label, entry[name]);
    }
    const controls = el('div', 'controls');
    const modify = btn('Modifier', 'pencil', () => edit(entry), 'secondary');
    const remove = btn('Supprimer', 'trash-2', async () => {
      hideSecret();
      const ok = await promptBox('Supprimer cette fiche ?',
        'Cette action retire la fiche du coffre RustChrome. Si la synchronisation est active, la suppression peut aussi concerner les autres appareils.',
        [], 'Supprimer');
      if (!ok || !active(token)) return;
      body.inert = true;
      try {
        const results = await native('vaultDelete', {kind, id: entry.id});
        if (active(token)) {
          await list(kind, results);
          flash('Fiche supprimée.');
        }
      } catch {
        if (active(token)) flash('Suppression impossible. Actualisez le coffre.');
      } finally { body.inert = false; }
    }, 'danger');
    controls.append(remove, modify);
    body.append(note('Le presse-papiers Windows peut conserver ou synchroniser vos copies. Effacez les données sensibles de son historique après utilisation.'), controls);
  }

  function edit(entry) {
    const token = clear();
    const isLogin = kind === 'passwords';
    const cancel = () => entry ? details(entry) : list();
    back(cancel);
    body.append(heading(entry ? 'Modifier la fiche' : isLogin ? 'Nouvel identifiant' : 'Nouvelles coordonnées'));
    const form = el('form', 'vault-form');
    form.autocomplete = 'off';
    const fields = {};
    function field(name, label, type = 'text', limit = 512) {
      const wrapper = el('label', 'vault-field', label);
      const input = el(type === 'textarea' ? 'textarea' : 'input');
      if (type !== 'textarea') input.type = type;
      input.maxLength = limit;
      input.autocomplete = type === 'password' ? 'new-password' : 'off';
      input.spellcheck = false;
      input.value = name === 'password' ? '' : entry?.[name] ?? '';
      fields[name] = input;
      wrapper.append(input);
      form.append(wrapper);
      return input;
    }
    field('title', 'Titre', 'text', 160).required = true;
    if (isLogin) {
      const url = field('url', 'Site HTTPS', 'url', 2048);
      url.required = true;
      url.placeholder = 'https://exemple.fr';
      form.append(note('Seuls le protocole, le domaine et le port sont enregistrés.'));
      field('username', 'Identifiant ou e-mail', 'text', 320);
      const secret = field('password', entry ? 'Nouveau mot de passe' : 'Mot de passe', 'password', 4096);
      secret.required = !entry;
      const generateButton = btn('Générer un mot de passe', 'wand-sparkles', async () => {
        if (secret.value && !await promptBox('Générer un autre mot de passe ?', 'Le texte saisi sera remplacé.', [], 'Générer')) return;
        if (!active(token)) return;
        secret.value = generate();
        flash('24 caractères générés. Enregistrez la fiche pour conserver ce mot de passe.');
      }, 'wide');
      form.append(generateButton);
      if (entry) form.append(note('Laissez ce champ vide pour garder le mot de passe actuel. En cas de changement de site, saisissez-le à nouveau.'));
    } else {
      form.append(note('Renseignez au moins une coordonnée en plus du titre.'));
      for (const spec of contactFields) field(...spec);
    }
    const error = note('');
    error.setAttribute('role', 'alert');
    const actions = el('div', 'controls');
    const submit = btn('Enregistrer', 'check', null, 'primary');
    submit.type = 'submit';
    actions.append(btn('Annuler', null, cancel), submit);
    form.append(error, actions);
    body.append(form);
    fields.title.focus({preventScroll: true});
    form.onsubmit = async event => {
      event.preventDefault();
      if (body.inert || !active(token)) return;
      const input = {};
      if (entry) input.id = entry.id;
      for (const [name, control] of Object.entries(fields)) {
        input[name] = name === 'password' ? control.value : control.value.trim();
      }
      function invalid(name, message) {
        error.textContent = message;
        fields[name].focus();
      }
      if (!input.title) return invalid('title', 'Indiquez un titre.');
      if (isLogin) {
        input.url = origin(input.url);
        if (!input.url) return invalid('url', 'Saisissez une adresse HTTPS sans identifiants dans le lien.');
        if (!input.password && (!entry || input.url !== origin(entry.url))) {
          return invalid('password', 'Saisissez le mot de passe pour ce site.');
        }
      } else if (!contactFields.some(([key]) => input[key])) {
        return invalid('firstName', 'Ajoutez au moins une coordonnée.');
      }
      body.inert = true;
      error.textContent = '';
      if (isLogin) fields.password.value = '';
      try {
        const results = await native('vaultSave', {kind, entry: input});
        if (active(token)) {
          await list(kind, results);
          flash('Fiche enregistrée.');
        }
      } catch {
        if (active(token)) error.textContent = 'Enregistrement impossible. Vérifiez les champs et la liaison avec RustChrome.' +
          (isLogin && input.password ? ' Saisissez de nouveau le mot de passe.' : '');
      } finally {
        if (isLogin) input.password = '';
        body.inert = false;
      }
    };
  }
  await list();
}
