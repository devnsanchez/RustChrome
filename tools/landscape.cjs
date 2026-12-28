// Artwork for Sillage. Render the fjord at build time, offline.
const { createCanvas }=require('../.cache/node_modules/@napi-rs/canvas');
const fs=require('node:fs');
const w=3200, h=1800, horizon=1245, sun=2420, skyY=1030;
const canvas=createCanvas(w,h), c=canvas.getContext('2d');
let seed=771899;
function r(){seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/4294967296}
function grad(y,z,stops){const g=c.createLinearGradient(0,y,0,z);for(const [p,color] of stops)g.addColorStop(p,color);return g}
function box(x,y,a,b,col){c.fillStyle=col;c.fillRect(x,y,a,b)}
function disc(x,y,size,col){c.fillStyle=col;c.beginPath();c.arc(x,y,size,0,Math.PI*2);c.fill()}
function glow(x,y,radius,fill){const g=c.createRadialGradient(x,y,0,x,y,radius);for(const [p,col]of fill)g.addColorStop(p,col);disc(x,y,radius,g)}
function stroke(x,y,xx,yy,col,thick=1){c.beginPath();c.moveTo(x,y);c.lineTo(xx,yy);c.lineWidth=thick;c.strokeStyle=col;c.stroke()}
function poly(pts,col){c.fillStyle=col;c.beginPath();pts.forEach(([x,y])=>c.lineTo(x,y));c.closePath();c.fill()}
function ridge(coords,jag=1){
 const points=[];
 function between(a,b,epsilon) {
  let d=b[0]-a[0];
  if(d<3){points.push(a);return}
  let x=(a[0]+b[0])/2, y=(a[1]+b[1])/2+(r()-.5)*Math.pow(d,.73)*epsilon;
  between(a,[x,y],epsilon);between([x,y],b,epsilon);
 }
 for(let i=1;i<coords.length;i++)between(coords[i-1],coords[i],jag);
 points.push(coords.at(-1));return points
}
function band(coords,col,jag=1,base=h){
 const path=ridge(coords,jag);
 poly([...path,[path.at(-1)[0],base],[path[0][0],base]],col);return path;
}
box(0,0,w,h,grad(0,horizon,[[0,'#14283f'],[.37,'#28556c'],[.59,'#5b8393'],[.78,'#b3b0a7'],[.93,'#edc79e'],[1,'#ffdea4']]));
glow(sun,skyY,1110,[[0,'#ffeca1'],[.13,'#ffb56ccd'],[.55,'#ff9b644f'],[1,'#ff955400']]);
for(let i=0;i<620;i++)disc(r()*w,r()*730,r()**3*1.65+.35,'rgba(238,255,255,'+r()*.65+')');
for(let j=0;j<60;j++){
 const x=r()*w, y=685+r()*410,l=100+r()*655;
 c.globalAlpha=r()*.17;
 let top=ridge([[x,y],[x+l*.55,y-r()*18],[x+l,y-r()*12]],.35);
 poly(top.concat([[x+l*.4,y+3]]),'#ffe3bd');
}c.globalAlpha=1;
glow(sun,skyY,171,[[0,'#fffada'],[.4,'#ffdf95a0'],[1,'#ffc67800']]);
disc(sun,skyY,59,'#fff6cc');
band([[0,804],[425,983],[790,900],[1110,1074],[1590,928],[1763,987],[1900,950],[2200,1072],[2440,1110],[2770,960],[3200,804]],'#ad928b',1.45);
band([[0,690],[300,823],[570,780],[1170,1085],[1420,987],[1630,1047],[1970,1128],[2250,1087],[2500,1166],[2790,982],[3200,886]],grad(830,1245,[[0,'#51647b'],[1,'#af9690']]),1.45);
function peak(coords,shade,warm,flip=false) {
 let path=band(coords,shade,1.3);
 c.globalAlpha=.24;
 let sign=flip?-1:1;
 for(let j=1;j<path.length;j++){
    const [x0,y0]=path[j-1],[x1,y1]=path[j];
    if((y1-y0)*sign<.08||r()<.32)continue;
    const d=(.12+r()*.85)*(1185-y0)*.38;
    const dx=d*(.8+Math.sin(x0*.04)*.35);
    poly([[x0,y0],[x1,y1],[x1-sign*dx*.4,y1+d*.29],[x1-sign*dx*.46,y1+d*.55],[x1-sign*dx,y1+d],[x0-sign*dx*.6,y0+d*.62]],warm);
 }
 c.globalAlpha=1;
}
peak([[0,752],[133,810],[305,735],[400,813],[510,851],[667,914],[730,888],[882,972],[1025,1014],[1400,1166],[1690,1186],[1990,1218],[2260,1255]],grad(700,1250,[[0,'#25485d'],[1,'#728491']]),'#bdac9c');
peak([[1925,1247],[2270,1192],[2420,1164],[2570,1094],[2660,1051],[2740,994],[2950,936],[3080,831],[3200,876]],grad(840,1250,[[0,'#39586b'],[1,'#72808a']]),'#f3be91',true);
band([[0,812],[250,899],[430,978],[498,960],[680,1041],[813,1080],[950,1098],[1390,1215],[1750,1246]],grad(830,1245,[[0,'#133449'],[1,'#456677']]),1.05);
band([[2290,1249],[2610,1183],[2820,1090],[2900,1088],[3200,959]],'#385869',.92);
const reflection=createCanvas(w,h),ref=reflection.getContext('2d');ref.drawImage(canvas,0,0);
box(0,horizon,w,h-horizon,grad(horizon,h,[[0,'#d7ad91'],[.22,'#7b939b'],[.68,'#37657a'],[1,'#193951']]));
for(let y=horizon;y<h;y+=2) {
 let t=(y-horizon)/(h-horizon);
 const offset=(r()-.5)*(t*100+10);
 c.globalAlpha=.82-t*.64;
 c.drawImage(reflection,0,horizon-3-(y-horizon)*.97-r()*t*19,w,2,offset-100,y,w+200,2);
}
c.globalAlpha=1;
for(let i=0;i<16000;i++){
 const y=r()**1.7,t=horizon+y*(h-horizon),light=r()>.49;
 c.globalAlpha=.02+r()*.26;
 box(r()*w,t,1+r()**3*(24+115*y),.4+r()*(.7+1.4*y),light?'#b8e3dc':'#013451');
}
for(let i=0;i<2800;i++){
 let y=r()**1.35,d=(r()+r()+r()-1.5)*(130+410*y);
 c.globalAlpha=r()*(1-y)*.6;box(sun+d,horizon+y*(h-horizon),r()*(28+15*y),.5+r()*1.8,'#ffdc96')
}
c.globalAlpha=1;
function pine(x,y,height,col) {
 const wd=height*(.085+r()*.11);
 stroke(x,y-height,x,y,col,Math.max(1,height/100));
 const pts=[[x,y-height]], pts2=[];
 for(let i=1;i<26;i++){
  const t=i/26, z=y-height*(1-t*.91),f=wd*(.02+t);
  pts.push([x+(.52+.48*r())*f,z+f*.42],[x+.25*f,z]);
  pts2.push([x-(.52+.48*r())*f,z+f*.42],[x-.25*f,z])
 }
 poly(pts.concat(pts2.reverse()),col);
}
function coast(coords,col,size,water,side=1){
 let path=band(coords,col,1.07,water);
 for(let [x,y] of path) {
    const z=(side>0?1-x/coords.at(-1)[0]:(x-coords[0][0])/(w-coords[0][0]));
    pine(x,y+5,Math.min(1,z+.02)*size*(.04+.48*r()),col);
 }
 if(water<h){
   for(let i=0;i<2000;i++){
     const [x,y]=path[Math.floor(r()*path.length)];
     c.globalAlpha=r()*.46;
     box(x-r()*16,water+(water-y)*r()*.74,1+r()*63,1+r()*3,col);
   }c.globalAlpha=1;
 }
}
coast([[0,992],[220,1050],[364,1072],[550,1169],[800,1205],[1050,1260],[1180,1270]],'#16394a',162,1274);
coast([[2425,1298],[2700,1267],[3020,1154],[3199,1088]],'#163646',121,1299,-1);
coast([[0,1144],[230,1215],[392,1330],[573,1380],[755,1391]],'#102c3a',199,1398);
coast([[2685,1470],[2840,1441],[2990,1401],[3200,1265]],'#0a2733',205,1476,-1);
coast([[0,1349],[110,1427],[308,1520],[513,1620],[850,1711],[1260,1802]],'#071d2b',505,h);
coast([[2190,1800],[2660,1734],[2960,1638],[3200,1521]],'#061923',390,h,-1);
for(const [x,y,sz]of [[84,1420,613],[228,1500,428],[3010,1638,359],[3134,1603,632]])pine(x,y,sz,'#061b27');
for(const [x,y,a] of [[1950,668,13],[2050,653,17],[2115,615,11],[2085,708,7],[2214,693,9],[2160,735,6]]){
  c.strokeStyle='#223441';c.lineWidth=2.6;c.beginPath();c.moveTo(x-a,y-3);c.quadraticCurveTo(x-3,y-3,x,y+3);c.quadraticCurveTo(x+4,y-5,x+a,y-6);c.stroke();
}
{const x=2290,y=1408;c.translate(x,y);
poly([[-43,-10],[50,-11],[32,0],[-32,0]],'#0c2836');stroke(0,-112,0,-6,'#153346',2.4);
poly([[4,-105],[5,-17],[42,-20]],'#fbe5c2');poly([[-4,-95],[-35,-16],[-4,-17]],'#eec59e');
for(let j=0;j<46;j++){
  c.globalAlpha=.11+r()*.30;box(-34+r()*37,j*1.65,60*(1-j/50),1.2,j<6?'#112235':'#ffe6c4')
}c.resetTransform();c.globalAlpha=1}
const px=c.getImageData(0,0,w,h);
for(let i=0;i<px.data.length;i+=4){const n=(r()+r()-1)*6.8;for(let j=0;j<3;j++)px.data[i+j]+=n}
c.putImageData(px,0,0);
fs.writeFileSync('extension/fjord.webp',canvas.toBuffer("image/webp",92));
const small=createCanvas(1920,1080),desktop=small.getContext('2d');
desktop.imageSmoothingEnabled=true;desktop.imageSmoothingQuality='high';
desktop.drawImage(canvas,0,0,1920,1080);
fs.writeFileSync('extension/fjord-hd.webp',small.toBuffer('image/webp',90));
