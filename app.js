const $ = s => document.querySelector(s);
const show = id => document.querySelectorAll('.screen')
  .forEach(e => e.hidden = e.id !== id);
const status = t => $('#st').textContent = t;

let ws, pc, stream, role;
let pending = [];

function send(m) {
  if (ws && ws.readyState === 1)
    ws.send(JSON.stringify(m));
}

function connect(action) {
  ws = new WebSocket(
    (location.protocol === 'https:' ? 'wss://' : 'ws://')
    + location.host
  );
  ws.onopen = () => send(action);
  ws.onerror = () => status('خطأ في الاتصال');
  ws.onclose = () => status('انقطع الاتصال');
  ws.onmessage = async e => {
    try {
      const m = JSON.parse(e.data);
      if (m.type === 'created') {
        $('#code').textContent = m.code;
        $('#codeBox').hidden = false;
        status('بانتظار الآيباد');
      }
      if (m.type === 'joined')
        status('بانتظار الفيديو');
      if (m.type === 'peer-joined') {
        pending = [];
        makePC();
        await pc.setLocalDescription(await pc.createOffer());
        send({type:'offer', sdp:pc.localDescription});
      }
      if (m.type === 'offer') {
        makePC();
        await pc.setRemoteDescription(m.sdp);
        await flushICE();
        await pc.setLocalDescription(await pc.createAnswer());
        send({type:'answer', sdp:pc.localDescription});
      }
      if (m.type === 'answer') {
        await pc.setRemoteDescription(m.sdp);
        await flushICE();
      }
      if (m.type === 'ice') {
        if (pc && pc.remoteDescription)
          await pc.addIceCandidate(m.c);
        else pending.push(m.c);
      }
      if (m.type === 'error') {
        alert(m.message);
        ws.close();
        if (role === 'receiver') show('join');
      }
      if (m.type === 'peer-left')
        status('غادر الجهاز الآخر');
    } catch(e) {
      status('خطأ: ' + e.message);
    }
  };
}

async function flushICE() {
  for (const c of pending)
    await pc.addIceCandidate(c).catch(()=>{});
  pending = [];
}

function makePC() {
  if (pc) pc.close();
  pc = new RTCPeerConnection({
    iceServers:[
      {urls:'stun:stun.l.google.com:19302'}
    ]
  });
  pc.onicecandidate = e => {
    if(e.candidate)
      send({type:'ice', c:e.candidate});
  };
  pc.onconnectionstatechange = () => {
    status(pc.connectionState === 'connected'
      ? 'متصل مباشرة' : pc.connectionState);
  };
  if(role === 'sender') {
    stream.getTracks().forEach(t=>pc.addTrack(t,stream));
  } else {
    pc.ontrack = e => {
      $('#rv').srcObject = e.streams[0];
      $('#rv').play().catch(()=>{});
    };
  }
}

$('#btnSender').onclick = () => {
  role='sender';
  show('sender');
};

$('#startCam').onclick = async () => {
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video:{
        facingMode:{ideal:'environment'},
        width:{ideal:1280},
        height:{ideal:720}
      },
      audio:false
    });
    $('#preview').srcObject = stream;
    $('#startCam').hidden = true;
    connect({type:'create'});
    try {
      await navigator.wakeLock?.request('screen');
    } catch {}
  } catch(e) {
    alert('تعذر تشغيل الكاميرا: '+e.message);
  }
};

$('#btnReceiver').onclick = () => {
  role='receiver';
  show('join');
};

$('#btnJoin').onclick = () => {
  const code = $('#codeIn').value.trim();
  if(!/^\d{6}$/.test(code))
    return alert('أدخل الرمز من 6 أرقام');
  pending=[];
  show('receiver');
  connect({type:'join',code});
};

const video=$('#rv');
const heat=$('#heat');
const ctx=heat.getContext('2d');
const off=document.createElement('canvas');
const oc=off.getContext('2d',{willReadFrequently:true});

let W=320,H=0,mean,variance;
let frozen=false,last=0;
let history=[],total=0,count=0,maximum=0;
let roi=null,drag=null;

function reset(){
  mean=null;
  variance=null;
  history=[];
  total=count=maximum=0;
  ['sCur','sAvg','sMax'].forEach(id=>$('#'+id).textContent='0');
}
$('#reset').onclick=reset;
$('#roiClr').onclick=()=>{roi=null;reset();};
$('#freeze').onclick=e=>{
  frozen=!frozen;
  e.target.textContent=frozen?'استئناف':'إيقاف مؤقت';
};

function params(){
  return {
    gain:+$('#gain').value,
    win:+$('#win').value,
    blur:+$('#blur').value
  };
}
function labels(){
  const p=params();
  $('#vGain').textContent=p.gain;
  $('#vWin').textContent=p.win;
  $('#vBlur').textContent=p.blur;
}
['gain','win','blur'].forEach(id=>$('#'+id).oninput=labels);
labels();

function color(t){
  const c=x=>Math.max(0,Math.min(1,x))*255;
  return [
    c(1.5-Math.abs(4*t-3)),
    c(1.5-Math.abs(4*t-2)),
    c(1.5-Math.abs(4*t-1))
  ];
}

