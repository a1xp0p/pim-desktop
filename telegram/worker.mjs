// Для развёртывания в Cloudflare Workers. PIM выполняет клиентскую часть на Rust.
// Разрешены только известные адреса Telegram. Нельзя открывать произвольный TCP.
// Адаптировано из docs/RU/CfWorker.md (Flowseal, MIT, см. LICENSE-Flowseal).
import {connect} from "cloudflare:sockets";

const targets = new Map([
 ["1",["149.154.175.50","149.154.175.10"]],
 ["2",["149.154.167.51","149.154.167.40","91.105.192.100"]],
 ["3",["149.154.175.100","149.154.175.117"]],
 ["4",["149.154.167.91"]],["5",["149.154.171.5"]]
]);
export default {
 async fetch(request) {
  const url = new URL(request.url);
  const dst = url.searchParams.get("dst");
  if (url.pathname !== "/apiws" || request.method !== "GET") return new Response(null,{status:404});
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response(null,{status:426});
  if (!targets.get(url.searchParams.get("dc"))?.includes(dst)) return new Response(null,{status:403});
  const socket = connect({hostname:dst,port:443});
  const pair = new WebSocketPair(), server = pair[1];
  server.binaryType = "arraybuffer";
  server.accept();
  const writer = socket.writable.getWriter();
  let stopped = false, pending = 0, queue = Promise.resolve();
  const stop = () => {
   if(stopped)return;
   stopped = true;
   try{server.close(1000)}catch{}
   socket.close().catch(()=>{});
  };
  server.addEventListener("close",stop);
  server.addEventListener("error",stop);
  server.addEventListener("message",e=>{
   const n = e.data.byteLength ?? e.data.size;
   if(!Number.isSafeInteger(n)||n<=0||(pending+=n)>16*1024*1024)return stop();
   // Сохраняем порядок даже при асинхронном преобразовании Blob.
   queue = queue.then(async()=>{
    if(!stopped)await writer.write(new Uint8Array(e.data instanceof ArrayBuffer ? e.data : await e.data.arrayBuffer()));
    pending-=n;
   }).catch(stop);
  });
  socket.readable.pipeTo(new WritableStream({write(bytes){server.send(bytes)}})).then(stop,stop);
  return new Response(null,{status:101,webSocket:pair[0]});
 }
};
