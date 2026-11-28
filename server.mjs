import {createServer} from 'node:http';
import {randomBytes,createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';

const db=new DatabaseSync(process.env.STUDY_DB || 'study-room.sqlite');
db.exec(`
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, name TEXT, digest TEXT UNIQUE, seen INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS links(sender TEXT, receiver TEXT, accepted INTEGER DEFAULT 0, PRIMARY KEY(sender,receiver));
CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY, owner TEXT, name TEXT);
CREATE TABLE IF NOT EXISTS members(room TEXT, user TEXT, joined INTEGER DEFAULT 0, connection TEXT, PRIMARY KEY(room,user));
CREATE TABLE IF NOT EXISTS signals(id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT, sender TEXT, receiver TEXT, payload TEXT, created INTEGER, senderConnection TEXT);
`);
const query=(sql,...args)=>db.prepare(sql).all(...args);
const one=(sql,...args)=>db.prepare(sql).get(...args);
const run=(sql,...args)=>db.prepare(sql).run(...args);
const hash=value=>createHash('sha256').update(value).digest('hex');
const fresh=()=>Date.now()-15000;
const active=(room,user)=>one('SELECT 1 FROM members WHERE room=? AND user=? AND joined>?',room,user,fresh());
const friendship=(a,b)=>one('SELECT * FROM links WHERE (sender=? AND receiver=?) OR (sender=? AND receiver=?)',a,b,b,a);
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
const clean=(s,max)=>typeof s==='string'?s.trim().slice(0,max):'';
const id=(bytes)=>randomBytes(bytes).toString('hex').toUpperCase();
const ice=process.env.ICE_SERVERS ? JSON.parse(process.env.ICE_SERVERS) : [{urls:'stun:stun.l.google.com:19302'}];
const origins=new Set((process.env.SITE_ORIGINS||'https://gnsrua.github.io').split(',').map(x=>x.trim()));
const registrations=new Map();
setInterval(()=>{
  run('DELETE FROM signals WHERE created<?',Date.now()-120000);
  for(const [ip,stamp] of registrations) if(Date.now()-stamp>60000) registrations.delete(ip);
},60000).unref();

async function body(req){
  const chunks=[];
  let size=0;
  for await(const chunk of req){
    if((size+=chunk.length)>64000) fail(413,'요청 데이터가 너무 커.');
    chunks.push(chunk);
  }
  try{return JSON.parse(Buffer.concat(chunks).toString()||'{}');}
  catch{fail(400,'요청 내용을 읽을 수 없어.');}
}

const staticFiles=new Set(['room.html','room.js','room.css','lecture.html']);
const mime={html:'text/html',js:'text/javascript',css:'text/css'};
async function handle(req,res){
  const {pathname}=new URL(req.url,'http://localhost');
  const origin=req.headers.origin;
  if(origin && origins.has(origin)){
    res.setHeader('Access-Control-Allow-Origin',origin);
    res.setHeader('Vary','Origin');
  }
  res.setHeader('X-Content-Type-Options','nosniff');
  if(req.method==='OPTIONS'){
    if(!origins.has(origin)) fail(403,'허용되지 않은 사이트야.');
    res.writeHead(204,{'Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type, Authorization'}).end();
    return;
  }
  if(!pathname.startsWith('/api/')){
    const file=pathname==='/'?'room.html':pathname.slice(1);
    if(req.method!=='GET'||!staticFiles.has(file)) fail(404,'페이지를 찾을 수 없어.');
    const data=await readFile(new URL(file,import.meta.url));
    res.writeHead(200,{'Content-Type':mime[file.split('.').pop()]+'; charset=utf-8'}).end(data);
    return;
  }
  res.setHeader('Cache-Control','no-store');
  const route=pathname.slice(5);
  if(req.method==='GET' && route==='health') return {ok:true};
  if(req.method!=='POST') fail(405,'지원하지 않는 요청이야.');
  const data=await body(req);
  if(!data || typeof data!=='object' || Array.isArray(data)) fail(400,'요청 내용을 확인해 줘.');
  if(route==='register'){
    const name=clean(data.name,20);
    if(!name) fail(400,'닉네임을 입력해 줘.');
    const ip=req.socket.remoteAddress;
    if(Date.now()-(registrations.get(ip)||0)<1000) fail(429,'잠깐 뒤 다시 시도해 줘.');
    registrations.set(ip,Date.now());
    const user=id(5),token=id(32);
    run('INSERT INTO users(id,name,digest,seen) VALUES(?,?,?,?)',user,name,hash(token),Date.now());
    return {id:user,token,name};
  }
  const token=String(req.headers.authorization||'').replace(/^Bearer /,'');
  const me=one('SELECT id,name FROM users WHERE digest=?',hash(token));
  if(!me) fail(401,'이 기기의 계정을 찾을 수 없어.');
  const user=me.id;
  const now=Date.now();
  run('UPDATE users SET seen=? WHERE id=?',now,user);
  const room=clean(data.room,24);
  const friend=clean(data.friend,10).toUpperCase();
  if(route==='state'){
    const friends=query(`SELECT u.id,u.name,u.seen,l.accepted,l.receiver=? AS incoming,
      EXISTS(SELECT 1 FROM members m WHERE m.user=u.id AND m.joined>?) AS inCall
      FROM links l JOIN users u ON u.id=CASE WHEN l.sender=? THEN l.receiver ELSE l.sender END
      WHERE l.sender=? OR l.receiver=? ORDER BY u.name`,user,fresh(),user,user,user);
    const rooms=query(`SELECT r.id,r.name,u.name AS owner,(SELECT COUNT(*) FROM members x WHERE x.room=r.id AND x.joined>?) AS online
      FROM members m JOIN rooms r ON r.id=m.room JOIN users u ON u.id=r.owner WHERE m.user=? ORDER BY r.rowid DESC`,fresh(),user);
    return {me,friends,rooms,now};
  }
  if(route==='request'){
    if(!friend||friend===user||!one('SELECT 1 FROM users WHERE id=?',friend)) fail(404,'친구 코드를 확인해 줘.');
    if(friendship(user,friend)) fail(409,'이미 추가했거나 요청이 있어.');
    run('INSERT INTO links(sender,receiver) VALUES(?,?)',user,friend);
    return {ok:true};
  }
  if(route==='accept'||route==='decline'){
    const link=one('SELECT * FROM links WHERE sender=? AND receiver=? AND accepted=0',friend,user);
    if(!link) fail(404,'받은 요청을 찾을 수 없어.');
    if(route==='accept') run('UPDATE links SET accepted=1 WHERE sender=? AND receiver=?',friend,user);
    else run('DELETE FROM links WHERE sender=? AND receiver=?',friend,user);
    return {ok:true};
  }
  if(route==='create'){
    const name=clean(data.name,50);
    const invited=[...new Set(Array.isArray(data.friends)?data.friends:[])];
    if(!name||!invited.length||invited.length>3) fail(400,'방 이름과 친구 1~3명을 선택해 줘.');
    if(!invited.every(x=>typeof x==='string'&&friendship(user,x)?.accepted)) fail(403,'수락한 친구만 초대할 수 있어.');
    const created=id(12);
    db.exec('BEGIN');
    try{
      run('INSERT INTO rooms VALUES(?,?,?)',created,user,name);
      for(const person of [user,...invited]) run('INSERT INTO members(room,user) VALUES(?,?)',created,person);
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    return {room:created};
  }
  if(!one('SELECT 1 FROM members WHERE room=? AND user=?',room,user)) fail(403,'초대받은 사람만 이 방에 들어갈 수 있어.');
  if(route==='join'){
    const connection=id(12);
    run('UPDATE members SET joined=0 WHERE user=?',user);
    run('DELETE FROM signals WHERE sender=? OR receiver=?',user,user);
    run('UPDATE members SET joined=?,connection=? WHERE room=? AND user=?',now,connection,room,user);
    return {ice,connection};
  }
  const membership=one('SELECT connection,joined FROM members WHERE room=? AND user=?',room,user);
  if(!membership.connection||membership.connection!==data.connection) fail(409,'다른 화면에서 접속했어. 이 방에 다시 입장해 줘.');
  if(route==='leave'){
    run('UPDATE members SET joined=0 WHERE room=? AND user=?',room,user);
    run('DELETE FROM signals WHERE room=? AND (sender=? OR receiver=?)',room,user,user);
    return {ok:true};
  }
  if(!active(room,user)) fail(409,'연결이 만료됐어. 방에 다시 입장해 줘.');
  if(route==='poll'){
    run('UPDATE members SET joined=? WHERE room=? AND user=?',now,room,user);
    const peers=query('SELECT u.id,u.name,m.connection FROM members m JOIN users u ON u.id=m.user WHERE m.room=? AND m.joined>? AND m.user<>?',room,fresh(),user);
    const cursor=Number.isSafeInteger(data.cursor)?data.cursor:0;
    const signals=query('SELECT id,sender,payload,senderConnection FROM signals WHERE room=? AND receiver=? AND id>? ORDER BY id LIMIT 80',room,user,cursor);
    return {peers,signals:signals.map(s=>({...s,payload:JSON.parse(s.payload)}))};
  }
  if(route==='signal'){
    const to=clean(data.to,10);
    const message=data.message;
    if(to===user||!active(room,to)) fail(409,'친구가 방에서 나갔어.');
    const d=message?.description,c=message?.candidate;
    const valid=Boolean(d)!==Boolean(c) && (d?['offer','answer'].includes(d.type)&&typeof d.sdp==='string':typeof c?.candidate==='string');
    if(!valid) fail(400,'통화 연결 데이터가 잘못됐어.');
    run('INSERT INTO signals(room,sender,receiver,payload,created,senderConnection) VALUES(?,?,?,?,?,?)',room,user,to,JSON.stringify(message),now,membership.connection);
    return {ok:true};
  }
  fail(404,'요청을 찾을 수 없어.');
}
createServer(async(req,res)=>{
  try{
    const data=await handle(req,res);
    if(data) res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(data));
  }catch(error){
    if(!error.status) console.error(error);
    if(!res.headersSent) res.writeHead(error.status||500,{'Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify({error:error.status?error.message:'서버에서 문제가 발생했어.'}));
  }
}).listen(Number(process.env.PORT||8787),'0.0.0.0');
