import { useState, useEffect, useCallback, useRef, createContext, useContext } from "react";
import { createPortal } from "react-dom";
import { TransformWrapper, TransformComponent } from 'react-zoom-pan-pinch';

// ── Firebase ACTIVO ─────────────────────────────────────────────
let fbSendMsg = null, fbSubscribeChat = null, fbSaveUser = null, fbGetAllUsers = null, fbGiftCoins = null, fbGiftCoinsByEmail = null, fbFindUserByEmail = null, fbSaveGroup = null, fbGetGroupByCode = null, fbDeleteUser = null;
import('./firebase.js').then(fb => {
  fbSendMsg         = fb.sendChatMessage;
  fbSubscribeChat   = fb.subscribeToChatMessages;
  fbSaveUser        = fb.saveUserToFirestore;
  fbGetAllUsers     = fb.getAllUsersFromFirestore;
  fbGiftCoins       = fb.giftCoinsInFirestore;
  fbGiftCoinsByEmail= fb.giftCoinsByEmail;
  fbFindUserByEmail = fb.findUserByEmail;
  fbDeleteUser      = fb.deleteUserFromFirestore;
  fbSaveGroup       = fb.saveGroupToFirestore;
  fbGetGroupByCode  = fb.getGroupByCode;
  // Expose globally
  window._fbGetAllUsers     = fb.getAllUsersFromFirestore;
  window._fbSaveUser        = fb.saveUserToFirestore;
  window._fbSaveGroup       = fb.saveGroupToFirestore;
  window._fbGetGroupByCode  = fb.getGroupByCode;
  window._fbSendMsg         = fb.sendChatMessage;
  window._fbSubscribeChat   = fb.subscribeToChatMessages;
  window._fbReady           = true;
  window._fbSubscribeLive   = fb.subscribeToLiveDoc;
  window._fbGetUser         = fb.getUserFromFirestore;
  window._fbSubscribeUser   = fb.subscribeToUserDoc;
  window._fbFindUserByEmail = fb.findUserByEmail;
  window._fbGiftCoinsByEmail= fb.giftCoinsByEmail;
  window._fbSaveUserBets    = fb.saveUserBetsToFirestore;
  window._fbSaveElimBets    = fb.saveElimBetsToFirestore;
  window._fbGetElimBets     = fb.getElimBetsFromFirestore;
  window._fbUpdateCoinsSpent = fb.updateCoinsSpent;
  window._fbSaveLigaBets = fb.saveLigaBetsToFirestore;
  // Auth nativo (Fase 2)
  window._fbAuthRegister    = fb.authRegister;
  window._fbAuthLogin       = fb.authLogin;
  window._fbAuthLogout      = fb.authLogout;
  window._fbAuthOnChange    = fb.authOnChange;
  window._fbSaveAuthUser    = fb.saveAuthUserToFirestore;
  window._fbMigrateUser     = fb.migrateUserDataToUid;
  // uid autoritativo: Firebase Auth currentUser, con fallback al usuario guardado
  // en localStorage (la sesión de Auth puede no estar activa tras restaurar de LS).
  window._fbCurrentUid      = () => {
    try{ if(fb.auth?.currentUser?.uid) return fb.auth.currentUser.uid; }catch(_){}
    try{ const u=JSON.parse(localStorage.getItem('wc2026_current_user')||'null'); if(u?.id) return u.id; }catch(_){}
    return null;
  };
  console.log('🔥 Firebase conectado — mundial2026-15686');
}).catch(e => console.warn('Firebase error:', e));

// ── Caches globales para minimizar lecturas Firestore ────────────────────────
// Cache de datos en vivo (onSnapshot): evita re-leer al cambiar de tab
const _liveCache = {};
const _liveTTL = { matches:60e3, standings:10*60e3, scorers:10*60e3, fixtures:30*60e3, bracket:10*60e3 };
const getCachedLive = id => {
  const e = _liveCache[id]; if(!e) return null;
  return Date.now()-e.ts < (_liveTTL[id]||5*60e3) ? e.data : null;
};
const setCachedLive = (id,data) => { _liveCache[id]={data,ts:Date.now()}; };

// ── Migración de pronósticos bloqueados al servidor ─────────────
// Sube los locks de localStorage a /api/groups/:code/lock para que el resto del
// grupo los vea. v2: re-sync forzado ÚNICO que ignora las banderas
// wc2026_synced_* viejas (algunas quedaron puestas por el bug del stub aunque los
// bets nunca llegaron a Firestore). Tras v2, vuelve a la lógica por-grupo normal.
// Corre al abrir la app y al entrar a Grupos. Reentrante-seguro con un guard.
const LOCK_MIGRATION_VERSION = 'v2';
let _lockSyncRunning = false;
async function syncLockedBets(user){
  if(!user?.id || _lockSyncRunning) return;
  _lockSyncRunning = true;
  try{
    let savedLocks={};
    try{ savedLocks=JSON.parse(localStorage.getItem('wc2026_locks_'+user.id)||'{}'); }catch{ return; }
    let groups=[];
    try{ const g=JSON.parse(localStorage.getItem('wc2026_groups_'+user.id)||'[]'); if(Array.isArray(g)) groups=g; }catch{}
    // locks se indexa por id de grupo; el endpoint usa code → mapear id→code
    const codeByGid={};
    groups.forEach(g=>{ if(g?.id) codeByGid[g.id]=g.code; if(g?.code) codeByGid[g.code]=g.code; });

    const forced = localStorage.getItem('wc2026_migration_version')!==LOCK_MIGRATION_VERSION;
    let allAttemptsOk=true;

    for(const [gid,lockData] of Object.entries(savedLocks)){
      const bets=lockData?.bets;
      if(!Array.isArray(bets)||bets.length===0) continue;
      const code=codeByGid[gid];
      if(!code||code==='WC26-AMIGOS') continue; // sin code conocido o grupo demo → omitir
      const syncedKey='wc2026_synced_'+user.id+'_'+gid;
      // Modo normal: saltar los ya sincronizados. Modo forzado (v2): ignorar la bandera.
      if(!forced && localStorage.getItem(syncedKey)) continue;
      try{
        await fetch('/api/groups/'+encodeURIComponent(code)).catch(()=>{}); // rehidrata el grupo en el server
        const res=await fetch('/api/groups/'+encodeURIComponent(code)+'/lock',{
          method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({
            id:user.id, name:user.name||'Usuario',
            ini:(user.name||'U')[0].toUpperCase(), col:'#4F8EF7',
            bets:bets.map(b=>({id:b.id,category:b.category||b.cat,selection:b.selection||b.sel,odds:b.odds,ts:b.ts})),
            lockedAt:lockData.lockedAt||Date.now(),
          }),
        });
        if(res.ok) localStorage.setItem(syncedKey,'1');
        else allAttemptsOk=false;
      }catch(e){ allAttemptsOk=false; }
    }
    // Marcar v2 solo si no falló ninguna subida intentada (los omitidos por falta de
    // code no cuentan: reintentar no los arreglaría). Evita repetir el re-sync forzado.
    if(forced && allAttemptsOk) localStorage.setItem('wc2026_migration_version',LOCK_MIGRATION_VERSION);
  } finally {
    _lockSyncRunning=false;
  }
}

// ── Subir los pronósticos actuales a TODOS los grupos del usuario ───────────
// Lo usa el "Guardar" de la pestaña Pronóstico (Flujo A) para que los bets
// lleguen al ranking de cada grupo, no solo a localStorage. Reusa /lock (no
// crea endpoints nuevos). Devuelve {ok, fail, total}.
async function uploadBetsToAllGroups(user, bets){
  // uid AUTORITATIVO: Firebase Auth currentUser → user.uid → user.id (legacy).
  // Tras la migración a Auth, el uid real es el de Auth, no el id del localStorage viejo.
  const uid = (typeof window!=='undefined' && window._fbCurrentUid && window._fbCurrentUid())
            || user?.uid || user?.id || null;
  if(!uid) return {ok:0, fail:0, total:0};

  const readLS=key=>{ try{ const g=JSON.parse(localStorage.getItem(key)||'[]'); return Array.isArray(g)?g:[]; }catch{ return []; } };
  // Grupos del usuario: localStorage (clave por uid; probar user.id si difiere)
  let groups=readLS('wc2026_groups_'+uid);
  if(groups.length===0 && user?.id && user.id!==uid) groups=readLS('wc2026_groups_'+user.id);
  // Fallback al servidor si localStorage no los tiene (GruposScreen no montado, otro dispositivo)
  if(groups.length===0){
    try{
      const r=await fetch('/api/groups/user/'+encodeURIComponent(uid));
      if(r.ok){ const d=await r.json(); if(Array.isArray(d.groups)) groups=d.groups; }
    }catch(e){}
  }
  const real=groups.filter(g=>g?.code && g.code!=='WC26-AMIGOS'); // excluir grupo demo
  const lockedAt=Date.now();
  const payloadBets=(bets||[]).map(b=>({
    id:b.id, category:b.category||b.cat, selection:b.selection||b.sel,
    odds:b.odds, ts:b.ts||Date.now(),
  }));
  // Reflejar el bloqueo en localStorage (locks por id de grupo) para que la UI de
  // Grupos lo muestre como bloqueado y la migración quede consistente con el server.
  try{
    const locks=JSON.parse(localStorage.getItem('wc2026_locks_'+uid)||'{}');
    real.forEach(g=>{ if(g.id) locks[g.id]={bets:[...(bets||[])],lockedAt}; });
    localStorage.setItem('wc2026_locks_'+uid,JSON.stringify(locks));
  }catch{}
  let ok=0, fail=0;
  for(const g of real){
    try{
      await fetch('/api/groups/'+encodeURIComponent(g.code)).catch(()=>{}); // rehidrata el grupo en el server
      const res=await fetch('/api/groups/'+encodeURIComponent(g.code)+'/lock',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({
          id:uid, name:user?.name||user?.displayName||'Usuario',
          ini:user?.ini||(user?.name||'U').charAt(0).toUpperCase(), col:'#4F8EF7',
          bets:payloadBets, lockedAt,
        }),
      });
      if(res.ok){ ok++; try{localStorage.setItem('wc2026_synced_'+uid+'_'+g.id,'1');}catch{} }
      else fail++;
    }catch(e){ fail++; }
  }
  return {ok, fail, total:real.length};
}

// Cache de allUsers: evita múltiples llamadas getAllUsers en el mismo login
let _allUsersCache = null, _allUsersCacheTs = 0;
const getAllUsersCached = async (getFn, maxAge=5*60e3) => {
  if(_allUsersCache && Date.now()-_allUsersCacheTs < maxAge) return _allUsersCache;
  const data = await getFn();
  _allUsersCache = data; _allUsersCacheTs = Date.now();
  return data;
};



// ── Multi-language support — lightweight, no external packages ──
const TRANSLATIONS={
  es:{
    // Nav
    nav_home:'Inicio',nav_matches:'Partidos',nav_table:'Tabla',
    nav_goals:'Goles',nav_bets:'Pronóstico',nav_groups:'Grupos',nav_profile:'Perfil',nav_switch:'Cambio',
    // Auth
    login:'Iniciar Sesión',register:'Registrarse',logout:'Cerrar sesión',
    email:'Correo electrónico',password:'Contraseña',name:'Nombre completo',
    birthdate:'Fecha de nacimiento',nationality:'Nacionalidad',gender:'Género',
    have_account:'¿Ya tienes cuenta?',no_account:'¿No tienes cuenta?',
    language:'Idioma',
    login_subtitle:'Inicia sesión para vivir el torneo',
    register_subtitle:'Crea tu cuenta · Es gratis',
    select_gender:'Selecciona tu género',
    gender_male:'Masculino',gender_female:'Femenino',gender_other:'Otro',gender_prefer_not:'Prefiero no decir',
    continue_with:'o continúa con',
    sign_in:'INICIAR SESIÓN',sign_up:'CREAR CUENTA',
    // Home
    live_matches:'Partidos en Vivo',next_matches:'Próximos Partidos',
    see_all:'Ver todos →',countdown_title:'Cuenta Regresiva',
    days:'días',hours:'horas',minutes:'minutos',seconds:'segundos',
    wc_starts:'El torneo comienza',live_soon:'Los marcadores en vivo aparecerán aquí',
    live_now:'EN VIVO',updated_at:'Actualizado:',auto_refresh:'Auto-refresh 30s',
    live_info:'Los goles, tarjetas y estadísticas se actualizarán en tiempo real.',
    wc_date:'El torneo comienza el 11 de junio de 2026',
    wc_opening:'📍 Apertura: Estadio Azteca · Ciudad de México',
    // Matches
    matches_title:'PARTIDOS',all:'Todos',today:'Hoy',tomorrow:'Mañana',
    venues:'Sedes Oficiales',
    calendar_title:'CALENDARIO',
    no_matches_today:'No hay partidos hoy',no_matches_tomorrow:'No hay partidos mañana',
    no_matches:'No hay partidos en este período',
    today_live:'HOY · PARTIDOS EN CURSO',
    // Table
    table_title:'CLASIFICACIÓN',group_stage:'Fase de grupos',
    top_goals:'Más goles',best_defense:'Mejor defensa',leader:'Líder',
    bracket_title:'LLAVE ELIMINATORIA',auto_flags:'Las banderas aparecen conforme avanza el torneo',
    champion:'CAMPEÓN DEL MUNDO',
    team_col:'Equipo',advancing:'ADV',top_2_qualify:'Top 2 clasifican a octavos',
    pg_activate:'ACTIVAR MI PRONÓSTICO',pg_activate_sub:'Acceso completo · $30 MXN una sola vez',pg_reset:'CAMBIAR PRONÓSTICOS',pg_reset_sub:'Paga $30 · reinicia todo y vuelve a apostar',pg_access_price:'PRECIO DE ACCESO',pg_reset_cost:'COSTO DE REINICIO',pg_pesos:'pesos mexicanos',pg_virtual_coins:'MONEDAS VIRTUALES',pg_covers_all:'✓ Cubren TODO',pg_reset_warning:'Se borrarán TODOS tus pronósticos actuales y no se pueden recuperar',pg_secure_play:'Pago seguro vía Google Play',pg_secure_play_desc:'Se abrirá la ventana de Google Play para completar tu compra de forma segura.',pg_method:'MÉTODO DE PAGO',pg_card:'Tarjeta',pg_oxxo:'OXXO',
    grp_verifying:'Verificando acceso…',grp_private:'GRUPOS PRIVADOS',grp_desc:'Crea o únete a grupos de amigos, comparte tus pronósticos y compite en el ranking.',grp_requires:'Requiere el paquete de pronósticos',grp_to_access:'para acceder.',grp_coins:'1,000 MONEDAS',grp_full_access:'Acceso completo a Grupos + Pronósticos',grp_recheck:'Ya tengo regalo · Verificar acceso',grp_pay_access:'PAGAR Y ACCEDER',grp_one_time:'Pago único · Acceso a todo el torneo 2026',
    scorers_soon:'Goleadores próximamente',scorers_soon_desc:'La tabla de goleadores estará disponible en una fase posterior del torneo.',
    bets_soon:'Pronósticos próximamente',bets_soon_desc:'Los pronósticos para esta liga estarán disponibles muy pronto.',
    round_32:'RONDA DE 32',round_16:'OCTAVOS',quarterfinals:'CUARTOS',semifinals:'SEMIFINALES',
    // Goals
    goals_title:'GOLEADORES',golden_boot:'Candidatos a la Bota de Oro del torneo 2026',
    fourth_onwards:'4° EN ADELANTE',
    // Bets
    bets_title:'MIS PRONÓSTICOS',long_term:'Partidos del Torneo',
    per_match:'Por Partido',specials:'Especiales',stats:'Estadísticas',
    world_champion:'Campeón del Mundo',golden_ball:'Balón de Oro',
    buy_package:'Comprar Paquete de Pronósticos',price:'$30 MXN',
    pay_card:'Tarjeta',pay_oxxo:'OXXO',pay_transfer:'Transferencia',
    pay_btn:'Pagar $30 MXN',payment_success:'¡PAGO EXITOSO!',
    coins_added:'monedas añadidas a tu cuenta',
    world_champion_q:'¿Qué selección levantará la Copa?',
    top_scorer_q:'Máximo goleador del torneo',
    best_player_q:'Mejor jugador del torneo',
    group_winners:'GANADORES DE GRUPO',
    draw:'Empate',goals_label:'GOLES',over:'Más +2.5',under:'Menos -2.5',
    btts:'BTTS',both_score:'✓ Ambos anotan',not_both_score:'✗ No ambos',
    double_chance:'DOBLE OPORT.',exact_score:'MARCADOR EXACTO',
    first_scorer:'PRIMER GOLEADOR',handicap:'HÁNDICAP',
    save_prediction:'GUARDAR PRONÓSTICO',prediction_saved:'PRONÓSTICO GUARDADO',
    coins_enough:'Te alcanzan las monedas para todos tus pronósticos',
    insufficient_balance:'Saldo insuficiente · Compra otro paquete',
    cancel:'Cancelar',change:'Cambiar',
    predictions_ready:'PRONÓSTICO LISTO PARA GUARDAR',predictions_incomplete:'COMPLETA TUS PRONÓSTICOS',
    best_scorers:'MEJORES GOLEADORES DEL TORNEO',
    // Groups
    groups_title:'MIS GRUPOS',create_group:'Crear Grupo',join_group:'Unirse',
    join_code:'Código del grupo',group_name:'Nombre del grupo',
    ranking:'Ranking',predictions:'Pronósticos',members:'Miembros',
    report:'Reporte',chat:'Chat',lock:'Bloquear',
    group_code:'Código',copy:'Copiar',share_group:'Compartir grupo',
    invite_friends:'Invita a tus amigos',copied:'¡Copiado!',
    no_members:'Sin miembros aún',you:'TÚ',points:'PUNTOS',
    delete_group:'ELIMINAR GRUPO',delete:'Eliminar',
    locked_state:'🔒 Bloqueado',open_state:'⚡ Abierto',view_group:'Ver →',
    write_message:'Escribe un mensaje...',
    // Profile
    profile_title:'MI PERFIL',share_app:'Compartir la App',
    admin_panel:'PANEL ADMIN',registered:'Registrados',with_package:'Con paquete',
    gift_coins:'Monedas regalo',no_package:'Sin paquete',
    income:'Ingresos',share_link:'Compartir enlace',
    active_session:'Sesión activa',my_account:'MI CUENTA',
    pf_name:'Nombre',pf_email:'Correo electrónico',pf_birth:'Fecha de nacimiento',pf_nat:'Nacionalidad',pf_gender:'Género',pf_db_title:'BASE DE DATOS',pf_db_desc:'Tus datos están almacenados de forma segura. Puedes solicitar su eliminación en cualquier momento.',
    // Common
    loading:'Cargando...', error:'Error', retry:'Reintentar',
    tbd:'Por definir',active:'Activo',
  },
  en:{
    nav_home:'Home',nav_matches:'Matches',nav_table:'Table',
    nav_goals:'Scorers',nav_bets:'Predictions',nav_groups:'Groups',nav_profile:'Profile',nav_switch:'Switch',
    login:'Sign In',register:'Sign Up',logout:'Sign Out',
    email:'Email',password:'Password',name:'Full name',
    birthdate:'Date of birth',nationality:'Nationality',gender:'Gender',
    have_account:'Already have an account?',no_account:"Don't have an account?",
    language:'Language',
    login_subtitle:'Sign in to experience the tournament',
    register_subtitle:'Create your account · It\'s free',
    select_gender:'Select gender',
    gender_male:'Male',gender_female:'Female',gender_other:'Other',gender_prefer_not:'Prefer not to say',
    continue_with:'or continue with',
    sign_in:'SIGN IN',sign_up:'CREATE ACCOUNT',
    live_matches:'Live Matches',next_matches:'Upcoming Matches',
    see_all:'See all →',countdown_title:'Countdown',
    days:'days',hours:'hours',minutes:'minutes',seconds:'seconds',
    wc_starts:'The tournament starts',live_soon:'Live scores will appear here',
    live_now:'LIVE',updated_at:'Updated:',auto_refresh:'Auto-refresh 30s',
    live_info:'Goals, cards and stats will update in real time.',
    wc_date:'The tournament begins June 11, 2026',
    wc_opening:'📍 Opening: Estadio Azteca · Mexico City',
    matches_title:'MATCHES',all:'All',today:'Today',tomorrow:'Tomorrow',
    venues:'Official Venues',
    calendar_title:'CALENDAR',
    no_matches_today:'No matches today',no_matches_tomorrow:'No matches tomorrow',
    no_matches:'No matches in this period',
    today_live:'TODAY · LIVE MATCHES',
    table_title:'STANDINGS',group_stage:'Group Stage',
    top_goals:'Top scorer',best_defense:'Best defense',leader:'Leader',
    bracket_title:'KNOCKOUT BRACKET',auto_flags:'Flags update automatically as teams advance',
    champion:'WORLD CHAMPION',
    team_col:'Team',advancing:'ADV',top_2_qualify:'Top 2 qualify to round of 16',
    pg_activate:'ACTIVATE MY PREDICTION',pg_activate_sub:'Full access · $30 MXN one-time',pg_reset:'CHANGE PREDICTIONS',pg_reset_sub:'Pay $30 · reset everything and bet again',pg_access_price:'ACCESS PRICE',pg_reset_cost:'RESET COST',pg_pesos:'Mexican pesos',pg_virtual_coins:'VIRTUAL COINS',pg_covers_all:'✓ Covers EVERYTHING',pg_reset_warning:'ALL your current predictions will be deleted and cannot be recovered',pg_secure_play:'Secure payment via Google Play',pg_secure_play_desc:'The Google Play window will open to complete your purchase securely.',pg_method:'PAYMENT METHOD',pg_card:'Card',pg_oxxo:'OXXO',
    grp_verifying:'Verifying access…',grp_private:'PRIVATE GROUPS',grp_desc:'Create or join groups of friends, share your predictions and compete in the ranking.',grp_requires:'Requires the predictions package',grp_to_access:'to access.',grp_coins:'1,000 COINS',grp_full_access:'Full access to Groups + Predictions',grp_recheck:'I already have a gift · Verify access',grp_pay_access:'PAY & ACCESS',grp_one_time:'One-time payment · Access to the entire 2026 tournament',
    scorers_soon:'Scorers coming soon',scorers_soon_desc:'The scorers table will be available in a later stage of the tournament.',
    bets_soon:'Predictions coming soon',bets_soon_desc:'Predictions for this league will be available very soon.',
    round_32:'ROUND OF 32',round_16:'ROUND OF 16',quarterfinals:'QUARTERFINALS',semifinals:'SEMIFINALS',
    goals_title:'SCORERS',golden_boot:'Golden Boot Candidates',
    fourth_onwards:'4th ONWARDS',
    bets_title:'MY PREDICTIONS',long_term:'Tournament Matches',
    per_match:'Per Match',specials:'Specials',stats:'Statistics',
    world_champion:'World Champion',golden_ball:'Golden Ball',
    buy_package:'Buy Predictions Package',price:'$30 MXN',
    pay_card:'Card',pay_oxxo:'OXXO',pay_transfer:'Transfer',
    pay_btn:'Pay $30 MXN',payment_success:'PAYMENT SUCCESSFUL!',
    coins_added:'coins added to your account',
    world_champion_q:'Which team will lift the Cup?',
    top_scorer_q:'Top scorer of the tournament',
    best_player_q:'Best player of the tournament',
    group_winners:'GROUP WINNERS',
    draw:'Draw',goals_label:'GOALS',over:'Over +2.5',under:'Under -2.5',
    btts:'BTTS',both_score:'✓ Both score',not_both_score:'✗ Not both',
    double_chance:'DOUBLE CHANCE',exact_score:'EXACT SCORE',
    first_scorer:'FIRST SCORER',handicap:'HANDICAP',
    save_prediction:'SAVE PREDICTION',prediction_saved:'PREDICTION SAVED',
    coins_enough:'You have enough coins for all your predictions',
    insufficient_balance:'Insufficient balance · Buy another package',
    cancel:'Cancel',change:'Change',
    predictions_ready:'PREDICTION READY TO SAVE',predictions_incomplete:'COMPLETE YOUR PREDICTIONS',
    best_scorers:'BEST TOURNAMENT SCORERS',
    groups_title:'MY GROUPS',create_group:'Create Group',join_group:'Join',
    join_code:'Group code',group_name:'Group name',
    ranking:'Ranking',predictions:'Predictions',members:'Members',
    report:'Report',chat:'Chat',lock:'Lock',
    group_code:'Code',copy:'Copy',share_group:'Share group',
    invite_friends:'Invite your friends',copied:'Copied!',
    no_members:'No members yet',you:'YOU',points:'POINTS',
    delete_group:'DELETE GROUP',delete:'Delete',
    locked_state:'🔒 Locked',open_state:'⚡ Open',view_group:'View →',
    write_message:'Write a message...',
    profile_title:'MY PROFILE',share_app:'Share the App',
    admin_panel:'ADMIN PANEL',registered:'Registered',with_package:'With package',
    gift_coins:'Gift coins',no_package:'No package',income:'Income',share_link:'Share link',
    active_session:'Active session',my_account:'MY ACCOUNT',
    pf_name:'Name',pf_email:'Email',pf_birth:'Date of birth',pf_nat:'Nationality',pf_gender:'Gender',pf_db_title:'DATABASE',pf_db_desc:'Your data is stored securely. You can request its deletion at any time.',
    loading:'Loading...',error:'Error',retry:'Retry',
    tbd:'TBD',active:'Active',
  },
  pt:{
    nav_home:'Início',nav_matches:'Jogos',nav_table:'Tabela',
    nav_goals:'Artilheiros',nav_bets:'Palpites',nav_groups:'Grupos',nav_profile:'Perfil',nav_switch:'Trocar',
    login:'Entrar',register:'Cadastrar',logout:'Sair',
    email:'E-mail',password:'Senha',name:'Nome completo',
    birthdate:'Data de nascimento',nationality:'Nacionalidade',gender:'Gênero',
    have_account:'Já tem conta?',no_account:'Não tem conta?',
    language:'Idioma',
    login_subtitle:'Entre para viver a Copa do Mundo',
    register_subtitle:'Crie sua conta · É grátis',
    select_gender:'Selecione o gênero',
    gender_male:'Masculino',gender_female:'Feminino',gender_other:'Outro',gender_prefer_not:'Prefiro não dizer',
    continue_with:'ou continue com',
    sign_in:'ENTRAR',sign_up:'CRIAR CONTA',
    live_matches:'Jogos ao Vivo',next_matches:'Próximos Jogos',
    see_all:'Ver todos →',countdown_title:'Contagem Regressiva',
    days:'dias',hours:'horas',minutes:'minutos',seconds:'segundos',
    wc_starts:'A Copa começa',live_soon:'Os placares ao vivo aparecerão aqui',
    live_now:'AO VIVO',updated_at:'Atualizado:',auto_refresh:'Atualização 30s',
    live_info:'Gols, cartões e estatísticas serão atualizados em tempo real.',
    wc_date:'A Copa do Mundo 2026 começa em 11 de junho de 2026',
    wc_opening:'📍 Abertura: Estadio Azteca · Cidade do México',
    matches_title:'JOGOS',all:'Todos',today:'Hoje',tomorrow:'Amanhã',
    venues:'Estádios Oficiais',
    calendar_title:'CALENDÁRIO',
    no_matches_today:'Sem jogos hoje',no_matches_tomorrow:'Sem jogos amanhã',
    no_matches:'Sem jogos neste período',
    today_live:'HOJE · JOGOS AO VIVO',
    table_title:'CLASSIFICAÇÃO',group_stage:'Fase de grupos',
    top_goals:'Mais gols',best_defense:'Melhor defesa',leader:'Líder',
    bracket_title:'CHAVES ELIMINATÓRIAS',auto_flags:'As bandeiras aparecem conforme o torneio avança',
    champion:'CAMPEÃO',
    team_col:'Equipe',advancing:'CLF',top_2_qualify:'Top 2 classificam para oitavas',
    pg_activate:'ATIVAR MEU PALPITE',pg_activate_sub:'Acesso completo · $30 MXN uma vez',pg_reset:'ALTERAR PALPITES',pg_reset_sub:'Pague $30 · reinicie tudo e aposte novamente',pg_access_price:'PREÇO DE ACESSO',pg_reset_cost:'CUSTO DE REINÍCIO',pg_pesos:'pesos mexicanos',pg_virtual_coins:'MOEDAS VIRTUAIS',pg_covers_all:'✓ Cobrem TUDO',pg_reset_warning:'TODOS os seus palpites atuais serão apagados e não podem ser recuperados',pg_secure_play:'Pagamento seguro via Google Play',pg_secure_play_desc:'A janela do Google Play será aberta para concluir sua compra com segurança.',pg_method:'MÉTODO DE PAGAMENTO',pg_card:'Cartão',pg_oxxo:'OXXO',
    grp_verifying:'Verificando acesso…',grp_private:'GRUPOS PRIVADOS',grp_desc:'Crie ou entre em grupos de amigos, compartilhe seus palpites e compita no ranking.',grp_requires:'Requer o pacote de palpites',grp_to_access:'para acessar.',grp_coins:'1.000 MOEDAS',grp_full_access:'Acesso completo a Grupos + Palpites',grp_recheck:'Já tenho presente · Verificar acesso',grp_pay_access:'PAGAR E ACESSAR',grp_one_time:'Pagamento único · Acesso a todo o torneio 2026',
    scorers_soon:'Artilheiros em breve',scorers_soon_desc:'A tabela de artilheiros estará disponível em uma fase posterior do torneio.',
    bets_soon:'Palpites em breve',bets_soon_desc:'Os palpites para esta liga estarão disponíveis em breve.',
    round_32:'RODADA DE 32',round_16:'OITAVAS',quarterfinals:'QUARTAS',semifinals:'SEMIFINAIS',
    goals_title:'ARTILHEIROS',golden_boot:'Candidatos à Chuteira de Ouro da Copa 2026',
    fourth_onwards:'4° EM DIANTE',
    bets_title:'MEUS PALPITES',long_term:'Jogos da Copa',
    per_match:'Por Jogo',specials:'Especiais',stats:'Estatísticas',
    world_champion:'Campeão',golden_ball:'Bola de Ouro',
    buy_package:'Comprar Pacote de Palpites',price:'$30 MXN',
    pay_card:'Cartão',pay_oxxo:'OXXO',pay_transfer:'Transferência',
    pay_btn:'Pagar $30 MXN',payment_success:'PAGAMENTO REALIZADO!',
    coins_added:'moedas adicionadas à sua conta',
    world_champion_q:'Qual seleção vai levantar a Taça?',
    top_scorer_q:'Artilheiro máximo do torneio',
    best_player_q:'Melhor jogador da Copa',
    group_winners:'CAMPEÕES DE GRUPO',
    draw:'Empate',goals_label:'GOLS',over:'Mais +2.5',under:'Menos -2.5',
    btts:'BTTS',both_score:'✓ Ambos marcam',not_both_score:'✗ Não ambos',
    double_chance:'DUPLA CHANCE',exact_score:'PLACAR EXATO',
    first_scorer:'PRIMEIRO GOLEADOR',handicap:'HANDICAP',
    save_prediction:'SALVAR PALPITE',prediction_saved:'PALPITE SALVO',
    coins_enough:'Você tem moedas suficientes para todos os palpites',
    insufficient_balance:'Saldo insuficiente · Compre outro pacote',
    cancel:'Cancelar',change:'Alterar',
    predictions_ready:'PALPITE PRONTO PARA SALVAR',predictions_incomplete:'COMPLETE SEUS PALPITES',
    best_scorers:'MELHORES ARTILHEIROS DA COPA',
    groups_title:'MEUS GRUPOS',create_group:'Criar Grupo',join_group:'Entrar',
    join_code:'Código do grupo',group_name:'Nome do grupo',
    ranking:'Classificação',predictions:'Palpites',members:'Membros',
    report:'Relatório',chat:'Chat',lock:'Bloquear',
    group_code:'Código',copy:'Copiar',share_group:'Compartilhar grupo',
    invite_friends:'Convide seus amigos',copied:'Copiado!',
    no_members:'Sem membros ainda',you:'VOCÊ',points:'PONTOS',
    delete_group:'EXCLUIR GRUPO',delete:'Excluir',
    locked_state:'🔒 Bloqueado',open_state:'⚡ Aberto',view_group:'Ver →',
    write_message:'Escreva uma mensagem...',
    profile_title:'MEU PERFIL',share_app:'Compartilhar o App',
    admin_panel:'PAINEL ADMIN',registered:'Cadastrados',with_package:'Com pacote',
    gift_coins:'Moedas presente',no_package:'Sem pacote',income:'Receita',share_link:'Compartilhar link',
    active_session:'Sessão ativa',my_account:'MINHA CONTA',
    pf_name:'Nome',pf_email:'E-mail',pf_birth:'Data de nascimento',pf_nat:'Nacionalidade',pf_gender:'Gênero',pf_db_title:'BANCO DE DADOS',pf_db_desc:'Seus dados são armazenados com segurança. Você pode solicitar sua exclusão a qualquer momento.',
    loading:'Carregando...',error:'Erro',retry:'Tentar novamente',
    tbd:'A definir',active:'Ativo',
  },
  zh:{
    nav_home:'首页',nav_matches:'赛程',nav_table:'积分榜',
    nav_goals:'射手榜',nav_bets:'预测',nav_groups:'小组',nav_profile:'我的',nav_switch:'切换',
    login:'登录',register:'注册',logout:'退出',
    email:'邮箱',password:'密码',name:'全名',
    birthdate:'出生日期',nationality:'国籍',gender:'性别',
    have_account:'已有账号？',no_account:'没有账号？',
    language:'语言',
    login_subtitle:'登录体验世界杯',
    register_subtitle:'创建账号 · 免费',
    select_gender:'选择性别',
    gender_male:'男',gender_female:'女',gender_other:'其他',gender_prefer_not:'不愿透露',
    continue_with:'或使用以下方式继续',
    sign_in:'登录',sign_up:'创建账号',
    live_matches:'直播赛事',next_matches:'即将开始',
    see_all:'查看全部 →',countdown_title:'倒计时',
    days:'天',hours:'小时',minutes:'分钟',seconds:'秒',
    wc_starts:'世界杯开幕',live_soon:'实时比分将显示在这里',
    live_now:'直播',updated_at:'更新于:',auto_refresh:'30秒自动刷新',
    live_info:'进球、黄牌和统计数据将实时更新。',
    wc_date:'2026年世界杯将于2026年6月11日开幕',
    wc_opening:'📍 开幕：阿兹特克球场 · 墨西哥城',
    matches_title:'赛程',all:'全部',today:'今天',tomorrow:'明天',
    venues:'官方球场',
    calendar_title:'赛程表',
    no_matches_today:'今天没有比赛',no_matches_tomorrow:'明天没有比赛',
    no_matches:'此期间没有比赛',
    today_live:'今天 · 进行中',
    table_title:'积分榜',group_stage:'小组赛阶段',
    top_goals:'进球最多',best_defense:'最佳防守',leader:'榜首',
    bracket_title:'淘汰赛对阵',auto_flags:'随着赛事推进自动显示国旗',
    champion:'世界冠军',
    team_col:'球队',advancing:'晋级',top_2_qualify:'前2名晋级16强',
    pg_activate:'激活我的预测',pg_activate_sub:'完整访问 · $30 MXN 一次性',pg_reset:'更改预测',pg_reset_sub:'支付$30 · 重置全部并重新投注',pg_access_price:'访问价格',pg_reset_cost:'重置费用',pg_pesos:'墨西哥比索',pg_virtual_coins:'虚拟金币',pg_covers_all:'✓ 涵盖全部',pg_reset_warning:'您当前所有的预测将被删除且无法恢复',pg_secure_play:'通过 Google Play 安全付款',pg_secure_play_desc:'将打开 Google Play 窗口以安全完成购买。',pg_method:'支付方式',pg_card:'银行卡',pg_oxxo:'OXXO',
    grp_verifying:'正在验证访问权限…',grp_private:'私人小组',grp_desc:'创建或加入好友小组，分享你的预测并在排行榜上竞争。',grp_requires:'需要预测套餐',grp_to_access:'才能访问。',grp_coins:'1,000 金币',grp_full_access:'完整访问小组 + 预测',grp_recheck:'我已有礼物 · 验证访问',grp_pay_access:'支付并访问',grp_one_time:'一次性付款 · 访问整个2026赛事',
    scorers_soon:'射手榜即将推出',scorers_soon_desc:'射手榜将在赛事后续阶段公布。',
    bets_soon:'预测即将推出',bets_soon_desc:'本联赛的预测即将推出。',
    round_32:'32强',round_16:'16强',quarterfinals:'四分之一决赛',semifinals:'半决赛',
    goals_title:'射手榜',golden_boot:'2026世界杯金靴奖候选人',
    fourth_onwards:'第4名及以后',
    bets_title:'我的预测',long_term:'世界杯赛事',
    per_match:'按场次',specials:'特别预测',stats:'统计',
    world_champion:'世界冠军',golden_ball:'金球奖',
    buy_package:'购买预测套餐',price:'$30 MXN',
    pay_card:'银行卡',pay_oxxo:'OXXO',pay_transfer:'转账',
    pay_btn:'支付 $30 MXN',payment_success:'支付成功！',
    coins_added:'金币已添加到您的账户',
    world_champion_q:'哪支球队将举起奖杯？',
    top_scorer_q:'本届赛事最佳射手',
    best_player_q:'世界杯最佳球员',
    group_winners:'小组冠军',
    draw:'平局',goals_label:'进球',over:'大 +2.5',under:'小 -2.5',
    btts:'双方进球',both_score:'✓ 双方均进',not_both_score:'✗ 非双方',
    double_chance:'双重机会',exact_score:'精确比分',
    first_scorer:'首个进球者',handicap:'让球',
    save_prediction:'保存预测',prediction_saved:'预测已保存',
    coins_enough:'您的金币足以支付所有预测',
    insufficient_balance:'余额不足 · 购买另一个套餐',
    cancel:'取消',change:'更改',
    predictions_ready:'预测准备好保存',predictions_incomplete:'完成您的预测',
    best_scorers:'世界杯最佳射手',
    groups_title:'我的小组',create_group:'创建小组',join_group:'加入',
    join_code:'小组代码',group_name:'小组名称',
    ranking:'排名',predictions:'预测',members:'成员',
    report:'报告',chat:'聊天',lock:'锁定',
    group_code:'代码',copy:'复制',share_group:'分享小组',
    invite_friends:'邀请你的朋友',copied:'已复制！',
    no_members:'暂无成员',you:'你',points:'积分',
    delete_group:'删除小组',delete:'删除',
    locked_state:'🔒 已锁定',open_state:'⚡ 开放',view_group:'查看 →',
    write_message:'输入消息...',
    profile_title:'我的档案',share_app:'分享应用',
    admin_panel:'管理面板',registered:'已注册',with_package:'有套餐',
    gift_coins:'赠送金币',no_package:'无套餐',income:'收入',share_link:'分享链接',
    active_session:'会话活跃',my_account:'我的账户',
    pf_name:'姓名',pf_email:'电子邮箱',pf_birth:'出生日期',pf_nat:'国籍',pf_gender:'性别',pf_db_title:'数据库',pf_db_desc:'您的数据已安全存储。您可以随时请求删除。',
    loading:'加载中...',error:'错误',retry:'重试',
    tbd:'待定',active:'活跃',
  },
  ko:{
    nav_home:'홈',nav_matches:'경기',nav_table:'순위',
    nav_goals:'득점왕',nav_bets:'예측',nav_groups:'그룹',nav_profile:'프로필',nav_switch:'전환',
    login:'로그인',register:'회원가입',logout:'로그아웃',
    email:'이메일',password:'비밀번호',name:'이름',
    birthdate:'생년월일',nationality:'국적',gender:'성별',
    have_account:'계정이 있으신가요?',no_account:'계정이 없으신가요?',
    language:'언어',
    login_subtitle:'월드컵을 함께 즐기려면 로그인하세요',
    register_subtitle:'계정 만들기 · 무료',
    select_gender:'성별 선택',
    gender_male:'남성',gender_female:'여성',gender_other:'기타',gender_prefer_not:'말하고 싶지 않음',
    continue_with:'또는 계속하기',
    sign_in:'로그인',sign_up:'계정 만들기',
    live_matches:'실시간 경기',next_matches:'예정 경기',
    see_all:'전체 보기 →',countdown_title:'카운트다운',
    days:'일',hours:'시간',minutes:'분',seconds:'초',
    wc_starts:'월드컵 시작',live_soon:'실시간 점수가 여기에 표시됩니다',
    live_now:'생중계',updated_at:'업데이트:',auto_refresh:'30초 자동 새로고침',
    live_info:'골, 카드, 통계가 실시간으로 업데이트됩니다.',
    wc_date:'2026 월드컵은 2026년 6월 11일 시작됩니다',
    wc_opening:'📍 개막: 에스타디오 아스테카 · 멕시코시티',
    matches_title:'경기',all:'전체',today:'오늘',tomorrow:'내일',
    venues:'공식 경기장',
    calendar_title:'일정',
    no_matches_today:'오늘 경기 없음',no_matches_tomorrow:'내일 경기 없음',
    no_matches:'이 기간에 경기 없음',
    today_live:'오늘 · 진행 중',
    table_title:'순위표',group_stage:'조별 리그',
    top_goals:'최다 득점',best_defense:'최고 수비',leader:'선두',
    bracket_title:'토너먼트 대진표',auto_flags:'경기 진행에 따라 국기가 자동으로 표시됩니다',
    champion:'월드컵 우승팀',
    team_col:'팀',advancing:'진출',top_2_qualify:'상위 2팀이 16강 진출',
    pg_activate:'내 예측 활성화',pg_activate_sub:'전체 이용 · $30 MXN 일회성',pg_reset:'예측 변경',pg_reset_sub:'$30 결제 · 전체 초기화 후 다시 베팅',pg_access_price:'이용 가격',pg_reset_cost:'초기화 비용',pg_pesos:'멕시코 페소',pg_virtual_coins:'가상 코인',pg_covers_all:'✓ 전부 포함',pg_reset_warning:'현재 모든 예측이 삭제되며 복구할 수 없습니다',pg_secure_play:'Google Play를 통한 안전한 결제',pg_secure_play_desc:'Google Play 창이 열려 안전하게 구매를 완료합니다.',pg_method:'결제 수단',pg_card:'카드',pg_oxxo:'OXXO',
    grp_verifying:'접근 확인 중…',grp_private:'비공개 그룹',grp_desc:'친구 그룹을 만들거나 참여하고, 예측을 공유하며 순위에서 경쟁하세요.',grp_requires:'예측 패키지가 필요합니다',grp_to_access:'이용하려면.',grp_coins:'1,000 코인',grp_full_access:'그룹 + 예측 전체 이용',grp_recheck:'이미 선물 있음 · 접근 확인',grp_pay_access:'결제하고 이용하기',grp_one_time:'일회성 결제 · 2026 대회 전체 이용',
    scorers_soon:'득점왕 곧 공개',scorers_soon_desc:'득점 순위표는 대회 후반 단계에서 제공됩니다.',
    bets_soon:'예측 곧 공개',bets_soon_desc:'이 리그의 예측은 곧 제공됩니다.',
    round_32:'32강',round_16:'16강',quarterfinals:'8강',semifinals:'4강',
    goals_title:'득점왕',golden_boot:'2026 월드컵 골든 부트 후보',
    fourth_onwards:'4위 이후',
    bets_title:'내 예측',long_term:'월드컵 경기',
    per_match:'경기별',specials:'특별 예측',stats:'통계',
    world_champion:'월드 챔피언',golden_ball:'골든 볼',
    buy_package:'예측 패키지 구매',price:'$30 MXN',
    pay_card:'카드',pay_oxxo:'OXXO',pay_transfer:'이체',
    pay_btn:'$30 MXN 결제',payment_success:'결제 완료!',
    coins_added:'코인이 계정에 추가되었습니다',
    world_champion_q:'어떤 팀이 우승컵을 들어올릴까요?',
    top_scorer_q:'대회 최다 득점자',
    best_player_q:'월드컵 최우수 선수',
    group_winners:'조 우승팀',
    draw:'무승부',goals_label:'골',over:'오버 +2.5',under:'언더 -2.5',
    btts:'양팀 득점',both_score:'✓ 양팀 득점',not_both_score:'✗ 양팀 미득점',
    double_chance:'더블 찬스',exact_score:'정확한 스코어',
    first_scorer:'첫 번째 득점자',handicap:'핸디캡',
    save_prediction:'예측 저장',prediction_saved:'예측 저장됨',
    coins_enough:'모든 예측에 충분한 코인이 있습니다',
    insufficient_balance:'잔액 부족 · 패키지 추가 구매',
    cancel:'취소',change:'변경',
    predictions_ready:'저장 준비 완료',predictions_incomplete:'예측을 완료하세요',
    best_scorers:'월드컵 최다 득점자',
    groups_title:'내 그룹',create_group:'그룹 만들기',join_group:'참가',
    join_code:'그룹 코드',group_name:'그룹 이름',
    ranking:'순위',predictions:'예측',members:'멤버',
    report:'보고서',chat:'채팅',lock:'잠금',
    group_code:'코드',copy:'복사',share_group:'그룹 공유',
    invite_friends:'친구를 초대하세요',copied:'복사됨!',
    no_members:'아직 멤버 없음',you:'나',points:'점수',
    delete_group:'그룹 삭제',delete:'삭제',
    locked_state:'🔒 잠김',open_state:'⚡ 열림',view_group:'보기 →',
    write_message:'메시지를 입력하세요...',
    profile_title:'내 프로필',share_app:'앱 공유',
    admin_panel:'관리자 패널',registered:'등록됨',with_package:'패키지 보유',
    gift_coins:'코인 선물',no_package:'패키지 없음',income:'수입',share_link:'링크 공유',
    active_session:'세션 활성',my_account:'내 계정',
    pf_name:'이름',pf_email:'이메일',pf_birth:'생년월일',pf_nat:'국적',pf_gender:'성별',pf_db_title:'데이터베이스',pf_db_desc:'귀하의 데이터는 안전하게 저장됩니다. 언제든지 삭제를 요청할 수 있습니다.',
    loading:'로딩 중...',error:'오류',retry:'다시 시도',
    tbd:'미정',active:'활성',
  },
  fr:{
    nav_home:'Accueil',nav_matches:'Matchs',nav_table:'Classement',
    nav_goals:'Buteurs',nav_bets:'Pronostics',nav_groups:'Groupes',nav_profile:'Profil',nav_switch:'Changer',
    login:'Se connecter',register:"S'inscrire",logout:'Se déconnecter',
    email:'Email',password:'Mot de passe',name:'Nom complet',
    birthdate:'Date de naissance',nationality:'Nationalité',gender:'Genre',
    have_account:'Déjà un compte?',no_account:'Pas de compte?',
    language:'Langue',
    login_subtitle:'Connectez-vous pour vivre la Coupe du Monde',
    register_subtitle:'Créez votre compte · Gratuit',
    select_gender:'Sélectionnez votre genre',
    gender_male:'Masculin',gender_female:'Féminin',gender_other:'Autre',gender_prefer_not:'Préfère ne pas dire',
    continue_with:'ou continuer avec',
    sign_in:'SE CONNECTER',sign_up:'CRÉER UN COMPTE',
    live_matches:'Matchs en Direct',next_matches:'Prochains Matchs',
    see_all:'Voir tout →',countdown_title:'Compte à Rebours',
    days:'jours',hours:'heures',minutes:'minutes',seconds:'secondes',
    wc_starts:'La Coupe du Monde commence',live_soon:'Les scores en direct apparaîtront ici',
    live_now:'EN DIRECT',updated_at:'Mis à jour:',auto_refresh:'Actualisation 30s',
    live_info:'Les buts, cartons et statistiques seront mis à jour en temps réel.',
    wc_date:'La Coupe du Monde 2026 commence le 11 juin 2026',
    wc_opening:'📍 Ouverture: Estadio Azteca · Mexico',
    matches_title:'MATCHS',all:'Tous',today:"Aujourd'hui",tomorrow:'Demain',
    venues:'Stades Officiels',
    calendar_title:'CALENDRIER',
    no_matches_today:"Pas de matchs aujourd'hui",no_matches_tomorrow:'Pas de matchs demain',
    no_matches:'Pas de matchs sur cette période',
    today_live:"AUJOURD'HUI · MATCHS EN COURS",
    table_title:'CLASSEMENT',group_stage:'Phase de groupes',
    top_goals:'Meilleur buteur',best_defense:'Meilleure défense',leader:'Leader',
    bracket_title:'TABLEAU ÉLIMINATOIRE',auto_flags:'Les drapeaux se mettent à jour automatiquement',
    champion:'CHAMPION DU MONDE',
    team_col:'Équipe',advancing:'QUAL',top_2_qualify:'Les 2 premiers se qualifient',
    pg_activate:'ACTIVER MON PRONOSTIC',pg_activate_sub:'Accès complet · $30 MXN une seule fois',pg_reset:'MODIFIER LES PRONOSTICS',pg_reset_sub:'Payez $30 · réinitialisez tout et pariez à nouveau',pg_access_price:'PRIX D\'ACCÈS',pg_reset_cost:'COÛT DE RÉINITIALISATION',pg_pesos:'pesos mexicains',pg_virtual_coins:'PIÈCES VIRTUELLES',pg_covers_all:'✓ Couvrent TOUT',pg_reset_warning:'TOUS vos pronostics actuels seront supprimés et ne pourront pas être récupérés',pg_secure_play:'Paiement sécurisé via Google Play',pg_secure_play_desc:'La fenêtre Google Play s\'ouvrira pour finaliser votre achat en toute sécurité.',pg_method:'MODE DE PAIEMENT',pg_card:'Carte',pg_oxxo:'OXXO',
    grp_verifying:'Vérification de l\'accès…',grp_private:'GROUPES PRIVÉS',grp_desc:'Créez ou rejoignez des groupes d\'amis, partagez vos pronostics et affrontez-les au classement.',grp_requires:'Nécessite le pack de pronostics',grp_to_access:'pour accéder.',grp_coins:'1 000 PIÈCES',grp_full_access:'Accès complet aux Groupes + Pronostics',grp_recheck:'J\'ai déjà un cadeau · Vérifier l\'accès',grp_pay_access:'PAYER ET ACCÉDER',grp_one_time:'Paiement unique · Accès à tout le tournoi 2026',
    scorers_soon:'Buteurs à venir',scorers_soon_desc:'Le classement des buteurs sera disponible à une phase ultérieure du tournoi.',
    bets_soon:'Pronostics à venir',bets_soon_desc:'Les pronostics pour cette ligue seront bientôt disponibles.',
    round_32:'TOUR DE 32',round_16:'HUITIÈMES',quarterfinals:'QUARTS',semifinals:'DEMIS',
    goals_title:'BUTEURS',golden_boot:"Candidats au Soulier d'Or de la Coupe 2026",
    fourth_onwards:'4e ET PLUS',
    bets_title:'MES PRONOSTICS',long_term:'Matchs Coupe du Monde',
    per_match:'Par Match',specials:'Spéciaux',stats:'Statistiques',
    world_champion:'Champion du Monde',golden_ball:"Ballon d'Or",
    buy_package:'Acheter un Pack de Pronostics',price:'$30 MXN',
    pay_card:'Carte',pay_oxxo:'OXXO',pay_transfer:'Virement',
    pay_btn:'Payer $30 MXN',payment_success:'PAIEMENT RÉUSSI!',
    coins_added:'pièces ajoutées à votre compte',
    world_champion_q:'Quelle équipe soulèvera le trophée?',
    top_scorer_q:'Meilleur buteur du tournoi',
    best_player_q:'Meilleur joueur de la Coupe du Monde',
    group_winners:'VAINQUEURS DE GROUPE',
    draw:'Match nul',goals_label:'BUTS',over:'Plus +2.5',under:'Moins -2.5',
    btts:'Les deux marquent',both_score:'✓ Les deux marquent',not_both_score:'✗ Pas les deux',
    double_chance:'DOUBLE CHANCE',exact_score:'SCORE EXACT',
    first_scorer:'PREMIER BUTEUR',handicap:'HANDICAP',
    save_prediction:'ENREGISTRER LE PRONOSTIC',prediction_saved:'PRONOSTIC ENREGISTRÉ',
    coins_enough:'Vous avez assez de pièces pour tous vos pronostics',
    insufficient_balance:'Solde insuffisant · Achetez un autre pack',
    cancel:'Annuler',change:'Modifier',
    predictions_ready:'PRONOSTIC PRÊT À ENREGISTRER',predictions_incomplete:'COMPLÉTEZ VOS PRONOSTICS',
    best_scorers:'MEILLEURS BUTEURS DE LA COUPE',
    groups_title:'MES GROUPES',create_group:'Créer un Groupe',join_group:'Rejoindre',
    join_code:'Code du groupe',group_name:'Nom du groupe',
    ranking:'Classement',predictions:'Pronostics',members:'Membres',
    report:'Rapport',chat:'Chat',lock:'Verrouiller',
    group_code:'Code',copy:'Copier',share_group:'Partager le groupe',
    invite_friends:'Invitez vos amis',copied:'Copié!',
    no_members:'Pas encore de membres',you:'MOI',points:'POINTS',
    delete_group:'SUPPRIMER LE GROUPE',delete:'Supprimer',
    locked_state:'🔒 Verrouillé',open_state:'⚡ Ouvert',view_group:'Voir →',
    write_message:'Écrire un message...',
    profile_title:'MON PROFIL',share_app:"Partager l'App",
    admin_panel:'PANNEAU ADMIN',registered:'Inscrits',with_package:'Avec forfait',
    gift_coins:'Pièces offertes',no_package:'Sans forfait',income:'Revenus',share_link:'Partager le lien',
    active_session:'Session active',my_account:'MON COMPTE',
    pf_name:'Nom',pf_email:'E-mail',pf_birth:'Date de naissance',pf_nat:'Nationalité',pf_gender:'Genre',pf_db_title:'BASE DE DONNÉES',pf_db_desc:'Vos données sont stockées en toute sécurité. Vous pouvez demander leur suppression à tout moment.',
    loading:'Chargement...',error:'Erreur',retry:'Réessayer',
    tbd:'À déterminer',active:'Actif',
  },
};

// ── Auto-detect language from nationality ──────────────────────
const LANG_BY_NAT={
  // Spanish
  'México':'es','España':'es','Argentina':'es','Colombia':'es','Chile':'es',
  'Venezuela':'es','Perú':'es','Ecuador':'es','Bolivia':'es','Uruguay':'es',
  'Paraguay':'es','Cuba':'es','Guatemala':'es','Honduras':'es','Nicaragua':'es',
  'Costa Rica':'es','Panamá':'es','Rep. Dominicana':'es','Puerto Rico':'es',
  // English
  'Estados Unidos':'en','USA':'en','Canadá':'en','Reino Unido':'en',
  'Australia':'en','Nueva Zelanda':'en','Jamaica':'en','Trinidad':'en',
  // Portuguese
  'Brasil':'pt','Portugal':'pt','Angola':'pt','Mozambique':'pt',
  // French
  'Francia':'fr','Bélgica':'fr','Suiza':'fr','Senegal':'fr','Costa de Marfil':'fr',
  'Marruecos':'fr','Argelia':'fr','Túnez':'fr','Haití':'fr','Camerún':'fr',
  // Korean
  'Corea del Sur':'ko','Rep. de Corea':'ko',
};

const LANG_FLAGS={'es':'🇲🇽','en':'🇺🇸','pt':'🇧🇷','fr':'🇫🇷','zh':'🇨🇳','ko':'🇰🇷'};
const LANG_NAMES={'es':'Español','en':'English','pt':'Português','fr':'Français','zh':'中文','ko':'한국어'};

// React Context for language
const LangCtx=createContext((k)=>TRANSLATIONS.es[k]||k);
const useLang=()=>useContext(LangCtx);

// API-Football: peticiones proxeadas por el backend (clave solo en servidor)
const WC_ID     = 1;   // tournament league ID
const WC_SEASON = 2026;

// ── API fetch helper — usa proxy del servidor ─────────
const afFetch = async (endpoint) => {
  try {
    const r = await fetch(`/api/af${endpoint}`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = await r.json();
    return d.response || null;
  } catch(e) { console.warn('API-Football proxy error:', e); return null; }
};

// ── Transformers: API response → formato de la app ──
const afFixtureToLive = f => ({
  id:     f.fixture.id,
  home:   f.teams.home.name,
  away:   f.teams.away.name,
  hs:     f.goals.home ?? 0,
  as:     f.goals.away ?? 0,
  min:    f.fixture.status.elapsed ?? 0,
  phase:  f.league.round,
  venue:  f.fixture.venue.name,
  city:   f.fixture.venue.city,
  events: [],
  homeFlag: f.teams.home.logo,
  awayFlag: f.teams.away.logo,
});

const afFixtureToNext = f => ({
  id:      f.fixture.id,
  home:    f.teams.home.name,
  away:    f.teams.away.name,
  isoDate: f.fixture.date.slice(0,10),
  date:    new Date(f.fixture.date).toLocaleDateString('es',{day:'numeric',month:'short'}),
  time:    new Date(f.fixture.date).toLocaleTimeString('es',{hour:'2-digit',minute:'2-digit'}),
  phase:   f.league.round,
  venue:   f.fixture.venue.name,
  city:    f.fixture.venue.city,
  wx:      {ic:'🌤️', desc:'Datos en vivo', t:'--°C'},
  odds:    [],
});

const afScorer = (p,i) => ({
  n:     p.player.name,
  team:  p.statistics[0]?.team?.name || '',
  g:     p.statistics[0]?.goals?.total || 0,
  a:     p.statistics[0]?.goals?.assists || 0,
  debut: '', ori: '',
  bio:   `${p.player.nationality} · ${p.player.age} años`,
  wiki:  null,
  photo: p.player.photo,
});

const afStandings = groups => groups.map(group => ({
  name: group[0]?.group || 'Grupo',
  teams: group.map(t => ({
    n:   t.team.name,
    pj:  t.all.played,
    g:   t.all.win,
    e:   t.all.draw,
    p:   t.all.lose,
    gf:  t.all.goals.for,
    gc:  t.all.goals.against,
    pts: t.points,
  }))
}));


const css = `
@import url('https://fonts.googleapis.com/css2?family=Bebas+Neue&family=DM+Sans:wght@300;400;500;600;700&display=swap');
*{box-sizing:border-box;margin:0;padding:0;}
:root{
  --bg:#09091a;--surf:#0f0f24;--surf2:#14142e;--surf3:#1a1a38;
  --gold:#F0A500;--gold-rgb:240,165,0;--gold2:#C88500;--gold-dim:#C48F00;--gold-dim-rgb:196,143,0;--gold-text-dim:#A07830;--blob-a:#C8102E;--blob-b:#006847;--blob-c:#002868;--acc:#4F8EF7;
  --grn:#1EC66C;--red:#c8102e;--ylw:#FFCC00;
  --txt:#F0F4FF;--muted:#6B82AF;--dim:#8A9BC9;
  --br:rgba(255,255,255,0.07);--r:16px;
  --ff:'Bebas Neue',sans-serif;--fb:'DM Sans',sans-serif;
  --shadow:0 4px 24px rgba(0,0,0,.5);
  --glow:0 0 24px rgba(var(--gold-rgb),.22);
}
body{font-family:var(--fb);background:var(--bg);color:var(--txt);height:100%;overflow:hidden;}
.app{max-width:430px;margin:0 auto;height:100dvh;overflow:hidden;display:flex;flex-direction:column;position:relative;isolation:isolate;
  background:
    url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='430' height='900'><filter id='r' x='-80%' y='-80%' width='260%' height='260%'><feGaussianBlur stdDeviation='52'/></filter><path d='M-90,-50 C70,-100 330,-15 410,55 C320,195 195,335 30,380 C-60,340 -90,235 -90,-50Z' fill='%23C8102E' opacity='.5' filter='url(%23r)'/><path d='M-40,380 C30,360 130,370 90,460 C60,530 -40,490 -40,380Z' fill='%23C8102E' opacity='.25' filter='url(%23r)'/></svg>"),
    url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='430' height='900'><filter id='g' x='-80%' y='-80%' width='260%' height='260%'><feGaussianBlur stdDeviation='48'/></filter><path d='M520,-50 C350,-100 95,-15 20,55 C110,195 240,325 410,375 C490,335 520,235 520,-50Z' fill='%23006847' opacity='.45' filter='url(%23g)'/><path d='M470,370 C400,350 300,365 350,455 C380,525 470,490 470,370Z' fill='%23006847' opacity='.22' filter='url(%23g)'/></svg>"),
    url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='430' height='900'><filter id='b' x='-80%' y='-80%' width='260%' height='260%'><feGaussianBlur stdDeviation='58'/></filter><path d='M-80,950 C40,640 125,665 215,648 C305,665 390,640 510,950Z' fill='%23002868' opacity='.58' filter='url(%23b)'/><path d='M60,648 C120,580 310,580 370,648 C320,700 110,700 60,648Z' fill='%23002868' opacity='.30' filter='url(%23b)'/></svg>"),
    linear-gradient(175deg,#0f0f24 0%,#09091a 50%,#0d060f 100%);
  background-size:100% 100%;background-repeat:no-repeat;}
.app.theme-liga{
  background:
    linear-gradient(180deg,rgba(9,9,26,.82) 0%,rgba(9,9,26,.66) 45%,rgba(6,20,12,.78) 100%),
    url('/fondo-ligamx.jpg') center top/cover no-repeat,
    var(--bg);
}
.app.theme-liga .bg-shapes{display:none;}
.app.theme-liga::before{
  background:linear-gradient(90deg,#006847 0%,#006847 30%,#F0F4FF 50%,#c8102e 70%,#c8102e 100%);}
.app.theme-liga .ncard{margin:0 30px 11px!important;background:rgba(15,15,36,.35)!important;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);}
.app.theme-liga .mc{margin:0 30px 12px;background:rgba(15,15,36,.35);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);box-shadow:none;}
.app.theme-liga .bnav{background:rgba(6,14,28,.55);}
.app.theme-liga .glass{background:rgba(15,15,36,.35)!important;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);}
.app::before{content:'';position:absolute;top:0;left:0;right:0;height:2px;
  background:linear-gradient(90deg,#c8102e 0%,#c8102e 28%,var(--gold) 50%,#006847 72%,#002868 100%);
  z-index:200;opacity:.6;}
.scr{flex:1;overflow-y:auto;overflow-x:hidden;padding-bottom:calc(84px + env(safe-area-inset-bottom));}
.scr::-webkit-scrollbar{display:none;}
.bnav{position:absolute;bottom:0;left:0;right:0;height:76px;
  background:rgba(6,14,28,0.97);border-top:1px solid rgba(var(--gold-rgb),0.12);
  display:flex;align-items:center;justify-content:space-around;
  padding:0 4px calc(6px + env(safe-area-inset-bottom));z-index:100;backdrop-filter:blur(28px);
  box-shadow:0 -6px 24px rgba(0,0,0,.4);}
.nitem{display:flex;flex-direction:column;align-items:center;gap:2px;
  padding:6px 2px;border-radius:12px;cursor:pointer;transition:all .25s;flex:1;}
.nitem.on{background:rgba(var(--gold-rgb),0.08);}
.nicon{font-size:20px;transition:transform .25s;}
.nitem.on .nicon{transform:scale(1.12);}
.nlbl{font-size:9px;font-weight:700;letter-spacing:.3px;text-transform:uppercase;color:var(--muted);}
.nitem.on .nlbl{color:var(--gold);}
.live{display:inline-flex;align-items:center;gap:5px;
  background:linear-gradient(135deg,#c8102e,#8b0e20);color:#fff;
  font-size:10px;font-weight:800;padding:3px 10px;border-radius:20px;
  letter-spacing:1.5px;text-transform:uppercase;
  box-shadow:0 2px 12px rgba(200,16,46,.45);}
.ldot{width:6px;height:6px;background:#fff;border-radius:50%;animation:blink 1s infinite;}
@keyframes blink{0%,100%{opacity:1;}50%{opacity:.2;}}
@keyframes spin{from{transform:rotate(0)}to{transform:rotate(360deg)}}
@keyframes fin{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:translateY(0)}}
@keyframes slidein{from{transform:translateX(30px);opacity:0}to{transform:translateX(0);opacity:1}}
@keyframes popbadge{0%{transform:scale(0)}80%{transform:scale(1.2)}100%{transform:scale(1)}}
@keyframes slide{0%{transform:translateX(-100%)}100%{transform:translateX(350%)}}
@keyframes pulse{0%,100%{box-shadow:var(--glow)}50%{box-shadow:0 0 32px rgba(var(--gold-rgb),.3)}}
@keyframes marquee{0%{transform:translateX(100%)}100%{transform:translateX(-100%)}}
@keyframes elimGlow{0%,100%{box-shadow:0 0 6px rgba(var(--gold-rgb),.5);border-color:rgba(var(--gold-rgb),.6)}50%{box-shadow:0 0 18px rgba(var(--gold-rgb),.95),0 0 28px rgba(var(--gold-rgb),.5);border-color:rgba(var(--gold-rgb),1)}}
.leader-glow{animation:elimGlow 1.8s ease-in-out infinite;border:1px solid rgba(var(--gold-rgb),.6);border-radius:10px}
.score-live{animation:elimGlow 1.2s ease-in-out infinite;padding:1px 6px;border-radius:8px;color:var(--gold)!important}
.marquee-wrap{overflow:hidden;white-space:nowrap;background:linear-gradient(90deg,rgba(200,16,46,.12),rgba(var(--gold-rgb),.08));border-top:1px solid rgba(var(--gold-rgb),.2);border-bottom:1px solid rgba(var(--gold-rgb),.2);padding:8px 0;}
.marquee-text{display:inline-block;padding-left:100%;font-size:14px;font-weight:700;color:var(--gold);animation-name:marquee;animation-timing-function:linear;animation-iteration-count:infinite;}
.marquee-text:hover{animation-play-state:paused;}
.fin{animation:fin .35s ease forwards;}
.inp{width:100%;background:var(--surf2);border:1.5px solid var(--br);
  border-radius:12px;padding:14px 16px;color:var(--txt);font-family:var(--fb);
  font-size:15px;outline:none;transition:border-color .2s,box-shadow .2s;}
.inp:focus{border-color:var(--gold);box-shadow:0 0 0 3px rgba(var(--gold-rgb),.1);}
.inp::placeholder{color:var(--muted);}
.btn{width:100%;background:linear-gradient(135deg,var(--gold),var(--gold2));
  color:#000;border:none;border-radius:14px;padding:15px;
  font-family:var(--ff);font-size:20px;letter-spacing:1px;cursor:pointer;
  transition:all .18s;font-weight:400;
  box-shadow:0 4px 18px rgba(var(--gold-rgb),.35);}
.btn:hover{opacity:.92;transform:translateY(-1px);box-shadow:0 6px 24px rgba(var(--gold-rgb),.45);}
.btn:active{transform:scale(.98) translateY(0);}
.btng{width:100%;background:var(--surf2);color:var(--txt);border:1.5px solid var(--br);border-radius:12px;padding:14px;font-family:var(--fb);font-size:15px;font-weight:600;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:10px;transition:all .2s;}
.btng:hover{border-color:var(--gold);background:var(--surf3);}
.tpill{flex-shrink:0;padding:7px 16px;border-radius:20px;font-size:13px;font-weight:600;cursor:pointer;background:var(--surf2);color:var(--muted);border:1.5px solid transparent;transition:all .2s;font-family:var(--fb);}
.tpill.on{background:rgba(var(--gold-rgb),.12);color:var(--gold);border-color:rgba(var(--gold-rgb),.4);}
.tpill.elim-glow{animation:elimGlow 1.6s ease-in-out infinite;color:var(--gold)!important;font-weight:700;}
.mc{margin:0 16px 12px;border-radius:var(--r);border:1px solid rgba(255,255,255,0.08);overflow:hidden;cursor:pointer;transition:transform .15s,border-color .2s,box-shadow .2s;
  background:
    radial-gradient(ellipse 90% 65% at 0% 100%, rgba(0,104,71,0.16) 0%,transparent 50%),
    radial-gradient(ellipse 90% 65% at 100% 0%, rgba(200,16,46,0.14) 0%,transparent 50%),
    var(--surf);
  box-shadow:0 1px 0 rgba(200,16,46,0.08) inset,0 -1px 0 rgba(0,104,71,0.08) inset;}
.mc:hover{transform:scale(1.015);border-color:rgba(var(--gold-rgb),.4);
  box-shadow:
    0 6px 32px rgba(0,0,0,.45),
    0 0 28px rgba(200,16,46,.15),
    0 0 28px rgba(0,40,104,.14),
    0 1px 0 rgba(200,16,46,0.12) inset,
    0 -1px 0 rgba(0,104,71,0.12) inset;}
.mc:active{transform:scale(.99);}
`;

const FLAGS={
  // Grupos A-D
  'México':'🇲🇽','Corea del Sur':'🇰🇷','Sudáfrica':'🇿🇦','Playoff UEFA B':'🏳',
  'Canadá':'🇨🇦','Suiza':'🇨🇭','Qatar':'🇶🇦','Bosnia-Herzegovina':'🇧🇦',
  'Brasil':'🇧🇷','Marruecos':'🇲🇦','Escocia':'🏴󠁧󠁢󠁳󠁣󠁴󠁿','Haití':'🇭🇹',
  'USA':'🇺🇸','Australia':'🇦🇺','Paraguay':'🇵🇾','Türkiye':'🇹🇷',
  // Grupos E-H
  'Alemania':'🇩🇪','Ecuador':'🇪🇨','Costa de Marfil':'🇨🇮','Curazao':'🇨🇼',
  'Países Bajos':'🇳🇱','Japón':'🇯🇵','Túnez':'🇹🇳','Playoff UEFA F':'🏳',
  'Bélgica':'🇧🇪','Irán':'🇮🇷','Egipto':'🇪🇬','Nueva Zelanda':'🇳🇿',
  'España':'🇪🇸','Uruguay':'🇺🇾','Arabia Saudita':'🇸🇦','Cabo Verde':'🇨🇻',
  // Grupos I-L
  'Francia':'🇫🇷','Senegal':'🇸🇳','Noruega':'🇳🇴','Playoff AFC':'🏳',
  'Argentina':'🇦🇷','Austria':'🇦🇹','Argelia':'🇩🇿','Jordania':'🇯🇴',
  'Portugal':'🇵🇹','Colombia':'🇨🇴','Uzbekistán':'🇺🇿','Playoff Concacaf':'🏳',
  'Inglaterra':'🏴󠁧󠁢󠁥󠁮󠁧󠁿','Croacia':'🇭🇷','Panamá':'🇵🇦','Ghana':'🇬🇭',
  // Equipos confirmados sorteo oficial
  'Polonia':'🇵🇱','Serbia':'🇷🇸','Chile':'🇨🇱',
  'Irak':'🇮🇶','Dinamarca':'🇩🇰','Bolivia':'🇧🇴','Surinam':'🇸🇷',
  'Rep. de Corea':'🇰🇷','República Checa':'🇨🇿','Suecia':'🇸🇪',
  'Congo DR':'🇨🇩','Kosovo':'🇽🇰','Italia':'🇮🇹',
  'Bosnia y Herzegovina':'🇧🇦','Turquía':'🇹🇷',
};
const COLS={
  'Brasil':'#F9D902','Argentina':'#74ACDF','Francia':'#4169E1','Alemania':'#ddd',
  'España':'#AA151B','Portugal':'#006600','Inglaterra':'#CF081F','Uruguay':'#5EB6E4',
  'México':'#006847','USA':'#B22234','Canadá':'#FF0000','Países Bajos':'#FF6600',
  'Bélgica':'#EF3340','Croacia':'#FF3333','Japón':'#BC002D','Marruecos':'#C1272D',
  'Colombia':'#FCD116','Ecuador':'#FFD100','Polonia':'#DC143C','Noruega':'#EF2B2D',
  'Senegal':'#00853F','Ghana':'#006B3F','Corea del Sur':'#CD2E3A','Sudáfrica':'#007A4D',
  'Escocia':'#003DA5','Haití':'#00209F','Qatar':'#8D1B3D','Suiza':'#FF0000',
  'Bosnia-Herzegovina':'#002395','Australia':'#00843D','Paraguay':'#D52B1E',
  'Türkiye':'#E30A17','Costa de Marfil':'#F77F00','Curazao':'#003DA5',
  'Túnez':'#E70013','Irán':'#239F40','Egipto':'#CE1126','Nueva Zelanda':'#00247D',
  'Arabia Saudita':'#006C35','Cabo Verde':'#003893','Argelia':'#006233',
  'Jordania':'#007A3D','Austria':'#ED2939','Uzbekistán':'#1EB53A',
  'Panamá':'#DA121A',
};

const LIVE_MATCHES=[];
// Live match data will be populated by sports API (SportRadar / API-Football)
// when the tournament begins on June 11, 2026.
const NEXT_MATCHES=[
  // ══ JORNADA 1 ══════════════════════════════════════════════════
  // Jue 11 Jun
  {id:1,  home:'México',              away:'Sudáfrica',           isoDate:'2026-06-11',date:'Jun 11',time:'13:00',phase:'Grupo A · J1 · P1',  venue:'Estadio Azteca',                  city:'Tlalpan, CDMX',        wx:{ic:'⛅',desc:'Parcialmente nublado',t:'18°C'},odds:[1.8,3.5,4.5]},
  {id:2,  home:'Corea del Sur',       away:'República Checa',     isoDate:'2026-06-11',date:'Jun 11',time:'20:00',phase:'Grupo A · J1 · P2',  venue:'Estadio Guadalajara',             city:'Zapopan, Jalisco',     wx:{ic:'☀️',desc:'Soleado',t:'28°C'},            odds:[2.2,3.1,3.0]},
  // Vie 12 Jun
  {id:3,  home:'Canadá',              away:'Bosnia y Herzegovina',isoDate:'2026-06-12',date:'Jun 12',time:'13:00',phase:'Grupo B · J1 · P3',  venue:'Toronto Stadium',                 city:'Toronto, Ontario',     wx:{ic:'🌤️',desc:'Agradable',t:'22°C'},         odds:[1.9,3.4,4.0]},
  {id:4,  home:'USA',                 away:'Paraguay',            isoDate:'2026-06-12',date:'Jun 12',time:'19:00',phase:'Grupo D · J1 · P4',  venue:'Los Angeles Stadium',             city:'Inglewood, California',wx:{ic:'☀️',desc:'Soleado',t:'27°C'},            odds:[1.7,3.5,4.8]},
  // Sáb 13 Jun
  {id:5,  home:'Qatar',               away:'Suiza',               isoDate:'2026-06-13',date:'Jun 13',time:'13:00',phase:'Grupo B · J1 · P5',  venue:'San Francisco Bay Area Stadium',  city:'Santa Clara, CA',      wx:{ic:'🌫️',desc:'Neblina costera',t:'16°C'},    odds:[5.0,3.8,1.6]},
  {id:6,  home:'Brasil',              away:'Marruecos',           isoDate:'2026-06-13',date:'Jun 13',time:'16:00',phase:'Grupo C · J1 · P6',  venue:'New York New Jersey Stadium',     city:'East Rutherford, NJ',  wx:{ic:'🌤️',desc:'Mayormente soleado',t:'23°C'},odds:[1.4,4.0,7.5]},
  {id:7,  home:'Haití',               away:'Escocia',             isoDate:'2026-06-13',date:'Jun 13',time:'19:00',phase:'Grupo C · J1 · P7',  venue:'Boston Stadium',                  city:'Foxborough, MA',       wx:{ic:'🌥️',desc:'Nublado',t:'19°C'},           odds:[4.0,3.2,1.9]},
  {id:8,  home:'Australia',           away:'Turquía',             isoDate:'2026-06-13',date:'Jun 13',time:'22:00',phase:'Grupo D · J1 · P8',  venue:'BC Place',                        city:'Vancouver, BC',        wx:{ic:'🌧️',desc:'Lluvia ligera',t:'16°C'},     odds:[2.0,3.3,3.5]},
  // Dom 14 Jun
  {id:9,  home:'Alemania',            away:'Curazao',             isoDate:'2026-06-14',date:'Jun 14',time:'11:00',phase:'Grupo E · J1 · P9',  venue:'Houston Stadium',                 city:'Houston, Texas',       wx:{ic:'☀️',desc:'Caluroso',t:'34°C'},           odds:[1.2,6.0,18.0]},
  {id:10, home:'Países Bajos',        away:'Japón',               isoDate:'2026-06-14',date:'Jun 14',time:'14:00',phase:'Grupo F · J1 · P10', venue:'Dallas Stadium',                  city:'Arlington, Texas',     wx:{ic:'☀️',desc:'Despejado',t:'31°C'},          odds:[1.6,3.8,5.5]},
  {id:11, home:'Costa de Marfil',     away:'Ecuador',             isoDate:'2026-06-14',date:'Jun 14',time:'17:00',phase:'Grupo E · J1 · P11', venue:'Philadelphia Stadium',            city:'Filadelfia, PA',       wx:{ic:'🌤️',desc:'Soleado parcial',t:'25°C'},   odds:[2.2,3.1,3.0]},
  {id:12, home:'Suecia',              away:'Túnez',               isoDate:'2026-06-14',date:'Jun 14',time:'20:00',phase:'Grupo F · J1 · P12', venue:'Estadio Monterrey',               city:'Guadalupe, Monterrey', wx:{ic:'⛅',desc:'Caluroso',t:'32°C'},           odds:[2.0,3.2,3.5]},
  // Lun 15 Jun
  {id:13, home:'España',              away:'Cabo Verde',          isoDate:'2026-06-15',date:'Jun 15',time:'10:00',phase:'Grupo H · J1 · P13', venue:'Atlanta Stadium',                 city:'Atlanta, Georgia',     wx:{ic:'🌤️',desc:'Caluroso',t:'31°C'},          odds:[1.2,6.5,20.0]},
  {id:14, home:'Bélgica',             away:'Egipto',              isoDate:'2026-06-15',date:'Jun 15',time:'13:00',phase:'Grupo G · J1 · P14', venue:'Seattle Stadium',                 city:'Seattle, WA',          wx:{ic:'🌧️',desc:'Lluvia',t:'16°C'},            odds:[1.5,3.8,6.5]},
  {id:15, home:'Arabia Saudita',      away:'Uruguay',             isoDate:'2026-06-15',date:'Jun 15',time:'16:00',phase:'Grupo H · J1 · P15', venue:'Miami Stadium',                   city:'Miami Gardens, FL',    wx:{ic:'⛈️',desc:'Tormenta',t:'30°C'},          odds:[4.5,3.4,1.8]},
  {id:16, home:'Irán',                away:'Nueva Zelanda',       isoDate:'2026-06-15',date:'Jun 15',time:'19:00',phase:'Grupo G · J1 · P16', venue:'Los Angeles Stadium',             city:'Inglewood, CA',        wx:{ic:'☀️',desc:'Soleado',t:'27°C'},            odds:[1.8,3.2,4.0]},
  // Mar 16 Jun
  {id:17, home:'Francia',             away:'Senegal',             isoDate:'2026-06-16',date:'Jun 16',time:'13:00',phase:'Grupo I · J1 · P17', venue:'New York New Jersey Stadium',     city:'East Rutherford, NJ',  wx:{ic:'🌤️',desc:'Agradable',t:'23°C'},         odds:[1.5,3.8,6.5]},
  {id:18, home:'Irak',                away:'Noruega',             isoDate:'2026-06-16',date:'Jun 16',time:'16:00',phase:'Grupo I · J1 · P18', venue:'Boston Stadium',                  city:'Foxborough, MA',       wx:{ic:'⛅',desc:'Nublado',t:'20°C'},            odds:[7.0,4.0,1.4]},
  {id:19, home:'Argentina',           away:'Argelia',             isoDate:'2026-06-16',date:'Jun 16',time:'19:00',phase:'Grupo J · J1 · P19', venue:'Kansas City Stadium',             city:'Kansas City, MO',      wx:{ic:'⛅',desc:'Parcialmente nublado',t:'27°C'},odds:[1.3,5.5,12.0]},
  {id:20, home:'Austria',             away:'Jordania',            isoDate:'2026-06-16',date:'Jun 16',time:'22:00',phase:'Grupo J · J1 · P20', venue:'San Francisco Bay Area Stadium',  city:'Santa Clara, CA',      wx:{ic:'🌫️',desc:'Neblina costera',t:'15°C'},   odds:[1.5,3.8,6.0]},
  // Mié 17 Jun
  {id:21, home:'Portugal',            away:'Congo DR',            isoDate:'2026-06-17',date:'Jun 17',time:'11:00',phase:'Grupo K · J1 · P21', venue:'Houston Stadium',                 city:'Houston, Texas',       wx:{ic:'☀️',desc:'Caluroso',t:'35°C'},           odds:[1.2,6.0,20.0]},
  {id:22, home:'Inglaterra',          away:'Croacia',             isoDate:'2026-06-17',date:'Jun 17',time:'14:00',phase:'Grupo L · J1 · P22', venue:'Dallas Stadium',                  city:'Arlington, Texas',     wx:{ic:'☀️',desc:'Muy caluroso',t:'33°C'},       odds:[1.6,3.6,5.5]},
  {id:23, home:'Ghana',               away:'Panamá',              isoDate:'2026-06-17',date:'Jun 17',time:'17:00',phase:'Grupo L · J1 · P23', venue:'Toronto Stadium',                 city:'Toronto, Ontario',     wx:{ic:'🌤️',desc:'Agradable',t:'20°C'},         odds:[2.2,3.2,3.0]},
  {id:24, home:'Uzbekistán',          away:'Colombia',            isoDate:'2026-06-17',date:'Jun 17',time:'20:00',phase:'Grupo K · J1 · P24', venue:'Estadio Azteca',                  city:'Tlalpan, CDMX',        wx:{ic:'⛅',desc:'Nublado',t:'19°C'},            odds:[3.5,3.5,2.0]},

  // ══ JORNADA 2 ══════════════════════════════════════════════════
  // Jue 18 Jun
  {id:25, home:'República Checa',     away:'Sudáfrica',           isoDate:'2026-06-18',date:'Jun 18',time:'10:00',phase:'Grupo A · J2',venue:'Atlanta Stadium',                 city:'Atlanta, Georgia',     wx:{ic:'🌤️',desc:'Caluroso',t:'30°C'},          odds:[2.2,3.2,2.8]},
  {id:26, home:'Suiza',               away:'Bosnia y Herzegovina',isoDate:'2026-06-18',date:'Jun 18',time:'13:00',phase:'Grupo B · J2',venue:'Los Angeles Stadium',             city:'Inglewood, California',wx:{ic:'☀️',desc:'Soleado',t:'26°C'},            odds:[1.7,3.5,4.5]},
  {id:27, home:'Canadá',              away:'Qatar',               isoDate:'2026-06-18',date:'Jun 18',time:'16:00',phase:'Grupo B · J2',venue:'BC Place',                        city:'Vancouver, BC',        wx:{ic:'🌧️',desc:'Lluvia',t:'16°C'},            odds:[1.8,3.4,4.5]},
  {id:28, home:'México',              away:'Corea del Sur',       isoDate:'2026-06-18',date:'Jun 18',time:'19:00',phase:'Grupo A · J2',venue:'Estadio Guadalajara',             city:'Zapopan, Jalisco',     wx:{ic:'⛅',desc:'Agradable',t:'25°C'},          odds:[1.4,3.8,6.5]},
  // Vie 19 Jun
  {id:29, home:'USA',                 away:'Australia',           isoDate:'2026-06-19',date:'Jun 19',time:'13:00',phase:'Grupo D · J2',venue:'Seattle Stadium',                 city:'Seattle, WA',          wx:{ic:'🌤️',desc:'Fresco',t:'18°C'},            odds:[1.6,3.5,5.0]},
  {id:30, home:'Escocia',             away:'Marruecos',           isoDate:'2026-06-19',date:'Jun 19',time:'16:00',phase:'Grupo C · J2',venue:'Boston Stadium',                  city:'Foxborough, MA',       wx:{ic:'🌥️',desc:'Nublado',t:'18°C'},           odds:[3.0,3.2,2.3]},
  {id:31, home:'Brasil',              away:'Haití',               isoDate:'2026-06-19',date:'Jun 19',time:'19:00',phase:'Grupo C · J2',venue:'Philadelphia Stadium',            city:'Filadelfia, PA',       wx:{ic:'🌤️',desc:'Agradable',t:'25°C'},         odds:[1.2,6.0,18.0]},
  {id:32, home:'Turquía',             away:'Paraguay',            isoDate:'2026-06-19',date:'Jun 19',time:'22:00',phase:'Grupo D · J2',venue:'San Francisco Bay Area Stadium',  city:'Santa Clara, CA',      wx:{ic:'🌫️',desc:'Neblina',t:'15°C'},           odds:[2.0,3.3,3.5]},
  // Sáb 20 Jun
  {id:33, home:'Países Bajos',        away:'Suecia',              isoDate:'2026-06-20',date:'Jun 20',time:'11:00',phase:'Grupo F · J2',venue:'Houston Stadium',                 city:'Houston, Texas',       wx:{ic:'☀️',desc:'Caluroso',t:'34°C'},           odds:[1.5,3.6,6.0]},
  {id:34, home:'Alemania',            away:'Costa de Marfil',     isoDate:'2026-06-20',date:'Jun 20',time:'14:00',phase:'Grupo E · J2',venue:'Toronto Stadium',                 city:'Toronto, Ontario',     wx:{ic:'🌤️',desc:'Agradable',t:'22°C'},         odds:[1.4,4.0,7.0]},
  {id:35, home:'Ecuador',             away:'Curazao',             isoDate:'2026-06-20',date:'Jun 20',time:'18:00',phase:'Grupo E · J2',venue:'Kansas City Stadium',             city:'Kansas City, MO',      wx:{ic:'⛅',desc:'Nublado',t:'26°C'},            odds:[1.5,4.0,7.0]},
  {id:36, home:'Túnez',               away:'Japón',               isoDate:'2026-06-20',date:'Jun 20',time:'22:00',phase:'Grupo F · J2',venue:'Estadio Monterrey',               city:'Guadalupe, Monterrey', wx:{ic:'⛅',desc:'Caluroso',t:'30°C'},           odds:[2.5,3.2,2.8]},
  // Dom 21 Jun
  {id:37, home:'España',              away:'Arabia Saudita',      isoDate:'2026-06-21',date:'Jun 21',time:'10:00',phase:'Grupo H · J2',venue:'Atlanta Stadium',                 city:'Atlanta, Georgia',     wx:{ic:'🌤️',desc:'Caluroso',t:'31°C'},          odds:[1.3,5.5,10.0]},
  {id:38, home:'Bélgica',             away:'Irán',                isoDate:'2026-06-21',date:'Jun 21',time:'13:00',phase:'Grupo G · J2',venue:'Los Angeles Stadium',             city:'Inglewood, CA',        wx:{ic:'☀️',desc:'Soleado',t:'27°C'},            odds:[1.4,4.0,7.5]},
  {id:39, home:'Uruguay',             away:'Cabo Verde',          isoDate:'2026-06-21',date:'Jun 21',time:'16:00',phase:'Grupo H · J2',venue:'Miami Stadium',                   city:'Miami Gardens, FL',    wx:{ic:'🌤️',desc:'Caluroso',t:'30°C'},          odds:[1.4,3.8,7.0]},
  {id:40, home:'Nueva Zelanda',       away:'Egipto',              isoDate:'2026-06-21',date:'Jun 21',time:'19:00',phase:'Grupo G · J2',venue:'BC Place',                        city:'Vancouver, BC',        wx:{ic:'🌥️',desc:'Nublado',t:'16°C'},           odds:[3.5,3.2,2.0]},
  // Lun 22 Jun
  {id:41, home:'Argentina',           away:'Austria',             isoDate:'2026-06-22',date:'Jun 22',time:'11:00',phase:'Grupo J · J2',venue:'Dallas Stadium',                  city:'Arlington, Texas',     wx:{ic:'☀️',desc:'Caluroso',t:'33°C'},           odds:[1.3,5.5,12.0]},
  {id:42, home:'Francia',             away:'Irak',                isoDate:'2026-06-22',date:'Jun 22',time:'15:00',phase:'Grupo I · J2',venue:'Philadelphia Stadium',            city:'Filadelfia, PA',       wx:{ic:'🌤️',desc:'Agradable',t:'26°C'},         odds:[1.4,4.5,8.0]},
  {id:43, home:'Noruega',             away:'Senegal',             isoDate:'2026-06-22',date:'Jun 22',time:'18:00',phase:'Grupo I · J2',venue:'New York New Jersey Stadium',     city:'East Rutherford, NJ',  wx:{ic:'🌤️',desc:'Agradable',t:'24°C'},         odds:[1.6,3.5,5.5]},
  {id:44, home:'Jordania',            away:'Argelia',             isoDate:'2026-06-22',date:'Jun 22',time:'21:00',phase:'Grupo J · J2',venue:'San Francisco Bay Area Stadium',  city:'Santa Clara, CA',      wx:{ic:'🌫️',desc:'Neblina',t:'15°C'},           odds:[3.5,3.2,2.0]},
  // Mar 23 Jun
  {id:45, home:'Portugal',            away:'Uzbekistán',          isoDate:'2026-06-23',date:'Jun 23',time:'11:00',phase:'Grupo K · J2',venue:'Houston Stadium',                 city:'Houston, Texas',       wx:{ic:'☀️',desc:'Caluroso',t:'34°C'},           odds:[1.2,6.0,18.0]},
  {id:46, home:'Inglaterra',          away:'Ghana',               isoDate:'2026-06-23',date:'Jun 23',time:'14:00',phase:'Grupo L · J2',venue:'Boston Stadium',                  city:'Foxborough, MA',       wx:{ic:'⛅',desc:'Agradable',t:'22°C'},           odds:[1.5,3.8,6.0]},
  {id:47, home:'Panamá',              away:'Croacia',             isoDate:'2026-06-23',date:'Jun 23',time:'17:00',phase:'Grupo L · J2',venue:'Toronto Stadium',                 city:'Toronto, Ontario',     wx:{ic:'🌤️',desc:'Agradable',t:'21°C'},         odds:[4.0,3.2,1.9]},
  {id:48, home:'Colombia',            away:'Congo DR',            isoDate:'2026-06-23',date:'Jun 23',time:'20:00',phase:'Grupo K · J2',venue:'Estadio Guadalajara',             city:'Zapopan, Jalisco',     wx:{ic:'⛅',desc:'Agradable',t:'26°C'},          odds:[1.5,4.0,6.0]},

  // ══ JORNADA 3 (simultáneos) ════════════════════════════════════
  // Mié 24 Jun
  {id:49, home:'Suiza',               away:'Canadá',              isoDate:'2026-06-24',date:'Jun 24',time:'13:00',phase:'Grupo B · J3',venue:'BC Place',                        city:'Vancouver, BC',        wx:{ic:'🌤️',desc:'Agradable',t:'18°C'},         odds:[1.8,3.3,4.5]},
  {id:50, home:'Bosnia y Herzegovina',away:'Qatar',               isoDate:'2026-06-24',date:'Jun 24',time:'13:00',phase:'Grupo B · J3',venue:'Seattle Stadium',                 city:'Seattle, WA',          wx:{ic:'🌤️',desc:'Fresco',t:'17°C'},            odds:[1.6,3.5,5.5]},
  {id:51, home:'Escocia',             away:'Brasil',              isoDate:'2026-06-24',date:'Jun 24',time:'16:00',phase:'Grupo C · J3',venue:'Miami Stadium',                   city:'Miami Gardens, FL',    wx:{ic:'⛅',desc:'Caluroso',t:'30°C'},           odds:[7.5,4.0,1.3]},
  {id:52, home:'Marruecos',           away:'Haití',               isoDate:'2026-06-24',date:'Jun 24',time:'16:00',phase:'Grupo C · J3',venue:'Atlanta Stadium',                 city:'Atlanta, Georgia',     wx:{ic:'☀️',desc:'Caluroso',t:'31°C'},           odds:[1.4,4.5,8.0]},
  {id:53, home:'República Checa',     away:'México',              isoDate:'2026-06-24',date:'Jun 24',time:'19:00',phase:'Grupo A · J3',venue:'Estadio Azteca',                  city:'Tlalpan, CDMX',        wx:{ic:'⛅',desc:'Noche fresca',t:'16°C'},        odds:[4.5,3.5,1.7]},
  {id:54, home:'Sudáfrica',           away:'Corea del Sur',       isoDate:'2026-06-24',date:'Jun 24',time:'19:00',phase:'Grupo A · J3',venue:'Estadio Monterrey',               city:'Guadalupe, Monterrey', wx:{ic:'⛅',desc:'Cálido',t:'28°C'},             odds:[3.5,3.2,2.1]},
  // Jue 25 Jun
  {id:55, home:'Curazao',             away:'Costa de Marfil',     isoDate:'2026-06-25',date:'Jun 25',time:'14:00',phase:'Grupo E · J3',venue:'Philadelphia Stadium',            city:'Filadelfia, PA',       wx:{ic:'🌤️',desc:'Agradable',t:'26°C'},         odds:[8.0,4.0,1.4]},
  {id:56, home:'Ecuador',             away:'Alemania',            isoDate:'2026-06-25',date:'Jun 25',time:'14:00',phase:'Grupo E · J3',venue:'New York New Jersey Stadium',     city:'East Rutherford, NJ',  wx:{ic:'🌤️',desc:'Agradable',t:'24°C'},         odds:[7.0,4.5,1.4]},
  {id:57, home:'Japón',               away:'Suecia',              isoDate:'2026-06-25',date:'Jun 25',time:'17:00',phase:'Grupo F · J3',venue:'Dallas Stadium',                  city:'Arlington, Texas',     wx:{ic:'☀️',desc:'Caluroso',t:'32°C'},           odds:[2.2,3.2,3.0]},
  {id:58, home:'Túnez',               away:'Países Bajos',        isoDate:'2026-06-25',date:'Jun 25',time:'17:00',phase:'Grupo F · J3',venue:'Kansas City Stadium',             city:'Kansas City, MO',      wx:{ic:'⛅',desc:'Nublado',t:'27°C'},            odds:[8.0,4.5,1.3]},
  {id:59, home:'Turquía',             away:'USA',                 isoDate:'2026-06-25',date:'Jun 25',time:'20:00',phase:'Grupo D · J3',venue:'Los Angeles Stadium',             city:'Inglewood, CA',        wx:{ic:'☀️',desc:'Soleado',t:'27°C'},            odds:[3.0,3.2,2.2]},
  {id:60, home:'Paraguay',            away:'Australia',           isoDate:'2026-06-25',date:'Jun 25',time:'20:00',phase:'Grupo D · J3',venue:'San Francisco Bay Area Stadium',  city:'Santa Clara, CA',      wx:{ic:'🌫️',desc:'Neblina',t:'16°C'},           odds:[3.2,3.0,2.2]},
  // Vie 26 Jun
  {id:61, home:'Noruega',             away:'Francia',             isoDate:'2026-06-26',date:'Jun 26',time:'13:00',phase:'Grupo I · J3',venue:'Boston Stadium',                  city:'Foxborough, MA',       wx:{ic:'⛅',desc:'Nublado',t:'20°C'},            odds:[3.8,3.5,1.9]},
  {id:62, home:'Senegal',             away:'Irak',                isoDate:'2026-06-26',date:'Jun 26',time:'13:00',phase:'Grupo I · J3',venue:'Toronto Stadium',                 city:'Toronto, Ontario',     wx:{ic:'🌤️',desc:'Agradable',t:'22°C'},         odds:[1.5,3.8,6.0]},
  {id:63, home:'Cabo Verde',          away:'Arabia Saudita',      isoDate:'2026-06-26',date:'Jun 26',time:'18:00',phase:'Grupo H · J3',venue:'Houston Stadium',                 city:'Houston, Texas',       wx:{ic:'☀️',desc:'Caluroso',t:'34°C'},           odds:[4.0,3.5,1.9]},
  {id:64, home:'Uruguay',             away:'España',              isoDate:'2026-06-26',date:'Jun 26',time:'18:00',phase:'Grupo H · J3',venue:'Estadio Guadalajara',             city:'Zapopan, Jalisco',     wx:{ic:'⛅',desc:'Agradable',t:'26°C'},          odds:[5.5,3.8,1.5]},
  {id:65, home:'Egipto',              away:'Irán',                isoDate:'2026-06-26',date:'Jun 26',time:'21:00',phase:'Grupo G · J3',venue:'Seattle Stadium',                 city:'Seattle, WA',          wx:{ic:'🌧️',desc:'Lluvia',t:'16°C'},            odds:[2.2,3.2,3.0]},
  {id:66, home:'Nueva Zelanda',       away:'Bélgica',             isoDate:'2026-06-26',date:'Jun 26',time:'21:00',phase:'Grupo G · J3',venue:'BC Place',                        city:'Vancouver, BC',        wx:{ic:'🌥️',desc:'Nublado',t:'16°C'},           odds:[7.5,4.0,1.4]},
  // Sáb 27 Jun
  {id:67, home:'Panamá',              away:'Inglaterra',          isoDate:'2026-06-27',date:'Jun 27',time:'15:00',phase:'Grupo L · J3',venue:'New York New Jersey Stadium',     city:'East Rutherford, NJ',  wx:{ic:'🌤️',desc:'Agradable',t:'24°C'},         odds:[6.5,4.0,1.5]},
  {id:68, home:'Croacia',             away:'Ghana',               isoDate:'2026-06-27',date:'Jun 27',time:'15:00',phase:'Grupo L · J3',venue:'Philadelphia Stadium',            city:'Filadelfia, PA',       wx:{ic:'🌤️',desc:'Agradable',t:'25°C'},         odds:[1.8,3.3,4.5]},
  {id:69, home:'Colombia',            away:'Portugal',            isoDate:'2026-06-27',date:'Jun 27',time:'17:30',phase:'Grupo K · J3',venue:'Miami Stadium',                   city:'Miami Gardens, FL',    wx:{ic:'⛈️',desc:'Tormenta',t:'29°C'},          odds:[4.5,3.8,1.7]},
  {id:70, home:'Congo DR',            away:'Uzbekistán',          isoDate:'2026-06-27',date:'Jun 27',time:'17:30',phase:'Grupo K · J3',venue:'Atlanta Stadium',                 city:'Atlanta, Georgia',     wx:{ic:'☀️',desc:'Caluroso',t:'31°C'},           odds:[3.5,3.2,2.1]},
  {id:71, home:'Argelia',             away:'Austria',             isoDate:'2026-06-27',date:'Jun 27',time:'20:00',phase:'Grupo J · J3',venue:'Kansas City Stadium',             city:'Kansas City, MO',      wx:{ic:'⛅',desc:'Nublado',t:'26°C'},            odds:[3.5,3.2,2.1]},
  {id:72, home:'Jordania',            away:'Argentina',           isoDate:'2026-06-27',date:'Jun 27',time:'20:00',phase:'Grupo J · J3',venue:'Dallas Stadium',                  city:'Arlington, Texas',     wx:{ic:'☀️',desc:'Muy caluroso',t:'34°C'},       odds:[12.0,5.5,1.3]},

  // ══ DIECISEISAVOS DE FINAL (Jun 28 – Jul 3) ════════════════════
  {id:73, home:'Por definir',away:'Por definir',isoDate:'2026-06-28',date:'Jun 28',time:'13:00',phase:'16avos · P73', venue:'Los Angeles Stadium',            city:'Inglewood, CA',        wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:74, home:'Por definir',away:'Por definir',isoDate:'2026-06-29',date:'Jun 29',time:'11:00',phase:'16avos · P74', venue:'Houston Stadium',                city:'Houston, Texas',       wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:75, home:'Por definir',away:'Por definir',isoDate:'2026-06-29',date:'Jun 29',time:'14:30',phase:'16avos · P75', venue:'Boston Stadium',                 city:'Foxborough, MA',       wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:76, home:'Por definir',away:'Por definir',isoDate:'2026-06-29',date:'Jun 29',time:'19:00',phase:'16avos · P76', venue:'Estadio Monterrey',              city:'Guadalupe, Monterrey', wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:77, home:'Por definir',away:'Por definir',isoDate:'2026-06-30',date:'Jun 30',time:'11:00',phase:'16avos · P77', venue:'Dallas Stadium',                 city:'Arlington, Texas',     wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:78, home:'Por definir',away:'Por definir',isoDate:'2026-06-30',date:'Jun 30',time:'15:00',phase:'16avos · P78', venue:'New York New Jersey Stadium',    city:'East Rutherford, NJ',  wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:79, home:'Por definir',away:'Por definir',isoDate:'2026-06-30',date:'Jun 30',time:'19:00',phase:'16avos · P79', venue:'Estadio Azteca',                 city:'Tlalpan, CDMX',        wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:80, home:'Por definir',away:'Por definir',isoDate:'2026-07-01',date:'Jul 1', time:'10:00',phase:'16avos · P80', venue:'Atlanta Stadium',                city:'Atlanta, Georgia',     wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:81, home:'Por definir',away:'Por definir',isoDate:'2026-07-01',date:'Jul 1', time:'14:00',phase:'16avos · P81', venue:'Seattle Stadium',                city:'Seattle, WA',          wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:82, home:'Por definir',away:'Por definir',isoDate:'2026-07-01',date:'Jul 1', time:'18:00',phase:'16avos · P82', venue:'San Francisco Bay Area Stadium', city:'Santa Clara, CA',      wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:83, home:'Por definir',away:'Por definir',isoDate:'2026-07-02',date:'Jul 2', time:'13:00',phase:'16avos · P83', venue:'Los Angeles Stadium',            city:'Inglewood, CA',        wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:84, home:'Por definir',away:'Por definir',isoDate:'2026-07-02',date:'Jul 2', time:'17:00',phase:'16avos · P84', venue:'Toronto Stadium',                city:'Toronto, Ontario',     wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:85, home:'Por definir',away:'Por definir',isoDate:'2026-07-02',date:'Jul 2', time:'21:00',phase:'16avos · P85', venue:'BC Place',                       city:'Vancouver, BC',        wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:86, home:'Por definir',away:'Por definir',isoDate:'2026-07-03',date:'Jul 3', time:'12:00',phase:'16avos · P86', venue:'Dallas Stadium',                 city:'Arlington, Texas',     wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:87, home:'Por definir',away:'Por definir',isoDate:'2026-07-03',date:'Jul 3', time:'16:00',phase:'16avos · P87', venue:'Miami Stadium',                  city:'Miami Gardens, FL',    wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:88, home:'Por definir',away:'Por definir',isoDate:'2026-07-03',date:'Jul 3', time:'19:30',phase:'16avos · P88', venue:'Kansas City Stadium',            city:'Kansas City, MO',      wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},

  // ══ OCTAVOS DE FINAL (Jul 4 – Jul 7) ══════════════════════════
  {id:89, home:'Por definir',away:'Por definir',isoDate:'2026-07-04',date:'Jul 4', time:'11:00',phase:'Octavos · P89', venue:'Houston Stadium',               city:'Houston, Texas',       wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:90, home:'Por definir',away:'Por definir',isoDate:'2026-07-04',date:'Jul 4', time:'15:00',phase:'Octavos · P90', venue:'Philadelphia Stadium',          city:'Filadelfia, PA',       wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:91, home:'Por definir',away:'Por definir',isoDate:'2026-07-05',date:'Jul 5', time:'14:00',phase:'Octavos · P91', venue:'New York New Jersey Stadium',   city:'East Rutherford, NJ',  wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:92, home:'Por definir',away:'Por definir',isoDate:'2026-07-05',date:'Jul 5', time:'18:00',phase:'Octavos · P92', venue:'Estadio Azteca',                city:'Tlalpan, CDMX',        wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:93, home:'Por definir',away:'Por definir',isoDate:'2026-07-06',date:'Jul 6', time:'13:00',phase:'Octavos · P93', venue:'Dallas Stadium',                city:'Arlington, Texas',     wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:94, home:'Por definir',away:'Por definir',isoDate:'2026-07-06',date:'Jul 6', time:'18:00',phase:'Octavos · P94', venue:'Seattle Stadium',               city:'Seattle, WA',          wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:95, home:'Por definir',away:'Por definir',isoDate:'2026-07-07',date:'Jul 7', time:'10:00',phase:'Octavos · P95', venue:'Atlanta Stadium',               city:'Atlanta, Georgia',     wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:96, home:'Por definir',away:'Por definir',isoDate:'2026-07-07',date:'Jul 7', time:'14:00',phase:'Octavos · P96', venue:'BC Place',                      city:'Vancouver, BC',        wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},

  // ══ CUARTOS DE FINAL ═══════════════════════════════════════════
  {id:97, home:'Por definir',away:'Por definir',isoDate:'2026-07-09',date:'Jul 9', time:'14:00',phase:'Cuartos · P97', venue:'Boston Stadium',                city:'Foxborough, MA',       wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:98, home:'Por definir',away:'Por definir',isoDate:'2026-07-10',date:'Jul 10',time:'13:00',phase:'Cuartos · P98', venue:'Los Angeles Stadium',           city:'Inglewood, CA',        wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:99, home:'Por definir',away:'Por definir',isoDate:'2026-07-11',date:'Jul 11',time:'15:00',phase:'Cuartos · P99', venue:'Miami Stadium',                 city:'Miami Gardens, FL',    wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:100,home:'Por definir',away:'Por definir',isoDate:'2026-07-11',date:'Jul 11',time:'19:00',phase:'Cuartos · P100',venue:'Kansas City Stadium',           city:'Kansas City, MO',      wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},

  // ══ SEMIFINALES ════════════════════════════════════════════════
  {id:101,home:'Por definir',away:'Por definir',isoDate:'2026-07-14',date:'Jul 14',time:'13:00',phase:'Semifinal',venue:'Dallas Stadium',                    city:'Arlington, Texas',     wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
  {id:102,home:'Por definir',away:'Por definir',isoDate:'2026-07-15',date:'Jul 15',time:'13:00',phase:'Semifinal',venue:'Atlanta Stadium',                   city:'Atlanta, Georgia',     wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},

  // ══ TERCER LUGAR ═══════════════════════════════════════════════
  {id:103,home:'Por definir',away:'Por definir',isoDate:'2026-07-18',date:'Jul 18',time:'15:00',phase:'Tercer Lugar',venue:'Miami Stadium',                  city:'Miami Gardens, FL',    wx:{ic:'⛅',desc:'',t:'--'},odds:[2.0,3.2,3.0]},

  // ══ GRAN FINAL ═════════════════════════════════════════════════
  {id:104,home:'Por definir',away:'Por definir',isoDate:'2026-07-19',date:'Jul 19',time:'13:00',phase:'FINAL',       venue:'New York New Jersey Stadium',    city:'East Rutherford, NJ',  wx:{ic:'☀️',desc:'',t:'--'},odds:[2.0,3.2,3.0]},
];
const GROUPS=[
  // Grupos confirmados — Torneo 2026
  {name:'Grupo A',teams:[{n:'México',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Corea del Sur',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Sudáfrica',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'República Checa',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0}]},
  {name:'Grupo B',teams:[{n:'Canadá',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Suiza',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Qatar',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Bosnia y Herzegovina',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0}]},
  {name:'Grupo C',teams:[{n:'Brasil',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Marruecos',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Haití',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Escocia',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0}]},
  {name:'Grupo D',teams:[{n:'USA',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Australia',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Paraguay',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Turquía',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0}]},
  {name:'Grupo E',teams:[{n:'Alemania',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Ecuador',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Costa de Marfil',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Curazao',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0}]},
  {name:'Grupo F',teams:[{n:'Países Bajos',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Japón',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Suecia',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Túnez',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0}]},
  {name:'Grupo G',teams:[{n:'Bélgica',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Irán',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Egipto',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Nueva Zelanda',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0}]},
  {name:'Grupo H',teams:[{n:'España',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Uruguay',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Arabia Saudita',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Cabo Verde',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0}]},
  {name:'Grupo I',teams:[{n:'Francia',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Senegal',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Noruega',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Irak',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0}]},
  {name:'Grupo J',teams:[{n:'Argentina',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Austria',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Argelia',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Jordania',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0}]},
  {name:'Grupo K',teams:[{n:'Portugal',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Colombia',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Uzbekistán',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Congo DR',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0}]},
  {name:'Grupo L',teams:[{n:'Inglaterra',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Croacia',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Ghana',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0},{n:'Panamá',pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0}]},
];
// Lista plana de los 48 equipos para selects de eliminatorias
const ALL_TEAMS = GROUPS.flatMap(g=>g.teams.map(t=>t.n)).sort((a,b)=>a.localeCompare(b));
const SCORERS=[
  // Candidatos al Trofeo de Bota de Oro 2026
  {n:'Kylian Mbappé',   team:'Francia',   g:0,a:0,debut:'AS Monaco · 2015',  ori:'Bondy, Francia',            bio:'Máximo favorito a la Bota de Oro. 8 goles en Qatar 2022. Capitán de Francia, crack del Real Madrid. Mejor jugador del mundo.',       wiki:'Kylian_Mbappé'},
  {n:'Harry Kane',      team:'Inglaterra',g:0,a:0,debut:'Tottenham · 2011',   ori:'Walthamstow, Inglaterra',   bio:'78 goles con la selección inglesa — récord histórico. Ganador de la Bota de Oro de la Bundesliga. Máximo favorito de Inglaterra.',  wiki:'Harry_Kane'},
  {n:'Erling Haaland',  team:'Noruega',   g:0,a:0,debut:'Bryne FK · 2016',   ori:'Leeds, Inglaterra',          bio:'Máquina goleadora del Man. City. 50+ goles por temporada en Premier League. Primer gran torneo de Noruega desde 1998. Récords mundiales.', wiki:'Erling_Haaland'},
  {n:'Lamine Yamal',    team:'España',    g:0,a:0,debut:'FC Barcelona · 2023',ori:'Mataró, España',            bio:'El más joven en anotar en una Eurocopa. Campeón de la Euro 2024. La gran joya del fútbol mundial con solo 18 años.',               wiki:'Lamine_Yamal'},
  {n:'Lionel Messi',    team:'Argentina', g:0,a:0,debut:'FC Barcelona · 2004',ori:'Rosario, Argentina',        bio:'El GOAT. 8 Balones de Oro. Campeón en Qatar 2022 con 7 goles. Su posible último gran torneo con 38 años en Inter Miami.',       wiki:'Lionel_Messi'},
  {n:'Vinicius Jr.',    team:'Brasil',    g:0,a:0,debut:'Flamengo · 2017',   ori:'São Gonçalo, Brasil',        bio:'Balón de Oro 2024. Extremo del Real Madrid, imparable en velocidad y regate. Lidera el ataque de una Brasil renovada.',            wiki:'Vinícius_Júnior'},
  {n:'Cristiano Ronaldo',team:'Portugal',g:0,a:0,debut:'Sporting CP · 2002', ori:'Madeira, Portugal',          bio:'CR7 con 41 años, posiblemente su último gran torneo. 134 goles internacionales — récord mundial. Aún peligroso en el área.',    wiki:'Cristiano_Ronaldo'},
  {n:'Lautaro Martínez',team:'Argentina',g:0,a:0,debut:'Racing Club · 2015', ori:'Bahía Blanca, Argentina',   bio:'Goleador del Inter de Milán. Campeón Copa América 2024. Compañero de Messi, letal en el área pequeña.',                            wiki:'Lautaro_Martínez'},
  {n:'Ousmane Dembélé', team:'Francia',  g:0,a:0,debut:'Rennes · 2015',     ori:'Vernon, Francia',            bio:'Ganador del Balón de Oro 2025 con el PSG. Rapidísimo por banda derecha. Peligroso compañero de Mbappé en Francia.',               wiki:'Ousmane_Dembélé'},
  {n:'Bukayo Saka',     team:'Inglaterra',g:0,a:0,debut:'Arsenal · 2019',    ori:'Ealing, Inglaterra',         bio:'Figura del Arsenal campeón Premier League. Extremo con gol y asistencia fácil. Clave en el ataque inglés junto a Kane.',            wiki:'Bukayo_Saka'},
  {n:'Rodrygo',         team:'Brasil',   g:0,a:0,debut:'Santos FC · 2018',   ori:'Osasco, Brasil',             bio:'Decisivo en Champions League con el Real Madrid. Rápido y técnico, un dolor de cabeza para cualquier defensa.',                     wiki:'Rodrygo'},
  {n:'Jude Bellingham', team:'Inglaterra',g:0,a:0,debut:'Birmingham · 2019', ori:'Stourbridge, Inglaterra',    bio:'Mejor jugador joven del mundo. Goleador del Real Madrid desde el mediocampo. Solo tiene 22 años y ya es leyenda.',                 wiki:'Jude_Bellingham'},
];

// Wikipedia article titles for photos
// Official squad numbers
const PLAYER_NUMBERS={
  'Kylian Mbappé':'10','Harry Kane':'9','Erling Haaland':'9',
  'Lamine Yamal':'19','Lionel Messi':'10','Vinicius Jr.':'7',
  'Cristiano Ronaldo':'7','Lautaro Martínez':'22','Ousmane Dembélé':'11',
  'Bukayo Saka':'7','Rodrygo':'19','Jude Bellingham':'10',
};

// Secondary (accent) color per team for jersey details
const COLS2={
  'Francia':'#FFFFFF','Inglaterra':'#CC0000','Noruega':'#FFFFFF',
  'España':'#F1BF00','Argentina':'#FFFFFF','Brasil':'#009C3B',
  'Portugal':'#006600','México':'#CE1126','USA':'#FFFFFF',
  'Alemania':'#000000','Países Bajos':'#FFFFFF','Japón':'#FFFFFF',
};

const PLAYER_WIKI={
  'Kylian Mbappé':'Kylian_Mbappé','Harry Kane':'Harry_Kane',
  'Erling Haaland':'Erling_Haaland','Lamine Yamal':'Lamine_Yamal',
  'Lionel Messi':'Lionel_Messi','Vinicius Jr.':'Vinícius_Júnior',
  'Cristiano Ronaldo':'Cristiano_Ronaldo',
  'Lautaro Martínez':'Lautaro_Martínez','Ousmane Dembélé':'Ousmane_Dembélé',
  'Bukayo Saka':'Bukayo_Saka','Rodrygo':'Rodrygo',
  'Jude Bellingham':'Jude_Bellingham',
  'Pedri':'Pedri','Rodri':'Rodri_(footballer)',
  'N.Williams':'Nico_Williams','Raphinha':'Raphinha',
  'Griezmann':'Antoine_Griezmann','Thuram':'Marcus_Thuram',
};
const VENUE_WIKI={
  'MetLife Stadium':'MetLife_Stadium',
  'AT&T Stadium':'AT&T_Stadium',
  'Mercedes-Benz Stadium':'Mercedes-Benz_Stadium',
  'SoFi Stadium':'SoFi_Stadium',
  'NRG Stadium':'NRG_Stadium',
  'Arrowhead Stadium':'Arrowhead_Stadium',
  'Levi Stadium':"Levi_Stadium",
  'Lincoln Financial Field':'Lincoln_Financial_Field',
  'Gillette Stadium':'Gillette_Stadium',
  'Lumen Field':'Lumen_Field',
  'Hard Rock Stadium':'Hard_Rock_Stadium',
  'Estadio Azteca':'Estadio_Azteca',
  'Estadio BBVA':'BBVA_Stadium_(Monterrey)',
  'Estadio Akron':'Estadio_Akron',
  'BC Place':'BC_Place',
  'BMO Field':'BMO_Field',
};

const VENUES=[
  // 16 sedes oficiales del torneo 2026
  // USA — 11 sedes
  {n:'New York New Jersey Stadium',c:'East Rutherford, NJ',   cap:'82,500',f:'🇺🇸',phase:'Final',       wk:'MetLife_Stadium'},
  {n:'Dallas Stadium',            c:'Arlington, Texas',      cap:'94,000',f:'🇺🇸',phase:'Semifinal',   wk:'AT&T_Stadium'},
  {n:'Atlanta Stadium',           c:'Atlanta, Georgia',      cap:'75,000',f:'🇺🇸',phase:'Semifinal',   wk:'Mercedes-Benz_Stadium'},
  {n:'Los Angeles Stadium',       c:'Inglewood, California', cap:'70,000',f:'🇺🇸',phase:'Cuartos',     wk:'SoFi_Stadium'},
  {n:'Houston Stadium',           c:'Houston, Texas',        cap:'72,220',f:'🇺🇸',phase:'Cuartos',     wk:'NRG_Stadium'},
  {n:'Miami Stadium',             c:'Miami Gardens, Florida',cap:'65,000',f:'🇺🇸',phase:'3er Lugar',   wk:'Hard_Rock_Stadium'},
  {n:'Kansas City Stadium',       c:'Kansas City, Missouri', cap:'73,000',f:'🇺🇸',phase:'Cuartos',     wk:'Arrowhead_Stadium'},
  {n:'Philadelphia Stadium',      c:'Filadelfia, PA',        cap:'69,000',f:'🇺🇸',phase:'Octavos',     wk:'Lincoln_Financial_Field'},
  {n:'Boston Stadium',            c:'Foxborough, MA',        cap:'65,000',f:'🇺🇸',phase:'Cuartos',     wk:'Gillette_Stadium'},
  {n:'Seattle Stadium',           c:'Seattle, Washington',   cap:'69,000',f:'🇺🇸',phase:'Octavos',     wk:'Lumen_Field'},
  {n:'San Francisco Bay Area Stadium',c:'Santa Clara, California',cap:'71,000',f:'🇺🇸',phase:'Octavos',wk:"Levi_Stadium"},
  // México — 3 sedes
  {n:'Estadio Azteca',            c:'Tlalpan, CDMX',         cap:'83,000',f:'🇲🇽',phase:'Inauguración',wk:'Estadio_Azteca'},
  {n:'Estadio Monterrey',         c:'Guadalupe, Monterrey',  cap:'53,500',f:'🇲🇽',phase:'Octavos',     wk:'BBVA_Stadium_(Monterrey)'},
  {n:'Estadio Guadalajara',       c:'Zapopan, Guadalajara',  cap:'48,000',f:'🇲🇽',phase:'Grupos',      wk:'Estadio_Akron'},
  // Canadá — 2 sedes
  {n:'BC Place',                  c:'Vancouver, BC',         cap:'54,000',f:'🇨🇦',phase:'Octavos',     wk:'BC_Place'},
  {n:'Toronto Stadium',           c:'Toronto, Ontario',      cap:'45,000',f:'🇨🇦',phase:'Octavos',     wk:'BMO_Field'},
];

// ── Bet Options Data ──────────────────────────────
const CAMPEON_OPTS=[
  {v:'Francia',odds:3.5},{v:'España',odds:4.0},{v:'Argentina',odds:4.5},
  {v:'Brasil',odds:5.0},{v:'Inglaterra',odds:5.5},{v:'Portugal',odds:6.0},
  {v:'Alemania',odds:7.0},{v:'Países Bajos',odds:9.0},{v:'Bélgica',odds:10.0},
  {v:'Uruguay',odds:15.0},{v:'México',odds:20.0},{v:'USA',odds:22.0},
  {v:'Noruega',odds:25.0},{v:'Japón',odds:28.0},{v:'Canadá',odds:30.0},
  {v:'Marruecos',odds:35.0},{v:'Senegal',odds:40.0},{v:'Ecuador',odds:45.0},
];
const BOTA_ORO_OPTS=[
  {v:'Kylian Mbappé',team:'Francia',odds:3.8},
  {v:'Harry Kane',team:'Inglaterra',odds:4.5},
  {v:'Erling Haaland',team:'Noruega',odds:5.0},
  {v:'Lamine Yamal',team:'España',odds:5.5},
  {v:'Lionel Messi',team:'Argentina',odds:6.5},
  {v:'Vinicius Jr.',team:'Brasil',odds:7.0},
  {v:'Cristiano Ronaldo',team:'Portugal',odds:8.5},
  {v:'Lautaro Martínez',team:'Argentina',odds:9.0},
  {v:'Ousmane Dembélé',team:'Francia',odds:10.0},
  {v:'Bukayo Saka',team:'Inglaterra',odds:12.0},
  {v:'Rodrygo',team:'Brasil',odds:13.0},
  {v:'Jude Bellingham',team:'Inglaterra',odds:14.0},
];
const BALON_ORO_OPTS=[
  {v:'Kylian Mbappé',team:'Francia',odds:3.2},
  {v:'Lamine Yamal',team:'España',odds:3.8},
  {v:'Jude Bellingham',team:'Inglaterra',odds:4.2},
  {v:'Vinicius Jr.',team:'Brasil',odds:4.5},
  {v:'Erling Haaland',team:'Noruega',odds:5.5},
  {v:'Lionel Messi',team:'Argentina',odds:6.0},
  {v:'Ousmane Dembélé',team:'Francia',odds:7.0},
  {v:'Rodri',team:'España',odds:8.0},
];
const GRP_WIN=[
  {g:'Grupo A',teams:[{v:'México',odds:1.6},{v:'Corea del Sur',odds:3.0},{v:'Sudáfrica',odds:6.0},{v:'República Checa',odds:7.0}]},
  {g:'Grupo B',teams:[{v:'Suiza',odds:1.9},{v:'Canadá',odds:2.2},{v:'Bosnia y Herzegovina',odds:4.5},{v:'Qatar',odds:9.0}]},
  {g:'Grupo C',teams:[{v:'Brasil',odds:1.2},{v:'Marruecos',odds:4.5},{v:'Escocia',odds:6.5},{v:'Haití',odds:20.0}]},
  {g:'Grupo D',teams:[{v:'USA',odds:1.7},{v:'Australia',odds:3.5},{v:'Paraguay',odds:5.5},{v:'Turquía',odds:6.0}]},
  {g:'Grupo E',teams:[{v:'Alemania',odds:1.3},{v:'Ecuador',odds:3.5},{v:'Costa de Marfil',odds:5.5},{v:'Curazao',odds:25.0}]},
  {g:'Grupo F',teams:[{v:'Países Bajos',odds:1.4},{v:'Japón',odds:3.5},{v:'Suecia',odds:5.0},{v:'Túnez',odds:8.0}]},
  {g:'Grupo G',teams:[{v:'Bélgica',odds:1.5},{v:'Egipto',odds:4.0},{v:'Irán',odds:5.0},{v:'Nueva Zelanda',odds:12.0}]},
  {g:'Grupo H',teams:[{v:'España',odds:1.2},{v:'Uruguay',odds:4.0},{v:'Arabia Saudita',odds:8.0},{v:'Cabo Verde',odds:20.0}]},
  {g:'Grupo I',teams:[{v:'Francia',odds:1.3},{v:'Senegal',odds:4.2},{v:'Noruega',odds:3.8},{v:'Irak',odds:15.0}]},
  {g:'Grupo J',teams:[{v:'Argentina',odds:1.2},{v:'Austria',odds:5.0},{v:'Argelia',odds:6.5},{v:'Jordania',odds:15.0}]},
  {g:'Grupo K',teams:[{v:'Portugal',odds:1.2},{v:'Colombia',odds:3.5},{v:'Uzbekistán',odds:9.0},{v:'Congo DR',odds:14.0}]},
  {g:'Grupo L',teams:[{v:'Inglaterra',odds:1.4},{v:'Croacia',odds:4.5},{v:'Ghana',odds:7.5},{v:'Panamá',odds:8.0}]},
];

const LIGAMX_MATCHES=[
  {id:1001, home:'Necaxa', away:'Atlante', isoDate:'2026-07-16', date:'Jul 16', time:'19:00', phase:'Apertura · J1', venue:'Estadio Victoria', city:'Aguascalientes'},
  {id:1002, home:'Tijuana', away:'Tigres', isoDate:'2026-07-16', date:'Jul 16', time:'21:00', phase:'Apertura · J1', venue:'Estadio Caliente', city:'Tijuana'},
  {id:1003, home:'Atl. San Luis', away:'Cruz Azul', isoDate:'2026-07-17', date:'Jul 17', time:'19:00', phase:'Apertura · J1', venue:'Estadio Alfonso Lastras', city:'San Luis Potosí'},
  {id:1004, home:'León', away:'Atlas', isoDate:'2026-07-17', date:'Jul 17', time:'19:00', phase:'Apertura · J1', venue:'Estadio León', city:'León, Guanajuato'},
  {id:1005, home:'FC Juárez', away:'Puebla', isoDate:'2026-07-17', date:'Jul 17', time:'21:00', phase:'Apertura · J1', venue:'Estadio Olímpico Benito Juárez', city:'Ciudad Juárez'},
  {id:1006, home:'Pumas', away:'Pachuca', isoDate:'2026-07-18', date:'Jul 18', time:'17:00', phase:'Apertura · J1', venue:'Estadio Olímpico Universitario', city:'CDMX'},
  {id:1007, home:'Monterrey', away:'Santos Laguna', isoDate:'2026-07-18', date:'Jul 18', time:'19:00', phase:'Apertura · J1', venue:'Estadio BBVA', city:'Guadalupe, NL'},
  {id:1008, home:'Chivas', away:'Toluca', isoDate:'2026-07-18', date:'Jul 18', time:'19:07', phase:'Apertura · J1', venue:'Estadio Akron', city:'Zapopan, Jalisco'},
  {id:1009, home:'Querétaro', away:'América', isoDate:'2026-07-18', date:'Jul 18', time:'21:00', phase:'Apertura · J1', venue:'Estadio Corregidora', city:'Querétaro'},
  {id:1010, home:'Cruz Azul', away:'Puebla', isoDate:'2026-07-21', date:'Jul 21', time:'19:00', phase:'Apertura · J2', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1011, home:'Toluca', away:'Pumas', isoDate:'2026-07-21', date:'Jul 21', time:'21:00', phase:'Apertura · J2', venue:'Estadio Nemesio Diez', city:'Toluca'},
  {id:1012, home:'Tigres', away:'Atl. San Luis', isoDate:'2026-07-24', date:'Jul 24', time:'19:00', phase:'Apertura · J2', venue:'Estadio Universitario', city:'San Nicolás de los Garza'},
  {id:1013, home:'Tijuana', away:'León', isoDate:'2026-07-24', date:'Jul 24', time:'21:00', phase:'Apertura · J2', venue:'Estadio Caliente', city:'Tijuana'},
  {id:1014, home:'Atlante', away:'América', isoDate:'2026-07-24', date:'Jul 24', time:'21:00', phase:'Apertura · J2', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1015, home:'Chivas', away:'FC Juárez', isoDate:'2026-07-25', date:'Jul 25', time:'17:00', phase:'Apertura · J2', venue:'Estadio Akron', city:'Zapopan, Jalisco'},
  {id:1016, home:'Santos Laguna', away:'Atlas', isoDate:'2026-07-25', date:'Jul 25', time:'21:00', phase:'Apertura · J2', venue:'Estadio Corona', city:'Torreón'},
  {id:1017, home:'Necaxa', away:'Monterrey', isoDate:'2026-07-26', date:'Jul 26', time:'17:00', phase:'Apertura · J2', venue:'Estadio Victoria', city:'Aguascalientes'},
  {id:1018, home:'Pachuca', away:'Querétaro', isoDate:'2026-07-26', date:'Jul 26', time:'19:00', phase:'Apertura · J2', venue:'Estadio Hidalgo', city:'Pachuca'},
  {id:1019, home:'Puebla', away:'Chivas', isoDate:'2026-07-31', date:'Jul 31', time:'19:00', phase:'Apertura · J3', venue:'Estadio Cuauhtémoc', city:'Puebla'},
  {id:1020, home:'FC Juárez', away:'Pumas', isoDate:'2026-07-31', date:'Jul 31', time:'21:00', phase:'Apertura · J3', venue:'Estadio Olímpico Benito Juárez', city:'Ciudad Juárez'},
  {id:1021, home:'Atl. San Luis', away:'Tijuana', isoDate:'2026-07-31', date:'Jul 31', time:'21:00', phase:'Apertura · J3', venue:'Estadio Alfonso Lastras', city:'San Luis Potosí'},
  {id:1022, home:'Querétaro', away:'Tigres', isoDate:'2026-08-01', date:'Ago 1', time:'17:00', phase:'Apertura · J3', venue:'Estadio Corregidora', city:'Querétaro'},
  {id:1023, home:'Atlas', away:'Monterrey', isoDate:'2026-08-01', date:'Ago 1', time:'19:00', phase:'Apertura · J3', venue:'Estadio Jalisco', city:'Chivas'},
  {id:1024, home:'León', away:'Pachuca', isoDate:'2026-08-01', date:'Ago 1', time:'19:00', phase:'Apertura · J3', venue:'Estadio León', city:'León, Guanajuato'},
  {id:1025, home:'Cruz Azul', away:'Atlante', isoDate:'2026-08-01', date:'Ago 1', time:'21:00', phase:'Apertura · J3', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1026, home:'América', away:'Santos Laguna', isoDate:'2026-08-02', date:'Ago 2', time:'17:00', phase:'Apertura · J3', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1027, home:'Toluca', away:'Necaxa', isoDate:'2026-08-02', date:'Ago 2', time:'19:00', phase:'Apertura · J3', venue:'Estadio Nemesio Diez', city:'Toluca'},
  {id:1028, home:'Atlante', away:'Toluca', isoDate:'2026-08-15', date:'Ago 15', time:'17:00', phase:'Apertura · J4', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1029, home:'Monterrey', away:'FC Juárez', isoDate:'2026-08-15', date:'Ago 15', time:'19:00', phase:'Apertura · J4', venue:'Estadio BBVA', city:'Guadalupe, NL'},
  {id:1030, home:'Atlas', away:'Tigres', isoDate:'2026-08-15', date:'Ago 15', time:'21:00', phase:'Apertura · J4', venue:'Estadio Jalisco', city:'Chivas'},
  {id:1031, home:'Pumas', away:'Querétaro', isoDate:'2026-08-16', date:'Ago 16', time:'12:00', phase:'Apertura · J4', venue:'Estadio Olímpico Universitario', city:'CDMX'},
  {id:1032, home:'América', away:'Atl. San Luis', isoDate:'2026-08-16', date:'Ago 16', time:'17:00', phase:'Apertura · J4', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1033, home:'Santos Laguna', away:'Chivas', isoDate:'2026-08-16', date:'Ago 16', time:'19:00', phase:'Apertura · J4', venue:'Estadio Corona', city:'Torreón'},
  {id:1034, home:'Tijuana', away:'Cruz Azul', isoDate:'2026-08-16', date:'Ago 16', time:'21:00', phase:'Apertura · J4', venue:'Estadio Caliente', city:'Tijuana'},
  {id:1035, home:'Necaxa', away:'León', isoDate:'2026-08-17', date:'Ago 17', time:'19:00', phase:'Apertura · J4', venue:'Estadio Victoria', city:'Aguascalientes'},
  {id:1036, home:'Pachuca', away:'Puebla', isoDate:'2026-08-17', date:'Ago 17', time:'21:00', phase:'Apertura · J4', venue:'Estadio Hidalgo', city:'Pachuca'},
  {id:1037, home:'Puebla', away:'Santos Laguna', isoDate:'2026-08-21', date:'Ago 21', time:'19:00', phase:'Apertura · J5', venue:'Estadio Cuauhtémoc', city:'Puebla'},
  {id:1038, home:'FC Juárez', away:'América', isoDate:'2026-08-21', date:'Ago 21', time:'21:00', phase:'Apertura · J5', venue:'Estadio Olímpico Benito Juárez', city:'Ciudad Juárez'},
  {id:1039, home:'Querétaro', away:'Toluca', isoDate:'2026-08-22', date:'Ago 22', time:'17:00', phase:'Apertura · J5', venue:'Estadio Corregidora', city:'Querétaro'},
  {id:1040, home:'Chivas', away:'Tijuana', isoDate:'2026-08-22', date:'Ago 22', time:'17:07', phase:'Apertura · J5', venue:'Estadio Akron', city:'Zapopan, Jalisco'},
  {id:1041, home:'León', away:'Monterrey', isoDate:'2026-08-22', date:'Ago 22', time:'19:00', phase:'Apertura · J5', venue:'Estadio León', city:'León, Guanajuato'},
  {id:1042, home:'Tigres', away:'Atlante', isoDate:'2026-08-22', date:'Ago 22', time:'21:00', phase:'Apertura · J5', venue:'Estadio Universitario', city:'San Nicolás de los Garza'},
  {id:1043, home:'Cruz Azul', away:'Atlas', isoDate:'2026-08-22', date:'Ago 22', time:'21:00', phase:'Apertura · J5', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1044, home:'Atl. San Luis', away:'Pachuca', isoDate:'2026-08-23', date:'Ago 23', time:'Por definir', phase:'Apertura · J5', venue:'Estadio Alfonso Lastras', city:'San Luis Potosí'},
  {id:1045, home:'Pumas', away:'Necaxa', isoDate:'2026-08-23', date:'Ago 23', time:'19:00', phase:'Apertura · J5', venue:'Estadio Olímpico Universitario', city:'CDMX'},
  {id:1046, home:'Atlante', away:'León', isoDate:'2026-08-30', date:'Ago 30', time:'19:00', phase:'Apertura · J6', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1047, home:'Necaxa', away:'Cruz Azul', isoDate:'2026-08-30', date:'Ago 30', time:'19:00', phase:'Apertura · J6', venue:'Estadio Victoria', city:'Aguascalientes'},
  {id:1048, home:'Tijuana', away:'Pumas', isoDate:'2026-08-30', date:'Ago 30', time:'21:00', phase:'Apertura · J6', venue:'Estadio Caliente', city:'Tijuana'},
  {id:1049, home:'Atlas', away:'Querétaro', isoDate:'2026-08-29', date:'Ago 29', time:'17:00', phase:'Apertura · J6', venue:'Estadio Jalisco', city:'Chivas'},
  {id:1050, home:'Pachuca', away:'Chivas', isoDate:'2026-08-29', date:'Ago 29', time:'17:00', phase:'Apertura · J6', venue:'Estadio Hidalgo', city:'Pachuca'},
  {id:1051, home:'América', away:'Puebla', isoDate:'2026-08-29', date:'Ago 29', time:'19:00', phase:'Apertura · J6', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1052, home:'Santos Laguna', away:'Tigres', isoDate:'2026-08-29', date:'Ago 29', time:'21:00', phase:'Apertura · J6', venue:'Estadio Corona', city:'Torreón'},
  {id:1053, home:'Toluca', away:'FC Juárez', isoDate:'2026-08-30', date:'Ago 30', time:'18:00', phase:'Apertura · J6', venue:'Estadio Nemesio Diez', city:'Toluca'},
  {id:1054, home:'Monterrey', away:'Atl. San Luis', isoDate:'2026-08-30', date:'Ago 30', time:'20:00', phase:'Apertura · J6', venue:'Estadio BBVA', city:'Guadalupe, NL'},
  {id:1055, home:'Puebla', away:'Toluca', isoDate:'2026-09-15', date:'Sep 15', time:'19:00', phase:'Apertura · J7', venue:'Estadio Cuauhtémoc', city:'Puebla'},
  {id:1058, home:'Querétaro', away:'Monterrey', isoDate:'2026-11-14', date:'Nov 14', time:'18:00', phase:'Apertura · J7', venue:'Estadio Corregidora', city:'Querétaro'},
  {id:1060, home:'América', away:'Tijuana', isoDate:'2026-10-28', date:'Oct 28', time:'22:00', phase:'Apertura · J7', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1056, home:'FC Juárez', away:'Pachuca', isoDate:'2026-09-04', date:'Sep 4', time:'21:00', phase:'Apertura · J7', venue:'Estadio Olímpico Benito Juárez', city:'Ciudad Juárez'},
  {id:1057, home:'Atl. San Luis', away:'Chivas', isoDate:'2026-09-05', date:'Sep 5', time:'17:00', phase:'Apertura · J7', venue:'Estadio Alfonso Lastras', city:'San Luis Potosí'},
  {id:1059, home:'Tigres', away:'Necaxa', isoDate:'2026-09-05', date:'Sep 5', time:'19:00', phase:'Apertura · J7', venue:'Estadio Universitario', city:'San Nicolás de los Garza'},
  {id:1061, home:'Atlas', away:'Atlante', isoDate:'2026-09-05', date:'Sep 5', time:'21:00', phase:'Apertura · J7', venue:'Estadio Jalisco', city:'Chivas'},
  {id:1062, home:'Pumas', away:'León', isoDate:'2026-09-06', date:'Sep 6', time:'12:00', phase:'Apertura · J7', venue:'Estadio Olímpico Universitario', city:'CDMX'},
  {id:1063, home:'Cruz Azul', away:'Santos Laguna', isoDate:'2026-09-06', date:'Sep 6', time:'20:00', phase:'Apertura · J7', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1064, home:'Necaxa', away:'Puebla', isoDate:'2026-09-11', date:'Sep 11', time:'19:00', phase:'Apertura · J8', venue:'Estadio Victoria', city:'Aguascalientes'},
  {id:1065, home:'Atlante', away:'Pachuca', isoDate:'2026-09-11', date:'Sep 11', time:'21:00', phase:'Apertura · J8', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1066, home:'Tijuana', away:'Querétaro', isoDate:'2026-09-11', date:'Sep 11', time:'21:00', phase:'Apertura · J8', venue:'Estadio Caliente', city:'Tijuana'},
  {id:1067, home:'Toluca', away:'Atlas', isoDate:'2026-09-12', date:'Sep 12', time:'12:00', phase:'Apertura · J8', venue:'Estadio Nemesio Diez', city:'Toluca'},
  {id:1068, home:'Cruz Azul', away:'América', isoDate:'2026-09-12', date:'Sep 12', time:'21:00', phase:'Apertura · J8', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1069, home:'León', away:'Atl. San Luis', isoDate:'2026-09-12', date:'Sep 12', time:'17:00', phase:'Apertura · J8', venue:'Estadio León', city:'León, Guanajuato'},
  {id:1070, home:'Chivas', away:'Pumas', isoDate:'2026-09-13', date:'Sep 13', time:'19:00', phase:'Apertura · J8', venue:'Estadio Akron', city:'Zapopan, Jalisco'},
  {id:1071, home:'Santos Laguna', away:'FC Juárez', isoDate:'2026-09-13', date:'Sep 13', time:'18:00', phase:'Apertura · J8', venue:'Estadio Corona', city:'Torreón'},
  {id:1072, home:'Monterrey', away:'Tigres', isoDate:'2026-09-13', date:'Sep 13', time:'20:00', phase:'Apertura · J8', venue:'Estadio BBVA', city:'Guadalupe, NL'},
  {id:1073, home:'Puebla', away:'Atlante', isoDate:'2026-09-18', date:'Sep 18', time:'19:00', phase:'Apertura · J9', venue:'Estadio Cuauhtémoc', city:'Puebla'},
  {id:1074, home:'FC Juárez', away:'Tigres', isoDate:'2026-09-18', date:'Sep 18', time:'21:00', phase:'Apertura · J9', venue:'Estadio Olímpico Benito Juárez', city:'Ciudad Juárez'},
  {id:1075, home:'Atl. San Luis', away:'Necaxa', isoDate:'2026-09-19', date:'Sep 19', time:'17:00', phase:'Apertura · J9', venue:'Estadio Alfonso Lastras', city:'San Luis Potosí'},
  {id:1076, home:'Atlas', away:'Pumas', isoDate:'2026-09-19', date:'Sep 19', time:'17:00', phase:'Apertura · J9', venue:'Estadio Jalisco', city:'Chivas'},
  {id:1077, home:'Monterrey', away:'Cruz Azul', isoDate:'2026-09-19', date:'Sep 19', time:'19:00', phase:'Apertura · J9', venue:'Estadio BBVA', city:'Guadalupe, NL'},
  {id:1078, home:'América', away:'Chivas', isoDate:'2026-09-19', date:'Sep 19', time:'21:00', phase:'Apertura · J9', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1079, home:'Toluca', away:'Santos Laguna', isoDate:'2026-09-20', date:'Sep 20', time:'18:00', phase:'Apertura · J9', venue:'Estadio Nemesio Diez', city:'Toluca'},
  {id:1080, home:'Pachuca', away:'Tijuana', isoDate:'2026-09-20', date:'Sep 20', time:'18:00', phase:'Apertura · J9', venue:'Estadio Hidalgo', city:'Pachuca'},
  {id:1081, home:'Querétaro', away:'León', isoDate:'2026-09-20', date:'Sep 20', time:'20:00', phase:'Apertura · J9', venue:'Estadio Corregidora', city:'Querétaro'},
  {id:1082, home:'Atlante', away:'Monterrey', isoDate:'2026-09-25', date:'Sep 25', time:'19:00', phase:'Apertura · J10', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1083, home:'Tijuana', away:'Atlas', isoDate:'2026-09-25', date:'Sep 25', time:'21:00', phase:'Apertura · J10', venue:'Estadio Caliente', city:'Tijuana'},
  {id:1084, home:'Chivas', away:'Querétaro', isoDate:'2026-09-26', date:'Sep 26', time:'17:07', phase:'Apertura · J10', venue:'Estadio Akron', city:'Zapopan, Jalisco'},
  {id:1085, home:'Santos Laguna', away:'Pachuca', isoDate:'2026-09-26', date:'Sep 26', time:'19:00', phase:'Apertura · J10', venue:'Estadio Corona', city:'Torreón'},
  {id:1086, home:'Tigres', away:'Puebla', isoDate:'2026-09-26', date:'Sep 26', time:'19:00', phase:'Apertura · J10', venue:'Estadio Universitario', city:'San Nicolás de los Garza'},
  {id:1087, home:'Cruz Azul', away:'Toluca', isoDate:'2026-09-26', date:'Sep 26', time:'21:00', phase:'Apertura · J10', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1088, home:'Pumas', away:'Atl. San Luis', isoDate:'2026-09-27', date:'Sep 27', time:'12:00', phase:'Apertura · J10', venue:'Estadio Olímpico Universitario', city:'CDMX'},
  {id:1089, home:'León', away:'FC Juárez', isoDate:'2026-09-27', date:'Sep 27', time:'19:00', phase:'Apertura · J10', venue:'Estadio León', city:'León, Guanajuato'},
  {id:1090, home:'Necaxa', away:'América', isoDate:'2026-09-27', date:'Sep 27', time:'21:00', phase:'Apertura · J10', venue:'Estadio Victoria', city:'Aguascalientes'},
  {id:1091, home:'Puebla', away:'León', isoDate:'2026-10-09', date:'Oct 9', time:'19:00', phase:'Apertura · J11', venue:'Estadio Cuauhtémoc', city:'Puebla'},
  {id:1092, home:'Querétaro', away:'Atlante', isoDate:'2026-10-09', date:'Oct 9', time:'19:00', phase:'Apertura · J11', venue:'Estadio Corregidora', city:'Querétaro'},
  {id:1093, home:'Tigres', away:'Toluca', isoDate:'2026-10-09', date:'Oct 9', time:'21:00', phase:'Apertura · J11', venue:'Estadio Universitario', city:'San Nicolás de los Garza'},
  {id:1094, home:'FC Juárez', away:'Tijuana', isoDate:'2026-10-10', date:'Oct 10', time:'17:00', phase:'Apertura · J11', venue:'Estadio Olímpico Benito Juárez', city:'Ciudad Juárez'},
  {id:1095, home:'Atlas', away:'Chivas', isoDate:'2026-10-10', date:'Oct 10', time:'19:00', phase:'Apertura · J11', venue:'Estadio Jalisco', city:'Chivas'},
  {id:1096, home:'América', away:'Monterrey', isoDate:'2026-10-10', date:'Oct 10', time:'21:00', phase:'Apertura · J11', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1097, home:'Pachuca', away:'Necaxa', isoDate:'2026-10-11', date:'Oct 11', time:'17:00', phase:'Apertura · J11', venue:'Estadio Hidalgo', city:'Pachuca'},
  {id:1098, home:'Atl. San Luis', away:'Santos Laguna', isoDate:'2026-10-11', date:'Oct 11', time:'17:00', phase:'Apertura · J11', venue:'Estadio Alfonso Lastras', city:'San Luis Potosí'},
  {id:1099, home:'Pumas', away:'Cruz Azul', isoDate:'2026-10-11', date:'Oct 11', time:'19:00', phase:'Apertura · J11', venue:'Estadio Olímpico Universitario', city:'CDMX'},
  {id:1100, home:'Necaxa', away:'Atlas', isoDate:'2026-10-16', date:'Oct 16', time:'19:00', phase:'Apertura · J12', venue:'Estadio Victoria', city:'Aguascalientes'},
  {id:1101, home:'Tijuana', away:'Puebla', isoDate:'2026-10-16', date:'Oct 16', time:'21:00', phase:'Apertura · J12', venue:'Estadio Caliente', city:'Tijuana'},
  {id:1102, home:'Atlante', away:'Pumas', isoDate:'2026-10-16', date:'Oct 16', time:'21:00', phase:'Apertura · J12', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1103, home:'Santos Laguna', away:'Querétaro', isoDate:'2026-10-17', date:'Oct 17', time:'17:00', phase:'Apertura · J12', venue:'Estadio Corona', city:'Torreón'},
  {id:1104, home:'Chivas', away:'Tigres', isoDate:'2026-10-17', date:'Oct 17', time:'17:07', phase:'Apertura · J12', venue:'Estadio Akron', city:'Zapopan, Jalisco'},
  {id:1105, home:'León', away:'América', isoDate:'2026-10-17', date:'Oct 17', time:'19:00', phase:'Apertura · J12', venue:'Estadio León', city:'León, Guanajuato'},
  {id:1106, home:'Toluca', away:'Atl. San Luis', isoDate:'2026-10-17', date:'Oct 17', time:'19:00', phase:'Apertura · J12', venue:'Estadio Nemesio Diez', city:'Toluca'},
  {id:1107, home:'Cruz Azul', away:'FC Juárez', isoDate:'2026-10-17', date:'Oct 17', time:'21:00', phase:'Apertura · J12', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1108, home:'Monterrey', away:'Pachuca', isoDate:'2026-10-18', date:'Oct 18', time:'19:00', phase:'Apertura · J12', venue:'Estadio BBVA', city:'Guadalupe, NL'},
  {id:1109, home:'FC Juárez', away:'Atlante', isoDate:'2026-10-20', date:'Oct 20', time:'19:00', phase:'Apertura · J13', venue:'Estadio Olímpico Benito Juárez', city:'Ciudad Juárez'},
  {id:1110, home:'Atl. San Luis', away:'Querétaro', isoDate:'2026-10-20', date:'Oct 20', time:'19:00', phase:'Apertura · J13', venue:'Estadio Alfonso Lastras', city:'San Luis Potosí'},
  {id:1111, home:'Tigres', away:'León', isoDate:'2026-10-20', date:'Oct 20', time:'21:00', phase:'Apertura · J13', venue:'Estadio Universitario', city:'San Nicolás de los Garza'},
  {id:1112, home:'Chivas', away:'Necaxa', isoDate:'2026-10-20', date:'Oct 20', time:'18:07', phase:'Apertura · J13', venue:'Estadio Akron', city:'Zapopan, Jalisco'},
  {id:1113, home:'Puebla', away:'Monterrey', isoDate:'2026-10-21', date:'Oct 21', time:'19:00', phase:'Apertura · J13', venue:'Estadio Cuauhtémoc', city:'Puebla'},
  {id:1114, home:'Atlas', away:'América', isoDate:'2026-10-21', date:'Oct 21', time:'19:00', phase:'Apertura · J13', venue:'Estadio Jalisco', city:'Chivas'},
  {id:1115, home:'Toluca', away:'Tijuana', isoDate:'2026-10-21', date:'Oct 21', time:'19:00', phase:'Apertura · J13', venue:'Estadio Nemesio Diez', city:'Toluca'},
  {id:1116, home:'Pachuca', away:'Cruz Azul', isoDate:'2026-10-21', date:'Oct 21', time:'21:00', phase:'Apertura · J13', venue:'Estadio Hidalgo', city:'Pachuca'},
  {id:1117, home:'Santos Laguna', away:'Pumas', isoDate:'2026-10-21', date:'Oct 21', time:'21:00', phase:'Apertura · J13', venue:'Estadio Corona', city:'Torreón'},
  {id:1118, home:'Necaxa', away:'FC Juárez', isoDate:'2026-10-23', date:'Oct 23', time:'19:00', phase:'Apertura · J14', venue:'Estadio Victoria', city:'Aguascalientes'},
  {id:1119, home:'Atlante', away:'Atl. San Luis', isoDate:'2026-10-23', date:'Oct 23', time:'21:00', phase:'Apertura · J14', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1120, home:'León', away:'Toluca', isoDate:'2026-10-24', date:'Oct 24', time:'17:00', phase:'Apertura · J14', venue:'Estadio León', city:'León, Guanajuato'},
  {id:1121, home:'Monterrey', away:'Chivas', isoDate:'2026-10-24', date:'Oct 24', time:'19:00', phase:'Apertura · J14', venue:'Estadio BBVA', city:'Guadalupe, NL'},
  {id:1122, home:'Pumas', away:'Tigres', isoDate:'2026-10-24', date:'Oct 24', time:'21:00', phase:'Apertura · J14', venue:'Estadio Olímpico Universitario', city:'CDMX'},
  {id:1123, home:'Atlas', away:'Puebla', isoDate:'2026-10-25', date:'Oct 25', time:'17:00', phase:'Apertura · J14', venue:'Estadio Jalisco', city:'Chivas'},
  {id:1124, home:'América', away:'Pachuca', isoDate:'2026-10-25', date:'Oct 25', time:'17:00', phase:'Apertura · J14', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1125, home:'Querétaro', away:'Cruz Azul', isoDate:'2026-10-25', date:'Oct 25', time:'19:00', phase:'Apertura · J14', venue:'Estadio Corregidora', city:'Querétaro'},
  {id:1126, home:'Tijuana', away:'Santos Laguna', isoDate:'2026-10-25', date:'Oct 25', time:'21:00', phase:'Apertura · J14', venue:'Estadio Caliente', city:'Tijuana'},
  {id:1127, home:'FC Juárez', away:'Querétaro', isoDate:'2026-10-30', date:'Oct 30', time:'19:00', phase:'Apertura · J15', venue:'Estadio Olímpico Benito Juárez', city:'Ciudad Juárez'},
  {id:1128, home:'Atl. San Luis', away:'Atlas', isoDate:'2026-10-30', date:'Oct 30', time:'19:00', phase:'Apertura · J15', venue:'Estadio Alfonso Lastras', city:'San Luis Potosí'},
  {id:1129, home:'Puebla', away:'Pumas', isoDate:'2026-10-30', date:'Oct 30', time:'21:00', phase:'Apertura · J15', venue:'Estadio Cuauhtémoc', city:'Puebla'},
  {id:1130, home:'Pachuca', away:'Tigres', isoDate:'2026-10-31', date:'Oct 31', time:'17:00', phase:'Apertura · J15', venue:'Estadio Hidalgo', city:'Pachuca'},
  {id:1131, home:'Monterrey', away:'Tijuana', isoDate:'2026-10-31', date:'Oct 31', time:'19:00', phase:'Apertura · J15', venue:'Estadio BBVA', city:'Guadalupe, NL'},
  {id:1132, home:'Chivas', away:'Atlante', isoDate:'2026-10-31', date:'Oct 31', time:'19:07', phase:'Apertura · J15', venue:'Estadio Akron', city:'Zapopan, Jalisco'},
  {id:1133, home:'América', away:'Toluca', isoDate:'2026-10-31', date:'Oct 31', time:'21:00', phase:'Apertura · J15', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1134, home:'Santos Laguna', away:'Necaxa', isoDate:'2026-11-01', date:'Nov 1', time:'17:00', phase:'Apertura · J15', venue:'Estadio Corona', city:'Torreón'},
  {id:1135, home:'Cruz Azul', away:'León', isoDate:'2026-11-01', date:'Nov 1', time:'19:00', phase:'Apertura · J15', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1136, home:'Necaxa', away:'Tijuana', isoDate:'2026-11-06', date:'Nov 6', time:'19:00', phase:'Apertura · J16', venue:'Estadio Victoria', city:'Aguascalientes'},
  {id:1137, home:'Atl. San Luis', away:'FC Juárez', isoDate:'2026-11-06', date:'Nov 6', time:'19:00', phase:'Apertura · J16', venue:'Estadio Alfonso Lastras', city:'San Luis Potosí'},
  {id:1138, home:'Atlante', away:'Santos Laguna', isoDate:'2026-11-06', date:'Nov 6', time:'21:00', phase:'Apertura · J16', venue:'Estadio Ciudad de los Deportes', city:'Benito Juárez, CDMX'},
  {id:1139, home:'Atlas', away:'Pachuca', isoDate:'2026-11-07', date:'Nov 7', time:'17:00', phase:'Apertura · J16', venue:'Estadio Jalisco', city:'Chivas'},
  {id:1140, home:'Tigres', away:'Cruz Azul', isoDate:'2026-11-07', date:'Nov 7', time:'17:00', phase:'Apertura · J16', venue:'Estadio Universitario', city:'San Nicolás de los Garza'},
  {id:1141, home:'Toluca', away:'Monterrey', isoDate:'2026-11-07', date:'Nov 7', time:'19:00', phase:'Apertura · J16', venue:'Estadio Nemesio Diez', city:'Toluca'},
  {id:1142, home:'Pumas', away:'América', isoDate:'2026-11-07', date:'Nov 7', time:'21:00', phase:'Apertura · J16', venue:'Estadio Olímpico Universitario', city:'CDMX'},
  {id:1143, home:'Querétaro', away:'Puebla', isoDate:'2026-11-08', date:'Nov 8', time:'18:00', phase:'Apertura · J16', venue:'Estadio Corregidora', city:'Querétaro'},
  {id:1144, home:'León', away:'Chivas', isoDate:'2026-11-08', date:'Nov 8', time:'20:00', phase:'Apertura · J16', venue:'Estadio León', city:'León, Guanajuato'},
  {id:1145, home:'Puebla', away:'Atl. San Luis', isoDate:'2026-11-20', date:'Nov 20', time:'19:00', phase:'Apertura · J17', venue:'Estadio Cuauhtémoc', city:'Puebla'},
  {id:1146, home:'FC Juárez', away:'Atlas', isoDate:'2026-11-20', date:'Nov 20', time:'21:00', phase:'Apertura · J17', venue:'Estadio Olímpico Benito Juárez', city:'Ciudad Juárez'},
  {id:1147, home:'Tijuana', away:'Atlante', isoDate:'2026-11-20', date:'Nov 20', time:'21:00', phase:'Apertura · J17', venue:'Estadio Caliente', city:'Tijuana'},
  {id:1148, home:'Santos Laguna', away:'León', isoDate:'2026-11-21', date:'Nov 21', time:'17:00', phase:'Apertura · J17', venue:'Estadio Corona', city:'Torreón'},
  {id:1149, home:'Pachuca', away:'Toluca', isoDate:'2026-11-21', date:'Nov 21', time:'17:00', phase:'Apertura · J17', venue:'Estadio Hidalgo', city:'Pachuca'},
  {id:1150, home:'Pumas', away:'Monterrey', isoDate:'2026-11-21', date:'Nov 21', time:'19:00', phase:'Apertura · J17', venue:'Estadio Olímpico Universitario', city:'CDMX'},
  {id:1151, home:'Tigres', away:'América', isoDate:'2026-11-21', date:'Nov 21', time:'21:00', phase:'Apertura · J17', venue:'Estadio Universitario', city:'San Nicolás de los Garza'},
  {id:1152, home:'Chivas', away:'Cruz Azul', isoDate:'2026-11-22', date:'Nov 22', time:'17:07', phase:'Apertura · J17', venue:'Estadio Akron', city:'Zapopan, Jalisco'},
  {id:1153, home:'Querétaro', away:'Necaxa', isoDate:'2026-11-22', date:'Nov 22', time:'19:00', phase:'Apertura · J17', venue:'Estadio Corregidora', city:'Querétaro'},
  // ── Liguilla AP2026 · Cuartos (equipos y horarios oficiales) ──
  {id:1154, home:'Pachuca', away:'Chivas', isoDate:'2026-11-26', date:'Nov 26', time:'19:00', phase:'Liguilla · J18 · Cuartos Ida', venue:'Estadio Hidalgo', city:'Pachuca'},
  {id:1155, home:'León', away:'Cruz Azul', isoDate:'2026-11-26', date:'Nov 26', time:'21:10', phase:'Liguilla · J18 · Cuartos Ida', venue:'Estadio León', city:'León'},
  {id:1156, home:'Monterrey', away:'América', isoDate:'2026-11-25', date:'Nov 25', time:'21:10', phase:'Liguilla · J18 · Cuartos Ida', venue:'Estadio BBVA', city:'Guadalupe, N.L.'},
  {id:1157, home:'Toluca', away:'Atlas', isoDate:'2026-11-25', date:'Nov 25', time:'19:00', phase:'Liguilla · J18 · Cuartos Ida', venue:'Estadio Nemesio Diez', city:'Toluca'},
  {id:1158, home:'Chivas', away:'Pachuca', isoDate:'2026-11-29', date:'Nov 29', time:'19:07', phase:'Liguilla · J19 · Cuartos Vta', venue:'Estadio Akron', city:'Zapopan, Jalisco'},
  {id:1159, home:'Cruz Azul', away:'León', isoDate:'2026-11-29', date:'Nov 29', time:'21:00', phase:'Liguilla · J19 · Cuartos Vta', venue:'Estadio Banorte', city:'CDMX'},
  {id:1160, home:'América', away:'Monterrey', isoDate:'2026-11-28', date:'Nov 28', time:'21:10', phase:'Liguilla · J19 · Cuartos Vta', venue:'Estadio Banorte', city:'CDMX'},
  {id:1161, home:'Atlas', away:'Toluca', isoDate:'2026-11-28', date:'Nov 28', time:'19:00', phase:'Liguilla · J19 · Cuartos Vta', venue:'Estadio Jalisco', city:'Guadalajara'},
  // ── Liguilla AP2026 · Semis (placeholders "N° sembrado": fechas/horas PROVISIONALES, editar al publicarse) ──
  {id:1162, home:'4° sembrado', away:'1° sembrado', isoDate:'2026-12-02', date:'Dic 2', time:'19:00', phase:'Liguilla · J20 · Semis Ida', venue:'Por definir', city:'Por definir'},
  {id:1163, home:'3° sembrado', away:'2° sembrado', isoDate:'2026-12-03', date:'Dic 3', time:'19:00', phase:'Liguilla · J20 · Semis Ida', venue:'Por definir', city:'Por definir'},
  {id:1164, home:'1° sembrado', away:'4° sembrado', isoDate:'2026-12-06', date:'Dic 6', time:'19:00', phase:'Liguilla · J21 · Semis Vta', venue:'Por definir', city:'Por definir'},
  {id:1165, home:'2° sembrado', away:'3° sembrado', isoDate:'2026-12-05', date:'Dic 5', time:'19:00', phase:'Liguilla · J21 · Semis Vta', venue:'Por definir', city:'Por definir'},
];

const LIGAMX_TABLA=[
  {name:'Tabla General', teams:[
    {n:'América', pj:0, g:0, e:0, p:0, gf:0, gc:0, pts:0},
    {n:'Atl. San Luis', pj:0, g:0, e:0, p:0, gf:0, gc:0, pts:0},
    {n:'Atlante', pj:0, g:0, e:0, p:0, gf:0, gc:0, pts:0},
    {n:'Atlas', pj:0, g:0, e:0, p:0, gf:0, gc:0, pts:0},
    {n:'Chivas', pj:0, g:0, e:0, p:0, gf:0, gc:0, pts:0},
    {n:'Cruz Azul', pj:0, g:0, e:0, p:0, gf:0, gc:0, pts:0},
    {n:'FC Juárez', pj:0, g:0, e:0, p:0, gf:0, gc:0, pts:0},
    {n:'León', pj:0, g:0, e:0, p:0, gf:0, gc:0, pts:0},
    {n:'Monterrey', pj:0, g:0, e:0, p:0, gf:0, gc:0, pts:0},
    {n:'Necaxa', pj:0, g:0, e:0, p:0, gf:0, gc:0, pts:0},
    {n:'Pachuca', pj:0, g:0, e:0, p:0, gf:0, gc:0, pts:0},
    {n:'Puebla', pj:0, g:0, e:0, p:0, gf:0, gc:0, pts:0},
    {n:'Pumas', pj:0, g:0, e:0, p:0, gf:0, gc:0, pts:0},
    {n:'Querétaro', pj:0, g:0, e:0, p:0, gf:0, gc:0, pts:0},
    {n:'Santos Laguna', pj:0, g:0, e:0, p:0, gf:0, gc:0, pts:0},
    {n:'Tigres', pj:0, g:0, e:0, p:0, gf:0, gc:0, pts:0},
    {n:'Tijuana', pj:0, g:0, e:0, p:0, gf:0, gc:0, pts:0},
    {n:'Toluca', pj:0, g:0, e:0, p:0, gf:0, gc:0, pts:0},
  ]}
];

// Calcula la tabla general de un torneo de liga desde los marcadores del admin.
// `teamsBase` son los equipos en cero (p.ej. LIGAMX_TABLA[0].teams) para que todos
// aparezcan aunque no hayan jugado. Cuenta un partido solo si gh/ga son numéricos
// reales: el admin los escribe como STRING y deja '' en los no jugados.
function calcularTablaLiga(partidos, scores, teamsBase){
  const base = (teamsBase||[]).map(t=>({...t, pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0}));
  const idx = new Map(base.map(t=>[t.n, t]));
  for(const m of (partidos||[])){
    if((m.phase||'').startsWith('Liguilla')) continue;   // Liguilla no suma a la tabla general
    const s = (scores||{})[m.id];
    if(!s) continue;
    // '' y null NO cuentan: Number('')===0 y Number(null)===0 los colarían como 0-0
    if(s.gh===''||s.ga===''||s.gh==null||s.ga==null) continue;
    const gh = Number(s.gh), ga = Number(s.ga);
    if(!Number.isFinite(gh)||!Number.isFinite(ga)) continue;
    const h = idx.get(m.home), a = idx.get(m.away);
    if(!h||!a) continue;                       // equipo fuera de la tabla: ignorar
    h.pj++; a.pj++;
    h.gf+=gh; h.gc+=ga;
    a.gf+=ga; a.gc+=gh;
    if(gh>ga){      h.g++; h.pts+=3; a.p++; }
    else if(gh<ga){ a.g++; a.pts+=3; h.p++; }
    else {          h.e++; a.e++; h.pts++; a.pts++; }
  }
  return base;
}

const ESCUDOS={
  'América':'/escudos/america.jpg',
  'Atl. San Luis':'/escudos/san_luis.jpg',
  'Atlante':'/escudos/atlante.jpg',
  'Atlas':'/escudos/atlas.jpg',
  'Chivas':'/escudos/chivas.jpg',
  'Cruz Azul':'/escudos/cruz_azul.jpg',
  'FC Juárez':'/escudos/juarez.jpg',
  'León':'/escudos/leon.jpg',
  'Monterrey':'/escudos/monterrey.jpg',
  'Necaxa':'/escudos/necaxa.jpg',
  'Pachuca':'/escudos/pachuca.jpg',
  'Puebla':'/escudos/puebla.jpg',
  'Pumas':'/escudos/pumas.jpg',
  'Querétaro':'/escudos/queretaro.jpg',
  'Santos Laguna':'/escudos/santos.jpg',
  'Tigres':'/escudos/tigres.jpg',
  'Tijuana':'/escudos/tijuana.jpg',
  'Toluca':'/escudos/toluca.jpg',
};

// ══ ESTRUCTURA MULTI-TORNEO (Fase A: andamiaje, no cambia comportamiento) ══
const TORNEOS = {
  mundial2026: {
    id: 'mundial2026',
    nombre: 'Mundial 2026',
    formato: 'grupos+bracket',   // activa bracket (id>=73), countdown y GRP_WIN
    partidos: NEXT_MATCHES,
    tabla: GROUPS,
    grpWin: GRP_WIN,
  },
  ligamxAp2026: {
    id: 'ligamxAp2026',
    nombre: 'Liga Mexicana',
    formato: 'liga',
    color: 'verde',
    partidos: LIGAMX_MATCHES,
    tabla: LIGAMX_TABLA,
    grpWin: null,
  },
};

const THEMES={
  mundial2026:{},
  ligamxAp2026:{'--gold':'#1EC66C','--gold2':'#12A356','--gold-rgb':'30,198,108','--gold-dim':'#18A85B','--gold-dim-rgb':'24,168,91','--gold-text-dim':'#128749','--glow':'0 0 24px rgba(30,198,108,.22)','--blob-a':'#0A7A44','--blob-b':'#1EC66C','--blob-c':'#064D2B'},
};
// TORNEO_ACTIVO ahora es estado (torneoActivo) dentro de App — ver Fase C1





// ── Coin System ───────────────────────────────────
const COINS_PER_PAGO=1000; // 1 pago de $30 MXN = 1000 monedas
// Fuerza de cada selección (1-10). Determina las odds de cualquier cruce automáticamente.
const TEAM_STRENGTH={
  'Argentina':10,'Francia':9.5,'España':9.5,'Inglaterra':9.5,'Brasil':9,'Alemania':9,
  'Portugal':8,'Países Bajos':7.5,'Bélgica':7.5,
  'Colombia':6.5,'Croacia':6.5,'Uruguay':6.5,'Suiza':6,'Noruega':6,
  'México':5.5,'USA':5.5,'Marruecos':5.5,'Japón':5,'Senegal':5,'Ecuador':5,'Egipto':5,
  'Canadá':4.5,'Austria':4.5,'Costa de Marfil':4,'Australia':4,'Ghana':4,'Paraguay':4,'Bosnia y Herzegovina':4,
  'Argelia':3.5,'Cabo Verde':2.5,'Congo DR':2.5,
  'Sudáfrica':4,'Corea del Sur':4.5,'República Checa':4.5,'Qatar':3,'Haití':2.5,
  'Escocia':4.5,'Turquía':5,'Curazao':2.5,'Suecia':5.5,'Túnez':4,'Arabia Saudita':3.5,
  'Irán':4.5,'Nueva Zelanda':3,'Irak':3.5,'Jordania':3,'Uzbekistán':3.5,'Panamá':3.5
};
// Calcula [oddLocal, oddVisitante] según la fuerza de ambos equipos. Favorito paga menos.
const calcOdds=(home,away)=>{
  const sh=TEAM_STRENGTH[home]??5, sa=TEAM_STRENGTH[away]??5;
  const diff=sh-sa;
  let oh=Math.max(1.1, 2.0-diff*0.18);
  let oa=Math.max(1.1, 2.0+diff*0.18);
  return [Math.round(oh*10)/10, Math.round(oa*10)/10];
};
// Cuotas fijas para la forma de victoria (octavos en adelante)
const FORMA_ODDS={normal:1.8, extra:3.5, penales:4.5};
const PRECIO_PAQUETE=30; // MXN por paquete — fuente única para ingresos del panel
// 72 partidos × (1X2:7 + BTTS:6=13) = 936
// Fijos: campeon:6 + bota:6 + balon:4 + gol1:15 + gol2:4 + gol3:5 + grupos(12×2):24 = 64
// Total: 936 + 64 = 1000 exacto ✓
const COIN_COSTS={campeon:6,'bota-oro':6,'balon-oro':4,
  'goleador-1':15,'goleador-2':4,'goleador-3':5};
const getBetCost=id=>{
  if(COIN_COSTS[id]!==undefined)return COIN_COSTS[id];
  if(id.startsWith('grp-'))return 2;           // 12×2=24
  if(id.endsWith('-1x2'))return 7;             // 72×7=504
  if(id.endsWith('-btts'))return 6;            // 72×6=432
  // Tipos deprecados — ya no aparecen en UI, no deben contar monedas
  if(id.endsWith('-exacto'))return 0;
  if(id.endsWith('-jugador'))return 0;
  if(id.endsWith('-handicap'))return 0;
  if(id.endsWith('-total')||id.endsWith('-dc'))return 0;
  return 0;
};

// ── Admin & DB Config ─────────────────────────────
const DB_KEY='wc2026_users_db'; // storage key for user database

// DB helpers using localStorage (works in any browser/deployment)
const dbLoad=async()=>{
  try{
    const data=localStorage.getItem(DB_KEY);
    return data?JSON.parse(data):[];
  }catch{return [];}
};
const dbSave=async users=>{
  try{localStorage.setItem(DB_KEY,JSON.stringify(users));}
  catch(e){console.warn('DB save error:',e);}
};
const dbFind=(users,email)=>
  users.find(u=>u.email.toLowerCase()===email.toLowerCase().trim());

// Espera a que una función global de Firebase esté disponible (la importación
// de ./firebase.js es asíncrona). Devuelve la función o null si expira.
const waitForFb=(name,timeout=6000)=>new Promise(resolve=>{
  if(window[name]) return resolve(window[name]);
  let elapsed=0;
  const t=setInterval(()=>{
    if(window[name]){clearInterval(t);resolve(window[name]);}
    else if((elapsed+=150)>=timeout){clearInterval(t);resolve(null);}
  },150);
});

// Increment paquetes + record payment timestamp in DB
const dbUpdatePaquetes=async email=>{
  try{
    const users=await dbLoad();
    const updated=users.map(u=>
      u.email.toLowerCase()===email.toLowerCase().trim()
        ?{...u,
          paquetes:(u.paquetes||0)+1,
          lastPayment:new Date().toISOString(),
          totalPagado:((u.paquetes||0)+1)*PRECIO_PAQUETE}
        :u
    );
    await dbSave(updated);
  }catch(e){console.warn('dbUpdatePaquetes error:',e);}
};

// Gift 1000 coins to a user (admin only) — marks gifted:true in DB
const dbGiftCoins=async(email,amount=1000)=>{
  // Admin can gift any amount of coins to any user
  try{
    const users=await dbLoad();
    const updated=users.map(u=>
      u.email.toLowerCase()===email.toLowerCase().trim()
        ?{...u,gifted:true,giftedCoins:amount,giftedAt:new Date().toISOString()}
        :u
    );
    await dbSave(updated);
    return true;
  }catch(e){console.warn('dbGiftCoins error:',e);return false;}
};

// Revoke gifted coins from a user (admin only)
const dbRevokeGift=async email=>{
  try{
    const users=await dbLoad();
    const updated=users.map(u=>
      u.email.toLowerCase()===email.toLowerCase().trim()
        ?{...u,gifted:false,giftedAt:null}
        :u
    );
    await dbSave(updated);
    return true;
  }catch(e){console.warn('dbRevokeGift error:',e);return false;}
};

// ── Trophy SVG ──────────────────────────────────
function Trophy({sz=80}){
  return(
    <svg width={sz} height={sz*1.25} viewBox="0 0 80 100" fill="none"
      style={{filter:'drop-shadow(0 0 18px rgba(var(--gold-rgb),.55))'}}>
      <defs>
        <linearGradient id="tg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#FFE97A"/>
          <stop offset="45%" stopColor="#F0A500"/>
          <stop offset="100%" stopColor="#B8840A"/>
        </linearGradient>
        <linearGradient id="tg2" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#FFE566"/>
          <stop offset="100%" stopColor="#D4A017"/>
        </linearGradient>
      </defs>
      <rect x="24" y="86" width="32" height="7" rx="3" fill="url(#tg)"/>
      <rect x="17" y="91" width="46" height="7" rx="3.5" fill="url(#tg)"/>
      <rect x="35" y="72" width="10" height="16" rx="4" fill="url(#tg)"/>
      <path d="M20 7 Q20 60 40 70 Q60 60 60 7 Z" fill="url(#tg2)"/>
      <path d="M20 15 Q6 15 6 30 Q6 44 20 44" stroke="url(#tg)" strokeWidth="5.5" fill="none" strokeLinecap="round"/>
      <path d="M60 15 Q74 15 74 30 Q74 44 60 44" stroke="url(#tg)" strokeWidth="5.5" fill="none" strokeLinecap="round"/>
      <path d="M29 11 Q31 37 37 52" stroke="rgba(255,255,255,.38)" strokeWidth="2.5" fill="none" strokeLinecap="round"/>
      <circle cx="40" cy="4" r="3.5" fill="#FFE566" opacity=".9"/>
      <path d="M32 4 L34 2 L36 4 L38 2 L40 4 L42 2 L44 4 L46 2 L48 4" stroke="#FFE566" strokeWidth="1.2" fill="none" opacity=".7"/>
    </svg>
  );
}

// ── WikiPhoto: Wikipedia REST API → real photo ───
// Uses Wikipedia REST API (CORS-enabled) to fetch real photos.
// Works in deployed apps (Railway). In sandbox may show SVG fallback.
function WikiPhoto({wiki, sz=52, style={}, fallback=null, radius='50%'}){
  const [src,setSrc]=useState(null);
  const [err,setErr]=useState(false);
  const [loading,setLoading]=useState(true);
  useEffect(()=>{
    if(!wiki){setLoading(false);setErr(true);return;}
    setLoading(true);setSrc(null);setErr(false);
    const controller=new AbortController();
    // Timeout de 6 segundos para no bloquear la UI
    const timer=setTimeout(()=>{controller.abort();},6000);
    const wikiTitle=wiki.replace(/ /g,'_');
    const url=`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(wikiTitle)}`;
    fetch(url,{signal:controller.signal,
      headers:{'Accept':'application/json','Api-User-Agent':'Futbol2026App/1.0'}})
      .then(r=>r.ok?r.json():Promise.reject(new Error('not ok')))
      .then(d=>{
        const s=d?.thumbnail?.source||d?.originalimage?.source;
        if(s){setSrc(s);}else{setErr(true);}
        setLoading(false);
      })
      .catch(e=>{
        if(e.name!=='AbortError')setErr(true);
        setLoading(false);
      })
      .finally(()=>clearTimeout(timer));
    return()=>{controller.abort();clearTimeout(timer);};
  },[wiki]);
  if(err)return fallback||null;
  if(loading||!src)return(
    <div style={{width:sz,height:sz,borderRadius:radius,
      background:'linear-gradient(135deg,rgba(255,255,255,.06),rgba(255,255,255,.02))',
      display:'flex',alignItems:'center',justifyContent:'center',
      flexShrink:0,...style}}>
      <div style={{width:'40%',height:2,borderRadius:2,background:'var(--gold)',opacity:.5,
        animation:'fin .8s ease infinite alternate'}}/>
    </div>
  );
  return(
    <img src={src} alt={wiki.replace(/_/g,' ')}
      style={{width:sz,height:sz,borderRadius:radius,objectFit:'cover',
        objectPosition:'top center',flexShrink:0,display:'block',...style}}
      onError={()=>setErr(true)}/>
  );
}

// ── Jersey color + pattern system (geometric, no copyright) ──────────────
const JERSEY_COL={
  'Argentina':    ['#74ACDF','#FFFFFF'],
  'Brasil':       ['#F9D902','#009C3B'],
  'Francia':      ['#001E96','#FFFFFF'],
  'Alemania':     ['#F0F0F0','#000000'],
  'España':       ['#AA151B','#F1BF00'],
  'Portugal':     ['#CC0001','#006600'],
  'Inglaterra':   ['#FFFFFF','#CC0000'],
  'Uruguay':      ['#5EB6E4','#FFFFFF'],
  'México':       ['#006847','#FFFFFF'],
  'USA':          ['#CC0000','#002868'],
  'Canadá':       ['#FF0000','#FFFFFF'],
  'Países Bajos': ['#FF6600','#FFFFFF'],
  'Bélgica':      ['#1A1A1A','#EF3340'],
  'Croacia':      ['#CC0000','#FFFFFF'],
  'Japón':        ['#152569','#BC002D'],
  'Marruecos':    ['#C1272D','#006233'],
  'Colombia':     ['#FCD116','#003580'],
  'Ecuador':      ['#FFD100','#034EA2'],
  'Senegal':      ['#00853F','#FFFFFF'],
  'Corea del Sur':['#CD2E3A','#003478'],
  'Noruega':      ['#EF2B2D','#FFFFFF'],
  'Ghana':        ['#FCD116','#006B3F'],
  'Suecia':       ['#006AA7','#FECC02'],
  'Suiza':        ['#EE0000','#FFFFFF'],
  'Qatar':        ['#8D1B3D','#FFFFFF'],
  'Arabia Saudita':['#006C35','#FFFFFF'],
  'Australia':    ['#FFD700','#00843D'],
};
// stripe_v=vertical stripes, diagonal=diagonal split, h_band=chest band,
// v_split=V-chevron bottom, cross=Nordic/St.George cross, stripe_h=horiz stripes, solid=plain
const JERSEY_PAT={
  'Argentina':'stripe_v','Brasil':'diagonal','Francia':'solid',
  'Alemania':'v_split','España':'h_band','Portugal':'diagonal',
  'Inglaterra':'cross','Uruguay':'solid','México':'stripe_v',
  'USA':'diagonal','Canadá':'solid','Países Bajos':'stripe_v',
  'Bélgica':'diagonal','Croacia':'stripe_h','Japón':'diagonal',
  'Marruecos':'h_band','Colombia':'diagonal','Ecuador':'diagonal',
  'Senegal':'h_band','Corea del Sur':'diagonal','Noruega':'cross',
  'Ghana':'stripe_h','Suecia':'h_band','Suiza':'cross',
};

// ── PlayerPhoto: geometric minimalist jersey SVG ──
function PlayerPhoto({name,team,g=0,a=0,sz=120}){
  const [c1,c2]=(JERSEY_COL[team])||[COLS[team]||'#4F8EF7','#FFFFFF'];
  const num=PLAYER_NUMBERS[name]||'10';
  const parts=(name||'').split(' ');
  const jname=parts.length>1?parts[parts.length-1].toUpperCase():(name||'').toUpperCase();
  const nSz=jname.length>7?7:jname.length>5?8.5:10;
  const pat=JERSEY_PAT[team]||'solid';
  const cid=`jc_${(name||'').replace(/\W/g,'')}_${team.replace(/\W/g,'')}`;
  const bP="M 26 44 C 26 42 32 37 40 35 Q 60 31 80 35 C 88 37 94 42 94 44 L 90 118 C 60 124 60 124 30 118 Z";
  const lP="M 26 44 C 20 46 12 52 8 68 Q 6 76 11 78 L 14 76 Q 11 70 13 64 C 17 52 24 48 28 46 Z";
  const rP="M 94 44 C 100 46 108 52 112 68 Q 114 76 109 78 L 106 76 Q 109 70 107 64 C 103 52 96 48 92 46 Z";
  return(
    <div style={{width:sz,height:Math.round(sz*1.25),borderRadius:14,overflow:'hidden',
      flexShrink:0,boxShadow:`0 8px 28px ${c1}55,0 2px 8px rgba(0,0,0,.5)`,
      border:`2px solid ${c1}99`,cursor:'pointer',position:'relative'}}>
      <svg viewBox="0 0 120 150" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <clipPath id={cid}>
            <path d={`${bP} ${lP} ${rP}`}/>
          </clipPath>
          <linearGradient id={`bg${cid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#0a1828"/>
            <stop offset="100%" stopColor="#040c16"/>
          </linearGradient>
          <radialGradient id={`gw${cid}`} cx="50%" cy="55%" r="48%">
            <stop offset="0%" stopColor={c1} stopOpacity="0.2"/>
            <stop offset="100%" stopColor={c1} stopOpacity="0"/>
          </radialGradient>
          <linearGradient id={`sh${cid}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="rgba(255,255,255,0.14)"/>
            <stop offset="100%" stopColor="rgba(0,0,0,0.24)"/>
          </linearGradient>
        </defs>
        {/* Dark abstract background */}
        <rect width="120" height="150" fill={`url(#bg${cid})`}/>
        <ellipse cx="60" cy="80" rx="56" ry="60" fill={`url(#gw${cid})`}/>
        {/* Jersey — clipped geometric pattern */}
        <g clipPath={`url(#${cid})`}>
          <rect width="120" height="150" fill={c1}/>
          {pat==='stripe_v'&&[1,3,5,7,9].map(i=>(
            <rect key={i} x={i*12} y="0" width="12" height="150" fill={c2} opacity="0.93"/>
          ))}
          {pat==='diagonal'&&(
            <polygon points="80,0 120,0 40,150 0,150" fill={c2} opacity="0.92"/>
          )}
          {pat==='h_band'&&(
            <rect x="0" y="57" width="120" height="26" fill={c2} opacity="0.88"/>
          )}
          {pat==='v_split'&&(
            <polygon points="0,150 60,68 120,150" fill={c2} opacity="0.9"/>
          )}
          {pat==='cross'&&<>
            <rect x="52" y="0" width="16" height="150" fill={c2} opacity="0.88"/>
            <rect x="0" y="68" width="120" height="15" fill={c2} opacity="0.88"/>
          </>}
          {pat==='stripe_h'&&[1,3].map(i=>(
            <rect key={i} x="0" y={i*34} width="120" height="20" fill={c2} opacity="0.88"/>
          ))}
          {/* Depth shading overlay */}
          <rect width="120" height="150" fill={`url(#sh${cid})`}/>
        </g>
        {/* Jersey outline strokes */}
        <path d={bP} fill="none" stroke="rgba(0,0,0,.4)" strokeWidth="1.5"/>
        <path d={lP} fill="none" stroke="rgba(0,0,0,.4)" strokeWidth="1.5"/>
        <path d={rP} fill="none" stroke="rgba(0,0,0,.4)" strokeWidth="1.5"/>
        {/* Collar accent line */}
        <path d="M 46 35 Q 60 32 74 35" fill="none" stroke={c2} strokeWidth="2" opacity="0.75"/>
        {/* Drop shadow */}
        <ellipse cx="60" cy="130" rx="32" ry="4" fill="rgba(0,0,0,.28)"/>
        {/* Player name — white + black stroke (readable on any jersey) */}
        <text x="60" y="63" textAnchor="middle" fontSize={nSz}
          fontWeight="900" fontFamily="'Arial Black',Arial,sans-serif"
          fill="none" stroke="rgba(0,0,0,.55)" strokeWidth="3" strokeLinejoin="round">{jname}</text>
        <text x="60" y="63" textAnchor="middle" fontSize={nSz}
          fontWeight="900" fontFamily="'Arial Black',Arial,sans-serif"
          fill="#FFFFFF" letterSpacing="1.5">{jname}</text>
        {/* Jersey number — white + black stroke */}
        <text x="60" y="107" textAnchor="middle" fontSize="34"
          fontWeight="900" fontFamily="'Arial Black',Arial,sans-serif"
          fill="none" stroke="rgba(0,0,0,.5)" strokeWidth="3">{num}</text>
        <text x="60" y="107" textAnchor="middle" fontSize="34"
          fontWeight="900" fontFamily="'Arial Black',Arial,sans-serif"
          fill="#FFFFFF" opacity="0.95">{num}</text>
        {/* Team strip at bottom */}
        <rect x="0" y="138" width="120" height="12" fill={`${c1}cc`}/>
        <text x="60" y="147" textAnchor="middle" fontSize="7" fontWeight="700"
          fontFamily="Arial,sans-serif" fill="#FFFFFF" letterSpacing=".5"
          style={{textShadow:'0 1px 2px rgba(0,0,0,.8)'}}>{team}</text>
      </svg>
    </div>
  );
}
// Embedded stadium images (base64) — only BBVA has one
const STADIUM_IMGS={'Estadio Monterrey':'/stadiums/bbva.jpg'};

// Stadium color themes — accent colors per venue
const STADIUM_THEMES={
  'MetLife Stadium':      {bg1:'#0B1A2E',bg2:'#102A4A',ac:'#0053A0',lc:'#4D9FDC'},
  'AT&T Stadium':         {bg1:'#0D0D0D',bg2:'#1A1A2E',ac:'#003594',lc:'#6699CC'},
  'SoFi Stadium':         {bg1:'#0A1628',bg2:'#0D2040',ac:'#003594',lc:'#87CEEB'},
  'Rose Bowl':            {bg1:'#1A2408',bg2:'#2D4010',ac:'#4CAF50',lc:'#90EE90'},
  'Levi Stadium':         {bg1:'#0A1020',bg2:'#142030',ac:'#AA0000',lc:'#CC4444'},
  "Levi's Stadium":       {bg1:'#0A1020',bg2:'#142030',ac:'#AA0000',lc:'#CC4444'},
  'Estadio Azteca':       {bg1:'#1A0808',bg2:'#2E1010',ac:'#006847',lc:'#CE1126'},
  'Estadio BBVA':         {bg1:'#0A1628',bg2:'#0D2040',ac:'#004A97',lc:'#6699CC'},
  'Estadio Akron':        {bg1:'#0A1020',bg2:'#0D1830',ac:'#1B5EA6',lc:'#87CEEB'},
  'Estadio Monterrey':    {bg1:'#0A1020',bg2:'#0D1830',ac:'#1B5EA6',lc:'#87CEEB'},
  'BC Place':             {bg1:'#0D1A30',bg2:'#132440',ac:'#0066CC',lc:'#4DA6FF'},
  'Commonwealth Stadium': {bg1:'#0D1A30',bg2:'#142440',ac:'#005C38',lc:'#4DA67A'},
  'BMO Field':            {bg1:'#0D1A30',bg2:'#142440',ac:'#EF3E42',lc:'#FF8080'},
  'Gillette Stadium':     {bg1:'#0A1020',bg2:'#142030',ac:'#002244',lc:'#4D7AB5'},
  'Lincoln Financial Field':{bg1:'#0A1020',bg2:'#142030',ac:'#004953',lc:'#A5ACAF'},
  'NRG Stadium':          {bg1:'#1A1008',bg2:'#2E2010',ac:'#03202F',lc:'#8DC3E3'},
  'Arrowhead Stadium':    {bg1:'#1A0808',bg2:'#2E1010',ac:'#E31837',lc:'#FFB81C'},
  'Lumen Field':          {bg1:'#0A1020',bg2:'#0D1830',ac:'#002244',lc:'#69BE28'},
  'Bank of America Stadium':{bg1:'#0A1020',bg2:'#0D1830',ac:'#0085CA',lc:'#BFC0BF'},
  'Mercedes-Benz Stadium':{bg1:'#0A1020',bg2:'#0D1830',ac:'#A71930',lc:'#C6C7C7'},
  'Hard Rock Stadium':    {bg1:'#0A1020',bg2:'#0D1830',ac:'#F26522',lc:'#005778'},
  'Allegiant Stadium':    {bg1:'#050505',bg2:'#0A0A0A',ac:'#A5ACAF',lc:'#000000'},
  'Q2 Stadium':           {bg1:'#0A1020',bg2:'#0D1830',ac:'#00B140',lc:'#FFFFFF'},
  "Estadio Ciudad de México":{bg1:'#0A1628',bg2:'#0D2040',ac:'#006847',lc:'#CE1126'},
};

function StadiumCard({v,height=150}){
  const t=STADIUM_THEMES[v.n]||{bg1:'#040E24',bg2:'#0C2660',ac:'#60A5FA',lc:'#93C5FD'};
  const wiki=VENUE_WIKI[v.n]||v.wk;
  const hsh=(s,i)=>{let x=5381;for(let j=0;j<s.length+1;j++)x=((x<<5)+x)+(s.charCodeAt(j%s.length)||i*7);return(Math.abs(x)%10000)/10000;};
  const stars=Array.from({length:18},(_,i)=>({
    cx:hsh(v.n,i*3)*400,cy:hsh(v.n,i*3+1)*70,
    r:hsh(v.n,i*3+2)*1.4+0.3,op:hsh(v.n,i*3+2)*.5+.2
  }));
  const gvId=`vg${v.n.replace(/\W/g,'')}`;
  const phaseBg=v.phase==='Final'?t.ac:v.phase==='Semifinal'?t.lc:'rgba(0,0,0,.55)';
  const phaseCol=(v.phase==='Final'||v.phase==='Semifinal')?'#000':'rgba(255,255,255,.9)';

  // SVG illustration fallback
  const svgFallback=(
    <svg style={{position:'absolute',inset:0,width:'100%',height:'100%'}}
      viewBox="0 0 400 150" preserveAspectRatio="xMidYMid slice">
      <defs>
        <linearGradient id={gvId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="30%" stopColor="transparent"/>
          <stop offset="100%" stopColor="rgba(0,0,0,0.9)"/>
        </linearGradient>
        <radialGradient id={`gw${v.n.replace(/\W/g,'')}`} cx="50%" cy="100%" r="60%">
          <stop offset="0%" stopColor={t.ac} stopOpacity="0.1"/>
          <stop offset="100%" stopColor="transparent"/>
        </radialGradient>
      </defs>
      {stars.map((s,i)=><circle key={i} cx={s.cx} cy={s.cy} r={s.r} fill="white" opacity={s.op}/>)}
      <rect width="400" height="150" fill={`url(#gw${v.n.replace(/\W/g,'')})`}/>
      <ellipse cx="200" cy="134" rx="192" ry="57" fill={t.bg1} stroke={t.ac} strokeWidth="1.2" opacity=".95"/>
      <ellipse cx="200" cy="150" rx="150" ry="38" fill="#1B5E20"/>
      <ellipse cx="200" cy="150" rx="140" ry="34" fill="#1E6B23"/>
      <ellipse cx="200" cy="149" rx="36" ry="10" fill="none" stroke="rgba(255,255,255,.22)" strokeWidth="1.2"/>
      <line x1="55" y1="149" x2="345" y2="149" stroke="rgba(255,255,255,.22)" strokeWidth="1.2"/>
      {[[62,52],[148,40],[252,40],[338,52]].map(([px,py],i)=>(
        <g key={i}>
          <line x1={px} y1={py+6} x2={px+(i<2?-3:3)} y2="114" stroke={t.lc} strokeWidth="1.5" opacity=".5"/>
          <ellipse cx={px} cy={py} rx="11" ry="4" fill={t.ac} opacity=".95"/>
          <ellipse cx={px} cy={py+2} rx="22" ry="10" fill={t.ac} opacity=".06"/>
        </g>
      ))}
      <ellipse cx="200" cy="134" rx="188" ry="52" fill="none" stroke={t.ac} strokeWidth=".6" opacity=".18"/>
      <rect width="400" height="150" fill={`url(#${gvId})`}/>
    </svg>
  );

  const embeddedImg = STADIUM_IMGS[v.n];
  return(
    <div style={{width:'100%',height,position:'relative',overflow:'hidden',
      background:`linear-gradient(160deg,${t.bg1} 0%,${t.bg2} 100%)`}}>
      {embeddedImg
        ? <img src={embeddedImg} alt={v.n}
            style={{position:'absolute',inset:0,width:'100%',height:'100%',
              objectFit:'cover',objectPosition:'center top'}}/>
        : wiki
          ? <WikiPhoto wiki={wiki} sz="100%" radius="0"
              style={{position:'absolute',inset:0,width:'100%',height,
                borderRadius:0,objectFit:'cover',objectPosition:'center'}}
              fallback={svgFallback}/>
          : svgFallback
      }
      {/* Gradient overlay for text readability */}
      <div style={{position:'absolute',inset:0,
        background:'linear-gradient(to top, rgba(0,0,0,.85) 0%, rgba(0,0,0,.1) 55%, transparent 100%)'}}/>
      {/* Phase badge */}
      <div style={{position:'absolute',top:10,right:10,
        background:phaseBg,color:phaseCol,
        padding:'4px 11px',borderRadius:20,fontSize:10,fontWeight:700,
        letterSpacing:.3,backdropFilter:'blur(8px)'}}>
        {v.phase}
      </div>
      {/* Name */}
      <div style={{position:'absolute',bottom:0,left:0,right:0,padding:'9px 13px'}}>
        <div style={{fontFamily:"'Bebas Neue',sans-serif",fontSize:19,
          color:'rgba(255,255,255,.97)',letterSpacing:1,lineHeight:1,
          textShadow:'0 2px 6px rgba(0,0,0,.9)'}}>{v.n}</div>
        <div style={{fontSize:11,color:'rgba(255,255,255,.6)',marginTop:2}}>{v.c} · 👥 {v.cap}</div>
      </div>
    </div>
  );
}
// ── Jersey images — now using geometric SVG jerseys (see PlayerPhoto above) ──
const JERSEY_IMGS={};

// ── Avatar: alias for PlayerPhoto (used throughout app) ──
function Avatar({name,team,cards=[],sz=52}){
  return <PlayerPhoto name={name} team={team} cards={cards} sz={sz}/>;
}

// ── Splash ───────────────────────────────────────
function Splash({done}){
  const [prog,setProg]=useState(0);
  useEffect(()=>{
    const t=setInterval(()=>setProg(p=>{if(p>=100){clearInterval(t);done();return 100;}return p+2;}),40);
    return()=>clearInterval(t);
  },[]);
  return(
    <div style={{display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',
      height:'100%',gap:16,
      background:'radial-gradient(ellipse at 50% 38%,rgba(var(--gold-rgb),.09) 0%,transparent 62%)'}}>
      <div style={{textAlign:'center',lineHeight:1,marginTop:4}}>
        <div style={{fontSize:11,color:'var(--muted)',letterSpacing:3,textTransform:'uppercase'}}>
          USA · Canadá · México
        </div>
      </div>
      <div style={{width:160,height:3,background:'rgba(255,255,255,.08)',borderRadius:2,overflow:'hidden',marginTop:20}}>
        <div style={{height:'100%',background:'var(--gold)',borderRadius:2,width:`${prog}%`,transition:'width .04s linear'}}/>
      </div>
      <div style={{fontSize:12,color:'var(--muted)'}}>{prog < 100 ? 'Cargando…' : '¡Listo!'}</div>
    </div>
  );
}

// ── Auth ─────────────────────────────────────────
function Auth({onLogin,onLangChange=()=>{},logoutMsg='',onClearMsg=()=>{}}){
  const [mode,setMode]=useState('login');
  const [f,setF]=useState({email:'',pass:'',name:'',bd:'',nat:'',gen:'',lang:'es'});
  const [err,setErr]=useState('');
  const [loading,setLoading]=useState(false);
  const set=k=>e=>setF(p=>({...p,[k]:e.target.value}));

  const submit=async()=>{
    setErr('');
    const email=f.email.trim().toLowerCase();
    const pass=f.pass.trim();
    if(!email||!pass){setErr('El correo y la contraseña son requeridos');return;}

    setLoading(true);

    // ── Admin check (valida en el servidor, credenciales nunca en el bundle) ──
    try{
      const r=await fetch('/api/admin/auth',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({email,pass}),
      });
      const {ok}=await r.json();
      if(ok){
        setLoading(false);
        onLogin({id:'admin',email,name:'Administrador General',isAdmin:true,
                 nat:'México',gen:'Prefiero no decir'});
        return;
      }
    }catch(e){ /* si el servidor no responde, continúa con login normal */ }

    // ── Registro / Login con Firebase Auth nativo ──
    if(mode==='reg'){
      // Validate fields
      if(!f.name.trim()||!f.bd||!f.nat.trim()||!f.gen){
        setLoading(false);setErr('Por favor completa todos los campos del registro');return;
      }
      if(pass.length<6){
        setLoading(false);setErr('La contraseña debe tener al menos 6 caracteres.');return;
      }
      const authRegister=await waitForFb('_fbAuthRegister');
      if(!authRegister){
        setLoading(false);setErr('No se pudo conectar con el servidor de cuentas. Revisa tu conexión.');return;
      }
      try{
        const fbUser=await authRegister(email,pass);
        const uid=fbUser.uid;
        const newUser={
          id:uid,email,
          name:f.name.trim(),
          bd:f.bd,nat:f.nat.trim(),gen:f.gen,
          lang:f.lang||LANG_BY_NAT[f.nat.trim()]||'es',
          createdAt:new Date().toISOString(),
          paquetes:0,isAdmin:false,fromAuth:true
        };
        const saveAuthUser=window._fbSaveAuthUser;
        if(saveAuthUser) await saveAuthUser(uid,newUser);
        setLoading(false);
        onLogin(newUser);
        fetch('/api/welcome-email',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({email:newUser.email,name:newUser.name})}).catch(()=>{});
      }catch(e){
        setLoading(false);
        if(e.code==='auth/email-already-in-use') setErr('⚠️ Este correo ya está registrado. Por favor inicia sesión.');
        else if(e.code==='auth/weak-password') setErr('La contraseña debe tener al menos 6 caracteres.');
        else if(e.code==='auth/invalid-email') setErr('El correo electrónico no es válido.');
        else { console.warn('authRegister error:',e); setErr('No se pudo crear la cuenta. Intenta de nuevo.'); }
      }

    }else{
      const authLogin=await waitForFb('_fbAuthLogin');
      if(!authLogin){
        setLoading(false);setErr('No se pudo conectar con el servidor de cuentas. Revisa tu conexión.');return;
      }
      // Carga el perfil (migra datos legados la primera vez) y entra a la app
      const enterWithUid=async uid=>{
        let profile=null;
        const migrateFn=window._fbMigrateUser;
        if(migrateFn){ try{ profile=await migrateFn(uid,email); }catch(_){} }
        if(!profile){
          const getFn=window._fbGetUser;
          if(getFn){ try{ profile=await getFn(uid); }catch(_){} }
        }
        // Cuenta desactivada por el admin
        if(profile?.deleted||profile?.forceDelete){
          const logoutFn=window._fbAuthLogout; if(logoutFn) try{ await logoutFn(); }catch(_){}
          setLoading(false);
          setErr('Esta cuenta ha sido desactivada. Contacta al administrador.');
          return;
        }
        const u={email,fromAuth:true,...(profile||{}),id:uid,isAdmin:false};
        setLoading(false);
        onLogin(u);
      };
      try{
        const fbUser=await authLogin(email,pass);
        await enterWithUid(fbUser.uid);
      }catch(e){
        // auth/invalid-credential cubre "no existe" Y "contraseña incorrecta"
        // (protección anti-enumeración de Firebase). Para distinguir: si el email
        // existe como cuenta legada (sin cuenta Auth aún), la creamos con la
        // contraseña tecleada — migración perezosa aprobada.
        if(e.code==='auth/invalid-credential'||e.code==='auth/user-not-found'){
          const findFn=window._fbFindUserByEmail;
          let legacy=null;
          if(findFn){ try{ legacy=await findFn(email); }catch(_){} }
          if(legacy && !legacy.deleted && !legacy.forceDelete){
            if(pass.length<6){
              setLoading(false);
              setErr('Por seguridad, tu contraseña debe tener al menos 6 caracteres. Escribe una de 6+ para activar tu cuenta.');
              return;
            }
            const authRegister=window._fbAuthRegister;
            try{
              const fbUser=await authRegister(email,pass);
              await enterWithUid(fbUser.uid);
              return;
            }catch(e2){
              // email-already-in-use ⇒ la cuenta Auth ya existía ⇒ era contraseña incorrecta
              setLoading(false);
              setErr('Correo o contraseña incorrectos');
              return;
            }
          }
          setLoading(false);
          setErr('Correo o contraseña incorrectos');
          return;
        }
        setLoading(false);
        if(e.code==='auth/too-many-requests') setErr('Demasiados intentos. Espera un momento e inténtalo de nuevo.');
        else { console.warn('authLogin error:',e); setErr('Correo o contraseña incorrectos'); }
      }
    }
  };

  const t=useLang();
  return(
    <div style={{height:'100%',overflowY:'auto',background:`linear-gradient(180deg, rgba(4,12,30,.55), rgba(4,12,30,.8)), url('/login-bg.jpg') center/cover no-repeat fixed, #040C1E`}}>
      <div style={{padding:'40px 24px 18px',textAlign:'center'}}>
        <div style={{fontFamily:'var(--ff)',fontSize:32,letterSpacing:2,color:'var(--gold)',marginTop:10,lineHeight:1}}>PRONOSTICOS FUTBOL</div>
        <div style={{fontSize:13,color:'var(--muted)',marginTop:6}}>
          {mode==='login'?t.login_subtitle:t.register_subtitle}
        </div>
      </div>

      {logoutMsg&&(
        <div style={{margin:'0 24px 4px',background:'rgba(var(--gold-rgb),.1)',
          border:'1px solid rgba(var(--gold-rgb),.35)',borderRadius:12,
          padding:'12px 14px',display:'flex',alignItems:'flex-start',gap:10}}>
          <span style={{fontSize:20,flexShrink:0}}>📱</span>
          <div style={{flex:1,fontSize:13,color:'var(--gold)',lineHeight:1.5}}>{logoutMsg}</div>
          <button onClick={onClearMsg}
            style={{background:'none',border:'none',color:'var(--muted)',
              cursor:'pointer',fontSize:20,padding:0,flexShrink:0,lineHeight:1}}>×</button>
        </div>
      )}

      <div style={{padding:'0 24px 36px',display:'flex',flexDirection:'column',gap:11}}>
        {err&&
          <div style={{background:'rgba(200,16,46,.1)',border:'1px solid rgba(200,16,46,.3)',
            borderRadius:10,padding:'10px 14px',fontSize:13,color:'#FC8181',textAlign:'center'}}>
            ⚠️ {err}
          </div>}

        {mode==='reg'&&
          <input className="inp" placeholder={t.name} value={f.name} onChange={set('name')}/>}
        <input className="inp" placeholder={t.email} type="text" value={f.email} onChange={set('email')}/>
        <input className="inp" placeholder={t.password} type="password" value={f.pass} onChange={set('pass')}/>

        {mode==='reg'&&<>
          <div>
            <div style={{fontSize:11,color:'var(--muted)',marginBottom:5,paddingLeft:2}}>{t.birthdate}</div>
            <input className="inp" type="text" inputMode="numeric" placeholder="DD/MM/AAAA" maxLength={10}
              value={f.bd}
              onChange={e=>{
                let v=e.target.value.replace(/\D/g,'').slice(0,8);
                if(v.length>=5) v=v.slice(0,2)+'/'+v.slice(2,4)+'/'+v.slice(4);
                else if(v.length>=3) v=v.slice(0,2)+'/'+v.slice(2);
                set('bd')({target:{value:v}});
              }}/>
          </div>
          <input className="inp" placeholder={t.nationality} value={f.nat}
            onChange={e=>{
              set('nat')(e);
              const nat=e.target.value.trim();
              const suggestedLang=Object.keys(LANG_BY_NAT).find(k=>
                nat.toLowerCase().includes(k.toLowerCase())
              );
              if(suggestedLang){
                const lk=LANG_BY_NAT[suggestedLang];
                setF(p=>({...p,lang:lk}));
                onLangChange(lk);
              }
            }}/>
          {mode==='reg'&&(
            <div>
              <div style={{fontSize:11,color:'var(--muted)',marginBottom:6,paddingLeft:2}}>
                🌐 {t.language}
              </div>
              <div style={{display:'flex',gap:6}}>
                {Object.entries(LANG_NAMES).map(([lk,ln])=>(
                  <button key={lk} onClick={()=>{setF(p=>({...p,lang:lk}));onLangChange(lk);}}
                    type="button"
                    style={{flex:1,padding:'9px 4px',borderRadius:10,fontSize:11,
                      fontWeight:700,cursor:'pointer',
                      background:f.lang===lk?'var(--gold)':'var(--surf2)',
                      color:f.lang===lk?'#000':'var(--muted)',
                      border:`1.5px solid ${f.lang===lk?'var(--gold)':'var(--br)'}`,
                      transition:'all .2s',lineHeight:1.3,textAlign:'center'}}>
                    {LANG_FLAGS[lk]}<br/><span style={{fontSize:10}}>{ln}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          <select className="inp" value={f.gen} onChange={set('gen')} style={{appearance:'none',WebkitAppearance:'none'}}>
            <option value="">{t.select_gender}</option>
            <option>{t.gender_male}</option><option>{t.gender_female}</option>
            <option>{t.gender_other}</option><option>{t.gender_prefer_not}</option>
          </select>
        </>}

        <button className="btn" onClick={submit} disabled={loading}
          style={{opacity: loading ? 0.7 : 1, display:'flex',alignItems:'center',justifyContent:'center',gap:8}}>
          {loading
            ? <span style={{display:'inline-block',width:18,height:18,border:'2.5px solid #000',borderTopColor:'transparent',borderRadius:'50%',animation:'spin .7s linear infinite'}}/>
            : null}
          {mode==='login'?t.sign_in:t.sign_up}
        </button>

        <div style={{textAlign:'center',marginTop:6}}>
          <span style={{fontSize:14,color:'var(--muted)'}}>
            {mode==='login'?t.no_account+' ':t.have_account+' '}
          </span>
          <span style={{fontSize:14,color:'var(--gold)',fontWeight:600,cursor:'pointer'}}
            onClick={()=>{setMode(mode==='login'?'reg':'login');setErr('');}}>
            {mode==='login'?t.register:t.login}
          </span>
        </div>
      </div>
    </div>
  );
}

// ── Match Card (live) ────────────────────────────
function MatchCard({m,onClick}){
  const [min,setMin]=useState(m.min);
  useEffect(()=>{const t=setInterval(()=>setMin(v=>Math.min(v+1,90)),30000);return()=>clearInterval(t);},[]);
  const last=m.events[m.events.length-1];
  const ico={goal:'⚽',yellow:'🟨',red:'🟥',sub:'🔄'};
  return(
    <div className="mc" onClick={onClick}>
      <div style={{padding:'9px 14px 4px',display:'flex',justifyContent:'space-between',alignItems:'center'}}>
        <span style={{fontSize:11,color:'var(--muted)',fontWeight:600,letterSpacing:.5}}>{m.phase} · {m.city}</span>
        <span className="live"><span className="ldot"/>{min}'</span>
      </div>
      <div style={{padding:'6px 14px 12px',display:'flex',alignItems:'center',justifyContent:'space-between'}}>
        <div style={{flex:1,display:'flex',flexDirection:'column',gap:5}}>
          <span style={{fontSize:30}}>{FLAGS[m.home]||'🏴'}</span>
          <span style={{fontWeight:700,fontSize:14,color:'var(--txt)'}}>{m.home}</span>
          <div style={{display:'flex',gap:3}}>
            {m.homeXI.filter(p=>p.c.includes('yellow')).slice(0,3).map(p=>(
              <div key={p.n} title={p.n} style={{width:8,height:10,background:'#FFCC00',borderRadius:1}}/>))}
            {m.homeXI.filter(p=>p.c.includes('red')).map(p=>(
              <div key={p.n} title={p.n} style={{width:8,height:10,background:'#c8102e',borderRadius:1}}/>))}
          </div>
        </div>
        <div style={{textAlign:'center',minWidth:90}}>
          <div style={{fontFamily:'var(--ff)',fontSize:48,letterSpacing:5,lineHeight:1,color:'var(--gold)'}}>{m.hs} - {m.as}</div>
          <div style={{fontSize:11,color:'var(--muted)',marginTop:4}}>🏟 {m.venue}</div>
        </div>
        <div style={{flex:1,display:'flex',flexDirection:'column',alignItems:'flex-end',gap:5}}>
          <span style={{fontSize:30}}>{FLAGS[m.away]||'🏴'}</span>
          <span style={{fontWeight:700,fontSize:14,color:'var(--txt)'}}>{m.away}</span>
          <div style={{display:'flex',gap:3,justifyContent:'flex-end'}}>
            {m.awayXI.filter(p=>p.c.includes('yellow')).slice(0,3).map(p=>(
              <div key={p.n} title={p.n} style={{width:8,height:10,background:'#FFCC00',borderRadius:1}}/>))}
            {m.awayXI.filter(p=>p.c.includes('red')).map(p=>(
              <div key={p.n} title={p.n} style={{width:8,height:10,background:'#c8102e',borderRadius:1}}/>))}
          </div>
        </div>
      </div>
      {last&&
        <div style={{background:'rgba(255,255,255,.025)',padding:'8px 14px',
          borderTop:'1px solid rgba(255,255,255,.05)',display:'flex',gap:7,alignItems:'flex-start'}}>
          <span style={{fontSize:15,flexShrink:0}}>{ico[last.t]||'📋'}</span>
          <span style={{fontSize:12,color:'#8A9BC9',lineHeight:1.45}}>{last.desc}</span>
          <span style={{marginLeft:'auto',fontSize:11,color:'var(--muted)',flexShrink:0}}>{last.m}'</span>
        </div>}
      <div style={{padding:'7px 14px',borderTop:'1px solid rgba(255,255,255,.04)',
        display:'flex',alignItems:'center',justifyContent:'center',gap:4}}>
        <span style={{fontSize:11,color:'var(--gold)',fontWeight:600}}>Ver detalle →</span>
      </div>
    </div>
  );
}

// Escudo de club → bandera → 🏴, con fallback si la imagen falla al cargar
function TeamCrest({name,size=34,emojiSize=28}){
  const [failed,setFailed]=useState(false);
  const src=ESCUDOS[name];
  if(src&&!failed) return <img src={src} alt={name} onError={()=>setFailed(true)} style={{width:size,height:size,borderRadius:8,objectFit:'cover'}}/>;
  return <span style={{fontSize:emojiSize}}>{FLAGS[name]||'🏴'}</span>;
}

// ── Next Match Card ──────────────────────────────
function NextCard({m,score}){
  const numOk=v=>v!==''&&v!=null&&!isNaN(Number(v));
  const finished = numOk(score?.gh) && numOk(score?.ga);
  const st = score?.status || (finished ? 'finalizado' : 'proximo');
  const homeT = score?.home || m.home;
  const awayT = score?.away || m.away;
  return(
    <div className="ncard" style={{margin:'0 16px 11px',background:'var(--surf)',borderRadius:'var(--r)',border:`1px solid ${finished?'rgba(46,204,113,.3)':'var(--br)'}`,overflow:'hidden'}}>
      <div style={{padding:'8px 14px 3px',display:'flex',justifyContent:'space-between',alignItems:'center',gap:8}}>
        <span style={{fontSize:11,color:'var(--muted)',fontWeight:600,minWidth:0,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{m.phase} · {m.date}</span>
        <div style={{display:'flex',gap:6,alignItems:'center',flexShrink:0,whiteSpace:'nowrap'}}>
          <span style={{fontSize:11,color:'var(--muted)'}}>🕐 {m.time}</span>
          {st==='finalizado' && <span style={{fontSize:10,background:'rgba(46,204,113,.18)',color:'var(--grn)',padding:'2px 8px',borderRadius:20,fontWeight:700,letterSpacing:.5}}>✓ FINALIZADO</span>}
          {st==='en_vivo' && <span style={{fontSize:10,background:'rgba(231,76,60,.18)',color:'#e74c3c',padding:'2px 8px',borderRadius:20,fontWeight:700,letterSpacing:.5}}>🔴 EN VIVO</span>}
          {st==='proximo' && <span style={{fontSize:10,background:'rgba(79,142,247,.15)',color:'var(--acc)',padding:'2px 8px',borderRadius:20,fontWeight:700,letterSpacing:.5}}>PRÓXIMO</span>}
        </div>
      </div>
      <div style={{padding:'6px 14px 10px',display:'flex',alignItems:'center',justifyContent:'space-between'}}>
        <div style={{flex:1,display:'flex',flexDirection:'column',gap:5}}>
          <TeamCrest name={homeT}/>
          <span style={{fontWeight:700,fontSize:14}}>{homeT}</span>
        </div>
        <div style={{textAlign:'center',minWidth:82}}>
          {finished
            ? <div style={{fontFamily:'var(--ff)',fontSize:26,color:'var(--txt)',letterSpacing:1}}>{score.gh} <span style={{color:'var(--muted)'}}>-</span> {score.ga}</div>
            : <div style={{fontFamily:'var(--ff)',fontSize:22,color:'var(--muted)',letterSpacing:2}}>VS</div>}
          <div style={{fontSize:10,color:'var(--muted)',marginTop:3}}>📍 {m.city}</div>
          <div style={{fontSize:10,color:'var(--muted)'}}>🏟 {m.venue}</div>
        </div>
        <div style={{flex:1,display:'flex',flexDirection:'column',alignItems:'flex-end',gap:5}}>
          <TeamCrest name={awayT}/>
          <span style={{fontWeight:700,fontSize:14}}>{awayT}</span>
        </div>
      </div>
      {(m.wx || m.odds) && (
      <div style={{padding:'8px 14px',background:'rgba(255,255,255,.02)',borderTop:'1px solid rgba(255,255,255,.05)',
        display:'flex',justifyContent:'space-between',alignItems:'center'}}>
        <div style={{display:'flex',alignItems:'center',gap:5,fontSize:12}}>
          <span style={{fontSize:18}}>{m.wx?.ic}</span>
          <div>
            <div style={{color:'var(--txt)',fontWeight:500}}>{m.wx?.t}</div>
            <div style={{color:'var(--muted)',fontSize:11}}>{m.wx?.desc}</div>
          </div>
        </div>
        <div style={{display:'flex',gap:12}}>
          {['Local','Empate','Visit.'].map((o,i)=>(
            <div key={o} style={{textAlign:'center'}}>
              <div style={{fontSize:10,color:'var(--muted)'}}>{o}</div>
              <div style={{fontSize:14,fontWeight:700,color:'var(--gold)'}}>{m.odds?.[i]}</div>
            </div>
          ))}
        </div>
      </div>
      )}
    </div>
  );
}

// ── Match Detail ─────────────────────────────────
// ── Mis resultados Liga MX: picks por jornada + puntos del servidor (users/{uid}.ptsLigaDetalle) ──
function MisResultadosLiga({torneo,ligaBets,uid,onBack}){
  const [scores,setScores]=useState({});
  const [fsU,setFsU]=useState(null);
  const [cargando,setCargando]=useState(true);
  const [jBig,setJBig]=useState(null);
  useEffect(()=>{
    const doc='scores_'+torneo.id;
    let unsub, mounted=true;
    const cached=getCachedLive(doc);
    if(cached?.scores) setScores(cached.scores);
    const trySub=()=>{
      if(!mounted) return;
      const fn=window._fbSubscribeLive;
      if(!fn){ setTimeout(trySub,800); return; }
      try{ unsub=fn(doc,data=>{ setCachedLive(doc,data); if(data?.scores) setScores(data.scores); }); }catch(e){}
    };
    trySub();
    return()=>{ mounted=false; if(typeof unsub==='function') unsub(); };
  },[torneo.id]);
  useEffect(()=>{
    let vivo=true;
    const id=(window._fbCurrentUid&&window._fbCurrentUid())||uid;
    const fn=window._fbGetUser;
    if(!id||!fn){ setCargando(false); return; }
    fn(id).then(u=>{ if(vivo){ setFsU(u||null); setCargando(false); } })
          .catch(()=>{ if(vivo) setCargando(false); });
    return()=>{ vivo=false; };
  },[uid]);
  const bets=(ligaBets&&ligaBets[torneo.id])||{};
  const det=(fsU&&fsU.ptsLigaDetalle)||{};
  const nomSel=(m,sel,cat)=>{
    const s=String(sel||'').toUpperCase();
    if(cat==='avanza') return s==='H'?m.home:s==='A'?m.away:'—';
    return s==='1'?m.home:s==='2'?m.away:s==='X'?'Empate':'—';
  };
  // Un partido por fila con sus picks (1X2 y, en vuelta, avanza). J1-J3 (ids<1028) no puntúan.
  const filas=(torneo.partidos||[]).filter(m=>m.id>=1028).map(m=>{
    const picks=['1x2','avanza'].map(cat=>{
      const id='m'+m.id+'-'+cat, b=bets[id];
      if(!b) return null;
      return {id,cat,sel:String(b.selection||'').toUpperCase(),txt:nomSel(m,b.selection,cat),pts:det[id]};
    }).filter(Boolean);
    return {m,j:jornadaDe(m),picks};
  });
  const resumen=lista=>{
    let pts=0,dec=0,ok=0;
    lista.forEach(f=>f.picks.forEach(p=>{ if(p.pts!=null){ dec++; pts+=Number(p.pts)||0; if(Number(p.pts)>0) ok++; } }));
    return {pts:Math.round(pts*10)/10,dec,ok,pct:dec?Math.round(ok*100/dec):0};
  };
  const jornadas=[...new Set(filas.filter(f=>f.picks.length>0).map(f=>f.j))].sort((a,b)=>a-b);
  const tot=resumen(filas);
  const ptsJ={}; jornadas.forEach(j=>{ ptsJ[j]=resumen(filas.filter(f=>f.j===j)).pts; });
  const maxPtsJ=Math.max(0,...Object.values(ptsJ));
  const esMejor=j=>maxPtsJ>0&&ptsJ[j]===maxPtsJ;
  const rH=jBig!=null?resumen(filas.filter(f=>f.j===jBig)):tot;
  const stat=(v,l)=>(
    <div style={{flex:1,textAlign:'center'}}>
      <div style={{fontSize:20,fontWeight:800,color:'var(--txt)'}}>{v}</div>
      <div style={{fontSize:10,color:'var(--muted)',marginTop:2}}>{l}</div>
    </div>
  );
  const pill=(t,on,est)=>(
    <div style={{flex:1,minWidth:0,textAlign:'center',padding:'3px 0',borderRadius:8,fontSize:11,fontWeight:700,
      overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',
      border:'1px solid '+(on?(est==='ok'?'var(--grn)':est==='mal'?'#e74c3c':'var(--acc)'):'var(--br)'),
      background:on?(est==='ok'?'rgba(46,204,113,.18)':est==='mal'?'rgba(231,76,60,.18)':'rgba(79,142,247,.15)'):'transparent',
      color:on?'#fff':'var(--muted)'}}>{t}</div>
  );
  // Plantilla de una jornada (se usa en miniatura y en grande)
  const hoja=j=>{
    const fj=filas.filter(f=>f.j===j), r=resumen(fj);
    return(
      <div>
        <div style={{display:'flex',justifyContent:'space-between',fontSize:12,fontWeight:700,marginBottom:6,color:'var(--txt)'}}>
          <span>{etiquetaJornada(j)}</span>
          <span style={{color:'var(--grn)'}}>{r.pts} pts · {r.ok}/{r.dec}</span>
        </div>
        {fj.map(({m,picks})=>{
          const s=scores[m.id], fin=!!(s&&s.status==='finalizado');
          const p1=picks.find(p=>p.cat==='1x2'), pA=picks.find(p=>p.cat==='avanza');
          const est=p=>(!p||p.pts==null)?'pend':(Number(p.pts)>0?'ok':'mal');
          const dec=picks.some(p=>p.pts!=null);
          const hit=picks.some(p=>est(p)==='ok');
          const ptsM=Math.round(picks.reduce((a,p)=>a+(Number(p.pts)||0),0)*10)/10;
          return(
            <div key={m.id} style={{display:'flex',gap:6,alignItems:'center',background:'rgba(15,15,36,.45)',border:'1px solid var(--br)',borderRadius:10,padding:'6px 8px',marginBottom:6}}>
              <div style={{flex:1,minWidth:0}}>
                <div style={{display:'flex',alignItems:'center',gap:5,fontSize:12,fontWeight:700,color:'var(--txt)'}}>
                  <TeamCrest name={m.home} size={20} emojiSize={16}/>
                  <span style={{flex:1,minWidth:0,overflow:'hidden',whiteSpace:'nowrap',textOverflow:'ellipsis'}}>{m.home}</span>
                  <span style={{flexShrink:0,color:fin?'var(--grn)':'var(--muted)'}}>{fin?(s.gh+' - '+s.ga):'vs'}</span>
                  <span style={{flex:1,minWidth:0,textAlign:'right',overflow:'hidden',whiteSpace:'nowrap',textOverflow:'ellipsis'}}>{m.away}</span>
                  <TeamCrest name={m.away} size={20} emojiSize={16}/>
                </div>
                {(p1||picks.length===0)&&(
                  <div style={{display:'flex',gap:4,marginTop:5}}>
                    {pill('Local',p1?.sel==='1',est(p1))}{pill('Emp',p1?.sel==='X',est(p1))}{pill('Visitante',p1?.sel==='2',est(p1))}
                  </div>
                )}
                {pA&&(
                  <div style={{display:'flex',gap:4,marginTop:4,alignItems:'center'}}>
                    <span style={{fontSize:10,color:'var(--muted)',flexShrink:0}}>Pasa:</span>
                    {pill(m.home,pA.sel==='H',est(pA))}{pill(m.away,pA.sel==='A',est(pA))}
                  </div>
                )}
              </div>
              <div style={{width:38,textAlign:'center',flexShrink:0}}>
                <div style={{fontSize:16,fontWeight:800,color:!dec?'var(--muted)':hit?'var(--grn)':'#e74c3c'}}>{picks.length===0?'—':!dec?'⏳':hit?'✓':'✗'}</div>
                {dec&&<div style={{fontSize:11,fontWeight:700,color:hit?'var(--grn)':'#e74c3c'}}>{hit?('+'+ptsM):'0'}</div>}
              </div>
            </div>
          );
        })}
      </div>
    );
  };
  return(
    <div style={{height:'100%',display:'flex',flexDirection:'column',background:'transparent'}}>
      <div style={{background:'rgba(15,15,36,.35)',backdropFilter:'blur(8px)',WebkitBackdropFilter:'blur(8px)',borderBottom:'1px solid var(--br)',flexShrink:0}}>
        <div style={{display:'flex',alignItems:'center',padding:'11px 16px',gap:12}}>
          <button onClick={()=>{ if(jBig!=null) setJBig(null); else if(onBack) onBack(); }} style={{background:'rgba(255,255,255,.1)',border:'none',color:'#fff',
            width:36,height:36,borderRadius:10,cursor:'pointer',fontSize:20,flexShrink:0,
            display:'flex',alignItems:'center',justifyContent:'center'}}>←</button>
          <div style={{fontFamily:'var(--ff)',fontSize:20,letterSpacing:1.5,color:'var(--txt)'}}>{jBig!=null?String(etiquetaJornada(jBig)).toUpperCase():'MIS RESULTADOS'}</div>
        </div>
        <div style={{display:'flex',padding:'4px 16px 12px'}}>
          {stat(fsU?.ptsLiga!=null?fsU.ptsLiga:tot.pts,'Puntos')}
          {stat(tot.ok+'/'+tot.dec,'Aciertos')}
          {stat(tot.pct+'%','Bating')}
        </div>
        {jBig!=null&&(
          <div style={{display:'flex',padding:'10px 16px 12px',borderTop:'1px solid var(--br)'}}>
            {stat(rH.pts,'Puntos jornada')}
            {stat(rH.ok+'/'+rH.dec,'Aciertos jornada')}
            {stat(rH.pct+'%','Bating jornada')}
          </div>
        )}
      </div>
      <div style={{flex:1,overflowY:'auto',padding:'12px 12px 110px'}}>
        {cargando&&<div style={{textAlign:'center',color:'var(--muted)',fontSize:13,padding:20}}>Cargando…</div>}
        {!cargando&&jornadas.length===0&&<div style={{textAlign:'center',color:'var(--muted)',fontSize:13,padding:20}}>Aún no tienes pronósticos en este torneo.</div>}
        {!cargando&&jBig!=null&&hoja(jBig)}
        {!cargando&&jBig==null&&jornadas.length>0&&(
          <div>
            <div style={{display:'grid',gridTemplateColumns:'repeat(3,minmax(0,1fr))',gap:8}}>
              {jornadas.map(j=>(
                <div key={j} onClick={()=>setJBig(j)} style={{cursor:'pointer',height:150,overflow:'hidden',borderRadius:10,
                  border:esMejor(j)?'2px solid #fff':'1px solid var(--br)',background:'rgba(15,15,36,.35)',backdropFilter:'blur(8px)',WebkitBackdropFilter:'blur(8px)',position:'relative'}}>
                  <div style={{width:'322.6%',transform:'scale(.31)',transformOrigin:'top left',padding:8,pointerEvents:'none'}}>{hoja(j)}</div>
                  <div style={{position:'absolute',left:0,right:0,bottom:0,padding:'4px 6px',background:'rgba(15,15,36,.75)',
                    fontSize:11,fontWeight:700,textAlign:'center',color:'var(--txt)'}}>{esMejor(j)?'★ ':''}{etiquetaJornada(j)}</div>
                </div>
              ))}
            </div>
            <div style={{fontSize:11,color:'var(--muted)',textAlign:'center',marginTop:10}}>Toca una jornada para verla en grande</div>
          </div>
        )}
      </div>
    </div>
  );
}

function EquipoDetalle({nombre,torneo,onBack}){
  const [ligaScores,setLigaScores]=useState({});
  useEffect(()=>{
    const doc='scores_'+torneo.id;
    let unsub, mounted=true;
    const cached=getCachedLive(doc);
    if(cached?.scores) setLigaScores(cached.scores);
    const trySub=()=>{
      if(!mounted) return;
      const fn=window._fbSubscribeLive;
      if(!fn){ setTimeout(trySub,800); return; }
      try{ unsub=fn(doc,data=>{ setCachedLive(doc,data); if(data?.scores) setLigaScores(data.scores); }); }catch(e){}
    };
    trySub();
    return()=>{ mounted=false; if(typeof unsub==='function') unsub(); };
  },[torneo.id]);
  const partidos=(torneo?.partidos||[])
    .filter(m=>m.home===nombre||m.away===nombre)
    .sort((a,b)=>a.isoDate<b.isoDate?-1:a.isoDate>b.isoDate?1:0);
  const tabla=calcularTablaLiga(torneo.partidos||[],ligaScores,torneo.tabla?.[0]?.teams||[]);
  const fila=tabla.find(t=>t.n===nombre)||{pj:0,g:0,e:0,p:0,gf:0,gc:0,pts:0};
  const dif=(fila.gf||0)-(fila.gc||0);
  const stats=[['PJ',fila.pj],['G',fila.g],['E',fila.e],['P',fila.p],['GF',fila.gf],['GC',fila.gc],['DIF',dif>0?'+'+dif:dif],['PTS',fila.pts]];
  return(
    <div style={{height:'100%',display:'flex',flexDirection:'column',background:'transparent'}}>
      <div style={{background:'var(--surf)',borderBottom:'1px solid var(--br)',flexShrink:0}}>
        <div style={{display:'flex',alignItems:'center',padding:'11px 16px',gap:12}}>
          <button onClick={onBack} style={{background:'rgba(255,255,255,.1)',border:'none',color:'#fff',
            width:36,height:36,borderRadius:10,cursor:'pointer',fontSize:20,flexShrink:0,
            display:'flex',alignItems:'center',justifyContent:'center',transition:'background .15s'}}
            onMouseEnter={e=>e.currentTarget.style.background='rgba(255,255,255,.18)'}
            onMouseLeave={e=>e.currentTarget.style.background='rgba(255,255,255,.1)'}>←</button>
          <TeamCrest name={nombre} size={48}/>
          <div style={{flex:1,display:'flex',justifyContent:'space-around',gap:2}}>
            {stats.map(([lb,val])=>(
              <div key={lb} style={{display:'flex',flexDirection:'column',alignItems:'center',minWidth:0}}>
                <span style={{fontSize:15,fontWeight:800,color:lb==='PTS'?'var(--gold)':'var(--txt)',lineHeight:1}}>{val}</span>
                <span style={{fontSize:9,color:'var(--muted)',marginTop:2}}>{lb}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div style={{flex:1,overflowY:'auto',paddingTop:12}}>
        {partidos.map(m=><NextCard key={m.id} m={m} score={ligaScores[m.id]||null}/>)}
      </div>
    </div>
  );
}

function MatchDetail({m,onBack}){
  const [tab,setTab]=useState('eventos');
  const [lmin,setLmin]=useState(m.min);
  const [events,setEvents]=useState(m.events||[]);
  const [loadingEv,setLoadingEv]=useState(false);

  // ── Fetch live events: goles, tarjetas, cambios ──
  useEffect(()=>{
    const fetch_ev=async()=>{
      if(!true||!m.id)return;
      setLoadingEv(true);
      const data=await afFetch(`/fixtures/events?fixture=${m.id}`);
      if(data&&data.length>0){
        const mapped=data.map(ev=>({
          min:ev.time?.elapsed||0,
          type:ev.type==='Goal'?'goal':
               ev.detail==='Yellow Card'?'yellow':
               ev.detail==='Red Card'?'red':'sub',
          team:ev.team?.name||'',
          player:ev.player?.name||'',
          assist:ev.assist?.name||null,
          detail:ev.detail||'',
          isHome:ev.team?.name===m.home,
        }));
        setEvents(mapped.sort((a,b)=>b.min-a.min));
      }
      setLoadingEv(false);
    };
    fetch_ev();
    // Refresca eventos cada 45 segundos durante el partido
    const id=setInterval(fetch_ev,45000);
    return()=>clearInterval(id);
  },[m.id]);

  useEffect(()=>{const t=setInterval(()=>setLmin(v=>Math.min(v+1,90)),30000);return()=>clearInterval(t);},[]);

  const es={
    goal:{ic:'⚽',bg:'rgba(30,198,108,.1)',col:'var(--grn)'},
    yellow:{ic:'🟨',bg:'rgba(255,204,0,.1)',col:'#FFCC00'},
    red:{ic:'🟥',bg:'rgba(200,16,46,.1)',col:'var(--red)'},
    sub:{ic:'🔄',bg:'rgba(79,142,247,.1)',col:'var(--acc)'}
  };

  function Lineup({xi,team,flip}){
    const rows={
      GK:xi.filter(p=>p.pos==='GK'),
      DEF:xi.filter(p=>['RB','CB','LB','SW'].includes(p.pos)),
      MID:xi.filter(p=>['CM','DM','CAM','RM','LM'].includes(p.pos)),
      FWD:xi.filter(p=>['FW','RW','LW','SS'].includes(p.pos)),
    };
    const order=flip?['GK','DEF','MID','FWD']:['FWD','MID','DEF','GK'];
    return(
      <div style={{background:'linear-gradient(180deg,#1d6330 0%,#0e3d1b 100%)',
        borderRadius:12,padding:'14px 8px 12px',border:'1px solid rgba(255,255,255,.1)',marginBottom:10}}>
        <div style={{display:'flex',alignItems:'center',justifyContent:'center',gap:6,
          marginBottom:10,paddingBottom:8,borderBottom:'1px dashed rgba(255,255,255,.12)'}}>
          <span style={{fontSize:16}}>{FLAGS[team]}</span>
          <span style={{fontSize:12,color:'rgba(255,255,255,.7)',fontWeight:600}}>{team}</span>
        </div>
        {order.map(row=>rows[row]?.length>0&&(
          <div key={row} style={{display:'flex',justifyContent:'space-around',marginBottom:12,flexWrap:'wrap',gap:4}}>
            {rows[row].map(p=>(
              <div key={p.n} style={{display:'flex',flexDirection:'column',alignItems:'center',gap:3,minWidth:50,maxWidth:60}}>
                <Avatar name={p.n} team={team} cards={p.c} sz={40}/>
                <span style={{fontSize:10,textAlign:'center',color:'rgba(255,255,255,.92)',fontWeight:600,
                  maxWidth:54,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>
                  {p.n.split(' ').slice(-1)[0]}
                </span>
                <span style={{fontSize:9,color:'rgba(255,255,255,.4)',background:'rgba(0,0,0,.3)',
                  padding:'1px 5px',borderRadius:4}}>{p.pos}</span>
              </div>
            ))}
          </div>
        ))}
        <div style={{display:'flex',justifyContent:'center',gap:14,marginTop:4,fontSize:11,color:'rgba(255,255,255,.45)'}}>
          <span>🟡 Amonestado</span><span>🔴 Expulsado</span>
        </div>
      </div>
    );
  }

  return(
    <div style={{height:'100%',display:'flex',flexDirection:'column',background:'var(--bg)'}}>
      {/* Header */}
      <div style={{background:'var(--surf)',borderBottom:'1px solid var(--br)',flexShrink:0}}>
        <div style={{display:'flex',alignItems:'center',padding:'11px 16px',gap:10}}>
          <button onClick={onBack} style={{background:'rgba(255,255,255,.1)',border:'none',color:'#fff',
            width:36,height:36,borderRadius:10,cursor:'pointer',fontSize:20,
            display:'flex',alignItems:'center',justifyContent:'center',transition:'background .15s'}}
            onMouseEnter={e=>e.currentTarget.style.background='rgba(255,255,255,.18)'}
            onMouseLeave={e=>e.currentTarget.style.background='rgba(255,255,255,.1)'}>←</button>
          <div style={{flex:1}}>
            <div style={{fontFamily:'var(--ff)',fontSize:18,letterSpacing:1}}>{m.home} vs {m.away}</div>
            <div style={{fontSize:11,color:'var(--muted)'}}>{m.phase} · {m.venue}</div>
          </div>
          <span className="live"><span className="ldot"/>{lmin}'</span>
        </div>
        {/* Score */}
        <div style={{display:'flex',alignItems:'center',justifyContent:'center',gap:16,padding:'4px 16px 12px'}}>
          <div style={{textAlign:'center'}}>
            <div style={{fontSize:34}}>{FLAGS[m.home]}</div>
            <div style={{fontSize:12,fontWeight:700}}>{m.home}</div>
          </div>
          <div style={{fontFamily:'var(--ff)',fontSize:58,letterSpacing:6,color:'var(--gold)',lineHeight:1,
            textShadow:'0 0 20px rgba(var(--gold-rgb),.3)'}}>{m.hs} - {m.as}</div>
          <div style={{textAlign:'center'}}>
            <div style={{fontSize:34}}>{FLAGS[m.away]}</div>
            <div style={{fontSize:12,fontWeight:700}}>{m.away}</div>
          </div>
        </div>
        {/* Tabs */}
        <div style={{display:'flex',gap:8,padding:'0 16px 12px',overflowX:'auto'}}>
          {[['eventos','⚡ Eventos'],['alineación','👥 Alineación'],['previo','💬 Pre-Partido']].map(([k,l])=>(
            <button key={k} className={`tpill ${tab===k?'on':''}`} onClick={()=>setTab(k)}>{l}</button>
          ))}
        </div>
      </div>

      {/* Content */}
      <div style={{flex:1,overflowY:'auto'}}>
        {tab==='eventos'&&(
          <div>
            {[...events].reverse().map((ev,i)=>{
              const e=es[ev.t]||{ic:'📋',bg:'rgba(255,255,255,.05)',col:'#fff'};
              return(
                <div key={i} style={{display:'flex',gap:12,padding:'13px 16px',
                  borderBottom:'1px solid rgba(255,255,255,.04)',alignItems:'flex-start',
                  animation:'slidein .25s ease'}}>
                  <div style={{width:38,height:38,borderRadius:'50%',background:e.bg,
                    display:'flex',alignItems:'center',justifyContent:'center',fontSize:18,flexShrink:0}}>{e.ic}</div>
                  <div style={{flex:1}}>
                    <div style={{display:'flex',gap:8,alignItems:'center',marginBottom:3}}>
                      <span style={{fontFamily:'var(--ff)',fontSize:20,color:e.col,lineHeight:1}}>{ev.m}'</span>
                      <span style={{fontSize:14,fontWeight:700}}>
                        {ev.t==='sub'?`${ev.pOut} → ${ev.pIn}`:ev.p}
                      </span>
                      <span style={{marginLeft:'auto',fontSize:20}}>{FLAGS[ev.side==='home'?m.home:m.away]}</span>
                    </div>
                    {ev.ast&&<div style={{fontSize:12,color:'var(--muted)',marginBottom:2}}>🎯 Asistencia: {ev.ast}</div>}
                    <div style={{fontSize:12,color:'#8A9BC9',lineHeight:1.45}}>{ev.desc}</div>
                  </div>
                </div>
              );
            })}
            {m.events.length===0&&
              <div style={{textAlign:'center',padding:'48px 24px',color:'var(--muted)',fontSize:14}}>
                ⏳ Sin eventos aún. El partido está comenzando…
              </div>}
          </div>
        )}

        {tab==='alineación'&&(
          <div style={{padding:'14px 16px'}}>
            <Lineup xi={m.homeXI} team={m.home} flip={true}/>
            <div style={{textAlign:'center',padding:'2px 0 10px',fontSize:12,
              color:'var(--muted)',fontWeight:600,letterSpacing:2}}>⚔️  VS  ⚔️</div>
            <Lineup xi={m.awayXI} team={m.away} flip={false}/>
          </div>
        )}

        {tab==='previo'&&(
          <div style={{padding:'14px 16px',display:'flex',flexDirection:'column',gap:12}}>
            <div style={{fontSize:12,color:'var(--muted)',textAlign:'center',
              padding:'8px',background:'var(--surf)',borderRadius:10,marginBottom:4}}>
              💬 Declaraciones antes del partido
            </div>
            {m.pre.map((q,i)=>(
              <div key={i} style={{background:'var(--surf)',borderRadius:12,padding:14,
                border:'1px solid var(--br)',animation:'slidein .3s ease'}}>
                <div style={{display:'flex',alignItems:'center',gap:10,marginBottom:11}}>
                  <Avatar name={q.pl} team={q.team} sz={48}/>
                  <div>
                    <div style={{fontWeight:700,fontSize:14}}>{q.pl}</div>
                    <div style={{fontSize:12,color:'var(--muted)',marginTop:2}}>
                      {FLAGS[q.team]} {q.team} · {q.tipo}
                    </div>
                  </div>
                </div>
                <div style={{fontSize:14,color:'#C8D8F0',fontStyle:'italic',lineHeight:1.6,
                  paddingLeft:12,borderLeft:'3px solid var(--gold)',background:'rgba(var(--gold-rgb),.03)',
                  padding:'10px 12px',borderRadius:'0 8px 8px 0'}}>
                  "{q.q}"
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Countdown to first match ─────────────────────
function Countdown(){
  // Primer partido del calendario (México vs Sudáfrica, id:1) — solo para el header.
  const FM=NEXT_MATCHES[0];
  // Objetivo en UTC ABSOLUTO para evitar cualquier ambigüedad de zona horaria del
  // navegador. 11 jun 2026 13:00 hora CDMX (UTC-6, sin horario de verano) = 19:00 UTC.
  // Date.UTC usa mes 0-indexed → junio = 5.
  const FIRST_MATCH=new Date(Date.UTC(2026, 5, 11, 19, 0, 0)); // 2026-06-11T19:00:00.000Z
  const [t,setT]=useState(null);
  useEffect(()=>{
    const calc=()=>{
      const diff=FIRST_MATCH-new Date();
      if(diff<=0){setT({done:true});return;}
      setT({
        d:Math.floor(diff/(864e5)),
        h:Math.floor((diff%864e5)/36e5),
        m:Math.floor((diff%36e5)/6e4),
        s:Math.floor((diff%6e4)/1e3),
        done:false
      });
    };
    calc();
    const id=setInterval(calc,1000);
    return()=>clearInterval(id);
  },[]);
  if(!t||t.done)return null;
  const pad=n=>String(n).padStart(2,'0');
  return(
    <div style={{margin:'10px 16px 14px',borderRadius:14,overflow:'hidden',
      border:'1px solid rgba(var(--gold-rgb),.25)',
      background:'linear-gradient(135deg,rgba(var(--gold-rgb),.07) 0%,rgba(var(--gold-rgb),.02) 100%)'}}>
      <div style={{padding:'12px 14px 10px',textAlign:'center'}}>
        <div style={{fontSize:10,fontWeight:700,color:'var(--muted)',letterSpacing:1.2,
          textTransform:'uppercase',marginBottom:4}}>
          ⏱️ Cuenta regresiva · Primer partido
        </div>
        <div style={{fontSize:12,color:'var(--dim)',marginBottom:12}}>
          🇲🇽 México · Estadio Azteca · 11 Jun 2026 · {FM.time} h
        </div>
        <div style={{display:'flex',justifyContent:'center',gap:8}}>
          {[['DÍAS',t.d],['HRS',t.h],['MIN',t.m],['SEG',t.s]].map(([label,val])=>(
            <div key={label} style={{textAlign:'center',flex:1,maxWidth:70,
              background:'var(--surf)',borderRadius:10,padding:'10px 4px',
              border:'1px solid rgba(var(--gold-rgb),.2)'}}>
              <div style={{fontFamily:"'Bebas Neue',sans-serif",fontSize:32,
                color:'var(--gold)',lineHeight:1}}>{pad(val)}</div>
              <div style={{fontSize:9,color:'var(--muted)',fontWeight:700,
                marginTop:4,letterSpacing:.8}}>{label}</div>
            </div>
          ))}
        </div>
        <div style={{marginTop:10,fontSize:10,color:'var(--dim)'}}>
          🏟️ También: USA vs Canadá · Jun 12 · SoFi Stadium
        </div>
      </div>
    </div>
  );
}

// ── Banner publicitario (Donner & Asociados) ──────────────
// Banner clickeable → WhatsApp. Imagen según idioma (inglés vs español).
function SponsorBanner({margin='0 0 14px'}){
  const t=useLang();
  const img = t._lang==='en' ? '/inmobiliaria_en.jpg' : '/inmobiliaria.jpg';
  const WHATSAPP='https://wa.me/523222944622?text=Hola%2C%20vi%20su%20anuncio%20en%20la%20app%20Pron%C3%B3sticos%20Futbol%202026%2C%20me%20gustaria%20informacion';
  return(
    <a href={WHATSAPP} target="_blank" rel="noopener noreferrer"
      style={{display:'block',textDecoration:'none',margin}}>
      <img src={img} alt="Donner & Asociados - Bienes raíces · 322 294 4622"
        style={{width:'100%',height:'auto',display:'block'}}/>
    </a>
  );
}

// ── Home Screen ──────────────────────────────────
// ── Mensajes por torneo e idioma (default si Firestore no tiene el doc) ──
const MARQUEE_MSGS={
  mundial2026:{
    es:'📢 ¡Bienvenido al Mundial 2026! Haz tus pronósticos y compite por el ranking.',
    en:'📢 Welcome to the 2026 World Cup! Make your predictions and compete for the ranking.',
  },
  ligamxAp2026:{
    es:'📢 ¡Apertura 2026 en marcha! Pronostica cada jornada y escala en la tabla.',
    en:'📢 Apertura 2026 is on! Predict every matchday and climb the table.',
  },
};

// ── Marquesina de comentarios (texto desde Firestore banner_<torneo> por idioma) ──
function CommentMarquee({torneo}){
  const t=useLang();
  const lang=t._lang==='en'?'en':'es';
  const [data,setData]=useState(null);
  const [dur,setDur]=useState(30);
  const textRef=useRef(null);
  const doc='banner_'+torneo.id;
  useEffect(()=>{
    let unsub, mounted=true;
    const cached=getCachedLive(doc);
    if(cached) setData(cached);
    const trySub=()=>{
      if(!mounted) return;
      const fn=window._fbSubscribeLive;
      if(!fn){ setTimeout(trySub,800); return; }
      try{
        unsub=fn(doc,d=>{ setCachedLive(doc,d); if(d) setData(d); });
      }catch(e){}
    };
    trySub();
    return()=>{ mounted=false; if(typeof unsub==='function') unsub(); };
  },[doc]);

  // Texto por defecto si Firestore aún no tiene nada
  const fromFs = data && (lang==='en' ? data.texto_en : data.texto_es);
  const fallback = (MARQUEE_MSGS[torneo.id]||{})[lang] || (MARQUEE_MSGS[torneo.id]||{}).es || '';
  const display = fromFs || fallback;

  // Velocidad constante: recalcula la duración cuando cambia el texto
  useEffect(()=>{
    if(!textRef.current) return;
    // ancho del texto + el padding-left:100% (ancho del contenedor)
    const textWidth=textRef.current.scrollWidth;
    const SPEED=40; // píxeles por segundo (más bajo = más lento). Ajustable.
    const duration=textWidth/SPEED;
    setDur(Math.max(duration,15)); // mínimo 15s para textos muy cortos
  },[display]);

  return(
    <div className="marquee-wrap" style={{margin:'0 0 14px'}}>
      <div className="marquee-text" ref={textRef}
        style={{animationDuration:dur+'s'}}>
        {display}
      </div>
    </div>
  );
}

const getMatchesForTeam = (teamName, scores) => {
  const out = [];
  for (const m of NEXT_MATCHES) {
    const sc = scores[m.id] || {};
    const home = sc.home || m.home;
    const away = sc.away || m.away;
    if (home !== teamName && away !== teamName) continue;
    const status = sc.status || ((sc.gh != null && sc.ga != null) ? 'finalizado' : 'proximo');
    if (status !== 'finalizado' || sc.gh == null || sc.ga == null) continue;
    out.push({
      id: m.id, home, away, gh: sc.gh, ga: sc.ga,
      date: m.date || '', venue: m.venue || '', city: m.city || '',
      phase: m.phase || '', isGroup: m.id <= 72,
    });
  }
  return out;
};

function TeamHistoryModal({ team, scores, onClose }) {
  if (!team) return null;
  const GOLD = '#E9C24A', GOLD2 = '#F4D97A';
  const fl = (n) => (FLAGS[n] || '🏳️');
  const all = getMatchesForTeam(team, scores || {});
  const groups = all.filter(m => m.isGroup);
  const elim = all.filter(m => !m.isGroup);
  let w=0,d=0,l=0,gf=0,gc=0;
  for (const m of all) {
    const [my,opp] = m.home===team ? [m.gh,m.ga] : [m.ga,m.gh];
    gf+=my; gc+=opp;
    if(my>opp) w++; else if(my===opp) d++; else l++;
  }
  const phaseShort = (m) => (m.phase.split('·')[0] || '').trim();
  const Row = (m,i) => {
    const [my,opp] = m.home===team ? [m.gh,m.ga] : [m.ga,m.gh];
    const oppName = m.home===team ? m.away : m.home;
    const win = my>opp, draw = my===opp;
    const col = win ? '#4ade80' : draw ? '#fbbf24' : '#f87171';
    const badge = win ? 'V' : draw ? 'E' : 'D';
    return (
      <div key={i} style={{background:'#15151b',border:'1px solid #2a2a33',borderLeft:`3px solid ${GOLD}`,borderRadius:10,padding:'12px 14px',marginBottom:10}}>
        <div style={{display:'flex',alignItems:'center',justifyContent:'space-between'}}>
          <div style={{display:'flex',alignItems:'center',gap:8}}>
            <span style={{fontSize:22}}>{fl(team)}</span>
            <span style={{color:'#e5e5e5',fontWeight:600,fontSize:15}}>{team}</span>
          </div>
          <div>
            <span style={{color:col,fontWeight:800,fontSize:17}}>{my} - {opp}</span>
            <span style={{display:'inline-block',width:20,height:20,lineHeight:'20px',textAlign:'center',borderRadius:'50%',background:col,color:'#0d0d12',fontWeight:800,fontSize:12,marginLeft:8}}>{badge}</span>
          </div>
          <div style={{display:'flex',alignItems:'center',gap:8}}>
            <span style={{color:'#e5e5e5',fontWeight:600,fontSize:15}}>{oppName}</span>
            <span style={{fontSize:22}}>{fl(oppName)}</span>
          </div>
        </div>
        <div style={{color:'#8a8a92',fontSize:12,marginTop:8,display:'flex',alignItems:'center',gap:6,flexWrap:'wrap'}}>
          <span style={{background:'#2a2410',color:GOLD2,padding:'2px 8px',borderRadius:6,fontWeight:600}}>{phaseShort(m)}</span>
          <span>{m.date}</span><span>·</span>
          <span>📍 {m.venue}{m.city?`, ${m.city}`:''}</span>
        </div>
      </div>
    );
  };
  const Section = (title, items) => items.length===0 ? null : (
    <div>
      <div style={{color:GOLD2,fontFamily:'Georgia, serif',fontSize:14,fontWeight:700,letterSpacing:1,margin:'14px 2px 8px',textTransform:'uppercase'}}>{title}</div>
      {items.map(Row)}
    </div>
  );
  return createPortal(
    <div onClick={onClose} style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.75)',zIndex:9999,display:'flex',alignItems:'center',justifyContent:'center',padding:16}}>
      <div onClick={e=>e.stopPropagation()} style={{maxWidth:440,width:'100%',maxHeight:'85vh',background:'#0d0d12',border:`1px solid ${GOLD}`,borderRadius:16,overflow:'hidden',display:'flex',flexDirection:'column',boxShadow:'0 8px 40px rgba(233,194,74,0.15)'}}>
        <div style={{background:'linear-gradient(135deg,#1a1710,#0d0d12)',padding:'18px 20px',borderBottom:'1px solid #2a2a33',display:'flex',alignItems:'center',justifyContent:'space-between'}}>
          <div style={{display:'flex',alignItems:'center',gap:12}}>
            <span style={{fontSize:38}}>{fl(team)}</span>
            <div>
              <div style={{color:'#fff',fontFamily:'Georgia, serif',fontSize:22,fontWeight:700}}>{team}</div>
              <div style={{color:'#8a8a92',fontSize:12}}>Enfrentamientos</div>
            </div>
          </div>
          <span onClick={onClose} style={{color:'#8a8a92',fontSize:24,cursor:'pointer'}}>✕</span>
        </div>
        {all.length>0 && (
          <div style={{display:'flex',justifyContent:'space-around',padding:'12px 20px',background:'#111',borderBottom:'1px solid #2a2a33'}}>
            <div style={{textAlign:'center'}}><div style={{color:GOLD2,fontSize:20,fontWeight:800}}>{w}</div><div style={{color:'#8a8a92',fontSize:10}}>GANÓ</div></div>
            <div style={{textAlign:'center'}}><div style={{color:GOLD2,fontSize:20,fontWeight:800}}>{d}</div><div style={{color:'#8a8a92',fontSize:10}}>EMPATÓ</div></div>
            <div style={{textAlign:'center'}}><div style={{color:GOLD2,fontSize:20,fontWeight:800}}>{l}</div><div style={{color:'#8a8a92',fontSize:10}}>PERDIÓ</div></div>
            <div style={{textAlign:'center'}}><div style={{color:GOLD2,fontSize:20,fontWeight:800}}>{gf}:{gc}</div><div style={{color:'#8a8a92',fontSize:10}}>GOLES</div></div>
          </div>
        )}
        <div style={{padding:'8px 16px 20px',overflowY:'auto'}}>
          {Section('Fase de Grupos',groups)}
          {Section('Eliminatorias',elim)}
          {all.length===0 && <div style={{color:'#8a8a92',textAlign:'center',padding:'30px 0'}}>Aún no hay partidos finalizados de {team}.</div>}
        </div>
      </div>
    </div>,
    document.body
  );
}
function RadialBracket({ scores }) {
  const br = buildBracketFromScores(scores || {});
  const [histTeam, setHistTeam] = useState(null);
  const W = 760, H = 1300;
  const GOLD = '#E9C24A', GOLD2 = '#F4D97A', DIM = '#7a6a3a';
  const FR = 30;
  const fl = (name) => (typeof FLAGS!=='undefined' && FLAGS[name]) || '';

  const r32S = br.r32 || [], r16S = br.r16 || [], qfS = br.qf || [], sfS = br.sf || [];

  const top = 70, gap = (H - top - 70) / 8;
  const ys8 = Array.from({length:8}, (_,i) => top + gap*(i+0.5));
  const cL_flag=64, cL_n1=175, cL_n2=262, cL_n3=340;
  const cR_flag=W-64, cR_n1=W-175, cR_n2=W-262, cR_n3=W-340;
  const cx = W/2;

  const nodes = [], lines = []; let k=0;

  const Box = (x, y, flag, active, teamName) => {
    const w=FR*1.9, h=FR*1.4, st=active?GOLD:DIM;
    const clickable = !!teamName;
    nodes.push(
      <g key={`b${k++}`} onClick={clickable?()=>setHistTeam(teamName):undefined} style={clickable?{cursor:'pointer'}:undefined}>
        <rect x={x-w/2-1.5} y={y-h/2-1.5} width={w+3} height={h+3} rx={4} fill="none" stroke={st} strokeWidth={0.8} opacity={0.85}/>
        <rect x={x-w/2} y={y-h/2} width={w} height={h} rx={3} fill="#15151b" stroke={st} strokeWidth={0.5}/>
        {flag && <text x={x} y={y+FR*0.42} textAnchor="middle" fontSize={FR*1.25}>{flag}</text>}
      </g>
    );
  };
  const elbow = (x1,y1,x2,y2,xmid,active) => {
    lines.push(<path key={`e${k++}`} d={`M ${x1} ${y1} L ${xmid} ${y1} L ${xmid} ${y2} L ${x2} ${y2}`} fill="none" stroke={active?GOLD:DIM} strokeWidth={active?1.6:1} opacity={active?0.85:0.4} strokeLinejoin="round"/>);
  };

  const buildSide = (side) => {
    const isL = side==='L';
    const base = isL?0:8;      // r32: izq 0-7 (ids 73-80), der 8-15 (ids 81-88)
    const r16base = isL?0:4;   // r16: izq 0-3 (89-92... no: 89,90,91,92 arriba), der 4-7
    const qfbase = isL?0:2;
    const flagX = isL?cL_flag:cR_flag, n1=isL?cL_n1:cR_n1, n2=isL?cL_n2:cR_n2, n3=isL?cL_n3:cR_n3;
    const off = isL?40:-40, dir = isL?1:-1, edge = isL?(FR+4):-(FR+4);

    // 16avos: home/away del slot + ganador avanza a n1
    for (let i=0;i<8;i++){
      const y=ys8[i], s=r32S[base+i]||{};
      const aWon = !s.winner || s.winner===s.home;
      const bWon = !s.winner || s.winner===s.away;
      Box(flagX, y-22, fl(s.home), aWon, s.home);
      Box(flagX, y+22, fl(s.away), bWon, s.away);
      elbow(flagX+edge, y-22, n1, y, flagX+off*0.55, !!s.winner && s.winner===s.home);
      elbow(flagX+edge, y+22, n1, y, flagX+off*0.55, !!s.winner && s.winner===s.away);
      Box(n1, y, s.winner ? (s.winnerFl||fl(s.winner)) : '', !!s.winner, s.winner);
    }
    // octavos: pares n1 -> n2. Muestra los 2 equipos del octavo (capturado o ganadores de 16avos)
    const y16 = [];
    for (let i=0;i<4;i++){
      const ya=ys8[2*i], yb=ys8[2*i+1], y=(ya+yb)/2; y16.push(y);
      const s1=r32S[base+2*i]||{}, s2=r32S[base+2*i+1]||{};
      elbow(n1, ya, n2, y, n1+off*0.9, !!s1.winner);
      elbow(n1, yb, n2, y, n1+off*0.9, !!s2.winner);
      const oct=r16S[r16base+i]||{};
      // solo el GANADOR del octavo; vacío hasta que se capture
      Box(n2, y, oct.winner ? (oct.winnerFl||fl(oct.winner)) : '', !!oct.winner, oct.winner);
    }
    // cuartos: n2 -> n3
    const yqf=[];
    for (let i=0;i<2;i++){
      const ya=y16[2*i], yb=y16[2*i+1], y=(ya+yb)/2; yqf.push(y);
      const o1=r16S[r16base+2*i]||{}, o2=r16S[r16base+2*i+1]||{};
      elbow(n2, ya, n3, y, n2+off*0.9, !!o1.winner);
      elbow(n2, yb, n3, y, n2+off*0.9, !!o2.winner);
      const q=qfS[qfbase+i]||{};
      Box(n3, y, q.winner ? (q.winnerFl||fl(q.winner)) : '', !!q.winner, q.winner);
    }
    // semis -> centro
    const ysf=(yqf[0]+yqf[1])/2;
    const q1=qfS[qfbase]||{}, q2=qfS[qfbase+1]||{};
    elbow(n3, yqf[0], cx-95*dir, ysf, n3+off*0.9, !!q1.winner);
    elbow(n3, yqf[1], cx-95*dir, ysf, n3+off*0.9, !!q2.winner);
    return ysf;
  };

  const ysfL = buildSide('L');
  const ysfR = buildSide('R');
  const cyC = (ysfL+ysfR)/2;

  lines.push(<line key="fcL" x1={cx-95} y1={ysfL} x2={cx-40} y2={cyC} stroke={DIM} strokeWidth={1} opacity={0.4}/>);
  lines.push(<line key="fcR" x1={cx+95} y1={ysfR} x2={cx+40} y2={cyC} stroke={DIM} strokeWidth={1} opacity={0.4}/>);

  return (
    <div style={{width:'100%',background:'transparent'}}>
      <div style={{textAlign:'center',padding:'16px 0 8px',fontFamily:'Georgia, serif',fontSize:26,fontWeight:700,color:GOLD2,letterSpacing:2}}>Bracket De Equipos</div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{width:'100%',display:'block',background:'transparent'}}>
        <defs>
          <filter id="tglow" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="10" result="b"/>
            <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
          <radialGradient id="tg" cx="50%" cy="45%" r="55%">
            <stop offset="0%" stopColor="#FFE08A" stopOpacity="0.55"/>
            <stop offset="60%" stopColor="#E9C24A" stopOpacity="0.15"/>
            <stop offset="100%" stopColor="#E9C24A" stopOpacity="0"/>
          </radialGradient>
        </defs>
        {lines}
        {nodes}
        <ellipse cx={cx} cy={cyC-95} rx={105} ry={130} fill="url(#tg)"/>
        <image href="/trofeo2.png" x={cx-58} y={cyC-185} width={116} height={178} preserveAspectRatio="xMidYMid meet" filter="url(#tglow)"/>
        {br.final?.winner && <text x={cx} y={cyC-195} textAnchor="middle" fontSize={26}>{br.final.winnerFl}</text>}
      </svg>
      <TeamHistoryModal team={histTeam} scores={scores} onClose={()=>setHistTeam(null)} />
    </div>
  );
}
function HomeScreen({onMatch,onGoToCal,onEquipo,onMisResultados,torneo}){
  const t=useLang();
  const [ref,setRef]=useState(false);
  const [upd,setUpd]=useState(new Date());
  // API-Football live data
  const [liveMatches,setLiveMatches]=useState(LIVE_MATCHES);
  const [apiStatus,setApiStatus]=useState(true?'connecting':'off');
  // Partido(s) en vivo MANUAL — doc Firestore live/livemanual editado por el admin
  const [liveManual,setLiveManual]=useState(null);

  // Firestore: marcadores en vivo (con cache para evitar re-leer al volver al tab)
  useEffect(()=>{
    if(torneo.formato!=='grupos+bracket') return;
    if(new Date()<new Date(Date.UTC(2026,5,11,19,0,0))) return;
    const cached=getCachedLive('matches');
    if(cached?.matches?.length){ setLiveMatches(cached.matches); setApiStatus('live'); return; }
    let unsub, mounted=true;
    const trySubscribe=()=>{
      if(!mounted) return;
      const fn=window._fbSubscribeLive;
      if(!fn){ setTimeout(trySubscribe,800); return; }
      try{
        unsub=fn('matches',data=>{
          setCachedLive('matches',data);
          if(data.matches?.length) setLiveMatches(data.matches);
          setApiStatus('live');
        });
      }catch(e){ setApiStatus('error'); }
    };
    trySubscribe();
    return()=>{ mounted=false; if(typeof unsub==='function') unsub(); };
  },[]);

  // Suscripción al partido en vivo manual (live/livemanual), mismo patrón que matches
  useEffect(()=>{
    if(torneo.formato!=='grupos+bracket')return;
    let unsub,mounted=true;
    const cached=getCachedLive('livemanual');
    if(cached) setLiveManual(cached);
    const trySub=()=>{
      if(!mounted)return;
      const fn=window._fbSubscribeLive;
      if(!fn){setTimeout(trySub,800);return;}
      try{ unsub=fn('livemanual',data=>{ setCachedLive('livemanual',data); setLiveManual(data); }); }catch(e){}
    };
    trySub();
    return()=>{ mounted=false; if(typeof unsub==='function') unsub(); };
  },[]);

  // Marcadores/estado de partidos (admin) desde live/scores → badge EN VIVO/FINALIZADO/PRÓXIMO
  const [scores,setScores]=useState({}); // { matchId: {gh, ga, status} } desde live/scores
  useEffect(()=>{
    if(torneo.formato!=='grupos+bracket')return;
    let unsub, mounted=true;
    const cached=getCachedLive('scores');
    if(cached?.scores) setScores(cached.scores);
    const trySub=()=>{
      if(!mounted) return;
      const fn=window._fbSubscribeLive;
      if(!fn){ setTimeout(trySub,800); return; }
      try{ unsub=fn('scores',data=>{ setCachedLive('scores',data); if(data?.scores) setScores(data.scores); }); }catch(e){}
    };
    trySub();
    return()=>{ mounted=false; if(typeof unsub==='function') unsub(); };
  },[]);

  // Marcadores Liga MX (admin) desde live/scores_<id> — paralelo al del Mundial
  const [ligaScores,setLigaScores]=useState({});
  const [equipoSel,setEquipoSel]=useState(null);
  useEffect(()=>{
    if(torneo.formato==='grupos+bracket')return;   // gate inverso: solo torneos no-Mundial
    const doc='scores_'+torneo.id;                  // genérico: sirve p/ Champions, etc.
    let unsub, mounted=true;
    const cached=getCachedLive(doc);
    if(cached?.scores) setLigaScores(cached.scores);
    const trySub=()=>{
      if(!mounted) return;
      const fn=window._fbSubscribeLive;
      if(!fn){ setTimeout(trySub,800); return; }
      try{ unsub=fn(doc,data=>{ setCachedLive(doc,data); if(data?.scores) setLigaScores(data.scores); }); }catch(e){}
    };
    trySub();
    return()=>{ mounted=false; if(typeof unsub==='function') unsub(); };
  },[torneo.id]);

  const doRef=useCallback(()=>{
    setRef(true);setTimeout(()=>{setRef(false);setUpd(new Date());},900);
  },[]);
  useEffect(()=>{const t=setInterval(doRef,30000);return()=>clearInterval(t);},[]);

  // Partidos en vivo manuales activos (prioridad sobre la API)
  const livMan = (liveManual?.activo && Array.isArray(liveManual.partidos)) ? liveManual.partidos : [];
  const liveCount = livMan.length;
  // Próximos partidos: solo los de HOY (hora de México); si no hay, los más cercanos
  const hoyMX = new Date().toLocaleDateString('en-CA',{timeZone:'America/Mexico_City'}); // YYYY-MM-DD
  const partidosHoy = NEXT_MATCHES.filter(m=>m.isoDate===hoyMX);
  const lista = partidosHoy.length>0 ? partidosHoy : NEXT_MATCHES.filter(m=>m.isoDate>hoyMX).slice(0,3);

  if(torneo.formato!=='grupos+bracket'){
    const ligaHoy = torneo.partidos.filter(m=>m.isoDate===hoyMX);
    const ligaLista = ligaHoy.length>0 ? ligaHoy : torneo.partidos.filter(m=>m.isoDate>=hoyMX).slice(0,6);
    return(
      <div className="scr fin">
        <div style={{background:'linear-gradient(180deg,rgba(var(--gold-rgb),.07) 0%,transparent 100%)',
          padding:'16px 16px 0',borderBottom:'1px solid rgba(255,255,255,.04)'}}>
          <div style={{display:'flex',justifyContent:'center',alignItems:'center',paddingBottom:10}}>
            <div style={{textAlign:'center'}}>
              <div style={{fontFamily:'var(--ff)',fontSize:28,letterSpacing:2,color:'var(--gold)',lineHeight:1}}>PRONOSTICOS FUTBOL</div>
              <div style={{fontSize:11,color:'var(--muted)',marginTop:2}}>{torneo.nombre}</div>
            </div>
          </div>
        </div>
        <CommentMarquee torneo={torneo}/>
        <SponsorBanner/>
        <div style={{padding:'10px 12px 16px'}}>
          {onMisResultados&&(
            <button onClick={onMisResultados} style={{position:'relative',width:'100%',height:56,marginBottom:10,padding:0,borderRadius:12,cursor:'pointer',overflow:'hidden',
              border:'2px solid var(--grn)',
              background:"linear-gradient(rgba(6,14,10,.35),rgba(6,14,10,.35)), linear-gradient(rgba(30,140,70,.12),rgba(30,140,70,.12)), url('/btn-cancha.jpg') center/cover no-repeat",
              display:'flex',alignItems:'center',justifyContent:'center'}}>
              <img src="/trofeo2.png" alt="" style={{position:'absolute',left:16,top:'50%',transform:'translateY(-50%)',height:46,width:'auto',pointerEvents:'none'}}/>
              <span style={{color:'#fff',fontSize:16,fontWeight:800,letterSpacing:1,textShadow:'0 1px 3px rgba(0,0,0,.85)'}}>MIS RESULTADOS</span>
              <span style={{position:'absolute',right:18,top:'50%',transform:'translateY(-50%)',color:'#fff',fontSize:22,fontWeight:800,textShadow:'0 1px 3px rgba(0,0,0,.85)'}}>›</span>
            </button>
          )}
          <div style={{display:'grid',gridTemplateColumns:'repeat(3,minmax(0,1fr))',gap:8}}>
            {Object.keys(ESCUDOS).sort((a,b)=>a.localeCompare(b,'es')).map(nombre=>(
              <div key={nombre} onClick={()=>onEquipo&&onEquipo(nombre)}
                style={{cursor:'pointer',background:'rgba(255,255,255,.03)',
                  border:'1px solid rgba(255,255,255,.08)',
                  borderRadius:12,padding:'12px 6px',display:'flex',flexDirection:'column',alignItems:'center',gap:7}}>
                <TeamCrest name={nombre} size={52} emojiSize={40}/>
                <span style={{fontSize:12,fontWeight:600,color:'var(--txt)',textAlign:'center',lineHeight:1.15,
                  overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',maxWidth:'100%'}}>{nombre}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }
  return(
    <div className="scr fin">
      {/* Top bar */}
      <div style={{background:'linear-gradient(180deg,rgba(var(--gold-rgb),.07) 0%,transparent 100%)',
        padding:'16px 16px 0',borderBottom:'1px solid rgba(255,255,255,.04)'}}>
        <div style={{display:'flex',justifyContent:'center',alignItems:'center',paddingBottom:10}}>
          <div style={{textAlign:'center'}}>
            <div style={{fontFamily:'var(--ff)',fontSize:28,letterSpacing:2,color:'var(--gold)',lineHeight:1}}>PRONOSTICOS FUTBOL</div>
            <div style={{fontSize:11,color:'var(--muted)',marginTop:2}}>
              🕐 Actualizado: {upd.toLocaleTimeString('es',{hour:'2-digit',minute:'2-digit'})}
            </div>
          </div>
        </div>
        {/* Live banner - solo visible cuando hay partidos en vivo (livemanual) */}
        {liveCount>0&&(
          <div style={{display:'flex',gap:8,alignItems:'center',padding:'8px 0',
            borderTop:'1px solid rgba(255,255,255,.04)'}}>
            <span className="live" style={{fontSize:11}}><span className="ldot"/>EN VIVO</span>
            <span style={{fontSize:12,color:'var(--muted)'}}>
              {liveCount} partido{liveCount!==1?'s':''} en curso
            </span>
            <span style={{marginLeft:'auto',fontSize:11,color:'var(--muted)'}}>
              🔄 Auto-refresh 30s
            </span>
          </div>
        )}
      </div>

      {/* ── COUNTDOWN when WC hasn't started ── */}
      {new Date()<new Date(Date.UTC(2026,5,11,19,0,0))&&<Countdown/>}

      {/* ── Marquesina de comentarios (siempre visible) ── */}
      <CommentMarquee torneo={torneo}/>
      <SponsorBanner/>

      {/* ── LIVE matches manuales (Firestore live/livemanual) ── */}
      {livMan.length>0&&(
        <div style={{padding:'0 16px',marginBottom:14}}>
          {livMan.map((p,i)=>(
            <div key={i} style={{background:'var(--surf)',borderRadius:14,
              border:'1px solid rgba(200,16,46,.35)',padding:'14px 16px',marginBottom:10,
              boxShadow:'0 0 14px rgba(200,16,46,.12)'}}>
              <div style={{display:'flex',alignItems:'center',gap:8,marginBottom:10}}>
                <span className="live" style={{fontSize:11}}><span className="ldot"/>EN VIVO</span>
                {p.min&&<span style={{fontSize:12,color:'var(--gold)',fontWeight:700}}>{p.min}'</span>}
                {p.venue&&<span style={{marginLeft:'auto',fontSize:10,color:'var(--muted)'}}>🏟️ {p.venue}</span>}
              </div>
              <div style={{display:'flex',alignItems:'center',justifyContent:'space-between'}}>
                <div style={{display:'flex',alignItems:'center',gap:8,flex:1}}>
                  <span style={{fontSize:26}}>{FLAGS[p.home]||'🏳️'}</span>
                  <span style={{fontSize:14,fontWeight:700}}>{p.home}</span>
                </div>
                <div style={{fontSize:24,fontWeight:800,color:'var(--gold)',padding:'0 14px'}}>
                  {p.hs??0} - {p.as??0}
                </div>
                <div style={{display:'flex',alignItems:'center',gap:8,flex:1,justifyContent:'flex-end'}}>
                  <span style={{fontSize:14,fontWeight:700}}>{p.away}</span>
                  <span style={{fontSize:26}}>{FLAGS[p.away]||'🏳️'}</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Countdown message before WC starts */}
      {new Date()<new Date(Date.UTC(2026,5,11,19,0,0))&&(
        <div style={{margin:'0 16px 14px',background:'rgba(var(--gold-rgb),.04)',
          borderRadius:14,border:'1px dashed rgba(var(--gold-rgb),.2)',padding:'14px 16px',
          textAlign:'center'}}>
          <div style={{fontSize:13,color:'var(--gold)',fontWeight:700,marginBottom:4}}>
            ⏳ {t.live_soon}
          </div>
          <div style={{fontSize:11,color:'var(--dim)',lineHeight:1.7}}>
            {t.wc_starts} <strong style={{color:'var(--txt)'}}>11 Jun 2026</strong>.
            <br/>{t.live_info}
          </div>
        </div>
      )}

      <div style={{textAlign:'center',padding:'10px 0 4px',fontFamily:'var(--ff)',fontSize:22,fontWeight:'bold',color:'#fff',letterSpacing:2,textTransform:'uppercase'}}>Eliminatorias</div>
      <RadialBracket scores={scores} />
    </div>
  );
}

// ── Calendar Screen ──────────────────────────────
function CalScreen({torneo}){
  const t=useLang();
  const [fil,setFil]=useState('todos');
  const tabsRef=useRef(null);
  const didInitDay=useRef(false);
  const [matches,setMatches]=useState(torneo.partidos);
  const [scores,setScores]=useState({}); // { matchId: {gh, ga} } desde live/scores

  // Marcadores manuales (admin) → mostrar FINALIZADO + resultado
  useEffect(()=>{
    if(torneo.formato!=='grupos+bracket') return;
    let unsub, mounted=true;
    const cached=getCachedLive('scores');
    if(cached?.scores) setScores(cached.scores);
    const trySub=()=>{
      if(!mounted) return;
      const fn=window._fbSubscribeLive;
      if(!fn){ setTimeout(trySub,800); return; }
      try{ unsub=fn('scores',data=>{ setCachedLive('scores',data); if(data?.scores) setScores(data.scores); }); }catch(e){}
    };
    trySub();
    return()=>{ mounted=false; if(typeof unsub==='function') unsub(); };
  },[torneo.id]);

  // Marcadores Liga MX (admin) desde live/scores_<id> — mismo estado `scores`
  useEffect(()=>{
    if(torneo.formato==='grupos+bracket') return;  // gate inverso: solo torneos no-Mundial
    const doc='scores_'+torneo.id;                 // genérico: sirve p/ Champions, etc.
    let unsub, mounted=true, timer;
    const cached=getCachedLive(doc);
    if(cached?.scores) setScores(cached.scores);
    const trySub=()=>{
      if(!mounted) return;
      const fn=window._fbSubscribeLive;
      if(!fn){ timer=setTimeout(trySub,800); return; }
      try{ unsub=fn(doc,data=>{ setCachedLive(doc,data); if(data?.scores) setScores(data.scores); }); }catch(e){}
    };
    trySub();
    return()=>{ mounted=false; if(timer) clearTimeout(timer); if(typeof unsub==='function') unsub(); };
  },[torneo.id]);

  // Firestore: fixtures (con cache 30min — horarios no cambian frecuentemente)
  useEffect(()=>{
    if(torneo.formato!=='grupos+bracket') return;
    const cached=getCachedLive('fixtures');
    if(cached?.fixtures?.length>0){ setMatches(cached.fixtures); return; }
    let unsub, mounted=true;
    const trySubscribe=()=>{
      if(!mounted) return;
      const fn=window._fbSubscribeLive;
      if(!fn){ setTimeout(trySubscribe,800); return; }
      try{
        unsub=fn('fixtures',data=>{
          setCachedLive('fixtures',data);
          if(data.fixtures?.length>0) setMatches(data.fixtures);
        });
      }catch(e){}
    };
    trySubscribe();
    return()=>{ mounted=false; if(typeof unsub==='function') unsub(); };
  },[torneo.id]);

  // Build dynamic date tabs from match dates
  const today=new Date();
  today.setHours(0,0,0,0);
  const todayISO=today.toISOString().slice(0,10);
  const tomorrow=new Date(today); tomorrow.setDate(tomorrow.getDate()+1);
  const tomorrowISO=tomorrow.toISOString().slice(0,10);
  const nextWeek=new Date(today); nextWeek.setDate(nextWeek.getDate()+7);

  // Get unique dates from all upcoming matches
  const allDates=[...new Set(matches.map(m=>m.isoDate))].sort();

  // Al abrir, seleccionar automáticamente el día actual (o el próximo con partidos)
  useEffect(()=>{
    if(didInitDay.current) return;
    if(allDates.length===0) return;
    didInitDay.current=true;
    if(allDates.includes(todayISO)) setFil(todayISO);
    else { const prox=allDates.find(d=>d>=todayISO); if(prox) setFil(prox); }
  },[allDates.length,todayISO]);

  // Centrar en la barra el botón del día seleccionado (scroll solo horizontal)
  useEffect(()=>{
    const cont=tabsRef.current;
    if(!cont) return;
    const el=cont.querySelector(`[data-day="${fil}"]`);
    if(!el) return;
    const cRect=cont.getBoundingClientRect();
    const eRect=el.getBoundingClientRect();
    const delta=(eRect.left-cRect.left)-(cont.clientWidth/2)+(el.clientWidth/2);
    cont.scrollBy({left:delta,behavior:'smooth'});
  },[fil,allDates.length]);

  // Filter matches by selected tab
  const filtered=matches.filter(m=>{
    if(fil==='todos')return true;
    if(fil==='hoy')return m.isoDate===todayISO;
    if(fil==='manana')return m.isoDate===tomorrowISO;
    if(fil==='semana'){
      const d=new Date(m.isoDate+'T00:00:00');
      return d>=today&&d<=nextWeek;
    }
    return m.isoDate===fil; // specific date
  });

  // Group filtered matches by date
  const byDate={};
  filtered.forEach(m=>{
    if(!byDate[m.isoDate])byDate[m.isoDate]=[];
    byDate[m.isoDate].push(m);
  });

  const fmt=iso=>{
    const d=new Date(iso+'T00:00:00');
    return d.toLocaleDateString('es',{weekday:'long',day:'numeric',month:'long'});
  };

  // Date label helper
  const dateLabel=iso=>{
    if(iso===todayISO)return'📅 '+t.today.toUpperCase();
    if(iso===tomorrowISO)return'📅 '+t.tomorrow.toUpperCase();
    return'📅 '+new Date(iso+'T00:00:00').toLocaleDateString('es',{day:'numeric',month:'short'}).toUpperCase();
  };

  return(
    <div className="scr fin">
      <div style={{padding:'18px 16px 6px'}}>
        <div style={{fontFamily:'var(--ff)',fontSize:28,letterSpacing:2}}>{t.calendar_title}</div>
        <div style={{fontSize:12,color:'var(--muted)'}}>
          {torneo.formato==='grupos+bracket'?'Pronosticos Futbol':torneo.nombre} · {matches.length} {t.matches_title.toLowerCase()}
        </div>
      </div>

      <SponsorBanner margin="2px 0 0"/>
      {/* Filter tabs */}
      <div ref={tabsRef} style={{display:'flex',gap:8,padding:'4px 16px 10px',overflowX:'auto'}}>
        {[['todos',t.all],
          ...allDates.map(d=>[d,new Date(d+'T00:00:00').toLocaleDateString('es',{day:'numeric',month:'short'})])
        ].map(([k,l])=>(
          <button key={k} data-day={k} className={`tpill ${fil===k?'on':''}`} onClick={()=>setFil(k)}>{l}</button>
        ))}
      </div>

      {/* Live matches only show during WC period (Jun 11 - Jul 19 2026) */}
      {fil==='todos'&&LIVE_MATCHES.length>0&&new Date()>=new Date(Date.UTC(2026,5,11,19,0,0))&&(
        <div>
          <div style={{padding:'4px 16px 7px',fontSize:12,fontWeight:700,
            color:'var(--muted)',letterSpacing:.8,display:'flex',alignItems:'center',gap:6}}>
            <span className="live" style={{fontSize:9}}><span className="ldot"/>{t.live_now}</span>
            {t.today_live}
          </div>
          {LIVE_MATCHES.map(m=>(
            <div key={m.id} style={{margin:'0 16px 10px',background:'var(--surf)',
              borderRadius:'var(--r)',border:'1px solid rgba(200,16,46,.2)',padding:'11px 14px'}}>
              <div style={{display:'flex',justifyContent:'space-between',alignItems:'center'}}>
                <div style={{display:'flex',alignItems:'center',gap:8}}>
                  <span style={{fontSize:20}}>{FLAGS[m.home]||'🏴'}</span>
                  <span style={{fontWeight:700,fontSize:14}}>{m.home}</span>
                </div>
                <div style={{textAlign:'center'}}>
                  <div style={{fontFamily:'var(--ff)',fontSize:26,color:'var(--gold)',letterSpacing:3}}>
                    {m.hs} - {m.as}
                  </div>
                  <span className="live" style={{fontSize:9,marginTop:2,display:'inline-flex'}}>
                    <span className="ldot"/>{m.min}'
                  </span>
                </div>
                <div style={{display:'flex',alignItems:'center',gap:8,flexDirection:'row-reverse'}}>
                  <span style={{fontSize:20}}>{FLAGS[m.away]||'🏴'}</span>
                  <span style={{fontWeight:700,fontSize:14}}>{m.away}</span>
                </div>
              </div>
              <div style={{marginTop:6,fontSize:11,color:'var(--muted)',textAlign:'center'}}>
                🏟 {m.venue} · {m.city}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Filtered upcoming matches grouped by date */}
      {Object.keys(byDate).length===0&&(
        <div style={{textAlign:'center',padding:'40px 24px',color:'var(--muted)'}}>
          <div style={{fontSize:36,marginBottom:10}}>📅</div>
          <div style={{fontSize:14,fontWeight:600,marginBottom:6}}>
            {fil==='hoy'?t.no_matches_today:
             fil==='manana'?t.no_matches_tomorrow:
             t.no_matches}
          </div>
          <div style={{fontSize:12,lineHeight:1.6}}>
            {t.wc_date}<br/>{t.wc_opening}
          </div>
        </div>
      )}
      {Object.keys(byDate).sort().map(date=>(
        <div key={date}>
          <div style={{padding:'6px 16px 7px',fontSize:11,fontWeight:700,
            color:'var(--muted)',letterSpacing:.8}}>
            {dateLabel(date)} · {fmt(date).toUpperCase()}
          </div>
          {[...byDate[date]].sort((a,b)=>(a.time||'').localeCompare(b.time||'')).map(m=><NextCard key={m.id} m={m} score={scores[m.id]}/>)}
        </div>
      ))}

      {/* Venues section */}
      {(()=>{
        const venuesDelDia = VENUES.filter(v => filtered.some(m => m.venue===v.n));
        if(venuesDelDia.length===0) return null;
        return <>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',padding:'10px 16px 8px'}}>
        <div style={{fontFamily:'var(--ff)',fontSize:22,letterSpacing:1}}>Sedes Oficiales</div>
        <span style={{fontSize:10,color:'var(--muted)'}}>Fotos reales en app desplegada</span>
      </div>
      {venuesDelDia.map(v=>(
        <div key={v.n} style={{margin:'0 16px 14px',background:'var(--surf)',
          borderRadius:14,border:'1px solid var(--br)',overflow:'hidden'}}>
          <StadiumCard v={v} height={150}/>
          <div style={{padding:'11px 14px',display:'flex',justifyContent:'space-between',alignItems:'center'}}>
            <div>
              <div style={{fontWeight:700,fontSize:14,marginBottom:2}}>{v.f} {v.n}</div>
              <div style={{fontSize:12,color:'var(--muted)'}}>{v.c} · Cap. {v.cap}</div>
            </div>
            <div style={{fontSize:10,background:
              v.phase==='Final'?'rgba(var(--gold-rgb),.15)':
              v.phase==='Semifinal'?'rgba(79,142,247,.15)':'rgba(30,198,108,.1)',
              color:v.phase==='Final'?'var(--gold)':v.phase==='Semifinal'?'var(--acc)':'var(--grn)',
              padding:'3px 10px',borderRadius:20,fontWeight:700}}>
              {v.phase}
            </div>
          </div>
        </div>
      ))}
      </>;
      })()}
    </div>
  );
}

// ── Bracket View Component ────────────────────────
function BracketSlot({slot,highlight=false}){
  const t=useLang();
  const hasTeams = slot?.home||slot?.away;
  const isWon    = !!slot?.winner;
  return(
    <div style={{background:highlight?'rgba(var(--gold-rgb),.08)':'var(--surf2)',
      borderRadius:10,border:`1px solid ${highlight?'rgba(var(--gold-rgb),.3)':'var(--br)'}`,
      padding:'8px 10px',minWidth:148,flexShrink:0,
      boxShadow:highlight?'0 0 12px rgba(var(--gold-rgb),.15)':'none'}}>
      {/* Team home */}
      <div style={{display:'flex',alignItems:'center',gap:6,marginBottom:5,
        opacity:isWon&&slot.winner!==slot.home?0.4:1}}>
        <span style={{fontSize:16,lineHeight:1}}>{FLAGS[slot?.home]||'🏳️'}</span>
        <span style={{fontSize:11,fontWeight:slot.winner===slot.home?700:500,
          color:slot.winner===slot.home?'var(--gold)':'var(--txt)',
          whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis',maxWidth:90}}>
          {slot?.home||<span style={{color:'var(--muted)',fontStyle:'italic'}}>{t.tbd}</span>}
        </span>
        {slot.gh!=null&&<span className={slot.status==='en_vivo'?'score-live':''} style={{marginLeft:'auto',fontSize:13,fontWeight:700,
          color:slot.winner===slot.home?'var(--gold)':'var(--txt)'}}>{slot.gh}</span>}
      </div>
      <div style={{height:1,background:'var(--br)',marginBottom:5}}/>
      {/* Team away */}
      <div style={{display:'flex',alignItems:'center',gap:6,
        opacity:isWon&&slot.winner!==slot.away?0.4:1}}>
        <span style={{fontSize:16,lineHeight:1}}>{FLAGS[slot?.away]||'🏳️'}</span>
        <span style={{fontSize:11,fontWeight:slot.winner===slot.away?700:500,
          color:slot.winner===slot.away?'var(--gold)':'var(--txt)',
          whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis',maxWidth:90}}>
          {slot?.away||<span style={{color:'var(--muted)',fontStyle:'italic'}}>{t.tbd}</span>}
        </span>
        {slot.ga!=null&&<span className={slot.status==='en_vivo'?'score-live':''} style={{marginLeft:'auto',fontSize:13,fontWeight:700,
          color:slot.winner===slot.away?'var(--gold)':'var(--txt)'}}>{slot.ga}</span>}
      </div>
      {/* Date/venue */}
      <div style={{marginTop:5,fontSize:9,color:'var(--muted)',whiteSpace:'nowrap',overflow:'hidden',
        textOverflow:'ellipsis'}}>
        📅 {slot.date} · {slot.venue}
      </div>
    </div>
  );
}

function BracketRound({title,slots,color='var(--acc)',icon=''}){
  const rowRef=useRef(null);
  useEffect(()=>{
    const row=rowRef.current;
    if(!row) return;
    const idx=slots.findIndex(s=>s?.status==='en_vivo');
    if(idx<0) return;                                  // sin partido en vivo en esta ronda
    const card=row.children[idx];
    if(!card) return;
    // Centrar la tarjeta en vivo dentro de su fila (scroll horizontal, sin mover la página)
    const target=card.offsetLeft-(row.clientWidth/2)+(card.clientWidth/2);
    row.scrollTo({left:Math.max(0,target),behavior:'smooth'});
  },[slots]);
  return(
    <div style={{marginBottom:20}}>
      <div style={{display:'flex',alignItems:'center',gap:8,padding:'0 16px',marginBottom:10}}>
        <div style={{width:3,height:18,borderRadius:2,background:color}}/>
        <span style={{fontFamily:'var(--ff)',fontSize:18,letterSpacing:1,color}}>{icon} {title}</span>
        <span style={{fontSize:10,color:'var(--muted)',background:'var(--surf)',
          padding:'2px 8px',borderRadius:10,border:'1px solid var(--br)'}}>
          {slots.length} {slots.length===1?'partido':'partidos'}
        </span>
      </div>
      <div ref={rowRef} style={{display:'flex',gap:10,padding:'0 16px',overflowX:'auto',paddingBottom:4}}>
        {slots.map((s,i)=>(
          <BracketSlot key={i} slot={s}
            highlight={title.includes('FINAL')&&!title.includes('3er')}/>
        ))}
      </div>
    </div>
  );
}

function BracketView({bracket}){
  const t=useLang();
  if(!bracket) return null;
  const winner = bracket.final?.winner;
  return(
    <div style={{paddingBottom:20}}>
      {winner&&(
        <div style={{margin:'0 16px 16px',background:'linear-gradient(135deg,rgba(var(--gold-rgb),.2),rgba(var(--gold-rgb),.05))',
          borderRadius:14,border:'2px solid var(--gold)',padding:'16px',textAlign:'center',
          animation:'pulse 2s infinite'}}>
          <div style={{fontSize:32,marginBottom:4}}>🏆</div>
          <div style={{fontFamily:'var(--ff)',fontSize:28,color:'var(--gold)',letterSpacing:2}}>
            CAMPEÓN DEL MUNDO
          </div>
          <div style={{fontSize:22,marginTop:4,display:'flex',alignItems:'center',
            justifyContent:'center',gap:8}}>
            <span>{bracket.final?.winnerFl||'🏳️'}</span>
            <span style={{fontWeight:700}}>{winner}</span>
          </div>
        </div>
      )}
      <BracketRound title={t.round_32}      slots={bracket.r32||[]}  color='var(--acc)'   icon='⚔️'/>
      <BracketRound title={t.round_16}      slots={bracket.r16||[]}  color='#4F8EF7'      icon='🎯'/>
      <BracketRound title={t.quarterfinals} slots={bracket.qf||[]}   color='var(--grn)'   icon='⚡'/>
      <BracketRound title={t.semifinals}    slots={bracket.sf||[]}   color='#A855F7'      icon='⭐'/>
      <BracketRound title="3er LUGAR"    slots={[bracket.tercero||{}]} color='#CD7F32' icon='🥉'/>
      <BracketRound title="🏆 GRAN FINAL" slots={[bracket.final||{}]}  color='var(--gold)' icon=''/>
    </div>
  );
}

// Deriva el bracket desde scores (admin manual). IDs contiguos 73-104.
const buildBracketFromScores=(sc)=>{
  const byId={};
  NEXT_MATCHES.filter(m=>m.id>=73).forEach(m=>{ byId[m.id]=m; });
  const slotFrom=id=>{
    const m=byId[id]||{}; const s=sc[id]||{};
    const winner=(s.status==='finalizado'&&s.gh!=null&&s.ga!=null)
      ? (s.gh>s.ga?s.home:s.ga>s.gh?s.away:null)
      : null;
    return { label:m.phase||'', date:m.date||'', venue:m.venue||'',
             home:s.home||null, away:s.away||null, winner,
             gh:s.gh!=null?s.gh:null, ga:s.ga!=null?s.ga:null, status:s.status||'proximo',
             winnerFl: winner ? (FLAGS[winner]||'🏳️') : null,
             homeFl: s.home ? (FLAGS[s.home]||'🏳️') : null,
             awayFl: s.away ? (FLAGS[s.away]||'🏳️') : null };
  };
  // Orden explícito bracket FIFA 2026: pares de 16avos que convergen a cada Octavo
  const r32Order=[75,78,73,76, 84,83,82,81, 74,77,79,80, 87,86,85,88];
  const r16Order=[90,89,93,94, 91,92,95,96];
  const qfOrder =[97,98,99,100];
  const sfOrder =[101,102];
  return {
    r32: r32Order.map(slotFrom),
    r16: r16Order.map(slotFrom),
    qf:  qfOrder.map(slotFrom),
    sf:  sfOrder.map(slotFrom),
    tercero: slotFrom(103),
    final:   slotFrom(104)
  };
};

// ── Standings Screen ─────────────────────────────
function TablaScreen({torneo}){
  const t=useLang();
  const [gi,setGi]=useState(0);
  const [groups,setGroups]=useState(GROUPS);
  const [apiLoaded,setApiLoaded]=useState(false);
  const [showName,setShowName]=useState(null); // bandera clicada → muestra nombre del equipo
  const [ligaScoresTabla,setLigaScoresTabla]=useState({});

  // ── Initial bracket — all TBD until tournament plays ──
  const mkSlot=(label,date,venue='')=>({label,date,venue,home:null,away:null,winner:null});
  const [bracket,setBracket]=useState({
    r32:[  // Ronda de 32 · Jun 28–Jul 3 · 16 partidos
      mkSlot('2°A vs 2°B',    'Jun 28','Los Ángeles · SoFi Stadium'),
      mkSlot('1°E vs Mejor3', 'Jun 28','Boston · Gillette Stadium'),
      mkSlot('1°F vs 2°C',    'Jun 29','Monterrey · BBVA'),
      mkSlot('1°I vs Mejor3', 'Jun 29','MetLife · New Jersey'),
      mkSlot('1°C vs Mejor3', 'Jun 30','Dallas · AT&T Stadium'),
      mkSlot('2°E vs 2°I',    'Jun 30','Dallas · AT&T Stadium'),
      mkSlot('1°A vs Mejor3', 'Jun 30','Azteca · CDMX'),
      mkSlot('1°L vs Mejor3', 'Jun 30','Atlanta · Mercedes-Benz'),
      mkSlot('1°D vs Mejor3', 'Jul 1', 'San Francisco · Levi Stadium'),
      mkSlot('1°G vs Mejor3', 'Jul 1', 'Seattle · Lumen Field'),
      mkSlot('2°K vs 2°L',    'Jul 1', 'Toronto · BMO Field'),
      mkSlot('1°H vs 2°J',    'Jul 2', 'Los Ángeles · SoFi Stadium'),
      mkSlot('1°B vs Mejor3', 'Jul 2', 'Vancouver · BC Place'),
      mkSlot('1°J vs 2°H',    'Jul 2', 'Miami · Hard Rock Stadium'),
      mkSlot('1°K vs Mejor3', 'Jul 3', 'Kansas City · Arrowhead'),
      mkSlot('2°D vs 2°G',    'Jul 3', 'Dallas · AT&T Stadium'),
    ],
    r16:[  // Octavos de Final · Jul 5–8 · 8 partidos
      mkSlot('G.R1 vs G.R2',  'Jul 5', 'Houston · NRG Stadium'),
      mkSlot('G.R3 vs G.R4',  'Jul 5', 'Filadelfia · Lincoln Financial'),
      mkSlot('G.R5 vs G.R6',  'Jul 6', 'Seattle · Lumen Field'),
      mkSlot('G.R7 vs G.R8',  'Jul 6', 'Azteca · Ciudad de México'),
      mkSlot('G.R9 vs G.R10', 'Jul 7', 'Vancouver · BC Place'),
      mkSlot('G.R11 vs G.R12','Jul 7', 'Atlanta · Mercedes-Benz'),
      mkSlot('G.R13 vs G.R14','Jul 8', 'Dallas · AT&T Stadium'),
      mkSlot('G.R15 vs G.R16','Jul 8', 'MetLife · New Jersey'),
    ],
    qf:[   // Cuartos de Final · Jul 10–12 · 4 partidos
      mkSlot('O.1 vs O.2',    'Jul 10','Los Ángeles · SoFi Stadium'),
      mkSlot('O.3 vs O.4',    'Jul 11','Kansas City · Arrowhead'),
      mkSlot('O.5 vs O.6',    'Jul 11','Houston · NRG Stadium'),
      mkSlot('O.7 vs O.8',    'Jul 12','MetLife · New Jersey'),
    ],
    sf:[   // Semifinales · Jul 14–15 · 2 partidos
      mkSlot('QF1 vs QF2',    'Jul 14','Dallas · AT&T Stadium'),
      mkSlot('QF3 vs QF4',    'Jul 15','Atlanta · Mercedes-Benz'),
    ],
    tercero: mkSlot('3er Lugar','Jul 18','Miami · Hard Rock Stadium'),
    final:   mkSlot('🏆 FINAL', 'Jul 19','MetLife Stadium, New Jersey'),
  });

  // Firestore: clasificación y llave (con cache para evitar re-leer al volver al tab)
  useEffect(()=>{
    if(torneo.formato!=='grupos+bracket')return;
    const cs=getCachedLive('standings'), cb=getCachedLive('bracket'), csc=getCachedLive('scores');
    if(cs?.groups?.length>0){ setGroups(cs.groups); setApiLoaded(true); }
    if(cb?.r32) setBracket(cb);
    if(csc?.scores) setBracket(buildBracketFromScores(csc.scores)); // admin manual gana siempre
    let u1,u2,u3,mounted=true;
    const trySubscribe=()=>{
      if(!mounted) return;
      const fn=window._fbSubscribeLive;
      if(!fn){ setTimeout(trySubscribe,800); return; }
      try{
        if(!cs) u1=fn('standings',data=>{
          setCachedLive('standings',data);
          if(data.groups?.length>0){ setGroups(data.groups); setApiLoaded(true); }
        });
        if(!cb) u2=fn('bracket',data=>{
          setCachedLive('bracket',data);
          if(data.r32) setBracket(data);
        });
        u3=fn('scores',data=>{
          setCachedLive('scores',data);
          if(data?.scores){ setBracket(buildBracketFromScores(data.scores)); }
        });
      }catch(e){ console.warn('standings error',e); }
    };
    trySubscribe();
    return()=>{ mounted=false; if(typeof u1==='function') u1(); if(typeof u2==='function') u2(); if(typeof u3==='function') u3(); };
  },[]);

  // Marcadores Liga MX (admin) desde live/scores_<id> — alimenta calcularTablaLiga
  useEffect(()=>{
    if(torneo.formato==='grupos+bracket') return;  // gate inverso: solo torneos no-Mundial
    const doc='scores_'+torneo.id;
    let unsub, mounted=true, timer;
    const cached=getCachedLive(doc);
    if(cached?.scores) setLigaScoresTabla(cached.scores);
    const trySub=()=>{
      if(!mounted) return;
      const fn=window._fbSubscribeLive;
      if(!fn){ timer=setTimeout(trySub,800); return; }
      try{ unsub=fn(doc,data=>{ setCachedLive(doc,data); if(data?.scores) setLigaScoresTabla(data.scores); }); }catch(e){}
    };
    trySub();
    return()=>{ mounted=false; if(timer) clearTimeout(timer); if(typeof unsub==='function') unsub(); };
  },[torneo.id]);

  const grp=groups[gi]||GROUPS[0];
  const sorted=[...grp.teams].sort((a,b)=>
    b.pts!==a.pts?b.pts-a.pts:(b.gf-b.gc)-(a.gf-a.gc)||b.gf-a.gf);
  const hdrs=['PJ','G','E','P','GF','GC','DG','PTS'];
  if(torneo.formato!=='grupos+bracket'){
    const ligaTeams=[...calcularTablaLiga(torneo.partidos||[],ligaScoresTabla,torneo.tabla?.[0]?.teams||[])].sort((a,b)=>
      b.pts!==a.pts?b.pts-a.pts:(b.gf-b.gc)-(a.gf-a.gc)||b.gf-a.gf);
    return(
      <div className="scr fin">
        <div style={{padding:'18px 16px 6px'}}>
          <div style={{fontFamily:'var(--ff)',fontSize:28,letterSpacing:2}}>{t.table_title}</div>
          <div style={{fontSize:12,color:'var(--muted)'}}>{torneo.nombre}</div>
        </div>
        <SponsorBanner margin="2px 0 0"/>
        <div style={{margin:'12px 16px 0'}}>
          <div className="glass" style={{background:'var(--surf)',borderRadius:'14px 14px 0 0',border:'1px solid var(--br)',borderBottom:'none',overflow:'hidden'}}>
            <div style={{display:'grid',gridTemplateColumns:'26px 1fr repeat(8,26px)',gap:0,padding:'9px 12px',
              fontSize:10,fontWeight:700,color:'var(--muted)',letterSpacing:.5,textTransform:'uppercase',alignItems:'center'}}>
              <div></div>
              <div>{t.team_col}</div>
              {hdrs.map(h=><div key={h} style={{textAlign:'center'}}>{h}</div>)}
            </div>
            {ligaTeams.map((tm,i)=>{
              const vals=[tm.pj,tm.g,tm.e,tm.p,tm.gf,tm.gc,tm.gf-tm.gc,tm.pts];
              const zoneBg=i<8?'rgba(30,198,108,.06)':'transparent';
              const dotBg=i<8?'rgba(30,198,108,.9)':'rgba(255,255,255,.08)';
              return(
                <div key={tm.n} style={{display:'grid',gridTemplateColumns:'26px 1fr repeat(8,26px)',gap:0,
                  padding:'10px 12px',alignItems:'center',
                  borderTop:'1px solid rgba(255,255,255,.05)',background:zoneBg}}>
                  <div style={{width:20,height:20,borderRadius:'50%',background:dotBg,
                    display:'flex',alignItems:'center',justifyContent:'center',
                    fontSize:10,fontWeight:800,color:i<8?'#000':'#fff'}}>{i+1}</div>
                  <div style={{fontSize:12,fontWeight:600,color:'var(--txt)',
                    whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis',paddingRight:6}}>{tm.n}</div>
                  {vals.map((v,vi)=><div key={vi} style={{textAlign:'center',fontSize:11,
                    fontWeight:vi===7?800:500,color:vi===7?'var(--gold)':'var(--txt)'}}>{v}</div>)}
                </div>
              );
            })}
          </div>
          <div style={{display:'flex',gap:14,justifyContent:'center',padding:'10px 8px 0',fontSize:9,color:'var(--muted)'}}>
            <span><span style={{color:'rgba(30,198,108,.9)'}}>●</span> Liguilla (1-8)</span>
          </div>
        </div>
      </div>
    );
  }
  return(
    <div className="scr fin">
      <div style={{padding:'18px 16px 6px'}}>
        <div style={{fontFamily:'var(--ff)',fontSize:28,letterSpacing:2}}>{t.table_title}</div>
        <div style={{fontSize:12,color:'var(--muted)'}}>{t.group_stage} · Pronosticos Futbol</div>
      </div>
      <SponsorBanner margin="2px 0 0"/>
      <div style={{display:'flex',gap:8,padding:'4px 16px 10px',overflowX:'auto'}}>
        {GROUPS.map((g,i)=>(
          <button key={g.name} className={`tpill ${gi===i?'on':''}`} onClick={()=>setGi(i)}>{g.name}</button>
        ))}
      </div>
      <div style={{margin:'0 16px'}}>
        <div style={{background:'var(--surf)',borderRadius:'14px 14px 0 0',border:'1px solid var(--br)',borderBottom:'none'}}>
          <div style={{display:'grid',gridTemplateColumns:'24px 30px repeat(8,1fr)',gap:0,padding:'9px 12px',
            fontSize:10,fontWeight:700,color:'var(--muted)',letterSpacing:.5,textTransform:'uppercase',alignItems:'center'}}>
            <div></div>
            <div style={{textAlign:'center'}}>🏳️</div>
            {hdrs.map(h=><div key={h} style={{textAlign:'center'}}>{h}</div>)}
          </div>
          {sorted.map((t,i)=>{
            const vals=[t.pj,t.g,t.e,t.p,t.gf,t.gc,t.gf-t.gc,t.pts];
            return(
              <div key={t.n} style={{display:'grid',gridTemplateColumns:'24px 30px repeat(8,1fr)',gap:0,
                padding:'10px 12px',alignItems:'center',
                borderTop:'1px solid rgba(255,255,255,.05)',
                background:i===0?'rgba(var(--gold-rgb),.04)':i===1?'rgba(30,198,108,.03)':'transparent',
                transition:'background .15s'}}>
                {/* Posición */}
                <div style={{width:20,height:20,borderRadius:'50%',
                  background:i===0?'var(--gold)':i===1?'rgba(var(--gold-rgb),.22)':'rgba(255,255,255,.08)',
                  display:'flex',alignItems:'center',justifyContent:'center',
                  fontSize:10,fontWeight:800,color:i===0?'#000':'#fff'}}>{i+1}</div>
                {/* Solo bandera — clic muestra el nombre */}
                <div style={{textAlign:'center',cursor:'pointer'}}
                  onClick={()=>setShowName(showName===t.n?null:t.n)}>
                  <span style={{fontSize:18}}>{FLAGS[t.n]||'🏳️'}</span>
                </div>
                {/* Columnas de datos — todas alineadas */}
                {vals.map((v,vi)=>(
                  <div key={vi} style={{textAlign:'center',fontSize:12,
                    fontWeight:vi===7?800:400,
                    color:vi===7?'var(--gold)':vi===6&&v>0?'var(--grn)':vi===6&&v<0?'var(--red)':'var(--txt)'}}>
                    {vi===6&&v>0?'+'+v:v}
                  </div>
                ))}
              </div>
            );
          })}
          {/* Nombre del equipo al hacer clic en su bandera */}
          {showName&&(
            <div style={{padding:'8px 14px',borderTop:'1px solid rgba(255,255,255,.05)',
              background:'rgba(var(--gold-rgb),.06)',fontSize:12,color:'var(--gold)',fontWeight:600,
              display:'flex',alignItems:'center',gap:8}}>
              <span style={{fontSize:18}}>{FLAGS[showName]||'🏳️'}</span>
              <span>{showName}</span>
            </div>
          )}
        </div>
        <div className="glass" style={{background:'var(--surf)',borderRadius:'0 0 14px 14px',border:'1px solid var(--br)',
          borderTop:'none',padding:'9px 14px'}}>
          <div style={{display:'flex',gap:16,fontSize:12,color:'var(--muted)',flexWrap:'wrap'}}>
            <span><span style={{color:'var(--gold)'}}>■</span> 1° {t.leader}</span>
            <span><span style={{color:'var(--grn)'}}>■</span> 2° {t.advancing}</span>
            <span>{t.top_2_qualify}</span>
          </div>
        </div>
      </div>

      {/* ── Stats dinámicas del grupo seleccionado ── */}
      {sorted[0]?.pj>0 ? (()=>{
        const leader  = sorted[0];
        const topScor = [...sorted].sort((a,b)=>b.gf-a.gf)[0];
        const bestDef = [...sorted].sort((a,b)=>a.gc-b.gc)[0];
        return(
          <div style={{display:'flex',gap:10,padding:'14px 16px',overflowX:'auto'}}>
            {[
              {l:t.top_goals,    v:`${FLAGS[topScor.n]||'🏴'} ${topScor.n} · ${topScor.gf}`, ic:'⚽'},
              {l:t.best_defense, v:`${FLAGS[bestDef.n]||'🏴'} ${bestDef.n} · ${bestDef.gc} GC`,ic:'🛡️'},
              {l:t.leader+' '+grp.name, v:`${FLAGS[leader.n]||'🏴'} ${leader.n} · ${leader.pts} pts`,ic:'🥇'},
            ].map(s=>(
              <div key={s.l} style={{flexShrink:0,background:'var(--surf)',borderRadius:12,
                padding:'10px 14px',border:'1px solid var(--br)',minWidth:130}}>
                <div style={{fontSize:18,marginBottom:4}}>{s.ic}</div>
                <div style={{fontSize:11,color:'var(--muted)',marginBottom:2}}>{s.l}</div>
                <div style={{fontSize:12,fontWeight:700}}>{s.v}</div>
              </div>
            ))}
          </div>
        );
      })() : (
        <div style={{padding:'8px 16px 14px'}}>
          <div style={{background:'var(--surf)',borderRadius:12,padding:'12px 16px',
            border:'1px dashed var(--br)',textAlign:'center',fontSize:12,color:'var(--muted)'}}>
            📊 Las estadísticas del {grp.name} aparecerán cuando inicien los partidos
          </div>
        </div>
      )}

      {/* ════════════════════════════════════════════════════
          LLAVE ELIMINATORIA — no cambia al cambiar de grupo
          ════════════════════════════════════════════════════ */}
      <div style={{padding:'16px 16px 6px'}}>
        <div style={{fontFamily:'var(--ff)',fontSize:24,letterSpacing:2}}>LLAVE ELIMINATORIA</div>
        <div style={{fontSize:11,color:'var(--muted)',marginBottom:12}}>
          Pronosticos Futbol · Las banderas aparecen automáticamente conforme avanza el torneo
        </div>
      </div>
      <BracketView bracket={bracket}/>
    </div>
  );
}

// ── Scorers Screen ───────────────────────────────
function GolesScreen({torneo}){
  const t=useLang();
  const [sel,setSel]=useState(null);
  const [scorers,setScorers]=useState(SCORERS);

  useEffect(()=>{
    if(torneo.formato!=='grupos+bracket')return;
    const cached=getCachedLive('scorers');
    if(cached?.list?.length){
      setScorers(prev=>cached.list.map(s=>({...(prev.find(p=>p.n===s.n)||{}),...s})));
      return;
    }
    let unsub, mounted=true;
    const trySubscribe=()=>{
      if(!mounted) return;
      const fn=window._fbSubscribeLive;
      if(!fn){ setTimeout(trySubscribe,800); return; }
      try{
        unsub=fn('scorers',data=>{
          setCachedLive('scorers',data);
          if(data.list?.length) setScorers(prev=>data.list.map(s=>({...(prev.find(p=>p.n===s.n)||{}),...s})));
        });
      }catch(e){}
    };
    trySubscribe();
    return()=>{ mounted=false; if(typeof unsub==='function') unsub(); };
  },[]);

  // Ordenar por goles; si todos tienen 0, mantener orden original
  const anyGoals=scorers.some(p=>p.g>0);
  const sorted=anyGoals
    ? [...scorers].sort((a,b)=>b.g-a.g||b.a-a.a)
    : scorers;

  const selPlayer=sel?sorted.find(p=>p.n===sel):null;
  const rankColors={1:'#F0A500',2:'#C0C0C0',3:'#CD7F32'};
  const medal={1:'🥇',2:'🥈',3:'🥉'};

  const top3=sorted.slice(0,3);
  const rest=sorted.slice(3);
  // El podio (3 posiciones) se muestra SIEMPRE; cada posición se llena solo con un
  // goleador real (g>0) y si no, muestra un placeholder "Por definir".
  // La lista muestra a TODOS los jugadores del 4º en adelante (incluidos los de 0 goles);
  // conforme anoten, 'sorted' los reordena por goles y pueden subir al podio.
  const listPlayers=rest;

  // ── Lugar del podio (top 3) — se renderiza siempre; placeholder si la posición está vacía ──
  const PodiumSpot=({p,rank})=>{
    const col=rankColors[rank];
    const pedestalH=rank===1?92:rank===2?68:52;
    const avatarSz=rank===1?80:66;
    const flagSz=rank===1?52:44;
    const filled=!!(p&&p.g>0);            // posición ocupada solo por un goleador real
    const active=filled&&sel===p.n;
    return(
      <div onClick={filled?()=>setSel(active?null:p.n):undefined}
        style={{flex:1,minWidth:0,display:'flex',flexDirection:'column',
          alignItems:'center',justifyContent:'flex-end',
          cursor:filled?'pointer':'default'}}>
        {/* Medalla — siempre visible para ver el estrado completo */}
        <div style={{fontSize:rank===1?28:22,lineHeight:1,marginBottom:3,
          filter:'drop-shadow(0 2px 5px rgba(0,0,0,.45))',opacity:filled?1:.5}}>
          {medal[rank]}
        </div>
        {/* Avatar / bandera (placeholder gris si la posición está vacía) */}
        <div style={{width:avatarSz,height:avatarSz,borderRadius:'50%',
          border:`3px solid ${active?'var(--gold)':filled?col:'var(--br)'}`,
          boxShadow:active?`0 0 18px ${col}aa`:filled?`0 5px 14px rgba(0,0,0,.35)`:'none',
          background:filled?'var(--surf2)':'rgba(255,255,255,.03)',
          display:'flex',alignItems:'center',justifyContent:'center',
          overflow:'hidden',flexShrink:0,
          transition:'border-color .15s,box-shadow .15s'}}>
          <span style={{fontSize:filled?flagSz:Math.round(flagSz*.7),lineHeight:1,
            filter:'drop-shadow(0 3px 6px rgba(0,0,0,.4))',
            color:'var(--muted)',opacity:filled?1:.55}}>
            {filled?(FLAGS[p.team]||'🏳'):'—'}
          </span>
        </div>
        {/* Nombre / "Por definir" */}
        <div style={{fontSize:rank===1?13:11,fontWeight:700,marginTop:7,
          color:active?'var(--gold)':filled?'var(--txt)':'var(--muted)',textAlign:'center',
          maxWidth:'100%',whiteSpace:'nowrap',overflow:'hidden',
          textOverflow:'ellipsis',padding:'0 2px',fontStyle:filled?'normal':'italic'}}>
          {filled?p.n.split(' ').slice(-1)[0]:'Por definir'}
        </div>
        {/* Goles */}
        <div style={{display:'flex',alignItems:'baseline',gap:3,marginTop:2,marginBottom:7}}>
          <span style={{fontFamily:'var(--ff)',fontSize:rank===1?20:16,
            color:filled?col:'var(--muted)',lineHeight:1}}>
            {filled?p.g:0}
          </span>
          <span style={{fontSize:10,color:'var(--muted)'}}>⚽</span>
        </div>
        {/* Pedestal — color de la posición siempre, atenuado si está vacío */}
        <div style={{width:'100%',height:pedestalH,
          background:`linear-gradient(180deg,${col}${filled?'3a':'1c'},${col}${filled?'10':'08'})`,
          border:`1px solid ${col}${filled?'55':'30'}`,borderBottom:'none',
          borderRadius:'10px 10px 0 0',display:'flex',
          alignItems:'flex-start',justifyContent:'center',paddingTop:9}}>
          <span style={{fontFamily:'var(--ff)',fontSize:rank===1?32:24,
            color:col,opacity:filled?.92:.5,textShadow:`0 2px 10px ${col}66`}}>
            {rank}
          </span>
        </div>
      </div>
    );
  };

  // ── Renglón de la lista (4º en adelante) ──
  const ListRow=({p,rank})=>{
    const active=sel===p.n;
    return(
      <div onClick={()=>setSel(active?null:p.n)}
        style={{display:'flex',alignItems:'center',gap:12,
          background:active?'rgba(var(--gold-rgb),.08)':'var(--surf)',
          border:`1px solid ${active?'var(--gold)':'var(--br)'}`,
          borderRadius:12,padding:'10px 14px',cursor:'pointer',
          transition:'background .15s,border-color .15s'}}>
        {/* Posición */}
        <div style={{fontFamily:'var(--ff)',fontSize:15,color:'var(--muted)',
          minWidth:22,textAlign:'center',flexShrink:0}}>{rank}</div>
        {/* Bandera */}
        <span style={{fontSize:30,lineHeight:1,flexShrink:0,
          filter:'drop-shadow(0 2px 4px rgba(0,0,0,.3))'}}>
          {FLAGS[p.team]||'🏳'}
        </span>
        {/* Nombre + equipo */}
        <div style={{flex:1,minWidth:0}}>
          <div style={{fontSize:14,fontWeight:700,
            color:active?'var(--gold)':'var(--txt)',
            whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>
            {p.n}
          </div>
          <div style={{fontSize:10,color:'var(--muted)',marginTop:1}}>{p.team}</div>
        </div>
        {/* Goles */}
        <div style={{display:'flex',alignItems:'baseline',gap:3,flexShrink:0}}>
          <span style={{fontFamily:'var(--ff)',fontSize:18,
            color:p.g>0?'var(--gold)':'var(--muted)'}}>{p.g}</span>
          <span style={{fontSize:11,color:'var(--muted)'}}>⚽</span>
        </div>
      </div>
    );
  };

  if(torneo.formato!=='grupos+bracket'){
    return(
      <div className="scr fin">
        <div style={{padding:'18px 16px 10px'}}>
          <div style={{fontFamily:'var(--ff)',fontSize:28,letterSpacing:2}}>{t.goals_title||'GOLEADORES'}</div>
          <div style={{fontSize:12,color:'var(--muted)'}}>
            {t.golden_boot||'Candidatos a la Bota de Oro del torneo 2026'}
          </div>
        </div>
        <SponsorBanner margin="0"/>
        <div style={{padding:'48px 24px',textAlign:'center'}}>
          <div style={{fontSize:44,marginBottom:12,opacity:.5}}>⚽</div>
          <div style={{fontSize:15,fontWeight:700,color:'var(--txt)',marginBottom:6}}>
            {t.scorers_soon||'Goleadores próximamente'}
          </div>
          <div style={{fontSize:12,color:'var(--muted)',maxWidth:280,margin:'0 auto',lineHeight:1.5}}>
            {t.scorers_soon_desc||'La tabla de goleadores estará disponible en una fase posterior del torneo.'}
          </div>
        </div>
      </div>
    );
  }
  return(
    <div className="scr fin">
      {/* Header */}
      <div style={{padding:'18px 16px 10px'}}>
        <div style={{fontFamily:'var(--ff)',fontSize:28,letterSpacing:2}}>{t.goals_title||'GOLEADORES'}</div>
        <div style={{fontSize:12,color:'var(--muted)'}}>
          {t.golden_boot||'Candidatos a la Bota de Oro del torneo 2026'}
        </div>
      </div>

      <SponsorBanner margin="0"/>

      <div style={{padding:'0 12px 24px'}}>
        {!anyGoals&&(
          <div style={{fontSize:11,color:'var(--muted)',textAlign:'center',
            marginBottom:12,padding:'8px',background:'rgba(var(--gold-rgb),.05)',
            borderRadius:8,border:'1px solid rgba(var(--gold-rgb),.12)'}}>
            ⏳ El ranking se actualizará conforme anoten goles
          </div>
        )}

        {/* ── PODIO — siempre visible (2º izq · 1º centro · 3º der); placeholder si falta jugador ── */}
        <div style={{display:'flex',alignItems:'flex-end',gap:8,
          padding:'8px 4px 0',marginBottom:18}}>
          <PodiumSpot p={top3[1]} rank={2}/>
          <PodiumSpot p={top3[0]} rank={1}/>
          <PodiumSpot p={top3[2]} rank={3}/>
        </div>

        {/* ── LISTA — todos los jugadores del 4º en adelante (incl. 0 goles) ── */}
        {listPlayers.length>0&&(
          <>
            <div style={{display:'flex',flexDirection:'column',gap:8}}>
              {listPlayers.map((p,i)=>(
                <ListRow key={p.n} p={p} rank={i+4}/>
              ))}
            </div>
          </>
        )}
      </div>

      {/* ── MODAL BIO — siempre visible en pantalla ── */}
      {selPlayer&&(
        <div
          onClick={()=>setSel(null)}
          style={{position:'fixed',inset:0,zIndex:100,
            background:'rgba(0,0,0,.65)',backdropFilter:'blur(4px)',
            display:'flex',alignItems:'flex-end',justifyContent:'center',
            padding:'0 0 80px'}}>
          <div
            onClick={e=>e.stopPropagation()}
            style={{width:'min(360px,92vw)',background:'var(--surf)',
              borderRadius:'16px 16px 12px 12px',border:'1px solid var(--br)',
              overflow:'hidden',boxShadow:'0 -8px 40px rgba(0,0,0,.6)'}}>
            {/* Header bio */}
            <div style={{padding:'14px 16px 12px',background:'rgba(var(--gold-rgb),.07)',
              borderBottom:'1px solid var(--br)',display:'flex',alignItems:'center',gap:10}}>
              <span style={{fontSize:40,lineHeight:1}}>{FLAGS[selPlayer.team]||'🏳️'}</span>
              <div style={{flex:1}}>
                <div style={{fontFamily:'var(--ff)',fontSize:18,color:'var(--gold)',letterSpacing:1}}>
                  {selPlayer.n}
                </div>
                <div style={{fontSize:11,color:'var(--muted)',marginTop:2}}>
                  {selPlayer.team} · {selPlayer.g>0?`${selPlayer.g}⚽`:'Sin goles aún'}
                </div>
              </div>
              <button onClick={()=>setSel(null)}
                style={{background:'rgba(255,255,255,.1)',border:'none',color:'var(--txt)',
                  borderRadius:8,width:32,height:32,cursor:'pointer',fontSize:16,
                  display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>
                ✕
              </button>
            </div>
            {/* Texto bio */}
            <div style={{padding:'14px 16px',fontSize:13,color:'var(--txt)',
              lineHeight:1.7,maxHeight:'40vh',overflowY:'auto'}}>
              {selPlayer.bio}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


function AdminDialog({dlg,onClose}){
  const [val,setVal]=useState(dlg.defVal||'');
  const [err,setErr]=useState('');
  const [busy,setBusy]=useState(false);

  if(dlg.type==='confirm'){
    return(
      <div style={{position:'fixed',inset:0,zIndex:200,background:'rgba(0,0,0,.72)',
        backdropFilter:'blur(4px)',display:'flex',alignItems:'center',justifyContent:'center',padding:'0 24px'}}
        onClick={onClose}>
        <div onClick={e=>e.stopPropagation()}
          style={{width:'min(360px,94vw)',background:'var(--surf)',borderRadius:16,
            border:'1px solid var(--br)',padding:'24px',boxShadow:'0 8px 40px rgba(0,0,0,.6)'}}>
          <div style={{fontFamily:'var(--ff)',fontSize:15,letterSpacing:1,color:'var(--gold)',
            marginBottom:10,textAlign:'center'}}>{dlg.title}</div>
          <div style={{fontSize:13,color:'var(--dim)',lineHeight:1.6,marginBottom:20,
            textAlign:'center'}}>{dlg.msg}</div>
          <div style={{display:'flex',gap:10}}>
            <button onClick={onClose}
              style={{flex:1,background:'rgba(255,255,255,.07)',border:'1px solid var(--br)',
                color:'var(--txt)',borderRadius:10,padding:12,fontSize:13,
                fontWeight:600,cursor:'pointer',fontFamily:'var(--fb)'}}>Cancelar</button>
            <button onClick={async()=>{setBusy(true);await dlg.onOk();setBusy(false);}}
              disabled={busy}
              style={{flex:1,background:'var(--red)',border:'none',
                color:'#fff',borderRadius:10,padding:12,fontSize:13,
                fontWeight:700,cursor:'pointer',fontFamily:'var(--fb)'}}>
              {busy?'…':'Confirmar'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if(dlg.type==='input'){
    const handleOk=async()=>{
      const n=parseInt(val,10);
      if(isNaN(n)||n<1||n>99999){setErr('Ingresa un número entre 1 y 99,999.');return;}
      setErr('');setBusy(true);
      await dlg.onOk(n);
      setBusy(false);
    };
    return(
      <div style={{position:'fixed',inset:0,zIndex:200,background:'rgba(0,0,0,.72)',
        backdropFilter:'blur(4px)',display:'flex',alignItems:'center',justifyContent:'center',padding:'0 24px'}}
        onClick={onClose}>
        <div onClick={e=>e.stopPropagation()}
          style={{width:'min(360px,94vw)',background:'var(--surf)',borderRadius:16,
            border:'1px solid var(--br)',padding:'24px',boxShadow:'0 8px 40px rgba(0,0,0,.6)'}}>
          <div style={{fontFamily:'var(--ff)',fontSize:15,letterSpacing:1,color:'var(--gold)',
            marginBottom:16,textAlign:'center'}}>{dlg.title}</div>
          <div style={{fontSize:11,color:'var(--muted)',marginBottom:5}}>Cantidad de monedas (1 – 99,999)</div>
          <input value={val} onChange={e=>{setVal(e.target.value);setErr('');}}
            onKeyDown={e=>e.key==='Enter'&&handleOk()}
            type="number" min="1" max="99999"
            autoFocus
            style={{width:'100%',background:'var(--bg)',
              border:`1px solid ${err?'rgba(200,16,46,.6)':'var(--br)'}`,
              color:'var(--txt)',borderRadius:9,padding:'10px 12px',fontSize:15,
              fontFamily:'var(--fb)',boxSizing:'border-box',outline:'none',
              marginBottom:err?4:14}}/>
          {err&&<div style={{fontSize:11,color:'#FC8181',marginBottom:12}}>{err}</div>}
          <div style={{display:'flex',gap:10}}>
            <button onClick={onClose}
              style={{flex:1,background:'rgba(255,255,255,.07)',border:'1px solid var(--br)',
                color:'var(--txt)',borderRadius:10,padding:12,fontSize:13,
                fontWeight:600,cursor:'pointer',fontFamily:'var(--fb)'}}>Cancelar</button>
            <button onClick={handleOk} disabled={busy}
              style={{flex:1,background:'rgba(var(--gold-rgb),.15)',border:'1px solid rgba(var(--gold-rgb),.4)',
                color:'var(--gold)',borderRadius:10,padding:12,fontSize:13,
                fontWeight:700,cursor:'pointer',fontFamily:'var(--fb)'}}>
              {busy?'…':'🎁 Regalar'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return null;
}

// Deriva el número de jornada desde el campo `phase` (ej: 'Apertura · J3' → 3).
const jornadaDe=m=>{ const mt=(m.phase||'').match(/J(\d+)/); return mt?Number(mt[1]):0; };
const etiquetaJornada=j=>({18:'4tos Ida',19:'4tos Vta',20:'Semis Ida',21:'Semis Vta',22:'Final Ida',23:'Final Vta'})[j]||('J'+j);
const JORNADAS_VUELTA=new Set([19,21,23]);   // Cuartos/Semis/Final de vuelta: pick "¿Quién avanza?"
const esPorDefinir=m=>/°/.test(m.home||'')||/°/.test(m.away||'');   // placeholder de Liguilla ('1° lugar'): no se puede apostar

// ═══════════════════════════════════════════════════════════════
// PANTALLA ADMIN — RESULTADOS (Tabla · Goles · Puntos)
// Solo visible para admin. Mete marcadores y goleadores, y calcula puntos.
// ═══════════════════════════════════════════════════════════════
function AdminResultados({onClose}){
  const [adminKey,setAdminKey]=useState(()=>{ try{return localStorage.getItem('wc2026_admin_key')||'';}catch{return '';} });
  const [keyGuardada,setKeyGuardada]=useState(()=>{ try{return !!localStorage.getItem('wc2026_admin_key');}catch{return false;} });
  const [keyMsg,setKeyMsg]=useState('');
  const [sec,setSec]=useState('tabla'); // tabla | goles | puntos | llave
  const [grupo,setGrupo]=useState('ligamx'); // mundial | ligamx
  // ── Captura Liga MX (torneo no-Mundial) ──
  const [ligaAdmin,setLigaAdmin]=useState({});     // { matchId:{gh,ga,status} }
  const [jornadaSel,setJornadaSel]=useState(1);
  useEffect(()=>{
    fetch('/api/live/scores_ligamxAp2026')
      .then(r=>r.json())
      .then(d=>{ if(d?.scores) setLigaAdmin(d.scores); })
      .catch(()=>{});
  },[]);
  const guardarLigaMX=async()=>{
    const okNum=v=>v!==''&&v!=null&&!isNaN(Number(v));
    const limpio={};
    Object.entries(ligaAdmin).forEach(([id,s])=>{
      limpio[id]={...s,gh:okNum(s?.gh)?Number(s.gh):'',ga:okNum(s?.ga)?Number(s.ga):''};
    });
    const d=await post('/api/admin/scores-torneo',{torneoId:'ligamxAp2026',scores:limpio});
    if(d?.ok) setMsg(`✅ Liga MX guardada (${d.count} partidos)`);
  };
  const [busy,setBusy]=useState(false);
  const [msg,setMsg]=useState('');

  // Partidos jugables (los que tienen equipos definidos), de NEXT_MATCHES
  const playable=[...NEXT_MATCHES].filter(m=>m.home!=='Por definir'&&m.away!=='Por definir');
  // Marcadores: { matchId: {gh, ga} }
  const [scores,setScores]=useState(()=>{ try{return JSON.parse(localStorage.getItem('wc2026_admin_scores')||'{}');}catch{return {};} });
  // Goleadores: lista editable [{n, team, g}]
  const [scorers,setScorers]=useState(()=>{ try{return JSON.parse(localStorage.getItem('wc2026_admin_scorers')||'[]');}catch{return [];} });

  // Al escribir solo actualiza el estado (no guarda todavía)
  const saveKey=k=>{ setAdminKey(k); setKeyGuardada(false); };
  // Botón "Guardar clave": persiste en localStorage (sobrevive cierres de app)
  const guardarKey=()=>{
    try{
      localStorage.setItem('wc2026_admin_key',adminKey||'');
      setKeyGuardada(true);
      setKeyMsg('✅ Clave guardada');
      setTimeout(()=>setKeyMsg(''),2500);
    }catch{ setKeyMsg('❌ No se pudo guardar'); }
  };
  // Botón "Cambiar": borra la clave guardada para escribir otra
  const cambiarKey=()=>{
    try{ localStorage.removeItem('wc2026_admin_key'); }catch{}
    setAdminKey(''); setKeyGuardada(false); setKeyMsg('');
  };
  const persistScores=s=>{ setScores(s); try{localStorage.setItem('wc2026_admin_scores',JSON.stringify(s));}catch{} };
  const persistScorers=s=>{ setScorers(s); try{localStorage.setItem('wc2026_admin_scorers',JSON.stringify(s));}catch{} };

  // Al abrir el panel, SIEMPRE sincronizar goleadores desde el servidor (fuente de verdad)
  useEffect(()=>{
    fetch('/api/live/scorers')
      .then(r=>r.json())
      .then(d=>{ if(Array.isArray(d?.list) && d.list.length) persistScorers(d.list); })
      .catch(()=>{});
  },[]);

  const grupoDe=m=>{ const mt=(m.phase||'').match(/Grupo ([A-L])/); return mt?('Grupo '+mt[1]):null; };

  // groupsDef desde GROUPS: { "Grupo A":["México",...] }
  const groupsDef=()=>{ const o={}; GROUPS.forEach(g=>{ o[g.name]=g.teams.map(t=>t.n); }); return o; };

  const post=async(path,body)=>{
    setBusy(true); setMsg('');
    try{
      const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({key:adminKey,...body})});
      const d=await r.json();
      if(!r.ok){ setMsg('❌ '+(d.error||'Error '+r.status)); return null; }
      return d;
    }catch(e){ setMsg('❌ '+e.message); return null; }
    finally{ setBusy(false); }
  };

  // ── Acción: actualizar TABLA ──
  const updateTabla=async()=>{
    // Partidos de grupos (playable) + eliminatorias (id>=73) con equipos desde scores
    const grupos=playable.map(m=>{
      const s=scores[m.id];
      return { match_id:m.id, group:grupoDe(m), home:m.home, away:m.away,
               gh:s&&s.gh!==''&&s.gh!=null?Number(s.gh):null, ga:s&&s.ga!==''&&s.ga!=null?Number(s.ga):null,
               status: scores[m.id]?.status || 'proximo' };
    });
    const elim=NEXT_MATCHES.filter(m=>m.id>=73).map(m=>{
      const s=scores[m.id]||{};
      return { match_id:m.id, group:null, home:s.home||null, away:s.away||null,
               gh:s.gh!=null&&s.gh!==''?Number(s.gh):null, ga:s.ga!=null&&s.ga!==''?Number(s.ga):null,
               status: s.status || 'proximo', forma: s.forma || null };
    });
    const d=await post('/api/admin/tabla',{matches:[...grupos,...elim],groupsDef:groupsDef()});
    if(d?.ok) setMsg('✅ Tabla actualizada');
  };

  // ── Acción: actualizar GOLES ──
  const updateGoles=async()=>{
    const clean=scorers.filter(s=>s.n&&s.n.trim());
    const d=await post('/api/admin/goles',{scorers:clean});
    if(d?.ok) setMsg(`✅ Goles actualizados (${d.count} jugadores)`);
  };

  // ── Acción: calcular PUNTOS ──
  // Construye results { betId: seleccionGanadora } desde los marcadores.
  const [ranking,setRanking]=useState(null);
  const [rankingLiga,setRankingLiga]=useState(null);
  const calcPuntosLiga=async()=>{
    const d=await post('/api/admin/puntos-liga',{torneoId:'ligamxAp2026'});
    if(d?.ok){
      setRankingLiga(d.ranking||[]);
      setMsg(`✅ Puntos Liga MX actualizados: ${d.escritos} usuarios, ${d.miembrosActualizados} miembros`);
    }
  };
  const buildResults=()=>{
    const res={};
    playable.forEach(m=>{
      const s=scores[m.id];
      if(!s||s.gh===''||s.ga===''||s.gh==null||s.ga==null) return;
      const gh=Number(s.gh), ga=Number(s.ga);
      // 1X2: "1" local, "X" empate, "2" visitante
      res[`m${m.id}-1x2`]= gh>ga?'1':(gh<ga?'2':'X');
      // BTTS: "si" si ambos anotaron, "no" si no
      res[`m${m.id}-btts`]= (gh>0&&ga>0)?'si':'no';
    });
    return res;
  };
  const calcPuntos=async(dryRun)=>{
    const results=buildResults();
    if(Object.keys(results).length===0){ setMsg('⚠️ No hay marcadores cargados'); return; }
    const d=await post('/api/admin/puntos',{results,dryRun});
    if(d?.ok){
      setRanking(d.ranking||[]);
      setMsg(dryRun
        ? `🔍 Simulación: ${d.usuariosConBets} usuarios calculados (no guardado)`
        : `✅ Puntos guardados · ${d.escritos} usuarios · ${d.gruposActualizados} grupos actualizados`);
    }
  };

  const inp={background:'var(--surf2)',border:'1px solid var(--br)',color:'var(--txt)',
    borderRadius:8,padding:'7px 9px',fontSize:13,width:'100%',boxSizing:'border-box',fontFamily:'var(--fb)'};
  const btn=(bg,fg='#000')=>({background:bg,border:'none',color:fg,borderRadius:10,padding:'12px',
    fontFamily:'var(--ff)',fontSize:14,letterSpacing:.5,fontWeight:800,cursor:'pointer',width:'100%'});

  return(
    <div style={{position:'fixed',inset:0,zIndex:9000,background:'var(--bg)',overflowY:'auto'}}>
      {/* Header */}
      <div style={{position:'sticky',top:0,zIndex:2,background:'var(--bg)',
        borderBottom:'1px solid var(--br)',padding:'14px 16px',
        display:'flex',alignItems:'center',justifyContent:'space-between'}}>
        <div style={{fontFamily:'var(--ff)',fontSize:18,letterSpacing:1,color:'var(--gold)'}}>
          ⚙️ RESULTADOS
        </div>
        <button onClick={onClose} style={{background:'var(--surf2)',border:'1px solid var(--br)',
          color:'var(--txt)',borderRadius:8,padding:'7px 14px',fontSize:13,fontWeight:700,cursor:'pointer'}}>
          ✕ Cerrar
        </button>
      </div>

      <div style={{padding:'14px 16px',maxWidth:560,margin:'0 auto'}}>
        {/* Admin key — se guarda una sola vez de forma persistente */}
        <div style={{marginBottom:14}}>
          <div style={{fontSize:11,color:'var(--muted)',marginBottom:5,fontWeight:700,display:'flex',alignItems:'center',gap:6}}>
            Clave de administrador
            {keyGuardada&&<span style={{color:'var(--grn)',fontWeight:700}}>· 🔒 Guardada</span>}
          </div>
          {keyGuardada ? (
            /* Ya guardada: mostrar estado + botón Cambiar (no hay que reescribirla) */
            <div style={{display:'flex',alignItems:'center',gap:8,
              background:'rgba(46,204,113,.08)',border:'1px solid rgba(46,204,113,.25)',
              borderRadius:8,padding:'10px 12px'}}>
              <span style={{flex:1,fontSize:13,color:'var(--grn)',fontWeight:600}}>
                ✅ Clave activa · no hace falta volver a escribirla
              </span>
              <button onClick={cambiarKey}
                style={{background:'var(--surf2)',border:'1px solid var(--br)',color:'var(--muted)',
                  borderRadius:8,padding:'7px 12px',fontSize:12,fontWeight:700,cursor:'pointer'}}>
                Cambiar
              </button>
            </div>
          ) : (
            /* Sin guardar: campo + botón Guardar clave */
            <div style={{display:'flex',gap:8}}>
              <input type="password" value={adminKey} onChange={e=>saveKey(e.target.value)}
                placeholder="ADMIN_KEY" style={{...inp,flex:1}}/>
              <button onClick={guardarKey} disabled={!adminKey}
                style={{background:adminKey?'linear-gradient(135deg,var(--gold),var(--gold2))':'var(--surf2)',
                  border:'none',color:adminKey?'#000':'var(--muted)',borderRadius:8,padding:'0 16px',
                  fontSize:13,fontWeight:800,cursor:adminKey?'pointer':'not-allowed',whiteSpace:'nowrap',fontFamily:'var(--fb)'}}>
                💾 Guardar
              </button>
            </div>
          )}
          {keyMsg&&<div style={{fontSize:11,color:'var(--muted)',marginTop:6}}>{keyMsg}</div>}
        </div>

        {/* Nivel 1: Mundial | Liga MX */}
        <div style={{display:'flex',gap:7,marginBottom:10}}>
          {[['mundial','🌍 Mundial'],['ligamx','🇲🇽 Liga MX']].map(([k,l])=>(
            <button key={k} onClick={()=>{setGrupo(k);setMsg('');if(k==='mundial')setSec('tabla');}}
              style={{flex:1,background:grupo===k?'var(--gold)':'var(--surf)',
                color:grupo===k?'#000':'var(--muted)',border:`1px solid ${grupo===k?'var(--gold)':'var(--br)'}`,
                borderRadius:9,padding:'11px 4px',fontSize:13,fontWeight:800,cursor:'pointer',fontFamily:'var(--fb)'}}>
              {l}
            </button>
          ))}
        </div>
        {/* Nivel 2: sub-pestañas del Mundial */}
        {grupo==='mundial'&&(
        <div style={{display:'flex',gap:7,marginBottom:14}}>
          {[['tabla','📊 Tabla'],['goles','⚽ Goles'],['puntos','🏆 Puntos'],['llave','🏆 Llave']].map(([k,l])=>(
            <button key={k} onClick={()=>{setSec(k);setMsg('');}}
              style={{flex:1,background:sec===k?'var(--gold)':'var(--surf)',
                color:sec===k?'#000':'var(--muted)',border:`1px solid ${sec===k?'var(--gold)':'var(--br)'}`,
                borderRadius:9,padding:'9px 4px',fontSize:12,fontWeight:800,cursor:'pointer',fontFamily:'var(--fb)'}}>
              {l}
            </button>
          ))}
        </div>
        )}

        {msg&&(
          <div style={{background:'var(--surf)',border:'1px solid var(--br)',borderRadius:9,
            padding:'10px 12px',fontSize:12,color:'var(--txt)',marginBottom:12,textAlign:'center'}}>
            {msg}
          </div>
        )}

        {/* ── SECCIÓN TABLA ── */}
        {grupo==='mundial'&&sec==='tabla'&&(
          <div>
            <div style={{fontSize:11,color:'var(--muted)',marginBottom:10,lineHeight:1.5}}>
              Mete el marcador final de cada partido. Deja vacío los no jugados. Luego pulsa <strong>Actualizar Tabla</strong>.
            </div>
            <div style={{display:'flex',flexDirection:'column',gap:6,marginBottom:14}}>
              {playable.map(m=>{
                const s=scores[m.id]||{gh:'',ga:''};
                return(
                  <div key={m.id} style={{display:'flex',alignItems:'center',gap:6,
                    background:'var(--surf)',borderRadius:9,padding:'7px 9px',border:'1px solid var(--br)'}}>
                    <div style={{flex:1,minWidth:0,fontSize:11,color:'var(--txt)'}}>
                      <div style={{fontSize:9,color:'var(--muted)'}}>{grupoDe(m)||'—'} · {m.date}</div>
                      <div style={{whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{m.home} vs {m.away}</div>
                    </div>
                    <input type="number" inputMode="numeric" value={s.gh} placeholder="-"
                      onChange={e=>persistScores({...scores,[m.id]:{...s,gh:e.target.value}})}
                      style={{...inp,width:42,textAlign:'center',padding:'6px 2px'}}/>
                    <span style={{color:'var(--muted)',fontSize:12}}>-</span>
                    <input type="number" inputMode="numeric" value={s.ga} placeholder="-"
                      onChange={e=>persistScores({...scores,[m.id]:{...s,ga:e.target.value}})}
                      style={{...inp,width:42,textAlign:'center',padding:'6px 2px'}}/>
                    <button onClick={()=>{
                      const estados=['proximo','en_vivo','finalizado'];
                      const actual = (scores[m.id]?.status)||'proximo';
                      const siguiente = estados[(estados.indexOf(actual)+1)%3];
                      persistScores({...scores,[m.id]:{...scores[m.id],status:siguiente}});
                    }} style={{marginLeft:8,padding:'4px 10px',borderRadius:6,border:'none',cursor:'pointer',
                      background: (scores[m.id]?.status||'proximo')==='en_vivo'?'#dc2626':(scores[m.id]?.status)==='finalizado'?'#16a34a':'#2563eb',
                      color:'#fff',fontSize:11,fontWeight:600}}>
                      {(scores[m.id]?.status||'proximo')==='en_vivo'?'🔴 EN VIVO':(scores[m.id]?.status)==='finalizado'?'✓ FIN':'PRÓXIMO'}
                    </button>
                  </div>
                );
              })}
            </div>
            <button disabled={busy} onClick={updateTabla} style={btn(busy?'var(--surf2)':'linear-gradient(135deg,var(--gold),var(--gold2))')}>
              {busy?'Procesando…':'📊 Actualizar Tabla'}
            </button>
          </div>
        )}

        {/* ── SECCIÓN LLAVE (ELIMINATORIAS) ── */}
        {grupo==='mundial'&&sec==='llave'&&(
          <div>
            <div style={{fontSize:11,color:'var(--muted)',marginBottom:10,lineHeight:1.5}}>
              Asigna los equipos de eliminatoria conforme se definan. Elige local y visitante, marca el estado y mete el marcador. Luego pulsa <strong>Actualizar Tabla</strong>.
            </div>
            <div style={{display:'flex',flexDirection:'column',gap:6,marginBottom:14}}>
              {NEXT_MATCHES.filter(m=>m.id>=73).map(m=>{
                const s=scores[m.id]||{};
                const est=s.status||'proximo';
                const selStyle={background:'var(--surf)',color:'var(--txt)',border:'1px solid var(--br)',borderRadius:7,padding:'5px 6px',fontSize:11,fontFamily:'var(--fb)',maxWidth:120};
                return(
                  <div key={m.id} style={{background:'var(--surf)',borderRadius:9,padding:'8px 9px',border:'1px solid var(--br)'}}>
                    <div style={{marginBottom:6}}>
                      <div style={{fontSize:11,color:'var(--gold)',fontWeight:700}}>#{m.id} · {m.phase}</div>
                      <div style={{fontSize:10,color:'var(--muted)',marginTop:2}}>📅 {m.date}{m.time?' · '+m.time:''}</div>
                      <div style={{fontSize:10,color:'var(--muted)'}}>🏟️ {m.venue}{m.city?' · '+m.city:''}</div>
                    </div>
                    <div style={{display:'flex',alignItems:'center',gap:6,flexWrap:'wrap'}}>
                      <span style={{fontSize:16}}>{FLAGS[s.home]||'🏴'}</span>
                      <select value={s.home||''} onChange={e=>persistScores({...scores,[m.id]:{...s,home:e.target.value}})} style={selStyle}>
                        <option value="">Local…</option>
                        {ALL_TEAMS.map(t=><option key={t} value={t}>{t}</option>)}
                      </select>
                      <input type="number" value={s.gh??''} onChange={e=>persistScores({...scores,[m.id]:{...s,gh:e.target.value===''?null:+e.target.value}})} style={{width:38,textAlign:'center',background:'var(--bg)',color:'var(--txt)',border:'1px solid var(--br)',borderRadius:6,padding:'4px',fontSize:12}}/>
                      <span style={{color:'var(--muted)'}}>-</span>
                      <input type="number" value={s.ga??''} onChange={e=>persistScores({...scores,[m.id]:{...s,ga:e.target.value===''?null:+e.target.value}})} style={{width:38,textAlign:'center',background:'var(--bg)',color:'var(--txt)',border:'1px solid var(--br)',borderRadius:6,padding:'4px',fontSize:12}}/>
                      <select value={s.away||''} onChange={e=>persistScores({...scores,[m.id]:{...s,away:e.target.value}})} style={selStyle}>
                        <option value="">Visitante…</option>
                        {ALL_TEAMS.map(t=><option key={t} value={t}>{t}</option>)}
                      </select>
                      <span style={{fontSize:16}}>{FLAGS[s.away]||'🏴'}</span>
                    </div>
                    <button onClick={()=>{
                      const estados=['proximo','en_vivo','finalizado'];
                      const siguiente=estados[(estados.indexOf(est)+1)%3];
                      persistScores({...scores,[m.id]:{...s,status:siguiente}});
                    }} style={{marginTop:7,padding:'4px 10px',borderRadius:6,border:'none',cursor:'pointer',fontSize:11,fontWeight:700,
                      background:est==='en_vivo'?'rgba(231,76,60,.18)':est==='finalizado'?'rgba(46,204,113,.18)':'rgba(79,142,247,.15)',
                      color:est==='en_vivo'?'#e74c3c':est==='finalizado'?'var(--grn)':'var(--acc)'}}>
                      {est==='en_vivo'?'🔴 EN VIVO':est==='finalizado'?'✓ FINALIZADO':'PRÓXIMO'}
                    </button>
                    {m.id>=89&&(
                      <div style={{marginTop:7,display:'flex',alignItems:'center',gap:5,flexWrap:'wrap'}}>
                        <span style={{fontSize:10,color:'var(--muted)'}}>Forma:</span>
                        {[['normal','Normal'],['extra','T.Extra'],['penales','Penales']].map(([f,lbl])=>{
                          const fsel=s.forma===f;
                          return(
                            <button key={f} onClick={()=>persistScores({...scores,[m.id]:{...s,forma:fsel?null:f}})}
                              style={{padding:'4px 8px',borderRadius:6,border:`1px solid ${fsel?'#4F8EF7':'var(--br)'}`,cursor:'pointer',
                                fontSize:10,fontWeight:700,background:fsel?'rgba(79,142,247,.18)':'var(--surf)',
                                color:fsel?'#4F8EF7':'var(--muted)'}}>{lbl}</button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <button onClick={updateTabla} style={{width:'100%',background:'var(--gold)',color:'#000',border:'none',borderRadius:9,padding:'12px',fontSize:13,fontWeight:800,cursor:'pointer',fontFamily:'var(--fb)'}}>
              💾 Guardar Eliminatorias
            </button>
          </div>
        )}

        {/* ── SECCIÓN GOLES ── */}
        {grupo==='mundial'&&sec==='goles'&&(
          <div>
            <div style={{fontSize:11,color:'var(--muted)',marginBottom:10,lineHeight:1.5}}>
              Lista de goleadores con su <strong>total acumulado</strong> de goles. Agrega los que vayan anotando.
            </div>
            <div style={{display:'flex',flexDirection:'column',gap:6,marginBottom:10}}>
              {scorers.map((s,i)=>(
                <div key={i} style={{display:'flex',gap:6,alignItems:'center'}}>
                  <input value={s.n} placeholder="Jugador"
                    onChange={e=>{const c=[...scorers];c[i]={...c[i],n:e.target.value};persistScorers(c);}}
                    style={{...inp,flex:2}}/>
                  <input value={s.team} placeholder="Equipo"
                    onChange={e=>{const c=[...scorers];c[i]={...c[i],team:e.target.value};persistScorers(c);}}
                    style={{...inp,flex:1.3}}/>
                  <input type="number" inputMode="numeric" value={s.g} placeholder="Goles"
                    onChange={e=>{const c=[...scorers];c[i]={...c[i],g:e.target.value};persistScorers(c);}}
                    style={{...inp,width:54,textAlign:'center'}}/>
                  <button onClick={()=>persistScorers(scorers.filter((_,j)=>j!==i))}
                    style={{background:'rgba(200,16,46,.12)',border:'none',color:'#FC8181',
                      borderRadius:7,padding:'7px 9px',fontSize:13,cursor:'pointer'}}>✕</button>
                </div>
              ))}
            </div>
            <button onClick={()=>persistScorers([...scorers,{n:'',team:'',g:''}])}
              style={{...btn('var(--surf)','var(--gold)'),marginBottom:8,border:'1px dashed var(--br)'}}>
              ＋ Agregar jugador
            </button>
            <button disabled={busy} onClick={updateGoles} style={btn(busy?'var(--surf2)':'linear-gradient(135deg,var(--gold),var(--gold2))')}>
              {busy?'Procesando…':'⚽ Actualizar Goles'}
            </button>
          </div>
        )}

        {/* ── SECCIÓN PUNTOS ── */}
        {grupo==='mundial'&&sec==='puntos'&&(
          <div>
            <div style={{fontSize:11,color:'var(--muted)',marginBottom:12,lineHeight:1.5}}>
              Calcula los puntos de todos los usuarios con los marcadores cargados en la pestaña Tabla.
              Primero <strong>Simular</strong> para revisar, luego <strong>Guardar</strong>.
            </div>
            <div style={{display:'flex',gap:8,marginBottom:14}}>
              <button disabled={busy} onClick={()=>calcPuntos(true)}
                style={{...btn('var(--surf)','var(--gold)'),border:'1px solid var(--br)'}}>
                🔍 Simular
              </button>
              <button disabled={busy} onClick={()=>calcPuntos(false)}
                style={btn(busy?'var(--surf2)':'linear-gradient(135deg,var(--gold),var(--gold2))')}>
                💾 Guardar puntos
              </button>
            </div>
            {ranking&&ranking.length>0&&(
              <div style={{background:'var(--surf)',border:'1px solid var(--br)',borderRadius:10,overflow:'hidden'}}>
                <div style={{padding:'8px 12px',fontSize:11,fontWeight:700,color:'var(--muted)',
                  borderBottom:'1px solid var(--br)',letterSpacing:.5}}>RANKING (top 20)</div>
                {ranking.slice(0,20).map((r,i)=>(
                  <div key={r.uid} style={{display:'flex',alignItems:'center',gap:8,padding:'8px 12px',
                    borderBottom:i<19?'1px solid rgba(255,255,255,.04)':'none'}}>
                    <span style={{width:22,fontSize:12,color:'var(--muted)',fontWeight:700}}>{i+1}</span>
                    <span style={{flex:1,fontSize:12,color:'var(--txt)',whiteSpace:'nowrap',
                      overflow:'hidden',textOverflow:'ellipsis'}}>{r.name||r.uid}</span>
                    <span style={{fontSize:10,color:'var(--muted)'}}>{r.hits} ac.</span>
                    <span style={{fontFamily:'var(--ff)',fontSize:15,color:'var(--gold)',minWidth:44,textAlign:'right'}}>{r.pts}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {grupo==='ligamx'&&(
          <div>
            <div style={{fontSize:11,color:'var(--muted)',marginBottom:10,lineHeight:1.5}}>
              Selecciona la jornada, mete el marcador final y marca <strong>FIN</strong>. Pulsa <strong>Guardar Liga MX</strong>.
            </div>
            <div style={{display:'flex',flexWrap:'wrap',gap:5,marginBottom:12}}>
              {[...new Set(LIGAMX_MATCHES.map(jornadaDe))].filter(j=>j>0).sort((a,b)=>a-b).map(j=>(
                <button key={j} onClick={()=>setJornadaSel(j)}
                  style={{background:jornadaSel===j?'var(--gold)':'var(--surf)',
                    color:jornadaSel===j?'#000':'var(--muted)',border:`1px solid ${jornadaSel===j?'var(--gold)':'var(--br)'}`,
                    borderRadius:7,padding:'5px 9px',fontSize:11,fontWeight:700,cursor:'pointer'}}>
                  {etiquetaJornada(j)}
                </button>
              ))}
            </div>
            <div style={{display:'flex',flexDirection:'column',gap:6,marginBottom:14}}>
              {LIGAMX_MATCHES.filter(m=>jornadaDe(m)===jornadaSel).map(m=>{
                const s=ligaAdmin[m.id]||{gh:'',ga:''};
                return(
                  <div key={m.id} style={{display:'flex',flexWrap:'wrap',alignItems:'center',gap:6,
                    background:'var(--surf)',borderRadius:9,padding:'7px 9px',border:'1px solid var(--br)'}}>
                    <div style={{flex:1,minWidth:0,fontSize:11,color:'var(--txt)'}}>
                      <div style={{fontSize:9,color:'var(--muted)'}}>{m.date}</div>
                      <div style={{whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{m.home} vs {m.away}</div>
                    </div>
                    <input type="number" inputMode="numeric" value={s.gh} placeholder="-"
                      onChange={e=>setLigaAdmin({...ligaAdmin,[m.id]:{...s,gh:e.target.value}})}
                      style={{...inp,width:42,textAlign:'center',padding:'6px 2px'}}/>
                    <span style={{color:'var(--muted)',fontSize:12}}>-</span>
                    <input type="number" inputMode="numeric" value={s.ga} placeholder="-"
                      onChange={e=>setLigaAdmin({...ligaAdmin,[m.id]:{...s,ga:e.target.value}})}
                      style={{...inp,width:42,textAlign:'center',padding:'6px 2px'}}/>
                    <button onClick={()=>{
                      const estados=['proximo','en_vivo','finalizado'];
                      const actual=(ligaAdmin[m.id]?.status)||'proximo';
                      const siguiente=estados[(estados.indexOf(actual)+1)%3];
                      setLigaAdmin({...ligaAdmin,[m.id]:{...ligaAdmin[m.id],status:siguiente}});
                    }} style={{marginLeft:8,padding:'4px 10px',borderRadius:6,border:'none',cursor:'pointer',
                      background:(ligaAdmin[m.id]?.status||'proximo')==='en_vivo'?'#dc2626':(ligaAdmin[m.id]?.status)==='finalizado'?'#16a34a':'#2563eb',
                      color:'#fff',fontSize:11,fontWeight:600}}>
                      {(ligaAdmin[m.id]?.status||'proximo')==='en_vivo'?'🔴 EN VIVO':(ligaAdmin[m.id]?.status)==='finalizado'?'✓ FIN':'PRÓXIMO'}
                    </button>
                    {JORNADAS_VUELTA.has(jornadaSel)&&(
                      <div style={{width:'100%',display:'flex',gap:6,marginTop:4}}>
                        {[['H',m.home],['A',m.away]].map(([k,lab])=>(
                          <button key={k} onClick={()=>setLigaAdmin({...ligaAdmin,[m.id]:{...ligaAdmin[m.id],avanza:ligaAdmin[m.id]?.avanza===k?'':k}})}
                            style={{flex:1,minWidth:0,padding:'5px 6px',borderRadius:6,cursor:'pointer',fontSize:11,fontWeight:700,
                              whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis',
                              border:'1px solid '+(ligaAdmin[m.id]?.avanza===k?'var(--gold)':'var(--br)'),
                              background:ligaAdmin[m.id]?.avanza===k?'var(--gold)':'transparent',
                              color:ligaAdmin[m.id]?.avanza===k?'#000':'var(--muted)'}}>
                            Pasa {lab}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <button disabled={busy} onClick={guardarLigaMX}
              style={btn(busy?'var(--surf2)':'linear-gradient(135deg,var(--gold),var(--gold2))')}>
              {busy?'Procesando…':'💾 Guardar Liga MX'}
            </button>
            <div style={{margin:'14px 0 4px',borderTop:'1px solid var(--br)',paddingTop:14}}>
              <div style={{fontSize:11,color:'var(--muted)',marginBottom:8,letterSpacing:.5}}>
                Tras guardar los marcadores (con estado FINALIZADO), pulsa para calcular los puntos del ranking.
              </div>
              <button disabled={busy} onClick={calcPuntosLiga}
                style={btn(busy?'var(--surf2)':'linear-gradient(135deg,var(--gold),var(--gold2))')}>
                {busy?'Procesando…':'🏆 Guardar puntos'}
              </button>
            </div>
            {rankingLiga&&rankingLiga.length>0&&(
              <div style={{marginTop:12,background:'var(--surf)',border:'1px solid var(--br)',borderRadius:10,overflow:'hidden'}}>
                <div style={{padding:'8px 12px',fontSize:11,fontWeight:700,color:'var(--muted)',
                  borderBottom:'1px solid var(--br)',letterSpacing:.5}}>RANKING LIGA MX (top 20)</div>
                {rankingLiga.slice(0,20).map((r,i)=>(
                  <div key={r.uid} style={{display:'flex',alignItems:'center',gap:8,padding:'8px 12px',
                    borderBottom:i<19?'1px solid rgba(255,255,255,.04)':'none'}}>
                    <span style={{width:22,fontSize:12,color:'var(--muted)',fontWeight:700}}>{i+1}</span>
                    <span style={{flex:1,fontSize:12,color:'var(--txt)',whiteSpace:'nowrap',
                      overflow:'hidden',textOverflow:'ellipsis'}}>{r.name||r.uid}</span>
                    <span style={{fontSize:10,color:'var(--muted)'}}>{r.hits} ac.</span>
                    <span style={{fontFamily:'var(--ff)',fontSize:15,color:'var(--gold)',minWidth:44,textAlign:'right'}}>{r.pts}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        <div style={{height:30}}/>
      </div>
    </div>
  );
}

function PerfilScreen({user,onLogout,lang='es'}){
  const t = useLang(); // ← translations
  const ini=(user.name||user.email||'U')[0].toUpperCase();
  const [saved,setSaved]=useState(false);
  const [dbUsers,setDbUsers]=useState([]);
  const [dbLoaded,setDbLoaded]=useState(false);
  const [fbStatus,setFbStatus]=useState('waiting'); // waiting | ready | error
  const [shareMsg,setShareMsg]=useState('');
  const [adminDlg,setAdminDlg]=useState(null);
  const [adminMsg,setAdminMsg]=useState('');
  const [showResultados,setShowResultados]=useState(false);

  // Fuera del useEffect para que refreshAdminUsers y el botón 🔄 puedan usarlo
  const getDeletedIds=()=>{try{return JSON.parse(localStorage.getItem('wc2026_admin_deleted')||'[]');}catch{return[];}};
  const mergeUsers=(local,fs)=>{
    const deleted=new Set(getDeletedIds());
    const merged=[...local].filter(u=>!deleted.has(u.id));
    fs.forEach(fu=>{
      if(deleted.has(fu.id)) return;
      const idx=merged.findIndex(lu=>lu.email?.toLowerCase()===fu.email?.toLowerCase());
      if(idx>=0) merged[idx]={...merged[idx],...fu};
      else merged.push(fu);
    });
    return merged;
  };

  useEffect(()=>{
    if(!user.isAdmin) return;

    // Step 1: Load local users immediately so panel isn't empty
    dbLoad().then(local=>{
      setDbUsers(local);
      setDbLoaded(true);
    });

    // Step 2: Poll every 400ms until Firebase is ready, then load Firestore users
    let pollCount=0;
    const pollFirebase=setInterval(async()=>{
      pollCount++;
      const fn=fbGetAllUsers||window._fbGetAllUsers;
      if(fn){
        clearInterval(pollFirebase);
        setFbStatus('ready');
        try{
          const local=await dbLoad();
          const fs=await getAllUsersCached(fn); // cache 5min: no relee toda la colección al reabrir Perfil
          setDbUsers(mergeUsers(local,fs));
          setDbLoaded(true);
        }catch(e){
          console.warn('Firestore load error:',e);
          setFbStatus('error');
        }
      } else if(pollCount>30){ // 30 × 400ms = 12s timeout
        clearInterval(pollFirebase);
        setFbStatus('error');
        setDbLoaded(true);
      }
    },400);

    // Sin auto-refresh: el admin usa el botón "🔄 Actualizar" para recargar manualmente
    return()=>{ clearInterval(pollFirebase); };
  },[user.isAdmin]);

  const refreshAdminUsers=async()=>{
    const fn=fbGetAllUsers||window._fbGetAllUsers;
    if(!fn) return;
    try{
      const local=await dbLoad();
      const fsData=await getAllUsersCached(fn,0); // forzar recarga
      setDbUsers(mergeUsers(local,fsData));
    }catch(e){}
  };
  const deleteUser=id=>{
    const target=dbUsers.find(u=>u.id===id);
    const label=target?.name||target?.email||id;
    setAdminDlg({
      type:'confirm',
      title:'¿Eliminar usuario?',
      msg:`¿Eliminar a "${label}"? Esta acción no se puede deshacer.`,
      onOk:async()=>{
        setAdminDlg(null);
        // 1. Guardar ID en blocklist local (persiste aunque Firestore falle)
        try{
          const prev=JSON.parse(localStorage.getItem('wc2026_admin_deleted')||'[]');
          localStorage.setItem('wc2026_admin_deleted',JSON.stringify([...new Set([...prev,id])]));
        }catch(e){}
        // 2. Borrar de localStorage de usuarios
        const updated=dbUsers.filter(u=>u.id!==id);
        await dbSave(updated);
        setDbUsers(updated);
        // 3. Borrar de Firestore (intento)
        if(fbDeleteUser) fbDeleteUser(id);
      }
    });
  };

  // ── Share the app ────────────────────────────────
  const shareApp=async()=>{
    const shareData={
      title:'⚽ Pronosticos Futbol',
      text:'¡Únete a mis pronósticos de futbol! La app más completa para seguir cada partido.',
      url:window.location.href,
    };
    if(navigator.share){
      try{ await navigator.share(shareData); setShareMsg('¡Compartido! 🎉'); }
      catch(e){ if(e.name!=='AbortError') setShareMsg('Error al compartir'); }
    } else {
      try{
        await navigator.clipboard.writeText(window.location.href);
        setShareMsg('¡Enlace copiado al portapapeles! 📋');
      } catch{ setShareMsg('Copia este link: '+window.location.href); }
    }
    setTimeout(()=>setShareMsg(''),4000);
  };

  const shareWhatsApp=()=>{
    const txt=encodeURIComponent('⚽ ¡Únete a mis pronósticos de futbol 2026! '+window.location.href);
    window.open(`https://wa.me/?text=${txt}`,'_blank');
  };

  return(
    <div className="scr fin">
      <div style={{padding:'28px 16px 20px',
        background:`linear-gradient(180deg,${user.isAdmin?'rgba(var(--gold-rgb),.14)':'rgba(var(--gold-rgb),.07)'} 0%,transparent 100%)`,
        textAlign:'center',borderBottom:'1px solid rgba(255,255,255,.05)'}}>
        <div style={{width:78,height:78,borderRadius:'50%',
          background:user.isAdmin?'linear-gradient(135deg,var(--gold),#FF8C00)':'linear-gradient(135deg,var(--gold),var(--gold2))',
          margin:'0 auto 12px',display:'flex',alignItems:'center',justifyContent:'center',
          fontFamily:'var(--ff)',fontSize:user.isAdmin?34:36,color:'#000',
          boxShadow:`0 0 0 4px rgba(var(--gold-rgb),${user.isAdmin?.35:.15})`}}>
          {user.isAdmin?'👑':ini}
        </div>
        <div style={{fontFamily:'var(--ff)',fontSize:24,letterSpacing:1}}>{user.name||user.email}</div>
        {user.isAdmin?(
          <div style={{display:'inline-flex',alignItems:'center',gap:7,marginTop:8,
            background:'rgba(var(--gold-rgb),.12)',borderRadius:20,padding:'5px 16px',
            border:'1px solid rgba(var(--gold-rgb),.35)'}}>
            <span style={{fontSize:14}}>👑</span>
            <span style={{fontSize:12,color:'var(--gold)',fontWeight:700,letterSpacing:.5}}>ADMINISTRADOR GENERAL</span>
          </div>
        ):(
          <div style={{display:'inline-flex',alignItems:'center',gap:6,marginTop:10,
            background:'rgba(30,198,108,.1)',borderRadius:20,padding:'4px 14px'}}>
            <span style={{width:7,height:7,borderRadius:'50%',background:'var(--grn)',display:'inline-block'}}/>
            <span style={{fontSize:12,color:'var(--grn)',fontWeight:600}}>{t.active_session}</span>
          </div>
        )}
      </div>

      <div style={{padding:'16px'}}>
        {user.isAdmin&&(
          <div style={{marginBottom:16}}>
            <div style={{fontFamily:'var(--ff)',fontSize:20,letterSpacing:1,color:'var(--gold)',marginBottom:10}}>
              👑 PANEL DE ADMINISTRADOR
            </div>

            {/* Acceso a pantalla de resultados (tabla · goles · puntos) */}
            <button onClick={()=>setShowResultados(true)}
              style={{width:'100%',background:'linear-gradient(135deg,var(--gold),var(--gold2))',
                border:'none',color:'#000',borderRadius:12,padding:'13px',
                fontFamily:'var(--ff)',fontSize:15,letterSpacing:.5,fontWeight:800,
                cursor:'pointer',marginBottom:14,boxShadow:'0 3px 14px rgba(var(--gold-rgb),.3)'}}>
              ⚙️ RESULTADOS · Tabla · Goles · Puntos
            </button>
            {showResultados&&<AdminResultados onClose={()=>setShowResultados(false)}/>}

            {/* ── 4 stat cards ── */}
            <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8,marginBottom:12}}>
              {[
                ['👤','Registrados',dbUsers.length,'var(--txt)'],
                ['🔮','Con paquete',dbUsers.filter(u=>u.paquetes>0).length,'var(--gold)'],
                ['⏳','Sin paquete',dbUsers.filter(u=>!u.paquetes&&!u.gifted).length,'var(--muted)'],
                ['🎁','Monedas regalo',dbUsers.filter(u=>u.gifted).length,'var(--gold)'],
                ['💰','Ingresos MXN','$'+(dbUsers.reduce((s,u)=>s+((u.paquetes||0)*PRECIO_PAQUETE),0)).toLocaleString(),'var(--grn)'],
              ].map(([ic,lb,val,col])=>(
                <div key={lb} style={{background:'var(--surf)',borderRadius:11,
                  padding:'12px 10px',border:'1px solid var(--br)',textAlign:'center'}}>
                  <div style={{fontSize:20}}>{ic}</div>
                  <div style={{fontFamily:'var(--ff)',fontSize:22,color:col,lineHeight:1,marginTop:3}}>{val}</div>
                  <div style={{fontSize:9,color:'var(--muted)',fontWeight:700,marginTop:2,letterSpacing:.3}}>{lb}</div>
                </div>
              ))}
            </div>

            {/* ── Extra stats row ── */}
            <div style={{background:'var(--surf)',borderRadius:11,padding:'10px 14px',
              border:'1px solid var(--br)',marginBottom:12,
              display:'flex',justifyContent:'space-between',flexWrap:'wrap',gap:8}}>
              {[
                ['Paquetes vendidos',dbUsers.reduce((s,u)=>s+(u.paquetes||0),0),'🎟️'],
                ['Promedio por usuario',(dbUsers.length
                  ?(dbUsers.reduce((s,u)=>s+(u.paquetes||0),0)/dbUsers.length).toFixed(1)
                  :'0.0')+' paq.','📊'],
                ['Conversión',(dbUsers.length
                  ?Math.round(dbUsers.filter(u=>u.paquetes>0).length/dbUsers.length*100)
                  :0)+'%','📈'],
              ].map(([lb,val,ic])=>(
                <div key={lb} style={{flex:1,minWidth:80,textAlign:'center'}}>
                  <div style={{fontSize:16}}>{ic}</div>
                  <div style={{fontFamily:'var(--ff)',fontSize:18,color:'var(--gold)',lineHeight:1,marginTop:2}}>{val}</div>
                  <div style={{fontSize:9,color:'var(--muted)',fontWeight:600,marginTop:1}}>{lb}</div>
                </div>
              ))}
            </div>

            {/* ── User list ── */}
            <div style={{background:'var(--surf)',borderRadius:12,border:'1px solid var(--br)',
              overflow:'hidden',marginBottom:10}}>
              <div style={{padding:'10px 14px',borderBottom:'1px solid var(--br)',
                display:'flex',justifyContent:'space-between',alignItems:'center',
                background:'rgba(255,255,255,.02)'}}>
                <div>
                  <div style={{fontSize:12,fontWeight:700,color:'var(--muted)',letterSpacing:.5}}>
                    🗃️ BASE DE DATOS · USUARIOS
                  </div>
                  <div style={{fontSize:10,color:'var(--dim)',marginTop:1,display:'flex',alignItems:'center',gap:4}}>
                    <span style={{
                      width:6,height:6,borderRadius:'50%',display:'inline-block',
                      background:fbStatus==='ready'?'var(--grn)':fbStatus==='error'?'var(--red)':'var(--ylw)',
                      animation:fbStatus==='waiting'?'blink 1s infinite':'none'
                    }}/>
                    {fbStatus==='ready'?'Firebase ✓':fbStatus==='error'?'Solo local':'Conectando Firebase...'}
                  </div>
                </div>
                <button onClick={async()=>{
                  setDbLoaded(false);
                  const local=await dbLoad();
                  let fs=[];
                  const fn=fbGetAllUsers||window._fbGetAllUsers;
                  if(fn){try{fs=await getAllUsersCached(fn,0);}catch(e){}}
                  setDbUsers(mergeUsers(local,fs));
                  setDbLoaded(true);
                }}
                  style={{background:'rgba(79,142,247,.12)',border:'none',color:'var(--acc)',
                    borderRadius:8,padding:'5px 10px',fontSize:11,fontWeight:700,
                    cursor:'pointer',fontFamily:'var(--fb)',flexShrink:0}}>🔄</button>
              </div>

              {/* Table header */}
              {dbLoaded&&dbUsers.length===0&&(
                <div style={{textAlign:'center',padding:'20px',color:'var(--muted)',fontSize:13}}>
                  {fbStatus==='waiting'
                    ? <><div style={{fontSize:20,marginBottom:6}}>🔄</div>Conectando a Firebase...</>
                    : <><div>Ningún usuario registrado aún.</div>
                       <span style={{fontSize:11,opacity:.7}}>
                         Los usuarios aparecen cuando inician sesión desde cualquier dispositivo.
                       </span></>
                  }
                </div>
              )}
              {dbLoaded&&dbUsers.length>0&&(
                <div style={{display:'flex',padding:'6px 14px',
                  background:'rgba(255,255,255,.03)',
                  borderBottom:'1px solid var(--br)',fontSize:9,
                  fontWeight:700,color:'var(--muted)',letterSpacing:.5,textTransform:'uppercase'}}>
                  <div style={{flex:1}}>Usuario</div>
                  <div style={{width:50,textAlign:'center'}}>Paquetes</div>
                  <div style={{width:60,textAlign:'center'}}>Pagado</div>
                  <div style={{width:50,textAlign:'center'}}>Último pago</div>
                  <div style={{width:24}}/>
                </div>
              )}

              {!dbLoaded&&(
                <div style={{padding:'18px',textAlign:'center',color:'var(--muted)',fontSize:12}}>
                  Cargando…
                </div>
              )}
              {dbLoaded&&dbUsers.length===0&&(
                <div style={{padding:'20px',textAlign:'center',color:'var(--muted)',fontSize:12}}>
                  Sin usuarios todavía.<br/>
                  <span style={{fontSize:11,color:'var(--dim)'}}>Los registros nuevos aparecen aquí automáticamente.</span>
                </div>
              )}
              {dbLoaded&&dbUsers.map((u,i)=>(
                <div key={u.id||i} style={{
                  padding:'5px 14px',borderBottom:'1px solid rgba(255,255,255,.04)',
                  background:u.paquetes>0?'rgba(var(--gold-rgb),.02)':'transparent'}}>
                  {/* Fila 1: avatar + nombre + correo (ancho completo) */}
                  <div style={{display:'flex',alignItems:'center',gap:7,marginBottom:3}}>
                    <div style={{width:24,height:24,borderRadius:'50%',flexShrink:0,
                      background:u.paquetes>0?'rgba(var(--gold-rgb),.15)':'rgba(79,142,247,.12)',
                      border:`1.5px solid ${u.paquetes>0?'rgba(var(--gold-rgb),.3)':'rgba(79,142,247,.25)'}`,
                      display:'flex',alignItems:'center',justifyContent:'center',
                      fontSize:10,fontWeight:700,color:'#fff'}}>
                      {(u.name||u.email||'?')[0].toUpperCase()}
                    </div>
                    <div style={{flex:1,minWidth:0}}>
                      <div style={{fontSize:11,fontWeight:700,color:'var(--txt)',lineHeight:1.2}}>
                        {u.name||'Sin nombre'}
                        {u.gifted&&<span style={{marginLeft:4,fontSize:8,background:'rgba(var(--gold-rgb),.2)',
                          color:'var(--gold)',padding:'1px 4px',borderRadius:4,fontWeight:700}}>🎁GRATIS</span>}
                      </div>
                      <div style={{fontSize:9,color:'var(--acc)',
                        wordBreak:'break-all',lineHeight:1.2}}>{u.email}</div>
                    </div>
                  </div>
                  {/* Fila 2: stats + botones */}
                  <div style={{display:'flex',alignItems:'center',gap:8,paddingLeft:38}}>
                    {/* Paquetes */}
                    <div style={{textAlign:'center',flexShrink:0,minWidth:36}}>
                      <div style={{fontFamily:'var(--ff)',fontSize:14,
                        color:u.paquetes>0?'var(--gold)':'var(--muted)',lineHeight:1}}>
                        {u.paquetes||0}
                      </div>
                      <div style={{fontSize:8,color:'var(--muted)',fontWeight:600}}>paq.</div>
                    </div>
                    {/* Total pagado */}
                    <div style={{textAlign:'center',flexShrink:0,minWidth:44}}>
                      <div style={{fontSize:11,fontWeight:700,
                        color:(u.paquetes||0)>0?'var(--grn)':'var(--muted)'}}>
                        {(u.paquetes||0)>0?'$'+((u.paquetes||0)*PRECIO_PAQUETE):'—'}
                      </div>
                      <div style={{fontSize:8,color:'var(--muted)',fontWeight:600}}>MXN</div>
                    </div>
                    {/* Last payment */}
                    <div style={{textAlign:'center',flexShrink:0,minWidth:40}}>
                      <div style={{fontSize:9,color:'var(--dim)',lineHeight:1.3}}>
                        {u.lastPayment
                          ?new Date(u.lastPayment).toLocaleDateString('es',{day:'numeric',month:'short'})
                          :'—'}
                      </div>
                    </div>
                    <div style={{flex:1}}/>
                    {/* Gift coins */}
                    <button
                      onClick={()=>{
                        if(u.gifted){
                          setAdminDlg({
                            type:'confirm',
                            title:'¿Quitar monedas?',
                            msg:`¿Quitar las monedas regalo a ${u.name||u.email}?`,
                            onOk:async()=>{
                              setAdminDlg(null);
                              const ok=await dbRevokeGift(u.email);
                              if(ok){
                                // Por email (cubre docs viejos/canónico)
                                const giftFn=fbGiftCoinsByEmail||window._fbGiftCoinsByEmail;
                                if(giftFn) try{await giftFn(u.email,false);}catch(e){console.warn('fbGiftCoinsByEmail error:',e);}
                                // Y DIRECTO al doc exacto que escucha el receptor: users/{uid}
                                if(fbGiftCoins&&u.id) try{await fbGiftCoins(u.id,false);}catch(e){console.warn('giftCoins(uid) error:',e);}
                                const updated=await dbLoad();setDbUsers(updated);
                                refreshAdminUsers();
                              }
                            }
                          });
                        } else {
                          setAdminDlg({
                            type:'input',
                            title:`🎁 Regalar monedas a ${u.name||u.email}`,
                            defVal:'1000',
                            onOk:async amount=>{
                              const ok=await dbGiftCoins(u.email,amount);
                              if(ok){
                                const amt=Number(amount)||1000;
                                // Por email (cubre docs viejos/canónico)
                                const giftFn=fbGiftCoinsByEmail||window._fbGiftCoinsByEmail;
                                if(giftFn) try{await giftFn(u.email,true,amt);}catch(e){console.warn('fbGiftCoinsByEmail error:',e);}
                                // Y DIRECTO al doc exacto que escucha el receptor: users/{uid}
                                if(fbGiftCoins&&u.id) try{await fbGiftCoins(u.id,true,amt);}catch(e){console.warn('giftCoins(uid) error:',e);}
                                setAdminDlg(null);
                                setAdminMsg(`✅ ${amount} monedas regaladas a ${u.name||u.email}`);
                                setTimeout(()=>setAdminMsg(''),4000);
                                const updated=await dbLoad();setDbUsers(updated);
                                refreshAdminUsers();
                              }
                            }
                          });
                        }
                      }}
                      title={u.gifted?`Quitar monedas (tiene ${u.giftedCoins||1000}🪙)`:'Regalar monedas'}
                      style={{width:28,flexShrink:0,
                        background:u.gifted?'rgba(30,198,108,.15)':'rgba(var(--gold-rgb),.12)',
                        border:`1px solid ${u.gifted?'rgba(30,198,108,.3)':'rgba(var(--gold-rgb),.3)'}`,
                        color:u.gifted?'var(--grn)':'var(--gold)',
                        borderRadius:5,padding:'3px 4px',
                        fontSize:11,cursor:'pointer',fontFamily:'var(--fb)'}}>
                      🎁
                    </button>
                    {/* Delete */}
                    <button onClick={()=>deleteUser(u.id)}
                      style={{width:24,flexShrink:0,background:'rgba(200,16,46,.1)',
                        border:'none',color:'#FC8181',borderRadius:5,padding:'3px 5px',
                        fontSize:10,cursor:'pointer',fontFamily:'var(--fb)'}}>✕</button>
                  </div>
                </div>
              ))}
            </div>

            {/* ── CSV Export ── */}
            <button onClick={()=>{
              const totalPaq=dbUsers.reduce((s,u)=>s+(u.paquetes||0),0);
              const totalIngresos=dbUsers.reduce((s,u)=>s+((u.paquetes||0)*PRECIO_PAQUETE),0);
              const conPaq=dbUsers.filter(u=>u.paquetes>0).length;
              const sinPaq=dbUsers.filter(u=>!u.paquetes||u.paquetes===0).length;
              const conv=dbUsers.length?Math.round(conPaq/dbUsers.length*100):0;

              const lines=[
                '=== PRONOSTICOS FUTBOL · REPORTE DE USUARIOS ===',
                `Generado:,${new Date().toLocaleString('es')}`,
                '',
                '--- RESUMEN ---',
                `Total registrados:,${dbUsers.length}`,
                `Con paquete:,${conPaq}`,
                `Sin paquete:,${sinPaq}`,
                `Paquetes vendidos:,${totalPaq}`,
                `Tasa de conversión:,${conv}%`,
                `Ingresos totales:,$${totalIngresos} MXN`,
                '',
                '--- DETALLE DE USUARIOS ---',
                'ID,Nombre,Email,Nacionalidad,Género,Nacimiento,Registro,Paquetes,Último Pago,Total Pagado (MXN)',
                ...dbUsers.map(u=>[
                  u.id||'',
                  `"${u.name||''}"`,
                  u.email||'',
                  u.nat||'',
                  u.gen||'',
                  u.bd||'',
                  u.createdAt?new Date(u.createdAt).toLocaleDateString('es'):'',
                  u.paquetes||0,
                  u.lastPayment?new Date(u.lastPayment).toLocaleDateString('es'):'Sin pago',
                  '$'+((u.paquetes||0)*PRECIO_PAQUETE),
                ].join(',')),
              ];
              const csvContent='﻿'+lines.join('\n'); // BOM para acentos en Excel
              const blob=new Blob([csvContent],{type:'text/csv;charset=utf-8;'});
              const url=URL.createObjectURL(blob);
              const a=document.createElement('a');
              a.href=url;
              const fecha=new Date().toISOString().slice(0,10);
              a.download=`reporte_futbol2026_${fecha}.csv`;
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
              setTimeout(()=>URL.revokeObjectURL(url),1000);
              setSaved(true);setTimeout(()=>setSaved(false),3000);
            }}
              style={{width:'100%',background:'rgba(30,198,108,.08)',
                border:'1px solid rgba(30,198,108,.22)',color:'var(--grn)',
                borderRadius:10,padding:'12px',fontSize:13,fontWeight:700,
                cursor:'pointer',fontFamily:'var(--fb)',
                display:'flex',alignItems:'center',justifyContent:'center',gap:8}}>
              <span style={{fontSize:16}}>📥</span>
              {saved?'✓ Archivo descargado correctamente':'Exportar Reporte CSV Completo'}
            </button>
            {saved&&(
              <div style={{marginTop:6,padding:'8px 12px',background:'rgba(30,198,108,.06)',
                borderRadius:8,border:'1px solid rgba(30,198,108,.2)',fontSize:11,
                color:'var(--grn)',textAlign:'center',lineHeight:1.5}}>
                El archivo CSV se descargó. Ábrelo con Excel o Google Sheets.
              </div>
            )}

            <div style={{marginTop:9,padding:'10px 12px',background:'rgba(200,16,46,.05)',
              borderRadius:9,border:'1px solid rgba(200,16,46,.12)',
              fontSize:11,color:'var(--dim)',lineHeight:1.6}}>
              ⚠️ <strong style={{color:'var(--txt)'}}>Producción:</strong> Contraseñas deben hashearse (bcrypt). Usar Firebase Auth + Firestore para gestión segura de usuarios y roles de admin.
            </div>
          </div>
        )}

        <div style={{fontFamily:'var(--ff)',fontSize:16,letterSpacing:1,color:'var(--muted)',marginBottom:10}}>{t.my_account}</div>
        {[['👤',t.pf_name,user.name||'—'],['📧',t.pf_email,user.email],
          ['🎂',t.pf_birth,user.bd||'—'],['🌎',t.pf_nat,user.nat||'—'],['⚧',t.pf_gender,user.gen||'—']].map(([ic,lb,vl])=>(
          <div key={lb} style={{display:'flex',alignItems:'center',gap:12,padding:'11px 14px',
            background:'var(--surf)',borderRadius:12,marginBottom:8,border:'1px solid var(--br)'}}>
            <span style={{fontSize:18,flexShrink:0}}>{ic}</span>
            <div style={{flex:1,minWidth:0}}>
              <div style={{fontSize:11,color:'var(--muted)',marginBottom:1}}>{lb}</div>
              <div style={{fontSize:14,fontWeight:600,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{vl}</div>
            </div>
          </div>
        ))}
        {!user.isAdmin&&(
          <div style={{marginTop:8,background:'var(--surf)',borderRadius:12,padding:13,border:'1px solid var(--br)'}}>
            <div style={{display:'flex',alignItems:'center',gap:7,marginBottom:6}}>
              <span style={{fontSize:15}}>🗃️</span>
              <span style={{fontSize:11,color:'var(--muted)',fontWeight:700}}>{t.pf_db_title}</span>
              <span style={{marginLeft:'auto',width:7,height:7,borderRadius:'50%',background:'var(--grn)',display:'inline-block'}}/>
            </div>
            <div style={{fontSize:12,color:'#8A9BC9',lineHeight:1.55}}>
              {t.pf_db_desc}
            </div>
          </div>
        )}
        {/* ── Selector de idioma en Perfil ── */}
        <div style={{margin:'0 0 14px',background:'var(--surf)',borderRadius:14,
          border:'1px solid var(--br)',padding:'14px 16px'}}>
          <div style={{fontFamily:'var(--ff)',fontSize:16,letterSpacing:1,marginBottom:10}}>
            🌐 {t('language')}
          </div>
          <div style={{display:'flex',gap:8}}>
            {Object.entries(LANG_NAMES).map(([lk,ln])=>(
              <button key={lk} onClick={()=>{
                if(fbSaveUser) fbSaveUser({...user,lang:lk});
                window.dispatchEvent(new CustomEvent('wc_lang',{detail:lk}));
              }}
                style={{padding:'8px 4px',borderRadius:10,fontSize:10,
                  fontWeight:700,cursor:'pointer',textAlign:'center',
                  background:lang===lk?'var(--gold)':'var(--surf2)',
                  color:lang===lk?'#000':'var(--muted)',
                  border:`1.5px solid ${lang===lk?'var(--gold)':'var(--br)'}`,
                  transition:'all .2s',lineHeight:1.4}}>
                <div style={{fontSize:18}}>{LANG_FLAGS[lk]}</div>
                <div>{ln}</div>
              </button>
            ))}
          </div>
        </div>

        {/* ── Compartir la app ── */}
        <div style={{margin:'0 0 14px',background:'var(--surf)',borderRadius:14,
          border:'1px solid rgba(79,142,247,.2)',padding:'16px'}}>
          <div style={{fontFamily:'var(--ff)',fontSize:18,letterSpacing:1,marginBottom:10}}>
            📲 COMPARTIR LA APP
          </div>
          <div style={{display:'flex',gap:8,marginBottom:shareMsg?8:0}}>
            <button onClick={shareApp} style={{flex:1,background:'var(--gold)',
              border:'none',borderRadius:10,padding:'11px 0',
              fontFamily:'var(--fb)',fontSize:13,fontWeight:700,color:'#000',
              cursor:'pointer',transition:'opacity .15s'}}
              onMouseEnter={e=>e.currentTarget.style.opacity='.85'}
              onMouseLeave={e=>e.currentTarget.style.opacity='1'}>
              🔗 {t.share_link}
            </button>
            <button onClick={shareWhatsApp} style={{flex:1,background:'#25D366',
              border:'none',borderRadius:10,padding:'11px 0',
              fontFamily:'var(--fb)',fontSize:13,fontWeight:700,color:'#fff',
              cursor:'pointer',transition:'opacity .15s'}}
              onMouseEnter={e=>e.currentTarget.style.opacity='.85'}
              onMouseLeave={e=>e.currentTarget.style.opacity='1'}>
              💬 WhatsApp
            </button>
          </div>
          {shareMsg&&<div style={{fontSize:12,color:'var(--grn)',textAlign:'center',
            padding:'6px 0',fontWeight:600}}>{shareMsg}</div>}
        </div>

        {/* ── API-Football Status ── */}
        <div style={{margin:'0 0 14px',background:'var(--surf)',borderRadius:14,
          border:`1px solid ${true?'rgba(30,198,108,.2)':'rgba(255,255,255,.08)'}`,
          padding:'14px 16px'}}>
          <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:8}}>
            <div style={{fontFamily:'var(--ff)',fontSize:16,letterSpacing:1}}>🔌 API DEPORTIVA</div>
            <div style={{fontSize:10,padding:'3px 10px',borderRadius:20,fontWeight:700,
              background:true?'rgba(30,198,108,.15)':'rgba(255,255,255,.06)',
              color:true?'var(--grn)':'var(--muted)'}}>
              {true?'✅ CONECTADA':'⚠️ SIN CONECTAR'}
            </div>
          </div>
          {!true&&(
            <div style={{fontSize:12,color:'var(--dim)',lineHeight:1.6}}>
              Para ver datos en tiempo real (goles, tarjetas, marcadores en vivo):
              <br/>1. Ve a <strong style={{color:'var(--acc)'}}>api-football.com</strong>
              <br/>2. Crea cuenta gratis (100 peticiones/día)
              <br/>3. Copia tu API Key
              <br/>4. Pégala en <code style={{background:'rgba(255,255,255,.08)',padding:'1px 5px',borderRadius:4}}>App.jsx</code> línea 1:<br/>
              <code style={{background:'rgba(var(--gold-rgb),.1)',padding:'3px 8px',borderRadius:4,
                fontSize:11,display:'block',marginTop:4}}>const AF_KEY = 'TU_KEY_AQUI';</code>
            </div>
          )}
          {true&&(
            <div style={{fontSize:12,color:'var(--grn)',lineHeight:1.6}}>
              ✓ Marcadores en vivo actualizando cada 30 segundos<br/>
              ✓ Goleadores reales del torneo<br/>
              ✓ Tabla de posiciones en tiempo real
            </div>
          )}
        </div>

        <button onClick={()=>onLogout()} style={{width:'100%',marginTop:14,
          background:'rgba(200,16,46,.1)',border:'1px solid rgba(200,16,46,.22)',
          color:'#FC8181',borderRadius:12,padding:14,fontSize:14,fontWeight:700,
          cursor:'pointer',fontFamily:'var(--fb)',transition:'all .2s'}}
          onMouseEnter={e=>e.currentTarget.style.background='rgba(200,16,46,.18)'}
          onMouseLeave={e=>e.currentTarget.style.background='rgba(200,16,46,.1)'}>
          🚪 {t.logout}
        </button>
      </div>

      {adminMsg&&(
        <div style={{position:'fixed',bottom:90,left:'50%',transform:'translateX(-50%)',
          zIndex:200,background:'rgba(30,198,108,.15)',border:'1px solid rgba(30,198,108,.35)',
          borderRadius:12,padding:'10px 18px',fontSize:13,color:'var(--grn)',
          fontWeight:600,whiteSpace:'nowrap',pointerEvents:'none',
          boxShadow:'0 4px 20px rgba(0,0,0,.4)'}}>
          {adminMsg}
        </div>
      )}
      {adminDlg&&<AdminDialog dlg={adminDlg} onClose={()=>setAdminDlg(null)}/>}
    </div>
  );
}

// ── Groups Screen ─────────────────────────────────
function GruposScreen({user,userBets,credito,creditoLoading,onPagar,onRecheckAccess,torneoId=''}){
  const t=useLang();
  // ── PAYMENT GATE: must pay to access groups ──────────────────
  const [view,setView]=useState('list');
  // Groups persisted per user in localStorage — no demo groups
  const GROUPS_KEY = `wc2026_groups_${user?.id||'guest'}`;
  const [groups,setGroups]=useState(()=>{
    try{
      const saved=localStorage.getItem(GROUPS_KEY);
      return saved?JSON.parse(saved):[];
    }catch{return[];}
  });

  // Persist groups whenever they change
  useEffect(()=>{
    try{localStorage.setItem(GROUPS_KEY,JSON.stringify(groups));}
    catch(e){console.warn('Groups save error:',e);}
  },[groups]);

  // Migración de pronósticos bloqueados al servidor (también corre al abrir la app).
  // groups en deps: al cargarse permite resolver más códigos id→code.
  useEffect(()=>{ if(user?.id) syncLockedBets(user); },[user?.id,groups]);

  const [selGroup,setSelGroup]=useState(null);
  const [dtab,setDtab]=useState('ranking');
  const [newName,setNewName]=useState('');
  const [newDesc,setNewDesc]=useState('');
  const [joinCode,setJoinCode]=useState('');
  // Bloqueos por grupo — se restauran desde localStorage para sobrevivir recargas
  const [locks,setLocks]=useState(()=>{
    try{
      const saved=localStorage.getItem('wc2026_locks_'+(user?.id||''));
      const p=saved?JSON.parse(saved):null;
      if(p && typeof p==='object') return p;
    }catch(e){}
    return {};
  });
  const [confirmLock,setConfirmLock]=useState(false);
  const [copied,setCopied]=useState(false);
  const [joinErr,setJoinErr]=useState('');
  // Chat state per group
  // Chats vacíos — se llenarán con mensajes reales de los usuarios
  const [chats,setChats]=useState({});
  const [chatInput,setChatInput]=useState('');
  const [creatingGroup,setCreatingGroup]=useState(false);
  const [createErr,setCreateErr]=useState('');
  const [confirmDelete,setConfirmDelete]=useState(false);
  const chatEndRef=useRef(null);
  const [showPago,setShowPago]=useState(false);

  // Poll server for new chat messages every 3 seconds (WhatsApp-style)
  useEffect(()=>{
    if(!selGroup?.code) return;
    const gid=selGroup.id;
    const grpCode=selGroup.code;
    let lastTs=0;

    const fetchMsgs=async()=>{
      try{
        const res=await fetch('/api/chat/'+grpCode+'?since='+lastTs);
        if(!res.ok) return;
        const data=await res.json();
        if(data.msgs?.length>0){
          const newMsgs=data.msgs.map(m=>({...m,col:
            m.uid===user?.id?'var(--gold)':'var(--acc)'}));
          setChats(prev=>{
            const existing=prev[gid]||[];
            const existIds=new Set(existing.map(m=>m.id));
            const toAdd=newMsgs.filter(m=>!existIds.has(m.id));
            if(toAdd.length===0) return prev;
            const merged=[...existing,...toAdd].sort((a,b)=>(a.ts||0)-(b.ts||0));
            return{...prev,[gid]:merged};
          });
          lastTs=Math.max(...newMsgs.map(m=>m.ts||0));
          setTimeout(()=>chatEndRef.current?.scrollIntoView({behavior:'smooth'}),80);
        }
      }catch(e){}
    };

    fetchMsgs(); // immediate load
    const interval=setInterval(fetchMsgs,15000); // poll every 15s (ahorra 80% lecturas)
    return()=>clearInterval(interval);
  },[selGroup?.code]);
  if(!credito&&creditoLoading) return(
    <div className="scr fin" style={{display:'flex',alignItems:'center',justifyContent:'center',flexDirection:'column',gap:12}}>
      <div style={{width:32,height:32,border:'3px solid var(--gold)',borderTopColor:'transparent',borderRadius:'50%',animation:'spin .8s linear infinite'}}/>
      <div style={{fontSize:13,color:'var(--muted)'}}>{t.grp_verifying}</div>
    </div>
  );
  if(!credito&&showPago) return <PagoScreen onExito={()=>{setShowPago(false);onPagar();}} onRecheckAccess={onRecheckAccess} user={user}/>;
  if(!credito) return(
    <div className="scr fin" style={{display:'flex',flexDirection:'column',
      alignItems:'center',justifyContent:'center',padding:'32px 24px',
      textAlign:'center',
      background:'radial-gradient(ellipse at 50% 30%,rgba(79,142,247,.1) 0%,transparent 60%)'}}>
      <div style={{fontSize:56,marginBottom:16}}>👥</div>
      <div style={{fontFamily:'var(--ff)',fontSize:28,letterSpacing:2,marginBottom:8}}>
        {t.grp_private}
      </div>
      <div style={{fontSize:13,color:'var(--muted)',lineHeight:1.8,marginBottom:24,maxWidth:280}}>
        {t.grp_desc}
        <br/><br/>
        <strong style={{color:'var(--txt)'}}>{t.grp_requires}</strong> {t.grp_to_access}
      </div>
      <div style={{background:'rgba(var(--gold-rgb),.08)',borderRadius:16,
        border:'1px solid rgba(var(--gold-rgb),.25)',padding:'16px 20px',marginBottom:20,width:'100%',maxWidth:300}}>
        <div style={{fontFamily:'var(--ff)',fontSize:22,color:'var(--gold)',marginBottom:4}}>
          🪙 {t.grp_coins}
        </div>
        <div style={{fontSize:12,color:'var(--dim)'}}>
          {t.grp_full_access}
        </div>
        <div style={{fontSize:24,fontWeight:800,color:'var(--gold)',marginTop:6}}>$30 MXN</div>
      </div>
      {onRecheckAccess&&(
        <div style={{marginBottom:10,width:'100%',maxWidth:300}}>
          <button onClick={onRecheckAccess}
            style={{width:'100%',background:'rgba(79,142,247,.12)',border:'1px solid rgba(79,142,247,.3)',
              color:'var(--acc)',borderRadius:12,padding:'10px',fontSize:12,
              cursor:'pointer',fontFamily:'var(--fb)',fontWeight:700}}>
            🔍 {t.grp_recheck}
          </button>
        </div>
      )}
      <button className="btn" onClick={()=>setShowPago(true)} style={{maxWidth:300,width:'100%'}}>
        💳 {t.grp_pay_access}
      </button>
      <div style={{fontSize:11,color:'var(--muted)',marginTop:12}}>
        {t.grp_one_time}
      </div>
    </div>
  );


  // ── Helper functions ──────────────────────────────────────────
  const deleteGroup=async(grp)=>{
    try{
      const ctrl=new AbortController();
      setTimeout(()=>ctrl.abort(),8000);
      await fetch('/api/groups/'+grp.code,{method:'DELETE',signal:ctrl.signal});
    }catch(e){ console.warn('deleteGroup error:',e); }
    // Remove from local list regardless
    setGroups(p=>p.filter(g=>g.code!==grp.code));
    setConfirmDelete(false);
    setView('list');
    setSelGroup(null);
  };
  // Generate unique group code
  const genCode=()=>{
    const chars='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let c='WC26-';
    for(let i=0;i<5;i++) c+=chars[Math.floor(Math.random()*chars.length)];
    return c;
  };
  // Navigate to group detail — refresca miembros desde el servidor al abrir
  const goDetail=(g)=>{
    setSelGroup(g);setDtab('ranking');setView('detail');
    // Refrescar datos del grupo para ver miembros actualizados
    if(g.code&&g.code!=='WC26-AMIGOS'){
      fetch('/api/groups/'+encodeURIComponent(g.code))
        .then(r=>r.ok?r.json():null)
        .then(data=>{
          if(data?.found&&data.group){
            const fresh=data.group;
            setSelGroup(fresh);
            setGroups(p=>p.map(x=>x.code===fresh.code?fresh:x));
          }
        })
        .catch(()=>{});
    }
  };

  const sendMsg=(gid)=>{
    const txt=chatInput.trim();
    if(!txt)return;
    const myName=user?.name||'Tú';
    const grpCode=selGroup?.code||gid;
    const msg={id:'cm_'+Date.now()+'_'+Math.random().toString(36).slice(2,6),
      uid:user?.id||'user',name:myName,ini:myName[0].toUpperCase(),
      col:'var(--gold)',text:txt,ts:Date.now()};
    // 1. Optimistic update — show immediately
    setChats(prev=>({...prev,[gid]:[...(prev[gid]||[]),msg]}));
    setChatInput('');
    setTimeout(()=>chatEndRef.current?.scrollIntoView({behavior:'smooth'}),50);
    // 2. Save via server API (Firebase Admin — no restrictions)
    fetch('/api/chat/'+grpCode,{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({id:msg.id,uid:user?.id||'anon',name:myName,text:txt,ts:msg.ts})
    }).catch(e=>console.warn('sendMsg error:',e));
  };


  const createGroup=async()=>{
    if(!newName.trim())return;
    setCreatingGroup(true);
    setCreateErr('');
    const g={id:'g_'+Date.now(),name:newName.trim(),desc:newDesc.trim(),
      code:genCode(),created:Date.now(),members:[{id:user?.id||'anon',name:user?.name||'Usuario',
        ini:(user?.name||'U')[0].toUpperCase(),joined:Date.now()}],
      ownerId:user?.id||''};

    // Use Railway server API with 10s timeout
    try{
      const ctrl=new AbortController();
      const timer=setTimeout(()=>ctrl.abort(),10000);
      const res=await fetch('/api/groups',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify(g),
        signal:ctrl.signal,
      });
      clearTimeout(timer);
      const data=await res.json();
      if(!res.ok) throw new Error(data.error||'Error del servidor ('+res.status+')');
      setGroups(p=>[...p,g]);
      setNewName('');setNewDesc('');
      setCreatingGroup(false);
      goDetail(g);
    }catch(e){
      console.error('createGroup error:',e);
      const msg=e.name==='AbortError'?'Tiempo agotado. Verifica tu conexión.':e.message;
      setCreateErr('❌ '+msg);
      setCreatingGroup(false);
    }
  };

  // ── Grupo demo con 15 miembros simulados ──
  const DEMO_GROUP={
    id:'demo-wc26-amigos',code:'WC26-AMIGOS',
    name:'Los Compadres del Futbol 🌟',
    desc:'Grupo de ejemplo con simulación real de puntos',
    created:Date.now()-86400000*15,
    ownerId:'dm1',
    members:[
      {id:'dm1', name:'Carlos García',    ini:'C', col:'var(--gold)', pts:247, locked:true, lockedAt:Date.now()-86400000*8, bets:[], correct:62, total:72},
      {id:'dm2', name:'María Rodríguez',  ini:'M', col:'#FF6B6B', pts:231, locked:true, lockedAt:Date.now()-86400000*8, bets:[], correct:58, total:72},
      {id:'dm3', name:'Javier López',     ini:'J', col:'#4ECDC4', pts:218, locked:true, lockedAt:Date.now()-86400000*7, bets:[], correct:55, total:72},
      {id:'dm4', name:'Diana Torres',     ini:'D', col:'#A855F7', pts:203, locked:true, lockedAt:Date.now()-86400000*7, bets:[], correct:51, total:72},
      {id:'dm5', name:'Roberto Jiménez', ini:'R', col:'#3B82F6', pts:195, locked:true, lockedAt:Date.now()-86400000*6, bets:[], correct:49, total:72},
      {id:'dm6', name:'Patricia Núñez',  ini:'P', col:'#10B981', pts:187, locked:true, lockedAt:Date.now()-86400000*6, bets:[], correct:47, total:72},
      {id:'dm7', name:'Miguel Ángel F.', ini:'M', col:'#F59E0B', pts:176, locked:true, lockedAt:Date.now()-86400000*5, bets:[], correct:44, total:72},
      {id:'dm8', name:'Carmen Vázquez',  ini:'C', col:'#EF4444', pts:164, locked:true, lockedAt:Date.now()-86400000*5, bets:[], correct:41, total:72},
      {id:'dm9', name:'Alejandro Cruz',  ini:'A', col:'#8B5CF6', pts:152, locked:true, lockedAt:Date.now()-86400000*4, bets:[], correct:38, total:72},
      {id:'dm10',name:'Isabella Moreno', ini:'I', col:'#06B6D4', pts:143, locked:true, lockedAt:Date.now()-86400000*4, bets:[], correct:36, total:72},
      {id:'dm11',name:'Eduardo Vargas',  ini:'E', col:'#84CC16', pts:131, locked:true, lockedAt:Date.now()-86400000*3, bets:[], correct:33, total:72},
      {id:'dm12',name:'Valentina Ruiz',  ini:'V', col:'#F97316', pts:119, locked:true, lockedAt:Date.now()-86400000*3, bets:[], correct:30, total:72},
      {id:'dm13',name:'Francisco Medina',ini:'F', col:'#6366F1', pts:108, locked:true, lockedAt:Date.now()-86400000*2, bets:[], correct:27, total:72},
      {id:'dm14',name:'Daniela Herrera', ini:'D', col:'#EC4899', pts:94,  locked:true, lockedAt:Date.now()-86400000*2, bets:[], correct:24, total:72},
      {id:'dm15',name:'Antonio Guerrero',ini:'A', col:'#78716C', pts:79,  locked:true, lockedAt:Date.now()-86400000*1, bets:[], correct:20, total:72},
    ]
  };

  const joinGroup=async()=>{
    const code=joinCode.trim().toUpperCase();
    if(!code)return;
    // Grupo demo local
    if(code==='WC26-AMIGOS'){
      setGroups(p=>[...p.filter(x=>x.code!==code),DEMO_GROUP]);
      setJoinErr('');goDetail(DEMO_GROUP);setJoinCode('');return;
    }
    // Check local first (fast)
    const found=groups.find(g=>g.code===code);
    if(found){setJoinErr('');goDetail(found);setJoinCode('');return;}
    // Search via Railway server API
    try{
      setJoinErr('🔍 Buscando grupo...');
      const ctrl=new AbortController();
      const timer=setTimeout(()=>ctrl.abort(),10000);
      const res=await fetch('/api/groups/'+encodeURIComponent(code),{signal:ctrl.signal});
      clearTimeout(timer);
      const data=await res.json();
      if(!res.ok) throw new Error(data.error||'Error del servidor');
      if(data.found&&data.group){
        let g=data.group;
        // Registrar al usuario como miembro en el servidor
        try{
          const mr=await fetch('/api/groups/'+encodeURIComponent(code)+'/members',{
            method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({
              id:user?.id||'anon',name:user?.name||'Usuario',
              ini:(user?.name||'U')[0].toUpperCase(),
              col:'#4F8EF7',
            }),
          });
          if(mr.ok){const md=await mr.json();if(md.group) g=md.group;}
        }catch(e){console.warn('add member error:',e);}
        setGroups(p=>[...p.filter(x=>x.code!==g.code),g]);
        setJoinErr('');goDetail(g);setJoinCode('');
      } else {
        setJoinErr('❌ Código no encontrado. Verifica que sea exacto.');
      }
    }catch(e){
      const msg=e.name==='AbortError'?'Tiempo agotado. Verifica tu conexión.':e.message;
      setJoinErr('⚠️ '+msg);
    }
  };

  const lockBets=gid=>{
    const lockedAt=Date.now();
    const nextLocks={...locks,[gid]:{bets:[...userBets],lockedAt}};
    setLocks(nextLocks);
    // Persistir el bloqueo en el dispositivo para que sobreviva recargas
    try{localStorage.setItem('wc2026_locks_'+(user?.id||''),JSON.stringify(nextLocks));}catch(e){}
    setConfirmLock(false);
    // Paso 1: persistir los pronósticos bloqueados en el servidor para que el resto
    // del grupo pueda verlos. Solo grupos reales (el demo WC26-AMIGOS es local).
    const code=selGroup?.code;
    if(code && code!=='WC26-AMIGOS' && user?.id){
      const bets=userBets.map(b=>({id:b.id,category:b.category,selection:b.selection,odds:b.odds,ts:b.ts}));
      const body=JSON.stringify({
        id:user.id, name:user.name||'Usuario',
        ini:(user.name||'U')[0].toUpperCase(), col:'#4F8EF7',
        bets, lockedAt,
      });
      const url='/api/groups/'+encodeURIComponent(code)+'/lock';
      // Reintentar hasta 3 veces si el servidor no responde OK (404 transitorio, red, etc.)
      const postLock=async(attempt=1)=>{
        try{
          const res=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body});
          if(res.ok) return;
          if(attempt<3){ await new Promise(r=>setTimeout(r,1500)); return postLock(attempt+1); }
          console.warn('lock persist: servidor respondió',res.status);
        }catch(e){
          if(attempt<3){ await new Promise(r=>setTimeout(r,1500)); return postLock(attempt+1); }
          console.warn('lock persist error:',e);
        }
      };
      postLock();
    }
  };

  const isLocked=gid=>!!locks[gid];

  const getUserEntry=(gid,g)=>{
    const l=locks[gid];
    const uid=user?.id||'anon';
    // Buscar MI member real en el grupo del servidor (trae pts y locked reales).
    // Match por id (uid Auth o legacy), email o nombre — robusto a migraciones.
    const myEmail=(user?.email||'').toLowerCase().trim();
    const myName =(user?.name||'').toLowerCase().trim();
    const mine=(g?.members||[]).find(m=>
      m.id===uid ||
      (m.email&&m.email.toLowerCase().trim()===myEmail&&myEmail) ||
      (m.name&&m.name.toLowerCase().trim()===myName&&myName)
    );
    return{
      id:'user',
      name:user?.name||'Tú',
      ini:(user?.name||'U')[0].toUpperCase(),
      col:'var(--gold)',
      // pts y locked vienen del servidor (member real); si no existe, de locks local
      pts: mine?.pts!=null ? mine.pts : 0,
      ptsLiga: mine?.ptsLiga!=null ? mine.ptsLiga : 0,
      locked: mine?.locked!=null ? !!mine.locked : !!l,
      lockedAt: mine?.lockedAt || l?.lockedAt || null,
      bets:l?(l.bets||[]).map(b=>({id:b.id,cat:b.category,sel:b.selection,odds:b.odds})):[],
    };
  };

  const getAllMembers=(g,gid)=>{
    const ue=getUserEntry(gid,g);
    const uid=user?.id||'anon';
    const myEmail=(user?.email||'').toLowerCase().trim();
    const myName =(user?.name||'').toLowerCase().trim();
    // Excluir mi member real (por id/email/nombre) para no duplicarme, y añadir mi entrada
    const others=(g.members||[]).filter(m=>{
      if(m.id===uid||m.id==='user') return false;
      if(myEmail&&m.email&&m.email.toLowerCase().trim()===myEmail) return false;
      if(myName&&m.name&&m.name.toLowerCase().trim()===myName) return false;
      return true;
    });
    const esLiga=torneoId==='ligamxAp2026';
    return [...others,ue]
      .map(m=>({...m, pts: esLiga ? (m.ptsLiga||0) : (m.pts||0)}))
      .sort((a,b)=>(b.pts||0)-(a.pts||0));
  };

  const BackBtn=({to})=>(
    <button onClick={()=>{setView(to);setJoinErr('');}}
      style={{background:'rgba(255,255,255,.1)',border:'none',color:'#fff',width:36,height:36,
        borderRadius:10,cursor:'pointer',fontSize:20,display:'flex',alignItems:'center',
        justifyContent:'center',flexShrink:0}}>←</button>
  );

  // ── LIST ──
  const [membersModal,setMembersModal]=useState(null); // grupo cuyo modal de miembros está abierto

  if(view==='list')return(
    <div className="scr fin">
      {/* Header compacto */}
      <div style={{padding:'14px 16px 6px',display:'flex',alignItems:'center',justifyContent:'space-between'}}>
        <div style={{fontFamily:'var(--ff)',fontSize:24,letterSpacing:2}}>{t('nav_groups').toUpperCase()}</div>
        <div style={{display:'flex',gap:8}}>
          <button onClick={()=>setView('join')}
            style={{background:'var(--surf)',color:'var(--txt)',border:'1.5px solid var(--br)',
              borderRadius:10,padding:'8px 12px',fontFamily:'var(--fb)',fontSize:12,fontWeight:700,cursor:'pointer'}}>
            🔗 {t('join_group')}
          </button>
          <button onClick={()=>setView('create')}
            style={{background:'var(--gold)',color:'#000',border:'none',borderRadius:10,
              padding:'8px 14px',fontFamily:'var(--ff)',fontSize:14,letterSpacing:.5,cursor:'pointer'}}>
            + {t('create_group')}
          </button>
        </div>
      </div>

      {/* Lista compacta */}
      <div style={{padding:'6px 12px 16px'}}>
        {groups.length===0&&(
          <div style={{textAlign:'center',padding:'32px 16px',color:'var(--muted)',fontSize:13}}>
            No tienes grupos aún.<br/>
            <span style={{fontSize:11,color:'var(--dim)'}}>Crea uno o únete con un código.</span>
          </div>
        )}
        {groups.map(g=>{
          const locked=isLocked(g.id);
          const allM=getAllMembers(g,g.id);
          const leader=allM[0];
          return(
            <div key={g.id}
              style={{background:'var(--surf)',borderRadius:12,border:'1px solid var(--br)',
                marginBottom:8,overflow:'hidden'}}>
              {/* Fila principal — toca para entrar al detalle */}
              <div onClick={()=>goDetail(g)}
                style={{padding:'10px 12px',display:'flex',alignItems:'center',gap:10,cursor:'pointer'}}>
                {/* Icono/inicial del grupo */}
                <div style={{width:40,height:40,borderRadius:10,flexShrink:0,
                  background:'rgba(var(--gold-rgb),.12)',border:'1px solid rgba(var(--gold-rgb),.2)',
                  display:'flex',alignItems:'center',justifyContent:'center',
                  fontFamily:'var(--ff)',fontSize:18,color:'var(--gold)'}}>
                  {(g.name||'G')[0].toUpperCase()}
                </div>
                {/* Info */}
                <div style={{flex:1,minWidth:0}}>
                  <div style={{fontWeight:700,fontSize:13,overflow:'hidden',
                    textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{g.name}</div>
                  <div style={{display:'flex',gap:6,alignItems:'center',marginTop:2}}>
                    <span style={{fontSize:9,background:'var(--surf2)',padding:'1px 6px',
                      borderRadius:8,color:'var(--dim)',fontFamily:'var(--ff)',letterSpacing:.5}}>
                      {g.code}
                    </span>
                    {locked
                      ?<span style={{fontSize:10,color:'var(--grn)',fontWeight:700}}>🔒 Guardado</span>
                      :<span style={{fontSize:10,color:'var(--gold)',fontWeight:700}}>✏️ Abierto</span>}
                  </div>
                </div>
                {/* Flecha */}
                <span style={{fontSize:16,color:'var(--muted)',flexShrink:0}}>›</span>
              </div>
              {/* Barra inferior — avatares + botón ver miembros */}
              <div style={{padding:'6px 12px 8px',borderTop:'1px solid rgba(255,255,255,.05)',
                display:'flex',alignItems:'center',justifyContent:'space-between'}}>
                {/* Avatares apilados */}
                <div style={{display:'flex',alignItems:'center',gap:0}}>
                  {allM.slice(0,6).map((m,i)=>(
                    <div key={m.id} title={m.name}
                      style={{width:22,height:22,borderRadius:'50%',flexShrink:0,
                        background:(m.col||'#4F8EF7')+'44',
                        border:'1.5px solid var(--surf)',
                        display:'flex',alignItems:'center',justifyContent:'center',
                        fontSize:8,fontWeight:800,color:'#fff',
                        marginLeft:i>0?-6:0,zIndex:6-i}}>
                      {(m.ini||'?')[0]}
                    </div>
                  ))}
                  {allM.length>6&&(
                    <div style={{width:22,height:22,borderRadius:'50%',flexShrink:0,
                      background:'var(--surf2)',border:'1.5px solid var(--surf)',
                      display:'flex',alignItems:'center',justifyContent:'center',
                      fontSize:7,fontWeight:700,color:'var(--muted)',marginLeft:-6}}>
                      +{allM.length-6}
                    </div>
                  )}
                  <span style={{fontSize:10,color:'var(--muted)',marginLeft:8}}>
                    {allM.length} miembro{allM.length!==1?'s':''}
                  </span>
                </div>
                {/* Botón ver miembros */}
                <button
                  onClick={e=>{e.stopPropagation();setMembersModal({g,allM});}}
                  style={{background:'rgba(79,142,247,.12)',border:'1px solid rgba(79,142,247,.2)',
                    color:'var(--acc)',borderRadius:8,padding:'4px 10px',fontSize:11,
                    fontWeight:700,cursor:'pointer',fontFamily:'var(--fb)'}}>
                  👥 Ver
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* ── MODAL DE MIEMBROS ── */}
      {membersModal&&(
        <div onClick={()=>setMembersModal(null)}
          style={{position:'fixed',inset:0,zIndex:100,background:'rgba(0,0,0,.65)',
            backdropFilter:'blur(4px)',display:'flex',alignItems:'flex-end',justifyContent:'center',
            padding:'0 0 76px'}}>
          <div onClick={e=>e.stopPropagation()}
            style={{width:'min(420px,96vw)',background:'var(--surf)',
              borderRadius:'16px 16px 12px 12px',border:'1px solid var(--br)',
              overflow:'hidden',boxShadow:'0 -8px 40px rgba(0,0,0,.6)',maxHeight:'70vh',
              display:'flex',flexDirection:'column'}}>
            {/* Cabecera del modal */}
            <div style={{padding:'14px 16px 12px',borderBottom:'1px solid var(--br)',
              display:'flex',alignItems:'center',justifyContent:'space-between',flexShrink:0}}>
              <div>
                <div style={{fontFamily:'var(--ff)',fontSize:16,letterSpacing:1,color:'var(--txt)'}}>
                  {membersModal.g.name}
                </div>
                <div style={{fontSize:11,color:'var(--muted)',marginTop:2}}>
                  {membersModal.allM.length} miembro{membersModal.allM.length!==1?'s':''} · {membersModal.g.code}
                </div>
              </div>
              <button onClick={()=>setMembersModal(null)}
                style={{background:'rgba(255,255,255,.1)',border:'none',color:'var(--txt)',
                  borderRadius:8,width:30,height:30,cursor:'pointer',fontSize:14,
                  display:'flex',alignItems:'center',justifyContent:'center'}}>✕</button>
            </div>
            {/* Lista de miembros */}
            <div style={{overflowY:'auto',flex:1}}>
              {membersModal.allM.length===0&&(
                <div style={{padding:'24px',textAlign:'center',color:'var(--muted)',fontSize:13}}>
                  Sin miembros aún
                </div>
              )}
              {membersModal.allM.map((m,i)=>(
                <div key={m.id} style={{display:'flex',alignItems:'center',gap:10,
                  padding:'10px 16px',borderBottom:'1px solid rgba(255,255,255,.05)',
                  background:m.id==='user'?'rgba(var(--gold-rgb),.03)':'transparent'}}>
                  {/* Posición */}
                  <div style={{width:22,flexShrink:0,textAlign:'center',fontSize:11,
                    color:i===0?'var(--gold)':i===1?'#C0C0C0':i===2?'#CD7F32':'var(--muted)',fontWeight:700}}>
                    {i===0?'🥇':i===1?'🥈':i===2?'🥉':i+1}
                  </div>
                  {/* Avatar */}
                  <div style={{width:36,height:36,borderRadius:'50%',flexShrink:0,
                    background:(m.col||'#4F8EF7')+'30',
                    border:`2px solid ${(m.col||'#4F8EF7')}60`,
                    display:'flex',alignItems:'center',justifyContent:'center',
                    fontFamily:'var(--ff)',fontSize:14,color:'#fff'}}>
                    {m.ini||'?'}
                  </div>
                  {/* Nombre e info */}
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{fontSize:13,fontWeight:700,overflow:'hidden',
                      textOverflow:'ellipsis',whiteSpace:'nowrap',display:'flex',alignItems:'center',gap:5}}>
                      {m.name}
                      {m.id==='user'&&<span style={{fontSize:8,background:'rgba(var(--gold-rgb),.15)',
                        color:'var(--gold)',padding:'1px 5px',borderRadius:8,fontWeight:700,flexShrink:0}}>TÚ</span>}
                    </div>
                    <div style={{fontSize:10,color:'var(--muted)',marginTop:1}}>
                      {m.locked?`🔒 Guardado ${new Date(m.lockedAt).toLocaleDateString('es',{day:'numeric',month:'short'})}`:'✏️ Sin guardar'}
                    </div>
                  </div>
                  {/* Puntos */}
                  <div style={{textAlign:'right',flexShrink:0}}>
                    <div style={{fontFamily:'var(--ff)',fontSize:20,lineHeight:1,
                      color:i===0?'var(--gold)':i===1?'#C0C0C0':i===2?'#CD7F32':'var(--txt)'}}>
                      {m.pts||0}
                    </div>
                    <div style={{fontSize:8,color:'var(--muted)',fontWeight:700}}>PTS</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );

  // ── CREATE ──
  if(view==='create')return(
    <div className="scr fin">
      <div style={{display:'flex',alignItems:'center',gap:10,padding:'18px 16px 10px'}}>
        <BackBtn to="list"/>
        <div>
          <div style={{fontFamily:'var(--ff)',fontSize:22,letterSpacing:1}}>CREAR GRUPO</div>
          <div style={{fontSize:12,color:'var(--muted)'}}>Invita a tus amigos</div>
        </div>
      </div>
      <div style={{padding:'4px 20px 24px',display:'flex',flexDirection:'column',gap:12}}>
        <div>
          <div style={{fontSize:11,color:'var(--muted)',marginBottom:5,fontWeight:700}}>NOMBRE *</div>
          <input className="inp" placeholder="Ej. Los Compadres del Futbol"
            value={newName} onChange={e=>setNewName(e.target.value)}/>
        </div>
        <div>
          <div style={{fontSize:11,color:'var(--muted)',marginBottom:5,fontWeight:700}}>DESCRIPCIÓN (opcional)</div>
          <input className="inp" placeholder="Describe tu grupo..."
            value={newDesc} onChange={e=>setNewDesc(e.target.value)}/>
        </div>
        <div style={{background:'var(--surf)',borderRadius:12,padding:14,border:'1px solid var(--br)'}}>
          <div style={{fontSize:11,fontWeight:700,color:'var(--muted)',marginBottom:8,letterSpacing:.5}}>📋 REGLAS AUTOMÁTICAS</div>
          {['🔒 Los pronósticos se bloquean al confirmarlos',
            '🚫 No se pueden modificar una vez guardados',
            '👁️ Solo ves los pronósticos ajenos después de guardar los tuyos',
            '🏆 Puntos calculados automáticamente por resultados',
            '📊 Reporte completo disponible para todos'].map(r=>(
            <div key={r} style={{fontSize:12,color:'var(--dim)',padding:'4px 0',
              borderBottom:'1px solid rgba(255,255,255,.04)',lineHeight:1.5}}>{r}</div>
          ))}
        </div>
        {createErr&&<div style={{margin:'0 0 8px',padding:'10px 14px',
          background:'rgba(200,16,46,.1)',border:'1px solid rgba(200,16,46,.3)',
          borderRadius:10,fontSize:12,color:'#FC8181',lineHeight:1.5}}>
          {createErr}
        </div>}
        <button className="btn" onClick={createGroup}
          disabled={creatingGroup}
          style={{opacity:newName.trim()&&!creatingGroup?1:0.5,marginTop:4}}>
          {creatingGroup?'⏳ Guardando en Firestore...':'CREAR GRUPO'}
        </button>
      </div>
    </div>
  );

  // ── JOIN ──
  if(view==='join')return(
    <div className="scr fin">
      <div style={{display:'flex',alignItems:'center',gap:10,padding:'18px 16px 10px'}}>
        <BackBtn to="list"/>
        <div>
          <div style={{fontFamily:'var(--ff)',fontSize:22,letterSpacing:1}}>UNIRSE A GRUPO</div>
          <div style={{fontSize:12,color:'var(--muted)'}}>Ingresa el código que te compartieron</div>
        </div>
      </div>
      <div style={{padding:'4px 20px 24px',display:'flex',flexDirection:'column',gap:12}}>
        <input className="inp" placeholder="Ej. WC26-K7X9"
          value={joinCode} onChange={e=>{setJoinCode(e.target.value.toUpperCase());setJoinErr('');}}
          style={{textAlign:'center',fontSize:22,letterSpacing:4,fontFamily:'var(--ff)'}}/>
        {joinErr&&<div style={{background:'rgba(200,16,46,.1)',border:'1px solid rgba(200,16,46,.25)',
          borderRadius:10,padding:'9px 14px',fontSize:12,color:'#FC8181',textAlign:'center'}}>⚠️ {joinErr}</div>}
        <button className="btn" onClick={joinGroup} style={{opacity:joinCode.trim()?1:0.45}}>
          UNIRSE AL GRUPO
        </button>
        <div style={{background:'rgba(79,142,247,.07)',borderRadius:10,padding:12,
          border:'1px solid rgba(79,142,247,.15)',fontSize:12,color:'var(--dim)',textAlign:'center',lineHeight:1.6}}>
          💡 Prueba el código <strong style={{color:'var(--gold)',letterSpacing:2}}>WC26-AMIGOS</strong><br/>
          para ver un grupo de ejemplo con amigos
        </div>
      </div>
    </div>
  );

  // ── DETAIL ──
  if(view==='detail'&&selGroup){
    const gid=selGroup.id;
    const locked=isLocked(gid);
    const lock=locks[gid];
    const allM=getAllMembers(selGroup,gid);
    const userEntry=getUserEntry(gid,selGroup);
    const allCats=[...new Set(allM.flatMap(m=>(m.bets||[]).map(b=>b.cat)))];

    const POINTS_INFO=[
      ['1X2 correcto','3 pts × cuota'],
      ['Campeón del Mundo','20 pts × cuota'],
      ['Bota de Oro','15 pts × cuota'],
      ['Balón de Oro','12 pts × cuota'],
      ['Ganador de Grupo','5 pts × cuota'],
      ['Mejor Goleador 1°','15 pts × cuota'],
      ['Mejor Goleador 2°','4 pts × cuota'],
      ['Mejor Goleador 3°','5 pts × cuota'],
    ];

    const esLiga=torneoId==='ligamxAp2026';
    const visibleTabs=[
      ['ranking','🏆 Ranking'],
      ...(esLiga?[]:[['chat','💬 Chat']]),
      ...(esLiga?[]:[['pronosticos','🔮 Pronósticos']]),
      ...(locked?[...(esLiga?[]:[['todos','👥 Ver Todos'],['reporte','📊 Reporte']])]:[['info','ℹ️ Info']]),
    ];

    return(
      <div style={{height:'100%',display:'flex',flexDirection:'column',background:'var(--bg)'}}>
        {/* Header */}
        <div style={{background:'var(--surf)',borderBottom:'1px solid var(--br)',flexShrink:0}}>
          <div style={{display:'flex',alignItems:'center',gap:10,padding:'11px 16px'}}>
            <BackBtn to="list"/>
            <div style={{flex:1,minWidth:0}}>
              <div style={{fontFamily:'var(--ff)',fontSize:16,letterSpacing:.5,overflow:'hidden',
                textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{selGroup.name}</div>
              <div style={{fontSize:11,color:'var(--muted)'}}>{allM.length} miembros</div>
            </div>
            <button onClick={()=>{setCopied(true);setTimeout(()=>setCopied(false),2000);}}
              style={{background:copied?'rgba(30,198,108,.12)':'rgba(255,255,255,.07)',
                border:`1px solid ${copied?'rgba(30,198,108,.3)':'var(--br)'}`,
                color:copied?'var(--grn)':'var(--dim)',borderRadius:9,padding:'6px 10px',
                cursor:'pointer',fontSize:11,fontWeight:700,fontFamily:'var(--fb)',transition:'all .2s',flexShrink:0}}>
              {copied?'✓ Copiado!':selGroup.code+' 📋'}
            </button>
            {selGroup.ownerId===user?.id&&(
              <button onClick={()=>setConfirmDelete(true)}
                style={{background:'rgba(200,16,46,.1)',border:'1px solid rgba(200,16,46,.3)',
                  color:'#FC8181',borderRadius:9,padding:'6px 8px',cursor:'pointer',
                  fontSize:15,flexShrink:0}} title="Eliminar grupo">🗑️</button>
            )}
            {/* Confirm delete dialog */}
            {confirmDelete&&(
              <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,.7)',
                zIndex:100,display:'flex',alignItems:'center',justifyContent:'center',
                padding:'0 24px'}}>
                <div style={{background:'var(--surf)',borderRadius:18,padding:24,
                  maxWidth:320,width:'100%',border:'1px solid rgba(200,16,46,.3)'}}>
                  <div style={{fontSize:32,textAlign:'center',marginBottom:12}}>🗑️</div>
                  <div style={{fontFamily:'var(--ff)',fontSize:18,textAlign:'center',
                    marginBottom:8,letterSpacing:1}}>{t.delete_group}</div>
                  <div style={{fontSize:13,color:'var(--muted)',textAlign:'center',
                    lineHeight:1.6,marginBottom:20}}>
                    ¿Estás seguro que quieres eliminar <strong style={{color:'var(--txt)'}}>"{selGroup.name}"</strong>?
                    <br/>Esta acción no se puede deshacer y se perderá el historial del chat.
                  </div>
                  <div style={{display:'flex',gap:10}}>
                    <button onClick={()=>setConfirmDelete(false)}
                      style={{flex:1,background:'var(--surf2)',border:'1px solid var(--br)',
                        color:'var(--txt)',borderRadius:10,padding:'11px',fontSize:13,
                        fontWeight:700,cursor:'pointer',fontFamily:'var(--fb)'}}>
                      Cancelar
                    </button>
                    <button onClick={()=>deleteGroup(selGroup)}
                      style={{flex:1,background:'rgba(200,16,46,.15)',
                        border:'1px solid rgba(200,16,46,.4)',color:'#FC8181',
                        borderRadius:10,padding:'11px',fontSize:13,
                        fontWeight:700,cursor:'pointer',fontFamily:'var(--fb)'}}>
                      🗑️ Eliminar
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
          <div style={{display:'flex',gap:7,padding:'0 16px 11px',overflowX:'auto'}}>
            {visibleTabs.map(([k,l])=>(
              <button key={k} className={`tpill ${dtab===k?'on':''}`} onClick={()=>setDtab(k)}>{l}</button>
            ))}
          </div>
        </div>

        {/* Content */}
        <div style={{flex:1,overflowY:'auto',paddingBottom:90}}>

          {/* ── Ranking ── */}
          {dtab==='ranking'&&(
            <div>
              {allM.length===0&&(
                <div style={{textAlign:'center',padding:'40px 24px',color:'var(--muted)'}}>
                  <div style={{fontSize:36,marginBottom:10}}>👥</div>
                  <div style={{fontSize:13,fontWeight:600,marginBottom:6}}>{t.no_members}</div>
                  <div style={{fontSize:12}}>Comparte el código <strong style={{color:'var(--gold)'}}>{selGroup.code}</strong></div>
                </div>
              )}
              {allM.map((m,i)=>{
                const topPts=allM[0]?.pts||1;
                const pct=Math.round(((m.pts||0)/topPts)*100);
                const acc=m.correct!=null&&m.total?Math.round((m.correct/m.total)*100):null;
                return(
                <div key={m.id} className={i===0?'leader-glow':''} style={{padding:'10px 16px',borderBottom:i===0?'none':'1px solid rgba(255,255,255,.04)',
                  background:m.id==='user'?'rgba(var(--gold-rgb),.04)':'transparent'}}>
                  <div style={{display:'flex',alignItems:'center',gap:10}}>
                    {/* Posición */}
                    <div style={{width:28,height:28,borderRadius:'50%',flexShrink:0,
                      background:i===0?'rgba(var(--gold-rgb),.3)':i===1?'rgba(192,192,192,.2)':i===2?'rgba(205,127,50,.2)':'rgba(255,255,255,.07)',
                      display:'flex',alignItems:'center',justifyContent:'center',fontSize:i<3?14:11,fontWeight:800,color:i===0?'var(--gold)':'#fff'}}>
                      {i===0?'🥇':i===1?'🥈':i===2?'🥉':i+1}
                    </div>
                    {/* Avatar */}
                    <div style={{width:36,height:36,borderRadius:'50%',flexShrink:0,
                      background:(m.col||'#4F8EF7')+'30',border:`2px solid ${m.col||'#4F8EF7'}60`,
                      display:'flex',alignItems:'center',justifyContent:'center',
                      fontFamily:'var(--ff)',fontSize:14,color:'#fff',position:'relative'}}>
                      {m.ini}
                      <div style={{position:'absolute',bottom:-2,right:-2,background:'var(--surf)',
                        borderRadius:'50%',width:14,height:14,display:'flex',alignItems:'center',
                        justifyContent:'center',fontSize:7,border:'1px solid var(--br)'}}>
                        {m.locked?'🔒':'✏️'}
                      </div>
                    </div>
                    {/* Info */}
                    <div style={{flex:1,minWidth:0}}>
                      <div style={{fontWeight:700,fontSize:13,display:'flex',alignItems:'center',gap:5,marginBottom:2}}>
                        <span style={{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{m.name}</span>
                        {m.id==='user'&&<span style={{fontSize:8,background:'rgba(var(--gold-rgb),.15)',
                          color:'var(--gold)',padding:'1px 5px',borderRadius:8,fontWeight:700,flexShrink:0}}>{t.you}</span>}
                      </div>
                      {/* Barra de progreso relativa al 1° */}
                      <div style={{height:4,background:'rgba(255,255,255,.08)',borderRadius:2,marginBottom:3,overflow:'hidden'}}>
                        <div style={{height:'100%',borderRadius:2,
                          background:i===0?'var(--gold)':i===1?'#C0C0C0':i===2?'#CD7F32':'var(--acc)',
                          width:`${pct}%`,transition:'width .4s ease'}}/>
                      </div>
                      <div style={{fontSize:10,color:'var(--muted)',display:'flex',gap:8}}>
                        {acc!=null&&<span style={{color:'var(--grn)'}}>✓ {m.correct}/{m.total} ({acc}%)</span>}
                        <span>{m.locked?`🔒 ${new Date(m.lockedAt).toLocaleDateString('es',{day:'numeric',month:'short'})}`:'⚡ Sin guardar'}</span>
                      </div>
                    </div>
                    {/* Puntos */}
                    <div style={{textAlign:'right',flexShrink:0}}>
                      <div style={{fontFamily:'var(--ff)',fontSize:26,lineHeight:1,
                        color:i===0?'var(--gold)':i===1?'#C0C0C0':i===2?'#CD7F32':'var(--txt)'}}>{m.pts||0}</div>
                      <div style={{fontSize:8,color:'var(--muted)',fontWeight:700}}>PTS</div>
                    </div>
                  </div>
                </div>
                );
              })}
              {/* Points table — solo Mundial, oculto en Liga MX */}
              {torneoId!=='ligamxAp2026' && (
              <div style={{margin:'14px 16px',background:'var(--surf)',borderRadius:12,
                padding:14,border:'1px solid var(--br)'}}>
                <div style={{fontSize:11,fontWeight:700,color:'var(--muted)',marginBottom:9,letterSpacing:.5}}>
                  🏅 SISTEMA DE PUNTOS
                </div>
                {POINTS_INFO.map(([cat,pts])=>(
                  <div key={cat} style={{display:'flex',justifyContent:'space-between',
                    padding:'4px 0',borderBottom:'1px solid rgba(255,255,255,.04)',fontSize:12}}>
                    <span style={{color:'var(--dim)'}}>{cat}</span>
                    <span style={{color:'var(--gold)',fontWeight:700}}>{pts}</span>
                  </div>
                ))}
              </div>
              )}
            </div>
          )}

          {/* ── Mis Pronósticos ── */}
          {dtab==='pronosticos'&&(
            <div style={{padding:'12px 16px'}}>
              {locked?(
                <div style={{background:'rgba(30,198,108,.07)',border:'1px solid rgba(30,198,108,.22)',
                  borderRadius:12,padding:14,marginBottom:14,textAlign:'center'}}>
                  <div style={{fontSize:28,marginBottom:4}}>🔒</div>
                  <div style={{fontSize:14,fontWeight:700,color:'var(--grn)',marginBottom:4}}>Pronósticos Bloqueados</div>
                  <div style={{fontSize:11,color:'var(--dim)'}}>
                    {lock?.lockedAt ? new Date(lock.lockedAt).toLocaleDateString('es',{
                      weekday:'long',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'}) : '—'}
                  </div>
                  <div style={{fontSize:11,color:'var(--muted)',marginTop:6}}>
                    ✅ Ahora puedes ver los pronósticos de los demás miembros
                  </div>
                </div>
              ):(
                <div>
                  <div style={{background:'rgba(var(--gold-rgb),.07)',border:'1px solid rgba(var(--gold-rgb),.2)',
                    borderRadius:12,padding:12,marginBottom:12}}>
                    <div style={{fontSize:13,fontWeight:700,color:'var(--gold)',marginBottom:4}}>⚠️ Antes de guardar</div>
                    <div style={{fontSize:12,color:'var(--dim)',lineHeight:1.65}}>
                      Una vez que confirmes, tus pronósticos quedarán <strong style={{color:'var(--txt)'}}>bloqueados permanentemente</strong> para este grupo. No podrás modificarlos.
                    </div>
                  </div>
                  {userBets.length===0&&(
                    <div style={{background:'rgba(200,16,46,.07)',border:'1px solid rgba(200,16,46,.18)',
                      borderRadius:12,padding:12,marginBottom:12,textAlign:'center',fontSize:12,color:'#FC8181',lineHeight:1.5}}>
                      ⚠️ Aún no tienes pronósticos.<br/>
                      Ve a la sección <strong>🎰 Apuestas</strong> y haz tus predicciones primero.
                    </div>
                  )}
                </div>
              )}

              {(locked?(lock?.bets||[]):userBets).map((b,i)=>(
                <div key={(b.id||'')+i} style={{display:'flex',justifyContent:'space-between',
                  alignItems:'center',padding:'10px 13px',background:'var(--surf)',
                  borderRadius:11,marginBottom:7,border:'1px solid var(--br)'}}>
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{fontSize:11,color:'var(--muted)',fontWeight:600,marginBottom:1}}>{b.category||b.cat}</div>
                    <div style={{fontSize:13,fontWeight:700,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>→ {b.selection||b.sel}</div>
                  </div>
                  <div style={{display:'flex',alignItems:'center',gap:8,flexShrink:0}}>
                    <span style={{fontSize:13,fontWeight:700,color:'var(--gold)'}}>{b.odds}x</span>
                    {locked&&<span style={{fontSize:13}}>🔒</span>}
                  </div>
                </div>
              ))}

              {!locked&&userBets.length>0&&(
                <div style={{marginTop:14}}>
                  {!confirmLock?(
                    <button onClick={()=>setConfirmLock(true)}
                      style={{width:'100%',background:'var(--gold)',color:'#000',border:'none',
                        borderRadius:12,padding:15,fontFamily:'var(--ff)',fontSize:18,
                        letterSpacing:1,cursor:'pointer'}}>
                      🔒 GUARDAR Y BLOQUEAR PRONÓSTICOS
                    </button>
                  ):(
                    <div style={{background:'rgba(200,16,46,.08)',border:'1.5px solid rgba(200,16,46,.3)',
                      borderRadius:14,padding:16}}>
                      <div style={{fontSize:15,fontWeight:700,color:'#FC8181',marginBottom:8,textAlign:'center'}}>
                        ⚠️ ¿Confirmar bloqueo definitivo?
                      </div>
                      <div style={{fontSize:12,color:'var(--dim)',marginBottom:14,textAlign:'center',lineHeight:1.6}}>
                        Esta acción es <strong style={{color:'#FC8181'}}>IRREVERSIBLE</strong>.<br/>
                        Tus <strong style={{color:'var(--txt)'}}>{userBets.length} pronósticos</strong> quedarán bloqueados permanentemente para <strong style={{color:'var(--txt)'}}>{selGroup.name}</strong>.
                      </div>
                      <div style={{display:'flex',gap:10}}>
                        <button onClick={()=>setConfirmLock(false)}
                          style={{flex:1,background:'rgba(255,255,255,.08)',border:'1px solid var(--br)',
                            color:'var(--txt)',borderRadius:10,padding:'12px 8px',fontSize:13,
                            fontWeight:600,cursor:'pointer',fontFamily:'var(--fb)'}}>{t.cancel}</button>
                        <button onClick={()=>lockBets(gid)}
                          style={{flex:1,background:'var(--red)',border:'none',
                            color:'#fff',borderRadius:10,padding:'12px 8px',fontSize:13,
                            fontWeight:700,cursor:'pointer',fontFamily:'var(--fb)'}}>
                          🔒 Confirmar
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ── Ver Todos ── */}
          {dtab==='todos'&&locked&&(
            <div>
              <div style={{padding:'10px 16px 4px',fontSize:11,color:'var(--muted)',lineHeight:1.5}}>
                👁️ Visible porque ya guardaste tus pronósticos. Todos los datos son definitivos.
              </div>
              {allM.map((m,rank)=>(
                <div key={m.id} style={{margin:'8px 16px',background:'var(--surf)',borderRadius:14,
                  border:`1.5px solid ${m.id==='user'?'rgba(var(--gold-rgb),.3)':'var(--br)'}`,overflow:'hidden'}}>
                  <div style={{padding:'10px 14px',borderBottom:'1px solid var(--br)',
                    display:'flex',alignItems:'center',gap:10,
                    background:m.id==='user'?'rgba(var(--gold-rgb),.04)':'rgba(255,255,255,.015)'}}>
                    <span style={{fontSize:16}}>{rank===0?'🥇':rank===1?'🥈':rank===2?'🥉':'#'+(rank+1)}</span>
                    <div style={{width:36,height:36,borderRadius:'50%',background:m.col+'22',
                      border:`2px solid ${m.col}44`,display:'flex',alignItems:'center',
                      justifyContent:'center',fontSize:14,fontWeight:700,color:'#fff',flexShrink:0}}>{m.ini}</div>
                    <div style={{flex:1}}>
                      <div style={{fontSize:13,fontWeight:700}}>
                        {m.name}{m.id==='user'&&<span style={{marginLeft:6,fontSize:9,color:'var(--gold)'}}>· TÚ</span>}
                      </div>
                      <div style={{fontSize:11,color:'var(--muted)'}}>{(m.bets||[]).length} pronósticos · 🔒</div>
                    </div>
                    <div style={{fontFamily:'var(--ff)',fontSize:24,color:rank===0?'var(--gold)':'var(--txt)',textAlign:'right'}}>
                      {m.pts||0}<span style={{fontSize:9,color:'var(--muted)',fontFamily:'var(--fb)',fontWeight:600,display:'block'}}>PTS</span>
                    </div>
                  </div>
                  {(m.bets||[]).map((b,i)=>(
                    <div key={(b.id||'')+i} style={{display:'flex',justifyContent:'space-between',
                      padding:'7px 14px',borderBottom:'1px solid rgba(255,255,255,.03)',alignItems:'center'}}>
                      <div style={{flex:1,minWidth:0}}>
                        <div style={{fontSize:10,color:'var(--muted)',fontWeight:600}}>{b.cat||b.category}</div>
                        <div style={{fontSize:12,fontWeight:700,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',color:'var(--txt)'}}>{b.sel||b.selection}</div>
                      </div>
                      <span style={{fontSize:11,color:'var(--gold)',fontWeight:700,flexShrink:0}}>{b.odds}x</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}

          {/* ── Reporte ── */}
          {dtab==='reporte'&&locked&&(
            <div style={{padding:'12px 16px'}}>
              <div style={{fontSize:11,color:'var(--muted)',marginBottom:12,lineHeight:1.5}}>
                📊 Comparativa completa · pronóstico más popular destacado en 🟢
              </div>
              {allCats.map(cat=>{
                const preds=allM.map(m=>({m,b:(m.bets||[]).find(b=>(b.cat||b.category)===cat)})).filter(x=>x.b);
                if(!preds.length)return null;
                const counts={};
                preds.forEach(({b})=>{const s=b.sel||b.selection;counts[s]=(counts[s]||0)+1;});
                const top=Object.entries(counts).sort((a,b)=>b[1]-a[1])[0][0];
                return(
                  <div key={cat} style={{marginBottom:11,background:'var(--surf)',borderRadius:12,
                    border:'1px solid var(--br)',overflow:'hidden'}}>
                    <div style={{padding:'8px 14px',borderBottom:'1px solid var(--br)',
                      display:'flex',justifyContent:'space-between',alignItems:'center',
                      background:'rgba(255,255,255,.02)'}}>
                      <span style={{fontSize:11,fontWeight:700,color:'var(--muted)',letterSpacing:.3}}>{cat}</span>
                      <span style={{fontSize:10,color:'var(--dim)'}}>
                        Favorito: <strong style={{color:'var(--gold)'}}>{top}</strong> ({counts[top]})
                      </span>
                    </div>
                    {preds.map(({m,b})=>{
                      const sel=b.sel||b.selection;
                      const isTop=sel===top;
                      const isUser=m.id==='user';
                      return(
                        <div key={m.id} style={{display:'flex',alignItems:'center',gap:9,
                          padding:'7px 14px',borderBottom:'1px solid rgba(255,255,255,.03)',
                          background:isUser?'rgba(var(--gold-rgb),.025)':'transparent'}}>
                          <div style={{width:26,height:26,borderRadius:'50%',background:m.col+'22',
                            border:`1.5px solid ${m.col}44`,display:'flex',alignItems:'center',
                            justifyContent:'center',fontSize:10,color:'#fff',fontWeight:700,flexShrink:0}}>{m.ini}</div>
                          <span style={{fontSize:11,color:'var(--dim)',minWidth:70,flexShrink:0}}>
                            {m.name}{isUser&&<span style={{color:'var(--gold)'}}> ·T</span>}
                          </span>
                          <span style={{flex:1,fontSize:12,fontWeight:700,
                            color:isTop?'var(--grn)':'var(--txt)',overflow:'hidden',
                            textOverflow:'ellipsis',whiteSpace:'nowrap'}}>
                            {isTop?'🟢 ':''}{sel}
                          </span>
                          <span style={{fontSize:10,color:'var(--gold)',fontWeight:700,flexShrink:0}}>{b.odds}x</span>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}

          {/* ── Info (before locking) ── */}
          {dtab==='info'&&(
            <div style={{padding:'14px 16px'}}>
              <div style={{background:'var(--surf)',borderRadius:12,padding:14,border:'1px solid var(--br)',marginBottom:12}}>
                <div style={{fontSize:13,fontWeight:700,color:'var(--gold)',marginBottom:8}}>🔗 Código de Invitación</div>
                <div style={{fontFamily:'var(--ff)',fontSize:32,letterSpacing:4,textAlign:'center',
                  color:'var(--txt)',padding:'12px 0',background:'var(--surf2)',
                  borderRadius:10,marginBottom:8}}>{selGroup.code}</div>
                <div style={{fontSize:11,color:'var(--muted)',textAlign:'center'}}>
                  Comparte este código con tus amigos para que se unan
                </div>
              </div>
              <div style={{background:'var(--surf)',borderRadius:12,padding:14,border:'1px solid var(--br)'}}>
                <div style={{fontSize:12,fontWeight:700,color:'var(--muted)',marginBottom:8,letterSpacing:.5}}>📋 CÓMO FUNCIONA</div>
                {[['1','Cada miembro va a la sección 🎰 Apuestas y hace sus pronósticos'],
                  ['2','Cuando estés listo, ve a "Mis Pronósticos" y guarda. Son IRREVERSIBLES'],
                  ['3','Después de guardar, podrás ver los pronósticos de todos los demás'],
                  ['4','Los puntos se calculan automáticamente cuando terminen los partidos'],
                  ['5','El Reporte muestra quién acertó cada pronóstico']].map(([n,t])=>(
                  <div key={n} style={{display:'flex',gap:10,padding:'8px 0',
                    borderBottom:'1px solid rgba(255,255,255,.04)',alignItems:'flex-start'}}>
                    <div style={{width:22,height:22,borderRadius:'50%',background:'rgba(var(--gold-rgb),.15)',
                      display:'flex',alignItems:'center',justifyContent:'center',
                      fontSize:11,fontWeight:700,color:'var(--gold)',flexShrink:0}}>{n}</div>
                    <div style={{fontSize:12,color:'var(--dim)',lineHeight:1.5}}>{t}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
          {/* ── Chat ── */}
          {dtab==='chat'&&(
            <div style={{display:'flex',flexDirection:'column',
              height:'calc(100dvh - 230px)',minHeight:'300px'}}>
              {/* Header */}
              <div style={{padding:'10px 16px 8px',borderBottom:'1px solid var(--br)',
                flexShrink:0,background:'rgba(255,255,255,.02)'}}>
                <div style={{fontSize:12,fontWeight:700,color:'var(--muted)',letterSpacing:.5}}>
                  💬 CHAT · {allM.length} MIEMBROS
                </div>
                <div style={{fontSize:10,color:'var(--dim)',marginTop:2}}>
                  Se actualiza cada 3 segundos
                </div>
              </div>

              {/* Messages — scrollable */}
              <div style={{flex:1,overflowY:'auto',padding:'12px 16px',
                display:'flex',flexDirection:'column',gap:10}}>
                {(chats[gid]||[]).length===0&&(
                  <div style={{textAlign:'center',padding:'32px 16px',color:'var(--muted)'}}>
                    <div style={{fontSize:36,marginBottom:8}}>💬</div>
                    <div style={{fontSize:13,fontWeight:600}}>Sin mensajes aún</div>
                    <div style={{fontSize:11,marginTop:4}}>Sé el primero en escribir</div>
                  </div>
                )}
                {(chats[gid]||[]).map((msg,i)=>{
                  const isMe=msg.uid===user?.id||msg.uid==='user';
                  const ts=new Date(msg.ts||Date.now());
                  const timeStr=ts.toLocaleTimeString('es',{hour:'2-digit',minute:'2-digit'});
                  return(
                    <div key={msg.id||i} style={{display:'flex',gap:8,
                      flexDirection:isMe?'row-reverse':'row',alignItems:'flex-end'}}>
                      {!isMe&&(
                        <div style={{width:28,height:28,borderRadius:'50%',
                          background:'var(--acc)22',border:'1.5px solid var(--acc)55',
                          display:'flex',alignItems:'center',justifyContent:'center',
                          fontSize:11,fontWeight:700,color:'#fff',flexShrink:0}}>
                          {(msg.ini||msg.name||'?')[0].toUpperCase()}
                        </div>
                      )}
                      <div style={{maxWidth:'72%'}}>
                        {!isMe&&(
                          <div style={{fontSize:12,color:'var(--muted)',marginBottom:2,paddingLeft:4}}>
                            {msg.name||'Usuario'}
                          </div>
                        )}
                        <div style={{background:isMe?'var(--gold)':'var(--surf2)',
                          color:isMe?'#000':'var(--txt)',
                          borderRadius:isMe?'16px 16px 4px 16px':'16px 16px 16px 4px',
                          padding:'10px 14px',fontSize:15,lineHeight:1.5,
                          border:isMe?'none':'1px solid var(--br)'}}>
                          {msg.text}
                        </div>
                        <div style={{fontSize:11,color:'var(--muted)',marginTop:3,
                          textAlign:isMe?'right':'left',paddingLeft:4}}>
                          {timeStr}
                        </div>
                      </div>
                    </div>
                  );
                })}
                <div ref={chatEndRef}/>
              </div>

              {/* Input — always visible at bottom */}
              <div style={{padding:'10px 12px',borderTop:'1px solid var(--br)',
                background:'var(--surf)',flexShrink:0,
                display:'flex',gap:8,alignItems:'flex-end'}}>
                <textarea
                  value={chatInput}
                  onChange={e=>setChatInput(e.target.value)}
                  onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();sendMsg(gid);}}}
                  placeholder={t.write_message}
                  rows={1}
                  style={{flex:1,background:'var(--surf2)',border:'1.5px solid var(--br)',
                    borderRadius:12,padding:'10px 14px',color:'var(--txt)',
                    fontFamily:'var(--fb)',fontSize:14,outline:'none',resize:'none',
                    lineHeight:1.4,maxHeight:80,overflowY:'auto',
                    transition:'border-color .2s'}}
                  onFocus={e=>e.target.style.borderColor='var(--gold)'}
                  onBlur={e=>e.target.style.borderColor='var(--br)'}/>
                <button
                  onClick={()=>sendMsg(gid)}
                  disabled={!chatInput.trim()}
                  style={{width:44,height:44,borderRadius:12,flexShrink:0,
                    background:chatInput.trim()?'var(--gold)':'rgba(255,255,255,.08)',
                    border:'none',cursor:chatInput.trim()?'pointer':'not-allowed',
                    display:'flex',alignItems:'center',justifyContent:'center',
                    fontSize:20,transition:'all .15s'}}>
                  ➤
                </button>
              </div>
            </div>
          )}

        </div>
      </div>
    );
  }
  return null;
}

// ── Detección de TWA (app empaquetada para Play Store con Google Play Billing) ──
// Aún NO conectada a nada — solo disponible para el flujo de pago.
async function isTWA() {
  if (!window.getDigitalGoodsService) return false;
  try {
    const service = await window.getDigitalGoodsService('https://play.google.com/billing');
    return !!service;
  } catch {
    return false;
  }
}

// ── Pago Screen ───────────────────────────────────
function PagoScreen({onExito,onCancelar,esReset=false,onRecheckAccess,user,onRecover}){
  const t=useLang();
  const [metodo,setMetodo]=useState('card');
  const [loading,setLoading]=useState(false);
  const [exito,setExito]=useState(false);
  const [esTWA,setEsTWA]=useState(false);
  useEffect(()=>{ let m=true; isTWA().then(v=>{ if(m) setEsTWA(v); }); return ()=>{m=false;}; },[]);

  const handlePagar=async()=>{
    setLoading(true);

    // ── Rama TWA: Google Play Billing (la web sigue con MercadoPago) ──
    if(await isTWA()){
      try{
        const service=await window.getDigitalGoodsService('https://play.google.com/billing');
        const PRODUCT_ID='monedas_1000';
        const details=await service.getDetails([PRODUCT_ID]);
        if(!details || !details.length){
          alert('Producto no disponible. Intenta más tarde.');
          setLoading(false); return;
        }
        const item=details[0];
        const request=new PaymentRequest(
          [{ supportedMethods:'https://play.google.com/billing', data:{ sku:PRODUCT_ID } }],
          { total:{ label:item.title||'1000 monedas',
                    amount:{ currency:item.price?.currency||'MXN', value:item.price?.value||'30' } } }
        );
        const response=await request.show();
        const purchaseToken=response.details && response.details.purchaseToken;
        if(!purchaseToken){
          await response.complete('fail');
          alert('No se recibió el comprobante de compra.');
          setLoading(false); return;
        }
        // Verificar y acreditar en el servidor
        const vr=await fetch('/api/play/verify-purchase',{
          method:'POST', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({ purchaseToken, userId:user?.id, productId:PRODUCT_ID })
        });
        const vj=await vr.json();
        if(vr.ok && vj.ok){
          await response.complete('success');
          setExito(true);
          // Consumir en segundo plano para poder recomprar (no bloquea la UI ni es fatal si falla)
          service.consume(purchaseToken).catch(()=>{});
          setTimeout(()=>{ if(onExito) onExito(); }, 2500);
        }else{
          await response.complete('fail');
          alert('No se pudo validar la compra. Si se te cobró, usa "Recuperar monedas".');
          setLoading(false);
        }
      }catch(e){
        // AbortError = el usuario canceló el diálogo de Play; no es un fallo real
        if(e?.name!=='AbortError'){
          alert('Error Play Billing: '+(e?.message||e?.name||'desconocido'));
          console.error('[Play Billing] error en handlePagar:',e);
        }
        setLoading(false);
      }
      return;
    }

    // ── Rama Web/PWA: MercadoPago (sin cambios) ──
    try{
      const res=await fetch('/api/mp/create-preference',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({userId:user?.id,userEmail:user?.email})
      });
      const {checkoutUrl}=await res.json();
      window.location.href=checkoutUrl;
    }catch(e){
      alert('Error al iniciar el pago');
      setLoading(false);
    }
  };

  if(exito)return(
    <div style={{display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',
      height:'100%',gap:14,textAlign:'center',padding:'32px',
      background:'radial-gradient(ellipse at 50% 40%,rgba(30,198,108,.12) 0%,transparent 60%)'}}>
      <div style={{width:76,height:76,borderRadius:'50%',background:'rgba(30,198,108,.15)',
        border:'2px solid var(--grn)',display:'flex',alignItems:'center',
        justifyContent:'center',fontSize:34,animation:'popbadge .4s ease'}}>✅</div>
      <div style={{fontFamily:'var(--ff)',fontSize:32,letterSpacing:2,color:'var(--grn)'}}>
        ¡PAGO EXITOSO!
      </div>
      <div style={{background:'rgba(var(--gold-rgb),.1)',borderRadius:14,padding:'14px 24px',
        border:'1px solid rgba(var(--gold-rgb),.25)'}}>
        <div style={{fontFamily:'var(--ff)',fontSize:44,color:'var(--gold)',lineHeight:1}}>
          🪙 1,000
        </div>
        <div style={{fontSize:13,color:'var(--dim)',marginTop:4}}>monedas añadidas a tu cuenta</div>
      </div>
      {esReset&&<div style={{fontSize:13,color:'var(--txt)',background:'rgba(200,16,46,.1)',
        padding:'10px 20px',borderRadius:10,border:'1px solid rgba(200,16,46,.2)'}}>
        🔄 Pronósticos anteriores eliminados
      </div>}
      <div style={{fontSize:12,color:'var(--muted)',marginTop:4}}>Redirigiendo a Mi Pronóstico…</div>
    </div>
  );

  // ── Pantalla "Esperando confirmación de pago" ──

  return(
    <div className="scr fin">
      {/* Header */}
      <div style={{padding:'18px 16px 14px',
        background:'linear-gradient(180deg,rgba(var(--gold-rgb),.07) 0%,transparent 100%)',
        borderBottom:'1px solid rgba(255,255,255,.04)'}}>
        <div style={{display:'flex',alignItems:'center',gap:10,marginBottom:12}}>
          {onCancelar&&(
            <button onClick={onCancelar} style={{background:'rgba(255,255,255,.1)',border:'none',
              color:'#fff',width:36,height:36,borderRadius:10,cursor:'pointer',fontSize:20,
              display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>←</button>
          )}
          <div>
            <div style={{fontFamily:'var(--ff)',fontSize:22,letterSpacing:1,color:'var(--gold)'}}>
              {esReset?t.pg_reset:t.pg_activate}
            </div>
            <div style={{fontSize:12,color:'var(--muted)'}}>
              {esReset?t.pg_reset_sub:t.pg_activate_sub}
            </div>
          </div>
        </div>
        {/* Amount card */}
        <div style={{background:'var(--surf)',borderRadius:14,padding:'16px',
          border:'1.5px solid rgba(var(--gold-rgb),.3)',display:'flex',justifyContent:'space-between',
          alignItems:'center'}}>
          <div>
            <div style={{fontSize:11,color:'var(--muted)',fontWeight:700,letterSpacing:.5}}>
              {esReset?t.pg_reset_cost:t.pg_access_price}
            </div>
            <div style={{fontFamily:'var(--ff)',fontSize:48,color:'var(--gold)',lineHeight:1,marginTop:2}}>
              $30
</div>
            <div style={{fontSize:12,color:'var(--dim)'}}>{t.pg_pesos}</div>
          </div>
          <div style={{textAlign:'center'}}>
            <div style={{fontFamily:'var(--ff)',fontSize:32,color:'var(--gold)'}}>🪙1,000</div>
            <div style={{fontSize:10,color:'var(--dim)',marginTop:2}}>{t.pg_virtual_coins}</div>
            <div style={{fontSize:10,color:'var(--grn)',fontWeight:700,marginTop:2}}>
              {t.pg_covers_all}
            </div>
          </div>
        </div>
        {esReset&&(
          <div style={{marginTop:10,padding:'9px 12px',background:'rgba(200,16,46,.08)',
            borderRadius:9,border:'1px solid rgba(200,16,46,.2)',fontSize:12,color:'#FC8181',
            fontWeight:600,textAlign:'center'}}>
            ⚠️ {t.pg_reset_warning}
          </div>
        )}
      </div>

      <div style={{padding:'14px 16px 24px',display:'flex',flexDirection:'column',gap:13}}>
        {/* Includes list */}
        {!esReset&&(
          <div style={{background:'var(--surf)',borderRadius:12,padding:13,border:'1px solid var(--br)'}}>
            <div style={{fontSize:11,fontWeight:700,color:'var(--muted)',marginBottom:8,letterSpacing:.5}}>
              ✅ INCLUYE TODO EN MI PRONÓSTICO
            </div>
            {['🏆 Campeón del Mundo (10🪙)',
              '⚽ Bota de Oro y Balón de Oro (8🪙 c/u)',
              '🏅 Ganadores de los 12 grupos (4🪙 c/u)',
              '📊 1X2 (3🪙) · Total Goles / BTTS / DC (2🪙 c/u)',
              '🎯 Marcador exacto · Primer goleador · Hándicap (1🪙 c/u)',
              '⚽ 72 partidos de fase de grupos completa',
              '📈 Estadísticas personales en tiempo real'].map(i=>(
              <div key={i} style={{fontSize:11,color:'var(--dim)',padding:'3px 0',
                borderBottom:'1px solid rgba(255,255,255,.04)',lineHeight:1.4}}>{i}</div>
            ))}
            <div style={{fontSize:11,color:'var(--grn)',fontWeight:700,marginTop:7}}>
              Total máximo: ~962🪙 si apuestas todo · Con 1,000🪙 siempre te alcanza ✓
            </div>
          </div>
        )}

        {/* Payment method: Google Play en TWA, MercadoPago en web */}
        {esTWA ? (
          <div style={{background:'var(--surf)',borderRadius:12,padding:16,
            border:'1px solid rgba(var(--gold-rgb),.2)',textAlign:'center'}}>
            <div style={{fontSize:32,marginBottom:8}}>🛡️</div>
            <div style={{fontSize:14,fontWeight:700,marginBottom:6,color:'var(--gold)'}}>
              {t.pg_secure_play}
            </div>
            <div style={{fontSize:12,color:'var(--muted)',lineHeight:1.6}}>
              {t.pg_secure_play_desc}
            </div>
          </div>
        ) : (
          <>
            {/* Payment method selector */}
            <div>
              <div style={{fontSize:11,fontWeight:700,color:'var(--muted)',marginBottom:8,letterSpacing:.5}}>
                {t.pg_method}
              </div>
              <div style={{display:'flex',gap:8,marginBottom:12}}>
                {[['card','💳',t.pg_card],['oxxo','🏪',t.pg_oxxo]].map(([m,ic,lb])=>(
                  <button key={m} onClick={()=>setMetodo(m)}
                    style={{flex:1,padding:'10px 4px',
                      background:metodo===m?'rgba(var(--gold-rgb),.12)':'var(--surf)',
                      border:`1.5px solid ${metodo===m?'rgba(var(--gold-rgb),.4)':'var(--br)'}`,
                      borderRadius:11,cursor:'pointer',transition:'all .15s',fontFamily:'var(--fb)'}}>
                    <div style={{fontSize:20}}>{ic}</div>
                    <div style={{fontSize:10,color:metodo===m?'var(--gold)':'var(--muted)',
                      fontWeight:700,marginTop:3,letterSpacing:.3}}>{lb}</div>
                  </button>
                ))}
              </div>

              {/* Card form — vía MercadoPago Checkout */}
              {metodo==='card'&&(
                <div style={{background:'var(--surf)',borderRadius:12,padding:16,
                  border:'1px solid rgba(var(--gold-rgb),.2)',textAlign:'center'}}>
                  <div style={{fontSize:32,marginBottom:8}}>💳</div>
                  <div style={{fontSize:14,fontWeight:700,marginBottom:6,color:'var(--gold)'}}>
                    Pago Seguro con Tarjeta
                  </div>
                  <div style={{fontSize:12,color:'var(--muted)',lineHeight:1.6,marginBottom:10}}>
                    Visa · Mastercard · American Express<br/>
                    Proceso seguro vía <strong style={{color:'var(--txt)'}}>MercadoPago</strong>
                  </div>
                  <div style={{fontSize:12,color:'var(--dim)',background:'rgba(255,255,255,.04)',
                    borderRadius:8,padding:'8px 12px',marginBottom:4}}>
                    🔒 Tu tarjeta NO se almacena en la app.<br/>
                    Pago cifrado SSL/TLS
                  </div>
                </div>
              )}

              {/* OXXO — vía MercadoPago */}
              {metodo==='oxxo'&&(
                <div style={{background:'var(--surf)',borderRadius:12,padding:16,
                  border:'1px solid var(--br)',textAlign:'center'}}>
                  <div style={{fontSize:30,marginBottom:8}}>🏪</div>
                  <div style={{fontSize:13,fontWeight:700,marginBottom:6}}>Pago en efectivo OXXO</div>
                  <div style={{fontSize:11,color:'var(--muted)',lineHeight:1.6}}>
                    Al hacer clic en <strong style={{color:'var(--gold)'}}>Pagar $30 MXN</strong>,
                    MercadoPago generará tu referencia OXXO.<br/>
                    Válida 24 horas en cualquier tienda OXXO del país.
                  </div>
                  <div style={{marginTop:10,fontSize:11,color:'var(--dim)',
                    background:'rgba(var(--gold-rgb),.05)',borderRadius:8,padding:'8px'}}>
                    💡 Comisión OXXO: $13 MXN adicionales (total $33 MXN)
                  </div>
                </div>
              )}

            </div>
          </>
        )}

        {/* Pay button */}
        <button onClick={handlePagar} disabled={loading}
          style={{width:'100%',background:'var(--gold)',color:'#000',border:'none',
            borderRadius:12,padding:'16px',fontFamily:'var(--ff)',fontSize:20,
            letterSpacing:1,cursor:loading?'not-allowed':'pointer',transition:'all .2s',
            fontWeight:400,opacity:loading?0.7:1}}>
          {loading?'Conectando…':esReset?'PAGAR $30 Y REINICIAR TODO':'PAGAR $30 MXN Y ACTIVAR'}
        </button>
        {!esReset&&onRecheckAccess&&(
          <div style={{textAlign:'center',marginTop:16,paddingTop:14,borderTop:'1px solid rgba(255,255,255,.07)'}}>
            <div style={{fontSize:11,color:'var(--muted)',marginBottom:6}}>¿Ya recibiste monedas de regalo?</div>
            <button onClick={onRecheckAccess}
              style={{background:'rgba(79,142,247,.12)',border:'1px solid rgba(79,142,247,.3)',
                color:'var(--acc)',borderRadius:10,padding:'8px 18px',fontSize:12,
                cursor:'pointer',fontFamily:'var(--fb)',fontWeight:700}}>
              🔍 Verificar acceso
            </button>
          </div>
        )}
        {!esReset&&onRecover&&(
          <div style={{textAlign:'center',marginTop:10,paddingTop:12,
            borderTop:'1px solid rgba(255,255,255,.05)'}}>
            <div style={{fontSize:11,color:'var(--muted)',marginBottom:6}}>
              ¿Pagaste pero no recibiste tus monedas?
            </div>
            <button onClick={onRecover}
              style={{background:'rgba(246,201,14,.1)',border:'1px solid rgba(246,201,14,.3)',
                color:'var(--gold)',borderRadius:10,padding:'8px 18px',fontSize:12,
                cursor:'pointer',fontFamily:'var(--fb)',fontWeight:700}}>
              🔄 Recuperar monedas
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ── QUINIELA DE ELIMINATORIAS ─────────────────────────────────────────────
function ElimScreen({credito,creditoLoading,onPagar,currentUser,onRecheckAccess,elimBets,setElimBets}){
  const [scores,setScores]=useState({});
  const [exacto,setExacto]=useState({h:'',a:''});
  const [saving,setSaving]=useState(false);
  const [msg,setMsg]=useState('');
  const [elimSaved,setElimSaved]=useState({});   // {ronda: firmaConQueSeGuardó}
  const [accessSig,setAccessSig]=useState('');   // firma de acceso del doc Firestore

  useEffect(()=>{
    const fn=window._fbSubscribeLive;
    if(!fn)return;
    const unsub=fn('scores',data=>{ if(data?.scores) setScores(data.scores); });
    return()=>{ if(typeof unsub==='function') unsub(); };
  },[]);

  // Restaurar exacto guardado
  useEffect(()=>{
    const b=elimBets[104];
    if(b?.exacto) setExacto({h:String(b.exacto.gh),a:String(b.exacto.ga)});
  },[]);

  // Cargar rondas guardadas + firma de acceso desde Firestore
  useEffect(()=>{
    const uid=(window._fbCurrentUid&&window._fbCurrentUid())||currentUser?.uid||currentUser?.id;
    if(!uid||!window._fbGetElimBets) return;
    window._fbGetElimBets(uid).then(eb=>{
      if(!eb) return;
      if(eb.elimSaved) setElimSaved(eb.elimSaved);
      setAccessSig(`${eb.paquetes||0}|${eb.giftedAt||''}`);
    });
  },[]);

  if(!credito&&creditoLoading) return(
    <div className="scr fin" style={{display:'flex',alignItems:'center',justifyContent:'center',flexDirection:'column',gap:12}}>
      <div style={{width:32,height:32,border:'3px solid var(--gold)',borderTopColor:'transparent',borderRadius:'50%',animation:'spin .8s linear infinite'}}/>
      <div style={{fontSize:13,color:'var(--muted)'}}>{t.grp_verifying}</div>
    </div>
  );
  if(!credito) return <PagoScreen onExito={onPagar} onRecheckAccess={onRecheckAccess} user={currentUser}/>;

  const allDefined=ids=>ids.every(id=>{
    const s=scores[id];
    return s?.home&&s?.away&&s.home!=='Por definir'&&s.away!=='Por definir';
  });
  const roundLocked=ids=>ids.some(id=>{
    const s=scores[id];
    return s?.status==='en_vivo'||s?.status==='finalizado';
  });
  const matchLocked=(id)=>{const s=scores[id];return s?.status==='en_vivo'||s?.status==='finalizado';};

  // Candado 2 (por guardado): bloqueada si se guardó con la firma de acceso actual.
  // Un pago/regalo nuevo cambia accessSig → deja de coincidir → se re-habilita.
  const roundBloqueada=(key)=>elimSaved[key]!==undefined&&elimSaved[key]===accessSig;
  // Partido editable: NO ha empezado (Candado 1 inverso).
  const matchEditable=(id)=>!matchLocked(id);
  // Se puede guardar solo si TODOS los partidos editables de la ronda están marcados.
  const puedeGuardar=(ids)=>{
    const editables=ids.filter(matchEditable);
    if(editables.length===0) return false;
    return editables.every(id=>{
      const b=elimBets[id];
      if(!b?.sel) return false;                          // falta el ganador
      if(id>=89&&!b?.forma) return false;                // octavos+: falta la forma
      return true;
    });
  };

  const rounds=[
    {key:'r32',  label:'⚔️ 16avos de Final', ids:Array.from({length:16},(_,i)=>73+i), color:'var(--acc)'},
    {key:'r16',  label:'🎯 Octavos de Final', ids:Array.from({length:8}, (_,i)=>89+i), color:'#4F8EF7'},
    {key:'qf',   label:'⚡ Cuartos de Final', ids:[97,98,99,100],                       color:'var(--grn)'},
    {key:'sf',   label:'⭐ Semifinales',       ids:[101,102],                            color:'#A855F7'},
    {key:'3rd',  label:'🥉 Tercer Lugar',      ids:[103],                               color:'#CD7F32'},
    {key:'final',label:'🏆 GRAN FINAL',        ids:[104],                               color:'var(--gold)'},
  ];

  const placeElim=(matchId,val,odds)=>{
    if(matchLocked(matchId)) return;                     // Candado 1: el partido ya empezó
    const r=rounds.find(rd=>rd.ids.includes(matchId));
    if(r&&roundBloqueada(r.key)) return;                 // Candado 2: ronda guardada sin pago nuevo
    setElimBets(prev=>{
      const cur=prev[matchId]||{};
      if(cur.sel===val) return {...prev,[matchId]:{}};
      return {...prev,[matchId]:{sel:val,odds}};
    });
  };

  const placeForma=(matchId,forma)=>{
    if(matchLocked(matchId)) return;                     // Candado 1: el partido ya empezó
    const r=rounds.find(rd=>rd.ids.includes(matchId));
    if(r&&roundBloqueada(r.key)) return;                 // Candado 2: ronda guardada sin pago nuevo
    setElimBets(prev=>{
      const cur=prev[matchId]||{};
      if(cur.forma===forma){const{forma:_,formaOdds:__,...rest}=cur; return {...prev,[matchId]:rest};}
      return {...prev,[matchId]:{...cur,forma,formaOdds:FORMA_ODDS[forma]}};
    });
  };

  const handleSave=async(idsToSave,roundKey)=>{
    setSaving(true);
    const uid=(window._fbCurrentUid&&window._fbCurrentUid())||currentUser?.uid||currentUser?.id;
    // Mergear exacto de final si aplica
    const merged={...elimBets};
    if(idsToSave.includes(104)&&exacto.h!==''&&exacto.a!==''){
      merged[104]={...(merged[104]||{}),exacto:{gh:Number(exacto.h),ga:Number(exacto.a)}};
      setElimBets(merged);
    }
    // Candado 2: registrar la ronda como guardada con la firma de acceso actual
    const nuevoElimSaved={...elimSaved,[roundKey]:accessSig};
    setElimSaved(nuevoElimSaved);
    if(uid&&window._fbSaveElimBets){
      try{ await window._fbSaveElimBets(uid,merged,nuevoElimSaved); }catch(e){console.warn('saveElim error',e);}
    }
    try{ if(uid) localStorage.setItem('wc2026_elim_'+uid,JSON.stringify(merged)); }catch(e){}
    setMsg('✓ Guardado · bloqueado');
    setTimeout(()=>setMsg(''),2500);
    setSaving(false);
  };

  const totalApostados=Object.values(elimBets).filter(b=>b?.sel).length;

  return(
    <div className="scr fin">
      <div style={{padding:'18px 16px 10px'}}>
        <div style={{fontFamily:'var(--ff)',fontSize:26,letterSpacing:2}}>🏆 ELIMINATORIAS</div>
        <div style={{fontSize:12,color:'var(--muted)',marginTop:3}}>
          Pronostica el ganador · 3 pts × odds · sin empate posible
        </div>
        <div style={{fontSize:11,color:'var(--acc)',marginTop:2}}>
          {totalApostados}/32 apostados
        </div>
      </div>

      {rounds.map(({key,label,ids,color})=>{
        const unlocked=allDefined(ids);
        const locked=roundLocked(ids);
        const bloqueada=roundBloqueada(key);          // Candado 2 (guardado, sin pago nuevo)
        const apostados=ids.filter(id=>elimBets[id]?.sel).length;
        const editablesCount=ids.filter(matchEditable).length;
        const apostadosEditables=ids.filter(id=>matchEditable(id)&&elimBets[id]?.sel).length;
        const canSaveRound=puedeGuardar(ids)&&!bloqueada;
        return(
          <div key={key} style={{margin:'0 12px 14px',background:'var(--surf)',borderRadius:14,
            border:`1px solid ${unlocked?(locked?'rgba(255,255,255,.1)':color):'var(--br)'}`,
            overflow:'hidden',opacity:unlocked?1:0.45}}>
            {/* Cabecera ronda */}
            <div style={{padding:'9px 14px',borderBottom:`1px solid ${unlocked?color+'33':'var(--br)'}`,
              display:'flex',alignItems:'center',justifyContent:'space-between',
              background:unlocked?`${color}0d`:'transparent'}}>
              <span style={{fontFamily:'var(--ff)',fontSize:14,color:unlocked?color:'var(--muted)',letterSpacing:.8}}>{label}</span>
              <div style={{display:'flex',alignItems:'center',gap:6}}>
                {!unlocked&&<span style={{fontSize:10,color:'var(--muted)'}}>🔒 Equipos pendientes</span>}
                {unlocked&&bloqueada&&<span style={{fontSize:10,color:'var(--gold)'}}>🔒 Guardado</span>}
                {unlocked&&!bloqueada&&<span style={{fontSize:10,color:'var(--grn)'}}>{apostadosEditables}/{editablesCount} ✓</span>}
              </div>
            </div>

            {/* Partidos */}
            {unlocked&&ids.map(id=>{
              const s=scores[id]||{};
              const nm=NEXT_MATCHES.find(m=>m.id===id)||{};
              const home=s.home||nm.home||'?';
              const away=s.away||nm.away||'?';
              const [o1,o2]=calcOdds(home,away);      // cuotas según fuerza de los equipos
              const bet=elimBets[id]||{};
              const isFinal=id===104;

              return(
                <div key={id}>
                  <div style={{padding:'9px 12px',borderBottom:'1px solid rgba(255,255,255,.04)',
                    display:'flex',alignItems:'center',gap:8}}>
                    {/* Equipos */}
                    <div style={{width:112,flexShrink:0}}>
                      <div style={{display:'flex',alignItems:'center',gap:5,marginBottom:3}}>
                        <span style={{fontSize:15,flexShrink:0}}>{FLAGS[home]||'🏴'}</span>
                        <span style={{fontSize:11,fontWeight:700,color:'var(--txt)',
                          overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{home}</span>
                      </div>
                      <div style={{display:'flex',alignItems:'center',gap:5,marginBottom:2}}>
                        <span style={{fontSize:15,flexShrink:0}}>{FLAGS[away]||'🏴'}</span>
                        <span style={{fontSize:11,fontWeight:700,color:'var(--txt)',
                          overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{away}</span>
                      </div>
                      <div style={{fontSize:9,color:'var(--muted)'}}>{nm.date||''}{nm.time?' · '+nm.time:''}</div>
                    </div>
                    {/* Botones */}
                    <div style={{flex:1,display:'grid',gridTemplateColumns:'1fr 1fr',gap:4}}>
                      {[{val:'home',team:home,odds:o1},{val:'away',team:away,odds:o2}].map(({val,team,odds})=>{
                        const sel=bet.sel===val;
                        return(
                          <button type="button" key={val}
                            onClick={matchLocked(id)?undefined:e=>{e.preventDefault();placeElim(id,val,odds);}}
                            style={{background:sel?'rgba(var(--gold-rgb),.18)':'var(--surf2)',
                              border:`1.5px solid ${sel?'var(--gold)':'var(--br)'}`,
                              borderRadius:10,padding:'7px 4px',
                              cursor:matchLocked(id)?'default':'pointer',
                              display:'flex',flexDirection:'column',alignItems:'center',gap:1,
                              transition:'background .15s,border-color .15s',
                              opacity:matchLocked(id)&&!sel?0.45:1}}>
                            <span style={{fontSize:10,fontWeight:700,
                              color:sel?'var(--gold)':'var(--txt)',
                              textAlign:'center',lineHeight:1.2,
                              overflow:'hidden',textOverflow:'ellipsis',
                              whiteSpace:'nowrap',width:'100%',padding:'0 2px'}}>
                              {team.substring(0,9)}
                            </span>
                            <span style={{fontSize:10,color:sel?'var(--gold)':'#6B82AF',fontWeight:700}}>{odds}x</span>
                          </button>
                        );
                      })}
                    </div>
                    {bet.sel&&<span style={{fontSize:12,color:'var(--grn)',flexShrink:0}}>✓</span>}
                  </div>

                  {/* Forma de victoria — octavos en adelante (id>=89) */}
                  {id>=89&&!matchLocked(id)&&!bloqueada&&(
                    <div style={{padding:'0 12px 10px',display:'grid',gridTemplateColumns:'1fr 1fr 1fr',gap:4}}>
                      {[{f:'normal',lbl:'Normal'},{f:'extra',lbl:'T. Extra'},{f:'penales',lbl:'Penales'}].map(({f,lbl})=>{
                        const fsel=bet.forma===f;
                        return(
                          <button type="button" key={f}
                            onClick={e=>{e.preventDefault();placeForma(id,f);}}
                            style={{background:fsel?'rgba(79,142,247,.18)':'var(--surf2)',
                              border:`1.5px solid ${fsel?'#4F8EF7':'var(--br)'}`,
                              borderRadius:10,padding:'6px 3px',cursor:'pointer',
                              display:'flex',flexDirection:'column',alignItems:'center',gap:1,
                              transition:'background .15s,border-color .15s'}}>
                            <span style={{fontSize:10,fontWeight:700,color:fsel?'#4F8EF7':'var(--txt)',
                              textAlign:'center',whiteSpace:'nowrap'}}>{lbl}</span>
                            <span style={{fontSize:9,color:fsel?'#4F8EF7':'#6B82AF',fontWeight:700}}>{FORMA_ODDS[f]}x</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {/* Vista solo lectura de la forma cuando está bloqueado */}
                  {id>=89&&(matchLocked(id)||bloqueada)&&bet.forma&&(
                    <div style={{padding:'0 12px 8px',fontSize:10,color:'#4F8EF7'}}>
                      🏆 Tu forma: <strong>{bet.forma==='normal'?'Tiempo normal':bet.forma==='extra'?'Tiempo extra':'Penales'}</strong> · {FORMA_ODDS[bet.forma]}x
                    </div>
                  )}

                  {/* Marcador exacto — solo Final */}
                  {isFinal&&!matchLocked(104)&&!bloqueada&&(
                    <div style={{padding:'11px 14px',background:'rgba(var(--gold-rgb),.04)',
                      borderTop:'1px solid rgba(var(--gold-rgb),.15)'}}>
                      <div style={{fontSize:10,color:'var(--gold)',fontWeight:700,marginBottom:8,letterSpacing:.8}}>
                        🎯 MARCADOR EXACTO · +100 pts bonus
                      </div>
                      <div style={{display:'flex',alignItems:'center',gap:8}}>
                        <input type="text" inputMode="numeric" maxLength={1} placeholder="0" value={exacto.h}
                          onChange={e=>setExacto(p=>({...p,h:e.target.value.replace(/[^0-9]/g,'').slice(-1)}))}
                          onFocus={e=>e.target.select()}
                          style={{width:48,padding:'8px 4px',background:'var(--surf2)',
                            border:'1.5px solid rgba(var(--gold-rgb),.4)',borderRadius:10,
                            color:'var(--txt)',fontSize:22,fontFamily:'var(--ff)',
                            textAlign:'center',outline:'none'}}/>
                        <span style={{fontFamily:'var(--ff)',fontSize:22,color:'var(--muted)'}}>–</span>
                        <input type="text" inputMode="numeric" maxLength={1} placeholder="0" value={exacto.a}
                          onChange={e=>setExacto(p=>({...p,a:e.target.value.replace(/[^0-9]/g,'').slice(-1)}))}
                          onFocus={e=>e.target.select()}
                          style={{width:48,padding:'8px 4px',background:'var(--surf2)',
                            border:'1.5px solid rgba(var(--gold-rgb),.4)',borderRadius:10,
                            color:'var(--txt)',fontSize:22,fontFamily:'var(--ff)',
                            textAlign:'center',outline:'none'}}/>
                        <span style={{fontSize:11,color:exacto.h!==''&&exacto.a!==''?'var(--grn)':'var(--muted)'}}>
                          {exacto.h!==''&&exacto.a!==''?`${exacto.h}-${exacto.a} registrado ✓`:'Escribe el marcador'}
                        </span>
                      </div>
                    </div>
                  )}
                  {isFinal&&(matchLocked(104)||bloqueada)&&bet.exacto&&(
                    <div style={{padding:'8px 14px',background:'rgba(var(--gold-rgb),.04)',
                      borderTop:'1px solid rgba(var(--gold-rgb),.15)',fontSize:11,color:'var(--gold)'}}>
                      🎯 Tu marcador: <strong>{bet.exacto.gh}–{bet.exacto.ga}</strong>
                    </div>
                  )}
                </div>
              );
            })}

            {/* Botón guardar por ronda */}
            {unlocked&&(
              <div style={{padding:'10px 12px',borderTop:'1px solid rgba(255,255,255,.05)'}}>
                <button type="button" onClick={()=>handleSave(ids)} disabled={saving}
                  style={{width:'100%',background:'linear-gradient(135deg,var(--gold),var(--gold2))',
                    border:'none',color:'#000',borderRadius:10,padding:'11px',fontSize:13,
                    fontWeight:700,cursor:saving?'wait':'pointer',fontFamily:'var(--ff)',
                    letterSpacing:.5,boxShadow:'0 3px 12px rgba(var(--gold-rgb),.3)'}}>
                  {saving?'Guardando…':`💾 Guardar ${label}`}
                </button>
              </div>
            )}
          </div>
        );
      })}

      {msg&&(
        <div style={{margin:'0 12px 8px',padding:'10px 14px',background:'rgba(30,198,108,.1)',
          border:'1px solid rgba(30,198,108,.3)',borderRadius:10,
          fontSize:12,color:'var(--grn)',fontWeight:700,textAlign:'center'}}>
          {msg}
        </div>
      )}
      <div style={{height:32}}/>
    </div>
  );
}

// ── Bets Screen ───────────────────────────────────
// ── Pronósticos Liga MX — 1X2 por jornada ────────
const ODDS_1X2_DEFAULT=[2.2,3.2,3.0];
function BetsScreenLiga({torneo,ligaBets,placeBetLiga}){
  const bets=(ligaBets&&ligaBets[torneo?.id])||{};
  const partidos=LIGAMX_MATCHES;
  const jornadas=[...new Set(partidos.map(jornadaDe))].filter(j=>j>0).sort((a,b)=>a-b);
  const tsDe=m=>{const v=new Date((m.isoDate||'')+'T'+(m.time||'00:00')+':00').getTime();return isNaN(v)?0:v;};
  const ahora=Date.now();
  const locked=m=>{const ts=tsDe(m);return ts>0&&ahora>=ts;};
  // Jornada vigente: primer partido futuro, ignorando jornadas anteriores a la última ya iniciada (p.ej. un J7 reprogramado)
  const vigente=(()=>{const jug=partidos.filter(m=>{const t=tsDe(m);return t>0&&t<=ahora;}).map(jornadaDe);const ult=jug.length?Math.max(...jug):0;const fut=partidos.filter(m=>{const t=tsDe(m);return t>0&&t>ahora&&jornadaDe(m)>=ult;}).sort((a,b)=>tsDe(a)-tsDe(b));if(fut.length)return jornadaDe(fut[0]);return jornadas[jornadas.length-1]||1;})();
  const [jSel,setJSel]=useState(vigente);
  const [scores,setScores]=useState({});
  const tabsRef=useRef(null);
  const numOk=v=>v!==''&&v!=null&&!isNaN(Number(v));
  useEffect(()=>{
    if(!torneo?.id)return;
    const docId='scores_'+torneo.id;
    let unsub,mounted=true,timer;
    const cached=getCachedLive(docId);
    if(cached?.scores)setScores(cached.scores);
    const trySub=()=>{
      if(!mounted)return;
      const fn=window._fbSubscribeLive;
      if(!fn){timer=setTimeout(trySub,800);return;}
      try{unsub=fn(docId,data=>{setCachedLive(docId,data);if(data?.scores)setScores(data.scores);});}catch(e){}
    };
    trySub();
    return()=>{mounted=false;if(timer)clearTimeout(timer);if(typeof unsub==='function')unsub();};
  },[torneo?.id]);
  // Centrar la pastilla de la jornada seleccionada (scroll solo horizontal)
  useEffect(()=>{
    const cont=tabsRef.current;
    if(!cont) return;
    const el=cont.querySelector(`[data-j="${jSel}"]`);
    if(!el) return;
    const cRect=cont.getBoundingClientRect();
    const eRect=el.getBoundingClientRect();
    const delta=(eRect.left-cRect.left)-(cont.clientWidth/2)+(el.clientWidth/2);
    cont.scrollBy({left:delta,behavior:'smooth'});
  },[jSel]);
  const lista=partidos.filter(m=>jornadaDe(m)===jSel).sort((a,b)=>tsDe(a)-tsDe(b));
  const hechos=lista.filter(m=>bets['m'+m.id+'-1x2']).length;
  const pick=(m,sel,idx)=>{
    if(locked(m)||esPorDefinir(m))return;
    placeBetLiga(torneo.id,{id:'m'+m.id+'-1x2',category:'1x2',selection:sel,odds:ODDS_1X2_DEFAULT[idx],ts:Date.now()});
  };
  return(
    <div className="scr">
      <div style={{padding:'10px 16px 2px',display:'flex',alignItems:'baseline',justifyContent:'space-between'}}>
        <div style={{fontFamily:'var(--ff)',fontSize:20,color:'var(--gold)'}}>{jSel>=18?etiquetaJornada(jSel):`Jornada ${jSel}`}</div>
        <div style={{fontSize:11,color:'var(--muted)'}}>{hechos}/{lista.length} pronosticados</div>
      </div>
      <div ref={tabsRef} style={{display:'flex',gap:8,padding:'4px 16px 10px',overflowX:'auto'}}>
        {jornadas.map(j=>(
          <button key={j} data-j={j} className={`tpill ${jSel===j?'on':''}`} onClick={()=>setJSel(j)}>{etiquetaJornada(j)}</button>
        ))}
      </div>
      <div style={{padding:'0 16px 24px'}}>
        {lista.map(m=>{
          const bid='m'+m.id+'-1x2', sel=bets[bid]?.selection;
          const sc=scores[m.id], fin=numOk(sc?.gh)&&numOk(sc?.ga);
          const lk=locked(m)||fin||esPorDefinir(m);
          return(
            <div key={m.id} style={{background:'rgba(255,255,255,.04)',border:'1px solid rgba(255,255,255,.10)',borderRadius:12,padding:'10px 12px',marginBottom:8,opacity:lk?0.55:1}}>
              <div style={{display:'flex',justifyContent:'space-between',fontSize:10,color:'var(--muted)',marginBottom:6}}>
                <span>{m.date} · {m.time}</span>
                <span>{esPorDefinir(m)?'⏳ Cruce por definir':lk?'🔒 Cerrado':''}</span>
              </div>
              <div style={{display:'flex',alignItems:'center',gap:8,marginBottom:8}}>
                <TeamCrest name={m.home} size={26} emojiSize={20}/>
                <span style={{flex:1,minWidth:0,fontSize:13,fontWeight:700}}>{m.home}</span>
                {fin&&<span style={{fontSize:15,fontWeight:800,color:'var(--gold)',padding:'0 8px',whiteSpace:'nowrap'}}>{Number(sc.gh)} - {Number(sc.ga)}</span>}
                <span style={{flex:1,minWidth:0,fontSize:13,fontWeight:700,textAlign:'right'}}>{m.away}</span>
                <TeamCrest name={m.away} size={26} emojiSize={20}/>
              </div>
              <div style={{display:'flex',gap:6}}>
                {[['1','Local'],['X','Emp'],['2','Visitante']].map(([k,lab],i)=>(
                  <button key={k} disabled={lk} onClick={()=>pick(m,k,i)}
                    style={{flex:1,minWidth:0,padding:'9px 4px',borderRadius:8,textAlign:'center',
                      fontSize:12,fontWeight:800,whiteSpace:'nowrap',
                      border:'1px solid '+(sel===k?'var(--gold)':'rgba(255,255,255,.18)'),
                      background:sel===k?'var(--gold)':'transparent',
                      color:sel===k?'#000':'inherit',
                      cursor:lk?'not-allowed':'pointer'}}>{lab}</button>
                ))}
              </div>
              {JORNADAS_VUELTA.has(jSel)&&(()=>{
                const bidA='m'+m.id+'-avanza', selA=bets[bidA]?.selection;
                return(
                  <div style={{marginTop:8}}>
                    <div style={{fontSize:10,color:'var(--muted)',marginBottom:4}}>¿Quién avanza?</div>
                    <div style={{display:'flex',gap:6}}>
                      {[['H',m.home],['A',m.away]].map(([k,lab])=>(
                        <button key={k} disabled={lk} onClick={()=>{if(!lk)placeBetLiga(torneo.id,{id:bidA,category:'avanza',selection:k,odds:1,ts:Date.now()});}}
                          style={{flex:1,minWidth:0,padding:'8px 4px',borderRadius:8,textAlign:'center',fontSize:12,fontWeight:800,
                            whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis',
                            border:'1px solid '+(selA===k?'var(--gold)':'rgba(255,255,255,.18)'),
                            background:selA===k?'var(--gold)':'transparent',
                            color:selA===k?'#000':'inherit',
                            cursor:lk?'not-allowed':'pointer'}}>{lab}</button>
                      ))}
                    </div>
                  </div>
                );
              })()}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function BetsScreen({torneo,bets,placeBet,credito,creditoLoading,onPagar,onReset,betsSaved=false,onSave,onEditPredictions,currentUser,onRecheckAccess,onRecover,elimBets={},setElimBets=()=>{},ligaBets={},placeBetLiga=()=>{}}){
  const t=useLang();
  const [tab,setTab]=useState('elim');
  const [exact,setExact]=useState({});
  const [showReset,setShowReset]=useState(false);
  const [confirmReset,setConfirmReset]=useState(false);
  const [showAddPackage,setShowAddPackage]=useState(false);

  // Liga MX Apertura: pronósticos 1X2 por jornada (Fase 1)
  if(torneo && torneo.id==='ligamxAp2026'){
    const esAdmin=credito?.isAdmin||currentUser?.isAdmin;
    // Mientras carga el crédito: spinner (evita flash de pronósticos + fuga), igual que el Mundial
    if(!credito && creditoLoading && !esAdmin) return(
      <div className="scr fin" style={{display:'flex',alignItems:'center',justifyContent:'center',flexDirection:'column',gap:12}}>
        <div style={{width:32,height:32,border:'3px solid var(--gold)',borderTopColor:'transparent',borderRadius:'50%',animation:'spin .8s linear infinite'}}/>
        <div style={{fontSize:13,color:'var(--muted)'}}>{t.grp_verifying}</div>
      </div>
    );
    // Gate: sin paquete pagado ni regalo (y no admin) → pantalla de pago
    if(!esAdmin && !(credito?.paquetes>0 || credito?.gifted)){
      return <PagoScreen onExito={onPagar} onRecheckAccess={onRecheckAccess} user={currentUser}/>;
    }
    return <BetsScreenLiga torneo={torneo} ligaBets={ligaBets} placeBetLiga={placeBetLiga}/>;
  }
  // Otros torneos no-Mundial (Champions, Euro): pronósticos aún no disponibles
  if(torneo && torneo.formato!=='grupos+bracket') return(
    <div className="scr fin" style={{display:'flex',flexDirection:'column',alignItems:'center',
      justifyContent:'center',padding:'40px 28px',textAlign:'center',minHeight:'60vh'}}>
      <div style={{fontSize:52,marginBottom:16}}>⚽</div>
      <div style={{fontFamily:'var(--ff)',fontSize:22,color:'var(--gold)',marginBottom:10}}>
        {t.bets_soon||'Pronósticos próximamente'}
      </div>
      <div style={{fontSize:13,color:'var(--muted)',lineHeight:1.7,maxWidth:300}}>
        {t.bets_soon_desc||'Los pronósticos para esta liga estarán disponibles muy pronto.'}
      </div>
    </div>
  );

  // ── Payment gates ──
  if(!credito&&creditoLoading) return(
    <div className="scr fin" style={{display:'flex',alignItems:'center',justifyContent:'center',flexDirection:'column',gap:12}}>
      <div style={{width:32,height:32,border:'3px solid var(--gold)',borderTopColor:'transparent',borderRadius:'50%',animation:'spin .8s linear infinite'}}/>
      <div style={{fontSize:13,color:'var(--muted)'}}>{t.grp_verifying}</div>
    </div>
  );
  if(!credito) return <PagoScreen onExito={onPagar} onRecheckAccess={onRecheckAccess} user={currentUser} onRecover={onRecover}/>;
  if(showReset) return(
    <PagoScreen
      onExito={()=>{onReset();setShowReset(false);setConfirmReset(false);}}
      onCancelar={()=>{setShowReset(false);setConfirmReset(false);}}
      esReset={true} user={currentUser}/>
  );
  if(showAddPackage) return(
    <PagoScreen
      onExito={()=>{onPagar();setShowAddPackage(false);}}
      onCancelar={()=>{setShowAddPackage(false);}}
      user={currentUser}/>
  );

  // Coins
  const isAdminUser=credito?.isAdmin||false;
  const coinsUsed=isAdminUser?0:bets.reduce((s,b)=>s+getBetCost(b.id),0);
  const totalCoins=isAdminUser?999999:(credito?.coins??COINS_PER_PAGO);
  // Cuando ya está guardado, las monedas ya se descontaron del saldo:
  // no volver a restar coinsUsed (evita saldo negativo en el display).
  const coinsLeft=isAdminUser?999999:(betsSaved?Math.max(0,totalCoins):totalCoins-coinsUsed);
  const pctUsed=isAdminUser?0:(betsSaved?100:Math.min(100,Math.round(coinsUsed/(totalCoins||1)*100)));
  // ── REGLA DE GUARDADO ──
  // El usuario DEBE asignar exactamente 1 bloque completo (1000 monedas) para
  // poder guardar. El set completo de pronósticos cuesta justo 1000. Tener
  // varios paquetes acumulados no cambia el coste de guardar (1 bloque por save).
  // Para modificar después de guardar, debe comprar otro paquete.
  const SAVE_BLOCK=COINS_PER_PAGO; // 1000
  const canSave=isAdminUser?bets.length>0:(coinsUsed===SAVE_BLOCK);

  const getBet=id=>bets.find(b=>b.id===id);
  const isSel=(id,val)=>getBet(id)?.selection===val;

  const place=(id,category,selection,odds)=>{
    placeBet({id,category,selection,odds,status:'pendiente',ts:Date.now()});
  };

  // Botón apuesta — FIJO en tamaño; deshabilitado si pronóstico guardado
  const OBtn=({id,category,val,odds,display})=>{
    const sel=isSel(id,val);
    return(
      <button type="button"
        onClick={betsSaved?undefined:e=>{e.preventDefault();place(id,category,val,odds);}}
        style={{background:sel?'rgba(var(--gold-rgb),.18)':'var(--surf2)',
          border:`1.5px solid ${sel?'var(--gold)':'var(--br)'}`,
          borderRadius:10,padding:'6px 6px 5px',cursor:betsSaved?'default':'pointer',
          transition:'background .15s,border-color .15s,color .15s',
          display:'flex',flexDirection:'column',alignItems:'center',gap:1,
          fontFamily:'var(--fb)',width:'100%',boxSizing:'border-box',
          opacity:betsSaved&&!sel?0.4:1}}>
        <span style={{fontSize:11,color:sel?'var(--gold)':'var(--txt)',fontWeight:700,
          textAlign:'center',lineHeight:1.2,whiteSpace:'nowrap',overflow:'hidden',
          textOverflow:'ellipsis',width:'100%'}}>{display||val}</span>
        <span style={{fontSize:10,color:sel?'var(--gold)':'#6B82AF',fontWeight:700,lineHeight:1}}>{odds}x</span>
      </button>
    );
  };


  const SecHead=({icon,title,betId})=>(
    <div style={{padding:'10px 14px 8px',borderBottom:'1px solid var(--br)',display:'flex',alignItems:'center',gap:8}}>
      <span style={{fontSize:18}}>{icon}</span>
      <span style={{fontFamily:'var(--ff)',fontSize:15,letterSpacing:1}}>{title}</span>
      {getBet(betId)&&<span style={{marginLeft:'auto',fontSize:10,background:'rgba(30,198,108,.15)',color:'var(--grn)',padding:'2px 8px',borderRadius:20,fontWeight:700}}>✓ APOSTADO</span>}
    </div>
  );

  const BetResult=({betId})=>{
    const b=getBet(betId);
    if(!b) return null;
    return(
      <div style={{margin:'6px 0 0',padding:'7px 10px',background:'rgba(var(--gold-rgb),.05)',borderRadius:8,fontSize:12,color:'var(--dim)',display:'flex',justifyContent:'space-between'}}>
        <span>Tu apuesta: <strong style={{color:'var(--gold)'}}>{b.selection}</strong></span>
        <strong style={{color:'var(--gold)'}}>{b.odds}x</strong>
      </div>
    );
  };

  // Botón compacto para Partidos del Torneo — varios por fila
  const SmBtn=({id,category,val,odds,display})=>{
    const sel=isSel(id,val);
    return(
      <button type="button"
        onClick={betsSaved?undefined:e=>{e.preventDefault();place(id,category,val,odds);}}
        style={{background:sel?'rgba(var(--gold-rgb),.18)':'var(--surf2)',
          border:`1.5px solid ${sel?'var(--gold)':'var(--br)'}`,
          borderRadius:8,padding:'4px 7px 3px',cursor:betsSaved?'default':'pointer',
          transition:'background .15s,border-color .15s,color .15s',
          display:'inline-flex',flexDirection:'column',alignItems:'center',gap:0,
          fontFamily:'var(--fb)',boxSizing:'border-box',flexShrink:0,
          opacity:betsSaved&&!sel?0.4:1}}>
        <span style={{fontSize:11,color:sel?'var(--gold)':'var(--txt)',fontWeight:700,
          textAlign:'center',lineHeight:1.2,whiteSpace:'nowrap'}}>{display||val}</span>
        <span style={{fontSize:10,color:sel?'var(--gold)':'#6B82AF',fontWeight:600,lineHeight:1}}>{odds}x</span>
      </button>
    );
  };


  // ── Tab: Partidos del Torneo ──
  const LargoPlazo=()=>(
    <div>
      {/* Campeón */}
      <div style={{margin:'0 16px 13px',background:'var(--surf)',borderRadius:14,border:'1px solid var(--br)',overflow:'hidden'}}>
        <SecHead icon="🏆" title="CAMPEÓN DEL MUNDO" betId="campeon"/>
        <div style={{padding:'10px 14px'}}>
          <div style={{fontSize:12,color:'var(--muted)',marginBottom:8}}>{t.world_champion_q}</div>
          <div style={{display:'flex',flexWrap:'wrap',gap:5}}>
            {CAMPEON_OPTS.map(o=>(
              <SmBtn key={o.v} id="campeon" category="Campeón del Mundo" val={o.v} odds={o.odds}
                display={`${FLAGS[o.v]||'🏴'} ${o.v}`}/>
            ))}
          </div>
          <BetResult betId="campeon"/>
        </div>
      </div>

      {/* Bota de Oro */}
      <div style={{margin:'0 16px 13px',background:'var(--surf)',borderRadius:14,border:'1px solid var(--br)',overflow:'hidden'}}>
        <SecHead icon="⚽" title="BOTA DE ORO" betId="bota-oro"/>
        <div style={{padding:'10px 14px'}}>
          <div style={{fontSize:12,color:'var(--muted)',marginBottom:8}}>{t.top_scorer_q}</div>
          <div style={{display:'flex',flexWrap:'wrap',gap:5}}>
            {BOTA_ORO_OPTS.map(o=>(
              <SmBtn key={o.v} id="bota-oro" category="Bota de Oro" val={o.v} odds={o.odds}
                display={`${FLAGS[o.team]||'🏴'} ${o.v.split(' ').slice(-1)[0]}`}/>
            ))}
          </div>
          <BetResult betId="bota-oro"/>
        </div>
      </div>

      {/* Balón de Oro — mismos candidatos que Bota de Oro */}
      <div style={{margin:'0 16px 13px',background:'var(--surf)',borderRadius:14,border:'1px solid var(--br)',overflow:'hidden'}}>
        <SecHead icon="🌟" title="BALÓN DE ORO" betId="balon-oro"/>
        <div style={{padding:'10px 14px'}}>
          <div style={{fontSize:12,color:'var(--muted)',marginBottom:8}}>{t.best_player_q}</div>
          <div style={{display:'flex',flexWrap:'wrap',gap:5}}>
            {BOTA_ORO_OPTS.map(o=>(
              <SmBtn key={o.v} id="balon-oro" category="Balón de Oro" val={o.v} odds={o.odds}
                display={`${FLAGS[o.team]||'🏴'} ${o.v.split(' ').slice(-1)[0]}`}/>
            ))}
          </div>
          <BetResult betId="balon-oro"/>
        </div>
      </div>

      {/* Ganadores de Grupo — 4 equipos en una línea, nombre abreviado */}
      <div style={{margin:'0 16px 6px',fontFamily:'var(--ff)',fontSize:17,letterSpacing:1,paddingLeft:2}}>🏅 {t.group_winners}</div>
      {GRP_WIN.map(grp=>{
        const gid=`grp-${grp.g.replace(' ','')}`;
        const gb=getBet(gid);
        return(
          <div key={grp.g} style={{margin:'0 16px 8px',background:'var(--surf)',borderRadius:12,border:'1px solid var(--br)',overflow:'hidden'}}>
            <div style={{padding:'6px 12px',borderBottom:'1px solid var(--br)',display:'flex',justifyContent:'space-between',alignItems:'center'}}>
              <span style={{fontSize:11,fontWeight:700,color:'var(--muted)',letterSpacing:.8}}>{grp.g}</span>
              {gb&&<span style={{fontSize:9,background:'rgba(30,198,108,.15)',color:'var(--grn)',padding:'1px 6px',borderRadius:20,fontWeight:700}}>✓ {gb.selection.split(' ').slice(-1)[0].substring(0,6)}</span>}
            </div>
            <div style={{padding:'7px 10px',display:'flex',gap:4}}>
              {grp.teams.map(tm=>(
                <SmBtn key={tm.v} id={gid} category={`Ganador ${grp.g}`} val={tm.v} odds={tm.odds}
                  display={`${FLAGS[tm.v]||'🏴'} ${tm.v.split(' ')[0].substring(0,5)}`}/>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );

  // ── Tab: Por Partido ──
  const PorPartido=()=>(
    <div style={{padding:'0 12px'}}>
      {[...LIVE_MATCHES,...NEXT_MATCHES].filter(m => m.home !== 'Por definir' && m.away !== 'Por definir').map(m=>{
        const mid=m.id;
        const isLive=m.min!=null;
        const o=m.odds||[2.2,3.2,3.0];
        const homeShort=m.home.substring(0,8);
        const awayShort=m.away.substring(0,8);
        return(
          <div key={mid} style={{display:'flex',alignItems:'center',gap:8,
            padding:'7px 10px',marginBottom:5,
            background:'var(--surf)',borderRadius:10,border:'1px solid var(--br)'}}>
            {/* Izquierda: nombres + fecha — ANCHO FIJO para alinear todo */}
            <div style={{width:104,flexShrink:0,minWidth:0}}>
              <div style={{display:'flex',alignItems:'center',gap:5,marginBottom:2}}>
                <span style={{fontSize:14,lineHeight:1,flexShrink:0}}>{FLAGS[m.home]||'🏴'}</span>
                <span style={{fontSize:11,fontWeight:700,color:'var(--txt)',
                  overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{m.home}</span>
                {isLive&&<span className="live" style={{fontSize:8,flexShrink:0}}><span className="ldot"/>{m.min}'</span>}
              </div>
              <div style={{display:'flex',alignItems:'center',gap:5,marginBottom:3}}>
                <span style={{fontSize:14,lineHeight:1,flexShrink:0}}>{FLAGS[m.away]||'🏴'}</span>
                <span style={{fontSize:11,fontWeight:700,color:'var(--txt)',
                  overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{m.away}</span>
              </div>
              <div style={{fontSize:9,color:'var(--muted)',overflow:'hidden',
                textOverflow:'ellipsis',whiteSpace:'nowrap'}}>
                {m.date||''}{m.time?' · '+m.time:''}
              </div>
            </div>
            {/* Derecha: botones apuestas — ocupa el resto, mismo ancho en todas las filas */}
            <div style={{flex:1,minWidth:0}}>
              {/* Fila 1: 1X2 */}
              <div style={{display:'grid',gridTemplateColumns:'repeat(3,1fr)',gap:3,marginBottom:3}}>
                <OBtn id={`m${mid}-1x2`} category="1X2" val="1" odds={o[0]} display={homeShort}/>
                <OBtn id={`m${mid}-1x2`} category="1X2" val="X" odds={o[1]} display="EMP"/>
                <OBtn id={`m${mid}-1x2`} category="1X2" val="2" odds={o[2]} display={awayShort}/>
              </div>
              {/* Fila 2: Ambos anotan */}
              <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:3}}>
                <OBtn id={`m${mid}-btts`} category="BTTS" val="si" odds={1.75} display="✓ Anotan"/>
                <OBtn id={`m${mid}-btts`} category="BTTS" val="no" odds={2.05} display="✗ No"/>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );

  // ── Tab: Especiales ──
  const Especiales=()=>(
    <div>
      {/* ── MEJORES GOLEADORES DEL TORNEO — 3 × 8 = 24 monedas ── */}
      <div style={{margin:'0 16px 16px',background:'var(--surf)',borderRadius:14,
        border:'2px solid rgba(var(--gold-rgb),.3)',overflow:'hidden'}}>
        <div style={{padding:'11px 14px',background:'rgba(var(--gold-rgb),.06)',
          borderBottom:'1px solid rgba(var(--gold-rgb),.2)',display:'flex',alignItems:'center',gap:8}}>
          <span style={{fontSize:20}}>🥇</span>
          <div>
            <div style={{fontFamily:'var(--ff)',fontSize:16,letterSpacing:1,color:'var(--gold)'}}>
              {t.best_scorers}
            </div>
            <div style={{fontSize:10,color:'var(--muted)'}}>
              Selecciona al 1°, 2° y 3° goleador del torneo
            </div>
          </div>
        </div>
        {[
          {key:'goleador-1',label:'🥇 1er Goleador · 15🪙',rank:1},
          {key:'goleador-2',label:'🥈 2do Goleador · 4🪙',rank:2},
          {key:'goleador-3',label:'🥉 3er Goleador · 5🪙',rank:3},
        ].map(({key,label,rank})=>{
          const picked=getBet(key);
          return(
            <div key={key} style={{padding:'10px 14px',
              borderBottom:'1px solid rgba(255,255,255,.04)'}}>
              <div style={{fontSize:10,color:'var(--muted)',fontWeight:700,
                marginBottom:8,letterSpacing:.8,display:'flex',alignItems:'center',gap:8}}>
                {label} · 8🪙
                {picked&&<span style={{color:'var(--grn)',fontWeight:700}}>✓ {picked.selection}</span>}
              </div>
              <div style={{display:'flex',flexWrap:'wrap',gap:5}}>
                {SCORERS.map(p=>{
                  const sel=getBet(key)?.selection===p.n;
                  return(
                    <button type="button" key={p.n}
                      onClick={betsSaved?undefined:e=>{e.preventDefault();place(key,`Goleador ${rank}°`,p.n,32);}}
                      style={{background:sel?'rgba(var(--gold-rgb),.18)':'var(--surf2)',
                        border:`1.5px solid ${sel?'var(--gold)':'var(--br)'}`,
                        borderRadius:8,padding:'5px 9px',cursor:betsSaved?'default':'pointer',
                        display:'flex',alignItems:'center',gap:5,
                        opacity:betsSaved&&!sel?0.4:1,
                        transition:'background .15s,border-color .15s,color .15s'}}>
                      <span style={{fontSize:14}}>{FLAGS[p.team]||'🏳️'}</span>
                      <span style={{fontSize:11,fontWeight:700,
                        color:sel?'var(--gold)':'var(--txt)'}}>
                        {p.n.split(' ').slice(-1)[0]}
                      </span>
                      {sel&&<span style={{fontSize:9,color:'var(--grn)'}}>✓</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {false&&[...LIVE_MATCHES,...NEXT_MATCHES].map(m=>{
        const mid=m.id;
        const exKey=`m${mid}-exacto`;
        const jugKey=`m${mid}-jugador`;
        const hdKey=`m${mid}-handicap`;
        const ex=exact[mid]||{h:'',a:''};
        const players=[...(m.homeXI||[]),...(m.awayXI||[])].filter(p=>p.pos!=='GK');
        return(
          <div key={mid} style={{margin:'0 16px 13px',background:'var(--surf)',borderRadius:14,border:'1px solid var(--br)',overflow:'hidden'}}>
            <div style={{padding:'9px 14px',borderBottom:'1px solid var(--br)',display:'flex',alignItems:'center',gap:8}}>
              <span>{FLAGS[m.home]||'🏴'}</span>
              <span style={{fontSize:13,fontWeight:700}}>{m.home} vs {m.away}</span>
              <span>{FLAGS[m.away]||'🏴'}</span>
            </div>
            {/* Marcador Exacto */}
            <div style={{padding:'12px 14px',borderBottom:'1px solid rgba(255,255,255,.05)'}}>
              <div style={{fontSize:10,color:'var(--muted)',fontWeight:700,marginBottom:8,letterSpacing:.8,display:'flex',alignItems:'center',gap:8}}>
                🎯 MARCADOR EXACTO · 8.5x
                {getBet(exKey)&&<span style={{color:'var(--grn)',fontWeight:700}}>✓ {getBet(exKey).selection}</span>}
              </div>
              <div style={{display:'flex',alignItems:'center',gap:8}}>
                <input type="text" inputMode="numeric" pattern="[0-9]"
                  maxLength={1} placeholder="0" value={ex.h}
                  onChange={e=>{const v=e.target.value.replace(/[^0-9]/g,'').slice(-1);setExact(p=>({...p,[mid]:{...ex,h:v}}));}}
                  onFocus={e=>{e.target.select();e.target.scrollIntoView({block:'nearest',behavior:'smooth'});}}
                  style={{width:50,padding:'9px 6px',background:'var(--surf2)',border:'1.5px solid var(--br)',
                    borderRadius:10,color:'var(--txt)',fontSize:22,fontFamily:'var(--ff)',
                    textAlign:'center',outline:'none'}}/>
                <span style={{fontFamily:'var(--ff)',fontSize:24,color:'var(--muted)'}}>–</span>
                <input type="text" inputMode="numeric" pattern="[0-9]"
                  maxLength={1} placeholder="0" value={ex.a}
                  onChange={e=>{const v=e.target.value.replace(/[^0-9]/g,'').slice(-1);setExact(p=>({...p,[mid]:{...ex,a:v}}));}}
                  onFocus={e=>{e.target.select();e.target.scrollIntoView({block:'nearest',behavior:'smooth'});}}
                  style={{width:50,padding:'9px 6px',background:'var(--surf2)',border:'1.5px solid var(--br)',
                    borderRadius:10,color:'var(--txt)',fontSize:22,fontFamily:'var(--ff)',
                    textAlign:'center',outline:'none'}}/>
                <button
                  type="button"
                  onClick={e=>{
                    e.preventDefault();
                    if(ex.h===''||ex.a==='') return;
                    place(exKey,'Marcador Exacto',`${m.home} ${ex.h}-${ex.a} ${m.away}`,8.5);
                  }}
                  style={{flex:1,background:'rgba(var(--gold-rgb),.1)',border:'1px solid rgba(var(--gold-rgb),.3)',
                    color:'var(--gold)',borderRadius:10,padding:'10px 8px',fontSize:12,
                    fontWeight:700,cursor:'pointer',fontFamily:'var(--fb)'}}>
                  Registrar Marcador
                </button>
              </div>
            </div>
            {/* Quién Anotará Primero — elige equipo */}
            <div style={{padding:'12px 14px',borderBottom:'1px solid rgba(255,255,255,.05)'}}>
              <div style={{fontSize:10,color:'var(--muted)',fontWeight:700,marginBottom:8,letterSpacing:.8,display:'flex',alignItems:'center',gap:8}}>
                🥅 QUIÉN ANOTARÁ PRIMERO · 1.8x
                {getBet(jugKey)&&<span style={{color:'var(--grn)',fontWeight:700}}>✓ {getBet(jugKey).selection}</span>}
              </div>
              <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:6}}>
                {[m.home,m.away].map(team=>{
                  const sel=getBet(jugKey)?.selection===team;
                  return(
                    <button type="button" key={team}
                      onClick={e=>{e.preventDefault();place(jugKey,'Quién Anotará Primero',team,1.8);}}
                      style={{background:sel?'rgba(var(--gold-rgb),.18)':'var(--surf2)',
                        border:`1.5px solid ${sel?'var(--gold)':'var(--br)'}`,
                        borderRadius:10,padding:'10px 6px',cursor:'pointer',
                        display:'flex',flexDirection:'column',alignItems:'center',gap:3,
                        transition:'background .15s,border-color .15s,color .15s'}}>
                      <span style={{fontSize:22}}>{FLAGS[team]||'🏳️'}</span>
                      <span style={{fontSize:11,fontWeight:700,color:sel?'var(--gold)':'var(--txt)',
                        textAlign:'center'}}>{team}</span>
                      <span style={{fontSize:8,color:sel?'var(--grn)':'transparent',fontWeight:700}}>✓</span>
                    </button>
                  );
                })}
              </div>
            </div>
            {/* Hándicap — 3 columnas fijas */}
            <div style={{padding:'12px 14px'}}>
              <div style={{fontSize:10,color:'var(--muted)',fontWeight:700,marginBottom:8,letterSpacing:.8,display:'flex',alignItems:'center',gap:8}}>
                ⚖️ HÁNDICAP
                {getBet(hdKey)&&<span style={{color:'var(--grn)',fontWeight:700}}>✓ {getBet(hdKey).selection}</span>}
              </div>
              <div style={{display:'grid',gridTemplateColumns:'repeat(3,1fr)',gap:5}}>
                <OBtn id={hdKey} category="Hándicap" val={`${m.home} -1`} odds={2.1}
                  display={`${m.home.substring(0,7)} -1`}/>
                <OBtn id={hdKey} category="Hándicap" val="Empate HC" odds={3.4}
                  display="Empate HC"/>
                <OBtn id={hdKey} category="Hándicap" val={`${m.away} +1`} odds={1.9}
                  display={`${m.away.substring(0,7)} +1`}/>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );

  return(
    <div className="scr fin">
      {/* Header — STICKY para que monedas siempre sean visibles */}
      <div style={{padding:'14px 16px 10px',borderBottom:'1px solid rgba(255,255,255,.04)',
        position:'sticky',top:0,zIndex:20,background:'var(--bg)',
        backdropFilter:'blur(12px)',WebkitBackdropFilter:'blur(12px)'}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',marginBottom:10}}>
          <div>
            <div style={{fontFamily:'var(--ff)',fontSize:26,letterSpacing:2}}>{t('bets_title')}</div>
            <div style={{fontSize:11,color:'var(--muted)',marginTop:1}}>
              Paquete #{credito?.paquetes||0} · {new Date(credito.paidAt).toLocaleDateString('es',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}
            </div>
          </div>
          <button onClick={()=>setConfirmReset(true)}
            disabled={coinsLeft > 0}
            title={coinsLeft > 0
              ? `Usa tus ${coinsLeft} monedas restantes antes de cambiar`
              : 'Cambiar paquete de pronósticos'}
            style={{background:'rgba(200,16,46,.1)',border:'1px solid rgba(200,16,46,.25)',
              color:'#FC8181',borderRadius:10,padding:'7px 11px',fontSize:11,fontWeight:700,
              cursor:coinsLeft > 0 ? 'not-allowed' : 'pointer',fontFamily:'var(--fb)',flexShrink:0,
              opacity:coinsLeft > 0 ? 0.4 : 1}}>
            🔄 Cambiar
          </button>
        </div>
        {/* Coin balance */}
        <div style={{background:'var(--surf)',borderRadius:12,padding:'11px 13px',
          border:`1px solid ${isAdminUser?'rgba(var(--gold-rgb),.4)':'var(--br)'}`}}>
          {isAdminUser?(
            <div style={{display:'flex',alignItems:'center',gap:10}}>
              <span style={{fontSize:22}}>👑</span>
              <div>
                <div style={{fontFamily:'var(--ff)',fontSize:20,color:'var(--gold)',lineHeight:1}}>
                  ADMINISTRADOR · Monedas Ilimitadas
                </div>
                <div style={{fontSize:11,color:'var(--grn)',marginTop:2}}>
                  ✓ Acceso completo sin costo · {bets.length} pronósticos activos
                </div>
              </div>
            </div>
          ):(
            <>
              <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:7}}>
                <div style={{display:'flex',alignItems:'center',gap:7}}>
                  <span style={{fontSize:18}}>🪙</span>
                  <div>
                    <span style={{fontFamily:'var(--ff)',fontSize:22,color:'var(--gold)'}}>{coinsLeft.toLocaleString()}</span>
                    <span style={{fontSize:11,color:'var(--muted)'}}> / {totalCoins.toLocaleString()} monedas</span>
                  </div>
                </div>
                <div style={{textAlign:'right'}}>
                  <div style={{fontSize:11,color:'var(--muted)'}}>Usadas: <strong style={{color:'var(--txt)'}}>{coinsUsed}</strong></div>
                  <div style={{fontSize:11,color:'var(--grn)',fontWeight:700}}>{bets.length} pronósticos</div>
                </div>
              </div>
              <div style={{height:8,borderRadius:4,background:'var(--surf2)',overflow:'hidden'}}>
                <div style={{height:'100%',borderRadius:4,
                  background:pctUsed>85?'var(--grn)':'var(--gold)',
                  width:`${pctUsed}%`,transition:'width .4s ease'}}/>
              </div>
              <div style={{fontSize:10,color:'var(--muted)',marginTop:5}}>
                {coinsLeft>=0
                  ?'✅ '+t.coins_enough
                  :'⚠️ '+t.insufficient_balance}
              </div>
            </>
          )}
        </div>
        {/* Confirm reset modal */}
        {confirmReset&&(
          <div style={{marginTop:10,background:'rgba(200,16,46,.08)',border:'1.5px solid rgba(200,16,46,.3)',
            borderRadius:12,padding:13}}>
            <div style={{fontSize:13,fontWeight:700,color:'#FC8181',marginBottom:6,textAlign:'center'}}>
              ⚠️ ¿Cambiar todos tus pronósticos?
            </div>
            <div style={{fontSize:11,color:'var(--dim)',marginBottom:10,textAlign:'center',lineHeight:1.55}}>
              Pagarás <strong style={{color:'var(--gold)'}}>$30 MXN</strong> y se borrarán tus {bets.length} pronósticos actuales. Recibirás <strong style={{color:'var(--gold)'}}>1,000🪙</strong> nuevas para volver a apostar.
            </div>
            <div style={{display:'flex',gap:9}}>
              <button onClick={()=>setConfirmReset(false)}
                style={{flex:1,background:'rgba(255,255,255,.07)',border:'1px solid var(--br)',
                  color:'var(--txt)',borderRadius:9,padding:'11px 6px',fontSize:12,
                  fontWeight:600,cursor:'pointer',fontFamily:'var(--fb)'}}>Cancelar</button>
              <button onClick={()=>{setConfirmReset(false);setShowReset(true);}}
                style={{flex:1,background:'var(--red)',border:'none',
                  color:'#fff',borderRadius:9,padding:'11px 6px',fontSize:12,
                  fontWeight:700,cursor:'pointer',fontFamily:'var(--fb)'}}>
                🔄 Ir a pagar $30
              </button>
            </div>
          </div>
        )}
      </div>
      {/* ── BOTÓN MODIFICAR (ARRIBA, siempre visible si ya guardó) ── */}
      {betsSaved&&(
        <div style={{margin:'4px 16px 0',display:'flex',gap:8,alignItems:'center'}}>
          <div style={{flex:1,display:'flex',alignItems:'center',gap:7,
            background:'rgba(46,204,113,.08)',border:'1px solid rgba(46,204,113,.25)',
            borderRadius:10,padding:'8px 10px'}}>
            <span style={{fontSize:14}}>🔒</span>
            <span style={{fontSize:11,color:'var(--grn)',fontWeight:700,letterSpacing:.3}}>
              Pronóstico guardado
            </span>
          </div>
          <button onClick={()=>{if(totalCoins>=COINS_PER_PAGO){onEditPredictions&&onEditPredictions();}}}
            disabled={totalCoins<COINS_PER_PAGO}
            style={{background:totalCoins<COINS_PER_PAGO?'rgba(120,120,120,.2)':'linear-gradient(135deg,var(--gold),var(--gold2))',
              border:'none',color:totalCoins<COINS_PER_PAGO?'var(--muted)':'#000',borderRadius:10,padding:'10px 16px',
              fontFamily:'var(--ff)',fontSize:13,letterSpacing:.5,fontWeight:800,
              cursor:totalCoins<COINS_PER_PAGO?'not-allowed':'pointer',whiteSpace:'nowrap',
              opacity:totalCoins<COINS_PER_PAGO?0.5:1,
              boxShadow:totalCoins<COINS_PER_PAGO?'none':'0 3px 12px rgba(var(--gold-rgb),.3)'}}>
            ✏️ Modificar
          </button>
        </div>
      )}
      {/* Tabs */}
      <div style={{display:'flex',gap:8,padding:'8px 16px',overflowX:'auto',borderBottom:'1px solid rgba(255,255,255,.04)'}}>
        {[['elim','🏆 Eliminatorias'],['largo','🏅 '+t('long_term')],['partido','⚽ '+t('per_match')],['especiales','🎯 '+t('specials')],['stats','📈 '+t('stats')]].map(([k,l])=>(
          <button key={k} className={`tpill ${tab===k?'on':''} ${k==='elim'?'elim-glow':''}`} onClick={()=>setTab(k)}>{l}</button>
        ))}
      </div>
      <div style={{height:10}}/>
      {tab==='largo'&&LargoPlazo()}
      {tab==='partido'&&PorPartido()}
      {tab==='especiales'&&Especiales()}
      {tab==='stats'&&<StatsScreen bets={bets} noWrapper={true}/>}
      {tab==='elim'&&<ElimScreen credito={credito} creditoLoading={creditoLoading} onPagar={onPagar}
        currentUser={currentUser} onRecheckAccess={onRecheckAccess}
        elimBets={elimBets} setElimBets={setElimBets}/>}

      {/* ── BOTÓN GUARDAR PRONÓSTICO ── (también visible para admin) */}
      {(
        <div style={{margin:'8px 16px 24px',padding:'16px',background:'var(--surf)',
          borderRadius:16,border:`2px solid ${betsSaved?'var(--grn)':coinsLeft<=0?'rgba(var(--gold-rgb),.5)':'var(--br)'}`,
          textAlign:'center'}}>

          {betsSaved?(
            /* Estado: GUARDADO — solo consulta */
            <div>
              <div style={{fontSize:28,marginBottom:6}}>🔒</div>
              <div style={{fontFamily:'var(--ff)',fontSize:20,letterSpacing:1,color:'var(--grn)',marginBottom:6}}>
                PRONÓSTICO GUARDADO
              </div>
              <div style={{fontSize:12,color:'var(--muted)',lineHeight:1.6,marginBottom:12}}>
                Tus pronósticos están guardados. Puedes <strong style={{color:'var(--gold)'}}>modificarlos</strong> con tus monedas disponibles y volver a guardar, sin pagar de nuevo.
              </div>
              <button onClick={()=>{if(totalCoins>=COINS_PER_PAGO){onEditPredictions&&onEditPredictions();}}}
                disabled={totalCoins<COINS_PER_PAGO}
                style={{width:'100%',background:totalCoins<COINS_PER_PAGO?'rgba(120,120,120,.2)':'linear-gradient(135deg,var(--gold),var(--gold2))',
                  border:'none',color:totalCoins<COINS_PER_PAGO?'var(--muted)':'#000',borderRadius:12,padding:'14px',
                  fontFamily:'var(--ff)',fontSize:16,letterSpacing:1,fontWeight:800,
                  cursor:totalCoins<COINS_PER_PAGO?'not-allowed':'pointer',marginBottom:12,
                  opacity:totalCoins<COINS_PER_PAGO?0.5:1,
                  boxShadow:totalCoins<COINS_PER_PAGO?'none':'0 4px 16px rgba(var(--gold-rgb),.35)'}}>
                {totalCoins<COINS_PER_PAGO?'🔒 Compra un paquete para modificar':'✏️ Modificar pronósticos'}
              </button>
              <div style={{background:'rgba(var(--gold-rgb),.06)',borderRadius:12,
                border:'1px solid rgba(var(--gold-rgb),.18)',padding:'10px 12px',marginBottom:12}}>
                <div style={{fontSize:11,color:'var(--dim)',lineHeight:1.5}}>
                  ¿Quieres más monedas? Compra otro paquete de <strong style={{color:'var(--gold)'}}>$30 MXN</strong> y recibirás 1,000🪙 nuevas.
                </div>
              </div>
              <button onClick={()=>setShowAddPackage(true)}
                style={{width:'100%',background:'rgba(var(--gold-rgb),.1)',
                  border:'1px solid rgba(var(--gold-rgb),.3)',color:'var(--gold)',
                  borderRadius:10,padding:'11px',fontSize:13,fontWeight:700,
                  cursor:'pointer',fontFamily:'var(--fb)'}}>
                💳 Comprar otro paquete ($30 MXN) · conserva pronóstico
              </button>
            </div>
          ):(
            /* Estado: PENDIENTE GUARDAR */
            <div>
              <div style={{fontFamily:'var(--ff)',fontSize:18,letterSpacing:1,marginBottom:8}}>
                {canSave?'✅ '+t.predictions_ready:'⏳ '+t.predictions_incomplete}
              </div>
              <div style={{fontSize:12,color:'var(--muted)',lineHeight:1.6,marginBottom:12}}>
                {isAdminUser
                  ?'Como administrador puedes guardar tu pronóstico sin límite de monedas.'
                  :canSave
                    ?`✅ Asignaste las ${SAVE_BLOCK.toLocaleString()}🪙 del bloque. Ya puedes guardar tu pronóstico.`
                    :coinsUsed>SAVE_BLOCK
                      ?`Te pasaste del bloque. Debes asignar exactamente ${SAVE_BLOCK.toLocaleString()}🪙. Llevas ${coinsUsed}🪙.`
                      :`Asigna las ${SAVE_BLOCK.toLocaleString()}🪙 completas del bloque para guardar. Llevas ${coinsUsed}🪙 · faltan ${SAVE_BLOCK-coinsUsed}🪙.`
                }
              </div>
              {!canSave&&!isAdminUser&&(
                <div style={{background:'rgba(200,16,46,.06)',borderRadius:10,
                  border:'1px solid rgba(200,16,46,.2)',padding:'10px 12px',
                  marginBottom:12,fontSize:11,color:'#FC8181'}}>
                  ⚠️ Debes asignar las <strong>{SAVE_BLOCK.toLocaleString()}</strong> monedas completas del bloque. Llevas <strong>{coinsUsed}</strong> · faltan <strong>{Math.max(0,SAVE_BLOCK-coinsUsed)}</strong>.
                </div>
              )}
              <button
                disabled={!canSave||bets.length===0}
                onClick={()=>{
                  if(!canSave||bets.length===0) return;
                  onSave&&onSave();
                }}
                style={{width:'100%',
                  background:canSave&&bets.length>0?'linear-gradient(135deg,var(--gold),var(--gold2))':'var(--surf2)',
                  border:`1.5px solid ${canSave&&bets.length>0?'var(--gold)':'var(--br)'}`,
                  color:canSave&&bets.length>0?'#000':'var(--muted)',
                  borderRadius:12,padding:'14px',fontSize:15,fontWeight:800,
                  cursor:canSave&&bets.length>0?'pointer':'not-allowed',
                  fontFamily:'var(--ff)',letterSpacing:1,
                  boxShadow:canSave&&bets.length>0?'0 4px 20px rgba(var(--gold-rgb),.4)':'none',
                  transition:'all .3s',marginBottom:10}}>
                💾 {t.save_prediction}
              </button>
              <div style={{fontSize:10,color:'var(--muted)',lineHeight:1.5}}>
                🔒 Tras guardar puedes <strong style={{color:'var(--txt)'}}>modificar</strong> tus pronósticos con las monedas que te queden, sin pagar de nuevo.
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Stats Screen ──────────────────────────────────
function StatsScreen({bets,noWrapper=false}){
  const total=bets.length;
  const ganados=bets.filter(b=>b.status==='ganado').length;
  const perdidos=bets.filter(b=>b.status==='perdido').length;
  const pend=bets.filter(b=>b.status==='pendiente').length;
  const pct=(ganados+perdidos)>0?Math.round(ganados/(ganados+perdidos)*100):0;

  const byCategory={};
  bets.forEach(b=>{
    const c=b.category||'Otros';
    if(!byCategory[c])byCategory[c]={n:0,win:0,pend:0};
    byCategory[c].n++;
    if(b.status==='ganado')byCategory[c].win++;
    else if(b.status==='pendiente')byCategory[c].pend++;
  });

  const catColor={'Campeón del Mundo':'#F0A500','Bota de Oro':'#FF6B35','Balón de Oro':'#C0C0C0',
    '1X2':'#4F8EF7','Total Goles':'#1EC66C','BTTS':'#c8102e',
    'Doble Oportunidad':'#A855F7','Marcador Exacto':'#F97316',
    'Jugador que Anotará':'#22D3EE','Hándicap':'#FBBF24'};

  const SC=({icon,label,val,color})=>(
    <div style={{background:'var(--surf)',borderRadius:12,padding:'12px 14px',border:'1px solid var(--br)',flex:1,minWidth:0}}>
      <div style={{fontSize:20,marginBottom:4}}>{icon}</div>
      <div style={{fontFamily:'var(--ff)',fontSize:30,color:color,lineHeight:1}}>{val}</div>
      <div style={{fontSize:11,color:'var(--muted)',marginTop:3,fontWeight:600}}>{label}</div>
    </div>
  );

  return(
    <div className={noWrapper?'fin':'scr fin'}>
      <div style={{padding:'18px 16px 8px'}}>
        <div style={{fontFamily:'var(--ff)',fontSize:28,letterSpacing:2}}>MIS ESTADÍSTICAS</div>
        <div style={{fontSize:12,color:'var(--muted)'}}>Historial de predicciones · Pronosticos Futbol</div>
      </div>

      {/* Stat grid */}
      <div style={{display:'flex',gap:8,padding:'0 16px 14px',flexWrap:'wrap'}}>
        <div style={{display:'flex',gap:8,width:'100%'}}>
          <SC icon="📋" label="Total Apuestas" val={total} color="var(--txt)"/>
          <SC icon="✅" label="Acertadas" val={ganados} color="var(--grn)"/>
        </div>
        <div style={{display:'flex',gap:8,width:'100%'}}>
          <SC icon="⏳" label="Pendientes" val={pend} color="var(--gold)"/>
          <SC icon="🎯" label="% Acierto" val={`${pct}%`} color="var(--acc)"/>
        </div>
      </div>

      {/* Visual bar */}
      {total>0&&(
        <div style={{margin:'0 16px 14px',background:'var(--surf)',borderRadius:12,padding:14,border:'1px solid var(--br)'}}>
          <div style={{fontSize:11,color:'var(--muted)',fontWeight:700,marginBottom:10,letterSpacing:.8}}>DESGLOSE VISUAL</div>
          <div style={{height:16,borderRadius:8,background:'var(--surf2)',overflow:'hidden',display:'flex'}}>
            {ganados>0&&<div style={{width:`${ganados/total*100}%`,background:'var(--grn)',transition:'width .6s'}}/>}
            {perdidos>0&&<div style={{width:`${perdidos/total*100}%`,background:'var(--red)',transition:'width .6s'}}/>}
            {pend>0&&<div style={{width:`${pend/total*100}%`,background:'var(--gold)',opacity:.7,transition:'width .6s'}}/>}
          </div>
          <div style={{display:'flex',gap:16,marginTop:8,fontSize:11}}>
            <span><span style={{color:'var(--grn)'}}>■ </span>Acertadas {ganados}</span>
            {perdidos>0&&<span><span style={{color:'var(--red)'}}>■ </span>Falladas {perdidos}</span>}
            <span><span style={{color:'var(--gold)'}}>■ </span>Pendientes {pend}</span>
          </div>
        </div>
      )}

      {/* By category */}
      {Object.keys(byCategory).length>0&&(
        <div style={{margin:'0 16px 14px'}}>
          <div style={{fontFamily:'var(--ff)',fontSize:18,letterSpacing:1,marginBottom:10}}>POR CATEGORÍA</div>
          {Object.entries(byCategory).map(([cat,data])=>(
            <div key={cat} style={{display:'flex',alignItems:'center',gap:10,padding:'9px 14px',
              background:'var(--surf)',borderRadius:10,marginBottom:7,border:'1px solid var(--br)'}}>
              <div style={{width:10,height:10,borderRadius:'50%',background:catColor[cat]||'var(--acc)',flexShrink:0}}/>
              <span style={{flex:1,fontSize:13,fontWeight:600}}>{cat}</span>
              <span style={{fontSize:13,color:'var(--gold)',fontWeight:800}}>{data.n}</span>
              {data.win>0&&<span style={{fontSize:10,background:'rgba(30,198,108,.12)',color:'var(--grn)',padding:'2px 7px',borderRadius:20}}>✓ {data.win}</span>}
              {data.pend>0&&<span style={{fontSize:10,background:'rgba(var(--gold-rgb),.1)',color:'var(--gold)',padding:'2px 7px',borderRadius:20}}>⏳ {data.pend}</span>}
            </div>
          ))}
        </div>
      )}

      {/* History */}
      <div style={{margin:'0 16px 16px'}}>
        <div style={{fontFamily:'var(--ff)',fontSize:18,letterSpacing:1,marginBottom:10}}>
          HISTORIAL {bets.length>0&&<span style={{fontSize:13,color:'var(--muted)',fontFamily:'var(--fb)',fontWeight:400}}>({bets.length} apuestas)</span>}
        </div>
        {bets.length===0
          ?<div style={{textAlign:'center',padding:'36px 24px',color:'var(--muted)'}}>
            <div style={{fontSize:44,marginBottom:12}}>🎰</div>
            <div style={{fontSize:14,fontWeight:600,marginBottom:6}}>Sin predicciones todavía</div>
            <div style={{fontSize:12,lineHeight:1.55}}>Ve a la pantalla <span style={{color:'var(--gold)',fontWeight:700}}>Apuestas</span> y realiza tus predicciones del torneo 2026</div>
          </div>
          :[...bets].reverse().map((b,i)=>(
            <div key={b.id+i} style={{display:'flex',gap:10,padding:'10px 14px',
              background:'var(--surf)',borderRadius:11,marginBottom:7,
              border:`1px solid ${b.status==='ganado'?'rgba(30,198,108,.25)':b.status==='perdido'?'rgba(200,16,46,.2)':'var(--br)'}`,
              alignItems:'center'}}>
              <div style={{width:10,height:10,borderRadius:'50%',flexShrink:0,
                background:b.status==='ganado'?'var(--grn)':b.status==='perdido'?'var(--red)':'var(--gold)'}}/>
              <div style={{flex:1,minWidth:0}}>
                <div style={{fontSize:12,fontWeight:700,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{b.category}</div>
                <div style={{fontSize:11,color:'var(--muted)',marginTop:1}}>→ {b.selection}</div>
              </div>
              <div style={{textAlign:'right',flexShrink:0}}>
                <div style={{fontSize:14,fontWeight:800,color:'var(--gold)'}}>{b.odds}x</div>
                <div style={{fontSize:10,fontWeight:700,
                  color:b.status==='ganado'?'var(--grn)':b.status==='perdido'?'var(--red)':'var(--muted)'}}>
                  {b.status==='ganado'?'✓ Acertada':b.status==='perdido'?'✗ Fallada':'⏳ Pendiente'}
                </div>
              </div>
            </div>
          ))}
      </div>
    </div>
  );
}

// ── Selector de torneos (Fase C1) ─────────────────
function SelectorTorneos({onPick,onProfile,user}){
  const [aviso,setAviso]=useState(false);
  const tiles=[
    {id:'euro',   nombre:'EURO CUP', sub:'2026/27', color:'#1E6FE0', activo:false, img:'/tile-eurocup.jpg'},
    {id:'ligamxAp2026', nombre:'LIGA MEXICANA', sub:'Apertura 2026', color:'#1EC66C', activo:true, img:'/tile-ligamx.jpg'},
    {id:'mundial2026',  nombre:'PRONÓSTICOS FÚTBOL', sub:'2026', color:'var(--gold)', activo:true, img:'/tile-mundial.jpg'},
  ];
  return (
    <div style={{height:'100dvh',background:'var(--bg)',display:'flex',flexDirection:'column',gap:12,padding:'12px 14px 18px'}}>
      <div style={{position:'relative',textAlign:'center',flex:'none',padding:'4px 0 2px'}}>
        <div style={{fontFamily:'var(--ff)',fontSize:22,letterSpacing:1,color:'var(--txt)',lineHeight:1.15}}>PRONÓSTICOS <span style={{color:'#1EC66C'}}>FÚTBOL 2026</span></div>
        <div style={{fontSize:10,color:'var(--muted)',letterSpacing:3,marginTop:4}}>VIVE LA PASIÓN</div>
        <div onClick={onProfile} style={{position:'absolute',top:0,right:2,cursor:'pointer',padding:6,borderRadius:'50%',animation:!user?'pulseWhite 1.6s ease-in-out infinite':'none'}}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--txt)" strokeWidth="1.6"><circle cx="12" cy="8" r="3.4"/><path d="M4.5 20c1.4-3.4 4.2-5 7.5-5s6.1 1.6 7.5 5"/></svg>
        </div>
      </div>
      {tiles.map(tl=>(
        <div key={tl.id}
          onClick={()=>{ if(!tl.activo) return; if(!user){ setAviso(true); return; } onPick(tl.id); }}
          style={{position:'relative',flex:1,borderRadius:16,
            cursor:tl.activo?'pointer':'not-allowed',opacity:tl.activo?1:0.55,
            background:`linear-gradient(180deg, rgba(6,10,24,.15), rgba(6,10,24,.35)), url(${tl.img}) center/cover no-repeat`,
            border:'1px solid rgba(255,255,255,.25)',boxShadow:'0 0 0 1px rgba(0,0,0,.3)',
            overflow:'hidden'}}>
          {!tl.activo&&<div style={{position:'absolute',top:12,right:14,fontSize:10,fontWeight:700,color:tl.color,letterSpacing:1}}>PRÓXIMAMENTE</div>}
        </div>
      ))}
      {aviso&&(
        <div onClick={()=>setAviso(false)} style={{position:'fixed',inset:0,zIndex:50,background:'rgba(0,0,0,.6)',display:'flex',alignItems:'center',justifyContent:'center',padding:24}}>
          <div onClick={e=>e.stopPropagation()} style={{background:'#0D1A2E',border:'1px solid rgba(255,255,255,.15)',borderRadius:16,padding:'26px 22px',textAlign:'center',maxWidth:320,width:'100%'}}>
            <div style={{fontFamily:'var(--ff)',fontSize:20,color:'var(--txt)',letterSpacing:1}}>REGÍSTRATE PARA ENTRAR</div>
            <div style={{fontSize:13,color:'var(--muted)',marginTop:8,lineHeight:1.5}}>Regístrate o Inicia Sesión para entrar.</div>
            <button onClick={onProfile} style={{marginTop:16,width:'100%',padding:'12px 0',borderRadius:12,border:'none',background:'var(--gold)',color:'#0A0A1E',fontWeight:800,fontSize:14,letterSpacing:1,cursor:'pointer'}}>REGISTRARSE</button>
            <button onClick={()=>setAviso(false)} style={{marginTop:8,width:'100%',padding:'10px 0',borderRadius:12,border:'1px solid rgba(255,255,255,.2)',background:'none',color:'var(--muted)',fontSize:13,cursor:'pointer'}}>Ahora no</button>
          </div>
        </div>
      )}
      <style>{`@keyframes pulseWhite{0%,100%{box-shadow:0 0 0 0 rgba(255,255,255,0);}50%{box-shadow:0 0 14px 4px rgba(255,255,255,.55);}}`}</style>
    </div>
  );
}

// ── Main App ─────────────────────────────────────
export default function App(){
  const [screen,setScreen]=useState('splash');
  const [torneoActivo, setTorneoActivo] = useState('mundial2026');
  const [user,setUser]=useState(null);
  const [lang,setLang]=useState('es');
  const _tr=TRANSLATIONS[lang]||TRANSLATIONS.es;
  const _fn=k=>_tr[k]||TRANSLATIONS.es[k]||k;
  _fn._lang=lang;
  const t=new Proxy(_fn,{get(_,p){return p in _tr?_tr[p]:_fn[p];}});
  const [tab,setTab]=useState('home');
  const [match,setMatch]=useState(null);
  const [equipoDetalle,setEquipoDetalle]=useState(null);
  const [misResultados,setMisResultados]=useState(false);
  const [userBets,setUserBets]=useState([]);
  // Save bets to localStorage whenever they change (so they survive logout)
  const saveBets=(u,bets)=>{
    if(!u?.id)return;
    try{localStorage.setItem('wc2026_bets_'+u.id,JSON.stringify(bets));}
    catch(e){}
  };
  const [credito,setCredito]=useState(null);
  const [creditoLoading,setCreditoLoading]=useState(false);
  const [mpVerify,setMpVerify]=useState(null);
  // mpVerify: null | "verifying" | {ok:true,paymentId,coins} | {ok:false,paymentId,error}
  //         | {kind:'pending'} | {kind:'failure'}
  const [betsSaved,setBetsSaved]=useState(false); // predictions locked after saving
  const [elimBets,setElimBets]=useState({});
  // Pronósticos Liga MX — mapa {torneoId:{betId:{id,category,selection,odds,ts}}}
  const [ligaBets,setLigaBets]=useState({});
  const saveBetsLiga=(u,lb)=>{
    if(!u?.id)return;
    try{localStorage.setItem('wc2026_bets_liga_'+u.id,JSON.stringify(lb));}catch(e){}
  };
  const placeBetLiga=(torneoId,bet)=>{
    if(!torneoId||!bet?.id)return;
    setLigaBets(prev=>{
      const next={...prev,[torneoId]:{...(prev[torneoId]||{}),[bet.id]:{...bet,ts:Date.now()}}};
      saveBetsLiga(user,next);                  // local: inmediato
      if(window._ligaSaveTimer)clearTimeout(window._ligaSaveTimer);
      window._ligaSaveTimer=setTimeout(()=>{    // nube: debounce 3s
        const uid=(window._fbCurrentUid&&window._fbCurrentUid())||user?.uid||user?.id;
        if(uid&&window._fbSaveLigaBets){try{window._fbSaveLigaBets(uid,next);}catch(e){}}
      },3000);
      return next;
    });
  };
  // Merge de pronósticos Liga MX: gana el ts más reciente, bet por bet
  const mergeLigaBets=(a={},b={})=>{
    const out={...a};
    Object.keys(b||{}).forEach(tid=>{
      const dst={...(out[tid]||{})}, src=b[tid]||{};
      Object.keys(src).forEach(id=>{
        const prev=dst[id];
        if(!prev||Number(src[id]?.ts||0)>Number(prev?.ts||0)) dst[id]=src[id];
      });
      out[tid]=dst;
    });
    return out;
  };
  const hidratarLigaBets=(u,fsUser)=>{
    try{
      let local={};
      try{const raw=localStorage.getItem('wc2026_bets_liga_'+u?.id);
        if(raw){const p=JSON.parse(raw); if(p&&typeof p==='object'&&!Array.isArray(p)) local=p;}
      }catch(e){}
      const nube=(fsUser?.ligaBets&&typeof fsUser.ligaBets==='object'&&!Array.isArray(fsUser.ligaBets))?fsUser.ligaBets:{};
      setLigaBets(prev=>mergeLigaBets(mergeLigaBets(prev,local),nube));
    }catch(e){}
  };
  const [groupSyncMsg,setGroupSyncMsg]=useState(''); // feedback de subida a grupos (Flujo A)
  const [logoutMsg,setLogoutMsg]=useState('');
  // credito = {coins:1000, paquetes:N, paidAt:timestamp} | null
  // Espejo del usuario activo para leerlo dentro de listeners sin stale closure
  const userRef=useRef(null);
  useEffect(()=>{userRef.current=user;},[user]);
  // Migración de pronósticos bloqueados: correr al abrir la app (no solo en Grupos)
  // para que los usuarios afectados por el bug del stub se recuperen más rápido.
  useEffect(()=>{ if(user?.id) syncLockedBets(user); },[user?.id]);

  // ── LIMPIEZA ÚNICA de pronósticos viejos atascados ──
  // Los pronósticos viejos se guardaban solo en localStorage del dispositivo y
  // quedaron atascados (betsSaved bloqueado, saldo inconsistente). Esta migración
  // los borra UNA sola vez por dispositivo para que cada usuario los rehaga limpio.
  // Marca de versión: si ya corrió, no vuelve a borrar.
  useEffect(()=>{
    try{
      const CLEAN_VER='betsreset_v1';
      if(localStorage.getItem('wc2026_clean')===CLEAN_VER) return;
      // Borrar bets y flags de guardado de TODAS las cuentas en este dispositivo
      Object.keys(localStorage).forEach(k=>{
        if(k.startsWith('wc2026_bets_')||k.startsWith('wc2026_saved_')||
           k.startsWith('wc2026_locks_')||k.startsWith('wc2026_gift_seen_')||
           k.startsWith('wc2026_synced_')){
          localStorage.removeItem(k);
        }
      });
      setUserBets([]);
      setBetsSaved(false);
      localStorage.setItem('wc2026_clean',CLEAN_VER);
    }catch(e){}
  },[]);

  // ── Push Notification helper ──────────────────────────
  const requestPush = async () => {
    if(!('Notification' in window)||!('serviceWorker' in navigator)) return;
    try {
      const perm = await Notification.requestPermission();
      if(perm === 'granted') {
        console.log('Push notifications activadas ✓');
        // Notificación de bienvenida
        new Notification('⚽ Pronosticos Futbol', {
          body: 'Notificaciones activadas. Te avisaremos cuando empiece cada partido.',
          icon: '/icon-192.png',
          badge: '/icon-192.png',
        });
      }
    } catch(e) { console.warn('Push error:', e); }
  };

  const login=async u=>{
    setLogoutMsg('');
    // Para usuarios de Auth, el id correcto es SIEMPRE el uid de Firebase Auth
    // (no un id legacy que pueda venir en el objeto). Forzarlo antes de persistir.
    try{
      const authUid=window._fbCurrentUid&&window._fbCurrentUid();
      if(u?.fromAuth && authUid && u.id!==authUid) u={...u, id:authUid};
    }catch(_){}
    setUser(u);
    setScreen('selector');
    // Restore saved bets from localStorage (survive logout)
    try{
      const saved=localStorage.getItem('wc2026_bets_'+u.id);
      if(saved){const parsed=JSON.parse(saved);if(Array.isArray(parsed))setUserBets(parsed);}
    }catch(e){}
    // Cargar elimBets — respaldo localStorage
    try{
      const _euid=u?.uid||u?.id;
      if(_euid){
        const _els=localStorage.getItem('wc2026_elim_'+_euid);
        if(_els) setElimBets(JSON.parse(_els));
        // También intentar desde Firestore (más fresco)
        if(window._fbGetElimBets) window._fbGetElimBets(_euid).then(eb=>{if(eb&&eb.elimBets) setElimBets(eb.elimBets);});
      }
    }catch(e){}
    // Apply user language preference
    if(u.lang && TRANSLATIONS[u.lang]) setLang(u.lang);
    // El permiso de notificaciones ya no se pide al entrar: se pide desde el interruptor de Perfil.
    // Generar sessionId único para este dispositivo
    const sessionId = 'sess_'+Date.now()+'_'+Math.random().toString(36).slice(2,8);
    localStorage.setItem('wc2026_session_'+u.id, sessionId);
    // Persistir sesión para restauración automática al recargar
    try{localStorage.setItem('wc2026_current_user',JSON.stringify(u));}catch(e){}
    // Persistir/actualizar al usuario en la DB local (upsert por email). Antes esto
    // solo ocurría en el registro o en el bloque de migración canónica, dejando
    // wc2026_users_db vacío en una máquina nueva (admin o usuario sincronizado
    // desde Firestore al iniciar sesión por primera vez en este navegador).
    try{
      const localDB=await dbLoad();
      const prev=localDB.find(x=>x.email?.toLowerCase()===u.email?.toLowerCase());
      const others=localDB.filter(x=>x.email?.toLowerCase()!==u.email?.toLowerCase());
      await dbSave([...others,{...prev,...u}]);
    }catch(e){}
    // Guardar en Firestore — con reintentos si Firebase aún carga
    const saveToFirestore = async(attempts=0) => {
      const saveFn=fbSaveUser||window._fbSaveUser;
      if(saveFn){
        try{
          const fsId=await saveFn({...u, sessionId});
          if(fsId && fsId!==u.id){
            // Firestore tiene un ID canónico diferente al local (re-registro desde otro dispositivo).
            // Sincronizar localStorage y estado de React para que usen el ID de Firestore.
            const canonUser={...u,id:fsId};
            setUser(canonUser);
            try{localStorage.setItem('wc2026_current_user',JSON.stringify(canonUser));}catch(e){}
            const localDB=await dbLoad();
            const myEntry=localDB.find(x=>x.id===u.id);
            if(myEntry){
              await dbSave([...localDB.filter(x=>x.id!==u.id&&x.id!==fsId),{...myEntry,id:fsId}]);
              // Migrar claves de apuestas/sesión al nuevo ID
              try{
                ['wc2026_bets_','wc2026_saved_','wc2026_groups_'].forEach(prefix=>{
                  const v=localStorage.getItem(prefix+u.id);
                  if(v){localStorage.setItem(prefix+fsId,v);localStorage.removeItem(prefix+u.id);}
                });
                localStorage.removeItem('wc2026_session_'+u.id);
                localStorage.setItem('wc2026_session_'+fsId,sessionId);
              }catch(e){}
            }
          }
        }
        catch(e){ console.warn('saveUser error:',e); }
      } else if(attempts < 10){
        setTimeout(()=>saveToFirestore(attempts+1), 600);
      }
    };
    // El admin no se guarda como documento de usuario en Firestore (evita que
    // aparezca listado en su propio panel). Su sesión sí queda en localStorage.
    // Usuarios de Auth (fromAuth) ya tienen su doc users/{uid}: no usar el guardado
    // canónico viejo (crearía un doc u_..._at_... duplicado).
    if(!u.isAdmin && !u.fromAuth) saveToFirestore();
    // Admin: verificar flags + TAMBIÉN detectar regalo (gifted) desde Firestore
    const checkAdminFlags=async(attempts=0)=>{
      // EFICIENTE: leer SOLO el doc del usuario (1 lectura) en vez de toda la
      // colección (N lecturas). Fallback por email solo si el doc por ID no existe.
      const getOne=window._fbGetUser;          // getUserFromFirestore(id) → 1 lectura
      const findByEmail=window._fbFindUserByEmail; // findUserByEmail → 1 query indexado
      if(getOne){
        try{
          let fsUser=await getOne(u.id);
          // Fallback por email solo si no se encontró por ID (multi-dispositivo / migración)
          if(!fsUser && findByEmail && u.email){ fsUser=await findByEmail(u.email); }
          hidratarLigaBets(u,fsUser);   // pronósticos Liga MX: local + nube
          // ── Regalo: otorgar acceso si Firestore dice gifted:true ──
          if(fsUser?.gifted&&!u.isAdmin){
            const gc=fsUser.giftedCoins||1000;
            setCredito({coins:gc+(fsUser?.paquetes||0)*COINS_PER_PAGO,paquetes:fsUser?.paquetes||1,paidAt:Date.now(),gifted:true,giftedCoins:gc});
            const localUsers=await dbLoad();
            await dbSave(localUsers.map(x=>x.id===u.id?{...x,gifted:true,giftedCoins:gc}:x));
          }
          // ── Borrar cuenta completa ──────────────────────────
          if(fsUser?.forceDelete){
            const allDB=await dbLoad();
            await dbSave(allDB.filter(x=>x.id!==u.id));
            ['wc2026_bets_','wc2026_bets_liga_','wc2026_saved_','wc2026_groups_','wc2026_session_'].forEach(k=>{
              try{localStorage.removeItem(k+u.id);}catch(e){}
            });
            logout('Tu cuenta fue eliminada. Puedes registrarte de nuevo con el mismo correo.');
            return;
          }
          // ── Reset solo apuestas ─────────────────────────────
          if(fsUser?.forceBetReset){
            localStorage.removeItem('wc2026_bets_'+u.id);
            localStorage.removeItem('wc2026_saved_'+u.id);
            setUserBets([]);
            setBetsSaved(false);
            const saveFn=fbSaveUser||window._fbSaveUser;
            if(saveFn) saveFn({...u,forceBetReset:false});
          }
        }catch(e){console.warn('checkAdminFlags error:',e);}
      } else if(attempts<10){ setTimeout(()=>checkAdminFlags(attempts+1),800); }
    };
    checkAdminFlags();
    // Admin gets unlimited coins automatically
    if(u.isAdmin){
      setCredito({coins:999999,paquetes:999,paidAt:Date.now(),isAdmin:true});
      return;
    }
    // Check if user has gifted coins or paid package
    try{
      // NO usar la cache local (wc2026_users_db) para el saldo inicial: puede estar
      // vieja (p. ej. un dispositivo con paquetes:0/1 desactualizado) y mostrar 0
      // monedas. Mostrar "cargando" y leer SIEMPRE de Firestore. El listener del
      // doc del usuario (onSnapshot) también entrega el saldo real al suscribirse.
      setCreditoLoading(true);
      const checkFirestoreCredit=async(attempts=0)=>{
        const getOneFn=window._fbGetUser;
        if(getOneFn){
          try{
            // Leer el doc REAL: users/{Firebase Auth uid} (el id local puede ser legacy)
            const authUid=(window._fbCurrentUid&&window._fbCurrentUid())||u.id;
            let fsUser=await getOneFn(authUid);
            // Si no tiene gifted/paquetes, buscar por email (cubre id legacy / doc distinto)
            if(!fsUser?.gifted&&!(fsUser?.paquetes>0)){
              const findByEmail=window._fbFindUserByEmail;
              if(findByEmail&&u.email){
                const byEmail=await findByEmail(u.email); // 1 query indexado (no toda la colección)
                if(byEmail&&(byEmail.gifted||(byEmail.paquetes>0))) fsUser=byEmail;
              }
            }
            hidratarLigaBets(u,fsUser);   // pronósticos Liga MX: local + nube
            if(fsUser?.gifted){
              const gc=fsUser.giftedCoins||1000;
              setCredito({coins:gc+(fsUser?.paquetes||0)*COINS_PER_PAGO,paquetes:fsUser?.paquetes||1,paidAt:Date.now(),gifted:true,giftedCoins:gc});
              const localUsers=await dbLoad();
              await dbSave(localUsers.map(x=>x.id===u.id?{...x,gifted:true,giftedCoins:gc}:x));
            } else if(fsUser?.paquetes>0){
              const spent1=Number(fsUser.coinsSpent)||0;
              const saldo1=Math.max(0,fsUser.paquetes*COINS_PER_PAGO-spent1);
              setCredito({coins:saldo1,paquetes:fsUser.paquetes,paidAt:Date.now(),coinsSpent:spent1});
            }
          }catch(e){console.warn('checkFirestoreCredit error:',e);}
          setCreditoLoading(false);
        } else if(attempts<15){ setTimeout(()=>checkFirestoreCredit(attempts+1),600); }
        else { setCreditoLoading(false); }
      };
      checkFirestoreCredit();
      // Restore betsSaved state (locked predictions)
      try{
        const savedFlag=localStorage.getItem('wc2026_saved_'+u.id);
        if(savedFlag==='true') setBetsSaved(true);
      }catch(e){}
    }catch(e){console.warn('login check error:',e);}
  };
  // Restaurar sesión guardada al cargar la app (evita pantalla de login en recarga)
  useEffect(()=>{
    try{
      const stored=localStorage.getItem('wc2026_current_user');
      if(stored){
        const u=JSON.parse(stored);
        if(u?.id&&u?.email) login(u);
      }
    }catch(e){}
  },[]);
  // Fase 3: enlazar la sesión de Firebase Auth. Firebase persiste la sesión por
  // dispositivo y la restaura al recargar; si al cargar hay usuario de Auth y NO
  // hay sesión activa (ni manual, ni localStorage, ni admin), restauramos el perfil
  // y entramos a la app con el mismo flujo que el login manual (fromAuth:true, id:uid).
  useEffect(()=>{
    let unsub=null, cancelled=false, pollTimer=null;
    const subscribe=()=>{
      const authOnChange=window._fbAuthOnChange;
      if(!authOnChange) return false;
      unsub=authOnChange(async fbUser=>{
        if(cancelled) return;
        if(!fbUser) return;
        // Si ya hay sesión restaurada PERO con un id distinto al uid real de Auth
        // (id legacy contaminado por el campo 'id' del doc), continuar para
        // re-loguear con el uid correcto. Si ya coincide o es admin, no tocar.
        if(userRef.current){
          if(userRef.current.id===fbUser.uid) return;
          if(userRef.current.isAdmin) return;
        }
        const uid=fbUser.uid;
        const email=(fbUser.email||'').toLowerCase().trim();
        // Cargar el perfil (migra datos legados la primera vez), igual que enterWithUid del login
        let profile=null;
        const migrateFn=window._fbMigrateUser;
        if(migrateFn){ try{ profile=await migrateFn(uid,email); }catch(_){} }
        if(!profile){
          const getFn=window._fbGetUser;
          if(getFn){ try{ profile=await getFn(uid); }catch(_){} }
        }
        // Mientras tanto pudo entrar otra sesión CORRECTA o desmontarse el efecto
        if(cancelled) return;
        if(userRef.current && (userRef.current.id===uid || userRef.current.isAdmin)) return;
        if(profile?.deleted||profile?.forceDelete) return; // cuenta desactivada por el admin
        const u={email,fromAuth:true,...(profile||{}),id:uid,isAdmin:false};
        login(u);
      });
      return true;
    };
    if(!subscribe()){
      let elapsed=0;
      pollTimer=setInterval(()=>{
        if(subscribe()){clearInterval(pollTimer);}
        else if((elapsed+=200)>=8000){clearInterval(pollTimer);}
      },200);
    }
    return()=>{cancelled=true;clearInterval(pollTimer);unsub?.();};
  },[]);
  // Re-verifica acceso en Firestore sin necesidad de cerrar sesión
  // Útil cuando el admin regala monedas mientras el usuario ya está en la app
  const recheckAccess=async()=>{
    if(!user?.id) return;
    setCreditoLoading(true);
    try{
      const getFn=window._fbGetUser;
      const findByEmail=window._fbFindUserByEmail;
      let fsUser=null;
      // Intentar por ID (1 lectura)
      if(getFn) try{ fsUser=await getFn(user.id); }catch(e){}
      // Si no tiene gifted/paquetes, buscar por email (1 query indexado, no toda la colección)
      if(!fsUser?.gifted&&!(fsUser?.paquetes>0)&&findByEmail&&user.email){
        try{
          const byEmail=await findByEmail(user.email);
          if(byEmail&&(byEmail.gifted||(byEmail.paquetes>0))) fsUser=byEmail;
        }catch(e){}
      }
      if(fsUser?.gifted){
        const gc=fsUser.giftedCoins||1000;
        setCredito({coins:gc+(fsUser?.paquetes||0)*COINS_PER_PAGO,paquetes:fsUser?.paquetes||1,paidAt:Date.now(),gifted:true,giftedCoins:gc});
        const localUsers=await dbLoad();
        await dbSave(localUsers.map(x=>x.id===user.id?{...x,gifted:true,giftedCoins:gc}:x));
      } else if(fsUser?.paquetes>0){
        const spent2=Number(fsUser.coinsSpent)||0;
        const saldo2=Math.max(0,fsUser.paquetes*COINS_PER_PAGO-spent2);
        setCredito({coins:saldo2,paquetes:fsUser.paquetes,paidAt:Date.now(),coinsSpent:spent2});
      }
    }catch(e){console.warn('recheckAccess error:',e);}
    setCreditoLoading(false);
  };
  // Listen for language changes dispatched from Profile screen
  useEffect(()=>{
    const handleLang=e=>{if(TRANSLATIONS[e.detail])setLang(e.detail);};
    window.addEventListener('wc_lang',handleLang);
    return()=>window.removeEventListener('wc_lang',handleLang);
  },[]);

  // Detectar retorno de MercadoPago y verificar pago
  useEffect(()=>{
    const params=new URLSearchParams(window.location.search);
    const status=params.get('payment_status');
    const paymentId=params.get('collection_id')||params.get('payment_id');
    if(status==='success'&&paymentId&&paymentId!=='{{payment_id}}'&&user){
      // Guardar en localStorage para botón de recuperación
      try{localStorage.setItem('wc2026_last_payment_id',paymentId);}catch(e){}
      setMpVerify('verifying');
      window.history.replaceState({},''+'/');
      // Reintentar hasta 3 veces con 2s entre intentos
      const verifyWithRetry=async(attempts=1)=>{
        try{
          const r=await fetch('/api/mp/verify',{
            method:'POST',
            headers:{'Content-Type':'application/json'},
            body:JSON.stringify({paymentId,userId:user.id})
          });
          const data=await r.json();
          console.log('[MP] verify intento',attempts,'respuesta:',data);
          return data;
        }catch(e){
          console.warn('[MP] verify intento',attempts,'error:',e.message);
          if(attempts<3){
            await new Promise(res=>setTimeout(res,2000));
            return verifyWithRetry(attempts+1);
          }
          throw e;
        }
      };
      verifyWithRetry()
        .then(data=>{
          if(data.ok){
            onPagar();
            setTab('pronostico');
            setTimeout(()=>{
              recheckAccess();
              setMpVerify(prev=>({ok:true,paymentId,coins:COINS_PER_PAGO}));
            },1500);
          } else {
            setMpVerify({ok:false,paymentId,error:data.status||'Pago no aprobado'});
          }
        })
        .catch(e=>{setMpVerify({ok:false,paymentId,error:e.message||'Error de red'});});
    } else if(status==='pending'){
      setMpVerify({kind:'pending'});
      window.history.replaceState({},'','/');
    } else if(status==='failure'){
      setMpVerify({kind:'failure'});
      window.history.replaceState({},'','/');
    }
  },[user]);

  const logout=(reason='')=>{
    if(reason && typeof reason === 'string') setLogoutMsg(reason);
    // Cerrar también la sesión de Firebase Auth (no afecta al admin, que no es usuario de Auth)
    const authLogoutFn=window._fbAuthLogout;
    if(authLogoutFn) try{ authLogoutFn(); }catch(_){}
    // Limpiar cache local para que el próximo login lea de Firestore, no de datos viejos
    try{localStorage.removeItem('wc2026_current_user');}catch(e){}
    try{localStorage.removeItem('wc2026_users_db');}catch(e){}     // DB_KEY (cache de usuarios por email)
    try{ if(user?.id) localStorage.removeItem('wc2026_session_'+user.id); }catch(e){}
    setUser(null);setScreen('auth');setMatch(null);
    setTab('home');setUserBets([]);setCredito(null);setBetsSaved(false);
    setLigaBets({});
  };

  // Suscripción en tiempo real al doc del usuario: expulsión + regalo de monedas
  useEffect(()=>{
    if(!user?.id||!user?.email||user.isAdmin) return;
    let unsub=null;
    let cancelled=false;
    let pollTimer=null;
    const doSubscribe=async()=>{
      const subscribeFn=window._fbSubscribeUser;
      const findFn=window._fbFindUserByEmail;
      if(!subscribeFn) return;
      // El path REAL del doc en Firestore es users/{Firebase Auth uid}. El campo
      // 'id' del documento puede ser un id legacy (u_TIMESTAMP) que NO sirve como
      // path → usar el uid de Firebase Auth (window._fbCurrentUid).
      const authUid=(window._fbCurrentUid&&window._fbCurrentUid())||null;
      let targetId=authUid||user.id;
      if(!authUid && !user.fromAuth && findFn){
        // Sin uid de Auth y usuario legado: resolver el doc real por email
        try{ const fsUser=await findFn(user.email); if(fsUser?.id) targetId=fsUser.id; }catch(e){}
      }
      unsub=subscribeFn(targetId,fsUser=>{
        if(cancelled) return;
        // Detectar eliminación
        if(fsUser?.forceDelete||fsUser?.deleted){
          dbLoad().then(allDB=>dbSave(allDB.filter(x=>x.id!==user.id))).catch(()=>{});
          ['wc2026_bets_','wc2026_saved_','wc2026_groups_','wc2026_session_'].forEach(k=>{
            try{localStorage.removeItem(k+user.id);}catch(e){}
          });
          logout('Tu cuenta fue eliminada. Puedes registrarte de nuevo con el mismo correo.');
          return;
        }
        // Detectar regalo de monedas en tiempo real
        if(fsUser?.gifted){
          const gc=Number(fsUser.giftedCoins)||1000; // coerción: el admin puede enviar string
          const paq=Number(fsUser.paquetes)||0;
          const realCoins=gc+paq*COINS_PER_PAGO; // saldo real = regalo + paquetes pagados
          setCredito(prev=>{
            if(prev?.isAdmin) return prev; // admin no se toca
            // Reflejar SIEMPRE el saldo real (no congelar): si no cambió, no re-render.
            if(prev?.gifted && prev?.coins===realCoins && prev?.paquetes===paq) return prev;
            return {coins:realCoins,paquetes:paq,paidAt:Date.now(),gifted:true,giftedCoins:gc};
          });
          // Desbloquear edición SOLO ante un regalo NUEVO (giftedAt distinto al ya visto).
          // Persistente en localStorage → no se repite en cada snapshot ni recarga.
          // NO borra los bets: el usuario los MODIFICA, no los pierde.
          try{
            const giftKey='wc2026_gift_seen_'+(user?.id||'');
            const stamp=String(fsUser.giftedAt||gc);
            if(localStorage.getItem(giftKey)!==stamp){
              localStorage.setItem(giftKey,stamp);
              setBetsSaved(false); // reactivar botones de apuesta (sin borrar selecciones)
              if(user?.id) localStorage.removeItem('wc2026_saved_'+user.id);
            }
          }catch(e){}
          dbLoad().then(localUsers=>{
            dbSave(localUsers.map(x=>x.email?.toLowerCase()===user.email?.toLowerCase()?{...x,gifted:true,giftedCoins:gc}:x));
          });
        } else {
          // Sin regalo: reflejar SIEMPRE los paquetes pagados desde Firestore.
          // El listener entrega el doc REAL users/{AuthUid} (que tiene paquetes:N),
          // así que es la fuente de verdad, no la copia (posiblemente vieja) de localStorage.
          const paq=Number(fsUser?.paquetes)||0;
          if(paq>0){
            setCredito(prev=>{
              if(prev?.gifted||prev?.isAdmin) return prev; // no pisar regalo activo ni admin
              const spentL=Number(fsUser?.coinsSpent)||0;
              const saldoL=Math.max(0,paq*COINS_PER_PAGO-spentL);
              // Si no cambió ni paquetes ni el gasto, no re-render
              if(prev?.paquetes===paq && prev?.coins===saldoL) return prev;
              return {coins:saldoL,paquetes:paq,paidAt:Date.now(),coinsSpent:spentL};
            });
            // Sincronizar localStorage con los paquetes frescos de Firestore
            try{
              const cur=JSON.parse(localStorage.getItem('wc2026_current_user')||'null');
              if(cur && cur.paquetes!==paq){ cur.paquetes=paq; localStorage.setItem('wc2026_current_user',JSON.stringify(cur)); }
            }catch(_){}
            dbLoad().then(localUsers=>dbSave(localUsers.map(x=>x.email?.toLowerCase()===user.email?.toLowerCase()?{...x,paquetes:paq}:x))).catch(()=>{});
          }
        }
      });
    };
    if(window._fbSubscribeUser){
      doSubscribe();
    } else {
      let elapsed=0;
      pollTimer=setInterval(()=>{
        if(window._fbSubscribeUser){clearInterval(pollTimer);if(!cancelled)doSubscribe();}
        else if((elapsed+=200)>=8000){clearInterval(pollTimer);}
      },200);
    }
    return()=>{cancelled=true;clearInterval(pollTimer);unsub?.();};
  },[user?.id,user?.email]);

  // Session check cada 5 min — usa 1 sola lectura (getUserFromFirestore) en vez de getAllUsers
  useEffect(()=>{
    if(!user||user.isAdmin) return;
    const checkSession=async()=>{
      try{
        const localSession=localStorage.getItem('wc2026_session_'+user.id);
        if(!localSession) return;
        // 1 lectura del doc REAL: users/{Firebase Auth uid}, no el id legacy
        const getFn=window._fbGetUser;
        if(!getFn) return;
        const uid=(window._fbCurrentUid&&window._fbCurrentUid())||user.id;
        const fsUser=await getFn(uid);
        if(fsUser?.sessionId && fsUser.sessionId!==localSession){
          logout('Tu cuenta fue abierta en otro dispositivo. Se cerró esta sesión.');
        }
      }catch(e){/* silent */}
    };
    const id=setInterval(checkSession,5*60*1000); // 5 min (antes 30s)
    return()=>clearInterval(id);
  },[user]);
  const placeBet=bet=>{
    setUserBets(prev=>{
      const next=[...prev.filter(b=>b.id!==bet.id),bet];
      saveBets(user,next); // persist so bets survive logout
      return next;
    });
  };

  // Recuperar monedas de un pago ya aprobado en MP
  const handleMpRecover=async()=>{
    const lastId=localStorage.getItem('wc2026_last_payment_id');
    if(!lastId||!user?.id){alert('No se encontró un pago reciente en este dispositivo.');return;}
    setMpVerify('verifying');
    const verifyWithRetry=async(attempts=1)=>{
      try{
        const r=await fetch('/api/mp/verify',{method:'POST',
          headers:{'Content-Type':'application/json'},
          body:JSON.stringify({paymentId:lastId,userId:user.id})});
        return await r.json();
      }catch(e){
        if(attempts<3){await new Promise(res=>setTimeout(res,2000));return verifyWithRetry(attempts+1);}
        throw e;
      }
    };
    verifyWithRetry()
      .then(data=>{
        if(data.ok){
          onPagar();
          setTimeout(()=>{recheckAccess();setMpVerify({ok:true,paymentId:lastId,coins:COINS_PER_PAGO});},1500);
        }else{
          setMpVerify({ok:false,paymentId:lastId,error:data.status||'Pago no aprobado'});
        }
      })
      .catch(e=>{setMpVerify({ok:false,paymentId:lastId,error:e.message||'Error de red'});});
  };

  // Called after successful $20 payment (first time)
  const onPagar=async()=>{
    console.log('[onPagar] iniciando, credito actual:', credito?.paquetes);
    // setCredito funcional evita stale closure si credito cambio entre renders
    let newPaquetes=1;
    setCredito(prev=>{
      newPaquetes=(prev?.paquetes||0)+1;
      const spentPrev=prev?.coinsSpent||0;
      const nuevoSaldo=Math.max(0,newPaquetes*COINS_PER_PAGO-spentPrev);
      console.log('[onPagar] setCredito: prev.paquetes=',prev?.paquetes,'newPaquetes=',newPaquetes,'spent=',spentPrev);
      return {coins:nuevoSaldo,paquetes:newPaquetes,paidAt:Date.now(),coinsSpent:spentPrev};
    });
    if(user&&!user.isAdmin){
      await dbUpdatePaquetes(user.email);
      if(user.fromAuth){
        // Usuario de Firebase Auth: su doc definitivo es users/{uid}. Guardar ahí con
        // saveAuthUserToFirestore para acreditar el pago en el doc correcto y NO crear
        // un doc duplicado u_..._at_... vía el guardado canónico viejo.
        const saveAuthFn=window._fbSaveAuthUser;
        if(saveAuthFn) saveAuthFn(user.id,{...user,paquetes:newPaquetes});
      } else {
        const saveFn=fbSaveUser||window._fbSaveUser;
        if(saveFn&&user.id) saveFn({...user,paquetes:newPaquetes,sessionId:localStorage.getItem('wc2026_session_'+user.id)||''});
      }
      console.log('[onPagar] Firestore sync: paquetes=',newPaquetes);
    }
  };

  // Called after successful $20 payment (reset)
  const onReset=async()=>{
    setUserBets([]);
    setBetsSaved(false);
    if(user?.id) localStorage.removeItem('wc2026_saved_'+user.id);
    setCredito(prev=>({
      coins:COINS_PER_PAGO,
      paquetes:(prev?.paquetes||0)+1,
      paidAt:Date.now()
    }));
    if(user&&!user.isAdmin) await dbUpdatePaquetes(user.email);
  };

  const nav=[
    ['home','🏟️',t('nav_home')],
    ['cal','📅',t('nav_matches')],
    ['tabla','🏅',t('nav_table')],
    ['goles','⚽',t('nav_goals')],
    ['pronostico','TROPHY',t('nav_bets')],
    ['grupos','CROWN',t('nav_groups')],
    ['perfil','👤',t('nav_profile')],
    ['selector','🔄',t('nav_switch')],
  ];

  return(
    <LangCtx.Provider value={t}>
    <div>
      <style>{css}</style>
      <div className={'app'+(screen==='app'&&TORNEOS[torneoActivo]?.formato==='liga'?' theme-liga':'')} style={screen==='app'?(THEMES[torneoActivo]||{}):{}}>
        {/* Abstract background shapes */}
        <svg className="bg-shapes" style={{position:'absolute',top:0,left:0,width:'100%',height:'100%',pointerEvents:'none',zIndex:-1}} viewBox="0 0 430 900" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
          {/* Canada red — organic blob top-left */}
          <path d="M 0 0 C 55,-18 190,12 232,82 C 268,138 252,208 194,230 C 138,252 56,222 12,164 C -28,112 -18,48 0,0 Z" fill="var(--blob-a)" opacity="0.18"/>
          <path d="M 192 158 C 224,136 272,152 276,194 C 280,230 248,250 206,238 C 168,226 162,178 192,158 Z" fill="var(--blob-a)" opacity="0.11"/>
          {/* Mexico green — tall brushstroke top-right */}
          <path d="M 430 0 C 414,28 372,65 336,125 C 300,182 312,256 366,278 C 408,295 430,270 430,195 C 430,125 430,52 430,0 Z" fill="var(--blob-b)" opacity="0.18"/>
          <path d="M 248 192 C 274,168 326,180 330,220 C 334,254 302,270 266,258 C 234,246 228,214 248,192 Z" fill="var(--blob-b)" opacity="0.11"/>
          {/* USA blue — wave from bottom */}
          <path d="M 0 900 L 0 838 C 48,800 106,782 160,788 C 196,792 234,792 270,788 C 324,782 382,800 430,838 L 430 900 Z" fill="var(--blob-c)" opacity="0.22"/>
          <path d="M 148 762 C 174,740 254,736 284,758 C 308,776 294,804 256,808 C 218,810 158,802 144,782 C 136,768 142,762 148,762 Z" fill="var(--blob-c)" opacity="0.14"/>
          {/* Gold destellos — scattered sparkles */}
          <circle cx="64" cy="344" r="5" fill="var(--gold)" opacity="0.14"/>
          <circle cx="64" cy="344" r="11" fill="var(--gold)" opacity="0.05"/>
          <circle cx="158" cy="296" r="3.5" fill="var(--gold)" opacity="0.11"/>
          <circle cx="332" cy="418" r="5" fill="var(--gold)" opacity="0.12"/>
          <circle cx="332" cy="418" r="10" fill="var(--gold)" opacity="0.05"/>
          <circle cx="272" cy="528" r="3" fill="var(--gold)" opacity="0.10"/>
          <circle cx="88" cy="594" r="4.5" fill="var(--gold)" opacity="0.11"/>
          <circle cx="385" cy="464" r="3.5" fill="var(--gold)" opacity="0.10"/>
          <circle cx="385" cy="464" r="8" fill="var(--gold)" opacity="0.04"/>
          <circle cx="214" cy="658" r="2.5" fill="var(--gold)" opacity="0.09"/>
          <circle cx="46" cy="720" r="3" fill="var(--gold)" opacity="0.08"/>
          <circle cx="394" cy="314" r="3.5" fill="var(--gold)" opacity="0.10"/>
          <circle cx="180" cy="726" r="2.5" fill="var(--gold)" opacity="0.08"/>
          <circle cx="130" cy="490" r="2" fill="var(--gold)" opacity="0.07"/>
          <circle cx="300" cy="640" r="3" fill="var(--gold)" opacity="0.09"/>
        </svg>
        {screen==='splash'&&<Splash done={()=>setScreen('selector')}/>}
        {screen==='auth'&&<Auth onLogin={login} onLangChange={setLang} logoutMsg={logoutMsg} onClearMsg={()=>setLogoutMsg('')}/>}
        {screen==='selector'&&<SelectorTorneos user={user} onProfile={()=>setScreen('auth')} onPick={id=>{ setTorneoActivo(id); setScreen('app'); }}/>}
        {screen==='app'&&user&&<>
          {/* ── Pantalla de verificación de pago MP ── */}
          {mpVerify&&(
            <div style={{position:'absolute',inset:0,zIndex:60,background:'var(--bg)',
              display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',
              gap:18,padding:'32px 24px',textAlign:'center'}}>
              {mpVerify==='verifying'&&(<>
                <div style={{width:48,height:48,border:'4px solid var(--gold)',
                  borderTopColor:'transparent',borderRadius:'50%',
                  animation:'spin .9s linear infinite'}}/>
                <div style={{fontFamily:'var(--ff)',fontSize:22,letterSpacing:2,color:'var(--gold)'}}>
                  VERIFICANDO PAGO
                </div>
                <div style={{fontSize:13,color:'var(--muted)'}}>
                  Consultando con MercadoPago…
                </div>
              </>)}
              {mpVerify?.ok&&(<>
                <div style={{fontSize:52}}>✅</div>
                <div style={{fontFamily:'var(--ff)',fontSize:26,color:'var(--grn)',letterSpacing:1}}>
                  PAGO EXITOSO
                </div>
                <button onClick={()=>setMpVerify(null)}
                  style={{background:'var(--gold)',color:'#000',border:'none',borderRadius:12,
                    padding:'14px 32px',fontFamily:'var(--ff)',fontSize:18,cursor:'pointer'}}>
                  CONTINUAR →
                </button>
              </>)}
              {mpVerify?.ok===false&&(<>
                <div style={{fontSize:52}}>❌</div>
                <div style={{fontFamily:'var(--ff)',fontSize:22,color:'#FC8181',letterSpacing:1}}>
                  ERROR AL VERIFICAR
                </div>
                <div style={{fontSize:13,color:'var(--muted)',lineHeight:1.6,maxWidth:280}}>
                  {mpVerify.error}
                </div>
                <div style={{background:'rgba(255,255,255,.04)',borderRadius:10,
                  padding:'10px 16px',fontSize:11,color:'var(--dim)'}}>
                  ID de operación:<br/>
                  <strong style={{color:'var(--acc)',fontFamily:'monospace',fontSize:13}}>
                    {mpVerify.paymentId}
                  </strong>
                </div>
                <div style={{fontSize:12,color:'var(--muted)'}}>
                  Guarda este ID y usa el botón<br/>
                  <strong>¿No recibiste tus monedas?</strong> en la pantalla de pago.
                </div>
                <button onClick={()=>setMpVerify(null)}
                  style={{background:'rgba(255,255,255,.08)',color:'var(--txt)',border:'1px solid var(--br)',
                    borderRadius:10,padding:'12px 24px',fontSize:14,cursor:'pointer'}}>
                  Cerrar
                </button>
              </>)}
              {mpVerify?.kind==='pending'&&(<>
                <div style={{fontSize:52}}>⏳</div>
                <div style={{fontFamily:'var(--ff)',fontSize:22,color:'var(--gold)',letterSpacing:1}}>
                  PAGO EN PROCESO
                </div>
                <div style={{fontSize:13,color:'var(--muted)',lineHeight:1.6,maxWidth:300}}>
                  Una vez que pagues en OXXO o se confirme tu transferencia, recibirás tus 1,000 monedas automáticamente. Puede tardar hasta 24 horas.
                </div>
                <button onClick={()=>setMpVerify(null)}
                  style={{background:'var(--gold)',color:'#000',border:'none',borderRadius:12,
                    padding:'14px 32px',fontFamily:'var(--ff)',fontSize:18,cursor:'pointer'}}>
                  ENTENDIDO
                </button>
              </>)}
              {mpVerify?.kind==='failure'&&(<>
                <div style={{fontSize:52}}>❌</div>
                <div style={{fontFamily:'var(--ff)',fontSize:22,color:'#FC8181',letterSpacing:1}}>
                  PAGO NO COMPLETADO
                </div>
                <div style={{fontSize:13,color:'var(--muted)',lineHeight:1.6,maxWidth:300}}>
                  El pago no se completó. Puedes intentarlo de nuevo.
                </div>
                <button onClick={()=>setMpVerify(null)}
                  style={{background:'rgba(255,255,255,.08)',color:'var(--txt)',border:'1px solid var(--br)',
                    borderRadius:10,padding:'12px 24px',fontSize:14,cursor:'pointer'}}>
                  Cerrar
                </button>
              </>)}
            </div>
          )}
          {/* Match detail overlay */}
          {match&&(
            <div style={{position:'absolute',inset:0,background:'var(--bg)',zIndex:50,display:'flex',flexDirection:'column'}}>
              <MatchDetail m={match} onBack={()=>setMatch(null)}/>
            </div>
          )}
          {/* Equipo detail overlay (Liga MX) */}
          {equipoDetalle&&(
            <div style={{position:'absolute',inset:0,zIndex:50,display:'flex',flexDirection:'column',
              background:"linear-gradient(180deg,rgba(9,9,26,.82) 0%,rgba(9,9,26,.66) 45%,rgba(6,20,12,.78) 100%), url('/fondo-ligamx.jpg') center top/cover no-repeat, var(--bg)"}}>
              <EquipoDetalle nombre={equipoDetalle} torneo={TORNEOS[torneoActivo]} onBack={()=>setEquipoDetalle(null)}/>
            </div>
          )}
          {/* Mis resultados overlay (Liga MX) */}
          {misResultados&&(
            <div style={{position:'absolute',inset:0,zIndex:50,display:'flex',flexDirection:'column',
              background:"linear-gradient(180deg,rgba(9,9,26,.82) 0%,rgba(9,9,26,.66) 45%,rgba(6,20,12,.78) 100%), url('/fondo-ligamx.jpg') center top/cover no-repeat, var(--bg)"}}>
              <MisResultadosLiga torneo={TORNEOS[torneoActivo]} ligaBets={ligaBets} uid={user?.id} onBack={()=>setMisResultados(false)}/>
            </div>
          )}
          {tab==='home'       &&<HomeScreen onMatch={setMatch} onGoToCal={()=>setTab('cal')} onEquipo={setEquipoDetalle} onMisResultados={()=>setMisResultados(true)} torneo={TORNEOS[torneoActivo]}/>}
          {tab==='cal'        &&<CalScreen torneo={TORNEOS[torneoActivo]}/>}
          {tab==='tabla'      &&<TablaScreen torneo={TORNEOS[torneoActivo]}/>}
          {tab==='goles'      &&<GolesScreen torneo={TORNEOS[torneoActivo]}/>}
          {tab==='pronostico' &&<BetsScreen torneo={TORNEOS[torneoActivo]} bets={userBets} placeBet={placeBet}
                                  ligaBets={ligaBets} placeBetLiga={placeBetLiga}
                                  credito={credito} creditoLoading={creditoLoading} onPagar={onPagar} onReset={onReset}
                                  betsSaved={betsSaved}
                                  elimBets={elimBets} setElimBets={setElimBets}
                                  onSave={async()=>{
                                    setBetsSaved(true);
                                    if(user?.id)localStorage.setItem('wc2026_saved_'+user.id,'true');
                                    // Calcular coinsSpent total = paquetes*1000 - saldo restante tras descontar 1 bloque
                                    const paqAct=credito?.paquetes||0;
                                    const coinsAct=credito?.coins??COINS_PER_PAGO;
                                    const nuevoSaldo=Math.max(0,coinsAct-COINS_PER_PAGO);
                                    const coinsSpentTotal=paqAct*COINS_PER_PAGO-nuevoSaldo;
                                    // 1) Guardar los bets en el doc del USUARIO (users/{uid}.bets)
                                    //    para que el motor de puntos los calcule aunque NO esté en grupos.
                                    const uid=(window._fbCurrentUid&&window._fbCurrentUid())||user?.uid||user?.id;
                                    if(uid && window._fbSaveUserBets){
                                      try{
                                        await window._fbSaveUserBets(uid,userBets,{
                                          name:user?.name||user?.displayName||'Usuario',
                                          email:user?.email||'',
                                          coinsSpent:coinsSpentTotal,
                                        });
                                      }catch(e){}
                                    }
                                    // 2) Flujo A → subir los pronósticos a TODOS los grupos del usuario
                                    const r=await uploadBetsToAllGroups(user,userBets);
                                    if(r.total>0){
                                      setGroupSyncMsg(r.fail===0
                                        ? `✓ Pronósticos guardados en ${r.ok} grupo${r.ok!==1?'s':''}`
                                        : '⚠ Guardado en tu cuenta OK. Error al sincronizar con grupos.');
                                    }else{
                                      setGroupSyncMsg('✓ Pronósticos guardados');
                                    }
                                    setTimeout(()=>setGroupSyncMsg(''),3500);
                                    // Descontar 1 bloque solo si tiene monedas disponibles; persistir coinsSpent
                                    setCredito(prev=>prev&&prev.coins>=COINS_PER_PAGO?{...prev,coins:prev.coins-COINS_PER_PAGO,coinsSpent:coinsSpentTotal}:prev);
                                  }}
                                  onEditPredictions={()=>{
                                    // Desbloquear edición SIN devolver monedas.
                                    // El usuario edita con el saldo que le quede; si llega a 0,
                                    // debe comprar otro paquete para seguir modificando.
                                    // Solo permitir si tiene al menos 1 bloque disponible.
                                    const saldoActual=credito?.coins??0;
                                    if(saldoActual<COINS_PER_PAGO) return; // sin saldo: no edita (debe pagar)
                                    setBetsSaved(false);
                                    if(user?.id)localStorage.removeItem('wc2026_saved_'+user.id);
                                  }}
                                  currentUser={user} onRecheckAccess={recheckAccess} onRecover={handleMpRecover}/>}
          {tab==='grupos'     &&<GruposScreen user={user} userBets={userBets} credito={credito} creditoLoading={creditoLoading} onPagar={onPagar} onRecheckAccess={recheckAccess} torneoId={TORNEOS[torneoActivo]?.id}/>}
          {tab==='perfil'     &&<PerfilScreen user={user} onLogout={logout} lang={lang}/>}
          {/* Bottom nav */}
          <div className="bnav">
            {nav.map(([id,ic,lb])=>{
              const isPremium=id==='pronostico'||id==='grupos';
              const isActive=tab===id;
              const svgIcon=id==='pronostico'?(
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                  <path d="M8 21h8M12 17v4M5 3H3v3c0 2.21 1.79 4 4 4M19 3h2v3c0 2.21-1.79 4-4 4"
                    stroke={isActive?'var(--gold)':'var(--gold-dim)'} strokeWidth="2" strokeLinecap="round"/>
                  <path d="M12 17c-3.87 0-7-3.13-7-7V3h14v7c0 3.87-3.13 7-7 7z"
                    fill={isActive?'rgba(var(--gold-rgb),.25)':'rgba(var(--gold-dim-rgb),.12)'}
                    stroke={isActive?'var(--gold)':'var(--gold-dim)'} strokeWidth="2"/>
                  <circle cx="12" cy="8" r="2" fill={isActive?'var(--gold)':'var(--gold-dim)'}/>
                </svg>
              ):(
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                  <path d="M3 18h18M5 18L3 8l4.5 4L12 4l4.5 8L21 8l-2 10H5z"
                    fill={isActive?'rgba(var(--gold-rgb),.25)':'rgba(var(--gold-dim-rgb),.12)'}
                    stroke={isActive?'var(--gold)':'var(--gold-dim)'} strokeWidth="2"
                    strokeLinecap="round" strokeLinejoin="round"/>
                  <circle cx="12" cy="4" r="1.5" fill={isActive?'var(--gold)':'var(--gold-dim)'}/>
                  <circle cx="3" cy="8" r="1.5" fill={isActive?'var(--gold)':'var(--gold-dim)'}/>
                  <circle cx="21" cy="8" r="1.5" fill={isActive?'var(--gold)':'var(--gold-dim)'}/>
                </svg>
              );
              return(
                <div key={id} onClick={()=>{if(id==='selector'){setTab('home');setScreen('selector');}else{setTab(id);}}}
                  style={{display:'flex',flexDirection:'column',alignItems:'center',
                    justifyContent:'center',flex:1,cursor:'pointer',gap:2,
                    position:'relative',paddingTop:isPremium?2:0}}>
                  {isPremium&&(
                    <div style={{position:'absolute',top:-1,left:'50%',transform:'translateX(-50%)',
                      background:credito?'linear-gradient(90deg,var(--gold),var(--gold2))':'rgba(100,100,100,.8)',
                      borderRadius:'0 0 8px 8px',padding:'1px 10px',
                      fontSize:8,fontWeight:800,letterSpacing:.5,color:credito?'#000':'#fff',
                      boxShadow:credito?'0 2px 8px rgba(var(--gold-rgb),.4)':'none'}}>
                      {credito?'VIP':'🔒'}
                    </div>
                  )}
                  <div style={{
                    display:'flex',alignItems:'center',justifyContent:'center',
                    width:isPremium?38:28, height:isPremium?38:28,
                    borderRadius:isPremium?12:8,
                    background:isPremium
                      ?(isActive?'rgba(var(--gold-rgb),.18)':'rgba(var(--gold-dim-rgb),.08)')
                      :'transparent',
                    border:isPremium
                      ?`1.5px solid ${isActive?'rgba(var(--gold-rgb),.6)':'rgba(var(--gold-dim-rgb),.3)'}`
                      :'none',
                    transition:'all .2s',
                    boxShadow:isPremium&&isActive?'0 0 12px rgba(var(--gold-rgb),.35)':'none',
                  }}>
                    {isPremium ? svgIcon
                      : <div style={{fontSize:18,filter:isActive?'none':'grayscale(.3)'}}>{ic}</div>}
                  </div>
                  <div style={{
                    fontSize:9,
                    fontWeight:isPremium?800:600,
                    color:isPremium?(isActive?'var(--gold)':'var(--gold-text-dim)'):(isActive?'var(--gold)':'var(--muted)'),
                    letterSpacing:isPremium?.5:0,
                    marginTop:1,
                  }}>{lb}</div>
                </div>
              );
            })}
          </div>
          {groupSyncMsg&&(
            <div style={{position:'absolute',left:'50%',transform:'translateX(-50%)',
              bottom:96,zIndex:80,maxWidth:'90%',
              background:'var(--surf2)',color:'var(--txt)',
              border:'1px solid var(--br)',borderRadius:12,
              padding:'10px 16px',fontSize:13,fontWeight:700,
              boxShadow:'0 6px 20px rgba(0,0,0,.4)',textAlign:'center'}}>
              {groupSyncMsg}
            </div>
          )}
        </>}
      </div>
    </div>
    </LangCtx.Provider>
  );
}
