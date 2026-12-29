"use strict";
const $ = id => document.getElementById(id);
const invoke = window.__TAURI__.core.invoke;
const request = (action, data = {}) => invoke("request", {action, data});
let internal = false, session = null, current = null, timer;
const fields = ["ip", "port", "user", "password", "enter"];
for (const id of fields.slice(0, 3)) $(id).value = localStorage.getItem(id) || $(id).value;
invoke("version").then(v => document.title = $("version").textContent = v);

function error(message = "") {
  $("error").hidden = !message;
  $("error").textContent = String(message);
}
function element(parent, tag, text) {
  const item = document.createElement(tag);
  item.textContent = text;
  parent.append(item);
  return item;
}

// Не оставляем на форме результат проверки другого узла или туннеля.
function clearReport() {
  $("report").replaceChildren();
  $("report").hidden = true;
}
$("ip").oninput = $("port").oninput = clearReport;
function lockConnection(busy) {
  for (const id of ["enter","vpn","test","ip","port","remember","forget","retryLogin","user","password"]) $(id).disabled = busy;
}
$("vpn").onclick = async () => {
  error();
  clearReport();
  lockConnection(true);
  try {
    await request(internal ? "disconnect" : "connect");
    internal = !internal;
    $("vpn").textContent = internal ? "Отключить WireGuard" : "Выбрать WireGuard .conf";
    $("hint").textContent = internal ? "Туннель запущен. Войдите для проверки сервера." : "Можно включить VPN на телефоне.";
  } catch (e) { error(e); }
  finally { lockConnection(false); }
};

// Пробелы могут быть частью пароля. Показываем предупреждение, но не меняем строку.
$("password").oninput = () => {
  const value = $("password").value;
  $("spaces").hidden = value === value.trim();
};
function hidePassword() {
  $("show").checked = false;
  $("password").type = "password";
}
$("show").onchange = () => { $("password").type = $("show").checked ? "text" : "password"; };

// Отказ при входе и отзыв действующего сеанса требуют разных действий.
// Не добавляем в ошибку тело запроса, пароль и ключ сеанса.
async function post(s, op, payload = {}) {
  const body = JSON.stringify(op === "login" ? {op, ...payload} : {op, token:s.token, ...payload});
  try {
    const data = {...s.endpoint,body};
    if (op === "sync") data.openChat = current?.id || "";
    if (op === "login") data.remember = s.remember;
    if (op === "sendfile") data.pickedId = payload.pickedId;
    return await request("post", data);
  } catch (e) {
    if (!String(e).includes("PIM_HTTP_401")) throw e;
    if (op === "login") throw "401 · Вход отклонён. Сверьте заглавные и строчные буквы логина с панелью, затем пароль и блокировку учётной записи.";
    throw "401 · Сервер отклонил сеанс после входа. Войдите снова.";
  }
}
function endpoint() {
  const ip = $("ip").value.trim(), port = Number($("port").value);
  if (!/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) ||
      ip.split(".").length !== 4 || ip.split(".").some(x => !/^(0|[1-9]\d{0,2})$/.test(x) || +x > 255) ||
      !/^\d+$/.test($("port").value.trim()) || !Number.isInteger(port) || port < 1 || port > 65535)
    throw "Укажите частный IPv4 и порт от 1 до 65535";
  if (port === 48884) throw "48884 — порт панели. Укажите порт сообщений из панели, обычно 8940.";
  return {ip,port,internal};
}

// Тест никогда не читает поля учётной записи и останавливается на первом сбое.
$("test").onclick = async () => {
  const report = $("report");
  clearReport();
  hidePassword();
  error();
  lockConnection(true);
  report.hidden = false;
  let step = 0, target, http;
  async function check(name, run) {
    const label = (++step) + ". " + name;
    const row = element(report,"div",label + " …");
    row.scrollIntoView({block:"nearest"});
    try {
      const detail = await run();
      row.textContent = label + " ✓ " + detail;
      row.className = "passed";
    } catch (e) {
      row.textContent = label + " ✕ " + String(e);
      row.className = "failed";
      throw e;
    }
  }
  const probe = stage => request("probe", {...target,stage});
  try {
    await check("Адрес и порт", () => {
      target = endpoint();
      return target.ip + ":" + target.port;
    });
    await check("VPN", async () => {
      await probe("vpn");
      return internal ? "Встроенный WireGuard активен" : "VPN доступен приложению";
    });
    await check("Маршрут", async () => {
      await probe("route");
      return "Адрес входит в маршруты VPN";
    });
    await check("TCP", async () => {
      await probe("tcp");
      return "Порт " + target.port + " принял соединение";
    });
    await check("HTTP", async () => {
      http = await probe("http");
      return "Получен ответ на POST /v1";
    });
    await check("API PIM", () => {
      if (!http.pim) throw "HTTP " + http.status + ". Ответ не распознан. Проверьте порт и версию pim-server.";
      return "Ответ соответствует pim-server";
    });
    element(report,"p","Соединение работает. Логин и пароль не проверялись.");
  } catch {
    element(report,"p","Тест остановлен на шаге " + step + ".");
  } finally {
    lockConnection(false);
    report.lastChild.scrollIntoView({block:"nearest"});
  }
};

