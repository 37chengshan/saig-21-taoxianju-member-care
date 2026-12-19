import React,{useState,useRef} from 'react'
export async function shopRequest(path,init={}) {
  const token=sessionStorage.getItem('txj-manual-session');
  const response=await fetch('/api/taoxianju'+path,{...init,signal:AbortSignal.timeout(20000),headers:{'Content-Type':'application/json',...(token?{'X-Owner-Token':token}:{}),...init.headers}})
  const data=await response.json().catch(()=>null)
  if(response.status===401&&token){sessionStorage.removeItem('txj-manual-session');window.dispatchEvent(new Event('shop-lock'))}
  if(!response.ok||!data)throw Object.assign(new Error(typeof data?.detail==='string'?data.detail:data?.message||'未能确认，请刷新核对'),{status:response.status})
  return data
}
export function ShopGate({children}){
 const [active,setActive]=useState(()=>!!sessionStorage.getItem('txj-manual-session'))
 const [error,show]=useState(''),[pending,setPending]=useState(false),working=useRef(false)
 React.useEffect(()=>{const lock=()=>setActive(false);window.addEventListener('shop-lock',lock);return()=>window.removeEventListener('shop-lock',lock)},[])
 async function submit(e){e.preventDefault();if(working.current)return;const form=e.currentTarget;working.current=true;setPending(true);show('');try{
 const data=await shopRequest('/auth/owner-login',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(form)))})
 if(!data.token)throw Error('未能解锁账本');sessionStorage.setItem('txj-manual-session',data.token);sessionStorage.setItem('txj-manual-user',data.owner.username);setActive(true)
 }catch(err){show(err.message)}finally{working.current=false;setPending(false)}}
 if(active)return <><div style={{display:'flex',justifyContent:'end',padding:'4px 12px'}}><button className="line" onClick={()=>{sessionStorage.removeItem('txj-manual-session');setActive(false)}}>锁定门店</button></div>{children}</>
 const style={border:'1px solid var(--line)',borderRadius:8,padding:'7px 10px'}
 return <form style={{display:'grid',gap:12,width:'min(84%,310px)',margin:'auto'}} onSubmit={submit}><b>店主登录</b><input style={style} placeholder="店主账号" name="username" autoComplete="username" required/><input style={style} type="password" name="password" autoComplete="current-password" placeholder="店主密码" required/><button disabled={pending} className="line">{pending?'正在验证…':'解锁门店'}</button><span role="status">{error}</span></form>
}

