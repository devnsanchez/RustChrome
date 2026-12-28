const {Resvg}=require("../.cache/node_modules/@resvg/resvg-js"),fs=require('fs');
const sizes=[16,24,32,48,64,128,256],header=Buffer.alloc(6+16*sizes.length);
header.writeUInt16LE(1,2);header.writeUInt16LE(sizes.length,4);
let offset=header.length;
const parts=sizes.map((n,i)=>{
 const bytes=new Resvg(fs.readFileSync("extension/mark.svg"),{fitTo:{mode:"width",value:n}}).render().asPng();
 if([16,32,48,128].includes(n)) fs.writeFileSync("extension/"+n+".png",bytes);
 let j=6+16*i;header[j]=header[j+1]=n%256;header.writeUInt16LE(1,j+4);header.writeUInt16LE(32,j+6);header.writeUInt32LE(bytes.length,j+8);header.writeUInt32LE(offset,j+12);
 offset+=bytes.length;return bytes;
});fs.writeFileSync("extension/RustChrome.ico",Buffer.concat([header,...parts]));