$("enter").onclick = async () => {
  let target;
  try { target = endpoint(); } catch (e) { return error(e); }
  const user = $("user").value.trim();
  if (!user || !$("password").value) return error("Введите логин и пароль");
  if (!/^[\p{L}\p{N}_.-]+$/u.test(user) || new TextEncoder().encode(user).length > 64)
    return error("Проверьте логин. Допустимы буквы, цифры, точка, дефис и подчёркивание, до 64 байт.");
  hidePassword();
  $("password").oninput();
  error();
  clearReport();
  const s = {endpoint:target, user, remember:$("remember").checked};
  lockConnection(true);
  try {
    const result = await post(s, "login", {user, password:$("password").value});
    begin(s,result);
  } catch (e) { error(e); }
  finally { lockConnection(false); }
};

function begin(s,result) {
  if (!result.token) throw "Неверный ответ сервера";
  Object.assign(s,{token:result.token,chats:new Map(),cursor:0});
  $("password").value = "";
  $("spaces").hidden = true;
  // Старый клиент оставлял логин и адрес в localStorage. Теперь хранит только Android.
  for (const id of ["ip","port","user"]) localStorage.removeItem(id);
  session = s;
  $("delivery").open = false;
  $("deliveryStatus").textContent = "Фоновые уведомления · загрузка…";
  $("login").hidden = true;
  $("forget").hidden = !s.remember;
  $("retryLogin").hidden = !s.remember;
  $("exit").hidden = false;
  $("exit").textContent = s.remember ? "Выйти и забыть" : "Выйти";
  $("status").textContent = "Загружаем историю…";
  openChat(null);
  sync(s);
}

// После поднятия VPN Android может опубликовать маршрут с задержкой.
// Повторяем только сетевые ошибки, при отказе пароля сразу останавливаемся.
async function autoLogin() {
  error();
  clearReport();
  lockConnection(true);
  try {
    const saved = await request("restore");
    if (!saved?.user) return;
    $("retryLogin").hidden = $("forget").hidden = false;
    for (const id of ["ip","port","user"]) $(id).value = saved[id];
    internal = saved.internal;
    if (internal) {
      $("vpn").textContent = "Отключить WireGuard";
      $("hint").textContent = "Сохранённый туннель запущен.";
    }
    $("status").textContent = "Автоматический вход…";
    for (let attempt=0;attempt<5;attempt++) {
      try {
        const reply = await request("resumeLogin");
        const {ip,port,user,internal} = reply.account;
        begin({endpoint:{ip,port,internal},user,remember:true},reply);
        return;
      } catch(e) {
        if (String(e).includes("PIM_HTTP_401")) throw "Сохранённый вход отклонён. Введите актуальный пароль.";
        if (attempt===4 || !/VPN|маршрут/.test(String(e))) throw e;
        await new Promise(resolve=>setTimeout(resolve,750));
      }
    }
  } catch(e) {
    $("retryLogin").hidden = $("forget").hidden = false;
    $("status").textContent = "Автовход не выполнен";
    error(e);
  } finally { lockConnection(false); }
}
$("retryLogin").onclick = autoLogin;

