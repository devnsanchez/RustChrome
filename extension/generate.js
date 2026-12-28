// Uniform sampling. Avoid visually ambiguous characters and modulo bias.
const groups=['ABCDEFGHJKLMNPQRSTUVWXYZ','abcdefghijkmnopqrstuvwxyz','23456789','!%+,-.:=?@_'];
export function generate(length=24){
 if(!Number.isInteger(length)||length<16||length>64)throw new RangeError();
 const alphabet=groups.join(''),bound=256-256%alphabet.length;
 for(;;){
   let value='';
   while(value.length<length){
     for(const byte of crypto.getRandomValues(new Uint8Array(64))){
       if(byte<bound)value+=alphabet[byte%alphabet.length];
       if(value.length===length)break;
     }
   }
   if(groups.every(g=>[...g].some(c=>value.includes(c))))return value;
 }
}
