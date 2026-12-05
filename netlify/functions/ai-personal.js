const crypto=require('node:crypto');
const reply=(statusCode,data)=>({statusCode,headers:{'Content-Type':'application/json','Cache-Control':'no-store'},body:JSON.stringify(data)});
exports.handler=async(event)=>{
 if(event.httpMethod!=='POST')return reply(405,{error:'Method not allowed'});
 try{
 const url=process.env.SUPABASE_URL,secret=process.env.SUPABASE_SECRET_KEY,master=Buffer.from(process.env.AI_ENCRYPTION_KEY||'','base64');
 if(!url||!secret||master.length!==32)return reply(503,{error:'Máy chủ chưa cấu hình AI'});
 const headers={apikey:secret,'Content-Type':'application/json',...(secret.startsWith('eyJ')?{Authorization:'Bearer '+secret}:{})};
 const db=async(path,method='GET',body,extra={})=>{const r=await fetch(url.replace(/\/$/,'')+'/rest/v1/'+path,{method,headers:{...headers,...extra},body:body===undefined?undefined:JSON.stringify(body)});if(!r.ok)throw Error('database');const t=await r.text();return t?JSON.parse(t):null;};
 const token=event.headers.authorization||event.headers.Authorization||'';
 if(!token.startsWith('Bearer '))return reply(401,{error:'Cần đăng nhập'});
 let identity;try{identity=await db('rpc/kstthc_ai_identity','POST',{p_token:token.slice(7)});}catch{return reply(403,{error:'Không có quyền AI'});}
 const id=identity.id;if(!id)return reply(403,{error:'Không có quyền AI'});
 if(event.isBase64Encoded||Buffer.byteLength(event.body||'')>4000000)return reply(413,{error:'Yêu cầu quá lớn'});
 let input;try{input=JSON.parse(event.body||'{}');}catch{return reply(400,{error:'JSON không hợp lệ'});}
 if(!input||typeof input!=='object'||Array.isArray(input))return reply(400,{error:'Yêu cầu không hợp lệ'});
 const {action,provider,key,model,payload}=input;
 if(!['gemini','openai'].includes(provider))return reply(400,{error:'Nhà cung cấp không hợp lệ'});
 const filter='app_ai_credentials?user_id=eq.'+encodeURIComponent(id)+'&provider=eq.'+provider;
 const aad=Buffer.from(JSON.stringify([id,provider]));
 const rows=()=>db(filter+'&select=encrypted_key,model');
 if(action==='status'){const r=(await rows())[0];return reply(200,{configured:!!r,model:r?.model||null});}
 if(action==='delete'){await db(filter,'DELETE');return reply(200,{ok:true});}
 if(action==='save'){
 if(typeof key!=='string'||key.length<10||key.length>512||typeof model!=='string'||! /^[a-zA-Z0-9._-]{1,100}$/.test(model))return reply(400,{error:'Cấu hình không hợp lệ'});
 const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',master,iv);cipher.setAAD(aad);
 const encrypted=Buffer.concat([cipher.update(key,'utf8'),cipher.final()]);
 await db('app_ai_credentials?on_conflict=user_id,provider','POST',{user_id:id,provider,model,encrypted_key:[iv,cipher.getAuthTag(),encrypted].map(b=>b.toString('base64')).join('.'),updated_at:new Date().toISOString()},{Prefer:'resolution=merge-duplicates'});
 return reply(200,{configured:true,model});
 }
 if(action!=='generate')return reply(400,{error:'Thao tác không hợp lệ'});
 const row=(await rows())[0];if(!row)return reply(400,{error:'Chưa lưu khóa AI cá nhân'});
 if(!payload||!Array.isArray(payload.contents)||JSON.stringify(payload).length>4000000)return reply(413,{error:'Nội dung vượt giới hạn hoặc không hợp lệ'});
 const parts=payload.contents.length===1?payload.contents[0]?.parts:null;
 if(!Array.isArray(parts)||!parts.length||parts.length>100||parts.some(p=>!p||!(typeof p.text==='string'||(['application/pdf','image/jpeg','image/png','image/webp'].includes(p.inlineData?.mimeType)&&typeof p.inlineData.data==='string'&&/^[A-Za-z0-9+/]+={0,2}$/.test(p.inlineData.data)))))return reply(400,{error:'Tài liệu không hợp lệ'});
 if(!await db('rpc/kstthc_ai_reserve','POST',{p_token:token.slice(7)}))return reply(429,{error:'Giới hạn 100 lượt/ngày và 10 giây giữa các lượt. Mỗi phần PDF tính một lượt.'});
 const [iv,tag,encrypted]=row.encrypted_key.split('.').map(x=>Buffer.from(x,'base64'));
 const decipher=crypto.createDecipheriv('aes-256-gcm',master,iv);decipher.setAAD(aad);decipher.setAuthTag(tag);
 const apiKey=Buffer.concat([decipher.update(encrypted),decipher.final()]).toString('utf8');
 let response;
 if(provider==='gemini'){
 response=await fetch('https://generativelanguage.googleapis.com/v1beta/models/'+encodeURIComponent(row.model)+':generateContent',{method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':apiKey},body:JSON.stringify({contents:payload.contents,generationConfig:{responseMimeType:'application/json',maxOutputTokens:Math.min(6000,Math.max(256,Number(payload.generationConfig?.maxOutputTokens)||6000))}})});
 }else{
 const content=(payload.contents[0]?.parts||[]).map((p,i)=>p.text!==undefined?{type:'text',text:p.text}:p.inlineData?.mimeType?.startsWith('image/')?{type:'image_url',image_url:{url:'data:'+p.inlineData.mimeType+';base64,'+p.inlineData.data}}:{type:'file',file:{filename:'document-'+i+'.pdf',file_data:'data:application/pdf;base64,'+p.inlineData?.data}});
 response=await fetch('https://api.openai.com/v1/chat/completions',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+apiKey},body:JSON.stringify({model:row.model,messages:[{role:'user',content}],response_format:{type:'json_object'},max_completion_tokens:12000})});
 }
 if(!response.ok)return reply(response.status,{error:'Nhà cung cấp AI trả lỗi HTTP '+response.status});
 const data=await response.json();
 if(provider==='gemini'){if(data.candidates?.[0]?.finishReason!=='STOP')return reply(422,{error:'Kết quả Gemini không hoàn chỉnh'});return reply(200,data);}
 const choice=data.choices?.[0];if(!choice?.message?.content||choice.finish_reason==='length')return reply(422,{error:'Kết quả AI thiếu hoặc bị cắt'});
 return reply(200,{candidates:[{content:{parts:[{text:choice.message.content}]},finishReason:'STOP'}]});
 }catch{return reply(500,{error:'Không thể xử lý yêu cầu AI'});}
};