function leave() {
  cancelVoice();
  request("discardChat",{id:""}).catch(()=>{});
  const s = session;
  session = null;
  $("delivery").hidden = true;
  if (s) request("notifications",{mode:"logout"}).catch(()=>{});
  clearTimeout(timer);
  current = null;
  $("draft").value = "";
  $("history").replaceChildren();
  $("list").replaceChildren();
  for (const id of ["list","back","history","compose","exit","tools"]) $(id).hidden = true;
  $("login").hidden = false;
  $("title").textContent = "PIM Chat";
  $("status").textContent = "Вход на сервер";
  error();
  if (s) post(s,"logout").catch(() => {});
}
$("exit").onclick = $("forget").onclick = async () => {
  leave();
  lockConnection(true);
  try {
    await request("forget");
    internal = false;
    $("retryLogin").hidden = $("forget").hidden = true;
    for (const id of ["ip","port","user"]) localStorage.removeItem(id);
    $("user").value = $("password").value = "";
    $("vpn").textContent = "Выбрать WireGuard .conf";
    $("hint").textContent = "Можно включить VPN на телефоне.";
  } catch(e) { $("forget").hidden = false; error(e); }
  finally { lockConnection(false); }
};
$("back").onclick = () => openChat(null);
window.pimBack = () => {
  if (!current) return false;
  openChat(null);
  return true;
};
function openChat(chat) {
  cancelVoice();
  current = chat;
  $("title").textContent = chat ? chat.name : "Чаты";
  $("list").hidden = !!chat;
  $("delivery").hidden = !!chat;
  $("back").hidden = $("history").hidden = $("compose").hidden = $("tools").hidden = !chat;
  $("draft").value = chat?.draft || "";
  $("send").disabled = !!chat?.sending;
  updateFile();
  render(true);
}

