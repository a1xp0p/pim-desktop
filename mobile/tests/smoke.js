// Искусственные данные проверяют интерфейс без ключей VPN и рабочего сервера.
let attempts = [], reads = [];
window.__TAURI__ = {core:{invoke:async (name,args) => {
  if (name === "version") return "test";
  const body = args.data.body;
  if (body.op === "login") return {token:"test"};
  if (body.op === "send") {
    attempts.push(body.id);
    if (attempts.length === 1) throw "Потерян ответ";
  }
  if (body.op === "read") reads.push(body.seq);
  if (body.op === "sync") return {
    users:["alice","bob"], groups:{team:{name:"Группа"}},read:{},cursor:2,
    messages:body.after ? [] : [
      {from:"bob",to:"alice",at:1,seq:1,text:"<i>Привет</i>"},
      {from:"bob",to:"@team",at:2,seq:2,text:"Всем привет"}
    ]
  };
  return {};
}}};
window.addEventListener("load",async () => {
  const check = (v,msg) => { if (!v) throw Error(msg); };
  try {
    $("ip").value="10.0.0.1";
    $("user").value="alice";
    $("password").value="test";
    await $("enter").onclick();
    check($("list").children.length === 2,"чаты");
    $("list").lastChild.click();
    check($("history").textContent.includes("<i>") && !$("history").querySelector("i"),"текст");
    $("draft").value="ответ";
    $("draft").oninput();
    await $("send").onclick();
    check($("draft").value === "ответ","черновик");
    await $("send").onclick();
    check(attempts.length === 2 && attempts[0] === attempts[1] && !$("draft").value,"повтор");
    $("back").click();
    $("list").firstChild.click();
    check($("history").textContent.includes("Всем привет") && reads.includes(2),"группа");
    $("exit").click();
    check(!$("history").textContent && !$("password").value,"выход");
    document.title = "PASS";
  } catch (e) { document.title = "FAIL " + e; }
});
