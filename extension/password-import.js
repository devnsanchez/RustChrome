import {btn, el, heading, native, note, panel, row, sheet} from './ui.js';

const counts = {
  total:'Lignes lues',
  imported:'Fiches ajoutées',
  duplicates:'Doublons écartés',
  conflicts:'Lignes en conflit',
  ignored:'Lignes non prises en charge'
};

function message(reason) {
  // Never surface a transport exception that could contain file details.
  const text = reason?.message ?? '';
  if (text.startsWith('Export Google')) return 'Le fichier doit être un export CSV Google ou Chrome en UTF-8.';
  if (text.startsWith('Export trop volumineux')) return 'Choisissez un CSV de 8 Mio et 10 000 lignes maximum.';
  if (text.startsWith('Choisissez un fichier CSV local')) return 'Choisissez un fichier CSV local lisible sur ce PC.';
  if (text.startsWith('Le coffre a changé')) return 'Le coffre a changé pendant la confirmation. Sélectionnez à nouveau votre export.';
  if (text.startsWith('Le coffre dépasse')) return 'Capacité du coffre dépassée. Aucune fiche ajoutée.';
  if (text.includes('synchronisation')) return 'Attendez la fin de la synchronisation, puis réessayez.';
  return 'Import impossible. Vérifiez le fichier et ouvrez RustChrome.exe pour réessayer.';
}

export function passwordImport() {
  const root = sheet('Importer des mots de passe');
  const body = el('section');
  root.append(body);
  if (chrome.extension.inIncognitoContext) {
    body.append(note('Ouvrez une fenêtre de navigation normale pour importer vos mots de passe.'));
    return;
  }
  const status = el('div');
  status.setAttribute('role','status');
  status.setAttribute('aria-live','polite');
  const choose = btn('Choisir mon fichier CSV','folder-open',async () => {
    if (choose.disabled) return;
    choose.disabled = true;
    status.replaceChildren(note('Choisissez votre fichier puis vérifiez le bilan dans la fenêtre Windows.'));
    try {
      const result = await native('passwordImport');
      if (!panel.open || !body.isConnected) return;
      if (result?.cancelled === true) {
        status.replaceChildren(note('Import annulé. Aucune fiche ajoutée.'));
        return;
      }
      if (result?.cancelled !== false ||
          !Object.keys(counts).every(key=>Number.isSafeInteger(result[key]) && result[key] >= 0 && result[key] <= 10000) ||
          result.imported + result.duplicates + result.conflicts + result.ignored !== result.total) throw Error();
      const summary = el('div','box');
      for (const [key,label] of Object.entries(counts)) {
        summary.append(row(label,el('strong','',result[key].toLocaleString('fr-FR'))));
      }
      status.replaceChildren(heading(result.imported ? 'Import terminé' : 'Aucune nouvelle fiche'),summary);
      if (result.conflicts) status.append(note('Un même site et un même identifiant ont plusieurs mots de passe dans le CSV. Ces lignes ont toutes été écartées.'));
      status.append(note('Vérifiez votre coffre, puis supprimez le CSV et sa copie dans la Corbeille.'));
    } catch (error) {
      if (panel.open && body.isConnected) status.replaceChildren(note(message(error)));
    } finally { choose.disabled = false; }
  },'primary');
  const source = el('div','box');
  source.append(heading('Obtenir un export'),
    btn('Ouvrir le gestionnaire Google','external-link',()=>chrome.tabs.create({url:'https://passwords.google.com/options'}),'wide'),
    note('Dans Chrome, ouvrez le menu ⋮, puis « Mots de passe et saisie automatique ». Dans les paramètres du gestionnaire Google, choisissez « Télécharger le fichier » sous « Exporter les mots de passe ».'),
    btn('Aide Google pour l’export','book-open',()=>chrome.tabs.create({url:'https://support.google.com/chrome/answer/13068232?hl=fr'}),'wide'));
  body.append(
    note('Windows vous montrera le nombre de fiches à ajouter avant de vous demander confirmation. Les fiches existantes seront conservées.'),
    choose, status,
    btn('Ouvrir le coffre RustChrome','key-round',async()=>{const {vault}=await import('./vault.js');await vault()},'wide'),
    note('Le CSV contient vos mots de passe en clair. Gardez-le hors des dossiers synchronisés et supprimez-le après l’import.'),
    source,
    heading('Ce qui sera importé'),
    note('Le coffre conserve le site HTTPS, l’identifiant et le mot de passe. Les notes, les applications, les adresses IP, les noms locaux et les liens avec paramètres ou fragments sont exclus.'),
    note('Si vous avez activé la synchronisation des mots de passe, les fiches ajoutées seront incluses lors du prochain échange.')
  );
}
