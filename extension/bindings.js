export const names={folder:'Dossier 1',folder2:'Dossier 2',google:'Google Drive',microsoft:'OneDrive'};
export const pairFor=provider=>['folder','folder2'].includes(provider)?['folder','folder2']:['google','microsoft'];
export function selectSource(primary,paired,states){
  const bindings={};
  if(primary)for(const id of paired?pairFor(primary):[primary]){
    if(states[id]?.binding)bindings[id]=states[id].binding;
  }
  return {primary,paired,bindings,selected:[],automatic:false};
}
