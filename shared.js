// Один клиент для локального сервера .NET и статического сайта с Supabase.
window.sharedBoard = (() => {
  const lan = document.currentScript.dataset.lan;
  const params = new URLSearchParams(location.hash.slice(1));
  const cloud = !lan && params.has("sb");
  if(!lan) window.addEventListener("hashchange",()=>location.reload());
  if (!lan && !cloud) {
    const connect = document.createElement("details");
    connect.innerHTML = `
      <summary style="cursor:pointer;margin:12px 0;color:#116b7c;font-weight:600">Подключить Supabase</summary>
      <label>Project URL<input id="sbUrl" placeholder="https://….supabase.co" autocomplete="off"></label>
      <label>Publishable key<input id="sbKey" placeholder="sb_publishable_…" autocomplete="off"></label>
      <label>Код комнаты из SQL Editor<input type="password" id="sbRoom" autocomplete="off"></label>
      <p role="alert" id="sbError"></p>
      <button type="button" id="sbConnect">Создать ссылку на доску</button>
      <p>Понадобится схема из файла chattern.sql. Вставляйте только публичный ключ проекта.</p>`;
    byId("login").after(connect);
    connect.addEventListener("keydown",event=>{
      if(event.key==="Enter") byId("sbConnect").click();
    });
    byId("sbConnect").onclick=()=>{
      const url=byId("sbUrl").value.trim().match(/^https:\/\/([a-z0-9]{12,40})\.supabase\.co\/?$/);
      const key=byId("sbKey").value.trim(), room=byId("sbRoom").value.trim();
      const message=byId("sbError");
      if(!url) return message.textContent="Укажите URL проекта вида https://….supabase.co";
      if(!validKey(key)) return message.textContent="Нужен публичный ключ sb_publishable_…";
      if(!validRoom(room)) return message.textContent="Скопируйте room_invitation из результата SQL.";
      const hash=new URLSearchParams({sb:url[1],key,room});
      location.replace(location.href.split("#")[0]+"#"+hash);
    };
    return;
  }
  function validKey(key) { return /^sb_publishable_[A-Za-z0-9_-]{10,180}$/.test(key||""); }
  function validRoom(value) { return /^[0-9a-f]{64}$/.test(value||""); }
  const project=params.get("sb"), apiKey=params.get("key");
  const invite = cloud ? params.get("room") : location.hash.slice(1);
  const endpoint = cloud ? "https://"+project+".supabase.co/rest/v1/rpc/chattern_room" : "/api/room";
  const shareUrl = cloud ? location.href : lan + "/chattern.html#" + invite;
  const known = new Map();
  let epoch="", since=0, started=false, busy=false, dirty=false, timer, error="", serial=0;
  const status=byId("saved");
  const loginNote=byId("login").querySelector("p");
  loginNote.textContent="Общая доска DeskFilipp. Все по ссылке могут менять рисунки. На сервере сохраняются имена, настройки, доска и последние 50 сообщений. Выберите своё имя.";
  byId("clearInfo").closest("dialog").querySelector("h1").textContent="Очистить доску у всех участников?";
  const share=document.createElement("button");
  share.textContent="Ссылка на доску";
  share.style.width="100%";
  share.onclick=async()=>{
    try {
      await navigator.clipboard.writeText(shareUrl);
      notify("Ссылка скопирована.");
    } catch { prompt("Скопируйте ссылку для участников",shareUrl); }
  };
  status.before(share);

  async function request(op,fields={},keepalive=false) {
    if(cloud && (!/^[a-z0-9]{12,40}$/.test(project) || !validKey(apiKey) || !validRoom(invite)))
      throw Error("Ссылка Supabase неполная. Откройте полное приглашение.");
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),12000);
    try {
      const packet={id:sessionId,name:username,...fields,op};
      const response=await fetch(endpoint,{
        method:"POST",keepalive,credentials:"omit",referrerPolicy:"no-referrer",
        headers:{"Content-Type":"application/json",...(cloud?{apikey:apiKey}:{"X-Room":invite})},
        body:JSON.stringify(cloud ? {invitation:invite,packet} : packet),
        signal:controller.signal
      });
      if(!response.ok) throw Error(response.status===401 || response.status===403?"Проверьте ключ и приглашение.":
        cloud && response.status===404?"Выполните chattern.sql в SQL Editor проекта Supabase.":
        response.status===413?"Объём изменений превышает лимит сервера.":
        response.status===400?"Сервер не принял формат данных.":"Сервер недоступен.");
      return await response.json();
    } finally {clearTimeout(timeout);}
  }

  function objects() {
    return [...strokes,...pastedImages];
  }
  function snapshot() {
    const data=notebookData();
    const values=data.lines.concat(data.images);
    return new Map(objects().map((obj,i)=>{
      obj.syncId ||= sessionId+"-"+(++serial);
      return [obj.syncId,JSON.stringify(values[i])];
    }));
  }
  function collect() {
    const now=snapshot(), changes=[];
    for(const [id,value] of now) {
      if(known.get(id)!==value) changes.push({id,value:JSON.parse(value)});
    }
    for(const id of known.keys()) if(!now.has(id)) changes.push({id,value:null});
    return {now,changes};
  }

  function apply(data,sent) {
    const current=new Map(objects().map(obj=>[obj.syncId,obj]));
    const live=dirty?snapshot():null;
    const conflicts=new Set(data.conflicts), skipped=new Set();
    if(epoch && data.epoch!==epoch) {
      const included=new Set(data.changes.map(c=>c.id));
      for(const id of known.keys()) if(!included.has(id)) data.changes.push({id,value:null});
    }
    for(const {id,value} of data.changes) {
      const obj=current.get(id);
      // Не заменяем объект, который успели снова поправить во время запроса.
      const newer=live && live.get(id)!==(sent || known).get(id);
      const ack=sent && !conflicts.has(id) && (value===null?!sent.has(id):sent.has(id)&&sent.get(id)!==known.get(id));
      if(value===null) known.delete(id);
      else known.set(id,ack?sent.get(id):JSON.stringify(value));
      if(newer) skipped.add(id);
      if(ack || newer) continue;
      if(obj) {
        if(selected.includes(obj)) {
          selected=selected.filter(o=>o!==obj);
          showSelection();
        }
        if(obj===cutTarget) setTool("select");
        const list=obj.points?strokes:pastedImages;
        list.splice(list.indexOf(obj),1);
        obj.element.remove();
      }
      if(value!==null) {
        const image=typeof value.url==="string";
        const list=image?pastedImages:strokes;
        const before=list.length;
        try {
          restoreObjects({lines:image?[]:[value],images:image?[value]:[]});
          if(list.length>before) list.at(-1).syncId=id;
        } catch {
          while(list.length>before) list.pop().element.remove();
          notify("Один объект не удалось отобразить.");
        }
      }
    }
    if(data.changes.length) {
      // Для сравнения используем формат клиента, в том числе значения по умолчанию.
      const normalized=snapshot();
      historyBase=boardState();
      for(const {id,value} of data.changes) {
        if(value && normalized.has(id) && !skipped.has(id))
          known.set(id,normalized.get(id));
      }
    }
    if(conflicts.size) notify("Этот объект уже изменил другой участник. Показана версия сервера.");
    since=data.revision;
    epoch=data.epoch;
  }
  function schedule(delay) {
    clearTimeout(timer);
    timer=setTimeout(sync,delay);
  }
  async function sync() {
    if(!started || busy) return;
    if(gesture || pendingSave) return schedule(120);
    busy=true;
    const sending=dirty;
    dirty=false;
    try {
      const {now,changes}=sending?collect():{changes:[]};
      const data=await request("sync",{epoch,since,camera:cameraId,changes});
      while(gesture || editing || pendingSave) await new Promise(resolve=>setTimeout(resolve,80));
      apply(data,now);
      error="";
      status.textContent=dirty?"Сохранение…":"Общая доска · сохранено";
    } catch(e) {
      dirty ||= sending;
      if(!error) notify("Нет синхронизации. Не закрывайте вкладку до восстановления связи.");
      error=e.message;
      status.textContent="Не синхронизировано. "+error;
    } finally {
      busy=false;
      schedule(error?3000:dirty?10:cloud?(document.hidden?10000:1100):650);
    }
  }
  // Supabase Realtime Broadcast: координаты не записываются в таблицы.
  let socket, topic, ready=false, retry, heartbeat, ref=0, backoff=1500;
  function emit(event,payload,destination=topic) {
    if(socket?.readyState===WebSocket.OPEN)
      socket.send(JSON.stringify({topic:destination,event,payload,ref:String(++ref)}));
  }
  function connectPointers() {
    if(socket || !topic) return;
    const ws=socket=new WebSocket("wss://"+project+".supabase.co/realtime/v1/websocket?apikey="+apiKey+"&vsn=1.0.0");
    ws.onopen=()=>{
      emit("phx_join",{config:{broadcast:{self:false,ack:false},presence:{enabled:false},postgres_changes:[],private:false}});
      heartbeat=setInterval(()=>emit("heartbeat",{},"phoenix"),20000);
    };
    ws.onmessage=({data})=>{
      let msg;
      try { msg=JSON.parse(data); } catch { return; }
      if(msg?.topic!==topic) return;
      if(msg.event==="phx_reply") {
        if(msg.payload?.status!=="ok") return ws.close();
        ready=true;
        backoff=1500;
      }
      if(msg.event==="phx_error" || msg.event==="phx_close") ws.close();
      if(msg.event==="broadcast" && msg.payload?.event==="pointer") receivePointer(msg.payload.payload);
    };
    ws.onclose=()=>{
      clearInterval(heartbeat);
      ready=false;
      socket=null;
      if(!document.hidden) retry=setTimeout(connectPointers,backoff);
      backoff=Math.min(60000,backoff*2);
    };
  }
  async function startPointers() {
    // Не передаём приглашение комнаты в имени канала.
    const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode("pointer:"+invite));
    topic="realtime:cursor-"+Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,"0")).join("");
    connectPointers();
    document.addEventListener("visibilitychange",()=>{
      clearTimeout(retry);
      if(document.hidden) socket?.close();
      else connectPointers();
    });
  }
  function pointer(data) {
    if(ready && socket.bufferedAmount<4096) emit("broadcast",{type:"broadcast",event:"pointer",payload:data});
  }
  async function join() {
    if(!invite) throw Error("Откройте полную ссылку приглашения.");
    const profile=await request("profile");
    if(profile.frame) applyFrame(profile.frame.color,profile.frame.size,profile.frame.grid);
    const data=await request("sync",{epoch:"",since:0,changes:[]});
    apply(data);
    status.textContent="Общая доска · сохранено";
    started=true;
    if(cloud) startPointers().catch(()=>console.warn("Канал курсоров недоступен"));
    schedule(650);
  }
  window.addEventListener("beforeunload",e=>{
    if(started && (dirty || pendingSave || editing || status.textContent==="Сохранение…")) {
      e.preventDefault();e.returnValue="";
    }
  });
  window.addEventListener("pagehide",()=>{
    if(started) request("leave",{},true).catch(()=>{});
  });
  return {request,join,pointer,save(){dirty=true;status.textContent="Сохранение…";schedule(0);}};
})();

