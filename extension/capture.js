import {$} from './ui.js';
import {take} from './actions.js';
const canvas=$('image'),ctx=canvas.getContext('2d'),box=$('area');
const status=text=>{$('status').textContent=text};
async function setup(){
 const id=location.hash.slice(1);
 if(!id.startsWith('capture-'))throw Error('Capture introuvable.');
 const src=await take(id);
 if(!src.startsWith('data:image/png;base64,'))throw Error('Format non reconnu.');
 const img=new Image();img.src=src;await img.decode();
 let region,anchor,selection;
 function reset(){
   selection=anchor=null;box.hidden=true;$('crop').disabled=true;
 }
 function draw(x,y,w,h){
   region={x,y,w,h};canvas.width=w;canvas.height=h;
   ctx.drawImage(img,x,y,w,h,0,0,w,h);reset();
   $('undo').disabled=w===img.width&&h===img.height;
   status(w+' × '+h+' px · Tracez un rectangle pour recadrer la capture.');
 }
 const full=()=>draw(0,0,img.width,img.height);
 full();
 $('undo').onclick=full;
 function point(e){
   const b=canvas.getBoundingClientRect();
   return [Math.max(0,Math.min(1,(e.clientX-b.left)/b.width)),Math.max(0,Math.min(1,(e.clientY-b.top)/b.height))];
 }
 canvas.onpointerdown=e=>{
    if(e.button!==0||!e.isPrimary)return;
    reset();anchor=point(e);canvas.setPointerCapture(e.pointerId);
 };
 canvas.onpointermove=e=>{
   if(!anchor||!e.isPrimary)return;
   const [x,y]=point(e),left=Math.min(x,anchor[0]),top=Math.min(y,anchor[1]),w=Math.abs(x-anchor[0]),h=Math.abs(y-anchor[1]);
   Object.assign(box.style,{left:left*100+'%',top:top*100+'%',width:w*100+'%',height:h*100+'%'});
   box.hidden=false;
   selection=[region.x+Math.round(left*region.w),region.y+Math.round(top*region.h),Math.round(w*region.w),Math.round(h*region.h)];
   $('crop').disabled=selection[2]<3||selection[3]<3;
 };
 canvas.onpointerup=()=>{anchor=null;if($('crop').disabled)reset()};
 canvas.onpointercancel=reset;
 $('crop').onclick=()=>{if(selection)draw(...selection)};
 document.onkeydown=e=>{if(e.key==='Escape')reset();if(e.key==='Enter'&&selection&&!$('crop').disabled)$('crop').click()};
 $('copy').disabled=$('save').disabled=false;
 $('save').onclick=()=>{
    if(selection)$('crop').click();
    const link=document.createElement('a');link.download='RustChrome-'+Date.now()+'.png';link.href=canvas.toDataURL();link.click();
 };
 $('copy').onclick=async()=>{
    if(selection)$('crop').click();
    try{
      const data=new Promise(resolve=>canvas.toBlob(resolve));
      await navigator.clipboard.write([new ClipboardItem({'image/png':data})]);
      status('Image copiée dans le presse-papiers Windows.');
    }catch{status('Copie impossible. Utilisez Enregistrer en PNG.')}
 };
}
setup().catch(e=>status(e.message));
