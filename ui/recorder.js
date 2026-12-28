// Преобразуем моносигнал Web Audio в PCM16 и передаём его порциями.
// Выход остаётся беззвучным, чтобы микрофон не создавал обратную связь.
class PimRecorder extends AudioWorkletProcessor {
 constructor(){
  super();
  this.chunk=new Int16Array(2048);
  this.used=0;
  this.port.onmessage=()=>{
   this.port.postMessage(this.chunk.slice(0,this.used));
   this.port.postMessage(null);
   this.done=true;
  };
 }
 process(inputs){
  if(this.done)return false;
  const samples=inputs[0][0];
  if(samples)for(const sample of samples){
   this.chunk[this.used++]=Math.max(-32768,Math.min(32767,Math.round(sample*32768)));
   if(this.used===this.chunk.length){
    this.port.postMessage(this.chunk);
    this.used=0;
   }
  }
  return true;
 }
}
registerProcessor('pim-recorder',PimRecorder);
