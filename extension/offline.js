// IndexedDB belongs to this extension in this profile. Store text only, on request.
function operation(method,value){
 return new Promise((resolve,reject)=>{
  const db=indexedDB.open('sillage-lecture',1);
  db.onupgradeneeded=()=>db.result.createObjectStore('articles',{keyPath:'id'});
  db.onerror=()=>reject(db.error);
  db.onsuccess=()=>{
   const tx=db.result.transaction('articles',method.startsWith('get')?'readonly':'readwrite');
   const store=tx.objectStore('articles');
   const request=value===undefined?store[method]():store[method](value);
   tx.oncomplete=()=>{db.result.close();resolve(request.result)};
   tx.onabort=()=>{db.result.close();reject(Error('Échec de l’accès aux articles hors ligne.'))};
  };
 });
}
export const saveArticle=article=>operation('put',article);
export const articleById=id=>operation('get',id);
export const deleteArticle=id=>operation('delete',id);
export const articles=()=>operation('getAll');
