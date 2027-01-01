// Short, non-musical Foley effect. Filtered air follows the rotation, then
// an inharmonic glass contact settles with the needle. Entirely offline.
export function iceSamples(rate) {
  const samples=new Float32Array(Math.round(rate*1.52));
  let seed=8129,slow=0,fast=0;
  for(let i=0;i<samples.length;i++){
    const time=i/rate, t=time-.51;
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const noise=seed/2147483648-1;
    fast+=(noise-fast)*(1-Math.exp(-7600/rate));
    slow+=(noise-slow)*(1-Math.exp(-2000/rate));
    const air=.083*(fast-slow)*Math.exp(-((time-.35)**2)/.027);
    const glass=t<=0?0:(1-Math.exp(-t*115))*(
      .082*Math.sin(2*Math.PI*814*t)*Math.exp(-5.4*t)+
      .032*Math.sin(2*Math.PI*1723*t)*Math.exp(-7.3*t)+
      .014*Math.sin(2*Math.PI*2692*t)*Math.exp(-13*t));
    samples[i]=(air+glass)*Math.min(1,time*45,(samples.length-i-1)*35/rate);
  }
  return samples;
}

export function iceSound(signal) {
  if(signal.aborted || document.hidden)return;
  const context=new AudioContext();
  // Respect autoplay policy. A blocked sound must not play on the next click.
  const close=()=>{if(context.state!=='closed')void context.close().catch(()=>{});};
  if(context.state!=='running'){close();return;}
  try{
    const samples=iceSamples(44100);
    const sound=context.createBufferSource();
    sound.buffer=context.createBuffer(1,samples.length,44100);
    sound.buffer.copyToChannel(samples,0);
    sound.connect(context.destination);
    sound.onended=close;
    signal.addEventListener('abort',close,{once:true});
    sound.start();
  } catch {close();}
}