function loop(t){
  requestAnimationFrame(loop);
  if(frozen || video.readyState<2 || t-last<60)return;
  const dt=Math.min(0.2,(t-last)/1000);
  last=t;
  const h=Math.round(W*video.videoHeight/video.videoWidth);
  if(!h)return;
  if(H!==h){
    H=h;
    heat.width=off.width=W;
    heat.height=off.height=H;
    roi=null;
    reset();
  }

  const p=params();
  oc.filter=p.blur?'blur('+p.blur+'px)':'none';
  oc.drawImage(video,0,0,W,H);
  oc.filter='none';

  const d=oc.getImageData(0,0,W,H).data;
  const img=ctx.createImageData(W,H);
  const n=W*H;
  const first=!mean;

  if(first){
    mean=new Float32Array(n);
    variance=new Float32Array(n);
  }

  const a=1-Math.exp(-dt/p.win);
  let sum=0,used=0;

  for(let i=0;i<n;i++){
    const j=i*4;
    const x=.299*d[j]+.587*d[j+1]+.114*d[j+2];
    if(first)mean[i]=x;
    const delta=x-mean[i];
    mean[i]+=a*delta;
    variance[i]=(1-a)*(variance[i]+a*delta*delta);
    const sd=Math.sqrt(Math.max(0,variance[i]));
    const rgb=color(Math.min(1,sd*p.gain/100));
    const px=i%W,py=Math.floor(i/W);
    const inside=!roi || (
      px>=roi.x && px<roi.x+roi.w &&
      py>=roi.y && py<roi.y+roi.h
    );
    const f=inside?1:.3;
    img.data[j]=rgb[0]*f;
    img.data[j+1]=rgb[1]*f;
    img.data[j+2]=rgb[2]*f;
    img.data[j+3]=255;
    if(inside){sum+=sd;used++;}
  }

  ctx.putImageData(img,0,0);
  if(roi){
    ctx.strokeStyle='white';
    ctx.strokeRect(roi.x,roi.y,roi.w,roi.h);
  }

  const value=used?sum/used:0;
  history.push(value);
  if(history.length>300)history.shift();
  total+=value;
  count++;
  maximum=Math.max(maximum,value);
  $('#sCur').textContent=value.toFixed(2);
  $('#sAvg').textContent=(total/count).toFixed(2);
  $('#sMax').textContent=maximum.toFixed(2);
  chart();
}

function chart(){
  const c=$('#chart'),g=c.getContext('2d');
  g.fillStyle='#0b1220';
  g.fillRect(0,0,c.width,c.height);
  const max=Math.max(1,...history)*1.1;
  g.font='14px sans-serif';
  g.fillStyle='#aabbd0';
  for(let i=0;i<=4;i++){
    const y=10+i*45;
    g.strokeStyle='#243049';
    g.beginPath();
    g.moveTo(45,y);
    g.lineTo(890,y);
    g.stroke();
    g.fillText((max*(1-i/4)).toFixed(1),5,y+5);
  }
  g.strokeStyle='#38bdf8';
  g.lineWidth=2;
  g.beginPath();
  history.forEach((v,i)=>{
    const x=45+i*845/299;
    const y=190-v/max*180;
    i?g.lineTo(x,y):g.moveTo(x,y);
  });
  g.stroke();
  g.fillText('الزمن',450,215);
}

function point(e){
  const b=heat.getBoundingClientRect();
  return {
    x:Math.max(0,Math.min(W,(e.clientX-b.left)*W/b.width)),
    y:Math.max(0,Math.min(H,(e.clientY-b.top)*H/b.height))
  };
}
heat.onpointerdown=e=>{
  if(!H)return;
  drag=point(e);
  heat.setPointerCapture(e.pointerId);
};
heat.onpointermove=e=>{
  if(!drag)return;
  const p=point(e);
  roi={
    x:Math.min(p.x,drag.x),
    y:Math.min(p.y,drag.y),
    w:Math.abs(p.x-drag.x),
    h:Math.abs(p.y-drag.y)
  };
};
heat.onpointerup=()=>{
  drag=null;
  if(roi&&(roi.w<4||roi.h<4))roi=null;
  reset();
};
heat.onpointercancel=()=>drag=null;

$('#save').onclick=()=>{
  if(!H)return alert('لا توجد نتائج بعد');
  const c=document.createElement('canvas');
  c.width=1000;
  const ih=470*H/W;
  c.height=Math.ceil(ih+380);
  const g=c.getContext('2d');
  g.fillStyle='#0b1220';
  g.fillRect(0,0,c.width,c.height);
  g.fillStyle='white';
  g.font='24px sans-serif';
  g.textAlign='center';
  g.fillText('نظام تحليل التداخل الموجي',500,35);
  g.font='16px sans-serif';
  g.fillText('الفيديو الأصلي',255,65);
  g.fillText('الخريطة الحرارية',745,65);
  g.drawImage(off,20,80,470,ih);
  g.drawImage(heat,510,80,470,ih);
  g.drawImage($('#chart'),50,ih+100,900,220);
  g.fillText('متوسط تغير الإضاءة: '+$('#sAvg').textContent,500,ih+350);
  c.toBlob(b=>{
    if(!b)return;
    const url=URL.createObjectURL(b);
    const a=document.createElement('a');
    a.href=url;
    a.download='wave-result.png';
    a.click();
    setTimeout(()=>URL.revokeObjectURL(url),10000);
  });
};

requestAnimationFrame(loop);
