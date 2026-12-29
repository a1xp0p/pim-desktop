// Искусственные данные проверяют интерфейс без ключей VPN и рабочего сервера.
let attempts = [], reads = [], rejectLogin = true, rejectSync = false;
const sample = ' Пример#A+7"\\🦊 ';
let exact = false;
window.__TAURI__ = {core:{invoke:async (name,args) => {
  if (name === "version") return "test";
  const body = JSON.parse(args.data.body);
  if (body.op === "login") {
    exact = body.password === sample && body.user === "alice" && !("token" in body);
    if (rejectLogin) throw "PIM_HTTP_401";
    return {token:"test"};
  }
  if (body.op === "sync" && (rejectSync || body.token !== "test")) throw "PIM_HTTP_401";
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
    $("password").value=sample;
    $("show").click();
    check($("password").type === "text","показ пароля");
    await $("enter").onclick();
    check(exact && !$("spaces").hidden && $("password").type === "password","точность пароля");
    check($("error").textContent.includes("Вход отклонён") && !$("login").hidden,"ошибка входа");
    rejectLogin = false;
    await $("enter").onclick();
    await new Promise(resolve => setTimeout(resolve,0));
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
    rejectSync = true;
    await new Promise(resolve => setTimeout(resolve,0));
    await sync(session);
    check($("error").textContent.includes("отклонил сеанс") && !$("login").hidden,"отзыв сеанса");
    check(!$("history").textContent && !$("password").value,"выход");
    document.title = "PASS";
  } catch (e) { document.title = "FAIL " + e; }
});