function render(force = false) {
  const s = session;
  if (!current) {
    const list = $("list");
    list.replaceChildren();
    const sorted = [...s.chats.values()].sort((a,b) => (b.last?.seq || 0) - (a.last?.seq || 0));
    if (!sorted.length) element(list,"p",s.ready ? "Пока нет собеседников" : "Загрузка…");
    for (const chat of sorted) {
      const row = element(list,"button","");
      row.className = "contact";
      element(row,"i",chat.group ? "#" : chat.name[0].toUpperCase());
      const box = element(row,"div","");
      element(box,"strong",chat.name);
      element(box,"small",chat.last ? chat.last.from + " · " + (chat.last.text || chat.last.file?.name || "Файл") : chat.group ? "Группа" : "Начать диалог");
      const n = chat.items.filter(m => m.seq > chat.read && m.from !== s.user).length;
      if (n) element(row,"b",n);
      row.onclick = () => openChat(chat);
    }
    return;
  }
  const h = $("history");
  const bottom = force || h.scrollHeight - h.scrollTop - h.clientHeight < 60;
  if (force) h.replaceChildren();
  for (const m of current.items.slice(h.childElementCount)) {
    const bubble = element(h,"article","");
    if (m.from === s.user) bubble.className = "mine";
    else if (current.group) element(bubble,"strong",m.from);
    if (m.task) element(bubble,"strong","Задача · " + m.task.title);
    bubble.append(document.createTextNode(m.text));
    if (m.file) fileActions(s,m,bubble);
    element(bubble,"small",new Date(m.at*1000).toLocaleString("ru",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"}));
  }
  if (bottom) h.scrollTop = h.scrollHeight;
  markRead();
}

// Не помечаем новые сообщения прочитанными, пока пользователь смотрит старые.
async function markRead() {
  const c = current, h = $("history"), s = session;
  if (!c?.last || c.read >= c.last.seq || c.reading || document.hidden ||
      h.scrollHeight - h.scrollTop - h.clientHeight > 30) return;
  const seq = c.last.seq;
  c.reading = true;
  try {
    await post(s,"read",{to:c.id,seq});
    c.read = Math.max(c.read,seq);
    if (session === s && !current) render();
  } catch { /* Повторим после следующей синхронизации. */ }
  finally { c.reading = false; }
}
$("history").onscroll = markRead;

// Первый запуск службы только после последней страницы истории.
// При возврате из системных настроек повторно проверяем разрешения.
async function delivery(s,mode) {
  if (!s?.loaded || s !== session || s.configuring) return;
  s.configuring = true;
  try {
    const r = await request("notifications",{mode,token:s.token,cursor:s.cursor});
    if (s !== session) return;
    s.enabled = r.enabled;
    $("deliveryStatus").textContent = !r.allowed ? "Уведомления запрещены · настроить" :
      !r.enabled ? "Фоновая доставка выключена" : !r.audible ? "Уведомления без звука" :
      !r.battery ? "Доставка включена · настроить батарею" : "Фоновая доставка · со звуком";
    $("toggleDelivery").textContent = r.enabled ? "Отключить" : "Включить";
    $("deliveryBattery").hidden = r.battery;
    $("deliveryTest").disabled = !r.allowed;
  } catch (e) {
    if (s === session) $("deliveryStatus").textContent = String(e);
  } finally { s.configuring = false; }
}
$("toggleDelivery").onclick = () => delivery(session,session?.enabled ? "disable" : "enable");
$("deliverySound").onclick = () => delivery(session,"sound");
$("deliveryTest").onclick = () => delivery(session,"test");
$("deliveryBattery").onclick = () => delivery(session,"battery");

async function sync(s) {
  if (!s || session !== s || s.busy || document.hidden) return;
  clearTimeout(timer);
  s.busy = true;
  let delay = 3000;
  try {
    const r = await post(s,"sync",{after:s.cursor});
    if (session !== s) return;
    function add(id,name,group) {
      if (!s.chats.has(id)) s.chats.set(id,{id,name,group,items:[],read:0});
      const c = s.chats.get(id);
      c.read = Math.max(c.read,Number.isInteger(r.read[id]) ? r.read[id] : 0);
    }
    for (const id of r.users) if (id !== s.user) add(id,id,false);
    for (const [id,g] of Object.entries(r.groups)) add("@"+id,g.name,true);
    for (const m of r.messages) {
      const c = s.chats.get(m.to === s.user ? m.from : m.to);
      if (c && (!c.last || c.last.seq < m.seq)) {
        c.items.push(m);
        c.last = m;
      }
    }
    s.cursor = r.cursor;
    s.ready = true;
    if (!r.more && !s.loaded && !document.hidden) {
      s.loaded = true;
      delivery(s,"start");
    }
    // Успешная синхронизация завершает восстановление. Следующий перезапуск
    // сервера снова разрешит одну попытку входа вместо бесконечного цикла.
    s.renewing = false;
    if (r.more) delay = 0;
    $("status").textContent = s.user + (r.more ? " · Загрузка…" : " · В сети");
    render();
  } catch (e) {
    if (session !== s) return;
    if (String(e).startsWith("401 ·")) {
      // После перезапуска сервера меняем только собственный ключ, сохраняя черновики.
      if (s.remember && !s.renewing) {
        s.renewing = true;
        try {
          const r = await request("resumeLogin");
          if (session !== s) return;
          if (!r.token || r.account.user!==s.user || r.account.ip!==s.endpoint.ip ||
              r.account.port!==s.endpoint.port) throw "Другой аккаунт";
          s.token = r.token;
          s.loaded = false;
          delay = 0;
          return;
        } catch { if (session!==s) return; }
      }
      leave(); error(e);
    }
    else $("status").textContent = "Нет связи · повтор через 3 с";
  } finally {
    s.busy = false;
    if (session === s) timer = setTimeout(() => sync(s),delay);
  }
}
document.onvisibilitychange = () => {
  if (document.hidden) { hidePassword(); cancelVoice(); }
  else { delivery(session,"start"); sync(session); }
};

// В памяти интерфейса только имя и одноразовый идентификатор Android.
function updateFile() {
  const file = current?.file;
  $("selectedFile").hidden = !file;
  $("selectedFile").textContent = file ? "× " + file.name : "";
  for (const id of ["attach","photo","selectedFile"]) $(id).disabled = !!current?.sending;
}
async function pickFile(image) {
  const c=current;
  if (!c || c.sending) return;
  error();
  try {
    const file = await request("pickChat",{image});
    if (!file.id) return;
    if (current!==c || c.sending) return await request("discardChat",{id:file.id});
    if (c.file) request("discardChat",{id:c.file.id}).catch(()=>{});
    c.file = file;
    c.retry = null;
    updateFile();
  } catch(e) { error(e); }
}
$("attach").onclick = ()=>pickFile(false);
$("photo").onclick = ()=>pickFile(true);
$("selectedFile").onclick = ()=>{
  if (!current?.file || current.sending) return;
  request("discardChat",{id:current.file.id}).catch(()=>{});
  current.file = current.retry = null;
  updateFile();
};

function fileActions(s,m,bubble) {
  for (const preview of [false,true]) {
    if (preview && !/\.(jpe?g|png|gif|webp|heic|heif)$/i.test(m.file.name)) continue;
    const button=element(bubble,"button",preview ? "Показать фото" :
      "↓ "+m.file.name+" · "+Math.ceil(m.file.size/1024)+" КБ");
    button.onclick=async()=>{
      error();
      button.disabled=true;
      try {
        const reply=await request(preview?"showChat":"saveChat",{
          ...s.endpoint,name:m.file.name,size:m.file.size,
          body:JSON.stringify({op:"chatfile",seq:m.seq,token:s.token})
        });
        if (preview && button.isConnected && session===s) {
          const img=new Image();
          img.src="data:image/jpeg;base64,"+reply.jpeg;
          img.alt=m.file.name;
          button.replaceWith(img);
        }
      } catch(e) { if (session===s) error(e); }
      finally { button.disabled=false; }
    };
  }
}

// Результат позднего распознавания не должен попасть в другую переписку.
let speech=null;
function cancelVoice() {
  if (!speech) return;
  clearInterval(speech.timer);
  if (speech.recording) request("cancelAudio").catch(()=>{});
  speech=null;
  $("voice").textContent="🎙 Диктовать";
  $("voice").classList.remove("recording");
}
$("voice").onclick=async()=>{
  if (!current) return;
  error();
  if (!speech) {
    const job=speech={chat:current};
    $("voice").textContent="Микрофон…";
    try {
      await request("startAudio");
      if (speech!==job || current!==job.chat) return await request("cancelAudio");
      job.recording=true;
      $("voice").classList.add("recording");
      $("voice").textContent="Стоп · 60";
      const start=Date.now();
      job.timer=setInterval(()=>{
        const seconds=60-Math.floor((Date.now()-start)/1000);
        if (seconds<=0) $("voice").click();
        else $("voice").textContent="Стоп · "+seconds;
      },500);
    } catch(e) { if (speech===job) { cancelVoice(); error(e); } }
    return;
  }
  const job=speech;
  if (!job.recording) return;
  job.recording=false;
  clearInterval(job.timer);
  $("voice").textContent="Распознаю…";
  try {
    const text=(await request("transcribe")).trim();
    if (speech!==job || current!==job.chat) return;
    if (!text) return error("Речь не распознана. Попробуйте ещё раз.");
    const field=$("draft"),a=field.selectionStart,b=field.selectionEnd;
    const before=a && !/\s/.test(field.value[a-1]) ? " " : "";
    const after=b<field.value.length && !/^[\s.,!?]/.test(field.value[b]) ? " " : "";
    field.setRangeText(before+text+after,a,b,"end");
    field.oninput();
    field.focus();
  } catch(e) { if (speech===job) error(e); }
  finally { if (speech===job) cancelVoice(); }
};
$("draft").oninput = () => { current.draft = $("draft").value; };
// В старых WebView randomUUID недоступен. Формируем UUID v4 из системных случайных байтов.
function messageId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (b,i) => ([4,6,8,10].includes(i) ? "-" : "") + b.toString(16).padStart(2,"0")).join("");
}
$("send").onclick = async () => {
  const c = current, s = session, text = c.draft || "", file = c.file;
  if (speech || (!text.trim() && !file) || c.sending) return;
  if (new TextEncoder().encode(text).length > 32768) return error("Сообщение длиннее 32 КБ");
  // При потере ответа повторяем тот же UUID, сервер устранит дубль.
  if (c.retry?.text !== text) c.retry = {id:messageId(),to:c.id,text,pickedId:file?.id};
  c.sending = $("send").disabled = true;
  updateFile();
  error();
  try {
    await post(s,file?"sendfile":"send",c.retry);
    if (file) request("discardChat",{id:file.id}).catch(()=>{});
    c.file = null;
    c.retry = null;
    if (c.draft === text) c.draft = "";
    if (current === c) $("draft").value = c.draft || "";
    sync(s);
  } catch (e) { if (session === s) error(e); }
  finally {
    c.sending = false;
    if (current === c) { $("send").disabled = false; updateFile(); }
  }
};
document.onkeydown = e => {
  if (e.key !== "Enter" || e.isComposing) return;
  if (e.ctrlKey) {
    e.preventDefault();
    if (current) $("send").click();
    else if (!session) $("enter").click();
  } else if (fields.includes(e.target.id) && e.target.tagName === "INPUT") {
    e.preventDefault();
    $(fields[fields.indexOf(e.target.id)+1]).focus();
  }
};
autoLogin();
