import {createContext,useCallback,useContext,useEffect,useRef,useState} from 'react';
import {ArrowRight,ChefHat,Eye,EyeOff,KeyRound,Mail,Phone,ShieldCheck,UserRound} from 'lucide-react';
import {supabase,supabaseAuthStorageKey,isSupabaseConfigured} from '../lib/supabaseClient';
import {normalizeBrazilPhone} from '../lib/phoneAuth';
import {BRAND_LOGO} from '../branding';

export const AuthContext=createContext(null);
export const useAuth=()=>useContext(AuthContext);
const cachedProfileFor = userId => {
 try {
  const value = window.localStorage.getItem(`cozinfood:auth-profile:${userId}`);
  const cached = value ? JSON.parse(value) : null;
  return cached?.id === userId ? cached : null;
 } catch { return null; }
};

export default function AuthGate({children}){
 const [session,setSession]=useState(null),[checking,setChecking]=useState(true),[profile,setProfile]=useState(null),[profileState,setProfileState]=useState('idle');const currentUserId=useRef(null),profileRef=useRef(null);
 const [mode,setMode]=useState('login'),[authMethod,setAuthMethod]=useState('email'),[phone,setPhone]=useState(''),[phoneCode,setPhoneCode]=useState(''),[phoneOtpSent,setPhoneOtpSent]=useState(false),[name,setName]=useState(''),[restaurantName,setRestaurantName]=useState(''),[email,setEmail]=useState(''),[usernameLogin,setUsernameLogin]=useState(''),[password,setPassword]=useState(''),[showPassword,setShowPassword]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');
 const [inviteSetup,setInviteSetup]=useState(()=>new URLSearchParams(window.location.search).get('staff-invite')==='1'),[invitePassword,setInvitePassword]=useState(''),[invitePasswordConfirm,setInvitePasswordConfirm]=useState('');
 useEffect(()=>{if(!supabase){setChecking(false);return}let active=true;supabase.auth.getSession().then(({data})=>{if(active){currentUserId.current=data.session?.user?.id??null;setSession(data.session);setChecking(false)}});const {data:{subscription}}=supabase.auth.onAuthStateChange((_event,next)=>{const nextUserId=next?.user?.id??null;if(nextUserId!==currentUserId.current){currentUserId.current=nextUserId;setProfile(null);profileRef.current=null;setProfileState(nextUserId?'loading':'idle')}setSession(next)});return()=>{active=false;subscription.unsubscribe()}},[]);
 useEffect(() => {
  if (!session?.user || !supabase) {
   setProfile(null);
   profileRef.current = null;
   setProfileState('idle');
   return undefined;
  }
  let active = true;
  const cachedProfile = profileRef.current?.id === session.user.id ? profileRef.current : cachedProfileFor(session.user.id);
  if (cachedProfile) {
   profileRef.current = cachedProfile;
   setProfile(cachedProfile);
  }
  const loadProfile = async () => {
   const { data, error: profileError } = await supabase.from('profiles')
    .select('id,full_name,role,restaurant_id,active,username,permissions')
    .eq('id', session.user.id).maybeSingle();
   if (!active) return;
   if (profileError) {
    const networkFailure = !navigator.onLine || /fetch|network|offline|timeout|load failed|failed to fetch|connection/i.test(profileError.message || '');
    const fallbackProfile = profileRef.current?.id === session.user.id ? profileRef.current : cachedProfileFor(session.user.id);
    if (networkFailure && fallbackProfile) {
     profileRef.current = fallbackProfile;
     setProfile(fallbackProfile);
     setProfileState('loaded');
     return;
    }
    setError('Nao foi possivel carregar seu perfil. Confira o schema e as politicas RLS do Supabase.');
    setProfileState('error');
    return;
   }
   if (!data && !navigator.onLine) {
    const fallbackProfile = profileRef.current?.id === session.user.id ? profileRef.current : cachedProfileFor(session.user.id);
    if (fallbackProfile) {
     profileRef.current = fallbackProfile;
     setProfile(fallbackProfile);
     setProfileState('loaded');
     return;
    }
   }
   profileRef.current = data;
   setProfile(data);
   try {
    if (data) window.localStorage.setItem(`cozinfood:auth-profile:${session.user.id}`, JSON.stringify(data));
    else window.localStorage.removeItem(`cozinfood:auth-profile:${session.user.id}`);
   } catch { /* O perfil em memoria continua disponivel mesmo sem armazenamento local. */ }
   setError('');
   setProfileState(data ? 'loaded' : 'missing');
  };
  setProfileState(profileRef.current?.id === session.user.id ? 'loaded' : 'loading');
  loadProfile();
  const timer = window.setInterval(() => {
   if (document.visibilityState === 'visible') loadProfile();
  }, 20000);
  window.addEventListener('online', loadProfile);
  return () => {
   active = false;
   window.clearInterval(timer);
   window.removeEventListener('online', loadProfile);
  };
 }, [session?.user?.id]); const signOut=useCallback(async()=>{setError('');try{if(supabase){const result=await Promise.race([supabase.auth.signOut({scope:'local'}),new Promise(resolve=>window.setTimeout(()=>resolve({error:new Error('Logout local fallback')}),2500))]);if(result?.error){window.localStorage.removeItem(supabaseAuthStorageKey);window.localStorage.removeItem(`${supabaseAuthStorageKey}-code-verifier`)}}}catch{try{window.localStorage.removeItem(supabaseAuthStorageKey);window.localStorage.removeItem(`${supabaseAuthStorageKey}-code-verifier`)}catch{}}finally{currentUserId.current=null;profileRef.current=null;setProfile(null);setProfileState('idle');setSession(null)}},[]);
 const setInvitedUserPassword=async event=>{event.preventDefault();setError('');if(invitePassword.length<8){setError('A senha precisa ter pelo menos 8 caracteres.');return}if(invitePassword!==invitePasswordConfirm){setError('As senhas não são iguais.');return}setBusy(true);try{const {error:passwordError}=await supabase.auth.updateUser({password:invitePassword});if(passwordError)throw passwordError;window.history.replaceState({},document.title,window.location.pathname);setInviteSetup(false);setInvitePassword('');setInvitePasswordConfirm('');setMessage('Senha criada. Seu acesso está pronto.')}catch(passwordError){setError(passwordError.message||'Não foi possível definir a senha. Abra novamente o link do convite.')}finally{setBusy(false)}};
 const submit=async e=>{e.preventDefault();setError('');setMessage('');setBusy(true);try{if(mode==='signup'){const {data,error:e}=await supabase.auth.signUp({email:email.trim(),password,options:{data:{full_name:name.trim(),restaurant_name:restaurantName.trim()}}});if(e)throw e;if(!data.session){setMessage('Conta criada. Confirme seu e-mail e depois entre para concluir a configuração do restaurante.');setMode('login')}else setMessage('Conta criada. Complete o cadastro do restaurante para ativar o painel.')}else if(authMethod==='username'){const usernameValue=usernameLogin.trim().toLowerCase();if(!/^[a-z0-9][a-z0-9._-]{2,29}$/.test(usernameValue))throw new Error('Informe um usuario valido.');const {error:e}=await supabase.auth.signInWithPassword({email:`${usernameValue}@staff.cozinfood.app`,password});if(e)throw e}else if(authMethod==='phone'){const normalizedPhone=normalizeBrazilPhone(phone);if(!normalizedPhone)throw new Error('Informe um telefone brasileiro válido com DDD.');if(!phoneOtpSent){const {error:e}=await supabase.auth.signInWithOtp({phone:normalizedPhone,options:{shouldCreateUser:false}});if(e)throw e;setPhone(normalizedPhone);setPhoneOtpSent(true);setMessage('Código enviado por SMS. Confira as mensagens do telefone.')}else{const {error:e}=await supabase.auth.verifyOtp({phone:normalizedPhone,token:phoneCode.trim(),type:'sms'});if(e)throw e}}else{const {error:e}=await supabase.auth.signInWithPassword({email:email.trim(),password});if(e)throw e}}catch(e){setError(e.message||'Não foi possível concluir. Tente novamente.')}finally{setBusy(false)}};
 const createRestaurant=async e=>{e.preventDefault();setError('');setBusy(true);try{const {error:e}=await supabase.rpc('bootstrap_restaurant_admin',{p_restaurant_name:restaurantName.trim()});if(e)throw e;const {data,error:profileError}=await supabase.from('profiles').select('id,full_name,role,restaurant_id,active,username,permissions').eq('id',session.user.id).single();if(profileError)throw profileError;setProfile(data);setProfileState('loaded')}catch(e){setError(e.message||'Não foi possível configurar o restaurante. Tente novamente.')}finally{setBusy(false)}};
 if(checking)return <div className="auth-loading"><div className="auth-spinner"/>Verificando sessão...</div>;
 if(!isSupabaseConfigured)return <div className="auth-page"><section className="auth-card auth-notice"><img className="auth-mark-image" src={BRAND_LOGO} alt="Logo COZINFOOD"/><p className="auth-eyebrow">COZINFOOD · ACESSO ADMINISTRATIVO</p><h1>Configure o Supabase</h1><p className="auth-copy">O painel de login precisa das variáveis de conexão antes de iniciar. Cadastre a URL e a chave publicável do projeto nas variáveis do GitHub Actions e publique novamente.</p><div className="auth-help">VITE_SUPABASE_URL<br/>VITE_SUPABASE_PUBLISHABLE_KEY</div></section></div>;
 if(session&&inviteSetup)return <div className="auth-page"><section className="auth-card auth-notice"><img className="auth-mark-image" src={BRAND_LOGO} alt="Logo COZINFOOD"/><p className="auth-eyebrow">COZINFOOD · CONVITE DA EQUIPE</p><h1>Crie sua senha</h1><p className="auth-copy">Defina uma senha para concluir o acesso ao restaurante.</p><form className="auth-form" onSubmit={setInvitedUserPassword}><label>Nova senha<span className="auth-input"><KeyRound size={16}/><input type="password" autoComplete="new-password" value={invitePassword} onChange={event=>setInvitePassword(event.target.value)} minLength={8} required/></span></label><label>Confirmar senha<span className="auth-input"><KeyRound size={16}/><input type="password" autoComplete="new-password" value={invitePasswordConfirm} onChange={event=>setInvitePasswordConfirm(event.target.value)} minLength={8} required/></span></label>{error&&<div className="auth-error" role="alert">{error}</div>}<button className="auth-submit" disabled={busy}>{busy?'Salvando…':'Salvar senha'}<ArrowRight size={16}/></button></form><button className="auth-secondary" onClick={signOut}>Sair</button></section></div>;
 if(session&&profileState==='loading')return <div className="auth-loading"><div className="auth-spinner"/>Carregando seu perfil...</div>;
 if(session&&profileState==='loaded'&&profile?.active&&['admin','garcom','caixa','cozinha','bar','motoboy'].includes(profile?.role))return <AuthContext.Provider value={{session,profile,signOut}}>{children}</AuthContext.Provider>;
 if(session&&profileState==='missing')return <div className="auth-page"><section className="auth-card auth-notice"><img className="auth-mark-image" src={BRAND_LOGO} alt="Logo COZINFOOD"/><p className="auth-eyebrow">COZINFOOD · PRIMEIRO ACESSO</p><h1>Cadastre seu restaurante</h1><p className="auth-copy">Este espaço será criado para sua conta e você será o administrador inicial. Outros usuários não podem se associar ao seu restaurante por este formulário.</p><form className="auth-form" onSubmit={createRestaurant}><label>Nome do restaurante<span className="auth-input"><ChefHat size={16}/><input value={restaurantName} onChange={e=>setRestaurantName(e.target.value)} placeholder="Ex.: Casa da Massa" required minLength={2} maxLength={80}/></span></label>{error&&<div className="auth-error" role="alert">{error}</div>}<button className="auth-submit" disabled={busy}>{busy?'Configurando...':'Criar restaurante e abrir painel'}<ArrowRight size={16}/></button></form><button className="auth-secondary" onClick={signOut}>Sair da conta</button></section></div>;
 if(session)return <div className="auth-page"><section className="auth-card auth-notice"><img className="auth-mark-image" src={BRAND_LOGO} alt="Logo COZINFOOD"/><p className="auth-eyebrow">COZINFOOD · ACESSO ADMINISTRATIVO</p><h1>Acesso não autorizado</h1><p className="auth-copy">Seu perfil não está ativo ou ainda não tem uma das funções permitidas. Entre em contato com o administrador da unidade.</p>{profile?.role&&<div className="auth-help">Perfil atual: {profile.role}{!profile.active?' · inativo':''}</div>}<button className="auth-submit" onClick={signOut}>Sair da conta <ArrowRight size={16}/></button></section></div>;
 return <div className="auth-page"><div className="auth-layout"><aside className="auth-brand-panel"><div className="auth-brand"><img className="auth-mark-image" src={BRAND_LOGO} alt="Logo COZINFOOD"/><span>COZINFOOD</span></div><div className="auth-brand-content"><span className="auth-eyebrow">GESTÃO FOOD SERVICE</span><h2>O controle da sua operação começa aqui.</h2><p>Salão, cozinha, pedidos e delivery em um único painel.</p><div className="auth-feature"><ShieldCheck size={17}/> Acesso protegido por perfil e restaurante</div></div><div className="auth-brand-footer">COZINFOOD · Gestão inteligente</div></aside><section className="auth-form-panel"><div className="auth-form-wrap"><div className="auth-mobile-brand"><img className="auth-mark-image" src={BRAND_LOGO} alt="Logo COZINFOOD"/><b>COZINFOOD</b></div><p className="auth-eyebrow">PAINEL ADMINISTRATIVO</p><h1>{mode==='login'?'Bem-vindo de volta':'Crie sua conta'}</h1><p className="auth-copy">{mode==='login'?'Entre com e-mail e senha ou receba um código SMS no celular.':'Cadastre seus dados e o nome do restaurante para configurar o painel.'}</p><div className="auth-switch"><button type="button" className={mode==='login'?'active':''} onClick={()=>{setMode('login');setError('');setMessage('')}}>Entrar</button><button type="button" className={mode==='signup'?'active':''} onClick={()=>{setMode('signup');setError('');setMessage('')}}>Criar conta</button></div>{mode==='login'&&<div className="auth-method-switch"><button type="button" className={authMethod==='email'?'active':''} onClick={()=>{setAuthMethod('email');setError('');setMessage('')}}><Mail size={14}/> E-mail</button><button type="button" className={authMethod==='phone'?'active':''} onClick={()=>{setAuthMethod('phone');setError('');setMessage('')}}><Phone size={14}/> Telefone / SMS</button><button type="button" className={authMethod==='username'?'active':''} onClick={()=>{setAuthMethod('username');setError('');setMessage('')}}><UserRound size={14}/> Usuario / senha</button></div>}<form onSubmit={submit} className="auth-form">{mode==='signup'&&<><label>Nome completo<span className="auth-input"><UserRound size={16}/><input autoComplete="name" value={name} onChange={e=>setName(e.target.value)} placeholder="Seu nome" required minLength={2}/></span></label><label>Nome do restaurante<span className="auth-input"><ChefHat size={16}/><input autoComplete="organization" value={restaurantName} onChange={e=>setRestaurantName(e.target.value)} placeholder="Ex.: Casa da Massa" required minLength={2} maxLength={80}/></span></label></>}{mode==='login'&&authMethod==='phone'?<><label>Telefone com DDD<span className="auth-input"><Phone size={16}/><input type="tel" autoComplete="tel" value={phone} onChange={e=>setPhone(e.target.value)} placeholder="(11) 99999-9999" required/></span></label>{phoneOtpSent&&<label>Código SMS<span className="auth-input"><KeyRound size={16}/><input inputMode="numeric" autoComplete="one-time-code" value={phoneCode} onChange={e=>setPhoneCode(e.target.value.replace(/\D/g,'').slice(0,8))} placeholder="Digite o código recebido" required/></span></label>}</>:<>{mode==='login'&&authMethod==='username'?<label>Usuario<span className="auth-input"><UserRound size={16}/><input autoComplete="username" value={usernameLogin} onChange={e=>setUsernameLogin(e.target.value.toLowerCase())} placeholder="Ex.: caixa01 ou cozinha01" required/></span></label>:<label>E-mail<span className="auth-input"><Mail size={16}/><input type="email" autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="voce@exemplo.com" required/></span></label>}<label>Senha<span className="auth-input"><KeyRound size={16}/><input type={showPassword?'text':'password'} autoComplete={mode==='login'?'current-password':'new-password'} value={password} onChange={e=>setPassword(e.target.value)} placeholder="Mínimo de 8 caracteres" required minLength={8}/><button type="button" className="auth-eye" onClick={()=>setShowPassword(x=>!x)} aria-label={showPassword?'Ocultar senha':'Mostrar senha'}>{showPassword?<EyeOff size={16}/>:<Eye size={16}/>}</button></span></label></>}{error&&<div className="auth-error" role="alert">{error}</div>}{message&&<div className="auth-success" role="status">{message}</div>}<button className="auth-submit" disabled={busy}>{busy?'Aguarde...':mode==='login'?(authMethod==='phone'?(phoneOtpSent?'Confirmar codigo':'Enviar codigo SMS'):authMethod==='username'?'Entrar':'Entrar no painel'):'Criar conta'}<ArrowRight size={16}/></button>{mode==='login'&&authMethod==='phone'&&phoneOtpSent&&<button type="button" className="auth-resend" disabled={busy} onClick={async()=>{setError('');setMessage('');setBusy(true);try{const normalizedPhone=normalizeBrazilPhone(phone);const {error:e}=await supabase.auth.signInWithOtp({phone:normalizedPhone,options:{shouldCreateUser:false}});if(e)throw e;setMessage('Novo código enviado por SMS.')}catch(e){setError(e.message||'Não foi possível reenviar o código.')}finally{setBusy(false)}}}>Reenviar código ou corrigir telefone</button>}</form><p className="auth-legal">Cada conta cria seu próprio restaurante e recebe acesso admin apenas a esse espaço.</p></div></section></div></div>
}
