import {sheet,el,checkbox,row,note,native} from '../ui.js';

export async function adBlockPanel(){
  const page=sheet('Bloqueur de publicités');
  const box=el('section'),status=note('Vérification du blocage…');
  status.setAttribute('role','status');
  page.append(box);
  box.append(status);
  let state;
  try{state=await native('adBlockStatus')}
  catch(e){status.textContent=e.message;return}
  if(!box.isConnected)return;
  const label='Bloquer les publicités';
  const input=checkbox(state.adBlock,async enabled=>{
    input.disabled=true;
    try{
      state=await native('setAdBlock',{enabled});
      show();
      status.textContent+=' Rechargez les pages déjà ouvertes.';
    }catch(e){input.checked=state.adBlock;status.textContent=e.message}
    finally{input.disabled=false}
  });
  input.ariaLabel=label;
  function show(){
    const text=on=>on?'actif':'inactif';
    status.textContent='Filtrage réseau '+text(state.adBlockNetwork)+' · Filtrage YouTube '+text(state.adBlockYouTube)+'.';
  }
  show();
  box.replaceChildren(row(label,input,'Pour tous les sites de ce profil'),status,
    note('RustChrome bloque les requêtes vers des régies publicitaires courantes. Sur YouTube, il filtre aussi les annonces du lecteur et masque les encarts sponsorisés.'),
    note('Le filtrage se fait sur cet appareil. Si un site fonctionne mal, désactivez le blocage puis rechargez la page.'));
}
